/* ═══════════════════════════════════════════════════════════════════════
   동네톡 포인트 코어 — 순수 함수 모음 (DB·HTTP 접근 없음)
   · KST(Asia/Seoul, UTC+9) 자정 기준 날짜 계산
   · point_settings 기본값·검증·정규화
   · 비밀키 마스킹, SKU 목록 파싱, 충전 포인트 계산
   server.js 와 tests/points.test.js 가 함께 require 한다.
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const KST_OFFSET_MS = 9 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

/* KST 기준 YYYY-MM-DD */
function kstDateStr(ts) {
  const n = Number(ts);
  const t = isFinite(n) ? n : Date.now();
  return new Date(t + KST_OFFSET_MS).toISOString().slice(0, 10);
}

/* KST 하루 범위 [start, end) — UTC epoch ms */
function kstDayRange(ts) {
  const n = Number(ts);
  const t = isFinite(n) ? n : Date.now();
  const d = new Date(t + KST_OFFSET_MS);
  const start = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - KST_OFFSET_MS;
  return { start, end: start + DAY_MS, date: kstDateStr(t) };
}

/* point_settings 기본값 — 결제 마스터 토글은 반드시 OFF(0) 에서 시작한다 */
const POINT_SETTING_DEFAULTS = {
  payment_enabled: 0,
  toss_mode: 'sandbox',
  toss_client_key: '',
  toss_secret_key: '',
  toss_inapp_skus: '',
  points_per_krw: 1,
  entry_cost_points: 100,
  checkin_enabled: 1,
  checkin_reward_points: 50,
  create_room_enabled: 1,
  create_room_reward_points: 100,
  create_room_reward_daily_cap: 3,
  signup_reward_points: 0
};

const POINT_TYPES = ['charge', 'room_entry', 'checkin', 'create_room', 'signup', 'admin', 'refund'];

/* 정수 설정 필드의 허용 범위 (검증) */
const INT_FIELDS = {
  points_per_krw: { min: 1, max: 10000, label: '결제 비율(1원 = N P)' },
  entry_cost_points: { min: 0, max: 100000, label: '방 입장 차감 포인트' },
  checkin_reward_points: { min: 0, max: 100000, label: '출석체크 지급 포인트' },
  create_room_reward_points: { min: 0, max: 100000, label: '방 만들기 지급 포인트' },
  create_room_reward_daily_cap: { min: 0, max: 100, label: '방 만들기 보상 일일 최대 횟수' },
  signup_reward_points: { min: 0, max: 100000, label: '가입 축하 포인트' }
};

const BOOL_FIELDS = ['payment_enabled', 'checkin_enabled', 'create_room_enabled'];

/* camelCase · snake_case 둘 다 허용 */
const FIELD_ALIASES = {
  paymentEnabled: 'payment_enabled',
  payment_enabled: 'payment_enabled',
  tossMode: 'toss_mode',
  toss_mode: 'toss_mode',
  tossClientKey: 'toss_client_key',
  toss_client_key: 'toss_client_key',
  tossInappSkus: 'toss_inapp_skus',
  toss_inapp_skus: 'toss_inapp_skus',
  pointsPerKrw: 'points_per_krw',
  points_per_krw: 'points_per_krw',
  entryCostPoints: 'entry_cost_points',
  entry_cost_points: 'entry_cost_points',
  checkinEnabled: 'checkin_enabled',
  checkin_enabled: 'checkin_enabled',
  checkinRewardPoints: 'checkin_reward_points',
  checkin_reward_points: 'checkin_reward_points',
  createRoomEnabled: 'create_room_enabled',
  create_room_enabled: 'create_room_enabled',
  createRoomRewardPoints: 'create_room_reward_points',
  create_room_reward_points: 'create_room_reward_points',
  createRoomRewardDailyCap: 'create_room_reward_daily_cap',
  create_room_reward_daily_cap: 'create_room_reward_daily_cap',
  signupRewardPoints: 'signup_reward_points',
  signup_reward_points: 'signup_reward_points'
};

function toBool(v) {
  if (v === true || v === 1) return true;
  if (v === false || v === 0) return false;
  const s = String(v == null ? '' : v).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'on' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'off' || s === 'no' || s === '') return false;
  return null;
}

