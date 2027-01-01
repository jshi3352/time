════════════════════════════════════════════════════════════════════
  동네톡 홈서버 (dtalk-server) · 포트 3001
  위치 기반 동네 오픈채팅 · 동네 토크 · 신고/안전장치 · 관리자 · Web Push
════════════════════════════════════════════════════════════════════

이 폴더 하나만 홈서버 PC에 두고 실행하면 https://dtalk.apexscalping.com
( → localhost:3001 ) 에서 동네톡이 실제 다중 사용자로 동작합니다.

■ PC에서 실행하는 3단계 (Windows)

  1) Node.js LTS(18 이상) 설치 — https://nodejs.org
  2) 이 폴더를 홈서버 PC에 복사한 뒤  start.bat  더블클릭
     · 처음 한 번은 필요한 패키지(sql.js, ws, web-push)를 자동 설치합니다.
     · 검은 창에 "동네톡 홈서버가 시작됐어요" 와 함께 관리자 코드가 표시됩니다.
  3) 브라우저에서 열기
     · 앱        : http://localhost:3001/
     · 관리자    : http://localhost:3001/admin.html
     · 외부 도메인: https://dtalk.apexscalping.com  (Cloudflare Tunnel 등으로 localhost:3001 연결)

  ※ 이 검은 창을 닫으면 서버가 멈춥니다. 켜 두면 계속 동작합니다.
  ※ Linux/macOS 에서는  sh start.sh  (또는 npm install 후 node server.js)

■ 원클릭 재시작 · 자동 업데이트 (배치파일)

  · restart_dtalk.bat : pm2 로 켜 둔 동네톡 서버(pm2 이름: dtalk)를 바로 재시작하고 상태를 보여줍니다.
                        (pm2 에 아직 등록 전이면 server.js 로 새로 시작합니다)
  · update_dtalk.bat  : GitHub(jshi3352/time)에서 최신 동네톡 패키지를 내려받아 코드만 덮어쓰고
                        서버를 자동으로 재시작합니다.
                        · data\ 폴더(DB·관리자 코드·암호화 키)와 .env 는 절대 건드리지 않고 그대로 보존합니다.
                        · 인터넷 연결이 필요하고, 다운로드·압축 해제에 Windows PowerShell 을 사용합니다.
                        · pm2 가 없다면 파일만 업데이트되며, start.bat 또는 restart_dtalk.bat 안내가 나옵니다.
  ※ 두 파일 모두 이 폴더(dtalk-server) 안에서 더블클릭으로 실행하세요.

■ 데이터 보관

  · 데이터베이스: data/dongnetalk.sqlite  (SQLite 파일 하나 · sql.js WASM이라 컴파일 불필요)
  · 관리자 코드 : data/admin-code.txt     (최초 실행 시 자동 생성 · 첫 관리자 로그인에 사용)
  · 암호화 키   : data/secret.key         (Google Client Secret 암호화용 · 자동 생성)
  · 백업      : 서버를 끄고 data 폴더를 통째로 복사해 두면 됩니다.

■ 관리자 페이지 들어가기

  · admin.html 을 열면 "운영자 로그인" 화면이 나옵니다.
  · data/admin-code.txt 의 관리자 코드를 입력하면 관리자로 들어갑니다.
    이미 Google 관리자 계정(role=admin · google_sub 있음)이 있으면 운영자 계정을 새로 만들지 않고
    그 Google 관리자 계정으로 로그인합니다(관리자 계정 하나만 유지 · 신규 설치 때만 운영자 계정 생성).
  · 구글 로그인을 설정한 뒤 "관리자 이메일"에 등록한 Google 계정으로 로그인하면
    role=admin 이 자동으로 부여되어 바로 관리자 화면으로 들어옵니다.

■ Google 로그인 설정 (무료)

  1) Google Cloud Console → 사용자 인증 정보 → OAuth 2.0 클라이언트 ID(웹 애플리케이션) 생성
  2) 승인된 리디렉션 URI 에 아래 주소를 그대로 추가
       https://dtalk.apexscalping.com/api/auth/google/callback
       (로컬 테스트용: http://localhost:3001/api/auth/google/callback 도 추가 가능)
  3) 관리자 페이지 → 구글 로그인 탭에서 Client ID · Client Secret · Redirect URI ·
     관리자 이메일을 넣고 [저장하고 바로 반영] 클릭 → 서버 재시작 없이 즉시 적용됩니다.
  4) 구글 로그인을 켠 뒤에는 새 가입이 Google 계정으로만 됩니다.
     (켜기 전에는 시작하기 화면에서 닉네임·사진으로 일반 가입도 가능합니다)

