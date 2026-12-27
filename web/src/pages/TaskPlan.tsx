/**
 * 依客戶需求列待辦：先輸入客戶需求或上傳需求書、報價單，
 * AI 對照參考工作與過去類似專案，列出這個案子要做的事；核對勾選後才加入。
 */
import { useRef, useState } from "react";
import { call } from "../api";
import { readRequirementFile } from "../survey";
import { Modal, shortDate, todayIso, useAction, useLookups } from "../ui";
import { readGrids, unzip } from "../xlsx";

interface Row {
  key: string; ref?: string; from: string; title: string; category: string; priority: string; offset: number | null; due: string;
  why: string; note: string; projects: string[]; late: number; pick: boolean; exists: boolean;
}
const same = (s: string) => String(s || "").replace(/\s+/g, "").toLowerCase();
const addDays = (iso: string, n: number) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

/** 需求書用 PDF、Word；報價單常是 Excel，轉成文字再讀。 */
async function readNeedFile(f: File): Promise<{ pdf_base64?: string; text?: string }> {
  if (!/\.xlsx$/i.test(f.name)) {
    if (/\.xls$/i.test(f.name)) throw new Error("舊版 .xls 讀不到，請另存成 .xlsx 或 PDF");
    return readRequirementFile(f, unzip);
  }
  if (f.size > 10 * 1024 * 1024) throw new Error("檔案太大，請上傳 10 MB 以內的檔案");
  const text = (await readGrids(f)).map(g => "工作表：" + g.name + "\n" + g.grid.map(r => r.filter(Boolean).join("｜")).filter(Boolean).join("\n")).join("\n\n");
  return { text };
}

/** 已存的客戶需求（工作分頁上方）。 */
export function NeedsCard({ needs, onPlan }: { needs: any[]; onPlan: () => void }) {
  const lk = useLookups();
  if (!needs.length) return null;
  return (
    <details className="card needs-card">
      <summary><b>客戶需求</b> <span className="muted small">{needs.map(n => n.file_name || n.source).join("、")}</span></summary>
      {needs.map(n => (
        <div key={n.id} className="need">
          <small className="muted block">{n.source}{n.file_name ? "：" + n.file_name : ""}・{lk.nameOf(n.created_by)}・{String(n.created_at || "").slice(0, 10).replace(/-/g, "/")}</small>
          {n.content && <p>{n.content}</p>}
          {n.summary && <p>{n.summary}</p>}
        </div>
      ))}
      <button className="btn small" onClick={onPlan}>需求有增加，再列待辦</button>
    </details>
  );
}

