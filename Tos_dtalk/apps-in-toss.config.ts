import { defineConfig } from "@apps-in-toss/web-framework/config";

export default defineConfig({
  // 정식 앱명: 동네톡 / 토스 appName: dongnetalk
  appName: "dongnetalk",
  webView: {},
  permissions: [],
  webBundleDir: "dist",
  // 토스 공통 내비게이션 바(미니앱 이름·뒤로가기 버튼)를 그대로 사용한다.
  // 심사 반려(내비게이션 바 뒤로가기와 미니앱 자체 헤더·뒤로가기 버튼 중복) 대응 —
  // 토스 모드(html.toss-mini)에서는 자체 상단 헤더(.topbar)와 채팅방 뒤로가기(#room-back)를 숨긴다.
  navigationBar: {
    withBackButton: true,
    withTitle: true,
  },
  // 동네톡 브랜드 컬러(인디고 블루)
  brand: { primaryColor: "#5C6BFF" },
});
