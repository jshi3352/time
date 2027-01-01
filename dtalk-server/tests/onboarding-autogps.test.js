/* ═══════════════════════════════════════════════════════════════════════
   동네톡 — 신규 Google 회원 온보딩 교착(409 profile_required) 수정 · 첫 방문 자동 GPS
   자동 검증 — 외부 의존성 없음
   실행: node tests/onboarding-autogps.test.js   (dtalk-server 폴더에서 또는 어디서든)

   A. 정적 검증 (public/app.js · public/sw.js · public/index.html)
      · 첫 방문(수동 선택 없음 · ?area=/?room= 없음)이면 useGps({ silent: true }) 를 한 번 자동 호출
      · 수동으로 동네를 고르면 areaChosen = true 로 저장해 자동 GPS 가 덮지 않음
      · 자동 GPS 실패(권한 거부 등)는 조용히 기본 동네 유지 — 오류 토스트 없음
      · 시작하기(finishWelcome): 사진을 안 건드리면 photo 를 보내지 않아 구글 계정 사진을 보존,
        구글 사진을 고르면 restoreGooglePhoto 로 보냄
      · profile_required(409)·WS 4409 를 받으면 시작하기 시트를 열어 마무리
      · sw.js dongnetalk-v32 · index/admin 자산 ?v=20261228-6

   B. 실제 서버 검증 (임시 DATA_DIR + 임시 PORT + mock-google 프리로드)
      · 신규 Google 회원(onboarded_at NULL): PUT /api/profile { onboarded: true } → 200 · user.onboarded true
        · 사진 미지정 시 구글 계정 사진(avatar_url·google_avatar_url) 보존
        · 직후 POST /api/rooms/:id/join · 메시지 전송 · WS 연결 · 방 만들기 모두 성공
      · 정지된 미온보딩 회원: PUT /api/profile → 403 suspended (온보딩 불가)
      · 비로그인: PUT /api/profile → 401 login_required
      · GPS 좌표(강남) → /api/location/resolve → seoul-gangnam (자동 GPS 가 쓰는 API)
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
const PUBLIC = path.join(ROOT, 'public');
const MOCK_PATH = path.join(ROOT, 'tests', 'helpers', 'mock-google.js');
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
    cwd: ROOT,
    env: Object.assign({}, process.env, env, { NODE_OPTIONS: '--require "' + MOCK_PATH + '"' }),
    stdio: ['ignore', 'pipe', 'pipe']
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

function setCookies(r) {
  if (typeof r.headers.getSetCookie === 'function') return r.headers.getSetCookie();
  const v = r.headers.get('set-cookie');
  return v ? [v] : [];
}
function cookieValue(list, name) {
  for (const c of list) {
    const raw = String(c).trim();
    if (raw.indexOf(name + '=') === 0) {
      const m = new RegExp('^' + name + '=([^;]*)').exec(raw);
      return m ? decodeURIComponent(m[1]) : null;
    }
  }
  return null;
}

async function rawGet(base, urlPath, headers) {
  const h = Object.assign({}, headers || {});
  const r = await fetch(base + urlPath, { method: 'GET', redirect: 'manual', headers: h });
  const text = await r.text().catch(() => '');
  return { status: r.status, location: r.headers.get('location') || '', body: text, setCookie: setCookies(r) };
}

/** Authorization: Bearer 토큰 또는 Cookie 세션으로 API 호출 */
function client(base, mode) {
  const c = { token: '', cookie: '', user: null };
  c.req = async function (method, url, body) {
    const headers = {};
    if (c.token) headers.Authorization = 'Bearer ' + c.token;
    if (c.cookie) headers.Cookie = c.cookie;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await r.text();
    let data = {}; try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { _raw: text }; }
    return { status: r.status, data };
  };
  return c;
}

