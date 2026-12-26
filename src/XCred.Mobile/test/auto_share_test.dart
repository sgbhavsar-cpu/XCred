import 'dart:convert';
import 'dart:typed_data';

import 'package:cryptography/cryptography.dart' as cg;
import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pointycastle/export.dart' as pc;
import 'package:xcred_mobile/core/auth/auth_session.dart';
import 'package:xcred_mobile/core/crypto/crypto_service.dart';
import 'package:xcred_mobile/core/models/share_models.dart';
import 'package:xcred_mobile/core/models/team_models.dart';
import 'package:xcred_mobile/core/providers/auto_share_providers.dart';
import 'package:xcred_mobile/core/providers/core_providers.dart';
import 'package:xcred_mobile/core/providers/share_providers.dart';
import 'package:xcred_mobile/core/providers/team_providers.dart';
import 'package:xcred_mobile/core/providers/vault_providers.dart';
import 'package:xcred_mobile/core/session/auto_share_gate.dart';
import 'package:xcred_mobile/core/vault/shares_repository.dart';
import 'package:xcred_mobile/features/credentials/widgets/credential_shares_sheet.dart';
import 'package:xcred_mobile/features/credentials/widgets/scope_share_sheet.dart';

const _userRule = ShareRule(id: 'r2', folderId: 'f1', name: 'Servers', username: 'bob');

class _FakeRepo implements SharesRepository {
  _FakeRepo({this.pending = const [], this.rules = const []});
  List<PendingShare> pending;
  List<ShareRule> rules;
  final List<Map<String, dynamic>> completed = [];
  final List<({String? folderId, String? groupId, String? userId, String? teamId})> created = [];
  final List<String> removed = [];
  bool failNext = false;

  @override
  Future<List<PendingShare>> getPending() async => pending;

  @override
  Future<void> completeAutomatic(List<Map<String, dynamic>> items) async {
    if (failNext) {
      failNext = false;
      throw StateError('offline');
    }
    completed.addAll(items);
    pending = const [];
  }

  @override
  Future<List<ShareRule>> getRules() async =>
      [for (final r in rules) if (!removed.contains(r.id)) r];

  @override
  Future<List<SharedCredentialSummary>> getSharedByMe() async => const [];

  @override
  Future<void> createRule({
    String? folderId,
    String? credentialGroupId,
    String? userId,
    String? teamId,
    DateTime? expiresAt,
  }) async =>
      created.add((folderId: folderId, groupId: credentialGroupId, userId: userId, teamId: teamId));

  @override
  Future<int> removeRule(String ruleId) async {
    removed.add(ruleId);
    return 2;
  }

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

/// "Wraps" a key by naming the recipient's public key, so tests can read who got what.
class _FakeCrypto implements CryptoService {
  @override
  cg.SecretKey decryptKeyWithPrivateKey(pc.RSAPrivateKey privateKey, String keyB64) {
    if (keyB64 == 'broken') throw StateError('not ours');
    return cg.SecretKey(utf8.encode(keyB64));
  }

  @override
  Future<String> encryptKeyWithPublicKey(String publicKey, cg.SecretKey key) async =>
      '${utf8.decode(await key.extractBytes())}>$publicKey';

