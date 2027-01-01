'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 PWA (설치형 앱) 도우미 (2027-01-02)
   · 서비스 워커(/sw.js)를 첫 방문부터 등록 — 오프라인 안내·정적 자산 캐시·웹 푸시 유지
   · beforeinstallprompt 가 오면 헤더에 작은 '📲 앱 설치' 칩을 보여 주고,
     설치됐거나 지원하지 않으면 절대 표시하지 않는다.
   · CSP script-src 'self' 유지 — 인라인 스크립트/핸들러 없음
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  var deferredPrompt = null;

  function isStandalone() {
    try {
      if (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.navigator && window.navigator.standalone === true) return true;
    } catch (e) { /* ignore */ }
    return false;
  }

  function installBtn() {
    return document.getElementById('btn-install-app');
  }

  function setInstallVisible(show) {
    var btn = installBtn();
    if (!btn) return;
    if (show && !isStandalone()) {
      btn.hidden = false;
      btn.removeAttribute('hidden');
    } else {
      btn.hidden = true;
      btn.setAttribute('hidden', '');
    }
  }

  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    try {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(function () { /* 등록 실패해도 앱은 정상 */ });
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
      setInstallVisible(false);
    });
    var btn = installBtn();
    if (btn) {
      btn.addEventListener('click', function () {
        if (!deferredPrompt) { setInstallVisible(false); return; }
        var p = deferredPrompt;
        deferredPrompt = null;
        try {
          p.prompt();
          if (p.userChoice && typeof p.userChoice.then === 'function') {
            p.userChoice.then(function () { setInstallVisible(false); }).catch(function () { setInstallVisible(false); });
          } else {
            setInstallVisible(false);
          }
        } catch (e) { setInstallVisible(false); }
      });
    }
    // 이미 설치된 상태(standalone)라면 칩을 숨긴다
    if (isStandalone()) setInstallVisible(false);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
