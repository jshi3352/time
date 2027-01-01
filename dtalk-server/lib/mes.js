/* ═══════════════════════════════════════════════════════════════════════
   🎛️ 통합 관리 (AppMES) — 서버 도우미
   · mes_apps 초기 시드(2026-12-30 기준 실제 확인값만)
   · 입력 검증(이름·분류·사용자 수·URL 스킴·길이)
   · 홈서버 서비스 실시간 상태 점검 — 반드시 아래 하드코딩 허용 목록만 요청한다(SSRF 방지)
   · GitHub 최근 커밋(jshi3352/time) 조회 · 실패해도 앱 전체가 죽지 않게 예외를 삼킨다
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

/* 분류 — DB·UI 공통 허용값 */
const MES_CATEGORIES = ['home_app', 'toss_miniapp', 'android', 'other'];
const MES_CATEGORY_LABELS = {
  home_app: '홈서버 앱',
  toss_miniapp: '토스 미니앱',
  android: 'Android 앱',
  other: '기타'
};

/* 입력 길이 제한 */
const MES_LIMITS = {
  name: 60,
  version: 60,
  platform: 80,
  review_status: 100,
  users_note: 120,
  url: 300,
  note: 500
};

/* 사용자 수 자동 동기화(sync-users) — 행 id 로 허용하는 안전 문자·한 번에 받을 최대 앱 수 */
const MES_SYNC_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const MES_SYNC_MAX_APPS = 50;

/* 📊 토스 상세 통계(stats_json) — 키 허용 목록 · 숫자 범위 · 크기 제한 */
const MES_STATS_LIMITS = { maxBytes: 8000, maxDailyNew: 31, maxCount: 100000000, maxAvgAu: 1000000 };
const MES_STATS_KEYS = ['statsDate', 'avgAu7d', 'os', 'gender', 'retention', 'dailyNew', 'inflow'];
const MES_STATS_OS_KEYS = ['android', 'ios'];
const MES_STATS_GENDER_KEYS = ['male', 'female'];
const MES_STATS_RETENTION_KEYS = ['day1', 'day2', 'day4', 'day7', 'day12'];
const MES_STATS_INFLOW_KEYS = ['search', 'allTab', 'miniAppHome', 'other'];
const MES_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/* 초기 시드 — 2026-12-30 기준 실제 확인된 운영 현황 · 2027-01-02 비서톡(공개 /api/health version 3.0.0) 추가.
   mes_apps 테이블이 비어 있을 때만 한 번 넣는다(관리자가 수정·삭제한 값은 건드리지 않는다).
   이미 앱이 들어 있는 기존 DB 에는 server.js 의 migrateBiseoAppOnce() 가 비서톡 행만 한 번 추가한다. */
const MES_SEED_APPS = [
  {
    id: 'dongnetalk', name: '동네톡', category: 'home_app',
    version: 'v32 / APK v1.0.3', platform: '홈서버 · 토스 · Android',
    review_status: '20261228-3 검토 중', users_count: null, users_note: '',
    service_url: 'https://dtalk.apexscalping.com', repo_url: '', note: ''
  },
  {
    id: 'gongsu-diary', name: '공수달력', category: 'toss_miniapp',
    version: '토스 v1.4.0 / APK v1.3.7', platform: '토스 · 홈서버 · Android',
    review_status: 'v1.4.0 출시됨', users_count: 45, users_note: '2026-12-29 토스 콘솔 집계',
    service_url: 'https://gongsu.apexscalping.com', repo_url: '', note: ''
  },
  {
    id: 'fileview', name: '파일뷰', category: 'toss_miniapp',
    version: '토스 v1.1.1 / APK v1.1.1', platform: '토스 · 홈서버 · Android',
    review_status: 'v1.1.1 출시됨', users_count: 8, users_note: '2026-12-25 토스 콘솔 집계',
    service_url: 'https://filevew.apexscalping.com', repo_url: '', note: ''
  },
  {
    id: 'wolgeuptong', name: '월급통', category: 'toss_miniapp',
    version: '토스 v1.0.5 / APK v1.0.5', platform: '토스 · 피클스토어 · Android',
    review_status: 'v1.0.5 출시됨', users_count: 7, users_note: '2026-12-23 집계',
    service_url: '', repo_url: '', note: ''
  },
  {
    id: 'car-tablet', name: '차량용 태블릿', category: 'android',
    version: 'v0.15', platform: 'Android APK',
    review_status: 'GitHub Release 배포', users_count: null, users_note: '',
    service_url: 'https://github.com/jshi3352/time/releases', repo_url: '', note: ''
  },
  {
    id: 'pwa-store', name: 'PWA 스토어', category: 'home_app',
    version: '준비 중', platform: '홈서버 3003 예정',
    review_status: '백엔드 미설치', users_count: null, users_note: '',
    service_url: 'https://pwastore.apexscalping.com', repo_url: '', note: ''
  },
  {
    id: 'biseotalk', name: '비서톡', category: 'home_app',
    version: 'v3.0.0', platform: '홈서버 3007 · 웹',
    review_status: '운영 중', users_count: null, users_note: '',
    service_url: 'https://biseotalk.com', repo_url: '', note: ''
  }
];

