import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../models/credential_models.dart';
import '../models/share_models.dart';
import '../models/team_models.dart';
import '../vault/credential_type_meta.dart';
import '../vault/shares_repository.dart';
import '../vault/users_repository.dart';
import 'core_providers.dart';
import 'team_providers.dart';
import 'vault_providers.dart';

final usersRepositoryProvider = Provider<UsersRepository>((ref) {
  return UsersRepository(ref.watch(apiClientProvider));
});

final sharesRepositoryProvider = Provider<SharesRepository>((ref) {
  return SharesRepository(ref.watch(apiClientProvider));
});

/// MOB-SHARE-02's recipient picker — no offline cache (metadata, re-fetched on every
/// visit), matching folderTreeProvider/tagListProvider's reasoning.
class UsersNotifier extends AsyncNotifier<List<UserSummary>> {
  @override
  Future<List<UserSummary>> build() => ref.read(usersRepositoryProvider).getAll();

  Future<void> refresh() async {
    ref.invalidateSelf();
    await future;
  }
}

final usersProvider = AsyncNotifierProvider<UsersNotifier, List<UserSummary>>(UsersNotifier.new);

/// A single undecryptable share must not take down the whole list — same resilience
/// reasoning as VaultNotifier's per-credential decrypt step.
SharedItem _fallback(SharedCredentialSummary s) =>
    SharedItem(share: s, name: credentialTypeLabel(s.credentialType));

/// "Shared With Me" — the share row's own `encryptedCredentialKey` is wrapped under
/// *this* user's public key (that's the whole point of the envelope re-wrap on share
/// creation), so it decrypts directly, identically to an owned credential.
Future<List<SharedItem>> _decorateSharedWithMe(Ref ref, List<SharedCredentialSummary> shares) async {
  final session = ref.read(authSessionProvider);
  if (session == null) return shares.map(_fallback).toList();
  final crypto = ref.read(cryptoServiceProvider);
  final items = <SharedItem>[];
  for (final s in shares) {
    try {
      final fields = await crypto.decryptCredentialFields(
        encryptedData: s.encryptedData,
        dataIv: s.dataIv,
        encryptedCredentialKey: s.encryptedCredentialKey,
        privateKey: session.privateKey,
      );
      final name = fields['name'] as String?;
      items.add(SharedItem(
        share: s,
        name: (name != null && name.isNotEmpty) ? name : credentialTypeLabel(s.credentialType),
      ));
    } catch (_) {
      items.add(_fallback(s));
    }
  }
  return items;
}

/// "Shared By Me" — the share row's `encryptedCredentialKey` is wrapped under the
/// *recipient's* public key, useless to the owner. The owner already has a correctly
/// (self-)wrapped copy of the same underlying AES key on their own owned credential
/// (`encryptedData`/`dataIv` are identical, unchanged since the share was created), so
/// decrypting the name here goes through that instead of the share row's own key.
Future<List<SharedItem>> _decorateSharedByMe(Ref ref, List<SharedCredentialSummary> shares) async {
  final session = ref.read(authSessionProvider);
  if (session == null) return shares.map(_fallback).toList();
  final crypto = ref.read(cryptoServiceProvider);
  final credentialRepo = ref.read(credentialRepositoryProvider);
  final items = <SharedItem>[];
  // One credential can be shared with a whole team: work out its name once. The vault, when it is
  // loaded, already has it.
  final names = <String, String>{
    for (final e in (ref.exists(vaultProvider) ? ref.read(vaultProvider).value?.decrypted.entries : null) ??
        const <MapEntry<String, DecryptedCredentialMeta>>[])
      e.key: e.value.name,
  };
  for (final s in shares) {
    final known = names[s.credentialId];
    if (known != null) {
      items.add(SharedItem(share: s, name: known));
      continue;
    }
    try {
      final owned = await credentialRepo.getById(s.credentialId);
      if (owned == null) {
        items.add(_fallback(s));
        continue;
      }
      final fields = await crypto.decryptCredentialFields(
        encryptedData: owned.encryptedData,
        dataIv: owned.dataIv,
        encryptedCredentialKey: owned.encryptedCredentialKey,
        privateKey: session.privateKey,
      );
      final name = fields['name'] as String?;
      final shown = (name != null && name.isNotEmpty) ? name : credentialTypeLabel(s.credentialType);
      names[s.credentialId] = shown;
      items.add(SharedItem(share: s, name: shown));
    } catch (_) {
      items.add(_fallback(s));
    }
  }
  return items;
}

class SharedWithMeNotifier extends AsyncNotifier<List<SharedItem>> {
  @override
  Future<List<SharedItem>> build() async {
    final shares = await ref.read(sharesRepositoryProvider).getSharedWithMe();
    return _decorateSharedWithMe(ref, shares);
  }

