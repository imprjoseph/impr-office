import { Fragment, useEffect, useState } from "react";
import { call } from "../api";
import { Badge, Loading, Modal, Page, SavingBadge, Table, Tabs, loadThen, money, preload, shortDate, todayIso, useListSave, useLoad, useLookups, useToast } from "../ui";
import { EXPENSE_LABEL } from "./Dashboard";
import { downloadXlsx, XCell } from "../xlsx";
import { pdfClaims, printClaims, PrintClaim } from "../expensePrint";
import { ProjectPick } from "../ProjectPick";
import { ADVANCE, groupsOf, hrefOf, Kind, kindOfClaim, payLabel, REIMB_METHODS, SETTLE, VENDOR } from "../expenseKind";
import { reimbursePdf, TRIP_TASKS, Trip, tripOf } from "../reimbursePdf";
import { Candidate, chainOf, Prepay, PrepayPanel, priorOf } from "./ExpensePrepay";

/** 明細列。alloc：這一列分攤到哪些專案（只有一個專案時也存成一筆分攤）。 */
interface Alloc { project_id: string | null; budget_line_id?: string | null; amount: number | null }
interface Item {
  /** 費用日期（這一列的發票或收據日期）；舊請款沒有，用整張的費用日期。 */
  date?: string | null;
  item: string; quantity: number | null; unit_price: number | null; unit?: string | null; amount?: number | null; note?: string | null;
  pay_method: string; payer_account?: string | null; advance_date?: string | null; /** 沖銷哪一筆暫支款（那張請款的 id） */ advance_ref?: string | null; voucher_type?: string | null; voucher_no?: string | null;
  project_id?: string | null; budget_line_id?: string | null; alloc?: Alloc[]; split?: boolean;
  /** 有預付：amount 是本次支付，數量 × 單價是總額。payTouched 只在畫面上用：自己改過本次支付就不再自動帶餘額。 */
  prepay?: Prepay | null; payTouched?: boolean;
  /** 和上一列同一張單據（超出暫支款的部分拆出來代墊），單據數不重複算。 */
  same_receipt?: boolean;
}

const PAY_METHODS = [...REIMB_METHODS, VENDOR, ADVANCE];
/** 會計報銷表常用的項目 */
const TRIP_ITEMS = ["高鐵", "計程車", "租車", "油資", "停車費", "住宿", "員工餐費", "活動餐盒", "礦泉水", "影印費"];
const PERSON_METHODS = ["同仁代墊", SETTLE, ADVANCE];
const VOUCHERS = ["發票", "收據", "其他憑證", "無憑證"];
const LEGACY_PAY: Record<string, string> = { "代墊（付給我）": "同仁代墊", "公司卡支付": "公司刷卡", "付給供應商": "付給廠商" };
const PAY_HINT: Record<string, string> = { "同仁代墊": "公司付還給同仁", "公司刷卡": "核對刷卡帳單，不用另外付款", "暫借款": "沖銷該同仁的暫借款", "付給廠商": "公司匯款給廠商", "同仁暫支款": "公司先付給同仁，花完再報銷沖銷；暫支時不計入專案成本" };

/** 這列的總額（數量 × 單價）。 */
const fullTotal = (r: Item) => (r.unit_price != null && r.unit_price !== ("" as any) ? Math.round((Number(r.quantity) || 0) * Number(r.unit_price)) : Number(r.prepay ? r.prepay.total : r.amount) || 0);
/** 這列這次要請的金額：有預付的是本次支付，其他就是總額。 */
const rowTotal = (r: Item) => (r.prepay ? Number(r.amount) || 0 : fullTotal(r));
const blankRow = (me: string, projectId?: string | null, date?: string | null): Item => ({ date: date || todayIso(), item: "", quantity: 1, unit_price: null, note: "", pay_method: "同仁代墊", payer_account: me, voucher_type: "發票", voucher_no: "", project_id: projectId || null, alloc: [] });

/** 各列費用日期的範圍：同一天只寫一天。 */
function datesOf(e: any): string[] {
  const ds = itemsOf(e).map(r => r.date || String(e.receipt_date || "").slice(0, 10)).filter(Boolean).sort() as string[];
  return ds.length && ds[0] !== ds[ds.length - 1] ? [ds[0], ds[ds.length - 1]] : ds.slice(0, 1);
}

/** 讀明細；舊版單筆請款沒有明細，組成一列給畫面用。 */
export function itemsOf(e: any): Item[] {
  if (e?.items) {
    try {
      const v = typeof e.items === "string" ? JSON.parse(e.items) : e.items;
      if (Array.isArray(v)) return v.map((r: Item) => ({ ...r, date: String(r.date || e.receipt_date || "").slice(0, 10) || null, project_id: r.project_id ?? ((r.alloc || []).length === 1 ? r.alloc![0].project_id : null), split: (r.alloc || []).length > 1, payTouched: !!r.prepay }));
    } catch { /* 格式錯就當舊版 */ }
  }
  if (!e) return [];
  return [{
    date: String(e.receipt_date || "").slice(0, 10) || null, item: e.category || "", quantity: 1, unit_price: Number(e.amount) || 0, amount: Number(e.amount) || 0, note: e.description,
    pay_method: LEGACY_PAY[e.payee] || e.payee || "同仁代墊", payer_account: LEGACY_PAY[e.payee] === "同仁代墊" ? e.claimant_account : null,
    voucher_type: e.receipt_no ? "發票" : null, voucher_no: e.receipt_no, project_id: e.project_id,
    alloc: e.project_id ? [{ project_id: e.project_id, budget_line_id: e.budget_line_id, amount: Number(e.amount) || 0 }] : [],
  }];
}

/** 付款計畫與實際付款紀錄（分次付款）。 */
interface PlanRow { kind: string; amount: number | null; due_date?: string | null }
interface Payment { kind?: string | null; amount: number; paid_date: string; voucher_no?: string | null; note?: string | null; by?: string }
const PAY_KINDS = ["預付款", "分次款", "尾款"];
const jsonList = <T,>(v: any): T[] => {
  if (Array.isArray(v)) return v;
  try { const x = v ? JSON.parse(v) : []; return Array.isArray(x) ? x : []; } catch { return []; }
};
const planOf = (e: any) => jsonList<PlanRow>(e?.pay_plan);
const paymentsOf = (e: any) => jsonList<Payment>(e?.payments);
/** 累計已付；以前一次付清的舊資料沒有付款紀錄，已付款就是全額。 */
const paidOf = (e: any): number => (e.paid_amount != null && e.paid_amount !== "" ? Number(e.paid_amount) : e.status === "paid" ? Number(e.amount) || 0 : 0);
const unpaidOf = (e: any): number => (e.status === "approved" ? Math.round(((Number(e.amount) || 0) - paidOf(e)) * 100) / 100 : 0);
const statusLabel = (e: any) => (e.status === "approved" && paidOf(e) > 0 ? "部分付款" : EXPENSE_LABEL[e.status] || e.status);

/** 暫支款的結清狀況（後端 advanceInfo_）。一筆可以分幾次報銷，沒花完的繳回。 */
interface AdvanceInfo { received: number; settled: number; returned: number; left: number; done: boolean; history: { id: string; description: string; date: string; status: string; amount: number; items: { item: string; amount: number }[] }[]; returns: { amount: number; date: string; note?: string | null; by?: string }[] }
const advanceState = (a: AdvanceInfo) => (a.left <= 0 ? "已結清" : (a.done ? "待繳回 " : "未沖銷 ") + money(a.left));

/** 請款日期：舊資料沒有就用送出日或建立日。 */
export const claimDateOf = (e: any): string => String(e?.claim_date || e?.submitted_at || e?.created_at || "").slice(0, 10);

/** 每列分攤到哪些專案（沒分攤就是整列算給該列專案）。 */
const allocsOf = (r: Item): Alloc[] => (r.split ? r.alloc || [] : r.project_id ? [{ project_id: r.project_id, budget_line_id: r.budget_line_id ?? r.alloc?.[0]?.budget_line_id ?? null, amount: rowTotal(r) }] : []);

function summarize(items: Item[]) {
  const byProject = new Map<string, number>();
  const byPay = new Map<string, { method: string; who?: string | null; amount: number }>();
  let unassigned = 0;
  items.forEach(r => {
    const total = rowTotal(r);
    const allocs = allocsOf(r);
    if (!allocs.length) unassigned += total;
    allocs.forEach(a => { if (a.project_id) byProject.set(a.project_id, (byProject.get(a.project_id) || 0) + (Number(a.amount) || 0)); });
    const key = r.pay_method + "|" + (PERSON_METHODS.includes(r.pay_method) ? r.payer_account || "" : "");
    const cur = byPay.get(key) || { method: r.pay_method, who: PERSON_METHODS.includes(r.pay_method) ? r.payer_account : null, amount: 0 };
    cur.amount += total; byPay.set(key, cur);
  });
  return { byProject, byPay: [...byPay.values()], unassigned, total: items.reduce((s, r) => s + rowTotal(r), 0) };
}

function Summary({ items }: { items: Item[] }) {
  const lk = useLookups();
  const s = summarize(items);
  return (
    <div className="exp-summary">
      <div>
        <h4>專案分攤</h4>
        {[...s.byProject].map(([pid, amt]) => <p key={pid}><span>{lk.projectName(pid)}</span><b>{money(amt)}</b></p>)}
        {s.unassigned > 0 && <p className="muted"><span>不掛專案（公司費用）</span><b>{money(s.unassigned)}</b></p>}
      </div>
      <div>
        <h4>支付方式</h4>
        {s.byPay.map(p => <p key={p.method + p.who}><span>{payLabel(p.method)}{p.who ? "：" + lk.nameOf(p.who) : ""}<small className="muted block">{PAY_HINT[p.method]}</small></span><b>{money(p.amount)}</b></p>)}
      </div>
      <div className="exp-total"><span>合計</span><b>{money(s.total)} 元</b></div>
    </div>
  );
}

