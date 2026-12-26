import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/error_messages.dart';
import '../../core/models/share_models.dart';
import '../../core/providers/share_providers.dart';
import '../../core/providers/team_providers.dart';
import '../../core/vault/credential_type_meta.dart';
import '../../core/widgets/empty_state.dart';

/// MOB-SHARE-01 — "Shared With Me" / "Shared By Me", mirroring the web app's
/// `SharesPage` two-tab layout. Revoke lives only on "Shared By Me" — only the
/// credential owner can revoke (SharesController.cs), recipients can only view.
class SharesScreen extends ConsumerStatefulWidget {
  const SharesScreen({super.key});

  @override
  ConsumerState<SharesScreen> createState() => _SharesScreenState();
}

class _SharesScreenState extends ConsumerState<SharesScreen> {
  @override
  void initState() {
    super.initState();
    // Unlike vaultProvider (invalidated on every mutation elsewhere), these providers
    // aren't tied to anything that would refresh them on their own — a revoke acted on
    // from the "Shared By Me" tab, or simply a different account having logged in since
    // this screen was last open, would otherwise still show whatever was cached from an
    // earlier visit. Refresh both every time this screen opens.
    ref.read(sharedWithMeProvider.notifier).refresh();
    ref.read(sharedByMeProvider.notifier).refresh();
    ref.invalidate(sharedContainersProvider);
  }

  @override
  Widget build(BuildContext context) {
    return DefaultTabController(
      length: 2,
      child: Scaffold(
        appBar: AppBar(
          title: const Text('Shared'),
          bottom: const TabBar(tabs: [Tab(text: 'Shared With Me'), Tab(text: 'Shared By Me')]),
        ),
        body: const TabBarView(
          children: [_SharesTab(byMe: false), _SharesTab(byMe: true)],
        ),
      ),
    );
  }
}

/// One tab: what was shared as a whole, then the credentials shared one by one. Credentials that
/// follow from a shared folder, group or team are not listed themselves.
class _SharesTab extends ConsumerWidget {
  const _SharesTab({required this.byMe});
  final bool byMe;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final shares = ref.watch(byMe ? sharedByMeProvider : sharedWithMeProvider);
    final containers = ref.watch(sharedContainersProvider);

    Future<void> refresh() async {
      ref.invalidate(sharedContainersProvider);
      await (byMe
          ? ref.read(sharedByMeProvider.notifier).refresh()
          : ref.read(sharedWithMeProvider.notifier).refresh());
    }

    final error = shares.error ?? containers.error;
    if (error != null) {
      return EmptyState(
        icon: Icons.error_outline,
        message: friendlyErrorMessage(error),
        actionLabel: 'Retry',
        onAction: refresh,
      );
    }
    final items = shares.value?.where((i) => !i.share.isAutomatic).toList();
    final whole = byMe ? containers.value?.given : containers.value?.received;
    if (items == null || whole == null) return const Center(child: CircularProgressIndicator());

    final active = byMe
        ? items.where((i) => !i.share.isRevoked && !i.share.isExpired).toList()
        : items;
    final inactive = byMe
        ? items.where((i) => i.share.isRevoked || i.share.isExpired).toList()
        : <SharedItem>[];
    Widget heading(String text) => Padding(
          padding: const EdgeInsets.fromLTRB(16, 16, 16, 4),
          child: Text(text, style: Theme.of(context).textTheme.labelLarge),
        );

    return RefreshIndicator(
      onRefresh: refresh,
      child: whole.isEmpty && items.isEmpty
          ? EmptyState(
              icon: byMe ? Icons.share_outlined : Icons.inbox_outlined,
              message: byMe
                  ? "You haven't shared anything yet."
                  : 'Nothing has been shared with you yet.',
            )
          : ListView(
              children: [
                for (final c in whole) _ContainerCard(item: c, showStop: byMe),
                if (active.isNotEmpty) heading('Credentials shared one by one (${active.length})'),
                for (final item in active)
                  byMe ? _SharedByMeActiveCard(item: item) : _SharedWithMeCard(item: item),
                if (inactive.isNotEmpty) ...[
                  heading('Revoked / Expired (${inactive.length})'),
                  for (final item in inactive) _SharedByMeInactiveRow(item: item),
                ],
              ],
            ),
    );
  }
}

class _ContainerCard extends ConsumerWidget {
  const _ContainerCard({required this.item, required this.showStop});
  final SharedContainer item;
  final bool showStop;

