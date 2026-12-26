import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/api_client.dart';
import '../../core/api/error_messages.dart';
import '../../core/models/credential_models.dart';
import '../../core/providers/core_providers.dart';
import '../../core/providers/vault_providers.dart';
import '../../core/vault/credential_fields.dart';
import '../../core/vault/credential_search.dart';
import '../../core/vault/credential_type_meta.dart';
import '../../core/vault/vault_health.dart';
import '../credentials/widgets/password_generator_sheet.dart';

const _issueLabels = {
  HealthIssue.expired: 'expired',
  HealthIssue.expiring: 'expiring soon',
  HealthIssue.reused: 'reused password',
  HealthIssue.weak: 'weak password',
  HealthIssue.missing: 'missing password',
};

class MyVaultView extends ConsumerStatefulWidget {
  const MyVaultView({super.key, required this.recentIds, this.error});
  final List<String> recentIds;
  final String? error;

  @override
  ConsumerState<MyVaultView> createState() => _MyVaultViewState();
}

class _MyVaultViewState extends ConsumerState<MyVaultView> {
  String _query = '';
  HealthIssue? _issue;

  void _say(String text) =>
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));

  Future<void> _copyPassword(String id) async {
    try {
      final copied = await ref.read(vaultProvider.notifier).copyPassword(id);
      if (mounted)
        _say(copied ? 'Password copied.' : 'There is no password to copy.');
    } catch (_) {
      if (mounted) _say('Could not copy.');
    }
  }

  Future<void> _copyUsername(String id, String username) async {
    await Clipboard.setData(ClipboardData(text: username));
    ref
        .read(apiClientProvider)
        .post<String>(
          '/api/credentials/$id/copy?field=username',
          identityFromData<String>,
          data: null,
        )
        .catchError((_) => '');
    if (mounted) _say('Username copied.');
  }

  Future<void> _generate() async {
    final password = await showPasswordGeneratorSheet(context);
    if (password == null) return;
    await Clipboard.setData(ClipboardData(text: password));
    final seconds = ref.read(orgSettingsProvider).clipboardClearSeconds;
    Future.delayed(Duration(seconds: seconds), () async {
      final current = await Clipboard.getData(Clipboard.kTextPlain);
      if (current?.text == password)
        await Clipboard.setData(const ClipboardData(text: ''));
    });
    if (mounted) _say('Password copied.');
  }

  Widget _row(
    CredentialListItem item,
    DecryptedCredentialMeta? meta, {
    Widget? badge,
  }) {
    final name = meta?.name ?? credentialTypeLabel(item.type);
    final username = meta?.subtitle;
    final hasSecret =
        (meta?.hasPassword ?? false) &&
        (kCredentialFields[item.type] ?? const <FieldDef>[]).any(
          (f) => f.type == 'password' || f.type == 'accounts',
        );
    return ListTile(
      dense: true,
      contentPadding: const EdgeInsets.symmetric(horizontal: 12),
      leading: Text(
        credentialTypeIcon(item.type),
        style: const TextStyle(fontSize: 20),
      ),
      title: Text(name, maxLines: 1, overflow: TextOverflow.ellipsis),
      subtitle: Text(
        [username, item.folderName].whereType<String>().join(' · ').isEmpty
            ? credentialTypeLabel(item.type)
            : [username, item.folderName].whereType<String>().join(' · '),
        maxLines: 1,
        overflow: TextOverflow.ellipsis,
      ),
      onTap: () => context.push('/credentials/${item.id}'),
      trailing: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          ?badge,
          if (username != null)
            IconButton(
              icon: const Icon(Icons.person_outline),
              tooltip: 'Copy username of $name',
              onPressed: () => _copyUsername(item.id, username),
            ),
          if (hasSecret)
            IconButton(
              icon: const Icon(Icons.copy_outlined),
              tooltip: 'Copy password of $name',
              onPressed: () => _copyPassword(item.id),
            ),
        ],
      ),
    );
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
    final vaultAsync = ref.watch(vaultProvider);
    final vault = vaultAsync.value;
    final userId = ref.watch(authSessionProvider)?.userId;
    final warningDays = ref.watch(orgSettingsProvider).expiryWarningDays;
    final credentials = vault?.credentials ?? const <CredentialListItem>[];
    final decrypted =
        vault?.decrypted ?? const <String, DecryptedCredentialMeta>{};
    final byId = {for (final c in credentials) c.id: c};

    final tokens = tokenizeQuery(_query);
    final scored =
        [
            for (final c in credentials)
              if (tokens.isNotEmpty)
                (
                  item: c,
                  score: scoreSearchText(
                    decrypted[c.id]?.searchText ?? '',
                    decrypted[c.id]?.searchName ?? '',
                    tokens,
                  ),
                ),
          ].where((r) => r.score > 0).toList()
          ..sort((a, b) => b.score.compareTo(a.score));

    final health = vaultHealth(
      [
        for (final c in credentials)
          if (c.ownerId == userId) c,
      ],
      decrypted,
      warningDays,
    );
    final recent = [
      for (final id in widget.recentIds) ?byId[id],
    ].take(6).toList();
    // Also what others shared with me: an expired shared login blocks me just the same.
    final attention = [
      for (final c in credentials)
        if (c.expiryDate != null && daysLeft(c.expiryDate!) <= warningDays) c,
    ]..sort((a, b) => a.expiryDate!.compareTo(b.expiryDate!));
    final folderCounts = <String, int>{};
    for (final c in credentials) {
      final folder = c.folderName;
      if (folder != null)
        folderCounts[folder] = (folderCounts[folder] ?? 0) + 1;
    }
    final topFolders = folderCounts.entries.toList()
      ..sort((a, b) => b.value.compareTo(a.value));

    Widget expiryBadge(CredentialListItem c) {
      final left = daysLeft(c.expiryDate!);
      return Text(
        left < 0
            ? 'Expired ${-left}d'
            : left == 0
            ? 'Today'
            : '${left}d left',
        style: TextStyle(
          fontSize: 12,
          fontWeight: FontWeight.w600,
          color: left < 0
              ? Theme.of(context).colorScheme.error
              : Colors.orange.shade800,
        ),
      );
    }

    Widget link(String label, IconData icon, String route) =>
        OutlinedButton.icon(
          onPressed: () => context.push(route),
          icon: Icon(icon),
          label: Text(label),
        );

    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        if (widget.error != null)
          Padding(
            padding: const EdgeInsets.only(bottom: 8),
            child: Text(widget.error!),
          ),
        TextField(
          onChanged: (v) => setState(() => _query = v),
          decoration: const InputDecoration(
            prefixIcon: Icon(Icons.search),
            labelText: 'Search credentials',
            border: OutlineInputBorder(),
          ),
        ),
        const SizedBox(height: 12),
        if (tokens.isNotEmpty)
          _section('Search results', [
            for (final r in scored.take(8)) _row(r.item, decrypted[r.item.id]),
            if (scored.length > 8)
              Padding(
                padding: const EdgeInsets.all(12),
                child: Text(
                  '${scored.length - 8} more. Type more to narrow it down.',
                ),
              ),
          ], empty: 'No credential matches.'),
        Wrap(
          spacing: 8,
          runSpacing: 4,
          children: [
            FilledButton.icon(
              onPressed: () => context.push('/credentials/new'),
              icon: const Icon(Icons.add),
              label: const Text('New credential'),
            ),
            OutlinedButton.icon(
              onPressed: _generate,
              icon: const Icon(Icons.key_outlined),
              label: const Text('Generate password'),
            ),
            link('Share a folder', Icons.folder_shared_outlined, '/folders'),
          ],
        ),
        const SizedBox(height: 8),
        FilledButton.tonalIcon(
          onPressed: () => context.push('/credentials'),
          icon: const Icon(Icons.list_alt_outlined),
          label: const Text('Browse Credentials'),
        ),
        const SizedBox(height: 4),
        Wrap(
          spacing: 8,
          runSpacing: 4,
          children: [
            link('Folders', Icons.folder_outlined, '/folders'),
            link('Teams', Icons.groups_outlined, '/teams'),
            link('Tags', Icons.label_outline, '/tags'),
            link('Shared', Icons.share_outlined, '/shares'),
          ],
        ),
        const SizedBox(height: 12),
        if (vault == null)
          vaultAsync.hasError
              ? Text(friendlyErrorMessage(vaultAsync.error!))
              : const Center(child: CircularProgressIndicator())
        else ...[
          _section(
            health.score == null
                ? 'Vault health'
                : 'Vault health: ${health.score} / 100',
            [
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                child: Text(
                  health.score == null
                      ? 'You have no credentials of your own to check.'
                      : 'Share of your own credentials with no issue. Checked on this device.',
                  style: Theme.of(context).textTheme.bodySmall,
                ),
              ),
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                child: Wrap(
                  spacing: 8,
                  children: [
                    for (final e in health.issues.entries)
                      if (e.value.isNotEmpty)
                        ChoiceChip(
                          label: Text(
                            '${e.value.length} ${_issueLabels[e.key]}',
                          ),
                          selected: _issue == e.key,
                          onSelected: (on) =>
                              setState(() => _issue = on ? e.key : null),
                        ),
                  ],
                ),
              ),
              if (_issue != null)
                for (final id in health.issues[_issue]!)
                  _row(byId[id]!, decrypted[id]),
            ],
          ),
          _section('Recently used', [
            for (final c in recent) _row(c, decrypted[c.id]),
          ], empty: 'Credentials you open or copy appear here.'),
          _section('Needs attention', [
            for (final c in attention)
              _row(c, decrypted[c.id], badge: expiryBadge(c)),
          ], empty: 'Nothing expired or expiring.'),
          if (topFolders.isNotEmpty)
            _section('Your folders', [
              Padding(
                padding: const EdgeInsets.symmetric(horizontal: 12),
                child: Wrap(
                  spacing: 8,
                  children: [
                    for (final f in topFolders.take(8))
                      ActionChip(
                        avatar: const Icon(Icons.folder_outlined, size: 18),
                        label: Text('${f.key}  ${f.value}'),
                        onPressed: () => context.push('/folders'),
                      ),
                  ],
                ),
              ),
            ]),
        ],
      ],
    );
  }
}
