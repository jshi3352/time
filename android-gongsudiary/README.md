# 공수달력 — 안드로이드 앱 (Google Play)

`Tos_gongsudiary/index.html` (토스 미니앱 소스) 하나를 그대로 담는 **WebView 래퍼** 앱입니다.
토스 미니앱 빌드(`Tos_gongsudiary/`, `.github/workflows/build-gongsudiary.yml`)와는 완전히 분리되어 있어
이 폴더를 고쳐도 `.ait` 빌드에는 영향이 없습니다.

| 항목 | 값 |
| --- | --- |
| 앱 이름 | 공수달력 |
| 패키지 | `com.gongsudiary.app` |
| versionCode / versionName | 12 / 1.3.6 |
| minSdk / targetSdk / compileSdk | 24 / 36 / 36 |
| 서명 | 업로드 키 `gongsudiary-upload.jks` (alias `upload`) |

## 웹 자산

빌드할 때 Gradle `syncWebAssets` 태스크가 `../Tos_gongsudiary/index.html` 을
`app/src/main/assets/www/index.html` 로 복사하며, `<title>` 만 `공수달력` 으로 바꿉니다.
따라서 앱 화면을 고치려면 **`Tos_gongsudiary/index.html` 을 고치고 다시 빌드**하면 됩니다.
(복사본은 `.gitignore` 대상이라 저장소에 중복 커밋되지 않습니다.)

## 네이티브 처리 (`app/src/main/java/com/gongsudiary/app/MainActivity.java`)

- 자산을 `https://appassets.androidplatform.net` 가상 오리진으로 서빙 → `localStorage` 영구 저장
  (키: `gongsu_diary_prod_v1`, `gongsu_diary_prefs_prod_v1`, 팀 관리 `gongsu_team_prod_v1`)
  - 같은 패키지(`com.gongsudiary.app`)로 덮어쓰기 업데이트해도 앱 데이터 폴더와 오리진이 그대로라
    기존 공수 기록이 유지된다. (`domStorageEnabled(true)`, 주소 변경 금지)
  - `android:allowBackup="true"` 유지. `backup_rules.xml`·`data_extraction_rules.xml` 에
    `app_webview/` 를 포함해 자동 백업·기기 이전에도 WebView 기록이 따라가게 했다.
- 페이지의 `<a download>`(blob:, data:) 저장 요청을 JS 브리지(`AndroidBridge.saveFile`)로 받아
  - 이미지(PNG) → 갤러리 `Pictures/공수달력` + "공유하기" 안내
  - CSV·JSON → 다운로드 폴더
- 사진 선택/촬영(`<input type="file" accept="image/*">`) → 갤러리 선택 + 카메라 촬영(Android 10+)
- 백업 파일 불러오기(`<input type="file" accept=".json">`) → `ACTION_OPEN_DOCUMENT` 문서 선택기로 열기
- 클립보드 복사 브리지(`copyText`), 뒤로가기 시 열린 시트 먼저 닫기
- 팀 정산서 이미지(PNG)·텍스트도 같은 `saveFile` / `copyText` 브리지를 그대로 사용
- Android 15+ 엣지-투-엣지 대응: 인셋(상태바/내비바/키보드)은 **부모 FrameLayout 의 padding** 으로 적용해
  WebView 의 실제 높이가 줄어들게 한다(1.0.1 의 WebView padding 방식은 `100vh`/`position:fixed;bottom:0`
  요소가 내비게이션 바 뒤로 숨는 원인이었다)
- 실행 초기화는 `try/catch`로 감싸, 예기치 않은 오류에도 앱이 바로 종료되지 않고 원인을 화면에 표시
- 권한은 `INTERNET`, `ACCESS_NETWORK_STATE` 만 사용 (저장소 권한 불필요)

## 빌드 방법

필요: JDK 17, Android SDK(platform 36, build-tools 36.0.0), Gradle 8.13, 업로드 키스토어.

```bash
export JAVA_HOME=/workspace/.work/jdk
export ANDROID_HOME=/workspace/.work/sdk
export GONGSU_KEYSTORE_PROPERTIES=/workspace/downloads/gongsudiary-keystore.properties
echo "sdk.dir=$ANDROID_HOME" > local.properties
/workspace/.work/gradle-8.13/bin/gradle assembleRelease bundleRelease
```

산출물:

- `app/build/outputs/apk/release/app-release.apk` (테스트 설치용)
- `app/build/outputs/bundle/release/app-release.aab` (플레이스토어 업로드용)

`keystore.properties` 는 저장소에 커밋하지 않습니다. 없으면 서명 없이(설치 불가) 빌드됩니다.

## 플레이스토어 등록 시 참고

- 업로드: Play Console → 앱 만들기 → 내부 테스트 트랙에 `gongsudiary_playstore.aab` 업로드
- 앱 번들 서명: 업로드 키는 위 `.jks` 하나로 고정. **분실하면 같은 패키지로 업데이트할 수 없으니 백업 필수**
- 스토어 등록정보: 앱 이름 `공수달력`, 아이콘 512×512 (`downloads/gongsudiary_play_icon_512.png`),
  스크린샷은 `downloads/gongsudiary_preview_*.png` 재사용 가능
- 개인정보처리방침 URL: `https://gongsudiary.com/privacy-policy.html`
- 데이터 보안: 모든 기록은 기기 안 `localStorage` 에만 저장, 서버 전송 없음