export default function Expenses({ kind }: { kind: Kind }) {
  const lk = useLookups();
  const W = kind === "reimb" ? "報銷" : "請款", other: Kind = kind === "reimb" ? "pay" : "reimb", OW = kind === "reimb" ? "請款" : "報銷";
  const tabs: [string, string][] = [["mine", "我的" + W]];
  if (lk.can("admin", "manager")) tabs.push(["approve", "待我核准"]);
  if (lk.can("admin", "accountant")) tabs.push(["pay", "待付款"]);
  if (kind === "pay" && lk.can("admin", "accountant")) tabs.push(["advance", "暫支款未結清"]);
  if (lk.can("admin", "manager", "accountant")) tabs.push(["all", "全部"]);
  const [scope, setScope] = useState("mine");
  const expList = useLoad<any[]>("expense.list", { scope });
  const { error, loading } = expList;
  const all = expList.stale ? null : expList.data; // 剛切分頁、新清單還沒回來時，不顯示上一個分頁的內容
  const data = all && all.filter(e => kindOfClaim(e) === kind);
  const elsewhere = scope === "approve" || scope === "pay" ? (all || []).length - (data || []).length : 0; // 另一頁也有要處理的
  const ls = useListSave(expList);
  const [editing, setEditing] = useState<any | null | undefined>(undefined);
  const [draft, setDraft] = useState<any>(null);
  const [viewing, setViewing] = useState<any | null>(null);
  const [paying, setPaying] = useState<any | null>(null);
  const [returning, setReturning] = useState<any | null>(null); // 登記繳回的暫支款
  const toast = useToast();
  const [picking, setPicking] = useState(false); // 選擇要印哪些申請案
  const [submitted, setSubmitted] = useState<any | null>(null); // 剛送出的那筆，問要不要列印
  // 主管、會計的分頁先抓好，切過去就有
  useEffect(() => { tabs.filter(t => t[0] === "approve" || t[0] === "pay").forEach(t => preload("expense.list", { scope: t[0] })); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const save = (record: any, send?: boolean) => {
    const before = editing || null;
    let stored: any = null; // 草稿已存、但送出沒成功時，回到編輯畫面要接著改這一筆，不能再新增一筆
    setEditing(undefined); setDraft(null);
    const optimistic = { ...record, items: JSON.stringify(record.items), amount: record.items.reduce((s: number, r: Item) => s + rowTotal(r), 0) };
    const status = send ? { status: "submitted" } : {};
    ls.save(before, before ? { ...optimistic, ...status } : { status: "draft", claimant_account: lk.me.account, ...optimistic, ...status }, async () => {
      stored = before
        ? await call("expense.update", { id: before.id, expectedUpdatedAt: before.updated_at, patch: record })
        : await call("expense.create", { record });
      return send ? call("expense.submit", { id: stored.id, expectedUpdatedAt: stored.updated_at }) : stored;
    }, {
      ok: send ? "已送出，等待主管核准" : "已儲存草稿", onSaved: send ? rec => rec && setSubmitted(rec) : undefined,
      onFail: () => { setDraft(record); setEditing(stored || before); },
    });
  };
  // 送出、核准、退回、付款：按下就關視窗、列表先改好，背景存檔；沒成功會還原並說明原因
  const NEXT: Record<string, string> = { submit: "submitted", approve: "approved", reject: "rejected" };
  const act = (e: any, action: string, ok: string, needNote?: string) => {
    let note: string | null = null;
    if (needNote) { note = prompt(needNote); if (note === null) return; }
    if (action === "reject" && !note!.trim()) { alert("退回請寫原因，申請人才知道要改什麼"); return; }
    setViewing(null);
    ls.save(e, { status: NEXT[action] }, () => call("expense." + action, { id: e.id, expectedUpdatedAt: e.updated_at, note }),
      { ok, onSaved: action === "submit" ? rec => setSubmitted(rec || { ...e, status: "submitted" }) : undefined });
  };
  // 記一筆付款：付完全部才是已付款，沒付完留在待付款
  const pay = (e: any, p: Payment) => {
    setPaying(null);
    const paid = Math.round((paidOf(e) + p.amount) * 100) / 100, done = paid >= Number(e.amount);
    ls.save(e, { status: done ? "paid" : "approved", paid_amount: paid, payments: JSON.stringify([...paymentsOf(e), p]) },
      () => call("expense.pay", { id: e.id, expectedUpdatedAt: e.updated_at, ...p }),
      { ok: done ? "已付清" : "已記錄付款，還有 " + money(Number(e.amount) - paid) + " 元未付", onFail: () => setPaying(e) });
  };
  const undoPay = (e: any) => {
    const list = paymentsOf(e), last = list[list.length - 1];
    if (!last || !confirm("確定撤銷最後一筆付款（" + shortDate(last.paid_date) + "，" + money(last.amount) + " 元）？")) return;
    setViewing(null);
    ls.save(e, { status: "approved", paid_amount: paidOf(e) - last.amount, payments: JSON.stringify(list.slice(0, -1)) },
      () => call("expense.undoPay", { id: e.id, expectedUpdatedAt: e.updated_at }), { ok: "已撤銷" });
  };
  // 暫支款沒花完，同仁繳回：可以分次繳
  const withAdvance = (a: AdvanceInfo, returns: AdvanceInfo["returns"]) => {
    const returned = returns.reduce((t, x) => t + Number(x.amount), 0);
    return { returns: JSON.stringify(returns), advance: { ...a, returns, returned, left: Math.round((a.received - a.settled - returned) * 100) / 100 } };
  };
  const giveBack = (e: any, p: { amount: number; date: string; note: string | null }) => {
    setReturning(null);
    const next = withAdvance(e.advance, [...e.advance.returns, p]);
    ls.save(e, next, () => call("expense.returnAdvance", { id: e.id, expectedUpdatedAt: e.updated_at, ...p }),
      { ok: next.advance.left > 0 ? "已登記繳回，還有 " + money(next.advance.left) + " 元" : "已登記繳回，這筆暫支款結清了", onFail: () => setReturning(e) });
  };
  const undoReturn = (e: any) => {
    const list = e.advance.returns as AdvanceInfo["returns"], last = list[list.length - 1];
    if (!last || !confirm("確定撤銷最後一筆繳回（" + shortDate(last.date) + "，" + money(last.amount) + " 元）？")) return;
    setViewing(null);
    ls.save(e, withAdvance(e.advance, list.slice(0, -1)), () => call("expense.undoReturn", { id: e.id, expectedUpdatedAt: e.updated_at }), { ok: "已撤銷" });
  };
  const projectsOf = (e: any) => {
    const ids = [...new Set(itemsOf(e).flatMap(r => allocsOf(r).map(a => a.project_id)).filter(Boolean))] as string[];
    return ids.length > 1 ? "分攤 " + ids.length + " 個專案：" + ids.map(id => lk.projectName(id)).join("、") : ids.length ? lk.projectName(ids[0]) : "不掛專案";
  };
  const [from, setFrom] = useState(""), [to, setTo] = useState("");
  const inRange = (data || []).filter(e => { const d = claimDateOf(e); return (!from || d >= from) && (!to || d <= to); });
  // 續前筆的請款排在第一筆下面，同一案放在一起
  const ids = new Set(inRange.map(e => e.id));
  const shown = inRange.filter(e => !e.parent_id || !ids.has(e.parent_id)).flatMap(e => [e, ...inRange.filter(c => c.parent_id === e.id).reverse()]);
  const unpaid = shown.reduce((s, e) => s + unpaidOf(e), 0);
  const total = shown.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  // 列印清單：一項一列，分攤到多個專案的每個專案各一列
  const forPrint = (e: any): PrintClaim => ({
    word: W, description: e.description || "", claimant: lk.nameOf(e.claimant_account), status: statusLabel(e), claimDate: claimDateOf(e),
    supplier: lk.suppliers.find(x => x.id === e.supplier_id)?.name || e.payee_name || "",
    approver: ["approved", "paid"].includes(e.status) && e.approver_account ? lk.nameOf(e.approver_account) : "", draft: ["draft", "rejected"].includes(e.status),
    pays: summarize(itemsOf(e)).byPay.map(p => ({ label: payLabel(p.method) + (p.who ? "：" + lk.nameOf(p.who) : ""), amount: p.amount })),
    lines: itemsOf(e).flatMap((r, i) => {
      const p = r.prepay;
      const allocs = allocsOf(r), base = { key: e.id + "#" + i, date: r.date || String(e.receipt_date || "").slice(0, 10), item: r.item, note: r.note, rowTotal: rowTotal(r),
        prepay: p ? { total: fullTotal(r), prior: priorOf(p), refs: p.refs.map(x => ({ id: x.id, date: x.date || "", description: x.description || "", item: x.item || "", amount: x.amount })) } : null };
      return allocs.length ? allocs.map((a, k) => ({ cont: k > 0, ...base, code: lk.projects.find(p => p.id === a.project_id)?.code || "", project: lk.projectName(a.project_id), amount: Number(a.amount) || 0 })) : [{ ...base, cont: false, code: "", project: "不掛專案", amount: rowTotal(r) }];
    }),
  });
  // 整份清單只印已送出的，草稿和退回的不算完成
  const printable = shown.filter(e => !["draft", "rejected"].includes(e.status));
  const slash = (v: string) => v.replace(/-/g, "/");
  const rangeText = (tabs.find(t => t[0] === scope)?.[1] || "") + (from || to ? "　" + slash(from) + "～" + slash(to) : "");
  // 記下印過了：畫面先標好，背景存；沒存成功只是少了標記，不影響印出來的東西
  const markPrinted = (list: any[], printed = true) => {
    const ids = list.filter(e => !["draft", "rejected"].includes(e.status)).map(e => e.id);
    if (!ids.length) return;
    const mark = printed ? { printed_at: new Date().toISOString(), printed_by: lk.me.account } : { printed_at: null, printed_by: null };
    const put = (e: any) => (e && ids.includes(e.id) ? { ...e, ...mark } : e);
    expList.mutate(rows => (rows || []).map(put)); setViewing(put); setSubmitted(put);
    call("expense.markPrinted", { ids, printed }).catch(x => { toast("列印標記沒有存成功：" + x.message, "err"); expList.reload(); });
  };
  const doPrint = (list: any[], range?: string) => { if (printClaims(list.map(forPrint), range)) markPrinted(list); };
  const doPdf = (list: any[], range?: string) => pdfClaims(list.map(forPrint), range).then(() => markPrinted(list), x => alert("沒有產生 PDF：" + x.message));
  // 會計用的報銷表（PDF）：資料一律跟後端拿最新的，金額要改只能回系統改
  const exportForm = async (id: string) => {
    try {
      const { claim: e, advances } = await call<{ claim: any; advances: any[] }>("expense.form", { id });
      const linked = itemsOf(e).flatMap(r => allocsOf(r).map(a => lk.projects.find(p => p.id === a.project_id))).filter(Boolean) as any[];
      const projects = [...new Map(linked.map(p => [p.id, p])).values()];
      await reimbursePdf({
        id: e.id, description: e.description || "", claimant: lk.nameOf(e.claimant_account), approver: ["approved", "paid"].includes(e.status) && e.approver_account ? lk.nameOf(e.approver_account) : "", date: claimDateOf(e), status: statusLabel(e), trip: tripOf(e),
        projects: projects.map(p => ({ code: p.code || "", name: p.name, venue: p.venue || "" })), done: e.advance_done === "是",
        rows: itemsOf(e).map(r => ({ date: r.date || "", item: r.item, note: r.note || "", amount: rowTotal(r), method: r.pay_method, who: r.payer_account ? lk.nameOf(r.payer_account) : "", voucherType: r.voucher_type || "", voucherNo: r.voucher_no || "", sameReceipt: !!r.same_receipt,
          projects: projects.length > 1 ? allocsOf(r).map(a => lk.projects.find(p => p.id === a.project_id)?.code).filter(Boolean).join("、") : "" })),
        advances: advances.map(a => ({ ...a, items: a.items.map((x: any) => ({ item: x.item, note: x.note || "", amount: Number(x.amount) || 0 })), before: a.before.map((b: any) => ({ ...b, date: String(b.date || "").slice(0, 10) })) })),
      });
    } catch (x) { alert("沒有產生報銷表：" + (x as Error).message); }
  };
  const exportXlsx = () => {
    const d = (v: any): XCell => (v ? { date: String(v).slice(0, 10) } : null);
    const supplierName = (e: any) => lk.suppliers.find(x => x.id === e.supplier_id)?.name || e.payee_name || "";
    const head = (e: any): XCell[] => [d(claimDateOf(e)), e.id, lk.nameOf(e.claimant_account), e.dept || "", e.description || "", statusLabel(e)];
    const tail = (e: any): XCell[] => [supplierName(e), e.payee_bank || "", e.approver_account ? lk.nameOf(e.approver_account) : "", d(e.approved_at), d(e.paid_at), e.pay_note || "", e.review_note || ""];
    const lines: XCell[][] = [];
    shown.forEach(e => itemsOf(e).forEach((r, i) => {
      const allocs = allocsOf(r);
      lines.push([...head(e), i + 1, d(r.date || e.receipt_date),
        allocs.length ? allocs.map(a => lk.projectName(a.project_id) + (allocs.length > 1 ? " " + Math.round(Number(a.amount) || 0) : "")).join("、") : "不掛專案",
        allocs.length > 1 ? "是" : "", r.item, Number(r.quantity ?? 1), r.unit_price != null ? Number(r.unit_price) : null, fullTotal(r), r.prepay ? priorOf(r.prepay) : null, rowTotal(r), r.prepay ? fullTotal(r) - priorOf(r.prepay) - rowTotal(r) : null, r.note || "",
        payLabel(r.pay_method), PERSON_METHODS.includes(r.pay_method) && r.payer_account ? lk.nameOf(r.payer_account) : "", d(r.advance_date),
        r.voucher_type || "", r.voucher_no || "", ...tail(e)]);
    }));
    const claims: XCell[][] = shown.map(e => [...head(e), itemsOf(e).length, datesOf(e).length > 1 ? datesOf(e).join("～") : d(datesOf(e)[0]), projectsOf(e), Number(e.amount) || 0, paidOf(e), unpaidOf(e), e.parent_id || "", ...tail(e)]);
    const pays: XCell[][] = shown.flatMap(e => (paymentsOf(e).length ? paymentsOf(e) : e.status === "paid" ? [{ kind: "一次付清", amount: Number(e.amount), paid_date: String(e.paid_at || "").slice(0, 10), note: e.pay_note } as Payment] : [])
      .map((x, i): XCell[] => [d(x.paid_date), e.id, e.description || "", supplierName(e), i + 1, x.kind || "一次付清", Number(x.amount), x.voucher_no || "", x.note || "", x.by ? lk.nameOf(x.by) : ""]));
    const H = [W + "日期", W + "編號", "申請人", "部門", W + "事由", "狀態"];
    const T = ["廠商", "匯款資料", "核准人", "核准日", "付款日", "付款備註", "審核意見"];
    const range = from || to ? (from || "") + "~" + (to || "") : todayIso();
    downloadXlsx(W + "_" + (tabs.find(t => t[0] === scope)?.[1] || scope) + "_" + range, [
      { name: W + "明細", header: [...H, "列", "費用日期", "專案（分攤）", "多專案分攤", "項目", "數量", "單價", "總額", "已預付", "本次" + W, "尚未支付", "費用說明", "支付方式", "同仁", "暫支日期", "憑證", "憑證號碼", ...T], rows: lines,
        widths: [12, 14, 10, 10, 26, 11, 5, 12, 30, 10, 14, 7, 10, 11, 11, 11, 11, 24, 11, 10, 12, 9, 14, 18, 24, 10, 12, 12, 20, 20] },
      { name: W + "總表", header: [...H, "明細列數", "費用日期", "專案", "金額", "已付", "未付", "續前筆請款", ...T], rows: claims,
        widths: [12, 14, 10, 10, 26, 11, 9, 23, 34, 12, 12, 12, 14, 18, 24, 10, 12, 12, 20, 20] },
      { name: "付款紀錄", header: ["付款日", W + "編號", W + "事由", "廠商", "第幾次", "類別", "金額", "憑證號碼", "備註", "登記人"], rows: pays,
        widths: [12, 14, 28, 18, 8, 10, 12, 14, 24, 10] },
    ]);
  };
  return (
    <Page title={W} sub={kind === "reimb" ? "錢已經花了，拿單據來報：同仁代墊、公司刷卡、沖銷之前領的暫支款。送出 → 直屬主管核准 → 會計付款。要請公司付給廠商或先領暫支款，請到「請款」。"
      : "請公司付錢出去：付給廠商（可預付、分次），或同仁暫支款（先領錢去辦事，花完再報銷）。送出 → 直屬主管核准 → 會計付款。自己先墊的錢請到「報銷」。"}
      actions={<>
        <button className="btn" disabled={!printable.length} onClick={() => setPicking(true)} title="選擇要印哪些申請案；草稿和退回的不列">列印彙總表</button>
        {lk.can("admin", "manager", "accountant") && <button className="btn" disabled={!shown.length} onClick={exportXlsx} title="匯出目前清單（含篩選）的明細與總表；只有主管和會計有">匯出 Excel</button>}
        <button className="btn primary" onClick={() => setEditing(null)}>＋ 新增{W}</button>
      </>}>
      <SavingBadge pending={ls.pending} /><Tabs tabs={tabs} value={scope} onChange={setScope} />
      <Loading error={error} loading={(loading || expList.stale) && !data} />
      {data && <>
        {elsewhere > 0 && <p className="exp-other"><a href={hrefOf(other)}>{OW}還有 {elsewhere} 筆{scope === "approve" ? "待核准" : "待付款"} →</a></p>}
        <div className="exp-filter">
          <label>{W}日期 <input type="date" value={from} onChange={e => setFrom(e.target.value)} aria-label={W + "日期起"} /></label>
          <span>～</span>
          <input type="date" value={to} onChange={e => setTo(e.target.value)} aria-label={W + "日期迄"} />
          {(from || to) && <button className="btn small" onClick={() => { setFrom(""); setTo(""); }}>清除</button>}
          <span className="muted">{shown.length} 筆，合計 {money(total)} 元{unpaid > 0 ? "，未付 " + money(unpaid) + " 元" : ""}</span>
        </div>
        <Table rows={shown} onRow={ls.guard(e => setViewing(e))} empty={"沒有" + W + "。"} columns={[
          { key: "status", label: "狀態", render: e => <span className="quote-list"><Badge text={statusLabel(e)} />{e.over_budget && <Badge text={e.over_budget.draft ? "送出會超出核定" : "超出核定"} tone="red" />}</span> },
          { key: "description", label: "內容", render: e => <><b>{e.parent_id ? "↳ " : ""}{e.description}</b>{e.parent_id && <small className="muted">（續前筆）</small>}<small className="muted block">{itemsOf(e).length} 項・{groupsOf(e).includes("advance") ? "同仁暫支款・" : ""}{projectsOf(e)}{e.printed_at ? "・已列印" : ""}{e.advance?.received > 0 ? "・" + advanceState(e.advance) : ""}</small></> },
          { key: "who", label: "申請人", hideSm: true, render: e => lk.nameOf(e.claimant_account) },
          { key: "date", label: W + "日期", hideSm: true, render: e => shortDate(claimDateOf(e)) },
          { key: "amount", label: "金額", num: true, render: e => <>{money(e.amount)}{unpaidOf(e) > 0 && paidOf(e) > 0 && <small className="muted block">未付 {money(unpaidOf(e))}</small>}</> },
        ]} />
      </>}
      {viewing && (
        <Modal wide title={viewing.description} onClose={() => setViewing(null)}>
          {viewing.over_budget && <p className="error">
            {viewing.over_budget.hidden
              ? (viewing.over_budget.draft ? "注意：這筆送出後，有一項的請款會超過主管核定的金額。" : "這筆請款讓某一項超過主管核定的金額。")
              : "超出核定：這一項核定 " + money(viewing.over_budget.approved) + "，累計申請 " + money(viewing.over_budget.claimed) + "（含這筆），超出 " + money(viewing.over_budget.over) + " 元。"}
          </p>}
          <dl className="dl">
            <dt>狀態</dt><dd><Badge text={statusLabel(viewing)} /></dd>
            <dt>申請人</dt><dd>{lk.nameOf(viewing.claimant_account)}</dd>
            {!["draft", "rejected"].includes(viewing.status) && <><dt>列印</dt><dd><PrintedMark e={viewing} /></dd></>}
            <dt>{W}日期</dt><dd>{claimDateOf(viewing) ? shortDate(claimDateOf(viewing)) : "—"}</dd>
            <dt>費用日期</dt><dd>{datesOf(viewing).map(shortDate).join(" ～ ") || "—"}</dd>
            {(viewing.supplier_id || viewing.payee_name) && <><dt>廠商</dt><dd>{lk.suppliers.find(s => s.id === viewing.supplier_id)?.name || viewing.payee_name}
              {viewing.payee_bank && <small className="muted block">{viewing.payee_bank}</small>}</dd></>}
            {viewing.advance_done && <><dt>暫支款</dt><dd>{viewing.advance_done === "是" ? "報完了，剩下的繳回" : "之後還會再報"}</dd></>}
            <TripView e={viewing} />
            {viewing.receipt_url && <><dt>單據照片</dt><dd><a href={viewing.receipt_url} target="_blank" rel="noopener noreferrer">查看單據 ↗</a></dd></>}
            {viewing.budget_line_label && <><dt>對沖項目</dt><dd>{viewing.budget_line_label}</dd></>}
            {viewing.review_note && <><dt>審核意見</dt><dd>{viewing.review_note}</dd></>}
            {viewing.pay_note && !paymentsOf(viewing).length && <><dt>付款備註</dt><dd>{viewing.pay_note}</dd></>}
          </dl>
          <ItemsView items={itemsOf(viewing)} />
          <Summary items={itemsOf(viewing)} />
          <PaymentsView e={viewing} />
          {viewing.advance?.received > 0 && <AdvanceView a={viewing.advance} />}
          {viewing.group && <GroupView group={viewing.group} currentId={viewing.id} />}
          <div className="modal-foot">
            {kind === "reimb" ? !["draft", "rejected"].includes(viewing.status) && <button className="btn" onClick={() => exportForm(viewing.id)} title="給會計的報銷表">導出報銷表（PDF）</button>
              : <button className="btn" onClick={() => doPdf([viewing])}>下載 PDF</button>}
            <button className="btn" onClick={() => doPrint([viewing])}>列印彙總表</button>
            {viewing.claimant_account === lk.me.account && ["draft", "rejected"].includes(viewing.status) && <>
              <button className="btn danger-link" onClick={() => {
                const before = viewing;
                if (!confirm("確定刪除這筆" + W + "「" + before.description + "」？")) return;
                setViewing(null);
                ls.remove(before, () => call("expense.delete", { id: before.id, expectedUpdatedAt: before.updated_at }), { ok: "已刪除" });
              }}>刪除</button>
              <button className="btn" onClick={() => { setViewing(null); setEditing(viewing); }}>修改</button>
              <button className="btn primary" onClick={() => act(viewing, "submit", "已送出，等待主管核准")}>送出</button>
            </>}
            {scope === "approve" && viewing.status === "submitted" && <>
              <button className="btn" onClick={() => act(viewing, "reject", "已退回", "退回原因（申請人會看到）")}>退回</button>
              <button className="btn primary" onClick={() => act(viewing, "approve", "已核准")}>核准</button>
            </>}
            {scope === "pay" && viewing.status === "approved" && <button className="btn primary" onClick={() => { setViewing(null); setPaying(viewing); }}>登記付款</button>}
            {lk.can("admin", "accountant") && paymentsOf(viewing).length > 0 && ["approved", "paid"].includes(viewing.status) && <button className="btn" onClick={() => undoPay(viewing)}>撤銷最後一筆付款</button>}
            {lk.can("admin", "accountant") && viewing.advance?.returns?.length > 0 && <button className="btn" onClick={() => undoReturn(viewing)}>撤銷最後一筆繳回</button>}
            {lk.can("admin", "accountant") && viewing.advance?.received > 0 && viewing.advance.left > 0 && <button className="btn primary" onClick={() => { setViewing(null); setReturning(viewing); }}>登記繳回</button>}
          </div>
        </Modal>
      )}
      {submitted && (
        <Modal title={W + "已送出"} onClose={() => setSubmitted(null)}>
          <p>「{submitted.description}」{money(submitted.amount)} 元，等待主管核准。</p>
          <p className="muted">{kind === "reimb" ? "可以導出給會計的報銷表（PDF）。金額要改，請主管退回後在系統改，再重新導出；" : "這張請款單的彙總表可以存成 PDF，或直接列印；"}之後打開這筆{W}也能再下載。</p>
          <div className="modal-foot">
            <button className="btn" onClick={() => setSubmitted(null)}>關閉</button>
            {kind === "reimb" ? <button className="btn primary" onClick={() => exportForm(submitted.id)}>導出報銷表（PDF）</button> : <>
              <button className="btn" onClick={() => doPdf([submitted])}>下載 PDF</button>
              <button className="btn primary" onClick={() => doPrint([submitted])}>直接列印</button></>}
          </div>
        </Modal>
      )}
      {picking && <PrintPicker rows={printable} statusOf={statusLabel} projectsOf={projectsOf} onClose={() => setPicking(false)}
        onPrint={l => doPrint(l, rangeText)} onPdf={l => doPdf(l, rangeText)} onReset={l => markPrinted(l, false)} />}
      {paying && <PayDialog e={paying} onClose={() => setPaying(null)} onPay={p => pay(paying, p)} />}
      {returning && <ReturnDialog e={returning} onClose={() => setReturning(null)} onSave={p => giveBack(returning, p)} />}
      {editing !== undefined && (
        <Modal wide title={(editing ? "修改" : "新增") + W} onClose={() => { setEditing(undefined); setDraft(null); }}>
          <ExpenseEditor kind={kind} initial={draft || editing} selfId={editing?.id} onSubmit={save} onCancel={() => { setEditing(undefined); setDraft(null); }} />
        </Modal>
      )}
    </Page>
  );
}

/** 印過沒有：誰、什麼時候。 */
function PrintedMark({ e }: { e: any }) {
  const lk = useLookups();
  return e.printed_at
    ? <span className="tag print-tag done">已列印<small> {shortDate(String(e.printed_at).slice(0, 10))}{e.printed_by ? " " + lk.nameOf(e.printed_by) : ""}</small></span>
    : <span className="tag print-tag">未列印</span>;
}

/** 選擇要印哪些申請案：預設勾還沒印過的；每一案標明印過沒有。 */
function PrintPicker({ rows, statusOf, projectsOf, onClose, onPrint, onPdf, onReset }: {
  rows: any[]; statusOf: (e: any) => string; projectsOf: (e: any) => string; onClose: () => void;
  onPrint: (l: any[]) => void; onPdf: (l: any[]) => Promise<void>; onReset: (l: any[]) => void;
}) {
  const lk = useLookups();
  const [only, setOnly] = useState(false);
  const [on, setOn] = useState<Set<string>>(() => new Set(rows.filter(e => !e.printed_at).map(e => e.id)));
  const [busy, setBusy] = useState(false);
  const shown = only ? rows.filter(e => !e.printed_at || on.has(e.id)) : rows;
  const chosen = rows.filter(e => on.has(e.id)), printed = chosen.filter(e => e.printed_at);
  const toggle = (id: string) => setOn(s => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n; });
  return (
    <Modal wide title="列印彙總表：選擇申請案" onClose={onClose}>
      <div className="toolbar">
        <button type="button" className="btn small" onClick={() => setOn(new Set(rows.filter(e => !e.printed_at).map(e => e.id)))}>選未列印的（{rows.filter(e => !e.printed_at).length}）</button>
        <button type="button" className="btn small" onClick={() => setOn(new Set(shown.map(e => e.id)))}>全選</button>
        <button type="button" className="btn small" onClick={() => setOn(new Set())}>全不選</button>
        <label className="check"><input type="checkbox" checked={only} onChange={e => setOnly(e.target.checked)} /> 只看未列印</label>
      </div>
      <div className="print-pick">
        {shown.map(e => <label key={e.id} className="print-row">
          <input type="checkbox" checked={on.has(e.id)} onChange={() => toggle(e.id)} />
          <span className="grow"><b>{e.description}</b> <PrintedMark e={e} />
            <small className="muted block">{shortDate(claimDateOf(e))}・{lk.nameOf(e.claimant_account)}・{statusOf(e)}・{projectsOf(e)}</small></span>
          <b className="num">{money(e.amount)}</b>
        </label>)}
        {!shown.length && <p className="muted">都印過了。</p>}
      </div>
      <p>已選 <b>{chosen.length}</b> 筆，合計 <b>{money(chosen.reduce((s, e) => s + (Number(e.amount) || 0), 0))}</b> 元{printed.length > 0 && <span className="muted">，其中 {printed.length} 筆印過了</span>}</p>
      <div className="modal-foot">
        {printed.length > 0 && <button className="btn" onClick={() => onReset(printed)}>改回未列印</button>}
        <button className="btn" disabled={!chosen.length || busy} onClick={() => { setBusy(true); onPdf(chosen).finally(() => setBusy(false)); }}>{busy ? "產生中…" : "下載 PDF"}</button>
        <button className="btn primary" disabled={!chosen.length} onClick={() => onPrint(chosen)}>直接列印</button>
      </div>
    </Modal>
  );
}

/** 付款計畫與付款紀錄。 */
function PaymentsView({ e }: { e: any }) {
  const lk = useLookups();
  const plan = planOf(e), pays = paymentsOf(e);
  if (!plan.length && !pays.length) return null;
  return <>
    {plan.length > 0 && <><h4>付款計畫</h4><ul className="pay-list">{plan.map((p, i) => <li key={i}>{p.kind}　<b>{money(p.amount)}</b>{p.due_date ? "　預計 " + shortDate(p.due_date) : ""}</li>)}</ul></>}
    {pays.length > 0 && <><h4>付款紀錄</h4><ul className="pay-list">{pays.map((p, i) => <li key={i}>{shortDate(p.paid_date)}　{p.kind || "一次付清"}　<b>{money(p.amount)}</b>
      <small className="muted">{[p.voucher_no && "憑證 " + p.voucher_no, p.note, p.by && lk.nameOf(p.by) + " 登記"].filter(Boolean).join("・")}</small></li>)}</ul></>}
    {pays.length > 0 && <p>已付 <b>{money(paidOf(e))}</b>／{money(e.amount)} 元{unpaidOf(e) > 0 && <>，未付 <b className="red">{money(unpaidOf(e))}</b> 元</>}</p>}
  </>;
}

/** 同一案的前後幾筆請款合併看：累計請款、已付、未付（草稿和退回的不算）。 */
function GroupView({ group, currentId }: { group: { id: string; description: string; claim_date?: string; amount: number; paid: number; status: string }[]; currentId: string }) {
  const live = group.filter(g => !["draft", "rejected"].includes(g.status));
  const sum = (k: "amount" | "paid") => live.reduce((s, g) => s + (Number(g[k]) || 0), 0);
  return <div className="card">
    <h4>同一案合併（{group.length} 筆請款）</h4>
    <Table rows={group} columns={[
      { key: "d", label: "請款", render: g => <><b>{g.description}</b>{g.id === currentId && <small className="muted">（這筆）</small>}<small className="muted block">{g.claim_date ? shortDate(g.claim_date) + "・" : ""}{EXPENSE_LABEL[g.status] || g.status}</small></> },
      { key: "a", label: "請款", num: true, render: g => money(g.amount) }, { key: "p", label: "已付", num: true, render: g => money(g.paid) },
    ]} />
    <p>累計請款 <b>{money(sum("amount"))}</b>，已付 <b>{money(sum("paid"))}</b>，未付 <b>{money(sum("amount") - sum("paid"))}</b> 元</p>
  </div>;
}

/** 登記付款：可以只付一部分（預付、分次），剩下的留在待付款，之後再記在同一筆。 */
function PayDialog({ e, onClose, onPay }: { e: any; onClose: () => void; onPay: (p: Payment) => void }) {
  const remaining = unpaidOf(e), done = paymentsOf(e).length;
  const noCash = itemsOf(e).filter(r => r.pay_method === SETTLE || r.pay_method === "公司刷卡").reduce((t, r) => t + rowTotal(r), 0);
  const next = planOf(e)[done];
  const first = next ? Math.min(Number(next.amount), remaining) : remaining;
  const [v, setV] = useState({ kind: next?.kind || (done ? "尾款" : ""), amount: String(first), paid_date: todayIso(), voucher_no: "", note: "" });
  const [err, setErr] = useState("");
  const set = (k: keyof typeof v) => (ev: any) => setV({ ...v, [k]: ev.target.value });
  const amount = Number(v.amount) || 0, left = Math.round((remaining - amount) * 100) / 100;
  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!(amount > 0)) return setErr("付款金額必須大於 0");
    if (left < 0) return setErr("付款金額超過未付的 " + money(remaining) + " 元");
    onPay({ kind: v.kind || (left > 0 ? (done ? "分次款" : "預付款") : null), amount, paid_date: v.paid_date, voucher_no: v.voucher_no.trim() || null, note: v.note.trim() || null });
  };
  return (
    <Modal title={"登記付款：" + e.description} onClose={onClose}>
      <form onSubmit={submit}>
        <p>請款 <b>{money(e.amount)}</b>，已付 {money(paidOf(e))}，未付 <b>{money(remaining)}</b> 元</p>
        {kindOfClaim(e) === "reimb" && noCash > 0 && <p className="exp-note">其中 {money(noCash)} 元是沖銷暫支款或公司刷卡，不用再付現；<b>實際要付給同仁 {money(Number(e.amount) - noCash)} 元</b>。這裡照全額登記，單子才會結案。</p>}
        <PaymentsView e={e} />
        <div className="form-grid">
          <label className="field"><span>這次付款金額 *</span><input type="number" min="0" step="any" required value={v.amount} onChange={set("amount")} /></label>
          <label className="field"><span>付款日期 *</span><input type="date" required value={v.paid_date} onChange={set("paid_date")} /></label>
          <label className="field"><span>類別</span><select value={v.kind} onChange={set("kind")}><option value="">（自動判斷）</option>{PAY_KINDS.map(k => <option key={k}>{k}</option>)}</select></label>
          <label className="field"><span>憑證號碼</span><input value={v.voucher_no} onChange={set("voucher_no")} placeholder="這次付款的發票或收據" /></label>
          <label className="field full"><span>備註</span><input value={v.note} onChange={set("note")} placeholder="例如：匯款帳號末五碼" /></label>
        </div>
        <p className="muted">{left > 0 ? "付完這次還有 " + money(left) + " 元未付，會留在「待付款」。" : left === 0 ? "這次付完就付清了。" : ""}</p>
        {err && <p className="error">{err}</p>}
        <div className="modal-foot"><button type="button" className="btn" onClick={onClose}>取消</button><button className="btn primary">登記付款</button></div>
      </form>
    </Modal>
  );
}

