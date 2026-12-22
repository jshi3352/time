'use strict';

const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const db = require('./db');
const { ApiError, nid, now, sha256Hex, json, readJson, str, oneOf, validDate } = require('./util');

const SESSION_DAYS = 30;
const COOKIE_NONE = true;

/* ── 개발/테스트 모드 ────────────────────────────────────────────────
   AUTH_DEV_MODE=1 이고 NODE_ENV !== 'production' 일 때만 허용.
   기본값은 꺼짐 — 운영 홈서버(.env 에 AUTH_DEV_MODE 없음)에서는 절대 열리지 않는다. */
function devModeEnabled() {
  return process.env.AUTH_DEV_MODE === '1' && process.env.NODE_ENV !== 'production';
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id,
    name: u.name || '',
    email: u.email || '',
    phone: u.phone || '',
    role: u.role || 'user',
    provider: u.toss_user_key ? 'toss' : (u.toss_anon_key ? 'toss_anon' : (u.google_sub ? 'google' : (u.dev_id ? 'dev' : ''))),
    tossLinked: Boolean(u.toss_user_key),
    tossAnonLinked: Boolean(u.toss_anon_key),
    googleLinked: Boolean(u.google_sub),
    createdAt: u.created_at
  };
}

function createSession(userId, provider) {
  const token = crypto.randomBytes(32).toString('hex');
  const id = sha256Hex(token);
  const t = now();
  db.run('INSERT INTO sessions(id, user_id, provider, created_at, expires_at) VALUES (?,?,?,?,?)', [
    id, userId, provider || null, t, t + SESSION_DAYS * 86400000
  ]);
  return token;
}

function revokeSession(sid) {
  if (!sid) return;
  db.run('UPDATE sessions SET revoked_at = ? WHERE id = ?', [now(), sid]);
}

function userFromToken(token) {
  if (!token || typeof token !== 'string') return null;
  const sid = sha256Hex(token);
  const s = db.q1('SELECT * FROM sessions WHERE id = ?', [sid]);
  if (!s) return null;
  if (s.revoked_at) return null;
  if (Number(s.expires_at) < now()) return null;
  const u = db.q1('SELECT * FROM users WHERE id = ?', [s.user_id]);
  if (!u || u.status !== 'active') return null;
  return { user: u, sid };
}

function bearerToken(req) {
  const h = String(req.headers.authorization || '');
  const m = /^Bearer\s+(.+)$/i.exec(h);
  return m ? m[1].trim() : '';
}

function userFromReq(req) {
  const token = bearerToken(req);
  if (!token) return null;
  return userFromToken(token);
}

function requireUser(ctx) {
  const r = ctx.auth || userFromReq(ctx.req);
  if (!r) throw new ApiError(401, 'login_required', '로그인이 필요해요');
  return r.user;
}

function membershipsOf(userId) {
  const rows = db.q(
    'SELECT t.id, t.name, t.owner_id, t.invite_code, t.created_at, tm.role, tm.display_name, tm.joined_at ' +
    'FROM team_members tm JOIN teams t ON t.id = tm.team_id ' +
    "WHERE tm.user_id = ? AND tm.status = 'active' ORDER BY tm.joined_at ASC", [userId]);
  return rows.map((r) => ({
    teamId: r.id,
    teamName: r.name,
    role: r.role,
    displayName: r.display_name || '',
    joinedAt: r.joined_at,
    inviteCode: r.role === 'admin' ? r.invite_code : undefined
  }));
}

