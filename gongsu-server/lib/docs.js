'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const db = require('./db');
const { ApiError, nid, now, readBody, readJson, str, sha256Hex, SECURITY_HEADERS } = require('./util');
const auth = require('./auth');
const teams = require('./teams');

const DOC_TYPES = {
  id_card: '신분증',
  bankbook: '통장사본',
  safety_training: '기초안전교육이수증',
  other: '기타'
};

const ROOT = path.join(__dirname, '..');

function privateDir() {
  return process.env.PRIVATE_DIR ? path.resolve(process.env.PRIVATE_DIR) : path.join(ROOT, 'private_uploads');
}

function maxDocBytes() {
  const mb = Number(process.env.MAX_DOC_MB) || 10;
  return Math.max(1, mb) * 1024 * 1024;
}

/* ── 파일 형식 판별(매직 바이트 기준 — 클라이언트가 보낸 MIME 을 믿지 않는다) ── */
function sniffDoc(buf) {
  if (!buf || buf.length < 4) return null;
  if (buf.slice(0, 5).toString('latin1') === '%PDF-') return { mime: 'application/pdf', ext: '.pdf', kind: 'pdf' };
  if (buf[0] === 0xFF && buf[1] === 0xD8 && buf[2] === 0xFF) return { mime: 'image/jpeg', ext: '.jpg', kind: 'image' };
  if (buf.slice(0, 8).equals(Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]))) return { mime: 'image/png', ext: '.png', kind: 'image' };
  if (buf.length >= 6) {
    const head = buf.slice(0, 6).toString('latin1');
    if (head === 'GIF87a' || head === 'GIF89a') return { mime: 'image/gif', ext: '.gif', kind: 'image' };
  }
  if (buf.length >= 12 && buf.slice(0, 4).toString('latin1') === 'RIFF' && buf.slice(8, 12).toString('latin1') === 'WEBP') {
    return { mime: 'image/webp', ext: '.webp', kind: 'image' };
  }
  return null;
}

