// Mirrors the web app's lib/health.ts: runs on the decrypted vault, the server never sees a
// password.

import 'dart:convert';
import 'dart:typed_data';

import 'package:pointycastle/export.dart' show SHA256Digest;

import '../crypto/password_strength.dart';
import '../models/credential_models.dart';
import 'accounts.dart';
import 'credential_fields.dart';

/// Login passwords only: PINs, card and document numbers are short or fixed by someone else.
List<String> loginPasswords(String type, Map<String, dynamic> fields) {
  final defs = kCredentialFields[type] ?? const <FieldDef>[];
  final values = defs.any((d) => d.type == 'accounts')
      ? [for (final a in readAccounts(fields)) a.password]
      : [
          for (final d in defs)
            if (d.type == 'password' && d.key.toLowerCase().endsWith('password'))
              fields[d.key] as String? ?? ''
        ];
  return values.where((v) => v.isNotEmpty).toList();
}

bool isWeak(List<String> passwords) =>
    passwords.any((p) => p.length < 8 || passwordStrength(p).score <= 1);

Set<String> passwordPrints(List<String> passwords) => {
      for (final p in passwords)
        base64Encode(SHA256Digest().process(Uint8List.fromList(utf8.encode(p))))
    };

/// Calendar days from today until [date]; negative once expired.
int daysLeft(DateTime date, [DateTime? now]) {
  final today = (now ?? DateTime.now()).toUtc();
  final end = date.toUtc();
  return DateTime.utc(end.year, end.month, end.day)
      .difference(DateTime.utc(today.year, today.month, today.day))
      .inDays;
}

enum HealthIssue { expired, expiring, reused, weak, missing }

class VaultHealth {
  const VaultHealth(this.score, this.issues);

  /// Share of the checked credentials with no issue, 0-100; null when there is nothing to check.
  final int? score;
  final Map<HealthIssue, List<String>> issues;
}

/// Pass only the credentials the user can fix (their own).
VaultHealth vaultHealth(List<CredentialListItem> credentials,
    Map<String, DecryptedCredentialMeta> decrypted, int warningDays) {
  final issues = {for (final i in HealthIssue.values) i: <String>[]};
  final usedBy = <String, Set<String>>{};
  for (final c in credentials) {
    final meta = decrypted[c.id];
    final expiry = c.expiryDate;
    if (expiry != null) {
      final left = daysLeft(expiry);
      if (left < 0) {
        issues[HealthIssue.expired]!.add(c.id);
      } else if (left <= warningDays) {
        issues[HealthIssue.expiring]!.add(c.id);
      }
    }
    if (meta == null) continue;
    if (!meta.hasPassword) issues[HealthIssue.missing]!.add(c.id);
    if (meta.weakPassword) issues[HealthIssue.weak]!.add(c.id);
    for (final print in meta.passwordPrints) {
      (usedBy[print] ??= {}).add(c.id);
    }
  }
  issues[HealthIssue.reused]!
      .addAll({for (final ids in usedBy.values) if (ids.length > 1) ...ids});
  final affected = {for (final ids in issues.values) ...ids};
  final total = credentials.length;
  return VaultHealth(
      total == 0 ? null : (100 * (total - affected.length) / total).round(), issues);
}