/* ── 사용자 upsert ────────────────────────────────────────────────── */
function upsertProviderUser(provider, providerValue, info) {
  const t = now();
  const infoName = str(info.name, 40) || '';
  const infoEmail = info.email ? str(info.email, 120).toLowerCase() : '';
  const infoPhone = info.phone ? str(info.phone, 30) : '';
  const col = provider === 'toss' ? 'toss_user_key' : (provider === 'toss_anon' ? 'toss_anon_key' : (provider === 'google' ? 'google_sub' : 'dev_id'));
  let u = db.q1('SELECT * FROM users WHERE ' + col + ' = ?', [String(providerValue)]);
  if (!u && infoEmail) {
    // 같은 이메일로 다른 로그인 수단이 먼저 가입한 경우에만 연결한다(그 컬럼이 비어 있을 때).
    u = db.q1('SELECT * FROM users WHERE email = ? AND ' + col + ' IS NULL', [infoEmail]);
  }
  if (u) {
    db.run(
      'UPDATE users SET ' + col + ' = ?, email = COALESCE(?, email), name = CASE WHEN ? <> \'\' THEN ? ELSE name END, ' +
      'phone = COALESCE(?, phone), last_login_at = ? WHERE id = ?',
      [String(providerValue), infoEmail || null, infoName, infoName, infoPhone || null, t, u.id]
    );
    u = db.q1('SELECT * FROM users WHERE id = ?', [u.id]);
  } else {
    const id = nid('u');
    // 토스 사용자 식별키(toss_anon_key)에는 이름·이메일이 오지 않으므로, 최초 로그인 시 이름을 비워 두고 앱에서 표시 이름(닉네임)을 입력받는다.
    const name = infoName || (infoEmail ? infoEmail.split('@')[0] : (provider === 'toss_anon' ? '' : '공수사용자'));
    db.run(
      'INSERT INTO users(id, ' + col + ', email, name, phone, role, status, created_at, last_login_at) VALUES (?,?,?,?,?,?,?,?,?)',
      [id, String(providerValue), infoEmail || null, name, infoPhone || null, 'user', 'active', t, t]
    );
    u = db.q1('SELECT * FROM users WHERE id = ?', [id]);
  }
  // ADMIN_EMAILS 에 있으면 서버 관리자 역할 부여
  if (u && u.email) {
    const admins = String(process.env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
    if (admins.length) {
      const want = admins.indexOf(String(u.email).toLowerCase()) !== -1 ? 'admin' : 'user';
      if (u.role !== want) {
        db.run('UPDATE users SET role = ? WHERE id = ?', [want, u.id]);
        u = db.q1('SELECT * FROM users WHERE id = ?', [u.id]);
      }
    }
  }
  return u;
}

/* ── 토스 로그인 (mTLS 서버 인증) ─────────────────────────────────── */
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

function tossConfigured() {
  const base = tossApiBase();
  if (isLocalTossBase(base)) return true; // 로컬 테스트 목 서버만 예외
  const c = tossCertPaths();
  return Boolean(c.cert && c.key && fs.existsSync(c.cert) && fs.existsSync(c.key));
}

function tossEnvGuide() {
  return {
    env: ['TOSS_MTLS_CERT_PATH', 'TOSS_MTLS_KEY_PATH'],
    guide: '앱인토스 콘솔에서 발급받은 mTLS 인증서(.crt)와 비밀키(.key) 파일 경로를 .env 에 TOSS_MTLS_CERT_PATH · TOSS_MTLS_KEY_PATH 로 넣고 서버를 재시작하면 토스 로그인이 켜져요.'
  };
}

function httpsRequestJson(urlStr, opts) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const lib = u.protocol === 'https:' ? https : require('http');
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

async function tossApiCall(method, apiPath, bodyObj, accessToken) {
  const base = tossApiBase();
  const url = base + apiPath;
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json' };
  if (accessToken) headers.Authorization = 'Bearer ' + accessToken;
  const body = bodyObj ? JSON.stringify(bodyObj) : null;
  let r;
  if (isLocalTossBase(base)) {
    r = await httpsRequestJson(url, { method, headers, body });
  } else {
    const c = tossCertPaths();
    r = await httpsRequestJson(url, {
      method, headers, body,
      cert: fs.readFileSync(c.cert),
      key: fs.readFileSync(c.key)
    });
  }
  if (r.status < 200 || r.status >= 300) {
    throw new ApiError(502, 'toss_api_error', '토스 로그인 서버 응답 오류 (' + r.status + ')');
  }
  const j = r.body || {};
  if (j.resultType && j.resultType !== 'SUCCESS') {
    const reason = (j.error && (j.error.reason || j.error.errorCode)) || 'FAIL';
    throw new ApiError(401, 'toss_login_failed', '토스 로그인에 실패했어요: ' + reason);
  }
  return j.success || j;
}

async function tossLogin(code, referrer) {
  if (!tossConfigured()) {
    const g = tossEnvGuide();
    throw new ApiError(503, 'toss_login_not_configured', g.guide);
  }
  const authCode = str(code, 2000);
  if (!authCode) throw new ApiError(400, 'authorization_code_required', '토스 인가 코드가 필요해요');
  const ref = str(referrer, 40) || 'DEFAULT';
  const tok = await tossApiCall('POST', '/api-partner/v1/apps-in-toss/user/oauth2/generate-token', {
    authorizationCode: authCode,
    referrer: ref
  });
  const accessToken = tok && (tok.accessToken || tok.access_token);
  if (!accessToken) throw new ApiError(502, 'toss_token_missing', '토스 접근 토큰을 받지 못했어요');
  const me = await tossApiCall('GET', '/api-partner/v1/apps-in-toss/user/oauth2/login-me', null, accessToken);
  const userKey = me && (me.userKey != null ? me.userKey : me.user_key);
  if (userKey == null || userKey === '') throw new ApiError(502, 'toss_userkey_missing', '토스 사용자 식별자를 받지 못했어요');
  const phone = me.phone ? String(me.callingCode || '82') + String(me.phone) : '';
  const u = upsertProviderUser('toss', String(userKey), {
    name: me.name || '',
    email: me.email || '',
    phone
  });
  const token = createSession(u.id, 'toss');
  return { token, user: publicUser(u) };
}

/* ── 토스 사용자 식별키(anonKey) 인증 코드 교환 ─────────────────────
   토스 로그인(사업자 등록 필요)과 별개 기능. 사업자 등록 없이 발급받은 mTLS 인증서만으로
   앱인토스 파트너 API를 호출해 미니앱 사용자 식별키(anonKey)를 받는다.
   · 미니앱: User.createAnonymousKeyAuthCode() → { code, expiresIn } (SDK 3.6.0+, 코드 300초·1회용)
   · 서버  : POST https://apps-in-toss-api.toss.im/api-partner/v1/apps-in-toss/users/anon-key/exchange
             body { code } → { resultType: 'SUCCESS', success: { anonKey } }
   · 오류  : HTTP 200 + resultType FAIL, errorCode 4011(코드 만료·무효) / 4095(요청 한도 초과) */
function tossAnonEnvGuide() {
  return {
    env: ['TOSS_MTLS_CERT_PATH', 'TOSS_MTLS_KEY_PATH'],
    guide: '앱인토스 콘솔에서 발급받은 mTLS 인증서(.crt)와 비밀키(.key) 파일 경로를 .env 에 TOSS_MTLS_CERT_PATH · TOSS_MTLS_KEY_PATH 로 넣고 서버를 재시작하면 토스 사용자 식별(anonKey) 로그인이 켜져요.'
  };
}

function tossAnonConfigured() {
  return tossConfigured();
}

async function exchangeTossAnonKey(code) {
  if (!tossAnonConfigured()) {
    throw new ApiError(503, 'toss_login_not_configured', tossAnonEnvGuide().guide);
  }
  const authCode = str(code, 2000);
  if (!authCode) throw new ApiError(400, 'anon_auth_code_required', '토스 인증 코드가 필요해요');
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
    throw new ApiError(502, 'toss_api_error', '토스 서버 응답 오류 (' + r.status + ')');
  }
  const j = r.body || {};
  if (j.resultType !== 'SUCCESS') {
    const errCode = String((j.error && j.error.errorCode) || '');
    if (errCode === '4011') {
      throw new ApiError(401, 'toss_anon_code_invalid', '토스 인증 코드가 만료되었거나 이미 사용했어요. 다시 시도해 주세요.');
    }
    if (errCode === '4095') {
      throw new ApiError(429, 'toss_anon_rate_limited', '토스 요청 한도를 초과했어요. 잠시 후 다시 시도해 주세요.');
    }
    throw new ApiError(401, 'toss_anon_login_failed', '토스 사용자 확인에 실패했어요. 다시 시도해 주세요.');
  }
  const anonKey = j.success && j.success.anonKey;
  if (anonKey == null || String(anonKey) === '') {
    throw new ApiError(502, 'toss_anon_key_missing', '토스 사용자 식별키를 받지 못했어요');
  }
  return String(anonKey);
}

