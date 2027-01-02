'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 FAQ — 질문 앵커(#q10 등)로 이동하면 해당 질문을 펼쳐 보여 준다. (2027-01-02)
   · 접힌 <details class="faq-item" id="q10"> 는 브라우저 기본 앵커 이동만으로는
     펼쳐지지 않으므로, 해시가 바뀌거나 페이지에 처음 들어올 때 open = true 로 연다.
   · 이미 같은 해시인 상태에서 링크를 다시 눌러도 다시 펼쳐지게 클릭도 처리한다.
   · 외부 스크립트(CSP script-src 'self' · 인라인 스크립트 0).
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  function targetDetails() {
    var raw = String(location.hash || '').slice(1);
    if (!raw) return null;
    var id = raw;
    try { id = decodeURIComponent(raw); } catch (e) { /* 주소 그대로 사용 */ }
    var el = document.getElementById(id);
    if (!el) return null;
    if (el.tagName === 'DETAILS') return el;
    if (el.closest) return el.closest('details.faq-item');
    return null;
  }

  function openFromHash() {
    var d = targetDetails();
    if (!d) return;
    var opened = false;
    if (!d.open) { d.open = true; opened = true; }
    var prev = document.querySelector('.faq-item.is-target');
    if (prev && prev !== d) prev.classList.remove('is-target');
    d.classList.add('is-target');
    if (opened) {
      try { d.scrollIntoView({ block: 'start', behavior: 'auto' }); } catch (e) { try { d.scrollIntoView(); } catch (e2) { /* ignore */ } }
    }
  }

  window.addEventListener('hashchange', openFromHash);
  document.addEventListener('DOMContentLoaded', openFromHash);
  if (document.readyState !== 'loading') openFromHash();

  document.addEventListener('click', function (ev) {
    var t = ev.target;
    var a = t && t.closest ? t.closest('a[href^="#"]') : null;
    if (!a) return;
    var href = a.getAttribute('href') || '';
    if (href.length < 2) return;
    setTimeout(function () {
      var d = targetDetails();
      if (d && !d.open) {
        d.open = true;
        d.classList.add('is-target');
        try { d.scrollIntoView({ block: 'start', behavior: 'auto' }); } catch (e) { /* ignore */ }
      }
    }, 0);
  });

  document.addEventListener('toggle', function (ev) {
    var d = ev.target;
    if (d && d.classList && d.classList.contains('faq-item') && !d.open) d.classList.remove('is-target');
  }, true);
})();