  Future<void> refresh() async {
    ref.invalidateSelf();
    await future;
  }
}

final sharedWithMeProvider =
    AsyncNotifierProvider<SharedWithMeNotifier, List<SharedItem>>(SharedWithMeNotifier.new);

class SharedByMeNotifier extends AsyncNotifier<List<SharedItem>> {
  @override
  Future<List<SharedItem>> build() async {
    final shares = await ref.read(sharesRepositoryProvider).getSharedByMe();
    return _decorateSharedByMe(ref, shares);
  }

  Future<void> refresh() async {
    ref.invalidateSelf();
    await future;
  }
}

final sharedByMeProvider =
    AsyncNotifierProvider<SharedByMeNotifier, List<SharedItem>>(SharedByMeNotifier.new);

/// Everything *I* have shared out, indexed by credential id, for the "shared" badge on rows and
/// the manage-shares sheet. Unlike [sharedByMeProvider] it decrypts nothing and makes no extra
/// requests (one GET), so every list screen can watch it cheaply. Expired shares are kept in
/// the list (the sheet flags them) but don't count towards the badge — see [activeShares].
class SharesByCredentialNotifier
    extends AsyncNotifier<Map<String, List<SharedCredentialSummary>>> {
  @override
  Future<Map<String, List<SharedCredentialSummary>>> build() async {
    final shares = await ref.read(sharesRepositoryProvider).getSharedByMe();
    final byCredential = <String, List<SharedCredentialSummary>>{};
    for (final s in shares) {
      if (!s.isRevoked) (byCredential[s.credentialId] ??= []).add(s);
    }
    return byCredential;
  }

  Future<void> refresh() async {
    ref.invalidateSelf();
    await future;
  }
}

final sharesByCredentialProvider = AsyncNotifierProvider<SharesByCredentialNotifier,
    Map<String, List<SharedCredentialSummary>>>(SharesByCredentialNotifier.new);

/// The shares of one credential that currently grant access (not revoked, not past their end date).
List<SharedCredentialSummary> activeShares(
        Map<String, List<SharedCredentialSummary>>? index, String credentialId) =>
    (index?[credentialId] ?? const <SharedCredentialSummary>[]).where((s) => !s.isExpired).toList();

/// What was shared as a whole, as the Shared screen lists it: a folder, a credential group, or
/// everything in a team. Mirrors the web app's SharesPage.
enum SharedKind { folder, group, team }

class SharedContainer {
  const SharedContainer({
    required this.id,
    required this.kind,
    required this.title,
    required this.recipient,
    this.sharedBy,
    this.createdAt,
    this.expiresAt,
    this.canStop = false,
  });

  /// The share rule's id, or the team's for [SharedKind.team].
  final String id;
  final SharedKind kind;

  /// "(private)" when the name is hidden from us.
  final String title;
  final String recipient;
  final String? sharedBy;
  final DateTime? createdAt;
  final DateTime? expiresAt;
  final bool canStop;

  factory SharedContainer.fromRule(ShareRule r) => SharedContainer(
        id: r.id,
        kind: r.folderId != null ? SharedKind.folder : SharedKind.group,
        title: r.name,
        recipient: r.recipient,
        sharedBy: r.sharedByUsername,
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
        canStop: r.canManage,
      );

  factory SharedContainer.fromTeam(TeamSummary t, {bool canStop = false}) => SharedContainer(
        id: t.id,
        kind: SharedKind.team,
        title: 'All non-private credentials',
        recipient: 'team ${t.name}',
        canStop: canStop,
      );
}

typedef SharedContainers = ({List<SharedContainer> received, List<SharedContainer> given});

final sharedContainersProvider = FutureProvider.autoDispose<SharedContainers>((ref) async {
  final repo = ref.read(sharesRepositoryProvider);
  final session = ref.read(authSessionProvider);
  final (rules, received, teams) = await (
    repo.getRules(),
    repo.getReceivedRules(),
    ref.read(teamsRepositoryProvider).getAll(),
  ).wait;
  final sharingAll = teams.where((t) => t.sharesEverything).toList();
  return (
    received: [
      for (final t in sharingAll)
        if (t.members.any((m) => m.userId == session?.userId)) SharedContainer.fromTeam(t),
      for (final r in received) SharedContainer.fromRule(r),
    ],
    // An Admin sees every team's sharing here, so it can be stopped.
    given: [
      for (final t in sharingAll) SharedContainer.fromTeam(t, canStop: session?.role == 'Admin'),
      for (final r in rules) SharedContainer.fromRule(r),
    ],
  );
});
