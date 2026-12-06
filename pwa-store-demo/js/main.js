/* 메인 스토어 화면 */
(function () {
  'use strict';

  var state = { q: '', category: '전체' };

  var tabsEl = document.getElementById('tabs');
  var gridEl = document.getElementById('appGrid');
  var slotSection = document.getElementById('recommendSection');
  var slotGrid = document.getElementById('slotGrid');
  var countEl = document.getElementById('resultCount');
  var modal = document.getElementById('detailModal');
  var detailInner = document.getElementById('detailInner');
  var docModal = document.getElementById('docModal');
  var docInner = document.getElementById('docInner');
  var loginModal = document.getElementById('loginModal');
  var loginForm = document.getElementById('loginForm');
  var loginIdEl = document.getElementById('loginId');
  var loginPwEl = document.getElementById('loginPw');
  var loginError = document.getElementById('loginError');
  var signupForm = document.getElementById('signupForm');
  var signupIdEl = document.getElementById('signupId');
  var signupNameEl = document.getElementById('signupName');
  var signupEmailEl = document.getElementById('signupEmail');
  var signupPwEl = document.getElementById('signupPw');
  var signupPw2El = document.getElementById('signupPw2');
  var signupError = document.getElementById('signupError');
  var signupIdHint = document.getElementById('signupIdHint');
  var findForm = document.getElementById('findForm');
  var findIdEl = document.getElementById('findId');
  var findMatchEl = document.getElementById('findMatch');
  var findPwEl = document.getElementById('findPw');
  var findPw2El = document.getElementById('findPw2');
  var findError = document.getElementById('findError');
  var loginBtn = document.getElementById('loginBtn');
  var accountBox = document.getElementById('accountBox');
  var accAvatar = document.getElementById('accAvatar');
  var accName = document.getElementById('accName');
  var accRole = document.getElementById('accRole');
  var adminShortcut = document.getElementById('adminShortcut');
  var mypageShortcut = document.getElementById('mypageShortcut');
  var logoutBtn = document.getElementById('logoutBtn');
  var noticeBar = document.getElementById('noticeBar');
  var noticeText = document.getElementById('noticeText');

  /* ── 카테고리 탭 ── */
  function renderTabs() {
    var counts = PW.categoryCounts();
    var total = PW.allApps().length;
    var cats = PW.categories();
    var names = cats.map(function (c) { return c.name; });
    if (state.category !== '전체' && names.indexOf(state.category) < 0) state.category = '전체';

    var html = tabHtml('전체', '▦', total);
    cats.forEach(function (cat) { html += tabHtml(cat.name, cat.icon, counts[cat.name] || 0); });
    tabsEl.innerHTML = html;
  }

  function tabHtml(name, icon, count) {
    var sel = state.category === name;
    return '<button class="tab" role="tab" aria-selected="' + (sel ? 'true' : 'false') +
      '" data-cat="' + PW.esc(name) + '">' +
      (icon ? '<span class="tab-ico" aria-hidden="true">' + PW.esc(icon) + '</span>' : '') +
      PW.esc(name) +
      ' <span style="opacity:.55;font-weight:600">' + count + '</span></button>';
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

  /* 상단·하단 광고는 js/ads.js가 [data-ad-key] 자리를 채웁니다. */
  /* ── 렌더 ── */
  function render() {
    var apps = PW.allApps();
    var visible = apps.filter(matches);

    countEl.textContent = visible.length + '개';

    var recommended = visible.filter(function (a) { return a.recommended; }).sort(function (a, b) {
      return (b.recoRank || 0) - (a.recoRank || 0);
    });
    if (!state.q && recommended.length) {
      slotSection.style.display = '';
      slotGrid.innerHTML = recommended.slice(0, 4).map(slotCardHtml).join('');
    } else {
      slotSection.style.display = 'none';
    }

    /* 상단·하단 광고(home_top / home_bottom)는 js/ads.js가 담당합니다. */

    if (!visible.length) {
      gridEl.innerHTML = '' +
        '<div class="empty">' +
          '<div class="emoji">🔍</div>' +
          '<h3>조건에 맞는 앱이 없어요</h3>' +
          '<p>다른 검색어로 찾아보거나, 내 홈페이지를 직접 등록해 보세요.</p>' +
          '<a class="btn btn-primary" href="register.html">내 홈페이지 등록하기</a>' +
        '</div>';
      return;
    }

    var html = '';
    var feedAdDone = false;
    visible.forEach(function (app, i) {
      /* 목록 중간 인피드 광고 — 카드 6장 뒤(목록이 짧으면 3장 뒤)에 한 번만 넣습니다. */
      if (!feedAdDone && (i === 6 || (i === 3 && visible.length < 7))) {
        var feedAd = PWAds.html('home_feed');
        if (feedAd) {
          html += '<div class="ad-feed-cell">' + feedAd + '</div>';
          feedAdDone = true;
        }
      }
      html += cardHtml(app);
    });
    gridEl.innerHTML = html;
    if (window.PWAds) PWAds.flush(gridEl);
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

  /* ── 공지 배너 (관리자 설정) ── */
  function renderNotice() {
    if (!noticeBar) return;
    var n = PWStore.notice();
    var closed = '';
    try { closed = sessionStorage.getItem('pwaStore.noticeClosed') || ''; } catch (e) { closed = ''; }
    var show = n.enabled && n.text.trim() && closed !== n.text;
    noticeBar.hidden = !show;
    noticeBar.setAttribute('data-tone', n.tone || 'gold');
    noticeText.textContent = n.text;
  }

  var noticeCloseBtn = document.getElementById('noticeClose');
  if (noticeCloseBtn) {
    noticeCloseBtn.addEventListener('click', function () {
      var n = PWStore.notice();
      try { sessionStorage.setItem('pwaStore.noticeClosed', n.text); } catch (e) { /* noop */ }
      noticeBar.hidden = true;
    });
  }

  /* ── 로그인 상태 ── */
  function renderAccount() {
    var session = PWStore.session();
    document.body.classList.toggle('is-logged-in', !!session);
    if (!session) {
      loginBtn.hidden = false;
      accountBox.hidden = true;
      /* 캐시된 예전 CSS에서도 확실히 숨도록 인라인 스타일을 함께 씁니다. */
      loginBtn.style.display = '';
      accountBox.style.display = 'none';
      return;
    }
    loginBtn.hidden = true;
    accountBox.hidden = false;
    loginBtn.style.display = 'none';
    accountBox.style.display = 'flex';
    accName.textContent = session.name || session.loginId;
    accRole.textContent = session.role || '일반 회원';
    accAvatar.textContent = (session.name || session.loginId || '나').slice(0, 1);
    adminShortcut.hidden = !PWStore.isAdminSession(session);
    if (mypageShortcut) mypageShortcut.hidden = session.kind === 'admin';
  }

  /* ── 로그인 모달: 로그인 / 회원가입 / 비밀번호 찾기 ── */
  function setAuthTab(name) {
    if (['login', 'signup', 'find'].indexOf(name) < 0) name = 'login';
    document.querySelectorAll('[data-auth-tab]').forEach(function (btn) {
      var on = btn.getAttribute('data-auth-tab') === name;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    document.querySelectorAll('[data-auth-panel]').forEach(function (panel) {
      var on = panel.getAttribute('data-auth-panel') === name;
      if (on) panel.removeAttribute('hidden');
      else panel.setAttribute('hidden', '');
    });
    var focusEl = name === 'signup' ? signupIdEl : (name === 'find' ? findIdEl : loginIdEl);
    if (focusEl) setTimeout(function () { focusEl.focus(); }, 30);
  }

  function showFormError(el, message) {
    if (!el) return;
    el.textContent = message;
    el.classList.add('show');
  }

  function clearFormError(el) {
    if (!el) return;
    el.textContent = '';
    el.classList.remove('show');
  }

  document.querySelectorAll('[data-auth-tab]').forEach(function (btn) {
    btn.addEventListener('click', function () { setAuthTab(btn.getAttribute('data-auth-tab')); });
  });
  document.querySelectorAll('[data-auth-go]').forEach(function (btn) {
    btn.addEventListener('click', function () { setAuthTab(btn.getAttribute('data-auth-go')); });
  });

  /* 회원가입 아이디 중복 검사 안내 */
  if (signupIdEl && signupIdHint) {
    signupIdEl.addEventListener('input', function () {
      var value = signupIdEl.value.trim();
      clearFormError(signupError);
      signupIdHint.classList.remove('ok', 'bad');
      if (!value) {
        signupIdHint.textContent = '영문·숫자와 . _ - 를 쓸 수 있어요.';
        return;
      }
      if (!/^[a-zA-Z0-9._-]{3,20}$/.test(value)) {
        signupIdHint.textContent = '영문·숫자 3~20자로 입력해 주세요.';
        signupIdHint.classList.add('bad');
        return;
      }
      if (PWStore.isIdTaken(value)) {
        signupIdHint.textContent = '이미 사용 중인 아이디입니다.';
        signupIdHint.classList.add('bad');
        return;
      }
      signupIdHint.textContent = '사용할 수 있는 아이디입니다.';
      signupIdHint.classList.add('ok');
    });
  }

  if (signupForm) {
    signupForm.addEventListener('submit', function (e) {
      e.preventDefault();
      clearFormError(signupError);
      var loginId = signupIdEl.value.trim();
      var name = signupNameEl.value.trim();
      var email = signupEmailEl.value.trim();
      var pw = signupPwEl.value;
      var pw2 = signupPw2El.value;
      if (!loginId) return showFormError(signupError, '아이디를 입력해 주세요.');
      if (!/^[a-zA-Z0-9._-]{3,20}$/.test(loginId)) return showFormError(signupError, '아이디는 영문·숫자·. _ - 3~20자로 입력해 주세요.');
      if (PWStore.isIdTaken(loginId)) return showFormError(signupError, '이미 사용 중인 아이디입니다. 다른 아이디를 입력해 주세요.');
      if (!name) return showFormError(signupError, '이름(상호명)을 입력해 주세요.');
      if (!email) return showFormError(signupError, '이메일 또는 연락처를 입력해 주세요.');
      if (pw.length < 4) return showFormError(signupError, '비밀번호는 4자 이상으로 입력해 주세요.');
      if (pw !== pw2) return showFormError(signupError, '비밀번호 확인이 일치하지 않습니다.');

      var result = PWStore.addMember({
        loginId: loginId,
        password: pw.trim(),
        name: name,
        shop: '',
        email: email,
        role: '일반 회원',
        memo: '홈 화면에서 직접 가입'
      });
      if (!result.ok) {
        showFormError(signupError, result.reason === 'id-dup' || result.reason === 'id-format' || result.reason === 'id'
          ? '아이디를 사용할 수 없습니다. 다른 아이디를 입력해 주세요.'
          : '비밀번호는 4자 이상으로 입력해 주세요.');
        return;
      }
      var logged = PWStore.login(loginId, pw.trim());
      signupForm.reset();
      signupIdHint.classList.remove('ok', 'bad');
      signupIdHint.textContent = '영문·숫자와 . _ - 를 쓸 수 있어요.';
      closeLogin();
      renderAccount();
      PW.toast(name + '님, 가입했어요. 바로 로그인됩니다');
      if (!logged.ok) setAuthTab('login');
    });
  }

  if (findForm) {
    findForm.addEventListener('submit', function (e) {
      e.preventDefault();
      clearFormError(findError);
      var loginId = findIdEl.value.trim();
      var match = findMatchEl.value.trim();
      var pw = findPwEl.value;
      var pw2 = findPw2El.value;
      if (!loginId || !match) return showFormError(findError, '아이디와 가입한 이름(또는 이메일)을 모두 입력해 주세요.');
      if (pw.length < 4) return showFormError(findError, '새 비밀번호는 4자 이상으로 입력해 주세요.');
      if (pw !== pw2) return showFormError(findError, '새 비밀번호 확인이 일치하지 않습니다.');
      var result = PWStore.resetPassword(loginId, match, pw.trim());
      if (!result.ok) {
        showFormError(findError, result.reason === 'pw'
          ? '새 비밀번호는 4자 이상으로 입력해 주세요.'
          : '입력한 정보와 일치하는 회원을 찾을 수 없습니다.');
        return;
      }
      findForm.reset();
      setAuthTab('login');
      loginIdEl.value = loginId;
      loginPwEl.value = '';
      clearFormError(loginError);
      PW.toast('비밀번호를 바꿨어요. 새 비밀번호로 로그인해 주세요');
      setTimeout(function () { loginPwEl.focus(); }, 60);
    });
  }

  function openLogin() {
    clearFormError(loginError);
    clearFormError(signupError);
    clearFormError(findError);
    loginPwEl.value = '';
    if (signupPwEl) signupPwEl.value = '';
    if (signupPw2El) signupPw2El.value = '';
    if (findPwEl) findPwEl.value = '';
    if (findPw2El) findPw2El.value = '';
    loginModal.classList.add('open');
    loginModal.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';
    setAuthTab('login');
  }

  function closeLogin() {
    loginModal.classList.remove('open');
    loginModal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
  }

  loginBtn.addEventListener('click', openLogin);
  document.getElementById('loginClose').addEventListener('click', closeLogin);
  loginModal.addEventListener('click', function (e) { if (e.target === loginModal) closeLogin(); });

  loginForm.addEventListener('submit', function (e) {
    e.preventDefault();
    var result = PWStore.login(loginIdEl.value, loginPwEl.value);
    if (!result.ok) {
      loginError.textContent = result.reason === 'suspended'
        ? '정지된 계정입니다. 관리자에게 문의해 주세요.'
        : (result.reason === 'empty' ? '아이디와 비밀번호를 모두 입력해 주세요.' : '아이디 또는 비밀번호가 맞지 않습니다.');
      loginError.classList.add('show');
      loginPwEl.focus();
      loginPwEl.select();
      return;
    }
    var nextPage = new URLSearchParams(location.search).get('next') || '';
    if (result.admin) {
      /* 관리자는 로그인 즉시 관리자 페이지로 이동합니다. */
      location.href = PW.BASE + 'admin.html?login=1';
      return;
    }
    if (/^[a-zA-Z0-9._-]+\.html$/.test(nextPage)) {
      location.href = PW.BASE + nextPage;
      return;
    }
    closeLogin();
    renderAccount();
    PW.toast(result.user.name + '님, 로그인했어요');
  });

  logoutBtn.addEventListener('click', function () {
    PWStore.logout();
    renderAccount();
    PW.toast('로그아웃했어요');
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
    if (loginModal.classList.contains('open')) closeLogin();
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

  /* ── 관리자 페이지에서 바꾼 설정 즉시 반영 ── */
  function syncAll() {
    renderTabs();
    render();
    renderNotice();
    renderAccount();
  }
  window.addEventListener('pwstore:change', syncAll);

  /* ── 시작 ── */
  syncAll();

  var params = new URLSearchParams(location.search);
  if (params.get('app')) openApp(params.get('app'), false);
  if (params.get('registered') === '1') {
    PW.toast('등록이 완료되었어요. 아래에서 QR과 설치를 확인하세요');
  }
  if (params.get('login') === '1') {
    openLogin();
    PW.toast('로그인이 필요합니다');
  }

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register(PW.BASE + 'sw.js', { scope: PW.BASE, updateViaCache: 'none' }).catch(function () { /* noop */ });
  }
})();
