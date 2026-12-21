'use strict';

const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const db = require('./db');
const { ApiError, nid, now, readBody, readJson, str, isHttpUrl, SECURITY_HEADERS } = require('./util');
const auth = require('./auth');
const teams = require('./teams');
const docs = require('./docs');

function maxBoardBytes() {
  const mb = Number(process.env.MAX_BOARD_FILE_MB) || 20;
  return Math.max(1, mb) * 1024 * 1024;
}

function userName(userId) {
  const u = db.q1('SELECT name, email FROM users WHERE id = ?', [userId]);
  return u ? (u.name || (u.email ? u.email.split('@')[0] : '팀원')) : '팀원';
}

function roomKeyFor(teamId, projectId) {
  return projectId ? 'site:' + projectId : 'team:' + teamId;
}

function canAccessRoom(userId, roomKey) {
  const idx = String(roomKey || '').indexOf(':');
  if (idx < 1) return false;
  const kind = roomKey.slice(0, idx);
  const id = roomKey.slice(idx + 1);
  if (kind === 'team') return Boolean(teams.getMembership(id, userId));
  if (kind === 'site') {
    const p = db.q1('SELECT * FROM projects WHERE id = ?', [id]);
    return Boolean(p && teams.getMembership(p.team_id, userId));
  }
  return false;
}

/* ── WebSocket 허브 ──────────────────────────────────────────────── */
function createHub() {
  const wss = new WebSocketServer({ noServer: true });
  const byUser = new Map(); // userId -> Set<ws>

  function send(ws, obj) {
    try {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj));
    } catch (e) {}
  }

  function broadcastRoom(roomKey, obj) {
    wss.clients.forEach((ws) => {
      if (ws.readyState === 1 && ws._rooms && ws._rooms.has(roomKey)) send(ws, obj);
    });
  }

  function broadcastAll(arg1, arg2) {
    const pred = typeof arg1 === 'function' ? arg1 : null;
    const obj = pred ? arg2 : arg1;
    wss.clients.forEach((ws) => {
      if (ws.readyState !== 1) return;
      if (pred && !pred(ws)) return;
      send(ws, obj);
    });
  }

  function sendToUser(userId, obj) {
    const set = byUser.get(userId);
    if (!set) return;
    set.forEach((ws) => send(ws, obj));
  }

  function isOnline(userId) {
    const set = byUser.get(userId);
    return Boolean(set && set.size);
  }

  async function handleWsMessage(ws, raw) {
    const user = ws._user;
    let msg;
    try { msg = JSON.parse(String(raw)); } catch (e) { return; }
    if (!msg || typeof msg !== 'object') return;
    const type = msg.type;
    try {
      if (type === 'ping') {
        send(ws, { type: 'pong', t: now() });
        return;
      }
      if (type === 'subscribe') {
        const rooms = Array.isArray(msg.rooms) ? msg.rooms.slice(0, 100) : [];
        const ok = [];
        const rejected = [];
        rooms.forEach((rk) => {
          if (typeof rk === 'string' && canAccessRoom(user.id, rk)) { ws._rooms.add(rk); ok.push(rk); }
          else rejected.push(rk);
        });
        send(ws, { type: 'subscribed', rooms: ok, rejected });
        return;
      }
      if (type === 'unsubscribe') {
        (Array.isArray(msg.rooms) ? msg.rooms : []).forEach((rk) => ws._rooms.delete(rk));
        send(ws, { type: 'unsubscribed', rooms: Array.isArray(msg.rooms) ? msg.rooms : [] });
        return;
      }
      if (type === 'chat_send') {
        const out = createChatMessage(msg.teamId, msg.projectId, user, msg.body);
        send(ws, { type: 'chat_ack', clientId: msg.clientId || null, ...out });
        broadcastRoom(out.roomKey, { type: 'chat_message', ...out });
        return;
      }
      if (type === 'dm_send') {
        const out = createDmMessage(user, msg.recipientId, msg.body, msg.teamId);
        send(ws, { type: 'dm_ack', clientId: msg.clientId || null, message: out });
        sendToUser(out.toId, { type: 'dm_message', message: out });
        if (out.toId !== out.fromId) sendToUser(out.fromId, { type: 'dm_message', message: out });
        return;
      }
      if (type === 'dm_read') {
        const out = markDmRead(user.id, str(msg.userId, 40));
        if (out) {
          sendToUser(out.otherId, { type: 'dm_read', by: user.id, at: out.at, count: out.count });
          send(ws, { type: 'dm_read_ack', userId: out.otherId, at: out.at, count: out.count });
        }
        return;
      }
      if (type === 'mark_read') {
        const teamId = str(msg.teamId, 40);
        if (!teams.getMembership(teamId, user.id)) return;
        const projectId = str(msg.projectId, 40) || null;
        const rk = roomKeyFor(teamId, projectId);
        const t = now();
        db.run('INSERT INTO chat_reads(user_id, room_key, last_read_at) VALUES (?,?,?) ON CONFLICT(user_id, room_key) DO UPDATE SET last_read_at = MAX(last_read_at, excluded.last_read_at)', [user.id, rk, t]);
        send(ws, { type: 'chat_read_ack', roomKey: rk, lastReadAt: t });
        broadcastRoom(rk, { type: 'chat_read', roomKey: rk, userId: user.id, lastReadAt: t });
        return;
      }
    } catch (e) {
      send(ws, { type: 'error', code: e.code || 'ws_error', message: e.message || '오류가 났어요', clientId: msg.clientId || null });
    }
  }

  function attach(ws, user) {
    ws._user = { id: user.id, name: user.name || '' };
    ws._rooms = new Set();
    ws._isAlive = true;
    if (!byUser.has(user.id)) byUser.set(user.id, new Set());
    byUser.get(user.id).add(ws);
    ws.on('pong', () => { ws._isAlive = true; });
    ws.on('message', (raw) => { handleWsMessage(ws, raw); });
    ws.on('close', () => {
      const set = byUser.get(user.id);
      if (set) { set.delete(ws); if (!set.size) byUser.delete(user.id); }
    });
    ws.on('error', () => {});
    send(ws, { type: 'hello', user: { id: user.id, name: user.name || '' }, serverTime: now() });
  }

  const interval = setInterval(() => {
    wss.clients.forEach((ws) => {
      if (ws._isAlive === false) { try { ws.terminate(); } catch (e) {} return; }
      ws._isAlive = false;
      try { ws.ping(); } catch (e) {}
    });
  }, 30000);
  if (interval.unref) interval.unref();

  return { wss, attach, broadcastRoom, broadcastAll, sendToUser, isOnline };
}

