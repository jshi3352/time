/* ═══════════════════════════════════════════════════════════════════════
   동네톡 상단 공지 배너(관리자 제어 · site_notice) 자동 검증 (외부 의존성 없음)
   실행: node tests/notice-banner.test.js   (저장소 루트 dtalk-server 에서, 또는 어디서든)
   · 예전 하드코딩 '서버 이전 작업 안내' 배너가 완전히 제거됐는지 정적 검사
   · 임시 DATA_DIR + 임시 PORT 로 실제 server.js 를 띄워 HTTP·WebSocket 으로 검증
     - 기본 상태 OFF · GET /api/notice · /api/settings/public · /api/bootstrap
     - 관리자 인증(비로그인 401 · 일반 회원 403) · GET/PUT /api/admin/notice
     - 입력 검증(제목 60 · 내용 300 · 스타일 warn/info/alert · 켤 때 내용 필수)
     - 켜기/수정/저장마다 version 증가 · 끄기 · dismissible · tone
     - 저장 시 WebSocket site_notice_updated 브로드캐스트
     - 재기동 후 설정 유지
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const WebSocket = require('ws');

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

function waitWsMessage(ws, pred, timeoutMs) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { ws.removeListener('message', onMsg); resolve(null); }, timeoutMs || 3000);
    function onMsg(buf) {
      let d = null; try { d = JSON.parse(buf.toString('utf8')); } catch (e) { return; }
      if (!pred(d)) return;
      clearTimeout(timer);
      ws.removeListener('message', onMsg);
      resolve(d);
    }
    ws.on('message', onMsg);
  });
}

async function main() {
  /* ── 1) 정적 검사 — 예전 서버 이전 배너 완전 제거 · 새 슬롯·스크립트 존재 ── */
  section('정적 검사 — 하드코딩 서버 이전 배너 제거 · 새 공지 배너 슬롯');
  const html = fs.readFileSync(path.join(PUBLIC, 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(PUBLIC, 'app.js'), 'utf8');
  const css = fs.readFileSync(path.join(PUBLIC, 'styles.css'), 'utf8');
  const adminHtml = fs.readFileSync(path.join(PUBLIC, 'admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(PUBLIC, 'admin.js'), 'utf8');
  const sw = fs.readFileSync(path.join(PUBLIC, 'sw.js'), 'utf8');

  ok(!html.includes('서버 이전 작업 안내') && !appJs.includes('서버 이전 작업 안내') && !css.includes('서버 이전 작업 안내'), '예전 "서버 이전 작업 안내" 문구가 index.html · app.js · styles.css 어디에도 없음');
  ok(!/server-move-notice|smn-|SERVER_MOVE_NOTICE|initServerMoveNotice/.test(html + appJs + css), '예전 배너 전용 클래스·함수(server-move-notice · smn- · initServerMoveNotice) 찌꺼기 없음');
  ok(html.includes('id="site-notice-slot"'), 'index.html 에 동적 공지 배너 슬롯 #site-notice-slot');
  ok(appJs.includes('function renderSiteNotice()'), 'app.js 에 renderSiteNotice()');
  ok(appJs.includes("d.type === 'site_notice_updated'"), 'app.js WebSocket site_notice_updated 처리');
  ok(appJs.includes("dongnetalk.siteNotice.dismissed"), 'app.js 닫기 기억 키(localStorage)');
  ok(css.includes('.site-notice{') && css.includes('data-tone="info"') && css.includes('data-tone="alert"'), 'styles.css 에 warn 기본 + info · alert 톤 스타일');
  ok(html.includes('styles.css?v=20261228-4') && html.includes('app.js?v=20261228-4'), 'index.html 정적 자산 ?v=20261228-4');
  ok(sw.includes("const CACHE = 'dongnetalk-v30'"), 'sw.js 캐시 dongnetalk-v30');
  ok(adminHtml.includes('data-tab="notice"') && adminHtml.includes('id="panel-notice"'), 'admin.html 에 공지 배너 탭·패널');
  ok(adminHtml.includes('id="sn-enabled"') && adminHtml.includes('id="sn-title"') && adminHtml.includes('id="sn-body"') && adminHtml.includes('id="sn-tone"') && adminHtml.includes('id="sn-dismissible"') && adminHtml.includes('id="sn-save"') && adminHtml.includes('id="sn-preview"'), 'admin.html 공지 배너 폼 요소 전부 존재');
  ok(adminJs.includes('/api/admin/notice') && adminJs.includes('function saveNoticeBanner()') && adminJs.includes('function updateNoticePreview()'), 'admin.js 공지 배너 저장·미리보기 구현');

  /* ── 2) 테스트 서버 준비 ──────────────────────────────────────── */
  section('테스트 서버 기동');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtalk-notice-test-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const port = await freePort();
  const env = { PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production' };
  let srv = await startServer(env);
  const base = srv.base;
  console.log('테스트 서버: ' + base + ' · DATA_DIR=' + dataDir);

  try {
    const code = fs.readFileSync(path.join(dataDir, 'admin-code.txt'), 'utf8').trim();

    section('기본 상태 — 배너 OFF');
    const anon = client(base);
    let r = await anon.req('GET', '/api/notice');
    eq(r.status, 200, 'GET /api/notice 200');
    eq(r.data.enabled, false, '기본 enabled=false (OFF)');
    eq(r.data.title, '', '기본 title 빈 값');
    eq(r.data.body, '', '기본 body 빈 값');
    eq(r.data.dismissible, true, '기본 dismissible=true');
    eq(r.data.tone, 'warn', '기본 tone=warn (노란색)');
    eq(r.data.version, 0, '기본 version=0');

    r = await anon.req('GET', '/api/settings/public');
    eq(r.status, 200, 'GET /api/settings/public 200');
    ok(r.data.siteNotice && r.data.siteNotice.enabled === false, '/api/settings/public → siteNotice.enabled=false');

    r = await anon.req('GET', '/api/bootstrap?area=cheonan-seobuk');
    eq(r.status, 200, 'GET /api/bootstrap 200');
    ok(r.data.settings && r.data.settings.siteNotice && r.data.settings.siteNotice.enabled === false, '/api/bootstrap settings.siteNotice.enabled=false');

    section('권한 — 비로그인 401 · 일반 회원 403');
    eq((await anon.req('GET', '/api/admin/notice')).status, 401, '비로그인 GET /api/admin/notice → 401');
    eq((await anon.req('PUT', '/api/admin/notice', { enabled: true, title: 'x' })).status, 401, '비로그인 PUT /api/admin/notice → 401');

    const member = client(base);
    r = await member.req('POST', '/api/auth/local', { nickname: '공지테스트회원', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '일반 회원 로컬 가입');
    member.token = r.data.token; member.user = r.data.user;
    eq((await member.req('GET', '/api/admin/notice')).status, 403, '일반 회원 GET /api/admin/notice → 403');
    eq((await member.req('PUT', '/api/admin/notice', { enabled: true, title: '몰래' })).status, 403, '일반 회원 PUT /api/admin/notice → 403');

    const admin = client(base);
    r = await admin.req('POST', '/api/auth/local', { nickname: '공지테스트관리자', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '관리자 로컬 가입');
    admin.token = r.data.token; admin.user = r.data.user;
    r = await admin.req('POST', '/api/admin/bootstrap', { code });
    eq(r.status, 200, '관리자 코드로 승격');
    eq(r.data.user.role, 'admin', '관리자 role 확인');

    section('관리자 조회 · 입력 검증');
    r = await admin.req('GET', '/api/admin/notice');
    eq(r.status, 200, '관리자 GET /api/admin/notice 200');
    eq(r.data.notice.enabled, false, '관리자 조회 기본 enabled=false');
    eq(r.data.notice.tone, 'warn', '관리자 조회 기본 tone=warn');

    r = await admin.req('PUT', '/api/admin/notice', { enabled: true, title: '', body: '' });
    eq(r.status, 400, '켜는데 제목·내용 모두 비면 400');
    eq(r.data.error, 'content_required', 'error=content_required');

    r = await admin.req('PUT', '/api/admin/notice', { enabled: false, tone: 'purple' });
    eq(r.status, 400, '잘못된 tone → 400');
    eq(r.data.field, 'tone', 'field=tone');

    r = await admin.req('PUT', '/api/admin/notice', { title: '가'.repeat(61) });
    eq(r.status, 400, '제목 61자 → 400');
    eq(r.data.field, 'title', 'field=title');

    r = await admin.req('PUT', '/api/admin/notice', { body: '나'.repeat(301) });
    eq(r.status, 400, '내용 301자 → 400');
    eq(r.data.field, 'body', 'field=body');

    r = await admin.req('GET', '/api/notice');
    eq(r.data.enabled, false, '검증 실패 요청들은 상태를 바꾸지 않음 (still OFF)');
    eq(r.data.version, 0, 'version 여전히 0');

    section('켜기 — 저장 즉시 공개 API 반영 · version 증가');
    r = await admin.req('PUT', '/api/admin/notice', {
      enabled: true, title: '서버 점검 안내', body: '오늘 밤 11시부터 30분간 점검이 있어요.', dismissible: true, tone: 'warn'
    });
    eq(r.status, 200, 'PUT 공지 배너 켜기 200');
    eq(r.data.ok, true, 'ok=true');
    const v1 = r.data.notice.version;
    ok(v1 > 0, 'version > 0 (' + v1 + ')');
    eq(r.data.notice.enabled, true, '관리자 응답 enabled=true');
    eq(r.data.notice.title, '서버 점검 안내', '제목 저장');
    eq(r.data.notice.body, '오늘 밤 11시부터 30분간 점검이 있어요.', '내용 저장');
    eq(r.data.notice.tone, 'warn', 'tone=warn');
    eq(r.data.notice.dismissible, true, 'dismissible=true');

    r = await anon.req('GET', '/api/notice');
    eq(r.data.enabled, true, '공개 GET /api/notice enabled=true');
    eq(r.data.title, '서버 점검 안내', '공개 제목');
    eq(r.data.version, v1, '공개 version 일치');
    ok(!('updatedAt' in r.data) && !('updatedBy' in r.data), '공개 응답에 내부 필드(updatedAt/updatedBy) 없음');

    r = await anon.req('GET', '/api/bootstrap?area=cheonan-seobuk');
    ok(r.data.settings.siteNotice.enabled === true && r.data.settings.siteNotice.title === '서버 점검 안내', '/api/bootstrap 에도 켜진 공지 반영');

    section('수정·재저장 — version 이 매번 올라가 닫은 배너도 다시 보임');
    r = await admin.req('PUT', '/api/admin/notice', { enabled: true, title: '점검 시간 변경', body: '밤 11시 30분으로 변경됐어요.', tone: 'info', dismissible: false });
    eq(r.status, 200, '수정 저장 200');
    const v2 = r.data.notice.version;
    ok(v2 > v1, '수정 후 version 증가 (' + v1 + ' → ' + v2 + ')');
    eq(r.data.notice.tone, 'info', 'tone=info 저장');
    eq(r.data.notice.dismissible, false, 'dismissible=false 저장');
    r = await admin.req('PUT', '/api/admin/notice', { enabled: true, title: '점검 시간 변경', body: '밤 11시 30분으로 변경됐어요.', tone: 'alert', dismissible: true });
    const v3 = r.data.notice.version;
    ok(v3 > v2, '같은 내용을 다시 저장해도 version 증가 (' + v2 + ' → ' + v3 + ')');
    eq(r.data.notice.tone, 'alert', 'tone=alert 저장');

    section('WebSocket — 저장 즉시 접속 중인 화면에 site_notice_updated 브로드캐스트');
    const ws = new WebSocket(base.replace(/^http/, 'ws') + '/ws?token=' + encodeURIComponent(member.token));
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('ws open timeout')), 4000);
      ws.once('open', () => { clearTimeout(t); resolve(); });
      ws.once('error', (e) => { clearTimeout(t); reject(e); });
    });
    const gotP = waitWsMessage(ws, (d) => d.type === 'site_notice_updated', 4000);
    r = await admin.req('PUT', '/api/admin/notice', { enabled: true, title: '실시간 공지', body: '웹소켓으로 바로 뜹니다', dismissible: true, tone: 'warn' });
    eq(r.status, 200, 'WS 테스트용 저장 200');
    const got = await gotP;
    ok(!!got, '회원 WS로 site_notice_updated 수신');
    if (got) {
      eq(got.notice.enabled, true, 'WS notice.enabled=true');
      eq(got.notice.title, '실시간 공지', 'WS notice.title');
      eq(got.notice.version, r.data.notice.version, 'WS notice.version 일치');
    }
    try { ws.close(); } catch (e) {}

    section('끄기 — 공개 API enabled=false (내용은 보관)');
    r = await admin.req('PUT', '/api/admin/notice', { enabled: false });
    eq(r.status, 200, '끄기 저장 200');
    eq(r.data.notice.enabled, false, '관리자 응답 enabled=false');
    eq(r.data.notice.title, '실시간 공지', '꺼도 제목은 보관');
    const vOff = r.data.notice.version;
    ok(vOff > v3, '끄기 저장도 version 증가');
    r = await anon.req('GET', '/api/notice');
    eq(r.data.enabled, false, '공개 /api/notice enabled=false');
    eq(r.data.title, '실시간 공지', '공개 응답에도 제목은 남되 enabled=false 로 숨김');
    ok(r.data.version === vOff, '끈 상태 version 일치');

    section('재기동 후 설정 유지');
    await stopServer(srv);
    srv = await startServer(env);
    r = await anon.req('GET', '/api/notice');
    eq(r.status, 200, '재기동 후 /api/notice 200');
    eq(r.data.enabled, false, '재기동 후에도 OFF 유지');
    eq(r.data.title, '실시간 공지', '재기동 후에도 저장 내용 유지');
    eq(r.data.version, vOff, '재기동 후 version 유지');
    r = await admin.req('GET', '/api/admin/notice');
    eq(r.status, 200, '재기동 후 기존 관리자 세션으로 조회 200');
    eq(r.data.notice.enabled, false, '재기동 후 관리자 조회 OFF');
    eq(r.data.notice.tone, 'warn', '재기동 후 tone 유지 (warn)');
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
  console.log('모든 상단 공지 배너 검증 통과 ✅');
  process.exit(0);
}

main().catch((e) => { console.error('\n테스트 실행 오류:', e); process.exit(1); });
