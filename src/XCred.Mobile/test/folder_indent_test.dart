import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xcred_mobile/core/models/credential_models.dart';
import 'package:xcred_mobile/core/models/folder_tag_models.dart';
import 'package:xcred_mobile/core/models/share_models.dart';
import 'package:xcred_mobile/core/providers/share_providers.dart';
import 'package:xcred_mobile/core/providers/vault_providers.dart';
import 'package:xcred_mobile/core/vault/folder_repository.dart';
import 'package:xcred_mobile/features/folders/folders_screen.dart';

const _depths = 6;

class _FakeFolders implements FolderRepository {
  @override
  Future<List<FolderNode>> getAll() async {
    var nodes = <FolderNode>[];
    for (var d = _depths - 1; d >= 0; d--) {
      nodes = [FolderNode(id: 'f$d', name: 'f$d', credentialCount: 1, children: nodes)];
    }
    return nodes;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Vault extends VaultNotifier {
  @override
  Future<VaultState> build() async => VaultState(
        credentials: [
          for (var d = 0; d < _depths; d++)
            CredentialListItem(
              id: 'c$d', type: 'SecureNote', encryptedData: '', dataIv: '', encryptedCredentialKey: '',
              folderId: 'f$d', ownerId: 'me', ownerUsername: 'me', isShared: false,
              createdAt: DateTime(2026), updatedAt: DateTime(2026), tags: const [],
            ),
        ],
        decrypted: const {},
        offline: false,
      );
}

class _NoShares extends SharesByCredentialNotifier {
  @override
  Future<Map<String, List<SharedCredentialSummary>>> build() async => {};
}

void main() {
  testWidgets('credentials sit inside their own folder at every depth', (tester) async {
    tester.view.physicalSize = const Size(400, 2400);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(ProviderScope(
      overrides: [
        folderRepositoryProvider.overrideWithValue(_FakeFolders()),
        vaultProvider.overrideWith(_Vault.new),
        canMaintainProvider.overrideWithValue(true),
        sharesByCredentialProvider.overrideWith(_NoShares.new),
      ],
      child: const MaterialApp(home: FoldersScreen()),
    ));
    await tester.pumpAndSettle();
    final gaps = <double>{};
    for (var d = 0; d < _depths; d++) {
      await tester.tap(find.text('f$d'));
      await tester.pumpAndSettle();
      final folder = find.ancestor(of: find.text('f$d'), matching: find.byType(ListTile)).first;
      final folderIcon = find.descendant(of: folder, matching: find.byIcon(Icons.folder_outlined));
      // Rows are in tree order, so with folders 0..d open the d-th credential is this folder's.
      final credIcon = find.text('📝').at(d);
      gaps.add(tester.getTopLeft(credIcon).dx - tester.getTopLeft(folderIcon).dx);
    }
    expect(gaps, {32.0});
    expect(tester.takeException(), isNull);
  });
}
