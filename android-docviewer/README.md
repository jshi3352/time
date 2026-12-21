# 파일뷰 Android (`android-docviewer`)

`../Tos_docviewer/dist` (파일뷰 웹 번들)을 그대로 WebView 에 담은 안드로이드 래퍼 앱입니다.
공수달력(`android-gongsudiary`)·월급통(`android-wolgeuptong`)과 같은 Gradle 설정·WebView 구조를 따릅니다.

- 앱 이름: **파일뷰** (`res/values/strings.xml` → `app_name`)
- 패키지: `com.jshi.fileview` · `versionCode 7` · `versionName "1.1.1"`
- minSdk 24 / targetSdk 36 / compileSdk 36 (build-tools 36.0.0)
- 권한: `INTERNET`, `ACCESS_NETWORK_STATE` 만 사용 (저장소 권한 없음 — MediaStore 사용)

## 동작 방식

- 자산은 `https://appassets.androidplatform.net` (가상 오리진) 으로 `shouldInterceptRequest` 에서 서빙합니다.
  `assets/www/` 안에 `index.html` + `assets/`(앱 번들) + `vendor/`(pdf-lib·fontkit·pdf.js·JSZip·XLSX·dxf-parser·한글 글꼴) 가 모두 들어가
  **외부 CDN 없이 100% 오프라인**으로 동작합니다.
- **다른 앱으로 열기 / 공유하기**: 매니페스트에 `ACTION_VIEW`(content·file, PDF·image/*·text/*·`*/*`) 와 `ACTION_SEND`(PDF·image/*·text/*·`*/*`) 인텐트 필터를 두었습니다.
  인텐트로 받은 파일은 백그라운드에서 읽어 `{name, mime, base64}` JSON 으로 만들어 두고,
  페이지의 `AndroidBridge.hasPendingFile()` / `takePendingFile()` 로 JS 에 넘겨 즉시 엽니다. (공유된 텍스트는 `.txt` 로 열림)
- **파일 선택**: WebView `onShowFileChooser` → {
  - 사진 도구(`accept="image/*"`, 한 장)는 갤러리 + 카메라 촬영(Android 10+) 선택지
  - 사진 여러 장은 문서 선택기 `image/*` + 다중 선택
  - PDF 도구는 문서 선택기 `application/pdf`
  - 홈의 “파일 열기”는 문서 선택기 `*/*` (DXF·HWPX 등 확장자별 MIME 이 제각각이라 아무 파일이나 고를 수 있게 함)
  }
- **저장**: JS 브리지 `AndroidBridge.saveFile(name, dataUrl)` 가 `Downloads` 폴더(MediaStore.Downloads, Android 10+; 이전 버전은 앱 Downloads 폴더)에 쓰고,
  “다운로드 폴더에 저장했어요 — 카카오톡 등으로 바로 보낼까요?” 대화상자로 공유를 제안합니다.
  페이지의 `<a download>`(blob:/data:) 요청도 `BRIDGE_JS` 가 가로채 같은 경로로 저장합니다.
- **뒤로가기**: `window.__handleAndroidBack()` 로 시트 → 뷰어 → 도구 패널 순으로 한 단계씩 닫고, 첫 화면에서 두 번 누르면 종료.
- 안드로이드 15+ 엣지-투-엣지: 인셋(상태바·내비바·키보드)은 부모 `FrameLayout` padding 으로 적용해 WebView 의 실제 높이가 줄어들게 합니다.

## 빌드 방법

```bash
# 1) 웹 번들 먼저 빌드 (dist/ 갱신)
cd ../Tos_docviewer && PATH=/workspace/.work/node/node-v20.18.1-linux-x64/bin:$PATH npx vite build

# 2) APK 빌드 (preBuild 가 dist/ → app/src/main/assets/www 로 자동 동기화)
cd ../android-docviewer
export JAVA_HOME=/workspace/.work/jdk
export ANDROID_HOME=/workspace/.work/sdk
export FILEVIEW_KEYSTORE_PROPERTIES=/workspace/downloads/fileview-keystore.properties
/workspace/.work/gradle-8.13/bin/gradle assembleRelease --no-daemon
```

- 산출물: `app/build/outputs/apk/release/app-release.apk` → `fileview_android_test.apk` 로 복사 (v1.1.1: versionCode 7 · versionName 1.1.1 — PDF 열자마자 검색창 기본 노출)
- 업로드 키: `downloads/fileview-upload.jks` (`alias upload`, 새로 만든 전용 키) · 비밀번호는 `downloads/fileview-keystore.properties` (저장소에 커밋하지 않음, 600 권한). **분실하면 같은 패키지로 업데이트할 수 없으니 백업 필수**
- 아이콘: `res/mipmap-*/ic_launcher(.png/_round.png/_foreground.png)` + `mipmap-anydpi-v26/*.xml` (적응형 배경 `#0F2C6B`). 플레이 스토어용 512px 아이콘 `downloads/fileview_play_icon_512.png`, 토스 콘솔용 600px 로고 `downloads/fileview_logo_600.png`.

## 폴더 구조

```
android-docviewer/
  build.gradle · settings.gradle · gradle.properties · local.properties
  app/build.gradle                 (applicationId com.jshi.fileview, syncWebAssets 태스크)
  app/src/main/AndroidManifest.xml (ACTION_VIEW / ACTION_SEND 인텐트 필터)
  app/src/main/java/com/jshi/fileview/MainActivity.java
  app/src/main/res/values|xml|mipmap-* ...
  app/src/main/assets/www/         (빌드 시 동기화: index.html + assets/ + vendor/)
```
