'use strict';

/**
 * 비서톡 v3 — 진짜 웹 푸시 (VAPID · RFC 8292 / aes128gcm · RFC 8291) 를 Node 내장 crypto 만으로 구현.
 *  · 외부 패키지(web-push 등) 없음 → 홈서버에 npm install 없이 그대로 배포 가능
 *  · VAPID 키: .env(VAPID_PUBLIC_KEY/VAPID_PRIVATE_KEY) 우선, 없으면 data/vapid.json (0600) 자동 생성·유지
 *  · 페이로드 암호화: P-256 ECDH + HKDF-SHA256 + AES-128-GCM (단일 레코드, 0x02 구분자)
 *  · Authorization: vapid t=<ES256 JWT>, k=<공개키>
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const DEFAULT_SUBJECT = 'mailto:admin@apexscalping.com';
const RECORD_SIZE = 4096;

function b64u(buf) { return Buffer.from(buf).toString('base64url'); }
function fromB64u(s) { return Buffer.from(String(s || ''), 'base64url'); }
function hmacSha256(key, data) { return crypto.createHmac('sha256', key).update(data).digest(); }

function hkdfExtract(salt, ikm) { return hmacSha256(salt, ikm); }
function hkdfExpand(prk, info, length) {
  let out = Buffer.alloc(0);
  let t = Buffer.alloc(0);
  let i = 1;
  while (out.length < length) {
    t = hmacSha256(prk, Buffer.concat([t, info, Buffer.from([i])]));
    out = Buffer.concat([out, t]);
    i++;
  }
  return out.slice(0, length);
}
function hkdf(salt, ikm, info, length) { return hkdfExpand(hkdfExtract(salt, ikm), info, length); }

/** 새 VAPID 키 쌍 (P-256) — base64url 문자열 */
function generateVapidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return {
    publicKey: ecdh.getPublicKey().toString('base64url'), // 65바이트 비압축점 (0x04…)
    privateKey: ecdh.getPrivateKey().toString('base64url'), // 32바이트
  };
}

function isValidVapidPair(publicKey, privateKey) {
  try {
    const pub = fromB64u(publicKey);
    const priv = fromB64u(privateKey);
    if (pub.length !== 65 || pub[0] !== 4 || priv.length !== 32) return false;
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.setPrivateKey(priv);
    return ecdh.getPublicKey().equals(pub);
  } catch (e) { return false; }
}

/**
 * VAPID 키 로드 — 환경변수 우선, 없으면 data/vapid.json (없으면 자동 생성, 권한 0600)
 * @returns {{publicKey:string, privateKey:string, subject:string, source:'env'|'file'|'generated'}|null}
 */
function loadVapidKeys(dataDir, env) {
  const e = env || {};
  const envPub = String(e.VAPID_PUBLIC_KEY || '').trim();
  const envPriv = String(e.VAPID_PRIVATE_KEY || '').trim();
  const envSubject = String(e.VAPID_SUBJECT || '').trim();
  if (envPub && envPriv) {
    if (!isValidVapidPair(envPub, envPriv)) return null;
    return { publicKey: envPub, privateKey: envPriv, subject: envSubject || DEFAULT_SUBJECT, source: 'env' };
  }
  const file = path.join(dataDir, 'vapid.json');
  try {
    if (fs.existsSync(file)) {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (j && isValidVapidPair(j.publicKey, j.privateKey)) {
        return { publicKey: j.publicKey, privateKey: j.privateKey, subject: envSubject || j.subject || DEFAULT_SUBJECT, source: 'file' };
      }
    }
  } catch (e2) { /* 아래에서 새로 생성 */ }
  const keys = generateVapidKeys();
  const record = { publicKey: keys.publicKey, privateKey: keys.privateKey, subject: envSubject || DEFAULT_SUBJECT, createdAt: Date.now() };
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch (e3) { /* Windows 등 chmod 미지원 무시 */ }
  } catch (e4) { return null; }
  return { publicKey: record.publicKey, privateKey: record.privateKey, subject: record.subject, source: 'generated' };
}

function privateKeyObject(vapid) {
  const pub = fromB64u(vapid.publicKey);
  const jwk = {
    kty: 'EC', crv: 'P-256', d: String(vapid.privateKey),
    x: pub.slice(1, 33).toString('base64url'), y: pub.slice(33, 65).toString('base64url'),
  };
  return crypto.createPrivateKey({ key: jwk, format: 'jwk' });
}

/** VAPID Authorization 헤더 값 (RFC 8292 · ES256 JWT) */
function buildVapidAuth(vapid, endpointUrl, nowMs, expSeconds) {
  const aud = new URL(endpointUrl).origin;
  const exp = Math.floor((typeof nowMs === 'number' ? nowMs : Date.now()) / 1000) + (expSeconds || 12 * 3600);
  const header = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud, exp, sub: vapid.subject || DEFAULT_SUBJECT }));
  const input = header + '.' + claims;
  const sig = crypto.sign('sha256', Buffer.from(input, 'utf8'), { key: privateKeyObject(vapid), dsaEncoding: 'ieee-p1363' });
  return 'vapid t=' + input + '.' + sig.toString('base64url') + ', k=' + vapid.publicKey;
}

