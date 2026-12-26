import 'package:flutter_test/flutter_test.dart';
import 'package:xcred_mobile/core/models/credential_models.dart';
import 'package:xcred_mobile/core/vault/vault_health.dart';
import 'package:xcred_mobile/features/dashboard/team_view.dart';

CredentialListItem _item(String id, {DateTime? expiry}) =>
    CredentialListItem.fromJson({
      'id': id,
      'type': 'WebsiteLogin',
      'encryptedData': '',
      'dataIv': '',
      'encryptedCredentialKey': '',
      'expiryDate': expiry?.toIso8601String(),
      'ownerId': 'me',
      'ownerUsername': 'me',
      'createdAt': '2026-01-01T00:00:00Z',
      'updatedAt': '2026-01-01T00:00:00Z',
    });

DecryptedCredentialMeta _meta(String password) {
  final passwords = loginPasswords('WebsiteLogin', {'password': password});
  return DecryptedCredentialMeta(
    name: 'x',
    hasPassword: password.isNotEmpty,
    weakPassword: isWeak(passwords),
    passwordPrints: passwordPrints(passwords),
  );
}

void main() {
  test('vault health counts each problem and scores the clean share', () {
    final health = vaultHealth(
      [
        _item('a'),
        _item('b'),
        _item('c', expiry: DateTime.now().subtract(const Duration(days: 3))),
        _item('d'),
      ],
      {
        'a': _meta('abc'),
        'b': _meta('abc'),
        'c': _meta('Long-and-Unique-91!'),
        'd': _meta(''),
      },
      30,
    );

    expect(health.issues[HealthIssue.weak], ['a', 'b']);
    expect(health.issues[HealthIssue.reused], ['a', 'b']);
    expect(health.issues[HealthIssue.expired], ['c']);
    expect(health.issues[HealthIssue.missing], ['d']);
    expect(health.score, 0);
    expect(vaultHealth(const [], const {}, 30).score, isNull);
  });

  test('PINs are not rated as passwords', () {
    expect(
      loginPasswords('MobileBankingPin', {
        'loginPin': '1234',
        'transactionPin': '1',
      }),
      isEmpty,
    );
  });

  test('audit actions read as words', () {
    expect(readableAction('FolderShared'), 'Folder shared');
  });
}
