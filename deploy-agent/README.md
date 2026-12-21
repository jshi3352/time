# deploy-agent — 홈서버 원격 배포 에이전트 (포트 3004)

장성환님의 Windows 홈서버(`C:\my_servers\`)를 **HTTPS API 하나로 안전하게 업데이트·관리**하기 위한 초경량 Node.js 에이전트입니다.

- 외부 의존성: `adm-zip` 하나 (나머지는 Node 내장 모듈만 사용)
- 기본 포트: **3004** / 관리 범위(`BASE_DIR`): 이 폴더의 상위 폴더 = **`C:\my_servers`**
- 외부 주소: **`https://deploy.apexscalping.com`** → Cloudflare Tunnel → `http://localhost:3004`
- 보안: `GET /health` 를 뺀 모든 `/api/*` 요청에 `Authorization: Bearer <DEPLOY_TOKEN>` 필요 (토큰은 첫 실행 시 `.env` 에 64자리 hex 로 자동 생성)

---

## 1. 설치 (서버 PC에서 한 번만)

1. `deploy-agent-3004.zip` 압축을 풀어 `deploy-agent` 폴더를 아래 위치에 둡니다.

   ```
   C:\my_servers\deploy-agent\
   ```

   폴더 안에는 `server.js`, `package.json`, `start_deploy_agent.bat`, `README.md` 등이 있어야 합니다.

2. **`start_deploy_agent.bat` 더블클릭** — 아래 4단계를 자동으로 실행합니다.

   | 단계 | 내용 |
   |---|---|
   | 1/4 | `npm install --omit=dev` (adm-zip 설치) |
   | 2/4 | `pm2 delete deploy-agent` (기존 등록 정리) |
   | 3/4 | `pm2 start server.js --name deploy-agent` → `pm2 save` |
   | 4/4 | `.env` 의 `DEPLOY_TOKEN` 을 화면에 크게 출력 |

3. 화면에 크게 표시된 **`DEPLOY_TOKEN`** (64자리) 을 복사해 둡니다.
   나중에 다시 보려면 명령 창에서:

   ```bat
   type C:\my_servers\deploy-agent\.env
   ```

4. 로컬 확인:

   ```bat
   curl.exe http://localhost:3004/health
   ```

   정상 응답 예:

   ```json
   {"ok":true,"service":"deploy-agent","baseDir":"C:\\my_servers"}
   ```

   `pm2 status deploy-agent` 로 `online` 인지도 확인할 수 있습니다.
   이 창은 닫아도 pm2 가 계속 켜 둡니다.

---

## 2. Cloudflare Tunnel 연결 (`deploy.apexscalping.com` → `localhost:3004`)

기존에 `dtalk`(3001)·`filevew`(3002)·`pwastore`(3003) 를 연결한 그 터널에 Public Hostname 을 하나 더 추가합니다.

1. Cloudflare 대시보드 → **Zero Trust → Networks → Tunnels** → 사용 중인 터널 선택 → **Edit / Configure**
2. **Public Hostname → Add a public hostname**
   - Subdomain: `deploy`
   - Domain: `apexscalping.com`
   - Path: (비움)
   - Service Type: **HTTP**
   - URL: `localhost:3004`
3. **Save**

### 외부에서 확인

```bash
curl https://deploy.apexscalping.com/health
# {"ok":true,"service":"deploy-agent","baseDir":"C:\\my_servers"}
```

인증 시험:

```bash
curl -H "Authorization: Bearer <DEPLOY_TOKEN>" https://deploy.apexscalping.com/api/status
```

### (선택) Cloudflare Access 로 한 겹 더 잠그기

토큰만으로 충분하지만, `deploy.apexscalping.com` 에 **Zero Trust → Access → Applications** 로 Service Token / 이메일 OTP 정책을 추가해도 됩니다. 다만 이 경우 호출하는 쪽이 추가 헤더(`CF-Access-Client-Id` / `CF-Access-Client-Secret`)를 보내야 하니, 자동 호출이 필요하면 추가하지 않는 편이 간단합니다.

> ⚠️ Cloudflare Tunnel 은 **외부로 나가는 연결**만 사용하므로 공유기 포트포워딩은 필요 없습니다. `deploy-agent` 는 `Authorization: Bearer` 토큰이 없으면 `/api/*` 를 전부 거부하지만, 토큰은 절대 채팅방 밖으로 새지 않게 보관하세요.

---

## 3. 토큰 전달 순서

1. 서버 PC에서 `start_deploy_agent.bat` 실행 → 화면에 표시되는 `DEPLOY_TOKEN` 복사
   (또는 `type C:\my_servers\deploy-agent\.env`)
2. 꼬물이(메인 대화)에 **토큰을 채팅으로 전달** — "배포 에이전트 토큰은 `<64자리>` 야"
3. 꼬물이가 `https://deploy.apexscalping.com/api/status` 로 접속 확인 → 그때부터 원격 업데이트·재시작·로그 확인을 대신 처리
4. 토큰이 새었다고 느끼면 `.env` 의 `DEPLOY_TOKEN=...` 값(또는 그 줄)을 지우고 `start_deploy_agent.bat` 을 다시 실행하면 새 토큰이 생성됩니다.
   `.env` 는 `.gitignore` 에 들어 있어 GitHub 에 올라가지 않습니다.

---

## 4. 패키지 구성

```
deploy-agent/
├─ server.js               # 에이전트 본체 (Node 내장 http + adm-zip)
├─ package.json            # 의존성: adm-zip 만
├─ package-lock.json
├─ start_deploy_agent.bat  # npm install → pm2 등록 → 토큰 표시
├─ selftest.js             # 자동 검증 스크립트 (node selftest.js)
├─ .env                    # 첫 실행 시 자동 생성 (DEPLOY_TOKEN 포함, git 제외)
├─ .env.example            # 선택 환경변수 예시
├─ .gitignore
└─ README.md
```

### 환경 변수 (`.env` 또는 시스템 환경변수)

| 이름 | 기본값 | 설명 |
|---|---|---|
| `PORT` | `3004` | 수신 포트 |
| `DEPLOY_TOKEN` | 첫 실행 시 자동 생성 | API 인증 토큰 (32바이트 랜덤 hex 64자) |
| `BASE_DIR` | `path.resolve(__dirname, '..')` = `C:\my_servers` | 관리할 상위 폴더. 이 밖의 경로는 전부 403 |
| `HOST` | (지정 안 함) | `127.0.0.1` 로 두면 이 PC 안에서만 접속 가능 |
| `MAX_ZIP_BYTES` | `104857600` (100MB) | zip 최대 크기 |
| `MAX_BODY_BYTES` | zip 최대 크기 × 1.4 + 1MB | 요청 JSON 최대 크기 |
| `MAX_READ_BYTES` | `5242880` (5MB) | `/api/files/read` 최대 파일 크기 |
| `MAX_WRITE_BYTES` | `20971520` (20MB) | `/api/files/write` 최대 내용 크기 |
| `NPM_INSTALL_TIMEOUT_MS` | `300000` (5분) | `npm install` 제한 시간 |
| `PM2_TIMEOUT_MS` | `60000` | pm2 명령 제한 시간 |
| `LOGS_TIMEOUT_MS` | `20000` | `pm2 logs` 제한 시간 |
| `DEPLOY_ALLOW_PRIVATE_ZIP_URL` | `0` | `1` 이면 사설/로컬 HTTPS 주소도 다운로드 허용 (기본은 공인 HTTPS 호스트만) |

---

## 5. API 레퍼런스

- 모든 `/api/*` 요청 헤더: `Authorization: Bearer <DEPLOY_TOKEN>`
- 요청/응답은 JSON (UTF-8)
- 경로(`path`, `targetDir`, `cwd`)는 **`BASE_DIR` 기준 상대경로**(예: `dtalk/public/app.js`) 또는 `BASE_DIR` 안의 절대경로.
  `..` 등으로 `BASE_DIR` 밖을 벗어나면 **403 `path_outside_base`**.
- 오류 응답 형식: `{ "ok": false, "error": "코드", "message": "설명" }`

### `GET /health` (인증 불필요)

```json
{ "ok": true, "service": "deploy-agent", "baseDir": "C:\\my_servers" }
```

### `GET /api/status`

`BASE_DIR` 하위 폴더 목록 + `pm2 jlist` 요약을 반환합니다.

```json
{
  "ok": true,
  "baseDir": "C:\\my_servers",
  "folders": [
    { "name": "deploy-agent", "hasPackageJson": true, "hasServerJs": true, "hasEnv": true, "mtime": "..." },
    { "name": "dtalk", "hasPackageJson": true, "hasServerJs": true, "hasEnv": true, "mtime": "..." }
  ],
  "pm2": {
    "available": true,
    "processes": [
      { "name": "dtalk", "id": 0, "pid": 1234, "status": "online", "restarts": 3,
        "startedAt": "...", "uptimeMs": 3600000, "script": "...\\server.js", "cwd": "C:\\my_servers\\dtalk",
        "memory": 50000000, "cpu": 1, "nodeVersion": "20.18.1" }
    ]
  },
  "agent": { "version": "1.0.0", "port": 3004, "node": "v20.18.1", "uptimeSec": 120 }
}
```

### `GET /api/logs/:appName?lines=100`

`pm2 logs <appName> --nostream --lines <N>` 의 출력(stdout+stderr, ANSI 제거)을 반환합니다.
`appName` 은 `[a-zA-Z0-9_-]{1,64}` 만 허용, `lines` 는 1~2000 (기본 100).

```json
{ "ok": true, "appName": "dtalk", "lines": 100, "timedOut": false, "output": "..." }
```

### `POST /api/files/list`

요청: `{ "path": "" }` (빈 값 = `BASE_DIR` 루트)

```json
{
  "ok": true,
  "path": "dtalk",
  "entries": [
    { "name": "data", "type": "directory", "isDirectory": true, "isFile": false, "isSymbolicLink": false, "size": null, "mtime": "..." },
    { "name": "server.js", "type": "file", "isDirectory": false, "isFile": true, "isSymbolicLink": false, "size": 120000, "mtime": "..." }
  ]
}
```

### `POST /api/files/read`

요청: `{ "path": "dtalk/package.json", "encoding": "utf8" }` — `encoding` 은 `utf8`(기본) 또는 `base64`.
파일이 없으면 404, 폴더면 400, `MAX_READ_BYTES` 초과면 413.

```json
{ "ok": true, "path": "dtalk/package.json", "size": 312, "mtime": "...", "encoding": "utf8", "content": "..." }
```

### `POST /api/files/write`

요청: `{ "path": "dtalk/public/note.txt", "content": "hello", "encoding": "utf8" }`
- 없는 상위 폴더를 자동으로 만듭니다.
- `encoding: "base64"` 로 이진 파일도 쓸 수 있습니다.
- 디렉토리 대상·심볼릭 링크 대상·`BASE_DIR` 밖 경로는 거부합니다.

```json
{ "ok": true, "path": "dtalk/public/note.txt", "size": 5, "bytes": 5, "encoding": "utf8" }
```

### `POST /api/deploy-zip`

요청:

```json
{
  "targetDir": "dtalk",
  "zipBase64": "UEsDBBQ...",
  "stripPrefix": "dtalk-server",
  "preserve": ["data", ".env", "node_modules"],
  "runNpmInstall": false,
  "pm2App": "dtalk",
  "pm2Script": "server.js"
}
```

| 필드 | 필수 | 설명 |
|---|---|---|
| `targetDir` | ✔ | `BASE_DIR` 기준 대상 폴더. 없으면 생성. `deploy-agent` 자신은 불가(403) |
| `zipBase64` | ✔ | zip 파일의 base64 (`data:application/zip;base64,...` 형식도 허용) |
| `stripPrefix` | | zip 안의 최상위 폴더를 벗겨낼 때 지정. 예: `dtalk-server` → `dtalk-server/server.js` 가 대상의 `server.js` 로 |
| `preserve` | | 보존할 항목(기본 `["data", ".env", "node_modules"]`). zip 에 그 이름이 있어도 덮어쓰지 않음 |
| `runNpmInstall` | | `true` 일 때만 대상 폴더에서 `npm install --omit=dev --no-audit --no-fund` 실행 |
| `pm2App` | | 지정 시 `pm2 restart <pm2App>` → 실패하면 `pm2 start <pm2Script> --name <pm2App>` |
| `pm2Script` | | `pm2 start` 에 쓸 스크립트(대상 폴더 기준 상대경로, 기본 `server.js`) |

동작 순서:
1. zip 엔트리 전수 검사 — 절대경로·`..`·백슬래시 `..`·심볼릭 링크 엔트리가 하나라도 있으면 **400 `zip_slip`** 이고 아무 파일도 쓰지 않음
2. 임시 폴더에 안전하게 풀기
3. 대상 폴더에 덮어쓰기 — `preserve` 항목은 건너뛰고, **zip 에 없는 기존 파일은 삭제하지 않음**
4. `runNpmInstall: true` 면 `npm install`
5. `pm2App` 이 있으면 `pm2 restart` (없으면 `pm2 start --name`)

응답 예:

```json
{
  "ok": true,
  "source": "zipBase64",
  "targetDir": "dtalk",
  "stripPrefix": "dtalk-server",
  "filesWritten": 24,
  "preservedSkipped": 1,
  "ignoredOutsidePrefix": 0,
  "directoryEntries": 4,
  "bytesWritten": 512345,
  "npm": null,
  "pm2": { "action": "restart", "app": "dtalk", "script": "server.js", "ok": true, "exitCode": 0, "output": "..." },
  "durationMs": 180
}
```

### `POST /api/deploy-github`

요청은 `deploy-zip` 과 같고 `zipBase64` 대신 `zipUrl`(반드시 **https://**)을 줍니다.
- HTTPS 로 다운로드(최대 5회 리다이렉트) 후 동일하게 배포합니다.
- 기본 설정에서는 `localhost`·사설 IP(`10.x`, `127.x`, `192.168.x`, `172.16~31.x`, `169.254.x`, `::1` 등) 호스트를 **403 `zip_url_private_host_blocked`** 로 차단합니다.
- 다운로드 실패/404 는 502 `download_failed`, 시간 초과는 504 `download_timeout`.

예 — GitHub 에 올려 둔 `dtalk-homeserver-3001.zip` 으로 `dtalk` 업데이트:

```json
{
  "targetDir": "dtalk",
  "zipUrl": "https://raw.githubusercontent.com/jshi3352/time/main/dtalk-homeserver-3001.zip",
  "stripPrefix": "dtalk-server",
  "preserve": ["data", ".env", "node_modules"],
  "runNpmInstall": false,
  "pm2App": "dtalk"
}
```

### `POST /api/pm2/:action/:appName`

- `action`: `restart` · `stop` · `start` · `delete`
- `appName`: `[a-zA-Z0-9_-]{1,64}` (그 밖의 문자는 400)
- `deploy-agent` 자신은 403 (자기 자신을 끄거나 지워 연결이 끊기는 사고 방지 — 서버 PC에서 `start_deploy_agent.bat` 사용)
- `start` 는 선택 바디 `{ "cwd": "dtalk", "script": "server.js" }` 를 주면 해당 폴더에서 새로 시작합니다. 바디가 없으면 `pm2 start <appName>`.

응답: `{ "ok": true, "action": "restart", "appName": "dtalk", "exitCode": 0, "output": "..." }`

### 상태 코드 요약

| 코드 | 의미 |
|---|---|
| 200 | 성공 |
| 400 | 잘못된 요청 (필수값 누락, 잘못된 이름/액션, Zip Slip, invalid zip 등) |
| 401 | 토큰 없음/틀림 |
| 403 | `BASE_DIR` 밖 경로(경로 탈출·심볼릭 링크), 사설 zip URL, 자기 자신 제어 |
| 404 | 파일/엔드포인트 없음 |
| 405 | 메서드 불일치 |
| 413 | 요청 바디·zip·파일 크기 초과 |
| 500 | npm install / pm2 실패 (details 에 출력 포함) |
| 502/504 | GitHub zip 다운로드 실패/시간 초과 |

---

## 6. 보안 설계 요약

- **인증**: `Authorization: Bearer <DEPLOY_TOKEN>`, `crypto.timingSafeEqual` 로 비교(길이 차이도 안전 처리). `GET /health`·`GET /` 만 예외. `/api/*` 의 알 수 없는 경로도 인증 전엔 401.
- **경로 봉쇄**: 모든 경로를 `path.resolve` 후 `BASE_DIR` 접두사 확인 + `realpath` 로 심볼릭 링크·정션 탈출까지 차단. `..`·절대경로 탈출은 403.
- **Zip Slip**: zip 엔트리의 `..`·백슬래시 `..`·절대경로(`/`, `C:`)·심볼릭 링크 엔트리를 검사해 하나라도 있으면 배포 전체를 400 으로 거부(부분 반영 없음). 압축 해제는 임시 폴더에서만.
- **자기 보호**: `targetDir` 이 `deploy-agent` 폴더(또는 하위)면 403, `pm2App`/`pm2` 대상이 `deploy-agent` 면 403.
- **보존**: `data`, `.env`, `node_modules` 는 기본 보존. zip 에 없는 기존 파일도 삭제하지 않음.
- **입력 검증**: `appName`·`action`·`pm2Script` 는 화이트리스트 정규식, 명령 실행은 `shell` 주입 문자가 들어갈 수 없게 인자 고정.
- **크기 제한**: 요청 바디 / zip / 압축 해제 총량 / 파일 읽기·쓰기 모두 상한.
- **토큰 파일**: `.env` 는 `chmod 600` 시도, `.gitignore` 포함, 로그에 토큰을 찍지 않음(첫 생성 시 콘솔 1회 안내).

---

## 7. 자동 검증 (`selftest.js`)

```bash
node selftest.js
```

임시 폴더에서 `server.js` 를 실제로 띄우고, 테스트용 가짜 `pm2`·`npm` shim 과 자체 서명 HTTPS 서버를 사용해 실제 PC 설정을 건드리지 않고 아래를 전수 검사합니다.

- `.env` 자동 생성(64자리 hex), 기존 주석·값 유지, 재기동 시 토큰 유지
- `/health`, `/` (인증 예외) 및 `/api/*` 401(토큰 없음·오류·Basic·길이 다름)
- `/api/status`, `/api/logs` (ANSI 제거, lines 보정, appName 검증)
- `/api/files/list`·`read`·`write` (경로 탈출 403, 심볼릭 링크 탈출 403, 디렉토리 자동 생성, base64)
- `/api/deploy-zip` (기본 보존 `data`/`.env`/`node_modules`, 커스텀 preserve, npm·pm2 restart, restart→start 대체, Zip Slip 5종·심볼릭 링크 엔트리 차단, targetDir 탈출 403)
- `/api/deploy-github` (HTTPS 다운로드·302 리다이렉트·404→502, 사설 호스트 403, http 400)
- `/api/pm2/*` (4개 액션, 잘못된 이름 400, 자기 자신 403, start 의 cwd/script 검증)
- 잘못된 JSON 400, 본문 크기 초과 413, 405, 404

> `selftest.js` 에 들어 있는 자체 서명 인증서(`BEGIN PRIVATE KEY` 등)는 **로컬 테스트 전용**이며 실제 서비스에는 쓰이지 않습니다.

---

## 8. 자주 겪는 문제

| 증상 | 확인 |
|---|---|
| `curl http://localhost:3004/health` 연결 거부 | `pm2 status deploy-agent` 가 `online` 인지, `pm2 logs deploy-agent --lines 50` 확인. 포트 충돌이면 `.env` 에 `PORT=` 변경 |
| 외부에서 502 (Cloudflare) | Tunnel Public Hostname 의 URL 이 `localhost:3004` 인지, 서버 PC에서 `http://localhost:3004/health` 가 되는지 확인 |
| 401 | `Authorization: Bearer <토큰>` 헤더 철자·토큰 앞뒤 공백/줄바꿈 확인. `.env` 의 토큰과 대조 |
| 403 `path_outside_base` | 경로가 `BASE_DIR` 기준 상대경로인지 확인. `..` 로 `C:\my_servers` 밖은 의도적으로 차단 |
| 403 `cannot_deploy_into_agent` / `cannot_control_self` | `deploy-agent` 자신은 원격으로 바꿀 수 없게 막아 둔 것. 서버 PC에서 `start_deploy_agent.bat` 재실행 |
| 500 `npm_install_failed` | `details.npm.output` 확인. `C:\my_servers\<대상>\package.json` 과 인터넷 연결 점검 |
| 500 `pm2_failed` | `details.pm2.output` 확인. `pm2 list` 에 앱이 보이는지, `pm2Script` 경로가 맞는지 확인 |
| zip 이 `strip_prefix_not_found` | zip 안 최상위 폴더 이름을 `stripPrefix` 와 맞추거나, zip 을 루트 구조로 만들어 `stripPrefix` 생략 |
| 토큰을 잊어버림 | 서버 PC에서 `type C:\my_servers\deploy-agent\.env` |
