import 'dart:convert';

import 'package:cryptography/cryptography.dart' as cg;
import 'package:drift/native.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pointycastle/export.dart' as pc;
import 'package:xcred_mobile/core/auth/auth_session.dart';
import 'package:xcred_mobile/core/auth/roles.dart';
import 'package:xcred_mobile/core/crypto/crypto_service.dart';
import 'package:xcred_mobile/core/db/app_database.dart';
import 'package:xcred_mobile/core/models/credential_models.dart';
import 'package:xcred_mobile/core/models/folder_tag_models.dart';
import 'package:xcred_mobile/core/providers/core_providers.dart';
import 'package:xcred_mobile/core/providers/vault_providers.dart';
import 'package:xcred_mobile/core/vault/credential_group_repository.dart';
import 'package:xcred_mobile/core/vault/credential_repository.dart';
import 'package:xcred_mobile/core/vault/folder_repository.dart';
import 'package:xcred_mobile/core/vault/tag_repository.dart';
import 'package:xcred_mobile/features/credentials/credential_form_screen.dart';
import 'package:xcred_mobile/features/credentials/widgets/credential_action_sheets.dart';

CredentialListItem _cred({bool canEdit = true, bool canManage = true}) => CredentialListItem(
      id: 'c1',
      type: 'SecureNote',
      encryptedData: 'old-data',
      dataIv: 'old-iv',
      encryptedCredentialKey: 'wrapped-key',
      ownerId: 'someone-else',
      ownerUsername: 'owner',
      isShared: true,
      canEdit: canEdit,
      canManage: canManage,
      createdAt: DateTime(2026, 1, 1),
      updatedAt: DateTime(2026, 8, 15),
      tags: const [],
    );

class _FakeCredentials implements CredentialRepository {
  _FakeCredentials(this.cred);
  final CredentialListItem cred;
  Map<String, dynamic>? saved;

  @override
  Future<CredentialListItem?> getById(String id) async => cred;

