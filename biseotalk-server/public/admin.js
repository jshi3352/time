'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 관리자 페이지 — 순수 JS (빌드 도구 없음)
   · 모든 동적 문자열은 textContent 로만 표시 (HTML 문자열 주입 미사용 → XSS 차단)
   · 관리자 세션 토큰은 localStorage(biseo.admin.session)에만 보관하고
     서버에는 해시만 저장된다. 미인증/타인 계정은 서버가 401/403/503 으로 막는다.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  const $ = (sel, root) => (root || document).querySelector(sel);
  const SESSION_KEY = 'biseo.admin.session';
  const MAX_BANNER = 200;
  const AD_SLOT_KEYS = ['homeFooter', 'roomTop', 'shareFooter'];
  const AD_PUBLISHER_RE = /^ca-pub-\d{10,20}$/;
  const AD_SLOT_RE = /^\d{6,20}$/;

  const S = {
    token: '',
    user: null,
    authStatus: { googleEnabled: null },
    overview: null,
    rooms: [],
    settings: { enabled: false, text: '' },
    ads: null,
    search: '',
    pendingDelete: null,
    savingBanner: false,
    savingAds: false,
    extractingSnippet: false,
    deleting: false,
    loading: false,
    screen: 'loading',
  };

  /* ── DOM 유틸 (모두 textContent) ─────────────────────────────────── */
  function appendKids(node, kids) {
    for (const k of kids) {
      if (k === null || k === undefined || k === false) continue;
      if (Array.isArray(k)) appendKids(node, k);
      else node.append(k.nodeType ? k : document.createTextNode(String(k)));
    }
  }
  function el(tag, props, ...kids) {
    const n = document.createElement(tag);
    if (props) {
      for (const k in props) {
        const v = props[k];
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k === 'value') n.value = v;
        else if (k === 'disabled') n.disabled = !!v;
        else if (k === 'checked') n.checked = !!v;
        else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
        else n.setAttribute(k, v === true ? '' : String(v));
      }
    }
    appendKids(n, kids);
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }

  function toast(msg) {
    const root = $('#admin-toast');
    if (!root) return;
    const t = el('div', { class: 'toast', text: msg });
    root.append(t);
    setTimeout(() => { try { t.remove(); } catch (e) { /* ignore */ } }, 2800);
  }

  /* ── 표시 포맷 ───────────────────────────────────────────────────── */
  function fmtDateTime(ms) {
    const n = Number(ms);
    if (!Number.isFinite(n) || n <= 0) return '—';
    const d = new Date(n + 9 * 60 * 60 * 1000);
    const p = (x) => String(x).padStart(2, '0');
    return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) + ' ' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
  }
  function fmtUptime(secRaw) {
    let s = Math.max(0, Math.floor(Number(secRaw) || 0));
    const d = Math.floor(s / 86400); s -= d * 86400;
    const h = Math.floor(s / 3600); s -= h * 3600;
    const m = Math.floor(s / 60); s -= m * 60;
    if (d > 0) return d + '일 ' + h + '시간';
    if (h > 0) return h + '시간 ' + m + '분';
    if (m > 0) return m + '분';
    return s + '초';
  }
  function fmtBytes(raw) {
    let n = Math.max(0, Number(raw) || 0);
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / (1024 * 1024)).toFixed(1) + ' MB';
    return (n / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }
  function fmtCount(n) { return (Number(n) || 0).toLocaleString('ko-KR'); }

  /* ── API ─────────────────────────────────────────────────────────── */
  async function api(path, opts) {
    const o = opts || {};
    const headers = {};
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    if (o.auth !== false && S.token) headers.Authorization = 'Bearer ' + S.token;
    let res;
    try {
      res = await fetch(path, { method: o.method || 'GET', headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
    } catch (e) {
      const err = new Error('인터넷 연결을 확인해 주세요.');
      err.status = 0; err.code = 'network'; throw err;
    }
    let data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (!res.ok) {
      const err = new Error(data.message || ('요청에 실패했어요 (' + res.status + ')'));
      err.status = res.status; err.code = data.error || ('http_' + res.status); err.data = data;
      throw err;
    }
    return data;
  }

  /* ── 세션 ────────────────────────────────────────────────────────── */
  function readToken() {
    try { return localStorage.getItem(SESSION_KEY) || ''; } catch (e) { return ''; }
  }
  function saveToken(t) {
    S.token = t || '';
    try { if (t) localStorage.setItem(SESSION_KEY, t); else localStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
  }
  function clearSession() { saveToken(''); S.user = null; S.overview = null; S.rooms = []; }

  /* ── 화면 전환 ───────────────────────────────────────────────────── */
  function showScreen(name) {
    S.screen = name;
    const ids = ['admin-loading', 'admin-login', 'admin-forbidden', 'admin-dashboard'];
    for (const id of ids) {
      const node = document.getElementById(id);
      if (node) node.hidden = (id !== name);
    }
  }

  function showLogin() {
    const action = $('#login-action');
    const setupGoogle = $('#setup-google');
    const setupAdmin = $('#setup-admin');
    const desc = $('#login-desc');
    if (setupAdmin) setupAdmin.hidden = true;
    if (S.authStatus.googleEnabled === false) {
      if (action) action.hidden = true;
      if (setupGoogle) setupGoogle.hidden = false;
      if (desc) desc.hidden = true;
    } else {
      if (action) action.hidden = false;
      if (setupGoogle) setupGoogle.hidden = true;
      if (desc) desc.hidden = false;
    }
    showScreen('admin-login');
  }

  function showUnconfigured() {
    const action = $('#login-action');
    const setupGoogle = $('#setup-google');
    const setupAdmin = $('#setup-admin');
    const desc = $('#login-desc');
    if (action) action.hidden = true;
    if (setupGoogle) setupGoogle.hidden = true;
    if (setupAdmin) setupAdmin.hidden = false;
    if (desc) desc.hidden = true;
    showScreen('admin-login');
  }

  function showForbidden(email) {
    const box = $('#forbidden-email');
    if (box) box.textContent = email ? ('로그인한 계정: ' + email) : '';
    showScreen('admin-forbidden');
  }

  function handleAdminError(err) {
    const status = err && err.status;
    const code = err && err.code;
    if (status === 401) { clearSession(); showLogin(); toast('다시 Google 계정으로 로그인해 주세요.'); return; }
    if (status === 403) { clearSession(); showForbidden(S.lastEmail || ''); return; }
    if (status === 503 && code === 'admin_not_configured') { clearSession(); showUnconfigured(); return; }
    toast((err && err.message) || '요청을 처리하지 못했어요.');
  }

  /* ── 로그인 후 진입 ──────────────────────────────────────────────── */
  async function enterDashboard() {
    showScreen('admin-loading');
    let overview;
    try {
      overview = await api('/api/admin/overview');
    } catch (e) {
      if (e.status === 403) {
        try { const me = await api('/api/me'); S.lastEmail = (me.user && me.user.email) || ''; } catch (e2) { /* ignore */ }
        clearSession();
        showForbidden(S.lastEmail || '');
        return;
      }
      handleAdminError(e);
      return;
    }
    S.overview = overview;
    S.user = overview.admin || null;
    const chip = $('#admin-user-email');
    if (chip) chip.textContent = '👤 ' + ((S.user && S.user.email) || '관리자');
    showScreen('admin-dashboard');
    renderOverview();
    await Promise.all([loadSettings(), loadAds(), loadRooms()]);
  }

  /* ── 운영 요약 카드 ──────────────────────────────────────────────── */
  function renderOverview() {
    const grid = $('#overview-grid');
    if (!grid || !S.overview) return;
    const o = S.overview;
    const st = o.storage || {};
    clear(grid);
    const cards = [
      { ico: '💬', label: '방', value: fmtCount(o.rooms), hint: '♾ 계속 보관 ' + fmtCount(o.keepRooms) + '개' },
      { ico: '✉️', label: '메시지', value: fmtCount(o.messages), hint: '전체 방 누적' },
      { ico: '🔌', label: '외부 비서', value: fmtCount(o.externalBots), hint: 'MCP · REST 연결' },
      { ico: '🤖', label: 'AI 비서', value: fmtCount(o.assistants), hint: '내 API 키 · 맛보기 AI' },
      { ico: '✅', label: '할 일', value: fmtCount(o.todos), hint: '방별 할 일 보드' },
      { ico: '⏱️', label: '가동 시간', value: fmtUptime(o.uptimeSec), hint: 'v' + (o.version || '') , accent: true },
      { ico: '👤', label: '구글 로그인 회원', value: fmtCount(o.googleUsers), hint: '선택 로그인 사용자' },
      { ico: '💾', label: '저장 용량', value: fmtBytes(st.totalBytes), hint: 'DB ' + fmtBytes(st.dbBytes) + ' · 첨부 ' + fmtBytes(st.uploadsBytes) + ' (' + fmtCount(st.uploadsFiles) + '개)' },
    ];
    for (const c of cards) {
      grid.append(el('div', { class: 'stat-card' + (c.accent ? ' accent' : ''), 'data-stat': c.label },
        el('div', { class: 'stat-top' }, el('span', { class: 'stat-ico', text: c.ico }), el('span', { class: 'stat-label', text: c.label })),
        el('div', { class: 'stat-value', text: String(c.value) }),
        el('div', { class: 'stat-hint', text: c.hint })
      ));
    }
  }

  /* ── 전역 공지 배너 설정 ─────────────────────────────────────────── */
  function updateBannerUI() {
    const enabledEl = $('#banner-enabled');
    const textEl = $('#banner-text');
    const countEl = $('#banner-count');
    const stateEl = $('#banner-state');
    const preview = $('#banner-preview');
    const previewText = $('#banner-preview-text');
    const on = !!(enabledEl && enabledEl.checked);
    const text = textEl ? textEl.value : '';
    if (countEl) countEl.textContent = text.length + ' / ' + MAX_BANNER;
    if (stateEl) {
      stateEl.textContent = on ? 'ON' : 'OFF';
      stateEl.className = 'state-pill ' + (on ? 'on' : 'off');
    }
    if (preview) preview.className = 'banner-preview' + (on && text.trim() ? '' : ' off');
    if (previewText) previewText.textContent = (on && text.trim()) ? text : (on ? '공지 문구를 입력하면 여기에 표시돼요.' : '꺼짐 — 공개 화면에 표시되지 않아요.');
  }

  function applySettingsToForm() {
    const enabledEl = $('#banner-enabled');
    const textEl = $('#banner-text');
    if (enabledEl) enabledEl.checked = !!S.settings.enabled;
    if (textEl) textEl.value = S.settings.text || '';
    setBannerMsg('');
    updateBannerUI();
  }

  function setBannerMsg(msg, isErr) {
    const m = $('#banner-msg');
    if (!m) return;
    m.textContent = msg || '';
    m.className = 'save-msg' + (isErr ? ' err' : '');
  }

  async function loadSettings() {
    try {
      const res = await api('/api/admin/settings');
      S.settings = { enabled: !!(res.banner && res.banner.enabled), text: (res.banner && res.banner.text) || '' };
      applySettingsToForm();
    } catch (e) { handleAdminError(e); }
  }

  async function saveBanner() {
    if (S.savingBanner) return;
    const enabledEl = $('#banner-enabled');
    const textEl = $('#banner-text');
    const btn = $('#btn-save-banner');
    const enabled = !!(enabledEl && enabledEl.checked);
    const text = textEl ? textEl.value : '';
    if (text.length > MAX_BANNER) { setBannerMsg('공지 문구는 ' + MAX_BANNER + '자 안으로 적어 주세요.', true); return; }
    if (enabled && !text.trim()) { setBannerMsg('공지 배너를 켜려면 문구를 적어 주세요.', true); if (textEl) textEl.focus(); return; }
    S.savingBanner = true;
    if (btn) btn.disabled = true;
    setBannerMsg('');
    try {
      const res = await api('/api/admin/settings', { method: 'PATCH', body: { enabled: enabled, text: text } });
      S.settings = { enabled: !!res.banner.enabled, text: res.banner.text || '' };
      applySettingsToForm();
      setBannerMsg(res.banner.enabled ? '저장됐어요 — 공개 화면에 공지가 표시돼요.' : '저장됐어요 — 공지 배너를 껐어요.');
      toast('공지 배너 설정을 저장했어요.');
    } catch (e) {
      if (e.status === 401 || e.status === 403 || e.status === 503) handleAdminError(e);
      else setBannerMsg(e.message || '저장하지 못했어요.', true);
    } finally {
      S.savingBanner = false;
      if (btn) btn.disabled = false;
    }
  }

  /* ── 💰 구글 애드센스 광고 설정 ──────────────────────────────────── */
  function defaultAds() {
    return {
      enabled: false, publisherId: '', autoAdsEnabled: false, adsTxt: '',
      slots: {
        homeFooter: { enabled: false, slotId: '' },
        roomTop: { enabled: false, slotId: '' },
        shareFooter: { enabled: false, slotId: '' },
      },
    };
  }
  function setAdsMsg(msg, isErr) {
    const m = $('#ads-msg');
    if (!m) return;
    m.textContent = msg || '';
    m.className = 'save-msg' + (isErr ? ' err' : '');
  }
  function setSnippetMsg(msg, isErr) {
    const m = $('#ads-snippet-msg');
    if (!m) return;
    m.textContent = msg || '';
    m.className = 'save-msg' + (isErr ? ' err' : '');
  }
  function adsPreviewText() {
    const txtEl = $('#ads-txt-input');
    const pubEl = $('#ads-publisher');
    const custom = (txtEl ? txtEl.value : '').replace(/\r\n?/g, '\n').trim();
    if (custom) return custom;
    const pub = (pubEl ? pubEl.value : '').trim();
    if (AD_PUBLISHER_RE.test(pub)) return 'google.com, pub-' + pub.slice('ca-pub-'.length) + ', DIRECT, f08c47fec0942fa0';
    return '';
  }
  function updateAdsUI() {
    const enabledEl = $('#ads-enabled');
    const stateEl = $('#ads-state');
    const on = !!(enabledEl && enabledEl.checked);
    if (stateEl) {
      stateEl.textContent = on ? 'ON' : 'OFF';
      stateEl.className = 'state-pill ' + (on ? 'on' : 'off');
    }
    const prev = $('#ads-txt-preview');
    if (prev) {
      const t = adsPreviewText();
      prev.textContent = t || '아직 설정되지 않았어요 — 게시자 ID를 입력하면 자동으로 만들어져요.';
    }
    for (const key of AD_SLOT_KEYS) {
      const row = document.querySelector('.ads-slot-row[data-slot="' + key + '"]');
      if (!row) continue;
      const toggle = $('#ads-slot-' + key + '-enabled');
      const idEl = $('#ads-slot-' + key + '-id');
      const hasId = !!(idEl && AD_SLOT_RE.test(idEl.value.trim()));
      row.classList.toggle('active', !!(toggle && toggle.checked && hasId));
    }
  }
  function applyAdsForm() {
    const a = S.ads || defaultAds();
    const setChk = (sel, v) => { const n = $(sel); if (n) n.checked = !!v; };
    const setVal = (sel, v) => { const n = $(sel); if (n) n.value = v || ''; };
    setChk('#ads-enabled', a.enabled);
    setVal('#ads-publisher', a.publisherId);
    setChk('#ads-auto-ads', a.autoAdsEnabled);
    setVal('#ads-txt-input', a.adsTxt);
    for (const key of AD_SLOT_KEYS) {
      const slot = (a.slots && a.slots[key]) || { enabled: false, slotId: '' };
      setChk('#ads-slot-' + key + '-enabled', slot.enabled);
      setVal('#ads-slot-' + key + '-id', slot.slotId);
    }
    setAdsMsg('');
    setSnippetMsg('');
    updateAdsUI();
  }
  async function loadAds() {
    try {
      const res = await api('/api/admin/ads');
      S.ads = res.ads || defaultAds();
      applyAdsForm();
    } catch (e) { handleAdminError(e); }
  }
  async function saveAds() {
    if (S.savingAds) return;
    const btn = $('#btn-save-ads');
    const body = {
      enabled: !!($('#ads-enabled') && $('#ads-enabled').checked),
      publisherId: ($('#ads-publisher') ? $('#ads-publisher').value : '').trim(),
      autoAdsEnabled: !!($('#ads-auto-ads') && $('#ads-auto-ads').checked),
      adsTxt: ($('#ads-txt-input') ? $('#ads-txt-input').value : ''),
      slots: {},
    };
    for (const key of AD_SLOT_KEYS) {
      const on = $('#ads-slot-' + key + '-enabled');
      const idEl = $('#ads-slot-' + key + '-id');
      body.slots[key] = { enabled: !!(on && on.checked), slotId: (idEl ? idEl.value : '').trim() };
    }
    if (body.publisherId && !AD_PUBLISHER_RE.test(body.publisherId)) { setAdsMsg('게시자 ID는 ca-pub- 뒤에 숫자 10~20자리여야 해요. 예: ca-pub-1234567890123456', true); return; }
    for (const key of AD_SLOT_KEYS) {
      const s = body.slots[key];
      if (s.slotId && !AD_SLOT_RE.test(s.slotId)) { setAdsMsg('광고 단위 ID(data-ad-slot)는 숫자 6~20자리여야 해요.', true); return; }
      if (s.enabled && !s.slotId) { setAdsMsg('광고를 표시하려면 그 위치의 광고 단위 ID(data-ad-slot)를 입력해 주세요.', true); return; }
    }
    if (body.enabled && !body.publisherId) { setAdsMsg('애드센스를 켜려면 게시자 ID(ca-pub-…)를 입력해 주세요.', true); return; }
    S.savingAds = true;
    if (btn) btn.disabled = true;
    setAdsMsg('');
    try {
      const res = await api('/api/admin/ads', { method: 'PATCH', body: body });
      S.ads = res.ads || defaultAds();
      applyAdsForm();
      setAdsMsg(res.ads && res.ads.enabled
        ? '저장됐어요 — 쿠키 ‘모두 허용’ 방문자에게만 광고 자리가 보여요.'
        : '저장됐어요 — 애드센스 광고를 껐어요(빈 광고 칸 없음).');
      toast('애드센스 설정을 저장했어요.');
    } catch (e) {
      if (e.status === 401 || e.status === 403 || e.status === 503) handleAdminError(e);
      else setAdsMsg(e.message || '저장하지 못했어요.', true);
    } finally {
      S.savingAds = false;
      if (btn) btn.disabled = false;
    }
  }
  async function extractSnippet() {
    if (S.extractingSnippet) return;
    const ta = $('#ads-snippet');
    const btn = $('#btn-ads-extract');
    const snippet = ta ? ta.value : '';
    if (!snippet.trim()) { setSnippetMsg('붙여넣은 코드가 비어 있어요.', true); return; }
    S.extractingSnippet = true;
    if (btn) btn.disabled = true;
    setSnippetMsg('');
    try {
      const res = await api('/api/admin/ads/parse', { method: 'POST', body: { snippet: snippet } });
      const parts = [];
      if (res.publisherId) {
        const p = $('#ads-publisher');
        if (p) p.value = res.publisherId;
        parts.push('게시자 ID ' + res.publisherId);
      }
      const targetSel = $('#ads-snippet-target');
      const target = targetSel ? targetSel.value : 'homeFooter';
      if (res.slotId && AD_SLOT_KEYS.indexOf(target) >= 0) {
        const idEl = $('#ads-slot-' + target + '-id');
        if (idEl) idEl.value = res.slotId;
        parts.push('광고 단위 ID ' + res.slotId);
      }
      if (ta) ta.value = '';
      updateAdsUI();
      if (parts.length) setSnippetMsg(parts.join(' · ') + ' 를 뽑았어요 — 위치 스위치를 켜고 ‘애드센스 설정 저장’을 누르세요.');
      else setSnippetMsg('코드에서 게시자 ID·광고 단위 ID를 찾지 못했어요.', true);
    } catch (e) {
      if (e.status === 401 || e.status === 403 || e.status === 503) handleAdminError(e);
      else setSnippetMsg(e.message || '코드를 읽지 못했어요.', true);
    } finally {
      S.extractingSnippet = false;
      if (btn) btn.disabled = false;
    }
  }

  /* ── 방 목록 ─────────────────────────────────────────────────────── */
  async function loadRooms() {
    try {
      const res = await api('/api/admin/rooms');
      S.rooms = Array.isArray(res.rooms) ? res.rooms : [];
      renderRooms();
    } catch (e) {
      const errBox = $('#rooms-error');
      if (errBox) { errBox.textContent = e.message || '방 목록을 불러오지 못했어요.'; errBox.hidden = false; }
      handleAdminError(e);
    }
  }

  function filteredRooms() {
    const q = S.search.trim().toLowerCase();
    if (!q) return S.rooms;
    return S.rooms.filter((r) => {
      return String(r.title || '').toLowerCase().includes(q)
        || String(r.id || '').toLowerCase().includes(q)
        || String(r.templateName || '').toLowerCase().includes(q)
        || String(r.template || '').toLowerCase().includes(q);
    });
  }

  function td(label, cls, ...kids) {
    return el('td', { 'data-label': label, class: cls || '' }, ...kids);
  }

  function renderRooms() {
    const tbody = $('#rooms-tbody');
    const countEl = $('#rooms-count');
    const empty = $('#rooms-empty');
    const errBox = $('#rooms-error');
    if (!tbody) return;
    if (errBox) errBox.hidden = true;
    const list = filteredRooms();
    clear(tbody);
    if (countEl) {
      countEl.textContent = S.search.trim()
        ? ('검색 ' + list.length + ' / 전체 ' + S.rooms.length + '개')
        : ('전체 ' + S.rooms.length + '개');
    }
    if (empty) empty.hidden = list.length > 0;

    for (const r of list) {
      const expiresText = r.keepForever ? '♾ 계속' : ((Number(r.expiresDays) || 0) + '일');
      const tr = el('tr', { 'data-room-id': r.id },
        td('방', 'cell-room',
          el('div', { class: 'room-cell' },
            el('span', { class: 'room-title-text', text: r.title || '(제목 없음)' }),
            el('span', { class: 'room-id-text', text: r.id })
          )
        ),
        td('템플릿', 'tpl-cell', el('span', { class: 'pill', text: (r.emoji ? r.emoji + ' ' : '') + (r.templateName || r.template || '') })),
        td('생성일', 'time-cell', el('span', { text: fmtDateTime(r.createdAt) })),
        td('마지막 활동', 'time-cell', el('span', { text: fmtDateTime(r.lastActivityAt) })),
        td('멤버', 'num', el('span', { text: fmtCount(r.memberCount) })),
        td('메시지', 'num', el('span', { text: fmtCount(r.messageCount) })),
        td('AI', 'num', el('span', { text: fmtCount(r.aiCount) })),
        td('외부', 'num', el('span', { text: fmtCount(r.externalBotCount) })),
        td('보관', '', el('span', { class: 'pill' + (r.keepForever ? ' keep' : ''), text: expiresText })),
        td('회의', '', r.meetingActive
          ? el('span', { class: 'pill meeting-on', text: '🟢 진행 중' })
          : el('span', { class: 'pill muted', text: '—' })),
        td('관리', 'cell-action',
          el('button', {
            class: 'btn-force-del', type: 'button', 'data-action': 'force-delete', 'data-room-id': r.id,
            'aria-label': (r.title || r.id) + ' 방 강제 삭제',
            onClick: () => openDeleteModal(r),
          }, '강제 삭제')
        )
      );
      tbody.append(tr);
    }
  }

  /* ── 강제 삭제 확인 모달 ─────────────────────────────────────────── */
  function openDeleteModal(room) {
    S.pendingDelete = room;
    const modal = $('#admin-modal');
    const target = $('#modal-target');
    const err = $('#modal-error');
    const confirmBtn = $('#modal-confirm');
    if (target) target.textContent = (room.title || '(제목 없음)') + '  ·  ' + room.id;
    if (err) { err.textContent = ''; err.hidden = true; }
    if (confirmBtn) confirmBtn.disabled = false;
    if (modal) modal.hidden = false;
    if (confirmBtn) { try { confirmBtn.focus(); } catch (e) { /* ignore */ } }
  }
  function closeDeleteModal() {
    S.pendingDelete = null;
    const modal = $('#admin-modal');
    if (modal) modal.hidden = true;
  }
  async function confirmDeleteRoom() {
    if (!S.pendingDelete || S.deleting) return;
    const room = S.pendingDelete;
    const confirmBtn = $('#modal-confirm');
    const err = $('#modal-error');
    S.deleting = true;
    if (confirmBtn) confirmBtn.disabled = true;
    if (err) { err.textContent = ''; err.hidden = true; }
    try {
      await api('/api/admin/rooms/' + encodeURIComponent(room.id), { method: 'DELETE' });
      closeDeleteModal();
      toast('‘' + (room.title || room.id) + '’ 방을 강제 삭제했어요.');
      await reloadAll(true);
    } catch (e) {
      if (e.status === 401 || e.status === 403 || e.status === 503) { closeDeleteModal(); handleAdminError(e); return; }
      if (err) { err.textContent = e.message || '삭제하지 못했어요.'; err.hidden = false; }
    } finally {
      S.deleting = false;
      if (confirmBtn) confirmBtn.disabled = false;
    }
  }

  /* ── 새로고침 ────────────────────────────────────────────────────── */
  async function reloadAll(silent) {
    if (S.loading) return;
    S.loading = true;
    const btns = [$('#btn-refresh'), $('#btn-refresh-rooms')].filter(Boolean);
    for (const b of btns) b.disabled = true;
    try {
      const [ov, st, rm, ad] = await Promise.all([api('/api/admin/overview'), api('/api/admin/settings'), api('/api/admin/rooms'), api('/api/admin/ads')]);
      S.overview = ov;
      S.user = ov.admin || S.user;
      S.settings = { enabled: !!(st.banner && st.banner.enabled), text: (st.banner && st.banner.text) || '' };
      S.rooms = Array.isArray(rm.rooms) ? rm.rooms : [];
      S.ads = ad.ads || defaultAds();
      renderOverview();
      applySettingsToForm();
      applyAdsForm();
      renderRooms();
      if (!silent) toast('최신 상태로 새로고침했어요.');
    } catch (e) {
      handleAdminError(e);
    } finally {
      S.loading = false;
      for (const b of btns) b.disabled = false;
    }
  }

  /* ── 로그아웃 ────────────────────────────────────────────────────── */
  async function logout() {
    const token = S.token;
    clearSession();
    if (token) { try { await fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch (e) { /* ignore */ } }
    showLogin();
    toast('로그아웃했어요.');
  }
  async function switchAccount() {
    const token = S.token;
    clearSession();
    if (token) { try { await fetch('/api/auth/logout', { method: 'POST', headers: { Authorization: 'Bearer ' + token } }); } catch (e) { /* ignore */ } }
    if (S.authStatus.googleEnabled === false) { showLogin(); toast('Google 로그인 설정을 먼저 확인해 주세요.'); return; }
    location.href = '/api/auth/google/start?next=admin';
  }

  /* ── 이벤트 바인딩 ───────────────────────────────────────────────── */
  function bindEvents() {
    const enabledEl = $('#banner-enabled');
    const textEl = $('#banner-text');
    if (enabledEl) enabledEl.addEventListener('change', () => { setBannerMsg(''); updateBannerUI(); });
    if (textEl) textEl.addEventListener('input', () => { setBannerMsg(''); updateBannerUI(); });
    const saveBtn = $('#btn-save-banner');
    if (saveBtn) saveBtn.addEventListener('click', saveBanner);

    /* 💰 애드센스 설정 이벤트 */
    const adsEnabled = $('#ads-enabled');
    if (adsEnabled) adsEnabled.addEventListener('change', () => { setAdsMsg(''); updateAdsUI(); });
    const adsPublisher = $('#ads-publisher');
    if (adsPublisher) adsPublisher.addEventListener('input', () => { setAdsMsg(''); updateAdsUI(); });
    const adsAuto = $('#ads-auto-ads');
    if (adsAuto) adsAuto.addEventListener('change', () => { setAdsMsg(''); });
    const adsTxtInput = $('#ads-txt-input');
    if (adsTxtInput) adsTxtInput.addEventListener('input', () => { setAdsMsg(''); updateAdsUI(); });
    for (const key of AD_SLOT_KEYS) {
      const t = $('#ads-slot-' + key + '-enabled');
      if (t) t.addEventListener('change', () => { setAdsMsg(''); updateAdsUI(); });
      const i = $('#ads-slot-' + key + '-id');
      if (i) i.addEventListener('input', () => { setAdsMsg(''); updateAdsUI(); });
    }
    const adsExtractBtn = $('#btn-ads-extract');
    if (adsExtractBtn) adsExtractBtn.addEventListener('click', extractSnippet);
    const adsSaveBtn = $('#btn-save-ads');
    if (adsSaveBtn) adsSaveBtn.addEventListener('click', saveAds);

    const searchEl = $('#room-search');
    if (searchEl) searchEl.addEventListener('input', () => { S.search = searchEl.value; renderRooms(); });
    const refreshBtn = $('#btn-refresh');
    if (refreshBtn) refreshBtn.addEventListener('click', () => reloadAll(false));
    const refreshRoomsBtn = $('#btn-refresh-rooms');
    if (refreshRoomsBtn) refreshRoomsBtn.addEventListener('click', () => reloadAll(false));
    const logoutBtn = $('#btn-logout');
    if (logoutBtn) logoutBtn.addEventListener('click', logout);
    const switchBtn = $('#btn-switch-account');
    if (switchBtn) switchBtn.addEventListener('click', switchAccount);

    const cancelBtn = $('#modal-cancel');
    if (cancelBtn) cancelBtn.addEventListener('click', closeDeleteModal);
    const confirmBtn = $('#modal-confirm');
    if (confirmBtn) confirmBtn.addEventListener('click', confirmDeleteRoom);
    const modal = $('#admin-modal');
    if (modal) modal.addEventListener('click', (ev) => { if (ev.target === modal) closeDeleteModal(); });
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && S.pendingDelete) closeDeleteModal();
    });
  }

  /* ── 시작 ────────────────────────────────────────────────────────── */
  async function boot() {
    bindEvents();

    // 1) Google 로그인 복귀: /admin.html?login=세션토큰 → 저장 후 주소에서 제거
    try {
      const params = new URLSearchParams(location.search);
      const loginParam = params.get('login');
      if (loginParam) {
        saveToken(loginParam);
        params.delete('login');
        const rest = params.toString();
        history.replaceState(null, '', '/admin.html' + (rest ? '?' + rest : ''));
      }
      if (!S.token) S.token = readToken();
    } catch (e) { /* ignore */ }

    // 2) Google 로그인 설정 여부 (없으면 설정 안내만, 우회 없음)
    try {
      const st = await api('/api/auth/status', { auth: false });
      S.authStatus = { googleEnabled: !!st.googleEnabled };
    } catch (e) { S.authStatus = { googleEnabled: null }; }

    // 3) 세션이 있으면 관리자 API 로 확인
    if (S.token) { await enterDashboard(); return; }
    showLogin();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
