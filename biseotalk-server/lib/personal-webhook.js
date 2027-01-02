'use strict';

/**
 * 비서톡 — 구글 로그인 사용자별 개인 웹훅 도우미 (2027-01-02)
 *  · 토큰: whk_ + 32자리(base64url, 24바이트 암호학적 난수)
 *  · DB 에는 sha256 해시(timingSafeEqual 비교) + AES-256-GCM 암호문만 저장 (평문 저장 안 함)
 *  · 수신 엔드포인트 POST /api/webhooks/boss/:token
 *      - sender 가 '최종보스' 일 때만 처리 (AI·시스템 답장은 절대 재발사하지 않는다)
 *      - messageId 기준 중복 처리 방지(Idempotency)
 *      - 사용자 계정별 분당 요청 제한(메모리 슬라이딩 윈도우)
 */
const crypto = require('crypto');

const TOKEN_PREFIX = 'whk_';
const TOKEN_BYTES = 24; // base64url 32 글자
const TOKEN_RE = /^whk_[A-Za-z0-9_-]{32,128}$/;
const BOSS_SENDER = '최종보스';
const DEFAULT_RATE_LIMIT = 60; // 계정당 1분 최대 요청 수
const DEFAULT_RATE_WINDOW_MS = 60 * 1000;
const MAX_BODY_LEN = 4000;

function generateToken() {
  return TOKEN_PREFIX + crypto.randomBytes(TOKEN_BYTES).toString('base64url');
}

function isTokenFormat(token) {
  return typeof token === 'string' && TOKEN_RE.test(token);
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token), 'utf8').digest('hex');
}

function cleanStr(v, max) {
  if (typeof v !== 'string') return '';
  const s = v.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  return max ? s.slice(0, max) : s;
}

/**
 * 수신 본문 정규화 — roomId · sender · messageId · body(내용)
 *  · roomId: roomId 또는 room_id
 *  · messageId: messageId 또는 message_id (없으면 서버가 새로 발급)
 *  · body: body · message · text · content 중 처음으로 온 문자열
 *  · body 가 4000자를 넘으면 tooLong=true (라우트에서 400 처리)
 */
function normalizeInbound(raw) {
  const b = raw && typeof raw === 'object' ? raw : {};
  const roomId = cleanStr(b.roomId !== undefined ? b.roomId : b.room_id, 64);
  const sender = cleanStr(b.sender, 40);
  const messageId = cleanStr(b.messageId !== undefined ? b.messageId : b.message_id, 80);
  let bodyRaw = '';
  for (const k of ['body', 'message', 'text', 'content']) {
    if (typeof b[k] === 'string' && b[k].trim()) { bodyRaw = b[k]; break; }
  }
  const tooLong = bodyRaw.length > MAX_BODY_LEN;
  const body = tooLong ? cleanStr(bodyRaw.slice(0, MAX_BODY_LEN), MAX_BODY_LEN) : cleanStr(bodyRaw, MAX_BODY_LEN);
  return { roomId, sender, messageId, body, tooLong };
}

/** 계정별 슬라이딩 윈도우 요청 제한 (메모리 · 서버 재시작 시 초기화) */
class RateLimiter {
  constructor(opts) {
    const o = opts || {};
    this.limit = Math.max(1, Math.floor(Number(o.limit) || DEFAULT_RATE_LIMIT));
    this.windowMs = Math.max(100, Math.floor(Number(o.windowMs) || DEFAULT_RATE_WINDOW_MS));
    this.now = typeof o.now === 'function' ? o.now : () => Date.now();
    this.hits = new Map();
  }

  /** 1회 요청 기록. { allowed, remaining, retryAfterSec } */
  hit(key) {
    const k = String(key || '');
    const t = this.now();
    const cutoff = t - this.windowMs;
    let arr = this.hits.get(k) || [];
    if (arr.length && arr[0] <= cutoff) arr = arr.filter((x) => x > cutoff);
    if (arr.length >= this.limit) {
      this.hits.set(k, arr);
      const retryAfterSec = Math.max(1, Math.ceil((arr[0] + this.windowMs - t) / 1000));
      return { allowed: false, remaining: 0, retryAfterSec };
    }
    arr.push(t);
    this.hits.set(k, arr);
    // 오래된 키 정리 (메모리 누수 방지)
    if (this.hits.size > 2000) {
      for (const [kk, v] of this.hits) {
        if (!v.length || v[v.length - 1] <= cutoff) this.hits.delete(kk);
      }
    }
    return { allowed: true, remaining: this.limit - arr.length, retryAfterSec: 0 };
  }

  reset(key) {
    if (key === undefined) this.hits.clear();
    else this.hits.delete(String(key));
  }
}

module.exports = {
  TOKEN_PREFIX, TOKEN_BYTES, BOSS_SENDER, DEFAULT_RATE_LIMIT, DEFAULT_RATE_WINDOW_MS, MAX_BODY_LEN,
  generateToken, isTokenFormat, hashToken, normalizeInbound, RateLimiter,
};
