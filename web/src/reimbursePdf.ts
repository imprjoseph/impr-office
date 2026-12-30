/**
 * 會計用的報銷表（PDF，A4 直式）：照公司「國內出差旅費申請表」的邏輯，
 * 交通、住宿、餐飲、其他四類，各有預算、單據數、實支與小計，最後算出要補給同仁還是要繳回。
 * 只出 PDF（整頁是圖），金額要改就回系統改再重新導出，紙本才會和系統一致。
 */
import { savePages } from "./pdfTable";
import { payLabel, SETTLE } from "./expenseKind";

export const TRIP_TASKS = ["執行", "督導", "場勘", "進撤場", "其他"];
export interface Trip { place: string; groups: { people: string; tasks: string[]; start?: string | null; end?: string | null }[] }
export function tripOf(e: any): Trip | null {
  if (!e?.trip) return null;
  try { const t = typeof e.trip === "string" ? JSON.parse(e.trip) : e.trip; return t && Array.isArray(t.groups) ? t : null; } catch { return null; }
}

export interface FormRow { date: string; item: string; note: string; amount: number; method: string; who: string; voucherType: string; voucherNo: string; sameReceipt: boolean; projects: string }
/** 用到的暫支款：領到多少、預算項目、這次之前報過的與繳回的。 */
export interface FormAdvance { description: string; received: number; returned: number; items: { item: string; note: string; amount: number }[]; before: { description: string; date: string; amount: number; items: { item: string; amount: number }[] }[] }
export interface FormData {
  id: string; description: string; claimant: string; approver: string; date: string; status: string; trip: Trip | null;
  projects: { code: string; name: string; venue: string }[]; rows: FormRow[]; advances: FormAdvance[];
  /** 這筆暫支款報完了（剩的要繳回）；false＝之後還會再報 */
  done: boolean;
}

const SECTIONS = ["交通", "住宿", "餐飲", "其他"];
/** 項目名稱分到哪一類；認不出來的放「其他」。 */
export function sectionOf(item: string): string {
  if (/住宿|旅館|飯店|民宿|[0-9一二三四兩雙單]人房/.test(item)) return "住宿";
  if (/餐|便當|飲|礦泉水|點心|茶|咖啡|誤餐/.test(item)) return "餐飲";
  if (/交通|高鐵|台鐵|臺鐵|火車|計程車|小黃|租車|油資|加油|停車|過路|過橋|國道|捷運|公車|客運|機票|船票|車資|車票|[Uu]ber/.test(item)) return "交通";
  return "其他";
}

const round = (n: number) => Math.round(n * 100) / 100;
const sumOf = <T,>(l: T[], f: (x: T) => number | null | undefined) => round(l.reduce((s, x) => s + (Number(f(x)) || 0), 0));

/** 退補怎麼算：代墊的公司要付，暫支款報完了剩的要繳回；還沒報完就留到下次。 */
export function settleOf(d: FormData) {
  const by = (m: string) => sumOf(d.rows.filter(r => r.method === m), r => r.amount);
  const own = by("同仁代墊"), card = by("公司刷卡"), used = by(SETTLE);
  const received = sumOf(d.advances, a => a.received), before = sumOf(d.advances, a => sumOf(a.before, b => b.amount)), returned = sumOf(d.advances, a => a.returned);
  const left = d.advances.length ? round(received - before - returned - used) : 0;
  const net = round(own - (d.done ? left : 0));
  return { own, card, used, received, before, returned, left, net };
}

