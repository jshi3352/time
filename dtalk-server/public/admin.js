/* ═══════════════════════════════════════════════════════════════
   동네톡 · 관리자 페이지 (데모)
   · index.html 과 같은 localStorage('dongnetalk.v1') 를 읽고 써서
     신고 처리·방 종료·회원 정지·공지·금칙어가 실제로 연동됩니다.
   · 서버 연결 전 데모라서 로그인 없이 이 기기의 데이터만 다룹니다.
     (실서버에서는 서버 미들웨어가 role === 'admin' 을 검사합니다)
   ═══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  /* ── 홈서버 관리자 모드 ──────────────────────────────────────
     이 파일은 동네톡 홈서버(dtalk-server/public/admin.html)에서 동작합니다.
     모든 데이터·조치는 같은 주소의 /api/admin/* 에서 오고, 서버가 role==='admin'을 검사합니다. */
  var SERVER = { on: true, user: null, providers: { google: { enabled: false } } };
  function api(method, url, body) {
    var opts = { method: method, credentials: 'same-origin', headers: {} };
    if (body !== undefined && body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(url, opts).then(function (r) {
      return r.text().then(function (t) {
        var data = {};
        try { data = t ? JSON.parse(t) : {}; } catch (e) { data = {}; }
        if (!r.ok) {
          var err = new Error(data.error || ('HTTP ' + r.status));
          err.status = r.status;
          err.data = data;
          throw err;
        }
        return data;
      });
    });
  }

  var LS_KEY = 'dongnetalk.v1';

  var AREAS = {
    'cheonan-seobuk': { city: '천안시', district: '서북구', dong: '성정동' },
    'cheonan-dongnam': { city: '천안시', district: '동남구', dong: '청수동' },
    'seoul-gangnam': { city: '서울시', district: '강남구', dong: '역삼동' },
    'seoul-mapo': { city: '서울시', district: '마포구', dong: '서교동' },
    'busan-haeundae': { city: '부산시', district: '해운대구', dong: '우동' },
    'daejeon-seogu': { city: '대전시', district: '서구', dong: '둔산동' }
  };

  /* app.js 의 DEMO_ROOMS 시드 요약 (id = 'demo-' + areaKey + '-' + 번호) */
  var DEMO_ROOMS = [
    { id: 'demo-cheonan-seobuk-1', areaKey: 'cheonan-seobuk', cat: '동네수다', title: '성정동 저녁 같이 먹을 사람', dong: '성정동', d: 380, members: 8, maxMembers: null, hostUid: 'u-sh', hostNick: '성정동주민' },
    { id: 'demo-cheonan-seobuk-2', areaKey: 'cheonan-seobuk', cat: '맛집/카페', title: '성정동 심야 배달 맛집 공유', dong: '성정동', d: 460, members: 12, maxMembers: 15, hostUid: 'u-dn', hostNick: '동네지기' },
    { id: 'demo-cheonan-seobuk-3', areaKey: 'cheonan-seobuk', cat: '맛집/카페', title: '두정동 카페 신상 정보방', dong: '두정동', d: 1100, members: 14, maxMembers: null, hostUid: 'u-ch', hostNick: '초코라떼' },
    { id: 'demo-cheonan-seobuk-4', areaKey: 'cheonan-seobuk', cat: '운동/산책', title: '불당동 아침 산책 메이트', dong: '불당동', d: 2400, members: 6, maxMembers: 6, hostUid: 'u-bm', hostNick: '밤산책' },
    { id: 'demo-cheonan-seobuk-5', areaKey: 'cheonan-seobuk', cat: '정보/나눔', title: '백석동 나눔·정보 공유방', dong: '백석동', d: 3200, members: 21, maxMembers: null, hostUid: 'u-mj', hostNick: '민지' },
    { id: 'demo-cheonan-seobuk-6', areaKey: 'cheonan-seobuk', cat: '번개모임', title: '천안 주말 번개 모임', dong: '청수동', d: 5200, members: 9, maxMembers: null, hostUid: 'u-rk', hostNick: '러너김' },
    { id: 'demo-cheonan-dongnam-1', areaKey: 'cheonan-dongnam', cat: '동네수다', title: '청수동 동네 수다', dong: '청수동', d: 260, members: 5, maxMembers: null, hostUid: 'u-cd', hostNick: '청수주민' },
    { id: 'demo-cheonan-dongnam-2', areaKey: 'cheonan-dongnam', cat: '맛집/카페', title: '청수 카페 이야기', dong: '청수동', d: 1100, members: 7, maxMembers: null, hostUid: 'u-hs', hostNick: '행복한하루' },
    { id: 'demo-cheonan-dongnam-3', areaKey: 'cheonan-dongnam', cat: '정보/나눔', title: '동남구 정보 공유', dong: '청수동', d: 2900, members: 11, maxMembers: null, hostUid: 'u-cd', hostNick: '청수주민' },
    { id: 'demo-seoul-gangnam-1', areaKey: 'seoul-gangnam', cat: '동네수다', title: '역삼동 점심 같이 드실 분', dong: '역삼동', d: 320, members: 11, maxMembers: null, hostUid: 'u-ys', hostNick: '역삼직장인' },
    { id: 'demo-seoul-gangnam-2', areaKey: 'seoul-gangnam', cat: '맛집/카페', title: '선릉·역삼 카페 투어', dong: '선릉', d: 780, members: 16, maxMembers: 20, hostUid: 'u-lk', hostNick: '이웃사촌' },
    { id: 'demo-seoul-gangnam-3', areaKey: 'seoul-gangnam', cat: '운동/산책', title: '강남 러닝크루 (평일 저녁)', dong: '역삼동', d: 1500, members: 23, maxMembers: null, hostUid: 'u-rn', hostNick: '런런' },
    { id: 'demo-seoul-gangnam-4', areaKey: 'seoul-gangnam', cat: '정보/나눔', title: '논현동 무료 나눔', dong: '논현동', d: 2600, members: 9, maxMembers: null, hostUid: 'u-nh', hostNick: '논현동민' },
    { id: 'demo-seoul-gangnam-5', areaKey: 'seoul-gangnam', cat: '번개모임', title: '주말 한강 번개', dong: '한강', d: 4200, members: 14, maxMembers: null, hostUid: 'u-rn', hostNick: '런런' },
    { id: 'demo-seoul-mapo-1', areaKey: 'seoul-mapo', cat: '동네수다', title: '서교동 골목 수다방', dong: '서교동', d: 280, members: 13, maxMembers: null, hostUid: 'u-sk', hostNick: '서교주민' },
    { id: 'demo-seoul-mapo-2', areaKey: 'seoul-mapo', cat: '맛집/카페', title: '연남동 카페·베이커리', dong: '연남동', d: 620, members: 19, maxMembers: null, hostUid: 'u-yn', hostNick: '연남아저씨' },
    { id: 'demo-seoul-mapo-3', areaKey: 'seoul-mapo', cat: '정보/나눔', title: '합정 정보 나눔', dong: '합정동', d: 2400, members: 8, maxMembers: null, hostUid: 'u-sk', hostNick: '서교주민' },
    { id: 'demo-busan-haeundae-1', areaKey: 'busan-haeundae', cat: '동네수다', title: '우동 동네 수다', dong: '우동', d: 300, members: 9, maxMembers: null, hostUid: 'u-hd', hostNick: '해운대푸들' },
    { id: 'demo-busan-haeundae-2', areaKey: 'busan-haeundae', cat: '운동/산책', title: '해운대 새벽 러닝', dong: '우동', d: 400, members: 12, maxMembers: 12, hostUid: 'u-sj', hostNick: '바다사랑' },
    { id: 'demo-busan-haeundae-3', areaKey: 'busan-haeundae', cat: '맛집/카페', title: '광안리 카페 추천', dong: '광안동', d: 1200, members: 15, maxMembers: null, hostUid: 'u-hd', hostNick: '해운대푸들' },
    { id: 'demo-busan-haeundae-4', areaKey: 'busan-haeundae', cat: '정보/나눔', title: '센텀 정보 공유', dong: '우동', d: 3800, members: 18, maxMembers: null, hostUid: 'u-sj', hostNick: '바다사랑' },
    { id: 'demo-daejeon-seogu-1', areaKey: 'daejeon-seogu', cat: '동네수다', title: '둔산동 저녁 수다', dong: '둔산동', d: 340, members: 10, maxMembers: null, hostUid: 'u-dj', hostNick: '둔산직장인' },
    { id: 'demo-daejeon-seogu-2', areaKey: 'daejeon-seogu', cat: '맛집/카페', title: '둔산 맛집 탐방', dong: '둔산동', d: 900, members: 13, maxMembers: null, hostUid: 'u-mn', hostNick: '민들레' },
    { id: 'demo-daejeon-seogu-3', areaKey: 'daejeon-seogu', cat: '정보/나눔', title: '둔산 정보 공유', dong: '둔산동', d: 3100, members: 7, maxMembers: null, hostUid: 'u-dj', hostNick: '둔산직장인' }
  ];

  /* 데모 방·라운지에 등장하는 샘플 이웃 (회원 관리 목록용) */
  var SAMPLE_USERS = [
    ['u-sh', '성정동주민'], ['u-dn', '동네지기'], ['u-ch', '초코라떼'], ['u-mj', '민지'], ['u-bm', '밤산책'], ['u-rk', '러너김'],
    ['u-cd', '청수주민'], ['u-hs', '행복한하루'], ['u-ys', '역삼직장인'], ['u-lk', '이웃사촌'], ['u-hj', '지우'], ['u-rn', '런런'],
    ['u-nh', '논현동민'], ['u-sk', '서교주민'], ['u-yn', '연남아저씨'], ['u-hd', '해운대푸들'], ['u-sj', '바다사랑'], ['u-dj', '둔산직장인'],
    ['u-mn', '민들레'], ['u-lg1', '라운지지기'], ['u-lg2', '이웃사촌'], ['u-lg3', '초코라떼']
  ];

  var TAB_META = {
    dashboard: { kicker: '대시보드', title: '운영 현황' },
    mes: { kicker: '통합 관리 · AppMES', title: '내 앱 · 홈서버 통합 현황' },
    browser: { kicker: '브라우저 모니터', title: '홈서버 Chrome 실시간 모니터' },
    reports: { kicker: '신고 관리', title: '접수된 신고 처리' },
    rooms: { kicker: '채팅방 관리', title: '채팅방 목록' },
    members: { kicker: '회원 관리', title: '회원 목록' },
    notice: { kicker: '공지 배너', title: '상단 공지 배너' },
    settings: { kicker: '공지·안전 설정', title: '공지·금칙어' },
    points: { kicker: '포인트 · 결제', title: '포인트 · 결제 설정' },
    google: { kicker: '구글 로그인 설정', title: 'Google OAuth 키 설정' }
  };

  var KIND_CHAR = { admin: '관', report: '신', room: '방', block: '차' };
  var KIND_LABEL = { admin: '관리자 조치', report: '신고 접수', room: '방 생성', block: '차단' };

  var AVATAR_TONES = [
    ['#6A78FF', '#3D48DE'], ['#FF9A6C', '#E4572E'], ['#3FCBA6', '#0E8A6C'],
    ['#A47CFF', '#6D28D9'], ['#F5C24C', '#D98800'], ['#5AB4FF', '#1F6FD0']
  ];

  /* ── 상태 저장 (app.js 와 같은 키·같은 모양) ─────────── */
  function defaults() {
    return {
      profile: { nick: '동네주민', photo: null, onboarded: false, tags: [] },
      areaKey: 'cheonan-seobuk',
      areaMode: 'manual',
      rooms: [],
      msgs: {},
      blocked: [],
      reports: [],
      talks: [],
      talkComments: {},
      talkRooms: {},
      joined: {},
      kicked: {},
      demoBase: {},
      notice: '',
      siteNotice: defaultSiteNotice(),
      bannedWords: [],
      moderation: { hiddenMsgs: [], suspended: {}, closedRooms: {}, log: [] },
      authConfig: defaultAuthConfig(),
      serverMembers: [],
      serverActivity: []
    };
  }

  function defaultAuthConfig() {
    return { enabled: false, clientId: '', clientSecret: '', redirectUri: '', adminEmails: '' };
  }

  var NOTICE_UI = { loaded: false, tone: 'warn' };
  var NOTICE_TONES = ['warn', 'info', 'alert'];
  var NOTICE_ICONS = {
    warn: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.2 8.1h2.2l5.1-3.3v10.4l-5.1-3.3H3.2a1 1 0 0 1-1-1V9.1a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M13.4 7.3a3.8 3.8 0 0 1 0 5.4M15.4 5.3a6.6 6.6 0 0 1 0 9.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    info: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 9.2v4M10 6.6v.1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    alert: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.4 17.4 16.2H2.6L10 3.4Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 8.2v3.4M10 13.8v.1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'
  };
  function defaultSiteNotice() {
    return { enabled: false, title: '', body: '', dismissible: true, tone: 'warn', version: 0 };
  }
  function normalizeSiteNotice(raw) {
    var base = defaultSiteNotice();
    if (!raw || typeof raw !== 'object') return base;
    base.enabled = raw.enabled === true;
    base.title = typeof raw.title === 'string' ? raw.title : '';
    base.body = typeof raw.body === 'string' ? raw.body : '';
    base.dismissible = raw.dismissible !== false;
    base.tone = NOTICE_TONES.indexOf(raw.tone) !== -1 ? raw.tone : 'warn';
    base.version = Number(raw.version) || 0;
    return base;
  }

  function normalizeAuthConfig(raw) {
    var base = defaultAuthConfig();
    if (!raw || typeof raw !== 'object') return base;
    base.enabled = raw.enabled === true;
    base.clientId = typeof raw.clientId === 'string' ? raw.clientId.trim() : '';
    base.clientSecret = typeof raw.clientSecret === 'string' ? raw.clientSecret.trim() : '';
    base.clientSecretSet = raw.clientSecretSet === true;
    base.redirectUri = typeof raw.redirectUri === 'string' ? raw.redirectUri.trim() : '';
    base.adminEmails = typeof raw.adminEmails === 'string' ? raw.adminEmails.trim() : '';
    return base;
  }

  function normalize(parsed) {
    var base = defaults();
    if (!parsed || typeof parsed !== 'object') return base;
    Object.keys(base).forEach(function (k) {
      if (parsed[k] === undefined || parsed[k] === null) parsed[k] = base[k];
    });
    if (!parsed.profile || typeof parsed.profile !== 'object') parsed.profile = base.profile;
    if (!parsed.profile.nick) parsed.profile.nick = base.profile.nick;
    if (typeof parsed.profile.photo !== 'string' || parsed.profile.photo.indexOf('data:image/') !== 0) parsed.profile.photo = null;
    if (!Array.isArray(parsed.rooms)) parsed.rooms = [];
    parsed.rooms.forEach(function (r) {
      var n = Number(r.maxMembers);
      r.maxMembers = (isFinite(n) && Math.round(n) === n && n >= 2 && n <= 100) ? n : null;
    });
    if (!Array.isArray(parsed.blocked)) parsed.blocked = [];
    if (!parsed.msgs || typeof parsed.msgs !== 'object') parsed.msgs = {};
    if (!parsed.joined || typeof parsed.joined !== 'object') parsed.joined = {};
    if (!parsed.kicked || typeof parsed.kicked !== 'object') parsed.kicked = {};
    if (!parsed.demoBase || typeof parsed.demoBase !== 'object') parsed.demoBase = {};
    if (!Array.isArray(parsed.reports)) parsed.reports = [];
    parsed.reports.forEach(function (r) {
      if (!r || typeof r !== 'object') return;
      if (r.status !== 'resolved') r.status = 'pending';
      if (typeof r.msgId !== 'string') r.msgId = null;
      if (typeof r.msgText !== 'string') r.msgText = '';
      /* 신고 시 자동 첨부된 맥락 대화 스냅샷 (최대 5건) */
      var ctx = Array.isArray(r.contextMsgs) ? r.contextMsgs : [];
      r.contextMsgs = ctx.filter(function (c) { return c && typeof c === 'object'; }).map(function (c) {
        return {
          id: typeof c.id === 'string' ? c.id : null,
          uid: typeof c.uid === 'string' ? c.uid : null,
          nick: typeof c.nick === 'string' ? c.nick : '이웃',
          text: typeof c.text === 'string' ? c.text : '',
          ts: typeof c.ts === 'number' ? c.ts : 0,
          mine: c.mine === true,
          target: c.target === true
        };
      }).slice(0, 5);
    });
    if (typeof parsed.notice !== 'string') parsed.notice = '';
    if (!Array.isArray(parsed.bannedWords)) parsed.bannedWords = [];
    parsed.bannedWords = parsed.bannedWords.filter(function (w) { return typeof w === 'string' && w.trim(); });
    if (!parsed.moderation || typeof parsed.moderation !== 'object') parsed.moderation = base.moderation;
    var mod = parsed.moderation;
    if (!Array.isArray(mod.hiddenMsgs)) mod.hiddenMsgs = [];
    if (!mod.suspended || typeof mod.suspended !== 'object') mod.suspended = {};
    if (!mod.closedRooms || typeof mod.closedRooms !== 'object') mod.closedRooms = {};
    if (!Array.isArray(mod.log)) mod.log = [];
    parsed.siteNotice = normalizeSiteNotice(parsed.siteNotice);
    parsed.authConfig = normalizeAuthConfig(parsed.authConfig);
    return parsed;
  }

  function load() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return defaults();
      return normalize(JSON.parse(raw));
    } catch (e) {
      return defaults();
    }
  }

  function save() {
    if (SERVER.on) return true;
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(state));
      return true;
    } catch (e) {
      toast('저장 공간이 부족해 저장하지 못했어요');
      return false;
    }
  }

  var state = SERVER.on ? defaults() : load();
  var tab = 'dashboard';
  var reportFilter = 'all';
  var roomFilter = 'all';
  var memberFilter = 'all';
  var memberQuery = '';

  /* ── 유틸 ─────────────────────────────────────────────── */
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function uid(p) { return (p || 'x') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function initial(nick) { return (String(nick || '?').trim().charAt(0) || '?').toUpperCase(); }
  function toneOf(nick) {
    var s = String(nick || '?'), h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973;
    return AVATAR_TONES[h % AVATAR_TONES.length];
  }
  function avatarHtml(nick, photo, extraCls) {
    var cls = 'ad-avatar' + (extraCls ? ' ' + extraCls : '');
    if (photo) return '<span class="' + cls + '" aria-hidden="true"><img src="' + esc(photo) + '" alt=""></span>';
    var t = toneOf(nick);
    return '<span class="' + cls + '" aria-hidden="true" style="background:linear-gradient(150deg,' + t[0] + ',' + t[1] + ')">' + esc(initial(nick)) + '</span>';
  }
  function relTime(ts) {
    if (!ts) return '-';
    var d = Math.max(0, Date.now() - ts);
    var m = Math.floor(d / 60000);
    if (m < 1) return '방금 전';
    if (m < 60) return m + '분 전';
    var h = Math.floor(m / 60);
    if (h < 24) return h + '시간 전';
    return Math.floor(h / 24) + '일 전';
  }
  function fullTime(ts) {
    if (!ts) return '';
    try {
      return new Intl.DateTimeFormat('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ts));
    } catch (e) { return relTime(ts); }
  }
  function distLabel(room) {
    var d = room.d;
    if (d < 500) return room.dong + ' · 500m 이내';
    if (d < 1000) return room.dong + ' · ' + (Math.round(d / 100) * 100) + 'm';
    return room.dong + ' · ' + (d / 1000).toFixed(1) + 'km';
  }
  function areaOf(key) { return AREAS[key] || AREAS['cheonan-seobuk']; }
  function areaName(keyOrRoom) { var k = keyOrRoom || state.areaKey; var a = areaOf(k); return a.city + ' ' + a.district + ' ' + a.dong; }

  function mod() {
    if (!state.moderation || typeof state.moderation !== 'object') state.moderation = defaults().moderation;
    var m = state.moderation;
    if (!Array.isArray(m.hiddenMsgs)) m.hiddenMsgs = [];
    if (!m.suspended || typeof m.suspended !== 'object') m.suspended = {};
    if (!m.closedRooms || typeof m.closedRooms !== 'object') m.closedRooms = {};
    if (!Array.isArray(m.log)) m.log = [];
    return m;
  }
  function logAction(kind, text) {
    var m = mod();
    m.log.unshift({ id: uid('log'), at: Date.now(), kind: kind || 'admin', text: text });
    if (m.log.length > 60) m.log.length = 60;
  }

  /* ── 토스트·확인 모달 ─────────────────────────────────── */
  var toastTimer = null;
  function toast(msg) {
    var t = $('#ad-toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('is-on');
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('is-on'); }, 2400);
  }

  var confirmResolve = null;
  function askConfirm(opts) {
    $('#ad-confirm-title').textContent = opts.title || '확인';
    $('#ad-confirm-desc').textContent = opts.desc || '';
    var yes = $('#ad-confirm-yes');
    yes.textContent = opts.yes || '확인';
    yes.className = 'ad-btn sm ' + (opts.safe ? 'solid' : 'soft-danger');
    $('#ad-confirm').hidden = false;
    return new Promise(function (resolve) { confirmResolve = resolve; });
  }
  function closeConfirm(result) {
    $('#ad-confirm').hidden = true;
    var r = confirmResolve;
    confirmResolve = null;
    if (r) r(result);
  }

  /* ── 탭 이동 ──────────────────────────────────────────── */
  function setTab(name) {
    if (!TAB_META[name]) name = 'dashboard';
    tab = name;
    if (name !== 'browser') bmStopAuto();
    $$('#ad-nav .ad-nav-btn').forEach(function (b) {
      var on = b.getAttribute('data-tab') === name;
      b.classList.toggle('is-on', on);
      if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
    });
    $$('.ad-panel').forEach(function (p) {
      var on = p.getAttribute('data-panel') === name;
      p.hidden = !on;
      p.classList.toggle('is-on', on);
    });
    $('#ad-kicker').textContent = TAB_META[name].kicker;
    $('#ad-title').textContent = TAB_META[name].title;
    renderCurrent();
  }

  function renderNavCounts() {
    var pending = state.reports.filter(function (r) { return r.status !== 'resolved'; }).length;
    var badge = $('#nav-pending');
    badge.hidden = pending === 0;
    badge.textContent = pending > 99 ? '99+' : String(pending);
  }

  function renderCurrent() {
    renderNavCounts();
    if (tab === 'dashboard') renderDashboard();
    else if (tab === 'mes') renderMes();
    else if (tab === 'browser') renderBrowser();
    else if (tab === 'reports') renderReports();
    else if (tab === 'rooms') renderRooms();
    else if (tab === 'members') renderMembers();
    else if (tab === 'notice') renderNotice();
    else if (tab === 'settings') renderSettings();
    else if (tab === 'points') renderPoints();
    else if (tab === 'google') renderGoogle();
  }

  /* ═══════════════════════════════════════════════════════
     1) 대시보드
     ═══════════════════════════════════════════════════════ */
  function activityFeed() {
    if (SERVER.on) return (state.serverActivity || []).slice(0, 9);
    var items = [];
    mod().log.forEach(function (l) {
      items.push({ at: l.at, kind: l.kind || 'admin', text: l.text });
    });
    state.reports.forEach(function (r) {
      items.push({
        at: r.at, kind: 'report',
        text: '신고 접수 · ' + r.reason + ' · ' + r.nick + (r.roomTitle ? ' (' + r.roomTitle + ')' : '')
      });
    });
    state.rooms.forEach(function (r) {
      if (r.created) items.push({ at: r.created, kind: 'room', text: '방 생성 · ' + r.title + (r.dong ? ' · ' + r.dong : '') });
    });
    state.blocked.forEach(function (b) {
      if (b.at) items.push({ at: b.at, kind: 'block', text: '사용자 차단 · ' + b.nick });
    });
    return items.filter(function (i) { return i.at && isFinite(i.at); })
      .sort(function (a, b) { return b.at - a.at; })
      .slice(0, 9);
  }

  function renderDashboard() {
    var m = mod();
    var demoOpen = SERVER.on
      ? state.rooms.filter(function (r) { return r.demo && !m.closedRooms[r.id]; }).length
      : DEMO_ROOMS.filter(function (r) { return !m.closedRooms[r.id]; }).length;
    var mineOpen = SERVER.on
      ? state.rooms.filter(function (r) { return !r.demo && !m.closedRooms[r.id]; }).length
      : state.rooms.filter(function (r) { return !m.closedRooms[r.id]; }).length;
    var openRooms = demoOpen + mineOpen;
    var reports = state.reports;
    var pending = reports.filter(function (r) { return r.status !== 'resolved'; }).length;
    var resolved = reports.length - pending;
    var members = buildMembers();
    var suspendedCount = members.filter(function (x) { return !x.me && m.suspended[x.uid]; }).length;
    var closedCount = Object.keys(m.closedRooms).length;
    var hiddenCount = m.hiddenMsgs.length;

    var stats = [
      {
        tone: '', label: '열린 방', num: openRooms, unit: '개',
        sub: '데모 방 ' + demoOpen + ' · 내가 만든 방 ' + mineOpen,
        icon: '<rect x="3.4" y="4.4" width="13.2" height="9.4" rx="2.4" stroke-width="1.5"/><path d="M7 16.8 9.6 14M13 16.8 10.4 14" stroke-width="1.5" stroke-linecap="round"/>'
      },
      {
        tone: 'amber', label: '신고 대기', num: pending, unit: '건',
        sub: '전체 신고 ' + reports.length + '건 · 처리 완료 ' + resolved + '건',
        icon: '<path d="M10 3.2 17.6 16.4H2.4L10 3.2Z" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 8v3.6M10 14v.1" stroke-width="1.6" stroke-linecap="round"/>'
      },
      {
        tone: 'green', label: SERVER.on ? '등록 회원' : '등록 회원 (데모)', num: members.length, unit: '명',
        sub: (SERVER.on ? '홈서버 계정' : '구글 연동 예정') + ' · 정지 ' + suspendedCount + '명',
        icon: '<circle cx="7.6" cy="7" r="2.7" stroke-width="1.5"/><path d="M3 15.8c.6-2.4 2.3-3.7 4.6-3.7s4 1.3 4.6 3.7M13 5a2.4 2.4 0 0 1 0 4.4M14.8 12.4c1.3.5 2.1 1.6 2.5 3.4" stroke-width="1.5" stroke-linecap="round"/>'
      },
      {
        tone: 'red', label: '숨긴 메시지', num: hiddenCount, unit: '개',
        sub: '종료된 방 ' + closedCount + '곳 · 정지 회원 ' + suspendedCount + '명',
        icon: '<circle cx="10" cy="10" r="6.2" stroke-width="1.5"/><path d="M5.7 14.3 14.3 5.7" stroke-width="1.5" stroke-linecap="round"/>'
      }
    ];

    $('#dash-stats').innerHTML = stats.map(function (s) {
      return '' +
        '<div class="ad-stat' + (s.tone ? ' tone-' + s.tone : '') + '">' +
          '<span class="ad-stat-ic" aria-hidden="true"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor">' + s.icon + '</svg></span>' +
          '<p class="ad-stat-label">' + esc(s.label) + '</p>' +
          '<p class="ad-stat-num">' + s.num + '<small>' + esc(s.unit) + '</small></p>' +
          '<p class="ad-stat-sub">' + esc(s.sub) + '</p>' +
        '</div>';
    }).join('');

    var feed = activityFeed();
    $('#dash-feed').innerHTML = feed.length ? feed.map(function (f) {
      return '' +
        '<div class="ad-feed-item">' +
          '<span class="ad-feed-dot kind-' + esc(f.kind) + '" title="' + esc(KIND_LABEL[f.kind] || '활동') + '" aria-hidden="true">' + esc(KIND_CHAR[f.kind] || '·') + '</span>' +
          '<div class="ad-feed-main">' +
            '<p class="ad-feed-text">' + esc(f.text) + '</p>' +
            '<p class="ad-feed-time" title="' + esc(fullTime(f.at)) + '">' + esc(relTime(f.at)) + ' · ' + esc(KIND_LABEL[f.kind] || '활동') + '</p>' +
          '</div>' +
        '</div>';
    }).join('') : '<p class="ad-empty">아직 활동 기록이 없어요. 동네톡에서 신고하거나 방을 만들면 여기에 표시돼요.</p>';

    var notice = String(state.notice || '').trim();
    var words = state.bannedWords || [];
    var googleStatus = googleReadiness();
    var safety = [
      ['라운지 공지', notice || '설정 없음'],
      ['금칙어', words.length ? words.length + '개 · ' + words.slice(0, 3).join(', ') + (words.length > 3 ? ' 외' : '') : '설정 없음'],
      ['Google 로그인', googleStatus.ready ? '연동 준비됨' : '미설정'],
      ['신고 대기', pending + '건'],
      ['종료된 방', closedCount + '곳'],
      ['정지 회원', suspendedCount + '명']
    ];
    $('#dash-safety').innerHTML = safety.map(function (row) {
      return '<div class="ad-summary-row"><span>' + esc(row[0]) + '</span><b>' + esc(row[1]) + '</b></div>';
    }).join('');
  }

  /* ═══════════════════════════════════════════════════════
     2) 신고 관리
     ═══════════════════════════════════════════════════════ */
  function findReport(id) {
    for (var i = 0; i < state.reports.length; i++) if (state.reports[i].id === id) return state.reports[i];
    return null;
  }
  function markResolved(report, result) {
    report.status = 'resolved';
    report.result = result;
    report.resolvedAt = Date.now();
  }

  function snapshotHtml(r) {
    var list = Array.isArray(r.contextMsgs) ? r.contextMsgs : [];
    if (!list.length) {
      return '<p class="ad-snapshot-empty">신고 시점의 맥락 대화 스냅샷이 없어요.</p>';
    }
    var rows = list.map(function (c) {
      return '' +
        '<li class="ad-snapshot-msg' + (c.target ? ' is-target' : '') + (c.mine ? ' is-mine' : '') + '">' +
          '<span class="ad-snapshot-who">' + esc(c.nick || '이웃') +
            (c.target ? '<em>신고 메시지</em>' : '') +
            (c.mine ? '<i>내 메시지</i>' : '') +
          '</span>' +
          '<span class="ad-snapshot-text">' + esc(c.text || '내용 없음') + '</span>' +
          '<span class="ad-snapshot-time">' + esc(c.ts ? fullTime(c.ts) : '') + '</span>' +
        '</li>';
    }).join('');
    return '' +
      '<details class="ad-snapshot" open>' +
        '<summary>최근 대화 스냅샷 ' + list.length + '건 <small>신고 메시지 앞뒤 맥락</small></summary>' +
        '<ol class="ad-snapshot-list">' + rows + '</ol>' +
      '</details>';
  }

  function renderReports() {
    var m = mod();
    var all = state.reports.slice().sort(function (a, b) { return b.at - a.at; });
    var pending = all.filter(function (r) { return r.status !== 'resolved'; });
    var resolved = all.filter(function (r) { return r.status === 'resolved'; });
    $('#rf-all').textContent = all.length;
    $('#rf-pending').textContent = pending.length;
    $('#rf-resolved').textContent = resolved.length;

    var list = reportFilter === 'pending' ? pending : reportFilter === 'resolved' ? resolved : all;
    var box = $('#report-list');

    if (!list.length) {
      box.innerHTML = '<p class="ad-empty">' + (reportFilter === 'all'
        ? '아직 접수된 신고가 없어요.\n동네톡(index.html)에서 메시지를 신고하면 여기에 바로 나타나요.'
        : reportFilter === 'pending' ? '대기 중인 신고가 없어요.' : '처리 완료된 신고가 없어요.') + '</p>';
      return;
    }

    box.innerHTML = list.map(function (r) {
      var done = r.status === 'resolved';
      var isDismissed = done && r.result === '처리 완료(무혐의)';
      var tt = r.targetType || (r.msgId ? 'message' : 'room');
      var contentId = r.talkCommentId || r.talkId || r.msgId || null;
      var contentKind = tt === 'talk_comment' ? '댓글' : tt === 'talk' ? '토크' : '메시지';
      var hasContent = !!contentId && tt !== 'room';
      var msgHidden = !!contentId && m.hiddenMsgs.indexOf(contentId) !== -1;
      var roomClosed = !!(r.roomId && m.closedRooms[r.roomId]);
      var userSuspended = !!m.suspended[r.uid];
      var isMe = r.uid === 'me';

      var actions = '';
      actions += '<button type="button" class="ad-btn sm ' + (isDismissed ? 'is-done' : 'line') + '" data-rep-act="dismiss" data-id="' + esc(r.id) + '"' + (isDismissed ? ' disabled' : '') + '>처리 완료(무혐의)</button>';
      actions += '<button type="button" class="ad-btn sm ' + (msgHidden ? 'is-done' : 'danger') + '" data-rep-act="hideMsg" data-id="' + esc(r.id) + '"' + (msgHidden || !hasContent ? ' disabled' : '') + (hasContent ? '' : ' title="이 신고에는 숨길 게시물 정보가 없어요"') + '>' + (msgHidden ? contentKind + ' 숨김됨' : (hasContent ? contentKind + ' 숨김' : '숨길 게시물 없음')) + '</button>';
      actions += '<button type="button" class="ad-btn sm ' + (roomClosed ? 'is-done' : 'danger') + '" data-rep-act="closeRoom" data-id="' + esc(r.id) + '"' + (roomClosed || !r.roomId ? ' disabled' : '') + '>' + (roomClosed ? '방 종료됨' : '방 강제 종료') + '</button>';
      actions += '<button type="button" class="ad-btn sm ' + (userSuspended ? 'is-done' : 'danger') + '" data-rep-act="suspend" data-id="' + esc(r.id) + '"' + (userSuspended || isMe ? ' disabled' : '') + '>' + (userSuspended ? '정지 중' : (isMe ? '내 계정은 정지 불가' : '작성자 이용 정지')) + '</button>';
      if (done) {
        actions += '<button type="button" class="ad-btn ghost sm" data-rep-act="reopen" data-id="' + esc(r.id) + '">대기로 되돌리기</button>';
      }

      return '' +
        '<article class="ad-item" data-report-card="' + esc(r.id) + '">' +
          '<div class="ad-item-top">' +
            '<div class="ad-item-tags">' +
              '<span class="ad-badge danger">' + esc(r.reason) + '</span>' +
              '<span class="ad-badge ' + (done ? 'resolved' : 'pending') + '">' + (done ? '처리 완료' : '대기 중') + '</span>' +
            '</div>' +
            '<span class="ad-item-time" title="' + esc(fullTime(r.at)) + '">' + esc(relTime(r.at)) + '</span>' +
          '</div>' +
          '<div class="ad-rep-target">' +
            avatarHtml(r.nick, null) +
            '<div class="ad-rep-user">' +
              '<p class="ad-rep-nick">' + esc(r.nick) + '님</p>' +
              '<p class="ad-rep-meta">' + esc(r.roomTitle || '채팅방') + ' · 신고 사유: ' + esc(r.reason) + '</p>' +
            '</div>' +
          '</div>' +
          '<p class="ad-quote' + (r.msgText ? '' : ' is-empty') + '">' + (r.msgText ? esc(r.msgText) : '신고 당시 메시지 내용이 저장되지 않았어요.') + '</p>' +
          snapshotHtml(r) +
          '<p class="ad-rep-result' + (done ? '' : ' is-pending') + '">' +
            (done
              ? '✓ <b>' + esc(r.result || '처리 완료') + '</b> · ' + esc(relTime(r.resolvedAt || r.at))
              : '검토가 필요한 신고예요') +
          '</p>' +
          '<div class="ad-item-actions">' + actions + '</div>' +
        '</article>';
    }).join('');
  }

  function serverResolveReport(id, action, okMsg) {
    return api('POST', '/api/admin/reports/' + encodeURIComponent(id) + '/resolve', { action: action })
      .then(function () { return loadServerState(); })
      .then(function () { toast(okMsg); })
      .catch(function () { toast('처리하지 못했어요 · 잠시 후 다시 시도해 주세요'); });
  }
  function serverReopenReport(id) {
    return api('POST', '/api/admin/reports/' + encodeURIComponent(id) + '/reopen', {})
      .then(function () { return loadServerState(); })
      .then(function () { toast('신고를 대기 상태로 되돌렸어요 · 이미 실행한 조치는 유지돼요'); })
      .catch(function () { toast('되돌리지 못했어요'); });
  }

  function onReportAction(act, id) {
    var r = findReport(id);
    if (!r) return;

    if (SERVER.on) {
      if (act === 'dismiss') { serverResolveReport(id, 'dismiss', '신고를 무혐의로 처리했어요'); return; }
      if (act === 'reopen') { serverReopenReport(id); return; }
      if (act === 'hideMsg') {
        if (!r.msgId && !r.talkId && !r.talkCommentId) return;
        var kind = r.targetType === 'talk_comment' ? '댓글' : (r.targetType === 'talk' ? '토크' : '메시지');
        askConfirm({
          title: kind + '을(를) 숨길까요?',
          desc: '"' + r.nick + '"님의 이 ' + kind + '을(를) 동네톡 모든 기기에서 숨겨요.\n신고는 처리 완료로 바뀝니다.',
          yes: kind + ' 숨김'
        }).then(function (ok) {
          if (!ok) return;
          serverResolveReport(id, 'hide_message', kind + '을(를) 숨겼어요 · 동네톡에서 바로 사라져요');
        });
        return;
      }
      if (act === 'closeRoom') {
        if (!r.roomId) return;
        askConfirm({
          title: '방을 강제 종료할까요?',
          desc: '"' + (r.roomTitle || r.roomId) + '" 방을 동네톡 목록에서 바로 숨겨요.\n채팅방 관리 탭에서 종료 해제로 되돌릴 수 있어요.',
          yes: '방 강제 종료'
        }).then(function (ok) {
          if (!ok) return;
          serverResolveReport(id, 'close_room', '방을 강제 종료했어요 · 동네톡 목록에서 사라져요');
        });
        return;
      }
      if (act === 'suspend') {
        if (!r.uid || r.uid === 'me') return;
        askConfirm({
          title: r.nick + '님을 이용 정지할까요?',
          desc: '정지하면 이 사용자의 메시지가 동네톡 모든 방에서 바로 숨겨져요.\n회원 관리 탭에서 정지 해제로 되돌릴 수 있어요.',
          yes: '이용 정지'
        }).then(function (ok) {
          if (!ok) return;
          serverResolveReport(id, 'suspend_user', r.nick + '님을 이용 정지했어요 · 메시지가 모든 방에서 숨겨져요');
        });
        return;
      }
      return;
    }

    if (act === 'dismiss') {
      markResolved(r, '처리 완료(무혐의)');
      logAction('admin', '신고 처리 완료(무혐의) · ' + r.nick + ' · ' + r.reason);
      save();
      renderCurrent();
      toast('신고를 무혐의로 처리했어요');
      return;
    }
    if (act === 'reopen') {
      r.status = 'pending';
      delete r.result;
      delete r.resolvedAt;
      logAction('admin', '신고 되돌리기(대기) · ' + r.nick + ' · ' + r.reason);
      save();
      renderCurrent();
      toast('신고를 대기 상태로 되돌렸어요 · 이미 실행한 조치는 유지돼요');
      return;
    }
    if (act === 'hideMsg') {
      if (!r.msgId) return;
      askConfirm({
        title: '메시지를 숨길까요?',
        desc: '"' + r.nick + '"님의 이 메시지를 동네톡 모든 기기에서 숨겨요.\n신고는 처리 완료로 바뀝니다.',
        yes: '메시지 숨김'
      }).then(function (ok) {
        if (!ok) return;
        var mm = mod();
        if (mm.hiddenMsgs.indexOf(r.msgId) === -1) mm.hiddenMsgs.push(r.msgId);
        markResolved(r, '메시지 숨김');
        logAction('admin', '메시지 숨김 · ' + r.nick + ' · ' + (r.roomTitle || '채팅방'));
        save();
        renderCurrent();
        toast('메시지를 숨겼어요 · 동네톡에서 바로 사라져요');
      });
      return;
    }
    if (act === 'closeRoom') {
      if (!r.roomId) return;
      askConfirm({
        title: '방을 강제 종료할까요?',
        desc: '"' + (r.roomTitle || r.roomId) + '" 방을 동네톡 목록에서 바로 숨겨요.\n채팅방 관리 탭에서 종료 해제로 되돌릴 수 있어요.',
        yes: '방 강제 종료'
      }).then(function (ok) {
        if (!ok) return;
        mod().closedRooms[r.roomId] = { at: Date.now(), title: r.roomTitle || r.roomId };
        markResolved(r, '방 강제 종료');
        logAction('admin', '방 강제 종료 · ' + (r.roomTitle || r.roomId));
        save();
        renderCurrent();
        toast('방을 강제 종료했어요 · 동네톡 목록에서 사라져요');
      });
      return;
    }
    if (act === 'suspend') {
      if (!r.uid || r.uid === 'me') return;
      askConfirm({
        title: r.nick + '님을 이용 정지할까요?',
        desc: '정지하면 이 사용자의 메시지가 동네톡 모든 방에서 바로 숨겨져요.\n회원 관리 탭에서 정지 해제로 되돌릴 수 있어요.',
        yes: '이용 정지'
      }).then(function (ok) {
        if (!ok) return;
        mod().suspended[r.uid] = { nick: r.nick, at: Date.now() };
        markResolved(r, '작성자 이용 정지');
        logAction('admin', '회원 이용 정지 · ' + r.nick);
        save();
        renderCurrent();
        toast(r.nick + '님을 이용 정지했어요 · 메시지가 모든 방에서 숨겨져요');
      });
    }
  }

  /* ═══════════════════════════════════════════════════════
     3) 채팅방 관리
     ═══════════════════════════════════════════════════════ */
  function roomMemberCount(room) {
    var n = (Number(room.members) || 0) + (room.demo && state.joined && state.joined[room.id] ? 1 : 0);
    if (room.maxMembers) n = Math.min(n, room.maxMembers);
    return n;
  }
  function roomMemberLabel(room) {
    var n = roomMemberCount(room);
    return room.maxMembers ? n + '/' + room.maxMembers + '명' : n + '명';
  }

  function allAdminRooms() {
    if (SERVER.on) return (state.rooms || []).slice();
    var m = mod();
    var list = [];
    state.rooms.slice().sort(function (a, b) { return (b.created || 0) - (a.created || 0); }).forEach(function (r) {
      list.push({
        id: r.id, areaKey: r.areaKey || state.areaKey, cat: r.cat || '동네수다', title: r.title || '이름 없는 방',
        dong: r.dong || areaOf(r.areaKey).dong, d: (typeof r.d === 'number' ? r.d : 0),
        members: r.members || 1, maxMembers: r.maxMembers || null,
        hostUid: (r.host && r.host.uid) || 'me',
        hostNick: (r.host && r.host.nick) || state.profile.nick,
        hostPhoto: (r.host && r.host.photo) || (r.ownerMe ? state.profile.photo : null),
        mine: true, demo: false, created: r.created || 0, closed: !!m.closedRooms[r.id]
      });
    });
    DEMO_ROOMS.forEach(function (r) {
      list.push({
        id: r.id, areaKey: r.areaKey, cat: r.cat, title: r.title, dong: r.dong, d: r.d,
        members: r.members, maxMembers: r.maxMembers, hostUid: r.hostUid, hostNick: r.hostNick, hostPhoto: null,
        mine: false, demo: true, created: 0, closed: !!m.closedRooms[r.id]
      });
    });
    return list;
  }

  function renderRooms() {
    var m = mod();
    var all = allAdminRooms();
    var mine = all.filter(function (r) { return r.mine; });
    var demo = all.filter(function (r) { return r.demo; });
    var closed = all.filter(function (r) { return r.closed; });
    var open = all.filter(function (r) { return !r.closed; });
    $('#rm-all').textContent = all.length;
    $('#rm-mine').textContent = mine.length;
    $('#rm-demo').textContent = demo.length;
    $('#rm-closed').textContent = closed.length;

    var list = roomFilter === 'mine' ? mine : roomFilter === 'demo' ? demo : roomFilter === 'closed' ? closed : open.concat(closed);
    var box = $('#room-list-admin');
    if (!list.length) {
      box.innerHTML = '<p class="ad-empty">' + (roomFilter === 'closed'
        ? '종료된 방이 없어요.'
        : roomFilter === 'mine' ? '아직 내가 만든 방이 없어요. 동네톡에서 방을 만들면 여기에 나타나요.' : '보여 줄 방이 없어요.') + '</p>';
      return;
    }

    box.innerHTML = list.map(function (r) {
      var a = areaOf(r.areaKey);
      var actions = '';
      if (r.closed) {
        actions += '<button type="button" class="ad-btn sm line" data-room-act="reopen" data-id="' + esc(r.id) + '">종료 해제</button>';
      } else {
        actions += '<button type="button" class="ad-btn sm danger" data-room-act="close" data-id="' + esc(r.id) + '">강제 종료</button>';
      }
      if (SERVER.on) {
        // 홈서버 관리자: 방 삭제 — 되돌릴 수 없으므로 모든 방에 빨간 삭제 버튼 + 확인 모달을 둔다 (회원 삭제 버튼과 같은 danger 스타일)
        actions += '<button type="button" class="ad-btn sm danger" data-room-act="delete" data-id="' + esc(r.id) + '">삭제</button>';
      } else if (r.mine) {
        actions += '<button type="button" class="ad-btn sm ghost" data-room-act="delete" data-id="' + esc(r.id) + '">방 삭제</button>';
      }
      var closedAt = r.closed && m.closedRooms[r.id] ? m.closedRooms[r.id].at : 0;
      return '' +
        '<article class="ad-item' + (r.closed ? ' is-closed' : '') + '" data-room-card="' + esc(r.id) + '">' +
          '<div class="ad-item-top">' +
            '<div class="ad-item-tags">' +
              '<span class="ad-badge brand">' + esc(r.cat) + '</span>' +
              '<span class="ad-badge ' + (r.mine ? 'resolved' : '') + '">' + (r.mine ? '내가 만든 방' : (r.demo ? '데모 방' : '회원 방')) + '</span>' +
              (r.closed ? '<span class="ad-badge danger">종료됨</span>' : '') +
            '</div>' +
            '<span class="ad-item-time">' + (r.closed && closedAt ? esc(relTime(closedAt)) + ' 종료' : (r.created ? esc(relTime(r.created)) + ' 생성' : '데모 체험 방')) + '</span>' +
          '</div>' +
          '<h3 class="ad-item-title">' + esc(r.title) + '</h3>' +
          '<div class="ad-rep-target">' +
            avatarHtml(r.hostNick, r.hostPhoto) +
            '<div class="ad-rep-user">' +
              '<p class="ad-rep-nick">' + esc(r.hostNick) + ' <span class="ad-badge brand">방장</span>' +
                ((r.hostAge || r.hostGender) ? ' <span class="ad-badge ' + (r.hostGender === 'M' ? 'gender-m' : r.hostGender === 'F' ? 'gender-f' : '') + '">' + esc(adminAgeGender(r.hostAge, r.hostGender)) + '</span>' : '') +
              '</p>' +
              '<p class="ad-rep-meta">' + esc(a.city + ' ' + a.district + ' · ' + distLabel(r)) + '</p>' +
            '</div>' +
          '</div>' +
          '<div class="ad-room-meta">' +
            '<span class="ad-chip"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8" cy="7.4" r="2.6" stroke="currentColor" stroke-width="1.4"/><path d="M3.4 15.4c.7-2.1 2.5-3.2 4.6-3.2s3.9 1.1 4.6 3.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M14 6.2a2.2 2.2 0 0 1 0 4.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>인원 ' + esc(roomMemberLabel(r)) + '</span>' +
            (r.maxMembers ? '<span class="ad-chip">정원 ' + r.maxMembers + '명</span>' : '<span class="ad-chip">정원 제한 없음</span>') +
            '<span class="ad-chip">' + esc(a.dong) + '</span>' +
          '</div>' +
          '<div class="ad-item-actions">' + actions + '</div>' +
        '</article>';
    }).join('');
  }

  function findAdminRoom(id) {
    if (id && id.indexOf('lounge-') === 0) {
      var key = id.slice(7);
      var a = areaOf(key);
      return { id: id, title: a.city + ' ' + a.district + ' 전체 라운지', mine: false, demo: true };
    }
    var all = allAdminRooms();
    for (var i = 0; i < all.length; i++) if (all[i].id === id) return all[i];
    return null;
  }

  function onRoomAction(act, id) {
    var r = findAdminRoom(id);
    if (!r) return;

    if (SERVER.on) {
      if (act === 'close') {
        askConfirm({
          title: '방을 강제 종료할까요?',
          desc: '"' + r.title + '" 방을 동네톡 목록에서 바로 숨겨요.\n언제든 종료 해제로 되돌릴 수 있어요.',
          yes: '강제 종료'
        }).then(function (ok) {
          if (!ok) return;
          api('POST', '/api/admin/rooms/' + encodeURIComponent(id) + '/close', {})
            .then(function () { return loadServerState(); })
            .then(function () { toast('방을 강제 종료했어요 · 동네톡 목록에서 사라져요'); })
            .catch(function () { toast('방을 종료하지 못했어요'); });
        });
        return;
      }
      if (act === 'reopen') {
        api('POST', '/api/admin/rooms/' + encodeURIComponent(id) + '/reopen', {})
          .then(function () { return loadServerState(); })
          .then(function () { toast('방을 다시 열었어요 · 동네톡에 다시 보여요'); })
          .catch(function () { toast('방을 다시 열지 못했어요'); });
        return;
      }
      if (act === 'delete') {
        // 방 삭제(DELETE /api/admin/rooms/:id) — deleted_at 기록 + 감사 로그 room_deleted + WebSocket room_deleted 브로드캐스트. 복구 불가.
        askConfirm({
          title: '"' + r.title + '" 방을 삭제할까요?',
          desc: '삭제한 방은 목록과 앱에서 즉시 사라지며 복구할 수 없어요. 정말 삭제할까요?',
          yes: '삭제'
        }).then(function (ok) {
          if (!ok) return;
          api('DELETE', '/api/admin/rooms/' + encodeURIComponent(id))
            .then(function () { return loadServerState(); })
            .then(function () { toast('"' + r.title + '" 방을 삭제했어요'); })
            .catch(function () { toast('방을 삭제하지 못했어요'); });
        });
        return;
      }
      return;
    }

    if (act === 'close') {
      askConfirm({
        title: '방을 강제 종료할까요?',
        desc: '"' + r.title + '" 방을 동네톡 목록에서 바로 숨겨요.\n언제든 종료 해제로 되돌릴 수 있어요.',
        yes: '강제 종료'
      }).then(function (ok) {
        if (!ok) return;
        mod().closedRooms[id] = { at: Date.now(), title: r.title };
        logAction('admin', '방 강제 종료 · ' + r.title);
        save();
        renderCurrent();
        toast('방을 강제 종료했어요 · 동네톡 목록에서 사라져요');
      });
      return;
    }
    if (act === 'reopen') {
      delete mod().closedRooms[id];
      logAction('admin', '방 종료 해제 · ' + r.title);
      save();
      renderCurrent();
      toast('방을 다시 열었어요 · 동네톡에 다시 보여요');
      return;
    }
    if (act === 'delete') {
      if (!r.mine) return;
      askConfirm({
        title: '방을 삭제할까요?',
        desc: '"' + r.title + '" 방과 이 기기에 저장된 대화가 지워져요.\n되돌릴 수 없어요.',
        yes: '방 삭제'
      }).then(function (ok) {
        if (!ok) return;
        state.rooms = state.rooms.filter(function (x) { return x.id !== id; });
        if (state.msgs) delete state.msgs[id];
        if (state.joined) delete state.joined[id];
        if (state.kicked) delete state.kicked[id];
        delete mod().closedRooms[id];
        logAction('admin', '방 삭제 · ' + r.title);
        save();
        renderCurrent();
        toast('방을 삭제했어요');
      });
    }
  }

  /* ═══════════════════════════════════════════════════════
     4) 회원 관리
     ═══════════════════════════════════════════════════════ */
  function buildMembers() {
    if (SERVER.on) return (state.serverMembers || []).slice();
    var map = {};
    var order = [];
    function add(uidv, nick, extra) {
      if (!uidv || uidv === 'me') return null;
      if (!map[uidv]) {
        map[uidv] = { uid: uidv, nick: nick || '이웃', photo: null, sample: false, hostCount: 0, msgCount: 0, reportCount: 0, me: false };
        order.push(uidv);
      }
      var mm = map[uidv];
      if (nick) mm.nick = nick;
      if (extra) {
        if (extra.photo) mm.photo = extra.photo;
        if (extra.sample) mm.sample = true;
        if (extra.hostCount) mm.hostCount += extra.hostCount;
        if (extra.msgCount) mm.msgCount += extra.msgCount;
        if (extra.reportCount) mm.reportCount += extra.reportCount;
      }
      return mm;
    }

    SAMPLE_USERS.forEach(function (s) { add(s[0], s[1], { sample: true }); });

    state.rooms.forEach(function (r) {
      if (r.host && r.host.uid && r.host.uid !== 'me') add(r.host.uid, r.host.nick, { photo: r.host.photo || null, hostCount: 1 });
    });
    Object.keys(state.msgs || {}).forEach(function (rid) {
      (state.msgs[rid] || []).forEach(function (msg) {
        if (!msg || msg.uid === 'me') return;
        add(msg.uid, msg.nick, { msgCount: 1 });
      });
    });
    state.reports.forEach(function (r) { if (r.uid && r.uid !== 'me') add(r.uid, r.nick, { reportCount: 1 }); });
    state.blocked.forEach(function (b) { if (b.uid && b.uid !== 'me') add(b.uid, b.nick, {}); });

    var myMsgCount = 0;
    Object.keys(state.msgs || {}).forEach(function (rid) {
      (state.msgs[rid] || []).forEach(function (msg) { if (msg && msg.uid === 'me') myMsgCount++; });
    });

    var list = [{
      uid: 'me', nick: state.profile.nick, photo: state.profile.photo, me: true, sample: false,
      hostCount: state.rooms.length, msgCount: myMsgCount,
      reportCount: state.reports.filter(function (r) { return r.uid === 'me'; }).length
    }];
    order.forEach(function (k) {
      // 샘플 목록에 있던 기본 닉네임이 저장된 메시지 닉네임으로 덮였을 수 있음 — 그대로 사용
      list.push(map[k]);
    });
    return list;
  }

  function adminAgeGender(age, gender) {
    var bits = [];
    if (age) bits.push(age + '세');
    if (gender === 'M') bits.push('남');
    else if (gender === 'F') bits.push('여');
    return bits.join(' · ');
  }

  function memberActivityText(mm) {
    if (mm.me) return '내 프로필 · ' + areaName(state.areaKey);
    var bits = [];
    if (mm.hostCount) bits.push('방장 ' + mm.hostCount);
    if (mm.msgCount) bits.push('메시지 ' + mm.msgCount);
    if (mm.reportCount) bits.push('신고 ' + mm.reportCount);
    if (!bits.length) bits.push(mm.sample ? '데모 이웃' : '참여 이웃');
    return bits.join(' · ');
  }

  function renderMembers() {
    var m = mod();
    var all = buildMembers();
    var susCount = all.filter(function (x) { return !x.me && m.suspended[x.uid]; }).length;
    var normalCount = all.length - susCount;
    // 관리자 계정 수도 함께 센다 — 다른 관리자가 남아 있으면(2명 이상) 다른 관리자 계정도 삭제할 수 있다
    var adminCount = all.filter(function (x) { return x.role === 'admin'; }).length;
    $('#mf-all').textContent = all.length;
    $('#mf-normal').textContent = normalCount;
    $('#mf-suspended').textContent = susCount;

    var q = memberQuery.trim().toLowerCase();
    var list = all.filter(function (x) {
      var suspended = !x.me && !!m.suspended[x.uid];
      if (memberFilter === 'normal' && suspended) return false;
      if (memberFilter === 'suspended' && !suspended) return false;
      if (q && (x.nick + ' ' + x.uid).toLowerCase().indexOf(q) === -1) return false;
      return true;
    });

    var box = $('#member-list');
    if (!list.length) {
      box.innerHTML = '<p class="ad-empty">조건에 맞는 회원이 없어요.</p>';
      return;
    }

    box.innerHTML = list.map(function (x) {
      var suspended = !x.me && !!m.suspended[x.uid];
      var susInfo = suspended ? m.suspended[x.uid] : null;
      var action;
      if (x.me) {
        action = '<button type="button" class="ad-btn sm line" disabled title="내 프로필은 여기서 정지·삭제할 수 없어요">내 프로필</button>';
      } else if (suspended) {
        action = '<button type="button" class="ad-btn sm line" data-member-act="unsuspend" data-uid="' + esc(x.uid) + '">정지 해제</button>';
      } else {
        action = '<button type="button" class="ad-btn sm danger" data-member-act="suspend" data-uid="' + esc(x.uid) + '" data-nick="' + esc(x.nick) + '">이용 정지</button>';
      }
      // 회원 삭제 — 자기 자신은 삭제할 수 없다.
      // 다른 관리자 계정은 남는 관리자가 있을 때(adminCount > 1)만 삭제할 수 있고, 마지막 관리자면 비활성 버튼으로 표시한다.
      if (!x.me && SERVER.on) {
        if (x.role === 'admin' && adminCount <= 1) {
          action += '<button type="button" class="ad-btn sm danger" disabled title="마지막 관리자 계정은 삭제할 수 없어요">삭제</button>';
        } else {
          action += '<button type="button" class="ad-btn sm danger" data-member-act="delete" data-uid="' + esc(x.uid) + '" data-nick="' + esc(x.nick) + '" data-email="' + esc(x.email || '') + '"' + (x.role === 'admin' ? ' data-role="admin"' : '') + '>삭제</button>';
        }
      }
      return '' +
        '<article class="ad-item ad-member' + (suspended ? ' is-suspended' : '') + '" data-member-card="' + esc(x.uid) + '">' +
          avatarHtml(x.nick, x.photo, ' lg') +
          '<div class="ad-member-main">' +
            '<p class="ad-member-nick">' + esc(x.nick) +
              (x.me ? '<span class="ad-badge brand">내 프로필</span>' : '') +
              ((x.age || x.gender) ? '<span class="ad-badge ' + (x.gender === 'M' ? 'gender-m' : x.gender === 'F' ? 'gender-f' : '') + '">' + esc(adminAgeGender(x.age, x.gender)) + '</span>' : '') +
              (SERVER.on
                ? ((x.role === 'admin' ? '<span class="ad-badge brand">관리자</span>' : '') + (x.google ? '<span class="ad-badge brand">Google</span>' : ''))
                : '<span class="ad-badge brand">구글 연동 예정</span>') +
              '<span class="ad-badge ' + (suspended ? 'suspended' : 'normal') + '">' + (suspended ? '정지' : '정상') + '</span>' +
            '</p>' +
            '<p class="ad-member-sub">' +
              '<code>' + esc(x.uid) + '</code>' +
              '<span>' + esc(memberActivityText(x)) + '</span>' +
              (x.bio ? '<span class="ad-member-bio">' + esc(x.bio) + '</span>' : '') +
              (suspended ? '<span>정지 ' + esc(relTime(susInfo.at)) + '</span>' : '') +
            '</p>' +
          '</div>' +
          '<div class="ad-member-actions">' + action + '</div>' +
        '</article>';
    }).join('');
  }

  function onMemberAction(act, uidv) {
    if (uidv === 'me') return;
    var mm = null;
    buildMembers().forEach(function (x) { if (x.uid === uidv) mm = x; });
    if (!mm) return;

    if (SERVER.on) {
      var targetId = uidv.replace(/^u:/, '');
      if (act === 'suspend') {
        askConfirm({
          title: mm.nick + '님을 이용 정지할까요?',
          desc: '정지하면 이 사용자의 메시지가 동네톡 모든 방에서 바로 숨겨져요.\n언제든 정지 해제로 되돌릴 수 있어요.',
          yes: '이용 정지'
        }).then(function (ok) {
          if (!ok) return;
          api('POST', '/api/admin/users/' + encodeURIComponent(targetId) + '/suspend', {})
            .then(function () { return loadServerState(); })
            .then(function () { toast(mm.nick + '님을 이용 정지했어요'); })
            .catch(function () { toast('이용 정지하지 못했어요'); });
        });
        return;
      }
      if (act === 'unsuspend') {
        api('POST', '/api/admin/users/' + encodeURIComponent(targetId) + '/unsuspend', {})
          .then(function () { return loadServerState(); })
          .then(function () { toast(mm.nick + '님의 정지를 해제했어요'); })
          .catch(function () { toast('정지를 해제하지 못했어요'); });
        return;
      }
      if (act === 'delete') {
        askConfirm({
          title: mm.nick + '님을 삭제할까요?',
          desc: (mm.role === 'admin' ? '관리자 계정입니다. 다른 관리자가 남아 있어 삭제할 수 있어요.\n' : '')
            + '회원: ' + mm.nick + ' (' + (mm.email || '이메일 없음') + ')\n삭제한 회원은 복구할 수 없어요. 정말 삭제할까요?',
          yes: '삭제'
        }).then(function (ok) {
          if (!ok) return;
          api('DELETE', '/api/admin/users/' + encodeURIComponent(targetId))
            .then(function () { return loadServerState(); })
            .then(function () { toast(mm.nick + '님을 삭제했어요'); })
            .catch(function (e) { toast((e && e.data && e.data.message) || '회원을 삭제하지 못했어요'); });
        });
        return;
      }
      return;
    }

    if (act === 'suspend') {
      askConfirm({
        title: mm.nick + '님을 이용 정지할까요?',
        desc: '정지하면 이 사용자의 메시지가 동네톡 모든 방에서 바로 숨겨져요.\n언제든 정지 해제로 되돌릴 수 있어요.',
        yes: '이용 정지'
      }).then(function (ok) {
        if (!ok) return;
        mod().suspended[uidv] = { nick: mm.nick, at: Date.now() };
        logAction('admin', '회원 이용 정지 · ' + mm.nick);
        save();
        renderCurrent();
        toast(mm.nick + '님을 이용 정지했어요');
      });
      return;
    }
    if (act === 'unsuspend') {
      delete mod().suspended[uidv];
      logAction('admin', '회원 정지 해제 · ' + mm.nick);
      save();
      renderCurrent();
      toast(mm.nick + '님의 정지를 해제했어요');
    }
  }

  /* ═══════════════════════════════════════════════════════
     4-1) 상단 공지 배너 (site_notice · 서버 /api/admin/notice)
     ═══════════════════════════════════════════════════════ */
  function noticeForm() {
    return {
      enabled: $('#sn-enabled').checked === true,
      title: ($('#sn-title').value || '').trim(),
      body: ($('#sn-body').value || '').trim(),
      dismissible: $('#sn-dismissible').checked === true,
      tone: NOTICE_TONES.indexOf(NOTICE_UI.tone) !== -1 ? NOTICE_UI.tone : 'warn'
    };
  }
  function noticePreviewHtml(f) {
    var title = String(f.title || '').trim();
    var body = String(f.body || '').trim();
    if (!f.enabled || (!title && !body)) return '';
    var tone = NOTICE_TONES.indexOf(f.tone) !== -1 ? f.tone : 'warn';
    return '<div class="site-notice" data-tone="' + tone + '">' +
      '<span class="sn-ic" aria-hidden="true">' + NOTICE_ICONS[tone] + '</span>' +
      '<div class="sn-body">' +
        (title ? '<strong class="sn-title">' + esc(title) + '</strong>' : '') +
        (body ? '<p class="sn-text">' + esc(body) + '</p>' : '') +
      '</div>' +
      (f.dismissible ? '<span class="sn-close" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M6 6l8 8M14 6l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg></span>' : '') +
    '</div>';
  }
  function updateNoticePreview() {
    var f = noticeForm();
    var tl = $('#sn-title-len'), bl = $('#sn-body-len');
    if (tl) tl.textContent = String(($('#sn-title').value || '').length);
    if (bl) bl.textContent = String(($('#sn-body').value || '').length);
    $$('#sn-tone .ad-seg-btn').forEach(function (b) {
      b.classList.toggle('is-on', b.getAttribute('data-sntone') === NOTICE_UI.tone);
    });
    var badge = $('#sn-master-badge');
    if (badge) {
      badge.textContent = f.enabled ? '표시 중' : 'OFF';
      badge.className = 'ad-badge ' + (f.enabled ? 'resolved' : 'pending');
    }
    var desc = $('#sn-master-desc');
    if (desc) desc.textContent = f.enabled
      ? '지금은 ON 이에요 · 저장하면 동네톡 화면 맨 위에 이 배너가 나타나요.'
      : '지금은 OFF예요 · 동네톡 화면 맨 위에 배너가 나타나지 않아요.';
    var pv = $('#sn-preview');
    var html = noticePreviewHtml(f);
    if (pv) pv.innerHTML = html || '<p class="ad-sn-preview-off">배너가 꺼져 있거나 내용이 비어 있어요</p>';
    var st = $('#sn-preview-state');
    if (st) st.textContent = html ? '저장 후 동네톡 화면 맨 위에 이렇게 보여요' : '꺼짐 · 배너가 표시되지 않아요';
  }
  function renderNotice() {
    var n = normalizeSiteNotice(state.siteNotice);
    if (!NOTICE_UI.loaded) {
      $('#sn-enabled').checked = n.enabled;
      $('#sn-title').value = n.title;
      $('#sn-body').value = n.body;
      $('#sn-dismissible').checked = n.dismissible;
      NOTICE_UI.tone = n.tone;
      NOTICE_UI.loaded = true;
    }
    noticeError('');
    updateNoticePreview();
  }
  function noticeError(msg) {
    var box = $('#sn-error');
    if (!box) return;
    box.textContent = msg || '';
    box.hidden = !msg;
  }
  function saveNoticeBanner() {
    noticeError('');
    var f = noticeForm();
    if (f.enabled && !f.title && !f.body) {
      noticeError('배너를 켜려면 제목이나 내용을 입력해 주세요.');
      $('#sn-title').focus();
      return;
    }
    var btn = $('#sn-save');
    btn.disabled = true;
    api('PUT', '/api/admin/notice', f).then(function (d) {
      if (d && d.notice) state.siteNotice = d.notice;
      NOTICE_UI.loaded = false;
      renderNotice();
      toast(f.enabled ? '공지 배너를 저장했어요 · 동네톡 화면 맨 위에 바로 보여요' : '공지 배너를 껐어요 · 동네톡에서 배너가 사라져요');
    }).catch(function (e) {
      var msg = (e && e.data && e.data.message) || '공지 배너를 저장하지 못했어요';
      noticeError(msg);
      toast(msg);
    }).then(function () { btn.disabled = false; });
  }

  /* ═══════════════════════════════════════════════════════
     5) 공지·안전 설정
     ═══════════════════════════════════════════════════════ */
  function renderSettings() {
    var input = $('#notice-input');
    if (document.activeElement !== input) input.value = state.notice || '';
    $('#notice-len').textContent = String((input.value || '').length);

    var words = state.bannedWords || [];
    $('#banned-count').textContent = String(words.length);
    $('#banned-list').innerHTML = words.length
      ? words.map(function (w) {
          return '<span class="ad-word">' + esc(w) +
            '<button type="button" data-word-remove="' + esc(w) + '" aria-label="' + esc(w) + ' 삭제">×</button></span>';
        }).join('')
      : '<p class="ad-empty" style="flex:1 0 100%">등록된 금칙어가 없어요. 위에 단어를 입력해 추가해 보세요.</p>';
  }

  function saveNotice() {
    var val = ($('#notice-input').value || '').trim().slice(0, 120);
    if (SERVER.on) {
      api('PUT', '/api/admin/settings/notice', { text: val }).then(function () { return loadServerState(); }).then(function () {
        renderSettings();
        toast(val ? '공지가 저장됐어요 · 동네톡 홈 상단과 라운지에 표시돼요' : '공지를 지웠어요');
      }).catch(function () { toast('공지를 저장하지 못했어요'); });
      return;
    }
    state.notice = val;
    $('#notice-input').value = val;
    logAction('admin', val ? '공지 변경 · ' + val : '공지 삭제');
    save();
    renderSettings();
    toast(val ? '공지가 저장됐어요 · 동네톡 홈 상단과 라운지에 표시돼요' : '공지를 지웠어요');
  }
  function clearNotice() {
    if (SERVER.on) {
      if (!state.notice && !($('#notice-input').value || '').trim()) { toast('이미 공지가 비어 있어요'); return; }
      api('PUT', '/api/admin/settings/notice', { text: '' }).then(function () { return loadServerState(); }).then(function () {
        renderSettings();
        toast('공지를 지웠어요');
      }).catch(function () { toast('공지를 지우지 못했어요'); });
      return;
    }
    if (!state.notice && !($('#notice-input').value || '').trim()) { toast('이미 공지가 비어 있어요'); return; }
    state.notice = '';
    $('#notice-input').value = '';
    logAction('admin', '공지 삭제');
    save();
    renderSettings();
    toast('공지를 지웠어요');
  }
  function addBannedWords() {
    var inp = $('#banned-input');
    var raw = (inp.value || '').split(/[,\n]/);
    if (SERVER.on) {
      var toAdd = raw.map(function (p) { return p.trim().slice(0, 20); }).filter(Boolean);
      if (!toAdd.length) { toast('금칙어를 입력해 주세요'); return; }
      api('POST', '/api/admin/settings/banned-words', { words: toAdd }).then(function (d) {
        var added = (d && d.added) || [];
        if (!added.length) { toast('이미 등록된 금칙어예요'); return null; }
        inp.value = '';
        return loadServerState().then(function () {
          renderSettings();
          toast('금칙어 ' + added.length + '개를 추가했어요');
        });
      }).catch(function () { toast('금칙어를 추가하지 못했어요'); });
      return;
    }
    var words = state.bannedWords || [];
    var added = [];
    raw.forEach(function (part) {
      var w = part.trim().slice(0, 20);
      if (!w) return;
      var dup = words.some(function (x) { return x.toLowerCase() === w.toLowerCase(); });
      if (dup) return;
      words.push(w);
      added.push(w);
    });
    if (!added.length) {
      toast(raw.some(function (p) { return p.trim(); }) ? '이미 등록된 금칙어예요' : '금칙어를 입력해 주세요');
      return;
    }
    state.bannedWords = words;
    logAction('admin', '금칙어 ' + added.length + '개 추가 · ' + added.join(', '));
    save();
    inp.value = '';
    renderSettings();
    toast('금칙어 ' + added.length + '개를 추가했어요');
  }
  function removeBannedWord(word) {
    if (SERVER.on) {
      api('DELETE', '/api/admin/settings/banned-words/' + encodeURIComponent(word)).then(function () { return loadServerState(); }).then(function () {
        renderSettings();
        toast('금칙어를 삭제했어요');
      }).catch(function () { toast('금칙어를 삭제하지 못했어요'); });
      return;
    }
    state.bannedWords = (state.bannedWords || []).filter(function (w) { return w !== word; });
    logAction('admin', '금칙어 삭제 · ' + word);
    save();
    renderSettings();
    toast('금칙어를 삭제했어요');
  }

  /* ═══════════════════════════════════════════════════════
     6) 구글 로그인 설정
     ═══════════════════════════════════════════════════════ */
  function authConfig() {
    if (!state.authConfig || typeof state.authConfig !== 'object') state.authConfig = defaultAuthConfig();
    var c = state.authConfig;
    if (typeof c.enabled !== 'boolean') c.enabled = false;
    ['clientId', 'clientSecret', 'redirectUri', 'adminEmails'].forEach(function (k) {
      if (typeof c[k] !== 'string') c[k] = '';
    });
    if (typeof c.clientSecretSet !== 'boolean') c.clientSecretSet = false;
    return c;
  }

  function suggestedRedirectUri() {
    try {
      return new URL('./api/auth/google/callback', location.href).href;
    } catch (e) {
      return location.origin + '/api/auth/google/callback';
    }
  }

  function googleReadiness() {
    var c = authConfig();
    var missing = [];
    if (!c.clientId) missing.push('Client ID');
    if (!c.clientSecret && !c.clientSecretSet) missing.push('Client Secret');
    if (!c.redirectUri) missing.push('Redirect URI');
    return { ready: !!c.enabled && missing.length === 0, missing: missing };
  }

  function validRedirectUri(v) {
    try {
      var u = new URL(v);
      return u.protocol === 'https:' || u.protocol === 'http:';
    } catch (e) {
      return false;
    }
  }

  function parseAdminEmails(raw) {
    var seen = {};
    var list = [];
    var bad = [];
    String(raw || '').split(',').forEach(function (part) {
      var e = part.trim().toLowerCase();
      if (!e || seen[e]) return;
      seen[e] = true;
      list.push(e);
      if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(e)) bad.push(e);
    });
    return { list: list, bad: bad };
  }

  function setGoogleError(msg) {
    var box = $('#google-form-error');
    if (!box) return;
    box.textContent = msg || '';
    box.hidden = !msg;
  }

  function updateGoogleBadge() {
    var ready = googleReadiness().ready;
    var badge = $('#google-status-badge');
    if (badge) {
      badge.className = 'ad-badge ' + (ready ? 'resolved' : 'pending');
      badge.textContent = ready ? '연동 준비됨' : '미설정';
    }
    var mode = $('#google-mode-badge');
    if (mode) mode.textContent = SERVER.on ? '홈서버' : '데모';
    var preview = $('#google-preview-btn');
    if (preview) preview.classList.toggle('is-off', !ready);
    var cap = $('#google-preview-caption');
    if (cap) {
      var c = authConfig();
      if (ready) cap.textContent = '저장됨 · 동네톡 시작하기 화면에 이 버튼이 바로 표시돼요.';
      else if (!c.enabled) cap.textContent = '구글 로그인을 켜고 키를 저장하면 앱에 이 버튼이 나타나요.';
      else {
        var miss = googleReadiness().missing;
        cap.textContent = (miss.length ? miss.join('·') + '을(를) ' : '키를 ') + '마저 저장하면 버튼이 나타나요.';
      }
    }
  }

  function renderGoogle() {
    var c = authConfig();
    var enabled = $('#google-enabled');
    var id = $('#google-client-id');
    var secret = $('#google-client-secret');
    var redirect = $('#google-redirect-uri');
    var emails = $('#google-admin-emails');
    if (!enabled || !id) return;

    if (document.activeElement !== enabled) enabled.checked = !!c.enabled;
    if (document.activeElement !== id) id.value = c.clientId || '';
    if (document.activeElement !== redirect) redirect.value = c.redirectUri || suggestedRedirectUri();
    if (document.activeElement !== emails) emails.value = c.adminEmails || '';

    var hasSecret = !!c.clientSecret || c.clientSecretSet === true;
    if (document.activeElement !== secret) secret.value = '';
    secret.placeholder = hasSecret ? '설정됨 · •••••• (바꾸려면 새 값 입력)' : 'Client Secret 입력';
    $('#google-secret-clear').hidden = !hasSecret;
    var secretState = $('#google-secret-state');
    secretState.textContent = hasSecret ? '설정됨 · ••••••' : '미설정';
    secretState.classList.toggle('is-set', hasSecret);

    setGoogleError('');
    updateGoogleBadge();
  }

  function saveGoogleSettings() {
    setGoogleError('');
    var c = authConfig();
    var enabled = $('#google-enabled').checked;
    var clientId = ($('#google-client-id').value || '').trim();
    var enteredSecret = ($('#google-client-secret').value || '').trim();
    var secret = enteredSecret || c.clientSecret;
    var redirect = ($('#google-redirect-uri').value || '').trim() || suggestedRedirectUri();
    var mail = parseAdminEmails($('#google-admin-emails').value);

    if (enabled && !clientId) {
      setGoogleError('구글 로그인을 켜려면 Google Client ID를 먼저 입력해 주세요.');
      $('#google-client-id').focus();
      return;
    }
    if (!validRedirectUri(redirect)) {
      setGoogleError('Redirect URI는 https:// 또는 http://로 시작하는 주소여야 해요.');
      $('#google-redirect-uri').focus();
      return;
    }
    if (mail.bad.length) {
      setGoogleError('관리자 이메일 형식을 확인해 주세요: ' + mail.bad.join(', '));
      $('#google-admin-emails').focus();
      return;
    }

    if (SERVER.on) {
      api('PUT', '/api/admin/auth-config', {
        enabled: enabled, clientId: clientId, clientSecret: enteredSecret || '',
        redirectUri: redirect, adminEmails: mail.list.join(', ')
      }).then(function () {
        return loadServerState();
      }).then(function () {
        $('#google-client-secret').value = '';
        renderGoogle();
        toast(enabled
          ? '저장했어요 · 동네톡에 Google 로그인 버튼이 바로 반영돼요'
          : '저장했어요 · 구글 로그인을 사용 안 함으로 바꿨어요');
      }).catch(function (e) {
        var code = e && e.data && e.data.error;
        setGoogleError(code === 'client_id_required' ? '구글 로그인을 켜려면 Google Client ID를 먼저 입력해 주세요.'
          : code === 'bad_email' ? '관리자 이메일 형식을 확인해 주세요.'
            : code === 'bad_redirect_uri' ? 'Redirect URI는 https:// 또는 http://로 시작하는 주소여야 해요.'
              : '저장하지 못했어요 · 잠시 후 다시 시도해 주세요');
      });
      return;
    }
    state.authConfig = {
      enabled: enabled,
      clientId: clientId,
      clientSecret: secret,
      redirectUri: redirect,
      adminEmails: mail.list.join(', ')
    };
    logAction('admin', 'Google 로그인 설정 저장 · ' + (enabled ? '사용' : '사용 안 함') +
      (clientId ? ' · Client ID 설정' : ' · Client ID 없음') +
      (secret ? ' · Client Secret 설정됨' : ' · Client Secret 없음'));
    if (!save()) return;

    $('#google-client-secret').value = '';
    $('#google-redirect-uri').value = redirect;
    $('#google-admin-emails').value = mail.list.join(', ');
    renderGoogle();
    toast(enabled
      ? '저장했어요 · 동네톡에 Google 로그인 버튼이 바로 반영돼요'
      : '저장했어요 · 구글 로그인을 사용 안 함으로 바꿨어요');
  }

  function clearGoogleSecret() {
    var c = authConfig();
    if (!c.clientSecret && !c.clientSecretSet) { toast('저장된 Client Secret이 없어요'); return; }
    askConfirm({
      title: 'Client Secret을 초기화할까요?',
      desc: SERVER.on
        ? '홈서버에 암호화 저장된 Google Client Secret을 지워요.\n구글 로그인은 다시 미설정 상태가 돼요.'
        : '이 브라우저에 저장된 Google Client Secret을 지워요.\n구글 로그인은 다시 미설정 상태가 돼요.',
      yes: '초기화'
    }).then(function (ok) {
      if (!ok) return;
      if (SERVER.on) {
        api('PUT', '/api/admin/auth-config', {
          enabled: c.enabled, clientId: c.clientId, redirectUri: c.redirectUri,
          adminEmails: c.adminEmails, clearSecret: true
        }).then(function () { return loadServerState(); }).then(function () {
          $('#google-client-secret').value = '';
          renderGoogle();
          toast('Client Secret을 초기화했어요');
        }).catch(function () { toast('초기화하지 못했어요'); });
        return;
      }
      state.authConfig.clientSecret = '';
      $('#google-client-secret').value = '';
      logAction('admin', 'Google 로그인 Client Secret 초기화');
      save();
      renderGoogle();
      toast('Client Secret을 초기화했어요');
    });
  }

  function copyRedirectUri() {
    var input = $('#google-redirect-uri');
    var val = (input.value || '').trim() || suggestedRedirectUri();
    input.value = val;
    function fallback() {
      try {
        input.focus();
        input.select();
        var ok = document.execCommand('copy');
        toast(ok ? 'Redirect URI를 복사했어요' : '복사하지 못했어요 · 직접 선택해 복사해 주세요');
      } catch (e) {
        toast('복사하지 못했어요 · 직접 선택해 복사해 주세요');
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(val).then(function () {
        toast('Redirect URI를 복사했어요');
      }, fallback);
    } else {
      fallback();
    }
  }

  /* ═══════════════════════════════════════════════════════
     포인트 · 결제 설정 (마스터 토글 · 토스 코드 · 단가/보상 · 수동 조정 · 이력)
     · 관리자 화면은 과금 OFF 에서도 모든 항목을 조회·저장할 수 있다
     ═══════════════════════════════════════════════════════ */
  var POINTS_UI = { settings: null, ledger: [], summary: null, loaded: false, loading: false, typeFilter: '', query: '', mode: 'sandbox' };
  var PT_TYPE_LABEL = { charge: '충전', room_entry: '방 입장', checkin: '출석체크', create_room: '방 만들기', signup: '가입 축하', admin: '운영자', refund: '환불' };
  var ptSearchTimer = null;

  function ptSetError(sel, msg) {
    var box = $(sel);
    if (!box) return;
    box.textContent = msg || '';
    box.hidden = !msg;
  }
  function ptLoad() {
    if (!SERVER.on) return Promise.resolve();
    var qs = '/api/admin/points/ledger?limit=100' +
      (POINTS_UI.typeFilter ? '&type=' + encodeURIComponent(POINTS_UI.typeFilter) : '') +
      (POINTS_UI.query ? '&q=' + encodeURIComponent(POINTS_UI.query) : '');
    return Promise.all([
      api('GET', '/api/admin/points/settings'),
      api('GET', qs)
    ]).then(function (arr) {
      POINTS_UI.settings = (arr[0] && arr[0].settings) || null;
      POINTS_UI.ledger = (arr[1] && arr[1].ledger) || [];
      POINTS_UI.summary = (arr[1] && arr[1].summary) || null;
      POINTS_UI.loaded = true;
    }).catch(function () {
      POINTS_UI.loaded = true;
      toast('포인트 설정을 불러오지 못했어요');
    });
  }
  function ptNum(n) {
    var v = Number(n || 0);
    if (!isFinite(v)) v = 0;
    try { return v.toLocaleString('ko-KR'); } catch (e) { return String(v); }
  }
  function ptInt(v) {
    var s = String(v == null ? '' : v).trim();
    if (s === '') return NaN;
    var n = Number(s);
    return (isFinite(n) && Math.round(n) === n) ? n : NaN;
  }
  function renderPoints() {
    if (!SERVER.on) return;
    if (!POINTS_UI.loaded) {
      if (!POINTS_UI.loading) {
        POINTS_UI.loading = true;
        ptLoad().then(function () { POINTS_UI.loading = false; renderPoints(); });
      }
      return;
    }
    var s = POINTS_UI.settings;
    if (!s) return;
    var on = s.paymentEnabled === true;
    var chk = $('#pt-payment-enabled');
    if (chk) chk.checked = on;
    var badge = $('#pt-master-badge');
    if (badge) {
      badge.className = 'ad-badge ' + (on ? 'resolved' : 'pending');
      badge.textContent = on ? 'ON · 과금 활성' : 'OFF · 무료 운영';
    }
    var desc = $('#pt-master-desc');
    if (desc) {
      desc.textContent = on
        ? '지금은 ON(과금 활성)이에요 · 새 방에 입장할 때 ' + ptNum(s.entryCostPoints) + 'P가 차감되고 출석체크·방 만들기 보상·충전이 동작해요. 같은 방에 머무는 동안과 다시 들어오기는 무료예요.'
        : '지금은 OFF(무료 운영)예요 · 모든 방 입장이 무료이고 출석체크·방 만들기 보상·가입 보상·입장 차감·충전이 모두 꺼져 있어요. 회원 화면의 포인트 배지·버튼도 완전히 숨겨져요.';
    }
    // 토스 코드
    POINTS_UI.mode = s.tossMode === 'live' ? 'live' : 'sandbox';
    $$('#pt-mode .ad-seg-btn').forEach(function (b) { b.classList.toggle('is-on', b.getAttribute('data-ptmode') === POINTS_UI.mode); });
    var ck = $('#pt-client-key'); if (ck && document.activeElement !== ck) ck.value = s.tossClientKey || '';
    var sk = $('#pt-secret-key');
    var hasSec = s.hasSecretKey === true;
    if (sk && document.activeElement !== sk) sk.value = '';
    if (sk) sk.placeholder = hasSec ? ('설정됨 ' + (s.tossSecretKeyMasked || '••••') + ' (바꾸려면 새 값 입력)') : 'Secret Key 입력';
    var secState = $('#pt-secret-state');
    if (secState) { secState.textContent = hasSec ? ('설정됨 ' + (s.tossSecretKeyMasked || '••••')) : '미설정'; secState.classList.toggle('is-set', hasSec); }
    var secClear = $('#pt-secret-clear'); if (secClear) secClear.hidden = !hasSec;
    var sku = $('#pt-inapp-skus'); if (sku && document.activeElement !== sku) sku.value = s.tossInappSkus || '';
    var note = $('#pt-toss-ready-note');
    if (note) note.textContent = s.tossReady ? '토스 결제 코드 준비됨 · 토글을 켜면 충전 버튼이 나타나요' : 'Client Key 와 Secret Key 를 모두 저장하면 충전을 켤 수 있어요';
    // 단가 · 보상
    var setVal = function (sel, v) { var el = $(sel); if (el && document.activeElement !== el) el.value = String(v); };
    setVal('#pt-points-per-krw', s.pointsPerKrw);
    setVal('#pt-entry-cost', s.entryCostPoints);
    var ci = $('#pt-checkin-enabled'); if (ci) ci.checked = s.checkinEnabled === true;
    setVal('#pt-checkin-reward', s.checkinRewardPoints);
    var cr = $('#pt-create-enabled'); if (cr) cr.checked = s.createRoomEnabled === true;
    setVal('#pt-create-reward', s.createRoomRewardPoints);
    setVal('#pt-create-cap', s.createRoomRewardDailyCap);
    setVal('#pt-signup-reward', s.signupRewardPoints);
    // 회원 선택 목록 (관리자 state 의 serverMembers)
    var sel = $('#pt-adjust-user');
    if (sel) {
      var keep = sel.value;
      var members = (state.serverMembers || []).filter(function (u) { return u && u.userId; });
      members.sort(function (a, b) { return String(a.nick || '').localeCompare(String(b.nick || ''), 'ko'); });
      sel.innerHTML = '<option value="">회원을 선택하세요</option>' + members.map(function (u) {
        return '<option value="' + esc(u.userId) + '">' + esc(u.nick || '이름없음') + (u.email ? ' (' + esc(u.email) + ')' : '') + ' · ' + ptNum(u.points) + 'P' + (u.role === 'admin' ? ' · 관리자' : '') + '</option>';
      }).join('');
      if (keep) sel.value = keep;
    }
    // 변동 이력
    var body = $('#pt-ledger-body');
    var countEl = $('#pt-ledger-count');
    if (countEl) countEl.textContent = String(POINTS_UI.ledger.length);
    var sumEl = $('#pt-ledger-summary');
    if (sumEl && POINTS_UI.summary) {
      sumEl.innerHTML =
        '<span class="ad-pt-sum-chip">전체 잔액 <b>' + ptNum(POINTS_UI.summary.totalBalance) + 'P</b></span>' +
        '<span class="ad-pt-sum-chip">지급 누계 <b>+' + ptNum(POINTS_UI.summary.issued) + 'P</b></span>' +
        '<span class="ad-pt-sum-chip">사용·차감 누계 <b>-' + ptNum(POINTS_UI.summary.used) + 'P</b></span>' +
        '<span class="ad-pt-sum-chip">기록 <b>' + ptNum(POINTS_UI.summary.count) + '건</b></span>';
    }
    if (body) {
      if (!POINTS_UI.ledger.length) {
        body.innerHTML = '<tr><td colspan="6" class="ad-pt-empty">아직 포인트 변동 이력이 없어요</td></tr>';
      } else {
        body.innerHTML = POINTS_UI.ledger.map(function (r) {
          var plus = Number(r.delta) > 0;
          return '<tr>' +
            '<td class="ad-pt-time">' + esc(fullTime(r.createdAt)) + '</td>' +
            '<td><b>' + esc(r.nick || '알 수 없음') + '</b>' + (r.email ? '<small>' + esc(r.email) + '</small>' : '') + '</td>' +
            '<td><span class="ad-badge ' + (r.type === 'charge' || r.type === 'checkin' || r.type === 'signup' || r.type === 'create_room' ? 'resolved' : r.type === 'room_entry' ? 'brand' : 'pending') + '">' + esc(PT_TYPE_LABEL[r.type] || r.type) + '</span></td>' +
            '<td class="ad-pt-delta' + (plus ? ' is-plus' : '') + '">' + (plus ? '+' : '') + ptNum(r.delta) + 'P</td>' +
            '<td class="ad-pt-bal">' + ptNum(r.balanceAfter) + 'P</td>' +
            '<td class="ad-pt-reason">' + esc(r.reason || '') + '</td>' +
          '</tr>';
        }).join('');
      }
    }
    ptSetError('#pt-toss-error', '');
  }

  function savePointsToss() {
    ptSetError('#pt-toss-error', '');
    var body = {
      tossMode: POINTS_UI.mode === 'live' ? 'live' : 'sandbox',
      tossClientKey: ($('#pt-client-key').value || '').trim(),
      tossSecretKey: ($('#pt-secret-key').value || '').trim(),
      tossInappSkus: ($('#pt-inapp-skus').value || '').trim()
    };
    if (body.tossSecretKey && body.tossSecretKey.indexOf('•') !== -1) body.tossSecretKey = ''; // 마스킹 표시는 보존
    api('PUT', '/api/admin/points/settings', body).then(function (d) {
      if (d && d.settings) POINTS_UI.settings = d.settings;
      $('#pt-secret-key').value = '';
      renderPoints();
      toast('토스 결제 코드를 저장했어요' + (POINTS_UI.settings && POINTS_UI.settings.tossReady ? ' · 충전 준비됨' : ''));
    }).catch(function (e) {
      ptSetError('#pt-toss-error', (e && e.data && e.data.message) || '저장하지 못했어요 · 값을 확인해 주세요');
    });
  }
  function savePointsRules() {
    ptSetError('#pt-rules-error', '');
    var ratio = ptInt($('#pt-points-per-krw').value), entry = ptInt($('#pt-entry-cost').value), ckReward = ptInt($('#pt-checkin-reward').value), crReward = ptInt($('#pt-create-reward').value), cap = ptInt($('#pt-create-cap').value), signup = ptInt($('#pt-signup-reward').value);
    var bad = [];
    if (!(ratio >= 1)) bad.push('결제 비율(1원 = N P)은 1 이상의 정수여야 해요');
    if (!(entry >= 0)) bad.push('방 입장 차감 P는 0 이상의 정수여야 해요');
    if (!(ckReward >= 0)) bad.push('출석체크 지급 P는 0 이상의 정수여야 해요');
    if (!(crReward >= 0)) bad.push('방 만들기 지급 P는 0 이상의 정수여야 해요');
    if (!(cap >= 0)) bad.push('일일 최대 횟수는 0 이상의 정수여야 해요');
    if (!(signup >= 0)) bad.push('가입 축하 P는 0 이상의 정수여야 해요');
    if (bad.length) { ptSetError('#pt-rules-error', bad[0]); return; }
    api('PUT', '/api/admin/points/settings', {
      pointsPerKrw: ratio, entryCostPoints: entry,
      checkinEnabled: $('#pt-checkin-enabled').checked, checkinRewardPoints: ckReward,
      createRoomEnabled: $('#pt-create-enabled').checked, createRoomRewardPoints: crReward, createRoomRewardDailyCap: cap,
      signupRewardPoints: signup
    }).then(function (d) {
      if (d && d.settings) POINTS_UI.settings = d.settings;
      renderPoints();
      toast('단가 · 보상 설정을 저장했어요');
    }).catch(function (e) {
      ptSetError('#pt-rules-error', (e && e.data && e.data.message) || '저장하지 못했어요 · 값을 확인해 주세요');
    });
  }
  function togglePointsMaster(next) {
    var chk = $('#pt-payment-enabled');
    askConfirm({
      title: next ? '결제 · 포인트 기능을 켤까요?' : '결제 · 포인트 기능을 끌까요?',
      desc: next
        ? '새 방에 입장할 때 포인트가 차감되고, 출석체크·방 만들기 보상·충전이 켜져요.\n같은 방에 머무는 동안과 다시 들어오기는 무료예요.'
        : '모든 방 입장이 무료로 돌아가요.\n출석체크·방 만들기 보상·가입 보상·입장 차감·충전이 모두 꺼지고, 회원 화면의 포인트 배지·버튼도 숨겨져요.',
      yes: next ? '켜기' : '끄기'
    }).then(function (ok) {
      if (!ok) { if (chk) chk.checked = !next; return; }
      api('PUT', '/api/admin/points/settings', { paymentEnabled: next }).then(function (d) {
        if (d && d.settings) POINTS_UI.settings = d.settings;
        POINTS_UI.loaded = true;
        renderPoints();
        toast(next ? '결제 · 포인트 기능을 켰어요 (ON)' : '결제 · 포인트 기능을 껐어요 · 지금부터 완전 무료 운영 (OFF)');
      }).catch(function () {
        if (chk) chk.checked = !next;
        toast('토글을 바꾸지 못했어요 · 잠시 후 다시 시도해 주세요');
      });
    });
  }
  function clearPointsSecret() {
    if (!POINTS_UI.settings || !POINTS_UI.settings.hasSecretKey) { toast('저장된 Secret Key 가 없어요'); return; }
    askConfirm({ title: '토스 Secret Key 를 초기화할까요?', desc: '서버에 암호화 저장된 토스페이먼츠 Secret Key 를 지워요.\n충전 기능은 다시 키를 저장할 때까지 멈춰요.', yes: '초기화' }).then(function (ok) {
      if (!ok) return;
      api('PUT', '/api/admin/points/settings', { clearSecretKey: true }).then(function (d) {
        if (d && d.settings) POINTS_UI.settings = d.settings;
        $('#pt-secret-key').value = '';
        renderPoints();
        toast('토스 Secret Key 를 초기화했어요');
      }).catch(function () { toast('초기화하지 못했어요'); });
    });
  }
  function submitPointsAdjust() {
    ptSetError('#pt-adjust-error', '');
    var uid = $('#pt-adjust-user').value || '';
    var delta = ptInt($('#pt-adjust-delta').value);
    var reason = ($('#pt-adjust-reason').value || '').trim();
    if (!uid) { ptSetError('#pt-adjust-error', '회원을 선택해 주세요'); return; }
    if (!isFinite(delta) || delta === 0) { ptSetError('#pt-adjust-error', '0 이 아닌 정수를 입력해 주세요 (양수=지급, 음수=차감)'); return; }
    if (!reason) { ptSetError('#pt-adjust-error', '사유를 입력해 주세요'); return; }
    api('POST', '/api/admin/points/adjust', { userId: uid, delta: delta, reason: reason }).then(function (d) {
      $('#pt-adjust-delta').value = '';
      $('#pt-adjust-reason').value = '';
      toast((d.nick || '회원') + '님 ' + (delta > 0 ? '+' : '') + ptNum(delta) + 'P ' + (delta > 0 ? '지급' : '차감') + ' · 잔액 ' + ptNum(d.points) + 'P');
      return loadServerState().then(function () {
        POINTS_UI.loaded = false;
        renderPoints();
      });
    }).catch(function (e) {
      ptSetError('#pt-adjust-error', (e && e.data && e.data.message) || '지급/차감하지 못했어요');
    });
  }
  function reloadPointsLedger() {
    if (!SERVER.on) return;
    var qs = '/api/admin/points/ledger?limit=100' +
      (POINTS_UI.typeFilter ? '&type=' + encodeURIComponent(POINTS_UI.typeFilter) : '') +
      (POINTS_UI.query ? '&q=' + encodeURIComponent(POINTS_UI.query) : '');
    api('GET', qs).then(function (d) {
      POINTS_UI.ledger = (d && d.ledger) || [];
      POINTS_UI.summary = (d && d.summary) || null;
      renderPoints();
    }).catch(function () { toast('이력을 불러오지 못했어요'); });
  }
  function bindPoints() {
    var chk = $('#pt-payment-enabled');
    if (chk) chk.addEventListener('change', function () { togglePointsMaster(chk.checked === true); });
    $$('#pt-mode .ad-seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        POINTS_UI.mode = b.getAttribute('data-ptmode') === 'live' ? 'live' : 'sandbox';
        $$('#pt-mode .ad-seg-btn').forEach(function (x) { x.classList.toggle('is-on', x === b); });
      });
    });
    var tossSave = $('#pt-toss-save'); if (tossSave) tossSave.addEventListener('click', savePointsToss);
    var secClear = $('#pt-secret-clear'); if (secClear) secClear.addEventListener('click', clearPointsSecret);
    var rulesSave = $('#pt-rules-save'); if (rulesSave) rulesSave.addEventListener('click', savePointsRules);
    var adjSubmit = $('#pt-adjust-submit'); if (adjSubmit) adjSubmit.addEventListener('click', submitPointsAdjust);
    var ref = $('#pt-ledger-refresh');
    if (ref) ref.addEventListener('click', function () {
      POINTS_UI.loaded = false;
      loadServerState().then(function () { return ptLoad(); }).then(function () {
        POINTS_UI.loaded = true;
        renderPoints();
        toast('포인트 설정·이력을 새로고침했어요');
      }).catch(function () {});
    });
    $$('#pt-ledger-filter .ad-seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        POINTS_UI.typeFilter = b.getAttribute('data-pttype') || '';
        $$('#pt-ledger-filter .ad-seg-btn').forEach(function (x) { x.classList.toggle('is-on', x === b); });
        reloadPointsLedger();
      });
    });
    var search = $('#pt-ledger-search');
    if (search) search.addEventListener('input', function () {
      if (ptSearchTimer) clearTimeout(ptSearchTimer);
      ptSearchTimer = setTimeout(function () {
        POINTS_UI.query = (search.value || '').trim();
        reloadPointsLedger();
      }, 260);
    });
  }

  /* ═══════════════════════════════════════════════════════
     9) 🎛️ 통합 관리 (AppMES · 서버 /api/admin/mes/*)
     ═══════════════════════════════════════════════════════ */
  var MES_UI = { loaded: false, loading: false, data: null, error: '', editingId: null, toastOnDone: false, openStats: {} };
  var MES_CAT_LABELS = { home_app: '홈서버 앱', toss_miniapp: '토스 미니앱', android: 'Android 앱', other: '기타' };

  function mesSafeUrl(u) {
    var s = String(u == null ? '' : u).trim();
    return /^https?:\/\/[^\s"'<>]+$/i.test(s) ? s : '';
  }
  function mesNum(n) {
    var v = Number(n);
    if (!isFinite(v)) return '0';
    try { return v.toLocaleString('ko-KR'); } catch (e) { return String(v); }
  }
  function mesReviewTone(s) {
    var t = String(s || '');
    if (/반려|중단|실패|중지|오류/.test(t)) return 'danger';
    if (/출시|배포|운영|완료/.test(t)) return 'resolved';
    if (/검토|심사|준비|예정|미설치|대기/.test(t)) return 'pending';
    return '';
  }
  function mesStateInfo(state) {
    if (state === 'ok') return { label: '정상', tone: 'resolved', cls: 'is-ok' };
    if (state === 'error') return { label: '장애', tone: 'danger', cls: 'is-error' };
    return { label: '응답없음', tone: '', cls: 'is-down' };
  }
  function mesErrLabel(err) {
    if (err === 'timeout') return '시간 초과';
    if (err === 'network') return '연결 실패';
    return '';
  }
  function mesPad2(n) { return n < 10 ? '0' + n : String(n); }
  function mesClock(ts) {
    var d = new Date(Number(ts) || Date.now());
    return mesPad2(d.getHours()) + ':' + mesPad2(d.getMinutes()) + ':' + mesPad2(d.getSeconds());
  }
  function mesDate(iso) {
    if (!iso) return '';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    return d.getFullYear() + '.' + mesPad2(d.getMonth() + 1) + '.' + mesPad2(d.getDate());
  }
  function mesLoadingHtml(text) {
    return '<p class="ad-mes-loading">' + esc(text || '불러오는 중…') + '</p>';
  }
  /* 마지막 토스 동기화 시각 → '12.31 08:45' (짧은 표기) */
  function mesShortTime(ts) {
    var d = new Date(Number(ts) || 0);
    if (isNaN(d.getTime())) return '';
    return mesPad2(d.getMonth() + 1) + '.' + mesPad2(d.getDate()) + ' ' + mesPad2(d.getHours()) + ':' + mesPad2(d.getMinutes());
  }

  function mesRenderKpis() {
    var el = $('#mes-kpis'); if (!el) return;
    var d = MES_UI.data;
    if (!d) {
      el.innerHTML = '<div class="ad-stat"><p class="ad-stat-label">정상 가동 서비스</p><p class="ad-stat-num">–</p><p class="ad-stat-sub">불러오는 중…</p></div>' +
        '<div class="ad-stat"><p class="ad-stat-label">등록 앱</p><p class="ad-stat-num">–</p><p class="ad-stat-sub">불러오는 중…</p></div>' +
        '<div class="ad-stat"><p class="ad-stat-label">최근 집계 토스 사용자 합계</p><p class="ad-stat-num">–</p><p class="ad-stat-sub">불러오는 중…</p></div>';
      return;
    }
    var services = d.services || [];
    var up = services.filter(function (s) { return s.state === 'ok'; }).length;
    var apps = d.apps || [];
    var toss = apps.filter(function (a) { return a.category === 'toss_miniapp' && a.usersCount !== null && a.usersCount !== undefined; });
    var total = toss.reduce(function (sum, a) { return sum + (Number(a.usersCount) || 0); }, 0);
    var notes = toss.map(function (a) {
      return a.name + ' ' + mesNum(a.usersCount) + (a.usersNote ? ' (' + a.usersNote + ')' : '');
    }).join(' · ');
    var ts = d.tossSync || null;
    var syncNote = (ts && ts.at)
      ? '토스 콘솔 자동 갱신 · ' + esc(ts.statsDate || '기준일 미상') + ' 기준 (' + esc(mesShortTime(ts.at)) + ' 반영)'
      : '토스 콘솔 자동 갱신 기록 없음';
    el.innerHTML = '' +
      '<div class="ad-stat tone-green">' +
        '<span class="ad-stat-ic" aria-hidden="true"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor"><path d="M4 10.4 8.2 14.4 16 6.2" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
        '<p class="ad-stat-label">정상 가동 서비스</p>' +
        '<p class="ad-stat-num" id="mes-kpi-up">' + up + ' <small>/ ' + services.length + '</small></p>' +
        '<p class="ad-stat-sub">실시간 HTTP 점검 · ' + esc(mesClock(d.checkedAt)) + ' 기준</p>' +
      '</div>' +
      '<div class="ad-stat">' +
        '<span class="ad-stat-ic" aria-hidden="true"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor"><rect x="3.4" y="3.4" width="5.4" height="5.4" rx="1.4" stroke-width="1.5"/><rect x="11.2" y="3.4" width="5.4" height="5.4" rx="1.4" stroke-width="1.5"/><rect x="3.4" y="11.2" width="5.4" height="5.4" rx="1.4" stroke-width="1.5"/><rect x="11.2" y="11.2" width="5.4" height="5.4" rx="1.4" stroke-width="1.5"/></svg></span>' +
        '<p class="ad-stat-label">등록 앱</p>' +
        '<p class="ad-stat-num" id="mes-kpi-apps">' + apps.length + '<small>개</small></p>' +
        '<p class="ad-stat-sub">홈서버 · 토스 · Android 앱 통합 기록</p>' +
      '</div>' +
      '<div class="ad-stat tone-amber">' +
        '<span class="ad-stat-ic" aria-hidden="true"><svg viewBox="0 0 20 20" fill="none" stroke="currentColor"><circle cx="8" cy="7.6" r="2.7" stroke-width="1.5"/><path d="M3.4 15.8c.6-2.3 2.3-3.6 4.6-3.6s4 1.3 4.6 3.6M13.2 5.4a2.4 2.4 0 0 1 0 4.4M15 12.6c1.3.5 2.1 1.6 2.4 3.2" stroke-width="1.5" stroke-linecap="round"/></svg></span>' +
        '<p class="ad-stat-label">최근 집계 토스 사용자 합계</p>' +
        '<p class="ad-stat-num" id="mes-kpi-users">' + (toss.length ? mesNum(total) + '<small>명</small>' : '–') + '</p>' +
        '<p class="ad-stat-sub" id="mes-kpi-users-note">' + (toss.length ? esc(notes) + ' · ' + syncNote : '아직 집계된 토스 사용자 수가 없어요 · ' + syncNote) + '</p>' +
      '</div>';
  }

  function mesRenderServices() {
    var el = $('#mes-services'); if (!el) return;
    var d = MES_UI.data;
    if (!d) { el.innerHTML = mesLoadingHtml('홈서버 서비스 상태를 점검하는 중…'); return; }
    var services = d.services || [];
    var up = services.filter(function (s) { return s.state === 'ok'; }).length;
    var badge = $('#mes-svc-badge');
    if (badge) {
      badge.textContent = up + ' / ' + services.length + ' 정상';
      badge.className = 'ad-badge ' + (services.length && up === services.length ? 'resolved' : (up === 0 ? 'danger' : 'pending'));
    }
    el.innerHTML = services.map(function (s) {
      var info = mesStateInfo(s.state);
      var link = mesSafeUrl(s.link);
      var meta = (s.status ? 'HTTP ' + esc(s.status) : 'HTTP 응답 없음') + ' · ' + esc(s.latencyMs) + 'ms';
      var errText = (!s.status && s.error) ? mesErrLabel(s.error) : '';
      return '' +
        '<article class="ad-mes-svc ' + info.cls + '" data-service="' + esc(s.id) + '" data-state="' + esc(s.state) + '">' +
          '<div class="ad-mes-svc-top">' +
            '<div class="ad-mes-svc-name"><b>' + esc(s.name) + '</b><span class="ad-chip">:' + esc(s.port) + '</span></div>' +
            '<span class="ad-badge ' + info.tone + '">' + info.label + '</span>' +
          '</div>' +
          '<p class="ad-mes-svc-meta">' + meta + (errText ? ' · ' + esc(errText) : '') + '</p>' +
          '<p class="ad-mes-svc-url" title="' + esc(s.endpoint) + '">' + esc(s.endpoint) + '</p>' +
          (s.hint ? '<p class="ad-mes-svc-hint">' + esc(s.hint) + '</p>' : '') +
          (link ? '<a class="ad-mes-link" href="' + esc(link) + '" target="_blank" rel="noopener noreferrer">바로가기 ↗</a>' : '') +
        '</article>';
    }).join('');
  }

  function mesSortApps(list) {
    return list.slice().sort(function (a, b) {
      var diff = (Number(a.sortOrder) || 0) - (Number(b.sortOrder) || 0);
      if (diff) return diff;
      return String(a.name || '').localeCompare(String(b.name || ''), 'ko');
    });
  }

  /* 📊 토스 상세 통계 — 요약 · OS/성별 비율 · 일별 신규 막대 · 리텐션 · 유입 경로 */
  function mesPctText(part, total) {
    if (!total || total <= 0) return '0%';
    return (Math.round((part / total) * 1000) / 10) + '%';
  }
  function mesStatNum(v, suffix) {
    if (v === null || v === undefined || v === '' || !isFinite(Number(v))) return '–';
    return mesNum(v) + (suffix || '');
  }
  function mesSplitBar(rows) {
    var total = 0;
    rows.forEach(function (r) { total += Number(r.count) || 0; });
    var segs = rows.map(function (r) {
      var n = Number(r.count) || 0;
      var w = total > 0 ? Math.round((n / total) * 1000) / 10 : 0;
      return '<span class="ad-mes-sbar-seg ' + esc(r.cls || '') + '" style="width:' + w + '%"></span>';
    }).join('');
    var legend = rows.map(function (r) {
      var n = Number(r.count) || 0;
      return '<span class="ad-mes-sbar-item"><i class="ad-mes-sbar-dot ' + esc(r.cls || '') + '"></i>' + esc(r.label) +
        ' <b>' + mesNum(n) + '명</b> <small>' + esc(mesPctText(n, total)) + '</small></span>';
    }).join('');
    var aria = rows.map(function (r) { return r.label + ' ' + (Number(r.count) || 0) + '명'; }).join(', ');
    return '<div class="ad-mes-sbar" role="img" aria-label="' + esc(aria) + '">' + segs + '</div>' +
      '<div class="ad-mes-sbar-legend">' + legend + '</div>';
  }
  function mesDailyChart(dailyNew) {
    if (!dailyNew || !dailyNew.length) return '<p class="ad-mes-stats-empty">일별 신규 유저 데이터가 없어요.</p>';
    var list = dailyNew.slice(-14);
    var max = 0;
    list.forEach(function (x) { max = Math.max(max, Number(x.count) || 0); });
    var bars = list.map(function (x) {
      var c = Number(x.count) || 0;
      var h = max > 0 ? Math.max(2, Math.round((c / max) * 64)) : 2;
      var lbl = String(x.date || '').slice(5).replace('-', '.');
      return '<div class="ad-mes-spark-col" title="' + esc(x.date) + ' · ' + mesNum(c) + '명">' +
        '<span class="ad-mes-spark-n">' + mesNum(c) + '</span>' +
        '<span class="ad-mes-spark-bar" style="height:' + h + 'px"></span>' +
        '<span class="ad-mes-spark-x">' + esc(lbl) + '</span>' +
      '</div>';
    }).join('');
    return '<div class="ad-mes-spark" role="img" aria-label="최근 일별 신규 유저 막대 차트">' + bars + '</div>';
  }
  function mesInflowHtml(inflow) {
    if (!inflow) return '<p class="ad-mes-stats-empty">유입 경로 데이터 없음 · 토스 콘솔 차트 집계 미수집</p>';
    var rows = [
      { key: 'search', label: '검색' },
      { key: 'allTab', label: '전체탭' },
      { key: 'miniAppHome', label: '미니앱홈' },
      { key: 'other', label: '기타' }
    ];
    var total = 0;
    rows.forEach(function (r) { total += Number(inflow[r.key]) || 0; });
    if (!total) return '<p class="ad-mes-stats-empty">유입 경로 집계가 모두 0이에요.</p>';
    return '<ul class="ad-mes-inflow">' + rows.map(function (r) {
      var c = Number(inflow[r.key]) || 0;
      var w = Math.round((c / total) * 1000) / 10;
      return '<li><span class="ad-mes-inflow-label">' + esc(r.label) + '</span>' +
        '<span class="ad-mes-inflow-track"><span class="ad-mes-inflow-fill" style="width:' + w + '%"></span></span>' +
        '<span class="ad-mes-inflow-val"><b>' + mesNum(c) + '</b>건 <small>' + esc(mesPctText(c, total)) + '</small></span></li>';
    }).join('') + '</ul>';
  }
  function mesStatsHtml(s, app) {
    if (!s) return '';
    var os = s.os || null, gd = s.gender || null, rt = s.retention || null;
    var totalUsers = (app && app.usersCount !== null && app.usersCount !== undefined) ? app.usersCount : null;
    if (totalUsers === null && os) totalUsers = (Number(os.android) || 0) + (Number(os.ios) || 0);
    var rtHtml = ['day1', 'day2', 'day4', 'day7', 'day12'].map(function (k) {
      var v = rt ? rt[k] : null;
      return '<div class="ad-mes-rt-item"><span>DAY ' + k.slice(3) + '</span><b>' + (v === null || v === undefined ? '–' : mesNum(v) + '%') + '</b></div>';
    }).join('');
    return '' +
      '<div class="ad-mes-stats" data-stats-for="' + esc(app ? app.id : '') + '">' +
        '<div class="ad-mes-stats-head"><b>📊 토스 콘솔 상세 통계</b><span>' + esc(s.statsDate || '기준일 미상') + ' 기준</span></div>' +
        '<div class="ad-mes-stats-grid">' +
          '<div class="ad-mes-sstat"><span>총 사용자</span><b>' + (totalUsers === null ? '–' : mesNum(totalUsers) + '명') + '</b></div>' +
          '<div class="ad-mes-sstat"><span>7일 평균 AU</span><b>' + mesStatNum(s.avgAu7d, '명') + '</b></div>' +
          '<div class="ad-mes-sstat"><span>DAY 1 리텐션</span><b>' + (rt && rt.day1 !== null && rt.day1 !== undefined ? mesNum(rt.day1) + '%' : '–') + '</b></div>' +
          '<div class="ad-mes-sstat"><span>DAY 7 리텐션</span><b>' + (rt && rt.day7 !== null && rt.day7 !== undefined ? mesNum(rt.day7) + '%' : '–') + '</b></div>' +
        '</div>' +
        '<div class="ad-mes-stats-sec"><h4>OS 비율</h4>' + (os
          ? mesSplitBar([{ label: 'Android', count: os.android, cls: 'is-a' }, { label: 'iOS', count: os.ios, cls: 'is-b' }])
          : '<p class="ad-mes-stats-empty">OS 데이터 없음</p>') + '</div>' +
        '<div class="ad-mes-stats-sec"><h4>성별 비율</h4>' + (gd
          ? mesSplitBar([{ label: '남성', count: gd.male, cls: 'is-a' }, { label: '여성', count: gd.female, cls: 'is-b' }])
          : '<p class="ad-mes-stats-empty">성별 데이터 없음</p>') + '</div>' +
        '<div class="ad-mes-stats-sec"><h4>최근 일별 신규 유저 <small>최초 진입 날짜 기준</small></h4>' + mesDailyChart(s.dailyNew) + '</div>' +
        '<div class="ad-mes-stats-sec"><h4>리텐션</h4><div class="ad-mes-rt-row">' + rtHtml + '</div></div>' +
        '<div class="ad-mes-stats-sec"><h4>유입 경로 <small>기간 합계</small></h4>' + mesInflowHtml(s.inflow) + '</div>' +
      '</div>';
  }

  function mesRenderApps() {
    var el = $('#mes-apps'); if (!el) return;
    var d = MES_UI.data;
    var countEl = $('#mes-apps-count');
    if (!d) {
      if (countEl) countEl.textContent = '–';
      el.innerHTML = mesLoadingHtml('앱 목록을 불러오는 중…');
      return;
    }
    var apps = mesSortApps(d.apps || []);
    if (countEl) countEl.textContent = String(apps.length);
    if (!apps.length) {
      el.innerHTML = '<p class="ad-empty" style="grid-column:1/-1">등록된 앱이 없어요. <b>+ 앱 추가</b>로 첫 앱을 등록해 보세요.</p>';
      return;
    }
    el.innerHTML = apps.map(function (a) {
      var svc = mesSafeUrl(a.serviceUrl);
      var repo = mesSafeUrl(a.repoUrl);
      var catLabel = MES_CAT_LABELS[a.category] || a.category || '기타';
      var rt = mesReviewTone(a.reviewStatus);
      var usersHtml = (a.usersCount === null || a.usersCount === undefined)
        ? '<span class="ad-mes-muted">미집계</span>'
        : '<b>' + mesNum(a.usersCount) + '명</b>' + (a.usersNote ? ' <small>' + esc(a.usersNote) + '</small>' : '');
      var hasStats = !!(a.stats && typeof a.stats === 'object');
      var statsOpen = !!(hasStats && MES_UI.openStats[a.id]);
      return '' +
        '<article class="ad-mes-app" data-app-id="' + esc(a.id) + '">' +
          '<div class="ad-mes-app-head">' +
            '<div class="ad-mes-app-title"><span class="ad-mes-cat cat-' + esc(a.category) + '">' + esc(catLabel) + '</span><h3>' + esc(a.name) + '</h3></div>' +
            '<span class="ad-badge ' + rt + '">' + esc(a.reviewStatus || '상태 미입력') + '</span>' +
          '</div>' +
          '<dl class="ad-mes-app-meta">' +
            '<div><dt>버전</dt><dd>' + esc(a.version || '-') + '</dd></div>' +
            '<div><dt>플랫폼</dt><dd>' + esc(a.platform || '-') + '</dd></div>' +
            '<div class="ad-mes-app-users"><dt>사용자</dt><dd>' + usersHtml + '</dd></div>' +
          '</dl>' +
          (a.note ? '<p class="ad-mes-app-note">' + esc(a.note) + '</p>' : '') +
          '<div class="ad-mes-app-foot">' +
            '<div class="ad-mes-app-links">' +
              (svc ? '<a href="' + esc(svc) + '" target="_blank" rel="noopener noreferrer">서비스 열기 ↗</a>' : '') +
              (repo ? '<a href="' + esc(repo) + '" target="_blank" rel="noopener noreferrer">저장소·배포 ↗</a>' : '') +
              (!svc && !repo ? '<span class="ad-mes-muted">등록된 링크 없음</span>' : '') +
            '</div>' +
            '<div class="ad-btn-row">' +
              (hasStats ? '<button type="button" class="ad-btn line sm" data-mes-act="stats" data-id="' + esc(a.id) + '" aria-expanded="' + (statsOpen ? 'true' : 'false') + '">📊 ' + (statsOpen ? '통계 닫기' : '통계 보기') + '</button>' : '') +
              '<button type="button" class="ad-btn line sm" data-mes-act="edit" data-id="' + esc(a.id) + '">수정</button>' +
              '<button type="button" class="ad-btn danger sm" data-mes-act="delete" data-id="' + esc(a.id) + '">삭제</button>' +
            '</div>' +
          '</div>' +
          (statsOpen ? mesStatsHtml(a.stats, a) : '') +
          '<p class="ad-mes-app-updated">마지막 수정 · ' + esc(fullTime(a.updatedAt)) + '</p>' +
        '</article>';
    }).join('');
  }

  function mesRenderGithub() {
    var el = $('#mes-github'); if (!el) return;
    if (!MES_UI.data) { el.innerHTML = mesLoadingHtml('GitHub 커밋을 불러오는 중…'); return; }
    var g = MES_UI.data.github || {};
    if (g.ok) {
      if (!g.commits || !g.commits.length) { el.innerHTML = '<p class="ad-empty">최근 커밋이 없어요.</p>'; return; }
      el.innerHTML = '<ul class="ad-mes-commits">' + g.commits.map(function (c) {
        var url = mesSafeUrl(c.url);
        var meta = [c.author, mesDate(c.date)].filter(Boolean).join(' · ');
        return '' +
          '<li class="ad-mes-commit">' +
            '<span class="ad-mes-sha" title="' + esc(c.sha || '') + '">' + esc(c.shortSha || '') + '</span>' +
            '<div class="ad-mes-commit-main">' +
              (url
                ? '<a class="ad-mes-commit-msg" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(c.message || '') + '</a>'
                : '<span class="ad-mes-commit-msg">' + esc(c.message || '') + '</span>') +
              '<span class="ad-mes-commit-meta">' + esc(meta) + '</span>' +
            '</div>' +
          '</li>';
      }).join('') + '</ul>' +
      '<p class="ad-mes-foot-note">' + (g.cached ? '최근 60초 캐시 결과 · ' : '') + 'GitHub API 기준 최근 5건</p>';
      return;
    }
    var reason = g.error === 'rate_limited'
      ? 'GitHub API 요청 한도(rate limit)에 걸렸어요.'
      : (g.error === 'timeout' ? 'GitHub API 응답이 제한 시간 안에 오지 않았어요.' : 'GitHub API 에 지금 연결할 수 없어요.');
    el.innerHTML = '<div class="ad-mes-fallback">' +
      '<p><b>' + esc(reason) + '</b> 잠시 후 <b>실시간 재점검</b>을 눌러 다시 시도하거나 GitHub 에서 직접 확인해 주세요.</p>' +
      '<a class="ad-console-link" href="https://github.com/jshi3352/time/commits/main" target="_blank" rel="noopener noreferrer">GitHub 커밋 기록 열기 ↗</a>' +
      '</div>';
  }

  function mesRenderChannels() {
    var el = $('#mes-channels'); if (!el) return;
    if (!MES_UI.data) { el.innerHTML = mesLoadingHtml('운영 채널을 불러오는 중…'); return; }
    var list = MES_UI.data.channels || [];
    if (!list.length) { el.innerHTML = '<p class="ad-empty">등록된 운영 채널이 없어요.</p>'; return; }
    el.innerHTML = '<ul class="ad-mes-channel-list">' + list.map(function (c) {
      var url = mesSafeUrl(c.url);
      if (!url) return '';
      return '' +
        '<li><a class="ad-mes-channel" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' +
          '<span class="ad-mes-channel-main"><b>' + esc(c.name) + '</b><small>' + esc(c.handle || url) + '</small></span>' +
          '<span class="ad-mes-channel-go" aria-hidden="true">↗</span>' +
        '</a></li>';
    }).join('') + '</ul>';
  }

  /* 💬 비서톡(biseotalk.com) 공개 상태 — 방 개수·메시지·푸시 여부만 보여 준다(내용·토큰 없음) */
  function mesBiseoUptime(sec) {
    var s = Number(sec);
    if (!isFinite(s) || s < 0) return '';
    if (s < 60) return Math.floor(s) + '초';
    if (s < 3600) return Math.floor(s / 60) + '분';
    if (s < 86400) return Math.floor(s / 3600) + '시간 ' + Math.floor((s % 3600) / 60) + '분';
    return Math.floor(s / 86400) + '일 ' + Math.floor((s % 86400) / 3600) + '시간';
  }
  function mesRenderBiseo() {
    var el = $('#mes-biseo'); if (!el) return;
    var badge = $('#mes-biseo-badge');
    if (!MES_UI.data) {
      if (badge) { badge.textContent = '–'; badge.className = 'ad-badge'; }
      el.innerHTML = mesLoadingHtml('비서톡 공개 상태를 불러오는 중…');
      return;
    }
    var b = MES_UI.data.biseotalk || null;
    if (!b) {
      if (badge) { badge.textContent = '상태 없음'; badge.className = 'ad-badge'; }
      el.innerHTML = '<div class="ad-mes-biseo-fallback"><p>비서톡 상태 정보를 받지 못했어요. <b>실시간 재점검</b>을 눌러 다시 확인해 주세요.</p>' +
        '<a href="https://biseotalk.com" target="_blank" rel="noopener noreferrer">비서톡 열기 ↗</a></div>';
      return;
    }
    var info = mesStateInfo(b.state);
    if (badge) {
      badge.textContent = b.state === 'ok' ? 'online' : (b.state === 'error' ? ('오류' + (b.status ? ' ' + b.status : '')) : '연결 안 됨');
      badge.className = 'ad-badge ' + info.tone;
    }
    if (b.state !== 'ok') {
      var why = b.error === 'timeout' ? '응답 시간 초과' : (b.error === 'bad_response' ? '응답 형식 오류' : (b.status ? 'HTTP ' + b.status : '연결 실패'));
      var siteHref = mesSafeUrl(b.siteUrl) || 'https://biseotalk.com';
      el.innerHTML = '<div class="ad-mes-biseo-fallback">' +
        '<p><b>지금 비서톡 상태를 불러오지 못했어요.</b> (' + esc(why) + ') 잠시 후 <b>실시간 재점검</b>을 눌러 다시 확인하거나 비서톡을 직접 열어 주세요.</p>' +
        '<a href="' + esc(siteHref) + '" target="_blank" rel="noopener noreferrer">비서톡 열기 ↗</a>' +
      '</div>';
      return;
    }
    var pushText = b.pushEnabled === true ? '활성' : (b.pushEnabled === false ? '꺼짐' : '–');
    var pushCls = b.pushEnabled === true ? 'is-on' : (b.pushEnabled === false ? 'is-off' : '');
    var dash = '–';
    var meta = [];
    if (b.version) meta.push('비서톡 v' + esc(b.version));
    if (b.uptimeSec !== null && b.uptimeSec !== undefined) meta.push('가동 ' + esc(mesBiseoUptime(b.uptimeSec)));
    meta.push('공개 /api/health · HTTP ' + esc(b.status) + ' · ' + esc(b.latencyMs) + 'ms' + (b.cached ? ' · 캐시' : ''));
    el.innerHTML = '<div class="ad-mes-biseo-grid">' +
      '<div class="ad-mes-bstat is-ok"><span>서비스 상태</span><b>online</b><small class="ad-mes-bstat-sub">HTTP ' + esc(b.status) + ' · ' + esc(b.latencyMs) + 'ms</small></div>' +
      '<div class="ad-mes-bstat"><span>방 개수</span><b>' + (b.rooms === null || b.rooms === undefined ? dash : mesNum(b.rooms) + '<small>개</small>') + '</b><small class="ad-mes-bstat-sub">rooms</small></div>' +
      '<div class="ad-mes-bstat"><span>메시지 수</span><b>' + (b.messages === null || b.messages === undefined ? dash : mesNum(b.messages) + '<small>개</small>') + '</b><small class="ad-mes-bstat-sub">messages</small></div>' +
      '<div class="ad-mes-bstat ' + pushCls + '"><span>푸시 알림</span><b>' + esc(pushText) + '</b><small class="ad-mes-bstat-sub">pushEnabled</small></div>' +
    '</div>' +
    '<p class="ad-mes-biseo-meta">' + meta.join(' · ') + '</p>';
  }

  function renderMes(skipAutoLoad) {
    var panel = $('#panel-mes'); if (!panel) return;
    var errBox = $('#mes-error');
    if (errBox) { errBox.textContent = MES_UI.error || ''; errBox.hidden = !MES_UI.error; }
    var refBtn = $('#mes-refresh');
    if (refBtn) {
      refBtn.disabled = !!MES_UI.loading;
      refBtn.textContent = MES_UI.loading ? '점검 중…' : '실시간 재점검';
    }
    mesRenderKpis();
    mesRenderServices();
    mesRenderApps();
    mesRenderBiseo();
    mesRenderGithub();
    mesRenderChannels();
    if (!MES_UI.data && !skipAutoLoad && !MES_UI.loading && !MES_UI.error) mesLoad(false);
  }

  function mesLoad(force) {
    if (MES_UI.loading) return;
    MES_UI.loading = true;
    MES_UI.error = '';
    MES_UI.toastOnDone = !!force;
    if (tab === 'mes') renderMes(true);
    api('GET', '/api/admin/mes/overview' + (force ? '?refresh=1' : '')).then(function (d) {
      MES_UI.data = d || {};
      MES_UI.loaded = true;
      MES_UI.error = '';
    }).catch(function (e) {
      MES_UI.error = (e && e.data && e.data.message) || '통합 관리 정보를 불러오지 못했어요 · 잠시 후 다시 시도해 주세요';
    }).then(function () {
      MES_UI.loading = false;
      if (tab === 'mes') renderMes(true);
      if (MES_UI.toastOnDone) {
        MES_UI.toastOnDone = false;
        if (MES_UI.error) toast('실시간 재점검에 실패했어요');
        else {
          var svcs = (MES_UI.data && MES_UI.data.services) || [];
          var up = svcs.filter(function (s) { return s.state === 'ok'; }).length;
          toast('실시간 재점검을 마쳤어요 · 정상 ' + up + ' / ' + svcs.length);
        }
      }
    });
  }

  function mesSetField(sel, val) { var el = $(sel); if (el) el.value = val == null ? '' : String(val); }
  function mesFormError(msg) {
    var box = $('#mes-form-error'); if (!box) return;
    box.textContent = msg || '';
    box.hidden = !msg;
  }
  function mesOpenModal(app) {
    MES_UI.editingId = app ? app.id : null;
    $('#mes-modal-title').textContent = app ? '앱 정보 수정' : '앱 추가';
    mesSetField('#mes-f-name', app ? app.name : '');
    mesSetField('#mes-f-category', app ? (app.category || 'home_app') : 'home_app');
    mesSetField('#mes-f-version', app ? app.version : '');
    mesSetField('#mes-f-platform', app ? app.platform : '');
    mesSetField('#mes-f-review', app ? app.reviewStatus : '');
    mesSetField('#mes-f-users', app && app.usersCount !== null && app.usersCount !== undefined ? app.usersCount : '');
    mesSetField('#mes-f-users-note', app ? app.usersNote : '');
    mesSetField('#mes-f-service-url', app ? app.serviceUrl : '');
    mesSetField('#mes-f-repo-url', app ? app.repoUrl : '');
    mesSetField('#mes-f-note', app ? app.note : '');
    mesSetField('#mes-f-sort', app ? app.sortOrder : '');
    mesFormError('');
    $('#mes-app-modal').hidden = false;
    setTimeout(function () { var f = $('#mes-f-name'); if (f) f.focus(); }, 30);
  }
  function mesCloseModal() {
    var m = $('#mes-app-modal'); if (m) m.hidden = true;
    MES_UI.editingId = null;
  }
  function mesFormValues() {
    var usersRaw = ($('#mes-f-users').value || '').trim();
    var sortRaw = ($('#mes-f-sort').value || '').trim();
    var out = {
      name: ($('#mes-f-name').value || '').trim(),
      category: $('#mes-f-category').value,
      version: ($('#mes-f-version').value || '').trim(),
      platform: ($('#mes-f-platform').value || '').trim(),
      review_status: ($('#mes-f-review').value || '').trim(),
      users_count: usersRaw === '' ? null : Number(usersRaw),
      users_note: ($('#mes-f-users-note').value || '').trim(),
      service_url: ($('#mes-f-service-url').value || '').trim(),
      repo_url: ($('#mes-f-repo-url').value || '').trim(),
      note: ($('#mes-f-note').value || '').trim()
    };
    if (sortRaw !== '') out.sort_order = Number(sortRaw);
    return out;
  }
  function mesSaveApp() {
    mesFormError('');
    var f = mesFormValues();
    if (!f.name) {
      mesFormError('앱 이름을 입력해 주세요.');
      var nf = $('#mes-f-name'); if (nf) nf.focus();
      return;
    }
    var isEdit = !!MES_UI.editingId;
    var btn = $('#mes-modal-save'); if (btn) btn.disabled = true;
    var req = isEdit
      ? api('PUT', '/api/admin/mes/apps/' + encodeURIComponent(MES_UI.editingId), f)
      : api('POST', '/api/admin/mes/apps', f);
    req.then(function (d) {
      if (d && d.app && MES_UI.data) {
        var list = (MES_UI.data.apps || []).slice();
        var idx = -1;
        for (var i = 0; i < list.length; i++) if (list[i].id === d.app.id) { idx = i; break; }
        if (idx >= 0) list[idx] = d.app; else list.push(d.app);
        MES_UI.data.apps = list;
      }
      mesCloseModal();
      if (tab === 'mes') renderMes(true);
      toast(isEdit ? '앱 정보를 수정했어요' : '앱을 추가했어요');
    }).catch(function (e) {
      mesFormError((e && e.data && e.data.message) || '저장하지 못했어요 · 입력값을 확인해 주세요');
    }).then(function () { if (btn) btn.disabled = false; });
  }
  function mesDeleteApp(id) {
    var apps = (MES_UI.data && MES_UI.data.apps) || [];
    var app = null;
    for (var i = 0; i < apps.length; i++) if (apps[i].id === id) { app = apps[i]; break; }
    askConfirm({
      title: '앱 기록 삭제',
      desc: '"' + (app ? app.name : '앱') + '" 기록을 통합 관리 목록에서 삭제할까요?\n저장된 앱 메타데이터만 지우고 실제 앱·서버는 그대로예요.',
      yes: '삭제'
    }).then(function (yes) {
      if (!yes) return;
      api('DELETE', '/api/admin/mes/apps/' + encodeURIComponent(id)).then(function () {
        if (MES_UI.data) MES_UI.data.apps = (MES_UI.data.apps || []).filter(function (x) { return x.id !== id; });
        if (tab === 'mes') renderMes(true);
        toast('앱 기록을 삭제했어요');
      }).catch(function (e) {
        toast((e && e.data && e.data.message) || '삭제하지 못했어요');
      });
    });
  }
  function bindMes() {
    var ref = $('#mes-refresh');
    if (ref) ref.addEventListener('click', function () { mesLoad(true); });
    var add = $('#mes-add');
    if (add) add.addEventListener('click', function () { mesOpenModal(null); });
    var list = $('#mes-apps');
    if (list) list.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-mes-act]') : null;
      if (!btn || btn.disabled) return;
      var act = btn.getAttribute('data-mes-act');
      var id = btn.getAttribute('data-id');
      if (act === 'edit') {
        var apps = (MES_UI.data && MES_UI.data.apps) || [];
        var app = null;
        for (var i = 0; i < apps.length; i++) if (apps[i].id === id) { app = apps[i]; break; }
        if (app) mesOpenModal(app);
      } else if (act === 'delete') {
        mesDeleteApp(id);
      } else if (act === 'stats') {
        MES_UI.openStats[id] = !MES_UI.openStats[id];
        if (tab === 'mes') mesRenderApps();
      }
    });
    var save = $('#mes-modal-save'); if (save) save.addEventListener('click', mesSaveApp);
    var cancel = $('#mes-modal-cancel'); if (cancel) cancel.addEventListener('click', mesCloseModal);
    var closeX = $('#mes-modal-close'); if (closeX) closeX.addEventListener('click', mesCloseModal);
    var modal = $('#mes-app-modal');
    if (modal) modal.addEventListener('click', function (e) {
      if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-mes-modal-close')) mesCloseModal();
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && modal && !modal.hidden) mesCloseModal();
    });
    ['#mes-f-name', '#mes-f-users', '#mes-f-service-url', '#mes-f-repo-url'].forEach(function (sel) {
      var el = $(sel);
      if (el) el.addEventListener('input', function () { mesFormError(''); });
    });
  }

  /* ═══════════════════════════════════════════════════════
     🌐 브라우저 모니터 (홈서버 browser-agent 3006 프록시)
     · 상태: /api/admin/browser/status · 로그인: /check-logins
     · 캡처: /screenshot · 탭 닫기: /tabs/close · 활동: /activity
     · 토큰·비밀값은 서버가 다루고 브라우저에는 내려오지 않는다
     ═══════════════════════════════════════════════════════ */
  var BM_SERVICES = [
    { id: 'youtube', label: '유튜브' },
    { id: 'instagram', label: '인스타' },
    { id: 'coupang', label: '쿠팡' },
    { id: 'toss', label: '토스' },
    { id: 'naver', label: '네이버' }
  ];
  var BM_UI = {
    statusLoaded: false, statusLoading: false, status: null, downMsg: '', statusError: '',
    logins: null, loginLoading: false,
    selectedTabId: '', shotLoading: false, shotDataUrl: '', shotMeta: '', shotError: '',
    tabs: [], activity: [], activityLoaded: false, activityLoading: false,
    auto: false, autoTimer: null
  };
  function bmLoginInfo(status) {
    if (status === 'signed_in') return { label: '로그인됨', tone: 'resolved', cls: 'is-in' };
    if (status === 'signed_out') return { label: '로그아웃', tone: 'danger', cls: 'is-out' };
    if (status === 'error') return { label: '오류', tone: 'danger', cls: 'is-err' };
    if (status === 'unknown') return { label: '확인 불가', tone: 'pending', cls: 'is-unk' };
    return { label: '확인 전', tone: '', cls: 'is-idle' };
  }
  function bmErrText(e, fallback) {
    var d = (e && e.data) || {};
    if (d.message) return String(d.message);
    if (d.error === 'browser_agent_unreachable') return '홈서버 browser-agent가 꺼져 있어요';
    if (d.error === 'browser_agent_not_configured') return '홈서버 browser-agent 토큰이 설정되지 않았어요';
    if (d.error === 'browser_agent_auth_failed') return '홈서버 browser-agent 토큰이 올바르지 않아요';
    if (d.error === 'cdp_not_connected') return '홈서버 Chrome에 연결되어 있지 않아요';
    if (d.error === 'tab_not_found') return '선택한 탭을 Chrome에서 찾지 못했어요';
    if (d.error === 'screenshot_failed') return 'Chrome이 화면을 캡처하지 못했어요';
    return fallback || '브라우저 모니터 정보를 불러오지 못했어요';
  }
  function bmHostPath(u) {
    var s = String(u || '');
    if (!s) return '';
    try {
      var x = new URL(s);
      var p = x.pathname + x.search;
      if (p.length > 64) p = p.slice(0, 64) + '…';
      return x.host + p;
    } catch (e) { return s.length > 80 ? s.slice(0, 80) + '…' : s; }
  }
  function bmRenderSummary() {
    var el = $('#bm-summary'); if (!el) return;
    var st = BM_UI.status;
    var down = $('#bm-down');
    if (down) {
      down.hidden = !BM_UI.downMsg;
      down.textContent = BM_UI.downMsg || '';
    }
    var checkedAt = $('#bm-checked-at');
    if (checkedAt) checkedAt.textContent = st && st.checkedAt ? '마지막 확인 ' + mesClock(st.checkedAt) : '';
    var errBox = $('#bm-error');
    if (errBox) { errBox.textContent = BM_UI.statusError || ''; errBox.hidden = !BM_UI.statusError; }
    var refBtn = $('#bm-refresh');
    if (refBtn) { refBtn.disabled = !!BM_UI.statusLoading; refBtn.textContent = BM_UI.statusLoading ? '확인 중…' : '상태 새로고침'; }
    var chkBtn = $('#bm-check-logins');
    if (chkBtn) { chkBtn.disabled = !!BM_UI.loginLoading; chkBtn.textContent = BM_UI.loginLoading ? '확인 중…' : '로그인 재확인'; }

    var connected = !!(st && st.ok && st.cdpConnected);
    var chromeTxt = connected ? '연결됨' : (BM_UI.statusLoading ? '확인 중…' : '끊김');
    var chromeSub = st && st.ok
      ? ('browser-agent ' + (st.agent && st.agent.version ? 'v' + st.agent.version : '') + (st.chromeBrowser ? ' · ' + st.chromeBrowser : '')).trim()
      : (BM_UI.downMsg || '홈서버 browser-agent 상태를 확인해 주세요');
    if (st && st.ok && !st.chromeFound) chromeSub = 'Chrome 실행 파일을 찾지 못했어요';
    else if (st && st.ok && !st.cdpConnected) chromeSub = 'Chrome 디버그 포트(9222)에 연결되어 있지 않아요';

    var tabCount = st && st.ok ? Number(st.tabCount) || 0 : '–';
    var tabSub = st && st.ok ? '실제 Chrome 창에 열린 탭' : '탭 정보를 불러오지 못했어요';

    var lg = BM_UI.logins;
    var loginNum = '–';
    var loginSub = '로그인 재확인을 눌러 확인해요';
    if (lg && lg.summary) {
      loginNum = lg.summary.signed_in + '/' + lg.summary.total;
      loginSub = '로그인 유지 · ' + (lg.at ? mesClock(lg.at) + ' 확인' : '');
    }
    el.innerHTML = '' +
      '<div class="ad-stat ' + (connected ? 'tone-green' : (st ? 'tone-red' : '')) + '">' +
        '<p class="ad-stat-label">Chrome 연결 상태</p>' +
        '<p class="ad-stat-num">' + esc(chromeTxt) + '</p>' +
        '<p class="ad-stat-sub">' + esc(chromeSub) + '</p>' +
      '</div>' +
      '<div class="ad-stat">' +
        '<p class="ad-stat-label">열린 탭 수</p>' +
        '<p class="ad-stat-num">' + esc(String(tabCount)) + '</p>' +
        '<p class="ad-stat-sub">' + esc(tabSub) + '</p>' +
      '</div>' +
      '<div class="ad-stat ' + (lg && lg.summary && lg.summary.total > 0 && lg.summary.signed_in === lg.summary.total ? 'tone-green' : (lg ? 'tone-amber' : '')) + '">' +
        '<p class="ad-stat-label">로그인 확인 요약</p>' +
        '<p class="ad-stat-num">' + esc(String(loginNum)) + '<small>' + (lg && lg.summary ? ' 정상' : '') + '</small></p>' +
        '<p class="ad-stat-sub">' + esc(loginSub) + '</p>' +
      '</div>';
  }
  function bmRenderLogins() {
    var el = $('#bm-logins'); if (!el) return;
    var lg = BM_UI.logins;
    var badge = $('#bm-login-badge');
    var atEl = $('#bm-login-at');
    var map = {};
    if (lg && lg.results) lg.results.forEach(function (r) { map[r.service] = r; });
    if (badge) {
      if (lg && lg.summary) {
        badge.textContent = lg.summary.signed_in + '/' + lg.summary.total + ' 정상';
        badge.className = 'ad-badge ' + (lg.summary.signed_in === lg.summary.total && lg.summary.total > 0 ? 'resolved' : 'pending');
      } else {
        badge.textContent = '확인 전';
        badge.className = 'ad-badge';
      }
    }
    if (atEl) atEl.textContent = lg && lg.at ? '마지막 확인 ' + mesClock(lg.at) : '';
    el.innerHTML = BM_SERVICES.map(function (s) {
      var r = map[s.id];
      var info = bmLoginInfo(r ? r.status : '');
      return '<div class="ad-bm-login ' + info.cls + '">' +
        '<span class="ad-bm-login-name">' + esc(s.label) + '</span>' +
        '<span class="ad-badge ' + info.tone + '">' + esc(info.label) + '</span>' +
      '</div>';
    }).join('');
  }
  function bmRenderTabs() {
    var el = $('#bm-tabs'); if (!el) return;
    var cnt = $('#bm-tab-count');
    if (cnt) cnt.textContent = String(BM_UI.tabs.length);
    if (BM_UI.statusLoading && !BM_UI.statusLoaded) { el.innerHTML = mesLoadingHtml('탭 목록을 불러오는 중…'); return; }
    if (!BM_UI.status || !BM_UI.status.ok) {
      el.innerHTML = '<p class="ad-empty">' + esc(BM_UI.downMsg || '탭 목록을 불러오지 못했어요') + '</p>';
      return;
    }
    if (!BM_UI.tabs.length) {
      el.innerHTML = '<p class="ad-empty">열려 있는 http/https 탭이 없어요.</p>';
      return;
    }
    el.innerHTML = BM_UI.tabs.map(function (t) {
      var on = t.id === BM_UI.selectedTabId;
      return '<div class="ad-bm-tab' + (on ? ' is-on' : '') + '" data-tab-id="' + esc(t.id) + '">' +
        '<div class="ad-bm-tab-main">' +
          '<p class="ad-bm-tab-title">' + esc(t.title || '(제목 없음)') + '</p>' +
          '<p class="ad-bm-tab-url">' + esc(bmHostPath(t.url)) + '</p>' +
        '</div>' +
        '<div class="ad-bm-tab-actions">' +
          '<button type="button" class="ad-btn solid sm" data-bm-act="view" data-id="' + esc(t.id) + '">화면 보기</button>' +
          '<button type="button" class="ad-btn danger sm" data-bm-act="close" data-id="' + esc(t.id) + '">닫기</button>' +
        '</div>' +
      '</div>';
    }).join('');
  }
  function bmRenderPreview() {
    var img = $('#bm-shot-img'), empty = $('#bm-shot-empty'), meta = $('#bm-preview-meta');
    var cap = $('#bm-capture'), sub = $('#bm-preview-sub');
    var sel = null;
    for (var i = 0; i < BM_UI.tabs.length; i++) if (BM_UI.tabs[i].id === BM_UI.selectedTabId) { sel = BM_UI.tabs[i]; break; }
    if (cap) { cap.disabled = !BM_UI.selectedTabId || BM_UI.shotLoading; cap.textContent = BM_UI.shotLoading ? '캡처 중…' : '캡처 새로고침'; }
    if (sub) {
      sub.textContent = sel
        ? '선택한 탭: ' + (sel.title || '(제목 없음)') + ' — 실제 Chrome 화면을 캡처해요.'
        : '탭을 선택하고 화면 보기를 누르면 실제 Chrome 화면을 캡처해요.';
    }
    if (img && empty) {
      if (BM_UI.shotDataUrl) {
        img.src = BM_UI.shotDataUrl;
        img.hidden = false;
        empty.hidden = true;
      } else {
        img.removeAttribute('src');
        img.hidden = true;
        empty.hidden = false;
        empty.textContent = BM_UI.shotLoading ? '화면을 캡처하는 중…'
          : (BM_UI.shotError ? BM_UI.shotError
            : (sel ? '화면 보기를 눌러 캡처를 시작해요.' : '선택한 탭이 없어요.'));
      }
    }
    if (meta) meta.textContent = BM_UI.shotMeta || '';
  }
  function bmRenderActivity() {
    var el = $('#bm-activity'); if (!el) return;
    var cnt = $('#bm-activity-count');
    if (cnt) cnt.textContent = String(BM_UI.activity.length);
    var btn = $('#bm-activity-refresh');
    if (btn) { btn.disabled = !!BM_UI.activityLoading; btn.textContent = BM_UI.activityLoading ? '불러오는 중…' : '기록 새로고침'; }
    if (!BM_UI.activity.length) {
      el.innerHTML = '<li class="ad-bm-act-empty">최근 활동이 없어요. 로그인 재확인이나 탭 닫기를 하면 여기에 기록돼요.</li>';
      return;
    }
    el.innerHTML = BM_UI.activity.map(function (a) {
      return '<li class="ad-bm-act' + (a.ok === false ? ' is-fail' : '') + '">' +
        '<span class="ad-bm-act-time">' + esc(mesClock(a.at)) + '</span>' +
        '<span class="ad-bm-act-label">' + esc(a.label || a.action || '') + '</span>' +
        '<span class="ad-bm-act-target">' + esc(a.target || '') + '</span>' +
        '<span class="ad-bm-act-detail">' + esc(a.detail || '') + '</span>' +
      '</li>';
    }).join('');
  }
  function renderBrowser() {
    if (!$('#panel-browser')) return;
    bmRenderSummary();
    bmRenderLogins();
    bmRenderTabs();
    bmRenderPreview();
    bmRenderActivity();
    if (!BM_UI.statusLoaded && !BM_UI.statusLoading) bmLoadStatus(true);
    if (!BM_UI.activityLoaded && !BM_UI.activityLoading) bmLoadActivity();
  }
  function bmApplyLogins(lg) {
    if (!lg || !lg.summary) return;
    BM_UI.logins = { summary: lg.summary, results: lg.results || [], at: lg.at || null, checkedAt: lg.checkedAt || '' };
  }
  function bmLoadStatus(silent) {
    if (BM_UI.statusLoading) return;
    BM_UI.statusLoading = true;
    BM_UI.statusError = '';
    if (tab === 'browser') { bmRenderSummary(); bmRenderTabs(); }
    api('GET', '/api/admin/browser/status').then(function (d) {
      BM_UI.status = d || {};
      BM_UI.statusLoaded = true;
      BM_UI.tabs = Array.isArray(d && d.tabs) ? d.tabs.slice() : [];
      BM_UI.downMsg = '';
      if (d && d.logins) bmApplyLogins(d.logins);
      if (BM_UI.selectedTabId && !BM_UI.tabs.some(function (t) { return t.id === BM_UI.selectedTabId; })) {
        BM_UI.selectedTabId = ''; BM_UI.shotDataUrl = ''; BM_UI.shotMeta = '';
      }
    }).catch(function (e) {
      BM_UI.status = null;
      BM_UI.statusLoaded = true;
      BM_UI.tabs = [];
      BM_UI.downMsg = bmErrText(e, '홈서버 browser-agent 상태를 불러오지 못했어요');
      if (e && e.status === 503) BM_UI.statusError = BM_UI.downMsg;
    }).then(function () {
      BM_UI.statusLoading = false;
      if (tab === 'browser') {
        bmRenderSummary(); bmRenderLogins(); bmRenderTabs(); bmRenderPreview();
        if (!silent) toast(BM_UI.downMsg ? BM_UI.downMsg : '브라우저 상태를 새로고침했어요');
      }
    });
  }
  function bmLoadActivity(silent) {
    if (BM_UI.activityLoading) return;
    BM_UI.activityLoading = true;
    if (tab === 'browser') bmRenderActivity();
    api('GET', '/api/admin/browser/activity').then(function (d) {
      BM_UI.activity = Array.isArray(d && d.entries) ? d.entries.slice() : [];
      BM_UI.activityLoaded = true;
    }).catch(function () {
      BM_UI.activityLoaded = true;
      if (!silent) toast('활동 로그를 불러오지 못했어요');
    }).then(function () {
      BM_UI.activityLoading = false;
      if (tab === 'browser') bmRenderActivity();
    });
  }
  function bmCheckLogins() {
    if (BM_UI.loginLoading) return;
    BM_UI.loginLoading = true;
    if (tab === 'browser') { bmRenderSummary(); bmRenderLogins(); }
    api('POST', '/api/admin/browser/check-logins', {}).then(function (d) {
      bmApplyLogins({ summary: d.summary, results: d.results, at: d.checkedAt, checkedAt: d.checkedAt });
      BM_UI.downMsg = '';
      if (d.summary) toast('로그인 상태 확인 완료 · ' + d.summary.signed_in + '/' + d.summary.total + ' 정상');
      bmLoadActivity(true);
    }).catch(function (e) {
      var msg = bmErrText(e, '로그인 상태를 확인하지 못했어요');
      BM_UI.downMsg = msg;
      toast(msg);
    }).then(function () {
      BM_UI.loginLoading = false;
      if (tab === 'browser') { bmRenderSummary(); bmRenderLogins(); }
    });
  }
  function bmSelectTab(id) {
    BM_UI.selectedTabId = id;
    BM_UI.shotDataUrl = ''; BM_UI.shotMeta = ''; BM_UI.shotError = '';
    if (tab === 'browser') { bmRenderTabs(); bmRenderPreview(); }
    bmCapture(false);
  }
  function bmCapture(fromAuto) {
    if (!BM_UI.selectedTabId || BM_UI.shotLoading) return;
    var tabId = BM_UI.selectedTabId;
    BM_UI.shotLoading = true;
    BM_UI.shotError = '';
    if (tab === 'browser') bmRenderPreview();
    api('POST', '/api/admin/browser/screenshot', { tabId: tabId }).then(function (d) {
      if (BM_UI.selectedTabId !== tabId) return;
      if (!d || !d.dataBase64) throw new Error('empty_shot');
      BM_UI.shotDataUrl = 'data:' + (d.mimeType || 'image/png') + ';base64,' + d.dataBase64;
      var parts = [];
      if (d.title) parts.push(d.title);
      if (d.width && d.height) parts.push(d.width + '×' + d.height);
      if (d.sizeBytes) parts.push(Math.round(d.sizeBytes / 1024) + 'KB');
      parts.push('캡처 ' + mesClock(d.capturedAt));
      BM_UI.shotMeta = parts.join(' · ');
    }).catch(function (e) {
      if (BM_UI.selectedTabId !== tabId) return;
      var msg = bmErrText(e, '화면을 캡처하지 못했어요');
      BM_UI.shotError = msg;
      if (!fromAuto) toast(msg);
      if (e && e.data && e.data.error === 'tab_not_found') {
        BM_UI.selectedTabId = ''; BM_UI.shotDataUrl = ''; BM_UI.shotMeta = '';
        bmLoadStatus(true);
      }
      if (e && e.data && e.data.error === 'browser_agent_unreachable') {
        BM_UI.downMsg = msg;
      }
    }).then(function () {
      BM_UI.shotLoading = false;
      if (tab === 'browser') bmRenderPreview();
    });
  }
  function bmCloseTab(id) {
    var t = null;
    for (var i = 0; i < BM_UI.tabs.length; i++) if (BM_UI.tabs[i].id === id) { t = BM_UI.tabs[i]; break; }
    var title = t && t.title ? t.title : id;
    askConfirm({
      title: 'Chrome 탭 닫기',
      desc: '"' + title + '" 탭을 홈서버 Chrome에서 닫을까요?\n저장하지 않은 내용이 있으면 닫기 전에 확인해 주세요.',
      yes: '닫기'
    }).then(function (yes) {
      if (!yes) return;
      api('POST', '/api/admin/browser/tabs/close', { tabId: id, title: t && t.title ? t.title : '' }).then(function () {
        BM_UI.tabs = BM_UI.tabs.filter(function (x) { return x.id !== id; });
        if (BM_UI.selectedTabId === id) { BM_UI.selectedTabId = ''; BM_UI.shotDataUrl = ''; BM_UI.shotMeta = ''; BM_UI.shotError = ''; }
        if (BM_UI.status) BM_UI.status.tabCount = BM_UI.tabs.length;
        toast('탭을 닫았어요');
        bmLoadActivity(true);
        bmLoadStatus(true);
      }).catch(function (e) {
        toast(bmErrText(e, '탭을 닫지 못했어요'));
        bmLoadActivity(true);
        bmLoadStatus(true);
      });
    });
  }
  function bmStopAuto() {
    if (BM_UI.autoTimer) { clearInterval(BM_UI.autoTimer); BM_UI.autoTimer = null; }
  }
  function bmSyncAuto() {
    var cb = $('#bm-auto');
    BM_UI.auto = !!(cb && cb.checked);
    bmStopAuto();
    if (BM_UI.auto && tab === 'browser') {
      BM_UI.autoTimer = setInterval(function () {
        if (tab !== 'browser') return;
        if (BM_UI.selectedTabId) bmCapture(true);
        else bmLoadStatus(true);
      }, 5000);
    }
  }
  function bindBrowser() {
    var ref = $('#bm-refresh');
    if (ref) ref.addEventListener('click', function () { bmLoadStatus(false); });
    var chk = $('#bm-check-logins');
    if (chk) chk.addEventListener('click', bmCheckLogins);
    var act = $('#bm-activity-refresh');
    if (act) act.addEventListener('click', function () { bmLoadActivity(false); });
    var cap = $('#bm-capture');
    if (cap) cap.addEventListener('click', function () { bmCapture(false); });
    var auto = $('#bm-auto');
    if (auto) auto.addEventListener('change', bmSyncAuto);
    var list = $('#bm-tabs');
    if (list) list.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-bm-act]') : null;
      if (!btn || btn.disabled) return;
      var id = btn.getAttribute('data-id');
      var kind = btn.getAttribute('data-bm-act');
      if (kind === 'view') bmSelectTab(id);
      else if (kind === 'close') bmCloseTab(id);
    });
  }

  /* ═══════════════════════════════════════════════════════
     이벤트 바인딩
     ═══════════════════════════════════════════════════════ */
  function bind() {
    $$('#ad-nav .ad-nav-btn').forEach(function (b) {
      b.addEventListener('click', function () { setTab(b.getAttribute('data-tab')); });
    });

    $('#ad-refresh').addEventListener('click', function () {
      if (tab === 'mes') { if (!MES_UI.loading) mesLoad(true); return; }
      if (tab === 'browser') { bmLoadStatus(false); bmLoadActivity(true); return; }
      if (SERVER.on) {
        loadServerState().then(function () { toast('최신 데이터로 새로고침했어요'); }).catch(function () { toast('새로고침하지 못했어요'); });
        return;
      }
      state = load();
      renderCurrent();
      toast('최신 데이터로 새로고침했어요');
    });

    // 신고 필터
    $$('#report-filter .ad-seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        reportFilter = b.getAttribute('data-rfilter');
        $$('#report-filter .ad-seg-btn').forEach(function (x) { x.classList.toggle('is-on', x === b); });
        renderReports();
      });
    });
    $('#report-list').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-rep-act]') : null;
      if (!btn || btn.disabled) return;
      onReportAction(btn.getAttribute('data-rep-act'), btn.getAttribute('data-id'));
    });

    // 방 필터·액션
    $$('#room-filter .ad-seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        roomFilter = b.getAttribute('data-roomfilter');
        $$('#room-filter .ad-seg-btn').forEach(function (x) { x.classList.toggle('is-on', x === b); });
        renderRooms();
      });
    });
    $('#room-list-admin').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-room-act]') : null;
      if (!btn || btn.disabled) return;
      onRoomAction(btn.getAttribute('data-room-act'), btn.getAttribute('data-id'));
    });

    // 회원 검색·필터·액션
    $('#member-search').addEventListener('input', function (e) {
      memberQuery = e.target.value || '';
      renderMembers();
    });
    $$('#member-filter .ad-seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        memberFilter = b.getAttribute('data-mfilter');
        $$('#member-filter .ad-seg-btn').forEach(function (x) { x.classList.toggle('is-on', x === b); });
        renderMembers();
      });
    });
    $('#member-list').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-member-act]') : null;
      if (!btn || btn.disabled) return;
      onMemberAction(btn.getAttribute('data-member-act'), btn.getAttribute('data-uid'));
    });

    // 공지 배너
    var snEnabled = $('#sn-enabled');
    if (snEnabled) snEnabled.addEventListener('change', updateNoticePreview);
    var snDismissible = $('#sn-dismissible');
    if (snDismissible) snDismissible.addEventListener('change', updateNoticePreview);
    var snTitle = $('#sn-title');
    if (snTitle) snTitle.addEventListener('input', function () { noticeError(''); updateNoticePreview(); });
    var snBody = $('#sn-body');
    if (snBody) snBody.addEventListener('input', function () { noticeError(''); updateNoticePreview(); });
    $$('#sn-tone .ad-seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        NOTICE_UI.tone = b.getAttribute('data-sntone') || 'warn';
        updateNoticePreview();
      });
    });
    var snSave = $('#sn-save');
    if (snSave) snSave.addEventListener('click', saveNoticeBanner);

    // 공지·금칙어
    var noticeInput = $('#notice-input');
    noticeInput.addEventListener('input', function () {
      $('#notice-len').textContent = String((noticeInput.value || '').length);
    });
    $('#notice-save').addEventListener('click', saveNotice);
    $('#notice-clear').addEventListener('click', clearNotice);
    $('#banned-add').addEventListener('click', addBannedWords);
    $('#banned-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); addBannedWords(); }
    });
    $('#banned-list').addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-word-remove]') : null;
      if (!btn) return;
      removeBannedWord(btn.getAttribute('data-word-remove'));
    });

    // 구글 로그인 설정
    $('#google-save').addEventListener('click', saveGoogleSettings);
    $('#google-secret-clear').addEventListener('click', clearGoogleSecret);
    $('#google-redirect-copy').addEventListener('click', copyRedirectUri);
    ['#google-enabled', '#google-client-id', '#google-client-secret', '#google-redirect-uri', '#google-admin-emails'].forEach(function (sel) {
      var el = $(sel);
      if (!el) return;
      el.addEventListener('input', function () { setGoogleError(''); });
      if (el.type === 'checkbox') el.addEventListener('change', function () { setGoogleError(''); });
    });
    $('#google-client-secret').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); saveGoogleSettings(); }
    });

    // 포인트 · 결제 설정
    bindPoints();

    // 🎛️ 통합 관리 (AppMES)
    bindMes();
    bindBrowser();

    // 확인 모달
    $('#ad-confirm-yes').addEventListener('click', function () { closeConfirm(true); });
    $('#ad-confirm-no').addEventListener('click', function () { closeConfirm(false); });
    $('#ad-confirm').addEventListener('click', function (e) {
      if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-modal-close')) closeConfirm(false);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !$('#ad-confirm').hidden) closeConfirm(false);
    });

    // index.html(다른 탭)에서 바뀐 내용을 바로 반영 (데모 모드에서만)
    window.addEventListener('storage', function (e) {
      if (SERVER.on || e.key !== LS_KEY) return;
      state = load();
      renderCurrent();
    });
  }

  /* ── 홈서버 관리자 인증 게이트 ─────────────────────────────── */
  function hideGate() {
    var g = document.getElementById('ad-gate'); if (g) g.style.display = 'none';
    var s = document.getElementById('ad-shell'); if (s) s.style.display = '';
  }
  function submitGateCode() {
    var inp = document.getElementById('ad-gate-code');
    var code = (inp.value || '').trim();
    if (!code) { toast('관리자 코드를 입력해 주세요'); return; }
    api('POST', '/api/admin/bootstrap', { code: code }).then(function (d) {
      if (d && d.user) SERVER.user = d.user;
      hideGate();
      return loadServerState().then(function () { toast('관리자로 들어왔어요'); });
    }).catch(function (e) {
      toast(e && e.status === 401 ? '관리자 코드가 올바르지 않아요' : '관리자 인증에 실패했어요');
    });
  }
  function showGate(msg) {
    var s = document.getElementById('ad-shell'); if (s) s.style.display = 'none';
    var gate = document.getElementById('ad-gate');
    if (!gate) {
      gate = document.createElement('div');
      gate.id = 'ad-gate';
      gate.style.cssText = 'min-height:100vh;display:flex;align-items:center;justify-content:center;background:#F5F6FB;padding:20px;font-family:Pretendard,system-ui,sans-serif';
      gate.innerHTML = '' +
        '<div style="width:100%;max-width:420px;background:#fff;border-radius:22px;padding:28px 24px;box-shadow:0 12px 40px rgba(30,36,90,.12)">' +
          '<p style="margin:0 0 6px;font-size:12px;font-weight:800;letter-spacing:.08em;color:#4C5BF0">동네톡 관리자</p>' +
          '<h1 style="margin:0 0 10px;font-size:22px;font-weight:800;color:#141a3a">운영자 로그인</h1>' +
          '<p id="ad-gate-msg" style="margin:0 0 16px;font-size:14px;line-height:1.6;color:#5a6180"></p>' +
          '<a id="ad-gate-google" href="/api/auth/google?next=/admin.html" style="display:none;align-items:center;justify-content:center;gap:8px;width:100%;box-sizing:border-box;padding:13px 16px;margin-bottom:14px;border-radius:14px;background:#fff;border:1.5px solid #d8dcf0;color:#1c2350;font-weight:700;font-size:14px;text-decoration:none">Google 관리자 계정으로 로그인</a>' +
          '<label for="ad-gate-code" style="display:block;font-size:12px;font-weight:700;color:#39406a;margin-bottom:6px">관리자 코드</label>' +
          '<input id="ad-gate-code" type="text" autocomplete="off" placeholder="예) AB12-CD34-EF56" style="width:100%;box-sizing:border-box;padding:13px 14px;border-radius:14px;border:1.5px solid #d8dcf0;font-size:15px;letter-spacing:.04em;margin-bottom:10px;outline:none">' +
          '<button id="ad-gate-code-btn" type="button" style="width:100%;padding:14px;border:0;border-radius:14px;background:#4C5BF0;color:#fff;font-weight:800;font-size:15px;cursor:pointer">관리자 코드로 들어가기</button>' +
          '<p style="margin:14px 0 0;font-size:12px;line-height:1.6;color:#8a90ad">관리자 코드는 홈서버 폴더의 <code>data/admin-code.txt</code> 파일에 있어요. 관리자 이메일을 등록해 두면 그 Google 계정으로 로그인해도 관리자로 들어올 수 있어요.</p>' +
        '</div>';
      document.body.appendChild(gate);
      document.getElementById('ad-gate-code-btn').addEventListener('click', submitGateCode);
      document.getElementById('ad-gate-code').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); submitGateCode(); } });
    }
    document.getElementById('ad-gate-msg').textContent = msg || '';
    var gbtn = document.getElementById('ad-gate-google');
    var gOn = !!(SERVER.providers && SERVER.providers.google && SERVER.providers.google.enabled);
    gbtn.style.display = gOn ? 'flex' : 'none';
  }

  function loadServerState() {
    return api('GET', '/api/admin/state').then(function (d) {
      state = (d && d.state) || defaults();
      if (!state.serverMembers) state.serverMembers = [];
      if (!state.serverActivity) state.serverActivity = [];
      POINTS_UI.loaded = false;
      NOTICE_UI.loaded = false;
      renderCurrent();
    });
  }

  function serverInit() {
    api('GET', '/api/auth/me').then(function (me) {
      SERVER.user = (me && me.user) || null;
      return api('GET', '/api/auth/providers').then(function (p) { SERVER.providers = p || SERVER.providers; });
    }).then(function () {
      if (!SERVER.user) {
        showGate('관리자 계정으로 로그인해 주세요. 구글 로그인을 설정해 두었다면 관리자 Google 계정으로도 로그인할 수 있어요.');
        return;
      }
      if (SERVER.user.role !== 'admin') {
        showGate('현재 ' + (SERVER.user.nick || '내 계정') + ' 계정은 관리자가 아니에요. 관리자 코드를 입력하거나 관리자 Google 계정으로 로그인해 주세요.');
        return;
      }
      hideGate();
      return loadServerState();
    }).catch(function () {
      showGate('홈서버에 연결하지 못했어요. 서버가 실행 중인지 확인해 주세요.');
    });
  }

  function init() {
    bind();
    setTab('dashboard');
    if (SERVER.on) serverInit();
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
