/* 메인 스토어 화면 */
(function () {
  'use strict';

  var state = { q: '', category: '전체' };

  var tabsEl = document.getElementById('tabs');
  var gridEl = document.getElementById('appGrid');
  var slotSection = document.getElementById('recommendSection');
  var slotGrid = document.getElementById('slotGrid');
  var countEl = document.getElementById('resultCount');
  var midAd = document.getElementById('midAd');
  var modal = document.getElementById('detailModal');
  var detailInner = document.getElementById('detailInner');
  var docModal = document.getElementById('docModal');
  var docInner = document.getElementById('docInner');

  /* ── 카테고리 탭 ── */
  function renderTabs() {
    var counts = PW.categoryCounts();
    var total = PW.allApps().length;
    tabsEl.innerHTML = PW.CATEGORIES.map(function (cat) {
      var n = cat === '전체' ? total : (counts[cat] || 0);
      var sel = state.category === cat;
      return '<button class="tab" role="tab" aria-selected="' + (sel ? 'true' : 'false') +
        '" data-cat="' + PW.esc(cat) + '">' + PW.esc(cat) +
        ' <span style="opacity:.55;font-weight:600">' + n + '</span></button>';
    }).join('');
  }

  /* ── 카드 ── */
  function cardHtml(app) {
    var reco = app.recommended ? '<span class="badge-reco">★ 추천</span>' : '';
    var tags = '<span class="chip">' + PW.esc(app.category) + '</span>';
    if (app.custom) tags += '<span class="chip new">내가 등록</span>';
    else if (app.sample) tags += '<span class="chip sample">샘플</span>';
    else if (app.real) tags += '<span class="chip new">실제 운영</span>';
    if (PW.isPwa(app)) tags += '<span class="chip pwa">기존 PWA</span>';
    return '' +
      '<button class="app-card' + (app.recommended ? ' is-reco' : '') + '" type="button" data-app="' + PW.esc(app.id) + '">' +
        '<div class="app-card-head">' +
          PW.iconHtml(app) +
          '<span class="app-card-title">' +
            '<span class="app-card-name">' + PW.esc(app.name) + reco + '</span>' +
            '<span class="app-card-meta" style="margin:0;font-size:11.5px;color:#9AA0AC">' + PW.esc(PW.hostOf(app.url)) + '</span>' +
          '</span>' +
        '</div>' +
        '<span class="app-card-tag">' + PW.esc(app.tagline) + '</span>' +
        '<div class="app-card-foot">' + tags +
          '<span class="app-card-meta">설치 · QR 보기 →</span>' +
        '</div>' +
      '</button>';
  }

  function slotCardHtml(app) {
    return '' +
      '<button class="slot-card" type="button" data-app="' + PW.esc(app.id) + '">' +
        '<span class="badge-top">추천</span>' +
        PW.iconHtml(app) +
        '<span class="slot-name">' + PW.esc(app.name) + '</span>' +
        '<span class="slot-tag">' + PW.esc(app.tagline) + '</span>' +
        '<span class="slot-foot">' +
          '<span class="slot-cat">' + (PW.isPwa(app) ? 'PWA · ' : '') + PW.esc(app.category) + '</span>' +
          '<span class="slot-go">설치하기 →</span>' +
        '</span>' +
      '</button>';
  }

  function matches(app) {
    if (state.category !== '전체' && app.category !== state.category) return false;
    if (!state.q) return true;
    var q = state.q.toLowerCase();
    return (app.name + ' ' + app.tagline + ' ' + app.category + ' ' + app.url).toLowerCase().indexOf(q) >= 0;
  }

  /* ── 렌더 ── */
  function render() {
    var apps = PW.allApps();
    var visible = apps.filter(matches);

    countEl.textContent = visible.length + '개';

    var recommended = visible.filter(function (a) { return a.recommended; });
    if (!state.q && recommended.length) {
      slotSection.style.display = '';
      slotGrid.innerHTML = recommended.slice(0, 4).map(slotCardHtml).join('');
    } else {
      slotSection.style.display = 'none';
    }

    if (!visible.length) {
      gridEl.innerHTML = '' +
        '<div class="empty">' +
          '<div class="emoji">🔍</div>' +
          '<h3>조건에 맞는 앱이 없어요</h3>' +
          '<p>다른 검색어로 찾아보거나, 내 홈페이지를 직접 등록해 보세요.</p>' +
          '<a class="btn btn-primary" href="register.html">내 홈페이지 등록하기</a>' +
        '</div>';
      midAd.innerHTML = '';
      return;
    }

    var html = '';
    visible.forEach(function (app, i) {
      /* 목록이 길 때만 중간 광고를 넣어 카드 줄이 어긋나지 않게 합니다. */
      if (i > 0 && i % 6 === 0) html += '<div style="grid-column:1/-1">' + PW.adsense() + '</div>';
      html += cardHtml(app);
    });
    html += '<div style="grid-column:1/-1">' + PW.adsense() + '</div>';
    gridEl.innerHTML = html;

    midAd.innerHTML = PW.adsense('tall');
  }

  /* ── 검색 ── */
  function syncSearch(value, sourceId) {
    state.q = value.trim();
    ['searchTop', 'searchHero'].forEach(function (id) {
      var input = document.getElementById(id);
      if (input && input.id !== sourceId) input.value = value;
      var field = input && input.closest('.search-field');
      if (field) field.classList.toggle('has-value', !!input.value);
    });
    render();
  }

  ['searchTop', 'searchHero'].forEach(function (id) {
    var input = document.getElementById(id);
    if (!input) return;
    input.addEventListener('input', function () { syncSearch(input.value, id); });
  });

  document.querySelectorAll('[data-clear]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var input = document.getElementById(btn.getAttribute('data-clear'));
      if (input) { input.value = ''; syncSearch('', input.id); input.focus(); }
    });
  });

  tabsEl.addEventListener('click', function (e) {
    var btn = e.target.closest('.tab');
    if (!btn) return;
    state.category = btn.getAttribute('data-cat');
    renderTabs();
    render();
  });

  /* ── 상세 모달 ── */
  var lastFocus = null;

  function openApp(id, push) {
    var app = PW.findApp(id);
    if (!app) { PW.toast('앱을 찾을 수 없어요'); return; }
    lastFocus = document.activeElement;
    detailInner.innerHTML = AppDetail.render(app, { mode: 'modal' });
    AppDetail.mount(detailInner, app, {
      onDelete: function () {
        closeModal();
        render();
        renderTabs();
      }
    });
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    modal.querySelector('.modal').scrollTop = 0;
    document.getElementById('modalClose').focus();
    if (push !== false) {
      try { history.replaceState(null, '', '?app=' + encodeURIComponent(app.id)); } catch (e) { /* noop */ }
    }
  }

  function closeModal() {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    detailInner.innerHTML = '';
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* noop */ }
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }

  document.addEventListener('click', function (e) {
    var card = e.target.closest('[data-app]');
    if (card) {
      openApp(card.getAttribute('data-app'));
    }
  });

  document.getElementById('modalClose').addEventListener('click', closeModal);
  modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (modal.classList.contains('open')) closeModal();
    if (docModal.classList.contains('open')) closeDoc();
  });

  /* ── 약관 모달 ── */
  var DOCS = {
    terms: {
      title: '서비스 이용약관 (데모)',
      body: '' +
        '<h3>제1조 목적</h3><p>이 약관은 PWA 스토어(이하 "스토어")가 제공하는 홈페이지 등록·설치 페이지 생성·QR코드 발급 서비스의 이용 조건을 정합니다. 이 문서는 데모 버전으로, 실제 서비스 개시 전 법률 검토가 필요합니다.</p>' +
        '<h3>제2조 서비스의 내용</h3><ul><li>등록된 홈페이지 주소를 기반으로 설치 안내 페이지와 QR코드를 생성합니다.</li><li>스토어는 등록자의 홈페이지를 복제·수정하지 않으며, 설치 페이지는 원본 주소로 연결하는 역할만 합니다.</li><li>이미 PWA가 있는 사이트는 설치 페이지를 새로 만들지 않고, 원본 사이트의 설치 기능으로 연결합니다.</li><li>상단 노출 등 유료 상품의 요금과 게재 기간은 별도로 안내합니다.</li></ul>' +
        '<h3>제3조 등록자의 의무</h3><ul><li>등록자는 본인 소유이거나 정당한 사용 권한이 있는 홈페이지만 등록해야 합니다.</li><li>연결된 원본 홈페이지의 개인정보 처리방침·쿠키 정책 준수 책임은 등록자 본인에게 있습니다.</li><li>불법·음란·사기 등 관련 법령을 위반하는 사이트는 게재가 거절되거나 삭제될 수 있습니다.</li></ul>' +
        '<h3>제4조 책임의 제한</h3><p>스토어는 원본 홈페이지의 내용, 접속 장애, 제3자의 권리 침해에 대해 책임지지 않습니다. 데모 버전에서 등록한 정보는 이용자 브라우저에만 저장되며 서버로 전송되지 않습니다.</p>'
    },
    privacy: {
      title: '개인정보·쿠키 정책 (데모)',
      body: '' +
        '<h3>1. 수집하는 정보</h3><p>데모 버전은 회원가입 없이 동작하며, 등록 폼에 입력한 앱 이름·설명·카테고리·홈페이지 주소·<strong>사이트 유형(일반 홈페이지 / 기존 PWA)</strong>·아이콘 설정을 <strong>이용자 브라우저의 localStorage</strong>에만 저장합니다. 입력값은 외부 서버로 전송되지 않습니다.</p>' +
        '<h3>2. 쿠키 사용</h3><p>이 데모는 자체 쿠키를 사용하지 않습니다. 실제 서비스에서는 로그인 유지와 통계 분석을 위해 쿠키를 사용할 수 있으며, 도입 시 쿠키 동의 배너를 제공합니다.</p>' +
        '<h3>3. 광고와 제3자</h3><p>애드센스 광고가 게재되는 경우 Google 및 파트너가 광고 제공을 위해 쿠키를 사용할 수 있습니다. 이용자는 Google 광고 설정에서 맞춤 광고를 해제할 수 있습니다.</p>' +
        '<h3>4. 연결된 홈페이지</h3><p>설치 페이지에서 열리는 원본 홈페이지의 개인정보 처리와 쿠키 사용은 해당 홈페이지 운영자의 정책을 따릅니다. 이미 PWA가 있는 사이트는 설치와 서비스워커 동작도 원본 사이트의 정책을 따르며, 등록자는 자신의 홈페이지 정책을 정확히 안내할 책임이 있습니다.</p>' +
        '<h3>5. 저장 정보 삭제</h3><p>브라우저의 사이트 데이터 삭제 기능으로 언제든 등록 정보를 지울 수 있으며, 상세 화면의 "등록 삭제" 버튼으로도 삭제됩니다.</p>'
    },
    ad: {
      title: '광고 상품 안내 (데모)',
      body: '' +
        '<h3>상단 고정 노출</h3><p>스토어 메인과 카테고리 상단의 <strong>추천 슬롯</strong>에 카드가 고정됩니다. 추천 배지와 강조 테두리가 함께 표시됩니다. (예시: 월 9,900원)</p>' +
        '<h3>카테고리 상위 노출</h3><p>선택한 카테고리의 목록 상위에 노출됩니다. (예시: 월 4,900원)</p>' +
        '<h3>애드센스 수익</h3><p>스토어 목록 중간과 앱 소개 페이지 하단에 구글 애드센스 광고를 게재합니다. 광고 수익은 스토어 운영자에게 귀속되며, 콘텐츠가 얇은 페이지는 승인·게재가 제한될 수 있습니다.</p>' +
        '<h3>주의</h3><p>이 화면의 금액은 데모용 예시이며 실제 청구되지 않습니다.</p>'
    }
  };

  function openDoc(key) {
    var doc = DOCS[key];
    if (!doc) return;
    docInner.innerHTML = '<h2>' + PW.esc(doc.title) + '</h2>' + doc.body;
    docModal.classList.add('open');
    docModal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    document.getElementById('docClose').focus();
  }
  function closeDoc() {
    docModal.classList.remove('open');
    docModal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
  }
  document.getElementById('docClose').addEventListener('click', closeDoc);
  docModal.addEventListener('click', function (e) { if (e.target === docModal) closeDoc(); });

  document.querySelectorAll('[data-doc]').forEach(function (btn) {
    btn.addEventListener('click', function () { openDoc(btn.getAttribute('data-doc')); });
  });

  /* ── 시작 ── */
  renderTabs();
  render();

  var params = new URLSearchParams(location.search);
  if (params.get('app')) openApp(params.get('app'), false);
  if (params.get('registered') === '1') {
    PW.toast('등록이 완료되었어요. 아래에서 QR과 설치를 확인하세요');
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register(PW.BASE + 'sw.js', { scope: PW.BASE, updateViaCache: 'none' }).catch(function () { /* noop */ });
  }
})();
