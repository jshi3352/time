'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, api, devLogin } = require('./helpers');

let srv;
test.before(async () => { srv = await startServer(); });
test.after(async () => { if (srv) await srv.stop(); });

test('빈 DB 로 시작한다 — 샘플 데이터 0건', async () => {
  const r = await api(srv.base, 'GET', '/health');
  assert.equal(r.status, 200);
  assert.equal(r.data.ok, true);
  assert.equal(r.data.service, 'gongsu-server');
  assert.equal(r.data.version, '1.4.0');
  assert.equal(r.data.database, 'sqlite');
  assert.equal(r.data.ws, true);
  for (const k of ['users', 'teams', 'attendance', 'documents', 'chatMessages', 'directMessages']) {
    assert.equal(r.data.counts[k], 0, k + ' 는 처음에 0건이어야 한다');
  }
});

test('인증 없이 보호된 API 는 401', async () => {
  for (const [m, p] of [
    ['GET', '/api/auth/me'], ['GET', '/api/teams'], ['GET', '/api/documents'],
    ['GET', '/api/dm/threads'], ['POST', '/api/teams'], ['GET', '/api/dm/unread']
  ]) {
    const r = await api(srv.base, m, p, m === 'POST' ? { body: { name: 'x' } } : {});
    assert.equal(r.status, 401, m + ' ' + p);
    assert.equal(r.data.error, 'login_required');
  }
});

test('auth config: 테스트 서버는 devMode 켜짐 · 토스/구글은 키 미설정 안내', async () => {
  const r = await api(srv.base, 'GET', '/api/auth/config');
  assert.equal(r.status, 200);
  assert.equal(r.data.devMode, true);
  assert.equal(r.data.providers.toss.configured, false);
  assert.equal(r.data.providers.google.configured, false);
  assert.ok(r.data.providers.toss.guide.includes('TOSS_MTLS_CERT_PATH'));
  assert.ok(r.data.providers.google.guide.includes('GOOGLE_CLIENT_ID'));
  assert.deepEqual(r.data.providers.toss.env, ['TOSS_MTLS_CERT_PATH', 'TOSS_MTLS_KEY_PATH']);
  assert.equal(r.data.apiBase, 'https://gongsu.apexscalping.com');
});

test('CORS preflight 와 보안 헤더', async () => {
  const r = await api(srv.base, 'OPTIONS', '/api/teams');
  assert.equal(r.status, 204);
  assert.equal(r.headers.get('access-control-allow-origin'), '*');
  assert.ok((r.headers.get('access-control-allow-headers') || '').includes('Authorization'));
  const h = await api(srv.base, 'GET', '/health');
  assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(h.headers.get('cache-control'), 'no-store');
});

test('없는 주소 · 잘못된 JSON · private 경로는 안전하게 거절', async () => {
  const nf = await api(srv.base, 'GET', '/api/nope');
  assert.equal(nf.status, 404);
  assert.equal(nf.data.error, 'not_found');

  const login = await devLogin(srv.base, 'jsoncheck', '제이슨');
  const bad = await api(srv.base, 'POST', '/api/teams', { token: login.token, headers: { 'Content-Type': 'application/json' }, body: '{bad json' });
  assert.equal(bad.status, 400);
  assert.equal(bad.data.error, 'invalid_json');

  const p1 = await fetch(srv.base + '/private_uploads/docs/x.png');
  assert.equal(p1.status, 404);
  const p2 = await fetch(srv.base + '/..%2fserver.js');
  assert.equal(p2.status, 404);
  const p3 = await fetch(srv.base + '/%2e%2e/package.json');
  assert.equal(p3.status, 404);
});

test('개발 로그인: 같은 devKey 는 같은 사용자, 다른 키는 다른 사용자', async () => {
  const a1 = await devLogin(srv.base, 'alpha', '알파');
  const a2 = await devLogin(srv.base, 'alpha', '알파');
  const b1 = await devLogin(srv.base, 'beta', '베타');
  assert.equal(a1.user.id, a2.user.id);
  assert.notEqual(a1.user.id, b1.user.id);
  assert.equal(a1.user.provider, 'dev');
  assert.equal(a1.user.tossLinked, false);
  assert.equal(a1.user.googleLinked, false);
  assert.notEqual(a1.token, a2.token);

  const me = await api(srv.base, 'GET', '/api/auth/me', { token: a1.token });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.name, '알파');
  assert.deepEqual(me.data.memberships, []);
});

test('로그아웃하면 세션이 즉시 끊긴다', async () => {
  const l = await devLogin(srv.base, 'logout1', '로그아웃');
  const ok = await api(srv.base, 'GET', '/api/auth/me', { token: l.token });
  assert.equal(ok.status, 200);
  const out = await api(srv.base, 'POST', '/api/auth/logout', { token: l.token });
  assert.equal(out.status, 200);
  const gone = await api(srv.base, 'GET', '/api/auth/me', { token: l.token });
  assert.equal(gone.status, 401);
});
