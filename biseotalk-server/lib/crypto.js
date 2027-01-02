'use strict';

/**
 * 비서톡 암호화·토큰 유틸
 *  · API 키 저장: AES-256-GCM (BISEO_MASTER_KEY 환경변수, 미설정 시 data/.master.key 랜덤 생성 0600)
 *  · 세션 토큰·방장 열쇠·초대 코드는 해시(sha256)만 DB에 저장하고 timingSafeEqual 로 비교
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const SCRYPT_SALT = 'biseotalk-master-key-v1';

/** 마스터 키 로드: 32바이트 Buffer 반환 */
function loadMasterKey(dataDir, envValue) {
  const raw = envValue === undefined || envValue === null ? '' : String(envValue).trim();
  if (raw) {
    if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
    if (/^[A-Za-z0-9+/_-]{43,44}$/.test(raw)) {
      const b = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
      if (b.length === 32) return b;
    }
    // 사람이 읽는 문자열이면 scrypt 로 32바이트 키 유도
    return crypto.scryptSync(raw, SCRYPT_SALT, 32);
  }
  const file = path.join(dataDir, '.master.key');
  if (fs.existsSync(file)) {
    const t = fs.readFileSync(file, 'utf8').trim();
    if (/^[0-9a-fA-F]{64}$/.test(t)) return Buffer.from(t, 'hex');
    if (t) return crypto.scryptSync(t, SCRYPT_SALT, 32);
  }
  const key = crypto.randomBytes(32);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, key.toString('hex') + '\n', { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch (e) { /* Windows 등 chmod 미지원 무시 */ }
  return key;
}

/** AES-256-GCM 암호화 → 'v1:<iv b64>:<tag b64>:<cipher b64>' */
function encrypt(plain, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw new Error('master key must be 32 bytes');
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return 'v1:' + iv.toString('base64') + ':' + tag.toString('base64') + ':' + enc.toString('base64');
}

function decrypt(payload, key) {
  const parts = String(payload || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('bad ciphertext');
  const iv = Buffer.from(parts[1], 'base64');
  const tag = Buffer.from(parts[2], 'base64');
  const enc = Buffer.from(parts[3], 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(enc), decipher.final()]).toString('utf8');
}

function sha256(s) {
  return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex');
}

/** 저장된 해시(hex)와 원문을 timingSafeEqual 로 비교 */
function equalHash(plain, storedHex) {
  try {
    const a = crypto.createHash('sha256').update(String(plain), 'utf8').digest();
    const b = Buffer.from(String(storedHex || ''), 'hex');
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(a, b);
  } catch (e) { return false; }
}

/** 두 원문 문자열을 해시 후 timingSafeEqual 로 비교 */
function safeEqualText(a, b) {
  return equalHash(a, sha256(b));
}

function randomToken(prefix, bytes) {
  return prefix + crypto.randomBytes(bytes || 24).toString('base64url');
}

function randomId(prefix, bytes) {
  return prefix + crypto.randomBytes(bytes || 8).toString('hex');
}

/** 초대 코드: 헷갈리는 글자(0/O,1/I/L) 뺀 10자리 */
function randomInvite(len) {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const buf = crypto.randomBytes(len || 10);
  let s = '';
  for (let i = 0; i < buf.length; i++) s += chars[buf[i] % chars.length];
  return s;
}

/** 키 힌트: 뒤 4자리만 마스킹 표시 (평문·앞자리 미노출) */
function maskKeyHint(key) {
  const s = String(key || '');
  if (s.length < 8) return '••••';
  return '••••' + s.slice(-4);
}

/** 오류 메시지에 API 키가 섞여 나가지 않도록 가리기 */
function scrubSecret(text, secret) {
  let out = String(text === undefined || text === null ? '' : text);
  if (secret) out = out.split(String(secret)).join('••••');
  out = out.replace(/([?&]key=)[^&\s"']+/gi, '$1••••');
  out = out.replace(/AIza[0-9A-Za-z_\-]{10,}/g, '••••');
  out = out.replace(/sk-[A-Za-z0-9_\-]{10,}/g, '••••');
  // 2027-01-02 — 개인 웹훅 토큰(whk_…)이 로그·오류 메시지에 남지 않도록 가리기
  out = out.replace(/whk_[A-Za-z0-9_\-]{10,}/g, 'whk_••••');
  return out;
}

module.exports = {
  loadMasterKey, encrypt, decrypt, sha256, equalHash, safeEqualText,
  randomToken, randomId, randomInvite, maskKeyHint, scrubSecret,
};
