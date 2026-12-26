import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/providers/core_providers.dart';
import '../../core/providers/vault_providers.dart';
import '../../core/session/org_settings.dart';
import '../../core/session/session_actions.dart';
import 'my_vault_view.dart';
import 'team_view.dart';

/// Find and copy a credential, see what needs fixing; an Admin also gets a Team tab. Mirrors the
/// web app's `DashboardPage`.
class DashboardScreen extends ConsumerStatefulWidget {
  const DashboardScreen({super.key});

  @override
  ConsumerState<DashboardScreen> createState() => _DashboardScreenState();
}

class _DashboardScreenState extends ConsumerState<DashboardScreen> {
  List<String> _recentIds = const [];
  String? _error;

  @override
  void initState() {
    super.initState();
    _load();
  }

  /// Recently used ids and the organisation's settings. The vault itself comes from
  /// [vaultProvider], so the dashboard still works offline without these.
  Future<void> _load() async {
    try {
      final data = await ref
          .read(apiClientProvider)
          .get<Map<String, dynamic>>(
            '/api/dashboard',
            (json) => json as Map<String, dynamic>,
          );
      if (!mounted) return;
      setState(() {
        _error = null;
        _recentIds = [
          for (final id in data['recentCredentialIds'] as List? ?? const [])
            '$id',
        ];
      });
      final orgSettingsJson = data['orgSettings'] as Map<String, dynamic>?;
      if (orgSettingsJson != null) {
        ref
            .read(orgSettingsProvider.notifier)
            .set(OrgSettings.fromJson(orgSettingsJson));
      }
    } catch (_) {
      if (mounted)
        setState(
          () => _error =
              'Could not reach the server. Recently used may be out of date.',
        );
    }
  }

  Future<void> _refresh() async {
    await Future.wait([_load(), ref.read(vaultProvider.notifier).refresh()]);
  }

  @override
  Widget build(BuildContext context) {
    final session = ref.watch(authSessionProvider);
    final isAdmin = ref.watch(isAdminProvider);
    final vault = RefreshIndicator(
      onRefresh: _refresh,
      child: MyVaultView(recentIds: _recentIds, error: _error),
    );
    final scaffold = Scaffold(
      appBar: AppBar(
        title: Text('Hi, ${session?.username ?? ''}'),
        actions: [
          IconButton(
            icon: const Icon(Icons.settings_outlined),
            tooltip: 'Settings',
            onPressed: () => context.push('/settings'),
          ),
          IconButton(
            icon: const Icon(Icons.lock_outline),
            tooltip: 'Lock now',
            onPressed: () => lockNow(ref),
          ),
          IconButton(
            icon: const Icon(Icons.logout),
            tooltip: 'Log out',
            onPressed: () => logOut(ref),
          ),
        ],
        bottom: isAdmin
            ? const TabBar(
                tabs: [
                  Tab(text: 'My vault'),
                  Tab(text: 'Team'),
                ],
              )
            : null,
      ),
      body: isAdmin ? TabBarView(children: [vault, const TeamView()]) : vault,
    );
    return isAdmin
        ? DefaultTabController(length: 2, child: scaffold)
        : scaffold;
  }
}
