/* ═══════════════════════════════════════════════════════════════════════
   🌐 브라우저 모니터(/api/admin/browser/*) 자동 검증 (외부 의존성 없음)
   실행: node tests/browser-monitor.test.js   (저장소 루트 dtalk-server 에서, 또는 어디서든)
   · 정적 검사 — admin.html/admin.js/admin.css · server.js · lib/browserMonitor.js
   · 단위 검사 — 탭 ID 검증 · 토큰 미설정 503 · 연결 실패 502 · 비밀값 제거 · 활동 로그 30건 상한
   · 통합 검사 — 임시 DATA_DIR + 임시 PORT + 목업 browser-agent 로 실제 server.js 를 띄워 HTTP 검증
     - 무인증 401 · 일반 회원 403 · 관리자 200 (status · check-logins · screenshot · tabs/close · activity)
     - 목업 upstream 정상 프록시(Authorization 헤더 포함) · upstream 장애·토큰 미설정 안전 처리
     - 활동 로그 30건 상한 · 활동 응답에 토큰 미노출 · /admin.html 자산 버전 서빙
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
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

const TEST_TOKEN = 'b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2';
const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const TAB_IDS = [
  'A1B2C3D4E5F60718293A4B5C6D7E8F90',
  'B2C3D4E5F60718293A4B5C6D7E8F90A1',
  'C3D4E5F60718293A4B5C6D7E8F90A1B2'
];

/* ── 목업 browser-agent (3006 대역) ─────────────────────────────── */
function startMockAgent(token) {
  const state = {
    tabs: [
      { id: TAB_IDS[0], title: 'YouTube Studio - 아무거나TV', url: 'https://studio.youtube.com/channel/UC123/videos' },
      { id: TAB_IDS[1], title: '쿠팡 파트너스', url: 'https://partners.coupang.com/' },
      { id: TAB_IDS[2], title: '네이버 블로그', url: 'https://blog.naver.com/jshi5' }
    ],
    requests: [],
    checkLoginsCalls: 0,
    checkLoginsFail: false
  };
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const u = new URL(req.url, 'http://127.0.0.1');
      state.requests.push({ method: req.method, path: u.pathname, auth: req.headers.authorization || '' });
      const send = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (u.pathname === '/health') {
        return send(200, { ok: true, service: 'browser-agent', port: 3006, version: '1.0.0', chromeFound: true, cdpConnected: true });
      }
      if ((req.headers.authorization || '') !== 'Bearer ' + token) {
        return send(401, { ok: false, error: 'unauthorized', message: 'Authorization: Bearer <BROWSER_TOKEN> 헤더가 필요합니다' });
      }
      if (req.method === 'GET' && u.pathname === '/api/status') {
        return send(200, {
          ok: true, service: 'browser-agent', version: '1.0.0', uptimeSec: 321, node: process.version, platform: 'win32', pid: 1234,
          chrome: { found: true, path: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', kind: 'chrome', source: 'default' },
          cdp: { port: 9222, connected: true, browser: 'Chrome/143.0.0.0', protocolVersion: '1.3', tabs: state.tabs.slice(), tabCount: state.tabs.length, error: null },
          profileDir: { path: 'C:\\my_servers\\browser-agent\\profile', exists: true, sizeBytes: 1000, sizeMB: 0.1, fileCount: 3, truncated: false },
          uploads: [], lastTabId: state.tabs.length ? state.tabs[0].id : null
        });
      }
      if (req.method === 'POST' && u.pathname === '/api/check-logins') {
        state.checkLoginsCalls += 1;
        if (state.checkLoginsFail) return send(503, { ok: false, error: 'cdp_not_connected', message: 'Chrome 디버그 포트(9222)에 연결되어 있지 않습니다.' });
        return send(200, {
          ok: true, checkedAt: '2026-12-31T12:00:00.000Z',
          summary: { signed_in: 4, signed_out: 1, unknown: 0, error: 0 },
          results: [
            { service: 'youtube', status: 'signed_in', evidence: 'studio_ui', url: 'https://studio.youtube.com/', title: 'YouTube Studio', reusedTab: true, tabId: TAB_IDS[0], elapsedMs: 1200 },
            { service: 'instagram', status: 'signed_in', evidence: 'app_nav', url: 'https://www.instagram.com/', title: 'Instagram', reusedTab: false, tabId: null, elapsedMs: 2400 },
            { service: 'coupang', status: 'signed_in', evidence: 'partners_ui', url: 'https://partners.coupang.com/', title: '쿠팡 파트너스', reusedTab: true, tabId: TAB_IDS[1], elapsedMs: 900 },
            { service: 'toss', status: 'signed_in', evidence: 'console_ui', url: 'https://apps-in-toss.toss.im/', title: '앱인토스 콘솔', reusedTab: false, tabId: null, elapsedMs: 2100 },
            { service: 'naver', status: 'signed_out', evidence: 'login_form', url: 'https://nid.naver.com/nidlogin.login', title: 'NAVER 로그인', reusedTab: false, tabId: null, elapsedMs: 1800 }
          ]
        });
      }
      if (req.method === 'POST' && u.pathname === '/api/screenshot') {
        const b = JSON.parse(body || '{}');
        const t = state.tabs.filter((x) => x.id === b.tabId)[0];
        if (!t) return send(404, { ok: false, error: 'tab_not_found', message: '탭을 찾을 수 없습니다: ' + String(b.tabId) });
        return send(200, { ok: true, tabId: t.id, url: t.url, title: t.title, mimeType: 'image/png', fullPage: false, sizeBytes: 68, dataBase64: TINY_PNG_B64 });
      }
      if (req.method === 'POST' && u.pathname === '/api/tabs/close') {
        const b = JSON.parse(body || '{}');
        const i = state.tabs.findIndex((x) => x.id === b.tabId);
        if (i < 0) return send(404, { ok: false, error: 'tab_not_found', message: '탭을 찾을 수 없습니다' });
        state.tabs.splice(i, 1);
        return send(200, { ok: true, closed: true, tabId: b.tabId });
      }
      return send(404, { ok: false, error: 'not_found' });
    });
  });
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, base: 'http://127.0.0.1:' + server.address().port }));
    server.on('error', reject);
  });
}