export function TaskPlan({ project, tasks, needs, canSeeFinance, onClose, onDone }: {
  project: any; tasks: any[]; needs: any[]; canSeeFinance: boolean; onClose: () => void; onDone: () => void;
}) {
  const { busy, run } = useAction();
  const [content, setContent] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState("需求書");
  const [useQuote, setUseQuote] = useState(false);
  const [err, setErr] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [similar, setSimilar] = useState<any[]>([]);
  const [summary, setSummary] = useState<string[]>([]);
  const [ask, setAsk] = useState<string[]>([]);
  const [state, setState] = useState<Record<string, string>>({});
  const [warn, setWarn] = useState("");
  const [starting, setStarting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const body = useRef<any>(null);
  const reading = Object.values(state).includes("reading");
  const typed = content.trim();
  const ready = typed.length >= 10 || !!file || useQuote || needs.length > 0;
  const fresh = typed.length >= 10 || !!file || useQuote;
  const have = new Set(tasks.map(t => same(t.title)));
  const today = todayIso();

  const close = () => { if (!rows || confirm("列出來的待辦還沒加入，關閉就不見了。確定關閉？")) onClose(); };
  const need = () => ({
    source: file ? kind : useQuote ? "系統報價單" : "客戶需求", file_name: file?.name || "", content: typed,
    summary: [summary.length ? "需求重點：\n" + summary.map(s => "・" + s).join("\n") : "", ask.length ? "要向客戶確認：\n" + ask.map(s => "・" + s).join("\n") : ""].filter(Boolean).join("\n"),
  });
  // 截止日：需求寫明的日期優先，其次用活動日推算；推算出來已經過了的改成今天
  const dueOf = (offset: number | null, due?: string) => due || (offset === null || !project.start_date ? "" : [addDays(project.start_date, offset), today].sort()[1]);

  const readPart = async (part: "pick" | "extra") => {
    setState(s => ({ ...s, [part]: "reading" }));
    try {
      const r = await call<any>("plan.read", { project_id: project.id, part, ...body.current });
      if (r.truncated) setWarn("項目太多，AI 沒有全部列完，請對照需求檢查有沒有漏掉的。");
      if (part === "pick") {
        const got = new Map<string, any>(r.items.map((x: any) => [x.ref, x]));
        setRows(l => (l || []).map(x => {
          if (!x.ref) return x;
          const g = got.get(x.ref);
          return { ...x, pick: !!g && !x.exists, why: g?.why || "", ...(g && g.offset !== null ? { offset: g.offset, due: dueOf(g.offset) } : {}) };
        }));
      } else {
        setSummary(r.summary); setAsk(r.ask);
        setRows(l => {
          const seen = new Set((l || []).map(x => same(x.title)));
          return (l || []).filter(x => x.from !== "客戶需求").concat(r.items.filter((x: any) => { const k = same(x.title); if (seen.has(k)) return false; seen.add(k); return true; })
            .map((x: any, i: number) => ({ key: "N" + i, from: "客戶需求", title: x.title, category: x.category, priority: x.priority, offset: x.offset, due: dueOf(x.offset, x.due),
              why: x.why, note: "", projects: [], late: 0, exists: have.has(same(x.title)), pick: !have.has(same(x.title)) })));
        });
      }
      setState(s => ({ ...s, [part]: "ok" }));
    } catch (e) { setState(s => ({ ...s, [part]: "失敗：" + (e as Error).message })); }
  };
  const start = async () => {
    setErr(""); setWarn(""); setStarting(true);
    try {
      const doc = file ? { file_name: file.name, source: kind, ...(await readNeedFile(file)) } : {};
      body.current = { content: typed, use_quote: useQuote, ...doc };
      const c = await call<any>("plan.candidates", { project_id: project.id });
      setSimilar(c.similar);
      // AI 還沒回來（或不能用）時，先勾參考工作；過往專案的由 AI 或同仁挑
      setRows(c.items.map((x: any) => {
        const exists = have.has(same(x.title));
        return { ...x, key: x.ref, due: dueOf(x.offset), why: "", exists, pick: !exists && x.from === "參考工作" };
      }));
      readPart("pick"); readPart("extra");
    } catch (e) { setErr(e instanceof DOMException ? "讀不到這個檔案，請重新選擇一次。" : (e as Error).message); }
    finally { setStarting(false); }
  };
  const saveOnly = async () => {
    if (await run(() => call("plan.addNeed", { project_id: project.id, need: need() }), "已儲存客戶需求")) onDone();
  };
  const set = (key: string, patch: Partial<Row>) => setRows(l => (l || []).map(r => r.key === key ? { ...r, ...patch } : r));
  const chosen = (rows || []).filter(r => r.pick && !r.exists);
  const add = async () => {
    const list = chosen.map(r => {
      const out: any = { title: r.title, category: r.category || null, priority: r.priority };
      const note = [r.why ? "依據：" + r.why : "", r.late > 0 ? "過往提醒：以前晚了 " + r.late + " 天" : "", r.note].filter(Boolean).join("\n");
      if (r.due) out.due_date = r.due;
      if (note) out.note = note;
      return out;
    });
    const r = await run(() => call<any>("plan.apply", { project_id: project.id, need: fresh ? need() : null, tasks: list }), "已加入 " + list.length + " 項待辦");
    if (r) onDone();
  };

  if (!rows) return (
    <Modal title="先輸入客戶需求，再列待辦事項" onClose={onClose} wide>
      <p className="muted">三種方式至少選一種，可以一起用。系統會對照需求、參考工作和過去類似的專案，列出這個案子要做的事。</p>
      <label className="field full"><span>1. 客戶需求</span>
        <textarea rows={7} maxLength={8000} value={content} onChange={e => setContent(e.target.value)}
          placeholder={"把客戶講的寫下來就好，例：\n國際論壇 200 人，中英同步口譯，全程直播。\n要有茶敘兩場、貴賓午宴 3 桌，素食 20 份。\n3/10 前要看到主視覺。"} /></label>
      <div className="field full"><span>2. 上傳需求書或報價單</span>
        <div className="toolbar">
          <select className="btn" value={kind} onChange={e => setKind(e.target.value)} aria-label="文件類型"><option>需求書</option><option>報價單</option></select>
          <button className="btn" onClick={() => input.current?.click()}>{file ? "換一個檔案" : "選擇檔案（PDF、Word、Excel）"}</button>
          <input ref={input} type="file" hidden accept=".pdf,.docx,.xlsx,.txt,.md" onChange={e => { setFile(e.target.files?.[0] || null); setErr(""); if (input.current) input.current.value = ""; }} />
          {file && <><span className="small">{file.name}</span><button className="btn small" onClick={() => setFile(null)}>移除</button></>}
        </div></div>
      {canSeeFinance && <div className="plan-quote"><span>3. 系統裡的報價單</span>
        <label><input type="checkbox" checked={useQuote} onChange={e => setUseQuote(e.target.checked)} /> 用這個專案「報價單與毛利」裡的品項（不含金額）</label></div>}
      {needs.length > 0 && <p className="muted small">先前輸入過的需求（{needs.map(n => n.file_name || n.source).join("、")}）會一起參考；沒有新增的話，可以直接列。</p>}
      {!project.start_date && <div className="banner warn"><span>專案還沒填活動日期，推算不出截止日。建議先到「編輯專案」填好再列。</span></div>}
      <p className="muted small">需求與檔案會交給 Claude AI 讀，上傳的報價單會連同裡面的金額；不想讓 AI 看到金額，請用系統裡的報價單，或先刪掉金額。檔案本身不保存，系統只留檔名、你寫的需求和 AI 整理的重點。</p>
      {err && <p className="error">{err}</p>}
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn" disabled={busy || starting || !fresh} onClick={saveOnly}>只存需求</button>
        <button className="btn primary" disabled={busy || starting || !ready} onClick={start}>{starting ? "準備中…" : "列出待辦事項"}</button>
      </div>
    </Modal>
  );

  const failed = (["pick", "extra"] as const).filter(p => state[p]?.startsWith("失敗"));
  // 專案裡已經有的排到最後
  const of = (from: string) => rows.filter(r => r.from === from).sort((a, b) => Number(a.exists) - Number(b.exists));
  const GROUPS: [string, string, Row[]][] = [
    ["客戶需求", "從這次的需求整理出來，參考工作裡沒有的", of("客戶需求")],
    ["參考工作", "公司的工作範本", of("參考工作")],
    ["過往專案", "以前類似的案子做過的", of("過往專案")],
  ];
  return (
    <Modal title="核對待辦事項" onClose={close} wide="x">
      {reading && <div className="banner" role="status"><span>AI 正在對照需求與過往專案，約半分鐘到一分鐘。完成後會更新下面的勾選。</span></div>}
      {failed.map(p => <p key={p} className="error">{p === "pick" ? "AI 沒有挑好參考與過往工作，目前先勾選全部參考工作" : "AI 沒有讀出需求裡的額外工作"}（{state[p].slice(3)}）<button className="btn small" disabled={reading} onClick={() => readPart(p)}>再試一次</button></p>)}
      {warn && <div className="banner warn"><span>{warn}</span></div>}
      {(summary.length > 0 || ask.length > 0) && <div className="plan-notes">
        {summary.length > 0 && <div><b>需求重點</b><ul>{summary.map((s, i) => <li key={i}>{s}</li>)}</ul></div>}
        {ask.length > 0 && <div><b>建議向客戶確認</b><ul>{ask.map((s, i) => <li key={i}>{s}</li>)}</ul></div>}
      </div>}
      {similar.length > 0 ? <details className="small plan-similar"><summary>參考了 {similar.length} 個過往專案：{similar.map(s => s.name).join("、")}</summary>
        <ul>{similar.map(s => <li key={s.id}>{s.name}（{s.start_date ? s.start_date.replace(/-/g, "/") : "日期不明"}・{s.tasks} 項工作）
          {s.success_notes && <span className="block">做得好：{s.success_notes}</span>}{s.improve_notes && <span className="block red">要改進：{s.improve_notes}</span>}</li>)}</ul></details>
        : <p className="muted small">系統裡還沒有類似的過往專案（同類型、同客戶或名稱相近，而且有工作紀錄），這次只對照需求與參考工作。</p>}
      <div className="toolbar">
        <span className="muted small">已選 {chosen.length} 項，負責人先算 PM，加入後可以逐項改</span><span className="spacer" />
        <button className="btn small" disabled={reading} onClick={() => setRows(rows.map(r => ({ ...r, pick: !r.exists })))}>全選</button>
        <button className="btn small" disabled={reading} onClick={() => setRows(rows.map(r => ({ ...r, pick: false })))}>全不選</button>
      </div>
      {GROUPS.filter(g => g[2].length).map(([name, hint, list]) => (
        <section key={name}>
          <h3>{name} <small className="muted">{hint}・已選 {list.filter(r => r.pick && !r.exists).length}/{list.length}</small></h3>
          <div className="table-wrap"><table className="plan-table"><thead><tr><th></th><th>工作項目</th><th>截止</th></tr></thead>
            <tbody>{list.map(r => (
              <tr key={r.key} className={r.pick && !r.exists ? "" : "muted"}>
                <td><input type="checkbox" checked={r.pick && !r.exists} disabled={r.exists || reading} onChange={e => set(r.key, { pick: e.target.checked })} aria-label={"加入 " + r.title} /></td>
                <td><b>{r.title}</b> <small className="tag">{r.category || "未分類"}</small>{(r.priority === "關鍵" || r.priority === "高") && <small className="tag">{r.priority}</small>}
                  {r.why && <small className="block">{r.why}</small>}
                  {r.projects.length > 0 && <small className="muted block">做過：{r.projects.join("、")}</small>}
                  {r.late > 0 && <small className="red block">以前晚了 {r.late} 天，建議提早</small>}
                  {r.exists && <small className="block">專案裡已經有了</small>}</td>
                <td>{r.exists ? "—" : <input type="date" value={r.due} disabled={reading} onChange={e => set(r.key, { due: e.target.value })} aria-label={r.title + " 截止日"} />}
                  {!r.exists && r.due === today && r.offset !== null && project.start_date && addDays(project.start_date, r.offset) < today && <small className="red block">建議日 {shortDate(addDays(project.start_date, r.offset))} 已過</small>}</td>
              </tr>
            ))}</tbody></table></div>
        </section>
      ))}
      {!rows.length && !reading && <p className="muted">沒有列出工作，請回上一步補充需求。</p>}
      <div className="modal-foot">
        <button className="btn" disabled={reading || busy} onClick={() => setRows(null)}>← 改需求</button>
        <button className="btn primary" disabled={busy || reading || !chosen.length} onClick={add}>{busy ? "加入中…" : "加入 " + chosen.length + " 項待辦"}</button>
      </div>
    </Modal>
  );
}
