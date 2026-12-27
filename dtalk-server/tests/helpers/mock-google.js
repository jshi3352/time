/* ═══════════════════════════════════════════════════════════════════════
   테스트 전용 — Google OAuth 엔드포인트(토큰 교환·userinfo) 가로채기 프리로드
   실행: NODE_OPTIONS="--require tests/helpers/mock-google.js" node server.js
   (tests/android-oauth.test.js 가 임시 서버를 띄울 때만 주입한다 · 운영 코드 아님)

   · https://oauth2.googleapis.com/token
       - PKCE(code_verifier)·grant_type=authorization_code·client_secret 이 없으면 400 invalid_request
       - code 가 'fail' 로 시작하면 400 invalid_grant
       - 아니면 { access_token: 'mock-access-<code>' } (id_token 없음 → 서버는 userinfo 경로)
   · https://www.googleapis.com/oauth2/v3/userinfo
       - Bearer mock-access-<code> → { sub: 'sub-<code>', email: '<code>@example.com', name, picture }
   · 그 밖의 주소는 실제 fetch 로 그대로 넘긴다.
   ═══════════════════════════════════════════════════════════════════════ */
'use strict';

const realFetch = global.fetch.bind(global);

function jsonResponse(obj, status) {
  return new Response(JSON.stringify(obj), { status: status || 200, headers: { 'Content-Type': 'application/json' } });
}

global.fetch = function patchedFetch(input, init) {
  const url = typeof input === 'string' ? input : ((input && input.url) || '');

  if (url.indexOf('https://oauth2.googleapis.com/token') === 0) {
    const body = String((init && init.body) || '');
    const p = new URLSearchParams(body);
    const code = p.get('code') || '';
    if (p.get('grant_type') !== 'authorization_code' || !p.get('code_verifier') || !p.get('client_secret') || !p.get('redirect_uri') || !p.get('client_id')) {
      return Promise.resolve(jsonResponse({ error: 'invalid_request', error_description: 'missing pkce or client params' }, 400));
    }
    if (code.indexOf('fail') === 0) return Promise.resolve(jsonResponse({ error: 'invalid_grant' }, 400));
    return Promise.resolve(jsonResponse({ access_token: 'mock-access-' + code, token_type: 'Bearer', expires_in: 3600 }));
  }

  if (url.indexOf('https://www.googleapis.com/oauth2/v3/userinfo') === 0) {
    const h = (init && init.headers) || {};
    const auth = h.Authorization || h.authorization || '';
    const m = /^Bearer\s+mock-access-(.+)$/.exec(String(auth));
    if (!m) return Promise.resolve(jsonResponse({ error: 'invalid_token' }, 401));
    const code = m[1];
    return Promise.resolve(jsonResponse({
      sub: 'sub-' + code,
      email: code + '@example.com',
      name: '테스트' + code.slice(0, 8),
      picture: 'https://example.com/' + code + '.png'
    }));
  }

  return realFetch(input, init);
};
