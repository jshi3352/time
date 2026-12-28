/* ═══════════════════════════════════════════════════════════════
   동네톡 · 위치 기반 동네 오픈채팅 — prototype logic
   · 위치는 "동네 이름 + 거리대"로만 표시 (좌표/주소 미노출)
   · 모든 기록은 localStorage 에만 저장 (서버 없음)
   ═══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  /* ── 홈서버 모드 ─────────────────────────────────────────────
     이 파일은 동네톡 홈서버(dtalk-server/public/)에서 서빙되는 서버 모드입니다.
     데이터는 같은 주소의 /api/* 와 /ws(WebSocket)로 주고받습니다. */
  var SERVER = {
    /* 토스 미니앱 번들(apps-in-toss:// 등 http/https 밖)에서도 항상 서버 모드로 동작한다. */
    on: (typeof location !== 'undefined' && (location.protocol === 'http:' || location.protocol === 'https:')) ||
        (typeof window !== 'undefined' && (window.__DTALK_TOSS_MINIAPP__ === true || window.__TOSS_MINIAPP__ === true || window.__APPS_IN_TOSS__ === true || !!window.AppsInToss || !!window.appsInToss)),
    user: null,
    ws: null,
    wsReady: false,
    wsRetry: 0,
    providers: { google: { enabled: false }, local: { enabled: true } },
    pushKey: null
  };
  /* 토스 미니앱 환경 감지 — 타사 로그인·외부 공유·외부 링크를 숨기는 분기에 사용 */
  var IS_TOSS_MINIAPP = isTossMiniApp();
  try { if (IS_TOSS_MINIAPP) document.documentElement.classList.add('toss-mini'); } catch (e) {}

  /* ── API 주소 · 세션 토큰 (토스 미니앱 WebView 대응) ─────────────
     · 웹(dtalk.apexscalping.com · localhost): 같은 출처 상대 경로(/api/...) + 쿠키 세션
     · 토스 미니앱 번들(apps-in-toss:// 등): https://dtalk.apexscalping.com 절대 주소 호출
       + Authorization: Bearer 세션 토큰(localStorage 보관) */
  var DTALK_DEFAULT_API = 'https://dtalk.apexscalping.com';
  function resolveApiBase() {
    try {
      if (window.__DTALK_API_BASE__ != null && /^https?:\/\//i.test(String(window.__DTALK_API_BASE__))) return String(window.__DTALK_API_BASE__).replace(/\/+$/, '');
      var qapi = new URLSearchParams(location.search || '').get('api');
      if (qapi && /^https?:\/\//i.test(qapi)) return qapi.replace(/\/+$/, '');
    } catch (e) {}
    try {
      if (location.protocol === 'http:' || location.protocol === 'https:') {
        var h = String(location.hostname || '').toLowerCase();
        if (h === 'dtalk.apexscalping.com' || h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]') return '';
      }
    } catch (e) {}
    return DTALK_DEFAULT_API;
  }
  var API_BASE = resolveApiBase();
  var SID_KEY = 'dongnetalk.sid.v1';
  var SESSION_TOKEN = '';
  try { SESSION_TOKEN = localStorage.getItem(SID_KEY) || ''; } catch (e) {}
  function saveSessionToken(t) {
    SESSION_TOKEN = t || '';
    try { if (t) localStorage.setItem(SID_KEY, t); else localStorage.removeItem(SID_KEY); } catch (e) {}
  }
  function apiUrl(path) { return API_BASE + path; }
  /** 토스 미니앱 브리지가 SDK 를 불러온 뒤 호출 — 토스 모드 UI 로 전환한다 */
  function onTossEnvReady() {
    if (IS_TOSS_MINIAPP) return;
    IS_TOSS_MINIAPP = true;
    try { document.documentElement.classList.add('toss-mini'); } catch (e) {}
    try { renderGoogleUi(); renderProfile(); } catch (e) {}
  }
  window.__dtalkOnTossEnvReady = onTossEnvReady;

  var loadedRooms = {};   // 서버에서 메시지를 불러온 방 {roomId: true}
  /* ── 포인트 상태 (런타임 전용 · 과금 OFF 면 관련 UI 를 전혀 표시하지 않는다) ── */
  var POINTS = { data: null, ledger: [], loadedLedger: false, busy: false };
  /* GPS로 받은 좌표 — 브라우저 메모리에만 임시 보관한다 (localStorage·화면에 저장·노출하지 않음).
     방·토크 생성 좌표와 목록 거리 계산(?lat=&lng=)에만 쓰고, 서버도 응답에는 동네 이름·거리 구간만 준다. */
  var gpsLoc = null;

  function api(method, url, body) {
    var cross = API_BASE !== '';
    var opts = { method: method, credentials: cross ? 'omit' : 'same-origin', headers: {} };
    if (SESSION_TOKEN) opts.headers['Authorization'] = 'Bearer ' + SESSION_TOKEN;
    if (body !== undefined && body !== null) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return fetch(apiUrl(url), opts).then(function (r) {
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
  function isMineMsg(m) {
    if (!m) return false;
    if (m.mine === true) return true;
    if (SERVER.on && SERVER.user && m.uid === SERVER.user.id) return true;
    return m.uid === 'me';
  }

  var LS_KEY = 'dongnetalk.v1';
  var CATS = ['동네수다', '맛집/카페', '운동/산책', '정보/나눔', '번개모임'];
  /* 관심사 태그 — 내 정보·방 만들기·토크 작성·필터에서 공통으로 사용 */
  var TAGS = ['산책', '맛집', '운동', '동네소식', '취미', '반려동물'];
  var CAT_TAGS = {
    '동네수다': ['동네소식'],
    '맛집/카페': ['맛집'],
    '운동/산책': ['산책', '운동'],
    '정보/나눔': ['동네소식', '취미'],
    '번개모임': ['취미']
  };
  /* 데모(샘플) 방 데이터는 운영 화면에서 완전히 제거했다 — 데모 방 제목별 태그 표도 비워 둔다 */
  var DEMO_ROOM_TAGS = {};

  /* 사기·외부 메신저 유도 패턴 (데모 1차 필터 — 실서버에서도 같은 규칙 검사) */
  var SCAM_PATTERNS = [
    { label: '텔레그램', re: /텔레그램|텔레그람|텔레그렘|telegram|t\.me\//i },
    { label: '카톡 아이디', re: /카톡\s*(?:아이디|id|ID|주소|오픈)?|카카오톡\s*(?:아이디|id|ID)?|오픈채팅\s*(?:주소|링크)|kakao\s*(?:talk|id|아이디)?/i },
    { label: '선입금', re: /선\s*입금|먼저\s*입금|입금\s*후/ },
    { label: '계좌', re: /계좌|송금|이체\s*해|현금\s*거래/ },
    { label: '입금', re: /입금/ },
    { label: '조건', re: /조건/ },
    { label: '외부 메신저 유도', re: /외부\s*메신저|다른\s*앱|디엠|DM\s*주|쪽지\s*주/i },
    { label: '금전 유도', re: /고수익|리딩방|단기\s*알바|대환대출|선불\s*결제|상품권\s*결제/ },
    { label: '외부 링크', re: /https?:\/\/|www\.|bit\.ly/i }
  ];

  /* ── 동네 토크 시드 ───────────────────────────────────── */
  /* ── 동네 토크 시드 (비움) ─────────────────────────────────
     예전 프로토타입의 샘플(데모) 토크는 운영 홈서버 화면에 절대 섞이지 않도록 전부 제거했다.
     토크는 서버(/api/talks · /api/bootstrap)가 준 실제 글만 보여 준다. */
  var DEMO_TALKS = {};

  /* ── 지역(동 단위) ─────────────────────────────────────── */
  var AREAS = [
    { key:'cheonan-seobuk', city:'천안시', district:'서북구', dong:'성정동', online:128, lat:36.8125, lng:127.1130 },
    { key:'cheonan-dongnam', city:'천안시', district:'동남구', dong:'청수동', online:74,  lat:36.7880, lng:127.1530 },
    { key:'seoul-gangnam',  city:'서울시', district:'강남구', dong:'역삼동', online:412, lat:37.5006, lng:127.0364 },
    { key:'seoul-mapo',     city:'서울시', district:'마포구', dong:'서교동', online:286, lat:37.5540, lng:126.9130 },
    { key:'busan-haeundae', city:'부산시', district:'해운대구', dong:'우동', online:203, lat:35.1631, lng:129.1636 },
    { key:'daejeon-seogu',  city:'대전시', district:'서구', dong:'둔산동', online:174, lat:36.3510, lng:127.3780 }
  ];

  /* ── 데모 방 (비움) ───────────────────────────────────────
     예전 프로토타입의 샘플 방·가짜 대화는 전부 제거했다.
     방은 서버가 준 실제 방만 보여 준다. */
  var DEMO_ROOMS = {};

  var DEMO_REPLIES = {
    '동네수다': ['오 저도 그 시간 괜찮아요 :)', '반가워요! 저도 이 동네 산 지 얼마 안 됐어요', '좋아요, 그때 봬요 🙌', '동네에 이런 방이 있어서 좋네요'],
    '맛집/카페': ['오 저기 저도 가 봤어요. 괜찮았어요', '정보 감사해요! 주말에 가 볼게요', '저는 다른 곳도 추천해요 ☕️'],
    '운동/산책': ['저도 껴 주세요! 몇 시에 모여요?', '초보도 괜찮을까요?', '이번 주는 어려운데 다음에 같이 해요'],
    '정보/나눔': ['필요했던 정보예요. 감사합니다', '저도 하나 나눔할 게 있어요', '확인해 볼게요!'],
    '번개모임': ['좋아요! 시간 정해서 공지해 주세요', '저도 갈게요 🙋', '이번엔 못 가지만 다음엔 꼭요']
  };

  /* ── 이모티콘(스티커) 목록 — 서버 lib/emoticons.js 와 같은 id ────────────
     탭을 누르면 msg_type='emoticon' 메시지로 바로 보내진다 (크게 표시 + 짧은 문구). */
  var EMOTICON_CATS = [
    { key: '인사', items: [
      { id: 'hello', emoji: '😊', label: '안녕하세요!' },
      { id: 'hi', emoji: '👋', label: '반가워요!' },
      { id: 'morning', emoji: '🌅', label: '좋은 아침!' },
      { id: 'bye', emoji: '👋', label: '잘 가요!' },
      { id: 'welcome', emoji: '🙌', label: '어서 오세요!' },
      { id: 'night', emoji: '🌙', label: '좋은 밤 되세요' },
      { id: 'bow', emoji: '🙇', label: '감사합니다' },
      { id: 'hug', emoji: '🤗', label: '환영해요' }
    ] },
    { key: '웃음', items: [
      { id: 'lol', emoji: '😂', label: 'ㅋㅋㅋ' },
      { id: 'funny', emoji: '🤣', label: '배꼽 빠지겠어요' },
      { id: 'smile', emoji: '😄', label: '기분 좋아요' },
      { id: 'wink', emoji: '😉', label: '알겠죠?' },
      { id: 'smirk', emoji: '😏', label: '그쵸?' },
      { id: 'rofl', emoji: '🤪', label: 'ㅋㅋㅋㅋ' },
      { id: 'grin', emoji: '😁', label: '히히' },
      { id: 'sweat', emoji: '😅', label: '아하하' }
    ] },
    { key: '공감', items: [
      { id: 'thanks', emoji: '🙏', label: '고마워요!' },
      { id: 'love', emoji: '❤️', label: '최고예요!' },
      { id: 'clap', emoji: '👏', label: '짝짝짝' },
      { id: 'moved', emoji: '🥹', label: '감동이에요' },
      { id: 'sad', emoji: '😢', label: '힘내요' },
      { id: 'cheer', emoji: '💪', label: '화이팅!' },
      { id: 'fire', emoji: '🔥', label: '멋져요!' },
      { id: 'thumbs', emoji: '👍', label: '좋아요!' }
    ] },
    { key: '생활', items: [
      { id: 'coffee', emoji: '☕', label: '한잔해요' },
      { id: 'food', emoji: '🍜', label: '맛집 가요' },
      { id: 'walk', emoji: '🚶', label: '산책할까요?' },
      { id: 'rain', emoji: '☔', label: '비 오네요' },
      { id: 'sunny', emoji: '☀️', label: '날씨 좋아요' },
      { id: 'dog', emoji: '🐶', label: '강아지 귀여워' },
      { id: 'beer', emoji: '🍺', label: '한잔!' },
      { id: 'party', emoji: '🎉', label: '모여요!' }
    ] }
  ];
  var EMOTICON_BY_ID = {};
  EMOTICON_CATS.forEach(function (c) { c.items.forEach(function (it) { EMOTICON_BY_ID[it.id] = it; }); });
  var EMOTICON_RECENT_KEY = 'dongnetalk.emoticons.recent.v1';

  /* ── 채팅방 첨부 허용 형식·용량 (서버 server.js 와 같은 규칙) ── */
  var ATT_IMAGE_EXTS = ['jpg', 'jpeg', 'png', 'webp', 'gif'];
  var ATT_FILE_EXTS = ['pdf', 'txt', 'csv', 'zip', 'hwp', 'hwpx', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx'];
  var ATT_IMAGE_MAX = 10 * 1024 * 1024;
  var ATT_FILE_MAX = 15 * 1024 * 1024;

  /* ── 상태 ─────────────────────────────────────────────── */
  var state = load();
  // 예전 버전이 localStorage 에 남긴 데모 토크·방·메시지가 있으면 부팅 즉시 한 번 걷어 낸다
  if (purgeLegacyDemoData(state)) { try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) {} }
  var filters = { radius: 'all', cat: '전체', tag: '전체', sort: 'near', gender: '' };
  var homeMode = 'rooms';
  var currentRoom = null;
  var currentTalk = null;
  var editingMsg = null;
  var pendingAttachment = null;     // { file, kind: 'image' | 'file', previewUrl }
  var uploadingAttachment = false;  // 업로드 전송 중 잠금
  var emoticonCat = '인사';         // 이모티콘 트레이에서 고른 분류
  var attBlobUrls = {};             // 교차 출처(토스 미니앱) 첨부 blob URL 캐시
  var confirmCb = null;
  var roomPushed = false;
  var replyTimers = [];
  var lateReplies = [];   // 내가 방을 나간 뒤 도착하는 이웃 답장(알림 데모)
  var inappTimer = null;
  var receivedInvites = [];   // 내게 온 pending 방 초대 목록 (서버 room_invites)
  var inviteSheetRoom = null; // 지금 초대 시트를 연 방
  var inviteUsers = [];       // 초대 가능한 이웃 목록
  var inviteUsersQuery = '';
  var inviteListError = '';
  var inviteSearchTimer = null;
  var inviteSearchSeq = 0;
  var INVITE_EMPTY_DEFAULT = '초대할 수 있는 이웃이 없어요 · 같은 동네에서 대화를 나눈 이웃이 여기에 표시돼요';

  /* 늦은 답장이 도착하기까지의 시간(ms) — 데모에서 방을 나간 뒤 알림을 볼 수 있게 */
  var LATE_REPLY_MIN = 6000;
  var LATE_REPLY_MAX = 9000;
  var INAPP_NOTIF_MS = 12000;

  function defaultAuthConfig() {
    return { enabled: false, clientId: '', clientSecret: '', redirectUri: '', adminEmails: '' };
  }

  var SITE_NOTICE_DISMISS_KEY = 'dongnetalk.siteNotice.dismissed';
  function normalizeSiteNotice(raw) {
    var base = { enabled: false, title: '', body: '', dismissible: true, tone: 'warn', version: 0 };
    if (!raw || typeof raw !== 'object') return base;
    var tone = (raw.tone === 'info' || raw.tone === 'alert' || raw.tone === 'warn') ? raw.tone : 'warn';
    return {
      enabled: raw.enabled === true,
      title: typeof raw.title === 'string' ? raw.title : '',
      body: typeof raw.body === 'string' ? raw.body : '',
      dismissible: raw.dismissible !== false,
      tone: tone,
      version: Number(raw.version) || 0
    };
  }
  var SITE_NOTICE_ICONS = {
    warn: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M3.2 8.1h2.2l5.1-3.3v10.4l-5.1-3.3H3.2a1 1 0 0 1-1-1V9.1a1 1 0 0 1 1-1Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M13.4 7.3a3.8 3.8 0 0 1 0 5.4M15.4 5.3a6.6 6.6 0 0 1 0 9.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>',
    info: '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10 9.2v4M10 6.6v.1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>',
    alert: '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.4 17.4 16.2H2.6L10 3.4Z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 8.2v3.4M10 13.8v.1" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>'
  };
  /** 상단 공지 배너 — 관리자 페이지에서 켠 공지를 서버 설정(state.siteNotice)대로 그린다.
      꺼져 있거나 내용이 없으면 아무것도 그리지 않는다. 닫기는 공지 version 별로 기억한다. */
  function renderSiteNotice() {
    var slot = document.getElementById('site-notice-slot');
    if (!slot) return;
    var n = normalizeSiteNotice(state.siteNotice);
    var title = String(n.title || '').trim();
    var body = String(n.body || '').trim();
    if (!n.enabled || (!title && !body)) { slot.innerHTML = ''; return; }
    if (n.dismissible) {
      var dismissed = '';
      try { dismissed = localStorage.getItem(SITE_NOTICE_DISMISS_KEY) || ''; } catch (e) {}
      if (dismissed && dismissed === String(n.version)) { slot.innerHTML = ''; return; }
    }
    var tone = SITE_NOTICE_ICONS[n.tone] ? n.tone : 'warn';
    slot.innerHTML =
      '<div class="site-notice" id="site-notice" role="note" aria-label="공지" data-tone="' + tone + '" data-version="' + esc(String(n.version)) + '">' +
        '<span class="sn-ic" aria-hidden="true">' + SITE_NOTICE_ICONS[tone] + '</span>' +
        '<div class="sn-body">' +
          (title ? '<strong class="sn-title">' + esc(title) + '</strong>' : '') +
          (body ? '<p class="sn-text">' + esc(body) + '</p>' : '') +
        '</div>' +
        (n.dismissible ? '<button class="sn-close" id="site-notice-close" type="button" aria-label="공지 닫기"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M6 6l8 8M14 6l-8 8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" fill="none"/></svg></button>' : '') +
      '</div>';
    var btn = document.getElementById('site-notice-close');
    if (btn) {
      btn.addEventListener('click', function () {
        try { localStorage.setItem(SITE_NOTICE_DISMISS_KEY, String(n.version)); } catch (e) {}
        renderSiteNotice();
      });
    }
  }

  function defaults() {
    return {
      profile: { nick: '동네주민', photo: null, googleAvatar: null, age: null, gender: null, bio: '', onboarded: false, google: null, tags: [], pushEnabled: false, pushAt: null },
      areaKey: 'cheonan-seobuk',
      areaMode: 'manual',
      areaChosen: false, // 사용자가 지역 시트·검색에서 동네를 직접 고르면 true — 첫 방문 자동 GPS 를 끈다
      rooms: [],        // 사용자가 만든 방
      msgs: {},         // 방별 메시지 (내가 보낸 것 + 시뮬레이션 응답)
      blocked: [],      // [{uid,nick,at}]
      reports: [],      // [{id,uid,nick,reason,roomId,roomTitle,at,msgId,msgText,contextMsgs,status,result,resolvedAt}]
      talks: [],        // 내가 올린 동네 토크 [{id,areaKey,title,text,tags,dong,d,ts,uid,nick}]
      talkComments: {}, // {talkId: [{id,uid,nick,text,ts}]}
      talkRooms: {},    // {talkId: roomId} — 토크에서 연 대화방 연결
      joined: {},       // {roomId: ts}
      lastRead: {},     // {roomId: ts} — 마지막으로 방을 읽은 시각 (안 읽은 메시지 배지 계산)
      unread: {},       // {roomId: n} — 방별 안 읽은 메시지 개수
      mutedRooms: {},   // {roomId: {at, title}} — 이 방만 답장 알림 끔
      kicked: {},       // {roomId:[uid]}
      demoBase: {},     // {roomId: ts} — 데모 메시지 기준 시각
      notice: '',       // 관리자 공지 문구 (홈 상단·라운지에 표시)
      siteNotice: { enabled: false, title: '', body: '', dismissible: true, tone: 'warn', version: 0 }, // 상단 공지 배너 (관리자 페이지에서 켜고 끔)
      bannedWords: [],  // 금칙어 목록 (메시지 전송 시 검사)
      authConfig: defaultAuthConfig(), // 관리자 페이지가 저장한 Google OAuth 설정 (데모)
      moderation: {     // 관리자 페이지(admin.html)가 쓰는 조치 기록
        hiddenMsgs: [],   // [messageId] 관리자가 숨김/삭제한 메시지
        suspended: {},    // {uid: {nick, at}} 이용 정지 회원
        closedRooms: {},  // {roomId: {at, title}} 강제 종료한 방
        log: []           // [{id, at, kind, text}] 관리자 조치 기록
      }
    };
  }

  function cleanTags(arr) {
    if (!Array.isArray(arr)) return [];
    var out = [];
    arr.forEach(function (t) {
      if (typeof t === 'string' && TAGS.indexOf(t) !== -1 && out.indexOf(t) === -1) out.push(t);
    });
    return out.slice(0, 3);
  }
  function cleanContext(arr) {
    if (!Array.isArray(arr)) return [];
    return arr.filter(function (c) { return c && typeof c === 'object'; }).map(function (c) {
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
  }

  /* ── 예전 데모(샘플) 데이터 청소 ─────────────────────────────────
     운영 홈서버 화면에는 서버가 준 내역(_source === 'server')만 보여야 한다.
     예전 버전이 localStorage 에 남긴 데모 토크·방·메시지(데모 배지, dtalk-/demo- id,
     서버 출처 없음)를 부팅 때 한 번 걷어 내 화면·저장소 어디에도 남지 않게 한다. */
  function isDemoId(id) {
    var v = String(id || '');
    return v.indexOf('dtalk-') === 0 || v.indexOf('demo-') === 0 || v.indexOf('talk-') === 0;
  }
  function purgeLegacyDemoData(s) {
    if (!s || typeof s !== 'object') return false;
    var changed = false;
    if (Array.isArray(s.talks)) {
      var tb = s.talks.length;
      s.talks = s.talks.filter(function (t) { return t && t._source === 'server' && t.demo !== true && !isDemoId(t.id); });
      if (s.talks.length !== tb) changed = true;
    }
    if (Array.isArray(s.rooms)) {
      var rb = s.rooms.length;
      s.rooms = s.rooms.filter(function (r) { return r && r._source === 'server' && r.demo !== true && !isDemoId(r.id); });
      if (s.rooms.length !== rb) changed = true;
    }
    ['msgs', 'talkComments', 'lastRead', 'unread', 'mutedRooms', 'joined', 'kicked', 'talkRooms'].forEach(function (key) {
      var m = s[key];
      if (!m || typeof m !== 'object') return;
      Object.keys(m).forEach(function (k) {
        if (isDemoId(k)) { delete m[k]; changed = true; }
      });
    });
    if (s.msgs && typeof s.msgs === 'object') {
      Object.keys(s.msgs).forEach(function (rid) {
        var arr = s.msgs[rid];
        if (!Array.isArray(arr)) return;
        var before = arr.length;
        var kept = arr.filter(function (m) { return m && m.demo !== true; });
        if (kept.length !== before) { s.msgs[rid] = kept; changed = true; }
      });
    }
    if (s.demoBase && typeof s.demoBase === 'object' && Object.keys(s.demoBase).length) {
      s.demoBase = {};
      changed = true;
    }
    return changed;
  }

  function load() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return defaults();
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') return defaults();
      var base = defaults();
      var hadAreaChosenField = parsed.areaChosen !== undefined && parsed.areaChosen !== null;
      Object.keys(base).forEach(function (k) {
        if (parsed[k] === undefined || parsed[k] === null) parsed[k] = base[k];
      });
      // 예전 버전(areaChosen 없음)에서 수동으로 고른 동네(기본 천안 서북구가 아닌 manual)는 선택으로 간주한다
      parsed.areaChosen = hadAreaChosenField ? (parsed.areaChosen === true)
        : (parsed.areaMode === 'manual' && typeof parsed.areaKey === 'string' && parsed.areaKey !== '' && parsed.areaKey !== 'cheonan-seobuk');
      if (!parsed.profile || typeof parsed.profile !== 'object') parsed.profile = base.profile;
      if (!parsed.profile.nick) parsed.profile.nick = base.profile.nick;
      if (typeof parsed.profile.photo !== 'string' || (!parsed.profile.photo || (parsed.profile.photo.indexOf('data:image/') !== 0 && parsed.profile.photo.indexOf('https://') !== 0))) parsed.profile.photo = null;
      if (typeof parsed.profile.googleAvatar !== 'string' || !parsed.profile.googleAvatar) parsed.profile.googleAvatar = null;
      parsed.profile.age = normAge(parsed.profile.age);
      parsed.profile.gender = normGender(parsed.profile.gender);
      parsed.profile.bio = normBio(parsed.profile.bio);
      parsed.profile.onboarded = parsed.profile.onboarded === true;
      parsed.profile.tags = cleanTags(parsed.profile.tags);
      parsed.profile.pushEnabled = parsed.profile.pushEnabled === true;
      if (typeof parsed.profile.pushAt !== 'number') parsed.profile.pushAt = null;
      if (!parsed.lastRead || typeof parsed.lastRead !== 'object' || Array.isArray(parsed.lastRead)) parsed.lastRead = {};
      Object.keys(parsed.lastRead).forEach(function (k) {
        var lrv = Number(parsed.lastRead[k]);
        if (!isFinite(lrv) || lrv < 0) delete parsed.lastRead[k]; else parsed.lastRead[k] = lrv;
      });
      if (!parsed.unread || typeof parsed.unread !== 'object' || Array.isArray(parsed.unread)) parsed.unread = {};
      Object.keys(parsed.unread).forEach(function (k) {
        var unv = Number(parsed.unread[k]);
        if (!isFinite(unv) || unv <= 0) delete parsed.unread[k]; else parsed.unread[k] = Math.floor(unv);
      });
      if (!parsed.mutedRooms || typeof parsed.mutedRooms !== 'object' || Array.isArray(parsed.mutedRooms)) parsed.mutedRooms = {};
      if (!parsed.profile.google || typeof parsed.profile.google !== 'object' || typeof parsed.profile.google.email !== 'string' || !parsed.profile.google.email.trim()) {
        parsed.profile.google = null;
      }
      if (!Array.isArray(parsed.rooms)) parsed.rooms = [];
      parsed.rooms.forEach(function (r) {
        var n = Number(r.maxMembers);
        r.maxMembers = validMax(n) ? n : null;
        r.tags = cleanTags(r.tags);
      });
      if (!Array.isArray(parsed.talks)) parsed.talks = [];
      parsed.talks = parsed.talks.filter(function (t) { return t && typeof t === 'object'; }).map(function (t) {
        t.tags = cleanTags(t.tags);
        if (t.tags.length === 0 && TAGS.indexOf(t.tag) !== -1) t.tags = [t.tag];
        if (typeof t.title !== 'string') t.title = '';
        if (typeof t.text !== 'string') t.text = '';
        if (typeof t.d !== 'number') t.d = 0;
        if (typeof t.ts !== 'number') t.ts = Date.now();
        return t;
      }).filter(function (t) { return t.id && t.text; });
      if (!parsed.talkComments || typeof parsed.talkComments !== 'object') parsed.talkComments = {};
      Object.keys(parsed.talkComments).forEach(function (k) {
        if (!Array.isArray(parsed.talkComments[k])) parsed.talkComments[k] = [];
      });
      if (!parsed.talkRooms || typeof parsed.talkRooms !== 'object') parsed.talkRooms = {};
      if (!Array.isArray(parsed.blocked)) parsed.blocked = [];
      if (!Array.isArray(parsed.reports)) parsed.reports = [];
      parsed.reports.forEach(function (r) {
        if (!r || typeof r !== 'object') return;
        if (r.status !== 'resolved') r.status = 'pending';
        if (typeof r.msgId !== 'string') r.msgId = null;
        if (typeof r.msgText !== 'string') r.msgText = '';
        r.contextMsgs = cleanContext(r.contextMsgs);
      });
      if (typeof parsed.notice !== 'string') parsed.notice = '';
      parsed.siteNotice = normalizeSiteNotice(parsed.siteNotice);
      if (!Array.isArray(parsed.bannedWords)) parsed.bannedWords = [];
      parsed.bannedWords = parsed.bannedWords.filter(function (w) { return typeof w === 'string' && w.trim(); });
      var ac = parsed.authConfig && typeof parsed.authConfig === 'object' ? parsed.authConfig : defaultAuthConfig();
      parsed.authConfig = {
        enabled: ac.enabled === true,
        clientId: typeof ac.clientId === 'string' ? ac.clientId.trim() : '',
        clientSecret: typeof ac.clientSecret === 'string' ? ac.clientSecret.trim() : '',
        redirectUri: typeof ac.redirectUri === 'string' ? ac.redirectUri.trim() : '',
        adminEmails: typeof ac.adminEmails === 'string' ? ac.adminEmails.trim() : ''
      };
      if (!parsed.moderation || typeof parsed.moderation !== 'object') parsed.moderation = base.moderation;
      var mod = parsed.moderation;
      if (!Array.isArray(mod.hiddenMsgs)) mod.hiddenMsgs = [];
      if (!mod.suspended || typeof mod.suspended !== 'object') mod.suspended = {};
      if (!mod.closedRooms || typeof mod.closedRooms !== 'object') mod.closedRooms = {};
      if (!Array.isArray(mod.log)) mod.log = [];
      return parsed;
    } catch (e) {
      return defaults();
    }
  }

  function save() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(state));
      return true;
    } catch (e) {
      toast('저장 공간이 부족해요. 사진이나 기록 일부를 지워 주세요.');
      return false;
    }
  }

  /* ── 유틸 ─────────────────────────────────────────────── */
  var $ = function (sel, root) { return (root || document).querySelector(sel); };
  var $$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function uid(p) { return (p || 'x') + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function rnd(a, b) { return Math.floor(a + Math.random() * (b - a + 1)); }
  function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
  function initial(nick) { return (String(nick || '?').trim().charAt(0) || '?').toUpperCase(); }

  /* ── 채팅방 첨부(사진·파일) · 이모티콘 도우미 ──────────────────────── */
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    return (n / (1024 * 1024)).toFixed(1) + ' MB';
  }
  function extOfName(name) {
    var s = String(name || '');
    var i = s.lastIndexOf('.');
    return i === -1 ? '' : s.slice(i + 1).toLowerCase();
  }
  /** 메시지 한 줄 미리보기 — 사진·파일·이모티콘도 빈칸 대신 알아보기 쉽게 */
  function messagePreview(m) {
    if (!m) return '';
    var t = m.msgType || (m.img ? 'image' : 'text');
    if (t === 'emoticon') {
      if (m.emoticon && m.emoticon.emoji) return String(m.emoticon.emoji) + (m.emoticon.label ? ' ' + m.emoticon.label : '');
      return m.text || '';
    }
    if (t === 'file') return '📎 ' + ((m.attachment && m.attachment.name) || '파일');
    if (t === 'image') return (m.text && String(m.text).trim()) ? m.text : '사진을 보냈어요';
    return m.text || '';
  }
  function attachmentHref(url) { return API_BASE ? apiUrl(url) : url; }
  function fetchAttachmentBlob(url) {
    var opts = { method: 'GET', credentials: API_BASE ? 'omit' : 'same-origin', headers: {} };
    if (SESSION_TOKEN) opts.headers['Authorization'] = 'Bearer ' + SESSION_TOKEN;
    return fetch(attachmentHref(url), opts).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.blob();
    });
  }
  /** 교차 출처(토스 미니앱)에서는 <img> 가 Authorization 헤더를 못 보내므로 blob 으로 받아 채운다 */
  function hydrateAttachments(root) {
    if (API_BASE === '') return;
    $$('img[data-att-url]', root).forEach(function (img) {
      var url = img.getAttribute('data-att-url');
      if (!url) return;
      if (attBlobUrls[url]) { img.src = attBlobUrls[url]; return; }
      fetchAttachmentBlob(url).then(function (b) {
        var ou = URL.createObjectURL(b);
        attBlobUrls[url] = ou;
        img.src = ou;
      }).catch(function () {
        var bp = img.closest ? img.closest('.bubble-photo') : null;
        if (bp) bp.classList.add('is-failed');
      });
    });
  }
  function downloadAttachmentBlob(url, name) {
    fetchAttachmentBlob(url).then(function (b) {
      var ou = URL.createObjectURL(b);
      var a = document.createElement('a');
      a.href = ou; a.download = name || 'file';
      document.body.appendChild(a); a.click();
      setTimeout(function () { try { a.remove(); URL.revokeObjectURL(ou); } catch (e) {} }, 1500);
    }).catch(function () { toast('파일을 내려받지 못했어요 · 잠시 후 다시 시도해 주세요'); });
  }
  function openLightbox(url, name) {
    if (!url) return;
    var box = $('#lightbox');
    if (!box) return;
    var img = $('#lightbox-img');
    var save = $('#lightbox-save');
    var label = name || '사진';
    $('#lightbox-name').textContent = label;
    save.setAttribute('download', label);
    save.setAttribute('data-att-url', url);
    if (API_BASE && !attBlobUrls[url]) {
      img.removeAttribute('src');
      fetchAttachmentBlob(url).then(function (b) {
        var ou = URL.createObjectURL(b); attBlobUrls[url] = ou;
        img.src = ou; save.setAttribute('href', ou);
      }).catch(function () { toast('사진을 불러오지 못했어요'); closeLightbox(); });
    } else {
      var src = attBlobUrls[url] || url;
      img.src = src;
      save.setAttribute('href', src);
    }
    box.hidden = false;
    document.body.style.overflow = 'hidden';
    syncToastLayer();
  }
  function closeLightbox() {
    var box = $('#lightbox');
    if (!box || box.hidden) return;
    box.hidden = true;
    var img = $('#lightbox-img');
    if (img) img.removeAttribute('src');
    if (!document.querySelector('.sheet-wrap:not([hidden])') && !document.querySelector('.room-panel.is-open')) document.body.style.overflow = '';
    syncToastLayer();
  }
  /* ── 이모티콘 트레이 ── */
  function recentEmoticons() {
    try {
      var raw = JSON.parse(localStorage.getItem(EMOTICON_RECENT_KEY) || '[]');
      if (!Array.isArray(raw)) return [];
      return raw.filter(function (id) { return !!EMOTICON_BY_ID[id]; }).slice(0, 8);
    } catch (e) { return []; }
  }
  function pushRecentEmoticon(id) {
    try {
      var list = recentEmoticons().filter(function (x) { return x !== id; });
      list.unshift(id);
      localStorage.setItem(EMOTICON_RECENT_KEY, JSON.stringify(list.slice(0, 8)));
    } catch (e) {}
  }
  function emoticonTrayCats() {
    var cats = [];
    var rec = recentEmoticons();
    if (rec.length) cats.push({ key: '최근', items: rec.map(function (id) { return EMOTICON_BY_ID[id]; }) });
    return cats.concat(EMOTICON_CATS);
  }
  function renderEmoticonTray() {
    var tabs = $('#emoticon-tabs'), grid = $('#emoticon-grid');
    if (!tabs || !grid) return;
    var cats = emoticonTrayCats();
    var cur = null;
    for (var i = 0; i < cats.length; i++) if (cats[i].key === emoticonCat) cur = cats[i];
    if (!cur) { cur = cats[0]; emoticonCat = cur.key; }
    tabs.innerHTML = cats.map(function (c) {
      var on = c.key === emoticonCat;
      return '<button type="button" class="emoticon-tab' + (on ? ' is-on' : '') + '" role="tab" aria-selected="' + (on ? 'true' : 'false') + '" data-ecat="' + esc(c.key) + '">' + esc(c.key) + '</button>';
    }).join('');
    grid.innerHTML = cur.items.map(function (it) {
      return '<button type="button" class="emoticon-item" data-emoticon-id="' + esc(it.id) + '" aria-label="' + esc(it.emoji + ' ' + it.label) + '">' +
        '<span class="ei-emoji" aria-hidden="true">' + esc(it.emoji) + '</span>' +
        '<span class="ei-label">' + esc(it.label) + '</span>' +
      '</button>';
    }).join('');
    $$('#emoticon-tabs .emoticon-tab').forEach(function (b) {
      b.addEventListener('click', function (ev) {
        // 탭을 다시 그리면 클릭한 노드가 DOM에서 빠지므로, 바깥 클릭(트레이 닫기) 처리로 전파되지 않게 막는다
        if (ev && ev.stopPropagation) ev.stopPropagation();
        emoticonCat = b.getAttribute('data-ecat');
        renderEmoticonTray();
      });
    });
    $$('#emoticon-grid .emoticon-item').forEach(function (b) {
      b.addEventListener('click', function (ev) {
        if (ev && ev.stopPropagation) ev.stopPropagation();
        sendEmoticon(b.getAttribute('data-emoticon-id'));
      });
    });
  }
  function openEmoticonTray() {
    var tray = $('#emoticon-tray');
    if (!tray || !tray.hidden) return;
    renderEmoticonTray();
    tray.hidden = false;
    var btn = $('#btn-emoji');
    if (btn) { btn.classList.add('is-on'); btn.setAttribute('aria-expanded', 'true'); }
    setTimeout(scrollBottom, 60);
  }
  function closeEmoticonTray() {
    var tray = $('#emoticon-tray');
    if (!tray || tray.hidden) return;
    tray.hidden = true;
    var btn = $('#btn-emoji');
    if (btn) { btn.classList.remove('is-on'); btn.setAttribute('aria-expanded', 'false'); }
  }
  function toggleEmoticonTray() {
    if ($('#emoticon-tray').hidden) openEmoticonTray(); else closeEmoticonTray();
  }
  function sendEmoticon(id) {
    if (needsSignup('이모티콘을 보내려면 가입해 주세요')) return;
    if (!currentRoom) return;
    if (uploadingAttachment) { toast('첨부 파일을 보내는 중이에요 · 잠시만 기다려 주세요'); return; }
    var room = currentRoom;
    closeEmoticonTray();
    if (SERVER.on) {
      api('POST', '/api/rooms/' + encodeURIComponent(room.id) + '/messages', { type: 'emoticon', emoticonId: id }).then(function (d) {
        if (d && d.message) { mergeIncomingMessage(room.id, d.message); renderRoomMessages(); renderJoined(); }
        pushRecentEmoticon(id);
        maybeShowPushPrompt();
      }).catch(function (e) {
        if (e && e.status === 403) toast('방에 입장한 뒤 이모티콘을 보낼 수 있어요');
        else if (e && e.status === 401) needsSignup('이모티콘을 보내려면 가입해 주세요');
        else toast('이모티콘을 보내지 못했어요 · 잠시 후 다시 시도해 주세요');
      });
      return;
    }
    var it = EMOTICON_BY_ID[id];
    if (!it) return;
    myMessage(room, it.emoji + ' ' + it.label);
    renderRoomMessages();
  }
  /* ── 첨부 선택 · 업로드 ── */
  function readFileBase64(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () {
        var s = String(reader.result || '');
        var i = s.indexOf(',');
        resolve(i >= 0 ? s.slice(i + 1) : s);
      };
      reader.onerror = function () { reject(new Error('read_failed')); };
      reader.readAsDataURL(file);
    });
  }
  function resetAttachmentUi() {
    if (pendingAttachment && pendingAttachment.previewUrl) { try { URL.revokeObjectURL(pendingAttachment.previewUrl); } catch (e) {} }
    pendingAttachment = null;
    var p = $('#attach-preview'); if (p) p.hidden = true;
    var comp = $('#composer'); if (comp) comp.classList.remove('is-uploading');
    var spin = $('#attach-spinner'); if (spin) spin.hidden = true;
    var x = $('#attach-x'); if (x) x.hidden = false;
    var img = $('#attach-img'); if (img) { img.hidden = true; img.removeAttribute('src'); }
    var fic = $('#attach-file-ic'); if (fic) fic.hidden = true;
    var sendBtn = $('#btn-send'); if (sendBtn) sendBtn.disabled = false;
  }
  function setPendingAttachment(file, kind) {
    if (!file) return;
    var name = String(file.name || '');
    var ext = extOfName(name);
    var isImage = kind === 'image';
    if (isImage && ATT_IMAGE_EXTS.indexOf(ext) === -1) { toast('사진은 JPG · PNG · WEBP · GIF만 보낼 수 있어요'); return; }
    if (!isImage && ATT_FILE_EXTS.indexOf(ext) === -1) { toast('지원하지 않는 파일 형식이에요 · PDF · 한글(HWP) · 오피스 · ZIP · TXT · CSV만 보낼 수 있어요'); return; }
    var max = isImage ? ATT_IMAGE_MAX : ATT_FILE_MAX;
    if (file.size > max) { toast(isImage ? '사진은 10MB까지 보낼 수 있어요' : '파일은 15MB까지 보낼 수 있어요'); return; }
    if (!file.size) { toast('빈 파일은 보낼 수 없어요'); return; }
    resetAttachmentUi();
    var previewUrl = isImage ? URL.createObjectURL(file) : '';
    pendingAttachment = { file: file, kind: kind, previewUrl: previewUrl };
    var p = $('#attach-preview'); p.hidden = false;
    var img = $('#attach-img'), fic = $('#attach-file-ic');
    if (isImage) { img.src = previewUrl; img.hidden = false; fic.hidden = true; }
    else { img.hidden = true; img.removeAttribute('src'); fic.hidden = false; }
    $('#attach-name').textContent = name || (isImage ? '사진' : '파일');
    $('#attach-size').textContent = fmtBytes(file.size);
    $('#attach-spinner').hidden = true;
    $('#attach-x').hidden = false;
  }
  function sendAttachment(room, att, caption) {
    if (uploadingAttachment) return;
    uploadingAttachment = true;
    var comp = $('#composer');
    if (comp) comp.classList.add('is-uploading');
    var spin = $('#attach-spinner'); if (spin) spin.hidden = false;
    var x = $('#attach-x'); if (x) x.hidden = true;
    var sendBtn = $('#btn-send'); if (sendBtn) sendBtn.disabled = true;
    readFileBase64(att.file).then(function (b64) {
      return api('POST', '/api/rooms/' + encodeURIComponent(room.id) + '/upload', {
        fileName: att.file.name, mime: att.file.type || '', data: b64, body: caption || ''
      });
    }).then(function (d) {
      uploadingAttachment = false;
      var inp = $('#msg-input');
      if (inp && inp.value.trim() === String(caption || '').trim()) inp.value = '';
      resetAttachmentUi();
      if (d && d.message) { mergeIncomingMessage(room.id, d.message); renderRoomMessages(); renderJoined(); }
      maybeShowPushPrompt();
    }).catch(function (e) {
      uploadingAttachment = false;
      if (comp) comp.classList.remove('is-uploading');
      var sp = $('#attach-spinner'); if (sp) sp.hidden = true;
      var xx = $('#attach-x'); if (xx) xx.hidden = false;
      var sb = $('#btn-send'); if (sb) sb.disabled = false;
      var code = e && e.data && e.data.error;
      var msg = e && e.data && e.data.message;
      if (e && e.status === 413) toast(msg || '파일이 너무 커요 · 사진은 10MB, 파일은 15MB까지 보낼 수 있어요');
      else if (code === 'unsupported_file_type' || code === 'invalid_file_data' || code === 'empty_file') toast(msg || '지원하지 않는 파일 형식이에요');
      else if (code === 'banned_word') toast('사용할 수 없는 표현이 들어 있어 보낼 수 없어요');
      else if (code === 'scam_suspected') { showRoomSafetyAlert((e.data && e.data.label) || '사기 의심'); toast('사기·외부 유도 표현이 감지돼 보낼 수 없어요'); }
      else if (e && e.status === 403) toast('방에 입장한 뒤 파일을 보낼 수 있어요');
      else if (e && e.status === 401) needsSignup('사진·파일을 보내려면 가입해 주세요');
      else toast('파일을 보내지 못했어요 · 잠시 후 다시 시도해 주세요');
    });
  }

  /* ── 아바타 (사진 · 기본 아바타) ─────────────────────── */
  /* 닉네임을 해시해 정해지는 색 — 데모 방장도 빈 아바타 없이 보이게 */
  var AVATAR_TONES = [
    ['#6A78FF', '#3D48DE'], ['#FF9A6C', '#E4572E'], ['#3FCBA6', '#0E8A6C'],
    ['#A47CFF', '#6D28D9'], ['#F5C24C', '#D98800'], ['#5AB4FF', '#1F6FD0']
  ];
  function toneOf(nick) {
    var s = String(nick || '?'), h = 0;
    for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 9973;
    return AVATAR_TONES[h % AVATAR_TONES.length];
  }
  function toneStyle(nick) {
    var t = toneOf(nick);
    return ' style="background:linear-gradient(150deg,' + t[0] + ',' + t[1] + ');color:#fff"';
  }
  /** 아바타 안쪽 — 등록한 사진이 있으면 사진, 없으면 이니셜 */
  function avatarInner(nick, photo) {
    if (photo) return '<img src="' + esc(photo) + '" alt="">';
    return esc(initial(nick));
  }
  /** 아바타 한 덩어리. tone=true 면 닉네임 색 그라데이션(사진이 없을 때만) */
  function avatarTag(nick, photo, cls, tone) {
    return '<span class="' + cls + '"' + (!photo && tone ? toneStyle(nick) : '') + ' aria-hidden="true">' +
      avatarInner(nick, photo) + '</span>';
  }
  /* ── 프로필 확장 값(나이·성별·소개) · 성별 색상 배지 ─────────────
     남성(M) = 파랑, 여성(F) = 빨강, 미설정 = 기존 보라/회색 그대로 */
  function normAge(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    if (!isFinite(n) || Math.floor(n) !== n || n < 14 || n > 99) return null;
    return n;
  }
  function normGender(v) { return v === 'M' || v === 'F' ? v : null; }
  function normBio(v) { return typeof v === 'string' ? v.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim().slice(0, 80) : ''; }
  function genderClass(g) { return g === 'M' ? ' is-m' : (g === 'F' ? ' is-f' : ''); }
  function ageGenderText(age, gender) {
    var bits = [];
    if (age) bits.push(age + '세');
    if (gender === 'M') bits.push('남');
    else if (gender === 'F') bits.push('여');
    return bits.join(' · ');
  }
  function genderPill(age, gender) {
    var txt = ageGenderText(age, gender);
    if (!txt) return '';
    return '<span class="gpill' + genderClass(gender) + '">' + esc(txt) + '</span>';
  }
  function syncGenderChips(sel, gender) {
    var box = $(sel);
    if (!box) return;
    $$('.seg-btn', box).forEach(function (b) {
      var on = (b.getAttribute('data-gender') || '') === (gender || '');
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function selectedGenderChip(sel) {
    var box = $(sel);
    if (!box) return '';
    var on = box.querySelector('.seg-btn.is-on');
    return on ? (on.getAttribute('data-gender') || '') : '';
  }
  function paintAvatar(el, nick, photo) {
    if (!el) return;
    if (photo) {
      el.innerHTML = '<img src="' + esc(photo) + '" alt="">';
      el.style.background = '';
    } else {
      el.innerHTML = esc(initial(nick));
      el.style.background = '';
    }
  }

  function relTime(ts) {
    var d = Math.max(0, Date.now() - ts);
    var m = Math.floor(d / 60000);
    if (m < 1) return '방금 전';
    if (m < 60) return m + '분 전';
    var h = Math.floor(m / 60);
    if (h < 24) return h + '시간 전';
    var day = Math.floor(h / 24);
    return day + '일 전';
  }
  function clockTime(ts) {
    try {
      return new Intl.DateTimeFormat('ko-KR', { hour: 'numeric', minute: '2-digit' }).format(new Date(ts));
    } catch (e) {
      var dt = new Date(ts);
      var h = dt.getHours(), mm = String(dt.getMinutes()).padStart(2, '0');
      return (h < 12 ? '오전 ' : '오후 ') + ((h % 12) || 12) + ':' + mm;
    }
  }
  function bandLabel(d) {
    if (d < 500) return '500m 이내';
    if (d < 1000) return Math.round(d / 100) * 100 + 'm';
    return (d / 1000).toFixed(1) + 'km';
  }
  function distLabel(room) {
    var band = room.distanceBand || bandLabel(room.d || 0);
    return (room.dong || '') + ' · ' + band;
  }
  function areaLabel(a) {
    if (!a) return '';
    if (!a.district || a.district === a.city) return a.city || a.district || a.dong || '';
    return (a.city ? a.city + ' ' : '') + a.district;
  }
  function areaByKey(key) {
    for (var i = 0; i < AREAS.length; i++) if (AREAS[i].key === key) return AREAS[i];
    return AREAS[0];
  }
  /* 서버가 알려 준 동네가 AREAS 에 없으면 즉시 추가 (동적 동네 — GPS 로 새로 잡힌 동네) */
  function ensureArea(info) {
    if (!info || !info.key) return null;
    var found = null;
    for (var i = 0; i < AREAS.length; i++) if (AREAS[i].key === info.key) { found = AREAS[i]; break; }
    if (!found) {
      found = { key: info.key, city: info.city || '', district: info.district || '', dong: info.dong || '내 동네', online: Number(info.online) || 0 };
      AREAS.push(found);
    } else {
      if (info.city) found.city = info.city;
      if (info.district) found.district = info.district;
      if (info.dong) found.dong = info.dong;
      if (info.online !== undefined) found.online = Number(info.online) || 0;
    }
    return found;
  }
  function gpsQuery() {
    if (!gpsLoc) return '';
    return '&lat=' + encodeURIComponent(gpsLoc.lat) + '&lng=' + encodeURIComponent(gpsLoc.lng);
  }
  /* 방 상세·메시지 조회에 현재 보고 있는 동네(area)를 함께 보내 거리 기준을 맞춘다 */
  function areaQuery() {
    var parts = [];
    if (state.areaKey) parts.push('area=' + encodeURIComponent(state.areaKey));
    if (gpsLoc) {
      parts.push('lat=' + encodeURIComponent(gpsLoc.lat));
      parts.push('lng=' + encodeURIComponent(gpsLoc.lng));
    }
    return parts.length ? ('?' + parts.join('&')) : '';
  }
  /* 새 방·토크에 보내는 대략적 좌표(소수점 3자리 ~100m 단위) */
  function gpsBody() {
    if (!gpsLoc) return {};
    return { lat: Math.round(gpsLoc.lat * 1000) / 1000, lng: Math.round(gpsLoc.lng * 1000) / 1000 };
  }
  function curArea() { return areaByKey(state.areaKey); }

  /* ── 관심사 태그 도우미 ───────────────────────────────── */
  function roomTags(room) {
    if (!room) return [];
    if (Array.isArray(room.tags) && room.tags.length) {
      var own = room.tags.filter(function (t) { return TAGS.indexOf(t) !== -1; });
      if (own.length) return own.slice(0, 3);
    }
    if (DEMO_ROOM_TAGS[room.title]) return DEMO_ROOM_TAGS[room.title];
    return CAT_TAGS[room.cat] || [];
  }
  function tagPills(tags, max) {
    return (tags || []).slice(0, max || 2).map(function (t) {
      return '<span class="itag" data-tag="' + esc(t) + '">#' + esc(t) + '</span>';
    }).join('');
  }
  function tagChipsHtml(selected, attr) {
    return TAGS.map(function (t) {
      var on = selected.indexOf(t) !== -1;
      return '<button type="button" class="chip tag-chip' + (on ? ' is-on' : '') + '" ' + attr + '="' + esc(t) + '" aria-pressed="' + (on ? 'true' : 'false') + '">#' + esc(t) + '</button>';
    }).join('');
  }
  function toggleInTags(arr, t, max) {
    var i = arr.indexOf(t);
    if (i !== -1) { arr.splice(i, 1); return true; }
    if (arr.length >= (max || 3)) { toast('관심사 태그는 최대 ' + (max || 3) + '개까지 고를 수 있어요'); return false; }
    arr.push(t);
    return true;
  }
  function tagToCat(tag) {
    if (tag === '맛집') return '맛집/카페';
    if (tag === '산책' || tag === '운동') return '운동/산책';
    if (tag === '취미') return '번개모임';
    return '동네수다';
  }

  /* ── 사기·외부 메신저 유도 패턴 감지 ─────────────────── */
  /* '라인'은 '온라인·오프라인·타임라인' 같은 일반 단어를 피해서 따로 본다 */
  function detectScam(text) {
    var s = String(text || '');
    for (var i = 0; i < SCAM_PATTERNS.length; i++) {
      if (SCAM_PATTERNS[i].re.test(s)) return SCAM_PATTERNS[i].label;
    }
    var idx = -1;
    while ((idx = s.indexOf('라인', idx + 1)) !== -1) {
      var prev = s.charAt(idx - 1);
      if (prev !== '온' && prev !== '프' && prev !== '임') return '라인';
    }
    return null;
  }

  /* ── 동네 토크 도우미 ─────────────────────────────────── */
  function talkBase(areaKey) {
    var key = 'talk-' + areaKey;
    if (!state.demoBase[key]) {
      state.demoBase[key] = Date.now();
      save();
    }
    return state.demoBase[key];
  }
  function demoTalksFor(areaKey) {
    var seeds = DEMO_TALKS[areaKey] || [];
    if (!seeds.length) return [];   // 데모 토크 제거 — 실제 서버 토크만 보여 준다
    var base = talkBase(areaKey);
    return seeds.map(function (t, i) {
      return {
        id: 'dtalk-' + areaKey + '-' + (i + 1),
        tag: t[0], tags: [t[0]], title: t[1], text: t[2], dong: t[3], d: t[4],
        ts: base - t[5] * 60000, uid: t[6], nick: t[7], demo: true, areaKey: areaKey,
        seedComments: (t[8] || []).map(function (c) {
          return { nick: c[0], text: c[2], ts: base - c[1] * 60000, demo: true };
        })
      };
    });
  }
  function allTalks(areaKey) {
    if (SERVER.on) {
      // 내 동네(_viewArea)로 불러온 인접 생활권 동네 토크까지 함께 보여 준다
      return state.talks.filter(function (t) { return t._source === 'server' && !t.demo && (t.areaKey === areaKey || t._viewArea === areaKey); });
    }
    var mine = state.talks.filter(function (t) { return t.areaKey === areaKey && !t.demo; });
    return demoTalksFor(areaKey).concat(mine);
  }
  function findTalk(id) {
    for (var i = 0; i < state.talks.length; i++) if (state.talks[i].id === id && !state.talks[i].demo) return state.talks[i];
    if (SERVER.on) return null;
    var keys = Object.keys(DEMO_TALKS);
    if (keys.indexOf(state.areaKey) === -1) keys.unshift(state.areaKey);
    for (var k = 0; k < keys.length; k++) {
      var all = demoTalksFor(keys[k]);
      for (var j = 0; j < all.length; j++) if (all[j].id === id) return all[j];
    }
    return null;
  }
  function talkCommentsOf(talk) {
    if (talk && Array.isArray(talk.comments)) {
      return talk.comments.slice().sort(function (a, b) { return a.ts - b.ts; });
    }
    var out = [];
    (talk.seedComments || []).forEach(function (c, i) {
      out.push({ id: talk.id + '-sc' + i, uid: null, nick: c.nick, text: c.text, ts: c.ts, demo: true });
    });
    (state.talkComments[talk.id] || []).forEach(function (c) { out.push(c); });
    out.sort(function (a, b) { return a.ts - b.ts; });
    return out;
  }
  function talkAuthor(talk) {
    return talk.uid === 'me' ? state.profile.nick : (talk.nick || '이웃');
  }
  function talkLastActivity(talk) {
    var cs = talkCommentsOf(talk);
    var last = cs.length ? cs[cs.length - 1].ts : 0;
    return Math.max(talk.ts || 0, last);
  }
  function talkDistLabel(talk) {
    if (!talk.d || talk.d < 50) return talk.dong + ' · 내 동네';
    return talk.dong + ' · ' + (talk.distanceBand || bandLabel(talk.d));
  }

  /* ── 정원(최대 인원) ────────────────────────────────── */
  var MAX_MIN = 2;
  var MAX_MAX = 100;

  /** 화면에 보이는 현재 인원 (데모 방은 내가 들어가면 +1, 정원을 넘지 않게) */
  function roomMembers(room) {
    if (SERVER.on && room._source === 'server') {
      var sn = Number(room.members) || 0;
      if (room.maxMembers) sn = Math.min(sn, room.maxMembers);
      return sn;
    }
    var m = room.members + (room.demo && state.joined[room.id] ? 1 : 0);
    if (room.maxMembers) m = Math.min(m, room.maxMembers);
    return m;
  }
  /** `1/8명` (정원 있음) 또는 `12명` (제한 없음) */
  function memberLabel(room) {
    var m = roomMembers(room);
    return room.maxMembers ? m + '/' + room.maxMembers + '명' : m + '명';
  }
  /** 정원이 찼고 아직 들어가지 않은 방 */
  function isRoomFull(room) {
    if (!room.maxMembers) return false;
    if (state.joined[room.id]) return false;
    return roomMembers(room) >= room.maxMembers;
  }
  function validMax(v) {
    return typeof v === 'number' && isFinite(v) && Math.round(v) === v && v >= 2 && v <= 100;
  }

  function haversine(aLat, aLng, bLat, bLng) {
    var R = 6371000, toRad = Math.PI / 180;
    var dLat = (bLat - aLat) * toRad, dLng = (bLng - aLng) * toRad;
    var s = Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(aLat * toRad) * Math.cos(bLat * toRad) * Math.sin(dLng / 2) * Math.sin(dLng / 2);
    return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
  }

  /* ── 방 목록 구성 ─────────────────────────────────────── */
  function demoRoomsFor(areaKey) {
    var seed = DEMO_ROOMS[areaKey] || [];
    if (!seed.length) return [];   // 데모 방 제거 — 실제 서버 방만 보여 준다
    return seed.map(function (r, i) {
      var msgs = r[6] || [];
      var hp = msgs[0] || ['u-host', '동네지기'];
      return {
        id: 'demo-' + areaKey + '-' + (i + 1),
        cat: r[0], title: r[1], dong: r[2], d: r[3], members: r[4], intro: r[5],
        maxMembers: r[7] ? Number(r[7]) : null,
        tags: (DEMO_ROOM_TAGS[r[1]] || CAT_TAGS[r[0]] || []).slice(),
        demo: true, ownerMe: false, areaKey: areaKey,
        host: { uid: hp[0], nick: hp[1] },
        seedMsgs: msgs
      };
    });
  }

  function allRooms(areaKey) {
    if (SERVER.on) {
      // 내 동네(_viewArea)로 불러온 인접 생활권 동네 방까지 함께 보여 준다
      return state.rooms.filter(function (r) { return r._source === 'server' && !r.demo && (r.areaKey === areaKey || r._viewArea === areaKey) && !isRoomClosed(r.id); });
    }
    var mine = state.rooms.filter(function (r) { return r.areaKey === areaKey && !r.demo && !isRoomClosed(r.id); });
    return demoRoomsFor(areaKey).filter(function (r) { return !isRoomClosed(r.id); }).concat(mine);
  }
  function findRoom(id) {
    if (SERVER.on) {
      for (var si = 0; si < state.rooms.length; si++) if (state.rooms[si].id === id && state.rooms[si]._source === 'server' && !state.rooms[si].demo) return state.rooms[si];
      return null;
    }
    var d = demoRoomsFor(state.areaKey).filter(function (r) { return r.id === id; });
    if (d.length) return d[0];
    for (var k in DEMO_ROOMS) {
      var dd = demoRoomsFor(k).filter(function (r) { return r.id === id; });
      if (dd.length) return dd[0];
    }
    for (var i = 0; i < state.rooms.length; i++) if (state.rooms[i].id === id) return state.rooms[i];
    return null;
  }

  function demoBase(roomId) {
    if (!state.demoBase[roomId]) {
      state.demoBase[roomId] = Date.now();
      save();
    }
    return state.demoBase[roomId];
  }

  /** 방의 전체 메시지 (데모 시드 + 저장된 메시지) 시간순 */
  function messagesOf(room) {
    if (!room) return [];
    if (SERVER.on && room._source === 'server') {
      var srv = loadedRooms[room.id] ? (state.msgs[room.id] || []).slice() : (room.lastMessage ? [room.lastMessage] : []);
      srv.sort(function (a, b) { return a.ts - b.ts; });
      return srv;
    }
    var out = [];
    if (room.demo && room.seedMsgs) {
      var base = demoBase(room.id);
      room.seedMsgs.forEach(function (m, i) {
        out.push({
          id: room.id + '-s' + i, uid: m[0], nick: m[1], text: m[3],
          ts: base - m[2] * 60000, demo: true, mine: false
        });
      });
    }
    var saved = state.msgs[room.id] || [];
    saved.forEach(function (m) { out.push(m); });
    out.sort(function (a, b) { return a.ts - b.ts; });
    return out;
  }

  function isRoomClosed(roomId) {
    return !!(state.moderation && state.moderation.closedRooms && state.moderation.closedRooms[roomId]);
  }
  function hiddenMsgIds() {
    return (state.moderation && state.moderation.hiddenMsgs) || [];
  }
  function hiddenUids(roomId) {
    var blocked = state.blocked.map(function (b) { return b.uid; });
    var kicked = state.kicked[roomId] || [];
    var suspended = Object.keys((state.moderation && state.moderation.suspended) || {});
    return blocked.concat(kicked, suspended);
  }
  function isSuspended(uidv) {
    return !!(state.moderation && state.moderation.suspended && state.moderation.suspended[uidv]);
  }
  function visibleMessages(room) {
    var hide = hiddenUids(room.id);
    var hiddenIds = hiddenMsgIds();
    return messagesOf(room).filter(function (m) { return hide.indexOf(m.uid) === -1 && hiddenIds.indexOf(m.id) === -1; });
  }
  /** 금칙어(관리자 페이지에서 설정)가 들어 있는지 */
  function bannedWordIn(text) {
    var words = state.bannedWords || [];
    var low = String(text || '').toLowerCase();
    for (var i = 0; i < words.length; i++) {
      var w = String(words[i] || '').trim().toLowerCase();
      if (w && low.indexOf(w) !== -1) return words[i];
    }
    return null;
  }
  function isBlocked(uidv) {
    return state.blocked.some(function (b) { return b.uid === uidv; });
  }
  function isKicked(roomId, uidv) {
    return (state.kicked[roomId] || []).indexOf(uidv) !== -1;
  }
  /** 토크·댓글에서 내 화면에 숨길 작성자(차단 + 이용 정지) */
  function hiddenTalkAuthors() {
    var blocked = state.blocked.map(function (b) { return b.uid; });
    var suspended = Object.keys((state.moderation && state.moderation.suspended) || {});
    return blocked.concat(suspended);
  }
  function isHiddenTalkAuthor(uidv) {
    if (!uidv) return false;
    return hiddenTalkAuthors().indexOf(uidv) !== -1;
  }
  function talkAuthorId(t) {
    if (!t) return null;
    if (t.uid === 'me' || t.mine === true) return 'me';
    return t.userId || t.uid || null;
  }
  function isHiddenTalk(t) {
    if (!t) return true;
    if (hiddenMsgIds().indexOf(t.id) !== -1) return true;
    var uidv = talkAuthorId(t);
    return !!(uidv && uidv !== 'me' && isHiddenTalkAuthor(uidv));
  }
  function visibleTalks(list) {
    return (list || []).filter(function (t) { return !isHiddenTalk(t); });
  }
  function visibleTalkComments(t) {
    var hiddenIds = hiddenMsgIds();
    var hide = hiddenTalkAuthors();
    return talkCommentsOf(t).filter(function (c) {
      if (c.id && hiddenIds.indexOf(c.id) !== -1) return false;
      if (c.uid && c.uid !== 'me' && hide.indexOf(c.uid) !== -1) return false;
      return true;
    });
  }

  /** 방을 만든 사람(방장) — 내가 만든 방에는 지금 내 프로필 사진·나이·성별·소개가 그대로 쓰임 */
  function hostOf(room) {
    if (!room) return null;
    if (room.ownerMe) return {
      uid: (SERVER.on && SERVER.user) ? SERVER.user.id : 'me', nick: state.profile.nick, photo: state.profile.photo,
      age: state.profile.age || null, gender: normGender(state.profile.gender), bio: state.profile.bio || '',
      tags: (state.profile.tags || []).slice(), me: true
    };
    if (room.host && room.host.nick) {
      return {
        uid: room.host.uid || null, nick: room.host.nick, photo: room.host.photo || null,
        age: normAge(room.host.age), gender: normGender(room.host.gender), bio: normBio(room.host.bio),
        tags: Array.isArray(room.host.tags) ? room.host.tags.slice() : [], me: false
      };
    }
    if (room.demo) {
      var first = (room.seedMsgs || [])[0];
      return first
        ? { uid: first[0], nick: first[1], photo: null, age: null, gender: null, bio: '', tags: [], me: false }
        : { uid: null, nick: '동네지기', photo: null, age: null, gender: null, bio: '', tags: [], me: false };
    }
    return { uid: 'me', nick: state.profile.nick, photo: state.profile.photo, age: state.profile.age || null, gender: normGender(state.profile.gender), bio: state.profile.bio || '', tags: (state.profile.tags || []).slice(), me: true };
  }

  /* ── 홈 렌더 ──────────────────────────────────────────── */
  function loungeVisibleFor(a) {
    // 운영(서버 모드)이든 아니든 실제 서버 라운지 방이 있을 때만 보여 준다(가짜 라운지 없음)
    var rooms = allRooms(a.key);
    return rooms.some(function (r) { return r.id === 'lounge-' + a.key && r._source === 'server'; });
  }
  function renderHome() {
    renderSiteNotice();
    var a = curArea();
    $('#loc-dong').textContent = a.dong;
    $('#loc-city').textContent = areaLabel(a);
    $('#loc-mode').textContent = state.areaMode === 'gps' ? 'GPS로 찾은 내 동네' : '내 동네';

    // 관리자 공지 (admin.html 공지·안전 설정에서 저장)
    var notice = String(state.notice || '').trim();
    var noticeEl = $('#home-notice');
    if (noticeEl) {
      noticeEl.hidden = !notice;
      if (notice) $('#home-notice-text').textContent = notice;
    }

    var rooms = allRooms(a.key);
    var talks = allTalks(a.key);
    $('#stat-strip').innerHTML = '지금 <b>' + a.online + '명</b> 접속 중 · <b>' + rooms.length + '개</b> 방 · <b>' + talks.length + '개</b> 토크 열려 있어요';

    // 광역 라운지 카드: 서버 모드에서는 실제 라운지 방이 있을 때만 보여 준다(더미 라운지 숨김)
    var loungeShown = loungeVisibleFor(a);
    var loungeEl = $('#lounge-card');
    if (loungeEl) loungeEl.hidden = homeMode === 'talks' || !loungeShown;
    $('#lounge-title').textContent = areaLabel(a) + ' 전체 라운지';
    $('#lounge-count').textContent = a.online + '명';
    var faces = $('#lounge-faces');
    var names = [];
    rooms.forEach(function (r) { if (names.indexOf(r.dong) === -1) names.push(r.dong); });
    names = names.slice(0, 3);
    faces.innerHTML = names.map(function (n) {
      return '<span title="' + esc(n) + '">' + esc(n.charAt(0)) + '</span>';
    }).join('') + '<span class="more">+' + Math.max(0, a.online - 3) + '</span>';

    renderHomeMode();
    renderUnreadBadges();
  }

  /** 홈 상단 세그먼트(오픈채팅방 / 동네 토크)에 따라 보이는 섹션과 필터를 동기화 */
  function renderHomeMode() {
    var talksMode = homeMode === 'talks';
    var roomSec = $('#room-section');
    var talkSec = $('#talk-section');
    var lounge = $('#lounge-card');
    var cats = $('#cat-select-wrap');
    if (roomSec) roomSec.hidden = talksMode;
    if (talkSec) talkSec.hidden = !talksMode;
    if (lounge) lounge.hidden = talksMode || !loungeVisibleFor(curArea());
    if (cats) cats.hidden = talksMode;
    var fSel = $('#filter-selects');
    if (fSel) fSel.classList.toggle('is-single', talksMode);
    var gf = $('#gender-filter');
    if (gf) gf.hidden = talksMode;
    $$('#home-mode .seg-btn').forEach(function (b) {
      var on = b.getAttribute('data-mode') === homeMode;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    if (talksMode) renderTalkList();
    else renderRoomList(allRooms(state.areaKey));
  }

  /** 카테고리·관심사 드롭다운 옵션을 CATS·TAGS 목록과 맞춤 (기본: 전체) */
  function ensureSelectOptions(sel, values, labeler) {
    if (!sel) return;
    var cur = [];
    for (var i = 0; i < sel.options.length; i++) cur.push(sel.options[i].value);
    var same = cur.length === values.length;
    if (same) { for (var j = 0; j < values.length; j++) if (cur[j] !== values[j]) { same = false; break; } }
    if (same) return;
    sel.innerHTML = values.map(function (v) {
      return '<option value="' + esc(v) + '">' + esc(labeler(v)) + '</option>';
    }).join('');
  }

  /** 홈 필터(반경·정렬·카테고리·관심사 태그) 버튼·드롭다운 상태를 한 번에 맞춤 */
  function syncFilterChips() {
    $$('#radius-seg .seg-btn').forEach(function (b) {
      b.classList.toggle('is-on', b.getAttribute('data-radius') === String(filters.radius));
    });
    var catSel = $('#cat-select');
    if (catSel) {
      ensureSelectOptions(catSel, ['전체'].concat(CATS), function (c) { return c; });
      if (filters.cat !== '전체' && CATS.indexOf(filters.cat) === -1) filters.cat = '전체';
      if (catSel.value !== filters.cat) catSel.value = filters.cat;
      var catWrap = $('#cat-select-wrap');
      if (catWrap) catWrap.classList.toggle('is-on', filters.cat !== '전체');
    }
    $$('#gender-filter .chip').forEach(function (c) {
      var onG = (c.getAttribute('data-gender') || '') === (filters.gender || '');
      c.classList.toggle('is-on', onG);
      c.setAttribute('aria-pressed', onG ? 'true' : 'false');
    });
    $$('#sort-chips .sort-chip').forEach(function (c) {
      var on = c.getAttribute('data-sort') === filters.sort;
      c.classList.toggle('is-on', on);
      c.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
    var tagSel = $('#tag-select');
    if (tagSel) {
      ensureSelectOptions(tagSel, ['전체'].concat(TAGS), function (t) { return t === '전체' ? '전체' : '#' + t; });
      if (filters.tag !== '전체' && TAGS.indexOf(filters.tag) === -1) filters.tag = '전체';
      if (tagSel.value !== filters.tag) tagSel.value = filters.tag;
      var tagWrap = $('#tag-select-wrap');
      if (tagWrap) tagWrap.classList.toggle('is-on', filters.tag !== '전체');
    }
  }
  function refreshFilteredLists() {
    if (homeMode === 'talks') renderTalkList();
    else renderRoomList(allRooms(state.areaKey));
  }
  function syncCreateTagChips() {
    var box = $('#create-tags');
    if (box) box.innerHTML = tagChipsHtml(createTags, 'data-ctag');
  }
  function syncWelcomeTagChips() {
    var box = $('#welcome-tags');
    if (box) box.innerHTML = tagChipsHtml(pendingTags, 'data-wtag');
  }

  function renderRoomList(rooms) {
    var list = $('#room-list');
    var max = filters.radius === 'all' ? Infinity : Number(filters.radius);
    var shown = rooms.filter(function (r) {
      if (r.d > max) return false;
      if (filters.cat !== '전체' && r.cat !== filters.cat) return false;
      if (filters.tag !== '전체' && roomTags(r).indexOf(filters.tag) === -1) return false;
      if (filters.gender) {
        var h = hostOf(r);
        if (!h || h.gender !== filters.gender) return false;
      }
      return true;
    });
    var acts = {};
    shown.forEach(function (r) {
      var ms = visibleMessages(r);
      var last = ms[ms.length - 1];
      acts[r.id] = last ? last.ts : (r.created || 0);
    });
    shown.sort(function (a, b) {
      if (filters.sort === 'active') {
        var diff = (acts[b.id] || 0) - (acts[a.id] || 0);
        if (diff) return diff;
      }
      return a.d - b.d;
    });

    list.innerHTML = shown.map(function (r) {
      var msgs = visibleMessages(r);
      var last = msgs[msgs.length - 1];
      var preview = last ? (messagePreview(last) || '새 메시지') : (r.intro || '아직 대화가 없어요');
      var ago = last ? relTime(last.ts) : '방금 전';
      var full = isRoomFull(r);
      var metaCls = 'meta' + (full ? ' is-full' : (r.maxMembers ? ' is-cap' : ''));
      var host = hostOf(r);
      var un = unreadOf(r.id);
      return '' +
        '<button class="room' + (full ? ' is-full' : '') + '" type="button" data-room-id="' + esc(r.id) + '"' +
          (full ? ' aria-disabled="true"' : '') + '>' +
          '<span class="room-top">' +
            '<span class="tag" data-cat="' + esc(r.cat) + '">' + esc(r.cat) + '</span>' +
            (r.demo ? '<span class="badge-demo">데모 체험</span>' : '') +
            (full ? '<span class="badge-full">정원 마감</span>' : '') +
            '<span class="dist">' + esc(distLabel(r)) + '</span>' +
            (un ? '<span class="unread-count room-unread" data-unread-room="' + esc(r.id) + '" aria-label="읽지 않은 메시지 ' + un + '개">' + (un > 99 ? '99+' : un) + '</span>' : '') +
          '</span>' +
          '<h3>' + esc(r.title) + '</h3>' +
          (roomTags(r).length ? '<div class="tagrow room-tagrow">' + tagPills(roomTags(r), 3) + '</div>' : '') +
          '<p class="prev">' + esc(preview) + '</p>' +
          '<span class="room-foot">' +
            '<span class="hostchip' + genderClass(host.gender) + '" title="방장 ' + esc(host.nick) + '">' +
              avatarTag(host.nick, host.photo, 'avatar', true) +
              '<span class="hostchip-nick">' + esc(host.nick) + '</span>' +
              genderPill(host.age, host.gender) +
            '</span>' +
            '<span class="' + metaCls + '">' +
              '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8" cy="7.4" r="2.6" stroke="currentColor" stroke-width="1.4"/><path d="M3.4 15.4c.7-2.1 2.5-3.2 4.6-3.2s3.9 1.1 4.6 3.2" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/><path d="M14 6.2a2.2 2.2 0 0 1 0 4.2M15.6 15.2c-.3-.9-.9-1.6-1.6-2.1" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/></svg>' +
              esc(memberLabel(r)) +
            '</span>' +
            '<span class="sepdot" aria-hidden="true"></span>' +
            '<span class="meta">' + esc(ago) + '</span>' +
            (full
              ? '<span class="go is-closed">마감</span>'
              : '<span class="go">입장' +
                '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M7.5 4.5 13 10l-5.5 5.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>' +
              '</span>') +
          '</span>' +
        '</button>';
    }).join('');

    $('#room-empty').hidden = shown.length !== 0;
    var roomEmpty = $('#room-empty');
    if (roomEmpty) {
      var rTitle = roomEmpty.querySelector('.empty-title'), rDesc = roomEmpty.querySelector('.empty-desc');
      var gLabel = filters.gender === 'M' ? '남자방' : (filters.gender === 'F' ? '여자방' : '');
      if (rooms.length === 0) {
        if (rTitle) rTitle.textContent = '아직 열린 방이 없어요';
        if (rDesc) rDesc.textContent = '첫 방을 만들어 동네 이웃과 대화를 시작해 보세요';
      } else if (gLabel) {
        if (rTitle) rTitle.textContent = '아직 ' + gLabel + '이 없어요';
        if (rDesc) rDesc.textContent = '전체 방을 보거나 첫 ' + gLabel + '을 만들어 보세요';
      } else {
        if (rTitle) rTitle.textContent = '이 조건의 방이 아직 없어요';
        if (rDesc) rDesc.textContent = '반경을 넓히거나 첫 방을 만들어 보세요';
      }
    }
    $$('.room', list).forEach(function (el) {
      el.addEventListener('click', function () { openRoom(el.getAttribute('data-room-id')); });
    });
  }

  /* ── 동네 토크 피드 ──────────────────────────────────── */
  function renderTalkList() {
    var list = $('#talk-list');
    if (!list) return;
    var a = curArea();
    var max = filters.radius === 'all' ? Infinity : Number(filters.radius);
    var shown = visibleTalks(allTalks(a.key)).filter(function (t) {
      if (t.d > max) return false;
      if (filters.tag !== '전체' && (t.tags || []).indexOf(filters.tag) === -1) return false;
      return true;
    }).sort(function (x, y) {
      if (filters.sort === 'active') {
        var diff = talkLastActivity(y) - talkLastActivity(x);
        if (diff) return diff;
      }
      return (x.d - y.d) || (y.ts - x.ts);
    });

    list.innerHTML = shown.map(function (t) {
      var cs = visibleTalkComments(t);
      var nick = talkAuthor(t);
      var mine = t.uid === 'me';
      var tGender = mine ? normGender(state.profile.gender) : normGender(t.gender);
      var tAge = mine ? (state.profile.age || null) : normAge(t.age);
      var tags = (t.tags || []).map(function (tg) {
        return '<span class="itag" data-tag="' + esc(tg) + '">#' + esc(tg) + '</span>';
      }).join('');
      return '' +
        '<article class="talk' + (mine ? ' is-mine' : '') + '" data-talk-id="' + esc(t.id) + '" tabindex="0" role="button" aria-label="' + esc(t.title || t.text) + ' 토크 열기">' +
          '<div class="talk-top">' +
            '<span class="tagrow">' + tags + '</span>' +
            (t.demo ? '<span class="badge-demo">데모</span>' : '') +
            '<span class="dist">' + esc(talkDistLabel(t)) + '</span>' +
          '</div>' +
          '<h3>' + esc(t.title || t.text) + '</h3>' +
          (t.title ? '<p class="talk-text">' + esc(t.text) + '</p>' : '') +
          '<div class="talk-foot">' +
            '<span class="hostchip' + genderClass(tGender) + '" title="' + esc(nick) + '">' +
              avatarTag(nick, mine ? state.profile.photo : null, 'avatar', true) +
              '<span class="hostchip-nick">' + esc(nick) + '</span>' +
              genderPill(tAge, tGender) +
            '</span>' +
            '<span class="sepdot" aria-hidden="true"></span>' +
            '<span class="meta">' + esc(relTime(t.ts)) + '</span>' +
            '<span class="talk-comment-pill">댓글 ' + cs.length + '</span>' +
          '</div>' +
        '</article>';
    }).join('');

    $('#talk-empty').hidden = shown.length !== 0;
    var talkEmpty = $('#talk-empty');
    if (talkEmpty) {
      var tTitle = talkEmpty.querySelector('.empty-title'), tDesc = talkEmpty.querySelector('.empty-desc');
      var totalTalks = visibleTalks(allTalks(a.key)).length;
      if (tTitle) tTitle.textContent = totalTalks === 0 ? '아직 동네 토크가 없어요' : '이 조건의 토크가 아직 없어요';
      if (tDesc) tDesc.textContent = totalTalks === 0 ? '동네 이웃에게 한 줄로 먼저 물어보세요' : '반경을 넓히거나 첫 한 줄을 남겨 보세요';
    }
    $$('.talk', list).forEach(function (el) {
      el.addEventListener('click', function () { openTalkDetail(el.getAttribute('data-talk-id')); });
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openTalkDetail(el.getAttribute('data-talk-id')); }
      });
    });
  }

  function openTalkDetail(id) {
    var t = findTalk(id);
    if (!t) return;
    currentTalk = t;
    hideTalkAlert('#talk-comment-alert');
    var input = $('#talk-comment-input');
    if (input) input.value = '';
    renderTalkDetail();
    openSheet('sheet-talk-detail');
  }

  function renderTalkDetail() {
    var t = currentTalk;
    if (!t) return;
    if (isHiddenTalk(t)) { closeSheet('sheet-talk-detail'); return; }
    var mine = t.uid === 'me';
    var nick = talkAuthor(t);
    var tags = (t.tags || []).map(function (tg) {
      return '<span class="itag" data-tag="' + esc(tg) + '">#' + esc(tg) + '</span>';
    }).join('');
    $('#talk-detail-meta').innerHTML = tags +
      '<span class="dist">' + esc(talkDistLabel(t)) + '</span>';
    $('#talk-detail-title').textContent = t.title || t.text;
    $('#talk-detail-title').classList.toggle('is-single', !t.title);
    $('#talk-detail-text').textContent = t.text;
    $('#talk-detail-text').hidden = !t.title;

    var who = $('#talk-detail-meta');
    if (who && !who.querySelector('.talk-detail-author')) {
      var a = document.createElement('span');
      a.className = 'talk-detail-author';
      who.insertBefore(a, who.firstChild);
    }
    var authorEl = who ? who.querySelector('.talk-detail-author') : null;
    var tdGender = mine ? normGender(state.profile.gender) : normGender(t.gender);
    var tdAge = mine ? (state.profile.age || null) : normAge(t.age);
    if (authorEl) {
      authorEl.className = 'talk-detail-author' + genderClass(tdGender);
      authorEl.innerHTML = avatarTag(nick, mine ? state.profile.photo : null, 'avatar', true) +
        '<b>' + esc(nick) + '</b>' + genderPill(tdAge, tdGender) + '<span class="meta">' + esc(relTime(t.ts)) + '</span>';
    }

    var cs = visibleTalkComments(t);
    $('#talk-comment-count').textContent = cs.length;
    var box = $('#talk-comments');
    if (!cs.length) {
      box.innerHTML = '<p class="talk-comments-empty">아직 댓글이 없어요 · 첫 댓글을 남겨 보세요</p>';
    } else {
      box.innerHTML = cs.map(function (c) {
        var cMine = c.uid === 'me';
        var cNick = cMine ? state.profile.nick : c.nick;
        var cGender = cMine ? normGender(state.profile.gender) : normGender(c.gender);
        var cAge = cMine ? (state.profile.age || null) : normAge(c.age);
        return '' +
          '<div class="talk-comment' + (cMine ? ' is-mine' : '') + '">' +
            avatarTag(cNick, cMine ? state.profile.photo : null, 'avatar', true) +
            '<div class="talk-comment-body">' +
              '<div class="talk-comment-meta">' +
                '<b>' + esc(cNick) + '</b>' + genderPill(cAge, cGender) +
                (c.demo ? '<span class="msg-demo">데모</span>' : '') +
                '<span class="msg-time">' + esc(relTime(c.ts)) + '</span>' +
                '<button class="talk-comment-more" type="button" data-caction="' + esc(c.id) + '" aria-label="' + esc(cNick) + ' 댓글 관리">⋯</button>' +
              '</div>' +
              '<p>' + esc(c.text) + '</p>' +
            '</div>' +
          '</div>';
      }).join('');
    }
    $$('#talk-comments [data-caction]').forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        var cid = b.getAttribute('data-caction');
        var hit = cs.filter(function (x) { return x.id === cid; })[0];
        if (hit) openTalkActionSheet(t, hit);
      });
    });

    var linked = (state.talkRooms[t.id] || t.roomId) && findRoom(state.talkRooms[t.id] || t.roomId);
    $('#btn-talk-to-room').textContent = linked ? '대화방 다시 열기' : '이 주제로 대화방 열기';
    $('#talk-detail-roomnote').textContent = linked
      ? '이 토크로 연 대화방이 있어요 · 누르면 바로 들어가요'
      : '댓글로 이어가거나, 이 주제로 대화방을 바로 열 수 있어요';
  }

  function submitTalkComment() {
    if (!currentTalk) return;
    if (needsSignup('댓글을 남기려면 가입해 주세요')) return;
    var input = $('#talk-comment-input');
    var text = input.value.trim();
    if (!text) { toast('댓글 내용을 입력해 주세요'); return; }
    if (bannedWordIn(text)) {
      showAlert('#talk-comment-alert', '사용할 수 없는 표현이 들어 있어 등록할 수 없어요');
      return;
    }
    var hit = detectScam(text);
    if (hit) {
      showAlert('#talk-comment-alert', '사기·외부 유도 표현이 감지돼 댓글을 막았어요 · “' + hit + '” — 선입금·외부 메신저 유도는 사기 위험');
      toast('사기·외부 유도 표현이 감지돼 댓글을 막았어요');
      return;
    }
    hideTalkAlert('#talk-comment-alert');
    var t = currentTalk;
    if (SERVER.on && t._source === 'server') {
      api('POST', '/api/talks/' + encodeURIComponent(t.id) + '/comments', { text: text.slice(0, 120) }).then(function (d) {
        if (d && d.comment) {
          if (!Array.isArray(t.comments)) t.comments = [];
          if (!t.comments.some(function (c) { return c.id === d.comment.id; })) t.comments.push(d.comment);
        }
        input.value = '';
        renderTalkDetail();
        renderTalkList();
        toast('댓글을 남겼어요');
      }).catch(function (e) {
        if (e.data && e.data.error === 'scam_suspected') { showAlert('#talk-comment-alert', '사기·외부 유도 표현이 감지돼 댓글을 막았어요 · “' + (e.data.label || '') + '”'); toast('사기·외부 유도 표현이 감지돼 댓글을 막았어요'); }
        else if (e.data && e.data.error === 'banned_word') showAlert('#talk-comment-alert', '사용할 수 없는 표현이 들어 있어 등록할 수 없어요');
        else toast('댓글을 남기지 못했어요');
      });
      return;
    }
    if (!state.talkComments[t.id]) state.talkComments[t.id] = [];
    state.talkComments[t.id].push({
      id: uid('tc'), uid: 'me', nick: state.profile.nick,
      text: text.slice(0, 120), ts: Date.now()
    });
    save();
    input.value = '';
    renderTalkDetail();
    renderTalkList();
    toast('댓글을 남겼어요');
  }

  function talkToRoom() {
    var t = currentTalk;
    if (!t) return;
    if (needsSignup(ROOM_LOGIN_MSG)) return;
    var linkedId = state.talkRooms[t.id] || t.roomId;
    var existing = linkedId ? findRoom(linkedId) : null;
    if (existing) {
      closeSheet('sheet-talk-detail');
      openRoom(existing.id);
      return;
    }
    if (SERVER.on && t._source === 'server') {
      api('POST', '/api/talks/' + encodeURIComponent(t.id) + '/room', {}).then(function (d) {
        if (!d || !d.room) return;
        mergeServerRoom(d.room);
        state.talkRooms[t.id] = d.room.id;
        t.roomId = d.room.id;
        state.joined[d.room.id] = Date.now();
        closeSheet('sheet-talk-detail');
        renderHome();
        renderJoined();
        toast('토크 주제로 대화방을 열었어요');
        applyCreateRoomReward(d && d.reward);
        openRoom(d.room.id);
      }).catch(function (e) {
        if (e && (e.status === 401 || e.status === 409)) { closeSheet('sheet-talk-detail'); needsSignup(ROOM_LOGIN_MSG); return; }
        toast('대화방을 열지 못했어요');
      });
      return;
    }
    var a = areaByKey(t.areaKey || state.areaKey);
    var cat = tagToCat((t.tags || [])[0]);
    var room = {
      id: 'r' + Date.now().toString(36),
      areaKey: a.key,
      cat: cat,
      title: (t.title || t.text).slice(0, 30),
      intro: t.text.slice(0, 60),
      radius: 3000,
      d: t.d || 0,
      dong: t.dong || a.dong,
      members: 1,
      maxMembers: null,
      tags: (t.tags || []).slice(),
      demo: false,
      ownerMe: true,
      host: { uid: 'me', nick: state.profile.nick, photo: state.profile.photo, age: state.profile.age, gender: state.profile.gender, bio: state.profile.bio, tags: state.profile.tags },
      created: Date.now(),
      fromTalk: t.id
    };
    state.rooms.push(room);
    state.talkRooms[t.id] = room.id;
    state.joined[room.id] = Date.now();
    save();
    closeSheet('sheet-talk-detail');
    renderHome();
    renderJoined();
    toast('토크 주제로 대화방을 열었어요');
    openRoom(room.id);
  }

  /* ── 동네 토크 쓰기 ──────────────────────────────────── */
  var talkTags = [];
  var pendingTags = [];   // 시작하기(회원가입)에서 고른 관심사 태그
  var createTags = [];    // 방 만들기에서 고른 관심사 태그

  function syncTalkTagChips() {
    var box = $('#talk-tags');
    if (box) box.innerHTML = tagChipsHtml(talkTags, 'data-ttag');
  }
  function openTalkSheet() {
    if (needsSignup('동네 토크를 쓰려면 가입해 주세요')) return;
    $('#talk-title-input').value = '';
    $('#talk-input').value = '';
    talkTags = (state.profile.tags || []).slice(0, 1);
    syncTalkTagChips();
    hideTalkAlert('#talk-safety-alert');
    openSheet('sheet-talk');
    setTimeout(function () { $('#talk-input').focus({ preventScroll: true }); }, 220);
  }
  function submitTalk() {
    if (needsSignup('동네 토크를 올리려면 가입해 주세요')) return;
    var title = $('#talk-title-input').value.trim();
    var text = $('#talk-input').value.trim();
    if (!text) { toast('한 줄 내용을 입력해 주세요'); return; }
    if (talkTags.length === 0) { toast('관심사 태그를 하나 이상 골라 주세요'); return; }
    var joined = title + ' ' + text;
    if (bannedWordIn(joined)) {
      showAlert('#talk-safety-alert', '사용할 수 없는 표현이 들어 있어 올릴 수 없어요');
      return;
    }
    var hit = detectScam(joined);
    if (hit) {
      showAlert('#talk-safety-alert', '사기·외부 유도 표현이 감지돼 올리지 못했어요 · “' + hit + '” — 선입금·외부 메신저 유도는 사기 위험');
      toast('사기·외부 유도 표현이 감지돼 토크를 막았어요');
      return;
    }
    hideTalkAlert('#talk-safety-alert');
    var a = curArea();
    if (SERVER.on) {
      var talkPayload = { areaKey: a.key, title: title.slice(0, 40), text: text.slice(0, 160), tags: talkTags.slice(), dong: a.dong };
      var gpt = gpsBody();
      for (var tgk in gpt) if (Object.prototype.hasOwnProperty.call(gpt, tgk)) talkPayload[tgk] = gpt[tgk];
      api('POST', '/api/talks', talkPayload).then(function (d) {
        if (d && d.talk) { d.talk._source = 'server'; state.talks.unshift(d.talk); }
        if (filters.tag !== '전체' && talkTags.indexOf(filters.tag) === -1) filters.tag = '전체';
        syncFilterChips();
        closeSheet('sheet-talk');
        renderHome();
        toast('동네 토크에 올렸어요');
      }).catch(function (e) {
        if (e.data && e.data.error === 'scam_suspected') { showAlert('#talk-safety-alert', '사기·외부 유도 표현이 감지돼 올리지 못했어요 · “' + (e.data.label || '') + '” — 선입금·외부 메신저 유도는 사기 위험'); toast('사기·외부 유도 표현이 감지돼 토크를 막았어요'); }
        else if (e.data && e.data.error === 'banned_word') showAlert('#talk-safety-alert', '사용할 수 없는 표현이 들어 있어 올릴 수 없어요');
        else toast('토크를 올리지 못했어요');
      });
      return;
    }
    var t = {
      id: 'tk' + Date.now().toString(36),
      areaKey: a.key,
      title: title.slice(0, 40),
      text: text.slice(0, 160),
      tags: talkTags.slice(),
      dong: a.dong,
      d: 0,
      ts: Date.now(),
      uid: 'me',
      nick: state.profile.nick,
      age: state.profile.age,
      gender: state.profile.gender,
      bio: state.profile.bio,
      demo: false
    };
    state.talks.unshift(t);
    if (filters.tag !== '전체' && t.tags.indexOf(filters.tag) === -1) filters.tag = '전체';
    save();
    syncFilterChips();
    closeSheet('sheet-talk');
    renderHome();
    toast('동네 토크에 올렸어요');
  }

  /* ── 안전 경고 표시 ─────────────────────────────────── */
  function showAlert(sel, msg) {
    var el = $(sel);
    if (!el) return;
    el.hidden = false;
    el.innerHTML = '<span class="safety-alert-ic" aria-hidden="true">!</span><span>' + esc(msg) + '</span>';
  }
  function hideTalkAlert(sel) {
    var el = $(sel);
    if (el) el.hidden = true;
  }
  function showRoomSafetyAlert(label) {
    showAlert('#room-safety-alert', '사기 의심 표현이 감지돼 전송을 막았어요 · “' + label + '” — 선입금·계좌 이체·외부 메신저(텔레그램·라인·카톡) 유도는 사기 위험이에요.');
  }
  function hideRoomSafetyAlert() {
    var el = $('#room-safety-alert');
    if (el) el.hidden = true;
  }

  /* ── 내 채팅 ──────────────────────────────────────────── */
  function renderJoined() {
    var ids = Object.keys(state.joined).sort(function (a, b) { return state.joined[b] - state.joined[a]; });
    var rows = [];
    ids.forEach(function (id) {
      var r = findRoom(id);
      if (r) rows.push(r);
    });
    var box = $('#joined-list');
    box.innerHTML = rows.map(function (r) {
      var msgs = visibleMessages(r);
      var last = msgs[msgs.length - 1];
      var host = hostOf(r);
      var un = unreadOf(r.id);
      return '' +
        '<button class="joined' + genderClass(host.gender) + '" type="button" data-room-id="' + esc(r.id) + '">' +
          avatarTag(host.nick, host.photo, 'avatar', true) +
          '<span class="joined-main">' +
            '<span class="joined-title-row"><span class="joined-title">' + esc(r.title) + '</span>' + genderPill(host.age, host.gender) + '</span>' +
            '<span class="joined-sub">' + esc((last ? (messagePreview(last) || r.intro || '대화를 시작해 보세요') : (r.intro || '대화를 시작해 보세요')).slice(0, 40)) + ' · ' + esc(relTime(last ? last.ts : (state.joined[r.id] || Date.now()))) + '</span>' +
          '</span>' +
          (un ? '<span class="unread-count joined-unread" data-unread-room="' + esc(r.id) + '" aria-label="읽지 않은 메시지 ' + un + '개">' + (un > 99 ? '99+' : un) + '</span>' : '') +
          '<span class="joined-go" aria-hidden="true"><svg viewBox="0 0 20 20"><path d="M7.5 4.5 13 10l-5.5 5.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg></span>' +
        '</button>';
    }).join('');
    $('#joined-empty').hidden = rows.length !== 0;
    $$('.joined', box).forEach(function (el) {
      el.addEventListener('click', function () { openRoom(el.getAttribute('data-room-id')); });
    });
    var dot = $('#chat-dot');
    if (dot) dot.hidden = rows.length === 0;
    renderUnreadBadges();
    renderReceivedInvites();
  }

  /* ── 받은 초대 · 동네톡 이웃 초대 ─────────────────────── */
  function loadReceivedInvites() {
    if (!SERVER.on || !SERVER.user || isGuest()) { receivedInvites = []; renderReceivedInvites(); return; }
    api('GET', '/api/invites').then(function (d) {
      receivedInvites = (d && d.invites) || [];
      renderReceivedInvites();
    }).catch(function () {});
  }
  function renderReceivedInvites() {
    var list = $('#received-invite-list');
    var sec = $('#received-invites');
    if (!list || !sec) return;
    var items = (receivedInvites || []).slice().sort(function (a, b) { return (b.createdAt || 0) - (a.createdAt || 0); });
    sec.hidden = items.length === 0;
    var cnt = $('#received-invite-count');
    if (cnt) cnt.textContent = String(items.length);
    var badge = $('#invite-badge');
    if (badge) { badge.hidden = items.length === 0; badge.textContent = items.length > 9 ? '9+' : String(items.length); }
    list.innerHTML = items.map(function (inv) {
      var meta = [inv.areaName || inv.dong || '우리 동네', inv.members ? inv.members + '명 참여 중' : '', relTime(inv.createdAt || Date.now())].filter(Boolean).join(' · ');
      return '<div class="invite-card" data-invite-id="' + esc(inv.id) + '">' +
        '<div class="invite-card-top">' +
          avatarTag(inv.fromNick || '이웃', inv.fromPhoto, 'avatar', true) +
          '<div class="invite-card-main">' +
            '<div class="invite-card-title">' + esc(inv.roomTitle || '채팅방') + '</div>' +
            '<div class="invite-card-sub">' + esc(inv.fromNick || '이웃') + '님의 초대 · ' + esc(meta) + '</div>' +
          '</div>' +
        '</div>' +
        '<div class="invite-card-actions">' +
          '<button class="btn-solid sm" type="button" data-invite-accept="' + esc(inv.id) + '">입장하기</button>' +
          '<button class="btn-line sm" type="button" data-invite-dismiss="' + esc(inv.id) + '">거절</button>' +
        '</div>' +
      '</div>';
    }).join('');
    $$('#received-invite-list [data-invite-accept]').forEach(function (b) {
      b.addEventListener('click', function () { respondInvite(b.getAttribute('data-invite-accept'), 'accept', b); });
    });
    $$('#received-invite-list [data-invite-dismiss]').forEach(function (b) {
      b.addEventListener('click', function () { respondInvite(b.getAttribute('data-invite-dismiss'), 'dismiss', b); });
    });
  }
  function respondInvite(inviteId, action, btn) {
    if (btn) btn.disabled = true;
    api('POST', '/api/invites/' + encodeURIComponent(inviteId) + '/respond', { action: action }).then(function (d) {
      receivedInvites = receivedInvites.filter(function (x) { return x.id !== inviteId; });
      if (action === 'dismiss') { renderReceivedInvites(); toast('초대를 거절했어요'); return; }
      var room = d && d.room;
      if (!room) { renderReceivedInvites(); toast('방 정보를 불러오지 못했어요'); return; }
      if (room.areaKey && room.areaKey !== state.areaKey) { switchAreaLocal(room.areaKey); serverAreaChanged(room.areaKey); }
      mergeServerRoom(room);
      state.joined[room.id] = Date.now();
      save();
      renderReceivedInvites();
      renderHome();
      renderJoined();
      if (d.entry) applyEntryResult(d.entry);
      openRoom(room.id);
      var chargedNote = (d.entry && d.entry.charged) ? ' · -' + fmtPointNumber(d.entry.cost) + 'P (잔액 ' + fmtPointNumber(d.entry.points) + 'P)' : '';
      toast('「' + room.title + '」 방에 입장했어요' + chargedNote);
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      var code = e && e.data && e.data.error;
      if (e && e.status === 402) handleInsufficientPoints(e.data || {});
      else if (code === 'room_full') toast('정원이 찬 방이에요');
      else if (code === 'room_unavailable') {
        receivedInvites = receivedInvites.filter(function (x) { return x.id !== inviteId; });
        renderReceivedInvites();
        toast('지금은 입장할 수 없는 방이에요');
      } else if (code === 'already_responded') {
        receivedInvites = receivedInvites.filter(function (x) { return x.id !== inviteId; });
        renderReceivedInvites();
      } else toast('초대를 처리하지 못했어요 · 잠시 후 다시 시도해 주세요');
    });
  }
  /* 현장용 QR — 외부 서버 없이 브라우저 안에서 바로 생성 (qr.js · 바이트 모드/오류정정 M) */
  function renderInviteQr(text) {
    var canvas = $('#invite-qr');
    if (!canvas) return;
    try {
      if (!window.QRCode || typeof window.QRCode.get !== 'function') return;
      var qr = window.QRCode.get(String(text || ''));
      var quiet = 4;
      var dim = qr.size + quiet * 2;
      var scale = 4;
      canvas.hidden = false;
      canvas.width = dim * scale;
      canvas.height = dim * scale;
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.fillStyle = '#111827';
      for (var r = 0; r < qr.size; r++) {
        for (var c = 0; c < qr.size; c++) {
          if (qr.modules[r][c]) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
        }
      }
      canvas.setAttribute('data-qr-version', String(qr.version));
      canvas.setAttribute('data-qr-size', String(qr.size));
    } catch (e) {
      canvas.hidden = true;
    }
  }
  function renderInvitableUsers() {
    var list = $('#invite-user-list');
    var empty = $('#invite-user-empty');
    if (!list || !empty) return;
    if (inviteListError) {
      list.innerHTML = '';
      empty.textContent = inviteListError;
      empty.hidden = false;
      return;
    }
    if (!inviteUsers.length) {
      list.innerHTML = '';
      empty.textContent = inviteUsersQuery ? ('“' + inviteUsersQuery + '” 닉네임의 이웃이 없어요') : INVITE_EMPTY_DEFAULT;
      empty.hidden = false;
      return;
    }
    empty.hidden = true;
    list.innerHTML = inviteUsers.map(function (u) {
      var sub = (u.areaName ? u.areaName + ' · ' : '') + (u.relation === 'talked' ? '최근 대화한 이웃' : '같은 생활권 이웃');
      return '<div class="invite-user-row" data-uid="' + esc(u.id) + '">' +
        avatarTag(u.nick, u.avatar, 'avatar', true) +
        '<span class="invite-user-main"><span class="invite-user-nick">' + esc(u.nick) + '</span>' +
        '<span class="invite-user-sub">' + esc(sub) + '</span></span>' +
        '<button class="invite-user-btn' + (u.invited ? ' is-invited' : '') + '" type="button" data-invite-uid="' + esc(u.id) + '"' + (u.invited ? ' disabled' : '') + '>' + (u.invited ? '초대함' : '초대') + '</button>' +
      '</div>';
    }).join('');
    $$('#invite-user-list [data-invite-uid]').forEach(function (b) {
      b.addEventListener('click', function () {
        if (b.disabled) return;
        sendRoomInvite(inviteSheetRoom ? inviteSheetRoom.id : '', b.getAttribute('data-invite-uid'), b);
      });
    });
  }
  function loadInvitableUsers(roomId, q) {
    if (!SERVER.on || isGuest() || !roomId) return;
    var seq = ++inviteSearchSeq;
    inviteListError = '';
    var path = '/api/rooms/' + encodeURIComponent(roomId) + '/invitable-users' + (q ? ('?q=' + encodeURIComponent(q)) : '');
    api('GET', path).then(function (d) {
      if (seq !== inviteSearchSeq) return;
      inviteUsers = (d && d.users) || [];
      inviteUsersQuery = q || '';
      renderInvitableUsers();
    }).catch(function (e) {
      if (seq !== inviteSearchSeq) return;
      inviteUsers = [];
      inviteUsersQuery = q || '';
      inviteListError = (e && e.status === 403) ? '방 참여자만 이웃을 초대할 수 있어요' : '이웃 목록을 불러오지 못했어요 · 잠시 후 다시 시도해 주세요';
      renderInvitableUsers();
    });
  }
  function sendRoomInvite(roomId, uid, btn) {
    var u = inviteUsers.filter(function (x) { return x.id === uid; })[0];
    if (btn) btn.disabled = true;
    api('POST', '/api/rooms/' + encodeURIComponent(roomId) + '/invites', { toUserId: uid }).then(function (d) {
      if (u) u.invited = true;
      if (btn) { btn.textContent = '초대함'; btn.classList.add('is-invited'); btn.disabled = true; }
      toast((u ? '「' + u.nick + '」님' : '이웃') + (d && d.duplicate ? '에게 이미 초대했어요' : '에게 초대를 보냈어요'));
    }).catch(function (e) {
      if (btn) btn.disabled = false;
      var code = e && e.data && e.data.error;
      if (code === 'already_member') toast('이미 이 방에 참여 중인 이웃이에요');
      else if (code === 'blocked') toast('차단 관계라 초대할 수 없어요');
      else if (code === 'room_full') toast('정원이 찬 방이에요');
      else if (e && e.status === 403) toast('방 참여자만 이웃을 초대할 수 있어요');
      else toast('초대를 보내지 못했어요 · 잠시 후 다시 시도해 주세요');
    });
  }
  function openInviteSheet(roomOverride) {
    var room = roomOverride || currentRoom;
    if (!room) return;
    inviteSheetRoom = room;
    var a = room.areaKey ? areaByKey(room.areaKey) : curArea();
    var areaName = areaFullLabel(a);
    $('#invite-title').textContent = IS_TOSS_MINIAPP ? '이웃 초대하기' : '방 초대하기';
    $('#invite-sub').textContent = IS_TOSS_MINIAPP ? '동네톡 이웃을 방에 초대해요' : '방 공유·초대 링크·현장용 QR로 이웃을 바로 불러요';
    $('#invite-room-title').textContent = room.title;
    $('#invite-room-meta').textContent = (areaName || room.dong || '우리 동네') + ' · ' + memberLabel(room);
    var av = $('#invite-room-avatar');
    if (av) av.textContent = initial(room.title);
    var ext = $('#invite-external');
    var smsEl = $('#invite-sms');
    if (IS_TOSS_MINIAPP) {
      if (ext) ext.hidden = true;
      var urlEl = $('#invite-url');
      if (urlEl) urlEl.textContent = '';
      if (smsEl) smsEl.removeAttribute('href');
      var cv = $('#invite-qr');
      if (cv) { try { cv.getContext('2d').clearRect(0, 0, cv.width, cv.height); } catch (e) {} }
    } else {
      if (ext) ext.hidden = false;
      var info = inviteInfo(room);
      var uEl = $('#invite-url');
      if (uEl) uEl.textContent = info.url;
      if (smsEl) smsEl.href = inviteSmsHref(info);
      renderInviteQr(info.url);
    }
    var guest = isGuest();
    var note = $('#invite-guest-note'), srow = $('#invite-search-row'), list = $('#invite-user-list'), empty = $('#invite-user-empty');
    if (guest) {
      if (note) note.hidden = false;
      if (srow) srow.hidden = true;
      if (list) list.innerHTML = '';
      if (empty) empty.hidden = true;
    } else {
      if (note) note.hidden = true;
      if (srow) srow.hidden = false;
      var inp = $('#invite-user-search');
      if (inp) inp.value = '';
      inviteUsers = [];
      inviteUsersQuery = '';
      inviteListError = '';
      if (empty) empty.hidden = true;
      if (list) list.innerHTML = '<p class="invite-user-empty">이웃 목록을 불러오는 중이에요…</p>';
      loadInvitableUsers(room.id, '');
    }
    openSheet('sheet-room-invite');
  }

  /* ── Google 로그인 (관리자 설정 즉시 반영) ─────────────── */
  function googleConfig() {
    var c = state.authConfig || {};
    return {
      enabled: c.enabled === true,
      clientId: typeof c.clientId === 'string' ? c.clientId.trim() : ''
    };
  }
  function googleLoginAvailable() {
    var c = googleConfig();
    return c.enabled && !!c.clientId;
  }

  function renderGoogleUi() {
    var on = googleLoginAvailable();
    // 토스 미니앱·구글 미설정 서버에서는 구글 로그인 UI 자체를 숨긴다 (타사 로그인 금지 정책)
    var hideGoogle = IS_TOSS_MINIAPP || (SERVER.on && !on);
    var welcomeBox = $('#welcome-google-box');
    var welcomeBtn = $('#welcome-google-btn');
    var welcomeOff = $('#welcome-google-off');
    var welcomeDivider = $('#welcome-google-divider');
    var profileBtn = $('#profile-google-btn');
    var profileOff = $('#profile-google-off');
    var profileDesc = $('#profile-google-desc');
    var profileCard = $('#profile-google-card');
    if (welcomeBox) welcomeBox.hidden = hideGoogle;
    if (profileCard) profileCard.hidden = hideGoogle;
    if (welcomeBtn) welcomeBtn.hidden = !on || hideGoogle;
    if (welcomeOff) welcomeOff.hidden = on || hideGoogle;
    if (welcomeDivider) welcomeDivider.hidden = !on || hideGoogle;
    if (profileBtn) profileBtn.hidden = !on || hideGoogle;
    if (profileOff) profileOff.hidden = on || hideGoogle;
    if (profileDesc) {
      profileDesc.textContent = SERVER.on
        ? (on ? 'Google 계정으로 로그인해요 · 계정 정보는 홈서버에만 저장돼요.' : '')
        : (on ? 'Google 계정으로 계속할 수 있어요. 지금은 데모 체험 계정으로 연결돼요.' : '');
    }

    var connected = !!(state.profile && state.profile.google && state.profile.google.email);
    var box = $('#profile-google-state');
    var email = $('#profile-google-email');
    var disc = $('#profile-google-disconnect');
    if (box) box.hidden = hideGoogle || !(on && connected);
    if (box && SERVER.on) { var gb = box.querySelector('b'); if (gb) gb.textContent = 'Google 계정 연결됨'; }
    if (email) email.textContent = connected ? state.profile.google.email : '';
    if (disc) disc.hidden = hideGoogle || !(on && connected);

    // 토스 미니앱: 자체 닉네임 가입 버튼은 숨기고 토스 사용자 확인 버튼만 보여준다
    var tossBox = $('#welcome-toss-box');
    if (tossBox) tossBox.hidden = !IS_TOSS_MINIAPP;
    var doneBtn = $('#btn-welcome-done');
    if (doneBtn) doneBtn.hidden = IS_TOSS_MINIAPP;

    var gSheet = document.getElementById('sheet-google');
    if ((!on || IS_TOSS_MINIAPP) && gSheet && !gSheet.hidden) closeSheet('sheet-google');
  }

  function openGoogleSheet(source) {
    if (!googleLoginAvailable()) {
      toast('관리자 페이지에서 구글 로그인 키를 설정하면 사용할 수 있어요');
      renderGoogleUi();
      return;
    }
    if (SERVER.on) { location.href = '/api/auth/google'; return; }
    openSheet('sheet-google');
  }

  function connectDemoGoogle() {
    if (SERVER.on) { location.href = '/api/auth/google'; return; }
    var fromWelcome = !!document.querySelector('#sheet-welcome:not([hidden])');
    state.profile.google = {
      email: 'demo.user@example.com',
      name: '구글이웃',
      at: Date.now(),
      demo: true
    };
    if (!state.profile.onboarded || !state.profile.nick || state.profile.nick === '동네주민') {
      state.profile.nick = '구글이웃';
      state.profile.onboarded = true;
    }
    if (!save()) return;
    closeSheet('sheet-google');
    if (fromWelcome) closeSheet('sheet-welcome');
    refreshProfileViews();
    toast('Google 계정으로 연결했어요 · 데모 체험 계정이에요');
  }

  function disconnectGoogle() {
    if (SERVER.on) {
      askConfirm({
        title: '로그아웃할까요?',
        desc: '홈서버에 남은 대화와 기록은 그대로 유지되고, 이 기기에서는 로그아웃돼요.',
        yes: '로그아웃'
      }).then(function (ok) {
        if (!ok) return;
        api('POST', '/api/auth/logout', {}).catch(function () {}).then(function () {
          saveSessionToken('');
          if (IS_TOSS_MINIAPP || API_BASE !== '') location.reload();
          else location.href = '/';
        });
      });
      return;
    }
    askConfirm({
      title: 'Google 계정 연결을 해제할까요?',
      desc: '이 기기에 저장된 데모 Google 연결 정보만 지워져요. 닉네임과 대화 기록은 그대로 남아요.',
      yes: '연결 해제'
    }).then(function (ok) {
      if (!ok) return;
      state.profile.google = null;
      save();
      renderProfile();
      toast('Google 계정 연결을 해제했어요');
    });
  }

  /* ── 내 정보 ──────────────────────────────────────────── */
  /* ═══════════════════════════════════════════════════════════════
     포인트 · 과금 ON 일 때만 동작하는 UI
     · paymentEnabled === false : 배지·시트·출석·충전·안내 토스트를 모두 숨긴다
       (사용자에게는 지금과 똑같은 무료 동네톡)
     · paymentEnabled === true  : 잔액 배지, 출석체크, 방 만들기 보상,
       방 입장 차감/잔액 부족 안내, 토스 충전(키 준비 시)을 보여 준다
     ═══════════════════════════════════════════════════════════════ */
  var POINT_TYPE_META = {
    charge: { label: '충전' }, room_entry: { label: '방 입장' }, checkin: { label: '출석체크' },
    create_room: { label: '방 만들기 보상' }, signup: { label: '가입 축하' }, admin: { label: '운영자 조정' }, refund: { label: '환불' }
  };
  function pointsActive() {
    return !!(SERVER.on && !isGuest() && POINTS.data && POINTS.data.paymentEnabled === true);
  }
  function fmtPointNumber(n) {
    var v = Number(n || 0);
    if (!isFinite(v)) v = 0;
    try { return v.toLocaleString('ko-KR'); } catch (e) { return String(v); }
  }
  function loadPoints() {
    if (!SERVER.on || isGuest()) {
      POINTS.data = null; POINTS.ledger = []; POINTS.loadedLedger = false;
      renderPointsUi();
      return Promise.resolve(null);
    }
    return api('GET', '/api/points/me').then(function (d) {
      POINTS.data = d || null;
      renderPointsUi();
      return POINTS.data;
    }).catch(function () { return null; });
  }
  function loadPointsLedger() {
    if (!pointsActive()) { POINTS.ledger = []; return Promise.resolve([]); }
    return api('GET', '/api/points/ledger?limit=30').then(function (d) {
      POINTS.ledger = (d && d.ledger) || [];
      POINTS.loadedLedger = true;
      renderPointsSheet();
      return POINTS.ledger;
    }).catch(function () { POINTS.loadedLedger = true; return []; });
  }
  function renderPointsUi() {
    var on = pointsActive();
    var badge = $('#points-badge');
    if (badge) {
      badge.hidden = !on;
      if (on) { var numEl = $('#points-badge-num'); if (numEl) numEl.textContent = fmtPointNumber(POINTS.data.points); }
    }
    var card = $('#profile-points-card');
    if (card) {
      card.hidden = !on;
      if (on) { var bal = $('#profile-points-balance'); if (bal) bal.textContent = fmtPointNumber(POINTS.data.points); }
    }
    if (!on) {
      var wrap = document.getElementById('sheet-points');
      if (wrap && !wrap.hidden) closeSheet('sheet-points');
      return;
    }
    var sp = document.getElementById('sheet-points');
    if (sp && !sp.hidden) renderPointsSheet();
  }
  function renderPointsSheet() {
    if (!pointsActive()) return;
    var d = POINTS.data;
    var bal = $('#points-balance');
    if (bal) bal.textContent = fmtPointNumber(d.points);
    var note = $('#points-policy-note');
    if (note) {
      note.textContent = d.entryCostPoints > 0
        ? '새 방에 입장할 때 ' + fmtPointNumber(d.entryCostPoints) + 'P가 차감돼요 · 같은 방에 머무는 동안과 다시 들어오기는 무료'
        : '지금은 방 입장 차감 포인트가 0P예요 · 무료로 입장할 수 있어요';
    }
    var ckBox = $('#points-checkin-box');
    var ckBtn = $('#points-checkin-btn');
    var showCk = !!(d.checkinEnabled && d.checkinRewardPoints > 0);
    if (ckBox) ckBox.hidden = !showCk;
    if (ckBtn && showCk) {
      if (d.checkedInToday) { ckBtn.disabled = true; ckBtn.textContent = '오늘 출석 완료 ✓'; ckBtn.classList.add('is-done'); }
      else { ckBtn.disabled = POINTS.busy; ckBtn.textContent = '출석체크 +' + fmtPointNumber(d.checkinRewardPoints) + 'P'; ckBtn.classList.remove('is-done'); }
      var desc = $('#points-checkin-desc');
      if (desc) desc.textContent = '하루 한 번 · 자정(KST) 기준 · 매일 ' + fmtPointNumber(d.checkinRewardPoints) + 'P';
    }
    var chBox = $('#points-charge-box');
    var showCharge = !!(d.paymentEnabled && d.tossReady);
    if (chBox) chBox.hidden = !showCharge;
    if (showCharge) {
      var rate = $('#points-charge-rate');
      if (rate) rate.textContent = '1원 = ' + fmtPointNumber(d.pointsPerKrw) + 'P';
      var hint = $('#points-charge-hint');
      if (hint) hint.textContent = '결제한 금액만큼 포인트가 바로 입금돼요 (' + (d.tossMode === 'live' ? '실결제' : '테스트 결제') + ')';
      var amtEl = $('#points-charge-amount');
      var cur = amtEl ? Number(amtEl.value) || 0 : 0;
      $$('#points-charge-chips .chip').forEach(function (c) { c.classList.toggle('is-on', Number(c.getAttribute('data-pay-amount')) === cur); });
    }
    var list = $('#points-ledger-list');
    if (list) {
      if (!POINTS.loadedLedger) list.innerHTML = '<p class="points-empty">불러오는 중…</p>';
      else if (!POINTS.ledger.length) list.innerHTML = '<p class="points-empty">아직 포인트 내역이 없어요</p>';
      else list.innerHTML = POINTS.ledger.map(function (row) {
        var meta = POINT_TYPE_META[row.type] || { label: row.type };
        var plus = row.delta > 0;
        return '<div class="points-row">' +
          '<span class="points-row-main"><b>' + esc(row.reason || meta.label) + '</b>' +
          '<small>' + esc(meta.label) + ' · ' + esc(relTime(row.createdAt)) + '</small></span>' +
          '<span class="points-row-amt' + (plus ? ' is-plus' : '') + '">' + (plus ? '+' : '') + fmtPointNumber(row.delta) + 'P</span>' +
          '<span class="points-row-bal">잔액 ' + fmtPointNumber(row.balanceAfter) + 'P</span>' +
        '</div>';
      }).join('');
    }
  }
  function openPointsSheet() {
    if (!pointsActive()) return;
    POINTS.loadedLedger = false;
    renderPointsSheet();
    openSheet('sheet-points');
    loadPointsLedger();
  }
  function doPointsCheckin() {
    if (!pointsActive() || POINTS.busy) return;
    POINTS.busy = true;
    renderPointsSheet();
    api('POST', '/api/points/checkin', {}).then(function (d) {
      POINTS.busy = false;
      if (POINTS.data) { POINTS.data.points = d.points; POINTS.data.checkedInToday = true; }
      renderPointsUi();
      toast('출석체크 완료 · +' + fmtPointNumber(d.awarded) + 'P');
      loadPointsLedger();
    }).catch(function (e) {
      POINTS.busy = false;
      var code = e && e.data && e.data.error;
      if (code === 'already_checked_in') { if (POINTS.data) POINTS.data.checkedInToday = true; renderPointsUi(); toast('오늘은 이미 출석체크했어요'); }
      else if (e && e.status === 403) { loadPoints(); }
      else toast('출석체크에 실패했어요 · 잠시 후 다시 시도해 주세요');
      renderPointsSheet();
    });
  }
  /* Toss Payments 웹 SDK (충전 버튼을 눌렀을 때만 내려받는다) */
  var tossSdkPromise = null;
  function loadTossSdk() {
    if (window.TossPayments) return Promise.resolve(window.TossPayments);
    if (tossSdkPromise) return tossSdkPromise;
    tossSdkPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://js.tosspayments.com/v2/standard';
      s.async = true;
      s.onload = function () { if (window.TossPayments) resolve(window.TossPayments); else reject(new Error('sdk_missing')); };
      s.onerror = function () { reject(new Error('sdk_load_failed')); };
      document.head.appendChild(s);
      setTimeout(function () { if (!window.TossPayments) reject(new Error('sdk_timeout')); }, 8000);
    });
    return tossSdkPromise;
  }
  function startPointsCharge() {
    if (!pointsActive() || !POINTS.data || !POINTS.data.tossReady || POINTS.busy) return;
    var amtEl = $('#points-charge-amount');
    var amount = Number(amtEl ? amtEl.value : 0);
    if (!isFinite(amount) || Math.round(amount) !== amount || amount < 100) {
      toast('충전 금액은 100원 이상 입력해 주세요');
      if (amtEl) amtEl.focus();
      return;
    }
    POINTS.busy = true;
    var btn = $('#points-charge-btn');
    if (btn) btn.disabled = true;
    api('POST', '/api/points/charge/prepare', { amount: amount }).then(function (d) {
      return loadTossSdk().then(function (TossPayments) {
        var base = location.origin + location.pathname;
        var tp = new TossPayments(d.clientKey);
        return tp.requestPayment({
          method: '카드', amount: d.amount, orderId: d.orderId,
          orderName: d.orderName || ('동네톡 포인트 ' + d.points + 'P'),
          successUrl: base + '?pay=success', failUrl: base + '?pay=fail'
        });
      });
    }).then(function () {
      POINTS.busy = false; if (btn) btn.disabled = false;
    }).catch(function (e) {
      POINTS.busy = false; if (btn) btn.disabled = false;
      if (e && (e.code === 'PAY_PROCESS_CANCELED' || e.code === 'USER_CANCEL')) { toast('충전을 취소했어요'); return; }
      if (e && /^sdk_/.test(String(e.message || ''))) { toast('결제 모듈을 불러오지 못했어요 · 잠시 후 다시 시도해 주세요'); return; }
      var code = e && e.data && e.data.error;
      if (code === 'toss_not_configured') toast('토스 결제 키가 아직 설정되지 않았어요');
      else if (code === 'invalid_amount') toast((e.data && e.data.message) || '충전 금액을 확인해 주세요');
      else if (e && e.status === 403) loadPoints();
      else toast('충전을 시작하지 못했어요 · 잠시 후 다시 시도해 주세요');
    });
  }
  /* 토스 결제창에서 돌아온 경우(?pay=success|fail) — 승인 호출 후 주소 정리 */
  function handlePointsPaymentReturn() {
    if (POINTS.returnHandled) return false;
    var sp;
    try { sp = new URLSearchParams(location.search || ''); } catch (e) { return false; }
    var payState = sp.get('pay');
    if (payState !== 'success' && payState !== 'fail') return false;
    POINTS.returnHandled = true;
    var keep = [];
    ['room', 'talk', 'area'].forEach(function (k) { if (sp.get(k)) keep.push(k + '=' + encodeURIComponent(sp.get(k))); });
    try { history.replaceState({}, '', location.pathname + (keep.length ? '?' + keep.join('&') : '')); } catch (e) {}
    if (payState === 'fail') { toast(sp.get('message') || '결제가 취소되었거나 실패했어요'); return true; }
    var paymentKey = sp.get('paymentKey') || '', orderId = sp.get('orderId') || '', amount = Number(sp.get('amount'));
    if (!SERVER.user) { toast('로그인 후 결제를 확인할 수 있어요'); return true; }
    if (!paymentKey || !orderId || !isFinite(amount)) return true;
    api('POST', '/api/points/charge/confirm', { paymentKey: paymentKey, orderId: orderId, amount: amount }).then(function (d) {
      toast('포인트 충전 완료 · +' + fmtPointNumber(d.credited) + 'P (잔액 ' + fmtPointNumber(d.points) + 'P)');
      loadPoints().then(function () { openPointsSheet(); });
    }).catch(function (e) {
      toast((e && e.data && e.data.message) || '결제 승인에 실패했어요 · 잠시 후 다시 시도해 주세요');
      loadPoints();
    });
    return true;
  }
  /* 방 입장 결과 반영 — 과금 ON 일 때만 차감 안내 */
  function applyEntryResult(entry) {
    if (!entry) return;
    if (POINTS.data && typeof entry.points === 'number') POINTS.data.points = entry.points;
    if (entry.charged) {
      renderPointsUi();
      if (pointsActive()) toast('방 입장 · -' + fmtPointNumber(entry.cost) + 'P (잔액 ' + fmtPointNumber(entry.points) + 'P)');
    }
  }
  /* 잔액 부족(402) — 필요한 포인트·현재 잔액을 분명히 알리고 포인트 시트를 연다 */
  function handleInsufficientPoints(data) {
    data = data || {};
    if (POINTS.data && typeof data.points === 'number') POINTS.data.points = data.points;
    renderPointsUi();
    var msg = data.message || '포인트가 부족해요';
    if (typeof data.entryCostPoints === 'number') msg += ' (필요 ' + fmtPointNumber(data.entryCostPoints) + 'P · 잔액 ' + fmtPointNumber(data.points || 0) + 'P)';
    toast(msg, 4200);
    if (pointsActive()) setTimeout(openPointsSheet, 200);
  }
  /* 방 만들기 보상 토스트 — 과금 ON 응답에 reward 가 있을 때만 */
  function applyCreateRoomReward(reward) {
    if (!reward) return;
    if (POINTS.data && typeof reward.points === 'number') POINTS.data.points = reward.points;
    renderPointsUi();
    if (reward.awarded > 0) {
      setTimeout(function () { if (pointsActive()) toast('방 만들기 보상 +' + fmtPointNumber(reward.awarded) + 'P 지급!'); }, 1300);
    } else if (reward.capped) {
      setTimeout(function () { if (pointsActive()) toast('오늘 방 만들기 보상은 모두 받았어요'); }, 1300);
    }
  }

  function renderProfileTags() {
    var box = $('#profile-tags');
    var tags = state.profile.tags || [];
    if (box) box.innerHTML = tagChipsHtml(tags, 'data-ptag');
    var view = $('#profile-tags-view');
    if (view) {
      view.hidden = tags.length === 0;
      view.innerHTML = tags.map(function (t) {
        return '<span class="itag" data-tag="' + esc(t) + '">#' + esc(t) + '</span>';
      }).join('');
    }
  }

  function renderProfile() {
    var a = curArea();
    $('#profile-nick').textContent = state.profile.nick;
    var pillEl = $('#profile-gender-pill');
    if (pillEl) pillEl.innerHTML = genderPill(state.profile.age, state.profile.gender);
    var bioView = $('#profile-bio-view');
    if (bioView) { bioView.hidden = !state.profile.bio; bioView.textContent = state.profile.bio || ''; }
    paintAvatar($('#profile-avatar'), state.profile.nick, state.profile.photo);
    paintAvatar($('#me-initial'), state.profile.nick, state.profile.photo);
    $('#btn-avatar-pick').textContent = state.profile.photo ? '사진 변경' : '사진 등록';
    $('#btn-avatar-clear').hidden = !state.profile.photo;
    var googleBtn = $('#btn-avatar-google');
    if (googleBtn) googleBtn.hidden = IS_TOSS_MINIAPP || !state.profile.googleAvatar;
    $('#profile-area').textContent = areaLabel(a) + ' ' + a.dong;
    renderProfileTags();
    if (document.activeElement !== $('#nick-input')) $('#nick-input').value = state.profile.nick;
    var ageIn = $('#profile-age-input');
    if (ageIn && document.activeElement !== ageIn) ageIn.value = state.profile.age ? String(state.profile.age) : '';
    var bioIn = $('#profile-bio-input');
    if (bioIn && document.activeElement !== bioIn) bioIn.value = state.profile.bio || '';
    var bioCnt = $('#profile-bio-count');
    if (bioCnt) bioCnt.textContent = String((state.profile.bio || '').length) + '/80';
    syncGenderChips('#profile-gender', state.profile.gender);

    var blocked = state.blocked;
    $('#block-count').textContent = blocked.length;
    $('#block-rows').innerHTML = blocked.map(function (b) {
      return '' +
        '<div class="row" data-uid="' + esc(b.uid) + '">' +
          '<span class="avatar" aria-hidden="true">' + esc(initial(b.nick)) + '</span>' +
          '<span class="row-main">' +
            '<span class="row-name">' + esc(b.nick) + '</span>' +
            '<span class="row-sub">' + esc(relTime(b.at)) + ' 차단</span>' +
          '</span>' +
          '<button class="row-btn" type="button" data-unblock="' + esc(b.uid) + '">차단 해제</button>' +
        '</div>';
    }).join('');
    $('#block-empty').hidden = blocked.length !== 0;

    var reports = state.reports.slice().reverse();
    $('#report-count').textContent = reports.length;
    $('#report-rows').innerHTML = reports.map(function (r) {
      var done = r.status === 'resolved';
      var result = done ? (r.result || '처리 완료') : '검토 대기';
      return '' +
        '<div class="row">' +
          '<span class="avatar" aria-hidden="true">!</span>' +
          '<span class="row-main">' +
            '<span class="row-name">' + esc(r.reason) + '</span>' +
            '<span class="row-sub">' + esc(r.nick) + ' · ' + esc(r.roomTitle || '채팅방') + ' · ' + esc(relTime(r.at)) + '</span>' +
          '</span>' +
          '<span class="rep-state' + (done ? ' is-done' : '') + '">' + esc(result) + '</span>' +
        '</div>';
    }).join('');
    $('#report-empty').hidden = reports.length !== 0;

    $$('[data-unblock]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var u = btn.getAttribute('data-unblock');
        var target = state.blocked.filter(function (b) { return b.uid === u; })[0];
        state.blocked = state.blocked.filter(function (b) { return b.uid !== u; });
        save();
        if (SERVER.on) api('DELETE', '/api/blocks/' + encodeURIComponent(u)).catch(function () {});
        renderProfile();
        if (currentRoom) renderRoomMessages();
        renderHome();
        renderTalkList();
        if (currentTalk && document.getElementById('sheet-talk-detail') && !document.getElementById('sheet-talk-detail').hidden) renderTalkDetail();
        toast((target ? target.nick : '이 사용자') + '님 차단을 해제했어요');
      });
    });

    renderNotifSettings();
    renderGoogleUi();
    renderPointsUi();
  }

  /* ── 뷰 전환 ──────────────────────────────────────────── */
  function setTab(name) {
    if (name !== 'home' && needsSignup('내 정보·내 채팅은 가입 후 이용할 수 있어요')) return;
    ['home', 'chats', 'profile'].forEach(function (t) {
      $('#view-' + t).classList.toggle('is-active', t === name);
    });
    $$('.tab').forEach(function (b) {
      b.classList.toggle('is-on', b.getAttribute('data-tab') === name);
    });
    syncFab();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  /* ── 채팅방 ───────────────────────────────────────────── */
  function openRoom(id) {
    var room = findRoom(id);
    if (!room) {
      if (SERVER.on && id) {
        api('GET', '/api/rooms/' + encodeURIComponent(id) + areaQuery()).then(function (d) {
          if (d && d.room) { mergeServerRoom(d.room); openRoom(id); }
          else toast('방을 찾지 못했어요');
        }).catch(function () { toast('방을 찾지 못했어요'); });
      }
      return;
    }
    // 게스트는 정원이 찬 방도 읽기만 할 수 있게 열어 준다 (입장 제한은 가입 후 적용)
    if (!isGuest() && isRoomFull(room)) {
      toast('정원이 찼어요 · 다른 방을 둘러보세요');
      return;
    }
    currentRoom = room;
    hideRoomSafetyAlert();
    closeEmoticonTray();
    if (!SERVER.on) { state.joined[room.id] = Date.now(); save(); }
    // 방에 들어가면 그 방의 안 읽은 메시지를 모두 읽음 처리한다
    markRoomRead(room.id, (room.lastMessage && room.lastMessage.ts) || 0);

    var a = areaByKey(room.areaKey || state.areaKey);
    $('#room-title').textContent = room.title;
    var isLounge = room.id.indexOf('lounge-') === 0;
    $('#room-sub').textContent = isLounge
      ? '광역 라운지 · ' + memberLabel(room)
      : distLabel(room) + ' · ' + memberLabel(room);
    var roomNotice = String(state.notice || '').trim();
    $('#room-notice-text').textContent = isLounge
      ? (roomNotice ? '공지 · ' + roomNotice : '광역 라운지예요 · 위치는 동네 이름과 거리대만 표시돼요')
      : room.demo
        ? '데모 체험 방이에요 · 위치는 동네 이름과 거리대만 표시돼요'
        : (SERVER.on ? '이웃과 실시간으로 대화해요 · 위치는 동네 이름과 거리대만 표시돼요' : '내가 만든 방이에요 · 이웃 응답은 데모로 표시돼요');
    renderRoomHost(room);

    var panel = $('#room-panel');
    panel.classList.add('is-open');
    panel.setAttribute('aria-hidden', 'false');
    document.body.style.overflow = 'hidden';

    renderRoomMessages();
    renderJoined();
    maybeSeedGuest(room);
    syncGuestUi();
    // 로그인은 됐지만 가입(프로필)을 아직 마치지 않은 회원이 방에 들어오면 시작하기 시트를 띄워 마무리하게 한다
    if (SERVER.on && SERVER.user && state.profile.onboarded !== true) {
      setTimeout(function () {
        if (currentRoom && currentRoom.id === room.id) openWelcome('가입을 마무리하면 이 방에서 바로 대화할 수 있어요');
      }, 260);
    }
    if (SERVER.on) serverEnterRoom(room);
    syncToastLayer();
    syncFab();
    hideInAppNotif();
    var mutedEl = $('#room-muted');
    if (mutedEl) mutedEl.hidden = !isRoomMuted(room.id);

    if (!roomPushed) {
      try { history.pushState({ room: room.id }, ''); roomPushed = true; } catch (e) { roomPushed = false; }
    }
    // 게스트는 입력창 자동 포커스를 건너뛴다 (입력창 포커스는 가입 시트를 연다)
    if (!isGuest()) setTimeout(function () { $('#msg-input').focus({ preventScroll: true }); scrollBottom(); }, 320);
    else scrollBottom();
    maybeShowPushPrompt();
  }

  function closeRoom(fromPop) {
    if (!fromPop && roomPushed) { history.back(); return; }
    if (SERVER.on && currentRoom) wsSend({ type: 'unsubscribe', roomId: currentRoom.id });
    clearReplyTimers();
    closeEmoticonTray();
    closeLightbox();
    resetAttachmentUi();
    if (currentRoom) markRoomRead(currentRoom.id);
    var panel = $('#room-panel');
    panel.classList.remove('is-open');
    panel.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = '';
    currentRoom = null;
    roomPushed = false;
    renderHome();
    renderJoined();
    renderProfile();
    syncToastLayer();
    syncFab();
  }

  function clearReplyTimers() {
    replyTimers.forEach(function (t) { clearTimeout(t); });
    replyTimers = [];
  }

  /** 채팅방 안 방장 바 — 방장 프로필 사진 + `방장` 표시 */
  function renderRoomHost(room) {
    var bar = $('#room-host');
    if (!bar) return;
    var host = hostOf(room);
    if (!host) { bar.hidden = true; return; }
    bar.hidden = false;
    bar.classList.toggle('is-me', !!host.me);
    bar.classList.toggle('is-m', host.gender === 'M');
    bar.classList.toggle('is-f', host.gender === 'F');

    var av = $('#room-host-avatar');
    av.className = 'avatar' + (host.photo ? '' : ' avatar-host');
    av.innerHTML = avatarInner(host.nick, host.photo);
    if (host.photo) {
      av.removeAttribute('style');
    } else {
      var t = toneOf(host.nick);
      av.setAttribute('style', 'background:linear-gradient(150deg,' + t[0] + ',' + t[1] + ')');
    }
    $('#room-host-name').textContent = host.nick;
    var hg = $('#room-host-gender');
    if (hg) {
      var gtxt = ageGenderText(host.age, host.gender);
      hg.hidden = !gtxt;
      hg.className = 'gpill' + genderClass(host.gender);
      hg.textContent = gtxt;
    }
    $('#room-host-sub').textContent = host.me ? '내가 만든 방' : '이 방을 만든 이웃';
  }

  /** 방 정보 시트 — 방장 프로필(사진·나이·성별·소개·관심사) 및 방 정보 */
  function openRoomInfo(room) {
    room = room || currentRoom;
    if (!room) return;
    var host = hostOf(room);
    var sub = $('#roominfo-sub');
    if (sub) sub.textContent = room.title;
    var hostBox = $('#roominfo-host');
    if (hostBox && host) {
      hostBox.className = 'roominfo-host' + genderClass(host.gender);
      var tagsHtml = (host.tags || []).map(function (t) {
        return '<span class="itag" data-tag="' + esc(t) + '">#' + esc(t) + '</span>';
      }).join('');
      hostBox.innerHTML = '' +
        '<span class="roominfo-avatar">' + avatarTag(host.nick, host.photo, 'avatar avatar-lg', true) + '</span>' +
        '<div class="roominfo-main">' +
          '<p class="roominfo-nick-row"><b>' + esc(host.nick) + '</b><span class="host-badge">방장</span>' + genderPill(host.age, host.gender) + '</p>' +
          '<p class="roominfo-bio' + (host.bio ? '' : ' is-empty') + '">' + esc(host.bio || '아직 한 줄 소개가 없어요') + '</p>' +
          (tagsHtml ? '<div class="tagrow roominfo-tags">' + tagsHtml + '</div>' : '') +
        '</div>';
    }
    var meta = $('#roominfo-meta');
    if (meta) {
      var a = areaByKey(room.areaKey || state.areaKey);
      meta.innerHTML = '' +
        '<div class="roominfo-row"><span>동네</span><b>' + esc((a.city ? a.city + ' ' : '') + (a.dong || '')) + ' · ' + esc(distLabel(room)) + '</b></div>' +
        '<div class="roominfo-row"><span>카테고리</span><b>' + esc(room.cat) + '</b></div>' +
        '<div class="roominfo-row"><span>참여 인원</span><b>' + esc(memberLabel(room)) + '</b></div>' +
        (room.intro ? '<div class="roominfo-row"><span>방 소개</span><b>' + esc(room.intro) + '</b></div>' : '');
    }
    openSheet('sheet-roominfo');
  }

  function scrollBottom() {
    var box = $('#msgs');
    box.scrollTop = box.scrollHeight;
  }

  function renderRoomMessages() {
    var room = currentRoom;
    if (!room) return;
    var box = $('#msgs');
    var hide = hiddenUids(room.id);
    var hiddenIds = hiddenMsgIds();
    var all = messagesOf(room);
    var shown = all.filter(function (m) { return hide.indexOf(m.uid) === -1 && hiddenIds.indexOf(m.id) === -1; });

    var html = '<div class="day-sep">오늘</div>';
    var host = hostOf(room);
    html += shown.map(function (m) {
      var mine = isMineMsg(m);
      var who = mine ? state.profile.nick : m.nick;
      var isHost = !mine && !!host && !!host.uid && host.uid === m.uid;
      var photo = mine ? state.profile.photo : (isHost ? host.photo : null);
      var mtype = m.msgType || (m.img ? 'image' : 'text');
      var body = '';
      var textBubble = '';
      if (mtype === 'emoticon' && m.emoticon && m.emoticon.emoji) {
        body = '<div class="msg-emoticon">' +
          '<span class="emoticon-emoji" aria-hidden="true">' + esc(m.emoticon.emoji) + '</span>' +
          (m.emoticon.label ? '<span class="emoticon-label">' + esc(m.emoticon.label) + '</span>' : '') +
          '</div>';
      } else if (mtype === 'image' && (m.attachment || m.img)) {
        var imgUrl = m.attachment ? m.attachment.url : m.img;
        var imgName = m.attachment ? (m.attachment.name || '사진') : '사진';
        var imgSrc = (m.attachment && API_BASE) ? 'data-att-url="' + esc(imgUrl) + '"' : 'src="' + esc(imgUrl) + '"';
        // 게스트는 첨부 사진에 접근(401)할 수 없으므로 요청 자체를 보내지 않고 잠금 카드를 보여 준다
        var imgLocked = isGuest() && !!m.attachment;
        body = '<button type="button" class="bubble-photo' + (imgLocked ? ' is-failed is-locked' : '') + '" data-lightbox-url="' + esc(imgUrl) + '" data-lightbox-name="' + esc(imgName) + '" aria-label="사진 크게 보기">' +
          (imgLocked ? '' : '<img ' + imgSrc + ' alt="' + esc(imgName) + '" loading="lazy">') +
          '</button>';
        textBubble = m.text ? '<div class="bubble bubble-follow">' + esc(m.text) + '</div>' : '';
      } else if (mtype === 'file' && m.attachment) {
        var att = m.attachment;
        body = '<div class="bubble-file">' +
          '<span class="file-ic" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M7 3.5h6.6L18 7.9V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1-1.5Z" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M13.4 3.8V8h4.2" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/></svg></span>' +
          '<span class="file-main">' +
            '<span class="file-name">' + esc(att.name || '파일') + '</span>' +
            '<span class="file-size">' + esc(fmtBytes(att.size)) + '</span>' +
          '</span>' +
          '<a class="file-dl" href="' + esc(attachmentHref(att.url)) + '" download="' + esc(att.name || 'file') + '" data-att-url="' + esc(att.url) + '" data-att-name="' + esc(att.name || 'file') + '">다운로드</a>' +
        '</div>';
        textBubble = m.text ? '<div class="bubble bubble-follow">' + esc(m.text) + '</div>' : '';
      } else {
        body = '<div class="bubble">' + esc(m.text) + '</div>';
      }
      return '' +
        '<div class="msg' + (mine ? ' mine' : '') + '" data-mid="' + esc(m.id) + '" data-uid="' + esc(m.uid) + '">' +
          avatarTag(who, photo, 'avatar' + (isHost ? ' avatar-host' : ''), isHost) +
          '<div class="msg-body">' +
            '<div class="msg-meta">' +
              '<span class="msg-nick">' + esc(who) + '</span>' +
              (isHost ? '<span class="msg-host">방장</span>' : '') +
              (m.demo ? '<span class="msg-demo">데모</span>' : '') +
              '<span class="msg-time">' + esc(clockTime(m.ts)) + '</span>' +
              '<button class="msg-more" type="button" data-more="' + esc(m.id) + '" aria-label="' + esc(who) + ' 메시지 관리"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="12" cy="19" r="1.7"/></svg></button>' +
            '</div>' +
            body + textBubble +
          '</div>' +
        '</div>';
    }).join('');

    if (!shown.length) {
      html += '<div class="day-sep">첫 대화를 남겨 보세요</div>';
    }
    box.innerHTML = html;

    // 사진 로딩 실패(권한·통신 오류) → 깔끔한 안내 카드 · 교차 출처는 blob 으로 채움
    $$('.bubble-photo img', box).forEach(function (im) {
      im.addEventListener('error', function () {
        var bp = im.closest ? im.closest('.bubble-photo') : null;
        if (bp) bp.classList.add('is-failed');
      });
    });
    hydrateAttachments(box);

    // 메시지 관리
    $$('.msg-more', box).forEach(function (b) {
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        openActions(b.getAttribute('data-more'));
      });
    });
    // 길게 눌러도 열림
    $$('.msg', box).forEach(function (el) {
      var t = null;
      el.addEventListener('pointerdown', function () {
        t = setTimeout(function () { openActions(el.getAttribute('data-mid')); }, 480);
      });
      ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
        el.addEventListener(ev, function () { if (t) { clearTimeout(t); t = null; } });
      });
    });

    var hiddenCount = all.length - shown.length;
    var note = $('#hidden-note');
    note.hidden = hiddenCount === 0;
    if (hiddenCount) {
      $('#hidden-note-btn').innerHTML = '숨겨진 메시지 <b>' + hiddenCount + '</b>개 · 관리';
    }
    scrollBottom();
  }

  function myMessage(room, text, img) {
    var m = {
      id: uid('m'), uid: 'me', nick: state.profile.nick, text: text || '',
      ts: Date.now(), mine: true, demo: false, img: img || null
    };
    if (!state.msgs[room.id]) state.msgs[room.id] = [];
    state.msgs[room.id].push(m);
    save();
    return m;
  }

  /** 내가 만든 방에 이웃이 인사하는 장면(데모) — 데모 제거로 비활성화한다 */
  function maybeSeedGuest(room) {
    return;
  }

  function scheduleDemoReply(room) {
    if (SERVER.on) return;
    if (!room.demo) return;
    var candidates = replyCandidates(room);
    var uids = Object.keys(candidates);
    if (!uids.length) return;

    var u = pick(uids);
    var nick = candidates[u];
    var timer = setTimeout(function () {
      var box = $('#msgs');
      var typingId = uid('typing');
      if (box && currentRoom && currentRoom.id === room.id) {
        var el = document.createElement('div');
        el.className = 'msg';
        el.setAttribute('data-typing', typingId);
        el.innerHTML = '<span class="avatar" aria-hidden="true">' + esc(initial(nick)) + '</span>' +
          '<div class="msg-body"><div class="msg-meta"><span class="msg-nick">' + esc(nick) + '</span></div>' +
          '<div class="typing"><i></i><i></i><i></i></div></div>';
        box.appendChild(el);
        scrollBottom();
      }
      var replyTimer = setTimeout(function () {
        var t = document.querySelector('[data-typing="' + typingId + '"]');
        if (t) t.remove();
        var m = {
          id: uid('sim'), uid: u, nick: nick, text: pick(DEMO_REPLIES[room.cat] || DEMO_REPLIES['동네수다']),
          ts: Date.now(), demo: true, mine: false
        };
        if (!state.msgs[room.id]) state.msgs[room.id] = [];
        state.msgs[room.id].push(m);
        save();
        if (currentRoom && currentRoom.id === room.id) {
          renderRoomMessages();
        } else {
          renderJoined();
        }
      }, rnd(900, 1700));
      replyTimers.push(replyTimer);
    }, rnd(700, 1300));
    replyTimers.push(timer);
  }

  /** 방에서 말할 수 있는 데모 이웃(차단·강퇴·정지 제외) */
  function replyCandidates(room) {
    var out = {};
    messagesOf(room).forEach(function (m) {
      if (m.uid === 'me' || !m.demo) return;
      if (isBlocked(m.uid) || isKicked(room.id, m.uid) || isSuspended(m.uid)) return;
      out[m.uid] = m.nick;
    });
    if (!Object.keys(out).length) {
      var host = hostOf(room);
      if (host && !host.me && host.uid) out[host.uid] = host.nick;
    }
    return out;
  }

  /** 내가 방을 나간 뒤 이웃이 늦게 답장하는 장면을 예약 — 그때 알림이 뜨는지 확인하는 데모 */
  function scheduleLateReply(room) {
    if (SERVER.on) return;
    if (!room || !room.demo) return;
    var cand = replyCandidates(room);
    var uids = Object.keys(cand);
    if (!uids.length) return;
    var u = pick(uids);
    var payload = { roomId: room.id, roomTitle: room.title, uid: u, nick: cand[u], cat: room.cat };
    var t = setTimeout(function () {
      lateReplies = lateReplies.filter(function (x) { return x.timer !== t; });
      deliverLateReply(payload);
    }, rnd(LATE_REPLY_MIN, LATE_REPLY_MAX));
    lateReplies.push({ roomId: room.id, timer: t });
  }

  /** 늦은 답장 도착 — 그 방을 보고 있으면 조용히 넣고, 아니면 음소거·알림 설정을 보고 알린다 */
  function deliverLateReply(p) {
    var room = findRoom(p.roomId);
    if (!room || isRoomClosed(room.id)) return;
    if (isBlocked(p.uid) || isKicked(room.id, p.uid) || isSuspended(p.uid)) return;
    var text = pick(DEMO_REPLIES[room.cat || p.cat] || DEMO_REPLIES['동네수다']);
    var m = {
      id: uid('sim'), uid: p.uid, nick: p.nick, text: text,
      ts: Date.now(), demo: true, mine: false, late: true
    };
    if (!state.msgs[room.id]) state.msgs[room.id] = [];
    state.msgs[room.id].push(m);
    save();

    var viewing = !!(currentRoom && currentRoom.id === room.id);
    if (viewing) { renderRoomMessages(); return; }   // 보고 있는 방은 중복 알림 없음
    renderJoined();

    if (isRoomMuted(room.id)) return;
    if (!pushWanted()) return;
    var s = { roomId: room.id, roomTitle: room.title, nick: p.nick, text: text };
    showInAppNotif(s);
    showSystemNotification(s);
  }

  /* ── 메시지 액션 ──────────────────────────────────────── */
  function openActions(mid) {
    if (!currentRoom) return;
    if (needsSignup('신고·차단은 가입 후 이용할 수 있어요')) return;
    var room = currentRoom;
    var m = messagesOf(room).filter(function (x) { return x.id === mid; })[0];
    if (!m) return;
    editingMsg = m;

    var isMine = isMineMsg(m);
    var canKick = !!room.ownerMe && !isMine;
    $('#actions-target').textContent = isMine
      ? '내가 보낸 메시지'
      : (m.nick + ' · ' + clockTime(m.ts));

    var items = '';
    if (isMine) {
      items += '<button class="action-item danger" type="button" data-act="delete">' +
        '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.8 6.4h10.4M8 6.4V4.6h4v1.8M6.4 6.4l.6 8.6a1 1 0 0 0 1 .9h4a1 1 0 0 0 1-.9l.6-8.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
        '<span>메시지 삭제<small>이 기기에서만 지워져요</small></span></button>';
    } else {
      items += '<button class="action-item danger" type="button" data-act="report">' +
        '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.4 17.4 16H2.6L10 3.4Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 8.2v3.4M10 13.6v.1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span>' +
        '<span>신고하기<small>스팸·욕설 등 운영팀에 알려요</small></span></button>';
      items += '<button class="action-item danger" type="button" data-act="block">' +
        '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6.2" stroke="currentColor" stroke-width="1.5"/><path d="M5.7 14.3 14.3 5.7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></span>' +
        '<span>' + esc(m.nick) + ' 차단하기<small>모든 방에서 이 사람 메시지가 숨겨져요</small></span></button>';
      if (canKick) {
        items += '<button class="action-item danger" type="button" data-act="kick">' +
          '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.6 10h7.2M9.4 7 12.8 10l-3.4 3" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M14.6 4.6v10.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></span>' +
          '<span>방장 권한으로 내보내기<small>이 방에서만 메시지가 숨겨져요</small></span></button>';
      }
    }
    $('#action-list').innerHTML = items;
    $$('#action-list [data-act]').forEach(function (b) {
      b.addEventListener('click', function () { runAction(b.getAttribute('data-act')); });
    });
    openSheet('sheet-actions');
  }

  function runAction(act) {
    var room = currentRoom, m = editingMsg;
    if (!room || !m) return;
    if (needsSignup('신고·차단은 가입 후 이용할 수 있어요')) return;

    if (act === 'delete') {
      closeSheet('sheet-actions');
      askConfirm({
        title: '메시지를 삭제할까요?',
        desc: SERVER.on ? '이 방의 모두에게서 메시지가 사라져요.' : '이 기기에 저장된 기록에서 지워집니다.',
        yes: '삭제'
      }).then(function (ok) {
        if (!ok) return;
        function removeLocal() {
          state.msgs[room.id] = (state.msgs[room.id] || []).filter(function (x) { return x.id !== m.id; });
          save();
          renderRoomMessages();
          toast('메시지를 삭제했어요');
        }
        if (SERVER.on) {
          api('DELETE', '/api/rooms/' + encodeURIComponent(room.id) + '/messages/' + encodeURIComponent(m.id)).then(removeLocal).catch(function () {
            toast('메시지를 삭제하지 못했어요');
          });
          return;
        }
        removeLocal();
      });
      return;
    }

    if (act === 'report') {
      closeSheet('sheet-actions');
      openReport(m);
      return;
    }

    if (act === 'block') {
      closeSheet('sheet-actions');
      askConfirm({
        title: m.nick + '님을 차단할까요?',
        desc: '차단하면 이 사람의 메시지가 모든 방에서 바로 보이지 않아요. 내 정보에서 해제할 수 있어요.',
        yes: '차단하기'
      }).then(function (ok) {
        if (!ok) return;
        blockUser(m.uid, m.nick);
      });
      return;
    }

    if (act === 'kick') {
      closeSheet('sheet-actions');
      askConfirm({
        title: m.nick + '님을 내보낼까요?',
        desc: SERVER.on ? '방장 권한으로 이 방에서만 이 사람의 메시지가 모두에게 숨겨져요.' : '방장 권한으로 이 방에서만 메시지가 숨겨져요. 프로토타입에서는 시뮬레이션입니다.',
        yes: '내보내기'
      }).then(function (ok) {
        if (!ok) return;
        if (!state.kicked[room.id]) state.kicked[room.id] = [];
        if (state.kicked[room.id].indexOf(m.uid) === -1) state.kicked[room.id].push(m.uid);
        save();
        if (SERVER.on) api('POST', '/api/rooms/' + encodeURIComponent(room.id) + '/kick', { uid: m.uid, nick: m.nick }).catch(function () {});
        renderRoomMessages();
        toast(m.nick + '님을 내보냈어요');
      });
    }
  }

  /* ── 신고 (메시지 · 토크 · 댓글) ─────────────────────── */
  var REASONS = ['스팸·광고', '욕설·비방', '음란·부적절한 내용', '사기·거래 유도', '기타'];
  var pickedReason = null;
  var reportTarget = null;   // {type:'message'|'talk'|'talk_comment', messageId, roomId, talkId, talkCommentId, uid, nick, text, contextMsgs, label}

  function showReportSheet(label) {
    pickedReason = null;
    $('#report-target').textContent = label;
    $('#reason-list').innerHTML = REASONS.map(function (r) {
      return '<button type="button" class="reason" data-reason="' + esc(r) + '" role="radio" aria-checked="false">' +
        '<span class="radio" aria-hidden="true"></span><span>' + esc(r) + '</span></button>';
    }).join('');
    $('#btn-send-report').disabled = true;
    $$('#reason-list .reason').forEach(function (b) {
      b.addEventListener('click', function () {
        pickedReason = b.getAttribute('data-reason');
        $$('#reason-list .reason').forEach(function (x) {
          var on = x === b;
          x.classList.toggle('is-on', on);
          x.setAttribute('aria-checked', on ? 'true' : 'false');
        });
        $('#btn-send-report').disabled = false;
      });
    });
    openSheet('sheet-report');
  }

  function openReport(m) {
    if (!currentRoom) return;
    reportTarget = {
      type: 'message', messageId: m.id || null, roomId: currentRoom.id,
      uid: m.uid, nick: m.nick, text: String(messagePreview(m) || ''),
      contextMsgs: reportContext(currentRoom, m), label: m.nick + '님의 메시지를 신고합니다'
    };
    showReportSheet(reportTarget.label);
  }

  function talkCommentLabel(c) { return c.uid === 'me' ? state.profile.nick : (c.nick || '이웃'); }

  function talkReportContext(t, comment) {
    if (comment) {
      var list = visibleTalkComments(t);
      var idx = -1;
      for (var i = 0; i < list.length; i++) if (list[i].id === comment.id) { idx = i; break; }
      if (idx === -1) idx = list.length - 1;
      var start = Math.max(0, Math.min(idx - 2, Math.max(0, list.length - 5)));
      var end = Math.min(list.length, start + 5);
      return list.slice(start, end).map(function (c) {
        return {
          id: c.id, uid: c.uid, nick: talkCommentLabel(c),
          text: String(c.text || '').slice(0, 200), ts: c.ts,
          mine: c.uid === 'me', target: c.id === comment.id
        };
      });
    }
    return [{
      id: t.id, uid: talkAuthorId(t), nick: talkAuthor(t),
      text: String((t.title ? t.title + ' · ' : '') + (t.text || '')).slice(0, 200),
      ts: t.ts, mine: false, target: true
    }];
  }

  function openTalkReport(t, comment) {
    if (!t) return;
    if (needsSignup('신고·차단은 가입 후 이용할 수 있어요')) return;
    if (!comment) {
      reportTarget = {
        type: 'talk', talkId: t.id, uid: talkAuthorId(t), nick: talkAuthor(t),
        text: String(t.text || t.title || ''), contextMsgs: talkReportContext(t, null),
        label: talkAuthor(t) + '님의 동네 토크를 신고합니다'
      };
    } else {
      reportTarget = {
        type: 'talk_comment', talkId: t.id, talkCommentId: comment.id, uid: comment.uid, nick: talkCommentLabel(comment),
        text: String(comment.text || ''), contextMsgs: talkReportContext(t, comment),
        label: talkCommentLabel(comment) + '님의 댓글을 신고합니다'
      };
    }
    showReportSheet(reportTarget.label);
  }

  function reportContext(room, m) {
    var all = visibleMessages(room);
    var idx = -1;
    for (var i = 0; i < all.length; i++) {
      if (all[i].id === m.id) { idx = i; break; }
    }
    if (idx === -1) return [];
    var len = all.length;
    var start = Math.max(0, Math.min(idx - 2, len - 5));
    var end = Math.min(len, start + 5);
    return all.slice(start, end).map(function (x) {
      return {
        id: x.id,
        uid: x.uid,
        nick: isMineMsg(x) ? state.profile.nick : x.nick,
        text: String(messagePreview(x) || '').slice(0, 200),
        ts: x.ts,
        mine: isMineMsg(x),
        target: x.id === m.id
      };
    });
  }

  function submitReport() {
    if (!reportTarget || !pickedReason) return;
    if (needsSignup('신고하려면 가입해 주세요')) return;
    var rt = reportTarget;
    if (SERVER.on) {
      var payload = { reason: pickedReason, msgText: String(rt.text || '').slice(0, 80), contextMsgs: rt.contextMsgs || [] };
      if (rt.type === 'message') { payload.messageId = rt.messageId; payload.roomId = rt.roomId; }
      else if (rt.type === 'talk_comment') { payload.talkId = rt.talkId; payload.talkCommentId = rt.talkCommentId; }
      else if (rt.type === 'talk') { payload.talkId = rt.talkId; }
      api('POST', '/api/reports', payload).then(function (d) {
        if (d && d.report) state.reports.push(d.report);
        closeSheet('sheet-report');
        renderProfile();
        toast('신고가 접수됐어요. 운영팀이 확인할게요.');
      }).catch(function (e) {
        if (e && e.status === 409) {
          if (e.data && e.data.report && !state.reports.some(function (x) { return x.id === e.data.report.id; })) state.reports.push(e.data.report);
          closeSheet('sheet-report');
          renderProfile();
          toast('이미 신고한 내용이에요 · 운영팀이 확인 중이에요');
        } else {
          toast('신고를 접수하지 못했어요 · 잠시 후 다시 시도해 주세요');
        }
      });
      return;
    }
    state.reports.push({
      id: uid('rep'), uid: rt.uid, nick: rt.nick, reason: pickedReason,
      roomId: rt.roomId || null,
      roomTitle: (rt.type === 'talk' || rt.type === 'talk_comment') ? ('동네 토크 · ' + String(rt.text || '').slice(0, 20)) : (currentRoom ? currentRoom.title : '채팅방'),
      at: Date.now(), msgId: rt.messageId || null, targetType: rt.type,
      talkId: rt.talkId || null, talkCommentId: rt.talkCommentId || null,
      msgText: String(rt.text || '').slice(0, 80), contextMsgs: rt.contextMsgs || [],
      status: 'pending'
    });
    save();
    closeSheet('sheet-report');
    renderProfile();
    toast('신고가 접수됐어요. 운영팀이 확인할게요.');
  }

  /* ── 토크·댓글 관리 (신고 · 차단 · 삭제) ───────────────── */
  var talkActionCtx = null;
  function openTalkActionSheet(t, comment) {
    if (!t) return;
    if (needsSignup('신고·차단은 가입 후 이용할 수 있어요')) return;
    talkActionCtx = { talk: t, comment: comment || null };
    var isMine = comment ? comment.uid === 'me' : talkAuthorId(t) === 'me';
    var nick = comment ? talkCommentLabel(comment) : talkAuthor(t);
    $('#talk-action-title').textContent = comment ? '댓글 관리' : '토크 관리';
    $('#talk-action-target').textContent = comment ? (nick + ' · 댓글') : (nick + ' · 동네 토크');
    var items = '';
    if (isMine) {
      items += '<button class="action-item danger" type="button" data-tact="delete">' +
        '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.8 6.4h10.4M8 6.4V4.6h4v1.8M6.4 6.4l.6 8.6a1 1 0 0 0 1 .9h4a1 1 0 0 0 1-.9l.6-8.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
        '<span>' + (comment ? '댓글 삭제' : '토크 삭제') + '<small>내가 쓴 내용을 삭제해요</small></span></button>';
    } else {
      items += '<button class="action-item danger" type="button" data-tact="report">' +
        '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 3.4 17.4 16H2.6L10 3.4Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M10 8.2v3.4M10 13.6v.1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span>' +
        '<span>' + (comment ? '댓글 신고하기' : '토크 신고하기') + '<small>스팸·욕설 등 운영팀에 알려요</small></span></button>';
      items += '<button class="action-item danger" type="button" data-tact="block">' +
        '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6.2" stroke="currentColor" stroke-width="1.5"/><path d="M5.7 14.3 14.3 5.7" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></span>' +
        '<span>' + esc(nick) + ' 차단하기<small>이 사람의 메시지·토크·댓글이 내 화면에서 숨겨져요</small></span></button>';
    }
    $('#talk-action-list').innerHTML = items;
    $$('#talk-action-list [data-tact]').forEach(function (b) {
      b.addEventListener('click', function () { runTalkAction(b.getAttribute('data-tact')); });
    });
    openSheet('sheet-talk-actions');
  }

  function blockUser(uidv, nick) {
    if (!uidv || uidv === 'me') { toast('내 계정은 차단할 수 없어요'); return; }
    if (!isBlocked(uidv)) state.blocked.push({ uid: uidv, nick: nick || '이웃', at: Date.now() });
    save();
    if (SERVER.on) api('POST', '/api/blocks', { uid: uidv, nick: nick || '이웃' }).catch(function () {});
    renderRoomMessages();
    renderProfile();
    renderHome();
    renderTalkList();
    if (currentTalk && $('#sheet-talk-detail') && !$('#sheet-talk-detail').hidden) renderTalkDetail();
    toast((nick || '이 사용자') + '님을 차단했어요 · 내 화면에서 바로 숨겨져요');
  }

  function runTalkAction(act) {
    var ctx = talkActionCtx;
    if (!ctx || !ctx.talk) return;
    var t = ctx.talk, c = ctx.comment;
    if (needsSignup('신고·차단은 가입 후 이용할 수 있어요')) return;
    if (act === 'report') {
      closeSheet('sheet-talk-actions');
      openTalkReport(t, c);
      return;
    }
    if (act === 'block') {
      closeSheet('sheet-talk-actions');
      var uidv = c ? c.uid : talkAuthorId(t);
      var nick = c ? talkCommentLabel(c) : talkAuthor(t);
      askConfirm({
        title: nick + '님을 차단할까요?',
        desc: '차단하면 이 사람의 메시지·토크·댓글이 내 화면에서 바로 보이지 않아요. 내 정보의 차단 목록에서 해제할 수 있어요.',
        yes: '차단하기'
      }).then(function (ok) {
        if (!ok) return;
        blockUser(uidv, nick);
        if (!c && currentTalk && currentTalk.id === t.id) closeSheet('sheet-talk-detail');
      });
      return;
    }
    if (act === 'delete') {
      closeSheet('sheet-talk-actions');
      askConfirm({
        title: c ? '댓글을 삭제할까요?' : '토크를 삭제할까요?',
        desc: '삭제한 내용은 다른 이웃에게도 보이지 않아요.',
        yes: '삭제'
      }).then(function (ok) {
        if (!ok) return;
        var done = function () {
          if (c) {
            if (Array.isArray(t.comments)) t.comments = t.comments.filter(function (x) { return x.id !== c.id; });
            else if (state.talkComments[t.id]) state.talkComments[t.id] = state.talkComments[t.id].filter(function (x) { return x.id !== c.id; });
            if (currentTalk && currentTalk.id === t.id) renderTalkDetail();
            renderTalkList();
            toast('댓글을 삭제했어요');
          } else {
            state.talks = state.talks.filter(function (x) { return x.id !== t.id; });
            save();
            closeSheet('sheet-talk-detail');
            renderTalkList();
            renderHome();
            toast('토크를 삭제했어요');
          }
        };
        if (SERVER.on && t._source === 'server') {
          var url = c ? ('/api/talks/' + encodeURIComponent(t.id) + '/comments/' + encodeURIComponent(c.id)) : ('/api/talks/' + encodeURIComponent(t.id));
          api('DELETE', url).then(done).catch(function () { toast('삭제하지 못했어요 · 잠시 후 다시 시도해 주세요'); });
          return;
        }
        done();
      });
    }
  }

  /* ── 방 메뉴 ──────────────────────────────────────────── */
  function openRoomMenu() {
    var room = currentRoom;
    if (!room) return;
    if (needsSignup('방 메뉴는 가입 후 이용할 수 있어요')) return;
    $('#roommenu-sub').textContent = room.title + ' · ' + (room.demo ? '데모 체험 방' : '내가 만든 방');
    var items = '';
    var muted = isRoomMuted(room.id);
    items += '<button class="action-item" type="button" data-room-act="invite-open">' +
      '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="8.2" cy="7.2" r="2.7" stroke="currentColor" stroke-width="1.5"/><path d="M3.4 16c.7-2.4 2.7-3.7 4.8-3.7 1 0 2 .3 2.8.8M15.2 8.4v5M12.7 10.9h5" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
      '<span>초대하기<small>' + (isTossMiniApp() ? '동네톡 이웃을 이 방으로 초대해요' : '방 공유 · QR · 동네톡 이웃 초대') + '</small></span></button>';
    items += '<button class="action-item" type="button" data-room-act="mute">' +
      '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5.4 8.6a4.6 4.6 0 0 1 9.2 0c0 2.4.6 3.6 1.2 4.4H4.2c.6-.8 1.2-2 1.2-4.4Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M8.4 15.2a1.7 1.7 0 0 0 3.2 0" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' +
      (muted ? '<path d="M3.6 3.6l12.8 12.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>' : '') +
      '</svg></span>' +
      '<span>' + (muted ? '이 방 알림 켜기' : '이 방 알림 끄기') +
      '<small>' + (muted ? '지금은 이 방 답장 알림이 꺼져 있어요' : '이 방은 답장 알림을 받지 않아요') + '</small></span>' +
      '<span class="menu-state' + (muted ? '' : ' is-on') + '">' + (muted ? '꺼짐' : '켜짐') + '</span></button>';
    if (!isTossMiniApp()) {
      items += '<button class="action-item" type="button" data-room-act="invite">' +
        '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M8.2 11.8a3.2 3.2 0 0 1 0-4.5l1.7-1.7a3.2 3.2 0 0 1 4.5 4.5l-.8.8M11.8 8.2a3.2 3.2 0 0 1 0 4.5l-1.7 1.7a3.2 3.2 0 0 1-4.5-4.5l.8-.8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></span>' +
        '<span>초대 링크 복사<small>이 방으로 바로 들어오는 링크를 복사해요</small></span></button>';
    }
    if (room.ownerMe) {
      items += '<button class="action-item danger" type="button" data-room-act="delete">' +
        '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4.8 6.4h10.4M8 6.4V4.6h4v1.8M6.4 6.4l.6 8.6a1 1 0 0 0 1 .9h4a1 1 0 0 0 1-.9l.6-8.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
        '<span>방 삭제<small>방장인 내가 만든 방이에요</small></span></button>';
    }
    items += '<button class="action-item" type="button" data-room-act="leave">' +
      '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M11.4 4.6H5.6a1 1 0 0 0-1 1v8.8a1 1 0 0 0 1 1h5.8M12.8 7.4 15.4 10l-2.6 2.6M8.6 10h6.6" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
      '<span>방 나가기<small>내 채팅 목록에서 빠져요</small></span></button>';
    items += '<button class="action-item" type="button" data-room-act="info">' +
      '<span class="ai-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6.2" stroke="currentColor" stroke-width="1.5"/><path d="M10 9v4M10 7.2v.1" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span>' +
      '<span>이 방 정보<small>위치는 동네 이름과 거리대만 공개돼요</small></span></button>';
    $('#roommenu-list').innerHTML = items;
    $$('#roommenu-list [data-room-act]').forEach(function (b) {
      b.addEventListener('click', function () { runRoomAct(b.getAttribute('data-room-act')); });
    });
    openSheet('sheet-roommenu');
  }

  function runRoomAct(act) {
    var room = currentRoom;
    if (!room) return;
    if (act === 'invite-open') {
      closeSheet('sheet-roommenu');
      openInviteSheet(room);
      return;
    }
    if (act === 'mute') {
      closeSheet('sheet-roommenu');
      var nowMuted = !isRoomMuted(room.id);
      if (nowMuted) {
        state.mutedRooms[room.id] = { at: Date.now(), title: room.title };
      } else {
        delete state.mutedRooms[room.id];
      }
      save();
      if (SERVER.on) api('PUT', '/api/rooms/' + encodeURIComponent(room.id) + '/mute', { muted: nowMuted }).catch(function () {});
      var badge = $('#room-muted');
      if (badge) badge.hidden = !nowMuted;
      renderNotifSettings();
      toast(nowMuted ? '이 방 답장 알림을 껐어요 · 다른 방은 그대로예요' : '이 방 답장 알림을 켰어요');
      return;
    }
    if (act === 'invite') {
      closeSheet('sheet-roommenu');
      var invite = inviteInfo(room);
      if (isTossMiniApp()) { shareInToss(invite); return; }
      copyInviteLink(invite.url).then(function (ok) {
        toast(ok ? COPY_TOAST : '초대 링크를 복사하지 못했어요 · 주소창의 링크를 복사해 주세요');
      });
      return;
    }
    if (act === 'info') {
      closeSheet('sheet-roommenu');
      openRoomInfo(room);
      return;
    }
    if (act === 'leave') {
      closeSheet('sheet-roommenu');
      askConfirm({ title: '방을 나갈까요?', desc: '내 채팅 목록에서 사라집니다. 대화 기록은 이 기기에 남아요.', yes: '나가기' })
        .then(function (ok) {
          if (!ok) return;
          delete state.joined[room.id];
          save();
          if (SERVER.on) api('POST', '/api/rooms/' + encodeURIComponent(room.id) + '/leave', {}).catch(function () {});
          closeRoom();
          renderJoined();
          toast('방에서 나왔어요');
        });
      return;
    }
    if (act === 'delete') {
      closeSheet('sheet-roommenu');
      askConfirm({ title: '방을 삭제할까요?', desc: '방과 대화가 이 기기에서 지워집니다. 되돌릴 수 없어요.', yes: '삭제' })
        .then(function (ok) {
          if (!ok) return;
          function removeLocal() {
            state.rooms = state.rooms.filter(function (r) { return r.id !== room.id; });
            delete state.msgs[room.id];
            delete loadedRooms[room.id];
            delete state.joined[room.id];
            save();
            closeRoom();
            renderHome();
            renderJoined();
            toast('방을 삭제했어요');
          }
          if (SERVER.on) {
            api('DELETE', '/api/rooms/' + encodeURIComponent(room.id)).then(removeLocal).catch(function (e) {
              toast(e && e.status === 403 ? '내가 만든 방만 삭제할 수 있어요' : '방을 삭제하지 못했어요');
            });
            return;
          }
          removeLocal();
        });
    }
  }

  /* ── 방 만들기 ────────────────────────────────────────── */
  var createCat = '동네수다';
  var createRadius = 1000;
  var createMax = null;        // null = 제한 없음, 정수 = 최대 인원
  var createMaxCustom = false; // '직접 입력' 선택 여부

  function maxInputValue() {
    var v = Number($('#room-max-input').value);
    return validMax(v) ? v : null;
  }
  /** 지금 선택된 최대 인원 (null = 제한 없음) */
  function chosenMax() {
    return createMaxCustom ? maxInputValue() : createMax;
  }
  /** 제목·최대 인원이 모두 올바를 때만 방 만들기 버튼 활성화 */
  function updateCreateSubmit() {
    var titleOk = $('#room-title-input').value.trim().length > 0;
    var maxOk = !createMaxCustom || maxInputValue() !== null;
    $('#btn-submit-room').disabled = !(titleOk && maxOk);
  }
  function syncMaxChips() {
    var key = createMaxCustom ? 'custom' : (createMax ? String(createMax) : 'none');
    $$('#create-max .chip').forEach(function (c) {
      var on = c.getAttribute('data-max') === key;
      c.classList.toggle('is-on', on);
      c.setAttribute('aria-pressed', on ? 'true' : 'false');
    });
  }
  function renderMaxHint() {
    var hint = $('#create-max-hint');
    var bad = createMaxCustom && maxInputValue() === null;
    hint.textContent = bad
      ? '2명에서 100명 사이 숫자를 입력해 주세요'
      : '정원이 차면 새 이웃은 들어올 수 없어요 · 2~100명';
    hint.classList.toggle('is-warn', bad);
  }

  var ROOM_LOGIN_MSG = '방 만들기는 로그인한 회원만 이용할 수 있어요';
  function openCreate() {
    if (needsSignup(ROOM_LOGIN_MSG)) return;
    $('#room-title-input').value = '';
    $('#room-intro').value = '';
    createCat = '동네수다';
    createRadius = 1000;
    createMax = null;
    createMaxCustom = false;
    createTags = [];
    syncCreateTagChips();
    $('#room-max-input').value = '';
    $('#create-max-custom').hidden = true;
    syncMaxChips();
    renderMaxHint();
    $$('#create-cats .chip').forEach(function (c) { c.classList.toggle('is-on', c.getAttribute('data-cat') === '동네수다'); });
    $$('#create-radius .seg-btn').forEach(function (b) { b.classList.toggle('is-on', b.getAttribute('data-radius') === '1000'); });
    updateCreateSubmit();
    openSheet('sheet-create');
    setTimeout(function () { $('#room-title-input').focus({ preventScroll: true }); }, 200);
  }

  function createRoom(title, intro) {
    var a = curArea();
    var max = chosenMax();
    if (SERVER.on) {
      var roomPayload = {
        areaKey: a.key, cat: createCat, title: title, intro: intro || '', radius: createRadius,
        maxMembers: max || null, tags: createTags.length ? createTags.slice() : (CAT_TAGS[createCat] || []).slice()
      };
      var gpr = gpsBody();
      for (var rgk in gpr) if (Object.prototype.hasOwnProperty.call(gpr, rgk)) roomPayload[rgk] = gpr[rgk];
      return api('POST', '/api/rooms', roomPayload).then(function (d) {
        var sroom = d && d.room;
        if (!sroom) return null;
        mergeServerRoom(sroom);
        state.joined[sroom.id] = Date.now();
        save();
        filters.radius = 'all';
        filters.cat = '전체';
        if (filters.tag !== '전체' && (sroom.tags || []).indexOf(filters.tag) === -1) filters.tag = '전체';
        syncFilterChips();
        renderHome();
        renderJoined();
        toast('방을 만들었어요 · ' + (max ? '최대 ' + max + '명' : '인원 제한 없음'));
        applyCreateRoomReward(d && d.reward);
        return sroom;
      });
    }
    var room = {
      id: 'r' + Date.now().toString(36),
      areaKey: a.key,
      cat: createCat,
      title: title,
      intro: intro || '',
      radius: createRadius,
      d: rnd(120, Math.max(260, Math.round(createRadius * 0.85))),
      dong: a.dong,
      members: 1,
      maxMembers: max || null,
      demo: false,
      ownerMe: true,
      host: { uid: 'me', nick: state.profile.nick, photo: state.profile.photo, age: state.profile.age, gender: state.profile.gender, bio: state.profile.bio, tags: state.profile.tags },
      tags: createTags.length ? createTags.slice() : (CAT_TAGS[createCat] || []).slice(),
      created: Date.now()
    };
    state.rooms.push(room);
    state.joined[room.id] = Date.now();
    save();
    filters.radius = 'all';
    filters.cat = '전체';
    if (filters.tag !== '전체' && room.tags.indexOf(filters.tag) === -1) filters.tag = '전체';
    syncFilterChips();
    renderHome();
    renderJoined();
    toast('방을 만들었어요 · ' + (max ? '최대 ' + max + '명' : '인원 제한 없음'));
    setTimeout(function () {
      var el = document.querySelector('[data-room-id="' + room.id + '"]');
      if (el) { el.classList.add('is-new'); el.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
    }, 120);
    return room;
  }

  /* ── 시트 공통 ────────────────────────────────────────── */
  function openSheet(id) {
    var w = document.getElementById(id);
    if (!w) return;
    w.hidden = false;
    document.body.style.overflow = 'hidden';
    setTimeout(function () { if (w.querySelector('.sheet')) w.querySelector('.sheet').scrollTop = 0; }, 10);
    syncToastLayer();
    syncFab();
  }
  function closeSheet(id) {
    var w = document.getElementById(id);
    if (!w) return;
    w.hidden = true;
    if (!document.querySelector('.sheet-wrap:not([hidden])') && !document.querySelector('.room-panel.is-open')) {
      document.body.style.overflow = '';
    }
    if (id === 'sheet-confirm' && confirmCb) {
      var cb = confirmCb; confirmCb = null; cb(false);
    }
    syncToastLayer();
    syncFab();
  }
  function closeTopSheet() {
    var open = Array.prototype.slice.call(document.querySelectorAll('.sheet-wrap:not([hidden])'));
    if (!open.length) return false;
    for (var i = open.length - 1; i >= 0; i--) {
      var top = open[i];
      closeSheet(top.id);
      return true;
    }
    return false;
  }
  /** 게스트(비로그인·미가입) = 둘러보기만 가능. 서버 모드에서는 로그인 세션(me) 유무가 기준 */
  function isGuest() {
    if (SERVER.on) return !SERVER.user || state.profile.onboarded !== true;
    return state.profile.onboarded !== true;
  }
  /** 실제 참여·개인 액션 시에만 시작하기(가입) 시트를 띄우고 안내 문구를 보여준다 */
  function needsSignup(msg) {
    if (!isGuest()) return false;
    openWelcome(msg || '둘러보기는 자유롭게 할 수 있어요 · 참여하려면 가입해 주세요');
    return true;
  }
  /** 게스트 둘러보기 UI 상태(입력창 안내 문구·placeholder)를 맞춘다 */
  function syncGuestUi() {
    var guest = isGuest();
    var panel = document.getElementById('room-panel');
    if (panel) panel.classList.toggle('is-guest', guest);
    var input = $('#msg-input');
    if (input) input.placeholder = guest ? '둘러보기 중이에요 · 가입하고 대화에 참여해 보세요' : '동네 이웃에게 인사해 보세요';
    var tInput = $('#talk-comment-input');
    if (tInput) tInput.placeholder = guest ? '가입하고 댓글을 남겨 보세요' : '이웃에게 한마디 남겨 주세요';
  }
  function askConfirm(opts) {
    $('#confirm-title').textContent = opts.title || '확인';
    $('#confirm-desc').textContent = opts.desc || '';
    var yes = $('#confirm-yes');
    yes.textContent = opts.yes || '확인';
    return new Promise(function (resolve) {
      confirmCb = resolve;
      openSheet('sheet-confirm');
    });
  }

  var toastTimer = null;
  /** 열린 시트/채팅방에 따라 토스트 위치를 다시 정함 (시트 버튼을 가리지 않게) */
  function syncToastLayer() {
    var t = $('#toast');
    if (!t) return;
    t.classList.toggle('is-over-panel', !!document.querySelector('.room-panel.is-open'));
    t.classList.toggle('is-over-sheet', !!document.querySelector('.sheet-wrap:not([hidden])'));
  }
  function toast(msg, ms) {
    var t = $('#toast');
    t.textContent = msg;
    t.classList.add('is-on');
    syncToastLayer();
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('is-on'); }, ms || 2400);
  }

  /* ── 공유하기 (초대 링크) ────────────────────────────────
     · 일반 웹/모바일: navigator.share 공유 시트 → 미지원(PC 등)은 클립보드 복사
     · 토스 미니앱 브리지 감지 시: 외부 URL(dtalk.apexscalping.com)을 직접 공유하지 않고
       shareInToss() 훅으로 분기 (추후 @apps-in-toss 공식 공유 API 연결 자리) */
  function isTossMiniApp() {
    try {
      if (window.__DTALK_TOSS_MINIAPP__ === true) return true;
      if (window.__TOSS_MINIAPP__ || window.__APPS_IN_TOSS__ || window.AppsInToss || window.appsInToss) return true;
      return /AppsInToss|TossMiniApp|TossApp|TossWebView/i.test(navigator.userAgent || '');
    } catch (e) { return false; }
  }
  /** 토스 미니앱 환경 전용 공유 훅 — 지금은 안내만 표시하고 외부 URL 을 공유하지 않는다 */
  function shareInToss(payload) {
    try { window.dispatchEvent(new CustomEvent('dongnetalk:share-in-toss', { detail: payload })); } catch (e) {}
    toast('토스 미니앱에서는 공유 기능을 준비 중이에요');
    return false;
  }
  /** 초대 링크 주소 — 현재 동네(?area=)와, 방 화면이면 그 방(?room=)까지 바로 열리게 담는다 */
  function inviteUrlFor(room) {
    var ak = (room && room.areaKey) ? room.areaKey : state.areaKey;
    var params = [];
    if (ak) params.push('area=' + encodeURIComponent(ak));
    if (room && room.id) params.push('room=' + encodeURIComponent(room.id));
    var base = location.origin + location.pathname;
    return base + (params.length ? '?' + params.join('&') : '');
  }
  /** 공유·문자 페이로드용 한 줄 정리 — 줄바꿈·탭·연속 공백을 없애고 과도한 길이를 자른다 */
  function shareSafeText(v, max) {
    var s = String(v == null ? '' : v).replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    var lim = max || 60;
    return s.length > lim ? s.slice(0, lim) : s;
  }
  function inviteInfo(roomOverride) {
    var room = roomOverride || currentRoom || null;
    var a = room && room.areaKey ? areaByKey(room.areaKey) : (curArea() || {});
    var seen = {};
    var areaName = [a.city, a.district, a.dong].filter(function (x) {
      if (!x || seen[x]) return false;
      seen[x] = true;
      return true;
    }).join(' ');
    var url = inviteUrlFor(room);
    var roomTitle = room ? shareSafeText(room.title, 40) : '';
    var where = shareSafeText(areaName || '우리 동네', 30);
    return {
      areaName: areaName,
      roomId: room ? room.id : '',
      url: url,
      title: roomTitle ? ('동네톡 · ' + roomTitle + ' 초대') : ('동네톡 · ' + where + ' 오픈채팅'),
      // 네이티브 공유가 거부하지 않도록 줄바꿈·특수 괄호 없이 한 줄로 깔끔하게
      text: roomTitle
        ? (where + ' 이웃들이 모이는 동네톡 · ' + roomTitle + ' 방에 초대해요! 아래 링크를 누르면 바로 입장돼요.')
        : (where + ' 이웃들이 모이는 동네 오픈채팅 동네톡에 초대해요! 아래 링크를 누르면 바로 입장돼요.')
    };
  }
  /** 문자(SMS) 앱으로 초대 문구+링크를 바로 보내는 링크. 외부 URL 이므로 토스 미니앱에서는 만들지 않는다 */
  function inviteSmsHref(info) {
    if (isTossMiniApp()) return '';
    return 'sms:?body=' + encodeURIComponent(info.text + ' ' + info.url);
  }
  /** 클립보드 API 가 막힌 환경(textarea + execCommand)용 복사 폴백 */
  function copyInviteText(text) {
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.top = '-1000px';
      ta.style.left = '-1000px';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      try { ta.setSelectionRange(0, text.length); } catch (e) {}
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      return ok;
    } catch (e) { return false; }
  }
  function copyInviteLink(url) {
    return new Promise(function (resolve) {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(url).then(function () { resolve(true); }, function () { resolve(copyInviteText(url)); });
      } else {
        resolve(copyInviteText(url));
      }
    });
  }
  var COPY_TOAST = '초대 링크를 복사했어요. 원하는 곳에 붙여넣기 하세요';
  var shareInFlight = false; // 네이티브 공유 창이 떠 있는 동안 중복 호출(InvalidStateError) 방지
  var shareInFlightAt = 0;   // 공유 시작 시각 — Promise 가 끝나지 않은 채 오래 남으면(stuck) 가드를 자동 해제
  var SHARE_INFLIGHT_STALE_MS = 15000;
  var lastShareDiag = '';    // 마지막 공유 실패 진단 코드 — window.__dongneTalk.shareDiag() 로만 노출
  function isShareAbort(err) {
    return !!(err && (err.name === 'AbortError' || err.code === 20));
  }
  /** 공유 실패 진단용 짧은 코드 — DOMException/TypeError 의 name (예: NotAllowedError·TypeError·DataError·InvalidStateError) */
  function shareErrCode(err) {
    if (!err) return 'unknown';
    var n = err.name || (typeof err === 'string' ? err : '') || (err.code ? ('code' + err.code) : 'Error');
    return String(n).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 24) || 'Error';
  }
  /** navigator.canShare 가 있으면 사전 검증한다. 없거나 던지면 일단 시도한다 */
  function canShareData(data) {
    try {
      if (typeof navigator.canShare === 'function') return !!navigator.canShare(data);
    } catch (e) {}
    return true;
  }
  /** navigator.share 를 동기로 부르고 항상 Promise 로 돌려준다 — 동기 throw(TypeError·DataError·NotAllowedError)도 거부로 바꾼다 */
  function callNavigatorShare(data) {
    try {
      var p = navigator.share(data);
      return (p && typeof p.then === 'function') ? p : Promise.resolve();
    } catch (err) {
      return Promise.reject(err);
    }
  }
  /** 공유 실패 → 클립보드 복사 + 안내 토스트.
      reason 에는 실패한 분기의 짧은 진단 코드를 넘긴다 — 토스트에는 붙이지 않고 lastShareDiag(shareDiag()) 에만 남긴다.
      예) 토스트 '초대 링크를 복사했어요. 원하는 곳에 붙여넣기 하세요' / lastShareDiag 'NotAllowedError' */
  function copyInviteFallback(info, reason) {
    lastShareDiag = String(reason || 'unknown').slice(0, 48);
    copyInviteLink(info.url).then(function (ok) {
      toast(ok ? COPY_TOAST : '초대 링크를 복사하지 못했어요 · 주소창의 링크를 복사해 주세요');
    });
  }
  /** 초대 공유 — 첫 호출은 클릭 이벤트의 동기 콜스택 안에서 즉시 실행해 사용자 활성화(user gesture)를 유지한다.
      · 1차: { title, text, url } (canShare 사전 검증)
      · 취소(AbortError)가 아닌 실패(TypeError·DataError·NotAllowedError·InvalidStateError 등)면
        최소 페이로드 { url } 로 1회 재시도 (title·text·특수문자·길이 때문에 거부된 경우 구제)
        ⚠ 이 재시도는 비동기 .then() 안에서 실행돼 user activation 이 이미 소비된 뒤라
          Chromium 계열(삼성 인터넷 포함)에서는 'NotAllowedError' 로 거절될 수 있다.
          그래서 실패 코드는 '1차/2차' 로 함께 표기한다 — 예) NotAllowedError/NotAllowedError
      · 그래도 실패하거나 navigator.share 미지원이면 클립보드 복사 + 안내 토스트(진단 코드는 shareDiag() 에만 기록)
      · 모든 실패 분기(no-api · cant-share · 1차/2차 오류 코드 · shareInFlight stuck)는 copyInviteFallback(info, 코드) 로 진단 코드를 남긴다 */
  function shareInvite(roomOverride) {
    var info = inviteInfo(roomOverride);
    if (isTossMiniApp()) return shareInToss(info);
    if (shareInFlight) {
      // 공유 창이 떠 있는 동안의 중복 클릭은 무시한다. 단 15초가 넘도록 안 끝났으면
      // Promise 가 영영 안 끝난 stuck 상태로 보고 가드를 풀어 한 번 더 시도하게 한다.
      if (Date.now() - shareInFlightAt < SHARE_INFLIGHT_STALE_MS) return false;
      shareInFlight = false;
      shareInFlightAt = 0;
    }
    if (typeof navigator.share !== 'function') {
      copyInviteFallback(info, 'no-api');
      return true;
    }
    var full = { title: info.title, text: info.text, url: info.url };
    var minimal = { url: info.url };
    var payload = canShareData(full) ? full : (canShareData(minimal) ? minimal : null);
    if (!payload) {
      copyInviteFallback(info, 'cant-share');
      return true;
    }
    var triedFull = payload === full;
    shareInFlight = true;
    shareInFlightAt = Date.now();
    callNavigatorShare(payload).then(function () {
      // 공유 시트가 열렸어요 — 별도 토스트 없이 조용히 마무리
      shareInFlight = false;
      shareInFlightAt = 0;
    }, function (err) {
      shareInFlight = false;
      shareInFlightAt = 0;
      // 사용자가 공유 창을 취소한 경우(AbortError)는 에러 토스트·복사 없이 조용히 닫기
      if (isShareAbort(err)) return;
      var code1 = shareErrCode(err);
      if (!triedFull) { copyInviteFallback(info, code1); return; }
      if (!canShareData(minimal)) { copyInviteFallback(info, code1 + '/cant-share'); return; }
      shareInFlight = true;
      shareInFlightAt = Date.now();
      callNavigatorShare(minimal).then(function () {
        shareInFlight = false;
        shareInFlightAt = 0;
      }, function (err2) {
        shareInFlight = false;
        shareInFlightAt = 0;
        if (isShareAbort(err2)) return;
        copyInviteFallback(info, code1 + '/' + shareErrCode(err2));
      });
    });
    return true;
  }

  /* ── 플로팅 메뉴 (공유하기 · 새 방 만들기 · 토크 쓰기) ──── */
  function setFabOpen(open) {
    var menu = $('#fab-menu');
    var btn = $('#fab-btn');
    var wrap = $('#fab-wrap');
    if (!menu || !btn || !wrap) return;
    menu.hidden = !open;
    wrap.classList.toggle('is-open', open);
    btn.setAttribute('aria-expanded', open ? 'true' : 'false');
    btn.setAttribute('aria-label', open ? '빠른 메뉴 닫기' : '빠른 메뉴 열기');
  }
  function isFabOpen() {
    var menu = $('#fab-menu');
    return !!(menu && !menu.hidden);
  }
  /** 홈 탭에서만 보이고, 채팅방·시트가 열려 있으면 숨긴다 */
  function syncFab() {
    var wrap = $('#fab-wrap');
    if (!wrap) return;
    var homeOn = !!($('#view-home') && $('#view-home').classList.contains('is-active'));
    var roomOpen = !!($('#room-panel') && $('#room-panel').classList.contains('is-open'));
    var sheetOpen = !!document.querySelector('.sheet-wrap:not([hidden])');
    var show = homeOn && !roomOpen && !sheetOpen;
    wrap.hidden = !show;
    if (!show) setFabOpen(false);
  }

  /* ── 답장·댓글 알림 — 권한 · 인앱 배너 · 기기 알림 ────
     지금은 데모: 내 기기에서 테스트 알림만 띄웁니다.
     홈서버 + Web Push(VAPID)를 붙이면 sw.js의 push 핸들러가 같은 showNotification 경로를 씁니다. */
  var NOTIF = (typeof window !== 'undefined' && 'Notification' in window) ? window.Notification : null;

  function notifPermission() {
    if (!NOTIF) return 'unsupported';
    var p = NOTIF.permission;
    return (p === 'granted' || p === 'denied') ? p : 'default';
  }
  function notifPermLabel(p) {
    if (p === 'granted') return '허용됨';
    if (p === 'denied') return '차단됨';
    if (p === 'unsupported') return '미지원';
    return '미설정';
  }
  /** 알림 설정이 켜져 있는지 — 기기 알림은 권한이 허용된 때만, 인앱 배너는 항상 */
  function pushWanted() {
    return !!(state.profile && state.profile.pushEnabled === true);
  }
  function isRoomMuted(roomId) {
    return !!(state.mutedRooms && state.mutedRooms[roomId]);
  }
  function mutedRoomCount() {
    return Object.keys(state.mutedRooms || {}).length;
  }

  /* ── 안 읽은 메시지 배지 (방별 lastRead · unread) ──────────────
     · lastRead[roomId] : 내가 그 방을 마지막으로 읽은 시각(ms)
     · unread[roomId]   : 아직 안 읽은 메시지 개수 (방에 들어가면 0으로 초기화) */
  function unreadOf(roomId) {
    var n = Number(state.unread && state.unread[roomId]);
    return n > 0 ? Math.floor(n) : 0;
  }
  function totalUnread() {
    var total = 0;
    Object.keys(state.unread || {}).forEach(function (k) {
      if (findRoom(k)) total += unreadOf(k);
    });
    return total;
  }
  function renderUnreadBadges() {
    var total = totalUnread();
    var badge = $('#unread-badge');
    if (badge) {
      badge.hidden = total <= 0;
      badge.textContent = total > 99 ? '99+' : String(total);
    }
  }
  /** 방을 읽음 처리 — 방을 열거나 보고 있는 중 메시지가 오면 호출 */
  function markRoomRead(roomId, ts) {
    if (!roomId) return;
    var prev = Number(state.lastRead && state.lastRead[roomId]) || 0;
    var t = Math.max(Date.now(), Number(ts) || 0);
    if (!state.lastRead) state.lastRead = {};
    if (t > prev) state.lastRead[roomId] = t;
    if (state.unread && state.unread[roomId]) delete state.unread[roomId];
    save();
    renderUnreadBadges();
  }
  /** 보고 있지 않은 방에 새 메시지가 올 때마다 안 읽은 개수 +1 */
  function bumpUnread(roomId, ts) {
    if (!roomId) return;
    if (!state.unread || typeof state.unread !== 'object') state.unread = {};
    state.unread[roomId] = unreadOf(roomId) + 1;
    save();
  }
  /** 서버에서 방 목록을 새로 불러왔을 때 — 마지막으로 읽은 뒤 새 메시지가 있으면 최소 1개 표시 */
  function syncUnreadFromRooms() {
    if (!SERVER.on) return;
    (state.rooms || []).forEach(function (r) {
      if (!r || r._source !== 'server') return;
      var lr = Number(state.lastRead && state.lastRead[r.id]) || 0;
      if (!lr && !(state.joined && state.joined[r.id])) return;
      var lm = (r.lastMessage && r.lastMessage.ts) ? Number(r.lastMessage.ts) : 0;
      if (lm > lr && unreadOf(r.id) < 1) {
        if (!state.unread || typeof state.unread !== 'object') state.unread = {};
        state.unread[r.id] = 1;
      }
    });
  }

  /** 내 정보 → 답장·댓글 알림 카드의 권한 상태·토글·음소거 개수 표시 */
  function renderNotifSettings() {
    var toggle = $('#btn-notif-toggle');
    if (!toggle) return;
    var perm = notifPermission();
    var on = pushWanted();
    toggle.setAttribute('aria-checked', on ? 'true' : 'false');
    toggle.setAttribute('aria-label', on ? '답장·댓글 푸시 알림 끄기' : '답장·댓글 푸시 알림 켜기');
    toggle.setAttribute('aria-disabled', perm === 'unsupported' ? 'true' : 'false');

    var badge = $('#notif-perm-badge');
    if (badge) {
      badge.textContent = notifPermLabel(perm);
      badge.className = 'perm-badge' + (perm === 'granted' ? ' is-on' : perm === 'denied' ? ' is-blocked' : perm === 'default' ? ' is-warn' : '');
    }
    var sub = $('#notif-perm-sub');
    if (sub) {
      sub.textContent =
        perm === 'granted'
          ? (on ? '브라우저 알림 허용됨 · 기기 알림과 앱 안 배너로 알려드려요' : '브라우저 알림 허용됨 · 켜면 답장 알림이 와요')
          : perm === 'denied'
            ? (on ? '기기 알림은 차단됨 · 앱 안 배너로 알려드려요' : '브라우저에서 알림을 차단했어요 · 켜면 앱 안 배너로 알려드려요')
            : perm === 'unsupported'
              ? '이 브라우저는 기기 알림을 지원하지 않아요 · 앱 안 배너로 알려드려요'
              : (on ? '알림 권한이 아직 없어요 · 앱 안 배너로 알려드려요' : '아직 권한을 요청하지 않았어요 · 켜면 브라우저에 물어봐요');
    }
    var mute = $('#notif-mute-count');
    if (mute) {
      var n = mutedRoomCount();
      mute.textContent = n ? '알림 끈 방 ' + n + '개' : '알림 끈 방 없음';
    }
  }

  function switchPushOn() {
    state.profile.pushEnabled = true;
    state.profile.pushAt = Date.now();
    save();
    renderNotifSettings();
  }

  function applyPushPermission(p) {
    renderNotifSettings();
    if (p === 'granted') {
      if (SERVER.on) setupPushSubscription();
      toast('답장·댓글 알림을 켰어요 · 테스트 버튼으로 확인해 보세요');
    } else if (p === 'denied') {
      toast('기기 알림은 차단됐어요 · 앱 안 배너로 알려드릴게요');
    } else {
      toast('알림은 켰어요 · 기기 알림은 브라우저 권한을 허용해야 와요');
    }
  }

  function togglePushNotifications() {
    if (pushWanted()) {                        // 켜져 있으면 끄기
      state.profile.pushEnabled = false;
      save();
      if (SERVER.on) serverUnsubscribePush();
      renderNotifSettings();
      hidePushPrompt();
      toast('답장·댓글 알림을 껐어요 · 앱 안 배너도 오지 않아요');
      return;
    }
    enablePush();
  }

  /** AndroidBridge.notifyState() — 자체 백그라운드 알림 상태(on/off/permission_denied/logged_out). 구버전 APK 는 '' */
  function androidPushState() {
    try {
      if (window.AndroidBridge && typeof window.AndroidBridge.notifyState === 'function') {
        return String(window.AndroidBridge.notifyState() || '');
      }
    } catch (e) {}
    return '';
  }
  /** AndroidBridge.isNativePushActive() — 자체 백그라운드 알림이 실제로 켜져 있는지 */
  function androidNativePushActive() {
    try {
      if (window.AndroidBridge && typeof window.AndroidBridge.isNativePushActive === 'function') {
        return window.AndroidBridge.isNativePushActive() === true;
      }
    } catch (e) {}
    return false;
  }

  /** 알림 켜기 한 번에 — 권한 요청 → GET /api/push/vapid-public-key → POST /api/push/subscribe */
  function enablePush() {
    if (isAndroidApp()) {
      // Android APK v1.0.1+: 자체 백그라운드 알림 서비스 상태에 맞춘 안내 (구버전 APK 는 준비 중 문구 유지)
      if (androidNativePushActive()) {
        hidePushPrompt();
        toast('백그라운드 알림이 켜져 있어요');
        return;
      }
      var ast = androidPushState();
      if (ast === 'permission_denied') {
        toast('설정에서 동네톡 알림 권한을 허용해 주세요');
      } else if (ast) {
        toast('동네톡 백그라운드 알림');
      } else {
        toast('네이티브 푸시 연동 준비 중이에요');
      }
      return;
    }
    switchPushOn();
    var perm = notifPermission();
    if (perm !== 'default') {
      applyPushPermission(perm);
      if (perm === 'granted') hidePushPrompt();
      return;
    }
    var handled = false;
    function done(p) {
      if (handled) return;
      handled = true;
      applyPushPermission(p);
      if (p === 'granted') hidePushPrompt();
    }
    try {
      var ret = NOTIF.requestPermission(done);
      if (ret && typeof ret.then === 'function') {
        ret.then(done, function () { done(notifPermission()); });
      }
    } catch (e) {
      done(notifPermission());
    }
  }

  /* ── 알림 켜기 원탭 안내 배너 (웹/PWA 전환율 개선) ────────────── */
  var PUSH_PROMPT_KEY = 'dongnetalk.pushPromptDismissedAt';
  var PUSH_PROMPT_SNOOZE_MS = 7 * 24 * 3600 * 1000;   // 닫으면 7일간 다시 안 띄움
  function isAndroidApp() {
    return typeof window !== 'undefined' && !!window.AndroidBridge;
  }
  function pushPromptDismissed() {
    try {
      var t = Number(localStorage.getItem(PUSH_PROMPT_KEY) || 0);
      return t > 0 && (Date.now() - t) < PUSH_PROMPT_SNOOZE_MS;
    } catch (e) { return false; }
  }
  function hidePushPrompt() {
    var el = $('#push-prompt');
    if (el) el.hidden = true;
  }
  function dismissPushPrompt() {
    try { localStorage.setItem(PUSH_PROMPT_KEY, String(Date.now())); } catch (e) {}
    hidePushPrompt();
  }
  /** 방에 입장하거나 메시지를 보낸 직후 한 번 띄우는 한 줄 안내 배너 */
  function maybeShowPushPrompt() {
    var el = $('#push-prompt');
    if (!el) return;
    if (!SERVER.on || IS_TOSS_MINIAPP || isGuest() || !SERVER.user) return;
    if (pushPromptDismissed()) return;
    var txt = $('#push-prompt-text');
    var sub = $('#push-prompt-sub');
    var onBtn = $('#push-prompt-on');
    if (isAndroidApp()) {
      // Android APK: 웹 푸시 권한 안내 대신 자체 백그라운드 알림 서비스 상태를 보여준다
      if (androidNativePushActive()) { el.hidden = true; return; }
      if (onBtn) onBtn.hidden = true;
      var ast = androidPushState();
      if (ast === 'permission_denied') {
        if (txt) txt.textContent = '설정에서 동네톡 알림 권한을 허용해 주세요';
        if (sub) sub.textContent = '권한을 허용하면 새 메시지를 백그라운드에서 알려드려요';
      } else if (ast) {
        if (txt) txt.textContent = '동네톡 백그라운드 알림';
        if (sub) sub.textContent = '앱을 열면 새 메시지를 백그라운드에서 알려드려요';
      } else {
        if (txt) txt.textContent = '네이티브 푸시 연동 준비 중';
        if (sub) sub.textContent = '앱 알림 연동이 완료되면 여기서 바로 켤 수 있어요';
      }
      el.hidden = false;
      el.classList.add('is-on');
      return;
    }
    var perm = notifPermission();
    if (perm === 'unsupported' || perm === 'denied') { el.hidden = true; return; }
    if (state.profile.pushEnabled === true && perm === 'granted') { el.hidden = true; return; }
    if (onBtn) onBtn.hidden = false;
    if (txt) txt.textContent = '새 메시지 알림 받기';
    if (sub) sub.textContent = '방에 새 메시지가 오면 바로 알려드려요';
    el.hidden = false;
    el.classList.add('is-on');
  }

  /** 알림에 넣을 방(지금 방 → 참여한 방 → 데모 방 순) */
  function pickNotifRoom() {
    if (currentRoom) return currentRoom;
    var ids = Object.keys(state.joined || {});
    for (var i = 0; i < ids.length; i++) {
      var r = findRoom(ids[i]);
      if (r) return r;
    }
    if (SERVER.on) { var srvList = allRooms(state.areaKey); return srvList[0] || loungeRoom(state.areaKey); }
    var demo = demoRoomsFor(state.areaKey);
    return demo[0] || loungeRoom(state.areaKey);
  }

  function notifSample(room) {
    var others = visibleMessages(room).filter(function (m) { return m.uid !== 'me'; });
    var last = others[others.length - 1];
    var nick = last ? last.nick : '동네지기';
    var text = pick(DEMO_REPLIES[room.cat] || DEMO_REPLIES['동네수다']);
    return { roomId: room.id, roomTitle: room.title, nick: nick, text: text };
  }

  /** 알림 미리보기 카드(내 정보) — 권한이 없어도 모양을 확인할 수 있게 */
  function renderNotifPreview(s) {
    var box = $('#notif-preview');
    if (!box) return;
    var title = $('#notif-preview-title');
    if (title) title.textContent = s.roomTitle || '동네톡';
    var text = $('#notif-preview-text');
    if (text) text.textContent = (s.nick ? s.nick + ': ' : '') + s.text;
    box.hidden = false;
    box.style.animation = 'none';
    void box.offsetWidth;
    box.style.animation = '';
    box.classList.add('is-on');
  }

  /** 앱 상단 인앱 알림 배너 (누르면 그 방으로 이동) */
  function showInAppNotif(s) {
    var bar = $('#inapp-notif');
    if (!bar) return;
    bar.setAttribute('data-room', s.roomId || '');
    var roomEl = $('#inapp-room');
    if (roomEl) roomEl.textContent = s.roomTitle || '동네톡';
    var txt = $('#inapp-text');
    if (txt) txt.textContent = (s.nick ? s.nick + ': ' : '') + (s.text || '새 답장이 도착했어요');
    paintAvatar($('#inapp-avatar'), s.nick || '동', null);
    bar.hidden = false;
    bar.classList.remove('is-on');
    void bar.offsetWidth;
    bar.classList.add('is-on');
    if (inappTimer) clearTimeout(inappTimer);
    inappTimer = setTimeout(hideInAppNotif, INAPP_NOTIF_MS);
  }  function hideInAppNotif() {
    var bar = $('#inapp-notif');
    if (!bar) return;
    if (inappTimer) { clearTimeout(inappTimer); inappTimer = null; }
    bar.classList.remove('is-on');
    bar.setAttribute('data-room', '');
    setTimeout(function () { if (!bar.classList.contains('is-on')) bar.hidden = true; }, 260);
  }

  function notificationUrl(s) {
    var base = location.pathname;
    if (s.roomId) return base + '?room=' + encodeURIComponent(s.roomId);
    if (s.talkId) return base + '?talk=' + encodeURIComponent(s.talkId);
    return base;
  }

  function webNotification(title, opts) {
    try {
      if (!NOTIF) return false;
      var n = new NOTIF(title, opts);
      n.onclick = function () {
        try { window.focus(); } catch (e) {}
        if (opts.data && opts.data.roomId) openRoom(opts.data.roomId);
        try { n.close(); } catch (e) {}
      };
      setTimeout(function () { try { n.close(); } catch (e) {} }, 9000);
      return true;
    } catch (e) { return false; }
  }

  /** 권한이 허용된 경우에만 실제 기기 알림 — 서비스워커가 있으면 showNotification, 없으면 Notification */
  var sysNotifCooldown = {};   // roomId -> 마지막 기기 알림 시각 (Web Push 와 겹침 방지)
  function showSystemNotificationThrottled(s) {
    var key = s.roomId || s.talkId || 'demo';
    var t = Date.now();
    if (t - (sysNotifCooldown[key] || 0) < 20000) return false;
    sysNotifCooldown[key] = t;
    return showSystemNotification(s);
  }
  function showSystemNotification(s) {
    if (notifPermission() !== 'granted') return false;
    var title = s.roomTitle ? '동네톡 · ' + s.roomTitle : '동네톡';
    var opts = {
      body: (s.nick ? s.nick + ': ' : '') + (s.text || '새 답장이 도착했어요'),
      tag: 'dongnetalk-reply-' + (s.roomId || s.talkId || 'demo'),
      renotify: true,
      icon: 'icon-192.png',
      badge: 'icon-192.png',
      data: { roomId: s.roomId || '', talkId: s.talkId || '', url: notificationUrl(s) }
    };
    try {
      if (navigator.serviceWorker && navigator.serviceWorker.ready) {
        var settled = false;
        var guard = setTimeout(function () {
          if (settled) return;
          settled = true;
          webNotification(title, opts);
        }, 600);
        navigator.serviceWorker.ready.then(function (reg) {
          if (settled) return;
          settled = true;
          clearTimeout(guard);
          reg.showNotification(title, opts).catch(function () { webNotification(title, opts); });
        }, function () {
          if (settled) return;
          settled = true;
          clearTimeout(guard);
          webNotification(title, opts);
        });
        return true;
      }
    } catch (e) { /* 아래 Notification 폴백 */ }
    return webNotification(title, opts);
  }

  /** 답장 알림 테스트 — 권한이 없어도 토스트·배너·미리보기로 확인 */
  function testReplyNotification() {
    var room = pickNotifRoom();
    if (!room) { toast('알림을 미리 볼 방이 없어요 · 먼저 방에 들어가 보세요'); return; }
    var s = notifSample(room);
    renderNotifPreview(s);
    showInAppNotif(s);
    var sent = showSystemNotification(s);
    if (SERVER.on) api('POST', '/api/push/test', {}).catch(function () {});
    if (sent) toast('테스트 알림을 보냈어요 · 화면 위 배너와 기기 알림을 확인해 보세요');
    else toast('알림 미리보기예요 · 기기 알림은 브라우저 권한을 허용해야 와요');
  }

  /** 링크 파라미터(?room= / ?talk= / ?area=) 읽기 */
  function readEntryParams() {
    var out = { roomId: '', talkId: '', areaKey: '', roomMissing: false };
    try {
      var q = new URLSearchParams(location.search || '');
      out.roomId = q.get('room') || '';
      out.talkId = q.get('talk') || '';
      out.areaKey = q.get('area') || '';
    } catch (e) {}
    return out;
  }
  var entryLink = null;   // 시작 시 링크 파라미터로 이미 처리한 방 (중복 조회·안내 방지)

  /** 현재 동네만 바꾼다 — 서버 동네 목록 로딩 전이라 아직 AREAS 에 없는 동적 동네 키도 그대로 받아 둔다 */
  function switchAreaLocal(key) {
    if (!key || typeof key !== 'string') return false;
    state.areaKey = key;
    state.areaMode = 'manual';
    save();
    return true;
  }

  /** 링크로 들어온 방·토크를 연다.
     ?room= 이면 그 방이 있는 동네로 전환해 방을 바로 연다(비로그인 둘러보기 포함). */
  function applyDeepLink() {
    var q = null;
    try { q = new URLSearchParams(location.search || ''); } catch (e) { q = null; }
    if (!q) return false;
    var roomId = q.get('room');
    var talkId = q.get('talk');
    if (roomId) {
      if (entryLink && entryLink.roomId === roomId && entryLink.roomMissing) return false;
      if (findRoom(roomId)) { openRoom(roomId); return true; }
      if (SERVER.on) {
        api('GET', '/api/rooms/' + encodeURIComponent(roomId) + areaQuery()).then(function (d) {
          if (d && d.room) {
            if (d.room.areaKey && d.room.areaKey !== state.areaKey) {
              // 동네·GPS와 상관없이 초대한 방이 있는 동네로 전환
              switchAreaLocal(d.room.areaKey);
              serverAreaChanged(d.room.areaKey);
            }
            mergeServerRoom(d.room);
            openRoom(roomId);
          } else toast('초대한 방을 찾지 못했어요');
        }).catch(function () { toast('초대한 방을 찾지 못했어요'); });
        return true;
      }
      toast('초대한 방을 찾지 못했어요');
      return false;
    }
    if (talkId) {
      if (findTalk(talkId)) { openTalkDetail(talkId); return true; }
      if (SERVER.on) {
        api('GET', '/api/talks/' + encodeURIComponent(talkId)).then(function (d) {
          if (d && d.talk) { d.talk._source = 'server'; if (!findTalk(talkId)) state.talks.push(d.talk); openTalkDetail(talkId); }
          else toast('알림에 있던 토크를 찾지 못했어요');
        }).catch(function () { toast('알림에 있던 토크를 찾지 못했어요'); });
        return true;
      }
      toast('알림에 있던 토크를 찾지 못했어요');
    }
    return false;
  }

  /* ── 지역 이동 ────────────────────────────────────────── */
  /** 시·도 + 시·군·구 + 동을 겹치지 않게 이어 붙인 표시 이름 */
  function areaFullLabel(a) {
    if (!a) return '';
    var parts = [];
    [a.city, a.district, a.dong].forEach(function (v) {
      v = String(v || '').trim();
      if (v && parts[parts.length - 1] !== v) parts.push(v);
    });
    return parts.join(' ');
  }
  /** 받침 유무에 따라 '으로' / '로' 조사를 고른다 (예: 성정동으로, 해운대구로) */
  function josaRo(label) {
    var s = String(label || '');
    var code = s.charAt(s.length - 1).charCodeAt(0);
    if (code >= 0xAC00 && code <= 0xD7A3 && (code - 0xAC00) % 28 !== 0) return '으로';
    return '로';
  }

  function renderAreaList() {
    var gpsEl = $('#area-gps');
    var itemsEl = $('#area-items');
    if (!gpsEl || !itemsEl) return;
    gpsEl.innerHTML = '<button class="area-item' + (state.areaMode === 'gps' ? ' is-on' : '') + '" type="button" data-area="__gps">' +
      '<span class="area-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="2.6" stroke="currentColor" stroke-width="1.5"/><circle cx="10" cy="10" r="6.2" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2.4 2.4"/><path d="M10 2.4v2M10 15.6v2M2.4 10h2M15.6 10h2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg></span>' +
      '<span class="area-main"><span class="area-name">현재 GPS 위치 <span class="area-tag">자동</span></span>' +
      '<span class="area-sub">권한을 허용하면 전국 어디서든 가까운 동네로 찾아가요</span></span>' +
      '<span class="area-check"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 10.4 8.4 14 15 6.6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
    '</button>';

    itemsEl.innerHTML = AREAS.map(function (a) {
      var on = state.areaMode === 'manual' && state.areaKey === a.key;
      var sub = areaLabel(a);
      return '<button class="area-item' + (on ? ' is-on' : '') + '" type="button" data-area="' + esc(a.key) + '">' +
        '<span class="area-ic"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 17.6s5.4-4.7 5.4-8.7A5.4 5.4 0 0 0 4.6 8.9c0 4 5.4 8.7 5.4 8.7Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><circle cx="10" cy="8.7" r="1.9" stroke="currentColor" stroke-width="1.5"/></svg></span>' +
        '<span class="area-main"><span class="area-name">' + esc(a.dong) + '</span>' +
        '<span class="area-sub">' + esc(sub) + ' · ' + a.online + '명 접속 중</span></span>' +
        '<span class="area-check"><svg viewBox="0 0 20 20" aria-hidden="true"><path d="M5 10.4 8.4 14 15 6.6" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"/></svg></span>' +
      '</button>';
    }).join('');

    $$('#area-gps .area-item').forEach(function (b) {
      b.addEventListener('click', function () { selectArea(b.getAttribute('data-area')); });
    });
    $$('#area-items .area-item').forEach(function (b) {
      b.addEventListener('click', function () { selectArea(b.getAttribute('data-area')); });
    });
  }

  /* ── 전국 지역 검색 · 주소록(시·도 → 시·군·구 → 읍·면·동) 선택 ── */
  var areaRegions = null;          // /api/areas/regions 결과 { sido: [...] }
  var areaRegionsLoading = false;
  var areaRegionsError = false;
  var areaSearchTimer = null, areaSearchSeq = 0, areaSearchItems = [];
  var dongSearchTimer = null, dongSearchSeq = 0, dongSearchItems = [];
  var areaHier = { sido: '', sigungu: '', dongPick: null, busy: false };

  function areaKindLabel(kind) {
    if (kind === 'area') return '동네';
    if (kind === 'region') return '지역';
    return '장소';
  }

  function areaResultRow(it, picked, idx) {
    var kind = it.kind || 'place';
    var icon = kind === 'area'
      ? '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M10 17.6s5.4-4.7 5.4-8.7A5.4 5.4 0 0 0 4.6 8.9c0 4 5.4 8.7 5.4 8.7Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><circle cx="10" cy="8.7" r="1.9" stroke="currentColor" stroke-width="1.5"/></svg>'
      : kind === 'region'
        ? '<svg viewBox="0 0 20 20" aria-hidden="true"><path d="M4 5.5h12M4 10h12M4 14.5h8" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/></svg>'
        : '<svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="2.4" stroke="currentColor" stroke-width="1.5"/><circle cx="10" cy="10" r="6" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2.2 2.2"/></svg>';
    return '<button class="area-result' + (picked ? ' is-picked' : '') + '" type="button" role="option" data-idx="' + (typeof idx === 'number' ? idx : '') + '" data-kind="' + esc(kind) + '" data-ref="' + esc(it.ref || '') + '" data-key="' + esc(it.key || '') + '">' +
      '<span class="area-result-ic">' + icon + '</span>' +
      '<span class="area-result-main"><span class="area-result-title">' + esc(it.title || it.dong || '') + '</span>' +
      '<span class="area-result-sub">' + esc(it.sub || it.label || '') + '</span></span>' +
      '<span class="area-kind is-' + esc(kind) + '">' + areaKindLabel(kind) + '</span>' +
    '</button>';
  }

  function renderAreaSearchResults(items, q) {
    var box = $('#area-search-results');
    var st = $('#area-search-status');
    if (!box) return;
    areaSearchItems = items || [];
    if (!q) {
      box.hidden = true; box.innerHTML = '';
      if (st) { st.hidden = true; st.textContent = ''; }
      return;
    }
    if (!areaSearchItems.length) {
      box.hidden = true; box.innerHTML = '';
      if (st) { st.hidden = false; st.textContent = '검색 결과가 없어요 · 동네 이름을 조금 더 길게 입력해 보세요'; }
      return;
    }
    if (st) st.hidden = true;
    box.innerHTML = areaSearchItems.map(function (it, i) { return areaResultRow(it, false, i); }).join('');
    box.hidden = false;
    $$('#area-search-results .area-result').forEach(function (b) {
      b.addEventListener('click', function () {
        selectAreaFromItem(areaSearchItems[Number(b.getAttribute('data-idx'))], b);
      });
    });
  }

  function onAreaSearchInput() {
    var inp = $('#area-search-input');
    if (!inp) return;
    var q = inp.value.trim();
    var clr = $('#area-search-clear');
    if (clr) clr.hidden = !q;
    if (areaSearchTimer) clearTimeout(areaSearchTimer);
    if (!q) { areaSearchSeq++; renderAreaSearchResults([], ''); return; }
    var st = $('#area-search-status');
    if (st) { st.hidden = false; st.textContent = '검색 중…'; }
    areaSearchTimer = setTimeout(function () { runAreaSearch(q); }, 300);
  }

  function runAreaSearch(q) {
    var seq = ++areaSearchSeq;
    api('GET', '/api/areas/search?q=' + encodeURIComponent(q)).then(function (d) {
      if (seq !== areaSearchSeq) return;
      var inp = $('#area-search-input');
      if (!inp || inp.value.trim() !== q) return;
      renderAreaSearchResults((d && d.items) || [], q);
    }).catch(function () {
      if (seq !== areaSearchSeq) return;
      renderAreaSearchResults([], q);
      var st = $('#area-search-status');
      if (st) { st.hidden = false; st.textContent = '검색하지 못했어요 · 잠시 후 다시 시도해 주세요'; }
    });
  }

  function clearAreaSearch() {
    var inp = $('#area-search-input');
    if (!inp) return;
    inp.value = '';
    onAreaSearchInput();
    try { inp.focus(); } catch (e) {}
  }

  /** 검색 결과·주소록에서 고른 지역으로 이동 (기존 동네는 바로, 새 지역은 서버가 upsert) */
  function selectAreaFromItem(it, btn) {
    if (!it) return;
    if (it.kind === 'area' && it.key) { selectArea(it.key); return; }
    if (btn && btn.disabled) return;
    if (btn) btn.disabled = true;
    api('POST', '/api/areas/select', { ref: it.ref || '', key: it.key || '', sido: it.city || '', sigungu: it.district || '', dong: it.dong || '' })
      .then(function (d) { applyAreaSelectResult(d); })
      .catch(function (e) {
        if (btn) btn.disabled = false;
        toast((e && e.data && e.data.message) || '지역을 옮기지 못했어요 · 잠시 후 다시 시도해 주세요');
      });
  }

  function applyAreaSelectResult(d) {
    if (!d || !d.area) { toast('지역을 찾지 못했어요'); return; }
    var hit = ensureArea(d.area);
    if (!hit) { toast('지역을 찾지 못했어요'); return; }
    gpsSeq++;                       // 진행 중인 자동 GPS 응답이 방금 고른 지역을 덮지 않게 한다
    state.areaKey = hit.key;
    state.areaMode = 'manual';
    state.areaChosen = true;        // 사용자가 검색·주소록에서 직접 고른 지역
    save();
    closeSheet('sheet-area');
    renderAreaList();
    renderHome();
    renderProfile();
    if (SERVER.on) serverAreaChanged(hit.key);
    var label = areaFullLabel(hit);
    toast(label + josaRo(label) + ' 이동했어요');
  }

  function fillAreaSidoSelect() {
    var sel = $('#area-sido-select');
    if (!sel) return;
    var list = (areaRegions && areaRegions.sido) || [];
    sel.innerHTML = '<option value="">시·도 선택</option>' + list.map(function (s) {
      return '<option value="' + esc(s.name) + '">' + esc(s.name) + '</option>';
    }).join('');
    sel.value = areaHier.sido || '';
    if (sel.value !== (areaHier.sido || '')) sel.value = '';
  }

  function fillAreaSigunguSelect() {
    var sel = $('#area-sigungu-select');
    if (!sel) return;
    var sido = null;
    ((areaRegions && areaRegions.sido) || []).forEach(function (s) { if (s.name === areaHier.sido) sido = s; });
    var list = sido ? (sido.sigungu || []) : [];
    sel.innerHTML = '<option value="">시·군·구 선택</option>' + list.map(function (g) {
      return '<option value="' + esc(g.name) + '">' + esc(g.name) + '</option>';
    }).join('');
    sel.disabled = !sido;
    if (areaHier.sigungu && list.some(function (g) { return g.name === areaHier.sigungu; })) sel.value = areaHier.sigungu;
    else sel.value = '';
  }

  function updateAreaHierState() {
    var go = $('#btn-area-hier-go');
    var dongInp = $('#area-dong-input');
    var hint = $('#area-hier-hint');
    var ready = !!(areaHier.sido && areaHier.sigungu);
    if (dongInp) dongInp.disabled = !ready;
    if (go) go.disabled = !ready || areaHier.busy;
    if (!hint) return;
    if (areaRegionsError) { hint.textContent = '주소록을 불러오지 못했어요 · 위 검색을 이용해 주세요'; return; }
    if (!areaRegions) { hint.textContent = '지역 목록을 불러오는 중이에요…'; return; }
    if (!areaRegions.sido || !areaRegions.sido.length) { hint.textContent = '주소록을 불러오지 못했어요 · 위 검색을 이용해 주세요'; return; }
    if (!areaHier.sido) { hint.textContent = '시·도를 먼저 골라 주세요'; return; }
    if (!areaHier.sigungu) { hint.textContent = '시·군·구를 고르면 이동할 수 있어요'; return; }
    if (areaHier.dongPick) { hint.textContent = '선택: ' + (areaHier.dongPick.sub || areaHier.dongPick.label || areaHier.dongPick.title || ''); return; }
    var d = (dongInp && dongInp.value.trim()) || '';
    if (d) hint.textContent = '‘' + d + '’ 검색 결과에서 동네를 고르거나, 입력을 지우면 시·군·구 중심으로 이동해요';
    else hint.textContent = areaHier.sido + ' ' + areaHier.sigungu + ' 중심으로 이동해요 · 읍·면·동을 입력하면 더 좁혀서 골라요';
  }

  function onAreaSidoChange() {
    var sel = $('#area-sido-select');
    if (!sel) return;
    areaHier.sido = sel.value || '';
    areaHier.sigungu = '';
    areaHier.dongPick = null;
    var dongInp = $('#area-dong-input');
    if (dongInp) dongInp.value = '';
    var dbox = $('#area-dong-results');
    if (dbox) { dbox.hidden = true; dbox.innerHTML = ''; }
    fillAreaSigunguSelect();
    updateAreaHierState();
  }

  function onAreaSigunguChange() {
    var sel = $('#area-sigungu-select');
    if (!sel) return;
    areaHier.sigungu = sel.value || '';
    areaHier.dongPick = null;
    var dongInp = $('#area-dong-input');
    if (dongInp) dongInp.value = '';
    var dbox = $('#area-dong-results');
    if (dbox) { dbox.hidden = true; dbox.innerHTML = ''; }
    updateAreaHierState();
  }

  function onDongInput() {
    var inp = $('#area-dong-input');
    if (!inp) return;
    areaHier.dongPick = null;
    var v = inp.value.trim();
    if (dongSearchTimer) clearTimeout(dongSearchTimer);
    var box = $('#area-dong-results');
    if (box) { box.hidden = true; box.innerHTML = ''; }
    updateAreaHierState();
    if (!v || !areaHier.sido || !areaHier.sigungu) { dongSearchSeq++; return; }
    var seq = ++dongSearchSeq;
    var q = areaHier.sido + ' ' + areaHier.sigungu + ' ' + v;
    dongSearchTimer = setTimeout(function () {
      api('GET', '/api/areas/search?q=' + encodeURIComponent(q)).then(function (d) {
        if (seq !== dongSearchSeq) return;
        var inp2 = $('#area-dong-input');
        if (!inp2 || inp2.value.trim() !== v) return;
        renderDongResults((d && d.items) || []);
      }).catch(function () { if (seq === dongSearchSeq) renderDongResults([]); });
    }, 350);
  }

  function renderDongResults(items) {
    var box = $('#area-dong-results');
    if (!box) return;
    dongSearchItems = (items || []).slice(0, 8);
    if (!dongSearchItems.length) { box.hidden = true; box.innerHTML = ''; return; }
    box.innerHTML = dongSearchItems.map(function (it, i) { return areaResultRow(it, false, i); }).join('');
    box.hidden = false;
    $$('#area-dong-results .area-result').forEach(function (b) {
      b.addEventListener('click', function () {
        var it = dongSearchItems[Number(b.getAttribute('data-idx'))];
        if (!it) return;
        areaHier.dongPick = it;
        $$('#area-dong-results .area-result').forEach(function (x) { x.classList.toggle('is-picked', x === b); });
        updateAreaHierState();
      });
    });
  }

  function onAreaHierGo() {
    if (!areaHier.sido || !areaHier.sigungu || areaHier.busy) return;
    var go = $('#btn-area-hier-go');
    var dongInp = $('#area-dong-input');
    var dongText = dongInp ? dongInp.value.trim() : '';
    areaHier.busy = true;
    if (go) go.disabled = true;
    var done = function () { areaHier.busy = false; updateAreaHierState(); };
    if (areaHier.dongPick) {
      var it = areaHier.dongPick;
      if (it.kind === 'area' && it.key) { done(); selectArea(it.key); return; }
      api('POST', '/api/areas/select', { ref: it.ref || '', key: it.key || '', sido: it.city || '', sigungu: it.district || '', dong: it.dong || '' })
        .then(function (d) { done(); applyAreaSelectResult(d); })
        .catch(function (e) { done(); toast((e && e.data && e.data.message) || '지역을 옮기지 못했어요 · 잠시 후 다시 시도해 주세요'); });
      return;
    }
    var body = { sido: areaHier.sido, sigungu: areaHier.sigungu };
    if (dongText) body.dong = dongText;
    api('POST', '/api/areas/select', body)
      .then(function (d) { done(); applyAreaSelectResult(d); })
      .catch(function (e) {
        done();
        var code = e && e.data && e.data.error;
        if (dongText && code === 'geocode_unavailable') toast('‘' + dongText + '’ 읍·면·동을 찾지 못했어요 · 입력을 지우고 시·군·구로 이동해 보세요');
        else toast((e && e.data && e.data.message) || '지역을 옮기지 못했어요 · 잠시 후 다시 시도해 주세요');
      });
  }

  function loadAreaRegions() {
    if (areaRegions) { fillAreaSidoSelect(); fillAreaSigunguSelect(); updateAreaHierState(); return; }
    if (areaRegionsLoading) return;
    if (!SERVER.on) { areaRegionsError = true; updateAreaHierState(); return; }
    areaRegionsLoading = true;
    updateAreaHierState();
    api('GET', '/api/areas/regions').then(function (d) {
      areaRegionsLoading = false;
      areaRegions = (d && Array.isArray(d.sido)) ? d : { sido: [] };
      if (!areaRegions.sido.length) areaRegionsError = true;
      fillAreaSidoSelect();
      fillAreaSigunguSelect();
      updateAreaHierState();
    }).catch(function () {
      areaRegionsLoading = false;
      areaRegionsError = true;
      updateAreaHierState();
    });
  }

  function resetAreaTools() {
    var inp = $('#area-search-input');
    if (inp) inp.value = '';
    var clr = $('#area-search-clear');
    if (clr) clr.hidden = true;
    areaSearchSeq++;
    areaSearchItems = [];
    var sbox = $('#area-search-results');
    if (sbox) { sbox.hidden = true; sbox.innerHTML = ''; }
    var st = $('#area-search-status');
    if (st) { st.hidden = true; st.textContent = ''; }
    var dongInp = $('#area-dong-input');
    if (dongInp) dongInp.value = '';
    dongSearchSeq++;
    dongSearchItems = [];
    var dbox = $('#area-dong-results');
    if (dbox) { dbox.hidden = true; dbox.innerHTML = ''; }
    areaHier.busy = false;
    areaHier.dongPick = null;
  }

  function openAreaSheet() {
    renderAreaList();
    resetAreaTools();
    openSheet('sheet-area');
    loadAreaRegions();
  }

  function selectArea(key) {
    if (key === '__gps') { useGps(); return; }
    var a = areaByKey(key);
    gpsSeq++;                       // 진행 중인 자동 GPS 응답이 방금 고른 동네를 덮지 않게 한다
    state.areaKey = a.key;
    state.areaMode = 'manual';
    state.areaChosen = true;        // 사용자가 직접 고른 동네 — 다음 방문에 자동 GPS 로 덮지 않는다
    save();
    closeSheet('sheet-area');
    renderHome();
    renderProfile();
    if (SERVER.on) serverAreaChanged(a.key);
    var label = areaFullLabel(a);
    toast(label + josaRo(label) + ' 이동했어요');
  }

  var gpsSeq = 0;   // 지역 선택·GPS 요청 순서 — 늦게 도착한 이전 GPS 응답이 최신 선택을 덮지 않게

  /** 현재 위치(GPS)로 동네 찾기.
      opts.silent === true — 첫 방문 자동 위치 찾기: 안내·오류 토스트 없이 조용히 시도하고,
      실패해도 기본 동네를 그대로 둔다(권한 거부·미지원·시간 초과에도 화면을 막지 않음). */
  function useGps(opts) {
    var silent = !!(opts && opts.silent === true);
    if (!navigator.geolocation) {
      if (!silent) toast('이 브라우저에서는 위치를 쓸 수 없어요. 지역 목록에서 골라 주세요.');
      return;
    }
    var mySeq = ++gpsSeq;
    if (!silent) toast('현재 위치를 확인하고 있어요…');
    navigator.geolocation.getCurrentPosition(function (pos) {
      if (mySeq !== gpsSeq) return;   // 그사이 사용자가 다른 동네를 골랐으면 무시
      var lat = pos.coords.latitude, lng = pos.coords.longitude;
      gpsLoc = { lat: lat, lng: lng, at: Date.now() };   // 메모리에만 임시 보관 (저장·노출 안 함)
      if (SERVER.on) {
        // 좌표는 서버 내부의 동네 매칭·거리 계산에만 쓰고 저장하지 않으며, 응답에는 동네 이름·거리 구간만 담긴다
        api('POST', '/api/location/resolve', { lat: lat, lng: lng }).then(function (r) {
          if (mySeq !== gpsSeq) return;
          var hit = ensureArea(r.area || { key: r.areaKey, city: r.city, district: r.district, dong: r.dong });
          if (!hit) {
            if (!silent) { closeSheet('sheet-area'); toast('현재 위치 근처 동네를 찾지 못했어요. 지역 목록에서 골라 주세요.'); }
            return;
          }
          var prevKey = state.areaKey;
          state.areaKey = hit.key;
          state.areaMode = 'gps';
          state.areaChosen = false;    // GPS 모드는 다음 방문에도 현재 위치로 다시 찾는다
          save();
          if (!silent) closeSheet('sheet-area');
          renderAreaList();
          renderHome();
          renderProfile();
          serverAreaChanged(hit.key);
          if (silent) {
            if (hit.key !== prevKey) toast('현재 위치로 ' + hit.dong + ' 동네를 찾았어요');
          } else {
            toast('GPS로 ' + hit.dong + '을(를) 찾았어요 · ' + (r.distanceBand || ''));
          }
        }).catch(function (e) {
          if (mySeq !== gpsSeq || silent) return;
          closeSheet('sheet-area');
          var d = e && e.data ? e.data : {};
          if (d.error === 'geocode_unavailable') toast(d.message || '현재 위치의 동네를 확인하지 못했어요 · 잠시 후 다시 시도해 주세요');
          else toast('현재 위치 근처 동네를 찾지 못했어요. 지역 목록에서 골라 주세요.');
        });
        return;
      }
      var best = null, bestD = Infinity;
      AREAS.forEach(function (a) {
        if (!isFinite(a.lat) || !isFinite(a.lng)) return;
        var d = haversine(lat, lng, a.lat, a.lng);
        if (d < bestD) { bestD = d; best = a; }
      });
      if (best && bestD <= 25000) {
        var prevOffKey = state.areaKey;
        state.areaKey = best.key;
        state.areaMode = 'gps';
        state.areaChosen = false;
        save();
        if (!silent) closeSheet('sheet-area');
        renderAreaList();
        renderHome();
        renderProfile();
        if (SERVER.on) serverAreaChanged(best.key);
        if (!silent) toast('GPS로 ' + best.dong + '을(를) 찾았어요');
        else if (best.key !== prevOffKey) toast('현재 위치로 ' + best.dong + ' 동네를 찾았어요');
      } else if (!silent) {
        closeSheet('sheet-area');
        toast('현재 위치 근처 동네를 찾지 못했어요. 지역 목록에서 골라 주세요.');
      }
    }, function (err) {
      if (mySeq !== gpsSeq || silent) return;   // 자동(조용한) 시도 실패는 조용히 기본 동네를 유지한다
      var code = err && err.code;
      var msg;
      if (code === 1) msg = '위치 권한이 꺼져 있어요 · 브라우저 설정에서 위치를 허용하거나 지역 목록에서 골라 주세요.';
      else if (code === 2) msg = '지금은 위치를 확인할 수 없어요 · 실내라면 잠시 후 다시 시도하거나 지역 목록에서 골라 주세요.';
      else if (code === 3) msg = '위치 확인 시간이 초과됐어요 · 다시 시도하거나 지역 목록에서 골라 주세요.';
      else msg = '위치를 확인하지 못했어요 · 지역 목록에서 골라 주세요.';
      toast(msg);
    }, { enableHighAccuracy: false, timeout: silent ? 8000 : 10000, maximumAge: 60000 });
  }

  /** 첫 방문 자동 위치 찾기 — 수동으로 고른 동네가 없고 ?area=·?room= 링크로 들어오지 않았을 때만 */
  function shouldAutoGps() {
    if (state.areaChosen === true) return false;
    var entry = readEntryParams();
    if (entry.areaKey || entry.roomId) return false;
    return true;
  }
  var autoGpsTried = false;
  function autoGpsOnStart() {
    if (autoGpsTried) return;
    if (!shouldAutoGps()) return;
    autoGpsTried = true;
    useGps({ silent: true });
  }

  /* ── 프로필 사진 (등록·변경·초기화) ─────────────── */
  var AVATAR_SIZE = 160;
  var pendingAvatar = null;      // 시작하기(회원가입)에서 고른 사진 — 저장 전
  var pendingAvatarTouched = false; // 시작하기에서 사진을 새로 고르거나 지웠는지 — 안 건드리면 기존(구글) 사진 유지
  var pendingAge = null;
  var pendingGender = null;
  var pendingBio = '';
  var avatarTarget = 'profile';  // 'welcome' | 'profile'
  var avatarSaveSeq = 0;         // 사진 변경 요청 순서 — 늦게 도착한 이전 응답이 최신 사진을 덮지 않게

  /** 파일 선택 input — display:none(hidden) 이거나 같은 input 을 재사용하면 안드로이드 WebView(APK)·모바일
      브라우저에서 두 번째부터 파일 선택기가 안 열리는 사례가 있어, 누를 때마다 화면 밖 새 input 을 만들어 연다. */
  function pickFreshFile(id, accept, onFile) {
    var old = document.getElementById(id);
    if (old && old.parentNode) old.parentNode.removeChild(old);
    var inp = document.createElement('input');
    inp.type = 'file';
    inp.id = id;
    if (accept) inp.accept = accept;
    inp.className = 'file-pick-hidden';
    inp.setAttribute('tabindex', '-1');
    inp.setAttribute('aria-hidden', 'true');
    var cleanup = function () {
      setTimeout(function () {
        try { if (inp.parentNode) inp.parentNode.removeChild(inp); } catch (e) {}
      }, 1200);
    };
    inp.addEventListener('change', function () {
      var f = inp.files && inp.files[0];
      try { inp.value = ''; } catch (e) {}
      if (f) onFile(f);
      cleanup();
    });
    inp.addEventListener('cancel', cleanup);
    document.body.appendChild(inp);
    try { inp.click(); } catch (e) {}
  }

  function openAvatarPicker(target) {
    avatarTarget = target;
    pickFreshFile('avatar-input', 'image/*', function (f) { handleAvatarFile(f, target); });
  }

  /** 고른 사진을 정사각형으로 가운데 크롭하고 160×160 JPEG 로 줄여 DataURL 로 */
  function handleAvatarFile(file, target) {
    if (!file) return;
    var t = (target === 'welcome' || target === 'profile') ? target : avatarTarget;
    // 일부 안드로이드 파일 제공자는 이미지 MIME 을 비우거나 octet-stream 으로 넘겨서
    // 확실히 이미지가 아닌 형식만 거르고 실제 판별은 아래 Image 디코딩(img.onerror)에 맡긴다
    var ft = String(file.type || '').toLowerCase();
    if (ft && ft.indexOf('image/') !== 0 && ft !== 'application/octet-stream') { toast('사진 파일만 등록할 수 있어요'); return; }
    if (file.size > 12 * 1024 * 1024) { toast('사진이 너무 커요 · 12MB 이하 사진을 골라 주세요'); return; }
    var reader = new FileReader();
    reader.onload = function () {
      var img = new Image();
      img.onload = function () {
        var side = Math.min(img.width, img.height);
        if (!side) { toast('사진을 읽지 못했어요'); return; }
        var sx = Math.round((img.width - side) / 2);
        var sy = Math.round((img.height - side) / 2);
        var c = document.createElement('canvas');
        c.width = AVATAR_SIZE; c.height = AVATAR_SIZE;
        var ctx = c.getContext('2d');
        ctx.drawImage(img, sx, sy, side, side, 0, 0, AVATAR_SIZE, AVATAR_SIZE);
        var url = null;
        try { url = c.toDataURL('image/jpeg', 0.82); } catch (err) { url = null; }
        if (!url) { toast('사진을 처리하지 못했어요 · 다른 사진으로 해 보세요'); return; }
        applyPickedAvatar(url, t);
      };
      img.onerror = function () { toast('사진을 읽지 못했어요'); };
      img.src = reader.result;
    };
    reader.onerror = function () { toast('사진을 읽지 못했어요'); };
    reader.readAsDataURL(file);
  }

  function applyPickedAvatar(url, target) {
    var t = (target === 'welcome' || target === 'profile') ? target : avatarTarget;
    if (t === 'welcome') {
      pendingAvatar = url;
      pendingAvatarTouched = true;
      paintWelcomeAvatar();
      toast('사진을 골랐어요 · 시작하기를 누르면 저장돼요');
      return;
    }
    var prev = state.profile.photo;
    state.profile.photo = url;
    var seq = ++avatarSaveSeq;
    if (!save() && !SERVER.on) { state.profile.photo = prev; return; }
    refreshProfileViews();
    toast(prev ? '프로필 사진을 변경했어요' : '프로필 사진을 등록했어요');
    if (SERVER.on) {
      api('PUT', '/api/profile', { photo: url }).then(function (d) {
        if (seq !== avatarSaveSeq) return;
        if (d && d.user) { applyServerUser(d.user); save(); refreshProfileViews(); }
      }).catch(function () {
        if (seq !== avatarSaveSeq) return;
        toast('프로필 사진을 서버에 저장하지 못했어요 · 잠시 후 다시 시도해 주세요');
      });
    }
  }

  function clearProfilePhoto() {
    if (!state.profile.photo) return;
    askConfirm({
      title: '기본 아바타로 초기화할까요?',
      desc: '등록한 사진이 지워지고 기본 아바타로 바뀌어요. 같은 사진을 다시 등록할 수 있어요.',
      yes: '기본 아바타'
    }).then(function (ok) {
      if (!ok) return;
      var prev = state.profile.photo;
      state.profile.photo = null;
      var seq = ++avatarSaveSeq;
      save();
      refreshProfileViews();
      if (SERVER.on) {
        api('PUT', '/api/profile', { clearPhoto: true }).then(function (d) {
          if (seq !== avatarSaveSeq) return;
          if (d && d.user) { applyServerUser(d.user); save(); refreshProfileViews(); }
        }).catch(function () {
          if (seq !== avatarSaveSeq) return;
          state.profile.photo = prev;
          save();
          refreshProfileViews();
          toast('기본 아바타로 초기화하지 못했어요 · 잠시 후 다시 시도해 주세요');
        });
      }
      toast('기본 아바타로 초기화했어요');
    });
  }

  /** 구글 계정 사진(google_avatar_url)으로 되돌리기 */
  function restoreGooglePhoto() {
    if (!state.profile.googleAvatar) { toast('되돌릴 구글 계정 사진이 없어요'); return; }
    var prev = state.profile.photo;
    state.profile.photo = state.profile.googleAvatar;
    var seq = ++avatarSaveSeq;
    save();
    refreshProfileViews();
    if (!SERVER.on) { toast('구글 계정 사진으로 되돌렸어요'); return; }
    api('PUT', '/api/profile', { restoreGooglePhoto: true }).then(function (d) {
      if (seq !== avatarSaveSeq) return;
      if (d && d.user) { applyServerUser(d.user); save(); }
      refreshProfileViews();
      toast('구글 계정 사진으로 되돌렸어요');
    }).catch(function (e) {
      if (seq !== avatarSaveSeq) return;
      state.profile.photo = prev;
      save();
      refreshProfileViews();
      if (e && e.data && e.data.error === 'google_photo_unavailable') toast('되돌릴 구글 계정 사진이 없어요');
      else toast('구글 사진으로 되돌리지 못했어요');
    });
  }

  /** 내 정보 — 닉네임·나이·성별·한 줄 소개 저장 */
  function saveProfileDetails() {
    var nickRaw = $('#nick-input').value.trim();
    if (nickRaw.length < 2) { toast('닉네임은 2~12자로 입력해 주세요'); try { $('#nick-input').focus(); } catch (e) {} return; }
    var nick = nickRaw.slice(0, 12);
    var ageRaw = String($('#profile-age-input').value || '').trim();
    var age = null;
    if (ageRaw !== '') {
      var n = Number(ageRaw);
      if (!isFinite(n) || Math.floor(n) !== n || n < 14 || n > 99) { toast('나이는 14~99 사이로 입력해 주세요'); return; }
      age = n;
    }
    var gender = selectedGenderChip('#profile-gender');
    if (gender !== 'M' && gender !== 'F') gender = null;
    var bio = normBio($('#profile-bio-input').value || '');
    var prev = { nick: state.profile.nick, age: state.profile.age, gender: state.profile.gender, bio: state.profile.bio };
    state.profile.nick = nick;
    state.profile.age = age;
    state.profile.gender = gender;
    state.profile.bio = bio;
    save();
    refreshProfileViews();
    if (!SERVER.on) { toast('프로필을 저장했어요'); return; }
    api('PUT', '/api/profile', { nickname: nick, age: age, gender: gender, bio: bio }).then(function (d) {
      if (d && d.user) { applyServerUser(d.user); save(); }
      refreshProfileViews();
      toast('프로필을 저장했어요');
    }).catch(function (e) {
      state.profile.nick = prev.nick;
      state.profile.age = prev.age;
      state.profile.gender = prev.gender;
      state.profile.bio = prev.bio;
      save();
      refreshProfileViews();
      var code = e && e.data && e.data.error;
      if (code === 'banned_word' || code === 'scam_suspected') toast('한 줄 소개에 사용할 수 없는 표현이 들어 있어요');
      else if (code === 'invalid_age') toast('나이는 14~99 사이로 입력해 주세요');
      else if (code === 'invalid_gender') toast('성별을 다시 선택해 주세요');
      else if (code === 'invalid_nickname') toast('닉네임은 2~12자로 입력해 주세요');
      else toast('프로필을 저장하지 못했어요 · 잠시 후 다시 시도해 주세요');
    });
  }

  /** 프로필 사진·닉네임이 바뀌면 보이는 곳을 한 번에 다시 그림 */
  function refreshProfileViews() {
    renderProfile();
    renderHome();
    renderJoined();
    if (currentRoom) {
      renderRoomHost(currentRoom);
      renderRoomMessages();
    }
  }

  /* ── 시작하기 (회원가입) 시트 ─────────────────────── */
  function openWelcome(reason) {
    pendingAvatar = state.profile.photo || null;
    pendingAvatarTouched = false;
    pendingAge = state.profile.age || null;
    pendingGender = normGender(state.profile.gender);
    pendingBio = state.profile.bio || '';
    pendingTags = (state.profile.tags || []).slice();
    syncWelcomeTagChips();
    var nickIn = $('#welcome-nick');
    nickIn.value = state.profile.nick === '동네주민' ? '' : state.profile.nick;
    var ageW = $('#welcome-age');
    if (ageW) ageW.value = pendingAge ? String(pendingAge) : '';
    var bioW = $('#welcome-bio');
    if (bioW) bioW.value = pendingBio;
    var bioCW = $('#welcome-bio-count');
    if (bioCW) bioCW.textContent = String(pendingBio.length) + '/80';
    syncGenderChips('#welcome-gender', pendingGender);
    paintWelcomeAvatar();
    renderGoogleUi();
    var reasonEl = $('#welcome-reason');
    if (reasonEl) { reasonEl.textContent = reason || ''; reasonEl.hidden = !reason; }
    if (reason) toast(reason);
    var w = $('#sheet-welcome');
    if (w) w.style.zIndex = '90';   // 토크 상세 등 다른 시트 위로 뜨게
    if (w && !w.hidden) { syncToastLayer(); return; }   // 이미 열려 있으면 다시 포커스하지 않음
    openSheet('sheet-welcome');
    setTimeout(function () { nickIn.focus({ preventScroll: true }); }, 260);
  }

  function paintWelcomeAvatar() {
    var nickIn = $('#welcome-nick');
    var nick = (nickIn && nickIn.value.trim()) || state.profile.nick || '동네주민';
    paintAvatar($('#welcome-avatar'), nick, pendingAvatar);
    $('#welcome-photo-pick').textContent = pendingAvatar ? '사진 변경' : '사진 등록';
    $('#welcome-photo-clear').hidden = !pendingAvatar;
    var gBtn = $('#welcome-photo-google');
    if (gBtn) gBtn.hidden = IS_TOSS_MINIAPP || !state.profile.googleAvatar;
  }

  /** 시작하기 시트의 닉네임·나이·성별·소개 읽기 (잘못된 값이면 토스트 후 null) */
  function readWelcomeProfile() {
    var v = String(($('#welcome-nick') && $('#welcome-nick').value) || '').trim() || '동네주민';
    if (v.length < 2) { toast('닉네임은 2~12자로 입력해 주세요'); try { $('#welcome-nick').focus(); } catch (e) {} return null; }
    var ageRaw = String(($('#welcome-age') && $('#welcome-age').value) || '').trim();
    var age = null;
    if (ageRaw !== '') {
      var n = Number(ageRaw);
      if (!isFinite(n) || Math.floor(n) !== n || n < 14 || n > 99) { toast('나이는 14~99 사이로 입력해 주세요'); return null; }
      age = n;
    }
    var gender = selectedGenderChip('#welcome-gender');
    if (gender !== 'M' && gender !== 'F') gender = null;
    var bio = normBio(($('#welcome-bio') && $('#welcome-bio').value) || '');
    return { nick: v.slice(0, 12), age: age, gender: gender, bio: bio };
  }

  /* 토스 미니앱 참여 — User.createAnonymousKeyAuthCode() 코드를 서버 mTLS 교환(/api/auth/toss/anon)으로 보내
     토스 사용자 식별키(anonKey) 세션을 만든다. */
  function tossAnonCode() {
    try {
      if (typeof window.__dtalkTossAnonAuthCode === 'function') return Promise.resolve(window.__dtalkTossAnonAuthCode());
      var b = window.AppsInToss || window.appsInToss || window.__TOSS_AUTH__ || {};
      if (typeof b.getAnonymousKeyAuthCode === 'function') return Promise.resolve(b.getAnonymousKeyAuthCode());
      if (typeof b.createAnonymousKeyAuthCode === 'function') return Promise.resolve(b.createAnonymousKeyAuthCode());
      if (typeof window.createAnonymousKeyAuthCode === 'function') return Promise.resolve(window.createAnonymousKeyAuthCode());
    } catch (e) {}
    return null;
  }
  function finishWelcomeToss() {
    var prof = readWelcomeProfile();
    if (!prof) return;
    if (!String($('#welcome-nick').value || '').trim()) { toast('닉네임을 입력해 주세요'); try { $('#welcome-nick').focus(); } catch (e) {} return; }
    var nick = prof.nick;
    state.profile.nick = nick;
    state.profile.photo = pendingAvatar;
    state.profile.age = prof.age;
    state.profile.gender = prof.gender;
    state.profile.bio = prof.bio;
    state.profile.tags = pendingTags.slice();
    var send = function (code) {
      if (!code) { toast('토스 사용자 확인을 준비 중이에요 · 잠시 후 다시 시도해 주세요'); return; }
      api('POST', '/api/auth/toss/anon', {
        code: code, nickname: nick, photo: pendingAvatar, age: prof.age, gender: prof.gender, bio: prof.bio, tags: pendingTags, areaKey: state.areaKey
      }).then(function (d) {
        if (d && d.token) saveSessionToken(d.token);
        if (d && d.user) applyServerUser(d.user);
        state.profile.onboarded = true;
        save();
        closeSheet('sheet-welcome');
        refreshProfileViews();
        syncGuestUi();
        serverAfterLogin().then(function () {
          if (currentRoom) { var fresh = findRoom(currentRoom.id); if (fresh) { currentRoom = fresh; serverEnterRoom(currentRoom); } }
          applyDeepLink();
        });
        toast('동네톡을 시작해요');
      }).catch(function (e) {
        var code = e && e.data && e.data.error;
        if (e && e.status === 503) toast('토스 사용자 확인 연결을 준비 중이에요 · 잠시 후 다시 시도해 주세요');
        else if (code === 'toss_anon_code_invalid') toast('토스 인증이 만료됐어요 · 다시 시도해 주세요');
        else if (code === 'toss_anon_rate_limited') toast('토스 요청이 잠시 많아요 · 잠시 후 다시 시도해 주세요');
        else toast('토스 사용자 확인에 실패했어요 · 다시 시도해 주세요');
      });
    };
    var preset = (typeof window.__TOSS_ANON_CODE__ === 'string' && window.__TOSS_ANON_CODE__) ? Promise.resolve(window.__TOSS_ANON_CODE__) : tossAnonCode();
    if (preset && typeof preset.then === 'function') {
      preset.then(function (res) {
        var code = res && (res.code || res.authorizationCode || res.authCode) || res;
        send(typeof code === 'string' ? code : '');
      }).catch(function () { send(''); });
    } else {
      send(typeof preset === 'string' ? preset : '');
    }
  }

  /* 회원가입 — 닉네임·사진(선택)을 넣고 `동네톡 시작하기`로 완료한다. '먼저 둘러볼게요'로 닫을 수도 있다 */
  function finishWelcome() {
    var prof = readWelcomeProfile();
    if (!prof) return;
    state.profile.nick = prof.nick;
    // 사진을 새로 고르지도, 지우지도 않았다면 서버에 저장된 기존 사진(구글 계정 사진 포함)을 그대로 둔다
    if (pendingAvatarTouched) state.profile.photo = pendingAvatar;
    state.profile.age = prof.age;
    state.profile.gender = prof.gender;
    state.profile.bio = prof.bio;
    state.profile.tags = pendingTags.slice();
    if (IS_TOSS_MINIAPP) { finishWelcomeToss(); return; }
    if (SERVER.on) {
      var payload = { nickname: state.profile.nick, age: state.profile.age, gender: state.profile.gender, bio: state.profile.bio, tags: state.profile.tags, areaKey: state.areaKey, onboarded: true };
      if (pendingAvatarTouched) {
        // 사진을 명시적으로 바꾼 경우에만 photo 를 보낸다 — 구글 사진(https URL)은 서버가 data:image/ 만 받으므로 restoreGooglePhoto 로 처리
        if (pendingAvatar == null) payload.photo = null;
        else if (typeof pendingAvatar === 'string' && pendingAvatar.indexOf('data:image/') === 0) payload.photo = pendingAvatar;
        else if (state.profile.googleAvatar && pendingAvatar === state.profile.googleAvatar) payload.restoreGooglePhoto = true;
      }
      var done = function (d) {
        if (d && d.token) saveSessionToken(d.token);
        if (d && d.user) applyServerUser(d.user);
        state.profile.onboarded = true;
        save();
        closeSheet('sheet-welcome');
        refreshProfileViews();
        syncGuestUi();
        serverAfterLogin().then(function () {
          // 가입 전에 구경하던 방이 열려 있으면 바로 입장(join)하고 대화를 이어갈 수 있게 한다
          if (currentRoom) {
            var fresh = findRoom(currentRoom.id);
            if (fresh) { currentRoom = fresh; serverEnterRoom(currentRoom); }
          }
          applyDeepLink();
        });
        toast(pendingAvatar ? '프로필 사진을 등록하고 시작했어요' : '동네톡을 시작해요');
      };
      if (!SERVER.user) {
        if (state.authConfig && state.authConfig.enabled) {
          toast('Google 계정으로 계속하기를 눌러 주세요');
          return;
        }
        api('POST', '/api/auth/local', { nickname: state.profile.nick, photo: state.profile.photo, age: state.profile.age, gender: state.profile.gender, bio: state.profile.bio, tags: state.profile.tags, areaKey: state.areaKey }).then(done).catch(function (e) {
          var c = e && e.data && e.data.error;
          if (e && e.status === 403) toast('Google 계정으로 계속하기를 눌러 주세요');
          else if (c === 'invalid_age') toast('나이는 14~99 사이로 입력해 주세요');
          else if (c === 'invalid_nickname') toast('닉네임은 2~12자로 입력해 주세요');
          else if (c === 'banned_word' || c === 'scam_suspected') toast('한 줄 소개에 사용할 수 없는 표현이 들어 있어요');
          else toast('가입하지 못했어요 · 잠시 후 다시 시도해 주세요');
        });
        return;
      }
      api('PUT', '/api/profile', payload).then(done).catch(function (e) {
        var c = e && e.data && e.data.error;
        if (c === 'banned_word' || c === 'scam_suspected') toast('한 줄 소개에 사용할 수 없는 표현이 들어 있어요');
        else if (c === 'invalid_age') toast('나이는 14~99 사이로 입력해 주세요');
        else toast('가입을 마치지 못했어요 · 잠시 후 다시 시도해 주세요');
      });
      return;
    }
    state.profile.onboarded = true;
    if (!save()) { state.profile.onboarded = false; return; }
    closeSheet('sheet-welcome');
    refreshProfileViews();
    applyDeepLink();
    toast(pendingAvatar ? '프로필 사진을 등록하고 시작했어요' : '동네톡을 시작해요');
  }

  /* ── 이벤트 바인딩 ────────────────────────────────────── */
  function bind() {
    // 탭
    $$('.tab').forEach(function (b) {
      b.addEventListener('click', function () { setTab(b.getAttribute('data-tab')); });
    });
    $('#btn-me').addEventListener('click', function () { setTab('profile'); });
    // 포인트 (과금 ON 일 때만 보이는 UI · OFF 면 배지·시트 모두 숨겨져 있다)
    var pBadge = $('#points-badge');
    if (pBadge) pBadge.addEventListener('click', openPointsSheet);
    var pOpen = $('#profile-points-open');
    if (pOpen) pOpen.addEventListener('click', openPointsSheet);
    var pCk = $('#points-checkin-btn');
    if (pCk) pCk.addEventListener('click', doPointsCheckin);
    var pChargeBtn = $('#points-charge-btn');
    if (pChargeBtn) pChargeBtn.addEventListener('click', startPointsCharge);
    var pAmt = $('#points-charge-amount');
    if (pAmt) pAmt.addEventListener('input', function () {
      var cur = Number(pAmt.value) || 0;
      $$('#points-charge-chips .chip').forEach(function (c) { c.classList.toggle('is-on', Number(c.getAttribute('data-pay-amount')) === cur); });
    });
    $$('#points-charge-chips .chip').forEach(function (c) {
      c.addEventListener('click', function () {
        if (pAmt) pAmt.value = c.getAttribute('data-pay-amount');
        $$('#points-charge-chips .chip').forEach(function (x) { x.classList.toggle('is-on', x === c); });
      });
    });
    $('#go-home').addEventListener('click', function () { setTab('home'); });

    // 필터 (반경 · 정렬 · 카테고리 · 관심사 태그)
    $$('#radius-seg .seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        filters.radius = b.getAttribute('data-radius');
        syncFilterChips();
        refreshFilteredLists();
        // 서버 모드: 반경 필터를 서버에 실제 좌표 거리 기준으로 다시 적용
        if (SERVER.on) serverLoadArea(state.areaKey).then(function () { renderHome(); }).catch(function () {});
      });
    });
    var catSelect = $('#cat-select');
    if (catSelect) catSelect.addEventListener('change', function () {
      filters.cat = catSelect.value || '전체';
      syncFilterChips();
      refreshFilteredLists();
    });
    $$('#sort-chips .sort-chip').forEach(function (c) {
      c.addEventListener('click', function () {
        filters.sort = c.getAttribute('data-sort');
        syncFilterChips();
        refreshFilteredLists();
      });
    });
    var tagSelect = $('#tag-select');
    if (tagSelect) tagSelect.addEventListener('change', function () {
      filters.tag = tagSelect.value || '전체';
      syncFilterChips();
      refreshFilteredLists();
    });
    // 방 성별 필터 (전체 · 남자방 · 여자방) — 즉시 클라이언트 필터 + 서버 ?gender= 필터
    var gFilterEl = $('#gender-filter');
    if (gFilterEl) gFilterEl.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-gender]') : null;
      if (!b) return;
      filters.gender = b.getAttribute('data-gender') || '';
      syncFilterChips();
      refreshFilteredLists();
      if (SERVER.on) serverLoadArea(state.areaKey).then(function () { renderHome(); }).catch(function () {});
    });

    // 홈 상단 세그먼트: 오픈채팅방 / 동네 토크
    $$('#home-mode .seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        homeMode = b.getAttribute('data-mode') === 'talks' ? 'talks' : 'rooms';
        renderHomeMode();
      });
    });

    // 지역 / 라운지
    $('#btn-area').addEventListener('click', openAreaSheet);
    // 전국 지역 검색 · 주소록 선택
    var aSearchInp = $('#area-search-input');
    if (aSearchInp) {
      aSearchInp.addEventListener('input', onAreaSearchInput);
      aSearchInp.addEventListener('keydown', function (e) {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        if (areaSearchTimer) clearTimeout(areaSearchTimer);
        var q = aSearchInp.value.trim();
        if (q) runAreaSearch(q);
      });
    }
    var aSearchClr = $('#area-search-clear');
    if (aSearchClr) aSearchClr.addEventListener('click', clearAreaSearch);
    var aSidoSel = $('#area-sido-select');
    if (aSidoSel) aSidoSel.addEventListener('change', onAreaSidoChange);
    var aSigunguSel = $('#area-sigungu-select');
    if (aSigunguSel) aSigunguSel.addEventListener('change', onAreaSigunguChange);
    var aDongInp = $('#area-dong-input');
    if (aDongInp) aDongInp.addEventListener('input', onDongInput);
    var aGoBtn = $('#btn-area-hier-go');
    if (aGoBtn) aGoBtn.addEventListener('click', onAreaHierGo);
    $('#lounge-card').addEventListener('click', function () {
      var a = curArea();
      var lounge = findRoom('lounge-' + a.key);
      if (lounge) openRoom(lounge.id);
    });

    // 방 만들기
    $('#btn-create').addEventListener('click', openCreate);
    $('#btn-create-empty').addEventListener('click', openCreate);

    // 플로팅 메뉴 (공유하기 · 새 방 만들기 · 토크 쓰기)
    var fabBtnEl = $('#fab-btn');
    if (fabBtnEl) {
      fabBtnEl.addEventListener('click', function (e) {
        e.stopPropagation();
        setFabOpen(!isFabOpen());
      });
      $('#fab-share').addEventListener('click', function () { setFabOpen(false); shareInvite(); });
      $('#fab-create').addEventListener('click', function () { setFabOpen(false); openCreate(); });
      $('#fab-talk').addEventListener('click', function () { setFabOpen(false); openTalkSheet(); });
      document.addEventListener('click', function (e) {
        if (!isFabOpen()) return;
        if (e.target && e.target.closest && e.target.closest('#fab-wrap')) return;
        setFabOpen(false);
      });
    }
    $('#room-title-input').addEventListener('input', updateCreateSubmit);
    $$('#create-cats .chip').forEach(function (c) {
      c.addEventListener('click', function () {
        createCat = c.getAttribute('data-cat');
        $$('#create-cats .chip').forEach(function (x) { x.classList.toggle('is-on', x === c); });
      });
    });
    $$('#create-radius .seg-btn').forEach(function (b) {
      b.addEventListener('click', function () {
        createRadius = Number(b.getAttribute('data-radius'));
        $$('#create-radius .seg-btn').forEach(function (x) { x.classList.toggle('is-on', x === b); });
      });
    });
    // 최대 인원 (프리셋 + 직접 입력)
    $$('#create-max .chip').forEach(function (c) {
      c.addEventListener('click', function () {
        var v = c.getAttribute('data-max');
        createMaxCustom = (v === 'custom');
        if (v === 'none') createMax = null;
        else if (!createMaxCustom) createMax = Number(v);
        $('#create-max-custom').hidden = !createMaxCustom;
        syncMaxChips();
        renderMaxHint();
        updateCreateSubmit();
        if (createMaxCustom) {
          var box = $('#room-max-input');
          setTimeout(function () { box.focus({ preventScroll: true }); }, 60);
        }
      });
    });
    $('#room-max-input').addEventListener('input', function () {
      renderMaxHint();
      updateCreateSubmit();
    });
    $('#room-max-input').addEventListener('blur', function () {
      var v = maxInputValue();
      if (v !== null) $('#room-max-input').value = v;
    });
    $('#create-form').addEventListener('submit', function (e) {
      e.preventDefault();
      if (needsSignup(ROOM_LOGIN_MSG)) return;
      var title = $('#room-title-input').value.trim();
      if (!title) return;
      if (createMaxCustom && maxInputValue() === null) {
        renderMaxHint();
        toast('최대 인원을 2~100명 사이로 입력해 주세요');
        return;
      }
      Promise.resolve(createRoom(title, $('#room-intro').value.trim())).then(function (room) {
        if (!room) return;
        closeSheet('sheet-create');
        setTimeout(function () { openRoom(room.id); }, 220);
      }).catch(function (e) {
        if (e && e.status === 401) { closeSheet('sheet-create'); needsSignup(ROOM_LOGIN_MSG); }
        else if (e && e.status === 409) { closeSheet('sheet-create'); needsSignup(ROOM_LOGIN_MSG); }
        else toast('방을 만들지 못했어요 · 잠시 후 다시 시도해 주세요');
      });
    });

    // 시트 닫기
    document.addEventListener('click', function (e) {
      var closer = e.target.closest ? e.target.closest('[data-close]') : null;
      if (closer) {
        var wrap = closer.closest('.sheet-wrap');
        if (wrap) closeSheet(wrap.id);
      }
    });
    // 커뮤니티 운영원칙 시트 열기 (외부 링크 대신 앱 안 시트로 보여 준다)
    document.addEventListener('click', function (e) {
      var g = e.target.closest ? e.target.closest('[data-open-guidelines]') : null;
      if (!g) return;
      e.preventDefault();
      openSheet('sheet-guidelines');
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        var lbEl = $('#lightbox');
        if (lbEl && !lbEl.hidden) { closeLightbox(); return; }
        var etEl = $('#emoticon-tray');
        if (etEl && !etEl.hidden) { closeEmoticonTray(); return; }
        if (isFabOpen()) { setFabOpen(false); return; }
        if (!closeTopSheet() && currentRoom) closeRoom();
      }
    });

    // 채팅방
    $('#room-back').addEventListener('click', function () { closeRoom(); });
    var roomInviteBtn = $('#room-invite');
    if (roomInviteBtn) roomInviteBtn.addEventListener('click', function () { openInviteSheet(currentRoom); });
    $('#room-menu').addEventListener('click', openRoomMenu);
    var roomHostBar = $('#room-host');
    if (roomHostBar) roomHostBar.addEventListener('click', function () { if (currentRoom) openRoomInfo(currentRoom); });
    // 방 초대하기 시트 — 방 공유 · 링크 복사 · 이웃 검색
    var inviteShareBtn = $('#btn-invite-share');
    if (inviteShareBtn) inviteShareBtn.addEventListener('click', function () { shareInvite(inviteSheetRoom || currentRoom); });
    var inviteCopyBtn = $('#btn-invite-copy');
    if (inviteCopyBtn) inviteCopyBtn.addEventListener('click', function () {
      var r = inviteSheetRoom || currentRoom;
      if (!r) return;
      var info = inviteInfo(r);
      copyInviteLink(info.url).then(function (ok) {
        toast(ok ? COPY_TOAST : '초대 링크를 복사하지 못했어요 · 주소창의 링크를 복사해 주세요');
      });
    });
    var inviteSearch = $('#invite-user-search');
    if (inviteSearch) inviteSearch.addEventListener('input', function () {
      if (inviteSearchTimer) clearTimeout(inviteSearchTimer);
      var val = inviteSearch.value.trim();
      inviteSearchTimer = setTimeout(function () {
        if (!inviteSheetRoom) return;
        loadInvitableUsers(inviteSheetRoom.id, val);
      }, 250);
    });
    $('#hidden-note-btn').addEventListener('click', function () { setTab('profile'); toast('차단 목록은 내 정보에서 관리할 수 있어요'); });

    $('#composer').addEventListener('submit', function (e) {
      e.preventDefault();
      if (needsSignup('대화에 참여하려면 가입해 주세요')) return;
      if (!currentRoom) return;
      if (uploadingAttachment) return;
      var input = $('#msg-input');
      var text = input.value.trim();
      var att = pendingAttachment;
      if (!text && !att) return;
      if (text && bannedWordIn(text)) { toast('사용할 수 없는 표현이 들어 있어 보낼 수 없어요'); return; }
      if (text) {
        var scamHit = detectScam(text);
        if (scamHit) {
          showRoomSafetyAlert(scamHit);
          toast('사기·외부 유도 표현이 감지돼 보낼 수 없어요');
          return;
        }
      }
      hideRoomSafetyAlert();
      var room = currentRoom;
      closeEmoticonTray();
      if (att) {
        // 사진·파일은 /api/rooms/:id/upload 로 올리고, 입력창 글은 설명(캡션)으로 함께 보낸다
        sendAttachment(room, att, text);
        return;
      }
      input.value = '';
      if (SERVER.on) {
        api('POST', '/api/rooms/' + encodeURIComponent(room.id) + '/messages', { text: text }).then(function (d) {
          if (d && d.message) { mergeIncomingMessage(room.id, d.message); renderRoomMessages(); renderJoined(); }
          maybeShowPushPrompt();
        }).catch(function (e) {
          if (e.data && e.data.error === 'scam_suspected') { showRoomSafetyAlert(e.data.label || '사기 의심'); toast('사기·외부 유도 표현이 감지돼 보낼 수 없어요'); }
          else if (e.data && e.data.error === 'banned_word') toast('사용할 수 없는 표현이 들어 있어 보낼 수 없어요');
          else if (e.data && e.data.error === 'profile_required') { state.profile.onboarded = false; save(); syncGuestUi(); openWelcome('가입을 마무리해 주세요'); }
          else if (e.status === 403) toast('방에 입장한 뒤 메시지를 보낼 수 있어요');
          else toast('메시지를 보내지 못했어요 · 잠시 후 다시 시도해 주세요');
        });
        return;
      }
      myMessage(room, text, null);
      renderRoomMessages();
      scheduleDemoReply(room);
      scheduleLateReply(room);
      maybeShowPushPrompt();
    });

    // 게스트가 채팅 입력창·첨부·이모티콘을 누르면 가입 시트를 띄운다 (읽기만 가능)
    var msgInputEl = $('#msg-input');
    if (msgInputEl) {
      msgInputEl.addEventListener('focus', function () {
        closeEmoticonTray();
        if (!isGuest()) return;
        var tip = '대화에 참여하려면 가입해 주세요';
        msgInputEl.blur();
        needsSignup(tip);
      });
    }

    // 첨부(📎) → 사진 보내기 · 파일 보내기 시트
    $('#btn-photo').addEventListener('click', function () {
      if (needsSignup('사진·파일을 보내려면 가입해 주세요')) return;
      closeEmoticonTray();
      openSheet('sheet-attach');
    });
    // 파일 선택 input — 누를 때마다 새 input 을 화면 밖에 만들어 연다(안드로이드 WebView 재선택 문제 회피)
    var ATTACH_IMAGE_ACCEPT = 'image/jpeg,image/png,image/webp,image/gif';
    var ATTACH_FILE_ACCEPT = '.pdf,.txt,.csv,.zip,.hwp,.hwpx,.doc,.docx,.xls,.xlsx,.ppt,.pptx';
    $('#attach-opt-image').addEventListener('click', function () {
      closeSheet('sheet-attach');
      pickFreshFile('file-input-image', ATTACH_IMAGE_ACCEPT, function (f) { setPendingAttachment(f, 'image'); });
    });
    $('#attach-opt-file').addEventListener('click', function () {
      closeSheet('sheet-attach');
      pickFreshFile('file-input-file', ATTACH_FILE_ACCEPT, function (f) { setPendingAttachment(f, 'file'); });
    });
    $('#attach-x').addEventListener('click', function () { resetAttachmentUi(); });

    // 이모티콘(😊) → 4개 분류(인사·웃음·공감·생활 + 최근 사용) 트레이 · 탭을 누르면 바로 전송
    $('#btn-emoji').addEventListener('click', function () {
      if (needsSignup('이모티콘을 보내려면 가입해 주세요')) return;
      toggleEmoticonTray();
    });
    var emoticonCloseBtn = $('#emoticon-close');
    if (emoticonCloseBtn) emoticonCloseBtn.addEventListener('click', closeEmoticonTray);
    document.addEventListener('click', function (e) {
      var tray = $('#emoticon-tray');
      if (!tray || tray.hidden) return;
      var t = e.target;
      if (t && t.closest && (t.closest('#emoticon-tray') || t.closest('#btn-emoji'))) return;
      closeEmoticonTray();
    });

    // 라이트박스(사진 크게 보기) 닫기 · 저장
    var lbCloseBtn = $('#lightbox-close');
    if (lbCloseBtn) lbCloseBtn.addEventListener('click', closeLightbox);
    var lbStageEl = $('#lightbox-stage');
    if (lbStageEl) lbStageEl.addEventListener('click', function (e) { if (e.target === lbStageEl) closeLightbox(); });
    var lbSaveEl = $('#lightbox-save');
    if (lbSaveEl) lbSaveEl.addEventListener('click', function (e) {
      if (API_BASE === '') return;   // 같은 출처: <a download> 기본 동작(쿠키 세션)
      e.preventDefault();
      var url = lbSaveEl.getAttribute('data-att-url') || '';
      var name = $('#lightbox-name').textContent || 'photo';
      if (attBlobUrls[url]) {
        var a = document.createElement('a'); a.href = attBlobUrls[url]; a.download = name;
        document.body.appendChild(a); a.click();
        setTimeout(function () { try { a.remove(); } catch (er) {} }, 800);
      } else downloadAttachmentBlob(url, name);
    });

    // 메시지 목록 위임 클릭 — 사진 탭 → 라이트박스 · 파일 다운로드(교차 출처는 blob)
    var msgsBox = $('#msgs');
    if (msgsBox) msgsBox.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) return;
      var dl = t.closest('.file-dl');
      if (dl) {
        if (isGuest()) { e.preventDefault(); needsSignup('파일을 받으려면 가입해 주세요'); return; }
        if (API_BASE === '') return;
        e.preventDefault();
        downloadAttachmentBlob(dl.getAttribute('data-att-url'), dl.getAttribute('data-att-name') || 'file');
        return;
      }
      var ph = t.closest('.bubble-photo');
      if (ph) {
        if (isGuest()) { needsSignup('사진을 보려면 가입해 주세요'); return; }
        openLightbox(ph.getAttribute('data-lightbox-url'), ph.getAttribute('data-lightbox-name') || '사진');
      }
    });

    // 답장·댓글 알림 (내 정보 카드 · 인앱 배너)
    $('#btn-notif-toggle').addEventListener('click', togglePushNotifications);
    $('#btn-notif-test').addEventListener('click', testReplyNotification);
    $('#inapp-main').addEventListener('click', function () {
      var bar = $('#inapp-notif');
      var id = bar ? bar.getAttribute('data-room') : '';
      hideInAppNotif();
      if (id) openRoom(id);
    });
    $('#inapp-x').addEventListener('click', hideInAppNotif);
    var pushPromptOn = $('#push-prompt-on');
    if (pushPromptOn) pushPromptOn.addEventListener('click', function () { enablePush(); });
    var pushPromptClose = $('#push-prompt-close');
    if (pushPromptClose) pushPromptClose.addEventListener('click', dismissPushPrompt);

    $('#btn-send-report').addEventListener('click', submitReport);
    $('#talk-detail-more').addEventListener('click', function () { if (currentTalk) openTalkActionSheet(currentTalk, null); });

    // 내 정보 — 닉네임·나이·성별·한 줄 소개
    $('#btn-save-nick').addEventListener('click', saveProfileDetails);
    $('#nick-input').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); saveProfileDetails(); }
    });
    var pAgeIn = $('#profile-age-input');
    if (pAgeIn) pAgeIn.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); saveProfileDetails(); }
    });
    var pGender = $('#profile-gender');
    if (pGender) pGender.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-gender]') : null;
      if (!b) return;
      $$('.seg-btn', pGender).forEach(function (x) { x.classList.toggle('is-on', x === b); x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
    });
    var pBio = $('#profile-bio-input');
    if (pBio) pBio.addEventListener('input', function () {
      var cnt = $('#profile-bio-count');
      if (cnt) cnt.textContent = String(String(pBio.value || '').length) + '/80';
    });
    var wGender = $('#welcome-gender');
    if (wGender) wGender.addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-gender]') : null;
      if (!b) return;
      $$('.seg-btn', wGender).forEach(function (x) { x.classList.toggle('is-on', x === b); x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
    });
    var wBio = $('#welcome-bio');
    if (wBio) wBio.addEventListener('input', function () {
      var cnt = $('#welcome-bio-count');
      if (cnt) cnt.textContent = String(String(wBio.value || '').length) + '/80';
    });
    $('#btn-reset').addEventListener('click', function () {
      if (SERVER.on) {
        askConfirm({
          title: '앱 설정을 초기화할까요?',
          desc: '이 기기의 화면 설정(동네 선택·알림 설정)만 지워집니다. 홈서버의 계정과 대화 기록은 그대로 남아요.',
          yes: '초기화'
        }).then(function (ok) {
          if (!ok) return;
          try { localStorage.removeItem(LS_KEY); } catch (e) {}
          location.href = '/';
        });
        return;
      }
      askConfirm({
        title: '모든 기록을 초기화할까요?',
        desc: '내가 만든 방, 대화, 차단·신고 기록이 이 기기에서 모두 지워집니다.',
        yes: '초기화'
      }).then(function (ok) {
        if (!ok) return;
        try { localStorage.removeItem(LS_KEY); } catch (e) {}
        state = defaults();
        lateReplies.forEach(function (x) { clearTimeout(x.timer); });
        lateReplies = [];
        hideInAppNotif();
        filters = { radius: 'all', cat: '전체', tag: '전체', sort: 'near', gender: '' };
        homeMode = 'rooms';
        syncFilterChips();
        if (currentRoom) closeRoom(true);
        renderHome(); renderProfile(); renderJoined();
        // 초기화 후에는 회원가입(시작하기) 시트가 다시 뜬다
        openWelcome();
        toast('기록을 초기화했어요 · 회원가입부터 다시 시작해요');
      });
    });

    // 프로필 사진 — 파일 선택 input 은 openAvatarPicker/pickFreshFile 이 누를 때마다 새로 만든다
    $('#profile-avatar-btn').addEventListener('click', function () { openAvatarPicker('profile'); });
    $('#btn-avatar-pick').addEventListener('click', function () { openAvatarPicker('profile'); });
    $('#btn-avatar-clear').addEventListener('click', clearProfilePhoto);
    var gPhotoBtn = $('#btn-avatar-google');
    if (gPhotoBtn) gPhotoBtn.addEventListener('click', restoreGooglePhoto);

    // Google 로그인 (데모)
    $('#welcome-google-btn').addEventListener('click', function () { openGoogleSheet('welcome'); });
    $('#profile-google-btn').addEventListener('click', function () { openGoogleSheet('profile'); });
    $('#btn-google-continue').addEventListener('click', connectDemoGoogle);
    $('#profile-google-disconnect').addEventListener('click', disconnectGoogle);

    // 시작하기 (회원가입)
    $('#welcome-avatar-btn').addEventListener('click', function () { openAvatarPicker('welcome'); });
    $('#welcome-photo-pick').addEventListener('click', function () { openAvatarPicker('welcome'); });
    $('#welcome-photo-clear').addEventListener('click', function () {
      pendingAvatar = null;
      pendingAvatarTouched = true;
      paintWelcomeAvatar();
    });
    var wGoogleBtn = $('#welcome-photo-google');
    if (wGoogleBtn) wGoogleBtn.addEventListener('click', function () {
      if (!state.profile.googleAvatar) { toast('되돌릴 구글 계정 사진이 없어요'); return; }
      pendingAvatar = state.profile.googleAvatar;
      pendingAvatarTouched = true;
      paintWelcomeAvatar();
      toast('구글 계정 사진을 골랐어요 · 시작하기를 누르면 저장돼요');
    });
    $('#welcome-nick').addEventListener('input', function () {
      if (!pendingAvatar) paintWelcomeAvatar();
    });
    $('#btn-welcome-done').addEventListener('click', function () { finishWelcome(); });
    $('#welcome-toss-btn').addEventListener('click', function () { finishWelcomeToss(); });
    $('#welcome-nick').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); finishWelcome(); }
    });

    // 확인 시트
    $('#confirm-yes').addEventListener('click', function () {
      var cb = confirmCb;
      confirmCb = null;
      closeSheet('sheet-confirm');
      if (cb) cb(true);
    });

    // 관심사 태그 — 내 정보 · 시작하기 · 방 만들기 · 토크 작성
    $('#profile-tags').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-ptag]') : null;
      if (!b) return;
      var arr = (state.profile.tags || []).slice();
      if (!toggleInTags(arr, b.getAttribute('data-ptag'), 3)) return;
      state.profile.tags = arr;
      save();
      if (SERVER.on) api('PUT', '/api/profile', { tags: arr }).catch(function () {});
      renderProfileTags();
      toast('관심사 태그를 저장했어요');
    });
    $('#welcome-tags').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-wtag]') : null;
      if (!b) return;
      if (!toggleInTags(pendingTags, b.getAttribute('data-wtag'), 3)) return;
      syncWelcomeTagChips();
    });
    $('#create-tags').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-ctag]') : null;
      if (!b) return;
      if (!toggleInTags(createTags, b.getAttribute('data-ctag'), 3)) return;
      syncCreateTagChips();
    });
    $('#talk-tags').addEventListener('click', function (e) {
      var b = e.target.closest ? e.target.closest('[data-ttag]') : null;
      if (!b) return;
      if (!toggleInTags(talkTags, b.getAttribute('data-ttag'), 3)) return;
      syncTalkTagChips();
      hideTalkAlert('#talk-safety-alert');
    });

    // 동네 토크
    $('#btn-talk-write').addEventListener('click', openTalkSheet);
    $('#btn-talk-empty').addEventListener('click', openTalkSheet);
    $('#talk-form').addEventListener('submit', function (e) {
      e.preventDefault();
      submitTalk();
    });
    $('#talk-input').addEventListener('input', function () { hideTalkAlert('#talk-safety-alert'); });
    $('#talk-title-input').addEventListener('input', function () { hideTalkAlert('#talk-safety-alert'); });
    $('#btn-talk-to-room').addEventListener('click', talkToRoom);
    $('#talk-comment-form').addEventListener('submit', function (e) {
      e.preventDefault();
      submitTalkComment();
    });
    $('#talk-comment-input').addEventListener('input', function () { hideTalkAlert('#talk-comment-alert'); });
    $('#talk-comment-input').addEventListener('focus', function () {
      if (!isGuest()) return;
      var ti = $('#talk-comment-input');
      ti.blur();
      needsSignup('댓글을 남기려면 가입해 주세요');
    });

    window.addEventListener('popstate', function () {
      var panel = $('#room-panel');
      if (panel && panel.classList.contains('is-open')) closeRoom(true);
    });
  }

  /* ═══════════════════════════════════════════════════════════════
     홈서버 연동 — API · WebSocket · Web Push
     ═══════════════════════════════════════════════════════════════ */
  function applyServerUser(u) {
    if (!u) return;
    SERVER.user = u;
    state.profile.nick = u.nick || u.nickname || state.profile.nick;
    state.profile.photo = u.photo || u.avatar_url || null;
    state.profile.googleAvatar = u.google_avatar_url || null;
    state.profile.age = normAge(u.age);
    state.profile.gender = normGender(u.gender);
    state.profile.bio = normBio(u.bio);
    state.profile.tags = cleanTags(u.tags || []);
    state.profile.onboarded = u.onboarded === true;
    state.profile.google = u.google ? { email: u.google.email || u.email || '', name: u.google.name || u.nickname || '', at: Date.now(), demo: false } : null;
    if (u.area_key) {
      var hitA = ensureArea({ key: u.area_key, city: '', district: '', dong: '', online: 0 });
      if (hitA) state.areaKey = hitA.key;
    }
    syncGuestUi();
  }

  function mergeServerRoom(r) {
    if (!r || !r.id) return null;
    r._source = 'server';
    for (var i = 0; i < state.rooms.length; i++) {
      if (state.rooms[i].id === r.id && state.rooms[i]._source === 'server') { state.rooms[i] = r; return r; }
    }
    state.rooms.push(r);
    return r;
  }

  function mergeIncomingMessage(roomId, m) {
    if (!m) return;
    if (SERVER.user && m.uid === SERVER.user.id) m.mine = true;
    if (m.uid === 'me') m.mine = true;
    var room = findRoom(roomId);
    if (room && (!room.lastMessage || (room.lastMessage.ts || 0) <= (m.ts || 0))) room.lastMessage = m;
    if (loadedRooms[roomId]) {
      if (!state.msgs[roomId]) state.msgs[roomId] = [];
      if (!state.msgs[roomId].some(function (x) { return x.id === m.id; })) {
        state.msgs[roomId].push(m);
        state.msgs[roomId].sort(function (a, b) { return a.ts - b.ts; });
      }
    }
  }

  function applyBootstrap(d) {
    if (!d) return;
    if (d.user) applyServerUser(d.user);
    if (d.areas) {
      // 서버 DB areas(시드 + GPS 로 새로 잡힌 동적 동네)를 AREAS 에 반영
      d.areas.forEach(function (sa) { ensureArea(sa); });
    }
    if (d.settings) {
      state.notice = d.settings.notice || '';
      state.bannedWords = Array.isArray(d.settings.bannedWords) ? d.settings.bannedWords : [];
      if (d.settings.siteNotice) state.siteNotice = normalizeSiteNotice(d.settings.siteNotice);
      else if (d.settings.siteNotice === null) state.siteNotice = normalizeSiteNotice(null);
    }
    if (d.authConfig) state.authConfig = { enabled: d.authConfig.enabled === true, clientId: d.authConfig.enabled ? 'server' : '', clientSecret: '', redirectUri: '', adminEmails: '' };
    var area = d.area || state.areaKey;
    // 서버가 정한 동네(유효하지 않은 ?area= 는 서버가 기본 동네로 폴백)로 현재 동네를 맞춘다
    if (area) { var areaHit = ensureArea({ key: area, city: '', district: '', dong: '', online: 0 }); if (areaHit) state.areaKey = areaHit.key; }
    var incoming = d.rooms || [];
    // 이 동네 문맥(_viewArea)으로 불러온 방은 새 응답으로 통째로 교체한다 (인접 동네 방도 _viewArea 로 구분)
    state.rooms = state.rooms.filter(function (r) { return !(r._source === 'server' && r._viewArea === area); });
    incoming.forEach(function (r) {
      r._source = 'server';
      r._viewArea = area;
      var replaced = false;
      for (var ri = 0; ri < state.rooms.length; ri++) {
        if (state.rooms[ri]._source === 'server' && state.rooms[ri].id === r.id) { state.rooms[ri] = r; replaced = true; break; }
      }
      if (!replaced) state.rooms.push(r);
    });
    if (Array.isArray(d.joinedRooms)) {
      d.joinedRooms.forEach(function (r) { r._source = 'server'; if (!state.rooms.some(function (x) { return x.id === r.id; })) state.rooms.push(r); });
    }
    var areaTalks = d.talks || [];
    state.talks = state.talks.filter(function (t) { return !(t._source === 'server' && t._viewArea === area); });
    areaTalks.forEach(function (t) {
      t._source = 'server';
      t._viewArea = area;
      var replacedT = false;
      for (var ti = 0; ti < state.talks.length; ti++) {
        if (state.talks[ti]._source === 'server' && state.talks[ti].id === t.id) { state.talks[ti] = t; replacedT = true; break; }
      }
      if (!replacedT) state.talks.push(t);
    });
    if (d.joined) state.joined = d.joined;
    if (Array.isArray(d.blocked)) state.blocked = d.blocked;
    if (d.mutedRooms && typeof d.mutedRooms === 'object') state.mutedRooms = d.mutedRooms;
    if (Array.isArray(d.reports)) state.reports = d.reports;
    if (d.kicked && typeof d.kicked === 'object') state.kicked = d.kicked;
    if (d.talkRooms && typeof d.talkRooms === 'object') state.talkRooms = d.talkRooms;
    if (d.moderation && typeof d.moderation === 'object') state.moderation = d.moderation;
    syncUnreadFromRooms();
    save();
  }

  function serverLoadArea(areaKey) {
    var qs = '?area=' + encodeURIComponent(areaKey) + gpsQuery();
    if (filters.radius !== 'all') qs += '&radius=' + encodeURIComponent(filters.radius);
    if (filters.gender) qs += '&gender=' + encodeURIComponent(filters.gender);
    return api('GET', '/api/bootstrap' + qs).then(function (d) {
      applyBootstrap(d);
      return d;
    });
  }

  function serverAreaChanged(key) {
    // 게스트는 내 프로필(area_key)이 없으므로 공개 읽기(bootstrap?area=)만 새로 불러온다
    if (!isGuest()) api('PUT', '/api/profile', { areaKey: key }).catch(function () {});
    wsSend({ type: 'set_area', areaKey: key });
    serverLoadArea(key).then(function () {
      renderHome();
      renderJoined();
      renderProfile();
      if (homeMode === 'talks') renderTalkList();
    }).catch(function () {});
  }

  function paintRoomHeader(room) {
    if (!room) return;
    var isLounge = room.id.indexOf('lounge-') === 0;
    $('#room-title').textContent = room.title;
    $('#room-sub').textContent = isLounge ? '광역 라운지 · ' + memberLabel(room) : distLabel(room) + ' · ' + memberLabel(room);
  }

  function serverEnterRoom(room) {
    var rid = room.id;
    if (isGuest()) {
      // 게스트: 입장(join) 없이 공개 읽기 API로 대화 내용만 불러온다
      api('GET', '/api/rooms/' + encodeURIComponent(rid) + '/messages' + areaQuery()).then(function (d) {
        if (!d) return;
        if (d.room) mergeServerRoom(d.room);
        state.msgs[rid] = d.messages || [];
        loadedRooms[rid] = true;
        var fresh = findRoom(rid);
        if (currentRoom && currentRoom.id === rid) {
          currentRoom = fresh || currentRoom;
          paintRoomHeader(currentRoom);
          renderRoomHost(currentRoom);
          renderRoomMessages();
        }
        renderJoined();
        renderHome();
      }).catch(function () {});
      return;
    }
    var joinP = api('POST', '/api/rooms/' + encodeURIComponent(rid) + '/enter', {}).then(function (d) {
      if (d && d.room) mergeServerRoom(d.room);
      applyEntryResult(d && d.entry);
    }).catch(function (e) {
      if (e && e.status === 402) {
        // 포인트 부족 — 입장 거부, 방을 닫고 안내 + 포인트 시트 (과금 ON 일 때만 402 가 온다)
        handleInsufficientPoints(e.data || {});
        if (currentRoom && currentRoom.id === rid) closeRoom(true);
        return 'denied';
      }
      if (e && e.data && e.data.error === 'profile_required') {
        state.profile.onboarded = false; save(); syncGuestUi(); openWelcome('가입을 마무리해 주세요');
      }
      else if (e && e.data && e.data.error === 'room_full') toast('정원이 찼어요 · 다른 방을 둘러보세요');
      else if (e && e.data && e.data.error === 'room_closed') toast('종료된 방이에요');
      else if (e && e.status === 401) toast('로그인 후 이용할 수 있어요');
      return null;
    });
    joinP.then(function (res) {
      if (res === 'denied') return null;
      return api('GET', '/api/rooms/' + encodeURIComponent(rid) + '/messages' + areaQuery());
    }).then(function (d) {
      if (!d) return;
      if (d.room) mergeServerRoom(d.room);
      state.msgs[rid] = d.messages || [];
      loadedRooms[rid] = true;
      var fresh = findRoom(rid);
      if (fresh && !state.joined[rid]) state.joined[rid] = fresh.joinedAt || Date.now();
      if (currentRoom && currentRoom.id === rid) {
        currentRoom = fresh || currentRoom;
        paintRoomHeader(currentRoom);
        renderRoomHost(currentRoom);
        renderRoomMessages();
      }
      wsSubscribe(rid);
      renderJoined();
      renderHome();
      if (currentRoom && currentRoom.id === rid) maybeShowPushPrompt();
    }).catch(function () {});
  }

  function serverBoot() {
    api('GET', '/api/auth/me').then(function (me) {
      if (me && me.user) {
        applyServerUser(me.user);
      } else {
        // 로그인 세션이 없으면 게스트 — 가입 시트 없이 바로 둘러보기
        SERVER.user = null;
        state.profile.onboarded = false;
      }
      return api('GET', '/api/auth/providers');
    }).then(function (p) {
      SERVER.providers = p || SERVER.providers;
      var gOn = !!(p && p.google && p.google.enabled);
      state.authConfig = { enabled: gOn, clientId: gOn ? 'server' : '', clientSecret: '', redirectUri: '', adminEmails: '' };
      renderGoogleUi();
      renderProfile();
      renderHome();
      renderJoined();
      syncGuestUi();
      return serverAfterLogin();
    }).catch(function () {
      renderHome(); renderProfile();
      toast('홈서버에 연결하지 못했어요 · 잠시 후 새로고침해 주세요');
    });
  }

  function serverAfterLogin() {
    syncGuestUi();
    if (SERVER.user) loadPoints(); else { POINTS.data = null; renderPointsUi(); }
    var entry = readEntryParams();
    entryLink = entry;
    // ?area=<키> — 해당 동네를 초기 동네로 선택해 열기
    if (entry.areaKey && entry.areaKey !== state.areaKey) switchAreaLocal(entry.areaKey);
    // ?room=<방ID> — 방을 먼저 조회해 그 방이 있는 동네를 기준 동네로 삼는다 (동네·GPS 무관)
    var roomP = Promise.resolve(null);
    if (entry.roomId) {
      roomP = api('GET', '/api/rooms/' + encodeURIComponent(entry.roomId)).then(function (d) {
        return (d && d.room) ? d.room : null;
      }).catch(function () { return null; });
    }
    return roomP.then(function (room) {
      if (entry.roomId && !room) {
        entry.roomMissing = true;
        toast('초대한 방을 찾지 못했어요 · 동네를 둘러볼게요');
      }
      if (room) {
        if (room.areaKey && room.areaKey !== state.areaKey) switchAreaLocal(room.areaKey);
        mergeServerRoom(room);
      }
      if (SERVER.user) setupPushSubscription();   // 게스트는 WebSocket·푸시 없이 공개 읽기만
      if (SERVER.user) loadReceivedInvites();
      return serverLoadArea(state.areaKey).then(function () {
        // 초대·지역 링크로 다른 동네에 들어온 로그인 회원은 선택 동네를 내 정보에도 반영
        if (SERVER.user && state.areaKey && SERVER.user.area_key !== state.areaKey) {
          SERVER.user.area_key = state.areaKey;
          api('PUT', '/api/profile', { areaKey: state.areaKey }).catch(function () {});
        }
        renderHome();
        renderJoined();
        renderProfile();
        // 로그인은 됐지만 아직 가입(프로필)을 마치지 않은 회원 — 시작하기 시트를 열어 바로 마무리하게 한다
        if (SERVER.user && state.profile.onboarded !== true) {
          setTimeout(function () {
            var w = document.getElementById('sheet-welcome');
            if (w && w.hidden) openWelcome('가입을 마무리해 주세요');
          }, 320);
        }
        if (SERVER.user) wsConnect();
        if (SERVER.user) { loadPoints(); handlePointsPaymentReturn(); }
        setTimeout(applyDeepLink, 120);
      }).catch(function () {}).then(function () { autoGpsOnStart(); });
    });
  }

  /* ── WebSocket ── */
  function wsSend(obj) {
    try { if (SERVER.ws && SERVER.ws.readyState === 1) SERVER.ws.send(JSON.stringify(obj)); } catch (e) {}
  }
  function wsSubscribe(roomId) { wsSend({ type: 'subscribe', roomId: roomId }); }

  function wsConnect() {
    if (!SERVER.on || !SERVER.user || !state.profile.onboarded) return;
    if (SERVER.ws && (SERVER.ws.readyState === 0 || SERVER.ws.readyState === 1)) return;
    var base = API_BASE || (location.protocol === 'https:' ? 'https://' + location.host : 'http://' + location.host);
    var wsTarget = base.replace(/^http/i, 'ws') + '/ws' + (SESSION_TOKEN ? '?token=' + encodeURIComponent(SESSION_TOKEN) : '');
    var ws;
    try { ws = new WebSocket(wsTarget); } catch (e) { return; }
    SERVER.ws = ws;
    ws.onopen = function () {
      SERVER.wsReady = true;
      SERVER.wsRetry = 0;
      wsSend({ type: 'set_area', areaKey: state.areaKey });
      if (currentRoom) wsSubscribe(currentRoom.id);
    };
    ws.onmessage = function (ev) {
      var d = null;
      try { d = JSON.parse(ev.data); } catch (e) { return; }
      if (d && d.type) handleWsEvent(d);
    };
    ws.onclose = function (e) {
      SERVER.wsReady = false;
      SERVER.ws = null;
      if (e && e.code === 4409) {
        // 서버가 아직 가입(온보딩) 미완료로 판단 — 표시 상태를 맞추고 시작하기 시트를 열어 마무리하게 한다
        state.profile.onboarded = false;
        save();
        syncGuestUi();
        openWelcome('가입을 마무리해 주세요');
        return;
      }
      if (e && (e.code === 4401 || e.code === 4403)) return;
      SERVER.wsRetry = Math.min((SERVER.wsRetry || 0) + 1, 6);
      setTimeout(wsConnect, 1500 * SERVER.wsRetry);
    };
    ws.onerror = function () {};
  }

  function handleWsEvent(d) {
    if (d.type === 'hello') {
      if (d.online) {
        Object.keys(d.online).forEach(function (k) { for (var i = 0; i < AREAS.length; i++) if (AREAS[i].key === k) AREAS[i].online = d.online[k] || 0; });
        if (!currentRoom) renderHome();
      }
      return;
    }
    if (d.type === 'room_invite' && d.invite) {
      if (!receivedInvites.some(function (x) { return x.id === d.invite.id; })) receivedInvites.unshift(d.invite);
      renderReceivedInvites();
      toast('새 방 초대가 왔어요 · ' + (d.invite.roomTitle || '채팅방'));
      return;
    }
    if (d.type === 'invite_responded') return;
    if (d.type === 'online' && d.online) {
      Object.keys(d.online).forEach(function (k) { for (var i = 0; i < AREAS.length; i++) if (AREAS[i].key === k) AREAS[i].online = d.online[k] || 0; });
      if (!currentRoom) renderHome();
      return;
    }
    if (d.type === 'message' && d.roomId && d.message) {
      var m = d.message;
      var viewing = !!(currentRoom && currentRoom.id === d.roomId);
      var room = findRoom(d.roomId);
      var mine = isMineMsg(m);
      if (!mine && isBlocked(m.uid)) return;   // 차단한 사람의 메시지는 알림·목록에도 반영하지 않는다 (서버도 내려보내지 않음)
      mergeIncomingMessage(d.roomId, m);
      if (viewing) {
        // 보고 있는 방에 새 메시지 → 읽음 시각 갱신 · 안 읽은 배지 0
        markRoomRead(d.roomId, m.ts);
        renderRoomMessages();
      } else {
        if (!mine && room && !isRoomMuted(d.roomId)) bumpUnread(d.roomId, m.ts);
        renderHome();
        renderJoined();
        if (!mine && room && state.joined[d.roomId] && !isRoomMuted(d.roomId) && pushWanted()) {
          var s = { roomId: room.id, roomTitle: room.title, nick: m.nick, text: messagePreview(m) };
          showInAppNotif(s);
          showSystemNotification(s);
        }
      }
      return;
    }
    if (d.type === 'room_activity' && d.roomId && d.message) {
      var ra = findRoom(d.roomId);
      var ram = d.message;
      var viewingRa = !!(currentRoom && currentRoom.id === d.roomId);
      var mineRa = isMineMsg(ram);
      if (mineRa) return;
      if (ram && isBlocked(ram.uid)) return;
      if (ra && !viewingRa) {
        // 방 목록 미리보기와 열려 있던 방 메시지 캐시에도 최신 메시지를 반영
        mergeIncomingMessage(d.roomId, ram);
        if (!ra.lastMessage || (ra.lastMessage.ts || 0) <= (ram.ts || 0)) ra.lastMessage = ram;
        if (!isRoomMuted(d.roomId)) {
          bumpUnread(d.roomId, ram.ts);
          // 앱 안 상단 배너 + (백그라운드일 때만) 기기 알림
          var ras = {
            roomId: ra.id, roomTitle: ra.title, nick: ram.nick,
            text: messagePreview(ram)
          };
          showInAppNotif(ras);
          try {
            if (typeof document !== 'undefined' && document.hidden && notifPermission() === 'granted') {
              showSystemNotificationThrottled(ras);
            }
          } catch (e) {}
        }
        renderHome();
        renderJoined();
      }
      return;
    }
    if (d.type === 'message_deleted') {
      if (loadedRooms[d.roomId]) state.msgs[d.roomId] = (state.msgs[d.roomId] || []).filter(function (x) { return x.id !== d.messageId; });
      if (currentRoom && currentRoom.id === d.roomId) renderRoomMessages();
      return;
    }
    if (d.type === 'message_hidden') {
      if (state.moderation && Array.isArray(state.moderation.hiddenMsgs) && state.moderation.hiddenMsgs.indexOf(d.messageId) === -1) state.moderation.hiddenMsgs.push(d.messageId);
      if (currentRoom && currentRoom.id === d.roomId) renderRoomMessages();
      return;
    }
    if (d.type === 'room_update' || d.type === 'room_created') {
      if (d.room) {
        // 인접 생활권 동네의 실시간 방도 내 동네 목록(_viewArea)에 나타나게 한다
        if (d.room.areaKey !== state.areaKey && !d.room._viewArea) d.room._viewArea = state.areaKey;
        mergeServerRoom(d.room);
        renderHome(); renderJoined();
        if (currentRoom && currentRoom.id === d.room.id) {
          currentRoom = findRoom(d.room.id) || currentRoom;
          paintRoomHeader(currentRoom);
          renderRoomHost(currentRoom);
          renderRoomMessages();
        }
      }
      return;
    }
    if (d.type === 'room_reopened') { if (state.moderation && state.moderation.closedRooms) delete state.moderation.closedRooms[d.roomId]; renderHome(); return; }
    if (d.type === 'room_closed' || d.type === 'room_deleted') {
      if (!state.moderation) state.moderation = { hiddenMsgs: [], suspended: {}, closedRooms: {}, log: [] };
      if (!state.moderation.closedRooms) state.moderation.closedRooms = {};
      state.moderation.closedRooms[d.roomId] = { at: Date.now(), title: d.title || '' };
      if (currentRoom && currentRoom.id === d.roomId) {
        closeRoom(true);
        toast(d.type === 'room_closed' ? '관리자가 이 방을 종료했어요' : '이 방이 삭제됐어요');
      }
      if (d.type === 'room_deleted') {
        state.rooms = state.rooms.filter(function (r) { return r.id !== d.roomId; });
        delete state.joined[d.roomId];
      }
      renderHome(); renderJoined();
      return;
    }
    if (d.type === 'user_kicked') {
      if (!state.kicked) state.kicked = {};
      if (!state.kicked[d.roomId]) state.kicked[d.roomId] = [];
      if (state.kicked[d.roomId].indexOf(d.userId) === -1) state.kicked[d.roomId].push(d.userId);
      if (currentRoom && currentRoom.id === d.roomId) renderRoomMessages();
      return;
    }
    if (d.type === 'user_suspended') {
      if (!state.moderation) state.moderation = { hiddenMsgs: [], suspended: {}, closedRooms: {}, log: [] };
      if (!state.moderation.suspended) state.moderation.suspended = {};
      state.moderation.suspended[d.userId] = { nick: d.nick || '', at: Date.now() };
      if (currentRoom) renderRoomMessages();
      if (homeMode === 'talks') renderTalkList();
      if (currentTalk && document.getElementById('sheet-talk-detail') && !document.getElementById('sheet-talk-detail').hidden) renderTalkDetail();
      return;
    }
    if (d.type === 'user_unsuspended') {
      if (state.moderation && state.moderation.suspended) delete state.moderation.suspended[d.userId];
      if (currentRoom) renderRoomMessages();
      if (homeMode === 'talks') renderTalkList();
      if (currentTalk && document.getElementById('sheet-talk-detail') && !document.getElementById('sheet-talk-detail').hidden) renderTalkDetail();
      return;
    }
    if (d.type === 'points_updated') {
      // 잔액 변동 실시간 반영 (다른 탭·기기에서 입장·충전·운영자 조정이 일어난 경우)
      if (POINTS.data) {
        if (typeof d.points === 'number') POINTS.data.points = d.points;
        renderPointsUi();
        var pSheet = document.getElementById('sheet-points');
        if (pSheet && !pSheet.hidden) loadPointsLedger();
      } else {
        loadPoints();
      }
      return;
    }
    if (d.type === 'points_settings_updated') {
      // 관리자가 결제·포인트 토글을 바꾼 경우 — 켜지면 배지·시트가 나타나고, 꺼지면 모두 사라진다
      loadPoints().then(function () {
        var pSheet2 = document.getElementById('sheet-points');
        if ((!pointsActive()) && pSheet2 && !pSheet2.hidden) closeSheet('sheet-points');
      });
      return;
    }
    if (d.type === 'notice_updated') { state.notice = d.text || ''; renderHome(); return; }
    if (d.type === 'site_notice_updated') { state.siteNotice = normalizeSiteNotice(d.notice); renderSiteNotice(); return; }
    if (d.type === 'banned_words_updated') { state.bannedWords = d.words || []; return; }
    if (d.type === 'auth_config_updated') {
      var en = d.enabled === true;
      state.authConfig = { enabled: en, clientId: en ? 'server' : '', clientSecret: '', redirectUri: '', adminEmails: '' };
      renderGoogleUi();
      return;
    }
    if (d.type === 'talk_created' && d.talk) {
      d.talk._source = 'server';
      if (d.talk.areaKey !== state.areaKey && !d.talk._viewArea) d.talk._viewArea = state.areaKey;
      if (!isHiddenTalk(d.talk) && !findTalk(d.talk.id)) state.talks.unshift(d.talk);
      if (homeMode === 'talks') renderTalkList();
      return;
    }
    if (d.type === 'talk_comment' && d.talkId && d.comment) {
      if (d.comment.uid && d.comment.uid !== 'me' && isHiddenTalkAuthor(d.comment.uid)) return;
      var t = findTalk(d.talkId);
      if (t) {
        if (!Array.isArray(t.comments)) t.comments = [];
        if (!t.comments.some(function (c) { return c.id === d.comment.id; })) t.comments.push(d.comment);
        if (currentTalk && currentTalk.id === d.talkId) {
          currentTalk = t;
          var ds = document.getElementById('sheet-talk-detail');
          if (ds && !ds.hidden) renderTalkDetail();
        }
        if (homeMode === 'talks') renderTalkList();
      }
      return;
    }
    if (d.type === 'talk_hidden' || d.type === 'talk_comment_hidden') {
      if (!state.moderation) state.moderation = { hiddenMsgs: [], suspended: {}, closedRooms: {}, log: [] };
      if (!Array.isArray(state.moderation.hiddenMsgs)) state.moderation.hiddenMsgs = [];
      var hid = d.type === 'talk_hidden' ? d.talkId : d.commentId;
      if (hid && state.moderation.hiddenMsgs.indexOf(hid) === -1) state.moderation.hiddenMsgs.push(hid);
      save();
      if (homeMode === 'talks') renderTalkList();
      if (currentTalk) {
        var tdSheet = document.getElementById('sheet-talk-detail');
        if (d.type === 'talk_hidden' && currentTalk.id === d.talkId) closeSheet('sheet-talk-detail');
        else if (d.type === 'talk_comment_hidden' && currentTalk.id === d.talkId && tdSheet && !tdSheet.hidden) renderTalkDetail();
      }
      return;
    }
    if (d.type === 'talk_deleted') {
      state.talks = state.talks.filter(function (x) { return x.id !== d.talkId; });
      if (currentTalk && currentTalk.id === d.talkId) closeSheet('sheet-talk-detail');
      if (homeMode === 'talks') renderTalkList();
      renderHome();
      return;
    }
    if (d.type === 'talk_comment_deleted') {
      var td = findTalk(d.talkId);
      if (td && Array.isArray(td.comments)) td.comments = td.comments.filter(function (x) { return x.id !== d.commentId; });
      var tdSheet2 = document.getElementById('sheet-talk-detail');
      if (currentTalk && currentTalk.id === d.talkId && tdSheet2 && !tdSheet2.hidden) renderTalkDetail();
      if (homeMode === 'talks') renderTalkList();
      return;
    }
    if (d.type === 'report_resolved' || d.type === 'report_reopened') {
      if (d.report) {
        var rid = d.report.id, hitIdx = -1;
        for (var ri = 0; ri < state.reports.length; ri++) if (state.reports[ri].id === rid) { hitIdx = ri; break; }
        if (hitIdx !== -1) state.reports[hitIdx] = d.report; else state.reports.push(d.report);
        save();
        renderProfile();
        if (d.type === 'report_resolved') toast('신고 처리 결과가 도착했어요 · ' + (d.report.result || '처리 완료'));
      }
      return;
    }
  }

  /* ── Web Push 구독 ── */
  function urlBase64ToUint8Array(base64String) {
    var padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    var base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    var raw = atob(base64);
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function setupPushSubscription() {
    if (!SERVER.on || !state.profile.pushEnabled) return;
    if (IS_TOSS_MINIAPP || API_BASE !== '') return;   // 토스 미니앱 WebView 에서는 웹푸시 사용 안 함
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    if (notifPermission() !== 'granted') return;
    navigator.serviceWorker.ready.then(function (reg) {
      return api('GET', '/api/push/vapid-public-key').then(function (d) {
        var key = d && (d.publicKey || d.key);
        if (!key) return null;
        return reg.pushManager.getSubscription().then(function (sub) {
          return sub || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(key) });
        });
      }).then(function (sub) {
        if (!sub) return;
        var j = sub.toJSON ? sub.toJSON() : sub;
        return api('POST', '/api/push/subscribe', { subscription: j, user_agent: navigator.userAgent }).catch(function () {});
      });
    }).catch(function () {});
  }
  function serverUnsubscribePush() {
    if (!SERVER.on || !('serviceWorker' in navigator)) return;
    if (IS_TOSS_MINIAPP || API_BASE !== '') return;
    navigator.serviceWorker.ready.then(function (reg) { return reg.pushManager.getSubscription(); }).then(function (sub) {
      if (sub) return api('DELETE', '/api/push/subscribe', { endpoint: sub.endpoint }).catch(function () {});
    }).catch(function () {});
  }

  /* ── 라운지 방 ────────────────────────────────────────── */
  function loungeRoom(key) {
    // 운영(서버 모드): 실제 라운지 방이 있을 때만, 없으면 null — 예전 데모 라운지는 만들지 않는다
    for (var li = 0; li < state.rooms.length; li++) if (state.rooms[li].id === 'lounge-' + key && state.rooms[li]._source === 'server' && !state.rooms[li].demo) return state.rooms[li];
    return null;
  }

  // findRoom 이 라운지도 찾도록 확장
  var _findRoom = findRoom;
  findRoom = function (id) {
    var room = (id && id.indexOf('lounge-') === 0) ? loungeRoom(id.slice(7)) : _findRoom(id);
    if (room && isRoomClosed(room.id)) return null;
    return room;
  };

  /* ── 시작 ─────────────────────────────────────────────── */
  function init() {
    bind();
    renderSiteNotice();
    syncFilterChips();
    renderHome();
    renderJoined();
    renderProfile();
    syncFab();

    if (SERVER.on) {
      serverBoot();
    } else {
      // 첫 접속에도 가입 시트를 강제로 띄우지 않고 바로 홈(방 목록·동네 토크)을 보여준다
      // 알림을 눌러 들어온 경우(?room= / ?talk=) — 가입 완료 상태면 바로 그 방·토크를 연다
      setTimeout(applyDeepLink, 80);
      setTimeout(autoGpsOnStart, 120);
    }
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('message', function (e) {
        var d = e.data || {};
        if (d.type === 'dongnetalk-open-room' && d.roomId) openRoom(d.roomId);
      });
    }

    // 관리자 페이지(admin.html)·다른 탭에서 바꾼 내용을 새로고침 없이 반영
    window.addEventListener('storage', function (e) {
      if (SERVER.on || e.key !== LS_KEY) return;
      var openId = currentRoom ? currentRoom.id : null;
      var googleWasOn = googleLoginAvailable();
      var googleClientBefore = googleConfig().clientId;
      state = load();
      purgeLegacyDemoData(state);
      if (!state.profile.onboarded) {
        // 회원가입 전 상태(다른 탭 초기화 등)로 돌아가면 방만 닫고 둘러보기 화면으로 둔다
        if (currentRoom) closeRoom(true);
      }
      if (openId && !findRoom(openId)) {
        closeRoom(true);
        toast('관리자가 이 방을 종료했어요');
        return;
      }
      renderHome();
      renderJoined();
      renderProfile();
      if (currentRoom) {
        renderRoomHost(currentRoom);
        renderRoomMessages();
      }
      var detailSheet = document.getElementById('sheet-talk-detail');
      if (currentTalk && detailSheet && !detailSheet.hidden) {
        var refreshedTalk = findTalk(currentTalk.id);
        if (refreshedTalk) { currentTalk = refreshedTalk; renderTalkDetail(); }
      }
      var googleNowOn = googleLoginAvailable();
      if (googleWasOn !== googleNowOn || (googleNowOn && googleClientBefore !== googleConfig().clientId)) {
        toast(googleNowOn
          ? '관리자 설정으로 Google 로그인이 활성화됐어요'
          : '관리자 설정으로 Google 로그인이 꺼졌어요');
      }
    });


    // 서비스워커 (PWA 설치 지원 · 홈서버 https 또는 localhost)
    var swAllowed = (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1') && !IS_TOSS_MINIAPP && API_BASE === '';
    if ('serviceWorker' in navigator && swAllowed) {
      window.addEventListener('load', function () {
        navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(function (reg) {
          try { reg.update(); } catch (e) {}
        }).catch(function () {});
      });
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

  /* 토스 미니앱 내비게이션 바 뒤로가기(graniteEvent.backEvent)·시스템 뒤로가기:
     열린 시트 → 채팅방 순으로 한 단계씩 닫는다. 더 닫을 것이 없으면 'exit'(미니앱 닫기). */
  window.__dtalkHandleBack = function () {
    if (closeTopSheet()) return 'handled';
    var panel = document.getElementById('room-panel');
    if (panel && panel.classList.contains('is-open')) { closeRoom(true); return 'handled'; }
    return 'exit';
  };

  /* 데모 검증용 — 늦은 답장을 기다리지 않고 바로 도착시킴(알림 확인). 화면에는 영향 없음 */
  window.__dongneTalk = {
    lateReply: function (roomId) {
      var id = roomId || (currentRoom ? currentRoom.id : '') || Object.keys(state.joined || {})[0];
      var room = findRoom(id);
      if (!room) return false;
      var cand = replyCandidates(room);
      var uids = Object.keys(cand);
      if (!uids.length) return false;
      deliverLateReply({ roomId: room.id, roomTitle: room.title, uid: uids[0], nick: cand[uids[0]], cat: room.cat });
      return true;
    },
    version: '1.9',
    shareInvite: shareInvite,
    inviteInfo: inviteInfo,
    inviteUrlFor: inviteUrlFor,
    openInviteSheet: openInviteSheet,
    isTossMiniApp: isTossMiniApp,
    isTossMini: IS_TOSS_MINIAPP,
    shareInToss: shareInToss,
    shareDiag: function () { return lastShareDiag; },
    unread: function () { return Object.assign({}, state.unread || {}); },
    lastRead: function () { return Object.assign({}, state.lastRead || {}); },
    pushEnabled: function () { return !!(state.profile && state.profile.pushEnabled === true); },
    wsReady: function () { return !!(SERVER.ws && SERVER.ws.readyState === 1); },
    areaInfo: function () { return { key: state.areaKey, mode: state.areaMode, chosen: state.areaChosen === true }; },
    autoGps: autoGpsOnStart,
    siteNotice: function () { return normalizeSiteNotice(state.siteNotice); },
    refreshSiteNotice: function () { return api('GET', '/api/notice').then(function (d) { state.siteNotice = normalizeSiteNotice(d); renderSiteNotice(); return state.siteNotice; }); }
  };
})();