/* ── dtalk-server 기동·요청 도우미 (mes.test.js 와 같은 방식) ─────── */
async function startServer(env) {
  const baseEnv = Object.assign({}, process.env);
  delete baseEnv.BROWSER_AGENT_TOKEN;
  delete baseEnv.BROWSER_AGENT_URL;
  delete baseEnv.HOMESERVER_BROWSER_TOKEN;
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT, env: Object.assign(baseEnv, env), stdio: ['ignore', 'pipe', 'pipe']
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
  const c = { token: '' };
  c.req = async function (method, url, body) {
    const headers = {};
    if (c.token) headers.Authorization = 'Bearer ' + c.token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const r = await fetch(base + url, {
      method, headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(25000)
    });
    const text = await r.text();
    let data = {}; let raw = text;
    try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { _raw: text }; }
    return { status: r.status, data, raw };
  };
  return c;
}

async function main() {
  /* ── 1) 정적 검사 ─────────────────────────────────────────────── */
  section('정적 검사 — 프론트엔드 · 서버 · 도우미');
  const adminHtml = fs.readFileSync(path.join(PUBLIC, 'admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(PUBLIC, 'admin.js'), 'utf8');
  const adminCss = fs.readFileSync(path.join(PUBLIC, 'admin.css'), 'utf8');
  const serverJs = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const libJs = fs.readFileSync(path.join(ROOT, 'lib', 'browserMonitor.js'), 'utf8');

  ok(adminHtml.includes('data-tab="browser"'), 'admin.html 사이드바 data-tab="browser"');
  ok(adminHtml.includes('🌐 브라우저 모니터'), 'admin.html 탭 라벨 🌐 브라우저 모니터');
  ok(adminHtml.includes('id="panel-browser"') && adminHtml.includes('data-panel="browser"'), 'admin.html 패널 #panel-browser');
  ok(adminHtml.includes('id="bm-refresh"') && adminHtml.includes('상태 새로고침'), 'admin.html 상태 새로고침 버튼');
  ok(adminHtml.includes('id="bm-check-logins"') && adminHtml.includes('로그인 재확인'), 'admin.html 로그인 재확인 버튼');
  ok(adminHtml.includes('id="bm-tabs"') && adminHtml.includes('id="bm-capture"') && adminHtml.includes('캡처 새로고침'), 'admin.html 탭 목록 · 캡처 새로고침');
  ok(adminHtml.includes('id="bm-auto"') && adminHtml.includes('자동 갱신(5초)'), 'admin.html 자동 갱신(5초) 토글');
  ok(adminHtml.includes('id="bm-shot-img"') && adminHtml.includes('id="bm-activity"'), 'admin.html 미리보기 이미지 · 활동 로그');
  ok(adminHtml.includes('admin.js?v=20261231-3') && adminHtml.includes('admin.css?v=20261231-3'), 'admin.html 자산 버전 ?v=20261231-3');
  ok(adminJs.includes("'/api/admin/browser/status'") && adminJs.includes("'/api/admin/browser/check-logins'"), 'admin.js status · check-logins 호출');
  ok(adminJs.includes("'/api/admin/browser/screenshot'") && adminJs.includes("'/api/admin/browser/tabs/close'") && adminJs.includes("'/api/admin/browser/activity'"), 'admin.js screenshot · tabs/close · activity 호출');
  ok(adminJs.includes('function renderBrowser') && adminJs.includes('function bmCheckLogins') && adminJs.includes('function bmCapture') && adminJs.includes('function bmCloseTab'), 'admin.js 브라우저 모니터 렌더·확인·캡처·닫기 구현');
  ok(adminJs.includes('askConfirm') && adminJs.includes('data-bm-act="close"'), 'admin.js 탭 닫기 확인창');
  ok(adminJs.includes('setInterval(function') && adminJs.includes('5000'), 'admin.js 5초 자동 갱신 타이머');
  ok(adminJs.includes('유튜브') && adminJs.includes('인스타') && adminJs.includes('쿠팡') && adminJs.includes('토스') && adminJs.includes('네이버'), 'admin.js 로그인 5곳 라벨');
  ok(adminJs.includes('esc(') && adminJs.includes('홈서버 browser-agent가 꺼져 있어요'), 'admin.js 동적 문자열 esc() · 꺼짐 안내');
  ok(!adminJs.includes('BROWSER_AGENT_TOKEN') && !adminHtml.includes('BROWSER_AGENT_TOKEN'), '프론트엔드에 BROWSER_AGENT_TOKEN 없음');
  ok(adminCss.includes('.ad-bm-logins{') && adminCss.includes('.ad-bm-tabs{') && adminCss.includes('.ad-bm-shot{') && adminCss.includes('.ad-bm-activity{'), 'admin.css 브라우저 모니터 스타일');
  ok(adminCss.includes('@media (max-width:640px)') && adminCss.includes('.ad-bm-grid{grid-template-columns:minmax(0,1fr)}'), 'admin.css 모바일 640px 대응');
  ok(serverJs.includes("require('./lib/browserMonitor.js')") && serverJs.includes('BROWSER_MONITOR_LIB.createBrowserMonitor'), 'server.js browserMonitor 로드');
  ok(serverJs.includes("'/api/admin/browser/status'") && serverJs.includes("'/api/admin/browser/check-logins'") && serverJs.includes("'/api/admin/browser/screenshot'") && serverJs.includes("'/api/admin/browser/tabs/close'") && serverJs.includes("'/api/admin/browser/activity'"), 'server.js 브라우저 모니터 API 5개');
  const adminBlockIdx = serverJs.indexOf("if (p.indexOf('/api/admin/') === 0)");
  const bmRouteIdx = serverJs.indexOf("'/api/admin/browser/status'");
  ok(adminBlockIdx > 0 && bmRouteIdx > adminBlockIdx, '브라우저 모니터 API 는 requireAdmin 구역 안에 위치');
  ok(serverJs.includes('BROWSER_AGENT_TOKEN') && serverJs.includes('127.0.0.1:3006'), 'server.js BROWSER_AGENT_TOKEN · 127.0.0.1:3006');
  ok(!libJs.includes('console.log') && !libJs.includes('console.error'), 'lib/browserMonitor.js 콘솔 출력 없음(토큰 로그 금지)');
  ok(libJs.includes('BROWSER_ACTIVITY_LIMIT = 30') && libJs.includes("'http://127.0.0.1:3006'"), '활동 로그 30건 상한 · 기본 주소 127.0.0.1:3006');
  ok(!/res\.end\([^)]*token/i.test(libJs) && !/body[^\n]*token\s*:/i.test(libJs.replace(/tokenValue/g, '')), 'lib 응답 본문에 토큰 필드 없음');

  /* ── 2) 단위 검사 (목업 fetch) ───────────────────────────────── */
  section('단위 검사 — lib/browserMonitor.js');
  const BM = require(path.join(ROOT, 'lib', 'browserMonitor.js'));
  eq(BM.BROWSER_SERVICES.length, 5, '로그인 확인 서비스 5곳');
  eq(BM.BROWSER_SERVICES.map((s) => s.id).join(','), 'youtube,instagram,coupang,toss,naver', '서비스 id 순서');
  ok(BM.isValidTabId('A1B2C3D4E5F60718293A4B5C6D7E8F90'), '정상 Chrome 탭 ID 허용(32자)');
  ok(BM.isValidTabId('tab_12345678-abcd'), '정상 영문·숫자·_·- 8자 이상 허용');
  ['', 'short', 'a'.repeat(65), '../etc/passwd', 'tab id with space', 'tab;drop', 'abc$defgh', null, undefined, 12345, '한글탭아이디1234'].forEach((bad) => {
    ok(!BM.isValidTabId(bad), '잘못된 tabId 거부: ' + JSON.stringify(bad));
  });
  eq(BM.agentConfig({}).url, 'http://127.0.0.1:3006', '기본 browser-agent 주소');
  eq(BM.agentConfig({}).configured, false, '토큰 없으면 configured=false');
  eq(BM.agentConfig({ BROWSER_AGENT_TOKEN: 'x'.repeat(64) }).configured, true, '토큰 있으면 configured=true');
  eq(BM.agentConfig({ BROWSER_AGENT_URL: 'http://127.0.0.1:9999/' }).url, 'http://127.0.0.1:9999', 'BROWSER_AGENT_URL 슬래시 정리');
  eq(BM.agentConfig({ BROWSER_AGENT_URL: 'file:///etc/passwd' }).url, 'http://127.0.0.1:3006', 'http/https 아닌 URL 은 기본값');
  ok(!BM.scrubString('Bearer abcdef.ghijkl', 100, TEST_TOKEN).includes('abcdef'), 'Bearer 토큰 문자열 제거');
  ok(!BM.scrubString('token=' + TEST_TOKEN, 200, TEST_TOKEN).includes(TEST_TOKEN), 'token= 값 제거');
  ok(!BM.scrubString('앞 ' + TEST_TOKEN + ' 뒤', 200, TEST_TOKEN).includes(TEST_TOKEN), '원문 토큰 부분 문자열 제거');
  eq(BM.sanitizeUrl('javascript:alert(1)'), '', 'javascript: URL 차단');
  eq(BM.sanitizeUrl('https://user:pass@example.com/a?token=secretvalue'), 'https://example.com/a?token=[REDACTED]', 'URL 자격증명·토큰 제거');
  eq(BM.summarizeLogins([{ status: 'signed_in' }, { status: 'signed_in' }, { status: 'signed_out' }, { status: 'unknown' }, { status: 'error' }]).signed_in, 2, 'summarizeLogins signed_in');
  eq(BM.summarizeLogins([{ status: 'weird' }]).unknown, 1, '알 수 없는 상태는 unknown');

  /* 토큰 미설정 */
  {
    const mon = BM.createBrowserMonitor({ getEnv: () => ({}) });
    let r = await mon.status();
    eq(r.httpStatus, 503, '토큰 미설정 status → 503');
    eq(r.body.error, 'browser_agent_not_configured', '토큰 미설정 error');
    eq((await mon.checkLogins()).httpStatus, 503, '토큰 미설정 check-logins → 503');
    eq((await mon.screenshot(TAB_IDS[0])).httpStatus, 503, '토큰 미설정 screenshot → 503');
    eq((await mon.closeTab(TAB_IDS[0])).httpStatus, 503, '토큰 미설정 tabs/close → 503');
    eq(mon.activity().entries.length, 0, '토큰 미설정 시 활동 로그 없음');
  }
  /* 잘못된 tabId — fetch 를 아예 호출하지 않는다 */
  {
    let called = 0;
    const mon = BM.createBrowserMonitor({
      getEnv: () => ({ BROWSER_AGENT_URL: 'http://127.0.0.1:3006', BROWSER_AGENT_TOKEN: TEST_TOKEN }),
      fetchImpl: async () => { called++; return { ok: true, status: 200, text: async () => '{}' }; }
    });
    for (const bad of ['../x', 'short', 'a b c d e f g', 'x'.repeat(70), null, undefined]) {
      const r1 = await mon.screenshot(bad);
      eq(r1.httpStatus, 400, 'screenshot 잘못된 tabId → 400 (' + String(bad).slice(0, 12) + ')');
      eq(r1.body.error, 'invalid_tab_id', 'screenshot 잘못된 tabId error');
      const r2 = await mon.closeTab(bad, 't');
      eq(r2.httpStatus, 400, 'tabs/close 잘못된 tabId → 400');
    }
    eq(called, 0, '잘못된 tabId 는 upstream 을 호출하지 않음');
  }
  /* 연결 실패 → 502 browser_agent_unreachable */
  {
    const mon = BM.createBrowserMonitor({
      getEnv: () => ({ BROWSER_AGENT_URL: 'http://127.0.0.1:1', BROWSER_AGENT_TOKEN: TEST_TOKEN }),
      fetchImpl: async () => { throw new Error('ECONNREFUSED'); }
    });
    const r = await mon.status();
    eq(r.httpStatus, 502, '연결 실패 status → 502');
    eq(r.body.ok, false, '연결 실패 ok=false');
    eq(r.body.error, 'browser_agent_unreachable', '연결 실패 error=browser_agent_unreachable');
    ok(String(r.body.message).includes('꺼져'), '연결 실패 안내 문구');
    const r2 = await mon.checkLogins();
    eq(r2.httpStatus, 502, '연결 실패 check-logins → 502');
    eq(r2.body.error, 'browser_agent_unreachable', '연결 실패 check-logins error');
    eq(mon.activity().entries.length, 1, '연결 실패 check-logins 활동 로그 1건');
    eq(mon.activity().entries[0].ok, false, '연결 실패 활동 로그 ok=false');
    eq((await mon.screenshot(TAB_IDS[0])).httpStatus, 502, '연결 실패 screenshot → 502');
    eq((await mon.closeTab(TAB_IDS[0], '탭')).httpStatus, 502, '연결 실패 tabs/close → 502');
  }
  /* upstream 401 → browser_agent_auth_failed / 503 cdp_not_connected 는 그대로 503 */
  {
    const mk = (status, error) => BM.createBrowserMonitor({
      getEnv: () => ({ BROWSER_AGENT_URL: 'http://127.0.0.1:3006', BROWSER_AGENT_TOKEN: TEST_TOKEN }),
      fetchImpl: async () => ({ ok: false, status, text: async () => JSON.stringify({ ok: false, error }) })
    });
    let r = await mk(401, 'unauthorized').status();
    eq(r.httpStatus, 502, 'upstream 401 status → 502');
    eq(r.body.error, 'browser_agent_auth_failed', 'upstream 401 → browser_agent_auth_failed');
    r = await mk(503, 'cdp_not_connected').checkLogins();
    eq(r.httpStatus, 503, 'upstream 503 check-logins → 503');
    eq(r.body.error, 'cdp_not_connected', 'upstream 503 error 전달');
    r = await mk(404, 'tab_not_found').screenshot(TAB_IDS[0]);
    eq(r.httpStatus, 404, 'upstream 404 screenshot → 404');
    eq(r.body.error, 'tab_not_found', 'upstream 404 error 전달');
  }
  /* 비밀값 미노출 · 활동 로그 30건 상한 (목업 fetch) */
  {
    let seqAt = 0;
    const bigB64 = TINY_PNG_B64;
    const mon = BM.createBrowserMonitor({
      getEnv: () => ({ BROWSER_AGENT_URL: 'http://127.0.0.1:3006', BROWSER_AGENT_TOKEN: TEST_TOKEN }),
      now: () => 1798700000000 + (++seqAt) * 1000,
      timeouts: { status: 500, checkLogins: 500, screenshot: 500, closeTab: 500 },
      fetchImpl: async (url, init) => {
        const p = new URL(url).pathname;
        if (p === '/health') return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, service: 'browser-agent', version: '1.0.0', chromeFound: true, cdpConnected: true }) };
        if (p === '/api/status') return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, uptimeSec: 5, cdp: { connected: true, browser: 'Chrome/143', tabs: [{ id: TAB_IDS[0], title: '제목 ' + TEST_TOKEN, url: 'https://example.com/?token=' + TEST_TOKEN }, { id: '../evil', title: 'bad', url: 'https://x.com' }] } }) };
        if (p === '/api/check-logins') return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, checkedAt: '2026-12-31T12:00:00.000Z', results: [
          { service: 'youtube', status: 'signed_in', evidence: 'studio_ui token=' + TEST_TOKEN, url: 'https://studio.youtube.com/?access_token=' + TEST_TOKEN, title: 'T ' + TEST_TOKEN },
          { service: 'naver', status: 'signed_out', evidence: 'login_form', url: 'https://nid.naver.com/nidlogin.login', title: 'NAVER' }
        ] }) };
        if (p === '/api/screenshot') { const b = JSON.parse(init.body); return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, tabId: b.tabId, title: '제목 ' + TEST_TOKEN, url: 'https://example.com/?token=' + TEST_TOKEN, dataBase64: bigB64, sizeBytes: 68 }) }; }
        if (p === '/api/tabs/close') { const b = JSON.parse(init.body); return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, closed: true, tabId: b.tabId }) }; }
        return { ok: false, status: 404, text: async () => '{}' };
      }
    });
    let r = await mon.status();
    eq(r.httpStatus, 200, '목업 status 200');
    ok(!JSON.stringify(r.body).includes(TEST_TOKEN), 'status 응답에 토큰 원문 없음');
    eq(r.body.tabs.length, 1, '잘못된 형식의 탭 ID 는 목록에서 제외');
    ok(r.body.tabs[0].url.includes('token=[REDACTED]'), '탭 URL 쿼리 토큰 제거');
    r = await mon.checkLogins();
    eq(r.httpStatus, 200, '목업 check-logins 200');
    ok(!JSON.stringify(r.body).includes(TEST_TOKEN), 'check-logins 응답에 토큰 원문 없음');
    eq(r.body.summary.signed_in, 1, 'check-logins signed_in 1');
    eq(r.body.summary.signed_out, 1, 'check-logins signed_out 1');
    r = await mon.screenshot(TAB_IDS[0]);
    eq(r.httpStatus, 200, '목업 screenshot 200');
    eq(r.body.dataBase64, TINY_PNG_B64, 'screenshot dataBase64 반환');
    ok(!JSON.stringify(r.body).includes(TEST_TOKEN), 'screenshot 응답 메타에 토큰 원문 없음');
    r = await mon.closeTab(TAB_IDS[0], '제목 ' + TEST_TOKEN);
    eq(r.httpStatus, 200, '목업 tabs/close 200');
    for (let i = 0; i < 40; i++) await mon.closeTab(TAB_IDS[0], '탭 ' + i + ' ' + TEST_TOKEN);
    const act = mon.activity();
    eq(act.entries.length, 30, '활동 로그 최대 30건 상한');
    eq(act.count, 30, '활동 로그 count 30');
    eq(act.limit, 30, '활동 로그 limit 30');
    ok(!JSON.stringify(act).includes(TEST_TOKEN), '활동 로그에 토큰 원문 없음');
    ok(act.entries[0].id > act.entries[29].id, '활동 로그 최신순 정렬');
    eq(act.entries[0].action, 'tab_close', '활동 로그 action=tab_close');
    ok(act.entries[0].label === '탭 닫기', '활동 로그 label');
    ok(act.note.includes('재시작') && act.note.includes('30'), '활동 로그 안내 문구(메모리 · 30건 · 재시작 시 비워짐)');
  }

  /* ── 3) 통합 검사 — 실제 server.js + 목업 browser-agent ─────────── */
  section('통합 검사 — 실제 server.js 기동 + 목업 browser-agent');
  const mock = await startMockAgent(TEST_TOKEN);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtalk-bm-test-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const port = await freePort();
  const envTok = { PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production', BROWSER_AGENT_URL: mock.base, BROWSER_AGENT_TOKEN: TEST_TOKEN };
  let srv = await startServer(envTok);
  const base = srv.base;
  console.log('테스트 서버: ' + base + ' · mock browser-agent: ' + mock.base + ' · DATA_DIR=' + dataDir);

  try {
    const anon = client(base), member = client(base), admin = client(base);
    const code = fs.readFileSync(path.join(dataDir, 'admin-code.txt'), 'utf8').trim();

    section('권한 — 무인증 401 · 일반 회원 403');
    eq((await anon.req('GET', '/api/admin/browser/status')).status, 401, '무인증 GET status → 401');
    eq((await anon.req('POST', '/api/admin/browser/check-logins', {})).status, 401, '무인증 POST check-logins → 401');
    eq((await anon.req('POST', '/api/admin/browser/screenshot', { tabId: TAB_IDS[0] })).status, 401, '무인증 POST screenshot → 401');
    eq((await anon.req('POST', '/api/admin/browser/tabs/close', { tabId: TAB_IDS[0] })).status, 401, '무인증 POST tabs/close → 401');
    eq((await anon.req('GET', '/api/admin/browser/activity')).status, 401, '무인증 GET activity → 401');

    let r = await member.req('POST', '/api/auth/local', { nickname: '브라우저회원', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '일반 회원 로컬 가입');
    member.token = r.data.token;
    eq((await member.req('GET', '/api/admin/browser/status')).status, 403, '일반 회원 GET status → 403');
    eq((await member.req('POST', '/api/admin/browser/check-logins', {})).status, 403, '일반 회원 POST check-logins → 403');
    eq((await member.req('POST', '/api/admin/browser/screenshot', { tabId: TAB_IDS[0] })).status, 403, '일반 회원 POST screenshot → 403');
    eq((await member.req('POST', '/api/admin/browser/tabs/close', { tabId: TAB_IDS[0] })).status, 403, '일반 회원 POST tabs/close → 403');
    eq((await member.req('GET', '/api/admin/browser/activity')).status, 403, '일반 회원 GET activity → 403');
    eq(mock.state.requests.length, 0, '무인증·일반 회원 요청은 browser-agent 로 전달되지 않음');

    r = await admin.req('POST', '/api/auth/local', { nickname: '브라우저관리자', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '관리자 로컬 가입');
    admin.token = r.data.token;
    r = await admin.req('POST', '/api/admin/bootstrap', { code });
    eq(r.status, 200, '관리자 코드로 승격');

    section('관리자 status — 목업 browser-agent 프록시');
    r = await admin.req('GET', '/api/admin/browser/status');
    eq(r.status, 200, '관리자 GET status → 200');
    eq(r.data.ok, true, 'status ok=true');
    eq(r.data.cdpConnected, true, 'cdpConnected=true');
    eq(r.data.chromeFound, true, 'chromeFound=true');
    eq(r.data.tabCount, 3, '열린 탭 3개');
    eq(r.data.tabs.length, 3, 'tabs 배열 3개');
    eq(r.data.tabs[0].id, TAB_IDS[0], '첫 탭 ID');
    eq(r.data.tabs[0].title, 'YouTube Studio - 아무거나TV', '첫 탭 제목');
    eq(r.data.tabs[1].url, 'https://partners.coupang.com/', '둘째 탭 URL');
    eq(r.data.agent.version, '1.0.0', 'agent.version');
    eq(r.data.logins, null, '로그인 확인 전 캐시 null');
    ok(!r.raw.includes(TEST_TOKEN), 'status 응답 원문에 토큰 없음');
    const statusReqs = mock.state.requests.filter((x) => x.path === '/api/status');
    ok(statusReqs.length === 1 && statusReqs[0].auth === 'Bearer ' + TEST_TOKEN, 'browser-agent 로 Bearer 토큰 헤더로 호출');
    ok(mock.state.requests.some((x) => x.path === '/health'), 'browser-agent /health 호출');

    section('관리자 check-logins — 5곳 상태 · 캐시 · 활동 로그');
    r = await admin.req('POST', '/api/admin/browser/check-logins', {});
    eq(r.status, 200, '관리자 POST check-logins → 200');
    eq(r.data.ok, true, 'check-logins ok=true');
    eq(r.data.summary.total, 5, 'check-logins total 5');
    eq(r.data.summary.signed_in, 4, 'check-logins signed_in 4');
    eq(r.data.summary.signed_out, 1, 'check-logins signed_out 1');
    eq(r.data.results.length, 5, 'check-logins results 5');
    eq(r.data.results.map((x) => x.service).join(','), 'youtube,instagram,coupang,toss,naver', '결과 서비스 순서');
    eq(r.data.results[0].label, '유튜브', '유튜브 라벨');
    eq(r.data.results[4].status, 'signed_out', '네이버 signed_out');
    eq(mock.state.checkLoginsCalls, 1, 'browser-agent check-logins 1회 호출');
    ok(!r.raw.includes(TEST_TOKEN), 'check-logins 응답 원문에 토큰 없음');

    r = await admin.req('GET', '/api/admin/browser/status');
    eq(r.status, 200, 'check-logins 후 status 200');
    ok(r.data.logins && r.data.logins.summary && r.data.logins.summary.signed_in === 4, 'status 에 로그인 캐시 포함(4/5)');
    eq(r.data.logins.results.length, 5, 'status 캐시 결과 5개');

    section('관리자 screenshot — 정상 캡처 · 잘못된 tabId 400 · 없는 탭 404');
    const beforeShotReqs = mock.state.requests.length;
    r = await admin.req('POST', '/api/admin/browser/screenshot', { tabId: TAB_IDS[0] });
    eq(r.status, 200, 'screenshot 정상 → 200');
    eq(r.data.ok, true, 'screenshot ok=true');
    eq(r.data.mimeType, 'image/png', 'screenshot mimeType image/png');
    eq(r.data.dataBase64, TINY_PNG_B64, 'screenshot dataBase64 일치');
    eq(r.data.tabId, TAB_IDS[0], 'screenshot tabId');
    eq(r.data.title, 'YouTube Studio - 아무거나TV', 'screenshot 탭 제목');
    ok(!r.raw.includes(TEST_TOKEN), 'screenshot 응답 원문에 토큰 없음');
    eq(mock.state.requests.length, beforeShotReqs + 1, 'screenshot upstream 1회 호출');

    for (const bad of [{ tabId: '../etc/passwd' }, { tabId: 'abc' }, { tabId: 'a'.repeat(70) }, { tabId: 'tab;rm -rf /' }, { tabId: 12345 }, {}]) {
      r = await admin.req('POST', '/api/admin/browser/screenshot', bad);
      eq(r.status, 400, 'screenshot 잘못된 tabId 400: ' + JSON.stringify(bad).slice(0, 30));
      eq(r.data.error, 'invalid_tab_id', 'screenshot 잘못된 tabId error');
    }
    eq(mock.state.requests.length, beforeShotReqs + 1, '잘못된 tabId 는 upstream 미호출');
    r = await admin.req('POST', '/api/admin/browser/screenshot', { tabId: 'ZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZZ' });
    eq(r.status, 404, '없는 탭 screenshot → 404');
    eq(r.data.error, 'tab_not_found', '없는 탭 error=tab_not_found');

    section('관리자 tabs/close — 확인 후 닫기 · 활동 로그 기록');
    eq((await admin.req('POST', '/api/admin/browser/tabs/close', { tabId: 'bad id' })).status, 400, 'tabs/close 잘못된 tabId → 400');
    r = await admin.req('POST', '/api/admin/browser/tabs/close', { tabId: TAB_IDS[1], title: '쿠팡 파트너스' });
    eq(r.status, 200, 'tabs/close 정상 → 200');
    eq(r.data.ok, true, 'tabs/close ok=true');
    eq(r.data.closed, true, 'tabs/close closed=true');
    eq(mock.state.tabs.length, 2, '목업 Chrome 탭 2개로 감소');
    r = await admin.req('GET', '/api/admin/browser/status');
    eq(r.data.tabCount, 2, 'status 탭 수 2개 반영');
    r = await admin.req('POST', '/api/admin/browser/tabs/close', { tabId: TAB_IDS[1] });
    eq(r.status, 404, '이미 닫힌 탭 → 404');
    eq(r.data.error, 'tab_not_found', '이미 닫힌 탭 error');

    section('관리자 activity — 최신순 · 30건 상한 · 비밀값 미노출');
    r = await admin.req('GET', '/api/admin/browser/activity');
    eq(r.status, 200, 'activity 200');
    eq(r.data.limit, 30, 'activity limit 30');
    ok(r.data.entries.length >= 3, 'activity 기록 존재(로그인 확인 1 · 탭 닫기 성공 1 · 실패 1)');
    ok(r.data.entries.some((e) => e.action === 'check_logins' && e.ok === true), 'activity check_logins 기록');
    ok(r.data.entries.some((e) => e.action === 'tab_close' && e.ok === true && e.target === '쿠팡 파트너스'), 'activity tab_close 대상 기록');
    ok(r.data.entries.some((e) => e.action === 'tab_close' && e.ok === false), 'activity 실패한 탭 닫기 기록');
    ok(!r.raw.includes(TEST_TOKEN), 'activity 응답 원문에 토큰 없음');
    for (let i = 0; i < 34; i++) await admin.req('POST', '/api/admin/browser/check-logins', {});
    r = await admin.req('GET', '/api/admin/browser/activity');
    eq(r.status, 200, '34회 추가 후 activity 200');
    eq(r.data.entries.length, 30, 'activity 최대 30건 상한 유지');
    eq(r.data.count, 30, 'activity count 30');
    ok(r.data.entries[0].at >= r.data.entries[29].at, 'activity 최신순');
    ok(!r.raw.includes(TEST_TOKEN), '30건 상한 후에도 토큰 없음');

    section('공개 서빙 — /admin.html · /admin 자산 버전');
    for (const pth of ['/admin.html', '/admin']) {
      const rr = await fetch(base + pth, { signal: AbortSignal.timeout(5000) });
      const html = await rr.text();
      eq(rr.status, 200, pth + ' → 200');
      ok(html.includes('data-tab="browser"') && html.includes('🌐 브라우저 모니터'), pth + ' 브라우저 모니터 탭');
      ok(html.includes('id="panel-browser"'), pth + ' #panel-browser 패널');
      ok(html.includes('admin.js?v=20261231-3') && html.includes('admin.css?v=20261231-3'), pth + ' 자산 ?v=20261231-3');
      ok(!html.includes('BROWSER_AGENT_TOKEN') && !html.includes(TEST_TOKEN), pth + ' 토큰 없음');
    }

    section('토큰 미설정 서버 — 503 안전 처리 · 서버 유지');
    await stopServer(srv);
    const envNoTok = { PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production', BROWSER_AGENT_URL: mock.base };
    srv = await startServer(envNoTok);
    let c2 = client(srv.base); c2.token = admin.token;
    r = await c2.req('GET', '/api/admin/browser/status');
    eq(r.status, 503, '토큰 미설정 status → 503');
    eq(r.data.ok, false, '토큰 미설정 ok=false');
    eq(r.data.error, 'browser_agent_not_configured', '토큰 미설정 error');
    eq((await c2.req('POST', '/api/admin/browser/check-logins', {})).status, 503, '토큰 미설정 check-logins → 503');
    eq((await c2.req('POST', '/api/admin/browser/screenshot', { tabId: TAB_IDS[0] })).status, 503, '토큰 미설정 screenshot → 503');
    eq((await c2.req('POST', '/api/admin/browser/tabs/close', { tabId: TAB_IDS[0] })).status, 503, '토큰 미설정 tabs/close → 503');
    ok((await fetch(srv.base + '/api/health')).status === 200, '토큰 미설정에서도 /api/health 200 (서버 유지)');

    section('browser-agent 꺼짐 — 502 browser_agent_unreachable · 서버 유지');
    await stopServer(srv);
    const deadPort = await freePort();
    const envDead = { PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production', BROWSER_AGENT_URL: 'http://127.0.0.1:' + deadPort, BROWSER_AGENT_TOKEN: TEST_TOKEN };
    srv = await startServer(envDead);
    c2 = client(srv.base); c2.token = admin.token;
    r = await c2.req('GET', '/api/admin/browser/status');
    eq(r.status, 502, '꺼진 browser-agent status → 502');
    eq(r.data.ok, false, '꺼진 browser-agent ok=false');
    eq(r.data.error, 'browser_agent_unreachable', '꺼진 browser-agent error=browser_agent_unreachable');
    ok(String(r.data.message).includes('홈서버 browser-agent가 꺼져 있어요'), '꺼짐 안내 문구 그대로');
    r = await c2.req('POST', '/api/admin/browser/check-logins', {});
    eq(r.status, 502, '꺼진 browser-agent check-logins → 502');
    eq(r.data.error, 'browser_agent_unreachable', '꺼진 browser-agent check-logins error');
    eq((await c2.req('POST', '/api/admin/browser/screenshot', { tabId: TAB_IDS[0] })).status, 502, '꺼진 browser-agent screenshot → 502');
    ok((await fetch(srv.base + '/api/health')).status === 200, 'browser-agent 꺼짐에도 /api/health 200 (서버 유지)');
    eq(srv.child.exitCode, null, 'browser-agent 장애에도 dtalk 서버 프로세스 유지');
    ok(!srv.log().includes(TEST_TOKEN), 'dtalk 서버 로그에 토큰 없음');
  } finally {
    await stopServer(srv);
    try { mock.server.close(); } catch (e) {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
  }

  console.log('\n══════════════════════════════════════════');
  console.log('통과 ' + pass + ' · 실패 ' + fail);
  if (fail) {
    console.log('\n실패 목록:');
    failures.forEach((f) => console.log(' - ' + f));
    process.exit(1);
  }
  console.log('모든 브라우저 모니터 검증 통과 ✅');
  process.exit(0);
}

main().catch((e) => { console.error('\n테스트 실행 오류:', e); process.exit(1); });
