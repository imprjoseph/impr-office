/**
 * 網頁程式的離線快取（sw.js）與換版。
 * 快取讓網頁立刻打開，但打開的可能是上一版；新版在背景下載完後：
 * 剛打開、還沒開始操作就直接換新版，已經在用的人只看到「系統已更新」按鈕，不會打斷填到一半的內容。
 */
export const UPDATE_EVENT = "impr-update-ready";
const AUTO_RELOAD_MS = 15000;

export function startOfflineCache() {
  if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;
  const openedAt = Date.now();
  let touched = false;
  const touch = () => { touched = true; };
  ["pointerdown", "keydown", "hashchange"].forEach(e => window.addEventListener(e, touch, { once: true, capture: true }));
  let updating = !!navigator.serviceWorker.controller; // 第一次安裝不算換版
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (!updating) { updating = true; return; }
    if (!touched && Date.now() - openedAt < AUTO_RELOAD_MS) location.reload();
    else window.dispatchEvent(new Event(UPDATE_EVENT));
  });
  navigator.serviceWorker.register("./sw.js").then(reg => {
    // 整天開著的分頁：切回來時查一次有沒有新版（最多一小時一次）
    let checked = Date.now();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" || Date.now() - checked < 3600e3) return;
      checked = Date.now();
      reg.update().catch(() => undefined);
    });
  }).catch(() => undefined); // 無痕模式或瀏覽器不支援：照原本方式開
}