const BOARD_EXT_KINDS = {
  '.dwg': { kind: 'drawing', mime: 'image/vnd.dwg', fileview: true },
  '.dxf': { kind: 'drawing', mime: 'application/dxf', fileview: true },
  '.hwp': { kind: 'file', mime: 'application/x-hwp', fileview: true },
  '.hwpx': { kind: 'file', mime: 'application/hwp+zip', fileview: true },
  '.docx': { kind: 'file', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', fileview: true },
  '.xlsx': { kind: 'file', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', fileview: true },
  '.pptx': { kind: 'file', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', fileview: true },
  '.pdf': { kind: 'pdf', mime: 'application/pdf', fileview: true },
  '.jpg': { kind: 'image', mime: 'image/jpeg', fileview: true },
  '.jpeg': { kind: 'image', mime: 'image/jpeg', fileview: true },
  '.png': { kind: 'image', mime: 'image/png', fileview: true },
  '.gif': { kind: 'image', mime: 'image/gif', fileview: true },
  '.webp': { kind: 'image', mime: 'image/webp', fileview: true },
  '.txt': { kind: 'file', mime: 'text/plain; charset=utf-8', fileview: true }
};

function sniffBoardFile(buf, fileName) {
  const basic = sniffDoc(buf);
  if (basic) {
    const b = { ...basic, fileview: true };
    if (basic.mime === 'image/jpeg' || basic.mime === 'image/png' || basic.mime === 'image/gif' || basic.mime === 'image/webp') b.kind = 'image';
    if (basic.mime === 'application/pdf') b.kind = 'pdf';
    return b;
  }
  const ext = path.extname(String(fileName || '')).toLowerCase();
  if (ext === '.dwg' && buf.slice(0, 4).toString('latin1').indexOf('AC10') === 0) {
    return { mime: BOARD_EXT_KINDS['.dwg'].mime, ext: '.dwg', kind: 'drawing', fileview: true };
  }
  if (buf.length >= 4 && buf[0] === 0xD0 && buf[1] === 0xCF && buf[2] === 0x11 && buf[3] === 0xE0 && ext === '.hwp') {
    return { mime: BOARD_EXT_KINDS['.hwp'].mime, ext: '.hwp', kind: 'file', fileview: true };
  }
  if (buf.slice(0, 4).toString('latin1') === 'PK\x03\x04' && (ext === '.hwpx' || ext === '.docx' || ext === '.xlsx' || ext === '.pptx')) {
    const meta = BOARD_EXT_KINDS[ext];
    return { mime: meta.mime, ext, kind: meta.kind, fileview: true };
  }
  if (ext === '.dxf' && buf.length < 64 * 1024 * 1024) {
    const head = buf.slice(0, 4096).toString('latin1');
    if (head.indexOf('SECTION') !== -1 || head.indexOf('HEADER') !== -1) {
      return { mime: BOARD_EXT_KINDS['.dxf'].mime, ext: '.dxf', kind: 'drawing', fileview: true };
    }
  }
  if (ext === '.txt' && buf.length < 5 * 1024 * 1024 && buf.slice(0, 512).indexOf(0) === -1) {
    return { mime: BOARD_EXT_KINDS['.txt'].mime, ext: '.txt', kind: 'file', fileview: true };
  }
  return null;
}

function cleanFileName(raw, fallback) {
  let s = String(raw == null ? '' : raw);
  s = s.replace(/[\r\n\t\0]/g, ' ').replace(/[\\/]/g, '_').trim();
  try { s = decodeURIComponent(s); } catch (e) {}
  s = s.replace(/[\r\n\t\0]/g, ' ').replace(/[\\/]/g, '_').trim();
  if (!s) s = fallback || 'file';
  return s.slice(0, 120);
}

function contentDisposition(fileName, inline) {
  const ascii = String(fileName).replace(/[^\x20-\x7E]/g, '_').replace(/["\\]/g, '_') || 'file';
  return (inline ? 'inline' : 'attachment') + '; filename="' + ascii + '"; filename*=UTF-8\'\'' + encodeURIComponent(fileName);
}

function writePrivate(relPath, buf) {
  const full = path.join(privateDir(), relPath);
  const base = privateDir();
  if (full.indexOf(base) !== 0) throw new ApiError(400, 'invalid_path', '잘못된 경로예요');
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, buf);
  return full;
}

function removePrivate(relPath) {
  if (!relPath) return;
  try {
    const full = path.join(privateDir(), relPath);
    if (full.indexOf(privateDir()) === 0 && fs.existsSync(full)) fs.unlinkSync(full);
  } catch (e) {}
}

function readPrivate(relPath) {
  const full = path.join(privateDir(), relPath);
  if (full.indexOf(privateDir()) !== 0) return null;
  try { return fs.readFileSync(full); } catch (e) { return null; }
}

function getDoc(id) {
  return db.q1('SELECT * FROM documents WHERE id = ?', [id]) || null;
}

function sharesOf(docId) {
  return db.q(
    'SELECT s.*, t.name AS team_name FROM doc_shares s LEFT JOIN teams t ON t.id = s.team_id WHERE s.document_id = ? ORDER BY s.approved_at ASC',
    [docId]
  ).map((s) => ({
    teamId: s.team_id,
    teamName: s.team_name || '팀',
    status: s.status,
    approvedAt: s.approved_at,
    revokedAt: s.revoked_at || null
  }));
}

function viewSummary(docId) {
  const r = db.q1('SELECT COUNT(*) AS c, MAX(ts) AS last FROM doc_view_logs WHERE document_id = ?', [docId]);
  return { viewCount: Number(r ? r.c : 0), lastViewedAt: r && r.last ? Number(r.last) : null };
}

function serializeDoc(d, withShares) {
  const vs = viewSummary(d.id);
  return {
    id: d.id,
    ownerId: d.user_id,
    docType: d.doc_type,
    docTypeLabel: DOC_TYPES[d.doc_type] || '기타',
    title: d.title || DOC_TYPES[d.doc_type] || '서류',
    fileName: d.file_name,
    mime: d.mime,
    size: Number(d.size),
    memo: d.memo || '',
    createdAt: d.created_at,
    updatedAt: d.updated_at || d.created_at,
    viewCount: vs.viewCount,
    lastViewedAt: vs.lastViewedAt,
    shares: withShares ? sharesOf(d.id) : undefined
  };
}

/* 열람 권한: 본인(소유자) 또는 — 이 서류가 '공유 승인(active)' 된 팀의 '관리자'만. */
function checkDocAccess(doc, user) {
  if (!doc || doc.deleted_at) return { ok: false, status: 404, code: 'document_not_found', message: '서류를 찾을 수 없어요' };
  if (doc.user_id === user.id) return { ok: true, owner: true, teamId: null };
  const shares = db.q('SELECT * FROM doc_shares WHERE document_id = ?', [doc.id]);
  let sawActiveShareAsPlainMember = false;
  let sawRevokedForMyAdminTeam = false;
  for (const s of shares) {
    const mem = db.q1("SELECT * FROM team_members WHERE team_id = ? AND user_id = ? AND status = 'active'", [s.team_id, user.id]);
    if (!mem) continue;
    if (s.status === 'active' && mem.role === 'admin') {
      return { ok: true, owner: false, teamId: s.team_id };
    }
    if (s.status === 'active' && mem.role !== 'admin') sawActiveShareAsPlainMember = true;
    if (s.status === 'revoked' && mem.role === 'admin') sawRevokedForMyAdminTeam = true;
  }
  if (sawRevokedForMyAdminTeam) return { ok: false, status: 403, code: 'share_revoked', message: '공유가 해제된 서류라 열람할 수 없어요' };
  if (sawActiveShareAsPlainMember) return { ok: false, status: 403, code: 'team_member_cannot_view', message: '서류는 본인이 제출 승인한 팀 관리자만 열람할 수 있어요' };
  return { ok: false, status: 403, code: 'not_shared_to_team', message: '이 서류는 내가 관리하는 팀에 공유 승인되지 않았어요' };
}

function logView(docId, teamId, viewerId, action) {
  db.run('INSERT INTO doc_view_logs(document_id, team_id, viewer_id, action, ts) VALUES (?,?,?,?,?)', [
    docId, teamId || null, viewerId, action || 'view', now()
  ]);
}

async function readUploadPayload(req, url, maxBytes) {
  const ct = String(req.headers['content-type'] || '').toLowerCase();
  const nameParam = url.searchParams.get('name') || '';
  if (ct.indexOf('application/json') === 0) {
    const b = await readJson(req, Math.ceil(maxBytes * 1.4) + 64 * 1024);
    const b64 = String(b.dataBase64 || '');
    if (!b64) throw new ApiError(400, 'file_required', '파일이 비어 있어요');
    const buf = Buffer.from(b64, 'base64');
    if (buf.length > maxBytes) throw new ApiError(413, 'payload_too_large', '파일이 너무 커요');
    return { buf, fileName: cleanFileName(b.fileName || nameParam, 'file'), extra: b };
  }
  const buf = await readBody(req, maxBytes);
  const headerName = req.headers['x-file-name'] ? Buffer.from(String(req.headers['x-file-name']), 'base64').toString('utf8') : '';
  let fileName = nameParam || headerName || '';
  try { fileName = decodeURIComponent(fileName); } catch (e) {}
  return { buf, fileName: cleanFileName(fileName, 'file'), extra: {} };
}

function register(router) {
  /* 내 서류함 목록 */
  router.add('GET', '/api/documents', async (ctx) => {
    const user = auth.requireUser(ctx);
    const rows = db.q('SELECT * FROM documents WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC', [user.id]);
    const myTeams = db.q(
      "SELECT t.id, t.name, tm.role FROM team_members tm JOIN teams t ON t.id = tm.team_id WHERE tm.user_id = ? AND tm.status = 'active' ORDER BY tm.joined_at ASC",
      [user.id]
    ).map((t) => ({ teamId: t.id, teamName: t.name, role: t.role }));
    return { ok: true, documents: rows.map((d) => serializeDoc(d, true)), docTypes: DOC_TYPES, teams: myTeams };
  });

  /* 서류 업로드(신규) — 원시 바이트 또는 JSON{dataBase64} + ?type=&title=&shareTeamId= */
  router.add('POST', '/api/documents', async (ctx) => {
    const user = auth.requireUser(ctx);
    const url = ctx.url;
    const payload = await readUploadPayload(ctx.req, url, maxDocBytes());
    const bodyExtra = payload.extra || {};
    const docType = String(url.searchParams.get('type') || bodyExtra.type || 'other');
    if (!DOC_TYPES[docType]) throw new ApiError(400, 'invalid_doc_type', '서류 종류가 올바르지 않아요');
    const title = str(url.searchParams.get('title') || bodyExtra.title || DOC_TYPES[docType], 80) || DOC_TYPES[docType];
    const memo = str(url.searchParams.get('memo') || bodyExtra.memo || '', 200);
    const sniffed = sniffDoc(payload.buf);
    if (!payload.buf.length) throw new ApiError(400, 'file_required', '파일이 비어 있어요');
    if (!sniffed) throw new ApiError(415, 'unsupported_file_type', '신분증·통장사본 등은 이미지(JPG/PNG/WEBP/GIF)나 PDF 파일만 올릴 수 있어요');
    const id = nid('doc');
    const stored = path.posix.join('docs', user.id, id + sniffed.ext);
    writePrivate(stored, payload.buf);
    const t = now();
    db.run(
      'INSERT INTO documents(id, user_id, doc_type, title, file_name, stored_name, mime, size, sha256, memo, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, user.id, docType, title, payload.fileName, stored, sniffed.mime, payload.buf.length, sha256Hex(payload.buf), memo, t, t]
    );
    // 업로드와 동시에 바로 팀에 공유 승인("그때그때 바로 올려 제출")
    const shareTeamId = str(url.searchParams.get('shareTeamId') || bodyExtra.shareTeamId || '', 40);
    if (shareTeamId) {
      const mem = teams.getMembership(shareTeamId, user.id);
      if (mem) {
        db.run(
          "INSERT INTO doc_shares(document_id, team_id, user_id, status, approved_at, revoked_at) VALUES (?,?,?,'active',?,NULL) " +
          'ON CONFLICT(document_id, team_id) DO UPDATE SET status = \'active\', approved_at = ?, revoked_at = NULL',
          [id, shareTeamId, user.id, t, t]
        );
      }
    }
    const doc = getDoc(id);
    return { ok: true, document: serializeDoc(doc, true) };
  });

  /* 서류 교체(같은 서류 정보·공유 상태 유지) */
  router.add('PUT', '/api/documents/:id', async (ctx) => {
    const user = auth.requireUser(ctx);
    const doc = getDoc(ctx.params.id);
    if (!doc || doc.deleted_at) throw new ApiError(404, 'document_not_found', '서류를 찾을 수 없어요');
    if (doc.user_id !== user.id) throw new ApiError(403, 'forbidden', '본인 서류만 바꿀 수 있어요');
    const payload = await readUploadPayload(ctx.req, ctx.url, maxDocBytes());
    if (!payload.buf.length) throw new ApiError(400, 'file_required', '파일이 비어 있어요');
    const sniffed = sniffDoc(payload.buf);
    if (!sniffed) throw new ApiError(415, 'unsupported_file_type', '이미지(JPG/PNG/WEBP/GIF)나 PDF 파일만 올릴 수 있어요');
    const oldStored = doc.stored_name;
    const stored = path.posix.join('docs', user.id, doc.id + '_' + crypto.randomBytes(3).toString('hex') + sniffed.ext);
    writePrivate(stored, payload.buf);
    db.run('UPDATE documents SET file_name = ?, stored_name = ?, mime = ?, size = ?, sha256 = ?, updated_at = ? WHERE id = ?', [
      payload.fileName || doc.file_name, stored, sniffed.mime, payload.buf.length, sha256Hex(payload.buf), now(), doc.id
    ]);
    removePrivate(oldStored);
    return { ok: true, document: serializeDoc(getDoc(doc.id), true) };
  });

  router.add('GET', '/api/documents/:id', async (ctx) => {
    const user = auth.requireUser(ctx);
    const doc = getDoc(ctx.params.id);
    if (!doc || doc.deleted_at) throw new ApiError(404, 'document_not_found', '서류를 찾을 수 없어요');
    if (doc.user_id !== user.id) throw new ApiError(403, 'forbidden', '본인 서류만 볼 수 있어요');
    return { ok: true, document: serializeDoc(doc, true) };
  });

  /* 서류 파일(본인 또는 공유 승인된 팀 관리자만) */
  router.add('GET', '/api/documents/:id/file', async (ctx) => {
    const user = auth.requireUser(ctx);
    const doc = getDoc(ctx.params.id);
    const access = checkDocAccess(doc, user);
    if (!access.ok) throw new ApiError(access.status, access.code, access.message);
    const buf = readPrivate(doc.stored_name);
    if (!buf) throw new ApiError(404, 'file_missing', '저장된 파일을 찾을 수 없어요');
    if (!access.owner) logView(doc.id, access.teamId, user.id, 'view');
    for (const k of Object.keys(SECURITY_HEADERS)) ctx.res.setHeader(k, SECURITY_HEADERS[k]);
    ctx.res.setHeader('Content-Type', doc.mime);
    ctx.res.setHeader('Content-Length', buf.length);
    ctx.res.setHeader('Content-Disposition', contentDisposition(doc.file_name, true));
    ctx.res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
    ctx.res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; sandbox");
    ctx.res.writeHead(200);
    ctx.res.end(buf);
  });

  router.add('DELETE', '/api/documents/:id', async (ctx) => {
    const user = auth.requireUser(ctx);
    const doc = getDoc(ctx.params.id);
    if (!doc || doc.deleted_at) throw new ApiError(404, 'document_not_found', '서류를 찾을 수 없어요');
    if (doc.user_id !== user.id) throw new ApiError(403, 'forbidden', '본인 서류만 지울 수 있어요');
    const t = now();
    db.run('UPDATE documents SET deleted_at = ?, updated_at = ? WHERE id = ?', [t, t, doc.id]);
    db.run("UPDATE doc_shares SET status = 'revoked', revoked_at = ? WHERE document_id = ? AND status = 'active'", [t, doc.id]);
    removePrivate(doc.stored_name);
    return { ok: true };
  });

  /* 공유 승인 */
  router.add('POST', '/api/documents/:id/share', async (ctx) => {
    const user = auth.requireUser(ctx);
    const doc = getDoc(ctx.params.id);
    if (!doc || doc.deleted_at) throw new ApiError(404, 'document_not_found', '서류를 찾을 수 없어요');
    if (doc.user_id !== user.id) throw new ApiError(403, 'forbidden', '본인 서류만 공유 승인할 수 있어요');
    const b = await readJson(ctx.req, 32 * 1024);
    const teamId = str(b.teamId, 40);
    if (!teamId) throw new ApiError(400, 'team_required', '공유할 팀을 골라 주세요');
    const mem = teams.getMembership(teamId, user.id);
    if (!mem) throw new ApiError(403, 'not_team_member', '이 팀의 팀원만 공유할 수 있어요');
    const t = now();
    db.run(
      "INSERT INTO doc_shares(document_id, team_id, user_id, status, approved_at, revoked_at) VALUES (?,?,?,'active',?,NULL) " +
      'ON CONFLICT(document_id, team_id) DO UPDATE SET status = \'active\', approved_at = ?, revoked_at = NULL',
      [doc.id, teamId, user.id, t, t]
    );
    ctx.hub.broadcastRoom('team:' + teamId, { type: 'doc_share_update', teamId, documentId: doc.id });
    return { ok: true, shares: sharesOf(doc.id) };
  });

  /* 공유 해제(철회) — 즉시 열람 차단 */
  const unshare = async (ctx) => {
    const user = auth.requireUser(ctx);
    const doc = getDoc(ctx.params.id);
    if (!doc || doc.deleted_at) throw new ApiError(404, 'document_not_found', '서류를 찾을 수 없어요');
    if (doc.user_id !== user.id) throw new ApiError(403, 'forbidden', '본인 서류만 공유 해제할 수 있어요');
    let teamId = ctx.params.teamId || '';
    if (!teamId) {
      const b = await readJson(ctx.req, 32 * 1024);
      teamId = str(b.teamId, 40);
    }
    if (!teamId) throw new ApiError(400, 'team_required', '공유 해제할 팀을 골라 주세요');
    const share = db.q1('SELECT * FROM doc_shares WHERE document_id = ? AND team_id = ?', [doc.id, teamId]);
    if (!share) throw new ApiError(404, 'share_not_found', '공유 중이 아니에요');
    if (share.status === 'active') {
      db.run("UPDATE doc_shares SET status = 'revoked', revoked_at = ? WHERE document_id = ? AND team_id = ?", [now(), doc.id, teamId]);
      ctx.hub.broadcastRoom('team:' + teamId, { type: 'doc_share_update', teamId, documentId: doc.id });
    }
    return { ok: true, shares: sharesOf(doc.id) };
  };
  router.add('POST', '/api/documents/:id/unshare', unshare);
  router.add('DELETE', '/api/documents/:id/share/:teamId', unshare);

  /* 열람 기록(본인만) */
  router.add('GET', '/api/documents/:id/logs', async (ctx) => {
    const user = auth.requireUser(ctx);
    const doc = getDoc(ctx.params.id);
    if (!doc || doc.deleted_at) throw new ApiError(404, 'document_not_found', '서류를 찾을 수 없어요');
    if (doc.user_id !== user.id) throw new ApiError(403, 'forbidden', '본인 서류의 열람 기록만 볼 수 있어요');
    const rows = db.q(
      'SELECT l.id, l.team_id, l.viewer_id, l.action, l.ts, t.name AS team_name, u.name AS viewer_name ' +
      'FROM doc_view_logs l LEFT JOIN teams t ON t.id = l.team_id LEFT JOIN users u ON u.id = l.viewer_id ' +
      'WHERE l.document_id = ? ORDER BY l.ts DESC LIMIT 200', [doc.id]
    ).map((r) => ({
      id: r.id,
      teamId: r.team_id,
      teamName: r.team_name || '',
      viewerId: r.viewer_id,
      viewerName: r.viewer_name || '팀 관리자',
      action: r.action,
      ts: r.ts
    }));
    return { ok: true, logs: rows };
  });

  /* 팀 관리자: 이 팀에 공유 승인된 서류 목록 */
  router.add('GET', '/api/teams/:id/documents', async (ctx) => {
    const { team } = teams.requireAdmin(ctx, ctx.params.id);
    const rows = db.q(
      "SELECT d.*, s.approved_at, u.name AS owner_name FROM doc_shares s JOIN documents d ON d.id = s.document_id " +
      "LEFT JOIN users u ON u.id = d.user_id " +
      "WHERE s.team_id = ? AND s.status = 'active' AND d.deleted_at IS NULL ORDER BY s.approved_at DESC", [team.id]
    ).map((d) => ({
      documentId: d.id,
      ownerId: d.user_id,
      ownerName: d.owner_name || '팀원',
      docType: d.doc_type,
      docTypeLabel: DOC_TYPES[d.doc_type] || '기타',
      title: d.title || DOC_TYPES[d.doc_type] || '서류',
      fileName: d.file_name,
      mime: d.mime,
      size: Number(d.size),
      approvedAt: d.approved_at,
      updatedAt: d.updated_at || d.created_at
    }));
    return { ok: true, documents: rows };
  });
}

module.exports = {
  register, privateDir, sniffDoc, sniffBoardFile, cleanFileName, contentDisposition,
  writePrivate, removePrivate, readPrivate, DOC_TYPES, maxDocBytes, checkDocAccess, logView, readUploadPayload
};
