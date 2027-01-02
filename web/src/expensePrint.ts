import { esc, openPrint } from "./print";
import { Cell, Col, downloadPdf, TableDoc } from "./pdfTable";

/** 有預付的列：總額、已預付（不含這次），以及選了哪幾筆預付。 */
export interface PrintPrepay { total: number; prior: number; refs: { id: string; date: string; description: string; item: string; amount: number }[] }
/** 一列：一個案子的一個項目。一項分攤到多個專案時，每個專案各一列；預付資料只放在第一列，合計才不會重複。 */
export interface PrintLine { key: string; date: string; code: string; project: string; item: string; note?: string | null; amount: number; prepay?: PrintPrepay | null; cont?: boolean; rowTotal: number }
export interface PrintClaim {
  /** 請款或報銷：表上的用詞。 */
  word: string;
  description: string; claimant: string; status: string; claimDate: string; supplier?: string; approver?: string; draft?: boolean;
  lines: PrintLine[]; pays: { label: string; amount: number }[];
}

const n = (v: number) => Number(v || 0).toLocaleString("zh-TW");
const d = (v: string) => (v || "").replace(/-/g, "/");
const c = (t: string, sub?: string | null): Cell => ({ t, sub: sub || undefined });

/** 請款彙總表，一筆或多筆請款共用；多筆時多列請款人與申請案清單。只要有一列是預付，就多列出總額、已預付、本次支付、尚未支付。 */
function claimDoc(claims: PrintClaim[], range?: string): TableDoc {
  const one = claims.length === 1 ? claims[0] : null, W = claims[0]?.word || "請款";
  const rows = claims.flatMap(x => x.lines.map(l => ({ ...l, claimant: x.claimant })));
  const pre = rows.some(r => r.prepay);
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const full = (r: PrintLine) => (r.cont ? 0 : r.prepay ? r.prepay.total : r.rowTotal);
  const prior = (r: PrintLine) => (r.cont || !r.prepay ? 0 : r.prepay.prior);
  const left = (r: PrintLine) => (r.cont || !r.prepay ? 0 : r.prepay.total - r.prepay.prior - r.rowTotal);
  // 同一筆預付的前後幾次都在表內時，總額與尚未支付只算最後一次的，已預付只算表外的；合計才會是 總額＝已預付＋本次支付＋尚未支付
  const keys = new Set(rows.map(r => r.key)), later = new Set(rows.flatMap(r => (r.prepay?.refs || []).map(x => x.id)));
  const last = (f: (r: PrintLine) => number) => (r: PrintLine) => (later.has(r.key) ? 0 : f(r));
  const outside = last(r => prior(r) - (r.cont || !r.prepay ? 0 : r.prepay.refs.filter(x => keys.has(x.id)).reduce((s, x) => s + x.amount, 0)));
  const sum = (f: (r: PrintLine) => number) => n(rows.reduce((s, r) => s + f(r), 0));
  const byProject = new Map<string, { code: string; project: string; amount: number }>();
  rows.forEach(r => {
    const key = r.code + "|" + r.project, cur = byProject.get(key) || { code: r.code, project: r.project, amount: 0 };
    cur.amount += r.amount; byProject.set(key, cur);
  });
  const cols: Col[] = [{ label: "費用日期", w: 14 }, { label: "案件編號", w: 13 }, { label: "案名", w: 20 }, { label: "項目", w: 18 },
    ...(one ? [] : [{ label: W + "人", w: 9 }]),
    ...(pre ? [{ label: "總額", w: 11, num: true }, { label: "已預付", w: 11, num: true }, { label: "本次支付", w: 11, num: true }, { label: "尚未支付", w: 11, num: true }] : [{ label: "金額", w: 12, num: true }])];
  const now = new Date(), today = now.getFullYear() + "/" + String(now.getMonth() + 1).padStart(2, "0") + "/" + String(now.getDate()).padStart(2, "0");
  const sections: TableDoc["sections"] = [];
  const refs = rows.filter(r => r.prepay && !r.cont && r.prepay.prior > 0);
  if (refs.length) sections.push({
    title: "已預付明細", cols: [{ label: "項目", w: 24 }, { label: "預付日期", w: 14 }, { label: "預付請款", w: 44 }, { label: "金額", w: 18, num: true }],
    rows: refs.flatMap(r => {
      const known = r.prepay!.refs.reduce((s, x) => s + x.amount, 0), manual = r.prepay!.prior - known;
      return [...r.prepay!.refs.map(x => [c(r.item), c(d(x.date) || "—"), c(x.description), c(n(x.amount))]), ...(manual > 0 ? [[c(r.item), c("—"), c("系統沒有紀錄的已付"), c(n(manual))]] : [])];
    }),
  });
  if (byProject.size > 1) sections.push({ title: "各案小計", cols: [{ label: "案件編號", w: 20 }, { label: "案名", w: 60 }, { label: "金額", w: 20, num: true }],
    rows: [...byProject.values()].map(p => [c(p.code || "—"), c(p.project), c(n(p.amount))]) });
  if (one && one.pays.length) sections.push({ title: "支付方式", cols: [{ label: "支付方式", w: 80 }, { label: "金額", w: 20, num: true }], rows: one.pays.map(p => [c(p.label), c(n(p.amount))]) });
  if (!one) sections.push({ title: "申請案", cols: [{ label: W + "日期", w: 14 }, { label: W + "事由", w: 40 }, { label: W + "人", w: 14 }, { label: "狀態", w: 16 }, { label: "金額", w: 16, num: true }],
    rows: claims.map(x => [c(d(x.claimDate)), c(x.description), c(x.claimant), c(x.status), c(n(x.lines.reduce((s, l) => s + l.amount, 0)))]) });
  const blank = c("");
  return {
    title: W + "彙總表", subtitle: one ? one.description : (range || "") + "　共 " + claims.length + " 筆" + W,
    watermark: one?.draft ? one.status : undefined,
    meta: one ? [[W + "人", one.claimant], [W + "日期", d(one.claimDate)], ["狀態", one.status + (one.approver ? "（核准：" + one.approver + "）" : "")],
      ...(one.supplier ? [["付款對象", one.supplier] as [string, string]] : [])] : [],
    cols, sections, note: rows.some(r => later.has(r.key)) ? "＊ 同一筆預付的前後請款都在表內，合計的總額、已預付、尚未支付只算一次。" : undefined,
    rows: rows.map(r => [c(d(r.date)), c(r.code || "—"), c(r.project), c(r.item, r.note !== r.item ? r.note : ""), ...(one ? [] : [c(r.claimant)]),
      ...(pre ? [c(r.cont ? "" : n(full(r))), c(r.cont ? "" : n(prior(r))), c(n(r.amount)), c(r.cont ? "" : n(left(r)))] : [c(n(r.amount))])]),
    total: [c("合計"), blank, blank, blank, ...(one ? [] : [blank]), ...(pre ? [c(sum(last(full))), c(sum(outside)), c(n(total)), c(sum(last(left)))] : [c(n(total))])],
    sign: [W + "人：＿＿＿＿＿", "主管：＿＿＿＿＿", "會計：＿＿＿＿＿", "製表日期：" + today],
  };
}

