# 동네톡 · 토스 미니앱 심사 대비 점검·보완 노트 (2026-12-22)

> 대상: `time-repo/dtalk-server/` (홈서버 3001 · `https://dtalk.apexscalping.com`)
> 범위: 이번 작업은 **로컬 코드 보완·검증만** 수행. 라이브 서버 배포(`C:\my_servers\dtalk`)·`git push`·앱인토스 콘솔은 건드리지 않음.

## 1. 토스 오픈채팅(UGC) 심사 체크리스트별 상태

| # | 항목 | 상태 | 근거·위치 |
|---|---|---|---|
| 1 | **신고** — 방·채팅 메시지·동네 토크·토크 댓글 | **보완 완료** | `POST /api/reports` 가 `roomId` / `messageId` / `talkId` / `talkCommentId` 모두 처리. 신고 시 앞뒤 최대 5건 스냅샷(`buildReportSnapshot`, `buildTalkCommentSnapshot`), 자기 신고 400, 같은 대상 대기 신고 중복 409. |
| 2 | **신고 UI** — 모든 UGC 에서 진입 | **보완 완료** | 메시지 `⋯` → 신고/차단(기존) · 토크 상세 `⋯`(`#talk-detail-more`) → 토크 신고·작성자 차단·내 토크 삭제 · 댓글 `⋯`(`.talk-comment-more`) → 댓글 신고·차단·삭제. 관리 시트 `#sheet-talk-actions`, 신고 시트 `#sheet-report` 재사용. |
| 3 | **차단** — 내 화면에서 즉시 숨김 | **보완 완료** | 서버: `hiddenAuthorSet()` 로 토크 목록·토크 상세·댓글·방 메시지·방 마지막 메시지·bootstrap·WebSocket broadcast(`message`, `room_activity`, `talk_created`, `talk_comment`)에서 차단한 사람의 콘텐츠를 제외. 프론트: `visibleTalks()` / `visibleTalkComments()` / `visibleMessages()`. 차단 해제 시 `DELETE /api/blocks/:uid` 호출 누락도 수정. |
| 4 | **관리자 제재** | **보완 완료** | 신고 처리: `hide_message` 가 대상 종류에 따라 메시지/토크(`hidden_at`)/댓글(`hidden_at`)을 숨김(`hide_talk`·`hide_talk_comment` 액션도 허용), `close_room`, `suspend_user`, `dismiss`, 재처리(reopen). 처리 결과를 신고자에게 `report_resolved` WebSocket + `GET /api/reports/mine` 으로 반영. 관리자 페이지 카드 버튼이 대상별 "토크 숨김/댓글 숨김/메시지 숨김"으로 표시. |
| 5 | **금칙어·스팸·외부 링크 필터** | **보완 완료** | 기존 메시지·토크·댓글 검사에 더해 **방 이름·소개**(`POST /api/rooms`), **닉네임**(`localSignup`, `PUT /api/profile`)에도 `checkText()` 적용. `SCAM_PATTERNS` 에 텔레그램·카톡·선입금·계좌·조건·외부 메신저 유도·외부 링크(`http(s)://`, `www.`, `bit.ly`) 포함. |
| 6 | **커뮤니티 가이드라인 / 안전 문구** | **보완 완료** | 앱 안 운영원칙 시트(`#sheet-guidelines`, 가입 시트·내 정보에서 열림) + 공개 페이지 `/guidelines.html`(콘솔 정책 URL 제출용, 외부 링크 0개). 프로토타입 문구("이 프로토타입에서는…", "localStorage에만 저장…") 정리. |
| 7 | **외부 링크·유도 버튼 숨김 (토스 모드)** | **보완 완료** | `html.toss-mini` 클래스: 🔗 공유하기 FAB(`#fab-share`) 숨김, Google 로그인 카드·가입 영역·시트(`#profile-google-card`, `#welcome-google-box`, `#sheet-google`) 숨김. `shareInvite()` 는 토스 모드에서 `shareInToss()` 훅만 동작(외부 URL·클립보드·navigator.share 미사용). Pretendard CDN 제거 → `public/fonts/` 셀프 호스팅(외부 도메인 요청 0건, E2E 확인). `index.html` 에 외부 `<a href="http…">` 없음. |
| 8 | **로그인 정책 (토스 사용자 식별)** | **부분 — 스캐폴드 준비** | 토스 모드에서 자체 닉네임 가입 버튼(`#btn-welcome-done`)을 숨기고 "토스 사용자 확인으로 계속하기"(`#welcome-toss-btn`)만 노출. DB `users.toss_anon_key`·`publicUser.provider`·`GET /api/auth/providers.tossAnon`·`POST /api/auth/toss/anon` 자리 준비. **mTLS 교환은 공수달력 패턴 확정 후 이식 필요(아래 3절).** |
| 9 | **신고자 결과 통지** | **보완 완료** | 관리자 처리/되돌리기 시 신고자에게 `report_resolved` / `report_reopened` WebSocket 전송, 프론트가 내 정보 신고 내역을 즉시 갱신 + 토스트. |
| 10 | **개인정보 — 감사 로그 비노출** | **보완 완료** | 일반 회원 `GET /api/bootstrap` 의 `moderation.log` 에 전체 `audit_logs`(다른 사람 신고·차단·푸시 이력)가 내려가던 것을 빈 배열로 수정. |
| 11 | **방장 내보내기(강퇴)** | **보완 완료** | 강퇴 시 `room_kicks` 기록 + `room_members` 제거, 재입장 `403 kicked_from_room`, 발언 403. |
| 12 | **내 글 삭제** | **보완 완료** | `DELETE /api/talks/:id`, `DELETE /api/talks/:id/comments/:cid` (본인만, 403) + UI 삭제 메뉴. |
| 13 | **토스 미니앱 패키징·화면 규칙** | **추가 필요 (다음 단계)** | 앱인토스 web-framework 패키징, 번들 `eval`/`new Function` 검사, 토스 공통 내비게이션 바(`withBackButton`/`withTitle`) 적용 시 자체 상단 헤더·뒤로가기 중복 제거, 서버 API 도메인 호출 정책 확인. |
| 14 | **이미지 UGC·계정 탈퇴 등** | **추가 검토** | 메시지 사진은 신고 스냅샷에 "사진"으로 기록되고 숨김 시 함께 숨겨짐(관리자 미리보기는 아직 없음). 계정 탈퇴/데이터 삭제 요청 경로는 아직 없음 — 필요 시 "내 정보"에 추가. |

