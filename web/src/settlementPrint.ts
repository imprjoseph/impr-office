import { printDoc } from "./expensePrint";
import { Cell, downloadPdf, TableDoc } from "./pdfTable";

export interface Settlement {
  code: string; name: string; client_name: string | null; pm: string; period_start: string; period_end: string; start_date: string | null; end_date: string | null;
  budget: number; budget_source: string; actual: number; margin: number; margin_rate: number; pending: { count: number; amount: number };
  shares: { role: string; name: string; percent: number }[]; reviewed_by: string; reviewed_at: string;
}

const n = (v: number) => Number(v || 0).toLocaleString("zh-TW"), d = (v: string | null) => (v || "").replace(/-/g, "/"), c = (t: string, sub?: string): Cell => ({ t, sub });
const range = (a: string | null, b: string | null) => (!a ? "—" : !b || a === b ? d(a) : d(a) + "～" + d(b));

/** 業績結算表：資料由後端給，主管確認結案後才拿得到。 */
function settlementDoc(s: Settlement): TableDoc {
  const roles = [...new Set(s.shares.map(x => x.role))], today = new Date().toLocaleDateString("zh-TW");
  return {
    title: "業績結算表", subtitle: s.name,
    meta: [["案名", s.name], ["案件編號", s.code || "—"], ["客戶", s.client_name || "—"], ["PM", s.pm || "—"], ["專案期程", range(s.period_start, s.period_end)], ["活動日期", range(s.start_date, s.end_date)]],
    cols: [{ label: "客戶預算", w: 25, num: true }, { label: "實際支出", w: 25, num: true }, { label: "毛利", w: 25, num: true }, { label: "毛利率", w: 25, num: true }],
    rows: [[c(n(s.budget), s.budget_source), c(n(s.actual)), c(n(s.margin)), c((s.margin_rate * 100).toFixed(1) + "%")]], total: [],
    note: s.pending.count ? "＊ 還有 " + s.pending.count + " 筆送審中的費用，共 " + n(s.pending.amount) + " 元，沒有算進實際支出。" : undefined,
    sections: [{ title: "同仁協助分配", cols: [{ label: "分工", w: 20 }, { label: "同仁", w: 50 }, { label: "比例", w: 30, num: true }],
      rows: [...roles.flatMap(r => s.shares.filter(x => x.role === r).map((x, i) => [c(i ? "" : r), c(x.name), c(x.percent + "%")])), [c("合計"), c(""), c("100%")]] }],
    sign: ["PM：＿＿＿＿＿", "會計：＿＿＿＿＿", "主管：＿＿＿＿＿", "製表日期：" + today],
  };
}

export const printSettlement = (s: Settlement) => printDoc(settlementDoc(s), "業績結算表 " + s.name);
export const pdfSettlement = (s: Settlement) => downloadPdf("業績結算表_" + (s.code ? s.code + "_" : "") + s.name.slice(0, 40), settlementDoc(s));
