// Mirrors XCred.Core.DTOs.Credentials.CredentialDto / CredentialGroupDto — see
// CredentialsController.cs / CredentialGroupsController.cs for the server-side shape.
class TagRef {
  final String id;
  final String name;
  final String color;
  const TagRef({required this.id, required this.name, required this.color});

  factory TagRef.fromJson(Map<String, dynamic> json) => TagRef(
        id: json['id'] as String,
        name: json['name'] as String,
        color: json['color'] as String,
      );

  Map<String, dynamic> toJson() => {'id': id, 'name': name, 'color': color};
}

/// Metadata only.
/// The file contents are downloaded separately, by OfflineSyncNotifier.
class AttachmentMeta {
  final String id;
  final String encryptedFileName;
  final String? fileNameIv;
  final String encryptedMimeType;
  final String? mimeTypeIv;
  final int fileSizeBytes;
  final DateTime uploadedAt;

  const AttachmentMeta({
    required this.id,
    required this.encryptedFileName,
    this.fileNameIv,
    required this.encryptedMimeType,
    this.mimeTypeIv,
    required this.fileSizeBytes,
    required this.uploadedAt,
  });

  factory AttachmentMeta.fromJson(Map<String, dynamic> json) => AttachmentMeta(
        id: json['id'] as String,
        encryptedFileName: json['encryptedFileName'] as String,
        fileNameIv: json['fileNameIv'] as String?,
        encryptedMimeType: json['encryptedMimeType'] as String,
        mimeTypeIv: json['mimeTypeIv'] as String?,
        fileSizeBytes: json['fileSizeBytes'] as int,
        uploadedAt: DateTime.parse(json['uploadedAt'] as String),
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'encryptedFileName': encryptedFileName,
        'fileNameIv': fileNameIv,
        'encryptedMimeType': encryptedMimeType,
        'mimeTypeIv': mimeTypeIv,
        'fileSizeBytes': fileSizeBytes,
        'uploadedAt': uploadedAt.toIso8601String(),
      };
}

class CredentialListItem {
  final String id;
  final String type;
  final String encryptedData;
  final String dataIv;
  final String encryptedCredentialKey;
  final DateTime? expiryDate;
  final String? folderId;
  final String? folderName;
  final String? credentialGroupId;
  final String? credentialGroupName;
  final String ownerId;
  final String ownerUsername;
  final bool isShared;

  /// Own credential, or shared with us and our role is Maintainer/Admin.
  final bool canEdit;

  /// Own credential, or shared with us and our role is Admin: may delete and share it.
  final bool canManage;
  final DateTime createdAt;
  final DateTime updatedAt;
  final List<TagRef> tags;
  final List<AttachmentMeta> attachments;

  const CredentialListItem({
    required this.id,
    required this.type,
    required this.encryptedData,
    required this.dataIv,
    required this.encryptedCredentialKey,
    this.expiryDate,
    this.folderId,
    this.folderName,
    this.credentialGroupId,
    this.credentialGroupName,
    required this.ownerId,
    required this.ownerUsername,
    required this.isShared,
    this.canEdit = true,
    this.canManage = true,
    required this.createdAt,
    required this.updatedAt,
    required this.tags,
    this.attachments = const [],
  });

  bool get isExpired => expiryDate != null && expiryDate!.isBefore(DateTime.now());

