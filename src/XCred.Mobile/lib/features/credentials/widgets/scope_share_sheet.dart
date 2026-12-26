import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../../core/api/error_messages.dart';
import '../../../core/models/share_models.dart';
import '../../../core/providers/auto_share_providers.dart';
import '../../../core/providers/share_providers.dart';
import '../../../core/providers/team_providers.dart';
import '../../../core/providers/vault_providers.dart';
import '../../../core/widgets/option_picker.dart';
import '../../../core/widgets/picker_field.dart';

String _plural(int n) => '$n credential${n == 1 ? '' : 's'}';
String _date(DateTime d) => d.toIso8601String().substring(0, 10);

/// Share a whole folder or credential group: what is in it now and whatever is added later.
/// Also lists who it is shared with, and stops it. Mirrors the web app's `ScopeShareModal`.
Future<void> showScopeShareSheet(
  BuildContext context, {
  required bool isFolder,
  required String id,
  required String name,
  required bool isPrivate,
}) =>
    showModalBottomSheet(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (context) =>
          _ScopeShareSheet(isFolder: isFolder, id: id, name: name, isPrivate: isPrivate),
    );

class _ScopeShareSheet extends ConsumerStatefulWidget {
  const _ScopeShareSheet(
      {required this.isFolder, required this.id, required this.name, required this.isPrivate});
  final bool isFolder;
  final String id;
  final String name;
  final bool isPrivate;

  @override
  ConsumerState<_ScopeShareSheet> createState() => _ScopeShareSheetState();
}

class _ScopeShareSheetState extends ConsumerState<_ScopeShareSheet> {
  /// `user:<id>` or `team:<id>`.
  String? _target;
  DateTime? _expiry;
  bool _busy = false;

  bool get _isTeam => _target?.startsWith('team:') ?? false;
  String get _what => widget.isFolder ? 'folder' : 'credential group';

  void _snack(String text) {
    if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  }

