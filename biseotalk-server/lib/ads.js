'use strict';

/**
 * 비서톡 — Google AdSense 광고 설정 도우미 (2027-01-02)
 *  · app_settings 'adsense' JSON 값의 기본값·정규화·검증·ads.txt 생성·스니펫 안전 파서.
 *  · 임의의 원시 HTML/<script> 는 절대 저장하지 않는다 — 게시자 ID(ca-pub-숫자)와
 *    광고 단위 ID(data-ad-slot 숫자)만 검증해서 보관한다.
 *  · 모든 기본값은 OFF — 승인 전에는 빈 광고 칸이 보이지 않는다.
 */

const PUBLISHER_RE = /^ca-pub-\d{10,20}$/;
const SLOT_RE = /^\d{6,20}$/;
const SLOT_KEYS = ['homeFooter', 'roomTop', 'shareFooter'];
const MAX_ADS_TXT = 4000;
const MAX_SNIPPET = 6000;
const MAX_ADS_TXT_LINES = 200;
const ADS_TXT_LINE_RE = /^((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}),\s*(pub-\d{10,20}|(?!pub-)[A-Za-z0-9_-]{3,40}),\s*(DIRECT|RESELLER),\s*([0-9A-Fa-f]{8,32})$/;
const ADS_TXT_UNSAFE_RE = /[<>"'`\\\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function defaultSettings() {
  return {
    enabled: false,
    publisherId: '',
    autoAdsEnabled: false,
    adsTxt: '',
    slots: {
      homeFooter: { enabled: false, slotId: '' },
      roomTop: { enabled: false, slotId: '' },
      shareFooter: { enabled: false, slotId: '' },
    },
  };
}

function adsError(code, message) {
  const e = new Error(message);
  e.status = 400;
  e.code = code;
  e.expose = true;
  return e;
}

/** 저장 값(JSON)을 안전하게 읽어 기본값과 합친다 — 알 수 없는 값은 모두 기본값(OFF/빈 값)으로 떨어뜨린다 */
function normalizeStored(raw) {
  const out = defaultSettings();
  if (!raw || typeof raw !== 'object') return out;
  out.enabled = raw.enabled === true;
  out.autoAdsEnabled = raw.autoAdsEnabled === true;
  if (typeof raw.publisherId === 'string' && PUBLISHER_RE.test(raw.publisherId.trim())) out.publisherId = raw.publisherId.trim();
  if (typeof raw.adsTxt === 'string') {
    const t = normalizeAdsTxtText(raw.adsTxt);
    if (t && validateAdsTxt(t).ok) out.adsTxt = t;
  }
  const slots = raw.slots && typeof raw.slots === 'object' ? raw.slots : {};
  for (const key of SLOT_KEYS) {
    const s = slots[key] && typeof slots[key] === 'object' ? slots[key] : {};
    const slotId = typeof s.slotId === 'string' ? s.slotId.trim() : '';
    out.slots[key] = {
      enabled: s.enabled === true && SLOT_RE.test(slotId),
      slotId: SLOT_RE.test(slotId) ? slotId : '',
    };
  }
  return out;
}

function normalizeAdsTxtText(text) {
  return String(text || '').replace(/\r\n?/g, '\n').replace(/[ \t]+$/gm, '').trim();
}

/** ads.txt 검증 — 잘못된 도메인·형식·위험 문자를 400 오류로 거른다 */
function validateAdsTxt(text) {
  const t = normalizeAdsTxtText(text);
  if (!t) return { ok: true, value: '' };
  if (t.length > MAX_ADS_TXT) {
    return { ok: false, code: 'ads_txt_too_long', message: 'ads.txt 는 ' + MAX_ADS_TXT + '자 안으로 적어 주세요.' };
  }
  if (ADS_TXT_UNSAFE_RE.test(t)) {
    return { ok: false, code: 'bad_ads_txt', message: 'ads.txt 에는 <, >, 따옴표 같은 특수문자를 넣을 수 없어요. 예: google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0' };
  }
  const lines = t.split('\n');
  if (lines.length > MAX_ADS_TXT_LINES) {
    return { ok: false, code: 'ads_txt_too_long', message: 'ads.txt 줄은 ' + MAX_ADS_TXT_LINES + '줄 안으로 적어 주세요.' };
  }
  const cleaned = [];
  let records = 0;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      if (line.length > 300) return { ok: false, code: 'bad_ads_txt', message: 'ads.txt 주석 줄이 너무 길어요(300자 이내).' };
      cleaned.push(line);
      continue;
    }
    if (ADS_TXT_UNSAFE_RE.test(line)) {
      return { ok: false, code: 'bad_ads_txt', message: 'ads.txt 형식이 올바르지 않아요. 예: google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0' };
    }
    const m = ADS_TXT_LINE_RE.exec(line);
    if (!m) {
      return { ok: false, code: 'bad_ads_txt', message: 'ads.txt 형식이 올바르지 않아요. 예: google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0' };
    }
    const domain = m[1].toLowerCase();
    // 안전한 도메인만: 소문자·숫자·하이픈·점, 길이 253 이하, TLD 2자 이상
    if (domain.length > 253 || /\.\./.test(domain) || /^-|-$/.test(domain)) {
      return { ok: false, code: 'bad_ads_txt', message: 'ads.txt 도메인 주소가 올바르지 않아요.' };
    }
    records++;
    cleaned.push(domain + ', ' + m[2] + ', ' + m[3] + ', ' + m[4]);
  }
  if (!records) return { ok: false, code: 'bad_ads_txt', message: 'ads.txt 에는 광고 판매자 줄이 1개 이상 있어야 해요. 예: google.com, pub-1234567890123456, DIRECT, f08c47fec0942fa0' };
  return { ok: true, value: cleaned.join('\n') };
}

