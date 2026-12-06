/* PWA 스토어 데모 — 공통 데이터/스토리지 모듈
   관리자 페이지에서 바꾼 설정을 홈·등록·설치 페이지가 같은 값으로 읽습니다.
   데모 단계이므로 모든 값은 이 브라우저의 localStorage에만 저장됩니다. */
window.PWStore = (function () {
  'use strict';

  var SETTINGS_KEY = 'pwaStore.settings.v1';
  var SESSION_KEY = 'pwaStore.session.v1';
  var APPS_KEY = 'pwaStore.customApps.v1';
  var STATS_KEY = 'pwaStore.stats.v1';

  /* 앱별 실제 카운트 — 설치 페이지 방문(조회), 설치 버튼 클릭, QR 유입, 포스터 저장 */
  var STAT_FIELDS = ['views', 'installs', 'qrScans', 'posterSaves'];

  var ROLES = ['일반 회원', '광고주', '부관리자', '최고 관리자'];
  var ADMIN_ROLES = ['부관리자', '최고 관리자'];

  /* 애드센스 광고를 넣을 수 있는 기본 위치 — 페이지의 앵커(data-ad-key)와 1:1로 맞춥니다. */
  var AD_PLACEMENTS = [
    { key: 'home_top', page: 'index.html', pageLabel: '홈', label: '홈 상단', desc: '홈 히어로·카테고리 탭 바로 아래', format: 'display' },
    { key: 'home_feed', page: 'index.html', pageLabel: '홈', label: '홈 목록 중간 (인피드)', desc: '홈 앱 카드 목록 사이', format: 'infeed' },
    { key: 'home_bottom', page: 'index.html', pageLabel: '홈', label: '홈 하단', desc: '홈 마지막 섹션 아래', format: 'display' },
    { key: 'install_top', page: 'install.html', pageLabel: '설치', label: '설치 페이지 상단', desc: '설치 페이지 본문 위', format: 'display' },
    { key: 'install_bottom', page: 'install.html', pageLabel: '설치', label: '설치 페이지 하단', desc: '설치 페이지 본문 아래', format: 'display' },
    { key: 'guide_top', page: 'guide.html', pageLabel: '가이드', label: '가이드 페이지 상단', desc: '가이드 목차 아래', format: 'display' },
    { key: 'guide_bottom', page: 'guide.html', pageLabel: '가이드', label: '가이드 페이지 하단', desc: '가이드 FAQ·CTA 아래', format: 'display' },
    { key: 'register_bottom', page: 'register.html', pageLabel: '등록', label: '등록 페이지 하단', desc: '등록 폼 아래', format: 'display' },
    { key: 'detail_bottom', page: 'index.html (모달)', pageLabel: '상세', label: '앱 상세 모달 하단', desc: '앱 상세 팝업 내용 아래', format: 'display' }
  ];

  var AD_FORMATS = {
    display: { label: '반응형 디스플레이', short: '디스플레이' },
    infeed: { label: '인피드', short: '인피드' },
    multiplex: { label: '멀티플렉스', short: '멀티플렉스' }
  };

  function defaultAdSlots() {
    var slots = {};
    AD_PLACEMENTS.forEach(function (p) {
      slots[p.key] = { id: '', on: true, format: p.format, layout: '' };
    });
    return slots;
  }

  var DEFAULT_SETTINGS = {
    version: 1,
    categories: [
      { id: 'cat-tools', name: '도구·유틸', icon: '🧰' },
      { id: 'cat-food', name: '맛집·카페', icon: '🍽️' },
      { id: 'cat-life', name: '생활·편의', icon: '🛍️' },
      { id: 'cat-biz', name: '비즈니스', icon: '💼' }
    ],
    members: [
      {
        id: 'm-boss', loginId: 'boss', password: '1234', name: '김사장',
        shop: '행복분식', email: 'boss@example.com', role: '일반 회원', status: '정상',
        memo: '분식집 메뉴판 앱을 등록한 사장님', joinedAt: '2026-11-21'
      },
      {
        id: 'm-adkim', loginId: 'adkim', password: '1234', name: '김광고',
        shop: '한빛광고', email: 'adkim@example.com', role: '광고주', status: '정상',
        memo: '상단 노출 상품을 대행하는 광고주', joinedAt: '2026-11-24'
      },
      {
        id: 'm-sub', loginId: 'sub1', password: '1234', name: '이부관',
        shop: 'PWA 스토어 운영팀', email: 'sub1@example.com', role: '부관리자', status: '정상',
        memo: '카테고리·회원 관리 담당', joinedAt: '2026-11-26'
      },
      {
        id: 'm-master', loginId: 'master', password: '1234', name: '박총괄',
        shop: 'PWA 스토어', email: 'master@example.com', role: '최고 관리자', status: '정상',
        memo: '매출·권한 최종 승인', joinedAt: '2026-11-27'
      },
      {
        id: 'm-cafe', loginId: 'cafe', password: '1234', name: '정카페',
        shop: '카페 온도', email: 'cafe@example.com', role: '일반 회원', status: '정지',
        memo: '요금 미납으로 정지된 계정', joinedAt: '2026-11-28'
      },
      {
        id: 'm-rider', loginId: 'rider', password: '1234', name: '최배달',
        shop: '세탁특공대', email: 'rider@example.com', role: '일반 회원', status: '정상',
        memo: '사업장 세탁 앱 운영', joinedAt: '2026-12-01'
      }
    ],
    payments: [
      {
        id: 'pay-1001', appId: 'gongsudiary', product: '상단 노출 (30일)', amount: 9900,
        status: '결제 완료', method: '카드', buyer: '김사장', date: '2026-11-02', memo: '첫 달 프로모션'
      },
      {
        id: 'pay-1002', appId: 'happy-bunsik', product: '상단 노출 (30일)', amount: 9900,
        status: '결제 완료', method: '카드', buyer: '김사장', date: '2026-11-08', memo: ''
      },
      {
        id: 'pay-1003', appId: 'salon-bom', product: '상단 노출 (30일)', amount: 9900,
        status: '결제 완료', method: '계좌이체', buyer: '정카페', date: '2026-11-15', memo: ''
      },
      {
        id: 'pay-1004', appId: 'laundry', product: '상단 노출 (30일)', amount: 9900,
        status: '승인 대기', method: '카드', buyer: '최배달', date: '2026-12-05', memo: '승인 후 추천 슬롯 노출'
      },
      {
        id: 'pay-1005', appId: 'today-workout', product: '배너 광고 (30일)', amount: 4900,
        status: '환불/취소', method: '카드', buyer: '김광고', date: '2026-11-20', memo: '고객 요청으로 취소'
      }
    ],
    adsense: {
      enabled: true,
      client: '',
      slots: defaultAdSlots(),
      custom: []
    },
    notice: {
      enabled: true,
      text: '12월 한 달, 상단 추천 슬롯 신청을 무료로 열어 두었습니다. 내 홈페이지 등록에서 신청해 보세요.',
      tone: 'gold'
    },
    /* 스토어 운영 정책 — 무료/유료 운영과 게시 승인 방식 */
    operation: {
      mode: 'paid',      /* paid = 유료 운영, free = 무료 운영 */
      approval: true     /* true = 관리자 승인 후 게시 */
    },
    /* 기간별 이용 요금제 — 등록 화면에 사용 ON인 것만 보입니다. */
    plans: [
      { id: 'plan-7', label: '7일', days: 7, price: 3900, desc: '한 주 동안 가볍게 써 보는 기간권', on: true, recommended: false },
      { id: 'plan-30', label: '30일', days: 30, price: 9900, desc: '가장 많이 고르는 한 달 이용권', on: true, recommended: true },
      { id: 'plan-90', label: '90일', days: 90, price: 24900, desc: '3개월 · 한 달 요금보다 5,000원 저렴', on: true, recommended: false },
      { id: 'plan-365', label: '1년', days: 365, price: 79000, desc: '1년 내내 · 가장 저렴한 하루 요금', on: true, recommended: false }
    ],
    /* 쿠폰·프로모션 — 등록 결제 단계에서 코드로 적용합니다.
       type: trial(무료 체험 100%) / percent(정률 %) / amount(정액 원) */
    coupons: [
      { code: 'FIRST7', type: 'trial', value: 100, desc: '첫 등록 무료 체험 — 선택한 기간 100% 할인', on: true, usedCount: 0 },
      { code: 'WELCOME3000', type: 'amount', value: 3000, desc: '첫 등록 3,000원 정액 할인', on: true, usedCount: 0 },
      { code: 'HALF50', type: 'percent', value: 50, desc: '모든 이용권 50% 할인', on: true, usedCount: 0 }
    ],
    account: { id: 'admin', password: 'admin', name: '스토어 관리자' },
    appOverrides: {}
  };

  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function safeParse(raw) {
    if (!raw) return null;
    try {
      var parsed = JSON.parse(raw);
      return (parsed && typeof parsed === 'object') ? parsed : null;
    } catch (e) { return null; }
  }

  function mergeSettings(saved) {
    var base = clone(DEFAULT_SETTINGS);
    if (!saved || typeof saved !== 'object') return base;

    if (Array.isArray(saved.categories) && saved.categories.length) {
      base.categories = saved.categories.filter(function (c) {
        return c && typeof c.name === 'string' && c.name.trim();
      }).map(function (c) {
        return { id: c.id || newId('cat'), name: String(c.name).trim(), icon: c.icon || '📁' };
      });
      if (!base.categories.length) base.categories = clone(DEFAULT_SETTINGS.categories);
    }
    if (Array.isArray(saved.members)) {
      base.members = saved.members.filter(function (m) { return m && m.loginId; }).map(normalizeMember);
    }
    if (Array.isArray(saved.payments)) {
      base.payments = saved.payments.filter(function (p) { return p && p.id; }).map(normalizePayment);
    }
    if (saved.adsense && typeof saved.adsense === 'object') {
      base.adsense.enabled = saved.adsense.enabled !== false;
      base.adsense.client = normalizeClient(saved.adsense.client);
      var slots = saved.adsense.slots || {};
      /* 예전(top/mid/bottom) 설정도 새 위치 키로 옮겨 옵니다. */
      var LEGACY = {
        home_top: 'top', install_top: 'top', home_feed: 'mid', home_bottom: 'bottom', detail_bottom: 'bottom'
      };
      AD_PLACEMENTS.forEach(function (p) {
        var s = slots[p.key] || (LEGACY[p.key] ? slots[LEGACY[p.key]] : null) || {};
        base.adsense.slots[p.key] = {
          id: typeof s.id === 'string' ? s.id : '',
          on: s.on !== false,
          format: AD_FORMATS[s.format] ? s.format : p.format,
          layout: typeof s.layout === 'string' ? s.layout : ''
        };
      });
      base.adsense.custom = Array.isArray(saved.adsense.custom)
        ? saved.adsense.custom.filter(function (c) { return c && c.placement; }).map(normalizeCustomSlot)
        : [];
    }
    if (saved.notice && typeof saved.notice === 'object') {
      base.notice.enabled = saved.notice.enabled !== false;
      base.notice.text = typeof saved.notice.text === 'string' ? saved.notice.text : base.notice.text;
      base.notice.tone = saved.notice.tone === 'navy' ? 'navy' : 'gold';
    }
    if (saved.operation && typeof saved.operation === 'object') {
      base.operation.mode = saved.operation.mode === 'free' ? 'free' : 'paid';
      base.operation.approval = saved.operation.approval !== false;
    }
    if (Array.isArray(saved.plans)) {
      base.plans = saved.plans.filter(function (p) { return p && typeof p === 'object'; }).map(normalizePlan);
    }
    if (Array.isArray(saved.coupons)) {
      base.coupons = saved.coupons.filter(function (c) { return c && typeof c === 'object'; }).map(normalizeCoupon);
    }
    if (saved.account && typeof saved.account === 'object' && saved.account.id) {
      base.account = {
        id: String(saved.account.id).trim(),
        password: String(saved.account.password == null ? '' : saved.account.password),
        name: String(saved.account.name || '스토어 관리자')
      };
      if (!base.account.id) base.account.id = 'admin';
    }
    if (saved.appOverrides && typeof saved.appOverrides === 'object') {
      Object.keys(saved.appOverrides).forEach(function (id) {
        var ov = saved.appOverrides[id];
        if (!ov || typeof ov !== 'object') return;
        var clean = {};
        if (typeof ov.recommended === 'boolean') clean.recommended = ov.recommended;
        if (typeof ov.recoRank === 'number') clean.recoRank = ov.recoRank;
        if (ov.deleted === true) clean.deleted = true;
        if (typeof ov.categoryId === 'string' && ov.categoryId) clean.categoryId = ov.categoryId;
        if (Object.keys(clean).length) base.appOverrides[id] = clean;
      });
    }
    return base;
  }

  function normalizeMember(m) {
    return {
      id: m.id || newId('m'),
      loginId: String(m.loginId || '').trim(),
      password: String(m.password == null ? '1234' : m.password),
      name: String(m.name || '이름 없음'),
      shop: String(m.shop || ''),
      email: String(m.email || ''),
      role: ROLES.indexOf(m.role) >= 0 ? m.role : '일반 회원',
      status: m.status === '정지' ? '정지' : '정상',
      memo: String(m.memo || ''),
      joinedAt: String(m.joinedAt || today())
    };
  }

  function normalizePlan(p) {
    var days = parseInt(String(p.days == null ? '' : p.days).replace(/[^0-9]/g, ''), 10);
    if (!(days >= 1)) days = 30;
    if (days > 3650) days = 3650;
    return {
      id: p.id || newId('plan'),
      label: String(p.label || (days + '일')).trim().slice(0, 20),
      days: days,
      price: Math.max(0, parseInt(String(p.price == null ? '' : p.price).replace(/[^0-9]/g, ''), 10) || 0),
      desc: String(p.desc == null ? '' : p.desc).slice(0, 80),
      on: p.on !== false,
      recommended: p.recommended === true
    };
  }

  var COUPON_TYPES = { trial: '무료 체험 100%', percent: '정률 할인', amount: '정액 할인' };

  function normalizeCoupon(c) {
    var type = COUPON_TYPES[c.type] ? c.type : 'amount';
    var value = parseInt(String(c.value == null ? '' : c.value).replace(/[^0-9]/g, ''), 10);
    if (!(value >= 0)) value = 0;
    if (type === 'trial') value = 100;
    if (type === 'percent' && value > 100) value = 100;
    return {
      code: String(c.code || '').trim().toUpperCase().slice(0, 20),
      type: type,
      value: value,
      desc: String(c.desc == null ? '' : c.desc).slice(0, 80),
      on: c.on !== false,
      usedCount: Math.max(0, parseInt(c.usedCount, 10) || 0)
    };
  }

  function normalizePayment(p) {
    return {
      id: p.id || newId('pay'),
      appId: String(p.appId || ''),
      product: String(p.product || '상단 노출 (30일)'),
      amount: Math.max(0, parseInt(p.amount, 10) || 0),
      status: ['결제 완료', '승인 대기', '환불/취소'].indexOf(p.status) >= 0 ? p.status : '승인 대기',
      method: String(p.method || '카드'),
      buyer: String(p.buyer || ''),
      date: String(p.date || today()),
      memo: String(p.memo || '')
    };
  }

  function today() {
    var d = new Date();
    var mm = String(d.getMonth() + 1).padStart(2, '0');
    var dd = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + mm + '-' + dd;
  }

  function newId(prefix) {
    return (prefix || 'id') + '-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  /* ── 설정 읽기/쓰기 ── */
  var cache = null;

  function settings() {
    if (cache) return cache;
    var saved = safeParse(safeGet(SETTINGS_KEY));
    cache = mergeSettings(saved);
    return cache;
  }

  function safeGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }

  function safeSet(key, value) {
    try { localStorage.setItem(key, value); return true; } catch (e) { return false; }
  }

  function saveSettings(next, reason) {
    cache = mergeSettings(next);
    var ok = safeSet(SETTINGS_KEY, JSON.stringify(cache));
    fire(reason || 'settings');
    return ok;
  }

  function update(mutator, reason) {
    var next = clone(settings());
    mutator(next);
    return saveSettings(next, reason);
  }

  function fire(reason) {
    try {
      window.dispatchEvent(new CustomEvent('pwstore:change', { detail: { reason: reason } }));
    } catch (e) { /* 구형 브라우저 */ }
  }

  /* 다른 탭에서 바뀐 값도 바로 반영 */
  window.addEventListener('storage', function (e) {
    if (e.key !== SETTINGS_KEY && e.key !== APPS_KEY && e.key !== SESSION_KEY) return;
    cache = null;
    fire('storage');
  });

  /* ── 카테고리 ── */
  function categories() {
    return clone(settings().categories);
  }

  function categoryById(id) {
    var list = settings().categories;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return list[i];
    return null;
  }

  function categoryName(id, fallback) {
    var found = categoryById(id);
    return found ? found.name : (fallback || '미분류');
  }

  function categoryIdByName(name) {
    var list = settings().categories;
    for (var i = 0; i < list.length; i++) if (list[i].name === name) return list[i].id;
    return '';
  }

  function addCategory(name, icon) {
    var clean = String(name || '').trim();
    if (!clean) return { ok: false, reason: 'empty' };
    if (clean.length > 12) return { ok: false, reason: 'long' };
    var dup = settings().categories.some(function (c) { return c.name === clean; });
    if (dup) return { ok: false, reason: 'dup' };
    var cat = { id: newId('cat'), name: clean, icon: String(icon || '📁').trim() || '📁' };
    update(function (s) { s.categories.push(cat); }, 'categories');
    return { ok: true, category: cat };
  }

  function updateCategory(id, patch) {
    var list = settings().categories;
    var target = null;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) target = list[i];
    if (!target) return { ok: false, reason: 'missing' };
    var name = patch && patch.name != null ? String(patch.name).trim() : target.name;
    if (!name) return { ok: false, reason: 'empty' };
    if (name.length > 12) return { ok: false, reason: 'long' };
    var dup = list.some(function (c) { return c.id !== id && c.name === name; });
    if (dup) return { ok: false, reason: 'dup' };
    update(function (s) {
      s.categories.forEach(function (c) {
        if (c.id !== id) return;
        c.name = name;
        if (patch && patch.icon != null && String(patch.icon).trim()) c.icon = String(patch.icon).trim();
      });
    }, 'categories');
    return { ok: true };
  }

  function removeCategory(id) {
    var list = settings().categories;
    if (list.length <= 1) return { ok: false, reason: 'last' };
    var exists = list.some(function (c) { return c.id === id; });
    if (!exists) return { ok: false, reason: 'missing' };
    var fallback = list.filter(function (c) { return c.id !== id; })[0];
    update(function (s) {
      s.categories = s.categories.filter(function (c) { return c.id !== id; });
    }, 'categories');
    return { ok: true, fallbackId: fallback.id, fallbackName: fallback.name };
  }

  /* ── 회원 ── */
  function members() {
    return clone(settings().members);
  }

  function memberByLogin(loginId) {
    var key = String(loginId || '').trim().toLowerCase();
    var list = settings().members;
    for (var i = 0; i < list.length; i++) {
      if (list[i].loginId.toLowerCase() === key) return list[i];
    }
    return null;
  }

  function addMember(data) {
    var loginId = String(data.loginId || '').trim();
    if (!loginId) return { ok: false, reason: 'id' };
    if (!/^[a-zA-Z0-9._-]{3,20}$/.test(loginId)) return { ok: false, reason: 'id-format' };
    if (loginId.toLowerCase() === settings().account.id.toLowerCase()) return { ok: false, reason: 'id-dup' };
    if (memberByLogin(loginId)) return { ok: false, reason: 'id-dup' };
    var password = String(data.password || '').trim();
    if (password.length < 4) return { ok: false, reason: 'pw' };
    var member = normalizeMember({
      id: newId('m'),
      loginId: loginId,
      password: password,
      name: data.name,
      shop: data.shop,
      email: data.email,
      role: data.role,
      status: '정상',
      memo: data.memo,
      joinedAt: today()
    });
    update(function (s) { s.members.push(member); }, 'members');
    return { ok: true, member: member };
  }

  /* 아이디 중복 검사 — 관리자 계정과 기존 회원 아이디를 모두 확인합니다. */
  function isIdTaken(loginId) {
    var id = String(loginId || '').trim();
    if (!id) return false;
    if (id.toLowerCase() === String(settings().account.id || '').toLowerCase()) return true;
    return !!memberByLogin(id);
  }

  /* 비밀번호 찾기 — 아이디와 가입한 이름(또는 이메일·연락처)이 모두 맞을 때만 새 비밀번호로 바꿉니다.
     관리자 계정은 일반 화면에서 재설정하지 않습니다(계정 힌트를 노출하지 않기 위해). */
  function resetPassword(loginId, nameOrEmail, newPassword) {
    var id = String(loginId || '').trim();
    var key = String(nameOrEmail || '').trim().toLowerCase();
    var pw = String(newPassword == null ? '' : newPassword).trim();
    if (!id || !key) return { ok: false, reason: 'empty' };
    if (pw.length < 4) return { ok: false, reason: 'pw' };
    if (id.toLowerCase() === String(settings().account.id || '').toLowerCase()) return { ok: false, reason: 'not-found' };
    var member = memberByLogin(id);
    if (!member) return { ok: false, reason: 'not-found' };
    var name = String(member.name || '').trim().toLowerCase();
    var email = String(member.email || '').trim().toLowerCase();
    if (key !== name && (!email || key !== email)) return { ok: false, reason: 'not-found' };
    update(function (s) {
      s.members.forEach(function (m) { if (m.id === member.id) m.password = pw; });
    }, 'members');
    return { ok: true, member: memberByLogin(member.loginId) };
  }

  function updateMember(id, patch) {
    var found = false;
    update(function (s) {
      s.members.forEach(function (m) {
        if (m.id !== id) return;
        found = true;
        if (patch.role && ROLES.indexOf(patch.role) >= 0) m.role = patch.role;
        if (patch.status) m.status = patch.status === '정지' ? '정지' : '정상';
        if (patch.name != null) m.name = String(patch.name);
        if (patch.shop != null) m.shop = String(patch.shop);
        if (patch.email != null) m.email = String(patch.email);
        if (patch.memo != null) m.memo = String(patch.memo);
        if (patch.password) m.password = String(patch.password);
      });
    }, 'members');
    return found;
  }

  function removeMember(id) {
    var before = settings().members.length;
    update(function (s) {
      s.members = s.members.filter(function (m) { return m.id !== id; });
    }, 'members');
    return settings().members.length < before;
  }

  /* ── 결제 ── */
  function payments() {
    return clone(settings().payments);
  }

  function addPayment(data) {
    var appId = String(data.appId || '').trim();
    if (!appId) return { ok: false, reason: 'app' };
    var amount = parseInt(data.amount, 10);
    if (!(amount >= 0)) return { ok: false, reason: 'amount' };
    var payment = normalizePayment({
      id: newId('pay'),
      appId: appId,
      product: data.product,
      amount: amount,
      status: data.status,
      method: data.method,
      buyer: data.buyer,
      date: data.date,
      memo: data.memo
    });
    update(function (s) { s.payments.unshift(payment); }, 'payments');
    return { ok: true, payment: payment };
  }

  function updatePayment(id, patch) {
    var found = false;
    update(function (s) {
      s.payments.forEach(function (p) {
        if (p.id !== id) return;
        found = true;
        if (patch.status) p.status = patch.status;
        if (patch.memo != null) p.memo = String(patch.memo);
      });
    }, 'payments');
    return found;
  }

  function removePayment(id) {
    var before = settings().payments.length;
    update(function (s) { s.payments = s.payments.filter(function (p) { return p.id !== id; }); }, 'payments');
    return settings().payments.length < before;
  }

  /* ── 구글 광고 ── */
  function adsense() {
    return clone(settings().adsense);
  }

  /* 붙여넣은 코드에서 게시자 ID(ca-pub-…)를 뽑아냅니다.
     <script async src="...client=ca-pub-1234"> 전체, pub-1234, ca-pub-1234, 숫자 16자리를 모두 받습니다. */
  function extractPublisherId(text) {
    var t = String(text == null ? '' : text);
    var m = t.match(/ca-pub-\d{10,20}/i);
    if (m) return m[0].toLowerCase();
    m = t.match(/\bpub-(\d{10,20})\b/i);
    if (m) return 'ca-pub-' + m[1];
    m = t.match(/^\s*(\d{10,20})\s*$/);
    if (m) return 'ca-pub-' + m[1];
    return '';
  }

  /* 붙여넣은 <ins class="adsbygoogle" … data-ad-slot="1234567890"> 전체에서 슬롯 ID를 뽑아냅니다. */
  function extractSlotId(text) {
    var t = String(text == null ? '' : text);
    var m = t.match(/data-ad-slot\s*=\s*["']?\s*(\d{6,20})/i);
    if (m) return m[1];
    m = t.match(/\bdata-ad-slot(?:-id)?["']?\s*[:=]\s*["']?(\d{6,20})/i);
    if (m) return m[1];
    m = t.match(/^\s*(\d{6,20})\s*$/);
    if (m) return m[1];
    return '';
  }

  function extractLayoutKey(text) {
    var m = String(text == null ? '' : text).match(/data-ad-layout-key\s*=\s*["']([^"']+)["']/i);
    return m ? m[1] : '';
  }

  function normalizeClient(value) {
    var raw = String(value == null ? '' : value).trim();
    if (!raw) return '';
    var extracted = extractPublisherId(raw);
    return extracted || raw;
  }

  function isValidClient(value) {
    return /^ca-pub-\d{10,20}$/.test(String(value || '').trim());
  }

  /* ads.txt에 넣을 한 줄 — 애드센스 승인 후 사이트 루트에 올립니다. */
  function adsTxtLine(client) {
    var id = extractPublisherId(client || settings().adsense.client);
    if (!id) return '';
    return 'google.com, pub-' + id.replace(/^ca-pub-/, '') + ', DIRECT, f08c47fec0942fa0';
  }

  function normalizeCustomSlot(c) {
    return {
      uid: String(c.uid || newId('ad')),
      name: String(c.name || '커스텀 슬롯').slice(0, 40),
      placement: String(c.placement || ''),
      id: String(c.id == null ? '' : c.id),
      on: c.on !== false,
      format: AD_FORMATS[c.format] ? c.format : 'display',
      layout: typeof c.layout === 'string' ? c.layout : ''
    };
  }

  function saveAdsense(patch) {
    update(function (s) {
      if (typeof patch.enabled === 'boolean') s.adsense.enabled = patch.enabled;
      if (patch.client != null) s.adsense.client = normalizeClient(patch.client);
      if (patch.slots) {
        AD_PLACEMENTS.forEach(function (p) {
          var next = patch.slots[p.key];
          if (!next) return;
          if (next.id != null) s.adsense.slots[p.key].id = String(next.id).trim();
          if (typeof next.on === 'boolean') s.adsense.slots[p.key].on = next.on;
          if (AD_FORMATS[next.format]) s.adsense.slots[p.key].format = next.format;
          if (next.layout != null) s.adsense.slots[p.key].layout = String(next.layout);
        });
      }
      if (Array.isArray(patch.custom)) {
        s.adsense.custom = patch.custom.filter(function (c) {
          return c && AD_PLACEMENTS.some(function (p) { return p.key === c.placement; });
        }).map(normalizeCustomSlot);
      }
    }, 'adsense');
  }

  function addCustomSlot(item) {
    var list = adsense().custom;
    list.push(normalizeCustomSlot(item));
    saveAdsense({ custom: list });
    return list[list.length - 1];
  }

  function removeCustomSlot(uid) {
    var list = adsense().custom.filter(function (c) { return c.uid !== uid; });
    saveAdsense({ custom: list });
  }

  /* 한 위치에 실제로 그릴 광고 묶음(기본 1개 + 커스텀 여러 개).
     실제 노출 조건: ① 전체(자동) 광고 ON ② 게시자 ID 유효 ③ 그 슬롯 ON ④ 슬롯 ID 있음 */
  function adUnits(key) {
    var s = settings().adsense;
    var client = normalizeClient(s.client);
    var masterOk = !!s.enabled && isValidClient(client);
    var placement = AD_PLACEMENTS.filter(function (p) { return p.key === key; })[0];
    if (!placement) return [];
    var out = [];
    var builtin = s.slots[key];
    if (builtin) {
      out.push({
        key: key, kind: 'builtin', uid: 'builtin-' + key, name: placement.label,
        id: String(builtin.id || '').trim(), on: builtin.on !== false,
        format: AD_FORMATS[builtin.format] ? builtin.format : placement.format,
        layout: builtin.layout || '', client: client, masterOn: !!s.enabled,
        live: !!(masterOk && builtin.on !== false && String(builtin.id || '').trim())
      });
    }
    s.custom.filter(function (c) { return c.placement === key; }).forEach(function (c) {
      out.push({
        key: key, kind: 'custom', uid: c.uid, name: c.name || '커스텀 슬롯',
        id: String(c.id || '').trim(), on: c.on !== false,
        format: AD_FORMATS[c.format] ? c.format : 'display', layout: c.layout || '',
        client: client, masterOn: !!s.enabled,
        live: !!(masterOk && c.on !== false && String(c.id || '').trim())
      });
    });
    return out;
  }

  function adSlot(position) {
    var units = adUnits(position);
    var liveUnits = units.filter(function (u) { return u.live; });
    var first = liveUnits[0] || units[0] || { id: '', client: '', format: 'display', on: true };
    return {
      enabled: liveUnits.length > 0,
      client: first.client,
      id: first.id,
      format: first.format,
      masterOn: !!settings().adsense.enabled,
      positionOn: first.on !== false,
      units: units
    };
  }

  /* 관리자 화면 요약: 실제로 노출되는 슬롯 수 */
  function adsenseSummary() {
    var s = settings().adsense;
    var client = normalizeClient(s.client);
    var masterOk = !!s.enabled && isValidClient(client);
    var live = 0;
    var total = 0;
    AD_PLACEMENTS.forEach(function (p) {
      total += 1;
      var slot = s.slots[p.key] || {};
      if (masterOk && slot.on !== false && String(slot.id || '').trim()) live += 1;
    });
    s.custom.forEach(function (c) {
      total += 1;
      if (masterOk && c.on !== false && String(c.id || '').trim()) live += 1;
    });
    return { enabled: !!s.enabled, client: client, clientOk: isValidClient(client), live: live, total: total };
  }

  /* ── 공지 ── */
  function notice() {
    return clone(settings().notice);
  }

  function saveNotice(patch) {
    update(function (s) {
      if (typeof patch.enabled === 'boolean') s.notice.enabled = patch.enabled;
      if (patch.text != null) s.notice.text = String(patch.text).slice(0, 160);
      if (patch.tone) s.notice.tone = patch.tone === 'navy' ? 'navy' : 'gold';
    }, 'notice');
  }

  /* ── 운영 정책 (무료/유료 · 게시 승인) ── */
  function operation() {
    return clone(settings().operation);
  }

  function saveOperation(patch) {
    patch = patch || {};
    update(function (s) {
      if (patch.mode) s.operation.mode = patch.mode === 'free' ? 'free' : 'paid';
      if (typeof patch.approval === 'boolean') s.operation.approval = patch.approval;
    }, 'operation');
    return { ok: true, operation: operation() };
  }

  function isFreeMode() {
    return settings().operation.mode === 'free';
  }

  function approvalRequired() {
    return settings().operation.approval !== false;
  }

  /* ── 기간별 요금제 ── */
  function plans() {
    return clone(settings().plans);
  }

  function activePlans() {
    return settings().plans.filter(function (p) { return p.on !== false; }).map(function (p) { return clone(p); });
  }

  function planById(id) {
    var list = settings().plans;
    for (var i = 0; i < list.length; i++) if (list[i].id === id) return clone(list[i]);
    return null;
  }

  function validatePlan(data) {
    var label = String(data.label == null ? '' : data.label).trim();
    var days = parseInt(String(data.days == null ? '' : data.days).replace(/[^0-9]/g, ''), 10);
    var price = parseInt(String(data.price == null ? '' : data.price).replace(/[^0-9]/g, ''), 10);
    if (!label) return { ok: false, reason: 'label' };
    if (label.length > 20) return { ok: false, reason: 'label-long' };
    if (!(days >= 1) || days > 3650) return { ok: false, reason: 'days' };
    if (!(price >= 0) || price > 100000000) return { ok: false, reason: 'price' };
    if (String(data.desc == null ? '' : data.desc).length > 80) return { ok: false, reason: 'desc' };
    return { ok: true, label: label, days: days, price: price };
  }

  function addPlan(data) {
    var v = validatePlan(data || {});
    if (!v.ok) return v;
    var plan = normalizePlan({
      label: v.label,
      days: v.days,
      price: v.price,
      desc: data.desc,
      on: data.on !== false,
      recommended: data.recommended === true
    });
    update(function (s) {
      if (plan.recommended) s.plans.forEach(function (p) { p.recommended = false; });
      s.plans.push(plan);
      s.plans.sort(function (a, b) { return a.days - b.days; });
    }, 'plans');
    return { ok: true, plan: plan };
  }

  function updatePlan(id, patch) {
    var target = planById(id);
    if (!target) return { ok: false, reason: 'missing' };
    var v = validatePlan({
      label: patch && patch.label != null ? patch.label : target.label,
      days: patch && patch.days != null ? patch.days : target.days,
      price: patch && patch.price != null ? patch.price : target.price,
      desc: patch && patch.desc != null ? patch.desc : target.desc
    });
    if (!v.ok) return v;
    update(function (s) {
      s.plans.forEach(function (p) {
        if (p.id !== id) return;
        p.label = v.label;
        p.days = v.days;
        p.price = v.price;
        if (patch && patch.desc != null) p.desc = String(patch.desc).slice(0, 80);
        if (patch && typeof patch.on === 'boolean') p.on = patch.on;
        if (patch && typeof patch.recommended === 'boolean') {
          if (patch.recommended) s.plans.forEach(function (x) { x.recommended = false; });
          p.recommended = patch.recommended;
        }
      });
      s.plans.sort(function (a, b) { return a.days - b.days; });
    }, 'plans');
    return { ok: true, plan: planById(id) };
  }

  function removePlan(id) {
    var exists = settings().plans.some(function (p) { return p.id === id; });
    if (!exists) return { ok: false, reason: 'missing' };
    update(function (s) { s.plans = s.plans.filter(function (p) { return p.id !== id; }); }, 'plans');
    return { ok: true };
  }

  /* ── 쿠폰·프로모션 ── */
  function coupons() {
    return clone(settings().coupons);
  }

  function couponByCode(code) {
    var key = String(code || '').trim().toUpperCase();
    if (!key) return null;
    var list = settings().coupons;
    for (var i = 0; i < list.length; i++) if (list[i].code === key) return clone(list[i]);
    return null;
  }

  function validateCoupon(data) {
    var code = String(data && data.code || '').trim().toUpperCase();
    if (!code) return { ok: false, reason: 'code' };
    if (!/^[A-Z0-9_-]{3,20}$/.test(code)) return { ok: false, reason: 'code-format' };
    if (couponByCode(code)) return { ok: false, reason: 'dup' };
    var type = COUPON_TYPES[data.type] ? data.type : 'amount';
    var value = parseInt(String(data.value == null ? '' : data.value).replace(/[^0-9]/g, ''), 10);
    if (!(value >= 0)) return { ok: false, reason: 'value' };
    if (type === 'percent' && value > 100) return { ok: false, reason: 'percent' };
    if (type === 'amount' && value > 1000000) return { ok: false, reason: 'value' };
    if (String(data.desc == null ? '' : data.desc).length > 80) return { ok: false, reason: 'desc' };
    return { ok: true, code: code, type: type, value: type === 'trial' ? 100 : value };
  }

  function addCoupon(data) {
    var v = validateCoupon(data || {});
    if (!v.ok) return v;
    var coupon = normalizeCoupon({ code: v.code, type: v.type, value: v.value, desc: data.desc, on: true, usedCount: 0 });
    update(function (s) { s.coupons.push(coupon); }, 'coupons');
    return { ok: true, coupon: coupon };
  }

  function updateCoupon(code, patch) {
    var key = String(code || '').toUpperCase();
    var found = false;
    update(function (s) {
      s.coupons.forEach(function (c) {
        if (c.code !== key) return;
        found = true;
        if (patch && typeof patch.on === 'boolean') c.on = patch.on;
        if (patch && patch.desc != null) c.desc = String(patch.desc).slice(0, 80);
      });
    }, 'coupons');
    return found;
  }

  function removeCoupon(code) {
    var key = String(code || '').toUpperCase();
    var before = settings().coupons.length;
    update(function (s) {
      s.coupons = s.coupons.filter(function (c) { return c.code !== key; });
    }, 'coupons');
    return settings().coupons.length < before;
  }

  /* 쿠폰을 금액에 적용해 할인액과 최종 결제 금액을 계산합니다. */
  function couponDiscount(code, price) {
    var base = Math.max(0, parseInt(price, 10) || 0);
    var coupon = couponByCode(code);
    if (!coupon) return { ok: false, reason: 'missing' };
    if (coupon.on === false) return { ok: false, reason: 'off' };
    var discount = 0;
    if (coupon.type === 'trial') discount = base;
    else if (coupon.type === 'percent') discount = Math.round(base * Math.min(100, coupon.value) / 100);
    else discount = Math.min(base, coupon.value);
    discount = Math.max(0, Math.min(base, discount));
    return { ok: true, coupon: coupon, discount: discount, final: base - discount };
  }

  function useCoupon(code) {
    var key = String(code || '').toUpperCase();
    if (!couponByCode(key)) return false;
    update(function (s) {
      s.coupons.forEach(function (c) { if (c.code === key) c.usedCount += 1; });
    }, 'coupons');
    return true;
  }

  function couponTypeLabel(type) {
    return COUPON_TYPES[type] || '정액 할인';
  }

  /* ── 앱별 실제 카운트 (조회·설치 클릭·QR 유입·포스터 저장) ── */
  function statsAll() {
    var raw = safeParse(safeGet(STATS_KEY));
    return (raw && typeof raw === 'object') ? raw : {};
  }

  function statsOf(appId) {
    var all = statsAll();
    var s = all[appId] || {};
    var out = {};
    STAT_FIELDS.forEach(function (k) { out[k] = Math.max(0, parseInt(s[k], 10) || 0); });
    return out;
  }

  function bumpStat(appId, field) {
    var key = String(appId || '').trim();
    if (!key || STAT_FIELDS.indexOf(field) < 0) return false;
    var all = statsAll();
    var s = all[key] || {};
    s[field] = Math.max(0, parseInt(s[field], 10) || 0) + 1;
    all[key] = s;
    return safeSet(STATS_KEY, JSON.stringify(all));
  }

  function clearStats() {
    try { localStorage.removeItem(STATS_KEY); } catch (e) { /* noop */ }
  }

  /* ── 관리자 계정 ── */
  function account() {
    return clone(settings().account);
  }

  function changeAccount(currentPassword, newId, newPassword) {
    var acc = settings().account;
    if (String(currentPassword) !== acc.password) return { ok: false, reason: 'current' };
    var id = String(newId == null ? acc.id : newId).trim();
    var pw = String(newPassword == null ? acc.password : newPassword);
    if (id.length < 3) return { ok: false, reason: 'id' };
    if (!/^[a-zA-Z0-9._-]{3,20}$/.test(id)) return { ok: false, reason: 'id-format' };
    if (pw.length < 4) return { ok: false, reason: 'pw' };
    var dup = memberByLogin(id);
    if (dup) return { ok: false, reason: 'id-dup' };
    update(function (s) {
      s.account.id = id;
      s.account.password = pw;
    }, 'account');
    return { ok: true, account: account() };
  }

  /* ── 로그인 세션 (데모) ── */
  function session() {
    var s = safeParse(safeGet(SESSION_KEY));
    if (!s || !s.loginId) return null;
    return s;
  }

  function login(loginId, password) {
    var id = String(loginId || '').trim();
    var pw = String(password || '');
    if (!id || !pw) return { ok: false, reason: 'empty' };
    var acc = settings().account;
    if (id === acc.id && pw === acc.password) {
      var owner = {
        kind: 'admin', loginId: acc.id, name: acc.name, role: '최고 관리자',
        id: 'owner', shop: 'PWA 스토어', at: new Date().toISOString()
      };
      safeSet(SESSION_KEY, JSON.stringify(owner));
      fire('login');
      return { ok: true, user: owner, admin: true };
    }
    var member = memberByLogin(id);
    if (!member || member.password !== pw) return { ok: false, reason: 'invalid' };
    if (member.status === '정지') return { ok: false, reason: 'suspended' };
    var user = {
      kind: 'member', id: member.id, loginId: member.loginId, name: member.name,
      shop: member.shop, role: member.role, at: new Date().toISOString()
    };
    safeSet(SESSION_KEY, JSON.stringify(user));
    fire('login');
    return { ok: true, user: user, admin: isAdminSession(user) };
  }

  function logout() {
    try { localStorage.removeItem(SESSION_KEY); } catch (e) { /* noop */ }
    fire('logout');
  }

  function isAdminSession(s) {
    s = s || session();
    if (!s) return false;
    if (s.kind === 'admin') return true;
    return ADMIN_ROLES.indexOf(s.role) >= 0;
  }

  function isOwnerSession(s) {
    s = s || session();
    if (!s) return false;
    return s.kind === 'admin' || s.role === '최고 관리자';
  }

  /* ── 앱 오버라이드 (추천/삭제/카테고리) ── */
  function appOverride(id) {
    var ov = settings().appOverrides[id];
    return ov ? clone(ov) : {};
  }

  function setAppOverride(id, patch) {
    update(function (s) {
      var current = s.appOverrides[id] || {};
      Object.keys(patch).forEach(function (k) {
        if (patch[k] === null || patch[k] === undefined) delete current[k];
        else current[k] = patch[k];
      });
      if (Object.keys(current).length) s.appOverrides[id] = current;
      else delete s.appOverrides[id];
    }, 'apps');
  }

  /* ── 백업/복원/초기화 ── */
  function customApps() {
    var list = safeParse(safeGet(APPS_KEY));
    return Array.isArray(list) ? clone(list) : [];
  }

  function exportAll() {
    return {
      app: 'pwa-store-demo',
      version: 1,
      exportedAt: new Date().toISOString(),
      settings: settings(),
      customApps: customApps(),
      stats: statsAll()
    };
  }

  function importAll(text) {
    var data = typeof text === 'string' ? safeParse(text) : text;
    if (!data || typeof data !== 'object') return { ok: false, reason: 'json' };
    if (data.app && data.app !== 'pwa-store-demo') return { ok: false, reason: 'app' };
    if (!data.settings && !data.customApps) return { ok: false, reason: 'empty' };
    if (data.settings) saveSettings(data.settings, 'import');
    if (Array.isArray(data.customApps)) {
      safeSet(APPS_KEY, JSON.stringify(data.customApps));
    }
    if (data.stats && typeof data.stats === 'object') {
      safeSet(STATS_KEY, JSON.stringify(data.stats));
    }
    fire('import');
    return { ok: true };
  }

  function resetDemo() {
    try {
      localStorage.removeItem(SETTINGS_KEY);
      localStorage.removeItem(APPS_KEY);
      localStorage.removeItem(SESSION_KEY);
      localStorage.removeItem(STATS_KEY);
    } catch (e) { /* noop */ }
    cache = null;
    fire('reset');
  }

  return {
    ROLES: ROLES,
    ADMIN_ROLES: ADMIN_ROLES,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    today: today,
    newId: newId,
    settings: settings,
    saveSettings: saveSettings,
    categories: categories,
    categoryById: categoryById,
    categoryName: categoryName,
    categoryIdByName: categoryIdByName,
    addCategory: addCategory,
    updateCategory: updateCategory,
    removeCategory: removeCategory,
    members: members,
    memberByLogin: memberByLogin,
    addMember: addMember,
    isIdTaken: isIdTaken,
    resetPassword: resetPassword,
    updateMember: updateMember,
    removeMember: removeMember,
    payments: payments,
    addPayment: addPayment,
    updatePayment: updatePayment,
    removePayment: removePayment,
    AD_PLACEMENTS: AD_PLACEMENTS,
    AD_FORMATS: AD_FORMATS,
    adsense: adsense,
    saveAdsense: saveAdsense,
    adSlot: adSlot,
    adUnits: adUnits,
    adsenseSummary: adsenseSummary,
    addCustomSlot: addCustomSlot,
    removeCustomSlot: removeCustomSlot,
    extractPublisherId: extractPublisherId,
    extractSlotId: extractSlotId,
    extractLayoutKey: extractLayoutKey,
    normalizeClient: normalizeClient,
    isValidClient: isValidClient,
    adsTxtLine: adsTxtLine,
    notice: notice,
    saveNotice: saveNotice,
    operation: operation,
    saveOperation: saveOperation,
    isFreeMode: isFreeMode,
    approvalRequired: approvalRequired,
    plans: plans,
    activePlans: activePlans,
    planById: planById,
    addPlan: addPlan,
    updatePlan: updatePlan,
    removePlan: removePlan,
    COUPON_TYPES: COUPON_TYPES,
    couponTypeLabel: couponTypeLabel,
    coupons: coupons,
    couponByCode: couponByCode,
    addCoupon: addCoupon,
    updateCoupon: updateCoupon,
    removeCoupon: removeCoupon,
    couponDiscount: couponDiscount,
    useCoupon: useCoupon,
    statsAll: statsAll,
    statsOf: statsOf,
    bumpStat: bumpStat,
    clearStats: clearStats,
    account: account,
    changeAccount: changeAccount,
    session: session,
    login: login,
    logout: logout,
    isAdminSession: isAdminSession,
    isOwnerSession: isOwnerSession,
    appOverride: appOverride,
    setAppOverride: setAppOverride,
    customApps: customApps,
    exportAll: exportAll,
    importAll: importAll,
    resetDemo: resetDemo
  };
})();
