/**
 * 會計用的報銷表（Excel，A4 直式一頁寬）：照公司「國內出差旅費申請表」的邏輯，
 * 交通、住宿、餐飲、其他四類，各有預算、單據數、實支與小計，最後算出要補給同仁還是要繳回。
 * 金額加總都是公式，會計改了數字會跟著算。
 */
import { dateSerial, esc, saveWorkbook } from "./xlsx";
import { payLabel } from "./expenseKind";

export const TRIP_TASKS = ["執行", "督導", "場勘", "進撤場", "其他"];
export interface Trip { place: string; groups: { people: string; tasks: string[]; start?: string | null; end?: string | null }[] }
export function tripOf(e: any): Trip | null {
  if (!e?.trip) return null;
  try { const t = typeof e.trip === "string" ? JSON.parse(e.trip) : e.trip; return t && Array.isArray(t.groups) ? t : null; } catch { return null; }
}

export interface FormRow { date: string; item: string; note: string; amount: number; method: string; who: string; voucherType: string; voucherNo: string; projects: string }
export interface FormData {
  description: string; claimant: string; date: string; status: string; trip: Trip | null;
  projects: { code: string; name: string; venue: string }[]; rows: FormRow[];
  /** 暫支款申請時列的項目＝預算；沒有沖銷暫支款就是空的 */
  budget: { item: string; note: string; amount: number }[];
  /** 這次可以沖銷的暫支款金額（已扣掉之前報銷沖過的） */
  advance: number;
}

const SECTIONS = ["交通", "住宿", "餐飲", "其他"];
/** 項目名稱分到哪一類；認不出來的放「其他」。 */
export function sectionOf(item: string): string {
  if (/住宿|旅館|飯店|民宿|[0-9一二三四兩雙單]人房/.test(item)) return "住宿";
  if (/餐|便當|飲|礦泉水|點心|茶|咖啡|誤餐/.test(item)) return "餐飲";
  if (/交通|高鐵|台鐵|臺鐵|火車|計程車|小黃|租車|油資|加油|停車|過路|過橋|國道|捷運|公車|客運|機票|船票|車資|車票|[Uu]ber/.test(item)) return "交通";
  return "其他";
}

