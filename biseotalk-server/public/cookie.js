'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 쿠키 동의 배너 (2027-01-02)
   · 첫 방문 시 화면 하단에 얇게 뜨는 동의 바 (방 만들기·채팅 입력을 가리지 않음)
   · 선택: 'essential'(필수만 허용) | 'all'(모두 허용 — Google 광고 쿠키 포함)
   · 저장: localStorage 'biseotalk_cookie_consent_v1' = {"choice":"all|essential","ts":시각}
   · 로그인(Google) 상태면 같은 선택을 계정에도 저장해, 폰·PC·다른 브라우저 어디서 열어도
     한 번만 누르면 배너가 다시 뜨지 않는다 (2027-01-03).
   · 광고 스크립트(ads.js)는 이 선택을 읽어 'all' 일 때만 불러온다.
   · CSP script-src 'self' 유지 — 인라인 스크립트 없음, 모든 문구는 textContent 로만.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  var KEY = 'biseotalk_cookie_consent_v1';
  var SESSION_KEY = 'biseo.session'; /* app.js · feedback.js 와 같은 로그인 세션 키 */
  var BANNER_ID = 'cookie-banner';
  var SETTINGS_SELECTOR = '#btn-cookie-settings, .js-cookie-settings';

  /* 🌐 KO/EN — i18n.js 가 있으면 문구를 tr() 로 번역 (사용자 입력 없음) */
  function T(s) {
    try { return (window.BiseoI18n && typeof window.BiseoI18n.tr === 'function') ? window.BiseoI18n.tr(s) : s; } catch (e) { return s; }
  }

  function readConsent() {
    try {
      var raw = window.localStorage.getItem(KEY);
      if (!raw) return null;
      try {
        var parsed = JSON.parse(raw);
        if (parsed && (parsed.choice === 'all' || parsed.choice === 'essential')) {
          return { choice: parsed.choice, ts: Number(parsed.ts) || 0 };
        }
      } catch (e) { /* 아래 문자열 형식도 허용 */ }
      if (raw === 'all' || raw === 'essential') return { choice: raw, ts: 0 };
    } catch (e) { /* 저장소 접근 불가 */ }
    return null;
  }

  function choice() {
    var c = readConsent();
    return c ? c.choice : '';
  }

  function notify(c) {
    try {
      var ev;
      if (typeof window.CustomEvent === 'function') ev = new window.CustomEvent('biseo:cookie-consent', { detail: { choice: c } });
      else { ev = document.createEvent('CustomEvent'); ev.initCustomEvent('biseo:cookie-consent', false, false, { choice: c }); }
      window.dispatchEvent(ev);
    } catch (e) { /* ignore */ }
    try { if (window.BiseoAds && typeof window.BiseoAds.apply === 'function') window.BiseoAds.apply(); } catch (e1) { /* ignore */ }
    try { syncSettingsButtons(); } catch (e2) { /* ignore */ }
  }

  function save(c) {
    if (c !== 'all' && c !== 'essential') return;
    try { window.localStorage.setItem(KEY, JSON.stringify({ choice: c, ts: Date.now() })); } catch (e) { /* ignore */ }
    hideBanner();
    notify(c);
    pushConsentToAccount(c);
  }

  /* ── 로그인 계정 동기화 (2027-01-03) ──────────────────────────────
     · 로그인한 회원이면 같은 선택을 계정에도 저장 → 다른 기기·브라우저에서도 배너가 다시 뜨지 않는다.
     · 비로그인 방문자는 기존처럼 localStorage 만 쓴다 (계정 요청 없음).
     · 서버가 바쁘거나 실패해도 화면·배너는 절대 막지 않는다 (조용히 무시). */
  function readSessionToken() {
    try { return window.localStorage.getItem(SESSION_KEY) || ''; } catch (e) { return ''; }
  }

  function pushConsentToAccount(c) {
    var tok = readSessionToken();
    if (!tok || (c !== 'all' && c !== 'essential')) return Promise.resolve(false);
    try {
      return window.fetch('/api/auth/cookie-consent', {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + tok },
        body: JSON.stringify({ consent: c }),
      }).then(function (res) { return !!(res && res.ok); }).catch(function () { return false; });
    } catch (e) { return Promise.resolve(false); }
  }

  /** 이 기기와 로그인 계정의 쿠키 동의를 맞춘다.
      · 이 기기에 선택이 없고 계정에 저장된 선택이 있으면 → 이 기기에 저장하고 배너를 숨긴다.
      · 이 기기에 선택이 있는데 계정이 비어 있으면 → 계정에 한 번 올려 둔다. */
  function syncFromServer() {
    var tok = readSessionToken();
    if (!tok) return Promise.resolve(null);
    try {
      return window.fetch('/api/me', { headers: { 'Authorization': 'Bearer ' + tok }, cache: 'no-store' })
        .then(function (res) { return res && res.ok ? res.json() : null; })
        .then(function (data) {
          if (!data || !data.user) return null;
          var server = (data.user.cookieConsent === 'all' || data.user.cookieConsent === 'essential') ? data.user.cookieConsent : '';
          var local = readConsent();
          if (server) {
            /* 계정 값이 이 기기의 선택보다 최신이면(다른 기기에서 바꿨으면) 계정 값을 따른다 */
            var serverAt = Number(data.user.cookieConsentAt) || 0;
            if (!local || serverAt > (Number(local.ts) || 0)) {
              var rec = { choice: server, ts: serverAt || Date.now() };
              try { window.localStorage.setItem(KEY, JSON.stringify(rec)); } catch (e) { /* ignore */ }
              hideBanner();
              notify(server);
              return { choice: server, source: 'account' };
            }
            return { choice: local.choice, source: 'local' };
          }
          if (local) {
            return pushConsentToAccount(local.choice).then(function (ok) { return { choice: local.choice, source: 'pushed', ok: ok }; });
          }
          return null;
        })
        .catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }

  function make(tag, props, text) {
    var n = document.createElement(tag);
    if (props) {
      for (var k in props) {
        if (!Object.prototype.hasOwnProperty.call(props, k)) continue;
        if (k === 'class') n.className = props[k];
        else if (k === 'text') n.textContent = props[k];
        else if (k === 'type') n.type = props[k];
        else if (k === 'href') n.setAttribute('href', props[k]);
        else n.setAttribute(k, props[k]);
      }
    }
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }

  function buildBanner() {
    var existing = document.getElementById(BANNER_ID);
    if (existing) return existing;
    var bar = make('div', { id: BANNER_ID, class: 'cookie-banner', role: 'region', 'aria-label': T('쿠키 동의') });
    var inner = make('div', { class: 'cookie-banner-inner' });
    var text = make('p', { class: 'cookie-banner-text' });
    text.appendChild(document.createTextNode(T('비서톡은 필수 저장소를 쓰며, ‘모두 허용’을 고르면 Google 광고 쿠키(AdSense)도 사용해요. ')));
    var link = make('a', { class: 'cookie-banner-link', href: '/cookies.html' }, T('쿠키 안내'));
    text.appendChild(link);
    var actions = make('div', { class: 'cookie-banner-actions' });
    var btnEss = make('button', { id: 'cookie-btn-essential', class: 'cookie-btn cookie-btn-ghost', type: 'button' }, T('필수만 허용'));
    var btnAll = make('button', { id: 'cookie-btn-all', class: 'cookie-btn cookie-btn-primary', type: 'button' }, T('모두 허용'));
    btnEss.addEventListener('click', function () { save('essential'); });
    btnAll.addEventListener('click', function () { save('all'); });
    actions.appendChild(btnEss);
    actions.appendChild(btnAll);
    inner.appendChild(text);
    inner.appendChild(actions);
    bar.appendChild(inner);
    (document.body || document.documentElement).appendChild(bar);
    return bar;
  }

  function syncBannerButtons() {
    var bar = document.getElementById(BANNER_ID);
    if (!bar) return;
    var cur = choice();
    var btnEss = bar.querySelector('#cookie-btn-essential');
    var btnAll = bar.querySelector('#cookie-btn-all');
    if (btnEss) btnEss.setAttribute('aria-pressed', cur === 'essential' ? 'true' : 'false');
    if (btnAll) btnAll.setAttribute('aria-pressed', cur === 'all' ? 'true' : 'false');
    var state = bar.querySelector('.cookie-banner-state');
    if (!state) {
      state = make('span', { class: 'cookie-banner-state' });
      var textEl = bar.querySelector('.cookie-banner-text');
      if (textEl && textEl.parentNode) textEl.parentNode.insertBefore(state, textEl.nextSibling);
    }
    state.textContent = cur === 'all' ? T('현재 설정: 모두 허용') : (cur === 'essential' ? T('현재 설정: 필수만 허용') : T('아직 선택하지 않았어요'));
  }

  function setOpenClass(open, h) {
    try {
      var root = document.documentElement;
      if (open) {
        root.classList.add('biseo-cookie-open');
        if (h > 0) root.style.setProperty('--cookie-bar-h', Math.round(h) + 'px');
      } else {
        root.classList.remove('biseo-cookie-open');
      }
    } catch (e) { /* ignore */ }
  }

  function showBanner() {
    var bar = buildBanner();
    bar.hidden = false;
    bar.removeAttribute('hidden');
    syncBannerButtons();
    setOpenClass(true, bar.offsetHeight || 0);
    try {
      if (typeof window.ResizeObserver === 'function') {
        if (!bar._ro) {
          bar._ro = new window.ResizeObserver(function () {
            if (!bar.hidden) setOpenClass(true, bar.offsetHeight || 0);
          });
          bar._ro.observe(bar);
        }
      }
    } catch (e2) { /* ignore */ }
  }

  function hideBanner() {
    var bar = document.getElementById(BANNER_ID);
    if (bar) {
      bar.hidden = true;
      bar.setAttribute('hidden', '');
    }
    setOpenClass(false);
  }

  /** 푸터·쿠키 안내 페이지의 '쿠키 설정 변경' 버튼 — 저장된 선택을 유지한 채 배너를 다시 띄워 다시 고르게 한다 */
  function open() {
    showBanner();
    try {
      var bar = document.getElementById(BANNER_ID);
      if (bar && typeof bar.scrollIntoView === 'function') bar.scrollIntoView({ block: 'nearest' });
    } catch (e2) { /* ignore */ }
  }

  function syncSettingsButtons() {
    var btns = document.querySelectorAll(SETTINGS_SELECTOR);
    for (var i = 0; i < btns.length; i++) {
      var cur = choice();
      btns[i].setAttribute('title', cur === 'all' ? T('쿠키 설정: 모두 허용') : (cur === 'essential' ? T('쿠키 설정: 필수만 허용') : T('쿠키 설정')));
    }
  }

  function boot() {
    var btns = document.querySelectorAll(SETTINGS_SELECTOR);
    for (var i = 0; i < btns.length; i++) btns[i].addEventListener('click', open);
    if (choice()) hideBanner();
    else showBanner();
    syncSettingsButtons();
    /* 로그인 상태면 계정에 저장된 쿠키 동의를 받아 이 기기에도 적용 (한 번 누르면 어디서도 다시 안 뜸) */
    if (readSessionToken()) {
      syncFromServer().then(function (r) {
        if (r && r.source === 'account') { syncBannerButtons(); syncSettingsButtons(); }
      });
    }
    try {
      document.addEventListener('biseotalk:langchange', function () {
        var had = !!document.getElementById(BANNER_ID);
        var wasHidden = had && document.getElementById(BANNER_ID).hidden;
        if (had) {
          var old = document.getElementById(BANNER_ID);
          if (old && old.parentNode) old.parentNode.removeChild(old);
        }
        if (choice()) { hideBanner(); }
        else if (had && wasHidden) { buildBanner(); hideBanner(); }
        else { showBanner(); }
        syncSettingsButtons();
      });
    } catch (e) { /* ignore */ }
  }

  window.BiseoCookieConsent = {
    KEY: KEY,
    get: readConsent,
    choice: choice,
    set: save,
    open: open,
    show: showBanner,
    hide: hideBanner,
    syncFromServer: syncFromServer,
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
