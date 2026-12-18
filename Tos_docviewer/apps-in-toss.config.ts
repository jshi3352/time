import { defineConfig } from "@apps-in-toss/web-framework/config";

export default defineConfig({
  // 정식 앱명(2026-12-18 확정): 파일뷰 / fileview
  appName: "fileview",
  webView: {},
  permissions: [],
  webBundleDir: "dist",
  // 도면통 브랜드 컬러(블루프린트 코발트)
  brand: { primaryColor: "#2563EB" },
});
