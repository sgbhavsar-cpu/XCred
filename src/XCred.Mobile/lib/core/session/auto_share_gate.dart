import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../providers/auto_share_providers.dart';
import '../providers/core_providers.dart';
import '../providers/share_providers.dart';

/// Shares whatever is outstanding (see [AutoShare]) after sign-in or unlock, after every change
/// this user makes, when the app comes back to the front, and now and then in case somebody else
/// changed what is shared. Mirrors the web app's `AutomaticShares.tsx`.
class AutoShareGate extends ConsumerStatefulWidget {
  const AutoShareGate({required this.child, super.key});
  final Widget child;

  @override
  ConsumerState<AutoShareGate> createState() => _AutoShareGateState();
}

class _AutoShareGateState extends ConsumerState<AutoShareGate> {
  Timer? _soon;
  Timer? _periodic;
  late final AppLifecycleListener _lifecycle;

  @override
  void initState() {
    super.initState();
    _lifecycle = AppLifecycleListener(onResume: () => _run(sticky: true));
  }

  @override
  void dispose() {
    _soon?.cancel();
    _periodic?.cancel();
    _lifecycle.dispose();
    super.dispose();
  }

  void _onSession(bool unlocked) {
    _soon?.cancel();
    _periodic?.cancel();
    if (!unlocked) {
      ScaffoldMessenger.maybeOf(context)?.clearMaterialBanners();
      return;
    }
    _periodic = Timer.periodic(const Duration(minutes: 5), (_) => _run(sticky: true));
    _run(sticky: true);
  }

  void _onChange(VaultChange change) {
    if (change.accessRemoved > 0) {
      final n = change.accessRemoved;
      ScaffoldMessenger.maybeOf(context)?.showSnackBar(SnackBar(
          content: Text('Access changed: sharing ended for $n credential${n == 1 ? '' : 's'} '
              'because of this move.')));
      ref.invalidate(sharesByCredentialProvider);
    }
    ref.invalidate(shareRulesProvider); // a deleted or newly private folder ends its sharing
    _soon?.cancel();
    _soon = Timer(const Duration(milliseconds: 300), () => _run(sticky: false));
  }

  /// [sticky]: the user didn't just do this themselves (say, an Admin turned on team sharing), so
  /// the notice stays until they close it.
  Future<void> _run({required bool sticky}) async {
    if (ref.read(authSessionProvider) == null) return;
    final AutoShareResult result;
    try {
      result = await ref.read(autoShareProvider).sync();
    } catch (_) {
      return; // still pending: the next run retries
    }
    if (!mounted || result.credentials == 0) return;
    final messenger = ScaffoldMessenger.maybeOf(context);
    if (messenger == null) return;
    if (!sticky) {
      messenger.showSnackBar(SnackBar(content: Text(result.message)));
      return;
    }
    // A banner rather than a lasting SnackBar, which would hold up every later message.
    messenger.showMaterialBanner(MaterialBanner(
      leading: const Icon(Icons.share_outlined),
      content: Text(result.message),
      actions: [
        TextButton(onPressed: messenger.hideCurrentMaterialBanner, child: const Text('OK')),
      ],
    ));
  }

  @override
  Widget build(BuildContext context) {
    // A refreshed token makes a new session object; only an actual unlock/lock matters here.
    ref.listen(authSessionProvider.select((s) => s?.privateKey), (_, key) => _onSession(key != null));
    ref.listen(vaultChangeProvider, (_, change) => _onChange(change));
    return widget.child;
  }
}
