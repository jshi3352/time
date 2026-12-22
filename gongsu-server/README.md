# gongsu-server — 공수달력 팀 서버 (홈서버 · 포트 3005)

공수달력 앱의 **팀 관리 홈서버 확장 5종**을 제공하는 Node.js 서버입니다.

`https://gongsu.apexscalping.com` → Cloudflare Tunnel → `http://localhost:3005` → Windows 홈서버 `C:\my_servers\gongsu` (pm2 앱 이름 `gongsu`)

1. **팀원 실시간 공수 공유 · 출역 승인** — 팀 생성(6자리 초대 코드) · 팀 참여 · 팀원/관리자 역할 · 출역 제출 → 승인/반려(사유) → 팀 집계·달력 동기화(중복 저장 방지)
2. **원청 미수금 · 현장별 손익** — 현장(원청·계약/청구 금액) · 부분 입금 · 기타 경비 · 노무비 자동 집계(승인 출역) · 미수금 잔액 · 현장별 손익/이익률 (관리자 전용)
3. **팀원 서류함(승인 기반 열람)** — 내 서류함 보관/교체/삭제(이미지·PDF) · 팀별 `공유 승인`/`공유 해제` → **해제 즉시 열람 차단** · 열람 로그
4. **노무비 명세서 원클릭 생성** — 팀·기간(월/사용자 지정)·현장 선택 · 승인 공수 기준 팀원별 출역일·총공수·단가·노임·식대/경비·세전합계·원천징수/공제(공수달력 세율 연계)·실수령액 · 인쇄/PDF 화면 + CSV(UTF-8 BOM)
5. **현장 공지 · 출근지 · 도면 공유방 + 실시간 채팅 · 쪽지함** — 공지(제목·본문·출근지 주소·지도 링크·집합 시간·현장 연결) · 도면/파일 첨부(DWG·DXF·PDF·이미지·HWP·DOCX…) · WebSocket 팀/현장 채팅 · 1:1 쪽지(DB 누적·읽음 표시)

---

## 구성

```
gongsu-server/
├─ server.js              # HTTP 라우터 · 정적 파일(public/) · WebSocket 업그레이드 · 기동
├─ lib/
│  ├─ util.js             # ApiError · JSON · 본문 읽기 · 날짜/검증 도우미
│  ├─ db.js               # sql.js(WASM SQLite) → data/gongsu.sqlite · 스키마 · 쿼리/트랜잭션
│  ├─ auth.js             # 세션(Bearer) · 토스 로그인(mTLS) · Google OAuth · 개발 로그인(개발 전용)
│  ├─ teams.js            # 팀 · 초대 코드 · 역할 · 출역 제출/승인/반려/동기화
│  ├─ finance.js          # 현장 · 입금 · 경비 · 미수금/손익 계산
│  ├─ docs.js             # 서류함(비공개 저장 · 승인 기반 열람 · 열람 로그)
│  ├─ payroll.js          # 노무비 명세서 집계 · 세금 4종 · CSV
│  └─ board.js            # 공지 · 첨부 · 채팅 · 쪽지 · WebSocket 허브
├─ public/index.html      # 공수달력 웹앱(Tos_gongsudiary/index.html v1.4.0 과 같은 파일)
├─ test/*.test.js         # 자동 테스트 49건 (node --test)
├─ data/                  # (git 제외) gongsu.sqlite — 시작 시 빈 DB, 샘플 데이터 없음
├─ private_uploads/       # (git 제외) 서류함·공지 첨부 원본 — public 밖, 인증된 API 로만 제공
├─ .env.example           # 환경변수 예시
└─ README.md
```

## 실행

```bat
cd C:\my_servers\gongsu
npm install --omit=dev
pm2 start server.js --name gongsu
pm2 save
```

- 포트: 기본 `3005` (`PORT` 환경변수로 변경) · 상태 확인: `curl http://localhost:3005/health`
- Node.js 18 이상 · 외부 의존성은 `sql.js` 와 `ws` 두 개뿐
- `start.bat`(Windows) / `start.sh`(Linux·macOS) 로도 바로 실행할 수 있습니다.

### Cloudflare Tunnel

기존 터널에 Public Hostname 하나를 추가합니다: `gongsu.apexscalping.com` → HTTP → `localhost:3005`.
(아직 등록되지 않았다면 외부 주소는 404/미연결이고, 서버 자체는 `http://localhost:3005` 에서 정상 동작합니다.)

