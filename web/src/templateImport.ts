import { PROJECT_TYPES, TASK_PRIORITIES } from "./constants";
import { findHeader, mergedValue, norm } from "./taskImport";
import { Grid } from "./xlsx";

/** 把 Excel 讀成工作範本，並和系統現有的比對：同分類＋項目的更新，沒有的新增。 */
const HEADERS: Record<string, string[]> = {
  title: ["標準工作項目", "工作項目", "工作名稱", "任務名稱", "工作內容", "工作", "項目"],
  category: ["工作分類", "分類", "類別", "大項"],
  offset_days: ["期限", "期限基準", "活動前幾天", "距活動日天數", "天數", "T日"],
  priority: ["重要性", "預設重要性", "優先順序", "優先"],
  role: ["建議負責角色", "負責角色", "角色"],
  project_types: ["適用類型", "適用活動類型", "活動類型", "專案類型"],
  done_criteria: ["完成判斷", "完成標準"],
  tip: ["實務提醒", "提醒", "備註"],
  sort: ["排序", "順序"],
};
export const TEMPLATE_SHEET_HEADER = ["工作分類", "標準工作項目", "期限", "重要性", "建議負責角色", "適用類型", "完成判斷", "實務提醒", "排序"];
export const FIELD_LABEL: Record<string, string> = { offset_days: "期限", priority: "重要性", role: "負責角色", project_types: "適用類型", done_criteria: "完成判斷", tip: "實務提醒", sort: "排序" };

/** 期限：-60、T-60、T+7、T、活動前60天、活動後 7 天、活動當天。 */
export function parseOffset(v: string): number | null {
  const s = v.normalize("NFKC").replace(/[\s日天]/g, "").replace(/[−–—]/g, "-").toUpperCase();
  if (/^(T|活動當|當)$/.test(s)) return 0;
  const m = s.match(/^T?([+-]?\d{1,4})(?:\.0+)?$/);
  if (m) return /^T\d/.test(s) ? null : Number(m[1]) || 0;
  const w = s.match(/^(?:活動)?(前|後)(\d{1,4})$/);
  return w ? (w[1] === "前" ? -Number(w[2]) || 0 : Number(w[2])) : null;
}

const splitTypes = (v: any) => String(v || "").split(/[,、，;；\/\s]+/).filter(Boolean).map(t => (t === "頒獎典禮" ? "典禮" : t));
const typeKey = (v: any) => splitTypes(v).sort().join("、");

export interface TemplateRow {
  key: string; title: string; category: string; record: any;
  kind: "new" | "update" | "same" | "error";
  current?: any; patch?: any; notes: string[];
}

export function templatesFromGrid(g: Grid, existing: any[]): TemplateRow[] {
  const h = findHeader(g, HEADERS, c => "title" in c && ("offset_days" in c || "category" in c));
  if (!h) return [];
  const { at, cols } = h;
  const same = (a: any, b: any) => norm(a).toLowerCase() === norm(b).toLowerCase();
  const nameKey = (t: any) => String(t.category || "").replace(/\s/g, "").toLowerCase() + "|" + String(t.title || "").replace(/\s/g, "").toLowerCase();
  const out: TemplateRow[] = [];

  for (let r = at + 1; r < g.grid.length; r++) {
    const cell = (f: string) => (f in cols ? (g.grid[r][cols[f]] || "").trim() : "");
    const title = cell("title");
    if (!title || title.startsWith("（範例）")) continue;
    const notes: string[] = [], errors: string[] = [];
    const record: any = { title };
    const category = cell("category") || ("category" in cols ? mergedValue(g, r, cols.category) : "");
    if (category) record.category = category;
    ["role", "done_criteria", "tip"].forEach(f => { const v = cell(f); if (v) record[f] = v; });
    const off = cell("offset_days");
    if (off) {
      const n = parseOffset(off);
      if (n === null) errors.push("期限「" + off + "」看不懂，請填 -60 或 T-60"); else record.offset_days = n;
    }
    const pr = cell("priority");
    if (pr) { if (TASK_PRIORITIES.includes(pr)) record.priority = pr; else notes.push("重要性「" + pr + "」不在選項內，沒有帶入"); }
    const so = cell("sort");
    if (so) { if (Number.isFinite(Number(so))) record.sort = Number(so); else notes.push("排序「" + so + "」不是數字，沒有帶入"); }
    const ty = cell("project_types");
    if (ty) {
      if (/^(所有類型|全部類型|所有|全部|通用|不限)$/.test(ty)) record.project_types = null;
      else {
        const bad = splitTypes(ty).filter(t => !PROJECT_TYPES.includes(t));
        if (bad.length) errors.push("適用類型沒有「" + bad.join("、") + "」"); else record.project_types = [...new Set(splitTypes(ty))].join("、");
      }
    }
    out.push({ key: g.name + ":" + r, title, category, record, kind: errors.length ? "error" : "new", notes: [...errors, ...notes] });
  }
  // 欄名寫「活動前…天」又都填正數：當成活動前幾天
  const head = "offset_days" in cols ? String(g.grid[at][cols.offset_days] || "") : "";
  if (/前/.test(head) && !out.some(x => x.record.offset_days < 0)) out.forEach(x => { if (x.record.offset_days > 0) x.record.offset_days = -x.record.offset_days; });

  const inFile: Record<string, number> = {};
  out.forEach(x => { inFile[nameKey(x)] = (inFile[nameKey(x)] || 0) + 1; });
  const used = new Set<string>(), fresh = new Set<string>();
  const fail = (x: TemplateRow, why: string) => { x.kind = "error"; x.notes.unshift(why); };
  let sort = existing.reduce((m, t) => Math.max(m, Number(t.sort) || 0), 0);
  out.forEach(x => {
    if (x.kind === "error") return;
    // 沒寫分類的，用項目名稱找
    const hits = existing.filter(t => (x.category ? nameKey(t) === nameKey(x) : same(t.title, x.title)));
    const typed = "project_types" in x.record;
    let cur = typed ? hits.find(t => typeKey(t.project_types) === typeKey(x.record.project_types)) : undefined;
    if (!cur && hits.length === 1 && inFile[nameKey(x)] === 1) cur = hits[0]; // 只有一筆同名：視為改適用類型
    if (!cur && hits.length && !typed) return fail(x, hits.length > 1 ? "系統有 " + hits.length + " 筆同名，請填適用類型來區分" : "檔案裡有同名的列，請填適用類型來區分");
    if (cur) {
      if (used.has(cur.id)) return fail(x, "和前面的列重複");
      used.add(cur.id);
      const patch: any = {};
      Object.keys(FIELD_LABEL).forEach(f => {
        if (!(f in x.record)) return;
        const a = x.record[f], b = cur![f];
        const eq = f === "project_types" ? typeKey(a) === typeKey(b) : String(a ?? "").replace(/\r\n/g, "\n").trim() === String(b ?? "").replace(/\r\n/g, "\n").trim();
        if (!eq) patch[f] = a;
      });
      x.current = cur; x.patch = patch; x.category = cur.category;
      x.kind = Object.keys(patch).length ? "update" : "same";
      return;
    }
    if (!x.record.category) return fail(x, "缺少工作分類");
    if (x.record.offset_days === undefined) return fail(x, "缺少期限");
    const k = nameKey(x) + "|" + typeKey(x.record.project_types);
    if (fresh.has(k)) return fail(x, "和前面的列重複");
    fresh.add(k);
    if (!x.record.priority) x.record.priority = "中";
    if (x.record.sort === undefined) x.record.sort = ++sort;
  });
  return out;
}