async function tossAnonLogin(code) {
  const anonKey = await exchangeTossAnonKey(code);
  const u = upsertProviderUser('toss_anon', anonKey, {});
  const token = createSession(u.id, 'toss_anon');
  return { token, user: publicUser(u), needsName: !str(u.name, 40) };
}

/* ── Google OAuth 2.0 ─────────────────────────────────────────────── */
function googleConfigured() {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

function googleEnvGuide() {
  return {
    env: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI'],
    guide: 'Google Cloud Console → OAuth 2.0 클라이언트 ID(웹 애플리케이션) 를 만들고 승인된 리디렉션 URI 에 https://gongsu.apexscalping.com/api/auth/google/callback 을 추가한 뒤, .env 에 GOOGLE_CLIENT_ID · GOOGLE_CLIENT_SECRET 을 넣고 서버를 재시작하세요.'
  };
}

let jwksCache = { at: 0, keys: null };
async function getGoogleJwks() {
  if (jwksCache.keys && Date.now() - jwksCache.at < 3600 * 1000) return jwksCache.keys;
  const url = process.env.GOOGLE_JWKS_URL || 'https://www.googleapis.com/oauth2/v3/certs';
  const r = await fetch(url);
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

function safeRedirect(raw, req) {
  const dflt = 'https://gongsu.apexscalping.com/';
  const s = String(raw || '').trim();
  if (!s) return dflt;
  try {
    const u = new URL(s);
    const host = String(req.headers.host || '').toLowerCase();
    const allow = u.hostname === 'gongsu.apexscalping.com'
      || u.hostname === 'localhost' || u.hostname === '127.0.0.1'
      || u.host === host;
    if (!allow) return dflt;
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return dflt;
    return u.toString();
  } catch (e) {
    return dflt;
  }
}

function googleRedirectUri(req) {
  if (process.env.GOOGLE_REDIRECT_URI) return process.env.GOOGLE_REDIRECT_URI;
  const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim() || 'http';
  return proto + '://' + (req.headers.host || ('localhost:3005')) + '/api/auth/google/callback';
}

function startGoogleOAuth(req, res, url) {
  if (!googleConfigured()) {
    const g = googleEnvGuide();
    return json(res, 503, { ok: false, error: 'google_login_not_configured', message: g.guide, env: g.env });
  }
  const redirectUri = googleRedirectUri(req);
  const appRedirect = safeRedirect(url.searchParams.get('redirect_uri'), req);
  const state = crypto.randomBytes(24).toString('hex');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  db.run('INSERT INTO oauth_states(state, code_verifier, redirect_uri, created_at) VALUES (?,?,?,?)', [
    state, verifier, appRedirect, now()
  ]);
  const authBase = String(process.env.GOOGLE_AUTH_BASE || 'https://accounts.google.com').replace(/\/+$/, '');
  const authUrl = authBase + '/o/oauth2/v2/auth?' + new URLSearchParams({
    client_id: process.env.GOOGLE_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account'
  }).toString();
  applyRedirect(res, authUrl, 302);
}

function applyRedirect(res, location, status) {
  res.writeHead(status || 302, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

async function googleCallback(req, res, url) {
  const fail = (code) => applyRedirect(res, 'https://gongsu.apexscalping.com/?auth_error=' + encodeURIComponent(code) + '#gs_auth_error');
  try {
    if (!googleConfigured()) return fail('google_login_not_configured');
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    if (!code || !state) return fail('missing_code');
    const row = db.q1('SELECT * FROM oauth_states WHERE state = ?', [state]);
    if (!row) return fail('state_missing');
    db.run('DELETE FROM oauth_states WHERE state = ?', [state]);
    if (now() - Number(row.created_at) > 10 * 60 * 1000) return fail('state_expired');

    const redirectUri = googleRedirectUri(req);
    const oauthBase = String(process.env.GOOGLE_OAUTH_BASE || 'https://oauth2.googleapis.com').replace(/\/+$/, '');
    const tokenRes = await fetch(oauthBase + '/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code,
        client_id: process.env.GOOGLE_CLIENT_ID,
        client_secret: process.env.GOOGLE_CLIENT_SECRET,
        redirect_uri: redirectUri,
        grant_type: 'authorization_code',
        code_verifier: row.code_verifier || ''
      }).toString()
    });
    const tokenJson = await tokenRes.json().catch(() => ({}));
    if (!tokenRes.ok) {
      console.error('[oauth] token exchange failed', tokenRes.status, tokenJson.error);
      return fail('token_exchange');
    }
    let info = null;
    if (tokenJson.id_token) {
      info = await verifyGoogleIdToken(tokenJson.id_token, process.env.GOOGLE_CLIENT_ID);
    } else if (tokenJson.access_token) {
      const ur = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: 'Bearer ' + tokenJson.access_token } });
      if (!ur.ok) return fail('userinfo');
      const uj = await ur.json();
      info = { sub: uj.sub, email: uj.email, name: uj.name };
    }
    if (!info || !info.sub) return fail('no_sub');
    const u = upsertProviderUser('google', info.sub, { name: info.name || '', email: info.email || '' });
    const token = createSession(u.id, 'google');
    const target = String(row.redirect_uri || '').trim() || 'https://gongsu.apexscalping.com/';
    const hash = 'gs_token=' + encodeURIComponent(token);
    return applyRedirect(res, target + (target.indexOf('#') === -1 ? '#' : '&') + hash, 302);
  } catch (e) {
    console.error('[oauth] callback error', e.message);
    return fail('oauth_failed');
  }
}

