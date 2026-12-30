import 'dart:convert';

import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/offline_interceptors.dart';
import 'admin_providers.dart';
import 'core_providers.dart';
import 'settings_providers.dart';
import 'share_providers.dart';
import 'team_providers.dart';
import 'vault_providers.dart';

/// What the last download put on this device.
class OfflineSummary {
  const OfflineSummary({
    required this.at,
    required this.credentials,
    required this.files,
    required this.filesTotal,
    required this.missing,
  });
  final DateTime at;
  final int credentials;
  final int files;
  final int filesTotal;

  /// What could not be downloaded. Empty means everything is available offline.
  final List<String> missing;

  bool get complete => missing.isEmpty;

  Map<String, dynamic> toJson() => {
        'at': at.toIso8601String(),
        'credentials': credentials,
        'files': files,
        'filesTotal': filesTotal,
        'missing': missing,
      };

  factory OfflineSummary.fromJson(Map<String, dynamic> j) => OfflineSummary(
        at: DateTime.parse(j['at'] as String),
        credentials: j['credentials'] as int,
        files: j['files'] as int,
        filesTotal: j['filesTotal'] as int,
        missing: (j['missing'] as List).cast<String>(),
      );
}

class OfflineSyncState {
  const OfflineSyncState({this.running = false, this.summary, this.unreachable = false});
  final bool running;
  final OfflineSummary? summary;

  /// The last attempt could not reach the server; [summary] is from an earlier one.
  final bool unreachable;
}

const _summaryKey = '_summary';

/// Downloads everything the app can show, so that it can all be opened offline. Each read goes
/// through the same repository call the screens use, which is what stores it (see
/// [OfflineCacheInterceptor]). Attachments never change once uploaded, so each is fetched once.
class OfflineSyncNotifier extends Notifier<OfflineSyncState> {
  Future<void>? _running;

  @override
  OfflineSyncState build() {
    _restore();
    return const OfflineSyncState();
  }

  Future<void> _restore() async {
    final body = await ref.read(databaseProvider).getCachedResponse(_summaryKey);
    if (body == null || !ref.mounted || state.summary != null) return;
    state = OfflineSyncState(
      running: state.running,
      summary: OfflineSummary.fromJson(jsonDecode(body) as Map<String, dynamic>),
      unreachable: state.unreachable,
    );
  }

  Future<void> run() => _running ??= _run().whenComplete(() => _running = null);

  Future<void> _run() async {
    final session = ref.read(authSessionProvider);
    if (session == null) return;
    // Stop at once if the vault is locked or signed out meanwhile.
    bool stopped() =>
        !ref.mounted ||
        !identical(ref.read(authSessionProvider)?.privateKey, session.privateKey);
    final previous = state.summary;
    state = OfflineSyncState(running: true, summary: previous);

    final db = ref.read(databaseProvider);
    final missing = <String>[];

    Future<T?> fetch<T>(String label, Future<T> Function() call) async {
      if (stopped()) return null;
      try {
        return await call();
      } catch (_) {
        missing.add(label);
        return null;
      }
    }

    final vault = await fetch('Credentials', () => ref.read(credentialRepositoryProvider).getAll());
    if (stopped()) return;
    if (vault == null || vault.servedFromCache) {
      state = OfflineSyncState(summary: previous, unreachable: true);
      return;
    }

    final settings = ref.read(settingsRepositoryProvider);
    final shares = ref.read(sharesRepositoryProvider);
    final teams = ref.read(teamsRepositoryProvider);
    final groups = ref.read(credentialGroupRepositoryProvider);
    final admin = ref.read(adminRepositoryProvider);

    final profile = await fetch('Profile', settings.getProfile);
    await fetch(
        'Dashboard', () => ref.read(apiClientProvider).get('/api/dashboard', (j) => j as Object));
    await fetch('Folders', ref.read(folderRepositoryProvider).getAll);
    await fetch('Tags', ref.read(tagRepositoryProvider).getAll);
    await fetch('People', ref.read(usersRepositoryProvider).getAll);
    await fetch('Shared with me', shares.getSharedWithMe);
    await fetch('Shared by me', shares.getSharedByMe);
    await fetch('Folder and group sharing', shares.getRules);
    await fetch('Sharing received', shares.getReceivedRules);

    final groupList = await fetch('Credential groups', groups.getAll);
    for (final g in groupList?.items ?? const []) {
      await fetch('Group "${g.name}"', () => groups.getById(g.id));
    }
    final teamList = await fetch('Teams', teams.getAll);
    for (final t in teamList ?? const []) {
      await fetch('Team "${t.name}"', () => teams.getById(t.id));
    }
    if ((profile?.role ?? session.role) == 'Admin') {
      await fetch('Users', () => admin.getUsers(includeInactive: true));
      await fetch('Audit log', admin.getAuditLog);
      await fetch('Team activity', () => admin.getAuditLog(pageSize: 12));
    }

    // Attachments, checked against what is really stored.
    final dio = ref.read(dioProvider);
    final wanted = <String>{};
    var files = 0, filesTotal = 0;
    for (final c in vault.items) {
      for (final a in c.attachments) {
        if (stopped()) return;
        filesTotal++;
        final path = '/api/credentials/${c.id}/attachments/${a.id}';
        final key = '${session.userId} ${Uri.parse('${dio.options.baseUrl}$path')}';
        wanted.add(key);
        if (!await db.hasCachedResponse(key)) {
          await fetch('Attachment', () => ref.read(attachmentRepositoryProvider).download(c.id, a.id));
        }
        if (stopped()) return;
        if (await db.hasCachedResponse(key)) {
          files++;
        } else if (!missing.contains('Attachment')) {
          missing.add('Attachment');
        }
      }
    }
    // Attachments that were deleted, or belong to credentials no longer shared with us.
    for (final key in await db.getCachedResponseKeys()) {
      if (key.contains('/attachments/') && !wanted.contains(key)) {
        await db.deleteCachedResponse(key);
      }
    }
    if (stopped()) return;

    final summary = OfflineSummary(
      at: DateTime.now(),
      credentials: vault.items.length,
      files: files,
      filesTotal: filesTotal,
      missing: missing.toSet().toList(),
    );
    await db.putCachedResponse(_summaryKey, jsonEncode(summary.toJson()));
    if (ref.mounted) state = OfflineSyncState(summary: summary);
  }
}

final offlineSyncProvider =
    NotifierProvider<OfflineSyncNotifier, OfflineSyncState>(OfflineSyncNotifier.new);
