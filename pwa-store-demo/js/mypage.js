/* 사장님 마이페이지 — 내 앱 상태·통계·기간 연장·상단 추천·홍보 포스터 */
(function () {
  'use strict';

  var session = PWStore.session();
  if (!session) {
    location.replace('index.html?login=1&next=mypage.html');
    return;
  }

  var appsEl = document.getElementById('mpApps');
  var summaryEl = document.getElementById('mpSummary');
  var heroStatsEl = document.getElementById('mpHeroStats');
  var paymentsEl = document.getElementById('mpPayments');
  var posterRowEl = document.getElementById('mpPosterRow');
  var posterSection = document.getElementById('mpPosterSection');
  var modalRoot = document.getElementById('mpModalRoot');

  var RENEW_PRODUCT_PRICE = 9900; /* 상단 추천(★) 업그레이드 상품 가격 */

  /* ── 날짜 도우미 ── */
  function pad2(n) { return String(n).padStart(2, '0'); }
  function startOfToday() {
    var d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }
  function parseDate(text) {
    if (!text) return null;
    var m = String(text).match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (!m) return null;
    return new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
  }
  function dateText(d) {
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function addDays(d, n) {
    var next = new Date(d.getTime());
    next.setDate(next.getDate() + n);
    return next;
  }
  function daysLeft(expiresAt) {
    var d = parseDate(expiresAt);
    if (!d) return null;
    return Math.round((d.getTime() - startOfToday().getTime()) / 86400000);
  }
  function won(n) {
    return (parseInt(n, 10) || 0).toLocaleString('ko-KR') + '원';
  }
  function ddayText(d) {
    if (d == null) return '';
    if (d === 0) return 'D-Day';
    if (d > 0) return 'D-' + d;
    return 'D+' + Math.abs(d);
  }
  function esc(v) { return PW.esc(v); }

  /* ── 내 앱 ── */
  function ownedApps() {
    return PW.adminApps().filter(function (a) {
      if (!a.custom || a.deleted) return false;
      if (session.kind === 'admin') return false;
      return a.ownerLoginId === session.loginId;
    }).sort(function (a, b) {
      return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
    });
  }

  function appStatus(app) {
    if (app.status === 'pending') return { key: 'pending', label: '승인 대기', cls: 'wait', d: daysLeft(app.expiresAt) };
    if (app.status === 'rejected') return { key: 'rejected', label: '반려', cls: 'bad', d: daysLeft(app.expiresAt) };
    var d = daysLeft(app.expiresAt);
    if (d != null && d < 0) return { key: 'expired', label: '만료됨', cls: 'bad', d: d };
    if (d != null && d <= 7) return { key: 'soon', label: '만료 임박', cls: 'soon', d: d };
    return { key: 'published', label: '게시 중', cls: 'ok', d: d };
  }

  function statFor(app) {
    var real = PWStore.statsOf(app.id);
    var demo = app.demoStats || { views: 0, installs: 0, qrScans: 0 };
    return {
      views: (parseInt(demo.views, 10) || 0) + real.views,
      installs: (parseInt(demo.installs, 10) || 0) + real.installs,
      qr: (parseInt(demo.qrScans, 10) || 0) + real.qrScans,
      poster: real.posterSaves
    };
  }

  function planText(app) {
    if (app.planLabel) return app.planLabel + ' 이용권';
    return PWStore.isFreeMode() ? '무료 운영 중' : '요금제 없음';
  }

  function renewalBase(app) {
    var today = startOfToday();
    var current = parseDate(app.expiresAt);
    if (!current || current < today) return { start: today, expired: true };
    return { start: current, expired: false };
  }

  function nextExpiry(app, days) {
    var base = renewalBase(app);
    var next = base.expired ? addDays(base.start, Math.max(1, days) - 1) : addDays(base.start, Math.max(1, days));
    return dateText(next);
  }

  function progressPct(app) {
    var d = daysLeft(app.expiresAt);
    if (d == null) return 100;
    if (d < 0) return 0;
    var planDays = parseInt(app.planDays, 10) || 30;
    return Math.max(6, Math.min(100, Math.round((d / planDays) * 100)));
  }

  function expiryBlock(app) {
    var st = appStatus(app);
    if (!app.expiresAt) {
      return '<div class="mp-exp"><span class="mp-exp-label">이용 기간</span>' +
        '<strong class="mp-exp-none">기간 제한 없음</strong>' +
        '<span class="mp-exp-sub">무료 운영 모드</span></div>';
    }
    var pct = progressPct(app);
    var barCls = st.key === 'soon' ? ' is-soon' : (st.key === 'expired' ? ' is-bad' : '');
    return '<div class="mp-exp">' +
      '<span class="mp-exp-label">만료일</span>' +
      '<strong class="mp-exp-date">' + esc(app.expiresAt) + '</strong>' +
      '<span class="mp-exp-dday ' + (st.key === 'soon' ? 'is-soon' : (st.key === 'expired' ? 'is-bad' : '')) + '">' + ddayText(st.d) + '</span>' +
      '<span class="mp-bar' + barCls + '"><i style="width:' + pct + '%"></i></span>' +
      '<span class="mp-exp-sub">' + esc(planText(app)) + '</span>' +
    '</div>';
  }

  function appCardHtml(app) {
    var st = appStatus(app);
    var stats = statFor(app);
    var chips = '<span class="chip">' + esc(app.category) + '</span>' +
      (app.planLabel ? '<span class="chip brand">' + esc(planText(app)) + '</span>' : '') +
      (PW.isPwa(app) ? '<span class="chip pwa">기존 PWA</span>' : '');
    var upgradeLabel = app.recommended ? '★ 상단 추천 중' : '★ 상단 추천 신청';
    return '' +
      '<article class="mp-app" data-app="' + esc(app.id) + '">' +
        '<div class="mp-app-head">' +
          PW.iconHtml(app) +
          '<div class="mp-app-title">' +
            '<h3>' + esc(app.name) + '<span class="mp-badge is-' + st.cls + '">' + esc(st.label) + '</span></h3>' +
            '<p>' + esc(app.tagline) + '</p>' +
            '<div class="mp-app-chips">' + chips + '</div>' +
          '</div>' +
          expiryBlock(app) +
        '</div>' +
        '<div class="mp-stats">' +
          '<div class="mp-stat"><span>누적 조회</span><strong>' + stats.views.toLocaleString('ko-KR') + '</strong><em>설치 페이지 방문</em></div>' +
          '<div class="mp-stat"><span>설치 클릭</span><strong>' + stats.installs.toLocaleString('ko-KR') + '</strong><em>홈 화면 추가 시도</em></div>' +
          '<div class="mp-stat"><span>QR 유입</span><strong>' + stats.qr.toLocaleString('ko-KR') + '</strong><em>포스터 스캔·QR 저장</em></div>' +
          '<div class="mp-stat"><span>포스터 저장</span><strong>' + stats.poster.toLocaleString('ko-KR') + '</strong><em>직접 만든 이미지</em></div>' +
        '</div>' +
        '<div class="mp-app-actions">' +
          '<button class="btn btn-primary btn-sm" type="button" data-mp-action="renew">기간 연장하기</button>' +
          '<button class="btn btn-gold btn-sm" type="button" data-mp-action="upgrade"' + (app.recommended ? ' disabled' : '') + '>' + upgradeLabel + '</button>' +
          '<button class="btn btn-soft btn-sm" type="button" data-mp-action="poster">🖼️ 포스터·스티커</button>' +
          '<a class="btn btn-ghost btn-sm" href="' + esc(PW.installUrl(app)) + '">설치 페이지</a>' +
        '</div>' +
      '</article>';
  }

  function emptyHtml() {
    return '' +
      '<div class="mp-empty">' +
        '<div class="mp-empty-ico">🗂️</div>' +
        '<h3>아직 이 계정에 연결된 앱이 없어요</h3>' +
        '<p>로그인한 상태에서 <strong>내 홈페이지 등록</strong>을 하면 이 마이페이지에 자동으로 연결됩니다.<br>' +
        '이미 등록한 앱이 보이지 않는다면, 등록할 때 로그인하지 않았을 수 있어요.</p>' +
        '<div class="mp-empty-actions">' +
          '<a class="btn btn-primary" href="register.html">＋ 내 홈페이지 등록하기</a>' +
          '<a class="btn btn-ghost" href="index.html">스토어 홈</a>' +
        '</div>' +
      '</div>';
  }

  /* ── 요약 ── */
  function renderSummary(apps) {
    var published = apps.filter(function (a) { return appStatus(a).key === 'published'; }).length;
    var pending = apps.filter(function (a) { return a.status === 'pending'; }).length;
    var soon = apps.filter(function (a) { return appStatus(a).key === 'soon' || appStatus(a).key === 'expired'; }).length;
    var ids = apps.map(function (a) { return a.id; });
    var pays = PWStore.payments().filter(function (p) { return ids.indexOf(p.appId) >= 0 && p.status === '결제 완료'; });
    var month = PWStore.today().slice(0, 7);
    var monthSum = pays.filter(function (p) { return String(p.date).slice(0, 7) === month; })
      .reduce(function (n, p) { return n + (parseInt(p.amount, 10) || 0); }, 0);
    var totalViews = apps.reduce(function (n, a) { return n + statFor(a).views; }, 0);
    var totalInstalls = apps.reduce(function (n, a) { return n + statFor(a).installs; }, 0);

    var nextApp = apps.slice().filter(function (a) { return a.expiresAt; }).sort(function (a, b) {
      return String(a.expiresAt).localeCompare(String(b.expiresAt));
    })[0];
    var nextD = nextApp ? daysLeft(nextApp.expiresAt) : null;

    if (summaryEl) {
      summaryEl.innerHTML = '' +
        '<div class="mp-sum-card"><span>내 앱</span><strong>' + apps.length + '개</strong><em>게시 중 ' + published + ' · 승인 대기 ' + pending + '</em></div>' +
        '<div class="mp-sum-card"><span>누적 조회</span><strong>' + totalViews.toLocaleString('ko-KR') + '</strong><em>설치 클릭 ' + totalInstalls.toLocaleString('ko-KR') + '회</em></div>' +
        '<div class="mp-sum-card' + (soon ? ' is-warn' : '') + '"><span>만료 임박·만료</span><strong>' + soon + '개</strong><em>' + (nextApp ? '다음 만료 ' + esc(nextApp.expiresAt) + ' (' + ddayText(nextD) + ')' : '기간 제한 없음') + '</em></div>' +
        '<div class="mp-sum-card"><span>이번 달 결제</span><strong>' + won(monthSum) + '</strong><em>결제 완료 ' + pays.length + '건 누적</em></div>';
    }

    if (heroStatsEl) {
      heroStatsEl.innerHTML = '' +
        '<span class="mp-hero-stat"><b>' + apps.length + '</b> 내 앱</span>' +
        '<span class="mp-hero-stat"><b>' + published + '</b> 게시 중</span>' +
        '<span class="mp-hero-stat"><b>' + pending + '</b> 승인 대기</span>' +
        (nextApp ? '<span class="mp-hero-stat"><b>' + ddayText(nextD) + '</b> 다음 만료</span>' : '<span class="mp-hero-stat"><b>∞</b> 기간 제한 없음</span>');
    }
  }

  /* ── 결제 내역 ── */
  function renderPayments(apps) {
    if (!paymentsEl) return;
    var ids = apps.map(function (a) { return a.id; });
    var byId = {};
    apps.forEach(function (a) { byId[a.id] = a; });
    var pays = PWStore.payments().filter(function (p) { return ids.indexOf(p.appId) >= 0; });
    if (!pays.length) {
      paymentsEl.innerHTML = '<div class="mp-empty is-mini"><p>아직 결제 내역이 없습니다. 기간 연장이나 상단 추천을 신청하면 여기에 기록됩니다.</p></div>';
      return;
    }
    var rows = pays.map(function (p) {
      var app = byId[p.appId];
      var stCls = p.status === '결제 완료' ? 'ok' : (p.status === '환불/취소' ? 'bad' : 'wait');
      return '<tr>' +
        '<td data-label="앱"><strong>' + esc(app ? app.name : p.appId) + '</strong></td>' +
        '<td data-label="상품">' + esc(p.product) + '</td>' +
        '<td data-label="금액" class="num">' + won(p.amount) + '</td>' +
        '<td data-label="상태"><span class="mp-badge is-' + stCls + '">' + esc(p.status) + '</span></td>' +
        '<td data-label="결제일">' + esc(p.date) + '</td>' +
        '<td data-label="비고" class="mp-memo">' + esc(p.memo || '—') + '</td>' +
      '</tr>';
    }).join('');
    paymentsEl.innerHTML = '<div class="mp-table-wrap"><table class="mp-table">' +
      '<thead><tr><th>앱</th><th>상품</th><th class="num">금액</th><th>상태</th><th>결제일</th><th>비고</th></tr></thead>' +
      '<tbody>' + rows + '</tbody></table></div>';
  }

  /* ── 포스터 섹션 ── */
  function renderPosterRow(apps) {
    if (!posterRowEl || !posterSection) return;
    if (!apps.length) { posterSection.hidden = true; return; }
    posterSection.hidden = false;
    posterRowEl.innerHTML = apps.map(function (app) {
      return '<button class="mp-poster-chip" type="button" data-mp-action="poster" data-app="' + esc(app.id) + '">' +
        PW.iconHtml(app, 'sm') +
        '<span><strong>' + esc(app.name) + '</strong><em>' + esc(PW.phraseLabel(app)) + ' 문구</em></span>' +
        '<span class="mp-poster-go">만들기 →</span>' +
      '</button>';
    }).join('');
  }

  /* ── 모달 ── */
  function closeModal() {
    modalRoot.innerHTML = '';
    document.body.style.overflow = '';
  }

  function openRenew(app) {
    if (!PWStore.isFreeMode()) {
      /* 아래에서 요금제를 고릅니다. */
    }
    var plans = PWStore.activePlans();
    if (!plans.length) {
      PW.toast('지금은 이용할 수 있는 요금제가 없습니다. 관리자에게 문의해 주세요');
      return;
    }
    var chosen = plans.filter(function (p) { return p.recommended; })[0] || plans[0];
    modalRoot.innerHTML = '' +
      '<div class="modal-backdrop open" id="renewModal">' +
        '<div class="modal mp-modal" role="dialog" aria-modal="true" aria-label="기간 연장">' +
          '<button class="modal-close" type="button" data-modal-close aria-label="닫기">✕</button>' +
          '<div class="mp-modal-inner">' +
            '<p class="eyebrow">Renew · 기간 연장</p>' +
            '<h2 class="mp-modal-title">' + esc(app.name) + ' 기간 연장</h2>' +
            '<p class="mp-modal-sub">이용 기간을 더 늘리면 만료일이 그만큼 뒤로 밀립니다. (데모 결제)</p>' +
            '<div class="plan-grid" id="renewPlans" role="radiogroup" aria-label="연장 요금제">' +
              plans.map(function (p) {
                return '<label class="plan-card' + (p.id === chosen.id ? ' is-active' : '') + '" data-renew-plan="' + esc(p.id) + '">' +
                  '<input type="radio" name="renewPlan" value="' + esc(p.id) + '"' + (p.id === chosen.id ? ' checked' : '') + '>' +
                  '<span class="plan-top"><span class="plan-name">' + esc(p.label) + '</span>' +
                    (p.recommended ? '<span class="plan-reco">추천</span>' : '') + '</span>' +
                  '<span class="plan-price">' + won(p.price) + '</span>' +
                  '<span class="plan-unit">' + p.days + '일 연장</span>' +
                  '<span class="type-tick">✓</span>' +
                '</label>';
              }).join('') +
            '</div>' +
            '<dl class="pay-rows" id="renewRows"></dl>' +
            '<div class="mp-modal-note">결제 내역은 관리자 <strong>결제 관리</strong>와 마이페이지 <strong>결제 내역</strong>에 함께 기록됩니다.</div>' +
            '<div class="form-actions">' +
              '<button class="btn btn-ghost" type="button" data-modal-close>취소</button>' +
              '<button class="btn btn-primary" type="button" id="renewConfirm">결제 완료하기 (데모)</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    var modal = document.getElementById('renewModal');
    modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });

    function refresh(plan) {
      var free = PWStore.isFreeMode();
      document.getElementById('renewRows').innerHTML = '' +
        '<div><dt>현재 만료일</dt><dd>' + (app.expiresAt ? esc(app.expiresAt) : '기간 제한 없음') + '</dd></div>' +
        '<div><dt>연장 후 만료일</dt><dd><strong>' + esc(nextExpiry(app, plan.days)) + '</strong> (' + plan.days + '일 연장)</dd></div>' +
        '<div><dt>연장 요금제</dt><dd>' + esc(plan.label) + ' 이용권</dd></div>' +
        '<div class="pay-total-row"><dt>결제 금액</dt><dd><strong>' + won(free ? 0 : plan.price) + '</strong> ' + (free ? '(무료 운영)' : '(데모)') + '</dd></div>';
    }
    refresh(chosen);

    document.getElementById('renewPlans').addEventListener('change', function (e) {
      var radio = e.target.closest('input[name="renewPlan"]');
      if (!radio) return;
      chosen = PWStore.planById(radio.value) || chosen;
      document.querySelectorAll('[data-renew-plan]').forEach(function (card) {
        card.classList.toggle('is-active', card.getAttribute('data-renew-plan') === chosen.id);
      });
      refresh(chosen);
    });

    document.getElementById('renewConfirm').addEventListener('click', function () {
      extendApp(app, chosen);
      closeModal();
    });
  }

  function extendApp(app, plan) {
    var newExpiry = nextExpiry(app, plan.days);
    var free = PWStore.isFreeMode();
    var amount = free ? 0 : plan.price;
    var list = PW.readCustom();
    var updated = false;
    list.forEach(function (a) {
      if (a.id !== app.id) return;
      a.planId = plan.id;
      a.planLabel = plan.label;
      a.planDays = plan.days;
      a.planPrice = amount;
      a.expiresAt = newExpiry;
      a.renewedAt = new Date().toISOString();
      a.planListPrice = free ? 0 : plan.price;
      a.planDiscount = 0;
      a.coupon = null;
      updated = true;
    });
    if (!updated) { PW.toast('앱 정보를 찾지 못했어요'); return; }
    if (!PW.writeCustom(list)) { PW.toast('저장 공간이 부족해 연장하지 못했어요'); return; }
    PWStore.addPayment({
      appId: app.id,
      product: plan.label + ' 이용권 연장' + (free ? ' (무료 운영)' : ''),
      amount: amount,
      status: '결제 완료',
      method: free ? '무료 운영' : '카드',
      buyer: session.name || session.loginId,
      date: PWStore.today(),
      memo: '마이페이지 기간 연장 · ' + plan.label + ' · 만료일 ' + newExpiry + (free ? ' · 무료 운영' : '')
    });
    render();
    PW.toast(plan.label + ' 연장 완료 — 만료일 ' + newExpiry);
  }

  function openUpgrade(app) {
    if (app.recommended) { PW.toast('이미 상단 추천 중이에요'); return; }
    modalRoot.innerHTML = '' +
      '<div class="modal-backdrop open" id="upgradeModal">' +
        '<div class="modal mp-modal" role="dialog" aria-modal="true" aria-label="상단 추천 신청">' +
          '<button class="modal-close" type="button" data-modal-close aria-label="닫기">✕</button>' +
          '<div class="mp-modal-inner">' +
            '<p class="eyebrow">Upgrade · 상단 추천</p>' +
            '<h2 class="mp-modal-title">' + esc(app.name) + ' <span class="mp-star">★</span> 상단 추천</h2>' +
            '<p class="mp-modal-sub">홈 맨 위 추천 슬롯에 <strong>추천 배지와 강조 테두리</strong>로 30일 동안 고정 노출됩니다.</p>' +
            '<dl class="pay-rows">' +
              '<div><dt>상품</dt><dd>상단 노출 (30일)</dd></div>' +
              '<div><dt>노출 위치</dt><dd>스토어 홈 · 이번 주 추천 앱</dd></div>' +
              '<div class="pay-total-row"><dt>결제 금액</dt><dd><strong>' + won(RENEW_PRODUCT_PRICE) + '</strong> (데모)</dd></div>' +
            '</dl>' +
            '<div class="mp-modal-note">결제가 완료되면 홈 추천 슬롯과 관리자 <strong>결제 관리</strong>에 바로 반영됩니다.</div>' +
            '<div class="form-actions">' +
              '<button class="btn btn-ghost" type="button" data-modal-close>취소</button>' +
              '<button class="btn btn-gold" type="button" id="upgradeConfirm">결제하고 신청하기</button>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';
    var modal = document.getElementById('upgradeModal');
    modal.addEventListener('click', function (e) { if (e.target === modal) closeModal(); });
    document.getElementById('upgradeConfirm').addEventListener('click', function () {
      var list = PW.readCustom();
      list.forEach(function (a) { if (a.id === app.id) a.recommended = true; });
      PW.writeCustom(list);
      PW.setRecommended(app.id, true);
      PWStore.addPayment({
        appId: app.id,
        product: '상단 노출 (30일)',
        amount: RENEW_PRODUCT_PRICE,
        status: '결제 완료',
        method: '카드',
        buyer: session.name || session.loginId,
        date: PWStore.today(),
        memo: '마이페이지 상단 추천 업그레이드 · 30일'
      });
      closeModal();
      render();
      PW.toast('상단 추천 신청 완료 — 홈 맨 위에 노출됩니다');
    });
  }

  function openPoster(app) {
    if (!window.PWPoster) { PW.toast('포스터 생성기를 불러오지 못했어요'); return; }
    PWPoster.open(app);
  }

  /* ── 렌더 ── */
  function render() {
    var apps = ownedApps();
    document.getElementById('accName').textContent = session.name || session.loginId;
    document.getElementById('accRole').textContent = session.role || '일반 회원';
    document.getElementById('accAvatar').textContent = (session.name || session.loginId || '나').slice(0, 1);
    document.getElementById('mpGreeting').textContent = (session.name || session.loginId) + '님, 내 앱 관리';

    var adminShortcut = document.getElementById('adminShortcut');
    if (adminShortcut) adminShortcut.hidden = !PWStore.isAdminSession(session);

    if (session.kind === 'admin') {
      if (appsEl) {
        appsEl.innerHTML = '<div class="mp-empty"><div class="mp-empty-ico">🔑</div>' +
          '<h3>관리자 계정으로 로그인되어 있어요</h3>' +
          '<p>마이페이지는 일반 회원(사장님) 계정의 앱 관리 화면입니다. 일반 회원으로 로그인하면 등록한 앱과 통계를 볼 수 있습니다.</p>' +
          '<div class="mp-empty-actions"><a class="btn btn-primary" href="admin.html">관리자 페이지로</a>' +
          '<a class="btn btn-ghost" href="index.html">스토어 홈</a></div></div>';
      }
      if (summaryEl) summaryEl.innerHTML = '';
      if (heroStatsEl) heroStatsEl.innerHTML = '';
      if (posterSection) posterSection.hidden = true;
      if (paymentsEl) paymentsEl.innerHTML = '';
      return;
    }

    renderSummary(apps);
    if (appsEl) appsEl.innerHTML = apps.length ? apps.map(appCardHtml).join('') : emptyHtml();
    renderPayments(apps);
    renderPosterRow(apps);

    var heroSub = document.getElementById('mpHeroSub');
    if (heroSub) {
      heroSub.textContent = apps.length
        ? '등록한 앱 ' + apps.length + '개 · 게시 중 ' + apps.filter(function (a) { return appStatus(a).key === 'published'; }).length + '개. 만료가 가까우면 여기서 바로 연장하세요.'
        : '로그인한 상태에서 등록한 앱이 이 계정에 자동으로 연결됩니다.';
    }
  }

  /* ── 이벤트 ── */
  document.addEventListener('click', function (e) {
    var closeBtn = e.target.closest('[data-modal-close]');
    if (closeBtn) { closeModal(); return; }

    var actionEl = e.target.closest('[data-mp-action]');
    if (!actionEl) return;
    var action = actionEl.getAttribute('data-mp-action');
    var card = actionEl.closest('[data-app]');
    var appId = actionEl.getAttribute('data-app') || (card ? card.getAttribute('data-app') : '');
    var app = PW.adminApps().filter(function (a) { return a.id === appId; })[0];
    if (!app) { PW.toast('앱 정보를 찾지 못했어요'); return; }
    if (action === 'renew') openRenew(app);
    else if (action === 'upgrade') openUpgrade(app);
    else if (action === 'poster') openPoster(app);
  });

  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') closeModal();
  });

  document.getElementById('logoutBtn').addEventListener('click', function () {
    PWStore.logout();
    location.href = 'index.html';
  });

  /* 관리자 페이지에서 앱 승인/설정을 바꾸면 바로 반영 */
  window.addEventListener('pwstore:change', function (e) {
    if (e.detail && e.detail.reason === 'login') return;
    render();
  });

  render();
})();