/* 💬 비서톡(biseotalk.com) — 공개 읽기 전용 /api/health 만 서버가 대신 조회한다.
   · 관리자 인증·토큰·비밀값은 다루지 않는다(비서톡 관리자 잠금은 비서톡 서버가 그대로 검사).
   · 응답은 아래 화이트리스트 필드만 숫자·문자열·불리언으로 정규화해 넘긴다. */
const MES_BISEO = {
  id: 'biseotalk', name: '비서톡', port: 3007,
  url: 'https://biseotalk.com/api/health',
  siteUrl: 'https://biseotalk.com',
  adminUrl: 'https://biseotalk.com/admin.html',
  guideUrl: 'https://biseotalk.com/guides/'
};

/* 홈서버 서비스 실시간 상태 점검 허용 목록.
   사용자가 보낸 URL·쿼리 파라미터·mes_apps.service_url 은 절대 점검 대상이 되지 않는다. */
const MES_SERVICES = [
  { id: 'dtalk', name: '동네톡', port: 3001, url: 'https://dtalk.apexscalping.com/api/health', link: 'https://dtalk.apexscalping.com/' },
  { id: 'fileview', name: '파일뷰', port: 3002, url: 'https://filevew.apexscalping.com/', link: 'https://filevew.apexscalping.com/' },
  { id: 'gongsu', name: '공수달력', port: 3005, url: 'https://gongsu.apexscalping.com/', link: 'https://gongsu.apexscalping.com/' },
  { id: 'biseotalk', name: '비서톡', port: 3007, url: MES_BISEO.url, fallbackUrl: 'https://biseotalk.com/', link: MES_BISEO.siteUrl },
  { id: 'deploy-agent', name: 'deploy-agent', port: 3004, url: 'https://deploy.apexscalping.com/health', fallbackUrl: 'https://deploy.apexscalping.com/', link: 'https://deploy.apexscalping.com/' },
  { id: 'browser-agent', name: 'browser-agent', port: 3006, url: 'https://browser.apexscalping.com/health', fallbackUrl: 'https://browser.apexscalping.com/', link: 'https://browser.apexscalping.com/' },
  { id: 'pwastore', name: 'PWA 스토어', port: 3003, url: 'https://pwastore.apexscalping.com/', link: 'https://pwastore.apexscalping.com/', hint: '준비 중 · 백엔드 미설치 (연결 확인 페이지만 응답)' }
];

/* 운영 채널 — 검증된 고정 목록 */
const MES_CHANNELS = [
  { id: 'naver-blog', name: '네이버 블로그', handle: '스마트 쇼핑 다이어리 (jshi5)', url: 'https://blog.naver.com/jshi5' },
  { id: 'youtube', name: '유튜브 아무거나TV', handle: '@4Kanything', url: 'https://www.youtube.com/@4Kanything' },
  { id: 'instagram', name: '인스타그램', handle: '@jang_seong_hwan4640', url: 'https://www.instagram.com/jang_seong_hwan4640/' },
  { id: 'coupang-partners', name: '쿠팡 파트너스', handle: '제휴 링크·수익 관리', url: 'https://partners.coupang.com/' },
  { id: 'apps-in-toss', name: '앱인토스 콘솔', handle: '토스 미니앱 심사·출시', url: 'https://apps-in-toss.toss.im/' }
];

const MES_GITHUB_REPO = 'jshi3352/time';
const MES_GITHUB_COMMITS_URL = 'https://api.github.com/repos/' + MES_GITHUB_REPO + '/commits?per_page=5';
const MES_HEALTH_TIMEOUT_MS = 4000;
const MES_BISEO_TIMEOUT_MS = 4000;
const MES_BISEO_CACHE_MS = 20 * 1000;   // 비서톡 상태는 20초만 캐시(실시간에 가깝게)
const MES_GITHUB_TIMEOUT_MS = 3500;
const MES_GITHUB_CACHE_MS = 60 * 1000;

