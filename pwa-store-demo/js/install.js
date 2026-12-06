/* 설치 페이지 / 홈 화면에서 실행되는 앱 셸 */
(function () {
  'use strict';

  var params = new URLSearchParams(location.search);
  var appId = params.get('app');
  var app = appId ? PW.findApp(appId) : null;
  var isAppMode = params.get('mode') === 'app';

  var detailInner = document.getElementById('detailInner');
  var successBanner = document.getElementById('successBanner');
  var shellRoot = document.getElementById('shellRoot');

  if (!app) {
    document.title = '앱을 찾을 수 없음 — PWA 스토어';
    detailInner.innerHTML = '' +
      '<div class="empty">' +
        '<div class="emoji">📭</div>' +
        '<h3>앱 정보를 찾을 수 없어요</h3>' +
        '<p>주소가 잘못되었거나, 다른 브라우저에서 등록한 앱일 수 있습니다. (데모는 브라우저에만 저장됩니다)</p>' +
        '<a class="btn btn-primary" href="index.html">스토어로 돌아가기</a>' +
      '</div>';
    return;
  }

  document.title = app.name + ' 설치 · QR — PWA 스토어';

  /* 실제 카운트: 설치 페이지 방문(조회), QR 포스터 스캔 유입 */
  if (PWStore && PWStore.bumpStat) {
    PWStore.bumpStat(app.id, 'views');
    if (params.get('src') === 'qr') PWStore.bumpStat(app.id, 'qrScans');
  }

  var posterBtn = document.getElementById('openPoster');
  if (posterBtn) {
    posterBtn.addEventListener('click', function () {
      if (window.PWPoster) PWPoster.open(app);
      else PW.toast('포스터 생성기를 불러오지 못했어요');
    });
  }

  if (isAppMode) {
    if (PW.isPwa(app)) {
      /* 이미 PWA가 있는 사이트는 스토어 셸 대신 원본 사이트로 바로 보냅니다. */
      document.body.classList.add('app-mode');
      ['siteHeader', 'pageMain', 'siteFooter'].forEach(function (id) {
        var el = document.getElementById(id);
        if (el) el.style.display = 'none';
      });
      var original = PW.absolute(app.url);
      shellRoot.innerHTML = '' +
        '<div class="shell" style="align-items:center;justify-content:center;text-align:center;padding:24px;color:#F4F2EC">' +
          '<div>' +
            '<div style="font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:#D8BE8C">Existing PWA</div>' +
            '<div style="font-size:17px;font-weight:800;margin:10px 0 6px">원본 PWA 사이트로 이동합니다</div>' +
            '<p style="font-size:12.5px;color:rgba(240,237,229,.6);margin:0 0 18px">잠시 후 자동으로 열립니다. 열리지 않으면 아래 버튼을 눌러 주세요.</p>' +
            '<a class="btn btn-gold" href="' + PW.esc(original) + '">' + PW.esc(PW.hostOf(app.url)) + ' 열기</a>' +
          '</div>' +
        '</div>';
      location.replace(original);
      return;
    }
    renderShell();
    return;
  }

  if (params.get('new') === '1') {
    successBanner.innerHTML = '' +
      '<div class="success-banner"><span>✅</span><span>' +
      '<strong>등록 완료!</strong> ' + PW.esc(app.name) + '의 설치 페이지와 QR코드가 만들어졌습니다. ' +
      '아래 QR을 손님께 보여 주거나 링크를 복사해 공유하세요.</span></div>';
    setTimeout(function () { PW.toast('QR코드와 설치 페이지가 준비됐어요'); }, 400);
  }

  detailInner.innerHTML = AppDetail.render(app, { mode: 'page' });
  AppDetail.mount(detailInner, app, {
    mode: 'page',
    onDelete: function () {
      location.href = PW.BASE + 'index.html';
    }
  });

  /* 상단·하단 광고(install_top / install_bottom)는 js/ads.js가 [data-ad-key] 자리를 채웁니다. */

  /* 홈 화면에 추가된 앱(standalone)으로 열렸는지 안내 */
  if (window.matchMedia('(display-mode: standalone)').matches || navigator.standalone) {
    successBanner.innerHTML = '' +
      '<div class="notice ok" style="margin-bottom:4px"><span>📱</span><span>' +
      '지금 <strong>홈 화면에 추가된 앱</strong>으로 열려 있습니다. 아래 QR·설치 안내를 손님께 공유하세요.</span></div>';
  }

  function renderShell() {
    document.body.classList.add('app-mode');
    ['siteHeader', 'pageMain', 'siteFooter'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });

    var target = PW.absolute(app.url);
    shellRoot.innerHTML = '' +
      '<div class="shell">' +
        '<div class="shell-bar">' +
          PW.iconHtml(app) +
          '<span class="name">' + PW.esc(app.name) + '</span>' +
          '<span class="grow"></span>' +
          '<a class="btn btn-ghost btn-sm" href="' + PW.esc(target) + '" target="_blank" rel="noopener">새 창</a>' +
        '</div>' +
        '<div class="shell-body">' +
          '<iframe src="' + PW.esc(target) + '" title="' + PW.esc(app.name) + '"></iframe>' +
          '<div class="shell-hint">' +
            '<span>화면이 비어 있으면 사이트가 앱 안 열기를 막은 경우예요.</span>' +
            '<span class="grow"></span>' +
            '<a class="btn btn-primary btn-sm" href="' + PW.esc(target) + '" target="_blank" rel="noopener">새 창에서 열기</a>' +
          '</div>' +
        '</div>' +
      '</div>';

  }
})();
