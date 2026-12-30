import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/auth_session.dart';
import '../providers/core_providers.dart';

/// The refresh token the server has refused, if any. The session it belongs to can still read
/// the offline copy, but has to sign in again before it can talk to the server.
class SessionExpiredNotifier extends Notifier<String?> {
  @override
  String? build() => null;

  void expired(String refreshToken) => state = refreshToken;
}

final sessionExpiredProvider =
    NotifierProvider<SessionExpiredNotifier, String?>(SessionExpiredNotifier.new);

/// Adds the access token and renews it before (or, failing that, after) it runs out. Refresh
/// tokens are single-use, so there is only ever one renewal in flight and its result is saved.
///
/// When renewal fails, the request fails like a lost connection. That is deliberate: reads fall
/// back to the offline copy and credential edits are queued, instead of the data disappearing.
class AuthInterceptor extends Interceptor {
  AuthInterceptor(this._ref, this._dio);
  final Ref _ref;
  final Dio _dio;

  Future<bool>? _renewing;
  DateTime? _renewedAt;

  static const _anonymous = {'/api/auth/login', '/api/auth/register', '/api/auth/refresh'};

  AuthSession? get _session => _ref.mounted ? _ref.read(authSessionProvider) : null;

  bool _isDead(AuthSession s) => _ref.read(sessionExpiredProvider) == s.refreshToken;

  DioException _cannotAuthenticate(RequestOptions options) => DioException.connectionError(
        requestOptions: options,
        reason: 'Your sign-in could not be renewed.',
      );

  @override
  Future<void> onRequest(RequestOptions options, RequestInterceptorHandler handler) async {
    var session = _session;
    if (session == null || _anonymous.contains(options.path)) return handler.next(options);

    // The second condition stops a phone with a fast clock renewing on every request.
    final due = session.expiresAt
        .isBefore(DateTime.now().toUtc().add(const Duration(seconds: 30)));
    final justRenewed = _renewedAt != null &&
        DateTime.now().difference(_renewedAt!) < const Duration(minutes: 1);
    if (_isDead(session) || (due && !justRenewed && session.refreshToken.isNotEmpty)) {
      if (!await _renew(session)) return handler.reject(_cannotAuthenticate(options), true);
      session = _session;
    }
    if (session != null) options.headers['Authorization'] = 'Bearer ${session.accessToken}';
    handler.next(options);
  }

  @override
  Future<void> onError(DioException err, ErrorInterceptorHandler handler) async {
    final options = err.requestOptions;
    final session = _session;
    if (err.response?.statusCode != 401 ||
        session == null ||
        session.refreshToken.isEmpty ||
        _anonymous.contains(options.path) ||
        options.extra['retried'] == true) {
      return handler.next(err);
    }
    // Another request may have renewed the token while this one was on its way.
    final stale = options.headers['Authorization'] == 'Bearer ${session.accessToken}';
    if (stale && !await _renew(session)) return handler.next(_cannotAuthenticate(options));
    options.extra['retried'] = true;
    try {
      handler.resolve(await _dio.fetch<dynamic>(options));
    } on DioException catch (e) {
      handler.next(e);
    }
  }

  Future<bool> _renew(AuthSession session) {
    if (_isDead(session)) return Future.value(false);
    return _renewing ??= _doRenew(session).whenComplete(() => _renewing = null);
  }

