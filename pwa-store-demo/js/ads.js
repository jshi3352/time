/* PWA 스토어 데모 — 구글 애드센스 렌더러
   관리자 > 구글 광고 설정을 홈·설치·가이드·등록 페이지와 앱 상세 모달에 실제 광고로 반영합니다.

   노출 조건(모두 만족할 때만 그립니다)
     ① 자동 광고(Auto Ads) ON
     ② 게시자 ID(ca-pub-…) 입력됨
     ③ 그 위치의 슬롯 ON
     ④ 그 위치의 슬롯 ID 입력됨
   하나라도 빠지면 광고 박스도 여백도 남기지 않고 완전히 사라집니다(0px). */
window.PWAds = (function () {
  'use strict';

  var SCRIPT_SRC = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js';

  function store() { return window.PWStore || null; }

  function esc(v) {
    if (window.PW && PW.esc) return PW.esc(v);
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* 지금 페이지에 광고를 넣어도 되는 게시자 ID (없으면 '') */
  function activeClient() {
    var s = store();
    if (!s) return '';
    var ads = s.adsense();
    var c = s.normalizeClient(ads.client || '');
    return (ads.enabled && s.isValidClient(c)) ? c : '';
  }

  /* <head>에 애드센스 스크립트를 1회만 삽입합니다. 자동 광고 OFF·ID 없음이면 넣지 않습니다.
     구글 스크립트는 head 태그의 임의 속성을 경고하므로 표준 속성만 씁니다(src로 찾습니다). */
  function ensureHead() {
    var c = activeClient();
    var existing = document.querySelector('script[src*="adsbygoogle.js"]');
    if (!c) {
      if (existing) existing.parentNode.removeChild(existing);
      return false;
    }
    if (existing) {
      if ((existing.getAttribute('src') || '').indexOf('client=' + c) >= 0) return true;
      existing.parentNode.removeChild(existing);
    }
    var s = document.createElement('script');
    s.async = true;
    s.setAttribute('crossorigin', 'anonymous');
    s.src = SCRIPT_SRC + '?client=' + encodeURIComponent(c);
    /* 광고 스크립트가 차단되거나 4xx가 나도 페이지 자체 오류로 잡히지 않게 합니다. */
    s.onerror = function () {
      s.setAttribute('data-load-error', '1');
    };
    document.head.appendChild(s);
    return true;
  }

  function unitHtml(u, tall) {
    var ins = '<ins class="adsbygoogle" style="display:block" data-ad-client="' + esc(u.client) +
      '" data-ad-slot="' + esc(u.id) + '"';
    if (u.format === 'infeed') {
      ins += ' data-ad-format="fluid"' + (u.layout ? ' data-ad-layout-key="' + esc(u.layout) + '"' : '');
    } else if (u.format === 'multiplex') {
      ins += ' data-ad-format="autorelaxed"';
    } else {
      ins += ' data-ad-format="auto" data-full-width-responsive="true"';
    }
    ins += '></ins>';

    return '<div class="ad-unit' + (tall ? ' tall' : '') + '" data-ad-key="' + esc(u.key) +
      '" data-ad-uid="' + esc(u.uid) + '" data-ad-kind="' + esc(u.kind) + '"' +
      ' role="complementary" aria-label="광고 영역">' +
      '<span class="ad-tag">AD</span>' +
      '<span class="ad-label">Google AdSense · ' + esc(u.name) + '</span>' +
      '<span class="ad-sub">' + esc(u.kind === 'custom' ? '커스텀 슬롯' : '슬롯 ' + u.id) + '</span>' +
      ins +
      '</div>';
  }

  /* 한 위치의 광고 HTML. 설정이 하나라도 비면 '' */
  function html(key, opts) {
    var s = store();
    if (!s) return '';
    var units = s.adUnits(key).filter(function (u) { return u.live; });
    if (!units.length) return '';
    var tall = !!(opts && opts.tall);
    return units.map(function (u) { return unitHtml(u, tall); }).join('');
  }

  /* 화면에 붙은 <ins class="adsbygoogle">마다 push({})를 한 번씩 호출합니다. */
  function flush(root) {
    var scope = root || document;
    var list = scope.querySelectorAll ? scope.querySelectorAll('ins.adsbygoogle:not([data-ad-flushed])') : [];
    if (!list.length) return 0;
    window.adsbygoogle = window.adsbygoogle || [];
    Array.prototype.forEach.call(list, function (ins) {
      ins.setAttribute('data-ad-flushed', '1');
      try { window.adsbygoogle.push({}); } catch (e) { /* 광고 스크립트 없음·차단 */ }
    });
    return list.length;
  }

  /* [data-ad-key] 자리를 실제 광고로 채웁니다. 채울 게 없으면 요소 자체를 숨깁니다. */
  function mountAll(root) {
    ensureHead();
    var scope = root || document;
    var targets = scope.querySelectorAll ? scope.querySelectorAll('[data-ad-key]') : [];
    Array.prototype.forEach.call(targets, function (el) {
      if (el.querySelector('ins.adsbygoogle')) return;
      var markup = html(el.getAttribute('data-ad-key'), { tall: el.hasAttribute('data-ad-tall') });
      el.innerHTML = markup;
      el.style.display = markup ? '' : 'none';
    });
    flush(scope);
  }

  function boot() {
    if (!store()) return;
    mountAll(document);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }

  return {
    html: html,
    mountAll: mountAll,
    flush: flush,
    ensureHead: ensureHead,
    activeClient: activeClient
  };
})();
