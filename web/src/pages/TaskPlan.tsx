/**
 * 依客戶需求列待辦：先輸入客戶需求或上傳需求書、報價單，
 * AI 對照參考工作與過去類似專案，列出這個案子要做的事；核對勾選後才加入。
 */
import { useEffect, useRef, useState } from "react";
import { call } from "../api";
import { readRequirementFile } from "../survey";
import { Modal, shortDate, todayIso, useAction, useLookups } from "../ui";
import { readGrids, unzip } from "../xlsx";

interface Row {
  key: string; ref?: string; from: string; title: string; category: string; priority: string; offset: number | null; due: string;
  why: string; note: string; projects: string[]; late: number; pick: boolean; exists: boolean;
  area: string | null; main: boolean;
}
/** 必核對的類別：on＝這案要做；by＝依據（必備／需求／AI／不用／空白是沒提到）；set＝同仁自己改過，AI 回來不覆蓋。 */
interface Area { name: string; on: boolean; by: string; why: string; set?: boolean }

/** 要做的類別至少要有一項工作：一項都沒勾時，勾第一項真的在做這件事的（參考工作優先）。 */
function cover(rows: Row[], areas: Area[]): Row[] {
  const add = new Set<string>();
  areas.filter(a => a.on).forEach(a => {
    const list = rows.filter(r => r.area === a.name && r.main);
    if (!list.length || list.some(r => r.pick || r.exists)) return;
    add.add((list.find(r => r.from === "客戶需求") || list.find(r => r.from === "參考工作") || list[0]).key);
  });
  return add.size ? rows.map(r => (add.has(r.key) ? { ...r, pick: true } : r)) : rows;
}
/** 比對同名工作；進度會議不管寫第幾次、T-30，都算同一項（後端 taskKey_ 也這樣判斷）。 */
const same = (s: string) => { const t = String(s || "").replace(/\s+/g, "").toLowerCase(); return /^(第[一二三四五六七八九十0-9]+次)?進度會議([（(](T[-－–]?[0-9]+|第[^）)]+次)[）)])?$/i.test(t) ? "進度會議" : t; };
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

