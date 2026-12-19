import { defineConfig } from "@apps-in-toss/web-framework/config";

export default defineConfig({
  // 정식 앱명(2026-12-18 확정): 파일뷰 / fileview
  appName: "fileview",
  webView: {},
  permissions: [],
  webBundleDir: "dist",
  // 토스 공통 내비게이션 바(미니앱 로고·이름·뒤로가기 버튼)를 그대로 사용한다.
  // v1.0.6(2026-12-19): 심사 반려(내비게이션 바 뒤로가기와 미니앱 자체 헤더·뒤로가기 중복) 대응 —
  // 미니앱 안에는 자체 상단 헤더와 자체 뒤로가기 버튼을 두지 않는다.
  navigationBar: {
    withBackButton: true,
    withTitle: true,
  },
  // 도면통 브랜드 컬러(블루프린트 코발트)
  brand: { primaryColor: "#2563EB" },
});
