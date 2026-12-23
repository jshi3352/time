# 동네톡 Android (`android-dongnetalk`)

홈서버 **`https://dtalk.apexscalping.com/`** 을 WebView 로 직접 불러오는 안드로이드 앱입니다.
공수달력(`android-gongsudiary`)·월급통(`android-wolgeuptong`)·파일뷰(`android-docviewer`)와 같은 Gradle 설정을 따릅니다.

- 앱 이름: **동네톡** (`res/values/strings.xml` → `app_name`)
- 패키지: `com.jshi.dongnetalk` · `versionCode 1` · `versionName "1.0.0"`
- minSdk 24 / targetSdk 36 / compileSdk 36 (build-tools 36.0.0)
- 권한: `INTERNET`, `ACCESS_NETWORK_STATE`, `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`
- 시작 URL: `https://dtalk.apexscalping.com/` — 웹은 원격이라 서버 배포만으로 앱 재설치 없이 업데이트됩니다.
- `usesCleartextTraffic="false"` (HTTPS 전용)

## 기능

- **위치(GPS)**: `ACCESS_FINE/COARSE_LOCATION` 런타임 권한 요청 →
  `WebChromeClient.onGeolocationPermissionsShowPrompt` 에서 승인하면 WebView `navigator.geolocation.getCurrentPosition` 이 동작합니다.
  (앱은 위치를 처음 쓰는 순간 — '지역 이동 → 현재 위치' — 에 권한 창을 띄웁니다.)
- **공유하기**: Android WebView 에는 `navigator.share` 가 없습니다. 그래서 페이지 로드 후
  `BRIDGE_JS` 를 주입해 `navigator.share` / `navigator.canShare` 를 `AndroidBridge.share(title, text, url)` 로 연결합니다.
  동네톡의 `공유하기`·`방 공유하기` 를 누르면 안드로이드 기본 공유 창(`ACTION_SEND`)이 열립니다.
  **`dtalk-server/public/` 웹 코드는 수정하지 않았습니다** (앱의 WebView 주입 스크립트로만 처리).
  - 같은 주입 스크립트가 `sms:`·`tel:`·`mailto:`·`kakaotalk:`·`intent:` 링크 클릭을 가로채 `AndroidBridge.openExternal(url)` 로 넘기고,
    `navigator.clipboard.writeText` 를 `AndroidBridge.copyText` 로 연결합니다.
- **외부 링크**: `shouldOverrideUrlLoading` 에서
  - `dtalk.apexscalping.com` → WebView 안에서 계속
  - `accounts.google.com` 등 Google 계정 인증 화면 → WebView 안에서 계속(로그인 리다이렉트로 세션 쿠키가 앱에 남게)
  - 그 밖의 `http(s)` → 기본 브라우저
  - `sms:` → `ACTION_SENDTO smsto:` (문자 앱), `tel:` → `ACTION_DIAL`, `mailto:` → `ACTION_SENDTO`,
    `intent:` → `Intent.parseUri`(+`browser_fallback_url`), `kakaotalk:` 등 → 해당 기본 앱
- **뒤로가기**: `window.__dtalkHandleBack()`(웹의 시트·채팅방 닫기) → `webView.canGoBack()` 이면 `goBack()` →
  첫 화면에서 한 번 더 누르면 종료(2초)
- **딥링크(App Link)**: `https://dtalk.apexscalping.com/` VIEW 인텐트 필터(`autoVerify`) — `?room=`·`?area=` 초대 링크를 앱으로 엽니다.
  자동 검증은 서버 `/.well-known/assetlinks.json` 에 이 앱의 서명 SHA-256 지문을 올려야 완성됩니다(없으면 선택 창에 표시).
- **프로필 사진**: `<input type=file accept="image/*">` → 사진 선택기(`onShowFileChooser`)
- **기타**: 서드파티 쿠키 허용(Google OAuth 리다이렉트), CookieManager flush, 오프라인 오류 화면(다시 시도),
  Android 15+ 엣지-투-엣지 인셋 처리, `navigator.share` 의 Google OAuth 대응으로 WebView UA 의 `; wv` 표시 제거

## 빌드 방법

```bash
export JAVA_HOME=/workspace/.work/jdk
export ANDROID_HOME=/workspace/.work/sdk
export GRADLE_USER_HOME=/workspace/.work/gradle-home
export DONGNETALK_KEYSTORE_PROPERTIES=/workspace/downloads/dongnetalk-keystore.properties
cd /workspace/time-repo/android-dongnetalk
/workspace/.work/gradle-8.13/bin/gradle assembleRelease --no-daemon --offline
```

- 산출물: `app/build/outputs/apk/release/app-release.apk` → `downloads/dongnetalk_v1.0.0.apk` 로 복사
  (프로젝트 폴더의 `dongnetalk_android_test.apk` 는 같은 파일의 사본, gitignore 대상)
- 업로드 키: `downloads/dongnetalk-upload.jks` (`alias upload`, 전용 새 키) · 비밀번호는 `downloads/dongnetalk-keystore.properties`
  (저장소에 커밋하지 않음, 600 권한). **분실하면 같은 패키지로 업데이트할 수 없으니 백업 필수**
- 인증서 SHA-256: `CF:CB:D6:72:7C:C1:7C:F9:5F:04:80:17:9C:12:B7:8E:97:43:3C:9E:B4:DA:85:2B:7E:9F:D6:3E:F6:50:4A:23`
  (Asset Link `assetlinks.json` 에 넣을 값)
- 아이콘: `dtalk-server/public/icon-512.png`·`icon-maskable-512.png` 기반
  `res/mipmap-*/ic_launcher(.png/_round.png/_foreground.png/_background.png)` + `mipmap-anydpi-v26/*.xml`.
  플레이 스토어용 512px `downloads/dongnetalk_play_icon_512.png`.

## 폴더 구조

```
android-dongnetalk/
  build.gradle · settings.gradle · gradle.properties · local.properties
  app/build.gradle                 (applicationId com.jshi.dongnetalk)
  app/src/main/AndroidManifest.xml (권한 · App Link intent-filter)
  app/src/main/java/com/jshi/dongnetalk/MainActivity.java
  app/src/main/res/values|xml|mipmap-* ...
```