export function TaskPlan({ project, tasks, needs, canSeeFinance, onClose, onDone, onOther }: {
  project: any; tasks: any[]; needs: any[]; canSeeFinance: boolean; onClose: () => void; onDone: () => void; onOther: (mode: "copy" | "file", needSaved: boolean, typed: string) => void;
}) {
  const { busy, run } = useAction();
  const [content, setContent] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [kind, setKind] = useState("需求書");
  const [useQuote, setUseQuote] = useState(false);
  const [err, setErr] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [areas, setAreas] = useState<Area[]>([]);
  const areasRef = useRef<Area[]>([]);
  const putAreas = (next: Area[]) => { areasRef.current = next; setAreas(next); };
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

  // 兩段都回來後，讓類別和勾選的工作一致：寫明不用（或自己取消）的，AI 挑了也不列；沒提到但 AI 依經驗挑了的，標成建議
  useEffect(() => {
    if (!rows || reading || !Object.keys(state).length) return;
    const off = new Set(areas.filter(a => !a.on && (a.by === "不用" || a.set)).map(a => a.name));
    const kept = rows.map(r => (r.area && off.has(r.area) && r.pick ? { ...r, pick: false } : r));
    const next = areas.map(a => (!a.on && !off.has(a.name) && kept.some(r => r.area === a.name && r.pick && !r.exists) ? { ...a, on: true, by: "建議" } : a));
    putAreas(next); setRows(cover(kept, next));
  }, [reading]); // eslint-disable-line react-hooks/exhaustive-deps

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
        setRows(l => cover((l || []).map(x => {
          if (!x.ref) return x;
          const g = got.get(x.ref);
          return { ...x, pick: !!g && !x.exists, why: g?.why || "", ...(g && g.offset !== null ? { offset: g.offset, due: dueOf(g.offset) } : {}) };
        }), areasRef.current));
      } else {
        setSummary(r.summary); setAsk(r.ask);
        // AI 讀過全文（含 PDF），以它的判斷為準；它說沒提到、但文字裡找得到原句的，還是算有需求
        const ai = new Map<string, any>((r.areas || []).map((x: any) => [x.name, x]));
        putAreas(areasRef.current.map(a => {
          const g = ai.get(a.name);
          if (!g || a.set || g.need === "沒提到") return a;
          return { ...a, on: g.need === "要", by: g.need === "要" ? "AI" : "不用", why: g.why || a.why };
        }));
        setRows(l => {
          const seen = new Set((l || []).map(x => same(x.title)));
          return cover((l || []).filter(x => x.from !== "客戶需求").concat(r.items.filter((x: any) => { const k = same(x.title); if (seen.has(k)) return false; seen.add(k); return true; })
            .map((x: any, i: number) => ({ key: "N" + i, from: "客戶需求", title: x.title, category: x.category, priority: x.priority, offset: x.offset, due: dueOf(x.offset, x.due),
              why: x.why, note: "", projects: [], late: 0, exists: have.has(same(x.title)), pick: !have.has(same(x.title)), area: x.area || null, main: !!x.main }))), areasRef.current);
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
      const c = await call<any>("plan.candidates", { project_id: project.id, content: typed, text: (doc as any).text || "", use_quote: useQuote });
      setSimilar(c.similar);
      const list: Area[] = (c.areas || []).map((a: any) => ({ name: a.name, on: a.need, by: a.by, why: a.why }));
      putAreas(list);
      // PDF 只有 AI 讀得到；還沒讀到之前，沒提到的類別不能當成不需要
      const off = new Set(list.filter(a => !a.on && (a.by === "不用" || !(doc as any).pdf_base64)).map(a => a.name));
      // AI 還沒回來（或不能用）時，先勾參考工作，需求用不到的類別不勾；過往專案的由 AI 或同仁挑
      setRows(cover(c.items.map((x: any) => {
        const exists = have.has(same(x.title));
        return { ...x, key: x.ref, due: dueOf(x.offset), why: "", exists, pick: !exists && x.from === "參考工作" && !(x.area && off.has(x.area)) && !(x.basic && !list.some(a => a.name === x.area && a.on)) };
      }), list));
      readPart("pick"); readPart("extra");
    } catch (e) { setErr(e instanceof DOMException ? "讀不到這個檔案，請重新選擇一次。" : (e as Error).message); }
    finally { setStarting(false); }
  };
  const saveOnly = async () => {
    if (await run(() => call("plan.addNeed", { project_id: project.id, need: need() }), "已儲存客戶需求")) onDone();
  };
  // 改從別的專案複製或從 Excel 匯入：這裡已經填好的需求（含檔案）先存起來，下一步就不用再填
  const other = async (mode: "copy" | "file") => {
    if (!fresh) return onOther(mode, false, content);
    if (await run(() => call("plan.addNeed", { project_id: project.id, need: need() }), "已儲存客戶需求")) onOther(mode, true, "");
  };
  const set = (key: string, patch: Partial<Row>) => setRows(l => (l || []).map(r => r.key === key ? { ...r, ...patch } : r));
  const toggleArea = (name: string, on: boolean) => {
    const next = areas.map(a => (a.name === name ? { ...a, on, set: true } : a));
    putAreas(next);
    setRows(l => (on ? cover(l || [], next) : (l || []).map(r => (r.area === name ? { ...r, pick: false } : r))));
  };
  const listed = (name: string) => (rows || []).filter(r => r.area === name && (r.pick || r.exists));
  const gaps = areas.filter(a => a.on && !listed(a.name).length).map(a => a.name);
  const chosen = (rows || []).filter(r => r.pick && !r.exists);
  const add = async () => {
    if (gaps.length && !confirm("這幾類需要做，但還沒有列工作：" + gaps.join("、") + "。\n確定先不列？")) return;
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
        <button className="btn" disabled={busy || starting} onClick={() => other("copy")}>從別的專案複製</button>
        <button className="btn" disabled={busy || starting} onClick={() => other("file")}>從 Excel 匯入</button>
        <span className="spacer" />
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
      {failed.map(p => <p key={p} className="error">{p === "pick" ? "AI 沒有挑好參考與過往工作，目前先依需求文字勾選參考工作" : "AI 沒有讀出需求裡的額外工作"}（{state[p].slice(3)}）<button className="btn small" disabled={reading} onClick={() => readPart(p)}>再試一次</button></p>)}
      {warn && <div className="banner warn"><span>{warn}</span></div>}
      {(summary.length > 0 || ask.length > 0) && <div className="plan-notes">
        {summary.length > 0 && <div><b>需求重點</b><ul>{summary.map((s, i) => <li key={i}>{s}</li>)}</ul></div>}
        {ask.length > 0 && <div><b>建議向客戶確認</b><ul>{ask.map((s, i) => <li key={i}>{s}</li>)}</ul></div>}
      </div>}
      {similar.length > 0 ? <details className="small plan-similar"><summary>參考了 {similar.length} 個過往專案：{similar.map(s => s.name).join("、")}</summary>
        <ul>{similar.map(s => <li key={s.id}>{s.name}（{s.start_date ? s.start_date.replace(/-/g, "/") : "日期不明"}・{s.tasks} 項工作）
          {s.success_notes && <span className="block">做得好：{s.success_notes}</span>}{s.improve_notes && <span className="block red">要改進：{s.improve_notes}</span>}</li>)}</ul></details>
        : <p className="muted small">系統裡還沒有類似的過往專案（同類型、同客戶或名稱相近，而且有工作紀錄），這次只對照需求與參考工作。</p>}
      {areas.length > 0 && <section>
        <h3>{areas.length} 類工作核對 <small className="muted">有需求就列進待辦・需要 {areas.filter(a => a.on).length} 類{gaps.length > 0 && <span className="red">，{gaps.length} 類還沒列工作</span>}</small></h3>
        <div className="plan-areas">{areas.map(a => {
          const mine = listed(a.name), unread = !a.on && !a.by && !!body.current?.pdf_base64 && state.extra !== "ok";
          return <label key={a.name} className={a.on ? "on" : ""}>
            <input type="checkbox" checked={a.on} disabled={reading} onChange={e => toggleArea(a.name, e.target.checked)} />
            <span><b>{a.name}</b>{" "}
              <small className={unread ? "red" : "muted"}>{a.set ? (a.on ? "自己勾選" : "自己取消") : a.by === "不用" ? "需求寫明不用：" + a.why : a.by === "必備" ? "每案必備" : a.by === "建議" ? "需求沒提到，依經驗建議列入" : a.on ? "需求：" + (a.why || "有提到") : unread ? (reading ? "等 AI 讀檔案" : "檔案沒讀到，請自己核對") : "需求沒提到"}</small>
              {(a.on || mine.length > 0) && (mine.length ? <small className="block">{mine.slice(0, 3).map(r => r.title).join("、")}{mine.length > 3 ? " 等 " + mine.length + " 項" : ""}</small> : <small className="block red">還沒列工作</small>)}</span>
          </label>;
        })}</div>
      </section>}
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
