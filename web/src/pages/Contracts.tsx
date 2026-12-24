/**
 * 合約要求事項：上傳合約、報價單或需求書，AI 逐項列出要做的事，核對後加入；期限前一週起提醒。
 */
import { useRef, useState } from "react";
import { call } from "../api";
import { readRequirementFile } from "../survey";
import { Badge, Empty, Field, FieldInput, Modal, RecordForm, Tabs, shortDate, useAction, useLoad, useLookups } from "../ui";
import { unzip } from "../xlsx";

interface Options { sources: string[]; categories: string[]; statuses: string[] }
interface Suggest {
  key: string; pick: boolean; exists: boolean; category: string; title: string; detail: string; clause: string; penalty: string;
  due_date: string; due_rule: string; due_base: string; due_offset: number | null; workday: boolean; edited?: boolean;
}

const same = (s: string) => s.replace(/[\s，、。,.]/g, "").toLowerCase();
const isDone = (c: any) => c.status === "已完成" || c.status === "不適用";

/** 基準日加減天數；工作天只跳過週六日（國定假日沒算，畫面會提醒核對）。 */
export function addOffset(base: string, offset: number, workday: boolean): string {
  const d = new Date(base + "T00:00:00Z");
  if (!workday) d.setUTCDate(d.getUTCDate() + offset);
  else for (let left = Math.abs(offset); left > 0;) {
    d.setUTCDate(d.getUTCDate() + Math.sign(offset));
    if (d.getUTCDay() % 6) left--;
  }
  return d.toISOString().slice(0, 10);
}
const days = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);

/** 專案頁最上面的提醒：一週內到期或逾期的合約要求。 */
export function ContractBanner({ items, onOpen }: { items: any[]; onOpen: () => void }) {
  const late = items.filter(c => c.light === "已逾期"), soon = items.filter(c => c.light === "即將到期");
  if (!late.length && !soon.length) return null;
  const first = late[0] || soon[0];
  return (
    <div className="banner warn" role="status">
      <span>合約要求{late.length ? "逾期 " + late.length + " 項" : ""}{late.length && soon.length ? "、" : ""}{soon.length ? "即將到期 " + soon.length + " 項" : ""}：{first.title}（{shortDate(first.due_date)}）{late.length + soon.length > 1 ? "等" : ""}</span>
      <button className="btn" onClick={onOpen}>查看合約要求</button>
    </div>
  );
}

