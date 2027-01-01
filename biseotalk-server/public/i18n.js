'use strict';
/* ═══════════════════════════════════════════════════════════════════════
   비서톡 🌐 KO/EN 정적 다국어 (2027-01-02)
   · 우선순위: localStorage 'biseotalk_lang' ('ko' | 'en')
               → navigator.languages / navigator.language (ko* = 'ko', 그 외 = 'en')
   · 첫 페인트 전에 <html lang> 을 맞추고, DOM 준비 후 [data-i18n] 정적 문구를 바꾼다.
   · app.js 등 동적 문구는 window.BiseoI18n.tr('한국어 원문', {변수}) 로 번역한다.
     → 사용자 생성 콘텐츠(방 제목·메시지·메모·할 일·AI 응답)는 tr() 을 거치지 않으므로 절대 번역되지 않는다.
   · CSP(script-src 'self') 유지 — 외부 동기 스크립트, 인라인 스크립트/핸들러 없음.
   · 비용 0원 · 서버/API/DB/SEO(기본 <html lang="ko">·메타) 그대로.
   ═══════════════════════════════════════════════════════════════════════ */
(function () {
  var STORAGE_KEY = 'biseotalk_lang';
  var root = (typeof window !== 'undefined') ? window : (typeof globalThis !== 'undefined' ? globalThis : {});

  /* 한국어 원문 → English. {name} 자리는 변수로 치환된다. */
  var EN = {
    /* ── 공통 · 브랜드 ─────────────────────────────────────────────── */
    '비서톡': 'BiseoTalk',
    '사이트 안내': 'Site navigation',
    '가이드': 'Guides',
    '소개': 'About',
    'FAQ': 'FAQ',
    'Google 로그인': 'Sign in',
    '다크 모드 토글': 'Toggle dark mode',
    '라이트 모드로 전환': 'Switch to light mode',
    '라이트': 'Light',
    '사용 가이드 열기': 'Open user guide',
    '처음이신가요? 쉬운 사용 가이드': 'New here? Easy user guide',
    '사용 가이드': 'User guide',
    '비서톡 앱 설치': 'Install BiseoTalk app',
    '홈 화면에 앱으로 설치': 'Install as an app on your home screen',
    '앱 설치': 'Install app',
    '가입 없이 · 이름만': 'No sign-up · Just a name',
    '내 방 목록': 'My rooms',
    '약관 및 정책': 'Terms and policies',
    '안내 및 정책 링크': 'Info and policy links',
    '개인정보처리방침': 'Privacy Policy',
    '이용약관': 'Terms of Service',
    '쿠키 안내': 'Cookie Notice',
    '쿠키 설정 변경': 'Cookie settings',
    '광고': 'Advertisement',
    '📢 공지': '📢 Notice',
    '처음으로': 'Back to home',
    '내 이름': 'Your name',
    '예: 성환': 'e.g. Alex',
    '예: 민수': 'e.g. Alex',

    /* ── 첫 화면 히어로 ───────────────────────────────────────────── */
    '한 방에 모이는': 'Everyone in one room',
    '나만의 AI 비서 팀': 'Your own AI assistant team',
    '친구도, 제미나이 · 챗GPT · 클로드도 한 방에.': 'Friends, Gemini, ChatGPT, and Claude — all in one room.',
    '이름만 쓰고 방을 만들면 바로 시작해요.': 'Just type a name, create a room, and get started.',
    '예시 화면: 성환님이 말하면 피클·뮤즈·제미나이가 차례로 답하고 회의록 결론까지 정리하는 미리보기 데모': 'Preview demo: you speak and Pickle, Muse, and Gemini reply in turn, wrapping up with a meeting-minutes conclusion',
    '💼 주간 업무 정리방': '💼 Weekly work wrap-up',
    '미리보기 데모': 'Preview demo',
    '성환': 'Alex',
    '이번 주 할 일 좀 정리해 줘. 회의록도 남겨 줘 📝': "Can you tidy up this week's to-dos? And keep the minutes 📝",
    '피클': 'Pickle',
    '할 일 3건을 보드에 정리해 뒀어요 ✅': "I've put 3 to-dos on the board ✅",
    '뮤즈': 'Muse',
    '커넥터': 'Connector',
    '목요일 미팅 일정도 캘린더에서 찾았어요 📅': "I also found Thursday's meeting in your calendar 📅",
    '제미나이': 'Gemini',
    '[결론]': '[Conclusion]',
    '이번 주 우선순위는 견적서 발송 → 미팅 준비 순서예요.': "This week's priority: send the quotes first, then prep the meeting.",
    '📋 회의록 자동 저장': '📋 Minutes auto-saved',
    '예시 화면 · 실제 대화가 아니에요': 'Preview · not a real conversation',

    /* ── 방 만들기 카드 ───────────────────────────────────────────── */
    '방 만들기': 'Create a room',
    '이름만 있으면 바로': 'Just a name is enough',
    '어떤 방을 만들까요?': 'What kind of room?',
    '방 목적 템플릿': 'Room purpose templates',
    '방 이름': 'Room name',
    '(선택)': '(optional)',
    '비워 두면 템플릿 이름으로 만들어져요': 'Leave blank to use the template name',
    '대화 보관 기간': 'Chat retention',
    '1일': '1 day',
    '7일': '7 days',
    '30일 (기본)': '30 days (default)',
    '90일': '90 days',
    '♾ 계속 보관 (삭제 안 함)': '♾ Keep forever (never delete)',
    '♾ 계속 보관을 고르면 대화가 자동으로 지워지지 않아요.': 'With ♾ Keep forever, chats are never deleted automatically.',
    '초대는 링크 하나로 · 링크를 받은 친구도 이름만 쓰면 들어와요': 'Invite with a single link · friends who get it just type a name',
    '대화는 방장이 정한 기간(기본 30일) 뒤 자동으로 지워지고, ♾ 계속 보관은 지워지지 않아요': "Chats auto-delete after the host's period (30 days by default); ♾ Keep forever never deletes them",

    /* ── AI 배지 마퀴 ─────────────────────────────────────────────── */
    '함께 쓰는 AI와 기능': 'AIs and features you use together',
    '🧠 피클 (MCP)': '🧠 Pickle (MCP)',
    '🎵 뮤즈 (커넥터)': '🎵 Muse (Connector)',
    '⚡ 실시간 스트리밍': '⚡ Live streaming',
    '📋 자동 회의록': '📋 Auto minutes',
    '✅ 할 일 보드': '✅ To-do board',
    '📌 핵심 메모': '📌 Core memo',

    /* ── 3단 Bento ───────────────────────────────────────────────── */
    '비서톡 주요 기능': 'BiseoTalk features',
    '실시간 협업': 'Real-time collaboration',
    'SSE 스트리밍 & 👑 팀장 AI': 'SSE streaming & 👑 Team-lead AI',
    '답변이 글자 단위로 흘러나오고, 👑 팀장 AI가 다른 비서들의 의견을 모아 결론을 정리해요.': "Answers stream in character by character, and the 👑 Team-lead AI gathers the other assistants' input into a conclusion.",
    '실시간 답변': 'Live answer',
    '👑 팀장 AI · 결론 정리': '👑 Team-lead AI · wraps it up',
    '기억하는 워크스페이스': 'A workspace that remembers',
    '할 일 보드 · 핵심 메모 · 자동 회의록': 'To-do board · Core memo · Auto minutes',
    '할 일은 보드에 쌓이고, 방의 핵심 메모와 회의록 [결론]이 대화 밖에 남아요.': "To-dos stack up on the board, and the room's core memo and minutes [Conclusion] stay outside the chat.",
    '안전한 내 방': 'Your private room',
    'Google 방 동기화 · AES-256 암호화 · ♾ 계속 보관': 'Google room sync · AES-256 encryption · ♾ Keep forever',
    'Google 로그인으로 내 방 목록을 기기끼리 잇고, API 키는 AES-256으로 암호화해 저장해요.': 'Sign in with Google to sync your room list across devices — API keys are stored encrypted with AES-256.',
    '☁️ Google 방 동기화': '☁️ Google room sync',
    '🔐 API 키 AES-256': '🔐 API key AES-256',
    '♾ 계속 보관': '♾ Keep forever',

    /* ── 푸터 ────────────────────────────────────────────────────── */
    '비서톡 · 친구도 내 AI 비서들도 한 방에 · 가입 없이 이름만': 'BiseoTalk · Friends and your AI assistants in one room · No sign-up, just a name',

    /* ── 초대 입장 ───────────────────────────────────────────────── */
    '입장하기': 'Join room',
    '이 초대 링크는 더 이상 쓸 수 없어요.': 'This invite link is no longer valid.',
    '방장에게 새 초대 링크를 받아 주세요.': 'Ask the host for a new invite link.',

    /* ── 채팅방 정적 UI ──────────────────────────────────────────── */
    '첫 화면으로 (방은 그대로 남아 있어요)': 'Back to home (your room stays as is)',
    '홈으로': 'Go home',
    '홈': 'Home',
    '대화 검색': 'Search chat',
    '브라우저 알림': 'Browser notifications',
    '브라우저 알림 꺼짐': 'Browser notifications off',
    '🤖 AI 초대': '🤖 Invite AI',
    '📖 사용 가이드': '📖 User guide',
    '방 설정': 'Room settings',
    '대화·작성자·파일명 검색': 'Search chats, authors, file names',
    '검색 닫기': 'Close search',
    '🧭 다 같이 정리해 줘': '🧭 Summarize together',
    '팀장 AI가 다른 비서들 의견을 모아 결론을 써요': "The Team-lead AI gathers everyone's input and writes the conclusion",
    '사진·파일 첨부': 'Attach photo or file',
    '사진·파일 첨부 (최대 10MB)': 'Attach photo or file (up to 10MB)',
    '메시지를 입력하세요': 'Type a message',
    '메시지 입력': 'Message input',
    '음성으로 입력': 'Voice input',
    '음성으로 입력 (한국어)': 'Voice input (Korean)',
    '보내기': 'Send',
    '@이름 으로 AI를 부를 수 있어요 · 📎 사진(png·jpg·webp·gif)·문서(pdf·txt·md·csv·json·xlsx·docx·hwp) 최대 10MB': 'Mention @name to call an AI · 📎 Photos (png·jpg·webp·gif) · Documents (pdf·txt·md·csv·json·xlsx·docx·hwp) up to 10MB',
    '방 정보': 'Room info',
    "방": "Room",
    "방장": "Host",
    "멤버": "Member",
    "다크": "Dark",
    "다크 모드로 전환": "Switch to dark mode",
    "{title} 이어서 들어가기": "Continue to {title}",
    "▶ 마지막 방 이어하기": "▶ Continue last room",
    "이름 없는 방": "Untitled room",
    "{tpl} · {role} · {ago}": "{tpl} · {role} · {ago}",
    "{title} 다시 들어가기": "Re-enter {title}",
    "{title} 목록에서 빼기": "Remove {title} from list",
    "목록에서 빼기 (방은 그대로 남아요)": "Remove from list (the room stays as is)",
    "이 브라우저에 자동으로 기억해요": "Remembered automatically in this browser",
    "다른 방 · {n}개": "Other rooms · {n}",
    "이 방은 더 이상 들어갈 수 없어요. 내 방 목록에서 정리했어요.": "This room is no longer available. Removed it from your room list.",
    "로그아웃했어요.": "Signed out.",
    "Google 사용자": "Google user",
    "{name}님 Google 로그인됨 · 내 방 목록이 기기끼리 동기화돼요": "{name} · signed in with Google · your room list syncs across devices",
    "Google 로그인됨 · 내 방 목록이 기기끼리 동기화돼요": "Signed in with Google · your room list syncs across devices",
    "내 방 목록이 기기끼리 동기화돼요": "Your room list syncs across devices",
    "동기화": "Sync",
    "Google 로그아웃": "Sign out of Google",
    "로그아웃": "Sign out",
    "관리자 페이지로 이동": "Go to admin page",
    "관리자 페이지 열기": "Open admin page",
    "관리자": "Admin",
    "Google 로그인으로 내 방 목록을 다른 기기와 이어서 쓸 수 있어요": "Sign in with Google to carry your room list across devices",
    "관리자가 키를 넣으면 켜져요": "Turns on when the admin adds a key",
    "🔒 구글 로그인 설정 대기": "🔒 Google sign-in not configured yet",
    "인터넷 연결을 확인해 주세요.": "Please check your internet connection.",
    "요청에 실패했어요 ({s})": "Request failed ({s})",
    "비워 두면 \"{t}\"(으)로 만들어져요": "Leave blank to use \"{t}\"",
    "역할 예시": "Role examples",
    "이름을 먼저 적어 주세요. (예: 성환)": "Please enter your name first. (e.g. Alex)",
    "방을 만드는 중…": "Creating the room…",
    "🔑 열쇠 백업: 로그인 없이 만든 방은 Google 로그인으로 자동 백업하거나 방 링크를 따로 저장해 두세요.": "🔑 Key backup: rooms made without signing in can be backed up automatically with Google sign-in — or save the room link somewhere safe.",
    "방을 만들지 못했어요. 잠시 뒤 다시 시도해 주세요.": "Couldn't create the room. Please try again in a moment.",
    "초대를 확인하는 중…": "Checking the invite…",
    "초대 확인": "Invite check",
    "이 초대 링크는 더 이상 쓸 수 없어요.\n방장에게 새 초대 링크를 받아 주세요.": "This invite link is no longer valid.\nAsk the host for a new invite link.",
    "{name}님이 초대했어요": "{name} invited you",
    "멤버 {n}명": "{n} members",
    "방을 찾을 수 없어요.\n링크를 다시 확인해 주세요.": "Couldn't find the room.\nPlease check the link again.",
    "이름을 적어 주세요. (예: 민수)": "Please enter your name. (e.g. Alex)",
    "들어가는 중…": "Joining…",
    "입장하지 못했어요.": "Couldn't join the room.",
    "복붙 중계": "Copy-paste relay",
    "외부 비서": "External assistant",
    "맛보기 AI": "Trial AI",
    "아직 없음": "Not yet",
    "방금 전": "Just now",
    "{n}분 전": "{n}m ago",
    "{n}시간 전": "{n}h ago",
    "{n}일 전": "{n}d ago",
    "방금 확인": "Checked just now",
    "{n}분 전 확인": "Checked {n}m ago",
    "{n}시간 전 확인": "Checked {n}h ago",
    "{n}일 전 확인": "Checked {n}d ago",
    "🛠️ 작업 중": "🛠️ Working",
    "✅ 완료": "✅ Done",
    "외부 비서는 연결된 주기에 따라 방을 확인해요": "External assistants check the room on their own schedule",
    "⏱ 주기 확인": "⏱ Periodic check",
    "마지막으로 방을 확인한 시각": "Last time it checked the room",
    "질문하면 바로 답해요": "Replies right away when you ask",
    "⚡ 즉시 응답": "⚡ Instant reply",
    "📥 대화를 {fmt} 파일로 만드는 중…": "📥 Preparing the {fmt} file…",
    "내보내지 못했어요.": "Couldn't export the chat.",
    "📥 대화를 {file} 파일로 내려받았어요.": "📥 Downloaded the chat as {file}.",
    "내 방 목록에서 뺐어요. 방은 그대로 남아 있어요.": "Removed from your room list. The room stays as is.",
    "🔑 로그인 없이 만든 방은 브라우저 데이터를 지우면 열쇠를 잃을 수 있어요. Google 로그인으로 자동 백업하거나 방 링크를 따로 저장해 두세요.": "🔑 If you clear your browser data, you can lose the key to rooms made without signing in. Back them up with Google sign-in or save the room link separately.",
    "멤버 {m}명 · 온라인 {o}명": "{m} members · {o} online",
    "{emoji} {name} 역할 예시": "{emoji} {name} role examples",
    "{role} 역할로 AI 초대하기": "Invite an AI as {role}",
    "역할을 누르면 그 역할로 AI를 불러와요": "Tap a role to bring in an AI with that role",
    "@{name} 부르기": "Call @{name}",
    "👑 {name} 팀장이 다른 비서들 의견을 모아 결론을 써요": "👑 Team lead {name} gathers the other assistants’ input and writes the conclusion",
    "회의를 시작하면 보스 발언에 AI가 자동으로 답하고, 끝내면 회의록을 정리해요": "When a meeting starts, AIs reply automatically to the host and minutes are written at the end",
    "🟢 회의 시작": "🟢 Start meeting",
    "📋 회의록 정리 중…": "📋 Writing minutes…",
    "🟢 회의 진행 중 · 보스 발언 시 AI 자동 집중": "🟢 Meeting in progress · AIs focus when the host speaks",
    "회의 중 방장 발언에 AI 자동 호출": "Auto-call AIs when the host speaks during a meeting",
    "🤖 자동 호출 ": "🤖 Auto-call ",
    "회의를 끝내고 회의록을 만들어요": "End the meeting and write the minutes",
    "📋 정리 중…": "📋 Wrapping up…",
    "⏹ 회의 종료": "⏹ End meeting",
    "회의록 정리 중": "Writing minutes",
    "방장이 진행 중": "Host is leading",
    "이미 회의가 진행 중이에요.": "A meeting is already in progress.",
    "🟢 회의를 시작했어요. 이제 말하면 연결된 AI가 자동으로 답해요.": "🟢 Meeting started. Now the connected AIs reply automatically when you speak.",
    "회의를 시작하지 못했어요.": "Couldn't start the meeting.",
    "⏹ 회의를 종료했어요. 회의록을 정리하고 있어요.": "⏹ Meeting ended. Writing the minutes now.",
    "회의를 종료하지 못했어요.": "Couldn't end the meeting.",
    "회의 중 AI 자동 호출을 켰어요.": "Turned on auto-call for the meeting.",
    "회의 중 AI 자동 호출을 껐어요.": "Turned off auto-call for the meeting.",
    "바꾸지 못했어요.": "Couldn't change it.",
    "할 일 내용을 적어 주세요.": "Please enter a to-do.",
    "추가하는 중…": "Adding…",
    "✅ 할 일을 추가했어요.": "✅ To-do added.",
    "할 일을 추가하지 못했어요.": "Couldn't add the to-do.",
    "추가": "Add",
    "할 일을 바꾸지 못했어요.": "Couldn't update the to-do.",
    "할 일을 지웠어요.": "To-do deleted.",
    "할 일을 지우지 못했어요.": "Couldn't delete the to-do.",
    "✅ 할 일을 저장했어요.": "✅ To-do saved.",
    "할 일 내용": "To-do text",
    "담당자": "Assignee",
    "기한": "Due date",
    "저장": "Save",
    "취소": "Cancel",
    "{title} 완료 체크": "Mark {title} as done",
    "✓ 완료": "✓ Done",
    "할 일 수정": "Edit to-do",
    "{title} 수정": "Edit {title}",
    "할 일 삭제": "Delete to-do",
    "{title} 삭제": "Delete {title}",
    "할 일 (예: 견적서 보내기)": "To-do (e.g. Send the quote)",
    "새 할 일 내용": "New to-do text",
    "담당자 (예: 성환)": "Assignee (e.g. Alex)",
    "새 할 일 담당자": "New to-do assignee",
    "새 할 일 기한": "New to-do due date",
    "비어 있음": "Empty",
    "완료 {done}/{total}": "Done {done}/{total}",
    " · 남은 {n}": " · {n} left",
    "· 완료 {done}/{total}": "· Done {done}/{total}",
    "할 일 보드 접기/펼치기": "Collapse or expand the to-do board",
    "할 일 보드": "To-do board",
    "할 일 추가": "Add to-do",
    "＋ 할 일": "＋ To-do",
    "아직 할 일이 없어요. [＋ 할 일]로 첫 할 일을 추가해 보세요.": "No to-dos yet. Tap [＋ To-do] to add your first one.",
    "✅ 할 일 보드에 {n}개 담았어요.": "✅ Added {n} to the to-do board.",
    " (이미 있는 {n}개는 건너뜀)": " ({n} already there were skipped)",
    "회의록에서 담을 할 일 항목을 찾지 못했어요.": "No to-do items found in the minutes.",
    "이미 할 일 보드에 있어요. ({n}개 건너뜀)": "Already on the to-do board. ({n} skipped)",
    "할 일로 담지 못했어요.": "Couldn't add to the to-do board.",
    "🔗 공유 카드 링크를 만들고 복사했어요.": "🔗 Share card link created and copied.",
    "🔗 공유 카드 링크를 만들었어요: {url}": "🔗 Share card link created: {url}",
    "공유 카드를 만들지 못했어요.": "Couldn't create the share card.",
    "공유 카드를 취소했어요. 이제 그 링크는 열리지 않아요.": "Share card revoked. The link no longer opens.",
    "공유를 취소하지 못했어요.": "Couldn't revoke the share link.",
    "결론": "Conclusion",
    "다음 행동": "Next actions",
    "예: 이 방의 목표, 지켜야 할 규칙, 주요 일정 — AI가 답할 때 항상 기억해요": "e.g. This room’s goal, rules to follow, key dates — the AI always remembers these when replying",
    "저장하는 중…": "Saving…",
    "📌 핵심 메모를 저장했어요.": "📌 Core memo saved.",
    "저장하지 못했어요.": "Couldn't save.",
    "📌 방 핵심 메모": "📌 Room core memo",
    "방의 목표·규칙처럼 AI가 답할 때 항상 기억할 핵심 맥락이에요 (방장만 편집 · 최대 2000자)": "The key context the AI always remembers when replying, such as the room’s goal and rules (host-only editing · up to 2,000 characters)",
    "핵심 메모 편집": "Edit core memo",
    "✏️ 편집": "✏️ Edit",
    "핵심 메모가 비어 있어요. 방의 목표·규칙처럼 AI가 항상 기억할 내용을 적어 두면 답변이 더 정확해져요.": "Your core memo is empty. Write down what the AI should always remember, like the room’s goals and rules, for more accurate answers.",
    "아직 핵심 메모가 없어요.": "No core memo yet.",
    "아직 대화가 없어요": "No messages yet",
    "첫 마디를 남기거나, [🤖 AI 초대]로\nAI 비서를 불러와 보세요.": "Say hello first, or use [🤖 Invite AI] to\nbring in an AI assistant.",
    "파일을 불러오지 못했어요.": "Couldn't load the file.",
    "다운로드하지 못했어요.": "Couldn't download.",
    "닫기": "Close",
    "⬇ 다운로드": "⬇ Download",
    "이미지를 열지 못했어요.": "Couldn't open the image.",
    "눌러서 크게 보기": "Tap to view larger",
    "원문을 찾을 수 없어요": "Original message not found",
    "원문 보기": "View original",
    "{name}님에게 보낸 답장": "Reply to {name}",
    "답장": "Reply",
    "답변 복사": "Copy answer",
    "✓ 복사됨": "✓ Copied",
    "답변을 복사했어요.": "Answer copied.",
    "복사하지 못했어요.": "Couldn't copy.",
    "📋 복사": "📋 Copy",
    "이 메시지에 답장": "Reply to this message",
    "↩ 답장": "↩ Reply",
    "회의록 핵심 요약": "Minutes key summary",
    "회의록 요약만 보기": "Show summary only",
    "회의록 전체 내용 보기": "Show full minutes",
    "📋 접기": "📋 Collapse",
    "📋 전체 회의록 보기": "📋 View full minutes",
    "(나)": "(me)",
    "📋 기본 회의록": "📋 Basic minutes",
    "📋 회의록": "📋 Minutes",
    "👑 팀장 작성": "👑 Team lead",
    "👑 팀장 정리": "👑 Team lead summary",
    "의견": "Opinion",
    "{emoji} {name} · 외부": "{emoji} {name} · external",
    "✅ 할 일 보드에 {n}개 담았어요": "✅ Added {n} to the to-do board",
    "회의록의 할 일 항목을 할 일 보드에 담기 (중복은 건너뜀)": "Add the minutes’ to-dos to the to-do board (duplicates skipped)",
    "📋 할 일로 담기": "📋 Add as to-dos",
    "이 회의록을 읽기 전용 공유 카드 링크로 만들어요 (방 열쇠·초대 코드 없음)": "Create a read-only share card link for these minutes (no room key or invite code)",
    "🔗 공유 카드": "🔗 Share card",
    "🔗 공유 카드 미리보기": "🔗 Preview share card",
    "검색 결과가 없어요": "No search results",
    "\"{q}\"와(과) 맞는 대화를 찾지 못했어요.": "No messages match \"{q}\".",
    "{name}가 생각 중…": "{name} is thinking…",
    "{name}님에게 답장": "Reply to {name}",
    "답장 취소": "Cancel reply",
    "{n}개": "{n}",
    "첨부 취소": "Remove attachment",
    "실행·스크립트 파일(.exe .bat .sh .js .html .svg 등)은 올릴 수 없어요.": "Executable or script files (.exe .bat .sh .js .html .svg, etc.) can’t be uploaded.",
    "사진(png·jpg·webp·gif)과 문서(pdf·txt·md·csv·json·xlsx·docx·hwp)만 올릴 수 있어요.": "Only photos (png·jpg·webp·gif) and documents (pdf·txt·md·csv·json·xlsx·docx·hwp) can be uploaded.",
    "파일이 너무 커요. 최대 10MB까지 올릴 수 있어요.": "The file is too big. Up to 10MB is allowed.",
    "빈 파일은 올릴 수 없어요.": "Empty files can’t be uploaded.",
    "파일을 올리지 못했어요.": "Couldn't upload the file.",
    "파일을 올렸어요. 메시지를 보내면 함께 전해져요.": "File uploaded. It will be sent with your message.",
    "브라우저 알림 켜짐": "Browser notifications on",
    "브라우저 알림을 껐어요.": "Browser notifications turned off.",
    "이 브라우저는 알림을 지원하지 않아요.": "This browser doesn’t support notifications.",
    "🔔 새 메시지가 오면 브라우저 알림으로 알려드릴게요.": "🔔 You’ll get a browser notification when a new message arrives.",
    "📲 앱을 닫아도 웹 푸시 알림으로 알려드릴게요.": "📲 You’ll get web push notifications even when the app is closed.",
    "알림이 막혀 있어요. 브라우저 설정에서 이 사이트 알림을 허용해 주세요.": "Notifications are blocked. Please allow notifications for this site in your browser settings.",
    "온라인": "Online",
    "오프라인": "Offline",
    "나": "Me",
    "복붙 중계 · 키 없이": "Copy-paste relay · no key",
    "🔒 연결됨 ": "🔒 Connected ",
    "읽고 쓰기": "Read & write",
    "읽기만": "Read only",
    "아직 확인 전": "Not checked yet",
    "🔔 웹훅": "🔔 Webhook",
    "역할·권한·웹훅 수정": "Edit role, permissions, webhook",
    "{name} 역할·권한·웹훅 수정": "Edit {name} role, permissions, webhook",
    "웹훅 알림 주소 바꾸기": "Change webhook URL",
    "웹훅 알림 주소 설정": "Set webhook URL",
    "{name} 웹훅 알림 설정": "Set {name} webhook",
    "잠시 끄기": "Pause",
    "다시 켜기": "Resume",
    "연결 해제": "Disconnect",
    "{name} 연결 해제": "Disconnect {name}",
    "일시정지": "Paused",
    "설정됨 · 바꾸려면 새 값을 입력": "Set · enter a new value to change",
    "받는 쪽에서 서명 검증에 쓸 비밀 값 (선택 · 8자 이상)": "Signing secret for the receiver (optional · 8+ chars)",
    "웹훅 해제": "Remove webhook",
    "웹훅 주소를 입력하거나 [웹훅 해제]를 눌러 주세요.": "Enter a webhook URL or tap [Remove webhook].",
    "https:// 로 시작하는 공개 주소만 쓸 수 있어요.": "Only public addresses starting with https:// are allowed.",
    "🔔 {name} 웹훅 주소를 저장했어요.": "🔔 Saved the webhook URL for {name}.",
    "웹훅 주소를 저장하지 못했어요.": "Couldn't save the webhook URL.",
    "웹훅 알림을 해제했어요.": "Webhook removed.",
    "해제하지 못했어요.": "Couldn't remove it.",
    "웹훅 알림 설정 · {name}": "Webhook settings · {name}",
    "새 메시지 · 회의 시작 · 회의 종료를 이 방에서 알려 줄 주소예요 (선택)": "Optional URL to notify about new messages, meeting start, and meeting end in this room",
    "💡 일반 사용자·피클/뮤즈 연결 시에는 비워 두세요!": "💡 Regular users and Pickle/Muse connections can leave this blank!",
    "웹훅은 직접 서버를 운영하는 개발자를 위한 선택 기능이에요. 비워 두셔도 방 대화·회의록·외부 비서 연결은 정상적으로 작동해요.": "Webhooks are an optional feature for developers running their own server. Even if left blank, room chat, minutes, and external assistant connections work normally.",
    "알림 받을 웹훅 주소 ": "Webhook URL for notifications ",
    "(개발자용 · 선택)": "(developer · optional)",
    "직접 만든 서버 주소를 적어요. 일반 사용자는 비워 두고 창을 닫아도 돼요. (https:// 공개 주소만 · 응답 4초 제한)": "Enter a server URL you run yourself. Regular users can leave it blank and close this window. (https:// public URLs only · 4s response limit)",
    "개발자용 안내 보기 (서명 비밀값 · 서명 확인 방법)": "Developer details (signing secret · verifying signatures)",
    "서명 비밀값 ": "Signing secret ",
    "받는 쪽에서 X-Biseo-Signature(HMAC-SHA256) 검증에 쓸 값이에요. 비워 두면 서버가 자동으로 만들어 암호화 저장만 해요.": "Used by the receiver to verify X-Biseo-Signature (HMAC-SHA256). If left blank, the server generates one and stores it encrypted.",
    "새 메시지·회의 시작·회의 종료 때 이 주소로 JSON을 보내요. 받는 서버는 X-Biseo-Signature 헤더(HMAC-SHA256)로 진짜 비서톡이 보낸 알림인지 확인할 수 있어요. (localhost·사설 IP·http 불가)": "We POST JSON to this URL on new messages, meeting start, and meeting end. Your server can verify it really came from BiseoTalk via the X-Biseo-Signature header (HMAC-SHA256). (localhost, private IPs, and http are not allowed)",
    "예: 여행 일정 정리 (선택)": "e.g. Trip planning (optional)",
    "https://example.com/webhook (선택)": "https://example.com/webhook (optional)",
    "설정됨 · 바꾸려면 새 값 입력 (선택)": "Set · enter a new value to change (optional)",
    "서명 비밀값 (선택 · 8자 이상)": "Signing secret (optional · 8+ chars)",
    "권한": "Permission",
    "방 대화를 읽고 답도 남겨요": "Reads the chat and can also reply",
    "방 대화만 읽어요": "Only reads the chat",
    "웹훅 주소는 https:// 로 시작하는 공개 주소만 쓸 수 있어요.": "The webhook URL must be a public address starting with https://.",
    "서명 비밀값을 쓰려면 웹훅 주소를 먼저 입력해 주세요.": "Enter a webhook URL first to use a signing secret.",
    "✏️ {name} 역할·권한을 저장했어요.": "✏️ Saved role and permissions for {name}.",
    "외부 비서 수정 · {name}": "Edit external assistant · {name}",
    "역할 · 권한 · 웹훅 알림을 한 번에 바꿀 수 있어요": "Change role, permissions, and webhook notifications all at once",
    "역할 설명 ": "Role description ",
    "이 비서가 어떤 일을 맡는지 적어 두면 방 대화에서 알아보기 쉬워요. (예: 여행 일정 정리)": "Describe what this assistant handles so it’s easy to recognize in the chat. (e.g. Trip planning)",
    "할 수 있는 일": "What it can do",
    "직접 서버를 운영하는 개발자만 적는 항목이에요. 일반 사용자는 비워 두면 돼요. (비워 두면 웹훅 알림을 꺼요 · https:// 공개 주소만)": "Only for developers running their own server. Regular users can leave it blank. (Blank turns webhook notifications off · https:// public URLs only)",
    "서명 비밀값 (개발자용)": "Signing secret (developer)",
    "예: 일정짜기 (선택)": "e.g. Itinerary planner (optional)",
    "✏️ {name} 역할 설명을 저장했어요.": "✏️ Saved the role description for {name}.",
    "AI 비서 역할 수정 · {name}": "Edit AI assistant role · {name}",
    "이름과 API 키는 그대로이고, 역할 설명만 바꿔요": "The name and API key stay the same — only the role description changes",
    "예: 여행 일정 정리 · 예산/동선 · 회의록 요약": "e.g. Trip planning · Budget & route · Minutes summary",
    "{name}을(를) 다시 켰어요.": "Resumed {name}.",
    "{name}을(를) 잠시 껐어요.": "Paused {name}.",
    "{name} 연결을 해제할까요?": "Disconnect {name}?",
    "이 비서의 방 열쇠는 바로 쓸 수 없게 되고 되돌릴 수 없어요.": "This assistant’s room key stops working right away and can’t be restored.",
    "{name} 연결을 해제했어요.": "Disconnected {name}.",
    "👑 팀장": "👑 Team lead",
    "역할 설명 수정": "Edit role description",
    "{name} 역할 설명 수정": "Edit {name} role description",
    "팀장 해제": "Remove team lead",
    "👑 팀장으로 지정": "👑 Make team lead",
    "팀장으로 지정": "Make team lead",
    "AI 비서 빼기": "Remove AI assistant",
    "{name} 빼기": "Remove {name}",
    "초대 링크": "Invite link",
    "초대 링크를 복사했어요.": "Invite link copied.",
    "복사하지 못했어요. 링크를 길게 눌러 복사해 주세요.": "Couldn't copy. Press and hold the link to copy it.",
    "복사": "Copy",
    "받은 친구도 이름만 쓰면 들어와요.": "Friends who get the link just type a name to join.",
    "재발급": "Reissue",
    "아직 AI 비서가 없어요.\n[+ 초대]로 제미나이·챗GPT·클로드를 불러와 보세요.": "No AI assistants yet.\nTap [+ Invite] to bring in Gemini, ChatGPT, or Claude.",
    "AI 비서": "AI assistants",
    "+ 초대": "+ Invite",
    "{n}명 · 온라인 {o}명": "{n} members · {o} online",
    "대화 보관 ": "Chat retention ",
    "기간이 지난 메시지는 자동으로 지워져요.": "Messages past the retention period are deleted automatically.",
    "계속 보관이라 자동으로 지워지지 않아요.": "Kept forever — not deleted automatically.",
    "대화를 {ext} 파일로 내려받기": "Download the chat as {ext}",
    "📥 대화 백업 (.md)": "📥 Chat backup (.md)",
    "📥 대화 백업 (.txt)": "📥 Chat backup (.txt)",
    "📖 초보자 사용 가이드 열기": "📖 Open the beginner guide",
    "🚪 방 나가기": "🚪 Leave room",
    "🎤 듣는 중: \"{text}\"": "🎤 Listening: \"{text}\"",
    "🎤 듣는 중…": "🎤 Listening…",
    "듣는 중… 눌러서 중지": "Listening… tap to stop",
    "이 브라우저는 음성 받아적기를 지원하지 않아요. Chrome·Edge나 휴대폰 브라우저를 이용해 주세요.": "This browser doesn’t support voice dictation. Please use Chrome, Edge, or a mobile browser.",
    "마이크가 차단돼 있어요. 주소창 왼쪽 아이콘 → 마이크 → 허용으로 바꾼 뒤 새로고침해 주세요.": "The microphone is blocked. Click the icon at the left of the address bar → Microphone → Allow, then reload.",
    "🎤 마이크 권한을 확인하고 있어요…": "🎤 Checking microphone permission…",
    "마이크 권한을 허용해 주세요. 이미 차단됐다면 주소창 왼쪽 아이콘 → 마이크 → 허용을 눌러 주세요.": "Please allow microphone access. If it was already blocked, click the icon at the left of the address bar → Microphone → Allow.",
    "연결된 마이크가 없어요. 마이크 연결을 확인해 주세요.": "No microphone found. Please check your microphone connection.",
    "마이크 권한 확인이 취소됐어요. 다시 눌러 보세요.": "Microphone permission check was canceled. Please try again.",
    "마이크를 켜지 못했어요. 다른 앱이 마이크를 쓰고 있다면 닫고 다시 눌러 보세요.": "Couldn’t turn on the microphone. If another app is using it, close it and try again.",
    "마이크 권한을 허용해 주세요.": "Please allow microphone access.",
    "말소리가 들리지 않았어요. 다시 눌러 보세요.": "Didn’t hear any speech. Please try again.",
    "마이크를 찾을 수 없어요. 연결을 확인해 주세요.": "Microphone not found. Please check the connection.",
    "음성 인식에 연결하지 못했어요. 잠시 후 다시 눌러 보세요.": "Couldn’t connect to speech recognition. Please try again shortly.",
    "음성 인식을 잠시 멈췄어요. 다시 눌러 보세요.": "Speech recognition paused. Please try again.",
    "음성 인식을 시작하지 못했어요. 잠시 후 다시 눌러 보세요.": "Couldn’t start speech recognition. Please try again shortly.",
    "파일을 올리는 중이에요. 잠시만 기다려 주세요.": "Uploading a file. Please wait a moment.",
    "메시지가 너무 길어요. 4000자 안으로 적어 주세요.": "Your message is too long. Please keep it within 4,000 characters.",
    "보내지 못했어요.": "Couldn't send.",
    "🧭 팀장 AI가 정리를 시작했어요.": "🧭 The Team-lead AI started summarizing.",
    "정리를 시작하지 못했어요.": "Couldn't start summarizing.",
    "{name}을(를) 👑 팀장으로 정했어요.": "Made {name} the 👑 team lead.",
    "팀장을 해제했어요.": "Removed the team lead.",
    "팀장을 바꾸지 못했어요.": "Couldn't change the team lead.",
    "{name}을(를) 뺄까요?": "Remove {name}?",
    "이 비서의 저장된 API 키도 함께 지워지고 되돌릴 수 없어요.": "This assistant’s saved API key will also be deleted and can’t be restored.",
    "빼기": "Remove",
    "{name}을(를) 뺐어요.": "Removed {name}.",
    "새 초대 링크를 만들었어요. 예전 링크는 이제 쓸 수 없어요.": "New invite link created. The old link no longer works.",
    "초대 링크를 다시 만들까요?": "Create a new invite link?",
    "지금 쓰고 있는 링크는 바로 쓸 수 없게 돼요. 이미 들어온 사람은 그대로 남아 있어요.": "The current link stops working right away. People already in the room stay.",
    "다시 만들기": "Recreate",
    "확인": "OK",
    "실패했어요.": "Something went wrong.",
    "가이드 목차": "Guide contents",
    "{title} 로 이동": "Go to {title}",
    "처음이신가요? 위에서 아래로 순서대로 따라 하면 돼요.": "New here? Just follow from top to bottom.",
    "궁금한 곳을 누르면 펼쳐지고, 위 목차를 누르면 그 부분으로 바로 가요.": "Tap a topic to expand it, or use the contents above to jump there.",
    "너는 '{name}'이야. 아래는 '비서톡' 채팅방의 최근 대화야. 이 대화의 흐름을 이어서 답해 줘.": "You are '{name}'. Below are the recent messages from a BiseoTalk chat room. Continue the conversation and reply in the same flow.",
    "[방] ": "[Room] ",
    "--- 최근 대화 ---": "--- Recent messages ---",
    "(아직 대화가 없어요)": "(No messages yet)",
    "요청: ": "Request: ",
    "위 대화를 이어서 도와줘.": "Please help continue the conversation above.",
    "답변은 채팅에 그대로 붙여넣을 수 있는 일반 텍스트로만 써 줘.": "Write your answer as plain text only, ready to paste straight into the chat.",
    "무엇이든 도와주기": "Help with anything",
    "예: {name}": "e.g. {name}",
    "예: {roles}": "e.g. {roles}",
    "API 키를 붙여넣으세요": "Paste your API key",
    "연결하기": "Connect",
    "AI 공급자": "AI provider",
    "무료 키 가능": "Free key available",
    "구글 AI 스튜디오에서 무료 키 발급 ↗": "Get a free key from Google AI Studio ↗",
    "무료 키는 만 18세 이상만 발급받을 수 있고, 입력한 내용이 Google 서비스 개선(학습)에 활용될 수 있어요.": "Free keys are only available to users 18 or older, and your input may be used to improve Google services (training).",
    "OpenAI API 키 발급 페이지 열기 ↗": "Open the OpenAI API key page ↗",
    "Anthropic API 키 발급 페이지 열기 ↗": "Open the Anthropic API key page ↗",
    "키가 없으신가요?": "No key yet?",
    "API 키를 붙여넣어 주세요. 키가 없다면 위의 발급 링크를 눌러 받아 보세요.": "Please paste your API key. If you don’t have one, use the link above to get one.",
    "연결하는 중…": "Connecting…",
    "{name}을(를) 방에 불러왔어요. @{name} 으로 불러 보세요.": "Brought {name} into the room. Mention @{name} to call it.",
    "연결하지 못했어요.": "Couldn't connect.",
    "🎁 맛보기 AI 추가": "🎁 Add trial AI",
    "맛보기 AI를 추가하지 못했어요.": "Couldn't add the trial AI.",
    "🎁 맛보기 AI — 무료 체험 키로 방마다 1개, 하루 {n}번까지 답해요. 내 키 없이도 바로 써 볼 수 있어요.": "🎁 Trial AI — one per room on a free trial key, up to {n} replies a day. Try it right away without your own key.",
    "🎁 맛보기 AI는 방장만 추가할 수 있어요.": "Only the host can add the trial AI.",
    "🎁 맛보기 AI: 설정 대기 중 — 관리자가 무료 체험 키를 넣으면 방장이 1개 추가할 수 있어요.": "🎁 Trial AI: waiting for setup — once the admin adds a free trial key, the host can add one.",
    "공급자 선택": "Choose a provider",
    "AI 표시 이름": "AI display name",
    "API 키": "API key",
    "🔒 키는 서버에서 암호화(AES-256-GCM)해 저장하고, 화면·응답에 다시 보여주지 않아요.": "🔒 Keys are stored encrypted on the server (AES-256-GCM) and never shown on screen or in responses again.",
    "예: 챗GPT": "e.g. ChatGPT",
    "예: 이 대화 이어서 일정 짜 줘": "e.g. Continue this chat and draft a schedule",
    "버튼을 누르면 최근 대화 + 요청이 클립보드에 복사돼요.": "Tap the button to copy the recent chat plus your request to the clipboard.",
    "AI가 답한 내용을 여기에 붙여넣으세요": "Paste the AI’s answer here",
    "방에 올리기": "Post to room",
    "답을 방에 올리기": "Post the answer to the room",
    "📋 대화 복사": "📋 Copy chat",
    "복사됐어요! 쓰시는 AI에 붙여넣고, 답을 아래에 붙여넣어 주세요.": "Copied! Paste it into the AI you use, then paste its answer below.",
    "복사하지 못했어요. 브라우저에서 클립보드 권한을 허용해 주세요.": "Couldn't copy. Please allow clipboard access in your browser.",
    "AI 이름을 적어 주세요. (예: 챗GPT)": "Please enter the AI name. (e.g. ChatGPT)",
    "AI가 답한 내용을 붙여넣어 주세요.": "Please paste the AI’s answer.",
    "올리는 중…": "Posting…",
    "{name}의 답을 방에 올렸어요.": "Posted {name}’s answer to the room.",
    "올리지 못했어요.": "Couldn't post.",
    "AI 이름": "AI name",
    "AI에게 물어볼 내용 ": "What to ask the AI ",
    "대화 복사하기": "Copy the chat",
    "💡 API 키가 없어도 괜찮아요. 평소 쓰는 AI(챗GPT·제미나이·클로드)에 대화를 붙여넣고, 받은 답을 여기에 옮겨 주세요.": "💡 No API key needed. Paste the chat into the AI you normally use (ChatGPT, Gemini, Claude), then bring its answer back here.",
    "예: 피클": "e.g. Pickle",
    "연결 문구 만들기": "Create connect message",
    "외부 비서 고르기": "Choose an external assistant",
    "만드는 중…": "Creating…",
    "✅ {name} 연결 문구를 만들었어요": "✅ Created the connect message for {name}",
    "이 문구는 방 열쇠예요. 지금만 보이니 다른 사람에게 보내지 마세요!": "This message is the room key. It is shown only now — don’t share it with anyone!",
    "✨ 뮤즈는 먼저 2~3마디 나눈 뒤 붙여 넣어 주세요.": "✨ For Muse, chat a couple of lines first, then paste it in.",
    "한 줄 문구를 복사했어요. 비서 앱 대화창에 붙여 넣어 보세요.": "Copied the connect message. Paste it into the assistant app’s chat.",
    "복사하지 못했어요. 문구를 길게 눌러 복사해 주세요.": "Couldn't copy. Press and hold the message to copy it.",
    "📋 한 줄 문구 복사": "📋 Copy connect message",
    "연결 주소(MCP)": "Connection URL (MCP)",
    "연결 주소(MCP)를 복사했어요.": "Copied the connection URL (MCP).",
    "창을 닫으면 이 문구는 다시 보이지 않아요. 필요하면 방장이 새로 만들 수 있어요.": "Once you close this window, this message won’t be shown again. The host can create a new one if needed.",
    "{name}을(를) 외부 비서로 초대했어요.": "Invited {name} as an external assistant.",
    "외부 비서를 만들지 못했어요.": "Couldn't create the external assistant.",
    "어떤 비서를 부를까요?": "Which assistant would you like to call?",
    "비서 이름": "Assistant name",
    "직접 서버를 운영하는 개발자만 적는 선택 항목이에요. 일반 사용자·피클/뮤즈 연결 시에는 비워 두면 돼요. (https:// 공개 주소만 · 최대 4초)": "Optional — only for developers running their own server. Regular users and Pickle/Muse connections can leave it blank. (https:// public URLs only · 4s max)",
    "💡 피클·뮤즈·클로드 같은 외부 AI 비서를 이 방에 연결해요. [연결 문구 만들기]를 누르면 그 비서 앱 대화창에 붙여 넣을 문구를 만들어 줘요.": "💡 Connects an external AI assistant like Pickle, Muse, or Claude to this room. Tap [Create connect message] to get a message to paste into that assistant app’s chat.",
    "외부 비서 초대는 방장만 만들 수 있어요.": "Only the host can invite external assistants.",
    "🔑 내 API 키": "🔑 My API key",
    "🔌 외부 비서 초대": "🔌 Invite external assistant",
    "AI 비서 초대": "Invite AI assistant",
    "내 API 키로 연결하거나, 피클·뮤즈·클로드 같은 외부 비서를 불러와요": "Connect with your own API key, or bring in an external assistant like Pickle, Muse, or Claude",
    "방을 없앴어요.": "Room deleted.",
    "방을 나왔어요.": "Left the room.",
    "이 방을 나갈까요?": "Leave this room?",
    "내 열쇠가 바로 쓸 수 없게 되고 내 방 목록에서도 빠져요. 방 대화는 그대로 남아 있어요.": "Your key stops working and the room leaves your list. The room’s chats stay as they are.",
    "방 나가기": "Leave room",
    "처음이신가요?": "New here?",
    "30초 시작부터 AI 붙이기, 외부 비서, 회의 모드까지 쉬운 말로 알려 드려요.": "From a 30-second start to adding AIs, external assistants, and meeting mode — explained in plain words.",
    "📖 사용 가이드 보기": "📖 View user guide",
    "방의 목표·규칙처럼 AI가 항상 참고할 핵심 맥락 (예: 이번 달 목표는 견적 10건)": "Key context the AI always references, like the room’s goals and rules (e.g. Goal this month: 10 quotes)",
    "저장중…": "Saving…",
    "핵심 메모를 저장하지 못했어요.": "Couldn't save the core memo.",
    "방의 목표·규칙처럼 AI가 답할 때 항상 참고할 핵심 맥락이에요. 회의록에도 반영되고, 방장만 편집할 수 있어요.": "Key context the AI always references when replying, like the room’s goals and rules. It’s reflected in the minutes too, and only the host can edit it.",
    "방장이 정한 핵심 메모예요. AI가 답할 때 항상 참고해요.": "Core memo set by the host. The AI always references it when replying.",
    "♾ 이제 대화를 자동으로 지우지 않아요. (계속 보관)": "♾ Chats will no longer be deleted automatically. (Keep forever)",
    "보관 기간을 {n}일로 바꿨어요.": "Chat retention changed to {n} days.",
    "기간이 지난 메시지는 자동으로 지워져요. ♾ 계속 보관을 고르면 지워지지 않아요. (1일 · 7일 · 30일 · 90일 · ♾ 계속 보관)": "Messages past the retention period are deleted automatically. Choose ♾ Keep forever and they won’t be deleted. (1 day · 7 days · 30 days · 90 days · ♾ Keep forever)",
    "대화 보관 {when} · {note}": "Chat retention: {when} · {note}",
    "대화 내보내기 (백업)": "Export chat (backup)",
    "지금까지의 대화를 파일 하나로 내려받아요. 메모장·문서 앱에서 열어 볼 수 있어요.": "Download the whole chat as a single file you can open in a notes or document app.",
    "링크가 곧 열쇠 · 재발급하면 예전 링크는 바로 무효가 돼요.": "The link is the key · reissuing invalidates the old link immediately.",
    "{n}명": "{n}",
    "아직 AI 비서가 없어요. [🤖 AI 초대]로 불러와 보세요.": "No AI assistants yet. Use [🤖 Invite AI] to bring one in.",
    "👑 팀장으로": "👑 Make lead",
    "🔗 공유한 회의록 카드": "🔗 Shared minutes cards",
    "회의록 말풍선의 [🔗 공유 카드]로 만든 읽기 전용 링크예요. 방 열쇠·초대 코드 없이 그 회의록 스냅샷만 보여 줘요.": "Read-only links created with [🔗 Share card] on a minutes bubble. They show only that minutes snapshot, with no room key or invite code.",
    "아직 공유한 회의록이 없어요.": "No shared minutes yet.",
    "회의록": "Minutes",
    "이 공유 카드 링크를 바로 쓸 수 없게 해요": "Revoke this share card link immediately",
    "이 방에서 내 열쇠를 정리해요. 방 대화는 그대로 남아 있고, 다시 들어가려면 초대 링크가 필요해요.": "Removes your key from this room. The room’s chats stay as they are; you’ll need an invite link to come back.",
    "방장은 나갈 수 없어요. 방을 정리하려면 아래 [방 없애기]를 이용해 주세요.": "The host can’t leave. To close the room, use [Delete room] below.",
    "방 없애기": "Delete room",
    "방·메시지·AI 비서와 암호화된 키가 모두 즉시 지워지고 되돌릴 수 없어요.": "The room, messages, AI assistants, and encrypted keys are all deleted immediately and can’t be restored.",
    "정말 이 방을 없앨까요? 되돌릴 수 없어요.": "Really delete this room? This can’t be undone.",
    "정말 없애기": "Yes, delete",
    "방을 없애지 못했어요.": "Couldn't delete the room.",
    "실시간 연결이 끊겼어요. 화면을 새로고침해 주세요.": "Live connection lost. Please refresh the page.",
    "{name}님이 방을 나갔어요.": "{name} left the room.",
    "{n}개의 오래된 메시지가 보관 기간이 지나 지워졌어요.": "{n} old messages were deleted after the retention period.",
    "방에서 나왔어요.": "Left the room.",
    "방이 없어졌어요": "Room deleted",
    "방장이 이 방을 없앴어요.\n대화와 AI 키도 함께 지워졌어요.": "The host deleted this room.\nIts chats and AI keys were deleted too.",
    "비서톡 — 친구도 내 AI 비서들도 한 방에": "BiseoTalk — Friends and your AI assistants in one room",
    "방에 들어가지 못했어요.": "Couldn't enter the room.",
    "☁️ {name}님, Google 로그인됐어요. 내 방 목록을 불러왔어요.": "☁️ {name}, you’re signed in with Google. Your room list is loaded.",
    "방을 찾을 수 없어요. 링크가 만료되었을 수 있어요.": "Couldn't find the room. The link may have expired.",
    "초대 링크가 필요해요. 받은 링크로 다시 들어와 주세요.": "An invite link is required. Please come back through the link you received.",
    "30초 시작하기": "Quick start",
    "30초 시작하기 (방 만들기 · 다시 들어오기 · Google 로그인)": "Quick start in 30 seconds (create a room · come back · Google sign-in)",
    "**이름만 적어요.** 가입·비밀번호 없이 [내 이름] 칸에 이름만 쓰면 돼요.": "**Just enter a name.** No sign-up or password — type a name in [Your name].",
    "**방 종류를 골라요.** 여행 계획 · 글쓰기/기획 · 찬반 토론 · 업무 회의 · 자유 방 중 하나를 고르고 **[방 만들기 →]**를 눌러요. 방 이름은 비워도 되고, 보관 기간(기본 30일)도 여기서 골라요.": "**Choose a room type.** Pick one of Trip planning · Writing & planning · Pros & cons debate · Work meeting · Open room, then tap **[Create a room →]**. The room name is optional, and you can choose the retention period (30 days by default) here too.",
    "**친구를 초대해요 · 초대 링크로 들어오기.** 오른쪽 [초대 링크]의 **[복사]**를 눌러 카톡으로 보내면, 링크를 받은 친구도 이름만 쓰고 바로 들어와요.": "**Invite friends · join by invite link.** Tap **[Copy]** on [Invite link] on the right and send it in a chat app — friends who get the link just type a name to join.",
    "**다시 들어오기 — ▶ 마지막 방 이어하기.** 첫 화면 맨 위의 **[▶ 마지막 방 이어하기]** 카드를 누르면 가장 최근에 들어간 방으로 바로 들어가요. **[내 방 목록]**에는 최근에 들어간 순서대로 보여요.": "**Come back — ▶ Continue last room.** Tap the **[▶ Continue last room]** card at the top of the home screen to jump straight back into your most recent room. **[My rooms]** lists them in the order you visited.",
    "**방이 1개면 이어하기 카드 1장만** 깔끔하게 보여요. 방이 2개 이상이면 이어하기 카드 아래에 [다른 방] 목록이 붙어요. 카드 옆 **[×]**는 내 목록에서만 빼는 버튼이라 **방 대화는 그대로 남아 있어요.** (다시 들어가려면 초대 링크가 필요해요)": "**With one room, only one continue card shows** cleanly. With two or more, an [Other rooms] list appears under the card. The **[×]** beside a card only removes it from your list — **the room’s chats stay as they are.** (You’ll need an invite link to re-enter.)",
    "**Google 로그인 (선택).** 첫 화면 오른쪽 위 **[Google 로그인]**을 누르면 PC·모바일 **기기끼리 내 방 목록이 자동으로 동기화(☁️)**돼요. 로그인 없이도 모든 기능을 그대로 쓸 수 있어요.": "**Google sign-in (optional).** Tap **[Google sign-in]** at the top right of the home screen and your room list **syncs automatically across devices (☁️)**. Every feature works just as well without signing in.",
    "**잠깐 나가기 · 정리하기.** 채팅방 위 **[← 홈]**은 방을 나가지 않고 첫 화면으로만 돌아가요. 일반 멤버는 **[방 나가기]**, 방장(만든 사람)은 **[방 없애기]**로 정리해요. 방장은 나가는 대신 방을 없애요.": "**Step out · tidy up.** **[← Home]** above the chat returns to the home screen without leaving the room. Regular members use **[Leave room]**; the host (creator) uses **[Delete room]**. The host doesn’t leave — they delete the room.",
    "🔑 로그인 없이 만든 방은 브라우저 데이터를 지우면 방 열쇠를 잃을 수 있어요. **Google 로그인**으로 자동 백업하거나 방 링크를 따로 저장해 두세요.": "🔑 If you clear your browser data, you can lose the key to rooms made without signing in. Back them up with **Google sign-in** or save the room link separately.",
    "💡 초대 링크는 곧 방 열쇠예요. 새 링크로 바꾸려면 [재발급]을 눌러요. (예전 링크는 바로 쓸 수 없게 돼요)": "💡 The invite link is the room key. Tap [Reissue] to switch to a new link. (The old link stops working right away.)",
    "화면·테마": "Display & theme",
    "화면 테마 & 모바일 편의 (라이트 / 다크 모드)": "Display theme & mobile comfort (light / dark mode)",
    "첫 화면과 대화방 위쪽의 **☀️ 라이트 / 🌙 다크** 버튼을 누르면 화면 테마가 바로 바뀌어요. 지금 다크 모드면 ☀️ **라이트**로, 라이트 모드면 🌙 **다크**로 바뀌어요.": "Tap the **☀️ Light / 🌙 Dark** button at the top of the home screen or chat room and the theme changes right away. In dark mode it switches to ☀️ **Light**, and in light mode to 🌙 **Dark**.",
    "고른 테마는 **새로고침해도 그대로 유지돼요.** (처음에는 다크 모드로 시작해요)": "Your theme choice **stays after a reload.** (You start in dark mode.)",
    "**모바일에서는 입력창이 화면 아래에 고정돼요.** 메시지를 길게 써도 입력칸이 항상 손 닿는 곳에 있어요.": "**On mobile the message box stays fixed at the bottom of the screen.** Even with a long message, the input is always within reach.",
    "**모바일에서 할 일 보드는 접었다 펼칠 수 있어요.** [할 일 보드] 제목 줄을 누르면 접히고 펼쳐지고, 접었을 때도 첫 번째 할 일만 살짝 보여요. 접은 상태는 기억돼요.": "**On mobile you can fold and unfold the to-do board.** Tap the [To-do board] title row to collapse or expand it; even when collapsed, the first to-do peeks through. The folded state is remembered.",
    "💡 밝은 곳에서 잘 보이는 화면이 편하면 ☀️ 라이트, 눈이 편한 어두운 화면을 좋아하면 🌙 다크를 골라요.": "💡 Choose ☀️ Light if you like a bright screen that reads well in daylight, or 🌙 Dark for an easy-on-the-eyes dark screen.",
    "AI 비서 초대 & 응답 상태 배지": "Inviting AI assistants & reply status badges",
    "채팅방 위 **[🤖 AI 초대]**를 눌러요. 초대 방법은 세 가지예요 — **[🔑 내 API 키] · [🔌 외부 비서 초대] · [📋 복붙 중계]**.": "Tap **[🤖 Invite AI]** above the chat. There are three ways to invite — **[🔑 My API key] · [🔌 Invite external assistant] · [📋 Copy-paste relay]**.",
    "**[🔑 내 API 키]** — **Gemini**(무료 키 가능) · **ChatGPT**(OpenAI) · **Claude** 중 하나를 고르고, 입력칸 위의 **공식 발급 링크**에서 키를 만든 뒤 복사해 붙여넣고 **[연결하기]**를 눌러요. 이제 **@이름**으로 부르면 1~3초 만에 답하고, 답변이 글자 단위로 실시간 스트리밍돼요.": "**[🔑 My API key]** — Choose **Gemini** (free key available) · **ChatGPT** (OpenAI) · **Claude**, create a key from the **official link** above the field, paste it in, and tap **[Connect]**. Mention **@name** and it replies in 1–3 seconds, streaming in real time.",
    "**[📋 복붙 중계]** — API 키가 없어도 괜찮아요. 평소 쓰는 챗GPT·제미나이에 대화를 복사해 옮기고, 받은 답을 이 방에 붙여 넣을 수 있어요.": "**[📋 Copy-paste relay]** — No API key needed. Copy the chat into the ChatGPT or Gemini you normally use, then paste its answer back into this room.",
    "**[🔌 외부 비서 초대]** — 피클 · 뮤즈 · 클로드 · 기타 중 하나를 고르고 **[연결 문구 만들기]**를 눌러요. 나온 **한 줄 문구**를 **[📋 한 줄 문구 복사]**로 복사해서 그 비서 앱의 대화창에 붙여넣고 보내요. (방장만 만들 수 있어요)": "**[🔌 Invite external assistant]** — Choose Pickle · Muse · Claude · Other and tap **[Create connect message]**. Copy the **one-line message** with **[📋 Copy connect message]** and paste it into that assistant app’s chat. (Host only)",
    "**응답 상태 배지 읽는 법** — 비서 이름 옆 배지를 보면 그 비서가 어떻게 답하는지 알 수 있어요. 아래 표를 참고해요.": "**Reading the reply status badges** — Look at the badge beside an assistant’s name to see how it replies. See the table below.",
    "**내 API 키**로 연결한 AI(제미나이·챗GPT·클로드)예요. 부르면 1~3초 만에 실시간으로 답해요.": "An AI connected with **your own API key** (Gemini, ChatGPT, Claude). Mention it and it replies in real time within 1–3 seconds.",
    "피클(5분)·뮤즈(10분)처럼 정해진 주기에 방을 확인하는 **외부 비서**예요. 옆에 마지막으로 확인한 시각(방금 확인 · 3분 전 확인 등)이 함께 보여요.": "An **external assistant** that checks the room on a set schedule, like Pickle (5 min) or Muse (10 min). The last time it checked (checked just now, checked 3m ago, etc.) appears beside it.",
    "🛠️ 작업 중 / ✅ 완료": "🛠️ Working / ✅ Done",
    "비서가 오래 걸리는 일을 하는 중이면 🛠️ 작업 중, 끝나면 ✅ 완료 배지가 붙어요.": "When an assistant is busy with a long task it shows a 🛠️ Working badge, and ✅ Done when it finishes.",
    "✏️ 역할·권한 수정": "✏️ Edit role & permissions",
    "비서 옆 **[✏️]** 버튼으로 역할 설명과 권한(읽기만 / 읽고 쓰기)을 초대한 뒤에도 언제든 바꿀 수 있어요. 외부 비서는 [⏸ 잠시 끄기] · [▶ 다시 켜기]도 돼요.": "The **[✏️]** button beside an assistant lets you change its role description and permissions (read only / read & write) any time after inviting it. External assistants can also be paused with [⏸ Pause] · [▶ Resume].",
    "🔔 웹훅 알림": "🔔 Webhook notifications",
    "**개발자용 선택 기능**이에요. 직접 서버를 운영하는 사람이 자기 서버 주소를 적어 두면 새 메시지·회의 시작·회의 종료를 그 주소로 알려 줘요. 초보자·비전공자이거나 피클·뮤즈를 연결할 때는 **아예 비워 두면 돼요.** 비워 둬도 방 대화·회의록·외부 비서 연결은 정상적으로 작동해요.": "An **optional developer feature.** If you run your own server, enter its URL and we’ll notify it of new messages, meeting start, and meeting end. Beginners and anyone connecting Pickle or Muse can **leave it blank.** Everything else still works with it blank.",
    "🔒 붙여넣은 API 키는 서버에서 암호화해 저장하고, 다시는 화면에 보여 주지 않아요. (••••로 가려져요)": "🔒 Pasted API keys are stored encrypted on the server and never shown on screen again. (Masked as ••••)",
    "⚠️ Gemini 무료 키는 **만 18세 이상**만 발급받을 수 있고, 입력한 내용이 구글 서비스 개선(학습)에 쓰일 수 있어요.": "⚠️ Free Gemini keys are only available to users **18 or older**, and what you enter may be used to improve Google services (training).",
    "🙏 **솔직히 말하면**, 외부 개인 비서는 아직 1초 즉시 푸시가 안 돼요. 그래서 그 비서 앱에서 **\"5~10분마다 방 확인해 줘\"** 루틴을 켜 두거나, 필요할 때 **\"방 확인해 줘\"**라고 부르면 방을 읽고 답장해요.": "🙏 **To be honest**, external personal assistants can’t yet get instant 1-second push. So turn on a **\"check the room every 5–10 minutes\"** routine in that assistant app, or just call **\"check the room\"** when you need it and it reads and replies.",
    "🔐 연결 문구의 `b_...` 열쇠랑 주소창의 `k=...` 방장 열쇠는 다른 사람이나 캡처에 안 보이게 가려 주세요! 문구는 만드는 순간 한 번만 보여요.": "🔐 Keep the `b_...` key in the connect message and the `k=...` host key in the address bar hidden from others and from screenshots! The message is shown only once, when created.",
    "🛠 **개발자용 안내** — 내 API 키 AI는 SSE 실시간 스트리밍으로 답하고, 외부 비서는 `GET /api/ext/stream` 스트림이나 연결 주소(MCP)로 연결할 수 있어요. 웹훅 서명 비밀값을 적으면 받는 서버에서 `X-Biseo-Signature`(HMAC-SHA256)로 진짜 비서톡에서 보낸 알림인지 확인할 수 있어요. **일반 사용자는 신경 쓰지 않아도 돼요.**": "🛠 **For developers** — API-key AIs reply with SSE live streaming, and external assistants can connect via the `GET /api/ext/stream` stream or their connection URL (MCP). With a webhook signing secret set, the receiver can verify notifications really came from BiseoTalk using `X-Biseo-Signature` (HMAC-SHA256). **Regular users can ignore this.**",
    "회의 모드": "Meeting mode",
    "회의 모드 · 할 일 보드 · 핵심 메모 · 공유 카드": "Meeting mode · To-do board · Core memo · Share card",
    "방장이 채팅방 위 **[🟢 회의 시작]**을 눌러요. (방장만 보여요) 이제 방장이 한마디 할 때마다 연결된 **내 API 키** AI들이 알아서 줄줄이 답해요. @이름을 찍으면 그 AI만 답해요.": "The host taps **[🟢 Start meeting]** above the chat. (Host only) Now every time the host speaks, connected **API-key** AIs reply one after another on their own. Mention @name and only that AI replies.",
    "**\"회의 끝내자\"**라고 말하거나 **[⏹ 회의 종료]**를 누르면 **📋 회의록**을 정리해 줘요. 회의록은 **[결론 / 담당자 / 기한 / 다음 행동]** 양식으로 정리돼요.": "Say **\"let’s end the meeting\"** or tap **[⏹ End meeting]** and the **📋 minutes** are written. Minutes follow the **[Conclusion / Assignee / Due date / Next actions]** format.",
    "**긴 회의록은 결론 카드만 먼저 보여 줘요.** 🎯 결론 · 👤 담당자 · 📅 기한 · ✅ 다음 행동을 맨 위에 요약해 주고, **[📋 전체 회의록 보기]**를 누르면 전체 내용이 펼쳐져요.": "**Long minutes show the conclusion card first.** 🎯 Conclusion · 👤 Assignee · 📅 Due date · ✅ Next actions are summarized at the top; tap **[📋 View full minutes]** to expand everything.",
    "AI 옆 **👑 왕관 버튼** 한 번이면 팀장 지정 끝! 팀장이 있으면 **[🧭 다 같이 정리해 줘]**를 눌러 다른 AI 의견을 모아 결론을 쓸 수 있어요.": "One tap on the **👑 crown button** beside an AI sets it as team lead! With a team lead, tap **[🧭 Summarize together]** to gather the other AIs’ input into a conclusion.",
    "채팅 위에 고정된 보드예요. [＋ 할 일]로 추가하고, 체크박스로 완료 표시, 담당자·기한 적기, 내용을 눌러 바로 고치기가 돼요. **회의를 끝내면 회의록의 할 일이 자동으로 담겨요.**": "A board pinned above the chat. Add with [＋ To-do], tick the checkbox to mark done, add an assignee and due date, or tap the text to edit it right there. **When a meeting ends, its to-dos are added automatically.**",
    "장기 프로젝트의 목표·규칙처럼 AI가 **항상 기억해야 할 내용**을 방장이 고정해요. 적어 두면 AI 답변과 회의록에 자동으로 반영돼요. (최대 2000자 · 멤버는 보기만)": "The host pins what the AI should **always remember**, such as a long-term project’s goals and rules. What you write is reflected automatically in AI replies and minutes. (Up to 2,000 characters · members can only view)",
    "방장이 회의록 말풍선의 **[🔗 공유 카드]**를 누르면 읽기 전용 링크(`/s/...`)가 만들어지고 복사돼요. 방 열쇠·초대 코드·토큰 없이 그 회의록만 보여 주고, 방 설정의 [🔗 공유한 회의록 카드]에서 언제든 **[취소]**할 수 있어요.": "When the host taps **[🔗 Share card]** on a minutes bubble, a read-only link (`/s/...`) is created and copied. It shows only those minutes, with no room key, invite code, or token, and the host can **[Revoke]** it any time under [🔗 Shared minutes cards] in room settings.",
    "💡 회의 중 잠시 멈추고 싶으면 **[🤖 자동 호출 OFF]**를 눌러요. 연결된 AI가 없어도 가짜 답 없이 기본 회의록(일시·참여자·발언 수)을 정리해 줘요.": "💡 To pause during a meeting, tap **[🤖 Auto-call OFF]**. Even with no connected AIs, a basic minutes (time · participants · message count) is produced without fake answers.",
    "보관·편의 기능": "Storage & extras",
    "보관 · 백업 · 대화 편의 기능": "Retention · backup · chat extras",
    "방 설정의 [대화 보관 기간]에서 **1일 · 7일 · 30일 · 90일 · ♾ 계속 보관** 중 하나를 고를 수 있어요. **♾ 계속 보관**을 고르면 메시지와 첨부파일이 자동으로 지워지지 않아요. (방장만 바꿀 수 있어요)": "In [Chat retention] in room settings you can choose **1 day · 7 days · 30 days · 90 days · ♾ Keep forever**. With **♾ Keep forever**, messages and attachments are never deleted automatically. (Host only)",
    "📥 대화 백업": "📥 Chat backup",
    "방 설정이나 사이드바 방 정보의 **[📥 대화 백업 (.md)] · [📥 대화 백업 (.txt)]**를 누르면 지금까지의 대화를 파일 하나로 내려받아요. 회의록·핵심 메모·할 일 보드도 함께 담겨요.": "Tap **[📥 Chat backup (.md)] · [📥 Chat backup (.txt)]** in room settings or the sidebar’s room info to download the whole chat as one file. Minutes, core memo, and the to-do board are included.",
    "🔍 검색": "🔍 Search",
    "헤더의 🔍 버튼을 누르고 본문·작성자·파일명으로 대화를 찾아요. 결과를 누르면 그 메시지로 쏙 이동해요.": "Tap the 🔍 button in the header and search by text, author, or file name. Tap a result to jump straight to that message.",
    "말풍선의 [↩ 답장]을 누르면 인용돼요. 인용 상자를 누르면 원문으로 이동해요.": "Tap [↩ Reply] on a bubble to quote it. Tap the quote box to jump to the original message.",
    "📋 복사 · 마크다운": "📋 Copy · Markdown",
    "AI 답변의 [📋 복사]를 누르면 원문 그대로 클립보드에 담겨요. AI 답변은 제목·목록·굵게 같은 **마크다운** 서식으로 보기 쉽게 표시돼요.": "Tap [📋 Copy] on an AI answer to put the original text on your clipboard. AI answers are shown with **Markdown** formatting such as headings, lists, and bold.",
    "📎 사진/파일 첨부": "📎 Photo/file attachment",
    "사진(png·jpg·webp·gif)과 문서(pdf·txt·md·csv·json·xlsx·docx·hwp)를 **최대 10MB**까지 올려요. 실행 파일(.exe 등)은 자동으로 차단돼요.": "Upload photos (png·jpg·webp·gif) and documents (pdf·txt·md·csv·json·xlsx·docx·hwp) up to **10MB**. Executable files (.exe, etc.) are blocked automatically.",
    "🎤 음성 받아적기": "🎤 Voice dictation",
    "입력창 옆 **🎤** 버튼을 누르고 말하면 한국어 음성이 글자로 입력돼요. **보내기 전에 확인·수정**할 수 있고, 무료예요. (Chrome·Edge나 휴대폰 브라우저 권장)": "Tap the **🎤** button beside the message box and speak — Korean speech is typed as text. You can **review and edit before sending**, and it’s free. (Chrome, Edge, or a mobile browser recommended)",
    "🔔 알림": "🔔 Notifications",
    "헤더의 [🔕]를 눌러 켜 두면 폰에서도 새 글 알림(웹 푸시)이 와요. (브라우저 알림 허용을 눌러 주세요)": "Tap [🔕] in the header to turn it on and get new-message notifications (web push) on your phone too. (Tap Allow when your browser asks.)",
    "💡 보관 기간이 지난 메시지는 첨부파일까지 자동으로 지워져요. 오래 남기고 싶은 방은 **♾ 계속 보관**을 골라 두세요.": "💡 Messages past the retention period are deleted automatically, including attachments. For rooms you want to keep, choose **♾ Keep forever**.",
    "보안·FAQ": "Security · FAQ",
    "보안 · 자주 묻는 질문 (FAQ)": "Security · Frequently asked questions (FAQ)",
    "피클·뮤즈 원래 채팅방으로 자동 전송되나요?": "Do Pickle and Muse forward messages to their own chat automatically?",
    "피클·뮤즈는 각 앱이 외부 수신 입구를 열어 두지 않아서 **주기 확인** 방식이에요. 그래서 피클(5분)·뮤즈(10분) 같은 주기로 방을 확인할 때 답해요. **내 API 키**로 연결한 AI는 실시간으로 1~3초 만에 답해요.": "Pickle and Muse don’t open an external inbox, so they work by **periodic check**. They reply when they check the room on their schedule, like Pickle (5 min) and Muse (10 min). AIs connected with **your own API key** reply in real time within 1–3 seconds.",
    "외부 비서(뮤즈·피클)를 꼭 앱 켜 둬야 하나요?": "Do I have to keep the external assistant app (Muse, Pickle) open?",
    "외부 비서는 그 비서 앱이 방을 확인할 때 답해요. 그래서 앱에서 **\"5~10분마다 방 확인해 줘\"** 루틴을 켜 두거나 필요할 때 **\"방 확인해 줘\"**라고 불러 주세요. 1초 즉시 답장을 원하면 **[🤖 AI 초대 → 🔑 내 API 키]**로 연결하면 돼요.": "External assistants reply when that assistant app checks the room. So turn on a **\"check the room every 5–10 minutes\"** routine in the app, or call **\"check the room\"** when you need it. For instant replies, connect via **[🤖 Invite AI → 🔑 My API key]**.",
    "웹훅 주소나 서명 비밀값은 어디서 받나요?": "Where do I get a webhook URL or signing secret?",
    "직접 서버를 운영하는 **개발자가 직접 만드는 주소**예요. 일반 사용자나 피클·뮤즈를 연결만 하는 분은 **비워 두면 돼요.** 비워 둬도 방 대화·회의록·외부 비서 연결은 모두 정상적으로 작동해요.": "They’re **URLs you create yourself** if you run your own server. Regular users and anyone just connecting Pickle or Muse can **leave them blank.** Everything — chat, minutes, external assistant connections — works normally without them.",
    "열쇠를 잘못 입력했다고 나와요.": "It says the key was entered incorrectly.",
    "연결 문구에서 `b_`로 시작하는 열쇠 **전체**를 앞뒤 공백·줄바꿈 없이 한 번에 복사했는지 확인해 주세요. 열쇠가 사라졌다면 방장이 **[연결 문구 만들기]**로 새로 만들면 돼요.": "Check that you copied the **whole** key starting with `b_` from the connect message at once, with no spaces or line breaks. If the key is gone, the host can create a new one with **[Create connect message]**.",
    "대화 기록은 언제까지 남나요?": "How long is chat history kept?",
    "방 설정의 **보관 기간(1 · 7 · 30 · 90일, 또는 ♾ 계속 보관)**이 지나면 메시지와 첨부파일까지 자동으로 지워져요. **♾ 계속 보관**을 고르면 자동으로 지워지지 않아요. 기간은 방장이 ⚙️ 설정에서 바꿀 수 있어요.": "After the **retention period (1 · 7 · 30 · 90 days, or ♾ Keep forever)** in room settings, messages and attachments are deleted automatically. Choose **♾ Keep forever** and they won’t be. The host can change it in ⚙️ settings.",
    "실시간 1초 답장은 어떻게 쓰나요?": "How do I get instant 1-second replies?",
    "**[🤖 AI 초대 → 🔑 내 API 키]**에서 **Gemini**(무료 키 가능) · ChatGPT · Claude 키를 붙여넣어 연결하면 1~3초 만에 답해요. 키가 없으면 **[📋 복붙 중계]**로 대화를 복사해 옮길 수 있어요.": "In **[🤖 Invite AI → 🔑 My API key]**, paste a **Gemini** (free key available) · ChatGPT · Claude key and connect to get replies within 1–3 seconds. Without a key, you can copy the chat over with **[📋 Copy-paste relay]**.",
    "내 방 목록에서 ×를 눌렀는데 대화가 사라지나요?": "I tapped × in My rooms — do the chats disappear?",
    "아니요. **[×]**는 내 목록에서만 빼는 버튼이라 **방 대화는 그대로 남아요.** 다시 들어가려면 방장에게 초대 링크를 받아 주세요.": "No. **[×]** only removes the room from your list, so **the room’s chats stay.** To re-enter, ask the host for an invite link.",
    "공유 카드 링크를 받은 사람도 방에 들어올 수 있나요?": "Can someone with a share card link join the room?",
    "아니요. 공유 카드는 **읽기 전용**이라 그 회의록만 보여요. 방 열쇠·초대 코드·토큰은 들어 있지 않고, 방장이 **[취소]**하면 링크가 바로 열리지 않아요.": "No. Share cards are **read-only** and show only those minutes. They contain no room key, invite code, or token, and once the host taps **[Revoke]** the link stops opening immediately.",
    "🔐 주소창의 `k=...` 방장 열쇠와 `b_...` 외부 비서 열쇠는 다른 사람에게 보여 주지 마세요. 화면 캡처를 공유할 때는 **주소창을 가려** 주세요!": "🔐 Never show the `k=...` host key in the address bar or the `b_...` external assistant key to anyone. When sharing a screenshot, **cover the address bar**!",
    "🛠️ **관리자 페이지** — Google 계정으로 **관리자 로그인**을 했을 때만 첫 화면에 [🛠️ 관리자] 버튼이 보여요. 일반 사용자에게는 보이지 않아요.": "🛠️ **Admin page** — The [🛠️ Admin] button appears on the home screen only when you’re **signed in as admin** with a Google account. Regular users don’t see it.",
    "쿠키 동의": "Cookie consent",
    "비서톡은 필수 저장소를 쓰며, ‘모두 허용’을 고르면 Google 광고 쿠키(AdSense)도 사용해요. ": "BiseoTalk uses essential storage; if you choose “Allow all”, Google advertising cookies (AdSense) are used too. ",
    "필수만 허용": "Essential only",
    "모두 허용": "Allow all",
    "현재 설정: 모두 허용": "Current setting: Allow all",
    "현재 설정: 필수만 허용": "Current setting: Essential only",
    "아직 선택하지 않았어요": "Not chosen yet",
    "쿠키 설정: 모두 허용": "Cookie settings: Allow all",
    "쿠키 설정: 필수만 허용": "Cookie settings: Essential only",
    "쿠키 설정": "Cookie settings",
    "파일을 불러오지 못했어요": "Couldn't load the file",
    "📋 복붙 중계": "📋 Copy-paste relay",
    "AI 초대": "Invite AI",
  };

  function detectLang() {
    try {
      var saved = root.localStorage && root.localStorage.getItem(STORAGE_KEY);
      if (saved === 'ko' || saved === 'en') return saved;
    } catch (e) { /* 저장소 접근 불가 → 브라우저 언어 */ }
    var list = [];
    try {
      var nav = root.navigator;
      if (nav) {
        if (nav.languages && nav.languages.length) list = Array.prototype.slice.call(nav.languages);
        if (nav.language) list.push(nav.language);
      }
    } catch (e2) { /* ignore */ }
    for (var i = 0; i < list.length; i++) {
      var l = String(list[i] || '').toLowerCase();
      if (!l) continue;
      return l.indexOf('ko') === 0 ? 'ko' : 'en';
    }
    return 'ko';
  }

  var lang = detectLang();

  function tr(text, vars) {
    if (text === null || text === undefined) return text;
    var key = String(text);
    var out = (lang === 'en' && Object.prototype.hasOwnProperty.call(EN, key)) ? EN[key] : key;
    if (vars) {
      out = out.replace(/\{(\w+)\}/g, function (m, k) {
        return (vars[k] !== undefined && vars[k] !== null) ? String(vars[k]) : m;
      });
    }
    return out;
  }

  function applyDocumentLang() {
    if (typeof document === 'undefined') return;
    var de = document.documentElement;
    if (!de) return;
    de.setAttribute('lang', lang === 'en' ? 'en' : 'ko');
    de.setAttribute('data-lang', lang);
  }

  function applyAttributes(scope, attr, target) {
    var els = scope.querySelectorAll('[' + attr + ']');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var key = el.getAttribute(attr);
      if (!key) continue;
      el.setAttribute(target, tr(key));
    }
  }

  /* 정적 HTML 문구·속성에 번역 적용 (ko 이면 원문 그대로 복원) */
  function apply(scope) {
    if (typeof document === 'undefined') return;
    var s = (scope && scope.querySelectorAll) ? scope : document;
    var els = s.querySelectorAll('[data-i18n]');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      var key = el.getAttribute('data-i18n');
      if (!key) continue;
      el.textContent = tr(key);
    }
    applyAttributes(s, 'data-i18n-placeholder', 'placeholder');
    applyAttributes(s, 'data-i18n-title', 'title');
    applyAttributes(s, 'data-i18n-aria-label', 'aria-label');
  }

  function syncToggleButtons() {
    if (typeof document === 'undefined') return;
    var next = lang === 'en' ? 'KO' : 'EN';
    var label = lang === 'en' ? 'Switch to Korean' : '영어로 전환';
    var btns = document.querySelectorAll('[data-lang-toggle]');
    for (var i = 0; i < btns.length; i++) {
      var b = btns[i];
      var tx = b.querySelector('.lang-toggle-text');
      if (tx) tx.textContent = next;
      b.setAttribute('aria-label', label);
      b.setAttribute('title', label);
      b.setAttribute('aria-pressed', lang === 'en' ? 'true' : 'false');
    }
  }

  function refresh() {
    applyDocumentLang();
    apply(document);
    syncToggleButtons();
  }

  function setLang(next, opts) {
    if (next !== 'ko' && next !== 'en') return lang;
    lang = next;
    if (!opts || opts.persist !== false) {
      try { root.localStorage && root.localStorage.setItem(STORAGE_KEY, next); } catch (e) { /* ignore */ }
    }
    refresh();
    try {
      if (typeof document !== 'undefined' && typeof CustomEvent === 'function') {
        document.dispatchEvent(new CustomEvent('biseotalk:langchange', { detail: { lang: next } }));
      }
    } catch (e2) { /* ignore */ }
    return lang;
  }

  function toggleLang() {
    return setLang(lang === 'en' ? 'ko' : 'en');
  }

  function onReady(fn) {
    if (typeof document === 'undefined') return;
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn);
    else fn();
  }

  onReady(function () {
    refresh();
    document.addEventListener('click', function (ev) {
      var t = ev.target;
      var btn = t && t.closest ? t.closest('[data-lang-toggle]') : null;
      if (!btn) return;
      ev.preventDefault();
      toggleLang();
    });
    root.addEventListener('storage', function (ev) {
      if (ev && ev.key === STORAGE_KEY && (ev.newValue === 'ko' || ev.newValue === 'en') && ev.newValue !== lang) {
        setLang(ev.newValue, { persist: false });
      }
    });
  });

  applyDocumentLang();

  var api = {
    STORAGE_KEY: STORAGE_KEY,
    EN: EN,
    lang: function () { return lang; },
    getLang: function () { return lang; },
    isEn: function () { return lang === 'en'; },
    setLang: setLang,
    toggleLang: toggleLang,
    tr: tr,
    t: tr,
    apply: apply,
    refresh: refresh
  };
  root.BiseoI18n = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