## 2. 수정 파일·핵심 변경

- `server.js`
  - 스키마/마이그레이션: `users.toss_anon_key`(+유니크 인덱스), `reports.target_type` / `talk_id` / `talk_comment_id` (기존 DB 행은 저장된 대상으로 자동 채움 — **구 DB 기동 확인 완료**).
  - 신고 API 대상 확장·스냅샷·자기신고/중복 차단, `GET /api/talks`·상세·댓글의 숨김/차단/정지 필터링, `hiddenAuthorSet()`, WS broadcast 필터, `report_resolved`/`talk_hidden`/`talk_comment_hidden` 이벤트, 토크·댓글 삭제 API, 강퇴 멤버 제거, `checkText` 확장, Toss auth 스캐폴드, `.woff2` MIME.
- `public/app.js`
  - 토스 모드 감지(`IS_TOSS_MINIAPP` → `html.toss-mini`), Google UI 숨김·토스 사용자 확인 버튼(`finishWelcomeToss`/`tossAnonCode`), 공유 가드 유지, 토크·댓글 관리 시트·신고 일반화(`reportTarget`), `blockUser()`·해제 API 호출, 가시성 필터, 새 WS 이벤트 처리.
- `public/index.html` / `public/styles.css`
  - 운영원칙 시트, 토크/댓글 관리 시트, 토스 참여 박스, 문구 정리, 토스 모드 숨김 CSS, 셀프호스팅 폰트 링크(`fonts/pretendard.css?v=1.3.9`), 버전 쿼리 `?v=20261222-1`.
- `public/admin.js` / `public/admin.html`
  - 신고 카드 대상별 "토크/댓글/메시지 숨김" 버튼·상태 표시, 숨김 안내 문구, 폰트·버전 쿼리.
- `public/sw.js` — CACHE `dongnetalk-v12`, 운영원칙·폰트 프리캐시 추가.
- `public/fonts/pretendard.css`, `PretendardVariable.woff2`, `LICENSE-Pretendard.txt` — Pretendard v1.3.9 Variable 셀프 호스팅(OFL).
- `public/guidelines.html` — 공개 커뮤니티 운영원칙 페이지(외부 링크 없음).
- `README.txt` — 기능·버전 안내 갱신.
- (테스트, 저장소 루트 `tools/`) `test_dtalk_toss_safety_api.py`, `test_dtalk_toss_e2e.py` 추가 · `test_dtalk_share_e2e.py` 토스 모드 기대값(공유 FAB 숨김) 갱신.

