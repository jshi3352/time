# 파일뷰 (fileview) — 현장 도면·문서 통합 뷰어 (토스 미니앱 소스)

카톡으로 받은 **도면(DXF·PDF·사진)** 과 **문서(HWPX·DOCX·XLSX·CSV·TXT·MD)** 를 로그인·광고 없이 바로 열어 보고,
마킹·비례 치수 측정·PDF 변환까지 하는 현장 특화 뷰어입니다.

- 정식 앱명(2026-12-18 확정): **파일뷰** / 토스 `appName`: **fileview**
- `index.html` + `src/` + `vendor/` 로 이루어져 있으며 `vite build` → `npx ait build` 로 `fileview.ait` 를 만듭니다.
- 안드로이드 앱은 `../android-docviewer/` 에 있고, 이 폴더의 `dist/` 를 `assets/www/` 로 복사해 그대로 WebView 에 담습니다.
- **GitHub 푸시·토스 콘솔 등록은 사용자 이름 확정 후** 진행합니다(현재는 로컬 구현·검증만 완료).

## 빌드

```bash
export PATH=/workspace/.work/node/node-v20.18.1-linux-x64/bin:$PATH
npm install
npm run build      # vite build → dist/ , npx ait build → fileview.ait
# 로컬 확인용 정적 서버
python3 -m http.server 8791 --bind 127.0.0.1 -d dist
```

`apps-in-toss.config.ts`: `appName: "fileview"`, `webBundleDir: "dist"`, 브랜드 컬러 `#2563EB`(블루프린트 코발트).

## 폴더 구조

| 경로 | 역할 |
| --- | --- |
| `index.html` | 화면 뼈대(홈·변환·사용법·뷰어·도구 패널)와 vendor 스크립트 로드 |
| `src/main.js` | 테마, 탭, 홈/도구/사용법 콘텐츠, 파일 형식 라우팅, 드래그&드롭, 안드로이드 브리지·뒤로가기 |
| `src/viewer.js` | DXF/이미지/PDF 캔버스 뷰어, 마킹·메모·비례 치수, PNG/PDF 내보내기, 문서(HTML) 뷰어·PDF 저장, 안내 화면 |
| `src/dxf.js` | DXF 해석(dxf-parser) · 인코딩(EUC-KR/CP949·`\U+XXXX`) · 레이어 · 렌더러(블록·치수·문자·스플라인·타원) |
| `src/doc-model.js` | HWPX(ZIP+XML) · DOCX · XLSX · CSV · TXT · MD → 공통 블록 → HTML 렌더링 |
| `src/pdf-layout.js` | 문서 블록 → 한글 글꼴 포함 A4 PDF 조판 (pdf-lib + fontkit) |
| `src/tools.js` | 사진→PDF, PDF 합치기, PDF 페이지 편집(추출·삭제·순서), PDF 서명·도장, 문서 작성→PDF |
| `src/util.js` | 아이콘(SVG), 토스트·바텀시트, 다운로드, 파일 읽기, 최근 연 파일 기록 |
| `src/style.css` | 모바일 390px 우선 + 데스크톱 대응, 라이트/다크 테마 |
| `src/font-charset.js` | 벤더 한글 글꼴이 담은 문자 목록(글꼴 선택·글자 정리용) |
| `vendor/` | 오프라인 번들(외부 CDN 없음) |
| `dist/` | 빌드 산출물(안드로이드 `assets/www` 로 복사되는 원본) |

## 오프라인 번들 (`vendor/`)

