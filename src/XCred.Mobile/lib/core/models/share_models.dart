// Mirrors XCred.Core.DTOs.Sharing.SharedCredentialDto / UsersController's
// UserSummaryDto — see SharesController.cs / UsersController.cs for the server shape.

import '../auth/roles.dart';

/// The recipient picker's entry — `publicKey` is the SPKI-encoded RSA public key used
/// to re-wrap a credential's AES key for sharing (CryptoService.encryptKeyWithPublicKey).
class UserSummary {
  final String id;
  final String username;
  final String email;
  final String publicKey;
  final String? role;
  const UserSummary({
    required this.id,
    required this.username,
    required this.email,
    required this.publicKey,
    this.role,
  });

  /// Email plus what a share would let this person do, for the recipient pickers.
  String get pickerHint => role == null
      ? email
      : '$email · ${roleInfo(role).label}, ${roleInfo(role).onShared}';

  factory UserSummary.fromJson(Map<String, dynamic> json) => UserSummary(
        id: json['id'] as String,
        username: json['username'] as String,
        email: json['email'] as String,
        publicKey: json['publicKey'] as String,
        role: json['role'] as String?,
      );
}

class SharedCredentialSummary {
  final String id;
  final String credentialId;
  final String encryptedData;
  final String dataIv;
  final String encryptedCredentialKey;
  final String credentialType;
  final String sharedByUsername;
  final String? sharedWithUserId;
  final String? sharedWithUsername;
  final String? sharedWithGroupId;
  final String? sharedWithGroupName;
  final DateTime? expiresAt;
  final bool untilChanged;
  final DateTime createdAt;
  final bool isRevoked;

  /// Comes from a shared folder, group or team (named in [via]), so it can't be changed alone.
  final bool isAutomatic;
  final String? via;

  const SharedCredentialSummary({
    required this.id,
    required this.credentialId,
    required this.encryptedData,
    required this.dataIv,
    required this.encryptedCredentialKey,
    required this.credentialType,
    required this.sharedByUsername,
    this.sharedWithUserId,
    this.sharedWithUsername,
    this.sharedWithGroupId,
    this.sharedWithGroupName,
    this.expiresAt,
    required this.untilChanged,
    required this.createdAt,
    required this.isRevoked,
    this.isAutomatic = false,
    this.via,
  });

  bool get isExpired => expiresAt != null && expiresAt!.isBefore(DateTime.now());

  factory SharedCredentialSummary.fromJson(Map<String, dynamic> json) => SharedCredentialSummary(
        id: json['id'] as String,
        credentialId: json['credentialId'] as String,
        encryptedData: json['encryptedData'] as String,
        dataIv: json['dataIv'] as String,
        encryptedCredentialKey: json['encryptedCredentialKey'] as String,
        credentialType: json['credentialType'] as String,
        sharedByUsername: json['sharedByUsername'] as String,
        sharedWithUserId: json['sharedWithUserId'] as String?,
        sharedWithUsername: json['sharedWithUsername'] as String?,
        sharedWithGroupId: json['sharedWithGroupId'] as String?,
        sharedWithGroupName: json['sharedWithGroupName'] as String?,
        expiresAt:
            json['expiresAt'] == null ? null : DateTime.parse(json['expiresAt'] as String),
        untilChanged: json['untilChanged'] as bool? ?? false,
        createdAt: DateTime.parse(json['createdAt'] as String),
        isRevoked: json['isRevoked'] as bool? ?? false,
        isAutomatic: json['isAutomatic'] as bool? ?? false,
        via: json['via'] as String?,
      );
}

/// A folder or credential group shared as a whole, with one user or one team
/// (ShareRulesController.cs).
class ShareRule {
  final String id;
  final String? folderId;
  final String? credentialGroupId;

  /// The folder's or group's name.
  final String name;
  final String? username;
  final String? teamId;
  final String? teamName;
  final String? sharedByUsername;
  final DateTime? createdAt;
  final DateTime? expiresAt;
  final bool canManage;

  const ShareRule({
    required this.id,
    this.folderId,
    this.credentialGroupId,
    required this.name,
    this.username,
    this.teamId,
    this.teamName,
    this.sharedByUsername,
    this.createdAt,
    this.expiresAt,
    this.canManage = true,
  });

  String get scopeId => folderId ?? credentialGroupId ?? '';
  String get recipient => teamId != null ? 'team $teamName' : username ?? '?';
  bool get isExpired => expiresAt != null && expiresAt!.isBefore(DateTime.now());

  factory ShareRule.fromJson(Map<String, dynamic> json) => ShareRule(
        id: json['id'] as String,
        folderId: json['folderId'] as String?,
        credentialGroupId: json['credentialGroupId'] as String?,
        name: json['name'] as String? ?? '',
        username: json['username'] as String?,
        teamId: json['teamId'] as String?,
        teamName: json['teamName'] as String?,
        sharedByUsername: json['sharedByUsername'] as String?,
        createdAt: json['createdAt'] == null ? null : DateTime.parse(json['createdAt'] as String),
        expiresAt: json['expiresAt'] == null ? null : DateTime.parse(json['expiresAt'] as String),
        canManage: json['canManage'] as bool? ?? false,
      );
}

/// One of our credentials whose key still has to be wrapped for [recipients].
class PendingShare {
  final String credentialId;
  final String dataIv;
  final String encryptedCredentialKey;
  final List<({String userId, String username, String publicKey, String via})> recipients;

  const PendingShare({
    required this.credentialId,
    required this.dataIv,
    required this.encryptedCredentialKey,
    required this.recipients,
  });

  factory PendingShare.fromJson(Map<String, dynamic> json) => PendingShare(
        credentialId: json['credentialId'] as String,
        dataIv: json['dataIv'] as String,
        encryptedCredentialKey: json['encryptedCredentialKey'] as String,
        recipients: [
          for (final r in (json['recipients'] as List<dynamic>).cast<Map<String, dynamic>>())
            (
              userId: r['userId'] as String,
              username: r['username'] as String,
              publicKey: r['publicKey'] as String,
              via: r['via'] as String,
            ),
        ],
      );
}

/// A [SharedCredentialSummary] paired with its decrypted display name — mirrors
/// [DecryptedCredentialMeta] (credential_models.dart), computed once per fetch since
/// decryption needs the session's private key (providers/share_providers.dart).
class SharedItem {
  final SharedCredentialSummary share;
  final String name;
  const SharedItem({required this.share, required this.name});
}