/** 暫支款用到哪裡：領到、分幾次報銷、繳回、還剩。 */
function AdvanceView({ a }: { a: AdvanceInfo }) {
  const lk = useLookups();
  return <>
    <h4>暫支款結清狀況：{advanceState(a)}{a.left > 0 ? " 元" : ""}</h4>
    <ul className="pay-list">
      <li>領到　<b>{money(a.received)}</b></li>
      {a.history.map((h, i) => <li key={h.id}>第 {i + 1} 次報銷　{shortDate(String(h.date || "").slice(0, 10))}　{h.description}　<b>－{money(h.amount)}</b><small className="muted">{EXPENSE_LABEL[h.status] || h.status}</small></li>)}
      {a.returns.map((x, i) => <li key={"r" + i}>繳回　{shortDate(x.date)}　<b>－{money(x.amount)}</b><small className="muted">{[x.note, x.by && lk.nameOf(x.by) + " 登記"].filter(Boolean).join("・")}</small></li>)}
    </ul>
  </>;
}

/** 登記繳回：同仁把沒花完的暫支款還給公司。 */
function ReturnDialog({ e, onClose, onSave }: { e: any; onClose: () => void; onSave: (p: { amount: number; date: string; note: string | null }) => void }) {
  const a: AdvanceInfo = e.advance;
  const [v, setV] = useState({ amount: String(a.left), date: todayIso(), note: "" });
  const [err, setErr] = useState("");
  const amount = Number(v.amount) || 0, left = Math.round((a.left - amount) * 100) / 100;
  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    if (!(amount > 0)) return setErr("繳回金額必須大於 0");
    if (left < 0) return setErr("繳回金額超過還剩的 " + money(a.left) + " 元");
    onSave({ amount, date: v.date, note: v.note.trim() || null });
  };
  return (
    <Modal title={"登記繳回：" + e.description} onClose={onClose}>
      <form onSubmit={submit}>
        <AdvanceView a={a} />
        {!a.done && <p className="muted">同仁還沒說報完了。先確認之後不會再報，再收回剩下的錢。</p>}
        <div className="form-grid">
          <label className="field"><span>繳回金額 *</span><input type="number" min="0" step="any" required value={v.amount} onChange={x => setV({ ...v, amount: x.target.value })} /></label>
          <label className="field"><span>繳回日期 *</span><input type="date" required value={v.date} onChange={x => setV({ ...v, date: x.target.value })} /></label>
          <label className="field full"><span>備註</span><input value={v.note} onChange={x => setV({ ...v, note: x.target.value })} placeholder="例如：現金、匯款末五碼" /></label>
        </div>
        <p className="muted">{left > 0 ? "登記後還有 " + money(left) + " 元。" : left === 0 ? "登記後這筆暫支款就結清了。" : ""}</p>
        {err && <p className="error">{err}</p>}
        <div className="modal-foot"><button type="button" className="btn" onClick={onClose}>取消</button><button className="btn primary">登記繳回</button></div>
      </form>
    </Modal>
  );
}

