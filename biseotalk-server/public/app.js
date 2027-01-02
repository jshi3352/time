'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 (BiseoTalk) 프론트엔드 — 순수 JS (빌드 도구 없음)
   · 사용자 입력은 항상 textContent 로만 표시 (innerHTML 미사용)
   · API 키는 서버로만 보내고 화면·저장소에 남기지 않는다
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  const $ = (sel, root) => (root || document).querySelector(sel);
  const DAY = 24 * 60 * 60 * 1000;
  const MY_ROOMS_KEY = 'biseotalk_my_rooms_v1';
  const NOTIFY_KEY = 'biseo.notify';
  const SESSION_KEY = 'biseo.session';
  const THEME_KEY = 'biseotalk_theme';
  const TODO_OPEN_KEY = 'biseotalk_todo_open';
  const DELIVERY_OPEN_KEY = 'biseotalk_delivery_open';
  const DELIVERY_MAX = 20;
  const MAX_FILE_SIZE = 10 * 1024 * 1024;
  const ALLOWED_FILE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif', 'pdf', 'txt', 'md', 'csv', 'json', 'xlsx', 'docx', 'hwp'];
  const BLOCKED_FILE_EXTS = ['exe', 'bat', 'sh', 'js', 'mjs', 'cjs', 'html', 'htm', 'svg', 'com', 'cmd', 'msi', 'ps1', 'vbs', 'scr', 'jar', 'php', 'jsp', 'asp', 'dll'];

  /* ── 🌐 KO/EN 다국어 (i18n.js) — UI 문구만 tr() 로 번역. 사용자 콘텐츠(방 제목·메시지·메모·할 일·AI 응답)는 절대 거치지 않는다 ── */
  const tr = (s, vars) => (window.BiseoI18n && typeof window.BiseoI18n.tr === 'function') ? window.BiseoI18n.tr(s, vars) : s;
  const LANG = () => ((window.BiseoI18n && window.BiseoI18n.lang && window.BiseoI18n.lang()) || 'ko');
  const isEn = () => LANG() === 'en';
  /* 한국어 원문이 여러 뜻(단수/복수)으로 쓰일 때만 쓰는 소형 헬퍼 — 예: 멤버(배지) vs Members(제목) */
  const trp = (ko, en) => (isEn() ? en : ko);
  function daysLabel(n) { n = Number(n); return isEn() ? (n + (n === 1 ? ' day' : ' days')) : (n + '일'); }
  /* 방 템플릿 프리셋(서버가 내려주는 한국어 이름·안내)의 영어 표시 — 사용자가 쓴 방 제목은 건드리지 않는다 */
  const TPL_EN = {
    travel: { name: 'Trip planning', defaultTitle: 'Our trip plan', tagline: 'Plan the itinerary, budget, and packing together', roles: ['Itinerary', 'Budget & route', 'Checklist'], guide: 'Tell us where you want to go and when — the AI assistants split roles to plan your trip.' },
    writing: { name: 'Writing & planning', defaultTitle: 'Writing & planning room', tagline: 'From ideas to draft to polish', roles: ['Ideas', 'Drafting', 'Editing'], guide: 'Share the topic or goal you have in mind and the assistants split roles to finish the piece.' },
    debate: { name: 'Pros & cons debate', defaultTitle: 'Pros & cons debate', tagline: 'Hear both sides, then settle it at once', roles: ['For', 'Against', 'Neutral summary'], guide: 'Assign the for and against sides, then have the Team-lead AI sum up neutrally.' },
    meeting: { name: 'Work meeting', defaultTitle: 'Work meeting', tagline: 'Research · review · minutes summary', roles: ['Research', 'Review', 'Minutes summary'], guide: 'Share the agenda and the assistants gather research and review notes into meeting minutes.' },
    free: { name: 'Open room', defaultTitle: 'Open room', tagline: 'Talk about anything, freely', roles: ['Help with anything'], guide: 'A room to chat freely with friends and AI assistants on any topic.' },
  };
  function tplL10n(tpl) {
    if (!tpl || !isEn()) return tpl;
    const e = TPL_EN[tpl.id];
    if (!e) return tpl;
    return { id: tpl.id, emoji: tpl.emoji, name: e.name, defaultTitle: e.defaultTitle, tagline: e.tagline, roles: e.roles.slice(), guide: e.guide };
  }

  /* ── 상태 ─────────────────────────────────────────────────────────── */
  const S = {
    templates: [], providers: [], selectedTemplate: 'travel',
    room: null, me: null, token: '', isOwner: false,
    members: [], assistants: [], externalBots: [], messages: [], todos: [],
    todoOpen: null, todoAdding: false, todoEditing: null,
    streams: new Map(),
    onlineIds: new Set(), pending: new Map(),
    ws: null, wsAttempts: 0, reconnectTimer: null, left: false,
    modal: null, confirm: null, join: null,
    closedByOwner: false,
    authStatus: { googleEnabled: false, defaultAiEnabled: false, defaultAiDailyLimit: null },
    banner: { enabled: false, text: '' },
    myRooms: [], session: '', loginUser: null,
    shares: [], shareLinks: {}, expandedSummaries: {},
    search: { open: false, q: '', ids: null, results: [] }, searchTimer: null,
    replyTo: null, pendingAttachment: null, uploading: false, notify: false,
    voice: { rec: null, listening: false, finalText: '', interim: '', requesting: false, reqSeq: 0 },
    fileCache: new Map(),
    meetingSummarizing: false,
    push: { subscribed: false, triedFor: '', reg: null },
    myWebhook: null, myWebhookLoaded: false, resyncBusy: false,
    deliveryLogs: [], deliveryOpen: false, deliveryUnread: 0, deliverySheetOpen: false,
  };

  /* ── DOM 유틸 ─────────────────────────────────────────────────────── */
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
        else if (k === 'selected') n.selected = !!v;
        else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2).toLowerCase(), v);
        else n.setAttribute(k, v === true ? '' : String(v));
      }
    }
    appendKids(n, kids);
    return n;
  }
  function clear(n) { while (n.firstChild) n.removeChild(n.firstChild); }
  function fmtTime(ms) {
    const d = new Date(ms);
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
  function toast(msg) {
    const root = $('#toast-root');
    if (!root) return;
    const t = el('div', { class: 'toast', text: msg });
    root.append(t);
    setTimeout(() => { try { t.remove(); } catch (e) { /* ignore */ } }, 2800);
  }
  async function copyText(text) {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (e) { /* 아래 fallback 시도 */ }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch (e) { return false; }
  }
  function expiresLabel(days) {
    return Number(days) > 0 ? daysLabel(days) : tr('♾ 계속 보관');
  }
  /** 📥 대화 내보내기 (.md / .txt) — 방 열쇠로 인증해 내려받아 파일로 저장한다 */
  async function downloadExport(format) {
    if (!S.room || !S.token) return;
    const fmt = format === 'txt' ? 'txt' : 'md';
    try {
      toast(tr('📥 대화를 {fmt} 파일로 만드는 중…', { fmt: fmt.toUpperCase() }));
      const res = await fetch('/api/rooms/' + encodeURIComponent(S.room.id) + '/export?format=' + fmt, {
        headers: { Authorization: 'Bearer ' + S.token },
      });
      if (!res.ok) {
        let msg = tr('내보내지 못했어요.');
        try { const j = await res.json(); if (j && j.message) msg = j.message; } catch (e) { /* ignore */ }
        throw new Error(msg);
      }
      const blob = await res.blob();
      let fname = 'biseotalk-' + S.room.id + '.' + fmt;
      const cd = res.headers.get('Content-Disposition') || '';
      const mStar = /filename\*=UTF-8''([^;]+)/i.exec(cd);
      const mPlain = /filename="([^"]+)"/i.exec(cd);
      if (mStar) { try { fname = decodeURIComponent(mStar[1]); } catch (e) { /* ignore */ } }
      else if (mPlain) fname = mPlain[1];
      const url = URL.createObjectURL(blob);
      const a = el('a', { href: url, download: fname, style: 'display:none' });
      document.body.appendChild(a);
      a.click();
      try { a.remove(); } catch (e) { /* ignore */ }
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 5000);
      toast(tr('📥 대화를 {file} 파일로 내려받았어요.', { file: fname }));
    } catch (e) {
      toast(e.message || tr('내보내지 못했어요.'));
    }
  }
  function readStoredMember(roomId) {
    try {
      const raw = localStorage.getItem('biseo.member.' + roomId);
      if (!raw) return null;
      const o = JSON.parse(raw);
      return o && o.token ? o : null;
    } catch (e) { return null; }
  }
  function storeMember(roomId, token, me) {
    try { localStorage.setItem('biseo.member.' + roomId, JSON.stringify({ token, memberId: me && me.id, name: me && me.name })); } catch (e) { /* ignore */ }
  }
  function storeOwner(roomId, key) {
    try { localStorage.setItem('biseo.owner.' + roomId, key); } catch (e) { /* ignore */ }
  }
  function cleanupRoomLocal(roomId) {
    try {
      localStorage.removeItem('biseo.owner.' + roomId);
      localStorage.removeItem('biseo.member.' + roomId);
    } catch (e) { /* ignore */ }
  }

  /* ── 내 방 목록 (localStorage biseotalk_my_rooms_v1 · 자동 기억) ──── */
  function loadMyRooms() {
    try {
      const raw = localStorage.getItem(MY_ROOMS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      S.myRooms = Array.isArray(arr) ? arr.filter((x) => x && typeof x.roomId === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x.roomId)) : [];
    } catch (e) { S.myRooms = []; }
    return S.myRooms;
  }
  function persistMyRooms() {
    try { localStorage.setItem(MY_ROOMS_KEY, JSON.stringify(S.myRooms)); } catch (e) { /* ignore */ }
    syncRoomsToServer();
  }
  function upsertMyRoom(entry) {
    if (!entry || !entry.roomId) return;
    const i = S.myRooms.findIndex((x) => x.roomId === entry.roomId);
    const prev = i >= 0 ? S.myRooms[i] : {};
    const next = Object.assign({}, prev, entry);
    next.lastVisitedAt = entry.lastVisitedAt || Date.now();
    if (i >= 0) S.myRooms.splice(i, 1);
    S.myRooms.unshift(next);
    if (S.myRooms.length > 20) S.myRooms = S.myRooms.slice(0, 20);
    persistMyRooms();
    renderMyRooms();
  }
  function removeMyRoom(roomId, opts) {
    const before = S.myRooms.length;
    S.myRooms = S.myRooms.filter((x) => x.roomId !== roomId);
    if (S.myRooms.length !== before) {
      persistMyRooms();
      renderMyRooms();
      if (!(opts && opts.silent)) toast(tr('내 방 목록에서 뺐어요. 방은 그대로 남아 있어요.'));
    }
  }
  function rememberCurrentRoom() {
    if (!S.room || !S.token) return;
    const tpl = S.room.templateInfo || {};
    const prev = S.myRooms.find((x) => x.roomId === S.room.id) || {};
    upsertMyRoom({
      roomId: S.room.id,
      title: S.room.title,
      template: S.room.template,
      emoji: tpl.emoji || '💬',
      role: S.isOwner ? 'owner' : 'member',
      key: S.token,
      invite: S.room.inviteCode || prev.invite || (S.join && S.join.roomId === S.room.id ? S.join.invite : '') || '',
      lastVisitedAt: Date.now(),
    });
  }
  function syncRoomMetaToMyRooms() {
    if (!S.room) return;
    const e = S.myRooms.find((x) => x.roomId === S.room.id);
    if (!e) return;
    const tpl = S.room.templateInfo || {};
    let changed = false;
    if (e.title !== S.room.title) { e.title = S.room.title; changed = true; }
    if (e.template !== S.room.template) { e.template = S.room.template; changed = true; }
    if (tpl.emoji && e.emoji !== tpl.emoji) { e.emoji = tpl.emoji; changed = true; }
    const role = S.isOwner ? 'owner' : 'member';
    if (e.role !== role) { e.role = role; changed = true; }
    if (S.room.inviteCode && e.invite !== S.room.inviteCode) { e.invite = S.room.inviteCode; changed = true; }
    if (changed) { try { localStorage.setItem(MY_ROOMS_KEY, JSON.stringify(S.myRooms)); } catch (err) { /* ignore */ } }
  }
  /* 2027-01-01 A+B — 첫 화면 최상단 '내 방 목록' + '마지막 방 이어하기' + 비로그인 열쇠 백업 안내 */
  function sortedMyRooms() {
    return [...(S.myRooms || [])].sort((a, b) => (b.lastVisitedAt || 0) - (a.lastVisitedAt || 0));
  }
  function isMobileViewport() {
    try { return window.matchMedia('(max-width: 640px)').matches; } catch (e) { return false; }
  }
  function keyBackupTipNode(id) {
    return el('p', { class: 'key-backup-tip', id: id || 'my-rooms-key-tip', role: 'note' },
      tr('🔑 로그인 없이 만든 방은 브라우저 데이터를 지우면 열쇠를 잃을 수 있어요. Google 로그인으로 자동 백업하거나 방 링크를 따로 저장해 두세요.')
    );
  }
  function renderMyRooms() {
    const box = $('#my-rooms');
    if (!box) return;
    clear(box);
    if (!S.myRooms.length) { box.hidden = true; return; }
    const rooms = sortedMyRooms();
    const latest = rooms[0];
    const tplLatestRaw = S.templates.find((t) => t.id === latest.template);
    const tplLatest = tplL10n(tplLatestRaw);
    const latestSub = tr('{tpl} · {role} · {ago}', { tpl: tplLatest ? tplLatest.name : (latest.template || tr('방')), role: latest.role === 'owner' ? tr('방장') : tr('멤버'), ago: fmtAgo(latest.lastVisitedAt) });
    const resumeBtn = el('button', {
      class: 'my-rooms-resume', id: 'my-rooms-resume', type: 'button',
      title: tr('{title} 이어서 들어가기', { title: latest.title || tr('방') }),
      onClick: () => openMyRoom(latest),
    },
      el('span', { class: 'my-rooms-resume-emoji', 'aria-hidden': 'true' }, latest.emoji || '💬'),
      el('span', { class: 'my-rooms-resume-body' },
        el('span', { class: 'my-rooms-resume-kicker', text: tr('▶ 마지막 방 이어하기') }),
        el('span', { class: 'my-rooms-resume-title', text: latest.title || tr('이름 없는 방') }),
        el('span', { class: 'my-rooms-resume-sub', text: latestSub })
      ),
      el('span', { class: 'my-rooms-resume-go', 'aria-hidden': 'true' }, '→')
    );
    /* 2027-01-01 UX — 마지막 방은 위 이어하기 카드가 대신하므로 아래 목록에서 빼 중복을 없앤다.
       rooms 1개: 이어하기 카드(+ 빼기 ×)만 · 2개 이상: 이어하기 카드 + 나머지 '다른 방' 목록 */
    const others = rooms.slice(1);
    const list = el('div', { class: 'my-rooms-list' });
    for (const r of others) {
      const tplInfo = tplL10n(S.templates.find((t) => t.id === r.template));
      const sub = tr('{tpl} · {role} · {ago}', { tpl: tplInfo ? tplInfo.name : (r.template || tr('방')), role: r.role === 'owner' ? tr('방장') : tr('멤버'), ago: fmtAgo(r.lastVisitedAt) });
      list.append(el('div', { class: 'my-room-card', 'data-room-id': r.roomId },
        el('button', { class: 'my-room-open', type: 'button', title: tr('{title} 다시 들어가기', { title: r.title || tr('방') }), onClick: () => openMyRoom(r) },
          el('span', { class: 'my-room-emoji', 'aria-hidden': 'true' }, r.emoji || '💬'),
          el('span', { class: 'my-room-info' },
            el('span', { class: 'my-room-title', text: r.title || tr('이름 없는 방') }),
            el('span', { class: 'my-room-sub', text: sub })
          )
        ),
        el('button', {
          class: 'my-room-remove', type: 'button', 'data-remove-room': r.roomId,
          'aria-label': tr('{title} 목록에서 빼기', { title: r.title || tr('방') }), title: tr('목록에서 빼기 (방은 그대로 남아요)'),
          onClick: (ev) => { ev.stopPropagation(); removeMyRoom(r.roomId); },
        }, '×')
      ));
    }
    /* 이어하기 카드 옆의 작은 × — 목록에서만 빼고 방은 그대로 둔다 */
    const resumeRemove = el('button', {
      class: 'my-rooms-resume-remove', type: 'button', 'data-remove-room': latest.roomId,
      'aria-label': tr('{title} 목록에서 빼기', { title: latest.title || tr('방') }), title: tr('목록에서 빼기 (방은 그대로 남아요)'),
      onClick: (ev) => { ev.stopPropagation(); removeMyRoom(latest.roomId); },
    }, '×');
    const resumeRow = el('div', { class: 'my-rooms-resume-row' + (others.length ? '' : ' my-rooms-resume-row-solo') }, resumeBtn, resumeRemove);
    box.append(
      el('div', { class: 'my-rooms-head' },
        el('h2', { class: 'my-rooms-title', text: tr('내 방 목록') }),
        el('span', { class: 'my-rooms-sub', text: tr('이 브라우저에 자동으로 기억해요') })
      ),
      resumeRow
    );
    if (others.length) {
      box.append(
        el('div', { class: 'my-rooms-other-label', text: tr('다른 방 · {n}개', { n: others.length }) }),
        list
      );
    }
    if (!S.loginUser) box.append(keyBackupTipNode('my-rooms-key-tip'));
    box.hidden = false;
  }
  async function openMyRoom(entry) {
    if (!entry) return;
    if (entry.key) {
      const r = await tryEnterRoom(entry.roomId, entry.key, { fromList: true });
      if (r === 'ok' || r === 'error') return;
      // 열쇠가 만료(401) · 방이 없어짐(404)
      if (entry.invite && r === 'auth') {
        const still = await roomStillExists(entry.roomId);
        if (still) { await showJoin(entry.roomId, entry.invite); return; }
      }
    } else if (entry.invite) {
      await showJoin(entry.roomId, entry.invite);
      return;
    }
    removeMyRoom(entry.roomId, { silent: true });
    toast(tr('이 방은 더 이상 들어갈 수 없어요. 내 방 목록에서 정리했어요.'));
  }
  async function roomStillExists(roomId) {
    try {
      await api('/api/invite/' + encodeURIComponent(roomId), { auth: false });
      return true;
    } catch (e) { return false; }
  }

  /* ── 선택 구글 로그인 · 기기 간 동기화 슬롯 ───────────────────────── */
  function setSession(token) {
    S.session = token || '';
    try { if (S.session) localStorage.setItem(SESSION_KEY, S.session); else localStorage.removeItem(SESSION_KEY); } catch (e) { /* ignore */ }
  }
  async function loadSessionUser() {
    if (!S.session) { S.loginUser = null; S.myWebhook = null; S.myWebhookLoaded = false; renderAuthSlot(); renderMyWebhookEntry(); return; }
    try {
      const res = await api('/api/me', { token: S.session });
      S.loginUser = res.user || null;
    } catch (e) {
      if (e.status === 401) { setSession(''); S.loginUser = null; S.myWebhook = null; S.myWebhookLoaded = false; }
    }
    renderAuthSlot();
    renderMyWebhookEntry();
    /* 로그인 직후 계정에 저장된 쿠키 동의를 이 기기에도 적용 (2027-01-03) */
    if (S.loginUser && window.BiseoCookieConsent && typeof window.BiseoCookieConsent.syncFromServer === 'function') {
      try { window.BiseoCookieConsent.syncFromServer(); } catch (e) { /* ignore */ }
    }
  }
  async function logoutGoogle() {
    try { await api('/api/auth/logout', { method: 'POST', token: S.session }); } catch (e) { /* ignore */ }
    setSession(''); S.loginUser = null; S.myWebhook = null; S.myWebhookLoaded = false; renderAuthSlot(); renderMyWebhookEntry(); renderMyRooms(); toast(tr('로그아웃했어요.'));
  }
  async function syncRoomsFromServer() {
    if (!S.session || !S.loginUser) return;
    try {
      const res = await api('/api/me/rooms', { token: S.session });
      const remote = Array.isArray(res.rooms) ? res.rooms : [];
      const map = new Map();
      for (const r of S.myRooms) map.set(r.roomId, r);
      for (const r of remote) { if (r && r.roomId) map.set(r.roomId, Object.assign({}, map.get(r.roomId) || {}, r)); }
      S.myRooms = [...map.values()].sort((a, b) => (b.lastVisitedAt || 0) - (a.lastVisitedAt || 0)).slice(0, 20);
      try { localStorage.setItem(MY_ROOMS_KEY, JSON.stringify(S.myRooms)); } catch (e) { /* ignore */ }
      renderMyRooms();
      await pushRoomsToServer();
    } catch (e) { /* 오프라인·비로그인 — 로컬 목록 유지 */ }
  }
  async function pushRoomsToServer() {
    if (!S.session || !S.loginUser) return;
    try { await api('/api/me/rooms', { method: 'PUT', token: S.session, body: { rooms: S.myRooms } }); } catch (e) { /* ignore */ }
  }
  function syncRoomsToServer() { if (S.session && S.loginUser) pushRoomsToServer(); }
  /* 전역 상단 공지 배너 — 관리자 페이지에서 켰을 때만 표시 (문구는 textContent 로만) */
  function renderGlobalBanner(b) {
    const wrap = $('#global-banner');
    const txt = $('#global-banner-text');
    if (!wrap || !txt) return;
    const enabled = !!(b && b.enabled === true) && typeof b.text === 'string' && b.text.trim() !== '';
    S.banner = { enabled: enabled, text: enabled ? String(b.text) : '' };
    if (!enabled) { wrap.hidden = true; txt.textContent = ''; return; }
    txt.textContent = S.banner.text;
    wrap.hidden = false;
  }

  /* Google 'G' 공식 4색 마크 — 외부 이미지 없이 인라인 SVG (CSP self 완결) */
  function googleGlyph() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'google-g');
    svg.setAttribute('viewBox', '0 0 48 48');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const parts = [
      ['#EA4335', 'M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z'],
      ['#4285F4', 'M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z'],
      ['#FBBC05', 'M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z'],
      ['#34A853', 'M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z'],
    ];
    for (const [fill, d] of parts) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('fill', fill);
      p.setAttribute('d', d);
      svg.append(p);
    }
    return svg;
  }

  /* 첫 화면 상단 우측 — Google 로그인 버튼 / 로그인 후 프로필·동기화·로그아웃 칩 / 설정 대기 안내 */
  function renderAuthSlot() {
    const slot = $('#auth-slot');
    if (!slot) return;
    clear(slot);
    if (S.loginUser) {
      const name = String(S.loginUser.name || tr('Google 사용자'));
      const email = String(S.loginUser.email || '');
      const initial = Array.from(name.trim())[0] || 'G';
      const chip = el('div', { class: 'auth-chip', id: 'auth-chip', role: 'group', 'aria-label': tr('{name}님 Google 로그인됨 · 내 방 목록이 기기끼리 동기화돼요', { name: name }), title: name + (email ? ' · ' + email : '') + ' · ' + tr('Google 로그인됨 · 내 방 목록이 기기끼리 동기화돼요') },
        el('span', { class: 'auth-avatar', 'aria-hidden': 'true', text: initial }),
        el('span', { class: 'auth-who' },
          el('span', { class: 'auth-name-row' },
            el('span', { class: 'auth-name', id: 'auth-user-name', text: name }),
            el('span', { class: 'auth-sync', title: tr('내 방 목록이 기기끼리 동기화돼요') }, '☁️', el('span', { class: 'auth-sync-text', text: ' ' + tr('동기화') }))
          ),
          email ? el('span', { class: 'auth-email', id: 'auth-user-email', text: email }) : null
        ),
        el('button', { class: 'auth-logout', id: 'btn-logout', type: 'button', 'aria-label': tr('Google 로그아웃'), onClick: logoutGoogle }, tr('로그아웃'))
      );
      slot.append(chip);
      /* 🛠️ 관리자에게만 보이는 관리자 페이지 버튼 — ADMIN_EMAIL 일치(서버 /api/me isAdmin===true)일 때만 DOM 에 만든다 */
      if (S.loginUser.isAdmin === true) {
        slot.append(el('a', { class: 'admin-link', id: 'btn-admin-link', href: '/admin.html', title: tr('관리자 페이지로 이동'), 'aria-label': tr('관리자 페이지 열기') },
          el('span', { class: 'admin-link-icon', 'aria-hidden': 'true' }, '🛠️'),
          el('span', { class: 'admin-link-text', text: ' ' + tr('관리자') })
        ));
      }
      return;
    }
    if (S.authStatus.googleEnabled) {
      slot.append(el('a', { class: 'google-btn', id: 'btn-google-login', href: '/api/auth/google/start', title: tr('Google 로그인으로 내 방 목록을 다른 기기와 이어서 쓸 수 있어요') },
        googleGlyph(),
        el('span', { class: 'google-btn-text', text: tr('Google 로그인') })
      ));
      return;
    }
    // 미설정: 부담 없는 한 줄 안내만 — 가짜 로그인 버튼 없음
    slot.append(el('span', { class: 'auth-notice', id: 'auth-notice', title: tr('관리자가 키를 넣으면 켜져요'), text: tr('🔒 구글 로그인 설정 대기') }));
  }

  /* ── API ──────────────────────────────────────────────────────────── */
  async function api(path, opts) {
    const o = opts || {};
    const headers = {};
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    const token = o.token !== undefined ? o.token : S.token;
    if (o.auth !== false && token) headers.Authorization = 'Bearer ' + token;
    let res;
    try {
      res = await fetch(path, { method: o.method || 'GET', headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined });
    } catch (e) {
      const err = new Error(tr('인터넷 연결을 확인해 주세요.'));
      err.status = 0; err.code = 'network';
      throw err;
    }
    let data = {};
    try { data = await res.json(); } catch (e) { data = {}; }
    if (!res.ok) {
      const err = new Error(data.message || tr('요청에 실패했어요 ({s})', { s: res.status }));
      err.status = res.status;
      err.code = data.error || 'http_' + res.status;
      err.data = data;
      throw err;
    }
    return data;
  }

  /* ── 🌓 다크/라이트 모드 토글 ─────────────────────────────────────────
     저장된 선택(localStorage biseotalk_theme)은 theme.js 가 첫 페인트 전에 적용한다.
     기본값은 다크 — 버튼의 aria-pressed 로 현재 다크 모드 여부를 알린다. */
  function currentTheme() {
    return document.documentElement.dataset.theme === 'light' ? 'light' : 'dark';
  }
  function syncThemeButtons() {
    const dark = currentTheme() === 'dark';
    const icon = dark ? '☀️' : '🌙';
    const text = dark ? tr('라이트') : tr('다크');
    const action = dark ? tr('라이트 모드로 전환') : tr('다크 모드로 전환');
    for (const sel of ['#btn-theme-landing', '#btn-theme-room']) {
      const btn = $(sel);
      if (!btn) continue;
      btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
      btn.setAttribute('title', action);
      const ic = btn.querySelector('.theme-toggle-icon');
      if (ic) ic.textContent = icon;
      const tx = btn.querySelector('.theme-toggle-text');
      if (tx) tx.textContent = text;
    }
  }
  function applyTheme(theme, opts) {
    const t = theme === 'light' ? 'light' : 'dark';
    document.documentElement.dataset.theme = t;
    document.documentElement.style.colorScheme = t;
    if (!opts || opts.persist !== false) {
      try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* ignore */ }
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'light' ? '#EEF1F8' : '#07080F');
    syncThemeButtons();
  }
  function toggleTheme() {
    applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
  }

  /* 모바일 입력창 하단 고정 — visualViewport 높이를 --app-h 로 반영 (키보드·제스처 바 대응) */
  function syncAppHeight() {
    try {
      const vv = window.visualViewport;
      const h = vv && vv.height ? vv.height : window.innerHeight;
      if (h > 0) document.documentElement.style.setProperty('--app-h', Math.round(h) + 'px');
    } catch (e) { /* ignore */ }
  }

  /* ── 화면 전환 ────────────────────────────────────────────────────── */
  function showView(name) {
    const l = $('#view-landing'), j = $('#view-join'), r = $('#view-room');
    if (l) l.hidden = name !== 'landing';
    if (j) j.hidden = name !== 'join';
    if (r) r.hidden = name !== 'room';
    document.body.dataset.view = name;
    if (name === 'landing') playLivePreview(); else stopLivePreview();
    try { window.scrollTo(0, 0); } catch (e) { /* ignore */ }
  }

  /* ── 🌌 랜딩 라이브 단톡방 미리보기 데모 ─────────────────────────────
     순수 프런트엔드 UI 연출 (실제 방/메시지 데이터 아님) — 성환님 → 피클 → 뮤즈 → 제미나이
     prefers-reduced-motion: reduce 이면 애니메이션 없이 완성된 화면을 정적으로 표시 */
  let lpTimers = [];
  function stopLivePreview() {
    for (const t of lpTimers) clearTimeout(t);
    lpTimers = [];
  }
  function playLivePreview() {
    const box = $('#live-preview');
    if (!box) return;
    stopLivePreview();
    const steps = Array.from(box.querySelectorAll('[data-lp-step]'));
    if (!steps.length) return;
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const clearSteps = () => {
      box.classList.remove('lp-complete');
      for (const s of steps) s.classList.remove('is-on', 'is-typing', 'is-done');
    };
    if (reduce) {
      box.classList.remove('lp-animate');
      for (const s of steps) s.classList.add('is-on', 'is-typing', 'is-done');
      box.classList.add('lp-complete');
      return;
    }
    const run = () => {
      clearSteps();
      box.classList.add('lp-animate');
      const at = (ms, fn) => { lpTimers.push(setTimeout(fn, ms)); };
      at(220, () => steps[0] && steps[0].classList.add('is-on'));
      at(850, () => steps[1] && steps[1].classList.add('is-on', 'is-typing'));
      at(1850, () => steps[1] && steps[1].classList.add('is-done'));
      at(2400, () => steps[2] && steps[2].classList.add('is-on', 'is-typing'));
      at(3400, () => steps[2] && steps[2].classList.add('is-done'));
      at(3950, () => steps[3] && steps[3].classList.add('is-on', 'is-typing'));
      at(5150, () => { if (steps[3]) steps[3].classList.add('is-done'); box.classList.add('lp-complete'); });
      at(10500, run);
    };
    run();
  }

  /* ══════════════════════════════════════════════════════════════════
     랜딩 (이름 + 템플릿 + 방 만들기)
     ══════════════════════════════════════════════════════════════════ */
  function showLanding() { showView('landing'); renderMyRooms(); renderAuthSlot(); renderMyWebhookEntry(); }
  function showLandingError(msg) {
    const box = $('#landing-error');
    if (!box) return;
    box.textContent = msg;
    box.hidden = !msg;
  }
  function renderTemplateGrid() {
    const grid = $('#template-grid');
    if (!grid) return;
    clear(grid);
    for (const t of S.templates) {
      const selected = t.id === S.selectedTemplate;
      grid.append(el('button', {
        class: 'template-card' + (selected ? ' selected' : ''),
        type: 'button', role: 'radio', 'aria-checked': selected ? 'true' : 'false',
        'data-template': t.id, onClick: () => selectTemplate(t.id),
      },
        el('span', { class: 'template-check', 'aria-hidden': 'true' }, '✓'),
        el('span', { class: 'template-emoji', 'aria-hidden': 'true' }, t.emoji),
        el('span', { class: 'template-name', text: tplL10n(t).name }),
        el('span', { class: 'template-tag', text: tplL10n(t).tagline })
      ));
    }
    renderTemplateGuide();
  }
  function selectTemplate(id) {
    S.selectedTemplate = id;
    for (const c of document.querySelectorAll('#template-grid .template-card')) {
      const on = c.getAttribute('data-template') === id;
      c.classList.toggle('selected', on);
      c.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    renderTemplateGuide();
    const tpl = S.templates.find((t) => t.id === id);
    const titleInput = $('#landing-title');
    if (tpl && titleInput) titleInput.placeholder = tr('비워 두면 "{t}"(으)로 만들어져요', { t: tplL10n(tpl).defaultTitle });
  }
  function renderTemplateGuide() {
    const g = $('#template-guide');
    const tpl = S.templates.find((t) => t.id === S.selectedTemplate);
    if (!g) return;
    if (!tpl) { g.hidden = true; return; }
    clear(g);
    const lt = tplL10n(tpl);
    g.append(el('p', { class: 'tg-text', text: lt.guide }));
    g.append(el('div', { class: 'tg-roles' },
      el('span', { class: 'tg-label', text: tr('역할 예시') }),
      lt.roles.map((r) => el('span', { class: 'role-chip', text: r }))
    ));
    g.hidden = false;
  }
  async function createRoom() {
    showLandingError('');
    const nameInput = $('#landing-name');
    const name = nameInput.value.trim();
    if (!name) {
      showLandingError(tr('이름을 먼저 적어 주세요. (예: 성환)'));
      nameInput.focus();
      return;
    }
    const btn = $('#btn-create');
    const oldLabel = btn.textContent;
    btn.disabled = true;
    btn.textContent = tr('방을 만드는 중…');
    try {
      let sendTitle = $('#landing-title').value.trim();
      if (!sendTitle && isEn()) {
        const lt = tplL10n(S.templates.find((x) => x.id === (S.selectedTemplate || 'free')));
        if (lt && lt.defaultTitle) sendTitle = lt.defaultTitle;
      }
      const data = await api('/api/rooms', {
        method: 'POST', auth: false,
        body: { name, template: S.selectedTemplate || 'free', title: sendTitle, expiresDays: Number($('#landing-expires').value) },
      });
      storeOwner(data.room.id, data.ownerKey);
      storeMember(data.room.id, data.token, data.me);
      S.token = data.ownerKey;
      S.isOwner = true;
      S.room = null; S.messages = []; S.shares = []; S.shareLinks = {}; S.expandedSummaries = {}; S.todoOpen = null;
      applyState(data, { replaceMessages: true });
      btn.disabled = false; btn.textContent = oldLabel;
      enterRoomView();
      if (!S.loginUser) toast(tr('🔑 열쇠 백업: 로그인 없이 만든 방은 Google 로그인으로 자동 백업하거나 방 링크를 따로 저장해 두세요.'));
    } catch (e) {
      btn.disabled = false; btn.textContent = oldLabel;
      showLandingError(e.message || tr('방을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.'));
    }
  }

  /* ══════════════════════════════════════════════════════════════════
     초대 링크 입장
     ══════════════════════════════════════════════════════════════════ */
  function showJoinError(msg) {
    const box = $('#join-error');
    if (!box) return;
    box.textContent = msg || '';
    box.hidden = !msg;
  }
  function showJoinInvalid(msg) {
    const form = $('#join-form'), inv = $('#join-invalid');
    if (form) form.hidden = true;
    if (inv) {
      inv.hidden = false;
      const p = inv.querySelector('.join-invalid-text');
      if (p && msg) p.textContent = msg;
    }
  }
  async function showJoin(roomId, invite) {
    showView('join');
    S.join = { roomId, invite };
    const info = $('#join-info');
    clear(info);
    info.append(el('div', { class: 'join-emoji' }, '💬'));
    info.append(el('p', { class: 'join-sub', text: tr('초대를 확인하는 중…') }));
    $('#join-form').hidden = true;
    $('#join-invalid').hidden = true;
    showJoinError('');
    try {
      const data = await api('/api/invite/' + encodeURIComponent(roomId) + '?invite=' + encodeURIComponent(invite), { auth: false });
      clear(info);
      if (!data.valid) {
        info.append(el('div', { class: 'join-emoji' }, '🔒'));
        info.append(el('p', { class: 'join-sub', text: tr('초대 확인') }));
        showJoinInvalid(tr('이 초대 링크는 더 이상 쓸 수 없어요.\n방장에게 새 초대 링크를 받아 주세요.'));
        return;
      }
      info.append(el('div', { class: 'join-emoji' }, data.room.emoji || '💬'));
      info.append(el('p', { class: 'join-sub', text: tr('{name}님이 초대했어요', { name: data.room.hostName }) }));
      info.append(el('h1', { class: 'join-title', text: data.room.title }));
      const joinTplName = (isEn() && TPL_EN[data.room.template]) ? TPL_EN[data.room.template].name : data.room.templateName;
      info.append(el('span', { class: 'join-meta', text: joinTplName + ' · ' + tr('멤버 {n}명', { n: data.room.memberCount }) }));
      $('#join-form').hidden = false;
      const nameInput = $('#join-name');
      nameInput.value = '';
      setTimeout(() => { try { nameInput.focus(); } catch (e) { /* ignore */ } }, 60);
    } catch (e) {
      clear(info);
      info.append(el('div', { class: 'join-emoji' }, '🔒'));
      showJoinInvalid(e.status === 404 ? tr('방을 찾을 수 없어요.\n링크를 다시 확인해 주세요.') : null);
    }
  }
  async function joinRoom() {
    if (!S.join) return;
    showJoinError('');
    const nameInput = $('#join-name');
    const name = nameInput.value.trim();
    if (!name) { showJoinError(tr('이름을 적어 주세요. (예: 민수)')); nameInput.focus(); return; }
    const btn = $('#btn-join');
    const oldLabel = btn.textContent;
    btn.disabled = true; btn.textContent = tr('들어가는 중…');
    try {
      const data = await api('/api/rooms/' + encodeURIComponent(S.join.roomId) + '/join', {
        method: 'POST', auth: false, body: { name, invite: S.join.invite },
      });
      storeMember(S.join.roomId, data.token, data.me);
      S.token = data.token; S.isOwner = false;
      S.room = null; S.messages = [];
      applyState(data, { replaceMessages: true });
      btn.disabled = false; btn.textContent = oldLabel;
      enterRoomView();
    } catch (e) {
      btn.disabled = false; btn.textContent = oldLabel;
      if (e.code === 'invalid_invite') { showJoinInvalid(e.message); } else { showJoinError(e.message || tr('입장하지 못했어요.')); }
    }
  }

  /* ══════════════════════════════════════════════════════════════════
     방 화면
     ══════════════════════════════════════════════════════════════════ */
  function providerShort(p) {
    if (p === 'manual') return tr('복붙 중계');
    if (p === 'external') return tr('외부 비서');
    if (p === 'default') return tr('맛보기 AI');
    const f = S.providers.find((x) => x.id === p);
    return f ? f.short : String(p || 'AI');
  }
  function providerClass(p) { return ['gemini', 'openai', 'claude', 'external', 'default'].includes(p) ? p : 'manual'; }
  function providerGlyph(p) {
    if (p === 'gemini') return '✦';
    if (p === 'openai') return '◎';
    if (p === 'claude') return '✳';
    if (p === 'external') return '🔌';
    if (p === 'default') return '🎁';
    return '↗';
  }
  /* 외부 비서(피클·뮤즈·클로드·기타) 프리셋 */
  const EXT_PRESETS = [
    { id: 'pickle', emoji: '🥒', name: '피클', sub: '피클 앱', defaultName: '피클', en: { name: 'Pickle', sub: 'Pickle app', defaultName: 'Pickle' } },
    { id: 'muse', emoji: '✨', name: '뮤즈', sub: '뮤즈 앱', defaultName: '뮤즈', en: { name: 'Muse', sub: 'Muse app', defaultName: 'Muse' } },
    { id: 'claude', emoji: '🧠', name: '클로드', sub: 'MCP 연결', defaultName: '클로드', en: { name: 'Claude', sub: 'MCP connection', defaultName: 'Claude' } },
    { id: 'custom', emoji: '🤖', name: '기타 비서', sub: '직접 연결', defaultName: '외부 비서', en: { name: 'Other assistant', sub: 'Connect directly', defaultName: 'External assistant' } },
  ];
  function extPreset(id) {
    const p = EXT_PRESETS.find((x) => x.id === id) || EXT_PRESETS[3];
    return isEn() ? Object.assign({}, p, p.en) : p;
  }

  /* ══════════════════════════════════════════════════════════════════
     🚀 초보자 원클릭 연결 (2027-01-03) — Claude · Gemini CLI · Codex CLI
     · 복사 한 번 → 붙여넣기 한 번이면 끝. 기술 용어는 접히는 [개발자용 상세 보기] 안에만 둔다.
     · 실제 방 열쇠(b_…)는 모달에서 발급 직후에만 명령에 담기고, 공개 가이드에는 절대 넣지 않는다.
     ══════════════════════════════════════════════════════════════════ */
  const EASY_TOOLS = [
    { id: 'claude', emoji: '🧠', name: 'Claude', sub: 'Claude Code · Claude 앱', preset: 'claude', defaultName: '클로드' },
    { id: 'gemini', emoji: '✨', name: 'Gemini CLI', sub: '터미널에서 gemini', preset: 'custom', defaultName: '제미나이' },
    { id: 'codex', emoji: '💻', name: 'Codex CLI', sub: '터미널에서 codex', preset: 'custom', defaultName: '코덱스' },
  ];
  const EASY_ENDPOINT_DEFAULT = 'https://biseotalk.com/api/mcp';
  function easyToolMeta(id) { return EASY_TOOLS.find((t) => t.id === id) || EASY_TOOLS[0]; }
  /** 그대로 터미널에 붙여 넣을 한 줄 명령 (token 이 없으면 b_... 자리표시자) */
  function easyCommandText(toolId, endpoint, token) {
    const ep = endpoint || EASY_ENDPOINT_DEFAULT;
    const tk = token || 'b_...';
    if (toolId === 'gemini') return 'gemini mcp add -s user --transport http biseotalk ' + ep + ' --header "Authorization: Bearer ' + tk + '"';
    if (toolId === 'codex') {
      const raw = 'node -e "const fs=require(\'fs\'),os=require(\'os\'),p=os.homedir()+\'/.codex/config.toml\';fs.mkdirSync(os.homedir()+\'/.codex\',{recursive:true});let s=fs.existsSync(p)?fs.readFileSync(p,\'utf8\'):\'\';s=s.replace(/\\[mcp_servers\\.biseotalk\\][^\\[]*/g,\'\').trimEnd();const q=String.fromCharCode(34);fs.writeFileSync(p,(s?s+\'\\n\\n\':\'\')+\'[mcp_servers.biseotalk]\\nurl = \'+q+\'__EP__\'+q+\'\\nhttp_headers = { \'+q+\'Authorization\'+q+\' = \'+q+\'Bearer __TK__\'+q+\' }\\n\')"';
      return raw.split('__EP__').join(ep).split('__TK__').join(tk);
    }
    return 'claude mcp add --transport http biseotalk ' + ep + ' --header "Authorization: Bearer ' + tk + '"';
  }
  /** 개발자용 상세 보기 — 도구별 설정 파일 예시 (JSON/TOML) */
  function easyDevConfigText(toolId, endpoint, token) {
    const ep = endpoint || EASY_ENDPOINT_DEFAULT;
    const tk = token || 'b_...';
    if (toolId === 'gemini') {
      return '{\n  "mcpServers": {\n    "biseotalk": {\n      "httpUrl": "' + ep + '",\n      "headers": { "Authorization": "Bearer ' + tk + '" }\n    }\n  }\n}';
    }
    if (toolId === 'codex') {
      return '[mcp_servers.biseotalk]\nurl = "' + ep + '"\nhttp_headers = { "Authorization" = "Bearer ' + tk + '" }';
    }
    return '{\n  "mcpServers": {\n    "biseotalk": {\n      "type": "http",\n      "url": "' + ep + '",\n      "headers": { "Authorization": "Bearer ' + tk + '" }\n    }\n  }\n}';
  }
  function fmtAgo(ts) {
    if (!ts) return tr('아직 없음');
    const diff = Math.max(0, Date.now() - ts);
    if (diff < 60 * 1000) return tr('방금 전');
    if (diff < 60 * 60 * 1000) return tr('{n}분 전', { n: Math.floor(diff / 60000) });
    if (diff < 24 * 60 * 60 * 1000) return tr('{n}시간 전', { n: Math.floor(diff / 3600000) });
    return tr('{n}일 전', { n: Math.floor(diff / 86400000) });
  }
  /* ── 2027-01-01 A+B: 비서 응답 상태 배지 (⚡ 즉시 응답 / ⏱ 주기 확인 / 🛠️ 작업 중 / ✅ 완료) ── */
  function seenAgoLabel(ts) {
    if (!ts) return '';
    const diff = Math.max(0, Date.now() - ts);
    if (diff < 60 * 1000) return tr('방금 확인');
    if (diff < 60 * 60 * 1000) return tr('{n}분 전 확인', { n: Math.floor(diff / 60000) });
    if (diff < 24 * 60 * 60 * 1000) return tr('{n}시간 전 확인', { n: Math.floor(diff / 3600000) });
    return tr('{n}일 전 확인', { n: Math.floor(diff / 86400000) });
  }
  function latestBotMessage(authorId) {
    for (let i = S.messages.length - 1; i >= 0; i--) {
      const m = S.messages[i];
      if (m && m.authorType === 'ai' && m.authorId === authorId) return m;
    }
    return null;
  }
  function botActivityOf(authorId) {
    const m = latestBotMessage(authorId);
    if (!m) return null;
    const b = String(m.body || '');
    if (b.includes('[작업 중')) return { cls: 'working', text: tr('🛠️ 작업 중') };
    if (b.includes('[완료')) return { cls: 'done', text: tr('✅ 완료') };
    return null;
  }
  function activityPillNode(authorId) {
    const act = botActivityOf(authorId);
    if (!act) return null;
    return el('span', { class: 'activity-pill activity-' + act.cls, 'data-activity': act.cls, text: act.text });
  }
  function respBadgeNode(entity, isExternal) {
    if (isExternal) {
      const seen = entity.lastSeenAt ? seenAgoLabel(entity.lastSeenAt) : '';
      return el('span', { class: 'resp-mode' },
        el('span', { class: 'resp-badge resp-poll', 'data-resp': 'poll', title: tr('외부 비서는 연결된 주기에 따라 방을 확인해요'), text: tr('⏱ 주기 확인') }),
        seen ? el('span', { class: 'resp-seen', title: tr('마지막으로 방을 확인한 시각'), text: '· ' + seen }) : null
      );
    }
    return el('span', { class: 'resp-mode' },
      el('span', { class: 'resp-badge resp-fast', 'data-resp': 'instant', title: tr('질문하면 바로 답해요'), text: tr('⚡ 즉시 응답') })
    );
  }
  function onlineCount() { return S.onlineIds.size; }
  function leadAssistant() {
    if (!S.room || !S.room.teamLeadId) return null;
    return S.assistants.find((a) => a.id === S.room.teamLeadId) || null;
  }
  function inviteUrl() {
    if (!S.room || !S.room.inviteCode) return '';
    return location.origin + '/?room=' + encodeURIComponent(S.room.id) + '&invite=' + encodeURIComponent(S.room.inviteCode);
  }

  function applyState(data, opts) {
    if (data.room) {
      const prevInvite = S.room && S.room.inviteCode;
      const next = Object.assign({}, S.room || {}, data.room);
      if (!next.inviteCode && prevInvite) next.inviteCode = prevInvite;
      S.room = next;
    }
    if (data.me) S.me = data.me;
    if (Array.isArray(data.members)) S.members = data.members;
    if (Array.isArray(data.assistants)) S.assistants = data.assistants;
    if (Array.isArray(data.externalBots)) S.externalBots = data.externalBots;
    if (Array.isArray(data.todos)) S.todos = data.todos;
    if (Array.isArray(data.shares)) {
      S.shares = data.shares;
      for (const sh of data.shares) { if (sh && sh.messageId && sh.url) S.shareLinks[sh.messageId] = sh.url; }
    }
    if (Array.isArray(data.messages)) {
      if (opts && opts.replaceMessages) { S.messages = data.messages; S.todoOpen = null; S.expandedSummaries = {}; }
      else if (!S.messages.length) S.messages = data.messages;
    }
    if (S.room) renderAllRoom();
  }
  function applyMeetingState(m) {
    if (!m) return;
    S.meetingSummarizing = !!m.summarizing;
    if (S.room) {
      S.room.meetingActive = !!m.active;
      S.room.meetingStartedAt = m.startedAt || null;
      S.room.meetingStartedBy = m.startedBy || null;
      if (m.autoReply !== undefined) S.room.meetingAutoReply = !!m.autoReply;
    }
    renderMeetingBar();
  }
  function mergeRoomUpdate(roomUpdate) {
    const prevInvite = S.room && S.room.inviteCode;
    S.room = Object.assign({}, S.room || {}, roomUpdate);
    if (!S.room.inviteCode && prevInvite) S.room.inviteCode = prevInvite;
  }

  function enterRoomView() {
    stopVoice();
    showView('room');
    resetDeliveryPanelForRoom();
    renderAllRoom();
    if (S.room) {
      if (S.isOwner && S.token.startsWith('o_')) {
        history.replaceState(null, '', '/?room=' + encodeURIComponent(S.room.id) + '&k=' + encodeURIComponent(S.token));
      } else {
        history.replaceState(null, '', '/?room=' + encodeURIComponent(S.room.id));
      }
      document.title = S.room.title + ' · ' + tr('비서톡');
      rememberCurrentRoom();
      connectWS();
      maybeAutoSubscribePush();
      loadDeliveryLogs();
      requestAnimationFrame(() => scrollToBottom(true));
    }
  }
  function renderAllRoom() {
    renderHeader();
    renderMeetingBar();
    renderTodoBoard();
    renderGuide();
    renderAssistants();
    renderMessages();
    renderSidebar();
    renderDeliveryPanel();
    updateLeadBar();
    if (S.modal && S.modal.type === 'settings') renderSettingsModal();
  }

  function renderHeader() {
    if (!S.room) return;
    const tpl = tplL10n(S.room.templateInfo) || { emoji: '💬', name: '' };
    $('#room-emoji').textContent = tpl.emoji;
    $('#room-title').textContent = S.room.title;
    $('#room-template-name').textContent = tpl.name;
    $('#room-online').textContent = tr('멤버 {m}명 · 온라인 {o}명', { m: S.members.length, o: onlineCount() });
    document.title = S.room.title + ' · ' + tr('비서톡');
    syncRoomMetaToMyRooms();
  }

  function renderGuide() {
    const strip = $('#guide-strip');
    if (!strip || !S.room) return;
    const tpl = tplL10n(S.room.templateInfo);
    clear(strip);
    if (!tpl || !tpl.roles || !tpl.roles.length) { strip.hidden = true; return; }
    strip.append(el('span', { class: 'guide-label', text: tr('{emoji} {name} 역할 예시', { emoji: tpl.emoji, name: tpl.name }) }));
    for (const role of tpl.roles) {
      strip.append(el('button', {
        class: 'guide-chip', type: 'button', title: tr('{role} 역할로 AI 초대하기', { role: role }),
        onClick: () => openAiModal(role),
      }, role));
    }
    strip.append(el('span', { class: 'guide-tip', text: tr('역할을 누르면 그 역할로 AI를 불러와요') }));
    strip.hidden = false;
  }

  function renderAssistants() {
    const strip = $('#assistant-strip');
    if (!strip) return;
    clear(strip);
    const extBots = S.externalBots || [];
    if (!S.assistants.length && !extBots.length) { strip.hidden = true; return; }
    for (const a of S.assistants) {
      strip.append(el('button', {
        class: 'assistant-chip', type: 'button', title: tr('@{name} 부르기', { name: a.name }), 'data-assistant': a.name,
        onClick: () => insertMention(a.name),
      },
        el('span', { class: 'chip-avatar provider-' + providerClass(a.provider) }, providerGlyph(a.provider)),
        el('span', { text: a.name }),
        a.isTeamLead ? el('span', { class: 'chip-crown' }, '👑') : null,
        respBadgeNode(a, false),
        activityPillNode(a.id)
      ));
    }
    for (const b of extBots) {
      const meta = extPreset(b.preset);
      strip.append(el('button', {
        class: 'assistant-chip ext-assistant-chip' + (b.enabled ? '' : ' paused'), type: 'button', title: tr('@{name} 부르기', { name: b.name }), 'data-ext-bot': b.name,
        onClick: () => insertMention(b.name),
      },
        el('span', { class: 'chip-avatar provider-external' }, meta.emoji),
        el('span', { text: b.name }),
        respBadgeNode(b, true),
        activityPillNode(b.id)
      ));
    }
    strip.hidden = false;
  }

  function updateLeadBar() {
    const bar = $('#lead-bar');
    if (!bar) return;
    const lead = leadAssistant();
    const show = !!(lead && lead.connected);
    bar.hidden = !show;
    const note = bar.querySelector('.lead-bar-note');
    if (note && lead) note.textContent = tr('👑 {name} 팀장이 다른 비서들 의견을 모아 결론을 써요', { name: lead.name });
  }

  /* ── v3: 자동 회의 모드 (회의 시작/종료 · 슬림 배너) ─────────────── */
  function renderMeetingBar() {
    const bar = $('#meeting-bar');
    if (!bar || !S.room) return;
    clear(bar);
    const active = !!S.room.meetingActive;
    if (!active) {
      if (!S.isOwner) { bar.hidden = true; bar.className = 'meeting-bar'; return; }
      bar.hidden = false;
      bar.className = 'meeting-bar meeting-idle';
      const startBtn = el('button', {
        class: 'btn-meeting btn-meeting-start', id: 'btn-meeting-start', type: 'button',
        title: tr('회의를 시작하면 보스 발언에 AI가 자동으로 답하고, 끝내면 회의록을 정리해요'),
        onClick: () => { const b = $('#btn-meeting-start'); if (b) b.disabled = true; startMeeting(); },
      }, tr('🟢 회의 시작'));
      bar.append(startBtn, el('span', { class: 'meeting-hint', text: tr('회의를 시작하면 보스 발언에 AI가 자동으로 답하고, 끝내면 회의록을 정리해요') }));
      return;
    }
    bar.hidden = false;
    bar.className = 'meeting-bar meeting-active';
    const summarizing = !!S.meetingSummarizing;
    bar.append(el('span', { class: 'meeting-live', id: 'meeting-status', text: summarizing ? tr('📋 회의록 정리 중…') : tr('🟢 회의 진행 중 · 보스 발언 시 AI 자동 집중') }));
    if (S.isOwner) {
      const autoOn = S.room.meetingAutoReply !== false;
      bar.append(el('button', {
        class: 'meeting-auto-toggle' + (autoOn ? ' on' : ''), id: 'btn-meeting-auto', type: 'button', role: 'switch',
        'aria-checked': autoOn ? 'true' : 'false', title: tr('회의 중 방장 발언에 AI 자동 호출'),
        onClick: toggleMeetingAuto,
      }, tr('🤖 자동 호출 ') + (autoOn ? 'ON' : 'OFF')));
      bar.append(el('button', {
        class: 'btn-meeting btn-meeting-end', id: 'btn-meeting-end', type: 'button', disabled: summarizing,
        title: tr('회의를 끝내고 회의록을 만들어요'), onClick: endMeeting,
      }, summarizing ? tr('📋 정리 중…') : tr('⏹ 회의 종료')));
    } else {
      bar.append(el('span', { class: 'meeting-member-note', text: summarizing ? tr('회의록 정리 중') : tr('방장이 진행 중') }));
    }
  }
  async function startMeeting() {
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/meeting/start', { method: 'POST', body: {} });
      if (res.meeting) applyMeetingState(res.meeting);
      if (res.message) addMessage(res.message);
      toast(res.alreadyActive ? tr('이미 회의가 진행 중이에요.') : tr('🟢 회의를 시작했어요. 이제 말하면 연결된 AI가 자동으로 답해요.'));
    } catch (e) {
      toast(e.message || tr('회의를 시작하지 못했어요.'));
      renderMeetingBar();
    }
  }
  async function endMeeting() {
    const btn = $('#btn-meeting-end');
    if (btn) btn.disabled = true;
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/meeting/end', { method: 'POST', body: {} });
      if (res.meeting) applyMeetingState(res.meeting);
      toast(tr('⏹ 회의를 종료했어요. 회의록을 정리하고 있어요.'));
    } catch (e) {
      toast(e.message || tr('회의를 종료하지 못했어요.'));
      renderMeetingBar();
    }
  }
  async function toggleMeetingAuto() {
    const next = S.room.meetingAutoReply === false;
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id), { method: 'PATCH', body: { meetingAutoReply: next } });
      applyState(res);
      toast(next ? tr('회의 중 AI 자동 호출을 켰어요.') : tr('회의 중 AI 자동 호출을 껐어요.'));
    } catch (e) { toast(e.message || tr('바꾸지 못했어요.')); }
  }

  /* ── v5 P1: 할 일 보드 (상단 고정 · 추가/완료 체크/담당자/기한/편집) ── */
  function todoCounts() {
    const total = S.todos.length;
    const done = S.todos.filter((t) => t.done).length;
    return { total, done, open: total - done };
  }
  function setTodosFromRes(res) {
    if (res && Array.isArray(res.todos)) S.todos = res.todos;
  }
  async function addTodoFromForm() {
    const titleEl = $('#todo-title-input');
    const assigneeEl = $('#todo-assignee-input');
    const dueEl = $('#todo-due-input');
    if (!titleEl) return;
    const title = titleEl.value.trim();
    if (!title) { toast(tr('할 일 내용을 적어 주세요.')); try { titleEl.focus(); } catch (e) { /* ignore */ } return; }
    const body = { title, assignee: assigneeEl ? assigneeEl.value.trim() : '', dueDate: dueEl ? dueEl.value : '' };
    const btn = $('#todo-add-save');
    if (btn) { btn.disabled = true; btn.textContent = tr('추가하는 중…'); }
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/todos', { method: 'POST', body });
      setTodosFromRes(res);
      S.todoAdding = false;
      S.todoOpen = true;
      writeTodoOpenPref(true);
      renderTodoBoard();
      toast(tr('✅ 할 일을 추가했어요.'));
    } catch (e) {
      toast(e.message || tr('할 일을 추가하지 못했어요.'));
      if (btn) { btn.disabled = false; btn.textContent = tr('추가'); }
    }
  }
  async function patchTodo(id, body, opts) {
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/todos/' + encodeURIComponent(id), { method: 'PATCH', body });
      setTodosFromRes(res);
      if (!(opts && opts.keepEditing)) S.todoEditing = null;
      renderTodoBoard();
      if (opts && opts.toast) toast(opts.toast);
    } catch (e) { toast(e.message || tr('할 일을 바꾸지 못했어요.')); renderTodoBoard(); }
  }
  async function deleteTodo(t) {
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/todos/' + encodeURIComponent(t.id), { method: 'DELETE' });
      setTodosFromRes(res);
      if (S.todoEditing === t.id) S.todoEditing = null;
      renderTodoBoard();
      toast(tr('할 일을 지웠어요.'));
    } catch (e) { toast(e.message || tr('할 일을 지우지 못했어요.')); }
  }
  function saveTodoEdit(id) {
    const titleEl = $('#todo-edit-title');
    const assigneeEl = $('#todo-edit-assignee');
    const dueEl = $('#todo-edit-due');
    if (!titleEl) return;
    const title = titleEl.value.trim();
    if (!title) { toast(tr('할 일 내용을 적어 주세요.')); try { titleEl.focus(); } catch (e) { /* ignore */ } return; }
    patchTodo(id, { title, assignee: assigneeEl ? assigneeEl.value.trim() : '', dueDate: dueEl ? dueEl.value : '' }, { toast: tr('✅ 할 일을 저장했어요.') });
  }
  function bindTodoEnter(input, fn) {
    if (!input) return;
    input.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); fn(); }
      if (ev.key === 'Escape') { ev.preventDefault(); S.todoAdding = false; S.todoEditing = null; renderTodoBoard(); }
    });
  }
  function todoRow(t) {
    if (S.todoEditing === t.id) {
      const titleEl = el('input', { class: 'input todo-input todo-edit-title', id: 'todo-edit-title', type: 'text', maxlength: '120', autocomplete: 'off', value: t.title, 'aria-label': tr('할 일 내용') });
      const assigneeEl = el('input', { class: 'input todo-input todo-edit-assignee', id: 'todo-edit-assignee', type: 'text', maxlength: '20', autocomplete: 'off', value: t.assignee || '', placeholder: tr('담당자'), 'aria-label': tr('담당자') });
      const dueEl = el('input', { class: 'input todo-input todo-edit-due', id: 'todo-edit-due', type: 'date', value: t.dueDate || '', 'aria-label': tr('기한') });
      const saveBtn = el('button', { class: 'btn btn-primary btn-xs', id: 'todo-edit-save', type: 'button', onClick: () => saveTodoEdit(t.id) }, tr('저장'));
      const cancelBtn = el('button', { class: 'btn btn-ghost btn-xs', id: 'todo-edit-cancel', type: 'button', onClick: () => { S.todoEditing = null; renderTodoBoard(); } }, tr('취소'));
      bindTodoEnter(titleEl, () => saveTodoEdit(t.id));
      bindTodoEnter(assigneeEl, () => saveTodoEdit(t.id));
      return el('div', { class: 'todo-item todo-editing', 'data-todo-id': t.id },
        el('div', { class: 'todo-edit-row' }, titleEl),
        el('div', { class: 'todo-edit-row todo-edit-meta' }, assigneeEl, dueEl),
        el('div', { class: 'todo-edit-actions' }, cancelBtn, saveBtn)
      );
    }
    const check = el('input', { class: 'todo-check', id: 'todo-check-' + t.id, type: 'checkbox', 'data-todo-id': t.id, 'aria-label': tr('{title} 완료 체크', { title: t.title }) });
    check.checked = !!t.done;
    check.addEventListener('change', () => patchTodo(t.id, { done: check.checked }));
    const meta = [];
    if (t.assignee) meta.push(el('span', { class: 'todo-meta-chip todo-assignee', text: '👤 ' + t.assignee }));
    if (t.dueDate) meta.push(el('span', { class: 'todo-meta-chip todo-due', text: '📅 ' + t.dueDate }));
    if (t.done) meta.push(el('span', { class: 'todo-meta-chip todo-done-chip', text: tr('✓ 완료') }));
    return el('div', { class: 'todo-item' + (t.done ? ' done' : ''), 'data-todo-id': t.id },
      el('label', { class: 'todo-check-wrap' }, check),
      el('div', { class: 'todo-main' },
        el('div', { class: 'todo-title', text: t.title }),
        meta.length ? el('div', { class: 'todo-meta' }, meta) : null
      ),
      el('div', { class: 'todo-item-actions' },
        el('button', { class: 'mini-btn todo-edit-btn', id: 'todo-edit-' + t.id, type: 'button', title: tr('할 일 수정'), 'aria-label': tr('{title} 수정', { title: t.title }), onClick: () => { S.todoEditing = t.id; S.todoAdding = false; renderTodoBoard(); try { const i = $('#todo-edit-title'); if (i) i.focus(); } catch (e) { /* ignore */ } } }, '✏️'),
        el('button', { class: 'mini-btn todo-del-btn', id: 'todo-del-' + t.id, type: 'button', title: tr('할 일 삭제'), 'aria-label': tr('{title} 삭제', { title: t.title }), onClick: () => deleteTodo(t) }, '✕')
      )
    );
  }
  function todoAddForm() {
    const titleEl = el('input', { class: 'input todo-input', id: 'todo-title-input', type: 'text', maxlength: '120', autocomplete: 'off', placeholder: tr('할 일 (예: 견적서 보내기)'), 'aria-label': tr('새 할 일 내용') });
    const assigneeEl = el('input', { class: 'input todo-input', id: 'todo-assignee-input', type: 'text', maxlength: '20', autocomplete: 'off', placeholder: tr('담당자 (예: 성환)'), 'aria-label': tr('새 할 일 담당자') });
    const dueEl = el('input', { class: 'input todo-input', id: 'todo-due-input', type: 'date', 'aria-label': tr('새 할 일 기한') });
    const saveBtn = el('button', { class: 'btn btn-primary btn-xs', id: 'todo-add-save', type: 'button', onClick: addTodoFromForm }, tr('추가'));
    const cancelBtn = el('button', { class: 'btn btn-ghost btn-xs', id: 'todo-add-cancel', type: 'button', onClick: () => { S.todoAdding = false; renderTodoBoard(); } }, tr('취소'));
    bindTodoEnter(titleEl, addTodoFromForm);
    bindTodoEnter(assigneeEl, addTodoFromForm);
    return el('div', { class: 'todo-add-form', id: 'todo-add-form' },
      el('div', { class: 'todo-edit-row' }, titleEl),
      el('div', { class: 'todo-edit-row todo-edit-meta' }, assigneeEl, dueEl),
      el('div', { class: 'todo-edit-actions' }, cancelBtn, saveBtn)
    );
  }
  function readTodoOpenPref() {
    try { const v = localStorage.getItem(TODO_OPEN_KEY); if (v === '1') return true; if (v === '0') return false; } catch (e) { /* ignore */ }
    return null;
  }
  function writeTodoOpenPref(open) {
    try { localStorage.setItem(TODO_OPEN_KEY, open ? '1' : '0'); } catch (e) { /* ignore */ }
  }
  function renderTodoBoard() {
    const bar = $('#todo-board');
    if (!bar) return;
    if (!S.room) { bar.hidden = true; clear(bar); return; }
    clear(bar);
    const c = todoCounts();
    const mobile = isMobileViewport();
    const pref = readTodoOpenPref();
    let open;
    if (S.todoOpen !== null) open = !!S.todoOpen;
    else if (pref !== null) open = pref;
    else open = mobile ? !(c.total > 0) : c.total > 0;
    bar.hidden = false;
    bar.classList.toggle('open', open);
    const countText = !c.total
      ? tr('비어 있음')
      : (open ? (tr('완료 {done}/{total}', { done: c.done, total: c.total }) + (c.open ? tr(' · 남은 {n}', { n: c.open }) : '')) : tr('· 완료 {done}/{total}', { done: c.done, total: c.total }));
    bar.append(el('div', { class: 'todo-bar-head' },
      el('button', {
        class: 'todo-toggle', id: 'todo-toggle', type: 'button', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': 'todo-panel',
        title: tr('할 일 보드 접기/펼치기'),
        onClick: () => { S.todoOpen = !open; writeTodoOpenPref(S.todoOpen); renderTodoBoard(); },
      },
        el('span', { class: 'todo-bar-ico', 'aria-hidden': 'true' }, '✅'),
        el('span', { class: 'todo-bar-title', text: tr('할 일 보드') }),
        el('span', { class: 'todo-bar-count', id: 'todo-count', text: countText }),
        el('span', { class: 'todo-chev', 'aria-hidden': 'true', text: open ? '▴' : '▾' })
      ),
      el('button', {
        class: 'todo-add-toggle', id: 'todo-add-btn', type: 'button', title: tr('할 일 추가'),
        onClick: () => { S.todoOpen = true; writeTodoOpenPref(true); S.todoAdding = true; S.todoEditing = null; renderTodoBoard(); try { const i = $('#todo-title-input'); if (i) i.focus(); } catch (e) { /* ignore */ } },
      }, tr('＋ 할 일'))
    ));
    if (!open) {
      const first = S.todos.find((t) => !t.done);
      if (first) bar.append(el('div', { class: 'todo-compact', id: 'todo-compact', text: '• ' + first.title + (first.assignee ? ' · ' + first.assignee : '') + (first.dueDate ? ' · 📅 ' + first.dueDate : '') }));
      return;
    }
    const panel = el('div', { class: 'todo-panel', id: 'todo-panel' });
    if (!S.todos.length) panel.append(el('p', { class: 'todo-empty', id: 'todo-empty', text: tr('아직 할 일이 없어요. [＋ 할 일]로 첫 할 일을 추가해 보세요.') }));
    else {
      const list = el('div', { class: 'todo-list', id: 'todo-list' });
      for (const t of S.todos) list.append(todoRow(t));
      panel.append(list);
    }
    if (S.todoAdding) panel.append(todoAddForm());
    bar.append(panel);
  }
  async function importSummaryTodos(m) {
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/todos/import', { method: 'POST', body: { messageId: m.id } });
      setTodosFromRes(res);
      S.todoOpen = true;
      writeTodoOpenPref(true);
      renderTodoBoard();
      if (res.added > 0) toast(tr('✅ 할 일 보드에 {n}개 담았어요.', { n: res.added }) + (res.skipped ? tr(' (이미 있는 {n}개는 건너뜀)', { n: res.skipped }) : ''));
      else if (!res.items) toast(tr('회의록에서 담을 할 일 항목을 찾지 못했어요.'));
      else toast(tr('이미 할 일 보드에 있어요. ({n}개 건너뜀)', { n: res.skipped }));
    } catch (e) { toast(e.message || tr('할 일로 담지 못했어요.')); }
  }
  /* ── 2027-01-01 A+B: 읽기 전용 회의록 공유 카드 (방장 전용 · 열쇠·초대코드 없음) ── */
  async function shareSummary(m) {
    if (!S.isOwner || !S.room || !m) return;
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/messages/' + encodeURIComponent(m.id) + '/share', { method: 'POST', body: {} });
      const rel = res.share && res.share.url ? res.share.url : ('/s/' + (res.share && res.share.shareId));
      S.shareLinks[m.id] = rel;
      if (S.shares && Array.isArray(S.shares) && !S.shares.some((x) => x.shareId === res.share.shareId)) {
        S.shares.unshift({ shareId: res.share.shareId, messageId: m.id, roomTitle: res.share.roomTitle, createdAt: res.share.createdAt, url: rel });
      }
      const full = location.origin + rel;
      const copied = await copyText(full);
      toast(copied ? tr('🔗 공유 카드 링크를 만들고 복사했어요.') : tr('🔗 공유 카드 링크를 만들었어요: {url}', { url: full }));
      renderMessages();
      if (S.modal && S.modal.type === 'settings') renderSettingsModal();
    } catch (e) { toast(e.message || tr('공유 카드를 만들지 못했어요.')); }
  }
  async function revokeShare(sh) {
    if (!S.isOwner || !S.room || !sh) return;
    try {
      await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/shares/' + encodeURIComponent(sh.shareId), { method: 'DELETE' });
      S.shares = (S.shares || []).filter((x) => x.shareId !== sh.shareId);
      if (sh.messageId) delete S.shareLinks[sh.messageId];
      toast(tr('공유 카드를 취소했어요. 이제 그 링크는 열리지 않아요.'));
      renderMessages();
      if (S.modal && S.modal.type === 'settings') renderSettingsModal();
    } catch (e) { toast(e.message || tr('공유를 취소하지 못했어요.')); }
  }

  /* ── 2027-01-01 A+B: 회의록 결론 카드 상단 요약 ([결론 / 담당자 / 기한 / 다음 행동]) ── */
  function summarySectionKey(name) {
    const n = String(name || '').replace(/\s+/g, ' ').trim();
    if (!n) return '';
    if (/^(결론|요약|핵심\s*결론|최종\s*결론)$/.test(n)) return 'conclusion';
    if (/^(담당자|담당|배정)$/.test(n)) return 'assignee';
    if (/^(기한|마감|마감일|일정)$/.test(n)) return 'due';
    if (/^(다음\s*행동|할\s*일(\s*체크\s*리스트)?|해야\s*할\s*일|액션\s*아이템|action\s*items?|to\s*-?\s*do|todo)$/i.test(n)) return 'actions';
    return '';
  }
  function parseSummaryHighlights(body) {
    const out = { conclusion: [], assignee: [], due: [], actions: [] };
    const lines = String(body || '').split(/\r?\n/);
    let cur = '';
    const clean = (raw) => String(raw || '').replace(/^[-*•]\s*/, '').replace(/^\[\s*[xX✓✔]?\s*\]\s*/, '').replace(/^\d+[.)]\s*/, '').replace(/\*\*/g, '').replace(/__/g, '').trim();
    for (const raw of lines) {
      const line = raw.trim();
      if (!line) continue;
      let heading = null;
      const inline = /^(?:\*\*|#{1,6}\s+|__)?\s*[\[【]?\s*(결론|담당자|기한|다음\s*행동|할\s*일)\s*[\]】]?\s*(?:\*\*|__)?\s*[:：]?\s*(.*)$/.exec(line);
      if (inline) {
        const k = summarySectionKey(inline[1]);
        const rest = inline[2] || '';
        // "결론적으로 …" 같은 일반 문장은 제외: 내용이 있거나 제목 표기(**, #, [, :)가 있는 경우만
        const looksHeading = rest === '' || /^(\*\*|#{1,6}\s+|__|\[|【)/.test(line) || /^\[*\s*(결론|담당자|기한|다음\s*행동|할\s*일)\s*[\]*]?\s*[:：]/.test(line);
        if (k && looksHeading) { heading = { key: k, rest }; }
      }
      if (heading) {
        cur = heading.key;
        if (heading.rest) { const it = clean(heading.rest); if (it && out[cur].length < 6) out[cur].push(it.slice(0, 180)); }
        continue;
      }
      if (/^(#{1,6}\s+|\*\*[^*]+\*\*\s*$|__[^_]+__\s*$)/.test(line)) { cur = ''; continue; }
      if (!cur || out[cur].length >= 6) continue;
      if (!/^([-*•]\s+|\[\s*[xX✓✔]?\s*\]|\d+[.)]\s+)/.test(line)) continue;
      const it = clean(line);
      if (!it || /^[(（].*[)）]$/.test(it) || /YYYY[-./]MM[-./]DD/i.test(it)) continue;
      out[cur].push(it.slice(0, 180));
    }
    return out;
  }
  function summaryHighlightNodes(hl) {
    const nodes = [];
    const defs = [['conclusion', '🎯', '결론'], ['assignee', '👤', '담당자'], ['due', '📅', '기한'], ['actions', '✅', '다음 행동']];
    for (const [key, icon, label] of defs) {
      const items = hl && hl[key];
      if (!items || !items.length) continue;
      nodes.push(el('div', { class: 'summary-hl-sec summary-hl-' + key, 'data-highlight': key },
        el('span', { class: 'summary-hl-label', text: icon + ' ' + tr(label) }),
        el('ul', { class: 'summary-hl-list' }, items.slice(0, 4).map((t) => el('li', { text: t })))
      ));
    }
    return nodes;
  }

  /* ── v5 P1: 방 핵심 메모 (사이드바 보기 · 방장 편집 모달) ─────────── */
  function coreMemoText() { return String((S.room && S.room.coreMemo) || ''); }
  function openMemoModal() {
    if (!S.isOwner || !S.room) return;
    S.modal = { type: 'memo' };
    const ta = el('textarea', { class: 'input memo-textarea', id: 'memo-input', rows: '5', maxlength: '2000', placeholder: tr('예: 이 방의 목표, 지켜야 할 규칙, 주요 일정 — AI가 답할 때 항상 기억해요') });
    ta.value = coreMemoText();
    const cnt = el('span', { class: 'memo-count', id: 'memo-count', text: ta.value.length + ' / 2000' });
    ta.addEventListener('input', () => { cnt.textContent = ta.value.length + ' / 2000'; });
    const err = el('p', { class: 'form-error', id: 'memo-error', hidden: true });
    const saveBtn = el('button', { class: 'btn btn-primary', id: 'btn-memo-save', type: 'button' }, tr('저장'));
    saveBtn.addEventListener('click', async () => {
      err.hidden = true;
      saveBtn.disabled = true; saveBtn.textContent = tr('저장하는 중…');
      try {
        const res = await api('/api/rooms/' + encodeURIComponent(S.room.id), { method: 'PATCH', body: { coreMemo: ta.value } });
        applyState(res);
        closeModal();
        toast(tr('📌 핵심 메모를 저장했어요.'));
      } catch (e) {
        err.textContent = e.message || tr('저장하지 못했어요.');
        err.hidden = false;
        saveBtn.disabled = false; saveBtn.textContent = tr('저장');
      }
    });
    const modal = modalShell(tr('📌 방 핵심 메모'), tr('방의 목표·규칙처럼 AI가 답할 때 항상 기억할 핵심 맥락이에요 (방장만 편집 · 최대 2000자)'), () => el('div', { class: 'modal-body' },
      el('div', { class: 'field' }, ta),
      err,
      el('div', { class: 'memo-modal-foot' }, cnt,
        el('div', { class: 'modal-actions' },
          el('button', { class: 'btn btn-ghost', id: 'btn-memo-cancel', type: 'button', onClick: closeModal }, tr('취소')),
          saveBtn
        )
      )
    ));
    modal.setAttribute('id', 'memo-modal');
    setTimeout(() => { try { ta.focus(); } catch (e) { /* ignore */ } }, 60);
  }
  function coreMemoCard() {
    const memo = coreMemoText();
    const card = el('div', { class: 'side-card side-memo-card', id: 'core-memo-card' },
      el('div', { class: 'side-head' },
        el('h2', { text: tr('📌 핵심 메모') }),
        S.isOwner ? el('button', { class: 'btn btn-soft btn-xs', id: 'btn-edit-memo', type: 'button', title: tr('핵심 메모 편집'), onClick: openMemoModal }, tr('✏️ 편집')) : null
      )
    );
    if (memo) card.append(el('p', { class: 'side-memo-text', id: 'core-memo-text', text: memo }));
    else card.append(el('p', { class: 'side-memo-empty', id: 'core-memo-empty', text: S.isOwner ? tr('핵심 메모가 비어 있어요. 방의 목표·규칙처럼 AI가 항상 기억할 내용을 적어 두면 답변이 더 정확해져요.') : tr('아직 핵심 메모가 없어요.') }));
    return card;
  }

  /* ── 메시지 렌더 ─────────────────────────────────────────────────── */
  function nearBottom() {
    const box = $('#messages');
    if (!box) return true;
    return box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  }
  function scrollToBottom(force) {
    const box = $('#messages');
    if (!box) return;
    if (force || nearBottom()) box.scrollTop = box.scrollHeight;
  }
  function emptyState() {
    return el('div', { class: 'empty-state' },
      el('div', { class: 'empty-emoji', 'aria-hidden': 'true' }, '💬'),
      el('h3', { text: tr('아직 대화가 없어요') }),
      el('p', { text: tr('첫 마디를 남기거나, [🤖 AI 초대]로\nAI 비서를 불러와 보세요.') })
    );
  }

  /* ── 안전 마크다운 (escape 먼저 → 제한적 변환) ──────────────────── */
  function mdLib() { return window.BiseoMarkdown || null; }
  function renderBodyInto(wrap, m, isAI) {
    const body = String(m.body || '');
    if (!body) return false;
    const md = mdLib();
    if (md && (isAI || md.looksLikeMarkdown(body))) {
      wrap.classList.add('md');
      // BiseoMarkdown.render 는 HTML escape 를 먼저 수행하므로 XSS 안전
      wrap.innerHTML = md.render(body);
    } else {
      wrap.textContent = body;
    }
    return true;
  }
  function fmtSize(n) {
    const v = Number(n) || 0;
    if (v < 1024) return v + 'B';
    if (v < 1024 * 1024) return (v / 1024).toFixed(1) + 'KB';
    return (v / (1024 * 1024)).toFixed(1) + 'MB';
  }
  function fileMimeToExt(name) {
    const i = String(name || '').lastIndexOf('.');
    return i >= 0 ? String(name).slice(i + 1).toLowerCase() : '';
  }
  async function fetchFileEntry(fid) {
    if (S.fileCache.has(fid)) return S.fileCache.get(fid);
    const res = await fetch('/api/rooms/' + encodeURIComponent(S.room.id) + '/files/' + encodeURIComponent(fid), {
      headers: { Authorization: 'Bearer ' + S.token },
    });
    if (!res.ok) throw new Error(tr('파일을 불러오지 못했어요.'));
    const blob = await res.blob();
    const entry = { blob, url: URL.createObjectURL(blob) };
    S.fileCache.set(fid, entry);
    return entry;
  }
  async function loadFileInto(fid, img) {
    try {
      const entry = await fetchFileEntry(fid);
      if (img && img.isConnected) img.src = entry.url;
    } catch (e) {
      img.classList.add('img-error');
      img.alt = tr('파일을 불러오지 못했어요');
    }
  }
  async function downloadAttachment(a) {
    try {
      const entry = await fetchFileEntry(a.id);
      const link = document.createElement('a');
      link.href = entry.url;
      link.download = a.name || 'file';
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch (e) { toast(e.message || tr('다운로드하지 못했어요.')); }
  }
  function openLightbox(a, url) {
    S.modal = { type: 'lightbox' };
    const root = $('#modal-root');
    root.hidden = false;
    clear(root);
    root.append(el('div', { class: 'modal modal-wide lightbox', role: 'dialog', 'aria-modal': 'true', 'aria-label': a.name },
      el('div', { class: 'modal-head' },
        el('div', {}, el('h2', { class: 'modal-title', text: a.name }), el('p', { class: 'modal-sub', text: fmtSize(a.size) })),
        el('button', { class: 'modal-close', type: 'button', 'aria-label': tr('닫기'), onClick: closeModal }, '✕')
      ),
      el('div', { class: 'modal-body lightbox-body' },
        el('img', { class: 'lightbox-img', src: url, alt: a.name }),
        el('div', { class: 'lightbox-actions' },
          el('button', { class: 'btn btn-soft btn-xs', id: 'lightbox-download', type: 'button', onClick: () => downloadAttachment(a) }, tr('⬇ 다운로드'))
        )
      )
    ));
  }
  async function openImageModal(a) {
    try { const entry = await fetchFileEntry(a.id); openLightbox(a, entry.url); } catch (e) { toast(e.message || tr('이미지를 열지 못했어요.')); }
  }
  function attachmentNode(m) {
    const a = m.attachment;
    if (!a) return null;
    if (a.kind === 'image') {
      const img = el('img', { class: 'msg-image', alt: a.name, 'data-file-id': a.id });
      const btn = el('button', { class: 'msg-image-btn', type: 'button', title: tr('눌러서 크게 보기'), onClick: () => openImageModal(a) }, img);
      loadFileInto(a.id, img);
      return el('div', { class: 'msg-attach msg-attach-image' },
        btn,
        el('div', { class: 'msg-file-name', text: a.name })
      );
    }
    return el('div', { class: 'msg-attach msg-file' },
      el('span', { class: 'msg-file-icon', 'aria-hidden': 'true' }, '📄'),
      el('div', { class: 'msg-file-info' },
        el('div', { class: 'msg-file-name', text: a.name }),
        el('div', { class: 'msg-file-size', text: fmtSize(a.size) })
      ),
      el('button', { class: 'btn btn-soft btn-xs msg-file-dl', type: 'button', onClick: () => downloadAttachment(a) }, tr('⬇ 다운로드'))
    );
  }
  function replyQuoteNode(m) {
    if (!m.replyToId) return null;
    const live = S.messages.find((x) => x.id === m.replyToId);
    const orig = m.replyTo || null;
    const name = orig ? orig.authorName : (live ? live.authorName : '');
    const preview = live ? String(live.body || '') : String((orig && orig.body) || '');
    const attName = (live && live.attachment && live.attachment.name) || (orig && orig.attachmentName) || '';
    const shown = preview ? preview.slice(0, 90) : (attName ? '📎 ' + attName : tr('원문을 찾을 수 없어요'));
    return el('button', {
      class: 'bubble-quote', type: 'button', title: tr('원문 보기'), 'data-reply-target': m.replyToId,
      onClick: () => jumpToMessage(m.replyToId),
    },
      el('span', { class: 'bubble-quote-name', text: '↩ ' + (name ? tr('{name}님에게 보낸 답장', { name: name }) : tr('답장')) }),
      el('span', { class: 'bubble-quote-text', text: shown })
    );
  }
  function bubbleActions(m, isAI) {
    const btns = [];
    if (isAI) {
      btns.push(el('button', {
        class: 'msg-act-btn btn-copy', type: 'button', title: tr('답변 복사'),
        onClick: async (ev) => {
          ev.stopPropagation();
          const b = ev.currentTarget;
          const ok = await copyText(m.body || '');
          if (ok) { b.textContent = tr('✓ 복사됨'); toast(tr('답변을 복사했어요.')); } else { toast(tr('복사하지 못했어요.')); }
          setTimeout(() => { try { b.textContent = tr('📋 복사'); } catch (e) { /* ignore */ } }, 1600);
        },
      }, tr('📋 복사')));
    }
    btns.push(el('button', {
      class: 'msg-act-btn btn-reply', type: 'button', title: tr('이 메시지에 답장'),
      onClick: () => setReplyTo(m),
    }, tr('↩ 답장')));
    return el('div', { class: 'bubble-actions' }, btns);
  }
  function renderMessage(m) {
    const meta = m.meta || {};
    if (m.authorType === 'system') {
      const warn = meta.kind === 'ai_error';
      return el('div', { class: 'msg-row system', 'data-msg-id': m.id },
        el('div', { class: 'sys-line' + (warn ? ' sys-warn' : ''), text: m.body })
      );
    }
    const isHuman = m.authorType === 'human';
    const streaming = !!m.streaming;
    const mine = isHuman && S.me && m.authorId === S.me.id;
    const isConclusion = meta.kind === 'conclusion';
    const isSummary = !isHuman && meta.kind === 'meeting_summary';
    const isExternal = !!meta.external;
    const provider = meta.provider || 'manual';
    const pc = isExternal ? 'external' : providerClass(provider);
    const extMeta = isExternal ? extPreset(meta.preset) : null;
    /* 2027-01-01 A+B: 긴 회의록은 상단 [결론/담당자/기한/다음 행동] 요약 카드 + 전체 보기 토글 */
    const summaryText = String(m.body || '');
    const summaryLong = isSummary && !streaming && (summaryText.length > 320 || summaryText.split(/\r?\n/).length > 8);
    const summaryHlNodes = isSummary ? summaryHighlightNodes(parseSummaryHighlights(summaryText)) : [];
    const summaryExpanded = !!(isSummary && S.expandedSummaries[m.id]);
    const summaryCollapsed = summaryLong && !summaryExpanded;
    const summaryCard = (isSummary && summaryHlNodes.length && !streaming)
      ? el('div', { class: 'summary-highlight' + (summaryCollapsed ? '' : ' summary-highlight-open'), id: 'summary-hl-' + m.id, 'data-summary-id': m.id, 'aria-label': tr('회의록 핵심 요약') }, summaryHlNodes)
      : null;
    const summaryPeek = (summaryCollapsed && !summaryCard)
      ? el('p', { class: 'summary-peek', id: 'summary-peek-' + m.id, text: summaryText.replace(/\s+/g, ' ').trim().slice(0, 160) + '…' })
      : null;
    const summaryToggle = (summaryLong && !streaming)
      ? el('button', {
        class: 'btn btn-soft btn-xs btn-summary-toggle', id: 'summary-toggle-' + m.id, type: 'button',
        'data-summary-toggle': m.id, 'aria-expanded': summaryExpanded ? 'true' : 'false',
        title: summaryExpanded ? tr('회의록 요약만 보기') : tr('회의록 전체 내용 보기'),
        onClick: () => { S.expandedSummaries[m.id] = !summaryExpanded; renderMessages(); },
      }, summaryExpanded ? tr('📋 접기') : tr('📋 전체 회의록 보기'))
      : null;
    const quote = replyQuoteNode(m);
    const bodyWrap = el('div', { class: 'bubble-body' + (summaryCollapsed ? ' summary-body-collapsed' : '') });
    const hasBody = renderBodyInto(bodyWrap, m, !isHuman);
    if (summaryCollapsed) bodyWrap.hidden = true;
    const att = attachmentNode(m);
    function inner() {
      const kids = [];
      if (quote) kids.push(quote);
      if (summaryCard) kids.push(summaryCard);
      if (summaryPeek) kids.push(summaryPeek);
      if (hasBody) kids.push(bodyWrap);
      if (summaryToggle) kids.push(summaryToggle);
      if (att) kids.push(att);
      if (streaming) kids.push(el('span', { class: 'stream-cursor', 'aria-hidden': 'true' }, '▍'));
      if (!streaming) {
        kids.push(el('div', { class: 'msg-time', text: fmtTime(m.createdAt) }));
        kids.push(bubbleActions(m, !isHuman));
      }
      return kids;
    }
    if (isHuman) {
      return el('div', { class: 'msg-row human', 'data-msg-id': m.id },
        el('div', { class: 'msg-col' },
          el('div', { class: 'bubble bubble-human' },
            el('div', { class: 'bubble-head' }, el('span', { class: 'ai-name', text: m.authorName + (mine ? ' ' + tr('(나)') : '') })),
            inner()
          )
        )
      );
    }
    // AI 메시지
    const head = el('div', { class: 'bubble-head' },
      el('span', { class: 'ai-name', text: m.authorName }),
      isSummary
        ? el('span', { class: 'badge badge-summary', text: meta.mode === 'basic' ? tr('📋 기본 회의록') : tr('📋 회의록') })
        : null,
      isSummary && meta.mode === 'ai' ? el('span', { class: 'badge badge-' + pc, text: providerShort(provider) }) : null,
      isSummary && meta.isLead ? el('span', { class: 'badge badge-lead', text: tr('👑 팀장 작성') }) : null,
      isConclusion ? el('span', { class: 'badge badge-lead', text: tr('👑 팀장 정리') }) : null,
      meta.kind === 'round' ? el('span', { class: 'badge badge-round', text: tr('의견') }) : null,
      meta.relay ? el('span', { class: 'badge badge-manual', text: tr('복붙 중계') }) : null,
      isSummary ? null : (isExternal ? el('span', { class: 'badge badge-external', text: tr('{emoji} {name} · 외부', { emoji: extMeta.emoji, name: extMeta.name }) })
        : ((!meta.relay || provider !== 'manual') ? el('span', { class: 'badge badge-' + pc, text: providerShort(provider) }) : null))
    );
    const shareLinkRel = isSummary && S.isOwner && S.shareLinks[m.id] ? S.shareLinks[m.id] : '';
    const summaryExtra = isSummary ? el('div', { class: 'bubble-extra' },
      meta.todosAdded > 0 ? el('span', { class: 'summary-todo-note', text: tr('✅ 할 일 보드에 {n}개 담았어요', { n: meta.todosAdded }) }) : null,
      el('button', {
        class: 'btn btn-soft btn-xs btn-summary-import', type: 'button', 'data-summary-id': m.id,
        title: tr('회의록의 할 일 항목을 할 일 보드에 담기 (중복은 건너뜀)'),
        onClick: () => importSummaryTodos(m),
      }, tr('📋 할 일로 담기')),
      (isSummary && S.isOwner) ? el('button', {
        class: 'btn btn-soft btn-xs btn-summary-share', type: 'button', 'data-share-msg': m.id,
        title: tr('이 회의록을 읽기 전용 공유 카드 링크로 만들어요 (방 열쇠·초대 코드 없음)'),
        onClick: () => shareSummary(m),
      }, tr('🔗 공유 카드')) : null,
      shareLinkRel ? el('a', { class: 'summary-share-link', href: shareLinkRel, target: '_blank', rel: 'noopener noreferrer', text: tr('🔗 공유 카드 미리보기') }) : null
    ) : null;
    return el('div', { class: 'msg-row ai' + (isSummary ? ' summary-row' : '') + (streaming ? ' streaming-row' : ''), 'data-msg-id': m.id, 'data-stream-id': streaming ? m.streamId : null },
      isSummary
        ? el('div', { class: 'avatar avatar-summary', 'aria-hidden': 'true' }, '📋')
        : el('div', { class: 'avatar provider-' + pc + (isConclusion ? ' lead' : ''), 'aria-hidden': 'true' }, isConclusion ? '👑' : (isExternal ? extMeta.emoji : providerGlyph(provider))),
      el('div', { class: 'msg-col' },
        el('div', { class: 'bubble bubble-ai' + (isConclusion ? ' bubble-conclusion' : '') + (isSummary ? ' bubble-summary' : '') + (streaming ? ' bubble-streaming' : '') },
          head,
          inner(),
          summaryExtra
        )
      )
    );
  }
  function localMatches(m, q) {
    const needle = String(q || '').toLowerCase();
    if (!needle) return true;
    if (String(m.body || '').toLowerCase().includes(needle)) return true;
    if (String(m.authorName || '').toLowerCase().includes(needle)) return true;
    if (m.attachment && String(m.attachment.name || '').toLowerCase().includes(needle)) return true;
    return false;
  }
  function renderMessages() {
    const box = $('#messages');
    if (!box) return;
    const stick = nearBottom();
    clear(box);
    const filtering = !!(S.search && S.search.q);
    const list = filtering
      ? S.messages.filter((m) => (S.search.ids ? S.search.ids.has(m.id) : localMatches(m, S.search.q)))
      : S.messages;
    if (!S.messages.length && !S.pending.size) {
      box.append(emptyState());
      return;
    }
    if (filtering && !list.length) {
      box.append(el('div', { class: 'empty-state search-empty' },
        el('div', { class: 'empty-emoji', 'aria-hidden': 'true' }, '🔍'),
        el('h3', { text: tr('검색 결과가 없어요') }),
        el('p', { text: tr('"{q}"와(과) 맞는 대화를 찾지 못했어요.', { q: S.search.q }) })
      ));
    } else {
      for (const m of list) box.append(renderMessage(m));
    }
    if (!filtering && S.streams.size) {
      for (const st of S.streams.values()) {
        if (st.meta && st.meta.kind === 'conclusion' && S.streams.size > 1) continue;
        box.append(renderMessage(st));
      }
    }
    for (const [id, name] of (filtering ? [] : S.pending)) {
      box.append(el('div', { class: 'msg-row ai thinking-row', 'data-thinking': id },
        el('div', { class: 'avatar', 'aria-hidden': 'true' }, '✦'),
        el('div', { class: 'msg-col' },
          el('div', { class: 'bubble bubble-ai bubble-thinking' },
            el('div', { class: 'bubble-head' }, el('span', { class: 'ai-name', text: name }), el('span', { class: 'thinking-text', text: tr('{name}가 생각 중…', { name: name }) })),
            el('div', { class: 'dots', 'aria-hidden': 'true' }, el('span', { class: 'dot' }), el('span', { class: 'dot' }), el('span', { class: 'dot' }))
          )
        )
      ));
    }
    if (stick) scrollToBottom(true);
  }
  function addMessage(msg) {
    if (!msg) return;
    if (S.messages.some((m) => m.id === msg.id)) return;
    const stick = nearBottom();
    S.messages.push(msg);
    renderMessages();
    renderAssistants();
    renderSidebar();
    if (stick) scrollToBottom(true);
  }

  /* ── 답장(인용) · 검색 · 스크롤 하이라이트 ─────────────────────── */
  function setReplyTo(m) {
    S.replyTo = m;
    renderReplyBar();
    const inp = $('#composer-input');
    if (inp) { try { inp.focus(); } catch (e) { /* ignore */ } }
  }
  function clearReplyTo() {
    S.replyTo = null;
    renderReplyBar();
  }
  function renderReplyBar() {
    const bar = $('#reply-bar');
    if (!bar) return;
    clear(bar);
    if (!S.replyTo) { bar.hidden = true; return; }
    const m = S.replyTo;
    const preview = String(m.body || '').slice(0, 80) || (m.attachment ? '📎 ' + m.attachment.name : '');
    bar.append(
      el('span', { class: 'reply-ico', 'aria-hidden': 'true' }, '↩'),
      el('div', { class: 'reply-info' },
        el('span', { class: 'reply-to', id: 'reply-to-name', text: tr('{name}님에게 답장', { name: m.authorName }) }),
        el('span', { class: 'reply-text', text: preview })
      ),
      el('button', { class: 'reply-cancel', id: 'reply-cancel', type: 'button', 'aria-label': tr('답장 취소'), onClick: clearReplyTo }, '✕')
    );
    bar.hidden = false;
  }
  function flashMessage(id) {
    const box = $('#messages');
    if (!box) return false;
    const node = Array.from(box.querySelectorAll('.msg-row')).find((n) => n.getAttribute('data-msg-id') === id);
    if (!node) return false;
    try { node.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (e) { node.scrollIntoView(); }
    node.classList.add('msg-hit');
    setTimeout(() => { try { node.classList.remove('msg-hit'); } catch (e) { /* ignore */ } }, 2200);
    return true;
  }
  function jumpToMessage(id) {
    if (!id) return;
    if (S.search.open || S.search.q) openSearch(false);
    requestAnimationFrame(() => { flashMessage(id); });
    setTimeout(() => { flashMessage(id); }, 80);
  }
  function updateSearchCount(text) {
    const c = $('#search-count');
    if (!c) return;
    if (!S.search.q) { c.textContent = ''; return; }
    c.textContent = text !== undefined ? text : (S.search.ids ? tr('{n}개', { n: S.search.ids.size }) : '');
  }
  function renderSearchResults(list) {
    const box = $('#search-results');
    if (!box) return;
    clear(box);
    if (!S.search.q || !list || !list.length) { box.hidden = true; return; }
    for (const m of list) {
      box.append(el('button', { class: 'search-result', type: 'button', 'data-result-id': m.id, onClick: () => jumpToMessage(m.id) },
        el('span', { class: 'sr-author', text: m.authorName }),
        el('span', { class: 'sr-body', text: String(m.body || (m.attachment ? '📎 ' + m.attachment.name : '')).slice(0, 100) }),
        el('span', { class: 'sr-time', text: fmtTime(m.createdAt) })
      ));
    }
    box.hidden = false;
  }
  function openSearch(open) {
    const bar = $('#search-bar');
    const btn = $('#btn-search');
    S.search.open = !!open;
    if (bar) bar.hidden = !open;
    if (btn) { btn.classList.toggle('active', !!open); btn.setAttribute('aria-pressed', open ? 'true' : 'false'); }
    if (open) {
      const inp = $('#search-input');
      if (inp) setTimeout(() => { try { inp.focus(); } catch (e) { /* ignore */ } }, 30);
    } else {
      const inp = $('#search-input');
      if (inp) inp.value = '';
      S.search.q = ''; S.search.ids = null; S.search.results = [];
      clearTimeout(S.searchTimer);
      renderSearchResults([]);
      updateSearchCount();
      if (S.room) renderMessages();
    }
  }
  function onSearchInput() {
    const inp = $('#search-input');
    const q = inp ? inp.value.trim() : '';
    S.search.q = q;
    clearTimeout(S.searchTimer);
    if (!q) {
      S.search.ids = null; S.search.results = [];
      updateSearchCount(); renderSearchResults([]); renderMessages();
      return;
    }
    const local = S.messages.filter((m) => localMatches(m, q));
    S.search.ids = new Set(local.map((m) => m.id));
    updateSearchCount(tr('{n}개', { n: local.length }));
    renderSearchResults(local);
    renderMessages();
    S.searchTimer = setTimeout(async () => {
      if (!S.room || S.search.q !== q) return;
      try {
        const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/messages/search?q=' + encodeURIComponent(q));
        if (S.search.q !== q) return;
        const msgs = res.messages || [];
        S.search.ids = new Set(msgs.map((m) => m.id));
        S.search.results = msgs;
        updateSearchCount(tr('{n}개', { n: msgs.length }));
        renderSearchResults(msgs);
        renderMessages();
      } catch (e) { /* 로컬 필터 유지 */ }
    }, 180);
  }

  /* ── 사진·파일 첨부 ─────────────────────────────────────────────── */
  function renderAttachPreview() {
    const box = $('#attach-preview');
    if (!box) return;
    clear(box);
    const a = S.pendingAttachment;
    if (!a) { box.hidden = true; return; }
    box.append(
      el('span', { class: 'attach-ico', 'aria-hidden': 'true' }, a.kind === 'image' ? '🖼️' : '📄'),
      el('span', { class: 'attach-name', id: 'attach-name', text: a.name }),
      el('span', { class: 'attach-size', text: fmtSize(a.size) }),
      el('button', { class: 'attach-cancel', id: 'attach-cancel', type: 'button', 'aria-label': tr('첨부 취소'), onClick: () => { S.pendingAttachment = null; renderAttachPreview(); } }, '✕')
    );
    box.hidden = false;
  }
  async function onFilePicked(ev) {
    const input = ev.target;
    const file = input.files && input.files[0];
    try { input.value = ''; } catch (e) { /* ignore */ }
    if (!file) return;
    const name = file.name || 'file';
    const ext = fileMimeToExt(name);
    if (BLOCKED_FILE_EXTS.includes(ext)) { toast(tr('실행·스크립트 파일(.exe .bat .sh .js .html .svg 등)은 올릴 수 없어요.')); return; }
    if (!ALLOWED_FILE_EXTS.includes(ext)) { toast(tr('사진(png·jpg·webp·gif)과 문서(pdf·txt·md·csv·json·xlsx·docx·hwp)만 올릴 수 있어요.')); return; }
    if (file.size > MAX_FILE_SIZE) { toast(tr('파일이 너무 커요. 최대 10MB까지 올릴 수 있어요.')); return; }
    if (!file.size) { toast(tr('빈 파일은 올릴 수 없어요.')); return; }
    if (!S.room || !S.token) return;
    S.uploading = true;
    try {
      const res = await fetch('/api/rooms/' + encodeURIComponent(S.room.id) + '/upload', {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + S.token,
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(name),
          'X-File-Mime': encodeURIComponent(file.type || 'application/octet-stream'),
        },
        body: file,
      });
      let data = {};
      try { data = await res.json(); } catch (e) { data = {}; }
      if (!res.ok) throw new Error(data.message || tr('파일을 올리지 못했어요.'));
      S.pendingAttachment = data.file;
      renderAttachPreview();
      toast(tr('파일을 올렸어요. 메시지를 보내면 함께 전해져요.'));
    } catch (e) {
      toast(e.message || tr('파일을 올리지 못했어요.'));
    } finally {
      S.uploading = false;
    }
  }

  /* ── 브라우저 알림 + v3 웹 푸시 (Service Worker · VAPID) ──────────── */
  function updateNotifyBtn() {
    const b = $('#btn-notify');
    if (!b) return;
    b.textContent = S.notify ? '🔔' : '🔕';
    b.classList.toggle('active', !!S.notify);
    b.title = S.notify ? tr('브라우저 알림 켜짐') : tr('브라우저 알림 꺼짐');
    b.setAttribute('aria-label', S.notify ? tr('브라우저 알림 켜짐') : tr('브라우저 알림 꺼짐'));
    b.setAttribute('aria-pressed', S.notify ? 'true' : 'false');
  }
  function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const b64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(b64);
    const out = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function bufToB64u(buf) {
    if (!buf) return '';
    let bin = '';
    const bytes = new Uint8Array(buf);
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  /** 서버 VAPID 공개키와 기존 Push 구독의 applicationServerKey 가 같은지 (키가 바뀌면 구독을 새로 만들어야 함) */
  function samePushKey(sub, wantKey) {
    try {
      const cur = sub && sub.options && sub.options.applicationServerKey;
      if (!cur) return true; // 확인 불가한 브라우저는 그대로 사용
      const a = new Uint8Array(cur);
      const b = new Uint8Array(wantKey);
      if (a.length !== b.length) return false;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
      return true;
    } catch (e) { return true; }
  }
  /** Service Worker 등록 + VAPID 공개키로 Push 구독 → 서버에 저장. 실패해도 예외 없이 {ok:false} */
  async function ensurePushSubscription() {
    if (!S.room || !S.token) return { ok: false, reason: 'no_room' };
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return { ok: false, reason: 'unsupported' };
    let reg = null;
    // updateViaCache:'none' — 새 sw.js(renotify·icon 보강)를 브라우저 HTTP 캐시가 아닌 서버에서 바로 확인하게 한다
    try { reg = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }); } catch (e) { return { ok: false, reason: 'sw_failed' }; }
    S.push.reg = reg || null;
    try { await navigator.serviceWorker.ready; } catch (e) { /* 계속 시도 */ }
    try { if (reg && typeof reg.update === 'function') await reg.update(); } catch (e) { /* 최신 SW 확인 실패해도 구독은 계속 */ }
    let keyRes = null;
    try { keyRes = await api('/api/push/public-key', { auth: false }); } catch (e) { return { ok: false, reason: 'no_key' }; }
    if (!keyRes || !keyRes.enabled || !keyRes.publicKey) return { ok: false, reason: 'disabled' };
    const wantKey = urlBase64ToUint8Array(keyRes.publicKey);
    let sub = null;
    try { sub = await reg.pushManager.getSubscription(); } catch (e) { sub = null; }
    if (sub && !samePushKey(sub, wantKey)) {
      // 서버 VAPID 키가 바뀐 뒤 옛 키로 만든 구독은 소용없으니 정리하고 새 키로 다시 구독
      try { await sub.unsubscribe(); } catch (e) { /* ignore */ }
      sub = null;
    }
    if (!sub) {
      const perm = (typeof Notification !== 'undefined') ? Notification.permission : 'denied';
      if (perm !== 'granted') return { ok: false, reason: 'no_permission' };
      try {
        sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: wantKey });
      } catch (e) { return { ok: false, reason: 'subscribe_failed' }; }
    }
    let payload = null;
    try {
      payload = sub.toJSON ? sub.toJSON() : null;
    } catch (e) { payload = null; }
    if (!payload || !payload.keys) {
      try { payload = { endpoint: sub.endpoint, keys: { p256dh: bufToB64u(sub.getKey('p256dh')), auth: bufToB64u(sub.getKey('auth')) } }; } catch (e) { return { ok: false, reason: 'no_keys' }; }
    }
    if (!payload || !payload.endpoint || !payload.keys || !payload.keys.p256dh || !payload.keys.auth) return { ok: false, reason: 'no_keys' };
    try {
      await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/push/subscribe', {
        method: 'POST', body: { endpoint: payload.endpoint, keys: { p256dh: payload.keys.p256dh, auth: payload.keys.auth } },
      });
    } catch (e) { return { ok: false, reason: 'server_failed' }; }
    return { ok: true, endpoint: payload.endpoint };
  }
  /** 🔔 을 눌러 알림을 켰을 때 실제로 알림이 뜨는지 바로 확인시켜 주는 테스트 알림 */
  async function showTestNotification() {
    const title = tr('알림이 정상 켜졌어요!');
    const opts = {
      body: tr('이제 새 메시지가 오면 이렇게 알려드릴게요.'),
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      tag: 'biseo-test',
      renotify: true,
      vibrate: [120, 60, 120],
      timestamp: Date.now(),
      data: { url: S.room ? '/?room=' + encodeURIComponent(S.room.id) : '/', roomId: S.room ? S.room.id : '' },
    };
    try {
      let reg = S.push.reg;
      if (!reg && 'serviceWorker' in navigator) {
        try { reg = await navigator.serviceWorker.getRegistration('/'); } catch (e) { reg = null; }
        if (!reg) { try { reg = await navigator.serviceWorker.ready; } catch (e) { reg = null; } }
      }
      if (reg && typeof reg.showNotification === 'function') {
        await reg.showNotification(title, opts);
        return true;
      }
    } catch (e) { /* 아래 new Notification 폴백 */ }
    try {
      if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
        const n = new Notification(title, { body: opts.body, icon: opts.icon, tag: opts.tag });
        n.onclick = () => { try { window.focus(); n.close(); } catch (e) { /* ignore */ } };
        return true;
      }
    } catch (e) { /* ignore */ }
    return false;
  }
  async function unsubscribePush() {
    if (!('serviceWorker' in navigator)) return;
    try {
      const reg = await navigator.serviceWorker.getRegistration('/');
      if (!reg || !reg.pushManager) return;
      const sub = await reg.pushManager.getSubscription();
      if (!sub) return;
      if (S.room && S.token) {
        try { await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/push/subscribe', { method: 'DELETE', body: { endpoint: sub.endpoint } }); } catch (e) { /* 무시 */ }
      }
      try { await sub.unsubscribe(); } catch (e) { /* 무시 */ }
      S.push.subscribed = false;
    } catch (e) { /* 무시 */ }
  }
  function maybeAutoSubscribePush() {
    if (!S.room || !S.token) return;
    const perm = (typeof Notification !== 'undefined') ? Notification.permission : 'denied';
    let stored = null;
    try { stored = localStorage.getItem(NOTIFY_KEY); } catch (e) { stored = null; }
    // 알림을 직접 끈 기기(stored === '0')가 아니면, 브라우저 권한이 이미 허용된 기기는
    // (Google 로그인으로 다른 기기에서 방을 열었을 때도) 최신 SW·구독을 자동으로 갱신한다.
    if (!(S.notify || (perm === 'granted' && stored !== '0'))) return;
    if (S.push.triedFor === S.room.id) return;
    S.push.triedFor = S.room.id;
    ensurePushSubscription().then((r) => {
      if (r && r.ok) {
        S.push.subscribed = true;
        if (!S.notify && perm === 'granted') {
          S.notify = true;
          try { localStorage.setItem(NOTIFY_KEY, '1'); } catch (e) { /* ignore */ }
          updateNotifyBtn();
        }
      }
    }).catch(() => { /* 폴백 */ });
  }
  async function toggleNotify() {
    if (S.notify) {
      S.notify = false;
      try { localStorage.setItem(NOTIFY_KEY, '0'); } catch (e) { /* ignore */ }
      updateNotifyBtn();
      toast(tr('브라우저 알림을 껐어요.'));
      try { await unsubscribePush(); } catch (e) { /* ignore */ }
      return;
    }
    if (typeof Notification === 'undefined') { toast(tr('이 브라우저는 알림을 지원하지 않아요.')); return; }
    let perm = Notification.permission;
    if (perm === 'default') {
      try { perm = await Notification.requestPermission(); } catch (e) { perm = 'denied'; }
    }
    if (perm === 'granted') {
      S.notify = true;
      try { localStorage.setItem(NOTIFY_KEY, '1'); } catch (e) { /* ignore */ }
      updateNotifyBtn();
      toast(tr('🔔 새 메시지가 오면 브라우저 알림으로 알려드릴게요.'));
      // 진짜 웹 푸시(Service Worker + VAPID) 구독 시도 — 미지원·실패 브라우저는 기존 브라우저 알림으로 폴백
      S.push.triedFor = S.room ? S.room.id : '';
      try {
        const r = await ensurePushSubscription();
        if (r && r.ok) {
          S.push.subscribed = true;
          toast(tr('📲 앱을 닫아도 웹 푸시 알림으로 알려드릴게요.'));
        }
      } catch (e) { /* 폴백 유지 */ }
      // 이미 권한이 허용된 기기에서 🔔 을 눌렀을 때도 알림이 실제로 뜨는지 테스트 알림으로 바로 보여 준다
      try { await showTestNotification(); } catch (e) { /* 테스트 알림 실패는 무시 */ }
    } else {
      S.notify = false;
      updateNotifyBtn();
      toast(tr('알림이 막혀 있어요. 브라우저 설정에서 이 사이트 알림을 허용해 주세요.'));
    }
  }
  function maybeNotify(m) {
    if (!S.notify || !S.room) return;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (!document.hidden) return;
    if (!m || m.authorType === 'system') return;
    if (m.authorType === 'human' && S.me && m.authorId === S.me.id) return;
    const title = S.room.title;
    const body = m.authorName + ': ' + (String(m.body || '').slice(0, 120) || (m.attachment ? '📎 ' + m.attachment.name : ''));
    const opts = {
      body, icon: '/icons/icon-192.png', badge: '/icons/icon-192.png',
      tag: 'biseo-' + S.room.id, renotify: true, vibrate: [120, 60, 120], timestamp: Date.now(),
      data: { url: '/?room=' + encodeURIComponent(S.room.id), roomId: S.room.id },
    };
    // Android Chrome 은 new Notification 이 막혀 있어 Service Worker 알림으로 띄운다 (웹 푸시로 이미 뜬 같은 알림이 있으면 중복으로 울리지 않음)
    const reg = S.push.reg;
    if (reg && typeof reg.showNotification === 'function') {
      const fire = () => { try { reg.showNotification(title, opts); } catch (e) { /* ignore */ } };
      try {
        if (typeof reg.getNotifications === 'function') {
          reg.getNotifications({ tag: opts.tag }).then((list) => { if (!Array.isArray(list) || !list.length) fire(); }).catch(fire);
        } else fire();
        return;
      } catch (e) { /* 아래 폴백 */ }
    }
    try {
      const n = new Notification(title, { body, icon: opts.icon, badge: opts.badge, tag: opts.tag, renotify: true, vibrate: opts.vibrate, timestamp: opts.timestamp });
      n.onclick = () => { try { window.focus(); n.close(); } catch (e) { /* ignore */ } };
    } catch (e) { /* 알림 권한·환경 문제 무시 */ }
  }

  /* ── 사이드바 ────────────────────────────────────────────────────── */
  function memberRow(m) {
    const online = (m.online !== undefined ? m.online : S.onlineIds.has(m.id));
    return el('div', { class: 'side-member', 'data-member': m.id },
      el('span', { class: 'presence-dot' + (online ? ' online' : ''), title: online ? tr('온라인') : tr('오프라인') }),
      el('span', { class: 'side-m-name', text: m.name }),
      el('span', { class: 'side-m-badges' },
        m.role === 'owner' ? el('span', { class: 'badge badge-owner', text: tr('방장') }) : null,
        S.me && m.id === S.me.id ? el('span', { class: 'badge badge-me', text: tr('나') }) : null
      )
    );
  }
  function assistantStatusText(a) {
    if (!a.connected) return tr('복붙 중계 · 키 없이');
    return a.providerLabel + ' · ' + tr('🔒 연결됨 ') + a.keyHint;
  }
  function extStatusText(b) {
    const perm = b.permission === 'read_write' ? tr('읽고 쓰기') : tr('읽기만');
    const seen = b.lastSeenAt ? seenAgoLabel(b.lastSeenAt) : tr('아직 확인 전');
    return (b.role ? b.role + ' · ' : '') + perm + ' · ' + seen + (b.webhookSet ? ' · ' + tr('🔔 웹훅') : '');
  }
  function sideExternalBotRow(b) {
    const meta = extPreset(b.preset);
    const actions = [];
    if (S.isOwner) {
      actions.push(el('button', {
        class: 'mini-btn', type: 'button',
        title: tr('역할·권한·웹훅 수정'), 'aria-label': tr('{name} 역할·권한·웹훅 수정', { name: b.name }),
        onClick: () => openExternalBotEditModal(b),
      }, '✏️'));
      actions.push(el('button', {
        class: 'mini-btn' + (b.webhookSet ? ' active' : ''), type: 'button',
        title: b.webhookSet ? tr('웹훅 알림 주소 바꾸기') : tr('웹훅 알림 주소 설정'), 'aria-label': tr('{name} 웹훅 알림 설정', { name: b.name }),
        onClick: () => openWebhookModal(b),
      }, '🔔'));
      actions.push(el('button', {
        class: 'mini-btn' + (b.enabled ? '' : ' active'), type: 'button',
        title: b.enabled ? tr('잠시 끄기') : tr('다시 켜기'), 'aria-label': b.name + (b.enabled ? ' ' + tr('잠시 끄기') : ' ' + tr('다시 켜기')),
        onClick: () => toggleExternalBot(b),
      }, b.enabled ? '⏸' : '▶'));
      actions.push(el('button', {
        class: 'mini-btn', type: 'button', title: tr('연결 해제'), 'aria-label': tr('{name} 연결 해제', { name: b.name }),
        onClick: () => confirmRemoveExternalBot(b),
      }, '✕'));
    }
    return el('div', { class: 'side-assistant side-ext-bot' + (b.enabled ? '' : ' paused'), 'data-ext-bot-id': b.id, 'data-preset': b.preset },
      el('span', { class: 'chip-avatar provider-external', 'aria-hidden': 'true' }, meta.emoji),
      el('div', { class: 'side-a-info' },
        el('div', { class: 'side-a-name' },
          el('span', { text: b.name }),
          el('span', { class: 'badge badge-external', text: tr('{emoji} {name} · 외부', { emoji: meta.emoji, name: meta.name }) }),
          b.enabled ? null : el('span', { class: 'badge badge-paused', text: tr('일시정지') }),
          activityPillNode(b.id)
        ),
        el('div', { class: 'side-a-badges' }, respBadgeNode(b, true)),
        el('div', { class: 'side-a-sub ext-sub', text: extStatusText(b) })
      ),
      actions.length ? el('div', { class: 'side-a-actions' }, actions) : null
    );
  }
  function updateExternalBotLocal(bot) {
    if (!bot) return;
    const i = S.externalBots.findIndex((x) => x.id === bot.id);
    if (i >= 0) S.externalBots[i] = bot; else S.externalBots.push(bot);
    renderSidebar();
  }
  /* ── 자기 참조 웹훅 차단 (2027-01-02) — 서버 lib/webhook.js 와 같은 판정 ──
     외부 비서 웹훅 칸에 비서톡 개인 연결 주소(/api/webhooks/boss/…)나 자기 서버(/api/…)를 넣으면
     메시지마다 400 왕복이 생기므로 입력 즉시 친절한 경고를 보여 주고, 저장은 서버가 400 self_webhook_not_allowed 로 막는다. */
  const SELF_WEBHOOK_HOSTS_CLIENT = ['biseotalk.com', 'www.biseotalk.com', 'biseo.apexscalping.com', 'localhost', '127.0.0.1', '::1', '0.0.0.0'];
  function isSelfWebhookUrlClient(raw) {
    const s = String(raw || '').trim();
    if (!s) return false;
    if (/\/api\/webhooks\/boss(?:\/|$|\?|#)/i.test(s)) return true;
    let u;
    try { u = new URL(s); } catch (e) { return false; }
    const host = String(u.hostname || '').toLowerCase().replace(/\.$/, '').replace(/^\[|\]$/g, '');
    if (!SELF_WEBHOOK_HOSTS_CLIENT.includes(host)) return false;
    let path = String(u.pathname || '');
    try { path = decodeURIComponent(path); } catch (e) { /* 원문 그대로 검사 */ }
    return /^\/api(?:\/|$)/i.test(path);
  }
  function webhookSelfWarningNode(input, id) {
    const warn = el('p', { class: 'webhook-self-warning', id: id, role: 'alert', hidden: true, text: tr('내 전용 연결 주소(또는 비서톡 자기 주소)는 외부 비서 웹훅 칸에 넣을 수 없어요. 피클·뮤즈 같은 외부 앱은 웹훅을 비워 두시면 됩니다.') });
    const sync = () => { warn.hidden = !isSelfWebhookUrlClient(input.value); };
    input.addEventListener('input', sync);
    input.addEventListener('change', sync);
    sync();
    return warn;
  }
  /** v3 — 외부 비서 웹훅 알림 주소 설정 모달 (방장 전용 · https:// 만) */
  async function openWebhookModal(bot) {
    if (!S.isOwner || !S.room) return;
    let fresh = bot;
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots');
      const found = (res.bots || []).find((x) => x.id === bot.id);
      if (found) fresh = Object.assign({}, bot, found);
    } catch (e) { /* 목록 실패 시 가진 정보로 연다 */ }
    S.modal = { type: 'webhook', botId: bot.id };
    const urlInput = el('input', { class: 'input', id: 'webhook-url', type: 'url', maxlength: '1000', autocomplete: 'off', inputmode: 'url', placeholder: 'https://example.com/webhook', value: fresh.webhookUrl || '' });
    const secretInput = el('input', { class: 'input', id: 'webhook-secret', type: 'password', maxlength: '128', autocomplete: 'off', placeholder: fresh.webhookSecretSet ? tr('설정됨 · 바꾸려면 새 값을 입력') : tr('받는 쪽에서 서명 검증에 쓸 비밀 값 (선택 · 8자 이상)') });
    const err = el('p', { class: 'form-error', id: 'webhook-error', hidden: true });
    const saveBtn = el('button', { class: 'btn btn-primary', id: 'btn-webhook-save', type: 'button' }, tr('저장'));
    const clearBtn = el('button', { class: 'btn btn-ghost', id: 'btn-webhook-clear', type: 'button' }, tr('웹훅 해제'));
    saveBtn.addEventListener('click', async () => {
      err.hidden = true;
      const url = urlInput.value.trim();
      if (!url) { err.textContent = tr('웹훅 주소를 입력하거나 [웹훅 해제]를 눌러 주세요.'); err.hidden = false; return; }
      if (!/^https:\/\//i.test(url)) { err.textContent = tr('https:// 로 시작하는 공개 주소만 쓸 수 있어요.'); err.hidden = false; return; }
      const body = { webhookUrl: url };
      const sec = secretInput.value.trim();
      if (sec) body.webhookSecret = sec;
      saveBtn.disabled = true; saveBtn.textContent = tr('저장하는 중…');
      try {
        const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots/' + encodeURIComponent(bot.id), { method: 'PATCH', body });
        secretInput.value = '';
        updateExternalBotLocal(res.bot);
        closeModal();
        toast(tr('🔔 {name} 웹훅 주소를 저장했어요.', { name: bot.name }));
        showRealtimeNotice({ title: '🔔 웹훅 주소를 저장했어요', sub: '저장은 끝났어요. 아래 내용을 꼭 확인해 주세요.' });
      } catch (e) {
        err.textContent = e.message || tr('웹훅 주소를 저장하지 못했어요.');
        err.hidden = false;
        saveBtn.disabled = false; saveBtn.textContent = tr('저장');
      }
    });
    clearBtn.addEventListener('click', async () => {
      err.hidden = true;
      clearBtn.disabled = true;
      try {
        const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots/' + encodeURIComponent(bot.id), { method: 'PATCH', body: { webhookUrl: '' } });
        updateExternalBotLocal(res.bot);
        closeModal();
        toast(tr('웹훅 알림을 해제했어요.'));
      } catch (e) {
        err.textContent = e.message || tr('해제하지 못했어요.');
        err.hidden = false;
        clearBtn.disabled = false;
      }
    });
    modalShell(tr('웹훅 알림 설정 · {name}', { name: bot.name }), tr('새 메시지 · 회의 시작 · 회의 종료를 이 방에서 알려 줄 주소예요 (선택)'), () => el('div', { class: 'modal-body' },
      el('div', { class: 'webhook-beginner-callout', id: 'webhook-beginner-callout', role: 'note' },
        el('p', { class: 'webhook-callout-title', text: tr('💡 일반 사용자·피클/뮤즈 연결 시에는 비워 두세요!') }),
        el('p', { class: 'webhook-callout-text', text: tr('웹훅은 직접 서버를 운영하는 개발자를 위한 선택 기능이에요. 비워 두셔도 방 대화·회의록·외부 비서 연결은 정상적으로 작동해요.') })
      ),
      externalAiNoticeBox('webhook-external-ai-notice'),
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'webhook-url' }, tr('알림 받을 웹훅 주소 ') + ' ', el('span', { class: 'optional' }, tr('(개발자용 · 선택)'))),
        urlInput,
        webhookSelfWarningNode(urlInput, 'webhook-self-warning'),
        el('p', { class: 'field-hint', text: tr('직접 만든 서버 주소를 적어요. 일반 사용자는 비워 두고 창을 닫아도 돼요. (https:// 공개 주소만 · 응답 4초 제한)') })
      ),
      el('details', { class: 'webhook-dev-details', id: 'webhook-dev-details' },
        el('summary', {}, tr('개발자용 안내 보기 (서명 비밀값 · 서명 확인 방법)')),
        el('div', { class: 'field' },
          el('label', { class: 'field-label', for: 'webhook-secret' }, tr('서명 비밀값 ') + ' ', el('span', { class: 'optional' }, tr('(선택)'))),
          secretInput,
          el('p', { class: 'field-hint', text: tr('받는 쪽에서 X-Biseo-Signature(HMAC-SHA256) 검증에 쓸 값이에요. 비워 두면 서버가 자동으로 만들어 암호화 저장만 해요.') })
        ),
        el('p', { class: 'field-hint', text: tr('새 메시지·회의 시작·회의 종료 때 이 주소로 JSON을 보내요. 받는 서버는 X-Biseo-Signature 헤더(HMAC-SHA256)로 진짜 비서톡이 보낸 알림인지 확인할 수 있어요. (localhost·사설 IP·http 불가)') })
      ),
      err,
      el('div', { class: 'modal-actions' }, clearBtn, saveBtn)
    ), { wide: false });
  }
  /** v4 — ✏️ 외부 비서 수정 모달 (방장 전용 · 역할 · 권한 · 웹훅 한 번에) */
  async function openExternalBotEditModal(bot) {
    if (!S.isOwner || !S.room) return;
    let fresh = bot;
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots');
      const found = (res.bots || []).find((x) => x.id === bot.id);
      if (found) fresh = Object.assign({}, bot, found);
    } catch (e) { /* 목록 실패 시 가진 정보로 연다 */ }
    S.modal = { type: 'ext-edit', botId: bot.id };
    const sel = { permission: fresh.permission === 'read' ? 'read' : 'read_write' };
    const roleInput = el('input', { class: 'input', id: 'ext-edit-role', type: 'text', maxlength: '100', autocomplete: 'off', placeholder: tr('예: 여행 일정 정리 (선택)'), value: fresh.role || '' });
    const webhookInput = el('input', { class: 'input', id: 'ext-edit-webhook', type: 'url', maxlength: '1000', autocomplete: 'off', inputmode: 'url', placeholder: tr('https://example.com/webhook (선택)'), value: fresh.webhookUrl || '' });
    const secretInput = el('input', { class: 'input', id: 'ext-edit-webhook-secret', type: 'password', maxlength: '128', autocomplete: 'off', placeholder: fresh.webhookSecretSet ? tr('설정됨 · 바꾸려면 새 값 입력 (선택)') : tr('서명 비밀값 (선택 · 8자 이상)') });
    const err = el('p', { class: 'form-error', id: 'ext-edit-error', hidden: true });
    const permBtns = [];
    const permRow = el('div', { class: 'ext-perm-row', role: 'radiogroup', 'aria-label': tr('권한') });
    for (const pm of [
      { id: 'read_write', label: tr('읽고 쓰기'), hint: tr('방 대화를 읽고 답도 남겨요') },
      { id: 'read', label: tr('읽기만'), hint: tr('방 대화만 읽어요') },
    ]) {
      const btn = el('button', {
        class: 'perm-btn' + (pm.id === sel.permission ? ' selected' : ''), type: 'button', role: 'radio',
        'data-perm': pm.id, 'aria-checked': pm.id === sel.permission ? 'true' : 'false', id: 'ext-edit-perm-' + pm.id,
        onClick: () => {
          sel.permission = pm.id;
          permBtns.forEach((x) => {
            const on = x.getAttribute('data-perm') === pm.id;
            x.classList.toggle('selected', on);
            x.setAttribute('aria-checked', on ? 'true' : 'false');
          });
        },
      }, el('span', { class: 'perm-title', text: pm.label }), el('span', { class: 'perm-sub', text: pm.hint }));
      permBtns.push(btn);
      permRow.append(btn);
    }
    const saveBtn = el('button', { class: 'btn btn-primary', id: 'btn-ext-edit-save', type: 'button' }, tr('저장'));
    saveBtn.addEventListener('click', async () => {
      err.hidden = true;
      const url = webhookInput.value.trim();
      if (url && !/^https:\/\//i.test(url)) { err.textContent = tr('웹훅 주소는 https:// 로 시작하는 공개 주소만 쓸 수 있어요.'); err.hidden = false; return; }
      const body = { role: roleInput.value.trim(), permission: sel.permission };
      if (url) body.webhookUrl = url;
      else if (fresh.webhookUrl) body.webhookUrl = '';
      const sec = secretInput.value.trim();
      if (sec) {
        if (!url) { err.textContent = tr('서명 비밀값을 쓰려면 웹훅 주소를 먼저 입력해 주세요.'); err.hidden = false; return; }
        body.webhookSecret = sec;
      }
      saveBtn.disabled = true; saveBtn.textContent = tr('저장하는 중…');
      try {
        const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots/' + encodeURIComponent(bot.id), { method: 'PATCH', body });
        secretInput.value = '';
        updateExternalBotLocal(res.bot);
        closeModal();
        toast(tr('✏️ {name} 역할·권한을 저장했어요.', { name: bot.name }));
        if (body.webhookUrl) showRealtimeNotice({ title: '🔔 웹훅 주소를 저장했어요', sub: '저장은 끝났어요. 아래 내용을 꼭 확인해 주세요.' });
      } catch (e) {
        err.textContent = e.message || tr('저장하지 못했어요.');
        err.hidden = false;
        saveBtn.disabled = false; saveBtn.textContent = tr('저장');
      }
    });
    const modal = modalShell(tr('외부 비서 수정 · {name}', { name: bot.name }), tr('역할 · 권한 · 웹훅 알림을 한 번에 바꿀 수 있어요'), () => el('div', { class: 'modal-body' },
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'ext-edit-role' }, tr('역할 설명 ') + ' ', el('span', { class: 'optional' }, tr('(선택)'))),
        roleInput,
        el('p', { class: 'field-hint', text: tr('이 비서가 어떤 일을 맡는지 적어 두면 방 대화에서 알아보기 쉬워요. (예: 여행 일정 정리)') })
      ),
      el('div', { class: 'field' },
        el('span', { class: 'field-label' }, tr('할 수 있는 일')),
        permRow
      ),
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'ext-edit-webhook' }, tr('알림 받을 웹훅 주소 ') + ' ', el('span', { class: 'optional' }, tr('(개발자용 · 선택)'))),
        webhookInput,
        webhookSelfWarningNode(webhookInput, 'ext-edit-webhook-self-warning'),
        el('p', { class: 'field-hint', text: tr('직접 서버를 운영하는 개발자만 적는 항목이에요. 일반 사용자는 비워 두면 돼요. (비워 두면 웹훅 알림을 꺼요 · https:// 공개 주소만)') })
      ),
      externalAiNoticeBox('ext-edit-external-ai-notice'),
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'ext-edit-webhook-secret' }, tr('서명 비밀값 ') + ' ', el('span', { class: 'optional' }, tr('(개발자용 · 선택)'))),
        secretInput
      ),
      err,
      el('div', { class: 'modal-actions' },
        el('button', { class: 'btn btn-ghost', type: 'button', id: 'btn-ext-edit-cancel', onClick: closeModal }, tr('취소')),
        saveBtn
      )
    ));
    modal.setAttribute('id', 'ext-edit-modal');
  }

  function updateAssistantLocal(a) {
    if (!a) return;
    const i = S.assistants.findIndex((x) => x.id === a.id);
    if (i >= 0) S.assistants[i] = Object.assign({}, S.assistants[i], a); else S.assistants.push(a);
    renderSidebar();
  }
  /** ✏️ 내 API 키 AI 역할 설명 수정 모달 (방장 전용) */
  function openAssistantEditModal(a) {
    if (!S.isOwner || !S.room) return;
    S.modal = { type: 'assistant-edit', assistantId: a.id };
    const roleInput = el('input', { class: 'input', id: 'assistant-edit-role', type: 'text', maxlength: '100', autocomplete: 'off', placeholder: tr('예: 일정짜기 (선택)'), value: a.roleDesc || '' });
    const err = el('p', { class: 'form-error', id: 'assistant-edit-error', hidden: true });
    const saveBtn = el('button', { class: 'btn btn-primary', id: 'btn-assistant-edit-save', type: 'button' }, tr('저장'));
    saveBtn.addEventListener('click', async () => {
      err.hidden = true;
      saveBtn.disabled = true; saveBtn.textContent = tr('저장하는 중…');
      try {
        const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/assistants/' + encodeURIComponent(a.id), { method: 'PATCH', body: { roleDesc: roleInput.value.trim() } });
        updateAssistantLocal(res.assistant);
        closeModal();
        toast(tr('✏️ {name} 역할 설명을 저장했어요.', { name: a.name }));
      } catch (e) {
        err.textContent = e.message || tr('저장하지 못했어요.');
        err.hidden = false;
        saveBtn.disabled = false; saveBtn.textContent = tr('저장');
      }
    });
    const modal = modalShell(tr('AI 비서 역할 수정 · {name}', { name: a.name }), tr('이름과 API 키는 그대로이고, 역할 설명만 바꿔요'), () => el('div', { class: 'modal-body' },
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'assistant-edit-role' }, tr('역할 설명 ') + ' ', el('span', { class: 'optional' }, tr('(선택)'))),
        roleInput,
        el('p', { class: 'field-hint', text: tr('예: 여행 일정 정리 · 예산/동선 · 회의록 요약') })
      ),
      err,
      el('div', { class: 'modal-actions' },
        el('button', { class: 'btn btn-ghost', type: 'button', id: 'btn-assistant-edit-cancel', onClick: closeModal }, tr('취소')),
        saveBtn
      )
    ));
    modal.setAttribute('id', 'assistant-edit-modal');
  }

  async function toggleExternalBot(b) {
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots/' + encodeURIComponent(b.id), { method: 'PATCH', body: { enabled: !b.enabled } });
      updateExternalBotLocal(res.bot);
      toast(res.bot.enabled ? tr('{name}을(를) 다시 켰어요.', { name: b.name }) : tr('{name}을(를) 잠시 껐어요.', { name: b.name }));
    } catch (e) { toast(e.message || tr('바꾸지 못했어요.')); }
  }
  function confirmRemoveExternalBot(b) {
    openConfirm({
      title: tr('{name} 연결을 해제할까요?', { name: b.name }),
      text: tr('이 비서의 방 열쇠는 바로 쓸 수 없게 되고 되돌릴 수 없어요.'),
      confirmLabel: tr('연결 해제'),
      onConfirm: async () => {
        await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots/' + encodeURIComponent(b.id), { method: 'DELETE' });
        await refreshState();
        toast(tr('{name} 연결을 해제했어요.', { name: b.name }));
      },
    });
  }
  function sideAssistantRow(a) {
    const info = el('div', { class: 'side-a-info' },
      el('div', { class: 'side-a-name' }, el('span', { text: a.name }), a.isTeamLead ? el('span', { class: 'badge badge-lead', text: tr('👑 팀장') }) : null, activityPillNode(a.id)),
      el('div', { class: 'side-a-badges' }, respBadgeNode(a, false)),
      el('div', { class: 'side-a-sub', text: (a.roleDesc ? a.roleDesc + ' · ' : '') + assistantStatusText(a) })
    );
    const actions = [];
    if (S.isOwner) {
      actions.push(el('button', {
        class: 'mini-btn', type: 'button',
        title: tr('역할 설명 수정'), 'aria-label': tr('{name} 역할 설명 수정', { name: a.name }),
        onClick: () => openAssistantEditModal(a),
      }, '✏️'));
      if (a.connected) {
        actions.push(el('button', {
          class: 'mini-btn' + (a.isTeamLead ? ' active' : ''), type: 'button',
          title: a.isTeamLead ? tr('팀장 해제') : tr('👑 팀장으로 지정'), 'aria-label': a.isTeamLead ? tr('팀장 해제') : tr('팀장으로 지정'),
          onClick: () => toggleTeamLead(a),
        }, '👑'));
      }
      actions.push(el('button', {
        class: 'mini-btn', type: 'button', title: tr('AI 비서 빼기'), 'aria-label': tr('{name} 빼기', { name: a.name }),
        onClick: () => confirmRemoveAssistant(a),
      }, '✕'));
    }
    return el('div', { class: 'side-assistant', 'data-assistant-id': a.id },
      el('span', { class: 'chip-avatar provider-' + providerClass(a.provider), 'aria-hidden': 'true' }, providerGlyph(a.provider)),
      info,
      actions.length ? el('div', { class: 'side-a-actions' }, actions) : null
    );
  }
  function inviteCard() {
    const url = inviteUrl();
    return el('div', { class: 'side-card', id: 'invite-card' },
      el('div', { class: 'side-head' }, el('h2', { text: tr('초대 링크') })),
      el('div', { class: 'invite-box' },
        el('input', { class: 'invite-input', id: 'invite-url-input', type: 'text', readonly: true, value: url, 'aria-label': tr('초대 링크') }),
        el('button', {
          class: 'btn btn-soft btn-xs', id: 'btn-copy-invite', type: 'button',
          onClick: async () => {
            const ok = await copyText(inviteUrl());
            toast(ok ? tr('초대 링크를 복사했어요.') : tr('복사하지 못했어요. 링크를 길게 눌러 복사해 주세요.'));
          },
        }, tr('복사'))
      ),
      el('div', { class: 'invite-actions' },
        el('span', { class: 'invite-note', text: tr('받은 친구도 이름만 쓰면 들어와요.') }),
        el('button', { class: 'text-btn', id: 'btn-reissue-side', type: 'button', onClick: confirmReissueInvite }, tr('재발급'))
      )
    );
  }
  function renderSidebar() {
    const sb = $('#sidebar');
    if (!sb || !S.room) return;
    clear(sb);
    const aiList = el('div', { id: 'side-assistant-list' });
    const extBots = S.externalBots || [];
    if (!S.assistants.length && !extBots.length) {
      aiList.append(el('p', { class: 'side-empty', text: tr('아직 AI 비서가 없어요.\n[+ 초대]로 제미나이·챗GPT·클로드를 불러와 보세요.') }));
    } else {
      for (const a of S.assistants) aiList.append(sideAssistantRow(a));
      for (const b of extBots) aiList.append(sideExternalBotRow(b));
    }
    sb.append(coreMemoCard());
    sb.append(el('div', { class: 'side-card' },
      el('div', { class: 'side-head' }, el('h2', { text: tr('AI 비서') }), el('button', { class: 'btn btn-soft btn-xs', id: 'side-invite-btn', type: 'button', onClick: () => openAiModal('') }, tr('+ 초대'))),
      aiList
    ));
    const memList = el('div', { id: 'side-member-list' });
    for (const m of S.members) memList.append(memberRow(m));
    sb.append(el('div', { class: 'side-card' },
      el('div', { class: 'side-head' }, el('h2', { text: trp('멤버', 'Members') }), el('span', { class: 'side-count', text: tr('{n}명 · 온라인 {o}명', { n: S.members.length, o: onlineCount() }) })),
      memList
    ));
    if (S.isOwner && S.room.inviteCode) sb.append(inviteCard());
    const tpl = tplL10n(S.room.templateInfo) || { emoji: '💬', name: '' };
    const keepDays = Number(S.room.expiresDays) || 0;
    sb.append(el('div', { class: 'side-card' },
      el('div', { class: 'side-head' }, el('h2', { text: tr('방 정보') })),
      el('p', { class: 'side-foot-note', text: tpl.emoji + ' ' + tpl.name + ' · ' + tr('대화 보관 ') + expiresLabel(keepDays) + '\n' + (keepDays > 0 ? tr('기간이 지난 메시지는 자동으로 지워져요.') : tr('계속 보관이라 자동으로 지워지지 않아요.')) }),
      el('div', { class: 'side-export-row' },
        el('button', { class: 'btn btn-soft btn-xs side-export-btn', id: 'btn-export-md-side', type: 'button', title: tr('대화를 {ext} 파일로 내려받기', { ext: '.md' }), onClick: () => downloadExport('md') }, tr('📥 대화 백업 (.md)')),
        el('button', { class: 'btn btn-soft btn-xs side-export-btn', id: 'btn-export-txt-side', type: 'button', title: tr('대화를 {ext} 파일로 내려받기', { ext: '.txt' }), onClick: () => downloadExport('txt') }, tr('📥 대화 백업 (.txt)'))
      ),
      el('button', { class: 'btn btn-soft btn-xs side-guide-btn', id: 'btn-guide-side', type: 'button', title: tr('📖 초보자 사용 가이드 열기'), onClick: () => openGuide('start') }, tr('📖 사용 가이드'))
    ));
    if (!S.isOwner) {
      sb.append(el('div', { class: 'side-card side-leave-card' },
        el('button', { class: 'btn btn-ghost btn-xs side-leave-btn', id: 'btn-leave-side', type: 'button', onClick: confirmLeaveRoom }, tr('🚪 방 나가기'))
      ));
    }
  }

  /* ── 입력/전송 ───────────────────────────────────────────────────── */
  function insertMention(name) {
    const input = $('#composer-input');
    if (!input) return;
    const cur = input.value;
    const needsSpace = cur && !/\s$/.test(cur);
    input.value = cur + (needsSpace ? ' ' : '') + '@' + name + ' ';
    input.focus();
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) { /* ignore */ }
    autoGrow();
  }
  function autoGrow() {
    const input = $('#composer-input');
    if (!input) return;
    input.style.height = 'auto';
    input.style.height = Math.min(input.scrollHeight, 132) + 'px';
  }

  /* ── 🎤 음성 받아적기 (무료 브라우저 내장 한국어 STT · Web Speech API) ── */
  function voiceRecognitionCtor() {
    try {
      return (typeof window !== 'undefined' && (window.SpeechRecognition || window.webkitSpeechRecognition)) || null;
    } catch (e) { return null; }
  }
  function voiceChipText(v) {
    if (v.interim && v.interim.trim()) return tr('🎤 듣는 중: "{text}"', { text: v.interim.trim() });
    if (v.finalText && v.finalText.trim()) return tr('🎤 듣는 중: "{text}"', { text: v.finalText.trim() });
    return tr('🎤 듣는 중…');
  }
  function setVoiceStatus(text) {
    const chip = $('#voice-status');
    if (!chip) return;
    if (!text) { chip.hidden = true; chip.textContent = ''; return; }
    chip.hidden = false;
    chip.textContent = text;
  }
  function syncVoiceBtn() {
    const btn = $('#btn-voice');
    if (!btn) return;
    const on = !!S.voice.listening;
    if (btn.classList) btn.classList.toggle('listening', on);
    btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    btn.setAttribute('title', on ? tr('듣는 중… 눌러서 중지') : tr('음성으로 입력 (한국어)'));
  }
  /** 확정된 음성 글자만 입력칸 끝에 붙인다 (기존 글자 보존 · 자동 전송 없음) */
  function appendVoiceText(text) {
    const input = $('#composer-input');
    if (!input) return;
    const piece = String(text || '').trim();
    if (!piece) return;
    const cur = String(input.value || '');
    const needsSpace = cur && !/\s$/.test(cur);
    input.value = cur + (needsSpace ? ' ' : '') + piece;
    try { input.setSelectionRange(input.value.length, input.value.length); } catch (e) { /* ignore */ }
    autoGrow();
  }
  /** 마이크 권한 상태('granted' | 'prompt' | 'denied') — 지원 안 하거나 실패하면 '' */
  async function voicePermissionState() {
    try {
      if (typeof navigator === 'undefined' || !navigator.permissions || typeof navigator.permissions.query !== 'function') return '';
      const st = await navigator.permissions.query({ name: 'microphone' });
      return (st && st.state) || '';
    } catch (e) { return ''; }
  }
  /** 권한 확인용으로 잠깐 연 마이크 스트림을 바로 놓아준다 (녹음하지 않음) */
  function voiceReleaseStream(stream) {
    try {
      const tracks = (stream && typeof stream.getTracks === 'function' && stream.getTracks()) || [];
      for (const t of tracks) { try { if (t && typeof t.stop === 'function') t.stop(); } catch (e) { /* ignore */ } }
    } catch (e) { /* ignore */ }
  }
  /** 듣기 상태·UI·인식 객체를 깨끗이 정리한다 (인식 중지 포함, 오류 없음) */
  function stopVoice() {
    const v = S.voice;
    const rec = v.rec;
    v.rec = null;
    v.listening = false;
    v.requesting = false;
    v.reqSeq = (v.reqSeq || 0) + 1;
    v.interim = '';
    v.finalText = '';
    if (rec) {
      try { rec.onresult = null; rec.onerror = null; rec.onend = null; } catch (e) { /* ignore */ }
      try { rec.stop(); } catch (e1) {
        try { rec.abort(); } catch (e2) { /* ignore */ }
      }
    }
    setVoiceStatus('');
    syncVoiceBtn();
  }
  async function toggleVoice() {
    const v = S.voice;
    if (v.listening) { stopVoice(); return; }
    // voiceRequesting 가드 — 권한 팝업을 기다리는 동안 두 번 눌러도 한 번만 요청한다
    if (v.requesting) return;
    const Rec = voiceRecognitionCtor();
    if (!Rec) {
      toast(tr('이 브라우저는 음성 받아적기를 지원하지 않아요. Chrome·Edge나 휴대폰 브라우저를 이용해 주세요.'));
      return;
    }
    const mySeq = (v.reqSeq = (v.reqSeq || 0) + 1);
    // 1) 권한 상태 확인 — 'prompt' 이거나 알 수 없으면 아래에서 브라우저 기본 마이크 허용 팝업을 띄운다
    const perm = await voicePermissionState();
    if (v.reqSeq !== mySeq) return;
    if (perm === 'denied') {
      toast(tr('마이크가 차단돼 있어요. 주소창 왼쪽 아이콘 → 마이크 → 허용으로 바꾼 뒤 새로고침해 주세요.'));
      return;
    }
    // 2) 'prompt' — getUserMedia 로 브라우저 기본 "마이크 허용" 팝업을 바로 띄우고, 받은 마이크는 즉시 놓아준다
    if (perm !== 'granted') {
      const md = (typeof navigator !== 'undefined' && navigator.mediaDevices) || null;
      if (md && typeof md.getUserMedia === 'function') {
        v.requesting = true;
        setVoiceStatus(tr('🎤 마이크 권한을 확인하고 있어요…'));
        let stream = null;
        let gerr = null;
        try { stream = await md.getUserMedia({ audio: true }); } catch (e) { gerr = e || {}; }
        v.requesting = false;
        voiceReleaseStream(stream);
        // 팝업을 기다리는 사이 방을 나갔거나 멈췄으면 인식을 시작하지 않는다
        if (v.reqSeq !== mySeq) { setVoiceStatus(''); return; }
        setVoiceStatus('');
        if (gerr) {
          const name = String(gerr.name || '');
          if (name === 'NotAllowedError' || name === 'PermissionDeniedError') toast(tr('마이크 권한을 허용해 주세요. 이미 차단됐다면 주소창 왼쪽 아이콘 → 마이크 → 허용을 눌러 주세요.'));
          else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') toast(tr('연결된 마이크가 없어요. 마이크 연결을 확인해 주세요.'));
          else if (name === 'AbortError') toast(tr('마이크 권한 확인이 취소됐어요. 다시 눌러 보세요.'));
          else toast(tr('마이크를 켜지 못했어요. 다른 앱이 마이크를 쓰고 있다면 닫고 다시 눌러 보세요.'));
          return;
        }
      }
    }
    if (v.reqSeq !== mySeq) return;
    let rec;
    try { rec = new Rec(); } catch (e) {
      toast(tr('이 브라우저는 음성 받아적기를 지원하지 않아요. Chrome·Edge나 휴대폰 브라우저를 이용해 주세요.'));
      return;
    }
    v.rec = rec;
    v.listening = true;
    v.finalText = '';
    v.interim = '';
    try {
      rec.lang = 'ko-KR';
      rec.interimResults = true;
      rec.continuous = false;
      rec.maxAlternatives = 1;
    } catch (e) { /* ignore */ }
    rec.onresult = (ev) => {
      if (S.voice.rec !== rec) return;
      const results = (ev && ev.results) || [];
      const start = (ev && typeof ev.resultIndex === 'number') ? ev.resultIndex : 0;
      let interim = '';
      let newFinal = '';
      for (let i = start; i < results.length; i++) {
        const r = results[i];
        const txt = r && r[0] ? String(r[0].transcript || '') : '';
        if (r && r.isFinal) newFinal += txt; else interim += txt;
      }
      if (newFinal.trim()) {
        v.finalText = (v.finalText ? v.finalText + ' ' : '') + newFinal.trim();
        v.interim = '';
        appendVoiceText(newFinal);
      } else {
        v.interim = interim;
      }
      setVoiceStatus(voiceChipText(v));
    };
    rec.onerror = (ev) => {
      if (S.voice.rec !== rec) return;
      const code = (ev && ev.error) || '';
      stopVoice();
      if (code === 'not-allowed' || code === 'service-not-allowed') toast(tr('마이크 권한을 허용해 주세요.'));
      else if (code === 'no-speech') toast(tr('말소리가 들리지 않았어요. 다시 눌러 보세요.'));
      else if (code === 'audio-capture') toast(tr('마이크를 찾을 수 없어요. 연결을 확인해 주세요.'));
      else if (code === 'network') toast(tr('음성 인식에 연결하지 못했어요. 잠시 후 다시 눌러 보세요.'));
      else if (code !== 'aborted') toast(tr('음성 인식을 잠시 멈췄어요. 다시 눌러 보세요.'));
    };
    rec.onend = () => {
      if (S.voice.rec !== rec) return;
      S.voice.rec = null;
      S.voice.listening = false;
      S.voice.interim = '';
      S.voice.finalText = '';
      setVoiceStatus('');
      syncVoiceBtn();
    };
    setVoiceStatus(tr('🎤 듣는 중…'));
    syncVoiceBtn();
    try { rec.start(); } catch (e) {
      stopVoice();
      toast(tr('음성 인식을 시작하지 못했어요. 잠시 후 다시 눌러 보세요.'));
    }
  }
  function showComposerAlert(msg) {
    const box = $('#composer-alert');
    if (!box) return;
    clear(box);
    if (!msg) { box.hidden = true; return; }
    box.append(el('span', { 'aria-hidden': 'true' }, '⚠️'), el('span', { text: msg }));
    box.hidden = false;
  }
  async function sendMessage() {
    const input = $('#composer-input');
    const raw = input.value;
    const text = raw.trim();
    const att = S.pendingAttachment;
    if (!text && !att) return;
    stopVoice();
    if (S.uploading) { toast(tr('파일을 올리는 중이에요. 잠시만 기다려 주세요.')); return; }
    showComposerAlert('');
    if (text.length > 4000) { showComposerAlert(tr('메시지가 너무 길어요. 4000자 안으로 적어 주세요.')); return; }
    const btn = $('#btn-send');
    btn.disabled = true;
    try {
      const payload = { body: text };
      if (S.replyTo) payload.replyToId = S.replyTo.id;
      if (att) payload.attachmentId = att.id;
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/messages', { method: 'POST', body: payload });
      input.value = '';
      autoGrow();
      S.pendingAttachment = null;
      renderAttachPreview();
      clearReplyTo();
      addMessage(res.message);
    } catch (e) {
      if (e.code === 'sensitive_blocked') showComposerAlert(e.message);
      else toast(e.message || tr('보내지 못했어요.'));
    } finally {
      btn.disabled = false;
    }
  }
  async function orchestrate() {
    const input = $('#composer-input');
    const prompt = input.value.trim();
    const btn = $('#btn-orchestrate');
    btn.disabled = true;
    try {
      await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/orchestrate', { method: 'POST', body: { prompt } });
      input.value = '';
      autoGrow();
      toast(tr('🧭 팀장 AI가 정리를 시작했어요.'));
    } catch (e) {
      toast(e.message || tr('정리를 시작하지 못했어요.'));
    } finally {
      setTimeout(() => { btn.disabled = false; }, 1500);
    }
  }

  /* ── 팀장 · 비서 관리 ────────────────────────────────────────────── */
  async function toggleTeamLead(a) {
    try {
      const assistantId = a.isTeamLead ? null : a.id;
      const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/team-lead', { method: 'POST', body: { assistantId } });
      applyState(res);
      toast(assistantId ? tr('{name}을(를) 👑 팀장으로 정했어요.', { name: a.name }) : tr('팀장을 해제했어요.'));
    } catch (e) { toast(e.message || tr('팀장을 바꾸지 못했어요.')); }
  }
  function confirmRemoveAssistant(a) {
    openConfirm({
      title: tr('{name}을(를) 뺄까요?', { name: a.name }),
      text: tr('이 비서의 저장된 API 키도 함께 지워지고 되돌릴 수 없어요.'),
      confirmLabel: tr('빼기'),
      onConfirm: async () => {
        await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/assistants/' + encodeURIComponent(a.id), { method: 'DELETE' });
        await refreshState();
        toast(tr('{name}을(를) 뺐어요.', { name: a.name }));
      },
    });
  }
  async function refreshState() {
    if (!S.room || !S.token) return;
    try {
      const data = await api('/api/rooms/' + encodeURIComponent(S.room.id));
      S.isOwner = data.me && data.me.role === 'owner';
      applyState(data);
    } catch (e) { /* ignore */ }
  }
  async function reissueInvite() {
    const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/invite/reissue', { method: 'POST' });
    S.room.inviteCode = res.inviteCode;
    renderAllRoom();
    toast(tr('새 초대 링크를 만들었어요. 예전 링크는 이제 쓸 수 없어요.'));
  }
  function confirmReissueInvite() {
    openConfirm({
      title: tr('초대 링크를 다시 만들까요?'),
      text: tr('지금 쓰고 있는 링크는 바로 쓸 수 없게 돼요. 이미 들어온 사람은 그대로 남아 있어요.'),
      confirmLabel: tr('다시 만들기'),
      onConfirm: reissueInvite,
    });
  }

  /* ── 모달 공통 ───────────────────────────────────────────────────── */
  function closeModal() {
    const root = $('#modal-root');
    if (root) { root.hidden = true; clear(root); }
    S.modal = null; S.confirm = null;
  }
  function openConfirm(opts) {
    S.confirm = opts;
    const root = $('#modal-root');
    root.hidden = false;
    clear(root);
    const confirmBtn = el('button', { class: 'btn btn-danger', type: 'button', text: opts.confirmLabel || tr('확인') });
    confirmBtn.addEventListener('click', async () => {
      confirmBtn.disabled = true;
      try {
        await opts.onConfirm();
        if (S.confirm === opts) closeModal();
      } catch (e) {
        toast(e.message || tr('실패했어요.'));
        confirmBtn.disabled = false;
      }
    });
    root.append(el('div', { class: 'modal modal-sm', role: 'dialog', 'aria-modal': 'true', 'aria-label': opts.title },
      el('div', { class: 'modal-head' },
        el('div', {}, el('h2', { class: 'modal-title', text: opts.title }), opts.text ? el('p', { class: 'modal-sub', text: opts.text }) : null),
        el('button', { class: 'modal-close', type: 'button', 'aria-label': tr('닫기'), onClick: closeModal }, '✕')
      ),
      el('div', { class: 'modal-body' },
        el('div', { class: 'confirm-actions' },
          el('button', { class: 'btn btn-ghost', type: 'button', id: 'btn-confirm-cancel', onClick: closeModal }, tr('취소')),
          confirmBtn
        )
      )
    ));
  }
  function modalShell(title, sub, buildBody, opts) {
    const root = $('#modal-root');
    root.hidden = false;
    clear(root);
    const modal = el('div', { class: 'modal' + (opts && opts.wide ? ' modal-wide' : ''), role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
      el('div', { class: 'modal-head' },
        el('div', {}, el('h2', { class: 'modal-title', text: title }), sub ? el('p', { class: 'modal-sub', text: sub }) : null),
        el('button', { class: 'modal-close', type: 'button', 'aria-label': tr('닫기'), onClick: closeModal }, '✕')
      ),
      buildBody()
    );
    root.append(modal);
    return modal;
  }
  function closeOnBackdrop() {
    const root = $('#modal-root');
    if (!root) return;
    root.addEventListener('click', (ev) => {
      if (ev.target === root && !S.closedByOwner) closeModal();
    });
  }

  /* ── 📖 초보자 사용 가이드 (쉬운 말 6개 섹션 · 아코디언 + 목차 · 2027-01-01 최신 기능 반영) ── */
  const GUIDE_SECTIONS = [
    {
      id: 'start', emoji: '🚀', nav: '30초 시작하기', title: '30초 시작하기 (방 만들기 · 다시 들어오기 · Google 로그인)',
      steps: [
        '**이름만 적어요.** 가입·비밀번호 없이 [내 이름] 칸에 이름만 쓰면 돼요.',
        '**방 종류를 골라요.** 여행 계획 · 글쓰기/기획 · 찬반 토론 · 업무 회의 · 자유 방 중 하나를 고르고 **[방 만들기 →]**를 눌러요. 방 이름은 비워도 되고, 보관 기간(기본 30일)도 여기서 골라요.',
        '**친구를 초대해요 · 초대 링크로 들어오기.** 오른쪽 [초대 링크]의 **[복사]**를 눌러 카톡으로 보내면, 링크를 받은 친구도 이름만 쓰고 바로 들어와요.',
        '**다시 들어오기 — ▶ 마지막 방 이어하기.** 첫 화면 맨 위의 **[▶ 마지막 방 이어하기]** 카드를 누르면 가장 최근에 들어간 방으로 바로 들어가요. **[내 방 목록]**에는 최근에 들어간 순서대로 보여요.',
        '**방이 1개면 이어하기 카드 1장만** 깔끔하게 보여요. 방이 2개 이상이면 이어하기 카드 아래에 [다른 방] 목록이 붙어요. 카드 옆 **[×]**는 내 목록에서만 빼는 버튼이라 **방 대화는 그대로 남아 있어요.** (다시 들어가려면 초대 링크가 필요해요)',
        '**Google 로그인 (선택).** 첫 화면 오른쪽 위 **[Google 로그인]**을 누르면 PC·모바일 **기기끼리 내 방 목록이 자동으로 동기화(☁️)**돼요. 로그인 없이도 모든 기능을 그대로 쓸 수 있어요.',
        '**잠깐 나가기 · 정리하기.** 채팅방 위 **[← 홈]**은 방을 나가지 않고 첫 화면으로만 돌아가요. 일반 멤버는 **[방 나가기]**, 방장(만든 사람)은 **[방 없애기]**로 정리해요. 방장은 나가는 대신 방을 없애요.',
      ],
      tips: [
        { kind: 'secure', text: '🔑 로그인 없이 만든 방은 브라우저 데이터를 지우면 방 열쇠를 잃을 수 있어요. **Google 로그인**으로 자동 백업하거나 방 링크를 따로 저장해 두세요.' },
        { kind: '', text: '💡 초대 링크는 곧 방 열쇠예요. 새 링크로 바꾸려면 [재발급]을 눌러요. (예전 링크는 바로 쓸 수 없게 돼요)' },
      ],
    },
    {
      id: 'theme', emoji: '☀️', nav: '화면·테마', title: '화면 테마 & 모바일 편의 (라이트 / 다크 모드)',
      steps: [
        '첫 화면과 대화방 위쪽의 **☀️ 라이트 / 🌙 다크** 버튼을 누르면 화면 테마가 바로 바뀌어요. 지금 다크 모드면 ☀️ **라이트**로, 라이트 모드면 🌙 **다크**로 바뀌어요.',
        '고른 테마는 **새로고침해도 그대로 유지돼요.** (처음에는 다크 모드로 시작해요)',
        '**모바일에서는 입력창이 화면 아래에 고정돼요.** 메시지를 길게 써도 입력칸이 항상 손 닿는 곳에 있어요.',
        '**모바일에서 할 일 보드는 접었다 펼칠 수 있어요.** [할 일 보드] 제목 줄을 누르면 접히고 펼쳐지고, 접었을 때도 첫 번째 할 일만 살짝 보여요. 접은 상태는 기억돼요.',
      ],
      tips: [
        { kind: '', text: '💡 밝은 곳에서 잘 보이는 화면이 편하면 ☀️ 라이트, 눈이 편한 어두운 화면을 좋아하면 🌙 다크를 골라요.' },
      ],
    },
    {
      id: 'api', emoji: '🤖', nav: 'AI 비서 초대', title: 'AI 비서 초대 & 응답 상태 배지',
      steps: [
        '채팅방 위 **[🤖 AI 초대]**를 눌러요. 초대 방법은 세 가지예요 — **[🔑 내 API 키] · [🔌 외부 비서 초대] · [📋 복붙 중계]**.',
        '**[🔑 내 API 키]** — **Gemini**(무료 키 가능) · **ChatGPT**(OpenAI) · **Claude** 중 하나를 고르고, 입력칸 위의 **공식 발급 링크**에서 키를 만든 뒤 복사해 붙여넣고 **[연결하기]**를 눌러요. 이제 **@이름**으로 부르면 1~3초 만에 답하고, 답변이 글자 단위로 실시간 스트리밍돼요.',
        '**[📋 복붙 중계]** — API 키가 없어도 괜찮아요. 평소 쓰는 챗GPT·제미나이에 대화를 복사해 옮기고, 받은 답을 이 방에 붙여 넣을 수 있어요.',
        '**[🔌 외부 비서 초대]** — 피클 · 뮤즈 · 클로드 · 기타 중 하나를 고르고 **[연결 문구 만들기]**를 눌러요. 나온 **한 줄 문구**를 **[📋 한 줄 문구 복사]**로 복사해서 그 비서 앱의 대화창에 붙여넣고 보내요. (방장만 만들 수 있어요)',
        '**응답 상태 배지 읽는 법** — 비서 이름 옆 배지를 보면 그 비서가 어떻게 답하는지 알 수 있어요. 아래 표를 참고해요.',
      ],
      /* 📮 우편물 주소 비유 (2027-01-02) — 우리 집 주소(받는 곳) ↔ 상대방 집 주소(보내는 곳), 딱 3가지 경우 */
      postbox: {
        title: '📮 우편물 주소로 이해하기',
        lead: '주소는 딱 두 개! **🏠 우리 집 주소**(받는 곳)와 **🏡 상대방 집 주소**(보내는 곳)예요.',
        rows: [
          { slot: '상대방 플랫폼 칸', addr: '🏠 우리 집 주소', tag: '받는 곳', sub: '밖 → 비서톡으로 글을 받을 때 · **내 전용 연결 주소**' },
          { slot: '비서톡 외부 비서 웹훅 칸', addr: '🏡 상대방 집 주소', tag: '보내는 곳', sub: '비서톡 → 밖으로 알림을 보낼 때' },
        ],
        casesTitle: '딱 3가지 경우만 기억하세요',
        columns: ['이런 경우', '상대방 플랫폼 칸', '비서톡 외부 비서 웹훅 칸'],
        cases: [
          { when: '① 밖 → 비서톡 · 글만 넣을 때', other: '🏠 우리 집 주소', biseo: '비워 둠' },
          { when: '② 비서톡 → 밖 · 알림만 보낼 때', other: '비워 둠', biseo: '🏡 상대방 집 주소' },
          { when: '③ 양쪽으로 주고받을 때', other: '🏠 우리 집 주소', biseo: '🏡 상대방 집 주소' },
        ],
        wakeTitle: '💡 AI 바로 깨우기!',
        wake: '외부 도구가 **내 전용 연결 주소**로 **최종보스** 메시지를 보내면, 비서톡 웹훅 칸을 **비워 둬도** 방에 초대된 **Gemini · ChatGPT · Claude**(**AI 초대 → 내 API 키**로 넣은 AI)가 **1~3초 만에** 답장해요! (회의 중이거나 메시지에 **@제미나이**처럼 이름을 부를 때) · **피클 · 뮤즈** 같은 외부 앱 AI는 약 **5~10분 주기**로 방을 확인해요.',
        foot: '🛡️ **우리 집 주소**를 비서톡 외부 비서 웹훅 칸에 넣으면 편지가 나갔다 되돌아오니 넣지 마세요! (저장이 막혀 있어요)',
      },
      /* 📈 트레이딩뷰 알림 연동 실전 예시 (2027-01-02) — 밖의 신호 → 비서톡 방 → 내 API 키 AI 1~3초 브리핑 */
      tv: {
        title: '📈 트레이딩뷰 알림 연동 실전 예시',
        why: '특히 **트레이딩뷰**에서 **시세·매수/매도 신호**가 뜰 때(밖에서 사건이 터질 때) 비서톡 방으로 **자동 알림**을 보내고, 방에 초대된 **내 API 키 AI(@제미나이 등)**가 **1~3초 만에** 짧게 분석하게 하는 대표 실전 예시예요.',
        steps: [
          '**비서톡 로그인 → 🔌 내 전용 연결 주소 복사** — 트레이딩뷰 알림의 **Webhook URL** 칸에만 붙여넣어요. (비서톡의 **외부 비서 웹훅 칸은 비워 둬요**)',
          '트레이딩뷰 알림의 **Message** 칸에 아래 JSON을 그대로 붙여넣어요. **roomId**는 내 방 주소 `?room=` 뒤 값을 넣어요. ([🔌 내 전용 연결 주소] → **복붙·다운로드용 설정 만들기**에서 내 방 ID가 자동으로 채워진 JSON을 바로 만들 수 있어요)',
          '메시지에 **@제미나이**처럼 이름을 넣거나 **회의 중**이면 AI가 **1~3초 안에** 자동 답장해요.',
        ],
        codeLabel: '트레이딩뷰 Message 칸에 붙여넣을 JSON',
        notes: [
          '`tv-{{timenow}}` 는 트레이딩뷰가 보낼 때마다 시각으로 바꿔 주는 번호예요. 같은 신호가 두 번 들어와도 한 번만 처리되게 막아 줘요. 그대로 두면 돼요.',
          '실제 내 연결 주소(열쇠가 든 주소)는 이 가이드에 적지 않아요. 주소는 **나만** 보고 다른 사람에게 보내지 마세요.',
          '※ 참고용 알림 정리 예시이며 **투자 조언이 아니에요.**',
        ],
      },
      rows: [
        { label: '🧭 웹훅 주소, 언제 넣나요?', text: '**피클 · 뮤즈(외부 앱 비서)** → **비워 두세요!** 주기 확인으로 답장해요. · **제미나이 · 클로드 · 챗지피티** → 웹훅 필요 없어요! **[🤖 AI 초대] → [🔑 내 API 키]** 탭에 API 키만 넣으면 1~3초 실시간 답장. · **Make · Zapier · 직접 만든 자동화 도구** → 이때만 **내 전용 연결 주소**를 **그 도구 쪽**에 붙여 넣어요.' },
        { label: '⚡ 즉시 응답', text: '**내 API 키**로 연결한 AI(제미나이·챗GPT·클로드)예요. 부르면 1~3초 만에 실시간으로 답해요.' },
        { label: '⏱ 주기 확인', text: '피클(5분)·뮤즈(10분)처럼 정해진 주기에 방을 확인하는 **외부 비서**예요. 옆에 마지막으로 확인한 시각(방금 확인 · 3분 전 확인 등)이 함께 보여요.' },
        { label: '🛠️ 작업 중 / ✅ 완료', text: '비서가 오래 걸리는 일을 하는 중이면 🛠️ 작업 중, 끝나면 ✅ 완료 배지가 붙어요.' },
        { label: '✏️ 역할·권한 수정', text: '비서 옆 **[✏️]** 버튼으로 역할 설명과 권한(읽기만 / 읽고 쓰기)을 초대한 뒤에도 언제든 바꿀 수 있어요. 외부 비서는 [⏸ 잠시 끄기] · [▶ 다시 켜기]도 돼요.' },
        { label: '🔔 웹훅 알림', text: '**개발자용 선택 기능**이에요. 직접 서버를 운영하는 사람이 자기 서버 주소를 적어 두면 새 메시지·회의 시작·회의 종료를 그 주소로 알려 줘요. 초보자·비전공자이거나 피클·뮤즈를 연결할 때는 **아예 비워 두면 돼요.** 비워 둬도 방 대화·회의록·외부 비서 연결은 정상적으로 작동해요.' },
        { label: '🔌 내 전용 연결 주소', text: '**Google 로그인**을 한 뒤 첫 화면 위 **[🔌 내 전용 연결 주소]**나 방 설정의 **[🔌 내 전용 연결 주소]**에서 만들 수 있어요. ① 주소 만들기 → ② 복사하기 → ③ 연결할 자동화 도구에 붙여넣기, 세 단계면 끝나요. **선택 기능**이라 일반 채팅·\'내 API 키\' AI는 설정 없이 바로 돼요.' },
      ],
      tips: [
        { kind: 'warn', text: '💡 피클·뮤즈 같은 **외부 앱 AI**는 앱 쪽에 외부에서 실시간 신호를 바로 밀어 넣는 입구가 열려 있지 않아서, 웹훅을 켜더라도 **실시간 즉시 답장이 안 될 수 있어요.** 대신 **주기적으로 방을 직접 확인(약 5~10분)**해서 답장해요. **1~3초 실시간 답장**이 필요하면 **\'내 API 키\'(Gemini · ChatGPT · Claude)** 비서를, **실시간 외부 자동화 연결**이 필요하면 웹훅·실시간 스트림(`GET /api/ext/stream`)을 지원하는 봇을 쓰면 돼요.' },
        { kind: 'secure', text: '🔒 붙여넣은 API 키는 서버에서 암호화해 저장하고, 다시는 화면에 보여 주지 않아요. (••••로 가려져요)' },
        { kind: 'warn', text: '⚠️ Gemini 무료 키는 **만 18세 이상**만 발급받을 수 있고, 입력한 내용이 구글 서비스 개선(학습)에 쓰일 수 있어요.' },
        { kind: 'warn', text: '🙏 **솔직히 말하면**, 외부 개인 비서는 아직 1초 즉시 푸시가 안 돼요. 그래서 그 비서 앱에서 **"5~10분마다 방 확인해 줘"** 루틴을 켜 두거나, 필요할 때 **"방 확인해 줘"**라고 부르면 방을 읽고 답장해요.' },
        { kind: 'secure', text: '🔐 연결 문구의 `b_...` 열쇠랑 주소창의 `k=...` 방장 열쇠는 다른 사람이나 캡처에 안 보이게 가려 주세요! 문구는 만드는 순간 한 번만 보여요.' },
        { kind: 'dev', text: '🛠 **개발자용 안내** — 내 API 키 AI는 SSE 실시간 스트리밍으로 답하고, 외부 비서는 `GET /api/ext/stream` 스트림이나 연결 주소(MCP)로 연결할 수 있어요. 웹훅 서명 비밀값을 적으면 받는 서버에서 `X-Biseo-Signature`(HMAC-SHA256)로 진짜 비서톡에서 보낸 알림인지 확인할 수 있어요. **일반 사용자는 신경 쓰지 않아도 돼요.**' },
      ],
      more: { href: '/guides/connect-claude-gemini-codex.html', label: '🔗 클로드 · Gemini CLI · Codex CLI 원클릭 연결 — 복사 한 번으로 끝내는 쉬운 가이드' },
    },
    {
      id: 'meeting', emoji: '🟢', nav: '회의 모드', title: '회의 모드 · 할 일 보드 · 핵심 메모 · 공유 카드',
      steps: [
        '방장이 채팅방 위 **[🟢 회의 시작]**을 눌러요. (방장만 보여요) 이제 방장이 한마디 할 때마다 연결된 **내 API 키** AI들이 알아서 줄줄이 답해요. @이름을 찍으면 그 AI만 답해요.',
        '**"회의 끝내자"**라고 말하거나 **[⏹ 회의 종료]**를 누르면 **📋 회의록**을 정리해 줘요. 회의록은 **[결론 / 담당자 / 기한 / 다음 행동]** 양식으로 정리돼요.',
        '**긴 회의록은 결론 카드만 먼저 보여 줘요.** 🎯 결론 · 👤 담당자 · 📅 기한 · ✅ 다음 행동을 맨 위에 요약해 주고, **[📋 전체 회의록 보기]**를 누르면 전체 내용이 펼쳐져요.',
        'AI 옆 **👑 왕관 버튼** 한 번이면 팀장 지정 끝! 팀장이 있으면 **[🧭 다 같이 정리해 줘]**를 눌러 다른 AI 의견을 모아 결론을 쓸 수 있어요.',
      ],
      rows: [
        { label: '✅ 할 일 보드', text: '채팅 위에 고정된 보드예요. [＋ 할 일]로 추가하고, 체크박스로 완료 표시, 담당자·기한 적기, 내용을 눌러 바로 고치기가 돼요. **회의를 끝내면 회의록의 할 일이 자동으로 담겨요.**' },
        { label: '📌 핵심 메모', text: '장기 프로젝트의 목표·규칙처럼 AI가 **항상 기억해야 할 내용**을 방장이 고정해요. 적어 두면 AI 답변과 회의록에 자동으로 반영돼요. (최대 2000자 · 멤버는 보기만)' },
        { label: '🔗 공유 카드', text: '방장이 회의록 말풍선의 **[🔗 공유 카드]**를 누르면 읽기 전용 링크(`/s/...`)가 만들어지고 복사돼요. 방 열쇠·초대 코드·토큰 없이 그 회의록만 보여 주고, 방 설정의 [🔗 공유한 회의록 카드]에서 언제든 **[취소]**할 수 있어요.' },
      ],
      tips: [
        { kind: '', text: '💡 회의 중 잠시 멈추고 싶으면 **[🤖 자동 호출 OFF]**를 눌러요. 연결된 AI가 없어도 가짜 답 없이 기본 회의록(일시·참여자·발언 수)을 정리해 줘요.' },
      ],
    },
    {
      id: 'tools', emoji: '🧰', nav: '보관·편의 기능', title: '보관 · 백업 · 대화 편의 기능',
      rows: [
        { label: '♾ 계속 보관', text: '방 설정의 [대화 보관 기간]에서 **1일 · 7일 · 30일 · 90일 · ♾ 계속 보관** 중 하나를 고를 수 있어요. **♾ 계속 보관**을 고르면 메시지와 첨부파일이 자동으로 지워지지 않아요. (방장만 바꿀 수 있어요)' },
        { label: '📥 대화 백업', text: '방 설정이나 사이드바 방 정보의 **[📥 대화 백업 (.md)] · [📥 대화 백업 (.txt)]**를 누르면 지금까지의 대화를 파일 하나로 내려받아요. 회의록·핵심 메모·할 일 보드도 함께 담겨요.' },
        { label: '🔍 검색', text: '헤더의 🔍 버튼을 누르고 본문·작성자·파일명으로 대화를 찾아요. 결과를 누르면 그 메시지로 쏙 이동해요.' },
        { label: '↩ 답장', text: '말풍선의 [↩ 답장]을 누르면 인용돼요. 인용 상자를 누르면 원문으로 이동해요.' },
        { label: '📋 복사 · 마크다운', text: 'AI 답변의 [📋 복사]를 누르면 원문 그대로 클립보드에 담겨요. AI 답변은 제목·목록·굵게 같은 **마크다운** 서식으로 보기 쉽게 표시돼요.' },
        { label: '📎 사진/파일 첨부', text: '사진(png·jpg·webp·gif)과 문서(pdf·txt·md·csv·json·xlsx·docx·hwp)를 **최대 10MB**까지 올려요. 실행 파일(.exe 등)은 자동으로 차단돼요.' },
        { label: '🎤 음성 받아적기', text: '입력창 옆 **🎤** 버튼을 누르고 말하면 한국어 음성이 글자로 입력돼요. **보내기 전에 확인·수정**할 수 있고, 무료예요. (Chrome·Edge나 휴대폰 브라우저 권장)' },
        { label: '🔔 알림', text: '헤더의 [🔕]를 눌러 켜 두면 폰에서도 새 글 알림(웹 푸시)이 와요. (브라우저 알림 허용을 눌러 주세요)' },
      ],
      tips: [
        { kind: '', text: '💡 보관 기간이 지난 메시지는 첨부파일까지 자동으로 지워져요. 오래 남기고 싶은 방은 **♾ 계속 보관**을 골라 두세요.' },
      ],
    },
    {
      id: 'faq', emoji: '❓', nav: '보안·FAQ', title: '보안 · 자주 묻는 질문 (FAQ)',
      faqs: [
        { q: '피클·뮤즈 원래 채팅방으로 자동 전송되나요?', a: '피클·뮤즈 같은 **외부 앱 AI**는 앱 쪽에 외부에서 실시간 신호를 바로 밀어 넣는 입구가 열려 있지 않아서, 웹훅을 켜더라도 **실시간 즉시 답장이 안 될 수 있어요.** 대신 그 AI가 **주기적으로 방을 직접 확인(약 5~10분)**해서 답장해요. **1~3초 실시간 답장**이 필요하면 **\'내 API 키\'(Gemini · ChatGPT · Claude)** 비서를, **실시간 외부 자동화 연결**이 필요하면 웹훅·실시간 스트림(`GET /api/ext/stream`)을 지원하는 봇을 쓰면 돼요. **내 API 키**로 연결한 AI는 실시간으로 1~3초 만에 답해요.' },
        { q: '외부 비서(뮤즈·피클)를 꼭 앱 켜 둬야 하나요?', a: '외부 비서는 그 비서 앱이 방을 확인할 때 답해요. 그래서 앱에서 **"5~10분마다 방 확인해 줘"** 루틴을 켜 두거나 필요할 때 **"방 확인해 줘"**라고 불러 주세요. 1초 즉시 답장을 원하면 **[🤖 AI 초대 → 🔑 내 API 키]**로 연결하면 돼요.' },
        { q: '웹훅 주소나 서명 비밀값은 어디서 받나요?', a: '직접 서버를 운영하는 **개발자가 직접 만드는 주소**예요. 일반 사용자나 피클·뮤즈를 연결만 하는 분은 **비워 두면 돼요.** 비워 둬도 방 대화·회의록·외부 비서 연결은 모두 정상적으로 작동해요.' },
        { q: '열쇠를 잘못 입력했다고 나와요.', a: '연결 문구에서 `b_`로 시작하는 열쇠 **전체**를 앞뒤 공백·줄바꿈 없이 한 번에 복사했는지 확인해 주세요. 열쇠가 사라졌다면 방장이 **[연결 문구 만들기]**로 새로 만들면 돼요.' },
        { q: '대화 기록은 언제까지 남나요?', a: '방 설정의 **보관 기간(1 · 7 · 30 · 90일, 또는 ♾ 계속 보관)**이 지나면 메시지와 첨부파일까지 자동으로 지워져요. **♾ 계속 보관**을 고르면 자동으로 지워지지 않아요. 기간은 방장이 ⚙️ 설정에서 바꿀 수 있어요.' },
        { q: '실시간 1초 답장은 어떻게 쓰나요?', a: '**[🤖 AI 초대 → 🔑 내 API 키]**에서 **Gemini**(무료 키 가능) · ChatGPT · Claude 키를 붙여넣어 연결하면 1~3초 만에 답해요. 키가 없으면 **[📋 복붙 중계]**로 대화를 복사해 옮길 수 있어요.' },
        { q: '내 방 목록에서 ×를 눌렀는데 대화가 사라지나요?', a: '아니요. **[×]**는 내 목록에서만 빼는 버튼이라 **방 대화는 그대로 남아요.** 다시 들어가려면 방장에게 초대 링크를 받아 주세요.' },
        { q: '공유 카드 링크를 받은 사람도 방에 들어올 수 있나요?', a: '아니요. 공유 카드는 **읽기 전용**이라 그 회의록만 보여요. 방 열쇠·초대 코드·토큰은 들어 있지 않고, 방장이 **[취소]**하면 링크가 바로 열리지 않아요.' },
      ],
      tips: [
        { kind: 'secure', text: '🔐 주소창의 `k=...` 방장 열쇠와 `b_...` 외부 비서 열쇠는 다른 사람에게 보여 주지 마세요. 화면 캡처를 공유할 때는 **주소창을 가려** 주세요!' },
        { kind: '', text: '🛠️ **관리자 페이지** — Google 계정으로 **관리자 로그인**을 했을 때만 첫 화면에 [🛠️ 관리자] 버튼이 보여요. 일반 사용자에게는 보이지 않아요.' },
      ],
    },
  ];

  /** 📈 트레이딩뷰 알림 예시 JSON — roomId 만 내 방 ID로 바꿔 트레이딩뷰 Message 칸에 붙여넣는다 */
  const GUIDE_TV_JSON = '{"roomId":"내방ID","sender":"최종보스","messageId":"tv-{{timenow}}","body":"@제미나이 {{ticker}} {{close}} 매수 신호 발생! 짧게 분석해 줘"}';

  /** 가이드 본문의 **굵게** · `열쇠` 표시만 DOM 노드로 안전하게 바꾼다 (innerHTML 미사용) */
  function guideRichNodes(text) {
    const s = String(text || '');
    const out = [];
    const re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    let last = 0;
    let m;
    while ((m = re.exec(s))) {
      if (m.index > last) out.push(s.slice(last, m.index));
      const tok = m[0];
      if (tok.slice(0, 2) === '**') out.push(el('strong', { text: tok.slice(2, -2) }));
      else out.push(el('code', { class: 'guide-key', text: tok.slice(1, -1) }));
      last = m.index + tok.length;
    }
    if (last < s.length) out.push(s.slice(last));
    return out;
  }

  /** 📮 우편물 주소 비유 카드 — 우리 집 주소(받는 곳) / 상대방 집 주소(보내는 곳) + 딱 3가지 경우 */
  function guidePostboxNode(pb) {
    const cols = (pb.columns || []).map((c) => tr(c));
    const addrRow = (r, kind) => el('div', { class: 'guide-postbox-addr ' + kind },
      el('span', { class: 'guide-postbox-slot', text: tr(r.slot) }),
      el('span', { class: 'guide-postbox-to' },
        el('span', { class: 'guide-postbox-arrow', 'aria-hidden': 'true', text: '←' }),
        el('span', { class: 'guide-postbox-house' }, ...guideRichNodes(tr(r.addr)), ' ', el('em', { class: 'guide-postbox-tag', text: tr(r.tag) }))
      ),
      el('span', { class: 'guide-postbox-sub' }, ...guideRichNodes(tr(r.sub)))
    );
    const caseRow = (cells, head) => el('div', { class: 'guide-postbox-row' + (head ? ' head' : ''), role: 'row' },
      cells.map((c, i) => el('span', {
        class: 'guide-postbox-cell', role: head ? 'columnheader' : 'cell',
        'data-label': head ? '' : cols[i],
      }, ...(head ? [tr(c)] : guideRichNodes(tr(c)))))
    );
    return el('div', { class: 'guide-postbox', id: 'guide-postbox' },
      el('div', { class: 'guide-postbox-title', text: tr(pb.title) }),
      el('p', { class: 'guide-postbox-lead' }, ...guideRichNodes(tr(pb.lead))),
      el('div', { class: 'guide-postbox-addrs' }, addrRow(pb.rows[0], 'ours'), addrRow(pb.rows[1], 'theirs')),
      el('div', { class: 'guide-postbox-cases-title', text: tr(pb.casesTitle) }),
      el('div', { class: 'guide-postbox-table', role: 'table', 'aria-label': tr(pb.casesTitle) },
        caseRow(pb.columns, true),
        pb.cases.map((c) => caseRow([c.when, c.other, c.biseo], false))
      ),
      el('div', { class: 'guide-postbox-wake' },
        el('strong', { class: 'guide-postbox-wake-title', text: tr(pb.wakeTitle) }), ' ',
        ...guideRichNodes(tr(pb.wake))
      ),
      el('p', { class: 'guide-postbox-foot' }, ...guideRichNodes(tr(pb.foot)))
    );
  }

  /** 📈 트레이딩뷰 알림 연동 실전 예시 카드 — 3단계 · 복사용 JSON · 주의사항 (2027-01-02) */
  function guideTradingviewNode(tv) {
    const copyBtn = el('button', { class: 'btn btn-soft btn-xs guide-tv-copy', id: 'btn-guide-tv-copy', type: 'button', onClick: async () => {
      const ok = await copyText(GUIDE_TV_JSON);
      toast(ok ? tr('트레이딩뷰 예시 JSON을 복사했어요.') : tr('복사하지 못했어요. JSON을 길게 눌러 직접 복사해 주세요.'));
    } }, tr('📋 예시 JSON 복사'));
    return el('div', { class: 'guide-tv', id: 'guide-tradingview' },
      el('div', { class: 'guide-tv-title', text: tr(tv.title) }),
      el('p', { class: 'guide-tv-why' }, ...guideRichNodes(tr(tv.why))),
      el('ol', { class: 'guide-tv-steps' }, tv.steps.map((s, i) => el('li', { class: 'guide-tv-step' },
        el('span', { class: 'guide-tv-step-num', 'aria-hidden': 'true', text: String(i + 1) }),
        el('span', { class: 'guide-tv-step-text' }, ...guideRichNodes(tr(s)))
      ))),
      el('div', { class: 'guide-tv-codehead' },
        el('span', { class: 'guide-tv-codehead-label', text: tr(tv.codeLabel) }),
        copyBtn
      ),
      el('pre', { class: 'guide-tv-code', id: 'guide-tv-json', text: GUIDE_TV_JSON }),
      el('ul', { class: 'guide-tv-notes' }, tv.notes.map((n) => el('li', { class: 'guide-tv-note' }, ...guideRichNodes(tr(n)))))
    );
  }

  function guidePanelContent(sec) {
    const kids = [];
    if (sec.steps && sec.steps.length) {
      kids.push(el('ol', { class: 'guide-steps' }, sec.steps.map((st, i) => el('li', { class: 'guide-step' },
        el('span', { class: 'guide-step-num', 'aria-hidden': 'true', text: String(i + 1) }),
        el('span', { class: 'guide-step-text' }, ...guideRichNodes(tr(st)))
      ))));
    }
    if (sec.postbox) kids.push(guidePostboxNode(sec.postbox));
    if (sec.tv) kids.push(guideTradingviewNode(sec.tv));
    if (sec.rows && sec.rows.length) {
      kids.push(el('div', { class: 'guide-rows' }, sec.rows.map((r) => el('div', { class: 'guide-row' },
        el('span', { class: 'guide-row-label', text: tr(r.label) }),
        el('span', { class: 'guide-row-text' }, ...guideRichNodes(tr(r.text)))
      ))));
    }
    if (sec.faqs && sec.faqs.length) {
      kids.push(el('div', { class: 'guide-faq' }, sec.faqs.map((f, i) => el('div', { class: 'guide-faq-item', 'data-guide-faq': String(i + 1) },
        el('div', { class: 'guide-faq-q' }, el('span', { class: 'guide-faq-mark', 'aria-hidden': 'true', text: 'Q' }), el('span', {}, ...guideRichNodes(tr(f.q)))),
        el('div', { class: 'guide-faq-a' }, el('span', { class: 'guide-faq-mark', 'aria-hidden': 'true', text: 'A' }), el('span', {}, ...guideRichNodes(tr(f.a))))
      ))));
    }
    (sec.tips || []).forEach((t) => {
      kids.push(el('div', { class: 'guide-tipbox' + (t.kind ? ' ' + t.kind : '') }, ...guideRichNodes(tr(t.text))));
    });
    if (sec.more && sec.more.href) {
      kids.push(el('p', { class: 'guide-more-link-row' },
        el('a', { class: 'guide-more-link', id: 'guide-more-' + sec.id, href: sec.more.href, target: '_blank', rel: 'noopener noreferrer', text: tr(sec.more.label) })
      ));
    }
    return kids;
  }

  function openGuide(startId) {
    S.modal = { type: 'guide', openId: startId || '' };
    let openId = startId || (GUIDE_SECTIONS[0] && GUIDE_SECTIONS[0].id) || '';
    const navBtns = new Map();
    const items = new Map();
    const nav = el('div', { class: 'guide-nav', id: 'guide-nav', 'aria-label': tr('가이드 목차') });
    const list = el('div', { class: 'guide-list', id: 'guide-list' });
    GUIDE_SECTIONS.forEach((sec) => {
      const navBtn = el('button', {
        class: 'guide-nav-btn', type: 'button', 'data-guide-target': sec.id, 'aria-pressed': 'false',
        title: tr('{title} 로 이동', { title: tr(sec.title) }),
        onClick: () => { setOpen(sec.id); scrollGuideTo(items.get(sec.id).wrap); },
      }, el('span', { class: 'guide-nav-emoji', 'aria-hidden': 'true', text: sec.emoji }),
        el('span', { class: 'guide-nav-text', text: tr(sec.nav || sec.title) }));
      navBtns.set(sec.id, navBtn);
      nav.append(navBtn);
      const head = el('button', {
        class: 'guide-head', type: 'button', id: 'guide-head-' + sec.id, 'data-guide-head': sec.id,
        'aria-expanded': 'false', 'aria-controls': 'guide-panel-' + sec.id,
        onClick: () => setOpen(openId === sec.id ? '' : sec.id),
      }, el('span', { class: 'guide-num', 'aria-hidden': 'true', text: sec.emoji }),
        el('span', { class: 'guide-title', text: tr(sec.title) }),
        el('span', { class: 'guide-chev', 'aria-hidden': 'true', text: '▾' }));
      const panel = el('div', {
        class: 'guide-panel', id: 'guide-panel-' + sec.id, role: 'region', 'aria-labelledby': 'guide-head-' + sec.id,
      }, guidePanelContent(sec));
      const wrap = el('div', { class: 'guide-item', id: 'guide-item-' + sec.id, 'data-guide-section': sec.id }, head, panel);
      items.set(sec.id, { wrap, head, panel, navBtn });
      list.append(wrap);
    });
    function setOpen(id) {
      openId = id || '';
      if (S.modal && S.modal.type === 'guide') S.modal.openId = openId;
      items.forEach((it, sid) => {
        const on = sid === openId;
        it.wrap.classList.toggle('open', on);
        it.head.setAttribute('aria-expanded', on ? 'true' : 'false');
        it.panel.hidden = !on;
        it.navBtn.classList.toggle('active', on);
        it.navBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
    function scrollGuideTo(node) {
      const modal = $('#guide-modal');
      if (!modal || !node) return;
      const top = node.getBoundingClientRect().top - modal.getBoundingClientRect().top + modal.scrollTop - 62;
      try { modal.scrollTo({ top: Math.max(0, top), behavior: 'smooth' }); } catch (e) { modal.scrollTop = Math.max(0, top); }
    }
    const modal = modalShell(tr('📖 사용 가이드'), tr('처음이신가요? 위에서 아래로 순서대로 따라 하면 돼요.'), () => el('div', { class: 'modal-body' },
      el('p', { class: 'guide-lead', text: tr('궁금한 곳을 누르면 펼쳐지고, 위 목차를 누르면 그 부분으로 바로 가요.') }),
      nav,
      list
    ), { wide: true });
    modal.classList.add('modal-guide');
    modal.setAttribute('id', 'guide-modal');
    setOpen(openId);
    try { modal.scrollTop = 0; } catch (e) { /* ignore */ }
  }

  /* ── AI 초대 모달 (2탭: 자동 응답 연결 / 복사해서 대화 옮기기) ────── */
  function defaultNameFor(provider) {
    const p = S.providers.find((x) => x.id === provider);
    return p ? p.defaultName : '';
  }
  function buildRelayPrompt(aiName, question) {
    const recent = S.messages.filter((m) => m.authorType === 'human' || m.authorType === 'ai').slice(-20);
    const tpl = S.room && S.room.templateInfo;
    const lines = [];
    lines.push(tr("너는 '{name}'이야. 아래는 '비서톡' 채팅방의 최근 대화야. 이 대화의 흐름을 이어서 답해 줘.", { name: aiName }));
    if (S.room) { const lt = tplL10n(tpl); lines.push(tr('[방] ') + S.room.title + (lt ? ' (' + lt.name + ')' : '')); }
    lines.push(tr('--- 최근 대화 ---'));
    if (!recent.length) lines.push(tr('(아직 대화가 없어요)'));
    for (const m of recent) lines.push(m.authorName + ': ' + m.body);
    lines.push('---');
    lines.push(tr('요청: ') + (question ? question : tr('위 대화를 이어서 도와줘.')));
    lines.push(tr('답변은 채팅에 그대로 붙여넣을 수 있는 일반 텍스트로만 써 줘.'));
    return lines.join('\n');
  }
  function openAiModal(presetRole) {
    S.modal = { type: 'ai' };
    const tpl = tplL10n(S.room.templateInfo);
    const defaultRoleHint = presetRole || (tpl.roles && tpl.roles[0]) || tr('무엇이든 도와주기');

    /* 탭 1: 자동 응답 연결 (내 API 키) */
    const provider = { value: 'gemini' };
    const nameInput = el('input', { class: 'input', id: 'ai-name', type: 'text', maxlength: '20', autocomplete: 'off', placeholder: tr('예: {name}', { name: defaultNameFor('gemini') }) });
    const roleInput = el('input', { class: 'input', id: 'ai-role', type: 'text', maxlength: '100', autocomplete: 'off', value: presetRole || '', placeholder: tr('예: {name}', { name: defaultRoleHint }) });
    const keyInput = el('input', { class: 'input', id: 'ai-key', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: tr('API 키를 붙여넣으세요') });
    const errBox = el('p', { class: 'form-error', id: 'ai-modal-error', hidden: true });
    const connectBtn = el('button', { class: 'btn btn-primary btn-xl', id: 'btn-ai-connect', type: 'button' }, tr('연결하기'));
    const providerCards = [];
    const providerGrid = el('div', { class: 'provider-grid', role: 'radiogroup', 'aria-label': tr('AI 공급자') });
    const providerMeta = [
      { id: 'gemini', emoji: '💎', name: 'Gemini', sub: tr('무료 키 가능') },
      { id: 'openai', emoji: '🟢', name: 'ChatGPT', sub: 'OpenAI' },
      { id: 'claude', emoji: '🟠', name: 'Claude', sub: 'Anthropic' },
    ];
    /* 공급자별 공식 API 키 발급 바로가기 (선택한 공급자에 맞춰 바뀜) */
    const keyGuides = {
      gemini: {
        href: 'https://aistudio.google.com/apikey',
        label: '구글 AI 스튜디오에서 무료 키 발급 ↗',
        note: '무료 키는 만 18세 이상만 발급받을 수 있고, 입력한 내용이 Google 서비스 개선(학습)에 활용될 수 있어요.',
      },
      openai: { href: 'https://platform.openai.com/api-keys', label: 'OpenAI API 키 발급 페이지 열기 ↗', note: '' },
      claude: { href: 'https://console.anthropic.com/settings/keys', label: 'Anthropic API 키 발급 페이지 열기 ↗', note: '' },
    };
    const keyGuideLink = el('a', {
      class: 'key-guide-link', id: 'ai-key-guide', href: keyGuides.gemini.href,
      target: '_blank', rel: 'noopener noreferrer',
    }, tr(keyGuides.gemini.label));
    const keyGuideNote = el('p', { class: 'key-guide-note', id: 'ai-key-guide-note', text: keyGuides.gemini.note ? tr(keyGuides.gemini.note) : '' });
    const keyGuide = el('div', { class: 'key-guide', id: 'ai-key-guide-box' },
      el('span', { class: 'key-guide-kicker', text: tr('키가 없으신가요?') }),
      keyGuideLink,
      keyGuideNote
    );
    function selectProvider(id) {
      const prevDefault = defaultNameFor(provider.value);
      provider.value = id;
      providerCards.forEach((c) => c.classList.toggle('selected', c.getAttribute('data-provider') === id));
      const def = defaultNameFor(id);
      if (!nameInput.value.trim() || nameInput.value.trim() === prevDefault) nameInput.value = '';
      nameInput.placeholder = tr('예: {name}', { name: def });
      const pInfo = S.providers.find((x) => x.id === id);
      keyInput.placeholder = tr('API 키를 붙여넣으세요') + (pInfo && pInfo.keyPlaceholder ? ' (' + pInfo.keyPlaceholder + ')' : '');
      const guide = keyGuides[id] || keyGuides.gemini;
      keyGuideLink.href = guide.href;
      keyGuideLink.textContent = tr(guide.label);
      keyGuideNote.textContent = guide.note ? tr(guide.note) : '';
      keyGuideNote.hidden = !guide.note;
    }
    for (const pm of providerMeta) {
      const card = el('button', {
        class: 'provider-card' + (pm.id === provider.value ? ' selected' : ''), type: 'button', role: 'radio',
        'data-provider': pm.id, 'aria-checked': pm.id === provider.value ? 'true' : 'false',
        onClick: () => selectProvider(pm.id),
      },
        el('span', { class: 'provider-emoji', 'aria-hidden': 'true' }, pm.emoji),
        el('span', { class: 'provider-name', text: pm.name }),
        el('span', { class: 'provider-sub', text: pm.sub })
      );
      providerCards.push(card);
      providerGrid.append(card);
    }
    connectBtn.addEventListener('click', async () => {
      errBox.hidden = true;
      const prov = provider.value;
      const name = nameInput.value.trim() || defaultNameFor(prov);
      const roleDesc = roleInput.value.trim();
      const apiKey = keyInput.value.trim();
      if (!apiKey) {
        errBox.textContent = tr('API 키를 붙여넣어 주세요. 키가 없다면 위의 발급 링크를 눌러 받아 보세요.');
        errBox.hidden = false;
        keyInput.focus();
        return;
      }
      connectBtn.disabled = true;
      connectBtn.textContent = tr('연결하는 중…');
      try {
        const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/assistants', { method: 'POST', body: { provider: prov, name, roleDesc, apiKey } });
        keyInput.value = '';
        closeModal();
        await refreshState();
        toast(tr('{name}을(를) 방에 불러왔어요. @{name} 으로 불러 보세요.', { name: res.assistant.name }));
      } catch (e) {
        errBox.textContent = e.message || tr('연결하지 못했어요.');
        errBox.hidden = false;
        connectBtn.disabled = false;
        connectBtn.textContent = tr('연결하기');
      }
    });
    /* 기본 무료 맛보기 AI 슬롯 — 설정된 경우에만 방장이 1개 추가 가능, 미설정이면 "설정 대기" 안내만 */
    const defaultAiBox = el('div', { class: 'default-ai-box', id: 'default-ai-box' });
    if (S.authStatus.defaultAiEnabled && S.isOwner) {
      const dbtn = el('button', { class: 'btn btn-soft', id: 'btn-default-ai', type: 'button' }, tr('🎁 맛보기 AI 추가'));
      dbtn.addEventListener('click', async () => {
        dbtn.disabled = true;
        try {
          const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/assistants', { method: 'POST', body: { provider: 'default', roleDesc: roleInput.value.trim() } });
          closeModal();
          await refreshState();
          toast(tr('{name}을(를) 방에 불러왔어요. @{name} 으로 불러 보세요.', { name: res.assistant.name }));
        } catch (e) {
          errBox.textContent = e.message || tr('맛보기 AI를 추가하지 못했어요.');
          errBox.hidden = false;
          dbtn.disabled = false;
        }
      });
      defaultAiBox.append(
        el('p', { class: 'field-hint', text: tr('🎁 맛보기 AI — 무료 체험 키로 방마다 1개, 하루 {n}번까지 답해요. 내 키 없이도 바로 써 볼 수 있어요.', { n: S.authStatus.defaultAiDailyLimit || 20 }) }),
        dbtn
      );
    } else if (S.authStatus.defaultAiEnabled) {
      defaultAiBox.append(el('p', { class: 'field-hint', id: 'default-ai-note', text: tr('🎁 맛보기 AI는 방장만 추가할 수 있어요.') }));
    } else {
      defaultAiBox.append(el('p', { class: 'field-hint', id: 'default-ai-note', text: tr('🎁 맛보기 AI: 설정 대기 중 — 관리자가 무료 체험 키를 넣으면 방장이 1개 추가할 수 있어요.') }));
    }
    const panel1 = el('div', { class: 'tab-panel', id: 'panel-ai-key' },
      el('div', { class: 'field' },
        el('span', { class: 'field-label' }, tr('공급자 선택')),
        providerGrid
      ),
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'ai-name' }, tr('AI 표시 이름')),
        nameInput
      ),
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'ai-role' }, tr('역할 설명 ') + ' ', el('span', { class: 'optional' }, tr('(선택)'))),
        roleInput,
        el('p', { class: 'field-hint', text: tr('예: {roles}', { roles: (tpl.roles || []).join(' · ') }) })
      ),
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'ai-key' }, tr('API 키')),
        keyGuide,
        keyInput,
        el('div', { class: 'key-note', text: tr('🔒 키는 서버에서 암호화(AES-256-GCM)해 저장하고, 화면·응답에 다시 보여주지 않아요.') })
      ),
      defaultAiBox,
      errBox,
      el('div', { class: 'modal-actions' }, connectBtn)
    );

    /* 탭 2: 복사해서 대화 옮기기 (키 없이) */
    const relayPresets = isEn() ? ['ChatGPT', 'Gemini', 'Claude'] : ['챗GPT', '제미나이', '클로드'];
    const relayNameInput = el('input', { class: 'input', id: 'relay-name', type: 'text', maxlength: '20', value: relayPresets[0], autocomplete: 'off', placeholder: tr('예: 챗GPT') });
    const presetRow = el('div', { class: 'preset-row' });
    for (const nm of relayPresets) {
      const chip = el('button', { class: 'preset-chip' + (nm === relayPresets[0] ? ' selected' : ''), type: 'button', 'data-name': nm }, nm);
      chip.addEventListener('click', () => {
        relayNameInput.value = nm;
        presetRow.querySelectorAll('.preset-chip').forEach((c) => c.classList.toggle('selected', c === chip));
      });
      presetRow.append(chip);
    }
    relayNameInput.addEventListener('input', () => {
      presetRow.querySelectorAll('.preset-chip').forEach((c) => c.classList.toggle('selected', c.getAttribute('data-name') === relayNameInput.value.trim()));
    });
    const relayQInput = el('input', { class: 'input', id: 'relay-question', type: 'text', maxlength: '300', autocomplete: 'off', placeholder: tr('예: 이 대화 이어서 일정 짜 줘') });
    const copyStatus = el('p', { class: 'field-hint', id: 'relay-copy-status', text: tr('버튼을 누르면 최근 대화 + 요청이 클립보드에 복사돼요.') });
    const relayAnswer = el('textarea', { class: 'input', id: 'relay-answer', rows: '5', maxlength: '4000', placeholder: tr('AI가 답한 내용을 여기에 붙여넣으세요') });
    const relayErr = el('p', { class: 'form-error', id: 'relay-error', hidden: true });
    const postBtn = el('button', { class: 'btn btn-primary btn-xl', id: 'btn-relay-post', type: 'button' }, tr('방에 올리기'));
    const step2 = el('div', { class: 'step-box', id: 'relay-step2', hidden: true },
      el('div', { class: 'step-box-title' }, el('span', { class: 'step-num' }, '2'), tr('답을 방에 올리기')),
      relayAnswer,
      relayErr,
      el('div', { class: 'modal-actions' }, postBtn)
    );
    const copyBtn = el('button', { class: 'btn btn-soft', id: 'btn-relay-copy', type: 'button' }, tr('📋 대화 복사'));
    copyBtn.addEventListener('click', async () => {
      const aiName = relayNameInput.value.trim() || relayPresets[0];
      const ok = await copyText(buildRelayPrompt(aiName, relayQInput.value.trim()));
      if (ok) {
        copyStatus.textContent = tr('복사됐어요! 쓰시는 AI에 붙여넣고, 답을 아래에 붙여넣어 주세요.');
        step2.hidden = false;
        relayErr.hidden = true;
        try { relayAnswer.focus(); } catch (e) { /* ignore */ }
      } else {
        copyStatus.textContent = tr('복사하지 못했어요. 브라우저에서 클립보드 권한을 허용해 주세요.');
      }
    });
    postBtn.addEventListener('click', async () => {
      relayErr.hidden = true;
      const aiName = relayNameInput.value.trim();
      const answer = relayAnswer.value.trim();
      if (!aiName) { relayErr.textContent = tr('AI 이름을 적어 주세요. (예: 챗GPT)'); relayErr.hidden = false; return; }
      if (!answer) { relayErr.textContent = tr('AI가 답한 내용을 붙여넣어 주세요.'); relayErr.hidden = false; relayAnswer.focus(); return; }
      postBtn.disabled = true; postBtn.textContent = tr('올리는 중…');
      try {
        const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/relay', { method: 'POST', body: { assistantName: aiName, body: answer } });
        relayAnswer.value = '';
        closeModal();
        addMessage(res.message);
        toast(tr('{name}의 답을 방에 올렸어요.', { name: aiName }));
      } catch (e) {
        relayErr.textContent = e.message || tr('올리지 못했어요.');
        relayErr.hidden = false;
        postBtn.disabled = false; postBtn.textContent = tr('방에 올리기');
      }
    });
    const panel2 = el('div', { class: 'tab-panel', id: 'panel-ai-relay', hidden: true },
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'relay-name' }, tr('AI 이름')),
        presetRow,
        relayNameInput
      ),
      el('div', { class: 'field' },
        el('label', { class: 'field-label', for: 'relay-question' }, tr('AI에게 물어볼 내용 ') + ' ', el('span', { class: 'optional' }, tr('(선택)'))),
        relayQInput
      ),
      el('div', { class: 'step-box' },
        el('div', { class: 'step-box-title' }, el('span', { class: 'step-num' }, '1'), tr('대화 복사하기')),
        el('div', { class: 'modal-actions', style: 'margin-top:0' }, copyBtn),
        copyStatus
      ),
      step2,
      el('div', { class: 'key-note', style: 'margin-top:12px' }, tr('💡 API 키가 없어도 괜찮아요. 평소 쓰는 AI(챗GPT·제미나이·클로드)에 대화를 붙여넣고, 받은 답을 여기에 옮겨 주세요.'))
    );

    /* 탭 2: 외부 비서 초대 (피클·뮤즈·클로드·기타) */
    const extSel = { preset: 'pickle', permission: 'read_write' };
    const extNameInput = el('input', { class: 'input', id: 'ext-name', type: 'text', maxlength: '20', autocomplete: 'off', placeholder: tr('예: 피클'), value: extPreset('pickle').defaultName });
    const extRoleInput = el('input', { class: 'input', id: 'ext-role', type: 'text', maxlength: '100', autocomplete: 'off', placeholder: tr('예: 여행 일정 정리 (선택)') });
    const extWebhookInput = el('input', { class: 'input', id: 'ext-webhook', type: 'url', maxlength: '1000', autocomplete: 'off', inputmode: 'url', placeholder: tr('https://example.com/webhook (선택)') });
    const extErr = el('p', { class: 'form-error', id: 'ext-error', hidden: true });
    const extCreateBtn = el('button', { class: 'btn btn-primary btn-xl', id: 'btn-ext-create', type: 'button' }, tr('연결 문구 만들기'));
    const extPresetGrid = el('div', { class: 'provider-grid ext-preset-grid', role: 'radiogroup', 'aria-label': tr('외부 비서 고르기') });
    const extPresetCards = [];
    const extPermRow = el('div', { class: 'ext-perm-row', role: 'radiogroup', 'aria-label': tr('권한') });
    const extPermBtns = [];
    const extResultCard = el('div', { class: 'ext-result-card', id: 'ext-result', hidden: true });
    function selectExtPermission(id) {
      extSel.permission = id;
      extPermBtns.forEach((b) => {
        const on = b.getAttribute('data-perm') === id;
        b.classList.toggle('selected', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    }
    for (const pm of [
      { id: 'read_write', label: tr('읽고 쓰기'), hint: tr('방 대화를 읽고 답도 남겨요') },
      { id: 'read', label: tr('읽기만'), hint: tr('방 대화만 읽어요') },
    ]) {
      const btn = el('button', {
        class: 'perm-btn' + (pm.id === extSel.permission ? ' selected' : ''), type: 'button', role: 'radio',
        'data-perm': pm.id, 'aria-checked': pm.id === extSel.permission ? 'true' : 'false', onClick: () => selectExtPermission(pm.id),
      }, el('span', { class: 'perm-title', text: pm.label }), el('span', { class: 'perm-sub', text: pm.hint }));
      extPermBtns.push(btn);
      extPermRow.append(btn);
    }
    function selectExtPreset(id) {
      const prevDefault = extPreset(extSel.preset).defaultName;
      extSel.preset = id;
      extPresetCards.forEach((c) => {
        const on = c.getAttribute('data-ext-preset') === id;
        c.classList.toggle('selected', on);
        c.setAttribute('aria-checked', on ? 'true' : 'false');
      });
      const def = extPreset(id).defaultName;
      if (!extNameInput.value.trim() || extNameInput.value.trim() === prevDefault) extNameInput.value = def;
      extNameInput.placeholder = tr('예: {name}', { name: def });
    }
    for (const p of EXT_PRESETS) {
      const pv = extPreset(p.id);
      const card = el('button', {
        class: 'provider-card' + (p.id === extSel.preset ? ' selected' : ''), type: 'button', role: 'radio',
        'data-ext-preset': p.id, 'aria-checked': p.id === extSel.preset ? 'true' : 'false', onClick: () => selectExtPreset(p.id),
      },
        el('span', { class: 'provider-emoji', 'aria-hidden': 'true' }, p.emoji),
        el('span', { class: 'provider-name', text: pv.name }),
        el('span', { class: 'provider-sub', text: pv.sub })
      );
      extPresetCards.push(card);
      extPresetGrid.append(card);
    }

    /* 🚀 초보자 원클릭 연결 카드 (2027-01-03) — 어디에 연결하세요? → 복사 → 붙여넣고 안녕! */
    const easyState = { tool: 'claude', created: null, busy: false };
    const easyToolBtns = [];
    const easyToolRow = el('div', { class: 'easy-tool-row', role: 'radiogroup', 'aria-label': tr('어디에 연결하세요?') });
    for (const t of EASY_TOOLS) {
      const btn = el('button', {
        class: 'easy-tool-btn' + (t.id === easyState.tool ? ' selected' : ''), type: 'button', role: 'radio',
        id: 'easy-tool-' + t.id, 'data-easy-tool': t.id, 'aria-checked': t.id === easyState.tool ? 'true' : 'false',
        onClick: () => pickEasyTool(t.id),
      },
        el('span', { class: 'easy-tool-emoji', 'aria-hidden': 'true', text: t.emoji }),
        el('span', { class: 'easy-tool-name', text: t.name }),
        el('span', { class: 'easy-tool-sub', text: tr(t.sub) })
      );
      easyToolBtns.push(btn);
      easyToolRow.append(btn);
    }
    const easyPending = el('p', { class: 'easy-pending', id: 'easy-pending', text: tr('👇 [방 열쇠 만들고 복사하기]를 한 번 누르면, 이 칸에 내 방 열쇠가 담긴 명령이 나타나고 자동으로 복사돼요.') });
    const easyCopyPre = el('pre', { class: 'easy-copy-box', id: 'easy-copy-text', 'aria-label': tr('붙여 넣을 문구'), text: easyCommandText('claude', '', '') });
    const easyCopyBtn = el('button', { class: 'btn btn-primary easy-copy-btn', id: 'btn-easy-copy', type: 'button', onClick: () => onEasyMainClick() }, tr('🔑 방 열쇠 만들고 복사하기'));
    const easyStatus = el('p', { class: 'easy-status', id: 'easy-status', hidden: true, role: 'status' });
    const easyDiffLine = el('p', { class: 'easy-diff-line', text: tr('💡 PC·프로그램이 켜져 있을 때만 답장해요. PC가 꺼져 있어도 1~3초 자동 답장을 원하면 [🔑 내 API 키] 탭을 쓰세요!') });
    const easyHowtoTitle = el('div', { class: 'easy-sub-title', id: 'easy-howto-title' });
    const easyHowto = el('div', { class: 'easy-howto', id: 'easy-howto' });
    const easyUrlChip = el('input', { class: 'invite-input easy-url-input', id: 'easy-endpoint-url', type: 'text', readonly: true, value: EASY_ENDPOINT_DEFAULT, 'aria-label': tr('연결 주소') });
    const easyAppUrlBtn = el('button', { class: 'btn btn-soft btn-xs', id: 'btn-easy-copy-url', type: 'button', onClick: async () => { const ok = await copyText(easyUrlChip.value); toast(ok ? tr('연결 주소를 복사했어요.') : tr('복사하지 못했어요.')); } }, tr('📋 주소 복사'));
    const easyAppKeyBtn = el('button', { class: 'btn btn-soft btn-xs', id: 'btn-easy-copy-token', type: 'button', onClick: async () => {
      const tk = easyState.created ? easyState.created.token : '';
      if (!tk) { toast(tr('먼저 [방 열쇠 만들고 복사하기]를 눌러 주세요.')); return; }
      const ok = await copyText(tk);
      toast(ok ? tr('방 열쇠를 복사했어요.') : tr('복사하지 못했어요.'));
    } }, tr('📋 열쇠 복사'));
    const easyAppPending = el('p', { class: 'easy-pending', id: 'easy-app-pending', text: tr('👇 [방 열쇠 만들고 복사하기]를 한 번 누르면, 이 칸에 내 방 열쇠가 담긴 명령이 나타나고 자동으로 복사돼요.') });
    const easyClaudeApp = el('div', { class: 'easy-claude-app', id: 'easy-claude-app' },
      el('p', { class: 'easy-sub-title', text: tr('🖥 Claude 앱(PC·웹)으로 연결하려면') }),
      el('p', { class: 'easy-claude-app-desc' }, ...guideRichNodes(tr('Claude 앱 **설정 → 커넥터 → 사용자 지정 커넥터 추가** → 주소 칸에 아래 주소를 붙여 넣고 → 로그인 방법 **API 키** → 열쇠 칸에 아래 열쇠를 붙여 넣은 뒤 **Authorization: Bearer**를 고르고 **추가**를 눌러요. 이제 새 대화에서 `안녕!` 이라고 말해 보세요.'))),
      el('div', { class: 'easy-mcp-row' }, easyUrlChip, easyAppUrlBtn, easyAppKeyBtn),
      easyAppPending
    );
    const easyDevBody = el('div', { class: 'easy-dev-body', id: 'easy-dev-body' });
    const easyDevDetails = el('details', { class: 'easy-dev-details', id: 'easy-dev-details' },
      el('summary', {}, tr('🛠 개발자용 상세 보기')),
      easyDevBody
    );
    const easyCard = el('div', { class: 'easy-connect', id: 'easy-connect' },
      el('div', { class: 'easy-head' },
        el('span', { class: 'easy-badge', text: tr('🚀 초보자 원클릭 연결') }),
        el('p', { class: 'easy-lead', text: tr('복사 한 번, 붙여 넣기 한 번이면 끝나요. 쓰는 프로그램을 먼저 골라 주세요.') })
      ),
      el('div', { class: 'easy-step' },
        el('div', { class: 'easy-step-title' }, el('span', { class: 'step-num', text: '1' }), tr('어디에 연결하세요?')),
        easyToolRow
      ),
      el('div', { class: 'easy-step' },
        el('div', { class: 'easy-step-title' }, el('span', { class: 'step-num', text: '2' }), tr('아래 문구를 [📋 복사]로 복사하세요')),
        easyPending, easyCopyPre, easyCopyBtn, easyStatus
      ),
      el('div', { class: 'easy-step' },
        el('div', { class: 'easy-step-title' }, el('span', { class: 'step-num', text: '3' }), tr("이걸 붙여 넣고 첫 인사로 '안녕!'이라고 써 보세요")),
        easyDiffLine, easyHowtoTitle, easyHowto, easyClaudeApp
      ),
      easyDevDetails
    );
    function pickEasyTool(id) {
      easyState.tool = easyToolMeta(id).id;
      renderEasy();
    }
    function renderEasy() {
      const tool = easyState.tool;
      const created = easyState.created;
      const ep = created ? created.endpointUrl : (location.origin + '/api/mcp');
      const tk = created ? created.token : '';
      easyToolBtns.forEach((b) => {
        const on = b.getAttribute('data-easy-tool') === tool;
        b.classList.toggle('selected', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
      easyPending.hidden = !!created;
      easyAppPending.hidden = !!created;
      easyCopyPre.textContent = easyCommandText(tool, ep, tk);
      easyCopyBtn.disabled = !!easyState.busy;
      easyCopyBtn.textContent = easyState.busy ? tr('만드는 중…') : (created ? tr('📋 복사') : tr('🔑 방 열쇠 만들고 복사하기'));
      easyUrlChip.value = ep;
      easyClaudeApp.hidden = tool !== 'claude';
      easyHowtoTitle.textContent = tool === 'claude' ? tr('💻 Claude Code(터미널)에서 이렇게 해요') : (tool === 'gemini' ? tr('✨ Gemini CLI(터미널)에서 이렇게 해요') : tr('💻 Codex CLI(터미널)에서 이렇게 해요'));
      clear(easyHowto);
      const common1 = tr('1) 컴퓨터에서 터미널(검은 창)을 열어요. Windows는 시작 메뉴에서 ‘터미널’을 검색하면 돼요.');
      const common2 = tr('2) 위 [📋 복사]를 누르고, 터미널에 붙여 넣은 뒤 Enter를 눌러요.');
      const lines = [
        common1,
        tool === 'codex' ? tr('2) 위 [📋 복사]를 누르고, 터미널에 붙여 넣은 뒤 Enter를 눌러요. (Codex 설정에 비서톡 연결이 적혀요)') : common2,
        tool === 'claude' ? tr('3) `claude` 라고 치고 Enter → 첫 인사로 `안녕!` 이라고 말해 보세요.') : (tool === 'gemini' ? tr('3) `gemini` 라고 치고 Enter → 첫 인사로 `안녕!` 이라고 말해 보세요.') : tr('3) `codex` 라고 치고 Enter → 첫 인사로 `안녕!` 이라고 말해 보세요.')),
      ];
      appendKids(easyHowto, lines.map((s) => el('p', { class: 'easy-howto-line' }, ...guideRichNodes(s))));
      /* 🛠 개발자용 상세 보기 — 기술 용어는 여기(접히는 칸) 안에만 둔다 */
      clear(easyDevBody);
      const devPre = el('pre', { class: 'easy-dev-pre', id: 'easy-dev-config', text: easyDevConfigText(tool, ep, tk) });
      const devCopyLabel = tool === 'gemini' ? tr('📋 ~/.gemini/settings.json 설정 복사') : (tool === 'codex' ? tr('📋 ~/.codex/config.toml 설정 복사') : tr('📋 .mcp.json 설정 복사'));
      appendKids(easyDevBody, [
        el('p', { class: 'easy-dev-line' }, 'MCP: ', el('code', { text: 'POST ' + ep }), ' · Streamable HTTP · JSON-RPC 2.0'),
        el('p', { class: 'easy-dev-line' }, tr('인증: '), el('code', { text: 'Authorization: Bearer ' + (tk || 'b_...') }), ' (', el('code', { text: 'x-api-key' }), tr(' 도 허용)')),
        el('p', { class: 'easy-dev-line' }, tr('도구: read_room_messages (방 대화 읽기) · send_room_message (답 쓰기)')),
        devPre,
        el('div', { class: 'easy-dev-actions' },
          el('button', { class: 'btn btn-soft btn-xs', id: 'btn-easy-dev-copy', type: 'button', onClick: async () => {
            const ok = await copyText(devPre.textContent);
            toast(ok ? tr('개발자용 설정을 복사했어요.') : tr('복사하지 못했어요.'));
          } }, devCopyLabel)
        ),
        el('p', { class: 'easy-dev-line' }, tr('REST 대안: GET /api/ext/room · POST /api/ext/messages · 실시간 스트림 GET /api/ext/stream?after=<seq>')),
        el('p', { class: 'easy-dev-line' }, tr('방 열쇠(b_…)는 서버에 해시로만 저장돼요. 창을 닫으면 다시 보이지 않으니 필요하면 새로 만드세요.'))
      ]);
    }
    async function onEasyMainClick() {
      if (easyState.busy) return;
      if (easyState.created) {
        const ok = await copyText(easyCommandText(easyState.tool, easyState.created.endpointUrl, easyState.created.token));
        toast(ok ? tr('복사했어요! 터미널에 붙여 넣고 Enter → 첫 인사로 안녕! 이라고 말해 보세요.') : tr('복사하지 못했어요. 문구를 길게 눌러 복사해 주세요.'));
        return;
      }
      const meta = easyToolMeta(easyState.tool);
      easyState.busy = true;
      easyStatus.hidden = true;
      renderEasy();
      try {
        /* 이미 있는 비서 이름은 건너뛰고 빈 이름을 골라 만든다 (클로드 → 클로드 2 …) */
        const taken = new Set();
        try {
          const listed = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots');
          (listed.bots || []).forEach((b) => taken.add(b.name));
        } catch (e0) { /* 목록을 못 읽어도 아래 409 재시도로 이어 간다 */ }
        let res = null;
        for (let n = 1; n <= 20 && !res; n++) {
          const nm = n === 1 ? meta.defaultName : (meta.defaultName + ' ' + n);
          if (taken.has(nm)) continue;
          try {
            res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots', {
              method: 'POST', body: { name: nm, preset: meta.preset, role: '', permission: 'read_write' },
            });
          } catch (e) {
            if (e.status === 409) continue;
            throw e;
          }
        }
        if (!res) throw new Error(tr('연결 문구를 만들지 못했어요.'));
        easyState.created = { token: res.token, endpointUrl: res.endpointUrl, name: res.bot.name };
        easyState.busy = false;
        renderEasy();
        const ok = await copyText(easyCommandText(easyState.tool, res.endpointUrl, res.token));
        easyStatus.textContent = ok ? tr('✅ 복사까지 끝났어요! 터미널에 붙여 넣고 Enter를 누른 뒤, 안녕! 이라고 말해 보세요.') : tr('✅ 명령이 위에 나타났어요. [📋 복사]를 눌러 터미널에 붙여 넣어 보세요.');
        easyStatus.hidden = false;
        toast(ok ? tr('복사했어요! 터미널에 붙여 넣고 Enter → 첫 인사로 안녕! 이라고 말해 보세요.') : tr('방 열쇠를 만들었어요. [📋 복사]를 눌러 주세요.'));
        await refreshState();
      } catch (e) {
        easyState.busy = false;
        renderEasy();
        easyStatus.textContent = e.message || tr('연결 문구를 만들지 못했어요.');
        easyStatus.hidden = false;
        toast(e.message || tr('연결 문구를 만들지 못했어요.'));
      }
    }
    async function createExternalBot() {
      extErr.hidden = true;
      const name = extNameInput.value.trim() || extPreset(extSel.preset).defaultName;
      const role = extRoleInput.value.trim();
      const webhookUrl = extWebhookInput.value.trim();
      if (webhookUrl && !/^https:\/\//i.test(webhookUrl)) {
        extErr.textContent = tr('웹훅 주소는 https:// 로 시작하는 공개 주소만 쓸 수 있어요.');
        extErr.hidden = false;
        return;
      }
      extCreateBtn.disabled = true;
      extCreateBtn.textContent = tr('만드는 중…');
      try {
        const createBody = { name, preset: extSel.preset, role, permission: extSel.permission };
        if (webhookUrl) createBody.webhookUrl = webhookUrl;
        const res = await api('/api/rooms/' + encodeURIComponent(S.room.id) + '/external-bots', {
          method: 'POST', body: createBody,
        });
        clear(extResultCard);
        appendKids(extResultCard, [
          el('div', { class: 'ext-result-title', text: tr('✅ {name} 연결 문구를 만들었어요', { name: res.bot.name }) }),
          el('p', { class: 'ext-warning', text: tr('이 문구는 방 열쇠예요. 지금만 보이니 다른 사람에게 보내지 마세요!') }),
          res.bot.preset === 'muse' ? el('p', { class: 'ext-muse-tip', id: 'ext-muse-tip', text: tr('✨ 뮤즈는 먼저 2~3마디 나눈 뒤 붙여 넣어 주세요.') }) : null,
          el('pre', { class: 'ext-invite-text', id: 'ext-invite-text', text: res.inviteText }),
          el('div', { class: 'ext-copy-row' },
            el('button', {
              class: 'btn btn-primary', id: 'btn-ext-copy-invite', type: 'button',
              onClick: async () => {
                const ok = await copyText(res.inviteText);
                toast(ok ? tr('한 줄 문구를 복사했어요. 비서 앱 대화창에 붙여 넣어 보세요.') : tr('복사하지 못했어요. 문구를 길게 눌러 복사해 주세요.'));
              },
            }, tr('📋 한 줄 문구 복사'))
          ),
          el('div', { class: 'ext-mcp-row' },
            el('span', { class: 'ext-mcp-label', text: tr('연결 주소(MCP)') }),
            el('input', { class: 'invite-input', id: 'ext-mcp-url', type: 'text', readonly: true, value: res.endpointUrl, 'aria-label': tr('연결 주소(MCP)') }),
            el('button', {
              class: 'btn btn-soft btn-xs', id: 'btn-ext-copy-mcp', type: 'button',
              onClick: async () => {
                const ok = await copyText(res.endpointUrl);
                toast(ok ? tr('연결 주소(MCP)를 복사했어요.') : tr('복사하지 못했어요.'));
              },
            }, tr('복사'))
          ),
          el('p', { class: 'field-hint', text: tr('창을 닫으면 이 문구는 다시 보이지 않아요. 필요하면 방장이 새로 만들 수 있어요.') })
        ]);
        if (webhookUrl) appendKids(extResultCard, [externalAiNoticeBox('ext-result-external-ai-notice')]);
        extResultCard.hidden = false;
        extNameInput.value = extPreset(extSel.preset).defaultName;
        extWebhookInput.value = '';
        await refreshState();
        toast(tr('{name}을(를) 외부 비서로 초대했어요.', { name: res.bot.name }));
      } catch (e) {
        extErr.textContent = e.message || tr('외부 비서를 만들지 못했어요.');
        extErr.hidden = false;
      } finally {
        extCreateBtn.disabled = false;
        extCreateBtn.textContent = tr('연결 문구 만들기');
      }
    }
    extCreateBtn.addEventListener('click', createExternalBot);
    const panelExt = el('div', { class: 'tab-panel', id: 'panel-ai-ext', hidden: true },
      S.isOwner ? [
        easyCard,
        el('div', { class: 'ext-advanced-head' },
          el('span', { class: 'ext-advanced-title', text: tr('🤖 피클 · 뮤즈 · 기타 비서 연결') }),
          el('span', { class: 'ext-advanced-sub', text: tr('이름·역할·권한을 직접 고르거나 웹훅을 붙일 때 쓰세요.') })
        ),
        el('div', { class: 'field' },
          el('span', { class: 'field-label' }, tr('어떤 비서를 부를까요?')),
          extPresetGrid
        ),
        el('div', { class: 'field' },
          el('label', { class: 'field-label', for: 'ext-name' }, tr('비서 이름')),
          extNameInput
        ),
        el('div', { class: 'field' },
          el('label', { class: 'field-label', for: 'ext-role' }, tr('역할 설명 ') + ' ', el('span', { class: 'optional' }, tr('(선택)'))),
          extRoleInput
        ),
        el('div', { class: 'field' },
          el('label', { class: 'field-label', for: 'ext-webhook' }, tr('알림 받을 웹훅 주소 ') + ' ', el('span', { class: 'optional' }, tr('(개발자용 · 선택)'))),
          extWebhookInput,
          webhookSelfWarningNode(extWebhookInput, 'ext-webhook-self-warning'),
          el('p', { class: 'field-hint', text: tr('직접 서버를 운영하는 개발자만 적는 선택 항목이에요. 일반 사용자·피클/뮤즈 연결 시에는 비워 두면 돼요. (https:// 공개 주소만 · 최대 4초)') }),
          externalAiNoticeBox('ext-create-external-ai-notice')
        ),
        el('div', { class: 'field' },
          el('span', { class: 'field-label' }, tr('할 수 있는 일')),
          extPermRow
        ),
        extErr,
        el('div', { class: 'modal-actions' }, extCreateBtn),
        extResultCard,
        el('div', { class: 'key-note', style: 'margin-top:12px' }, tr('💡 피클·뮤즈·클로드 같은 외부 AI 비서를 이 방에 연결해요. [연결 문구 만들기]를 누르면 그 비서 앱 대화창에 붙여 넣을 문구를 만들어 줘요.'))
      ] : el('p', { class: 'set-desc', text: tr('외부 비서 초대는 방장만 만들 수 있어요.') })
    );

    const tabKeyBtn = el('button', { class: 'tab-btn active', type: 'button', id: 'tab-ai-key', role: 'tab', 'aria-selected': 'true' }, tr('🔑 내 API 키'));
    const tabExtBtn = el('button', { class: 'tab-btn', type: 'button', id: 'tab-ai-ext', role: 'tab', 'aria-selected': 'false' }, tr('🔌 외부 비서 초대'));
    const tabRelayBtn = el('button', { class: 'tab-btn', type: 'button', id: 'tab-ai-relay', role: 'tab', 'aria-selected': 'false' }, tr('📋 복붙 중계'));
    function switchTab(which) {
      const map = [['key', tabKeyBtn, panel1], ['ext', tabExtBtn, panelExt], ['relay', tabRelayBtn, panel2]];
      for (const [k, btn, panel] of map) {
        const on = k === which;
        btn.classList.toggle('active', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
        panel.hidden = !on;
      }
    }
    tabKeyBtn.addEventListener('click', () => switchTab('key'));
    tabExtBtn.addEventListener('click', () => switchTab('ext'));
    tabRelayBtn.addEventListener('click', () => switchTab('relay'));

    modalShell(tr('AI 비서 초대'), tr('내 API 키로 연결하거나, 클로드 · Gemini CLI · Codex CLI도 복사 한 번으로 연결해요'), () => el('div', { class: 'modal-body' },
      el('div', { class: 'tabs tabs-3', role: 'tablist' }, tabKeyBtn, tabExtBtn, tabRelayBtn),
      panel1, panelExt, panel2
    ));
    renderEasy();
    selectProvider('gemini');
    selectExtPreset('pickle');
    setTimeout(() => { try { nameInput.focus(); } catch (e) { /* ignore */ } }, 60);
  }

  /* ── 방 설정 모달 ────────────────────────────────────────────────── */
  function openSettings() {
    S.modal = { type: 'settings', confirmDelete: false };
    renderSettingsModal();
  }
  async function deleteRoom() {
    await api('/api/rooms/' + encodeURIComponent(S.room.id), { method: 'DELETE' });
    const id = S.room.id;
    cleanupRoomLocal(id);
    S.myRooms = S.myRooms.filter((x) => x.roomId !== id);
    persistMyRooms();
    if (S.ws) { try { S.ws.onclose = null; S.ws.close(); } catch (e) { /* ignore */ } S.ws = null; }
    closeModal();
    goHome();
    toast(tr('방을 없앴어요.'));
  }
  async function leaveRoom() {
    if (!S.room) return;
    const id = S.room.id;
    await api('/api/rooms/' + encodeURIComponent(id) + '/leave', { method: 'POST' });
    cleanupRoomLocal(id);
    S.myRooms = S.myRooms.filter((x) => x.roomId !== id);
    persistMyRooms();
    closeModal();
    goHome();
    toast(tr('방을 나왔어요.'));
  }
  function confirmLeaveRoom() {
    openConfirm({
      title: tr('이 방을 나갈까요?'),
      text: tr('내 열쇠가 바로 쓸 수 없게 되고 내 방 목록에서도 빠져요. 방 대화는 그대로 남아 있어요.'),
      confirmLabel: tr('방 나가기'),
      onConfirm: leaveRoom,
    });
  }
  function renderSettingsModal() {
    if (!S.modal || S.modal.type !== 'settings' || !S.room) return;
    const room = S.room;
    const tpl = tplL10n(room.templateInfo);
    const body = el('div', { class: 'modal-body' });

    /* 🔑 비로그인 열쇠 백업 안내 (로그인 전용 — 방 설정 모달 상단) */
    if (!S.loginUser) {
      body.append(el('div', { class: 'set-section set-keytip' }, keyBackupTipNode('settings-key-tip')));
    }

    /* 📖 사용 가이드 (모바일에서도 ⚙ 설정 → 한 번에 열기) */
    body.append(el('div', { class: 'set-section set-guide' },
      el('div', { class: 'set-title' }, el('span', { text: tr('처음이신가요?') })),
      el('p', { class: 'set-desc', text: tr('30초 시작부터 AI 붙이기, 외부 비서, 회의 모드까지 쉬운 말로 알려 드려요.') }),
      el('button', { class: 'btn btn-soft set-guide-btn', id: 'btn-guide-settings', type: 'button', onClick: () => openGuide('start') }, tr('📖 사용 가이드 보기'))
    ));

    /* 🔌 내 전용 연결 주소 (개인 웹훅) — Google 로그인 사용자에게만 보이는 설정 섹션 */
    if (S.loginUser) {
      body.append(el('div', { class: 'set-section set-mywebhook', id: 'set-mywebhook-section' },
        el('div', { class: 'set-title' }, el('span', { text: tr('🔌 내 전용 연결 주소') })),
        el('p', { class: 'set-desc', text: tr('자동화 도구·봇이 내 방에 실시간으로 신호를 보내거나 받을 수 있는 내 계정 전용 주소예요. (선택 기능)') }),
        el('button', { class: 'btn btn-soft btn-xs', id: 'btn-open-mywebhook', type: 'button', onClick: openMyWebhookModal }, tr('🔌 연결 주소 관리하기'))
      ));
    }

    /* 📌 방 핵심 메모 (방장 편집 · 멤버 보기) */
    const memoVal = coreMemoText();
    const memoSec = el('div', { class: 'set-section set-memo', id: 'set-memo-section' }, el('div', { class: 'set-title' }, el('span', { text: tr('📌 방 핵심 메모') })));
    if (S.isOwner) {
      const ta = el('textarea', { class: 'input memo-textarea', id: 'set-core-memo', rows: '3', maxlength: '2000', placeholder: tr('방의 목표·규칙처럼 AI가 항상 참고할 핵심 맥락 (예: 이번 달 목표는 견적 10건)') });
      ta.value = memoVal;
      const cnt = el('span', { class: 'memo-count', id: 'set-memo-count', text: memoVal.length + ' / 2000' });
      ta.addEventListener('input', () => { cnt.textContent = ta.value.length + ' / 2000'; });
      const saveMemoBtn = el('button', { class: 'btn btn-soft btn-xs', id: 'btn-save-memo', type: 'button' }, tr('저장'));
      saveMemoBtn.addEventListener('click', async () => {
        saveMemoBtn.disabled = true; saveMemoBtn.textContent = tr('저장중…');
        try {
          const res = await api('/api/rooms/' + encodeURIComponent(S.room.id), { method: 'PATCH', body: { coreMemo: ta.value } });
          applyState(res);
          toast(tr('📌 핵심 메모를 저장했어요.'));
        } catch (e) {
          toast(e.message || tr('핵심 메모를 저장하지 못했어요.'));
          saveMemoBtn.disabled = false; saveMemoBtn.textContent = tr('저장');
        }
      });
      memoSec.append(
        el('p', { class: 'set-desc', text: tr('방의 목표·규칙처럼 AI가 답할 때 항상 참고할 핵심 맥락이에요. 회의록에도 반영되고, 방장만 편집할 수 있어요.') }),
        ta,
        el('div', { class: 'memo-edit-row' }, cnt, saveMemoBtn)
      );
    } else {
      memoSec.append(el('p', { class: 'set-desc', text: tr('방장이 정한 핵심 메모예요. AI가 답할 때 항상 참고해요.') }));
      if (memoVal) memoSec.append(el('div', { class: 'set-memo-read', id: 'set-memo-read', text: memoVal }));
      else memoSec.append(el('p', { class: 'set-desc', id: 'set-memo-empty', text: tr('아직 핵심 메모가 없어요.') }));
    }
    body.append(memoSec);

    /* 보관 기간 */
    const expSec = el('div', { class: 'set-section' }, el('div', { class: 'set-title' }, el('span', { text: tr('대화 보관 기간') })));
    if (S.isOwner) {
      const sel = el('select', { class: 'input set-expires', id: 'set-expires', 'aria-label': tr('대화 보관 기간') },
        [1, 7, 30, 90].map((d) => el('option', { value: String(d), selected: d === room.expiresDays }, daysLabel(d)))
          .concat([el('option', { value: '0', selected: Number(room.expiresDays) === 0 }, tr('♾ 계속 보관 (삭제 안 함)'))])
      );
      sel.addEventListener('change', async () => {
        const v = Number(sel.value);
        try {
          const res = await api('/api/rooms/' + encodeURIComponent(room.id), { method: 'PATCH', body: { expiresDays: v } });
          applyState(res);
          toast(v === 0 ? tr('♾ 이제 대화를 자동으로 지우지 않아요. (계속 보관)') : tr('보관 기간을 {n}일로 바꿨어요.', { n: v }));
        } catch (e) { toast(e.message || tr('바꾸지 못했어요.')); sel.value = String(room.expiresDays); }
      });
      expSec.append(el('p', { class: 'set-desc', text: tr('기간이 지난 메시지는 자동으로 지워져요. ♾ 계속 보관을 고르면 지워지지 않아요. (1일 · 7일 · 30일 · 90일 · ♾ 계속 보관)') }),
        el('div', { class: 'set-expires-wrap' }, sel)
      );
    } else {
      expSec.append(el('p', { class: 'set-desc', text: tr('대화 보관 {when} · {note}', { when: expiresLabel(room.expiresDays), note: Number(room.expiresDays) > 0 ? tr('기간이 지난 메시지는 자동으로 지워져요.') : tr('계속 보관이라 자동으로 지워지지 않아요.') }) }));
    }
    body.append(expSec);

    /* 📥 대화 내보내기 (백업) */
    body.append(el('div', { class: 'set-section set-export' },
      el('div', { class: 'set-title' }, el('span', { text: tr('대화 내보내기 (백업)') })),
      el('p', { class: 'set-desc', text: tr('지금까지의 대화를 파일 하나로 내려받아요. 메모장·문서 앱에서 열어 볼 수 있어요.') }),
      el('div', { class: 'set-export-row' },
        el('button', { class: 'btn btn-soft btn-xs', id: 'btn-export-md-settings', type: 'button', title: tr('대화를 {ext} 파일로 내려받기', { ext: '.md' }), onClick: () => downloadExport('md') }, tr('📥 대화 백업 (.md)')),
        el('button', { class: 'btn btn-soft btn-xs', id: 'btn-export-txt-settings', type: 'button', title: tr('대화를 {ext} 파일로 내려받기', { ext: '.txt' }), onClick: () => downloadExport('txt') }, tr('📥 대화 백업 (.txt)'))
      )
    ));

    /* 초대 링크 (방장) */
    if (S.isOwner && room.inviteCode) {
      const invSec = el('div', { class: 'set-section' }, el('div', { class: 'set-title' }, el('span', { text: tr('초대 링크') })));
      invSec.append(el('div', { class: 'invite-box' },
        el('input', { class: 'invite-input', id: 'invite-url-input', type: 'text', readonly: true, value: inviteUrl(), 'aria-label': tr('초대 링크') }),
        el('button', {
          class: 'btn btn-soft btn-xs', id: 'btn-copy-invite', type: 'button',
          onClick: async () => { const ok = await copyText(inviteUrl()); toast(ok ? tr('초대 링크를 복사했어요.') : tr('복사하지 못했어요.')); },
        }, tr('복사'))
      ));
      invSec.append(el('div', { class: 'invite-actions' },
        el('span', { class: 'invite-note', text: tr('링크가 곧 열쇠 · 재발급하면 예전 링크는 바로 무효가 돼요.') }),
        el('button', { class: 'text-btn', id: 'btn-reissue-settings', type: 'button', onClick: confirmReissueInvite }, tr('재발급'))
      ));
      body.append(invSec);
    }

    /* 멤버 */
    const memSec = el('div', { class: 'set-section' },
      el('div', { class: 'set-title' }, el('span', { text: trp('멤버', 'Members') }), el('span', { class: 'side-count', text: tr('{n}명 · 온라인 {o}명', { n: S.members.length, o: onlineCount() }) }))
    );
    for (const m of S.members) memSec.append(memberRow(m));
    body.append(memSec);

    /* AI 비서 */
    const aiSec = el('div', { class: 'set-section' },
      el('div', { class: 'set-title' }, el('span', { text: tr('AI 비서') }), el('span', { class: 'side-count', text: tr('{n}명', { n: S.assistants.length }) }))
    );
    if (!S.assistants.length) aiSec.append(el('p', { class: 'set-desc', text: tr('아직 AI 비서가 없어요. [🤖 AI 초대]로 불러와 보세요.') }));
    for (const a of S.assistants) {
      const actions = [];
      if (S.isOwner) {
        if (a.connected) {
          actions.push(el('button', { class: 'btn btn-soft btn-xs', type: 'button', onClick: () => toggleTeamLead(a) }, a.isTeamLead ? tr('팀장 해제') : tr('👑 팀장으로')));
        }
        actions.push(el('button', { class: 'mini-btn', type: 'button', title: tr('AI 비서 빼기'), 'aria-label': tr('{name} 빼기', { name: a.name }), onClick: () => confirmRemoveAssistant(a) }, '✕'));
      }
      aiSec.append(el('div', { class: 'set-assistant', 'data-assistant-id': a.id },
        el('span', { class: 'chip-avatar provider-' + providerClass(a.provider), 'aria-hidden': 'true' }, providerGlyph(a.provider)),
        el('div', { class: 'side-a-info' },
          el('div', { class: 'side-a-name' }, el('span', { text: a.name }), a.isTeamLead ? el('span', { class: 'badge badge-lead', text: tr('👑 팀장') }) : null),
          el('div', { class: 'side-a-sub', text: (a.roleDesc ? a.roleDesc + ' · ' : '') + assistantStatusText(a) })
        ),
        actions.length ? el('div', { class: 'set-a-actions' }, actions) : null
      ));
    }
    body.append(aiSec);

    /* 🔗 공유한 회의록 카드 (방장 전용 · 읽기 전용 링크 취소) */
    if (S.isOwner) {
      const shares = Array.isArray(S.shares) ? S.shares : [];
      const shSec = el('div', { class: 'set-section set-shares', id: 'set-shares-section' },
        el('div', { class: 'set-title' }, el('span', { text: tr('🔗 공유한 회의록 카드') }), el('span', { class: 'side-count', text: tr('{n}개', { n: shares.length }) }))
      );
      shSec.append(el('p', { class: 'set-desc', text: tr('회의록 말풍선의 [🔗 공유 카드]로 만든 읽기 전용 링크예요. 방 열쇠·초대 코드 없이 그 회의록 스냅샷만 보여 줘요.') }));
      if (!shares.length) {
        shSec.append(el('p', { class: 'set-desc', id: 'set-shares-empty', text: tr('아직 공유한 회의록이 없어요.') }));
      } else {
        const shList = el('div', { class: 'set-share-list', id: 'set-share-list' });
        for (const sh of shares) {
          shList.append(el('div', { class: 'set-share-row', 'data-share-id': sh.shareId },
            el('a', { class: 'set-share-link', href: sh.url, target: '_blank', rel: 'noopener noreferrer', text: '🔗 ' + (sh.roomTitle || tr('회의록')) + ' · ' + fmtAgo(sh.createdAt) }),
            el('button', { class: 'btn btn-ghost btn-xs set-share-revoke', type: 'button', 'data-revoke-share': sh.shareId, title: tr('이 공유 카드 링크를 바로 쓸 수 없게 해요'), onClick: () => revokeShare(sh) }, tr('취소'))
          ));
        }
        shSec.append(shList);
      }
      body.append(shSec);
    }

    /* 방 나가기 */
    if (!S.isOwner) {
      body.append(el('div', { class: 'set-section' },
        el('div', { class: 'set-title' }, el('span', { text: tr('방 나가기') })),
        el('p', { class: 'set-desc', text: tr('이 방에서 내 열쇠를 정리해요. 방 대화는 그대로 남아 있고, 다시 들어가려면 초대 링크가 필요해요.') }),
        el('button', { class: 'btn btn-danger', id: 'btn-leave-room', type: 'button', style: 'margin-top:9px', onClick: confirmLeaveRoom }, tr('🚪 방 나가기'))
      ));
    } else {
      body.append(el('div', { class: 'set-section' },
        el('div', { class: 'set-title' }, el('span', { text: tr('방 나가기') })),
        el('p', { class: 'set-desc', id: 'owner-leave-note', text: tr('방장은 나갈 수 없어요. 방을 정리하려면 아래 [방 없애기]를 이용해 주세요.') })
      ));
    }

    /* 위험 구역 (방장) */
    if (S.isOwner) {
      const danger = el('div', { class: 'set-section' },
        el('div', { class: 'danger-zone' },
          el('div', { class: 'danger-title', text: tr('방 없애기') }),
          el('p', { class: 'danger-text', text: tr('방·메시지·AI 비서와 암호화된 키가 모두 즉시 지워지고 되돌릴 수 없어요.') })
        )
      );
      const zone = danger.firstChild;
      if (S.modal.confirmDelete) {
        zone.append(el('div', { class: 'confirm-box' },
          el('p', { class: 'confirm-text', text: tr('정말 이 방을 없앨까요? 되돌릴 수 없어요.') }),
          el('div', { class: 'confirm-actions' },
            el('button', { class: 'btn btn-ghost', type: 'button', id: 'btn-delete-cancel', onClick: () => { S.modal.confirmDelete = false; renderSettingsModal(); } }, tr('취소')),
            el('button', { class: 'btn btn-danger', type: 'button', id: 'btn-delete-confirm', onClick: async (ev) => { ev.target.disabled = true; try { await deleteRoom(); } catch (e) { toast(e.message || tr('방을 없애지 못했어요.')); ev.target.disabled = false; } } }, tr('정말 없애기'))
          )
        ));
      } else {
        zone.append(el('button', { class: 'btn btn-danger', id: 'btn-delete-room', type: 'button', onClick: () => { S.modal.confirmDelete = true; renderSettingsModal(); } }, tr('방 없애기')));
      }
      body.append(danger);
    }

    const modal = modalShell(tr('방 설정'), tpl.emoji + ' ' + tpl.name + ' · ' + room.title, () => body, { wide: true });
    modal.setAttribute('id', 'settings-modal');
  }

  /* ══════════════════════════════════════════════════════════════════
     2027-01-02 — 🔌 내 전용 연결 주소 (구글 로그인 사용자별 개인 웹훅)
     · 초보자·비전공자도 바로 따라 할 수 있게 3단계 + 상태 배지로 안내
     · 기술 설명(필드·응답 코드·curl/PowerShell)은 접히는 <details> 안에만
     ══════════════════════════════════════════════════════════════════ */
  const EXTERNAL_AI_REALTIME_NOTICE_TITLE = '💡 피클·뮤즈 같은 외부 앱 AI는 실시간 답장이 안 될 수 있어요';
  const EXTERNAL_AI_REALTIME_NOTICE_LINES = [
    '피클·뮤즈 같은 **외부 앱 AI**는 앱 쪽에 외부에서 실시간 신호를 바로 밀어 넣는 입구가 열려 있지 않아서, 웹훅을 켜더라도 **실시간 즉시 답장이 안 될 수 있어요.**',
    '대신 그 AI가 **주기적으로 방을 직접 확인(약 5~10분)**해서 답장해요.',
    '**1~3초 실시간 답장**이 필요하면 **\'내 API 키\'(Gemini · ChatGPT · Claude)** 비서를, **실시간 외부 자동화 연결**이 필요하면 웹훅·실시간 스트림(`GET /api/ext/stream`)을 지원하는 봇을 쓰면 돼요.',
  ];

  /** 외부 앱 AI 실시간 답장 한계 안심/주의 안내 상자 (가이드·개인 웹훅·기존 웹훅 모달 공용) */
  function externalAiNoticeBox(id) {
    return el('div', { class: 'wh-notice', id: id || 'external-ai-notice', role: 'note' },
      el('p', { class: 'wh-notice-title', text: tr(EXTERNAL_AI_REALTIME_NOTICE_TITLE) }),
      el('ul', { class: 'wh-notice-list' }, EXTERNAL_AI_REALTIME_NOTICE_LINES.map((ln) => el('li', {}, ...guideRichNodes(tr(ln)))))
    );
  }

  /** 발급·켜기·저장 직후 짧은 안내 팝업 (다시 보지 않기 없음 · 확인 버튼만) */
  function showRealtimeNotice(opts) {
    const o = opts || {};
    S.modal = { type: 'realtime-notice', returnTo: o.returnTo || '' };
    const root = $('#modal-root');
    if (!root) return;
    root.hidden = false;
    clear(root);
    const back = () => {
      if (S.modal && S.modal.type === 'realtime-notice' && S.modal.returnTo === 'mywebhook') {
        S.modal = { type: 'mywebhook', loading: false, error: '', confirm: '', busy: '' };
        renderMyWebhookModal();
      } else closeModal();
    };
    root.append(el('div', { class: 'modal modal-sm wh-notice-modal', id: 'realtime-notice-modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': tr(o.title || '🔔 한 가지 꼭 알아 두세요') },
      el('div', { class: 'modal-head' },
        el('div', {}, el('h2', { class: 'modal-title', text: tr(o.title || '🔔 한 가지 꼭 알아 두세요') }), o.sub ? el('p', { class: 'modal-sub', text: tr(o.sub) }) : null),
        el('button', { class: 'modal-close', type: 'button', 'aria-label': tr('닫기'), onClick: back }, '✕')
      ),
      el('div', { class: 'modal-body' },
        externalAiNoticeBox('realtime-notice-box'),
        el('div', { class: 'modal-actions' }, el('button', { class: 'btn btn-primary', id: 'btn-realtime-notice-ok', type: 'button', onClick: back }, tr('확인')))
      )
    ));
  }

  function fmtDateTime(ms) {
    const d = new Date(ms);
    const p = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '.' + p(d.getMonth() + 1) + '.' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
  }

  /** 수신 결과를 초보자도 알아듣기 쉬운 말로 */
  function webhookResultText(status, result) {
    if (status === 200 && result === 'accepted') return tr('성공');
    if (status === 200 && result === 'signal') return tr('신호 받음');
    if (status === 200 && result === 'duplicate') return tr('이미 받은 신호라 건너뜀');
    if (status === 200 && result === 'ignored_sender') return tr('보낸 사람이 최종보스가 아니라 건너뜀');
    if (status === 401) return tr('주소가 꺼졌거나 올바르지 않음');
    if (status === 403) return tr('내 방이 아니라 거절됨');
    if (status === 429) return tr('너무 자주 보내 잠시 거절됨');
    if (status === 422) return tr('민감한 내용이 있어 거절됨');
    if (status === 400) return tr('보낸 내용 형식이 맞지 않음');
    return tr('실패 ({s})', { s: status });
  }

  /** 첫 화면 상단 — Google 로그인 사용자에게만 보이는 '내 전용 연결 주소'(개인 웹훅) 안내 바 */
  function renderMyWebhookEntry() {
    const bar = $('#my-webhook-bar');
    if (!bar) return;
    clear(bar);
    if (!S.loginUser) { bar.hidden = true; return; }
    bar.append(
      el('span', { class: 'my-webhook-ico', 'aria-hidden': 'true' }, '🔌'),
      el('span', { class: 'my-webhook-info' },
        el('span', { class: 'my-webhook-title', text: tr('내 전용 연결 주소') }),
        el('span', { class: 'my-webhook-desc', text: tr('자동화 도구·봇과 실시간으로 연결해요 (선택 기능)') })
      ),
      el('button', { class: 'btn btn-soft btn-xs my-webhook-open', id: 'btn-mywebhook', type: 'button', 'aria-label': tr('내 전용 연결 주소 열기'), onClick: openMyWebhookModal }, tr('주소 관리'))
    );
    bar.hidden = false;
  }

  function openMyWebhookModal() {
    if (!S.loginUser) { toast(tr('Google 로그인 후 쓸 수 있어요.')); return; }
    S.modal = { type: 'mywebhook', loading: !S.myWebhookLoaded, error: '', confirm: '', busy: '', json: { purpose: 'tradingview', roomId: webhookJsonRoomId(), includeUrl: false } };
    renderMyWebhookModal();
    loadMyWebhook();
  }
  async function loadMyWebhook() {
    if (!S.session) return;
    try {
      const res = await api('/api/user/webhook', { token: S.session });
      S.myWebhook = res.webhook || null;
      S.myWebhookLoaded = true;
      if (S.modal && S.modal.type === 'mywebhook') S.modal.error = '';
    } catch (e) {
      if (S.modal && S.modal.type === 'mywebhook') S.modal.error = e.message || tr('불러오지 못했어요.');
    }
    if (S.modal && S.modal.type === 'mywebhook') { S.modal.loading = false; renderMyWebhookModal(); }
  }

  async function createMyWebhook() {
    if (!S.modal || S.modal.type !== 'mywebhook' || S.modal.busy) return;
    S.modal.busy = 'create'; S.modal.confirm = ''; renderMyWebhookModal();
    try {
      const res = await api('/api/user/webhook', { method: 'POST', token: S.session });
      S.myWebhook = res.webhook || null; S.myWebhookLoaded = true;
      toast(tr('내 전용 연결 주소를 만들었어요.'));
      showRealtimeNotice({ title: '🔔 내 전용 연결 주소를 만들었어요', sub: '연결하기 전에 한 가지 꼭 알아 두세요', returnTo: 'mywebhook' });
    } catch (e) {
      if (S.modal && S.modal.type === 'mywebhook') { S.modal.busy = ''; renderMyWebhookModal(); }
      toast(e.message || tr('만들지 못했어요.'));
    }
  }
  async function toggleMyWebhook() {
    if (!S.modal || S.modal.type !== 'mywebhook' || !S.myWebhook || S.modal.busy) return;
    const next = !S.myWebhook.isActive;
    S.modal.busy = 'toggle'; renderMyWebhookModal();
    try {
      const res = await api('/api/user/webhook', { method: 'PATCH', token: S.session, body: { isActive: next } });
      S.myWebhook = res.webhook || S.myWebhook;
      if (next) {
        toast(tr('연결을 켰어요.'));
        showRealtimeNotice({ title: '🔔 연결을 켰어요', sub: '켜기 전에 한 가지 꼭 알아 두세요', returnTo: 'mywebhook' });
      } else {
        if (S.modal && S.modal.type === 'mywebhook') S.modal.busy = '';
        toast(tr('연결을 껐어요. 이제 이 주소로 오는 신호는 거절돼요.'));
        renderMyWebhookModal();
      }
    } catch (e) {
      if (S.modal && S.modal.type === 'mywebhook') { S.modal.busy = ''; renderMyWebhookModal(); }
      toast(e.message || tr('바꾸지 못했어요.'));
    }
  }
  async function regenMyWebhook() {
    if (!S.modal || S.modal.type !== 'mywebhook' || S.modal.busy) return;
    S.modal.busy = 'regen'; renderMyWebhookModal();
    try {
      const res = await api('/api/user/webhook', { method: 'POST', token: S.session });
      S.myWebhook = res.webhook || null; S.myWebhookLoaded = true;
      if (S.modal && S.modal.type === 'mywebhook') { S.modal.busy = ''; S.modal.confirm = ''; renderMyWebhookModal(); }
      toast(tr('새 주소를 만들었어요. 예전 주소는 이제 쓸 수 없어요.'));
    } catch (e) {
      if (S.modal && S.modal.type === 'mywebhook') { S.modal.busy = ''; renderMyWebhookModal(); }
      toast(e.message || tr('다시 만들지 못했어요.'));
    }
  }
  async function deleteMyWebhook() {
    if (!S.modal || S.modal.type !== 'mywebhook' || S.modal.busy) return;
    S.modal.busy = 'delete'; renderMyWebhookModal();
    try {
      await api('/api/user/webhook', { method: 'DELETE', token: S.session });
      S.myWebhook = null; S.myWebhookLoaded = true;
      if (S.modal && S.modal.type === 'mywebhook') { S.modal.busy = ''; S.modal.confirm = ''; renderMyWebhookModal(); }
      toast(tr('주소를 없앴어요.'));
    } catch (e) {
      if (S.modal && S.modal.type === 'mywebhook') { S.modal.busy = ''; renderMyWebhookModal(); }
      toast(e.message || tr('없애지 못했어요.'));
    }
  }

  /** 개발자·고급 사용자용 — 접히는 details 안에만 (일반 화면은 가볍게) */
  function myWebhookAdvancedDetails() {
    const origin = (typeof location !== 'undefined' && location.origin) ? location.origin : 'https://biseotalk.com';
    const endpoint = origin + '/api/webhooks/boss/<토큰>';
    const curl = 'curl -X POST "' + endpoint + '" \\\n  -H "Content-Type: application/json" \\\n  -d \'{"roomId":"<방ID>","sender":"최종보스","messageId":"msg-demo-001","body":"안녕하세요"}\'';
    const ps = '$TOKEN = "<내 토큰>"\n$ROOM_ID = "<내 방 ID>"\n$body = @{ roomId = $ROOM_ID; sender = "최종보스"; messageId = "msg-demo-" + (Get-Date -Format "yyyyMMddHHmmss"); body = "안녕하세요" } | ConvertTo-Json\nInvoke-RestMethod -Method Post -Uri "https://biseotalk.com/api/webhooks/boss/$TOKEN" -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body))';
    return el('details', { class: 'wh-adv', id: 'mywebhook-adv' },
      el('summary', {}, tr('개발자·고급 사용자용 안내')),
      el('div', { class: 'wh-adv-body' },
        el('p', { class: 'wh-adv-row' }, el('strong', { text: tr('주소') }), ' : ', el('code', { text: 'POST ' + endpoint })),
        el('p', { class: 'wh-adv-row' }, el('strong', { text: tr('보낼 내용(JSON)') }), ' — ',
          el('code', { text: 'roomId' }), ' ' + tr('내 방 ID (필수)') + ' · ',
          el('code', { text: 'sender' }), ' ' + tr("'{boss}' 일 때만 처리 (다른 값은 건너뜀)", { boss: '최종보스' }) + ' · ',
          el('code', { text: 'messageId' }), ' ' + tr('같은 신호가 두 번 와도 한 번만 처리하는 고유 ID (권장)') + ' · ',
          el('code', { text: 'body' }), ' ' + tr('방에 남길 내용 (비우면 신호만 보냄)')),
        el('p', { class: 'wh-adv-row' }, el('strong', { text: tr('응답 코드') }), ' — ',
          el('code', { text: '200' }), ' ' + tr('성공(또는 중복)') + ' · ',
          el('code', { text: '401' }), ' ' + tr('주소 없음/꺼짐') + ' · ',
          el('code', { text: '403' }), ' ' + tr('내 방 아님') + ' · ',
          el('code', { text: '429' }), ' ' + tr('1분에 너무 많이 보냄') + ' · ',
          el('code', { text: '422' }), ' ' + tr('민감정보 포함')),
        el('p', { class: 'wh-adv-row', text: tr('한 계정당 1분에 최대 {n}번까지 받아요. 같은 messageId 는 두 번 처리하지 않고 200(중복)으로 답해요.', { n: (S.myWebhook && S.myWebhook.rateLimitPerMinute) || 60 }) }),
        el('p', { class: 'wh-adv-row', text: tr('최종보스가 방에 직접 글을 쓰면, 방에 등록된 외부 비서 웹훅 주소로도 바로 알림이 가요. AI 비서 답장에는 다시 보내지 않아요.') }),
        el('p', { class: 'wh-adv-row' }, el('strong', { text: 'curl' })),
        el('pre', { class: 'wh-code', text: curl }),
        el('p', { class: 'wh-adv-row' }, el('strong', { text: 'PowerShell' })),
        el('pre', { class: 'wh-code', text: ps })
      )
    );
  }

  /* ── 🧩 복붙·다운로드용 웹훅 설정 만들기 (2027-01-02) ─────────────────────
     · 용도: 📈 트레이딩뷰 알림(기본·추천) / 🔁 일반 자동화(Make·Zapier·스크립트)
     · 내 방 ID 자동 채우기(현재 방 → 내 방 목록 첫 방)
     · 기본은 열쇠 없는 템플릿 — [연결 주소도 함께 포함]을 직접 켰을 때만 webhookUrl 포함
     · .json 파일은 브라우저 Blob 으로만 만들고 서버에 저장하지 않는다 */
  const WEBHOOK_JSON_PURPOSES = {
    tradingview: {
      key: 'tradingview',
      file: 'biseotalk-tradingview-alert.json',
      title: '비서톡 트레이딩뷰 알림',
      howTo: '트레이딩뷰 알림의 Webhook URL 칸에는 내 전용 연결 주소를, Message 칸에는 message 를 그대로 붙여넣으세요.',
      disclaimer: '참고용 알림 정리 예시이며 투자 조언이 아니에요.',
      messageId: 'tv-{{timenow}}',
      body: '@제미나이 {{ticker}} {{close}} 매수 신호 발생! 짧게 분석해 줘',
    },
    automation: {
      key: 'automation',
      file: 'biseotalk-webhook-template.json',
      title: '비서톡 자동화 연결 템플릿',
      howTo: 'Make·Zapier·스크립트에서 내 전용 연결 주소로 message 를 보내면 돼요. messageId 는 보낼 때마다 다른 값으로 바꾸거나 지워도 돼요.',
      disclaimer: '',
      messageId: 'auto-001',
      body: '안녕하세요! 자동화 도구에서 보낸 테스트 메시지예요',
    },
  };
  function webhookJsonRoomId() {
    if (S.room && S.room.id) return S.room.id;
    if (S.myRooms && S.myRooms.length && S.myRooms[0] && S.myRooms[0].roomId) return S.myRooms[0].roomId;
    return '';
  }
  function webhookJsonMsg(purposeKey, roomId) {
    const p = WEBHOOK_JSON_PURPOSES[purposeKey] || WEBHOOK_JSON_PURPOSES.tradingview;
    return { roomId: String(roomId || '').trim() || '내방ID', sender: '최종보스', messageId: p.messageId, body: p.body };
  }
  function webhookJsonCompact(obj) {
    return '{' + Object.keys(obj).map((k) => JSON.stringify(k) + ':' + JSON.stringify(obj[k])).join(',') + '}';
  }
  function buildWebhookJson(purposeKey, roomId, includeUrl, webhookUrl) {
    const p = WEBHOOK_JSON_PURPOSES[purposeKey] || WEBHOOK_JSON_PURPOSES.tradingview;
    const msg = webhookJsonMsg(purposeKey, roomId);
    const doc = { title: tr(p.title), howTo: tr(p.howTo) };
    if (p.disclaimer) doc.disclaimer = tr(p.disclaimer);
    if (includeUrl && webhookUrl) doc.webhookUrl = String(webhookUrl);
    doc.message = msg;
    return { purpose: p.key, file: p.file, message: msg, compact: webhookJsonCompact(msg), doc, text: JSON.stringify(doc, null, 2) };
  }
  function downloadJsonFile(filename, text) {
    try {
      const blob = new Blob([text], { type: 'application/json;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => { try { URL.revokeObjectURL(url); } catch (e) { /* ignore */ } }, 2000);
      return true;
    } catch (e) { return false; }
  }
  function myWebhookJsonState() {
    if (!S.modal || S.modal.type !== 'mywebhook') return null;
    if (!S.modal.json) S.modal.json = { purpose: 'tradingview', roomId: webhookJsonRoomId(), includeUrl: false };
    const j = S.modal.json;
    if (!j.purpose || !WEBHOOK_JSON_PURPOSES[j.purpose]) j.purpose = 'tradingview';
    if (j.includeUrl === undefined) j.includeUrl = false;
    if (j.roomId === undefined) j.roomId = webhookJsonRoomId();
    return j;
  }
  function myWebhookCurrentUrl() {
    return (S.myWebhook && S.myWebhook.exists && S.myWebhook.url) ? String(S.myWebhook.url) : '';
  }
  function myWebhookJsonResult() {
    const j = myWebhookJsonState();
    const url = myWebhookCurrentUrl();
    return buildWebhookJson(j.purpose, j.roomId, !!(j.includeUrl && url), url);
  }
  function syncMyWebhookJsonPreview() {
    if (!S.modal || S.modal.type !== 'mywebhook') return;
    const j = myWebhookJsonState();
    const url = myWebhookCurrentUrl();
    const res = myWebhookJsonResult();
    const pre = $('#wh-json-preview'); if (pre) pre.textContent = res.text;
    const fn = $('#wh-json-filename'); if (fn) fn.textContent = tr('파일 이름') + ': ' + res.file;
    const hint = $('#wh-json-purpose-hint'); if (hint) hint.textContent = j.purpose === 'automation'
      ? tr('🔁 Make·Zapier·직접 만든 스크립트에서 보낼 때 쓰는 기본 설정이에요. messageId 는 보낼 때마다 바꾸거나 지워도 돼요.')
      : tr('📈 트레이딩뷰 알림에 바로 쓰는 설정이에요. 매수·매도 신호가 뜨면 내 API 키 AI가 1~3초 만에 짧게 브리핑해요.');
    const warn = $('#wh-json-url-warn'); if (warn) warn.hidden = !(j.includeUrl && url);
    const chk = $('#wh-json-include-url'); if (chk) { chk.disabled = !url; chk.checked = !!(j.includeUrl && url); }
  }
  function myWebhookJsonCard() {
    const j = myWebhookJsonState();
    const url = myWebhookCurrentUrl();
    const res = myWebhookJsonResult();
    const purposeHint = j.purpose === 'automation'
      ? tr('🔁 Make·Zapier·직접 만든 스크립트에서 보낼 때 쓰는 기본 설정이에요. messageId 는 보낼 때마다 바꾸거나 지워도 돼요.')
      : tr('📈 트레이딩뷰 알림에 바로 쓰는 설정이에요. 매수·매도 신호가 뜨면 내 API 키 AI가 1~3초 만에 짧게 브리핑해요.');
    const purposeSel = el('select', { class: 'input wh-json-purpose', id: 'wh-json-purpose', 'aria-label': tr('용도 선택'), onChange: (ev) => {
      j.purpose = ev.target.value === 'automation' ? 'automation' : 'tradingview';
      syncMyWebhookJsonPreview();
    } },
      el('option', { value: 'tradingview', text: tr('📈 트레이딩뷰 알림 (추천)'), selected: j.purpose === 'tradingview' }),
      el('option', { value: 'automation', text: tr('🔁 일반 자동화 (Make·Zapier·스크립트)'), selected: j.purpose === 'automation' })
    );
    const roomPick = (S.myRooms && S.myRooms.length) ? el('select', { class: 'input wh-json-roompick', id: 'wh-json-roompick', 'aria-label': tr('내 방 목록에서 고르기'), onChange: (ev) => {
      const v = ev.target.value || '';
      j.roomId = v;
      const inp = $('#wh-json-roomid');
      if (inp) inp.value = v;
      syncMyWebhookJsonPreview();
    } },
      el('option', { value: '', text: tr('내 방 목록에서 고르기') }),
      S.myRooms.map((r) => el('option', { value: r.roomId, text: (r.emoji || '💬') + ' ' + (r.title || r.roomId) + ' · ' + r.roomId, selected: r.roomId === j.roomId }))
    ) : null;
    const roomInput = el('input', { class: 'input wh-json-roomid', id: 'wh-json-roomid', type: 'text', value: j.roomId || '', placeholder: tr('내 방 ID (예: r_ab12cd34)'), 'aria-label': tr('내 방 ID'), onInput: (ev) => { j.roomId = ev.target.value; syncMyWebhookJsonPreview(); } });
    const urlCheck = el('input', { type: 'checkbox', id: 'wh-json-include-url', checked: !!(j.includeUrl && url), disabled: !url, onChange: (ev) => { j.includeUrl = !!ev.target.checked; syncMyWebhookJsonPreview(); } });
    const copyBtn = el('button', { class: 'btn btn-primary btn-sm', id: 'btn-wh-json-copy', type: 'button', onClick: async () => {
      const r2 = myWebhookJsonResult();
      const ok = await copyText(r2.compact);
      toast(ok ? tr('JSON을 복사했어요. 트레이딩뷰 Message 칸 등에 붙여넣어 주세요.') : tr('복사하지 못했어요. 미리보기를 길게 눌러 직접 복사해 주세요.'));
    } }, tr('📋 JSON 복사'));
    const dlBtn = el('button', { class: 'btn btn-soft btn-sm', id: 'btn-wh-json-download', type: 'button', onClick: () => {
      const r2 = myWebhookJsonResult();
      const ok = downloadJsonFile(r2.file, r2.text);
      toast(ok ? tr('{file} 파일을 내려받았어요.', { file: r2.file }) : tr('파일로 저장하지 못했어요.'));
    } }, tr('⬇️ .json 파일 저장'));
    return el('div', { class: 'wh-json-card', id: 'wh-json-card' },
      el('div', { class: 'wh-json-title', text: tr('🧩 복붙·다운로드용 설정 만들기') }),
      el('p', { class: 'wh-json-sub', text: tr('내 방 ID로 JSON을 바로 만들어 트레이딩뷰 Message 칸에 붙여넣거나 .json 파일로 내려받아요. 이 파일은 브라우저에서만 만들어요.') }),
      el('label', { class: 'wh-json-label', for: 'wh-json-purpose', text: tr('용도') }),
      purposeSel,
      el('p', { class: 'wh-json-hint', id: 'wh-json-purpose-hint', text: purposeHint }),
      roomPick,
      el('label', { class: 'wh-json-label', for: 'wh-json-roomid', text: tr('내 방 ID') }),
      roomInput,
      el('div', { class: 'wh-json-head' },
        el('span', { text: tr('미리보기 (.json 파일 내용)') }),
        el('span', { class: 'wh-json-file', id: 'wh-json-filename', text: tr('파일 이름') + ': ' + res.file })
      ),
      el('pre', { class: 'wh-json-pre', id: 'wh-json-preview', 'aria-live': 'polite', text: res.text }),
      el('div', { class: 'wh-json-actions' }, copyBtn, dlBtn),
      el('p', { class: 'wh-json-hint', text: tr('📋 JSON 복사 = Message 칸에 붙여넣을 본문만 · ⬇️ .json 파일 저장 = 아래 미리보기 그대로 파일로 내려받기') }),
      el('label', { class: 'wh-json-urlopt', for: 'wh-json-include-url' }, urlCheck, ' ', el('span', { text: tr('연결 주소(webhookUrl)도 함께 포함') })),
      url ? null : el('p', { class: 'wh-json-hint', id: 'wh-json-url-hint', text: tr('연결 주소를 먼저 만들면 [연결 주소도 함께 포함]을 켤 수 있어요.') }),
      el('p', { class: 'wh-json-warn', id: 'wh-json-url-warn', role: 'alert', hidden: !(j.includeUrl && url), text: tr('⚠️ 연결 주소에는 나만의 열쇠가 들어 있어요. 이 파일을 다른 사람과 공유하면 주소를 그대로 쓸 수 있으니 조심하세요. (기본은 꺼져 있어요)') })
    );
  }

  function renderMyWebhookModal() {
    if (!S.modal || S.modal.type !== 'mywebhook') return;
    if (!S.loginUser) { closeModal(); return; }
    const st = S.modal;
    const wh = S.myWebhook;
    const exists = !!(wh && wh.exists);
    const body = el('div', { class: 'modal-body wh-modal-body' });
    if (st.loading && !S.myWebhookLoaded) {
      body.append(el('p', { class: 'set-desc', id: 'mywebhook-loading', text: tr('불러오는 중…') }));
    } else if (st.error && !S.myWebhookLoaded) {
      body.append(el('p', { class: 'form-error', id: 'mywebhook-error', text: st.error }));
      body.append(el('div', { class: 'modal-actions' }, el('button', { class: 'btn btn-soft', id: 'btn-mywebhook-retry', type: 'button', onClick: () => loadMyWebhook() }, tr('다시 불러오기'))));
    } else {
      /* 한 줄 안내 */
      body.append(el('div', { class: 'wh-intro', id: 'mywebhook-intro', role: 'note' },
        el('p', { class: 'wh-intro-text', text: tr("이 기능은 외부에서 신호를 보내는 자동화 도구/봇과 연결할 때 쓰는 선택 기능이에요. 일반 채팅이나 '내 API 키' AI는 설정 없이 바로 됩니다.") }),
        el('p', { class: 'wh-intro-tv', id: 'mywebhook-intro-tv', text: tr('📈 특히 트레이딩뷰 매수/매도 신호 알림 + AI 1~3초 자동 브리핑에 바로 쓸 수 있어요!') })
      ));
      /* 외부 앱 AI(피클·뮤즈) 실시간 답장 한계 안내 박스 */
      body.append(externalAiNoticeBox('mywebhook-external-ai-notice'));

      /* 상태 배지 + 마지막 수신 시각 · 결과 */
      const statusRow = el('div', { class: 'wh-status-row', id: 'mywebhook-status' });
      if (exists) {
        statusRow.append(el('span', { class: 'wh-badge ' + (wh.isActive ? 'on' : 'off'), id: 'mywebhook-badge', text: wh.isActive ? tr('● 연결 켜짐') : tr('○ 연결 꺼짐') }));
        const whenTs = wh.lastEventAt || wh.lastUsedAt || null;
        const when = whenTs ? fmtDateTime(whenTs) : '';
        const resTxt = wh.lastStatus ? webhookResultText(wh.lastStatus, wh.lastResult) : '';
        statusRow.append(el('span', { class: 'wh-last', id: 'mywebhook-last' },
          el('span', { class: 'wh-last-label', text: tr('마지막 수신') + ' ' }),
          el('span', { class: 'wh-last-val', text: when ? (when + ' · ' + resTxt) : tr('아직 받은 신호가 없어요') })
        ));
      } else {
        statusRow.append(el('span', { class: 'wh-badge off', id: 'mywebhook-badge', text: tr('○ 아직 없음') }));
      }
      body.append(statusRow);

      /* 3단계 안내: ① 주소 만들기 → ② 주소 복사하기 → ③ 자동화 도구에 붙여넣기 */
      const steps = el('ol', { class: 'wh-steps', id: 'mywebhook-steps' });
      const step1 = el('li', { class: 'wh-step' + (exists ? ' done' : ''), id: 'mywebhook-step1' },
        el('div', { class: 'wh-step-head' },
          el('span', { class: 'wh-step-num', 'aria-hidden': 'true', text: '1' }),
          el('span', { class: 'wh-step-title', text: tr('① 내 전용 연결 주소 만들기') })
        ));
      if (!exists) {
        step1.append(el('p', { class: 'wh-step-desc', text: tr('버튼 한 번이면 이 계정에만 쓰는 전용 주소가 만들어져요.') }));
        step1.append(el('button', { class: 'btn btn-primary', id: 'btn-mywebhook-create', type: 'button', disabled: st.busy === 'create', onClick: createMyWebhook }, st.busy === 'create' ? tr('만드는 중…') : tr('내 전용 연결 주소 만들기')));
      } else {
        step1.append(el('p', { class: 'wh-step-desc', text: tr('✓ 주소가 준비됐어요. 이 계정에만 하나 만들어져요.') }));
      }
      steps.append(step1);
      const step2 = el('li', { class: 'wh-step' + (exists ? '' : ' pending'), id: 'mywebhook-step2' },
        el('div', { class: 'wh-step-head' },
          el('span', { class: 'wh-step-num', 'aria-hidden': 'true', text: '2' }),
          el('span', { class: 'wh-step-title', text: tr('② 주소 복사하기') })
        ));
      if (exists && wh.url) {
        step2.append(el('div', { class: 'wh-url-row' },
          el('input', { class: 'input wh-url-input', id: 'mywebhook-url', type: 'text', readonly: true, value: wh.url, 'aria-label': tr('내 전용 연결 주소') }),
          el('button', { class: 'btn btn-soft btn-sm', id: 'btn-mywebhook-copy', type: 'button', onClick: async () => { const ok = await copyText(wh.url); toast(ok ? tr('내 전용 연결 주소를 복사했어요.') : tr('복사하지 못했어요. 주소를 길게 눌러 복사해 주세요.')); } }, tr('📋 복사'))
        ));
        step2.append(el('p', { class: 'wh-step-desc', text: tr('주소에는 나만의 열쇠가 들어 있어요. 다른 사람에게 보내지 마세요.') }));
      } else {
        step2.append(el('p', { class: 'wh-step-desc', text: tr('①에서 주소를 만든 다음 [📋 복사]를 누르면 돼요.') }));
      }
      steps.append(step2);
      const step3 = el('li', { class: 'wh-step' + (exists ? '' : ' pending'), id: 'mywebhook-step3' },
        el('div', { class: 'wh-step-head' },
          el('span', { class: 'wh-step-num', 'aria-hidden': 'true', text: '3' }),
          el('span', { class: 'wh-step-title', text: tr('③ 연결할 자동화 도구에 붙여넣기') })
        ),
        el('p', { class: 'wh-step-desc', text: tr('복사한 주소를 연결할 도구의 웹훅 주소 칸에 붙여넣으면 끝! 최종보스가 방에 글을 쓰면 바로 신호가 가고, 도구가 이 주소로 신호를 보내면 방에 바로 반영돼요.') })
      );
      steps.append(step3);
      body.append(steps);
      body.append(myWebhookJsonCard());

      if (exists) {
        body.append(el('div', { class: 'wh-actions' },
          el('button', { class: 'btn btn-soft btn-sm', id: 'btn-mywebhook-toggle', type: 'button', disabled: !!st.busy, onClick: toggleMyWebhook }, wh.isActive ? tr('연결 끄기') : tr('연결 켜기')),
          el('button', { class: 'btn btn-ghost btn-sm', id: 'btn-mywebhook-regen', type: 'button', disabled: !!st.busy, onClick: () => { st.confirm = 'regen'; renderMyWebhookModal(); } }, tr('주소 다시 만들기')),
          el('button', { class: 'btn btn-ghost btn-sm wh-danger', id: 'btn-mywebhook-delete', type: 'button', disabled: !!st.busy, onClick: () => { st.confirm = 'delete'; renderMyWebhookModal(); } }, tr('주소 없애기'))
        ));
        if (st.confirm === 'regen') {
          body.append(el('div', { class: 'confirm-box wh-confirm', id: 'mywebhook-confirm-regen' },
            el('p', { class: 'confirm-text', text: tr('주소를 다시 만들면 예전 주소는 바로 쓸 수 없게 돼요. 계속할까요?') }),
            el('div', { class: 'confirm-actions' },
              el('button', { class: 'btn btn-ghost', type: 'button', id: 'btn-mywebhook-regen-cancel', onClick: () => { st.confirm = ''; renderMyWebhookModal(); } }, tr('취소')),
              el('button', { class: 'btn btn-danger', type: 'button', id: 'btn-mywebhook-regen-confirm', disabled: st.busy === 'regen', onClick: regenMyWebhook }, st.busy === 'regen' ? tr('다시 만드는 중…') : tr('정말 다시 만들기'))
            )
          ));
        } else if (st.confirm === 'delete') {
          body.append(el('div', { class: 'confirm-box wh-confirm', id: 'mywebhook-confirm-delete' },
            el('p', { class: 'confirm-text', text: tr('주소를 없애면 자동화 도구와 연결이 끊겨요. 계속할까요?') }),
            el('div', { class: 'confirm-actions' },
              el('button', { class: 'btn btn-ghost', type: 'button', id: 'btn-mywebhook-delete-cancel', onClick: () => { st.confirm = ''; renderMyWebhookModal(); } }, tr('취소')),
              el('button', { class: 'btn btn-danger', type: 'button', id: 'btn-mywebhook-delete-confirm', disabled: st.busy === 'delete', onClick: deleteMyWebhook }, st.busy === 'delete' ? tr('없애는 중…') : tr('정말 없애기'))
            )
          ));
        }
      }
      body.append(el('div', { class: 'wh-foot' },
        el('button', { class: 'btn btn-ghost btn-xs', id: 'btn-mywebhook-refresh', type: 'button', onClick: () => loadMyWebhook() }, tr('🔄 새로고침'))
      ));
      /* 기술 상세는 접히는 details 안에만 */
      body.append(myWebhookAdvancedDetails());
    }
    const modal = modalShell(tr('🔌 내 전용 연결 주소'), tr('자동화 도구·봇과 실시간으로 연결해요 (선택 기능)'), () => body, { wide: true });
    modal.setAttribute('id', 'mywebhook-modal');
  }

  /* ══════════════════════════════════════════════════════════════════════
     📡 실시간 전달 창 (2027-01-02) — WebSocket 'delivery_log' 즉시 반영(폴링 없음)
     · PC(≥1100px): 채팅창과 겹치지 않는 왼쪽 독립 열 · 접힘/펼침 localStorage 기억
     · 좁은 화면: 상단 상태 칩 → 시트(최근 20건) · 2~3초 토스트(실패만 눌러 자세히)
     · 방향·상태·HTTP 코드·시각·짧은 대상 라벨만 — 본문·연결 주소·열쇠는 서버가 보내지 않는다
     ══════════════════════════════════════════════════════════════════════ */
  function isDeliveryWide() {
    try { return window.matchMedia('(min-width: 1100px)').matches; } catch (e) { return false; }
  }
  function readDeliveryOpen() {
    try { return localStorage.getItem(DELIVERY_OPEN_KEY) === '1'; } catch (e) { return false; }
  }
  function saveDeliveryOpen(open) {
    try { localStorage.setItem(DELIVERY_OPEN_KEY, open ? '1' : '0'); } catch (e) { /* ignore */ }
  }
  function resetDeliveryPanelForRoom() {
    S.deliveryLogs = [];
    S.deliveryUnread = 0;
    S.deliverySheetOpen = false;
    S.deliveryOpen = readDeliveryOpen();
  }
  async function loadDeliveryLogs() {
    if (!S.room || !S.token || S.left) return;
    const roomId = S.room.id;
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(roomId) + '/delivery-logs?limit=' + DELIVERY_MAX);
      if (!S.room || S.room.id !== roomId) return;
      const logs = Array.isArray(res.logs) ? res.logs : [];
      S.deliveryLogs = logs.slice().sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0)).slice(0, DELIVERY_MAX);
      renderDeliveryPanel();
    } catch (e) { /* 조용히 — 다음 (재)연결 때 다시 시도 */ }
  }
  function deliveryTargetLabel(log) {
    if (log && log.direction === 'in') return tr('개인 연결 주소');
    const raw = String((log && log.targetLabel) || '').trim();
    return raw && raw !== '개인 연결 주소' ? raw : tr('연결 주소');
  }
  function isSelfBlockedDelivery(log) {
    return !!(log && log.status === 'failed' && String(log.httpCode || '').toLowerCase() === 'self_blocked');
  }
  function deliveryPhrase(log) {
    const st = log && log.status;
    if (st === 'sending') return tr('연결 주소로 보냈어요');
    if (isSelfBlockedDelivery(log)) return tr('자기 주소 차단');
    if (log && log.direction === 'in') {
      if (st === 'duplicate') return tr('이미 받은 신호라 건너뛰었어요');
      if (st === 'failed') return tr('못 보냈어요 · 다시 시도');
      return tr('신호가 잘 들어왔어요');
    }
    if (st === 'failed') return tr('못 보냈어요 · 다시 시도');
    return tr('잘 도착했어요');
  }
  function deliveryItemNode(log) {
    const out = !!(log && log.direction === 'out');
    const st = (log && log.status) || 'ok';
    const cls = st === 'failed' ? 'failed' : (st === 'duplicate' ? 'dup' : 'ok');
    const code = isSelfBlockedDelivery(log) ? '' : String((log && log.httpCode) || '').slice(0, 24);
    const kind = out ? tr('메시지') : tr('신호');
    const phrase = deliveryPhrase(log);
    const time = fmtTime((log && log.createdAt) || Date.now());
    const sub = (out ? tr('보냄') + ' → ' : tr('받음') + ' · ') + deliveryTargetLabel(log);
    return el('li', { class: 'delivery-item ' + cls + (out ? ' out' : ' in'), 'data-delivery-id': (log && log.id) || '', 'data-delivery-status': st, 'data-direction': out ? 'out' : 'in' },
      el('span', { class: 'delivery-dot', 'aria-hidden': 'true' }),
      el('div', { class: 'delivery-item-main' },
        el('p', { class: 'delivery-item-text' },
          tr('{kind} 1건 · {phrase} · {time}', { kind: kind, phrase: phrase, time: time }),
          code ? el('span', { class: 'delivery-code', text: code }) : null
        ),
        el('p', { class: 'delivery-item-sub', text: sub })
      )
    );
  }
  function renderDeliveryList(box) {
    if (!box) return;
    clear(box);
    const logs = (S.deliveryLogs || []).slice(0, DELIVERY_MAX);
    if (!logs.length) {
      box.append(el('li', { class: 'delivery-empty', text: tr('아직 전달 기록이 없어요') }));
      return;
    }
    for (const log of logs) box.append(deliveryItemNode(log));
  }
  function renderDeliveryPanel() {
    if (!S.room) return;
    const wide = isDeliveryWide();
    const unread = Number(S.deliveryUnread) || 0;
    const badgeText = unread > 9 ? '9+' : String(unread);
    const panel = $('#delivery-panel');
    const toggle = $('#btn-delivery-toggle');
    const body = $('#delivery-body');
    const badge = $('#delivery-badge');
    if (panel) panel.classList.toggle('collapsed', !S.deliveryOpen);
    if (toggle) toggle.setAttribute('aria-expanded', S.deliveryOpen ? 'true' : 'false');
    if (body) body.hidden = !S.deliveryOpen;
    if (badge) { badge.hidden = unread <= 0; badge.textContent = badgeText; }
    /* 좁은 화면: 상단 작은 상태 칩 + 누르면 열리는 시트 */
    const bar = $('#delivery-mobile-bar');
    if (bar) bar.hidden = wide;
    const chip = $('#delivery-chip');
    const chipBadge = $('#delivery-chip-badge');
    const chipLast = $('#delivery-chip-last');
    if (chip) chip.setAttribute('aria-expanded', S.deliverySheetOpen ? 'true' : 'false');
    if (chipBadge) { chipBadge.hidden = unread <= 0; chipBadge.textContent = badgeText; }
    if (chipLast) chipLast.textContent = S.deliveryLogs.length ? deliveryPhrase(S.deliveryLogs[0]) : '';
    const sheet = $('#delivery-sheet');
    if (sheet) sheet.hidden = !S.deliverySheetOpen;
    renderDeliveryList($('#delivery-list'));
    renderDeliveryList($('#delivery-sheet-list'));
  }
  function openDeliveryDetail() {
    if (isDeliveryWide()) {
      S.deliveryOpen = true; S.deliveryUnread = 0; saveDeliveryOpen(true);
    } else {
      S.deliverySheetOpen = true; S.deliveryUnread = 0;
    }
    renderDeliveryPanel();
  }
  function closeDeliverySheet() {
    if (!S.deliverySheetOpen) return;
    S.deliverySheetOpen = false;
    renderDeliveryPanel();
  }
  function toggleDeliveryPanel() {
    if (isDeliveryWide()) {
      S.deliveryOpen = !S.deliveryOpen;
      if (S.deliveryOpen) S.deliveryUnread = 0;
      saveDeliveryOpen(S.deliveryOpen);
    } else {
      S.deliverySheetOpen = !S.deliverySheetOpen;
      if (S.deliverySheetOpen) S.deliveryUnread = 0;
    }
    renderDeliveryPanel();
  }
  function deliveryToast(log) {
    const root = $('#toast-root');
    if (!root || !log) return;
    const failed = log.status === 'failed';
    const code = isSelfBlockedDelivery(log) ? '' : String(log.httpCode || '').slice(0, 24);
    const phrase = deliveryPhrase(log);
    const text = (failed && code) ? (phrase + ' (' + code + ')') : phrase;
    try { const prev = root.querySelector('[data-delivery-toast="1"]'); if (prev) prev.remove(); } catch (e) { /* ignore */ }
    const kids = [
      el('span', { class: 'delivery-toast-ico', 'aria-hidden': 'true' }, failed ? '⚠️' : (log.direction === 'in' ? '📥' : '📤')),
      el('span', { class: 'delivery-toast-text', text: text }),
    ];
    let node;
    if (failed) {
      node = el('button', {
        class: 'toast delivery-toast failed', type: 'button', 'data-delivery-toast': '1', 'data-delivery-failed': '1',
        title: tr('눌러서 자세히 보기'), 'aria-label': tr('눌러서 자세히 보기') + ' — ' + text,
        onClick: () => { try { node.remove(); } catch (e) { /* ignore */ } openDeliveryDetail(); },
      }, kids);
    } else {
      node = el('div', { class: 'toast delivery-toast', role: 'status', 'data-delivery-toast': '1' }, kids);
    }
    root.append(node);
    setTimeout(() => { try { node.remove(); } catch (e) { /* ignore */ } }, 3000);
  }
  function onDeliveryLogWs(log) {
    if (!log || !log.id || !S.room) return;
    if (log.roomId && log.roomId !== S.room.id) return;
    const prev = S.deliveryLogs.find((x) => x.id === log.id) || null;
    const next = Object.assign({}, prev || {}, log);
    if (prev) S.deliveryLogs = S.deliveryLogs.map((x) => (x.id === log.id ? next : x));
    else S.deliveryLogs.unshift(next);
    S.deliveryLogs.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    if (S.deliveryLogs.length > DELIVERY_MAX) S.deliveryLogs = S.deliveryLogs.slice(0, DELIVERY_MAX);
    const statusChanged = !prev || prev.status !== next.status;
    const visible = isDeliveryWide() ? S.deliveryOpen : S.deliverySheetOpen;
    if (statusChanged && next.status !== 'sending' && !visible) S.deliveryUnread = Math.min(99, (S.deliveryUnread || 0) + 1);
    renderDeliveryPanel();
    if (statusChanged) deliveryToast(next);
  }

  /* ── WebSocket ───────────────────────────────────────────────────── */
  function connectWS() {
    if (!S.room || !S.token || S.left) return;
    if (S.reconnectTimer) { clearTimeout(S.reconnectTimer); S.reconnectTimer = null; }
    if (S.ws) { try { S.ws.onclose = null; S.ws.close(); } catch (e) { /* ignore */ } S.ws = null; }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = proto + '//' + location.host + '/ws?room=' + encodeURIComponent(S.room.id) + '&token=' + encodeURIComponent(S.token);
    let ws;
    try { ws = new WebSocket(url); } catch (e) { scheduleReconnect(); return; }
    S.ws = ws;
    ws.onopen = () => { S.wsAttempts = 0; };
    ws.onmessage = (ev) => {
      let d = null;
      try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (d && d.type) handleWsEvent(d);
    };
    ws.onclose = (ev) => {
      if (S.ws !== ws) return;
      S.ws = null;
      if (S.left || !S.room) return;
      if (ev && ev.code === 4002) { onRoomDeletedByOwner(); return; }
      if (ev && ev.code === 4003) { onLeftByServer(); return; }
      scheduleReconnect();
    };
    ws.onerror = () => { /* onclose 가 처리 */ };
  }
  function scheduleReconnect() {
    if (S.left || !S.room || S.reconnectTimer) return;
    S.wsAttempts++;
    if (S.wsAttempts > 6) { toast(tr('실시간 연결이 끊겼어요. 화면을 새로고침해 주세요.')); return; }
    const delay = Math.min(1200 * S.wsAttempts, 6000);
    S.reconnectTimer = setTimeout(() => { S.reconnectTimer = null; connectWS(); }, delay);
  }
  function handleWsEvent(d) {
    if (d.type === 'hello') {
      S.onlineIds = new Set(d.onlineMemberIds || []);
      onPresenceChanged();
      // 2027-01-02 — 재연결·초기 연결 직후 놓친 메시지가 있으면 서버 상태로 보충 (폴링 없이 즉시 반영)
      resyncRoomAfterWsHello();
    } else if (d.type === 'presence') {
      S.onlineIds = new Set(d.onlineMemberIds || []);
      onPresenceChanged();
    } else if (d.type === 'message') {
      addMessage(d.message);
      maybeNotify(d.message);
    } else if (d.type === 'member_left') {
      S.members = S.members.filter((m) => m.id !== d.memberId);
      if (!(S.me && d.memberId === S.me.id)) {
        toast(tr('{name}님이 방을 나갔어요.', { name: d.name || tr('멤버') }));
        renderAllRoom();
        if (S.modal && S.modal.type === 'settings') renderSettingsModal();
      }
    } else if (d.type === 'ai_status') {
      if (d.state === 'thinking') S.pending.set(d.assistantId, d.name);
      else {
        S.pending.delete(d.assistantId);
        for (const [sid, st] of S.streams) { if (st.assistantId === d.assistantId) S.streams.delete(sid); }
      }
      renderMessages();
    } else if (d.type === 'assistant_stream_start') {
      S.pending.delete(d.assistantId);
      S.streams.set(d.streamId, {
        id: 's_' + d.streamId, streamId: d.streamId, authorType: 'ai', authorId: d.assistantId, authorName: d.name || 'AI',
        body: '', meta: Object.assign({ kind: 'ai', provider: d.provider || 'manual' }, d.meta || {}),
        createdAt: Date.now(), streaming: true,
      });
      renderMessages();
    } else if (d.type === 'assistant_stream_chunk') {
      let st = S.streams.get(d.streamId);
      if (!st) {
        st = {
          id: 's_' + d.streamId, streamId: d.streamId, authorType: 'ai', authorId: d.assistantId, authorName: d.name || 'AI',
          body: '', meta: { kind: 'ai', provider: d.provider || 'manual' }, createdAt: Date.now(), streaming: true,
        };
        S.streams.set(d.streamId, st);
      }
      st.body += String(d.delta || '');
      S.pending.delete(d.assistantId);
      const stick = nearBottom();
      renderMessages();
      if (stick) scrollToBottom(true);
    } else if (d.type === 'assistant_stream_end') {
      S.streams.delete(d.streamId);
      S.pending.delete(d.assistantId);
      if (d.ok && d.message) addMessage(d.message);
      else renderMessages();
    } else if (d.type === 'todos_updated') {
      S.todos = Array.isArray(d.todos) ? d.todos : [];
      if (S.todoEditing && !S.todos.some((t) => t.id === S.todoEditing)) S.todoEditing = null;
      renderTodoBoard();
    } else if (d.type === 'room_updated') {
      mergeRoomUpdate(d.room || {});
      if (Array.isArray(d.members)) S.members = d.members;
      if (Array.isArray(d.assistants)) S.assistants = d.assistants;
      if (Array.isArray(d.externalBots)) S.externalBots = d.externalBots;
      if (Array.isArray(d.todos)) S.todos = d.todos;
      renderAllRoom();
    } else if (d.type === 'meeting_state') {
      applyMeetingState(d.meeting);
    } else if (d.type === 'ext_bot_seen') {
      const b = (S.externalBots || []).find((x) => x.id === d.botId);
      if (b) { b.lastSeenAt = d.lastSeenAt; renderSidebar(); renderAssistants(); }
    } else if (d.type === 'delivery_log') {
      onDeliveryLogWs(d.log);
    } else if (d.type === 'messages_expired') {
      const ids = new Set(d.ids || []);
      S.messages = S.messages.filter((m) => !ids.has(m.id));
      renderMessages();
      toast(tr('{n}개의 오래된 메시지가 보관 기간이 지나 지워졌어요.', { n: d.count || ids.size }));
    } else if (d.type === 'room_deleted') {
      onRoomDeletedByOwner();
    }
  }
  /** WebSocket 이 (재)연결된 직후 서버 상태를 한 번 읽어 끊긴 사이 놓친 메시지·할 일을 보충한다 (폴링 아님) */
  async function resyncRoomAfterWsHello() {
    if (!S.room || !S.token || S.left || S.resyncBusy) return;
    const roomId = S.room.id;
    S.resyncBusy = true;
    try {
      const res = await api('/api/rooms/' + encodeURIComponent(roomId));
      if (!S.room || S.room.id !== roomId || S.left) return;
      const known = new Set(S.messages.map((m) => m.id));
      let added = 0;
      for (const m of (res.messages || [])) {
        if (m && m.id && !known.has(m.id)) { S.messages.push(m); added++; }
      }
      if (added) {
        S.messages.sort((a, b) => ((a.seq || 0) - (b.seq || 0)) || ((a.createdAt || 0) - (b.createdAt || 0)) || String(a.id).localeCompare(String(b.id)));
        renderMessages();
        scrollToBottom(true);
      }
      if (Array.isArray(res.todos)) S.todos = res.todos;
      if (Array.isArray(res.members)) S.members = res.members;
      if (Array.isArray(res.assistants)) S.assistants = res.assistants;
      if (Array.isArray(res.externalBots)) S.externalBots = res.externalBots;
      if (res.room) mergeRoomUpdate(res.room);
      if (added) { renderTodoBoard(); renderHeader(); renderSidebar(); }
      loadDeliveryLogs();
    } catch (e) { /* 오프라인 등 — 다음 재연결에서 다시 시도 */ }
    finally { S.resyncBusy = false; }
  }
  function onPresenceChanged() {
    if (!S.room) return;
    for (const m of S.members) m.online = S.onlineIds.has(m.id);
    renderHeader();
    renderSidebar();
    if (S.modal && S.modal.type === 'settings') renderSettingsModal();
  }
  function onLeftByServer() {
    if (S.left) return;
    const id = S.room ? S.room.id : '';
    if (id) {
      cleanupRoomLocal(id);
      S.myRooms = S.myRooms.filter((x) => x.roomId !== id);
      persistMyRooms();
    }
    goHome();
    toast(tr('방에서 나왔어요.'));
  }
  function onRoomDeletedByOwner() {
    if (S.closedByOwner) return;
    stopVoice();
    S.closedByOwner = true;
    const id = S.room ? S.room.id : '';
    if (id) {
      cleanupRoomLocal(id);
      S.myRooms = S.myRooms.filter((x) => x.roomId !== id);
      persistMyRooms();
    }
    S.left = true;
    if (S.ws) { try { S.ws.onclose = null; S.ws.close(); } catch (e) { /* ignore */ } S.ws = null; }
    closeModal();
    const root = $('#modal-root');
    root.hidden = false;
    clear(root);
    root.append(el('div', { class: 'closed-card', role: 'alertdialog', 'aria-label': tr('방이 없어졌어요') },
      el('div', { class: 'closed-emoji', 'aria-hidden': 'true' }, '👋'),
      el('h2', { class: 'closed-title', text: tr('방이 없어졌어요') }),
      el('p', { class: 'closed-text', text: tr('방장이 이 방을 없앴어요.\n대화와 AI 키도 함께 지워졌어요.') }),
      el('button', { class: 'btn btn-primary btn-xl', type: 'button', id: 'btn-closed-home', onClick: () => { S.closedByOwner = false; goHome(); } }, tr('처음으로'))
    ));
  }
  function goHome() {
    stopVoice();
    S.left = true;
    if (S.reconnectTimer) { clearTimeout(S.reconnectTimer); S.reconnectTimer = null; }
    if (S.ws) { try { S.ws.onclose = null; S.ws.close(); } catch (e) { /* ignore */ } S.ws = null; }
    S.room = null; S.me = null; S.token = ''; S.isOwner = false;
    S.members = []; S.assistants = []; S.externalBots = []; S.messages = []; S.pending.clear(); S.onlineIds = new Set();
    S.todos = []; S.todoOpen = null; S.todoAdding = false; S.todoEditing = null; S.streams.clear();
    S.shares = []; S.shareLinks = {}; S.expandedSummaries = {};
    S.replyTo = null; S.pendingAttachment = null; S.uploading = false;
    S.meetingSummarizing = false; S.push.triedFor = '';
    clearTimeout(S.searchTimer);
    S.search = { open: false, q: '', ids: null, results: [] };
    for (const ent of S.fileCache.values()) { try { URL.revokeObjectURL(ent.url); } catch (e) { /* ignore */ } }
    S.fileCache = new Map();
    renderReplyBar();
    renderAttachPreview();
    renderTodoBoard();
    const sbar = $('#search-bar'); if (sbar) sbar.hidden = true;
    const sinp = $('#search-input'); if (sinp) sinp.value = '';
    const sbtn = $('#btn-search'); if (sbtn) { sbtn.classList.remove('active'); sbtn.setAttribute('aria-pressed', 'false'); }
    const sres = $('#search-results'); if (sres) { clear(sres); sres.hidden = true; }
    const scnt = $('#search-count'); if (scnt) scnt.textContent = '';
    S.left = false; S.closedByOwner = false;
    document.title = tr('비서톡 — 친구도 내 AI 비서들도 한 방에');
    history.replaceState(null, '', '/');
    showView('landing');
    renderMyRooms();
    renderAuthSlot();
  }

  /* ══════════════════════════════════════════════════════════════════
     시작
     ══════════════════════════════════════════════════════════════════ */
  async function tryEnterRoom(roomId, token, opts) {
    try {
      const data = await api('/api/rooms/' + encodeURIComponent(roomId), { token });
      S.token = token;
      S.isOwner = !!(data.me && data.me.role === 'owner');
      S.room = null; S.messages = []; S.shares = []; S.shareLinks = {}; S.expandedSummaries = {}; S.todoOpen = null;
      if (!S.isOwner && token.startsWith('m_')) storeMember(roomId, token, data.me);
      applyState(data, { replaceMessages: true });
      enterRoomView();
      return 'ok';
    } catch (e) {
      if (e.status === 401 || e.status === 404) {
        if (opts && opts.fromList) removeMyRoom(roomId, { silent: true });
        return 'auth';
      }
      toast(e.message || tr('방에 들어가지 못했어요.'));
      return 'error';
    }
  }

  async function boot() {
    closeOnBackdrop();
    loadMyRooms();
    try {
      S.notify = localStorage.getItem(NOTIFY_KEY) === '1' && typeof Notification !== 'undefined' && Notification.permission === 'granted';
    } catch (e) { S.notify = false; }
    updateNotifyBtn();
    try {
      const tplRes = await api('/api/templates', { auth: false });
      S.templates = tplRes.templates || [];
      S.providers = tplRes.providers || [];
    } catch (e) {
      S.templates = []; S.providers = [];
    }
    try {
      const st = await api('/api/auth/status', { auth: false });
      S.authStatus = {
        googleEnabled: !!st.googleEnabled,
        defaultAiEnabled: !!st.defaultAiEnabled,
        defaultAiDailyLimit: st.defaultAiDailyLimit || null,
      };
    } catch (e) { /* 기본 비활성 유지 */ }
    try {
      const bn = await api('/api/banner', { auth: false });
      renderGlobalBanner(bn && bn.banner);
    } catch (e) { renderGlobalBanner(null); }
    renderTemplateGrid();
    selectTemplate(S.selectedTemplate);
    renderMyRooms();
    renderAuthSlot();

    const params = new URLSearchParams(location.search);
    /* 구글 로그인 복귀: /?login=세션토큰 → 저장 후 주소에서 제거 */
    const loginParam = params.get('login');
    if (loginParam) {
      setSession(loginParam);
      params.delete('login');
      const rest = params.toString();
      history.replaceState(null, '', '/' + (rest ? '?' + rest : ''));
      await loadSessionUser();
      if (!params.get('room')) {
        showLanding();
        await syncRoomsFromServer();
        if (S.loginUser) toast(tr('☁️ {name}님, Google 로그인됐어요. 내 방 목록을 불러왔어요.', { name: S.loginUser.name }));
        return;
      }
    } else {
      try { S.session = localStorage.getItem(SESSION_KEY) || ''; } catch (e) { S.session = ''; }
      if (S.session) loadSessionUser().then(() => syncRoomsFromServer()).catch(() => { /* ignore */ });
    }

    const roomId = params.get('room');
    if (!roomId) { showLanding(); return; }

    const k = params.get('k');
    if (k) storeOwner(roomId, k);
    const ownerKey = k || (function () { try { return localStorage.getItem('biseo.owner.' + roomId) || ''; } catch (e) { return ''; } })();
    const member = readStoredMember(roomId);
    const entry = S.myRooms.find((x) => x.roomId === roomId);
    const token = ownerKey || (member && member.token) || (entry && entry.key) || '';
    if (token) {
      const res = await tryEnterRoom(roomId, token);
      if (res === 'ok') return;
    }
    const invite = params.get('invite') || (entry && entry.invite) || '';
    if (invite) { await showJoin(roomId, invite); return; }
    history.replaceState(null, '', '/');
    showLanding();
    if (token) {
      if (entry) removeMyRoom(roomId, { silent: true });
      toast(tr('방을 찾을 수 없어요. 링크가 만료되었을 수 있어요.'));
    } else {
      toast(tr('초대 링크가 필요해요. 받은 링크로 다시 들어와 주세요.'));
    }
  }

  /* ── 이벤트 바인딩 ───────────────────────────────────────────────── */
  function bindEvents() {
    const createBtn = $('#btn-create');
    if (createBtn) createBtn.addEventListener('click', createRoom);
    const nameInput = $('#landing-name');
    if (nameInput) nameInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); createRoom(); } });
    const titleInput = $('#landing-title');
    if (titleInput) titleInput.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); createRoom(); } });
    const joinBtn = $('#btn-join');
    if (joinBtn) joinBtn.addEventListener('click', joinRoom);
    const joinName = $('#join-name');
    if (joinName) joinName.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' && !ev.isComposing) { ev.preventDefault(); joinRoom(); } });

    const homeBtn = $('#btn-home');
    if (homeBtn) homeBtn.addEventListener('click', () => { if (S.room) goHome(); });
    const guideLandingBtn = $('#btn-guide-landing');
    if (guideLandingBtn) guideLandingBtn.addEventListener('click', () => openGuide('start'));
    for (const themeSel of ['#btn-theme-landing', '#btn-theme-room']) {
      const themeBtn = $(themeSel);
      if (themeBtn) themeBtn.addEventListener('click', toggleTheme);
    }
    const guideRoomBtn = $('#btn-guide');
    if (guideRoomBtn) guideRoomBtn.addEventListener('click', () => openGuide('start'));
    /* 📡 실시간 전달 창 — PC 왼쪽 열 토글·접기 / 모바일 상태 칩·시트 */
    for (const id of ['#btn-delivery-toggle', '#btn-delivery-close', '#delivery-chip', '#delivery-sheet-close', '#delivery-sheet-backdrop']) {
      const node = $(id);
      if (!node) continue;
      node.addEventListener('click', () => {
        if (id === '#btn-delivery-toggle') { S.deliveryOpen = true; S.deliveryUnread = 0; saveDeliveryOpen(true); renderDeliveryPanel(); }
        else if (id === '#btn-delivery-close') { S.deliveryOpen = false; saveDeliveryOpen(false); renderDeliveryPanel(); }
        else if (id === '#delivery-chip') openDeliveryDetail();
        else closeDeliverySheet();
      });
    }
    try {
      const mq = window.matchMedia('(min-width: 1100px)');
      const onMq = () => { if (isDeliveryWide()) S.deliverySheetOpen = false; renderDeliveryPanel(); };
      if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onMq);
      else if (typeof mq.addListener === 'function') mq.addListener(onMq);
    } catch (e) { /* ignore */ }
    const aiBtn = $('#btn-ai-invite');
    if (aiBtn) aiBtn.addEventListener('click', () => openAiModal(''));
    const setBtn = $('#btn-settings');
    if (setBtn) setBtn.addEventListener('click', openSettings);
    const searchBtn = $('#btn-search');
    if (searchBtn) searchBtn.addEventListener('click', () => openSearch(!S.search.open));
    const searchClose = $('#search-close');
    if (searchClose) searchClose.addEventListener('click', () => openSearch(false));
    const searchInput = $('#search-input');
    if (searchInput) {
      searchInput.addEventListener('input', onSearchInput);
      searchInput.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); openSearch(false); } });
    }
    const notifyBtn = $('#btn-notify');
    if (notifyBtn) notifyBtn.addEventListener('click', toggleNotify);
    const attachBtn = $('#btn-attach');
    const fileInput = $('#file-input');
    if (attachBtn && fileInput) {
      attachBtn.addEventListener('click', () => { if (!S.uploading) { try { fileInput.click(); } catch (e) { /* ignore */ } } });
      fileInput.addEventListener('change', onFilePicked);
    }
    const sendBtn = $('#btn-send');
    if (sendBtn) sendBtn.addEventListener('click', sendMessage);
    const voiceBtn = $('#btn-voice');
    if (voiceBtn) voiceBtn.addEventListener('click', toggleVoice);
    const orchBtn = $('#btn-orchestrate');
    if (orchBtn) orchBtn.addEventListener('click', orchestrate);
    const composer = $('#composer-input');
    if (composer) {
      composer.addEventListener('input', () => { autoGrow(); showComposerAlert(''); });
      composer.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); sendMessage(); }
      });
    }
    document.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape' && S.modal) { closeModal(); return; }
      if (ev.key === 'Escape' && S.deliverySheetOpen) closeDeliverySheet();
    });
    window.addEventListener('resize', syncAppHeight);
    window.addEventListener('beforeunload', () => { stopVoice(); });
    document.addEventListener('visibilitychange', () => { if (document.hidden && S.voice && S.voice.listening) stopVoice(); });
    if (window.visualViewport) {
      try { window.visualViewport.addEventListener('resize', syncAppHeight); } catch (e) { /* ignore */ }
    }
  }

  /* 🌐 언어 전환(토글·저장값 변경) — 현재 화면의 동적 문구(i18n.js tr() 로 만든 부분)를 다시 그린다 */
  function applyLanguageChange() {
    syncThemeButtons();
    updateNotifyBtn();
    document.title = tr('비서톡 — 친구도 내 AI 비서들도 한 방에');
    if (S.modal && S.modal.type === 'mywebhook') renderMyWebhookModal();
    const roomEl = $('#view-room');
    if (S.room && roomEl && !roomEl.hidden) {
      renderAllRoom();
      if (S.modal && S.modal.type === 'guide') openGuide(S.modal.openId || 'start');
      else if (S.modal && S.modal.type === 'memo') openMemoModal();
    } else if (S.join && $('#view-join') && !$('#view-join').hidden) {
      showJoin(S.join.roomId, S.join.invite);
    } else {
      renderTemplateGrid();
      selectTemplate(S.selectedTemplate);
      renderMyRooms();
      renderAuthSlot();
      renderMyWebhookEntry();
      if (S.modal && S.modal.type === 'guide') openGuide(S.modal.openId || 'start');
    }
  }
  document.addEventListener('biseotalk:langchange', applyLanguageChange);

  window.addEventListener('DOMContentLoaded', () => {
    syncAppHeight();
    applyTheme(currentTheme(), { persist: false });
    bindEvents();
    boot();
  });
})();