/** 새 Google 계정으로 웹 OAuth 로그인 — dt_sid 쿠키를 받아 클라이언트에 담는다 */
async function googleLoginNew(base, c, code) {
  const bg = await rawGet(base, '/api/auth/google');
  let state = '';
  try { state = new URL(bg.location).searchParams.get('state') || ''; } catch (e) {}
  const cb = await rawGet(base, '/api/auth/google/callback?code=' + encodeURIComponent(code) + '&state=' + state, { Cookie: 'dt_oauth_state=' + state });
  const sid = cookieValue(cb.setCookie, 'dt_sid');
  if (sid) c.cookie = 'dt_sid=' + sid;
  return { bg, cb, sid };
}

function openWs(base, auth) {
  return new Promise((resolve) => {
    const url = base.replace(/^http/, 'ws') + '/ws' + (auth.token ? '?token=' + encodeURIComponent(auth.token) : '');
    let ws;
    try {
      ws = auth.cookie ? new WebSocket(url, { headers: { Cookie: auth.cookie } }) : new WebSocket(url);
    } catch (e) { resolve({ ws: null, st: { hello: null, closed: { code: -1, reason: String(e) }, events: [] } }); return; }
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

const PHOTO_DATA = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAABAAEDASIAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AKwA/9k=';

/* ── A. 정적 검증 ─────────────────────────────────────────── */
function staticChecks() {
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const admin = fs.readFileSync(path.join(PUBLIC, 'admin.html'), 'utf8');
  const ajs = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
  const sw = fs.readFileSync(path.join(PUBLIC, 'sw.js'), 'utf8');
  const css = fs.readFileSync(path.join(PUBLIC, 'styles.css'), 'utf8');

  section('A1. 첫 방문 자동 GPS — app.js');
  ok(ajs.includes('areaChosen: false'), 'defaults() 에 areaChosen: false 기본값');
  ok(ajs.includes('function shouldAutoGps()'), 'shouldAutoGps() 헬퍼 존재');
  ok(ajs.includes('if (state.areaChosen === true) return false;'), '수동 선택(areaChosen)이면 자동 GPS 건너뜀');
  ok(ajs.includes("if (entry.areaKey || entry.roomId) return false;"), '?area= · ?room= 링크면 자동 GPS 건너뜀');
  ok(ajs.includes('function autoGpsOnStart()') && ajs.includes('useGps({ silent: true })'), 'autoGpsOnStart() 가 useGps({ silent: true }) 호출');
  ok(ajs.includes('var autoGpsTried = false;'), '자동 GPS 는 페이지당 한 번만 시도(autoGpsTried)');
  ok(ajs.includes('function useGps(opts)') && ajs.includes("var silent = !!(opts && opts.silent === true);"), 'useGps(opts) 가 silent 옵션을 받음');
  ok(ajs.includes('if (!silent) toast(\'현재 위치를 확인하고 있어요…\');'), '조용한 자동 GPS 는 "확인하고 있어요" 안내 없음');
  ok(ajs.includes('if (mySeq !== gpsSeq || silent) return;'), '자동 GPS 실패(권한 거부·시간 초과) 때 오류 토스트 없이 조용히 유지');
  ok(ajs.includes('state.areaMode = \'gps\';'), 'GPS 성공 시 areaMode = gps');
  ok(ajs.includes("state.areaChosen = false;    // GPS 모드는 다음 방문에도 현재 위치로 다시 찾는다"), 'GPS 모드에서는 areaChosen=false 유지(다음 방문에도 자동 GPS)');
  ok(ajs.includes(".then(function () { autoGpsOnStart(); });"), 'serverAfterLogin(초기 동네 로드) 뒤 자동 GPS 시작');
  ok(ajs.includes('setTimeout(autoGpsOnStart, 120);'), '비서버(데모) 모드에서도 자동 GPS 시작');
  ok(ajs.includes("state.areaChosen = true;        // 사용자가 직접 고른 동네"), 'selectArea 에서 수동 선택 시 areaChosen = true');
  ok(ajs.includes("state.areaChosen = true;        // 사용자가 검색·주소록에서 직접 고른 지역"), '검색·주소록 선택에서도 areaChosen = true');
  ok(ajs.includes('hadAreaChosenField') && ajs.includes("parsed.areaMode === 'manual' && typeof parsed.areaKey === 'string'"), '예전 저장소 마이그레이션 — 기본 천안이 아닌 manual 동네는 선택으로 간주');
  ok(ajs.includes('gpsSeq++'), '늦게 도착한 GPS 응답이 최신 선택을 덮지 않게 gpsSeq 로 막음');
  ok(ajs.includes("toast('현재 위치로 ' + hit.dong + ' 동네를 찾았어요')"), '자동 GPS 성공 시 동네가 바뀌었을 때만 짧은 안내');
  ok(ajs.includes('areaInfo: function ()') && ajs.includes('autoGps: autoGpsOnStart'), '검증용 __dongneTalk.areaInfo·autoGps 노출');

  section('A2. 온보딩(시작하기) — 구글 사진 보존 · 409/4409 처리');
  ok(ajs.includes('var pendingAvatarTouched = false;'), 'pendingAvatarTouched 상태 존재');
  ok(ajs.includes('pendingAvatarTouched = false;') && ajs.includes('pendingAvatarTouched = true;'), 'openWelcome 에서 초기화 · 사진 선택/초기화/구글 사진 시 true');
  ok(!ajs.includes("var payload = { nickname: state.profile.nick, photo: state.profile.photo,"), 'finishWelcome payload 에서 photo 무조건 전송 제거');
  ok(ajs.includes("if (pendingAvatarTouched) state.profile.photo = pendingAvatar;"), '사진을 안 건드리면 state.profile.photo 유지');
  ok(ajs.includes("payload.photo = pendingAvatar;") && ajs.includes("pendingAvatar.indexOf('data:image/') === 0"), '새 사진(data:image/)만 photo 로 전송');
  ok(ajs.includes("payload.restoreGooglePhoto = true;"), '구글 계정 사진은 restoreGooglePhoto 로 서버에 요청');
  ok(ajs.includes("if (e && e.code === 4409) {"), 'WS 4409 profile_required → 표시 상태 정리 후 openWelcome');
  ok(ajs.includes("e.data.error === 'profile_required'"), '방 입장·메시지 409 profile_required → openWelcome');
  ok(ajs.includes('state.profile.onboarded !== true) {') && ajs.includes("openWelcome('가입을 마무리해 주세요');"), '로그인만 하고 온보딩 전이면 시작하기 시트 자동 열림');
  ok(ajs.includes("openWelcome('가입을 마무리하면 이 방에서 바로 대화할 수 있어요')"), '미온보딩 회원이 방에 들어오면 시작하기 시트 안내');

  section('A3. 버전·캐시');
  ok(sw.includes("const CACHE = 'dongnetalk-v32'"), 'sw.js 캐시 dongnetalk-v32');
  ok(html.includes('app.js?v=20261228-6') && html.includes('styles.css?v=20261228-6'), 'index.html 자산 ?v=20261228-6');
  ok(admin.includes('admin.js?v=20270102-1') && admin.includes('admin.css?v=20270102-1') && admin.includes('styles.css?v=20261228-6'), 'admin.html 자산 ?v=20261228-6');

  section('A4. Google 가입 버튼 색상 구분 — Google 블루 + 4색 G');
  ok(/\.btn-google\{[^}]*background:#1A73E8/.test(css), 'styles.css .btn-google 배경 = Google 블루 #1A73E8');
  ok(/\.btn-google\{[^}]*color:#fff/.test(css), '.btn-google 글자색 = 흰색');
  ok(css.includes('border:1px solid #1A73E8;background:#1A73E8'), '.btn-google 테두리도 Google 블루(고대비)');
  ok(css.includes('.btn-google:hover{background:#1765CC;border-color:#1765CC}'), '.btn-google:hover 진한 Google 블루');
  ok(css.includes('.btn-google:active{transform:scale(.98);background:#165BBD;border-color:#165BBD}'), '.btn-google:active 눌림 색');
  ok(/\.google-g\{[^}]*background:#fff/.test(css), '.google-g 흰 원 배지');
  ok(css.includes('.google-g svg{width:14px;height:14px;display:block}'), '.google-g 안 4색 G SVG 크기');
  ok(!/\.btn-google\{[^}]*background:#fff/.test(css), '.btn-google 예전 흰 배경 제거(보조 버튼과 구분)');
  ok(css.includes('background:var(--brand);color:#fff;') && css.includes('var(--brand)'), '기본 버튼(.btn-solid)은 기존 보라색 유지');
  ok(html.includes('fill="#EA4335"') && html.includes('fill="#4285F4"') && html.includes('fill="#FBBC05"') && html.includes('fill="#34A853"'), 'index.html 4색 Google G 경로(빨강·파랑·노랑·초록)');
  const gCount = (html.match(/class="google-g" aria-hidden="true"><svg/g) || []).length;
  ok(gCount === 4, 'index.html google-g 4곳 모두 4색 G SVG(시작하기·내 정보 연결상태·내 정보 버튼·Google 시트)', gCount);
  ok(/<button[^>]*id="welcome-google-btn"[\s\S]*?<span class="google-g"[^>]*><svg/.test(html), '시작하기 시트 #welcome-google-btn 안에 4색 G SVG');
  ok(/<button[^>]*id="profile-google-btn"[\s\S]*?<span class="google-g"[^>]*><svg/.test(html), '내 정보 #profile-google-btn 안에 4색 G SVG');
}

/* ── B. 서버 검증 ─────────────────────────────────────────── */
async function liveChecks() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtalk-onboarding-test-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const dbFile = path.join(dataDir, 'dongnetalk.sqlite');
  const port = await freePort();
  const env = { PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production' };
  let srv = await startServer(env);
  const base = srv.base;
  console.log('\n테스트 서버: ' + base + ' · DATA_DIR=' + dataDir);

  try {
    const adminCode = fs.readFileSync(path.join(dataDir, 'admin-code.txt'), 'utf8').trim();
    ok(adminCode.length > 0, '임시 DATA_DIR 에 admin-code.txt 생성');

    /* ── 준비: 관리자 + Google OAuth 설정 + 방 하나 ─────────── */
    section('B1. 준비 — 관리자 · Google OAuth · 강남 방');
    const admin = client(base);
    let r = await admin.req('POST', '/api/auth/local', { nickname: '온보딩관리자', areaKey: 'seoul-gangnam' });
    eq(r.status, 200, '관리자 로컬 가입');
    admin.token = r.data.token; admin.user = r.data.user;
    r = await admin.req('POST', '/api/admin/bootstrap', { code: adminCode });
    eq(r.status, 200, '관리자 코드로 관리자 활성화');
    admin.user = r.data.user;
    r = await admin.req('PUT', '/api/admin/auth-config', {
      enabled: true, clientId: 'test-client-id.apps.googleusercontent.com', clientSecret: 'test-client-secret',
      redirectUri: base + '/api/auth/google/callback', adminEmails: ''
    });
    eq(r.status, 200, 'Google OAuth 설정 저장');
    eq(r.data.googleReady, true, 'googleReady === true');

    r = await admin.req('POST', '/api/rooms', { title: '강남 테스트 방', cat: '동네수다', areaKey: 'seoul-gangnam', radius: 3000 });
    eq(r.status, 201, '관리자가 강남 테스트 방 생성');
    const roomId = r.data.room && r.data.room.id;
    ok(!!roomId, '방 id 생성', roomId);

    /* ── B2. GPS 위치 → 동네 매칭 API ─────────────────────────── */
    section('B2. GPS 좌표 → 동네 매칭 (/api/location/resolve)');
    const guest = client(base);
    r = await guest.req('POST', '/api/location/resolve', { lat: 37.4979, lng: 127.0276 });
    eq(r.status, 200, '강남 좌표(37.4979,127.0276) → 200');
    eq(r.data.areaKey, 'seoul-gangnam', '강남 좌표 → areaKey seoul-gangnam');
    eq(r.data.area && r.data.area.dong, '역삼동', '응답 동네 이름 = 역삼동');
    ok(r.data.area && r.data.area.lat === undefined && r.data.area.lng === undefined, '응답에는 좌표가 담기지 않음');

    /* ── B3. 비로그인 PUT /api/profile → 401 ─────────────────── */
    section('B3. 비로그인 — PUT /api/profile → 401 login_required');
    r = await guest.req('PUT', '/api/profile', { nickname: '익명', onboarded: true });
    eq(r.status, 401, '비로그인 PUT /api/profile → 401');
    eq(r.data.error, 'login_required', '비로그인 PUT /api/profile → login_required');

    /* ── B4. 신규 Google 회원 — 온보딩 교착 해소 ──────────────── */
    section('B4. 신규 Google 회원(onboarded_at NULL) → PUT /api/profile 로 가입 완료');
    const gnew = client(base);
    const g1 = await googleLoginNew(base, gnew, 'newuser1');
    eq(g1.cb.status, 302, '신규 Google 계정 콜백 302');
    ok(!!g1.sid && /^[0-9a-f]{64}$/.test(g1.sid), '웹 콜백 dt_sid 세션 쿠키 발급');

    r = await gnew.req('GET', '/api/auth/me');
    eq(r.status, 200, 'GET /api/auth/me 200');
    eq(r.data.authenticated, true, '신규 Google 회원 authenticated === true');
    eq(r.data.user && r.data.user.onboarded, false, '신규 Google 회원 onboarded === false (아직 시작하기 전)');
    eq(r.data.user && r.data.user.provider, 'google', 'provider === google');
    eq(r.data.user && r.data.user.google_avatar_url, 'https://example.com/newuser1.png', 'google_avatar_url 저장(mock userinfo)');
    eq(r.data.user && r.data.user.photo, 'https://example.com/newuser1.png', '가입 직후 avatar_url/photo = 구글 사진');
    const g1id = r.data.user && r.data.user.id;

    await sleep(350);
    let od = await openDb(dbFile);
    let row = od.one('SELECT * FROM users WHERE id = ?', [g1id]);
    ok(!!row && row.onboarded_at === null, 'DB: 신규 Google 회원 onboarded_at IS NULL (교착 재현 조건)');
    od.db.close();

    // 온보딩 전에는 requireAuth API 거부 (409) · WS 4409 — 이 상태가 정상이다
    r = await gnew.req('POST', '/api/rooms', { title: '아직 가입 전', cat: '동네수다', areaKey: 'seoul-gangnam' });
    eq(r.status, 409, '온보딩 전 POST /api/rooms → 409');
    eq(r.data.error, 'profile_required', '온보딩 전 POST /api/rooms → profile_required');
    r = await gnew.req('POST', '/api/rooms/' + encodeURIComponent(roomId) + '/join', {});
    eq(r.status, 409, '온보딩 전 방 입장(/join) → 409');
    eq(r.data.error, 'profile_required', '온보딩 전 방 입장 → profile_required');
    let wsPre = await openWs(base, { cookie: gnew.cookie });
    ok(wsPre.st.closed && wsPre.st.closed.code === 4409, '온보딩 전 WS 연결 → 4409 종료', wsPre.st.closed);
    ok(!wsPre.st.hello, '온보딩 전 WS hello 없음');

    // ★ 핵심 수정 — 사진을 보내지 않고(구글 사진 유지) onboarded: true 로 가입 완료
    r = await gnew.req('PUT', '/api/profile', { nickname: '신규구글러', age: 30, gender: 'M', bio: '강남 사는 신규 회원', tags: ['산책'], areaKey: 'seoul-gangnam', onboarded: true });
    eq(r.status, 200, '★ 신규 Google 회원 PUT /api/profile { onboarded:true } → 200 (이전엔 409 교착)');
    eq(r.data.ok, true, 'PUT /api/profile 응답 ok === true');
    eq(r.data.user && r.data.user.onboarded, true, '응답 user.onboarded === true');
    ok(r.data.user && typeof r.data.user.onboarded_at === 'number' && r.data.user.onboarded_at > 0, '응답 user.onboarded_at 설정됨');
    eq(r.data.user && r.data.user.nickname, '신규구글러', '닉네임 저장');
    eq(r.data.user && r.data.user.age, 30, '나이 저장');
    eq(r.data.user && r.data.user.gender, 'M', '성별 저장');
    eq(r.data.user && r.data.user.bio, '강남 사는 신규 회원', '한 줄 소개 저장');
    eq(r.data.user && r.data.user.area_key, 'seoul-gangnam', '동네 저장(자동 GPS 로 찾은 강남)');
    eq(r.data.user && r.data.user.photo, 'https://example.com/newuser1.png', '★ photo 를 보내지 않아 구글 계정 사진(avatar_url) 보존');
    eq(r.data.user && r.data.user.google_avatar_url, 'https://example.com/newuser1.png', 'google_avatar_url 보존');

    await sleep(350);
    od = await openDb(dbFile);
    row = od.one('SELECT * FROM users WHERE id = ?', [g1id]);
    ok(!!row && typeof row.onboarded_at === 'number' && row.onboarded_at > 0, 'DB: onboarded_at 이 숫자로 채워짐(교착 해소)');
    eq(row && row.avatar_url, 'https://example.com/newuser1.png', 'DB: avatar_url 이 구글 사진 그대로 보존');
    od.db.close();

    // 가입 직후 바로 방 입장 · 메시지 · WS · 방 만들기
    r = await gnew.req('POST', '/api/rooms/' + encodeURIComponent(roomId) + '/join', {});
    eq(r.status, 200, '가입 직후 POST /api/rooms/:id/join → 200');
    ok(r.data.room && r.data.room.id === roomId, '방 입장 응답 room.id 일치');

    r = await gnew.req('POST', '/api/rooms/' + encodeURIComponent(roomId) + '/messages', { text: '가입 직후 첫 인사예요' });
    eq(r.status, 201, '가입 직후 방 메시지 전송 → 201');
    eq(r.data.message && r.data.message.text, '가입 직후 첫 인사예요', '메시지 내용 일치');

    const wsPost = await openWs(base, { cookie: gnew.cookie });
    ok(!!wsPost.st.hello, '가입 직후 WS 연결 → hello 수신');
    eq(wsPost.st.hello && wsPost.st.hello.user && wsPost.st.hello.user.id, g1id, 'WS hello user.id === 신규 Google 회원');
    eq(wsPost.st.hello && wsPost.st.hello.user && wsPost.st.hello.user.nickname, '신규구글러', 'WS hello nickname === 신규구글러');
    ok(!wsPost.st.closed, '가입 후 WS 연결 유지(4409 로 닫히지 않음)');
    try { wsPost.ws.close(); } catch (e) {}

    r = await gnew.req('POST', '/api/rooms', { title: '신규회원 첫 방', cat: '동네수다', areaKey: 'seoul-gangnam', radius: 3000 });
    eq(r.status, 201, '가입 직후 방 만들기(POST /api/rooms) → 201');

    // 가입 후에도 프로필 수정·사진 초기화·구글 사진 복원이 기존처럼 동작하는지 회귀 확인
    r = await gnew.req('PUT', '/api/profile', { photo: PHOTO_DATA });
    eq(r.status, 200, '가입 후 사진 변경 → 200');
    eq(r.data.user && r.data.user.photo, PHOTO_DATA, '사진 변경 → avatar_url = 새 data:image 사진');
    r = await gnew.req('PUT', '/api/profile', { photo: null });
    eq(r.status, 200, '가입 후 photo:null(초기화) → 200');
    eq(r.data.user && r.data.user.photo, null, 'photo:null → avatar_url NULL');
    r = await gnew.req('PUT', '/api/profile', { restoreGooglePhoto: true });
    eq(r.status, 200, '가입 후 restoreGooglePhoto → 200');
    eq(r.data.user && r.data.user.photo, 'https://example.com/newuser1.png', 'restoreGooglePhoto → 구글 사진 복원');

    // 두 번째 신규 Google 회원: 새 사진(data:image)을 넣어 가입 완료
    section('B5. 신규 Google 회원 #2 — 새 사진과 함께 가입 완료');
    const gnew2 = client(base);
    const g2 = await googleLoginNew(base, gnew2, 'newuser2');
    eq(g2.cb.status, 302, '두 번째 Google 계정 콜백 302');
    r = await gnew2.req('PUT', '/api/profile', { nickname: '사진새회원', photo: PHOTO_DATA, areaKey: 'seoul-gangnam', onboarded: true });
    eq(r.status, 200, '신규 Google 회원 #2 PUT /api/profile(새 사진) → 200');
    eq(r.data.user && r.data.user.onboarded, true, '회원 #2 onboarded === true');
    eq(r.data.user && r.data.user.photo, PHOTO_DATA, '회원 #2 avatar_url = 새 data:image 사진');
    eq(r.data.user && r.data.user.google_avatar_url, 'https://example.com/newuser2.png', '회원 #2 google_avatar_url 별도 보존');
    // 구글 사진(https URL)을 photo 로 보내면 기존처럼 400 invalid_photo — 클라이언트가 restoreGooglePhoto 를 쓰는 이유
    r = await gnew2.req('PUT', '/api/profile', { photo: 'https://example.com/newuser2.png' });
    eq(r.status, 400, 'https URL 을 photo 로 보내면 400 invalid_photo (클라이언트는 restoreGooglePhoto 사용)');
    eq(r.data.error, 'invalid_photo', 'invalid_photo 코드');

    /* ── B6. 정지된 미온보딩 회원 → 403 suspended ─────────────── */
    section('B6. 정지된 미온보딩 회원 — PUT /api/profile → 403 suspended');
    const gsusp = client(base);
    const g3 = await googleLoginNew(base, gsusp, 'newuser3');
    eq(g3.cb.status, 302, '정지 대상 Google 계정 콜백 302');
    r = await gsusp.req('GET', '/api/auth/me');
    const g3id = r.data.user && r.data.user.id;
    eq(r.data.user && r.data.user.onboarded, false, '정지 대상: 아직 onboarded === false');
    r = await admin.req('POST', '/api/admin/users/' + encodeURIComponent(g3id) + '/suspend', {});
    eq(r.status, 200, '관리자가 미온보딩 Google 회원 정지');
    r = await gsusp.req('PUT', '/api/profile', { nickname: '정지회원', onboarded: true });
    eq(r.status, 403, '★ 정지된 미온보딩 회원 PUT /api/profile → 403');
    eq(r.data.error, 'suspended', '정지 회원 → suspended');
    await sleep(350);
    od = await openDb(dbFile);
    row = od.one('SELECT * FROM users WHERE id = ?', [g3id]);
    ok(!!row && row.onboarded_at === null, 'DB: 정지 회원 onboarded_at 여전히 NULL (우회 온보딩 불가)');
    od.db.close();
    let wsSusp = await openWs(base, { cookie: gsusp.cookie });
    ok(wsSusp.st.closed && wsSusp.st.closed.code === 4403, '정지 회원 WS 연결 → 4403 suspended', wsSusp.st.closed);

    /* ── B7. 409/401 응답이 깨지지 않는지 최종 확인 ────────────── */
    section('B7. 최종 — 비로그인 401 · 정지 해제 후 정상 온보딩');
    r = await guest.req('PUT', '/api/profile', { onboarded: true });
    eq(r.status, 401, '비로그인 PUT /api/profile → 401 유지');
    eq(r.data.error, 'login_required', '비로그인 → login_required 유지');
    r = await admin.req('POST', '/api/admin/users/' + encodeURIComponent(g3id) + '/unsuspend', {});
    eq(r.status, 200, '관리자가 정지 해제');
    r = await gsusp.req('PUT', '/api/profile', { nickname: '해제회원', onboarded: true });
    eq(r.status, 200, '정지 해제 후 PUT /api/profile → 200 온보딩 완료');
    eq(r.data.user && r.data.user.onboarded, true, '정지 해제 회원 onboarded === true');

    await stopServer(srv);
    srv = null;
  } finally {
    if (srv) await stopServer(srv);
  }
}

async function main() {
  staticChecks();
  await liveChecks();
  console.log('\n────────────────────────────────────────');
  console.log('통과 ' + pass + ' · 실패 ' + fail);
  if (fail) {
    console.log('실패 목록:');
    failures.forEach((f) => console.log('  - ' + f));
    process.exitCode = 1;
  } else {
    console.log('모든 신규 가입 온보딩 · 자동 GPS 테스트 통과 ✅');
  }
}

main().catch((e) => { console.error(e); process.exitCode = 1; });