/** 구독 키 검증 — p256dh(65바이트 비압축 P-256 점 · 곡선 위 점인지 확인) · auth(16바이트) */
function validateSubscriptionKeys(p256dh, auth) {
  let pBuf; let aBuf;
  try { pBuf = fromB64u(p256dh); } catch (e) { return { ok: false, reason: 'bad_p256dh' }; }
  try { aBuf = fromB64u(auth); } catch (e) { return { ok: false, reason: 'bad_auth' }; }
  if (pBuf.length !== 65 || pBuf[0] !== 4) return { ok: false, reason: 'bad_p256dh' };
  if (aBuf.length !== 16) return { ok: false, reason: 'bad_auth' };
  try {
    // P-256 곡선 위의 점인지 OpenSSL 검증 (없는 점이면 import 실패)
    crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: pBuf.slice(1, 33).toString('base64url'), y: pBuf.slice(33, 65).toString('base64url') }, format: 'jwk' });
  } catch (e) { return { ok: false, reason: 'bad_p256dh' }; }
  return { ok: true, p256dh: pBuf.toString('base64url'), auth: aBuf.toString('base64url') };
}

/**
 * RFC 8291 aes128gcm 페이로드 암호화 (단일 레코드).
 * opts.asPrivate / opts.asPublic / opts.salt 를 주면 RFC 테스트 벡터 재현 가능.
 * @returns {Buffer} 헤더(16+salt, 4 rs, 1 idlen, 65 as_public) + 암호문 + 16태그
 */
function encryptPayload(opts) {
  const uaPublic = Buffer.isBuffer(opts.uaPublic) ? opts.uaPublic : fromB64u(opts.uaPublic);
  const authSecret = Buffer.isBuffer(opts.authSecret) ? opts.authSecret : fromB64u(opts.authSecret);
  if (uaPublic.length !== 65 || uaPublic[0] !== 4) throw new Error('bad_ua_public');
  if (authSecret.length !== 16) throw new Error('bad_auth_secret');
  const ecdh = crypto.createECDH('prime256v1');
  if (opts.asPrivate) ecdh.setPrivateKey(Buffer.isBuffer(opts.asPrivate) ? opts.asPrivate : fromB64u(opts.asPrivate));
  else ecdh.generateKeys();
  const asPublic = opts.asPublic ? (Buffer.isBuffer(opts.asPublic) ? opts.asPublic : fromB64u(opts.asPublic)) : ecdh.getPublicKey();
  const salt = opts.salt ? (Buffer.isBuffer(opts.salt) ? opts.salt : fromB64u(opts.salt)) : crypto.randomBytes(16);
  if (salt.length !== 16) throw new Error('bad_salt');
  const ecdhSecret = ecdh.computeSecret(uaPublic);
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info', 'ascii'), Buffer.from([0]), uaPublic, asPublic]);
  const ikm = hkdf(authSecret, ecdhSecret, keyInfo, 32);
  const prk = hkdfExtract(salt, ikm);
  const cek = hkdfExpand(prk, Buffer.concat([Buffer.from('Content-Encoding: aes128gcm', 'ascii'), Buffer.from([0])]), 16);
  const nonce = hkdfExpand(prk, Buffer.concat([Buffer.from('Content-Encoding: nonce', 'ascii'), Buffer.from([0])]), 12);
  const plaintext = Buffer.isBuffer(opts.plaintext) ? opts.plaintext : Buffer.from(String(opts.plaintext), 'utf8');
  const record = Buffer.concat([plaintext, Buffer.from([0x02])]);
  if (record.length + 16 > RECORD_SIZE) throw new Error('payload_too_large');
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const enc = Buffer.concat([cipher.update(record), cipher.final()]);
  const tag = cipher.getAuthTag();
  const header = Buffer.alloc(21 + asPublic.length);
  salt.copy(header, 0, 0, 16);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(asPublic.length, 20);
  asPublic.copy(header, 21);
  return Buffer.concat([header, enc, tag]);
}

/** 푸시 서비스로 보낼 요청 (URL · 헤더 · 암호문 본문) */
function buildPushRequest(opts) {
  const sub = opts.subscription || {};
  const payload = typeof opts.payload === 'string' ? opts.payload : JSON.stringify(opts.payload);
  const body = encryptPayload({ plaintext: payload, uaPublic: sub.p256dh, authSecret: sub.auth });
  const headers = {
    'Content-Type': 'application/octet-stream',
    'Content-Encoding': 'aes128gcm',
    'TTL': String(opts.ttl || 24 * 60 * 60),
    'Urgency': opts.urgency || 'normal',
    'Authorization': buildVapidAuth(opts.vapid, sub.endpoint, opts.nowMs),
    'User-Agent': 'BiseoTalk-WebPush/3.0',
  };
  return { url: sub.endpoint, headers, body };
}

module.exports = {
  DEFAULT_SUBJECT, RECORD_SIZE,
  generateVapidKeys, isValidVapidPair, loadVapidKeys, buildVapidAuth,
  validateSubscriptionKeys, encryptPayload, buildPushRequest,
  hkdfExtract, hkdfExpand, hkdf,
};
