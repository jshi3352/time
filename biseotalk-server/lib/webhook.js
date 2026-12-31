'use strict';

/**
 * 비서톡 v3 — 외부 비서 아웃바운드 웹훅
 *  · https:// 공개 주소만 (netguard 로 SSRF 차단 · 전송 직전 DNS 재확인)
 *  · 본문 JSON 원문에 HMAC-SHA256 서명 → X-Biseo-Signature: sha256=<hex>
 *  · 타임아웃(기본 4초) · 리다이렉트 차단(3xx 실패) · 실패해도 채팅방에는 영향 없음
 */
const crypto = require('crypto');
const netguard = require('./netguard');

function validateWebhookUrl(raw) {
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

module.exports = { validateWebhookUrl, signBody, deliver };
