import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xcred_mobile/core/models/share_models.dart';
import 'package:xcred_mobile/core/models/team_models.dart';
import 'package:xcred_mobile/core/providers/share_providers.dart';
import 'package:xcred_mobile/core/providers/team_providers.dart';
import 'package:xcred_mobile/core/vault/shares_repository.dart';
import 'package:xcred_mobile/core/vault/teams_repository.dart';
import 'package:xcred_mobile/features/shares/shares_screen.dart';

SharedCredentialSummary _share(String id, {bool automatic = false}) => SharedCredentialSummary(
      id: id,
      credentialId: id,
      encryptedData: '',
      dataIv: '',
      encryptedCredentialKey: '',
      credentialType: 'SecureNote',
      sharedByUsername: 'me',
      sharedWithUsername: 'bob',
      untilChanged: false,
      createdAt: DateTime(2026),
      isRevoked: false,
      isAutomatic: automatic,
    );

class _Shares implements SharesRepository {
  final removed = <String>[];

  @override
  Future<List<SharedCredentialSummary>> getSharedByMe() async =>
      [_share('a', automatic: true), _share('b', automatic: true), _share('c')];
  @override
  Future<List<SharedCredentialSummary>> getSharedWithMe() async => const [];
  @override
  Future<List<ShareRule>> getRules() async => [
        if (!removed.contains('r1'))
          const ShareRule(id: 'r1', folderId: 'f1', name: 'SSM', teamId: 't1', teamName: 'IT'),
      ];
  @override
  Future<List<ShareRule>> getReceivedRules() async => const [];
  @override
  Future<int> removeRule(String ruleId) async {
    removed.add(ruleId);
    return 0;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Teams implements TeamsRepository {
  @override
  Future<List<TeamSummary>> getAll() async => const [];
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

void main() {
  testWidgets('lists the shared folder once instead of its credentials, and stops it',
      (tester) async {
    final repo = _Shares();
    await tester.pumpWidget(ProviderScope(
      overrides: [
        sharesRepositoryProvider.overrideWithValue(repo),
        teamsRepositoryProvider.overrideWithValue(_Teams()),
      ],
      child: const MaterialApp(home: SharesScreen()),
    ));
    await tester.pumpAndSettle();
    await tester.tap(find.text('Shared By Me'));
    await tester.pumpAndSettle();

    expect(find.text('SSM'), findsOneWidget);
    // Only the credential shared by hand is listed; the two that come with the folder are not.
    expect(find.text('Credentials shared one by one (1)'), findsOneWidget);
    expect(find.byTooltip('Revoke'), findsOneWidget);

    await tester.tap(find.byTooltip('Stop sharing'));
    await tester.pumpAndSettle();
    await tester.tap(find.widgetWithText(FilledButton, 'Stop sharing'));
    await tester.pumpAndSettle();
    expect(repo.removed, ['r1']);
    expect(find.text('SSM'), findsNothing);
  });
}
