/* ═══════════════════════════════════════════════════════════════════════
   동네톡 관리자 방 삭제(DELETE /api/admin/rooms/:id) 자동 검증 (외부 의존성 없음)
   실행: node tests/room-delete.test.js   (저장소 루트 dtalk-server 에서, 또는 어디서든)
   · 임시 DATA_DIR + 임시 PORT 로 실제 server.js 를 띄워 HTTP·WebSocket 으로 검증한다
   · 방 삭제 후 rooms.deleted_at 기록 · 감사 로그 room_deleted · WebSocket room_deleted 브로드캐스트
   · /api/bootstrap · /api/rooms · /api/admin/rooms · /api/admin/state · /api/admin/dashboard 에서 즉시 숨김
   · 방 상세·메시지 404, 다시 삭제 404, 비로그인 401 · 비관리자 403
   · 관리자는 다른 회원이 만든 방도 삭제할 수 있고 내가 만든 방도 삭제할 수 있다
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
  c.req = async function (method, url, body) {
    const headers = {};
    if (c.token) headers.Authorization = 'Bearer ' + c.token;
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
  return { db, all, one };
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
async function waitEvent(st, pred, ms) {
  const until = Date.now() + (ms || 3000);
  while (Date.now() < until) { const hit = st.events.find(pred); if (hit) return hit; await sleep(40); }
  return null;
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtalk-room-delete-test-'));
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
    section('계정 준비 (관리자 · 방장 회원 · 남는 회원)');
    const admin = client(base);
    let r = await admin.req('POST', '/api/auth/local', { nickname: '방삭제관리', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '관리자 로컬 가입 성공');
    admin.token = r.data.token; admin.user = r.data.user;
    r = await admin.req('POST', '/api/admin/bootstrap', { code });
    eq(r.status, 200, '관리자 코드로 관리자 권한 활성화');
    admin.user = r.data.user;
    eq(admin.user.role, 'admin', '관리자 role === admin');

    const owner = client(base);
    r = await owner.req('POST', '/api/auth/local', { nickname: '방장회원', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '방장 회원 가입 성공');
    owner.token = r.data.token; owner.user = r.data.user;

    const other = client(base);
    r = await other.req('POST', '/api/auth/local', { nickname: '남는회원', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '남는 회원 가입 성공');
    other.token = r.data.token; other.user = r.data.user;

    const anon = client(base);

    /* ── 방 준비 ───────────────────────────────────────────────── */
    section('방 준비 (다른 회원이 만든 방 2개 + 관리자가 만든 방 1개)');
    r = await owner.req('POST', '/api/rooms', { title: '지울 방 A', intro: '삭제될 방', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, '방장 회원이 방 A 생성');
    const roomA = r.data.room.id;
    r = await owner.req('POST', '/api/rooms', { title: '남길 방 B', intro: '남을 방', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, '방장 회원이 방 B 생성');
    const roomB = r.data.room.id;
    r = await admin.req('POST', '/api/rooms', { title: '관리자 방 C', intro: '내가 만든 방', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, '관리자가 방 C 생성');
    const roomC = r.data.room.id;

    r = await other.req('POST', '/api/rooms/' + roomA + '/join', {});
    eq(r.status, 200, '남는 회원이 방 A 참여');
    r = await other.req('POST', '/api/rooms/' + roomA + '/messages', { text: '방 A 의 마지막 메시지' });
    eq(r.status, 201, '방 A 에 메시지 전송');

    const wsConn = await openWs(base, owner.token);
    ok(!!wsConn.st.hello, '방장 회원 WebSocket 연결(hello)');
    const wsAdmin = await openWs(base, admin.token);
    ok(!!wsAdmin.st.hello, '관리자 WebSocket 연결(hello)');

    /* ── 삭제 전 상태 ──────────────────────────────────────────── */
    section('삭제 전 조회 — 방 A 가 모든 목록에 보인다');
    r = await anon.req('GET', '/api/bootstrap?area=cheonan-seobuk');
    eq(r.status, 200, '비로그인 /api/bootstrap 200');
    ok(r.data.rooms.some((x) => x.id === roomA && x.title === '지울 방 A'), '/api/bootstrap 에 방 A');
    ok(r.data.rooms.some((x) => x.id === roomB), '/api/bootstrap 에 방 B');
    r = await anon.req('GET', '/api/rooms?area=cheonan-seobuk');
    eq(r.status, 200, '/api/rooms 200');
    ok(r.data.rooms.some((x) => x.id === roomA), '/api/rooms 에 방 A');
    r = await admin.req('GET', '/api/admin/rooms');
    ok(r.status === 200 && r.data.rooms.some((x) => x.id === roomA), '/api/admin/rooms 에 방 A');
    r = await admin.req('GET', '/api/admin/state');
    ok(r.status === 200 && r.data.state.rooms.some((x) => x.id === roomA), '/api/admin/state.rooms 에 방 A');
    r = await admin.req('GET', '/api/admin/dashboard');
    eq(r.data.totalRooms, 3, '대시보드 totalRooms 3');
    eq(r.data.openRooms, 3, '대시보드 openRooms 3');
    eq(r.data.userRooms, 3, '대시보드 userRooms 3');
    eq(r.data.closedRooms, 0, '대시보드 closedRooms 0');

    /* ── 권한 거절 ─────────────────────────────────────────────── */
    section('권한 거절 — 비로그인 401 · 비관리자 403');
    r = await anon.req('DELETE', '/api/admin/rooms/' + roomA);
    eq(r.status, 401, '비로그인 DELETE /api/admin/rooms/:id → 401');
    r = await owner.req('DELETE', '/api/admin/rooms/' + roomA);
    eq(r.status, 403, '비관리자 DELETE /api/admin/rooms/:id → 403');
    r = await admin.req('DELETE', '/api/admin/rooms/없는방');
    eq(r.status, 404, '없는 방 DELETE → 404');

    /* ── 관리자가 다른 회원의 방 삭제 ───────────────────────────── */
    section('관리자가 다른 회원이 만든 방 A 삭제');
    r = await admin.req('DELETE', '/api/admin/rooms/' + roomA);
    eq(r.status, 200, 'DELETE /api/admin/rooms/:id → 200');
    eq(r.data.ok, true, '응답 ok:true');
    const ev = await waitEvent(wsConn.st, (m) => m.type === 'room_deleted' && m.roomId === roomA, 3000);
    ok(!!ev, '방장 회원 WebSocket 에 room_deleted { roomId } 수신', wsConn.st.events.map((m) => m.type));
    const evAdmin = await waitEvent(wsAdmin.st, (m) => m.type === 'room_deleted' && m.roomId === roomA, 3000);
    ok(!!evAdmin, '관리자 WebSocket 에 room_deleted { roomId } 수신');

    section('삭제 후 — 방 A 가 목록·앱 API·대시보드에서 즉시 사라진다');
    r = await anon.req('GET', '/api/bootstrap?area=cheonan-seobuk');
    ok(r.status === 200 && !r.data.rooms.some((x) => x.id === roomA), '/api/bootstrap 에서 방 A 제거');
    ok(r.data.rooms.some((x) => x.id === roomB) && r.data.rooms.some((x) => x.id === roomC), '/api/bootstrap 에 방 B·C 는 남음');
    r = await anon.req('GET', '/api/rooms?area=cheonan-seobuk');
    ok(r.status === 200 && !r.data.rooms.some((x) => x.id === roomA), '/api/rooms 에서 방 A 제거');
    r = await admin.req('GET', '/api/admin/rooms');
    ok(r.status === 200 && !r.data.rooms.some((x) => x.id === roomA), '/api/admin/rooms 에서 방 A 제거');
    eq(r.data.rooms.length, 2, '/api/admin/rooms 2개 남음');
    r = await admin.req('GET', '/api/admin/state');
    ok(r.status === 200 && !r.data.state.rooms.some((x) => x.id === roomA), '/api/admin/state.rooms 에서 방 A 제거');
    ok(r.data.state.moderation.log.some((x) => x.text.indexOf('방 삭제 · 지울 방 A') !== -1), '감사 로그(moderation.log)에 방 삭제 · 지울 방 A');
    r = await admin.req('GET', '/api/admin/dashboard');
    eq(r.data.totalRooms, 2, '대시보드 totalRooms 2');
    eq(r.data.openRooms, 2, '대시보드 openRooms 2');
    eq(r.data.userRooms, 2, '대시보드 userRooms 2');
    ok(r.data.recentActivity.some((x) => String(x.text || '').indexOf('방 삭제 · 지울 방 A') !== -1), '대시보드 최근 활동에 방 삭제 기록');

    r = await anon.req('GET', '/api/rooms/' + roomA);
    eq(r.status, 404, '삭제된 방 상세 GET → 404');
    r = await other.req('GET', '/api/rooms/' + roomA + '/messages');
    eq(r.status, 404, '삭제된 방 메시지 GET → 404');
    r = await admin.req('DELETE', '/api/admin/rooms/' + roomA);
    eq(r.status, 404, '이미 삭제한 방 재삭제 → 404');
    r = await owner.req('POST', '/api/rooms/' + roomA + '/join', {});
    ok(r.status === 404 || r.status === 400, '삭제된 방 참여 시도 거절', r.status);
    r = await owner.req('POST', '/api/rooms', { title: '지울 방 A', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, '같은 제목의 새 방은 다시 만들 수 있음(다른 id)');
    ok(r.data.room.id !== roomA, '새 방 id 는 삭제된 방과 다름');

    /* ── 관리자가 자기 방도 삭제 ───────────────────────────────── */
    section('관리자가 자기가 만든 방 C 도 삭제');
    r = await admin.req('DELETE', '/api/admin/rooms/' + roomC);
    eq(r.status, 200, '관리자 자기 방 C DELETE → 200');
    r = await admin.req('GET', '/api/admin/rooms');
    ok(!r.data.rooms.some((x) => x.id === roomC), '/api/admin/rooms 에서 방 C 제거');

    /* ── 정적 파일 버전·삭제 버튼 ──────────────────────────────── */
    section('정적 파일 버전·삭제 버튼 코드');
    let html = '';
    { const rr = await fetch(base + '/admin'); html = await rr.text(); eq(rr.status, 200, 'GET /admin 200'); }
    ok(html.includes('admin.js?v=20261231-2'), '/admin → admin.js?v=20261231-2');
    let sw = '';
    { const rr = await fetch(base + '/sw.js'); sw = await rr.text(); eq(rr.status, 200, 'GET /sw.js 200'); }
    ok(sw.includes("dongnetalk-v32"), '/sw.js 캐시 dongnetalk-v32');
    let ajs = '';
    { const rr = await fetch(base + '/admin.js'); ajs = await rr.text(); eq(rr.status, 200, 'GET /admin.js 200'); }
    ok(ajs.includes('data-room-act="delete"'), 'admin.js 에 방 삭제 버튼(data-room-act="delete")');
    ok(ajs.includes('ad-btn sm danger" data-room-act="delete"'), '방 삭제 버튼은 빨간 danger 스타일');
    ok(ajs.includes('삭제한 방은 목록과 앱에서 즉시 사라지며 복구할 수 없어요. 정말 삭제할까요?'), 'admin.js 에 방 삭제 경고 문구');
    ok(ajs.includes('/api/admin/rooms/'), 'admin.js 에서 /api/admin/rooms/ 호출');

    try { wsConn.ws.close(); wsAdmin.ws.close(); } catch (e) {}

    /* ── 서버 종료 후 DB 직접 검증 ─────────────────────────────── */
    section('서버 종료 후 DB 파일 검증');
    await stopServer(srv);
    {
      const od = await openDb(dbFile);
      const row = od.one('SELECT id, deleted_at FROM rooms WHERE id = ?', [roomA]);
      ok(!!row && Number(row.deleted_at) > 0, 'rooms.deleted_at 설정됨(soft delete)', row);
      const rowB = od.one('SELECT id, deleted_at FROM rooms WHERE id = ?', [roomB]);
      ok(!!rowB && !rowB.deleted_at, '남길 방 B 는 deleted_at NULL');
      const rowC = od.one('SELECT id, deleted_at FROM rooms WHERE id = ?', [roomC]);
      ok(!!rowC && Number(rowC.deleted_at) > 0, '관리자 방 C deleted_at 설정됨');
      const logs = od.all("SELECT * FROM audit_logs WHERE action = 'room_deleted' ORDER BY created_at DESC");
      ok(logs.some((l) => l.target_id === roomA), 'audit_logs 에 room_deleted(방 A) 기록');
      ok(logs.some((l) => l.target_id === roomC), 'audit_logs 에 room_deleted(방 C) 기록');
      let detail = {};
      try { detail = JSON.parse(logs.find((l) => l.target_id === roomA).detail || '{}'); } catch (e) {}
      eq(detail.title, '지울 방 A', 'audit_logs detail.title = 지울 방 A');
      // 방 A 메시지는 지우지 않고 남겨 둔다(soft delete)
      const msgs = od.one('SELECT COUNT(*) AS n FROM messages WHERE room_id = ?', [roomA]);
      ok(Number(msgs && msgs.n) >= 1, '삭제된 방의 메시지 행은 보존(soft delete)');
      od.db.close();
    }
  } finally {
    await stopServer(srv);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }

  console.log('\n══════════════════════════════════════════');
  console.log('통과 ' + pass + ' · 실패 ' + fail);
  if (fail) {
    console.log('\n실패 목록:');
    failures.forEach((f) => console.log(' - ' + f));
    process.exit(1);
  }
  console.log('모든 방 삭제 검증 통과 ✅');
  process.exit(0);
}

main().catch((e) => { console.error('\n테스트 실행 오류:', e); process.exit(1); });
