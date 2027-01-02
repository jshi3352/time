비서톡 (BiseoTalk) v3.0.0 — 자동 회의 모드 · 웹훅 · 진짜 웹 푸시
═══════════════════════════════════════════════════════════════════════
복잡한 설정 없이, 친구도 내 AI 비서들도 한 방에!
가입 없이 이름만 쓰고 방을 만들면 바로 시작하는 AI 비서 단톡방입니다.
동네톡(dtalk-server)과는 완전히 독립된 프로젝트입니다. (기본 포트 3007)

▶ 빠른 시작
  1) Node.js 18 이상 설치 확인
  2) 이 폴더에서:  npm install
  3) 실행:        npm start        (또는 node server.js)
  4) 브라우저에서 http://localhost:3007 열기

▶ 환경 변수 (.env 또는 시스템 환경변수, .env.example 참고)
  PORT                 기본 3007
  NODE_ENV             production 권장
  BISEO_MASTER_KEY     AI API 키 암호화용 마스터 키 (AES-256-GCM, 64자리 hex 권장)
                       · 비워 두면 첫 실행 시 data/.master.key 에 랜덤 생성(0600)
                       · 한 번 정한 키를 바꾸면 저장된 AI 키를 읽을 수 없으니 재시작 시에도 그대로 보존!
  BISEO_DATA_DIR       데이터 폴더 (기본 ./data)
  BISEO_GEMINI_MODEL   기본 gemini-2.5-flash
  BISEO_OPENAI_MODEL   기본 gpt-4o-mini
  BISEO_CLAUDE_MODEL   기본 claude-3-5-haiku-latest
  BISEO_AI_TIMEOUT_MS  AI 응답 제한 시간 (기본 30000)

  ── (선택 · 3순위 슬롯 — 값이 있을 때만 켜지고, 없으면 UI 에 "설정 대기"만 표시) ──
  GOOGLE_CLIENT_ID · GOOGLE_CLIENT_SECRET   구글 로그인 + 기기 간 '내 방 목록' 동기화
      승인된 리디렉션 URI: https://biseo.apexscalping.com/api/auth/google/callback
  DEFAULT_AI_API_KEY                      기본 무료 맛보기 AI 슬롯 (방장이 방마다 1개 추가 · 하루 한도)
  DEFAULT_AI_PROVIDER                     gemini(기본) | openai | claude
  DEFAULT_AI_DAILY_LIMIT                  맛보기 AI 하루 응답 한도 (기본 20)

▶ 폴더 구조
  server.js            Express + ws(WebSocket) + API 라우트
  lib/db.js            sql.js(WASM SQLite) 래퍼 → data/biseotalk.sqlite
  lib/crypto.js        AES-256-GCM 암호화 · 토큰 해시 · timingSafeEqual
  lib/safety.js        민감정보(API 키·카드번호·비밀번호·OTP·주민번호) 차단 규칙
  lib/ai.js            Gemini · OpenAI(ChatGPT) · Claude 공식 HTTPS API 어댑터
  lib/external.js      2단계 외부 비서(피클·뮤즈·클로드·기타) 프리셋 · 한 줄 연결 문구 · MCP 도구 정의
  lib/templates.js     방 템플릿 4종(여행 계획·글쓰기/기획·찬반 토론·업무 회의) + 자유 방
  public/              index.html · styles.css · app.js · markdown.js (순수 HTML/CSS/JS, 빌드 도구 없음)
  tests/biseotalk.test.js   자동 검증 (목업 AI fetch · 816개 단언)
  data/                SQLite DB · .master.key (git 제외)

▶ 핵심 기능
  · 초간단 시작: 이름만 입력 → '방 만들기' → 방장 열쇠(k=… URL) 발급
      - 방장 URL: /?room=방ID&k=방장열쇠   (이 링크를 가진 사람 = 방장)
      - 초대 링크: /?room=방ID&invite=초대코드  (받은 사람도 이름만 쓰면 입장)
      - '초대 링크 재발급'은 방장만 가능하며 기존 링크는 즉시 무효화됩니다.
  · 더미 데이터 0: 첫 화면·새 방 모두 빈 상태(가짜 방·가짜 AI 인사 없음)
  · 방 템플릿 4종 + 자유 방: 역할 예시 칩만 준비(가짜 AI 응답 없음)
  · AI 초대 3가지 (탭 3개)
      1) 자동 응답 연결(내 API 키): Gemini(무료 키 가능)·OpenAI·Claude — 공급자를 고르면 그 공급자의 공식 API 키 발급 페이지로 가는 링크가 입력칸 바로 위에 나옵니다.
         - 키는 서버에서 AES-256-GCM 암호화 저장, API 응답·화면에 절대 평문 반환 안 함
      2) 외부 비서 초대(2단계): 🥒 피클 · ✨ 뮤즈 · 🧠 클로드 · 🤖 기타 비서를 방에 연결
         - 방장이 [연결 문구 만들기] → 한 번만 보이는 한 줄 연결 문구(방 전용 MCP 주소 + 방 열쇠)와 연결 주소(MCP) 복사
         - 방 열쇠는 256비트 랜덤 토큰, DB에는 SHA-256 해시만 저장 · 끄기/켜기 · 권한(읽고 쓰기/읽기만) · 연결 해제
         - 외부 비서용 REST: GET /api/ext/room?after=… · POST /api/ext/messages (Authorization: Bearer 방 열쇠)
         - 외부 비서용 경량 MCP: POST /api/mcp (JSON-RPC 2.0 · initialize/tools/list/tools/call · 도구 read_room_messages · send_room_message)
      3) 복사해서 대화 옮기기(키 없이): 최근 대화+요청을 클립보드로 복사 → AI 답 붙여넣기 → 방에 올리기
  · @이름 멘션: 연결된 AI만 실제 API 호출(최근 대화 최대 20건 전달), 복붙 AI는 안내만
  · 팀장 AI: 방장이 API 키 연결 AI 1명을 👑 팀장으로 지정
      - 팀장을 부르거나 '다 같이 정리해 줘' 버튼 → 다른 AI 최대 3명 의견 → 팀장이 결론 카드
      - 1라운드 최대 4단계, AI 응답은 멘션을 다시 부르지 않음(무한루프 방지), 실행 중 중복 요청 409
  · 안전·보관
      - 보관 기간 1/7/30/90일(기본 30일), 기동 시 + 1시간마다 만료 메시지 자동 삭제
      - API 키·카드번호·비밀번호·OTP·주민번호 패턴은 전송 전 차단(422) + 화면 경고
      - 방장 '방 없애기' → 방·메시지·멤버·AI 비서·암호화 키 즉시 삭제, 접속 중 WS 4002 종료
  · 실시간(WebSocket /ws?room=…&token=…): 메시지 · "○○가 생각 중…" · 입/퇴장 · 초대 재발급 · 방 삭제 · 멤버 나감(member_left)

▶ v2 업그레이드 (1·2·3순위)
  [1순위 — 기본 UX]
   · 채팅방 헤더 ← 홈: 방 연결만 정리하고 첫 화면으로 (방 데이터는 삭제하지 않음, URL ?room= 제거)
   · 방 나가기(일반 멤버): 설정 모달 / 사이드바 하단 → 확인창 → POST /api/rooms/:id/leave
       (내 토큰 무효화 · members 행 삭제 · WS member_left · 방장은 400 owner_cannot_leave 로 방 없애기 안내)
   · 내 방 목록: localStorage(biseotalk_my_rooms_v1)에 {roomId,title,template,emoji,role,key,invite,lastVisitedAt} 자동 저장
       첫 화면에 카드 목록(비어 있으면 숨김 · 더미 0) — 클릭 시 복귀, × 로 목록에서만 제거, 삭제·나가기·만료 시 자동 정리
  [2순위 — 실사용 핵심]
   · 안전 마크다운(public/markdown.js): HTML escape 먼저 → **굵게** · `코드` · ```코드블록``` · 목록 · 제목 · 표 · https/http 링크만
       XSS 완전 차단(javascript:/data: 링크·HTML 태그 불가) · 모든 AI/외부 비서 말풍선에 📋 복사 버튼(✓ 복사됨 피드백)
   · 사진·파일 첨부: 📎 버튼 → POST /api/rooms/:id/upload (방 멤버/방장 인증, 최대 10MB, 확장자·MIME 화이트리스트)
       허용: png/jpg/jpeg/webp/gif + pdf/txt/md/csv/json/xlsx/docx/hwp · 실행·스크립트(.exe .bat .sh .js .html .svg 등) 차단
       data/uploads/ 에 랜덤 파일명 저장 · GET /api/rooms/:id/files/:fid 인증 필수 + nosniff · 방 삭제/보관 기간 만료 시 디스크에서도 삭제
       이미지는 말풍선 인라인 미리보기(클릭 확대), 문서는 파일명·크기·다운로드 버튼
   · 대화 검색: 헤더 🔍 → 실시간 필터 + GET /api/rooms/:id/messages/search?q= (본문·작성자·첨부파일명) → 클릭 시 원문으로 스크롤+하이라이트
   · 답장(인용): 모든 말풍선 ↩ 답장 → 입력창 위 인용 바 → reply_to_id 저장 + 말풍선 위 인용 박스(클릭 시 원문 이동)
       DB messages 테이블에 reply_to_id · attachment_json 컬럼 자동 추가(ensureColumn · 구DB 데이터 보존)
  [3순위 — 확장]
   · 🔔 브라우저 알림 토글(기본 OFF) — 탭이 백그라운드(document.hidden)일 때 새 메시지 브라우저 알림
   · 선택 구글 로그인 + 기기 간 동기화: GET /api/auth/status · /api/auth/google/start·callback · /api/me · /api/me/rooms(GET/PUT)
   · 기본 무료 맛보기 AI 슬롯: DEFAULT_AI_API_KEY 가 있을 때만 방장이 방마다 1개 추가 · 하루 한도
       없으면 홈·AI 초대 모달에 "설정 대기" 안내만 — 가짜 로그인/가짜 AI 응답 없음


