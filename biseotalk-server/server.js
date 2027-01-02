'use strict';

/**
 * 비서톡 (BiseoTalk) 서버 — 가입 없이 이름만으로 시작하는 AI 비서 단톡방
 *  · 포트: process.env.PORT || 3007
 *  · 스택: Express + ws(WebSocket) + sql.js(SQLite WASM) + 순수 HTML/CSS/JS
 *  · 동네톡(dtalk-server)과는 완전히 독립된 프로젝트
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');

const { openDB } = require('./lib/db');
const cryptoSvc = require('./lib/crypto');
const { checkSensitive } = require('./lib/safety');
const { publicTemplates, publicTemplate, getTemplate } = require('./lib/templates');
const ai = require('./lib/ai');
const externalSvc = require('./lib/external');
const netguard = require('./lib/netguard');
const webpush = require('./lib/webpush');
const webhookSvc = require('./lib/webhook');
const personalWebhook = require('./lib/personal-webhook');
const meetingSvc = require('./lib/meeting');
const sharecard = require('./lib/sharecard');
const adsSvc = require('./lib/ads');

const VERSION = '3.0.0';
const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const ALLOWED_EXPIRES = [0, 1, 7, 30, 90]; // 0 = ♾ 계속 보관(자동 삭제 안 함)
const MAX_MESSAGES_FOR_AI = 20;
const MAX_ORCHESTRATION_STEPS = 4; // 팀장 포함 최대 4단계 (1라운드)
const RATE_CHECK_MS = 60 * 60 * 1000; // 1시간 주기 만료 정리
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
/* 2027-01-01 A+B — 외부 봇 SSE 스트림 하트비트 · 재전송 상한 */
const EXT_STREAM_HEARTBEAT_MS = 25000;
const EXT_STREAM_REPLAY_MAX = 100;
/* 2027-01-02 — 구글 로그인 사용자별 개인 웹훅(개인 전용 연결 주소) 기본값 · WebSocket 연결 유지 핑 */
const PERSONAL_WEBHOOK_RATE_LIMIT = 60; // 사용자 계정당 1분 요청 제한
const PERSONAL_WEBHOOK_RATE_WINDOW_MS = 60 * 1000;
const WS_PING_INTERVAL_MS = 30000;
/* v5 P1 — 방 핵심 메모 · 할 일 보드 제한 */
const MAX_CORE_MEMO = 2000;
const MAX_TODO_TITLE = 120;
const MAX_TODO_ASSIGNEE = 20;
const MAX_TODO_DUE = 20;
const MAX_TODOS_PER_ROOM = 200;
/* 🛡️ 전용 관리자 — 전역 상단 공지 배너 문구 최대 길이 */
const MAX_BANNER_TEXT = 200;
/* 첨부 허용: 이미지 5종 + 문서 8종 (화이트리스트에 없는 확장자는 모두 거부) */
const FILE_TYPES = {
  png: { mime: 'image/png', kind: 'image' },
  jpg: { mime: 'image/jpeg', kind: 'image' },
  jpeg: { mime: 'image/jpeg', kind: 'image' },
  webp: { mime: 'image/webp', kind: 'image' },
  gif: { mime: 'image/gif', kind: 'image' },
  pdf: { mime: 'application/pdf', kind: 'file' },
  txt: { mime: 'text/plain; charset=utf-8', kind: 'file' },
  md: { mime: 'text/markdown; charset=utf-8', kind: 'file' },
  csv: { mime: 'text/csv; charset=utf-8', kind: 'file' },
  json: { mime: 'application/json; charset=utf-8', kind: 'file' },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', kind: 'file' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'file' },
  hwp: { mime: 'application/x-hwp', kind: 'file' },
};
const BLOCKED_FILE_EXTS = ['exe', 'bat', 'sh', 'js', 'mjs', 'cjs', 'html', 'htm', 'svg', 'com', 'cmd', 'msi', 'ps1', 'vbs', 'scr', 'jar', 'php', 'jsp', 'asp', 'dll', 'pif', 'reg'];
/* CSP — 2027-01-02: Google AdSense 공식 도메인만 최소 허용(인라인 스크립트는 계속 금지) */
const CSP = "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com https://pagead2.googlesyndication.com https://fundingchoicesmessages.google.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self'; connect-src 'self' ws: wss: https://cloudflareinsights.com https://pagead2.googlesyndication.com https://ep1.adtrafficquality.google https://ep2.adtrafficquality.google; frame-src 'self' https://googleads.g.doubleclick.net https://tpc.googlesyndication.com https://www.google.com; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

/* ── .env 로더 (의존성 없이 KEY=VALUE) ─────────────────────────────── */
function loadDotEnv(file) {
  try {
    if (!fs.existsSync(file)) return;
    const text = fs.readFileSync(file, 'utf8');
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
      if (!m) continue;
      if (process.env[m[1]] !== undefined) continue;
      let v = m[2].trim();
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
      process.env[m[1]] = v;
    }
  } catch (e) { /* .env 없음/읽기 실패는 무시 */ }
}
loadDotEnv(path.join(__dirname, '.env'));

function cleanText(s, max) {
  if (typeof s !== 'string') return '';
  // 제어문자 제거 후 앞뒤 공백 정리
  const t = s.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  return max ? t.slice(0, max) : t;
}

function jsonSafeParse(text, fallback) {
  try { return JSON.parse(text); } catch (e) { return fallback; }
}

/** 보관 기간 정규화 — 0 = ♾ 계속 보관(자동 삭제 안 함) · 1 · 7 · 30 · 90 만 허용, 그 외 null */
function parseExpiresDays(raw) {
  if (raw === undefined || raw === null || raw === '' || typeof raw === 'boolean') return null;
  const d = Number(raw);
  return ALLOWED_EXPIRES.includes(d) ? d : null;
}

/**
 * 서버 생성 (테스트에서는 옵션으로 fetchImpl·dataDir·now 등을 주입)
 */
