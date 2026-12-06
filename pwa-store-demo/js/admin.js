/* PWA 스토어 데모 — 관리자 페이지 */
(function () {
  'use strict';

  /* ── 접근 제어: 관리자(최고 관리자·부관리자)만 ── */
  var session = PWStore.session();
  if (!PWStore.isAdminSession(session)) {
    location.replace('index.html?login=1&next=admin.html');
    return;
  }
  var isOwner = PWStore.isOwnerSession(session);

  var state = {
    view: 'dashboard',
    memberQuery: '',
    memberRole: '전체',
    payFilter: '전체'
  };

  var viewEl = document.getElementById('adminView');
  var titleEl = document.getElementById('viewTitle');
  var descEl = document.getElementById('viewDesc');
  var actionsEl = document.getElementById('viewActions');
  var navEl = document.getElementById('adminNav');
  var modal = document.getElementById('adminModal');
  var modalInner = document.getElementById('adminModalInner');

  var VIEW_META = {
    dashboard: { title: '대시보드', desc: '스토어 운영 현황을 한눈에 확인하세요.' },
    operation: { title: '스토어 운영 · 요금제', desc: '무료/유료 운영 모드, 게시 승인 방식, 기간별 이용 요금제를 관리합니다.' },
    categories: { title: '카테고리 관리', desc: '홈 탭과 등록 드롭다운에 쓰이는 카테고리를 추가·수정·삭제합니다.' },
    members: { title: '회원 관리', desc: '회원을 검색하고 권한과 상태를 바꿉니다.' },
    payments: { title: '결제 관리', desc: '상단 노출·배너 광고 결제 내역을 관리하고 추천 슬롯과 연결합니다.' },
    ads: { title: '구글 광고 (AdSense)', desc: '게시자 ID와 슬롯 코드를 그대로 붙여넣어 등록하고, 홈·설치·가이드·등록·상세 화면의 9개 광고 위치를 켜고 끕니다.' },
    apps: { title: '등록 앱 관리', desc: '등록된 앱의 추천 표시·카테고리·노출 상태를 관리합니다.' },
    account: { title: '계정 관리', desc: '관리자 아이디와 비밀번호를 바꿉니다. 변경한 정보는 다음 로그인부터 적용됩니다.' },
    settings: { title: '사이트 설정', desc: '공지 배너, 설정 백업과 데모 초기화를 관리합니다.' }
  };

  /* 카테고리 아이콘으로 쓸 수 있는 이모지 팔레트 (클릭 한 번으로 선택) */
  var CAT_EMOJIS = [
    { e: '🧰', label: '도구·유틸' }, { e: '🍔', label: '맛집·음식' }, { e: '☕', label: '카페·디저트' },
    { e: '🛍️', label: '쇼핑·생활' }, { e: '💼', label: '비즈니스' }, { e: '📚', label: '교육·학습' },
    { e: '🏥', label: '병원·건강' }, { e: '💇', label: '뷰티·미용' }, { e: '🏋️', label: '운동·피트니스' },
    { e: '🏠', label: '부동산·인테리어' }, { e: '🚗', label: '자동차·정비' }, { e: '🐶', label: '반려동물' },
    { e: '✈️', label: '여행·숙박' }, { e: '🎵', label: '문화·취미' }, { e: '🛠️', label: '수리·시공' },
    { e: '📱', label: '디지털·IT' }, { e: '🎁', label: '이벤트·선물' }, { e: '📦', label: '배송·물류' },
    { e: '🌿', label: '원예·플라워' }, { e: '⚖️', label: '법률·세무' }, { e: '🍽️', label: '음식점' },
    { e: '🥖', label: '베이커리' }, { e: '🎨', label: '디자인·예술' }, { e: '📷', label: '사진·영상' },
    { e: '🚚', label: '배달' }, { e: '💰', label: '금융·보험' }, { e: '🧹', label: '청소·관리' },
    { e: '🎓', label: '학원·과외' }, { e: '🎮', label: '게임' }, { e: '🏭', label: '제조·산업' },
    { e: '📈', label: '마케팅·광고' }, { e: '🥗', label: '식단·건강' }
  ];

  /* ── 공용 도우미 ── */
  function esc(v) { return PW.esc(v); }

  function won(n) {
    return (parseInt(n, 10) || 0).toLocaleString('ko-KR') + '원';
  }

  function appName(id) {
    var app = PW.findApp(id);
    if (app) return app.name;
    var hidden = PW.adminApps().filter(function (a) { return a.id === id; })[0];
    if (!hidden) return id;
    var suffix = hidden.status === 'pending' ? ' (승인 대기)'
      : hidden.status === 'rejected' ? ' (반려)'
      : ' (숨김)';
    return hidden.name + suffix;
  }

  function sessionLabel() {
    return session.kind === 'admin' ? '최고 관리자' : (session.role || '관리자');
  }

  function toast(msg) { PW.toast(msg); }

  function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).catch(function () { return legacyCopy(text); });
    }
    return Promise.resolve(legacyCopy(text));
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch (e) { /* noop */ }
    ta.remove();
  }

  /* ── 모달 ── */
  var modalOnClose = null;
  function openModal(html, onClose) {
    modalInner.innerHTML = html;
    modal.classList.add('open');
    modal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    modalOnClose = onClose || null;
    var first = modalInner.querySelector('input, select, textarea, button');
    if (first) setTimeout(function () { first.focus(); }, 30);
  }
  function closeModal() {
    modal.classList.remove('open');
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    modalInner.innerHTML = '';
    var cb = modalOnClose;
    modalOnClose = null;
    if (cb) cb();
  }
  document.getElementById('adminModalClose').addEventListener('click', closeModal);
  modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });

  function confirmAction(opts) {
    openModal('' +
      '<div class="admin-modal-body">' +
        '<p class="eyebrow">Confirm</p>' +
        '<h2 class="admin-modal-title">' + esc(opts.title) + '</h2>' +
        '<p class="admin-modal-text">' + opts.body + '</p>' +
        '<div class="admin-modal-actions">' +
          '<button class="btn btn-ghost" type="button" data-confirm="cancel">취소</button>' +
          '<button class="btn ' + (opts.danger ? 'btn-danger' : 'btn-primary') + '" type="button" data-confirm="ok">' + esc(opts.confirmLabel || '확인') + '</button>' +
        '</div>' +
      '</div>');
    modalInner.querySelector('[data-confirm="ok"]').addEventListener('click', function () {
      closeModal();
      opts.onConfirm();
    });
    modalInner.querySelector('[data-confirm="cancel"]').addEventListener('click', closeModal);
  }

  /* ══════════════════════════════════════════
     대시보드
     ══════════════════════════════════════════ */
  function dashboardHtml() {
    var apps = PW.allApps();
    var recommended = apps.filter(function (a) { return a.recommended; });
    var members = PWStore.members();
    var pays = PWStore.payments();
    var done = pays.filter(function (p) { return p.status === '결제 완료'; });
    var waiting = pays.filter(function (p) { return p.status === '승인 대기'; });
    var refunded = pays.filter(function (p) { return p.status === '환불/취소'; });
    var doneSum = done.reduce(function (n, p) { return n + p.amount; }, 0);
    var ads = PWStore.adsense();
    var adSum = PWStore.adsenseSummary();
    var adPageStat = {};
    PWStore.AD_PLACEMENTS.forEach(function (p) {
      var slot = ads.slots[p.key] || {};
      var st = adPageStat[p.pageLabel] || (adPageStat[p.pageLabel] = { live: 0, total: 0 });
      st.total += 1;
      if (adLive(slot, ads.enabled, adSum.clientOk)) st.live += 1;
    });
    var notice = PWStore.notice();
    var cats = PWStore.categories();
    var op = PWStore.operation();
    var pendingApps = PW.adminApps().filter(function (a) { return a.status === 'pending'; });

    var stats = [
      { label: '등록 앱', value: apps.length + '개', sub: '샘플·기본 앱 포함', icon: '📱', accent: 'navy' },
      { label: '추천 슬롯', value: recommended.length + '개', sub: '홈 상단 고정 노출', icon: '★', accent: 'gold' },
      { label: '회원', value: members.length + '명', sub: '정지 ' + members.filter(function (m) { return m.status === '정지'; }).length + '명 포함', icon: '👥', accent: 'navy' },
      { label: '결제 완료', value: done.length + '건', sub: won(doneSum), icon: '💳', accent: 'gold' }
    ];

    var catRows = cats.map(function (c) {
      var n = apps.filter(function (a) { return a.categoryId === c.id; }).length;
      var pct = apps.length ? Math.round(n / apps.length * 100) : 0;
      return '<div class="bar-row">' +
        '<span class="bar-label">' + esc(c.icon) + ' ' + esc(c.name) + '</span>' +
        '<span class="bar-track"><span class="bar-fill" style="width:' + pct + '%"></span></span>' +
        '<span class="bar-value">' + n + '개</span>' +
        '</div>';
    }).join('');

    var recentPays = pays.slice(0, 4).map(function (p) {
      return '<li class="mini-row">' +
        '<span class="mini-main"><strong>' + esc(appName(p.appId)) + '</strong><span>' + esc(p.product) + ' · ' + esc(p.date) + '</span></span>' +
        '<span class="mini-side">' + statusBadge(p.status) + '<b>' + won(p.amount) + '</b></span>' +
        '</li>';
    }).join('') || '<li class="mini-empty">결제 내역이 없습니다.</li>';

    var recentMembers = members.slice(-4).reverse().map(function (m) {
      return '<li class="mini-row">' +
        '<span class="mini-main"><strong>' + esc(m.name) + '</strong><span>' + esc(m.shop || '—') + ' · ' + esc(m.loginId) + '</span></span>' +
        '<span class="mini-side"><span class="chip">' + esc(m.role) + '</span>' + statusBadge(m.status) + '</span>' +
        '</li>';
    }).join('') || '<li class="mini-empty">회원이 없습니다.</li>';

    return '' +
      '<div class="stat-grid">' + stats.map(function (s) {
        return '<article class="stat-card' + (s.accent === 'gold' ? ' is-gold' : '') + '">' +
          '<span class="stat-icon">' + s.icon + '</span>' +
          '<span class="stat-label">' + esc(s.label) + '</span>' +
          '<strong class="stat-value">' + esc(s.value) + '</strong>' +
          '<span class="stat-sub">' + esc(s.sub) + '</span>' +
          '</article>';
      }).join('') + '</div>' +

      opStripHtml(op, pendingApps.length) +
      pendingApprovalPanelHtml(pendingApps) +

      '<div class="admin-grid-2">' +
        '<section class="panel">' +
          '<div class="panel-head"><h2>카테고리 분포</h2><button class="link-more" type="button" data-goto="categories">관리 →</button></div>' +
          '<div class="bar-list">' + catRows + '</div>' +
        '</section>' +

        '<section class="panel">' +
          '<div class="panel-head"><h2>구글 광고 상태</h2><button class="link-more" type="button" data-goto="ads">설정 →</button></div>' +
          '<div class="ad-status">' +
            '<span class="status-pill ' + (ads.enabled ? 'on' : 'off') + '"><span class="dot"></span>' + (ads.enabled ? '자동 광고 ON' : '자동 광고 OFF') + '</span>' +
            '<span class="ad-status-sub">실제 노출 ' + adSum.live + '/' + adSum.total + ' 위치 · ' + (adSum.clientOk ? esc(ads.client) : '게시자 ID 미설정') + '</span>' +
          '</div>' +
          '<div class="ad-mini">' +
            Object.keys(adPageStat).map(function (page) {
              var st = adPageStat[page];
              return '<span class="ad-mini-chip ' + (st.live ? 'on' : 'off') + '">' + esc(page) + ' ' + st.live + '/' + st.total + '</span>';
            }).join('') +
          '</div>' +
          '<div class="panel-note">공지 배너: <strong>' + (notice.enabled ? '사용 중' : '꺼짐') + '</strong>' +
            '<button class="link-more" type="button" data-goto="settings">바꾸기 →</button></div>' +
        '</section>' +
      '</div>' +

      '<div class="admin-grid-2">' +
        '<section class="panel">' +
          '<div class="panel-head"><h2>최근 결제</h2><button class="link-more" type="button" data-goto="payments">전체 보기 →</button></div>' +
          '<ul class="mini-list">' + recentPays + '</ul>' +
          '<div class="panel-note">승인 대기 <strong>' + waiting.length + '건</strong> · 환불/취소 <strong>' + refunded.length + '건</strong></div>' +
        '</section>' +
        '<section class="panel">' +
          '<div class="panel-head"><h2>최근 회원</h2><button class="link-more" type="button" data-goto="members">전체 보기 →</button></div>' +
          '<ul class="mini-list">' + recentMembers + '</ul>' +
          '<div class="panel-note">부관리자 <strong>' + members.filter(function (m) { return m.role === '부관리자'; }).length + '명</strong> · 최고 관리자 <strong>' + members.filter(function (m) { return m.role === '최고 관리자'; }).length + '명</strong></div>' +
        '</section>' +
      '</div>' +

      '<section class="panel quick-panel">' +
        '<div class="panel-head"><h2>빠른 작업</h2></div>' +
        '<div class="quick-actions">' +
          '<button class="quick-btn" type="button" data-goto="categories">🗂️ 카테고리 추가</button>' +
          '<button class="quick-btn" type="button" data-goto="members">👥 회원 추가</button>' +
          '<button class="quick-btn" type="button" data-goto="payments">💳 결제 등록</button>' +
          '<button class="quick-btn" type="button" data-goto="ads">📢 광고 끄기/켜기</button>' +
          '<button class="quick-btn" type="button" data-goto="account">🔑 계정 관리</button>' +
          '<a class="quick-btn" href="index.html" target="_blank" rel="noopener">🏠 홈 화면 확인 ↗</a>' +
        '</div>' +
      '</section>';
  }

  function statusBadge(status) {
    var cls = status === '결제 완료' || status === '정상' ? 'ok'
      : status === '승인 대기' ? 'wait'
      : status === '정지' ? 'stop' : 'refund';
    return '<span class="st ' + cls + '">' + esc(status) + '</span>';
  }

  /* ── 운영 정책 요약 / 승인 대기 패널 ── */
  function opStripHtml(op, pendingCount) {
    var paid = op.mode !== 'free';
    return '<div class="op-strip">' +
      '<span class="op-strip-item"><b>운영 모드</b>' +
        (paid ? '<span class="st ok">유료 운영</span>' : '<span class="st info">무료 운영</span>') + '</span>' +
      '<span class="op-strip-item"><b>게시 승인</b>' +
        (op.approval ? '<span class="st wait">승인 후 게시 ON</span>' : '<span class="st ok">승인 없이 즉시 게시</span>') + '</span>' +
      '<span class="op-strip-item"><b>활성 요금제</b><strong>' + PWStore.activePlans().length + '개</strong></span>' +
      '<span class="op-strip-item"><b>승인 대기</b><strong>' + (pendingCount || 0) + '건</strong></span>' +
      '<button class="link-more op-strip-go" type="button" data-goto="operation">운영·요금제 관리 →</button>' +
    '</div>';
  }

  function pendingApprovalPanelHtml(list) {
    if (!list || !list.length) return '';
    var rows = list.slice(0, 4).map(function (a) {
      return '<li class="mini-row">' +
        '<span class="mini-main"><strong>' + esc(a.name) + '</strong><span>' + esc(PW.hostOf(a.url)) +
          (a.planLabel ? ' · ' + esc(a.planLabel) + ' ' + won(a.planPrice) : '') + '</span></span>' +
        '<span class="mini-side">' +
          '<button class="btn btn-sm btn-primary" type="button" data-action="app-approve" data-id="' + esc(a.id) + '">게시 승인</button>' +
          '<button class="btn btn-sm btn-danger-ghost" type="button" data-action="app-reject" data-id="' + esc(a.id) + '">반려</button>' +
        '</span>' +
      '</li>';
    }).join('');
    return '<section class="panel pending-panel">' +
      '<div class="panel-head"><h2>게시 승인 대기 <span class="count-chip">' + list.length + '</span></h2>' +
        '<button class="link-more" type="button" data-goto="apps">전체 보기 →</button></div>' +
      '<ul class="mini-list">' + rows + '</ul>' +
      '<p class="panel-note">승인하면 홈 화면에 바로 게시됩니다. 반려하면 숨김 상태로 남고 나중에 다시 승인할 수 있습니다.</p>' +
    '</section>';
  }

  /* ══════════════════════════════════════════
     스토어 운영 · 요금제
     ══════════════════════════════════════════ */
  function modeCardHtml(mode, on, title, desc) {
    return '<button class="op-card' + (on ? ' is-on' : '') + '" type="button" role="radio" aria-checked="' + (on ? 'true' : 'false') + '" data-op-mode="' + mode + '">' +
      '<span class="op-card-top"><span class="op-card-title">' + esc(title) + '</span>' +
        (on ? '<span class="st ok">사용 중</span>' : '<span class="st refund">선택</span>') + '</span>' +
      '<span class="op-card-desc">' + esc(desc) + '</span>' +
    '</button>';
  }

  function planRowHtml(p) {
    return '<tr data-plan-row="' + esc(p.id) + '"' + (p.on !== false ? '' : ' class="is-off-row"') + '>' +
      '<td data-label="기간"><input class="input input-mini" data-plan-label="' + esc(p.id) + '" value="' + esc(p.label) + '" maxlength="20" aria-label="기간 라벨"></td>' +
      '<td data-label="일수"><input class="input input-mini input-num" type="text" inputmode="numeric" data-plan-days="' + esc(p.id) + '" value="' + p.days + '" aria-label="이용 일수"></td>' +
      '<td data-label="금액"><input class="input input-mini input-num" type="text" inputmode="numeric" data-plan-price="' + esc(p.id) + '" value="' + esc(p.price.toLocaleString('ko-KR')) + '" aria-label="금액(원)"></td>' +
      '<td data-label="상품 설명"><input class="input input-mini" data-plan-desc="' + esc(p.id) + '" value="' + esc(p.desc) + '" maxlength="80" aria-label="상품 설명"></td>' +
      '<td data-label="추천">' + switchHtml(p.recommended === true, 'data-plan-reco="' + esc(p.id) + '"', p.label + ' 추천 표시') + '</td>' +
      '<td data-label="사용">' + switchHtml(p.on !== false, 'data-plan-toggle="' + esc(p.id) + '"', p.label + ' 사용') + '</td>' +
      '<td data-label="관리" class="cell-actions">' +
        '<button class="btn btn-sm btn-ghost" type="button" data-action="plan-save" data-id="' + esc(p.id) + '">저장</button>' +
        '<button class="btn btn-sm btn-danger-ghost" type="button" data-action="plan-del" data-id="' + esc(p.id) + '">삭제</button>' +
      '</td>' +
    '</tr>';
  }

  function couponRowHtml(c) {
    var valueText = c.type === 'trial' ? '100% · 무료' : (c.type === 'percent' ? c.value + '%' : won(c.value));
    return '<tr' + (c.on === false ? ' class="is-off-row"' : '') + '>' +
      '<td data-label="코드"><code class="coupon-code">' + esc(c.code) + '</code></td>' +
      '<td data-label="할인 유형">' + esc(PWStore.couponTypeLabel(c.type)) + '</td>' +
      '<td data-label="할인 값" class="num">' + esc(valueText) + '</td>' +
      '<td data-label="설명"><span class="muted">' + esc(c.desc || '—') + '</span></td>' +
      '<td data-label="사용">' + switchHtml(c.on !== false, 'data-coupon-toggle="' + esc(c.code) + '"', c.code + ' 쿠폰 사용') + '</td>' +
      '<td data-label="사용 횟수" class="num">' + c.usedCount + '회</td>' +
      '<td data-label="관리" class="cell-actions">' +
        '<button class="btn btn-sm btn-danger-ghost" type="button" data-action="coupon-del" data-id="' + esc(c.code) + '">삭제</button>' +
      '</td>' +
    '</tr>';
  }

  function couponsSectionHtml() {
    var list = PWStore.coupons();
    var active = list.filter(function (c) { return c.on !== false; });
    var rows = list.map(couponRowHtml).join('') ||
      '<tr><td colspan="7" class="admin-empty">등록된 쿠폰이 없습니다. 아래에서 추가해 주세요.</td></tr>';
    return '' +
      '<section class="panel">' +
        '<div class="panel-head"><h2>④ 쿠폰·프로모션 <span class="count-chip">' + list.length + '</span></h2>' +
          '<span class="panel-note start">사용 ON인 <strong>' + active.length + '개</strong>가 등록 결제 단계에서 적용됩니다.</span></div>' +
        '<div class="table-wrap"><table class="admin-table coupon-table">' +
          '<thead><tr><th class="w-130">코드</th><th class="w-130">할인 유형</th><th class="w-110">할인 값</th><th>설명</th><th class="w-80">사용</th><th class="w-90">사용 횟수</th><th class="w-80">관리</th></tr></thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table></div>' +
        '<p class="panel-note">등록 화면 결제 단계에서 코드를 넣으면 <strong>할인 금액과 최종 결제 금액</strong>이 바로 계산됩니다. 0원이면 <strong>쿠폰 적용으로 무료 등록</strong>으로 처리되고 결제 내역에도 쿠폰이 기록됩니다.</p>' +
        '<form class="plan-add-form" id="couponAddForm" novalidate>' +
          '<div class="plan-add-grid">' +
            '<div class="field"><label for="cpCode">쿠폰 코드 <span class="req">*</span></label><input class="input" id="cpCode" name="code" placeholder="예) OPEN5000" maxlength="20" autocomplete="off"></div>' +
            '<div class="field"><label for="cpType">할인 유형</label><select class="select" id="cpType" name="type">' +
              '<option value="trial">무료 체험 100%</option><option value="percent">정률 할인 (%)</option><option value="amount" selected>정액 할인 (원)</option>' +
            '</select></div>' +
            '<div class="field"><label for="cpValue">할인 값 <span class="req">*</span></label><input class="input" id="cpValue" name="value" type="text" inputmode="numeric" value="3000" placeholder="예) 3000 또는 50"></div>' +
          '</div>' +
          '<div class="field"><label for="cpDesc">설명</label><input class="input" id="cpDesc" name="desc" placeholder="예) 오픈 기념 5,000원 할인" maxlength="80" autocomplete="off"></div>' +
          '<div class="field-error" id="couponAddError"></div>' +
          '<div class="admin-modal-actions start"><button class="btn btn-primary" type="submit">＋ 쿠폰 추가</button></div>' +
        '</form>' +
      '</section>';
  }

  function operationHtml() {
    var op = PWStore.operation();
    var paid = op.mode !== 'free';
    var plans = PWStore.plans();
    var active = plans.filter(function (p) { return p.on !== false; });
    var pending = PW.adminApps().filter(function (a) { return a.status === 'pending'; });

    var rows = plans.map(planRowHtml).join('') ||
      '<tr><td colspan="7" class="admin-empty">등록된 요금제가 없습니다. 아래에서 추가해 주세요.</td></tr>';

    var preview = paid
      ? (active.length
          ? active.map(function (p) {
              return '<span class="plan-preview-card' + (p.recommended ? ' is-reco' : '') + '">' +
                (p.recommended ? '<em>추천</em>' : '') +
                '<b>' + esc(p.label) + '</b><strong>' + won(p.price) + '</strong><span>' + p.days + '일</span></span>';
            }).join('')
          : '<span class="panel-note">사용 ON인 요금제가 없어 등록 버튼이 잠깁니다.</span>')
      : '<span class="panel-note">무료 운영 중이라 등록 화면에 요금제·결제 단계가 나오지 않습니다.</span>';

    return '' +
      '<section class="panel">' +
        '<div class="panel-head"><h2>운영 정책</h2>' +
          '<div class="op-current">현재 ' +
            (paid ? '<span class="st ok">유료 운영</span>' : '<span class="st info">무료 운영</span>') + ' · ' +
            (op.approval ? '<span class="st wait">승인 후 게시 ON</span>' : '<span class="st ok">등록 즉시 게시</span>') +
          '</div></div>' +
        '<div class="op-grid">' +
          '<div class="op-block">' +
            '<div class="op-block-head"><strong>① 운영 모드</strong><span>등록할 때 기간별 요금제와 결제 단계를 거칠지 정합니다.</span></div>' +
            '<div class="op-mode-grid" role="radiogroup" aria-label="운영 모드">' +
              modeCardHtml('paid', paid, '유료 운영', '기간별 요금제를 고르고 결제한 뒤 접수됩니다. 결제 내역은 결제 관리에 자동 기록됩니다.') +
              modeCardHtml('free', !paid, '무료 운영', '요금제 선택과 결제 없이 바로 등록됩니다. 이미 등록된 앱과 결제 내역은 그대로 유지됩니다.') +
            '</div>' +
          '</div>' +
          '<div class="op-block">' +
            '<div class="op-block-head"><strong>② 게시 승인</strong><span>새로 등록된 앱을 관리자가 확인한 뒤 홈에 올립니다.</span></div>' +
            '<div class="switch-row compact">' +
              '<div class="switch-row-text"><strong>관리자 승인 후 게시 ' +
                (op.approval ? '<span class="st wait">ON</span>' : '<span class="st ok">OFF</span>') + '</strong>' +
                '<span>ON이면 새 앱이 <strong>승인 대기</strong>로 저장되어 홈에 보이지 않고, 관리자가 승인해야 게시됩니다. OFF면 등록 즉시 홈에 게시됩니다.</span></div>' +
              switchHtml(op.approval, 'data-op-approval', '관리자 승인 후 게시') +
            '</div>' +
            '<div class="op-mini"><span>승인 대기 <strong>' + pending.length + '건</strong></span>' +
              '<button class="link-more" type="button" data-goto="apps">등록 앱 관리에서 승인 →</button></div>' +
          '</div>' +
        '</div>' +
      '</section>' +

      '<section class="panel">' +
        '<div class="panel-head"><h2>③ 기간별 요금제 <span class="count-chip">' + plans.length + '</span></h2>' +
          '<span class="panel-note start">사용 ON인 <strong>' + active.length + '개</strong>만 등록 화면에 표시되고, 추천은 한 개만 지정됩니다.</span></div>' +
        '<div class="table-wrap"><table class="admin-table plan-table">' +
          '<thead><tr><th class="w-120">기간 · 라벨</th><th class="w-90">일수</th><th class="w-130">금액(원)</th><th>상품 설명</th><th class="w-80">추천</th><th class="w-80">사용</th><th class="w-150">관리</th></tr></thead>' +
          '<tbody>' + rows + '</tbody>' +
        '</table></div>' +
        '<p class="panel-note">라벨·일수·금액·설명을 고친 뒤 각 줄의 <strong>저장</strong>을 눌러 주세요. 사용·추천 스위치는 누르는 즉시 저장됩니다.</p>' +
      '</section>' +

      '<section class="panel">' +
        '<div class="panel-head"><h2>새 요금제 추가</h2><span class="panel-note start">예) 14일 · 5,900원</span></div>' +
        '<form class="plan-add-form" id="planAddForm" novalidate>' +
          '<div class="plan-add-grid">' +
            '<div class="field"><label for="npLabel">기간 라벨 <span class="req">*</span></label><input class="input" id="npLabel" name="label" placeholder="예) 14일" maxlength="20" autocomplete="off"></div>' +
            '<div class="field"><label for="npDays">일수 <span class="req">*</span></label><input class="input" id="npDays" name="days" type="text" inputmode="numeric" value="14"></div>' +
            '<div class="field"><label for="npPrice">금액 (원) <span class="req">*</span></label><input class="input" id="npPrice" name="price" type="text" inputmode="numeric" value="5,900"></div>' +
          '</div>' +
          '<div class="field"><label for="npDesc">상품 설명</label><input class="input" id="npDesc" name="desc" placeholder="예) 2주 동안 운영하는 기간권" maxlength="80" autocomplete="off"></div>' +
          '<label class="check plan-add-check"><input type="checkbox" id="npReco" name="recommended"> <span>이 요금제를 <strong>추천</strong>으로 표시 (다른 요금제의 추천은 자동으로 해제됩니다)</span></label>' +
          '<div class="field-error" id="planAddError"></div>' +
          '<div class="admin-modal-actions start"><button class="btn btn-primary" type="submit">＋ 요금제 추가</button></div>' +
        '</form>' +
      '</section>' +

      couponsSectionHtml() +

      '<section class="panel">' +
        '<div class="panel-head"><h2>등록 화면 미리보기</h2>' +
          '<a class="btn btn-ghost btn-sm" href="register.html" target="_blank" rel="noopener">등록 화면 열기 ↗</a></div>' +
        '<div class="plan-preview">' + preview + '</div>' +
        '<p class="panel-note">위 구성이 <strong>내 홈페이지 등록</strong> 화면의 이용 요금제 카드로 그대로 표시됩니다. 저장하면 열려 있는 등록 화면에도 바로 반영됩니다.</p>' +
      '</section>';
  }

  /* ══════════════════════════════════════════
     카테고리
     ══════════════════════════════════════════ */
  /* 아이콘 선택 팔레트 — 그리드 버튼 + 직접 입력
     standalone=true면 div 자체가 열림/닫힘 대상(추가 폼), 아니면 tr이 대상(목록 행) */
  function emojiPickerHtml(id, current, note, standalone) {
    var grid = CAT_EMOJIS.map(function (item) {
      var on = item.e === current;
      return '<button class="emoji-opt' + (on ? ' is-on' : '') + '" type="button"' +
        ' data-emoji-set data-target="' + esc(id) + '" data-value="' + esc(item.e) + '"' +
        ' title="' + esc(item.label) + '" aria-label="' + esc(item.label) + '"' +
        ' aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(item.e) + '</button>';
    }).join('');

    return '<div class="emoji-panel"' +
      (standalone ? ' id="emojiPanel-' + esc(id) + '" data-emoji-panel="' + esc(id) + '"' : '') + '>' +
      '<div class="emoji-panel-head">' +
        '<b>아이콘 고르기</b>' +
        '<span>' + esc(note) + '</span>' +
        '<span class="emoji-count">' + CAT_EMOJIS.length + '개</span>' +
      '</div>' +
      '<div class="emoji-grid" role="group" aria-label="카테고리 이모지">' + grid + '</div>' +
      '<div class="emoji-custom">' +
        '<label for="emojiCustom-' + esc(id) + '">직접 입력</label>' +
        '<input class="input input-mini input-emoji" id="emojiCustom-' + esc(id) + '"' +
          ' data-emoji-custom="' + esc(id) + '" value="' + esc(current) + '" maxlength="8" aria-label="이모지 직접 입력">' +
        '<span class="emoji-custom-hint">위 그리드에서 고르거나, 여기에 직접 입력해도 됩니다.</span>' +
      '</div>' +
    '</div>';
  }

  /* 선택한 이모지를 미리보기·저장값에 반영 */
  function applyCatEmoji(id, value, fromCustom) {
    var holder = id === 'new'
      ? viewEl.querySelector('#newCatIcon')
      : viewEl.querySelector('[data-cat-icon="' + id + '"]');
    if (holder) holder.value = value;

    var prev = viewEl.querySelector('[data-emoji-preview="' + id + '"]');
    if (prev) prev.textContent = value || '📁';

    var custom = viewEl.querySelector('[data-emoji-custom="' + id + '"]');
    if (custom && !fromCustom && custom.value !== value) custom.value = value;

    var panel = viewEl.querySelector('[data-emoji-panel="' + id + '"]');
    if (panel) panel.querySelectorAll('[data-emoji-set]').forEach(function (opt) {
      var on = opt.getAttribute('data-value') === value;
      opt.classList.toggle('is-on', on);
      opt.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }

  function categoriesHtml() {
    var cats = PWStore.categories();
    var apps = PW.allApps();
    var rows = cats.map(function (c) {
      var n = apps.filter(function (a) { return a.categoryId === c.id; }).length;
      return '<tr data-cat-row="' + esc(c.id) + '">' +
        '<td data-label="아이콘">' +
          '<div class="emoji-cell">' +
            '<button class="emoji-preview-btn" type="button" data-emoji-pick="' + esc(c.id) + '"' +
              ' aria-expanded="false" aria-controls="emojiPanel-' + esc(c.id) + '"' +
              ' aria-label="' + esc(c.name) + ' 아이콘 바꾸기">' +
              '<span data-emoji-preview="' + esc(c.id) + '">' + esc(c.icon) + '</span>' +
              '<span class="caret" aria-hidden="true">▾</span>' +
            '</button>' +
            '<input type="hidden" data-cat-icon="' + esc(c.id) + '" value="' + esc(c.icon) + '">' +
          '</div>' +
        '</td>' +
        '<td data-label="이름"><input class="input input-mini" data-cat-name="' + esc(c.id) + '" value="' + esc(c.name) + '" maxlength="12" aria-label="카테고리 이름"></td>' +
        '<td data-label="앱 수"><span class="muted">' + n + '개</span></td>' +
        '<td data-label="관리" class="cell-actions">' +
          '<button class="btn btn-sm btn-ghost" type="button" data-action="cat-save" data-id="' + esc(c.id) + '">저장</button>' +
          '<button class="btn btn-sm btn-danger-ghost" type="button" data-action="cat-del" data-id="' + esc(c.id) + '">삭제</button>' +
        '</td>' +
      '</tr>' +
      '<tr class="emoji-row" id="emojiPanel-' + esc(c.id) + '" data-emoji-row="' + esc(c.id) + '" data-emoji-panel="' + esc(c.id) + '" hidden>' +
        '<td colspan="4">' + emojiPickerHtml(c.id, c.icon, '고른 뒤 ‘저장’을 누르면 홈 탭·등록 화면에 반영돼요.') + '</td>' +
      '</tr>';
    }).join('');

    return '' +
      '<section class="panel">' +
        '<div class="panel-head"><h2>새 카테고리 추가</h2></div>' +
        '<form class="inline-form" id="catAddForm">' +
          '<div class="inline-field inline-emoji"><label>아이콘</label>' +
            '<div class="emoji-cell">' +
              '<button class="emoji-preview-btn is-lg" type="button" data-emoji-pick="new"' +
                ' aria-expanded="true" aria-controls="emojiPanel-new" aria-label="새 카테고리 아이콘 고르기">' +
                '<span data-emoji-preview="new">📁</span>' +
                '<span class="caret" aria-hidden="true">▾</span>' +
              '</button>' +
              '<input type="hidden" id="newCatIcon" name="icon" value="📁">' +
            '</div>' +
          '</div>' +
          '<div class="inline-field grow"><label for="newCatName">이름</label><input class="input input-mini" id="newCatName" name="name" placeholder="예) 교육·학습" maxlength="12" autocomplete="off"></div>' +
          '<button class="btn btn-primary" type="submit">＋ 카테고리 추가</button>' +
        '</form>' +
        '<div class="emoji-new-panel">' + emojiPickerHtml('new', '📁', '아이콘을 고른 뒤 이름을 적고 ‘카테고리 추가’를 누르세요.', true) + '</div>' +
        '<p class="panel-note">추가하면 홈 화면 카테고리 탭과 등록 페이지 드롭다운에 바로 나타납니다. 아이콘은 목록의 이모지를 눌러 바꾼 뒤 <strong>저장</strong>을 누르세요.</p>' +
      '</section>' +

      '<section class="panel">' +
        '<div class="panel-head"><h2>카테고리 목록 <span class="count-chip">' + cats.length + '</span></h2></div>' +
        '<div class="table-wrap">' +
          '<table class="admin-table">' +
            '<thead><tr><th class="w-90">아이콘</th><th>이름</th><th class="w-90">앱 수</th><th class="w-180">관리</th></tr></thead>' +
            '<tbody>' + rows + '</tbody>' +
          '</table>' +
        '</div>' +
      '</section>';
  }

  /* ══════════════════════════════════════════
     회원
     ══════════════════════════════════════════ */
  function membersHtml() {
    return '' +
      '<section class="panel">' +
        '<div class="panel-head">' +
          '<h2>회원 목록 <span class="count-chip" id="memberCount">' + PWStore.members().length + '</span></h2>' +
          '<div class="panel-tools">' +
            '<input class="input input-search" id="memberSearch" type="search" placeholder="이름·아이디·가게 검색" value="' + esc(state.memberQuery) + '" aria-label="회원 검색">' +
            '<select class="select select-mini" id="memberRole" aria-label="권한 필터">' +
              ['전체'].concat(PWStore.ROLES).map(function (r) {
                return '<option value="' + esc(r) + '"' + (state.memberRole === r ? ' selected' : '') + '>' + esc(r) + '</option>';
              }).join('') +
            '</select>' +
            '<button class="btn btn-primary btn-sm" type="button" data-action="member-add">＋ 회원 추가</button>' +
          '</div>' +
        '</div>' +
        '<div id="memberTableWrap">' + membersTableHtml() + '</div>' +
        '<p class="panel-note">권한을 바꾸면 즉시 저장됩니다. <strong>정지</strong> 상태의 회원은 홈에서 로그인할 수 없습니다. 회원은 홈 로그인 창의 <strong>회원가입</strong>·<strong>비밀번호 찾기</strong>로 직접 가입하거나 비밀번호를 바꿀 수 있습니다.</p>' +
      '</section>';
  }

  function membersTableHtml() {
    var q = state.memberQuery.trim().toLowerCase();
    var list = PWStore.members().filter(function (m) {
      if (state.memberRole !== '전체' && m.role !== state.memberRole) return false;
      if (!q) return true;
      return (m.name + ' ' + m.loginId + ' ' + m.shop + ' ' + m.email).toLowerCase().indexOf(q) >= 0;
    });

    if (!list.length) return '<div class="admin-empty">조건에 맞는 회원이 없습니다.</div>';

    var rows = list.map(function (m) {
      return '<tr data-member-row="' + esc(m.id) + '">' +
        '<td data-label="회원">' +
          '<span class="cell-person"><span class="person-avatar">' + esc(m.name.slice(0, 1)) + '</span>' +
            '<span class="person-text"><strong>' + esc(m.name) + '</strong><span>' + esc(m.loginId) + ' · ' + esc(m.email) + '</span></span>' +
          '</span>' +
        '</td>' +
        '<td data-label="가게">' + (esc(m.shop) || '<span class="muted">—</span>') + '</td>' +
        '<td data-label="권한">' +
          '<select class="select select-mini" data-member-role="' + esc(m.id) + '" aria-label="' + esc(m.name) + ' 권한">' +
            PWStore.ROLES.map(function (r) {
              return '<option value="' + esc(r) + '"' + (m.role === r ? ' selected' : '') + '>' + esc(r) + '</option>';
            }).join('') +
          '</select>' +
        '</td>' +
        '<td data-label="상태">' + statusBadge(m.status) + '</td>' +
        '<td data-label="가입일"><span class="muted">' + esc(m.joinedAt) + '</span></td>' +
        '<td data-label="관리" class="cell-actions">' +
          '<button class="btn btn-sm ' + (m.status === '정지' ? 'btn-soft' : 'btn-ghost') + '" type="button" data-action="member-status" data-id="' + esc(m.id) + '">' +
            (m.status === '정지' ? '정지 해제' : '정지') + '</button>' +
          '<button class="btn btn-sm btn-danger-ghost" type="button" data-action="member-del" data-id="' + esc(m.id) + '">삭제</button>' +
        '</td>' +
      '</tr>';
    }).join('');

    return '<div class="table-wrap"><table class="admin-table">' +
      '<thead><tr><th>회원</th><th>가게</th><th class="w-150">권한</th><th class="w-90">상태</th><th class="w-110">가입일</th><th class="w-190">관리</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  }

  function openMemberModal() {
    openModal('' +
      '<form id="memberForm" class="admin-modal-body" novalidate>' +
        '<p class="eyebrow">New member</p>' +
        '<h2 class="admin-modal-title">회원 추가</h2>' +
        '<p class="admin-modal-text">추가한 회원은 홈 화면 로그인에서 바로 사용할 수 있습니다.</p>' +
        '<div class="form-grid-2">' +
          '<div class="field"><label for="nmName">이름</label><input class="input" id="nmName" name="name" placeholder="예) 홍사장" required></div>' +
          '<div class="field"><label for="nmShop">가게·소속</label><input class="input" id="nmShop" name="shop" placeholder="예) 홍카페"></div>' +
          '<div class="field"><label for="nmId">아이디</label><input class="input" id="nmId" name="loginId" placeholder="영문·숫자 3~20자" autocomplete="off" required></div>' +
          '<div class="field"><label for="nmPw">비밀번호</label><input class="input" id="nmPw" name="password" type="text" value="1234" required></div>' +
          '<div class="field"><label for="nmEmail">이메일</label><input class="input" id="nmEmail" name="email" type="email" placeholder="name@example.com"></div>' +
          '<div class="field"><label for="nmRole">권한</label><select class="select" id="nmRole" name="role">' +
            PWStore.ROLES.map(function (r) { return '<option value="' + esc(r) + '">' + esc(r) + '</option>'; }).join('') +
          '</select></div>' +
        '</div>' +
        '<div class="field"><label for="nmMemo">메모</label><input class="input" id="nmMemo" name="memo" placeholder="관리 메모 (선택)"></div>' +
        '<div class="field-error" id="nmError"></div>' +
        '<div class="admin-modal-actions">' +
          '<button class="btn btn-ghost" type="button" data-modal-close="1">취소</button>' +
          '<button class="btn btn-primary" type="submit">회원 추가</button>' +
        '</div>' +
      '</form>');

    var form = document.getElementById('memberForm');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = form.elements;
      var data = {
        name: f.name.value.trim(),
        shop: f.shop.value.trim(),
        loginId: f.loginId.value.trim(),
        password: f.password.value,
        email: f.email.value.trim(),
        role: f.role.value,
        memo: f.memo.value.trim()
      };
      var errEl = document.getElementById('nmError');
      if (!data.name) { errEl.textContent = '이름을 입력해 주세요.'; errEl.classList.add('show'); return; }
      var res = PWStore.addMember(data);
      if (!res.ok) {
        errEl.textContent = res.reason === 'id-dup' ? '이미 사용 중인 아이디입니다.'
          : res.reason === 'id-format' ? '아이디는 영문·숫자 3~20자로 입력해 주세요.'
          : res.reason === 'pw' ? '비밀번호는 4자 이상으로 입력해 주세요.'
          : '아이디를 확인해 주세요.';
        errEl.classList.add('show');
        return;
      }
      closeModal();
      render();
      toast(res.member.name + ' 회원을 추가했어요');
    });
  }

  /* ══════════════════════════════════════════
     결제
     ══════════════════════════════════════════ */
  function paymentsHtml() {
    var pays = PWStore.payments();
    var done = pays.filter(function (p) { return p.status === '결제 완료'; });
    var waiting = pays.filter(function (p) { return p.status === '승인 대기'; });
    var refunded = pays.filter(function (p) { return p.status === '환불/취소'; });
    var doneSum = done.reduce(function (n, p) { return n + p.amount; }, 0);
    var pendingApps = PW.adminApps().filter(function (a) { return a.status === 'pending'; });

    return '' +
      opStripHtml(PWStore.operation(), pendingApps.length) +

      '<div class="pay-summary">' +
        '<div class="pay-stat"><span>결제 완료</span><strong>' + done.length + '건</strong><em>' + won(doneSum) + '</em></div>' +
        '<div class="pay-stat is-wait"><span>승인 대기</span><strong>' + waiting.length + '건</strong><em>' + won(waiting.reduce(function (n, p) { return n + p.amount; }, 0)) + '</em></div>' +
        '<div class="pay-stat is-refund"><span>환불/취소</span><strong>' + refunded.length + '건</strong><em>' + won(refunded.reduce(function (n, p) { return n + p.amount; }, 0)) + '</em></div>' +
      '</div>' +

      '<section class="panel">' +
        '<div class="panel-head">' +
          '<h2>결제 내역 <span class="count-chip">' + pays.length + '</span></h2>' +
          '<div class="panel-tools">' +
            '<select class="select select-mini" id="payFilter" aria-label="결제 상태 필터">' +
              ['전체', '결제 완료', '승인 대기', '환불/취소'].map(function (s) {
                return '<option value="' + esc(s) + '"' + (state.payFilter === s ? ' selected' : '') + '>' + esc(s) + '</option>';
              }).join('') +
            '</select>' +
            '<button class="btn btn-primary btn-sm" type="button" data-action="pay-add">＋ 새 결제 등록</button>' +
          '</div>' +
        '</div>' +
        '<div id="payTableWrap">' + paymentsTableHtml() + '</div>' +
        '<p class="panel-note">등록 화면에서 요금제를 결제하면 이 표에 <strong>결제 완료</strong>로 자동 기록됩니다. 상단 노출 상품을 <strong>결제 완료</strong>로 바꾸면 그 앱이 홈 추천 슬롯에 <strong>★ 추천</strong>으로 올라가고, 환불/취소로 바꾸면 내려갑니다.</p>' +
      '</section>';
  }

  function paymentsTableHtml() {
    var pays = PWStore.payments().filter(function (p) {
      return state.payFilter === '전체' || p.status === state.payFilter;
    });
    if (!pays.length) return '<div class="admin-empty">해당 상태의 결제 내역이 없습니다.</div>';

    var rows = pays.map(function (p) {
      var hidden = !PW.findApp(p.appId);
      return '<tr>' +
        '<td data-label="앱">' +
          '<span class="cell-app"><strong>' + esc(appName(p.appId)) + '</strong>' +
          '<span>' + (hidden ? '노출 안 됨' : '설치 페이지 연결됨') + '</span></span>' +
        '</td>' +
        '<td data-label="상품">' + esc(p.product) + '</td>' +
        '<td data-label="금액" class="num">' + won(p.amount) + '</td>' +
        '<td data-label="상태">' +
          '<select class="select select-mini st-select" data-pay-status="' + esc(p.id) + '" aria-label="결제 상태">' +
            ['결제 완료', '승인 대기', '환불/취소'].map(function (s) {
              return '<option value="' + esc(s) + '"' + (p.status === s ? ' selected' : '') + '>' + esc(s) + '</option>';
            }).join('') +
          '</select>' +
        '</td>' +
        '<td data-label="구매자"><span class="muted">' + esc(p.buyer || '—') + '</span></td>' +
        '<td data-label="날짜"><span class="muted">' + esc(p.date) + '</span></td>' +
        '<td data-label="관리" class="cell-actions">' +
          '<button class="btn btn-sm btn-danger-ghost" type="button" data-action="pay-del" data-id="' + esc(p.id) + '">삭제</button>' +
        '</td>' +
      '</tr>';
    }).join('');

    return '<div class="table-wrap"><table class="admin-table">' +
      '<thead><tr><th>앱</th><th>상품</th><th class="w-110">금액</th><th class="w-140">상태</th><th class="w-90">구매자</th><th class="w-110">날짜</th><th class="w-80">관리</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  }

  function recommendationSync(payId) {
    var pay = PWStore.payments().filter(function (p) { return p.id === payId; })[0];
    if (!pay) return null;
    if (pay.product.indexOf('상단') < 0) return null;
    if (pay.status === '결제 완료') {
      PW.setRecommended(pay.appId, true);
      return { appId: pay.appId, on: true };
    }
    if (pay.status === '환불/취소') {
      var others = PWStore.payments().filter(function (p) {
        return p.id !== payId && p.appId === pay.appId && p.status === '결제 완료' && p.product.indexOf('상단') >= 0;
      });
      if (!others.length) {
        PW.setRecommended(pay.appId, false);
        return { appId: pay.appId, on: false };
      }
    }
    return null;
  }

  function openPaymentModal() {
    var apps = PW.adminApps();
    var today = PWStore.today();
    openModal('' +
      '<form id="payForm" class="admin-modal-body" novalidate>' +
        '<p class="eyebrow">New payment</p>' +
        '<h2 class="admin-modal-title">새 결제 등록</h2>' +
        '<p class="admin-modal-text">데모에서는 실제 결제 없이 내역만 저장됩니다.</p>' +
        '<div class="form-grid-2">' +
          '<div class="field"><label for="npApp">앱</label><select class="select" id="npApp" name="appId">' +
            apps.map(function (a) {
              return '<option value="' + esc(a.id) + '">' + esc(a.name) + (a.deleted ? ' (숨김)' : '') + '</option>';
            }).join('') +
          '</select></div>' +
          '<div class="field"><label for="npProduct">상품</label><select class="select" id="npProduct" name="product">' +
            ['상단 노출 (30일)', '배너 광고 (30일)', '카테고리 상위 노출 (30일)'].map(function (p) {
              return '<option value="' + esc(p) + '">' + esc(p) + '</option>';
            }).join('') +
          '</select></div>' +
          '<div class="field"><label for="npAmount">금액 (원)</label><input class="input" id="npAmount" name="amount" type="number" min="0" step="100" value="9900"></div>' +
          '<div class="field"><label for="npStatus">상태</label><select class="select" id="npStatus" name="status">' +
            ['승인 대기', '결제 완료', '환불/취소'].map(function (s) {
              return '<option value="' + esc(s) + '">' + esc(s) + '</option>';
            }).join('') +
          '</select></div>' +
          '<div class="field"><label for="npBuyer">구매자</label><input class="input" id="npBuyer" name="buyer" placeholder="예) 김사장"></div>' +
          '<div class="field"><label for="npDate">결제일</label><input class="input" id="npDate" name="date" type="date" value="' + today + '"></div>' +
        '</div>' +
        '<div class="field"><label for="npMemo">메모</label><input class="input" id="npMemo" name="memo" placeholder="관리 메모 (선택)"></div>' +
        '<div class="field-error" id="npError"></div>' +
        '<div class="admin-modal-actions">' +
          '<button class="btn btn-ghost" type="button" data-modal-close="1">취소</button>' +
          '<button class="btn btn-primary" type="submit">결제 등록</button>' +
        '</div>' +
      '</form>');

    var form = document.getElementById('payForm');
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var f = form.elements;
      var res = PWStore.addPayment({
        appId: f.appId.value,
        product: f.product.value,
        amount: f.amount.value,
        status: f.status.value,
        buyer: f.buyer.value.trim(),
        date: f.date.value || PWStore.today(),
        memo: f.memo.value.trim()
      });
      if (!res.ok) {
        var errEl = document.getElementById('npError');
        errEl.textContent = res.reason === 'amount' ? '금액을 0원 이상 숫자로 입력해 주세요.' : '앱을 선택해 주세요.';
        errEl.classList.add('show');
        return;
      }
      var sync = recommendationSync(res.payment.id);
      closeModal();
      render();
      toast(sync
        ? appName(sync.appId) + PW.josa(appName(sync.appId), '을', '를') + ' 홈 추천 슬롯에 ' + (sync.on ? '올렸어요' : '내렸어요')
        : '결제 내역을 등록했어요');
    });
  }

  /* ══════════════════════════════════════════
     구글 광고
     ══════════════════════════════════════════ */
  function switchHtml(on, attrs, label) {
    return '<button class="switch' + (on ? ' on' : '') + '" type="button" role="switch" aria-checked="' + (on ? 'true' : 'false') + '"' +
      (label ? ' aria-label="' + esc(label) + '"' : '') + ' ' + attrs + '>' +
      '<span class="knob"></span><span class="switch-text">' + (on ? 'ON' : 'OFF') + '</span></button>';
  }

  function adFormatOptions(selected) {
    var formats = PWStore.AD_FORMATS;
    return Object.keys(formats).map(function (k) {
      return '<option value="' + k + '"' + (k === selected ? ' selected' : '') + '>' + esc(formats[k].label) + '</option>';
    }).join('');
  }

  function adLive(slot, masterOn, clientOk) {
    return !!(masterOn && clientOk && slot && slot.on !== false && String(slot.id || '').trim());
  }

  function adsHtml() {
    var ads = PWStore.adsense();
    var sum = PWStore.adsenseSummary();
    var placements = PWStore.AD_PLACEMENTS;
    var formats = PWStore.AD_FORMATS;
    var client = ads.client || '';
    var adsTxt = PWStore.adsTxtLine(client);

    var slotRows = placements.map(function (p) {
      var s = ads.slots[p.key] || { id: '', on: true, format: p.format };
      var live = adLive(s, ads.enabled, sum.clientOk);
      var saved = String(s.id || '').trim();
      return '<tr data-ad-row="' + p.key + '">' +
        '<td data-label="위치"><strong>' + esc(p.label) + '</strong>' +
          '<span class="cell-sub">' + esc(p.page) + ' · ' + esc(p.desc) + '</span></td>' +
        '<td data-label="슬롯 코드" class="cell-ad-code">' +
          '<textarea class="input input-code" rows="2" data-ad-slot-code="' + p.key + '" aria-label="' + esc(p.label) + ' 슬롯 코드" placeholder="&lt;ins class=&quot;adsbygoogle&quot; data-ad-slot=&quot;1234567890&quot;&gt; 또는 1234567890">' + esc(saved) + '</textarea>' +
          '<span class="ad-extract' + (saved ? ' is-saved' : '') + '" data-ad-slot-chip="' + p.key + '">' + (saved ? '✓ 슬롯 ' + esc(saved) + ' 저장됨' : '코드를 붙여넣으면 슬롯 번호를 자동 추출') + '</span>' +
        '</td>' +
        '<td data-label="광고 형식"><select class="select select-mini" data-ad-format="' + p.key + '" aria-label="' + esc(p.label) + ' 광고 형식">' + adFormatOptions(s.format) + '</select></td>' +
        '<td data-label="노출">' + switchHtml(s.on !== false, 'data-ad-slot-toggle="' + p.key + '"', p.label + ' 광고 노출') + '</td>' +
        '<td data-label="상태"><span class="st ' + (live ? 'ok' : 'refund') + '">' + (live ? '노출 중' : '숨김') + '</span></td>' +
      '</tr>';
    }).join('');

    var customRows = ads.custom.map(function (c) {
      var place = placements.filter(function (p) { return p.key === c.placement; })[0];
      var live = adLive(c, ads.enabled, sum.clientOk);
      return '<tr>' +
        '<td data-label="슬롯"><strong>' + esc(c.name) + '</strong>' +
          '<span class="cell-sub">커스텀 · ' + esc(place ? place.label : c.placement) + '</span></td>' +
        '<td data-label="슬롯 코드"><span class="ad-code-static">' + (String(c.id || '').trim() ? esc(c.id) : '슬롯 ID 없음') + '</span></td>' +
        '<td data-label="광고 형식"><span class="ad-code-static">' + esc((formats[c.format] || formats.display).label) + '</span></td>' +
        '<td data-label="노출">' + switchHtml(c.on !== false, 'data-custom-ad-toggle="' + esc(c.uid) + '"', c.name + ' 광고 노출') + '</td>' +
        '<td data-label="상태"><span class="st ' + (live ? 'ok' : 'refund') + '">' + (live ? '노출 중' : '숨김') + '</span></td>' +
        '<td data-label="관리" class="cell-actions">' +
          '<button class="btn btn-sm btn-ghost" type="button" data-custom-ad-edit="' + esc(c.uid) + '">수정</button>' +
          '<button class="btn btn-sm btn-danger-ghost" type="button" data-custom-ad-del="' + esc(c.uid) + '">삭제</button>' +
        '</td>' +
      '</tr>';
    }).join('');

    var customEmpty = '<tr class="ad-empty-row"><td colspan="6">' +
      '아직 커스텀 슬롯이 없습니다. <strong>＋ 커스텀 슬롯 추가</strong>로 원하는 위치에 광고 단위를 더 붙일 수 있어요.' +
      '</td></tr>';

    var previews = placements.map(function (p) {
      var s = ads.slots[p.key] || {};
      var live = adLive(s, ads.enabled, sum.clientOk);
      return '<span class="ad-mini-chip ' + (live ? 'on' : 'off') + '" title="' + esc(p.page) + '">' +
        esc(p.label) + ' ' + (live ? '노출' : '숨김') + '</span>';
    }).join('') + ads.custom.map(function (c) {
      var place = placements.filter(function (p) { return p.key === c.placement; })[0];
      var live = adLive(c, ads.enabled, sum.clientOk);
      return '<span class="ad-mini-chip ' + (live ? 'on' : 'off') + '">' + esc(c.name) + ' ' + (live ? '노출' : '숨김') + '</span>';
    }).join('');

    var clientStatus = sum.clientOk
      ? '<span class="ad-extract is-saved" id="adsClientStatus">✓ ' + esc(client) + ' 인식됨 — 실제 페이지 &lt;head&gt;에 애드센스 스크립트 1회 삽입</span>'
      : '<span class="ad-extract" id="adsClientStatus">게시자 ID가 없으면 자동 광고 스크립트도, 슬롯 광고도 표시되지 않습니다.</span>';

    return '' +
      '<div class="ads-guide">' +
        '<span class="ads-guide-ico" aria-hidden="true">💡</span>' +
        '<div class="ads-guide-body">' +
          '<strong>헷갈리지 않는 입력 방식 — 코드 전체든 ID만이든 그대로 붙여넣으세요</strong>' +
          '<p>구글 애드센스에서 복사한 <code>&lt;script&gt;</code> 코드나 <code>&lt;ins&gt;</code> 코드 전체를 그대로 붙여넣어도 되고, <code>ca-pub-...</code> / 슬롯 번호만 넣어도 됩니다. 붙여넣으면 ID가 자동으로 추출되어 실제 페이지에 삽입됩니다.</p>' +
        '</div>' +
      '</div>' +

      '<form id="adsForm" class="ads-form">' +
        '<section class="panel">' +
          '<div class="panel-head"><h2>자동 광고 · 게시자 ID</h2>' +
            '<span class="ad-summary">실제 노출 <strong>' + sum.live + '</strong>/' + sum.total + ' 위치</span></div>' +
          '<div class="switch-row">' +
            '<div class="switch-row-text"><strong>자동 광고 (Auto Ads) ' +
              '<span class="status-pill ' + (ads.enabled ? 'on' : 'off') + '"><span class="dot"></span>' + (ads.enabled ? 'ON' : 'OFF') + '</span></strong>' +
              '<span>ON이고 게시자 ID가 있으면 홈·설치·가이드·등록 페이지 <code>&lt;head&gt;</code>에 애드센스 스크립트가 자동 삽입됩니다. 끄면 모든 광고가 즉시 사라집니다.</span></div>' +
            switchHtml(ads.enabled, 'data-ad-master', '자동 광고 켜기/끄기') +
          '</div>' +
          '<div class="field">' +
            '<label for="adsClient">전체 &lt;head&gt; 코드 / 게시자 ID (ca-pub-...)</label>' +
            '<textarea class="input input-code" id="adsClient" name="client" rows="2" placeholder="&lt;script async src=&quot;https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=ca-pub-1234567890123456&quot; crossorigin=&quot;anonymous&quot;&gt;&lt;/script&gt;  — 또는  ca-pub-1234567890123456">' + esc(client) + '</textarea>' +
            '<div class="ad-status-line" id="adsClientStatus">' + clientStatus + '</div>' +
          '</div>' +
          '<div class="ads-txt">' +
            '<div class="ads-txt-head"><strong>ads.txt 도우미</strong><span>애드센스 승인 후 사이트 루트에 <code>ads.txt</code>로 올리면 됩니다.</span></div>' +
            '<div class="ads-txt-row">' +
              '<code id="adsTxtLine">' + (adsTxt ? esc(adsTxt) : '게시자 ID를 입력하면 자동으로 만들어집니다') + '</code>' +
              '<button class="btn btn-sm btn-ghost" type="button" data-copy-adstxt' + (adsTxt ? '' : ' disabled') + '>복사</button>' +
            '</div>' +
          '</div>' +
        '</section>' +

        '<section class="panel">' +
          '<div class="panel-head"><h2>위치별 슬롯 <span class="count-chip">' + placements.length + '</span></h2>' +
            '<div class="panel-tools"><span class="panel-note start">슬롯 코드·형식은 <strong>설정 저장</strong>을 눌러 반영합니다.</span></div></div>' +
          '<div class="table-wrap"><table class="admin-table ad-slot-table">' +
            '<thead><tr><th>위치</th><th>슬롯 코드 (코드 전체 붙여넣기 가능)</th><th class="w-140">광고 형식</th><th class="w-90">노출</th><th class="w-80">상태</th></tr></thead>' +
            '<tbody>' + slotRows + '</tbody>' +
          '</table></div>' +
          '<div class="ads-savebar">' +
            '<button class="btn btn-primary" type="submit">설정 저장</button>' +
            '<span class="save-hint">노출(ON/OFF)·자동 광고 스위치는 누르는 즉시 저장됩니다.</span>' +
          '</div>' +
        '</section>' +
      '</form>' +

      '<section class="panel">' +
        '<div class="panel-head"><h2>커스텀 슬롯 <span class="count-chip">' + ads.custom.length + '</span></h2>' +
          '<div class="panel-tools"><button class="btn btn-primary btn-sm" type="button" data-custom-ad-add>＋ 커스텀 슬롯 추가</button></div></div>' +
        '<div class="table-wrap"><table class="admin-table">' +
          '<thead><tr><th>슬롯</th><th class="w-140">슬롯 ID</th><th class="w-140">광고 형식</th><th class="w-90">노출</th><th class="w-80">상태</th><th class="w-140">관리</th></tr></thead>' +
          '<tbody>' + (customRows || customEmpty) + '</tbody>' +
        '</table></div>' +
        '<p class="panel-note">기본 9개 위치에 광고 단위를 더 붙이거나, 원하는 위치에 새 슬롯을 등록할 수 있습니다. 커스텀 슬롯도 <strong>전체 광고 ON + 게시자 ID + 슬롯 ON + 슬롯 ID</strong>를 모두 만족해야 표시됩니다.</p>' +
      '</section>' +

      '<section class="panel">' +
        '<div class="panel-head"><h2>페이지 반영 상태</h2>' +
          '<div class="panel-tools"><a class="btn btn-ghost btn-sm" href="index.html" target="_blank" rel="noopener">홈에서 보기 ↗</a>' +
          '<a class="btn btn-ghost btn-sm" href="guide.html" target="_blank" rel="noopener">가이드에서 보기 ↗</a></div></div>' +
        '<div class="ad-mini">' + previews + '</div>' +
        '<p class="panel-note">일반 화면은 <strong>전체 광고 ON + 게시자 ID 입력 + 해당 위치 ON + 슬롯 ID 입력</strong>을 모두 만족하는 자리만 보여 줍니다. 하나라도 비면 광고 박스도 여백도 남기지 않고 0px로 사라집니다.</p>' +
      '</section>';
  }

  /* 커스텀 슬롯 추가·수정 모달 */
  function customAdModal(existing) {
    var placements = PWStore.AD_PLACEMENTS;
    var c = existing || { name: '', placement: 'home_top', format: 'display', id: '' };
    openModal('' +
      '<div class="admin-modal-body">' +
        '<p class="eyebrow">Custom slot</p>' +
        '<h2 class="admin-modal-title">' + (existing ? '커스텀 슬롯 수정' : '커스텀 슬롯 추가') + '</h2>' +
        '<div class="field"><label for="caName">슬롯 이름</label>' +
          '<input class="input" id="caName" value="' + esc(c.name) + '" placeholder="예) 가이드 중간 브랜드 배너" maxlength="40"></div>' +
        '<div class="form-grid-2">' +
          '<div class="field"><label for="caPlacement">붙일 위치</label>' +
            '<select class="select" id="caPlacement">' + placements.map(function (p) {
              return '<option value="' + p.key + '"' + (p.key === c.placement ? ' selected' : '') + '>' + esc(p.label) + ' (' + esc(p.page) + ')</option>';
            }).join('') + '</select></div>' +
          '<div class="field"><label for="caFormat">광고 형식</label>' +
            '<select class="select" id="caFormat">' + adFormatOptions(c.format) + '</select></div>' +
        '</div>' +
        '<div class="field"><label for="caCode">슬롯 코드 / 슬롯 ID</label>' +
          '<textarea class="input input-code" id="caCode" rows="2" placeholder="&lt;ins class=&quot;adsbygoogle&quot; data-ad-slot=&quot;1234567890&quot;&gt; 전체를 붙여넣어도 됩니다">' + esc(c.id) + '</textarea>' +
          '<div class="ad-status-line" id="caCodeStatus">' + (c.id ? '✓ 슬롯 ' + esc(c.id) : '슬롯 코드를 붙여넣으면 번호를 자동 추출합니다.') + '</div></div>' +
        '<div class="admin-modal-actions">' +
          '<button class="btn btn-ghost" type="button" data-ca-cancel>취소</button>' +
          '<button class="btn btn-primary" type="button" data-ca-save>' + (existing ? '저장' : '추가') + '</button>' +
        '</div>' +
      '</div>');

    var nameEl = document.getElementById('caName');
    var placeEl = document.getElementById('caPlacement');
    var fmtEl = document.getElementById('caFormat');
    var codeEl = document.getElementById('caCode');
    var statusEl = document.getElementById('caCodeStatus');

    codeEl.addEventListener('input', function () {
      var raw = codeEl.value.trim();
      var id = PWStore.extractSlotId(raw);
      if (!id) {
        statusEl.className = 'ad-status-line';
        statusEl.textContent = raw ? '슬롯 번호를 찾지 못했어요. data-ad-slot="1234567890" 형태로 붙여넣어 주세요.' : '슬롯 코드를 붙여넣으면 번호를 자동 추출합니다.';
        return;
      }
      statusEl.className = 'ad-status-line is-ok';
      statusEl.textContent = raw === id ? '✓ 슬롯 ' + id : '🔎 코드에서 슬롯 ' + id + ' 자동 추출';
    });

    modalInner.querySelector('[data-ca-cancel]').addEventListener('click', closeModal);
    modalInner.querySelector('[data-ca-save]').addEventListener('click', function () {
      var name = nameEl.value.trim();
      var raw = codeEl.value.trim();
      var slotId = PWStore.extractSlotId(raw);
      if (!name) { nameEl.focus(); statusEl.className = 'ad-status-line'; statusEl.textContent = '슬롯 이름을 적어 주세요.'; return; }
      if (!slotId) { codeEl.focus(); statusEl.className = 'ad-status-line'; statusEl.textContent = '슬롯 코드에서 번호를 찾지 못했어요.'; return; }
      var item = {
        uid: existing ? existing.uid : undefined,
        name: name,
        placement: placeEl.value,
        format: fmtEl.value,
        id: slotId,
        on: existing ? existing.on !== false : true,
        layout: PWStore.extractLayoutKey(raw)
      };
      var list = PWStore.adsense().custom.filter(function (x) { return !existing || x.uid !== existing.uid; });
      list.push(item);
      PWStore.saveAdsense({ custom: list });
      closeModal();
      render();
      toast(existing ? '커스텀 슬롯을 수정했어요' : '커스텀 슬롯을 추가했어요');
    });
  }

  /* ══════════════════════════════════════════
     등록 앱
     ══════════════════════════════════════════ */
  function appsHtml() {
    var apps = PW.adminApps();
    var cats = PWStore.categories();
    var pending = apps.filter(function (a) { return a.status === 'pending'; });
    var rejected = apps.filter(function (a) { return a.status === 'rejected'; });
    var live = apps.filter(function (a) { return !a.deleted && a.status !== 'pending' && a.status !== 'rejected'; });

    function statusCell(a) {
      if (a.deleted) return '<span class="st stop">숨김</span>';
      if (a.status === 'pending') return '<span class="st wait">승인 대기</span>';
      if (a.status === 'rejected') return '<span class="st stop">반려(숨김)</span>';
      return '<span class="st ok">게시 중</span>';
    }

    function dateOnly(iso) {
      if (!iso) return '—';
      var d = new Date(iso);
      if (isNaN(d.getTime())) return '—';
      return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    }

    var rows = apps.map(function (a) {
      return '<tr' + (a.deleted || a.status === 'rejected' ? ' class="is-hidden-row"' : '') + '>' +
        '<td data-label="앱">' +
          '<span class="cell-person">' + PW.iconHtml(a, 'sm') +
            '<span class="person-text"><strong>' + esc(a.name) + '</strong><span>' + esc(PW.hostOf(a.url)) + '</span></span>' +
          '</span>' +
        '</td>' +
        '<td data-label="카테고리">' +
          '<select class="select select-mini" data-app-cat="' + esc(a.id) + '" aria-label="' + esc(a.name) + ' 카테고리">' +
            cats.map(function (c) {
              return '<option value="' + esc(c.id) + '"' + (a.categoryId === c.id ? ' selected' : '') + '>' + esc(c.icon) + ' ' + esc(c.name) + '</option>';
            }).join('') +
          '</select>' +
        '</td>' +
        '<td data-label="추천">' +
          '<button class="switch' + (a.recommended ? ' on' : '') + '" type="button" role="switch" aria-checked="' + (a.recommended ? 'true' : 'false') + '" data-app-reco="' + esc(a.id) + '"><span class="knob"></span><span class="switch-text">' + (a.recommended ? 'ON' : 'OFF') + '</span></button>' +
        '</td>' +
        '<td data-label="노출">' + statusCell(a) + '</td>' +
        '<td data-label="관리" class="cell-actions">' +
          '<a class="btn btn-sm btn-ghost" href="install.html?app=' + encodeURIComponent(a.id) + '" target="_blank" rel="noopener">설치 페이지 ↗</a>' +
          (a.status === 'rejected'
            ? '<button class="btn btn-sm btn-primary" type="button" data-action="app-approve" data-id="' + esc(a.id) + '">다시 승인</button>'
            : a.deleted
              ? '<button class="btn btn-sm btn-soft" type="button" data-action="app-restore" data-id="' + esc(a.id) + '">복구</button>'
              : '<button class="btn btn-sm btn-danger-ghost" type="button" data-action="app-del" data-id="' + esc(a.id) + '">삭제</button>') +
        '</td>' +
      '</tr>';
    }).join('');

    var pendingHtml = '';
    if (pending.length) {
      var pendingRows = pending.map(function (a) {
        return '<tr>' +
          '<td data-label="앱">' +
            '<span class="cell-person">' + PW.iconHtml(a, 'sm') +
              '<span class="person-text"><strong>' + esc(a.name) + '</strong><span>' + esc(PW.hostOf(a.url)) + '</span></span>' +
            '</span>' +
          '</td>' +
          '<td data-label="요금제">' + (a.planLabel
            ? '<strong>' + esc(a.planLabel) + '</strong> <span class="muted">' + won(a.planPrice) + '</span>'
            : '<span class="muted">' + (PWStore.isFreeMode() ? '무료 운영' : '요금제 정보 없음') + '</span>') + '</td>' +
          '<td data-label="카테고리"><span class="muted">' + esc(a.category) + '</span></td>' +
          '<td data-label="신청일"><span class="muted">' + dateOnly(a.createdAt) + '</span></td>' +
          '<td data-label="관리" class="cell-actions">' +
            '<button class="btn btn-sm btn-primary" type="button" data-action="app-approve" data-id="' + esc(a.id) + '">게시 승인</button>' +
            '<button class="btn btn-sm btn-danger-ghost" type="button" data-action="app-reject" data-id="' + esc(a.id) + '">반려(숨김)</button>' +
          '</td>' +
        '</tr>';
      }).join('');
      pendingHtml = '<section class="panel pending-panel">' +
        '<div class="panel-head"><h2>게시 승인 대기 <span class="count-chip">' + pending.length + '</span></h2>' +
          '<a class="btn btn-ghost btn-sm" href="index.html" target="_blank" rel="noopener">홈에서 확인 ↗</a></div>' +
        '<div class="table-wrap"><table class="admin-table">' +
          '<thead><tr><th>앱</th><th class="w-150">요금제</th><th class="w-120">카테고리</th><th class="w-110">신청일</th><th class="w-230">관리</th></tr></thead>' +
          '<tbody>' + pendingRows + '</tbody>' +
        '</table></div>' +
        '<p class="panel-note"><strong>게시 승인</strong>을 누르면 홈 화면에 즉시 게시됩니다. <strong>반려(숨김)</strong>하면 홈에 나오지 않고 반려 상태로 남으며, 아래 목록에서 다시 승인할 수 있습니다.</p>' +
      '</section>';
    }

    return pendingHtml +
      '<section class="panel">' +
        '<div class="panel-head"><h2>등록 앱 <span class="count-chip">' + live.length + '</span></h2>' +
          (rejected.length ? '<span class="panel-note start">반려(숨김) <strong>' + rejected.length + '건</strong></span>' : '') +
          '<div class="panel-tools"><a class="btn btn-ghost btn-sm" href="index.html" target="_blank" rel="noopener">홈에서 보기 ↗</a></div>' +
        '</div>' +
        '<div class="table-wrap"><table class="admin-table">' +
          '<thead><tr><th>앱</th><th class="w-160">카테고리</th><th class="w-90">★ 추천</th><th class="w-110">노출</th><th class="w-260">관리</th></tr></thead>' +
          '<tbody>' + rows + '</tbody></table></div>' +
        '<p class="panel-note">추천 스위치를 켜면 홈 상단 <strong>추천 슬롯</strong>에 카드가 고정됩니다. 기본 앱은 삭제해도 데이터가 남아 <strong>복구</strong>할 수 있습니다.</p>' +
      '</section>';
  }

  /* ══════════════════════════════════════
     계정 관리 (관리자 아이디·비밀번호)
     ══════════════════════════════════════ */
  function accountHtml() {
    var acc = PWStore.account();
    var dis = isOwner ? '' : 'disabled';
    var initial = String(acc.id || 'A').slice(0, 1).toUpperCase();

    return '' +
      '<div class="account-layout">' +
        '<section class="panel account-panel">' +
          '<div class="panel-head"><h2>관리자 아이디·비밀번호</h2><span class="acc-badge">🔑 최고 관리자 전용</span></div>' +

          '<div class="account-current">' +
            '<span class="acc-avatar-lg">' + esc(initial) + '</span>' +
            '<div class="account-current-text">' +
              '<span>현재 로그인 아이디</span>' +
              '<strong>' + esc(acc.id) + '</strong>' +
            '</div>' +
            '<span class="st ok">사용 중</span>' +
          '</div>' +

          (isOwner ? '' :
            '<div class="inline-alert">계정 변경은 <strong>최고 관리자</strong>만 할 수 있습니다. 현재 ' + esc(sessionLabel()) + ' 권한입니다.</div>') +

          '<form id="accountForm" class="account-form">' +
            '<div class="form-grid-2">' +
              '<div class="field"><label for="accNewId">새 아이디</label>' +
                '<input class="input" id="accNewId" name="newId" value="' + esc(acc.id) + '" autocomplete="username" ' + dis + '>' +
                '<div class="hint">영문·숫자 3~20자 · 그대로 두면 아이디는 바뀌지 않습니다.</div>' +
              '</div>' +
              '<div class="field"><label for="accCurrent">현재 비밀번호 <span class="req">*</span></label>' +
                '<input class="input" id="accCurrent" name="current" type="password" autocomplete="current-password" placeholder="지금 쓰는 비밀번호" ' + dis + '>' +
                '<div class="hint">본인 확인을 위해 꼭 입력해 주세요.</div>' +
              '</div>' +
            '</div>' +
            '<div class="form-grid-2">' +
              '<div class="field"><label for="accNewPw">새 비밀번호</label>' +
                '<input class="input" id="accNewPw" name="newPw" type="password" placeholder="바꿀 때만 입력 (4자 이상)" autocomplete="new-password" ' + dis + '>' +
              '</div>' +
              '<div class="field"><label for="accNewPw2">새 비밀번호 확인</label>' +
                '<input class="input" id="accNewPw2" name="newPw2" type="password" placeholder="한 번 더 입력" autocomplete="new-password" ' + dis + '>' +
              '</div>' +
            '</div>' +
            '<label class="check"><input type="checkbox" id="accReveal" ' + dis + '> <span>새 비밀번호 표시</span></label>' +
            '<div class="field-error" id="accError"></div>' +
            '<div class="admin-modal-actions start">' +
              '<button class="btn btn-primary" type="submit" ' + dis + '>아이디·비밀번호 변경</button>' +
              '<button class="btn btn-ghost" type="reset">입력 초기화</button>' +
            '</div>' +
            '<p class="panel-note">변경한 아이디·비밀번호는 <strong>다음 로그인부터</strong> 적용됩니다. 지금 로그인된 상태는 그대로 유지돼요.</p>' +
          '</form>' +
        '</section>' +

        '<aside class="account-side">' +
          '<section class="panel">' +
            '<div class="panel-head"><h2>보안 안내</h2></div>' +
            '<ul class="account-tips">' +
              '<li>아이디를 바꾸면 <strong>다음 로그인</strong>부터 새 아이디를 써야 합니다.</li>' +
              '<li>비밀번호는 4자 이상이면 되지만, 실제 서비스에서는 8자 이상과 2단계 인증을 권합니다.</li>' +
              '<li>데모 기본 계정은 <kbd>admin</kbd> / <kbd>admin</kbd>입니다. 바꾼 정보는 이 브라우저에만 저장됩니다.</li>' +
            '</ul>' +
          '</section>' +
          '<section class="panel">' +
            '<div class="panel-head"><h2>지금 로그인 정보</h2></div>' +
            '<dl class="account-meta">' +
              '<div><dt>권한</dt><dd>' + esc(sessionLabel()) + '</dd></div>' +
              '<div><dt>아이디</dt><dd>' + esc(acc.id) + '</dd></div>' +
              '<div><dt>저장 위치</dt><dd>이 브라우저(localStorage)</dd></div>' +
            '</dl>' +
          '</section>' +
        '</aside>' +
      '</div>';
  }

  /* ══════════════════════════════════════════
     사이트 설정
     ══════════════════════════════════════════ */
  function settingsHtml() {
    var notice = PWStore.notice();
    var acc = PWStore.account();

    return '' +
      '<div class="admin-grid-2">' +
        '<section class="panel">' +
          '<div class="panel-head"><h2>사이트 공지 배너</h2></div>' +
          '<form id="noticeForm">' +
            '<div class="switch-row compact">' +
              '<div class="switch-row-text"><strong>홈 상단 공지 표시</strong><span>켜면 홈 화면 헤더 아래에 공지가 보입니다.</span></div>' +
              '<button class="switch' + (notice.enabled ? ' on' : '') + '" type="button" role="switch" aria-checked="' + (notice.enabled ? 'true' : 'false') + '" data-notice-toggle><span class="knob"></span><span class="switch-text">' + (notice.enabled ? 'ON' : 'OFF') + '</span></button>' +
            '</div>' +
            '<div class="field"><label for="noticeText">공지 문구</label>' +
              '<textarea class="input textarea" id="noticeText" name="text" rows="3" maxlength="160">' + esc(notice.text) + '</textarea>' +
              '<div class="hint">160자 이내 · 홈 상단 공지 줄에 그대로 표시됩니다.</div>' +
            '</div>' +
            '<div class="field"><label for="noticeTone">배너 색상</label>' +
              '<select class="select" id="noticeTone" name="tone">' +
                '<option value="gold"' + (notice.tone === 'gold' ? ' selected' : '') + '>샴페인 골드</option>' +
                '<option value="navy"' + (notice.tone === 'navy' ? ' selected' : '') + '>딥 네이비</option>' +
              '</select>' +
            '</div>' +
            '<div class="admin-modal-actions start"><button class="btn btn-primary" type="submit">공지 저장</button></div>' +
          '</form>' +
        '</section>' +

        '<section class="panel">' +
          '<div class="panel-head"><h2>관리자 계정</h2><button class="link-more" type="button" data-goto="account">계정 관리 →</button></div>' +
          '<div class="account-mini">' +
            '<span class="acc-avatar-lg">' + esc(String(acc.id || 'A').slice(0, 1).toUpperCase()) + '</span>' +
            '<div class="account-current-text">' +
              '<span>현재 로그인 아이디</span>' +
              '<strong>' + esc(acc.id) + '</strong>' +
            '</div>' +
          '</div>' +
          '<p class="panel-note start">아이디·비밀번호 변경은 왼쪽 메뉴의 <strong>🔑 계정 관리</strong> 탭에서 할 수 있습니다.</p>' +
          '<div class="admin-modal-actions start"><button class="btn btn-primary" type="button" data-goto="account">🔑 계정 관리로 이동</button></div>' +
        '</section>' +
      '</div>' +

      '<div class="admin-grid-2">' +
        '<section class="panel">' +
          '<div class="panel-head"><h2>설정 백업 / 복원</h2></div>' +
          '<p class="panel-note start">카테고리·회원·결제·광고·공지·앱 설정을 JSON 파일 하나로 내려받고 다시 올릴 수 있습니다.</p>' +
          '<div class="backup-actions">' +
            '<button class="btn btn-ghost" type="button" data-action="backup-export">⬇ 설정 JSON 내려받기</button>' +
            '<label class="btn btn-ghost file-btn">⬆ JSON 복원<input type="file" id="backupFile" accept="application/json,.json" hidden></label>' +
          '</div>' +
          '<p class="panel-note start">복원하면 현재 설정이 파일 내용으로 바뀝니다.</p>' +
        '</section>' +

        '<section class="panel danger-panel">' +
          '<div class="panel-head"><h2>데모 데이터 초기화</h2></div>' +
          '<p class="panel-note start">등록한 앱, 카테고리·회원·결제·광고 설정이 모두 지워지고 처음 데모 상태(관리자 <code>admin</code>/<code>admin</code>)로 돌아갑니다.</p>' +
          '<div class="backup-actions">' +
            '<button class="btn btn-danger" type="button" data-action="reset-demo" ' + (isOwner ? '' : 'disabled') + '>전체 초기화</button>' +
          '</div>' +
          (isOwner ? '' : '<p class="panel-note start">초기화는 최고 관리자만 할 수 있습니다.</p>') +
        '</section>' +
      '</div>' +

      '<section class="panel">' +
        '<div class="panel-head"><h2>스토어 정보</h2></div>' +
        '<dl class="info-list">' +
          '<div><dt>사이트</dt><dd><a href="index.html">PWA 스토어 데모</a></dd></div>' +
          '<div><dt>관리자 페이지</dt><dd><code>admin.html</code></dd></div>' +
          '<div><dt>저장 방식</dt><dd>브라우저 localStorage (데모)</dd></div>' +
          '<div><dt>현재 로그인</dt><dd>' + esc(session.name || session.loginId) + ' · ' + esc(sessionLabel()) + '</dd></div>' +
        '</dl>' +
      '</section>';
  }

  /* ══════════════════════════════════════════
     렌더/이벤트
     ══════════════════════════════════════════ */
  function render() {
    var meta = VIEW_META[state.view] || VIEW_META.dashboard;
    titleEl.textContent = meta.title;
    descEl.textContent = meta.desc;

    actionsEl.innerHTML = state.view === 'dashboard'
      ? '<a class="btn btn-ghost btn-sm" href="index.html" target="_blank" rel="noopener">홈 화면 열기 ↗</a>' +
        '<button class="btn btn-primary btn-sm" type="button" data-action="member-add">＋ 회원 추가</button>'
      : '';

    var html = '';
    if (state.view === 'dashboard') html = dashboardHtml();
    else if (state.view === 'operation') html = operationHtml();
    else if (state.view === 'categories') html = categoriesHtml();
    else if (state.view === 'members') html = membersHtml();
    else if (state.view === 'payments') html = paymentsHtml();
    else if (state.view === 'ads') html = adsHtml();
    else if (state.view === 'apps') html = appsHtml();
    else if (state.view === 'account') html = accountHtml();
    else if (state.view === 'settings') html = settingsHtml();
    viewEl.innerHTML = html;

    Array.prototype.forEach.call(navEl.querySelectorAll('button'), function (b) {
      b.classList.toggle('is-active', b.getAttribute('data-view') === state.view);
    });

    wireView();
  }

  function go(view) {
    if (!VIEW_META[view]) view = 'dashboard';
    state.view = view;
    try { history.replaceState(null, '', '#' + view); } catch (e) { /* noop */ }
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function inView(id) { return viewEl.querySelector('#' + id); }

  /* 관리자 계정 변경 폼 — 계정 관리 탭 */
  function wireAccountForm() {
    var form = inView('accountForm');
    if (!form) return;

    var reveal = inView('accReveal');
    if (reveal) reveal.addEventListener('change', function () {
      ['accNewPw', 'accNewPw2'].forEach(function (id) {
        var el = inView(id);
        if (el) el.type = reveal.checked ? 'text' : 'password';
      });
    });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var err = inView('accError');
      var pwEl = inView('accNewPw');
      var pw2El = inView('accNewPw2');
      var pw = pwEl ? pwEl.value : '';
      var pw2 = pw2El ? pw2El.value : '';

      function fail(msg) {
        err.textContent = msg;
        err.classList.add('show');
      }

      if (pw !== pw2) {
        fail('새 비밀번호와 새 비밀번호 확인이 일치하지 않습니다.');
        if (pw2El) pw2El.focus();
        return;
      }

      var res = PWStore.changeAccount(form.elements.current.value, form.elements.newId.value, pw || null);
      if (!res.ok) {
        fail(res.reason === 'current' ? '현재 비밀번호가 맞지 않습니다.'
          : res.reason === 'id-format' ? '아이디는 영문·숫자 3~20자로 입력해 주세요.'
          : res.reason === 'id-dup' ? '회원이 사용 중인 아이디입니다.'
          : res.reason === 'pw' ? '새 비밀번호는 4자 이상으로 입력해 주세요.'
          : '입력값을 확인해 주세요.');
        return;
      }

      render();
      toast('관리자 계정을 바꿨어요. 다음 로그인부터 적용됩니다');
    });
  }

  function planErrorText(reason) {
    return reason === 'label' ? '기간 라벨을 입력해 주세요.'
      : reason === 'label-long' ? '기간 라벨은 20자 이내로 입력해 주세요.'
      : reason === 'days' ? '일수는 1~3650 사이 숫자로 입력해 주세요.'
      : reason === 'price' ? '금액은 0원 이상 숫자로 입력해 주세요.'
      : reason === 'desc' ? '상품 설명은 80자 이내로 입력해 주세요.'
      : '입력값을 확인해 주세요.';
  }

  function couponErrorText(reason) {
    return reason === 'code' ? '쿠폰 코드를 입력해 주세요.'
      : reason === 'code-format' ? '쿠폰 코드는 영문·숫자·- _ 3~20자로 입력해 주세요.'
      : reason === 'dup' ? '같은 코드의 쿠폰이 이미 있습니다.'
      : reason === 'percent' ? '정률 할인은 1~100 사이로 입력해 주세요.'
      : reason === 'value' ? '할인 값을 숫자로 입력해 주세요.'
      : reason === 'desc' ? '설명은 80자 이내로 입력해 주세요.'
      : '입력값을 확인해 주세요.';
  }

  function wireView() {
    if (state.view === 'operation') {
      var couponForm = inView('couponAddForm');
      var cpType = inView('cpType');
      var cpValue = inView('cpValue');
      if (cpType && cpValue) {
        cpType.addEventListener('change', function () {
          if (cpType.value === 'trial') {
            cpValue.value = '100';
            cpValue.disabled = true;
          } else {
            cpValue.disabled = false;
            if (cpValue.value === '100') cpValue.value = cpType.value === 'percent' ? '50' : '3000';
          }
        });
      }
      if (couponForm) couponForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var err = inView('couponAddError');
        var res = PWStore.addCoupon({
          code: couponForm.elements.code.value,
          type: couponForm.elements.type.value,
          value: couponForm.elements.value.value,
          desc: couponForm.elements.desc.value
        });
        if (!res.ok) {
          var msg = couponErrorText(res.reason);
          if (err) { err.textContent = msg; err.classList.add('show'); }
          toast(msg);
          return;
        }
        render();
        toast('쿠폰 “' + res.coupon.code + '”' + PW.josa(res.coupon.code, '을', '를') + ' 추가했어요');
      });

      var planForm = inView('planAddForm');
      if (planForm) planForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var err = inView('planAddError');
        var res = PWStore.addPlan({
          label: planForm.elements.label.value,
          days: planForm.elements.days.value,
          price: planForm.elements.price.value,
          desc: planForm.elements.desc.value,
          recommended: inView('npReco') ? inView('npReco').checked : false
        });
        if (!res.ok) {
          if (err) { err.textContent = planErrorText(res.reason); err.classList.add('show'); }
          toast(planErrorText(res.reason));
          return;
        }
        render();
        toast('요금제 “' + res.plan.label + ' · ' + won(res.plan.price) + '”' + PW.josa(res.plan.label, '을', '를') + ' 추가했어요');
      });
      return;
    }

    if (state.view === 'categories') {
      var addForm = inView('catAddForm');
      if (addForm) addForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var res = PWStore.addCategory(addForm.name.value, addForm.icon.value);
        if (!res.ok) {
          toast(res.reason === 'dup' ? '같은 이름의 카테고리가 이미 있어요'
            : res.reason === 'long' ? '이름은 12자 이내로 적어 주세요'
            : '카테고리 이름을 입력해 주세요');
          return;
        }
        render();
        toast('카테고리 "' + res.category.name + '"을(를) 추가했어요');
      });

      /* 이모지 팔레트: 미리보기 버튼으로 열고 닫기 (한 번에 하나만) */
      viewEl.querySelectorAll('[data-emoji-pick]').forEach(function (btn) {
        btn.addEventListener('click', function () {
          var pid = btn.getAttribute('data-emoji-pick');
          var panel = viewEl.querySelector('[data-emoji-panel="' + pid + '"]');
          if (!panel) return;
          var willOpen = panel.hasAttribute('hidden');
          viewEl.querySelectorAll('[data-emoji-panel]').forEach(function (p) {
            if (p !== panel) p.setAttribute('hidden', '');
          });
          viewEl.querySelectorAll('[data-emoji-pick]').forEach(function (b) {
            if (b !== btn) b.setAttribute('aria-expanded', 'false');
          });
          if (willOpen) panel.removeAttribute('hidden');
          else panel.setAttribute('hidden', '');
          btn.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        });
      });

      /* 그리드에서 이모지 선택 → 미리보기·저장값에 바로 반영 */
      viewEl.querySelectorAll('[data-emoji-set]').forEach(function (opt) {
        opt.addEventListener('click', function () {
          applyCatEmoji(opt.getAttribute('data-target'), opt.getAttribute('data-value'));
        });
      });

      /* 직접 입력도 허용 */
      viewEl.querySelectorAll('[data-emoji-custom]').forEach(function (inp) {
        inp.addEventListener('input', function () {
          applyCatEmoji(inp.getAttribute('data-emoji-custom'), inp.value.slice(0, 8), true);
        });
        inp.addEventListener('blur', function () {
          if (!inp.value.trim()) applyCatEmoji(inp.getAttribute('data-emoji-custom'), '📁');
        });
      });
    }

    if (state.view === 'members') {
      var search = inView('memberSearch');
      if (search) search.addEventListener('input', function () {
        state.memberQuery = search.value;
        var wrap = inView('memberTableWrap');
        if (wrap) wrap.innerHTML = membersTableHtml();
      });
      var roleFilter = inView('memberRole');
      if (roleFilter) roleFilter.addEventListener('change', function () {
        state.memberRole = roleFilter.value;
        var wrap = inView('memberTableWrap');
        if (wrap) wrap.innerHTML = membersTableHtml();
      });
    }

    if (state.view === 'payments') {
      var payFilter = inView('payFilter');
      if (payFilter) payFilter.addEventListener('change', function () {
        state.payFilter = payFilter.value;
        var wrap = inView('payTableWrap');
        if (wrap) wrap.innerHTML = paymentsTableHtml();
      });
    }

    if (state.view === 'ads') {
      var form = inView('adsForm');
      var clientEl = inView('adsClient');

      /* 게시자 ID — 코드 전체를 붙여넣으면 실시간으로 ID를 뽑아 보여 줍니다. */
      if (clientEl) clientEl.addEventListener('input', function () {
        var status = inView('adsClientStatus');
        var txt = inView('adsTxtLine');
        var copyBtn = viewEl.querySelector('[data-copy-adstxt]');
        var raw = clientEl.value.trim();
        var id = PWStore.extractPublisherId(raw);
        var setTxt = function (cls, msg) {
          if (!status) return;
          status.className = 'ad-status-line' + (cls ? ' ' + cls : '');
          status.textContent = msg;
        };
        if (!raw) {
          setTxt('', '게시자 ID가 없으면 자동 광고 스크립트도, 슬롯 광고도 표시되지 않습니다.');
          if (txt) txt.textContent = '게시자 ID를 입력하면 자동으로 만들어집니다';
          if (copyBtn) copyBtn.disabled = true;
          return;
        }
        if (!id) {
          setTxt('is-error', 'ca-pub-로 시작하는 게시자 ID를 찾지 못했어요. 코드를 통째로 붙여넣거나 ca-pub-1234567890123456 형태로 넣어 주세요.');
          return;
        }
        setTxt('is-ok', raw === id
          ? '✓ ' + id + ' — 저장하면 실제 페이지 <head>에 애드센스 스크립트가 삽입됩니다'
          : '🔎 붙여넣은 코드에서 ' + id + ' 자동 추출 — 저장하면 실제 페이지에 삽입됩니다');
        var line = PWStore.adsTxtLine(id);
        if (txt) txt.textContent = line;
        if (copyBtn) copyBtn.disabled = !line;
      });

      /* 슬롯 코드 — <ins …> 전체를 붙여넣으면 data-ad-slot 숫자를 뽑아 보여 줍니다. */
      viewEl.querySelectorAll('[data-ad-slot-code]').forEach(function (el) {
        el.addEventListener('input', function () {
          var key = el.getAttribute('data-ad-slot-code');
          var chip = viewEl.querySelector('[data-ad-slot-chip="' + key + '"]');
          if (!chip) return;
          var raw = el.value.trim();
          var id = PWStore.extractSlotId(raw);
          chip.className = 'ad-extract' + (id ? ' is-saved' : (raw ? ' is-error' : ''));
          chip.textContent = !raw ? '코드를 붙여넣으면 슬롯 번호를 자동 추출'
            : id ? (raw === id ? '✓ 슬롯 ' + id : '🔎 코드에서 슬롯 ' + id + ' 자동 추출')
            : '슬롯 번호를 찾지 못했어요 — data-ad-slot="1234567890" 형태로 넣어 주세요';
        });
      });

      if (form) form.addEventListener('submit', function (e) {
        e.preventDefault();
        var rawClient = clientEl ? clientEl.value.trim() : '';
        var client = PWStore.extractPublisherId(rawClient);
        if (rawClient && !client) {
          if (clientEl) clientEl.focus();
          toast('게시자 ID를 찾지 못했어요 — 코드 전체나 ca-pub-… 를 붙여넣어 주세요');
          return;
        }
        var slots = {};
        var badLabel = '';
        PWStore.AD_PLACEMENTS.forEach(function (p) {
          var input = viewEl.querySelector('[data-ad-slot-code="' + p.key + '"]');
          var fmt = viewEl.querySelector('[data-ad-format="' + p.key + '"]');
          var raw = input ? input.value.trim() : '';
          var id = PWStore.extractSlotId(raw);
          if (raw && !id) badLabel = badLabel || p.label;
          slots[p.key] = {
            id: id || '',
            format: fmt ? fmt.value : p.format,
            layout: PWStore.extractLayoutKey(raw)
          };
        });
        if (badLabel) { toast(badLabel + ' 슬롯 코드에서 번호를 찾지 못했어요'); return; }
        PWStore.saveAdsense({ client: client, slots: slots });
        render();
        var sum = PWStore.adsenseSummary();
        toast('애드센스 설정을 저장했어요 — 실제 노출 ' + sum.live + '/' + sum.total + ' 위치');
      });
    }

    if (state.view === 'account') {
      wireAccountForm();
    }

    if (state.view === 'settings') {
      var noticeForm = inView('noticeForm');
      if (noticeForm) noticeForm.addEventListener('submit', function (e) {
        e.preventDefault();
        PWStore.saveNotice({ text: noticeForm.elements.text.value, tone: noticeForm.elements.tone.value });
        render();
        toast('공지 배너를 저장했어요');
      });

      var file = inView('backupFile');
      if (file) file.addEventListener('change', function () {
        var f = file.files && file.files[0];
        if (!f) return;
        var reader = new FileReader();
        reader.onload = function () {
          var res = PWStore.importAll(String(reader.result || ''));
          if (!res.ok) { toast('백업 파일을 읽지 못했어요'); return; }
          render();
          toast('설정을 복원했어요');
        };
        reader.readAsText(f);
      });
    }
  }

  /* ── 위임 이벤트 ── */
  document.addEventListener('click', function (e) {
    var nav = e.target.closest('[data-view]');
    if (nav && navEl.contains(nav)) { go(nav.getAttribute('data-view')); return; }

    var goto = e.target.closest('[data-goto]');
    if (goto) { go(goto.getAttribute('data-goto')); return; }

    var closeBtn = e.target.closest('[data-modal-close]');
    if (closeBtn) { closeModal(); return; }

    var actionEl = e.target.closest('[data-action]');
    if (!actionEl) return;
    var action = actionEl.getAttribute('data-action');
    var id = actionEl.getAttribute('data-id');

    if (action === 'cat-save') {
      var before = PWStore.categoryById(id);
      var oldName = before ? before.name : '';
      var nameInput = viewEl.querySelector('[data-cat-name="' + id + '"]');
      var iconInput = viewEl.querySelector('[data-cat-icon="' + id + '"]');
      var res = PWStore.updateCategory(id, { name: nameInput.value, icon: iconInput.value });
      if (!res.ok) {
        toast(res.reason === 'dup' ? '같은 이름의 카테고리가 이미 있어요'
          : res.reason === 'long' ? '이름은 12자 이내로 적어 주세요'
          : '카테고리 이름을 입력해 주세요');
        return;
      }
      if (oldName && oldName !== nameInput.value.trim()) PW.attachCategoryName(oldName, id);
      render();
      toast('카테고리를 저장했어요');
      return;
    }

    if (action === 'cat-del') {
      var cat = PWStore.categoryById(id);
      if (!cat) return;
      var count = PW.allApps().filter(function (a) { return a.categoryId === id; }).length;
      confirmAction({
        title: '카테고리를 삭제할까요?',
        body: '"' + esc(cat.name) + '" 카테고리' + (count ? '의 앱 <strong>' + count + '개</strong>는 첫 번째 카테고리로 옮겨집니다.' : '를 삭제합니다.'),
        confirmLabel: '삭제',
        danger: true,
        onConfirm: function () {
          var r = PWStore.removeCategory(id);
          if (!r.ok) { toast(r.reason === 'last' ? '카테고리는 최소 1개가 필요해요' : '삭제하지 못했어요'); return; }
          PW.reassignCategory(id, r.fallbackId);
          render();
          toast('카테고리를 삭제하고 앱을 "' + r.fallbackName + '"' + PW.josa(r.fallbackName, '으로', '로') + ' 옮겼어요');
        }
      });
      return;
    }

    if (action === 'member-add') { openMemberModal(); return; }

    if (action === 'member-status') {
      var m = PWStore.members().filter(function (x) { return x.id === id; })[0];
      if (!m) return;
      var next = m.status === '정지' ? '정상' : '정지';
      PWStore.updateMember(id, { status: next });
      render();
      toast(m.name + ' 회원을 ' + (next === '정지' ? '정지했어요' : '정지 해제했어요'));
      return;
    }

    if (action === 'member-del') {
      var mem = PWStore.members().filter(function (x) { return x.id === id; })[0];
      if (!mem) return;
      confirmAction({
        title: '회원을 삭제할까요?',
        body: '<strong>' + esc(mem.name) + '</strong>(' + esc(mem.loginId) + ') 회원을 목록에서 지웁니다.',
        confirmLabel: '삭제',
        danger: true,
        onConfirm: function () {
          PWStore.removeMember(id);
          render();
          toast('회원을 삭제했어요');
        }
      });
      return;
    }

    if (action === 'pay-add') { openPaymentModal(); return; }

    if (action === 'pay-del') {
      var pay = PWStore.payments().filter(function (p) { return p.id === id; })[0];
      if (!pay) return;
      confirmAction({
        title: '결제 내역을 삭제할까요?',
        body: '<strong>' + esc(appName(pay.appId)) + '</strong> · ' + esc(pay.product) + ' · ' + won(pay.amount) + ' 내역을 지웁니다.',
        confirmLabel: '삭제',
        danger: true,
        onConfirm: function () {
          PWStore.removePayment(id);
          render();
          toast('결제 내역을 삭제했어요');
        }
      });
      return;
    }

    if (action === 'plan-save') {
      function val(attr) {
        var el = viewEl.querySelector('[' + attr + '="' + id + '"]');
        return el ? el.value : undefined;
      }
      var planRes = PWStore.updatePlan(id, {
        label: val('data-plan-label'),
        days: val('data-plan-days'),
        price: val('data-plan-price'),
        desc: val('data-plan-desc')
      });
      if (!planRes.ok) { toast(planErrorText(planRes.reason)); return; }
      render();
      toast('요금제를 저장했어요 — 등록 화면에 바로 반영됩니다');
      return;
    }

    if (action === 'plan-del') {
      var plan = PWStore.planById(id);
      if (!plan) return;
      confirmAction({
        title: '요금제를 삭제할까요?',
        body: '<strong>' + esc(plan.label) + ' · ' + won(plan.price) + '</strong> 요금제를 목록에서 지웁니다. 이미 결제된 내역과 등록된 앱은 그대로 유지됩니다.',
        confirmLabel: '삭제',
        danger: true,
        onConfirm: function () {
          PWStore.removePlan(id);
          render();
          toast('요금제를 삭제했어요');
        }
      });
      return;
    }

    if (action === 'coupon-del') {
      var coupon = PWStore.couponByCode(id);
      if (!coupon) return;
      confirmAction({
        title: '쿠폰을 삭제할까요?',
        body: '<strong>' + esc(coupon.code) + '</strong> 쿠폰을 목록에서 지웁니다. 이미 적용된 결제 내역은 그대로 유지됩니다.',
        confirmLabel: '삭제',
        danger: true,
        onConfirm: function () {
          PWStore.removeCoupon(coupon.code);
          render();
          toast('쿠폰을 삭제했어요');
        }
      });
      return;
    }

    if (action === 'app-approve') {
      var approveTarget = PW.adminApps().filter(function (a) { return a.id === id; })[0];
      if (!approveTarget) return;
      PW.setAppStatus(id, 'published');
      render();
      toast(approveTarget.name + PW.josa(approveTarget.name, '을', '를') + ' 게시했어요 — 홈 화면에 바로 나타납니다');
      return;
    }

    if (action === 'app-reject') {
      var rejectTarget = PW.adminApps().filter(function (a) { return a.id === id; })[0];
      if (!rejectTarget) return;
      confirmAction({
        title: '등록을 반려할까요?',
        body: '<strong>' + esc(rejectTarget.name) + '</strong> 앱을 홈에 올리지 않고 반려(숨김) 상태로 둡니다. 나중에 다시 승인할 수 있습니다.',
        confirmLabel: '반려(숨김)',
        danger: true,
        onConfirm: function () {
          PW.setAppStatus(id, 'rejected');
          render();
          toast(rejectTarget.name + PW.josa(rejectTarget.name, '을', '를') + ' 반려했어요');
        }
      });
      return;
    }

    if (action === 'app-del') {
      var app = PW.adminApps().filter(function (a) { return a.id === id; })[0];
      if (!app) return;
      confirmAction({
        title: '앱을 삭제할까요?',
        body: '<strong>' + esc(app.name) + '</strong>을(를) 홈 목록에서 숨깁니다.' +
          (app.custom ? ' 내가 등록한 앱이라 데이터도 함께 지워집니다.' : ' 기본 앱은 나중에 복구할 수 있습니다.'),
        confirmLabel: '삭제',
        danger: true,
        onConfirm: function () {
          PW.deleteApp(id);
          render();
          toast('앱을 삭제했어요');
        }
      });
      return;
    }

    if (action === 'app-restore') {
      PW.restoreApp(id);
      render();
      toast('앱을 다시 노출했어요');
      return;
    }

    if (action === 'backup-export') {
      var data = PWStore.exportAll();
      var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'pwa-store-backup-' + PWStore.today().replace(/-/g, '') + '.json';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
      toast('설정 JSON을 내려받았어요');
      return;
    }

    if (action === 'reset-demo') {
      if (!isOwner) { toast('최고 관리자만 초기화할 수 있어요'); return; }
      confirmAction({
        title: '데모 데이터를 모두 초기화할까요?',
        body: '등록한 앱과 모든 관리 설정이 지워지고 처음 상태로 돌아갑니다. 이 작업은 되돌릴 수 없습니다.',
        confirmLabel: '초기화',
        danger: true,
        onConfirm: function () {
          PWStore.resetDemo();
          location.href = 'index.html';
        }
      });
      return;
    }
  });

  document.addEventListener('change', function (e) {
    var el = e.target;

    var roleSel = el.closest('[data-member-role]');
    if (roleSel) {
      var mid = roleSel.getAttribute('data-member-role');
      var member = PWStore.members().filter(function (x) { return x.id === mid; })[0];
      PWStore.updateMember(mid, { role: roleSel.value });
      render();
      toast((member ? member.name : '회원') + ' 권한을 "' + roleSel.value + '"(으)로 바꿨어요');
      return;
    }

    var paySel = el.closest('[data-pay-status]');
    if (paySel) {
      var pid = paySel.getAttribute('data-pay-status');
      PWStore.updatePayment(pid, { status: paySel.value });
      var sync = recommendationSync(pid);
      render();
      toast(sync
        ? appName(sync.appId) + PW.josa(appName(sync.appId), '을', '를') + ' 홈 추천 슬롯에 ' + (sync.on ? '올렸어요' : '내렸어요')
        : '결제 상태를 "' + paySel.value + '"(으)로 바꿨어요');
      return;
    }

    var appCat = el.closest('[data-app-cat]');
    if (appCat) {
      var aid = appCat.getAttribute('data-app-cat');
      PW.setCategory(aid, appCat.value);
      render();
      toast('앱 카테고리를 바꿨어요');
      return;
    }

    var fmtSel = el.closest('[data-ad-format]');
    if (fmtSel) {
      var fkey = fmtSel.getAttribute('data-ad-format');
      var fmtPatch = { slots: {} };
      fmtPatch.slots[fkey] = { format: fmtSel.value };
      PWStore.saveAdsense(fmtPatch);
      render();
      toast('광고 형식을 "' + (PWStore.AD_FORMATS[fmtSel.value] || {}).label + '"(으)로 바꿨어요');
      return;
    }
  });

  /* 스위치류는 click으로 처리 — 운영 모드·게시 승인·요금제 */
  document.addEventListener('click', function (e) {
    var opMode = e.target.closest('[data-op-mode]');
    if (opMode) {
      var mode = opMode.getAttribute('data-op-mode') === 'free' ? 'free' : 'paid';
      var curOp = PWStore.operation();
      if (curOp.mode === mode) return;
      PWStore.saveOperation({ mode: mode });
      render();
      toast(mode === 'free'
        ? '무료 운영으로 바꿨어요 — 등록 화면에서 요금제·결제 단계가 사라집니다'
        : '유료 운영으로 바꿨어요 — 기간별 요금제와 결제 단계가 나옵니다');
      return;
    }

    var opApproval = e.target.closest('[data-op-approval]');
    if (opApproval) {
      var beforeOp = PWStore.operation();
      PWStore.saveOperation({ approval: !beforeOp.approval });
      render();
      toast(!beforeOp.approval
        ? '게시 승인을 켰어요 — 새 앱은 관리자 승인 후 게시됩니다'
        : '게시 승인을 껐어요 — 등록 즉시 홈에 게시됩니다');
      return;
    }

    var planToggle = e.target.closest('[data-plan-toggle]');
    if (planToggle) {
      var pid = planToggle.getAttribute('data-plan-toggle');
      var beforePlan = PWStore.planById(pid);
      if (!beforePlan) return;
      PWStore.updatePlan(pid, { on: beforePlan.on === false });
      render();
      toast('"' + beforePlan.label + '" 요금제를 ' + (beforePlan.on === false ? '사용으로 켰어요' : '사용에서 껐어요'));
      return;
    }

    var planReco = e.target.closest('[data-plan-reco]');
    if (planReco) {
      var rid2 = planReco.getAttribute('data-plan-reco');
      var recoPlan = PWStore.planById(rid2);
      if (!recoPlan) return;
      PWStore.updatePlan(rid2, { recommended: !recoPlan.recommended });
      render();
      toast(!recoPlan.recommended
        ? '"' + recoPlan.label + '" 요금제를 추천으로 표시했어요'
        : '"' + recoPlan.label + '" 요금제 추천을 해제했어요');
      return;
    }

    var master = e.target.closest('[data-ad-master]');
    if (master) {
      var conf = PWStore.adsense();
      PWStore.saveAdsense({ enabled: !conf.enabled });
      render();
      toast(!conf.enabled ? '자동 광고를 켰어요' : '자동 광고를 껐어요 — 모든 광고가 즉시 사라집니다');
      return;
    }

    var slotToggle = e.target.closest('[data-ad-slot-toggle]');
    if (slotToggle) {
      var pos = slotToggle.getAttribute('data-ad-slot-toggle');
      var adsConf = PWStore.adsense();
      var slot = adsConf.slots[pos];
      if (!slot) return;
      var patch = { slots: {} };
      patch.slots[pos] = { on: !slot.on };
      PWStore.saveAdsense(patch);
      render();
      var place = PWStore.AD_PLACEMENTS.filter(function (p) { return p.key === pos; })[0];
      toast((place ? place.label : pos) + ' 광고를 ' + (!slot.on ? '켰어요' : '껐어요'));
      return;
    }

    var customToggle = e.target.closest('[data-custom-ad-toggle]');
    if (customToggle) {
      var cuid = customToggle.getAttribute('data-custom-ad-toggle');
      var list = PWStore.adsense().custom.map(function (c) {
        if (c.uid === cuid) c.on = c.on === false;
        return c;
      });
      var target = list.filter(function (c) { return c.uid === cuid; })[0];
      PWStore.saveAdsense({ custom: list });
      render();
      toast((target ? target.name : '커스텀 슬롯') + ' 광고를 ' + (target && target.on ? '켰어요' : '껐어요'));
      return;
    }

    var customAdd = e.target.closest('[data-custom-ad-add]');
    if (customAdd) {
      customAdModal(null);
      return;
    }

    var customEdit = e.target.closest('[data-custom-ad-edit]');
    if (customEdit) {
      var euid = customEdit.getAttribute('data-custom-ad-edit');
      var found = PWStore.adsense().custom.filter(function (c) { return c.uid === euid; })[0];
      if (found) customAdModal(found);
      return;
    }

    var customDel = e.target.closest('[data-custom-ad-del]');
    if (customDel) {
      var duid = customDel.getAttribute('data-custom-ad-del');
      var delTarget = PWStore.adsense().custom.filter(function (c) { return c.uid === duid; })[0];
      confirmAction({
        title: '커스텀 슬롯 삭제',
        body: (delTarget ? '<strong>' + esc(delTarget.name) + '</strong> 슬롯을 삭제할까요?<br>이 위치의 다른 광고에는 영향이 없습니다.' : '이 커스텀 슬롯을 삭제할까요?'),
        confirmLabel: '삭제',
        danger: true,
        onConfirm: function () {
          PWStore.removeCustomSlot(duid);
          render();
          toast('커스텀 슬롯을 삭제했어요');
        }
      });
      return;
    }

    var copyAdsTxt = e.target.closest('[data-copy-adstxt]');
    if (copyAdsTxt) {
      var line = PWStore.adsTxtLine();
      if (!line) { toast('게시자 ID를 먼저 입력해 주세요'); return; }
      copyToClipboard(line).then(function () { toast('ads.txt 한 줄을 복사했어요'); });
      return;
    }

    var reco = e.target.closest('[data-app-reco]');
    if (reco) {
      var rid = reco.getAttribute('data-app-reco');
      var app = PW.adminApps().filter(function (a) { return a.id === rid; })[0];
      var next = !(app && app.recommended);
      PW.setRecommended(rid, next);
      render();
      toast(app ? app.name + PW.josa(app.name, '을', '를') + ' 추천 슬롯에 ' + (next ? '올렸어요' : '내렸어요') : '추천 상태를 바꿨어요');
      return;
    }

    var couponToggle = e.target.closest('[data-coupon-toggle]');
    if (couponToggle) {
      var ccode = couponToggle.getAttribute('data-coupon-toggle');
      var cBefore = PWStore.couponByCode(ccode);
      if (!cBefore) return;
      PWStore.updateCoupon(ccode, { on: cBefore.on === false });
      render();
      toast('쿠폰 "' + cBefore.code + '"' + PW.josa(cBefore.code, '을', '를') + ' ' + (cBefore.on === false ? '사용으로 켰어요' : '사용에서 껐어요'));
      return;
    }

    var noticeToggle = e.target.closest('[data-notice-toggle]');
    if (noticeToggle) {
      var n = PWStore.notice();
      PWStore.saveNotice({ enabled: !n.enabled });
      render();
      toast(!n.enabled ? '공지 배너를 켰어요' : '공지 배너를 껐어요');
      return;
    }
  });

  /* ── 로그인 정보/로그아웃 ── */
  document.getElementById('adminUserName').textContent = session.name || session.loginId;
  document.getElementById('adminUserRole').textContent = sessionLabel();
  document.getElementById('adminUserAvatar').textContent = (session.name || session.loginId || '관').slice(0, 1);

  document.getElementById('adminLogout').addEventListener('click', function () {
    PWStore.logout();
    location.href = 'index.html';
  });

  /* ── 해시로 메뉴 열기 ── */
  function boot() {
    var hash = (location.hash || '').replace('#', '');
    state.view = VIEW_META[hash] ? hash : 'dashboard';
    render();
    if (new URLSearchParams(location.search).get('login') === '1') {
      toast('관리자로 로그인했어요');
    }
  }
  boot();

  window.addEventListener('pwstore:change', function (e) {
    if (e.detail && e.detail.reason === 'login') return;
    /* 다른 탭에서 바뀐 값 반영 (입력 중인 폼은 건드리지 않도록 현재 화면만 다시 그림) */
    if (document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
    render();
  });
})();
