# 동네톡 (dongnetalk) — 토스 미니앱 빌드

앱인토스 web-framework(SDK 3.x)로 **동네톡**을 토스 미니앱 번들(`dongnetalk.ait`)로 묶는 프로젝트입니다.

- 앱 이름: **동네톡** / `appName`: **dongnetalk**
- 화면·로직은 `../dtalk-server/public/` 의 웹 버전과 **같은 파일**(`app.js`·`styles.css`·`fonts/`·아이콘)을 그대로 쓰고,
  `Tos_dtalk/index.html` 만 토스 미니앱 전용(토스 브리지 스크립트·`__DTALK_TOSS_MINIAPP__`)입니다.
- 서버: 홈서버 `https://dtalk.apexscalping.com` (포트 3001, 소스 `../dtalk-server/`)

## 빌드

```bash
export PATH=/workspace/work/node-v22.14.0-linux-x64/bin:$PATH
npm install
npm run build        # vite build → dist/ , npx ait build → dongnetalk.ait
```

GitHub Actions: `.github/workflows/build-dongnetalk.yml` (`Tos_dtalk/**` 또는 `dtalk-server/public/**` 변경 시 빌드 · 아티팩트 `dongnetalk-ait`).

## 토스 미니앱 대응 내용

- **로그인(사업자 등록 없이)**: 토스 사용자 식별키(`anonKey`) + mTLS
  - 미니앱: `User.createAnonymousKeyAuthCode()` → `window.__dtalkTossAnonAuthCode`
  - 앱: `POST https://dtalk.apexscalping.com/api/auth/toss/anon` (`{ code, nickname, tags, areaKey }`)
  - 서버(`dtalk-server/server.js`): mTLS 인증서로 토스 파트너 API `…/users/anon-key/exchange` 호출 → `users.toss_anon_key`
  - 세션: 다른 출처 WebView 에서도 동작하도록 `Authorization: Bearer <세션토큰>`(localStorage `dongnetalk.sid.v1`) + WebSocket `/ws?token=`
- **토스 공통 내비게이션 바 중복 제거** (심사 반려 사유 대응)
  - 자체 상단 헤더(`.topbar`)·채팅방 자체 뒤로가기 버튼(`#room-back`)을 `html.toss-mini` 에서 숨김
  - 토스 내비게이션 바 뒤로가기(`graniteEvent.backEvent`) → `window.__dtalkHandleBack()`: 열린 시트 → 채팅방 순으로 닫고, 더 없으면 `closeView()`
- **정책**: 공유 FAB·Google 로그인 UI 숨김 · 외부 링크 0 · 외부 CDN 0(폰트 자체 호스팅) · `eval`/`new Function` 0
- **웹용 결제 SDK 제외**: 토스 미니앱 심사 반려(2026-12-28, `js.tosspayments.com` 포함) 대응 — `vite.config.js` 의 `tossBundleStripWebPaySdk` 플러그인이 토스 번들 빌드에서만 `dtalk-server/public/app.js` 의 Toss Payments 웹 SDK 로더(`loadTossSdk`·`startPointsCharge`)를 안내 스텁으로 바꾼다. 웹 서버의 결제 기능은 그대로 유지된다. (미니앱 결제는 추후 인앱 결제로 연동)
- **빈 상태**: 운영 DB 는 더미 없이 방 0·토크 0 으로 시작(빈 상태 안내 UI 표시)

## 폴더

| 경로 | 역할 |
| --- | --- |
| `index.html` | 토스 미니앱용 HTML (`../dtalk-server/public/index.html` 복사본 + 브리지 스크립트) |
| `apps-in-toss.config.ts` | `appName: "dongnetalk"` · `navigationBar` · 브랜드 컬러 |
| `vite.config.js` | `base: "./"` · `dist/` 출력 |
| `dist/` · `dongnetalk.ait` | 빌드 산출물(git 제외) |
