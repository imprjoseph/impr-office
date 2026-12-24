import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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
    }, {
      // 離線快取（sw.js）：建置完把這一版的檔案清單填進去；任何檔案內容變了，版本就跟著變
      name: "offline-cache",
      apply: "build" as const,
      writeBundle(opts: { dir?: string }) {
        const dir = opts.dir!;
        const files = (readdirSync(dir, { recursive: true, withFileTypes: true }) as any[])
          .filter(f => f.isFile() && f.name !== "sw.js" && f.name !== ".DS_Store")
          .map(f => join(f.parentPath, f.name).slice(dir.length + 1).split("\\").join("/")).sort();
        const entry = readFileSync(join(dir, "index.html"), "utf8").match(/assets\/index-[^"]+\.js/)![0];
        const hash = createHash("sha256");
        const code = readFileSync(new URL("./sw.js", import.meta.url), "utf8");
        hash.update(code);
        files.forEach(f => hash.update(f).update(readFileSync(join(dir, f))));
        writeFileSync(join(dir, "sw.js"), code
          .replace('"__VERSION__"', JSON.stringify(hash.digest("hex").slice(0, 12)))
          .replace("__FILES__", JSON.stringify(files.filter(f => f !== "index.html")))
          .replace('"__ENTRY__"', JSON.stringify(entry)));
      },
    }],
    base: "./",
  };
});
