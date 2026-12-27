# 동네톡 Android (`android-dongnetalk`)

홈서버 **`https://dtalk.apexscalping.com/`** 을 WebView 로 직접 불러오는 안드로이드 앱입니다.
공수달력(`android-gongsudiary`)·월급통(`android-wolgeuptong`)·파일뷰(`android-docviewer`)와 같은 Gradle 설정을 따릅니다.

- 앱 이름: **동네톡** (`res/values/strings.xml` → `app_name`)
- 패키지: `com.jshi.dongnetalk` · `versionCode 4` · `versionName "1.0.3"`
- minSdk 24 / targetSdk 36 / compileSdk 36 (build-tools 36.0.0)
- 권한: `INTERNET`, `ACCESS_NETWORK_STATE`, `ACCESS_FINE_LOCATION`, `ACCESS_COARSE_LOCATION`,
  `POST_NOTIFICATIONS`, `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_DATA_SYNC`, `RECEIVE_BOOT_COMPLETED`
- 시작 URL: `https://dtalk.apexscalping.com/` — 웹은 원격이라 서버 배포만으로 앱 재설치 없이 업데이트됩니다.
- v1.0.3: 아바타 재선택·첨부 파일 선택 수정 — `onShowFileChooser` 가 매번 `ValueCallback` 을 정확히 1회 호출(취소·실패·결과누락 포함), `params.getAcceptTypes()` 로 사진(`image/*`)·문서(.pdf/.hwp/.hwpx…) 선택기를 구분, 결과 `clipData` 처리, WebView 캐시 `LOAD_NO_CACHE`(서버 배포 즉시 반영)
- v1.0.2: Google 로그인 외부 브라우저 흐름(`dongnetalk://auth` 딥링크 + 1회용 교환 코드). v1.0.1 기능(백그라운드 알림 WebSocket 서비스·BootReceiver·공유·GPS·파일 선택) 그대로 유지
- `usesCleartextTraffic="false"` (HTTPS 전용)

## Google 로그인 v1.0.2 — 외부 브라우저 + 1회용 교환 코드 (WebView 400 disallowed_useragent 해결)

Android WebView 안에서 Google 계정 화면을 열면 Google 이 `400 disallowed_useragent` 로 막기 때문에,
WebView·외부 브라우저의 쿠키 저장소가 서로 다른 점을 1회용 교환 코드로 잇습니다.

1. WebView 에서 `https://dtalk.apexscalping.com/api/auth/google` 로 이동하려 하면(`shouldOverrideUrlLoading`)
   `?client=android` 를 붙여 **외부 브라우저**(`ACTION_VIEW`, `FLAG_ACTIVITY_NEW_TASK`)로 엽니다.
2. 서버 콜백은 이 흐름(`oauth_states.client = 'android'`)이면 브라우저에 세션 쿠키를 심지 않고
   **90초 · 1회용 교환 코드**를 만들어 `dongnetalk://auth?code=...` 랜딩 페이지로 보냅니다.
3. 앱은 `dongnetalk://auth` 인텐트 필터(`launchMode="singleTask"`, `onNewIntent`)로 돌아와
   코드 형식(`^[A-Za-z0-9_-]{20,128}$`)을 검사한 뒤 WebView 에서
   `https://dtalk.apexscalping.com/api/auth/app-exchange?code=...` 를 엽니다.
4. 서버는 그 코드를 원자적으로 한 번만 소비하고 WebView 에 `dt_sid` 세션 쿠키(HttpOnly·Secure·SameSite=Lax)를 심어 `/` 로 보냅니다.
   쓴 교환 주소는 WebView 뒤로가기 기록에서 지웁니다(`clearHistory`).
- 실패(`dongnetalk://auth?error=...`)나 만료·재사용 코드는 앱으로 돌아가거나 400 안내 페이지를 보여 줍니다.
- 웹/PC 의 Google 로그인(`client` 없음)은 예전과 똑같이 동작합니다.

