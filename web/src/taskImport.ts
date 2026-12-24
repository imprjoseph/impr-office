import { Grid } from "./xlsx";

/**
 * 把 Excel 的一張工作表讀成工作清單。表頭寫法各家不同，用常見名稱對應；
 * 找不到負責人、看不懂的日期不擋，留空白並寫在 notes 讓同仁在匯入前看到。
 */
const HEADERS: Record<string, string[]> = {
  title: ["工作項目", "工作名稱", "任務名稱", "專案項目", "任務", "待辦事項", "工作內容", "工作", "項目", "事項", "名稱"],
  category: ["工作分類", "分類", "類別", "大項"],
  owner_account: ["負責人", "負責同仁", "負責人員", "主責", "主辦", "執行人"],
  assistant_account: ["協辦人", "協助人", "協辦"],
  start_date: ["開始日", "開始日期", "起始日", "起始日期"],
  due_date: ["截止日", "截止日期", "截止", "期限", "到期日", "預計完成日", "預計完成日期", "完成期限"],
  priority: ["重要性", "優先順序", "優先", "預設重要性"],
  status: ["狀態", "目前狀態", "執行狀態"],
  waiting_on: ["等待對象"],
  progress_note: ["最新進度", "目前進度", "進度說明"],
  next_step: ["下一步"],
  blocker: ["卡關原因"],
  note: ["備註", "說明"],
};
export const TASK_SHEET_HEADER = ["工作項目", "工作分類", "負責人", "協辦人", "開始日", "截止日", "重要性", "狀態", "備註"];

export const norm = (s: string) => String(s || "").replace(/[（(].*?[）)]/g, "").replace(/[\s*＊:：]/g, "");
const iso = (y: number, m: number, d: number) => {
  const t = new Date(Date.UTC(y, m - 1, d));
  return y >= 1990 && y <= 2100 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : null;
};

/** 日期：Excel 序號、2027/3/1、2027年3月1日、民國 116/3/1；只有月日的取離 ref（活動日期）最近的那一年。 */
export function parseDate(v: string, ref: string): string | null {
  const s = v.trim();
  if (/^\d{5}(\.\d+)?$/.test(s)) return new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(s)) * 864e5).toISOString().slice(0, 10);
  if (/^(19|20)\d{6}$/.test(s)) return iso(+s.slice(0, 4), +s.slice(4, 6), +s.slice(6));
  const full = s.match(/^(?:民國)?\s*(\d{2,4})\s*[\/.\-年]\s*(\d{1,2})\s*[\/.\-月]\s*(\d{1,2})(?!\d)/);
  if (full) { const y = +full[1]; return iso(y < 1000 ? y + 1911 : y, +full[2], +full[3]); }
  const md = s.match(/^(\d{1,2})\s*[\/月]\s*(\d{1,2})(?!\d)/);
  if (!md) return null;
  const y = +ref.slice(0, 4);
  return [y - 1, y, y + 1].map(n => iso(n, +md[1], +md[2])).filter((x): x is string => !!x)
    .sort((a, b) => Math.abs(Date.parse(a) - Date.parse(ref)) - Math.abs(Date.parse(b) - Date.parse(ref)))[0] || null;
}

/** 找表頭列：前 rows 列裡，符合 ok 且對得上最多欄的那一列（上面常有標題、抬頭、說明）。 */
export function findHeader(g: Grid, headers: Record<string, string[]>, ok: (cols: Record<string, number>) => boolean, rows = 20) {
  let best: { at: number; cols: Record<string, number> } | null = null;
  g.grid.slice(0, rows).forEach((row, at) => {
    const heads = Array.from(row, norm);
    const cols: Record<string, number> = {};
    Object.keys(headers).forEach(f => {
      const hit = headers[f].map(h => heads.indexOf(h)).find(i => i >= 0 && !Object.values(cols).includes(i));
      if (hit !== undefined) cols[f] = hit;
    });
    if (ok(cols) && (!best || Object.keys(cols).length > Object.keys(best.cols).length)) best = { at, cols };
  });
  return best as { at: number; cols: Record<string, number> } | null;
}

/** 直向合併儲存格：值只在第一列，回傳合併範圍的值。 */
export function mergedValue(g: Grid, r: number, c: number): string {
  const m = g.merges.find(x => x.c === c && r > x.r1 && r <= x.r2);
  return m ? (g.grid[m.r1]?.[m.c] || "").trim() : "";
}

export interface TaskRow { key: string; record: any; notes: string[] }

export function tasksFromGrid(g: Grid, opts: { people: any[]; options: any; ref: string }): TaskRow[] {
  const h = findHeader(g, HEADERS, c => "title" in c);
  if (!h) return [];
  const { at, cols } = h;
  const person = (v: string) => {
    const k = norm(v).toLowerCase();
    const hit = opts.people.filter(p => [p.name, p.account, p.email].some(x => x && norm(x).toLowerCase() === k));
    return hit.length === 1 ? hit[0].account : null;
  };
  const cell = (r: number, f: string) => (f in cols ? (g.grid[r][cols[f]] || "").trim() : "");
  const out: TaskRow[] = [];
  for (let r = at + 1; r < g.grid.length; r++) {
    const title = cell(r, "title");
    if (!title || title.startsWith("（範例）")) continue;
    const notes: string[] = [];
    const record: any = { title };
    ["category", "waiting_on", "progress_note", "next_step", "blocker", "note"].forEach(f => { const v = cell(r, f); if (v) record[f] = v; });
    // 分類常是合併儲存格：值只在第一列，合併範圍內的其他列也算同一類
    if (!record.category && "category" in cols) {
      const v = mergedValue(g, r, cols.category);
      if (v) record.category = v;
    }
    [["owner_account", "負責人"], ["assistant_account", "協辦人"]].forEach(([f, label]) => {
      const v = cell(r, f);
      if (!v) return;
      const a = person(v);
      if (a) record[f] = a; else notes.push("人員名單找不到" + label + "「" + v + "」，" + (f === "owner_account" ? "改由 PM 負責" : "留空白"));
    });
    [["start_date", "開始日"], ["due_date", "截止日"]].forEach(([f, label]) => {
      const v = cell(r, f);
      if (!v) return;
      const d = parseDate(v, opts.ref);
      if (d) record[f] = d; else notes.push(label + "「" + v + "」看不懂，留空白");
    });
    [["priority", "重要性", opts.options?.priorities], ["status", "狀態", opts.options?.statuses]].forEach(([f, label, list]) => {
      const v = cell(r, f as string);
      if (!v) return;
      if ((list || []).includes(v)) record[f as string] = v; else notes.push(label + "「" + v + "」不在選項內，用預設值");
    });
    out.push({ key: g.name + ":" + r, record, notes });
  }
  return out;
}