## 3. 토스 사용자 식별(anonKey) + mTLS 설계 메모 (공수달력 패턴 확정 후 이식)

공수달력 쪽 `time-repo/gongsu-server/lib/auth.js` 에 이미 자리 잡힌 패턴(2026-12-22 확인):

- 미니앱: `User.createAnonymousKeyAuthCode()` → `{ code }` (**300초·1회용**, SDK 3.6.0+)
- 서버(예정): mTLS 인증서로
  `POST https://apps-in-toss-api.toss.im/api-partner/v1/apps-in-toss/users/anon-key/exchange`
  body `{ code }` → `{ resultType: 'SUCCESS', success: { anonKey } }`
  오류: HTTP 200 + `resultType FAIL` — `errorCode 4011`(코드 만료·무효) / `4095`(요청 한도 초과)
- 환경변수: `TOSS_MTLS_CERT_PATH`, `TOSS_MTLS_KEY_PATH` (선택 `TOSS_API_BASE`)
- 저장: `users.toss_anon_key` (UNIQUE) — **이미 dtalk DB·마이그레이션 준비됨**

dtalk 에 준비해 둔 최소 인터페이스(충돌 없음, 현재 비활성):

- `GET /api/auth/providers` →
  `toss: { enabled: false }`, `tossAnon: { enabled: false, configured: false, guide, env: ['TOSS_MTLS_CERT_PATH','TOSS_MTLS_KEY_PATH'] }`
- `POST /api/auth/toss/anon` body `{ code, nickname?, photo?, tags?, areaKey? }`
  → 현재 `503 { error: 'toss_login_not_configured', guide, env }`
  → 연결 후: `code` 교환 → `upsertTossAnonUser(anonKey, b)` → 세션 쿠키 발급 → `{ ok: true, user, needsProfile }`
- `server.js` 의 `exchangeTossAnonKey(code)` 스텁만 gongsu-server 구현으로 교체하면 됨. `upsertTossAnonUser()` 는 이미 작성됨(`toss_anon_key` 로 사용자 upsert, 닉네임·사진·태그·동네 저장, `onboarded_at` 처리).
- 프론트 `tossAnonCode()` 는 `window.AppsInToss.getAnonymousKeyAuthCode()` / `createAnonymousKeyAuthCode()` / `window.__TOSS_AUTH__` 를 순서대로 찾아 `{ code }` 를 받아 POST 한다. (테스트용 `window.__TOSS_ANON_CODE__` 허용)
- Toss 로그인(사업자 등록 필요 · `appLogin`)은 이번 범위 밖 — anonKey 로 참여자 식별, 같은 DB 에 `toss_anon_key` 컬럼만 추가하는 구조(웹·안드로이드는 기존 Google/로컬 유지).

## 4. 검증 결과 (2026-12-22, 로컬 127.0.0.1:3001 새 DB)

- 기존 API 스모크 `tools/test_dtalk_api.py` — 112/112 PASS
- 신규 안전장치 API `tools/test_dtalk_toss_safety_api.py` — 77/77 PASS (신고 4종·차단·관리자 제재·강퇴·삭제·토스 스캐폴드·정적 페이지)
- 기존 Playwright E2E `tools/test_dtalk_e2e.py` (390×844) — 73/73 PASS, 콘솔 에러 0
- 기존 플로팅/공유 E2E `tools/test_dtalk_share_e2e.py` — 39/39 PASS (토스 모드: 공유 FAB 숨김으로 갱신)
- 신규 Playwright E2E `tools/test_dtalk_toss_e2e.py` (390×844) — 39/39 PASS, 콘솔 에러 0 · 실패 요청 0 · 외부 도메인 요청 0
- WebSocket 필터 임시 검증 — 차단 후 메시지·토크 broadcast 미수신, `report_resolved`·`talk_hidden` 수신 확인 (10/10 PASS)
- 구(舊) DB 마이그레이션 — 2026-12-21 백업 DB 로 기동·마이그레이션 확인
- zip 패키지(`dtalk-homeserver-3001.zip`) 압축 해제 스모크 — 9/9 PASS (기동·시드·토스 503 안내·셀프폰트 MIME·guidelines.html)
- 콘솔 에러 0 · 실패한 요청 0 (E2E 전체)

## 5. 다음 단계 (공수달력 완료 후)

