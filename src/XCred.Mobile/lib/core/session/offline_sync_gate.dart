import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/offline_interceptors.dart';
import '../providers/core_providers.dart';
import '../providers/offline_providers.dart';
import '../router/app_router.dart';
import 'session_actions.dart';

/// Keeps the offline copy up to date (after sign-in or unlock, after changes, when the app comes
/// back to the front and every 15 minutes), and says so when the sign-in has to be repeated.
class OfflineSyncGate extends ConsumerStatefulWidget {
  const OfflineSyncGate({required this.child, super.key});
  final Widget child;

  @override
  ConsumerState<OfflineSyncGate> createState() => _OfflineSyncGateState();
}

class _OfflineSyncGateState extends ConsumerState<OfflineSyncGate> {
  Timer? _soon;
  Timer? _periodic;
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(onResume: _run);
  }

  @override
  void dispose() {
    _soon?.cancel();
    _periodic?.cancel();
    _lifecycle.dispose();
    super.dispose();
  }

  void _schedule(Duration delay) {
    _soon?.cancel();
    _soon = Timer(delay, _run);
  }

  void _run() {
    if (!mounted || ref.read(authSessionProvider) == null) return;
    unawaited(ref.read(offlineSyncProvider.notifier).run().catchError((_) {}));
  }

  @override
  Widget build(BuildContext context) {
    ref.listen(authSessionProvider.select((s) => s?.privateKey), (_, key) {
      _soon?.cancel();
      _periodic?.cancel();
      if (key == null) return;
      // Let the first screen load before the download competes with it.
      _schedule(const Duration(seconds: 2));
      _periodic = Timer.periodic(const Duration(minutes: 15), (_) => _run());
    });
    ref.listen(vaultChangeProvider, (_, _) => _schedule(const Duration(seconds: 5)));

    final dead = ref.watch(sessionExpiredProvider);
    final expired =
        dead != null && ref.watch(authSessionProvider.select((s) => s?.refreshToken)) == dead;
    return Column(
      children: [
        Expanded(child: widget.child),
        if (expired)
          Material(
            color: Theme.of(context).colorScheme.errorContainer,
            child: SafeArea(
              top: false,
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 16),
                child: Row(
                  children: [
                    const Expanded(
                      child: Text('Your sign-in has expired. Showing saved data.'),
                    ),
                    TextButton(
                      onPressed: () {
                        final router = ref.read(goRouterProvider);
                        lockNow(ref);
                        router.go('/login');
                      },
                      child: const Text('Sign in'),
                    ),
                  ],
                ),
              ),
            ),
          ),
      ],
    );
  }
}
