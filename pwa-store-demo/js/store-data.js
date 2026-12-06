/* PWA 스토어 데모 — 공통 데이터/스토리지 모듈
   관리자 페이지에서 바꾼 설정을 홈·등록·설치 페이지가 같은 값으로 읽습니다.
   데모 단계이므로 모든 값은 이 브라우저의 localStorage에만 저장됩니다. */
window.PWStore = (function () {
  'use strict';

  var SETTINGS_KEY = 'pwaStore.settings.v1';
  var SESSION_KEY = 'pwaStore.session.v1';
  var APPS_KEY = 'pwaStore.customApps.v1';

  var ROLES = ['일반 회원', '광고주', '부관리자', '최고 관리자'];
  var ADMIN_ROLES = ['부관리자', '최고 관리자'];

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
      slots: {
        top: { id: '', on: true },
        mid: { id: '', on: true },
        bottom: { id: '', on: true }
      }
    },
    notice: {
      enabled: true,
      text: '12월 한 달, 상단 추천 슬롯 신청을 무료로 열어 두었습니다. 내 홈페이지 등록에서 신청해 보세요.',
      tone: 'gold'
    },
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
      base.adsense.client = typeof saved.adsense.client === 'string' ? saved.adsense.client : '';
      var slots = saved.adsense.slots || {};
      ['top', 'mid', 'bottom'].forEach(function (pos) {
        var s = slots[pos] || {};
        base.adsense.slots[pos] = {
          id: typeof s.id === 'string' ? s.id : '',
          on: s.on !== false
        };
      });
    }
    if (saved.notice && typeof saved.notice === 'object') {
      base.notice.enabled = saved.notice.enabled !== false;
      base.notice.text = typeof saved.notice.text === 'string' ? saved.notice.text : base.notice.text;
      base.notice.tone = saved.notice.tone === 'navy' ? 'navy' : 'gold';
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

  function saveAdsense(patch) {
    update(function (s) {
      if (typeof patch.enabled === 'boolean') s.adsense.enabled = patch.enabled;
      if (patch.client != null) s.adsense.client = String(patch.client).trim();
      if (patch.slots) {
        ['top', 'mid', 'bottom'].forEach(function (pos) {
          if (!patch.slots[pos]) return;
          if (patch.slots[pos].id != null) s.adsense.slots[pos].id = String(patch.slots[pos].id).trim();
          if (typeof patch.slots[pos].on === 'boolean') s.adsense.slots[pos].on = patch.slots[pos].on;
        });
      }
    }, 'adsense');
  }

  function adSlot(position) {
    var s = settings().adsense;
    var slot = s.slots[position] || { id: '', on: true };
    return {
      enabled: !!s.enabled && slot.on !== false,
      client: s.client,
      id: slot.id,
      masterOn: !!s.enabled,
      positionOn: slot.on !== false
    };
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
      customApps: customApps()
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
    fire('import');
    return { ok: true };
  }

  function resetDemo() {
    try {
      localStorage.removeItem(SETTINGS_KEY);
      localStorage.removeItem(APPS_KEY);
      localStorage.removeItem(SESSION_KEY);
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
    adsense: adsense,
    saveAdsense: saveAdsense,
    adSlot: adSlot,
    notice: notice,
    saveNotice: saveNotice,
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
