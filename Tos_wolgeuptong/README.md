# 월급통 — 토스 미니앱 소스

`index.html` 하나가 원본입니다. 안드로이드 앱(`android-wolgeuptong/`)과 웹 미리보기(`wolgeuptong/`)도
이 파일을 복사해 쓰므로, 화면을 고칠 때는 여기서 고친 뒤 두 곳으로 복사합니다.

## 빌드

```bash
npm install
npm run build      # vite build → dist/ , npx ait build → wolgeuptong.ait
```

- 로컬 빌드 확인(2026-12-12, v1.0.2): `dist/index.html` 102.57 kB(gzip 32.72 kB), `wolgeuptong.ait` 35,740 bytes 생성
- `apps-in-toss.config.ts`: `appName: "wolgeuptong"`, 브랜드 컬러 `#0FA97C`(에메랄드 민트)

## 토스 콘솔 등록

- 앱인토스 콘솔에 `wolgeuptong` 앱을 먼저 만들어야 `wolgeuptong.ait` 를 심사에 올릴 수 있습니다.
- 로고: `downloads/wolgeuptong_logo_600.png` (600×600, 여백 충분 → 모서리 잘림 없음)
- 앱 이름 `월급통` / 한 줄 소개 `주휴수당 · 4대보험 실수령 명세서`

## 변경 이력

- **v1.0.2** (안드로이드 versionCode 3) — 새 로고 적용
  - 1안 로고(에메랄드 지갑 + 골드 코인, `downloads/wolgeuptong_logo_opt1.png`)를 브랜드 마크로 채택
  - 앱 상단 헤더: 초록 `₩` 박스 → 새 로고 이미지(144×144 PNG, 8.1 kB data URI, 40×40 표시)
  - 토스 로고 `downloads/wolgeuptong_logo_600.png`(600×600, 순백 배경)·플레이 아이콘 `downloads/wolgeuptong_play_icon_512.png`(512×512)를 같은 로고로 다시 생성
  - 안드로이드 런처 아이콘(ic_launcher·round·adaptive foreground) 재생성, 어댑티브 배경 `#F4FAF7`

- **v1.0.1** (안드로이드 versionCode 2) — 사용자 피드백 반영
  - 입력 전 기본값(시급 10,320원 · 하루 8시간 · 주 5일 · 계약금액 300만원) 제거 → 빈 값/0에서 시작, 사용자가 넣은 값만 계산
  - 시급·주휴 탭을 `① 시급 → ② 하루 시간·주 근무일 → ③ 공제 방식` 3단계로 재구성, 결과 카드에 "위 ①~③을 입력하면 실수령액이 바로 계산돼요" 안내와 입력 상태 체크리스트
  - 근무 기록 탭도 `① 내 시급 → ② 오늘 근무 추가 → ③ 저장된 기록과 실수령` 순서로 바꾸고, 시급 미입력 시 "먼저 내 시급을 입력하세요" 안내 + 탭 안에서 바로 입력
  - 모든 입력칸에 1.5px 테두리·연한 민트 배경·포커스 강조, 버튼은 동사형 라벨(`+ 근무 기록 저장하기`, `명세서 자세히 보기`, `내역 복사하기`)
  - v1.0.0 이 첫 화면 기본값을 그대로 저장한 경우는 그 값을 버려 빈 상태로 시작(근무 기록이 있으면 저장된 시급·패턴 유지)
- **v1.0.0** (versionCode 1) — 첫 출시: 주휴수당 · 4대보험 9.72% · 근무 명세서
