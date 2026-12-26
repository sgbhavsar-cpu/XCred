import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../../core/models/credential_models.dart';
import '../../../core/models/folder_tag_models.dart';
import '../../../core/providers/core_providers.dart';
import '../../../core/providers/share_providers.dart';
import '../../../core/providers/vault_providers.dart';
import '../../../core/vault/credential_fields.dart';
import '../../../core/vault/credential_type_meta.dart';
import 'credential_action_sheets.dart';
import 'credential_shares_sheet.dart';
import 'quick_create.dart';

/// Left offset of a folder's own row at [depth] (0 = top level). Capped at 4 levels, like the
/// web app, so deep nesting can't squeeze names off a phone screen.
double folderIndent(int depth) => 16.0 + depth.clamp(0, 4) * 20;

/// Shared row rendering for the Credentials/Folders/Tags screens — mirrors the web app's
/// `CredentialRow.tsx`, including its Edit/Duplicate/Copy Password/Delete actions (here
/// behind a "⋮" menu, since a phone-width row can't fit that many icon buttons the way a
/// desktop one can) and a "Move to Folder/Group…" pair standing in for web's
/// drag-and-drop. [showActions] opts a row into that menu; [selectionMode] swaps the
/// leading icon for a checkbox and routes taps to [onToggleSelect] instead of [onTap] —
/// both default off so a caller that wants neither (there currently isn't one) just gets
/// the original plain row.
class CredentialRow extends ConsumerWidget {
  const CredentialRow({
    required this.cred,
    required this.decrypted,
    required this.onTap,
    this.indent = false,
    this.indentLevel = 0,
    this.showActions = false,
    this.selectionMode = false,
    this.selected = false,
    this.onToggleSelect,
    this.onLongPress,
    super.key,
  });

  final CredentialListItem cred;
  final DecryptedCredentialMeta? decrypted;
  final VoidCallback onTap;
  final bool indent;

  /// Depth of the folder this row sits in (0 = top level); only used with [indent], so the row
  /// always sits one notch inside its own folder however deeply that is nested.
  final int indentLevel;
  final bool showActions;
  final bool selectionMode;
  final bool selected;
  final VoidCallback? onToggleSelect;
  final VoidCallback? onLongPress;

  bool get _hasPasswordField =>
      (kCredentialFields[cred.type] ?? const []).any((f) => f.type == 'password' || f.type == 'accounts');

  Future<void> _openActions(BuildContext context, WidgetRef ref) async {
    final action =
        await showCredentialActionsSheet(context,
            showCopyPassword: _hasPasswordField,
            canEdit: cred.canEdit,
            canManage: cred.canManage);
    if (action == null || !context.mounted) return;

    switch (action) {
      case CredentialRowAction.edit:
        final saved = await context.push<bool>('/credentials/${cred.id}/edit');
        if (saved == true) await ref.read(vaultProvider.notifier).refresh();
      case CredentialRowAction.duplicate:
        await _duplicate(context, ref);
      case CredentialRowAction.copyPassword:
        await _copyPassword(context, ref);
      case CredentialRowAction.moveToFolder:
        await _moveToFolder(context, ref);
      case CredentialRowAction.moveToGroup:
        await _moveToGroup(context, ref);
      case CredentialRowAction.delete:
        await _delete(context, ref);
    }
  }