/** 자동 생성 ads.txt 한 줄 (게시자 ID 가 ca-pub-숫자 일 때만) */
function autoAdsTxtLine(publisherId) {
  if (typeof publisherId !== 'string') return '';
  const p = publisherId.trim();
  if (!PUBLISHER_RE.test(p)) return '';
  return 'google.com, pub-' + p.slice('ca-pub-'.length) + ', DIRECT, f08c47fec0942fa0';
}

/** 최종 ads.txt — 저장된 덮어쓰기 우선, 없으면 자동 생성, 둘 다 없으면 '' */
function buildAdsTxt(settings) {
  const s = settings || {};
  const custom = typeof s.adsTxt === 'string' ? normalizeAdsTxtText(s.adsTxt) : '';
  if (custom) {
    const v = validateAdsTxt(custom);
    if (v.ok && v.value) return v.value + '\n';
  }
  const auto = autoAdsTxtLine(s.publisherId || '');
  return auto ? auto + '\n' : '';
}

/** 공개 설정 — 마스터 스위치가 꺼져 있으면 { enabled:false } 만 내려준다 */
function publicConfig(settings) {
  const s = settings || {};
  if (s.enabled !== true) return { enabled: false };
  const outSlots = {};
  for (const key of SLOT_KEYS) {
    const slot = s.slots && s.slots[key] ? s.slots[key] : {};
    const slotId = typeof slot.slotId === 'string' && SLOT_RE.test(slot.slotId) ? slot.slotId : '';
    outSlots[key] = { enabled: slot.enabled === true && !!slotId, slotId };
  }
  const publisherId = typeof s.publisherId === 'string' && PUBLISHER_RE.test(s.publisherId) ? s.publisherId : '';
  return {
    enabled: true,
    publisherId,
    autoAdsEnabled: s.autoAdsEnabled === true,
    slots: outSlots,
  };
}

/** 루트 슬롯 키 검증 */
function assertSlotKey(key) {
  return SLOT_KEYS.includes(key);
}

/**
 * 관리자 PATCH 본문 검증 — 현재 설정을 기준으로 부분 갱신 병합.
 * 실패 시 { ok:false, status:400, code, message } 를 돌려준다. (원시 HTML 은 절대 통과하지 못한다)
 */
