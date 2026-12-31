'use strict';

/**
 * 민감정보 전송 차단 — 메시지를 저장·게시하기 전에 검사한다.
 *  · API 키 패턴 (Gemini AIza..., OpenAI sk-..., Anthropic sk-ant-...)
 *  · 카드번호 의심 패턴 (13~19자리 + Luhn 통과)
 *  · 주민등록번호 패턴
 *  · 비밀번호 / OTP 처럼 보이는 값
 */

function luhnValid(digits) {
  let sum = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (n < 0 || n > 9) return false;
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    alt = !alt;
  }
  return digits.length >= 13 && sum % 10 === 0;
}

function findCardNumber(text) {
  const re = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
  let m;
  while ((m = re.exec(text)) !== null) {
    const digits = m[0].replace(/\D/g, '');
    if (digits.length >= 13 && digits.length <= 19 && luhnValid(digits)) return m[0];
  }
  return null;
}

const RULES = [
  {
    code: 'anthropic_key', label: 'Anthropic API 키',
    reason: 'Claude API 키(sk-ant-…)처럼 보이는 값이 들어 있어요.',
    test: (t) => /\bsk-ant-[A-Za-z0-9_\-]{16,}/.test(t),
  },
  {
    code: 'openai_key', label: 'OpenAI API 키',
    reason: 'OpenAI API 키(sk-…)처럼 보이는 값이 들어 있어요.',
    test: (t) => /\bsk-(?:proj-|svcacct-|admin-|live-)?[A-Za-z0-9_\-]{16,}/.test(t),
  },
  {
    code: 'google_key', label: 'Google(Gemini) API 키',
    reason: 'Gemini API 키(AIza…)처럼 보이는 값이 들어 있어요.',
    test: (t) => /\bAIza[0-9A-Za-z_\-]{20,}\b/.test(t),
  },
  {
    code: 'api_key_generic', label: 'API 키',
    reason: 'API 키처럼 보이는 긴 값이 들어 있어요.',
    test: (t) => /(?:api[\s_-]?key|api\s?키)\s*[:：=는은]?\s*[A-Za-z0-9_\-]{20,}/i.test(t),
  },
  {
    code: 'resident_number', label: '주민등록번호',
    reason: '주민등록번호처럼 보이는 숫자가 들어 있어요.',
    test: (t) => /(?<!\d)\d{6}\s?[-–]\s?\d{7}(?!\d)/.test(t),
  },
  {
    code: 'card_number', label: '카드번호',
    reason: '카드번호처럼 보이는 숫자가 들어 있어요.',
    test: (t) => !!findCardNumber(t) || /(?:카드\s?번호|card\s?number)\s*[:：=는은]?\s*(?:\d[ -]?){12,19}/i.test(t),
  },
  {
    code: 'password', label: '비밀번호',
    reason: '비밀번호처럼 보이는 값이 들어 있어요.',
    test: (t) => /(?:비밀\s?번호|패스워드|암호|password|passwd|pwd)(?:는|은)?\s*[:：=]?\s*(?=\S*\d)\S{4,}/i.test(t),
  },
  {
    code: 'otp', label: '인증번호(OTP)',
    reason: '인증번호(OTP)처럼 보이는 값이 들어 있어요.',
    test: (t) => /(?:otp|인증\s?번호|인증\s?코드|일회용\s?번호)(?:는|은)?\s*[:：=]?\s*\d{4,8}/i.test(t),
  },
];

/**
 * @param {string} text
 * @returns {{blocked:boolean, code?:string, label?:string, reason?:string}}
 */
function checkSensitive(text) {
  const t = String(text === undefined || text === null ? '' : text);
  if (!t.trim()) return { blocked: false };
  for (const rule of RULES) {
    let hit = false;
    try { hit = rule.test(t); } catch (e) { hit = false; }
    if (hit) return { blocked: true, code: rule.code, label: rule.label, reason: rule.reason };
  }
  return { blocked: false };
}

module.exports = { checkSensitive, luhnValid, findCardNumber, RULES };
