/* ═══════════════════════════════════════════════════════════════════════
   동네톡 포인트 · 과금 · 관리자 토글 자동 검증 (외부 의존성 없음)
   실행: node tests/points.test.js   (저장소 루트 dtalk-server 에서, 또는 어디서든)
   · 임시 DATA_DIR + 임시 PORT 로 실제 server.js 를 띄워 HTTP 로 검증한다
   · 기존 운영 DB 모양(data/dongnetalk.sqlite)을 복사해 마이그레이션 안전성도 확인
   · 가짜 토스 승인 서버(TOSS_PAYMENTS_API_BASE)로 충전 prepare/confirm 검증
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const { spawn } = require('child_process');
const initSqlJs = require('sql.js');
const POINTS = require('../lib/points-core.js');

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

/* 가짜 토스페이먼츠 승인 서버 */
function startMockToss() {
  const state = { mode: 'ok', last: null, calls: 0 };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      state.calls++;
      let body = {};
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch (e) {}
      state.last = { url: req.url, method: req.method, auth: req.headers.authorization || '', body };
      if (state.mode === 'fail') {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ code: 'REJECT_CARD_COMPANY', message: '카드사 승인에 실패했어요' }));
        return;
      }
      if (state.mode === 'amount_tamper') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ paymentKey: body.paymentKey, orderId: body.orderId, status: 'DONE', totalAmount: Number(body.amount) - 1 }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ paymentKey: body.paymentKey, orderId: body.orderId, status: 'DONE', method: '카드', totalAmount: Number(body.amount), approvedAt: new Date().toISOString() }));
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port })));
}

async function openDb(file) {
  const SQL = await initSqlJs({ locateFile: (f) => path.join(ROOT, 'node_modules', 'sql.js', 'dist', f) });
  const db = new SQL.Database(new Uint8Array(fs.readFileSync(file)));
  const all = (sql) => { const st = db.prepare(sql); const rows = []; while (st.step()) rows.push(st.getAsObject()); st.free(); return rows; };
  return { db, all };
}