  Future<void> _stop(BuildContext context, WidgetRef ref) async {
    final question = item.kind == SharedKind.team
        ? 'Stop sharing all credentials with ${item.recipient}? Members lose access to each '
            "other's credentials, except those shared in another way."
        : 'Stop sharing "${item.title}" with ${item.recipient}? Access given by this share ends. '
            'Stopping a share with one user also removes credentials in it that you shared with '
            'them one by one.';
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Stop sharing?'),
        content: Text(question),
        actions: [
          TextButton(
              onPressed: () => Navigator.of(context).pop(false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: Theme.of(context).colorScheme.error),
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Stop sharing'),
          ),
        ],
      ),
    );
    if (confirmed != true || !context.mounted) return;
    final messenger = ScaffoldMessenger.of(context);
    try {
      if (item.kind == SharedKind.team) {
        await ref.read(teamsRepositoryProvider).setSharesEverything(item.id, false);
      } else {
        await ref.read(sharesRepositoryProvider).removeRule(item.id);
      }
      ref.invalidate(sharedContainersProvider);
      ref.invalidate(sharesByCredentialProvider); // row "shared" badges
      await ref.read(sharedByMeProvider.notifier).refresh();
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(friendlyErrorMessage(e))));
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final (icon, label) = switch (item.kind) {
      SharedKind.folder => (Icons.folder_shared_outlined, 'Folder and its subfolders'),
      SharedKind.group => (Icons.layers_outlined, 'Credential group'),
      SharedKind.team => (Icons.groups_outlined, 'Team sharing'),
    };
    final title = item.title == '(private)'
        ? 'Private ${item.kind == SharedKind.folder ? 'folder' : 'group'}'
        : item.title;
    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: ListTile(
        leading: Icon(icon, color: Theme.of(context).colorScheme.primary),
        title: Text(title, style: const TextStyle(fontWeight: FontWeight.w600)),
        subtitle: Text(
          [
            label,
            'Shared with ${item.recipient}',
            if (item.sharedBy != null) 'Shared by ${item.sharedBy}',
            if (item.expiresAt != null) 'Expires ${_formatDate(item.expiresAt!)}',
          ].join('\n'),
          style: const TextStyle(fontSize: 12),
        ),
        isThreeLine: true,
        trailing: showStop && item.canStop
            ? IconButton(
                icon: const Icon(Icons.remove_circle_outline),
                tooltip: 'Stop sharing',
                onPressed: () => _stop(context, ref),
              )
            : null,
      ),
    );
  }
}

String _formatDate(DateTime d) =>
    '${d.year}-${d.month.toString().padLeft(2, '0')}-${d.day.toString().padLeft(2, '0')}';

class _SharedWithMeCard extends StatelessWidget {
  const _SharedWithMeCard({required this.item});
  final SharedItem item;

  @override
  Widget build(BuildContext context) {
    final s = item.share;
    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: ListTile(
        leading: Text(credentialTypeIcon(s.credentialType), style: const TextStyle(fontSize: 24)),
        title: Text(item.name, style: const TextStyle(fontWeight: FontWeight.w600)),
        subtitle: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(credentialTypeLabel(s.credentialType)),
            Text('Shared by ${s.sharedByUsername}', style: const TextStyle(fontSize: 12)),
            if (s.expiresAt != null)
              Text('Expires ${_formatDate(s.expiresAt!)}',
                  style: TextStyle(
                      fontSize: 12, color: s.isExpired ? Theme.of(context).colorScheme.error : null)),
            if (s.untilChanged)
              const Text('Access revokes if the credential is updated', style: TextStyle(fontSize: 12)),
          ],
        ),
        isThreeLine: true,
      ),
    );
  }
}

class _SharedByMeActiveCard extends ConsumerWidget {
  const _SharedByMeActiveCard({required this.item});
  final SharedItem item;

  Future<void> _revoke(BuildContext context, WidgetRef ref) async {
    final confirmed = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Revoke Access?'),
        content: const Text('Revoke this share? The recipient will lose access immediately.'),
        actions: [
          TextButton(
              onPressed: () => Navigator.of(context).pop(false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: Theme.of(context).colorScheme.error),
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Revoke'),
          ),
        ],
      ),
    );
    if (confirmed != true) return;
    try {
      await ref.read(sharesRepositoryProvider).revoke(item.share.id);
      await ref.read(sharedByMeProvider.notifier).refresh();
      ref.invalidate(sharesByCredentialProvider); // row "shared" badges
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('Failed to revoke share.')));
      }
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final s = item.share;
    return Card(
      margin: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
      child: ListTile(
        leading: Text(credentialTypeIcon(s.credentialType), style: const TextStyle(fontSize: 24)),
        title: Text(item.name, style: const TextStyle(fontWeight: FontWeight.w600)),
        subtitle: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            Text(
              s.sharedWithUsername != null
                  ? 'Shared with ${s.sharedWithUsername}'
                  : 'Shared with ${s.sharedWithGroupName ?? 'a team'}',
              style: const TextStyle(fontSize: 12),
            ),
            if (s.via != null) Text('Through ${s.via}', style: const TextStyle(fontSize: 12)),
            if (s.expiresAt != null)
              Text('Expires ${_formatDate(s.expiresAt!)}', style: const TextStyle(fontSize: 12)),
          ],
        ),
        isThreeLine: s.expiresAt != null || s.via != null,
        trailing: s.isAutomatic ? null : IconButton(
          icon: const Icon(Icons.remove_circle_outline),
          tooltip: 'Revoke',
          onPressed: () => _revoke(context, ref),
        ),
      ),
    );
  }
}

class _SharedByMeInactiveRow extends StatelessWidget {
  const _SharedByMeInactiveRow({required this.item});
  final SharedItem item;

  @override
  Widget build(BuildContext context) {
    final s = item.share;
    return Opacity(
      opacity: 0.6,
      child: ListTile(
        dense: true,
        leading: Text(credentialTypeIcon(s.credentialType), style: const TextStyle(fontSize: 18)),
        title: Text(item.name),
        subtitle: Text(s.isRevoked ? 'Revoked' : 'Expired', style: const TextStyle(fontSize: 12)),
      ),
    );
  }
}