▶ v3 업그레이드 (자동 회의 모드 · 아웃바운드 웹훅 · 진짜 웹 푸시)
  [1. 🟢/⏹ 자동 회의 모드]
   · 채팅방 헤더 아래 슬림 바: 방장에게 [🟢 회의 시작] 버튼 (멤버는 숨김)
   · 회의가 시작되면 상단 슬림 배너 "🟢 회의 진행 중 · 보스 발언 시 AI 자동 집중" + 방장 전용 [⏹ 회의 종료] · [🤖 자동 호출 ON/OFF]
   · 방장(보스)이 말하면(@ 없이) 활성 '내 API 키' AI 들이 자동으로 답해요:
       - 👑 팀장이 있으면 다른 AI 의견 수집 → 팀장 정리 (1라운드, 최대 4단계 — 무한루프 방지)
       - 팀장이 없으면 활성 '내 API 키' AI 순서대로 최대 4명
       - 복붙 중계 AI·맛보기 AI 는 자동 호출 대상이 아니에요 (내 API 키 AI 만)
       - 이미 @이름 을 콕 찍었으면 그 AI만, 멤버 발언은 자동 호출 없음
   · 방장이 "회의 끝내자" · "회의 종료" · "이로서 회의를 끝내자" · "이상 회의를 마치겠습니다" 같은 명확한 종료 표현을 보내면 자동으로 회의를 끝내고 회의록을 게시
   · [⏹ 회의 종료] 버튼 또는 POST /api/rooms/:id/meeting/end 로도 종료
   · 📋 회의록 (결론 · 할 일 체크리스트 · 다음 안건): 팀장 AI(없으면 첫 활성 '내 API 키' AI)가 회의 구간만 요약
       - 활성 '내 API 키' AI 가 없거나 AI 호출이 실패하면 가짜 AI 응답 없이 "📋 회의록 (기본 정리)" — 일시·참여자·발언 건수·발언 목록을 구조화
   · API (방장 전용): POST /api/rooms/:id/meeting/start · POST /api/rooms/:id/meeting/end (202 시작)
       · PATCH /api/rooms/:id { meetingAutoReply: true|false } · 상태는 방 조회/WS meeting_state 로
   · DB(자동 마이그레이션, ensureColumn): rooms.meeting_active · meeting_started_at · meeting_started_by · meeting_start_seq · meeting_auto_reply
  [2. 🔔 외부 비서 아웃바운드 웹훅]
   · 외부 비서(피클·뮤즈·클로드·기타)마다 선택: 알림 받을 웹훅 주소 (https:// 공개 주소만)
       - [🤖 AI 초대 → 외부 비서 초대] 의 "알림 받을 웹훅 주소 (선택)" 입력칸
       - 사이드바 외부 비서 행의 🔔 버튼 → 웹훅 알림 설정 모달 (주소 저장/해제 · 서명 비밀값 선택 입력)
   · 이벤트: 새 사람 메시지(message) · 회의 시작(meeting_start) · 회의 종료(meeting_end, 회의록 요약 포함)
   · 요청: POST JSON · 헤더 X-Biseo-Event · X-Biseo-Delivery · X-Biseo-Timestamp · X-Biseo-Signature: sha256=<HMAC-SHA256(본문, 비밀값)>
   · 비밀값은 AES-256-GCM 암호화 저장(webhook_secret_enc) · 응답·목록·멤버 화면에 미노출 (사용자가 직접 정하거나 자동 생성)
   · SSRF 차단: https 만 · localhost/사설 IP/169.254.x.x/링크로컬/메타데이터 차단 + 전송 직전 DNS 재확인(리바인딩 차단) · 리다이렉트 차단 · 4초 타임아웃 · 실패해도 채팅방 정상
   · DB: external_bots.webhook_url · webhook_secret_enc
  [3. 📲 진짜 웹 푸시 (VAPID · Service Worker)]
   · public/sw.js Service Worker + data/vapid.json(VAPID 키, 0600 자동 생성) — Node 내장 crypto 만으로 RFC 8291(aes128gcm) · RFC 8292(VAPID ES256 JWT) 구현 (외부 패키지 0)
   · .env 에 VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY / VAPID_SUBJECT 를 넣으면 그 키를 우선 사용
   · API: GET /api/push/public-key · POST /api/rooms/:id/push/subscribe (방 인증 · endpoint https 공개 주소 · p256dh/auth 검증) · DELETE /api/rooms/:id/push/subscribe
   · 방에 새 메시지(사람·AI·회의록)가 오면 해당 방 구독자 중 발신자 제외 전원에게 푸시 (404/410 만료 구독 자동 삭제, 실패해도 채팅 정상)
   · 헤더 🔔/🔕 알림 버튼: 권한 허용 → Service Worker 등록 + Push 구독 → 앱을 닫아도 알림. 미지원/구독 실패 브라우저는 기존 브라우저 Notification 폴백
   · DB: push_subscriptions (구독 endpoint·키는 그 방 구독에만 사용) · 방 삭제 시 함께 삭제
  [4. 외부 비서 토큰 헤더 (맞춤 커넥터)]
   · Authorization: Bearer <방 열쇠> · Bearer 없이 b_… 토큰만 · 중복 Bearer(Bearer Bearer b_…) · x-api-key: <방 열쇠> 모두 허용 (해시·timingSafeEqual 검증은 동일)
  · v3 자동 검증: tests/biseotalk.test.js (v2 816건 → v3 1193건)

▶ 📖 초보자 사용 가이드 (초보자·비전공자용)
  · 첫 화면(홈) 상단 헤더 오른쪽 "📖 사용 가이드" 버튼 → 가이드 모달
  · 채팅방: 데스크톱 헤더 ⚙ 설정 옆 📖 아이콘 · 사이드바 "방 정보" 아래 [📖 사용 가이드] · ⚙ 설정 모달 맨 위 [📖 사용 가이드 보기]
      (모바일 390px 이하에서는 헤더가 꽉 차지 않도록 헤더 📖 아이콘만 숨기고, ⚙ 설정 모달에서 연다)
  · 모달 구성: 상단 목차 버튼 6개(누르면 그 섹션을 펼치고 부드럽게 스크롤) + 아코디언 섹션 6개(처음엔 첫 섹션만 펼쳐짐 · aria-expanded)
      1) 🚀 30초 시작하기: 이름만 쓰고 방 만들기 → 초대 링크 → ← 홈/내 방 목록 → 멤버 "방 나가기" · 방장 "방 없애기"
      2) 🔑 1~3초 칼답 AI 붙이기(내 API 키): Gemini(무료 키 가능) · ChatGPT · Claude, 입력칸 바로 위 공식 발급 링크, 키 암호화·비표시 안심 안내 + 만 18세 이상·학습 주의 한 줄
      3) 🥒 피클 · 뮤즈 · 클로드 초대하기(외부 비서): [AI 초대] → 외부 비서 초대 → 연결 문구 만들기 → 한 줄 문구 복사
           + “외부 개인 비서는 아직 1초 즉시 푸시가 안 돼요 — 5~10분마다 방 확인 루틴 또는 '방 확인해 줘'” 솔직한 안내
           + b_... 열쇠 · k=... 방장 열쇠 가림 보안 한 줄
      4) 🟢 회의 모드 & 자동 회의록: [🟢 회의 시작] → 보스 발언에 내 API 키 AI 자동 답변 → "회의 끝내자"/[⏹ 회의 종료] → 📋 회의록(결론·할 일·다음 안건) · 👑 왕관 버튼 팀장 지정
      5) 🧰 대화 편리 기능 모음: 🔍 검색 · ↩ 답장 · 📋 복사 · 📎 사진/파일 첨부(최대 10MB · 실행 파일 차단) · 🔔 알림
      6) ❓ 자주 묻는 질문 4개: 외부 비서 앱을 켜 둬야 하나요 · 열쇠를 잘못 입력했다고 나와요 · 대화 기록 보관 기간 · 실시간 1초 답장 방법
  · 본문은 innerHTML 없이 텍스트 DOM 노드로만 생성 (**굵게** · `열쇠` 만 코드/강조로 변환)

