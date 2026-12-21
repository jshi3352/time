# fileview-server — 파일뷰(FileView) 홈서버 (포트 3002)

`https://filevew.apexscalping.com` → Cloudflare Tunnel → `http://localhost:3002` → Windows 홈서버 `C:\my_servers\filevew` (pm2 앱 이름 `filevew`).

- `public/` : 파일뷰 프론트엔드 빌드(`Tos_docviewer/dist`)를 복사해 둔 정적 웹 자산. 같은 서버에서 웹앱과 변환 API를 한 번에 서빙한다.
- 업로드한 파일은 **메모리에서만** 처리하며 임시 파일을 만들지 않는다(최대 30MB).
- 외부 CDN 없음. `server.js` · `lib/*.js` · `package.json` · `public/` 만 있으면 된다.

## 실행

```bat
cd C:\my_servers\filevew
npm install --omit=dev
pm2 start server.js --name filevew
pm2 save
```

- 포트: 기본 `3002` (`PORT` 환경 변수로 변경) · `HOST` 기본 `0.0.0.0` · 최대 업로드 `MAX_UPLOAD_MB` 기본 `30`
- 확인: `curl http://localhost:3002/health`

## API

모든 `POST` 본문은 **파일의 원시 바이트**(`Content-Type: application/octet-stream` 등, multipart 아님)를 그대로 보낸다.
파일 이름은 `?name=<URL 인코딩>` 또는 `X-File-Name` 헤더(URL 인코딩)로 전달한다.
모든 응답에 CORS(`Access-Control-Allow-Origin: *`)가 붙어 토스 미니앱·안드로이드 WebView·웹에서 바로 호출할 수 있다.
오류는 `{ "ok": false, "error": "코드", "message": "한국어 안내" }` 형식이다.

### `GET /health`

```json
{ "ok": true, "service": "fileview-server", "version": "1.1.0", "features": ["hwp", "pdf-to-docx", "dwg"],
  "limits": { "maxUploadMB": 30 }, "time": "2026-12-21T15:00:00.000Z" }
```

### `POST /api/convert/hwp` — 구형 `.hwp`(HWP 5.0 OLE2) → 구조화 JSON + HTML

- 라이브러리: **hwp-convert 1.13.0** (rhwp 파서 구조를 TypeScript로 포팅, MIT). 3개 공개 샘플 문서(누리 보도자료·한컴 표 편집 안내·표 문서)로 검증.
- 반환: `{ ok, format:"hwp", fileName, blocks:[…], text, html, meta:{version, sections, paragraphs, tables, pictures, equations, chars} }`
  - `blocks`: `{type:"para", text}` · `{type:"table", rows:[[{text, colSpan, rowSpan, hidden?}]], hwp:true}` · `{type:"spacer"}`
  - 병합 셀은 `colSpan`·`rowSpan`으로, 가려진 자리는 `hidden:true`로 표시한다.
- 지원 한계(라이브러리 기준): 암호화 문서 · 배포용(ViewText) · HWP 3.0은 명확한 한국어 오류로 거부. 머리말/꼬리말·각주는 본문 흐름에 넣지 않고, 그림은 개수만 기록(이미지 추출 안 함). 차트/OLE/글맵시 미지원.

```bash
curl -X POST --data-binary @sample.hwp "http://localhost:3002/api/convert/hwp?name=sample.hwp"
```

### `POST /api/convert/pdf-to-docx` — PDF → 편집 가능한 Word 문서(`.docx`)

- 라이브러리: **pdfjs-dist 6.5** (글자 추출) + **docx 9.18** (OOXML 생성).
- 반환: `.docx` 바이너리(`Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document`, `Content-Disposition: attachment; …`) + `X-FileView-Meta` 헤더(base64 UTF-8 JSON: `{pages, paragraphs, chars, pagesWithText, fileName}`).
- 글자를 기준선(baseline)별로 줄로 묶고, 줄 간격·목록 기호·줄 길이로 문단을 나눈 뒤 페이지마다 Word 페이지 나눔을 넣는다. 글자 크기가 큰 짧은 줄은 제목으로 처리한다.
- 스캔 이미지만 있는 PDF(추출 글자 0자)는 `422 pdf_no_text` — "텍스트 정보가 없는 이미지(스캔) PDF라 Word로 변환할 수 없어요…"로 안내. 암호 PDF는 `422 pdf_encrypted`.