export function Contracts({ project, items, canSeeFinance, reload }: { project: any; items: any[]; canSeeFinance: boolean; reload: () => void }) {
  const lk = useLookups();
  const opts = useLoad<Options>("contract.options");
  const [filter, setFilter] = useState("open");
  const [importing, setImporting] = useState(false);
  const [editing, setEditing] = useState<any | null | undefined>(undefined);
  const { busy, run } = useAction();
  const open = items.filter(c => !isDone(c));
  const undated = open.filter(c => !c.due_date).length;
  // 有期限的照日期排，沒期限的在後面，做完的最後
  const rank = (c: any) => (isDone(c) ? 2 : c.due_date ? 0 : 1);
  const rows = (filter === "open" ? open : items).slice().sort((a, b) => rank(a) - rank(b) || String(a.due_date || "").localeCompare(String(b.due_date || "")));
  const fields: Field[] = [
    { name: "title", label: "要求事項", required: true, full: true },
    { name: "category", label: "類別", type: "select", options: opts.data?.categories || [], required: true },
    { name: "due_date", label: "期限", type: "date", hint: editing?.due_base ? "這項跟著活動日期移動；自己改日期後就固定不動。" : undefined },
    { name: "owner_account", label: "負責人（空白＝PM）", type: "person" },
    { name: "status", label: "狀態", type: "select", options: opts.data?.statuses || [], required: true },
    { name: "detail", label: "具體要求", type: "textarea" },
    { name: "clause", label: "條次／頁碼" }, { name: "penalty", label: "沒做到的後果" },
    { name: "source", label: "來源", type: "select", options: opts.data?.sources || [] }, { name: "note", label: "備註" },
  ];
  const setStatus = async (c: any, status: string) => {
    if (await run(() => call("contract.update", { id: c.id, expectedUpdatedAt: c.updated_at, patch: { status } }), "已更新")) reload();
  };
  const save = async (v: any) => {
    if (editing && !Object.keys(v).length) { setEditing(undefined); return; }
    const r = await run(() => editing ? call("contract.update", { id: editing.id, expectedUpdatedAt: editing.updated_at, patch: v })
      : call("contract.createMany", { project_id: project.id, items: [v] }), "已儲存");
    if (r) { setEditing(undefined); reload(); }
  };
  const remove = async () => {
    if (!confirm("刪除「" + editing.title + "」？")) return;
    if (await run(() => call("contract.delete", { id: editing.id, expectedUpdatedAt: editing.updated_at }), "已刪除")) { setEditing(undefined); reload(); }
  };
  return (
    <>
      <div className="toolbar">
        <Tabs tabs={[["open", "未完成"], ["all", "全部"]]} value={filter} onChange={setFilter} />
        <span className="muted small">{open.length} 項未完成{undated ? "，其中 " + undated + " 項沒有期限（不會提醒）" : ""}</span>
        <span className="spacer" />
        <button className="btn" onClick={() => setEditing(null)}>＋ 自己加一項</button>
        <button className="btn primary" disabled={!opts.data} onClick={() => setImporting(true)}>讀合約／報價單</button>
      </div>
      {!items.length ? <Empty text="還沒有合約要求事項。按「讀合約／報價單」上傳檔案，系統會逐項列出要做的事，期限前一週開始提醒。" />
        : !rows.length ? <Empty text="合約要求都處理完了。" /> : (
        <div className="table-wrap"><table>
          <thead><tr><th>期限</th><th>要求事項</th><th className="hide-sm">負責人</th><th>狀態</th></tr></thead>
          <tbody>{rows.map(c => (
            <tr key={c.id} className={isDone(c) ? "clickable muted" : "clickable"} onClick={() => setEditing(c)}>
              <td>{c.due_date ? shortDate(c.due_date) : "未定"}{!isDone(c) && c.light !== "正常" && <span className="block"><Badge text={c.light} /></span>}</td>
              <td><small className="tag">{c.category}</small> <b>{c.title}</b>
                {c.detail && <small className="muted block">{c.detail}</small>}
                {(c.clause || c.due_rule) && <small className="muted block">{[c.source, c.clause, c.due_rule].filter(Boolean).join("・")}</small>}
                {c.penalty && <small className="red block">沒做到：{c.penalty}</small>}</td>
              <td className="hide-sm">{lk.nameOf(c.owner_account || project.pm_account) || "—"}</td>
              <td onClick={e => e.stopPropagation()}><select value={c.status} disabled={busy} onChange={e => setStatus(c, e.target.value)} aria-label={c.title + " 狀態"}>
                {(opts.data?.statuses || [c.status]).map(s => <option key={s}>{s}</option>)}</select></td>
            </tr>
          ))}</tbody></table></div>
      )}
      {importing && opts.data && <ContractImport project={project} items={items} options={opts.data} canSeeFinance={canSeeFinance}
        onClose={() => setImporting(false)} onDone={() => { setImporting(false); reload(); }} />}
      {editing !== undefined && opts.data && (
        <Modal title={editing ? "編輯合約要求" : "新增合約要求"} onClose={() => setEditing(undefined)}>
          <RecordForm fields={fields} initial={editing || undefined} seed={editing ? undefined : { status: "未開始", source: "合約" }} onSubmit={save} onCancel={() => setEditing(undefined)} busy={busy}
            extra={editing && <button type="button" className="btn danger-link" disabled={busy} onClick={remove}>刪除這一項</button>} />
        </Modal>
      )}
    </>
  );
}

const PARTS: [string, string][] = [["terms", "條款與期限"], ["work", "工作與交付內容"]];

