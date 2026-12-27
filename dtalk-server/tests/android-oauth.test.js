/* ═══════════════════════════════════════════════════════════════════════
   동네톡 안드로이드 Google 로그인(외부 브라우저 → 1회용 교환 코드 → WebView 세션)
   자동 검증 — 외부 의존성 없음
   실행: node tests/android-oauth.test.js   (dtalk-server 폴더에서 또는 어디서든)

   실제 server.js 를 임시 DATA_DIR + 임시 PORT 로 띄우고, Google 토큰·userinfo
   엔드포인트만 tests/helpers/mock-google.js 프리로드로 가로채 검증한다.
     · 웹/PC Google 로그인(client 없음)은 예전과 똑같이 302 + dt_sid 쿠키로 동작
     · ?client=android 흐름은 콜백에서 브라우저에 세션 쿠키를 심지 않고
       90초·1회용 교환 코드를 dongnetalk://auth?code=... 랜딩 페이지로 내려 준다
     · /api/auth/app-exchange 는 그 코드를 원자적으로 1회 소비해 dt_sid 쿠키를 심고
       재사용·만료·잘못된 코드는 400 안내 페이지로 거절한다
     · /download/dongnetalk.apk 는 v1.0.2 APK(정확한 크기·sha256·파일명)를 내려 준다
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { spawn } = require('child_process');
const initSqlJs = require('sql.js');

const ROOT = path.resolve(__dirname, '..');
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
function cookieRaw(list, name) {
  for (const c of list) if (String(c).trim().indexOf(name + '=') === 0) return String(c);
  return null;
}
function cookieValue(list, name) {
  const raw = cookieRaw(list, name);
  if (!raw) return null;
  const m = new RegExp('^' + name + '=([^;]*)').exec(raw);
  return m ? decodeURIComponent(m[1]) : null;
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

function sha256hex(s) { return crypto.createHash('sha256').update(s).digest('hex'); }

/** 리다이렉트를 따라가지 않는 원시 GET */
async function rawGet(base, urlPath, headers) {
  const h = Object.assign({}, headers || {});
  const r = await fetch(base + urlPath, { method: 'GET', redirect: 'manual', headers: h });
  const text = await r.text().catch(() => '');
  const sc = setCookies(r);
  return { status: r.status, location: r.headers.get('location') || '', body: text, setCookie: sc, headers: r.headers };
}
function cookieHeader(pairs) {
  return Object.keys(pairs).map((k) => k + '=' + pairs[k]).join('; ');
}

async function api(base, method, urlPath, body, token) {
  const headers = {};
  if (token) headers.Authorization = 'Bearer ' + token;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(base + urlPath, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await r.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { _raw: text }; }
  return { status: r.status, data };
}

