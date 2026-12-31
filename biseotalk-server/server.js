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

const VERSION = '2.0.0';
const DAY_MS = 24 * 60 * 60 * 1000;
const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const ALLOWED_EXPIRES = [1, 7, 30, 90];
const MAX_MESSAGES_FOR_AI = 20;
const MAX_ORCHESTRATION_STEPS = 4; // 팀장 포함 최대 4단계 (1라운드)
const RATE_CHECK_MS = 60 * 60 * 1000; // 1시간 주기 만료 정리
const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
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
const CSP = "default-src 'self'; script-src 'self' https://static.cloudflareinsights.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss: https://cloudflareinsights.com; font-src 'self'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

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

  /* ── 선택 연동 슬롯 (환경변수가 있을 때만 켜진다 · 없으면 가짜 동작 없음) ── */
  const googleClientId = String(modelEnv.GOOGLE_CLIENT_ID || '').trim();
  const googleClientSecret = String(modelEnv.GOOGLE_CLIENT_SECRET || '').trim();
  const googleEnabled = !!(googleClientId && googleClientSecret);
  const defaultAiApiKey = String(modelEnv.DEFAULT_AI_API_KEY || '').trim();
  const defaultAiEnabled = !!defaultAiApiKey;
  const defaultAiProviderRaw = String(modelEnv.DEFAULT_AI_PROVIDER || 'gemini').trim().toLowerCase();
  const defaultAiProvider = ai.PROVIDERS[defaultAiProviderRaw] ? defaultAiProviderRaw : 'gemini';
  const defaultAiDailyLimit = Math.max(1, Math.min(500, Math.floor(Number(modelEnv.DEFAULT_AI_DAILY_LIMIT) || 20)));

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

  /* ── 2단계: 외부 비서 도우미 ─────────────────────────────────────── */
  function publicBaseUrl(req) {
    const envUrl = opts.publicUrl || process.env.BISEO_PUBLIC_URL;
    if (envUrl) return String(envUrl).replace(/\/+$/, '');
    const host = String((req && (req.headers['x-forwarded-host'] || req.headers.host)) || 'localhost').split(',')[0].trim();
    const proto = String((req && (req.headers['x-forwarded-proto'] || req.protocol)) || 'http').split(',')[0].trim();
    return proto + '://' + host;
  }

  /** 외부 비서 공개 목록 (토큰 해시·평문 미포함) */
  function listExternalBots(roomId) {
    return db.all('SELECT * FROM external_bots WHERE room_id = ? ORDER BY rowid ASC', [roomId]).map(externalSvc.publicBot);
  }

  function externalTokenFromRequest(req) {
    const h = req.headers.authorization || '';
    if (/^Bearer\s+/i.test(h)) return h.replace(/^Bearer\s+/i, '').trim();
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
    return { id: room.id, title: room.title, template: room.template, templateName: tpl.name, emoji: tpl.emoji, expiresDays: room.expires_days, createdAt: room.created_at };
  }

  /** 외부 비서가 읽는 메시지 — 최근 최대 30건, after(seq 또는 메시지 id) 다음부터 */
  function getExternalMessages(roomId, after, limit) {
    const limRaw = Number(limit);
    const lim = Number.isFinite(limRaw) && limRaw >= 1 ? Math.min(30, Math.floor(limRaw)) : 30;
    const afterStr = after === undefined || after === null ? '' : String(after).trim();
    let rows;
    if (!afterStr) {
      rows = db.all('SELECT rowid AS seq, * FROM messages WHERE room_id = ? ORDER BY rowid DESC LIMIT ?', [roomId, lim]);
      rows.reverse();
    } else {
      let afterSeq = 0;
      if (/^\d+$/.test(afterStr)) afterSeq = Number(afterStr);
      else {
        const ref = db.get('SELECT rowid AS seq FROM messages WHERE room_id = ? AND id = ?', [roomId, afterStr]);
        if (ref) afterSeq = ref.seq;
      }
      rows = db.all('SELECT rowid AS seq, * FROM messages WHERE room_id = ? AND rowid > ? ORDER BY rowid ASC LIMIT ?', [roomId, afterSeq, lim]);
    }
    const list = rows.map((r) => {
      const m = serializeMessage(r);
      m.seq = r.seq;
      return m;
    });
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
    return {
      ok: true,
      room: publicRoom(room, auth.isOwner),
      me: { id: auth.memberId, name: auth.name, role: auth.isOwner ? 'owner' : 'member' },
      members,
      assistants,
      externalBots: listExternalBots(roomId),
      messages,
      serverNow: now(),
    };
  }

  function roomStatePayload(roomId) {
    const room = db.get('SELECT * FROM rooms WHERE id = ?', [roomId]);
    if (!room) return null;
    const onlineSet = new Set(onlineIdsFor(roomId));
    const members = db.all('SELECT * FROM members WHERE room_id = ? ORDER BY rowid ASC', [roomId]).map((m) => ({
      id: m.id, name: m.name, role: m.role, joinedAt: m.joined_at, online: onlineSet.has(m.id),
    }));
    const assistants = db.all('SELECT * FROM assistants WHERE room_id = ? ORDER BY rowid ASC', [roomId]).map((a) => serializeAssistant(a, room));
    return { type: 'room_updated', room: publicRoom(room, false), members, assistants, externalBots: listExternalBots(roomId) };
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
    const expiresAt = createdAt + room.expires_days * DAY_MS;
    const attachment = m.attachment && m.attachment.id
      ? { id: m.attachment.id, name: m.attachment.name, size: m.attachment.size, mime: m.attachment.mime, kind: m.attachment.kind }
      : null;
    db.run(
      'INSERT INTO messages (id, room_id, author_type, author_id, author_name, body, meta, reply_to_id, attachment_json, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [id, roomId, m.authorType, m.authorId || null, m.authorName, m.body, JSON.stringify(m.meta || {}), m.replyToId || null, attachment ? JSON.stringify(attachment) : null, createdAt, expiresAt]
    );
    if (attachment) db.run('UPDATE files SET message_id = ? WHERE id = ?', [id, attachment.id]);
    const row = db.get('SELECT * FROM messages WHERE id = ?', [id]);
    const msg = serializeMessage(row);
    if (msg.replyToId) msg.replyTo = replyInfoFor(roomId, msg.replyToId);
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

  /* ── AI 실행 ────────────────────────────────────────────────────── */
  const busyRooms = new Map(); // roomId -> orchestrationId/kind

  function roomExists(roomId) {
    return !!db.get('SELECT id FROM rooms WHERE id = ?', [roomId]);
  }

  function broadcastStatus(roomId, assistant, state) {
    broadcast(roomId, { type: 'ai_status', assistantId: assistant.id, name: assistant.name, state });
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
      const text = await ai.callAI({
        provider, apiKey, system, messages, fetchImpl, env: modelEnv, timeoutMs: aiTimeout,
      });
      if (!roomExists(roomId)) return null;
      const msg = insertMessage(roomId, {
        authorType: 'ai', authorId: assistant.id, authorName: assistant.name, body: text,
        meta: Object.assign({ kind: 'ai', provider: isDefault ? 'default' : assistant.provider }, metaExtra || {}),
      });
      if (msg) broadcast(roomId, { type: 'message', message: msg });
      return msg;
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
          const ask = triggerName + '님이 팀 회의를 요청했어요.\n요청: "' + prompt + '"\n당신의 역할(' + role + ') 관점에서 핵심 의견을 3줄 이내로 간결하게 내 주세요. 다른 비서를 기다리지 말고 지금 바로 답하세요.';
          await replyOnce(roomId, a, ask, { kind: 'round', orchestrationId });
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
              text: '팀 회의 요청: "' + prompt + '"\n위 대화와 다른 비서들의 의견을 종합해서 이 방의 최종 결론을 정리해 주세요.',
            });
            const system = ai.buildTeamLeadSystemPrompt({
              assistant: { name: lead.name, roleDesc: lead.role_desc || '팀장' }, room: r, template: tpl,
            });
            const text = await ai.callAI({
              provider: lead.provider, apiKey, system, messages, fetchImpl, env: modelEnv, timeoutMs: aiTimeout,
            });
            if (roomExists(roomId)) {
              const msg = insertMessage(roomId, {
                authorType: 'ai', authorId: lead.id, authorName: lead.name, body: text,
                meta: { kind: 'conclusion', provider: lead.provider, orchestrationId },
              });
              if (msg) broadcast(roomId, { type: 'message', message: msg });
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
    if (!room) return;
    const assistants = db.all('SELECT * FROM assistants WHERE room_id = ? ORDER BY rowid ASC', [roomId]);
    if (!assistants.length) return;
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
    if (!matched.length) return;
    const canReply = (a) => (a.provider === 'default' ? defaultAiEnabled : (a.provider !== 'manual' && !!a.api_key_enc));
    const connected = matched.filter(canReply);
    const manual = matched.filter((a) => !canReply(a));
    const lead = room.team_lead_id ? connected.find((a) => a.id === room.team_lead_id) : null;
    if (lead) {
      startOrchestration(roomId, { prompt: message.body, triggerName: actor.name });
      return;
    }
    if (connected.length) {
      runSequentialReplies(roomId, connected.slice(0, MAX_ORCHESTRATION_STEPS), { triggerName: actor.name });
      return;
    }
    if (manual.length) {
      const names = manual.map((a) => a.name).join(', ');
      postSystemMessage(roomId, '💡 ' + names + '은(는) 복붙으로 대화하는 비서예요. [🤖 AI 초대 → 복사해서 대화 옮기기]에서 대화를 복사해 AI 답을 붙여넣어 주세요.', { kind: 'hint' });
    }
  }

  /* ── Express 앱 ─────────────────────────────────────────────────── */
  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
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
    res.json({ ok: true, service: 'biseotalk', name: '비서톡', version: VERSION, rooms: rooms ? rooms.n : 0, messages: messages ? messages.n : 0, uptimeSec: Math.round(process.uptime()) });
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
    const state = signState({ n: cryptoSvc.randomId('', 8), exp: now() + 10 * 60 * 1000 });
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
      return res.redirect(302, '/?login=' + encodeURIComponent(session));
    } catch (e) {
      if (!silent) console.error('[biseotalk] google callback error:', e && e.message);
      return authFailPage(res, '구글 로그인 처리 중 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.');
    }
  });
  app.get('/api/me', (req, res) => {
    const s = resolveSession(req);
    if (!s) return sendError(res, 401, 'login_required', '로그인이 필요해요.');
    res.json({ ok: true, user: { id: s.user.id, name: s.user.name, email: s.user.email, picture: s.user.picture } });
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
    const expiresDays = ALLOWED_EXPIRES.includes(Number(body.expiresDays)) ? Number(body.expiresDays) : 30;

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
      const d = Number(body.expiresDays);
      if (!ALLOWED_EXPIRES.includes(d)) return sendError(res, 400, 'bad_expires_days', '보관 기간은 1일 · 7일 · 30일 · 90일 중에서 골라 주세요.');
      expiresDays = d;
    }
    let title = room.title;
    if (body.title !== undefined) {
      const t = cleanText(body.title, 60);
      if (!t) return sendError(res, 400, 'bad_title', '방 제목을 적어 주세요.');
      title = t;
    }
    db.run('UPDATE rooms SET expires_days = ?, title = ? WHERE id = ?', [expiresDays, title, req.params.id]);
    db.run('UPDATE messages SET expires_at = created_at + ? WHERE room_id = ?', [expiresDays * DAY_MS, req.params.id]);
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
    const roomId = req.params.id;
    const filesRemoved = deleteFilesForRoom(roomId);
    db.run('DELETE FROM messages WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM external_bots WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM assistants WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM members WHERE room_id = ?', [roomId]);
    db.run('DELETE FROM rooms WHERE id = ?', [roomId]);
    busyRooms.delete(roomId);
    broadcast(roomId, { type: 'room_deleted' });
    const set = clients.get(roomId);
    if (set) {
      for (const ws of [...set]) {
        try { ws.close(4002, 'room_deleted'); } catch (e) { /* ignore */ }
      }
    }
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
    try { handleMentions(req.params.id, msg, { name: auth.name, memberId: auth.memberId }); } catch (e) { if (!silent) console.error('[biseotalk] mention error:', e && e.message); }
    res.status(201).json({ ok: true, message: msg });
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
    res.json({ ok: true, bots: listExternalBots(req.params.id), endpointUrl: publicBaseUrl(req) + '/api/mcp' });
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
    const token = cryptoSvc.randomToken('b_', 32); // 256비트 랜덤 — 응답에만 1회 반환, DB에는 해시만
    const id = cryptoSvc.randomId('x', 6);
    db.run('INSERT INTO external_bots (id, room_id, name, preset, role, permission, token_hash, enabled, last_seen_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [id, req.params.id, name, preset, role, permission, cryptoSvc.sha256(token), 1, null, now()]);
    broadcastRoomUpdated(req.params.id);
    const row = db.get('SELECT * FROM external_bots WHERE id = ?', [id]);
    const baseUrl = publicBaseUrl(req);
    res.status(201).json({
      ok: true,
      bot: externalSvc.publicBot(row),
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
    db.run('UPDATE external_bots SET enabled = ?, permission = ?, role = ? WHERE id = ?', [enabled, permission, role, bot.id]);
    broadcastRoomUpdated(req.params.id);
    const updated = db.get('SELECT * FROM external_bots WHERE id = ?', [bot.id]);
    res.json({ ok: true, bot: externalSvc.publicBot(updated) });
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
        const payload = { room: externalRoomInfo(room), bot: externalSvc.publicBot(bot), messages, latestSeq: messages.length ? messages[messages.length - 1].seq : null };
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

  /* 알 수 없는 API */
  app.use('/api', (req, res) => sendError(res, 404, 'not_found', '없는 주소예요.'));

  /* 정적 파일 · SPA 첫 화면 */
  app.use(express.static(publicDir, {
    index: false, etag: true, lastModified: false,
    setHeaders(res) {
      res.setHeader('Cache-Control', 'no-store, max-age=0');
      res.setHeader('Cloudflare-CDN-Cache-Control', 'no-store');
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
    app, server, wss, db, dataDir, masterKey,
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
