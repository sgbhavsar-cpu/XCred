import 'package:flutter/material.dart';

/// Folders and credential groups are common to everyone unless their creator makes them
/// private. Shared by both screens; mirrors the web app's `components/Privacy.tsx`.
class PrivateSwitch extends StatelessWidget {
  const PrivateSwitch({required this.value, required this.onChanged, super.key});
  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) => SwitchListTile(
        contentPadding: EdgeInsets.zero,
        title: const Text('Private'),
        subtitle: const Text('Only you can see it'),
        value: value,
        onChanged: onChanged,
      );
}

/// A folder/group name, with a lock after it when it is private.
class PrivacyTitle extends StatelessWidget {
  const PrivacyTitle(this.name, {required this.isPrivate, super.key});
  final String name;
  final bool isPrivate;

  @override
  Widget build(BuildContext context) {
    final text = Text(name, style: const TextStyle(fontWeight: FontWeight.w600));
    if (!isPrivate) return text;
    return Row(
      children: [
        Flexible(child: text),
        const SizedBox(width: 6),
        const Icon(Icons.lock_outline, size: 16, semanticLabel: 'Private'),
      ],
    );
  }
}

Future<bool> confirmPrivacyChange(
  BuildContext context, {
  required String kind,
  required String name,
  required bool makePrivate,
}) async {
  final confirmed = await showDialog<bool>(
    context: context,
    builder: (context) => AlertDialog(
      title: Text(makePrivate ? 'Make private?' : 'Make public?'),
      content: Text(makePrivate
          ? 'Only you will see "$name"${kind == 'folder' ? ' and its subfolders' : ''}. '
              'Sharing the $kind as a whole stops, and so does access that comes from a team. '
              'Credentials you shared one by one stay shared.'
          : 'Everyone will see the name of this $kind, "$name". Its credentials stay visible '
              'only to you, the people you share them with, and any team you are in that shares '
              'everything.'),
      actions: [
        TextButton(onPressed: () => Navigator.of(context).pop(false), child: const Text('Cancel')),
        FilledButton(
          onPressed: () => Navigator.of(context).pop(true),
          child: Text(makePrivate ? 'Make private' : 'Make public'),
        ),
      ],
    ),
  );
  return confirmed ?? false;
}