const table = (cols: Col[], rows: Cell[][], total?: Cell[]) => {
  const all = cols.reduce((s, x) => s + x.w, 0);
  const tr = (r: Cell[], cls = "") => `<tr${cls}>${r.map((x, i) => `<td${cols[i].num ? ' class="n"' : ""}>${esc(x.t)}${x.sub ? `<div class="d">${esc(x.sub)}</div>` : ""}</td>`).join("")}</tr>`;
  return `<table><colgroup>${cols.map(x => `<col style="width:${(x.w / all * 100).toFixed(1)}%">`).join("")}</colgroup><thead><tr>${cols.map(x => `<th${x.num ? ' class="n"' : ""}>${esc(x.label)}</th>`).join("")}</tr></thead>
    <tbody>${rows.map(r => tr(r)).join("")}${total ? tr(total, ' class="tot"') : ""}</tbody></table>`;
};

/** 直接列印。 */
export function printClaims(claims: PrintClaim[], range?: string): boolean {
  const doc = claimDoc(claims, range);
  return printDoc(doc, doc.title + (claims.length === 1 ? " " + claims[0].description : ""));
}

/** 把表格文件開成列印視窗；請款彙總表和業績結算表共用。 */
export function printDoc(doc: TableDoc, title: string): boolean {
  return openPrint(`<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
    body{font-family:"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;color:#222;margin:32px;font-size:13px}
    h1{font-size:22px;margin:0 0 4px}.top{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:14px}
    .meta{display:grid;grid-template-columns:auto 1fr auto 1fr;gap:4px 12px;margin:0 0 14px}.meta b{color:#555;font-weight:500}
    table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:1px solid #bbb;padding:6px 7px;vertical-align:top;overflow-wrap:anywhere}th{background:#f2f2f2;text-align:left}
    thead{display:table-header-group}tr{break-inside:avoid}
    .n{text-align:right}td:first-child{white-space:nowrap}h2+table td:first-child{white-space:normal}.d{color:#555;font-size:12px;margin-top:2px}.tot td{font-weight:600}
    h2{font-size:15px;margin:18px 0 6px;break-after:avoid}
    .sign{margin-top:44px;white-space:nowrap;display:flex;justify-content:space-between;gap:12px;break-inside:avoid}
    .draft{position:fixed;top:40%;left:0;right:0;text-align:center;font-size:110px;color:rgba(200,0,0,.08);transform:rotate(-20deg);pointer-events:none}
    @page{margin:12mm}@media print{body{margin:0}}
  </style></head><body>${doc.watermark ? `<div class="draft">${esc(doc.watermark)}</div>` : ""}
  <div class="top"><div><h1>${esc(doc.title)}</h1><div>${esc(doc.subtitle)}</div></div><img src="${new URL("./logo.png", location.href).href}" alt="imPR 新動力公關" height="36"></div>
  ${doc.meta.length ? `<div class="meta">${doc.meta.map(([k, v]) => `<b>${esc(k)}</b><span>${esc(v)}</span>`).join("")}</div>` : ""}
  ${table(doc.cols, doc.rows, doc.total.length ? doc.total : undefined)}
  ${doc.note ? `<p class="d">${esc(doc.note)}</p>` : ""}
  ${doc.sections.map(s => `<h2>${esc(s.title)}</h2>${table(s.cols, s.rows)}`).join("")}
  <div class="sign">${doc.sign.map(s => `<span>${esc(s)}</span>`).join("")}</div>
  </body></html>`);
}

/** 下載 PDF 檔。 */
export function pdfClaims(claims: PrintClaim[], range?: string): Promise<void> {
  const one = claims.length === 1 ? claims[0] : null;
  return downloadPdf((claims[0]?.word || "請款") + "彙總表_" + (one ? one.description.slice(0, 40) + "_" + one.claimDate : claims.length + "筆"), claimDoc(claims, range));
}