/** 出差資料（有填才顯示）。 */
function TripView({ e }: { e: any }) {
  const t = tripOf(e);
  if (!t) return null;
  return <><dt>出差</dt><dd>{t.place || "—"}{t.groups.map((g, i) => <small key={i} className="muted block">{[g.people, g.tasks.join("、"), [g.start, g.end].filter(Boolean).map(x => shortDate(x!)).join(" ～ ")].filter(Boolean).join("・")}</small>)}</dd></>;
}

function ItemsView({ items }: { items: Item[] }) {
  const lk = useLookups();
  return (
    <div className="table-wrap exp-items">
      <table>
        <thead><tr><th>#</th><th>費用日期</th><th>專案</th><th>項目</th><th className="num">數量</th><th className="num">單價</th><th className="num">金額</th><th>費用說明</th><th>支付方式</th><th>憑證</th></tr></thead>
        <tbody>{items.map((r, i) => {
          const allocs = allocsOf(r);
          return <tr key={i}>
            <td>{i + 1}</td>
            <td>{r.date ? shortDate(r.date) : "—"}</td>
            <td>{allocs.length > 1 ? allocs.map((a, j) => <small key={j} className="block">{lk.projectName(a.project_id)} {money(a.amount)}</small>) : allocs.length ? lk.projectName(allocs[0].project_id) : <span className="muted">不掛專案</span>}</td>
            <td>{r.item}</td>
            <td className="num">{r.quantity ?? 1}{r.unit || ""}</td>
            <td className="num">{money(r.unit_price)}</td>
            <td className="num"><b>{money(rowTotal(r))}</b>{r.prepay && <small className="muted block">{r.prepay.kind || "本次支付"}<br />總額 {money(fullTotal(r))}<br />已預付 {money(priorOf(r.prepay))}<br />未付 {money(fullTotal(r) - priorOf(r.prepay) - rowTotal(r))}</small>}</td>
            <td>{r.note || "—"}</td>
            <td>{payLabel(r.pay_method)}{PERSON_METHODS.includes(r.pay_method) && r.payer_account ? <small className="muted block">{lk.nameOf(r.payer_account)}</small> : null}
              {r.pay_method === "暫借款" && r.advance_date ? <small className="muted block">暫支 {shortDate(r.advance_date)}</small> : null}</td>
            <td>{r.voucher_type || "—"}{r.voucher_no ? <small className="muted block">{r.voucher_no}</small> : null}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
  );
}

function ExpenseEditor({ kind, initial, selfId, onSubmit, onCancel }: { kind: Kind; initial: any | null; selfId?: string; onSubmit: (record: any, send?: boolean) => void; onCancel: () => void }) {
  const lk = useLookups();
  const opts = useLoad<{ categories: string[] }>("expense.options");
  const [head, setHead] = useState(() => ({
    description: initial?.description || "", claim_date: initial ? claimDateOf(initial) || todayIso() : todayIso(), receipt_url: initial?.receipt_url || "",
    supplier_id: initial?.supplier_id || null, payee_name: initial?.payee_name || "", payee_bank: initial?.payee_bank || "",
  }));
  const [rows, setRows] = useState<Item[]>(() => {
    const it = initial ? itemsOf(initial) : [];
    return it.length ? it : [{ ...blankRow(lk.me.account), ...(kind === "pay" ? { pay_method: VENDOR, payer_account: null } : {}) }];
  });
  // 請款分兩種：付給廠商、同仁暫支款；報銷只有一種。分開之前混在一起的舊單，照原本的樣子改
  const mixed = !!initial && groupsOf(initial).length > 1;
  const type = kind === "reimb" ? "reimb" : rows[0]?.pay_method === ADVANCE ? "advance" : "vendor";
  const W = kind === "reimb" ? "報銷" : "請款";
  const setType = (t: "vendor" | "advance") => setRows(rs => rs.map(r => t === "advance"
    ? { ...r, pay_method: ADVANCE, payer_account: lk.me.account, prepay: null, amount: null, payTouched: false, voucher_type: null, voucher_no: "", budget_line_id: null }
    : { ...r, pay_method: VENDOR, payer_account: null, voucher_type: r.voucher_type || "發票" }));
  const [trip, setTrip] = useState<Trip | null>(() => tripOf(initial));
  const setGroup = (i: number, patch: Partial<Trip["groups"][number]>) => setTrip(t => t && { ...t, groups: t.groups.map((g, j) => (j === i ? { ...g, ...patch } : g)) });
  const showPay = mixed || type === "reimb", showVoucher = mixed || type !== "advance", showPrepay = mixed || type === "vendor";
  const span = 8 + Number(showPay) + Number(showVoucher);
  // 付款計畫：空的＝一次付清
  const [plan, setPlan] = useState<PlanRow[]>(() => planOf(initial));
  const [parentId, setParentId] = useState<string>(initial?.parent_id || "");
  const mine = useLoad<any[]>("expense.list", { scope: "mine" });
  // 整張請款的續前筆、分次付款是舊做法，只有原本就有填的才顯示；新的請款改在每一列選「有預付」
  const oldParent = !!initial?.parent_id, oldPlan = planOf(initial).length > 0;
  const parents = (mine.data || []).filter(e => !e.parent_id && e.id !== selfId && ["approved", "paid"].includes(e.status));
  const [lines, setLines] = useState<Record<string, any[]>>({});
  const [err, setErr] = useState("");
  const loadLines = (pid?: string | null) => {
    if (!pid || lines[pid]) return;
    setLines(m => ({ ...m, [pid]: [] }));
    loadThen<any[]>("budget.lineOptions", { project_id: pid }, ls => setLines(m => ({ ...m, [pid]: ls || [] })));
  };
  useEffect(() => { rows.forEach(r => allocsOf(r).forEach(a => loadLines(a.project_id))); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // 可以選的前筆請款：自己已核准或已付款的每一列；已請全額、會計正在分次付的不列（剩下的不用再請）
  const candidates: Candidate[] = (mine.data || []).filter(e => e.id !== selfId && !e._pending && ["approved", "paid"].includes(e.status)
    && !(unpaidOf(e) > 0 && (paidOf(e) > 0 || planOf(e).length > 0)))
    .flatMap(e => itemsOf(e).map((r, k) => ({ r, k })).filter(({ r }) => r.pay_method !== ADVANCE).map(({ r, k }) => ({ key: e.id + "#" + k, date: claimDateOf(e), description: e.description || "", item: r.item, amount: rowTotal(r), paid: e.status === "paid",
      projectId: r.project_id || null, prepay: r.prepay || null, row: r, claim: e })));
  // 報銷的預算就是暫支款：整張先選是哪一筆（或沒有暫支），明細的「沖銷暫支款」都算在這一筆
  const advList = useLoad<any[]>(kind === "reimb" || mixed ? "expense.advances" : null);
  const oldRef = rows.find(r => r.advance_ref)?.advance_ref || "";
  const advances = (advList.data || []).filter(e => e.advance?.left > 0 || e.id === oldRef);
  const [budgetId, setBudgetId] = useState<string>(() => oldRef || (initial ? "none" : ""));
  const budget = advances.find(e => e.id === budgetId);
  const [advDone, setAdvDone] = useState<string>(initial?.advance_done || ""); // 這筆暫支款報完了沒
  const settling = rows.filter(r => r.pay_method === SETTLE && r.advance_ref).reduce((t, r) => t + rowTotal(r), 0);
  const advanceDate = (e: any) => paymentsOf(e)[0]?.paid_date || String(e.paid_at || claimDateOf(e)).slice(0, 10);
  const refOf = (e: any): Partial<Item> => ({ pay_method: SETTLE, payer_account: itemsOf(e)[0]?.payer_account || null, advance_ref: e.id, advance_date: advanceDate(e) });
  const forPay = (method: string): Partial<Item> => (method === SETTLE && budget ? refOf(budget) : { advance_ref: null, advance_date: null });
  // 選了暫支款：代墊的列改成沖銷；公司刷卡的不動。改成沒有暫支：原本沖銷的列改回代墊
  const pickBudget = (id: string) => {
    setBudgetId(id);
    const e = advances.find(x => x.id === id);
    setRows(rs => rs.map(r => (e && (r.pay_method === "同仁代墊" || r.pay_method === SETTLE) ? { ...r, ...refOf(e) }
      : !e && r.advance_ref ? { ...r, pay_method: "同仁代墊", payer_account: lk.me.account, advance_ref: null, advance_date: null } : r)));
  };
  // 之前幾次報過的，照項目加總
  const usedOf = (item: string) => ((budget?.advance as AdvanceInfo | undefined)?.history || []).flatMap(h => h.items).filter(x => x.item === item).reduce((t, x) => t + x.amount, 0);
  const leftAfter = budget ? Math.round((budget.advance.left - settling) * 100) / 100 : 0;
  // 超出的部分改成代墊：從最後一列往前拆，同一張單據會變成兩列
  const splitOver = () => setRows(rs => {
    let over = -leftAfter;
    const out: Item[] = [];
    [...rs].reverse().forEach(r => {
      const t = rowTotal(r);
      if (over <= 0 || r.pay_method !== SETTLE || !r.advance_ref || !t) { out.unshift(r); return; }
      const own: Partial<Item> = { pay_method: "同仁代墊", payer_account: r.payer_account, advance_ref: null, advance_date: null };
      if (t <= over) { over = Math.round((over - t) * 100) / 100; out.unshift({ ...r, ...own }); return; }
      if (r.split) { out.unshift(r); return; } // 分攤到多個專案的不自動拆，金額要重新分
      out.unshift({ ...r, quantity: 1, unit_price: Math.round((t - over) * 100) / 100 }, { ...r, ...own, quantity: 1, unit_price: over, same_receipt: true });
      over = 0;
    });
    return out;
  });
  const bringBudget = () => {
    if (!budget) return;
    const has = new Set(rows.map(r => r.item.trim())), add = itemsOf(budget).filter(b => !has.has(b.item) && usedOf(b.item) < rowTotal(b));
    add.forEach(b => loadLines(b.project_id));
    setRows(rs => [...rs.filter(r => r.item.trim() || r.unit_price != null), ...add.map(b => ({ ...blankRow(lk.me.account, b.project_id), item: b.item, note: b.note || "", ...refOf(budget) }))]);
  };
  const usedRefs = new Set(rows.flatMap(r => (r.prepay?.refs || []).map(x => x.id)));
  // 沒自己改過本次支付時：有已預付就自動帶餘額，第一次付則留給申請人填
  const settle = (r: Item): Item => {
    if (!r.prepay || r.payTouched) return r;
    const prior = priorOf(r.prepay), left = fullTotal(r) - prior;
    return { ...r, amount: prior > 0 && left > 0 ? left : null };
  };
  const setRow = (i: number, patch: Partial<Item>) => setRows(rs => rs.map((r, j) => (j === i ? settle({ ...r, ...patch }) : r)));
  const pickPrepay = (i: number, key: string) => {
    const r = rows[i], chain = chainOf(key, candidates), picked = candidates.find(c => c.key === key)!;
    const known = new Set((r.prepay?.refs || []).map(x => x.id));
    const refs = [...(r.prepay?.refs || []), ...chain.filter(c => !known.has(c.key)).map(c => ({ id: c.key, amount: c.amount, item: c.item, description: c.description, date: c.date }))];
    const manual = Math.max(Number(r.prepay?.paid_manual) || 0, ...chain.map(c => Number(c.prepay?.paid_manual) || 0)) || null;
    // 還沒填的欄位照前筆帶入，已經填的不動
    const from = picked.row as Item, fresh = !r.item.trim();
    const fill: Partial<Item> = {};
    if (fresh) Object.assign(fill, { item: from.item, pay_method: from.pay_method, payer_account: from.payer_account || null });
    if (!fullTotal(r) && picked.prepay) Object.assign(fill, { quantity: from.quantity ?? 1, unit_price: from.unit_price ?? from.prepay?.total ?? null });
    if (!r.split && !r.project_id && picked.projectId) { Object.assign(fill, { project_id: picked.projectId, budget_line_id: from.alloc?.[0]?.budget_line_id || null }); loadLines(picked.projectId); }
    setRow(i, { ...fill, prepay: { ...r.prepay, refs, paid_manual: manual } });
    const v = picked.claim;
    if (from.pay_method === "付給廠商") setHead(h => (h.supplier_id || h.payee_name ? h : { ...h, supplier_id: v.supplier_id || null, payee_name: v.supplier_id ? "" : v.payee_name || "", payee_bank: h.payee_bank || v.payee_bank || "" }));
  };
  const setAlloc = (i: number, k: number, patch: Partial<Alloc>) => setRows(rs => rs.map((r, j) => (j === i ? { ...r, alloc: (r.alloc || []).map((a, m) => (m === k ? { ...a, ...patch } : a)) } : r)));
  const pickProject = (i: number, v: string) => {
    const r = rows[i];
    if (v === "__split") {
      const first = r.project_id ? [{ project_id: r.project_id, budget_line_id: r.budget_line_id || null, amount: null }] : [];
      setRow(i, { split: true, alloc: [...first, { project_id: null, amount: null }, ...(first.length ? [] : [{ project_id: null, amount: null }])].slice(0, 2) });
      return;
    }
    loadLines(v || null);
    setRow(i, { project_id: v || null, budget_line_id: null, alloc: [] });
  };
  const evenSplit = (i: number) => {
    const r = rows[i], n = (r.alloc || []).length, total = rowTotal(r);
    if (!n) return;
    const each = Math.floor(total / n);
    setRow(i, { alloc: (r.alloc || []).map((a, k) => ({ ...a, amount: k === n - 1 ? total - each * (n - 1) : each })) });
  };
  const s = summarize(rows);
  const needVendor = rows.some(r => r.pay_method === VENDOR);
  const projectOptions = lk.projects.filter(p => !["結案", "取消"].includes(p.stage) || rows.some(r => allocsOf(r).some(a => a.project_id === p.id)));

  const submit = (ev: React.FormEvent) => {
    ev.preventDefault();
    setErr("");
    const send = ((ev.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null)?.value === "send";
    if (kind === "reimb" && !budgetId && !advList.error && (!advList.data || advances.length > 0)) return setErr("請先選這次的預算是哪一筆暫支款；沒有先領錢的話，選「沒有暫支」");
    if (budget && !rows.some(r => r.advance_ref)) return setErr("選了暫支款「" + budget.description + "」，但沒有一列是用「沖銷暫支款」付的；如果沒有用到這筆錢，請改選「沒有暫支」");
    if (send && budget && leftAfter > 0 && !advDone) return setErr("請選這筆暫支款「之後還會再報」，還是「報完了，剩下的繳回」");
    for (const [i, r] of rows.entries()) {
      const n = "第 " + (i + 1) + " 列";
      if (!r.date) return setErr(n + "請填費用日期");
      if (!r.item.trim()) return setErr(n + "請填項目");
      if (!(fullTotal(r) > 0)) return setErr(n + "請填數量與單價");
      if (r.prepay && !(rowTotal(r) > 0)) return setErr(n + "請填本次支付金額");
      if (r.prepay && priorOf(r.prepay) + rowTotal(r) > fullTotal(r)) return setErr(n + "已預付加本次支付超過總額 " + money(fullTotal(r)));
      if (send && !r.voucher_type && r.pay_method !== ADVANCE) return setErr(n + "請選憑證（發票、收據…）");
      if (r.split) {
        const al = r.alloc || [];
        if (al.length < 2) return setErr(n + "分攤至少要兩個專案");
        if (al.some(a => !a.project_id)) return setErr(n + "分攤請選專案");
        const sum = al.reduce((t, a) => t + (Number(a.amount) || 0), 0);
        if (Math.abs(sum - rowTotal(r)) >= 1) return setErr(n + "分攤合計 " + money(sum) + " ≠ 總額 " + money(rowTotal(r)) + "，可按「平均分攤」");
      }
      if (PERSON_METHODS.includes(r.pay_method) && !r.payer_account) return setErr(n + "請選是哪位同仁" + payLabel(r.pay_method));
      if (r.pay_method === SETTLE && !r.advance_ref && !r.advance_date) return setErr(n + "請填暫支日期");
      if (r.pay_method === SETTLE && r.advance_ref) {
        const adv = advances.find(x => x.id === r.advance_ref), used = rows.filter(x => x.advance_ref === r.advance_ref).reduce((t, x) => t + rowTotal(x), 0);
        if (adv && used > adv.advance.left) return setErr("「" + adv.description + "」只剩 " + money(adv.advance.left) + " 元可以沖銷，這張用了 " + money(used) + "；請按上面的「超出的改成同仁代墊」");
      }
    }
    if (send && needVendor && !head.supplier_id && !head.payee_name.trim()) return setErr("付給廠商請選廠商，或填廠商名稱");
    const grand = rows.reduce((t, r) => t + rowTotal(r), 0);
    if (plan.length) {
      if (plan.some(p => !(Number(p.amount) > 0))) return setErr("付款計畫每一期都要填金額");
      if (Math.abs(planTotal - grand) >= 0.01) return setErr("付款計畫合計 " + money(planTotal) + " ≠ 請款總額 " + money(grand) + "，可按「最後一期補足差額」");
    }
    const items = rows.map(r => {
      const { split, project_id, budget_line_id, payTouched, ...rest } = r; void split; void payTouched; void project_id; void budget_line_id;
      return { ...rest, amount: rowTotal(r), payer_account: PERSON_METHODS.includes(r.pay_method) ? r.payer_account : null, advance_date: r.pay_method === SETTLE ? r.advance_date || null : null, advance_ref: r.pay_method === SETTLE ? r.advance_ref || null : null, alloc: allocsOf(r) };
    });
    const record: any = { description: head.description.trim() || null, claim_date: head.claim_date || null, receipt_date: rows.map(r => r.date || "").filter(Boolean).sort()[0] || null, receipt_url: head.receipt_url || null, items, pay_plan: plan.length ? plan.map(p => ({ kind: p.kind, amount: Number(p.amount), due_date: p.due_date || null })) : null, parent_id: parentId || null };
    if (kind === "reimb") Object.assign(record, { trip: trip ? JSON.stringify(trip) : null, advance_done: budget ? (leftAfter <= 0 ? "是" : advDone || null) : null });
    if (needVendor) Object.assign(record, { supplier_id: head.supplier_id || null, payee_name: head.payee_name || null, payee_bank: head.payee_bank || null });
    onSubmit(record, send);
  };

  const planTotal = Math.round(plan.reduce((t, p) => t + (Number(p.amount) || 0), 0) * 100) / 100;
  const setPlanRow = (i: number, patch: Partial<PlanRow>) => setPlan(ps => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const fillLast = (ps: PlanRow[]) => {
    const grand = rows.reduce((t, r) => t + rowTotal(r), 0), others = ps.slice(0, -1).reduce((t, p) => t + (Number(p.amount) || 0), 0);
    return ps.map((p, i) => (i === ps.length - 1 ? { ...p, amount: Math.max(0, Math.round((grand - others) * 100) / 100) } : p));
  };

  const lineSelect = (pid: string | null | undefined, value: string | null | undefined, onChange: (v: string | null) => void) =>
    pid && (lines[pid] || []).length > 0 ? (
      <select className="sub" value={value || ""} onChange={e => onChange(e.target.value || null)} aria-label="對沖預算科目">
        <option value="">對沖科目（可不選）</option>
        {(lines[pid] || []).map(l => <option key={l.id} value={l.id}>{l.category}／{l.item}{l.remaining != null ? "（剩 " + money(l.remaining) + "）" : ""}</option>)}
      </select>) : null;

  return (
    <form onSubmit={submit}>
      {kind === "pay" && !mixed && <div className="exp-type">
        {([["vendor", "付給廠商", "公司匯款給廠商，可預付、分次付"], ["advance", "同仁暫支款", "先領錢去辦事，花完再到「報銷」沖銷"]] as const).map(([k, t, d]) =>
          <label key={k} className={type === k ? "on" : ""}><input type="radio" name="exp-type" checked={type === k} onChange={() => setType(k)} /><span><b>{t}</b><small>{d}</small></span></label>)}
      </div>}
      {mixed && <p className="muted">這張是分開之前填的，請款和報銷放在一起，照原本的方式修改就可以。</p>}
      <div className="form-grid">
        <label className="field full"><span>{W}事由</span><input value={head.description} placeholder="例如：11 月場勘與會議費用（空白會用項目名稱）" onChange={e => setHead({ ...head, description: e.target.value })} /></label>
        <label className="field"><span>{W}日期</span><input type="date" required value={head.claim_date} onChange={e => setHead({ ...head, claim_date: e.target.value })} /></label>
        {type === "advance" && !mixed && <label className="field"><span>暫支同仁（錢付給誰）</span>
          <select required value={rows[0]?.payer_account || ""} onChange={e => setRows(rs => rs.map(r => ({ ...r, payer_account: e.target.value || null })))}>
            <option value="">請選</option>
            {lk.people.filter(p => p.active !== false && p.office_role && p.office_role !== "dispatch").map(p => <option key={p.account} value={p.account}>{p.name}</option>)}
          </select></label>}
        {oldParent && <label className="field"><span>續前筆請款（同一案後續再請款時選）</span>
          <select value={parentId} onChange={e => setParentId(e.target.value)}>
            <option value="">（不是，這是新的請款）</option>
            {parentId && !parents.some(p => p.id === parentId) && <option value={parentId}>（原本選的前筆）</option>}
            {parents.map(p => <option key={p.id} value={p.id}>{shortDate(claimDateOf(p))} {p.description}（{money(p.amount)}）</option>)}
          </select></label>}
        <label className="field"><span>單據照片連結（雲端硬碟）</span><input type="url" value={head.receipt_url} onChange={e => setHead({ ...head, receipt_url: e.target.value })} /></label>
      </div>

      {needVendor && <div className="form-grid exp-vendor">
        <label className="field"><span>廠商（從清單選）</span>
          <select value={head.supplier_id || ""} onChange={e => setHead({ ...head, supplier_id: e.target.value || null })}>
            <option value="">（清單沒有）</option>
            {lk.suppliers.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select></label>
        <label className="field"><span>清單沒有的廠商：直接填名稱</span><input value={head.payee_name} onChange={e => setHead({ ...head, payee_name: e.target.value })} /></label>
        <label className="field full"><span>匯款資料（銀行、分行、帳號、戶名）</span><input value={head.payee_bank} onChange={e => setHead({ ...head, payee_bank: e.target.value })} /></label>
      </div>}
      {kind === "reimb" && <div className="exp-budget">
        <label className="field"><span>這次的預算：用哪一筆暫支款？</span>
          <select value={budgetId} onChange={e => pickBudget(e.target.value)} disabled={!advList.data && !advList.error}>
            <option value="">{advList.data || advList.error ? "請選擇" : "讀取中…"}</option>
            {advances.map(x => <option key={x.id} value={x.id}>{shortDate(advanceDate(x))} {x.description}　領 {money(x.amount)}，剩 {money(x.advance.left)}</option>)}
            {oldRef && !budget && advList.data && <option value={oldRef}>（原本選的暫支款）</option>}
            <option value="none">沒有暫支（自己先墊，或公司刷卡）</option>
          </select></label>
        {advList.data && !advances.length && <p className="muted small">你目前沒有已經領到、還沒報銷完的暫支款，選「沒有暫支」就可以。</p>}
        {budget && <div className="exp-budget-box">
          <p>{itemsOf(budget).map((b, i) => <span key={i} className="tag">{b.item} {money(rowTotal(b))}{usedOf(b.item) > 0 ? "（已報 " + money(usedOf(b.item)) + "）" : ""}</span>)}
            <button type="button" className="btn small" onClick={bringBudget}>＋ 把{budget.advance.settled > 0 ? "還沒報完的" : "這些"}項目帶進明細</button></p>
          {budget.advance.history.length > 0 && <p className="muted small">這是第 {budget.advance.history.length + 1} 次報這筆。{budget.advance.history.map((h: any, i: number) => "第 " + (i + 1) + " 次 " + shortDate(String(h.date || "").slice(0, 10)) + " 報 " + money(h.amount)).join("、")}{budget.advance.returned > 0 ? "、已繳回 " + money(budget.advance.returned) : ""}</p>}
          <p>領到 <b>{money(budget.advance.received)}</b>{budget.advance.settled > 0 || budget.advance.returned > 0 ? <>，這次可用 <b>{money(budget.advance.left)}</b></> : ""}，這次沖銷 <b>{money(settling)}</b>，
            {leftAfter < 0 ? <><b className="error-text">超出 {money(-leftAfter)}</b> <button type="button" className="btn small" onClick={splitOver}>超出的改成同仁代墊</button></> : <>還剩 <b>{money(leftAfter)}</b></>}</p>
          {leftAfter > 0 && settling > 0 && <div className="exp-done">
            <b>剩下的 {money(leftAfter)} 元：</b>
            <label className="check"><input type="radio" name="adv-done" checked={advDone === "否"} onChange={() => setAdvDone("否")} /> 之後還會再報</label>
            <label className="check"><input type="radio" name="adv-done" checked={advDone === "是"} onChange={() => setAdvDone("是")} /> 報完了，繳回公司</label>
          </div>}
        </div>}
      </div>}
      {kind === "reimb" && <div className="exp-trip">
        <label className="check"><input type="checkbox" checked={!!trip} onChange={e => setTrip(e.target.checked ? { place: lk.projects.find(p => p.id === rows[0]?.project_id)?.venue || "", groups: [{ people: lk.nameOf(lk.me.account), tasks: [], start: "", end: "" }] } : null)} /> 這是出差（報銷表會印出地點、人員、任務）</label>
        {trip && <>
          <label className="field"><span>地點</span><input value={trip.place} placeholder="例如：高雄文化中心" onChange={e => setTrip({ ...trip, place: e.target.value })} /></label>
          {trip.groups.map((g, i) => <div key={i} className="trip-row">
            <label className="field"><span>出差人員</span><input value={g.people} placeholder="任務、日期相同的寫在一起" onChange={e => setGroup(i, { people: e.target.value })} /></label>
            <div className="field"><span>任務（可複選）</span><div className="chips">{TRIP_TASKS.map(t => <label key={t} className={"chip" + (g.tasks.includes(t) ? " on" : "")}><input type="checkbox" checked={g.tasks.includes(t)} onChange={() => setGroup(i, { tasks: g.tasks.includes(t) ? g.tasks.filter(x => x !== t) : [...g.tasks, t] })} />{t}</label>)}</div></div>
            <label className="field"><span>開始</span><input type="date" value={g.start || ""} onChange={e => setGroup(i, { start: e.target.value, end: g.end || e.target.value })} /></label>
            <label className="field"><span>結束</span><input type="date" min={g.start || undefined} value={g.end || ""} onChange={e => setGroup(i, { end: e.target.value })} /></label>
            {trip.groups.length > 1 && <button type="button" className="x" title="移除這組" onClick={() => setTrip({ ...trip, groups: trip.groups.filter((_, j) => j !== i) })}>×</button>}
          </div>)}
          <div><button type="button" className="btn small" onClick={() => setTrip({ ...trip, groups: [...trip.groups, { people: "", tasks: [], start: trip.groups[0]?.start || "", end: trip.groups[0]?.end || "" }] })}>＋ 任務或日期不同的人</button></div>
        </>}
      </div>}

      <h3 className="exp-h">{type === "advance" && !mixed ? "暫支明細（預計要花在哪裡）" : "費用明細"}</h3>
      <div className="table-wrap exp-items exp-edit">
        <table>
          <thead><tr>
            <th>#</th><th>{type === "advance" && !mixed ? "需用日期" : "費用日期"}</th><th>專案</th><th>項目</th><th className="num">數量</th><th className="num">單價</th><th className="num">本次{W}</th>
            <th>費用說明</th>{showPay && <th>支付方式</th>}{showVoucher && <th>憑證</th>}<th></th>
          </tr></thead>
          <tbody>{rows.map((r, i) => {
            const total = rowTotal(r);
            const allocSum = (r.alloc || []).reduce((t, a) => t + (Number(a.amount) || 0), 0);
            return <Fragment key={i}>
              <tr>
                <td className="muted">{i + 1}</td>
                <td className="w-date"><input type="date" required value={r.date || ""} onChange={e => setRow(i, { date: e.target.value || null })} aria-label="費用日期" /></td>
                <td className="w-proj">
                  <ProjectPick projects={projectOptions} value={r.split ? "__split" : r.project_id || ""} onPick={v => pickProject(i, v)} empty="不掛專案" label="專案">
                    <option value="__split">＋ 多專案分攤…</option>
                  </ProjectPick>
                  {!r.split && r.pay_method !== ADVANCE && lineSelect(r.project_id, r.budget_line_id ?? r.alloc?.[0]?.budget_line_id, v => setRow(i, { budget_line_id: v }))}
                </td>
                <td className="w-item"><input list="exp-cats" required value={r.item} placeholder="交通、餐費…" onChange={e => setRow(i, { item: e.target.value })} aria-label="項目" />
                  {(showPrepay || r.prepay) && <label className="check sub prepay-check"><input type="checkbox" checked={!!r.prepay} onChange={e => setRow(i, e.target.checked ? { prepay: { refs: [] }, payTouched: false } : { prepay: null, amount: null, payTouched: false })} /> 有預付</label>}</td>
                <td className="w-num"><input type="number" min="0" step="any" inputMode="decimal" value={r.quantity ?? ""} onChange={e => setRow(i, { quantity: e.target.value === "" ? null : Number(e.target.value) })} aria-label="數量" /></td>
                <td className="w-price"><input type="number" min="0" step="any" inputMode="decimal" value={r.unit_price ?? ""} onChange={e => setRow(i, { unit_price: e.target.value === "" ? null : Number(e.target.value) })} aria-label="單價" /></td>
                <td className="num"><b>{money(total)}</b>{r.prepay && fullTotal(r) > 0 && <small className="muted block">總額 {money(fullTotal(r))}</small>}</td>
                <td className="w-note"><input value={r.note || ""} placeholder="用途、地點、對象" onChange={e => setRow(i, { note: e.target.value })} aria-label="費用說明" /></td>
                {showPay && <td className="w-pay">
                  <select value={r.pay_method} onChange={e => { const who = PERSON_METHODS.includes(e.target.value) ? (r.payer_account || lk.me.account) : null; setRow(i, { pay_method: e.target.value, payer_account: who, ...forPay(e.target.value) }); }} aria-label="支付方式">
                    {(mixed ? PAY_METHODS : REIMB_METHODS).map(m => <option key={m} value={m}>{payLabel(m)}</option>)}
                  </select>
                  {PERSON_METHODS.includes(r.pay_method) && !r.advance_ref && (
                    <select className="sub" value={r.payer_account || ""} onChange={e => setRow(i, { payer_account: e.target.value || null })} aria-label="哪位同仁">
                      <option value="">哪位同仁？</option>
                      {lk.people.filter(p => p.active !== false && p.office_role && p.office_role !== "dispatch").map(p => <option key={p.account} value={p.account}>{p.name}</option>)}
                    </select>)}
                  {r.pay_method === SETTLE && !r.advance_ref && <small className="muted block sub">暫支日期</small>}
                  {r.pay_method === SETTLE && !r.advance_ref && <input type="date" value={r.advance_date || ""} title="暫支日期（向公司借款的日期）" onChange={e => setRow(i, { advance_date: e.target.value || null })} aria-label="暫支日期" />}
                </td>}
                {showVoucher && <td className="w-voucher">
                  <select value={r.voucher_type || ""} onChange={e => setRow(i, { voucher_type: e.target.value || null })} aria-label="憑證">
                    <option value="">憑證？</option>
                    {VOUCHERS.map(v => <option key={v}>{v}</option>)}
                  </select>
                  {r.voucher_type && r.voucher_type !== "無憑證" && <input className="sub" value={r.voucher_no || ""} placeholder={r.voucher_type === "發票" ? "發票號碼" : "單號"} onChange={e => setRow(i, { voucher_no: e.target.value })} aria-label="憑證號碼" />}
                </td>}
                <td><button type="button" className="x" title="刪除這列" disabled={rows.length === 1} onClick={() => setRows(rs => rs.filter((_, j) => j !== i))}>×</button></td>
              </tr>
              {r.prepay && <tr className="exp-split"><td></td><td colSpan={span}>
                <PrepayPanel total={fullTotal(r)} quantity={r.quantity} pay={r.amount} prepay={r.prepay} candidates={candidates} used={usedRefs} projectId={r.project_id || null}
                  onTotal={v => setRow(i, { quantity: 1, unit_price: v })} onPick={key => pickPrepay(i, key)}
                  onRemove={key => setRow(i, { prepay: { ...r.prepay!, refs: r.prepay!.refs.filter(x => x.id !== key) } })}
                  onManual={v => setRow(i, { prepay: { ...r.prepay!, paid_manual: v } })} onPay={v => setRow(i, { amount: v, payTouched: v != null })} />
              </td></tr>}
              {r.split && <tr className="exp-split"><td></td><td colSpan={span}>
                <div className="exp-alloc">
                  <b>分攤到多個專案</b>
                  {(r.alloc || []).map((a, k) => (
                    <div key={k} className="exp-alloc-row">
                      <ProjectPick projects={projectOptions} value={a.project_id || ""} onPick={v => { loadLines(v); setAlloc(i, k, { project_id: v || null, budget_line_id: null }); }} empty="選專案" label="分攤專案" />
                      {lineSelect(a.project_id, a.budget_line_id, v => setAlloc(i, k, { budget_line_id: v })) || <span className="muted small">{a.project_id ? "（此專案沒有預算科目）" : ""}</span>}
                      <input type="number" min="0" step="any" value={a.amount ?? ""} placeholder="金額" onChange={e => setAlloc(i, k, { amount: e.target.value === "" ? null : Number(e.target.value) })} aria-label="分攤金額" />
                      <span className="muted">{total ? Math.round((Number(a.amount) || 0) / total * 1000) / 10 + "%" : ""}</span>
                      <button type="button" className="x" title="移除" onClick={() => setRow(i, { alloc: (r.alloc || []).filter((_, m) => m !== k) })}>×</button>
                    </div>))}
                  <div className="exp-alloc-foot">
                    <button type="button" className="btn small" onClick={() => setRow(i, { alloc: [...(r.alloc || []), { project_id: null, amount: null }] })}>＋ 加專案</button>
                    <button type="button" className="btn small" onClick={() => evenSplit(i)}>平均分攤</button>
                    <button type="button" className="btn small" onClick={() => setRow(i, { split: false, project_id: r.alloc?.[0]?.project_id || null, budget_line_id: r.alloc?.[0]?.budget_line_id || null, alloc: [] })}>取消分攤</button>
                    <span className={Math.abs(allocSum - total) >= 1 ? "error-text" : "muted"}>已分攤 {money(allocSum)}／{money(total)}{Math.abs(allocSum - total) >= 1 ? "，差 " + money(total - allocSum) : " ✓"}</span>
                  </div>
                </div>
              </td></tr>}
            </Fragment>;
          })}</tbody>
        </table>
        <datalist id="exp-cats">{[...new Set([...(kind === "reimb" ? TRIP_ITEMS : []), ...(opts.data?.categories || [])])].map(c => <option key={c} value={c} />)}</datalist>
      </div>
      <button type="button" className="btn small exp-add" onClick={() => setRows(rs => { const l = rs[rs.length - 1], row = blankRow(lk.me.account, l?.split ? null : l?.project_id, l?.date);
        return [...rs, type === "reimb" || mixed ? (budget ? { ...row, ...refOf(budget) } : { ...row, pay_method: l?.pay_method || row.pay_method, payer_account: l ? l.payer_account : row.payer_account, advance_date: l?.advance_date }) : { ...row, pay_method: type === "advance" ? ADVANCE : VENDOR, payer_account: type === "advance" ? l?.payer_account : null, voucher_type: type === "advance" ? null : row.voucher_type }]; })}>＋ 新增一列</button>

      {oldPlan && <><h3 className="exp-h">付款方式</h3>
      <div className="toolbar">
        <label className="check"><input type="radio" name="payplan" checked={!plan.length} onChange={() => setPlan([])} /> 一次付清</label>
        <label className="check"><input type="radio" name="payplan" checked={plan.length > 0} onChange={() => setPlan(fillLast([{ kind: "預付款", amount: null, due_date: null }, { kind: "尾款", amount: null, due_date: null }]))} /> 預付或分次付款</label>
      </div></>}
      {plan.length > 0 && <div className="exp-alloc">
        {plan.map((p, i) => <div key={i} className="exp-alloc-row plan">
          <select value={p.kind} onChange={e => setPlanRow(i, { kind: e.target.value })} aria-label={"第 " + (i + 1) + " 期類別"}>{PAY_KINDS.map(k => <option key={k}>{k}</option>)}</select>
          <input type="number" min="0" step="any" placeholder="金額" value={p.amount ?? ""} onChange={e => setPlanRow(i, { amount: e.target.value === "" ? null : Number(e.target.value) })} aria-label={"第 " + (i + 1) + " 期金額"} />
          <input type="date" title="預計付款日（可不填）" value={p.due_date || ""} onChange={e => setPlanRow(i, { due_date: e.target.value || null })} aria-label={"第 " + (i + 1) + " 期預計付款日"} />
          <button type="button" className="x" title="移除" onClick={() => setPlan(ps => ps.filter((_, j) => j !== i))}>×</button>
        </div>)}
        <div className="exp-alloc-foot">
          <button type="button" className="btn small" onClick={() => setPlan(ps => [...ps.slice(0, -1), { kind: "分次款", amount: null, due_date: null }, ...ps.slice(-1)])}>＋ 加一期</button>
          <button type="button" className="btn small" onClick={() => setPlan(fillLast)}>最後一期補足差額</button>
          <span className={Math.abs(planTotal - s.total) >= 0.01 ? "error-text" : "muted"}>計畫合計 {money(planTotal)}／{money(s.total)}{Math.abs(planTotal - s.total) >= 0.01 ? "，差 " + money(s.total - planTotal) : " ✓"}</span>
        </div>
      </div>}

      <Summary items={rows} />
      {s.byProject.size === 0 && <p className="muted small">都沒掛專案：會當作公司費用，不計入專案成本。</p>}
      {err && <p className="error">{err}</p>}
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onCancel}>取消</button>
        <button type="submit" className="btn">存成草稿</button>
        <button type="submit" value="send" className="btn primary">送出申請</button>
      </div>
    </form>
  );
}
