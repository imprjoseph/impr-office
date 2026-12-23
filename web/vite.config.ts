import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// base: "./" 讓建置結果放在 GitHub Pages 的子路徑（/impr-office/）也能載入。
// 本機開發時 CSP 另外允許連到 localhost 的模擬後端（gas/test/dev-server.js）；正式建置不含這一條。
export default defineConfig(({ command, mode }) => {
  const api = process.env.VITE_API_URL || loadEnv(mode, process.cwd()).VITE_API_URL || "";
  const early = readFileSync(new URL("./early.js", import.meta.url), "utf8").replace("__API_URL__", api);
  const earlyFile = "assets/early-" + createHash("sha256").update(early).digest("hex").slice(0, 8) + ".js";
  return {
    plugins: [react(), {
      name: "dev-csp",
      transformIndexHtml: (html: string) => command === "serve"
        ? html.replace("connect-src ", "connect-src http://localhost:8795 ws://localhost:5180 ").replace("script-src 'self'", "script-src 'self' 'unsafe-inline'")
        : html,
    }, {
      // 開站請求先送（early.js）：CSP 不允許行內程式，所以正式版輸出成獨立小檔，排在主程式前面
      name: "early-boot",
      generateBundle() { if (api) (this as any).emitFile({ type: "asset", fileName: earlyFile, source: early }); },
      transformIndexHtml: () => !api ? [] : [command === "serve"
        ? { tag: "script", children: early, injectTo: "head" as const }
        : { tag: "script", attrs: { src: "./" + earlyFile }, injectTo: "head" as const }],
    }],
    base: "./",
  };
});
