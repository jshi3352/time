'use strict';

/**
 * sql.js(WASM SQLite) 래퍼 — 네이티브 빌드 없이 파일 하나(data/biseotalk.sqlite)에 저장.
 */
const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  template TEXT NOT NULL,
  owner_name TEXT NOT NULL,
  owner_member_id TEXT NOT NULL,
  owner_key_hash TEXT NOT NULL,
  invite_code TEXT NOT NULL,
  invite_version INTEGER NOT NULL DEFAULT 1,
  expires_days INTEGER NOT NULL DEFAULT 30,
  team_lead_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  name TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  role TEXT NOT NULL,
  joined_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS assistants (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  name TEXT NOT NULL,
  provider TEXT NOT NULL,
  role_desc TEXT NOT NULL DEFAULT '',
  api_key_enc TEXT,
  key_hint TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  author_type TEXT NOT NULL,
  author_id TEXT,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  meta TEXT NOT NULL DEFAULT '{}',
  created_at INTEGER NOT NULL,
  expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS external_bots (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  name TEXT NOT NULL,
  preset TEXT NOT NULL DEFAULT 'custom',
  role TEXT NOT NULL DEFAULT '',
  permission TEXT NOT NULL DEFAULT 'read_write',
  token_hash TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  last_seen_at INTEGER,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_members_room ON members(room_id);
CREATE INDEX IF NOT EXISTS idx_assistants_room ON assistants(room_id);
CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at);
CREATE INDEX IF NOT EXISTS idx_extbots_room ON external_bots(room_id);
CREATE INDEX IF NOT EXISTS idx_extbots_token ON external_bots(token_hash);
`;

class BiseoDB {
  constructor(SQL, filePath) {
    this.filePath = filePath;
    this.db = fs.existsSync(filePath) ? new SQL.Database(fs.readFileSync(filePath)) : new SQL.Database();
    this.db.run('PRAGMA foreign_keys = OFF');
    this.db.exec(SCHEMA);
    this.save();
  }

  /** 쓰기 실행 */
  run(sql, params) {
    const stmt = this.db.prepare(sql);
    try {
      stmt.bind(params || []);
      stmt.step();
    } finally {
      stmt.free();
    }
    this.save();
  }

  /** 여러 행 조회 */
  all(sql, params) {
    const stmt = this.db.prepare(sql);
    const rows = [];
    try {
      stmt.bind(params || []);
      while (stmt.step()) rows.push(stmt.getAsObject());
    } finally {
      stmt.free();
    }
    return rows;
  }

  /** 한 행 조회 (없으면 null) */
  get(sql, params) {
    const rows = this.all(sql, params);
    return rows.length ? rows[0] : null;
  }

  /** 파일에 원자적으로 저장 (tmp → rename) */
  save() {
    if (!this.filePath) return;
    const data = Buffer.from(this.db.export());
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, this.filePath);
  }

  close() {
    try { this.save(); } catch (e) { /* ignore */ }
    try { this.db.close(); } catch (e) { /* ignore */ }
  }
}

async function openDB(filePath) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const wasmDir = path.dirname(require.resolve('sql.js'));
  const SQL = await initSqlJs({ locateFile: (f) => path.join(wasmDir, f) });
  return new BiseoDB(SQL, filePath);
}

module.exports = { openDB, BiseoDB };
