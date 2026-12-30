/**
 * 在瀏覽器裡讀 .xlsx（不用第三方套件）：xlsx 是 zip 包 XML，用瀏覽器內建的 DecompressionStream 解壓、DOMParser 讀 XML。
 * 檔案內容只在使用者的瀏覽器裡處理，再直接送到公司自己的後端，不經過其他服務。
 * 只取儲存格的「值」（文字、數字），公式取計算後的結果，日期序號轉成 yyyy-mm-dd。
 */

export interface SheetRows { name: string; header: string[]; rows: Record<string, string>[] }

export async function unzip(buf: ArrayBuffer): Promise<Record<string, Uint8Array>> {
  const v = new DataView(buf);
  const bytes = new Uint8Array(buf);
  // 找 End of Central Directory
  let eocd = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 65557); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("不是有效的 Excel 檔（.xlsx）");
  const count = v.getUint16(eocd + 10, true);
  let p = v.getUint32(eocd + 16, true);
  const out: Record<string, Uint8Array> = {};
  const dec = new TextDecoder();
  for (let n = 0; n < count; n++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true);
    const csize = v.getUint32(p + 20, true);
    const nameLen = v.getUint16(p + 28, true), extraLen = v.getUint16(p + 30, true), commentLen = v.getUint16(p + 32, true);
    const local = v.getUint32(p + 42, true);
    const name = dec.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (!/^xl\/(workbook\.xml|sharedStrings\.xml|worksheets\/[^/]+\.xml|_rels\/workbook\.xml\.rels)$/.test(name)) continue;
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + csize);
    if (method === 0) out[name] = data;
    else if (method === 8) {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
      out[name] = new Uint8Array(await new Response(stream).arrayBuffer());
    }
  }
  return out;
}

const xml = (b?: Uint8Array) => new DOMParser().parseFromString(b ? new TextDecoder().decode(b) : "<x/>", "application/xml");
const texts = (el: Element) => Array.from(el.getElementsByTagName("t")).map(t => t.textContent || "").join("");

function colIndex(ref: string): number {
  const letters = (ref.match(/^[A-Z]+/) || ["A"])[0];
  return letters.split("").reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
}

/** 一張工作表的原始格子：grid[列][欄]，列序和 Excel 一致（空列是空陣列）；merges 是直向合併的儲存格。 */
export interface Grid { name: string; grid: string[][]; merges: { c: number; r1: number; r2: number }[] }

export async function readGrids(file: File): Promise<Grid[]> {
  const files = await unzip(await file.arrayBuffer());
  const shared = Array.from(xml(files["xl/sharedStrings.xml"]).getElementsByTagName("si")).map(texts);
  const rels: Record<string, string> = {};
  Array.from(xml(files["xl/_rels/workbook.xml.rels"]).getElementsByTagName("Relationship")).forEach(r => { rels[r.getAttribute("Id") || ""] = r.getAttribute("Target") || ""; });
  const sheets = Array.from(xml(files["xl/workbook.xml"]).getElementsByTagName("sheet"));
  return sheets.map(s => {
    const rid = s.getAttribute("r:id") || s.getAttributeNS("http://schemas.openxmlformats.org/officeDocument/2006/relationships", "id") || "";
    const target = rels[rid] || "";
    const path = target.startsWith("/") ? target.slice(1) : "xl/" + target.replace(/^\.\//, "");
    const doc = xml(files[path]);
    const grid: string[][] = [];
    Array.from(doc.getElementsByTagName("row")).forEach(row => {
      const cells: string[] = [];
      Array.from(row.getElementsByTagName("c")).forEach(c => {
        const t = c.getAttribute("t");
        const vEl = c.getElementsByTagName("v")[0];
        let val = t === "inlineStr" ? texts(c) : vEl ? vEl.textContent || "" : "";
        if (t === "s") val = shared[Number(val)] || "";
        cells[colIndex(c.getAttribute("r") || "A")] = val.trim();
      });
      grid[(Number(row.getAttribute("r")) || grid.length + 1) - 1] = Array.from(cells, x => x || "");
    });
    const merges = Array.from(doc.getElementsByTagName("mergeCell")).map(m => {
      const [a, b] = (m.getAttribute("ref") || "").split(":");
      const row = (ref?: string) => Number((ref || "").replace(/\D/g, "")) - 1;
      return { c: colIndex(a), r1: row(a), r2: row(b || a) };
    }).filter(m => m.r2 > m.r1);
    return { name: s.getAttribute("name") || "", grid: Array.from(grid, r => r || []), merges };
  });
}

/** 讀出每個工作表；表頭取「第一列有 3 格以上有值」的那一列，之後的每列轉成 { 表頭: 值 }。 */
export async function readXlsx(file: File): Promise<SheetRows[]> {
  return (await readGrids(file)).map(({ name, grid: all }) => {
    const grid = all.filter(r => r.some(x => x));
    const hi = grid.findIndex(r => r.filter(Boolean).length >= 3);
    if (hi < 0) return { name, header: [], rows: [] };
    const header = grid[hi].map(h => h.trim());
    const rows = grid.slice(hi + 1).map(r => {
      const o: Record<string, string> = {};
      header.forEach((h, i) => { if (h && r[i]) o[h] = r[i]; });
      return o;
    }).filter(o => Object.keys(o).length);
    return { name, header, rows };
  });
}

// ---------- 寫 .xlsx（匯出用；同樣不用第三方套件，檔案只在瀏覽器裡產生） ----------

/** 儲存格：文字、數字，或 { date: "yyyy-mm-dd" }（存成 Excel 日期，可排序篩選）。 */
export type XCell = string | number | null | undefined | { date: string };
export interface XSheet { name: string; header: string[]; rows: XCell[][]; widths?: number[] }

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; }
  return t;
})();
function crc32(b: Uint8Array) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC_TABLE[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

/** 不壓縮的 zip（xlsx 允許），檔案小，夠用。 */
function zip(files: [string, string][]): Blob {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [], central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, text] of files) {
    const nb = enc.encode(name), data = enc.encode(text), crc = crc32(data);
    const local = new Uint8Array(30 + nb.length), lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(6, 0x0800, true);
    lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, nb.length, true);
    local.set(nb, 30);
    const cen = new Uint8Array(46 + nb.length), cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(8, 0x0800, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, nb.length, true);
    cv.setUint32(42, offset, true); cen.set(nb, 46);
    parts.push(local, data); central.push(cen);
    offset += local.length + data.length;
  }
  const size = central.reduce((s, c) => s + c.length, 0);
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
  ev.setUint32(12, size, true); ev.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end] as BlobPart[], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}