type Line = { date: string; item: string; note: string; budget: number | null; before: number | null; papers: number | null; amount: number | null; remark: string };
/** 明細對上預算：同名項目對在一起；有編預算、這次沒花的也列出來。 */
export function linesOf(d: FormData): Line[] {
  const group = (l: { item: string; amount: number }[]) => l.reduce((m, x) => m.set(x.item, round((m.get(x.item) || 0) + x.amount)), new Map<string, number>());
  const budget = group(d.advances.flatMap(a => a.items)), before = group(d.advances.flatMap(a => a.before.flatMap(b => b.items)));
  const take = (m: Map<string, number>, k: string) => { const v = m.get(k) || null; m.delete(k); return v; };
  const papers = (r: FormRow) => (r.sameReceipt || !r.voucherType || r.voucherType === "無憑證" ? 0 : r.voucherNo.split(/[、,，\s]+/).filter(Boolean).length || 1);
  const spent = [...d.rows].sort((a, b) => a.date.localeCompare(b.date)).map(r => ({ date: r.date, item: r.item, note: r.note, budget: take(budget, r.item), before: take(before, r.item), papers: papers(r), amount: r.amount,
    remark: [payLabel(r.method) + (r.who && r.who !== d.claimant ? "：" + r.who : ""), r.sameReceipt ? "與上列同一張單據" : r.voucherType === "無憑證" ? "無憑證" : r.voucherNo, r.projects].filter(Boolean).join("／") }));
  const rest = [...new Set([...budget.keys(), ...before.keys()])].map(item => ({ date: "", item, note: "", budget: budget.get(item) || null, before: before.get(item) || null, papers: null, amount: null, remark: before.get(item) ? "之前已報，這次沒有支出" : "有暫支，這次沒有支出" }));
  return [...spent, ...rest];
}

const W = 794, H = 1123, M = 36, SCALE = 2, FW = W - M * 2;
const FONT = '"PingFang TC","Noto Sans TC","Microsoft JhengHei",sans-serif';
const HEAD = "#eaf1ec", SUB = "#f6f8f6", RESULT = "#fff4d6";
interface Box { t: string; w: number; bg?: string; bold?: boolean; align?: "left" | "center" | "right"; size?: number }