/** /api/auth/google 로 시작해 state·dt_oauth_state 쿠키를 얻는다 */
async function beginGoogle(base, query) {
  const r = await rawGet(base, '/api/auth/google' + (query || ''));
  let state = '';
  try { state = new URL(r.location).searchParams.get('state') || ''; } catch (e) {}
  return { res: r, state, stateCookie: cookieValue(r.setCookie, 'dt_oauth_state') };
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtalk-android-oauth-test-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const dbFile = path.join(dataDir, 'dongnetalk.sqlite');
  const port = await freePort();
  const env = { PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production' };
  let srv = await startServer(env);
  const base = srv.base;
  console.log('\n테스트 서버: ' + base + ' · DATA_DIR=' + dataDir);

  try {
    /* ── 준비: 관리자 + Google OAuth 설정 ─────────────────────────── */
    section('준비 — 관리자 계정 · Google OAuth 설정');
    const adminCode = fs.readFileSync(path.join(dataDir, 'admin-code.txt'), 'utf8').trim();
    ok(adminCode.length > 0, '임시 DATA_DIR 에 admin-code.txt 생성');
    let r = await api(base, 'POST', '/api/auth/local', { nickname: 'OAuth테스트관리', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '관리자 로컬 가입');
    const adminToken = r.data.token;
    r = await api(base, 'POST', '/api/admin/bootstrap', { code: adminCode }, adminToken);
    eq(r.status, 200, '관리자 코드로 관리자 활성화');
    const redirectUri = base + '/api/auth/google/callback';
    r = await api(base, 'PUT', '/api/admin/auth-config', {
      enabled: true, clientId: 'test-client-id.apps.googleusercontent.com', clientSecret: 'test-client-secret',
      redirectUri, adminEmails: ''
    }, adminToken);
    eq(r.status, 200, 'Google OAuth 설정 저장');
    eq(r.data.googleReady, true, 'googleReady === true');
    r = await api(base, 'GET', '/api/auth/providers');
    eq(r.data.google.enabled, true, 'providers.google.enabled === true');

    /* ── 1. 웹(PC) Google 로그인 — 예전과 똑같이 ──────────────────── */
    section('1. 웹(PC) Google 로그인 흐름 — 예전과 동일 (client 없음)');
    const web = await beginGoogle(base, '');
    eq(web.res.status, 302, '웹: /api/auth/google → 302');
    ok(web.res.location.indexOf('https://accounts.google.com/o/oauth2/v2/auth?') === 0, '웹: Google 인증 URL 로 리다이렉트');
    const gParams = new URL(web.res.location).searchParams;
    eq(gParams.get('client_id'), 'test-client-id.apps.googleusercontent.com', '웹: client_id');
    eq(gParams.get('redirect_uri'), redirectUri, '웹: redirect_uri');
    eq(gParams.get('response_type'), 'code', '웹: response_type=code');
    eq(gParams.get('scope'), 'openid email profile', '웹: scope');
    eq(gParams.get('code_challenge_method'), 'S256', '웹: PKCE S256');
    ok(/^[A-Za-z0-9_-]{43}$/.test(gParams.get('code_challenge') || ''), '웹: code_challenge(base64url 43자)');
    eq(gParams.get('prompt'), 'select_account', '웹: prompt=select_account');
    ok(/^[0-9a-f]{48}$/.test(web.state), '웹: state 48자 hex');
    eq(gParams.has('client'), false, '웹: Google 로 미는 파라미터에 client 없음(기존과 동일)');
    const webStateCookie = cookieRaw(web.res.setCookie, 'dt_oauth_state');
    ok(!!webStateCookie && web.res.setCookie.some((c) => c.indexOf('dt_oauth_state=' + web.state) === 0), '웹: dt_oauth_state 쿠키 = state');
    ok(/HttpOnly/.test(webStateCookie) && /SameSite=Lax/.test(webStateCookie) && /Path=\//.test(webStateCookie) && /Max-Age=600/.test(webStateCookie), '웹: dt_oauth_state 쿠키 속성(HttpOnly·SameSite=Lax·Max-Age=600)', webStateCookie);

    await sleep(350);
    let od = await openDb(dbFile);
    let stRow = od.one('SELECT * FROM oauth_states WHERE state = ?', [web.state]);
    ok(!!stRow, 'DB: 웹 oauth_states 행 생성');
    eq(stRow && stRow.client, 'web', 'DB: 웹 oauth_states.client === web');
    eq(stRow && stRow.next, '/', 'DB: 웹 oauth_states.next === /');
    od.db.close();

    // 콜백 (웹) — code=webuser1, state 쿠키 일치
    const webCb = await rawGet(base, '/api/auth/google/callback?code=webuser1&state=' + web.state, { Cookie: cookieHeader({ dt_oauth_state: web.state }) });
    eq(webCb.status, 302, '웹 콜백: 302');
    eq(webCb.location, '/', '웹 콜백: Location /');
    const webSidRaw = cookieRaw(webCb.setCookie, 'dt_sid');
    const webSid = cookieValue(webCb.setCookie, 'dt_sid');
    ok(!!webSid && /^[0-9a-f]{64}$/.test(webSid), '웹 콜백: dt_sid 세션 쿠키 발급(64자 hex)');
    ok(/HttpOnly/.test(webSidRaw) && /SameSite=Lax/.test(webSidRaw) && /Path=\//.test(webSidRaw) && /Max-Age=2592000/.test(webSidRaw), '웹 콜백: dt_sid 쿠키 속성(HttpOnly·SameSite=Lax·Max-Age=30일)', webSidRaw);
    ok(webCb.body.indexOf('dongnetalk://') === -1, '웹 콜백: 앱 딥링크 랜딩 페이지가 아님(본문 비어 있음)');
    ok(cookieValue(webCb.setCookie, 'dt_oauth_state') === '', '웹 콜백: dt_oauth_state 쿠키 삭제');

    r = await api(base, 'GET', '/api/auth/me', undefined, undefined);
    let me = await (await fetch(base + '/api/auth/me', { headers: { Cookie: 'dt_sid=' + webSid } })).json();
    eq(me.authenticated, true, '웹 콜백 쿠키로 /api/auth/me authenticated === true');
    eq(me.user && me.user.email, 'webuser1@example.com', '웹 로그인 사용자 이메일(mock userinfo)');
    eq(me.user && me.user.provider, 'google', '웹 로그인 사용자 provider === google');

    await sleep(350);
    od = await openDb(dbFile);
    ok(!od.one('SELECT * FROM oauth_states WHERE state = ?', [web.state]), 'DB: 웹 oauth_states 행 소비 후 삭제');
    eq(od.all('SELECT * FROM app_exchange_codes').length, 0, 'DB: 웹 흐름은 교환 코드를 만들지 않음');
    ok(!!od.one('SELECT * FROM sessions WHERE id = ?', [webSid]), 'DB: 웹 세션 행 존재');
    od.db.close();

    // 웹: 같은 Google 계정으로 다시 로그인하면 같은 사용자 재사용
    const web2 = await beginGoogle(base, '');
    const webCb2 = await rawGet(base, '/api/auth/google/callback?code=webuser1&state=' + web2.state, { Cookie: cookieHeader({ dt_oauth_state: web2.state }) });
    eq(webCb2.status, 302, '웹 재로그인: 302');
    await sleep(350);
    od = await openDb(dbFile);
    eq(od.all("SELECT * FROM users WHERE google_sub = 'sub-webuser1'").length, 1, 'DB: 같은 google_sub 사용자 1명 재사용');
    od.db.close();

    // 웹: next 보존 / 위험한 next 차단 / client=web 은 웹으로
    const webNext = await beginGoogle(base, '?next=' + encodeURIComponent('/admin'));
    await sleep(300);
    od = await openDb(dbFile);
    eq((od.one('SELECT * FROM oauth_states WHERE state = ?', [webNext.state]) || {}).next, '/admin', 'DB: 웹 next=/admin 보존');
    od.db.close();
    const webNextCb = await rawGet(base, '/api/auth/google/callback?code=webuser2&state=' + webNext.state, { Cookie: cookieHeader({ dt_oauth_state: webNext.state }) });
    eq(webNextCb.location, '/admin', '웹 콜백: next(/admin) 로 302');
    const webEvil = await beginGoogle(base, '?next=' + encodeURIComponent('//evil.example'));
    await sleep(300);
    od = await openDb(dbFile);
    eq((od.one('SELECT * FROM oauth_states WHERE state = ?', [webEvil.state]) || {}).next, '/', 'DB: 웹 next=//evil.example 차단 → /');
    od.db.close();
    const webClientWeb = await beginGoogle(base, '?client=web');
    await sleep(300);
    od = await openDb(dbFile);
    eq((od.one('SELECT * FROM oauth_states WHERE state = ?', [webClientWeb.state]) || {}).client, 'web', 'DB: ?client=web 은 웹 흐름');
    od.db.close();
    // 웹: 잘못된 state 쿠키는 기존처럼 ?auth_error= 로
    const webMismatch = await rawGet(base, '/api/auth/google/callback?code=webuser1&state=' + webClientWeb.state, { Cookie: 'dt_oauth_state=anotherstate' });
    eq(webMismatch.status, 302, '웹 state 불일치: 302');
    eq(webMismatch.location, '/?auth_error=state_mismatch', '웹 state 불일치: 기존 /?auth_error=state_mismatch');
    const webMissing = await rawGet(base, '/api/auth/google/callback');
    eq(webMissing.location, '/?auth_error=missing_code', '웹 code·state 누락: 기존 /?auth_error=missing_code');
    const webUnknown = await rawGet(base, '/api/auth/google/callback?code=x&state=deadbeef');
    eq(webUnknown.location, '/?auth_error=state_missing', '웹 없는 state: 기존 /?auth_error=state_missing');

    /* ── 2. 안드로이드 흐름: client=android → 교환 코드 랜딩 ─────────── */
    section('2. 안드로이드 흐름 — /api/auth/google?client=android → 1회용 교환 코드');
    const and = await beginGoogle(base, '?client=android');
    eq(and.res.status, 302, '앱: /api/auth/google?client=android → 302');
    ok(and.res.location.indexOf('https://accounts.google.com/o/oauth2/v2/auth?') === 0, '앱: Google 인증 URL 로 리다이렉트');
    ok(and.res.location.indexOf('client=android') === -1, '앱: Google 로 보내는 URL 에 client 파라미터를 붙이지 않음');
    ok(!!and.state && and.stateCookie === and.state, '앱: dt_oauth_state 쿠키 설정');
    await sleep(350);
    od = await openDb(dbFile);
    stRow = od.one('SELECT * FROM oauth_states WHERE state = ?', [and.state]);
    eq(stRow && stRow.client, 'android', 'DB: oauth_states.client === android');
    eq(stRow && stRow.next, '/', 'DB: 앱 흐름 next === /');
    od.db.close();

    const andCb = await rawGet(base, '/api/auth/google/callback?code=androiduser1&state=' + and.state, { Cookie: cookieHeader({ dt_oauth_state: and.state }) });
    eq(andCb.status, 200, '앱 콜백: 302 가 아니라 200 랜딩 페이지');
    ok((andCb.headers.get('content-type') || '').indexOf('text/html') === 0, '앱 콜백: Content-Type text/html');
    ok(/no-store/.test(andCb.headers.get('cache-control') || ''), '앱 콜백: Cache-Control no-store');
    ok(andCb.body.indexOf('dongnetalk://auth?code=') !== -1, '랜딩: dongnetalk://auth?code=... 포함');
    ok(andCb.body.indexOf('동네톡 앱으로 돌아가기') !== -1, '랜딩: "동네톡 앱으로 돌아가기" 버튼 문구 포함');
    ok(/href="dongnetalk:\/\/auth\?code=[A-Za-z0-9_-]+"/.test(andCb.body), '랜딩: 버튼 href 에 딥링크');
    ok(andCb.body.indexOf('window.location.href') !== -1, '랜딩: 자동 이동 스크립트(location.href) 포함');
    const codeMatch = /dongnetalk:\/\/auth\?code=([A-Za-z0-9_-]+)/.exec(andCb.body);
    const exCode = codeMatch ? codeMatch[1] : '';
    ok(/^[A-Za-z0-9_-]{43}$/.test(exCode), '랜딩: 교환 코드(base64url 43자 = 256비트 랜덤)', exCode.length);
    eq(cookieValue(andCb.setCookie, 'dt_sid'), null, '앱 콜백: 외부 브라우저에 dt_sid 세션 쿠키를 심지 않음');
    ok(cookieValue(andCb.setCookie, 'dt_oauth_state') === '', '앱 콜백: dt_oauth_state 쿠키 삭제');

    await sleep(350);
    od = await openDb(dbFile);
    ok(!od.one('SELECT * FROM oauth_states WHERE state = ?', [and.state]), 'DB: 앱 oauth_states 행 소비 후 삭제');
    const exRows = od.all('SELECT * FROM app_exchange_codes');
    eq(exRows.length, 1, 'DB: app_exchange_codes 행 1개 생성');
    const exRow = exRows[0] || {};
    eq(exRow.code_hash, sha256hex(exCode), 'DB: 교환 코드는 sha256 해시로만 저장(평문 없음)');
    eq(Number(exRow.expires_at) - Number(exRow.created_at), 90000, 'DB: 교환 코드 TTL 90초');
    eq(exRow.used_at, null, 'DB: 교환 코드 used_at NULL(미사용)');
    eq(exRow.next, '/', 'DB: 교환 코드 next === /');
    ok(/^[0-9a-f]{64}$/.test(String(exRow.session_id || '')), 'DB: 교환 코드에 session_id 저장');
    const andSession = exRow.session_id;
    ok(!!od.one('SELECT * FROM sessions WHERE id = ?', [andSession]), 'DB: 안드로이드 로그인 세션 행 생성');
    const andUser = od.one("SELECT * FROM users WHERE google_sub = 'sub-androiduser1'");
    ok(!!andUser, 'DB: 앱 로그인으로 구글 사용자 생성(sub-androiduser1)');
    eq((od.one('SELECT user_id FROM sessions WHERE id = ?', [andSession]) || {}).user_id, andUser && andUser.id, 'DB: 세션.user_id === 안드로이드 로그인 사용자');
    od.db.close();

    /* ── 3. /api/auth/app-exchange ─────────────────────────────────── */
    section('3. GET /api/auth/app-exchange — 1회용 교환 · 세션 쿠키 · 재사용 거절');
    const ex1 = await rawGet(base, '/api/auth/app-exchange?code=' + encodeURIComponent(exCode), { 'X-Forwarded-Proto': 'https' });
    eq(ex1.status, 302, '교환 1회차: 302');
    eq(ex1.location, '/', '교환 1회차: Location /');
    const exSidRaw = cookieRaw(ex1.setCookie, 'dt_sid');
    const exSid = cookieValue(ex1.setCookie, 'dt_sid');
    eq(exSid, andSession, '교환 1회차: dt_sid === 발급 때 만든 세션 id');
    ok(!!exSidRaw && /HttpOnly/.test(exSidRaw), '교환 1회차: 쿠키 HttpOnly');
    ok(/SameSite=Lax/.test(exSidRaw), '교환 1회차: 쿠키 SameSite=Lax');
    ok(/Secure/.test(exSidRaw), '교환 1회차: https(X-Forwarded-Proto) 요청이면 쿠키 Secure');
    ok(/Path=\//.test(exSidRaw) && /Max-Age=2592000/.test(exSidRaw), '교환 1회차: 쿠키 Path=/ · Max-Age 30일', exSidRaw);
    ok(exSidRaw.replace(/^dt_sid=[^;]+/, 'dt_sid=*)').replace('; Secure', '') === webSidRaw.replace(/^dt_sid=[^;]+/, 'dt_sid=*)'), '교환 세션 쿠키 속성이 웹 로그인 쿠키와 동일(HttpOnly; SameSite=Lax; Max-Age; Path=/)', exSidRaw + ' vs ' + webSidRaw);
    ok(cookieValue(ex1.setCookie, 'dt_oauth_state') === '', '교환 1회차: dt_oauth_state 쿠키 삭제');

    // WebView 가 받은 세션 쿠키로 로그인 상태 확인
    let exMe = await (await fetch(base + '/api/auth/me', { headers: { Cookie: 'dt_sid=' + exSid } })).json();
    eq(exMe.authenticated, true, '교환 세션 쿠키로 /api/auth/me authenticated === true');
    eq(exMe.user && exMe.user.email, 'androiduser1@example.com', '교환 세션 사용자 이메일 === androiduser1@example.com');
    eq(exMe.user && exMe.user.provider, 'google', '교환 세션 사용자 provider === google');
    let exBoot = await (await fetch(base + '/api/bootstrap', { headers: { Cookie: 'dt_sid=' + exSid } })).json();
    ok(exBoot && exBoot.user && exBoot.user.id === (exMe.user && exMe.user.id), '교환 세션으로 /api/bootstrap 도 로그인 사용자 반환');

    await sleep(350);
    od = await openDb(dbFile);
    const usedRow = od.one('SELECT * FROM app_exchange_codes WHERE code_hash = ?', [sha256hex(exCode)]);
    ok(!!usedRow && usedRow.used_at !== null && Number(usedRow.used_at) > 0, 'DB: 교환 후 used_at 기록(소비 완료)');
    od.db.close();

    // 재사용 → 400
    const exReuse = await rawGet(base, '/api/auth/app-exchange?code=' + encodeURIComponent(exCode), { 'X-Forwarded-Proto': 'https' });
    eq(exReuse.status, 400, '교환 재사용: 400');
    eq(cookieValue(exReuse.setCookie, 'dt_sid'), null, '교환 재사용: 세션 쿠키 없음');
    ok(exReuse.body.indexOf('만료') !== -1, '교환 재사용: 400 안내 HTML(만료 문구)');
    ok((exReuse.headers.get('content-type') || '').indexOf('text/html') === 0, '교환 재사용: Content-Type text/html');
    ok(/no-store/.test(exReuse.headers.get('cache-control') || ''), '교환 재사용: Cache-Control no-store');

    // 잘못된 코드들 → 400
    const badCodes = [
      ['없음', ''],
      ['invalid', 'code=invalid'],
      ['형식이지만 없는 코드(43자)', 'code=' + 'A'.repeat(43)],
      ['허용 밖 문자', 'code=' + encodeURIComponent('abc$def!@#$%^&*()_+=-0123456789abcdefghijklmnop')],
      ['너무 짧음', 'code=abc'],
      ['script', 'code=' + encodeURIComponent('<script>alert(1)</script>')]
    ];
    for (const [label, qs] of badCodes) {
      const br = await rawGet(base, '/api/auth/app-exchange' + (qs ? '?' + qs : ''));
      eq(br.status, 400, '잘못된 코드(' + label + '): 400');
      eq(cookieValue(br.setCookie, 'dt_sid'), null, '잘못된 코드(' + label + '): 세션 쿠키 없음');
      ok(br.body.indexOf('<script>') === -1, '잘못된 코드(' + label + '): 입력이 HTML 로 반영되지 않음');
    }

    // 두 번째 앱 로그인: next 보존 + 로컬 http(exchange) 쿠키에 Secure 없음
    const and2 = await beginGoogle(base, '?client=android&next=' + encodeURIComponent('/?room=r123'));
    const and2Cb = await rawGet(base, '/api/auth/google/callback?code=androiduser2&state=' + and2.state, { Cookie: cookieHeader({ dt_oauth_state: and2.state }) });
    const exCode2 = (/dongnetalk:\/\/auth\?code=([A-Za-z0-9_-]+)/.exec(and2Cb.body) || [])[1] || '';
    ok(/^[A-Za-z0-9_-]{43}$/.test(exCode2), '앱 2번째 로그인: 교환 코드 발급');
    ok(exCode2 !== exCode, '교환 코드는 매번 새 랜덤 값');
    const ex2 = await rawGet(base, '/api/auth/app-exchange?code=' + encodeURIComponent(exCode2));
    eq(ex2.status, 302, '교환 2회차(로컬 http): 302');
    eq(ex2.location, '/?room=r123', '교환 2회차: next(/?room=r123) 로 리다이렉트');
    const ex2Raw = cookieRaw(ex2.setCookie, 'dt_sid');
    ok(/HttpOnly/.test(ex2Raw) && /SameSite=Lax/.test(ex2Raw) && !/Secure/.test(ex2Raw), '교환 2회차(http 로컬): HttpOnly·SameSite=Lax, Secure 는 https 에서만', ex2Raw);
    eq(cookieValue(ex2.setCookie, 'dt_sid') !== null, true, '교환 2회차: dt_sid 쿠키 발급');

    // 동시(병렬) 교환 요청 — 원자적 1회 소비라 하나만 200계열(302)
    const and3 = await beginGoogle(base, '?client=android');
    const and3Cb = await rawGet(base, '/api/auth/google/callback?code=androiduser3&state=' + and3.state, { Cookie: cookieHeader({ dt_oauth_state: and3.state }) });
    const exCode3 = (/dongnetalk:\/\/auth\?code=([A-Za-z0-9_-]+)/.exec(and3Cb.body) || [])[1] || '';
    const parallel = await Promise.all([
      rawGet(base, '/api/auth/app-exchange?code=' + encodeURIComponent(exCode3)),
      rawGet(base, '/api/auth/app-exchange?code=' + encodeURIComponent(exCode3)),
      rawGet(base, '/api/auth/app-exchange?code=' + encodeURIComponent(exCode3))
    ]);
    const okCount = parallel.filter((x) => x.status === 302).length;
    const badCount = parallel.filter((x) => x.status === 400).length;
    eq(okCount, 1, '동시 교환 3건 중 성공은 정확히 1건');
    eq(badCount, 2, '동시 교환 3건 중 나머지 2건은 400');

    /* ── 4. 앱 흐름의 오류 → 앱 딥링크 error 랜딩 ──────────────────── */
    section('4. 앱 흐름 오류 — 브라우저가 아니라 앱으로 돌아가는 오류 랜딩');
    const eState = await beginGoogle(base, '?client=android');
    const errMismatch = await rawGet(base, '/api/auth/google/callback?code=androiduser9&state=' + eState.state, { Cookie: 'dt_oauth_state=wrongstate' });
    eq(errMismatch.status, 200, '앱 state 불일치: 200 오류 랜딩');
    ok(errMismatch.body.indexOf('dongnetalk://auth?error=state_mismatch') !== -1, '앱 state 불일치: dongnetalk://auth?error=state_mismatch 링크');
    ok(errMismatch.body.indexOf('동네톡 앱으로 돌아가기') !== -1, '앱 state 불일치: 돌아가기 버튼 포함');
    eq(cookieValue(errMismatch.setCookie, 'dt_sid'), null, '앱 state 불일치: 세션 쿠키 없음');

    const eState2 = await beginGoogle(base, '?client=android');
    const errToken = await rawGet(base, '/api/auth/google/callback?code=failuser&state=' + eState2.state, { Cookie: cookieHeader({ dt_oauth_state: eState2.state }) });
    eq(errToken.status, 200, '앱 토큰 교환 실패: 200 오류 랜딩');
    ok(errToken.body.indexOf('dongnetalk://auth?error=token_exchange') !== -1, '앱 토큰 교환 실패: dongnetalk://auth?error=token_exchange 링크');
    eq(cookieValue(errToken.setCookie, 'dt_sid'), null, '앱 토큰 교환 실패: 세션 쿠키 없음');

    /* ── 5. 만료된 교환 코드 ───────────────────────────────────────── */
    section('5. 만료된 교환 코드 — 90초 지나면 400 (재기동 후 DB 시각 조작으로 확인)');
    const and4 = await beginGoogle(base, '?client=android');
    const and4Cb = await rawGet(base, '/api/auth/google/callback?code=androiduser4&state=' + and4.state, { Cookie: cookieHeader({ dt_oauth_state: and4.state }) });
    const exCode4 = (/dongnetalk:\/\/auth\?code=([A-Za-z0-9_-]+)/.exec(and4Cb.body) || [])[1] || '';
    ok(/^[A-Za-z0-9_-]{43}$/.test(exCode4), '만료 테스트용 교환 코드 발급');
    await sleep(350);
    await stopServer(srv);
    od = await openDb(dbFile);
    od.run('UPDATE app_exchange_codes SET expires_at = ? WHERE code_hash = ? AND used_at IS NULL', [Date.now() - 5000, sha256hex(exCode4)]);
    od.save(); od.db.close();
    srv = await startServer(env);
    const exExpired = await rawGet(srv.base, '/api/auth/app-exchange?code=' + encodeURIComponent(exCode4));
    eq(exExpired.status, 400, '만료된 교환 코드: 400');
    eq(cookieValue(exExpired.setCookie, 'dt_sid'), null, '만료된 교환 코드: 세션 쿠키 없음');
    ok(exExpired.body.indexOf('만료') !== -1, '만료된 교환 코드: 400 안내 HTML');
    await sleep(350);
    od = await openDb(dbFile);
    const expRow = od.one('SELECT * FROM app_exchange_codes WHERE code_hash = ?', [sha256hex(exCode4)]);
    eq(expRow && expRow.used_at, null, '만료된 코드는 소비되지 않음(used_at NULL 유지)');
    od.db.close();
    // 재기동 후에도 정상 로그인이 되는지
    const and5 = await beginGoogle(srv.base, '?client=android');
    const and5Cb = await rawGet(srv.base, '/api/auth/google/callback?code=androiduser5&state=' + and5.state, { Cookie: cookieHeader({ dt_oauth_state: and5.state }) });
    const exCode5 = (/dongnetalk:\/\/auth\?code=([A-Za-z0-9_-]+)/.exec(and5Cb.body) || [])[1] || '';
    const ex5 = await rawGet(srv.base, '/api/auth/app-exchange?code=' + encodeURIComponent(exCode5));
    eq(ex5.status, 302, '재기동 후 새 교환 코드: 302');
    eq(cookieValue(ex5.setCookie, 'dt_sid') !== null, true, '재기동 후 새 교환 코드: 세션 쿠키 발급');

    /* ── 6. APK 다운로드 라우트 v1.0.2 ────────────────────────────── */
    section('6. /download/dongnetalk.apk — v1.0.2 APK');
    const apkFile = path.join(ROOT, 'public', 'downloads', 'dongnetalk.apk');
    const apkBuf = fs.readFileSync(apkFile);
    const apkSha = crypto.createHash('sha256').update(apkBuf).digest('hex');
    const dl = await fetch(srv.base + '/download/dongnetalk.apk', { redirect: 'manual' });
    const dlBuf = Buffer.from(await dl.arrayBuffer());
    eq(dl.status, 200, 'APK 다운로드: 200');
    eq(dl.headers.get('content-type'), 'application/vnd.android.package-archive', 'APK 다운로드: Content-Type');
    eq((dl.headers.get('content-disposition') || ''), 'attachment; filename="dongnetalk-v1.0.2.apk"', 'APK 다운로드: 파일명 dongnetalk-v1.0.2.apk');
    eq(Number(dl.headers.get('content-length')), apkBuf.length, 'APK 다운로드: Content-Length === 파일 크기');
    eq(dlBuf.length, apkBuf.length, 'APK 다운로드: 받은 바이트 수 === 파일 크기');
    eq(crypto.createHash('sha256').update(dlBuf).digest('hex'), apkSha, 'APK 다운로드: sha256 일치');
    ok(/no-store/.test(dl.headers.get('cache-control') || ''), 'APK 다운로드: Cache-Control no-store');
    const dlHead = await fetch(srv.base + '/download/dongnetalk.apk', { method: 'HEAD', redirect: 'manual' });
    eq(dlHead.status, 200, 'APK HEAD: 200');
    eq(Number(dlHead.headers.get('content-length')), apkBuf.length, 'APK HEAD: Content-Length === 파일 크기');
    const dlOld = await rawGet(srv.base, '/downloads/dongnetalk.apk');
    eq(dlOld.status, 302, '예전 경로 /downloads/dongnetalk.apk → 302');
    eq(dlOld.location, '/download/dongnetalk.apk', '예전 경로 → /download/dongnetalk.apk');

    console.log('\n────────────────────────────────────────────');
    console.log('결과: ' + pass + ' 통과 / ' + fail + ' 실패');
    if (fail) { console.log('실패 목록:\n - ' + failures.join('\n - ')); }
  } finally {
    await stopServer(srv);
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }
  process.exit(fail ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(2); });
