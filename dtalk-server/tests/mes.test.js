/* ═══════════════════════════════════════════════════════════════════════
   🎛️ 통합 관리(AppMES · /api/admin/mes/*) 자동 검증 (외부 의존성 없음)
   실행: node tests/mes.test.js   (저장소 루트 dtalk-server 에서, 또는 어디서든)
   · 정적 검사 — admin.html/admin.js/admin.css · server.js · lib/mes.js
   · 임시 DATA_DIR + 임시 PORT 로 실제 server.js 를 띄워 HTTP 로 검증
     - 비로그인 401 · 일반 회원 403 · 관리자 200 (overview · POST · PUT · DELETE)
     - mes_apps 초기 시드(7개 · 비서톡 포함) 값 일치 · 빈 테이블일 때만 시드 · 기존 DB 비서톡 1회 마이그레이션
     - 허용 목록 서비스 7개만 점검(SSRF: 쿼리·앱 URL 로 점검 대상이 바뀌지 않음) · 💬 비서톡 공개 상태(화이트리스트 필드)
     - 입력 검증(이름·분류·사용자 수·URL 스킴·길이·정렬)
     - CRUD 수명주기 · 감사 로그 · 재기동 후 영속성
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

async function startServer(env) {
  /* 실행 환경에 MES_SYNC_TOKEN 이 남아 있어도 테스트가 결정적으로 돌도록 지운다 */
  const baseEnv = Object.assign({}, process.env);
  delete baseEnv.MES_SYNC_TOKEN;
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
  const c = { token: '', user: null };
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
    let data = {}; try { data = text ? JSON.parse(text) : {}; } catch (e) { data = { _raw: text }; }
    return { status: r.status, data };
  };
  return c;
}

const EXPECTED_SEED = [
  { id: 'dongnetalk', name: '동네톡', category: 'home_app', version: 'v32 / APK v1.0.3', platform: '홈서버 · 토스 · Android', reviewStatus: '20261228-3 검토 중', usersCount: null, usersNote: '', serviceUrl: 'https://dtalk.apexscalping.com' },
  { id: 'gongsu-diary', name: '공수달력', category: 'toss_miniapp', version: '토스 v1.4.0 / APK v1.3.7', platform: '토스 · 홈서버 · Android', reviewStatus: 'v1.4.0 출시됨', usersCount: 45, usersNote: '2026-12-29 토스 콘솔 집계', serviceUrl: 'https://gongsu.apexscalping.com' },
  { id: 'fileview', name: '파일뷰', category: 'toss_miniapp', version: '토스 v1.1.1 / APK v1.1.1', platform: '토스 · 홈서버 · Android', reviewStatus: 'v1.1.1 출시됨', usersCount: 8, usersNote: '2026-12-25 토스 콘솔 집계', serviceUrl: 'https://filevew.apexscalping.com' },
  { id: 'wolgeuptong', name: '월급통', category: 'toss_miniapp', version: '토스 v1.0.5 / APK v1.0.5', platform: '토스 · 피클스토어 · Android', reviewStatus: 'v1.0.5 출시됨', usersCount: 7, usersNote: '2026-12-23 집계', serviceUrl: '' },
  { id: 'car-tablet', name: '차량용 태블릿', category: 'android', version: 'v0.15', platform: 'Android APK', reviewStatus: 'GitHub Release 배포', usersCount: null, usersNote: '', serviceUrl: 'https://github.com/jshi3352/time/releases' },
  { id: 'pwa-store', name: 'PWA 스토어', category: 'home_app', version: '준비 중', platform: '홈서버 3003 예정', reviewStatus: '백엔드 미설치', usersCount: null, usersNote: '', serviceUrl: 'https://pwastore.apexscalping.com' },
  { id: 'biseotalk', name: '비서톡', category: 'home_app', version: 'v3.0.0', platform: '홈서버 3007 · 웹', reviewStatus: '운영 중', usersCount: null, usersNote: '', serviceUrl: 'https://biseotalk.com' }
];
const EXPECTED_SERVICES = [
  { id: 'dtalk', port: 3001, url: 'https://dtalk.apexscalping.com/api/health' },
  { id: 'fileview', port: 3002, url: 'https://filevew.apexscalping.com/' },
  { id: 'gongsu', port: 3005, url: 'https://gongsu.apexscalping.com/' },
  { id: 'biseotalk', port: 3007, url: 'https://biseotalk.com/api/health', fallback: 'https://biseotalk.com/' },
  { id: 'deploy-agent', port: 3004, url: 'https://deploy.apexscalping.com/health', fallback: 'https://deploy.apexscalping.com/' },
  { id: 'browser-agent', port: 3006, url: 'https://browser.apexscalping.com/health', fallback: 'https://browser.apexscalping.com/' },
  { id: 'pwastore', port: 3003, url: 'https://pwastore.apexscalping.com/' }
];
const EXPECTED_CHANNELS = [
  'https://blog.naver.com/jshi5',
  'https://www.youtube.com/@4Kanything',
  'https://www.instagram.com/jang_seong_hwan4640/',
  'https://partners.coupang.com/',
  'https://apps-in-toss.toss.im/'
];

function allowedEndpoint(url) {
  for (const s of EXPECTED_SERVICES) {
    if (url === s.url || (s.fallback && url === s.fallback)) return true;
  }
  return false;
}