/* SKU 목록 — 배열 또는 쉼표·줄바꿈 구분 문자열 */
function parseSkuList(v) {
  let parts = [];
  if (Array.isArray(v)) parts = v;
  else if (typeof v === 'string') parts = v.split(/[,\n\r]+/);
  else if (v != null) parts = [v];
  const out = [];
  parts.forEach((p) => {
    const s = String(p == null ? '' : p).trim().slice(0, 80);
    if (s && out.indexOf(s) === -1 && out.length < 60) out.push(s);
  });
  return out;
}
function formatSkuList(v) { return parseSkuList(v).join(', '); }

/* 비밀키 마스킹 — 끝 4자리만 보여 준다 */
function maskSecret(secret) {
  const s = String(secret == null ? '' : secret);
  if (!s) return '';
  if (s.length <= 4) return '••••';
  return '••••' + s.slice(-4);
}

/* 결제 금액 → 지급 포인트 (정수) */
function calcChargePoints(amount, pointsPerKrw) {
  const a = Number(amount), r = Number(pointsPerKrw);
  if (!isFinite(a) || !isFinite(r) || a <= 0 || r <= 0) return 0;
  return Math.floor(a) * Math.floor(r);
}

/* 관리자 설정 변경 요청을 검증해 DB 컬럼 패치(snake_case)로 정규화한다.
   값이 undefined 인 필드는 "변경 없음"으로 패치에 넣지 않는다.
   tossSecretKey(암호화 저장)·clearSecretKey 는 server.js 에서 별도 처리한다. */
function validateSettingsPatch(body) {
  const b = body && typeof body === 'object' ? body : {};
  const patch = {};
  const errors = [];
  const used = {};

  // 원본 키를 정규화(별칭 → 컬럼명)
  Object.keys(b).forEach((k) => {
    if (k === 'tossSecretKey' || k === 'toss_secret_key' || k === 'clearSecretKey' || k === 'clearSecret') return;
    const col = FIELD_ALIASES[k];
    if (!col) return;
    used[col] = b[k];
  });

  BOOL_FIELDS.forEach((col) => {
    if (used[col] === undefined) return;
    const v = toBool(used[col]);
    if (v === null) { errors.push({ field: col, message: '켜짐/꺼짐 값이 올바르지 않아요' }); return; }
    patch[col] = v ? 1 : 0;
  });

  Object.keys(INT_FIELDS).forEach((col) => {
    if (used[col] === undefined) return;
    const rule = INT_FIELDS[col];
    const raw = used[col];
    if (raw === '' || raw === null) { errors.push({ field: col, message: rule.label + ' 값이 비어 있어요' }); return; }
    const n = Number(raw);
    if (!isFinite(n) || Math.round(n) !== n) { errors.push({ field: col, message: rule.label + ' 값은 정수여야 해요' }); return; }
    if (n < rule.min || n > rule.max) { errors.push({ field: col, message: rule.label + ' 값은 ' + rule.min + ' ~ ' + rule.max + ' 사이여야 해요' }); return; }
    patch[col] = n;
  });

  if (used.toss_mode !== undefined) {
    const mode = String(used.toss_mode == null ? '' : used.toss_mode).trim().toLowerCase();
    if (mode !== 'sandbox' && mode !== 'live') errors.push({ field: 'toss_mode', message: '토스 모드는 sandbox 또는 live 만 가능해요' });
    else patch.toss_mode = mode;
  }
  if (used.toss_client_key !== undefined) {
    const key = String(used.toss_client_key == null ? '' : used.toss_client_key).trim();
    if (key.length > 300) errors.push({ field: 'toss_client_key', message: 'Client Key 가 너무 길어요' });
    else patch.toss_client_key = key;
  }
  if (used.toss_inapp_skus !== undefined) {
    patch.toss_inapp_skus = formatSkuList(used.toss_inapp_skus);
  }

  return { patch, errors };
}

module.exports = {
  KST_OFFSET_MS,
  DAY_MS,
  POINT_SETTING_DEFAULTS,
  POINT_TYPES,
  INT_FIELDS,
  BOOL_FIELDS,
  kstDateStr,
  kstDayRange,
  toBool,
  parseSkuList,
  formatSkuList,
  maskSecret,
  calcChargePoints,
  validateSettingsPatch
};
