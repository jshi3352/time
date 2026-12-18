import { defineConfig } from "vite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));

/**
 * vendor/ 의 오프라인 번들(pdf-lib, pdfjs, jszip, xlsx, dxf-parser, 한글 글꼴)을
 * dist/vendor 로 그대로 복사한다. index.html 이 `./vendor/...` 상대 경로로 불러 쓰므로
 * 토스 미니앱(.ait)·안드로이드 WebView 자산 어디에서도 그대로 동작한다.
 */
function copyVendorPlugin() {
  return {
    name: "docviewer-copy-vendor",
    closeBundle() {
      const src = path.join(root, "vendor");
      const dst = path.join(root, "dist", "vendor");
      if (fs.existsSync(src)) {
        fs.cpSync(src, dst, { recursive: true });
      }
    },
  };
}

export default defineConfig({
  base: "./",
  publicDir: false,
  plugins: [copyVendorPlugin()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    target: "es2019",
    cssCodeSplit: false,
  },
  server: { host: "127.0.0.1", port: 5181, strictPort: true },
});
