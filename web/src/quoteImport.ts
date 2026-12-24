import { Grid } from "./xlsx";
import { findHeader, norm } from "./taskImport";

/**
 * 把報價單 Excel 讀成報價項目。報價單常有標題列、合計列、稅額列：
 * 這些列照樣列出來但預設不勾（off），金額才不會重複計算，同仁也看得到略過了什麼。
 */
const HEADERS: Record<string, string[]> = {
  item: ["項目", "品項", "項目名稱", "品名", "服務項目", "報價項目", "工作項目", "名稱", "項目內容", "項目說明", "品名規格", "內容"],
  category: ["科目", "類別", "分類", "大項"],
  spec: ["規格", "尺寸", "規格尺寸"],
  description: ["說明", "項目說明", "內容說明", "內容", "描述"],
  unit_price: ["單價", "報價單價", "對客戶單價"],
  quantity: ["數量"],
  unit: ["單位"],
  discount_price: ["優惠價", "優惠價格", "折扣價", "優惠金額"],
  total: ["總價", "小計", "複價", "金額", "合計", "總計", "報價", "報價金額"],
  cost_unit: ["成本單價", "單位成本"],
  cost_estimate: ["預估成本", "成本", "成本小計", "成本金額"],
  supplier: ["供應商", "廠商", "廠商名稱"],
  note: ["內部備註", "備註"],
};
export const QUOTE_SHEET_HEADER = ["科目", "項目", "規格", "說明", "單價", "數量", "單位", "優惠價", "預估成本", "供應商", "內部備註"];
const MONEY = ["unit_price", "total", "discount_price", "cost_estimate", "cost_unit"];
const TOTAL_ROW = /^(總價|總金額|未稅.*|含稅.*|營業稅.*|稅金|稅額|加值稅.*|.{0,6}(小計|合計|總計))$/;

/** 金額：去掉千分位、$、NT、元；讀不懂回 null。 */
export function parseAmount(v: string): number | null {
  const s = v.replace(/[,，\s$＄元]/g, "").replace(/^(NTD?|TWD)/i, "");
  return /^-?\d+(\.\d+)?(e[+-]?\d+)?$/i.test(s) ? Math.round(Number(s) * 1e6) / 1e6 : null;
}

export interface QuoteRow { key: string; record: any; notes: string[]; off: boolean }

/** 這一項對客戶的金額（和後端 normalizeQuoteLine_ 同一個算法）。 */
export const quoteAmount = (r: any): number => r.discount_price ?? Math.round((r.unit_price || 0) * (r.quantity ?? 1));

