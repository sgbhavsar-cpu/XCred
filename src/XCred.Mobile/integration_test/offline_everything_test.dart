// Downloads a whole account from a real server, then opens every screen with the connection cut,
// including after an app restart. Needs a fresh test stack (the first account is the Admin):
//   docker compose -p xcred-test up -d
//   flutter test integration_test/offline_everything_test.dart -d emulator-5554
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:dio/io.dart';
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:xcred_mobile/core/auth/auth_session.dart';
import 'package:xcred_mobile/core/platform/file_exchange.dart';
import 'package:xcred_mobile/core/providers/admin_providers.dart';
import 'package:xcred_mobile/core/providers/core_providers.dart';
import 'package:xcred_mobile/core/providers/offline_providers.dart';
import 'package:xcred_mobile/core/providers/share_providers.dart';
import 'package:xcred_mobile/core/providers/team_providers.dart';
import 'package:xcred_mobile/core/providers/vault_providers.dart';
import 'package:xcred_mobile/core/router/app_router.dart';
import 'package:xcred_mobile/main.dart';

const _server = 'http://10.0.2.2:18080';
const _login = 'LoginPassword#2026';
const _master = 'MasterPassword#2026';
const _fileText = 'attachment bytes kept for offline';

class _Network implements HttpClientAdapter {
  final _real = IOHttpClientAdapter();
  bool online = true;

  @override
  Future<ResponseBody> fetch(
      RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) {
    if (!online) {
      throw DioException.connectionError(requestOptions: options, reason: 'simulated offline');
    }
    return _real.fetch(options, requestStream, cancelFuture);
  }

  @override
  void close({bool force = false}) {}
}

class _Files implements FileExchange {
  Uint8List? saved;
  String? savedName;

  @override
  Future<PickedFileData?> pickFile() async => null;

  @override
  Future<void> saveOrShare(String filename, Uint8List bytes, String mimeType) async {
    savedName = filename;
    saved = bytes;
  }
}

Future<ProviderContainer> _container(_Network network, _Files files) async {
  final container =
      ProviderContainer(overrides: [fileExchangeProvider.overrideWithValue(files)]);
  await container.read(serverBaseUrlProvider.notifier).future;
  await container.read(serverBaseUrlProvider.notifier).set(_server);
  container.read(dioProvider).httpClientAdapter = network;
  return container;
}

Future<void> _wait(WidgetTester tester, Finder finder, String why) async {
  for (var i = 0; i < 150 && finder.evaluate().isEmpty; i++) {
    await tester.pump(const Duration(milliseconds: 200));
  }
  expect(finder, findsWidgets, reason: why);
}