  Future<void> _share(String recipient) async {
    setState(() => _busy = true);
    final id = _target!.substring(5);
    try {
      await ref.read(sharesRepositoryProvider).createRule(
            folderId: widget.isFolder ? widget.id : null,
            credentialGroupId: widget.isFolder ? null : widget.id,
            userId: _isTeam ? null : id,
            teamId: _isTeam ? id : null,
            expiresAt: _expiry,
          );
      AutoShareResult? done;
      try {
        done = await ref.read(autoShareProvider).sync();
      } catch (_) {/* retried automatically */}
      ref.invalidate(shareRulesProvider);
      if (!mounted) return;
      _snack(done == null
          ? '${widget.name} is shared with $recipient, but some credentials still have to be '
              'shared. This is retried automatically.'
          : '${done.credentials > 0 ? 'Shared ${_plural(done.credentials)} from ${widget.name} with $recipient' : '${widget.name} is shared with $recipient'}. '
              'New ones are shared automatically.');
      Navigator.of(context).pop();
    } catch (e) {
      _snack(serverReasonOr(e, 'Share failed.'));
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _stop(ShareRule rule) async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (context) => AlertDialog(
        title: const Text('Stop sharing?'),
        content: Text(stopRuleText(rule)),
        actions: [
          TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('Cancel')),
          FilledButton(
            style: FilledButton.styleFrom(backgroundColor: Theme.of(context).colorScheme.error),
            onPressed: () => Navigator.of(context).pop(true),
            child: const Text('Stop sharing'),
          ),
        ],
      ),
    );
    if (ok != true) return;
    setState(() => _busy = true);
    try {
      final still = await ref.read(sharesRepositoryProvider).removeRule(rule.id);
      ref.invalidate(sharesByCredentialProvider);
      ref.invalidate(sharedByMeProvider);
      await ref.read(shareRulesProvider.notifier).refresh();
      _snack(still == 0
          ? 'Stopped sharing with ${rule.recipient}.'
          : 'Stopped sharing. ${rule.recipient} can still open ${_plural(still)} here, through a '
              'team or another shared folder or group.');
    } catch (e) {
      _snack(serverReasonOr(e, 'Failed to stop sharing.'));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _pickExpiry() async {
    final now = DateTime.now();
    final picked = await showDatePicker(
      context: context,
      initialDate: _expiry ?? now.add(const Duration(days: 30)),
      firstDate: now,
      lastDate: DateTime(2100),
    );
    if (picked != null) setState(() => _expiry = picked);
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final hint = theme.textTheme.bodySmall?.copyWith(color: theme.hintColor);
    final usersAsync = ref.watch(usersProvider);
    // A private folder is only the owner's own, so there is nothing to share both ways.
    final canPickTeam = ref.watch(isAdminProvider) && !widget.isPrivate;
    final options = [
      if (canPickTeam)
        for (final t in ref.watch(teamsProvider).value ?? const [])
          PickOption<String?>(
              value: 'team:${t.id}',
              label: 'Team ${t.name}',
              hint: '${t.memberCount} member${t.memberCount == 1 ? '' : 's'}, both ways'),
      for (final u in usersAsync.value ?? const <UserSummary>[])
        PickOption<String?>(value: 'user:${u.id}', label: u.username, hint: u.pickerHint),
    ];
    final rules = [
      for (final r in ref.watch(shareRulesProvider).value ?? const <ShareRule>[])
        if (r.scopeId == widget.id) r,
    ];

    return SingleChildScrollView(
      padding: EdgeInsets.only(
          left: 20, right: 20, top: 16, bottom: MediaQuery.of(context).viewInsets.bottom + 16),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Row(
            children: [
              Expanded(
                child: Text('Share $_what ${widget.name}',
                    style: const TextStyle(fontWeight: FontWeight.w600, fontSize: 16)),
              ),
              IconButton(icon: const Icon(Icons.close), onPressed: () => Navigator.of(context).pop()),
            ],
          ),
          if (rules.isNotEmpty) Text('Shared with', style: hint),
          for (final r in rules)
            ListTile(
              key: ValueKey('share_rule_${r.id}'),
              contentPadding: EdgeInsets.zero,
              leading: Icon(r.teamId != null ? Icons.groups_outlined : Icons.person_outline),
              title: Text(r.recipient),
              subtitle: Text(r.expiresAt == null
                  ? 'No end date'
                  : '${r.isExpired ? 'Ended' : 'Until'} ${_date(r.expiresAt!)}'),
              trailing: r.canManage
                  ? TextButton(
                      onPressed: _busy ? null : () => _stop(r), child: const Text('Stop sharing'))
                  : null,
            ),
          const SizedBox(height: 8),
          if (usersAsync.isLoading && options.isEmpty)
            const Padding(padding: EdgeInsets.all(16), child: Center(child: CircularProgressIndicator()))
          else if (options.isEmpty)
            const Text('No other users in the organisation.')
          else
            PickerField<String?>(
              key: const ValueKey('scope_share_target'),
              label: 'Share with',
              placeholder: canPickTeam ? 'Select a user or team…' : 'Select a user…',
              value: _target,
              options: options,
              onChanged: (v) => setState(() => _target = v),
            ),
          const SizedBox(height: 8),
          Row(
            children: [
              TextButton.icon(
                onPressed: _pickExpiry,
                icon: const Icon(Icons.event, size: 18),
                label: Text(_expiry == null ? 'Access expires (optional)' : 'Expires ${_date(_expiry!)}'),
              ),
              if (_expiry != null)
                IconButton(
                    icon: const Icon(Icons.clear, size: 18),
                    tooltip: 'No expiry',
                    onPressed: () => setState(() => _expiry = null)),
            ],
          ),
          Text(
            _isTeam
                ? "Every member sees all members' credentials in this $_what, now and in future. "
                    "Each member's are shared when they next sign in."
                : 'They get your credentials in this $_what${widget.isFolder ? ' and its subfolders' : ''}, '
                    "now and in future. Other people's stay hidden, and so does anything in "
                    '${widget.isPrivate ? 'another' : 'a'} private folder or group.',
            style: hint,
          ),
          const SizedBox(height: 12),
          FilledButton(
            key: const ValueKey('scope_share_submit'),
            onPressed: (_target == null || _busy)
                ? null
                : () => _share(options.firstWhere((o) => o.value == _target).label),
            child: Text(_busy ? 'Working…' : 'Share'),
          ),
        ],
      ),
    );
  }
}

/// What the user is told before sharing [rule] ends.
String stopRuleText(ShareRule rule) => rule.teamId != null
    ? 'Stop sharing "${rule.name}" with ${rule.recipient}? Members lose access to each other\'s '
        'credentials in it, except those shared in another way.'
    : 'Stop sharing "${rule.name}" with ${rule.recipient}? They lose access to all your credentials '
        'in it, including any you shared with them one by one.';