function applyPatch(current, body) {
  const cur = normalizeStored(current);
  const b = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const next = {
    enabled: cur.enabled,
    publisherId: cur.publisherId,
    autoAdsEnabled: cur.autoAdsEnabled,
    adsTxt: cur.adsTxt,
    slots: {
      homeFooter: { enabled: cur.slots.homeFooter.enabled, slotId: cur.slots.homeFooter.slotId },
      roomTop: { enabled: cur.slots.roomTop.enabled, slotId: cur.slots.roomTop.slotId },
      shareFooter: { enabled: cur.slots.shareFooter.enabled, slotId: cur.slots.shareFooter.slotId },
    },
  };
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== 'boolean') return { ok: false, code: 'bad_enabled', message: '애드센스 켜기/끄기는 true 또는 false 로 보내 주세요.' };
    next.enabled = b.enabled;
  }
  if (b.autoAdsEnabled !== undefined) {
    if (typeof b.autoAdsEnabled !== 'boolean') return { ok: false, code: 'bad_auto_ads', message: '자동 광고 켜기/끄기는 true 또는 false 로 보내 주세요.' };
    next.autoAdsEnabled = b.autoAdsEnabled;
  }
  if (b.publisherId !== undefined) {
    if (typeof b.publisherId !== 'string') return { ok: false, code: 'bad_publisher_id', message: '게시자 ID는 글자로 적어 주세요. 예: ca-pub-1234567890123456' };
    const raw = b.publisherId.trim();
    if (raw.length > 60) return { ok: false, code: 'bad_publisher_id', message: '게시자 ID가 너무 길어요. 예: ca-pub-1234567890123456' };
    if (raw && !PUBLISHER_RE.test(raw)) {
      return { ok: false, code: 'bad_publisher_id', message: '게시자 ID는 ca-pub- 뒤에 숫자 10~20자리여야 해요. 예: ca-pub-1234567890123456' };
    }
    next.publisherId = raw;
  }
  if (b.adsTxt !== undefined) {
    if (typeof b.adsTxt !== 'string') return { ok: false, code: 'bad_ads_txt', message: 'ads.txt 내용은 글자로 적어 주세요.' };
    if (b.adsTxt.length > MAX_ADS_TXT + 10) return { ok: false, code: 'ads_txt_too_long', message: 'ads.txt 는 ' + MAX_ADS_TXT + '자 안으로 적어 주세요.' };
    const v = validateAdsTxt(b.adsTxt);
    if (!v.ok) return v;
    next.adsTxt = v.value;
  }
  if (b.slots !== undefined) {
    if (!b.slots || typeof b.slots !== 'object' || Array.isArray(b.slots)) {
      return { ok: false, code: 'bad_slots', message: '광고 위치 설정 형식이 올바르지 않아요.' };
    }
    const incomingKeys = Object.keys(b.slots);
    for (const key of incomingKeys) {
      if (!assertSlotKey(key)) return { ok: false, code: 'bad_slot_key', message: '알 수 없는 광고 위치예요: ' + String(key).slice(0, 30) };
    }
    for (const key of SLOT_KEYS) {
      if (b.slots[key] === undefined) continue;
      const inc = b.slots[key];
      if (!inc || typeof inc !== 'object' || Array.isArray(inc)) {
        return { ok: false, code: 'bad_slot', message: '광고 위치 설정 형식이 올바르지 않아요.' };
      }
      if (inc.enabled !== undefined) {
        if (typeof inc.enabled !== 'boolean') return { ok: false, code: 'bad_slot', message: '광고 위치 켜기/끄기는 true 또는 false 로 보내 주세요.' };
        next.slots[key].enabled = inc.enabled;
      }
      if (inc.slotId !== undefined) {
        if (typeof inc.slotId !== 'string') return { ok: false, code: 'bad_slot_id', message: '광고 단위 ID(data-ad-slot)는 숫자로 적어 주세요.' };
        const raw = inc.slotId.trim();
        if (raw.length > 40) return { ok: false, code: 'bad_slot_id', message: '광고 단위 ID가 너무 길어요. 숫자 6~20자리로 적어 주세요.' };
        if (raw && !SLOT_RE.test(raw)) {
          return { ok: false, code: 'bad_slot_id', message: '광고 단위 ID(data-ad-slot)는 숫자 6~20자리여야 해요. 예: 1234567890' };
        }
        next.slots[key].slotId = raw;
      }
    }
  }
  for (const key of SLOT_KEYS) {
    const s = next.slots[key];
    if (!SLOT_RE.test(s.slotId)) { s.enabled = false; s.slotId = ''; }
    if (!s.slotId) s.enabled = false;
  }
  return { ok: true, settings: next };
}

/**
 * Google AdSense 코드 스니펫에서 게시자 ID(ca-pub-…)와 data-ad-slot 숫자만 안전하게 뽑는다.
 * · 원시 HTML·스크립트는 절대 저장하거나 돌려주지 않는다 — 정규식으로 뽑은 두 값만 반환.
 */
function parseSnippet(text) {
  if (typeof text !== 'string') return { ok: false, code: 'bad_snippet', message: '붙여넣은 코드를 글자로 읽지 못했어요.' };
  if (text.length > MAX_SNIPPET) return { ok: false, code: 'snippet_too_long', message: '붙여넣은 코드가 너무 길어요(' + MAX_SNIPPET + '자 이내).' };
  const pubMatch = /ca-pub-\d{10,20}/.exec(text);
  const publisherId = pubMatch ? pubMatch[0] : '';
  let slotId = '';
  const slotAttr = /data-ad-slot\s*=\s*["']?\s*(\d{6,20})/.exec(text);
  if (slotAttr) slotId = slotAttr[1];
  else {
    const slotJson = /["']?slotId["']?\s*[:=]\s*["']?(\d{6,20})/.exec(text);
    if (slotJson) slotId = slotJson[1];
  }
  return { ok: true, publisherId, slotId };
}

module.exports = {
  PUBLISHER_RE,
  SLOT_RE,
  SLOT_KEYS,
  MAX_ADS_TXT,
  MAX_SNIPPET,
  defaultSettings,
  normalizeStored,
  normalizeAdsTxtText,
  validateAdsTxt,
  autoAdsTxtLine,
  buildAdsTxt,
  publicConfig,
  applyPatch,
  parseSnippet,
  adsError,
};