async function main() {
  /* ── 1) 정적 검사 ─────────────────────────────────────────────── */
  section('정적 검사 — 프론트엔드 · 서버 · 허용 목록');
  const adminHtml = fs.readFileSync(path.join(PUBLIC, 'admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(PUBLIC, 'admin.js'), 'utf8');
  const adminCss = fs.readFileSync(path.join(PUBLIC, 'admin.css'), 'utf8');
  const serverJs = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  const mesLib = fs.readFileSync(path.join(ROOT, 'lib', 'mes.js'), 'utf8');

  ok(adminHtml.includes('data-tab="mes"'), 'admin.html 사이드바 통합 관리 탭 data-tab="mes"');
  ok(adminHtml.includes('🎛️ 통합 관리'), 'admin.html 탭 라벨 🎛️ 통합 관리');
  ok(adminHtml.includes('id="panel-mes"') && adminHtml.includes('data-panel="mes"'), 'admin.html 패널 #panel-mes');
  ok(adminHtml.includes('id="mes-app-modal"') && adminHtml.includes('id="mes-f-name"'), 'admin.html 앱 추가·수정 모달');
  ok(adminHtml.includes('admin.js?v=20270102-1') && adminHtml.includes('admin.css?v=20270102-1'), 'admin.html 자산 버전 ?v=20270102-1');
  /* 🔑 AI API 키 발급 바로가기 — AppMES 탭 안 공식 링크 3곳(새 탭·noopener noreferrer) */
  const mesPanel = adminHtml.slice(adminHtml.indexOf('id="panel-mes"'), adminHtml.indexOf('id="panel-browser"'));
  ok(mesPanel.length > 0 && mesPanel.includes('id="mes-aikeys-card"') && mesPanel.includes('id="mes-aikeys"'), 'AppMES 패널 안에 🔑 AI API 키 발급 바로가기 섹션');
  ok(mesPanel.includes('🔑 AI API 키 발급 바로가기'), 'AI API 키 섹션 제목');
  ok(mesPanel.includes('href="https://aistudio.google.com/apikey" target="_blank" rel="noopener noreferrer"'), 'Gemini 공식 발급 링크(aistudio.google.com/apikey · 새 탭 · noopener noreferrer)');
  ok(mesPanel.includes('href="https://platform.openai.com/api-keys" target="_blank" rel="noopener noreferrer"'), 'OpenAI 공식 발급 링크(platform.openai.com/api-keys · 새 탭 · noopener noreferrer)');
  ok(mesPanel.includes('href="https://console.anthropic.com/settings/keys" target="_blank" rel="noopener noreferrer"'), 'Anthropic 공식 발급 링크(console.anthropic.com/settings/keys · 새 탭 · noopener noreferrer)');
  ok((mesPanel.match(/class="ad-mes-aikey-btn"/g) || []).length === 3 && (mesPanel.match(/발급하러 가기/g) || []).length === 3, '발급 버튼 3개 각각 "발급하러 가기 ↗"');
  ok(adminCss.includes('.ad-mes-aikey-grid{') && adminCss.includes('.ad-mes-aikey{') && adminCss.includes('.ad-mes-aikey-btn{') && adminCss.includes('.ad-mes-aikey-grid{grid-template-columns:minmax(0,1fr)}'), 'admin.css AI API 키 카드 스타일 · 모바일 1열');
  /* 💬 비서톡(biseotalk.com) 관리 카드 */
  ok(mesPanel.includes('id="mes-biseo-card"') && mesPanel.includes('id="mes-biseo"') && mesPanel.includes('id="mes-biseo-badge"'), 'AppMES 패널 안에 💬 비서톡 관리 카드');
  ok(mesPanel.includes('href="https://biseotalk.com" target="_blank" rel="noopener noreferrer">비서톡 열기 ↗'), '비서톡 열기 링크(새 탭 · noopener noreferrer)');
  ok(mesPanel.includes('href="https://biseotalk.com/admin.html" target="_blank" rel="noopener noreferrer">비서톡 관리자 열기 ↗'), '비서톡 관리자 열기 링크(새 탭 · noopener noreferrer)');
  ok(mesPanel.includes('href="https://biseotalk.com/guides/" target="_blank" rel="noopener noreferrer">가이드 허브 ↗'), '비서톡 가이드 허브 링크(새 탭 · noopener noreferrer)');
  ok(adminJs.includes('function mesRenderBiseo') && adminJs.includes('mesRenderBiseo();') && adminJs.includes('var b = MES_UI.data.biseotalk'), 'admin.js 비서톡 상태 렌더(mesRenderBiseo · overview.biseotalk)');
  ok(adminJs.includes('mesBiseoUptime') && adminJs.includes('pushEnabled') && adminJs.includes('<span>방 개수</span>') && adminJs.includes('<span>메시지 수</span>') && adminJs.includes('<span>푸시 알림</span>'), 'admin.js 비서톡 방·메시지·푸시·가동시간 표시');
  ok(adminCss.includes('.ad-mes-biseo-grid{') && adminCss.includes('.ad-mes-bstat{') && adminCss.includes('.ad-mes-biseo-fallback{') && adminCss.includes('.ad-mes-biseo-grid{grid-template-columns:repeat(2,minmax(0,1fr))'), 'admin.css 비서톡 카드 스타일 · 모바일 2열');
  const biseoLib = mesLib.slice(mesLib.indexOf('function fetchBiseotalkHealth'), mesLib.indexOf('/* ── GitHub 최근 커밋'));
  ok(biseoLib.length > 0 && !/authorization|bearer|token|secret|password/i.test(biseoLib), '비서톡 공개 상태 조회는 인증 헤더·토큰을 쓰지 않음');
  ok(!/BISEO[A-Z_]*(TOKEN|SECRET|PASSWORD)/.test(serverJs + mesLib), 'dtalk-server 에 비서톡 관리자 토큰·비밀값 없음');
  ok(serverJs.includes("'/api/admin/mes/sync-users'") && serverJs.includes('MES_SYNC_TOKEN'), 'server.js sync-users · MES_SYNC_TOKEN 인증');
  ok(serverJs.includes('crypto.timingSafeEqual(gb, eb)') && mesLib.includes('function validateSyncPayload'), 'timing-safe 토큰 비교 · 동기화 입력 검증');
  ok(adminJs.includes('mesShortTime') && adminJs.includes('tossSync'), 'admin.js 토스 자동 갱신 기준일 표시');
  ok(adminJs.includes("'/api/admin/mes/overview'") && adminJs.includes("'/api/admin/mes/apps/'"), 'admin.js MES API 호출');
  ok(adminJs.includes('function renderMes') && adminJs.includes('function mesOpenModal') && adminJs.includes('function mesSaveApp') && adminJs.includes('function mesDeleteApp'), 'admin.js MES 렌더·모달·저장·삭제 구현');
  ok(adminJs.includes('function mesSafeUrl') && adminJs.includes('esc(a.name)') && adminJs.includes('esc(a.note)') && adminJs.includes('esc(s.endpoint)'), 'admin.js 동적 문자열 esc() · URL 스킴 검사');
  ok(adminCss.includes('.ad-mes-kpis') && adminCss.includes('.ad-mes-svc-grid') && adminCss.includes('.ad-mes-app-grid') && adminCss.includes('@media (max-width:640px)'), 'admin.css AppMES 스타일 · 모바일 640px 대응');
  ok(serverJs.includes('CREATE TABLE IF NOT EXISTS mes_apps'), 'server.js mes_apps 테이블');
  ok(serverJs.includes('stats_json TEXT NOT NULL DEFAULT \'\''), 'mes_apps 스키마에 stats_json 컬럼');
  ok(serverJs.includes("ensureColumn('mes_apps', 'stats_json'"), 'server.js 기존 DB stats_json 자동 마이그레이션(ensureColumn)');
  ok(mesLib.includes('function validateStatsInput') && mesLib.includes('MES_STATS_KEYS') && mesLib.includes('function parseStatsRow'), 'lib/mes.js stats 검증·파싱 도우미');
  ok(adminJs.includes('function mesStatsHtml') && adminJs.includes('function mesDailyChart') && adminJs.includes('function mesInflowHtml') && adminJs.includes('function mesSplitBar'), 'admin.js 상세 통계 렌더 함수');
  ok(adminJs.includes('data-mes-act="stats"') && adminJs.includes('📊 ') && adminJs.includes("'통계 보기'") && adminJs.includes("'통계 닫기'"), 'admin.js 각 앱 카드 📊 통계 보기 토글 버튼');
  ok(adminJs.includes('ad-mes-spark') && adminJs.includes('ad-mes-sbar') && adminJs.includes('ad-mes-inflow') && adminJs.includes('ad-mes-rt-row'), 'admin.js 통계 패널 마크업(막대 차트 · 비율 바 · 유입 경로 · 리텐션)');
  ok(adminCss.includes('.ad-mes-stats{') && adminCss.includes('.ad-mes-spark{') && adminCss.includes('.ad-mes-sbar{') && adminCss.includes('.ad-mes-inflow{') && adminCss.includes('.ad-mes-rt-row{'), 'admin.css 상세 통계 스타일');
  ok(serverJs.includes("require('./lib/mes.js')"), 'server.js lib/mes.js 로드');
  ok(mesLib.includes("MES_HEALTH_TIMEOUT_MS = 4000"), '서비스 점검 4초 제한');
  ok(!/searchParams[^\n]*\n?[^\n]*probeOnce/.test(serverJs) && serverJs.includes('MES.checkAllServices()'), '허용 목록 점검만 사용(요청 URL 미사용)');

  const MES = require(path.join(ROOT, 'lib', 'mes.js'));
  eq(MES.MES_SEED_APPS.length, 7, '시드 앱 7개(기존 6 + 비서톡)');
  eq(MES.MES_SERVICES.length, 7, '허용 목록 서비스 7개(기존 6 + 비서톡)');
  eq(MES.MES_CHANNELS.length, 5, '운영 채널 5개');
  ok(MES.MES_BISEO && MES.MES_BISEO.url === 'https://biseotalk.com/api/health' && MES.MES_BISEO.adminUrl === 'https://biseotalk.com/admin.html' && MES.MES_BISEO.guideUrl === 'https://biseotalk.com/guides/', 'MES_BISEO 공개 상태 URL · 바로가기 URL 고정');
  ok(MES.MES_SERVICES.every((s) => /^https:\/\//.test(s.url) && allowedEndpoint(s.url)), '허용 목록 서비스 URL 전부 https 고정');
  ok(MES.MES_SERVICES.every((s) => !s.fallbackUrl || allowedEndpoint(s.fallbackUrl)), '폴백 URL 도 허용 목록 안');
  ok(MES.MES_CHANNELS.every((c) => EXPECTED_CHANNELS.indexOf(c.url) !== -1), '운영 채널 URL 5개 일치');

  section('stats 검증 단위 테스트 (validateStatsInput)');
  const sampleStats = {
    statsDate: '2026-12-30', avgAu7d: 6,
    os: { android: 34, ios: 4 }, gender: { male: 16, female: 22 },
    retention: { day1: 6, day2: 8, day4: 10, day7: 0, day12: 14 },
    dailyNew: [{ date: '2026-12-31', count: 3 }, { date: '2026-12-13', count: 2 }],
    inflow: { search: 2, allTab: 31, miniAppHome: 2, other: 6 }
  };
  let sv = MES.validateStatsInput(sampleStats, 'stats');
  ok(sv.errors.length === 0 && sv.value, '정상 stats 통과');
  eq(sv.value.statsDate, '2026-12-30', 'statsDate 보존');
  eq(sv.value.avgAu7d, 6, 'avgAu7d 보존');
  eq(sv.value.dailyNew[0].date, '2026-12-13', 'dailyNew 날짜 오름차순 정렬');
  eq(sv.value.os.android, 34, 'os.android 보존');
  eq(sv.value.inflow.allTab, 31, 'inflow.allTab 보존');
  sv = MES.validateStatsInput({ avgAu7d: 0.74, os: { android: 10 } }, 'stats');
  ok(sv.errors.length === 0 && sv.value.avgAu7d === 0.74 && sv.value.os.ios === 0, 'avgAu7d 소수 보존 · os 누락 키 0 채움');
  sv = MES.validateStatsInput(null, 'stats');
  ok(sv.errors.length === 0 && sv.value === null, 'stats null → 지우기 허용');
  const badCases = [
    ['배열', [], 'stats'],
    ['문자열', 'x', 'stats'],
    ['허용 외 키', Object.assign({}, sampleStats, { evil: 1 }), 'stats.evil'],
    ['statsDate 형식', Object.assign({}, sampleStats, { statsDate: '2026/12/30' }), 'stats.statsDate'],
    ['statsDate 존재하지 않는 날짜', Object.assign({}, sampleStats, { statsDate: '2026-02-31' }), 'stats.statsDate'],
    ['avgAu7d 문자열', Object.assign({}, sampleStats, { avgAu7d: '6' }), 'stats.avgAu7d'],
    ['avgAu7d 음수', Object.assign({}, sampleStats, { avgAu7d: -1 }), 'stats.avgAu7d'],
    ['os 허용 외 키', Object.assign({}, sampleStats, { os: { android: 1, ios: 1, web: 1 } }), 'stats.os.web'],
    ['os 음수', Object.assign({}, sampleStats, { os: { android: -1, ios: 0 } }), 'stats.os.android'],
    ['os 소수', Object.assign({}, sampleStats, { os: { android: 1.5, ios: 0 } }), 'stats.os.android'],
    ['gender 허용 외 키', Object.assign({}, sampleStats, { gender: { male: 1, female: 1, other: 1 } }), 'stats.gender.other'],
    ['retention 101', Object.assign({}, sampleStats, { retention: { day1: 101, day2: null, day4: null, day7: null, day12: null } }), 'stats.retention.day1'],
    ['retention 허용 외 키', Object.assign({}, sampleStats, { retention: { day1: 1, day3: 5 } }), 'stats.retention.day3'],
    ['dailyNew 비배열', Object.assign({}, sampleStats, { dailyNew: 'x' }), 'stats.dailyNew'],
    ['dailyNew 중복 날짜', Object.assign({}, sampleStats, { dailyNew: [{ date: '2026-12-30', count: 1 }, { date: '2026-12-30', count: 2 }] }), 'stats.dailyNew[1].date'],
    ['dailyNew 잘못된 날짜', Object.assign({}, sampleStats, { dailyNew: [{ date: '12-30', count: 1 }] }), 'stats.dailyNew[0].date'],
    ['dailyNew 음수 count', Object.assign({}, sampleStats, { dailyNew: [{ date: '2026-12-30', count: -1 }] }), 'stats.dailyNew[0].count'],
    ['dailyNew 허용 외 키', Object.assign({}, sampleStats, { dailyNew: [{ date: '2026-12-30', count: 1, x: 1 }] }), 'stats.dailyNew[0].x'],
    ['dailyNew 32개', Object.assign({}, sampleStats, { dailyNew: Array.from({ length: 32 }, (_, i) => ({ date: '2026-12-' + String((i % 28) + 1).padStart(2, '0') + '', count: i })) }), 'stats.dailyNew'],
    ['inflow 허용 외 키', Object.assign({}, sampleStats, { inflow: { search: 1, ads: 2 } }), 'stats.inflow.ads'],
    ['inflow 음수', Object.assign({}, sampleStats, { inflow: { search: -1 } }), 'stats.inflow.search']
  ];
  badCases.forEach(([label, input, field]) => {
    const r = MES.validateStatsInput(input, 'stats');
    ok(r.errors.length > 0 && r.value === null && r.errors[0].field === field, 'stats 검증 오류 — ' + label + ' → ' + field, r.errors[0]);
  });

  /* ── 2) 테스트 서버 준비 ──────────────────────────────────────── */
  section('테스트 서버 기동');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dtalk-mes-test-'));
  const dataDir = path.join(tmpDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const port = await freePort();
  const env = { PORT: String(port), DATA_DIR: dataDir, NODE_ENV: 'production' };
  let srv = await startServer(env);
  const base = srv.base;
  console.log('테스트 서버: ' + base + ' · DATA_DIR=' + dataDir);

  let admin, member, anon;
  let createdId = '', minimalId = '';

  try {
    admin = client(base); member = client(base); anon = client(base);
    const code = fs.readFileSync(path.join(dataDir, 'admin-code.txt'), 'utf8').trim();

    section('권한 — 비로그인 401 · 일반 회원 403');
    eq((await anon.req('GET', '/api/admin/mes/overview')).status, 401, '비로그인 GET overview → 401');
    eq((await anon.req('POST', '/api/admin/mes/apps', { name: 'x' })).status, 401, '비로그인 POST apps → 401');
    eq((await anon.req('PUT', '/api/admin/mes/apps/dongnetalk', { version: 'hack' })).status, 401, '비로그인 PUT app → 401');
    eq((await anon.req('DELETE', '/api/admin/mes/apps/dongnetalk')).status, 401, '비로그인 DELETE app → 401');

    let r = await member.req('POST', '/api/auth/local', { nickname: '통합관리회원', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '일반 회원 로컬 가입');
    member.token = r.data.token; member.user = r.data.user;
    eq((await member.req('GET', '/api/admin/mes/overview')).status, 403, '일반 회원 GET overview → 403');
    eq((await member.req('POST', '/api/admin/mes/apps', { name: 'x' })).status, 403, '일반 회원 POST apps → 403');
    eq((await member.req('PUT', '/api/admin/mes/apps/dongnetalk', { version: 'hack' })).status, 403, '일반 회원 PUT app → 403');
    eq((await member.req('DELETE', '/api/admin/mes/apps/dongnetalk')).status, 403, '일반 회원 DELETE app → 403');

    r = await admin.req('POST', '/api/auth/local', { nickname: '통합관리자', areaKey: 'cheonan-seobuk' });
    eq(r.status, 200, '관리자 로컬 가입');
    admin.token = r.data.token; admin.user = r.data.user;
    r = await admin.req('POST', '/api/admin/bootstrap', { code });
    eq(r.status, 200, '관리자 코드로 승격');
    eq(r.data.user && r.data.user.role, 'admin', '관리자 role 확인');

    section('관리자 overview — 시드 7개 · 서비스 7개 · GitHub · 채널 5개');
    r = await admin.req('GET', '/api/admin/mes/overview');
    eq(r.status, 200, '관리자 GET overview 200');
    const overview = r.data;
    ok(Array.isArray(overview.apps), 'apps 배열');
    eq(overview.apps.length, 7, '시드 앱 7개');
    EXPECTED_SEED.forEach((exp, i) => {
      const a = overview.apps[i] || {};
      eq(a.id, exp.id, '시드[' + i + '] id=' + exp.id);
      eq(a.name, exp.name, '시드[' + i + '] 이름=' + exp.name);
      eq(a.category, exp.category, '시드[' + i + '] 분류=' + exp.category);
      eq(a.version, exp.version, '시드[' + i + '] 버전=' + exp.version);
      eq(a.platform, exp.platform, '시드[' + i + '] 플랫폼=' + exp.platform);
      eq(a.reviewStatus, exp.reviewStatus, '시드[' + i + '] 심사상태=' + exp.reviewStatus);
      eq(a.usersCount, exp.usersCount, '시드[' + i + '] 사용자수=' + JSON.stringify(exp.usersCount));
      eq(a.usersNote, exp.usersNote, '시드[' + i + '] 집계기준=' + exp.usersNote);
      eq(a.serviceUrl, exp.serviceUrl, '시드[' + i + '] 서비스URL=' + exp.serviceUrl);
      eq(a.repoUrl, '', '시드[' + i + '] repoUrl 빈 값');
      eq(a.note, '', '시드[' + i + '] note 빈 값');
      ok(typeof a.sortOrder === 'number' && a.sortOrder === i + 1, '시드[' + i + '] sortOrder=' + (i + 1));
      ok(Number(a.updatedAt) > 0, '시드[' + i + '] updatedAt 기록');
    });
    const tossUsers = overview.apps.filter((a) => a.category === 'toss_miniapp' && a.usersCount !== null).reduce((s, a) => s + a.usersCount, 0);
    eq(tossUsers, 60, '토스 사용자 합계(실제 집계) 45+8+7=60');

    ok(Array.isArray(overview.services), 'services 배열');
    eq(overview.services.length, 7, '허용 목록 서비스 7개만 반환');
    EXPECTED_SERVICES.forEach((exp, i) => {
      const s = overview.services[i] || {};
      eq(s.id, exp.id, '서비스[' + i + '] id=' + exp.id);
      eq(s.port, exp.port, '서비스[' + i + '] port=' + exp.port);
      ok(allowedEndpoint(s.endpoint), '서비스[' + i + '] endpoint 허용 목록 안 (' + s.endpoint + ')');
      ok(['ok', 'error', 'down'].indexOf(s.state) !== -1, '서비스[' + i + '] state 허용값 (' + s.state + ')');
      eq(typeof s.ok, 'boolean', '서비스[' + i + '] ok boolean');
      ok(Number.isInteger(s.latencyMs) && s.latencyMs >= 0, '서비스[' + i + '] latencyMs 정수 ms');
      ok(/^https:\/\//.test(s.link || ''), '서비스[' + i + '] 바로가기 https');
      if (s.state === 'ok') ok(s.status >= 200 && s.status < 400, '서비스[' + i + '] 정상 상태 HTTP ' + s.status);
      else if (s.state === 'error') ok(s.status >= 400, '서비스[' + i + '] 장애 상태 HTTP ' + s.status);
      else eq(s.status, null, '서비스[' + i + '] 응답없음 status null');
    });
    const dTalkSvc = overview.services.filter((s) => s.id === 'dtalk')[0] || {};
    eq(dTalkSvc.endpoint, 'https://dtalk.apexscalping.com/api/health', 'dtalk 은 /api/health 점검');
    const pwSvc = overview.services.filter((s) => s.id === 'pwastore')[0] || {};
    ok(String(pwSvc.hint || '').includes('백엔드 미설치'), 'pwastore 준비 중 안내 문구');
    console.log('  · 실시간 서비스 상태: ' + overview.services.map((s) => s.id + '=' + s.state + (s.status ? '(' + s.status + ',' + s.latencyMs + 'ms)' : '(' + s.error + ')')).join(' , '));

    ok(overview.github && overview.github.repo === 'jshi3352/time', 'github repo=jshi3352/time');
    ok(Array.isArray(overview.github.commits), 'github.commits 배열');
    if (overview.github.ok) {
      ok(overview.github.commits.length > 0 && overview.github.commits.length <= 5, 'github 최근 커밋 1~5건');
      const c0 = overview.github.commits[0];
      if (c0) {
        ok(/^[0-9a-f]{40}$/.test(c0.sha) && c0.shortSha === c0.sha.slice(0, 7), 'github 커밋 shortSha 7자');
        ok(typeof c0.message === 'string' && c0.message.length > 0, 'github 커밋 메시지');
        ok(/^https:\/\/github\.com\//.test(c0.url), 'github 커밋 링크 https');
      }
    } else {
      ok(['rate_limited', 'http_error', 'timeout', 'unavailable', 'bad_response'].indexOf(overview.github.error) !== -1, 'github 실패 시 graceful error 코드 (' + overview.github.error + ')');
    }
    ok(Array.isArray(overview.channels) && overview.channels.length === 5, '운영 채널 5개');
    ok(overview.channels.every((c, i) => c.url === EXPECTED_CHANNELS[i]), '운영 채널 URL 일치');
    ok(Number(overview.checkedAt) > 0 && Math.abs(Date.now() - overview.checkedAt) < 30000, 'checkedAt 최근 시각');

    /* 💬 비서톡 공개 상태 — 서버가 https://biseotalk.com/api/health 를 대신 조회(화이트리스트 필드만) */
    const bs = overview.biseotalk || {};
    ok(bs.id === 'biseotalk' && bs.endpoint === 'https://biseotalk.com/api/health', 'overview.biseotalk — id·공개 엔드포인트');
    ok(bs.siteUrl === 'https://biseotalk.com' && bs.adminUrl === 'https://biseotalk.com/admin.html' && bs.guideUrl === 'https://biseotalk.com/guides/', 'overview.biseotalk — 바로가기 URL 3개');
    ok(['ok', 'error', 'down'].indexOf(bs.state) !== -1, 'overview.biseotalk.state 허용값 (' + bs.state + ')');
    ok(typeof bs.ok === 'boolean' && Number.isInteger(bs.latencyMs) && bs.latencyMs >= 0, 'overview.biseotalk ok·latencyMs');
    if (bs.state === 'ok') {
      eq(bs.status, 200, '비서톡 공개 상태 HTTP 200');
      ok(typeof bs.version === 'string' && bs.version.length > 0, '비서톡 버전 문자열 (' + bs.version + ')');
      ok(bs.rooms === null || (Number.isInteger(bs.rooms) && bs.rooms >= 0), '비서톡 rooms 정수 또는 null (' + bs.rooms + ')');
      ok(bs.messages === null || (Number.isInteger(bs.messages) && bs.messages >= 0), '비서톡 messages 정수 또는 null (' + bs.messages + ')');
      ok(bs.pushEnabled === null || typeof bs.pushEnabled === 'boolean', '비서톡 pushEnabled 불리언 또는 null (' + bs.pushEnabled + ')');
      ok(bs.uptimeSec === null || (Number.isInteger(bs.uptimeSec) && bs.uptimeSec >= 0), '비서톡 uptimeSec 정수 또는 null');
      ok(Object.keys(bs).every((k) => ['id','name','port','endpoint','siteUrl','adminUrl','guideUrl','state','ok','status','latencyMs','error','cached','version','rooms','messages','pushEnabled','uptimeSec'].indexOf(k) !== -1), 'overview.biseotalk 응답은 화이트리스트 필드만');
    } else {
      ok(['timeout', 'unavailable', 'http_', 'bad_response'].some((p) => String(bs.error || '').indexOf(p) === 0), '비서톡 실패 시 안전한 error 코드 (' + bs.error + ')');
    }
    console.log('  · 비서톡 공개 상태: ' + bs.state + ' HTTP ' + bs.status + ' · v' + bs.version + ' · rooms=' + bs.rooms + ' · messages=' + bs.messages + ' · pushEnabled=' + bs.pushEnabled);
    ok(overview.services.some((s) => s.id === 'biseotalk' && s.port === 3007 && s.endpoint === 'https://biseotalk.com/api/health'), '서비스 점검 목록에 비서톡(:3007 · 공개 /api/health) 포함');

    section('SSRF 방지 — 쿼리·앱 URL 로 점검 대상이 바뀌지 않음');
    r = await admin.req('GET', '/api/admin/mes/overview?url=http://127.0.0.1:1/&target=http://169.254.169.254/latest/meta-data/&refresh=1');
    eq(r.status, 200, '쿼리 붙은 overview 200');
    eq(r.data.services.length, 7, '쿼리와 무관하게 서비스 7개');
    ok(r.data.services.every((s) => allowedEndpoint(s.endpoint)), '쿼리와 무관하게 endpoint 허용 목록 안');
    ok(!r.data.services.some((s) => /127\.0\.0\.1|169\.254/.test(s.endpoint)), '요청·메타데이터 주소로 점검하지 않음');

    section('POST 입력 검증');
    let bad = await admin.req('POST', '/api/admin/mes/apps', {});
    eq(bad.status, 400, '빈 body POST → 400'); eq(bad.data.field, 'name', '빈 이름 field=name');
    bad = await admin.req('POST', '/api/admin/mes/apps', { name: '   ' });
    eq(bad.status, 400, '공백 이름 POST → 400');
    bad = await admin.req('POST', '/api/admin/mes/apps', { name: '가'.repeat(61) });
    eq(bad.status, 400, '이름 61자 POST → 400'); eq(bad.data.field, 'name', '긴 이름 field=name');
    bad = await admin.req('POST', '/api/admin/mes/apps', { name: 'x', category: 'evil' });
    eq(bad.status, 400, '허용 외 분류 → 400'); eq(bad.data.field, 'category', '분류 field=category');
    bad = await admin.req('POST', '/api/admin/mes/apps', { name: 'x', version: 'v'.repeat(61) });
    eq(bad.status, 400, '버전 61자 → 400'); eq(bad.data.field, 'version', '버전 field=version');
    bad = await admin.req('POST', '/api/admin/mes/apps', { name: 'x', service_url: 'javascript:alert(1)' });
    eq(bad.status, 400, 'javascript: URL → 400'); eq(bad.data.field, 'service_url', 'service_url field');
    bad = await admin.req('POST', '/api/admin/mes/apps', { name: 'x', repo_url: 'data:text/html,hi' });
    eq(bad.status, 400, 'data: URL → 400'); eq(bad.data.field, 'repo_url', 'repo_url field');
    bad = await admin.req('POST', '/api/admin/mes/apps', { name: 'x', service_url: 'http://a b.com' });
    eq(bad.status, 400, '공백 포함 URL → 400');
    bad = await admin.req('POST', '/api/admin/mes/apps', { name: 'x', service_url: 'ftp://example.com' });
    eq(bad.status, 400, 'ftp URL → 400');
    bad = await admin.req('POST', '/api/admin/mes/apps', { name: 'x', users_count: -1 });
    eq(bad.status, 400, '음수 users_count → 400'); eq(bad.data.field, 'users_count', 'users_count field');
    bad = await admin.req('POST', '/api/admin/mes/apps', { name: 'x', users_count: 1.5 });
    eq(bad.status, 400, '소수 users_count → 400');
    bad = await admin.req('POST', '/api/admin/mes/apps', { name: 'x', users_count: 'abc' });
    eq(bad.status, 400, '문자 users_count → 400');
    bad = await admin.req('POST', '/api/admin/mes/apps', { name: 'x', sort_order: -1 });
    eq(bad.status, 400, '음수 sort_order → 400'); eq(bad.data.field, 'sort_order', 'sort_order field');
    r = await admin.req('GET', '/api/admin/mes/overview');
    eq(r.data.apps.length, 7, '잘못된 POST 후에도 앱 7개 유지');

    section('POST 생성 · PUT 수정 · DELETE 삭제');
    r = await admin.req('POST', '/api/admin/mes/apps', {
      name: '  테스트 앱  ', category: 'other', version: ' v0.1 ', platform: '웹', review_status: '검토 중',
      users_count: 12, users_note: '2026-12-30 테스트', service_url: 'http://169.254.169.254/latest/meta-data/',
      repo_url: 'https://github.com/jshi3352/time', note: '메모 <b>x</b>', sort_order: 9
    });
    eq(r.status, 201, 'POST 앱 생성 → 201');
    const created = r.data.app || {};
    createdId = created.id || '';
    ok(/^app_[0-9a-f]{12}$/.test(createdId), '생성 id 형식 app_<hex12> (' + createdId + ')');
    eq(created.name, '테스트 앱', '이름 trim 저장');
    eq(created.category, 'other', '분류 저장');
    eq(created.version, 'v0.1', '버전 trim 저장');
    eq(created.usersCount, 12, 'usersCount 12 저장');
    eq(created.usersNote, '2026-12-30 테스트', 'usersNote 저장');
    eq(created.serviceUrl, 'http://169.254.169.254/latest/meta-data/', 'serviceUrl 메타데이터로만 저장');
    eq(created.repoUrl, 'https://github.com/jshi3352/time', 'repoUrl 저장');
    eq(created.note, '메모 <b>x</b>', 'note 원문 저장(이스케이프는 프론트 책임)');
    eq(created.sortOrder, 9, 'sortOrder 9 저장');
    ok(Number(created.updatedAt) > 0, 'updatedAt 기록');

    r = await admin.req('GET', '/api/admin/mes/overview');
    eq(r.data.apps.length, 8, '생성 후 overview 앱 8개');
    ok(r.data.apps.some((a) => a.id === createdId), '생성 앱 목록에 포함');
    eq(r.data.services.length, 7, '앱 추가와 무관하게 점검 서비스 7개');
    ok(r.data.services.every((s) => allowedEndpoint(s.endpoint)), '앱 service_url 은 점검 대상이 되지 않음(SSRF)');

    r = await admin.req('POST', '/api/admin/mes/apps', { name: '최소 앱' });
    eq(r.status, 201, '최소 body POST → 201');
    const minimal = r.data.app || {};
    minimalId = minimal.id || '';
    eq(minimal.category, 'home_app', '기본 분류 home_app');
    eq(minimal.version, '', '기본 버전 빈 값');
    eq(minimal.usersCount, null, '기본 usersCount null');
    eq(minimal.serviceUrl, '', '기본 serviceUrl 빈 값');
    eq(minimal.sortOrder, 10, 'sortOrder 자동 10 (최대 9 + 1)');

    section('PUT — 부분 수정 · 검증 · 404');
    r = await admin.req('PUT', '/api/admin/mes/apps/' + createdId, { version: 'v0.2', review_status: '출시됨', users_count: null, note: '수정 메모' });
    eq(r.status, 200, 'PUT 수정 → 200');
    eq(r.data.app && r.data.app.version, 'v0.2', 'version 수정');
    eq(r.data.app && r.data.app.reviewStatus, '출시됨', 'reviewStatus 수정');
    eq(r.data.app && r.data.app.usersCount, null, 'usersCount null 로 비움');
    eq(r.data.app && r.data.app.note, '수정 메모', 'note 수정');
    eq(r.data.app && r.data.app.name, '테스트 앱', '보내지 않은 name 유지');
    eq(r.data.app && r.data.app.platform, '웹', '보내지 않은 platform 유지');

    r = await admin.req('PUT', '/api/admin/mes/apps/wolgeuptong', { users_count: 50, users_note: '2026-12-30 집계' });
    eq(r.status, 200, 'PUT 시드 앱 수정 → 200');
    eq(r.data.app.usersCount, 50, '월급통 usersCount 50');
    eq(r.data.app.name, '월급통', '월급통 이름 유지');

    bad = await admin.req('PUT', '/api/admin/mes/apps/wolgeuptong', { service_url: 'javascript:alert(1)' });
    eq(bad.status, 400, 'PUT 잘못된 URL → 400');
    r = await admin.req('GET', '/api/admin/mes/overview');
    const wolt = r.data.apps.filter((a) => a.id === 'wolgeuptong')[0] || {};
    eq(wolt.serviceUrl, '', '검증 실패 시 기존 값 유지');

    bad = await admin.req('PUT', '/api/admin/mes/apps/wolgeuptong', {});
    eq(bad.status, 400, '빈 body PUT → 400'); eq(bad.data.error, 'no_fields', '빈 PUT error=no_fields');
    bad = await admin.req('PUT', '/api/admin/mes/apps/no-such-id', { version: 'x' });
    eq(bad.status, 404, '없는 id PUT → 404');

    r = await admin.req('PUT', '/api/admin/mes/apps/' + minimalId, { id: 'hacked', name: '최소 앱 수정' });
    eq(r.status, 200, 'id 변경 시도 PUT 200(무시)');
    eq(r.data.app.id, minimalId, 'id 는 바뀌지 않음');
    eq(r.data.app.name, '최소 앱 수정', '허용 필드 name 은 수정됨');

    section('DELETE · 감사 로그 · 재기동 영속성');
    r = await admin.req('DELETE', '/api/admin/mes/apps/' + createdId);
    eq(r.status, 200, 'DELETE → 200');
    eq(r.data.ok, true, 'DELETE ok=true');
    eq(r.data.deleted, createdId, 'DELETE deleted=id');
    eq((await admin.req('DELETE', '/api/admin/mes/apps/' + createdId)).status, 404, '이미 삭제된 id DELETE → 404');
    r = await admin.req('GET', '/api/admin/mes/overview');
    eq(r.data.apps.length, 8, '삭제 후 앱 8개(시드 7 + 최소 앱)');
    ok(!r.data.apps.some((a) => a.id === createdId), '삭제된 앱 목록에서 제거');

    r = await admin.req('GET', '/api/admin/audit-logs?limit=50');
    eq(r.status, 200, '감사 로그 조회 200');
    const acts = (r.data.logs || []).map((l) => l.action);
    ok(acts.indexOf('mes_app_created') !== -1, '감사 로그 mes_app_created 기록');
    ok(acts.indexOf('mes_app_updated') !== -1, '감사 로그 mes_app_updated 기록');
    ok(acts.indexOf('mes_app_deleted') !== -1, '감사 로그 mes_app_deleted 기록');

    section('sync-users — 토큰 미설정 서버 기본 거부 · 관리자 세션 허용');
    const anyTok = client(base); anyTok.token = 'not-configured-token-123';
    r = await anyTok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: 46, usersNote: 'x' }] });
    eq(r.status, 503, 'MES_SYNC_TOKEN 미설정 + Bearer → 503');
    eq(r.data.error, 'sync_token_not_configured', '미설정 error=sync_token_not_configured');
    eq((await anon.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: 46, usersNote: 'x' }] })).status, 401, '무인증 sync-users → 401');
    eq((await member.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: 46, usersNote: 'x' }] })).status, 403, '일반 회원 sync-users → 403');
    r = await admin.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'fileview', usersCount: 10, usersNote: '2026-12-30 토스 콘솔 집계', reviewStatus: '20261222-5 현재 출시됨' }], statsDate: '2026-12-30' });
    eq(r.status, 200, '관리자 세션 sync-users → 200');
    eq(r.data.via, 'admin', '관리자 세션 via=admin');
    eq(r.data.updated, 1, '관리자 세션 updated=1');
    eq(r.data.changed, 1, '관리자 세션 changed=1');
    eq(r.data.apps && r.data.apps[0] && r.data.apps[0].usersCount, 10, 'fileview 10명 반영');
    eq(r.data.apps && r.data.apps[0] && r.data.apps[0].reviewStatus, '20261222-5 현재 출시됨', 'fileview reviewStatus 반영');
    eq(r.data.statsDate, '2026-12-30', 'statsDate 반환');

    section('sync-users — MES_SYNC_TOKEN 설정 후 토큰 동기화 · 검증 · autoCreate');
    await stopServer(srv);
    const syncToken = 'test-sync-token-0123456789abcdef';
    const envTok = Object.assign({}, env, { MES_SYNC_TOKEN: syncToken });
    srv = await startServer(envTok);
    const tok = client(base); tok.token = syncToken;
    eq((await anon.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: 46, usersNote: 'x' }] })).status, 401, '토큰 설정 후 무인증 → 401');
    const badTok = client(base); badTok.token = 'wrong-' + syncToken;
    r = await badTok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: 46, usersNote: 'x' }] });
    eq(r.status, 401, '잘못된 토큰 → 401');
    eq(r.data.error, 'invalid_sync_token', '잘못된 토큰 error=invalid_sync_token');
    const shortTok = client(base); shortTok.token = syncToken.slice(0, 8);
    eq((await shortTok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: 46, usersNote: 'x' }] })).status, 401, '길이 다른 토큰 → 401');

    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: 'abc', usersNote: 'x' }] });
    eq(r.status, 400, '문자열 usersCount → 400'); eq(r.data.field, 'apps[0].usersCount', '문자 usersCount field=apps[0].usersCount');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: -3, usersNote: 'x' }] });
    eq(r.status, 400, '음수 usersCount → 400');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: 1.5, usersNote: 'x' }] });
    eq(r.status, 400, '소수 usersCount → 400');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersNote: 'x' }] });
    eq(r.status, 400, 'usersCount 누락 → 400');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'bad id!', usersCount: 1, usersNote: 'x' }] });
    eq(r.status, 400, '허용 외 id 문자 → 400'); eq(r.data.field, 'apps[0].id', '잘못된 id field=apps[0].id');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: 1, usersNote: 'x'.repeat(121) }] });
    eq(r.status, 400, 'usersNote 121자 → 400');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: 1, usersNote: 'x', reviewStatus: 'r'.repeat(101) }] });
    eq(r.status, 400, 'reviewStatus 101자 → 400');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: 'nope' });
    eq(r.status, 400, 'apps 비배열 → 400');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [] });
    eq(r.status, 400, 'apps 빈 배열 → 400');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: 46, usersNote: 'x' }], statsDate: '2026/12/30' });
    eq(r.status, 400, '잘못된 statsDate → 400');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'gongsu-diary', usersCount: 46, usersNote: 'x' }, { id: 'gongsu-diary', usersCount: 47, usersNote: 'y' }] });
    eq(r.status, 400, '중복 id → 400');

    r = await tok.req('POST', '/api/admin/mes/sync-users', {
      apps: [
        { id: 'gongsu-diary', usersCount: 46, usersNote: '2026-12-30 토스 콘솔 집계', reviewStatus: '20261222-16 현재 출시됨' },
        { id: 'fileview', usersCount: 10, usersNote: '2026-12-30 토스 콘솔 집계', reviewStatus: '20261222-5 현재 출시됨' },
        { id: 'dongnetalk', usersCount: null, usersNote: '', reviewStatus: '20261228-3 검토 중' },
        { id: 'no-such-app', usersCount: 5, usersNote: 'x' }
      ],
      statsDate: '2026-12-30'
    });
    eq(r.status, 200, '토큰 정상 동기화 → 200');
    eq(r.data.via, 'token', 'via=token');
    eq(r.data.updated, 1, 'updated=1 (공수달력만 변경)');
    eq(r.data.unchanged, 2, 'unchanged=2 (파일뷰·동네톡 동일)');
    eq(r.data.created, 0, 'autoCreate 없음 → created 0');
    ok(Array.isArray(r.data.skipped) && r.data.skipped.length === 1 && r.data.skipped[0].id === 'no-such-app' && r.data.skipped[0].reason === 'not_found', '없는 id → skipped(not_found)');
    const gongRow = (r.data.apps || []).filter((a) => a.id === 'gongsu-diary')[0] || {};
    eq(gongRow.usersCount, 46, '공수달력 46명 반영');
    eq(gongRow.usersNote, '2026-12-30 토스 콘솔 집계', '공수달력 usersNote 반영');
    eq(gongRow.reviewStatus, '20261222-16 현재 출시됨', '공수달력 reviewStatus 반영');
    eq(gongRow.version, '토스 v1.4.0 / APK v1.3.7', 'sync 가 version 등 다른 필드는 건드리지 않음');

    r = await tok.req('POST', '/api/admin/mes/sync-users', {
      apps: [
        { id: 'gongsu-diary', usersCount: 46, usersNote: '2026-12-30 토스 콘솔 집계', reviewStatus: '20261222-16 현재 출시됨' },
        { id: 'fileview', usersCount: 10, usersNote: '2026-12-30 토스 콘솔 집계', reviewStatus: '20261222-5 현재 출시됨' },
        { id: 'dongnetalk', usersCount: null, usersNote: '', reviewStatus: '20261228-3 검토 중' }
      ], statsDate: '2026-12-30'
    });
    eq(r.data.updated, 0, '같은 값 재동기화 → updated 0');
    eq(r.data.changed, 0, '같은 값 재동기화 → changed 0');
    eq(r.data.unchanged, 3, '같은 값 재동기화 → unchanged 3');
    eq(r.data.apps && r.data.apps.length, 3, 'apps 3건 반환');

    r = await tok.req('POST', '/api/admin/mes/sync-users', {
      apps: [{ id: 'toss-newapp', name: '새 토스앱', usersCount: 3, usersNote: '2026-12-30 토스 콘솔 집계', reviewStatus: '20261231-2 검토 중' }],
      autoCreate: true, statsDate: '2026-12-30'
    });
    eq(r.status, 200, 'autoCreate 새 앱 → 200');
    eq(r.data.created, 1, 'autoCreate created=1');
    const newApp = (r.data.apps || [])[0] || {};
    eq(newApp.id, 'toss-newapp', '새 앱 id=toss-newapp');
    eq(newApp.name, '새 토스앱', '새 앱 이름');
    eq(newApp.category, 'toss_miniapp', '새 앱 분류 toss_miniapp');
    eq(newApp.usersCount, 3, '새 앱 usersCount 3');
    eq(newApp.reviewStatus, '20261231-2 검토 중', '새 앱 reviewStatus');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'toss-newapp', name: '새 토스앱', usersCount: 4, usersNote: '2026-12-30 토스 콘솔 집계' }], autoCreate: true });
    eq(r.data.created, 0, '같은 id 재동기화 → created 0 (중복 없음)');
    eq(r.data.updated, 1, '같은 id 값 변경 → updated 1');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'toss-noname', usersCount: 1, usersNote: '' }], autoCreate: true });
    eq(r.status, 200, '이름 없는 새 앱 → 200(오류 아님)');
    eq(r.data.created, 0, '이름 없는 새 앱 created 0');
    ok(r.data.skipped.length === 1 && r.data.skipped[0].id === 'toss-noname' && r.data.skipped[0].reason === 'name_required', '이름 없는 새 앱 → skipped(name_required)');

    r = await admin.req('GET', '/api/admin/mes/overview');
    eq(r.data.apps.length, 9, '동기화 후 overview 앱 9개(시드 7 + 최소 앱 + 새 토스앱)');
    ok(r.data.tossSync && r.data.tossSync.statsDate === '2026-12-30' && Number(r.data.tossSync.at) > 0, 'overview tossSync — 기준일 2026-12-30 · 시각 기록');
    const gong2 = r.data.apps.filter((a) => a.id === 'gongsu-diary')[0] || {};
    eq(gong2.usersCount, 46, 'overview 공수달력 46명');
    eq(gong2.reviewStatus, '20261222-16 현재 출시됨', 'overview 공수달력 심사 상태');
    const new2 = r.data.apps.filter((a) => a.id === 'toss-newapp')[0] || {};
    eq(new2.usersCount, 4, 'overview 자동 추가 토스앱 4명');
    r = await admin.req('GET', '/api/admin/audit-logs?limit=20');
    ok((r.data.logs || []).some((l) => l.action === 'mes_users_synced'), '감사 로그 mes_users_synced 기록');

    section('sync-users — 📊 stats 저장 · 멱등 · 검증 · 하위 호환');
    ok(overview.apps.every((a) => a.stats === null), '기존 앱(seed)의 stats 는 null');
    const statsG = {
      statsDate: '2026-12-30', avgAu7d: 0.7,
      os: { android: 44, ios: 2 }, gender: { male: 44, female: 2 },
      retention: { day1: 46, day2: 41, day4: 39, day7: 38, day12: 34 },
      dailyNew: [{ date: '2026-12-29', count: 1 }, { date: '2026-12-28', count: 1 }],
      inflow: { search: 2, allTab: 14, miniAppHome: 0, other: 36 }
    };
    const gongBase = { id: 'gongsu-diary', usersCount: 46, usersNote: '2026-12-30 토스 콘솔 집계', reviewStatus: '20261222-16 현재 출시됨' };
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [Object.assign({}, gongBase, { stats: statsG })], statsDate: '2026-12-30' });
    eq(r.status, 200, 'stats 포함 동기화 → 200');
    eq(r.data.updated, 1, 'stats 변경 → updated 1');
    eq(r.data.changedIds && r.data.changedIds[0], 'gongsu-diary', 'changedIds 에 공수달력');
    let sApp = (r.data.apps || [])[0] || {};
    ok(sApp.stats && sApp.stats.statsDate === '2026-12-30', '응답 앱에 저장된 stats 포함');
    eq(sApp.stats && sApp.stats.avgAu7d, 0.7, 'stats.avgAu7d 0.7 저장');
    eq(sApp.stats && sApp.stats.dailyNew && sApp.stats.dailyNew[0].date, '2026-12-28', 'dailyNew 날짜 오름차순 정규화');
    eq(sApp.stats && sApp.stats.retention && sApp.stats.retention.day12, 34, 'retention.day12 34');
    eq(sApp.stats && sApp.stats.inflow && sApp.stats.inflow.allTab, 14, 'inflow.allTab 14');

    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [Object.assign({}, gongBase, { stats: statsG })], statsDate: '2026-12-30' });
    eq(r.data.updated, 0, '같은 stats 재동기화 → updated 0 (멱등)');
    eq(r.data.unchanged, 1, '같은 stats 재동기화 → unchanged 1');

    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [Object.assign({}, gongBase)], statsDate: '2026-12-30' });
    eq(r.status, 200, 'stats 없이 동기화(기존 호출) → 200');
    eq(r.data.updated, 0, 'stats 미전송 시 기존 stats 유지 → updated 0');
    eq((r.data.apps || [])[0].stats && r.data.apps[0].stats.avgAu7d, 0.7, 'stats 미전송 → 저장된 stats 유지(하위 호환)');

    const statsG2 = Object.assign({}, statsG, { retention: Object.assign({}, statsG.retention, { day1: 45 }), avgAu7d: 1.2 });
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [Object.assign({}, gongBase, { stats: statsG2 })] });
    eq(r.data.updated, 1, 'stats 값만 바뀌면 updated 1');
    eq((r.data.apps || [])[0].stats.retention.day1, 45, 'retention.day1 45 반영');

    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [Object.assign({}, gongBase, { stats: Object.assign({}, statsG2, { statsDate: '2026-13-01' }) })] });
    eq(r.status, 400, '잘못된 stats.statsDate → 400');
    eq(r.data.field, 'apps[0].stats.statsDate', 'statsDate 오류 field=apps[0].stats.statsDate');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [Object.assign({}, gongBase, { stats: Object.assign({}, statsG2, { evil: 1 }) })] });
    eq(r.status, 400, 'stats 허용 외 키 → 400');
    eq(r.data.field, 'apps[0].stats.evil', '허용 외 키 field=apps[0].stats.evil');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [Object.assign({}, gongBase, { stats: 'nope' })] });
    eq(r.status, 400, 'stats 문자열 → 400');
    eq(r.data.field, 'apps[0].stats', 'stats 문자열 field=apps[0].stats');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [Object.assign({}, gongBase, { stats: Object.assign({}, statsG2, { retention: Object.assign({}, statsG2.retention, { day7: 101 }) }) })] });
    eq(r.status, 400, 'stats.retention.day7 101 → 400');
    eq(r.data.field, 'apps[0].stats.retention.day7', 'retention 오류 field');

    const fileBase = { id: 'fileview', usersCount: 10, usersNote: '2026-12-30 토스 콘솔 집계', reviewStatus: '20261222-5 현재 출시됨' };
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [Object.assign({}, fileBase, { stats: { statsDate: '2026-12-30', avgAu7d: 1, os: { android: 10, ios: 0 }, gender: { male: 10, female: 0 }, retention: { day1: 20, day2: 20, day4: 22, day7: 13, day12: 0 }, dailyNew: [{ date: '2026-12-29', count: 1 }], inflow: { search: 1, allTab: 2, miniAppHome: 0, other: 9 } } })] });
    eq(r.status, 200, '파일뷰 stats 저장 → 200');
    eq((r.data.apps || [])[0].stats && r.data.apps[0].stats.retention.day7, 13, '파일뷰 stats 저장 확인');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [Object.assign({}, fileBase, { stats: null })] });
    eq(r.status, 200, 'stats null → 200');
    eq(r.data.updated, 1, 'stats null 로 지우면 updated 1');
    eq((r.data.apps || [])[0].stats, null, 'stats null → 지워짐(null)');

    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [{ id: 'toss-statapp', name: '통계앱', usersCount: 2, usersNote: '', stats: statsG }], autoCreate: true });
    eq(r.status, 200, 'autoCreate + stats → 200');
    eq(r.data.created, 1, 'autoCreate + stats created 1');
    eq((r.data.apps || [])[0].stats && r.data.apps[0].stats.statsDate, '2026-12-30', '새 앱 stats 저장');
    r = await admin.req('DELETE', '/api/admin/mes/apps/toss-statapp');
    eq(r.status, 200, '테스트용 toss-statapp 삭제');

    r = await admin.req('GET', '/api/admin/mes/overview');
    const gNow = r.data.apps.filter((a) => a.id === 'gongsu-diary')[0] || {};
    eq(gNow.stats && gNow.stats.retention.day1, 45, 'overview 공수달력 stats.retention.day1 45');
    const fNow = r.data.apps.filter((a) => a.id === 'fileview')[0] || {};
    eq(fNow.stats, null, 'overview 파일뷰 stats null(지워짐)');
    eq(r.data.apps.length, 9, 'stats 테스트 후 앱 9개 유지');

    section('재기동 — 수정·추가·삭제 유지 · 시드 중복 없음');
    await stopServer(srv);
    srv = await startServer(envTok);
    r = await admin.req('GET', '/api/admin/mes/overview');
    eq(r.status, 200, '재기동 후 overview 200 (기존 세션 유지)');
    eq(r.data.apps.length, 9, '재기동 후 앱 9개 (시드 재삽입 없음)');
    eq(r.data.apps.filter((a) => a.name === '동네톡').length, 1, '시드 동네톡 중복 없음');
    ok(r.data.apps.some((a) => a.id === minimalId && a.name === '최소 앱 수정'), '재기동 후 추가 앱 유지');
    ok(!r.data.apps.some((a) => a.id === createdId), '재기동 후 삭제 앱 부활 없음');
    const wol2 = r.data.apps.filter((a) => a.id === 'wolgeuptong')[0] || {};
    eq(wol2.usersCount, 50, '재기동 후 수정 사용자 수 50 유지');
    const new3 = r.data.apps.filter((a) => a.id === 'toss-newapp')[0] || {};
    eq(new3.usersCount, 4, '재기동 후 자동 추가 토스앱 유지');
    eq(r.data.tossSync && r.data.tossSync.statsDate, '2026-12-30', '재기동 후 tossSync 기준일 유지');
    const gRestart = r.data.apps.filter((a) => a.id === 'gongsu-diary')[0] || {};
    ok(gRestart.stats && gRestart.stats.statsDate === '2026-12-30' && gRestart.stats.retention.day1 === 45 && gRestart.stats.avgAu7d === 1.2, '재기동 후 stats 영속 유지');
    const fRestart = r.data.apps.filter((a) => a.id === 'fileview')[0] || {};
    eq(fRestart.stats, null, '재기동 후 지운 stats(null) 유지');

    section('마이그레이션 — stats_json 없는 기존 DB 에 자동으로 컬럼 추가');
    await stopServer(srv);
    const initSqlJs = require(path.join(ROOT, 'node_modules', 'sql.js'));
    const SQL = await initSqlJs({ locateFile: (f) => path.join(ROOT, 'node_modules', 'sql.js', 'dist', f) });
    const dbFile = path.join(dataDir, 'dongnetalk.sqlite');
    ok(fs.existsSync(dbFile), '재기동 후 DB 파일 존재');
    let oldDb = new SQL.Database(new Uint8Array(fs.readFileSync(dbFile)));
    const colBefore = oldDb.exec('PRAGMA table_info(mes_apps)')[0].values.map((row) => row[1]);
    ok(colBefore.indexOf('stats_json') !== -1, 'DB 에 stats_json 컬럼 존재');
    const usersBefore = oldDb.exec('SELECT COUNT(*) FROM users')[0].values[0][0];
    oldDb.exec('ALTER TABLE mes_apps DROP COLUMN stats_json');
    const colDropped = oldDb.exec('PRAGMA table_info(mes_apps)')[0].values.map((row) => row[1]);
    ok(colDropped.indexOf('stats_json') === -1, '구버전 DB 시뮬레이션 — stats_json 컬럼 없음');
    fs.writeFileSync(dbFile, Buffer.from(oldDb.export()));
    oldDb.close();
    srv = await startServer(envTok);
    r = await admin.req('GET', '/api/admin/mes/overview');
    eq(r.status, 200, '마이그레이션 후 overview 200');
    eq(r.data.apps.length, 9, '마이그레이션 후 앱 데이터 보존(9개)');
    eq(r.data.apps.filter((a) => a.id === 'gongsu-diary')[0].usersCount, 46, '마이그레이션 후 공수달력 사용자 수 보존');
    ok(r.data.apps.every((a) => a.stats === null), '새 stats_json 컬럼은 빈 값(모든 앱 stats null)');
    r = await tok.req('POST', '/api/admin/mes/sync-users', { apps: [Object.assign({}, gongBase, { stats: statsG })] });
    eq(r.status, 200, '마이그레이션 후 stats 동기화 → 200');
    r = await admin.req('GET', '/api/admin/mes/overview');
    ok(r.data.apps.filter((a) => a.id === 'gongsu-diary')[0].stats && r.data.apps.filter((a) => a.id === 'gongsu-diary')[0].stats.retention.day1 === 46, '마이그레이션 후 stats 저장·조회 동작');
    const db2 = new SQL.Database(new Uint8Array(fs.readFileSync(dbFile)));
    const usersAfter = db2.exec('SELECT COUNT(*) FROM users')[0].values[0][0];
    db2.close();
    eq(usersAfter, usersBefore, '마이그레이션 전후 users 수 동일(기존 데이터 손실 0)');

    section('마이그레이션 — 기존 6개 DB 에 비서톡 행 1회만 추가 · 삭제 후 재부활 없음');
    await stopServer(srv);
    const db3 = new SQL.Database(new Uint8Array(fs.readFileSync(dbFile)));
    db3.exec("DELETE FROM mes_apps WHERE id = 'biseotalk'");
    db3.exec("DELETE FROM settings WHERE key = 'mes_biseo_seed_done'");
    fs.writeFileSync(dbFile, Buffer.from(db3.export()));
    db3.close();
    srv = await startServer(envTok);
    r = await admin.req('GET', '/api/admin/mes/overview');
    eq(r.status, 200, '구버전 DB(비서톡 행·플래그 없음) 재기동 overview 200');
    eq(r.data.apps.length, 9, '기존 8개 앱은 그대로 + 비서톡 행만 1회 추가(9개)');
    const biseoRow = r.data.apps.filter((a) => a.id === 'biseotalk')[0] || {};
    eq(biseoRow.name, '비서톡', '추가된 비서톡 행 이름');
    eq(biseoRow.serviceUrl, 'https://biseotalk.com', '비서톡 행 바로가기 URL');
    ok(Number(biseoRow.sortOrder) > 7, '비서톡 행은 맨 뒤 sortOrder (' + biseoRow.sortOrder + ')');
    r = await admin.req('GET', '/api/admin/mes/overview');
    eq(r.data.apps.filter((a) => a.id === 'biseotalk').length, 1, '재조회해도 비서톡 행 중복 없음');
    r = await admin.req('DELETE', '/api/admin/mes/apps/biseotalk');
    eq(r.status, 200, '비서톡 행 삭제 → 200');
    await stopServer(srv);
    srv = await startServer(envTok);
    r = await admin.req('GET', '/api/admin/mes/overview');
    eq(r.data.apps.length, 8, '비서톡 삭제 후 재기동 — 다시 넣지 않음(8개)');
    ok(!r.data.apps.some((a) => a.id === 'biseotalk'), '비서톡 행 재부활 없음(mes_biseo_seed_done 플래그)');
    eq(r.data.apps.filter((a) => a.id === 'gongsu-diary')[0].usersCount, 46, '비서톡 마이그레이션 전후 기존 앱 값 보존');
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
  console.log('모든 통합 관리(AppMES) 검증 통과 ✅');
  process.exit(0);
}

main().catch((e) => { console.error('\n테스트 실행 오류:', e); process.exit(1); });
