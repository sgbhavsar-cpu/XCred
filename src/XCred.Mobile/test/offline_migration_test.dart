import 'package:drift/native.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:xcred_mobile/core/db/app_database.dart';

void main() {
  test('a phone with the previous database keeps its rows and gains the offline copy', () async {
    final db = AppDatabase.forTesting(NativeDatabase.memory(setup: (raw) {
      raw.execute('CREATE TABLE server_config (id INTEGER NOT NULL DEFAULT 1, base_url TEXT NOT NULL, '
          "last_connected_at INTEGER NOT NULL DEFAULT (CAST(strftime('%s','now') AS INTEGER)), "
          'PRIMARY KEY (id))');
      raw.execute('CREATE TABLE cached_credentials (id TEXT NOT NULL, type TEXT NOT NULL, '
          'encrypted_data TEXT NOT NULL, data_iv TEXT NOT NULL, encrypted_credential_key TEXT NOT NULL, '
          'expiry_date INTEGER, folder_id TEXT, folder_name TEXT, credential_group_id TEXT, '
          'credential_group_name TEXT, owner_id TEXT NOT NULL, owner_username TEXT NOT NULL, '
          'is_shared INTEGER NOT NULL DEFAULT 0, can_edit INTEGER NOT NULL DEFAULT 1, '
          'can_manage INTEGER NOT NULL DEFAULT 1, created_at INTEGER NOT NULL, '
          "updated_at INTEGER NOT NULL, tags_json TEXT NOT NULL DEFAULT '[]', PRIMARY KEY (id))");
      raw.execute("INSERT INTO server_config (base_url) VALUES ('http://server')");
      raw.execute('INSERT INTO cached_credentials (id, type, encrypted_data, data_iv, '
          'encrypted_credential_key, owner_id, owner_username, created_at, updated_at) '
          "VALUES ('c1', 'WebsiteLogin', 'd', 'i', 'k', 'me', 'me', 0, 0)");
      raw.execute('PRAGMA user_version = 5');
    }));
    addTearDown(db.close);

    expect(await db.getServerBaseUrl(), 'http://server');
    final old = (await db.getCachedCredentials()).single;
    expect((old.id, old.attachments.length), ('c1', 0));
    await db.putCachedResponse('k', 'v');
    expect(await db.getCachedResponse('k'), 'v');
  });
}
