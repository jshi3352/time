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
  created_at INTEGER NOT NULL,
  meeting_active INTEGER NOT NULL DEFAULT 0,
  meeting_started_at INTEGER,
  meeting_started_by TEXT,
  meeting_start_seq INTEGER,
  meeting_auto_reply INTEGER NOT NULL DEFAULT 1,
  core_memo TEXT NOT NULL DEFAULT '',
  last_seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS room_todos (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  title TEXT NOT NULL,
  assignee TEXT NOT NULL DEFAULT '',
  due_date TEXT NOT NULL DEFAULT '',
  done INTEGER NOT NULL DEFAULT 0,
  source_msg_id TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_todos_room ON room_todos(room_id);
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
  reply_to_id TEXT,
  attachment_json TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER,
  seq INTEGER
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
  created_at INTEGER NOT NULL,
  webhook_url TEXT,
  webhook_secret_enc TEXT
);
CREATE INDEX IF NOT EXISTS idx_members_room ON members(room_id);
CREATE INDEX IF NOT EXISTS idx_assistants_room ON assistants(room_id);
CREATE INDEX IF NOT EXISTS idx_messages_room ON messages(room_id, created_at);
CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at);
CREATE INDEX IF NOT EXISTS idx_extbots_room ON external_bots(room_id);
CREATE INDEX IF NOT EXISTS idx_extbots_token ON external_bots(token_hash);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  message_id TEXT,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  disk_name TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'file',
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  google_sub TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL DEFAULT '',
  picture TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  last_login_at INTEGER,
  cookie_consent TEXT NOT NULL DEFAULT '',
  cookie_consent_at INTEGER
);
CREATE TABLE IF NOT EXISTS user_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS user_rooms (
  user_id TEXT NOT NULL,
  room_id TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  template TEXT NOT NULL DEFAULT 'free',
  emoji TEXT NOT NULL DEFAULT '💬',
  role TEXT NOT NULL DEFAULT 'member',
  key_enc TEXT NOT NULL DEFAULT '',
  invite TEXT NOT NULL DEFAULT '',
  last_visited_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, room_id)
);
CREATE INDEX IF NOT EXISTS idx_files_room ON files(room_id);
CREATE INDEX IF NOT EXISTS idx_files_message ON files(message_id);
CREATE INDEX IF NOT EXISTS idx_user_sessions_user ON user_sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_user_rooms_user ON user_rooms(user_id);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  member_id TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_ok_at INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_push_room_endpoint ON push_subscriptions(room_id, endpoint);
CREATE INDEX IF NOT EXISTS idx_push_room ON push_subscriptions(room_id);
CREATE INDEX IF NOT EXISTS idx_push_member ON push_subscriptions(member_id);
CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS shared_summaries (
  share_id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  room_title TEXT NOT NULL,
  message_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  created_by_role TEXT NOT NULL DEFAULT 'owner'
);
CREATE INDEX IF NOT EXISTS idx_shares_room ON shared_summaries(room_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_shares_room_msg ON shared_summaries(room_id, message_id);
/* 2027-01-02 — 구글 로그인 사용자별 개인 웹훅 (whk_ 토큰 · 기존 테이블/데이터는 그대로 보존) */
CREATE TABLE IF NOT EXISTS user_webhooks (
  user_id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL,
  token_enc TEXT NOT NULL,
  is_active INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  rotated_at INTEGER,
  last_used_at INTEGER,
  last_status INTEGER,
  last_result TEXT NOT NULL DEFAULT '',
  last_event_at INTEGER,
  last_room_id TEXT,
  last_message_id TEXT
);
CREATE INDEX IF NOT EXISTS idx_user_webhooks_token ON user_webhooks(token_hash);
/* messageId 기준 중복 처리 방지(Idempotency) — (user_id, message_id) 기본키 */
CREATE TABLE IF NOT EXISTS webhook_events (
  user_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  room_id TEXT NOT NULL DEFAULT '',
  sender TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'accepted',
  http_status INTEGER NOT NULL DEFAULT 200,
  received_at INTEGER NOT NULL,
  created_message_id TEXT,
  PRIMARY KEY (user_id, message_id)
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_user_time ON webhook_events(user_id, received_at);
/* 2027-01-02 — 📡 실시간 전달 로그 (방향 · 상태 · HTTP 코드 · 시각 · 짧은 대상 라벨만 · 본문/URL/토큰/시크릿 절대 저장 안 함) */
CREATE TABLE IF NOT EXISTS delivery_logs (
  id TEXT PRIMARY KEY,
  room_id TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'in',
  target_label TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ok',
  http_code TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_delivery_logs_room ON delivery_logs(room_id, created_at);
/* 2027-01-03 — 💬 사용자 피드백 게시판 (비밀글 · 관리자 답변 · 댓글) — 데모/샘플 데이터는 넣지 않는다 */
CREATE TABLE IF NOT EXISTS feedback_posts (
  id TEXT PRIMARY KEY,
  user_id TEXT,
  author_name TEXT NOT NULL,
  contact_email TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'question',
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  is_secret INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  admin_reply TEXT NOT NULL DEFAULT '',
  admin_replied_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ip_hash TEXT NOT NULL DEFAULT '',
  is_hidden INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_feedback_posts_created ON feedback_posts(created_at);
CREATE INDEX IF NOT EXISTS idx_feedback_posts_status ON feedback_posts(status);
CREATE TABLE IF NOT EXISTS feedback_comments (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES feedback_posts(id) ON DELETE CASCADE,
  user_id TEXT,
  author_name TEXT NOT NULL,
  body TEXT NOT NULL,
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  ip_hash TEXT NOT NULL DEFAULT '',
  is_hidden INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_feedback_comments_post ON feedback_comments(post_id, created_at);
`;

/** 구버전 DB 파일에 빠진 컬럼을 안전하게 추가한다 (데이터 손실 0) */
function ensureColumn(db, table, column, definition) {
  let cols = [];
  try { cols = db.all('PRAGMA table_info(' + table + ')').map((c) => c.name); } catch (e) { cols = []; }
  if (!cols.length) return false;
  if (cols.includes(column)) return false;
  db.run('ALTER TABLE ' + table + ' ADD COLUMN ' + column + ' ' + definition);
  return true;
}

class BiseoDB {
  constructor(SQL, filePath) {
    this.filePath = filePath;
    this.db = fs.existsSync(filePath) ? new SQL.Database(fs.readFileSync(filePath)) : new SQL.Database();
    this.db.run('PRAGMA foreign_keys = OFF');
    this.db.exec(SCHEMA);
    // 2·3순위 업그레이드: 구DB(1단계)에 없는 컬럼 자동 추가 — 기존 행·데이터 그대로 보존
    ensureColumn(this, 'messages', 'reply_to_id', 'TEXT');
    ensureColumn(this, 'messages', 'attachment_json', 'TEXT');
    // v3 업그레이드: 자동 회의 모드(rooms) · 아웃바운드 웹훅(external_bots) — 구DB에도 데이터 손실 없이 추가
    ensureColumn(this, 'rooms', 'meeting_active', 'INTEGER NOT NULL DEFAULT 0');
    ensureColumn(this, 'rooms', 'meeting_started_at', 'INTEGER');
    ensureColumn(this, 'rooms', 'meeting_started_by', 'TEXT');
    ensureColumn(this, 'rooms', 'meeting_start_seq', 'INTEGER');
    ensureColumn(this, 'rooms', 'meeting_auto_reply', 'INTEGER NOT NULL DEFAULT 1');
    // v5 P1 업그레이드: 방 핵심 메모(rooms.core_memo) — 구DB에도 데이터 손실 없이 추가
    ensureColumn(this, 'rooms', 'core_memo', "TEXT NOT NULL DEFAULT ''");
    ensureColumn(this, 'external_bots', 'webhook_url', 'TEXT');
    ensureColumn(this, 'external_bots', 'webhook_secret_enc', 'TEXT');
    // 2027-01-01 A+B 업그레이드: 외부 비서 최근 확인 시각 · 메시지 seq(방별 단조 증가) · rooms.last_seq
    ensureColumn(this, 'external_bots', 'last_seen_at', 'INTEGER');
    ensureColumn(this, 'messages', 'seq', 'INTEGER');
    ensureColumn(this, 'rooms', 'last_seq', 'INTEGER NOT NULL DEFAULT 0');
    // 2027-01-03 — 로그인 계정에 쿠키 동의 저장(폰·PC 어디서 열어도 한 번만 누르면 다시 안 뜸) · 구DB 안전 마이그레이션
    ensureColumn(this, 'users', 'cookie_consent', "TEXT NOT NULL DEFAULT ''");
    ensureColumn(this, 'users', 'cookie_consent_at', 'INTEGER');
    this.migrateMessageSeq();
    this.db.run('CREATE INDEX IF NOT EXISTS idx_messages_room_seq ON messages(room_id, seq)');
    this.save();
  }

  /**
   * 기존 메시지에 방별 seq 를 채워 넣는다 (created_at ASC, id ASC 순) — 데이터 손실 0.
   * 이미 seq 가 있는 행은 그대로 두고, 방마다 마지막 seq 다음 번호부터 이어 붙인다.
   */
  migrateMessageSeq() {
    let rows = [];
    try { rows = this.all('SELECT id, room_id, seq FROM messages ORDER BY room_id ASC, created_at ASC, id ASC'); } catch (e) { return; }
    if (!rows.length) return;
    const maxByRoom = new Map();
    for (const r of rows) {
      if (r.seq !== null && r.seq !== undefined) {
        const n = Number(r.seq) || 0;
        if (n > (maxByRoom.get(r.room_id) || 0)) maxByRoom.set(r.room_id, n);
      }
    }
    for (const r of rows) {
      if (r.seq !== null && r.seq !== undefined) continue;
      const next = (maxByRoom.get(r.room_id) || 0) + 1;
      maxByRoom.set(r.room_id, next);
      this.db.run('UPDATE messages SET seq = ? WHERE id = ?', [next, r.id]);
    }
    for (const [roomId, mx] of maxByRoom) {
      this.db.run('UPDATE rooms SET last_seq = CASE WHEN last_seq < ? THEN ? ELSE last_seq END WHERE id = ?', [mx, mx, roomId]);
    }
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

  /** 파라미터 없는 쓰기 (여러 행 UPDATE 등) */
  exec(sql) {
    this.db.run(sql);
    this.save();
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
