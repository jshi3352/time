import { defineConfig } from "@apps-in-toss/web-framework/config";

export default defineConfig({
  appName: "wolgeuptong",
  webView: {},
  permissions: [],
  webBundleDir: "dist",
  // 월급통 브랜드 컬러(에메랄드 민트). 토스 앱 안에서 버튼·강조색으로 쓰인다.
  brand: { primaryColor: "#0FA97C" },
});