export const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
const colName = (i: number) => { let s = ""; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
export const dateSerial = (iso: string) => { const [y, m, d] = iso.slice(0, 10).split("-").map(Number); return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 864e5); };

function sheetXml(s: XSheet) {
  const cell = (v: XCell, ref: string, header = false) => {
    if (v === null || v === undefined || v === "") return "";
    if (typeof v === "number") return Number.isFinite(v) ? `<c r="${ref}" s="3"><v>${v}</v></c>` : "";
    if (typeof v === "object") return /^\d{4}-\d{2}-\d{2}/.test(v.date || "") ? `<c r="${ref}" s="2"><v>${dateSerial(v.date)}</v></c>` : "";
    return `<c r="${ref}" t="inlineStr"${header ? ' s="1"' : ""}><is><t xml:space="preserve">${esc(String(v))}</t></is></c>`;
  };
  const rows = [s.header, ...s.rows].map((r, i) =>
    `<row r="${i + 1}">${r.map((v, j) => cell(v, colName(j) + (i + 1), i === 0)).join("")}</row>`).join("");
  const cols = s.header.map((h, j) => { const w = s.widths?.[j] ?? Math.max(8, Math.min(40, h.length * 2 + 4)); return `<col min="${j + 1}" max="${j + 1}" width="${w}" customWidth="1"/>`; }).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>` +
    `<cols>${cols}</cols><sheetData>${rows}</sheetData>` +
    (s.rows.length ? `<autoFilter ref="A1:${colName(s.header.length - 1)}${s.rows.length + 1}"/>` : "") + `</worksheet>`;
}

const TABLE_STYLES = `<numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy/mm/dd"/></numFmts>` +
      `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
      `<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFE8F0EA"/><bgColor indexed="64"/></patternFill></fill></fills>` +
      `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
      `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
      `<cellXfs count="4"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/>` +
      `<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>`;

/** 產生 .xlsx 並下載：一般清單（第一列表頭、可篩選）。 */
export function downloadXlsx(filename: string, sheets: XSheet[]) {
  saveWorkbook(filename, sheets.map(s => ({ name: s.name, xml: sheetXml(s) })), TABLE_STYLES);
}

/** 把工作表 XML 包成 .xlsx 下載；styles 是 styleSheet 裡 numFmts 到 cellXfs 的內容。 */
export function saveWorkbook(filename: string, sheets: { name: string; xml: string }[], styles: string) {
  const names = sheets.map((s, i) => esc(s.name.replace(/[\\/?*[\]:]/g, " ").slice(0, 31) || "Sheet" + (i + 1)));
  const files: [string, string][] = [
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
      sheets.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join("") + `</Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>` +
      names.map((n, i) => `<sheet name="${n}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("") + `</sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`).join("") +
      `<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
      styles +
      `<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ...sheets.map((s, i) => [`xl/worksheets/sheet${i + 1}.xml`, s.xml] as [string, string]),
  ];
  const url = URL.createObjectURL(zip(files));
  const a = document.createElement("a");
  a.href = url; a.download = filename.endsWith(".xlsx") ? filename : filename + ".xlsx";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