/* ── 채팅 ────────────────────────────────────────────────────────── */
function serializeChat(a) {
  return {
    id: a.id,
    teamId: a.team_id,
    projectId: a.project_id || null,
    roomKey: roomKeyFor(a.team_id, a.project_id || null),
    userId: a.user_id,
    userName: userName(a.user_id),
    body: a.body,
    createdAt: a.created_at
  };
}

function createChatMessage(teamId, projectId, user, bodyRaw) {
  teamId = str(teamId, 40);
  const member = teams.getMembership(teamId, user.id);
  if (!member) throw new ApiError(403, 'not_team_member', '이 팀의 팀원만 채팅할 수 있어요');
  projectId = str(projectId, 40) || null;
  if (projectId) {
    const p = db.q1('SELECT * FROM projects WHERE id = ? AND team_id = ?', [projectId, teamId]);
    if (!p) throw new ApiError(400, 'invalid_site', '이 팀의 현장이 아니에요');
  }
  const body = str(bodyRaw, 2000);
  if (!body) throw new ApiError(400, 'message_required', '메시지를 입력해 주세요');
  const id = nid('c');
  const t = now();
  db.run('INSERT INTO chat_messages(id, team_id, project_id, user_id, body, created_at) VALUES (?,?,?,?,?,?)', [id, teamId, projectId, user.id, body, t]);
  const row = db.q1('SELECT * FROM chat_messages WHERE id = ?', [id]);
  return { teamId, projectId, roomKey: roomKeyFor(teamId, projectId), message: serializeChat(row) };
}

/* ── 쪽지함(1:1) ─────────────────────────────────────────────────── */
function shareTeam(aId, bId) {
  return db.q1(
    "SELECT a.team_id FROM team_members a JOIN team_members b ON a.team_id = b.team_id " +
    "WHERE a.user_id = ? AND b.user_id = ? AND a.status = 'active' AND b.status = 'active' LIMIT 1",
    [aId, bId]
  );
}

