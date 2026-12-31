/* ═══════════════════════════════════════════════════════════════════════
   동네톡 관리자 회원 삭제(DELETE /api/admin/users/:id) 자동 검증 (외부 의존성 없음)
   실행: node tests/admin-delete.test.js   (저장소 루트 dtalk-server 에서, 또는 어디서든)
   · 임시 DATA_DIR + 임시 PORT 로 실제 server.js 를 띄워 HTTP·WebSocket 으로 검증한다
   · 회원 삭제 후 세션·푸시구독·방 참여·차단·초대·메시지·토크·댓글·신고·포인트 원장·감사로그·DB 파일을 확인
   · 자기 자신·없는 회원 삭제 거절, 비관리자 401·403, 여분 관리자 계정 삭제 허용, 마지막 관리자 가드
   · 단일 관리자 잠금: Google 관리자가 있으면 admin-code 로그인이 운영자 계정을 새로 만들지 않고 그 계정으로 로그인
   · WebSocket 즉시 종료(4401)
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const initSqlJs = require('sql.js');
const WebSocket = require('ws');

const ROOT = path.resolve(__dirname, '..');
let pass = 0, fail = 0;
const failures = [];
function ok(cond, label, extra) {
  if (cond) { pass++; return true; }
  fail++;
  failures.push(label + (extra !== undefined ? ' — ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : ''));
  console.log('  ✗ ' + label + (extra !== undefined ? '  ' + (typeof extra === 'string' ? extra : JSON.stringify(extra)) : ''));
  return false;
}
function eq(actual, expected, label) {
  return ok(actual === expected, label, 'actual=' + JSON.stringify(actual) + ' expected=' + JSON.stringify(expected));
}
function section(t) { console.log('\n■ ' + t); }
async function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function freePort() {
  return new Promise((resolve, reject) => {
    const s = http.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}

async function startServer(env) {
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT, env: Object.assign({}, process.env, env), stdio: ['ignore', 'pipe', 'pipe']
  });
  let out = '';
  child.stdout.on('data', (c) => { out += c.toString(); });
  child.stderr.on('data', (c) => { out += c.toString(); });
  const base = 'http://127.0.0.1:' + env.PORT;
  for (let i = 0; i < 150; i++) {
    if (child.exitCode !== null) throw new Error('server exited early code=' + child.exitCode + ': ' + out);
    try {
      const r = await fetch(base + '/api/health', { signal: AbortSignal.timeout(1500) });
      if (r.ok) return { child, base, log: () => out };
    } catch (e) {}
    await sleep(100);
  }
  try { child.kill(); } catch (e) {}
  throw new Error('server did not start: ' + out);
}
function stopServer(srv) {
  return new Promise((resolve) => {
    if (!srv || !srv.child || srv.child.exitCode !== null) return resolve();
    srv.child.once('exit', () => resolve());
    try { srv.child.kill('SIGTERM'); } catch (e) { resolve(); }
    setTimeout(() => { try { srv.child.kill('SIGKILL'); } catch (e) {} resolve(); }, 3000);
  });
}

function client(base) {
  const c = { token: '', user: null };
  c.req = async function (method, url, body, opts) {
    const headers = {};
    if (c.token && !(opts && opts.anon)) headers.Authorization = 'Bearer ' + c.token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let data = {}; try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { _raw: text }; }
    return { status: r.status, data };
  };
  return c;
}

async function openDb(file) {
  const SQL = await initSqlJs({ locateFile: (f) => path.join(ROOT, 'node_modules', 'sql.js', 'dist', f) });
  const db = new SQL.Database(new Uint8Array(fs.readFileSync(file)));
  const all = (sql, params) => {
    const st = db.prepare(sql);
    try { if (params) st.bind(params); const rows = []; while (st.step()) rows.push(st.getAsObject()); return rows; }
    finally { st.free(); }
  };
  const one = (sql, params) => all(sql, params)[0] || null;
  const run = (sql, params) => db.run(sql, params || []);
  const save = () => fs.writeFileSync(file, Buffer.from(db.export()));
  return { db, all, one, run, save };
}

/* WebSocket 연결 — hello 를 받으면 events 수집을 시작한다 */
function openWs(base, token) {
  return new Promise((resolve) => {
    const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws?token=' + encodeURIComponent(token));
    const st = { hello: null, closed: null, events: [] };
    let done = false;
    const finish = () => { if (!done) { done = true; resolve({ ws, st }); } };
    ws.on('message', (buf) => {
      try {
        const m = JSON.parse(buf.toString('utf8'));
        st.events.push(m);
        if (m.type === 'hello' && !st.hello) { st.hello = m; finish(); }
      } catch (e) {}
    });
    ws.on('close', (code, reason) => { st.closed = { code, reason: String(reason || '') }; finish(); });
    ws.on('error', () => {});
    setTimeout(finish, 4000);
  });
}
async function waitClosed(st, ms) {
  const until = Date.now() + (ms || 4000);
  while (Date.now() < until) { if (st.closed) return st.closed; await sleep(40); }
  return st.closed;
}
async function waitEvent(st, pred, ms) {
  const until = Date.now() + (ms || 3000);
  while (Date.now() < until) { const hit = st.events.find(pred); if (hit) return hit; await sleep(40); }
  return null;
}

