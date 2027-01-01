'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 테마 부트스트랩 (2027-01-01) — 첫 페인트 전에 저장된 테마 적용
   · localStorage 'biseotalk_theme' = 'dark' | 'light' (기본값 dark)
   · CSP(script-src 'self')를 약화시키지 않도록 외부 동기 스크립트로만 동작
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  var THEME_KEY = 'biseotalk_theme';
  var theme = 'dark';
  try {
    var saved = window.localStorage.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark') theme = saved;
  } catch (e) { /* 저장소 접근 불가 시 기본 다크 */ }
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'light' ? '#EEF1F8' : '#07080F');
})();
