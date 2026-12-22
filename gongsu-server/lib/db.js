'use strict';

const fs = require('fs');
const path = require('path');
const initSqlJs = require('sql.js');

let SQL = null;
let db = null;
let DB_FILE = '';
let dirty = false;
let persistTimer = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  toss_user_key TEXT UNIQUE,
  toss_anon_key TEXT UNIQUE,
  google_sub TEXT UNIQUE,
  dev_id TEXT UNIQUE,
  email TEXT,
  name TEXT NOT NULL DEFAULT '',
  phone TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  created_at INTEGER NOT NULL,
  last_login_at INTEGER
);
CREATE INDEX IF NOT EXISTS users_email_idx ON users(email);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  provider TEXT,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY,
  code_verifier TEXT,
  redirect_uri TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  invite_code TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE TABLE IF NOT EXISTS team_members (
  team_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'member',
  display_name TEXT NOT NULL DEFAULT '',
  joined_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  PRIMARY KEY(team_id, user_id)
);
CREATE TABLE IF NOT EXISTS attendance (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  work_date TEXT NOT NULL,
  site_id TEXT,
  site_name TEXT NOT NULL DEFAULT '',
  gongsu REAL NOT NULL DEFAULT 0,
  rate INTEGER NOT NULL DEFAULT 0,
  expense INTEGER NOT NULL DEFAULT 0,
  memo TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  reject_reason TEXT,
  reviewed_by TEXT,
  reviewed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  UNIQUE(team_id, user_id, work_date)
);
CREATE INDEX IF NOT EXISTS attendance_team_date_idx ON attendance(team_id, work_date);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  name TEXT NOT NULL,
  client_name TEXT NOT NULL DEFAULT '',
  contract_amount INTEGER NOT NULL DEFAULT 0,
  started_on TEXT,
  ended_on TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  created_by TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS projects_team_idx ON projects(team_id, created_at);
CREATE TABLE IF NOT EXISTS project_payments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  amount INTEGER NOT NULL,
  paid_on TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS project_payments_project_idx ON project_payments(project_id);
