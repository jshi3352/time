import { defineConfig } from "vite";

/**
 * 동네톡 토스 미니앱 빌드 설정.
 * · 앱 본문(app.js·styles.css·폰트·아이콘)은 dtalk-server/public/ 의 웹 버전과 같은 파일을 그대로 쓴다.
 * · index.html 만 토스 미니앱 전용(토스 브리지 스크립트·__DTALK_TOSS_MINIAPP__ 포함)이다.
 * · 번들 안 어디에도 외부 CDN 요청이 없어야 한다(폰트 자체 호스팅 포함).
 */
export default defineConfig({
  base: "./",
  publicDir: false,
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2019",
    cssCodeSplit: false,
  },
  server: { host: "127.0.0.1", port: 5182, strictPort: true },
});
