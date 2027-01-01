/* ═══════════════════════════════════════════════════════════════════════
   동네톡 홈서버 — 위치 기반 동네 오픈채팅 · 토크 피드 · 안전장치 · 관리자 · Web Push
   · 실행: node server.js   (기본 포트 3001, process.env.PORT)
   · DB: sql.js (순수 WASM SQLite) → data/dongnetalk.sqlite (네이티브 빌드 없음)
   · 실시간: WebSocket /ws (ws)  · 웹푸시: web-push + VAPID(자동 생성)
   · 정적 파일: public/ (index.html, admin.html, app.js, admin.js, sw.js …)
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const initSqlJs = require('sql.js');
const { WebSocketServer } = require('ws');
const webpush = require('web-push');
const SEEDS = require('./seeds.js');
const KOREA_REGIONS = require('./lib/korea-regions.json');
const POINTS = require('./lib/points-core.js');
const ADMIN_GUARD = require('./lib/admin-guard.js');
const EMOTICONS = require('./lib/emoticons.js');
const MES = require('./lib/mes.js');
const BROWSER_MONITOR_LIB = require('./lib/browserMonitor.js');

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'dongnetalk.sqlite');
/* 채팅방 첨부(사진·파일) 저장소 — data/ 안에 두어 deploy-zip 의 data 보존 규칙을 그대로 따른다 */
const UPLOADS_DIR = path.join(DATA_DIR, 'uploads');
const PUBLIC_DIR = path.join(ROOT, 'public');
/* 첨부 허용 형식·용량 (서버 단일 기준 · public/app.js 도 같은 목록으로 1차 검사) */
const ATT_IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
const ATT_DOC_EXTS = ['.pdf', '.txt', '.csv', '.zip', '.hwp', '.hwpx', '.doc', '.docx', '.xls', '.xlsx', '.ppt', '.pptx'];
const ATT_IMAGE_MAX = 10 * 1024 * 1024;   // 사진 10 MB
const ATT_FILE_MAX = 15 * 1024 * 1024;    // 문서·파일 15 MB
/* base64 JSON 본문 한도 — 15MB 파일(약 20MB base64) + 여유 */
const UPLOAD_JSON_LIMIT = Math.ceil(ATT_FILE_MAX * 4 / 3) + 1024 * 1024;
const ATT_MIME = {
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif',
  '.pdf': 'application/pdf', '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip', '.hwp': 'application/x-hwp', '.hwpx': 'application/haansofthwpx',
  '.doc': 'application/msword', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel', '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.ppt': 'application/vnd.ms-powerpoint', '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
};
const PORT = Number(process.env.PORT) || 3001;
/* 🌐 브라우저 모니터 — 홈서버 browser-agent(127.0.0.1:3006) 내부 프록시.
   BROWSER_AGENT_TOKEN 은 서버 내부에서만 쓰고 응답·로그에 절대 남기지 않는다. */
const browserMonitor = BROWSER_MONITOR_LIB.createBrowserMonitor({ getEnv: () => process.env });
/* 데모(더미) 시드 — 운영 기본값은 꺼짐. 개발·테스트에서만 SEED_DEMO=1 로 켠다.
   NODE_ENV=production 이면 SEED_DEMO=1 이어도 시드하지 않는다(운영에서 더미 방·토크·회원 재생성 금지). */
const DEMO_SEED = process.env.SEED_DEMO === '1' && process.env.NODE_ENV !== 'production';

/* .env (선택) — KEY=VALUE 한 줄씩 */
(function loadEnv() {
  const f = path.join(ROOT, '.env');
  if (!fs.existsSync(f)) return;
  fs.readFileSync(f, 'utf8').split(/\r?\n/).forEach((line) => {
    const t = line.trim();
    if (!t || t[0] === '#') return;
    const i = t.indexOf('=');
    if (i < 1) return;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if ((v[0] === '"' && v[v.length - 1] === '"') || (v[0] === "'" && v[v.length - 1] === "'")) v = v.slice(1, -1);
    if (!(k in process.env)) process.env[k] = v;
  });
})();

fs.mkdirSync(DATA_DIR, { recursive: true });

/* ── 상수 ─────────────────────────────────────────────────────────── */
const CATS = ['동네수다', '맛집/카페', '운동/산책', '정보/나눔', '번개모임'];
const TAGS = ['산책', '맛집', '운동', '동네소식', '취미', '반려동물'];
const COOKIE_NAME = 'dt_sid';
/* 전국 GPS 역지오코딩 — 무료 OpenStreetMap Nominatim (오설정 시 .env 의 NOMINATIM_URL 로 교체 가능) */
const NOMINATIM_URL = process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org/reverse';
/* 전국 지역 검색 — Nominatim search (무료). NOMINATIM_URL 이 /reverse 면 같은 주소의 /search 를 쓴다. */
const NOMINATIM_SEARCH_URL = process.env.NOMINATIM_SEARCH_URL || NOMINATIM_URL.replace(/\/reverse\/?$/i, '/search');
const NOMINATIM_UA = 'DongneTalk/1.0 (https://dtalk.apexscalping.com)';
const GEO_FAST_RADIUS_M = 1500;     // DB areas 에서 먼저 찾는 반경(1.5km)
const GEO_FALLBACK_RADIUS_M = 25000; // Nominatim 장애 시 가장 가까운 기존 동네로 폴백하는 최대 거리
const GEO_SEARCH_CACHE_TTL_MS = 24 * 3600 * 1000;  // 검색 성공 캐시 24시간
const GEO_SEARCH_FAIL_TTL_MS = 5 * 60 * 1000;      // 검색 실패 캐시 5분 (외부 API 폭주·장애 보호)
const GEO_SEARCH_MIN_INTERVAL_MS = 1100;           // Nominatim 약관: 초당 1회 이하
const LIVING_AREA_RADIUS_M = 15000;  // 반경 미지정 조회에서 함께 보여 주는 인접 생활권 반경(15km) — 같은 area_key 는 거리와 무관하게 항상 포함
/* 공개 도메인 — 초대 링크·동적 Open Graph(og:url · og:image)의 기준 주소. 필요하면 .env 의 DTALK_PUBLIC_ORIGIN 으로 바꾼다. */
const PUBLIC_ORIGIN = String(process.env.DTALK_PUBLIC_ORIGIN || 'https://dtalk.apexscalping.com').replace(/\/+$/, '');
/* 토스페이먼츠 결제 승인 API 기준 주소 — 테스트에서는 로컬 목 서버로 바꿀 수 있다 */
const TOSS_PAYMENTS_API_BASE = String(process.env.TOSS_PAYMENTS_API_BASE || 'https://api.tosspayments.com').replace(/\/+$/, '');
const OG_IMAGE_URL = PUBLIC_ORIGIN + '/icon-512.png';   // public/icon-512.png (512×512 앱 아이콘)
const OG_DEFAULT = {
  title: '동네톡 · 우리 동네 오픈채팅',
  description: '지금 내 동네 반경 안에서 열리는 오픈채팅. 정확한 위치는 공개하지 않고 동네 이름과 거리대만 보여 주는 위치 기반 동네 채팅 동네톡.',
  url: PUBLIC_ORIGIN + '/',
  image: OG_IMAGE_URL
};