function serializeDm(m) {
  return {
    id: m.id,
    teamId: m.team_id || null,
    fromId: m.sender_id,
    toId: m.recipient_id,
    fromName: userName(m.sender_id),
    toName: userName(m.recipient_id),
    body: m.body,
    createdAt: m.created_at,
    readAt: m.read_at || null
  };
}

function createDmMessage(sender, recipientId, bodyRaw, teamIdRaw) {
  recipientId = str(recipientId, 40);
  if (!recipientId) throw new ApiError(400, 'recipient_required', '받는 사람을 골라 주세요');
  if (recipientId === sender.id) throw new ApiError(400, 'cannot_dm_self', '본인에게는 쪽지를 보낼 수 없어요');
  const recipient = db.q1("SELECT * FROM users WHERE id = ? AND status = 'active'", [recipientId]);
  if (!recipient) throw new ApiError(404, 'recipient_not_found', '받는 사람을 찾을 수 없어요');
  const common = shareTeam(sender.id, recipientId);
  if (!common) throw new ApiError(403, 'not_team_member', '같은 팀의 팀원에게만 쪽지를 보낼 수 있어요');
  const body = str(bodyRaw, 2000);
  if (!body) throw new ApiError(400, 'message_required', '쪽지 내용을 입력해 주세요');
  const id = nid('d');
  const t = now();
  db.run('INSERT INTO direct_messages(id, team_id, sender_id, recipient_id, body, created_at) VALUES (?,?,?,?,?,?)', [
    id, str(teamIdRaw, 40) || common.team_id, sender.id, recipientId, body, t
  ]);
  return serializeDm(db.q1('SELECT * FROM direct_messages WHERE id = ?', [id]));
}

function markDmRead(readerId, otherUserId) {
  const other = str(otherUserId, 40);
  if (!other) return null;
  const t = now();
  const res = db.run('UPDATE direct_messages SET read_at = ? WHERE sender_id = ? AND recipient_id = ? AND read_at IS NULL', [t, other, readerId]);
  return { otherId: other, at: t, count: Number(res) || 0 };
}

/* ── 공지사항 ────────────────────────────────────────────────────── */
function serializeAnnouncement(a, files) {
  const proj = a.project_id ? db.q1('SELECT name FROM projects WHERE id = ?', [a.project_id]) : null;
  return {
    id: a.id,
    teamId: a.team_id,
    projectId: a.project_id || null,
    projectName: proj ? proj.name : '',
    title: a.title,
    body: a.body || '',
    address: a.address || '',
    mapUrl: a.map_url || '',
    meetAt: a.meet_at || '',
    authorId: a.author_id,
    authorName: userName(a.author_id),
    createdAt: a.created_at,
    updatedAt: a.updated_at || a.created_at,
    files: (files || []).map((f) => ({
      id: f.id,
      fileName: f.file_name,
      mime: f.mime,
      size: Number(f.size),
      kind: f.kind,
      fileviewCompatible: Boolean(f.fileview_compatible),
      viewUrl: '/api/board/files/' + f.id,
      createdAt: f.created_at
    }))
  };
}

function filesOfAnnouncement(aid) {
  return db.q('SELECT * FROM announcement_files WHERE announcement_id = ? ORDER BY created_at ASC', [aid]);
}

