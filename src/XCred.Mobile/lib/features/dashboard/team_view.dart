import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/error_messages.dart';
import '../../core/auth/roles.dart';
import '../../core/models/admin_models.dart';
import '../../core/providers/admin_providers.dart';
import '../../core/providers/share_providers.dart';

/// The team's latest audit entries, for the Admin's Team tab.
final teamActivityProvider = FutureProvider.autoDispose<List<AuditLogEntry>>(
  (ref) async =>
      (await ref.read(adminRepositoryProvider).getAuditLog(pageSize: 12)).items,
);

/// "FolderShared" -> "Folder shared".
String readableAction(String action) => action.replaceAllMapped(
  RegExp(r'([a-z])([A-Z])'),
  (m) => '${m[1]} ${m[2]!.toLowerCase()}',
);

String _date(DateTime d) {
  final l = d.toLocal();
  String two(int n) => n.toString().padLeft(2, '0');
  return '${l.year}-${two(l.month)}-${two(l.day)}';
}

/// Admin only: who has access, what is shared, and what changed.
class TeamView extends ConsumerStatefulWidget {
  const TeamView({super.key});

  @override
  ConsumerState<TeamView> createState() => _TeamViewState();
}

class _TeamViewState extends ConsumerState<TeamView> {
  final _roles = <String, String>{};

  Future<void> _refresh() async {
    ref.invalidate(teamActivityProvider);
    ref.invalidate(sharedContainersProvider);
    await ref.read(adminUsersProvider.notifier).refresh();
  }

  Future<void> _approve(AdminUserSummary user) async {
    final messenger = ScaffoldMessenger.of(context);
    final role = _roles[user.id] ?? kDefaultRole;
    try {
      await ref.read(adminRepositoryProvider).approveUser(user.id, role: role);
      messenger.showSnackBar(
        SnackBar(
          content: Text(
            '${user.username} approved as ${roleInfo(role).label}.',
          ),
        ),
      );
      await _refresh();
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(friendlyErrorMessage(e))));
    }
  }

  Widget _section(String title, List<Widget> children, {String? empty}) => Card(
    margin: const EdgeInsets.only(bottom: 12),
    child: Padding(
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Padding(
            padding: const EdgeInsets.fromLTRB(12, 4, 12, 4),
            child: Text(title, style: Theme.of(context).textTheme.titleSmall),
          ),
          if (children.isEmpty && empty != null)
            Padding(padding: const EdgeInsets.all(12), child: Text(empty)),
          ...children,
        ],
      ),
    ),
  );

  @override
  Widget build(BuildContext context) {
    final users = ref.watch(adminUsersProvider);
    final shares = ref.watch(sharedContainersProvider);
    final activity = ref.watch(teamActivityProvider);
    final error = users.error ?? shares.error ?? activity.error;
    if (error != null) {
      return Center(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.all(16),
              child: Text(friendlyErrorMessage(error)),
            ),
            TextButton(onPressed: _refresh, child: const Text('Retry')),
          ],
        ),
      );
    }
    final all = users.value, shared = shares.value?.given, log = activity.value;
    if (all == null || shared == null || log == null) {
      return const Center(child: CircularProgressIndicator());
    }
    final pending = all.where((u) => !u.isApproved && u.isActive).toList();
    final active = all.where((u) => u.isApproved && u.isActive).length;

    return RefreshIndicator(
      onRefresh: _refresh,
      child: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          Wrap(
            spacing: 8,
            children: [
              Chip(label: Text('$active active users')),
              Chip(label: Text('${shared.length} shared')),
              Chip(label: Text('${pending.length} waiting for approval')),
            ],
          ),
          const SizedBox(height: 8),
          if (pending.isNotEmpty)
            _section('Waiting for approval', [
              for (final u in pending)
                ListTile(
                  title: Text(u.username),
                  subtitle: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(u.email),
                      Wrap(
                        spacing: 16,
                        crossAxisAlignment: WrapCrossAlignment.center,
                        children: [
                          DropdownButton<String>(
                            value: _roles[u.id] ?? kDefaultRole,
                            items: [
                              for (final r in kRoles)
                                DropdownMenuItem(
                                  value: r.value,
                                  child: Text(r.label),
                                ),
                            ],
                            onChanged: (v) => setState(() => _roles[u.id] = v!),
                          ),
                          FilledButton(
                            onPressed: () => _approve(u),
                            child: const Text('Approve'),
                          ),
                        ],
                      ),
                    ],
                  ),
                ),
            ]),
          _section('Shared folders, groups and teams', [
            for (final c in shared)
              ListTile(
                dense: true,
                leading: Icon(switch (c.kind) {
                  SharedKind.folder => Icons.folder_shared_outlined,
                  SharedKind.group => Icons.layers_outlined,
                  SharedKind.team => Icons.groups_outlined,
                }),
                title: Text(c.title),
                subtitle: Text('With ${c.recipient}'),
                onTap: () => context.push('/shares'),
              ),
          ], empty: 'No folder or group is shared.'),
          _section('People', [
            for (final u in all.where((u) => u.isApproved || !u.isActive))
              ListTile(
                dense: true,
                leading: CircleAvatar(
                  radius: 14,
                  child: Text(u.username[0].toUpperCase()),
                ),
                title: Text(u.username),
                subtitle: Text(
                  '${roleInfo(u.role).label} · ${!u.isActive
                      ? 'deactivated'
                      : u.lastLoginAt == null
                      ? 'never signed in'
                      : 'last sign-in ${_date(u.lastLoginAt!)}'}',
                ),
                onTap: () => context.push('/admin'),
              ),
          ]),
          _section('Activity across the team', [
            for (final e in log)
              ListTile(
                dense: true,
                title: Text(
                  '${e.username ?? 'Unknown'} · ${readableAction(e.action)}',
                ),
                subtitle: Text(
                  [
                    _date(e.timestamp),
                    e.detail,
                  ].whereType<String>().join(' · '),
                ),
              ),
          ]),
        ],
      ),
    );
  }
}
