/* 앱 상세 · 설치/QR 화면 렌더링 (메인 모달과 install.html이 함께 사용) */
window.AppDetail = (function () {
  'use strict';

  var uid = 0;

  function chipsHtml(app) {
    var out = '<span class="chip brand">' + PW.esc(app.category) + '</span>';
    if (PW.isPwa(app)) out += '<span class="chip pwa">기존 PWA 연결</span>';
    if (app.recommended) out += '<span class="chip reco"><span class="badge-reco">★ 추천</span></span>';
    if (app.custom) out += '<span class="chip new">내가 등록</span>';
    if (app.sample) out += '<span class="chip sample">샘플 웹앱</span>';
    if (app.real) out += '<span class="chip new">실제 운영 중</span>';
    return out;
  }

  function guideHtml(app, isPwa) {
    var points = (app.guidePoints || []).map(function (p) { return '<li>' + PW.esc(p) + '</li>'; }).join('');
    var intro = app.guideIntro ||
      (app.name + '은 ' + (app.tagline || '등록된 홈페이지') +
       ' 홈페이지입니다. 아래 설치 안내에 따라 홈 화면에 추가하면 주소창 없이 앱처럼 열립니다.');
    var target = app.guideTarget || '이 홈페이지를 자주 찾는 손님과 사장님에게 맞는 구성입니다.';
    var host = PW.hostOf(app.url);
    return '' +
      '<div class="detail-block">' +
        '<h3><span class="num">1</span>앱 소개</h3>' +
        '<p>' + PW.esc(intro) + '</p>' +
      '</div>' +
      '<div class="detail-block">' +
        '<h3><span class="num">2</span>이런 점이 편해요</h3>' +
        '<ul>' + points + '</ul>' +
      '</div>' +
      '<div class="detail-block">' +
        '<h3><span class="num">3</span>이용 안내</h3>' +
        '<p>실제 내용은 원본 홈페이지 <strong>' + PW.esc(host) + '</strong>에서 확인할 수 있습니다. ' +
        (isPwa
          ? '이 사이트는 원본 사이트에서 직접 설치하는 방식이라, 아래 링크로 원본 사이트를 열어 설치해 주세요.'
          : '아래 <em>앱 실행 테스트</em>에서 미리 열어 보거나, 새 탭에서 원본 주소를 직접 열어 보세요.') +
        '</p>' +
        '<p>' + PW.esc(target) + '</p>' +
      '</div>';
  }

  function stepsHtml(isPwa) {
    var android = isPwa
      ? '원본 사이트를 크롬으로 엽니다. 주소창 오른쪽의 <kbd>설치</kbd> 아이콘을 누르거나 <kbd>⋮</kbd> 메뉴 → <kbd>앱 설치</kbd>를 선택하면 홈 화면에 추가됩니다.'
      : '오른쪽 위 <kbd>⋮</kbd> 메뉴 → <kbd>앱 설치</kbd> 또는 <kbd>홈 화면에 추가</kbd>를 누르면 ' +
        '바탕화면에 아이콘이 생깁니다. 설치 팝업이 뜨면 <kbd>설치</kbd>만 누르면 돼요.';
    var iphone = isPwa
      ? '원본 사이트를 사파리로 열고 화면 아래 <kbd>공유</kbd> 버튼 → <kbd>홈 화면에 추가</kbd>를 선택하세요.'
      : '화면 아래 <kbd>공유</kbd> 버튼을 누르고 아래로 내려 <kbd>홈 화면에 추가</kbd>를 선택하세요. ' +
        '이름을 확인한 뒤 <kbd>추가</kbd>를 누르면 됩니다.';
    var pc = isPwa
      ? '원본 사이트를 열고 주소창 오른쪽의 <kbd>설치</kbd> 아이콘을 누르면 독립된 창으로 열립니다.'
      : '주소창 오른쪽의 <kbd>설치</kbd> 아이콘을 누르거나, 메뉴에서 <kbd>앱 설치</kbd>를 선택하면 ' +
        '독립된 창으로 열립니다.';
    return '' +
      '<div class="steps">' +
        '<div class="step">' +
          '<span class="os">🤖</span>' +
          '<div class="step-body">' +
            '<div class="step-title">안드로이드 · 크롬</div>' +
            '<div class="step-text">' + android + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="step">' +
          '<span class="os">🍎</span>' +
          '<div class="step-body">' +
            '<div class="step-title">아이폰 · 사파리</div>' +
            '<div class="step-text">' + iphone + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="step">' +
          '<span class="os">💻</span>' +
          '<div class="step-body">' +
            '<div class="step-title">PC · 크롬 · 엣지</div>' +
            '<div class="step-text">' + pc + '</div>' +
          '</div>' +
        '</div>' +
      '</div>' +
      (isPwa
        ? '<p style="margin:10px 0 0;font-size:11.5px;color:var(--muted);line-height:1.65">설치된 앱의 이름·아이콘·시작 화면은 원본 사이트의 manifest 설정을 그대로 따릅니다.</p>'
        : '');
  }

  /* 이미 PWA가 있는 사이트: iframe 껍데기 대신 원본 사이트 설치로 연결 */
  function pwaPanelHtml(app) {
    var target = PW.absolute(app.url);
    var host = PW.hostOf(app.url);
    var manifest = '';
    if (app.manifestUrl) {
      try { manifest = new URL(app.manifestUrl, target).pathname; } catch (e) { manifest = app.manifestUrl; }
    }
    return '' +
      '<div class="detail-block">' +
        '<h3>기존 PWA 사이트 연결</h3>' +
        '<div class="pwa-panel">' +
          '<span class="pwa-badge">Existing PWA</span>' +
          '<h4>원본 사이트에서 바로 설치하세요</h4>' +
          '<p>이 사이트는 이미 홈 화면 설치를 지원합니다. 스토어가 새 설치 파일을 만들지 않고, 원본 사이트의 설치 기능으로 그대로 연결합니다.</p>' +
          '<div class="pwa-actions">' +
            '<a class="btn btn-gold" href="' + PW.esc(target) + '" target="_blank" rel="noopener">원본 사이트에서 바로 설치</a>' +
            '<button class="btn btn-ghost btn-sm" type="button" data-pwa-copy>링크 복사</button>' +
          '</div>' +
          '<div class="pwa-specs">' +
            '<span>사이트 <b>' + PW.esc(host) + '</b></span>' +
            '<span>manifest <b>' + PW.esc(manifest || '자동 감지 안 함') + '</b></span>' +
            '<span>연결 방식 <b>원본 설치</b></span>' +
          '</div>' +
        '</div>' +
      '</div>';
  }

  function storeCtaHtml(app) {
    var ex = PW.storeExtras(app);
    if (!ex.enabled) return '';
    var order = ex.orderUrl
      ? '<a class="btn btn-primary store-cta-btn" href="' + PW.esc(ex.orderUrl) + '" target="_blank" rel="noopener">' + '📝 예약·주문하기</a>'
      : '';
    var phone = ex.phone
      ? '<a class="btn btn-gold store-cta-btn" href="tel:' + PW.esc(ex.phone.replace(/[^0-9+]/g, '')) + '">📞 ' + PW.esc(ex.phone) + '</a>'
      : '';
    if (!order && !phone) return '';
    return '<div class="detail-block store-cta">' +
      '<h3>바로 이용하기</h3>' +
      '<p class="store-cta-lead">매장·쇼핑몰용 부가 버튼입니다. 전화 또는 예약·주문 페이지로 바로 이어집니다.</p>' +
      '<div class="store-cta-actions">' + order + phone + '</div>' +
    '</div>';
  }

  function render(app, opts) {
    opts = opts || {};
    var id = 'd' + (++uid);
    var mode = opts.mode || 'modal';
    var isPwa = PW.isPwa(app);
    /* 앱 상세 모달 하단 광고(detail_bottom). 설치 페이지 안에서는 install_bottom 자리가 따로 있습니다. */
    var bottomAd = (opts.mode === 'page' || !window.PWAds) ? '' : PWAds.html('detail_bottom');
    var url = PW.installUrl(app);
    var target = PW.absolute(app.url);
    var host = PW.hostOf(app.url);

    var primary;
    if (mode === 'modal') {
      primary = '<a class="btn btn-primary" href="' + PW.esc(url) + '">설치 페이지 · QR 열기</a>';
    } else if (isPwa) {
      primary = '<a class="btn btn-gold" href="' + PW.esc(target) + '" target="_blank" rel="noopener">원본 사이트에서 바로 설치</a>';
    } else {
      primary = '<button class="btn btn-primary" type="button" id="' + id + '-install">홈 화면에 앱 설치</button>';
    }

    var secondary = (isPwa && mode === 'page')
      ? '<button class="btn btn-ghost" type="button" id="' + id + '-copy-top">링크 복사</button>'
      : '<a class="btn btn-ghost" href="' + PW.esc(target) + '" target="_blank" rel="noopener">앱 실행 ↗</a>' +
        '<button class="btn btn-soft" type="button" id="' + id + '-copy-top">링크 복사</button>';

    var runBlock = isPwa ? pwaPanelHtml(app) : '' +
      '<div class="detail-block">' +
        '<h3>앱 실행 테스트</h3>' +
        '<div class="run-panel">' +
          '<div class="run-bar"><span class="dot"></span><span class="host">' + PW.esc(host) + '</span>' +
            '<span class="grow"></span>' +
            '<a class="btn btn-ghost btn-sm" href="' + PW.esc(target) + '" target="_blank" rel="noopener">새 탭에서 열기 ↗</a>' +
          '</div>' +
          '<div class="run-frame">' +
            '<iframe src="' + PW.esc(target) + '" title="' + PW.esc(app.name) + ' 미리보기" loading="lazy" referrerpolicy="no-referrer"></iframe>' +
            '<div class="run-overlay"><strong>미리보기가 비어 있다면</strong> 원본 사이트가 보안 정책으로 iframe 삽입을 막은 경우입니다. 위의 <strong>새 탭에서 열기</strong>로 확인하세요.</div>' +
          '</div>' +
          '<div class="run-foot">네이버·유튜브·인스타그램 등 iframe 삽입을 차단한 사이트는 미리보기 대신 새 창으로 열립니다.</div>' +
        '</div>' +
      '</div>';

    return '' +
      '<div class="detail-hero">' +
        '<div class="detail-head">' +
          PW.iconHtml(app, 'xl') +
          '<div>' +
            '<h2 class="detail-title">' + PW.esc(app.name) + '</h2>' +
            '<p class="detail-tag">' + PW.esc(app.tagline) + '</p>' +
            '<div class="detail-chips">' + chipsHtml(app) + '</div>' +
          '</div>' +
        '</div>' +
        '<p class="detail-invite">“' + PW.esc(PW.phraseFor(app)) + '”</p>' +
        '<div class="detail-actions">' +
          primary +
          secondary +
        '</div>' +
      '</div>' +
      '<div class="detail-body">' +
        storeCtaHtml(app) +
        '<div class="detail-grid">' +
          '<div class="detail-block">' +
            '<h3>QR코드로 바로 설치</h3>' +
            '<div class="qr-panel">' +
              '<div class="qr-frame" id="' + id + '-qr" aria-label="설치 페이지 QR코드"></div>' +
              '<div class="qr-caption">휴대폰 카메라로 스캔하면 ' +
                (isPwa ? '<strong>이 안내 페이지</strong>가 열리고, 원본 사이트 설치로 이어집니다.' : '<strong>이 앱의 설치 페이지</strong>가 열립니다.') +
              '</div>' +
              '<div class="qr-url">' + urlHtml(url) + '</div>' +
              '<div class="qr-actions">' +
                '<button class="btn btn-ghost btn-sm" type="button" id="' + id + '-qr-save">QR 이미지 저장</button>' +
                '<button class="btn btn-soft btn-sm" type="button" id="' + id + '-poster">🖼️ 홍보 포스터·스티커</button>' +
                '<button class="btn btn-ghost btn-sm" type="button" id="' + id + '-copy">링크 복사</button>' +
              '</div>' +
            '</div>' +
          '</div>' +
          '<div class="detail-block">' +
            '<h3>설치 안내</h3>' +
            stepsHtml(isPwa) +
          '</div>' +
        '</div>' +
        runBlock +
        guideHtml(app, isPwa) +
        (bottomAd ? '<div class="detail-block">' + bottomAd + '</div>' : '') +
        (app.custom
          ? '<div class="detail-block"><button class="btn btn-ghost btn-sm" type="button" id="' + id + '-delete">이 데모에서 등록 삭제</button></div>'
          : '') +
        '<div class="detail-block">' +
          '<div class="notice info"><span class="ico">ℹ️</span><span><strong>데모 버전 안내</strong> — 내가 등록한 앱은 이 브라우저의 저장 공간(localStorage)에만 보관됩니다. ' +
          '다른 사람과 공유하려면 실제 서버·데이터베이스가 필요합니다.</span></div>' +
        '</div>' +
      '</div>' +
      '<input type="hidden" id="' + id + '-id" value="' + PW.esc(app.id) + '">';
  }

  function iconDataUrl(app, size) {
    return new Promise(function (resolve) {
      if (app.iconImg) {
        // 내장 아이콘은 PNG 파일을 그대로 사용
        resolve(PW.absolute(app.iconImg));
        return;
      }
      var canvas = document.createElement('canvas');
      canvas.width = canvas.height = size;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = app.color || '#0B0F19';
      ctx.fillRect(0, 0, size, size);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = Math.round(size * 0.52) + 'px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif';
      ctx.fillText(app.emoji || '🏠', size / 2, size / 2 + size * 0.03);
      try { resolve(canvas.toDataURL('image/png')); }
      catch (e) { resolve(PW.absolute('icons/store-512.png')); }
    });
  }

  function urlHtml(url) {
    return PW.esc(url).replace(/([\/\?&=._-])/g, '$1<wbr>');
  }

  function mountQr(container, text) {
    if (!container) return null;
    try {
      var qr = QRCode.get(text);
      container.innerHTML = QRCode.svg(text, { size: 400, quiet: 3 });
      return qr;
    } catch (e) {
      container.innerHTML = '<div style="font-size:12px;color:#C0392B;padding:12px">QR 생성 실패</div>';
      return null;
    }
  }

  function saveQrPng(text, fileName) {
    var qr = QRCode.get(text);
    var quiet = 4;
    var scale = 10;
    var dim = (qr.size + quiet * 2) * scale;
    var canvas = document.createElement('canvas');
    canvas.width = canvas.height = dim;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, dim, dim);
    ctx.fillStyle = '#0B0F19';
    for (var r = 0; r < qr.size; r++) {
      for (var c = 0; c < qr.size; c++) {
        if (qr.modules[r][c]) {
          ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
    }
    var a = document.createElement('a');
    a.href = canvas.toDataURL('image/png');
    a.download = fileName || 'qr-code.png';
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { return fallbackCopy(text); });
    }
    return Promise.resolve(fallbackCopy(text));
  }

  function fallbackCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* noop */ }
    ta.remove();
  }

  function mount(root, app, opts) {
    opts = opts || {};
    var url = PW.installUrl(app);
    var isPwa = PW.isPwa(app);

    /* 모달 안에 넣은 광고(<ins class="adsbygoogle">)를 이 시점에 한 번 채웁니다. */
    if (window.PWAds) PWAds.flush(root);

    var qrBox = root.querySelector('.qr-frame');
    mountQr(qrBox, url);

    function bind(sel, fn) {
      var el = root.querySelector(sel);
      if (el) el.addEventListener('click', fn);
    }
    bind('[id$="-qr-save"]', function () {
      try {
        saveQrPng(url, (app.id || 'app') + '-qr.png');
        if (PWStore && PWStore.bumpStat) PWStore.bumpStat(app.id, 'qrScans');
        PW.toast('QR 이미지를 저장했어요');
      } catch (e) { PW.toast('QR 저장에 실패했어요'); }
    });
    bind('[id$="-poster"]', function () {
      if (window.PWPoster) window.PWPoster.open(app);
      else PW.toast('포스터 생성기를 불러오지 못했어요');
    });
    bind('[id$="-copy"]', function () {
      copyText(url).then(function () { PW.toast('설치 페이지 링크를 복사했어요'); });
    });
    bind('[id$="-copy-top"]', function () {
      copyText(url).then(function () { PW.toast('설치 페이지 링크를 복사했어요'); });
    });
    bind('[data-pwa-copy]', function () {
      copyText(url).then(function () { PW.toast('설치 페이지 링크를 복사했어요'); });
    });
    bind('[id$="-delete"]', function () {
      if (PW.removeApp(app.id)) {
        PW.toast('등록을 삭제했어요');
        if (opts.onDelete) opts.onDelete();
        else location.href = PW.BASE + 'index.html';
      }
    });

    if (opts.mode === 'page') {
      if (isPwa) {
        /* 기존 PWA 사이트: 스토어 manifest를 붙이지 않아 이 페이지에는 설치 팝업이 뜨지 않습니다. */
        var own = document.querySelector('link[rel="manifest"]:not(#dynamic-manifest)');
        if (own) own.remove();
        var theme = document.getElementById('dynamic-theme');
        if (theme) theme.setAttribute('content', app.color || '#0B0F19');
      } else {
        setupInstall(root, app);
      }
    }
  }

  /* ── 동적 manifest 생성 + 설치 버튼 (일반 홈페이지용) ── */
  function setupInstall(root, app) {
    var btn = root.querySelector('[id$="-install"]');
    var deferredPrompt = null;

    function setBtn(text, disabled) {
      if (!btn) return;
      btn.textContent = text;
      btn.disabled = !!disabled;
    }

    var startUrl = PW.BASE + 'install.html?app=' + encodeURIComponent(app.id) + '&mode=app';

    Promise.all([iconDataUrl(app, 192), iconDataUrl(app, 512)]).then(function (icons) {
      var manifest = {
        id: startUrl,
        name: app.name,
        short_name: app.name.length > 12 ? app.name.slice(0, 12) : app.name,
        description: app.tagline,
        start_url: startUrl,
        scope: PW.BASE,
        display: 'standalone',
        orientation: 'portrait',
        background_color: '#ffffff',
        theme_color: app.color || '#0B0F19',
        lang: 'ko',
        icons: [
          { src: icons[0], sizes: '192x192', type: 'image/png', purpose: 'any' },
          { src: icons[1], sizes: '512x512', type: 'image/png', purpose: 'any' }
        ]
      };
      var blob = new Blob([JSON.stringify(manifest, null, 2)], { type: 'application/manifest+json' });
      /* 스토어 자체 manifest가 먼저 잡히면 엉뚱한 앱이 설치되므로, 정적 링크를 정리하고 동적 manifest만 남깁니다. */
      var staticLink = document.querySelector('link[rel="manifest"]:not(#dynamic-manifest)');
      if (staticLink) staticLink.remove();
      var link = document.getElementById('dynamic-manifest');
      if (!link) {
        link = document.createElement('link');
        link.id = 'dynamic-manifest';
        link.rel = 'manifest';
        document.head.appendChild(link);
      }
      link.href = URL.createObjectURL(blob);

      var apple = document.getElementById('dynamic-apple-icon');
      if (!apple) {
        apple = document.createElement('link');
        apple.id = 'dynamic-apple-icon';
        apple.rel = 'apple-touch-icon';
        document.head.appendChild(apple);
      }
      apple.href = icons[1];

      var theme = document.getElementById('dynamic-theme');
      if (theme) theme.setAttribute('content', app.color || '#0B0F19');
    });

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register(PW.BASE + 'sw.js', { scope: PW.BASE, updateViaCache: 'none' }).catch(function () { /* 데모: 무시 */ });
    }

    window.addEventListener('beforeinstallprompt', function (e) {
      e.preventDefault();
      deferredPrompt = e;
      setBtn('홈 화면에 앱 설치', false);
    });

    if (btn) {
      btn.addEventListener('click', function () {
        if (PWStore && PWStore.bumpStat) PWStore.bumpStat(app.id, 'installs');
        if (deferredPrompt) {
          deferredPrompt.prompt();
          deferredPrompt.userChoice.then(function (choice) {
            if (choice && choice.outcome === 'accepted') PW.toast('설치를 시작했어요');
            deferredPrompt = null;
          });
        } else {
          PW.toast('브라우저 메뉴의 "앱 설치"를 이용해 주세요');
          var guide = document.querySelector('.steps');
          if (guide) guide.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      });
    }

    if (window.matchMedia('(display-mode: standalone)').matches || navigator.standalone) {
      setBtn('이미 앱으로 설치되어 열렸어요', true);
    }
  }

  return {
    render: render,
    mount: mount,
    mountQr: mountQr,
    copyText: copyText,
    saveQrPng: saveQrPng
  };
})();
