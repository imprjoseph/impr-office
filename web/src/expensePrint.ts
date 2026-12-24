import { esc, openPrint } from "./print";

/** 一列：一個案子的一個項目。一項分攤到多個專案時，每個專案各一列。 */
export interface PrintLine { date: string; code: string; project: string; item: string; note?: string | null; amount: number }
export interface PrintClaim { description: string; claimant: string; status: string; claimDate: string; receiptDate: string; supplier?: string; approver?: string; draft?: boolean; lines: PrintLine[] }

const n = (v: number) => Number(v || 0).toLocaleString("zh-TW");
const d = (v: string) => esc((v || "").replace(/-/g, "/"));

/** 請款清單：日期、案件編號、案名、項目、金額。一筆或多筆請款共用；多筆時加請款人，並依案名小計。 */
export function printClaims(claims: PrintClaim[], range?: string): boolean {
  const one = claims.length === 1 ? claims[0] : null;
  const rows = claims.flatMap(c => c.lines.map(l => ({ ...l, claimant: c.claimant })));
  const total = rows.reduce((s, r) => s + r.amount, 0);
  const byProject = new Map<string, { code: string; project: string; amount: number }>();
  rows.forEach(r => {
    const key = r.code + "|" + r.project, cur = byProject.get(key) || { code: r.code, project: r.project, amount: 0 };
    cur.amount += r.amount; byProject.set(key, cur);
  });
  const cols = one ? 5 : 6;
  const now = new Date();
  const today = now.getFullYear() + "/" + String(now.getMonth() + 1).padStart(2, "0") + "/" + String(now.getDate()).padStart(2, "0");
  const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>請款清單${one ? " " + esc(one.description) : ""}</title><style>
    body{font-family:"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;color:#222;margin:32px;font-size:13px}
    h1{font-size:22px;margin:0 0 4px}.top{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:14px}
    .meta{display:grid;grid-template-columns:auto 1fr auto 1fr;gap:4px 12px;margin:0 0 14px}.meta b{color:#555;font-weight:500}
    table{width:100%;border-collapse:collapse}th,td{border:1px solid #bbb;padding:6px 8px;vertical-align:top}th{background:#f2f2f2;text-align:left}
    thead{display:table-header-group}tr{break-inside:avoid}
    .n{text-align:right;white-space:nowrap}.dt{white-space:nowrap}.cd{min-width:92px;overflow-wrap:anywhere}.d{color:#555;font-size:12px;margin-top:2px}.tot td{font-weight:600}
    h2{font-size:15px;margin:18px 0 6px}.sum{width:auto;min-width:50%}
    .sign{margin-top:44px;white-space:nowrap;display:flex;justify-content:space-between;gap:12px;break-inside:avoid}
    .draft{position:fixed;top:40%;left:0;right:0;text-align:center;font-size:110px;color:rgba(200,0,0,.08);transform:rotate(-20deg);pointer-events:none}
    @page{margin:12mm}@media print{body{margin:0}}
  </style></head><body>${one?.draft ? `<div class="draft">${esc(one.status)}</div>` : ""}
  <div class="top"><div><h1>請款清單</h1><div>${one ? esc(one.description) : esc(range || "") + "　共 " + claims.length + " 筆請款"}</div></div><img src="${new URL("./logo.png", location.href).href}" alt="imPR 新動力公關" height="36"></div>
  ${one ? `<div class="meta"><b>請款人</b><span>${esc(one.claimant)}</span><b>請款日期</b><span>${d(one.claimDate)}</span>
    <b>狀態</b><span>${esc(one.status)}${one.approver ? "（核准：" + esc(one.approver) + "）" : ""}</span><b>費用日期</b><span>${d(one.receiptDate)}</span>
    ${one.supplier ? `<b>付款對象</b><span>${esc(one.supplier)}</span>` : ""}</div>` : ""}
  <table><thead><tr><th>日期</th><th>案件編號</th><th>案名</th><th>項目</th>${one ? "" : "<th>請款人</th>"}<th class="n">金額</th></tr></thead>
  <tbody>${rows.map(r => `<tr><td class="dt">${d(r.date)}</td><td class="cd">${esc(r.code || "—")}</td><td>${esc(r.project)}</td><td>${esc(r.item)}${r.note && r.note !== r.item ? `<div class="d">${esc(r.note)}</div>` : ""}</td>${one ? "" : `<td>${esc(r.claimant)}</td>`}<td class="n">${n(r.amount)}</td></tr>`).join("")}
  <tr class="tot"><td colspan="${cols - 1}" class="n">合計</td><td class="n">${n(total)}</td></tr></tbody></table>
  ${byProject.size > 1 ? `<h2>各案小計</h2><table class="sum"><tbody>${[...byProject.values()].map(p => `<tr><td class="cd">${esc(p.code || "—")}</td><td>${esc(p.project)}</td><td class="n">${n(p.amount)}</td></tr>`).join("")}</tbody></table>` : ""}
  <div class="sign"><span>請款人：＿＿＿＿＿</span><span>主管：＿＿＿＿＿</span><span>會計：＿＿＿＿＿</span><span>列印日期：${today}</span></div>
  </body></html>`;
  return openPrint(html);
}