/* ── 📊 stats_json 파싱 · 검증 ──────────────────────────────────── */
function isPlainObject(v) { return !!v && typeof v === 'object' && !Array.isArray(v); }
function isIntInRange(v, min, max) { return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= min && v <= max; }
function isValidStatsDate(s) {
  if (typeof s !== 'string' || !MES_DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
/* DB 의 stats_json(TEXT) → 객체 또는 null (깨진 값은 null 로 안전 처리) */
function parseStatsRow(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  if (raw.length > MES_STATS_LIMITS.maxBytes) return null;
  let parsed;
  try { parsed = JSON.parse(raw); } catch (e) { return null; }
  if (!isPlainObject(parsed)) return null;
  return parsed;
}
function statsToJson(value) { return value ? JSON.stringify(value) : ''; }

/* stats 입력 검증 — 허용된 키만 · 숫자 범위 · 날짜 형식 · 크기 제한
   raw === null → 통계 지우기(value: null). object → { errors:[], value: 정규화 객체 } */
function validateStatsInput(raw, basePath) {
  const base = basePath || 'stats';
  const errors = [];
  const push = (field, message) => { if (errors.length < 20) errors.push({ field, message }); };
  if (raw === null) return { errors, value: null };
  if (!isPlainObject(raw)) { push(base, 'stats 는 객체 또는 null 이어야 해요'); return { errors, value: null }; }

  Object.keys(raw).forEach((k) => {
    if (MES_STATS_KEYS.indexOf(k) === -1) push(base + '.' + String(k).slice(0, 30), '알 수 없는 통계 항목이에요: ' + String(k).slice(0, 40));
  });

  let statsDate = '';
  if (raw.statsDate !== undefined && raw.statsDate !== null && raw.statsDate !== '') {
    const sd = typeof raw.statsDate === 'string' ? raw.statsDate.trim() : '';
    if (!isValidStatsDate(sd)) push(base + '.statsDate', 'statsDate 는 YYYY-MM-DD 형식의 날짜여야 해요');
    else statsDate = sd;
  }

  let avgAu7d = null;
  if (raw.avgAu7d !== undefined && raw.avgAu7d !== null) {
    if (typeof raw.avgAu7d !== 'number' || !isFinite(raw.avgAu7d) || raw.avgAu7d < 0 || raw.avgAu7d > MES_STATS_LIMITS.maxAvgAu) {
      push(base + '.avgAu7d', 'avgAu7d 는 0 이상 ' + MES_STATS_LIMITS.maxAvgAu + ' 이하 숫자 또는 null 이어야 해요');
    } else {
      avgAu7d = Math.round(raw.avgAu7d * 100) / 100;
    }
  }

  function intMap(field, keys, label) {
    const v = raw[field];
    if (v === undefined || v === null) return null;
    if (!isPlainObject(v)) { push(base + '.' + field, label + ' 는 { ' + keys.join(', ') + ' } 객체 또는 null 이어야 해요'); return null; }
    Object.keys(v).forEach((k) => {
      if (keys.indexOf(k) === -1) push(base + '.' + field + '.' + String(k).slice(0, 30), '알 수 없는 항목이에요: ' + String(k).slice(0, 40));
    });
    const o = {};
    let okAll = true;
    keys.forEach((k) => {
      const n = v[k] === undefined ? 0 : v[k];
      if (!isIntInRange(n, 0, MES_STATS_LIMITS.maxCount)) { push(base + '.' + field + '.' + k, label + '.' + k + ' 는 0 이상 정수여야 해요'); okAll = false; }
      else o[k] = n;
    });
    return okAll ? o : null;
  }
  const os = intMap('os', MES_STATS_OS_KEYS, 'os');
  const gender = intMap('gender', MES_STATS_GENDER_KEYS, 'gender');

  let retention = null;
  if (raw.retention !== undefined && raw.retention !== null) {
    if (!isPlainObject(raw.retention)) {
      push(base + '.retention', 'retention 은 { ' + MES_STATS_RETENTION_KEYS.join(', ') + ' } 객체 또는 null 이어야 해요');
    } else {
      Object.keys(raw.retention).forEach((k) => {
        if (MES_STATS_RETENTION_KEYS.indexOf(k) === -1) push(base + '.retention.' + String(k).slice(0, 30), '알 수 없는 항목이에요: ' + String(k).slice(0, 40));
      });
      const o = {};
      let okAll = true;
      MES_STATS_RETENTION_KEYS.forEach((k) => {
        const n = raw.retention[k] === undefined ? null : raw.retention[k];
        if (n === null) { o[k] = null; return; }
        if (!isIntInRange(n, 0, 100)) { push(base + '.retention.' + k, '리텐션(%)은 0~100 정수 또는 null 이어야 해요'); okAll = false; return; }
        o[k] = n;
      });
      if (okAll) retention = o;
    }
  }

  let dailyNew = [];
  if (raw.dailyNew !== undefined && raw.dailyNew !== null) {
    if (!Array.isArray(raw.dailyNew)) {
      push(base + '.dailyNew', 'dailyNew 는 배열이어야 해요');
    } else if (raw.dailyNew.length > MES_STATS_LIMITS.maxDailyNew) {
      push(base + '.dailyNew', 'dailyNew 는 최대 ' + MES_STATS_LIMITS.maxDailyNew + '개까지 저장할 수 있어요');
    } else {
      const seen = {};
      let okAll = true;
      const arr = [];
      raw.dailyNew.forEach((it, i) => {
        const p = base + '.dailyNew[' + i + ']';
        if (!isPlainObject(it)) { push(p, 'dailyNew 항목은 { date, count } 객체여야 해요'); okAll = false; return; }
        Object.keys(it).forEach((k) => {
          if (k !== 'date' && k !== 'count') push(p + '.' + String(k).slice(0, 30), '알 수 없는 항목이에요: ' + String(k).slice(0, 40));
        });
        const date = typeof it.date === 'string' ? it.date.trim() : '';
        if (!isValidStatsDate(date)) { push(p + '.date', 'date 는 YYYY-MM-DD 형식의 날짜여야 해요'); okAll = false; return; }
        if (seen[date]) { push(p + '.date', '날짜가 중복됐어요: ' + date); okAll = false; return; }
        if (!isIntInRange(it.count, 0, MES_STATS_LIMITS.maxCount)) { push(p + '.count', 'count 는 0 이상 정수여야 해요'); okAll = false; return; }
        seen[date] = true;
        arr.push({ date, count: it.count });
      });
      if (okAll) { arr.sort((a, b) => (a.date < b.date ? -1 : 1)); dailyNew = arr; }
    }
  }

  const inflow = intMap('inflow', MES_STATS_INFLOW_KEYS, 'inflow');

  if (errors.length) return { errors, value: null };
  const value = { statsDate, avgAu7d, os, gender, retention, dailyNew, inflow };
  if (JSON.stringify(value).length > MES_STATS_LIMITS.maxBytes) {
    push(base, '통계 데이터가 너무 커요(최대 ' + MES_STATS_LIMITS.maxBytes + '바이트)');
    return { errors, value: null };
  }
  return { errors: [], value };
}

/* ── DB 행 → API 응답 (camelCase) ─────────────────────────────────── */
function rowToApp(row) {
  if (!row) return null;
  const hasCount = row.users_count !== null && row.users_count !== undefined && row.users_count !== '';
  return {
    id: row.id,
    name: row.name || '',
    category: row.category || 'home_app',
    version: row.version || '',
    platform: row.platform || '',
    reviewStatus: row.review_status || '',
    usersCount: hasCount ? Number(row.users_count) : null,
    usersNote: row.users_note || '',
    serviceUrl: row.service_url || '',
    repoUrl: row.repo_url || '',
    note: row.note || '',
    sortOrder: Number(row.sort_order) || 0,
    updatedAt: Number(row.updated_at) || 0,
    stats: parseStatsRow(row.stats_json)
  };
}

/* ── 입력 검증 ─────────────────────────────────────────────────────
   opts.partial=false → 생성(필수값 검사 · 기본값 채움)
   opts.partial=true  → 수정(보낸 필드만 검사 · patch 에 담음)
   반환: { errors: [{field,message}], patch: {snake_case DB 컬럼: 값} } */
function validateAppInput(b, opts) {
  const partial = !!(opts && opts.partial);
  const body = (b && typeof b === 'object' && !Array.isArray(b)) ? b : {};
  const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
  const errors = [];
  const patch = {};
  const push = (field, message) => { if (errors.length < 20) errors.push({ field, message }); };

  /* 문자열 필드 — 평문 trim · 길이 제한 */
  const strFields = [
    ['version', MES_LIMITS.version, '버전'],
    ['platform', MES_LIMITS.platform, '플랫폼'],
    ['review_status', MES_LIMITS.review_status, '심사·출시 상태'],
    ['users_note', MES_LIMITS.users_note, '사용자 수 집계 기준'],
    ['note', MES_LIMITS.note, '메모']
  ];

  /* name — 생성 시 필수 */
  if (!partial || has('name')) {
    const name = String(body.name == null ? '' : body.name).trim();
    if (!name) push('name', '앱 이름을 입력해 주세요');
    else if (name.length > MES_LIMITS.name) push('name', '앱 이름은 ' + MES_LIMITS.name + '자까지 입력할 수 있어요');
    else patch.name = name;
  }

  /* category — 허용된 분류만 */
  if (!partial || has('category')) {
    const rawCat = body.category == null ? '' : String(body.category).trim();
    const cat = rawCat || (partial ? '' : 'home_app');
    if (!cat) push('category', '분류를 선택해 주세요');
    else if (MES_CATEGORIES.indexOf(cat) === -1) push('category', '분류는 ' + MES_CATEGORIES.join(' / ') + ' 중 하나여야 해요');
    else patch.category = cat;
  }

  strFields.forEach(([field, limit, label]) => {
    if (!partial && !has(field)) { patch[field] = ''; return; }
    if (!has(field)) return;
    const s = String(body[field] == null ? '' : body[field]).trim();
    if (s.length > limit) { push(field, label + '은(는) ' + limit + '자까지 입력할 수 있어요'); return; }
    patch[field] = s;
  });

  /* users_count — null(미집계) 또는 0 이상 정수 */
  if (!partial || has('users_count')) {
    const uc = parseUsersCount(body.users_count, { allowUndefined: true });
    if (!uc.ok) push('users_count', '사용자 수는 0 이상의 정수로 입력해 주세요');
    else patch.users_count = uc.value;
  }

  /* URL — http/https 만 허용(표시용 링크 · 점검 대상 아님) */
  ['service_url', 'repo_url'].forEach((field) => {
    if (!partial && !has(field)) { patch[field] = ''; return; }
    if (!has(field)) return;
    const label = field === 'service_url' ? '서비스 URL' : '저장소·배포 URL';
    const raw = body[field];
    if (raw !== null && raw !== undefined && typeof raw !== 'string') {
      push(field, label + '은(는) 문자열 주소여야 해요');
      return;
    }
    const s = String(raw == null ? '' : raw).trim();
    if (!s) { patch[field] = ''; return; }
    if (s.length > MES_LIMITS.url) { push(field, label + '은(는) ' + MES_LIMITS.url + '자까지 입력할 수 있어요'); return; }
    if (!/^https?:\/\/[^\s"'<>]+$/i.test(s)) { push(field, label + '은(는) http:// 또는 https:// 로 시작하는 주소만 입력할 수 있어요'); return; }
    patch[field] = s;
  });

  /* sort_order — 정수(비우면 생성 시 자동 · 수정 시 기존 유지) */
  if (has('sort_order')) {
    const raw = body.sort_order;
    if (raw !== null && raw !== undefined && raw !== '') {
      const txt = String(raw).trim();
      const numericShape = typeof raw === 'number' || /^-?\d+$/.test(txt);
      const n = typeof raw === 'number' ? raw : Number(txt);
      if (!numericShape || !isFinite(n) || Math.floor(n) !== n || n < 0 || n > 999999) {
        push('sort_order', '정렬 순서는 0 이상의 정수로 입력해 주세요');
      } else {
        patch.sort_order = n;
      }
    }
  }

  return { errors, patch };
}

/* ── 사용자 수 파싱(검증 공용) — null(미집계) 또는 0 이상 정수 ───────
   allowUndefined: true 면 undefined·'' 도 null 로 본다(관리자 입력 폼) */
function parseUsersCount(raw, opts) {
  const allowUndefined = !!(opts && opts.allowUndefined);
  if (raw === null) return { ok: true, value: null };
  if (raw === undefined) return allowUndefined ? { ok: true, value: null } : { ok: false };
  if (typeof raw === 'string' && raw.trim() === '') return allowUndefined ? { ok: true, value: null } : { ok: false };
  const txt = typeof raw === 'string' ? raw.trim() : '';
  const numericShape = typeof raw === 'number' || /^\d+$/.test(txt);
  const n = typeof raw === 'number' ? raw : Number(txt);
  if (!numericShape || !isFinite(n) || Math.floor(n) !== n || n < 0 || n > 1000000000) return { ok: false };
  return { ok: true, value: n };
}

/* ── 토스 사용자 수 자동 동기화(sync-users) 입력 검증 ─────────────────
   body = { apps: [{ id, usersCount, usersNote, reviewStatus?, name? }], autoCreate?, statsDate? }
   · id            소문자·숫자·-·_ 1~48자(없는 행은 autoCreate 일 때만 새로 만든다)
   · usersCount    필수 — null(미집계) 또는 0 이상 정수
   · usersNote     문자열(빈 문자열 허용 · 120자 이하)
   · reviewStatus  선택 — 비어 있지 않은 문자열(100자 이하)일 때만 갱신
   · name          autoCreate 로 새 행을 만들 때 필요(60자 이하)
   · statsDate     선택 — YYYY-MM-DD(토스 콘솔 집계 기준일)
   반환: { errors:[{field,message}], apps:[정규화], autoCreate, statsDate } */
function validateSyncPayload(b) {
  const body = (b && typeof b === 'object' && !Array.isArray(b)) ? b : {};
  const errors = [];
  const push = (field, message) => { if (errors.length < 20) errors.push({ field, message }); };
  const autoCreate = body.autoCreate === true;
  const out = { errors, apps: [], autoCreate, statsDate: null };

  if (body.statsDate !== undefined && body.statsDate !== null && body.statsDate !== '') {
    const sd = typeof body.statsDate === 'string' ? body.statsDate.trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(sd)) push('statsDate', 'statsDate 는 YYYY-MM-DD 형식이어야 해요');
    else out.statsDate = sd;
  }

  if (!Array.isArray(body.apps)) { push('apps', 'apps 는 배열이어야 해요'); return out; }
  if (body.apps.length < 1) push('apps', '갱신할 앱이 없어요');
  if (body.apps.length > MES_SYNC_MAX_APPS) push('apps', '한 번에 ' + MES_SYNC_MAX_APPS + '개까지 동기화할 수 있어요');

  const seen = {};
  body.apps.slice(0, MES_SYNC_MAX_APPS).forEach((it, i) => {
    const a = (it && typeof it === 'object' && !Array.isArray(it)) ? it : {};
    const p = 'apps[' + i + ']';
    const id = typeof a.id === 'string' ? a.id.trim() : '';
    if (!MES_SYNC_ID_RE.test(id)) { push(p + '.id', 'id 는 소문자·숫자·-·_ 1~48자만 허용해요'); return; }
    if (seen[id]) { push(p + '.id', 'id 가 중복됐어요: ' + id); return; }
    seen[id] = true;

    if (!Object.prototype.hasOwnProperty.call(a, 'usersCount')) { push(p + '.usersCount', 'usersCount 는 필수예요(모르면 null)'); return; }
    const uc = parseUsersCount(a.usersCount, { allowUndefined: false });
    if (!uc.ok) { push(p + '.usersCount', '사용자 수는 0 이상의 정수 또는 null 이어야 해요'); return; }

    let usersNote = '';
    if (a.usersNote !== undefined && a.usersNote !== null) {
      if (typeof a.usersNote !== 'string') { push(p + '.usersNote', 'usersNote 는 문자열이어야 해요'); return; }
      usersNote = a.usersNote.trim();
      if (usersNote.length > MES_LIMITS.users_note) { push(p + '.usersNote', 'usersNote 는 ' + MES_LIMITS.users_note + '자까지 입력할 수 있어요'); return; }
    }

    let reviewStatus = '';
    if (a.reviewStatus !== undefined && a.reviewStatus !== null && a.reviewStatus !== '') {
      if (typeof a.reviewStatus !== 'string') { push(p + '.reviewStatus', 'reviewStatus 는 문자열이어야 해요'); return; }
      reviewStatus = a.reviewStatus.trim();
      if (reviewStatus.length > MES_LIMITS.review_status) { push(p + '.reviewStatus', 'reviewStatus 는 ' + MES_LIMITS.review_status + '자까지 입력할 수 있어요'); return; }
    }

    let name = '';
    if (a.name !== undefined && a.name !== null) {
      if (typeof a.name !== 'string') { push(p + '.name', 'name 은 문자열이어야 해요'); return; }
      name = a.name.trim();
      if (name.length > MES_LIMITS.name) { push(p + '.name', '앱 이름은 ' + MES_LIMITS.name + '자까지 입력할 수 있어요'); return; }
    }

    /* 📊 상세 통계(선택) — 없으면 기존 저장값 유지, null 이면 지움 */
    let hasStats = false;
    let stats = undefined;
    if (Object.prototype.hasOwnProperty.call(a, 'stats') && a.stats !== undefined) {
      const sv = validateStatsInput(a.stats, p + '.stats');
      if (sv.errors.length) { sv.errors.forEach((e) => push(e.field, e.message)); return; }
      hasStats = true;
      stats = sv.value;
    }

    out.apps.push({ id, usersCount: uc.value, usersNote, reviewStatus, name, hasStats, stats });
  });

  return out;
}

/* ── 홈서버 서비스 실시간 상태 점검 ──────────────────────────────── */
function isTimeoutErr(e) {
  return !!(e && (e.name === 'TimeoutError' || e.name === 'AbortError'));
}

async function probeOnce(url, timeoutMs) {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': 'dongnetalk-mes/1.0', 'Accept': '*/*' }
    });
    try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (e) {}
    const latencyMs = Math.max(0, Date.now() - started);
    const ok = res.status >= 200 && res.status < 400;
    return { ok, status: res.status, latencyMs, error: ok ? null : ('http_' + res.status) };
  } catch (e) {
    return { ok: false, status: null, latencyMs: Math.max(0, Date.now() - started), error: isTimeoutErr(e) ? 'timeout' : 'network' };
  }
}

async function checkService(svc, timeoutMs) {
  let r = await probeOnce(svc.url, timeoutMs);
  let endpoint = svc.url;
  if (!r.ok && svc.fallbackUrl) {
    const r2 = await probeOnce(svc.fallbackUrl, timeoutMs);
    if (r2.ok || r2.status !== null) { r = r2; endpoint = svc.fallbackUrl; }
  }
  const state = r.ok ? 'ok' : (r.status === null ? 'down' : 'error');
  return {
    id: svc.id, name: svc.name, port: svc.port,
    endpoint, link: svc.link || svc.url,
    hint: svc.hint || '',
    state, ok: r.ok, status: r.status, latencyMs: r.latencyMs, error: r.error || null
  };
}

async function checkAllServices(timeoutMs) {
  const ms = Number(timeoutMs) > 0 ? Number(timeoutMs) : MES_HEALTH_TIMEOUT_MS;
  return Promise.all(MES_SERVICES.map((svc) => checkService(svc, ms)));
}

/* ── 💬 비서톡 공개 상태(/api/health) ────────────────────────────── */
let biseoCache = null;   // { at, value } — 성공 응답만 짧게 캐시
function biseoIntOrNull(v) {
  return (typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 0 && v <= 100000000) ? v : null;
}

async function fetchBiseotalkHealth(opts) {
  const timeoutMs = (opts && Number(opts.timeoutMs) > 0) ? Number(opts.timeoutMs) : MES_BISEO_TIMEOUT_MS;
  const force = !!(opts && opts.force);
  const base = {
    id: MES_BISEO.id, name: MES_BISEO.name, port: MES_BISEO.port,
    endpoint: MES_BISEO.url, siteUrl: MES_BISEO.siteUrl, adminUrl: MES_BISEO.adminUrl, guideUrl: MES_BISEO.guideUrl,
    state: 'down', ok: false, status: null, latencyMs: 0, error: null, cached: false,
    version: '', rooms: null, messages: null, pushEnabled: null, uptimeSec: null
  };
  if (!force && biseoCache && (Date.now() - biseoCache.at) < MES_BISEO_CACHE_MS) {
    return Object.assign({}, biseoCache.value, { cached: true });
  }
  const started = Date.now();
  try {
    const res = await fetch(MES_BISEO.url, {
      method: 'GET', redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'User-Agent': 'dongnetalk-mes/1.0', 'Accept': 'application/json' }
    });
    base.status = res.status;
    base.latencyMs = Math.max(0, Date.now() - started);
    if (!res.ok) {
      base.state = 'error';
      base.error = 'http_' + res.status;
      try { if (res.body && res.body.cancel) await res.body.cancel(); } catch (e) {}
      return base;
    }
    let data = null;
    try { data = await res.json(); } catch (e) { data = null; }
    if (!data || typeof data !== 'object' || Array.isArray(data) || data.ok !== true) {
      base.state = 'error';
      base.error = 'bad_response';
      return base;
    }
    base.ok = true;
    base.state = 'ok';
    base.version = typeof data.version === 'string' ? data.version.replace(/[^0-9A-Za-z._-]/g, '').slice(0, 20) : '';
    base.rooms = biseoIntOrNull(data.rooms);
    base.messages = biseoIntOrNull(data.messages);
    base.pushEnabled = typeof data.pushEnabled === 'boolean' ? data.pushEnabled : null;
    base.uptimeSec = biseoIntOrNull(data.uptimeSec);
    biseoCache = { at: Date.now(), value: base };
    return base;
  } catch (e) {
    base.status = null;
    base.state = 'down';
    base.error = isTimeoutErr(e) ? 'timeout' : 'unavailable';
    base.latencyMs = Math.max(0, Date.now() - started);
    return base;
  }
}

/* ── GitHub 최근 커밋 ────────────────────────────────────────────── */
let ghCache = null;   // { at, value } — 짧은 캐시로 API 요청 한도 보호

async function fetchGithubCommits(opts) {
  const timeoutMs = (opts && Number(opts.timeoutMs) > 0) ? Number(opts.timeoutMs) : MES_GITHUB_TIMEOUT_MS;
  const force = !!(opts && opts.force);
  const base = {
    repo: MES_GITHUB_REPO,
    repoUrl: 'https://github.com/' + MES_GITHUB_REPO,
    ok: false,
    origin: 'https://api.github.com',
    status: null,
    error: null,
    cached: false,
    commits: []
  };
  if (!force && ghCache && (Date.now() - ghCache.at) < MES_GITHUB_CACHE_MS) {
    return Object.assign({}, ghCache.value, { cached: true });
  }
  try {
    const res = await fetch(MES_GITHUB_COMMITS_URL, {
      headers: { 'User-Agent': 'dongnetalk-mes/1.0', 'Accept': 'application/vnd.github+json' },
      signal: AbortSignal.timeout(timeoutMs)
    });
    if (!res.ok) {
      base.status = res.status;
      base.error = (res.status === 403 || res.status === 429) ? 'rate_limited' : 'http_error';
      return base;
    }
    const data = await res.json();
    if (!Array.isArray(data)) { base.error = 'bad_response'; return base; }
    base.ok = true;
    base.commits = data.slice(0, 5).map((c) => {
      const sha = String(c && c.sha || '');
      const commit = (c && c.commit) || {};
      const author = (commit.author && commit.author.name) || (c && c.author && c.author.login) || '';
      const date = (commit.author && commit.author.date) || (commit.committer && commit.committer.date) || null;
      return {
        sha,
        shortSha: sha.slice(0, 7),
        message: String(commit.message || '').split('\n')[0].slice(0, 200),
        date,
        author: String(author).slice(0, 80),
        url: (c && typeof c.html_url === 'string' && /^https:\/\/github\.com\//.test(c.html_url))
          ? c.html_url
          : ('https://github.com/' + MES_GITHUB_REPO + '/commit/' + sha)
      };
    });
    ghCache = { at: Date.now(), value: base };
    return base;
  } catch (e) {
    base.error = isTimeoutErr(e) ? 'timeout' : 'unavailable';
    return base;
  }
}

module.exports = {
  MES_CATEGORIES,
  MES_CATEGORY_LABELS,
  MES_LIMITS,
  MES_SEED_APPS,
  MES_SERVICES,
  MES_BISEO,
  MES_BISEO_TIMEOUT_MS,
  MES_CHANNELS,
  MES_GITHUB_REPO,
  MES_GITHUB_COMMITS_URL,
  MES_HEALTH_TIMEOUT_MS,
  MES_GITHUB_TIMEOUT_MS,
  MES_SYNC_ID_RE,
  MES_SYNC_MAX_APPS,
  MES_STATS_LIMITS,
  MES_STATS_KEYS,
  MES_STATS_OS_KEYS,
  MES_STATS_GENDER_KEYS,
  MES_STATS_RETENTION_KEYS,
  MES_STATS_INFLOW_KEYS,
  parseStatsRow,
  statsToJson,
  validateStatsInput,
  rowToApp,
  validateAppInput,
  parseUsersCount,
  validateSyncPayload,
  checkService,
  checkAllServices,
  fetchBiseotalkHealth,
  fetchGithubCommits
};
