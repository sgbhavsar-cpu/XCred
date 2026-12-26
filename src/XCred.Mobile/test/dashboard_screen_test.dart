import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pointycastle/export.dart' as pc;
import 'package:xcred_mobile/core/auth/auth_session.dart';
import 'package:xcred_mobile/core/models/admin_models.dart';
import 'package:xcred_mobile/core/models/credential_models.dart';
import 'package:xcred_mobile/core/providers/admin_providers.dart';
import 'package:xcred_mobile/core/providers/core_providers.dart';
import 'package:xcred_mobile/core/providers/share_providers.dart';
import 'package:xcred_mobile/core/providers/vault_providers.dart';
import 'package:xcred_mobile/features/dashboard/dashboard_screen.dart';
import 'package:xcred_mobile/features/dashboard/my_vault_view.dart';
import 'package:xcred_mobile/features/dashboard/team_view.dart';

class _Vault extends VaultNotifier {
  @override
  Future<VaultState> build() async => VaultState(
    credentials: [
      CredentialListItem.fromJson(const {
        'id': 'a',
        'type': 'WebsiteLogin',
        'encryptedData': '',
        'dataIv': '',
        'encryptedCredentialKey': '',
        'folderName': 'A folder with quite a long name indeed',
        'expiryDate': '2020-01-01T00:00:00Z',
        'ownerId': 'me',
        'ownerUsername': 'me',
        'createdAt': '2026-01-01T00:00:00Z',
        'updatedAt': '2026-01-01T00:00:00Z',
      }),
    ],
    decrypted: const {
      'a': DecryptedCredentialMeta(
        name: 'Head office firewall with a very long name',
        subtitle: 'administrator@example.com',
        searchText: 'head office firewall',
        weakPassword: true,
      ),
    },
    offline: false,
  );
}

class _Session extends AuthSessionNotifier {
  @override
  AuthSession? build() => AuthSession(
    userId: 'me',
    username: 'me',
    email: 'me@example.com',
    role: 'Admin',
    accessToken: 'x',
    refreshToken: '',
    expiresAt: DateTime(2030),
    publicKeySpkiB64: '',
    masterKey: null,
    privateKey: pc.RSAPrivateKey(
      BigInt.from(33),
      BigInt.from(7),
      BigInt.from(3),
      BigInt.from(11),
    ),
  );
}

class _Users extends AdminUsersNotifier {
  @override
  Future<List<AdminUserSummary>> build() async => [
    AdminUserSummary(
      id: 'n',
      username: 'newcomer',
      email: 'a-rather-long-address@example.com',
      role: 'ReadOnly',
      isActive: true,
      isApproved: false,
      createdAt: DateTime(2026),
    ),
  ];
}

void main() {
  testWidgets('both dashboard tabs fit a small phone', (tester) async {
    tester.view.physicalSize = const Size(360, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    await tester.pumpWidget(
      ProviderScope(
        overrides: [
          authSessionProvider.overrideWith(_Session.new),
          vaultProvider.overrideWith(_Vault.new),
          isAdminProvider.overrideWithValue(true),
          adminUsersProvider.overrideWith(_Users.new),
          sharedContainersProvider.overrideWith(
            (ref) async => (
              received: <SharedContainer>[],
              given: [
                const SharedContainer(
                  id: 'r',
                  kind: SharedKind.folder,
                  title: 'SSM',
                  recipient: 'team IT',
                ),
              ],
            ),
          ),
          teamActivityProvider.overrideWith((ref) async => <AuditLogEntry>[]),
        ],
        child: const MaterialApp(home: DashboardScreen()),
      ),
    );
    await tester.pumpAndSettle();
    final list = find
        .descendant(
          of: find.byType(MyVaultView),
          matching: find.byType(Scrollable),
        )
        .first;
    await tester.scrollUntilVisible(
      find.text('Vault health: 0 / 100'),
      200,
      scrollable: list,
    );
    await tester.scrollUntilVisible(
      find.text('1 weak password'),
      100,
      scrollable: list,
    );
    await tester.tap(find.text('1 weak password'));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(
      find.text('Needs attention'),
      200,
      scrollable: list,
    );
    expect(tester.takeException(), isNull);

    await tester.tap(find.text('Team'));
    await tester.pumpAndSettle();
    expect(find.text('newcomer'), findsWidgets);
    expect(find.text('Approve'), findsOneWidget);
    expect(tester.takeException(), isNull);
  });
}
