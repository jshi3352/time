'use strict';

/**
 * 비서톡 v3 — 외부 비서 아웃바운드 웹훅
 *  · https:// 공개 주소만 (netguard 로 SSRF 차단 · 전송 직전 DNS 재확인)
 *  · 본문 JSON 원문에 HMAC-SHA256 서명 → X-Biseo-Signature: sha256=<hex>
 *  · 타임아웃(기본 4초) · 리다이렉트 차단(3xx 실패) · 실패해도 채팅방에는 영향 없음
 */
const crypto = require('crypto');
const netguard = require('./netguard');

/* ── 자기 참조 웹훅 차단 (2027-01-02) ─────────────────────────────────────
   외부 비서 웹훅 칸에 비서톡 자신의 개인 연결 주소(/api/webhooks/boss/...)나
   비서톡 자기 서버(/api/...)를 넣으면 메시지 1건마다 발신 → 수신 400 왕복이 생긴다.
   저장 시점(400 self_webhook_not_allowed)과 발신 시점(fireWebhooks) 모두에서 막는다. */
const SELF_WEBHOOK_ERROR = 'self_webhook_not_allowed';
const SELF_BLOCKED_REASON = 'self_blocked';
const SELF_WEBHOOK_MESSAGE = '내 전용 연결 주소(또는 비서톡 자기 주소)는 외부 비서 웹훅 칸에 넣을 수 없어요. 피클·뮤즈 같은 외부 앱은 웹훅을 비워 두시면 됩니다.';
const SELF_WEBHOOK_HOSTS = ['biseotalk.com', 'www.biseotalk.com', 'biseo.apexscalping.com', 'localhost', '127.0.0.1', '::1', '0.0.0.0'];
const SELF_BOSS_PATH_RE = /\/api\/webhooks\/boss(?:\/|$|\?|#)/i;
const SELF_API_PATH_RE = /^\/api(?:\/|$)/i;

function normalizeHost(hostname) {
  return String(hostname || '').trim().toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
}

/**
 * 자기 자신을 가리키는 웹훅 주소인지 검사 (동기 · 실패해도 예외 없음).
 *  ① 경로에 /api/webhooks/boss/ 가 있으면 호스트와 무관하게 자기 참조
 *  ② 호스트가 비서톡 본인 서버(biseotalk.com · www · biseo.apexscalping.com · localhost · 127.0.0.1 …)이면서 /api/ 로 향하면 자기 참조
 */
function isSelfWebhookUrl(raw) {
  if (typeof raw !== 'string') return false;
  const s = raw.trim();
  if (!s) return false;
  if (SELF_BOSS_PATH_RE.test(s)) return true;
  let u;
  try { u = new URL(s); } catch (e) { return false; }
  const host = normalizeHost(u.hostname);
  if (!host || !SELF_WEBHOOK_HOSTS.includes(host)) return false;
  let path = String(u.pathname || '');
  try { path = decodeURIComponent(path); } catch (e) { /* 원문 그대로 검사 */ }
  return SELF_API_PATH_RE.test(path);
}

function validateWebhookUrl(raw) {
  if (isSelfWebhookUrl(raw)) return { ok: false, reason: SELF_BLOCKED_REASON };
  return netguard.validatePublicHttpsUrl(raw, { maxLength: 1000 });
}

function signBody(secret, bodyText) {
  return 'sha256=' + crypto.createHmac('sha256', String(secret)).update(bodyText, 'utf8').digest('hex');
}

/**
 * 웹훅 1건 전송 (실패해도 예외를 던지지 않고 결과 객체 반환)
 * @returns {Promise<{ok:boolean, status:number, error?:string}>}
 */
async function deliver(opts) {
  const fetchImpl = opts.fetchImpl;
  if (typeof fetchImpl !== 'function') return { ok: false, status: 0, error: 'no_fetch' };
  const v = validateWebhookUrl(opts.url);
  if (!v.ok) return { ok: false, status: 0, error: v.reason };
  let host;
  try { host = new URL(v.url).hostname; } catch (e) { return { ok: false, status: 0, error: 'bad_url' }; }
  const check = await netguard.resolvePublicHost(host, opts.lookup);
  if (!check.ok) return { ok: false, status: 0, error: check.reason };

  let bodyText;
  try { bodyText = JSON.stringify(opts.payload === undefined ? {} : opts.payload); } catch (e) { return { ok: false, status: 0, error: 'bad_payload' }; }
  const headers = {
    'Content-Type': 'application/json; charset=utf-8',
    'User-Agent': 'BiseoTalk-Webhook/3.0',
    'X-Biseo-Event': String(opts.event || 'message'),
    'X-Biseo-Delivery': String(opts.deliveryId || ''),
    'X-Biseo-Timestamp': String(typeof opts.nowMs === 'number' ? opts.nowMs : Date.now()),
  };
  if (opts.secret) headers['X-Biseo-Signature'] = signBody(opts.secret, bodyText);

  let res;
  try {
    const timeoutMs = Math.max(50, Number(opts.timeoutMs) || 4000);
    const signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined;
    res = await fetchImpl(v.url, { method: 'POST', headers, body: bodyText, redirect: 'manual', signal });
  } catch (e) {
    const err = e && e.name === 'TimeoutError' ? 'timeout' : (e && e.name === 'AbortError' ? 'timeout' : 'network');
    return { ok: false, status: 0, error: err };
  }
  const status = res && typeof res.status === 'number' ? res.status : 0;
  try { if (res && typeof res.text === 'function') await res.text(); } catch (e) { /* 본문은 쓰지 않음 */ }
  if (status >= 200 && status < 300) return { ok: true, status };
  if (status >= 300 && status < 400) return { ok: false, status, error: 'redirect_blocked' };
  return { ok: false, status, error: 'http_' + status };
}

module.exports = {
  SELF_WEBHOOK_ERROR, SELF_BLOCKED_REASON, SELF_WEBHOOK_MESSAGE, SELF_WEBHOOK_HOSTS,
  isSelfWebhookUrl, validateWebhookUrl, signBody, deliver,
};