■ 환경 설정 (.env — 선택)

  이 폴더에 .env 파일을 만들어 아래 값을 바꿀 수 있습니다. (.env.example 참고)
    PORT=3001
    ADMIN_EMAILS=you@example.com          # 첫 관리자 이메일(부트스트랩용)
    VAPID_SUBJECT=mailto:you@example.com  # Web Push 발신자
    DATA_DIR=./data
    NOMINATIM_URL=https://nominatim.openstreetmap.org/reverse  # (선택) 전국 GPS 역지오코딩 주소(무료 OpenStreetMap)
    NOMINATIM_SEARCH_URL=https://nominatim.openstreetmap.org/search  # (선택) 전국 지역 검색 주소(비우면 NOMINATIM_URL 의 /reverse → /search 자동)
    TOSS_MTLS_CERT_PATH=C:\my_servers\dtalk\certs\toss.crt   # 토스 사용자 확인(anonKey) mTLS 인증서
    TOSS_MTLS_KEY_PATH=C:\my_servers\dtalk\certs\toss.key    # mTLS 비밀키(서버 로컬에만 보관 · Git 금지)

■ 동작 요약

  · 회원가입/로그인 : Google OAuth 2.0(Authorization Code + PKCE) 또는 (미설정 시) 일반 가입
                      안드로이드 앱(v1.0.3)은 /api/auth/google?client=android → 외부 브라우저 로그인 → dongnetalk://auth?code=...
                      1회용 교환 코드(90초) → GET /api/auth/app-exchange?code=... 로 WebView 세션 쿠키를 받습니다.
                      (웹/PC 로그인은 예전과 동일 · APK 다운로드 GET /download/dongnetalk.apk = v1.0.3)
                      세션은 HttpOnly 쿠키(30일) — 비밀번호를 저장하지 않습니다.
  · 실시간 채팅     : WebSocket /ws — 같은 방의 여러 기기·브라우저가 실시간으로 대화 공유
  · 회원 프로필      : 닉네임(2~12자) · 프로필 사진 · 나이(14~99) · 성별(남/여) · 한 줄 소개(80자·금칙어/사기 패턴 검사) · 관심사 태그
                      회원가입(온보딩)과 내 정보에서 등록·수정한다 (PUT /api/profile · POST /api/auth/local · 토스 anon)
                      사진 초기화(clearPhoto:true 또는 photo:null) → avatar_url NULL · 구글 로그인 사진이 있으면 restoreGooglePhoto:true 로 되돌리기
                      서버 시작 시 google_avatar_url 이 빈 기존 구글 회원은 avatar_url(https) 로 백필 · 아바타/첨부 파일 선택은 누를 때마다 새 input(file-pick-hidden)으로 열어 재선택·취소 후에도 동작
                      구글 로그인 시 ID 토큰에 picture 가 없으면 access_token 으로 userinfo 를 한 번 더 조회해 google_avatar_url 보완
                      방장 표시는 남성=파랑 · 여성=빨강 배지/아바타 링, 미설정은 기존 중립 색상
                      방 성별 필터(전체·남자방·여자방): GET /api/rooms · /api/bootstrap · /api/areas/:key/rooms?gender=M|F
                      방 만들기(POST /api/rooms · POST /api/talks/:id/room)는 로그인한 회원만 가능 (게스트 401 login_required)
  · 동네 토크       : 한 줄 글 · 관심사 태그 · 댓글 · 토크에서 대화방 열기
  · 위치(전국 GPS)   : GPS 좌표는 /api/location/resolve 에서 동네(시·구·동) 매칭과 거리 계산에만 쓰고 저장하지 않음
                        · 먼저 DB areas 에서 1.5km 이내 동네를 찾고, 없으면 OpenStreetMap Nominatim 으로
                          역지오코딩해 새 동네를 areas 에 자동 추가 + '(시·구) 전체 라운지' 자동 생성
                        · 방·토크 좌표는 내부용으로만 저장(소수점 3자리 ~100m)하고, 응답에는 동네 이름과
                          거리 구간(distanceM·distanceBand)만 내려줌 — 화면·응답에 정밀 좌표가 보이지 않음
                        · ?lat=&lng= 로 목록을 조회하면 실제 Haversine 거리 기준 가까운 순 정렬·반경(500m/1km/3km) 필터
                        · 반경을 지정하지 않은 기본 목록은 내 동네(같은 area_key) 방·토크를 항상 보여 주고,
                          15km 이내 인접 동네(옆 구·동) 방·토크도 거리순으로 함께 보여 줍니다(실시간 WebSocket 도 동일).
                        · 초대 링크 ?area=<동네키>&room=<방ID> 로 들어오면 그 방이 있는 동네로 전환해 방을 바로 엽니다.
  · 방 초대하기      : 채팅방 헤더의 초대 버튼(또는 방 메뉴 최상단 「초대하기」)으로 여는 시트
                      · 웹: 카톡·앱으로 공유하기(navigator.share) · 초대 링크 복사 · 현장용 로컬 QR 코드(외부 서버 없이 브라우저에서 생성)
                      · 동네톡 이웃 초대: 같은 생활권(15km)·최근 대화한 이웃 중 기참여자·차단 관계를 뺀 닉네임 검색/초대, 받은 초대 카드·탭 배지·WebSocket 실시간 알림
                      · ?room=<방ID> 로 들어온 링크는 서버가 index.html 의 Open Graph(og:title/og:description/og:url/og:image)를
                        방 이름·동네·참여 인원으로 동적 치환합니다(HTML 이스케이프 · 좌표 미노출 · 없는/삭제된 방은 기본 OG 폴백).
                      · API: GET /api/rooms/:id/invitable-users?q= · POST /api/rooms/:id/invites · GET /api/invites · POST /api/invites/:id/respond
                      · 토스 미니앱 모드에서는 외부 공유·링크 복사·QR 을 숨기고 인앱 이웃 초대만 사용합니다.
  · 지역 검색·주소록 : 지역 둘러보기 시트에서 전국 어디든 동네·역·시·군·구 를 검색하거나,
                      주소록처럼 시·도(17개) → 시·군·구(250개) → 읍·면·동 순서로 골라 이동합니다.
                      · GET  /api/areas/regions  — 정적 주소록(lib/korea-regions.json) · 좌표 미노출
                      · GET  /api/areas/search?q= — DB areas + 주소록 + OpenStreetMap Nominatim search 병합
                        검색 결과는 geo_cache 에 캐시(성공 24시간·실패 5분)하고 외부 호출은 초당 1회 이하로 조절,
                        Nominatim 장애 시에도 DB·주소록 결과만으로 폴백합니다.
                      · POST /api/areas/select    — 고른 지역을 areas 에 upsert(1.5km 이내 매칭·key 중복 방지)
                        응답에는 원시 좌표를 내보내지 않고, 운영(NODE_ENV=production)에서는 더미 방·라운지를 자동 생성하지 않습니다.

  · 안전장치        : 사기·외부 메신저 유도 패턴(텔레그램·라인·선입금·계좌·카톡ID 등)
                      및 관리자 금칙어를 서버에서 차단(메시지·토크·댓글·방 이름/소개·닉네임),
                      신고 시 앞뒤 대화 최대 5건 스냅샷 저장
                      신고 대상: 방 · 채팅 메시지 · 동네 토크 · 토크 댓글 (중복 대기 신고·자기 신고 차단)
                      차단: 상대 메시지·토크·댓글·마지막 메시지·실시간 broadcast 를 내 화면에서 즉시 숨김
                      방장 내보내기: 방에서 멤버 제거 + 재입장·발언 차단
                      커뮤니티 운영원칙: 앱 안 시트 + guidelines.html
  · 토스 미니앱      : 토스 미니앱 빌드(Tos_dtalk · appName=dongnetalk)에서는 공유하기 FAB·Google 로그인 UI·
                      자체 상단 헤더(.topbar)·채팅방 자체 뒤로가기(#room-back)를 숨기고 토스 공통 내비게이션 바를 씁니다.
                      로그인은 사업자 등록 없이 토스 사용자 식별키(anonKey) + mTLS 인증서:
                        미니앱 User.createAnonymousKeyAuthCode() → POST /api/auth/toss/anon
                        → 서버가 mTLS 로 https://apps-in-toss-api.toss.im/.../anon-key/exchange 교환
                        → users.toss_anon_key 로 사용자 구분 · Authorization: Bearer 세션 토큰(다른 출처 WebView 대응)
                      .env 에 TOSS_MTLS_CERT_PATH · TOSS_MTLS_KEY_PATH 를 넣고 재시작하면 켜집니다(providers.tossAnon.enabled).
                      폰트는 외부 CDN 없이 public/fonts 에서 자체 호스팅합니다.
  · 더미(데모) 데이터 : 운영 기본값은 꺼짐 — 새 DB 에서는 방 0·토크 0 으로 시작하고, 기동할 때 더미 방·토크·회원을
                      다시 만들지 않습니다(areas 전국 동네 목록만 유지). 개발·테스트에서만 SEED_DEMO=1 로 시드를 켭니다
                      (NODE_ENV=production 이면 SEED_DEMO=1 이어도 시드하지 않음).
                      기존 DB 에 남은 더미 데이터는 관리자 코드로 POST /api/admin/maintenance/purge-demo 를 호출해
                      data/backup/ 에 SQLite 백업을 남긴 뒤 삭제합니다(실제 회원 데이터·admin-code.txt 보존).
  · 관리자          : 신고 처리(무혐의·메시지 숨김·방 강제 종료·이용 정지) · 채팅방(강제 종료·종료 해제·삭제) · 회원(이용 정지·해제·영구 삭제) ·
                      방 삭제(DELETE /api/admin/rooms/:id)는 deleted_at 소프트 삭제로 목록·앱에서 즉시 사라지고
                      감사 로그 room_deleted · WebSocket room_deleted 로 알리며 복구할 수 없습니다.
                      라운지 공지 · 금칙어 · Google OAuth 키(콘솔 바로가기 링크) · 감사 로그
                      회원 삭제(DELETE /api/admin/users/:id)는 되돌릴 수 없고 자기 자신은 거절합니다.
                      다른 관리자가 남아 있으면(관리자 2명 이상) 관리자 계정도 삭제할 수 있고, 마지막 관리자 계정은
                      400 cannot_delete_last_admin 으로 거절합니다(lib/admin-guard.js).
                      세션·구독·참여·차단·초대·메시지·토크·댓글을 삭제하고, 만든 방은 '탈퇴한 회원'으로 익명화(대화 보존),
                      신고·포인트 원장·결제 기록은 삭제 표식(deleted:…)으로 익명화해 보존합니다.
  · 🎛️ 통합 관리(AppMES): 관리자 페이지 “🎛️ 통합 관리” 탭 — mes_apps(SQLite) + lib/mes.js
                      · GET /api/admin/mes/overview → apps(운영 메타데이터) · services(허용 목록 홈서버 7곳 실시간 HTTP 점검, 4초 제한) ·
                        github(jshi3352/time 최근 커밋 5건 · 실패 시 안내 문구) · channels(운영 채널 5곳 고정 목록) ·
                        biseotalk(💬 비서톡 공개 https://biseotalk.com/api/health — 상태·버전·rooms·messages·pushEnabled·uptimeSec 만 화이트리스트 정규화 · 20초 성공 캐시 · 4초 제한 · 실패해도 안전한 JSON)
                      · POST /api/admin/mes/apps · PUT · DELETE /api/admin/mes/apps/:id — 모두 requireAdmin(비로그인 401 · 비관리자 403)
                      · mes_apps 는 테이블이 비어 있을 때만 2026-12-30 기준 실제 확인값 6개 + 2027-01-02 비서톡(1개)을 시드하고, 수정·추가·삭제는 재기동해도 유지
                      · 기존 6개 앱이 있는 DB 에는 migrateBiseoAppOnce() 가 비서톡 행을 설정 플래그 'mes_biseo_seed_done' 로 한 번만 맨 뒤에 추가(기존 행·수정값 불변 · 관리자가 지우면 다시 넣지 않음)
                      · 비서톡 관리자 인증·토큰은 dtalk-server 가 다루지 않음(비서톡 관리자 잠금은 비서톡 서버가 그대로 검사 · 링크만 제공)
                      · “🔑 AI API 키 발급 바로가기” 카드 — Gemini(aistudio.google.com/apikey) · OpenAI(platform.openai.com/api-keys) · Claude(console.anthropic.com/settings/keys) 공식 발급 링크 3곳(새 탭 · noopener noreferrer)
                      · 서비스 점검 URL 은 lib/mes.js 의 하드코딩 허용 목록만 사용(요청 쿼리·앱 service_url 은 점검 대상이 아님 — SSRF 방지)
  · 채팅방 사진·파일  : 말풍선 왼쪽 📎 첨부 버튼 → 사진 보내기 / 파일 보내기 (최대 사진 10MB · 파일 15MB)
                      · 사진(jpg·jpeg·png·webp·gif)은 채팅방에 썸네일로 보이고 누르면 크게 보기(라이트박스 · 저장/닫기)
                      · 문서(pdf·txt·csv·zip·hwp·hwpx·doc·docx·xls·xlsx·ppt·pptx)는 파일 카드(이름·용량·다운로드)
                      · 그 외 확장자(exe·bat·sh·js·html·svg·apk 등)는 400 unsupported_file_type 으로 거절, 용량 초과 413 file_too_large
                      · 저장: data/uploads/<roomId>/<uuid>.<ext> (deploy-zip 의 data 보존 대상) · 방 삭제 시 폴더 통째로 정리
                      · POST /api/rooms/:id/upload (로그인 + 참여자, JSON { fileName, data(base64), body? }) → msg_type image|file · WebSocket 브로드캐스트
                      · GET /api/uploads/:roomId/:fileName (로그인 + 참여자) — 사진 inline(private, max-age=86400) · 문서 attachment · X-Content-Type-Options: nosniff
                      · 경로 탈출 차단: 서버가 만든 uuid.ext 파일명만 허용 · 방 목록/내 채팅 미리보기는 '사진을 보냈어요' · '📎 파일명'
  · 이모티콘(스티커) : 말풍선 입력창 옆 😊 버튼 → 인사 · 웃음 · 공감 · 생활 4개 분류(최근 사용 포함) 트레이
                      · 이모티콘을 누르면 msg_type='emoticon' 메시지로 바로 전송(크게 60px + 짧은 문구 라벨)
                      · 서버 허용 목록 lib/emoticons.js 의 id 만 신뢰하고, 직접 emoji·label 은 단일 이모지(≤16자)·짧은 문구(≤20자)만 허용
                      · POST /api/rooms/:id/messages { type:'emoticon', emoticonId:'hello' } · 잘못된 요청은 400 invalid_emoticon · 미리보기 '😊 안녕하세요!'
  · 답장 푸시 알림  : Web Push(VAPID 자동 생성) — 앱을 닫아 둔 기기에도 답장 알림
                      방별 알림 끄기 지원 (내 정보 → 답장·댓글 알림)

■ 자주 묻는 문제

  · "node 를 찾을 수 없습니다" → Node.js 를 설치하고 start.bat 을 다시 실행하세요.
  · 포트가 이미 쓰이고 있어요 → .env 에 PORT=3002 처럼 다른 포트를 적으세요.
  · 관리자 코드를 잃어버렸어요 → data/admin-code.txt 파일을 열어 보세요.
  · 여러 기기에서 접속 → 같은 도메인(또는 PC의 IP:3001)으로 접속하면 같은 동네 방을 공유합니다.
                        외부 공개는 Cloudflare Tunnel 로 https://dtalk.apexscalping.com →
                        http://localhost:3001 을 연결하면 됩니다.
  · 업데이트 후 화면이 예전 모습 → 정적 파일은 캐시를 거치지 않고 항상 새로 받아오므로
                        한 번 새로고침하면 바로 새 버전이 뜹니다. 그래도 예전이면 Ctrl+F5 한 번.
                        (새 버전을 낼 때는 index.html·admin.html 의 ?v= 버전과 sw.js 의 CACHE 이름을 올리세요.)