function drawForm(d: FormData): HTMLCanvasElement[] {
  const pages: HTMLCanvasElement[] = [];
  let g!: CanvasRenderingContext2D, y = M;
  const font = (size: number, bold?: boolean) => { g.font = (bold ? "600 " : "400 ") + size + "px " + FONT; };
  const newPage = () => {
    const c = document.createElement("canvas"); c.width = W * SCALE; c.height = H * SCALE;
    g = c.getContext("2d")!; g.scale(SCALE, SCALE); g.fillStyle = "#fff"; g.fillRect(0, 0, W, H); g.textBaseline = "middle"; g.fillStyle = "#222";
    pages.push(c); y = M;
  };
  const wrap = (t: string, width: number) => {
    const out: string[] = [];
    for (const para of String(t || "").split("\n")) {
      let line = "";
      for (const ch of para.match(/[A-Za-z0-9.,%#_-]+|[^A-Za-z0-9.,%#_-]/gu) || []) for (const p of g.measureText(ch).width > width ? [...ch] : [ch]) {
        if (line && g.measureText(line + p).width > width) { out.push(line); line = p.trimStart(); } else line += p;
      }
      out.push(line);
    }
    return out;
  };
  const line = (t: string, size: number, o: { bold?: boolean; color?: string; center?: boolean; gap?: number } = {}) => {
    font(size, o.bold); g.fillStyle = o.color || "#222"; g.textAlign = o.center ? "center" : "left";
    for (const s of wrap(t, FW)) { g.fillText(s, o.center ? W / 2 : M, y + size * .75); y += size * 1.5; }
    y += o.gap || 0;
  };
  const room = (h: number) => { if (y + h > H - M - 26) { newPage(); return true; } return false; };
  const measure = (boxes: Box[], min: number) => Math.max(min, ...boxes.map(b => { font(b.size || 12, b.bold); return wrap(b.t, b.w - 10).length * (b.size || 12) * 1.4 + 10; }));
  const paint = (b: Box, x: number, h: number) => {
    if (b.bg) { g.fillStyle = b.bg; g.fillRect(x, y, b.w, h); }
    g.strokeStyle = "#aaa"; g.lineWidth = .8; g.strokeRect(x, y, b.w, h);
    const size = b.size || 12, step = size * 1.4; font(size, b.bold); g.fillStyle = "#222"; g.textAlign = b.align || "left";
    const ls = wrap(b.t, b.w - 10), tx = b.align === "right" ? x + b.w - 5 : b.align === "center" ? x + b.w / 2 : x + 5;
    ls.forEach((s, i) => g.fillText(s, tx, y + h / 2 + (i - (ls.length - 1) / 2) * step));
  };
  const row = (boxes: Box[], min = 25, from = M) => { const h = measure(boxes, min); let x = from; boxes.forEach(b => { paint(b, x, h); x += b.w; }); y += h; };
  const label = (t: string, w = 62): Box => ({ t, w, bg: HEAD, bold: true, align: "center" });
  const money = (n: number | null | undefined) => (n == null ? "" : n.toLocaleString("en-US"));
  const md = (s?: string | null) => (s ? Number(s.slice(5, 7)) + "/" + Number(s.slice(8, 10)) : "");
  const span = (a?: string | null, b?: string | null) => (a && b && a !== b ? md(a) + " ～ " + md(b) : md(a || b));

  newPage();
  line("新動力公共關係顧問股份有限公司", 18, { bold: true, center: true });
  line(d.trip ? "國內出差旅費報銷表" : "費用報銷表", 18, { bold: true, center: true, gap: 6 });
  const names = d.projects.map(p => [p.code, p.name].filter(Boolean).join(" ")).join("\n") || "不掛專案（公司費用）", half = FW / 2 - 62;
  row([label("申請人"), { t: d.claimant, w: half }, label("報銷日期"), { t: d.date.replace(/-/g, "/"), w: half }]);
  row([label("事由"), { t: d.description, w: FW - 62 }]);
  if (d.trip) {
    row([label("專案"), { t: names, w: half }, label("地點"), { t: d.trip.place || d.projects.map(p => p.venue).filter(Boolean).join("、"), w: half }]);
    row([label("出差人員", FW * .5), label("任務", FW * .28), label("日期", FW * .22)]);
    d.trip.groups.forEach(x => row([{ t: x.people, w: FW * .5 }, { t: x.tasks.join("、"), w: FW * .28, align: "center" }, { t: span(x.start, x.end), w: FW * .22, align: "center" }]));
  } else row([label("專案"), { t: names, w: FW - 62 }]);
  y += 12;

  // 明細：分過幾次報的才有「之前已報」這一欄
  const again = d.advances.some(a => a.before.length), all = linesOf(d), CAT = 44;
  const cols: [string, number, "left" | "center" | "right"][] = [["日期", 46, "center"], ["項目", 88, "left"], ["用途說明", again ? 128 : 168, "left"], ["暫支金額", 66, "right"], ...(again ? [["之前已報", 66, "right"] as [string, number, "right"]] : []), ["單據數", 48, "right"], ["實支金額", 74, "right"]];
  cols.push(["備註", FW - CAT - cols.reduce((s, c) => s + c[1], 0), "left"]);
  const boxes = (v: string[], o: Partial<Box> = {}): Box[] => cols.map((c, i) => ({ t: v[i], w: c[1], align: c[2], ...o }));
  const head = () => row([label("類別", CAT), ...cols.map(c => ({ t: c[0], w: c[1], align: c[2] === "left" ? "center" as const : c[2], bg: HEAD, bold: true }))], 27);
  const nums = (l: Line[]) => [money(sumOf(l, x => x.budget)), ...(again ? [money(sumOf(l, x => x.before))] : []), String(sumOf(l, x => x.papers)), money(sumOf(l, x => x.amount))];
  const sumRow = (t: string, l: Line[], bg: string, from: number) => {
    const w = cols[0][1] + cols[1][1] + cols[2][1], v = nums(l); if (!d.advances.length) v[0] = "";
    row([{ t, w: w + M + CAT - from, bg, bold: true, align: "right" }, ...cols.slice(3, -1).map((c, i) => ({ t: v[i], w: c[1], align: "right" as const, bg, bold: true })), { t: "", w: cols[cols.length - 1][1], bg }], 25, from);
  };
  head();
  SECTIONS.forEach(sec => {
    const list = all.filter(x => sectionOf(x.item) === sec);
    let top = y;
    const cat = () => { const at = y; if (at > top) { y = top; paint({ t: sec, w: CAT, bold: true, align: "center" }, M, at - top); y = at; } };
    const fit = (h: number) => { if (y + h > H - M - 26) { cat(); newPage(); head(); top = y; } };
    (list.length ? list : [null]).forEach(x => {
      const b = boxes(x ? [md(x.date), x.item, x.note, money(x.budget), ...(again ? [money(x.before)] : []), x.papers == null ? "" : String(x.papers), money(x.amount), x.remark] : cols.map(() => ""));
      fit(measure(b, 25)); row(b, 25, M + CAT);
    });
    fit(25); sumRow(sec + "小計", list, SUB, M + CAT); cat();
  });
  if (room(27)) head();
  sumRow("這次合計", all, HEAD, M);
  y += 12;

  // 退補
  const s = settleOf(d), wide = FW - 130;
  const calc = (t: string, n: number, o: Partial<Box> = {}) => { room(30); row([{ t, w: wide, align: "right", ...o }, { t: money(n), w: 130, align: "right", bold: true, ...o }], o.size ? 34 : 24); };
  if (d.advances.length) {
    d.advances.forEach(a => {
      calc("領到的暫支款：" + a.description, a.received, { bg: SUB });
      a.before.forEach((b, i) => calc("減：第 " + (i + 1) + " 次報銷 " + md(b.date) + "　" + b.description, b.amount));
      if (a.returned) calc("減：已繳回", a.returned);
    });
    calc("減：這次沖銷", s.used);
    calc(d.done ? "暫支款剩下，要繳回" : "暫支款剩下，留到下次報銷", s.left, { bg: SUB });
  }
  if (s.card) calc("公司刷卡（公司直接付給銀行，不退給同仁）", s.card);
  if (s.own) calc("同仁代墊（公司要付還）", s.own);
  calc(s.net > 0 ? "須補請：公司要付給同仁" : s.net < 0 ? "應繳回：同仁要還給公司" : "這次不用退補", Math.abs(s.net), { bg: RESULT, bold: true, size: 15 });
  if (d.advances.length) row([label("超出暫支說明", 100), { t: "", w: FW - 100 }], 34);
  y += 10;
  room(4 * 17 + 70);
  ["1. 收據及發票應與活動期間及地點相符。", "2. 收據蓋免用統一發票章（含統編），電子發票要打統編，三聯發票請檢查抬頭、統編是否正確。", "3. 勞務報酬單的具領人資料要填寫完整。", "4. 實際支出不得超出暫支金額；事前漏估而且確有必要的，才能事後補請。"].forEach(t => line(t, 11, { color: "#555" }));
  y += 26; font(13); g.fillStyle = "#222"; g.textAlign = "left";
  ["申請人：", "主管：", "財務："].forEach((t, i) => g.fillText(t, M + i * FW / 3, y));
  const now = new Date(), two = (n: number) => String(n).padStart(2, "0");
  const foot = `系統單號 ${d.id}・${d.status}${d.approver ? "（" + d.approver + "）" : ""}・${now.getFullYear()}/${two(now.getMonth() + 1)}/${two(now.getDate())} ${two(now.getHours())}:${two(now.getMinutes())} 導出・金額以系統為準，手改無效`;
  pages.forEach((c, i) => { g = c.getContext("2d")!; font(9.5); g.fillStyle = "#777"; g.textAlign = "left"; g.fillText(foot, M, H - 30); g.textAlign = "right"; g.fillText(i + 1 + " / " + pages.length, W - M, H - 30); });
  return pages;
}

export function reimbursePdf(d: FormData): Promise<void> {
  const name = "報銷表_" + [d.projects.length === 1 ? d.projects[0].code : "", d.description, d.claimant, d.date.replace(/-/g, "")].filter(Boolean).join("_").replace(/\n/g, " ").slice(0, 80);
  return savePages(name, drawForm(d));
}