```bash
curl -X POST --data-binary @doc.pdf -D - -o doc.docx "http://localhost:3002/api/convert/pdf-to-docx?name=doc.pdf"
```

### `POST /api/convert/dwg` — AutoCAD `.dwg` → `.dxf` 텍스트

- 라이브러리: **@mlightcad/libredwg-web 0.9.16** (GNU LibreDWG의 WebAssembly 빌드). 서버 부팅 시 WASM 엔진을 미리 초기화한다.
- 반환(기본): `{ ok:true, format:"dxf", fileName, dxf:"…", meta:{sourceVersion, sourceVersionLabel, dxfVersion, bytes, dxfBytes, entities, converter} }`
  - `?format=dxf` 를 붙이면 DXF 원문(`application/dxf`)만 반환한다.
- 검증한 버전: AutoCAD 2000(AC1015)·2013~2017(AC1027)·2018~2020(AC1032) 샘플 DWG → DXF 변환 성공, 앱의 `dxf-parser`로 바로 열림.
- 한계: AutoCAD R12(AC1009) 이하, 암호가 걸린 도면, 손상 파일, LibreDWG가 지원하지 않는 일부 최신·3D 전용 객체는 `422 dwg_convert_failed`로 한국어 안내와 함께 거부된다. 캐드에서 DXF/PDF로 저장하면 파일뷰에서 바로 열린다.

```bash
curl -X POST --data-binary @drawing.dwg "http://localhost:3002/api/convert/dwg?name=drawing.dwg"
```

### 상태 코드

| 코드 | 의미 |
|---|---|
| 200 | 성공 |
| 400 | 빈 본문 · 잘못된 형식(`hwp_invalid`/`dwg_invalid`/`pdf_invalid`) |
| 405 | POST가 아닌 메서드 |
| 413 | 30MB 초과(`payload_too_large`) |
| 422 | 변환 불가(암호·손상·스캔 PDF·미지원 버전 등) — `message`에 한국어 안내 |
| 500 | 서버 내부 오류 |

## 보안 · 개인정보

- 업로드 파일은 메모리(Buffer)로만 처리하고 디스크에 저장하지 않는다. 변환 후 즉시 해제된다.
- 경로 탈출 차단: 정적 서버는 `public/` 밖을 403으로 거부한다.
- `eval` / `new Function` 0건(프론트엔드 빌드·AIT 포함 전수 검사).
- `node_modules`·`package-lock.json`은 배포 zip에 넣지 않고, 원격 배포 시 `runNpmInstall: true`로 설치한다.

## 원격 배포 (deploy-agent)

```bash
# zip (server.js · lib · package.json · package-lock.json · public · README · .env.example)
# → POST https://deploy.apexscalping.com/api/deploy-zip
#    { targetDir:"filevew", zipBase64, preserve:[".env","data"], runNpmInstall:true, pm2App:"filevew", pm2Script:"server.js" }
```

## 파일뷰 프론트엔드와의 연결 (v1.1.0)

- 웹(`https://filevew.apexscalping.com`, 로컬 개발 `localhost`/`127.0.0.1`)에서는 **같은 오리진** `/api/...` 호출.
- 토스 미니앱(`apps-in-toss://…`)·안드로이드 WebView(`https://appassets.androidplatform.net`)에서는 `https://filevew.apexscalping.com/api/...` 를 호출한다. (`Tos_docviewer/src/api.js`)
- 파일뷰 앱은 `.dwg`·구형 `.hwp`를 열 때 자동으로 이 서버를 거치고, `변환` 탭의 `PDF → Word(.docx)` 도구도 이 서버를 쓴다.
- PDF 글자 검색은 서버가 아니라 기기 안(pdfjs)에서 처리한다.