## 로그인 구조

별도 회원가입(아이디/비밀번호) 없이 **같은 `users` 테이블**에 두 식별자 컬럼을 분리해 통합합니다.

| 컬럼 | 로그인 수단 | 사용처 |
|---|---|---|
| `toss_user_key` | 토스 로그인 (앱인토스 `appLogin` → 인가 코드 → 서버 토큰 교환 · 사업자 등록 필요) | 토스 미니앱 |
| `toss_anon_key` | 토스 사용자 식별키 anonKey (`User.createAnonymousKeyAuthCode()` → mTLS 교환 · 사업자 등록 없이 가능) | 토스 미니앱 |
| `google_sub` | Google OAuth 2.0 (Authorization Code + PKCE) | 웹·안드로이드 |
| `dev_id` | 개발·테스트 로그인 (`AUTH_DEV_MODE=1` + `NODE_ENV !== 'production'` 일 때만) | 테스트 전용 |

- 로그인 성공 시 불투명한 세션 토큰(30일)을 JSON 으로 돌려주고, 앱은 `Authorization: Bearer <token>` 로 호출합니다. 세션은 `sessions` 테이블에 SHA-256 해시로 저장됩니다.
- 같은 이메일의 기존 계정에 다른 로그인 수단을 연결할 수 있습니다.
- `/api/auth/config` 가 `{ providers: { toss: {configured, env, guide}, tossAnonKey: {...}, google: {...} }, devMode }` 를 알려 주므로, 키가 없으면 앱 화면에 설정 안내만 표시됩니다.
- 표시 이름(닉네임)은 `PATCH /api/auth/me { name }` (1~20자)로 언제든 바꿀 수 있습니다. anonKey 최초 로그인은 이름이 비어(`needsName: true`) 앱에서 닉네임을 입력받습니다.

### 토스 사용자 식별키(anonKey) 로그인 — 토스 미니앱(사업자 등록 없이)

토스 로그인(사업자 등록 필요)과 별개로, 미니앱별 사용자 식별키만으로 사용자를 구분하는 방식입니다. 사용자 동의·개인정보 수집이 없고 mTLS 인증서만 있으면 됩니다.

1. 앱(토스 미니앱 · SDK 3.6.0+)이 `User.createAnonymousKeyAuthCode()` → `{ code, expiresIn }` (300초·1회용)를 받아 `POST /api/auth/toss/anon { code }` 로 보냅니다.
2. 서버가 mTLS 로 `POST https://apps-in-toss-api.toss.im/api-partner/v1/apps-in-toss/users/anon-key/exchange { code }` 를 호출해 `{ resultType: 'SUCCESS', success: { anonKey } }` 를 받고, `users.toss_anon_key` 에 매핑합니다.
3. 오류 응답(HTTP 200 + `resultType: FAIL`): `4011` → `401 toss_anon_code_invalid`(만료·이미 사용), `4095` → `429 toss_anon_rate_limited`(요청 한도 초과, 분당 3,000회). 서버는 클라이언트가 보낸 anonKey 를 신뢰하지 않습니다.
4. 인증서가 없으면 `503 toss_login_not_configured` 와 함께 `.env` 안내를 돌려줍니다. 토스 미니앱 빌드에서는 Google 로그인 버튼과 키 미설정 경고줄을 숨깁니다(웹·안드로이드 빌드는 Google 로그인 유지).

### 토스 로그인 (mTLS 서버 인증 · 사업자 등록 필요)

