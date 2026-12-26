import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xcred_mobile/core/db/app_database.dart';
import 'package:xcred_mobile/core/models/credential_models.dart';
import 'package:xcred_mobile/core/models/folder_tag_models.dart';
import 'package:xcred_mobile/core/providers/vault_providers.dart';
import 'package:xcred_mobile/core/vault/folder_repository.dart';
import 'package:xcred_mobile/features/folders/folders_screen.dart';

Map<String, dynamic> _json(String id,
        {bool isPrivate = false, bool isOwner = true, List<Map<String, dynamic>> children = const []}) =>
    {
      'id': id, 'name': id, 'parentFolderId': null, 'sortOrder': 7, 'credentialCount': 0,
      'canManage': true, 'isPrivate': isPrivate, 'isOwner': isOwner, 'children': children,
    };

class _FakeFolders implements FolderRepository {
  _FakeFolders(this.tree);
  final List<FolderNode> tree;
  final calls = <(String, bool)>[];

  @override
  Future<List<FolderNode>> getAll() async => tree;

  @override
  Future<void> setPrivate(FolderNode folder, bool isPrivate) async => calls.add((folder.id, isPrivate));

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _EmptyVault extends VaultNotifier {
  @override
  Future<VaultState> build() async =>
      const VaultState(credentials: [], decrypted: {}, offline: false);
}

void main() {
  test('a server without the setting means public', () {
    final f = FolderNode.fromJson({'id': 'a', 'name': 'A'});
    expect((f.isPrivate, f.isOwner), (false, false));
  });

  test('a private group is still marked private offline', () async {
    final db = AppDatabase.forTesting(NativeDatabase.memory());
    addTearDown(db.close);
    await db.replaceCachedCredentialGroups([
      CredentialGroupSummary.fromJson({'id': 'g', 'name': 'G', 'icon': 'x', 'isPrivate': true, 'isOwner': true}),
    ]);
    expect((await db.getCachedCredentialGroups()).single.isPrivate, isTrue);
  });

  testWidgets('only the creator can switch a folder, and not inside a private one', (tester) async {
    final fake = _FakeFolders([
      FolderNode.fromJson(_json('mine', isPrivate: true, children: [_json('inside', isPrivate: true)])),
      FolderNode.fromJson(_json('open')),
      FolderNode.fromJson(_json('theirs', isOwner: false)),
    ]);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        folderRepositoryProvider.overrideWithValue(fake),
        vaultProvider.overrideWith(_EmptyVault.new),
        canMaintainProvider.overrideWithValue(true),
      ],
      child: const MaterialApp(home: FoldersScreen()),
    ));
    await tester.pumpAndSettle();
    expect(find.byIcon(Icons.lock_outline), findsNWidgets(2));

    Future<void> openMenu(String id) async {
      await tester.tap(find.byKey(ValueKey('folder_menu_$id')));
      await tester.pumpAndSettle();
    }

    for (final id in ['inside', 'theirs']) {
      await openMenu(id);
      expect(find.text('Rename'), findsOneWidget);
      expect(find.text('Make public'), findsNothing);
      expect(find.text('Make private'), findsNothing);
      await tester.tapAt(const Offset(1, 1));
      await tester.pumpAndSettle();
    }

    await openMenu('open');
    await tester.tap(find.text('Make private'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Make private'));
    await tester.pumpAndSettle();
    await openMenu('mine');
    await tester.tap(find.text('Make public'));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Cancel'));
    await tester.pumpAndSettle();
    expect(fake.calls, [('open', true)]);
  });
}