▶ ♾ 계속 보관 · 📥 대화 내보내기 · ✏️ 비서 수정
  · ♾ 계속 보관(expiresDays = 0): 방 생성 화면(4단계 대화 보관 기간)·방 설정에서 선택 → messages.expires_at = NULL 로 저장되어 자동 삭제 대상에서 빠짐
      - purgeExpired 는 expires_at IS NOT NULL AND expires_at <= now 인 메시지만 삭제 (계속 보관 방의 메시지·첨부파일은 절대 삭제하지 않음)
      - 기간(1/7/30/90일) → ♾ 계속 보관: 그 방 기존 메시지 expires_at 즉시 NULL 로 갱신
      - ♾ 계속 보관 → 기간(n일): 그 방 기존 메시지 만료 시각을 지금부터 n일 뒤로 갱신
  · 📥 대화 내보내기: GET /api/rooms/:id/export?format=md|txt (인증 필수 · 다른 방 열쇠 401 · 없는 방 404 · 잘못된 형식 400)
      - 방 제목·템플릿·보관 기간·참여자·AI 비서·전체 대화(시각·작성자·방장/멤버·공급자/회의록/외부 비서 배지·답장 인용·첨부파일명·시스템 안내)를 .md 또는 .txt 로 다운로드
        (Content-Disposition: attachment · nosniff · no-store · 한글 파일명 비서톡_방제목_날짜.md)
      - UI: 방 설정 모달 "대화 내보내기 (백업)" + 사이드바 "방 정보" 아래 [📥 대화 백업 (.md)] / [📥 대화 백업 (.txt)]
  · ✏️ 비서 수정 (방장 전용)
      - 외부 비서(피클·뮤즈 등) 행의 ✏️ 버튼 → 역할 · 권한(읽고 쓰기/읽기만) · 웹훅 주소/서명 비밀값을 한 번에 수정 (PATCH /api/rooms/:id/external-bots/:bid)
      - 내 API 키 AI 행의 ✏️ 버튼 → 역할 설명 수정 (PATCH /api/rooms/:id/assistants/:aid · 이름·키·연결은 그대로)
  · 방 설정 모달 맨 위 "처음이신가요? 📖 사용 가이드 보기" 버튼 (모바일 390px 에서 가이드 진입)

▶ v5 P1 업그레이드 (실시간 스트리밍 · 할 일 보드 · 방 핵심 메모 · 회의록 양식)
  [1. ⚡ SSE 실시간 스트리밍 (내 API 키 AI 답변)]
   · Gemini(:streamGenerateContent?alt=sse) · OpenAI(stream:true) · Claude(stream:true) 스트리밍 호출
   · WebSocket 이벤트: assistant_stream_start → assistant_stream_chunk(조각) → assistant_stream_end(저장된 최종 메시지)
       - 방 참여자 전원에게 타자 치듯 실시간 전달 · 완료 후 기존 message 이벤트로 최종 저장본 게시(중복 저장 0)
       - 스트림 도중 오류: assistant_stream_end { ok:false, error } + 시스템 경고 · 저장 안 함
   · 안전 폴백: 스트림 400 등 실패 시 비스트리밍 callAI 1회 폴백 · 401/403/429/타임아웃은 재호출 없이 친절한 오류
       - 스트림 요청에 JSON 으로 답하는 공급자/프록시도 한 덩어리 delta 로 정상 처리
   · UI: 스트리밍 말풍선(.streaming-row · .stream-cursor ▍) → 완료 시 최종 말풍선으로 교체(복사/답장 버튼 표시)
   · 검증: 로컬 모의 SSE HTTP 서버로 조각 순서·경계(줄 분할·주석·[DONE])·완료 저장·오류·폴백·방 격리 확인
  [2. ✅ 할 일 보드 (채팅방 상단 고정 · 접힘/펼침)]
   · DB: room_todos (id, room_id, title, assignee, due_date, done, source_msg_id, created_at, updated_at) 자동 생성
   · API(방 멤버/방장 인증 · 타 방 401/404 · 무인증 401):
       GET /api/rooms/:id/todos · POST /api/rooms/:id/todos · PATCH /api/rooms/:id/todos/:tid · DELETE /api/rooms/:id/todos/:tid
       POST /api/rooms/:id/todos/import { messageId }  ← 회의록 메시지의 할 일을 한 번에 담기(제목 중복 방지)
     검증: 제목 120자 · 담당자 20자 · 기한 YYYY-MM-DD(실제 날짜) · 방당 200개 제한 · 변경 시 todos_updated 브로드캐스트
   · UI: 회의 배너 아래 컴팩트 바([✅ 할 일 보드 · 완료 n/m] 접기/펼치기 + [＋ 할 일])
       - 항목: 완료 체크 · 제목 · 담당자(👤) · 기한(📅) · ✏️ 편집 · ✕ 삭제 · 접힌 상태 남은 첫 할 일 미리보기
       - 제목·담당자·메모는 textContent 로만 렌더(XSS 차단) · 모바일 390px 가로 넘침 0
  [3. 📌 방 핵심 메모 (컨텍스트 요약 고정)]
   · DB: rooms.core_memo (TEXT 기본 "") 자동 마이그레이션(ensureColumn · 구DB 데이터 무손실)
   · API: PATCH /api/rooms/:id { coreMemo } — 방장만 200 · 멤버 403 owner_only · 최대 2000자(초과 400 too_long) · room_updated 브로드캐스트
   · UI: 사이드바 "📌 핵심 메모" 카드(멤버 보기 · 방장 [✏️ 편집] → 모달) · ⚙ 방 설정 모달에서 보기/편집(방장)
   · AI 자동 반영: 일반 AI 답변 · 팀장 AI · 회의록 시스템 프롬프트에 "방 핵심 메모"로 자동 포함
   · 외부 비서 REST(GET /api/ext/room) · MCP read_room_messages 응답 room.coreMemo · todos 메타에도 노출
  [4. 📋 회의록 양식 강화 — [결론 / 담당자 / 기한 / 다음 행동]]
   · AI 회의록 프롬프트·기본 회의록 모두 **결론** · **담당자** · **기한** · **다음 행동**(- [ ] 담당자 · 할 일 (기한: YYYY-MM-DD)) 구조
   · 회의 종료 시 회의록의 다음 행동 항목을 할 일 보드에 자동 추가(제목 기준 중복 방지 · source_msg_id = 회의록 메시지 id · meta.todosAdded)
   · 회의록 말풍선에 [📋 할 일로 담기] 버튼(다시 눌러도 중복 0) + "✅ 할 일 보드에 N개 담았어요" 표시
   · 📥 대화 내보내기(.md/.txt)에 "📌 방 핵심 메모" · "✅ 할 일 보드(총 n개 · 완료 m개, 완료 여부/담당자/기한)" 섹션 포함
  · v5 P1 자동 검증: tests/biseotalk.test.js (1406건 → 1667건 · 신규 261건) · Playwright E2E tools/test_biseotalk_e2e.py 464건 + tools/test_biseotalk_p1_e2e.py 79건