function ContractImport({ project, items, options, canSeeFinance, onClose, onDone }: { project: any; items: any[]; options: Options; canSeeFinance: boolean; onClose: () => void; onDone: () => void }) {
  const [source, setSource] = useState("合約");
  const [fileName, setFileName] = useState("");
  const [rows, setRows] = useState<Suggest[] | null>(null);
  const [sign, setSign] = useState("");
  const [owner, setOwner] = useState<string | null>(null);
  const [state, setState] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const [warn, setWarn] = useState("");
  const body = useRef<any>(null);
  const input = useRef<HTMLInputElement>(null);
  const { busy, run } = useAction();
  const reading = Object.values(state).includes("reading");
  const failed = PARTS.filter(([p]) => state[p]?.startsWith("失敗"));

  const append = (list: any[]) => setRows(old => {
    const have = new Set(items.map(c => same(c.title)));
    const seen = new Set((old || []).map(r => same(r.title)));
    const add = list.filter(x => { const k = same(x.title); if (seen.has(k)) return false; seen.add(k); return true; })
      .map((x, i) => ({ ...x, key: (old || []).length + i + "|" + x.title, exists: have.has(same(x.title)), pick: !have.has(same(x.title)) }));
    return (old || []).concat(add);
  });
  const readPart = async (part: string) => {
    setState(s => ({ ...s, [part]: "reading" }));
    try {
      const r = await call<any>("contract.read", { project_id: project.id, part, ...body.current });
      if (r.sign_date) setSign(v => v || r.sign_date);
      if (r.truncated) setWarn("項目太多，AI 沒有全部列完，請對照原檔補上漏掉的。");
      append(r.items);
      setState(s => ({ ...s, [part]: "ok" }));
    } catch (e) { setState(s => ({ ...s, [part]: "失敗：" + (e as Error).message })); }
  };
  const pick = async (f?: File) => {
    if (input.current) input.current.value = "";
    if (!f) return;
    setErr(""); setWarn(""); setRows(null); setSign(""); setState({}); setFileName(f.name);
    try {
      body.current = { file_name: f.name, source, ...(await readRequirementFile(f, unzip)) };
    } catch (e) { setErr((e as Error).message); return; }
    // 分兩段同時讀，整體比較快，其中一段失敗也不用全部重來
    PARTS.forEach(([p]) => readPart(p));
  };
  const fromQuote = async () => {
    setErr(""); setWarn(""); setState({}); setRows(null); setSource("報價單"); setFileName("系統報價單");
    const r = await run(() => call<any>("contract.fromQuote", { project_id: project.id }));
    if (r) { append(r.items); if (!r.items.length) setErr("系統的報價單還沒有報價項目。"); }
  };

  const baseOf = (r: Suggest) => r.due_base === "sign" ? sign : r.due_base === "event_end" ? project.end_date || project.start_date : r.due_base === "event_start" ? project.start_date : "";
  const dueOf = (r: Suggest) => {
    if (r.edited || !r.due_base) return r.due_date;
    const b = baseOf(r);
    return b ? addOffset(b, r.due_offset || 0, r.workday) : "";
  };
  const set = (key: string, patch: Partial<Suggest>) => setRows(l => (l || []).map(r => r.key === key ? { ...r, ...patch } : r));
  const chosen = (rows || []).filter(r => r.pick);
  const needSign = (rows || []).some(r => r.due_base === "sign" && !r.edited);
  const needEvent = !project.start_date && (rows || []).some(r => r.due_base.startsWith("event") && !r.edited);
  const undated = chosen.filter(r => !dueOf(r)).length;
  const add = async () => {
    const list = chosen.map(r => {
      const due = dueOf(r), event = !r.edited && r.due_base.startsWith("event");
      const out: any = { source, source_file: fileName, category: r.category, title: r.title, detail: r.detail, clause: r.clause, penalty: r.penalty, due_rule: r.due_rule };
      if (due) out.due_date = due;
      // 跟著活動日的記下天數，之後改活動日期會一起移
      if (event) { out.due_base = r.due_base; out.due_offset = due ? days(baseOf(r), due) : r.due_offset || 0; }
      if (owner) out.owner_account = owner;
      return out;
    });
    if (await run(() => call("contract.createMany", { project_id: project.id, items: list }), "已加入 " + list.length + " 項合約要求")) onDone();
  };
  return (
    <Modal title="讀合約／報價單，列出要求事項" onClose={onClose} wide="x">
      <p className="muted small">檔案會交給 Claude AI 讀，系統不保存檔案，也不會列出契約總價。AI 可能漏列或誤讀，加入前請對照原檔核對，尤其是保險與期限。</p>
      <div className="toolbar">
        <select className="btn" value={source} disabled={reading} onChange={e => setSource(e.target.value)} aria-label="文件類型">{options.sources.map(s => <option key={s}>{s}</option>)}</select>
        <button className="btn primary" disabled={reading || busy} onClick={() => input.current?.click()}>{reading ? "AI 讀取中…（約半分鐘到一分鐘）" : fileName ? "換一個檔案" : "選擇檔案（PDF、Word）"}</button>
        <input ref={input} type="file" hidden accept=".pdf,.docx,.txt,.md" onChange={e => pick(e.target.files?.[0])} />
        {canSeeFinance && <button className="btn" disabled={reading || busy} onClick={fromQuote}>帶入系統裡的報價單</button>}
        {fileName && <span className="muted small">{fileName}</span>}
      </div>
      {err && <p className="error">{err}</p>}
      {failed.map(([p, label]) => <p key={p} className="error">「{label}」沒讀到（{state[p].slice(3)}）<button className="btn small" disabled={reading} onClick={() => readPart(p)}>重讀這部分</button></p>)}
      {warn && <div className="banner warn"><span>{warn}</span></div>}
      {rows && <>
        {needEvent && <div className="banner warn"><span>專案還沒填活動日期，跟著活動日的期限先空白；之後填了日期會自動算出來。</span></div>}
        <div className="toolbar">
          {needSign && <label className="small">簽約／決標日（推算簽約後的期限）<input type="date" value={sign} onChange={e => setSign(e.target.value)} /></label>}
          <label className="small">負責人 <FieldInput f={{ name: "contract-owner", label: "負責人", type: "person" }} value={owner} onChange={setOwner} /></label>
          <span className="muted small">不指定就由 PM 負責，之後可以逐項改</span>
          <span className="spacer" />
          <button className="btn small" onClick={() => setRows(rows.map(r => ({ ...r, pick: !r.exists })))}>全選</button>
          <button className="btn small" onClick={() => setRows(rows.map(r => ({ ...r, pick: false })))}>全不選</button>
        </div>
        <div className="table-wrap"><table><thead><tr><th></th><th>類別</th><th>要求事項</th><th>期限</th></tr></thead>
          <tbody>{rows.map(r => (
            <tr key={r.key} className={r.pick ? "" : "muted"}>
              <td><input type="checkbox" checked={r.pick} onChange={e => set(r.key, { pick: e.target.checked })} aria-label={"加入 " + r.title} /></td>
              <td><select value={r.category} onChange={e => set(r.key, { category: e.target.value })} aria-label={r.title + " 類別"}>{options.categories.map(c => <option key={c}>{c}</option>)}</select></td>
              <td><b>{r.title}</b>{r.detail && <small className="muted block">{r.detail}</small>}{r.clause && <small className="muted block">{r.clause}</small>}
                {r.penalty && <small className="red block">沒做到：{r.penalty}</small>}{r.exists && <small className="block">已有同名項目，預設不加入</small>}</td>
              <td><input type="date" value={dueOf(r)} onChange={e => set(r.key, { due_date: e.target.value, edited: true })} aria-label={r.title + " 期限"} />
                {r.due_rule && <small className="muted block">{r.due_rule}</small>}
                {r.workday && !r.edited && <small className="red block">工作天沒扣國定假日，請核對</small>}</td>
            </tr>
          ))}</tbody></table></div>
        {!rows.length && !reading && <p className="muted">文件裡沒有找到要做的事，請確認檔案內容，或自己加項目。</p>}
      </>}
      <div className="modal-foot">
        {undated > 0 && <span className="muted small">{undated} 項沒有期限，不會提醒</span>}
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={busy || reading || !chosen.length} onClick={add}>{busy ? "儲存中…" : "加入 " + chosen.length + " 項"}</button>
      </div>
    </Modal>
  );
}