## 백그라운드 알림 (v1.0.1 — 100% 자체 홈서버, Firebase/FCM 없음)

- **NotificationService** (`foregroundServiceType="dataSync"` 포그라운드 서비스):
  - 웹뷰 로그인 쿠키 `dt_sid` 를 읽어 SharedPreferences(`dongnetalk_native`)에 보관하고,
    **`wss://dtalk.apexscalping.com/ws?token=<dt_sid>`** 에 OkHttp WebSocket 으로 직접 연결합니다.
  - 25초마다 `{"type":"ping"}` 전송(연결 유지), 끊어지면 **5s → 10s → 30s → 60s** 지수 백오프 재연결.
    세션 만료(WS close 4401)면 60초 간격으로 토큰을 다시 확인하고, 로그인 후 토큰이 바뀌면 즉시 재연결합니다.
  - 알림 채널 2개:
    - `dongnetalk_bg` (IMPORTANCE_LOW, 무음) — 상시 표시: `동네톡 백그라운드 알림` / `새 메시지를 기다리는 중이에요`
    - `dongnetalk_msg` (IMPORTANCE_HIGH, 소리·진동·헤드업) — 새 메시지: `동네톡 · <방 이름>` / `<닉네임>: <메시지>`
  - `room_activity` · `message` · `room_invite` 이벤트를 받아 알림을 띄우고, 누르면
    `https://dtalk.apexscalping.com/?room=<roomId>` 로 바로 이동합니다(알림 PendingIntent → MainActivity).
  - **중복 알림 방지**: 앱이 화면에 보이고(Foreground) 그 방을 보고 있으면 생략, 본인 메시지(`mine`/`uid=me`/내 userId) 제외,
    방별 **15초 쿨다운**(초대 60초). 방 이름은 `/api/rooms` 로 캐시하고 모르는 방만 `/api/rooms/<id>` 로 조회합니다.
- **MainActivity 연동**: Android 13+ `POST_NOTIFICATIONS` 런타임 권한 요청(로그인 후 1회),
  `onPageFinished`/`onResume` 에서 `dt_sid` 쿠키를 감지해 서비스 시작·토큰 갱신, 로그아웃 시 서비스 중지.
  `onResume`/`onPause` 와 `history.pushState` 훅(주입 스크립트)으로 현재 열린 방 ID를 서비스에 공유합니다.
  JS 브리지 `AndroidBridge.notifyState()`(`on`/`off`/`permission_denied`/`logged_out`),
  `AndroidBridge.isNativePushActive()` 추가.
- **BootReceiver**: 부팅(`BOOT_COMPLETED`)·앱 업데이트(`MY_PACKAGE_REPLACED`) 후 세션이 있으면 서비스 재시작.
  (Android 15+ 의 dataSync 포그라운드 서비스 6시간/24시간 제한에 걸리면 `onTimeout` 에서 중지되고,
   앱을 다시 열면 MainActivity 가 서비스를 다시 시작합니다. 제조사 절전 최적화에서 예외로 두면 더 안정적입니다.)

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
  - `dtalk.apexscalping.com` → WebView 안에서 계속 (단 `/api/auth/google` 로그인 시작만 외부 브라우저로)
  - 그 밖의 `http(s)` (Google 계정 화면 포함) → 기본 브라우저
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
/workspace/.work/gradle-8.13/bin/gradle assembleRelease --no-daemon
```

- 산출물: `app/build/outputs/apk/release/app-release.apk` → `downloads/dongnetalk_v1.0.3.apk` 로 복사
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
  app/src/main/java/com/jshi/dongnetalk/NotificationService.java  (자체 홈서버 WebSocket 백그라운드 알림)
  app/src/main/java/com/jshi/dongnetalk/BootReceiver.java         (부팅·업데이트 후 서비스 재시작)
  app/src/main/res/drawable/ic_stat_dtalk.xml                   (상태바 알림 아이콘)
  app/src/main/res/values|xml|mipmap-* ...
```
