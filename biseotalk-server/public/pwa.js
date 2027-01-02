'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 PWA (설치형 앱) 도우미 (2027-01-02 · 상시 노출 + 기기별 설치 안내)
   · 서비스 워커(/sw.js)를 첫 방문부터 등록 — 오프라인 안내·정적 자산 캐시·웹 푸시 유지
   · 헤더의 '📲 앱 설치' 칩은 일반 브라우저(Chrome·Samsung Internet·iOS Safari·데스크톱·인앱 브라우저)로
     접속하면 언제나 보인다. beforeinstallprompt 가 와도·안 와도 숨기지 않는다.
   · 이미 설치된 기기에서는 칩과 안내 모달을 절대 표시하지 않는다:
     ① display-mode: standalone · navigator.standalone · referrer 가 android-app://
     ② appinstalled 이벤트를 받으면 localStorage 'biseotalk_pwa_installed' = '1' (이후 브라우저 탭에서도 숨김)
     ③ navigator.getInstalledRelatedApps() 가 설치된 앱을 돌려주면 숨김 (오류는 조용히 무시)
   · 클릭 시: beforeinstallprompt 가 준비돼 있으면 즉시 네이티브 설치 팝업,
     아직 없거나 지원하지 않으면 기기별 설치 안내 모달(#install-guide-modal)을 연다.
     (안내 모달은 사용자가 버튼을 직접 눌렀을 때만 열리고, 첫 방문에 자동으로 뜨지 않는다)
   · CSP script-src 'self' 유지 — 인라인 스크립트/핸들러 없음
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  var deferredPrompt = null;
  var INSTALLED_KEY = 'biseotalk_pwa_installed';
  var relatedInstalled = false;
  var lastFocus = null;

  function isStandalone() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.navigator && window.navigator.standalone === true) return true;
      if (document.referrer && String(document.referrer).indexOf('android-app://') === 0) return true;
    } catch (e) { /* ignore */ }
    return false;
  }

  function wasInstalled() {
    try {
      return !!(window.localStorage && window.localStorage.getItem(INSTALLED_KEY) === '1');
    } catch (e) { /* ignore */ }
    return false;
  }

  function isInstalled() {
    return isStandalone() || wasInstalled() || relatedInstalled;
  }

  function installBtn() {
    return document.getElementById('btn-install-app');
  }

  function guideModal() {
    return document.getElementById('install-guide-modal');
  }

  /* 접속 환경 자동 감지 — inapp · samsung · ios · android · desktop */
  function detectEnv() {
    var ua = '';
    try { ua = String((window.navigator && window.navigator.userAgent) || ''); } catch (e) { ua = ''; }
    if (/KAKAOTALK|NAVER|Instagram|FBAN|FBAV|FB_IAB|Line\/|DaumApps|Toss|Band|Everytime|; wv\)/i.test(ua)) return 'inapp';
    if (/SamsungBrowser/i.test(ua)) return 'samsung';
    if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
    if (/Android/i.test(ua)) return 'android';
    return 'desktop';
  }

  function closeGuide() {
    var m = guideModal();
    if (!m || m.hidden) return;
    m.hidden = true;
    m.setAttribute('hidden', '');
    if (lastFocus && typeof lastFocus.focus === 'function') {
      try { lastFocus.focus(); } catch (e) { /* ignore */ }
    }
    lastFocus = null;
  }

  function openGuide() {
    var m = guideModal();
    if (!m || isInstalled()) return;
    var env = detectEnv();
    var rows = m.querySelectorAll('[data-install-env]');
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var on = row.getAttribute('data-install-env') === env;
      if (on) {
        row.classList.add('active');
        row.setAttribute('aria-current', 'true');
      } else {
        row.classList.remove('active');
        row.removeAttribute('aria-current');
      }
    }
    try { lastFocus = document.activeElement; } catch (e) { lastFocus = null; }
    m.hidden = false;
    m.removeAttribute('hidden');
    var focusEl = m.querySelector('#install-guide-ok') || m.querySelector('.modal-close');
    if (focusEl && typeof focusEl.focus === 'function') {
      try { focusEl.focus(); } catch (e) { /* ignore */ }
    }
  }

  function setInstallVisible(show) {
    var btn = installBtn();
    if (!btn) return;
    if (show && !isInstalled()) {
      btn.hidden = false;
      btn.removeAttribute('hidden');
    } else {
      btn.hidden = true;
      btn.setAttribute('hidden', '');
      closeGuide();
    }
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    try {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () { /* 등록 실패해도 앱은 정상 */ });
    } catch (e) { /* ignore */ }
  }

  /* 지원 브라우저(Chrome·Edge 등)에서 이미 설치된 관련 앱이 있는지 확인 — 없거나 실패하면 조용히 넘어간다 */
  function checkRelatedApps() {
    try {
      var fn = window.navigator && window.navigator.getInstalledRelatedApps;
      if (typeof fn !== 'function') return;
      var p = fn.call(window.navigator);
      if (!p || typeof p.then !== 'function') return;
      p.then(function (apps) {
        if (apps && apps.length > 0) {
          relatedInstalled = true;
          closeGuide();
          setInstallVisible(false);
        }
      })['catch'](function () { /* ignore */ });
    } catch (e) { /* ignore */ }
  }

  function bind() {
    registerServiceWorker();
    window.addEventListener('beforeinstallprompt', function (ev) {
      try { ev.preventDefault(); } catch (e) { /* ignore */ }
      deferredPrompt = ev;
      setInstallVisible(true);
    });
    window.addEventListener('appinstalled', function () {
      deferredPrompt = null;
      try { window.localStorage.setItem(INSTALLED_KEY, '1'); } catch (e) { /* ignore */ }
      relatedInstalled = true;
      closeGuide();
      setInstallVisible(false);
    });
    var btn = installBtn();
    if (btn) {
      btn.addEventListener('click', function () {
        if (isInstalled()) { setInstallVisible(false); return; }
        if (deferredPrompt) {
          var p = deferredPrompt;
          deferredPrompt = null;
          try {
            p.prompt();
            if (p.userChoice && typeof p.userChoice.then === 'function') {
              p.userChoice.then(function () {}).catch(function () {});
            }
            return;
          } catch (e) { /* 네이티브 팝업 실패 → 안내 모달로 대체 */ }
        }
        openGuide();
      });
    }
    var modal = guideModal();
    if (modal) {
      modal.addEventListener('click', function (ev) {
        if (ev.target === modal) { closeGuide(); return; }
        var t = ev.target && ev.target.closest ? ev.target.closest('[data-install-guide-close]') : null;
        if (t) { ev.preventDefault(); closeGuide(); }
      });
    }
    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        var m = guideModal();
        if (m && !m.hidden) { ev.preventDefault(); closeGuide(); }
      }
    });
    try {
      if (window.matchMedia) {
        var mq = window.matchMedia('(display-mode: standalone)');
        if (mq && typeof mq.addEventListener === 'function') mq.addEventListener('change', function () { setInstallVisible(true); });
        else if (mq && typeof mq.addListener === 'function') mq.addListener(function () { setInstallVisible(true); });
      }
    } catch (e) { /* ignore */ }
    window.addEventListener('pageshow', function () { setInstallVisible(true); });

    checkRelatedApps();
    // 일반 브라우저에선 상시 노출 · 이미 설치된 기기(standalone·기록·관련 앱)에선 숨김
    setInstallVisible(true);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();

  try {
    window.BiseoPwa = {
      INSTALLED_KEY: INSTALLED_KEY,
      detectEnv: detectEnv,
      isInstalled: isInstalled,
      openGuide: openGuide,
      closeGuide: closeGuide
    };
  } catch (e) { /* ignore */ }
})();
