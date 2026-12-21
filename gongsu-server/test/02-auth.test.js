'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { startServer, api, devLogin } = require('./helpers');

function startMockToss() {
  return new Promise((resolve) => {
    const state = { tokenCalls: [], meCalls: [], failCode: '' };
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        res.setHeader('Content-Type', 'application/json');
        if (req.method === 'POST' && req.url === '/api-partner/v1/apps-in-toss/user/oauth2/generate-token') {
          const b = raw ? JSON.parse(raw) : {};
          state.tokenCalls.push(b);
          if (!b.authorizationCode || b.authorizationCode === state.failCode) {
            res.statusCode = 200;
            res.end(JSON.stringify({ resultType: 'FAIL', error: { errorCode: '4010', reason: 'invalid authorization code' } }));
            return;
          }
          res.end(JSON.stringify({ resultType: 'SUCCESS', success: { tokenType: 'Bearer', accessToken: 'tok-' + b.authorizationCode, expiresIn: 3600, refreshToken: 'r' } }));
          return;
        }
        if (req.method === 'GET' && req.url === '/api-partner/v1/apps-in-toss/user/oauth2/login-me') {
          const auth = String(req.headers.authorization || '');
          state.meCalls.push(auth);
          if (auth === 'Bearer tok-userA') {
            res.end(JSON.stringify({ resultType: 'SUCCESS', success: { userKey: 123456789, name: '토스유저', email: 'toss@example.com', phone: '1012345678', callingCode: '82' } }));
          } else if (auth === 'Bearer tok-userB') {
            res.end(JSON.stringify({ resultType: 'SUCCESS', success: { userKey: 987654321, name: '토스둘째', email: 'toss2@example.com' } }));
          } else {
            res.end(JSON.stringify({ resultType: 'FAIL', error: { errorCode: '4010', reason: 'no auth' } }));
          }
          return;
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, state, base: 'http://127.0.0.1:' + server.address().port });
    });
  });
}

test('개발 로그인은 AUTH_DEV_MODE 가 없으면 꺼져 있다', async () => {
  const srv = await startServer({ env: { AUTH_DEV_MODE: '' } });
  try {
    const cfg = await api(srv.base, 'GET', '/api/auth/config');
    assert.equal(cfg.data.devMode, false);
    const r = await api(srv.base, 'POST', '/api/auth/dev', { body: { devKey: 'x', name: 'x' } });
    assert.equal(r.status, 403);
    assert.equal(r.data.error, 'dev_login_disabled');
  } finally { await srv.stop(); }
});

test('NODE_ENV=production 이면 AUTH_DEV_MODE=1 이어도 개발 로그인이 열리지 않는다', async () => {
  const srv = await startServer({ env: { AUTH_DEV_MODE: '1', NODE_ENV: 'production' } });
  try {
    const cfg = await api(srv.base, 'GET', '/api/auth/config');
    assert.equal(cfg.data.devMode, false);
    const r = await api(srv.base, 'POST', '/api/auth/dev', { body: { devKey: 'x', name: 'x' } });
    assert.equal(r.status, 403);
    assert.equal(r.data.error, 'dev_login_disabled');
  } finally { await srv.stop(); }
});

test('토스 로그인 키가 없으면 503 과 환경변수 안내를 돌려준다', async () => {
  const srv = await startServer();
  try {
    const r = await api(srv.base, 'POST', '/api/auth/toss', { body: { authorizationCode: 'abc', referrer: 'DEFAULT' } });
    assert.equal(r.status, 503);
    assert.equal(r.data.error, 'toss_login_not_configured');
    assert.ok(r.data.message.includes('TOSS_MTLS_CERT_PATH'));
  } finally { await srv.stop(); }
});

test('토스 로그인 연동: 인가 코드 → 토큰 교환 → userKey 로 users.toss_user_key 저장', async () => {
  const mock = await startMockToss();
  const srv = await startServer({ env: { TOSS_API_BASE: mock.base } });
  try {
    const cfg = await api(srv.base, 'GET', '/api/auth/config');
    assert.equal(cfg.data.providers.toss.configured, true);

    const r1 = await api(srv.base, 'POST', '/api/auth/toss', { body: { authorizationCode: 'userA', referrer: 'DEFAULT' } });
    assert.equal(r1.status, 200, JSON.stringify(r1.data));
    assert.equal(r1.data.user.provider, 'toss');
    assert.equal(r1.data.user.tossLinked, true);
    assert.equal(r1.data.user.name, '토스유저');
    assert.equal(r1.data.user.email, 'toss@example.com');
    assert.equal(mock.state.tokenCalls[0].authorizationCode, 'userA');
    assert.equal(mock.state.tokenCalls[0].referrer, 'DEFAULT');
    assert.equal(mock.state.meCalls[0], 'Bearer tok-userA');

    // 같은 userKey 로 다시 로그인 → 같은 사용자, 새 세션 토큰
    const r2 = await api(srv.base, 'POST', '/api/auth/toss', { body: { authorizationCode: 'userA', referrer: 'SANDBOX' } });
    assert.equal(r2.status, 200);
    assert.equal(r2.data.user.id, r1.data.user.id);
    assert.notEqual(r2.data.token, r1.data.token);

    // 다른 userKey → 다른 사용자
    const r3 = await api(srv.base, 'POST', '/api/auth/toss', { body: { authorizationCode: 'userB', referrer: 'DEFAULT' } });
    assert.equal(r3.status, 200);
    assert.notEqual(r3.data.user.id, r1.data.user.id);
    assert.equal(r3.data.user.googleLinked, false);

    // 토큰 교환 실패 → 401
    mock.state.failCode = 'badcode';
    const bad = await api(srv.base, 'POST', '/api/auth/toss', { body: { authorizationCode: 'badcode', referrer: 'DEFAULT' } });
    assert.equal(bad.status, 401);
    assert.equal(bad.data.error, 'toss_login_failed');

    // 인가 코드 누락 → 400
    const missing = await api(srv.base, 'POST', '/api/auth/toss', { body: {} });
    assert.equal(missing.status, 400);
    assert.equal(missing.data.error, 'authorization_code_required');

    // 토스 세션으로 /api/auth/me
    const me = await api(srv.base, 'GET', '/api/auth/me', { token: r1.data.token });
    assert.equal(me.status, 200);
    assert.equal(me.data.user.provider, 'toss');

    // 서버 상태: 샘플 없이 토스 사용자 2명만
    const health = await api(srv.base, 'GET', '/health');
    assert.equal(health.data.counts.users, 2);
  } finally {
    await srv.stop();
    mock.server.close();
  }
});