function register(router) {
  /* ── 공지사항 ── */
  router.add('GET', '/api/teams/:id/announcements', async (ctx) => {
    const { team } = teams.requireMember(ctx, ctx.params.id);
    const projectId = str(ctx.query.get('projectId'), 40);
    let sql = 'SELECT * FROM announcements WHERE team_id = ? AND deleted_at IS NULL';
    const qp = [team.id];
    if (projectId) { sql += ' AND (project_id = ? OR project_id IS NULL)'; qp.push(projectId); }
    sql += ' ORDER BY created_at DESC LIMIT 200';
    const rows = db.q(sql, qp).map((a) => serializeAnnouncement(a, filesOfAnnouncement(a.id)));
    return { ok: true, announcements: rows };
  });

  router.add('POST', '/api/teams/:id/announcements', async (ctx) => {
    const { user, team } = teams.requireAdmin(ctx, ctx.params.id);
    const b = await readJson(ctx.req, 128 * 1024);
    const title = str(b.title, 100);
    if (!title) throw new ApiError(400, 'title_required', '공지 제목을 입력해 주세요');
    const mapUrl = str(b.mapUrl, 500);
    if (mapUrl && !isHttpUrl(mapUrl)) throw new ApiError(400, 'invalid_map_url', '지도 링크는 http:// 또는 https:// 주소만 넣을 수 있어요');
    let projectId = str(b.projectId, 40) || null;
    if (projectId) {
      const p = db.q1('SELECT * FROM projects WHERE id = ? AND team_id = ?', [projectId, team.id]);
      if (!p) throw new ApiError(400, 'invalid_site', '이 팀의 현장이 아니에요');
    }
    const id = nid('n');
    const t = now();
    db.run(
      'INSERT INTO announcements(id, team_id, project_id, title, body, address, map_url, meet_at, author_id, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [id, team.id, projectId, title, str(b.body, 4000), str(b.address, 200), mapUrl, str(b.meetAt, 40), user.id, t, t]
    );
    const ann = serializeAnnouncement(db.q1('SELECT * FROM announcements WHERE id = ?', [id]), []);
    ctx.hub.broadcastRoom('team:' + team.id, { type: 'announcement', teamId: team.id, announcement: ann });
    return { ok: true, announcement: ann };
  });

  router.add('DELETE', '/api/teams/:id/announcements/:aid', async (ctx) => {
    const { user, team, member } = teams.requireMember(ctx, ctx.params.id);
    const a = db.q1('SELECT * FROM announcements WHERE id = ? AND team_id = ? AND deleted_at IS NULL', [ctx.params.aid, team.id]);
    if (!a) throw new ApiError(404, 'announcement_not_found', '공지를 찾을 수 없어요');
    if (member.role !== 'admin' && a.author_id !== user.id) throw new ApiError(403, 'forbidden', '관리자만 공지를 지울 수 있어요');
    db.run('UPDATE announcements SET deleted_at = ? WHERE id = ?', [now(), a.id]);
    return { ok: true };
  });

  router.add('POST', '/api/teams/:id/announcements/:aid/files', async (ctx) => {
    const { user, team } = teams.requireAdmin(ctx, ctx.params.id);
    const a = db.q1('SELECT * FROM announcements WHERE id = ? AND team_id = ? AND deleted_at IS NULL', [ctx.params.aid, team.id]);
    if (!a) throw new ApiError(404, 'announcement_not_found', '공지를 찾을 수 없어요');
    const payload = await docs.readUploadPayload(ctx.req, ctx.url, maxBoardBytes());
    if (!payload.buf.length) throw new ApiError(400, 'file_required', '파일이 비어 있어요');
    const sniffed = docs.sniffBoardFile(payload.buf, payload.fileName);
    if (!sniffed) {
      throw new ApiError(415, 'unsupported_file_type', '도면(DWG·DXF)·PDF·이미지·문서(HWP·HWPX·DOCX·XLSX·PPTX·TXT) 파일만 올릴 수 있어요');
    }
    const fid = nid('f');
    const stored = path.posix.join('boards', team.id, fid + sniffed.ext);
    docs.writePrivate(stored, payload.buf);
    db.run(
      'INSERT INTO announcement_files(id, announcement_id, team_id, uploader_id, file_name, stored_name, mime, size, kind, fileview_compatible, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      [fid, a.id, team.id, user.id, payload.fileName, stored, sniffed.mime, payload.buf.length, sniffed.kind, sniffed.fileview ? 1 : 0, now()]
    );
    const f = db.q1('SELECT * FROM announcement_files WHERE id = ?', [fid]);
    const file = {
      id: f.id, fileName: f.file_name, mime: f.mime, size: Number(f.size), kind: f.kind,
      fileviewCompatible: Boolean(f.fileview_compatible), viewUrl: '/api/board/files/' + f.id, createdAt: f.created_at
    };
    ctx.hub.broadcastRoom('team:' + team.id, { type: 'announcement', teamId: team.id, announcement: serializeAnnouncement(a, filesOfAnnouncement(a.id)) });
    return { ok: true, file };
  });

  router.add('DELETE', '/api/teams/:id/announcements/:aid/files/:fid', async (ctx) => {
    const { team } = teams.requireAdmin(ctx, ctx.params.id);
    const f = db.q1('SELECT * FROM announcement_files WHERE id = ? AND announcement_id = ? AND team_id = ?', [ctx.params.fid, ctx.params.aid, team.id]);
    if (!f) throw new ApiError(404, 'file_not_found', '첨부 파일을 찾을 수 없어요');
    db.run('DELETE FROM announcement_files WHERE id = ?', [f.id]);
    docs.removePrivate(f.stored_name);
    return { ok: true };
  });

  router.add('GET', '/api/board/files/:fileId', async (ctx) => {
    const user = auth.requireUser(ctx);
    const f = db.q1('SELECT * FROM announcement_files WHERE id = ?', [ctx.params.fileId]);
    if (!f) throw new ApiError(404, 'file_not_found', '첨부 파일을 찾을 수 없어요');
    const mem = teams.getMembership(f.team_id, user.id);
    if (!mem) throw new ApiError(403, 'not_team_member', '이 팀의 팀원만 첨부 파일을 볼 수 있어요');
    const buf = docs.readPrivate(f.stored_name);
    if (!buf) throw new ApiError(404, 'file_missing', '저장된 파일을 찾을 수 없어요');
    for (const k of Object.keys(SECURITY_HEADERS)) ctx.res.setHeader(k, SECURITY_HEADERS[k]);
    ctx.res.setHeader('Content-Type', f.mime);
    ctx.res.setHeader('Content-Length', buf.length);
    ctx.res.setHeader('Content-Disposition', docs.contentDisposition(f.file_name, true));
    ctx.res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    ctx.res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    ctx.res.writeHead(200);
    ctx.res.end(buf);
  });

  /* ── 팀/현장 채팅 ── */
  router.add('GET', '/api/teams/:id/chat/rooms', async (ctx) => {
    const { user, team } = teams.requireMember(ctx, ctx.params.id);
    const projects = db.q("SELECT id, name FROM projects WHERE team_id = ? AND status = 'active' ORDER BY created_at ASC", [team.id]);
    const rooms = [{ key: 'team:' + team.id, teamId: team.id, projectId: null, name: team.name + ' 전체방' }]
      .concat(projects.map((p) => ({ key: 'site:' + p.id, teamId: team.id, projectId: p.id, name: p.name + ' 현장방' })));
    const out = rooms.map((r) => {
      const last = r.projectId
        ? db.q1('SELECT * FROM chat_messages WHERE team_id = ? AND project_id = ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1', [team.id, r.projectId])
        : db.q1('SELECT * FROM chat_messages WHERE team_id = ? AND project_id IS NULL AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 1', [team.id]);
      const read = db.q1('SELECT last_read_at FROM chat_reads WHERE user_id = ? AND room_key = ?', [user.id, r.key]);
      const lastReadAt = read ? Number(read.last_read_at) : 0;
      const un = r.projectId
        ? db.q1('SELECT COUNT(*) AS c FROM chat_messages WHERE team_id = ? AND project_id = ? AND created_at > ? AND user_id <> ?', [team.id, r.projectId, lastReadAt, user.id])
        : db.q1('SELECT COUNT(*) AS c FROM chat_messages WHERE team_id = ? AND project_id IS NULL AND created_at > ? AND user_id <> ?', [team.id, lastReadAt, user.id]);
      return {
        key: r.key, teamId: r.teamId, projectId: r.projectId, name: r.name,
        lastReadAt,
        unread: Number(un ? un.c : 0),
        lastMessage: last ? serializeChat(last) : null
      };
    });
    return { ok: true, rooms: out };
  });

  router.add('GET', '/api/teams/:id/chat', async (ctx) => {
    const { team } = teams.requireMember(ctx, ctx.params.id);
    const projectId = str(ctx.query.get('projectId'), 40) || null;
    const limit = Math.min(200, Math.max(1, Number(ctx.query.get('limit')) || 100));
    const before = Number(ctx.query.get('before')) || 0;
    let sql = 'SELECT * FROM chat_messages WHERE team_id = ? AND deleted_at IS NULL';
    const qp = [team.id];
    if (projectId) { sql += ' AND project_id = ?'; qp.push(projectId); } else { sql += ' AND project_id IS NULL'; }
    if (before) { sql += ' AND created_at < ?'; qp.push(before); }
    sql += ' ORDER BY created_at DESC LIMIT ' + limit;
    const msgs = db.q(sql, qp).map(serializeChat).reverse();
    return { ok: true, roomKey: roomKeyFor(team.id, projectId), messages: msgs };
  });

  router.add('POST', '/api/teams/:id/chat', async (ctx) => {
    const { user, team } = teams.requireMember(ctx, ctx.params.id);
    const b = await readJson(ctx.req, 64 * 1024);
    const out = createChatMessage(team.id, b.projectId, user, b.body);
    ctx.hub.broadcastRoom(out.roomKey, { type: 'chat_message', ...out });
    return { ok: true, message: out.message };
  });

  router.add('POST', '/api/teams/:id/chat/read', async (ctx) => {
    const { user, team } = teams.requireMember(ctx, ctx.params.id);
    const b = await readJson(ctx.req, 16 * 1024);
    const projectId = str(b.projectId, 40) || null;
    const rk = roomKeyFor(team.id, projectId);
    const t = now();
    db.run('INSERT INTO chat_reads(user_id, room_key, last_read_at) VALUES (?,?,?) ON CONFLICT(user_id, room_key) DO UPDATE SET last_read_at = MAX(last_read_at, excluded.last_read_at)', [user.id, rk, t]);
    ctx.hub.broadcastRoom(rk, { type: 'chat_read', roomKey: rk, userId: user.id, lastReadAt: t });
    return { ok: true, roomKey: rk, lastReadAt: t };
  });

  /* ── 1:1 쪽지함 ── */
  router.add('GET', '/api/dm/threads', async (ctx) => {
    const user = auth.requireUser(ctx);
    const rows = db.q(
      'SELECT * FROM direct_messages WHERE sender_id = ? OR recipient_id = ? ORDER BY created_at DESC LIMIT 500',
      [user.id, user.id]
    );
    const map = new Map();
    rows.forEach((m) => {
      const other = m.sender_id === user.id ? m.recipient_id : m.sender_id;
      if (!map.has(other)) map.set(other, { userId: other, name: userName(other), lastMessage: null, unread: 0, updatedAt: 0 });
      const th = map.get(other);
      if (!th.lastMessage) { th.lastMessage = serializeDm(m); th.updatedAt = m.created_at; }
      if (m.recipient_id === user.id && !m.read_at) th.unread += 1;
    });
    const threads = Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
    const totalUnread = threads.reduce((s, t) => s + t.unread, 0);
    return { ok: true, threads, totalUnread };
  });

  router.add('GET', '/api/dm/unread', async (ctx) => {
    const user = auth.requireUser(ctx);
    const rows = db.q('SELECT sender_id, COUNT(*) AS c FROM direct_messages WHERE recipient_id = ? AND read_at IS NULL GROUP BY sender_id', [user.id]);
    const total = rows.reduce((s, r) => s + Number(r.c), 0);
    return { ok: true, total, byUser: rows.map((r) => ({ userId: r.sender_id, name: userName(r.sender_id), count: Number(r.c) })) };
  });

  router.add('GET', '/api/dm/with/:userId', async (ctx) => {
    const user = auth.requireUser(ctx);
    const otherId = str(ctx.params.userId, 40);
    const limit = Math.min(200, Math.max(1, Number(ctx.query.get('limit')) || 100));
    const rows = db.q(
      'SELECT * FROM direct_messages WHERE (sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?) ORDER BY created_at DESC LIMIT ' + limit,
      [user.id, otherId, otherId, user.id]
    ).map(serializeDm).reverse();
    return { ok: true, other: { userId: otherId, name: userName(otherId) }, messages: rows };
  });

  router.add('POST', '/api/dm', async (ctx) => {
    const user = auth.requireUser(ctx);
    const b = await readJson(ctx.req, 64 * 1024);
    const out = createDmMessage(user, b.recipientId, b.body, b.teamId);
    ctx.hub.sendToUser(out.toId, { type: 'dm_message', message: out });
    ctx.hub.sendToUser(out.fromId, { type: 'dm_message', message: out });
    return { ok: true, message: out };
  });

  router.add('POST', '/api/dm/read', async (ctx) => {
    const user = auth.requireUser(ctx);
    const b = await readJson(ctx.req, 16 * 1024);
    const out = markDmRead(user.id, b.userId);
    if (!out) throw new ApiError(400, 'user_required', '읽음 처리할 상대를 골라 주세요');
    ctx.hub.sendToUser(out.otherId, { type: 'dm_read', by: user.id, at: out.at, count: out.count });
    return { ok: true, ...out };
  });
}

module.exports = { register, createHub, createChatMessage, createDmMessage, markDmRead, serializeDm, serializeChat, roomKeyFor, canAccessRoom };
