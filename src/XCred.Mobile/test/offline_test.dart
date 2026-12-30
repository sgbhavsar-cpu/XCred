import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:drift/native.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pointycastle/export.dart' as pc;
import 'package:xcred_mobile/core/api/api_response.dart';
import 'package:xcred_mobile/core/api/offline_interceptors.dart';
import 'package:xcred_mobile/core/auth/auth_session.dart';
import 'package:xcred_mobile/core/db/app_database.dart';
import 'package:xcred_mobile/core/providers/admin_providers.dart';
import 'package:xcred_mobile/core/providers/core_providers.dart';
import 'package:xcred_mobile/core/providers/offline_providers.dart';
import 'package:xcred_mobile/core/providers/settings_providers.dart';
import 'package:xcred_mobile/core/providers/share_providers.dart';
import 'package:xcred_mobile/core/providers/team_providers.dart';
import 'package:xcred_mobile/core/providers/vault_providers.dart';

const _when = '2026-01-01T00:00:00Z';

/// Stands in for the API: single-use refresh tokens, expiring access tokens, and a switch for
/// losing the connection.
class _Server implements HttpClientAdapter {
  bool online = true;
  String access = 'access-1';
  String refresh = 'refresh-1';
  int renewals = 0;
  String? refreshError;
  final calls = <String>[];
  var attachmentIds = <String>['f1'];

  Object? _data(String path) {
    if (path == '/api/credentials') {
      return [
        {
          'id': 'c1', 'type': 'WebsiteLogin', 'encryptedData': 'x', 'dataIv': 'x',
          'encryptedCredentialKey': 'x', 'ownerId': 'me', 'ownerUsername': 'me',
          'createdAt': _when, 'updatedAt': _when,
          'attachments': [
            for (final id in attachmentIds)
              {
                'id': id, 'encryptedFileName': 'n', 'fileNameIv': 'iv',
                'encryptedMimeType': 'm', 'mimeTypeIv': 'iv', 'fileSizeBytes': 3,
                'uploadedAt': _when,
              },
          ],
        },
      ];
    }
    if (path.contains('/attachments/')) return {'encryptedData': 'bytes of $path'};
    if (path == '/api/auth/profile') {
      return {
        'id': 'me', 'username': 'me', 'email': 'me@example.com', 'role': 'Admin',
        'createdAt': _when,
      };
    }
    if (path == '/api/credential-groups') {
      return [
        {'id': 'g1', 'name': 'Bank', 'icon': 'bank', 'credentialCount': 1},
      ];
    }
    if (path == '/api/groups') {
      return [
        {'id': 't1', 'name': 'Ops', 'createdAt': _when},
      ];
    }
    if (path == '/api/admin/audit-log') {
      return {'items': <Object>[], 'totalCount': 0, 'page': 1, 'pageSize': 50};
    }
    if (path.startsWith('/api/groups/')) return {'id': 't1', 'name': 'Ops', 'createdAt': _when};
    if (path == '/api/dashboard' || path.startsWith('/api/credential-groups/')) {
      return <String, dynamic>{'id': path};
    }
    return <Object>[];
  }

  ResponseBody _json(int status, Object body) => ResponseBody.fromString(
        jsonEncode(body),
        status,
        headers: {
          Headers.contentTypeHeader: [Headers.jsonContentType],
        },
      );

  @override
  Future<ResponseBody> fetch(
      RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    if (!online) throw const SocketException('offline');
    final path = options.uri.path;
    calls.add(path);
    if (path == '/api/auth/refresh') {
      final sent = (options.data as Map)['refreshToken'];
      if (refreshError != null || sent != refresh) {
        return _json(401, {
          'success': false,
          'error': {'code': refreshError ?? 'INVALID_TOKEN', 'message': 'no'},
        });
      }
      renewals++;
      access = 'access-${renewals + 1}';
      refresh = 'refresh-${renewals + 1}';
      return _json(200, {
        'success': true,
        'data': {
          'accessToken': access,
          'refreshToken': refresh,
          'expiresAt': DateTime.now().toUtc().add(const Duration(minutes: 15)).toIso8601String(),
          'user': {'role': 'Admin'},
        },
      });
    }
    // As the real server answers an expired token: 401 with no body.
    if (options.headers['Authorization'] != 'Bearer $access') {
      return ResponseBody.fromString('', 401);
    }
    return _json(200, {'success': true, 'data': _data(path)});
  }

  @override
  void close({bool force = false}) {}
}