async function createBiseoServer(options) {
  const opts = options || {};
  const dataDir = opts.dataDir || process.env.BISEO_DATA_DIR || path.join(__dirname, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const uploadsDir = path.join(dataDir, 'uploads');
  fs.mkdirSync(uploadsDir, { recursive: true });
  const db = await openDB(path.join(dataDir, 'biseotalk.sqlite'));
  const masterKey = cryptoSvc.loadMasterKey(dataDir, opts.masterKey !== undefined ? opts.masterKey : process.env.BISEO_MASTER_KEY);
  const fetchImpl = opts.fetchImpl || globalThis.fetch;
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const aiTimeout = opts.aiTimeoutMs || Number(process.env.BISEO_AI_TIMEOUT_MS || 30000);
  const modelEnv = opts.env || process.env;
  const silent = !!opts.silent;
  const publicDir = opts.publicDir || path.join(__dirname, 'public');
  const webhookTimeoutMs = Math.max(50, Number(opts.webhookTimeoutMs) || 4000);
  const pushTimeoutMs = Math.max(50, Number(opts.pushTimeoutMs) || 10000);
  const extStreamHeartbeatMs = Math.max(20, Number(opts.extStreamHeartbeatMs) || EXT_STREAM_HEARTBEAT_MS);
  const dnsLookup = typeof opts.dnsLookup === 'function' ? opts.dnsLookup : undefined;
  /* 2027-01-02 — 개인 웹훅 속도 제한(계정별 · 메모리 슬라이딩 윈도우) · WebSocket 핑 주기 */
  const personalWhRateLimit = Math.max(1, Math.floor(Number(opts.webhookRateLimit) || PERSONAL_WEBHOOK_RATE_LIMIT));
  const personalWhWindowMs = Math.max(1000, Math.floor(Number(opts.webhookRateWindowMs) || PERSONAL_WEBHOOK_RATE_WINDOW_MS));
  const wsPingIntervalMs = Math.max(20, Number(opts.wsPingIntervalMs) || WS_PING_INTERVAL_MS);
  /* v3 — 진짜 웹 푸시 VAPID 키 (env 우선 · 없으면 data/vapid.json 자동 생성 0600) */
  const vapid = webpush.loadVapidKeys(dataDir, modelEnv);
  /* 회의록을 정리하는 중인 방 (회의 종료 직후 ~ 회의록 게시 전) */
  const summarizingRooms = new Set();

  /* ── 선택 연동 슬롯 (환경변수가 있을 때만 켜진다 · 없으면 가짜 동작 없음) ── */
  const googleClientId = String(modelEnv.GOOGLE_CLIENT_ID || '').trim();
  const googleClientSecret = String(modelEnv.GOOGLE_CLIENT_SECRET || '').trim();
  const googleEnabled = !!(googleClientId && googleClientSecret);
  const defaultAiApiKey = String(modelEnv.DEFAULT_AI_API_KEY || '').trim();
  const defaultAiEnabled = !!defaultAiApiKey;
  const defaultAiProviderRaw = String(modelEnv.DEFAULT_AI_PROVIDER || 'gemini').trim().toLowerCase();
  const defaultAiProvider = ai.PROVIDERS[defaultAiProviderRaw] ? defaultAiProviderRaw : 'gemini';
  const defaultAiDailyLimit = Math.max(1, Math.min(500, Math.floor(Number(modelEnv.DEFAULT_AI_DAILY_LIMIT) || 20)));

  /* ── 🛡️ 전용 관리자 잠금 (ADMIN_EMAIL 의 Google 로그인 계정만 · 코드에 이메일 하드코딩 없음) ── */
  const adminEmail = String(modelEnv.ADMIN_EMAIL || '').trim().toLowerCase();
  const adminEnabled = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(adminEmail);

  /* ── 직렬화 ─────────────────────────────────────────────────────── */
  function publicRoom(room, isOwner) {
    const tpl = getTemplate(room.template);
    const out = {
      id: room.id,
      title: room.title,
      template: room.template,
      templateInfo: publicTemplate(tpl),
      expiresDays: room.expires_days,
      createdAt: room.created_at,
      ownerName: room.owner_name,
      teamLeadId: room.team_lead_id || null,
      meetingActive: !!room.meeting_active,
      meetingStartedAt: room.meeting_started_at || null,
      meetingStartedBy: room.meeting_started_by || null,
      meetingAutoReply: room.meeting_auto_reply === undefined || room.meeting_auto_reply === null ? true : !!room.meeting_auto_reply,
      coreMemo: room.core_memo || '',
    };
    if (isOwner) out.inviteCode = room.invite_code;
    return out;
  }

  function serializeAssistant(a, room) {
    const isDefault = a.provider === 'default';
    const connected = isDefault ? defaultAiEnabled : (a.provider !== 'manual' && !!a.api_key_enc);
    return {
      id: a.id,
      name: a.name,
      provider: a.provider,
      providerLabel: isDefault ? '맛보기 AI' : ai.providerLabel(a.provider),
      roleDesc: a.role_desc || '',
      connected,
      keyHint: (connected && !isDefault) ? (a.key_hint || '••••') : '',
      isTeamLead: !!(room && room.team_lead_id === a.id),
      createdAt: a.created_at,
    };
  }

  function serializeMessage(row) {
    let attachment = null;
    if (row.attachment_json) {
      const a = jsonSafeParse(row.attachment_json, null);
      if (a && a.id) {
        attachment = { id: a.id, name: a.name, size: a.size, mime: a.mime, kind: a.kind, url: '/api/rooms/' + encodeURIComponent(row.room_id) + '/files/' + encodeURIComponent(a.id) };
      }
    }
    return {
      id: row.id,
      seq: row.seq === undefined || row.seq === null ? null : Number(row.seq),
      authorType: row.author_type,
      authorId: row.author_id || null,
      authorName: row.author_name,
      body: row.body,
      meta: jsonSafeParse(row.meta, {}),
      replyToId: row.reply_to_id || null,
      attachment,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
    };
  }

  /** 답장(인용) 원문 요약을 메시지 목록에 붙인다 */
  function attachReplyInfo(list) {
    const byId = new Map();
    for (const m of list) byId.set(m.id, m);
    for (const m of list) {
      if (!m.replyToId) { m.replyTo = null; continue; }
      const src = byId.get(m.replyToId);
      m.replyTo = src ? { id: src.id, authorName: src.authorName, body: String(src.body || '').slice(0, 140), attachmentName: src.attachment ? src.attachment.name : '' } : null;
    }
    return list;
  }
  function replyInfoFor(roomId, replyToId) {
    if (!replyToId) return null;
    const src = db.get('SELECT * FROM messages WHERE id = ? AND room_id = ?', [replyToId, roomId]);
    if (!src) return null;
    const s = serializeMessage(src);
    return { id: s.id, authorName: s.authorName, body: String(s.body || '').slice(0, 140), attachmentName: s.attachment ? s.attachment.name : '' };
  }

  /* ── v5 P1: 할 일 보드(room_todos) 도우미 ────────────────────────── */
  function serializeTodo(row) {
    return {
      id: row.id,
      roomId: row.room_id,
      title: row.title,
      assignee: row.assignee || '',
      dueDate: row.due_date || '',
      done: !!row.done,
      sourceMsgId: row.source_msg_id || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }
  function listTodos(roomId) {
    return db.all('SELECT * FROM room_todos WHERE room_id = ? ORDER BY rowid ASC', [roomId]).map(serializeTodo);
  }
  function broadcastTodos(roomId) {
    broadcast(roomId, { type: 'todos_updated', todos: listTodos(roomId) });
  }
  function isValidDueDate(s) {
    if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    const y = Number(s.slice(0, 4)); const m = Number(s.slice(5, 7)); const d = Number(s.slice(8, 10));
    if (!(y >= 2000 && y <= 2100) || !(m >= 1 && m <= 12) || !(d >= 1 && d <= 31)) return false;
    const dt = new Date(Date.UTC(y, m - 1, d));
    return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  }
  /** 회의록에서 뽑은 할 일 항목을 보드에 추가(제목 기준 중복 방지) — 추가된 개수 반환 */
  function addTodosFromItems(roomId, items, sourceMsgId) {
    const existing = new Set(db.all('SELECT title FROM room_todos WHERE room_id = ?', [roomId]).map((r) => String(r.title || '').trim().toLowerCase()));
    let added = 0;
    let skipped = 0;
    for (const it of items || []) {
      const title = cleanText(String((it && it.title) || ''), MAX_TODO_TITLE);
      if (!title) continue;
      const key = title.toLowerCase();
      if (existing.has(key)) { skipped++; continue; }
      const cnt = db.get('SELECT COUNT(*) AS n FROM room_todos WHERE room_id = ?', [roomId]);
      if (cnt && cnt.n >= MAX_TODOS_PER_ROOM) { skipped++; continue; }
      const assignee = cleanText(String((it && it.assignee) || ''), MAX_TODO_ASSIGNEE);
      const dueDate = isValidDueDate(it && it.dueDate) ? it.dueDate : '';
      const t = now();
      db.run('INSERT INTO room_todos (id, room_id, title, assignee, due_date, done, source_msg_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
        [cryptoSvc.randomId('td', 6), roomId, title, assignee, dueDate, 0, sourceMsgId || null, t, t]);
      existing.add(key);
      added++;
    }
    if (added > 0) broadcastTodos(roomId);
    return { added, skipped };
  }

  /* ── 첨부 파일 도우미 (data/uploads/ 에 랜덤 파일명으로 저장) ───────── */
  function safeUploadName(raw) {
    let n = String(raw || '');
    try { n = decodeURIComponent(n); } catch (e) { /* 원문 사용 */ }
    n = n.split(/[\\/]/).pop().replace(/[\u0000-\u001F\u007F]/g, '').trim().slice(0, 120);
    return n || 'file';
  }
  function extOf(name) {
    const i = String(name || '').lastIndexOf('.');
    return i >= 0 ? String(name).slice(i + 1).toLowerCase() : '';
  }
  function publicFile(f) {
    return { id: f.id, name: f.name, size: f.size, mime: f.mime, kind: f.kind, createdAt: f.created_at, url: '/api/rooms/' + encodeURIComponent(f.room_id) + '/files/' + encodeURIComponent(f.id) };
  }
  function deleteFileById(fid) {
    const f = db.get('SELECT * FROM files WHERE id = ?', [fid]);
    if (!f) return false;
    db.run('DELETE FROM files WHERE id = ?', [fid]);
    try { const p = path.join(uploadsDir, path.basename(f.disk_name)); if (fs.existsSync(p)) fs.unlinkSync(p); } catch (e) { /* 이미 없음 */ }
    return true;
  }
  function deleteFilesForRoom(roomId) {
    const rows = db.all('SELECT id FROM files WHERE room_id = ?', [roomId]);
    for (const f of rows) deleteFileById(f.id);
    return rows.length;
  }

  /** 방 완전 삭제 (방장 삭제 · 관리자 강제 삭제 공통) — 메시지·할 일·비서·구독·첨부·기기 동기화 목록까지 정리 + WS 4002 종료 */
  function deleteRoomCompletely(roomId) {
    const filesRemoved = deleteFilesForRoom(roomId);
    db.run('DELETE FROM messages WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM room_todos WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM external_bots WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM push_subscriptions WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM assistants WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM members WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM user_rooms WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM shared_summaries WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM delivery_logs WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM rooms WHERE id = ?', [roomId]);
    busyRooms.delete(roomId);
    broadcast(roomId, { type: 'room_deleted' });
    closeRoomExternalStreams(roomId);
    const set = clients.get(roomId);
    if (set) {
      for (const ws of [...set]) {
        try { ws.close(4002, 'room_deleted'); } catch (e) { /* ignore */ }
      }
    }
    return { filesRemoved };
  }

  /* ── 🛡️ 전역 상단 공지 배너 설정 (app_settings 테이블 · 기본 OFF) ─────── */
  function readBannerSettings() {
    let stored = null;
    try {
      const row = db.get("SELECT value FROM app_settings WHERE key = 'global_banner'");
      if (row && row.value) stored = jsonSafeParse(row.value, null);
    } catch (e) { stored = null; }
    const enabled = !!(stored && stored.enabled === true);
    const text = stored && typeof stored.text === 'string' ? stored.text.slice(0, MAX_BANNER_TEXT) : '';
    return { enabled, text };
  }
  function writeBannerSettings(next) {
    const clean = { enabled: !!(next && next.enabled === true), text: cleanText(String((next && next.text) || ''), MAX_BANNER_TEXT) };
    db.run("INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('global_banner', ?, ?)", [JSON.stringify(clean), now()]);
    return clean;
  }

  /* ── 💰 구글 애드센스 설정 (app_settings 'adsense' · 기본 전부 OFF) ─────── */
  function readAdsSettings() {
    let stored = null;
    try {
      const row = db.get("SELECT value FROM app_settings WHERE key = 'adsense'");
      if (row && row.value) stored = jsonSafeParse(row.value, null);
    } catch (e) { stored = null; }
    return adsSvc.normalizeStored(stored);
  }
  function writeAdsSettings(next) {
    const clean = adsSvc.normalizeStored(next);
    db.run("INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES ('adsense', ?, ?)", [JSON.stringify(clean), now()]);
    return clean;
  }
  function adminAdsPayload(settings) {
    const s = settings || readAdsSettings();
    return { ok: true, ads: s, adsTxtPreview: adsSvc.buildAdsTxt(s), adsTxtUrl: 'https://biseotalk.com/ads.txt' };
  }

  /* ── 2단계: 외부 비서 도우미 ─────────────────────────────────────── */
  function publicBaseUrl(req) {
    const envUrl = opts.publicUrl || process.env.BISEO_PUBLIC_URL;
    if (envUrl) return String(envUrl).replace(/\/+$/, '');
    const host = String((req && (req.headers['x-forwarded-host'] || req.headers.host)) || 'localhost').split(',')[0].trim();
    const proto = String((req && (req.headers['x-forwarded-proto'] || req.protocol)) || 'http').split(',')[0].trim();
    return proto + '://' + host;
  }

  /** 외부 비서 공개 목록 (토큰 해시·평문·웹훅 비밀값 미포함 · 방장에게만 webhookUrl 포함) */
  function listExternalBots(roomId, includeOwnerFields) {
    return db.all('SELECT * FROM external_bots WHERE room_id = ? ORDER BY rowid ASC', [roomId]).map((row) => {
      const pub = externalSvc.publicBot(row);
      if (includeOwnerFields) pub.webhookUrl = row.webhook_url || '';
      return pub;
    });
  }

  function externalTokenFromRequest(req) {
    // Authorization: Bearer <토큰> · Bearer 없이 토큰만(b_…) · 중복 Bearer(Bearer Bearer b_…) 모두 정규화
    const h = req.headers.authorization || '';
    if (h) {
      const t = String(h).replace(/^(Bearer\s+)+/i, '').trim();
      if (t) return t;
    }
    // 맞춤 커넥터(뮤즈 등)가 x-api-key 헤더로 방 열쇠를 보내는 경우도 허용
    if (req.headers['x-api-key'] !== undefined) {
      const k = String(req.headers['x-api-key'] || '').replace(/^(Bearer\s+)+/i, '').trim();
      if (k) return k;
    }
    if (req.headers['x-biseo-token']) return String(req.headers['x-biseo-token']).trim();
    if (req.headers['x-biseo-bot-token']) return String(req.headers['x-biseo-bot-token']).trim();
    if (req.query && req.query.t) return String(req.query.t).trim();
    if (req.query && req.query.token) return String(req.query.token).trim();
    return '';
  }

  /** 외부 비서 열쇠 확인 — 해시(timingSafeEqual)·켜짐·방 일치, 호출 시 최근 확인 시각 갱신 */
  function resolveExternalBot(req) {
    const token = externalTokenFromRequest(req);
    if (!token) return { error: 'missing_token' };
    const row = db.get('SELECT * FROM external_bots WHERE token_hash = ?', [cryptoSvc.sha256(token)]);
    if (!row || !cryptoSvc.equalHash(token, row.token_hash)) return { error: 'invalid_token' };
    if (!row.enabled) return { error: 'disabled' };
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [row.room_id]);
    if (!room) return { error: 'invalid_token' };
    const prev = row.last_seen_at || 0;
    const t = now();
    db.run('UPDATE external_bots SET last_seen_at = ? WHERE id = ?', [t, row.id]);
    row.last_seen_at = t;
    if (t - prev >= 5000) broadcast(room.id, { type: 'ext_bot_seen', botId: row.id, lastSeenAt: t });
    return { bot: row, room, token };
  }

  function extUnauthorized(res, ext) {
    const disabled = ext && ext.error === 'disabled';
    return sendError(res, 401, disabled ? 'bot_disabled' : 'invalid_bot_token',
      disabled ? '이 외부 비서는 잠시 꺼져 있어요. 방장이 다시 켜면 쓸 수 있어요.' : '외부 비서 열쇠가 없거나 올바르지 않아요.');
  }

  function externalRoomInfo(room) {
    const tpl = getTemplate(room.template);
    return { id: room.id, title: room.title, template: room.template, templateName: tpl.name, emoji: tpl.emoji, expiresDays: room.expires_days, createdAt: room.created_at, coreMemo: room.core_memo || '' };
  }

  /** 외부 비서가 읽는 메시지 — 최근 최대 30건, after(seq 또는 메시지 id) 다음부터 · 모든 메시지에 seq 포함 */
  function getExternalMessages(roomId, after, limit) {
    const limRaw = Number(limit);
    const lim = Number.isFinite(limRaw) && limRaw >= 1 ? Math.min(30, Math.floor(limRaw)) : 30;
    const afterStr = after === undefined || after === null ? '' : String(after).trim();
    let rows;
    if (!afterStr) {
      rows = db.all('SELECT * FROM messages WHERE room_id = ? ORDER BY seq DESC LIMIT ?', [roomId, lim]);
      rows.reverse();
    } else {
      let afterSeq = 0;
      if (/^\d+$/.test(afterStr)) afterSeq = Number(afterStr);
      else {
        const ref = db.get('SELECT seq FROM messages WHERE room_id = ? AND id = ?', [roomId, afterStr]);
        if (ref && ref.seq !== null && ref.seq !== undefined) afterSeq = Number(ref.seq);
      }
      rows = db.all('SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?', [roomId, afterSeq, lim]);
    }
    const list = rows.map((r) => serializeMessage(r));
    // 같은 방 최근 메시지 기준으로 인용 원문 요약 첨부
    for (const m of list) {
      if (m.replyToId) m.replyTo = replyInfoFor(roomId, m.replyToId);
    }
    return list;
  }

  function postExternalMessage(bot, body) {
    const msg = insertMessage(bot.room_id, {
      authorType: 'ai', authorId: bot.id, authorName: bot.name, body,
      meta: { kind: 'external', external: true, provider: 'external', preset: bot.preset },
    });
    if (msg) broadcast(bot.room_id, { type: 'message', message: msg });
    return msg;
  }

  /* ── 2027-01-01 P2: 외부 봇 실시간 이벤트 스트림 (SSE) ───────────────
     GET /api/ext/stream — 같은 externalTokenFromRequest 인증(읽기 권한 이상)
     · ?after=<seq> 또는 Last-Event-ID 로 놓친 메시지 재전송(최근 최대 100건)
     · 연결 유지용 event: ping 하트비트 (기본 25초) · 새 메시지는 id: <seq> 로 실시간 팬아웃 */
  const extStreams = new Map(); // roomId -> Set<{ res, botId, botName, heartbeat }>

  function sseSend(res, chunk) {
    try { res.write(chunk); return true; } catch (e) { return false; }
  }
  function sseMessageChunk(msg) {
    const data = JSON.stringify(msg);
    const idLine = msg && msg.seq !== undefined && msg.seq !== null ? ('id: ' + msg.seq + '\n') : '';
    return idLine + 'event: message\ndata: ' + data + '\n\n';
  }
  function publishExternalStreamMessage(roomId, msg) {
    const set = extStreams.get(roomId);
    if (!set || !set.size || !msg) return 0;
    const chunk = sseMessageChunk(msg);
    let n = 0;
    for (const client of [...set]) {
      if (client.res.writableEnded) continue;
      if (sseSend(client.res, chunk)) n++;
    }
    return n;
  }
  function closeRoomExternalStreams(roomId) {
    const set = extStreams.get(roomId);
    if (!set) return;
    for (const client of [...set]) {
      try { clearInterval(client.heartbeat); } catch (e) { /* ignore */ }
      try { if (!client.res.writableEnded) client.res.end(); } catch (e) { /* ignore */ }
    }
    extStreams.delete(roomId);
  }

  /* ── 온라인(WebSocket) 상태 ─────────────────────────────────────── */
  const clients = new Map(); // roomId -> Set<ws>

  /** 방별 현재 접속 중인 멤버 id 목록 (다른 방 접속자는 제외) */
  function onlineIdsFor(roomId) {
    const set = clients.get(roomId);
    const ids = new Set();
    if (set) {
      for (const ws of set) {
        if (ws.meta && ws.meta.memberId) ids.add(ws.meta.memberId);
      }
    }
    return [...ids];
  }

  function broadcast(roomId, payload) {
    // 2027-01-01 P2 — 새 메시지는 WebSocket 구독자와 외부 봇 SSE 스트림 구독자 모두에게 팬아웃
    if (payload && payload.type === 'message' && payload.message) publishExternalStreamMessage(roomId, payload.message);
    const set = clients.get(roomId);
    if (!set || !set.size) return 0;
    const text = JSON.stringify(payload);
    let n = 0;
    for (const ws of set) {
      if (ws.readyState === 1) {
        try { ws.send(text); n++; } catch (e) { /* ignore */ }
      }
    }
    return n;
  }

  function broadcastPresence(roomId) {
    broadcast(roomId, { type: 'presence', onlineMemberIds: onlineIdsFor(roomId) });
  }

  /* ── 인증 ───────────────────────────────────────────────────────── */
  function resolveAuth(roomId, token) {
    if (!token) return null;
    const t = String(token).trim();
    if (!t) return null;
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return null;
    if (t.startsWith('o_') && cryptoSvc.equalHash(t, room.owner_key_hash)) {
      return { room, isOwner: true, memberId: room.owner_member_id, name: room.owner_name, role: 'owner' };
    }
    const tokenHash = cryptoSvc.sha256(t);
    const m = db.get('SELECT * FROM members WHERE room_id = ? AND token_hash = ?', [roomId, tokenHash]);
    if (m && cryptoSvc.equalHash(t, m.token_hash)) {
      const isOwner = m.role === 'owner' && m.id === room.owner_member_id;
      return { room, isOwner, memberId: m.id, name: m.name, role: m.role };
    }
    return null;
  }

  function tokenFromRequest(req) {
    const h = req.headers.authorization || '';
    if (/^Bearer\s+/i.test(h)) return h.replace(/^Bearer\s+/i, '').trim();
    if (req.headers['x-biseo-token']) return String(req.headers['x-biseo-token']);
    if (req.query && req.query.token) return String(req.query.token);
    return '';
  }

  function buildState(roomId, auth) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return null;
    const onlineSet = new Set(onlineIdsFor(roomId));
    const members = db.all('SELECT * FROM members WHERE room_id = ? ORDER BY rowid ASC', [roomId]).map((m) => ({
      id: m.id, name: m.name, role: m.role, joinedAt: m.joined_at, online: onlineSet.has(m.id),
    }));
    const assistants = db.all('SELECT * FROM assistants WHERE room_id = ? ORDER BY rowid ASC', [roomId]).map((a) => serializeAssistant(a, room));
    const messages = attachReplyInfo(db.all('SELECT * FROM messages WHERE room_id = ? ORDER BY rowid ASC', [roomId]).map(serializeMessage));
    const out = {
      ok: true,
      room: publicRoom(room, auth.isOwner),
      me: { id: auth.memberId, name: auth.name, role: auth.isOwner ? 'owner' : 'member' },
      members,
      assistants,
      externalBots: listExternalBots(roomId, auth.isOwner),
      messages,
      todos: listTodos(roomId),
      meeting: meetingSvc.meetingInfo(room, { summarizing: summarizingRooms.has(roomId) }),
      pushEnabled: !!vapid,
      serverNow: now(),
    };
    if (auth.isOwner) out.shares = listShares(roomId);
    return out;
  }

  /* ── 5: 읽기 전용 회의록 공유 카드 도우미 ─────────────────────────── */
  function listShares(roomId) {
    return db.all('SELECT * FROM shared_summaries WHERE room_id = ? ORDER BY created_at DESC', [roomId]).map((r) => ({
      shareId: r.share_id, messageId: r.message_id, roomTitle: r.room_title, createdAt: r.created_at, url: '/s/' + r.share_id,
    }));
  }
  function publicShareView(row) {
    const body = String(row.body || '');
    return {
      shareId: row.share_id,
      roomTitle: row.room_title,
      createdAt: row.created_at,
      body,
      highlights: sharecard.parseSummaryHighlights(body),
    };
  }
  function extractShareBody(share) {
    // 공유 응답에는 shareId · roomTitle · createdAt · url 만 (다른 방 비밀값·원문 메시지 없음)
    return { shareId: share.share_id, roomTitle: share.room_title, createdAt: share.created_at, url: '/s/' + share.share_id };
  }

  function roomStatePayload(roomId) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return null;
    const onlineSet = new Set(onlineIdsFor(roomId));
    const members = db.all('SELECT * FROM members WHERE room_id = ? ORDER BY rowid ASC', [roomId]).map((m) => ({
      id: m.id, name: m.name, role: m.role, joinedAt: m.joined_at, online: onlineSet.has(m.id),
    }));
    const assistants = db.all('SELECT * FROM assistants WHERE room_id = ? ORDER BY rowid ASC', [roomId]).map((a) => serializeAssistant(a, room));
    return { type: 'room_updated', room: publicRoom(room, false), members, assistants, externalBots: listExternalBots(roomId, false), todos: listTodos(roomId) };
  }

  function broadcastRoomUpdated(roomId) {
    const payload = roomStatePayload(roomId);
    if (payload) broadcast(roomId, payload);
  }

  /* ── 메시지 저장 ─────────────────────────────────────────────────── */
  function insertMessage(roomId, m) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return null;
    const id = m.id || cryptoSvc.randomId('msg', 8);
    const createdAt = typeof m.createdAt === 'number' ? m.createdAt : now();
    // ♾ 계속 보관(0) 방은 만료 시각을 NULL 로 두어 자동 삭제 대상에서 빠진다
    const expiresAt = room.expires_days > 0 ? createdAt + room.expires_days * DAY_MS : null;
    const attachment = m.attachment && m.attachment.id
      ? { id: m.attachment.id, name: m.attachment.name, size: m.attachment.size, mime: m.attachment.mime, kind: m.attachment.kind }
      : null;
    // 방별 단조 증가 seq — 만료 청소로 메시지가 지워져도 번호를 다시 쓰지 않는다 (rooms.last_seq)
    const seqRow = db.get('SELECT last_seq FROM rooms WHERE id = ?', [roomId]);
    const seq = ((seqRow && Number(seqRow.last_seq)) || 0) + 1;
    db.run('UPDATE rooms SET last_seq = ? WHERE id = ?', [seq, roomId]);
    db.run(
      'INSERT INTO messages (id, room_id, author_type, author_id, author_name, body, meta, reply_to_id, attachment_json, created_at, expires_at, seq) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, roomId, m.authorType, m.authorId || null, m.authorName, m.body, JSON.stringify(m.meta || {}), m.replyToId || null, attachment ? JSON.stringify(attachment) : null, createdAt, expiresAt, seq]
    );
    if (attachment) db.run('UPDATE files SET message_id = ? WHERE id = ?', [id, attachment.id]);
    const row = db.get('SELECT * FROM messages WHERE id = ?', [id]);
    const msg = serializeMessage(row);
    if (msg.replyToId) msg.replyTo = replyInfoFor(roomId, msg.replyToId);
    // v3 — 새 메시지(사람·AI·회의록)마다 방 구독자에게 웹 푸시 (발신자 제외 · 실패해도 채팅방 정상 동작)
    try { queuePushForMessage(roomId, msg); } catch (e) { /* push 실패는 채팅에 영향 없음 */ }
    return msg;
  }

  function postSystemMessage(roomId, body, meta) {
    const msg = insertMessage(roomId, { authorType: 'system', authorId: null, authorName: '안내', body, meta: Object.assign({ kind: 'system' }, meta || {}) });
    if (msg) broadcast(roomId, { type: 'message', message: msg });
    return msg;
  }

  function getRecentMessages(roomId, limit) {
    const rows = db.all('SELECT * FROM messages WHERE room_id = ? ORDER BY rowid DESC LIMIT ?', [roomId, limit || MAX_MESSAGES_FOR_AI]);
    return rows.reverse().map(serializeMessage);
  }

  /* ── 만료 정리 ──────────────────────────────────────────────────── */
  function purgeExpired(at) {
    const t = typeof at === 'number' ? at : now();
    // expires_at IS NULL = ♾ 계속 보관 — 만료 시각이 있는 메시지만 지운다 (계속 보관 방·메시지·첨부는 절대 삭제하지 않음)
    const rows = db.all('SELECT id, room_id, attachment_json FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ?', [t]);
    // 아직 메시지에 붙지 않은 채 오래 남은 업로드 파일(1시간 이상)도 함께 정리
    let orphanFilesRemoved = 0;
    const orphanCutoff = t - 60 * 60 * 1000;
    for (const f of db.all('SELECT id FROM files WHERE message_id IS NULL AND created_at <= ?', [orphanCutoff])) {
      if (deleteFileById(f.id)) orphanFilesRemoved++;
    }
    if (!rows.length) return { removed: 0, ids: [], rooms: [], filesRemoved: orphanFilesRemoved };
    db.run('DELETE FROM messages WHERE expires_at IS NOT NULL AND expires_at <= ?', [t]);
    let filesRemoved = orphanFilesRemoved;
    for (const r of rows) {
      const att = r.attachment_json ? jsonSafeParse(r.attachment_json, null) : null;
      if (att && att.id && deleteFileById(att.id)) filesRemoved++;
    }
    const byRoom = new Map();
    for (const r of rows) {
      if (!byRoom.has(r.room_id)) byRoom.set(r.room_id, []);
      byRoom.get(r.room_id).push(r.id);
    }
    for (const [roomId, ids] of byRoom) {
      broadcast(roomId, { type: 'messages_expired', ids, count: ids.length });
    }
    return { removed: rows.length, ids: rows.map((r) => r.id), rooms: [...byRoom.keys()], filesRemoved };
  }

  /* ── 📥 대화 내보내기 (.md / .txt) ──────────────────────────────── */
  function kstStamp(ms) {
    const d = new Date((typeof ms === 'number' ? ms : now()) + KST_OFFSET_MS);
    const p = (n) => String(n).padStart(2, '0');
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }
  function exportSize(n) {
    const v = Number(n) || 0;
    if (v < 1024) return v + 'B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + 'KB';
    return (v / (1024 * 1024)).toFixed(1) + 'MB';
  }
  /** AI 메시지의 구분 배지 (회의록 · 결론 · 의견 · 외부 비서 · 복붙 중계 · 공급자) */
  function exportAiTags(meta) {
    const mm = meta || {};
    const tags = [];
    if (mm.kind === 'meeting_summary') {
      tags.push(mm.mode === 'basic' ? '📋 기본 회의록' : '📋 회의록');
      if (mm.mode === 'ai' && mm.provider) tags.push(ai.providerLabel(mm.provider));
      if (mm.isLead) tags.push('👑 팀장 작성');
    } else if (mm.kind === 'conclusion') {
      tags.push('👑 팀장 정리');
      if (mm.provider) tags.push(ai.providerLabel(mm.provider));
    } else if (mm.kind === 'round') {
      tags.push('의견');
      if (mm.provider) tags.push(ai.providerLabel(mm.provider));
    } else if (mm.external) {
      tags.push('외부 비서');
    } else if (mm.relay) {
      tags.push('복붙 중계');
    } else if (mm.provider && mm.provider !== 'system' && mm.provider !== 'external' && mm.provider !== 'default') {
      tags.push(ai.providerLabel(mm.provider));
    } else if (mm.provider === 'default') {
      tags.push('맛보기 AI');
    }
    return tags;
  }
  function exportFileName(room, format, at) {
    const d = new Date(at + KST_OFFSET_MS);
    const p = (n) => String(n).padStart(2, '0');
    const stamp = '' + d.getUTCFullYear() + p(d.getUTCMonth() + 1) + p(d.getUTCDate()) + '-' + p(d.getUTCHours()) + p(d.getUTCMinutes());
    const safeTitle = String(room.title || '비서톡').replace(/[\\/:*?"<>|\u0000-\u001F\u007F]/g, '').trim().slice(0, 40) || '비서톡';
    return { ascii: 'biseotalk-' + room.id + '-' + stamp + '.' + format, korean: '비서톡_' + safeTitle + '_' + stamp + '.' + format };
  }
  /** 방 하나를 읽기 좋은 .md 또는 .txt 텍스트로 만든다 (인증은 라우트에서 확인) */
  function buildRoomExport(roomId, format) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return null;
    const tpl = getTemplate(room.template);
    const isMd = format === 'md';
    const members = db.all('SELECT * FROM members WHERE room_id = ? ORDER BY rowid ASC', [roomId]);
    const assistants = db.all('SELECT * FROM assistants WHERE room_id = ? ORDER BY rowid ASC', [roomId]).map((a) => serializeAssistant(a, room));
    const extBots = listExternalBots(roomId, false);
    const messages = attachReplyInfo(db.all('SELECT * FROM messages WHERE room_id = ? ORDER BY rowid ASC', [roomId]).map(serializeMessage));
    const todos = listTodos(roomId);
    const coreMemo = String(room.core_memo || '').trim();
    const todoDone = todos.filter((t) => t.done).length;
    const exportedAt = now();
    const retention = room.expires_days > 0 ? (room.expires_days + '일') : '♾ 계속 보관 (자동 삭제 안 함)';
    const memberNames = members.map((m) => m.name + (m.id === room.owner_member_id ? '(방장)' : ''));
    const aiNames = [];
    for (const a of assistants) {
      aiNames.push(a.name + ' (' + a.providerLabel + (a.roleDesc ? ' · ' + a.roleDesc : '') + (a.connected ? '' : ' · 설정 대기') + (a.isTeamLead ? ' · 👑 팀장' : '') + ')');
    }
    for (const b of extBots) aiNames.push(b.name + ' (외부 비서 · ' + b.presetLabel + (b.enabled ? '' : ' · 꺼짐') + ')');
    const lines = [];
    if (isMd) {
      lines.push('# 💬 ' + room.title, '');
      lines.push('- 방 템플릿: ' + tpl.emoji + ' ' + tpl.name);
      lines.push('- 보관 기간: ' + retention);
      lines.push('- 참여자: ' + (memberNames.length ? memberNames.join(', ') : room.owner_name + '(방장)'));
      lines.push('- AI 비서: ' + (aiNames.length ? aiNames.join(', ') : '없음'));
      lines.push('- 내보낸 시각: ' + kstStamp(exportedAt) + ' (한국 시간)');
      lines.push('- 대화: 총 ' + messages.length + '개');
      lines.push('', '---', '');
      lines.push('## 📌 방 핵심 메모', '');
      if (coreMemo) for (const ln of coreMemo.split(/\r?\n/)) lines.push(ln);
      else lines.push('_핵심 메모가 없어요._');
      lines.push('', '## ✅ 할 일 보드 (총 ' + todos.length + '개 · 완료 ' + todoDone + '개)', '');
      if (todos.length) {
        for (const td of todos) {
          lines.push('- [' + (td.done ? 'x' : ' ') + '] ' + td.title
            + (td.assignee ? ' · 담당: ' + td.assignee : ' · 담당: 없음')
            + (td.dueDate ? ' · 기한: ' + td.dueDate : ' · 기한: 없음')
            + (td.done ? ' · 완료' : ''));
        }
      } else lines.push('_할 일이 없어요._');
      lines.push('', '---', '');
    } else {
      lines.push('비서톡 대화 내보내기');
      lines.push('========================', '');
      lines.push('방 제목: ' + room.title);
      lines.push('방 템플릿: ' + tpl.emoji + ' ' + tpl.name);
      lines.push('보관 기간: ' + retention);
      lines.push('참여자: ' + (memberNames.length ? memberNames.join(', ') : room.owner_name + '(방장)'));
      lines.push('AI 비서: ' + (aiNames.length ? aiNames.join(', ') : '없음'));
      lines.push('내보낸 시각: ' + kstStamp(exportedAt) + ' (한국 시간)');
      lines.push('대화: 총 ' + messages.length + '개');
      lines.push('', '------------------------', '');
      lines.push('[방 핵심 메모]');
      if (coreMemo) for (const ln of coreMemo.split(/\r?\n/)) lines.push(ln);
      else lines.push('(핵심 메모 없음)');
      lines.push('', '[할 일 보드] 총 ' + todos.length + '개 · 완료 ' + todoDone + '개');
      if (todos.length) {
        for (const td of todos) {
          lines.push('- [' + (td.done ? 'x' : ' ') + '] ' + td.title
            + (td.assignee ? ' · 담당: ' + td.assignee : ' · 담당: 없음')
            + (td.dueDate ? ' · 기한: ' + td.dueDate : ' · 기한: 없음')
            + (td.done ? ' · 완료' : ''));
        }
      } else lines.push('(할 일 없음)');
      lines.push('', '------------------------', '');
    }
    if (!messages.length) {
      lines.push(isMd ? '_아직 대화가 없어요._' : '(아직 대화가 없어요)', '');
    }
    for (const m of messages) {
      const stamp = kstStamp(m.createdAt);
      const bodyText = String(m.body || '');
      if (m.authorType === 'system') {
        if (isMd) {
          lines.push('> ℹ️ **안내** · ' + stamp);
          for (const ln of bodyText.split(/\r?\n/)) lines.push('> ' + ln);
          lines.push('');
        } else {
          lines.push('[안내 · ' + stamp + '] ' + bodyText.replace(/\r?\n/g, ' '));
          lines.push('');
        }
        continue;
      }
      const isHuman = m.authorType === 'human';
      const tags = [];
      if (isHuman) {
        if (m.authorId && m.authorId === room.owner_member_id) tags.push('방장');
        else if (members.some((x) => x.id === m.authorId)) tags.push('멤버');
        else tags.push('참여자');
      } else {
        for (const tg of exportAiTags(m.meta)) tags.push(tg);
      }
      const tagStr = tags.length ? ' (' + tags.join(' · ') + ')' : '';
      const quoteLine = m.replyToId
        ? ('↩ 답장 → ' + (m.replyTo ? m.replyTo.authorName + ': "' + String(m.replyTo.body || '').replace(/\s+/g, ' ').replace(/"/g, "'") + '"' : '(원문을 찾을 수 없어요)'))
        : '';
      if (isMd) {
        lines.push('### ' + (isHuman ? '👤' : '🤖') + ' ' + m.authorName + tagStr + ' · ' + stamp);
        if (quoteLine) lines.push('> ' + quoteLine);
        lines.push('');
        if (bodyText) lines.push(bodyText);
        if (m.attachment) lines.push('', '📎 첨부: ' + m.attachment.name + ' (' + exportSize(m.attachment.size) + ')');
        lines.push('');
      } else {
        lines.push('[' + stamp + '] ' + m.authorName + tagStr);
        if (quoteLine) lines.push('  ' + quoteLine);
        if (bodyText) for (const ln of bodyText.split(/\r?\n/)) lines.push('  ' + ln);
        if (m.attachment) lines.push('  📎 첨부: ' + m.attachment.name + ' (' + exportSize(m.attachment.size) + ')');
        lines.push('');
      }
    }
    if (isMd) {
      lines.push('---', '', '_비서톡(BiseoTalk)에서 내보낸 대화 파일이에요._', '');
    } else {
      lines.push('------------------------');
      lines.push('비서톡(BiseoTalk)에서 내보낸 대화 파일이에요.');
      lines.push('');
    }
    return { text: lines.join('\n'), room, messageCount: messages.length, exportedAt };
  }

  /* ── AI 실행 ────────────────────────────────────────────────────── */
  const busyRooms = new Map(); // roomId -> orchestrationId/kind

  function roomExists(roomId) {
    return !!db.get('SELECT id FROM rooms WHERE id = ?', [roomId]);
  }

  function broadcastStatus(roomId, assistant, state) {
    broadcast(roomId, { type: 'ai_status', assistantId: assistant.id, name: assistant.name, state });
  }

  /**
   * v5 P1 — AI 답변 생성 + 실시간 스트리밍 + 저장 공통 처리
   *  · assistant_stream_start → assistant_stream_chunk(조각) → assistant_stream_end(저장된 message)
   *  · 스트림 실패 시 비스트리밍 callAI 로 1회 폴백(이미 조각이 나간 뒤에는 중복 호출 안 함)
   *  · 비스트리밍 JSON 응답은 streamAI 내부에서 한 덩어리로 처리
   */
  async function deliverAiText(opts) {
    const roomId = opts.roomId;
    const assistant = opts.assistant;
    const meta = opts.meta || {};
    const streamId = cryptoSvc.randomId('st', 6);
    let started = false;
    let firstDelta = false;
    let fullText = '';
    const emitStart = () => {
      if (started || !roomExists(roomId)) return;
      started = true;
      broadcast(roomId, { type: 'assistant_stream_start', streamId, assistantId: assistant.id, name: assistant.name, provider: opts.provider, meta });
    };
    const onDelta = (delta) => {
      const d = String(delta || '');
      if (!d || !roomExists(roomId)) return;
      if (!firstDelta) { firstDelta = true; emitStart(); }
      broadcast(roomId, { type: 'assistant_stream_chunk', streamId, assistantId: assistant.id, name: assistant.name, delta: d });
    };
    let errorSafe = '';
    try {
      if (opts.stream !== false) {
        try {
          fullText = await ai.streamAI({
            provider: opts.provider, apiKey: opts.apiKey, system: opts.system, messages: opts.messages,
            fetchImpl, env: modelEnv, timeoutMs: aiTimeout, onDelta,
          });
        } catch (e) {
          const code = (e && e.code) || '';
          const noFallback = firstDelta || code === 'http_401' || code === 'http_403' || code === 'http_429' || code === 'timeout' || code === 'network' || code === 'no_key' || code === 'bad_provider' || code === 'no_fetch';
          if (noFallback) throw e;
          // 스트림 미지원·일시적 스트림 오류 → 기존 비스트리밍 호출로 안전하게 폴백
          fullText = await ai.callAI({
            provider: opts.provider, apiKey: opts.apiKey, system: opts.system, messages: opts.messages,
            fetchImpl, env: modelEnv, timeoutMs: aiTimeout,
          });
        }
      } else {
        fullText = await ai.callAI({
          provider: opts.provider, apiKey: opts.apiKey, system: opts.system, messages: opts.messages,
          fetchImpl, env: modelEnv, timeoutMs: aiTimeout,
        });
      }
    } catch (e) {
      errorSafe = cryptoSvc.scrubSecret(e && e.message ? e.message : '알 수 없는 오류', opts.apiKey).slice(0, 220);
      if (started && roomExists(roomId)) broadcast(roomId, { type: 'assistant_stream_end', streamId, assistantId: assistant.id, name: assistant.name, ok: false, error: errorSafe });
      return { ok: false, error: errorSafe };
    }
    if (!roomExists(roomId)) return { ok: false, error: 'room_gone' };
    const msg = insertMessage(roomId, { authorType: 'ai', authorId: assistant.id, authorName: assistant.name, body: fullText, meta });
    if (started) broadcast(roomId, { type: 'assistant_stream_end', streamId, assistantId: assistant.id, name: assistant.name, ok: true, message: msg });
    if (msg) broadcast(roomId, { type: 'message', message: msg });
    return { ok: true, message: msg };
  }

  async function replyOnce(roomId, assistant, extraUserText, metaExtra) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return null;
    const tpl = getTemplate(room.template);
    const isDefault = assistant.provider === 'default';
    let provider = assistant.provider;
    let apiKey = '';
    if (isDefault) {
      if (!defaultAiEnabled) {
        postSystemMessage(roomId, '🎁 맛보기 AI는 아직 설정 대기 중이에요. [🤖 AI 초대 → 내 API 키]로 직접 연결해 주세요.', { kind: 'hint' });
        return null;
      }
      provider = defaultAiProvider;
      apiKey = defaultAiApiKey;
      // 맛보기 AI 하루 사용 한도 (한국 시간 기준 하루)
      const dayStart = Math.floor((now() + KST_OFFSET_MS) / DAY_MS) * DAY_MS - KST_OFFSET_MS;
      const used = db.get('SELECT COUNT(*) AS n FROM messages WHERE room_id = ? AND author_id = ? AND created_at >= ?', [roomId, assistant.id, dayStart]);
      if (used && used.n >= defaultAiDailyLimit) {
        postSystemMessage(roomId, '🎁 맛보기 AI는 하루 ' + defaultAiDailyLimit + '번까지 답할 수 있어요. 내일 다시 부르거나 [🤖 AI 초대 → 내 API 키]로 연결해 주세요.', { kind: 'default_ai_limit' });
        return null;
      }
    } else {
      try {
        apiKey = cryptoSvc.decrypt(assistant.api_key_enc, masterKey);
      } catch (e) {
        postSystemMessage(roomId, '⚠️ ' + assistant.name + '의 저장된 키를 읽지 못했어요. AI 초대에서 다시 연결해 주세요.', { kind: 'ai_error' });
        return null;
      }
    }
    broadcastStatus(roomId, assistant, 'thinking');
    try {
      const history = getRecentMessages(roomId, MAX_MESSAGES_FOR_AI);
      const messages = ai.buildContextMessages(history, MAX_MESSAGES_FOR_AI);
      if (extraUserText) messages.push({ role: 'user', text: extraUserText });
      const system = ai.buildAssistantSystemPrompt({
        assistant: { name: assistant.name, roleDesc: assistant.role_desc || '' }, room, template: tpl,
      });
      const meta = Object.assign({ kind: 'ai', provider: isDefault ? 'default' : assistant.provider }, metaExtra || {});
      const r = await deliverAiText({ roomId, assistant, provider, apiKey, system, messages, meta, stream: true });
      if (!r.ok) {
        if (r.error !== 'room_gone' && roomExists(roomId)) postSystemMessage(roomId, '⚠️ ' + assistant.name + ' 응답을 받지 못했어요. ' + r.error, { kind: 'ai_error' });
        return null;
      }
      return r.message;
    } catch (e) {
      const safe = cryptoSvc.scrubSecret(e && e.message ? e.message : '알 수 없는 오류', apiKey).slice(0, 220);
      if (roomExists(roomId)) postSystemMessage(roomId, '⚠️ ' + assistant.name + ' 응답을 받지 못했어요. ' + safe, { kind: 'ai_error' });
      return null;
    } finally {
      broadcastStatus(roomId, assistant, 'done');
    }
  }

  function runSequentialReplies(roomId, list, meta) {
    if (!list.length) return false;
    if (busyRooms.has(roomId)) {
      postSystemMessage(roomId, '⏳ 지금 다른 AI가 답을 쓰고 있어요. 조금 뒤에 다시 불러 주세요.', { kind: 'busy' });
      return false;
    }
    busyRooms.set(roomId, { kind: 'single', since: now() });
    (async () => {
      try {
        for (const a of list) {
          if (!roomExists(roomId)) break;
          await replyOnce(roomId, a, null);
        }
      } catch (e) {
        if (!silent) console.error('[biseotalk] single reply error:', cryptoSvc.scrubSecret(e && e.message, ''));
      } finally {
        busyRooms.delete(roomId);
      }
    })();
    return true;
  }

  function startOrchestration(roomId, o) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return { error: 'room_not_found' };
    if (busyRooms.has(roomId)) return { error: 'busy' };
    const lead = room.team_lead_id
      ? db.get('SELECT * FROM assistants WHERE id = ? AND room_id = ?', [room.team_lead_id, roomId])
      : null;
    if (!lead || lead.provider === 'manual' || !lead.api_key_enc) return { error: 'no_team_lead' };

    const others = db.all(
      "SELECT * FROM assistants WHERE room_id = ? AND id <> ? AND provider <> 'manual' AND api_key_enc IS NOT NULL AND api_key_enc <> '' ORDER BY rowid ASC",
      [roomId, lead.id]
    ).slice(0, MAX_ORCHESTRATION_STEPS - 1); // 팀장 포함 최대 4단계
    const orchestrationId = cryptoSvc.randomId('orc', 6);
    const planned = others.length + 1;
    busyRooms.set(roomId, { kind: 'orchestration', since: now(), orchestrationId });

    (async () => {
      try {
        const prompt = o.prompt;
        const triggerName = o.triggerName || '방장';
        // 1) 다른 AI들 의견 (최대 3명)
        for (const a of others) {
          if (!roomExists(roomId)) break;
          const role = a.role_desc || '일반 의견';
          const ask = o.meeting
            ? triggerName + '님이 회의에서 말했어요.\n발언: "' + prompt + '"\n당신의 역할(' + role + ') 관점에서 핵심 의견을 3줄 이내로 간결하게 내 주세요. 다른 비서를 기다리지 말고 지금 바로 답하세요.'
            : triggerName + '님이 팀 회의를 요청했어요.\n요청: "' + prompt + '"\n당신의 역할(' + role + ') 관점에서 핵심 의견을 3줄 이내로 간결하게 내 주세요. 다른 비서를 기다리지 말고 지금 바로 답하세요.';
          await replyOnce(roomId, a, ask, Object.assign({ kind: 'round', orchestrationId }, o.meeting ? { meeting: true } : null));
        }
        // 2) 팀장 결론
        if (roomExists(roomId)) {
          const r = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
          const tpl = getTemplate(r.template);
          broadcastStatus(roomId, lead, 'thinking');
          try {
            const apiKey = cryptoSvc.decrypt(lead.api_key_enc, masterKey);
            const history = getRecentMessages(roomId, MAX_MESSAGES_FOR_AI);
            const messages = ai.buildContextMessages(history, MAX_MESSAGES_FOR_AI);
            messages.push({
              role: 'user',
              text: o.meeting
                ? '회의 발언: "' + prompt + '"\n위 대화와 다른 비서들의 의견을 종합해서 이번 회의 발언에 대한 결론과 할 일을 정리해 주세요.'
                : '팀 회의 요청: "' + prompt + '"\n위 대화와 다른 비서들의 의견을 종합해서 이 방의 최종 결론을 정리해 주세요.',
            });
            const system = ai.buildTeamLeadSystemPrompt({
              assistant: { name: lead.name, roleDesc: lead.role_desc || '팀장' }, room: r, template: tpl,
            });
            const leadMeta = Object.assign({ kind: 'conclusion', provider: lead.provider, orchestrationId }, o.meeting ? { meeting: true } : null);
            const lr = await deliverAiText({ roomId, assistant: lead, provider: lead.provider, apiKey, system, messages, meta: leadMeta, stream: true });
            if (!lr.ok && lr.error !== 'room_gone' && roomExists(roomId)) {
              postSystemMessage(roomId, '⚠️ 팀장 ' + lead.name + '의 결론을 받지 못했어요. ' + lr.error, { kind: 'ai_error', orchestrationId });
            }
          } catch (e) {
            const safe = cryptoSvc.scrubSecret(e && e.message ? e.message : '알 수 없는 오류', '').slice(0, 220);
            if (roomExists(roomId)) postSystemMessage(roomId, '⚠️ 팀장 ' + lead.name + '의 결론을 받지 못했어요. ' + safe, { kind: 'ai_error', orchestrationId });
          } finally {
            broadcastStatus(roomId, lead, 'done');
          }
        }
      } catch (e) {
        if (!silent) console.error('[biseotalk] orchestration error:', cryptoSvc.scrubSecret(e && e.message, ''));
      } finally {
        busyRooms.delete(roomId);
      }
    })();
    return { started: true, planned, orchestrationId, otherIds: others.map((a) => a.id), leadId: lead.id };
  }

  function handleMentions(roomId, message, actor) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return { matched: 0, started: false };
    const assistants = db.all('SELECT * FROM assistants WHERE room_id = ? ORDER BY rowid ASC', [roomId]);
    if (!assistants.length) return { matched: 0, started: false };
    const sorted = assistants.slice().sort((a, b) => b.name.length - a.name.length);
    const matched = [];
    const covered = [];
    for (const a of sorted) {
      if (!a.name) continue;
      if (message.body.includes('@' + a.name) && !covered.some((n) => n.includes(a.name))) {
        matched.push(a);
        covered.push(a.name);
      }
    }
    if (!matched.length) return { matched: 0, started: false };
    const canReply = (a) => (a.provider === 'default' ? defaultAiEnabled : (a.provider !== 'manual' && !!a.api_key_enc));
    const connected = matched.filter(canReply);
    const manual = matched.filter((a) => !canReply(a));
    const lead = room.team_lead_id ? connected.find((a) => a.id === room.team_lead_id) : null;
    if (lead) {
      startOrchestration(roomId, { prompt: message.body, triggerName: actor.name });
      return { matched: matched.length, started: true };
    }
    if (connected.length) {
      runSequentialReplies(roomId, connected.slice(0, MAX_ORCHESTRATION_STEPS), { triggerName: actor.name });
      return { matched: matched.length, started: true };
    }
    if (manual.length) {
      const names = manual.map((a) => a.name).join(', ');
      postSystemMessage(roomId, '💡 ' + names + '은(는) 복붙으로 대화하는 비서예요. [🤖 AI 초대 → 복사해서 대화 옮기기]에서 대화를 복사해 AI 답을 붙여넣어 주세요.', { kind: 'hint' });
    }
    return { matched: matched.length, started: false };
  }

  /* ══════════════════════════════════════════════════════════════════
     v3 — 자동 회의 모드 · 아웃바운드 웹훅 · 웹 푸시
     ══════════════════════════════════════════════════════════════════ */
  function broadcastMeetingState(roomId) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return;
    broadcast(roomId, { type: 'meeting_state', meeting: meetingSvc.meetingInfo(room, { summarizing: summarizingRooms.has(roomId) }) });
  }

  /** 내 API 키로 실제 호출 가능한 AI 비서만 (복붙 중계·맛보기 슬롯 제외) — 순서 유지 */
  function activeApiKeyAssistants(roomId) {
    return db.all(
      "SELECT * FROM assistants WHERE room_id = ? AND provider <> 'manual' AND provider <> 'default' AND api_key_enc IS NOT NULL AND api_key_enc <> '' ORDER BY rowid ASC",
      [roomId]
    );
  }

  function startMeeting(roomId, auth) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return { error: 'room_not_found' };
    if (room.meeting_active) return { alreadyActive: true, room };
    const t = now();
    db.run('UPDATE rooms SET meeting_active = 1, meeting_started_at = ?, meeting_started_by = ?, meeting_start_seq = NULL WHERE id = ?', [t, auth.name, roomId]);
    const sys = postSystemMessage(roomId, '🟢 회의를 시작했어요 (' + auth.name + '). 회의 중에는 방장이 말하면 연결된 AI 비서들이 자동으로 답하고, "회의 끝내자"라고 하면 회의록을 정리해요.', { kind: 'meeting_start' });
    if (sys) {
      const seqRow = db.get('SELECT seq FROM messages WHERE id = ?', [sys.id]);
      db.run('UPDATE rooms SET meeting_start_seq = ? WHERE id = ?', [seqRow ? seqRow.seq : 0, roomId]);
    }
    broadcastMeetingState(roomId);
    const updated = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    fireWebhooks(roomId, 'meeting_start', {
      event: 'meeting_start', room: { id: updated.id, title: updated.title }, meeting: meetingSvc.meetingInfo(updated, { summarizing: false }),
    });
    return { ok: true, room: updated, message: sys };
  }

  /**
   * 회의 종료 시작 — 상태 전환(meeting_active=0)과 시스템 메시지까지 동기로 끝내고,
   * 회의록 작성(AI 또는 기본 정리)은 비동기로 이어 간다.
   */
  function beginEndMeeting(roomId) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return { error: 'room_not_found' };
    if (!room.meeting_active) return { error: 'meeting_not_active' };
    if (summarizingRooms.has(roomId)) return { error: 'busy' };
    summarizingRooms.add(roomId);
    const endedAt = now();
    db.run('UPDATE rooms SET meeting_active = 0 WHERE id = ?', [roomId]);
    postSystemMessage(roomId, '⏹ 회의를 종료했어요. 지금까지의 대화로 회의록을 정리할게요…', { kind: 'meeting_end' });
    broadcastMeetingState(roomId);
    const ctx = {
      startedAt: room.meeting_started_at || endedAt,
      endedAt,
      startedBy: room.meeting_started_by || room.owner_name,
      ownerName: room.owner_name,
      startSeq: room.meeting_start_seq || 0,
    };
    const promise = finishEndMeeting(roomId, ctx)
      .catch((e) => { if (!silent) console.error('[biseotalk] meeting end error:', cryptoSvc.scrubSecret(e && e.message, '')); return null; })
      .finally(() => { summarizingRooms.delete(roomId); broadcastMeetingState(roomId); });
    return { ok: true, started: true, promise, ctx };
  }

  async function finishEndMeeting(roomId, ctx) {
    // 회의 구간 메시지: 시작 시스템 메시지(seq) 다음 ~ 지금까지의 사람·AI 메시지 (시스템/이전 회의 제외)
    const rows = db.all('SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq ASC', [roomId, ctx.startSeq || 0]);
    const meetingMsgs = rows
      .filter((r) => r.author_type === 'human' || r.author_type === 'ai')
      .filter((r) => { const meta = jsonSafeParse(r.meta, {}); return meta.kind !== 'meeting_summary'; })
      .map(serializeMessage);
    const participants = [];
    for (const n of [ctx.startedBy, ...meetingMsgs.map((m) => m.authorName)]) {
      const s = String(n || '').trim();
      if (s && !participants.includes(s)) participants.push(s);
    }
    const apiAIs = activeApiKeyAssistants(roomId);
    const roomNow = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    const lead = roomNow && roomNow.team_lead_id ? apiAIs.find((a) => a.id === roomNow.team_lead_id) : null;
    const summarizer = lead || apiAIs[0] || null;
    let summaryMsg = null;
    let mode = 'basic';
    let aiError = '';
    if (summarizer && meetingMsgs.length) {
      let apiKey = '';
      try {
        apiKey = cryptoSvc.decrypt(summarizer.api_key_enc, masterKey);
        const tpl = getTemplate(roomNow.template);
        broadcastStatus(roomId, summarizer, 'thinking');
        const system = ai.buildMeetingMinutesSystemPrompt({
          assistant: { name: summarizer.name, roleDesc: summarizer.role_desc || '' }, room: roomNow, template: tpl,
          stats: { startedAt: ctx.startedAt, endedAt: ctx.endedAt, participants, messageCount: meetingMsgs.length },
        });
        const text = await ai.callAI({
          provider: summarizer.provider, apiKey, system,
          messages: [{ role: 'user', text: '아래는 방금 끝난 회의 구간의 대화야. 이 내용만 근거로 회의록을 작성해 줘.\n\n' + meetingSvc.buildTranscript(meetingMsgs) }],
          fetchImpl, env: modelEnv, timeoutMs: aiTimeout,
        });
        if (roomExists(roomId)) {
          const trimmed = String(text || '').trim();
          const body = /^📋/.test(trimmed) ? trimmed : '📋 회의록\n\n' + trimmed;
          const msgId = cryptoSvc.randomId('msg', 8);
          const actionItems = meetingSvc.parseActionItems(body);
          const todoRes = actionItems.length ? addTodosFromItems(roomId, actionItems, msgId) : { added: 0, skipped: 0 };
          summaryMsg = insertMessage(roomId, {
            id: msgId, authorType: 'ai', authorId: summarizer.id, authorName: summarizer.name, body,
            meta: { kind: 'meeting_summary', mode: 'ai', provider: summarizer.provider, isLead: !!lead, startedAt: ctx.startedAt, endedAt: ctx.endedAt, messageCount: meetingMsgs.length, participants, todoItems: actionItems.length, todosAdded: todoRes.added },
          });
          if (summaryMsg) broadcast(roomId, { type: 'message', message: summaryMsg });
          mode = 'ai';
        }
      } catch (e) {
        aiError = cryptoSvc.scrubSecret(e && e.message ? e.message : 'AI error', apiKey).slice(0, 160);
      } finally {
        broadcastStatus(roomId, summarizer, 'done');
      }
    }
    if (!summaryMsg && roomExists(roomId)) {
      const basic = meetingSvc.buildBasicMinutes({
        startedAt: ctx.startedAt, endedAt: ctx.endedAt, startedBy: ctx.startedBy, ownerName: ctx.ownerName,
        messages: meetingMsgs, aiError, noAi: !summarizer,
      });
      const basicMsgId = cryptoSvc.randomId('msg', 8);
      const basicItems = meetingSvc.parseActionItems(basic.body);
      const basicTodoRes = basicItems.length ? addTodosFromItems(roomId, basicItems, basicMsgId) : { added: 0, skipped: 0 };
      summaryMsg = insertMessage(roomId, {
        id: basicMsgId, authorType: 'ai', authorId: null, authorName: '회의록', body: basic.body,
        meta: { kind: 'meeting_summary', mode: 'basic', provider: 'system', basic: true, startedAt: ctx.startedAt, endedAt: ctx.endedAt, messageCount: meetingMsgs.length, participants, todoItems: basicItems.length, todosAdded: basicTodoRes.added },
      });
      if (summaryMsg) broadcast(roomId, { type: 'message', message: summaryMsg });
      mode = 'basic';
    }
    fireWebhooks(roomId, 'meeting_end', {
      event: 'meeting_end',
      room: roomNow ? { id: roomNow.id, title: roomNow.title } : { id: roomId, title: '' },
      meeting: { startedAt: ctx.startedAt, endedAt: ctx.endedAt, startedBy: ctx.startedBy, durationMs: Math.max(0, ctx.endedAt - ctx.startedAt), messageCount: meetingMsgs.length, participants },
      summary: summaryMsg ? { id: summaryMsg.id, mode, text: String(summaryMsg.body || '').slice(0, 4000) } : null,
    });
    return { ok: true, mode, summary: summaryMsg, messageCount: meetingMsgs.length, participants };
  }

  /** 회의 중 방장(보스) 발언 → @멘션 없이도 활성 '내 API 키' AI 자동 호출 (팀장 있으면 의견 수집 → 팀장 정리 1라운드) */
  function handleMeetingAutoReply(roomId, message, actor) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room || !room.meeting_active) return false;
    if (!actor || !actor.isOwner) return false;
    if (room.meeting_auto_reply === 0) return false;
    if (busyRooms.has(roomId)) return false;
    const apiAIs = activeApiKeyAssistants(roomId);
    if (!apiAIs.length) return false;
    const lead = room.team_lead_id ? apiAIs.find((a) => a.id === room.team_lead_id) : null;
    if (lead) {
      const r = startOrchestration(roomId, { prompt: message.body, triggerName: actor.name, meeting: true });
      return !!(r && r.started);
    }
    return runSequentialReplies(roomId, apiAIs.slice(0, MAX_ORCHESTRATION_STEPS), { triggerName: actor.name, meeting: true });
  }

  /* ── 📡 실시간 전달 로그 (2027-01-02) ─────────────────────────────────
     왼쪽 독립 실시간 전달 창 · 모바일 상태 칩/시트/토스트용 타임라인.
     · 저장·전송 필드: 방향(in/out) · 상태(ok/duplicate/failed/sending) · HTTP 코드 · 시각 · 짧은 대상 라벨 뿐
     · 메시지 본문 · 웹훅 URL · whk_ 토큰 · 서명 시크릿은 절대 저장·브로드캐스트·노출하지 않는다 */
  const DELIVERY_LOG_MAX_PER_ROOM = 50;
  const DELIVERY_LOG_DEFAULT_LIMIT = 20;
  const DELIVERY_IN_TARGET = '개인 연결 주소';
  const DELIVERY_STATUSES = ['ok', 'duplicate', 'failed', 'sending'];

  function serializeDeliveryLog(row) {
    return {
      id: row.id,
      direction: row.direction === 'out' ? 'out' : 'in',
      targetLabel: row.target_label || '',
      status: row.status || 'ok',
      httpCode: row.http_code || '',
      createdAt: row.created_at,
    };
  }
  /** HTTP 코드는 3자리 숫자 또는 timeout · network 같은 짧은 영문 토큰만 허용 */
  function sanitizeDeliveryCode(v) {
    const s = String(v === undefined || v === null ? '' : v).trim().toLowerCase();
    if (!s) return '';
    if (/^[0-9]{3}$/.test(s)) return s;
    if (/^[a-z][a-z0-9_]{1,31}$/.test(s)) return s;
    return '';
  }
  /** 짧은 대상 라벨 (봇 표시 이름 또는 '개인 연결 주소' · 최대 40자 · 비밀값 없음) */
  function sanitizeDeliveryLabel(v) {
    const s = cleanText(String(v || ''), 40).replace(/[\r\n\t]+/g, ' ').trim();
    return s || '연결 주소';
  }
  function listDeliveryLogs(roomId, limit) {
    const n = Math.max(1, Math.min(DELIVERY_LOG_MAX_PER_ROOM, Math.floor(Number(limit) || DELIVERY_LOG_DEFAULT_LIMIT)));
    return db.all('SELECT * FROM delivery_logs WHERE room_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?', [roomId, n]).map(serializeDeliveryLog);
  }
  /** 새 전달 기록 1건 추가 + 방 WebSocket 으로 { type:'delivery_log', log } 브로드캐스트 */
  function pushDeliveryLog(roomId, entry) {
    if (!roomId) return null;
    if (!db.get('SELECT id FROM rooms WHERE id = ?', [roomId])) return null;
    const e = entry || {};
    const dir = e.direction === 'out' ? 'out' : 'in';
    const status = DELIVERY_STATUSES.includes(e.status) ? e.status : 'ok';
    const id = e.id || cryptoSvc.randomId('dl', 8);
    const t = typeof e.createdAt === 'number' ? e.createdAt : now();
    db.run('INSERT INTO delivery_logs (id, room_id, direction, target_label, status, http_code, created_at) VALUES (?,?,?,?,?,?,?)',
      [id, roomId, dir, sanitizeDeliveryLabel(e.targetLabel), status, sanitizeDeliveryCode(e.httpCode), t]);
    try {
      const cnt = db.get('SELECT COUNT(*) AS n FROM delivery_logs WHERE room_id = ?', [roomId]);
      if (cnt && cnt.n > DELIVERY_LOG_MAX_PER_ROOM) {
        db.run('DELETE FROM delivery_logs WHERE room_id = ? AND rowid NOT IN (SELECT rowid FROM delivery_logs WHERE room_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?)',
          [roomId, roomId, DELIVERY_LOG_MAX_PER_ROOM]);
      }
    } catch (err) { /* 오래된 기록 정리 실패는 무시 */ }
    const row = db.get('SELECT * FROM delivery_logs WHERE id = ?', [id]);
    if (!row) return null;
    const log = serializeDeliveryLog(row);
    broadcast(roomId, { type: 'delivery_log', log });
    return log;
  }
  /** 전달 완료/실패로 같은 기록의 상태·HTTP 코드만 갱신 + 브로드캐스트 */
  function updateDeliveryLog(roomId, id, patch) {
    if (!roomId || !id) return null;
    const row = db.get('SELECT * FROM delivery_logs WHERE id = ? AND room_id = ?', [id, roomId]);
    if (!row) return null;
    const p = patch || {};
    const status = DELIVERY_STATUSES.includes(p.status) ? p.status : row.status;
    const code = p.httpCode !== undefined ? sanitizeDeliveryCode(p.httpCode) : row.http_code;
    db.run('UPDATE delivery_logs SET status = ?, http_code = ? WHERE id = ? AND room_id = ?', [status, code, id, roomId]);
    const log = serializeDeliveryLog(db.get('SELECT * FROM delivery_logs WHERE id = ?', [id]));
    broadcast(roomId, { type: 'delivery_log', log });
    return log;
  }
  /** 수신 실패(401/403/400/422/429 등)를 기록할 방 — 소유한 방이 확인될 때만 */
  function inboundLogRoom(userId, hintRoomId) {
    if (hintRoomId) {
      const r = roomOwnedByUser(userId, hintRoomId);
      if (r) return r.id;
    }
    const row = db.get('SELECT last_room_id FROM user_webhooks WHERE user_id = ?', [userId]);
    const last = row && row.last_room_id;
    if (last) {
      const r2 = roomOwnedByUser(userId, last);
      if (r2) return r2.id;
    }
    return '';
  }
  function logInboundDelivery(roomId, status, httpCode) {
    if (!roomId) return null;
    return pushDeliveryLog(roomId, { direction: 'in', targetLabel: DELIVERY_IN_TARGET, status, httpCode: String(httpCode === undefined || httpCode === null ? '' : httpCode), createdAt: now() });
  }

  /* ── 아웃바운드 웹훅 ──────────────────────────────────────────────── */
  /** 외부 비서 웹훅 주소 검증 — 자기 참조 주소(개인 연결 주소·비서톡 자기 서버 /api/)는 400 self_webhook_not_allowed */
  function validateExternalWebhookInput(raw) {
    const wv = webhookSvc.validateWebhookUrl(String(raw));
    if (wv.ok) return { ok: true, url: wv.url };
    if (wv.reason === webhookSvc.SELF_BLOCKED_REASON) {
      return { ok: false, code: webhookSvc.SELF_WEBHOOK_ERROR, message: webhookSvc.SELF_WEBHOOK_MESSAGE };
    }
    return { ok: false, code: 'bad_webhook_url', message: '웹훅 주소는 공개 https:// 주소만 쓸 수 있어요. (localhost·사설 IP·http 불가)' };
  }
  function fireWebhooks(roomId, event, payload) {
    const bots = db.all("SELECT * FROM external_bots WHERE room_id = ? AND enabled = 1 AND webhook_url IS NOT NULL AND webhook_url <> ''", [roomId]);
    if (!bots.length) return 0;
    for (const bot of bots) {
      /* 자기 참조 주소는 예전 DB 에 남아 있어도 발신 자체를 막는다 — 400 왕복 루프 0 */
      if (webhookSvc.isSelfWebhookUrl(bot.webhook_url)) {
        pushDeliveryLog(roomId, { direction: 'out', targetLabel: bot.name, status: 'failed', httpCode: webhookSvc.SELF_BLOCKED_REASON, createdAt: now() });
        if (!silent) console.warn('[biseotalk] webhook 자기 주소 차단 bot=' + bot.id + ' event=' + event);
        continue;
      }
      let secret = '';
      try { if (bot.webhook_secret_enc) secret = cryptoSvc.decrypt(bot.webhook_secret_enc, masterKey); } catch (e) { secret = ''; }
      const deliveryId = cryptoSvc.randomId('whd_', 8);
      const body = Object.assign({ event, deliveryId }, payload || {});
      /* 발신 시작 — 화면에는 '연결 주소로 보냈어요' 로 보인다 (대상은 봇 표시 이름만) */
      const log = pushDeliveryLog(roomId, { direction: 'out', targetLabel: bot.name, status: 'sending', httpCode: '', createdAt: now() });
      webhookSvc.deliver({
        url: bot.webhook_url, secret, event, payload: body, deliveryId,
        fetchImpl, timeoutMs: webhookTimeoutMs, lookup: dnsLookup, nowMs: now(),
      }).then((r) => {
        const ok = !!(r && r.ok);
        const code = (r && r.status ? String(r.status) : '') || (r && r.error ? String(r.error) : (ok ? '200' : 'failed'));
        if (log) updateDeliveryLog(roomId, log.id, { status: ok ? 'ok' : 'failed', httpCode: code });
        if (!ok && !silent) console.warn('[biseotalk] webhook 실패 bot=' + bot.id + ' event=' + event + ' ' + (r && (r.error || ('http_' + r.status))));
      }).catch(() => {
        if (log) updateDeliveryLog(roomId, log.id, { status: 'failed', httpCode: 'network' });
      });
    }
    return bots.length;
  }

  /* ── 웹 푸시 전송 ─────────────────────────────────────────────────── */
  function pushPayloadForMessage(room, msg) {
    const meta = msg.meta || {};
    const attachmentText = msg.attachment ? '📎 ' + msg.attachment.name : '';
    const preview = String(msg.body || attachmentText || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    let body;
    if (meta.kind === 'meeting_summary') body = '📋 회의록이 정리됐어요 · ' + preview.slice(0, 80);
    else body = (msg.authorName ? msg.authorName + ': ' : '') + (preview || '새 메시지');
    return { title: room.title, body, tag: 'biseo-' + room.id, url: '/?room=' + encodeURIComponent(room.id), roomId: room.id, messageId: msg.id };
  }

  function queuePushForMessage(roomId, msg) {
    if (!vapid || !msg) return 0;
    if (msg.authorType === 'system') return 0; // 시스템 안내는 푸시하지 않음
    const subs = db.all('SELECT * FROM push_subscriptions WHERE room_id = ?', [roomId]);
    if (!subs.length) return 0;
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return 0;
    const payload = JSON.stringify(pushPayloadForMessage(room, msg));
    let n = 0;
    for (const sub of subs) {
      if (msg.authorType === 'human' && sub.member_id === msg.authorId) continue; // 사람 발신자 제외 — AI(피클·뮤즈·API 키 AI·회의록)는 모두에게
      n++;
      deliverPush(sub, payload).catch((e) => { /* 실패 격리 — 다만 원인은 로그에 남긴다 */
        if (!silent) console.warn('[biseotalk] push 예외 sub=' + sub.id + ' ' + String((e && e.message) || e).slice(0, 80));
      });
    }
    return n;
  }

  async function deliverPush(sub, payloadJson) {
    let status = 0;
    let error = '';
    let req = null;
    try {
      req = webpush.buildPushRequest({ vapid, subscription: sub, payload: payloadJson, ttl: 24 * 60 * 60, nowMs: now() });
    } catch (e) {
      // 암호화·VAPID 서명 오류(잘못된 구독 키·너무 긴 페이로드 등) — 원인을 숨기지 않고 로그에 남긴다
      error = 'encrypt:' + String((e && e.message) || 'error').slice(0, 80);
    }
    if (!error && req) {
      try {
        const res = await fetchImpl(req.url, { method: 'POST', headers: req.headers, body: req.body, redirect: 'manual', signal: AbortSignal.timeout(pushTimeoutMs) });
        status = res && typeof res.status === 'number' ? res.status : 0;
        try { if (res && typeof res.text === 'function') await res.text(); } catch (e) { /* 본문 무시 */ }
      } catch (e) {
        if (e && (e.name === 'TimeoutError' || e.name === 'AbortError')) error = 'timeout';
        else {
          const detail = (e && ((e.cause && (e.cause.code || e.cause.name)) || e.code || e.name || e.message)) || 'error';
          error = 'network:' + String(detail).slice(0, 60);
        }
      }
    }
    if (status >= 200 && status < 300) {
      try { db.run('UPDATE push_subscriptions SET last_ok_at = ? WHERE id = ?', [now(), sub.id]); } catch (e) { /* 무시 */ }
      return { ok: true, status };
    }
    if (status === 404 || status === 410) {
      // 만료된 구독은 자동 삭제
      try { db.run('DELETE FROM push_subscriptions WHERE id = ?', [sub.id]); } catch (e) { /* 무시 */ }
      if (!silent) console.warn('[biseotalk] push 만료 sub=' + sub.id + ' http_' + status + ' → 구독 삭제');
      return { ok: false, status, error: 'expired_removed' };
    }
    const reason = error || ('http_' + status);
    // HTTP 400/401/403/429/5xx · timeout · network · encrypt 모두 원인 코드를 로그에 남긴다 (조용히 삼키지 않음)
    if (!silent) console.warn('[biseotalk] push 실패 sub=' + sub.id + ' ' + reason);
    return { ok: false, status, error: reason };
  }

  /* ── Express 앱 ─────────────────────────────────────────────────── */
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    // 🎤 음성 받아적기(Web Speech API·getUserMedia)를 쓰려면 같은 출처(self)에 마이크를 허용해야 한다 (camera·geolocation 은 계속 차단)
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    next();
  });
  app.use(express.json({ limit: '256kb' }));

  function sendError(res, status, code, message, extra) {
    res.status(status).json(Object.assign({ ok: false, error: code, message }, extra || {}));
  }

  function requireAuth(req, res) {
    const roomId = req.params.id;
    const token = tokenFromRequest(req);
    const auth = resolveAuth(roomId, token);
    if (!auth) {
      if (!db.get('SELECT id FROM rooms WHERE id = ?', [roomId])) {
        sendError(res, 404, 'room_not_found', '방을 찾을 수 없어요. 링크를 다시 확인해 주세요.');
      } else {
        sendError(res, 401, 'unauthorized', '이 방에 들어갈 열쇠가 없어요. 초대 링크로 다시 들어와 주세요.');
      }
      return null;
    }
    return auth;
  }

  app.get('/api/health', (req, res) => {
    const rooms = db.get('SELECT COUNT(*) AS n FROM rooms');
    const messages = db.get('SELECT COUNT(*) AS n FROM messages');
    res.json({ ok: true, service: 'biseotalk', name: '비서톡', version: VERSION, rooms: rooms ? rooms.n : 0, messages: messages ? messages.n : 0, pushEnabled: !!vapid, uptimeSec: Math.round(process.uptime()) });
  });

  app.get('/api/templates', (req, res) => {
    res.json({ ok: true, templates: publicTemplates(), providers: Object.values(ai.PROVIDERS).map((p) => ({ id: p.id, label: p.label, short: p.short, defaultName: p.defaultName, keyPlaceholder: p.keyPlaceholder })) });
  });

  /* ── 선택 연동 슬롯 상태 (키가 없으면 false — 가짜 로그인·가짜 AI 없음) ── */
  app.get('/api/auth/status', (req, res) => {
    res.json({
      ok: true,
      googleEnabled,
      defaultAiEnabled,
      defaultAiProvider: defaultAiEnabled ? defaultAiProvider : null,
      defaultAiDailyLimit: defaultAiEnabled ? defaultAiDailyLimit : null,
    });
  });

  /* ── 선택 구글 로그인 (GOOGLE_CLIENT_ID·GOOGLE_CLIENT_SECRET 이 있을 때만 동작) ── */
  function signState(payload) {
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.createHmac('sha256', masterKey).update(body).digest('base64url');
    return body + '.' + sig;
  }
  function verifyState(state) {
    const parts = String(state || '').split('.');
    if (parts.length !== 2) return null;
    const expected = crypto.createHmac('sha256', masterKey).update(parts[0]).digest('base64url');
    const a = Buffer.from(parts[1]); const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const payload = jsonSafeParse(Buffer.from(parts[0], 'base64url').toString('utf8'), null);
    if (!payload || typeof payload.exp !== 'number' || payload.exp <= now()) return null;
    return payload;
  }
  function issueSession(userId) {
    const token = cryptoSvc.randomToken('s_', 32);
    const t = now();
    db.run('INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at) VALUES (?,?,?,?)', [cryptoSvc.sha256(token), userId, t, t + 30 * DAY_MS]);
    return token;
  }
  function resolveSession(req) {
    const token = tokenFromRequest(req);
    if (!token || !token.startsWith('s_')) return null;
    const row = db.get('SELECT * FROM user_sessions WHERE token_hash = ?', [cryptoSvc.sha256(token)]);
    if (!row || !cryptoSvc.equalHash(token, row.token_hash)) return null;
    if (row.expires_at <= now()) { db.run('DELETE FROM user_sessions WHERE token_hash = ?', [row.token_hash]); return null; }
    const user = db.get('SELECT * FROM users WHERE id = ?', [row.user_id]);
    if (!user) return null;
    return { user, session: row };
  }
  function authFailPage(res, text) {
    res.status(400).set('Content-Type', 'text/html; charset=utf-8').set('Cache-Control', 'no-store').send(
      '<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>로그인 안내 · 비서톡</title></head><body style="font-family:sans-serif;padding:32px;text-align:center;color:#1f2547"><h2>구글 로그인을 마치지 못했어요</h2><p>' + text + '</p><p><a href="/">비서톡으로 돌아가기</a></p></body></html>'
    );
  }
  app.get('/api/auth/google/start', (req, res) => {
    if (!googleEnabled) return sendError(res, 503, 'google_not_configured', '구글 로그인은 아직 설정 대기 중이에요.');
    const redirectUri = publicBaseUrl(req) + '/api/auth/google/callback';
    const statePayload = { n: cryptoSvc.randomId('', 8), exp: now() + 10 * 60 * 1000 };
    // 🛡️ 관리자 페이지에서 시작한 로그인은 콜백 후 /admin.html 로, 피드백 게시판에서 시작한 로그인은 /feedback.html 로 돌려보낸다
    if (String(req.query.next || '') === 'admin') statePayload.next = 'admin';
    else if (String(req.query.next || '') === 'feedback') statePayload.next = 'feedback';
    const state = signState(statePayload);
    const url = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=' + encodeURIComponent(googleClientId)
      + '&redirect_uri=' + encodeURIComponent(redirectUri) + '&response_type=code&scope=' + encodeURIComponent('openid email profile')
      + '&state=' + encodeURIComponent(state) + '&prompt=select_account';
    res.redirect(302, url);
  });
  app.get('/api/auth/google/callback', async (req, res) => {
    if (!googleEnabled) return sendError(res, 503, 'google_not_configured', '구글 로그인은 아직 설정 대기 중이에요.');
    const st = verifyState(req.query.state);
    if (!st) return authFailPage(res, '로그인 요청이 오래됐거나 올바르지 않아요. 처음부터 다시 시도해 주세요.');
    const code = String(req.query.code || '');
    if (!code) return authFailPage(res, '구글 로그인이 취소됐어요.');
    try {
      const redirectUri = publicBaseUrl(req) + '/api/auth/google/callback';
      const body = new URLSearchParams({ code, client_id: googleClientId, client_secret: googleClientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' }).toString();
      const tokenRes = await fetchImpl('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body });
      let tj = {};
      try { tj = await tokenRes.json(); } catch (e) { tj = {}; }
      if (!tokenRes.ok || !tj.id_token) return authFailPage(res, '구글 인증 확인에 실패했어요. 잠시 뒤 다시 시도해 주세요.');
      const seg = String(tj.id_token).split('.')[1] || '';
      const payload = jsonSafeParse(Buffer.from(seg.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'), null);
      if (!payload || payload.aud !== googleClientId || !payload.sub || (payload.iss !== 'accounts.google.com' && payload.iss !== 'https://accounts.google.com')) {
        return authFailPage(res, '구글 인증 정보를 확인하지 못했어요.');
      }
      if (typeof payload.exp === 'number' && payload.exp * 1000 <= now()) return authFailPage(res, '구글 인증이 만료됐어요. 다시 시도해 주세요.');
      const sub = String(payload.sub);
      const email = cleanText(payload.email || '', 120);
      const name = cleanText(payload.name || (email ? email.split('@')[0] : '구글 사용자'), 40);
      const picture = String(payload.picture || '').slice(0, 300);
      let user = db.get('SELECT * FROM users WHERE google_sub = ?', [sub]);
      const t = now();
      if (user) {
        db.run('UPDATE users SET email = ?, name = ?, picture = ?, last_login_at = ? WHERE id = ?', [email, name, picture, t, user.id]);
      } else {
        const uid = cryptoSvc.randomId('u_g', 8);
        db.run('INSERT INTO users (id, google_sub, email, name, picture, created_at, last_login_at) VALUES (?,?,?,?,?,?,?)', [uid, sub, email, name, picture, t, t]);
        user = db.get('SELECT * FROM users WHERE id = ?', [uid]);
      }
      const session = issueSession(user.id);
      const loginPath = st.next === 'admin' ? '/admin.html?login=' : (st.next === 'feedback' ? '/feedback.html?login=' : '/?login=');
      return res.redirect(302, loginPath + encodeURIComponent(session));
    } catch (e) {
      if (!silent) console.error('[biseotalk] google callback error:', e && e.message);
      return authFailPage(res, '구글 로그인 처리 중 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.');
    }
  });
  app.get('/api/me', (req, res) => {
    const s = resolveSession(req);
    if (!s) return sendError(res, 401, 'login_required', '로그인이 필요해요.');
    /* 🛠️ 관리자 여부 — ADMIN_EMAIL 과 로그인 이메일이 같을 때만 true (값 자체는 내려주지 않음 · /api/admin/* 는 서버 requireAdmin 이 계속 막는다) */
    const isAdmin = Boolean(adminEnabled && s.user.email && String(s.user.email).toLowerCase() === adminEmail);
    res.json({ ok: true, user: { id: s.user.id, name: s.user.name, email: s.user.email, picture: s.user.picture, isAdmin, cookieConsent: s.user.cookie_consent || '', cookieConsentAt: s.user.cookie_consent_at || null } });
  });

  /* 🍪 로그인 계정에 쿠키 동의 저장 (2027-01-03) — 'all' | 'essential' 만 허용.
     폰·PC·다른 브라우저 어디서 열어도 한 번 누르면 다시 배너가 뜨지 않도록 계정에 보관한다. */
  app.post('/api/auth/cookie-consent', (req, res) => {
    const s = resolveSession(req);
    if (!s) return sendError(res, 401, 'login_required', '로그인이 필요해요.');
    const raw = req.body && (req.body.consent !== undefined ? req.body.consent : req.body.choice);
    const consent = String(raw === undefined || raw === null ? '' : raw).trim();
    if (consent !== 'all' && consent !== 'essential') {
      return sendError(res, 400, 'bad_cookie_consent', "쿠키 동의 값은 'all'(모두 허용) 또는 'essential'(필수만 허용) 중에서 골라 주세요.");
    }
    const t = now();
    db.run('UPDATE users SET cookie_consent = ?, cookie_consent_at = ? WHERE id = ?', [consent, t, s.user.id]);
    res.json({ ok: true, cookieConsent: consent, cookieConsentAt: t });
  });

  /* 공개 전역 공지 배너 — 켜져 있을 때만 문구를 내려준다 (기본 OFF) */
  app.get('/api/banner', (req, res) => {
    const b = readBannerSettings();
    res.json({ ok: true, banner: b.enabled ? { enabled: true, text: b.text } : { enabled: false, text: '' } });
  });
  /* 💰 애드센스 공개 설정 — 마스터 스위치가 켜졌을 때만 게시자 ID·슬롯을 내려준다(기본 OFF 는 {enabled:false} 뿐) */
  app.get('/api/ads/config', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.json(adsSvc.publicConfig(readAdsSettings()));
  });
  app.post('/api/auth/logout', (req, res) => {
    const s = resolveSession(req);
    if (s) db.run('DELETE FROM user_sessions WHERE token_hash = ?', [s.session.token_hash]);
    res.json({ ok: true });
  });
  /* 기기 간 동기화 — 로그인한 사용자의 '내 방 목록' (방 열쇠는 AES-256-GCM 암호화 저장) */
  app.get('/api/me/rooms', (req, res) => {
    const s = resolveSession(req);
    if (!s) return sendError(res, 401, 'login_required', '로그인이 필요해요.');
    const rows = db.all('SELECT * FROM user_rooms WHERE user_id = ? ORDER BY last_visited_at DESC LIMIT 50', [s.user.id]);
    const rooms = rows.map((r) => {
      let key = '';
      if (r.key_enc) { try { key = cryptoSvc.decrypt(r.key_enc, masterKey); } catch (e) { key = ''; } }
      return { roomId: r.room_id, title: r.title, template: r.template, emoji: r.emoji, role: r.role, key, invite: r.invite, lastVisitedAt: r.last_visited_at };
    });
    res.json({ ok: true, rooms });
  });
  app.put('/api/me/rooms', (req, res) => {
    const s = resolveSession(req);
    if (!s) return sendError(res, 401, 'login_required', '로그인이 필요해요.');
    const list = Array.isArray(req.body && req.body.rooms) ? req.body.rooms.slice(0, 50) : null;
    if (!list) return sendError(res, 400, 'bad_rooms', '방 목록 형식이 올바르지 않아요.');
    const clean = [];
    for (const r of list) {
      if (!r || typeof r !== 'object') continue;
      const roomId = String(r.roomId || '');
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(roomId)) continue;
      const tpl = getTemplate(String(r.template || 'free')).id;
      const role = r.role === 'owner' ? 'owner' : 'member';
      const key = typeof r.key === 'string' ? r.key.slice(0, 200) : '';
      clean.push({
        room_id: roomId, title: cleanText(r.title, 60), template: tpl, emoji: cleanText(r.emoji, 8) || '💬', role,
        key_enc: key ? cryptoSvc.encrypt(key, masterKey) : '', invite: cleanText(r.invite, 40),
        last_visited_at: Number.isFinite(Number(r.lastVisitedAt)) ? Number(r.lastVisitedAt) : now(),
      });
    }
    db.run('DELETE FROM user_rooms WHERE user_id = ?', [s.user.id]);
    for (const c of clean) {
      db.run('INSERT INTO user_rooms (user_id, room_id, title, template, emoji, role, key_enc, invite, last_visited_at) VALUES (?,?,?,?,?,?,?,?,?)',
        [s.user.id, c.room_id, c.title, c.template, c.emoji, c.role, c.key_enc, c.invite, c.last_visited_at]);
    }
    res.json({ ok: true, saved: clean.length });
  });

  /* 방 생성 — 가입 없이 이름만, 방장 열쇠 발급 */
  app.post('/api/rooms', (req, res) => {
    const body = req.body || {};
    const name = cleanText(body.name, 12);
    if (!name) return sendError(res, 400, 'name_required', '이름을 먼저 적어 주세요.');
    const templateId = body.template && getTemplate(body.template).id === body.template ? body.template : 'free';
    const tpl = getTemplate(templateId);
    const title = cleanText(body.title, 60) || tpl.defaultTitle;
    const parsedExpires = parseExpiresDays(body.expiresDays);
    const expiresDays = parsedExpires === null ? 30 : parsedExpires;

    const id = cryptoSvc.randomId('r', 6);
    const ownerKey = cryptoSvc.randomToken('o_', 24);
    const memberToken = cryptoSvc.randomToken('m_', 24);
    const inviteCode = cryptoSvc.randomInvite(10);
    const memberId = cryptoSvc.randomId('u', 6);
    const t = now();
    db.run(
      'INSERT INTO rooms (id, title, template, owner_name, owner_member_id, owner_key_hash, invite_code, invite_version, expires_days, team_lead_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [id, title, templateId, name, memberId, cryptoSvc.sha256(ownerKey), inviteCode, 1, expiresDays, null, t]
    );
    db.run('INSERT INTO members (id, room_id, name, token_hash, role, joined_at) VALUES (?,?,?,?,?,?)',
      [memberId, id, name, cryptoSvc.sha256(memberToken), 'owner', t]);
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [id]);
    const auth = { isOwner: true, memberId, name, role: 'owner' };
    const state = buildState(id, auth);
    res.status(201).json(Object.assign({}, state, { token: memberToken, ownerKey, inviteCode, room: publicRoom(room, true) }));
  });

  /* 초대 링크 미리보기 (방 제목·방장 이름만) */
  app.get('/api/invite/:id', (req, res) => {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
    if (!room) return sendError(res, 404, 'room_not_found', '방을 찾을 수 없어요. 링크를 다시 확인해 주세요.');
    const invite = String(req.query.invite || '');
    const valid = !!invite && cryptoSvc.safeEqualText(invite, room.invite_code);
    const count = db.get('SELECT COUNT(*) AS n FROM members WHERE room_id = ?', [room.id]);
    const tpl = getTemplate(room.template);
    res.json({
      ok: true, valid,
      room: { id: room.id, title: room.title, template: room.template, emoji: tpl.emoji, templateName: tpl.name, hostName: room.owner_name, memberCount: count ? count.n : 0, expiresDays: room.expires_days },
    });
  });

  /* 초대 링크로 이름만 쓰고 입장 */
  app.post('/api/rooms/:id/join', (req, res) => {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
    if (!room) return sendError(res, 404, 'room_not_found', '방을 찾을 수 없어요. 링크를 다시 확인해 주세요.');
    const invite = String((req.body && req.body.invite) || '');
    if (!invite || !cryptoSvc.safeEqualText(invite, room.invite_code)) {
      return sendError(res, 403, 'invalid_invite', '이 초대 링크는 더 이상 쓸 수 없어요. 방장에게 새 링크를 받아 주세요.');
    }
    const name = cleanText(req.body && req.body.name, 12);
    if (!name) return sendError(res, 400, 'name_required', '이름을 먼저 적어 주세요.');
    const memberId = cryptoSvc.randomId('u', 6);
    const token = cryptoSvc.randomToken('m_', 24);
    db.run('INSERT INTO members (id, room_id, name, token_hash, role, joined_at) VALUES (?,?,?,?,?,?)',
      [memberId, req.params.id, name, cryptoSvc.sha256(token), 'member', now()]);
    broadcastRoomUpdated(req.params.id);
    const auth = { isOwner: false, memberId, name, role: 'member' };
    res.status(201).json(Object.assign({}, buildState(req.params.id, auth), { token }));
  });

  /* 방 상태 */
  app.get('/api/rooms/:id', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    res.json(buildState(req.params.id, auth));
  });

  /* 초대 링크 재발급 (방장만 · 기존 링크 즉시 무효) */
  app.post('/api/rooms/:id/invite/reissue', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '초대 링크는 방장만 다시 만들 수 있어요.');
    const code = cryptoSvc.randomInvite(10);
    db.run('UPDATE rooms SET invite_code = ?, invite_version = invite_version + 1 WHERE id = ?', [code, req.params.id]);
    broadcast(req.params.id, { type: 'invite_reissued' });
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
    res.json({ ok: true, inviteCode: code, inviteVersion: room.invite_version, room: publicRoom(room, true) });
  });

  /* 방 설정 (보관 기간·제목, 방장만) */
  app.patch('/api/rooms/:id', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '방 설정은 방장만 바꿀 수 있어요.');
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
    const body = req.body || {};
    let expiresDays = room.expires_days;
    if (body.expiresDays !== undefined) {
      const d = parseExpiresDays(body.expiresDays);
      if (d === null) return sendError(res, 400, 'bad_expires_days', '보관 기간은 1일 · 7일 · 30일 · 90일 또는 ♾ 계속 보관 중에서 골라 주세요.');
      expiresDays = d;
    }
    let title = room.title;
    if (body.title !== undefined) {
      const t = cleanText(body.title, 60);
      if (!t) return sendError(res, 400, 'bad_title', '방 제목을 적어 주세요.');
      title = t;
    }
    let meetingAutoReply = room.meeting_auto_reply === undefined || room.meeting_auto_reply === null ? 1 : room.meeting_auto_reply;
    if (body.meetingAutoReply !== undefined) {
      meetingAutoReply = (body.meetingAutoReply === true || body.meetingAutoReply === 1 || body.meetingAutoReply === '1') ? 1 : 0;
    }
    let coreMemo = room.core_memo || '';
    if (body.coreMemo !== undefined) {
      if (typeof body.coreMemo !== 'string') return sendError(res, 400, 'bad_core_memo', '핵심 메모는 글자로 적어 주세요.');
      if (body.coreMemo.length > MAX_CORE_MEMO) return sendError(res, 400, 'too_long', '핵심 메모는 ' + MAX_CORE_MEMO + '자 안으로 적어 주세요.');
      coreMemo = cleanText(body.coreMemo, MAX_CORE_MEMO);
    }
    db.run('UPDATE rooms SET expires_days = ?, title = ?, meeting_auto_reply = ?, core_memo = ? WHERE id = ?', [expiresDays, title, meetingAutoReply, coreMemo, req.params.id]);
    // 보관 기간 변경 → 그 방의 기존 메시지 만료 시각도 즉시 갱신
    //   ♾ 계속 보관(0): NULL 로 비워 과거 대화가 지워지지 않게 · 기간(n일): 지금부터 n일 뒤로
    if (expiresDays > 0) {
      db.run('UPDATE messages SET expires_at = ? WHERE room_id = ?', [now() + expiresDays * DAY_MS, req.params.id]);
    } else {
      db.run('UPDATE messages SET expires_at = NULL WHERE room_id = ?', [req.params.id]);
    }
    broadcastRoomUpdated(req.params.id);
    const updated = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
    res.json(Object.assign({}, buildState(req.params.id, auth), { room: publicRoom(updated, true) }));
  });

  /* 방 나가기 (일반 멤버 · 자기 토큰 무효화 + members 행 삭제 · 방장은 불가) */
  app.post('/api/rooms/:id/leave', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (auth.isOwner) {
      return sendError(res, 400, 'owner_cannot_leave', '방장은 나갈 수 없어요. 방을 정리하려면 [방 설정 → 방 없애기]를 이용해 주세요.');
    }
    const roomId = req.params.id;
    db.run('DELETE FROM members WHERE id = ? AND room_id = ?', [auth.memberId, roomId]);
    broadcast(roomId, { type: 'member_left', memberId: auth.memberId, name: auth.name });
    broadcastRoomUpdated(roomId);
    // 나가는 멤버의 접속 중인 WebSocket 정리 (4003 = left)
    const set = clients.get(roomId);
    if (set) {
      for (const ws of [...set]) {
        if (ws.meta && ws.meta.memberId === auth.memberId) {
          try { ws.close(4003, 'left'); } catch (e) { /* ignore */ }
        }
      }
    }
    res.json({ ok: true, left: true });
  });

  /* 방 삭제 (방장만 · 메시지·비서·암호화 키·업로드 파일 즉시 삭제) */
  app.delete('/api/rooms/:id', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '방은 방장만 없앨 수 있어요.');
    const { filesRemoved } = deleteRoomCompletely(req.params.id);
    res.json({ ok: true, deleted: true, filesRemoved });
  });

  /* 일반 메시지 (답장 인용 · 첨부 파일 포함 가능) */
  app.post('/api/rooms/:id/messages', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const rb = req.body || {};
    const body = cleanText(rb.body, 4000);
    // 첨부 파일 확인
    let attachment = null;
    if (rb.attachmentId !== undefined && rb.attachmentId !== null && rb.attachmentId !== '') {
      const f = db.get('SELECT * FROM files WHERE id = ? AND room_id = ?', [String(rb.attachmentId), req.params.id]);
      if (!f || f.message_id) return sendError(res, 400, 'bad_attachment', '첨부 파일을 찾을 수 없어요. 다시 올려 주세요.');
      attachment = publicFile(f);
    }
    if (!body && !attachment) return sendError(res, 400, 'empty_message', '보낼 내용을 적어 주세요.');
    if (String(rb.body || '').length > 4000) return sendError(res, 400, 'too_long', '메시지가 너무 길어요. 4000자 안으로 적어 주세요.');
    if (body) {
      const safety = checkSensitive(body);
      if (safety.blocked) {
        return sendError(res, 422, 'sensitive_blocked', '민감정보가 들어 있어 보내지 않았어요. ' + safety.reason, { safetyCode: safety.code, safetyLabel: safety.label });
      }
    }
    // 답장(인용) 대상 확인 — 같은 방 메시지여야 한다
    let replyToId = null;
    if (rb.replyToId !== undefined && rb.replyToId !== null && rb.replyToId !== '') {
      const target = db.get('SELECT id FROM messages WHERE id = ? AND room_id = ?', [String(rb.replyToId), req.params.id]);
      if (!target) return sendError(res, 400, 'bad_reply_target', '답장할 원문 메시지를 찾을 수 없어요.');
      replyToId = target.id;
    }
    const msg = insertMessage(req.params.id, { authorType: 'human', authorId: auth.memberId, authorName: auth.name, body, meta: { kind: 'chat' }, replyToId, attachment });
    if (!msg) return sendError(res, 404, 'room_not_found', '방을 찾을 수 없어요.');
    broadcast(req.params.id, { type: 'message', message: msg });
    // v3 — 사람 메시지마다 등록된 웹훅으로 알림 (실패해도 채팅방 정상 동작)
    fireWebhooks(req.params.id, 'message', {
      event: 'message',
      room: { id: req.params.id, title: (db.get('SELECT title FROM rooms WHERE id = ?', [req.params.id]) || {}).title || '' },
      message: {
        id: msg.id, authorType: 'human', authorName: auth.name, body: String(body || '').slice(0, 1000),
        replyToId: replyToId || null, attachmentName: attachment ? attachment.name : '', createdAt: msg.createdAt,
      },
    });
    // v3 — 회의 모드: 방장의 명확한 종료 표현 → 자동 종료 + 회의록 / 그 밖의 보스 발언 → AI 자동 호출
    let meetingEnding = false;
    let meetingAutoCalled = false;
    try {
      const roomNow = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
      if (roomNow && roomNow.meeting_active && auth.isOwner && body && meetingSvc.isMeetingEndCommand(body)) {
        const er = beginEndMeeting(req.params.id);
        meetingEnding = !!(er && er.ok);
      }
      if (!meetingEnding) {
        const mentionRes = handleMentions(req.params.id, msg, { name: auth.name, memberId: auth.memberId, isOwner: auth.isOwner });
        if (!(mentionRes && mentionRes.matched > 0)) {
          meetingAutoCalled = handleMeetingAutoReply(req.params.id, msg, { name: auth.name, memberId: auth.memberId, isOwner: auth.isOwner });
        }
      }
    } catch (e) { if (!silent) console.error('[biseotalk] meeting/message error:', cryptoSvc.scrubSecret(e && e.message, '')); }
    res.status(201).json({ ok: true, message: msg, meetingEnding, meetingAutoCalled });
  });

  /* 📡 실시간 전달 로그 조회 — 방 권한(requireAuth) 필요 · 최신순 최대 50건(기본 20건) · 본문/URL/토큰 없음 */
  app.get('/api/rooms/:id/delivery-logs', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const limit = Math.max(1, Math.min(DELIVERY_LOG_MAX_PER_ROOM, Math.floor(Number(req.query.limit) || DELIVERY_LOG_DEFAULT_LIMIT)));
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, logs: listDeliveryLogs(req.params.id, limit), limit, serverNow: now() });
  });

  /* 대화 검색 — 본문 · 작성자 · 첨부파일명 (현재 방 안에서만) */
  app.get('/api/rooms/:id/messages/search', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const q = cleanText(String(req.query.q || ''), 100);
    if (!q) return res.json({ ok: true, q: '', messages: [] });
    const needle = q.toLowerCase();
    const rows = db.all('SELECT * FROM messages WHERE room_id = ? ORDER BY rowid ASC', [req.params.id]);
    const all = attachReplyInfo(rows.map(serializeMessage));
    const matched = all.filter((m) => {
      if (String(m.body || '').toLowerCase().includes(needle)) return true;
      if (String(m.authorName || '').toLowerCase().includes(needle)) return true;
      if (m.attachment && String(m.attachment.name || '').toLowerCase().includes(needle)) return true;
      return false;
    }).slice(-100);
    res.json({ ok: true, q, messages: matched });
  });

  /* 📥 대화 내보내기 — 방 멤버·방장만 (다른 방 열쇠는 401) · .md / .txt 다운로드 */
  app.get('/api/rooms/:id/export', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const format = String(req.query.format || 'md').toLowerCase();
    if (format !== 'md' && format !== 'txt') return sendError(res, 400, 'bad_format', '내보내기 형식은 md 또는 txt 중에서 골라 주세요.');
    const out = buildRoomExport(req.params.id, format);
    if (!out) return sendError(res, 404, 'room_not_found', '방을 찾을 수 없어요. 링크를 다시 확인해 주세요.');
    const fname = exportFileName(out.room, format, out.exportedAt);
    res.setHeader('Content-Type', format === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="' + fname.ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(fname.korean));
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.send(out.text);
  });

  /* ── v5 P1: 할 일 보드 API (방 멤버/방장 인증 · 타 방 격리) ─────────── */
  app.get('/api/rooms/:id/todos', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    res.json({ ok: true, todos: listTodos(req.params.id) });
  });

  app.post('/api/rooms/:id/todos', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const body = req.body || {};
    if (typeof body.title !== 'string' || !cleanText(body.title)) return sendError(res, 400, 'title_required', '할 일 내용을 적어 주세요.');
    if (body.title.length > MAX_TODO_TITLE) return sendError(res, 400, 'too_long', '할 일은 ' + MAX_TODO_TITLE + '자 안으로 적어 주세요.');
    const title = cleanText(body.title, MAX_TODO_TITLE);
    let assignee = '';
    if (body.assignee !== undefined && body.assignee !== null) {
      if (typeof body.assignee !== 'string') return sendError(res, 400, 'bad_assignee', '담당자는 글자로 적어 주세요.');
      if (body.assignee.length > MAX_TODO_ASSIGNEE) return sendError(res, 400, 'too_long', '담당자는 ' + MAX_TODO_ASSIGNEE + '자 안으로 적어 주세요.');
      assignee = cleanText(body.assignee, MAX_TODO_ASSIGNEE);
    }
    const rawDue = body.dueDate !== undefined ? body.dueDate : body.due_date;
    let dueDate = '';
    if (rawDue !== undefined && rawDue !== null && rawDue !== '') {
      if (typeof rawDue !== 'string') return sendError(res, 400, 'bad_due_date', '기한은 YYYY-MM-DD 형식으로 적어 주세요.');
      const d = rawDue.trim();
      if (d.length > MAX_TODO_DUE || !isValidDueDate(d)) return sendError(res, 400, 'bad_due_date', '기한은 YYYY-MM-DD 형식(예: 2027-01-05)으로 적어 주세요.');
      dueDate = d;
    }
    let sourceMsgId = null;
    if (body.sourceMsgId !== undefined && body.sourceMsgId !== null && body.sourceMsgId !== '') {
      const src = db.get('SELECT id FROM messages WHERE id = ? AND room_id = ?', [String(body.sourceMsgId), req.params.id]);
      if (!src) return sendError(res, 400, 'bad_source_msg', '할 일을 가져올 메시지를 찾을 수 없어요.');
      sourceMsgId = src.id;
    }
    const cnt = db.get('SELECT COUNT(*) AS n FROM room_todos WHERE room_id = ?', [req.params.id]);
    if (cnt && cnt.n >= MAX_TODOS_PER_ROOM) return sendError(res, 400, 'too_many_todos', '할 일이 너무 많아요. (방당 최대 ' + MAX_TODOS_PER_ROOM + '개)');
    const done = (body.done === true || body.done === 1 || body.done === '1') ? 1 : 0;
    const id = cryptoSvc.randomId('td', 6);
    const t = now();
    db.run('INSERT INTO room_todos (id, room_id, title, assignee, due_date, done, source_msg_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [id, req.params.id, title, assignee, dueDate, done, sourceMsgId, t, t]);
    broadcastTodos(req.params.id);
    const row = db.get('SELECT * FROM room_todos WHERE id = ?', [id]);
    res.status(201).json({ ok: true, todo: serializeTodo(row), todos: listTodos(req.params.id) });
  });

  /* 회의록 메시지 → 할 일 보드로 한 번에 담기 (중복 제목은 건너뜀) */
  app.post('/api/rooms/:id/todos/import', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const mid = String((req.body && req.body.messageId) || '').trim();
    if (!mid) return sendError(res, 400, 'bad_message', '회의록 메시지를 골라 주세요.');
    const m = db.get('SELECT * FROM messages WHERE id = ? AND room_id = ?', [mid, req.params.id]);
    if (!m) return sendError(res, 404, 'message_not_found', '메시지를 찾을 수 없어요.');
    const items = meetingSvc.parseActionItems(m.body);
    if (!items.length) return res.json({ ok: true, added: 0, skipped: 0, items: 0, todos: listTodos(req.params.id) });
    const r = addTodosFromItems(req.params.id, items, m.id);
    res.json({ ok: true, added: r.added, skipped: r.skipped, items: items.length, todos: listTodos(req.params.id) });
  });

  app.patch('/api/rooms/:id/todos/:tid', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const todo = db.get('SELECT * FROM room_todos WHERE id = ? AND room_id = ?', [req.params.tid, req.params.id]);
    if (!todo) return sendError(res, 404, 'todo_not_found', '할 일을 찾을 수 없어요.');
    const body = req.body || {};
    let title = todo.title;
    if (body.title !== undefined) {
      if (typeof body.title !== 'string' || !cleanText(body.title)) return sendError(res, 400, 'title_required', '할 일 내용을 적어 주세요.');
      if (body.title.length > MAX_TODO_TITLE) return sendError(res, 400, 'too_long', '할 일은 ' + MAX_TODO_TITLE + '자 안으로 적어 주세요.');
      title = cleanText(body.title, MAX_TODO_TITLE);
    }
    let assignee = todo.assignee || '';
    if (body.assignee !== undefined) {
      if (body.assignee === null) assignee = '';
      else {
        if (typeof body.assignee !== 'string') return sendError(res, 400, 'bad_assignee', '담당자는 글자로 적어 주세요.');
        if (body.assignee.length > MAX_TODO_ASSIGNEE) return sendError(res, 400, 'too_long', '담당자는 ' + MAX_TODO_ASSIGNEE + '자 안으로 적어 주세요.');
        assignee = cleanText(body.assignee, MAX_TODO_ASSIGNEE);
      }
    }
    let dueDate = todo.due_date || '';
    const rawDue = body.dueDate !== undefined ? body.dueDate : body.due_date;
    if (rawDue !== undefined) {
      if (rawDue === null || rawDue === '') dueDate = '';
      else {
        if (typeof rawDue !== 'string') return sendError(res, 400, 'bad_due_date', '기한은 YYYY-MM-DD 형식으로 적어 주세요.');
        const d = rawDue.trim();
        if (d.length > MAX_TODO_DUE || !isValidDueDate(d)) return sendError(res, 400, 'bad_due_date', '기한은 YYYY-MM-DD 형식(예: 2027-01-05)으로 적어 주세요.');
        dueDate = d;
      }
    }
    let done = todo.done ? 1 : 0;
    if (body.done !== undefined) done = (body.done === true || body.done === 1 || body.done === '1') ? 1 : 0;
    db.run('UPDATE room_todos SET title = ?, assignee = ?, due_date = ?, done = ?, updated_at = ? WHERE id = ? AND room_id = ?',
      [title, assignee, dueDate, done, now(), todo.id, req.params.id]);
    broadcastTodos(req.params.id);
    const updated = db.get('SELECT * FROM room_todos WHERE id = ?', [todo.id]);
    res.json({ ok: true, todo: serializeTodo(updated), todos: listTodos(req.params.id) });
  });

  app.delete('/api/rooms/:id/todos/:tid', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const todo = db.get('SELECT * FROM room_todos WHERE id = ? AND room_id = ?', [req.params.tid, req.params.id]);
    if (!todo) return sendError(res, 404, 'todo_not_found', '할 일을 찾을 수 없어요.');
    db.run('DELETE FROM room_todos WHERE id = ? AND room_id = ?', [todo.id, req.params.id]);
    broadcastTodos(req.params.id);
    res.json({ ok: true, deleted: true, todos: listTodos(req.params.id) });
  });

  /* ── 사진·파일 첨부: 업로드 (방 멤버/방장 · 최대 10MB · 확장자/MIME 화이트리스트) ── */
  app.post('/api/rooms/:id/upload', (req, res, next) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    req.biseoAuth = auth;
    next();
  }, express.raw({ type: '*/*', limit: MAX_FILE_SIZE }), (req, res) => {
    let rawMime = String(req.headers['x-file-mime'] || '');
    try { rawMime = decodeURIComponent(rawMime); } catch (e) { /* 원문 사용 */ }
    rawMime = rawMime.trim().toLowerCase().split(';')[0];
    const name = safeUploadName(req.headers['x-file-name'] || 'file');
    const ext = extOf(name);
    if (BLOCKED_FILE_EXTS.includes(ext)) {
      return sendError(res, 400, 'blocked_file_type', '실행·스크립트 파일(.exe .bat .sh .js .html .svg 등)은 올릴 수 없어요.');
    }
    const spec = FILE_TYPES[ext];
    if (!spec) {
      return sendError(res, 400, 'bad_file_type', '사진(png·jpg·jpeg·webp·gif)과 문서(pdf·txt·md·csv·json·xlsx·docx·hwp)만 올릴 수 있어요.');
    }
    // MIME 화이트리스트: 비어 있거나 일반 바이너리면 허용, 선언된 MIME 이 위험/불일치면 거부
    if (rawMime && rawMime !== 'application/octet-stream') {
      const allowedMimes = [spec.mime.split(';')[0], spec.kind === 'image' ? spec.mime : 'application/octet-stream'];
      const genericOk = ['application/octet-stream', 'binary/octet-stream'].includes(rawMime);
      if (!allowedMimes.includes(rawMime) && !genericOk) {
        return sendError(res, 400, 'bad_file_type', '파일 내용과 확장자가 맞지 않아요.');
      }
    }
    const buf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    if (!buf.length) return sendError(res, 400, 'empty_file', '빈 파일은 올릴 수 없어요.');
    if (buf.length > MAX_FILE_SIZE) return sendError(res, 413, 'too_large', '파일이 너무 커요. 최대 10MB까지 올릴 수 있어요.');
    const fileId = cryptoSvc.randomId('f', 10);
    const diskName = fileId + '.' + ext; // 랜덤 파일명 — 원본 이름은 DB 에만 저장
    try {
      fs.writeFileSync(path.join(uploadsDir, diskName), buf);
    } catch (e) {
      return sendError(res, 500, 'save_failed', '파일을 저장하지 못했어요. 잠시 뒤 다시 시도해 주세요.');
    }
    const t = now();
    db.run('INSERT INTO files (id, room_id, message_id, name, mime, size, disk_name, kind, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [fileId, req.params.id, null, name, spec.mime, buf.length, diskName, spec.kind, t]);
    const row = db.get('SELECT * FROM files WHERE id = ?', [fileId]);
    res.status(201).json({ ok: true, file: publicFile(row) });
  });

  /* 첨부 파일 내려받기 (방 멤버/방장 인증 필수 · nosniff) */
  app.get('/api/rooms/:id/files/:fid', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const f = db.get('SELECT * FROM files WHERE id = ? AND room_id = ?', [req.params.fid, req.params.id]);
    if (!f) return sendError(res, 404, 'file_not_found', '파일을 찾을 수 없어요.');
    const fp = path.join(uploadsDir, path.basename(f.disk_name));
    if (!fs.existsSync(fp)) return sendError(res, 404, 'file_not_found', '파일이 삭제됐어요.');
    res.setHeader('Content-Type', f.mime || 'application/octet-stream');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Length', String(f.size));
    res.setHeader('Cache-Control', 'private, max-age=60');
    const asciiName = String(f.name).replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '');
    res.setHeader('Content-Disposition', (f.kind === 'image' ? 'inline' : 'attachment') + '; filename="' + asciiName + '"; filename*=UTF-8\'\'' + encodeURIComponent(f.name));
    fs.createReadStream(fp).pipe(res);
  });

  /* 복붙 중계 — 키 없이 다른 AI의 답을 AI 이름 배지로 올리기 */
  app.post('/api/rooms/:id/relay', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
    const body = cleanText(req.body && req.body.body, 4000);
    if (!body) return sendError(res, 400, 'empty_message', 'AI가 답한 내용을 붙여넣어 주세요.');
    const safety = checkSensitive(body);
    if (safety.blocked) {
      return sendError(res, 422, 'sensitive_blocked', '민감정보가 들어 있어 올리지 않았어요. ' + safety.reason, { safetyCode: safety.code, safetyLabel: safety.label });
    }
    let name = '';
    let provider = 'manual';
    let assistantId = null;
    const aid = req.body && typeof req.body.assistantId === 'string' ? req.body.assistantId : '';
    if (aid) {
      const a = db.get('SELECT * FROM assistants WHERE id = ? AND room_id = ?', [aid, req.params.id]);
      if (!a) return sendError(res, 400, 'bad_assistant', '그 AI 비서를 찾을 수 없어요.');
      name = a.name;
      provider = a.provider;
      assistantId = a.id;
    } else {
      name = cleanText(req.body && req.body.assistantName, 20);
      if (!name) return sendError(res, 400, 'bad_assistant_name', 'AI 이름을 적어 주세요. (예: 챗GPT)');
    }
    const msg = insertMessage(req.params.id, {
      authorType: 'ai', authorId: assistantId, authorName: name, body,
      meta: { kind: 'relay', provider, relay: true },
    });
    if (!msg || !room) return sendError(res, 404, 'room_not_found', '방을 찾을 수 없어요.');
    broadcast(req.params.id, { type: 'message', message: msg });
    res.status(201).json({ ok: true, message: msg });
  });

  /* AI 비서 초대 (방장만) */
  app.post('/api/rooms/:id/assistants', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', 'AI 비서 초대는 방장만 할 수 있어요.');
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
    const body = req.body || {};
    const provider = String(body.provider || '');
    if (!['gemini', 'openai', 'claude', 'manual', 'default'].includes(provider)) return sendError(res, 400, 'bad_provider', 'AI 공급자를 골라 주세요.');
    if (provider === 'default') {
      // 기본 무료 맛보기 AI 슬롯 — .env 에 DEFAULT_AI_API_KEY 가 있을 때만 켜진다 (가짜 응답 없음)
      if (!defaultAiEnabled) return sendError(res, 403, 'default_ai_not_configured', '맛보기 AI는 아직 설정 대기 중이에요. [내 API 키]로 직접 연결하거나 외부 비서를 초대해 주세요.');
      const already = db.get("SELECT id FROM assistants WHERE room_id = ? AND provider = 'default'", [req.params.id]);
      if (already) return sendError(res, 409, 'default_ai_already', '이 방에는 맛보기 AI가 이미 있어요. 방마다 1개만 추가할 수 있어요.');
    }
    const pdef = ai.PROVIDERS[provider];
    const defaultDisplayName = provider === 'default' ? '맛보기 AI' : (pdef ? pdef.defaultName : 'AI');
    const name = cleanText(body.name, 20) || defaultDisplayName;
    const roleDesc = cleanText(body.roleDesc, 100);
    const dup = db.all('SELECT name FROM assistants WHERE room_id = ?', [req.params.id]).some((a) => a.name === name);
    if (dup) return sendError(res, 409, 'duplicate_assistant', "'" + name + "' 이름의 AI가 이미 있어요. 다른 이름을 써 주세요.");
    let apiKeyEnc = null;
    let keyHint = '';
    if (provider !== 'manual' && provider !== 'default') {
      const apiKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
      if (apiKey.length < 10) return sendError(res, 400, 'missing_api_key', 'API 키를 붙여넣어 주세요.');
      if (/\s/.test(apiKey)) return sendError(res, 400, 'bad_api_key', 'API 키에 공백이 있어요. 다시 복사해 주세요.');
      apiKeyEnc = cryptoSvc.encrypt(apiKey, masterKey);
      keyHint = cryptoSvc.maskKeyHint(apiKey);
    }
    const id = cryptoSvc.randomId('a', 6);
    db.run('INSERT INTO assistants (id, room_id, name, provider, role_desc, api_key_enc, key_hint, created_at) VALUES (?,?,?,?,?,?,?,?)',
      [id, req.params.id, name, provider, roleDesc, apiKeyEnc, keyHint, now()]);
    broadcastRoomUpdated(req.params.id);
    const row = db.get('SELECT * FROM assistants WHERE id = ?', [id]);
    res.status(201).json({ ok: true, assistant: serializeAssistant(row, room) });
  });

  /* AI 비서 역할 설명 수정 (방장만) — 이름·키·연결은 그대로, 역할 설명만 바꾼다 */
  app.patch('/api/rooms/:id/assistants/:aid', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', 'AI 비서 관리는 방장만 할 수 있어요.');
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
    const a = db.get('SELECT * FROM assistants WHERE id = ? AND room_id = ?', [req.params.aid, req.params.id]);
    if (!a) return sendError(res, 404, 'assistant_not_found', 'AI 비서를 찾을 수 없어요.');
    const body = req.body || {};
    const roleDesc = body.roleDesc !== undefined ? cleanText(body.roleDesc, 100) : (a.role_desc || '');
    db.run('UPDATE assistants SET role_desc = ? WHERE id = ?', [roleDesc, a.id]);
    broadcastRoomUpdated(req.params.id);
    const updated = db.get('SELECT * FROM assistants WHERE id = ?', [a.id]);
    res.json({ ok: true, assistant: serializeAssistant(updated, room) });
  });

  /* AI 비서 삭제 (방장만) */
  app.delete('/api/rooms/:id/assistants/:aid', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', 'AI 비서 관리는 방장만 할 수 있어요.');
    const a = db.get('SELECT * FROM assistants WHERE id = ? AND room_id = ?', [req.params.aid, req.params.id]);
    if (!a) return sendError(res, 404, 'assistant_not_found', 'AI 비서를 찾을 수 없어요.');
    db.run('DELETE FROM assistants WHERE id = ?', [a.id]);
    db.run('UPDATE rooms SET team_lead_id = NULL WHERE id = ? AND team_lead_id = ?', [req.params.id, a.id]);
    broadcastRoomUpdated(req.params.id);
    res.json({ ok: true, deleted: true });
  });

  /* 팀장 AI 지정/해제 (방장만) */
  app.post('/api/rooms/:id/team-lead', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '팀장은 방장만 정할 수 있어요.');
    const assistantId = req.body ? req.body.assistantId : null;
    if (assistantId) {
      const a = db.get('SELECT * FROM assistants WHERE id = ? AND room_id = ?', [assistantId, req.params.id]);
      if (!a) return sendError(res, 404, 'assistant_not_found', 'AI 비서를 찾을 수 없어요.');
      if (a.provider === 'manual' || !a.api_key_enc) return sendError(res, 400, 'team_lead_needs_key', '팀장은 API 키를 연결한 AI만 맡을 수 있어요. (복붙 중계 AI는 팀장이 될 수 없어요)');
      db.run('UPDATE rooms SET team_lead_id = ? WHERE id = ?', [a.id, req.params.id]);
    } else {
      db.run('UPDATE rooms SET team_lead_id = NULL WHERE id = ?', [req.params.id]);
    }
    broadcastRoomUpdated(req.params.id);
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
    res.json(Object.assign({}, buildState(req.params.id, auth), { room: publicRoom(room, true) }));
  });

  /* 다 같이 정리해 줘 — 팀장 AI 교통정리 시작 */
  app.post('/api/rooms/:id/orchestrate', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const prompt = cleanText(req.body && req.body.prompt, 1000) || '지금까지의 대화를 다 함께 정리해 주세요.';
    const safety = checkSensitive(prompt);
    if (safety.blocked) return sendError(res, 422, 'sensitive_blocked', '민감정보가 들어 있어 보내지 않았어요. ' + safety.reason, { safetyCode: safety.code });
    const r = startOrchestration(req.params.id, { prompt, triggerName: auth.name });
    if (r.error === 'no_team_lead') return sendError(res, 400, 'no_team_lead', '먼저 API 키를 연결한 AI 한 명을 👑 팀장으로 지정해 주세요.');
    if (r.error === 'busy') return sendError(res, 409, 'busy', '지금 AI가 답을 쓰고 있어요. 잠시 뒤 다시 눌러 주세요.');
    if (r.error) return sendError(res, 404, 'room_not_found', '방을 찾을 수 없어요.');
    res.status(202).json({ ok: true, started: true, planned: r.planned, orchestrationId: r.orchestrationId });
  });

  /* ── 2단계: 외부 AI 비서 관리 (방장만 · 토큰은 만들 때 1회만 반환) ── */
  app.get('/api/rooms/:id/external-bots', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '외부 비서 관리는 방장만 할 수 있어요.');
    res.json({ ok: true, bots: listExternalBots(req.params.id, true), endpointUrl: publicBaseUrl(req) + '/api/mcp' });
  });

  app.post('/api/rooms/:id/external-bots', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '외부 비서 초대는 방장만 할 수 있어요.');
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
    const body = req.body || {};
    const preset = externalSvc.normalizePreset(body.preset);
    const name = cleanText(body.name, 20) || externalSvc.defaultNameFor(preset);
    const role = cleanText(body.role, 100);
    const permission = externalSvc.normalizePermission(body.permission);
    const nameTaken = db.all('SELECT name FROM assistants WHERE room_id = ?', [req.params.id]).some((a) => a.name === name)
      || db.all('SELECT name FROM external_bots WHERE room_id = ?', [req.params.id]).some((b) => b.name === name);
    if (nameTaken) return sendError(res, 409, 'duplicate_assistant', "'" + name + "' 이름의 비서가 이미 있어요. 다른 이름을 써 주세요.");
    // v3 — 선택: 알림 받을 웹훅 주소 (https:// 공개 주소만 · 서명 비밀값은 AES-256-GCM 으로만 저장·미노출)
    let webhookUrl = '';
    let webhookSecretEnc = null;
    if (body.webhookUrl !== undefined && body.webhookUrl !== null && String(body.webhookUrl).trim() !== '') {
      const wv = validateExternalWebhookInput(String(body.webhookUrl));
      if (!wv.ok) return sendError(res, 400, wv.code, wv.message);
      webhookUrl = wv.url;
      const sec = typeof body.webhookSecret === 'string' ? body.webhookSecret.trim() : '';
      if (sec && (sec.length < 8 || sec.length > 128)) return sendError(res, 400, 'bad_webhook_secret', '웹훅 서명 비밀값은 8~128자로 정해 주세요.');
      webhookSecretEnc = cryptoSvc.encrypt(sec || cryptoSvc.randomToken('whs_', 24), masterKey);
    }
    const token = cryptoSvc.randomToken('b_', 32); // 256비트 랜덤 — 응답에만 1회 반환, DB에는 해시만
    const id = cryptoSvc.randomId('x', 6);
    db.run('INSERT INTO external_bots (id, room_id, name, preset, role, permission, token_hash, enabled, last_seen_at, created_at, webhook_url, webhook_secret_enc) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, req.params.id, name, preset, role, permission, cryptoSvc.sha256(token), 1, null, now(), webhookUrl || null, webhookSecretEnc]);
    broadcastRoomUpdated(req.params.id);
    const row = db.get('SELECT * FROM external_bots WHERE id = ?', [id]);
    const baseUrl = publicBaseUrl(req);
    res.status(201).json({
      ok: true,
      bot: Object.assign(externalSvc.publicBot(row), { webhookUrl: row.webhook_url || '' }),
      token,
      endpointUrl: baseUrl + '/api/mcp',
      restUrl: baseUrl + '/api/ext/room',
      inviteText: externalSvc.buildInviteText({ bot: row, token, room, baseUrl }),
    });
  });

  app.patch('/api/rooms/:id/external-bots/:bid', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '외부 비서 관리는 방장만 할 수 있어요.');
    const bot = db.get('SELECT * FROM external_bots WHERE id = ? AND room_id = ?', [req.params.bid, req.params.id]);
    if (!bot) return sendError(res, 404, 'bot_not_found', '외부 비서를 찾을 수 없어요.');
    const body = req.body || {};
    let enabled = bot.enabled;
    if (body.enabled !== undefined) enabled = (body.enabled === true || body.enabled === 1 || body.enabled === '1') ? 1 : 0;
    let permission = bot.permission;
    if (body.permission !== undefined) {
      if (!externalSvc.PERMISSIONS.includes(body.permission)) return sendError(res, 400, 'bad_permission', "권한은 'read'(읽기만) 또는 'read_write'(읽고 쓰기) 중에서 골라 주세요.");
      permission = body.permission;
    }
    let role = bot.role;
    if (body.role !== undefined) role = cleanText(body.role, 100);
    // v3 — 웹훅 주소 설정/해제 · 서명 비밀값(사용자 지정 또는 자동 생성) 암호화 저장
    let webhookUrl = bot.webhook_url || '';
    let webhookSecretEnc = bot.webhook_secret_enc || null;
    if (body.webhookUrl !== undefined) {
      const raw = body.webhookUrl === null ? '' : String(body.webhookUrl).trim();
      if (!raw) {
        webhookUrl = '';
        webhookSecretEnc = null;
      } else {
        const wv = validateExternalWebhookInput(raw);
        if (!wv.ok) return sendError(res, 400, wv.code, wv.message);
        webhookUrl = wv.url;
        if (!webhookSecretEnc) webhookSecretEnc = cryptoSvc.encrypt(cryptoSvc.randomToken('whs_', 24), masterKey);
      }
    }
    if (body.webhookSecret !== undefined) {
      const sec = body.webhookSecret === null ? '' : String(body.webhookSecret).trim();
      if (sec) {
        if (sec.length < 8 || sec.length > 128) return sendError(res, 400, 'bad_webhook_secret', '웹훅 서명 비밀값은 8~128자로 정해 주세요.');
        if (!webhookUrl) return sendError(res, 400, 'webhook_url_required', '웹훅 주소를 먼저 정해 주세요.');
        webhookSecretEnc = cryptoSvc.encrypt(sec, masterKey);
      }
    }
    db.run('UPDATE external_bots SET enabled = ?, permission = ?, role = ?, webhook_url = ?, webhook_secret_enc = ? WHERE id = ?', [enabled, permission, role, webhookUrl || null, webhookSecretEnc, bot.id]);
    broadcastRoomUpdated(req.params.id);
    const updated = db.get('SELECT * FROM external_bots WHERE id = ?', [bot.id]);
    res.json({ ok: true, bot: Object.assign(externalSvc.publicBot(updated), { webhookUrl: updated.webhook_url || '' }) });
  });

  app.delete('/api/rooms/:id/external-bots/:bid', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '외부 비서 관리는 방장만 할 수 있어요.');
    const bot = db.get('SELECT * FROM external_bots WHERE id = ? AND room_id = ?', [req.params.bid, req.params.id]);
    if (!bot) return sendError(res, 404, 'bot_not_found', '외부 비서를 찾을 수 없어요.');
    db.run('DELETE FROM external_bots WHERE id = ?', [bot.id]);
    broadcastRoomUpdated(req.params.id);
    res.json({ ok: true, deleted: true });
  });

  /* ── 5: 읽기 전용 회의록 공유 카드 (방장 전용 생성·취소 · 공개 읽기 /s/:shareId) ──
     공유 카드에는 방 열쇠(k=)·초대 코드·봇 토큰·다른 방 원문 없이 그 회의록 스냅샷만 담는다. */
  function createShareForMessage(req, res, roomId, auth, msgId) {
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '회의록 공유 카드는 방장만 만들 수 있어요.');
    const msg = db.get('SELECT * FROM messages WHERE id = ? AND room_id = ?', [String(msgId || ''), roomId]);
    if (!msg) return sendError(res, 404, 'message_not_found', '공유할 회의록을 찾을 수 없어요.');
    const meta = jsonSafeParse(msg.meta, {});
    if (meta.kind !== 'meeting_summary') return sendError(res, 400, 'not_shareable', '회의록 메시지만 공유 카드로 만들 수 있어요.');
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return sendError(res, 404, 'room_not_found', '방을 찾을 수 없어요.');
    const existing = db.get('SELECT * FROM shared_summaries WHERE room_id = ? AND message_id = ?', [roomId, msg.id]);
    if (existing) {
      return res.status(200).json({ ok: true, reused: true, share: extractShareBody(existing), url: publicBaseUrl(req) + '/s/' + existing.share_id });
    }
    const shareId = cryptoSvc.randomToken('', 16); // 128비트 랜덤 base64url
    db.run('INSERT INTO shared_summaries (share_id, room_id, room_title, message_id, body, created_at, created_by_role) VALUES (?,?,?,?,?,?,?)',
      [shareId, roomId, room.title, msg.id, String(msg.body || ''), now(), auth.isOwner ? 'owner' : 'member']);
    const row = db.get('SELECT * FROM shared_summaries WHERE share_id = ?', [shareId]);
    res.status(201).json({ ok: true, reused: false, share: extractShareBody(row), url: publicBaseUrl(req) + '/s/' + shareId });
  }

  app.post('/api/rooms/:id/messages/:msgId/share', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    createShareForMessage(req, res, req.params.id, auth, req.params.msgId);
  });

  app.post('/api/rooms/:id/shares', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    createShareForMessage(req, res, req.params.id, auth, req.body && (req.body.messageId || req.body.msgId));
  });

  app.get('/api/rooms/:id/shares', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '공유 목록은 방장만 볼 수 있어요.');
    res.json({ ok: true, shares: listShares(req.params.id) });
  });

  app.delete('/api/rooms/:id/shares/:shareId', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '공유 취소는 방장만 할 수 있어요.');
    const row = db.get('SELECT * FROM shared_summaries WHERE share_id = ? AND room_id = ?', [String(req.params.shareId), req.params.id]);
    if (!row) return sendError(res, 404, 'share_not_found', '공유 카드를 찾을 수 없어요.');
    db.run('DELETE FROM shared_summaries WHERE share_id = ?', [row.share_id]);
    res.json({ ok: true, revoked: true, shareId: row.share_id });
  });

  /* 공개 읽기 전용 공유 API — 인증 없이 shareId 를 아는 사람만 · 비밀값 0 */
  app.get('/api/shares/:shareId', (req, res) => {
    const row = db.get('SELECT * FROM shared_summaries WHERE share_id = ?', [String(req.params.shareId || '')]);
    if (!row) return sendError(res, 404, 'share_not_found', '공유 카드를 찾을 수 없어요.');
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, share: publicShareView(row) });
  });

  /* ── 외부 비서 전용 REST (Bearer 방 열쇠 — 다른 방 접근 불가) ──────── */
  app.get('/api/ext/room', (req, res) => {
    const ext = resolveExternalBot(req);
    if (!ext.bot) return extUnauthorized(res, ext);
    const messages = getExternalMessages(ext.room.id, req.query.after, req.query.limit);
    res.json({
      ok: true,
      room: externalRoomInfo(ext.room),
      bot: externalSvc.publicBot(ext.bot),
      messages,
      todos: listTodos(ext.room.id),
      latestSeq: messages.length ? messages[messages.length - 1].seq : null,
      serverNow: now(),
    });
  });

  app.post('/api/ext/messages', (req, res) => {
    const ext = resolveExternalBot(req);
    if (!ext.bot) return extUnauthorized(res, ext);
    const bot = ext.bot;
    if (bot.permission !== 'read_write') return sendError(res, 403, 'read_only', '이 외부 비서는 읽기만 할 수 있어요. 방장이 권한을 바꾸면 답을 쓸 수 있어요.');
    const raw = req.body && req.body.body !== undefined ? req.body.body : (req.body && req.body.text);
    if (typeof raw === 'string' && raw.length > 4000) return sendError(res, 400, 'too_long', '메시지가 너무 길어요. 4000자 안으로 적어 주세요.');
    const body = cleanText(raw, 4000);
    if (!body) return sendError(res, 400, 'empty_message', '보낼 내용을 적어 주세요.');
    const safety = checkSensitive(body);
    if (safety.blocked) return sendError(res, 422, 'sensitive_blocked', '민감정보가 들어 있어 보내지 않았어요. ' + safety.reason, { safetyCode: safety.code, safetyLabel: safety.label });
    const msg = postExternalMessage(bot, body);
    if (!msg) return sendError(res, 404, 'room_not_found', '방을 찾을 수 없어요.');
    res.status(201).json({ ok: true, message: msg });
  });

  /* ── 4: P2 외부 봇 실시간 이벤트 스트림 (SSE · GET /api/ext/stream) ──
     같은 방 열쇠(Bearer b_… / x-api-key / ?token=…) 인증 · 읽기 권한 이상만
     · ?after=<seq> 또는 Last-Event-ID 헤더로 놓친 메시지 재전송 (최근 최대 100건)
     · 25초마다 event: ping + : keepalive 하트비트 · 새 메시지는 id: <seq> 로 실시간 */
  app.get('/api/ext/stream', (req, res) => {
    const ext = resolveExternalBot(req);
    if (!ext.bot) return extUnauthorized(res, ext);
    if (ext.bot.permission !== 'read' && ext.bot.permission !== 'read_write') return extUnauthorized(res, ext);
    const roomId = ext.room.id;
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    const lastRow = db.get('SELECT seq FROM messages WHERE room_id = ? ORDER BY seq DESC LIMIT 1', [roomId]);
    const latestSeq = lastRow && lastRow.seq !== null && lastRow.seq !== undefined ? Number(lastRow.seq) : 0;
    sseSend(res, 'retry: 3000\n\n');
    sseSend(res, 'event: hello\ndata: ' + JSON.stringify({
      ok: true, type: 'hello', room: externalRoomInfo(ext.room), bot: externalSvc.publicBot(ext.bot), latestSeq, heartbeatMs: extStreamHeartbeatMs,
    }) + '\n\n');

    // 재개 지점: ?after=<seq> 우선, 없으면 Last-Event-ID 헤더
    const rawAfter = req.query && req.query.after !== undefined && req.query.after !== null && String(req.query.after).trim() !== ''
      ? String(req.query.after).trim()
      : String(req.headers['last-event-id'] !== undefined ? req.headers['last-event-id'] : '').trim();
    if (rawAfter !== '' && /^\d+$/.test(rawAfter)) {
      const afterSeq = Number(rawAfter);
      const missed = db.all('SELECT * FROM messages WHERE room_id = ? AND seq > ? ORDER BY seq DESC LIMIT ?', [roomId, afterSeq, EXT_STREAM_REPLAY_MAX]);
      missed.reverse();
      for (const r of missed) {
        const m = serializeMessage(r);
        if (m.replyToId) m.replyTo = replyInfoFor(roomId, m.replyToId);
        sseSend(res, sseMessageChunk(m));
      }
    }

    const client = { res, botId: ext.bot.id, botName: ext.bot.name, heartbeat: null };
    if (!extStreams.has(roomId)) extStreams.set(roomId, new Set());
    extStreams.get(roomId).add(client);

    client.heartbeat = setInterval(() => {
      if (res.writableEnded) return;
      const cur = db.get('SELECT seq FROM messages WHERE room_id = ? ORDER BY seq DESC LIMIT 1', [roomId]);
      const ls = cur && cur.seq !== null && cur.seq !== undefined ? Number(cur.seq) : 0;
      sseSend(res, ': keepalive\nevent: ping\ndata: ' + JSON.stringify({ type: 'ping', t: now(), latestSeq: ls }) + '\n\n');
    }, extStreamHeartbeatMs);
    if (client.heartbeat.unref) client.heartbeat.unref();

    const cleanup = () => {
      if (client.heartbeat) { clearInterval(client.heartbeat); client.heartbeat = null; }
      const set = extStreams.get(roomId);
      if (set) {
        set.delete(client);
        if (!set.size) extStreams.delete(roomId);
      }
      try { if (!res.writableEnded) res.end(); } catch (e) { /* ignore */ }
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    res.on('error', cleanup);
  });

  /* ── 외부 비서용 경량 MCP (JSON-RPC 2.0 · Streamable HTTP · POST /api/mcp) ── */
  const MCP_PROTOCOL_VERSION = '2025-03-26';
  function mcpErrorBody(id, code, message) {
    return { jsonrpc: '2.0', id: id === undefined ? null : id, error: { code, message } };
  }
  function mcpToolResult(payload, isError) {
    const text = typeof payload === 'string' ? payload : JSON.stringify(payload, null, 2);
    const out = { content: [{ type: 'text', text }] };
    if (isError) out.isError = true;
    else if (payload && typeof payload === 'object') out.structuredContent = payload;
    return out;
  }
  function handleMcpMessage(msg, ctx) {
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
      return { status: 400, body: mcpErrorBody(msg && msg.id !== undefined ? msg.id : null, -32600, '올바른 JSON-RPC 2.0 요청이 아니에요.') };
    }
    const isNotification = msg.id === undefined;
    const id = isNotification ? null : msg.id;
    const params = msg.params && typeof msg.params === 'object' ? msg.params : {};
    const bot = ctx.bot, room = ctx.room;
    let result;
    if (msg.method === 'initialize') {
      const pv = typeof params.protocolVersion === 'string' && params.protocolVersion ? params.protocolVersion : MCP_PROTOCOL_VERSION;
      result = {
        protocolVersion: pv,
        capabilities: { tools: {} },
        serverInfo: { name: 'biseotalk', version: VERSION },
        instructions: '비서톡 방 "' + room.title + '"의 외부 비서 \'' + bot.name + '\'입니다. ' + (bot.role ? '역할: ' + bot.role + '. ' : '') + 'read_room_messages 로 방 대화를 읽고, ' + (bot.permission === 'read_write' ? 'send_room_message 로 답을 남길 수 있어요.' : '지금은 읽기만 할 수 있어요.'),
      };
    } else if (msg.method === 'notifications/initialized' || msg.method === 'notifications/cancelled') {
      return { status: 202, body: null };
    } else if (msg.method === 'ping') {
      result = {};
    } else if (msg.method === 'tools/list') {
      result = { tools: externalSvc.mcpTools() };
    } else if (msg.method === 'tools/call') {
      const toolName = params.name;
      const args = params.arguments && typeof params.arguments === 'object' ? params.arguments : {};
      if (toolName === 'read_room_messages') {
        const messages = getExternalMessages(room.id, args.after, args.limit);
        const payload = { room: externalRoomInfo(room), bot: externalSvc.publicBot(bot), messages, todos: listTodos(room.id), latestSeq: messages.length ? messages[messages.length - 1].seq : null };
        result = mcpToolResult(payload, false);
      } else if (toolName === 'send_room_message') {
        if (bot.permission !== 'read_write') {
          result = mcpToolResult('이 외부 비서는 읽기만 할 수 있어요. 방장이 권한을 바꾸면 답을 보낼 수 있어요.', true);
        } else {
          const raw = args.text !== undefined ? args.text : (args.body !== undefined ? args.body : args.message);
          if (typeof raw !== 'string' || !cleanText(raw, 4000)) {
            result = mcpToolResult('보낼 내용(text)을 적어 주세요.', true);
          } else if (raw.length > 4000) {
            result = mcpToolResult('메시지가 너무 길어요. 4000자 안으로 적어 주세요.', true);
          } else {
            const bodyText = cleanText(raw, 4000);
            const safety = checkSensitive(bodyText);
            if (safety.blocked) {
              result = mcpToolResult('민감정보가 들어 있어 보내지 않았어요. ' + safety.reason, true);
            } else {
              const posted = postExternalMessage(bot, bodyText);
              if (!posted) return { status: 404, body: mcpErrorBody(id, -32004, '방을 찾을 수 없어요.') };
              result = mcpToolResult({ ok: true, message: posted }, false);
            }
          }
        }
      } else {
        return { status: 200, body: mcpErrorBody(id, -32602, '알 수 없는 도구예요: ' + String(toolName || '')) };
      }
    } else {
      return { status: 200, body: mcpErrorBody(id, -32601, '지원하지 않는 MCP 메서드예요: ' + msg.method) };
    }
    if (isNotification) return { status: 202, body: null };
    return { status: 200, body: { jsonrpc: '2.0', id, result } };
  }

  app.post('/api/mcp', (req, res) => {
    const ext = resolveExternalBot(req);
    if (!ext.bot) {
      const disabled = ext.error === 'disabled';
      return res.status(401).json(mcpErrorBody(null, -32001, disabled ? '이 외부 비서는 잠시 꺼져 있어요. 방장이 다시 켜면 쓸 수 있어요.' : '외부 비서 열쇠가 없거나 올바르지 않아요.'));
    }
    const ctx = { bot: ext.bot, room: ext.room };
    const payload = req.body;
    if (Array.isArray(payload)) {
      if (!payload.length) return res.status(400).json(mcpErrorBody(null, -32600, '빈 요청이에요.'));
      const out = [];
      let status = 200;
      for (const item of payload) {
        const r = handleMcpMessage(item, ctx);
        if (r.status === 400) status = 400;
        if (r.body) out.push(r.body);
      }
      if (!out.length) return res.status(202).end();
      return res.status(status).json(out);
    }
    const r = handleMcpMessage(payload, ctx);
    if (!r.body) return res.status(r.status).end();
    return res.status(r.status).json(r.body);
  });

  app.get('/api/mcp', (req, res) => {
    const ext = resolveExternalBot(req);
    if (!ext.bot) {
      const disabled = ext.error === 'disabled';
      return res.status(401).json(mcpErrorBody(null, -32001, disabled ? '이 외부 비서는 잠시 꺼져 있어요.' : '외부 비서 열쇠가 없거나 올바르지 않아요.'));
    }
    res.status(405).set('Allow', 'POST').json(mcpErrorBody(null, -32000, 'MCP 는 POST 로만 쓸 수 있어요.'));
  });

  /* ── v3: 자동 회의 모드 (방장 전용 시작/종료 · 멤버는 상태만 확인) ── */
  app.post('/api/rooms/:id/meeting/start', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '회의 시작은 방장만 할 수 있어요.');
    const r = startMeeting(req.params.id, auth);
    if (r.error === 'room_not_found') return sendError(res, 404, 'room_not_found', '방을 찾을 수 없어요.');
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
    res.json({
      ok: true, alreadyActive: !!r.alreadyActive,
      meeting: meetingSvc.meetingInfo(room, { summarizing: summarizingRooms.has(req.params.id) }),
      message: r.message || null, room: publicRoom(room, true),
    });
  });

  app.post('/api/rooms/:id/meeting/end', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!auth.isOwner) return sendError(res, 403, 'owner_only', '회의 종료는 방장만 할 수 있어요.');
    const r = beginEndMeeting(req.params.id);
    if (r.error === 'room_not_found') return sendError(res, 404, 'room_not_found', '방을 찾을 수 없어요.');
    if (r.error === 'meeting_not_active') return sendError(res, 409, 'meeting_not_active', '지금은 진행 중인 회의가 없어요.');
    if (r.error === 'busy') return sendError(res, 409, 'meeting_summarizing', '이미 회의록을 정리하고 있어요. 잠시만 기다려 주세요.');
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [req.params.id]);
    res.status(202).json({ ok: true, started: true, meeting: meetingSvc.meetingInfo(room, { summarizing: true }) });
  });

  /* ── v3: 진짜 웹 푸시 (VAPID · Service Worker) ────────────────────── */
  app.get('/api/push/public-key', (req, res) => {
    if (!vapid) return res.json({ ok: true, enabled: false, publicKey: null });
    res.json({ ok: true, enabled: true, publicKey: vapid.publicKey });
  });

  app.post('/api/rooms/:id/push/subscribe', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    if (!vapid) return sendError(res, 503, 'push_not_configured', '웹 푸시가 아직 준비되지 않았어요.');
    const body = req.body || {};
    const endpointRaw = typeof body.endpoint === 'string' ? body.endpoint.trim() : '';
    const keys = body.keys && typeof body.keys === 'object' ? body.keys : body;
    const p256dh = typeof keys.p256dh === 'string' ? keys.p256dh.trim() : '';
    const authKey = typeof keys.auth === 'string' ? keys.auth.trim() : '';
    const v = netguard.validatePublicHttpsUrl(endpointRaw, { maxLength: 1000 });
    if (!v.ok) return sendError(res, 400, 'bad_endpoint', '푸시 구독 주소(endpoint)는 공개 https:// 주소여야 해요.');
    const kv = webpush.validateSubscriptionKeys(p256dh, authKey);
    if (!kv.ok) return sendError(res, 400, 'bad_keys', '푸시 구독 키가 올바르지 않아요.');
    const roomId = req.params.id;
    const t = now();
    const existing = db.get('SELECT * FROM push_subscriptions WHERE room_id = ? AND endpoint = ?', [roomId, v.url]);
    if (existing) {
      db.run('UPDATE push_subscriptions SET member_id = ?, p256dh = ?, auth = ?, created_at = ? WHERE id = ?', [auth.memberId, kv.p256dh, kv.auth, t, existing.id]);
      return res.json({ ok: true, updated: true, id: existing.id });
    }
    const count = db.get('SELECT COUNT(*) AS n FROM push_subscriptions WHERE room_id = ?', [roomId]);
    if (count && count.n >= 100) return sendError(res, 429, 'too_many_subscriptions', '이 방의 푸시 구독이 너무 많아요.');
    const id = cryptoSvc.randomId('ps', 6);
    db.run('INSERT INTO push_subscriptions (id, room_id, member_id, endpoint, p256dh, auth, created_at, last_ok_at) VALUES (?,?,?,?,?,?,?,NULL)', [id, roomId, auth.memberId, v.url, kv.p256dh, kv.auth, t]);
    res.status(201).json({ ok: true, updated: false, id });
  });

  app.delete('/api/rooms/:id/push/subscribe', (req, res) => {
    const auth = requireAuth(req, res);
    if (!auth) return;
    const roomId = req.params.id;
    const endpointRaw = (req.body && typeof req.body.endpoint === 'string') ? req.body.endpoint.trim() : String(req.query.endpoint || '').trim();
    if (endpointRaw) {
      const v = netguard.validatePublicHttpsUrl(endpointRaw, { maxLength: 1000 });
      if (!v.ok) return sendError(res, 400, 'bad_endpoint', '푸시 구독 주소(endpoint)가 올바르지 않아요.');
      const row = db.get('SELECT id FROM push_subscriptions WHERE room_id = ? AND endpoint = ? AND member_id = ?', [roomId, v.url, auth.memberId]);
      if (!row) return res.json({ ok: true, removed: 0 });
      db.run('DELETE FROM push_subscriptions WHERE id = ?', [row.id]);
      return res.json({ ok: true, removed: 1 });
    }
    const rows = db.all('SELECT id FROM push_subscriptions WHERE room_id = ? AND member_id = ?', [roomId, auth.memberId]);
    for (const r of rows) db.run('DELETE FROM push_subscriptions WHERE id = ?', [r.id]);
    res.json({ ok: true, removed: rows.length });
  });

  /* ── 🛡️ 전용 관리자 API (/api/admin/* · ADMIN_EMAIL 의 Google 로그인만) ── */
  function requireAdmin(req, res, next) {
    if (!adminEnabled) return sendError(res, 503, 'admin_not_configured', '관리자 기능이 아직 설정되지 않았어요. 서버 .env 에 ADMIN_EMAIL 을 넣어 주세요.');
    const s = resolveSession(req);
    if (!s) return sendError(res, 401, 'unauthorized', '관리자 Google 로그인이 필요해요.');
    const email = String(s.user.email || '').trim().toLowerCase();
    if (!email || email !== adminEmail) return sendError(res, 403, 'forbidden', '관리자 계정이 아니에요.');
    req.adminUser = s.user;
    next();
  }

  function dirStats(dir) {
    let bytes = 0; let files = 0;
    try {
      for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, ent.name);
        if (ent.isDirectory()) {
          const sub = dirStats(full);
          bytes += sub.bytes; files += sub.files;
        } else if (ent.isFile()) {
          try { bytes += fs.statSync(full).size; files++; } catch (e) { /* skip */ }
        }
      }
    } catch (e) { /* 폴더 없음 */ }
    return { bytes, files };
  }

  function adminOverviewPayload() {
    const count = (sql) => { const r = db.get(sql); return r ? Number(r.n) || 0 : 0; };
    let dbBytes = 0;
    try { dbBytes = fs.statSync(path.join(dataDir, 'biseotalk.sqlite')).size; } catch (e) { dbBytes = 0; }
    const up = dirStats(uploadsDir);
    return {
      ok: true,
      version: VERSION,
      uptimeSec: Math.round(process.uptime()),
      rooms: count('SELECT COUNT(*) AS n FROM rooms'),
      messages: count('SELECT COUNT(*) AS n FROM messages'),
      externalBots: count('SELECT COUNT(*) AS n FROM external_bots'),
      assistants: count('SELECT COUNT(*) AS n FROM assistants'),
      todos: count('SELECT COUNT(*) AS n FROM room_todos'),
      keepRooms: count('SELECT COUNT(*) AS n FROM rooms WHERE expires_days = 0'),
      googleUsers: count('SELECT COUNT(*) AS n FROM users'),
      storage: { dbBytes, uploadsBytes: up.bytes, uploadsFiles: up.files, totalBytes: dbBytes + up.bytes },
      googleLoginEnabled: googleEnabled,
      banner: readBannerSettings(),
    };
  }
  app.get('/api/admin/overview', requireAdmin, (req, res) => {
    const payload = adminOverviewPayload();
    payload.admin = { email: String(req.adminUser.email || ''), name: String(req.adminUser.name || '') };
    res.json(payload);
  });

  /* 방 목록 — 비밀키·방장 열쇠·초대코드·토큰 해시·API 키는 절대 내리지 않는다 */
  app.get('/api/admin/rooms', requireAdmin, (req, res) => {
    const rows = db.all(
      'SELECT r.id, r.title, r.template, r.created_at, r.expires_days, r.meeting_active, ' +
      '  (SELECT COUNT(*) FROM members m WHERE m.room_id = r.id) AS member_count, ' +
      '  (SELECT COUNT(*) FROM messages msg WHERE msg.room_id = r.id) AS message_count, ' +
      '  (SELECT COUNT(*) FROM assistants a WHERE a.room_id = r.id) AS ai_count, ' +
      '  (SELECT COUNT(*) FROM external_bots b WHERE b.room_id = r.id) AS ext_count, ' +
      '  (SELECT MAX(created_at) FROM messages msg WHERE msg.room_id = r.id) AS last_message_at ' +
      'FROM rooms r ORDER BY r.created_at DESC'
    );
    const rooms = rows.map((r) => {
      const tpl = getTemplate(r.template);
      const lastMsg = Number(r.last_message_at) || 0;
      return {
        id: r.id,
        title: r.title,
        template: tpl.id,
        templateName: tpl.name,
        emoji: tpl.emoji,
        createdAt: r.created_at,
        lastActivityAt: Math.max(Number(r.created_at) || 0, lastMsg),
        memberCount: Number(r.member_count) || 0,
        messageCount: Number(r.message_count) || 0,
        aiCount: Number(r.ai_count) || 0,
        externalBotCount: Number(r.ext_count) || 0,
        expiresDays: r.expires_days,
        keepForever: r.expires_days === 0,
        meetingActive: !!r.meeting_active,
      };
    });
    res.json({ ok: true, total: rooms.length, rooms });
  });

  /* 방 강제 삭제 — 관련 메시지·첨부파일·비서·할 일 정리 + WebSocket 4002 종료 */
  app.delete('/api/admin/rooms/:id', requireAdmin, (req, res) => {
    const room = db.get('SELECT id, title FROM rooms WHERE id = ?', [req.params.id]);
    if (!room) return sendError(res, 404, 'room_not_found', '방을 찾을 수 없어요.');
    const { filesRemoved } = deleteRoomCompletely(room.id);
    res.json({ ok: true, deleted: true, id: room.id, title: room.title, filesRemoved });
  });

  app.get('/api/admin/settings', requireAdmin, (req, res) => {
    res.json({ ok: true, banner: readBannerSettings() });
  });

  app.patch('/api/admin/settings', requireAdmin, (req, res) => {
    const body = req.body || {};
    const cur = readBannerSettings();
    let enabled = cur.enabled;
    let text = cur.text;
    if (body.enabled !== undefined) {
      if (typeof body.enabled !== 'boolean') return sendError(res, 400, 'bad_enabled', '공지 배너 켜기/끄기는 true 또는 false 로 보내 주세요.');
      enabled = body.enabled;
    }
    if (body.text !== undefined) {
      if (typeof body.text !== 'string') return sendError(res, 400, 'bad_text', '공지 문구는 글자로 적어 주세요.');
      if (body.text.length > MAX_BANNER_TEXT) return sendError(res, 400, 'too_long', '공지 문구는 ' + MAX_BANNER_TEXT + '자 안으로 적어 주세요.');
      text = cleanText(body.text, MAX_BANNER_TEXT);
    }
    if (enabled && !text) return sendError(res, 400, 'text_required', '공지 배너를 켜려면 문구를 적어 주세요.');
    const saved = writeBannerSettings({ enabled, text });
    res.json({ ok: true, banner: saved });
  });

  /* ── 💰 구글 애드센스 관리자 API (requireAdmin · 엄격 검증 · 원시 HTML 저장 금지) ── */
  app.get('/api/admin/ads', requireAdmin, (req, res) => {
    res.json(adminAdsPayload());
  });

  app.patch('/api/admin/ads', requireAdmin, (req, res) => {
    const result = adsSvc.applyPatch(readAdsSettings(), req.body || {});
    if (!result.ok) return sendError(res, 400, result.code, result.message);
    const saved = writeAdsSettings(result.settings);
    res.json(adminAdsPayload(saved));
  });

  app.post('/api/admin/ads/parse', requireAdmin, (req, res) => {
    const body = req.body || {};
    if (typeof body.snippet !== 'string') return sendError(res, 400, 'bad_snippet', '붙여넣은 코드를 글자로 읽지 못했어요.');
    const parsed = adsSvc.parseSnippet(body.snippet);
    if (!parsed.ok) return sendError(res, 400, parsed.code, parsed.message);
    if (!parsed.publisherId && !parsed.slotId) return sendError(res, 400, 'snippet_not_found', '코드에서 ca-pub- 게시자 ID 와 data-ad-slot 숫자를 찾지 못했어요.');
    res.json({ ok: true, publisherId: parsed.publisherId, slotId: parsed.slotId });
  });

  /* 알 수 없는 API */
  /* ══════════════════════════════════════════════════════════════════
     2027-01-02 — 🔌 구글 로그인 사용자별 개인 웹훅 (개인 전용 연결 주소)
     · 관리 API: GET/POST/PATCH/DELETE /api/user/webhook — 로그인 세션 본인만 (401)
       → 다른 사용자의 토큰·설정은 사용자 id 를 세션에서만 꺼내므로 구조적으로 조회·수정 불가
     · 수신 API: POST /api/webhooks/boss/:token — 토큰(whk_)으로 사용자 조회 · is_active 확인
       → 유효하지 않거나 꺼짐 401 · 남의 방 403 · 계정별 분당 제한 429 · 최종보스 발언만 처리
       → messageId 중복 차단(200 + duplicate:true) · 검증 통과 시 즉시 200 후 setImmediate 비동기 처리
     ══════════════════════════════════════════════════════════════════ */
  const personalWhLimiter = new personalWebhook.RateLimiter({ limit: personalWhRateLimit, windowMs: personalWhWindowMs, now });

  function serializePersonalWebhook(req, row) {
    const base = {
      exists: false, isActive: false, url: '', createdAt: null, rotatedAt: null,
      lastUsedAt: null, lastStatus: null, lastResult: '', lastEventAt: null, lastRoomId: null, lastMessageId: null,
      totalEvents: 0, recentEvents: [], rateLimitPerMinute: personalWhRateLimit,
    };
    if (!row) return base;
    let token = '';
    try { token = row.token_enc ? cryptoSvc.decrypt(row.token_enc, masterKey) : ''; } catch (e) { token = ''; }
    const totalRow = db.get('SELECT COUNT(*) AS n FROM webhook_events WHERE user_id = ?', [row.user_id]);
    const recent = db.all('SELECT message_id, room_id, sender, status, http_status, received_at, created_message_id FROM webhook_events WHERE user_id = ? ORDER BY received_at DESC LIMIT 5', [row.user_id]).map((e) => ({
      messageId: e.created_message_id || e.message_id, roomId: e.room_id, sender: e.sender, status: e.http_status, result: e.status, at: e.received_at,
    }));
    return Object.assign(base, {
      exists: true,
      isActive: row.is_active === 1,
      // 토큰 원문은 본인 세션 응답에만 (DB 에는 해시 + AES-256-GCM 암호문만 · 로그·에러 메시지에 남기지 않음)
      url: token ? (publicBaseUrl(req) + '/api/webhooks/boss/' + encodeURIComponent(token)) : '',
      createdAt: row.created_at,
      rotatedAt: row.rotated_at || null,
      lastUsedAt: row.last_used_at || null,
      lastStatus: row.last_status === undefined ? null : row.last_status,
      lastResult: row.last_result || '',
      lastEventAt: row.last_event_at || null,
      lastRoomId: row.last_room_id || null,
      lastMessageId: row.last_message_id || null,
      totalEvents: totalRow ? totalRow.n : 0,
      recentEvents: recent,
    });
  }

  /** 최근 수신 상태 기록 — last_used_at(성공 200 일 때) · last_status · last_result · last_event_at */
  function recordPersonalWebhookResult(userId, status, result, t, extra) {
    try {
      const x = extra || {};
      if (status >= 200 && status < 300) {
        db.run('UPDATE user_webhooks SET last_used_at = ?, last_status = ?, last_result = ?, last_event_at = ?, last_room_id = COALESCE(?, last_room_id), last_message_id = COALESCE(?, last_message_id) WHERE user_id = ?',
          [t, status, result, t, x.roomId || null, x.messageId || null, userId]);
      } else {
        db.run('UPDATE user_webhooks SET last_status = ?, last_result = ?, last_event_at = ?, last_room_id = COALESCE(?, last_room_id) WHERE user_id = ?',
          [status, result, t, x.roomId || null, userId]);
      }
    } catch (e) { /* 통계 기록 실패는 응답에 영향 없음 */ }
  }

  /** roomId 가 해당 로그인 사용자 소유 방인지 검증 — user_rooms(role=owner) + 저장된 방장 열쇠 일치 */
  function roomOwnedByUser(userId, roomId) {
    if (!userId || !roomId) return null;
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return null;
    const ur = db.get('SELECT * FROM user_rooms WHERE user_id = ? AND room_id = ?', [userId, roomId]);
    if (!ur || ur.role !== 'owner') return null;
    let key = '';
    try { if (ur.key_enc) key = cryptoSvc.decrypt(ur.key_enc, masterKey); } catch (e) { key = ''; }
    if (key && !(key.startsWith('o_') && cryptoSvc.equalHash(key, room.owner_key_hash))) return null;
    return room;
  }

  /** 수신 이벤트의 실제 처리 — 응답을 보낸 뒤 setImmediate 로 비동기 실행 (타임아웃 방지) */
  function processBossWebhookEvent(ev) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [ev.roomId]);
    if (!room) return;
    if (!ev.body) {
      // 내용 없는 신호(깨우기용) — 메시지는 저장하지 않고 실시간 신호만 보낸다
      broadcast(room.id, { type: 'boss_signal', roomId: room.id, at: ev.receivedAt, source: 'personal_webhook' });
      return;
    }
    const msg = insertMessage(room.id, {
      id: ev.messageId, authorType: 'human', authorId: room.owner_member_id, authorName: personalWebhook.BOSS_SENDER,
      body: ev.body, meta: { kind: 'chat', source: 'personal_webhook' },
    });
    if (!msg) return;
    broadcast(room.id, { type: 'message', message: msg });
    // 기존 사람 메시지와 같은 흐름(회의 종료 표현 · @멘션 · 회의 자동 답장). AI 답장은 웹훅을 다시 부르지 않는다
    try {
      let meetingEnding = false;
      const roomNow = db.get('SELECT * FROM rooms WHERE id = ?', [room.id]);
      if (roomNow && roomNow.meeting_active && meetingSvc.isMeetingEndCommand(ev.body)) {
        const er = beginEndMeeting(room.id);
        meetingEnding = !!(er && er.ok);
      }
      if (!meetingEnding) {
        const actor = { name: personalWebhook.BOSS_SENDER, memberId: room.owner_member_id, isOwner: true };
        const mentionRes = handleMentions(room.id, msg, actor);
        if (!(mentionRes && mentionRes.matched > 0)) handleMeetingAutoReply(room.id, msg, actor);
      }
    } catch (e) {
      if (!silent) console.error('[biseotalk] personal webhook 처리 오류:', cryptoSvc.scrubSecret(e && e.message, ''));
    }
  }

  function sessionUserOr401(req, res) {
    const s = resolveSession(req);
    if (!s) { sendError(res, 401, 'login_required', '로그인이 필요해요.'); return null; }
    return s.user;
  }

  app.get('/api/user/webhook', (req, res) => {
    const user = sessionUserOr401(req, res);
    if (!user) return;
    const row = db.get('SELECT * FROM user_webhooks WHERE user_id = ?', [user.id]);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, webhook: serializePersonalWebhook(req, row), serverNow: now() });
  });

  /** 생성 또는 재발급 — 재발급 시 기존 토큰은 즉시 폐기(해시·암호문 교체) 되고 이전 토큰은 바로 401 이 된다 */
  function handlePersonalWebhookIssue(req, res) {
    const user = sessionUserOr401(req, res);
    if (!user) return;
    const existing = db.get('SELECT * FROM user_webhooks WHERE user_id = ?', [user.id]);
    const token = personalWebhook.generateToken();
    const tokenHash = personalWebhook.hashToken(token);
    const tokenEnc = cryptoSvc.encrypt(token, masterKey);
    const t = now();
    if (existing) {
      db.run("UPDATE user_webhooks SET token_hash = ?, token_enc = ?, is_active = 1, rotated_at = ?, last_used_at = NULL, last_status = NULL, last_result = '', last_event_at = NULL, last_room_id = NULL, last_message_id = NULL WHERE user_id = ?",
        [tokenHash, tokenEnc, t, user.id]);
      db.run('DELETE FROM webhook_events WHERE user_id = ?', [user.id]);
    } else {
      db.run('INSERT INTO user_webhooks (user_id, token_hash, token_enc, is_active, created_at) VALUES (?,?,?,1,?)', [user.id, tokenHash, tokenEnc, t]);
    }
    personalWhLimiter.reset(user.id);
    const row = db.get('SELECT * FROM user_webhooks WHERE user_id = ?', [user.id]);
    res.setHeader('Cache-Control', 'no-store');
    res.status(existing ? 200 : 201).json({ ok: true, regenerated: !!existing, webhook: serializePersonalWebhook(req, row) });
  }
  app.post('/api/user/webhook', handlePersonalWebhookIssue);
  app.post('/api/user/webhook/regenerate', handlePersonalWebhookIssue);

  app.patch('/api/user/webhook', (req, res) => {
    const user = sessionUserOr401(req, res);
    if (!user) return;
    const row = db.get('SELECT * FROM user_webhooks WHERE user_id = ?', [user.id]);
    if (!row) return sendError(res, 404, 'webhook_not_created', '아직 연결 주소가 없어요. 먼저 만들어 주세요.');
    const b = req.body || {};
    const raw = b.isActive !== undefined ? b.isActive : b.active;
    if (!(typeof raw === 'boolean' || raw === 0 || raw === 1 || raw === '0' || raw === '1' || raw === 'true' || raw === 'false')) {
      return sendError(res, 400, 'bad_active', '켜기/끄기 값을 확인해 주세요.');
    }
    const active = raw === true || raw === 1 || raw === '1' || raw === 'true';
    db.run('UPDATE user_webhooks SET is_active = ? WHERE user_id = ?', [active ? 1 : 0, user.id]);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, webhook: serializePersonalWebhook(req, db.get('SELECT * FROM user_webhooks WHERE user_id = ?', [user.id])) });
  });

  app.delete('/api/user/webhook', (req, res) => {
    const user = sessionUserOr401(req, res);
    if (!user) return;
    db.run('DELETE FROM user_webhooks WHERE user_id = ?', [user.id]);
    db.run('DELETE FROM webhook_events WHERE user_id = ?', [user.id]);
    personalWhLimiter.reset(user.id);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, revoked: true, webhook: serializePersonalWebhook(req, null) });
  });

  /* 개인 웹훅 수신 — POST /api/webhooks/boss/:token */
  app.post('/api/webhooks/boss/:token', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const t = now();
    const token = String(req.params.token || '');
    if (!personalWebhook.isTokenFormat(token)) return sendError(res, 401, 'invalid_webhook', '연결 주소가 올바르지 않거나 꺼져 있어요.');
    const row = db.get('SELECT * FROM user_webhooks WHERE token_hash = ?', [personalWebhook.hashToken(token)]);
    if (!row || !cryptoSvc.equalHash(token, row.token_hash)) return sendError(res, 401, 'invalid_webhook', '연결 주소가 올바르지 않거나 꺼져 있어요.');
    if (row.is_active !== 1) {
      recordPersonalWebhookResult(row.user_id, 401, 'inactive', t);
      logInboundDelivery(inboundLogRoom(row.user_id, personalWebhook.normalizeInbound(req.body).roomId), 'failed', 401);
      return sendError(res, 401, 'webhook_inactive', '이 연결 주소는 지금 꺼져 있어요.');
    }
    const userId = row.user_id;
    // 사용자 계정별 분당 요청 제한 — 넘으면 429
    const rl = personalWhLimiter.hit(userId);
    if (!rl.allowed) {
      recordPersonalWebhookResult(userId, 429, 'rate_limited', t);
      logInboundDelivery(inboundLogRoom(userId, personalWebhook.normalizeInbound(req.body).roomId), 'failed', 429);
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return sendError(res, 429, 'rate_limited', '요청이 너무 잦아요. 잠시 뒤에 다시 보내 주세요.', { retryAfterSec: rl.retryAfterSec });
    }
    const parsed = personalWebhook.normalizeInbound(req.body);
    if (!parsed.roomId) {
      recordPersonalWebhookResult(userId, 400, 'bad_request', t);
      logInboundDelivery(inboundLogRoom(userId, ''), 'failed', 400);
      return sendError(res, 400, 'room_id_required', 'roomId 를 함께 보내 주세요.');
    }
    // roomId 가 이 사용자 소유 방인지 검증 — 소유자가 아니면 403
    const room = roomOwnedByUser(userId, parsed.roomId);
    if (!room) {
      // 남의 방에는 기록하지 않는다 — 소유한 다른 방(마지막으로 쓴 방)이 있을 때만 403 실패를 남긴다
      const fbRoom = inboundLogRoom(userId, '');
      recordPersonalWebhookResult(userId, 403, 'forbidden_room', t);
      logInboundDelivery(fbRoom, 'failed', 403);
      return sendError(res, 403, 'not_room_owner', '이 연결 주소의 주인이 소유한 방이 아니에요.');
    }
    // sender 가 '최종보스' 일 때만 처리 — AI 비서·시스템 답장(sender 가 최종보스가 아님)은 절대 처리하지 않는다
    if (parsed.sender !== personalWebhook.BOSS_SENDER) {
      recordPersonalWebhookResult(userId, 200, 'ignored_sender', t, { roomId: parsed.roomId });
      return res.json({ ok: true, accepted: false, ignored: true, reason: 'sender_not_boss', messageId: parsed.messageId || null });
    }
    if (parsed.tooLong) {
      recordPersonalWebhookResult(userId, 400, 'too_long', t, { roomId: parsed.roomId });
      logInboundDelivery(room.id, 'failed', 400);
      return sendError(res, 400, 'too_long', '메시지는 4000자 안으로 보내 주세요.');
    }
    if (parsed.body) {
      const safety = checkSensitive(parsed.body);
      if (safety.blocked) {
        recordPersonalWebhookResult(userId, 422, 'sensitive_blocked', t, { roomId: parsed.roomId });
        logInboundDelivery(room.id, 'failed', 422);
        return sendError(res, 422, 'sensitive_blocked', '민감정보가 들어 있어 처리하지 않았어요. ' + safety.reason, { safetyCode: safety.code, safetyLabel: safety.label });
      }
    }
    // messageId 기준 중복 처리 방지(Idempotency) — 이미 처리한 messageId 는 건너뛰고 200 OK + duplicate:true
    if (parsed.messageId) {
      const seen = db.get('SELECT * FROM webhook_events WHERE user_id = ? AND message_id = ?', [userId, parsed.messageId]);
      if (seen) {
        recordPersonalWebhookResult(userId, 200, 'duplicate', t, { roomId: parsed.roomId, messageId: seen.created_message_id || parsed.messageId });
        logInboundDelivery(room.id, 'duplicate', 200);
        return res.json({ ok: true, accepted: false, duplicate: true, messageId: seen.created_message_id || parsed.messageId, roomId: room.id });
      }
    }
    // 방에 저장할 메시지 id — 호출자 messageId 가 안전한 형식이고 충돌이 없으면 그대로 쓴다
    let msgId = '';
    if (parsed.messageId && /^[A-Za-z0-9_-]{4,64}$/.test(parsed.messageId) && !db.get('SELECT id FROM messages WHERE id = ?', [parsed.messageId])) msgId = parsed.messageId;
    if (!msgId) msgId = cryptoSvc.randomId('msg', 8);
    const dedupKey = parsed.messageId || cryptoSvc.randomId('evt', 8);
    db.run('INSERT INTO webhook_events (user_id, message_id, room_id, sender, status, http_status, received_at, created_message_id) VALUES (?,?,?,?,?,?,?,?)',
      [userId, dedupKey, room.id, parsed.sender, parsed.body ? 'accepted' : 'signal', 200, t, msgId]);
    try {
      const cnt = db.get('SELECT COUNT(*) AS n FROM webhook_events WHERE user_id = ?', [userId]);
      if (cnt && cnt.n > 500) db.run('DELETE FROM webhook_events WHERE user_id = ? AND rowid NOT IN (SELECT rowid FROM webhook_events WHERE user_id = ? ORDER BY received_at DESC LIMIT 500)', [userId, userId]);
    } catch (e) { /* 오래된 이벤트 정리 실패는 무시 */ }
    recordPersonalWebhookResult(userId, 200, parsed.body ? 'accepted' : 'signal', t, { roomId: room.id, messageId: msgId });
    logInboundDelivery(room.id, 'ok', 200);
    // 검증 통과 → 즉시 200 OK. 실제 처리(저장·브로드캐스트·AI 호출)는 setImmediate 로 넘겨 타임아웃을 막는다
    res.status(200).json({ ok: true, accepted: true, messageId: msgId, roomId: room.id, signalOnly: !parsed.body });
    setImmediate(() => {
      try { processBossWebhookEvent({ userId, roomId: room.id, messageId: msgId, body: parsed.body, receivedAt: t }); }
      catch (e) { if (!silent) console.error('[biseotalk] personal webhook 처리 오류:', cryptoSvc.scrubSecret(e && e.message, '')); }
    });
  });

  /* ══════════════════════════════════════════════════════════════════
     2027-01-03 — 💬 사용자 피드백 게시판 (비밀글 · 관리자 답변 · 댓글)
     · 공개 목록/단건/댓글: 비밀글은 작성자 본인(Google 로그인) 또는 관리자만 원문
     · contact_email · ip_hash · user_id 는 공개 응답에 절대 포함하지 않는다
     · 글/댓글 작성: 허니팟 + IP 해시(SHA-256) 레이트리밋 + 길이·필수값 검증
     · 관리자(jshi516@gmail.com 단일 잠금 · requireAdmin): 상태·답변·숨김·삭제 + 댓글 관리
     ══════════════════════════════════════════════════════════════════ */
  const FB_CATEGORIES = ['bug', 'feature', 'question', 'praise'];
  const FB_STATUSES = ['open', 'in_progress', 'done', 'closed'];
  const FB_NAME_MAX = 20;
  const FB_TITLE_MAX = 100;
  const FB_BODY_MAX = 2000;
  const FB_EMAIL_MAX = 120;
  const FB_COMMENT_MAX = 500;
  const FB_REPLY_MAX = 3000;
  const FB_RATE_LIMIT = Math.max(1, Math.floor(Number(opts.feedbackRateLimit) || 5));
  const FB_RATE_WINDOW_MS = Math.max(1000, Math.floor(Number(opts.feedbackRateWindowMs) || 10 * 60 * 1000));
  const FB_COMMENT_RATE_LIMIT = Math.max(1, Math.floor(Number(opts.feedbackCommentRateLimit) || 10));
  const feedbackPostLimiter = new personalWebhook.RateLimiter({ limit: FB_RATE_LIMIT, windowMs: FB_RATE_WINDOW_MS, now });
  const feedbackCommentLimiter = new personalWebhook.RateLimiter({ limit: FB_COMMENT_RATE_LIMIT, windowMs: FB_RATE_WINDOW_MS, now });

  function feedbackClientIp(req) {
    const cf = req.headers['cf-connecting-ip'];
    if (cf) return String(cf).split(',')[0].trim();
    const xff = req.headers['x-forwarded-for'];
    if (xff) return String(xff).split(',')[0].trim();
    return String((req.socket && req.socket.remoteAddress) || req.ip || 'unknown');
  }
  /** 원문 IP 는 저장하지 않는다 — 레이트리밋 키로만 쓰는 단방향 SHA-256 해시 */
  function feedbackIpHash(req) {
    return cryptoSvc.sha256('feedback-ip:' + feedbackClientIp(req));
  }
  /** 요청의 Google 로그인 세션(선택)과 관리자 여부 — 세션이 없으면 익명으로 계속 진행 */
  function feedbackViewer(req) {
    const s = resolveSession(req);
    if (!s) return { session: null, user: null, isAdmin: false, userId: null };
    const isAdmin = Boolean(adminEnabled && s.user.email && String(s.user.email).trim().toLowerCase() === adminEmail);
    return { session: s, user: s.user, isAdmin, userId: s.user.id };
  }
  function feedbackIsOwner(post, viewer) {
    return !!(post && viewer && viewer.userId && post.user_id && post.user_id === viewer.userId);
  }
  function feedbackCommentCount(postId, includeHidden) {
    const r = includeHidden
      ? db.get('SELECT COUNT(*) AS n FROM feedback_comments WHERE post_id = ?', [postId])
      : db.get('SELECT COUNT(*) AS n FROM feedback_comments WHERE post_id = ? AND is_hidden = 0', [postId]);
    return r ? Number(r.n) || 0 : 0;
  }
  function feedbackBool(v) {
    return v === true || v === 1 || v === '1' || v === 'true' || v === 'on';
  }
  /** 공개 응답용 — 비밀글은 작성자 본인·관리자가 아니면 제목·본문·관리자 답변을 절대 내리지 않는다 */
  function serializeFeedbackPublic(row, viewer, echo) {
    const owner = feedbackIsOwner(row, viewer);
    const isAdmin = !!(viewer && viewer.isAdmin);
    const unlocked = !row.is_secret || owner || isAdmin || !!echo;
    const canComment = !row.is_secret || owner || isAdmin;
    if (!unlocked) {
      return {
        id: row.id,
        category: row.category,
        status: row.status,
        isSecret: true,
        masked: true,
        locked: true,
        title: '🔒 비밀글입니다.',
        body: '',
        authorName: row.author_name,
        adminReply: '',
        adminRepliedAt: null,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
        comment_count: 0,
        commentCount: 0,
        mine: false,
        canComment: false,
      };
    }
    const count = feedbackCommentCount(row.id, false);
    return {
      id: row.id,
      category: row.category,
      status: row.status,
      isSecret: !!row.is_secret,
      masked: false,
      locked: false,
      title: row.title,
      body: row.body,
      authorName: row.author_name,
      adminReply: row.admin_reply || '',
      adminRepliedAt: row.admin_replied_at || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      comment_count: count,
      commentCount: count,
      mine: owner,
      canComment: canComment,
    };
  }
  function serializeFeedbackComment(row) {
    return {
      id: row.id,
      postId: row.post_id,
      authorName: row.author_name,
      body: row.body,
      isAdmin: !!row.is_admin,
      createdAt: row.created_at,
      isHidden: !!row.is_hidden,
    };
  }
  /** 관리자 응답용 — 비밀글 원문 · 선택 이메일 · 숨김 댓글까지 포함 */
  function serializeFeedbackAdmin(row) {
    const comments = db.all('SELECT * FROM feedback_comments WHERE post_id = ? ORDER BY created_at ASC, rowid ASC', [row.id]).map(serializeFeedbackComment);
    return {
      id: row.id,
      userId: row.user_id || null,
      authorName: row.author_name,
      contactEmail: row.contact_email || '',
      category: row.category,
      title: row.title,
      body: row.body,
      isSecret: !!row.is_secret,
      status: row.status,
      adminReply: row.admin_reply || '',
      adminRepliedAt: row.admin_replied_at || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      isHidden: !!row.is_hidden,
      commentCount: comments.length,
      comment_count: comments.length,
      comments,
    };
  }

  /* ── 공개: 피드백 목록 (숨김 제외 · 유형/상태 필터 · 페이지네이션) ── */
  app.get('/api/feedback', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const viewer = feedbackViewer(req);
    const rawPage = Math.floor(Number(req.query.page));
    const page = Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1;
    const rawLimit = Math.floor(Number(req.query.limit));
    const limit = Number.isFinite(rawLimit) && rawLimit >= 1 ? Math.min(50, rawLimit) : 10;
    const category = FB_CATEGORIES.includes(String(req.query.category || '')) ? String(req.query.category) : '';
    const status = FB_STATUSES.includes(String(req.query.status || '')) ? String(req.query.status) : '';
    const where = ['is_hidden = 0'];
    const params = [];
    if (category) { where.push('category = ?'); params.push(category); }
    if (status) { where.push('status = ?'); params.push(status); }
    const whereSql = where.join(' AND ');
    const totalRow = db.get('SELECT COUNT(*) AS n FROM feedback_posts WHERE ' + whereSql, params);
    const total = totalRow ? Number(totalRow.n) || 0 : 0;
    const totalPages = Math.max(1, Math.ceil(total / limit));
    const offset = (page - 1) * limit;
    const rows = db.all('SELECT * FROM feedback_posts WHERE ' + whereSql + ' ORDER BY created_at DESC, rowid DESC LIMIT ? OFFSET ?', params.concat([limit, offset]));
    res.json({ ok: true, posts: rows.map((r) => serializeFeedbackPublic(r, viewer)), total, page, limit, totalPages, viewer: { loggedIn: !!viewer.user, isAdmin: viewer.isAdmin } });
  });

  /* ── 공개: 글 댓글 목록 (숨김 제외 · 비밀글은 작성자 본인/관리자만 200, 그 외 403) ── */
  app.get('/api/feedback/:id/comments', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const viewer = feedbackViewer(req);
    const post = db.get('SELECT * FROM feedback_posts WHERE id = ?', [String(req.params.id || '')]);
    if (!post || (post.is_hidden && !viewer.isAdmin)) return sendError(res, 404, 'post_not_found', '피드백 글을 찾을 수 없어요.');
    const owner = feedbackIsOwner(post, viewer);
    if (post.is_secret && !(viewer.isAdmin || owner)) {
      return sendError(res, 403, 'secret_post', '비밀글은 작성자 본인과 관리자만 볼 수 있어요.');
    }
    const rows = db.all('SELECT * FROM feedback_comments WHERE post_id = ? AND is_hidden = 0 ORDER BY created_at ASC, rowid ASC', [post.id]);
    res.json({ ok: true, postId: post.id, comments: rows.map(serializeFeedbackComment), count: rows.length, canComment: !post.is_secret || viewer.isAdmin || owner });
  });

  /* ── 공개: 글 단건 (비밀글은 작성자 본인 또는 관리자만 200, 그 외 403) ── */
  app.get('/api/feedback/:id', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const viewer = feedbackViewer(req);
    const post = db.get('SELECT * FROM feedback_posts WHERE id = ?', [String(req.params.id || '')]);
    if (!post || (post.is_hidden && !viewer.isAdmin)) return sendError(res, 404, 'post_not_found', '피드백 글을 찾을 수 없어요.');
    const owner = feedbackIsOwner(post, viewer);
    if (post.is_secret && !(viewer.isAdmin || owner)) {
      return sendError(res, 403, 'secret_post', '비밀글은 작성자 본인과 관리자만 볼 수 있어요.');
    }
    res.json({ ok: true, post: serializeFeedbackPublic(post, viewer) });
  });

  /* ── 공개: 글 작성 (비로그인 닉네임 가능 · 허니팟 · IP 해시 레이트리밋 · 검증) ── */
  app.post('/api/feedback', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    if (cleanText(String(b.website || b.hp || ''), 200)) {
      return sendError(res, 400, 'spam_detected', '자동 등록으로 보여 저장하지 않았어요.');
    }
    const viewer = feedbackViewer(req);
    const rawName = typeof b.authorName === 'string' ? b.authorName : (typeof b.author_name === 'string' ? b.author_name : (typeof b.name === 'string' ? b.name : ''));
    let authorName = cleanText(rawName, 0);
    if (!authorName && viewer.user) authorName = cleanText(viewer.user.name || '', 0);
    if (!authorName) return sendError(res, 400, 'name_required', '이름(닉네임)을 적어 주세요.');
    if (authorName.length > FB_NAME_MAX) return sendError(res, 400, 'name_too_long', '이름은 ' + FB_NAME_MAX + '자 안으로 적어 주세요.');
    const category = String(b.category || '').trim();
    if (!FB_CATEGORIES.includes(category)) return sendError(res, 400, 'bad_category', '피드백 유형을 골라 주세요.');
    const title = cleanText(typeof b.title === 'string' ? b.title : '', 0);
    if (!title) return sendError(res, 400, 'title_required', '제목을 적어 주세요.');
    if (title.length > FB_TITLE_MAX) return sendError(res, 400, 'title_too_long', '제목은 ' + FB_TITLE_MAX + '자 안으로 적어 주세요.');
    const body = cleanText(typeof b.body === 'string' ? b.body : '', 0);
    if (!body) return sendError(res, 400, 'body_required', '내용을 적어 주세요.');
    if (body.length > FB_BODY_MAX) return sendError(res, 400, 'body_too_long', '내용은 ' + FB_BODY_MAX + '자 안으로 적어 주세요.');
    const rawEmail = typeof b.contactEmail === 'string' ? b.contactEmail : (typeof b.contact_email === 'string' ? b.contact_email : '');
    const contactEmail = cleanText(rawEmail, 0).toLowerCase();
    if (contactEmail) {
      if (contactEmail.length > FB_EMAIL_MAX || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail)) {
        return sendError(res, 400, 'bad_email', '이메일 주소 형식을 확인해 주세요.');
      }
    }
    const isSecret = feedbackBool(b.isSecret !== undefined ? b.isSecret : b.is_secret) ? 1 : 0;
    const ipHash = feedbackIpHash(req);
    const rl = feedbackPostLimiter.hit(ipHash);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return sendError(res, 429, 'rate_limited', '글을 너무 자주 남겼어요. 잠시 뒤에 다시 시도해 주세요.', { retryAfterSec: rl.retryAfterSec });
    }
    const id = cryptoSvc.randomId('fb', 8);
    const t = now();
    db.run('INSERT INTO feedback_posts (id, user_id, author_name, contact_email, category, title, body, is_secret, status, admin_reply, admin_replied_at, created_at, updated_at, ip_hash, is_hidden) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, viewer.userId, authorName, contactEmail, category, title, body, isSecret, 'open', '', null, t, t, ipHash, 0]);
    const row = db.get('SELECT * FROM feedback_posts WHERE id = ?', [id]);
    res.status(201).json({ ok: true, post: serializeFeedbackPublic(row, viewer, true) });
  });

  /* ── 공개: 댓글 작성 (허니팟 · 레이트리밋 · 비밀글은 작성자 본인/관리자만 · 관리자는 is_admin=1) ── */
  app.post('/api/feedback/:id/comments', (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    if (cleanText(String(b.website || b.hp || ''), 200)) {
      return sendError(res, 400, 'spam_detected', '자동 등록으로 보여 저장하지 않았어요.');
    }
    const viewer = feedbackViewer(req);
    const post = db.get('SELECT * FROM feedback_posts WHERE id = ?', [String(req.params.id || '')]);
    if (!post || (post.is_hidden && !viewer.isAdmin)) return sendError(res, 404, 'post_not_found', '피드백 글을 찾을 수 없어요.');
    const owner = feedbackIsOwner(post, viewer);
    if (post.is_secret && !(viewer.isAdmin || owner)) {
      return sendError(res, 403, 'secret_post', '비밀글은 작성자 본인과 관리자만 댓글을 달 수 있어요.');
    }
    const rawName = typeof b.authorName === 'string' ? b.authorName : (typeof b.author_name === 'string' ? b.author_name : (typeof b.name === 'string' ? b.name : ''));
    let authorName = cleanText(rawName, 0);
    if (!authorName) authorName = viewer.isAdmin ? '관리자' : (viewer.user ? cleanText(viewer.user.name || '', 0) : '');
    if (!authorName) return sendError(res, 400, 'name_required', '이름(닉네임)을 적어 주세요.');
    if (authorName.length > FB_NAME_MAX) return sendError(res, 400, 'name_too_long', '이름은 ' + FB_NAME_MAX + '자 안으로 적어 주세요.');
    const body = cleanText(typeof b.body === 'string' ? b.body : '', 0);
    if (!body) return sendError(res, 400, 'body_required', '댓글 내용을 적어 주세요.');
    if (body.length > FB_COMMENT_MAX) return sendError(res, 400, 'body_too_long', '댓글은 ' + FB_COMMENT_MAX + '자 안으로 적어 주세요.');
    const ipHash = feedbackIpHash(req);
    const rl = feedbackCommentLimiter.hit(ipHash);
    if (!rl.allowed) {
      res.setHeader('Retry-After', String(rl.retryAfterSec));
      return sendError(res, 429, 'rate_limited', '댓글을 너무 자주 남겼어요. 잠시 뒤에 다시 시도해 주세요.', { retryAfterSec: rl.retryAfterSec });
    }
    const id = cryptoSvc.randomId('fc', 8);
    const t = now();
    const isAdmin = viewer.isAdmin ? 1 : 0;
    db.run('INSERT INTO feedback_comments (id, post_id, user_id, author_name, body, is_admin, created_at, ip_hash, is_hidden) VALUES (?,?,?,?,?,?,?,?,?)',
      [id, post.id, viewer.userId, authorName, body, isAdmin, t, ipHash, 0]);
    db.run('UPDATE feedback_posts SET updated_at = ? WHERE id = ?', [t, post.id]);
    const row = db.get('SELECT * FROM feedback_comments WHERE id = ?', [id]);
    res.status(201).json({ ok: true, comment: serializeFeedbackComment(row) });
  });

  /* ── 🛡️ 관리자: 피드백 관리 (requireAdmin · jshi516@gmail.com 단일 잠금) ── */
  app.get('/api/admin/feedback', requireAdmin, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const allRows = db.all('SELECT * FROM feedback_posts ORDER BY created_at DESC, rowid DESC');
    const counts = { total: allRows.length, open: 0, in_progress: 0, done: 0, closed: 0, hidden: 0, pending: 0 };
    for (const r of allRows) {
      if (FB_STATUSES.includes(r.status)) counts[r.status]++;
      if (r.is_hidden) counts.hidden++;
    }
    counts.pending = counts.open + counts.in_progress;
    const status = FB_STATUSES.includes(String(req.query.status || '')) ? String(req.query.status) : '';
    const category = FB_CATEGORIES.includes(String(req.query.category || '')) ? String(req.query.category) : '';
    const q = String(req.query.q || '').trim().toLowerCase();
    const rows = allRows.filter((r) => {
      if (status && r.status !== status) return false;
      if (category && r.category !== category) return false;
      if (q) {
        const hay = [r.id, r.title, r.body, r.author_name, r.contact_email, r.admin_reply].map((x) => String(x || '').toLowerCase()).join('\n');
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    res.json({ ok: true, total: rows.length, counts, posts: rows.map(serializeFeedbackAdmin) });
  });

  app.patch('/api/admin/feedback/:id', requireAdmin, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const row = db.get('SELECT * FROM feedback_posts WHERE id = ?', [String(req.params.id || '')]);
    if (!row) return sendError(res, 404, 'post_not_found', '피드백 글을 찾을 수 없어요.');
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    if (b.status === undefined && b.adminReply === undefined && b.isHidden === undefined && b.admin_reply === undefined && b.is_hidden === undefined) {
      return sendError(res, 400, 'nothing_to_update', '변경할 값을 보내 주세요.');
    }
    let status = row.status;
    if (b.status !== undefined) {
      if (!FB_STATUSES.includes(String(b.status))) return sendError(res, 400, 'bad_status', '상태 값이 올바르지 않아요.');
      status = String(b.status);
    }
    let reply = row.admin_reply || '';
    let repliedAt = row.admin_replied_at || null;
    const rawReply = b.adminReply !== undefined ? b.adminReply : b.admin_reply;
    if (rawReply !== undefined) {
      if (typeof rawReply !== 'string') return sendError(res, 400, 'bad_reply', '관리자 답변은 글자로 적어 주세요.');
      if (rawReply.length > FB_REPLY_MAX) return sendError(res, 400, 'reply_too_long', '관리자 답변은 ' + FB_REPLY_MAX + '자 안으로 적어 주세요.');
      const nextReply = cleanText(rawReply, FB_REPLY_MAX);
      if (nextReply !== reply) {
        reply = nextReply;
        repliedAt = nextReply ? now() : null;
      } else if (nextReply && !repliedAt) {
        repliedAt = now();
      }
    }
    let hidden = row.is_hidden ? 1 : 0;
    const rawHidden = b.isHidden !== undefined ? b.isHidden : b.is_hidden;
    if (rawHidden !== undefined) {
      if (!(typeof rawHidden === 'boolean' || rawHidden === 0 || rawHidden === 1)) return sendError(res, 400, 'bad_hidden', '숨김 값은 true 또는 false 로 보내 주세요.');
      hidden = (rawHidden === true || rawHidden === 1) ? 1 : 0;
    }
    db.run('UPDATE feedback_posts SET status = ?, admin_reply = ?, admin_replied_at = ?, is_hidden = ?, updated_at = ? WHERE id = ?', [status, reply, repliedAt, hidden, now(), row.id]);
    const updated = db.get('SELECT * FROM feedback_posts WHERE id = ?', [row.id]);
    res.json({ ok: true, post: serializeFeedbackAdmin(updated) });
  });

  app.delete('/api/admin/feedback/:id', requireAdmin, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const row = db.get('SELECT * FROM feedback_posts WHERE id = ?', [String(req.params.id || '')]);
    if (!row) return sendError(res, 404, 'post_not_found', '피드백 글을 찾을 수 없어요.');
    const commentsDeleted = feedbackCommentCount(row.id, true);
    db.run('DELETE FROM feedback_comments WHERE post_id = ?', [row.id]);
    db.run('DELETE FROM feedback_posts WHERE id = ?', [row.id]);
    res.json({ ok: true, deleted: true, id: row.id, commentsDeleted });
  });

  app.patch('/api/admin/feedback/comments/:commentId', requireAdmin, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const c = db.get('SELECT * FROM feedback_comments WHERE id = ?', [String(req.params.commentId || '')]);
    if (!c) return sendError(res, 404, 'comment_not_found', '댓글을 찾을 수 없어요.');
    const b = req.body && typeof req.body === 'object' ? req.body : {};
    const rawHidden = b.isHidden !== undefined ? b.isHidden : b.is_hidden;
    if (!(typeof rawHidden === 'boolean' || rawHidden === 0 || rawHidden === 1)) return sendError(res, 400, 'bad_hidden', '숨김 값은 true 또는 false 로 보내 주세요.');
    const hidden = (rawHidden === true || rawHidden === 1) ? 1 : 0;
    db.run('UPDATE feedback_comments SET is_hidden = ? WHERE id = ?', [hidden, c.id]);
    db.run('UPDATE feedback_posts SET updated_at = ? WHERE id = ?', [now(), c.post_id]);
    const updated = db.get('SELECT * FROM feedback_comments WHERE id = ?', [c.id]);
    res.json({ ok: true, comment: serializeFeedbackComment(updated) });
  });

  app.delete('/api/admin/feedback/comments/:commentId', requireAdmin, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const c = db.get('SELECT * FROM feedback_comments WHERE id = ?', [String(req.params.commentId || '')]);
    if (!c) return sendError(res, 404, 'comment_not_found', '댓글을 찾을 수 없어요.');
    db.run('DELETE FROM feedback_comments WHERE id = ?', [c.id]);
    db.run('UPDATE feedback_posts SET updated_at = ? WHERE id = ?', [now(), c.post_id]);
    res.json({ ok: true, deleted: true, id: c.id, postId: c.post_id });
  });

  app.use('/api', (req, res) => sendError(res, 404, 'not_found', '없는 주소예요.'));

  /* 정적 파일 · SPA 첫 화면 */
  /* ── 5: 공개 읽기 전용 회의록 공유 카드 페이지 (/s/:shareId) ── */
  app.get('/s/:shareId', (req, res) => {
    const row = db.get('SELECT * FROM shared_summaries WHERE share_id = ?', [String(req.params.shareId || '')]);
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', CSP);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
    if (!row) return res.status(404).send(sharecard.renderShareNotFoundHtml());
    res.status(200).send(sharecard.renderShareHtml({ roomTitle: row.room_title, body: row.body, createdAt: row.created_at, shareId: row.share_id, baseUrl: publicBaseUrl(req) }));
  });
  app.get('/admin.html', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', CSP);
    res.sendFile(path.join(publicDir, 'admin.html'));
  });
  /* ── 🌐 SEO 크롤러 안내 파일 — 문자셋(UTF-8)을 명시해 내려준다 ── */
  app.get('/robots.txt', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.sendFile(path.join(publicDir, 'robots.txt'));
  });
  app.get('/sitemap.xml', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/xml; charset=utf-8');
    res.sendFile(path.join(publicDir, 'sitemap.xml'));
  });
  /* ── 📱 PWA 매니페스트 — application/manifest+json; charset=utf-8 ── */
  app.get('/manifest.webmanifest', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.sendFile(path.join(publicDir, 'manifest.webmanifest'));
  });
  /* ── 💰 ads.txt — 저장/자동 생성 내용, 설정 전에는 404(빈 본문·오류 미노출) ── */
  app.get('/ads.txt', (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    try {
      const txt = adsSvc.buildAdsTxt(readAdsSettings());
      if (!txt) return res.status(404).send('');
      return res.status(200).send(txt);
    } catch (e) {
      return res.status(404).send('');
    }
  });
  /* ── 📚 가이드 허브 — /guides · /guides/ → public/guides/index.html ── */
  app.get(['/guides', '/guides/'], (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', CSP);
    res.sendFile(path.join(publicDir, 'guides', 'index.html'));
  });
  app.use(express.static(publicDir, {
    index: false, etag: true, lastModified: false,
    setHeaders(res, filePath) {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
      if (/\.html?$/i.test(filePath)) res.setHeader('Content-Security-Policy', CSP);
    },
  }));
  app.get(['/', '/index.html'], (req, res) => {
    res.setHeader('Cache-Control', 'no-store, max-age=0');
    res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', CSP);
    res.sendFile(path.join(publicDir, 'index.html'));
  });
  app.get('/room/:id', (req, res) => res.redirect(302, '/?room=' + encodeURIComponent(req.params.id)));

  /* JSON 파싱 오류·서버 오류 */
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.too.large') {
      if (req.path && req.path.endsWith('/upload')) return sendError(res, 413, 'too_large', '파일이 너무 커요. 최대 10MB까지 올릴 수 있어요.');
      return sendError(res, 413, 'too_large', '요청이 너무 커요.');
    }
    if (err && err instanceof SyntaxError) return sendError(res, 400, 'invalid_json', '요청 형식이 올바르지 않아요.');
    if (!silent) console.error('[biseotalk] unhandled error:', err && err.message);
    if (res.headersSent) return;
    sendError(res, 500, 'server_error', '서버에서 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.');
  });

  /* ── HTTP + WebSocket 서버 ──────────────────────────────────────── */
  const server = http.createServer(app);
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  /* 2027-01-02 — WebSocket 연결 유지 핑(30초) · 끊긴 좀비 연결 정리 */
  let wsPingTimer = null;

  server.on('upgrade', (req, socket, head) => {
    let u;
    try { u = new URL(req.url, 'http://localhost'); } catch (e) { socket.destroy(); return; }
    if (u.pathname !== '/ws') { socket.write('HTTP/1.1 404 Not Found\r\n\r\n'); socket.destroy(); return; }
    const roomId = u.searchParams.get('room') || '';
    const token = u.searchParams.get('token') || '';
    const auth = resolveAuth(roomId, token);
    if (!auth) {
      socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      ws.meta = { roomId, memberId: auth.memberId, name: auth.name, isOwner: auth.isOwner };
      wss.emit('connection', ws, req);
    });
  });

  wss.on('connection', (ws) => {
    const meta = ws.meta;
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    if (!clients.has(meta.roomId)) clients.set(meta.roomId, new Set());
    clients.get(meta.roomId).add(ws);
    const online = onlineIdsFor(meta.roomId);
    try {
      ws.send(JSON.stringify({ type: 'hello', me: { id: meta.memberId, name: meta.name, isOwner: meta.isOwner }, onlineMemberIds: online }));
    } catch (e) { /* ignore */ }
    broadcastPresence(meta.roomId);

    ws.on('message', (raw) => {
      let data = null;
      try { data = JSON.parse(String(raw)); } catch (e) { return; }
      if (data && data.type === 'ping') {
        try { ws.send(JSON.stringify({ type: 'pong', t: now() })); } catch (e) { /* ignore */ }
      }
    });
    ws.on('close', () => {
      const set = clients.get(meta.roomId);
      if (set) {
        set.delete(ws);
        if (!set.size) clients.delete(meta.roomId);
      }
      broadcastPresence(meta.roomId);
    });
    ws.on('error', () => { /* close 가 정리 */ });
  });

  wsPingTimer = setInterval(() => {
    for (const ws of wss.clients) {
      if (ws.isAlive === false) { try { ws.terminate(); } catch (e) { /* ignore */ } continue; }
      ws.isAlive = false;
      try { ws.ping(); } catch (e) { /* ignore */ }
    }
  }, wsPingIntervalMs);
  if (wsPingTimer.unref) wsPingTimer.unref();

  /* ── 만료 정리 (기동 시 + 1시간 주기) ───────────────────────────── */
  let purgeTimer = null;
  try { purgeExpired(); } catch (e) { /* ignore */ }

  let started = false;
  let actualPort = opts.port || 0;

  function start() {
    return new Promise((resolve, reject) => {
      if (started) return resolve({ port: actualPort });
      const port = opts.port !== undefined ? opts.port : Number(process.env.PORT || 3007);
      const host = opts.host || '0.0.0.0';
      server.once('error', reject);
      server.listen(port, host, () => {
        started = true;
        actualPort = server.address().port;
        purgeTimer = setInterval(() => { try { purgeExpired(); } catch (e) { /* ignore */ } }, RATE_CHECK_MS);
        if (purgeTimer.unref) purgeTimer.unref();
        resolve({ port: actualPort });
      });
    });
  }

  function close() {
    return new Promise((resolve) => {
      if (purgeTimer) clearInterval(purgeTimer);
      if (wsPingTimer) { clearInterval(wsPingTimer); wsPingTimer = null; }
      for (const [roomId] of extStreams) closeRoomExternalStreams(roomId);
      for (const ws of wss.clients) { try { ws.terminate(); } catch (e) { /* ignore */ } }
      try { wss.close(); } catch (e) { /* ignore */ }
      const done = () => { try { db.close(); } catch (e) { /* ignore */ } resolve(); };
      if (!started) return done();
      started = false;
      server.close(() => done());
      // keep-alive 연결이 남아 있으면 강제로 닫는다
      if (typeof server.closeAllConnections === 'function') setTimeout(() => { try { server.closeAllConnections(); } catch (e) { /* ignore */ } }, 50);
    });
  }

  return {
    app, server, wss, db, dataDir, masterKey, vapid, summarizingRooms, extStreams, extStreamHeartbeatMs,
    personalWhLimiter, personalWhRateLimit, feedbackPostLimiter, feedbackCommentLimiter,
    start, close, purgeExpired, busyRooms,
    get port() { return actualPort; },
    version: VERSION,
  };
}

module.exports = { createBiseoServer, VERSION, ALLOWED_EXPIRES };

/* ── 직접 실행 (node server.js) ───────────────────────────────────── */
if (require.main === module) {
  (async () => {
    const srv = await createBiseoServer({});
    const { port } = await srv.start();
    console.log('비서톡(BiseoTalk) 서버 v' + VERSION + ' — http://localhost:' + port + ' (port ' + port + ')');
    const shutdown = async () => {
      try { await srv.close(); } catch (e) { /* ignore */ }
      process.exit(0);
    };
    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
    process.on('unhandledRejection', (e) => {
      console.error('[biseotalk] unhandledRejection:', e && e.message);
    });
  })().catch((e) => {
    console.error('[biseotalk] 시작 실패:', e && e.message);
    process.exit(1);
  });
}