  factory CredentialListItem.fromJson(Map<String, dynamic> json) => CredentialListItem(
        id: json['id'] as String,
        type: json['type'] as String,
        encryptedData: json['encryptedData'] as String,
        dataIv: json['dataIv'] as String,
        encryptedCredentialKey: json['encryptedCredentialKey'] as String,
        expiryDate:
            json['expiryDate'] == null ? null : DateTime.parse(json['expiryDate'] as String),
        folderId: json['folderId'] as String?,
        folderName: json['folderName'] as String?,
        credentialGroupId: json['credentialGroupId'] as String?,
        credentialGroupName: json['credentialGroupName'] as String?,
        ownerId: json['ownerId'] as String,
        ownerUsername: json['ownerUsername'] as String? ?? '',
        isShared: json['isShared'] as bool? ?? false,
        canEdit: json['canEdit'] as bool? ?? true,
        canManage: json['canManage'] as bool? ?? true,
        createdAt: DateTime.parse(json['createdAt'] as String),
        updatedAt: DateTime.parse(json['updatedAt'] as String),
        tags: ((json['tags'] as List<dynamic>?) ?? [])
            .map((t) => TagRef.fromJson(t as Map<String, dynamic>))
            .toList(),
        attachments: ((json['attachments'] as List<dynamic>?) ?? [])
            .map((a) => AttachmentMeta.fromJson(a as Map<String, dynamic>))
            .toList(),
      );

  Map<String, dynamic> toJson() => {
        'id': id,
        'type': type,
        'encryptedData': encryptedData,
        'dataIv': dataIv,
        'encryptedCredentialKey': encryptedCredentialKey,
        'expiryDate': expiryDate?.toIso8601String(),
        'folderId': folderId,
        'folderName': folderName,
        'credentialGroupId': credentialGroupId,
        'credentialGroupName': credentialGroupName,
        'ownerId': ownerId,
        'ownerUsername': ownerUsername,
        'isShared': isShared,
        'canEdit': canEdit,
        'canManage': canManage,
        'createdAt': createdAt.toIso8601String(),
        'updatedAt': updatedAt.toIso8601String(),
        'tags': tags.map((t) => t.toJson()).toList(),
      };
}

/// Display-only summary produced by decrypting a [CredentialListItem]'s payload once —
/// mirrors the web app's `DecryptedCredentialMeta` (useDecryptedCredentials.ts).
class DecryptedCredentialMeta {
  final String name;
  final String? subtitle;
  // True when the type has no password-type field at all (not applicable) or a password-type
  // field is actually filled in; false only when the type has one and it's empty — the
  // "missing password" signal the Credentials/Folders/Tags toolbar filter looks for.
  final bool hasPassword;
  // Lowercased searchable text (never includes secrets) and lowercased name — see
  // core/vault/credential_search.dart. Built once at decrypt time so each keystroke is
  // just a substring pass over cached strings.
  final String searchText;
  final String searchName;
  // For the dashboard's vault health: whether a login password is weak, and a digest of each one so
  // reuse can be spotted without keeping the passwords themselves.
  final bool weakPassword;
  final Set<String> passwordPrints;
  const DecryptedCredentialMeta({
    required this.name,
    this.subtitle,
    this.hasPassword = true,
    this.searchText = '',
    this.searchName = '',
    this.weakPassword = false,
    this.passwordPrints = const {},
  });
}

class CredentialGroupSummary {
  final String id;
  final String name;
  final String icon;
  final String? teamGroupId;
  final int credentialCount;

  /// Whether we may rename/delete this common group: we created it, or we're an admin.
  final bool canManage;

  /// Only its creator can see it.
  final bool isPrivate;

  /// We created it, so we may switch it between public and private.
  final bool isOwner;

  const CredentialGroupSummary({
    required this.id,
    required this.name,
    required this.icon,
    this.teamGroupId,
    required this.credentialCount,
    this.canManage = true,
    this.isPrivate = false,
    this.isOwner = false,
  });

  factory CredentialGroupSummary.fromJson(Map<String, dynamic> json) => CredentialGroupSummary(
        id: json['id'] as String,
        name: json['name'] as String,
        icon: json['icon'] as String,
        teamGroupId: json['groupId'] as String?,
        credentialCount: json['credentialCount'] as int? ?? 0,
        canManage: json['canManage'] as bool? ?? true,
        isPrivate: json['isPrivate'] as bool? ?? false,
        isOwner: json['isOwner'] as bool? ?? false,
      );
}
