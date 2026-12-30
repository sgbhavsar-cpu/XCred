import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/share_models.dart';
import 'core_providers.dart';
import 'share_providers.dart';

/// What one run of [AutoShare.sync] shared, for telling the user.
class AutoShareResult {
  const AutoShareResult({this.credentials = 0, this.people = const {}, this.via = const {}});
  final int credentials;
  final Set<String> people;
  final Set<String> via;

  String get message {
    final names = people.length > 3
        ? '${people.take(3).join(', ')} and ${people.length - 3} more'
        : people.join(', ');
    return '$credentials of your credentials ${credentials == 1 ? 'is' : 'are'} now shared with '
        '$names (${via.join(', ')}).';
  }
}

/// Finishes what sharing a folder, group or team started: the server knows who should have
/// access, but only the owner's app can wrap a credential's key for them. Mirrors the web app's
/// `lib/autoShare.ts`. Whatever fails stays pending and is picked up by the next run.
class AutoShare {
  AutoShare(this._ref);
  final Ref _ref;
  Future<void> _queue = Future.value();

  /// Runs one at a time, so two triggers never wrap the same keys twice.
  Future<AutoShareResult> sync() {
    final run = _queue.then((_) => _shareOutstanding());
    _queue = run.then((_) {}, onError: (_) {});
    return run;
  }

  Future<AutoShareResult> _shareOutstanding() async {
    final session = _ref.read(authSessionProvider);
    if (session == null) return const AutoShareResult();
    final repo = _ref.read(sharesRepositoryProvider);
    final pending = await repo.getPending();
    if (pending.isEmpty) return const AutoShareResult();

    final crypto = _ref.read(cryptoServiceProvider);
    final credentials = <String>{}, people = <String>{}, via = <String>{};
    var items = <Map<String, dynamic>>[];
    for (final c in pending) {
      // Locked or signed out meanwhile: stop using the key at once.
      if (!identical(_ref.read(authSessionProvider)?.privateKey, session.privateKey)) break;
      try {
        final key = crypto.decryptKeyWithPrivateKey(session.privateKey, c.encryptedCredentialKey);
        final wrapped = [
          for (final r in c.recipients)
            {
              'credentialId': c.credentialId,
              'userId': r.userId,
              'dataIv': c.dataIv,
              'encryptedCredentialKey': await crypto.encryptKeyWithPublicKey(r.publicKey, key),
            },
        ];
        items.addAll(wrapped);
        credentials.add(c.credentialId);
        for (final r in c.recipients) {
          people.add(r.username);
          via.addAll(r.via.split('; '));
        }
      } catch (_) {
        // One undecryptable credential must not hold up the others.
      }
      if (items.length >= 100) {
        await repo.completeAutomatic(items);
        items = [];
      }
      await Future<void>.delayed(Duration.zero); // let the UI draw between RSA operations
    }
    if (items.isNotEmpty) await repo.completeAutomatic(items);
    _ref.invalidate(sharesByCredentialProvider);
    _ref.invalidate(sharedByMeProvider);
    return AutoShareResult(credentials: credentials.length, people: people, via: via);
  }
}

final autoShareProvider = Provider<AutoShare>(AutoShare.new);

/// Folders and credential groups shared as a whole. Used offline from the saved copy, like folderTreeProvider.
class ShareRulesNotifier extends AsyncNotifier<List<ShareRule>> {
  @override
  Future<List<ShareRule>> build() => ref.read(sharesRepositoryProvider).getRules();

  Future<void> refresh() async {
    ref.invalidateSelf();
    await future;
  }
}

final shareRulesProvider =
    AsyncNotifierProvider<ShareRulesNotifier, List<ShareRule>>(ShareRulesNotifier.new);

/// Names of whoever a folder/group is currently shared with, for its row.
List<String> scopeSharedWith(List<ShareRule>? rules, String id) => [
      for (final r in rules ?? const <ShareRule>[])
        if (r.scopeId == id && !r.isExpired) r.recipient,
    ];