1. `gongsu-server/lib/auth.js` 확정 패턴을 `dtalk-server/server.js` `exchangeTossAnonKey()` 에 이식, `tossAnonConfigured()`/`providers.tossAnon.enabled` 활성화. 홈서버 `.env` 에 `TOSS_MTLS_CERT_PATH`·`TOSS_MTLS_KEY_PATH`(예: `C:\my_servers\dtalk\certs\`) 설정.
2. 토스 미니앱 패키징: 앱인토스 `@apps-in-toss/web-framework` 등록, `window.__TOSS_MINIAPP__ = true`(또는 SDK 브리지) 노출, 번들에 `eval`/`new Function` 없는지 확인, 토스 공통 내비게이션 바 적용 시 상단 헤더/뒤로가기 중복 정리, 서버 API 주소(`https://dtalk.apexscalping.com`) 호출 권한 확인.
3. `dtalk-homeserver-3001.zip` 을 홈서버 `C:\my_servers\dtalk` 에 덮어쓰고 `pm2 restart dtalk` → `/guidelines.html` 공개 확인 → 콘솔에 커뮤니티 운영원칙 URL 로 등록 → 심사 제출.

## 6. 후속 작업 완료 (2026-12-22 · 토스 미니앱 신규 등록·심사 제출)

- **더미 데이터 초기화**: 운영 기본 `SEED_DEMO` 꺼짐(코드: `DEMO_SEED = SEED_DEMO=1 && NODE_ENV≠production`).
  `seedDatabase()`·`ensureLoungeForArea()` 자동 생성을 운영에서 중단(전국 동네 `areas` 만 유지).
  기존 DB 정리는 `POST /api/admin/maintenance/purge-demo { code: 관리자코드 }` → `data/backup/dongnetalk-before-purge-*.sqlite` 백업 후
  데모 방·메시지·토크·댓글·더미 회원 삭제(실제 회원·admin_code·설정 보존). 재기동 후에도 방 0·토크 0 유지.
  빈 상태 UI: `#room-empty`("아직 열린 방이 없어요") · `#talk-empty`("아직 동네 토크가 없어요") · 더미 광역 라운지 카드 숨김 · 통계 0명.
- **anonKey + mTLS 이식**: `gongsu-server/lib/auth.js` 패턴을 `exchangeTossAnonKey(code)` 로 이식
  (`TOSS_API_BASE`/`TOSS_MTLS_CERT_PATH`/`TOSS_MTLS_KEY_PATH`, 로컬 모의 서버 `http://127.0.0.1` 허용).
  4011→`401 toss_anon_code_invalid`, 4095→`429 toss_anon_rate_limited`, 성공 시 `users.toss_anon_key` upsert + 세션 토큰 반환.
  `/api/auth/providers` 의 `tossAnon.enabled/configured` 가 mTLS 인증서 유무에 따라 켜진다.
- **토스 WebView 대응**: 다른 출처(apps-in-toss:// 등)에서는 `https://dtalk.apexscalping.com` 절대 주소 + `Authorization: Bearer <세션토큰>`(localStorage)
  · WebSocket `/ws?token=` · CORS(preflight `Authorization`) 허용 출처 = 같은 출처 + `*.toss.im` + `null` + `CORS_ORIGINS`.
  웹은 기존 쿠키(SameSite=Lax, HttpOnly) 세션 그대로.
- **토스 미니앱 패키징**: `time-repo/Tos_dtalk/` (appName `dongnetalk`, SDK 3.13.0, `navigationBar: {withBackButton, withTitle}`).
  - **내비게이션 바 중복 제거**: `html.toss-mini .topbar{display:none}` · `html.toss-mini #room-back{display:none}` ·
    `graniteEvent.backEvent` → `window.__dtalkHandleBack()`(열린 시트 → 채팅방 순으로 닫고, 없으면 `closeView()`).
  - 클라이언트: `User.createAnonymousKeyAuthCode()` → `POST /api/auth/toss/anon` → 닉네임 입력·수정(내 정보).
    토스 모드에서 공유 FAB·Google 로그인·자체 상단 헤더·자체 뒤로가기 숨김, 외부 링크 0·외부 CDN 0·`eval`/`new Function` 0.
- **검증**: `tools/test_dtalk_empty_anon_e2e.py` 68/68 PASS (빈 DB·anonKey·Bearer·WS·CORS·번들·purge) ·
  기존 `test_dtalk_api.py` 112/112 · `test_dtalk_toss_safety_api.py` 77/77 · E2E 73/73 · share 39/39 · toss 39/39 (모두 SEED_DEMO=1 테스트 모드).
