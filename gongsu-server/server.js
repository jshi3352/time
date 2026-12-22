/* ═══════════════════════════════════════════════════════════════════════
   공수달력 팀 서버(gongsu-server) — 홈서버 · 포트 3005
   · 팀 출역 승인 · 원청 미수금/현장별 손익 · 팀원 서류함(승인 기반 열람)
   · 노무비 명세서(인쇄·CSV) · 현장 공지/출근지/도면 공유방 · 실시간 채팅/쪽지함
   · 실행: node server.js (기본 포트 3005)
   · DB: sql.js(WASM SQLite) → data/gongsu.sqlite
   · 비공개 파일: private_uploads/ (public 밖 · 인증된 API 로만 제공)
   · 로그인: 토스 사용자 식별키(anonKey · mTLS) / 토스 로그인(사업자) / Google OAuth 2.0 → 같은 users 테이블
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

/* .env (선택) — KEY=VALUE 한 줄씩 */
(function loadEnv() {
  const f = path.join(__dirname, '.env');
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

const { ApiError, json, errorBody, applyCors, SECURITY_HEADERS } = require('./lib/util');
const db = require('./lib/db');
const auth = require('./lib/auth');
const teams = require('./lib/teams');
const finance = require('./lib/finance');
const docs = require('./lib/docs');
const payroll = require('./lib/payroll');
const board = require('./lib/board');

const ROOT = __dirname;
const DATA_DIR = process.env.DATA_DIR ? path.resolve(process.env.DATA_DIR) : path.join(ROOT, 'data');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT) || 3005;
const VERSION = require('./package.json').version;

/* ── 아주 가벼운 라우터 ──────────────────────────────────────────── */
function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

function createRouter() {
  const routes = [];
  function add(method, pattern, handler) {
    const segs = pattern.split('/').filter(Boolean);
    const src = '^/' + segs.map((s) => (s[0] === ':' ? '([^/]+)' : escapeRe(s))).join('/') + '/?$';
    routes.push({ method, rx: new RegExp(src), keys: segs.filter((s) => s[0] === ':').map((s) => s.slice(1)), handler, pattern });
  }
  function match(method, pathname) {
    for (const r of routes) {
      if (r.method !== method) continue;
      const m = r.rx.exec(pathname);
      if (!m) continue;
      const params = {};
      r.keys.forEach((k, i) => {
        let v = m[i + 1];
        try { v = decodeURIComponent(v); } catch (e) {}
        params[k] = v;
      });
      return { handler: r.handler, params };
    }
    return null;
  }
  return { add, match, routes };
}

const router = createRouter();

router.add('GET', '/health', async () => ({
  ok: true,
  service: 'gongsu-server',
  version: VERSION,
  database: 'sqlite',
  ws: true,
  counts: {
    users: db.count('users'),
    teams: db.count('teams'),
    attendance: db.count('attendance'),
    documents: db.count('documents'),
    chatMessages: db.count('chat_messages'),
    directMessages: db.count('direct_messages')
  },
  time: new Date().toISOString()
}));

auth.register(router);
teams.register(router);
finance.register(router);
docs.register(router);
payroll.register(router);
board.register(router);

const hub = board.createHub();

/* ── 정적 파일 (public/ 만 · private_uploads 는 절대 서빙하지 않는다) ── */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.wasm': 'application/wasm'
};

function serveStatic(req, res, pathname) {
  let p = pathname;
  if (p === '/' || p === '') p = '/index.html';
  let decoded;
  try { decoded = decodeURIComponent(p); } catch (e) { decoded = '/'; }
  const rel = path.normalize(decoded).replace(/^([/\\]|\.\.[/\\])+/, '');
  if (rel.indexOf('..') !== -1 || rel.indexOf('private_uploads') === 0 || rel.indexOf('.') === 0) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('404 Not Found');
    return;
  }
  const file = path.join(PUBLIC_DIR, rel);
  if (file.indexOf(PUBLIC_DIR) !== 0) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    const ext = path.extname(file).toLowerCase();
    const noCache = ext === '.html' || ext === '.js' || ext === '.css' || ext === '.webmanifest';
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'same-origin'
    };
    if (noCache) {
      headers['Cache-Control'] = 'no-store, no-cache, must-revalidate, max-age=0';
      headers['Pragma'] = 'no-cache';
      headers['Expires'] = '0';
      headers['CDN-Cache-Control'] = 'no-store';
      headers['Cloudflare-CDN-Cache-Control'] = 'no-store';
      headers['Surrogate-Control'] = 'no-store';
    } else {
      headers['Cache-Control'] = 'public, max-age=3600';
    }
    res.writeHead(200, headers);
    if (req.method === 'HEAD') res.end(); else res.end(data);
  });
}