/* 사기·외부 메신저 유도 패턴 — 프론트 app.js 와 같은 규칙 (서버 2차 검사) */
const SCAM_PATTERNS = [
  { label: '텔레그램', re: /텔레그램|텔레그람|텔레그렘|telegram|t\.me\//i },
  { label: '카톡 아이디', re: /카톡\s*(?:아이디|id|ID|주소|오픈)?|카카오톡\s*(?:아이디|id|ID)?|오픈채팅\s*(?:주소|링크)|kakao\s*(?:talk|id|아이디)?/i },
  { label: '선입금', re: /선\s*입금|먼저\s*입금|입금\s*후/ },
  { label: '계좌', re: /계좌|송금|이체\s*해|현금\s*거래/ },
  { label: '입금', re: /입금/ },
  { label: '조건', re: /조건/ },
  { label: '외부 메신저 유도', re: /외부\s*메신저|다른\s*앱|디엠|DM\s*주|쪽지\s*주/i },
  { label: '금전 유도', re: /고수익|리딩방|단기\s*알바|대환대출|선불\s*결제|상품권\s*결제/ },
  { label: '외부 링크', re: /https?:\/\/|www\.|bit\.ly/i }
];

/* ── 유틸 ─────────────────────────────────────────────────────────── */
function nid(prefix) { return prefix + crypto.randomBytes(8).toString('hex'); }
function now() { return Date.now(); }
function jparse(s, dflt) { try { const v = JSON.parse(s); return v == null ? dflt : v; } catch (e) { return dflt; } }
function cleanTags(arr) {
  if (!Array.isArray(arr)) return [];
  const out = [];
  arr.forEach((t) => { if (typeof t === 'string' && TAGS.indexOf(t) !== -1 && out.indexOf(t) === -1) out.push(t); });
  return out.slice(0, 3);
}
function tagToCat(tag) {
  if (tag === '맛집') return '맛집/카페';
  if (tag === '산책' || tag === '운동') return '운동/산책';
  if (tag === '취미') return '번개모임';
  return '동네수다';
}
function detectScam(text) {
  const s = String(text || '');
  for (let i = 0; i < SCAM_PATTERNS.length; i++) if (SCAM_PATTERNS[i].re.test(s)) return SCAM_PATTERNS[i].label;
  let idx = -1;
  while ((idx = s.indexOf('라인', idx + 1)) !== -1) {
    const prev = s.charAt(idx - 1);
    if (prev !== '온' && prev !== '프' && prev !== '임') return '라인';
  }
  return null;
}
function validEmail(e) { return /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(e); }
/* HTML 속성·텍스트 이스케이프 — OG 메타태그·초대 문구에 방 이름·동네를 넣을 때 XSS 를 막는다 */
function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
/* 동네 표시 이름 — 시·도 > 시·군·구 > 읍·면·동 중 겹치는 이름은 한 번만 (예: 울산광역시 동구) */
function areaDisplayLabel(areaKey, fallbackDong) {
  const a = allAreas().find((x) => x.key === areaKey) || null;
  const seen = new Set();
  const parts = [];
  if (a) {
    [a.city, a.district, a.dong].forEach((v) => {
      v = String(v || '').trim();
      if (v && !seen.has(v)) { seen.add(v); parts.push(v); }
    });
  }
  if (!parts.length && fallbackDong) parts.push(String(fallbackDong).trim());
  return parts.join(' ');
}
/* 동네의 짧은 이름 (읍·면·동 → 시·군·구 → 시) — 초대 목록에 좌표 없이 표시용 */
function areaShortLabel(areaKey) {
  const a = allAreas().find((x) => x.key === areaKey);
  if (!a) return '';
  return String(a.dong || a.district || a.city || '').trim();
}
/* ── areas (동적 동네) — 서버 기동 시 SEEDS.AREAS 를 DB areas 에 시드하고,
      GPS 로 새 동네가 잡히면 DB 에 동적으로 추가한다. ── */
let areaCache = null;
function invalidateAreas() { areaCache = null; }
function allAreas() {
  if (areaCache) return areaCache;
  areaCache = q('SELECT * FROM areas ORDER BY rowid ASC');
  return areaCache;
}
function validArea(k) { return allAreas().some((a) => a.key === k); }
function areaOf(k) { const list = allAreas(); return list.find((a) => a.key === k) || list[0] || SEEDS.AREAS[0]; }
function areaCenter(areaKey) {
  const a = areaOf(areaKey);
  if (!a || !isFinite(Number(a.lat)) || !isFinite(Number(a.lng))) return null;
  return { lat: Number(a.lat), lng: Number(a.lng) };
}
function round3(v) { return Math.round(Number(v) * 1000) / 1000; }
function validCoords(lat, lng) {
  return typeof lat === 'number' && typeof lng === 'number' && isFinite(lat) && isFinite(lng) &&
    Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
}
function parseCoordsParams(sp) {
  if (!sp || sp.get('lat') === null || sp.get('lng') === null) return null;
  const lat = Number(sp.get('lat')), lng = Number(sp.get('lng'));
  return validCoords(lat, lng) ? { lat, lng } : null;
}
/* 기준 좌표(동네 중심)에서 meters 만큼 bearing(도) 방향으로 떨어진 좌표 — 시드·이관용 */
function offsetCoord(lat, lng, meters, bearingDeg) {
  const R = 6371000, br = bearingDeg * Math.PI / 180;
  const dLat = (meters * Math.cos(br)) / R * 180 / Math.PI;
  const dLng = (meters * Math.sin(br)) / (R * Math.cos(lat * Math.PI / 180)) * 180 / Math.PI;
  return [lat + dLat, lng + dLng];
}
function seedBearing(str) {
  let h = 0;
  const s = String(str || 'dongnetalk');
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 3600;
  return h / 10;
}
function nearestArea(lat, lng, maxM) {
  let best = null, bestD = Infinity;
  allAreas().forEach((a) => {
    const d = haversineM(lat, lng, Number(a.lat), Number(a.lng));
    if (d < bestD) { bestD = d; best = a; }
  });
  if (!best || !isFinite(bestD) || (maxM && bestD > maxM)) return null;
  return { area: best, distance: bestD };
}
function haversineM(aLat, aLng, bLat, bLng) {
  const R = 6371000, toRad = Math.PI / 180;
  const dLat = (bLat - aLat) * toRad, dLng = (bLng - aLng) * toRad;
  const s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}
function distanceBand(meters) {
  if (meters < 500) return '500m 이내';
  if (meters < 1000) return Math.round(meters / 100) * 100 + 'm';
  return (meters / 1000).toFixed(1) + 'km';
}
/* 조회자 위치(loc)와 방·토크 좌표(내부 저장) 사이의 실제 Haversine 거리.
   응답으로는 100m 단위로 반올림한 distanceM 과 distanceBand 만 내보낸다. */
function itemDistanceM(row, loc) {
  if (!row || !loc) return 0;
  let lat = Number(row.lat), lng = Number(row.lng);
  if (!isFinite(lat) || !isFinite(lng)) {
    const c = areaCenter(row.area_key);
    if (!c) return 0;
    lat = c.lat; lng = c.lng;
  }
  return haversineM(loc.lat, loc.lng, lat, lng);
}
/* 같은 area_key 이거나 기준 위치(loc)에서 생활권 반경(LIVING_AREA_RADIUS_M) 이내인 인접 동네 항목인지.
   반경 미지정 목록에서 내 동네 방·토크는 항상 보이고, 옆 구·동의 방·토크는
   15km 이내일 때만 거리순으로 함께 보여 준다 (서울 강남 ↔ 울산 동구 같은 원거리는 섞이지 않음). */
function inLivingArea(row, areaKey, loc) {
  if (!row) return false;
  if (row.area_key === areaKey) return true;
  if (!loc) return false;
  return itemDistanceM(row, loc) <= LIVING_AREA_RADIUS_M;
}
/* WebSocket 브로드캐스트용: 구독 중인 사용자의 동네(areaKey)가 이 방·토크의 생활권 안인지 */
function areaInLivingRange(areaKey, row) {
  if (!areaKey || !row) return false;
  if (areaKey === row.area_key) return true;
  const c = areaCenter(areaKey);
  if (!c) return false;
  return itemDistanceM(row, c) <= LIVING_AREA_RADIUS_M;
}
function livingRoomRows(areaKey, loc) {
  return q('SELECT * FROM rooms WHERE deleted_at IS NULL ORDER BY created_at ASC')
    .filter((r) => inLivingArea(r, areaKey, loc));
}
function livingTalkRows(areaKey, loc) {
  return q('SELECT * FROM talks WHERE deleted_at IS NULL AND hidden_at IS NULL ORDER BY ts DESC')
    .filter((t) => inLivingArea(t, areaKey, loc));
}
/* 요청의 ?lat=&lng= 우선, 없으면 조회 대상 동네(areaKey) 중심, 없으면 로그인 회원의 동네 중심.
   회원이 다른 동네를 둘러보거나 초대 링크로 들어와도 요청 동네 중심을 기준으로 거리를 잰다. */
function viewerLocFor(url, viewer, areaKey) {
  const qloc = parseCoordsParams(url && url.searchParams);
  if (qloc) return qloc;
  const ac = areaKey && validArea(areaKey) ? areaCenter(areaKey) : null;
  if (ac) return ac;
  if (viewer && viewer.area_key && validArea(viewer.area_key)) {
    const c = areaCenter(viewer.area_key);
    if (c) return c;
  }
  return null;
}
/* WebSocket 수신자 기준 위치 — 수신자가 보고 있는 동네 중심(없으면 방·토크의 동네 중심) */
function wsViewerLoc(ws, row) {
  const c = ws && ws._areaKey ? areaCenter(ws._areaKey) : null;
  return c || (row ? areaCenter(row.area_key) : null);
}
/* 방 상세·메시지 조회 기준 위치 — ?lat&lng → 명시된 ?area → 회원 동네 → 방이 속한 동네 중심.
   다른 동네·비로그인에서 방을 직접 열어도 그 방 동네 기준 거리로 보인다. */
function roomViewerLoc(url, viewer, row, areaParam) {
  const qloc = parseCoordsParams(url && url.searchParams);
  if (qloc) return qloc;
  if (areaParam && validArea(areaParam)) return areaCenter(areaParam);
  if (viewer && viewer.area_key && validArea(viewer.area_key)) {
    const vc = areaCenter(viewer.area_key);
    if (vc) return vc;
  }
  return row ? areaCenter(row.area_key) : null;
}

/* ── DB (sql.js) ──────────────────────────────────────────────────── */
let SQL = null;
let db = null;
let dirty = false;
let persistTimer = null;

function markDirty() {
  dirty = true;
  if (!persistTimer) persistTimer = setTimeout(() => { persistTimer = null; persistNow(); }, 120);
}
function persistNow() {
  if (!db) return;
  try {
    const buf = Buffer.from(db.export());
    const tmp = DB_FILE + '.tmp';
    fs.writeFileSync(tmp, buf);
    try {
      fs.renameSync(tmp, DB_FILE);
    } catch (e) {
      // Windows 일부 환경에서 rename 이 일시적으로 막히면 직접 덮어쓰기
      fs.writeFileSync(DB_FILE, buf);
      try { fs.unlinkSync(tmp); } catch (err) {}
    }
    dirty = false;
  } catch (e) {
    console.error('[db] 저장 실패:', e.message);
  }
}
function q(sql, params) {
  const st = db.prepare(sql);
  try {
    if (params) st.bind(params);
    const rows = [];
    while (st.step()) rows.push(st.getAsObject());
    return rows;
  } finally { st.free(); }
}
function q1(sql, params) { const r = q(sql, params); return r[0] || null; }
function run(sql, params) { db.run(sql, params || []); markDirty(); }
function lastId() { const r = q1('SELECT last_insert_rowid() AS id'); return r ? Number(r.id) : 0; }

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, google_sub TEXT UNIQUE, toss_anon_key TEXT UNIQUE, email TEXT, nickname TEXT NOT NULL, avatar_url TEXT, google_avatar_url TEXT,
  interest_tags TEXT NOT NULL DEFAULT '[]', area_key TEXT, onboarded_at INTEGER,
  age INTEGER, gender TEXT, bio TEXT,
  role TEXT NOT NULL DEFAULT 'user', status TEXT NOT NULL DEFAULT 'active', suspended_at INTEGER,
  created_at INTEGER NOT NULL, last_login_at INTEGER
);
CREATE INDEX IF NOT EXISTS users_google_sub_idx ON users(google_sub);
CREATE INDEX IF NOT EXISTS users_email_idx ON users(email);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS rooms (
  id TEXT PRIMARY KEY, area_key TEXT NOT NULL, cat TEXT NOT NULL, title TEXT NOT NULL, intro TEXT,
  radius INTEGER NOT NULL DEFAULT 1000, d INTEGER NOT NULL DEFAULT 0, dong TEXT,
  max_members INTEGER, tags TEXT NOT NULL DEFAULT '[]',
  owner_id TEXT, host_uid TEXT, host_nick TEXT, host_photo TEXT,
  demo INTEGER NOT NULL DEFAULT 0, members_base INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL, closed_at INTEGER, closed_by TEXT, deleted_at INTEGER,
  from_talk_id TEXT, lat REAL, lng REAL
);
CREATE INDEX IF NOT EXISTS rooms_area_idx ON rooms(area_key, created_at);
CREATE TABLE IF NOT EXISTS room_members (
  room_id TEXT NOT NULL, user_id TEXT NOT NULL, joined_at INTEGER NOT NULL,
  PRIMARY KEY(room_id, user_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL, user_id TEXT NOT NULL, nick TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '', img TEXT, ts INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0,
  hidden_at INTEGER, hidden_by TEXT, deleted_at INTEGER,
  msg_type TEXT DEFAULT 'text', attachment_url TEXT, attachment_name TEXT, attachment_size INTEGER, attachment_mime TEXT
);
CREATE INDEX IF NOT EXISTS messages_room_ts_idx ON messages(room_id, ts);
CREATE TABLE IF NOT EXISTS talks (
  id TEXT PRIMARY KEY, area_key TEXT NOT NULL, user_id TEXT NOT NULL, nick TEXT NOT NULL,
  title TEXT, body TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]', dong TEXT, d INTEGER NOT NULL DEFAULT 0,
  ts INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0, hidden_at INTEGER, deleted_at INTEGER, lat REAL, lng REAL
);
CREATE INDEX IF NOT EXISTS talks_area_idx ON talks(area_key, ts);
CREATE TABLE IF NOT EXISTS talk_comments (
  id TEXT PRIMARY KEY, talk_id TEXT NOT NULL, user_id TEXT, nick TEXT NOT NULL, body TEXT NOT NULL,
  ts INTEGER NOT NULL, demo INTEGER NOT NULL DEFAULT 0, hidden_at INTEGER, deleted_at INTEGER
);
CREATE INDEX IF NOT EXISTS talk_comments_talk_idx ON talk_comments(talk_id, ts);
CREATE TABLE IF NOT EXISTS talk_rooms (talk_id TEXT PRIMARY KEY, room_id TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS reports (
  id TEXT PRIMARY KEY, reporter_id TEXT NOT NULL, target_uid TEXT, target_nick TEXT,
  message_id TEXT, room_id TEXT, room_title TEXT, reason TEXT NOT NULL, msg_text TEXT,
  context_msgs TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'pending', result TEXT,
  created_at INTEGER NOT NULL, resolved_at INTEGER, resolved_by TEXT,
  target_type TEXT NOT NULL DEFAULT 'message', talk_id TEXT, talk_comment_id TEXT
);
CREATE TABLE IF NOT EXISTS blocks (
  user_id TEXT NOT NULL, blocked_user_id TEXT NOT NULL, blocked_nick TEXT, created_at INTEGER NOT NULL,
  PRIMARY KEY(user_id, blocked_user_id)
);
CREATE TABLE IF NOT EXISTS room_kicks (
  room_id TEXT NOT NULL, user_id TEXT NOT NULL, by_user TEXT, created_at INTEGER NOT NULL,
  PRIMARY KEY(room_id, user_id)
);
CREATE TABLE IF NOT EXISTS banned_words (
  id INTEGER PRIMARY KEY AUTOINCREMENT, word TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER);
CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT, admin_id TEXT, action TEXT NOT NULL, target_type TEXT,
  target_id TEXT, detail TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS push_subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL, auth TEXT NOT NULL, user_agent TEXT, created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL, failed_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS muted_rooms (
  user_id TEXT NOT NULL, room_id TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY(user_id, room_id)
);
CREATE TABLE IF NOT EXISTS oauth_states (
  state TEXT PRIMARY KEY, code_verifier TEXT, next TEXT, created_at INTEGER NOT NULL, client TEXT NOT NULL DEFAULT 'web'
);
CREATE TABLE IF NOT EXISTS app_exchange_codes (
  code_hash TEXT PRIMARY KEY, session_id TEXT NOT NULL, next TEXT, created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL, used_at INTEGER
);
CREATE TABLE IF NOT EXISTS areas (
  key TEXT PRIMARY KEY, city TEXT NOT NULL DEFAULT '', district TEXT NOT NULL DEFAULT '', dong TEXT NOT NULL DEFAULT '',
  online INTEGER NOT NULL DEFAULT 0, lat REAL, lng REAL, source TEXT NOT NULL DEFAULT 'seed', created_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS geo_cache (
  key TEXT PRIMARY KEY, area_key TEXT, ok INTEGER NOT NULL DEFAULT 0,
  city TEXT, district TEXT, dong TEXT, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS room_invites (
  id TEXT PRIMARY KEY, room_id TEXT NOT NULL, from_user_id TEXT NOT NULL, to_user_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending', created_at INTEGER NOT NULL, responded_at INTEGER
);
CREATE INDEX IF NOT EXISTS room_invites_to_idx ON room_invites(to_user_id, status);
CREATE INDEX IF NOT EXISTS room_invites_room_idx ON room_invites(room_id, to_user_id);
CREATE TABLE IF NOT EXISTS point_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  payment_enabled INTEGER NOT NULL DEFAULT 0,
  toss_mode TEXT NOT NULL DEFAULT 'sandbox',
  toss_client_key TEXT NOT NULL DEFAULT '',
  toss_secret_key TEXT NOT NULL DEFAULT '',
  toss_inapp_skus TEXT NOT NULL DEFAULT '',
  points_per_krw INTEGER NOT NULL DEFAULT 1,
  entry_cost_points INTEGER NOT NULL DEFAULT 100,
  checkin_enabled INTEGER NOT NULL DEFAULT 1,
  checkin_reward_points INTEGER NOT NULL DEFAULT 50,
  create_room_enabled INTEGER NOT NULL DEFAULT 1,
  create_room_reward_points INTEGER NOT NULL DEFAULT 100,
  create_room_reward_daily_cap INTEGER NOT NULL DEFAULT 3,
  signup_reward_points INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS point_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  delta INTEGER NOT NULL,
  balance_after INTEGER NOT NULL,
  type TEXT NOT NULL,
  reason TEXT,
  room_id TEXT,
  ref_id TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS point_ledger_user_idx ON point_ledger(user_id, created_at);
CREATE INDEX IF NOT EXISTS point_ledger_created_idx ON point_ledger(created_at);
CREATE TABLE IF NOT EXISTS point_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  order_id TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  payment_key TEXT,
  amount INTEGER NOT NULL,
  points INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'ready',
  provider TEXT,
  raw_status TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER
);
CREATE INDEX IF NOT EXISTS point_payments_user_idx ON point_payments(user_id, created_at);
CREATE TABLE IF NOT EXISTS mes_apps (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'home_app',
  version TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  review_status TEXT NOT NULL DEFAULT '',
  users_count INTEGER,
  users_note TEXT NOT NULL DEFAULT '',
  service_url TEXT NOT NULL DEFAULT '',
  repo_url TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  stats_json TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
`;

function ensureColumn(table, col, ddl) {
  try {
    const cols = q('PRAGMA table_info(' + table + ')').map((r) => r.name);
    if (cols.indexOf(col) === -1) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + col + ' ' + ddl);
  } catch (e) { console.warn('[db] 컬럼 추가 실패 ' + table + '.' + col + ':', e.message); }
}

async function initDb() {
  SQL = await initSqlJs({ locateFile: (f) => path.join(ROOT, 'node_modules', 'sql.js', 'dist', f) });
  if (fs.existsSync(DB_FILE)) {
    db = new SQL.Database(new Uint8Array(fs.readFileSync(DB_FILE)));
  } else {
    db = new SQL.Database();
  }
  db.exec(SCHEMA);
  // 기존 DB 파일(sqlite)에도 좌표 컬럼을 마이그레이션한다
  ensureColumn('rooms', 'lat', 'REAL');
  ensureColumn('rooms', 'lng', 'REAL');
  ensureColumn('talks', 'lat', 'REAL');
  ensureColumn('talks', 'lng', 'REAL');
  // 토스 미니앱 사용자 식별(anonKey) 컬럼 예약 — mTLS 교환 연결은 공수달력 패턴 확정 후 (TOSS_MINIAPP_REVIEW.md)
  ensureColumn('users', 'toss_anon_key', 'TEXT');
  try { db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_toss_anon_key_idx ON users(toss_anon_key)'); } catch (e) {}
  // 신고 대상 확장(방·메시지·토크·토크 댓글) — 기존 신고 행은 저장된 대상 값으로 target_type 을 채운다
  ensureColumn('reports', 'target_type', 'TEXT');
  ensureColumn('reports', 'talk_id', 'TEXT');
  ensureColumn('reports', 'talk_comment_id', 'TEXT');
  // 전국 지역 검색 결과 캐시(좌표 포함 — 응답에는 절대 내보내지 않는다)
  ensureColumn('geo_cache', 'payload', 'TEXT');
  // 안드로이드 앱 Google 로그인(외부 브라우저 → 앱 WebView 세션 넘김) 흐름 구분 컬럼
  ensureColumn('oauth_states', 'client', "TEXT NOT NULL DEFAULT 'web'");
  // 포인트·과금 마이그레이션 (기존 users 행은 points 0 으로 채워진다 · 반복 실행해도 안전)
  ensureColumn('users', 'points', 'INTEGER DEFAULT 0');
  ensureColumn('users', 'active_room_id', 'TEXT');
  ensureColumn('users', 'last_checkin_date', 'TEXT');
  // 프로필 확장(나이·성별·한 줄 소개) — 기존 회원은 NULL 로 시작한다
  ensureColumn('users', 'age', 'INTEGER');
  ensureColumn('users', 'gender', 'TEXT');
  ensureColumn('users', 'bio', 'TEXT');
  // 구글 로그인 사진 원본 — 프로필 사진을 지웠을 때 '구글 사진으로 되돌리기' 용
  ensureColumn('users', 'google_avatar_url', 'TEXT');
  // 이 컬럼이 생기기 전에 가입·로그인한 구글 회원은 avatar_url 에 구글 계정 사진 URL 이 들어 있으므로
  // google_avatar_url 을 한 번 채워 준다(커스텀 사진 data:image/ 는 건드리지 않는다 · 매 시작마다 안전한 조건부 UPDATE)
  run("UPDATE users SET google_avatar_url = avatar_url WHERE (google_avatar_url IS NULL OR google_avatar_url = '') AND google_sub IS NOT NULL AND avatar_url LIKE 'https://%'");
  // 채팅방 사진·파일 첨부 + 이모티콘(스티커) 메시지 — 기존 행은 'text' 로 채워진다
  ensureColumn('messages', 'msg_type', "TEXT DEFAULT 'text'");
  ensureColumn('messages', 'attachment_url', 'TEXT');
  ensureColumn('messages', 'attachment_name', 'TEXT');
  ensureColumn('messages', 'attachment_size', 'INTEGER');
  ensureColumn('messages', 'attachment_mime', 'TEXT');
  ensureColumn('point_settings', 'toss_mode', "TEXT NOT NULL DEFAULT 'sandbox'");
  ensureColumn('point_settings', 'toss_client_key', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('point_settings', 'toss_secret_key', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('point_settings', 'toss_inapp_skus', "TEXT NOT NULL DEFAULT ''");
  ensureColumn('point_settings', 'points_per_krw', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('point_settings', 'entry_cost_points', 'INTEGER NOT NULL DEFAULT 100');
  ensureColumn('point_settings', 'checkin_enabled', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('point_settings', 'checkin_reward_points', 'INTEGER NOT NULL DEFAULT 50');
  ensureColumn('point_settings', 'create_room_enabled', 'INTEGER NOT NULL DEFAULT 1');
  ensureColumn('point_settings', 'create_room_reward_points', 'INTEGER NOT NULL DEFAULT 100');
  ensureColumn('point_settings', 'create_room_reward_daily_cap', 'INTEGER NOT NULL DEFAULT 3');
  ensureColumn('point_settings', 'signup_reward_points', 'INTEGER NOT NULL DEFAULT 0');
  ensurePointSettingsRow();
  run("UPDATE reports SET target_type = CASE WHEN message_id IS NOT NULL THEN 'message' WHEN talk_comment_id IS NOT NULL THEN 'talk_comment' WHEN talk_id IS NOT NULL THEN 'talk' ELSE 'room' END WHERE target_type IS NULL OR target_type = ''");
  // AppMES 토스 상세 통계(일별 신규·유입 경로·리텐션·OS/성별) — 기존 DB 자동 마이그레이션(기본값 '') */
  ensureColumn('mes_apps', 'stats_json', "TEXT NOT NULL DEFAULT ''");
  seedMesAppsIfEmpty();
  persistNow();
}

/* ── 🎛️ 통합 관리(AppMES) — mes_apps 시드·조회 ─────────────────────────
   테이블이 비어 있을 때만 2026-12-30 기준 실제 확인값으로 시드한다.
   관리자가 수정·삭제한 뒤 재기동해도 다시 채워 넣지 않는다. */
function seedMesAppsIfEmpty() {
  const cnt = q1('SELECT COUNT(*) AS n FROM mes_apps');
  if (cnt && Number(cnt.n) > 0) { migrateBiseoAppOnce(); return; }
  const t = now();
  MES.MES_SEED_APPS.forEach((a, i) => {
    run('INSERT INTO mes_apps(id, name, category, version, platform, review_status, users_count, users_note, service_url, repo_url, note, sort_order, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [a.id, a.name, a.category, a.version, a.platform, a.review_status, a.users_count, a.users_note, a.service_url, a.repo_url, a.note, i + 1, t]);
  });
  setSetting('mes_biseo_seed_done', 1);
}
/* 2027-01-02 비서톡 행을 mes_apps 에 한 번만 추가한다.
   · 기존 행·관리자가 수정한 값은 그대로 두고 sort_order 맨 뒤에 비서톡 행만 새로 넣는다.
   · settings 'mes_biseo_seed_done' 플래그로 한 번만 실행 — 관리자가 비서톡 행을 지우면 다시 넣지 않는다. */
function migrateBiseoAppOnce() {
  if (getSetting('mes_biseo_seed_done', 0)) return;
  const exists = q1("SELECT 1 AS x FROM mes_apps WHERE id = 'biseotalk'");
  if (!exists) {
    const seed = MES.MES_SEED_APPS.filter((a) => a.id === 'biseotalk')[0];
    if (seed) {
      const mx = q1('SELECT COALESCE(MAX(sort_order), 0) AS mx FROM mes_apps');
      run('INSERT INTO mes_apps(id, name, category, version, platform, review_status, users_count, users_note, service_url, repo_url, note, sort_order, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [seed.id, seed.name, seed.category, seed.version, seed.platform, seed.review_status, seed.users_count, seed.users_note, seed.service_url, seed.repo_url, seed.note, (Number(mx && mx.mx) || 0) + 1, now()]);
    }
  }
  setSetting('mes_biseo_seed_done', 1);
}
function mesAppsList() {
  return q('SELECT * FROM mes_apps ORDER BY sort_order ASC, updated_at ASC, name ASC').map(MES.rowToApp);
}
/* 토스 콘솔 자동 동기화 마지막 기록 — settings key 'mes_toss_sync' (AppMES 화면의 '토스 자동 갱신 기준일') */
function mesTossSyncView() {
  const v = getSetting('mes_toss_sync', null);
  if (!v || typeof v !== 'object') return null;
  return {
    at: Number(v.at) || 0,
    statsDate: typeof v.statsDate === 'string' ? v.statsDate : '',
    via: typeof v.via === 'string' ? v.via : '',
    changed: Number(v.changed) || 0
  };
}

/* ── areas 시드 · 좌표 이관 ─────────────────────────────────────── */
function seedAreas() {
  const t = now();
  let added = 0;
  SEEDS.AREAS.forEach((a) => {
    if (q1('SELECT 1 AS x FROM areas WHERE key = ?', [a.key])) return;
    run('INSERT INTO areas(key, city, district, dong, online, lat, lng, source, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [a.key, a.city || '', a.district || '', a.dong || '', Number(a.online) || 0, a.lat, a.lng, 'seed', t]);
    added++;
  });
  if (added) invalidateAreas();
}
/* 시드·기존 DB 의 방·토크에 내부용 좌표를 채워 넣는다.
   시드 거리 d(m) 만큼 동네 중심에서 결정적인 방향으로 떨어뜨려 실제 거리와 맞춘다. */
function backfillCoordinates() {
  let changed = 0;
  [['rooms', 'SELECT id, area_key, d, lat, lng FROM rooms WHERE lat IS NULL OR lng IS NULL'],
   ['talks', 'SELECT id, area_key, d, lat, lng FROM talks WHERE lat IS NULL OR lng IS NULL']].forEach((pair) => {
    q(pair[1]).forEach((row) => {
      const c = areaCenter(row.area_key);
      if (!c) return;
      const d = Math.max(0, Number(row.d) || 0);
      const pos = d > 0 ? offsetCoord(c.lat, c.lng, d, seedBearing(row.id)) : [c.lat, c.lng];
      run('UPDATE ' + pair[0] + ' SET lat = ?, lng = ? WHERE id = ?',
        [d > 0 ? round3(pos[0]) : pos[0], d > 0 ? round3(pos[1]) : pos[1], row.id]);
      changed++;
    });
  });
  if (changed) console.log('[geo] 내부 좌표 이관 완료 — ' + changed + '건');
}

/* ── settings ─────────────────────────────────────────────────────── */
function getSetting(key, dflt) {
  const r = q1('SELECT value FROM settings WHERE key = ?', [key]);
  if (!r) return dflt;
  const v = jparse(r.value, undefined);
  return v === undefined ? dflt : v;
}
function setSetting(key, val) {
  db.run('INSERT INTO settings(key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
    [key, JSON.stringify(val), now()]);
  markDirty();
}

/* ── 상단 공지 배너 (관리자 페이지에서 켜고 끄는 동적 공지) ─────────────
   기본값은 OFF. 예전 하드코딩 '서버 이전 작업 안내' 배너는 제거됐다.
   settings 테이블 key='site_notice' 에 JSON 으로 저장하며, 저장할 때마다
   version 을 올려 사용자가 × 로 닫아 둔 공지도 새로 저장하면 다시 보이게 한다. */
const SITE_NOTICE_TONES = ['warn', 'info', 'alert'];
const SITE_NOTICE_LIMITS = { title: 60, body: 300 };
function getSiteNotice() {
  const raw = getSetting('site_notice', null) || {};
  const tone = SITE_NOTICE_TONES.indexOf(raw.tone) !== -1 ? raw.tone : 'warn';
  return {
    enabled: raw.enabled === true,
    title: typeof raw.title === 'string' ? raw.title : '',
    body: typeof raw.body === 'string' ? raw.body : '',
    dismissible: raw.dismissible !== false,
    tone,
    version: Number(raw.version) || 0,
    updated_at: Number(raw.updated_at) || 0,
    updated_by: raw.updated_by || null
  };
}
function publicSiteNotice() {
  const n = getSiteNotice();
  const show = n.enabled && !!(n.title || n.body);
  return { enabled: show, title: n.title, body: n.body, dismissible: n.dismissible, tone: n.tone, version: n.version };
}
function siteNoticeAdminView() {
  const n = getSiteNotice();
  return {
    enabled: n.enabled, title: n.title, body: n.body, dismissible: n.dismissible, tone: n.tone,
    version: n.version, shown: !!(n.enabled && (n.title || n.body)),
    updatedAt: n.updated_at || null, updatedBy: n.updated_by || null
  };
}
function validateSiteNoticePatch(b) {
  const errors = [];
  const out = {};
  if (b.enabled !== undefined) out.enabled = (b.enabled === true || b.enabled === 1 || b.enabled === '1' || b.enabled === 'true');
  if (b.title !== undefined) {
    const t = String(b.title == null ? '' : b.title).trim();
    if (t.length > SITE_NOTICE_LIMITS.title) errors.push({ field: 'title', message: '제목은 ' + SITE_NOTICE_LIMITS.title + '자까지 입력할 수 있어요' });
    out.title = t;
  }
  if (b.body !== undefined) {
    const t = String(b.body == null ? '' : b.body).trim();
    if (t.length > SITE_NOTICE_LIMITS.body) errors.push({ field: 'body', message: '내용은 ' + SITE_NOTICE_LIMITS.body + '자까지 입력할 수 있어요' });
    out.body = t;
  }
  if (b.dismissible !== undefined) out.dismissible = !(b.dismissible === false || b.dismissible === 0 || b.dismissible === '0' || b.dismissible === 'false');
  if (b.tone !== undefined) {
    const tone = String(b.tone || '').trim();
    if (SITE_NOTICE_TONES.indexOf(tone) === -1) errors.push({ field: 'tone', message: '스타일은 warn / info / alert 중 하나여야 해요' });
    else out.tone = tone;
  }
  return { errors, patch: out };
}

/* ── 비밀값 암호화 (AES-256-GCM) ─────────────────────────────────── */
let cachedKey = null;
function encKey() {
  if (cachedKey) return cachedKey;
  if (process.env.AUTH_CONFIG_ENC_KEY) {
    let b = Buffer.from(process.env.AUTH_CONFIG_ENC_KEY, 'hex');
    if (b.length !== 32) b = Buffer.from(process.env.AUTH_CONFIG_ENC_KEY, 'base64');
    if (b.length === 32) { cachedKey = b; return cachedKey; }
  }
  const file = path.join(DATA_DIR, 'secret.key');
  if (fs.existsSync(file)) {
    const b = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'hex');
    if (b.length === 32) { cachedKey = b; return cachedKey; }
  }
  const b = crypto.randomBytes(32);
  fs.writeFileSync(file, b.toString('hex'), { mode: 0o600 });
  cachedKey = b;
  return cachedKey;
}
function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', encKey(), iv);
  const enc = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  const tag = c.getAuthTag();
  return 'v1:' + Buffer.concat([iv, tag, enc]).toString('base64');
}
function decryptSecret(enc) {
  try {
    if (!enc || enc.indexOf('v1:') !== 0) return '';
    const raw = Buffer.from(enc.slice(3), 'base64');
    const iv = raw.subarray(0, 12), tag = raw.subarray(12, 28), data = raw.subarray(28);
    const d = crypto.createDecipheriv('aes-256-gcm', encKey(), iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(data), d.final()]).toString('utf8');
  } catch (e) { return ''; }
}

/* ══ 포인트 · 과금 (point_settings / point_ledger / point_payments) ══
   핵심 원칙: payment_enabled = 0 이면 포인트 시스템 전체가 꺼진 상태다.
   · 방 입장 100% 무료 · 포인트 차감/원장 기록 없음
   · 출석체크 · 방 만들기 보상 · 가입 보상 · 충전 모두 동작하지 않음
   · 관리자 화면의 설정 조회·저장·수동 지급/차감·이력은 OFF 에서도 항상 가능 */
function runChanges(sql, params) {
  db.run(sql, params || []);
  const n = db.getRowsModified();
  markDirty();
  return n;
}
function ensurePointSettingsRow() {
  try {
    db.run('INSERT OR IGNORE INTO point_settings(id, payment_enabled, updated_at) VALUES (1, ?, ?)', [0, now()]);
    markDirty();
  } catch (e) { console.warn('[points] 기본 설정 생성 실패', e.message); }
}
function getPointSettings() {
  const row = q1('SELECT * FROM point_settings WHERE id = 1') || {};
  const out = {};
  Object.keys(POINTS.POINT_SETTING_DEFAULTS).forEach((k) => {
    const dv = POINTS.POINT_SETTING_DEFAULTS[k];
    let v = row[k];
    if (v === undefined || v === null) v = dv;
    out[k] = typeof dv === 'number' ? (isFinite(Number(v)) ? Number(v) : dv) : String(v);
  });
  out.updated_at = row.updated_at || null;
  out.updated_by = row.updated_by || null;
  return out;
}
/* 관리자 화면용 — Secret Key 평문은 절대 내려보내지 않고 설정 여부·끝 4자리만 보여 준다 */
function pointSettingsAdminView(s) {
  const secret = decryptSecret(s.toss_secret_key);
  return {
    paymentEnabled: !!s.payment_enabled,
    tossMode: s.toss_mode === 'live' ? 'live' : 'sandbox',
    tossClientKey: s.toss_client_key || '',
    tossSecretKey: '',
    hasSecretKey: !!secret,
    tossSecretKeyMasked: secret ? POINTS.maskSecret(secret) : '',
    tossReady: !!(s.toss_client_key && secret),
    tossInappSkus: s.toss_inapp_skus || '',
    tossInappSkuList: POINTS.parseSkuList(s.toss_inapp_skus),
    pointsPerKrw: s.points_per_krw,
    entryCostPoints: s.entry_cost_points,
    checkinEnabled: !!s.checkin_enabled,
    checkinRewardPoints: s.checkin_reward_points,
    createRoomEnabled: !!s.create_room_enabled,
    createRoomRewardPoints: s.create_room_reward_points,
    createRoomRewardDailyCap: s.create_room_reward_daily_cap,
    signupRewardPoints: s.signup_reward_points,
    updatedAt: s.updated_at || null,
    updatedBy: s.updated_by || null
  };
}
function pointBalanceOf(userId) {
  const u = q1('SELECT points FROM users WHERE id = ?', [userId]);
  const n = Number(u && u.points);
  return isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
function pointLedgerInsert(userId, delta, balanceAfter, type, reason, roomId, refId) {
  run('INSERT INTO point_ledger(user_id, delta, balance_after, type, reason, room_id, ref_id, created_at) VALUES (?,?,?,?,?,?,?,?)',
    [userId, delta, balanceAfter, type, reason || '', roomId || null, refId || null, now()]);
}
function serializeLedgerRow(r) {
  return {
    id: r.id, userId: r.user_id, delta: Number(r.delta) || 0, balanceAfter: Number(r.balance_after) || 0,
    type: r.type, reason: r.reason || '', roomId: r.room_id || null, refId: r.ref_id || null, createdAt: r.created_at
  };
}
function grantPoints(userId, amount, type, reason, roomId, refId) {
  const amt = Math.floor(Number(amount) || 0);
  if (!(amt > 0)) return { points: pointBalanceOf(userId), delta: 0 };
  const next = pointBalanceOf(userId) + amt;
  run('UPDATE users SET points = ? WHERE id = ?', [next, userId]);
  pointLedgerInsert(userId, amt, next, type, reason, roomId, refId);
  return { points: next, delta: amt };
}
/* 차감 — 잔액이 모자라면 null (원장 기록 없음) */
function debitPoints(userId, amount, type, reason, roomId, refId) {
  const amt = Math.floor(Number(amount) || 0);
  const cur = pointBalanceOf(userId);
  if (!(amt > 0)) return { points: cur, delta: 0 };
  if (cur < amt) return null;
  const next = cur - amt;
  run('UPDATE users SET points = ? WHERE id = ?', [next, userId]);
  pointLedgerInsert(userId, -amt, next, type, reason, roomId, refId);
  return { points: next, delta: -amt };
}
function createRoomRewardsUsedToday(userId) {
  const r = POINTS.kstDayRange(now());
  const row = q1("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'create_room' AND created_at >= ? AND created_at < ?", [userId, r.start, r.end]);
  return Number(row && row.n) || 0;
}
/* 가입 축하 포인트 — 과금 ON 이고 설정 > 0 일 때 계정당 1회만 */
function awardSignupRewardIfAny(userId) {
  const s = getPointSettings();
  if (!s.payment_enabled) return 0;
  const amt = Math.max(0, s.signup_reward_points);
  if (!(amt > 0)) return 0;
  if (q1("SELECT 1 AS x FROM point_ledger WHERE user_id = ? AND type = 'signup' LIMIT 1", [userId])) return 0;
  grantPoints(userId, amt, 'signup', '가입 축하 포인트', null, null);
  return amt;
}
/* 사용자에게 포인트 변동을 실시간으로 알린다 (다른 탭·기기 화면의 잔액 배지 갱신용) */
function notifyPointsUpdated(userId, info) {
  if (!info || !(info.delta !== 0)) return;
  try {
    sendToUser(userId, {
      type: 'points_updated', points: info.points, delta: info.delta || 0,
      reason: info.type || 'points', ledgerType: info.type || null, roomId: info.roomId || null
    });
  } catch (e) {}
}
/* 방 입장 처리 — 과금 ON 일 때만 active_room_id 기준으로 차감한다.
   · OFF : 완전 무료 · 포인트·원장은 전혀 건드리지 않는다 (active_room_id 만 기록)
   · ON  : 같은 방 복귀(앱 재실행·새로고침·푸시 탭) → 무료 · 새 방/다른 방 전환 → 입장료 차감
   · 잔액 부족 → { error: 402, body } (차감·원장 기록 없음) */
function enterRoomForUser(userId, room) {
  const s = getPointSettings();
  const u = q1('SELECT id, points, active_room_id FROM users WHERE id = ?', [userId]);
  if (!u) return { error: 404, body: { error: 'not_found' } };
  const balance = Math.max(0, Number(u.points) || 0);
  if (!s.payment_enabled) {
    if (u.active_room_id !== room.id) run('UPDATE users SET active_room_id = ? WHERE id = ?', [room.id, userId]);
    return { ok: true, charged: false, free: true, cost: 0, points: balance, balanceBefore: balance, delta: 0 };
  }
  if (u.active_room_id === room.id) {
    return { ok: true, charged: false, free: true, sameRoom: true, cost: 0, points: balance, balanceBefore: balance, delta: 0 };
  }
  const cost = Math.max(0, s.entry_cost_points);
  if (cost > 0) {
    if (balance < cost) {
      return {
        error: 402,
        body: {
          error: 'insufficient_points',
          message: '포인트가 부족해요 · 방 입장에 ' + cost + 'P가 필요해요',
          points: balance, entryCostPoints: cost, shortfall: cost - balance,
          roomId: room.id, roomTitle: room.title || ''
        }
      };
    }
    const next = balance - cost;
    run('UPDATE users SET points = ?, active_room_id = ? WHERE id = ?', [next, room.id, userId]);
    pointLedgerInsert(userId, -cost, next, 'room_entry', '방 입장 · ' + (room.title || '채팅방'), room.id, null);
    return { ok: true, charged: true, free: false, cost: cost, points: next, balanceBefore: balance, delta: -cost };
  }
  run('UPDATE users SET active_room_id = ? WHERE id = ?', [room.id, userId]);
  return { ok: true, charged: false, free: true, cost: 0, points: balance, balanceBefore: balance, delta: 0 };
}
/* 방을 새로 만들었을 때 — 방금 만든 방으로 active_room_id 를 옮겨 입장료 없이 이어 가게 하고,
   과금 ON 이면 방 만들기 보상을 일일 한도까지 지급한다. 과금 OFF 면 null (응답에 reward 필드 없음). */
function afterRoomCreatedByUser(userId, room, title) {
  run('UPDATE users SET active_room_id = ? WHERE id = ?', [room.id, userId]);
  const s = getPointSettings();
  if (!s.payment_enabled) return null;
  let reward = { awarded: 0, capped: false, points: pointBalanceOf(userId) };
  if (s.create_room_enabled && s.create_room_reward_points > 0) {
    const used = createRoomRewardsUsedToday(userId);
    if (used < s.create_room_reward_daily_cap) {
      const g = grantPoints(userId, s.create_room_reward_points, 'create_room', '방 만들기 보상 · ' + (title || room.title || '채팅방'), room.id, null);
      reward = { awarded: g.delta, capped: false, points: g.points };
      notifyPointsUpdated(userId, { points: g.points, delta: g.delta, type: 'create_room', roomId: room.id });
    } else {
      reward = { awarded: 0, capped: true, points: pointBalanceOf(userId) };
    }
  }
  return reward;
}
function pointsMePayload(user) {
  const s = getPointSettings();
  const u = q1('SELECT points, active_room_id, last_checkin_date FROM users WHERE id = ?', [user.id]) || {};
  const today = POINTS.kstDateStr(now());
  const secret = decryptSecret(s.toss_secret_key);
  const tossReady = !!(s.toss_client_key && secret);
  return {
    points: Math.max(0, Number(u.points) || 0),
    activeRoomId: u.active_room_id || null,
    paymentEnabled: !!s.payment_enabled,
    entryCostPoints: s.entry_cost_points,
    checkinEnabled: !!s.checkin_enabled,
    checkinRewardPoints: s.checkin_reward_points,
    checkedInToday: u.last_checkin_date === today,
    createRoomEnabled: !!s.create_room_enabled,
    createRoomRewardPoints: s.create_room_reward_points,
    createRoomRewardDailyCap: s.create_room_reward_daily_cap,
    createRoomRewardUsedToday: createRoomRewardsUsedToday(user.id),
    signupRewardPoints: s.signup_reward_points,
    pointsPerKrw: s.points_per_krw,
    tossMode: s.toss_mode === 'live' ? 'live' : 'sandbox',
    tossReady: tossReady,
    tossClientKey: (s.payment_enabled && tossReady) ? s.toss_client_key : ''
  };
}
function publicPaymentView(p) {
  return {
    orderId: p.order_id, amount: Number(p.amount) || 0, points: Number(p.points) || 0,
    status: p.status, provider: p.provider || null, rawStatus: p.raw_status || null,
    createdAt: p.created_at, updatedAt: p.updated_at || null
  };
}
/* 과금 OFF 안내 — 포인트 계열 API 공통 거절 응답 */
const POINTS_DISABLED_BODY = { error: 'points_disabled', message: '포인트·결제 기능이 비활성 상태입니다.' };

/* ── Google OAuth 설정 · 관리자 이메일 ──────────────────────────── */
function getAuthConfig() {
  const c = getSetting('google_oauth', null) || {};
  return {
    enabled: c.enabled === true,
    google_client_id: c.google_client_id || '',
    google_client_secret_enc: c.google_client_secret_enc || '',
    redirect_uri: c.redirect_uri || '',
    admin_emails: c.admin_emails || '',
    updated_at: c.updated_at || null
  };
}
function googleLoginReady() {
  const c = getAuthConfig();
  return !!(c.enabled && c.google_client_id && c.google_client_secret_enc && c.redirect_uri);
}
function adminEmailList() {
  const c = getAuthConfig();
  let list = String(c.admin_emails || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (!list.length) list = String(process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return list;
}
function syncRole(u) {
  if (!u || !u.email) return u;
  const list = adminEmailList();
  if (!list.length) return u;
  const want = list.indexOf(String(u.email).toLowerCase()) !== -1 ? 'admin' : 'user';
  if (u.role !== want) { run('UPDATE users SET role = ? WHERE id = ?', [want, u.id]); u.role = want; }
  return u;
}
function syncAllRoles() {
  const list = adminEmailList();
  if (!list.length) return;
  q('SELECT id, email, role FROM users WHERE email IS NOT NULL').forEach((u) => {
    const want = list.indexOf(String(u.email).toLowerCase()) !== -1 ? 'admin' : 'user';
    if (u.role !== want) run('UPDATE users SET role = ? WHERE id = ?', [want, u.id]);
  });
}

/* ── 관리자 부트스트랩 코드 (data/admin-code.txt) ─────────────────── */
function adminCodePath() { return path.join(DATA_DIR, 'admin-code.txt'); }
function ensureAdminCode() {
  const f = adminCodePath();
  if (!fs.existsSync(f)) {
    const rawCode = crypto.randomBytes(6).toString('hex').toUpperCase();
    const code = rawCode.replace(/(.{4})(?=.)/g, '$1-');
    fs.writeFileSync(f, code + '\n', { mode: 0o600 });
  }
  return fs.readFileSync(f, 'utf8').trim();
}
function checkAdminCode(input) {
  const real = Buffer.from(ensureAdminCode().toUpperCase());
  const given = Buffer.from(String(input || '').trim().toUpperCase());
  return given.length === real.length && given.length > 0 && crypto.timingSafeEqual(given, real);
}

/* ── VAPID (Web Push) ─────────────────────────────────────────────── */
let vapid = null;
function initVapid() {
  let v = getSetting('vapid', null);
  if (!v || !v.publicKey || !v.privateKey) {
    const k = webpush.generateVAPIDKeys();
    v = { publicKey: k.publicKey, privateKey: k.privateKey, subject: process.env.VAPID_SUBJECT || 'mailto:jshi516@gmail.com', created_at: now() };
    setSetting('vapid', v);
  }
  vapid = v;
  try { webpush.setVapidDetails(v.subject, v.publicKey, v.privateKey); } catch (e) { console.warn('[push] VAPID 설정 경고:', e.message); }
}

/* ── 시드 데이터 (최초 1회 DB 로 이관) ───────────────────────────── */
function seedDatabase() {
  if (getSetting('seeded', null)) return;
  const base = now();
  let roomCount = 0, msgCount = 0, talkCount = 0, cmtCount = 0;

  SEEDS.AREAS.forEach((area) => {
    // 데모 방 + 시드 메시지
    (SEEDS.DEMO_ROOMS[area.key] || []).forEach((r, i) => {
      const id = 'demo-' + area.key + '-' + (i + 1);
      const cat = r[0], title = r[1], dong = r[2], d = r[3], members = r[4], intro = r[5], msgs = r[6] || [];
      const maxMembers = r[7] ? Number(r[7]) : null;
      const tags = (SEEDS.DEMO_ROOM_TAGS[title] || SEEDS.CAT_TAGS[cat] || []).slice();
      const first = msgs[0] || ['u-host', '동네지기'];
      const radius = d <= 1000 ? 1000 : d <= 3000 ? 3000 : 5000;
      run('INSERT INTO rooms(id, area_key, cat, title, intro, radius, d, dong, max_members, tags, owner_id, host_uid, host_nick, host_photo, demo, members_base, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [id, area.key, cat, title, intro, radius, d, dong, maxMembers, JSON.stringify(tags), 'sys:demo', first[0], first[1], null, 1, Number(members) || 0, base - 3600 * 1000]);
      roomCount++;
      msgs.forEach((m, k) => {
        run('INSERT INTO messages(id, room_id, user_id, nick, body, img, ts, demo) VALUES (?,?,?,?,?,?,?,?)',
          [id + '-s' + k, id, m[0], m[1], m[3], null, base - m[2] * 60000, 1]);
        msgCount++;
      });
    });
    // 광역 라운지 (방이 조용해도 대화가 이어지는 곳)
    const lid = 'lounge-' + area.key;
    const loungeMsgs = [
      ['u-lg1', '라운지지기', 12, '라운지에 오신 걸 환영해요. 서로 존중하는 말로 인사 나눠 주세요 :)'],
      ['u-lg2', '이웃사촌', 8, '동네 방에 사람이 없을 때 여기 오면 좋아요'],
      ['u-lg3', '초코라떼', 4, '오늘 날씨 좋네요. 다들 좋은 하루 보내세요!']
    ];
    run('INSERT INTO rooms(id, area_key, cat, title, intro, radius, d, dong, max_members, tags, owner_id, host_uid, host_nick, host_photo, demo, members_base, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [lid, area.key, '동네수다', area.city + ' ' + area.district + ' 전체 라운지', '동네 방이 조용해도 여기선 대화가 이어져요', 5000, 0, area.district, null, JSON.stringify(['동네소식']), 'sys:demo', 'u-lg1', '라운지지기', null, 1, Number(area.online) || 10, base - 3600 * 1000]);
    roomCount++;
    loungeMsgs.forEach((m, k) => {
      run('INSERT INTO messages(id, room_id, user_id, nick, body, img, ts, demo) VALUES (?,?,?,?,?,?,?,?)',
        [lid + '-s' + k, lid, m[0], m[1], m[3], null, base - m[2] * 60000, 1]);
      msgCount++;
    });
    // 동네 토크 + 시드 댓글
    (SEEDS.DEMO_TALKS[area.key] || []).forEach((t, i) => {
      const id = 'dtalk-' + area.key + '-' + (i + 1);
      const tag = t[0], title = t[1], body = t[2], dong = t[3], d = t[4], mins = t[5], uid = t[6], nick = t[7], cs = t[8] || [];
      run('INSERT INTO talks(id, area_key, user_id, nick, title, body, tags, dong, d, ts, demo) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
        [id, area.key, uid, nick, title, body, JSON.stringify([tag]), dong, d, base - mins * 60000, 1]);
      talkCount++;
      cs.forEach((c, j) => {
        run('INSERT INTO talk_comments(id, talk_id, user_id, nick, body, ts, demo) VALUES (?,?,?,?,?,?,?)',
          [id + '-sc' + j, id, null, c[0], c[2], base - c[1] * 60000, 1]);
        cmtCount++;
      });
    });
  });

  setSetting('seeded', { at: base });
  persistNow();
  console.log(`[seed] 데모 시드 이관 완료 — 방 ${roomCount} · 메시지 ${msgCount} · 토크 ${talkCount} · 댓글 ${cmtCount}`);
}

/* ── 데모(더미) 데이터 백업·삭제 — 운영 초기화용 ─────────────────────────
   기존 DB에 남아 있는 시드(데모) 방·메시지·토크·댓글·더미 회원을 백업 파일로 저장한 뒤 삭제한다.
   실제 회원이 만든 방·토크·메시지, areas(전국 동네 목록), 설정(vapid·notice 등), data/admin-code.txt 는 보존한다. */
const DEMO_ROOM_WHERE = "demo = 1 OR owner_id = 'sys:demo' OR id LIKE 'demo-%' OR id LIKE 'lounge-%'";
const DEMO_TALK_WHERE = "demo = 1 OR id LIKE 'dtalk-%'";
function purgeDemoData() {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(DATA_DIR, 'backup');
  fs.mkdirSync(backupDir, { recursive: true });
  const backupName = 'dongnetalk-before-purge-' + stamp + '.sqlite';
  fs.writeFileSync(path.join(backupDir, backupName), Buffer.from(db.export()));

  const demoRoomIds = q('SELECT id FROM rooms WHERE ' + DEMO_ROOM_WHERE).map((r) => r.id);
  const demoTalkIds = q('SELECT id FROM talks WHERE ' + DEMO_TALK_WHERE).map((r) => r.id);
  const demoUids = new Set();
  q('SELECT DISTINCT user_id FROM messages WHERE demo = 1').forEach((r) => { if (r.user_id) demoUids.add(r.user_id); });
  q('SELECT DISTINCT user_id FROM talks WHERE demo = 1').forEach((r) => { if (r.user_id) demoUids.add(r.user_id); });
  q('SELECT DISTINCT host_uid FROM rooms WHERE demo = 1').forEach((r) => { if (r.host_uid) demoUids.add(r.host_uid); });
  const usersToDelete = [];
  demoUids.forEach((uid) => {
    if (q1('SELECT id FROM users WHERE id = ? AND google_sub IS NULL AND toss_anon_key IS NULL AND email IS NULL', [uid])) usersToDelete.push(uid);
  });
  const cnt = (sql) => Number((q1(sql) || {}).n) || 0;
  const deleted = {
    rooms: cnt('SELECT COUNT(*) AS n FROM rooms WHERE ' + DEMO_ROOM_WHERE),
    messages: cnt('SELECT COUNT(*) AS n FROM messages WHERE demo = 1 OR room_id IN (SELECT id FROM rooms WHERE ' + DEMO_ROOM_WHERE + ')'),
    talks: cnt('SELECT COUNT(*) AS n FROM talks WHERE ' + DEMO_TALK_WHERE),
    talkComments: cnt('SELECT COUNT(*) AS n FROM talk_comments WHERE demo = 1 OR talk_id IN (SELECT id FROM talks WHERE ' + DEMO_TALK_WHERE + ')'),
    users: usersToDelete.length
  };

  db.run('DELETE FROM messages WHERE demo = 1 OR room_id IN (SELECT id FROM rooms WHERE ' + DEMO_ROOM_WHERE + ')');
  db.run('DELETE FROM talk_comments WHERE demo = 1 OR talk_id IN (SELECT id FROM talks WHERE ' + DEMO_TALK_WHERE + ')');
  db.run('DELETE FROM talks WHERE ' + DEMO_TALK_WHERE);
  db.run('DELETE FROM talk_rooms WHERE room_id IN (SELECT id FROM rooms WHERE ' + DEMO_ROOM_WHERE + ') OR talk_id NOT IN (SELECT id FROM talks)');
  db.run('DELETE FROM room_members WHERE room_id IN (SELECT id FROM rooms WHERE ' + DEMO_ROOM_WHERE + ')');
  db.run('DELETE FROM room_kicks WHERE room_id IN (SELECT id FROM rooms WHERE ' + DEMO_ROOM_WHERE + ')');
  db.run('DELETE FROM muted_rooms WHERE room_id IN (SELECT id FROM rooms WHERE ' + DEMO_ROOM_WHERE + ')');
  db.run('DELETE FROM rooms WHERE ' + DEMO_ROOM_WHERE);
  usersToDelete.forEach((uid) => db.run('DELETE FROM users WHERE id = ?', [uid]));
  db.run('DELETE FROM sessions WHERE user_id NOT IN (SELECT id FROM users)');
  db.run("DELETE FROM settings WHERE key = 'seeded'");
  setSetting('demo_purged', { at: now(), deleted, backup: 'data/backup/' + backupName });
  persistNow();
  console.log('[maintenance] 더미 데이터 초기화 — 방 ' + deleted.rooms + ' · 메시지 ' + deleted.messages + ' · 토크 ' + deleted.talks + ' · 댓글 ' + deleted.talkComments + ' · 회원 ' + deleted.users + ' / 백업 ' + backupName);
  return { ok: true, backup: 'data/backup/' + backupName, deleted, remaining: { rooms: cnt('SELECT COUNT(*) AS n FROM rooms WHERE deleted_at IS NULL'), talks: cnt('SELECT COUNT(*) AS n FROM talks WHERE deleted_at IS NULL'), messages: cnt('SELECT COUNT(*) AS n FROM messages'), users: cnt('SELECT COUNT(*) AS n FROM users') } };
}

/* ── 동적 동네(areas) · 광역 라운지 · Nominatim 역지오코딩 ──────────
   · 좌표는 서버 내부의 동네 매칭·거리 계산에만 쓰고 응답에는 동네 이름·거리 구간만 내보낸다.
   · 새 동네는 소수점 3자리(약 100m)로 반올림해 보관하고, 같은 동네는 재사용한다. */
function areaLabelOf(area) {
  if (!area) return '';
  const city = String(area.city || '').trim(), district = String(area.district || '').trim();
  if (!district || district === city) return city || district || String(area.dong || '');
  return (city ? city + ' ' : '') + district;
}
/* 해당 지역의 광역 라운지 방(`{district} 전체 라운지`)이 없으면 자동 생성 */
function ensureLoungeForArea(area) {
  if (!area) return null;
  const lid = 'lounge-' + area.key;
  const ex = q1('SELECT * FROM rooms WHERE id = ?', [lid]);
  if (ex) return ex;
  const title = areaLabelOf(area) + ' 전체 라운지';
  const t = now();
  const c = areaCenter(area.key) || { lat: null, lng: null };
  const loungeMsgs = [
    ['u-lg1', '라운지지기', 12, '라운지에 오신 걸 환영해요. 서로 존중하는 말로 인사 나눠 주세요 :)'],
    ['u-lg2', '이웃사촌', 8, '동네 방에 사람이 없을 때 여기 오면 좋아요'],
    ['u-lg3', '초코라떼', 4, '오늘 날씨 좋네요. 다들 좋은 하루 보내세요!']
  ];
  run('INSERT INTO rooms(id, area_key, cat, title, intro, radius, d, dong, max_members, tags, owner_id, host_uid, host_nick, host_photo, demo, members_base, created_at, lat, lng) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    [lid, area.key, '동네수다', title, '동네 방이 조용해도 여기선 대화가 이어져요', 5000, 0, area.district || area.dong || '', null, JSON.stringify(['동네소식']), 'sys:demo', 'u-lg1', '라운지지기', null, 1, 10, t, c.lat, c.lng]);
  loungeMsgs.forEach((m, k) => {
    run('INSERT INTO messages(id, room_id, user_id, nick, body, img, ts, demo) VALUES (?,?,?,?,?,?,?,?)',
      [lid + '-s' + k, lid, m[0], m[1], m[3], null, t - m[2] * 60000, 1]);
  });
  console.log('[area] 광역 라운지 생성 — ' + title + ' (' + lid + ')');
  return q1('SELECT * FROM rooms WHERE id = ?', [lid]);
}
function findExactArea(city, district, dong) {
  return q1('SELECT * FROM areas WHERE city = ? AND district = ? AND dong = ?', [city || '', district || '', dong || '']);
}
function areaKeyFor(city, district, dong) {
  return 'gps-' + crypto.createHash('sha1').update((city || '') + '|' + (district || '') + '|' + (dong || '')).digest('hex').slice(0, 10);
}
function createDynamicArea(city, district, dong, lat, lng) {
  const ex = findExactArea(city, district, dong);
  if (ex) return { area: ex, created: false };
  const key = areaKeyFor(city, district, dong);
  const keyEx = q1('SELECT * FROM areas WHERE key = ?', [key]);
  if (keyEx) return { area: keyEx, created: false };
  run('INSERT INTO areas(key, city, district, dong, online, lat, lng, source, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    [key, city || '', district || '', dong || '', 0, round3(lat), round3(lng), 'gps', now()]);
  invalidateAreas();
  const area = q1('SELECT * FROM areas WHERE key = ?', [key]);
  if (DEMO_SEED) ensureLoungeForArea(area);   // 운영에서는 더미 라운지 방을 자동 생성하지 않는다
  addAudit(null, 'area_created', 'area', key, { city, district, dong });
  console.log('[area] 새 동네 생성 — ' + [city, district, dong].filter(Boolean).join(' ') + ' (' + key + ')');
  return { area, created: true };
}
/* Nominatim 주소(address) → 시/도(city) · 구/군(district) · 동/읍/면(dong) */
function parseNominatimAddress(j) {
  const a = (j && j.address) || {};
  if (!a || typeof a !== 'object') return null;
  let city = String(a.city || a.town || a.municipality || a.county || a.province || a.state || a.region || '').trim();
  let district = String(a.city_district || a.borough || a.district || a.county || '').trim();
  let dong = String(a.quarter || a.suburb || a.village || a.neighbourhood || a.hamlet || a.town || '').trim();
  if (!dong) dong = String(a.city_district || a.borough || a.city || a.province || '').trim();
  if (!district) district = city;
  if (!city) city = district;
  city = city.slice(0, 30); district = district.slice(0, 30); dong = dong.slice(0, 30);
  if (!city && !dong) return null;
  return { city, district, dong: dong || district || city };
}
async function reverseGeocode(lat, lng) {
  const u = new URL(NOMINATIM_URL);
  u.searchParams.set('format', 'jsonv2');
  u.searchParams.set('lat', String(lat));
  u.searchParams.set('lon', String(lng));
  u.searchParams.set('accept-language', 'ko');
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 5000);
  try {
    const r = await fetch(u.toString(), { headers: { 'User-Agent': NOMINATIM_UA, 'Accept': 'application/json', 'Accept-Language': 'ko' }, signal: ctrl.signal });
    if (!r.ok) { console.warn('[geo] Nominatim HTTP ' + r.status); return null; }
    const j = await r.json();
    const parsed = parseNominatimAddress(j);
    if (!parsed) { console.warn('[geo] Nominatim 주소 해석 실패'); return null; }
    return parsed;
  } catch (e) {
    console.warn('[geo] Nominatim 호출 실패 — ' + (e && e.name === 'AbortError' ? 'timeout(5s)' : (e && e.message)));
    return null;
  } finally { clearTimeout(timer); }
}
/* /api/location/resolve 응답 — 동네 이름·거리 구간만 담고 좌표는 내보내지 않는다 */

/* ── 전국 지역 검색 · 주소록 선택 (시·도 → 시·군·구 → 읍·면·동) ─────────
   · /api/areas/regions : 대한민국 17개 시·도 + 시·군·구 정적 목록(lib/korea-regions.json) — 좌표 미노출
   · /api/areas/search  : DB areas + 주소록 + OpenStreetMap Nominatim search 를 합쳐 반환 — 좌표 미노출
   · /api/areas/select  : 고른 지역을 areas 에 upsert (1.5km 이내 매칭 → 이름 일치 → key 중복 방지)
     운영(NODE_ENV=production)에서는 더미 방·라운지를 자동 생성하지 않는다. */
function areaFullLabel(a) {
  if (!a) return '';
  const parts = [];
  [a.city, a.district, a.dong].forEach((v) => {
    v = String(v || '').trim();
    if (v && parts[parts.length - 1] !== v) parts.push(v);
  });
  return parts.join(' ');
}
function compactText(s) { return String(s || '').toLowerCase().replace(/\s+/g, '').trim(); }
function cleanText(s) { return String(s || '').toLowerCase().replace(/\s+/g, ' ').trim(); }
const SIDO_ALIASES = { '강원도': '강원특별자치도', '전라북도': '전북특별자치도', '제주도': '제주특별자치도', '세종시': '세종특별자치시' };
function regionsList() { return (KOREA_REGIONS && Array.isArray(KOREA_REGIONS.sido)) ? KOREA_REGIONS.sido : []; }
function findSido(name) {
  const c = compactText(SIDO_ALIASES[String(name || '').trim()] || name);
  if (!c) return null;
  const list = regionsList();
  for (let i = 0; i < list.length; i++) {
    const s = list[i];
    if (compactText(s.name) === c || compactText(s.short) === c) return s;
  }
  return null;
}
function isSidoName(name) { return !!findSido(name); }
function regionsPublicPayload() {
  return {
    updated: KOREA_REGIONS.updated || '',
    sido: regionsList().map((s) => ({
      name: s.name, short: s.short,
      sigungu: (s.sigungu || []).map((g) => ({ name: g.name, full: s.name + (g.name && g.name !== s.name ? ' ' + g.name : '') }))
    }))
  };
}
/* 주소록에서 시·도 + 시·군·구 이름으로 정적 중심 좌표를 찾는다 (외부 API 호출 없음) */
function findStaticRegion(sidoName, sigunguName) {
  const s = findSido(sidoName);
  if (!s) return null;
  const gc = compactText(sigunguName);
  if (!gc) return { sido: s.name, sidoShort: s.short, sigungu: '', lat: Number(s.lat), lng: Number(s.lng) };
  for (let i = 0; i < (s.sigungu || []).length; i++) {
    const g = s.sigungu[i];
    const gName = compactText(g.name);
    if (gName === gc || gName.indexOf(gc) === 0 || gc.indexOf(gName) === 0) {
      return { sido: s.name, sidoShort: s.short, sigungu: g.name, lat: Number(g.lat), lng: Number(g.lng) };
    }
  }
  return null;
}
function searchStaticRegions(qRaw) {
  const qc = compactText(qRaw);
  if (!qc) return [];
  const out = [];
  regionsList().forEach((s) => {
    const sidoAlias = compactText(s.short) + '|' + compactText(s.name);
    (s.sigungu || []).forEach((g) => {
      const gName = compactText(g.name);
      const full = compactText(s.name + (g.name !== s.name ? ' ' + g.name : ''));
      const alias = compactText(s.short + g.name);
      const aliasFull = compactText(s.short + ' ' + g.name);
      let rank = -1;
      if (gName === qc || full === qc || alias === qc || aliasFull === qc) rank = 0;
      else if (gName.indexOf(qc) === 0 || alias.indexOf(qc) === 0) rank = 1;
      else if (gName.indexOf(qc) !== -1 || full.indexOf(qc) !== -1 || alias.indexOf(qc) !== -1) rank = 2;
      else if (qc.length >= 2 && sidoAlias.split('|').some((x) => x && qc.indexOf(x) !== -1) && full.indexOf(qc) !== -1) rank = 3;
      if (rank >= 0) out.push({ rank, s, g });
    });
  });
  out.sort((a, b) => a.rank - b.rank);
  return out.slice(0, 8);
}
function searchDbAreas(qRaw) {
  const qc = compactText(qRaw);
  if (!qc) return [];
  const out = [];
  allAreas().forEach((a) => {
    const label = areaFullLabel(a);
    const lc = compactText(label), dc = compactText(a.dong), gc = compactText(a.district), cc = compactText(a.city);
    let rank = -1;
    if (dc === qc || lc === qc) rank = 0;
    else if (dc.indexOf(qc) === 0 || gc.indexOf(qc) === 0 || cc.indexOf(qc) === 0) rank = 1;
    else if (lc.indexOf(qc) !== -1 || dc.indexOf(qc) !== -1) rank = 2;
    if (rank >= 0) out.push({ rank, a });
  });
  out.sort((x, y) => x.rank - y.rank);
  return out.slice(0, 5).map((x) => x.a);
}
function areaSearchItem(a) {
  return {
    kind: 'area', key: a.key, ref: 'a:' + a.key,
    title: a.dong || a.district || a.city, sub: areaFullLabel(a),
    label: areaFullLabel(a), city: a.city || '', district: a.district || '', dong: a.dong || ''
  };
}
function regionSearchItem(s, g) {
  const label = areaFullLabel({ city: s.name, district: g.name, dong: g.name });
  return {
    kind: 'region', ref: 'r:' + Buffer.from(s.name + '|' + g.name, 'utf8').toString('base64url'),
    title: g.name === s.name ? s.short : g.name, sub: label + ' · 주소록',
    label: label, city: s.name, district: g.name, dong: g.name
  };
}
function placeSearchItem(p, query, idx) {
  const label = areaFullLabel({ city: p.city, district: p.district, dong: p.dong });
  const title = (p.name && p.name !== p.dong) ? p.name : (p.dong || p.district || p.city);
  const sub = label + (p.name && p.name !== p.dong && label.indexOf(p.name) === -1 ? ' · ' + p.name : '');
  return {
    kind: 'place',
    ref: 'q:' + Buffer.from(cleanText(query), 'utf8').toString('base64url') + ':' + idx,
    title: title, sub: sub, label: label, city: p.city || '', district: p.district || '', dong: p.dong || ''
  };
}
/* Nominatim search 결과(addressdetails=1) → 시·도 / 시·군·구 / 읍·면·동 으로 정제 */
function parseNominatimPlace(item) {
  if (!item || typeof item !== 'object') return null;
  const lat = Number(item.lat), lng = Number(item.lon);
  if (!validCoords(lat, lng)) return null;
  const a = item.address || {};
  let rawSido = String(a.province || a.state || a.region || '').trim();
  const rawCity = String(a.city || a.municipality || a.town || '').trim();
  if (!rawSido && isSidoName(rawCity)) rawSido = rawCity;
  const sidoObj = findSido(rawSido) || (rawSido ? null : null);
  const sido = sidoObj ? sidoObj.name : rawSido;
  const subs = [a.city_district, a.borough, a.district, a.county].map((v) => String(v || '').trim()).filter(Boolean);
  const cands = [];
  subs.forEach((x) => cands.push(x));
  if (rawCity && !isSidoName(rawCity)) {
    cands.push(rawCity);
    subs.forEach((x) => { if (x !== rawCity) cands.push(rawCity + ' ' + x); });
  }
  let sigungu = '';
  if (sidoObj) {
    let bestScore = 9;
    cands.forEach((cand) => {
      const cc = compactText(cand);
      if (!cc) return;
      (sidoObj.sigungu || []).forEach((g) => {
        const gnc = compactText(g.name);
        let score = 9;
        if (gnc === cc) score = 0;
        else if (cc.indexOf(gnc) === 0) score = 1;          // '수원시 팔달구' 처럼 더 구체적인 이름
        else if (gnc.indexOf(cc) === 0 && cc.length >= 3) score = 2;  // 일부만 입력한 경우
        if (score < bestScore) { bestScore = score; sigungu = g.name; }
      });
    });
  }
  if (!sigungu) sigungu = subs[0] || (rawCity && !isSidoName(rawCity) ? rawCity : '');
  let dong = String(a.suburb || a.neighbourhood || a.quarter || a.village || a.hamlet || a.city_block || '').trim();
  const placeName = String(item.name || '').trim().slice(0, 40);
  if (!dong) dong = String(a.road || '').trim() || placeName || sigungu || sido;
  if (!sido && !sigungu && !dong) return null;
  if (!sigungu) sigungu = sido;
  if (!sido) sido = sigungu;
  return {
    city: sido.slice(0, 30), district: sigungu.slice(0, 30), dong: dong.slice(0, 30),
    name: placeName, lat: lat, lng: lng
  };
}
function parseNominatimSearchPayload(j) {
  if (!Array.isArray(j)) return [];
  const out = [];
  j.forEach((it) => { const p = parseNominatimPlace(it); if (p) out.push(p); });
  return out;
}
async function nominatimSearchRaw(q) {
  let u;
  try { u = new URL(NOMINATIM_SEARCH_URL); } catch (e) { console.warn('[geo] NOMINATIM_SEARCH_URL 형식 오류'); return null; }
  u.searchParams.set('format', 'jsonv2');
  u.searchParams.set('q', q);
  u.searchParams.set('countrycodes', 'kr');
  u.searchParams.set('accept-language', 'ko');
  u.searchParams.set('addressdetails', '1');
  u.searchParams.set('limit', '8');
  const ctrl = new AbortController();
  const timer = setTimeout(() => { try { ctrl.abort(); } catch (e) {} }, 5000);
  try {
    const r = await fetch(u.toString(), { headers: { 'User-Agent': NOMINATIM_UA, 'Accept': 'application/json', 'Accept-Language': 'ko' }, signal: ctrl.signal });
    if (!r.ok) { console.warn('[geo] Nominatim search HTTP ' + r.status); return null; }
    const j = await r.json();
    return parseNominatimSearchPayload(j);
  } catch (e) {
    console.warn('[geo] Nominatim search 실패 — ' + (e && e.name === 'AbortError' ? 'timeout(5s)' : (e && e.message)));
    return null;
  } finally { clearTimeout(timer); }
}
/* Nominatim 약관(초당 1회 이하) 보호 — 검색 요청을 하나씩 순서대로, 최소 간격을 두고 보낸다 */
let nominatimQueue = Promise.resolve();
let lastNominatimCall = 0;
function sleepMs(ms) { return new Promise((r) => setTimeout(r, ms)); }
function throttledNominatimSearch(q) {
  const runOne = async () => {
    const wait = Math.max(0, GEO_SEARCH_MIN_INTERVAL_MS - (Date.now() - lastNominatimCall));
    if (wait > 0) await sleepMs(wait);
    try { return await nominatimSearchRaw(q); }
    finally { lastNominatimCall = Date.now(); }
  };
  const p = nominatimQueue.then(runOne, runOne);
  nominatimQueue = p.then(() => {}, () => {});
  return p;
}
/* 검색 결과 캐시(geo_cache: key='search:<검색어>', payload=정제 결과 JSON) — 성공 24시간 · 실패 5분 */
function geoSearchKey(q) { return 'search:' + compactText(q); }
async function getOsmSearch(q) {
  const qc = compactText(q);
  if (qc.length < 2) return { results: [], status: 'skipped' };
  const ckey = geoSearchKey(q);
  const cached = q1('SELECT * FROM geo_cache WHERE key = ?', [ckey]);
  const age = cached ? (now() - Number(cached.created_at || 0)) : Infinity;
  if (cached && Number(cached.ok) === 1 && age < GEO_SEARCH_CACHE_TTL_MS) {
    return { results: jparse(cached.payload, []), status: 'cache' };
  }
  if (cached && Number(cached.ok) === 0 && age < GEO_SEARCH_FAIL_TTL_MS) {
    return { results: [], status: 'error' };
  }
  const res = await throttledNominatimSearch(q);
  if (res) {
    run('INSERT INTO geo_cache(key, area_key, ok, city, district, dong, payload, created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET area_key = excluded.area_key, ok = excluded.ok, city = excluded.city, district = excluded.district, dong = excluded.dong, payload = excluded.payload, created_at = excluded.created_at',
      [ckey, null, 1, null, null, null, JSON.stringify(res), now()]);
    // 오래된 검색 캐시 정리(7일 이상)
    try { run("DELETE FROM geo_cache WHERE key LIKE 'search:%' AND created_at < ?", [now() - 7 * 24 * 3600 * 1000]); } catch (e) {}
    return { results: res, status: 'ok' };
  }
  run('INSERT INTO geo_cache(key, area_key, ok, city, district, dong, payload, created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET area_key = excluded.area_key, ok = excluded.ok, city = excluded.city, district = excluded.district, dong = excluded.dong, payload = excluded.payload, created_at = excluded.created_at',
    [ckey, null, 0, null, null, null, null, now()]);
  return { results: [], status: 'error' };
}
async function searchAllAreas(qRaw) {
  const q = String(qRaw || '').trim().slice(0, 40);
  if (!q) return { query: '', items: [], osmStatus: 'skipped', fallback: false };
  const items = [];
  const seen = {};
  const add = (it) => {
    const k = compactText(it.label) + '#' + compactText(it.title || '');
    if (seen[k]) return;
    seen[k] = 1;
    items.push(it);
  };
  searchDbAreas(q).forEach((a) => add(areaSearchItem(a)));
  searchStaticRegions(q).forEach((h) => add(regionSearchItem(h.s, h.g)));
  let osmStatus = 'skipped';
  if (compactText(q).length >= 2) {
    const r = await getOsmSearch(q);
    osmStatus = r.status;
    (r.results || []).forEach((p, idx) => add(placeSearchItem(p, q, idx)));
  }
  return { query: q, items: items.slice(0, 12), osmStatus: osmStatus, fallback: osmStatus === 'error' };
}
/* 검색 결과의 불투명 ref('q:<b64 검색어>:<idx>') → 서버 캐시에서 좌표 포함 결과를 꺼낸다(응답에는 미노출) */
async function resolvePlaceRef(ref) {
  const m = /^q:([A-Za-z0-9_-]+):(\d+)$/.exec(String(ref || ''));
  if (!m) return null;
  let q = '';
  try { q = Buffer.from(m[1], 'base64url').toString('utf8'); } catch (e) { return null; }
  const idx = Number(m[2]);
  const r = await getOsmSearch(q);
  const list = r.results || [];
  return list[idx] || list[0] || null;
}
function areaSelectPayload(area, created, matched) {
  const om = onlineMap();
  return {
    ok: true, areaKey: area.key, city: area.city, district: area.district, dong: area.dong,
    area: { key: area.key, city: area.city, district: area.district, dong: area.dong, online: om[area.key] || 0 },
    created: !!created, matched: matched || 'existing'
  };
}
/* POST /api/areas/select 대상 정리 — ref/key/이름/좌표 어느 쪽으로 와도 areas 행을 찾거나 만든다 */
async function resolveAreaSelection(b) {
  const ref = String(b.ref || '').trim();
  const key = String(b.key || b.areaKey || '').trim();
  if (key || ref.indexOf('a:') === 0) {
    const k = key || ref.slice(2);
    const a = q1('SELECT * FROM areas WHERE key = ?', [k]);
    if (!a) return { error: 404, code: 'area_not_found' };
    return { area: a, matched: 'existing' };
  }
  let city = '', district = '', dong = '', lat = null, lng = null;
  if (ref.indexOf('r:') === 0) {
    let raw = '';
    try { raw = Buffer.from(ref.slice(2), 'base64url').toString('utf8'); } catch (e) { raw = ''; }
    const parts = raw.split('|');
    const reg = findStaticRegion(parts[0] || '', parts[1] || '');
    if (!reg || !reg.sigungu) return { error: 400, code: 'bad_region_ref' };
    city = reg.sido; district = reg.sigungu; dong = reg.sigungu; lat = reg.lat; lng = reg.lng;
  } else if (ref.indexOf('q:') === 0) {
    const p = await resolvePlaceRef(ref);
    if (!p) return { error: 404, code: 'place_expired', message: '검색 결과가 만료됐어요 · 다시 검색해서 골라 주세요' };
    city = p.city; district = p.district; dong = p.dong; lat = p.lat; lng = p.lng;
  } else {
    city = String(b.sido || b.city || '').trim().slice(0, 30);
    district = String(b.sigungu || b.district || '').trim().slice(0, 30);
    dong = String(b.dong || '').trim().slice(0, 30);
    if (b.lat !== undefined && b.lng !== undefined && b.lat !== '' && b.lng !== '') {
      const la = Number(b.lat), ln = Number(b.lng);
      if (validCoords(la, ln)) { lat = la; lng = ln; }
    }
    if (city && district && lat === null) {
      const reg = findStaticRegion(city, district);
      if (reg && reg.sigungu) { city = reg.sido; district = reg.sigungu; lat = reg.lat; lng = reg.lng; if (!dong) dong = district; }
    }
    if (lat === null) {
      if (city && district) {
        const ex = findExactArea(city, district, dong || district);
        if (ex) return { area: ex, matched: 'existing' };
      }
      const qtext = [city, district, dong].filter(Boolean).join(' ').trim();
      if (!qtext || compactText(qtext).length < 2) return { error: 400, code: 'region_required' };
      const r = await getOsmSearch(qtext);
      const p = (r.results || [])[0];
      if (!p) return { error: 502, code: 'geocode_unavailable', message: '지역 위치를 확인하지 못했어요 · 검색에서 골라 주세요' };
      if (!city) city = p.city;
      if (!district) district = p.district;
      if (!dong) dong = p.dong;
      lat = p.lat; lng = p.lng;
    }
  }
  if (!validCoords(lat, lng)) return { error: 502, code: 'geocode_unavailable', message: '지역 위치를 확인하지 못했어요 · 검색에서 골라 주세요' };
  if (!city && !district && !dong) return { error: 400, code: 'region_required' };
  if (!district) district = city || dong;
  if (!city) city = district;
  if (!dong) dong = district;
  city = city.slice(0, 30); district = district.slice(0, 30); dong = dong.slice(0, 30);
  const ex = findExactArea(city, district, dong);
  if (ex) return { area: ex, matched: 'existing' };
  const near = nearestArea(lat, lng, GEO_FAST_RADIUS_M);
  if (near) return { area: near.area, matched: 'nearby' };
  const nk = areaKeyFor(city, district, dong);
  const kex = q1('SELECT * FROM areas WHERE key = ?', [nk]);
  if (kex) return { area: kex, matched: 'existing' };
  run('INSERT INTO areas(key, city, district, dong, online, lat, lng, source, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    [nk, city, district, dong, 0, round3(lat), round3(lng), 'select', now()]);
  invalidateAreas();
  const area = q1('SELECT * FROM areas WHERE key = ?', [nk]);
  if (DEMO_SEED) ensureLoungeForArea(area);   // 운영(NODE_ENV=production)에서는 더미 라운지를 만들지 않는다
  addAudit(null, 'area_created', 'area', nk, { city, district, dong, via: 'select' });
  console.log('[area] 선택으로 새 동네 생성 — ' + [city, district, dong].filter(Boolean).join(' ') + ' (' + nk + ')');
  return { area: area, matched: 'new' };
}

function resolvePayload(area, rawDistance, source, created) {
  const om = onlineMap();
  return {
    areaKey: area.key, city: area.city, district: area.district, dong: area.dong,
    distanceM: Math.round(rawDistance / 100) * 100, distanceBand: distanceBand(rawDistance),
    area: { key: area.key, city: area.city, district: area.district, dong: area.dong, online: om[area.key] || 0 },
    source: source, created: !!created
  };
}
/* 새 방·토크에 저장할 내부 좌표 — 요청 좌표가 해당 동네 근처(25km)면 3자리 반올림, 아니면 동네 중심 */
function coordsForNewItem(b, area) {
  const lat = Number(b && b.lat), lng = Number(b && b.lng);
  if (area && validCoords(lat, lng) && haversineM(lat, lng, Number(area.lat), Number(area.lng)) <= GEO_FALLBACK_RADIUS_M) {
    return { lat: round3(lat), lng: round3(lng) };
  }
  const c = area && area.key ? areaCenter(area.key) : null;
  return c ? { lat: c.lat, lng: c.lng } : { lat: null, lng: null };
}
/* 새 방·토크를 만든 직후 응답의 기준 위치 — 보낸 좌표를 실제로 저장했으면 그 위치, 아니면 동네 중심 */
function responseLocFor(b, area) {
  const lat = Number(b && b.lat), lng = Number(b && b.lng);
  if (area && validCoords(lat, lng) && haversineM(lat, lng, Number(area.lat), Number(area.lng)) <= GEO_FALLBACK_RADIUS_M) return { lat, lng };
  return area && area.key ? areaCenter(area.key) : null;
}

/* ── 인증 · 세션 ──────────────────────────────────────────────────── */
function parseCookies(req) {
  const h = req.headers.cookie || '';
  const out = {};
  h.split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) {
      try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch (e) { out[p.slice(0, i).trim()] = p.slice(i + 1).trim(); }
    }
  });
  return out;
}
function isSecureReq(req) {
  return req.headers['x-forwarded-proto'] === 'https' || !!(req.socket && req.socket.encrypted);
}
function setCookie(req, res, value, maxAge) {
  const parts = [value, 'Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=' + maxAge];
  if (isSecureReq(req)) parts.push('Secure');
  const prev = res.getHeader('Set-Cookie');
  const arr = prev ? (Array.isArray(prev) ? prev : [String(prev)]) : [];
  arr.push(parts.join('; '));
  res.setHeader('Set-Cookie', arr);
}
function setSessionCookie(req, res, sid) { setCookie(req, res, COOKIE_NAME + '=' + encodeURIComponent(sid), 30 * 24 * 3600); }
function clearSessionCookie(req, res) { setCookie(req, res, COOKIE_NAME + '=', 0); }

function createSession(userId) {
  const sid = crypto.randomBytes(32).toString('hex');
  const t = now();
  run('INSERT INTO sessions(id, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)', [sid, userId, t, t + 30 * 24 * 3600 * 1000]);
  return sid;
}
function deleteSession(sid) { if (sid) run('DELETE FROM sessions WHERE id = ?', [sid]); }
function sessionRow(sid) {
  if (!sid) return null;
  const s = q1('SELECT * FROM sessions WHERE id = ?', [sid]);
  if (!s) return null;
  if (Number(s.expires_at) < now()) { run('DELETE FROM sessions WHERE id = ?', [sid]); return null; }
  return s;
}
function bearerToken(req) {
  const h = String((req && req.headers && req.headers.authorization) || '');
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : '';
}
function userBySessionToken(sid) {
  if (!sid) return null;
  const s = sessionRow(sid);
  if (!s) return null;
  const u = q1('SELECT * FROM users WHERE id = ?', [s.user_id]);
  if (!u) return null;
  u._sid = sid;
  return u;
}
function userFromReq(req) {
  /* 웹은 SameSite=Lax 쿠키, 토스 미니앱(다른 출처)은 Authorization: Bearer 세션 토큰을 쓴다. */
  const sid = parseCookies(req)[COOKIE_NAME];
  let u = sid ? userBySessionToken(sid) : null;
  if (!u) {
    const bt = bearerToken(req);
    if (bt) u = userBySessionToken(bt);
  }
  return u;
}
function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, email: u.email || null, nickname: u.nickname, nick: u.nickname,
    avatar_url: u.avatar_url || null, photo: u.avatar_url || null,
    google_avatar_url: u.google_avatar_url || null,
    age: (u.age === null || u.age === undefined || u.age === '') ? null : Number(u.age),
    gender: (u.gender === 'M' || u.gender === 'F') ? u.gender : null,
    bio: u.bio ? String(u.bio) : null,
    tags: jparse(u.interest_tags, []), area_key: u.area_key || 'cheonan-seobuk',
    role: u.role, status: u.status, onboarded: !!u.onboarded_at, onboarded_at: u.onboarded_at || null,
    provider: u.toss_anon_key ? 'toss' : (u.google_sub ? 'google' : 'local'),
    tossAnonLinked: !!u.toss_anon_key,
    google: u.google_sub ? { email: u.email || '', name: u.nickname } : null,
    created_at: u.created_at
  };
}

function json(res, status, obj) {
  if (res.headersSent) { try { res.end(); } catch (e) {} return; }
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}
function redirect(res, location) {
  res.writeHead(302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > (limit || 4 * 1024 * 1024)) {
        reject(Object.assign(new Error('too_large'), { status: 413 }));
        try { req.destroy(); } catch (e) {}
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJson(req, limit) {
  const raw = await readBody(req, limit);
  if (!raw) return {};
  try { const v = JSON.parse(raw); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; }
}
/* 첨부 업로드용 원본 버퍼 읽기 — 한도를 넘으면 소켓을 바로 끊지 않고 413 을 돌려줄 수 있게
   거부만 하고 나머지 본문은 호출한 쪽에서 req.resume() 으로 흘려 보낸다. */
function readRawBody(req, limit) {
  return new Promise((resolve, reject) => {
    const cl = Number(req.headers['content-length'] || 0);
    if (cl && cl > limit) { reject(Object.assign(new Error('too_large'), { status: 413 })); return; }
    let size = 0;
    let done = false;
    const chunks = [];
    req.on('data', (c) => {
      if (done) return;
      size += c.length;
      if (size > limit) { done = true; chunks.length = 0; reject(Object.assign(new Error('too_large'), { status: 413 })); return; }
      chunks.push(c);
    });
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', (e) => { if (!done) { done = true; reject(e); } });
  });
}

/* 로그인 세션 + 정지 아님만 확인한다 (가입·온보딩 미완료 회원 포함).
   가입을 마치기 전에도 호출해야 하는 API(PUT /api/profile)에서만 쓴다 —
   requireAuth 는 !onboarded_at 이면 409 profile_required 로 막으므로, 온보딩 저장 경로가
   requireAuth 뒤에 있으면 신규 Google 회원이 영원히 가입을 마치지 못하는 교착이 생긴다. */
function requireLogin(req, res) {
  const u = userFromReq(req);
  if (!u) { json(res, 401, { error: 'login_required' }); return null; }
  if (u.status === 'suspended') { json(res, 403, { error: 'suspended' }); return null; }
  return u;
}
function requireAuth(req, res) {
  const u = requireLogin(req, res);
  if (!u) return null;
  if (!u.onboarded_at) { json(res, 409, { error: 'profile_required' }); return null; }
  return u;
}
function requireAdmin(req, res) {
  const u = requireAuth(req, res);
  if (!u) return null;
  if (u.role !== 'admin') { json(res, 403, { error: 'forbidden' }); return null; }
  return u;
}
/** 공개 읽기 API용 — 로그인 세션이 있으면 회원으로, 없으면 게스트(viewer=null)로 읽게 한다.
    이용 정지 회원은 기존과 같이 403을 응답하고 null을 돌려준다. */
function optionalUser(req, res) {
  const u = userFromReq(req);
  if (u && u.status === 'suspended') { json(res, 403, { error: 'suspended' }); return null; }
  return { user: u || null };
}

/* ── 감사 로그 ────────────────────────────────────────────────────── */
function addAudit(adminId, action, targetType, targetId, detail) {
  run('INSERT INTO audit_logs(admin_id, action, target_type, target_id, detail, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    [adminId || null, action, targetType || null, targetId || null, detail ? JSON.stringify(detail) : null, now()]);
}
function auditKind(action) {
  if (!action) return 'admin';
  if (action === 'report_created') return 'report';
  if (action === 'room_created') return 'room';
  if (action === 'user_blocked') return 'block';
  if (action === 'area_created') return 'area';
  return 'admin';
}
function auditText(a) {
  const d = jparse(a.detail, {});
  switch (a.action) {
    case 'report_created': return '신고 접수 · ' + (d.reason || '') + ' · ' + (d.nick || '');
    case 'report_resolved': return '신고 처리 · ' + (d.result || d.action || '');
    case 'report_reopened': return '신고 되돌리기(대기) · ' + (d.nick || '');
    case 'message_hidden': return '메시지 숨김 · ' + (d.nick || '') + ' · ' + (d.roomTitle || '채팅방');
    case 'talk_hidden': return '토크 숨김 · ' + (d.nick || '') + ' · ' + (d.title || '');
    case 'talk_comment_hidden': return '댓글 숨김 · ' + (d.nick || '');
    case 'talk_deleted': return '토크 삭제 · ' + (d.title || '');
    case 'room_closed': return '방 강제 종료 · ' + (d.title || '');
    case 'room_reopened': return '방 종료 해제 · ' + (d.title || '');
    case 'room_deleted': return '방 삭제 · ' + (d.title || '');
    case 'room_created': return '방 생성 · ' + (d.title || '') + (d.dong ? ' · ' + d.dong : '');
    case 'room_invited': return '방 초대 · ' + (d.to_nick || '이웃') + ' · ' + (d.roomTitle || '');
    case 'user_suspended': return '회원 이용 정지 · ' + (d.nick || '');
    case 'user_unsuspended': return '회원 정지 해제 · ' + (d.nick || '');
    case 'user_deleted': return '회원 삭제 · ' + (d.nick || '') + (d.email ? ' (' + d.email + ')' : '');
    case 'notice_updated': return d.text ? '공지 변경 · ' + d.text : '공지 삭제';
    case 'site_notice_updated': return '상단 공지 배너 · ' + (d.summary || '');
    case 'mes_app_created': return '통합 관리 · 앱 추가 · ' + (d.name || '');
    case 'mes_app_updated': return '통합 관리 · 앱 수정 · ' + (d.name || '') + (Array.isArray(d.fields) && d.fields.length ? ' (' + d.fields.join(', ') + ')' : '');
    case 'mes_app_deleted': return '통합 관리 · 앱 삭제 · ' + (d.name || '');
    case 'mes_users_synced': return '통합 관리 · 토스 사용자 수 자동 동기화 · 갱신 ' + (Number(d.updated) || 0) + '건' + (Number(d.created) ? ' · 신규 ' + d.created + '건' : '');
    case 'banned_words_added': return '금칙어 ' + (d.added || 0) + '개 추가 · ' + ((d.words || []).join(', '));
    case 'banned_word_removed': return '금칙어 삭제 · ' + (d.word || '');
    case 'auth_config_updated': return 'Google 로그인 설정 저장 · ' + (d.summary || '');
    case 'points_settings_updated': return '포인트·결제 설정 저장 · ' + (d.summary || '');
    case 'points_adjusted': return '포인트 수동 ' + (Number(d.delta) > 0 ? '지급 +' : '차감 ') + Math.abs(Number(d.delta) || 0) + 'P · ' + (d.nick || '') + ' · ' + (d.reason || '');
    case 'auth_secret_cleared': return 'Google 로그인 Client Secret 초기화';
    case 'scam_blocked': return '사기 패턴 자동 차단 · ' + (d.label || '') + ' · ' + (d.surface || '');
    case 'user_blocked': return '사용자 차단 · ' + (d.nick || '');
    case 'admin_bootstrapped': return '관리자 코드로 관리자 권한 활성화';
    case 'push_sent': return '푸시 알림 발송 · ' + (d.status || '');
    case 'area_created': return '새 동네 생성 · ' + [d.city, d.district, d.dong].filter(Boolean).join(' ');
    default: return a.action;
  }
}

/* ── 금칙어 · 사기 패턴 검사 ─────────────────────────────────────── */
function bannedWordsList() { return q('SELECT word FROM banned_words ORDER BY id ASC').map((r) => r.word); }
function bannedWordIn(text) {
  const words = bannedWordsList();
  const low = String(text || '').toLowerCase();
  for (let i = 0; i < words.length; i++) {
    const w = String(words[i] || '').trim().toLowerCase();
    if (w && low.indexOf(w) !== -1) return words[i];
  }
  return null;
}
function checkText(text, surface, user) {
  const bw = bannedWordIn(text);
  if (bw) return { status: 400, body: { error: 'banned_word', word: bw } };
  const hit = detectScam(text);
  if (hit) {
    addAudit(null, 'scam_blocked', surface, null, { label: hit, surface, user_id: user ? user.id : null });
    return { status: 400, body: { error: 'scam_suspected', label: hit } };
  }
  return null;
}

/* ── 프로필 확장 입력 검증 (나이 14~99 · 성별 M/F · 소개 80자) ──────────
   { provided: false } = 요청에 없음(기존 값 유지), provided + value(null 허용),
   error 가 있으면 400 응답용 {status, body}. */
function parseProfileAge(v) {
  if (v === undefined) return { provided: false };
  if (v === null || v === '') return { provided: true, value: null };
  if (typeof v === 'boolean' || typeof v === 'object') {
    return { provided: true, error: { status: 400, body: { error: 'invalid_age', message: '나이는 14~99 사이로 입력해 주세요' } } };
  }
  const n = Number(v);
  if (!isFinite(n) || Math.floor(n) !== n || n < 14 || n > 99) {
    return { provided: true, error: { status: 400, body: { error: 'invalid_age', message: '나이는 14~99 사이로 입력해 주세요' } } };
  }
  return { provided: true, value: n };
}
function parseProfileGender(v) {
  if (v === undefined) return { provided: false };
  if (v === null || v === '') return { provided: true, value: null };
  if (v === 'M' || v === 'F') return { provided: true, value: v };
  return { provided: true, error: { status: 400, body: { error: 'invalid_gender', message: '성별은 남성·여성 중에서 선택해 주세요' } } };
}
function parseProfileBio(v, user) {
  if (v === undefined) return { provided: false };
  if (v === null) return { provided: true, value: null };
  if (typeof v !== 'string') {
    return { provided: true, error: { status: 400, body: { error: 'invalid_bio', message: '한 줄 소개는 80자 이내로 입력해 주세요' } } };
  }
  let s = v.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
  if (s) {
    const chk = checkText(s, 'profile_bio', user);
    if (chk) return { provided: true, error: chk };
    if (s.length > 80) s = s.slice(0, 80);
  }
  return { provided: true, value: s || null };
}
/** 다른 회원에게 보여 줄 공개 프로필 요약 — 이메일·google_sub·toss_anon_key 등 비공개 필드는 절대 담지 않는다 */
function publicProfileMeta(userId) {
  const empty = { nick: null, photo: null, age: null, gender: null, bio: null, tags: [] };
  if (!userId) return empty;
  const u = q1('SELECT nickname, avatar_url, age, gender, bio, interest_tags FROM users WHERE id = ?', [userId]);
  if (!u) return empty;
  return {
    nick: u.nickname || null, photo: u.avatar_url || null,
    age: (u.age === null || u.age === undefined || u.age === '') ? null : Number(u.age),
    gender: (u.gender === 'M' || u.gender === 'F') ? u.gender : null,
    bio: u.bio ? String(u.bio) : null,
    tags: jparse(u.interest_tags, [])
  };
}

/* ── 조회자 화면에서 숨길 작성자 ─────────────────────────────────────
   내가 차단한 사용자 + 이용 정지 회원 (+ 그 방에서 강퇴된 사용자).
   메시지·방 마지막 메시지·토크·토크 댓글·실시간 broadcast 에 모두 적용한다. */
function hiddenAuthorSet(viewer, roomId) {
  const out = new Set();
  if (viewer && viewer.id) q('SELECT blocked_user_id FROM blocks WHERE user_id = ?', [viewer.id]).forEach((r) => out.add(r.blocked_user_id));
  q("SELECT id FROM users WHERE status = 'suspended'").forEach((r) => out.add(r.id));
  if (roomId) q('SELECT user_id FROM room_kicks WHERE room_id = ?', [roomId]).forEach((r) => out.add(r.user_id));
  return out;
}

/* ── 직렬화 (프론트 state 모양과 호환) ────────────────────────────── */
function countRoomMembers(roomId) {
  const r = q1('SELECT COUNT(*) AS n FROM room_members WHERE room_id = ?', [roomId]);
  return Number(r && r.n) || 0;
}
function isRoomMember(roomId, userId) {
  return !!q1('SELECT 1 AS x FROM room_members WHERE room_id = ? AND user_id = ?', [roomId, userId]);
}
/** 방 안에서 메시지 시각을 엄격히 증가시킨다 — 같은 밀리초에 연속 전송돼도
   lastMessage(ORDER BY ts DESC, id DESC) 가 방금 보낸 메시지가 되게 한다. */
function nextRoomMessageTs(roomId) {
  const row = q1('SELECT MAX(ts) AS t FROM messages WHERE room_id = ?', [roomId]);
  const last = Number(row && row.t) || 0;
  const t = now();
  return t > last ? t : last + 1;
}

/* ── 채팅방 첨부(사진·파일) · 이모티콘 도우미 ──────────────────────── */
/** 표시 이름 정리 — 경로( / \ )·제어문자·줄바꾸기·HTML 위험 문자 제거, 최대 120자(확장자 유지) */
function sanitizeAttachmentName(raw) {
  let s = String(raw == null ? '' : raw);
  s = s.replace(/[\u0000-\u001f\u007f]/g, ' ');
  s = s.replace(/[\\/]+/g, ' ');
  s = s.replace(/[<>:"|?*]/g, '');
  s = s.replace(/\.{2,}/g, '.');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/^\.+/, '').trim();
  if (!s || s === '.' || s === '..') return '';
  if (s.length > 120) {
    const ext = path.extname(s).slice(0, 10);
    s = s.slice(0, Math.max(1, 120 - ext.length)) + ext;
  }
  return s;
}
/** 이미지 파일 내용(매직 바이트) 확인 — 확장자만 바꿔 올린 파일을 거른다 */
function isValidImageContent(ext, buf) {
  if (!buf || buf.length < 12) return false;
  if (ext === '.jpg' || ext === '.jpeg') return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  if (ext === '.png') return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47 && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a;
  if (ext === '.gif') { const h = buf.slice(0, 6).toString('ascii'); return h === 'GIF87a' || h === 'GIF89a'; }
  if (ext === '.webp') return buf.slice(0, 4).toString('ascii') === 'RIFF' && buf.slice(8, 12).toString('ascii') === 'WEBP';
  return false;
}
/** 다운로드용 Content-Disposition — ASCII 폴백 + RFC 5987 filename* (한글 파일명 유지) */
function contentDispositionAttachment(name) {
  const original = String(name || 'file');
  const ascii = original.replace(/[\r\n"]/g, ' ').replace(/[^\x20-\x7e]/g, '_').trim() || 'file';
  let encoded = '';
  try { encoded = encodeURIComponent(original).replace(/['()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase()); } catch (e) { encoded = 'file'; }
  return 'attachment; filename="' + ascii + '"; filename*=UTF-8\'\'' + encoded;
}
/** 이모티콘 본문('😊 안녕하세요!') → { emoji, label } */
function parseEmoticonBody(body) {
  const s = String(body || '').trim();
  if (!s) return { emoji: '', label: '' };
  const sp = s.indexOf(' ');
  if (sp === -1) return { emoji: s, label: '' };
  return { emoji: s.slice(0, sp), label: s.slice(sp + 1).trim() };
}
/** 알림·목록·신고 스냅샷용 한 줄 미리보기 */
function messagePreviewText(m) {
  if (!m) return '';
  const type = m.msg_type || (m.img ? 'image' : 'text');
  if (type === 'image') return String(m.body || '').trim() ? String(m.body) : '사진을 보냈어요';
  if (type === 'file') return '📎 ' + (m.attachment_name || '파일');
  return m.body || '';
}
/** POST /api/rooms/:id/messages 의 msg_type='emoticon' 입력 검증
   · 허용 목록(lib/emoticons.js) id → 서버가 정한 emoji·label 사용
   · 직접 emoji + label → 단일 이모지(≤16 UTF-16)·짧은 문구(≤20자)만 허용하고 금칙어·사기 패턴 검사 */
const EMOJI_ONLY_RE = /^(?:\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d|\ufe0f|\u20e3)+$/u;
const EMOJI_HAS_PIC_RE = /\p{Extended_Pictographic}/u;
function parseEmoticonInput(b, user) {
  const bad = { ok: false, status: 400, body: { error: 'invalid_emoticon', message: '허용되지 않은 이모티콘이에요' } };
  let idRaw = '';
  if (typeof b.emoticonId === 'string') idRaw = b.emoticonId;
  else if (typeof b.emoticon === 'string') idRaw = b.emoticon;
  else if (b.emoticon && typeof b.emoticon === 'object' && typeof b.emoticon.id === 'string') idRaw = b.emoticon.id;
  idRaw = idRaw.trim();
  if (idRaw) {
    if (idRaw.length > 40) return bad;
    const hit = EMOTICONS.BY_ID[idRaw];
    if (!hit) return bad;
    return { ok: true, emoji: hit.emoji, label: hit.label, body: hit.emoji + (hit.label ? ' ' + hit.label : '') };
  }
  const rawEmoji = typeof b.emoji === 'string' ? b.emoji : (typeof b.text === 'string' ? b.text : '');
  const emoji = rawEmoji.trim();
  if (!emoji || emoji.length > 16) return bad;
  if (/[\u0000-\u001f\u007f<>]/.test(emoji)) return bad;
  if (!EMOJI_ONLY_RE.test(emoji) || !EMOJI_HAS_PIC_RE.test(emoji)) return bad;
  let label = b.label != null ? String(b.label) : '';
  label = label.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (label.length > 20 || /[<>]/.test(label)) return bad;
  if (label) {
    const chk = checkText(label, 'room_message', user);
    if (chk) return { ok: false, status: chk.status, body: chk.body };
  }
  return { ok: true, emoji, label, body: emoji + (label ? ' ' + label : '') };
}
/** 방 삭제 시 data/uploads/<roomId>/ 를 통째로 지운다 (고아 파일 방지) */
function removeRoomUploads(roomId) {
  try {
    const id = String(roomId || '');
    if (!/^[A-Za-z0-9_-]{1,80}$/.test(id)) return false;
    const base = path.resolve(UPLOADS_DIR);
    const dir = path.resolve(base, id);
    if (dir.indexOf(base + path.sep) !== 0) return false;
    if (!fs.existsSync(dir)) return false;
    fs.rmSync(dir, { recursive: true, force: true });
    return true;
  } catch (e) { console.warn('[upload] 방 첨부 삭제 실패', e.message); return false; }
}
function serializeMessage(m, viewer) {
  if (!m) return null;
  const hidden = !!m.hidden_at;
  const mine = !!(viewer && (m.user_id === viewer.id || m.user_id === 'me'));
  const author = publicProfileMeta(m.user_id);
  let msgType = m.msg_type || 'text';
  if (msgType === 'text' && m.img) msgType = 'image';   // 예전 data URL 사진 메시지 호환
  let attachment = null;
  if (!hidden && m.attachment_url && (msgType === 'image' || msgType === 'file')) {
    attachment = {
      url: m.attachment_url, name: m.attachment_name || '',
      size: Number(m.attachment_size) || 0, mime: m.attachment_mime || ''
    };
  }
  const emoticon = (!hidden && msgType === 'emoticon') ? parseEmoticonBody(m.body) : null;
  return {
    id: m.id, roomId: m.room_id,
    uid: mine ? 'me' : m.user_id, userId: m.user_id,
    nick: m.nick, text: hidden ? '' : (m.body || ''), img: hidden ? null : (m.img || null),
    msgType, attachment, emoticon,
    age: author.age, gender: author.gender, bio: author.bio,
    ts: m.ts, demo: !!m.demo, hidden, mine
  };
}
/* ── 방 초대 직렬화 (room_invites) ─────────────────────────────── */
function inviteRoomSummary(r) {
  const members = (Number(r.members_base) || 0) + countRoomMembers(r.id);
  return {
    roomId: r.id, roomTitle: r.title, areaKey: r.area_key,
    dong: r.dong || '', areaName: areaDisplayLabel(r.area_key, r.dong),
    members, maxMembers: r.max_members || null
  };
}
function serializeInvite(inv, room, fromUser) {
  const sum = room ? inviteRoomSummary(room) : { roomId: inv.room_id, roomTitle: '채팅방', areaKey: '', dong: '', areaName: '', members: 0, maxMembers: null };
  return Object.assign({ id: inv.id }, sum, {
    fromUserId: inv.from_user_id,
    fromNick: fromUser ? (fromUser.nickname || '이웃') : '이웃',
    fromPhoto: fromUser ? (fromUser.avatar_url || null) : null,
    status: inv.status, createdAt: inv.created_at, respondedAt: inv.responded_at || null
  });
}
function pendingInvitesFor(userId) {
  const rows = q("SELECT * FROM room_invites WHERE to_user_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 50", [userId]);
  const out = [];
  rows.forEach((inv) => {
    const room = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL AND closed_at IS NULL', [inv.room_id]);
    if (!room) return;
    const fromUser = q1('SELECT id, nickname, avatar_url FROM users WHERE id = ?', [inv.from_user_id]);
    out.push(serializeInvite(inv, room, fromUser));
  });
  return out;
}
function serializeRoom(r, viewer, loc) {
  if (!r) return null;
  const joined = viewer ? isRoomMember(r.id, viewer.id) : false;
  const members = (Number(r.members_base) || 0) + countRoomMembers(r.id);
  // 마지막 메시지도 차단·정지·강퇴한 작성자의 것은 건너뛰고 보여 준다
  const hiddenAuthors = hiddenAuthorSet(viewer, r.id);
  const lastRows = q('SELECT * FROM messages WHERE room_id = ? AND deleted_at IS NULL ORDER BY ts DESC, id DESC LIMIT 20', [r.id]);
  const last = lastRows.find((m) => !hiddenAuthors.has(m.user_id)) || null;
  const ownerMe = !!(viewer && r.owner_id && r.owner_id === viewer.id);
  const joinedRow = joined ? q1('SELECT joined_at FROM room_members WHERE room_id = ? AND user_id = ?', [r.id, viewer.id]) : null;
  const ref = loc || areaCenter(r.area_key) || null;
  const rawDist = ref ? itemDistanceM(r, ref) : 0;
  const distanceM = Math.round(rawDist / 100) * 100;
  const hostMeta = publicProfileMeta(r.host_uid || r.owner_id);
  return {
    id: r.id, areaKey: r.area_key, cat: r.cat, title: r.title, intro: r.intro || '',
    radius: r.radius, d: distanceM, dong: r.dong || '', members, maxMembers: r.max_members || null,
    distanceM, distanceBand: distanceBand(rawDist),
    tags: jparse(r.tags, []), demo: !!r.demo, ownerMe,
    host: {
      uid: r.host_uid || null, nick: r.host_nick || hostMeta.nick || '동네지기',
      photo: r.host_photo || hostMeta.photo || null,
      age: hostMeta.age, gender: hostMeta.gender, bio: hostMeta.bio, tags: hostMeta.tags
    },
    created: r.created_at, fromTalk: r.from_talk_id || null, closed: !!r.closed_at,
    joined, joinedAt: joinedRow ? joinedRow.joined_at : null,
    lastMessage: last ? serializeMessage(last, viewer) : null,
    lastTs: last ? last.ts : (r.created_at || 0)
  };
}
function visibleRoomMessages(roomId, viewer) {
  const rows = q('SELECT * FROM messages WHERE room_id = ? AND deleted_at IS NULL ORDER BY ts ASC, id ASC', [roomId]);
  const hide = hiddenAuthorSet(viewer, roomId);
  return rows.filter((m) => !hide.has(m.user_id)).map((m) => serializeMessage(m, viewer));
}
function serializeTalkComment(c, viewer) {
  const mine = !!(viewer && c.user_id && c.user_id === viewer.id);
  const author = publicProfileMeta(c.user_id);
  return {
    id: c.id, uid: mine ? 'me' : (c.user_id || null), userId: c.user_id || null,
    nick: c.nick || '이웃', text: c.hidden_at ? '' : (c.body || ''), ts: c.ts,
    age: author.age, gender: author.gender, bio: author.bio,
    demo: !!c.demo, mine, hidden: !!c.hidden_at
  };
}
function serializeTalk(t, viewer, loc) {
  const hide = hiddenAuthorSet(viewer);
  const cs = q('SELECT * FROM talk_comments WHERE talk_id = ? AND deleted_at IS NULL AND hidden_at IS NULL ORDER BY ts ASC', [t.id])
    .filter((c) => !c.user_id || !hide.has(c.user_id));
  const mine = !!(viewer && t.user_id === viewer.id);
  const comments = cs.map((c) => serializeTalkComment(c, viewer));
  const link = q1('SELECT room_id FROM talk_rooms WHERE talk_id = ?', [t.id]);
  const ref = loc || areaCenter(t.area_key) || null;
  const rawDist = ref ? itemDistanceM(t, ref) : 0;
  const distanceM = Math.round(rawDist / 100) * 100;
  const author = publicProfileMeta(t.user_id);
  return {
    id: t.id, areaKey: t.area_key, title: t.title || '', text: t.body, tags: jparse(t.tags, []),
    dong: t.dong || '', d: distanceM, distanceM, distanceBand: distanceBand(rawDist), ts: t.ts, uid: mine ? 'me' : t.user_id, userId: t.user_id,
    nick: t.nick || '이웃', age: author.age, gender: author.gender, bio: author.bio, demo: !!t.demo, mine,
    comments, commentsCount: comments.length, roomId: link ? link.room_id : null,
    lastActivity: Math.max(t.ts, comments.length ? comments[comments.length - 1].ts : 0)
  };
}
function serializeReport(r, viewer) {
  const tt = r.target_type || (r.talk_comment_id ? 'talk_comment' : r.talk_id ? 'talk' : r.message_id ? 'message' : 'room');
  return {
    id: r.id, uid: r.target_uid ? (viewer && r.target_uid === viewer.id ? 'me' : r.target_uid) : null,
    targetUid: r.target_uid || null, nick: r.target_nick || '이웃', reason: r.reason,
    roomId: r.room_id || null, roomTitle: r.room_title || '채팅방',
    at: r.created_at, msgId: r.message_id || null, msgText: r.msg_text || '',
    targetType: tt, talkId: r.talk_id || null, talkCommentId: r.talk_comment_id || null,
    contextMsgs: jparse(r.context_msgs, []), status: r.status, result: r.result || null,
    resolvedAt: r.resolved_at || null, reporterId: r.reporter_id
  };
}

/* ── WebSocket 실시간 ─────────────────────────────────────────────── */
const wss = new WebSocketServer({ noServer: true });
const roomSubs = new Map();     // roomId -> Set<ws>
const pushCooldown = new Map(); // userId:roomId -> lastSentAt

function wsSendJson(ws, obj) {
  try { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); } catch (e) {}
}
function subscribedUsers(roomId) {
  const out = new Set();
  const set = roomSubs.get(roomId);
  if (set) set.forEach((ws) => { if (ws._user) out.add(ws._user.id); });
  return out;
}
function onlineMap() {
  const seen = {};
  wss.clients.forEach((ws) => {
    if (ws.readyState === 1 && ws._user) {
      const ak = ws._areaKey || 'cheonan-seobuk';
      if (!seen[ak]) seen[ak] = new Set();
      seen[ak].add(ws._user.id);
    }
  });
  const m = {};
  allAreas().forEach((a) => { m[a.key] = seen[a.key] ? seen[a.key].size : 0; });
  return m;
}
function broadcastAll(obj) {
  wss.clients.forEach((ws) => { if (ws.readyState === 1) wsSendJson(ws, obj); });
}
function broadcastOnline() { broadcastAll({ type: 'online', online: onlineMap() }); }
function sendToUser(userId, obj) {
  if (!userId) return;
  wss.clients.forEach((ws) => {
    if (ws.readyState === 1 && ws._user && ws._user.id === userId) wsSendJson(ws, obj);
  });
}
function broadcastRoomMessage(roomId, mRow) {
  const set = roomSubs.get(roomId);
  if (!set) return;
  set.forEach((ws) => {
    // 내가 차단·강퇴·정지한 사람의 메시지는 실시간으로도 내려보내지 않는다
    if (ws._user && hiddenAuthorSet(ws._user, roomId).has(mRow.user_id)) return;
    wsSendJson(ws, { type: 'message', roomId, message: serializeMessage(mRow, ws._user) });
  });
}
function broadcastRoomActivity(row, mRow) {
  const roomId = row.id;
  const subs = roomSubs.get(roomId) || new Set();
  wss.clients.forEach((ws) => {
    if (ws.readyState !== 1 || !ws._user) return;
    if (!areaInLivingRange(ws._areaKey, row)) return;
    if (subs.has(ws)) return;
    if (hiddenAuthorSet(ws._user, roomId).has(mRow.user_id)) return;
    wsSendJson(ws, { type: 'room_activity', roomId, message: serializeMessage(mRow, ws._user) });
  });
}
function broadcastRoomUpdate(r) {
  const set = roomSubs.get(r.id);
  if (set) set.forEach((ws) => { wsSendJson(ws, { type: 'room_update', room: serializeRoom(r, ws._user, wsViewerLoc(ws, r)) }); });
  wss.clients.forEach((ws) => {
    if (ws.readyState === 1 && ws._user && areaInLivingRange(ws._areaKey, r) && !(set && set.has(ws))) {
      wsSendJson(ws, { type: 'room_update', room: serializeRoom(r, ws._user, wsViewerLoc(ws, r)) });
    }
  });
}
function broadcastAreaRoomCreated(r, exceptUserId) {
  wss.clients.forEach((ws) => {
    if (ws.readyState === 1 && ws._user && areaInLivingRange(ws._areaKey, r) && ws._user.id !== exceptUserId) {
      wsSendJson(ws, { type: 'room_created', room: serializeRoom(r, ws._user, wsViewerLoc(ws, r)) });
    }
  });
}
function broadcastTalkCreated(t) {
  wss.clients.forEach((ws) => {
    if (ws.readyState === 1 && ws._user && areaInLivingRange(ws._areaKey, t) && !hiddenAuthorSet(ws._user).has(t.user_id)) {
      wsSendJson(ws, { type: 'talk_created', talk: serializeTalk(t, ws._user, wsViewerLoc(ws, t)) });
    }
  });
}
function broadcastTalkComment(talkRow, cRow) {
  wss.clients.forEach((ws) => {
    if (ws.readyState === 1 && ws._user && areaInLivingRange(ws._areaKey, talkRow) && !hiddenAuthorSet(ws._user).has(cRow.user_id)) {
      wsSendJson(ws, { type: 'talk_comment', talkId: talkRow.id, comment: serializeTalkComment(cRow, ws._user) });
    }
  });
}

wss.on('connection', (ws, req) => {
  ws._rooms = new Set();
  ws._isAlive = true;
  wsSendJson(ws, {
    type: 'hello',
    user: { id: ws._user.id, nickname: ws._user.nickname },
    online: onlineMap()
  });

  ws.on('pong', () => { ws._isAlive = true; });
  ws.on('message', (buf) => {
    let d;
    try { d = JSON.parse(buf.toString('utf8')); } catch (e) { return; }
    if (!d || typeof d.type !== 'string') return;

    if (d.type === 'ping') { wsSendJson(ws, { type: 'pong' }); return; }
    if (d.type === 'set_area') {
      if (validArea(d.areaKey)) { ws._areaKey = d.areaKey; broadcastOnline(); }
      return;
    }
    if (d.type === 'subscribe' || d.type === 'join_room') {
      const rid = String(d.roomId || '');
      if (!rid) return;
      const rm = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [rid]);
      if (!rm) { wsSendJson(ws, { type: 'error', error: 'room_not_found', roomId: rid }); return; }
      if (!ws._rooms.has(rid)) {
        ws._rooms.add(rid);
        if (!roomSubs.has(rid)) roomSubs.set(rid, new Set());
        roomSubs.get(rid).add(ws);
      }
      if (ws._areaKey !== rm.area_key) { ws._areaKey = rm.area_key; broadcastOnline(); }
      wsSendJson(ws, { type: 'subscribed', roomId: rid });
      return;
    }
    if (d.type === 'unsubscribe' || d.type === 'leave_room') {
      const rid = String(d.roomId || '');
      const set = roomSubs.get(rid);
      if (set) { set.delete(ws); if (!set.size) roomSubs.delete(rid); }
      ws._rooms.delete(rid);
      return;
    }
    if (d.type === 'typing') {
      const rid = String(d.roomId || '');
      const set = roomSubs.get(rid);
      if (!set) return;
      set.forEach((c) => { if (c !== ws && c.readyState === 1) wsSendJson(c, { type: 'typing', roomId: rid, uid: ws._user.id, nick: ws._user.nickname }); });
      return;
    }
  });
  ws.on('close', () => {
    ws._rooms.forEach((rid) => {
      const set = roomSubs.get(rid);
      if (set) { set.delete(ws); if (!set.size) roomSubs.delete(rid); }
    });
    ws._rooms.clear();
    broadcastOnline();
  });
  ws.on('error', () => {});
});

setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws._isAlive === false) { try { ws.terminate(); } catch (e) {} return; }
    ws._isAlive = false;
    try { ws.ping(); } catch (e) {}
  });
}, 30000).unref();

/* ── Web Push 발송 ───────────────────────────────────────────────── */
function sendPushToUser(userId, payload) {
  if (!vapid) return Promise.resolve({ sent: 0 });
  const subs = q('SELECT * FROM push_subscriptions WHERE user_id = ?', [userId]);
  if (!subs.length) return Promise.resolve({ sent: 0 });
  const str = JSON.stringify(payload);
  let sent = 0;
  return Promise.all(subs.map((s) =>
    Promise.resolve()
      .then(() => webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, str, { TTL: 3600, urgency: 'normal' }))
      .then(() => { sent++; run('UPDATE push_subscriptions SET last_seen_at = ?, failed_count = 0 WHERE id = ?', [now(), s.id]); })
      .catch((err) => {
        const sc = err && err.statusCode;
        if (sc === 404 || sc === 410) run('DELETE FROM push_subscriptions WHERE id = ?', [s.id]);
        else run('UPDATE push_subscriptions SET failed_count = failed_count + 1 WHERE id = ?', [s.id]);
      })
  )).then(() => ({ sent }));
}

function notifyRoomMessage(room, mRow, sender) {
  try {
    const members = q('SELECT user_id FROM room_members WHERE room_id = ?', [room.id]).map((x) => x.user_id).filter((id) => id !== sender.id);
    if (!members.length) return;
    const muted = new Set(q('SELECT user_id FROM muted_rooms WHERE room_id = ?', [room.id]).map((x) => x.user_id));
    const blockedBy = new Set(q('SELECT user_id FROM blocks WHERE blocked_user_id = ?', [sender.id]).map((x) => x.user_id));
    const online = subscribedUsers(room.id);
    const t = now();
    const body = (sender.nickname || '이웃') + ': ' + (messagePreviewText(mRow) || '새 메시지');
    members.forEach((uid) => {
      if (blockedBy.has(uid) || muted.has(uid) || online.has(uid)) return;
      const ck = uid + ':' + room.id;
      if (t - (pushCooldown.get(ck) || 0) < 30000) return;
      const subs = q1('SELECT id FROM push_subscriptions WHERE user_id = ? LIMIT 1', [uid]);
      if (!subs) return;
      pushCooldown.set(ck, t);
      sendPushToUser(uid, {
        title: '동네톡 · ' + room.title,
        body: body.slice(0, 120),
        roomId: room.id, talkId: '',
        url: './?room=' + encodeURIComponent(room.id)
      }).then((r) => addAudit(null, 'push_sent', 'room', room.id, { user_id: uid, status: 'sent:' + r.sent }));
    });
  } catch (e) { console.error('[push] notify error', e.message); }
}

/* ── Google OAuth 2.0 (Authorization Code + PKCE) ────────────────── */
let jwksCache = { at: 0, keys: null };
async function getGoogleJwks() {
  if (jwksCache.keys && Date.now() - jwksCache.at < 3600 * 1000) return jwksCache.keys;
  const r = await fetch('https://www.googleapis.com/oauth2/v3/certs');
  if (!r.ok) throw new Error('jwks_fetch_failed');
  const j = await r.json();
  jwksCache = { at: Date.now(), keys: j.keys || [] };
  return jwksCache.keys;
}
async function verifyGoogleIdToken(idToken, clientId) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw new Error('bad_id_token');
  const header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  const payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
  if (header.alg !== 'RS256') throw new Error('bad_alg');
  const keys = await getGoogleJwks();
  const jwk = keys.find((k) => k.kid === header.kid) || keys[0];
  if (!jwk) throw new Error('no_jwk');
  const pub = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const ok = crypto.verify('RSA-SHA256', Buffer.from(parts[0] + '.' + parts[1]), pub, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new Error('bad_signature');
  if (['https://accounts.google.com', 'accounts.google.com'].indexOf(payload.iss) === -1) throw new Error('bad_iss');
  if (payload.aud !== clientId) throw new Error('bad_aud');
  if (!payload.exp || payload.exp * 1000 < Date.now() - 60000) throw new Error('expired');
  return payload;
}
function baseUrl(req) {
  const proto = isSecureReq(req) ? 'https' : 'http';
  return proto + '://' + (req.headers.host || ('localhost:' + PORT));
}
/* ── 안드로이드 앱 Google 로그인 세션 넘김 — 1회용 교환 코드 ──────────────
   Android WebView 와 외부 브라우저(Chrome 등)는 쿠키 저장소가 서로 다르다.
   · 웹/PC: 예전과 똑같이 콜백에서 브라우저에 dt_sid 세션 쿠키를 심고 next 로 이동한다.
   · 안드로이드 앱: /api/auth/google?client=android 로 시작한 흐름만 콜백에서 브라우저에
     세션 쿠키를 심지 않고, 90초·1회용 교환 코드를 만들어 dongnetalk://auth?code=... 딥링크
     랜딩 페이지로 보낸다. 앱 WebView 가 그 코드로 /api/auth/app-exchange?code=... 를 열면
     그때 WebView 쿠키 저장소에 같은 dt_sid 세션 쿠키가 심긴다. */
const APP_EXCHANGE_TTL_MS = 90 * 1000;
const APP_EXCHANGE_CODE_RE = /^[A-Za-z0-9_-]{20,128}$/;
function hashAppExchangeCode(code) { return crypto.createHash('sha256').update(String(code)).digest('hex'); }
function createAppExchangeCode(sessionId, next) {
  const code = crypto.randomBytes(32).toString('base64url');
  const t = now();
  // 오래된(만료·사용된 지 하루 지난) 교환 코드는 기회주의적으로 청소한다
  run('DELETE FROM app_exchange_codes WHERE used_at IS NOT NULL AND used_at < ?', [t - 24 * 3600 * 1000]);
  run('DELETE FROM app_exchange_codes WHERE used_at IS NULL AND expires_at < ?', [t - 24 * 3600 * 1000]);
  run('INSERT INTO app_exchange_codes(code_hash, session_id, next, created_at, expires_at, used_at) VALUES (?, ?, ?, ?, ?, NULL)',
    [hashAppExchangeCode(code), sessionId, (next && next[0] === '/' && next.indexOf('//') !== 0) ? next : '/', t, t + APP_EXCHANGE_TTL_MS]);
  return code;
}
/** 존재·미만료·미사용을 확인하고 단일 UPDATE 로 원자적 1회 소비한다. 실패 시 null */
function consumeAppExchangeCode(code) {
  const raw = String(code || '');
  if (!APP_EXCHANGE_CODE_RE.test(raw)) return null;
  const h = hashAppExchangeCode(raw);
  const t = now();
  const row = q1('SELECT * FROM app_exchange_codes WHERE code_hash = ?', [h]);
  if (!row || row.used_at) return null;
  if (Number(row.expires_at) < t) return null;
  const changed = runChanges('UPDATE app_exchange_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL AND expires_at >= ?', [t, h, t]);
  if (!changed) return null;
  return row;
}
function escHtml(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
/** 외부 브라우저에서 로그인을 마친 뒤 앱(동네톡)으로 돌아가는 딥링크 랜딩 페이지 */
function sendAndroidAuthLanding(res, opts) {
  const o = opts || {};
  const isErr = !!o.error;
  const deepLink = isErr
    ? 'dongnetalk://auth?error=' + encodeURIComponent(String(o.error))
    : 'dongnetalk://auth?code=' + encodeURIComponent(String(o.code || ''));
  const title = isErr ? '동네톡 로그인을 마치지 못했어요' : '로그인이 완료됐어요!';
  const sub = isErr
    ? '앱으로 돌아가 다시 로그인해 주세요. (' + escHtml(o.error) + ')'
    : '동네톡 앱으로 돌아가는 중이에요. 잠시만 기다려 주세요.';
  const html = '<!doctype html><html lang="ko"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta name="referrer" content="no-referrer">'
    + '<title>동네톡 로그인</title><style>'
    + 'html,body{margin:0;height:100%;background:#f4f2ff;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif}'
    + '.wrap{min-height:100%;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}'
    + '.card{width:100%;max-width:360px;background:#fff;border-radius:22px;padding:34px 24px 28px;text-align:center;box-shadow:0 12px 34px rgba(74,64,170,.16)}'
    + '.logo{display:inline-block;font-size:13px;font-weight:800;letter-spacing:.04em;color:#5b4fe0;background:#eeeaff;border-radius:999px;padding:5px 12px}'
    + 'h1{margin:16px 0 8px;font-size:21px;color:#1d1b3a;line-height:1.35}'
    + 'p{margin:0 0 22px;font-size:14px;color:#66658a;line-height:1.6}'
    + 'a.btn{display:block;text-decoration:none;background:#5b4fe0;color:#fff;font-size:16px;font-weight:800;border-radius:14px;padding:15px 12px}'
    + '.hint{margin:16px 0 0;font-size:12px;color:#8b89a8}'
    + '</style></head><body><div class="wrap"><div class="card">'
    + '<span class="logo">동네톡</span><h1>' + escHtml(title) + '</h1><p>' + sub + '</p>'
    + '<a class="btn" id="dtalk-go" href="' + escHtml(deepLink) + '">동네톡 앱으로 돌아가기</a>'
    + '<p class="hint">앱이 자동으로 열리지 않으면 위 버튼을 눌러 주세요.</p>'
    + '</div></div><script>(function(){var u=' + JSON.stringify(deepLink).replace(/</g, '\\u003c') + ';'
    + 'function go(){try{window.location.href=u;}catch(e){}}'
    + 'setTimeout(go,80);'
    + 'var b=document.getElementById("dtalk-go");if(b)b.addEventListener("click",function(ev){ev.preventDefault();go();});'
    + '})();</script></body></html>';
  res.writeHead(200, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  });
  res.end(html);
}
function sendAppExchangeError(res) {
  const html = '<!doctype html><html lang="ko"><head><meta charset="utf-8">'
    + '<meta name="viewport" content="width=device-width,initial-scale=1">'
    + '<meta name="referrer" content="no-referrer">'
    + '<title>동네톡 로그인</title><style>'
    + 'html,body{margin:0;height:100%;background:#f4f2ff;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif}'
    + '.wrap{min-height:100%;display:flex;align-items:center;justify-content:center;padding:24px;box-sizing:border-box}'
    + '.card{width:100%;max-width:360px;background:#fff;border-radius:22px;padding:34px 24px 28px;text-align:center;box-shadow:0 12px 34px rgba(74,64,170,.16)}'
    + 'h1{margin:0 0 10px;font-size:20px;color:#1d1b3a}'
    + 'p{margin:0 0 22px;font-size:14px;color:#66658a;line-height:1.6}'
    + 'a.btn{display:block;text-decoration:none;background:#5b4fe0;color:#fff;font-size:16px;font-weight:800;border-radius:14px;padding:15px 12px}'
    + '</style></head><body><div class="wrap"><div class="card">'
    + '<h1>로그인 정보가 만료됐어요</h1>'
    + '<p>로그인에 쓰는 시간이 지났거나 이미 사용된 링크예요. 동네톡으로 돌아가 Google 로그인을 다시 시도해 주세요.</p>'
    + '<a class="btn" href="/">동네톡으로 돌아가기</a>'
    + '</div></div></body></html>';
  res.writeHead(400, {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer'
  });
  res.end(html);
}
/* GET /api/auth/app-exchange?code=... — 안드로이드 앱 WebView 가 1회용 교환 코드로 세션 쿠키를 받는다 */
function appExchange(req, res, url) {
  const code = String(url.searchParams.get('code') || '');
  const row = consumeAppExchangeCode(code);
  if (!row) return sendAppExchangeError(res);
  const s = sessionRow(row.session_id);
  const user = s ? q1('SELECT * FROM users WHERE id = ?', [s.user_id]) : null;
  if (!s || !user) {
    if (s) run('DELETE FROM sessions WHERE id = ?', [row.session_id]);
    return sendAppExchangeError(res);
  }
  if (user.status === 'suspended') {
    run('DELETE FROM sessions WHERE id = ?', [row.session_id]);
    return sendAppExchangeError(res);
  }
  const next = (row.next && row.next[0] === '/' && row.next.indexOf('//') !== 0) ? row.next : '/';
  setSessionCookie(req, res, row.session_id);
  setCookie(req, res, 'dt_oauth_state=', 0);
  return redirect(res, next);
}
function startGoogleOAuth(req, res, url) {
  if (!googleLoginReady()) return json(res, 503, { error: 'google_login_disabled' });
  const c = getAuthConfig();
  const redirectUri = c.redirect_uri || (baseUrl(req) + '/api/auth/google/callback');
  const state = crypto.randomBytes(24).toString('hex');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  let next = String(url.searchParams.get('next') || '/');
  if (next[0] !== '/' || next.indexOf('//') === 0) next = '/';
  // ?client=android 로 들어온 흐름만 앱 세션 넘김(교환 코드)을 쓴다. 없으면 예전과 같은 웹 흐름.
  const client = String(url.searchParams.get('client') || '').toLowerCase() === 'android' ? 'android' : 'web';
  run('INSERT INTO oauth_states(state, code_verifier, next, created_at, client) VALUES (?, ?, ?, ?, ?)', [state, verifier, next, now(), client]);
  setCookie(req, res, 'dt_oauth_state=' + state, 600);
  const authUrl = 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: c.google_client_id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account'
  }).toString();
  return redirect(res, authUrl);
}
async function googleCallback(req, res, url) {
  const c = getAuthConfig();
  // 안드로이드 앱 흐름(client=android)이면 실패해도 브라우저 대신 앱 딥링크 안내 페이지로 보낸다.
  const stateForClient = url.searchParams.get('state');
  const preRow = stateForClient ? q1('SELECT client FROM oauth_states WHERE state = ?', [stateForClient]) : null;
  const preAndroid = !!(preRow && String(preRow.client || '').toLowerCase() === 'android');
  const errRedirect = (code) => (preAndroid
    ? sendAndroidAuthLanding(res, { error: code })
    : redirect(res, '/?auth_error=' + encodeURIComponent(code)));
  try {
    if (!googleLoginReady()) return errRedirect('google_disabled');
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (!code || !state) return errRedirect('missing_code');
    const cookieState = parseCookies(req).dt_oauth_state;
    if (cookieState && cookieState !== state) return errRedirect('state_mismatch');
    const row = q1('SELECT * FROM oauth_states WHERE state = ?', [state]);
    if (!row) return errRedirect('state_missing');
    run('DELETE FROM oauth_states WHERE state = ?', [state]);
    if (now() - Number(row.created_at) > 10 * 60 * 1000) return errRedirect('state_expired');

    const redirectUri = c.redirect_uri || (baseUrl(req) + '/api/auth/google/callback');
    const secret = decryptSecret(c.google_client_secret_enc);
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: c.google_client_id,
        client_secret: secret,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: row.code_verifier || ''
      }).toString()
    });
    const tokenJson = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok) { console.error('[oauth] token exchange failed', tokenRes.status, tokenJson.error); return errRedirect('token_exchange'); }

    let info = null;
    if (tokenJson.id_token) {
      info = await verifyGoogleIdToken(tokenJson.id_token, c.google_client_id);
    }
    // ID 토큰은 profile 스코프여도 picture·name 을 보장하지 않는다(계정에 사진이 없거나 가끔 생략) —
    // access_token 이 있으면 userinfo 로 사진·이름을 보완한다(기존 Google 계정 사진 복원 버튼에 필요)
    if (tokenJson.access_token && (!info || !info.picture || !info.name)) {
      try {
        const ur = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + tokenJson.access_token } });
        if (ur.ok) {
          const uj = await ur.json();
          if (!info) {
            info = { sub: uj.sub, email: uj.email, name: uj.name, picture: uj.picture };
          } else {
            if (!info.picture && uj.picture) info.picture = uj.picture;
            if (!info.name && uj.name) info.name = uj.name;
            if (!info.email && uj.email) info.email = uj.email;
          }
        } else if (!info) {
          return errRedirect('userinfo');
        }
      } catch (e) {
        if (!info) return errRedirect('userinfo');
      }
    }
    if (!info || !info.sub) return errRedirect('no_sub');

    let user = q1('SELECT * FROM users WHERE google_sub = ?', [info.sub]);
    const email = info.email ? String(info.email).toLowerCase() : null;
    if (!user && email) user = q1('SELECT * FROM users WHERE email = ? AND google_sub IS NULL', [email]);
    const t = now();
    // 구글 계정 사진 URL 이 비어/null 이면 기존 google_avatar_url 을 덮어쓰지 않는다
    const gpic = (typeof info.picture === 'string' && /^https?:\/\//.test(info.picture) && info.picture.length < 1000) ? info.picture : null;
    if (user) {
      run('UPDATE users SET google_sub = ?, email = COALESCE(?, email), google_avatar_url = COALESCE(?, google_avatar_url), last_login_at = ? WHERE id = ?', [info.sub, email, gpic, t, user.id]);
    } else {
      const id = nid('u');
      const nick = String(info.name || (email ? email.split('@')[0] : '구글이웃')).trim().slice(0, 12) || '구글이웃';
      run('INSERT INTO users(id, google_sub, email, nickname, avatar_url, google_avatar_url, interest_tags, area_key, onboarded_at, role, status, created_at, last_login_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [id, info.sub, email, nick, gpic, gpic, '[]', 'cheonan-seobuk', null, 'user', 'active', t, t]);
      user = q1('SELECT * FROM users WHERE id = ?', [id]);
      awardSignupRewardIfAny(id);   // 과금 ON 이고 signup_reward_points > 0 일 때만 1회 지급
    }
    user = syncRole(q1('SELECT * FROM users WHERE id = ?', [user.id]));
    if (user.status === 'suspended') return errRedirect('suspended');
    const sid = createSession(user.id);
    const next = (row.next && row.next[0] === '/' && row.next.indexOf('//') !== 0) ? row.next : '/';
    const isAndroidFlow = String(row.client || '').toLowerCase() === 'android';
    setCookie(req, res, 'dt_oauth_state=', 0);
    if (isAndroidFlow) {
      // 안드로이드 앱: 외부 브라우저에는 세션 쿠키를 남기지 않고 1회용 교환 코드를 딥링크로 앱에 넘긴다.
      const exCode = createAppExchangeCode(sid, next);
      return sendAndroidAuthLanding(res, { code: exCode });
    }
    deleteSession(userFromReq(req) ? userFromReq(req)._sid : null);
    setSessionCookie(req, res, sid);
    return redirect(res, next);
  } catch (e) {
    console.error('[oauth] callback error', e.message);
    return errRedirect('oauth_failed');
  }
}

/* ── 로컬 가입 (구글 로그인 미설정 시) ───────────────────────────── */
async function localSignup(req, res) {
  if (googleLoginReady()) return json(res, 403, { error: 'google_required' });
  const b = await readJson(req, 2 * 1024 * 1024);
  const rawNick = String(b.nickname || '').trim();
  if (rawNick && rawNick.length < 2) return json(res, 400, { error: 'invalid_nickname', message: '닉네임은 2~12자로 입력해 주세요' });
  const nickname = rawNick.slice(0, 12) || '동네주민';
  const chk = checkText(nickname, 'profile', userFromReq(req));
  if (chk) return json(res, chk.status, chk.body);
  const ageP = parseProfileAge(b.age);
  if (ageP.error) return json(res, ageP.error.status, ageP.error.body);
  const genderP = parseProfileGender(b.gender);
  if (genderP.error) return json(res, genderP.error.status, genderP.error.body);
  const bioP = parseProfileBio(b.bio, userFromReq(req));
  if (bioP.error) return json(res, bioP.error.status, bioP.error.body);
  let photo = null;
  if (typeof b.photo === 'string' && b.photo.indexOf('data:image/') === 0 && b.photo.length < 500000) photo = b.photo;
  else if (typeof b.avatar_url === 'string' && b.avatar_url.indexOf('data:image/') === 0 && b.avatar_url.length < 500000) photo = b.avatar_url;
  const tags = cleanTags(b.tags);
  const areaKey = validArea(b.areaKey) ? b.areaKey : 'cheonan-seobuk';
  const t = now();
  let sid = null;
  let user = userFromReq(req);
  if (user) {
    const sets = ['nickname = ?', 'avatar_url = COALESCE(?, avatar_url)', 'interest_tags = ?', 'area_key = ?', 'onboarded_at = COALESCE(onboarded_at, ?)', 'last_login_at = ?'];
    const vals = [nickname, photo, JSON.stringify(tags), areaKey, t, t];
    if (ageP.provided) { sets.push('age = ?'); vals.push(ageP.value); }
    if (genderP.provided) { sets.push('gender = ?'); vals.push(genderP.value); }
    if (bioP.provided) { sets.push('bio = ?'); vals.push(bioP.value); }
    run('UPDATE users SET ' + sets.join(', ') + ' WHERE id = ?', vals.concat([user.id]));
    sid = user._sid || null;
  } else {
    const id = nid('u');
    run('INSERT INTO users(id, google_sub, email, nickname, avatar_url, interest_tags, area_key, age, gender, bio, onboarded_at, role, status, created_at, last_login_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, null, null, nickname, photo, JSON.stringify(tags), areaKey,
        ageP.provided ? ageP.value : null, genderP.provided ? genderP.value : null, bioP.provided ? bioP.value : null,
        t, 'user', 'active', t, t]);
    user = q1('SELECT * FROM users WHERE id = ?', [id]);
    awardSignupRewardIfAny(id);   // 과금 ON 이고 signup_reward_points > 0 일 때만 1회 지급
    sid = createSession(id);
    setSessionCookie(req, res, sid);
  }
  user = q1('SELECT * FROM users WHERE id = ?', [user.id]);
  return json(res, 200, { ok: true, token: sid, user: publicUser(user) });
}

/* ── 토스 미니앱 사용자 식별(anonKey) — 설계·자리만 준비 ─────────────
   토스 미니앱에서는 타사 로그인·자체 아이디 없이 토스 사용자 식별키(anonKey)로만
   참여자를 구분한다. 미니앱 SDk: User.createAnonymousKeyAuthCode() → { code } (300초·1회용)
   서버(공수달력 gongsu-server/lib/auth.js 패턴 확정 후 연결 예정):
     POST https://apps-in-toss-api.toss.im/api-partner/v1/apps-in-toss/users/anon-key/exchange
          (mTLS 인증서, body { code }) → success.anonKey → users.toss_anon_key
   지금은 DB 컬럼·providers 플래그·라우트 자리만 두고, 교환 호출은 하지 않는다.
   상세: TOSS_MINIAPP_REVIEW.md */
const TOSS_ANON_ENV = ['TOSS_MTLS_CERT_PATH', 'TOSS_MTLS_KEY_PATH'];
const TOSS_ANON_GUIDE = '앱인토스 콘솔에서 발급받은 mTLS 인증서(.crt)·비밀키(.key) 파일 경로를 .env 에 TOSS_MTLS_CERT_PATH · TOSS_MTLS_KEY_PATH 로 넣고 서버를 재시작하면 토스 사용자 확인(anonKey) 로그인이 켜져요.';
function tossEnvGuide() { return { env: TOSS_ANON_ENV, guide: TOSS_ANON_GUIDE }; }
function tossApiBase() {
  return String(process.env.TOSS_API_BASE || 'https://apps-in-toss-api.toss.im').replace(/\/+$/, '');
}
function isLocalTossBase(base) {
  return /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(base);
}
function tossCertPaths() {
  return {
    cert: String(process.env.TOSS_MTLS_CERT_PATH || '').trim(),
    key: String(process.env.TOSS_MTLS_KEY_PATH || '').trim()
  };
}
function tossAnonConfigured() {
  const base = tossApiBase();
  if (isLocalTossBase(base)) return true; // 로컬 테스트 목 서버만 예외
  const c = tossCertPaths();
  return Boolean(c.cert && c.key && fs.existsSync(c.cert) && fs.existsSync(c.key));
}
function httpsRequestJson(urlStr, opts) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : http;
    const headers = Object.assign({}, opts.headers || {});
    // 본문을 chunked 대신 Content-Length 로 보내 토스 파트너 API(mTLS) 호환성을 보장한다.
    if (opts.body) headers['Content-Length'] = String(Buffer.byteLength(opts.body));
    const req = lib.request(u, {
      method: opts.method || 'GET',
      headers,
      cert: opts.cert,
      key: opts.key,
      timeout: opts.timeout || 15000
    }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body = null;
        try { body = JSON.parse(text); } catch (e) { body = null; }
        resolve({ status: res.statusCode, body, text });
      });
    });
    req.on('timeout', () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
    if (opts.body) req.write(opts.body);
    req.end();
  });
}
/* 공수달력 gongsu-server/lib/auth.js 의 검증된 패턴을 이식:
   미니앱 User.createAnonymousKeyAuthCode() → { code } (300초·1회용)
   서버 POST https://apps-in-toss-api.toss.im/api-partner/v1/apps-in-toss/users/anon-key/exchange
        (mTLS 인증서, body { code }) → resultType SUCCESS, success.anonKey
   오류: HTTP 200 + resultType FAIL — errorCode 4011(만료·무효) / 4095(요청 한도 초과) */
async function exchangeTossAnonKey(code) {
  if (!tossAnonConfigured()) {
    const g = tossEnvGuide();
    const e = new Error(g.guide); e.code = 'toss_login_not_configured'; e.status = 503;
    throw e;
  }
  const authCode = String(code || '').trim().slice(0, 2000);
  if (!authCode) {
    const e = new Error('토스 인증 코드가 필요해요'); e.code = 'anon_auth_code_required'; e.status = 400;
    throw e;
  }
  const base = tossApiBase();
  const url = base + '/api-partner/v1/apps-in-toss/users/anon-key/exchange';
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  const body = JSON.stringify({ code: authCode });
  let r;
  if (isLocalTossBase(base)) {
    r = await httpsRequestJson(url, { method: 'POST', headers, body });
  } else {
    const c = tossCertPaths();
    r = await httpsRequestJson(url, {
      method: 'POST', headers, body,
      cert: fs.readFileSync(c.cert),
      key: fs.readFileSync(c.key)
    });
  }
  if (r.status < 200 || r.status >= 300) {
    const e = new Error('토스 서버 응답 오류 (' + r.status + ')'); e.code = 'toss_api_error'; e.status = 502;
    throw e;
  }
  const j = r.body || {};
  if (j.resultType !== 'SUCCESS') {
    const errCode = String((j.error && j.error.errorCode) || '');
    if (errCode === '4011') {
      const e = new Error('토스 인증 코드가 만료되었거나 이미 사용했어요. 다시 시도해 주세요.'); e.code = 'toss_anon_code_invalid'; e.status = 401; throw e;
    }
    if (errCode === '4095') {
      const e = new Error('토스 요청 한도를 초과했어요. 잠시 후 다시 시도해 주세요.'); e.code = 'toss_anon_rate_limited'; e.status = 429; throw e;
    }
    const e = new Error('토스 사용자 확인에 실패했어요. 다시 시도해 주세요.'); e.code = 'toss_anon_login_failed'; e.status = 401; throw e;
  }
  const anonKey = j.success && j.success.anonKey;
  if (anonKey == null || String(anonKey) === '') {
    const e = new Error('토스 사용자 식별키를 받지 못했어요'); e.code = 'toss_anon_key_missing'; e.status = 502; throw e;
  }
  return String(anonKey);
}
function upsertTossAnonUser(anonKey, b) {
  const key = String(anonKey || '').trim();
  if (!key) throw Object.assign(new Error('anon_key_missing'), { status: 502 });
  const t = now();
  let u = q1('SELECT * FROM users WHERE toss_anon_key = ?', [key]);
  if (u) {
    run('UPDATE users SET last_login_at = ? WHERE id = ?', [t, u.id]);
  } else {
    const id = nid('u');
    const nick = String((b && b.nickname) || '').trim().slice(0, 12) || '토스이웃';
    const photo = (b && typeof b.photo === 'string' && b.photo.indexOf('data:image/') === 0 && b.photo.length < 500000) ? b.photo : null;
    const tags = cleanTags(b && b.tags);
    const areaKey = validArea(b && b.areaKey) ? b.areaKey : 'cheonan-seobuk';
    const ageP = parseProfileAge(b && b.age);
    const genderP = parseProfileGender(b && b.gender);
    const bioP = parseProfileBio(b && b.bio, null);
    const onboarded = String((b && b.nickname) || '').trim() ? t : null;
    run('INSERT INTO users(id, toss_anon_key, google_sub, email, nickname, avatar_url, interest_tags, area_key, age, gender, bio, onboarded_at, role, status, created_at, last_login_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, key, null, null, nick, photo, JSON.stringify(tags), areaKey,
        (ageP.provided && !ageP.error) ? ageP.value : null, (genderP.provided && !genderP.error) ? genderP.value : null, (bioP.provided && !bioP.error) ? bioP.value : null,
        onboarded, 'user', 'active', t, t]);
    u = q1('SELECT * FROM users WHERE id = ?', [id]);
    awardSignupRewardIfAny(id);   // 과금 ON 이고 signup_reward_points > 0 일 때만 1회 지급
  }
  if (u && !u.onboarded_at && b && String(b.nickname || '').trim()) {
    const ageP = parseProfileAge(b.age), genderP = parseProfileGender(b.gender), bioP = parseProfileBio(b.bio, null);
    run('UPDATE users SET nickname = ?, avatar_url = COALESCE(?, avatar_url), interest_tags = ?, area_key = ?, age = ?, gender = ?, bio = ?, onboarded_at = ?, last_login_at = ? WHERE id = ?',
      [String(b.nickname).trim().slice(0, 12), (typeof b.photo === 'string' && b.photo.indexOf('data:image/') === 0) ? b.photo : null, JSON.stringify(cleanTags(b.tags)), validArea(b.areaKey) ? b.areaKey : u.area_key,
        (ageP.provided && !ageP.error) ? ageP.value : null, (genderP.provided && !genderP.error) ? genderP.value : null, (bioP.provided && !bioP.error) ? bioP.value : null,
        t, t, u.id]);
  }
  return q1('SELECT * FROM users WHERE id = ?', [u.id]);
}
async function tossAnonLoginRoute(req, res) {
  const b = await readJson(req, 64 * 1024);
  const code = String(b.code !== undefined ? b.code : (b.authCode || b.authorizationCode || '')).trim();
  if (!code) return json(res, 400, { error: 'anon_auth_code_required', message: '토스 인증 코드가 필요해요' });
  try {
    const anonKey = await exchangeTossAnonKey(code);
    const fresh = upsertTossAnonUser(anonKey, b);
    const sid = createSession(fresh.id);
    setSessionCookie(req, res, sid);
    return json(res, 200, { ok: true, token: sid, user: publicUser(fresh), needsProfile: !fresh.onboarded_at });
  } catch (e) {
    if (e && e.status === 503) return json(res, 503, { error: 'toss_login_not_configured', message: TOSS_ANON_GUIDE, guide: TOSS_ANON_GUIDE, env: TOSS_ANON_ENV });
    if (e && (e.code === 'toss_anon_code_invalid' || e.code === 'toss_anon_rate_limited' || e.code === 'toss_anon_login_failed' || e.code === 'toss_anon_key_missing' || e.code === 'toss_api_error')) {
      return json(res, e.status || 401, { error: e.code, message: e.message });
    }
    console.error('[toss] anon exchange error', e && e.message);
    return json(res, 401, { error: 'toss_anon_login_failed', message: '토스 사용자 확인에 실패했어요 · 다시 시도해 주세요' });
  }
}

/* ── 신고 · 맥락 스냅샷 ──────────────────────────────────────────── */
function buildReportSnapshot(roomId, messageId, reporter) {
  if (!roomId) return [];
  let rows = q('SELECT * FROM messages WHERE room_id = ? AND deleted_at IS NULL ORDER BY ts ASC, id ASC', [roomId]);
  const blocked = new Set(q('SELECT blocked_user_id FROM blocks WHERE user_id = ?', [reporter.id]).map((r) => r.blocked_user_id));
  rows = rows.filter((m) => !blocked.has(m.user_id));
  let idx = rows.findIndex((m) => m.id === messageId);
  if (idx === -1) idx = rows.length - 1;
  if (idx < 0) return [];
  const len = rows.length;
  const start = Math.max(0, Math.min(idx - 2, len - 5));
  const end = Math.min(len, start + 5);
  return rows.slice(start, end).map((m) => ({
    id: m.id, uid: m.user_id === reporter.id ? 'me' : m.user_id, nick: m.nick,
    text: String(messagePreviewText(m) || '').slice(0, 200),
    ts: m.ts, mine: m.user_id === reporter.id, target: m.id === messageId
  }));
}
/* 토크 댓글 신고 — 신고한 댓글 앞뒤 최대 5건 스냅샷 */
function buildTalkCommentSnapshot(talkId, commentId, reporter) {
  const blocked = new Set(q('SELECT blocked_user_id FROM blocks WHERE user_id = ?', [reporter.id]).map((r) => r.blocked_user_id));
  let rows = q('SELECT * FROM talk_comments WHERE talk_id = ? AND deleted_at IS NULL AND hidden_at IS NULL ORDER BY ts ASC, id ASC', [talkId])
    .filter((c) => !c.user_id || !blocked.has(c.user_id));
  let idx = rows.findIndex((c) => c.id === commentId);
  if (idx === -1) idx = rows.length - 1;
  if (idx < 0) return [];
  const len = rows.length;
  const start = Math.max(0, Math.min(idx - 2, len - 5));
  const end = Math.min(len, start + 5);
  return rows.slice(start, end).map((c) => ({
    id: c.id, uid: c.user_id === reporter.id ? 'me' : (c.user_id || null), nick: c.nick || '이웃',
    text: String(c.body || '').slice(0, 200), ts: c.ts, mine: c.user_id === reporter.id, target: c.id === commentId
  }));
}

/* ── 관리자 조치 ─────────────────────────────────────────────────── */
function closeRoomAdmin(admin, roomId) {
  const rm = q1('SELECT * FROM rooms WHERE id = ?', [roomId]);
  if (!rm || rm.deleted_at) return null;
  if (!rm.closed_at) run('UPDATE rooms SET closed_at = ?, closed_by = ? WHERE id = ?', [now(), admin.id, roomId]);
  addAudit(admin.id, 'room_closed', 'room', roomId, { title: rm.title });
  broadcastAll({ type: 'room_closed', roomId, title: rm.title });
  return rm;
}
function reopenRoomAdmin(admin, roomId) {
  const rm = q1('SELECT * FROM rooms WHERE id = ?', [roomId]);
  if (!rm) return null;
  run('UPDATE rooms SET closed_at = NULL, closed_by = NULL WHERE id = ?', [roomId]);
  addAudit(admin.id, 'room_reopened', 'room', roomId, { title: rm.title });
  const fresh = q1('SELECT * FROM rooms WHERE id = ?', [roomId]);
  broadcastAll({ type: 'room_reopened', roomId });
  return fresh;
}
function setUserSuspended(admin, userId, suspend) {
  const u = q1('SELECT * FROM users WHERE id = ?', [userId]);
  if (!u) return null;
  if (suspend) {
    run("UPDATE users SET status = 'suspended', suspended_at = ? WHERE id = ?", [now(), userId]);
    addAudit(admin.id, 'user_suspended', 'user', userId, { nick: u.nickname });
    broadcastAll({ type: 'user_suspended', userId, nick: u.nickname });
  } else {
    run("UPDATE users SET status = 'active', suspended_at = NULL WHERE id = ?", [userId]);
    addAudit(admin.id, 'user_unsuspended', 'user', userId, { nick: u.nickname });
    broadcastAll({ type: 'user_unsuspended', userId });
  }
  return q1('SELECT * FROM users WHERE id = ?', [userId]);
}

/* ── 회원 삭제 (관리자) — 되돌릴 수 없이 계정과 개인 데이터를 정리한다 ─────────
   · 계정·인증: users · sessions · push_subscriptions · room_members · muted_rooms
     · blocks(양방향) · room_kicks(내가 대상) · room_invites(보낸/받은)
   · 작성 콘텐츠: 이 회원의 채팅 메시지 · 토크(딸린 댓글·talk_rooms 포함) · 토크 댓글 삭제
   · 이 회원이 만든 방: 다른 참여자의 대화는 보존 — owner_id/host_uid 를 비우고 host_nick 을 '탈퇴한 회원' 으로 익명화
   · 신고: 이 회원이 대상인 신고는 대상 익명화 + 대기 중이면 '회원 삭제' 로 종결,
          이 회원이 접수한 신고는 reporter_id 를 삭제 표식으로 익명화(모더레이션 기록은 보존)
   · 포인트: point_ledger · point_payments 는 회계 기록이라 행은 보존하고 user_id 만 삭제 표식으로 익명화
   · 감사 로그: 삭제한 회원 id · 닉네임 · 이메일 스냅샷과 함께 user_deleted 기록
   · 실시간 연결: 이 회원의 WebSocket 을 즉시 종료 */
const DELETED_MEMBER_LABEL = '탈퇴한 회원';
function deletedUserTombstone(userId) {
  return 'deleted:' + crypto.createHash('sha1').update(String(userId || '')).digest('hex').slice(0, 12);
}
function disconnectUserSockets(userId) {
  let closed = 0;
  wss.clients.forEach((ws) => {
    if (!ws || !ws._user || ws._user.id !== userId) return;
    closed++;
    try { wsSendJson(ws, { type: 'account_deleted' }); } catch (e) {}
    // 4401 은 앱·웹 클라이언트가 재연결을 시도하지 않는 코드다 (세션도 삭제되어 재연결이 불가능하다)
    try { ws.close(4401, 'account_deleted'); } catch (e) {}
    setTimeout(() => { try { if (ws.readyState !== 3) ws.terminate(); } catch (err) {} }, 1500).unref();
  });
  if (closed) broadcastOnline();
  return closed;
}
/* 신고 맥락 스냅샷(context_msgs)에 남은 이 회원의 닉네임·아이디 흔적을 익명화한다.
   reporter_id 를 삭제 표식으로 바꾸기 전에 실행해야 '내가 접수한 신고'의 mine 항목도 잡힌다. */
function scrubReportSnapshotsForDeletedUser(userId, tomb) {
  q('SELECT id, reporter_id, context_msgs FROM reports').forEach((r) => {
    if (!r.context_msgs) return;
    let ctx;
    try { ctx = JSON.parse(r.context_msgs); } catch (e) { return; }
    if (!Array.isArray(ctx) || !ctx.length) return;
    let changed = false;
    ctx.forEach((c) => {
      if (!c || typeof c !== 'object') return;
      const authoredByDeleted = c.uid === userId || (r.reporter_id === userId && (c.mine === true || c.uid === 'me'));
      if (authoredByDeleted) {
        c.uid = null; c.nick = DELETED_MEMBER_LABEL; c.mine = false;
        changed = true;
      }
    });
    if (changed) run('UPDATE reports SET context_msgs = ? WHERE id = ?', [JSON.stringify(ctx), r.id]);
  });
}
function deleteUserAdmin(admin, target) {
  const uid = target.id;
  const tomb = deletedUserTombstone(uid);
  const t = now();
  const cnt = (sql, params) => Number((q1(sql, params) || {}).n) || 0;
  const counts = {};
  let talkRows = [];
  let affectedRoomIds = [];
  db.run('BEGIN TRANSACTION');
  try {
    // 1) 신고 스냅샷 익명화 (reporter_id 변경 전)
    scrubReportSnapshotsForDeletedUser(uid, tomb);

    // 2) 이 회원이 접수한 신고 → reporter_id 익명화 (기록 보존)
    counts.reportsFiled = cnt('SELECT COUNT(*) AS n FROM reports WHERE reporter_id = ?', [uid]);
    if (counts.reportsFiled) run('UPDATE reports SET reporter_id = ? WHERE reporter_id = ?', [tomb, uid]);

    // 3) 이 회원을 대상으로 한 신고 → 대상 익명화, 대기 중이면 종결
    const pendingAgainst = q("SELECT id FROM reports WHERE target_uid = ? AND status != 'resolved'", [uid]).map((r) => r.id);
    counts.reportsAgainst = cnt('SELECT COUNT(*) AS n FROM reports WHERE target_uid = ?', [uid]);
    counts.reportsResolved = pendingAgainst.length;
    if (counts.reportsAgainst) run('UPDATE reports SET target_uid = NULL, target_nick = ? WHERE target_uid = ?', [DELETED_MEMBER_LABEL, uid]);
    pendingAgainst.forEach((rid) => run("UPDATE reports SET status = 'resolved', result = ?, resolved_at = ?, resolved_by = ? WHERE id = ?", ['회원 삭제', t, admin.id, rid]));

    // 4) 이 회원이 만든 방 — 참여자 대화는 보존하고 방장 정보만 익명화
    q('SELECT id FROM rooms WHERE owner_id = ? OR host_uid = ?', [uid, uid]).forEach((r) => affectedRoomIds.push(r.id));
    q('SELECT DISTINCT room_id FROM room_members WHERE user_id = ?', [uid]).forEach((r) => { if (affectedRoomIds.indexOf(r.room_id) === -1) affectedRoomIds.push(r.room_id); });
    counts.roomsAnonymized = cnt('SELECT COUNT(*) AS n FROM rooms WHERE owner_id = ? OR host_uid = ?', [uid, uid]);
    run('UPDATE rooms SET owner_id = NULL, host_uid = NULL, host_nick = ?, host_photo = NULL WHERE owner_id = ? OR host_uid = ?', [DELETED_MEMBER_LABEL, uid, uid]);

    // 5) 작성 콘텐츠 삭제 — 메시지 · 토크(딸린 댓글·talk_rooms 포함) · 토크 댓글
    counts.messages = cnt('SELECT COUNT(*) AS n FROM messages WHERE user_id = ?', [uid]);
    run('DELETE FROM messages WHERE user_id = ?', [uid]);
    talkRows = q('SELECT id, area_key FROM talks WHERE user_id = ?', [uid]);
    const talkIds = talkRows.map((r) => r.id);
    counts.talks = talkIds.length;
    if (talkIds.length) {
      const ph = talkIds.map(() => '?').join(',');
      counts.talkComments = cnt('SELECT COUNT(*) AS n FROM talk_comments WHERE user_id = ? OR talk_id IN (' + ph + ')', [uid].concat(talkIds));
      run('DELETE FROM talk_comments WHERE talk_id IN (' + ph + ')', talkIds);
      run('DELETE FROM talk_rooms WHERE talk_id IN (' + ph + ')', talkIds);
      run('DELETE FROM talks WHERE id IN (' + ph + ')', talkIds);
      run('DELETE FROM talk_comments WHERE user_id = ?', [uid]);
    } else {
      counts.talkComments = cnt('SELECT COUNT(*) AS n FROM talk_comments WHERE user_id = ?', [uid]);
      run('DELETE FROM talk_comments WHERE user_id = ?', [uid]);
    }

    // 6) 계정 · 인증 · 관계 데이터
    counts.sessions = cnt('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', [uid]);
    run('DELETE FROM sessions WHERE user_id = ?', [uid]);
    counts.pushSubscriptions = cnt('SELECT COUNT(*) AS n FROM push_subscriptions WHERE user_id = ?', [uid]);
    run('DELETE FROM push_subscriptions WHERE user_id = ?', [uid]);
    counts.roomMembers = cnt('SELECT COUNT(*) AS n FROM room_members WHERE user_id = ?', [uid]);
    run('DELETE FROM room_members WHERE user_id = ?', [uid]);
    counts.mutedRooms = cnt('SELECT COUNT(*) AS n FROM muted_rooms WHERE user_id = ?', [uid]);
    run('DELETE FROM muted_rooms WHERE user_id = ?', [uid]);
    counts.blocks = cnt('SELECT COUNT(*) AS n FROM blocks WHERE user_id = ? OR blocked_user_id = ?', [uid, uid]);
    run('DELETE FROM blocks WHERE user_id = ? OR blocked_user_id = ?', [uid, uid]);
    counts.roomKicks = cnt('SELECT COUNT(*) AS n FROM room_kicks WHERE user_id = ?', [uid]);
    run('DELETE FROM room_kicks WHERE user_id = ?', [uid]);
    counts.roomInvites = cnt('SELECT COUNT(*) AS n FROM room_invites WHERE from_user_id = ? OR to_user_id = ?', [uid, uid]);
    run('DELETE FROM room_invites WHERE from_user_id = ? OR to_user_id = ?', [uid, uid]);

    // 7) 포인트 원장 · 결제 기록 — 회계 보존을 위해 행은 남기고 user_id 만 익명화
    counts.pointLedger = cnt('SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ?', [uid]);
    run('UPDATE point_ledger SET user_id = ? WHERE user_id = ?', [tomb, uid]);
    counts.pointPayments = cnt('SELECT COUNT(*) AS n FROM point_payments WHERE user_id = ?', [uid]);
    run('UPDATE point_payments SET user_id = ? WHERE user_id = ?', [tomb, uid]);

    // 8) 회원 행 삭제
    run('DELETE FROM users WHERE id = ?', [uid]);
    counts.users = 1;

    // 9) 감사 로그 — 삭제한 회원 id · 닉네임/이메일 스냅샷 + 정리 건수
    addAudit(admin.id, 'user_deleted', 'user', uid, {
      nick: target.nickname || '', email: target.email || null, role: target.role || 'user', counts
    });
    db.run('COMMIT');
  } catch (e) {
    try { db.run('ROLLBACK'); } catch (err) {}
    console.error('[admin] 회원 삭제 실패', e && e.message);
    return { error: 'delete_failed', message: '회원을 삭제하지 못했어요' };
  }
  markDirty();
  persistNow();

  // 실시간 화면 반영 — 접속 중인 다른 회원 화면에서도 이 회원의 메시지·토크가 바로 숨겨진다
  broadcastAll({ type: 'user_suspended', userId: uid, nick: target.nickname || '' });
  talkRows.forEach((tk) => broadcastAll({ type: 'talk_deleted', talkId: tk.id, areaKey: tk.area_key }));
  affectedRoomIds.forEach((rid) => {
    const row = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [rid]);
    if (row) broadcastRoomUpdate(row);
  });
  const socketsClosed = disconnectUserSockets(uid);
  return { ok: true, deleted: { id: uid, nick: target.nickname, email: target.email || null }, counts, socketsClosed };
}
/* 토크·토크 댓글 숨김 — 신고 처리에서 사용 */
function hideTalkAdmin(admin, talkId) {
  const t = q1('SELECT * FROM talks WHERE id = ?', [talkId]);
  if (!t || t.deleted_at) return null;
  if (!t.hidden_at) run('UPDATE talks SET hidden_at = ? WHERE id = ?', [now(), talkId]);
  addAudit(admin.id, 'talk_hidden', 'talk', talkId, { nick: t.nick, title: t.title || String(t.body || '').slice(0, 20) });
  broadcastAll({ type: 'talk_hidden', talkId, areaKey: t.area_key });
  return t;
}
function hideTalkCommentAdmin(admin, commentId) {
  const c = q1('SELECT * FROM talk_comments WHERE id = ?', [commentId]);
  if (!c || c.deleted_at) return null;
  if (!c.hidden_at) run('UPDATE talk_comments SET hidden_at = ? WHERE id = ?', [now(), commentId]);
  addAudit(admin.id, 'talk_comment_hidden', 'talk_comment', commentId, { nick: c.nick, talkId: c.talk_id });
  broadcastAll({ type: 'talk_comment_hidden', talkId: c.talk_id, commentId });
  return c;
}

/* ── bootstrap · admin state ────────────────────────────────────── */
function filterAndSortByDistance(items, opts, tsKey) {
  let out = items;
  const max = opts && opts.radius && isFinite(Number(opts.radius)) && Number(opts.radius) > 0 ? Number(opts.radius) : null;
  if (max) out = out.filter((x) => x.distanceM <= max);
  if (opts && opts.sort === 'active') {
    out.sort((a, b) => ((tsKey === 'lastTs' ? (b.lastTs || 0) - (a.lastTs || 0) : (b.lastActivity || 0) - (a.lastActivity || 0))));
  } else {
    out.sort((a, b) => (a.distanceM - b.distanceM) || (tsKey === 'lastTs' ? ((a.created || 0) - (b.created || 0)) : ((b.ts || 0) - (a.ts || 0))));
  }
  return out;
}
function parseGenderFilter(url) {
  const g = String(url.searchParams.get('gender') || '').trim().toUpperCase();
  return (g === 'M' || g === 'F') ? g : '';
}
function filterRoomsByGender(rooms, gender) {
  if (gender !== 'M' && gender !== 'F') return rooms;
  return rooms.filter((r) => r && r.host && r.host.gender === gender);
}
function bootstrapPayload(user, areaKey, opts) {
  opts = opts || {};
  const authed = !!user;
  const area = validArea(areaKey) ? areaKey : (user && validArea(user.area_key) ? user.area_key : 'cheonan-seobuk');
  const loc = opts.loc || viewerLocFor(null, user, area);
  const rooms = filterAndSortByDistance(
    filterRoomsByGender(livingRoomRows(area, loc).map((r) => serializeRoom(r, user, loc)), opts.gender), opts, 'lastTs');
  const talkHide = hiddenAuthorSet(user);
  const talks = filterAndSortByDistance(
    livingTalkRows(area, loc)
      .filter((t) => !talkHide.has(t.user_id))
      .map((t) => serializeTalk(t, user, loc)), opts, 'lastActivity');
  const joined = {};
  let joinedRooms = [], blocked = [], mutedRooms = {}, reports = [], kicked = {}, moderationLog = [];
  if (authed) {
    q('SELECT room_id, joined_at FROM room_members WHERE user_id = ?', [user.id]).forEach((r) => { joined[r.room_id] = r.joined_at; });
    joinedRooms = q('SELECT r.* FROM rooms r JOIN room_members m ON m.room_id = r.id WHERE m.user_id = ? AND r.deleted_at IS NULL ORDER BY m.joined_at DESC', [user.id])
      .map((r) => serializeRoom(r, user));
    blocked = q('SELECT * FROM blocks WHERE user_id = ? ORDER BY created_at DESC', [user.id]).map((b) => ({ uid: b.blocked_user_id, nick: b.blocked_nick || '이웃', at: b.created_at }));
    q('SELECT * FROM muted_rooms WHERE user_id = ?', [user.id]).forEach((m) => {
      const rm = q1('SELECT title FROM rooms WHERE id = ?', [m.room_id]);
      mutedRooms[m.room_id] = { at: m.created_at, title: rm ? rm.title : '' };
    });
    reports = q('SELECT * FROM reports WHERE reporter_id = ? ORDER BY created_at DESC', [user.id]).map((r) => serializeReport(r, user));
    q('SELECT room_id, user_id FROM room_kicks WHERE user_id = ?', [user.id]).forEach((k) => { (kicked[k.room_id] = kicked[k.room_id] || []).push(k.user_id); });
    // 감사 로그에는 다른 사용자의 신고·차단·관리 이력이 담겨 있어 일반 회원 bootstrap 에는 내보내지 않는다
    moderationLog = [];
  }
  const talkRooms = {};
  q('SELECT * FROM talk_rooms').forEach((r) => { talkRooms[r.talk_id] = r.room_id; });
  const moderation = {
    hiddenMsgs: q('SELECT id FROM messages WHERE hidden_at IS NOT NULL').map((r) => r.id)
      .concat(q('SELECT id FROM talk_comments WHERE hidden_at IS NOT NULL').map((r) => r.id))
      .concat(q('SELECT id FROM talks WHERE hidden_at IS NOT NULL').map((r) => r.id)),
    suspended: {}, closedRooms: {},
    log: moderationLog
  };
  q("SELECT id, nickname, suspended_at FROM users WHERE status = 'suspended'").forEach((u) => { moderation.suspended[u.id] = { nick: u.nickname, at: u.suspended_at || 0 }; });
  q('SELECT id, title, closed_at FROM rooms WHERE closed_at IS NOT NULL').forEach((r) => { moderation.closedRooms[r.id] = { at: r.closed_at, title: r.title }; });
  const om = onlineMap();
  const areas = allAreas().map((a) => ({ key: a.key, city: a.city, district: a.district, dong: a.dong, online: om[a.key] || 0 }));
  return {
    user: publicUser(user), guest: !authed, area, areas, rooms, joinedRooms, talks, joined, blocked, mutedRooms, reports, kicked, moderation, talkRooms,
    settings: { notice: getSetting('notice', ''), bannedWords: bannedWordsList(), siteNotice: publicSiteNotice() },
    authConfig: { enabled: googleLoginReady(), clientId: googleLoginReady() ? 'server' : '' }
  };
}

function adminRoomView(r, adminUser) {
  const hm = publicProfileMeta(r.host_uid || r.owner_id);
  return {
    id: r.id, areaKey: r.area_key, cat: r.cat, title: r.title, dong: r.dong || '', d: r.d || 0,
    members: (Number(r.members_base) || 0) + countRoomMembers(r.id), maxMembers: r.max_members || null,
    hostUid: r.host_uid || 'me', hostNick: r.host_nick || '동네지기', hostPhoto: r.host_photo || hm.photo || null,
    hostAge: hm.age, hostGender: hm.gender, hostBio: hm.bio,
    mine: r.owner_id === adminUser.id, demo: !!r.demo, created: r.created_at,
    closed: !!r.closed_at, closedAt: r.closed_at || 0
  };
}
function adminState(adminUser) {
  const rooms = q('SELECT * FROM rooms WHERE deleted_at IS NULL ORDER BY created_at DESC').map((r) => adminRoomView(r, adminUser));
  const users = q('SELECT * FROM users ORDER BY created_at DESC');
  const members = users.map((u) => {
    const me = u.id === adminUser.id;
    const hostCount = Number((q1('SELECT COUNT(*) AS n FROM rooms WHERE owner_id = ? AND deleted_at IS NULL', [u.id]) || {}).n) || 0;
    const msgCount = Number((q1('SELECT COUNT(*) AS n FROM messages WHERE user_id = ? AND deleted_at IS NULL', [u.id]) || {}).n) || 0;
    const reportCount = Number((q1('SELECT COUNT(*) AS n FROM reports WHERE target_uid = ?', [u.id]) || {}).n) || 0;
    return {
      uid: me ? 'me' : u.id, userId: u.id, nick: u.nickname, photo: u.avatar_url || null,
      age: (u.age === null || u.age === undefined || u.age === '') ? null : Number(u.age),
      gender: (u.gender === 'M' || u.gender === 'F') ? u.gender : null,
      bio: u.bio ? String(u.bio) : null,
      me, sample: false, hostCount, msgCount, reportCount,
      email: u.email || null, role: u.role, status: u.status, google: !!u.google_sub,
      points: Math.max(0, Number(u.points) || 0),
      created: u.created_at, suspendedAt: u.suspended_at || null
    };
  });
  const items = [];
  q('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 50').forEach((a) => items.push({ at: a.created_at, kind: auditKind(a.action), text: auditText(a) }));
  q('SELECT * FROM reports ORDER BY created_at DESC LIMIT 40').forEach((r) => items.push({ at: r.created_at, kind: 'report', text: '신고 접수 · ' + r.reason + ' · ' + (r.target_nick || '이웃') + (r.room_title ? ' (' + r.room_title + ')' : '') }));
  q('SELECT * FROM rooms WHERE demo = 0 AND owner_id LIKE ? AND deleted_at IS NULL ORDER BY created_at DESC LIMIT 20', ['u%']).forEach((r) => items.push({ at: r.created_at, kind: 'room', text: '방 생성 · ' + r.title + (r.dong ? ' · ' + r.dong : '') }));
  items.sort((a, b) => b.at - a.at);
  const auth = getAuthConfig();
  const moderation = {
    hiddenMsgs: q('SELECT id FROM messages WHERE hidden_at IS NOT NULL').map((r) => r.id)
      .concat(q('SELECT id FROM talk_comments WHERE hidden_at IS NOT NULL').map((r) => r.id))
      .concat(q('SELECT id FROM talks WHERE hidden_at IS NOT NULL').map((r) => r.id)),
    suspended: {}, closedRooms: {},
    log: q('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 60').map((a) => ({ id: String(a.id), at: a.created_at, kind: auditKind(a.action), text: auditText(a) }))
  };
  users.forEach((u) => { if (u.status === 'suspended') moderation.suspended[u.id] = { nick: u.nickname, at: u.suspended_at || 0 }; });
  q('SELECT id, title, closed_at FROM rooms WHERE closed_at IS NOT NULL').forEach((r) => { moderation.closedRooms[r.id] = { at: r.closed_at, title: r.title }; });
  return {
    profile: { nick: adminUser.nickname, photo: adminUser.avatar_url || null, onboarded: true },
    areaKey: adminUser.area_key || 'cheonan-seobuk',
    rooms,
    joined: {}, msgs: {}, talks: [], talkComments: {}, talkRooms: {}, blocked: [], kicked: {}, demoBase: {},
    reports: q('SELECT * FROM reports ORDER BY created_at DESC').map((r) => serializeReport(r, adminUser)),
    notice: getSetting('notice', ''),
    siteNotice: siteNoticeAdminView(),
    bannedWords: bannedWordsList(),
    moderation,
    authConfig: {
      enabled: auth.enabled, clientId: auth.google_client_id, clientSecret: '',
      clientSecretSet: !!auth.google_client_secret_enc, redirectUri: auth.redirect_uri, adminEmails: auth.admin_emails
    },
    serverMembers: members,
    serverActivity: items.slice(0, 20)
  };
}
function adminAuthConfigView(c) {
  return {
    enabled: c.enabled,
    clientId: c.google_client_id, google_client_id: c.google_client_id,
    clientSecret: '', google_client_secret: '',
    clientSecretSet: !!c.google_client_secret_enc, google_client_secret_set: !!c.google_client_secret_enc,
    redirectUri: c.redirect_uri, google_redirect_uri: c.redirect_uri,
    adminEmails: c.admin_emails, google_admin_emails: c.admin_emails,
    updatedAt: c.updated_at || null
  };
}
function adminDashboard() {
  const rooms = q('SELECT * FROM rooms WHERE deleted_at IS NULL');
  const openRooms = rooms.filter((r) => !r.closed_at);
  const reports = q('SELECT * FROM reports');
  const pending = reports.filter((r) => r.status !== 'resolved');
  const users = q('SELECT * FROM users');
  const hidden = Number((q1('SELECT COUNT(*) AS n FROM messages WHERE hidden_at IS NOT NULL') || {}).n) || 0;
  const activity = q('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 10').map((a) => ({ at: a.created_at, kind: auditKind(a.action), text: auditText(a) }));
  return {
    openRooms: openRooms.length,
    demoRooms: openRooms.filter((r) => r.demo).length,
    userRooms: openRooms.filter((r) => !r.demo).length,
    totalRooms: rooms.length,
    closedRooms: rooms.filter((r) => r.closed_at).length,
    pendingReports: pending.length,
    totalReports: reports.length,
    resolvedReports: reports.length - pending.length,
    users: users.length,
    suspendedUsers: users.filter((u) => u.status === 'suspended').length,
    hiddenMessages: hidden,
    notice: getSetting('notice', ''),
    siteNotice: siteNoticeAdminView(),
    bannedWords: bannedWordsList().length,
    googleReady: googleLoginReady(),
    paymentEnabled: !!getPointSettings().payment_enabled,
    pointsTotal: Number((q1('SELECT COALESCE(SUM(points),0) AS n FROM users') || {}).n) || 0,
    recentActivity: activity
  };
}

/* ── API 핸들러 ──────────────────────────────────────────────────── */
/* CORS · Origin 검사 — 웹은 같은 출처(쿠키 SameSite=Lax), 토스 미니앱 WebView 는
   다른 출처에서 Authorization: Bearer 세션 토큰으로 호출한다. 토스 도메인·커스텀 스킴(null)만 허용. */
function isAllowedApiOrigin(origin, host) {
  if (!origin) return true;
  if (origin === 'null') return true;   // apps-in-toss:// 같은 커스텀 스킴 WebView
  try {
    const o = new URL(origin);
    if (host && o.host === host) return true;
    const h = String(o.hostname || '').toLowerCase();
    if (h === 'toss.im' || h.endsWith('.toss.im')) return true;
    const extra = String(process.env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    return extra.indexOf(origin) !== -1;
  } catch (e) { return false; }
}
function applyApiCors(req, res) {
  const origin = req.headers.origin || '';
  const hdrs = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '600',
    'Vary': 'Origin'
  };
  if (origin && isAllowedApiOrigin(origin, req.headers.host || '')) {
    hdrs['Access-Control-Allow-Origin'] = origin;
    hdrs['Access-Control-Allow-Credentials'] = 'true';
  }
  Object.keys(hdrs).forEach((k) => { try { res.setHeader(k, hdrs[k]); } catch (e) {} });
  return hdrs;
}
/* ── 채팅방 첨부 업로드 · 서빙 ───────────────────────────────────────
   POST /api/rooms/:id/upload   (로그인 + 그 방 참여자)
     body: { fileName, data(base64 또는 data URL), body? } — 외부 패키지 없이 1개 JSON
     · 사진(jpg·jpeg·png·webp·gif) 최대 10MB · 문서(pdf·txt·csv·zip·hwp·hwpx·doc·docx·xls·xlsx·ppt·pptx) 최대 15MB
     · 저장: data/uploads/<roomId>/<uuid>.<ext> · 메시지: msg_type 'image' | 'file'
   GET/HEAD /api/uploads/:roomId/:fileName  (로그인 + 그 방 참여자)
     · 사진은 inline(캐시 private, max-age=86400) · 문서는 attachment 다운로드
     · 파일명은 서버가 만든 uuid.ext 만 허용하고 경로 탈출(..·/)을 차단한다 */
function parseUploadPath(p) {
  const m = /^\/api\/uploads\/([^/]+)\/([^/]+)$/.exec(p);
  if (!m) return null;
  let roomId, fileName;
  try { roomId = decodeURIComponent(m[1]); fileName = decodeURIComponent(m[2]); } catch (e) { return null; }
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(roomId)) return null;
  if (!/^[a-f0-9-]{8,64}\.[a-z0-9]{1,8}$/.test(fileName)) return null;
  return { roomId, fileName };
}
function serveRoomUpload(req, res, p) {
  const parsed = parseUploadPath(p);
  if (!parsed) return json(res, 400, { error: 'invalid_path' });
  const roomId = parsed.roomId, fileName = parsed.fileName;
  const u = userFromReq(req);
  if (!u) return json(res, 401, { error: 'login_required' });
  if (u.status === 'suspended') return json(res, 403, { error: 'suspended' });
  const room = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [roomId]);
  if (!room) return json(res, 404, { error: 'not_found' });
  if (!(room.owner_id === u.id || isRoomMember(roomId, u.id))) return json(res, 403, { error: 'not_joined' });
  const ext = path.extname(fileName).toLowerCase();
  const isImage = ATT_IMAGE_EXTS.indexOf(ext) !== -1;
  const isDoc = ATT_DOC_EXTS.indexOf(ext) !== -1;
  if (!isImage && !isDoc) return json(res, 404, { error: 'not_found' });
  const base = path.resolve(UPLOADS_DIR);
  const dir = path.resolve(base, roomId);
  const filePath = path.resolve(dir, fileName);
  if (dir.indexOf(base + path.sep) !== 0 || filePath.indexOf(dir + path.sep) !== 0) return json(res, 400, { error: 'invalid_path' });
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) return json(res, 404, { error: 'not_found' });
    const headers = {
      'Content-Type': ATT_MIME[ext] || 'application/octet-stream',
      'Content-Length': String(st.size),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=86400',
      'Referrer-Policy': 'same-origin'
    };
    if (isImage) {
      headers['Content-Disposition'] = 'inline';
    } else {
      const msg = q1('SELECT attachment_name FROM messages WHERE attachment_url = ? AND deleted_at IS NULL ORDER BY ts DESC LIMIT 1', ['/api/uploads/' + roomId + '/' + fileName]);
      headers['Content-Disposition'] = contentDispositionAttachment((msg && msg.attachment_name) || fileName);
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = fs.createReadStream(filePath);
    stream.on('error', () => { try { res.destroy(); } catch (e) {} });
    stream.pipe(res);
  });
}
async function roomUpload(req, res, roomIdIn, user) {
  const roomId = String(roomIdIn || '');
  const row = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [roomId]);
  if (!row) return json(res, 404, { error: 'not_found' });
  if (row.closed_at) return json(res, 409, { error: 'room_closed' });
  if (!(row.owner_id === user.id || isRoomMember(row.id, user.id))) return json(res, 403, { error: 'not_joined', message: '방에 입장한 뒤 보낼 수 있어요' });
  let raw;
  try {
    raw = await readRawBody(req, UPLOAD_JSON_LIMIT);
  } catch (e) {
    if (e && e.status === 413) {
      try { req.resume(); } catch (er) {}
      return json(res, 413, { error: 'file_too_large', message: '파일이 너무 커요 · 사진은 10MB, 파일은 15MB까지 보낼 수 있어요' });
    }
    return json(res, 400, { error: 'bad_request' });
  }
  let b = null;
  try { b = JSON.parse(raw.toString('utf8')); } catch (e) { b = null; }
  if (!b || typeof b !== 'object') return json(res, 400, { error: 'invalid_payload' });
  const origName = sanitizeAttachmentName(b.fileName || b.filename || b.name || '');
  const ext = path.extname(origName).toLowerCase();
  const isImage = ATT_IMAGE_EXTS.indexOf(ext) !== -1;
  const isDoc = ATT_DOC_EXTS.indexOf(ext) !== -1;
  if (!origName || (!isImage && !isDoc)) {
    return json(res, 400, { error: 'unsupported_file_type', message: '지원하지 않는 파일 형식이에요 · 사진(jpg·png·webp·gif)과 문서(pdf·한글·오피스·zip 등)만 보낼 수 있어요' });
  }
  let b64 = typeof b.data === 'string' ? b.data : (typeof b.dataUrl === 'string' ? b.dataUrl : '');
  if (b64.indexOf('data:') === 0) { const ci = b64.indexOf(','); if (ci !== -1) b64 = b64.slice(ci + 1); }
  b64 = b64.replace(/\s+/g, '');
  if (!b64) return json(res, 400, { error: 'empty_file', message: '빈 파일은 보낼 수 없어요' });
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return json(res, 400, { error: 'invalid_file_data', message: '파일을 읽지 못했어요' });
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) return json(res, 400, { error: 'empty_file', message: '빈 파일은 보낼 수 없어요' });
  const maxBytes = isImage ? ATT_IMAGE_MAX : ATT_FILE_MAX;
  if (buf.length > maxBytes) {
    return json(res, 413, { error: 'file_too_large', message: isImage ? '사진은 10MB까지 보낼 수 있어요' : '파일은 15MB까지 보낼 수 있어요', maxBytes });
  }
  if (isImage && !isValidImageContent(ext, buf)) {
    return json(res, 400, { error: 'unsupported_file_type', message: '이미지 파일 내용이 올바르지 않아요 · jpg·png·webp·gif 사진만 보낼 수 있어요' });
  }
  let body = String(b.body != null ? b.body : (b.text != null ? b.text : '')).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, 300);
  if (body) {
    const chk = checkText(body, 'room_message', user);
    if (chk) return json(res, chk.status, chk.body);
  }
  const uuid = crypto.randomUUID();
  const storedName = uuid + ext;
  const base = path.resolve(UPLOADS_DIR);
  const dir = path.resolve(base, row.id);
  if (dir.indexOf(base + path.sep) !== 0) return json(res, 400, { error: 'invalid_room' });
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, storedName), buf, { flag: 'wx' });
  } catch (e) {
    console.error('[upload] 저장 실패', e.message);
    return json(res, 500, { error: 'save_failed', message: '파일을 저장하지 못했어요' });
  }
  const url = '/api/uploads/' + encodeURIComponent(row.id) + '/' + storedName;
  const msgType = isImage ? 'image' : 'file';
  const id = nid('m');
  try {
    run('INSERT INTO messages(id, room_id, user_id, nick, body, img, ts, demo, msg_type, attachment_url, attachment_name, attachment_size, attachment_mime) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, row.id, user.id, user.nickname, body, null, nextRoomMessageTs(row.id), 0, msgType, url, origName, buf.length, ATT_MIME[ext] || 'application/octet-stream']);
  } catch (e) {
    try { fs.unlinkSync(path.join(dir, storedName)); } catch (er) {}
    return json(res, 500, { error: 'save_failed', message: '파일을 저장하지 못했어요' });
  }
  const mRow = q1('SELECT * FROM messages WHERE id = ?', [id]);
  // 방 목록의 마지막 대화(lastTs)는 messages.ts 기준이므로 이 메시지가 곧 마지막 대화 시각이 된다
  broadcastRoomMessage(row.id, mRow);
  broadcastRoomActivity(row, mRow);
  notifyRoomMessage(row, mRow, user);
  return json(res, 201, { ok: true, message: serializeMessage(mRow, user) });
}

/* ── PUT /api/profile — 내 프로필 저장 · 가입(온보딩) 완료 ─────────────────
   requireLogin(로그인 + 정지 아님)만 확인한다 — onboarded_at 이 NULL 인 신규 Google 회원도
   이 API 로 닉네임·프로필을 저장하며 onboarded_at 을 채울 수 있어야 한다. */
async function updateProfileRoute(req, res, user) {
  const b = await readJson(req, 2 * 1024 * 1024);
  const sets = [], vals = [];
  if (typeof b.nickname === 'string' && b.nickname.trim()) {
    const rawNick = b.nickname.trim();
    if (rawNick.length < 2) return json(res, 400, { error: 'invalid_nickname', message: '닉네임은 2~12자로 입력해 주세요' });
    const nextNick = rawNick.slice(0, 12);
    const nickChk = checkText(nextNick, 'profile', user);
    if (nickChk) return json(res, nickChk.status, nickChk.body);
    sets.push('nickname = ?'); vals.push(nextNick);
  }
  // 나이(14~99 정수, null/빈값이면 지움) · 성별(M/F, 빈값이면 지움) · 소개(80자·금칙어/사기 패턴 검사)
  const ageP = parseProfileAge(b.age);
  if (ageP.error) return json(res, ageP.error.status, ageP.error.body);
  if (ageP.provided) { sets.push('age = ?'); vals.push(ageP.value); }
  const genderP = parseProfileGender(b.gender);
  if (genderP.error) return json(res, genderP.error.status, genderP.error.body);
  if (genderP.provided) { sets.push('gender = ?'); vals.push(genderP.value); }
  const bioP = parseProfileBio(b.bio, user);
  if (bioP.error) return json(res, bioP.error.status, bioP.error.body);
  if (bioP.provided) { sets.push('bio = ?'); vals.push(bioP.value); }
  if (b.clearPhoto === true) {
    // 기본 아바타로 초기화 — avatar_url 을 NULL 로 지우고 아래에서 내 방 host_photo 도 함께 비운다
    sets.push('avatar_url = ?'); vals.push(null);
  } else if (b.restoreGooglePhoto === true) {
    // 구글 계정 사진으로 되돌리기 — googleCallback 이 저장해 둔 google_avatar_url 이 있을 때만
    const gu = q1('SELECT google_avatar_url FROM users WHERE id = ?', [user.id]);
    if (!gu || !gu.google_avatar_url) return json(res, 400, { error: 'google_photo_unavailable', message: '되돌릴 구글 계정 사진이 없어요' });
    sets.push('avatar_url = ?'); vals.push(gu.google_avatar_url);
  } else {
    const photoInput = (b.photo !== undefined) ? b.photo : b.avatar_url;
    if (photoInput === null) { sets.push('avatar_url = ?'); vals.push(null); }
    else if (typeof photoInput === 'string') {
      if (photoInput.indexOf('data:image/') !== 0 || photoInput.length >= 500000) return json(res, 400, { error: 'invalid_photo' });
      sets.push('avatar_url = ?'); vals.push(photoInput);
    }
  }
  if (Array.isArray(b.tags)) { sets.push('interest_tags = ?'); vals.push(JSON.stringify(cleanTags(b.tags))); }
  if (typeof b.areaKey === 'string' && validArea(b.areaKey)) { sets.push('area_key = ?'); vals.push(b.areaKey); }
  if (b.onboarded === true && !user.onboarded_at) { sets.push('onboarded_at = ?'); vals.push(now()); }
  if (sets.length) run('UPDATE users SET ' + sets.join(', ') + ' WHERE id = ?', vals.concat([user.id]));
  const fresh = q1('SELECT * FROM users WHERE id = ?', [user.id]);
  run('UPDATE rooms SET host_nick = ?, host_photo = ? WHERE owner_id = ?', [fresh.nickname, fresh.avatar_url || null, fresh.id]);
  // 내가 만든 방의 방장 정보(나이·성별·소개)를 보고 있는 다른 이웃 화면에도 바로 반영
  q('SELECT * FROM rooms WHERE owner_id = ? AND deleted_at IS NULL', [fresh.id]).forEach((rm) => broadcastRoomUpdate(rm));
  return json(res, 200, { ok: true, user: publicUser(fresh) });
}

async function handleApi(req, res, url) {
  const method = req.method.toUpperCase();
  const p = url.pathname;
  let m;

  const corsHeaders = applyApiCors(req, res);
  if (method === 'OPTIONS') {
    try { res.writeHead(204, corsHeaders); res.end(); } catch (e) { try { res.end(); } catch (err) {} }
    return;
  }

  // 간단한 Origin 검사 (SameSite=Lax 쿠키와 함께 CSRF 방지 · 토스 미니앱 출처는 허용)
  if (method !== 'GET' && method !== 'HEAD') {
    const origin = req.headers.origin;
    if (origin && !isAllowedApiOrigin(origin, req.headers.host || '')) { json(res, 403, { error: 'bad_origin' }); return; }
  }

  /* ── 채팅방 첨부 서버 — 로그인 + 그 방 참여자만 (공개 읽기 구역보다 먼저 처리) ── */
  if (p.indexOf('/api/uploads/') === 0) {
    if (method !== 'GET' && method !== 'HEAD') return json(res, 405, { error: 'method_not_allowed' });
    return serveRoomUpload(req, res, p);
  }

  /* ── 공개 (비로그인 허용) ── */
  if (method === 'GET' && p === '/api/health') return json(res, 200, { ok: true, name: 'dongnetalk-homeserver', port: PORT, time: now() });

  if (method === 'GET' && p === '/api/auth/providers') {
    const ready = googleLoginReady();
    const taOn = tossAnonConfigured();
    return json(res, 200, {
      google: { enabled: ready },
      local: { enabled: !ready },
      // 토스 미니앱: 타사 로그인 대신 토스 사용자 식별(anonKey) — mTLS 인증서가 있으면 활성화된다
      toss: { enabled: false },
      tossAnon: { enabled: taOn, configured: taOn, guide: TOSS_ANON_GUIDE, env: TOSS_ANON_ENV }
    });
  }
  if (method === 'GET' && p === '/api/auth/me') {
    let u = userFromReq(req);
    if (u) { u = syncRole(u); return json(res, 200, { authenticated: true, user: publicUser(u) }); }
    return json(res, 200, { authenticated: false, user: null });
  }
  if (method === 'GET' && p === '/api/auth/google') return startGoogleOAuth(req, res, url);
  if (method === 'GET' && p === '/api/auth/google/callback') return googleCallback(req, res, url);
  if (method === 'GET' && p === '/api/auth/app-exchange') return appExchange(req, res, url);
  if (method === 'POST' && p === '/api/auth/local') return localSignup(req, res);
  if (method === 'POST' && p === '/api/auth/toss/anon') return tossAnonLoginRoute(req, res);
  if (method === 'POST' && p === '/api/auth/logout') {
    const u = userFromReq(req);
    if (u) deleteSession(u._sid);
    clearSessionCookie(req, res);
    return json(res, 200, { ok: true });
  }
  if (method === 'GET' && (p === '/api/push/vapid-public-key' || p === '/api/push/key')) {
    return json(res, 200, { publicKey: vapid.publicKey, key: vapid.publicKey });
  }
  if (method === 'GET' && p === '/api/settings/public') {
    return json(res, 200, { notice: getSetting('notice', ''), bannedWords: bannedWordsList(), siteNotice: publicSiteNotice(), authConfig: { enabled: googleLoginReady() } });
  }
  if (method === 'GET' && p === '/api/notice') return json(res, 200, publicSiteNotice());
  /* GPS 좌표 → 전국 어디서나 동네(시·구·동) 매칭
     1) DB areas 에서 1.5km 이내 동네를 먼저 찾고(빠른 응답)
     2) 없으면 OpenStreetMap Nominatim 으로 역지오코딩 → 새 동네를 areas 에 저장 + 광역 라운지 자동 생성
     3) Nominatim 장애·타임아웃 시 가까운 기존 동네로 폴백
     좌표는 서버 내부 계산에만 쓰고 응답에는 동네 이름과 거리 구간만 담는다. */
  if (method === 'POST' && p === '/api/location/resolve') {
    const b = await readJson(req);
    const lat = Number(b.lat), lng = Number(b.lng);
    if (!validCoords(lat, lng)) return json(res, 400, { error: 'bad_coords' });
    const near = nearestArea(lat, lng, GEO_FAST_RADIUS_M);
    if (near) return json(res, 200, resolvePayload(near.area, near.distance, 'db', false));

    // 좌표 캐시 — 소수점 3자리 반올림 키 (같은 지역 반복 요청 시 외부 API 부하 방지)
    const ckey = round3(lat).toFixed(3) + ',' + round3(lng).toFixed(3);
    const cached = q1('SELECT * FROM geo_cache WHERE key = ?', [ckey]);
    if (cached && cached.area_key) {
      const ca = q1('SELECT * FROM areas WHERE key = ?', [cached.area_key]);
      if (ca) return json(res, 200, resolvePayload(ca, haversineM(lat, lng, Number(ca.lat), Number(ca.lng)), 'cache', false));
    }
    const recentMiss = !!(cached && !cached.area_key && (now() - Number(cached.created_at)) < 5 * 60 * 1000);
    const parsed = recentMiss ? null : await reverseGeocode(lat, lng);
    if (parsed) {
      const made = createDynamicArea(parsed.city, parsed.district, parsed.dong, lat, lng);
      run('INSERT INTO geo_cache(key, area_key, ok, city, district, dong, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET area_key = excluded.area_key, ok = excluded.ok, city = excluded.city, district = excluded.district, dong = excluded.dong, created_at = excluded.created_at',
        [ckey, made.area.key, 1, parsed.city, parsed.district, parsed.dong, now()]);
      return json(res, 200, resolvePayload(made.area, haversineM(lat, lng, Number(made.area.lat), Number(made.area.lng)), 'osm', made.created));
    }
    if (!recentMiss) {
      run('INSERT INTO geo_cache(key, area_key, ok, city, district, dong, created_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT(key) DO UPDATE SET area_key = excluded.area_key, ok = excluded.ok, created_at = excluded.created_at',
        [ckey, null, 0, null, null, null, now()]);
    }
    const fb = nearestArea(lat, lng, GEO_FALLBACK_RADIUS_M);
    if (fb) return json(res, 200, resolvePayload(fb.area, fb.distance, 'fallback', false));
    return json(res, 502, { error: 'geocode_unavailable', message: '현재 위치의 동네를 확인하지 못했어요 · 잠시 후 다시 시도해 주세요' });
  }
  /* 전국 지역 주소록(17개 시·도 → 시·군·구) — 정적 JSON, 좌표는 내보내지 않는다 */
  if (method === 'GET' && p === '/api/areas/regions') {
    return json(res, 200, regionsPublicPayload());
  }
  /* 전국 지역 검색 — DB areas + 주소록 + Nominatim 검색, 외부 API 장애 시 DB·주소록만으로 폴백 */
  if (method === 'GET' && p === '/api/areas/search') {
    const q = String(url.searchParams.get('q') || '').trim().slice(0, 40);
    const out = await searchAllAreas(q);
    return json(res, 200, out);
  }
  /* 지역 선택 — 검색 결과·주소록·좌표 중 하나를 받아 areas 에 upsert 후 정제된 area 만 반환 */
  if (method === 'POST' && p === '/api/areas/select') {
    const b = await readJson(req);
    const r = await resolveAreaSelection(b || {});
    if (r.error) return json(res, r.error, { error: r.code, message: r.message || '' });
    return json(res, 200, areaSelectPayload(r.area, r.matched === 'new', r.matched));
  }
  if (method === 'POST' && p === '/api/admin/bootstrap') {
    const b = await readJson(req);
    if (!checkAdminCode(b.code)) return json(res, 401, { error: 'invalid_code' });
    let u = userFromReq(req);
    // 단일 관리자 잠금 — 이미 Google 관리자 계정(role='admin' AND google_sub IS NOT NULL)이 있으면
    // 운영자 계정을 새로 만들지 않고 그 Google 관리자 계정으로 로그인한다.
    // (신규 설치처럼 관리자 계정이 하나도 없을 때만 아래 기존 부트스트랩이 운영자 계정을 만든다.)
    const googleAdmin = q1("SELECT * FROM users WHERE role = 'admin' AND google_sub IS NOT NULL AND status = 'active' ORDER BY created_at ASC LIMIT 1");
    if (googleAdmin) {
      const same = !!(u && u.id === googleAdmin.id);
      if (u && !same && u._sid) deleteSession(u._sid);   // 다른 계정(비관리자·남아 있는 운영자)의 세션은 정리
      if (!googleAdmin.onboarded_at) run('UPDATE users SET onboarded_at = COALESCE(onboarded_at, ?) WHERE id = ?', [now(), googleAdmin.id]);
      const gsid = (same && u._sid) ? u._sid : createSession(googleAdmin.id);
      setSessionCookie(req, res, gsid);
      addAudit(googleAdmin.id, 'admin_bootstrapped', 'user', googleAdmin.id, { nick: googleAdmin.nickname, googleAdmin: true });
      const gfresh = q1('SELECT * FROM users WHERE id = ?', [googleAdmin.id]);
      return json(res, 200, { ok: true, user: publicUser(gfresh), googleAdmin: true });
    }
    if (u) {
      if (!u.onboarded_at) run('UPDATE users SET onboarded_at = ? WHERE id = ?', [now(), u.id]);
      run("UPDATE users SET role = 'admin' WHERE id = ?", [u.id]);
    } else {
      const id = nid('u');
      const t = now();
      run('INSERT INTO users(id, google_sub, email, nickname, avatar_url, interest_tags, area_key, onboarded_at, role, status, created_at, last_login_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
        [id, null, null, '운영자', null, '[]', 'cheonan-seobuk', t, 'admin', 'active', t, t]);
      u = q1('SELECT * FROM users WHERE id = ?', [id]);
      const sid = createSession(id);
      setSessionCookie(req, res, sid);
    }
    addAudit(u.id, 'admin_bootstrapped', 'user', u.id, { nick: u.nickname });
    const fresh = q1('SELECT * FROM users WHERE id = ?', [u.id]);
    return json(res, 200, { ok: true, user: publicUser(fresh) });
  }

  /* ── 운영 유지보수: 더미(데모) 데이터 백업 후 삭제 — 관리자 코드 필요 ── */
  if (method === 'POST' && p === '/api/admin/maintenance/purge-demo') {
    const b = await readJson(req);
    if (!checkAdminCode(b.code)) return json(res, 401, { error: 'invalid_code' });
    try {
      const out = purgeDemoData();
      return json(res, 200, out);
    } catch (e) {
      console.error('[maintenance] purge-demo 실패', e && e.message);
      return json(res, 500, { error: 'purge_failed' });
    }
  }

  /* ── 🎛️ AppMES 사용자 수 자동 동기화 — 관리자 세션 또는 Authorization: Bearer <MES_SYNC_TOKEN> ──
     · 토큰 인증은 timing-safe 비교 · MES_SYNC_TOKEN 이 비어 있으면 토큰 인증은 항상 거부(503) — 기본 거부
     · 이미 있는 mes_apps 행의 users_count·users_note·(선택) review_status·updated_at 만 갱신
     · autoCreate: true 이면 없는 id 를 category 'toss_miniapp' 로 새로 만든다(같은 id 재사용 → 중복 없음) */
  if (method === 'POST' && p === '/api/admin/mes/sync-users') {
    let via = '';
    const authHeader = String(req.headers.authorization || '').trim();
    const expected = String(process.env.MES_SYNC_TOKEN || '').trim();
    const mTok = authHeader ? /^Bearer\s+(\S+)$/i.exec(authHeader) : null;
    const given = mTok ? mTok[1] : '';
    let tokenMatched = false;
    if (given && expected) {
      const gb = Buffer.from(given);
      const eb = Buffer.from(expected);
      tokenMatched = gb.length === eb.length && crypto.timingSafeEqual(gb, eb);
    }
    if (tokenMatched) {
      via = 'token';
    } else if (userFromReq(req)) {
      /* 세션(쿠키 또는 Bearer 세션 토큰)이 있으면 관리자 권한을 정식으로 확인 */
      const adminUser = requireAdmin(req, res);
      if (!adminUser) return;
      via = 'admin';
    } else if (given) {
      /* 세션 없이 Bearer 토큰만 보낸 경우 — 토큰이 틀렸거나 서버에 토큰이 없으면 거부 */
      if (!expected) return json(res, 503, { error: 'sync_token_not_configured', message: 'MES_SYNC_TOKEN 이 설정되지 않아 동기화 토큰을 받을 수 없어요' });
      return json(res, 401, { error: 'invalid_sync_token' });
    } else {
      /* 인증 수단 없음 → requireAdmin 과 같은 401 login_required */
      const adminUser = requireAdmin(req, res);
      if (!adminUser) return;
      via = 'admin';
    }
    const b = await readJson(req);
    const v = MES.validateSyncPayload(b);
    if (v.errors.length) return json(res, 400, { error: 'invalid_field', field: v.errors[0].field, message: v.errors[0].message, errors: v.errors });
    const t = now();
    let updated = 0, unchanged = 0, created = 0;
    const changedIds = [], touchedApps = [], skipped = [];
    v.apps.forEach((a) => {
      const existing = q1('SELECT * FROM mes_apps WHERE id = ?', [a.id]);
      if (existing) {
        const prevCount = (existing.users_count === null || existing.users_count === undefined || existing.users_count === '') ? null : Number(existing.users_count);
        const prevNote = existing.users_note || '';
        const prevReview = existing.review_status || '';
        const prevStatsJson = existing.stats_json || '';
        const nextReview = a.reviewStatus ? a.reviewStatus : prevReview;
        /* stats 는 선택 — 안 보내면(hasStats false) 기존 값을 그대로 유지한다 */
        const nextStatsJson = a.hasStats ? MES.statsToJson(a.stats) : prevStatsJson;
        if (prevCount !== a.usersCount || prevNote !== a.usersNote || prevReview !== nextReview || prevStatsJson !== nextStatsJson) {
          run('UPDATE mes_apps SET users_count = ?, users_note = ?, review_status = ?, stats_json = ?, updated_at = ? WHERE id = ?',
            [a.usersCount, a.usersNote, nextReview, nextStatsJson, t, a.id]);
          updated++; changedIds.push(a.id);
        } else {
          unchanged++;
        }
        touchedApps.push(MES.rowToApp(q1('SELECT * FROM mes_apps WHERE id = ?', [a.id])));
        return;
      }
      if (!v.autoCreate) { skipped.push({ id: a.id, reason: 'not_found' }); return; }
      if (!a.name) { skipped.push({ id: a.id, reason: 'name_required' }); return; }
      const mx = q1('SELECT COALESCE(MAX(sort_order), 0) AS mx FROM mes_apps');
      const sortOrder = (Number(mx && mx.mx) || 0) + 1;
      run('INSERT INTO mes_apps(id, name, category, version, platform, review_status, users_count, users_note, service_url, repo_url, note, sort_order, stats_json, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [a.id, a.name, 'toss_miniapp', '', '토스', a.reviewStatus || '', a.usersCount, a.usersNote, '', '', '', sortOrder, a.hasStats ? MES.statsToJson(a.stats) : '', t]);
      created++; changedIds.push(a.id);
      touchedApps.push(MES.rowToApp(q1('SELECT * FROM mes_apps WHERE id = ?', [a.id])));
    });
    const prevSync = getSetting('mes_toss_sync', null) || {};
    const tossSync = {
      at: t,
      statsDate: v.statsDate || (typeof prevSync.statsDate === 'string' ? prevSync.statsDate : ''),
      via, updated, unchanged, created, changed: changedIds.length
    };
    setSetting('mes_toss_sync', tossSync);
    addAudit(null, 'mes_users_synced', 'mes_apps', null, { via, updated, created, skipped: skipped.length, statsDate: tossSync.statsDate, changedIds });
    return json(res, 200, {
      ok: true, via, syncedAt: t, statsDate: tossSync.statsDate,
      updated, unchanged, created, changed: changedIds.length,
      changedIds, skipped, apps: touchedApps,
      tossSync: { at: t, statsDate: tossSync.statsDate, via }
    });
  }

  /* ── 관리자 API (requireAdmin) ── */
  if (p.indexOf('/api/admin/') === 0) {
    const admin = requireAdmin(req, res);
    if (!admin) return;

    if (method === 'GET' && p === '/api/admin/state') return json(res, 200, { state: adminState(admin) });
    if (method === 'GET' && p === '/api/admin/dashboard') return json(res, 200, adminDashboard());

    if (method === 'GET' && p === '/api/admin/reports') {
      const st = url.searchParams.get('status') || '';
      let rows = q('SELECT * FROM reports ORDER BY created_at DESC');
      if (st === 'pending') rows = rows.filter((r) => r.status !== 'resolved');
      else if (st === 'resolved') rows = rows.filter((r) => r.status === 'resolved');
      return json(res, 200, { reports: rows.map((r) => serializeReport(r, admin)) });
    }
    if ((m = p.match(/^\/api\/admin\/reports\/([^/]+)\/resolve$/)) && method === 'POST') {
      const rid = decodeURIComponent(m[1]);
      const b = await readJson(req);
      const r = q1('SELECT * FROM reports WHERE id = ?', [rid]);
      if (!r) return json(res, 404, { error: 'not_found' });
      const action = String(b.action || 'dismiss');
      const tt = r.target_type || (r.talk_comment_id ? 'talk_comment' : r.talk_id ? 'talk' : r.message_id ? 'message' : 'room');
      let result;
      if (action === 'dismiss' || action === 'none') {
        result = '처리 완료(무혐의)';
      } else if (action === 'hide_message' || action === 'hide_content' || action === 'hide_talk' || action === 'hide_talk_comment') {
        // 신고 대상 종류에 따라 메시지·토크·토크 댓글을 숨긴다
        if (action === 'hide_talk' || (tt === 'talk' && action !== 'hide_talk_comment')) {
          if (!r.talk_id) return json(res, 400, { error: 'no_talk' });
          if (!hideTalkAdmin(admin, r.talk_id)) return json(res, 404, { error: 'talk_not_found' });
          result = '토크 숨김';
        } else if (action === 'hide_talk_comment' || tt === 'talk_comment') {
          if (!r.talk_comment_id) return json(res, 400, { error: 'no_comment' });
          if (!hideTalkCommentAdmin(admin, r.talk_comment_id)) return json(res, 404, { error: 'comment_not_found' });
          result = '댓글 숨김';
        } else {
          if (!r.message_id) return json(res, 400, { error: 'no_message' });
          run('UPDATE messages SET hidden_at = ?, hidden_by = ? WHERE id = ?', [now(), admin.id, r.message_id]);
          addAudit(admin.id, 'message_hidden', 'message', r.message_id, { nick: r.target_nick, roomTitle: r.room_title, roomId: r.room_id });
          broadcastAll({ type: 'message_hidden', roomId: r.room_id, messageId: r.message_id });
          result = '메시지 숨김';
        }
      } else if (action === 'close_room') {
        if (!r.room_id) return json(res, 400, { error: 'no_room' });
        if (!closeRoomAdmin(admin, r.room_id)) return json(res, 404, { error: 'room_not_found' });
        result = '방 강제 종료';
      } else if (action === 'suspend_user') {
        if (!r.target_uid) return json(res, 400, { error: 'no_target' });
        if (r.target_uid === admin.id) return json(res, 400, { error: 'cannot_suspend_self' });
        if (!setUserSuspended(admin, r.target_uid, true)) return json(res, 404, { error: 'user_not_found' });
        result = '작성자 이용 정지';
      } else {
        return json(res, 400, { error: 'bad_action' });
      }
      run('UPDATE reports SET status = ?, result = ?, resolved_at = ?, resolved_by = ? WHERE id = ?', ['resolved', result, now(), admin.id, rid]);
      addAudit(admin.id, 'report_resolved', 'report', rid, { result, action, nick: r.target_nick });
      const freshReport = serializeReport(q1('SELECT * FROM reports WHERE id = ?', [rid]), admin);
      // 신고자에게 처리 결과를 실시간으로 알려 준다
      sendToUser(r.reporter_id, { type: 'report_resolved', report: serializeReport(q1('SELECT * FROM reports WHERE id = ?', [rid]), { id: r.reporter_id }) });
      return json(res, 200, { ok: true, report: freshReport });
    }
    if ((m = p.match(/^\/api\/admin\/reports\/([^/]+)\/reopen$/)) && method === 'POST') {
      const rid = decodeURIComponent(m[1]);
      const r = q1('SELECT * FROM reports WHERE id = ?', [rid]);
      if (!r) return json(res, 404, { error: 'not_found' });
      run("UPDATE reports SET status = 'pending', result = NULL, resolved_at = NULL, resolved_by = NULL WHERE id = ?", [rid]);
      addAudit(admin.id, 'report_reopened', 'report', rid, { nick: r.target_nick });
      sendToUser(r.reporter_id, { type: 'report_reopened', report: serializeReport(q1('SELECT * FROM reports WHERE id = ?', [rid]), { id: r.reporter_id }) });
      return json(res, 200, { ok: true, report: serializeReport(q1('SELECT * FROM reports WHERE id = ?', [rid]), admin) });
    }

    if (method === 'GET' && p === '/api/admin/rooms') {
      const filter = url.searchParams.get('filter') || 'all';
      let rows = q('SELECT * FROM rooms WHERE deleted_at IS NULL ORDER BY created_at DESC').map((r) => adminRoomView(r, admin));
      if (filter === 'open') rows = rows.filter((r) => !r.closed);
      else if (filter === 'closed') rows = rows.filter((r) => r.closed);
      else if (filter === 'demo') rows = rows.filter((r) => r.demo);
      else if (filter === 'mine') rows = rows.filter((r) => r.mine);
      return json(res, 200, { rooms: rows });
    }
    if ((m = p.match(/^\/api\/admin\/rooms\/([^/]+)\/close$/)) && method === 'POST') {
      const rid = decodeURIComponent(m[1]);
      if (!closeRoomAdmin(admin, rid)) return json(res, 404, { error: 'not_found' });
      return json(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/admin\/rooms\/([^/]+)\/reopen$/)) && method === 'POST') {
      const rid = decodeURIComponent(m[1]);
      if (!reopenRoomAdmin(admin, rid)) return json(res, 404, { error: 'not_found' });
      return json(res, 200, { ok: true });
    }
    if ((m = p.match(/^\/api\/admin\/rooms\/([^/]+)$/)) && method === 'DELETE') {
      const rid = decodeURIComponent(m[1]);
      const rm = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [rid]);
      if (!rm) return json(res, 404, { error: 'not_found' });
      run('UPDATE rooms SET deleted_at = ? WHERE id = ?', [now(), rid]);
      removeRoomUploads(rid);   // data/uploads/<roomId>/ 첨부 파일도 통째로 정리
      addAudit(admin.id, 'room_deleted', 'room', rid, { title: rm.title });
      broadcastAll({ type: 'room_deleted', roomId: rid });
      return json(res, 200, { ok: true });
    }

    if (method === 'GET' && p === '/api/admin/users') {
      const st = adminState(admin).serverMembers;
      const qs = (url.searchParams.get('q') || '').trim().toLowerCase();
      const status = url.searchParams.get('status') || '';
      let list = st;
      if (status === 'suspended') list = list.filter((x) => x.status === 'suspended');
      else if (status === 'normal' || status === 'active') list = list.filter((x) => x.status !== 'suspended');
      if (qs) list = list.filter((x) => ((x.nick + ' ' + x.uid + ' ' + (x.email || '')).toLowerCase().indexOf(qs) !== -1));
      return json(res, 200, { users: list });
    }
    if ((m = p.match(/^\/api\/admin\/users\/([^/]+)\/suspend$/)) && method === 'POST') {
      const uid = decodeURIComponent(m[1]);
      if (uid === admin.id) return json(res, 400, { error: 'cannot_suspend_self' });
      const u = setUserSuspended(admin, uid, true);
      if (!u) return json(res, 404, { error: 'not_found' });
      return json(res, 200, { ok: true, user: publicUser(u) });
    }
    if ((m = p.match(/^\/api\/admin\/users\/([^/]+)\/unsuspend$/)) && method === 'POST') {
      const uid = decodeURIComponent(m[1]);
      const u = setUserSuspended(admin, uid, false);
      if (!u) return json(res, 404, { error: 'not_found' });
      return json(res, 200, { ok: true, user: publicUser(u) });
    }
    /* 회원 삭제 — 되돌릴 수 없음.
       자기 자신은 삭제할 수 없고, 관리자 계정은 다른 관리자가 남아 있을 때만 삭제할 수 있다
       (마지막 관리자 계정은 400 cannot_delete_last_admin 으로 거절 — lib/admin-guard.js). */
    if ((m = p.match(/^\/api\/admin\/users\/([^/]+)$/)) && method === 'DELETE') {
      const uid = decodeURIComponent(m[1]);
      const target = q1('SELECT * FROM users WHERE id = ?', [uid]);
      if (!target) return json(res, 404, { error: 'not_found', message: '회원을 찾을 수 없어요' });
      let remainingAdmins = 0;
      if (target.role === 'admin') {
        remainingAdmins = Number((q1("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND id != ?", [uid]) || {}).n) || 0;
      }
      const guard = ADMIN_GUARD.adminDeleteGuard({ callerId: admin.id, targetId: uid, targetRole: target.role, remainingAdmins });
      if (guard) return json(res, guard.status, { error: guard.error, message: guard.message });
      const out = deleteUserAdmin(admin, target);
      if (out && out.error) return json(res, 500, { error: out.error, message: out.message });
      return json(res, 200, out);
    }

    if (method === 'GET' && p === '/api/admin/settings/notice') return json(res, 200, { notice: getSetting('notice', '') });
    if (method === 'PUT' && p === '/api/admin/settings/notice') {
      const b = await readJson(req);
      const text = String(b.text || '').trim().slice(0, 120);
      setSetting('notice', text);
      addAudit(admin.id, 'notice_updated', 'settings', 'notice', { text });
      broadcastAll({ type: 'notice_updated', text });
      return json(res, 200, { ok: true, notice: text });
    }
    /* ── 관리자: 상단 공지 배너 (site_notice) ──
       동네톡 상단에 노란/파란/빨간 배너를 띄우는 설정. 기본 OFF. 저장 즉시 WebSocket 으로 접속 중인 화면에 반영된다. */
    if (method === 'GET' && p === '/api/admin/notice') return json(res, 200, { notice: siteNoticeAdminView() });
    if (method === 'PUT' && p === '/api/admin/notice') {
      const b = await readJson(req);
      const v = validateSiteNoticePatch(b);
      if (v.errors.length) return json(res, 400, { error: 'invalid_field', field: v.errors[0].field, message: v.errors[0].message });
      const cur = getSiteNotice();
      const next = {
        enabled: v.patch.enabled !== undefined ? v.patch.enabled : cur.enabled,
        title: v.patch.title !== undefined ? v.patch.title : cur.title,
        body: v.patch.body !== undefined ? v.patch.body : cur.body,
        dismissible: v.patch.dismissible !== undefined ? v.patch.dismissible : cur.dismissible,
        tone: v.patch.tone !== undefined ? v.patch.tone : cur.tone
      };
      if (next.enabled && !next.title && !next.body) {
        return json(res, 400, { error: 'content_required', field: 'title', message: '배너를 켜려면 제목이나 내용을 입력해 주세요' });
      }
      const t = now();
      const version = Math.max(t, (cur.version || 0) + 1);
      setSetting('site_notice', Object.assign({}, next, { version, updated_at: t, updated_by: admin.id }));
      const summary = (next.enabled ? 'ON' : 'OFF') + ' · ' + next.tone +
        (next.title ? ' · ' + next.title.slice(0, 30) : '') +
        (next.enabled ? (next.dismissible ? ' · 닫기 허용' : ' · 닫기 불가') : '');
      addAudit(admin.id, 'site_notice_updated', 'settings', 'site_notice', { summary, fields: Object.keys(v.patch) });
      broadcastAll({ type: 'site_notice_updated', notice: publicSiteNotice() });
      return json(res, 200, { ok: true, notice: siteNoticeAdminView() });
    }
    if (method === 'GET' && p === '/api/admin/settings/banned-words') {
      return json(res, 200, { bannedWords: bannedWordsList() });
    }
    if (method === 'POST' && p === '/api/admin/settings/banned-words') {
      const b = await readJson(req);
      let incoming = [];
      if (Array.isArray(b.words)) incoming = b.words;
      else if (typeof b.word === 'string') incoming = [b.word];
      const existing = new Set(bannedWordsList().map((w) => w.toLowerCase()));
      const added = [];
      incoming.forEach((part) => {
        const w = String(part || '').trim().slice(0, 20);
        if (!w || existing.has(w.toLowerCase())) return;
        existing.add(w.toLowerCase());
        added.push(w);
        run('INSERT OR IGNORE INTO banned_words(word, created_at) VALUES (?, ?)', [w, now()]);
      });
      if (added.length) {
        addAudit(admin.id, 'banned_words_added', 'settings', 'banned_words', { added: added.length, words: added });
        broadcastAll({ type: 'banned_words_updated', words: bannedWordsList() });
      }
      return json(res, 200, { ok: true, added, bannedWords: bannedWordsList() });
    }
    if ((m = p.match(/^\/api\/admin\/settings\/banned-words\/(.+)$/)) && method === 'DELETE') {
      const key = decodeURIComponent(m[1]);
      const row = /^\d+$/.test(key) ? q1('SELECT * FROM banned_words WHERE id = ?', [Number(key)]) : q1('SELECT * FROM banned_words WHERE word = ?', [key]);
      if (row) {
        run('DELETE FROM banned_words WHERE id = ?', [row.id]);
        addAudit(admin.id, 'banned_word_removed', 'settings', 'banned_words', { word: row.word });
        broadcastAll({ type: 'banned_words_updated', words: bannedWordsList() });
      }
      return json(res, 200, { ok: true, bannedWords: bannedWordsList() });
    }

    if (method === 'GET' && p === '/api/admin/auth-config') {
      return json(res, 200, { authConfig: adminAuthConfigView(getAuthConfig()), googleReady: googleLoginReady() });
    }
    if (method === 'PUT' && p === '/api/admin/auth-config') {
      const b = await readJson(req);
      const cur = getAuthConfig();
      const enabled = b.enabled === true || b.enabled === 'true';
      const clientId = String(b.clientId !== undefined ? b.clientId : (b.google_client_id || '')).trim();
      const redirectUri = String(b.redirectUri !== undefined ? b.redirectUri : (b.google_redirect_uri || b.redirect_uri || '')).trim();
      const emailRaw = b.adminEmails !== undefined ? b.adminEmails : (b.google_admin_emails || b.admin_emails || '');
      const emails = String(emailRaw || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
      if (enabled && !clientId) return json(res, 400, { error: 'client_id_required' });
      if (redirectUri && !/^https?:\/\//.test(redirectUri)) return json(res, 400, { error: 'bad_redirect_uri' });
      const bad = emails.find((e) => !validEmail(e));
      if (bad) return json(res, 400, { error: 'bad_email', email: bad });
      let secretEnc = cur.google_client_secret_enc;
      const clearSecret = b.clearSecret === true || b.clear_secret === true || b.clearSecretOnly === true;
      if (clearSecret) { secretEnc = ''; addAudit(admin.id, 'auth_secret_cleared', 'settings', 'google_oauth', {}); }
      const newSecret = String(typeof b.clientSecret === 'string' ? b.clientSecret : (b.google_client_secret || '')).trim();
      if (newSecret) secretEnc = encryptSecret(newSecret);
      const next = {
        enabled, google_client_id: clientId, google_client_secret_enc: secretEnc,
        redirect_uri: redirectUri, admin_emails: emails.join(', '), updated_at: now(), updated_by: admin.id
      };
      setSetting('google_oauth', next);
      addAudit(admin.id, 'auth_config_updated', 'settings', 'google_oauth', {
        summary: (enabled ? '사용' : '사용 안 함') + (clientId ? ' · Client ID 설정' : ' · Client ID 없음') + (secretEnc ? ' · Client Secret 설정됨' : ' · Client Secret 없음')
      });
      syncAllRoles();
      const ready = googleLoginReady();
      broadcastAll({ type: 'auth_config_updated', enabled: ready });
      return json(res, 200, { ok: true, authConfig: adminAuthConfigView(getAuthConfig()), googleReady: ready });
    }

    /* ── 관리자: 포인트 · 결제 설정 (과금 OFF 에서도 조회·저장·수동 조정 항상 가능) ── */
    if (method === 'GET' && p === '/api/admin/points/settings') {
      return json(res, 200, { settings: pointSettingsAdminView(getPointSettings()), types: POINTS.POINT_TYPES });
    }
    if (method === 'PUT' && p === '/api/admin/points/settings') {
      const b = await readJson(req);
      const v = POINTS.validateSettingsPatch(b);
      if (v.errors.length) return json(res, 400, { error: 'invalid_field', field: v.errors[0].field, message: v.errors[0].message });
      const patch = v.patch;
      const before = getPointSettings();
      // Secret Key — 빈 값·마스킹 표시(••••)·기존 값 그대로면 보존, clearSecretKey 면 삭제, 새 값은 AES-256-GCM 으로 암호화 저장
      const clearSecret = b.clearSecretKey === true || b.clearSecret === true;
      if (clearSecret) {
        patch.toss_secret_key = '';
      } else {
        const rawSec = typeof b.tossSecretKey === 'string' ? b.tossSecretKey : (typeof b.toss_secret_key === 'string' ? b.toss_secret_key : '');
        const sec = rawSec.trim();
        const curSecret = decryptSecret(before.toss_secret_key);
        const isMasked = sec.indexOf('•') !== -1 || /^\*+/.test(sec);
        if (sec && !isMasked && sec !== curSecret) patch.toss_secret_key = encryptSecret(sec);
      }
      const cols = Object.keys(patch);
      if (cols.length) {
        const sets = cols.map((k) => k + ' = ?').join(', ');
        const vals = cols.map((k) => patch[k]);
        db.run('UPDATE point_settings SET ' + sets + ', updated_at = ?, updated_by = ? WHERE id = 1', vals.concat([now(), admin.id]));
        markDirty();
      }
      const after = getPointSettings();
      const summary = (after.payment_enabled ? '과금 ON' : '과금 OFF(무료 운영)') +
        ' · 입장 ' + after.entry_cost_points + 'P · 1원=' + after.points_per_krw + 'P' +
        ' · 출석 ' + (after.checkin_enabled ? 'ON' : 'OFF') + ' ' + after.checkin_reward_points + 'P' +
        ' · 방생성 ' + (after.create_room_enabled ? 'ON' : 'OFF') + ' ' + after.create_room_reward_points + 'P(하루 ' + after.create_room_reward_daily_cap + '회)' +
        ' · 가입 ' + after.signup_reward_points + 'P' +
        (cols.length ? '' : ' · 변경 없음');
      addAudit(admin.id, 'points_settings_updated', 'settings', 'point_settings', { summary, fields: cols });
      // 모든 접속 중인 화면이 /api/points/me 를 다시 읽도록 신호만 보낸다 (설정·키 값은 브로드캐스트하지 않음)
      broadcastAll({ type: 'points_settings_updated', paymentEnabled: !!after.payment_enabled });
      return json(res, 200, { ok: true, settings: pointSettingsAdminView(after) });
    }
    if (method === 'POST' && p === '/api/admin/points/adjust') {
      const b = await readJson(req);
      const userId = String(b.userId || b.uid || '').trim();
      const deltaRaw = b.delta;
      const delta = Number(deltaRaw);
      const reason = String(b.reason || '').trim().slice(0, 100);
      if (!userId) return json(res, 400, { error: 'user_required', message: '회원을 선택해 주세요' });
      if (deltaRaw === '' || deltaRaw === null || deltaRaw === undefined || !isFinite(delta) || Math.round(delta) !== delta || delta === 0) {
        return json(res, 400, { error: 'invalid_delta', message: '지급/차감 포인트는 0 이 아닌 정수여야 해요' });
      }
      if (Math.abs(delta) > 1000000) return json(res, 400, { error: 'invalid_delta', message: '한 번에 1,000,000P 까지만 조정할 수 있어요' });
      if (!reason) return json(res, 400, { error: 'reason_required', message: '지급/차감 사유를 입력해 주세요' });
      const target = q1('SELECT id, nickname, email, points FROM users WHERE id = ?', [userId]);
      if (!target) return json(res, 404, { error: 'user_not_found' });
      let g;
      if (delta > 0) {
        g = grantPoints(userId, delta, 'admin', reason, null, admin.id);
      } else {
        g = debitPoints(userId, -delta, 'admin', reason, null, admin.id);
        if (!g) return json(res, 400, { error: 'insufficient_points', message: '잔액이 부족해 차감할 수 없어요 (현재 ' + pointBalanceOf(userId) + 'P)', points: pointBalanceOf(userId) });
      }
      addAudit(admin.id, 'points_adjusted', 'user', userId, { nick: target.nickname, delta, reason, balance: g.points });
      notifyPointsUpdated(userId, { points: g.points, delta, type: 'admin' });
      const fresh = q1('SELECT id, nickname, email, points FROM users WHERE id = ?', [userId]);
      return json(res, 200, { ok: true, userId, nick: fresh.nickname, points: Math.max(0, Number(fresh.points) || 0), delta, reason });
    }
    if (method === 'GET' && p === '/api/admin/points/ledger') {
      const lim = Math.max(1, Math.min(300, Number(url.searchParams.get('limit')) || 100));
      const uid = String(url.searchParams.get('userId') || '').trim();
      const typ = String(url.searchParams.get('type') || '').trim();
      const qs = String(url.searchParams.get('q') || '').trim().toLowerCase();
      let sql = 'SELECT l.*, u.nickname AS nick, u.email AS email, u.points AS user_points FROM point_ledger l LEFT JOIN users u ON u.id = l.user_id WHERE 1=1';
      const params = [];
      if (uid) { sql += ' AND l.user_id = ?'; params.push(uid); }
      if (typ) { sql += ' AND l.type = ?'; params.push(typ); }
      if (qs) {
        sql += " AND (LOWER(COALESCE(u.nickname,'')) LIKE ? OR LOWER(COALESCE(u.email,'')) LIKE ? OR LOWER(COALESCE(l.reason,'')) LIKE ? OR LOWER(l.user_id) LIKE ?)";
        const like = '%' + qs + '%';
        params.push(like, like, like, like);
      }
      sql += ' ORDER BY l.created_at DESC, l.id DESC LIMIT ?';
      params.push(lim);
      const rows = q(sql, params).map((r) => Object.assign(serializeLedgerRow(r), {
        nick: r.nick || '알 수 없음', email: r.email || null,
        userPoints: Math.max(0, Number(r.user_points) || 0)
      }));
      const st = q1("SELECT COUNT(*) AS cnt, COALESCE(SUM(CASE WHEN delta > 0 THEN delta ELSE 0 END),0) AS issued, COALESCE(SUM(CASE WHEN delta < 0 THEN -delta ELSE 0 END),0) AS used FROM point_ledger") || {};
      const bal = q1('SELECT COALESCE(SUM(points),0) AS total FROM users') || {};
      return json(res, 200, {
        ledger: rows, types: POINTS.POINT_TYPES,
        summary: {
          count: Number(st.cnt) || 0, issued: Number(st.issued) || 0, used: Number(st.used) || 0,
          totalBalance: Number(bal.total) || 0, paymentEnabled: !!getPointSettings().payment_enabled
        }
      });
    }

    if (method === 'GET' && p === '/api/admin/audit-logs') {
      const limit = Math.max(1, Math.min(200, Number(url.searchParams.get('limit')) || 50));
      const logs = q('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT ?', [limit]).map((a) => ({
        id: a.id, adminId: a.admin_id, action: a.action, targetType: a.target_type, targetId: a.target_id,
        detail: jparse(a.detail, {}), at: a.created_at, kind: auditKind(a.action), text: auditText(a)
      }));
      return json(res, 200, { logs });
    }

    /* ── 관리자: 🎛️ 통합 관리 (AppMES) ──
       · overview: mes_apps + 허용 목록 홈서버 서비스 실시간 점검 + GitHub 최근 커밋 + 운영 채널
         + 💬 비서톡 공개 상태(https://biseotalk.com/api/health · 공개 읽기 전용 필드만)
       · apps: 추가(POST) · 수정(PUT) · 삭제(DELETE)
       서비스 점검 URL 은 lib/mes.js 의 하드코딩 허용 목록만 사용한다(요청 값으로 URL 을 바꿀 수 없음). */
    if (method === 'GET' && p === '/api/admin/mes/overview') {
      const force = url.searchParams.get('refresh') === '1';
      const [services, github, biseotalk] = await Promise.all([
        MES.checkAllServices(),
        MES.fetchGithubCommits({ timeoutMs: MES.MES_GITHUB_TIMEOUT_MS, force }),
        MES.fetchBiseotalkHealth({ timeoutMs: MES.MES_BISEO_TIMEOUT_MS, force })
      ]);
      return json(res, 200, {
        apps: mesAppsList(),
        services,
        github,
        biseotalk,
        channels: MES.MES_CHANNELS,
        tossSync: mesTossSyncView(),
        checkedAt: now()
      });
    }
    if (method === 'POST' && p === '/api/admin/mes/apps') {
      const b = await readJson(req);
      const v = MES.validateAppInput(b, { partial: false });
      if (v.errors.length) return json(res, 400, { error: 'invalid_field', field: v.errors[0].field, message: v.errors[0].message, errors: v.errors });
      const t = now();
      const id = 'app_' + crypto.randomBytes(6).toString('hex');
      let sortOrder = v.patch.sort_order;
      if (sortOrder === undefined) {
        const mx = q1('SELECT COALESCE(MAX(sort_order), 0) AS mx FROM mes_apps');
        sortOrder = (Number(mx && mx.mx) || 0) + 1;
      }
      run('INSERT INTO mes_apps(id, name, category, version, platform, review_status, users_count, users_note, service_url, repo_url, note, sort_order, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [id, v.patch.name, v.patch.category, v.patch.version || '', v.patch.platform || '', v.patch.review_status || '',
         v.patch.users_count === undefined ? null : v.patch.users_count, v.patch.users_note || '',
         v.patch.service_url || '', v.patch.repo_url || '', v.patch.note || '', sortOrder, t]);
      addAudit(admin.id, 'mes_app_created', 'mes_app', id, { name: v.patch.name });
      return json(res, 201, { ok: true, app: MES.rowToApp(q1('SELECT * FROM mes_apps WHERE id = ?', [id])) });
    }
    if ((m = p.match(/^\/api\/admin\/mes\/apps\/([^/]+)$/)) && method === 'PUT') {
      const id = decodeURIComponent(m[1]);
      const existing = q1('SELECT * FROM mes_apps WHERE id = ?', [id]);
      if (!existing) return json(res, 404, { error: 'not_found' });
      const b = await readJson(req);
      const v = MES.validateAppInput(b, { partial: true });
      if (v.errors.length) return json(res, 400, { error: 'invalid_field', field: v.errors[0].field, message: v.errors[0].message, errors: v.errors });
      const cols = ['name', 'category', 'version', 'platform', 'review_status', 'users_count', 'users_note', 'service_url', 'repo_url', 'note', 'sort_order'];
      const sets = []; const vals = [];
      cols.forEach((f) => {
        if (Object.prototype.hasOwnProperty.call(v.patch, f)) { sets.push(f + ' = ?'); vals.push(v.patch[f]); }
      });
      if (!sets.length) return json(res, 400, { error: 'no_fields', message: '수정할 항목이 없어요' });
      sets.push('updated_at = ?'); vals.push(now());
      vals.push(id);
      run('UPDATE mes_apps SET ' + sets.join(', ') + ' WHERE id = ?', vals);
      const fresh = q1('SELECT * FROM mes_apps WHERE id = ?', [id]);
      addAudit(admin.id, 'mes_app_updated', 'mes_app', id, { name: fresh.name, fields: Object.keys(v.patch) });
      return json(res, 200, { ok: true, app: MES.rowToApp(fresh) });
    }
    if ((m = p.match(/^\/api\/admin\/mes\/apps\/([^/]+)$/)) && method === 'DELETE') {
      const id = decodeURIComponent(m[1]);
      const existing = q1('SELECT * FROM mes_apps WHERE id = ?', [id]);
      if (!existing) return json(res, 404, { error: 'not_found' });
      run('DELETE FROM mes_apps WHERE id = ?', [id]);
      addAudit(admin.id, 'mes_app_deleted', 'mes_app', id, { name: existing.name });
      return json(res, 200, { ok: true, deleted: id });
    }

    /* ── 관리자: 🌐 브라우저 모니터 (홈서버 browser-agent 3006 프록시) ──
       · 브라우저는 127.0.0.1:3006 에 직접 닿지 않는다 — 서버 내부에서만 호출
       · BROWSER_AGENT_TOKEN 은 요청 헤더에만 쓰고 응답·로그에 남기지 않는다
       · browser-agent 장애·미설정은 전부 안전한 JSON(502/503)으로 돌려준다 */
    if (method === 'GET' && p === '/api/admin/browser/status') {
      const r = await browserMonitor.status();
      return json(res, r.httpStatus, r.body);
    }
    if (method === 'POST' && p === '/api/admin/browser/check-logins') {
      const r = await browserMonitor.checkLogins();
      return json(res, r.httpStatus, r.body);
    }
    if (method === 'POST' && p === '/api/admin/browser/screenshot') {
      const b = await readJson(req, 16 * 1024);
      const r = await browserMonitor.screenshot(b && b.tabId);
      return json(res, r.httpStatus, r.body);
    }
    if (method === 'POST' && p === '/api/admin/browser/tabs/close') {
      const b = await readJson(req, 16 * 1024);
      const title = b && typeof b.title === 'string' ? b.title : '';
      const r = await browserMonitor.closeTab(b && b.tabId, title);
      return json(res, r.httpStatus, r.body);
    }
    if (method === 'GET' && p === '/api/admin/browser/activity') {
      return json(res, 200, browserMonitor.activity());
    }

    return json(res, 404, { error: 'not_found' });
  }

  /* ── 공개 읽기 API (비로그인 게스트 둘러보기 허용) ──────────────────
     방 목록·방 메시지·동네 토크·동네 목록 조회만 세션 없이 허용한다.
     신고 목록·차단 목록·내 정보·관리자 API 등 개인/관리 데이터와 모든 쓰기는
     아래 requireAuth 구역에 그대로 둔다. */
  if (method === 'GET') {
    const opt = optionalUser(req, res);
    if (!opt) return;                       // 정지 회원 → 403
    const viewer = opt.user;                // null = 게스트
    const areaParam = url.searchParams.get('area');
    const viewerArea = (viewer && validArea(viewer.area_key)) ? viewer.area_key : '';
    let areaKey = validArea(areaParam) ? areaParam : (viewerArea || 'cheonan-seobuk');
    const qLoc = parseCoordsParams(url.searchParams);
    if (!areaParam && !viewerArea && qLoc) {
      // 게스트가 ?lat=&lng= 만 보내면 그 좌표 근처 동네를 자동으로 고른다
      const nearQ = nearestArea(qLoc.lat, qLoc.lng, GEO_FAST_RADIUS_M);
      if (nearQ) areaKey = nearQ.area.key;
    }
    const radiusParam = url.searchParams.get('radius') || '';
    const sortParam = url.searchParams.get('sort') || 'near';
    const loc = viewerLocFor(url, viewer, areaKey);
    const roomOptions = { radius: radiusParam, sort: sortParam };

    const genderFilter = parseGenderFilter(url);
    if (p === '/api/bootstrap') {
      const bootArea = validArea(areaParam) ? areaParam : areaKey;
      return json(res, 200, bootstrapPayload(viewer, bootArea, { loc: viewerLocFor(url, viewer, bootArea), radius: radiusParam, sort: sortParam, gender: genderFilter }));
    }
    if (p === '/api/rooms') {
      const baseRooms = filterRoomsByGender(livingRoomRows(areaKey, loc).map((r) => serializeRoom(r, viewer, loc)), genderFilter);
      const rooms = filterAndSortByDistance(baseRooms, roomOptions, 'lastTs');
      return json(res, 200, { rooms, online: onlineMap()[areaKey] || 0 });
    }
    if ((m = p.match(/^\/api\/areas\/([^/]+)\/rooms$/))) {
      const ak = decodeURIComponent(m[1]);
      if (!validArea(ak)) return json(res, 404, { error: 'not_found' });
      const akLoc = viewerLocFor(url, viewer, ak);
      const baseRooms = filterRoomsByGender(livingRoomRows(ak, akLoc).map((r) => serializeRoom(r, viewer, akLoc)), genderFilter);
      const rooms = filterAndSortByDistance(baseRooms, roomOptions, 'lastTs');
      return json(res, 200, { rooms, online: onlineMap()[ak] || 0 });
    }
    if ((m = p.match(/^\/api\/rooms\/([^/]+)$/))) {
      const row = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [decodeURIComponent(m[1])]);
      if (!row) return json(res, 404, { error: 'not_found' });
      return json(res, 200, { room: serializeRoom(row, viewer, roomViewerLoc(url, viewer, row, areaParam)) });
    }
    if ((m = p.match(/^\/api\/rooms\/([^/]+)\/messages$/))) {
      const row = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [decodeURIComponent(m[1])]);
      if (!row) return json(res, 404, { error: 'not_found' });
      return json(res, 200, { room: serializeRoom(row, viewer, roomViewerLoc(url, viewer, row, areaParam)), messages: visibleRoomMessages(row.id, viewer) });
    }
    if (p === '/api/talks') {
      const radius = url.searchParams.get('radius') || '';
      const tag = url.searchParams.get('tag') || '';
      const sort = url.searchParams.get('sort') || 'near';
      const talkHide = hiddenAuthorSet(viewer);
      const baseTalks = livingTalkRows(areaKey, loc)
        .filter((t) => !talkHide.has(t.user_id))
        .map((t) => serializeTalk(t, viewer, loc));
      let talks = filterAndSortByDistance(baseTalks, { radius, sort }, 'lastActivity');
      if (tag && tag !== '전체') talks = talks.filter((t) => (t.tags || []).indexOf(tag) !== -1);
      return json(res, 200, { talks });
    }
    if ((m = p.match(/^\/api\/talks\/([^/]+)$/))) {
      const row = q1('SELECT * FROM talks WHERE id = ? AND deleted_at IS NULL AND hidden_at IS NULL', [decodeURIComponent(m[1])]);
      if (!row || hiddenAuthorSet(viewer).has(row.user_id)) return json(res, 404, { error: 'not_found' });
      return json(res, 200, { talk: serializeTalk(row, viewer, loc) });
    }
    if ((m = p.match(/^\/api\/talks\/([^/]+)\/comments$/))) {
      const row = q1('SELECT * FROM talks WHERE id = ? AND deleted_at IS NULL AND hidden_at IS NULL', [decodeURIComponent(m[1])]);
      if (!row || hiddenAuthorSet(viewer).has(row.user_id)) return json(res, 404, { error: 'not_found' });
      const talkHide = hiddenAuthorSet(viewer);
      const comments = q('SELECT * FROM talk_comments WHERE talk_id = ? AND deleted_at IS NULL AND hidden_at IS NULL ORDER BY ts ASC', [row.id])
        .filter((c) => !c.user_id || !talkHide.has(c.user_id))
        .map((c) => serializeTalkComment(c, viewer));
      return json(res, 200, { comments });
    }
  }

  /* ── 가입(온보딩) 저장 — 로그인만 했고 onboarded_at 이 아직 NULL 인 회원도 호출 가능 ──
     requireAuth 보다 먼저 처리해야 신규 Google 회원이 409 profile_required 에 갇히지 않는다. */
  if (method === 'PUT' && p === '/api/profile') {
    const loginUser = requireLogin(req, res);
    if (!loginUser) return;
    return updateProfileRoute(req, res, loginUser);
  }

  /* ── 회원 API (requireAuth: 로그인 + 가입 완료 + 정지 아님) ── */
  const user = requireAuth(req, res);
  if (!user) return;

  /* ── 포인트 (payment_enabled = 0 이면 포인트 기능 전체가 꺼진 상태) ── */
  if (method === 'GET' && p === '/api/points/me') {
    return json(res, 200, pointsMePayload(user));
  }
  if (method === 'GET' && p === '/api/points/ledger') {
    const lim = Math.max(1, Math.min(100, Number(url.searchParams.get('limit')) || 30));
    const rows = q('SELECT * FROM point_ledger WHERE user_id = ? ORDER BY created_at DESC, id DESC LIMIT ?', [user.id, lim]);
    return json(res, 200, { ledger: rows.map(serializeLedgerRow) });
  }
  if (method === 'POST' && p === '/api/points/checkin') {
    const s = getPointSettings();
    if (!s.payment_enabled) return json(res, 403, POINTS_DISABLED_BODY);
    if (!s.checkin_enabled) return json(res, 403, { error: 'checkin_disabled', message: '출석체크 보상이 비활성 상태입니다.' });
    const u = q1('SELECT id, points, last_checkin_date FROM users WHERE id = ?', [user.id]);
    const today = POINTS.kstDateStr(now());
    if (u && u.last_checkin_date === today) {
      return json(res, 409, { error: 'already_checked_in', message: '오늘은 이미 출석체크했어요', checkedInToday: true, points: Math.max(0, Number(u.points) || 0), date: today });
    }
    // KST 날짜 기준 1일 1회 — 조건부 UPDATE 가 실제로 반영된 경우에만 지급한다
    const changed = runChanges("UPDATE users SET last_checkin_date = ? WHERE id = ? AND (last_checkin_date IS NULL OR last_checkin_date != ?)", [today, user.id, today]);
    if (!changed) {
      return json(res, 409, { error: 'already_checked_in', message: '오늘은 이미 출석체크했어요', checkedInToday: true, points: pointBalanceOf(user.id), date: today });
    }
    const reward = Math.max(0, s.checkin_reward_points);
    let g = { points: pointBalanceOf(user.id), delta: 0 };
    if (reward > 0) {
      g = grantPoints(user.id, reward, 'checkin', '출석체크 보상', null, today);
      notifyPointsUpdated(user.id, { points: g.points, delta: g.delta, type: 'checkin' });
    }
    return json(res, 200, { ok: true, awarded: reward, points: g.points, checkedInToday: true, date: today });
  }
  /* 토스페이먼츠 결제 사전 준비 — 주문을 만들고 결제창에 필요한 값을 돌려준다 */
  if (method === 'POST' && p === '/api/points/charge/prepare') {
    const s = getPointSettings();
    if (!s.payment_enabled) return json(res, 403, POINTS_DISABLED_BODY);
    const secret = decryptSecret(s.toss_secret_key);
    if (!s.toss_client_key || !secret) return json(res, 503, { error: 'toss_not_configured', message: '토스 결제 키가 아직 설정되지 않았어요' });
    const b = await readJson(req);
    const amount = Number(b.amount);
    if (!isFinite(amount) || Math.round(amount) !== amount || amount < 100 || amount > 10000000) {
      return json(res, 400, { error: 'invalid_amount', message: '충전 금액은 100원 이상 10,000,000원 이하로 입력해 주세요' });
    }
    const points = POINTS.calcChargePoints(amount, s.points_per_krw);
    if (!(points > 0)) return json(res, 400, { error: 'invalid_amount', message: '지급 포인트가 0이에요 · 포인트 지급 비율을 확인해 주세요' });
    const orderId = 'DT' + Date.now().toString(36).toUpperCase() + crypto.randomBytes(4).toString('hex').toUpperCase();
    const t = now();
    run('INSERT INTO point_payments(order_id, user_id, payment_key, amount, points, status, provider, raw_status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      [orderId, user.id, null, amount, points, 'ready', 'toss:' + (s.toss_mode === 'live' ? 'live' : 'sandbox'), null, t, t]);
    return json(res, 200, {
      ok: true, orderId, orderName: '동네톡 포인트 ' + points + 'P', amount, points,
      pointsPerKrw: s.points_per_krw, clientKey: s.toss_client_key, tossMode: s.toss_mode === 'live' ? 'live' : 'sandbox'
    });
  }
  /* 토스페이먼츠 결제 승인 — 금액 검증 후 정확한 포인트만 적립, order_id 기준 멱등 */
  if (method === 'POST' && p === '/api/points/charge/confirm') {
    const s = getPointSettings();
    if (!s.payment_enabled) return json(res, 403, POINTS_DISABLED_BODY);
    const secret = decryptSecret(s.toss_secret_key);
    if (!s.toss_client_key || !secret) return json(res, 503, { error: 'toss_not_configured', message: '토스 결제 키가 아직 설정되지 않았어요' });
    const b = await readJson(req);
    const paymentKey = String(b.paymentKey || '').trim().slice(0, 300);
    const orderId = String(b.orderId || '').trim().slice(0, 80);
    const amount = Number(b.amount);
    if (!paymentKey || !orderId || !isFinite(amount)) return json(res, 400, { error: 'missing_params', message: '결제 승인에 필요한 값이 빠져 있어요' });
    let pay = q1('SELECT * FROM point_payments WHERE order_id = ?', [orderId]);
    if (!pay || pay.user_id !== user.id) return json(res, 404, { error: 'order_not_found' });
    if (pay.status === 'confirmed') {
      return json(res, 200, { ok: true, alreadyConfirmed: true, orderId, credited: 0, points: pointBalanceOf(user.id), payment: publicPaymentView(pay) });
    }
    if (Math.round(amount) !== Number(pay.amount)) {
      if (pay.status === 'ready') run("UPDATE point_payments SET status = 'failed', raw_status = ?, updated_at = ? WHERE order_id = ? AND status = 'ready'", ['amount_mismatch', now(), orderId]);
      return json(res, 400, { error: 'amount_mismatch', message: '결제 금액이 주문 금액과 달라요' });
    }
    const t = now();
    // 동시 승인 요청 방지 — ready(또는 오래된 processing·failed) 를 processing 으로 선점한 요청만 토스에 승인 요청
    const claimed = runChanges("UPDATE point_payments SET status = 'processing', payment_key = ?, updated_at = ? WHERE order_id = ? AND (status = 'ready' OR status = 'failed' OR (status = 'processing' AND updated_at < ?))", [paymentKey, t, orderId, t - 120000]);
    if (!claimed) {
      pay = q1('SELECT * FROM point_payments WHERE order_id = ?', [orderId]);
      if (pay && pay.status === 'confirmed') {
        return json(res, 200, { ok: true, alreadyConfirmed: true, orderId, credited: 0, points: pointBalanceOf(user.id), payment: publicPaymentView(pay) });
      }
      return json(res, 409, { error: 'payment_pending', message: '결제 승인 처리 중이에요 · 잠시 후 다시 확인해 주세요' });
    }
    const auth = 'Basic ' + Buffer.from(secret + ':').toString('base64');
    let r;
    try {
      r = await httpsRequestJson(TOSS_PAYMENTS_API_BASE + '/v1/payments/confirm', {
        method: 'POST',
        headers: { Authorization: auth, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ orderId, paymentKey, amount: Number(pay.amount) })
      });
    } catch (e) {
      run("UPDATE point_payments SET status = 'failed', raw_status = ?, updated_at = ? WHERE order_id = ? AND status = 'processing'", ['network_error', now(), orderId]);
      return json(res, 502, { error: 'toss_unreachable', message: '토스 결제 승인 서버에 연결하지 못했어요 · 잠시 후 다시 시도해 주세요' });
    }
    const j = r.body || {};
    const rawStatus = String(j.status || (j.code ? ('error:' + j.code) : ('http_' + r.status))).slice(0, 80);
    if (r.status < 200 || r.status >= 300 || j.status !== 'DONE') {
      run("UPDATE point_payments SET status = 'failed', raw_status = ?, updated_at = ? WHERE order_id = ? AND status = 'processing'", [rawStatus, now(), orderId]);
      return json(res, 402, { error: 'payment_failed', message: j.message || '결제 승인에 실패했어요', code: j.code || null, status: rawStatus });
    }
    if (j.totalAmount !== undefined && Number(j.totalAmount) !== Number(pay.amount)) {
      run("UPDATE point_payments SET status = 'failed', raw_status = 'amount_mismatch', updated_at = ? WHERE order_id = ? AND status = 'processing'", [now(), orderId]);
      return json(res, 400, { error: 'amount_mismatch', message: '승인된 결제 금액이 주문 금액과 달라요' });
    }
    const done = runChanges("UPDATE point_payments SET status = 'confirmed', payment_key = ?, raw_status = ?, updated_at = ? WHERE order_id = ? AND status = 'processing'", [paymentKey, rawStatus, now(), orderId]);
    if (!done) return json(res, 409, { error: 'payment_pending', message: '결제 승인 상태를 확인하지 못했어요 · 잠시 후 다시 확인해 주세요' });
    const credited = Math.max(0, Number(pay.points) || 0);
    const g = credited > 0
      ? grantPoints(pay.user_id, credited, 'charge', '포인트 충전 · ' + Number(pay.amount).toLocaleString('ko-KR') + '원 결제', null, orderId)
      : { points: pointBalanceOf(pay.user_id), delta: 0 };
    notifyPointsUpdated(pay.user_id, { points: g.points, delta: g.delta, type: 'charge' });
    pay = q1('SELECT * FROM point_payments WHERE order_id = ?', [orderId]);
    return json(res, 200, { ok: true, alreadyConfirmed: false, orderId, amount: Number(pay.amount), credited, points: g.points, payment: publicPaymentView(pay) });
  }

  /* ── 토크 피드 ── */
  if (method === 'POST' && p === '/api/talks') {
    const b = await readJson(req);
    const title = String(b.title || '').trim().slice(0, 40);
    const text = String(b.text || '').trim().slice(0, 160);
    const tags = cleanTags(b.tags);
    if (!text) return json(res, 400, { error: 'text_required' });
    if (!tags.length) return json(res, 400, { error: 'tags_required' });
    const chk = checkText(title + ' ' + text, 'talk', user);
    if (chk) return json(res, chk.status, chk.body);
    const areaKey = validArea(b.areaKey) ? b.areaKey : (validArea(user.area_key) ? user.area_key : 'cheonan-seobuk');
    const a = areaOf(areaKey);
    const pos = coordsForNewItem(b, a);
    const id = nid('tk');
    run('INSERT INTO talks(id, area_key, user_id, nick, title, body, tags, dong, d, ts, demo, lat, lng) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, areaKey, user.id, user.nickname, title, text, JSON.stringify(tags), a.dong, 0, now(), 0, pos.lat, pos.lng]);
    const row = q1('SELECT * FROM talks WHERE id = ?', [id]);
    broadcastTalkCreated(row);
    return json(res, 201, { talk: serializeTalk(row, user, responseLocFor(b, a)) });
  }
  if ((m = p.match(/^\/api\/talks\/([^/]+)\/comments$/)) && method === 'POST') {
    const talk = q1('SELECT * FROM talks WHERE id = ? AND deleted_at IS NULL', [decodeURIComponent(m[1])]);
    if (!talk) return json(res, 404, { error: 'not_found' });
    const b = await readJson(req);
    const text = String(b.text || '').trim().slice(0, 120);
    if (!text) return json(res, 400, { error: 'text_required' });
    const chk = checkText(text, 'talk_comment', user);
    if (chk) return json(res, chk.status, chk.body);
    const id = nid('tc');
    run('INSERT INTO talk_comments(id, talk_id, user_id, nick, body, ts, demo) VALUES (?,?,?,?,?,?,?)', [id, talk.id, user.id, user.nickname, text, now(), 0]);
    const cRow = q1('SELECT * FROM talk_comments WHERE id = ?', [id]);
    broadcastTalkComment(talk, cRow);
    if (talk.user_id && talk.user_id !== user.id) {
      const subs = q1('SELECT id FROM push_subscriptions WHERE user_id = ? LIMIT 1', [talk.user_id]);
      if (subs) {
        sendPushToUser(talk.user_id, {
          title: '동네톡 · 동네 토크 댓글', body: (user.nickname || '이웃') + ': ' + text.slice(0, 100),
          talkId: talk.id, roomId: '', url: './?talk=' + encodeURIComponent(talk.id)
        });
        addAudit(null, 'push_sent', 'talk', talk.id, { user_id: talk.user_id, status: 'sent' });
      }
    }
    return json(res, 201, { comment: serializeTalkComment(cRow, user) });
  }
  if ((m = p.match(/^\/api\/talks\/([^/]+)\/room$/)) && method === 'POST') {
    const talk = q1('SELECT * FROM talks WHERE id = ? AND deleted_at IS NULL', [decodeURIComponent(m[1])]);
    if (!talk) return json(res, 404, { error: 'not_found' });
    const link = q1('SELECT * FROM talk_rooms WHERE talk_id = ?', [talk.id]);
    if (link) {
      const existing = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [link.room_id]);
      if (existing && !existing.closed_at) return json(res, 200, { room: serializeRoom(existing, user), existing: true });
    }
    const tags = jparse(talk.tags, []);
    const title = String(talk.title || talk.body || '동네 이야기').slice(0, 30);
    const id = nid('r');
    const t = now();
    const talkPos = (isFinite(Number(talk.lat)) && isFinite(Number(talk.lng))) ? { lat: Number(talk.lat), lng: Number(talk.lng) } : (areaCenter(talk.area_key) || { lat: null, lng: null });
    run('INSERT INTO rooms(id, area_key, cat, title, intro, radius, d, dong, max_members, tags, owner_id, host_uid, host_nick, host_photo, demo, members_base, created_at, from_talk_id, lat, lng) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, talk.area_key, tagToCat(tags[0]), title, String(talk.body || '').slice(0, 60), 3000, 0, talk.dong || areaOf(talk.area_key).dong,
        null, JSON.stringify(tags), user.id, user.id, user.nickname, user.avatar_url || null, 0, 0, t, talk.id, talkPos.lat, talkPos.lng]);
    run('INSERT OR REPLACE INTO talk_rooms(talk_id, room_id) VALUES (?, ?)', [talk.id, id]);
    run('INSERT OR IGNORE INTO room_members(room_id, user_id, joined_at) VALUES (?, ?, ?)', [id, user.id, t]);
    addAudit(user.id, 'room_created', 'room', id, { title, dong: talk.dong || '' });
    const room = q1('SELECT * FROM rooms WHERE id = ?', [id]);
    const reward = afterRoomCreatedByUser(user.id, room, title);
    broadcastAreaRoomCreated(room, user.id);
    const talkRoomOut = { room: serializeRoom(room, user, areaCenter(talk.area_key)), existing: false };
    if (reward) talkRoomOut.reward = reward;
    return json(res, 201, talkRoomOut);
  }
  // 내 토크 댓글 삭제
  if ((m = p.match(/^\/api\/talks\/([^/]+)\/comments\/([^/]+)$/)) && method === 'DELETE') {
    const tid = decodeURIComponent(m[1]), cid = decodeURIComponent(m[2]);
    const c = q1('SELECT * FROM talk_comments WHERE id = ? AND talk_id = ? AND deleted_at IS NULL', [cid, tid]);
    if (!c) return json(res, 404, { error: 'not_found' });
    if (c.user_id !== user.id) return json(res, 403, { error: 'forbidden' });
    run('UPDATE talk_comments SET deleted_at = ? WHERE id = ?', [now(), c.id]);
    broadcastAll({ type: 'talk_comment_deleted', talkId: tid, commentId: c.id });
    return json(res, 200, { ok: true });
  }
  // 내 토크 삭제
  if ((m = p.match(/^\/api\/talks\/([^/]+)$/)) && method === 'DELETE') {
    const tk = q1('SELECT * FROM talks WHERE id = ? AND deleted_at IS NULL', [decodeURIComponent(m[1])]);
    if (!tk) return json(res, 404, { error: 'not_found' });
    if (tk.user_id !== user.id) return json(res, 403, { error: 'forbidden' });
    run('UPDATE talks SET deleted_at = ? WHERE id = ?', [now(), tk.id]);
    addAudit(user.id, 'talk_deleted', 'talk', tk.id, { title: tk.title || '' });
    broadcastAll({ type: 'talk_deleted', talkId: tk.id, areaKey: tk.area_key });
    return json(res, 200, { ok: true });
  }

  /* ── 방 ── */
  if (method === 'POST' && p === '/api/rooms') {
    const b = await readJson(req);
    const title = String(b.title || '').trim().slice(0, 40);
    if (!title) return json(res, 400, { error: 'title_required' });
    const intro = String(b.intro || '').trim().slice(0, 60);
    // 방 이름·소개도 UGC 이므로 금칙어·사기·외부 링크 유도 검사를 적용한다
    const roomChk = checkText(title + ' ' + intro, 'room', user);
    if (roomChk) return json(res, roomChk.status, roomChk.body);
    const cat = CATS.indexOf(b.cat) !== -1 ? b.cat : '동네수다';
    const areaKey = validArea(b.areaKey) ? b.areaKey : (validArea(user.area_key) ? user.area_key : 'cheonan-seobuk');
    const a = areaOf(areaKey);
    let maxMembers = null;
    if (b.maxMembers !== null && b.maxMembers !== undefined && b.maxMembers !== '') {
      const n = Number(b.maxMembers);
      if (Math.round(n) === n && n >= 2 && n <= 100) maxMembers = n;
    }
    const radius = [1000, 3000, 5000].indexOf(Number(b.radius)) !== -1 ? Number(b.radius) : 1000;
    let tags = cleanTags(b.tags);
    if (!tags.length) tags = (SEEDS.CAT_TAGS[cat] || []).slice();
    const pos = coordsForNewItem(b, a);
    const id = nid('r');
    const t = now();
    run('INSERT INTO rooms(id, area_key, cat, title, intro, radius, d, dong, max_members, tags, owner_id, host_uid, host_nick, host_photo, demo, members_base, created_at, lat, lng) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [id, areaKey, cat, title, String(b.intro || '').trim().slice(0, 60), radius, 0, a.dong, maxMembers, JSON.stringify(tags),
        user.id, user.id, user.nickname, user.avatar_url || null, 0, 0, t, pos.lat, pos.lng]);
    run('INSERT OR IGNORE INTO room_members(room_id, user_id, joined_at) VALUES (?, ?, ?)', [id, user.id, t]);
    addAudit(user.id, 'room_created', 'room', id, { title, dong: a.dong });
    const room = q1('SELECT * FROM rooms WHERE id = ?', [id]);
    // 방금 만든 방으로 입장 세션을 옮기고(입장료 없음), 과금 ON 이면 방 만들기 보상을 지급한다
    const reward = afterRoomCreatedByUser(user.id, room, title);
    broadcastAreaRoomCreated(room, user.id);
    const createdOut = { room: serializeRoom(room, user, responseLocFor(b, a)) };
    if (reward) createdOut.reward = reward;   // 과금 OFF 면 reward 필드 자체를 넣지 않는다
    return json(res, 201, createdOut);
  }
  /* 방 입장 — /join(기존) 과 /enter(포인트 입장)는 같은 처리다.
     가입(멤버십)과 별개로 enterRoomForUser 가 과금 ON 일 때만 입장료를 차감한다.
     과금 OFF: 완전 무료(포인트·원장 건드리지 않음) · ON: 같은 방 복귀 무료, 새 방/전환은 차감 */
  if ((m = p.match(/^\/api\/rooms\/([^/]+)\/(?:join|enter)$/)) && method === 'POST') {
    const row = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [decodeURIComponent(m[1])]);
    if (!row) return json(res, 404, { error: 'not_found' });
    if (row.closed_at) return json(res, 409, { error: 'room_closed' });
    // 방장이 내보낸(강퇴) 사용자는 다시 들어올 수 없다
    if (q1('SELECT 1 AS x FROM room_kicks WHERE room_id = ? AND user_id = ?', [row.id, user.id])) return json(res, 403, { error: 'kicked_from_room' });
    const alreadyMember = isRoomMember(row.id, user.id);
    if (!alreadyMember) {
      const members = (Number(row.members_base) || 0) + countRoomMembers(row.id);
      if (row.max_members && members >= row.max_members) {
        broadcastRoomUpdate(row);
        return json(res, 409, { error: 'room_full' });
      }
    }
    const entry = enterRoomForUser(user.id, row);
    if (entry.error) return json(res, entry.error, entry.body);
    if (!alreadyMember) {
      run('INSERT OR IGNORE INTO room_members(room_id, user_id, joined_at) VALUES (?, ?, ?)', [row.id, user.id, now()]);
      broadcastRoomUpdate(row);
    }
    if (entry.charged) notifyPointsUpdated(user.id, { points: entry.points, delta: entry.delta, type: 'room_entry', roomId: row.id });
    return json(res, 200, {
      ok: true, room: serializeRoom(row, user),
      entry: { charged: !!entry.charged, cost: entry.cost || 0, free: !!entry.free, sameRoom: !!entry.sameRoom, points: entry.points, balanceBefore: entry.balanceBefore }
    });
  }
  if ((m = p.match(/^\/api\/rooms\/([^/]+)\/leave$/)) && method === 'POST') {
    const row = q1('SELECT * FROM rooms WHERE id = ?', [decodeURIComponent(m[1])]);
    if (!row) return json(res, 404, { error: 'not_found' });
    run('DELETE FROM room_members WHERE room_id = ? AND user_id = ?', [row.id, user.id]);
    // 명시적으로 방을 나가면 입장 세션 종료 — 다음 입장(과금 ON)에는 다시 차감된다
    run('UPDATE users SET active_room_id = NULL WHERE id = ? AND active_room_id = ?', [user.id, row.id]);
    broadcastRoomUpdate(row);
    return json(res, 200, { ok: true, room: serializeRoom(row, user) });
  }
  if ((m = p.match(/^\/api\/rooms\/([^/]+)\/upload$/)) && method === 'POST') {
    return roomUpload(req, res, decodeURIComponent(m[1]), user);
  }
  if ((m = p.match(/^\/api\/rooms\/([^/]+)\/messages$/)) && method === 'POST') {
    const row = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [decodeURIComponent(m[1])]);
    if (!row) return json(res, 404, { error: 'not_found' });
    if (row.closed_at) return json(res, 409, { error: 'room_closed' });
    if (!isRoomMember(row.id, user.id)) return json(res, 403, { error: 'not_joined' });
    const b = await readJson(req);
    /* 이모티콘(스티커) 메시지 — msg_type='emoticon' · 허용 목록 id 또는 단일 이모지+짧은 문구만 */
    const msgTypeIn = String(b.msg_type || b.msgType || b.type || '').toLowerCase();
    if (msgTypeIn === 'emoticon') {
      const em = parseEmoticonInput(b, user);
      if (!em.ok) return json(res, em.status, em.body);
      const id = nid('m');
      run('INSERT INTO messages(id, room_id, user_id, nick, body, img, ts, demo, msg_type) VALUES (?,?,?,?,?,?,?,?,?)',
        [id, row.id, user.id, user.nickname, em.body, null, nextRoomMessageTs(row.id), 0, 'emoticon']);
      const mRow = q1('SELECT * FROM messages WHERE id = ?', [id]);
      broadcastRoomMessage(row.id, mRow);
      broadcastRoomActivity(row, mRow);
      notifyRoomMessage(row, mRow, user);
      return json(res, 201, { message: serializeMessage(mRow, user) });
    }
    const text = String(b.text || '').trim().slice(0, 1000);
    let img = null;
    if (typeof b.img === 'string' && b.img.indexOf('data:image/') === 0 && b.img.length < 1200000) img = b.img;
    if (!text && !img) return json(res, 400, { error: 'empty_message' });
    if (text) {
      const chk = checkText(text, 'room_message', user);
      if (chk) return json(res, chk.status, chk.body);
    }
    const id = nid('m');
    run('INSERT INTO messages(id, room_id, user_id, nick, body, img, ts, demo) VALUES (?,?,?,?,?,?,?,?)',
      [id, row.id, user.id, user.nickname, text, img, nextRoomMessageTs(row.id), 0]);
    const mRow = q1('SELECT * FROM messages WHERE id = ?', [id]);
    broadcastRoomMessage(row.id, mRow);
    broadcastRoomActivity(row, mRow);
    notifyRoomMessage(row, mRow, user);
    return json(res, 201, { message: serializeMessage(mRow, user) });
  }
  if ((m = p.match(/^\/api\/rooms\/([^/]+)\/messages\/([^/]+)$/)) && method === 'DELETE') {
    const roomId = decodeURIComponent(m[1]), mid = decodeURIComponent(m[2]);
    const row = q1('SELECT * FROM messages WHERE id = ? AND room_id = ? AND deleted_at IS NULL', [mid, roomId]);
    if (!row) return json(res, 404, { error: 'not_found' });
    if (row.user_id !== user.id) return json(res, 403, { error: 'forbidden' });
    run('UPDATE messages SET deleted_at = ? WHERE id = ?', [now(), mid]);
    broadcastAll({ type: 'message_deleted', roomId, messageId: mid });
    return json(res, 200, { ok: true });
  }
  if ((m = p.match(/^\/api\/rooms\/([^/]+)\/kick$/)) && method === 'POST') {
    const row = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [decodeURIComponent(m[1])]);
    if (!row) return json(res, 404, { error: 'not_found' });
    if (row.owner_id !== user.id) return json(res, 403, { error: 'forbidden' });
    const b = await readJson(req);
    const target = String(b.uid || b.userId || '').trim();
    if (!target || target === user.id) return json(res, 400, { error: 'bad_target' });
    run('INSERT OR IGNORE INTO room_kicks(room_id, user_id, by_user, created_at) VALUES (?, ?, ?, ?)', [row.id, target, user.id, now()]);
    // 내보낸 사용자는 방 멤버에서도 빼서 다시 말할 수 없게 한다 (재입장도 join 에서 막힘)
    run('DELETE FROM room_members WHERE room_id = ? AND user_id = ?', [row.id, target]);
    const tmsg = q1('SELECT nick FROM messages WHERE user_id = ? AND room_id = ? ORDER BY ts DESC LIMIT 1', [target, row.id]);
    broadcastAll({ type: 'user_kicked', roomId: row.id, userId: target, nick: b.nick || (tmsg ? tmsg.nick : '') });
    return json(res, 200, { ok: true });
  }
  if ((m = p.match(/^\/api\/rooms\/([^/]+)\/mute$/)) && (method === 'PUT' || method === 'POST')) {
    const rid = decodeURIComponent(m[1]);
    const b = await readJson(req);
    const muted = b.muted === true || b.muted === 'true' || b.muted === 1;
    if (muted) run('INSERT OR IGNORE INTO muted_rooms(user_id, room_id, created_at) VALUES (?, ?, ?)', [user.id, rid, now()]);
    else run('DELETE FROM muted_rooms WHERE user_id = ? AND room_id = ?', [user.id, rid]);
    return json(res, 200, { ok: true, muted });
  }
  if ((m = p.match(/^\/api\/rooms\/([^/]+)$/)) && method === 'DELETE') {
    const row = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [decodeURIComponent(m[1])]);
    if (!row) return json(res, 404, { error: 'not_found' });
    if (row.owner_id !== user.id) return json(res, 403, { error: 'forbidden' });
    run('UPDATE rooms SET deleted_at = ? WHERE id = ?', [now(), row.id]);
    removeRoomUploads(row.id);   // 방 주인이 지워도 첨부 파일이 남지 않게
    addAudit(user.id, 'room_deleted', 'room', row.id, { title: row.title });
    broadcastAll({ type: 'room_deleted', roomId: row.id });
    return json(res, 200, { ok: true });
  }

  /* ── 방 초대하기 (동네톡 이웃 초대) ───────────────────────────────
     · GET  /api/rooms/:id/invitable-users?q=  — 같은 생활권(15km) 또는 최근 대화한 이웃 중
            이미 방에 참여 중이거나 차단 관계인 유저를 뺀 닉네임 목록 (좌표·이메일 미노출)
     · POST /api/rooms/:id/invites  { toUserId } — 방 참여자(또는 방장)만 초대, 상대에게 WS room_invite
     · GET  /api/invites — 내게 온 pending 초대 목록
     · POST /api/invites/:inviteId/respond { action: accept | dismiss } — 본인 초대만 처리, accept 면 방 참여까지 */
  if ((m = p.match(/^\/api\/rooms\/([^/]+)\/invitable-users$/)) && method === 'GET') {
    const room = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [decodeURIComponent(m[1])]);
    if (!room) return json(res, 404, { error: 'not_found' });
    if (!isRoomMember(room.id, user.id) && room.owner_id !== user.id) return json(res, 403, { error: 'not_room_member' });
    const qs = String(url.searchParams.get('q') || '').trim().toLowerCase().slice(0, 30);
    // 제외 대상: 나 · 이미 방 참여자 · 이 방에서 강퇴된 사람 · 쌍방 차단 · 정지/미가입 회원
    const excluded = new Set([user.id]);
    q('SELECT user_id AS x FROM room_members WHERE room_id = ?', [room.id]).forEach((r) => excluded.add(r.x));
    q('SELECT user_id AS x FROM room_kicks WHERE room_id = ?', [room.id]).forEach((r) => excluded.add(r.x));
    q('SELECT blocked_user_id AS x FROM blocks WHERE user_id = ?', [user.id]).forEach((r) => excluded.add(r.x));
    q('SELECT user_id AS x FROM blocks WHERE blocked_user_id = ?', [user.id]).forEach((r) => excluded.add(r.x));
    q("SELECT id AS x FROM users WHERE status != 'active' OR onboarded_at IS NULL").forEach((r) => excluded.add(r.x));
    // 최근 대화했던 이웃 — 나와 같은 방에 참여한 적이 있는 사용자
    const talked = new Set();
    q('SELECT DISTINCT m2.user_id AS x FROM room_members m1 JOIN room_members m2 ON m1.room_id = m2.room_id WHERE m1.user_id = ?', [user.id])
      .forEach((r) => talked.add(r.x));
    const ref = (room.lat !== null && room.lng !== null && isFinite(Number(room.lat)) && isFinite(Number(room.lng)))
      ? { lat: Number(room.lat), lng: Number(room.lng) } : areaCenter(room.area_key);
    const pendingSet = new Set(q("SELECT to_user_id AS x FROM room_invites WHERE room_id = ? AND status = 'pending'", [room.id]).map((r) => r.x));
    const out = [];
    q("SELECT id, nickname, avatar_url, area_key FROM users WHERE status = 'active' AND onboarded_at IS NOT NULL AND id != ?", [user.id]).forEach((u) => {
      if (excluded.has(u.id)) return;
      if (qs && String(u.nickname || '').toLowerCase().indexOf(qs) === -1) return;
      const uc = u.area_key && validArea(u.area_key) ? areaCenter(u.area_key) : null;
      let living = u.area_key === room.area_key;
      if (!living && ref && uc) living = haversineM(ref.lat, ref.lng, uc.lat, uc.lng) <= LIVING_AREA_RADIUS_M;
      const talkedWith = talked.has(u.id);
      if (!living && !talkedWith) return;
      out.push({
        id: u.id, nick: u.nickname, avatar: u.avatar_url || null,
        areaName: areaShortLabel(u.area_key),
        relation: talkedWith ? 'talked' : 'neighbor',
        invited: pendingSet.has(u.id)
      });
    });
    out.sort((a, b) => (a.invited === b.invited ? 0 : (a.invited ? -1 : 1)) || String(a.nick).localeCompare(String(b.nick), 'ko'));
    return json(res, 200, { users: out.slice(0, 40) });
  }
  if ((m = p.match(/^\/api\/rooms\/([^/]+)\/invites$/)) && method === 'POST') {
    const room = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [decodeURIComponent(m[1])]);
    if (!room) return json(res, 404, { error: 'not_found' });
    if (!isRoomMember(room.id, user.id) && room.owner_id !== user.id) return json(res, 403, { error: 'not_room_member' });
    if (room.closed_at) return json(res, 409, { error: 'room_closed' });
    const b = await readJson(req);
    const toUserId = String(b.toUserId || b.userId || b.uid || '').trim();
    if (!toUserId) return json(res, 400, { error: 'to_user_required' });
    if (toUserId === user.id) return json(res, 400, { error: 'cannot_invite_self' });
    const target = q1('SELECT * FROM users WHERE id = ?', [toUserId]);
    if (!target || target.status !== 'active' || !target.onboarded_at) return json(res, 404, { error: 'user_not_found' });
    if (isRoomMember(room.id, target.id)) return json(res, 409, { error: 'already_member' });
    if (q1('SELECT 1 AS x FROM room_kicks WHERE room_id = ? AND user_id = ?', [room.id, target.id])) return json(res, 403, { error: 'kicked_from_room' });
    const blockedEither = q1('SELECT 1 AS x FROM blocks WHERE (user_id = ? AND blocked_user_id = ?) OR (user_id = ? AND blocked_user_id = ?)',
      [user.id, target.id, target.id, user.id]);
    if (blockedEither) return json(res, 403, { error: 'blocked' });
    const existingPending = q1("SELECT * FROM room_invites WHERE room_id = ? AND to_user_id = ? AND status = 'pending' ORDER BY created_at DESC LIMIT 1", [room.id, target.id]);
    if (existingPending) return json(res, 200, { ok: true, duplicate: true, invite: serializeInvite(existingPending, room, user) });
    const curMembers = (Number(room.members_base) || 0) + countRoomMembers(room.id);
    if (room.max_members && curMembers >= room.max_members) return json(res, 409, { error: 'room_full' });
    const id = nid('ri');
    const t = now();
    run('INSERT INTO room_invites(id, room_id, from_user_id, to_user_id, status, created_at) VALUES (?,?,?,?,?,?)',
      [id, room.id, user.id, target.id, 'pending', t]);
    const inv = q1('SELECT * FROM room_invites WHERE id = ?', [id]);
    const payload = serializeInvite(inv, room, user);
    sendToUser(target.id, { type: 'room_invite', invite: payload });
    try {
      const ps = q1('SELECT id FROM push_subscriptions WHERE user_id = ? LIMIT 1', [target.id]);
      if (ps) {
        sendPushToUser(target.id, {
          title: '동네톡 · 방 초대',
          body: (user.nickname || '이웃') + '님이 「' + room.title + '」 방에 초대했어요',
          roomId: room.id, talkId: '', url: './?room=' + encodeURIComponent(room.id)
        }).then((pr) => addAudit(null, 'push_sent', 'room_invite', id, { user_id: target.id, status: 'sent:' + pr.sent }));
      }
    } catch (e) {}
    addAudit(user.id, 'room_invited', 'room', room.id, { to_user_id: target.id, to_nick: target.nickname, roomTitle: room.title });
    return json(res, 201, { ok: true, duplicate: false, invite: payload });
  }
  if (method === 'GET' && p === '/api/invites') {
    return json(res, 200, { invites: pendingInvitesFor(user.id) });
  }
  if ((m = p.match(/^\/api\/invites\/([^/]+)\/respond$/)) && method === 'POST') {
    const inv = q1('SELECT * FROM room_invites WHERE id = ?', [decodeURIComponent(m[1])]);
    if (!inv) return json(res, 404, { error: 'not_found' });
    if (inv.to_user_id !== user.id) return json(res, 403, { error: 'forbidden' });
    if (inv.status !== 'pending') return json(res, 409, { error: 'already_responded', status: inv.status });
    const b = await readJson(req);
    const action = String(b.action || '').trim();
    if (action !== 'accept' && action !== 'dismiss') return json(res, 400, { error: 'bad_action' });
    if (action === 'dismiss') {
      run("UPDATE room_invites SET status = 'dismissed', responded_at = ? WHERE id = ?", [now(), inv.id]);
      sendToUser(inv.from_user_id, { type: 'invite_responded', inviteId: inv.id, status: 'dismissed', roomId: inv.room_id, userId: user.id, nick: user.nickname });
      return json(res, 200, { ok: true, status: 'dismissed' });
    }
    const room = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [inv.room_id]);
    if (!room || room.closed_at) {
      run("UPDATE room_invites SET status = 'dismissed', responded_at = ? WHERE id = ?", [now(), inv.id]);
      return json(res, 409, { error: 'room_unavailable' });
    }
    if (q1('SELECT 1 AS x FROM room_kicks WHERE room_id = ? AND user_id = ?', [room.id, user.id])) return json(res, 403, { error: 'kicked_from_room' });
    if (!isRoomMember(room.id, user.id)) {
      const members = (Number(room.members_base) || 0) + countRoomMembers(room.id);
      if (room.max_members && members >= room.max_members) return json(res, 409, { error: 'room_full' });
    }
    // 초대 수락 = 그 방에 입장 — 과금 ON 이면 여기서 입장료를 검사·차감한다 (부족하면 수락 전 402)
    const invEntry = enterRoomForUser(user.id, room);
    if (invEntry.error) return json(res, invEntry.error, invEntry.body);
    if (!isRoomMember(room.id, user.id)) {
      run('INSERT OR IGNORE INTO room_members(room_id, user_id, joined_at) VALUES (?, ?, ?)', [room.id, user.id, now()]);
      broadcastRoomUpdate(room);
    }
    run("UPDATE room_invites SET status = 'accepted', responded_at = ? WHERE id = ?", [now(), inv.id]);
    sendToUser(inv.from_user_id, { type: 'invite_responded', inviteId: inv.id, status: 'accepted', roomId: room.id, userId: user.id, nick: user.nickname });
    if (invEntry.charged) notifyPointsUpdated(user.id, { points: invEntry.points, delta: invEntry.delta, type: 'room_entry', roomId: room.id });
    return json(res, 200, {
      ok: true, status: 'accepted', room: serializeRoom(room, user, areaCenter(room.area_key)),
      entry: { charged: !!invEntry.charged, cost: invEntry.cost || 0, free: !!invEntry.free, sameRoom: !!invEntry.sameRoom, points: invEntry.points, balanceBefore: invEntry.balanceBefore }
    });
  }

  /* ── 신고 · 차단 ── */
  if (method === 'POST' && p === '/api/reports') {
    const b = await readJson(req);
    const reason = String(b.reason || '').trim().slice(0, 60);
    if (!reason) return json(res, 400, { error: 'reason_required' });
    const msgId = b.messageId ? String(b.messageId) : null;
    const commentId = b.talkCommentId ? String(b.talkCommentId) : (b.commentId ? String(b.commentId) : null);
    const talkIdIn = b.talkId ? String(b.talkId) : null;
    const roomIdIn = b.roomId ? String(b.roomId) : null;

    let targetType = 'room', targetId = roomIdIn || null, targetUid = null, targetNick = '이웃';
    let roomId = null, roomTitle = '', talkId = null, talkCommentId = null, messageId = null;
    let msgText = '', ctx = [];

    if (msgId) {
      // 1) 채팅방 메시지 신고 (기존 기능)
      const msg = q1('SELECT * FROM messages WHERE id = ? AND deleted_at IS NULL', [msgId]);
      if (!msg) return json(res, 404, { error: 'target_not_found' });
      const rm = q1('SELECT * FROM rooms WHERE id = ?', [msg.room_id]);
      if (!rm) return json(res, 404, { error: 'target_not_found' });
      if (msg.user_id === user.id) return json(res, 400, { error: 'cannot_report_self' });
      targetType = 'message'; targetId = msg.id; messageId = msg.id;
      roomId = rm.id; roomTitle = rm.title;
      targetUid = msg.user_id; targetNick = msg.nick || '이웃';
      msgText = String(messagePreviewText(msg) || '').slice(0, 80);
      ctx = buildReportSnapshot(rm.id, msg.id, user);
    } else if (commentId) {
      // 2) 동네 토크 댓글 신고
      const c = q1('SELECT * FROM talk_comments WHERE id = ? AND deleted_at IS NULL AND hidden_at IS NULL', [commentId]);
      if (!c) return json(res, 404, { error: 'target_not_found' });
      const tk = q1('SELECT * FROM talks WHERE id = ? AND deleted_at IS NULL AND hidden_at IS NULL', [c.talk_id]);
      if (!tk) return json(res, 404, { error: 'target_not_found' });
      if (c.user_id === user.id) return json(res, 400, { error: 'cannot_report_self' });
      targetType = 'talk_comment'; targetId = c.id; talkId = tk.id; talkCommentId = c.id;
      roomTitle = '동네 토크 · ' + (tk.title || String(tk.body || '').slice(0, 20));
      targetUid = c.user_id || null; targetNick = c.nick || '이웃';
      msgText = String(c.body || '').slice(0, 80);
      ctx = buildTalkCommentSnapshot(tk.id, c.id, user);
    } else if (talkIdIn) {
      // 3) 동네 토크 글 신고
      const tk = q1('SELECT * FROM talks WHERE id = ? AND deleted_at IS NULL AND hidden_at IS NULL', [talkIdIn]);
      if (!tk) return json(res, 404, { error: 'target_not_found' });
      if (tk.user_id === user.id) return json(res, 400, { error: 'cannot_report_self' });
      targetType = 'talk'; targetId = tk.id; talkId = tk.id;
      roomTitle = '동네 토크 · ' + (tk.title || String(tk.body || '').slice(0, 20));
      targetUid = tk.user_id; targetNick = tk.nick || '이웃';
      msgText = String(tk.body || '').slice(0, 80);
      ctx = [{ id: tk.id, uid: tk.user_id === user.id ? 'me' : tk.user_id, nick: tk.nick || '이웃', text: String((tk.title ? tk.title + ' · ' : '') + (tk.body || '')).slice(0, 200), ts: tk.ts, mine: false, target: true }];
    } else if (roomIdIn) {
      // 4) 채팅방 자체 신고
      const rm = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL', [roomIdIn]);
      if (!rm) return json(res, 404, { error: 'target_not_found' });
      if (rm.owner_id && rm.owner_id === user.id) return json(res, 400, { error: 'cannot_report_self' });
      targetType = 'room'; targetId = rm.id; roomId = rm.id; roomTitle = rm.title;
      targetUid = b.targetUid ? String(b.targetUid) : (rm.owner_id || null);
      targetNick = b.targetNick ? String(b.targetNick) : (rm.host_nick || '이웃');
      msgText = String(b.msgText || '').slice(0, 80);
      ctx = buildReportSnapshot(rm.id, null, user);
    } else {
      return json(res, 400, { error: 'target_required' });
    }

    // 같은 대상에 대한 대기 중 신고가 이미 있으면 중복 접수하지 않는다
    const dup = q("SELECT * FROM reports WHERE reporter_id = ? AND status != 'resolved'", [user.id]).find((x) => {
      if (targetType === 'message') return x.message_id === messageId;
      if (targetType === 'talk_comment') return x.talk_comment_id === talkCommentId;
      if (targetType === 'talk') return x.talk_id === talkId && !x.talk_comment_id;
      return x.room_id === roomId && !x.message_id && !x.talk_id;
    });
    if (dup) return json(res, 409, { error: 'already_reported', report: serializeReport(dup, user) });

    const rid = nid('rep');
    run('INSERT INTO reports(id, reporter_id, target_uid, target_nick, message_id, room_id, room_title, reason, msg_text, context_msgs, status, created_at, target_type, talk_id, talk_comment_id) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      [rid, user.id, targetUid, targetNick, messageId, roomId, roomTitle, reason, msgText, JSON.stringify(ctx), 'pending', now(), targetType, talkId, talkCommentId]);
    addAudit(user.id, 'report_created', 'report', rid, { reason, nick: targetNick, roomTitle, targetType });
    return json(res, 201, { report: serializeReport(q1('SELECT * FROM reports WHERE id = ?', [rid]), user) });
  }
  if (method === 'GET' && p === '/api/reports/mine') {
    const reports = q('SELECT * FROM reports WHERE reporter_id = ? ORDER BY created_at DESC', [user.id]).map((r) => serializeReport(r, user));
    return json(res, 200, { reports });
  }
  if (method === 'POST' && p === '/api/blocks') {
    const b = await readJson(req);
    const uid = String(b.uid || '').trim();
    if (!uid || uid === user.id || uid === 'me') return json(res, 400, { error: 'bad_target' });
    const nick = String(b.nick || '이웃').slice(0, 20);
    run('INSERT INTO blocks(user_id, blocked_user_id, blocked_nick, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, blocked_user_id) DO UPDATE SET blocked_nick = excluded.blocked_nick',
      [user.id, uid, nick, now()]);
    addAudit(user.id, 'user_blocked', 'user', uid, { nick });
    return json(res, 200, { ok: true });
  }
  if ((m = p.match(/^\/api\/blocks\/([^/]+)\/delete$/)) && method === 'POST') {
    run('DELETE FROM blocks WHERE user_id = ? AND blocked_user_id = ?', [user.id, decodeURIComponent(m[1])]);
    return json(res, 200, { ok: true });
  }
  if ((m = p.match(/^\/api\/blocks\/([^/]+)$/)) && method === 'DELETE') {
    run('DELETE FROM blocks WHERE user_id = ? AND blocked_user_id = ?', [user.id, decodeURIComponent(m[1])]);
    return json(res, 200, { ok: true });
  }

  /* ── 푸시 구독 ── */
  if (method === 'POST' && p === '/api/push/subscribe') {
    const b = await readJson(req);
    const sub = (b.subscription && typeof b.subscription === 'object') ? b.subscription : b;
    const keys = sub.keys || {};
    const endpoint = String(sub.endpoint || b.endpoint || '');
    const p256dh = String(keys.p256dh || b.p256dh || '');
    const auth = String(keys.auth || b.auth || '');
    if (!endpoint || !p256dh || !auth) return json(res, 400, { error: 'bad_subscription' });
    const ua = String(b.user_agent || req.headers['user-agent'] || '').slice(0, 300);
    const existing = q1('SELECT * FROM push_subscriptions WHERE endpoint = ?', [endpoint]);
    if (existing) {
      run('UPDATE push_subscriptions SET user_id = ?, p256dh = ?, auth = ?, user_agent = ?, last_seen_at = ?, failed_count = 0 WHERE id = ?', [user.id, p256dh, auth, ua, now(), existing.id]);
      return json(res, 200, { ok: true, id: existing.id });
    }
    run('INSERT INTO push_subscriptions(user_id, endpoint, p256dh, auth, user_agent, created_at, last_seen_at) VALUES (?,?,?,?,?,?,?)', [user.id, endpoint, p256dh, auth, ua, now(), now()]);
    return json(res, 201, { ok: true, id: lastId() });
  }
  if (method === 'DELETE' && p === '/api/push/subscribe') {
    let endpoint = url.searchParams.get('endpoint') || '';
    if (!endpoint) { const b = await readJson(req); endpoint = String(b.endpoint || ''); }
    if (endpoint) run('DELETE FROM push_subscriptions WHERE endpoint = ? AND user_id = ?', [endpoint, user.id]);
    return json(res, 200, { ok: true });
  }
  if (method === 'POST' && p === '/api/push/test') {
    const subs = q('SELECT id FROM push_subscriptions WHERE user_id = ?', [user.id]);
    if (!subs.length) return json(res, 200, { ok: true, sent: 0, subscriptions: 0 });
    const r = await sendPushToUser(user.id, { title: '동네톡', body: '답장·댓글 알림 테스트예요', roomId: '', talkId: '', url: './' });
    addAudit(null, 'push_sent', 'user', user.id, { status: 'test:' + r.sent });
    return json(res, 200, { ok: true, sent: r.sent, subscriptions: subs.length });
  }

  return json(res, 404, { error: 'not_found' });
}

/* ── 동적 Open Graph(OG) — 카톡·SNS 링크 미리보기 ──────────────────
   GET / 또는 /index.html 에 ?room=<방ID> 가 있으면 그 방의 이름·동네·인원을
   meta 태그에 동적으로 넣는다. 방 이름·동네는 반드시 HTML 이스케이프해 XSS 를 막고,
   내부 좌표(lat/lng)는 절대 넣지 않는다. 없는·숨긴·삭제된 방은 기본 동네톡 OG 로 폴백. */
function ogForRoomId(roomIdRaw) {
  const roomId = String(roomIdRaw || '').trim().slice(0, 80);
  if (!roomId) return OG_DEFAULT;
  const row = q1('SELECT * FROM rooms WHERE id = ? AND deleted_at IS NULL AND closed_at IS NULL', [roomId]);
  if (!row) return OG_DEFAULT;
  const areaText = areaDisplayLabel(row.area_key, row.dong);
  const members = (Number(row.members_base) || 0) + countRoomMembers(row.id);
  return {
    title: '[동네톡] ' + String(row.title || ''),
    description: areaText + ' · ' + members + '명 참여 중 · 지금 눌러서 바로 입장하세요',
    url: PUBLIC_ORIGIN + '/?area=' + encodeURIComponent(row.area_key) + '&room=' + encodeURIComponent(row.id),
    image: OG_IMAGE_URL
  };
}
function replaceMetaTag(html, attr, key, content) {
  const escKey = String(key).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('<meta\\s+[^>]*' + attr + '="' + escKey + '"[^>]*>', 'i');
  const tag = '<meta ' + attr + '="' + key + '" content="' + escHtml(content) + '">';
  if (re.test(html)) return html.replace(re, () => tag);
  return html.replace('</head>', () => tag + '\n</head>');
}
function injectOgMeta(html, og) {
  let out = html;
  out = replaceMetaTag(out, 'property', 'og:title', og.title);
  out = replaceMetaTag(out, 'property', 'og:description', og.description);
  out = replaceMetaTag(out, 'property', 'og:url', og.url);
  out = replaceMetaTag(out, 'property', 'og:image', og.image);
  out = replaceMetaTag(out, 'name', 'twitter:card', 'summary_large_image');
  out = replaceMetaTag(out, 'name', 'twitter:title', og.title);
  out = replaceMetaTag(out, 'name', 'twitter:description', og.description);
  out = out.replace(/<title>[\s\S]*?<\/title>/i, () => '<title>' + escHtml(og.title) + '</title>');
  return out;
}

/* ── 정적 파일 ───────────────────────────────────────────────────── */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2'
};
function serveStatic(req, res, pathname, searchParams) {
  let p = pathname;
  if (p === '/' || p === '') p = '/index.html';
  if (p === '/admin') p = '/admin.html';
  let decoded;
  try { decoded = decodeURIComponent(p); } catch (e) { decoded = '/'; }
  const rel = path.normalize(decoded).replace(/^([/\\]|\.\.[/\\])+/, '');
  const file = path.join(PUBLIC_DIR, rel);
  if (file.indexOf(PUBLIC_DIR) !== 0) { res.writeHead(403); res.end('forbidden'); return; }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const noCache = ext === '.html' || ext === '.js' || ext === '.css' || ext === '.webmanifest' || rel === 'sw.js' || rel === 'manifest.webmanifest';
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin'
    };
    if (noCache) {
      // 브라우저·서비스워커·Cloudflare Edge 캐시 어디에도 옛 HTML/JS/CSS가 남지 않게 함
      headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0';
      headers['Pragma'] = 'no-cache';
      headers['Expires'] = '0';
      headers['CDN-Cache-Control'] = 'no-store';
      headers['Cloudflare-CDN-Cache-Control'] = 'no-store';
      headers['Surrogate-Control'] = 'no-store';
    } else {
      headers['Cache-Control'] = 'public, max-age=3600';
    }
    if (rel === 'sw.js') headers['Service-Worker-Allowed'] = '/';
    let body = data;
    // index.html 요청에 ?room=<방ID> 가 있으면 방 정보로 동적 OG 메타태그를 채워 내려준다
    if (rel === 'index.html' && searchParams) {
      const roomId = searchParams.get('room');
      if (roomId) {
        try { body = Buffer.from(injectOgMeta(data.toString('utf8'), ogForRoomId(roomId)), 'utf8'); }
        catch (e) { body = data; }
      }
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end(); else res.end(body);
  });
}

/* ── Android APK 직접 다운로드 (GET·HEAD /download/dongnetalk.apk) ───── */
const APK_DOWNLOAD_PATH = '/download/dongnetalk.apk';
const APK_DOWNLOAD_FILE = path.join(PUBLIC_DIR, 'downloads', 'dongnetalk.apk');
const APK_DOWNLOAD_NAME = 'dongnetalk-v1.0.3.apk';
function serveApkDownload(req, res) {
  fs.stat(APK_DOWNLOAD_FILE, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('404 Not Found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Disposition': 'attachment; filename="' + APK_DOWNLOAD_NAME + '"',
      'Content-Length': String(st.size),
      'Cache-Control': 'no-store',
      'CDN-Cache-Control': 'no-store',
      'Cloudflare-CDN-Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin'
    });
    if (req.method === 'HEAD') { res.end(); return; }
    const stream = fs.createReadStream(APK_DOWNLOAD_FILE);
    stream.on('error', () => { try { res.destroy(); } catch (e) {} });
    stream.pipe(res);
  });
}

/* ── 서버 기동 ────────────────────────────────────────────────────── */
const server = http.createServer((req, res) => {
  let url;
  try { url = new URL(req.url, 'http://' + (req.headers.host || 'localhost')); } catch (e) { res.writeHead(400); res.end('Bad Request'); return; }
  if (url.pathname === APK_DOWNLOAD_PATH) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' });
      res.end('Method Not Allowed');
      return;
    }
    serveApkDownload(req, res);
    return;
  }
  // 예전/정적 경로(/downloads/dongnetalk.apk)는 캐시되지 않는 다운로드 경로로 보낸다
  if (url.pathname === '/downloads/dongnetalk.apk') {
    res.writeHead(302, { Location: APK_DOWNLOAD_PATH, 'Cache-Control': 'no-store' });
    res.end();
    return;
  }
  if (url.pathname.indexOf('/api/') === 0) {
    handleApi(req, res, url).catch((e) => {
      console.error('[api] 처리 오류', req.method, url.pathname, e);
      if (!res.headersSent) json(res, 500, { error: 'server_error' });
      else { try { res.end(); } catch (err) {} }
    });
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD') { serveStatic(req, res, url.pathname, url.searchParams); return; }
  res.writeHead(405, { Allow: 'GET, HEAD' });
  res.end('Method Not Allowed');
});

server.on('upgrade', (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (e) { socket.destroy(); return; }
  if (url.pathname !== '/ws') { socket.destroy(); return; }
  let u = userFromReq(req);
  if (!u) {
    const tk = url.searchParams.get('token') || '';
    if (tk) u = userBySessionToken(tk);
  }
  wss.handleUpgrade(req, socket, head, (ws) => {
    if (!u) { try { ws.close(4401, 'login_required'); } catch (e) {} return; }
    if (u.status === 'suspended') { try { ws.close(4403, 'suspended'); } catch (e) {} return; }
    if (!u.onboarded_at) { try { ws.close(4409, 'profile_required'); } catch (e) {} return; }
    ws._user = { id: u.id, nickname: u.nickname, email: u.email, role: u.role };
    ws._areaKey = validArea(u.area_key) ? u.area_key : 'cheonan-seobuk';
    wss.emit('connection', ws, req);
  });
});

async function main() {
  await initDb();
  initVapid();
  seedAreas();
  if (DEMO_SEED) seedDatabase();
  else console.log('[seed] 데모(더미) 방·토크 시드 비활성화 — 빈 상태로 시작합니다 (SEED_DEMO=1 & NODE_ENV≠production 일 때만 시드)');
  backfillCoordinates();
  const code = ensureAdminCode();
  server.listen(PORT, () => {
    const host = 'http://localhost:' + PORT;
    console.log('');
    console.log('  동네톡 홈서버가 시작됐어요');
    console.log('  ─────────────────────────────────────────────');
    console.log('  · 앱        : ' + host + '/');
    console.log('  · 관리자    : ' + host + '/admin.html');
    console.log('  · 관리자 코드: ' + code + '   (data/admin-code.txt)');
    console.log('  · DB        : ' + DB_FILE);
    console.log('  · 포트      : ' + PORT + '  (바꾸려면 .env 에 PORT=3001)');
    console.log('  · Web Push  : VAPID 자동 생성됨 ' + vapid.publicKey.slice(0, 16) + '…');
    console.log('  · 토스 anon : ' + (tossAnonConfigured() ? '설정됨 (mTLS 인증서)' : '미설정 — .env 에 TOSS_MTLS_CERT_PATH · TOSS_MTLS_KEY_PATH'));
    console.log('  · 더미 시드  : ' + (DEMO_SEED ? '켜짐 (SEED_DEMO=1)' : '꺼짐 — 빈 상태로 시작'));
    { const ps = getPointSettings(); console.log('  · 포인트 과금: ' + (ps.payment_enabled ? 'ON (방 입장 ' + ps.entry_cost_points + 'P · 1원=' + ps.points_per_krw + 'P)' : 'OFF — 무료 운영 (포인트 기능 모두 꺼짐)')); }
    console.log('  · 전국 GPS  : ' + allAreas().length + '개 동네 · 새 동네는 Nominatim 역지오코딩으로 자동 생성');
    console.log('');
  });
}

function shutdown() {
  try { if (db) { persistNow(); } } catch (e) {}
  try { server.close(); } catch (e) {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', () => { try { if (db && dirty) persistNow(); } catch (e) {} });

main().catch((e) => { console.error('서버 시작 실패:', e); process.exit(1); });