CREATE TABLE IF NOT EXISTS project_expenses (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT '기타',
  amount INTEGER NOT NULL,
  spent_on TEXT NOT NULL,
  memo TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS project_expenses_project_idx ON project_expenses(project_id);
CREATE TABLE IF NOT EXISTS documents (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  doc_type TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  file_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  sha256 TEXT,
  memo TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS documents_user_idx ON documents(user_id);
CREATE TABLE IF NOT EXISTS doc_shares (
  document_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  approved_at INTEGER NOT NULL,
  revoked_at INTEGER,
  PRIMARY KEY(document_id, team_id)
);
CREATE INDEX IF NOT EXISTS doc_shares_team_idx ON doc_shares(team_id, status);
CREATE TABLE IF NOT EXISTS doc_view_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  document_id TEXT NOT NULL,
  team_id TEXT,
  viewer_id TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT 'view',
  ts INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS doc_view_logs_doc_idx ON doc_view_logs(document_id, ts);
CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  project_id TEXT,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '',
  map_url TEXT NOT NULL DEFAULT '',
  meet_at TEXT NOT NULL DEFAULT '',
  author_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS announcements_team_idx ON announcements(team_id, created_at);
CREATE TABLE IF NOT EXISTS announcement_files (
  id TEXT PRIMARY KEY,
  announcement_id TEXT NOT NULL,
  team_id TEXT NOT NULL,
  uploader_id TEXT NOT NULL,
  file_name TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'file',
  fileview_compatible INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS announcement_files_ann_idx ON announcement_files(announcement_id);
CREATE TABLE IF NOT EXISTS chat_messages (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  project_id TEXT,
  user_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS chat_messages_room_idx ON chat_messages(team_id, project_id, created_at);
CREATE TABLE IF NOT EXISTS chat_reads (
  user_id TEXT NOT NULL,
  room_key TEXT NOT NULL,
  last_read_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, room_key)
);
CREATE TABLE IF NOT EXISTS direct_messages (
  id TEXT PRIMARY KEY,
  team_id TEXT,
  sender_id TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  read_at INTEGER
);
CREATE INDEX IF NOT EXISTS direct_messages_pair_idx ON direct_messages(sender_id, recipient_id, created_at);
`;

function markDirty() {
  dirty = true;
  if (!persistTimer) {
    persistTimer = setTimeout(() => {
      persistTimer = null;
      persistNow();
    }, 120);
    if (persistTimer.unref) persistTimer.unref();
  }
}

function persistNow() {
  if (!db) return;
  try {
    const buf = Buffer.from(db.export());
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, buf);
    try {
      fs.renameSync(tmp, DB_FILE);
    } catch (e) {
      fs.writeFileSync(DB_FILE, buf);
      try { fs.unlinkSync(tmp); } catch (err) {}
    }
    dirty = false;
  } catch (e) {
    console.error('[db] 저장 실패:', e.message);
  }
}

function q(sql, params) {
  const st = db.prepare(sql);
  try {
    if (params && params.length) st.bind(params);
    const rows = [];
    while (st.step()) rows.push(st.getAsObject());
    return rows;
  } finally {
    st.free();
  }
}

function q1(sql, params) {
  const r = q(sql, params);
  return r[0] || null;
}

function run(sql, params) {
  db.run(sql, params || []);
  markDirty();
  return db.getRowsModified();
}

function lastId() {
  const r = q1('SELECT last_insert_rowid() AS id');
  return r ? Number(r.id) : 0;
}

function tx(fn) {
  db.run('BEGIN');
  try {
    const out = fn();
    db.run('COMMIT');
    markDirty();
    return out;
  } catch (e) {
    try { db.run('ROLLBACK'); } catch (err) {}
    throw e;
  }
}

function ensureColumn(table, col, ddl) {
  try {
    const cols = q('PRAGMA table_info(' + table + ')').map((r) => r.name);
    if (cols.indexOf(col) === -1) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + col + ' ' + ddl);
  } catch (e) {
    console.warn('[db] 컬럼 추가 실패 ' + table + '.' + col + ':', e.message);
  }
}

const COUNTABLE = ['users', 'teams', 'team_members', 'attendance', 'projects', 'documents', 'announcements', 'chat_messages', 'direct_messages'];

function count(table) {
  if (COUNTABLE.indexOf(table) === -1) return 0;
  const r = q1('SELECT COUNT(*) AS c FROM ' + table);
  return r ? Number(r.c) : 0;
}

async function init(dataDir, rootDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  DB_FILE = path.join(dataDir, 'gongsu.sqlite');
  const root = rootDir || path.join(__dirname, '..');
  SQL = await initSqlJs({ locateFile: (f) => path.join(root, 'node_modules', 'sql.js', 'dist', f) });
  if (fs.existsSync(DB_FILE)) {
    db = new SQL.Database(new Uint8Array(fs.readFileSync(DB_FILE)));
  } else {
    db = new SQL.Database();
  }
  db.exec(SCHEMA);
  // 기존 DB(gongsu.sqlite)에는 toss_anon_key 컬럼이 없으므로 추가하고 유니크 인덱스를 만든다.
  ensureColumn('users', 'toss_anon_key', 'TEXT');
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_toss_anon_key_idx ON users(toss_anon_key)'); } catch (e) {}
  persistNow();
}

function close() {
  try {
    if (persistTimer) { clearTimeout(persistTimer); persistTimer = null; }
    if (db && dirty) persistNow();
  } catch (e) {}
  try { if (db) db.close(); } catch (e) {}
  db = null;
}

function getDbFile() { return DB_FILE; }
function isDirty() { return dirty; }

module.exports = {
  init, close, q, q1, run, lastId, tx, ensureColumn, count, persistNow, getDbFile, isDirty
};