| 파일 | 라이브러리 | 용도 |
| --- | --- | --- |
| `pdf-lib.min.js` | pdf-lib 1.17.1 (MIT) | PDF 생성·합치기·페이지 편집·서명 삽입 |
| `fontkit.umd.min.js` | @pdf-lib/fontkit 1.1.1 (MIT) | 한글 글꼴을 PDF 에 심기 |
| `pdfjs/pdf.min.js`·`pdf.worker.min.js`·`cmaps/`·`standard_fonts/` | pdf.js 3.11.174 legacy (Apache-2.0) | PDF 보기(한국어 CMaps 포함) |
| `jszip.min.js` | JSZip 3.10.1 (MIT) | HWPX·DOCX(ZIP+XML) 열기 |
| `xlsx.full.min.js` | SheetJS CE 0.18.5 (Apache-2.0) | XLSX·CSV 시트 표 렌더링 |
| `dxf-parser.min.js` | dxf-parser 1.1.2 (MIT) 를 esbuild 로 IIFE 번들 (`DxfParserLib`) | DXF 해석 + ACI 색 표 |
| `fonts/NotoSansKR-KS.ttf` | Noto Sans CJK KR 에서 만든 KS X 1001 경량 글꼴(기호 포함, 3400글리프, 566KB, OFL) | PDF 기본 글꼴 |
| `fonts/NotoSansKR-DocViewer.ttf` | 같은 글꼴의 전체 한글 음절(11,172자)+기호 판본(12,594글리프, 2.6MB, OFL) | KS X 1001 밖의 희귀 음절 자동 대체용 |

> **v1.0.5 보안 패치**: 토스 심사 반려(동적 코드 실행) 대응으로 번들 라이브러리에서 `eval(`·`new Function` 구문을 모두 제거했습니다. 자세한 내용은 아래 6) v1.0.5 항목 참고.

> **v1.0.6 UI 패치**: 토스 심사 반려(내비게이션 바 뒤로가기 버튼과 미니앱 자체 헤더·뒤로가기 버튼 중복) 대응으로 자체 상단 헤더와 자체 뒤로가기 버튼을 제거하고, 토스 공통 내비게이션 바와 `graniteEvent.backEvent`만 사용합니다. 자세한 내용은 아래 7) v1.0.6 항목 참고.

> pdf-lib 1.17 의 `subset:true` 폰트 부분집합은 글리프가 많은 한글 글꼴에서 일부 글자가 빠지는 문제가 있어
> 미리 만들어 둔 글꼴을 통째로(`subset:false`) 심습니다. 대부분의 문서는 KS 경량 글꼴로 PDF 약 280KB,
> 희귀 음절이 있으면 전체 글꼴로 자동 전환합니다(약 950KB).

## 기능 요약

### 1) 만능 파일 열기
- **도면** — `.dxf`(핀치·드래그 확대/축소/이동, 레이어 ON/OFF, 다크/라이트 배경, 한글 EUC-KR·`\U+XXXX` 디코딩, 블록(INSERT)·치수(DIMENSION)·MTEXT·스플라인·타원), 이미지 `.png/.jpg/.webp`, `.pdf`(페이지 이동, 고배율 확대)
- **문서** — `.hwpx`(ZIP+XML), `.docx`, `.xlsx/.xls/.csv`(시트 탭), `.txt/.md`
- **첫 화면 안내 (v1.0.1)**: 파일 열기 버튼 바로 아래에 ‘지원 파일 & DWG·구형 HWP 안내’ 카드를 두어 바로 열림(DXF·PDF·사진·HWPX·XLSX/XLS/CSV·DOCX·TXT/MD)과 변환 안내(DWG→DXF/PDF, 구형 HWP→HWPX/PDF)를 보여 주고, 사용법 1번 항목에서 엑셀·한글·캐드 형식 차이를 초보자 눈높이로 설명합니다.
- **DWG · 구형 HWP (v1.1.0 업데이트)** — v1.0.x에서는 “추후 홈서버 연동 시 지원 예정” 안내만 띄웠지만, **v1.1.0부터는 홈서버(`https://filevew.apexscalping.com`)가 자동 변환해 바로 열어 줍니다**. `.dwg`는 DXF로 자동 변환해 레이어·치수·마킹이 그대로 동작하고, 구형 `.hwp`는 문단·표(병합 포함)를 문서 화면으로 보여 주며 PDF 저장도 됩니다. 자세한 내용은 아래 8) v1.1.0 항목 참고.