export function quoteFromGrid(g: Grid, opts: { categories: string[]; suppliers: any[] }): QuoteRow[] {
  const h = findHeader(g, HEADERS, c => "item" in c && MONEY.some(f => f in c), 40);
  if (!h) return [];
  const { at, cols } = h;
  const cell = (r: number, f: string) => (f in cols ? (g.grid[r][cols[f]] || "").trim() : "");
  // 直向合併的科目、項目：值只在第一列
  const merged = (r: number, f: string) => {
    const m = f in cols ? g.merges.find(x => x.c === cols[f] && r > x.r1 && r <= x.r2 && x.r1 > at) : undefined;
    return cell(r, f) || (m ? cell(m.r1, f) : "");
  };
  const categoryOf = (v: string) => {
    const k = norm(v);
    return k ? opts.categories.find(c => c === k) || opts.categories.find(c => k.includes(c) || (k.length > 1 && c.includes(k))) || null : null;
  };
  const out: QuoteRow[] = [];
  let section: string | null = null;
  for (let r = at + 1; r < g.grid.length; r++) {
    const notes: string[] = [];
    const num: Record<string, number | null> = {};
    let unit = cell(r, "unit");
    [...MONEY, "quantity"].forEach(f => {
      const v = cell(r, f);
      num[f] = null;
      if (!v || /^[-—–]$/.test(v)) return;
      // 數量常寫成「2 場」「1式」
      const q = f === "quantity" ? v.match(/^([\d,.]+)\s*([^\d\s.,]+)$/) : null;
      const n = parseAmount(q ? q[1] : v);
      if (q && n !== null && !unit) unit = q[2];
      if (n === null) notes.push(HEADERS[f][0] + "「" + v + "」不是數字，沒有帶入");
      else if (n < 0) notes.push(HEADERS[f][0] + "是負數，沒有帶入（減項請用「增減項」）");
      else num[f] = n;
    });
    const priced = MONEY.some(f => num[f] !== null);
    const description = cell(r, "description");
    const name = merged(r, "item") || description.split("\n")[0];
    const labels = cell(r, "item") ? [cell(r, "item"), g.grid[r].find(Boolean) || ""] : g.grid[r];
    if (name.startsWith("（範例）")) continue;
    const isTotal = labels.some(x => TOTAL_ROW.test(norm(x)));
    if (!name && !priced && !isTotal) continue;
    const heading = !priced && num.quantity === null && !notes.length && !isTotal;
    if (heading) section = categoryOf(name) || section;

    const rec: any = { item: name || (isTotal ? g.grid[r].find(x => TOTAL_ROW.test(norm(x))) : "（第 " + (r + 1) + " 列沒有項目名稱）") };
    const category = categoryOf(merged(r, "category")) || (heading ? null : section);
    if (category) rec.category = category;
    if (cell(r, "spec")) rec.spec = cell(r, "spec");
    if (description && description !== rec.item) rec.description = description;
    if (unit) rec.unit = unit;
    const memo = cell(r, "note") ? [cell(r, "note")] : [];

    let qty = num.quantity, price = num.unit_price, discount = num.discount_price;
    const total = num.total;
    if (total !== null && price === null) {
      const each = qty ? total / qty : 0;
      if (qty && Number.isInteger(each)) price = each;
      else { if (qty && qty !== 1) memo.push("原檔數量 " + qty); price = total; qty = 1; }
    } else if (total !== null && price !== null && discount === null && Math.abs(total - Math.round(price * (qty ?? 1))) > 1) {
      // 總價對不上單價 × 數量（多半另有天數、場次欄，或打了折）：以檔案的總價為準
      const n = price ? total / price : 0;
      if (n > 0 && Number.isInteger(n)) { notes.push("總價是單價的 " + n + " 倍，數量改成 " + n); qty = n; }
      else if (total < price * (qty ?? 1)) { discount = total; notes.push("總價比單價 × 數量低，存成優惠價"); }
      else { notes.push("總價和單價 × 數量對不上，單價改用總價"); memo.push("原檔單價 " + price + " × " + (qty ?? 1)); price = total; qty = 1; }
    }
    if (price !== null) rec.unit_price = price;
    if (qty !== null) rec.quantity = qty;
    if (discount !== null) rec.discount_price = discount;
    const cost = num.cost_estimate ?? (num.cost_unit !== null ? Math.round(num.cost_unit * (qty ?? 1)) : null);
    if (cost !== null) rec.cost_estimate = cost;
    const vendor = cell(r, "supplier");
    if (vendor) {
      const hit = opts.suppliers.filter(s => norm(s.name).toLowerCase() === norm(vendor).toLowerCase());
      if (hit.length === 1) rec.supplier_id = hit[0].id;
      else { memo.push("廠商：" + vendor); notes.push("供應商名單找不到「" + vendor + "」，寫在內部備註"); }
    }
    if (memo.length) rec.note = memo.join("\n");
    if (isTotal) notes.unshift("像是合計或稅額列，預設不匯入");
    else if (heading) notes.unshift("沒有金額，像是標題列，預設不匯入");
    else if (!name) notes.unshift("沒有項目名稱，預設不匯入");
    out.push({ key: g.name + ":" + r, record: rec, notes, off: isTotal || heading || !name });
  }
  return out;
}