  Future<void> _duplicate(BuildContext context, WidgetRef ref) async {
    try {
      final newId = await ref.read(vaultProvider.notifier).duplicateCredential(cred.id);
      if (!context.mounted) return;
      if (newId == null) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('Failed to duplicate credential.')));
        return;
      }
      ScaffoldMessenger.of(context)
          .showSnackBar(const SnackBar(content: Text('Credential duplicated.')));
      await context.push('/credentials/$newId/edit');
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('Failed to duplicate credential.')));
      }
    }
  }

  Future<void> _copyPassword(BuildContext context, WidgetRef ref) async {
    try {
      final ok = await ref.read(vaultProvider.notifier).copyPassword(cred.id);
      if (!context.mounted) return;
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(
        content: Text(ok ? 'Password copied to clipboard.' : 'Nothing to copy for this credential.'),
      ));
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('Failed to copy password.')));
      }
    }
  }

  Future<void> _moveToFolder(BuildContext context, WidgetRef ref) async {
    final tree = ref.read(folderTreeProvider).value ?? const <FolderNode>[];
    final (picked, folderId) =
        await showFolderPickerSheet(context,
            tree: tree,
            currentFolderId: cred.folderId,
            onCreate: ref.read(canMaintainProvider)
                ? () => showCreateFolderDialog(context, ref)
                : null);
    if (!picked || !context.mounted) return;
    if (folderId == cred.folderId) return;
    try {
      await ref
          .read(vaultProvider.notifier)
          .bulkAssign(credentialIds: [cred.id], updateFolder: true, folderId: folderId);
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text(folderId != null ? 'Moved to folder.' : 'Removed from folder.'),
        ));
      }
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('Failed to move credential.')));
      }
    }
  }

  Future<void> _moveToGroup(BuildContext context, WidgetRef ref) async {
    final groups = ref.read(credentialGroupsProvider).value ?? const <CredentialGroupSummary>[];
    final (picked, groupId) = await showGroupPickerSheet(context,
        groups: groups,
        currentGroupId: cred.credentialGroupId,
        onCreate:
            ref.read(canMaintainProvider) ? () => showCreateGroupDialog(context, ref) : null);
    if (!picked || !context.mounted) return;
    if (groupId == cred.credentialGroupId) return;
    try {
      await ref.read(vaultProvider.notifier).bulkAssign(
          credentialIds: [cred.id], updateCredentialGroup: true, credentialGroupId: groupId);
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(SnackBar(
          content: Text(groupId != null ? 'Moved to credential group.' : 'Removed from credential group.'),
        ));
      }
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('Failed to move credential.')));
      }
    }
  }

  Future<void> _delete(BuildContext context, WidgetRef ref) async {
    if (!await confirmDeleteCredential(context)) return;
    try {
      await ref.read(vaultProvider.notifier).deleteCredential(cred.id);
      if (context.mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('Credential deleted.')));
      }
    } catch (_) {
      if (context.mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(const SnackBar(content: Text('Failed to delete.')));
      }
    }
  }

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final sharedWith = activeShares(ref.watch(sharesByCredentialProvider).value, cred.id);
    final subtitleParts = [
      credentialTypeLabel(cred.type),
      if (decrypted?.subtitle != null && decrypted!.subtitle!.isNotEmpty) decrypted!.subtitle!,
      if (cred.ownerId != ref.watch(authSessionProvider)?.userId)
        'From ${cred.ownerUsername}${cred.canEdit ? '' : ' (view only)'}',
    ];

    return ListTile(
      contentPadding: EdgeInsets.only(left: indent ? folderIndent(indentLevel) + 32 : 16, right: 16),
      leading: selectionMode
          ? Checkbox(value: selected, onChanged: (_) => onToggleSelect?.call())
          : Text(credentialTypeIcon(cred.type), style: const TextStyle(fontSize: 24)),
      title: Row(
        children: [
          Flexible(
            child: Text(decrypted?.name ?? '…',
                overflow: TextOverflow.ellipsis, style: const TextStyle(fontWeight: FontWeight.w600)),
          ),
          if (sharedWith.isNotEmpty) ...[
            const SizedBox(width: 6),
            // "Shared" badge: tap to see who, edit end date / revoke-on-change, or stop sharing.
            InkWell(
              key: ValueKey('shared_badge_${cred.id}'),
              borderRadius: BorderRadius.circular(999),
              onTap: () => showCredentialSharesSheet(context,
                  credentialId: cred.id, credentialName: decrypted?.name ?? credentialTypeLabel(cred.type)),
              child: Tooltip(
                message: 'Shared with ${sharedWith.map((s) => s.sharedWithUsername ?? s.sharedWithGroupName ?? '?').join(', ')}',
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 2),
                  decoration: BoxDecoration(
                    color: Theme.of(context).colorScheme.primary.withValues(alpha: 0.12),
                    borderRadius: BorderRadius.circular(999),
                  ),
                  child: Row(mainAxisSize: MainAxisSize.min, children: [
                    Icon(Icons.share_outlined, size: 12, color: Theme.of(context).colorScheme.primary),
                    const SizedBox(width: 2),
                    Text('${sharedWith.length}',
                        style: TextStyle(fontSize: 11, color: Theme.of(context).colorScheme.primary)),
                  ]),
                ),
              ),
            ),
          ],
          if (cred.isExpired) ...[
            const SizedBox(width: 6),
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 1),
              decoration: BoxDecoration(
                color: Colors.red.withValues(alpha: 0.15),
                borderRadius: BorderRadius.circular(999),
              ),
              child: const Text('Expired', style: TextStyle(fontSize: 10, color: Colors.red)),
            ),
          ],
        ],
      ),
      subtitle: Text(subtitleParts.join(' · '), maxLines: 1, overflow: TextOverflow.ellipsis),
      trailing: selectionMode
          ? null
          : showActions
              ? IconButton(
                  icon: const Icon(Icons.more_vert),
                  tooltip: 'Actions',
                  onPressed: () => _openActions(context, ref),
                )
              : const Icon(Icons.chevron_right, size: 20),
      onTap: selectionMode ? onToggleSelect : onTap,
      onLongPress: selectionMode ? null : onLongPress,
    );
  }
}