### 2) 마킹 · 비례 치수 (DXF·이미지·PDF 모든 캔버스 공통)
- 펜(빨강·파랑·노랑·검정, 굵기 3단계), 사각형·동그라미·화살표, 텍스트 메모, 실행취소(Undo), 초기화
- **텍스트 메모 크기·두께·색상 선택 (v1.0.1 → v1.0.3)**: 메모 입력 시트와 메모 도구 옵션에서 글자 크기 4단계(작게·보통·크게·아주 크게)와 PDF **원본 크기**(탭한 위치 근처 원본 텍스트 크기 자동 적용, ±1px 미세 조절), **글자 두께 3단계(얇게·보통·굵게, 기본값 보통)**, 색(빨강·파랑·노랑·검정)을 고를 수 있고, 고른 크기·두께는 입력 시트 미리보기와 화면·PNG·PDF 저장 결과에 그대로 반영됩니다. 두께별 값: 얇게(글꼴 300·외곽선 없음) / 보통(글꼴 500·아주 얇은 외곽선 0.02em) / 굵게(글꼴 800·굵은 외곽선 0.13em). 검정 글자는 미리보기 박스가 밝게 바뀌어 잘 보입니다.
- **지우개(화이트 덮어쓰기) + 같은 크기로 글자 쓰기 (v1.0.3)**: 도면·PDF·사진 뷰어 하단 도구에 **지우개**를 추가했습니다. 끌어서 사각형을 그리면 그 영역을 불투명하게 덮어 기존 글자·표시를 가리고, 덮개 색은 기본 **흰색(#FFFFFF)**이고, 옵션 바에서 **자동(주변색)·흰색·어두운색** 중에 고릅니다. PDF에서는 `page.getTextContent()`로 미리 추출해 둔 원본 텍스트 바운딩 박스·글자 크기를 이용해, 덮은 영역과 겹치는 글자의 크기(없으면 페이지 본문 크기)를 감지하고 **같은 크기로 글자 쓰기** 버튼을 띄웁니다. 누르면 그 자리에 원본과 같은 크기·검정 메모 입력 시트가 바로 열립니다. 지우개는 실행취소·초기화·PNG·PDF 저장(원본 PDF 위 덮개 레이어)에 그대로 반영됩니다.
- **문서·도면 → PDF 바로가기 (v1.0.2)**: 홈 빠른 작업과 변환 탭 맨 위에 ‘문서·도면 → PDF’ 버튼을 추가했습니다. 누르면 HWPX·DOCX·XLSX·XLS·CSV·TXT·MD·DXF 파일 선택기가 바로 열리고, 파일을 고르면 해당 문서·도면 화면으로 열리면서 PDF로 자동 저장(결과 시트 표시)됩니다. 사용법 4번 항목에도 안내를 넣었습니다.
- **비례 치수**: 치수 도구 → 기준선 두 점 → 실제 길이(mm/cm/m) 입력 → 이후 두 점 거리를 실제 치수로 자동 환산해 표시. DXF 는 `$INSUNITS`(mm 등)를 알면 “도면 단위 그대로 설정” 한 번으로 기준 설정
- **저장**: 표시까지 합친 고화질 PNG(긴 변 3200px) 또는 A4 PDF. PDF 를 보고 있으면 표시한 페이지만 원본 PDF 에 합쳐 저장

### 3) PDF 변환 · 간단 편집
- 문서·도면 → PDF — 홈 빠른 작업·변환 탭의 버튼으로 HWPX·DOCX·XLSX·XLS·CSV·TXT·MD·DXF를 골라 열자마자 PDF로 저장
- 사진 여러 장 → PDF 1개 (▲▼ 순서, 개별 삭제, 파일명·페이지 크기 선택)
- PDF 합치기 / PDF 페이지 편집(선택 페이지 추출·삭제, 순서 변경)
- PDF 서명·도장 — 손글씨 서명 패드, 확인·승인·완료 도장, 끌어서 위치 이동·크기 조절 후 원본 PDF 에 삽입
- 문서 작성 → PDF — 현장 작업일지·작업 확인서·간단 메모·빈 문서 서식, TXT/MD 는 문서 화면에서 텍스트 편집 후 PDF 저장

### 4) 기타
- 라이트/다크 테마(홈 히어로 우측 상단 토글, 설정 저장), 390px 모바일 우선 + 820px 이상 데스크톱 레이아웃
- 최근 연 파일 기록(이름·종류·크기만 localStorage 에 저장, 파일 내용은 저장·전송하지 않음)
- PC 드래그&드롭 열기, 안드로이드 WebView 전용 `AndroidBridge`(공유로 들어온 파일 열기·다운로드 폴더 저장)

### 5) v1.0.4 — 토스 분석(Analytics) · 토스 뒤로가기/저장 · 안정화
- **토스 분석(Analytics)**: `@apps-in-toss/web-framework`의 `Analytics`를 동적 `import()` 로 불러와, `window.__aitLog` 큐 스텁에 쌓인 이벤트를 전송합니다(토스 앱 5.208.0+). 일반 브라우저·안드로이드 WebView에서도 에러 없이 조용히 무시됩니다.
  - `screen('fileview_main')` 앱 진입 · `event('fileview_open_file', { kind })` 파일 열기
  - `event('fileview_export', { mode: 'canvas'|'document', format: 'png'|'pdf' })` 저장
  - `event('fileview_tool_use', { tool: 'topdf'|'photos'|'merge'|'pages'|'sign'|'write' })` 도구 사용
  - `event('fileview_eraser_replace', { has_text })` 지우개 뒤 같은 크기로 글자 쓰기
- **토스 WebView 대응**: 토스 앱에서는 `File.saveBase64`로 기기에 파일을 저장하고(미지원 시 기존 다운로드로 폴백), `graniteEvent.backEvent`로 뒤로가기 시 열린 시트·뷰어·도구를 먼저 닫습니다.
- **버그 수정**: 서명 패드 ‘취소’가 시트를 닫지 않던 문제, 표가 페이지를 넘어갈 때 같은 행이 두 번 그려지던 문제, PDF 페이지 캔버스 캐시가 무제한 쌓이던 문제(최근 5쪽만 유지, 밀려난 쪽은 표시 내보내기 때 그때 다시 렌더)를 고쳤습니다.

### 6) v1.0.5 — 토스 심사 반려 대응: 번들 내 동적 코드 실행(eval·new Function) 제거
- 앱인토스 1차 심사(`20261219-1`) 반려 사유: “외부 코드를 실행하는 eval이 발견됐어요. 사용 중인 라이브러리에 들어 있을 수 있으니, 해당 코드를 뺀 뒤 다시 올려주세요.”
- 원인은 앱 코드가 아니라 오프라인 번들 라이브러리 4개에 들어 있던 동적 코드 실행 구문이었고, 기능을 유지한 안전한 코드로 패치했습니다. 빌드된 `dist/` 와 `fileview.ait` 내부 JS 전체에서 `eval(`·`new Function`·`Function(` **0건**을 확인했습니다.
  - `vendor/pdfjs/pdf.min.js`·`pdf.worker.min.js`: 기능 감지(`isEvalSupported` → 항상 `false`), Node 전용 `eval("require")` 분기 제거(브라우저·웹뷰에서는 사용되지 않음), 전역 객체 폴백 `Function("return this")()` → `self`, 글리프·PostScript 컴파일 `new Function(...)` 분기 제거(해석형 렌더러로 자동 폴백).
  - `vendor/jszip.min.js`: `setImmediate` 폴리필의 문자열 핸들러 `new Function(""+e)` 제거(함수 콜백만 사용).
  - `vendor/fontkit.umd.min.js`: 내재 함수 표의 `%eval%` 항목과 `Function.prototype.bind` 폴리필의 `Function("binder", ...)` 생성 제거(네이티브 `bind` 사용 환경에서는 실행되지 않던 분기).
- PDF 보기·렌더링, HWPX·DOCX·XLSX 압축 해제, 문서→PDF(한글 글꼴 삽입), PDF 편집·서명, 도구 5종, 토스 Analytics 이벤트까지 기존과 동일하게 동작함을 Playwright 모바일(390×844) 회귀 검증으로 확인했습니다.

### 7) v1.0.6 — 토스 심사 반려 대응: 미니앱 자체 상단 헤더·뒤로가기 버튼 제거(토스 내비게이션 바 사용)
- 앱인토스 2차 심사(`20261219-2`) 반려 사유: “내비게이션 바의 뒤로가기 버튼과 미니앱 자체 헤더 및 뒤로가기 버튼이 함께 노출돼요. 중복된 버튼을 제거해 주세요.” (`eval` 문제는 통과)
- 토스 공통 내비게이션 바가 앱 로고·이름·뒤로가기를 이미 보여 주므로, 미니앱 안의 중복 요소를 모두 걷어 냈습니다.
  - **자체 상단 헤더 제거**: 홈·변환·사용법 탭의 `<header class="appbar">`(앱 로고·제목 바)를 삭제. 홈은 히어로 카드부터 바로 시작하고, 변환·사용법 탭은 본문 안의 작은 제목(`.page-intro`)으로 시작합니다. 밝게/어둡게 토글은 홈 히어로 우측 상단 작은 버튼으로 이동했습니다.
  - **자체 뒤로가기 버튼 제거**: 뷰어의 `<header class="vtop">`(뒤로 버튼 `#vBack` + 파일명)과 도구 패널의 `<header class="vtop">`(뒤로 버튼 `#tBack` + 제목)을 삭제. 뷰어에는 뒤로가기 없이 **콘텐츠 상단 툴바**(`.vtoolbar`: 파일 이름 + 실행취소·지우기·저장)만 유지하고, 도구 화면은 각 도구 본문의 제목(`.tpanel-head`)으로 시작합니다.
  - **뒤로가기 동작**: 토스 내비게이션 바 뒤로가기 버튼과 안드로이드 시스템 뒤로가기는 같은 `graniteEvent.backEvent`로 들어옵니다. 열린 시트 → 뷰어 → 도구 패널 → (변환·사용법 탭이면) 홈 탭 → 홈 첫 화면이면 미니앱 종료(`closeView`) 순으로 한 단계씩 되돌아갑니다.
  - **안내 화면**: 보조 버튼 문구를 `닫기`에서 `홈으로`로 바꿔 토스 내비게이션 바의 X(종료) 버튼과 구분했습니다.
  - `apps-in-toss.config.ts`에 `navigationBar: { withBackButton: true, withTitle: true }`를 명시했습니다.

### 8) v1.1.0 — 홈서버 연동(DWG · 구형 HWP 자동 변환, PDF → Word) + PDF 글자 검색
- **홈서버 변환 API 연동 (`src/api.js`)** — `https://filevew.apexscalping.com` (포트 3002, 서버 소스 `../fileview-server/`).
  - 웹 접속(`filevew.apexscalping.com` · 로컬 `localhost`/`127.0.0.1`)에서는 **같은 오리진** `/api/...`, 토스 미니앱(`apps-in-toss://…`)·안드로이드 WebView(`appassets.androidplatform.net`)에서는 `https://filevew.apexscalping.com/api/...`를 호출합니다.
  - **`.dwg` 열기**: `/api/convert/dwg`로 DXF를 받아 기존 DXF 뷰어(레이어·치수·마킹·저장)로 바로 엽니다. 헤더에 `DWG→DXF 자동 변환 · AutoCAD 2000` 표시, 실패 시 한국어 사유 + 안내 화면.
  - **구형 `.hwp` 열기**: `/api/convert/hwp`의 문단·표 블록을 문서 화면으로 보여 줍니다(병합 `colSpan`·`rowSpan` 렌더링, PDF 저장 가능). 암호·배포용·손상 파일은 사유 안내.
  - **`변환` 탭 · 빠른 작업에 `PDF → Word(.docx)` 추가**: `/api/convert/pdf-to-docx`로 편집 가능한 `.docx`를 받아 저장(결과 카드에 쪽·문단·글자 수 표시). 스캔 이미지 PDF는 “텍스트 정보가 없는 이미지 PDF라…” 안내.
  - 홈 안내·사용법·개인정보 문구를 실제 동작에 맞게 갱신(대부분 기기 안 처리, DWG·구형 HWP·PDF→Word만 홈서버 처리 후 즉시 삭제).
- **PDF 글자 검색**: PDF 뷰어 상단 툴바에 `검색` 버튼(PC `Ctrl+F`)과 검색 바를 추가했습니다.
  - 입력한 도면 번호·키워드(대소문자 무시, 특수 하이픈 U+2011→`-` 정규화)를 `pdfjs` `page.getTextContent()`로 전 페이지에서 찾습니다.
  - `현재 / 전체 · 페이지`(예: `1 / 5 · 2p`) 표시, `Enter`/`↓`·`↑`/`Shift+Enter` 및 `이전`/`다음` 버튼으로 결과를 순환하며 해당 페이지로 즉시 이동·확대합니다.
  - 일치 위치에 반투명 노란 하이라이트, 현재 결과에 주황색 테두리(캔버스에 그려 확대·이동을 그대로 따라감). 텍스트가 없는 스캔 PDF는 “텍스트 정보가 없는 이미지 PDF라 문자 검색을 할 수 없습니다” 안내.
- 빌드 산출물: `dist/` → `../fileview-server/public/`, `fileview.ait`(v1.1.0, 토스 재심사 제출은 보류), `../android-docviewer` APK(`versionCode 6`, `versionName 1.1.0`).
- 검증: 로컬 `fileview-server` + Playwright 모바일(390×844)·데스크톱(1280×800) 107/107 통과, `eval`/`new Function` 0건.

### 9) v1.1.1 — PDF 검색창 기본 노출
- **PDF를 열면 글자 검색 바가 처음부터 펼쳐진 상태**로 열립니다. 상단 `🔍 검색` 버튼을 누르지 않아도 도면 번호·키워드를 바로 입력해 검색·이동할 수 있습니다.
- 검색 바는 도면 영역(`.vstage`) 위에 **자체 줄을 차지하는 레이아웃**으로 옮겨, 열려 있을 때도 도면 본문을 가리지 않습니다. 검색 바를 열고 닫으면 남은 영역에 맞춰 도면이 다시 맞춤(맞춤 상태일 때만).
- `×`로 접으면 도면 영역이 넓어지고, 툴바의 `🔍 검색`을 다시 누르거나 PC에서 `Ctrl+F`를 누르면 다시 열립니다(입력한 검색어 유지).
- PDF가 아닌 파일(DXF·DWG 변환 도면·이미지·HWPX·구형 HWP·DOCX 등)에서는 검색 바와 검색 버튼이 보이지 않습니다.
- 빌드 산출물: `dist/` → `../fileview-server/public/`, `fileview.ait`(v1.1.1), `../android-docviewer` APK(`versionCode 7`, `versionName 1.1.1`).
- 검증: Playwright 모바일(390×844)·데스크톱(1280×800) 70/70 통과, `eval`/`new Function` 0건.

## 검증 (2026-12-18~19, Playwright · 모바일 390×844 · 데스크톱 1440×900)
가상 현장 파일(샘플 DXF·2쪽 PDF·HWPX·DOCX·XLSX·CSV·PNG/JPG·TXT/MD·DWG/HWP 더미)을 만들어 자동 검증했습니다.
상세 결과와 스크린샷은 최종 보고 참고 (`downloads/fileview_*.png`).
