import { defineConfig } from "vite";

/**
 * 동네톡 토스 미니앱 빌드 설정.
 * · 앱 본문(app.js·styles.css·폰트·아이콘)은 dtalk-server/public/ 의 웹 버전과 같은 파일을 그대로 쓴다.
 * · index.html 만 토스 미니앱 전용(토스 브리지 스크립트·__DTALK_TOSS_MINIAPP__ 포함)이다.
 * · 번들 안 어디에도 외부 CDN 요청이 없어야 한다(폰트 자체 호스팅 포함).
 */
function tossBundleStripWebPaySdk() {
  // 토스 미니앱 심사 반려(2026-12-28): 번들에 웹용 Toss Payments SDK(js.tosspayments.com)가
  // 들어 있으면 안 된다 — 미니앱에서는 토스페이·인앱 결제만 허용.
  // 웹 서버(dtalk-server/public/app.js)의 결제 기능은 그대로 두고, 토스 번들 빌드에서만
  // 웹 SDK 로더(loadTossSdk·startPointsCharge 구현)를 제외하고 안내 스텁으로 바꾼다.
  const MARK_START = "/* Toss Payments 웹 SDK";
  const MARK_END = "/* 토스 결제창에서 돌아온 경우";
  const STUB = [
    "/* 토스 미니앱 번들 — 웹용 Toss Payments SDK(js.tosspayments.com)는 싣지 않는다. 미니앱 결제는 인앱 결제로 연동 예정 */",
    "  function startPointsCharge() { toast('토스 미니앱에서는 포인트 충전을 준비 중이에요'); }",
    "",
  ].join("\n");
  return {
    name: "toss-bundle-strip-web-pay-sdk",
    enforce: "pre",
    transform(code, id) {
      if (!/[\\/]dtalk-server[\\/]public[\\/]app\.js$/.test(id)) return null;
      const i = code.indexOf(MARK_START);
      const j = code.indexOf(MARK_END);
      if (i === -1 || j <= i) {
        throw new Error("toss-bundle-strip-web-pay-sdk: app.js 에서 Toss Payments SDK 블록을 찾지 못했습니다");
      }
      return { code: code.slice(0, i) + STUB + code.slice(j), map: null };
    },
  };
}

export default defineConfig({
  base: "./",
  publicDir: false,
  plugins: [tossBundleStripWebPaySdk()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2019",
    cssCodeSplit: false,
  },
  server: { host: "127.0.0.1", port: 5182, strictPort: true },
});