  @override
  dynamic noSuchMethod(Invocation invocation) => super.noSuchMethod(invocation);
}

class _Session extends AuthSessionNotifier {
  _Session(this.initial);
  final AuthSession? initial;
  @override
  AuthSession? build() => initial;
}

class _Url extends ServerBaseUrlNotifier {
  @override
  Future<String?> build() async => 'http://x';
}

class _Teams extends TeamsNotifier {
  @override
  Future<List<TeamSummary>> build() async => [
        TeamSummary.fromJson({
          'id': 't1',
          'name': 'Ops',
          'memberCount': 3,
          'myRole': '',
          'createdAt': '2026-10-01T00:00:00Z',
        }),
      ];
}

class _Users extends UsersNotifier {
  @override
  Future<List<UserSummary>> build() async =>
      const [UserSummary(id: 'u1', username: 'bob', email: 'b@example.com', publicKey: 'PB')];
}

AuthSession _session(pc.RSAPrivateKey key) => AuthSession(
      userId: 'me',
      username: 'me',
      email: 'me@example.com',
      role: 'Admin',
      accessToken: 'x',
      refreshToken: '',
      expiresAt: DateTime(2030),
      publicKeySpkiB64: '',
      masterKey: null,
      privateKey: key,
    );
final _smallKey =
    pc.RSAPrivateKey(BigInt.from(33), BigInt.from(7), BigInt.from(3), BigInt.from(11));

PendingShare _pending(String id, {String key = 'K', String via = 'team Ops'}) => PendingShare(
      credentialId: id,
      dataIv: 'iv-$id',
      encryptedCredentialKey: key,
      recipients: [(userId: 'u1', username: 'bob', publicKey: 'PB', via: via)],
    );

class _Adapter implements HttpClientAdapter {
  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async =>
      ResponseBody.fromString('{"success":true,"data":1}', 200, headers: {
        'content-type': ['application/json'],
        'x-access-removed': ['3'],
      });
  @override
  void close({bool force = false}) {}
}

void main() {
  group('sync', () {
    test('wraps each key for its recipients; one unreadable credential does not stop the rest',
        () async {
      final repo = _FakeRepo(pending: [
        _pending('a'),
        _pending('bad', key: 'broken'),
        _pending('b', via: 'folder Servers; team Ops'),
      ]);
      final c = ProviderContainer(overrides: [
        sharesRepositoryProvider.overrideWithValue(repo),
        cryptoServiceProvider.overrideWithValue(_FakeCrypto()),
        authSessionProvider.overrideWith(() => _Session(_session(_smallKey))),
      ]);
      addTearDown(c.dispose);
      final done = await c.read(autoShareProvider).sync();
      expect(repo.completed, [
        {'credentialId': 'a', 'userId': 'u1', 'dataIv': 'iv-a', 'encryptedCredentialKey': 'K>PB'},
        {'credentialId': 'b', 'userId': 'u1', 'dataIv': 'iv-b', 'encryptedCredentialKey': 'K>PB'},
      ]);
      expect(done.message,
          '2 of your credentials are now shared with bob (team Ops, folder Servers).');
    });

    test('a failed run leaves the queue usable', () async {
      final repo = _FakeRepo(pending: [_pending('a')])..failNext = true;
      final c = ProviderContainer(overrides: [
        sharesRepositoryProvider.overrideWithValue(repo),
        cryptoServiceProvider.overrideWithValue(_FakeCrypto()),
        authSessionProvider.overrideWith(() => _Session(_session(_smallKey))),
      ]);
      addTearDown(c.dispose);
      final sharer = c.read(autoShareProvider);
      await expectLater(sharer.sync(), throwsStateError);
      expect((await sharer.sync()).credentials, 1);
    });

    test('with real keys, the recipient can open what was shared', () async {
      final crypto = CryptoService();
      final me = crypto.generateKeyPair(), bob = crypto.generateKeyPair();
      final key = await crypto.generateCredentialKey();
      final repo = _FakeRepo(pending: [
        PendingShare(
          credentialId: 'a',
          dataIv: 'iv',
          encryptedCredentialKey: await crypto.encryptKeyWithPublicKey(me.publicKeySpkiB64, key),
          recipients: [(userId: 'u1', username: 'bob', publicKey: bob.publicKeySpkiB64, via: 'x')],
        ),
      ]);
      final c = ProviderContainer(overrides: [
        sharesRepositoryProvider.overrideWithValue(repo),
        authSessionProvider.overrideWith(
            () => _Session(_session(decodePkcs8(base64.decode(me.privateKeyPkcs8B64))))),
      ]);
      addTearDown(c.dispose);
      await c.read(autoShareProvider).sync();
      final opened = crypto.decryptKeyWithPrivateKey(
          decodePkcs8(base64.decode(bob.privateKeyPkcs8B64)),
          repo.completed.single['encryptedCredentialKey'] as String);
      expect(await opened.extractBytes(), await key.extractBytes());
    }, timeout: const Timeout(Duration(minutes: 2)));
  });

  test('only requests that can alter sharing announce a change', () async {
    final c = ProviderContainer(overrides: [
      serverBaseUrlProvider.overrideWith(_Url.new),
      authSessionProvider.overrideWith(() => _Session(null)),
    ]);
    addTearDown(c.dispose);
    c.listen(dioProvider, (_, _) {});
    await c.read(serverBaseUrlProvider.future);
    final seen = <int>[];
    c.listen(vaultChangeProvider, (_, v) => seen.add(v.accessRemoved));
    final dio = c.read(dioProvider)..httpClientAdapter = _Adapter();
    await dio.get<dynamic>('/api/credentials');
    await dio.post<dynamic>('/api/shares/automatic');
    await dio.post<dynamic>('/api/credentials/1/copy');
    await Future<void>.delayed(Duration.zero);
    expect(seen, isEmpty);
    await dio.put<dynamic>('/api/credentials/1');
    await Future<void>.delayed(Duration.zero);
    expect(seen, [3]);
  });

  testWidgets('unlocking shares what is outstanding and says so until dismissed', (tester) async {
    final repo = _FakeRepo(pending: [_pending('a')]);
    final c = ProviderContainer(overrides: [
      sharesRepositoryProvider.overrideWithValue(repo),
      cryptoServiceProvider.overrideWithValue(_FakeCrypto()),
    ]);
    addTearDown(c.dispose);
    await tester.pumpWidget(UncontrolledProviderScope(
      container: c,
      child: MaterialApp(
        builder: (context, child) => AutoShareGate(child: child!),
        home: const Scaffold(body: Text('home')),
      ),
    ));
    expect(repo.completed, isEmpty);
    c.read(authSessionProvider.notifier).setSession(_session(_smallKey));
    await tester.pumpAndSettle();
    expect(repo.completed, hasLength(1));
    final notice = find.text('1 of your credentials is now shared with bob (team Ops).');
    expect(notice, findsOneWidget);
    await tester.pump(const Duration(seconds: 30));
    expect(notice, findsOneWidget);
    await tester.tap(find.text('OK'));
    await tester.pumpAndSettle();
    expect(notice, findsNothing);

    // After a change of our own: a passing message, and what a move took away.
    repo.pending = [_pending('b')];
    c.read(vaultChangeProvider.notifier).changed(2);
    await tester.pump();
    await tester.pump(const Duration(milliseconds: 100));
    expect(find.textContaining('sharing ended for 2 credentials'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pumpAndSettle();
    expect(repo.completed, hasLength(2));

    c.read(authSessionProvider.notifier).clear();
    await tester.pumpAndSettle();
  });

  group('share sheet', () {
    late _FakeRepo repo;
    Future<void> open(WidgetTester tester,
        {bool admin = true, bool isPrivate = false, List<ShareRule> rules = const []}) async {
      repo = _FakeRepo(rules: rules);
      await tester.pumpWidget(ProviderScope(
        key: UniqueKey(),
        overrides: [
          sharesRepositoryProvider.overrideWithValue(repo),
          usersProvider.overrideWith(_Users.new),
          teamsProvider.overrideWith(_Teams.new),
          isAdminProvider.overrideWithValue(admin),
        ],
        child: MaterialApp(
          home: Scaffold(
            body: Builder(
              builder: (context) => TextButton(
                onPressed: () => showScopeShareSheet(context,
                    isFolder: true, id: 'f1', name: 'Servers', isPrivate: isPrivate),
                child: const Text('open'),
              ),
            ),
          ),
        ),
      ));
      await tester.tap(find.text('open'));
      await tester.pumpAndSettle();
    }

    testWidgets('teams are offered to an Admin only, and never for a private folder',
        (tester) async {
      for (final (admin, isPrivate, offered) in [
        (true, false, true),
        (false, false, false),
        (true, true, false),
      ]) {
        await open(tester, admin: admin, isPrivate: isPrivate);
        await tester.tap(find.byKey(const ValueKey('scope_share_target')));
        await tester.pumpAndSettle();
        expect(find.text('Team Ops'), offered ? findsOneWidget : findsNothing);
        expect(find.text('bob'), findsOneWidget);
      }
    });

    testWidgets('sharing with a team sends the folder rule', (tester) async {
      await open(tester);
      await tester.tap(find.byKey(const ValueKey('scope_share_target')));
      await tester.pumpAndSettle();
      await tester.tap(find.text('Team Ops'));
      await tester.pumpAndSettle();
      expect(find.textContaining("Every member sees all members' credentials"), findsOneWidget);
      await tester.tap(find.byKey(const ValueKey('scope_share_submit')));
      await tester.pumpAndSettle();
      expect(repo.created.single, (folderId: 'f1', groupId: null, userId: null, teamId: 't1'));
    });

    testWidgets('stopping a user says individual shares go too', (tester) async {
      await open(tester, rules: [_userRule]);
      await tester.tap(find.text('Stop sharing'));
      await tester.pumpAndSettle();
      expect(find.textContaining('including any you shared with them one by one'), findsOneWidget);
      await tester.tap(find.widgetWithText(FilledButton, 'Stop sharing'));
      await tester.pumpAndSettle();
      expect(repo.removed, ['r2']);
      expect(find.textContaining('can still open 2 credentials here'), findsOneWidget);
    });
  });

  testWidgets('an automatic share is explained, not editable', (tester) async {
    final share = SharedCredentialSummary(
      id: 's1',
      credentialId: 'c1',
      encryptedData: '',
      dataIv: '',
      encryptedCredentialKey: '',
      credentialType: 'WebsiteLogin',
      sharedByUsername: 'me',
      sharedWithUserId: 'u1',
      sharedWithUsername: 'bob',
      untilChanged: false,
      createdAt: DateTime(2026, 10, 1),
      isRevoked: false,
      isAutomatic: true,
      via: 'team Ops',
    );
    await tester.pumpWidget(ProviderScope(
      overrides: [sharesByCredentialProvider.overrideWith(() => _OneShare(share))],
      child: MaterialApp(
        home: Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () =>
                  showCredentialSharesSheet(context, credentialId: 'c1', credentialName: 'Portal'),
              child: const Text('open'),
            ),
          ),
        ),
      ),
    ));
    await tester.tap(find.text('open'));
    await tester.pumpAndSettle();
    expect(find.textContaining('Shared automatically through team Ops'), findsOneWidget);
    expect(find.byKey(const ValueKey('share_stop_s1')), findsNothing);
    expect(find.byKey(const ValueKey('share_save_s1')), findsNothing);
  });
}

class _OneShare extends SharesByCredentialNotifier {
  _OneShare(this.share);
  final SharedCredentialSummary share;
  @override
  Future<Map<String, List<SharedCredentialSummary>>> build() async => {
        'c1': [share],
      };
}