async function handleApi(req, res, url) {
  applyCors(res);
  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }
  const m = router.match(req.method, url.pathname);
  if (!m) {
    json(res, 404, errorBody('not_found', '없는 주소예요'));
    return;
  }
  const r = auth.userFromReq(req);
  const ctx = {
    req, res, url,
    params: m.params,
    query: url.searchParams,
    auth: r,
    user: r ? r.user : null,
    hub
  };
  try {
    const out = await m.handler(ctx);
    if (out !== undefined && !res.writableEnded) json(res, 200, out);
  } catch (e) {
    if (e instanceof ApiError) {
      if (!res.writableEnded) json(res, e.status, errorBody(e.code, e.message));
      return;
    }
    console.error('[api] 처리 오류', req.method, url.pathname, e);
    if (!res.writableEnded) json(res, 500, errorBody('server_error', '서버 오류가 났어요. 잠시 뒤 다시 시도해 주세요'));
    else { try { res.end(); } catch (err) {} }
  }
}

const server = http.createServer((req, res) => {
  let url;
  try {
    url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  } catch (e) {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }
  if (url.pathname.indexOf('/api/') === 0) {
    handleApi(req, res, url);
    return;
  }
  if (url.pathname === '/health' || url.pathname === '/health/') {
    handleApi(req, res, url);
    return;
  }
  if (req.method === 'GET' || req.method === 'HEAD') {
    serveStatic(req, res, url.pathname);
    return;
  }
  res.writeHead(405, { Allow: 'GET, HEAD' });
  res.end('Method Not Allowed');
});

server.on('upgrade', (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch (e) { socket.destroy(); return; }
  if (url.pathname !== '/ws') {
    socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  const token = url.searchParams.get('token') || '';
  const r = auth.userFromToken(token);
  if (!r) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  hub.wss.handleUpgrade(req, socket, head, (ws) => hub.attach(ws, r.user));
});

async function main() {
  await db.init(DATA_DIR, ROOT);
  server.listen(PORT, () => {
    const host = 'http://localhost:' + PORT;
    console.log('');
    console.log('  공수달력 팀 서버(gongsu-server)가 시작됐어요');
    console.log('  ─────────────────────────────────────────────');
    console.log('  · 주소        : ' + host + '/  (외부 https://gongsu.apexscalping.com)');
    console.log('  · 상태 확인   : ' + host + '/health');
    console.log('  · DB          : ' + db.getDbFile());
    console.log('  · 비공개 파일 : ' + docs.privateDir());
    console.log('  · 포트        : ' + PORT + '  (바꾸려면 .env 에 PORT=3005)');
    console.log('  · 토스 사용자 확인(anonKey) : ' + (auth.tossAnonConfigured() ? '설정됨 (mTLS 인증서)' : '미설정 — .env 에 TOSS_MTLS_CERT_PATH / TOSS_MTLS_KEY_PATH 필요'));
    console.log('  · 토스 로그인(사업자) : ' + (auth.tossConfigured() ? '설정됨' : '미설정'));
    console.log('  · 구글 로그인 : ' + (auth.googleConfigured() ? '설정됨' : '미설정 — .env 에 GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET 필요'));
    console.log('  · 개발 로그인 : ' + (auth.devModeEnabled() ? '켜짐(개발/테스트 전용!)' : '꺼짐'));
    console.log('');
  });
}

function shutdown() {
  try { db.close(); } catch (e) {}
  try { server.close(); } catch (e) {}
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', () => { try { db.persistNow(); } catch (e) {} });

if (require.main === module) {
  main().catch((e) => { console.error('서버 시작 실패:', e); process.exit(1); });
}

module.exports = { server, router, hub };
