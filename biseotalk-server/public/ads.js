'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 Google AdSense 광고 표시 (2027-01-02 · CSP script-src 'self' 안전)
   · /api/ads/config 로 공개 설정을 읽어 enabled && publisherId && 쿠키동의 'all' 일 때만
     공식 https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js 를 불러온다.
   · 광고 자리는 관리자에서 켜고 숫자 data-ad-slot 이 있을 때만 보여 준다 (기본 전부 숨김 · 빈 칸 0개).
   · /admin.html 에서는 절대 불러오지 않는다.
   · 쿠키 동의 '필수만 허용'(essential) 이면 광고 스크립트를 아예 불러오지 않는다.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  var CONSENT_KEY = 'biseotalk_cookie_consent_v1';
  var ADS_SCRIPT_BASE = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';
  var SLOT_SELECTORS = {
    homeFooter: '#ad-slot-home-footer',
    roomTop: '#ad-slot-room-top',
    shareFooter: '#ad-slot-share-footer',
  };
  var state = { config: null, renderedKey: '', scriptLoaded: false };

  function isAdminPath() {
    return /^\/admin(?:\.html)?(?:\/|$)/.test(String(window.location.pathname || ''));
  }

  /** localStorage 'biseotalk_cookie_consent_v1' → 'all' | 'essential' | '' */
  function consentChoice() {
    try {
      var raw = window.localStorage.getItem(CONSENT_KEY);
      if (!raw) return '';
      try {
        var o = JSON.parse(raw);
        if (o && (o.choice === 'all' || o.choice === 'essential')) return o.choice;
      } catch (e) { /* 문자열 형식도 허용 */ }
      if (raw === 'all' || raw === 'essential') return raw;
    } catch (e2) { /* ignore */ }
    return '';
  }

  function hideAllSlots() {
    for (var key in SLOT_SELECTORS) {
      if (!Object.prototype.hasOwnProperty.call(SLOT_SELECTORS, key)) continue;
      var box = document.querySelector(SLOT_SELECTORS[key]);
      if (!box) continue;
      while (box.firstChild) box.removeChild(box.firstChild);
      box.hidden = true;
      box.setAttribute('hidden', '');
    }
  }

  function loadAdSenseScript(client) {
    if (state.scriptLoaded) return;
    var existing = document.querySelector('script[data-biseo-ads="1"]');
    if (existing) { state.scriptLoaded = true; return; }
    var s = document.createElement('script');
    s.async = true;
    s.src = ADS_SCRIPT_BASE + '?client=' + encodeURIComponent(client);
    s.setAttribute('crossorigin', 'anonymous');
    s.setAttribute('data-biseo-ads', '1');
    (document.head || document.documentElement).appendChild(s);
    state.scriptLoaded = true;
  }

  function renderSlot(key, client, slotId) {
    var box = document.querySelector(SLOT_SELECTORS[key]);
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    var ins = document.createElement('ins');
    ins.className = 'adsbygoogle';
    ins.style.display = 'block';
    ins.setAttribute('data-ad-client', client);
    ins.setAttribute('data-ad-slot', slotId);
    ins.setAttribute('data-ad-format', 'auto');
    ins.setAttribute('data-full-width-responsive', 'true');
    box.appendChild(ins);
    box.hidden = false;
    box.removeAttribute('hidden');
    try {
      (window.adsbygoogle = window.adsbygoogle || []).push({});
    } catch (e) { /* 광고 차단기 등에서 막혀도 페이지는 정상 */ }
  }

  function apply() {
    if (isAdminPath()) return;
    var cfg = state.config;
    var choice = consentChoice();
    if (!cfg || cfg.enabled !== true || !cfg.publisherId || choice !== 'all') {
      hideAllSlots();
      state.renderedKey = '';
      return;
    }
    var slots = cfg.slots || {};
    var keys = ['homeFooter', 'roomTop', 'shareFooter'];
    var active = [];
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      var s = slots[k];
      if (s && s.enabled === true && /^\d{6,20}$/.test(String(s.slotId || ''))) active.push(k);
    }
    if (!cfg.autoAdsEnabled && !active.length) {
      hideAllSlots();
      state.renderedKey = '';
      return;
    }
    var renderKey = JSON.stringify({ p: cfg.publisherId, a: !!cfg.autoAdsEnabled, s: active.map(function (k) { return k + ':' + slots[k].slotId; }) });
    if (state.renderedKey === renderKey) return;
    state.renderedKey = renderKey;
    loadAdSenseScript(cfg.publisherId);
    hideAllSlots();
    for (var j = 0; j < active.length; j++) {
      var key = active[j];
      renderSlot(key, cfg.publisherId, String(slots[key].slotId));
    }
  }

  function fetchConfig() {
    if (isAdminPath()) { hideAllSlots(); return; }
    if (typeof window.fetch !== 'function') return;
    window.fetch('/api/ads/config', { cache: 'no-store', credentials: 'omit' })
      .then(function (res) { return res.ok ? res.json() : { enabled: false }; })
      .then(function (data) { state.config = data || { enabled: false }; apply(); })
      .catch(function () { state.config = { enabled: false }; hideAllSlots(); });
  }

  window.addEventListener('biseo:cookie-consent', function () {
    if (state.config) apply();
    else fetchConfig();
  });
  window.addEventListener('storage', function (ev) { if (!ev || ev.key === CONSENT_KEY) apply(); });

  window.BiseoAds = {
    refresh: fetchConfig,
    apply: apply,
    consentChoice: consentChoice,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fetchConfig);
  else fetchConfig();
})();