test('구글 로그인 키가 없으면 503 안내', async () => {
  const srv = await startServer();
  try {
    const s = await api(srv.base, 'GET', '/api/auth/google/start?redirect_uri=http://localhost:3005/');
    assert.equal(s.status, 503);
    assert.equal(s.data.error, 'google_login_not_configured');
    const p = await api(srv.base, 'POST', '/api/auth/google', { body: { idToken: 'x' } });
    assert.equal(p.status, 503);
    assert.equal(p.data.error, 'google_login_not_configured');
  } finally { await srv.stop(); }
});

test('구글 로그인 키가 있으면 OAuth 시작 주소로 302 (PKCE·state 포함)', async () => {
  const srv = await startServer({ env: { GOOGLE_CLIENT_ID: 'cid-123.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 'sec-123', GOOGLE_REDIRECT_URI: 'https://gongsu.apexscalping.com/api/auth/google/callback' } });
  try {
    const cfg = await api(srv.base, 'GET', '/api/auth/config');
    assert.equal(cfg.data.providers.google.configured, true);

    const r = await fetch(srv.base + '/api/auth/google/start?redirect_uri=https://gongsu.apexscalping.com/', { redirect: 'manual' });
    assert.equal(r.status, 302);
    const loc = new URL(r.headers.get('location'));
    assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
    assert.equal(loc.searchParams.get('client_id'), 'cid-123.apps.googleusercontent.com');
    assert.equal(loc.searchParams.get('response_type'), 'code');
    assert.equal(loc.searchParams.get('code_challenge_method'), 'S256');
    assert.ok(loc.searchParams.get('code_challenge'));
    assert.ok(loc.searchParams.get('state'));
    assert.equal(loc.searchParams.get('redirect_uri'), 'https://gongsu.apexscalping.com/api/auth/google/callback');

    // 잘못된 state 로 콜백 → auth_error 리다이렉트
    const cb = await fetch(srv.base + '/api/auth/google/callback?code=abc&state=unknown', { redirect: 'manual' });
    assert.equal(cb.status, 302);
    assert.ok(cb.headers.get('location').includes('auth_error=state_missing'));

    // 위험한 redirect_uri 는 허용 목록 밖 → 기본 주소로만 보낸다
    const r2 = await fetch(srv.base + '/api/auth/google/start?redirect_uri=https://evil.example.com/', { redirect: 'manual' });
    assert.equal(r2.status, 302);
    // state 는 정상 발급됨
    assert.ok(new URL(r2.headers.get('location')).searchParams.get('state'));
  } finally { await srv.stop(); }
});

test('같은 이메일의 기존 사용자에 다른 로그인 수단을 연결한다(식별자 컬럼 분리)', async () => {
  const mock = await startMockToss();
  const srv = await startServer({ env: { TOSS_API_BASE: mock.base } });
  try {
    // 먼저 dev 로 이메일을 가진 사용자를 만들고,
    const a = await api(srv.base, 'POST', '/api/auth/dev', { body: { devKey: 'mailuser', name: '메일유저', email: 'toss@example.com' } });
    assert.equal(a.status, 200);
    // 같은 이메일의 토스 로그인 → 같은 사용자에 toss_user_key 가 붙는다.
    const t = await api(srv.base, 'POST', '/api/auth/toss', { body: { authorizationCode: 'userA', referrer: 'DEFAULT' } });
    assert.equal(t.status, 200);
    assert.equal(t.data.user.id, a.data.user.id);
    assert.equal(t.data.user.tossLinked, true);
    assert.equal(t.data.user.provider, 'toss');
    const me = await api(srv.base, 'GET', '/api/auth/me', { token: a.data.token });
    assert.equal(me.data.user.tossLinked, true);
  } finally {
    await srv.stop();
    mock.server.close();
  }
});
