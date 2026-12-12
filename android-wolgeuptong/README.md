# 월급통 — 안드로이드 앱 (Google Play)

`Tos_wolgeuptong/index.html` (토스 미니앱 소스) 하나를 그대로 담는 **WebView 래퍼** 앱입니다.
`android-gongsudiary/` 와 같은 Gradle 설정·WebView 구조를 쓰며, 서로 완전히 분리된 프로젝트입니다.

| 항목 | 값 |
| --- | --- |
| 앱 이름 | 월급통 |
| 한 줄 소개 | 주휴수당 · 4대보험 실수령 명세서 |
| 패키지 | `com.wolgeuptong.app` |
| versionCode / versionName | 3 / 1.0.2 |
| minSdk / targetSdk / compileSdk | 24 / 36 / 36 |
| 서명 | 업로드 키 `wolgeuptong-upload.jks` (alias `upload`) |

## 아이콘 (v1.0.2)

새 브랜드 로고(에메랄드 지갑 + 골드 코인)로 다시 만들었습니다. 생성 스크립트:
`.work/make_wolgeuptong_icons_v102.py` (원본 `downloads/wolgeuptong_logo_opt1.png` → 흰 배경 알파 분리)

| 리소스 | 내용 |
| --- | --- |
| `mipmap-*/ic_launcher.png` | 레거시 런처(둥근 사각, 48~192px), 배경 `#F4FAF7` |
| `mipmap-*/ic_launcher_round.png` | 원형 런처 |
| `mipmap-*/ic_launcher_foreground.png` | 어댑티브 전경(투명, 108dp 캔버스, 가운데 66% 안전영역) |
| `values/colors.xml` | `ic_launcher_background` `#F4FAF7` |

## 웹 자산

빌드할 때 Gradle `syncWebAssets` 태스크가 `../Tos_wolgeuptong/index.html` 을
`app/src/main/assets/www/index.html` 로 복사하며, `<title>` 만 `월급통` 으로 바꿉니다.
따라서 앱 화면을 고치려면 **`Tos_wolgeuptong/index.html` 을 고치고 다시 빌드**하면 됩니다.
(복사본은 `.gitignore` 대상이라 저장소에 중복 커밋되지 않습니다.)

## 네이티브 처리 (`app/src/main/java/com/wolgeuptong/app/MainActivity.java`)

- 자산을 `https://appassets.androidplatform.net` 가상 오리진으로 서빙 → `localStorage` 영구 저장
  (키: `wolgeuptong_records_v1` 근무 기록, `wolgeuptong_prefs_v1` 설정)
  - 같은 패키지(`com.wolgeuptong.app`)로 덮어쓰기 업데이트해도 앱 데이터 폴더와 오리진이 그대로라
    기존 근무 기록이 유지된다. (`domStorageEnabled(true)`, 주소 변경 금지)
  - `android:allowBackup="true"` 유지. `backup_rules.xml`·`data_extraction_rules.xml` 에
    `app_webview/` 를 포함해 자동 백업·기기 이전에도 WebView 기록이 따라가게 했다.
- 뒤로가기: 페이지의 `window.__handleAndroidBack()` 을 부릅니다. 도움말·명세서 시트가 열려 있으면
  `'handled'` 로 시트만 닫고, 첫 화면이면 `'exit'` 를 받아 "한 번 더 누르면 앱이 종료돼요" 안내 후 끝냅니다.
  (웹 쪽은 `history.pushState` / `popstate` 로 브라우저 뒤로가기도 같은 순서로 처리합니다.)
- 페이지의 `<a download>`(blob:, data:) 저장 요청을 JS 브리지(`AndroidBridge.saveFile`)로 받아
  이미지(PNG)는 갤러리 `Pictures/월급통`, CSV·JSON 은 다운로드 폴더에 저장
- 클립보드 복사 브리지(`copyText`) — "근무 내역 텍스트 복사"에 사용
- Android 15+ 엣지-투-엣지 대응: 인셋은 **부모 FrameLayout 의 padding** 으로 적용해 WebView 의 실제 높이가 줄어들게 한다
- 실행 초기화는 `try/catch` 로 감싸 예기치 않은 오류에도 앱이 바로 종료되지 않고 원인을 화면에 표시
- 권한은 `INTERNET`, `ACCESS_NETWORK_STATE` 만 사용 (저장소 권한 불필요)

## 빌드 방법

필요: JDK 17, Android SDK(platform 36, build-tools 36.0.0), Gradle 8.13, 업로드 키스토어.

```bash
export JAVA_HOME=/workspace/.work/jdk
export ANDROID_HOME=/workspace/.work/sdk
export WOLGEUP_KEYSTORE_PROPERTIES=/workspace/downloads/wolgeuptong-keystore.properties
echo "sdk.dir=$ANDROID_HOME" > local.properties
/workspace/.work/gradle-8.13/bin/gradle assembleRelease bundleRelease
```

산출물:

- `app/build/outputs/apk/release/app-release.apk` (테스트 설치용)
- `app/build/outputs/bundle/release/app-release.aab` (플레이스토어 업로드용)

`keystore.properties`·`*.jks` 는 저장소에 커밋하지 않습니다(`.gitignore`). 없으면 서명 없이(설치 불가) 빌드됩니다.

## 플레이스토어 등록 시 참고

- 업로드: Play Console → 내부 테스트 트랙에 `wolgeuptong_v102.aab` 업로드 (versionCode 3)
- 앱 번들 서명: 업로드 키는 `wolgeuptong-upload.jks` 하나로 고정.
  **분실하면 같은 패키지(`com.wolgeuptong.app`)로 업데이트할 수 없으니 백업 필수**
- 스토어 등록정보: 앱 이름 `월급통`, 아이콘 512×512 `downloads/wolgeuptong_play_icon_512.png`
- 스크린샷: `downloads/wolgeuptong_preview_*.png`(780×1688) 는 확인용입니다. 플레이 등록용은 9:16 비율(예: 1080×1920)로 다시 캡처해야 합니다
- 데이터 보안: 모든 근무 기록·설정은 기기 안 `localStorage` 에만 저장, 서버 전송 없음
- 개인정보처리방침 URL 은 아직 없음 (공수달력은 `https://gongsudiary.com/privacy-policy.html` 사용)
