import { money, shortDate } from "../ui";

/** 有預付的列。refs：選了前面哪幾筆預付（金額以原請款為準，後端會再核對）；paid_manual：系統沒有紀錄的已付。 */
export interface PrepayRef { id: string; amount: number; item?: string | null; description?: string | null; date?: string | null }
export interface Prepay { total?: number; refs: PrepayRef[]; paid_manual?: number | null; prior?: number; kind?: string }

/** 可以選的前筆請款（一列一個）。 */
export interface Candidate {
  key: string; date: string; description: string; item: string; amount: number; paid: boolean; projectId: string | null;
  prepay: Prepay | null; row: any; claim: any;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
export const priorOf = (p?: Prepay | null) => (p ? r2(p.refs.reduce((s, x) => s + (Number(x.amount) || 0), 0) + (Number(p.paid_manual) || 0)) : 0);
export const kindOf = (total: number, prior: number, pay: number) => (r2(prior + pay) >= total ? "尾款" : prior > 0 ? "分次款" : "預付款");

/** 選了一筆，同一案前後的預付一起帶進來（已預付才不會少算）。 */
export function chainOf(key: string, all: Candidate[]): Candidate[] {
  const keys = new Set([key]);
  for (let size = 0; size !== keys.size;) {
    size = keys.size;
    all.forEach(c => {
      const refs = (c.prepay?.refs || []).map(x => x.id);
      if (keys.has(c.key)) refs.forEach(k => keys.add(k));
      else if (refs.some(k => keys.has(k))) keys.add(c.key);
    });
  }
  return all.filter(c => keys.has(c.key)).sort((a, b) => a.date.localeCompare(b.date));
}

export function PrepayPanel({ total, quantity, pay, prepay, candidates, used, projectId, onTotal, onPick, onRemove, onManual, onPay }: {
  total: number; quantity: number | null; pay: number | null | undefined; prepay: Prepay; candidates: Candidate[]; used: Set<string>; projectId: string | null;
  onTotal: (v: number | null) => void; onPick: (key: string) => void; onRemove: (key: string) => void; onManual: (v: number | null) => void; onPay: (v: number | null) => void;
}) {
  const prior = priorOf(prepay), remaining = r2(total - prior), amount = Number(pay) || 0, left = r2(remaining - amount);
  const num = (v: string) => (v === "" ? null : Number(v));
  // 已經付清（尾款請過）的那一案不用再出現
  const closed = new Set(candidates.filter(c => c.prepay?.kind === "尾款").flatMap(c => [c.key, ...(c.prepay!.refs || []).map(x => x.id)]));
  const open = candidates.filter(c => !used.has(c.key) && !closed.has(c.key));
  const same = (c: Candidate) => !!projectId && c.projectId === projectId;
  const groups: [string, Candidate[]][] = [
    ["預付款", open.filter(c => c.prepay)],
    ["同專案的其他請款", open.filter(c => !c.prepay && same(c))],
    ["其他請款", open.filter(c => !c.prepay && !same(c))],
  ];
  groups[0][1].sort((a, b) => Number(same(b)) - Number(same(a)));
  return (
    <div className="prepay">
      <label className="field"><span>總額</span>
        <input type="number" min="0" step="any" inputMode="decimal" value={total || ""} readOnly={(quantity ?? 1) !== 1} title={(quantity ?? 1) !== 1 ? "數量 × 單價" : undefined} onChange={e => onTotal(num(e.target.value))} aria-label="總額" />
        {(quantity ?? 1) !== 1 && <small className="muted">數量 × 單價</small>}</label>
      <div className="field prepay-prior"><span>已預付　<b>{money(prior)}</b></span>
        {prepay.refs.map(x => <div key={x.id} className="prepay-ref">
          <span>{x.date ? shortDate(x.date) + " " : ""}{x.description}{x.item && x.item !== x.description ? "：" + x.item : ""}</span><b>{money(x.amount)}</b>
          <button type="button" className="x" title="移除這筆預付" aria-label={"移除預付：" + x.description} onClick={() => onRemove(x.id)}>×</button>
        </div>)}
        <select value="" onChange={e => e.target.value && onPick(e.target.value)} aria-label="選是哪一筆預付">
          <option value="">{prepay.refs.length ? "再選一筆預付…" : open.length ? "選是哪一筆預付…（第一次付不用選）" : "（沒有可以選的前筆請款）"}</option>
          {groups.filter(([, l]) => l.length).map(([label, l]) => <optgroup key={label} label={label}>
            {l.map(c => <option key={c.key} value={c.key}>{shortDate(c.date)} {c.description}{c.item && c.item !== c.description ? "：" + c.item : ""}　{money(c.amount)}{c.paid ? "" : "（已核准，待付款）"}</option>)}
          </optgroup>)}
        </select>
        <label className="prepay-manual"><small className="muted">系統沒有紀錄的已付</small>
          <input type="number" min="0" step="any" inputMode="decimal" value={prepay.paid_manual ?? ""} placeholder="0" onChange={e => onManual(num(e.target.value))} aria-label="系統沒有紀錄的已付" /></label>
      </div>
      <div className="field"><span>本次支付金額 *</span>
        <input type="number" min="0" step="any" inputMode="decimal" value={pay ?? ""} onChange={e => onPay(num(e.target.value))} aria-label="本次支付金額" />
        <div className="prepay-quick">
          {prior === 0 && [30, 50].map(p => <button key={p} type="button" className="btn small" disabled={!total} onClick={() => onPay(Math.round(total * p / 100))}>{p}%</button>)}
          {prior > 0 && <button type="button" className="btn small" disabled={!(remaining > 0)} onClick={() => onPay(remaining)}>付清餘額</button>}
        </div></div>
      <p className={left < 0 ? "error-text" : "muted"} aria-live="polite">
        {!total ? "請先填總額（或上面的數量與單價）" : left < 0 ? "超過總額 " + money(-left) + " 元" : amount > 0 ? kindOf(total, prior, amount) + "，付完後" + (left > 0 ? "還有 " + money(left) + " 元未付" : "就付清了") : "還可以付 " + money(remaining) + " 元"}
      </p>
    </div>
  );
}
