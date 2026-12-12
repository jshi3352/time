# 월급통 — 토스 미니앱 소스

`index.html` 하나가 원본입니다. 안드로이드 앱(`android-wolgeuptong/`)과 웹 미리보기(`wolgeuptong/`)도
이 파일을 복사해 쓰므로, 화면을 고칠 때는 여기서 고친 뒤 두 곳으로 복사합니다.

## 빌드

```bash
npm install
npm run build      # vite build → dist/ , npx ait build → wolgeuptong.ait
```

- 로컬 빌드 확인(2026-12-12): `dist/index.html` 80.55 kB(gzip 20.72 kB), `wolgeuptong.ait` 23,006 bytes 생성
- `apps-in-toss.config.ts`: `appName: "wolgeuptong"`, 브랜드 컬러 `#0FA97C`(에메랄드 민트)

## 토스 콘솔 등록

- 앱인토스 콘솔에 `wolgeuptong` 앱을 먼저 만들어야 `wolgeuptong.ait` 를 심사에 올릴 수 있습니다.
- 로고: `downloads/wolgeuptong_logo_600.png` (600×600, 여백 충분 → 모서리 잘림 없음)
- 앱 이름 `월급통` / 한 줄 소개 `주휴수당 · 4대보험 실수령 명세서`