async function main() {
  const srvJsSrc = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtalk-admin-delete-test-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const dbFile = path.join(dataDir, 'dongnetalk.sqlite');
  const port = await freePort();
  const env = { PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production' };
  let srv = await startServer(env);
  const base = srv.base;
  console.log('\n테스트 서버: ' + base + ' · DATA_DIR=' + dataDir);

  try {
    const code = fs.readFileSync(path.join(dataDir, 'admin-code.txt'), 'utf8').trim();
    ok(code.length > 0, '임시 DATA_DIR 에 admin-code.txt 생성');

    /* ── 계정 준비 ─────────────────────────────────────────────── */
    section('계정 준비 (관리자 · 다른 관리자 · 삭제 대상 · 남는 회원)');
    const admin = client(base);
    let r = await admin.req('POST', '/api/auth/local', { nickname: '삭제테스트관리', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '관리자 로컬 가입 성공');
    admin.token = r.data.token; admin.user = r.data.user;
    r = await admin.req('POST', '/api/admin/bootstrap', { code });
    eq(r.status, 200, '관리자 코드로 관리자 권한 활성화');
    admin.user = r.data.user;
    eq(admin.user.role, 'admin', '관리자 role === admin');

    const admin2 = client(base);
    r = await admin2.req('POST', '/api/auth/local', { nickname: '다른관리자', areaKey: 'cheonan-seobuk' });
    admin2.token = r.data.token; admin2.user = r.data.user;
    r = await admin2.req('POST', '/api/admin/bootstrap', { code });
    eq(r.status, 200, '두 번째 관리자 계정 활성화');

    const target = client(base);
    r = await target.req('POST', '/api/auth/local', { nickname: '삭제대상', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '삭제 대상 회원 가입 성공');
    target.token = r.data.token; target.user = r.data.user;
    const targetId = target.user.id;

    const keep = client(base);
    r = await keep.req('POST', '/api/auth/local', { nickname: '남는회원', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '남는 회원 가입 성공');
    keep.token = r.data.token; keep.user = r.data.user;
    const keepId = keep.user.id;

    const anon = client(base);
    eq((await anon.req('GET', '/api/admin/state')).status, 401, '비로그인 관리자 API → 401');

    /* ── 이메일·결제기록 준비 (DB 파일에 직접 넣고 재기동) ───────── */
    section('이메일 · point_payments 준비 후 재기동');
    const socketsBefore = [];   // placeholder
    await stopServer(srv);
    {
      const od = await openDb(dbFile);
      od.run('UPDATE users SET email = ? WHERE id = ?', ['delete-me@example.com', targetId]);
      od.run('INSERT INTO point_payments(order_id, user_id, payment_key, amount, points, status, provider, raw_status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
        ['test-order-del-1', targetId, 'paykey_del_1', 1000, 1000, 'confirmed', 'toss', 'DONE', Date.now(), Date.now()]);
      od.save(); od.db.close();
    }
    srv = await startServer(env);
    r = await admin.req('GET', '/api/admin/state');
    eq(r.status, 200, '재기동 후 기존 관리자 세션 유효');
    ok(r.data.state.serverMembers.some((m) => m.userId === targetId && m.email === 'delete-me@example.com'), '재기동 후 대상 회원 이메일 반영');
    r = await target.req('GET', '/api/auth/me');
    eq(r.data.authenticated, true, '재기동 후 대상 회원 세션 유효');

    /* ── 삭제 대상의 데이터 채우기 ──────────────────────────────── */
    section('삭제 대상 데이터 생성 (방·메시지·토크·댓글·신고·차단·초대·구독·포인트)');
    // 포인트 수동 지급 (+500P → point_ledger 1건)
    r = await admin.req('POST', '/api/admin/points/adjust', { userId: targetId, delta: 500, reason: '삭제 테스트 지급' });
    eq(r.status, 200, '관리자 수동 포인트 지급 성공');
    eq(r.data.points, 500, '삭제 대상 잔액 500P');

    // 삭제 대상이 방을 만들고 남는 회원이 참여
    r = await target.req('POST', '/api/rooms', { title: '삭제대상 방', intro: '삭제될 방 소개', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, '삭제 대상이 방 생성');
    const roomId = r.data.room.id;
    eq(r.data.room.host.uid, targetId, '방 host.uid === 삭제 대상');

    r = await keep.req('POST', '/api/rooms/' + roomId + '/join', {});
    eq(r.status, 200, '남는 회원이 방 참여');

    r = await target.req('POST', '/api/rooms/' + roomId + '/messages', { text: '삭제될 메시지예요' });
    eq(r.status, 201, '삭제 대상이 메시지 전송');
    const msgDelId = r.data.message.id;
    r = await keep.req('POST', '/api/rooms/' + roomId + '/messages', { text: '남는 메시지예요' });
    eq(r.status, 201, '남는 회원이 메시지 전송');
    const msgKeepId = r.data.message.id;

    // 토크
    r = await target.req('POST', '/api/talks', { title: '삭제될 토크', text: '삭제 대상이 올린 동네 토크입니다', tags: ['동네소식'], areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, '삭제 대상이 토크 작성');
    const talkDelId = r.data.talk.id;
    r = await keep.req('POST', '/api/talks', { title: '남는 토크', text: '남는 회원이 올린 동네 토크입니다', tags: ['동네소식'], areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, '남는 회원이 토크 작성');
    const talkKeepId = r.data.talk.id;

    r = await keep.req('POST', '/api/talks/' + talkDelId + '/comments', { text: '삭제될 토크에 달린 댓글' });
    eq(r.status, 201, '남는 회원이 삭제될 토크에 댓글');
    r = await target.req('POST', '/api/talks/' + talkKeepId + '/comments', { text: '삭제 대상이 단 댓글' });
    eq(r.status, 201, '삭제 대상이 남는 토크에 댓글');
    const commentDelId = r.data.comment.id;
    r = await keep.req('POST', '/api/talks/' + talkKeepId + '/comments', { text: '남는 댓글' });
    eq(r.status, 201, '남는 회원이 남는 토크에 댓글');
    const commentKeepId = r.data.comment.id;

    // 신고: 남는 회원 → 삭제 대상 메시지 / 삭제 대상 → 남는 회원 메시지
    r = await keep.req('POST', '/api/reports', { messageId: msgDelId, reason: '스팸 홍보' });
    eq(r.status, 201, '남는 회원이 삭제 대상 메시지 신고');
    const reportAgainstDel = r.data.report.id;
    r = await target.req('POST', '/api/reports', { messageId: msgKeepId, reason: '욕설' });
    eq(r.status, 201, '삭제 대상이 남는 회원 메시지 신고');
    const reportByDel = r.data.report.id;

    // 푸시 구독·방 음소거
    r = await target.req('POST', '/api/push/subscribe', { endpoint: 'https://example.invalid/push/del', p256dh: 'p256dh-key', auth: 'auth-key' });
    eq(r.status, 201, '삭제 대상 푸시 구독 등록');
    r = await target.req('PUT', '/api/rooms/' + roomId + '/mute', { muted: true });
    eq(r.status, 200, '삭제 대상 방 음소거');

    // 남는 회원이 방을 하나 더 만들고 삭제 대상을 초대 → 초대 후 강퇴(room_kicks 대상)
    r = await keep.req('POST', '/api/rooms', { title: '남는 방', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, '남는 회원이 방 생성');
    const roomKeepId = r.data.room.id;
    r = await keep.req('POST', '/api/rooms/' + roomKeepId + '/invites', { toUserId: targetId });
    eq(r.status, 201, '남는 회원이 삭제 대상 초대');
    r = await keep.req('POST', '/api/rooms/' + roomKeepId + '/kick', { uid: targetId, nick: '삭제대상' });
    eq(r.status, 200, '남는 회원이 삭제 대상 강퇴(room_kicks 대상 행)');

    // 차단 양방향 (초대·강퇴 검사 뒤에 — 서로 차단하면 초대가 막히므로)
    eq((await target.req('POST', '/api/blocks', { uid: keepId, nick: '남는회원' })).status, 200, '삭제 대상이 남는 회원 차단');
    eq((await keep.req('POST', '/api/blocks', { uid: targetId, nick: '삭제대상' })).status, 200, '남는 회원이 삭제 대상 차단');

    // 삭제 전 관리자 화면 기준값
    r = await admin.req('GET', '/api/admin/state');
    const beforeCount = r.data.state.serverMembers.length;
    eq(beforeCount, 4, '삭제 전 관리자 회원 목록 4명');
    r = await admin.req('GET', '/api/admin/dashboard');
    eq(r.data.users, 4, '삭제 전 대시보드 users 4');
    eq(r.data.pointsTotal, 500, '삭제 전 대시보드 pointsTotal 500');

    /* ── WebSocket 연결 (삭제 대상 + 남는 회원) ────────────────── */
    section('WebSocket 연결 후 삭제');
    const wsDel = await openWs(base, target.token);
    ok(wsDel.st.hello && wsDel.st.hello.user.id === targetId, '삭제 대상 WebSocket hello 수신');
    const wsKeep = await openWs(base, keep.token);
    ok(wsKeep.st.hello && wsKeep.st.hello.user.id === keepId, '남는 회원 WebSocket hello 수신');

    /* ── 삭제 거절 가드 ─────────────────────────────────────────── */
    section('삭제 가드 (권한 · 자기 자신 · 여분 관리자 계정 · 마지막 관리자 · 없는 회원)');
    r = await anon.req('DELETE', '/api/admin/users/' + encodeURIComponent(targetId));
    eq(r.status, 401, '비로그인 DELETE → 401');
    r = await keep.req('DELETE', '/api/admin/users/' + encodeURIComponent(targetId));
    eq(r.status, 403, '비관리자 DELETE → 403 forbidden');
    eq(r.data.error, 'forbidden', '비관리자 에러 코드 forbidden');

    r = await admin.req('DELETE', '/api/admin/users/' + encodeURIComponent(admin.user.id));
    eq(r.status, 400, '자기 자신(로그인한 관리자) DELETE → 400');
    eq(r.data.error, 'cannot_delete_self', '자기 자신 삭제 에러 코드 cannot_delete_self');
    ok(typeof r.data.message === 'string' && /관리자 계정은 삭제할 수 없어요/.test(r.data.message), '자기 자신 삭제 거절 한국어 메시지', r.data.message);

    // 다른 관리자 계정 삭제 — 관리자가 2명(admin + admin2)일 때는 삭제할 수 있다 (여분 관리자 정리)
    r = await admin.req('DELETE', '/api/admin/users/' + encodeURIComponent(admin2.user.id));
    eq(r.status, 200, '다른 관리자 계정 DELETE → 200 (관리자가 2명일 때)');
    eq(r.data.ok, true, '다른 관리자 삭제 ok:true');
    eq(r.data.deleted && r.data.deleted.id, admin2.user.id, '다른 관리자 삭제: deleted.id === admin2');
    eq(r.data.deleted && r.data.deleted.nick, '다른관리자', '다른 관리자 삭제: deleted.nick');
    eq(r.data.counts && r.data.counts.users, 1, '다른 관리자 삭제: counts.users 1');
    r = await admin2.req('GET', '/api/admin/state');
    eq(r.status, 401, '삭제된 다른 관리자 세션으로 관리자 API → 401');
    r = await admin2.req('GET', '/api/auth/me');
    eq(r.data.authenticated, false, '삭제된 다른 관리자 토큰 /api/auth/me → authenticated:false');

    // 마지막 관리자 보호 규칙 (lib/admin-guard.js 순수 함수 — 남는 관리자 0명이면 cannot_delete_last_admin)
    const AG = require('../lib/admin-guard.js');
    let gd = AG.adminDeleteGuard({ callerId: 'u_caller', targetId: 'u_target', targetRole: 'admin', remainingAdmins: 0 });
    eq(gd && gd.status, 400, '마지막 관리자(남는 관리자 0명) 삭제 가드 → 400');
    eq(gd && gd.error, 'cannot_delete_last_admin', '마지막 관리자 삭제 에러 코드 cannot_delete_last_admin');
    eq(gd && gd.message, '최소 1명의 관리자 계정은 남아 있어야 해요', '마지막 관리자 삭제 한국어 메시지');
    eq(AG.adminDeleteGuard({ callerId: 'u_caller', targetId: 'u_target', targetRole: 'admin', remainingAdmins: 1 }), null, '남는 관리자가 1명 있으면 다른 관리자 삭제 허용');
    eq(AG.adminDeleteGuard({ callerId: 'u_caller', targetId: 'u_target', targetRole: 'user', remainingAdmins: 0 }), null, '일반 회원은 남는 관리자와 무관하게 삭제 허용');
    gd = AG.adminDeleteGuard({ callerId: 'u_caller', targetId: 'u_caller', targetRole: 'admin', remainingAdmins: 5 });
    eq(gd && gd.error, 'cannot_delete_self', '자기 자신 삭제 가드 → cannot_delete_self');
    gd = AG.adminDeleteGuard({ callerId: 'u_caller', targetId: 'u_target', targetRole: 'admin', remainingAdmins: 'NaN' });
    eq(gd && gd.error, 'cannot_delete_last_admin', '남는 관리자 수를 못 읽으면 마지막 관리자로 보수적 거절');
    ok(srvJsSrc.includes('ADMIN_GUARD.adminDeleteGuard') && srvJsSrc.includes("role = 'admin' AND id != ?"), 'server.js DELETE 라우트가 lib/admin-guard.js 가드와 남는 관리자 수 SQL 사용');
    const guardSrc = fs.readFileSync(path.join(ROOT, 'lib', 'admin-guard.js'), 'utf8');
    ok(guardSrc.includes('cannot_delete_last_admin') && guardSrc.includes('최소 1명의 관리자 계정은 남아 있어야 해요'), 'lib/admin-guard.js 에 마지막 관리자 가드 규칙');

    r = await admin.req('DELETE', '/api/admin/users/' + encodeURIComponent('u_no_such_user'));
    eq(r.status, 404, '없는 회원 DELETE → 404');
    eq(r.data.error, 'not_found', '없는 회원 에러 코드 not_found');

    r = await admin.req('GET', '/api/admin/state');
    eq(r.data.state.serverMembers.length, 3, '여분 관리자 정리 뒤 회원 수 3명 (관리자 1 + 삭제대상 + 남는회원)');

    /* ── 실제 삭제 ─────────────────────────────────────────────── */
    section('회원 삭제 실행 (DELETE /api/admin/users/:id)');
    r = await admin.req('DELETE', '/api/admin/users/' + encodeURIComponent(targetId));
    eq(r.status, 200, '관리자 회원 삭제 200');
    eq(r.data.ok, true, '응답 ok:true');
    eq(r.data.deleted && r.data.deleted.id, targetId, '응답 deleted.id === 삭제 대상');
    eq(r.data.deleted && r.data.deleted.nick, '삭제대상', '응답 deleted.nick');
    eq(r.data.deleted && r.data.deleted.email, 'delete-me@example.com', '응답 deleted.email 스냅샷');
    ok(r.data.socketsClosed >= 1, '삭제 대상 WebSocket 종료 수 >= 1', r.data.socketsClosed);
    const c = r.data.counts || {};
    eq(c.users, 1, 'counts.users 1 (users 행 삭제)');
    eq(c.messages, 1, 'counts.messages 1');
    eq(c.talks, 1, 'counts.talks 1');
    eq(c.talkComments, 2, 'counts.talkComments 2 (자기 댓글 1 + 자기 토크에 달린 남의 댓글 1)');
    eq(c.roomsAnonymized, 1, 'counts.roomsAnonymized 1');
    eq(c.sessions, 1, 'counts.sessions 1');
    eq(c.pushSubscriptions, 1, 'counts.pushSubscriptions 1');
    eq(c.roomMembers, 1, 'counts.roomMembers 1');
    eq(c.mutedRooms, 1, 'counts.mutedRooms 1');
    eq(c.blocks, 2, 'counts.blocks 2 (양방향 차단)');
    eq(c.roomKicks, 1, 'counts.roomKicks 1');
    eq(c.roomInvites, 1, 'counts.roomInvites 1');
    eq(c.pointLedger, 1, 'counts.pointLedger 1 (익명화)');
    eq(c.pointPayments, 1, 'counts.pointPayments 1 (익명화)');
    eq(c.reportsAgainst, 1, 'counts.reportsAgainst 1');
    eq(c.reportsResolved, 1, 'counts.reportsResolved 1');
    eq(c.reportsFiled, 1, 'counts.reportsFiled 1');

    const delClose = await waitClosed(wsDel.st, 3000);
    ok(delClose && delClose.code === 4401, '삭제 대상 WebSocket 즉시 종료 코드 4401', delClose);
    ok(wsDel.st.events.some((e) => e.type === 'account_deleted'), '삭제 대상에게 account_deleted 이벤트 전송');
    ok(await waitEvent(wsKeep.st, (e) => e.type === 'user_suspended' && e.userId === targetId, 3000), '남는 회원 화면에 user_suspended 실시간 반영');
    ok(await waitEvent(wsKeep.st, (e) => e.type === 'talk_deleted' && e.talkId === talkDelId, 3000), '남는 회원 화면에 talk_deleted 실시간 반영');
    const ru = await waitEvent(wsKeep.st, (e) => e.type === 'room_update' && e.room && e.room.id === roomId && e.room.host && e.room.host.nick === '탈퇴한 회원', 3000);
    ok(!!ru, '남는 회원 화면에 방장 익명화 room_update 실시간 반영');
    try { wsKeep.ws.close(); } catch (e) {}

    /* ── 삭제 대상 세션 무효 ───────────────────────────────────── */
    section('삭제된 회원의 세션·토큰 무효 확인');
    eq((await target.req('GET', '/api/points/me')).status, 401, '삭제된 회원 토큰 GET /api/points/me → 401');
    eq((await target.req('PUT', '/api/profile', { nickname: '유령' })).status, 401, '삭제된 회원 토큰 PUT /api/profile → 401');
    eq((await target.req('POST', '/api/talks', { text: '유령 토크', tags: ['동네소식'] })).status, 401, '삭제된 회원 토큰 POST /api/talks → 401');
    eq((await target.req('GET', '/api/reports/mine')).status, 401, '삭제된 회원 토큰 GET /api/reports/mine → 401');
    eq((await target.req('GET', '/api/invites')).status, 401, '삭제된 회원 토큰 GET /api/invites → 401');
    r = await target.req('GET', '/api/auth/me');
    eq(r.data.authenticated, false, '삭제된 회원 토큰 /api/auth/me → authenticated:false');
    const wsDel2 = await openWs(base, target.token);
    ok(!wsDel2.st.hello && wsDel2.st.closed && wsDel2.st.closed.code === 4401, '삭제된 회원 토큰으로 WebSocket 재연결 불가 (4401)', wsDel2.st.closed);

    /* ── 관리자 화면·API 정상 (null user join 크래시 없음) ───────── */
    section('삭제 후 관리자 API · 대시보드 · 회원 목록');
    r = await admin.req('GET', '/api/admin/state');
    eq(r.status, 200, '삭제 후 GET /api/admin/state 200');
    const state = r.data.state;
    ok(!state.serverMembers.some((m) => m.userId === targetId), '관리자 회원 목록에서 삭제 회원 제거');
    eq(state.serverMembers.length, 2, '관리자 회원 목록 2명 (관리자 1 + 남는 회원 1)');
    ok(state.serverActivity.length > 0 && /회원 삭제 · 삭제대상 \(delete-me@example\.com\)/.test(state.serverActivity[0].text), '대시보드 활동 피드 최신 항목이 회원 삭제', state.serverActivity[0]);
    r = await admin.req('GET', '/api/admin/dashboard');
    eq(r.status, 200, '삭제 후 GET /api/admin/dashboard 200');
    eq(r.data.users, 2, '대시보드 users 2');
    eq(r.data.pointsTotal, 0, '대시보드 pointsTotal 0 (삭제 회원 잔액 제거)');
    r = await admin.req('GET', '/api/admin/users?q=' + encodeURIComponent('삭제대상'));
    eq(r.status, 200, '삭제 후 회원 검색 200');
    eq(r.data.users.length, 0, '회원 검색에서 삭제 회원 안 나옴');

    r = await admin.req('GET', '/api/admin/audit-logs?limit=5');
    eq(r.status, 200, '감사 로그 조회 200');
    const latest = r.data.logs[0];
    eq(latest.action, 'user_deleted', '감사 로그 최신 action user_deleted');
    eq(latest.targetId, targetId, '감사 로그 targetId === 삭제 회원 id');
    eq(latest.detail && latest.detail.nick, '삭제대상', '감사 로그 detail.nick 스냅샷');
    eq(latest.detail && latest.detail.email, 'delete-me@example.com', '감사 로그 detail.email 스냅샷');
    ok(latest.detail && latest.detail.counts && latest.detail.counts.messages === 1, '감사 로그 detail.counts 보관');
    ok(/회원 삭제/.test(latest.text || ''), '감사 로그 표시 문구에 회원 삭제', latest.text);

    /* ── 삭제 후 공개 읽기 (방·메시지·토크·댓글·신고·원장) ───────── */
    section('삭제 후 공개 API — 방·메시지·토크·댓글');
    const guest = client(base);
    r = await guest.req('GET', '/api/rooms/' + roomId);
    eq(r.status, 200, '삭제 후 GET /api/rooms/:id 200');
    eq(r.data.room.host.nick, '탈퇴한 회원', '방장 닉네임 탈퇴한 회원으로 익명화');
    eq(r.data.room.host.uid, null, '방장 uid null');
    eq(r.data.room.members, 1, '방 인원 1명 (남는 회원만)');
    eq(r.data.room.ownerMe, false, '게스트 ownerMe false');

    r = await keep.req('GET', '/api/rooms/' + roomId + '/messages');
    eq(r.status, 200, '삭제 후 방 메시지 조회 200');
    eq(r.data.messages.length, 1, '방 메시지 1건만 남음');
    eq(r.data.messages[0].id, msgKeepId, '남는 메시지만 남음');
    ok(!r.data.messages.some((m) => m.userId === targetId), '삭제 회원 메시지 없음');

    r = await guest.req('GET', '/api/rooms/' + roomId);
    r = await guest.req('GET', '/api/rooms?area=cheonan-seobuk');
    eq(r.status, 200, '삭제 후 방 목록 200');
    ok(r.data.rooms.some((x) => x.id === roomId && x.host.nick === '탈퇴한 회원'), '방 목록에 익명화된 방 표시 (크래시 없음)');
    ok(r.data.rooms.some((x) => x.id === roomKeepId && x.host.nick === '남는회원'), '남는 회원의 방은 그대로');

    r = await guest.req('GET', '/api/talks?area=cheonan-seobuk');
    eq(r.status, 200, '삭제 후 토크 목록 200');
    ok(!r.data.talks.some((t) => t.id === talkDelId), '삭제 회원 토크 목록에서 제거');
    ok(r.data.talks.some((t) => t.id === talkKeepId), '남는 회원 토크 유지');
    eq((await guest.req('GET', '/api/talks/' + talkDelId)).status, 404, '삭제된 토크 상세 404');
    r = await guest.req('GET', '/api/talks/' + talkKeepId + '/comments');
    eq(r.status, 200, '남는 토크 댓글 조회 200');
    eq(r.data.comments.length, 1, '남는 토크 댓글 1건만 남음');
    eq(r.data.comments[0].id, commentKeepId, '남는 회원 댓글만 남음');
    ok(!r.data.comments.some((x) => x.id === commentDelId), '삭제 회원 댓글 제거');

    r = await keep.req('GET', '/api/bootstrap?area=cheonan-seobuk');
    eq(r.status, 200, '남는 회원 /api/bootstrap 200');
    ok(r.data.rooms.some((x) => x.id === roomId && x.host.nick === '탈퇴한 회원'), 'bootstrap 방 목록 정상 (방장 null 안전)');
    ok(!r.data.talks.some((t) => t.id === talkDelId), 'bootstrap 토크 목록에서 삭제 토크 제거');
    ok(!!r.data.joined[roomId] && !!r.data.joined[roomKeepId], '남는 회원 참여 방 유지');
    eq(r.data.blocked.length, 0, '남는 회원 차단 목록에서 삭제 회원 제거');
    r = await guest.req('GET', '/api/bootstrap?area=cheonan-seobuk');
    eq(r.status, 200, '게스트 /api/bootstrap 200');

    section('삭제 후 신고 · 포인트 원장');
    r = await admin.req('GET', '/api/admin/reports');
    eq(r.status, 200, '관리자 신고 목록 200');
    const repA = r.data.reports.find((x) => x.id === reportAgainstDel);
    ok(!!repA, '삭제 대상 신고 기록 보존');
    eq(repA.status, 'resolved', '삭제 대상 신고 자동 종결');
    eq(repA.result, '회원 삭제', '삭제 대상 신고 처리 결과 "회원 삭제"');
    eq(repA.targetUid, null, '신고 대상 targetUid null');
    eq(repA.nick, '탈퇴한 회원', '신고 대상 닉네임 탈퇴한 회원');
    ok(!JSON.stringify(repA.contextMsgs).includes(targetId) && !JSON.stringify(repA.contextMsgs).includes('삭제대상'), '삭제 대상 신고 스냅샷에서 id·닉네임 제거', repA.contextMsgs);
    const repB = r.data.reports.find((x) => x.id === reportByDel);
    ok(!!repB, '삭제 회원이 접수한 신고 기록 보존(익명)');
    ok(typeof repB.reporterId === 'string' && repB.reporterId.indexOf('deleted:') === 0, '접수자 reporterId 삭제 표식으로 익명화', repB.reporterId);
    ok(!JSON.stringify(repB.contextMsgs).includes(targetId) && !JSON.stringify(repB.contextMsgs).includes('삭제대상'), '접수 신고 스냅샷에서 id·닉네임 제거', repB.contextMsgs);
    ok(!repB.contextMsgs.some((m) => m && (m.mine === true || m.uid === targetId)), '접수 신고 스냅샷 mine/uid 정리');

    r = await admin.req('GET', '/api/admin/points/ledger?limit=50');
    eq(r.status, 200, '관리자 포인트 원장 조회 200 (LEFT JOIN null 안전)');
    ok(!r.data.ledger.some((x) => x.userId === targetId), '원장에 삭제 회원 id 노출 없음');
    const ledgerTomb = r.data.ledger.find((x) => typeof x.userId === 'string' && x.userId.indexOf('deleted:') === 0 && x.type === 'admin');
    ok(!!ledgerTomb, '포인트 원장 행은 삭제 표식으로 보존');
    eq(ledgerTomb && ledgerTomb.nick, '알 수 없음', '원장 행 닉네임 알 수 없음 (LEFT JOIN)');
    ok(r.data.summary.count >= 1 && r.data.summary.issued >= 500, '원장 요약 집계 유지', r.data.summary);

    /* ── 정적 파일 버전 ─────────────────────────────────────────── */
    section('정적 파일 버전 확인');
    let html = '';
    { const rr = await fetch(base + '/admin'); html = await rr.text(); eq(rr.status, 200, 'GET /admin 200'); }
    ok(html.includes('admin.js?v=20261231-3'), '/admin → admin.js?v=20261231-3');
    ok(html.includes('admin.css?v=20261231-3'), '/admin → admin.css?v=20261231-3');
    ok(html.includes('마지막 관리자 계정은 삭제할 수 없어요'), '/admin 회원 관리 안내에 마지막 관리자 보호 문구');
    ok(html.includes('회원 삭제는 되돌릴 수 없으며'), '/admin 회원 관리 안내 문구에 삭제 주의');
    let sw = '';
    { const rr = await fetch(base + '/sw.js'); sw = await rr.text(); eq(rr.status, 200, 'GET /sw.js 200'); }
    ok(sw.includes("dongnetalk-v32"), '/sw.js 캐시 dongnetalk-v32');
    let ajs = '';
    { const rr = await fetch(base + '/admin.js'); ajs = await rr.text(); }
    ok(ajs.includes("data-member-act=\\\"delete\\\"") || ajs.includes('data-member-act="delete"'), 'admin.js 에 삭제 버튼 렌더링 포함');
    ok(ajs.includes('삭제한 회원은 복구할 수 없어요. 정말 삭제할까요?'), 'admin.js 에 삭제 확인 문구 포함');
    ok(ajs.includes('마지막 관리자 계정은 삭제할 수 없어요'), 'admin.js 에 마지막 관리자 비활성 버튼 문구 포함');
    ok(ajs.includes('관리자 계정입니다. 다른 관리자가 남아 있어 삭제할 수 있어요.'), 'admin.js 에 관리자 계정 삭제 확인 경고 문구 포함');
    ok(ajs.includes('adminCount <= 1'), 'admin.js 가 관리자 수(adminCount)로 삭제 버튼 활성/비활성 결정');
    ok(ajs.includes('data-room-act="delete"') && ajs.includes('ad-btn sm danger" data-room-act="delete"'), 'admin.js 에 방 삭제 빨간 danger 버튼 렌더링 포함');
    ok(ajs.includes('방을 삭제할까요?') && ajs.includes('삭제한 방은 목록과 앱에서 즉시 사라지며 복구할 수 없어요. 정말 삭제할까요?'), 'admin.js 에 방 삭제 확인 모달 문구 포함');
    ok(ajs.includes('/api/admin/rooms/'), 'admin.js 가 DELETE /api/admin/rooms/:id 를 호출');

    /* ── DB 파일 직접 검증 ──────────────────────────────────────── */
    section('서버 종료 후 DB 파일 검증');
    await stopServer(srv);
    const od = await openDb(dbFile);
    const cnt = (sql, p) => Number((od.one(sql, p) || {}).n) || 0;
    eq(cnt('SELECT COUNT(*) AS n FROM users WHERE id = ?', [targetId]), 0, 'users 행 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', [targetId]), 0, 'sessions 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', [targetId]), 0, 'push_subscriptions 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM room_members WHERE user_id = ?', [targetId]), 0, 'room_members 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM muted_rooms WHERE user_id = ?', [targetId]), 0, 'muted_rooms 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM blocks WHERE user_id = ? OR blocked_user_id = ?', [targetId, targetId]), 0, 'blocks 양방향 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM room_kicks WHERE user_id = ?', [targetId]), 0, 'room_kicks(대상) 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM room_invites WHERE from_user_id = ? OR to_user_id = ?', [targetId, targetId]), 0, 'room_invites 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM messages WHERE user_id = ?', [targetId]), 0, 'messages 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM talks WHERE user_id = ?', [targetId]), 0, 'talks 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM talks WHERE id = ?', [talkDelId]), 0, '삭제 대상 토크 행 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM talk_comments WHERE user_id = ?', [targetId]), 0, 'talk_comments(작성자) 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM talk_comments WHERE talk_id = ?', [talkDelId]), 0, '삭제 대상 토크에 달린 댓글 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM talk_rooms WHERE talk_id = ?', [talkDelId]), 0, 'talk_rooms 연결 삭제됨');
    eq(cnt('SELECT COUNT(*) AS n FROM talk_comments WHERE id = ?', [commentKeepId]), 1, '남는 댓글은 보존');
    eq(cnt('SELECT COUNT(*) AS n FROM messages WHERE id = ?', [msgKeepId]), 1, '남는 메시지는 보존');
    const roomRow = od.one('SELECT * FROM rooms WHERE id = ?', [roomId]);
    eq(roomRow.owner_id, null, '방 owner_id null');
    eq(roomRow.host_uid, null, '방 host_uid null');
    eq(roomRow.host_nick, '탈퇴한 회원', '방 host_nick 탈퇴한 회원');
    eq(roomRow.host_photo, null, '방 host_photo null');
    const roomKeepRow = od.one('SELECT * FROM rooms WHERE id = ?', [roomKeepId]);
    eq(roomKeepRow.owner_id, keepId, '남는 회원의 방 소유자 유지');
    ok(!Object.keys(roomRow).some((k) => k !== 'host_nick' && String(roomRow[k]).includes(targetId)), '방 행에 삭제 회원 id 흔적 없음');
    // 포인트: 행은 보존, user_id 는 삭제 표식으로 익명화
    const tombRow = od.one('SELECT user_id FROM point_ledger WHERE user_id LIKE ? LIMIT 1', ['deleted:%']);
    ok(!!tombRow, 'point_ledger 행이 삭제 표식으로 보존됨');
    eq(cnt('SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ?', [targetId]), 0, 'point_ledger 에 삭제 회원 id 없음');
    eq(cnt('SELECT COUNT(*) AS n FROM point_payments WHERE user_id = ?', [targetId]), 0, 'point_payments 에 삭제 회원 id 없음');
    const payRow = od.one('SELECT * FROM point_payments WHERE order_id = ?', ['test-order-del-1']);
    ok(!!payRow && payRow.status === 'confirmed' && String(payRow.user_id).indexOf('deleted:') === 0, 'point_payments 결제 기록은 삭제 표식으로 보존', payRow && { user_id: payRow.user_id, status: payRow.status });
    eq(cnt('SELECT COUNT(*) AS n FROM audit_logs WHERE action = ? AND target_id = ?', ['user_deleted', targetId]), 1, 'audit_logs 에 user_deleted 1건');
    const al = od.one('SELECT * FROM audit_logs WHERE action = ? AND target_id = ?', ['user_deleted', targetId]);
    const det = JSON.parse(al.detail);
    eq(det.nick, '삭제대상', 'DB audit_logs detail.nick 스냅샷');
    eq(det.email, 'delete-me@example.com', 'DB audit_logs detail.email 스냅샷');
    eq(al.admin_id, admin.user.id, 'DB audit_logs admin_id 기록');
    eq(cnt('SELECT COUNT(*) AS n FROM users'), 2, 'DB users 2명');
    // 삭제 대상 id 가 남아 있는 테이블이 없는지(감사·톰스톤 제외) 전수 확인
    const leftover = [];
    ['sessions:user_id', 'push_subscriptions:user_id', 'room_members:user_id', 'muted_rooms:user_id', 'blocks:user_id', 'blocks:blocked_user_id',
      'room_kicks:user_id', 'room_invites:from_user_id', 'room_invites:to_user_id', 'messages:user_id', 'talks:user_id', 'talk_comments:user_id',
      'rooms:owner_id', 'rooms:host_uid', 'reports:reporter_id', 'reports:target_uid', 'point_ledger:user_id', 'point_payments:user_id'].forEach((pair) => {
      const [tb, col] = pair.split(':');
      const n = cnt('SELECT COUNT(*) AS n FROM ' + tb + ' WHERE ' + col + ' = ?', [targetId]);
      if (n > 0) leftover.push(pair + '=' + n);
    });
    eq(leftover.length, 0, '삭제 회원 id 를 참조하는 종속 행 없음 (전수 확인)', leftover);
    od.db.close();

    /* ── 재기동 + 콘텐츠 없는 회원 삭제 ─────────────────────────── */
    section('재기동 후 정상 동작 · 빈 회원 삭제');
    srv = await startServer(env);
    eq((await admin.req('GET', '/api/admin/state')).status, 200, '삭제 반영 DB 로 재기동 후 /api/admin/state 200');
    eq((await admin.req('GET', '/api/admin/points/ledger')).status, 200, '재기동 후 포인트 원장 200');
    eq((await guest.req('GET', '/api/rooms?area=cheonan-seobuk')).status, 200, '재기동 후 방 목록 200');
    eq((await guest.req('GET', '/api/talks?area=cheonan-seobuk')).status, 200, '재기동 후 토크 목록 200');

    const empty = client(base);
    r = await empty.req('POST', '/api/auth/local', { nickname: '빈회원', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '빈 회원 가입');
    const emptyId = r.data.user.id;
    r = await admin.req('DELETE', '/api/admin/users/' + encodeURIComponent(emptyId));
    eq(r.status, 200, '콘텐츠 없는 회원 삭제 200');
    eq(r.data.counts.messages, 0, '빈 회원 counts.messages 0');
    eq(r.data.counts.talks, 0, '빈 회원 counts.talks 0');
    eq(r.data.counts.reportsAgainst, 0, '빈 회원 counts.reportsAgainst 0');
    r = await admin.req('DELETE', '/api/admin/users/' + encodeURIComponent(emptyId));
    eq(r.status, 404, '이미 삭제한 회원 다시 삭제 → 404');

    /* ── 단일 관리자 잠금: admin-code 로그인은 Google 관리자가 있으면 그 계정으로 ── */
    section('단일 관리자 잠금 — admin-code 로그인이 Google 관리자 계정을 재사용');
    {
      const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 'dtalk-admin-lock-test-'));
      const dataDir2 = path.join(tmp2, 'data');
      fs.mkdirSync(dataDir2, { recursive: true });
      const dbFile2 = path.join(dataDir2, 'dongnetalk.sqlite');
      const port2 = await freePort();
      const env2 = { PORT: String(port2), DATA_DIR: dataDir2, NODE_ENV: 'production' };
      let srv2 = await startServer(env2);
      const getCookies2 = (rr) => (typeof rr.headers.getSetCookie === 'function' ? rr.headers.getSetCookie() : [rr.headers.get('set-cookie')]).filter(Boolean);
      try {
        const code2 = fs.readFileSync(path.join(dataDir2, 'admin-code.txt'), 'utf8').trim();
        // 1) 관리자가 하나도 없을 때(신규 설치) — 기존처럼 운영자 계정을 만들고 로그인
        let rr = await fetch(srv2.base + '/api/admin/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code2 }) });
        let jj = await rr.json();
        eq(rr.status, 200, '신규 설치: admin-code 부트스트랩 200');
        eq(jj.user && jj.user.nickname, '운영자', '신규 설치: 운영자 계정 생성');
        eq(jj.user && jj.user.role, 'admin', '신규 설치: 운영자 role admin');
        eq(jj.googleAdmin, undefined, '신규 설치: Google 관리자 재사용 아님');
        ok(getCookies2(rr).some((x) => x.indexOf('dt_sid=') === 0), '신규 설치: dt_sid 세션 쿠키 발급');
        const operatorId = jj.user && jj.user.id;

        // 2) Google 관리자 계정이 생긴 뒤 — 운영자 계정을 새로 만들지 않고 그 Google 관리자로 로그인
        await stopServer(srv2);
        const t2 = Date.now();
        let od2 = await openDb(dbFile2);
        od2.run("INSERT INTO users(id, google_sub, email, nickname, avatar_url, interest_tags, area_key, onboarded_at, role, status, created_at, last_login_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
          ['u_googleadmin', 'sub-googleadmin-1', 'owner@gmail.com', '아무거나TV', null, '[]', 'cheonan-seobuk', t2, 'admin', 'active', t2, t2]);
        od2.save(); od2.db.close();
        srv2 = await startServer(env2);

        rr = await fetch(srv2.base + '/api/admin/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code2 }) });
        jj = await rr.json();
        eq(rr.status, 200, 'Google 관리자 존재: admin-code 부트스트랩 200');
        eq(jj.googleAdmin, true, 'Google 관리자 존재: googleAdmin:true 로 응답');
        eq(jj.user && jj.user.id, 'u_googleadmin', 'Google 관리자 존재: 기존 Google 관리자 계정으로 로그인');
        eq(jj.user && jj.user.email, 'owner@gmail.com', 'Google 관리자 존재: 소유자 Google 계정');
        eq(jj.user && jj.user.role, 'admin', 'Google 관리자 존재: role admin');
        const c2 = getCookies2(rr).find((x) => x.indexOf('dt_sid=') === 0) || '';
        ok(c2.indexOf('dt_sid=') === 0, 'Google 관리자 존재: 그 계정의 dt_sid 세션 쿠키 발급');
        const sid2 = c2 ? decodeURIComponent(/^dt_sid=([^;]+)/.exec(c2)[1]) : '';
        const st2 = await fetch(srv2.base + '/api/admin/state', { headers: { Cookie: 'dt_sid=' + sid2 } });
        eq(st2.status, 200, 'Google 관리자 존재: 발급 세션으로 /api/admin/state 200');
        const stj = await st2.json();
        ok(!stj.state.serverMembers.some((m) => m.nick === '운영자' && m.userId !== operatorId), 'Google 관리자 존재: 운영자 계정을 새로 만들지 않음');
        eq(stj.state.serverMembers.length, 2, 'Google 관리자 존재: 회원은 기존 운영자 1 + Google 관리자 1 그대로');
        await sleep(300);
        let od3 = await openDb(dbFile2);
        eq(Number((od3.one("SELECT COUNT(*) AS n FROM users WHERE nickname = '운영자'") || {}).n), 1, 'Google 관리자 존재: 운영자 계정 추가 생성 없음');
        od3.db.close();

        // 3) 일반 회원이 admin-code 를 넣어도 관리자로 승격되지 않고 Google 관리자 계정으로 전환된다
        const normal = client(srv2.base);
        const nreg = await normal.req('POST', '/api/auth/local', { nickname: '일반회원', areaKey: 'cheonan-seobuk' });
        eq(nreg.status, 200, '일반 회원 가입');
        normal.token = nreg.data.token; normal.user = nreg.data.user;
        const nr = await fetch(srv2.base + '/api/admin/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + normal.token }, body: JSON.stringify({ code: code2 }) });
        const nj = await nr.json();
        eq(nr.status, 200, '일반 회원이 admin-code 입력: 200');
        eq(nj.user && nj.user.id, 'u_googleadmin', '일반 회원이 admin-code 입력: Google 관리자 계정으로 로그인');
        await sleep(300);
        let od4 = await openDb(dbFile2);
        eq((od4.one('SELECT role FROM users WHERE id = ?', [normal.user.id]) || {}).role, 'user', '일반 회원은 관리자로 승격되지 않음(role user 유지)');
        eq(Number((od4.one("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'") || {}).n), 2, '관리자는 운영자 + Google 관리자 2명 그대로(늘지 않음)');
        od4.db.close();

        // 4) 여분 관리자(운영자)를 Google 관리자 세션으로 삭제 → 관리자 1명만 남는다
        const delOp = await fetch(srv2.base + '/api/admin/users/' + encodeURIComponent(operatorId), { method: 'DELETE', headers: { Cookie: 'dt_sid=' + sid2 } });
        const delOpJ = await delOp.json();
        eq(delOp.status, 200, 'Google 관리자가 여분 운영자 계정 DELETE → 200');
        eq(delOpJ.deleted && delOpJ.deleted.id, operatorId, '여분 운영자 삭제: deleted.id === 운영자');
        await sleep(300);
        let od5 = await openDb(dbFile2);
        eq(Number((od5.one("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'") || {}).n), 1, '운영자 삭제 후 관리자 1명(Google 관리자)만 남음');
        eq((od5.one("SELECT google_sub FROM users WHERE id = 'u_googleadmin'") || {}).google_sub, 'sub-googleadmin-1', '남은 관리자는 Google 관리자 계정');
        od5.db.close();

        // 5) 운영자 삭제 뒤에도 admin-code 입력은 Google 관리자 로그인으로 이어지고 운영자를 다시 만들지 않는다
        rr = await fetch(srv2.base + '/api/admin/bootstrap', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: code2 }) });
        jj = await rr.json();
        eq(rr.status, 200, '운영자 삭제 후 admin-code 입력: 200');
        eq(jj.user && jj.user.id, 'u_googleadmin', '운영자 삭제 후에도 Google 관리자 계정으로 로그인');
        await sleep(300);
        let od6 = await openDb(dbFile2);
        eq(Number((od6.one("SELECT COUNT(*) AS n FROM users WHERE nickname = '운영자'") || {}).n), 0, '운영자를 다시 만들지 않음');
        eq(Number((od6.one('SELECT COUNT(*) AS n FROM users') || {}).n), 2, '회원은 Google 관리자 + 일반회원 2명 그대로');
        od6.db.close();

        // 6) 마지막 관리자인 Google 관리자 본인 삭제는 self 가드로 막힌다
        const selfDel = await fetch(srv2.base + '/api/admin/users/u_googleadmin', { method: 'DELETE', headers: { Cookie: 'dt_sid=' + sid2 } });
        const selfJ = await selfDel.json();
        eq(selfDel.status, 400, '마지막 관리자 본인 DELETE → 400');
        eq(selfJ.error, 'cannot_delete_self', '본인 삭제 에러 코드 cannot_delete_self');
      } finally {
        await stopServer(srv2);
        try { fs.rmSync(tmp2, { recursive: true, force: true }); } catch (e) {}
      }
    }
  } finally {
    await stopServer(srv);
  }

  console.log('\n══════════════════════════════════════════');
  console.log('통과 ' + pass + ' · 실패 ' + fail);
  if (fail) {
    console.log('\n실패 목록:');
    failures.forEach((f) => console.log(' - ' + f));
    process.exit(1);
  }
  console.log('모든 회원 삭제 검증 통과 ✅');
  process.exit(0);
}

main().catch((e) => { console.error('\n테스트 실행 오류:', e); process.exit(1); });