async function main() {
  /* ── 1) 순수 함수 단위 검증 ───────────────────────────────────── */
  section('points-core 단위 검증');
  eq(POINTS.POINT_SETTING_DEFAULTS.payment_enabled, 0, '기본 마스터 토글은 OFF(0)');
  eq(POINTS.POINT_SETTING_DEFAULTS.entry_cost_points, 100, '기본 입장 차감 100P');
  eq(POINTS.POINT_SETTING_DEFAULTS.checkin_reward_points, 50, '기본 출석 보상 50P');
  eq(POINTS.POINT_SETTING_DEFAULTS.create_room_reward_points, 100, '기본 방 생성 보상 100P');
  eq(POINTS.POINT_SETTING_DEFAULTS.create_room_reward_daily_cap, 3, '기본 방 생성 일일 한도 3회');
  eq(POINTS.POINT_SETTING_DEFAULTS.signup_reward_points, 0, '기본 가입 보상 0P');
  eq(POINTS.POINT_SETTING_DEFAULTS.points_per_krw, 1, '기본 1원 = 1P');

  const kstMidnight = Date.UTC(2026, 11, 26, 15, 0, 0);   // 2026-12-27 00:00:00 KST
  eq(POINTS.kstDateStr(kstMidnight), '2026-12-27', 'KST 자정 = 새 날짜');
  eq(POINTS.kstDateStr(kstMidnight - 1), '2026-12-26', 'KST 자정 1ms 전 = 전날');
  eq(POINTS.kstDateStr(kstMidnight + 86399999), '2026-12-27', 'KST 하루 끝');
  const rng = POINTS.kstDayRange(kstMidnight + 12 * 3600 * 1000);
  eq(rng.start, kstMidnight, 'kstDayRange.start = KST 자정 epoch');
  eq(rng.end - rng.start, 24 * 3600 * 1000, 'kstDayRange 길이 24시간');

  eq(POINTS.maskSecret('test_sk_abcd1234'), '••••1234', '비밀키 마스킹 끝 4자리');
  eq(POINTS.maskSecret(''), '', '빈 비밀키 마스킹');
  eq(POINTS.maskSecret('ab'), '••••', '짧은 비밀키는 전부 가림');
  ok(POINTS.maskSecret('test_sk_abcd1234').indexOf('test_sk') === -1, '마스킹에 앞부분 노출 없음');

  eq(JSON.stringify(POINTS.parseSkuList('sku_a, sku_b\nsku_a ,  ')), JSON.stringify(['sku_a', 'sku_b']), 'SKU 목록 정규화·중복 제거');
  eq(JSON.stringify(POINTS.parseSkuList(['x', 'y', 'x'])), JSON.stringify(['x', 'y']), 'SKU 배열 입력');
  eq(POINTS.calcChargePoints(1000, 1), 1000, '1원=1P → 1000원=1000P');
  eq(POINTS.calcChargePoints(1000, 2), 2000, '1원=2P → 1000원=2000P');
  eq(POINTS.calcChargePoints(0, 1), 0, '0원 = 0P');

  let v = POINTS.validateSettingsPatch({ paymentEnabled: true, entryCostPoints: '150', checkinEnabled: false, pointsPerKrw: 2, tossMode: 'live', tossInappSkus: 'a,b' });
  eq(v.errors.length, 0, '정상 설정 패치 오류 없음');
  eq(v.patch.payment_enabled, 1, 'paymentEnabled → payment_enabled=1');
  eq(v.patch.entry_cost_points, 150, '문자 숫자 → 정수 150');
  eq(v.patch.checkin_enabled, 0, 'checkinEnabled=false → 0');
  eq(v.patch.toss_inapp_skus, 'a, b', 'SKU 정규화 저장');
  v = POINTS.validateSettingsPatch({ entryCostPoints: -1 }); ok(v.errors.length === 1, '음수 입장료 거절');
  v = POINTS.validateSettingsPatch({ entryCostPoints: 1.5 }); ok(v.errors.length === 1, '소수 입장료 거절');
  v = POINTS.validateSettingsPatch({ pointsPerKrw: 0 }); ok(v.errors.length === 1, '결제 비율 0 거절');
  v = POINTS.validateSettingsPatch({ tossMode: 'prod' }); ok(v.errors.length === 1, '잘못된 토스 모드 거절');
  v = POINTS.validateSettingsPatch({ paymentEnabled: 'maybe' }); ok(v.errors.length === 1, '잘못된 불리언 거절');
  v = POINTS.validateSettingsPatch({ tossSecretKey: 'x', unknownField: 1 }); eq(JSON.stringify(v.patch), '{}', '비밀키·모르는 필드는 패치에 넣지 않음');

  /* ── 2) 테스트 서버 준비 ──────────────────────────────────────── */
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtalk-points-test-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const srcDb = path.join(ROOT, 'data', 'dongnetalk.sqlite');
  const hasLegacyDb = fs.existsSync(srcDb);
  let legacyUsers = 0;
  if (hasLegacyDb) {
    fs.copyFileSync(srcDb, path.join(dataDir, 'dongnetalk.sqlite'));
    const pre = await openDb(path.join(dataDir, 'dongnetalk.sqlite'));
    legacyUsers = pre.all('SELECT COUNT(*) AS n FROM users')[0].n;
    const cols = pre.all('PRAGMA table_info(users)').map((r) => r.name);
    ok(cols.indexOf('points') === -1, '복사한 기존 운영 DB에는 아직 points 컬럼이 없음 (마이그레이션 대상)');
    pre.db.close();
  }
  const port = await freePort();
  const mock = await startMockToss();
  const env = { PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production', TOSS_PAYMENTS_API_BASE: 'http://127.0.0.1:' + mock.port };
  let srv = await startServer(env);
  const base = srv.base;
  console.log('\n테스트 서버: ' + base + ' · DATA_DIR=' + dataDir + ' · 기존 DB 복사=' + hasLegacyDb + ' (users ' + legacyUsers + ')');

  try {
    section('기동 · 마이그레이션 · 인증 기본');
    const code = fs.readFileSync(path.join(dataDir, 'admin-code.txt'), 'utf8').trim();
    ok(code.length > 0, '임시 DATA_DIR 에 admin-code.txt 생성');

    const anon = client(base);
    eq((await anon.req('GET', '/api/points/me')).status, 401, '비로그인 /api/points/me → 401 (500 아님)');
    eq((await anon.req('POST', '/api/points/checkin')).status, 401, '비로그인 /api/points/checkin → 401');
    eq((await anon.req('GET', '/api/points/ledger')).status, 401, '비로그인 /api/points/ledger → 401');
    eq((await anon.req('GET', '/api/admin/points/settings')).status, 401, '비로그인 관리자 포인트 설정 → 401');

    // 관리자 계정: 로컬 가입 → 관리자 코드로 승격
    const admin = client(base);
    let r = await admin.req('POST', '/api/auth/local', { nickname: '포인트테스트관리', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '관리자 로컬 가입 성공');
    admin.token = r.data.token; admin.user = r.data.user;
    r = await admin.req('POST', '/api/admin/bootstrap', { code });
    eq(r.status, 200, '관리자 코드로 승격');
    eq(r.data.user.role, 'admin', '관리자 role 확인');

    section('기본값 — 마스터 토글 OFF · 무료 운영');
    r = await admin.req('GET', '/api/admin/points/settings');
    eq(r.status, 200, '관리자 포인트 설정 조회');
    let st = r.data.settings;
    eq(st.paymentEnabled, false, '기본 paymentEnabled = false (OFF)');
    eq(st.entryCostPoints, 100, '기본 입장료 100P');
    eq(st.checkinEnabled, true, '기본 출석체크 ON(설정값)');
    eq(st.checkinRewardPoints, 50, '기본 출석 보상 50P');
    eq(st.createRoomRewardPoints, 100, '기본 방 만들기 보상 100P');
    eq(st.createRoomRewardDailyCap, 3, '기본 일일 최대 3회');
    eq(st.signupRewardPoints, 0, '기본 가입 보상 0P');
    eq(st.pointsPerKrw, 1, '기본 비율 1');
    eq(st.tossMode, 'sandbox', '기본 토스 모드 sandbox');
    eq(st.hasSecretKey, false, '기본 Secret Key 없음');
    eq(st.tossSecretKey, '', 'Secret Key 평문 미노출');
    eq(st.tossSecretKeyMasked, '', 'Secret Key 마스킹 빈 값');
    eq(st.tossReady, false, '기본 tossReady false');

    r = await admin.req('GET', '/api/points/me');
    eq(r.status, 200, '로그인 회원 /api/points/me 200');
    eq(r.data.paymentEnabled, false, 'points/me paymentEnabled false');
    eq(r.data.points, 0, '신규 회원 포인트 0');
    eq(r.data.tossClientKey, '', 'OFF 상태 tossClientKey 미노출');
    eq(r.data.activeRoomId, null, 'activeRoomId 초기 null');

    section('과금 OFF — 포인트 시스템 완전 꺼짐 (무료 운영)');
    r = await admin.req('POST', '/api/points/checkin');
    eq(r.status, 403, 'OFF: 출석체크 거절 403');
    eq(r.data.error, 'points_disabled', 'OFF: 출석체크 error=points_disabled');
    eq(r.data.message, '포인트·결제 기능이 비활성 상태입니다.', 'OFF: 출석체크 안내 문구');
    eq((await admin.req('GET', '/api/points/me')).data.points, 0, 'OFF: 출석체크 후에도 포인트 0');
    eq((await admin.req('GET', '/api/points/ledger')).data.ledger.length, 0, 'OFF: 출석체크 후 원장 0건');

    // 방 만들기 — 과금 OFF: 보상 없음, reward 필드 없음, 원장 0건
    r = await admin.req('POST', '/api/rooms', { title: '무료운영 테스트방 1', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, 'OFF: 방 만들기 성공');
    ok(!('reward' in r.data), 'OFF: 방 만들기 응답에 reward 필드 없음', Object.keys(r.data));
    const room1 = r.data.room.id;
    eq((await admin.req('GET', '/api/points/me')).data.points, 0, 'OFF: 방 만들기 후 포인트 0');
    eq((await admin.req('GET', '/api/points/ledger')).data.ledger.length, 0, 'OFF: 방 만들기 후 원장 0건');
    eq((await admin.req('GET', '/api/points/me')).data.activeRoomId, room1, '방을 만들면 active_room_id 는 새 방으로 (내부 추적)');

    // 방 입장 — 과금 OFF: 무료, 차감·원장 없음
    r = await admin.req('POST', '/api/rooms', { title: '무료운영 테스트방 2', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    const room2 = r.data.room.id;
    ok(!('reward' in r.data), 'OFF: 두 번째 방에도 reward 필드 없음');
    r = await admin.req('POST', '/api/rooms/' + room1 + '/enter');
    eq(r.status, 200, 'OFF: 방 입장 200');
    eq(r.data.entry.charged, false, 'OFF: 방 입장 차감 없음');
    eq(r.data.entry.cost, 0, 'OFF: 방 입장 비용 0');
    eq(r.data.entry.points, 0, 'OFF: 방 입장 후 잔액 0');
    eq((await admin.req('GET', '/api/points/ledger')).data.ledger.length, 0, 'OFF: 방 입장 원장 0건');
    r = await admin.req('POST', '/api/rooms/' + room2 + '/join');
    eq(r.status, 200, 'OFF: 기존 /join 경로도 200');
    eq(r.data.entry.charged, false, 'OFF: /join 차감 없음');
    eq((await admin.req('GET', '/api/points/ledger')).data.ledger.length, 0, 'OFF: /join 후에도 원장 0건');

    // 가입 보상 — 지급 값이 양수여도 과금 OFF 면 지급 안 함
    r = await admin.req('PUT', '/api/admin/points/settings', { signupRewardPoints: 20 });
    eq(r.status, 200, 'OFF 상태에서도 관리자 설정 저장 가능 (가입 보상 20P)');
    eq(r.data.settings.paymentEnabled, false, '설정 저장 후에도 과금 OFF 유지');
    eq(r.data.settings.signupRewardPoints, 20, '가입 보상 20P 저장됨');
    const uOff = client(base);
    r = await uOff.req('POST', '/api/auth/local', { nickname: '무료가입자' });
    eq(r.status, 200, 'OFF: 신규 가입 성공');
    uOff.token = r.data.token; uOff.user = r.data.user;
    eq((await uOff.req('GET', '/api/points/me')).data.points, 0, 'OFF: 가입 후 포인트 0 (가입 보상 미지급)');
    eq((await uOff.req('GET', '/api/points/ledger')).data.ledger.length, 0, 'OFF: 가입 원장 0건');

    // 결제 준비 — 과금 OFF 면 키 설정 전에도 403
    r = await uOff.req('POST', '/api/points/charge/prepare', { amount: 1000 });
    eq(r.status, 403, 'OFF: 충전 prepare 403');
    eq(r.data.error, 'points_disabled', 'OFF: 충전 prepare points_disabled');
    r = await uOff.req('POST', '/api/points/charge/confirm', { paymentKey: 'pk', orderId: 'x', amount: 1000 });
    eq(r.status, 403, 'OFF: 충전 confirm 403');

    section('관리자 수동 지급/차감 — OFF 에서도 항상 가능');
    r = await admin.req('POST', '/api/admin/points/adjust', { userId: uOff.user.id, delta: 30, reason: '무료 기간 운영 테스트' });
    eq(r.status, 200, 'OFF: 관리자 수동 지급 200');
    eq(r.data.points, 30, 'OFF: 수동 지급 후 30P');
    eq((await uOff.req('GET', '/api/points/me')).data.points, 30, 'OFF: 회원 화면 잔액 30P');
    r = await admin.req('POST', '/api/admin/points/adjust', { userId: uOff.user.id, delta: -30, reason: '테스트 복구' });
    eq(r.status, 200, 'OFF: 관리자 수동 차감 200');
    eq(r.data.points, 0, 'OFF: 차감 후 0P');
    r = await uOff.req('POST', '/api/admin/points/adjust', { userId: uOff.user.id, delta: 10, reason: '권한 테스트' });
    eq(r.status, 403, '일반 회원은 관리자 수동 조정 403');

    section('과금 ON 토글 — 마스터 스위치 켜기');
    r = await admin.req('PUT', '/api/admin/points/settings', { paymentEnabled: true });
    eq(r.status, 200, '과금 ON 저장 200');
    eq(r.data.settings.paymentEnabled, true, 'paymentEnabled true 반환');
    eq((await admin.req('GET', '/api/points/me')).data.paymentEnabled, true, 'points/me paymentEnabled true');

    section('ON: 가입 축하 포인트 (1회)');
    const uC = client(base);
    r = await uC.req('POST', '/api/auth/local', { nickname: '포인트회원' });
    uC.token = r.data.token; uC.user = r.data.user;
    r = await uC.req('GET', '/api/points/me');
    eq(r.data.points, 20, 'ON: 가입 축하 20P 지급');
    let led = (await uC.req('GET', '/api/points/ledger')).data.ledger;
    eq(led.length, 1, 'ON: 가입 원장 1건');
    eq(led[0].type, 'signup', 'ON: 원장 type=signup');
    eq(led[0].delta, 20, 'ON: signup delta +20');
    eq(led[0].balanceAfter, 20, 'ON: signup balanceAfter 20');

    section('ON: 출석체크 (KST 1일 1회)');
    r = await uC.req('POST', '/api/points/checkin');
    eq(r.status, 200, 'ON: 출석체크 200');
    eq(r.data.awarded, 50, 'ON: 출석 보상 50P');
    eq(r.data.points, 70, 'ON: 출석 후 잔액 70P');
    eq(r.data.checkedInToday, true, 'ON: checkedInToday true');
    r = await uC.req('POST', '/api/points/checkin');
    eq(r.status, 409, '같은 날 두 번째 출석 409');
    eq(r.data.error, 'already_checked_in', '에러 already_checked_in');
    eq((await uC.req('GET', '/api/points/me')).data.points, 70, '중복 출석으로 포인트 증가 없음');
    eq((await uC.req('GET', '/api/points/me')).data.checkedInToday, true, 'points/me checkedInToday true');
    led = (await uC.req('GET', '/api/points/ledger')).data.ledger;
    eq(led.filter((x) => x.type === 'checkin').length, 1, '출석 원장 정확히 1건');

    // 출석체크 OFF 설정
    r = await admin.req('PUT', '/api/admin/points/settings', { checkinEnabled: false });
    eq(r.data.settings.checkinEnabled, false, '출석체크 OFF 저장');
    const uD = client(base);
    r = await uD.req('POST', '/api/auth/local', { nickname: '출석꺼짐회원' });
    uD.token = r.data.token; uD.user = r.data.user;
    r = await uD.req('POST', '/api/points/checkin');
    eq(r.status, 403, '출석체크 OFF: checkin 403');
    eq(r.data.error, 'checkin_disabled', '출석체크 OFF: checkin_disabled');
    eq((await uD.req('GET', '/api/points/me')).data.points, 20, '출석체크 OFF: 가입 보상 20P 그대로');
    r = await admin.req('PUT', '/api/admin/points/settings', { checkinEnabled: true });
    eq(r.data.settings.checkinEnabled, true, '출석체크 다시 ON');

    section('ON: 방 입장 차감 · 같은 방 복귀 무료 · 방 전환 차감 · 잔액 부족 402');
    // 관리자가 방 3개 더 생성 (방 생성 보상은 아래 별도 검사)
    const mk = async (title) => {
      const rr = await admin.req('POST', '/api/rooms', { title, cat: '동네수다', areaKey: 'cheonan-seobuk' });
      return rr;
    };
    const rA = await mk('과금 테스트방 A');
    const roomA = rA.data.room.id;
    const rB = await mk('과금 테스트방 B');
    const roomB = rB.data.room.id;
    ok(rA.data.reward && typeof rA.data.reward.awarded === 'number', 'ON: 방 만들기 응답에 reward 포함', rA.data.reward);
    eq(rA.data.reward.awarded, 100, 'ON: 방 만들기 보상 100P 지급 (1회차)');
    eq(rA.data.reward.points, 100, 'ON: 방 생성 후 잔액 100P');
    eq(rB.data.reward.awarded, 100, 'ON: 방 만들기 보상 100P 지급 (2회차)');

    // uC: 출석 50 + 가입 20 = 70P → 관리자 지급 +250 → 320P
    r = await admin.req('POST', '/api/admin/points/adjust', { userId: uC.user.id, delta: 250, reason: '테스트 충전' });
    eq(r.status, 200, '관리자 지급 +250P');
    eq(r.data.points, 320, 'uC 잔액 320P');

    r = await uC.req('POST', '/api/rooms/' + roomA + '/enter');
    eq(r.status, 200, 'ON: 새 방 A 입장 200');
    eq(r.data.entry.charged, true, 'ON: 새 방 입장 차감됨');
    eq(r.data.entry.cost, 100, 'ON: 차감 포인트 100P');
    eq(r.data.entry.points, 220, 'ON: 입장 후 잔액 220P');
    eq(r.data.room.joined, true, 'ON: 입장으로 멤버십 생성');
    led = (await uC.req('GET', '/api/points/ledger')).data.ledger;
    const entryRows = led.filter((x) => x.type === 'room_entry');
    eq(entryRows.length, 1, 'ON: room_entry 원장 1건');
    eq(entryRows[0].delta, -100, 'ON: room_entry delta -100');
    eq(entryRows[0].roomId, roomA, 'ON: room_entry roomId=A');
    eq(entryRows[0].balanceAfter, 220, 'ON: room_entry balanceAfter 220');

    // 앱 재실행·새로고침·푸시 알림 탭 복귀 → 같은 방이므로 무료
    r = await uC.req('POST', '/api/rooms/' + roomA + '/enter');
    eq(r.status, 200, '같은 방 재입장 200');
    eq(r.data.entry.charged, false, '같은 방 복귀 → 차감 없음');
    eq(r.data.entry.sameRoom, true, '같은 방 복귀 → sameRoom true');
    eq(r.data.entry.points, 220, '같은 방 복귀 후 잔액 220P 유지');
    r = await uC.req('POST', '/api/rooms/' + roomA + '/join');
    eq(r.data.entry.charged, false, '같은 방 /join 재호출도 무료');
    eq((await uC.req('GET', '/api/points/ledger')).data.ledger.filter((x) => x.type === 'room_entry').length, 1, '같은 방 복귀 원장 추가 없음');
    eq((await uC.req('GET', '/api/points/me')).data.activeRoomId, roomA, 'activeRoomId=A 유지');

    // 다른 방으로 전환 → 차감
    r = await uC.req('POST', '/api/rooms/' + roomB + '/enter');
    eq(r.status, 200, 'ON: 다른 방 B 전환 200');
    eq(r.data.entry.charged, true, 'ON: 방 전환 → 차감');
    eq(r.data.entry.points, 120, 'ON: 방 B 입장 후 잔액 120P');
    eq((await uC.req('GET', '/api/points/me')).data.activeRoomId, roomB, 'activeRoomId=B 로 변경');

    // 세 번째 방 → 잔액 20P
    const rC = await mk('과금 테스트방 C');
    const roomC = rC.data.room.id;
    r = await uC.req('POST', '/api/rooms/' + roomC + '/enter');
    eq(r.data.entry.charged, true, 'ON: 방 C 전환 차감');
    eq(r.data.entry.points, 20, 'ON: 방 C 입장 후 잔액 20P');

    // 잔액 부족 → 402 + 안내, 멤버십/activeRoom 변경 없음
    const before402 = (await uC.req('GET', '/api/points/ledger')).data.ledger.length;
    r = await uC.req('POST', '/api/rooms/' + roomA + '/enter');
    eq(r.status, 402, '잔액 부족 → 402');
    eq(r.data.error, 'insufficient_points', '402 error=insufficient_points');
    eq(r.data.points, 20, '402 현재 잔액 20P');
    eq(r.data.entryCostPoints, 100, '402 필요 포인트 100P');
    eq(r.data.shortfall, 80, '402 부족분 80P');
    ok(String(r.data.message).indexOf('포인트가 부족') !== -1, '402 안내 문구 포함', r.data.message);
    eq((await uC.req('GET', '/api/points/me')).data.points, 20, '402 후 잔액 그대로 20P');
    eq((await uC.req('GET', '/api/points/me')).data.activeRoomId, roomC, '402 후 activeRoomId=C 유지 (C 는 마지막 입장 방)');
    eq((await uC.req('GET', '/api/points/ledger')).data.ledger.length, before402, '402 원장 추가 없음');

    section('ON: 방 나가기 → 입장 세션 종료 → 재입장 재차감');
    r = await admin.req('POST', '/api/admin/points/adjust', { userId: uC.user.id, delta: 100, reason: '재입장 테스트' });
    eq(r.data.points, 120, 'uC 잔액 120P');
    r = await uC.req('POST', '/api/rooms/' + roomC + '/leave');
    eq(r.status, 200, '방 나가기 200');
    eq((await uC.req('GET', '/api/points/me')).data.activeRoomId, null, '방 나가기 → activeRoomId NULL');
    r = await uC.req('POST', '/api/rooms/' + roomC + '/enter');
    eq(r.status, 200, '나간 방 재입장 200');
    eq(r.data.entry.charged, true, '방 나가기 후 같은 방 재입장 → 차감');
    eq(r.data.entry.sameRoom, false, '나간 뒤에는 sameRoom 아님');
    eq(r.data.entry.points, 20, '재입장 후 잔액 20P');

    section('ON: 방 만들기 보상 · 일일 최대 횟수 제한 · 만든 방은 입장료 없음');
    const uE = client(base);
    r = await uE.req('POST', '/api/auth/local', { nickname: '방만들기회원' });
    uE.token = r.data.token; uE.user = r.data.user;
    eq((await uE.req('GET', '/api/points/me')).data.points, 20, 'uE 가입 보상 20P');
    await admin.req('POST', '/api/admin/points/adjust', { userId: uE.user.id, delta: 200, reason: '방 생성 테스트' });
    let exp = 220;
    for (let i = 1; i <= 4; i++) {
      r = await uE.req('POST', '/api/rooms', { title: '보상 테스트방 ' + i, cat: '동네수다', areaKey: 'cheonan-seobuk' });
      eq(r.status, 201, 'uE 방 ' + i + ' 생성');
      ok(r.data.reward, 'uE 방 ' + i + ' reward 포함');
      if (i <= 3) {
        eq(r.data.reward.awarded, 100, '방 ' + i + ' 생성 보상 100P');
        exp += 100;
        eq(r.data.reward.capped, false, '방 ' + i + ' capped false');
        eq(r.data.reward.points, exp, '방 ' + i + ' 생성 후 잔액 ' + exp);
      } else {
        eq(r.data.reward.awarded, 0, '방 4 생성 보상 0 (일일 한도 3회 초과)');
        eq(r.data.reward.capped, true, '방 4 capped true');
        eq(r.data.reward.points, exp, '방 4 생성 후 잔액 유지 ' + exp);
      }
      if (i === 4) {
        const lastRoomId = r.data.room.id;
        eq((await uE.req('GET', '/api/points/me')).data.activeRoomId, lastRoomId, '방 생성 → activeRoomId=새 방');
        eq((await uE.req('GET', '/api/points/me')).data.createRoomRewardUsedToday, 3, '오늘 방 만들기 보상 사용 3회');
        const freeEnter = await uE.req('POST', '/api/rooms/' + lastRoomId + '/enter');
        eq(freeEnter.status, 200, '방금 만든 방 입장 200');
        eq(freeEnter.data.entry.charged, false, '방금 만든 방은 입장료 없음');
        eq(freeEnter.data.entry.points, exp, '방금 만든 방 입장 후 잔액 유지');
      }
    }
    led = (await uE.req('GET', '/api/points/ledger')).data.ledger;
    eq(led.filter((x) => x.type === 'create_room').length, 3, 'create_room 원장 정확히 3건 (한도 초과 기록 없음)');
    eq((await uE.req('GET', '/api/points/me')).data.points, exp, 'uE 최종 잔액 ' + exp + 'P');

    section('ON: 관리자 설정 저장 · Secret Key 마스킹/보존/암호화');
    r = await admin.req('PUT', '/api/admin/points/settings', {
      tossMode: 'live', tossClientKey: 'test_ck_client_001', tossSecretKey: 'test_sk_secret_abcd1234',
      tossInappSkus: 'sku_points_1000, sku_points_3000\nsku_points_1000', pointsPerKrw: 2, entryCostPoints: 150
    });
    eq(r.status, 200, '토스 키·단가 저장 200');
    st = r.data.settings;
    eq(st.tossMode, 'live', 'tossMode live 저장');
    eq(st.tossClientKey, 'test_ck_client_001', 'Client Key 반환');
    eq(st.tossSecretKey, '', 'Secret Key 평문 반환 없음');
    eq(st.hasSecretKey, true, 'hasSecretKey true');
    eq(st.tossSecretKeyMasked, '••••1234', 'Secret Key 마스킹 ••••1234');
    ok(JSON.stringify(r.data).indexOf('test_sk_secret_abcd1234') === -1, '응답 어디에도 Secret Key 평문 없음');
    eq(st.tossReady, true, 'tossReady true');
    eq(JSON.stringify(st.tossInappSkuList), JSON.stringify(['sku_points_1000', 'sku_points_3000']), 'SKU 목록 저장·중복 제거');
    eq(st.pointsPerKrw, 2, 'pointsPerKrw 2 저장');
    eq(st.entryCostPoints, 150, 'entryCostPoints 150 저장');

    // 빈 값 / 마스킹 값 제출 시 기존 Secret Key 보존
    r = await admin.req('PUT', '/api/admin/points/settings', { tossClientKey: 'test_ck_client_002', tossSecretKey: '' });
    eq(r.data.settings.hasSecretKey, true, '빈 Secret 제출 → 기존 키 보존');
    eq(r.data.settings.tossSecretKeyMasked, '••••1234', '빈 Secret 제출 → 마스킹 그대로');
    eq(r.data.settings.tossClientKey, 'test_ck_client_002', 'Client Key 는 새 값으로 변경');
    r = await admin.req('PUT', '/api/admin/points/settings', { tossSecretKey: '••••1234' });
    eq(r.data.settings.hasSecretKey, true, '마스킹 값 제출 → 기존 키 보존');
    eq(r.data.settings.tossSecretKeyMasked, '••••1234', '마스킹 제출 → 마스킹 그대로');

    // 잘못된 값 거절
    r = await admin.req('PUT', '/api/admin/points/settings', { entryCostPoints: -10 });
    eq(r.status, 400, '음수 입장료 400');
    eq(r.data.error, 'invalid_field', '음수 입장료 invalid_field');
    r = await admin.req('PUT', '/api/admin/points/settings', { pointsPerKrw: 0 });
    eq(r.status, 400, '비율 0 400');
    r = await admin.req('PUT', '/api/admin/points/settings', { tossMode: 'unknown' });
    eq(r.status, 400, '잘못된 모드 400');

    // 초기화 → 다시 저장
    r = await admin.req('PUT', '/api/admin/points/settings', { clearSecretKey: true });
    eq(r.data.settings.hasSecretKey, false, 'clearSecretKey → Secret 삭제');
    eq(r.data.settings.tossSecretKeyMasked, '', '삭제 후 마스킹 빈 값');
    eq(r.data.settings.tossReady, false, '삭제 후 tossReady false');
    r = await admin.req('PUT', '/api/admin/points/settings', { tossSecretKey: 'test_sk_secret_abcd1234' });
    eq(r.data.settings.hasSecretKey, true, 'Secret 다시 저장');
    eq(r.data.settings.tossSecretKeyMasked, '••••1234', 'Secret 다시 저장 마스킹');

    section('ON: 토스 충전 prepare / confirm (가짜 토스 승인 서버)');
    // 키가 없는 상태에서 충전 거절 확인은 별도 임시 설정 없이 위 clearSecretKey 직후에 확인했어야 하므로 생략하지 않고
    // 잠시 키를 지워 확인한 뒤 복구한다
    await admin.req('PUT', '/api/admin/points/settings', { tossClientKey: '' });
    r = await uC.req('POST', '/api/points/charge/prepare', { amount: 1000 });
    eq(r.status, 503, '토스 키 미설정 → prepare 503');
    eq(r.data.error, 'toss_not_configured', 'prepare error=toss_not_configured');
    await admin.req('PUT', '/api/admin/points/settings', { tossClientKey: 'test_ck_client_002' });

    const cBefore = (await uC.req('GET', '/api/points/me')).data.points;
    r = await uC.req('POST', '/api/points/charge/prepare', { amount: 50 });
    eq(r.status, 400, '100원 미만 충전 400');
    eq(r.data.error, 'invalid_amount', 'invalid_amount');
    r = await uC.req('POST', '/api/points/charge/prepare', { amount: 1000 });
    eq(r.status, 200, '충전 prepare 200');
    eq(r.data.amount, 1000, 'prepare amount 1000');
    eq(r.data.points, 2000, '1원=2P → 1000원 = 2000P');
    eq(r.data.clientKey, 'test_ck_client_002', 'prepare clientKey 반환');
    eq(r.data.tossMode, 'live', 'prepare tossMode live');
    ok(/^DT[A-Z0-9]+$/.test(r.data.orderId), 'orderId 형식 DT…', r.data.orderId);
    const order1 = r.data.orderId;

    // 다른 사람은 남의 주문을 승인할 수 없다
    r = await uE.req('POST', '/api/points/charge/confirm', { paymentKey: 'pk_x', orderId: order1, amount: 1000 });
    eq(r.status, 404, '남의 주문 confirm → 404');
    // 금액 불일치
    r = await uC.req('POST', '/api/points/charge/confirm', { paymentKey: 'pk_x', orderId: order1, amount: 999 });
    eq(r.status, 400, '금액 불일치 confirm → 400');
    eq(r.data.error, 'amount_mismatch', 'amount_mismatch');
    // 정상 승인
    mock.state.mode = 'ok';
    r = await uC.req('POST', '/api/points/charge/confirm', { paymentKey: 'pk_test_001', orderId: order1, amount: 1000 });
    eq(r.status, 200, '충전 confirm 200');
    eq(r.data.ok, true, 'confirm ok');
    eq(r.data.alreadyConfirmed, false, '첫 승인 alreadyConfirmed false');
    eq(r.data.credited, 2000, 'credited 2000P');
    eq(r.data.points, cBefore + 2000, '충전 후 잔액 = 이전 + 2000P');
    eq(mock.state.last.url, '/v1/payments/confirm', '토스 승인 API 경로 /v1/payments/confirm');
    eq(mock.state.last.auth, 'Basic ' + Buffer.from('test_sk_secret_abcd1234:').toString('base64'), '토스 승인 Authorization Basic(secretKey:)');
    eq(mock.state.last.body.orderId, order1, '토스 승인 body.orderId');
    eq(mock.state.last.body.paymentKey, 'pk_test_001', '토스 승인 body.paymentKey');
    eq(mock.state.last.body.amount, 1000, '토스 승인 body.amount');
    led = (await uC.req('GET', '/api/points/ledger')).data.ledger;
    const chargeRows = led.filter((x) => x.type === 'charge');
    eq(chargeRows.length, 1, 'charge 원장 1건');
    eq(chargeRows[0].delta, 2000, 'charge 원장 delta +2000');
    eq(chargeRows[0].refId, order1, 'charge 원장 refId=orderId');
    // 멱등 — 같은 주문 다시 승인해도 포인트 중복 지급 없음
    const callsAfterFirst = mock.state.calls;
    r = await uC.req('POST', '/api/points/charge/confirm', { paymentKey: 'pk_test_001', orderId: order1, amount: 1000 });
    eq(r.status, 200, '같은 주문 재-confirm 200 (멱등)');
    eq(r.data.alreadyConfirmed, true, '재-confirm alreadyConfirmed true');
    eq(r.data.credited, 0, '재-confirm credited 0');
    eq(r.data.points, cBefore + 2000, '재-confirm 잔액 변화 없음');
    eq(mock.state.calls, callsAfterFirst, '이미 승인된 주문은 토스 API 를 다시 호출하지 않음');
    eq((await uC.req('GET', '/api/points/ledger')).data.ledger.filter((x) => x.type === 'charge').length, 1, 'charge 원장 여전히 1건');

    // 토스 승인 실패 → 포인트 미지급 → 같은 주문 재시도 성공
    r = await uC.req('POST', '/api/points/charge/prepare', { amount: 500 });
    const order2 = r.data.orderId;
    eq(r.data.points, 1000, '500원 → 1000P');
    mock.state.mode = 'fail';
    r = await uC.req('POST', '/api/points/charge/confirm', { paymentKey: 'pk_test_002', orderId: order2, amount: 500 });
    eq(r.status, 402, '토스 승인 거절 → 402');
    eq(r.data.error, 'payment_failed', 'payment_failed');
    eq((await uC.req('GET', '/api/points/me')).data.points, cBefore + 2000, '실패 시 포인트 변화 없음');
    mock.state.mode = 'amount_tamper';
    r = await uC.req('POST', '/api/points/charge/confirm', { paymentKey: 'pk_test_002', orderId: order2, amount: 500 });
    eq(r.status, 400, '토스 응답 금액 불일치 → 400');
    eq(r.data.error, 'amount_mismatch', '응답 금액 불일치 amount_mismatch');
    eq((await uC.req('GET', '/api/points/me')).data.points, cBefore + 2000, '금액 불일치 시 포인트 변화 없음');
    mock.state.mode = 'ok';
    r = await uC.req('POST', '/api/points/charge/confirm', { paymentKey: 'pk_test_002', orderId: order2, amount: 500 });
    eq(r.status, 200, '실패했던 주문 재시도 성공 200');
    eq(r.data.credited, 1000, '재시도 credited 1000P');
    eq(r.data.points, cBefore + 3000, '재시도 후 잔액 = 이전 + 3000P');
    // 영구 실패로 남는 주문 하나 (상태 기록 확인용)
    r = await uC.req('POST', '/api/points/charge/prepare', { amount: 300 });
    const order3 = r.data.orderId;
    mock.state.mode = 'fail';
    r = await uC.req('POST', '/api/points/charge/confirm', { paymentKey: 'pk_test_003', orderId: order3, amount: 300 });
    eq(r.status, 402, '실패 주문 confirm 402');
    eq((await uC.req('GET', '/api/points/me')).data.points, cBefore + 3000, '실패 주문은 포인트 미지급');
    mock.state.mode = 'ok';

    section('관리자 수동 지급/차감 검증 · 변동 이력 조회');
    r = await admin.req('POST', '/api/admin/points/adjust', { userId: '', delta: 10, reason: 'x' });
    eq(r.status, 400, '회원 미지정 400'); eq(r.data.error, 'user_required', 'user_required');
    r = await admin.req('POST', '/api/admin/points/adjust', { userId: uC.user.id, delta: 0, reason: 'x' });
    eq(r.status, 400, 'delta 0 → 400'); eq(r.data.error, 'invalid_delta', 'invalid_delta');
    r = await admin.req('POST', '/api/admin/points/adjust', { userId: uC.user.id, delta: 1.5, reason: 'x' });
    eq(r.status, 400, '소수 delta → 400');
    r = await admin.req('POST', '/api/admin/points/adjust', { userId: uC.user.id, delta: 10, reason: '   ' });
    eq(r.status, 400, '사유 없음 → 400'); eq(r.data.error, 'reason_required', 'reason_required');
    r = await admin.req('POST', '/api/admin/points/adjust', { userId: 'u_no_such', delta: 10, reason: 'x' });
    eq(r.status, 404, '없는 회원 404');
    const cNow = (await uC.req('GET', '/api/points/me')).data.points;
    r = await admin.req('POST', '/api/admin/points/adjust', { userId: uC.user.id, delta: -(cNow + 1), reason: '과도 차감' });
    eq(r.status, 400, '잔액보다 큰 차감 → 400'); eq(r.data.error, 'insufficient_points', 'insufficient_points');
    eq((await uC.req('GET', '/api/points/me')).data.points, cNow, '거절된 차감 후 잔액 유지');
    r = await admin.req('POST', '/api/admin/points/adjust', { userId: uC.user.id, delta: -100, reason: '환불 조정' });
    eq(r.status, 200, '수동 차감 100P 200');
    eq(r.data.points, cNow - 100, '차감 후 잔액');

    r = await admin.req('GET', '/api/admin/points/ledger?limit=200');
    eq(r.status, 200, '관리자 변동 이력 조회 200');
    ok(Array.isArray(r.data.ledger) && r.data.ledger.length >= 10, '원장 10건 이상', r.data.ledger.length);
    const types = new Set(r.data.ledger.map((x) => x.type));
    ['charge', 'room_entry', 'checkin', 'create_room', 'signup', 'admin'].forEach((t) => ok(types.has(t), '원장에 type=' + t + ' 포함'));
    const adminRow = r.data.ledger.filter((x) => x.type === 'admin' && x.delta === -100)[0];
    ok(adminRow && adminRow.nick === '포인트회원', '원장 행에 회원 닉네임 포함');
    ok(adminRow && 'email' in adminRow, '원장 행에 email 필드');
    ok(r.data.summary && r.data.summary.count >= 10, '원장 요약 summary 포함');
    eq(r.data.summary.paymentEnabled, true, '요약 paymentEnabled true');
    r = await admin.req('GET', '/api/admin/points/ledger?type=checkin');
    ok(r.data.ledger.length >= 1 && r.data.ledger.every((x) => x.type === 'checkin'), 'type=checkin 필터');
    r = await admin.req('GET', '/api/admin/points/ledger?q=' + encodeURIComponent('방만들기회원'));
    ok(r.data.ledger.length >= 4 && r.data.ledger.every((x) => x.nick === '방만들기회원'), '닉네임 검색 필터');
    r = await admin.req('GET', '/api/admin/points/ledger?userId=' + encodeURIComponent(uD.user.id));
    ok(r.data.ledger.length >= 1 && r.data.ledger.every((x) => x.userId === uD.user.id), 'userId 필터');
    r = await admin.req('GET', '/api/state-does-not-exist');
    eq(r.status, 404, '없는 API 404');

    section('마스터 토글 OFF 로 되돌리면 다시 완전 무료');
    r = await admin.req('PUT', '/api/admin/points/settings', { paymentEnabled: false });
    eq(r.status, 200, 'OFF 로 저장 200');
    eq(r.data.settings.paymentEnabled, false, 'paymentEnabled false');
    eq((await uC.req('GET', '/api/points/me')).data.paymentEnabled, false, 'points/me paymentEnabled false');
    const uF = client(base);
    r = await uF.req('POST', '/api/auth/local', { nickname: '재무료회원' });
    uF.token = r.data.token; uF.user = r.data.user;
    eq((await uF.req('GET', '/api/points/me')).data.points, 0, 'OFF 재전환: 신규 가입 보상 없음');
    r = await uF.req('POST', '/api/points/checkin');
    eq(r.status, 403, 'OFF 재전환: 출석체크 403');
    r = await uF.req('POST', '/api/rooms/' + roomA + '/enter');
    eq(r.status, 200, 'OFF 재전환: 방 입장 200');
    eq(r.data.entry.charged, false, 'OFF 재전환: 입장 차감 없음');
    eq((await uF.req('GET', '/api/points/me')).data.points, 0, 'OFF 재전환: 입장 후 포인트 0');
    r = await uF.req('POST', '/api/rooms', { title: '재무료 테스트방', cat: '동네수다', areaKey: 'cheonan-seobuk' });
    eq(r.status, 201, 'OFF 재전환: 방 만들기 201');
    ok(!('reward' in r.data), 'OFF 재전환: reward 필드 없음');
    eq((await uF.req('GET', '/api/points/ledger')).data.ledger.length, 0, 'OFF 재전환: 원장 0건');
    r = await uC.req('POST', '/api/points/charge/prepare', { amount: 1000 });
    eq(r.status, 403, 'OFF 재전환: 충전 prepare 403');
    eq(r.data.error, 'points_disabled', 'OFF 재전환: points_disabled');
    r = await admin.req('GET', '/api/admin/points/settings');
    eq(r.data.settings.hasSecretKey, true, 'OFF 여도 관리자 설정(토스 키)은 그대로 보존');

    section('서버 종료 후 DB 파일 검증 (마이그레이션 · 암호화 저장)');
    await stopServer(srv);
    const dbFile = path.join(dataDir, 'dongnetalk.sqlite');
    const post = await openDb(dbFile);
    const uCols = post.all('PRAGMA table_info(users)').map((x) => x.name);
    ['points', 'active_room_id', 'last_checkin_date'].forEach((c) => ok(uCols.indexOf(c) !== -1, 'users.' + c + ' 컬럼 생성됨'));
    const pCols = post.all('PRAGMA table_info(point_settings)').map((x) => x.name);
    ['payment_enabled', 'toss_mode', 'toss_client_key', 'toss_secret_key', 'toss_inapp_skus', 'points_per_krw', 'entry_cost_points', 'checkin_enabled', 'checkin_reward_points', 'create_room_enabled', 'create_room_reward_points', 'create_room_reward_daily_cap', 'signup_reward_points'].forEach((c) => ok(pCols.indexOf(c) !== -1, 'point_settings.' + c + ' 컬럼 존재'));
    const lCols = post.all('PRAGMA table_info(point_ledger)').map((x) => x.name);
    ['id', 'user_id', 'delta', 'balance_after', 'type', 'reason', 'room_id', 'ref_id', 'created_at'].forEach((c) => ok(lCols.indexOf(c) !== -1, 'point_ledger.' + c + ' 컬럼 존재'));
    const payCols = post.all('PRAGMA table_info(point_payments)').map((x) => x.name);
    ['id', 'order_id', 'user_id', 'payment_key', 'amount', 'points', 'status', 'provider', 'raw_status', 'created_at', 'updated_at'].forEach((c) => ok(payCols.indexOf(c) !== -1, 'point_payments.' + c + ' 컬럼 존재'));
    const ps = post.all('SELECT * FROM point_settings WHERE id = 1')[0];
    ok(ps, 'point_settings 단일 행 존재');
    eq(ps.payment_enabled, 0, 'DB 에 저장된 최종 payment_enabled = 0 (OFF)');
    eq(ps.entry_cost_points, 150, 'DB 에 저장된 entry_cost_points 150');
    eq(ps.points_per_krw, 2, 'DB 에 저장된 points_per_krw 2');
    eq(ps.toss_client_key, 'test_ck_client_002', 'DB 에 저장된 toss_client_key');
    ok(String(ps.toss_secret_key).indexOf('v1:') === 0, 'toss_secret_key 는 AES-256-GCM 암호문(v1:)으로 저장');
    ok(String(ps.toss_secret_key).indexOf('test_sk_secret') === -1, 'DB 파일에 Secret Key 평문 없음');
    const payStatuses = post.all('SELECT status FROM point_payments ORDER BY id');
    ok(payStatuses.some((x) => x.status === 'confirmed') && payStatuses.some((x) => x.status === 'failed'), 'point_payments 승인/실패 기록 남음');
    eq(post.all('SELECT COUNT(*) AS n FROM point_payments WHERE status = \'confirmed\'')[0].n, 2, 'confirmed 결제 2건 (중복 승인 없음)');
    eq(post.all('SELECT COUNT(*) AS n FROM point_payments WHERE status = \'failed\'')[0].n, 1, 'failed 결제 1건 기록');
    if (hasLegacyDb) {
      const uCount = post.all('SELECT COUNT(*) AS n FROM users')[0].n;
      ok(uCount >= legacyUsers, '기존 운영 DB 회원 데이터 보존 (' + legacyUsers + ' → ' + uCount + ')');
      const minPts = post.all('SELECT MIN(points) AS m FROM users')[0].m;
      eq(minPts, 0, '기존 회원 포인트는 0 에서 시작');
    }
    post.db.close();

    section('재기동 (마이그레이션 멱등성 · 설정 유지)');
    srv = await startServer(env);
    const admin2 = client(base);
    r = await admin2.req('POST', '/api/auth/local', { nickname: '재기동확인' });
    eq(r.status, 200, '재기동 후 가입·기동 정상');
    eq((await admin2.req('GET', '/api/health')).status, 200, '재기동 후 health 200');
    // 관리자 토큰은 세션 DB 에 남아 있으므로 그대로 유효하다
    r = await admin.req('GET', '/api/admin/points/settings');
    eq(r.status, 200, '재기동 후 기존 관리자 세션 유효');
    eq(r.data.settings.entryCostPoints, 150, '재기동 후 설정 유지 (entryCostPoints 150)');
    eq(r.data.settings.pointsPerKrw, 2, '재기동 후 설정 유지 (pointsPerKrw 2)');
    eq(r.data.settings.tossSecretKeyMasked, '••••1234', '재기동 후 Secret Key 마스킹 유지');
    eq(r.data.settings.paymentEnabled, false, '재기동 후에도 기본·최종 상태 OFF');
  } finally {
    await stopServer(srv);
    mock.server.close();
  }

  /* ── 결과 ─────────────────────────────────────────────────────── */
  console.log('\n══════════════════════════════════════════');
  console.log('통과 ' + pass + ' · 실패 ' + fail);
  if (fail) {
    console.log('\n실패 목록:');
    failures.forEach((f) => console.log(' - ' + f));
    process.exit(1);
  }
  console.log('모든 포인트·과금·관리자 토글 검증 통과 ✅');
  process.exit(0);
}

main().catch((e) => { console.error('\n테스트 실행 오류:', e); process.exit(1); });
