'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 공유 카드 페이지 — 테마 토글만 담당 (CSP script-src 'self' 유지 · 인라인 스크립트 없음)
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  var THEME_KEY = 'biseotalk_theme';
  function current() {
    return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  }
  function sync() {
    var dark = current() === 'dark';
    var btn = document.getElementById('btn-theme-share');
    if (!btn) return;
    btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
    btn.setAttribute('title', dark ? '라이트 모드로 전환' : '다크 모드로 전환');
    var ic = btn.querySelector('.share-theme-icon');
    var tx = btn.querySelector('.share-theme-text');
    if (ic) ic.textContent = dark ? '☀️' : '🌙';
    if (tx) tx.textContent = dark ? '라이트' : '다크';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#07080F' : '#EEF1F8');
  }
  function apply(theme) {
    var t = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    document.documentElement.style.colorScheme = t;
    try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* ignore */ }
    sync();
  }
  function bind() {
    sync();
    var btn = document.getElementById('btn-theme-share');
    if (btn) btn.addEventListener('click', function () { apply(current() === 'dark' ? 'light' : 'dark'); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', bind);
  else bind();
})();