void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('everything downloaded is available offline, also after a restart', (tester) async {
    final network = _Network();
    final files = _Files();
    var app = await _container(network, files);
    await app.read(databaseProvider).clearServerBoundData();

    // --- Seed a real account: two users and one of everything ---
    final run = DateTime.now().millisecondsSinceEpoch % 1000000;
    final adminName = 'offadmin$run', otherName = 'offother$run';
    final auth = app.read(authRepositoryProvider);
    for (final name in [adminName, otherName]) {
      await auth.register(
        fullName: name,
        username: name,
        email: '$name@example.com',
        loginPassword: _login,
        masterPassword: _master,
      );
    }
    Future<AuthSession> signIn(String name) async {
      final s = await auth.login(username: name, loginPassword: _login, masterPassword: _master);
      app.read(authSessionProvider.notifier).setSession(s);
      return s;
    }

    final admin = await signIn(adminName);
    expect(admin.role, 'Admin', reason: 'Start from a fresh test stack');
    final other = (await app.read(adminRepositoryProvider).getUsers(includeInactive: true))
        .firstWhere((u) => u.username == otherName);
    await app.read(adminRepositoryProvider).approveUser(other.id, role: 'Maintainer');

    final crypto = app.read(cryptoServiceProvider);
    Future<String> addCredential(AuthSession owner, String name,
        {String? folderId, String? groupId}) async {
      final enc = await crypto.encryptCredentialFields(
        payload: {'name': name, 'username': 'root', 'password': 'S3cret!$run', 'url': ''},
        publicKeySpkiB64: owner.publicKeySpkiB64,
      );
      return app.read(credentialRepositoryProvider).create({
        'type': 'WebsiteLogin',
        'encryptedData': enc.encryptedData,
        'dataIv': enc.dataIv,
        'encryptedCredentialKey': enc.encryptedCredentialKey,
        'expiryDate': null,
        'folderId': folderId,
        'credentialGroupId': groupId,
        'tagIds': <String>[],
      });
    }

    final folderId = await app.read(folderRepositoryProvider).create(name: 'OffFolder$run');
    await app.read(tagRepositoryProvider).create(name: 'OffTag$run', color: '#8b5cf6');
    final groupId = await app
        .read(credentialGroupRepositoryProvider)
        .create(name: 'OffGroup$run', icon: 'folder');
    await app.read(teamsRepositoryProvider).create(name: 'OffTeam$run');
    final teamId = (await app.read(teamsRepositoryProvider).getAll())
        .firstWhere((t) => t.name == 'OffTeam$run')
        .id;
    await app.read(teamsRepositoryProvider).addMember(teamId, other.id);

    final credName = 'OffCred$run';
    final credId = await addCredential(admin, credName, folderId: folderId, groupId: groupId);

    final cred = (await app.read(credentialRepositoryProvider).getById(credId))!;
    final key = crypto.decryptKeyWithPrivateKey(admin.privateKey, cred.encryptedCredentialKey);
    final name = await crypto.encrypt(key, 'offline.txt');
    final mime = await crypto.encrypt(key, 'text/plain');
    final data = await crypto.encrypt(key, base64Encode(utf8.encode(_fileText)));
    await app.read(attachmentRepositoryProvider).upload(
          credId,
          encryptedFileName: name.ciphertextB64,
          fileNameIv: name.ivB64,
          encryptedMimeType: mime.ciphertextB64,
          mimeTypeIv: mime.ivB64,
          encryptedData: data.ciphertextB64,
          dataIv: data.ivB64,
          fileSizeBytes: _fileText.length,
        );

    Future<void> share(AuthSession from, String id, String toName) async {
      final to = (await app.read(usersRepositoryProvider).getAll())
          .firstWhere((u) => u.username == toName);
      final c = (await app.read(credentialRepositoryProvider).getById(id))!;
      final k = crypto.decryptKeyWithPrivateKey(from.privateKey, c.encryptedCredentialKey);
      await app.read(sharesRepositoryProvider).create(
            credentialId: id,
            sharedWithUserId: to.id,
            encryptedData: c.encryptedData,
            dataIv: c.dataIv,
            encryptedCredentialKey: await crypto.encryptKeyWithPublicKey(to.publicKey, k),
          );
    }

    await share(admin, credId, otherName);
    final them = await signIn(otherName);
    await share(them, await addCredential(them, 'FromOther$run'), adminName);

    // --- The app, signed in as the Admin with an expired token ---
    final again = await signIn(adminName);
    app.read(authSessionProvider.notifier).setSession(AuthSession(
          userId: again.userId,
          username: again.username,
          email: again.email,
          role: again.role,
          accessToken: 'expired',
          refreshToken: again.refreshToken,
          expiresAt: DateTime.now().toUtc().subtract(const Duration(hours: 1)),
          publicKeySpkiB64: again.publicKeySpkiB64,
          masterKey: again.masterKey,
          privateKey: again.privateKey,
        ));
    await tester.pumpWidget(UncontrolledProviderScope(container: app, child: const XCredApp()));
    await tester.pump(const Duration(seconds: 1));

    await app.read(offlineSyncProvider.notifier).run();
    final summary = app.read(offlineSyncProvider).summary!;
    expect(summary.missing, isEmpty);
    expect((summary.files, summary.filesTotal), (1, 1));
    final session = app.read(authSessionProvider)!;
    expect(session.accessToken, isNot('expired'), reason: 'the server renewed the token');

    // --- Restart with no connection: a new app over the same files ---
    await tester.pumpWidget(const SizedBox());
    app.dispose();
    await tester.pump(const Duration(seconds: 1));
    network.online = false;
    app = await _container(network, files);
    app.read(authSessionProvider.notifier).setSession(session);
    await tester.pumpWidget(UncontrolledProviderScope(container: app, child: const XCredApp()));
    await tester.pump(const Duration(seconds: 2));

    Future<void> open(String route, List<Finder> expected) async {
      app.read(goRouterProvider).go(route);
      await tester.pump(const Duration(seconds: 1));
      for (final f in expected) {
        await _wait(tester, f, 'offline: $route');
      }
      for (final bad in ["You're offline", 'Failed to', 'Something went wrong', 'Could not']) {
        expect(find.textContaining(bad), findsNothing, reason: 'offline: $route shows "$bad"');
      }
    }

    Finder text(String s) => find.textContaining(s);

    await open('/dashboard', [text(adminName)]);
    await open('/credentials', [text('Offline — showing last synced data')]);
    await open('/credentials/$credId', [text(credName), text('offline.txt')]);
    await tester.ensureVisible(text('offline.txt'));
    await tester.tap(find.descendant(
        of: find.widgetWithText(ListTile, 'offline.txt'),
        matching: find.byIcon(Icons.download_outlined)));
    for (var i = 0; i < 50 && files.saved == null; i++) {
      await tester.pump(const Duration(milliseconds: 200));
    }
    expect((files.savedName, utf8.decode(files.saved!)), ('offline.txt', _fileText));
    await open('/credentials/$credId/edit', [text('OffFolder$run'), text('OffGroup$run')]);
    await open('/credential-groups/$groupId', [text('OffGroup$run'), text(credName)]);
    await open('/folders', [text('OffFolder$run')]);
    await open('/tags', [text('OffTag$run')]);
    await open('/shares', [text('FromOther$run')]);
    await tester.tap(find.text('Shared By Me'));
    await _wait(tester, text(credName), 'offline: shared by me');
    await open('/teams', [text('OffTeam$run')]);
    await open('/teams/$teamId', [text('OffTeam$run'), text(otherName)]);
    await open('/settings', [text(adminName), text('Everything was downloaded')]);
    await open('/admin', [text(otherName)]);
    await tester.tap(find.text('Audit Log'));
    await _wait(tester, text('LoginSuccess'), 'offline: audit log');
  }, timeout: const Timeout(Duration(minutes: 8)));
}