  @override
  Future<CredentialWriteResult> update(String id, Map<String, dynamic> body, DateTime base) async {
    saved = body;
    throw StateError('stop here: the test only looks at what was sent');
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _FakeFolders implements FolderRepository {
  @override
  Future<List<FolderNode>> getAll() async => const [];
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _FakeGroups implements CredentialGroupRepository {
  @override
  Future<VaultFetchResult<CredentialGroupSummary>> getAll() async =>
      const VaultFetchResult(items: [], servedFromCache: false);
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _FakeTags implements TagRepository {
  @override
  Future<List<TagSummary>> getAll() async => const [];
  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _FixedSession extends AuthSessionNotifier {
  @override
  AuthSession? build() => _session;
}

/// Records which key an edit is encrypted with; "keys" and ciphertext are plain text.
class _FakeCrypto implements CryptoService {
  String? encryptedWith;

  @override
  Future<Map<String, dynamic>> decryptCredentialFields({
    required String encryptedData,
    required String dataIv,
    required String encryptedCredentialKey,
    required pc.RSAPrivateKey privateKey,
  }) async =>
      {'name': 'Old name', 'notes': ''};

  @override
  cg.SecretKey decryptKeyWithPrivateKey(pc.RSAPrivateKey privateKey, String encryptedKeyB64) =>
      cg.SecretKey(utf8.encode('key-of:$encryptedKeyB64'));

  @override
  Future<AesGcmCiphertext> encrypt(cg.SecretKey key, String plaintext) async {
    encryptedWith = utf8.decode(await key.extractBytes());
    return AesGcmCiphertext(ciphertextB64: plaintext, ivB64: 'new-iv');
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

final _session = AuthSession(
  userId: 'me',
  username: 'me',
  email: 'me@example.com',
  role: 'Maintainer',
  accessToken: '',
  refreshToken: '',
  expiresAt: DateTime(2030),
  publicKeySpkiB64: '',
  masterKey: null,
  privateKey: pc.RSAPrivateKey(BigInt.from(33), BigInt.from(7), BigInt.from(3), BigInt.from(11)),
);

void main() {
  test('roles: unknown values fall back to least privilege', () {
    expect(roleInfo('Maintainer').label, 'Maintainer');
    expect(roleInfo('something new').value, 'ReadOnly');
    expect(canMaintain('Admin'), isTrue);
    expect(canMaintain('Maintainer'), isTrue);
    expect(canMaintain('ReadOnly'), isFalse);
    expect(canMaintain(null), isFalse);
  });

  test('what we may do with a credential survives the offline cache', () async {
    final db = AppDatabase.forTesting(NativeDatabase.memory());
    addTearDown(db.close);
    await db.replaceCachedCredentials([_cred(canEdit: true, canManage: false)]);
    final c = (await db.getCachedCredentials()).single;
    expect((c.canEdit, c.canManage), (true, false));
  });

  test('a version 3 cache is upgraded in place', () async {
    final db = AppDatabase.forTesting(NativeDatabase.memory(setup: (raw) {
      raw.execute('CREATE TABLE server_config (id INTEGER NOT NULL DEFAULT 1 PRIMARY KEY, '
          'base_url TEXT NOT NULL, last_connected_at INTEGER NOT NULL DEFAULT 0)');
      raw.execute('CREATE TABLE cached_credentials (id TEXT NOT NULL PRIMARY KEY, type TEXT NOT NULL, '
          'encrypted_data TEXT NOT NULL, data_iv TEXT NOT NULL, encrypted_credential_key TEXT NOT NULL, '
          'expiry_date INTEGER, folder_id TEXT, folder_name TEXT, credential_group_id TEXT, '
          'credential_group_name TEXT, owner_id TEXT NOT NULL, owner_username TEXT NOT NULL, '
          'is_shared INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL, '
          "updated_at INTEGER NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]')");
      raw.execute('CREATE TABLE cached_credential_groups (id TEXT NOT NULL PRIMARY KEY, '
          'name TEXT NOT NULL, icon TEXT NOT NULL, team_group_id TEXT, '
          'credential_count INTEGER NOT NULL DEFAULT 0)');
      raw.execute('CREATE TABLE pending_mutations (id INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT, '
          "entity_type TEXT NOT NULL DEFAULT 'credential', entity_id TEXT NOT NULL, "
          "operation TEXT NOT NULL DEFAULT 'update', payload_json TEXT NOT NULL, "
          'base_updated_at INTEGER NOT NULL, created_at INTEGER NOT NULL DEFAULT 0)');
      raw.execute("INSERT INTO cached_credentials (id, type, encrypted_data, data_iv, "
          "encrypted_credential_key, owner_id, owner_username, created_at, updated_at) "
          "VALUES ('a', 'SecureNote', 'd', 'iv', 'k', 'me', 'me', 0, 0)");
      raw.execute("INSERT INTO cached_credential_groups (id, name, icon) VALUES ('g', 'Bank', 'x')");
      raw.execute('PRAGMA user_version = 3');
    }));
    addTearDown(db.close);
    final c = (await db.getCachedCredentials()).single;
    expect((c.id, c.canEdit, c.canManage), ('a', true, true));
    final group = (await db.getCachedCredentialGroups()).single;
    expect((group.canManage, group.isPrivate), (true, false));
  });

  testWidgets('the row menu only offers what the role allows', (tester) async {
    Future<void> open({required bool canEdit, required bool canManage}) async {
      await tester.pumpWidget(MaterialApp(
        key: UniqueKey(),
        home: Builder(
          builder: (context) => TextButton(
            onPressed: () => showCredentialActionsSheet(context,
                showCopyPassword: true, canEdit: canEdit, canManage: canManage),
            child: const Text('open'),
          ),
        ),
      ));
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
    }

    await open(canEdit: false, canManage: false); // read-only
    expect(find.text('Copy Password'), findsOneWidget);
    for (final t in ['Edit', 'Move to Folder…', 'Move to Credential Group…', 'Delete']) {
      expect(find.text(t), findsNothing);
    }
    await open(canEdit: true, canManage: false); // maintainer
    expect(find.text('Edit'), findsOneWidget);
    expect(find.text('Move to Folder…'), findsOneWidget);
    expect(find.text('Delete'), findsNothing);
  });

  group('editing', () {
    late _FakeCredentials repo;

    Future<void> pumpForm(WidgetTester tester, CredentialListItem cred, CryptoService service) async {
      repo = _FakeCredentials(cred);
      await tester.pumpWidget(ProviderScope(
        overrides: [
          authSessionProvider.overrideWith(() => _FixedSession()),
          cryptoServiceProvider.overrideWithValue(service),
          credentialRepositoryProvider.overrideWithValue(repo),
          folderRepositoryProvider.overrideWithValue(_FakeFolders()),
          credentialGroupRepositoryProvider.overrideWithValue(_FakeGroups()),
          tagRepositoryProvider.overrideWithValue(_FakeTags()),
          canMaintainProvider.overrideWithValue(true),
        ],
        child: const MaterialApp(home: CredentialFormScreen(credentialId: 'c1')),
      ));
      await tester.pumpAndSettle();
    }

    testWidgets('keeps the credential key, so shares and attachments stay readable', (tester) async {
      final fake = _FakeCrypto();
      await pumpForm(tester, _cred(canManage: false), fake);
      expect(find.text('Old name'), findsOneWidget);
      await tester.enterText(find.widgetWithText(TextFormField, 'Old name'), 'New name');
      final save = find.byType(FilledButton).last;
      await tester.ensureVisible(save);
      await tester.tap(save);
      await tester.pumpAndSettle();

      expect(repo.saved, isNotNull);
      expect(repo.saved!['encryptedCredentialKey'], 'wrapped-key');
      expect(repo.saved!['expectedDataIv'], 'old-iv');
      expect(repo.saved!['dataIv'], 'new-iv');
      expect((jsonDecode(repo.saved!['encryptedData'] as String) as Map)['name'], 'New name');
      expect(fake.encryptedWith, 'key-of:wrapped-key');
    });

    testWidgets('is refused for a view-only credential', (tester) async {
      await pumpForm(tester, _cred(canEdit: false, canManage: false), _FakeCrypto());
      expect(find.text('You can only view this credential.'), findsOneWidget);
    });
  });
}
