export const esc = (v: any) => String(v ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));

/**
 * 開新視窗並叫出列印。新視窗會沿用本頁的 CSP（不准內嵌程式），寫在內容裡的 script 不會執行，
 * 所以由這一頁在圖片載好後（最多等 3 秒）呼叫列印。
 */
export function openPrint(html: string): boolean {
  const w = window.open("", "_blank");
  if (!w) { alert("瀏覽器擋住了新視窗，請允許彈出視窗後再按一次。"); return false; }
  w.document.open(); w.document.write(html); w.document.close();
  const started = Date.now();
  const go = () => {
    if (w.closed) return;
    if (Date.now() - started < 3000 && [...w.document.images].some(i => !i.complete)) { setTimeout(go, 150); return; }
    w.focus(); w.print();
  };
  setTimeout(go, 300);
  return true;
}
