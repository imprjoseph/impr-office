/**
 * 網頁程式的離線快取：開過一次後，網頁和各頁程式直接從這台裝置讀，不必等 GitHub。
 * - 只存這個網站自己的靜態檔（網頁、程式、樣式、圖），不存任何 API 資料或登入憑證。
 * - 上新版時整批下載完才換；下載不完整就維持舊版。保留前一版，讓還開著的分頁能繼續用。
 * 版本與檔案清單在建置時填入（vite.config.ts）。
 */
const VERSION = "04742f117e43";
const FILES = ["assets/Admin-BPnc-JQI.js","assets/Ai-BVpAE4fc.js","assets/Attendance-DVmhPdAW.js","assets/Dispatch-HW5-fBB0.js","assets/Downloads-ed3rIroj.js","assets/Expenses-CyU4OeAC.js","assets/Media-CtPm33w3.js","assets/Meetings-ZAafGHM0.js","assets/PartTimers-DSzeitER.js","assets/Partners-DKfs0Brh.js","assets/People-CGERS0vY.js","assets/PriceRefs-CszcRF-u.js","assets/Projects-PFr-v0te.js","assets/PublicTenders-CmqpojzP.js","assets/Reports-D3R9gjbN.js","assets/Resources-U0t0eeEB.js","assets/SheetFile-BIKq6CGX.js","assets/Survey-aEngj7tK.js","assets/SurveyLink-CDg4rkdj.js","assets/SurveyPhotoPanel-CsaiaAIt.js","assets/Tenders-ii5e5JcT.js","assets/Timesheet-C64jx9uh.js","assets/constants-GPIQrIkh.js","assets/early-1f5fa7ca.js","assets/expensePrint-BMFSXziq.js","assets/importTemplates-DFndAkBL.js","assets/index-D8IVL123.css","assets/index-d25ih6Mr.js","assets/print-DhnNuXxy.js","logo.png"];
const ENTRY = "assets/index-d25ih6Mr.js"; // 主程式檔名：確認抓到的網頁和這一版是同一版
const PREFIX = "impr-office-static-";
const NAME = PREFIX + VERSION;
const ROOT = new URL("./", self.location.href);

self.addEventListener("install", e => {
  e.waitUntil((async () => {
    const page = await fetch(ROOT, { cache: "reload" });
    const html = await page.clone().text();
    if (!page.ok || !html.includes(ENTRY)) throw new Error("網頁和程式版本不一致，下次再更新");
    const cache = await caches.open(NAME);
    // logo 等檔名不帶版本的檔案要略過瀏覽器快取；帶版本的檔名內容不會變
    await cache.addAll(FILES.map(f => new Request(new URL(f, ROOT), { cache: f.startsWith("assets/") ? "default" : "reload" })));
    await cache.put(ROOT, page);
    await self.skipWaiting();
  })().catch(async err => { await caches.delete(NAME); throw err; }));
});

self.addEventListener("activate", e => {
  e.waitUntil((async () => {
    // caches.keys() 依建立順序：只留這一版和前一版
    const old = (await caches.keys()).filter(k => k.startsWith(PREFIX) && k !== NAME);
    await Promise.all(old.slice(0, -1).map(k => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", e => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== ROOT.origin || !url.pathname.startsWith(ROOT.pathname)) return;
  const rest = url.pathname.slice(ROOT.pathname.length);
  if (e.request.mode === "navigate") {
    if (rest === "" || rest === "index.html") e.respondWith(fromCache(ROOT.href, e.request));
  } else if (FILES.includes(rest) || rest.startsWith("assets/")) {
    e.respondWith(fromCache(url.href, e.request));
  }
});

async function fromCache(key, request) {
  const mine = await (await caches.open(NAME)).match(key, { ignoreVary: true });
  if (mine) return mine;
  // 還開著的舊分頁要的是前一版的檔案
  for (const k of await caches.keys()) {
    if (!k.startsWith(PREFIX) || k === NAME) continue;
    const hit = await (await caches.open(k)).match(key, { ignoreVary: true });
    if (hit) return hit;
  }
  return fetch(request);
}