1. 앱인토스 콘솔에서 발급받은 **mTLS 인증서(.crt)·비밀키(.key)** 를 홈서버에 둡니다 (예: `C:\my_servers\gongsu\certs\`).
2. `.env` 에 경로를 넣고 재시작:
   ```
   TOSS_MTLS_CERT_PATH=C:\my_servers\gongsu\certs\toss.crt
   TOSS_MTLS_KEY_PATH=C:\my_servers\gongsu\certs\toss.key
   ```
3. 앱(토스 미니앱)이 `TossAuth.login()` → `authorizationCode`/`referrer` 를 `POST /api/auth/toss` 로 보내면 서버가
   `POST https://apps-in-toss-api.toss.im/api-partner/v1/apps-in-toss/user/oauth2/generate-token` → `GET …/login-me` 로
   `userKey` 를 받아 `users.toss_user_key` 에 저장합니다.
4. 인증서가 없으면 `/api/auth/toss` 는 `503 toss_login_not_configured` 와 함께 위 안내를 돌려줍니다.

### Google 로그인

1. Google Cloud Console → **OAuth 2.0 클라이언트 ID(웹 애플리케이션)** 생성
2. 승인된 리디렉션 URI 에 추가: `https://gongsu.apexscalping.com/api/auth/google/callback`
3. `.env`:
   ```
   GOOGLE_CLIENT_ID=xxxx.apps.googleusercontent.com
   GOOGLE_CLIENT_SECRET=xxxx
   GOOGLE_REDIRECT_URI=https://gongsu.apexscalping.com/api/auth/google/callback
   ```
4. 앱에서 `GET /api/auth/google/start?redirect_uri=<앱 주소>` → Google 동의 → 콜백 → `#gs_token=<세션 토큰>` 이 붙은 앱 주소로 돌아옵니다.

### 개발·테스트 로그인 (운영에서 절대 켜지 마세요)

- `AUTH_DEV_MODE=1` 이고 `NODE_ENV !== 'production'` 일 때만 `POST /api/auth/dev` 가 열립니다.
- 기본값은 꺼짐이며, `NODE_ENV=production` 이면 `AUTH_DEV_MODE=1` 이어도 403 `dev_login_disabled` 입니다.
- 운영 홈서버 `.env` 에는 `AUTH_DEV_MODE` 를 넣지 마세요.

## 서류함 보안

- 파일은 **`private_uploads/docs/<userId>/`** (public 밖)에 저장하고, 정적 경로로는 절대 서빙하지 않습니다 (`/private_uploads/...` → 404).
- 다운로드/열람은 `GET /api/documents/:id/file` 로만 가능하며 서버가 다음을 검증합니다.
  - 소유자(본인) → 허용
  - 이 서류를 **`공유 승인(active)` 한 팀의 `관리자(admin)`** → 허용 + `doc_view_logs` 기록
  - 같은 팀의 일반 팀원 → **403 `team_member_cannot_view`**
  - 다른 팀 관리자 · 승인 전 → **403 `not_shared_to_team`**
  - 공유 해제(철회) 후 → **403 `share_revoked`** (즉시 차단)
- 열람 로그는 소유자만 `GET /api/documents/:id/logs` 로 볼 수 있습니다 (누가·어느 팀·언제).
- 업로드 형식은 매직 바이트로 판별한 이미지(JPG/PNG/WEBP/GIF)·PDF 만 허용, 기본 10MB 제한(`MAX_DOC_MB`).
- 삭제 시 즉시 모든 공유를 철회하고 파일을 지웁니다.

## 주요 API

인증: `Authorization: Bearer <token>` (로그인·설정·health 제외) · 응답은 `{ ok: true, ... }` / `{ ok:false, error, message }`

| 구분 | 메서드 · 경로 |
|---|---|
| 상태 | `GET /health` (샘플 데이터 0건으로 시작 · `counts` 포함) |
| 인증 | `GET /api/auth/config` · `GET /api/auth/me` · `PATCH /api/auth/me`(표시 이름 변경) · `POST /api/auth/logout` · `POST /api/auth/toss` · `POST /api/auth/toss/anon`(anonKey 교환) · `GET /api/auth/google/start` · `GET /api/auth/google/callback` · `POST /api/auth/google` · `POST /api/auth/dev`(개발 전용) |
| 팀 | `POST /api/teams` · `GET /api/teams` · `POST /api/teams/join` · `GET /api/teams/:id` · `PATCH /api/teams/:id` · `POST /api/teams/:id/invite/rotate` · `GET /api/teams/:id/members` · `PATCH`/`DELETE /api/teams/:id/members/:userId` · `POST /api/teams/:id/leave` |
| 출역 | `POST/GET /api/teams/:id/attendance` · `POST …/attendance/:attId/approve` · `POST …/attendance/:attId/reject` · `DELETE …/attendance/:attId` · `GET /api/teams/:id/sync` |
| 미수금·손익 | `GET /api/teams/:id/finance` · `GET/POST /api/teams/:id/projects` · `PATCH/DELETE /api/teams/:id/projects/:pid` · `POST/DELETE …/payments` · `POST/DELETE …/expenses` (팀원은 `GET /projects` 기본 목록만) |
| 서류함 | `GET/POST /api/documents` · `GET/PUT/DELETE /api/documents/:id` · `GET /api/documents/:id/file` · `POST /api/documents/:id/share` · `POST /api/documents/:id/unshare` · `GET /api/documents/:id/logs` · `GET /api/teams/:id/documents`(관리자) |
| 명세서 | `POST/GET /api/teams/:id/payroll` · `GET /api/teams/:id/payroll.csv` (관리자 전용 · `taxMethod=daily\|simple\|insurance\|none` · `taxConfig`/`tc` 로 세율 연계) |
| 공지·첨부 | `GET/POST /api/teams/:id/announcements` · `DELETE …/:aid` · `POST …/:aid/files` · `GET /api/board/files/:fileId` · `DELETE …/files/:fid` |
| 채팅 | `GET /api/teams/:id/chat/rooms` · `GET/POST /api/teams/:id/chat` · `POST /api/teams/:id/chat/read` |
| 쪽지 | `GET /api/dm/threads` · `GET /api/dm/unread` · `GET /api/dm/with/:userId` · `POST /api/dm` · `POST /api/dm/read` |
| 실시간 | `WS /ws?token=<세션 토큰>` — `subscribe` · `chat_send` · `dm_send` · `dm_read` · `mark_read` |

## 노무비 명세서 세율 연계

공수달력 앱 `v1.3.0` 의 ‘정산 및 세금’ 기본값과 같은 세율을 씁니다.

| 항목 | 기본값 |
|---|---|
| 간이 사업소득 `simpleRate` | 0.033 (소득세 3% + 지방소득세 0.3%) |
| 일용직 비과세 일당 `dailyFree` | 150,000원 |
| 일용직 소득세율 `dailyRate` · 세액공제 `dailyCredit` | 0.06 · 0.55 |
| 지방소득세 `localRate` | 0.10 (소득세의 10%) |
| 4대보험(근로자) `pension` · `health` · `ltcRate` · `employ` | 0.0475 · 0.03595 · 0.1314 · 0.009 |

앱에서 세율을 바꾸면 앱이 `settleTaxConfig(loadPrefs().settleTax)` 값을 명세서 요청(`taxConfig`)과 CSV(`tc`)에 그대로 실어 보냅니다.
CSV 는 **UTF-8 BOM + CRLF**라 엑셀에서 한글이 깨지지 않습니다.

## 앱 연결 (Tos_gongsudiary v1.4.0)

- API 기본 주소는 `https://gongsu.apexscalping.com` 입니다.
- 개발·테스트에서 다른 주소를 쓸 때는 `localStorage.gongsu_server_api_v1 = "http://localhost:3005"` 또는 `index.html?api=http://localhost:3005` 로 바꿀 수 있습니다.
- 서버가 꺼져 있거나 오프라인이어도 기존 로컬 공수 달력·정산·자동입력·팀 관리(휴대폰 저장)는 그대로 동작하고, 팀 서버 화면만 “오프라인 모드” 안내를 보여 줍니다.

## 테스트

```bash
npm install --omit=dev
npm test        # node --test test/*.test.js  → 55건 (권한·보안·계산·WebSocket·지속성·anonKey 로그인)
```

- 모든 테스트는 임시 폴더의 **빈 DB**로 서버를 새로 띄워 검증합니다 (샘플 데이터 0건 확인 포함).
- 검증 항목: dev 로그인 운영 차단 · 토스 로그인 목 서버 연동 · 토스 anonKey 인증 코드 교환(성공·4011 만료·4095 한도·중복 로그인·닉네임 설정·기존 DB 마이그레이션) · Google OAuth 설정/리다이렉트 · 초대·참여·역할 · 출역 승인/반려/재제출/중복 방지/동기화 · 미수금·손익 계산 · 서류함 403 차단 매트릭스(같은 팀원·다른 팀 관리자·해제 후 차단·열람 로그) · 명세서 4종 공제·CSV BOM·집계 정확도 · 공지/도면 첨부 · WebSocket 채팅·쪽지 실시간/누적/읽음 · 서버 재시작 지속성.

## 백업

서버를 잠시 멈추고 `data\` 와 `private_uploads\` 폴더, `.env` 를 통째로 복사해 두면 됩니다.
`data\gongsu.sqlite` 파일 하나에 모든 기록이 들어 있습니다.
