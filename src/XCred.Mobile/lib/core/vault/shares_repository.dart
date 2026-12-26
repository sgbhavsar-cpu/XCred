import '../api/api_client.dart';
import '../models/share_models.dart';

/// MOB-SHARE-01/02 — SharesController.cs's four endpoints. Only the credential owner
/// can create or revoke a share (server-enforced); recipients only ever read
/// [getSharedWithMe].
class SharesRepository {
  SharesRepository(this._api);
  final ApiClient _api;

  Future<List<SharedCredentialSummary>> getSharedWithMe() async {
    final data = await _api.get<List<dynamic>>(
        '/api/shares/shared-with-me', (json) => json as List<dynamic>);
    return data.map((e) => SharedCredentialSummary.fromJson(e as Map<String, dynamic>)).toList();
  }

  Future<List<SharedCredentialSummary>> getSharedByMe() async {
    final data = await _api.get<List<dynamic>>(
        '/api/shares/shared-by-me', (json) => json as List<dynamic>);
    return data.map((e) => SharedCredentialSummary.fromJson(e as Map<String, dynamic>)).toList();
  }

  /// [encryptedData]/[dataIv] are the owned credential's ciphertext, sent unchanged —
  /// only [encryptedCredentialKey] differs per recipient (re-wrapped under their public
  /// key). See crypto_service.dart's `encryptKeyWithPublicKey`.
  Future<void> create({
    required String credentialId,
    required String sharedWithUserId,
    required String encryptedData,
    required String dataIv,
    required String encryptedCredentialKey,
    DateTime? expiresAt,
    bool untilChanged = false,
  }) {
    return _api.post<Map<String, dynamic>>(
      '/api/shares/credential/$credentialId',
      (json) => json as Map<String, dynamic>,
      data: {
        'sharedWithUserId': sharedWithUserId,
        'encryptedData': encryptedData,
        'dataIv': dataIv,
        'encryptedCredentialKey': encryptedCredentialKey,
        'expiresAt': expiresAt?.toIso8601String(),
        'untilChanged': untilChanged,
      },
    );
  }

  /// Edits an existing share's end date (null = no end date) and revoke-if-changed flag.
  /// Owner/Admin only (server-enforced, `PATCH /api/shares/{id}`).
  Future<void> update(String shareId, {DateTime? expiresAt, required bool untilChanged}) {
    return _api.patch<Map<String, dynamic>>(
      '/api/shares/$shareId',
      (json) => json as Map<String, dynamic>,
      data: {'expiresAt': expiresAt?.toIso8601String(), 'untilChanged': untilChanged},
    );
  }

  /// Folders and credential groups shared as a whole: ours, and those of teams we may see.
  Future<List<ShareRule>> getRules() async {
    final data =
        await _api.get<List<dynamic>>('/api/share-rules', (json) => json as List<dynamic>);
    return data.map((e) => ShareRule.fromJson(e as Map<String, dynamic>)).toList();
  }

  /// Folders and groups shared with us, directly or through a team.
  Future<List<ShareRule>> getReceivedRules() async {
    final data = await _api.get<List<dynamic>>(
        '/api/share-rules/received', (json) => json as List<dynamic>);
    return data.map((e) => ShareRule.fromJson(e as Map<String, dynamic>)).toList();
  }

  /// One of [folderId]/[credentialGroupId] and one of [userId]/[teamId]. Sharing again with the
  /// same user or team changes the end date.
  Future<void> createRule({
    String? folderId,
    String? credentialGroupId,
    String? userId,
    String? teamId,
    DateTime? expiresAt,
  }) =>
      _api.post<Map<String, dynamic>>(
        '/api/share-rules',
        (json) => json as Map<String, dynamic>,
        data: {
          'folderId': folderId,
          'credentialGroupId': credentialGroupId,
          'userId': userId,
          'teamId': teamId,
          'expiresAt': expiresAt?.toIso8601String(),
        },
      );

  /// Returns how many credentials the user can still open in another way.
  Future<int> removeRule(String ruleId) async {
    final data = await _api.delete<Map<String, dynamic>>(
        '/api/share-rules/$ruleId', (json) => json as Map<String, dynamic>);
    return data['stillShared'] as int? ?? 0;
  }

  /// What our app still has to share, see auto_share_providers.dart.
  Future<List<PendingShare>> getPending() async {
    final data = await _api.get<List<dynamic>>(
        '/api/shares/automatic/pending', (json) => json as List<dynamic>);
    return data.map((e) => PendingShare.fromJson(e as Map<String, dynamic>)).toList();
  }

  Future<void> completeAutomatic(List<Map<String, dynamic>> items) =>
      _api.post<int>('/api/shares/automatic', identityFromData<int>, data: {'items': items});

  /// Only the credential owner (or a global Admin) can revoke — SharesController.cs's
  /// `Revoke` returns 403 otherwise. A soft delete server-side (`IsRevoked` flag), not
  /// removed, so it still shows up (dimmed) in "Shared By Me".
  Future<void> revoke(String shareId) {
    return _api.delete<String>('/api/shares/$shareId', identityFromData<String>);
  }
}