/* ── 라우트 ───────────────────────────────────────────────────────── */
function register(router) {
  router.add('GET', '/api/auth/config', async (ctx) => {
    return {
      ok: true,
      providers: {
        toss: { configured: tossConfigured(), ...tossEnvGuide() },
        tossAnonKey: { configured: tossAnonConfigured(), ...tossAnonEnvGuide() },
        google: { configured: googleConfigured(), ...googleEnvGuide() }
      },
      devMode: devModeEnabled(),
      apiBase: 'https://gongsu.apexscalping.com'
    };
  });

  router.add('GET', '/api/auth/me', async (ctx) => {
    const r = userFromReq(ctx.req);
    if (!r) throw new ApiError(401, 'login_required', '로그인이 필요해요');
    return { ok: true, user: publicUser(r.user), memberships: membershipsOf(r.user.id) };
  });

  // 내 표시 이름(닉네임) 변경 — 최초 로그인(토스 anonKey) 사용자도 직접 정할 수 있다.
  router.add('PATCH', '/api/auth/me', async (ctx) => {
    const u = requireUser(ctx);
    const b = await readJson(ctx.req, 16 * 1024);
    const name = str(b.name, 60);
    if (!name) throw new ApiError(400, 'name_required', '표시 이름을 입력해 주세요');
    if (Array.from(name).length > 20) throw new ApiError(400, 'name_too_long', '표시 이름은 20자 이내로 입력해 주세요');
    db.run('UPDATE users SET name = ? WHERE id = ?', [name, u.id]);
    const fresh = db.q1('SELECT * FROM users WHERE id = ?', [u.id]);
    return { ok: true, user: publicUser(fresh), memberships: membershipsOf(fresh.id) };
  });

  router.add('POST', '/api/auth/logout', async (ctx) => {
    const r = userFromReq(ctx.req);
    if (r) revokeSession(r.sid);
    return { ok: true };
  });

  router.add('POST', '/api/auth/dev', async (ctx) => {
    if (!devModeEnabled()) {
      throw new ApiError(403, 'dev_login_disabled', '개발·테스트 모드에서만 쓸 수 있는 로그인이에요. 운영 서버에서는 토스/Google 로그인을 사용해 주세요.');
    }
    const b = await readJson(ctx.req, 64 * 1024);
    const key = str(b.devKey || b.name || 'default', 60).toLowerCase().replace(/[^a-z0-9가-힣._-]/g, '') || 'default';
    const name = str(b.name || b.devKey || '테스트 사용자', 40);
    const u = upsertProviderUser('dev', 'dev:' + key, { name, email: str(b.email, 120) });
    const token = createSession(u.id, 'dev');
    return { ok: true, token, user: publicUser(u), memberships: membershipsOf(u.id) };
  });

  router.add('POST', '/api/auth/toss', async (ctx) => {
    const b = await readJson(ctx.req, 64 * 1024);
    const out = await tossLogin(b.authorizationCode, b.referrer);
    return { ok: true, ...out, memberships: membershipsOf(out.user.id) };
  });

  // 토스 사용자 식별키(anonKey) — 미니앱의 User.createAnonymousKeyAuthCode() 코드를 mTLS 로 교환
  router.add('POST', '/api/auth/toss/anon', async (ctx) => {
    const b = await readJson(ctx.req, 64 * 1024);
    const out = await tossAnonLogin(b.code !== undefined ? b.code : b.authCode);
    return { ok: true, ...out, memberships: membershipsOf(out.user.id) };
  });

  router.add('GET', '/api/auth/google/start', async (ctx) => {
    startGoogleOAuth(ctx.req, ctx.res, ctx.url);
  });

  router.add('GET', '/api/auth/google/callback', async (ctx) => {
    await googleCallback(ctx.req, ctx.res, ctx.url);
  });

  router.add('POST', '/api/auth/google', async (ctx) => {
    if (!googleConfigured()) {
      const g = googleEnvGuide();
      throw new ApiError(503, 'google_login_not_configured', g.guide);
    }
    const b = await readJson(ctx.req, 256 * 1024);
    let info;
    try {
      info = await verifyGoogleIdToken(b.idToken, process.env.GOOGLE_CLIENT_ID);
    } catch (e) {
      throw new ApiError(401, 'google_token_invalid', 'Google 로그인 토큰을 확인하지 못했어요');
    }
    const u = upsertProviderUser('google', info.sub, { name: info.name || '', email: info.email || '' });
    const token = createSession(u.id, 'google');
    return { ok: true, token, user: publicUser(u), memberships: membershipsOf(u.id) };
  });
}

module.exports = {
  register, devModeEnabled, publicUser, createSession, revokeSession, userFromToken, userFromReq,
  requireUser, membershipsOf, tossConfigured, tossAnonConfigured, tossAnonLogin, exchangeTossAnonKey,
  googleConfigured, upsertProviderUser,
  verifyGoogleIdToken, COOKIE_NONE
};