AuthSession _session({String access = 'access-1', Duration validFor = const Duration(minutes: 15)}) =>
    AuthSession(
      userId: 'me',
      username: 'me',
      email: 'me@example.com',
      role: 'Admin',
      accessToken: access,
      refreshToken: 'refresh-1',
      expiresAt: DateTime.now().toUtc().add(validFor),
      publicKeySpkiB64: 'pk',
      masterKey: null,
      privateKey: pc.RSAPrivateKey(BigInt.from(33), BigInt.from(7), BigInt.from(11), BigInt.from(3)),
    );

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late _Server server;
  late AppDatabase db;
  late ProviderContainer container;

  setUp(() async {
    FlutterSecureStorage.setMockInitialValues({});
    server = _Server();
    db = AppDatabase.forTesting(NativeDatabase.memory());
    await db.setServerBaseUrl('http://server');
    container = ProviderContainer(overrides: [databaseProvider.overrideWithValue(db)]);
    await container.read(serverBaseUrlProvider.future);
    container.read(dioProvider).httpClientAdapter = server;
  });

  tearDown(() async {
    container.dispose();
    await db.close();
  });

  void signIn(AuthSession session) =>
      container.read(authSessionProvider.notifier).setSession(session);
  AuthSession session() => container.read(authSessionProvider)!;
  Future<OfflineSummary?> download() async {
    await container.read(offlineSyncProvider.notifier).run();
    return container.read(offlineSyncProvider).summary;
  }

  /// Every read a screen can make, by name.
  Map<String, Future<Object?> Function()> screens() {
    final groups = container.read(credentialGroupRepositoryProvider);
    final teams = container.read(teamsRepositoryProvider);
    final shares = container.read(sharesRepositoryProvider);
    final admin = container.read(adminRepositoryProvider);
    final files = container.read(attachmentRepositoryProvider);
    return {
      'vault': container.read(credentialRepositoryProvider).getAll,
      'credential': () => container.read(credentialRepositoryProvider).getById('c1'),
      'attachment': () => files.download('c1', 'f1'),
      'dashboard': () =>
          container.read(apiClientProvider).get('/api/dashboard', (j) => j as Object),
      'profile': container.read(settingsRepositoryProvider).getProfile,
      'folders': container.read(folderRepositoryProvider).getAll,
      'tags': container.read(tagRepositoryProvider).getAll,
      'people': container.read(usersRepositoryProvider).getAll,
      'shared with me': shares.getSharedWithMe,
      'shared by me': shares.getSharedByMe,
      'share rules': shares.getRules,
      'sharing received': shares.getReceivedRules,
      'groups': groups.getAll,
      'group detail': () => groups.getById('g1'),
      'teams': teams.getAll,
      'team detail': () => teams.getById('t1'),
      'admin users': () => admin.getUsers(includeInactive: true),
      'audit log': admin.getAuditLog,
      'team activity': () => admin.getAuditLog(pageSize: 12),
    };
  }

  test('after one download every screen can be read offline', () async {
    signIn(_session());
    final summary = (await download())!;
    expect(summary.missing, isEmpty);
    expect((summary.files, summary.filesTotal, summary.credentials), (1, 1, 1));

    server.online = false;
    for (final screen in screens().entries) {
      await expectLater(screen.value(), completes, reason: screen.key);
    }
    final cred = await container.read(credentialRepositoryProvider).getById('c1');
    expect(cred!.attachments.single.id, 'f1');
    final file = await container.read(attachmentRepositoryProvider).download('c1', 'f1');
    expect(file['encryptedData'], 'bytes of /api/credentials/c1/attachments/f1');
  });

  test('without a download, offline reads fail as offline', () async {
    signIn(_session());
    server.online = false;
    await expectLater(
      container.read(folderRepositoryProvider).getAll(),
      throwsA(isA<ApiException>().having((e) => e.code, 'code', 'NETWORK_ERROR')),
    );
    await download();
    expect(container.read(offlineSyncProvider).unreachable, isTrue);
  });

  test('attachments are fetched once, and dropped when gone', () async {
    signIn(_session());
    await download();
    await download();
    int fetches() => server.calls.where((c) => c.contains('/attachments/')).length;
    expect(fetches(), 1);

    server.attachmentIds = [];
    await download();
    expect((await db.getCachedResponseKeys()).where((k) => k.contains('/attachments/')), isEmpty);
  });

  test('an expired token is renewed once for many requests, and saved', () async {
    final expired = _session(access: 'old', validFor: const Duration(minutes: -1));
    await container.read(sessionPersistenceProvider).save(expired);
    signIn(expired);

    await Future.wait([
      container.read(folderRepositoryProvider).getAll(),
      container.read(tagRepositoryProvider).getAll(),
      container.read(usersRepositoryProvider).getAll(),
    ]);
    expect(server.renewals, 1);
    expect(session().accessToken, 'access-2');
    expect((await container.read(sessionPersistenceProvider).load())!.refreshToken, 'refresh-2');
  });

  test('a token the server rejects early is renewed and the request repeated', () async {
    signIn(_session(access: 'revoked'));
    await expectLater(container.read(folderRepositoryProvider).getAll(), completes);
    expect(server.renewals, 1);
  });

  test('when the sign-in has expired, saved data stays readable and nothing is queued away',
      () async {
    signIn(_session());
    await download();
    server
      ..access = 'gone'
      ..refresh = 'gone';

    for (final screen in screens().entries) {
      await expectLater(screen.value(), completes, reason: screen.key);
    }
    expect(container.read(sessionExpiredProvider), 'refresh-1');
    expect(server.calls.where((c) => c == '/api/auth/refresh').length, 1);
  });

  test('a switched-off account is removed from the device', () async {
    signIn(_session());
    await download();
    server
      ..access = 'gone'
      ..refreshError = 'ACCOUNT_INACTIVE';
    await expectLater(container.read(folderRepositoryProvider).getAll(), throwsA(anything));
    expect(container.read(authSessionProvider), isNull);
    expect(await db.getCachedResponseKeys(), isEmpty);
    expect(await db.getCachedCredentials(), isEmpty);
  });

  test("a different user does not inherit the last one's copy", () async {
    await db.claimOfflineCopy('me');
    signIn(_session());
    await download();
    await db.claimOfflineCopy('me');
    expect(await db.getCachedCredentials(), isNotEmpty);
    await db.claimOfflineCopy('someone else');
    expect(await db.getCachedCredentials(), isEmpty);
    expect(await db.getCachedResponseKeys(), ['_owner']);
  });
}