▶ 🛡️ 전용 관리자 페이지 (/admin.html) — 단일 관리자 인증 잠금 · 2027-01-01 추가
  [인증 — 회원가입 없음 · Google 로그인 계정 일치만 허용]
   · 서버 .env 의 ADMIN_EMAIL (코드에 하드코딩 없음 · 비어 있으면 모든 관리자 API 가 503 admin_not_configured)
   · 기존 Google OAuth 세션 재사용: /api/auth/google/start?next=admin → 콜백 후 /admin.html?login=세션토큰
   · 미인증 401 unauthorized · 다른 Google 이메일 403 forbidden · ADMIN_EMAIL 미설정 503 admin_not_configured
   · GOOGLE_CLIENT_ID/SECRET 이 없으면 /admin.html 에 설정 안내만 표시 (우회·무인증 개방 없음)
  [관리자 API — 전부 requireAdmin 보호]
   · GET  /api/admin/overview   서버 가동 시간·총 방/메시지/외부 비서/AI 비서/할 일/계속 보관 방/구글 회원 수·저장 용량(DB+첨부)
   · GET  /api/admin/rooms      방 목록(ID·제목·템플릿·생성일·마지막 활동·멤버·메시지·AI·외부 비서·보관 기간·회의 진행 여부)
                                ※ 방장 열쇠 k= · 초대코드 · API 키 · 외부 봇 토큰 원문/해시/암호문 절대 미반환
   · DELETE /api/admin/rooms/:id  방 강제 삭제 — 메시지·첨부파일·할 일·비서·구독·기기 동기화 목록 정리 + WebSocket 4002 종료
   · GET/PATCH /api/admin/settings  전역 상단 공지 배너 { enabled: boolean, text: 최대 200자 } — app_settings SQLite 테이블 · 기본 OFF
   · GET  /api/banner (공개)    켜져 있을 때만 { enabled: true, text } 반환 — 첫 화면·채팅방 상단에 textContent 로만 표시(XSS 차단)
  [관리자 UI — public/admin.html · admin.js · admin.css]
   · 로그인 전: 'Google 계정으로 관리자 로그인' 버튼 또는 Google OAuth/ADMIN_EMAIL 설정 안내
   · 로그인 후: 요약 카드 8개 + 공지 배너 ON/OFF·문구 저장·미리보기 + 방 목록(검색·새로고침·강제 삭제 확인 모달)
   · 상단 바로가기: ← 비서톡 홈(/) · AppMES 통합 관리(https://dtalk.apexscalping.com/admin.html)
   · 1280×800 데스크톱 · 390×844 모바일(테이블 → 카드 목록) 가로 넘침 0 · 모든 동적 문자열 textContent 렌더
  · 검증: tests/biseotalk.test.js 1667 → 1816건(신규 149) · Playwright tools/test_biseotalk_admin_e2e.py 90건

▶ 🔌 구글 로그인 사용자별 개인 웹훅 (개인 전용 연결 주소) — 2027-01-02 추가
  [토큰] whk_ + 32자리(base64url · 24바이트 난수). DB(user_webhooks)에는 sha256 해시 + AES-256-GCM 암호문만 저장
         (원문은 본인 세션 응답에만 · 로그/에러 메시지 가림 · 재발급 시 기존 토큰 즉시 폐기)
  [관리 API — Google 로그인 세션(Bearer s_…) 본인만 · 미인증 401]
   · GET    /api/user/webhook             내 웹훅 상태·URL·isActive·lastUsedAt·lastStatus·lastResult·recentEvents
   · POST   /api/user/webhook             생성(201) 또는 재발급(200 · 기존 토큰 즉시 폐기 · /regenerate 별칭)
   · PATCH  /api/user/webhook             { isActive: true|false } 켜기/끄기
   · DELETE /api/user/webhook             폐기(revoked)
  [수신 API — POST /api/webhooks/boss/:token]
   · JSON { roomId, sender, messageId?, body? } — sender 가 '최종보스' 일 때만 처리(AI·시스템 sender 는 200 ignored)
   · 잘못/꺼진 토큰 401 · roomId 없음 400 · 내 소유 방 아님(user_rooms role=owner + 방장 열쇠 일치) 403
   · 계정별 분당 요청 제한(기본 60 · 초과 429 + Retry-After) · 민감정보 422 · 4000자 초과 400
   · 같은 (user_id, messageId) 중복은 200 { duplicate:true } 로 스킵(webhook_events 테이블)
   · 검증 통과 시 즉시 200 { ok:true, accepted:true, messageId, roomId } → 실제 저장·브로드캐스트·@멘션·회의 자동답장은 setImmediate 비동기
  [발신 연동] 사람 메시지 DB 저장 직후 방에 등록된 external_bots.webhook_url 로 비차단 POST(실패해도 채팅 정상)
              AI(authorType ai)·시스템 메시지와 개인 웹훅으로 들어온 메시지는 다시 발사하지 않음(무한 루프 방지)
  [UI] 첫 화면 '🔌 내 전용 연결 주소' 바(로그인 시) · 방 설정 섹션 · 모달(3단계 안내 · 연결 켜짐/꺼짐 · 마지막 수신 시각·결과 ·
       접히는 '개발자·고급 사용자용 안내' details) · KO/EN · 다크/라이트
  [실시간] WebSocket 30초 서버 핑 + 재연결 직후 놓친 메시지 보충(resyncRoomAfterWsHello) · 외부 봇 SSE GET /api/ext/stream 유지
  · 안내: 피클·뮤즈 같은 외부 앱 AI 는 앱 쪽 실시간 수신 입구가 없어 웹훅을 켜도 즉시 답장이 안 될 수 있음(주기 확인 약 5~10분)
          → 인앱 가이드 · 개인 웹훅 모달/발급 팝업 · 기존 외부 웹훅 모달/저장 안내 3곳 + 공개 가이드에 표시

▶ 📡 실시간 전달 창 · 전달 로그 (delivery_logs) — 2027-01-02 추가
  [목적] 웹훅 발신/수신이 실제로 도착했는지 확인할 수 있게 채팅방 왼쪽에 독립된 실시간 전달 타임라인을 보여 준다
  [레이아웃 — PC ≥1100px] [왼쪽 실시간 전달 창] | [가운데 채팅창] | [우측 사이드바] 3열 그리드
   · position: fixed/absolute 덮개 아님(독립 열) — 채팅창과 절대 겹치지 않음(flex/grid)
   · 기본 접힘: 48px 슬림 레일(📡 세로 라벨 + 새 전달 숫자 배지) → 클릭 시 282px 열
   · 열림/닫힘 상태는 localStorage 'biseotalk_delivery_open' 에 기억
  [모바일 <1100px] 상단 작은 상태 칩(최근 상태 문구 + 새 전달 숫자 배지) → 누르면 전용 시트(최근 20건)
   · 전달 이벤트마다 2~3초 토스트 — 실패 토스트만 눌러 자세히 보기(시트/패널 열기)
  [표시 — 쉬운 한국어 · KO/EN i18n]
   · 최신 20건 타임라인(최신 위) · WebSocket { type:'delivery_log', log } 로 폴링 없이 즉시 갱신
   · 발신 시작/완료 "연결 주소로 보냈어요" / "잘 도착했어요" · 수신 완료 "신호가 잘 들어왔어요"
   · 중복 스킵 "이미 받은 신호라 건너뛰었어요" · 실패 "못 보냈어요 · 다시 시도" + 작은 응답 코드(200/401/403/422/429/500/timeout …)
   · 예: "메시지 1건 · 잘 도착했어요 · 11:32" + 200 · "신호 1건 · 신호가 잘 들어왔어요 · 11:32" + 200
  [보안 — 절대 원칙] 저장·WS·화면 어디에도 메시지 본문 전체 · 웹훅 URL · whk_ 토큰 · 서명 시크릿 없음
   · delivery_logs 컬럼은 id·room_id·direction(in|out)·target_label(짧은 라벨)·status(ok|duplicate|failed|sending)·http_code·created_at 뿐
   · http_code 는 3자리 숫자 또는 timeout/network 같은 짧은 영문 토큰만 허용(sanitizeDeliveryCode)
  [기록] fireWebhooks 발신 = sending 시작 → 응답 후 ok/failed + 코드 갱신 · 개인 웹훅 수신 = ok/duplicate/401/403/400/422/429
        방별 최대 50건 유지(오래된 기록 자동 정리) · 방 삭제 시 함께 삭제
  [API] GET /api/rooms/:id/delivery-logs?limit=20  (기존 requireAuth 방 권한 · 기본 20 · 상한 50 · 최신순 · no-store)
  [검증] tests/biseotalk.test.js 섹션 37 · 로컬 Playwright E2E(데스크톱 바운딩 박스 panel.right <= chat.left 실측 · 모바일 칩/시트/토스트)

▶ 🛡️ 자기 참조 웹훅 차단 — 2027-01-02 추가
  [문제] 외부 비서 웹훅 칸에 비서톡 자신의 개인 연결 주소(https://biseotalk.com/api/webhooks/boss/whk_…)를 넣으면
        메시지 1건마다 보냄 → 400 + 받음 → 400 왕복이 4건씩 생김(self-bounce)
  [차단 규칙 — lib/webhook.js isSelfWebhookUrl · validateWebhookUrl]
   · 경로에 /api/webhooks/boss/ 가 있으면 호스트와 무관하게 자기 참조(대소문자 무관 · URL 인코딩 포함)
   · 호스트가 biseotalk.com · www.biseotalk.com · biseo.apexscalping.com · localhost · 127.0.0.1 · [::1] · 0.0.0.0 이면서 /api/ 로 향할 때
   · 외부 비서 웹훅 저장/수정/초대(POST·PATCH /api/rooms/:id/external-bots) → 400 { error:'self_webhook_not_allowed', message:'내 전용 연결 주소(또는 비서톡 자기 주소)는 외부 비서 웹훅 칸에 넣을 수 없어요. 피클·뮤즈 같은 외부 앱은 웹훅을 비워 두시면 됩니다.' }
   · 이미 DB 에 저장된 자기 참조 URL 도 fireWebhooks 발신 시점에 스킵(네트워크 요청 0 · 수신 400 0 · failed 로그 1건 http_code='self_blocked') — 임의 삭제 없음
   · 기존 SSRF 가드(localhost·사설 IP·http → bad_webhook_url)와 조화 — 정상 외부 https://example.com/hook 허용
  [UI] 외부 비서 웹훅 설정(🔔) · 수정(✏️) · 초대(🔌) 입력칸에 자기 주소 감지 즉시 노란 경고 박스(.webhook-self-warning, id webhook-self-warning / ext-edit-webhook-self-warning / ext-webhook-self-warning)
       저장 시 서버 400 메시지를 모달 안에 그대로 표시 · 실시간 전달 창은 self_blocked 를 "자기 주소 차단" 으로 표시(KO/EN)
  [초보자 안내] 인앱 사용 가이드(api 섹션) 첫 행 "🧭 웹훅 주소, 언제 넣나요?" + 공개 가이드 /guides/webhook-vs-polling-basics.html 상단 .wh-quick 표 + FAQ Q10 보강(KO/EN i18n)
  [검증] tests/biseotalk.test.js 섹션 38 · 로컬 Playwright E2E(경고 즉시 표시 · 400 차단 · 스크린샷 downloads/biseotalk_self_webhook_block.png)

▶ 📮 웹훅 우편물 주소 비유 가이드 보강 — 2027-01-02 추가
  [배경] "웹훅 주소를 상대 플랫폼과 서로 바꿔 넣는다"는 설명을 우편물 주소(보내는 주소 · 받는 주소)에 빗대어 더 쉽게 — 사용자 요청 #30529 · "사용자가 헷갈리지 않게" #30542
  [핵심 문구 — KO/EN i18n]
   · 📮 우편물 주소로 이해하기 — 주소는 딱 두 개! 🏠 우리 집 주소(받는 곳) / 🏡 상대방 집 주소(보내는 곳)
      - 상대방 플랫폼 칸 ← 🏠 우리 집 주소 (받는 곳 · 내 전용 연결 주소 · 밖 → 비서톡으로 글을 받을 때)
      - 비서톡 외부 비서 웹훅 칸 ← 🏡 상대방 집 주소 (보내는 곳 · 비서톡 → 밖으로 알림을 보낼 때)
   · 딱 3가지 경우만 기억하세요 — ① 밖 → 비서톡(글만): 상대방 쪽에만 우리 주소(비서톡 칸은 비워 둠) · ② 비서톡 → 밖(알림만): 우리 비서톡 칸에만 상대방 주소 · ③ 양쪽으로 주고받기: 둘 다 서로 바꿔서 넣기
   · 💡 AI 바로 깨우기! — 외부 도구가 내 전용 연결 주소로 최종보스 메시지를 보내면, 비서톡 웹훅 칸을 비워 둬도 방에 초대된 Gemini · ChatGPT · Claude(내 API 키 AI)가 1~3초 만에 답장(회의 중이거나 메시지에 @제미나이처럼 이름을 부를 때). 피클 · 뮤즈 같은 외부 앱 AI는 약 5~10분 주기
  [인앱 사용 가이드 api 섹션] steps 아래·rows 위에 📮 우편물 카드(.guide-postbox · #guide-postbox) 추가 — 주소 두 줄(우리 집=초록 / 상대방 집=주황) + 3가지 경우 표(모바일에서는 data-label 로 세로 나열) + AI 바로 깨우기 상자 + 자기 주소 반송 금지 한 줄. 기존 "🧭 웹훅 주소, 언제 넣나요?" 행은 중복 문장을 덜어 짧게 정리
  [공개 가이드 /guides/webhook-vs-polling-basics.html] #wh-quick 박스를 "📮 우편물 주소로 이해하기"로 개편 — 주소 두 줄(.wh-addr-row.is-ours/.is-theirs) + 3가지 경우 표(.wh-case-table) + 누구는 비워 두나요(한 줄) + AI 바로 깨우기(.wh-wake) + 자기 주소 차단 안내. 목차 링크 문구도 갱신
  [FAQ /faq.html Q10] 우편물 주소 두 줄 · 딱 3가지 경우 · AI 바로 깨우기(1~3초 / 5~10분)를 .faq-postbox 목록으로 보강 (질문 수 15개 그대로)
  [검증] tests/biseotalk.test.js 섹션 38-E 추가(KO/EN 번역 키 · 한글 잔존 0 · 배치 순서 · 스타일 마커) · 자산 버전 ?v=20270102-12 · sw.js 캐시 biseotalk-static-20270102-12

▶ 📈 트레이딩뷰 알림 연동 실전 예시 + 🧩 복붙·다운로드용 JSON 설정 만들기 — 2027-01-02 추가
  [배경] "트레이딩뷰에서 활용할 수 있다는 점을 강조" (#30642 · #30655 · #30667) — 밖에서 사건이 터질 때(시세·매수/매도 신호) 비서톡 방으로 자동 알림 → 방에 초대된 내 API 키 AI가 1~3초 만에 짧게 분석
  [트레이딩뷰 알림 3단계 — KO/EN i18n]
   · ① 비서톡 로그인 → 🔌 내 전용 연결 주소 복사 → 트레이딩뷰 알림의 Webhook URL 칸에만 붙여넣기 (비서톡 외부 비서 웹훅 칸은 비워 둠)
   · ② 트레이딩뷰 알림 Message 칸에 JSON 그대로 붙여넣기 — {"roomId":"내방ID","sender":"최종보스","messageId":"tv-{{timenow}}","body":"@제미나이 {{ticker}} {{close}} 매수 신호 발생! 짧게 분석해 줘"} · roomId 는 방 주소 ?room= 뒤 값
   · ③ @제미나이처럼 이름을 넣거나 회의 진행 중이면 AI가 1~3초 안에 자동 답장 · tv-{{timenow}} 는 같은 시각 중복 방지용 · 실제 내 연결 주소(whk_ 토큰)는 가이드에 절대 넣지 않음 · ※ 참고용이며 투자 조언 아님
  [인앱 사용 가이드 api 섹션] 우편물 카드 다음·rows 앞에 📈 트레이딩뷰 카드(.guide-tv · #guide-tradingview) — 3단계 + 복사용 JSON(#guide-tv-json · 📋 예시 JSON 복사 버튼 #btn-guide-tv-copy) + 주의사항 3줄
  [공개 가이드 /guides/webhook-vs-polling-basics.html] #wh-quick 다음에 #tv-alert 박스(.tv-example) + 목차 링크(#tv-alert)
  [FAQ /faq.html Q10] .faq-tv 박스 — 트레이딩뷰 알림 + AI 1~3초 브리핑 강조 · JSON 예시 · 주소 미기재 안내 (질문 수 15개 그대로)
  [🔌 내 전용 연결 주소 모달 — 🧩 복붙·다운로드용 설정 만들기 카드 #wh-json-card] 3단계 바로 아래
   · 용도 선택 2종: 📈 트레이딩뷰 알림 (추천 · 기본 선택) / 🔁 일반 자동화 (Make·Zapier·스크립트)
   · 내 방 ID 자동 입력: 현재 열린 방 → 내 방 목록 첫 방 · 목록 드롭다운(#wh-json-roompick) + 직접 입력(#wh-json-roomid)
   · 미리보기(#wh-json-preview) + 📋 JSON 복사(#btn-wh-json-copy — Message 칸에 넣는 한 줄 message JSON) + ⬇️ .json 파일 저장(#btn-wh-json-download — 브라우저 Blob 다운로드, 서버 저장 없음 · biseotalk-tradingview-alert.json / biseotalk-webhook-template.json)
   · 안전 원칙: [연결 주소(webhookUrl)도 함께 포함] 기본 꺼짐 — 체크할 때만 webhookUrl + message 설정 .json 생성 + 한 줄 보안 주의 표시 · JSON 복사는 언제나 주소 없는 message 본문
   · 모달 상단 한 줄 강조(📈 특히 트레이딩뷰 매수/매도 신호 알림 + AI 1~3초 자동 브리핑에 바로 쓸 수 있어요!)
  [검증] tests/biseotalk.test.js 섹션 39 추가(트레이딩뷰 문구 KO/EN · JSON 생성 로직 vm 실행 — 기본 옵션 토큰 미포함/체크 시 webhookUrl · Blob 다운로드 마커 · 스타일) · 자동 검증 4443건 통과 · Playwright E2E 127/127 · 자산 버전 ?v=20270102-12 · sw.js 캐시 biseotalk-static-20270102-12

▶ 📲 앱 설치 버튼 상시 노출 + 기기별 설치 안내 모달 + 설치된 기기 자동 숨김 — 2027-01-02 추가
  [배경] 안드로이드 Chrome 첫 방문에서 beforeinstallprompt 가 오기 전엔 📲 앱 설치 버튼이 안 보이던 불편 (#30846) + "이미 설치된 기기에서도 해당 창이 안 떠야 돼요" (#30859)
  [상시 노출 — public/index.html · public/pwa.js]
   · #btn-install-app 기본 hidden 제거 — 일반 브라우저(Android Chrome·Samsung Internet·iOS Safari·데스크톱·인앱 브라우저)에선 beforeinstallprompt 전에도 항상 표시, display-mode: standalone(이미 설치된 앱)에서만 숨김
   · 390px 모바일 헤더에선 📲 아이콘만(32px) — 가로 넘침·겹침 0
  [클릭 시 스마트 동작 — public/pwa.js]
   · beforeinstallprompt(deferredPrompt) 준비 → 즉시 네이티브 설치 팝업 (안내 모달 안 열림)
   · 아직 없거나 미지원 → 기기별 설치 안내 모달(#install-guide-modal) — 현재 접속 환경 자동 강조(인앱 · Android Chrome · 삼성 인터넷 · iPhone Safari · PC Chrome/Edge) + 닫기(✕ · 확인 · 배경 클릭 · ESC)
   · 안내 모달은 사용자가 📲 앱 설치 버튼을 직접 눌렀을 때만 열림 — 첫 방문 자동 팝업 없음
  [이미 설치된 기기 감지 — 버튼·안내 모달 모두 숨김]
   · matchMedia('(display-mode: standalone)') · navigator.standalone === true · document.referrer 가 android-app://
   · appinstalled 이벤트 → localStorage biseotalk_pwa_installed = '1' 기록 → 이후 일반 브라우저 탭으로 다시 열어도 숨김
   · navigator.getInstalledRelatedApps() 가 설치된 앱을 반환하면 숨김 (오류는 조용히 무시)
  [i18n · 스타일] 설치 안내 13개 문구 KO/EN(i18n.js) · 다크/라이트 CSS(.install-guide-*)
  [검증] tests/biseotalk.test.js 섹션 40 추가(마크업·pwa.js 계약·vm 동작 시나리오 — 상시 노출·standalone 숨김·appinstalled localStorage·getInstalledRelatedApps·5개 환경 강조·KO/EN) · 자동 검증 4526건 통과 · Playwright E2E 116/116(390px 모바일 · 콘솔 오류 0 · 가로 넘침 0) · ?v=20270102-12 · sw.js 캐시 biseotalk-static-20270102-12

▶ 🔔 웹 푸시 renotify·아이콘 보강 + AI 메시지 푸시·실패 로그 + 🔔 테스트 알림/자동 구독 갱신 — 2027-01-02 추가
  [배경] 🔔 알림을 허용하고 피클·뮤즈 글도 푸시가 안 온다는 제보 (#30975) — 서버 발송은 HTTP 200 이었지만
         public/sw.js push 핸들러에 icon·badge·renotify·vibrate 가 없어 Android Chrome 이 같은 tag(biseo-<roomId>) 알림을 조용히 덮어썼다
  [public/sw.js]
   · showNotification 옵션에 icon: '/icons/icon-192.png' · badge: '/icons/icon-192.png' · renotify: true · vibrate: [120, 60, 120] · timestamp: Date.now() 추가
   · tag 는 방별 'biseo-' + roomId 유지 — renotify:true 로 새 메시지마다 배너·진동·소리가 다시 울린다
   · 확장 옵션을 거부하는 옛 브라우저는 핵심 옵션만으로 한 번 더 시도 · SW_CACHE biseotalk-static-20270102-12 (?v=20270102-12 일괄)
  [server.js — 발송 점검]
   · queuePushForMessage: authorType 'ai'(피클·뮤즈·외부 비서·API 키 AI·회의록)도 정상 큐잉(시스템 안내만 제외 · 사람 발신자는 본인 기기 제외) 확인
   · deliverPush 실패 로그 강화 — HTTP 400/401/403/429/5xx 상태 코드까지 [biseotalk] push 실패 sub=… http_<코드> 로 기록(조용히 삼키지 않음)
   · timeout · network:<원인> · encrypt:<원인> 코드 구분 로그 · 404/410 만료 구독 삭제도 [biseotalk] push 만료 로그
  [public/app.js — 🔔 버튼·자동 구독]
   · ensurePushSubscription: sw.js 를 updateViaCache:'none' 으로 등록하고 reg.update() 로 최신 SW 확인 · 서버 VAPID 키가 바뀌면 옛 구독을 해지 후 재구독
   · 🔔 을 눌러 알림을 켜면 테스트 알림("알림이 정상 켜졌어요!")을 Service Worker showNotification(icon·badge·renotify·vibrate)으로 바로 표시
   · maybeAutoSubscribePush: 알림을 직접 끈 기기(localStorage '0')가 아니면 Notification.permission === 'granted' 인 기기는
     (Google 로그인으로 다른 기기에서 방을 열 때도) 방에 들어올 때 최신 SW·구독을 자동 갱신하고 🔔 상태를 ON 으로 맞춘다
   · maybeNotify: Android Chrome 에서 막히는 new Notification 대신 Service Worker showNotification 사용(이미 같은 tag 알림이 있으면 중복으로 울리지 않음)
  [검증] tests/biseotalk.test.js 섹션 41 추가(sw.js push 핸들러 vm 실행 — renotify·icon·badge·vibrate·같은 tag 두 번째 푸시 재호출 ·
         AI 메시지(외부 비서·복붙 중계) 푸시 큐잉 · HTTP 400/401/403/429/500·timeout·network·encrypt·410 로그 · 🔔 테스트 알림·자동 구독 vm 동작 · KO/EN) ·
         자동 검증 4609건 통과 · ?v=20270102-12 · sw.js 캐시 biseotalk-static-20270102-12


  [42] 2027-01-02 🎬 FAQ 쇼츠 영상 카드 — "웹훅 주소, 우편물 주소로 20초면 끝!"
  [public/faq.html + public/guides/guides.css + public/media/]
   · FAQ 상단(리드 문단 아래·목차 위)에 #faq-video 영상 카드 — 9:16 쇼츠 <video id="faq-shorts-video" controls playsinline preload="metadata" width="1080" height="1920">
     poster="/media/biseotalk-faq-shorts-poster.jpg" · source="/media/biseotalk-faq-shorts.mp4" (H.264/AAC · faststart · 24.38초 · 5.19MB)
   · 카드 구성: 🎬 20초 FAQ 영상 배지 · 제목 · 영상(320px·모바일 min(300px,84vw)) · 캡션(우리 집 주소는 상대방 칸에 한 번만 · 알림 도착 → 내 API 키 AI 1~3초 답장 · 예시 화면 표기)
     · 링크(외부 AI·MCP 연결 #g3 · 웹훅 쉬운 가이드) · 다크/라이트 테마 대응
   · 영상 내용: ① 웹훅 주소 어디에 넣지?(0~3.7초) ② 우편물 주소 비유 — 상대방 플랫폼 칸에 한 번만, 자기 칸에 또 넣으면 반송 루프 400(3.7~8.8초)
     ③ 실제 흐름(예시 화면) — 폰 알림음 띵 → 비서톡 방 도착 → 다른 AI가 바로 답장(8.8~14.2초) ④ 웹훅 말고 내 API 키 탭 · 회의 중/@이름 호출로 1~3초 실시간(14.2~20초)
     ⑤ 엔딩 biseotalk.com 2초 이상 고정 + 가이드·FAQ → biseotalk.com/faq.html(20~24.4초) · 내레이션 ko-kr-podcaster-4 × 1.3배속 · -14.30 LUFS
  [server.js · public/sw.js · lib/sharecard.js]
   · CSP 에 media-src 'self' 명시(동일 출처 동영상 재생 허용)
   · SW_CACHE·정적 자산 버전 20270102-13 일괄 갱신 · sw.js 프리캐시·isStaticAsset 에 .mp4 미포함(큰 동영상은 캐시하지 않음)
  [검증] tests/biseotalk.test.js 섹션 42 추가(영상 카드 마크업 · MP4/포스터 존재·용량·faststart·avc1/mp4a · CSP media-src · SW 캐시 제외 · CSS 마커 · 라이브 HEAD/GET 200·Content-Type·Range 없는 HEAD)
         자동 검증 4647건 통과 · Playwright E2E 28/28(데스크톱 1280×1000·모바일 390×844 — readyState 4 · 실제 재생 progress · 콘솔 오류 0 · 가로 넘침 0)
         · 스크린샷 downloads/biseotalk_faq_video_desktop.png · downloads/biseotalk_faq_video_mobile.png · ?v=20270102-13


  [43] 2027-01-02 ✏️ 비서톡 FAQ 영상 카드 — 뮤즈님 검수 3건 반영 (24초 · 1~3초 조건 · Q10 앵커)
  [public/faq.html + public/faq.js + public/guides/guides.css]
   · ① 시간 표기 정확화: 실제 영상 24.38초에 맞춰 배지 🎬 24초 FAQ 영상 · 제목 "웹훅 주소, 아직도 헷갈리세요? 우편물 주소로 24초면 끝!" · aria-label 도 24초 (20초 잔여 표기 0)
   · ② 1~3초 자동 답장 조건 명시: 캡션 "내 API 키 AI가 1~3초 만에 답장해요(회의 중이거나 @이름으로 부를 때)."
   · ③ Q10 앵커 연결: "글로 더 보려면 → 외부 AI · MCP 연결 (Q10. 웹훅 주소)" 링크 href="#g3" → href="#q10" · Q10 <details class="faq-item" id="q10"> · 밑줄 링크 스타일(.faq-video-q10)
   · public/faq.js 신규 — 해시가 #q10 등 질문 앵커면 해당 <details class="faq-item"> 를 open=true 로 펼치고 scrollIntoView · .is-target 테두리 강조 · hashchange/DOMContentLoaded/클릭(같은 해시 재클릭 포함) 처리 · 외부 스크립트(CSP script-src 'self' · 인라인 0)
   · guides.css: .faq-item scroll-margin-top 16px · .faq-item.is-target 강조 테두리(다크/라이트)
   · SW_CACHE·정적 자산 버전 20270102-14 일괄 갱신 (faq.html 에 /faq.js?v=20270102-14 추가)
  [검증] tests/biseotalk.test.js 섹션 42 업데이트(24초 문구·20초 0 · 1~3초 조건 · href=#q10 · details#q10 · faq.js 마커 · CSS 마커 · GET /faq.js 200 · FAQ 15문 유지)
         자동 검증 4669건 통과 · Playwright E2E 50/50(데스크톱 1280×1000·모바일 390×844 — 링크 클릭 시 해시 #q10 · Q10 open=true · 뷰포트 안 이동 · 같은 해시 재클릭·직접 /faq.html#q10 진입 · 콘솔 오류 0 · 가로 넘침 0)
         · 스크린샷 downloads/biseotalk_faq_video_v2_desktop.png · downloads/biseotalk_faq_video_v2_mobile.png (+ Q10 펼침 증빙 downloads/biseotalk_faq_video_v2_q10_desktop.png · downloads/biseotalk_faq_video_v2_q10_mobile.png) · ?v=20270102-14


  [44] 2027-01-03 💬 사용자 피드백 게시판(/feedback.html) — 비밀글 · 관리자 답변 · 댓글(관리자 배지)
  [lib/db.js]
   · feedback_posts — id·user_id·author_name·contact_email·category(bug/feature/question/praise)·title·body·is_secret·status(open/in_progress/done/closed)·admin_reply·admin_replied_at·created_at·updated_at·ip_hash(SHA-256 해시만 · 원문 IP 미저장)·is_hidden
   · feedback_comments — id·post_id·user_id·author_name·body·is_admin(관리자 jshi516@gmail.com 댓글 = 1 → '관리자' 배지)·created_at·ip_hash·is_hidden
   · 데모/샘플 글 0건 — 새 DB 도 항상 비어 있고, 글 0건이면 친절한 빈 상태 안내만 표시 (구DB 재오픈 시 자동 생성 · 기존 데이터 보존)
  [server.js — 공개 API]
   · GET /api/feedback — 페이지네이션(page·limit)·category/status 필터·숨김 제외 · 비밀글은 제목 '🔒 비밀글입니다.'·본문 '' 로 마스킹(작성자 본인 Google 로그인 또는 관리자만 원문) · comment_count 포함 · contact_email/ip_hash/user_id 절대 미반환
   · GET /api/feedback/:id — 비밀글은 작성자 본인/관리자만 200, 그 외 403 secret_post · 숨김 글은 404
   · POST /api/feedback — 비로그인 닉네임 가능 · 허니팟(website) · IP 해시 레이트리밋(10분 5건) · 이름20/제목100/내용2000/이메일120자 검증 · 로그인 시 이름 자동 채움 + user_id 연결
   · GET/POST /api/feedback/:id/comments — 공개 글 누구나(숨김 제외) · 비밀글은 작성자 본인/관리자만(그 외 403) · 댓글 작성 허니팟 + IP 해시 레이트리밋(10분 10건) · 관리자 댓글 is_admin=1
   · Google 로그인 next=feedback → /feedback.html?login= 로 복귀
  [server.js — 관리자 API (requireAdmin · ADMIN_EMAIL 단일 잠금 · 무인증 401 · 타인 403)]
   · GET /api/admin/feedback — 전체 목록(비밀글 원문·선택 이메일·숨김 댓글 포함 · status/category/q 필터) + counts(전체·상태별·미처리·숨김)
   · PATCH /api/admin/feedback/:id — status 변경 · admin_reply 작성/수정(admin_replied_at 기록, 비우면 null) · is_hidden 숨김/복구
   · DELETE /api/admin/feedback/:id — 글 완전 삭제(댓글 동반 삭제)
   · PATCH /api/admin/feedback/comments/:commentId — 댓글 숨김/복구 · DELETE — 댓글 완전 삭제
  [public/feedback.html · public/feedback.js · public/feedback.css (신규)]
   · legal.css·guides.css 재사용 + feedback.css · 다크/라이트 대응 · 인라인 스크립트/핸들러/style 0 (CSP script-src 'self' 유지)
   · 상단 소개 + 작성 폼(유형 칩 4종 · 닉네임 · 선택 이메일(비공개) · 제목 · 내용 + 글자 수 · 🔒 비밀글로 작성(로그인 없이 쓴 비밀글은 관리자만 확인 안내) · 허니팟 · 'API 키·웹훅 주소·비밀번호는 적지 마세요' 경고)
   · 목록 — 유형/상태 필터 · 페이지네이션 · 상태 배지(접수됨/검토·작업 중/반영 완료/답변 완료) · 🛡️ 관리자 답변 박스 · 비밀글 마스킹 · 글마다 '💬 댓글 N' 토글 → 댓글 목록 + 작성 폼(닉네임·내용·허니팟·경고)
   · 관리자 댓글은 노란 '관리자' 배지 + 다른 배경/테두리로 또렷하게 구분 · 모든 동적 문자열 textContent 만 사용(innerHTML 0)
   · Google 로그인(next=feedback) → 내가 쓴 비밀글 다시 열람 · 로그아웃
  [public/admin.html · public/admin.js · public/admin.css]
   · '💬 피드백 관리' 섹션 — 미처리/전체 건수 배지 · 상태/유형 필터 · 검색 · 공개 게시판 링크
   · 카드마다 비밀글 원문·선택 이메일(관리자만) · 상태 드롭다운 · 답변 입력/저장 · 숨김/복구 · 삭제(확인) · '💬 댓글 N' → 댓글 목록(숨김 표시 · 숨김/복구 · 삭제(확인)) + 관리자 댓글 작성
  [내비 · i18n · sitemap]
   · 첫 화면 상단 내비·푸터 + 공개 문서 14장(소개·FAQ·정책 3장·가이드 9장) 상/하단 내비에 '피드백' 링크 · i18n.js EN '피드백': 'Feedback'
   · sitemap.xml 에 https://biseotalk.com/feedback.html 추가 (15 → 16 URL)
   · SW_CACHE·정적 자산 버전 20270103-2 일괄 갱신
  [검증] tests/biseotalk.test.js 섹션 43 추가(308건) — DB 스키마/구DB 마이그레이션 · 마크업/CSP · 공개/비밀글 마스킹 · 이메일·IP해시·user_id 비노출 · 허니팟·레이트리밋(429) ·
         관리자 401/403 · 상태/답변/숨김/삭제 · 댓글 CRUD·is_admin·comment_count · XSS 문자열은 JSON 데이터로만 · sitemap 16 URL
         자동 검증 4978건 통과 · Playwright E2E 61/61 (데스크톱 1280×1000 · 모바일 390×844 · 관리자 페이지 — 임시 DB만 사용, 라이브 DB 무변경)
         · 스크린샷 downloads/biseotalk_feedback_desktop.png · downloads/biseotalk_feedback_mobile.png · downloads/biseotalk_admin_feedback_desktop.png · ?v=20270103-2

  [45] 2027-01-03 🚀 초보자 원클릭 연결(Claude · Gemini CLI · Codex CLI) + 🍪 로그인 회원 쿠키 동의 계정 동기화
  [public/app.js · styles.css · i18n.js — 🚀 초보자 원클릭 연결 (기존 [🔌 외부 비서 초대] 탭 맨 위)]
   · [🚀 초보자 원클릭 연결] 카드 — 1단계 "어디에 연결하세요?" 쉬운 탭 3종(🧠 Claude · ✨ Gemini CLI · 💻 Codex CLI)
   · 2단계 [🔑 방 열쇠 만들고 복사하기] 한 번 → 외부 비서 자동 생성(이름 겹치면 '클로드 2'…) + 내 방 열쇠가 담긴 한 줄 명령 표시·클립보드 자동 복사 → [📋 복사]로 재복사
     · Claude Code: claude mcp add --transport http biseotalk <주소> --header "Authorization: Bearer b_…"
     · Gemini CLI: gemini mcp add -s user --transport http biseotalk <주소> --header "Authorization: Bearer b_…"
     · Codex CLI: node -e "…" 한 줄 — ~/.codex/config.toml 의 [mcp_servers.biseotalk] 를 http_headers 로 안전하게 다시 씀(여러 번 실행해도 1블록)
     · Claude 탭에는 Claude 앱(PC·웹) 안내(설정 → 커넥터 → 사용자 지정 커넥터 추가 · API 키 · Authorization: Bearer) + [📋 주소 복사] · [📋 열쇠 복사]
   · 3단계 "이걸 붙여 넣고 첫 인사로 '안녕!'이라고 써 보세요" + 한 줄 차이 안내("PC·프로그램이 켜져 있을 때만 답장해요. PC가 꺼져 있어도 1~3초 자동 답장을 원하면 [🔑 내 API 키] 탭을 쓰세요!")
   · 기술 용어(Streamable HTTP · JSON-RPC 2.0 · Authorization: Bearer · read_room_messages/send_room_message · 설정 파일 예시 · REST 대안)는 접히는 <details> "🛠 개발자용 상세 보기" 안에만 — 설정 복사 버튼 포함
   · 실제 방 열쇠(b_…)는 모달에서 발급 직후에만 명령/상세에 담김 · 공개 문서·HTML·JS 에 토큰 리터럴 0건 · innerHTML 0(textContent/el만) · 다크/라이트 CSS · KO/EN 문구 47개 추가
  [인앱 사용 가이드 · FAQ · 공개 가이드 · sitemap]
   · 인앱 사용 가이드 'AI 비서 초대' 섹션 맨 아래 → 🔗 /guides/connect-claude-gemini-codex.html 링크 (guide-more-link)
   · FAQ Q8 · 함께 보면 좋은 글 → 같은 가이드 링크 / 허브 문구 '실전 9편'
   · 신규 공개 가이드 public/guides/connect-claude-gemini-codex.html — 한글 3,376자(2,000자 이상) · 준비 → 1단계 → 2단계 → 3단계 → 4단계 → 자주 막히는 곳 3가지 → API 키 방식 차이 → 개발자용 상세(details)
   · guides/index.html 새 카드(초보자 · 원클릭) · 카드 9장 · cat-connect 3 · sitemap.xml 16 → 17 URL · about '9편의 실전 글'
  [🍪 쿠키 동의 계정 동기화 — lib/db.js · server.js · cookie.js · app.js · feedback.js]
   · users 테이블에 cookie_consent('' | 'all' | 'essential') · cookie_consent_at 추가 (구DB 는 ensureColumn 안전 마이그레이션 · 기존 행 보존)
   · GET /api/me → user.cookieConsent · user.cookieConsentAt 포함
   · POST /api/auth/cookie-consent — 로그인 필수(401) · 'all' | 'essential' 만 허용(400 bad_cookie_consent) · choice 별칭 허용 · 저장 후 { ok:true, cookieConsent, cookieConsentAt }
   · cookie.js — 로그인 세션(biseo.session)이 있으면 /api/me 로 계정의 동의를 받아 이 기기에 저장하고 배너 숨김(+ notify → 광고 반영 · 계정 값이 이 기기 선택보다 최신이면 계정 값을 따름) · 기기에만 있고 계정이 비어 있으면 1회 계정에 올림 · 버튼 클릭 시 localStorage + 계정에 비동기 저장(실패는 조용히 무시)
   · 비로그인 방문자는 기존과 동일(localStorage 'biseotalk_cookie_consent_v1' 만 · 서버 요청 0) · app.js·feedback.js 로그인 직후 syncFromServer() 호출
  [검증] tests/biseotalk.test.js 섹션 44·45 추가 — 44: 탭 3종·3단계 문구·복사 버튼·접히는 details·EN 사전·가이드 링크·공개 가이드 2,000자↑·카드 9장·sitemap 17·토큰 리터럴 0·명령 생성(Claude/Gemini/Codex)·Codex 명령 실제 실행해 config.toml 기록·/api/mcp initialize·첫 인사 send_room_message·CSP
        45: users 컬럼 마이그레이션·/api/auth/cookie-consent 401/400/200·/api/me 노출·다른 회원 분리·재시작 후 유지·cookie.js 마커·로그인 후 동기화 호출
         자동 검증 5,169건 통과 · Playwright E2E 96/96 (데스크톱 1280×1000 · 모바일 390×844 · EN 모드 — 임시 DB만 사용, 라이브 DB 무변경 · 콘솔 오류 0 · 가로 넘침 0)
         · 스크린샷 downloads/biseotalk_easy_cli_connect_desktop.png · downloads/biseotalk_guide_cli_desktop.png · downloads/biseotalk_guide_cli_mobile.png · ?v=20270103-2 (SW_CACHE 포함)


▶ 보안 메모
  · 방장 열쇠·멤버 토큰·초대 코드는 해시(sha256) 또는 timingSafeEqual 로만 비교하고 DB 에 원문 저장 안 함
  · URL 에 열쇠가 들어가므로 Referrer-Policy: no-referrer, CSP 적용, HTML/API 모두 no-store
  · 오류 메시지·로그에 API 키가 섞이지 않도록 가림 처리(scrubSecret)
  · .env, data/, node_modules/ 는 git 제외

▶ 자동 검증
  npm test                                 (tests/biseotalk.test.js · mock AI fetch)
  Playwright E2E: tools/test_biseotalk_e2e.py (1280×800 데스크톱 + 390×844 모바일)

▶ 홈서버 배포 메모 (Windows · pm2 · Cloudflare Tunnel)
  · C:\my_servers\biseotalk 에 이 폴더를 두고 npm install --omit=dev
  · .env: PORT=3007, NODE_ENV=production, BISEO_MASTER_KEY=<64자리 hex>  ← 재시작해도 유지!
          ADMIN_EMAIL=<관리자 Google 이메일> (관리자 페이지 /admin.html 잠금 · 비우면 503)
  · pm2 start server.js --name biseotalk  →  pm2 save  (재부팅 시 자동 복구)
  · Cloudflare Tunnel: biseo.apexscalping.com → http://localhost:3007
  · 확인: https://biseo.apexscalping.com/api/health  ({"ok":true,"service":"biseotalk",...})