type Style = "title" | "sub" | "label" | "text" | "center" | "head" | "headNum" | "cat" | "date" | "num" | "subLabel" | "subNum" | "totLabel" | "totNum" | "resLabel" | "resNum" | "note" | "sign" | "plain";
const FONTS = ['<sz val="11"/>', '<b/><sz val="16"/>', '<b/><sz val="11"/>', '<sz val="10"/><color rgb="FF555555"/>', '<b/><sz val="13"/>'];
const FILLS = ["FFEAF1EC", "FFF6F8F6", "FFFFF4D6"]; // 表頭綠、小計灰、結果黃；編號從 2 開始
const XF: Record<Style, { font: number; fill?: number; border: 0 | 1; fmt?: number; h?: string; wrap?: boolean }> = {
  plain: { font: 0, border: 0 }, title: { font: 1, border: 0, h: "center" }, sub: { font: 3, border: 0, h: "center" },
  label: { font: 2, fill: 2, border: 1, h: "center" }, text: { font: 0, border: 1, wrap: true }, center: { font: 0, border: 1, h: "center", wrap: true },
  head: { font: 2, fill: 2, border: 1, h: "center" }, headNum: { font: 2, fill: 2, border: 1, h: "right" }, cat: { font: 2, border: 1, h: "center", wrap: true },
  date: { font: 0, border: 1, fmt: 164, h: "center" }, num: { font: 0, border: 1, fmt: 3 },
  subLabel: { font: 2, fill: 3, border: 1, h: "right" }, subNum: { font: 2, fill: 3, border: 1, fmt: 3 },
  totLabel: { font: 2, fill: 2, border: 1, h: "right" }, totNum: { font: 2, fill: 2, border: 1, fmt: 3 },
  resLabel: { font: 4, fill: 4, border: 1, h: "right" }, resNum: { font: 4, fill: 4, border: 1, fmt: 3 },
  note: { font: 3, border: 0, wrap: true }, sign: { font: 0, border: 0 },
};
const NAMES = Object.keys(XF) as Style[];
const STYLES = `<numFmts count="1"><numFmt numFmtId="164" formatCode="m/d"/></numFmts>` +
  `<fonts count="${FONTS.length}">${FONTS.map(f => `<font>${f}<name val="Microsoft JhengHei"/></font>`).join("")}</fonts>` +
  `<fills count="${FILLS.length + 2}"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>${FILLS.map(c => `<fill><patternFill patternType="solid"><fgColor rgb="${c}"/><bgColor indexed="64"/></patternFill></fill>`).join("")}</fills>` +
  `<borders count="2"><border><left/><right/><top/><bottom/><diagonal/></border><border>${["left", "right", "top", "bottom"].map(x => `<${x} style="thin"><color rgb="FFAAAAAA"/></${x}>`).join("")}<diagonal/></border></borders>` +
  `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
  `<cellXfs count="${NAMES.length}">${NAMES.map(n => { const x = XF[n]; return `<xf numFmtId="${x.fmt || 0}" fontId="${x.font}" fillId="${x.fill || 0}" borderId="${x.border}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="center"${x.h ? ` horizontal="${x.h}"` : ""}${x.wrap ? ' wrapText="1"' : ""}/></xf>`; }).join("")}</cellXfs>`;

type Val = string | number | null | { date: string } | { f: string; v: number | string };
const COLS = "ABCDEFGH", WIDTHS = [8, 9, 15, 27, 11, 8, 13, 27];

export function reimburseSheet(d: FormData): string {
  const rows: string[] = [], merges: string[] = [];
  let n = 0;
  const cell = (c: number, v: Val, st: Style) => {
    const at = `r="${COLS[c]}${n}" s="${NAMES.indexOf(st)}"`;
    if (v === null || v === "") return `<c ${at}/>`;
    if (typeof v === "number") return `<c ${at}><v>${v}</v></c>`;
    if (typeof v === "string") return `<c ${at} t="inlineStr"><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
    if ("date" in v) return /^\d{4}-\d{2}-\d{2}/.test(v.date) ? `<c ${at}><v>${dateSerial(v.date)}</v></c>` : `<c ${at}/>`;
    return typeof v.v === "number" ? `<c ${at}><f>${esc(v.f)}</f><v>${v.v}</v></c>` : `<c ${at} t="str"><f>${esc(v.f)}</f><v>${esc(v.v)}</v></c>`;
  };
  /** 一列：每段 [從哪欄, 到哪欄, 內容, 樣式]，跨欄的自動合併。 */
  const row = (parts: [number, number, Val, Style][], height = 22) => {
    n++;
    const cells: string[] = [];
    parts.forEach(([a, b, v, st]) => { for (let c = a; c <= b; c++) cells.push(cell(c, c === a ? v : null, st)); if (b > a) merges.push(`${COLS[a]}${n}:${COLS[b]}${n}`); });
    rows.push(`<row r="${n}" ht="${height}" customHeight="1">${cells.join("")}</row>`);
    return n;
  };
  // 中文字寬約 2，算要幾行才放得下
  const lines = (s: string, width: number) => String(s || "").split("\n").reduce((t, x) => t + Math.max(1, Math.ceil([...x].reduce((w, ch) => w + (ch.charCodeAt(0) > 255 ? 2 : 1.1), 0) / width)), 0);
  const high = (...x: [string, number][]) => Math.max(22, 6 + 16 * Math.max(...x.map(([s, w]) => lines(s, w))));
  const md = (s?: string | null) => (s ? Number(s.slice(5, 7)) + "/" + Number(s.slice(8, 10)) : "");
  const span = (a?: string | null, b?: string | null) => (a && b && a !== b ? md(a) + " ～ " + md(b) : md(a || b));

  row([[0, 7, "新動力公共關係顧問股份有限公司", "title"]], 28);
  row([[0, 7, d.trip ? "國內出差旅費報銷表" : "費用報銷表", "title"]], 28);
  if (["草稿", "已退回"].includes(d.status)) row([[0, 7, "（" + d.status + "，還不能請款）", "sub"]], 18);
  const names = d.projects.map(p => [p.code, p.name].filter(Boolean).join(" ")).join("\n") || "不掛專案（公司費用）";
  row([[0, 0, "申請人", "label"], [1, 3, d.claimant, "text"], [4, 4, "報銷日期", "label"], [5, 7, d.date.replace(/-/g, "/"), "text"]]);
  row([[0, 0, "事由", "label"], [1, 7, d.description, "text"]], high([d.description, 105]));
  const place = d.trip ? d.trip.place || d.projects.map(p => p.venue).filter(Boolean).join("、") : "";
  row(d.trip ? [[0, 0, "專案", "label"], [1, 3, names, "text"], [4, 4, "地點", "label"], [5, 7, place, "text"]] : [[0, 0, "專案", "label"], [1, 7, names, "text"]], high([names, d.trip ? 48 : 105], [place, 45]));
  if (d.trip?.groups.length) {
    row([[0, 3, "出差人員", "head"], [4, 6, "任務", "head"], [7, 7, "日期", "head"]]);
    d.trip.groups.forEach(g => row([[0, 3, g.people, "text"], [4, 6, g.tasks.join("、"), "center"], [7, 7, span(g.start, g.end), "center"]], high([g.people, 56])));
  }
  n++; // 空一列

  row([[0, 0, "類別", "head"], [1, 1, "日期", "head"], [2, 2, "項目", "head"], [3, 3, "用途說明", "head"], [4, 4, "預算", "headNum"], [5, 5, "單據數", "headNum"], [6, 6, "實支金額", "headNum"], [7, 7, "備註", "head"]], 24);
  // 同名的項目對上預算；預算有列、這次沒花的，也列出來讓會計看得到
  const left = d.budget.map(b => ({ ...b }));
  const takeBudget = (item: string) => { const hit = left.filter(b => b.item === item && b.amount); const sum = hit.reduce((s, b) => s + b.amount, 0); hit.forEach(b => { b.amount = 0; }); return sum || null; };
  const papers = (r: FormRow) => (!r.voucherType || r.voucherType === "無憑證" ? 0 : r.voucherNo.split(/[、,，\s]+/).filter(Boolean).length || 1);
  type Line = { date: string; item: string; note: string; budget: number | null; papers: number | null; amount: number | null; remark: string };
  const spent: Line[] = [...d.rows].sort((a, b) => a.date.localeCompare(b.date)).map(r => ({ date: r.date, item: r.item, note: r.note, budget: takeBudget(r.item), papers: papers(r), amount: r.amount,
    remark: [payLabel(r.method) + (r.who && r.who !== d.claimant ? "：" + r.who : ""), r.voucherType === "無憑證" ? "無憑證" : r.voucherNo, r.projects].filter(Boolean).join("／") }));
  const unused: Line[] = left.filter(b => b.amount).map(b => ({ date: "", item: b.item, note: b.note, budget: b.amount, papers: null, amount: null, remark: "有編預算，這次沒有支出" }));
  const all = [...spent, ...unused], subs: number[] = [], sum = (l: Line[], k: "budget" | "papers" | "amount") => l.reduce((s, x) => s + (x[k] || 0), 0);
  let first = 0;
  SECTIONS.forEach(sec => {
    const list = all.filter(x => sectionOf(x.item) === sec), from = n + 1;
    if (!first) first = from;
    (list.length ? list : [null]).forEach(x => row([[0, 0, sec, "cat"], [1, 1, x?.date ? { date: x.date } : null, "date"], [2, 2, x?.item || "", "text"], [3, 3, x?.note || "", "text"],
      [4, 4, x?.budget ?? null, "num"], [5, 5, x?.papers ?? null, "num"], [6, 6, x?.amount ?? null, "num"], [7, 7, x?.remark || "", "text"]], x ? high([x.item, 14], [x.note, 26], [x.remark, 26]) : 22));
    const to = n;
    const s = (c: string, k: "budget" | "papers" | "amount"): Val => ({ f: `SUM(${c}${from}:${c}${to})`, v: sum(list, k) });
    row([[0, 0, null, "cat"], [1, 3, sec + "小計", "subLabel"], [4, 4, d.budget.length ? s("E", "budget") : null, "subNum"], [5, 5, s("F", "papers"), "subNum"], [6, 6, s("G", "amount"), "subNum"], [7, 7, null, "subLabel"]]);
    merges.push(`A${from}:A${n}`);
    subs.push(n);
  });
  const last = n, add = (c: string) => subs.map(r => c + r).join("+");
  const total = sum(all, "amount"), card = d.rows.filter(r => r.method === "公司刷卡").reduce((s, r) => s + r.amount, 0);
  const tot = row([[0, 3, "合計", "totLabel"], [4, 4, d.budget.length ? { f: add("E"), v: sum(all, "budget") } : null, "totNum"], [5, 5, { f: add("F"), v: sum(all, "papers") }, "totNum"], [6, 6, { f: add("G"), v: total }, "totNum"], [7, 7, null, "totLabel"]], 26);
  const cardRow = row([[0, 5, "減：公司刷卡（公司直接付給銀行，不退給同仁）", "subLabel"], [6, 6, { f: `SUMIF(H${first}:H${last},"公司刷卡*",G${first}:G${last})`, v: card }, "subNum"], [7, 7, null, "text"]]);
  const advRow = row([[0, 5, "減：已領的暫支款", "subLabel"], [6, 6, d.advance, "subNum"], [7, 7, null, "text"]]);
  const net = Math.round((total - card - d.advance) * 100) / 100, F = `G${tot}-G${cardRow}-G${advRow}`;
  const word = net > 0 ? "須補請：公司要付給同仁" : net < 0 ? "應繳回：同仁要還給公司" : "剛好，不用退補";
  row([[0, 5, { f: `IF(${F}>0,"須補請：公司要付給同仁",IF(${F}<0,"應繳回：同仁要還給公司","剛好，不用退補"))`, v: word }, "resLabel"], [6, 6, { f: `ABS(${F})`, v: Math.abs(net) }, "resNum"], [7, 7, "元", "resLabel"]], 30);
  if (d.budget.length) row([[0, 1, "超出預算說明", "label"], [2, 7, null, "text"]], 34);
  n++;
  ["1. 收據及發票應與活動期間及地點相符。",
    "2. 收據蓋免用統一發票章（含統編），電子發票要打統編，三聯發票請檢查抬頭、統編是否正確。",
    "3. 勞務報酬單的具領人資料要填寫完整。",
    "4. 實際支出不得超出預算；事前漏估而且確有必要的，才能事後補請。"].forEach(t => row([[0, 7, t, "note"]], 18));
  n++;
  row([[0, 2, "申請人：", "sign"], [3, 3, "主管：", "sign"], [4, 7, "財務：", "sign"]], 34);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView showGridLines="0" workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="18"/>` +
    `<cols>${WIDTHS.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols><sheetData>${rows.join("")}</sheetData>` +
    `<mergeCells count="${merges.length}">${merges.map(m => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` +
    `<printOptions horizontalCentered="1"/><pageMargins left="0.4" right="0.4" top="0.5" bottom="0.5" header="0.3" footer="0.3"/>` +
    `<pageSetup paperSize="9" orientation="portrait" fitToWidth="1" fitToHeight="0"/></worksheet>`;
}

export function reimburseForm(d: FormData) {
  const name = "報銷表_" + [d.projects.length === 1 ? d.projects[0].code : "", d.description, d.claimant, d.date.replace(/-/g, "")].filter(Boolean).join("_").replace(/[\\/:*?"<>|\n]/g, " ").slice(0, 80);
  saveWorkbook(name, [{ name: d.trip ? "出差旅費報銷表" : "費用報銷表", xml: reimburseSheet(d) }], STYLES);
}
