'use strict';

/* 토스 사용자 식별키(anonKey) 인증 코드 교환 로그인 검증
   · 공식 스펙: POST {TOSS_API_BASE}/api-partner/v1/apps-in-toss/users/anon-key/exchange
     body { code } → { resultType: 'SUCCESS', success: { anonKey } }
     실패(HTTP 200 + resultType FAIL): errorCode 4011(만료·무효) / 4095(요청 한도 초과)
   · 모의 토스 서버(로컬 HTTP)로 성공·실패·만료·한도초과·중복 로그인·닉네임 설정을 검증한다. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const initSqlJs = require('sql.js');
const { startServer, api } = require('./helpers');

const EXCHANGE_PATH = '/api-partner/v1/apps-in-toss/users/anon-key/exchange';

function startMockTossAnon() {
  return new Promise((resolve) => {
    const state = { calls: [], usedCodes: {}, anonByCode: {} };
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => {
        const raw = Buffer.concat(chunks).toString('utf8');
        res.setHeader('Content-Type', 'application/json');
        if (req.method !== 'POST' || req.url !== EXCHANGE_PATH) {
          res.statusCode = 404;
          res.end('{}');
          return;
        }
        let b = {};
        try { b = raw ? JSON.parse(raw) : {}; } catch (e) { b = {}; }
        state.calls.push({ method: req.method, url: req.url, body: b, contentType: req.headers['content-type'] });
        const code = String(b.code || '');
        const fail = (errorCode, reason) => res.end(JSON.stringify({ resultType: 'FAIL', error: { errorCode: String(errorCode), reason } }));

        if (!code) return fail('4000', 'code is required');
        if (code === 'rate-code') return fail('4095', 'too many requests');
        if (code === 'expired-code') return fail('4011', 'invalid authorization code');
        if (code === 'boom-code') { res.statusCode = 500; res.end('{"error":"server"}'); return; }
        if (code === 'missing-anon-key') return res.end(JSON.stringify({ resultType: 'SUCCESS', success: {} }));
        // 이미 쓴 코드 — 1회용(재시도하면 4011)
        if (state.usedCodes[code]) return fail('4011', 'already used authorization code');
        state.usedCodes[code] = true;

        // code 문자열 규칙: 'a1'→anon-A, 'a2'→anon-A(같은 사용자 다른 코드), 'b1'→anon-B, 'one-time'→anon-A
        let anonKey = state.anonByCode[code];
        if (!anonKey) {
          if (code.startsWith('a') || code === 'one-time') anonKey = 'anon-A';
          else if (code.startsWith('b')) anonKey = 'anon-B';
          else anonKey = 'anon-' + code;
          state.anonByCode[code] = anonKey;
        }
        res.end(JSON.stringify({ resultType: 'SUCCESS', success: { anonKey } }));
      });
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ server, state, base: 'http://127.0.0.1:' + server.address().port });
    });
  });
}

test('anonKey 로그인: mTLS 인증서가 없으면 503 과 환경변수 안내를 돌려준다', async () => {
  const srv = await startServer();
  try {
    const cfg = await api(srv.base, 'GET', '/api/auth/config');
    assert.equal(cfg.data.providers.toss.configured, false);
    assert.equal(cfg.data.providers.tossAnonKey.configured, false);
    assert.ok(cfg.data.providers.tossAnonKey.env.includes('TOSS_MTLS_CERT_PATH'));

    const r = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'anything' } });
    assert.equal(r.status, 503);
    assert.equal(r.data.error, 'toss_login_not_configured');
    assert.ok(r.data.message.includes('TOSS_MTLS_CERT_PATH'));
    assert.ok(r.data.message.includes('TOSS_MTLS_KEY_PATH'));

    const missing = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: {} });
    assert.equal(missing.status, 503);
  } finally { await srv.stop(); }
});

test('anonKey 로그인: 인증 코드 교환 성공 → users.toss_anon_key 저장(최초 로그인은 이름 비어 있음) · 닉네임 직접 설정', async () => {
  const mock = await startMockTossAnon();
  const srv = await startServer({ env: { TOSS_API_BASE: mock.base } });
  try {
    const cfg = await api(srv.base, 'GET', '/api/auth/config');
    assert.equal(cfg.data.providers.tossAnonKey.configured, true);
    assert.equal(cfg.data.providers.toss.configured, true);

    const r1 = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'a1' } });
    assert.equal(r1.status, 200, JSON.stringify(r1.data));
    assert.ok(r1.data.token);
    assert.equal(r1.data.user.provider, 'toss_anon');
    assert.equal(r1.data.user.tossAnonLinked, true);
    assert.equal(r1.data.user.tossLinked, false);
    assert.equal(r1.data.user.googleLinked, false);
    assert.equal(r1.data.user.name, '');
    assert.equal(r1.data.needsName, true);
    assert.deepEqual(r1.data.memberships, []);

    // 모의 토스 서버 호출 스펙 확인 — POST + JSON { code }
    assert.equal(mock.state.calls.length, 1);
    assert.equal(mock.state.calls[0].method, 'POST');
    assert.equal(mock.state.calls[0].url, EXCHANGE_PATH);
    assert.equal(mock.state.calls[0].body.code, 'a1');

    // /api/auth/me — 같은 토스 사용자, 이름 아직 없음
    const me1 = await api(srv.base, 'GET', '/api/auth/me', { token: r1.data.token });
    assert.equal(me1.status, 200);
    assert.equal(me1.data.user.name, '');
    assert.equal(me1.data.user.provider, 'toss_anon');

    // 닉네임 검증 — 빈 이름 / 20자 초과 거부
    const empty = await api(srv.base, 'PATCH', '/api/auth/me', { token: r1.data.token, body: { name: '   ' } });
    assert.equal(empty.status, 400);
    assert.equal(empty.data.error, 'name_required');
    const tooLong = await api(srv.base, 'PATCH', '/api/auth/me', { token: r1.data.token, body: { name: '가'.repeat(21) } });
    assert.equal(tooLong.status, 400);
    assert.equal(tooLong.data.error, 'name_too_long');

    // 닉네임 저장 → 세션·/api/auth/me 모두 반영
    const named = await api(srv.base, 'PATCH', '/api/auth/me', { token: r1.data.token, body: { name: '김토스' } });
    assert.equal(named.status, 200, JSON.stringify(named.data));
    assert.equal(named.data.user.name, '김토스');
    assert.deepEqual(named.data.memberships, []);
    const me2 = await api(srv.base, 'GET', '/api/auth/me', { token: r1.data.token });
    assert.equal(me2.data.user.name, '김토스');

    // 로그인 토큰이 아니면 PATCH 거부
    const noAuth = await api(srv.base, 'PATCH', '/api/auth/me', { body: { name: '누구' } });
    assert.equal(noAuth.status, 401);
    assert.equal(noAuth.data.error, 'login_required');
  } finally {
    await srv.stop();
    mock.server.close();
  }
});

test('anonKey 로그인: 같은 anonKey 중복 로그인은 같은 사용자(새 세션 토큰) · 다른 anonKey 는 다른 사용자', async () => {
  const mock = await startMockTossAnon();
  const srv = await startServer({ env: { TOSS_API_BASE: mock.base } });
  try {
    const r1 = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'a1' } });
    assert.equal(r1.status, 200);
    const named = await api(srv.base, 'PATCH', '/api/auth/me', { token: r1.data.token, body: { name: '토스반장' } });
    assert.equal(named.status, 200);

    // 같은 사용자(anon-A)가 새 코드(a2)로 다시 로그인 → 같은 user id, 새 세션 토큰, 이름 유지(needsName false)
    const r2 = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'a2' } });
    assert.equal(r2.status, 200, JSON.stringify(r2.data));
    assert.equal(r2.data.user.id, r1.data.user.id);
    assert.notEqual(r2.data.token, r1.data.token);
    assert.equal(r2.data.user.name, '토스반장');
    assert.equal(r2.data.needsName, false);
    assert.equal(mock.state.anonByCode['a1'], mock.state.anonByCode['a2']);

    // 첫 세션은 별도로 살아 있다(로그아웃 전 — 중복 로그인 허용)
    const me1 = await api(srv.base, 'GET', '/api/auth/me', { token: r1.data.token });
    assert.equal(me1.status, 200);

    // 다른 사용자(anon-B) → 다른 user id
    const r3 = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'b1' } });
    assert.equal(r3.status, 200);
    assert.notEqual(r3.data.user.id, r1.data.user.id);
    assert.equal(r3.data.user.name, '');

    // 이메일이 없는 anonKey 사용자는 다른 로그인 수단의 같은 이메일 계정에 붙지 않는다
    const dev = await api(srv.base, 'POST', '/api/auth/dev', { body: { devKey: 'mailuser', name: '메일유저', email: 'toss@example.com' } });
    assert.equal(dev.status, 200);
    const health = await api(srv.base, 'GET', '/health');
    assert.equal(health.data.counts.users, 3);
  } finally {
    await srv.stop();
    mock.server.close();
  }
});

test('anonKey 로그인: 만료·1회용 코드(4011) → 401 toss_anon_code_invalid · 요청 한도(4095) → 429 · 코드 누락 → 400', async () => {
  const mock = await startMockTossAnon();
  const srv = await startServer({ env: { TOSS_API_BASE: mock.base } });
  try {
    // 만료·무효 코드
    const expired = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'expired-code' } });
    assert.equal(expired.status, 401);
    assert.equal(expired.data.error, 'toss_anon_code_invalid');
    assert.ok(expired.data.message.includes('만료'));

    // 1회용 — 성공한 코드를 다시 보내면 4011 → 401
    const once = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'one-time' } });
    assert.equal(once.status, 200);
    const reuse = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'one-time' } });
    assert.equal(reuse.status, 401);
    assert.equal(reuse.data.error, 'toss_anon_code_invalid');

    // 요청 한도 초과(4095)
    const rate = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'rate-code' } });
    assert.equal(rate.status, 429);
    assert.equal(rate.data.error, 'toss_anon_rate_limited');
    assert.ok(rate.data.message.includes('한도'));

    // 인증 코드 누락 → 400
    const missing = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: {} });
    assert.equal(missing.status, 400);
    assert.equal(missing.data.error, 'anon_auth_code_required');

    // 토스 API 자체 오류(HTTP 500) → 502
    const boom = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'boom-code' } });
    assert.equal(boom.status, 502);
    assert.equal(boom.data.error, 'toss_api_error');

    // 성공 응답에 anonKey 가 없으면 502
    const noKey = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'missing-anon-key' } });
    assert.equal(noKey.status, 502);
    assert.equal(noKey.data.error, 'toss_anon_key_missing');

    // 실패한 로그인은 사용자를 만들지 않는다
    const health = await api(srv.base, 'GET', '/health');
    assert.equal(health.data.counts.users, 1);
  } finally {
    await srv.stop();
    mock.server.close();
  }
});

test('anonKey 로그인: TOSS_API_BASE 가 공인 주소인데 인증서 파일이 없으면 미설정으로 본다', async () => {
  const srv = await startServer({ env: { TOSS_MTLS_CERT_PATH: '/nonexistent/toss.crt', TOSS_MTLS_KEY_PATH: '/nonexistent/toss.key' } });
  try {
    const cfg = await api(srv.base, 'GET', '/api/auth/config');
    assert.equal(cfg.data.providers.tossAnonKey.configured, false);
    const r = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'a1' } });
    assert.equal(r.status, 503);
    assert.equal(r.data.error, 'toss_login_not_configured');
  } finally { await srv.stop(); }
});

test('기존 DB(users 테이블에 toss_anon_key 컬럼 없음)도 자동 마이그레이션되어 anonKey 로그인이 된다', async () => {
  const mock = await startMockTossAnon();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gongsu-migrate-'));
  const dataDir = path.join(tmp, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const SQL = await initSqlJs({ locateFile: (f) => path.join(__dirname, '..', 'node_modules', 'sql.js', 'dist', f) });
  const old = new SQL.Database();
  old.exec("CREATE TABLE users (id TEXT PRIMARY KEY, toss_user_key TEXT UNIQUE, google_sub TEXT UNIQUE, dev_id TEXT UNIQUE, email TEXT, name TEXT NOT NULL DEFAULT '', phone TEXT, role TEXT NOT NULL DEFAULT 'user', status TEXT NOT NULL DEFAULT 'active', created_at INTEGER NOT NULL, last_login_at INTEGER)");
  old.run("INSERT INTO users(id, dev_id, name, role, status, created_at) VALUES ('u_old','dev:old','기존사용자','user','active', 1)");
  fs.writeFileSync(path.join(dataDir, 'gongsu.sqlite'), Buffer.from(old.export()));
  old.close();
  const srv = await startServer({ tmp, env: { TOSS_API_BASE: mock.base } });
  try {
    const health = await api(srv.base, 'GET', '/health');
    assert.equal(health.data.counts.users, 1);
    const r = await api(srv.base, 'POST', '/api/auth/toss/anon', { body: { code: 'a1' } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.user.provider, 'toss_anon');
    const health2 = await api(srv.base, 'GET', '/health');
    assert.equal(health2.data.counts.users, 2);
  } finally {
    await srv.stop();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) {}
    mock.server.close();
  }
});
