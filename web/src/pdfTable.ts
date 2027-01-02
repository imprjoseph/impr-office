/**
 * 把表格文件直接畫成 A4 PDF 下載（不靠瀏覽器的列印視窗，手機也能存）。
 * 用畫布以系統中文字型畫每一頁，再包成 PDF，所以不用另外下載字型或套件；代價是 PDF 裡的字不能反白複製。
 */
export interface Cell { t: string; sub?: string }
export interface Col { label: string; num?: boolean; w: number }
export interface TableDoc {
  title: string; subtitle?: string; watermark?: string; meta: [string, string][];
  cols: Col[]; rows: Cell[][]; total: Cell[]; note?: string;
  sections: { title: string; cols: Col[]; rows: Cell[][] }[];
  sign: string[];
}

const W = 794, H = 1123, M = 45, SCALE = 2; // 96dpi 的 A4，放大兩倍畫
const FONT = '"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif';

function wrap(g: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  for (const para of String(text).split("\n")) {
    let line = "";
    // 英數字串不拆開，中文逐字換行；單一字串就超過欄寬時才逐字拆
    for (const token of para.match(/[A-Za-z0-9.,/%#_-]+|\s+|[^\sA-Za-z0-9.,/%#_-]/gu) || []) {
      const parts = g.measureText(token).width > width ? [...token] : [token];
      for (const p of parts) {
        if (line && g.measureText(line + p).width > width) { out.push(line.trimEnd()); line = p.trimStart(); }
        else line += p;
      }
    }
    out.push(line);
  }
  return out;
}

async function draw(doc: TableDoc): Promise<HTMLCanvasElement[]> {
  const pages: HTMLCanvasElement[] = [];
  let g!: CanvasRenderingContext2D, y = M;
  const logo = await new Promise<HTMLImageElement | null>(ok => {
    const im = new Image(); im.onload = () => ok(im); im.onerror = () => ok(null); im.src = new URL("./logo.png", location.href).href;
    setTimeout(() => ok(null), 3000);
  });
  const font = (size: number, bold = false) => { g.font = (bold ? "600 " : "400 ") + size + "px " + FONT; };
  const text = (s: string, x: number, ty: number, color = "#222") => { g.fillStyle = color; g.fillText(s, x, ty); };
  const newPage = () => {
    const c = document.createElement("canvas"); c.width = W * SCALE; c.height = H * SCALE;
    g = c.getContext("2d")!; g.scale(SCALE, SCALE); g.fillStyle = "#fff"; g.fillRect(0, 0, W, H); g.textBaseline = "top";
    pages.push(c); y = M;
    if (doc.watermark) {
      g.save(); g.translate(W / 2, H * .45); g.rotate(-Math.PI / 9); g.textAlign = "center"; font(110, true);
      text(doc.watermark, 0, -55, "rgba(200,0,0,.08)"); g.restore();
    }
  };
  const table = (cols: Col[], rows: Cell[][], opts: { x?: number; width?: number; bold?: number; head?: boolean } = {}) => {
    const width = opts.width || W - M * 2, sum = cols.reduce((s, c) => s + c.w, 0), ws = cols.map(c => c.w / sum * width), pad = 6;
    const row = (cells: Cell[], kind: "head" | "bold" | "") => {
      const main = kind ? true : false;
      font(12, main); const lines = cells.map((c, i) => wrap(g, c.t, ws[i] - pad * 2));
      font(10.5); const subs = cells.map((c, i) => (c.sub ? wrap(g, c.sub, ws[i] - pad * 2) : []));
      const h = Math.max(...cells.map((_, i) => lines[i].length * 17 + subs[i].length * 15)) + pad * 2;
      if (y + h > H - M - 20) { newPage(); if (kind !== "head" && opts.head !== false) row(cols.map(c => ({ t: c.label })), "head"); }
      let x = M;
      cells.forEach((_, i) => {
        if (kind === "head") { g.fillStyle = "#f2f2f2"; g.fillRect(x, y, ws[i], h); }
        g.strokeStyle = "#bbb"; g.lineWidth = .8; g.strokeRect(x, y, ws[i], h);
        g.textAlign = cols[i].num ? "right" : "left";
        const tx = cols[i].num ? x + ws[i] - pad : x + pad;
        font(12, main); lines[i].forEach((s, k) => text(s, tx, y + pad + k * 17 + 1));
        font(10.5); subs[i].forEach((s, k) => text(s, tx, y + pad + lines[i].length * 17 + k * 15 + 1, "#555"));
        x += ws[i];
      });
      g.textAlign = "left"; y += h;
    };
    if (opts.head !== false) row(cols.map(c => ({ t: c.label })), "head");
    rows.forEach((r, i) => row(r, opts.bold === i ? "bold" : ""));
  };

  newPage();
  if (logo && logo.naturalWidth) { const h = 34, w = h * logo.naturalWidth / logo.naturalHeight; g.drawImage(logo, W - M - w, y, w, h); }
  font(22, true); text(doc.title, M, y); y += 32;
  if (doc.subtitle) { font(13); for (const s of wrap(g, doc.subtitle, W - M * 2)) { text(s, M, y); y += 19; } }
  y += 8;
  const half = (W - M * 2) / 2;
  for (let i = 0; i < doc.meta.length; i += 2) {
    font(12); let h = 0;
    doc.meta.slice(i, i + 2).forEach(([k, v], j) => {
      const x = M + j * half; text(k, x, y, "#555");
      const ls = wrap(g, v, half - 76); ls.forEach((s, m) => text(s, x + 68, y + m * 17)); h = Math.max(h, ls.length * 17);
    });
    y += h + 5;
  }
  y += 8;
  table(doc.cols, doc.total.length ? [...doc.rows, doc.total] : doc.rows, { bold: doc.rows.length });
  if (doc.note) { y += 6; font(10.5); text(doc.note, M, y, "#555"); y += 14; }
  for (const s of doc.sections) {
    y += 16; if (y + 70 > H - M - 20) newPage();
    font(14, true); text(s.title, M, y); y += 24;
    table(s.cols, s.rows);
  }
  y += 40; if (y + 20 > H - M - 20) { newPage(); y += 20; }
  font(12); doc.sign.forEach((s, i) => text(s, M + i * (W - M * 2) / doc.sign.length, y));
  pages.forEach((c, i) => { g = c.getContext("2d")!; font(10.5); g.textAlign = "center"; text(i + 1 + " / " + pages.length, W / 2, H - 34, "#777"); g.textAlign = "left"; });
  return pages;
}

/** 每頁一張 JPEG 的最小 PDF。 */
function toPdf(images: { bytes: Uint8Array; w: number; h: number }[]): Blob {
  const enc = new TextEncoder(), parts: BlobPart[] = [], offsets: number[] = [];
  let pos = 0;
  const put = (d: string | Uint8Array) => { const b = typeof d === "string" ? enc.encode(d) : d; parts.push(b as BlobPart); pos += b.length; };
  const obj = (id: number, body: () => void) => { offsets[id] = pos; put(id + " 0 obj\n"); body(); put("\nendobj\n"); };
  put("%PDF-1.4\n");
  obj(1, () => put("<</Type/Catalog/Pages 2 0 R>>"));
  obj(2, () => put("<</Type/Pages/Count " + images.length + "/Kids[" + images.map((_, i) => 3 + i * 3 + " 0 R").join(" ") + "]>>"));
  images.forEach((im, i) => {
    const p = 3 + i * 3, content = "q 595.28 0 0 841.89 0 0 cm /I Do Q";
    obj(p, () => put(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 595.28 841.89]/Resources<</XObject<</I ${p + 2} 0 R>>>>/Contents ${p + 1} 0 R>>`));
    obj(p + 1, () => put(`<</Length ${content.length}>>\nstream\n${content}\nendstream`));
    obj(p + 2, () => { put(`<</Type/XObject/Subtype/Image/Width ${im.w}/Height ${im.h}/ColorSpace/DeviceRGB/BitsPerComponent 8/Filter/DCTDecode/Length ${im.bytes.length}>>\nstream\n`); put(im.bytes); put("\nendstream"); });
  });
  const start = pos, count = 3 + images.length * 3;
  put("xref\n0 " + count + "\n0000000000 65535 f \n" + offsets.slice(1).map(o => String(o).padStart(10, "0") + " 00000 n \n").join(""));
  put(`trailer\n<</Size ${count}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`);
  return new Blob(parts, { type: "application/pdf" });
}

export const downloadPdf = async (filename: string, doc: TableDoc): Promise<void> => savePages(filename, await draw(doc));

/** 畫好的每一頁包成 PDF 下載。 */
export async function savePages(filename: string, pages: HTMLCanvasElement[]): Promise<void> {
  const images = [];
  for (const c of pages) {
    const blob = await new Promise<Blob>((ok, no) => c.toBlob(b => (b ? ok(b) : no(new Error("這個瀏覽器無法產生 PDF，請改用列印"))), "image/jpeg", .92));
    images.push({ bytes: new Uint8Array(await blob.arrayBuffer()), w: c.width, h: c.height });
  }
  const url = URL.createObjectURL(toPdf(images)), a = document.createElement("a");
  a.href = url; a.download = filename.replace(/[\\/:*?"<>|]/g, "_") + ".pdf";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
