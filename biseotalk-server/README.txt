비서톡 (BiseoTalk) v2.0.0 — 1·2·3순위 업그레이드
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
  · pm2 start server.js --name biseotalk  →  pm2 save  (재부팅 시 자동 복구)
  · Cloudflare Tunnel: biseo.apexscalping.com → http://localhost:3007
  · 확인: https://biseo.apexscalping.com/api/health  ({"ok":true,"service":"biseotalk",...})