  Future<bool> _doRenew(AuthSession old) async {
    final plain = Dio(_dio.options.copyWith(headers: {}))
      ..httpClientAdapter = _dio.httpClientAdapter;
    final Map<String, dynamic> data;
    try {
      final response = await plain.post<Map<String, dynamic>>(
        '/api/auth/refresh',
        data: {'refreshToken': old.refreshToken},
      );
      data = response.data!['data'] as Map<String, dynamic>;
    } on DioException catch (e) {
      final body = e.response?.data;
      final error = body is Map ? body['error'] : null;
      final code = error is Map ? error['code'] : null;
      if (!_ref.mounted) return false;
      if (code == 'INVALID_TOKEN') {
        _ref.read(sessionExpiredProvider.notifier).expired(old.refreshToken);
      } else if (code == 'ACCOUNT_INACTIVE') {
        await _wipe();
      }
      return false; // anything else: try again on the next request
    }
    if (!_ref.mounted) return false;
    _renewedAt = DateTime.now();

    final user = data['user'] as Map<String, dynamic>;
    final current = _session;
    final renewed = AuthSession(
      userId: old.userId,
      username: old.username,
      email: old.email,
      role: user['role'] as String,
      accessToken: data['accessToken'] as String,
      refreshToken: data['refreshToken'] as String,
      expiresAt: DateTime.parse(data['expiresAt'] as String),
      publicKeySpkiB64: old.publicKeySpkiB64,
      masterKey: current?.masterKey,
      privateKey: old.privateKey,
    );
    // Saved for Quick Unlock only if that still holds the token just used up (not after Log Out).
    final persistence = _ref.read(sessionPersistenceProvider);
    final saved = await persistence.load();
    if (saved?.refreshToken == old.refreshToken) await persistence.save(renewed);
    // Never bring back a session that was locked while we were waiting.
    if (_ref.mounted && _session?.refreshToken == old.refreshToken) {
      _ref.read(authSessionProvider.notifier).setSession(renewed);
    }
    return true;
  }

  /// The account was switched off: nothing of it stays on this device.
  Future<void> _wipe() async {
    await _ref.read(sessionPersistenceProvider).clear();
    await _ref.read(secureVaultStorageProvider).clear();
    await _ref.read(databaseProvider).clearServerBoundData();
    if (!_ref.mounted) return;
    _ref.invalidate(resumableSessionProvider);
    _ref.read(authSessionProvider.notifier).clear();
  }
}

/// Keeps the response to every read and serves it when the server can't be reached.
class OfflineCacheInterceptor extends Interceptor {
  OfflineCacheInterceptor(this._ref);
  final Ref _ref;

  /// The credential list and single credentials have their own cache (with the offline banner,
  /// and queued edits applied to it); the edit queue also needs to know it is reading the
  /// server. Backups are exports, and pending shares must never be acted on from an old copy.
  static final _never = RegExp(
      r'^/api/(credentials(/[^/]+)?$|backup|system-backup|auth/(login|register|refresh)|shares/automatic)');

  static String keyFor(String userId, RequestOptions options) => '$userId ${options.uri}';

  @override
  void onRequest(RequestOptions options, RequestInterceptorHandler handler) {
    final session = _ref.mounted ? _ref.read(authSessionProvider) : null;
    if (session != null && options.method == 'GET' && !_never.hasMatch(options.path)) {
      options.extra['cacheKey'] = keyFor(session.userId, options);
    }
    handler.next(options);
  }

  @override
  Future<void> onResponse(Response response, ResponseInterceptorHandler handler) async {
    final key = response.requestOptions.extra['cacheKey'] as String?;
    final body = response.data;
    if (key != null && body is Map && body['success'] == true && _stillSignedIn) {
      try {
        await _ref.read(databaseProvider).putCachedResponse(key, jsonEncode(body));
      } catch (_) {
        // A full disk must not break the online path.
      }
    }
    handler.next(response);
  }

  bool get _stillSignedIn => _ref.mounted && _ref.read(authSessionProvider) != null;

  @override
  Future<void> onError(DioException err, ErrorInterceptorHandler handler) async {
    final options = err.requestOptions;
    // A request rejected before onRequest ran (expired sign-in) has no key yet.
    final session = _ref.mounted ? _ref.read(authSessionProvider) : null;
    if (session == null || options.method != 'GET' || _never.hasMatch(options.path)) {
      return handler.next(err);
    }
    final key = keyFor(session.userId, options);
    final status = err.response?.statusCode;
    final db = _ref.read(databaseProvider);
    if (status == 403 || status == 404) {
      await db.deleteCachedResponse(key); // deleted, or no longer ours to see
    } else if (err.type != DioExceptionType.cancel &&
        (status == null || status == 502 || status == 503 || status == 504)) {
      final body = await db.getCachedResponse(key);
      if (body != null) {
        return handler.resolve(Response<dynamic>(
          requestOptions: options,
          statusCode: 200,
          data: jsonDecode(body),
          extra: {'fromCache': true},
        ));
      }
    }
    handler.next(err);
  }
}
