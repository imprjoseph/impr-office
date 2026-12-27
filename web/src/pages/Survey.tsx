import { useCallback, useRef, useState } from "react";
import { ApiError, call } from "../api";
import { Empty, Field, Modal, RecordForm, useAction, useLookups, useToast } from "../ui";
import { unzip } from "../xlsx";
import {
  SURVEY_EVENT_TYPES, SURVEY_EXTRAS, SURVEY_SETTINGS, forSetting, SURVEY_MEASURES, SURVEY_SECTIONS, SurveyCheck, SurveyItem, SurveyRequirement,
  parseJson, printSurvey, readRequirementFile, surveyLink, surveyProgress,
} from "../survey";
import { cautionGroups } from "../surveyCautions";
import { SurveyPhotoPanel } from "./SurveyPhotoPanel";

const SECTION_NAMES = SURVEY_SECTIONS.map(s => s.title);


/**
 * 勾選一項就存一項（survey.setCheck 在後端合併），多人同時在現場勾不會互相蓋掉。
 * 狀態改了馬上存；備註打完離開欄位才存。存完拿回別人剛勾的結果一起顯示。
 */
export function useSurveyChecks(surveyId: string, initial: string | null | undefined, version: string) {
  const toast = useToast();
  const [checks, setChecks] = useState<Record<string, SurveyCheck>>(() => parseJson(initial, {}));
  const ver = useRef(version);
  const [saving, setSaving] = useState(0);
  const editing = useRef<string | null>(null);
  const merge = useCallback((server: Record<string, SurveyCheck>, v: string) => {
    ver.current = v;
    // 正在打字的那一格先不蓋掉
    setChecks(c => { const k = editing.current; return k && c[k] ? { ...server, [k]: { ...server[k], note: c[k].note } } : server; });
  }, []);
  const commit = useCallback(async (id: string, value: SurveyCheck) => {
    setSaving(n => n + 1);
    try {
      const r = await call<any>("survey.setCheck", { id: surveyId, key: id, value });
      merge(r.checks, r.updated_at);
    } catch (e) { toast((e as Error).message || "沒存到，請再試一次", "err"); }
    finally { setSaving(n => n - 1); }
  }, [surveyId, merge, toast]);
  const setState = (id: string, state: SurveyCheck["state"]) => { setChecks(c => ({ ...c, [id]: { ...c[id], state } })); commit(id, { state }); };
  const setNote = (id: string, note: string) => { editing.current = id; setChecks(c => ({ ...c, [id]: { ...c[id], note } })); };
  const latest = useRef(checks);
  latest.current = checks;
  const noteDone = (id: string, before?: string) => {
    editing.current = null;
    const note = latest.current[id]?.note || "";
    if (note !== (before || "")) commit(id, { note });
  };
  return { checks, setChecks, setState, setNote, noteDone, merge, ver, saving: saving > 0 };
}

export const SURVEY_FIELDS: Field[] = [
  { name: "survey_date", label: "場勘日期", type: "date", required: true },
  { name: "location", label: "場勘地點（場地／廳名）", required: true },
  { name: "venue_setting", label: "室內還是室外？（會依此調整檢核項目與注意事項）", type: "select", options: SURVEY_SETTINGS, required: true },
  { name: "venue_address", label: "場地地址", full: true },
  { name: "venue_contact", label: "場地窗口／電話" },
  { name: "surveyor_accounts", label: "場勘人員（可多位，用、分開）" },
  { name: "event_type", label: "活動類型（會列出該類型的注意事項）", type: "select", options: SURVEY_EVENT_TYPES },
  { name: "est_attendance", label: "預估人數", type: "number" },
];

/** 專案頁的提醒：沒排場勘、或場勘表還沒印，都要看得到。 */
export function SurveyBanner({ surveys, onOpen }: { surveys: any[]; onOpen: () => void }) {
  const active = surveys.filter(s => s.status !== "取消");
  const unprinted = active.filter(s => s.status === "已排定" && !s.printed_at);
  if (active.length && !unprinted.length) return null;
  return (
    <div className="banner warn" role="status">
      <span>{active.length ? `場勘表還沒印（${unprinted.map(s => s.survey_date.replace(/-/g, "/") + " " + s.location).join("、")}）。場勘前一定要印出來帶去。` : "這個專案還沒排場勘。每個專案場勘前都要印場勘表。"}</span>
      <button className="btn" onClick={onOpen}>{active.length ? "前往列印" : "排定場勘"}</button>
    </div>
  );
}

export function Surveys({ project, surveys, reload, startNew }: { project: any; surveys: any[]; reload: () => void; startNew?: boolean }) {
  const lk = useLookups();
  const { busy, run } = useAction();
  const [creating, setCreating] = useState(!!startNew && !surveys.length);
  const [openId, setOpenId] = useState<string | null>(surveys.length === 1 ? surveys[0].id : null);
  // 加第二個地點：日期、人員、類型沿用上一次的，地點一定要重填；需求書的特別需求可以一起帶過去（勾選結果不帶）
  const last = surveys.filter(s => s.status !== "取消").slice(-1)[0];
  const source = [...surveys].reverse().find(s => parseJson<SurveyRequirement[]>(s.requirements, []).length);
  const sourceCount = source ? parseJson<SurveyRequirement[]>(source.requirements, []).length : 0;
  const [copyReqs, setCopyReqs] = useState(true);
  const seed = last
    ? { survey_date: last.survey_date, surveyor_accounts: last.surveyor_accounts, event_type: last.event_type, est_attendance: last.est_attendance }
    : { location: project.venue || "", event_type: SURVEY_EVENT_TYPES.includes(project.project_type) ? project.project_type : null,
      venue_setting: project.project_type === "園遊會" ? "室外" : null };
  const addLabel = last ? "＋ 加另一個地點" : "＋ 排定場勘";
  const create = async (v: any) => {
    const record = source && copyReqs ? { ...v, requirements: source.requirements, requirement_file: source.requirement_file || null } : v;
    const r = await run(() => call<any>("survey.create", { project_id: project.id, record }), "已排定場勘，也加進專案工作");
    if (r) { setCreating(false); setOpenId(r.id); reload(); }
  };
  return (
    <>
      <div className="toolbar">
        <button className="btn primary" onClick={() => setCreating(true)}>{addLabel}</button>
        <span className="muted">一個地點一份清單，有兩個地點就加兩次，分開勾選、分開列印。排定後會在「工作」加一項場勘。</span>
      </div>
      {!surveys.length && <Empty text="還沒有場勘。按「排定場勘」填場勘日期與地點。" />}
      {surveys.map(s => (
        <SurveyCard key={s.id} project={project} survey={s} open={openId === s.id} onToggle={() => setOpenId(openId === s.id ? null : s.id)} reload={reload} nameOf={lk.nameOf} />
      ))}
      {creating && (
        <Modal title={last ? "加另一個場勘地點" : "排定場勘"} onClose={() => setCreating(false)}>
          <RecordForm fields={SURVEY_FIELDS} seed={seed}
            extra={source && <label className="svl-filter"><input type="checkbox" checked={copyReqs} onChange={e => setCopyReqs(e.target.checked)} /> 帶入「{source.location}」的需求書特別需求（{sourceCount} 項）</label>}
            onSubmit={create} onCancel={() => setCreating(false)} busy={busy} submitLabel="排定場勘" />
        </Modal>
      )}
    </>
  );
}

function SurveyCard({ project, survey: listed, open, onToggle, reload, nameOf }: { project: any; survey: any; open: boolean; onToggle: () => void; reload: () => void; nameOf: (a?: string) => string }) {
  const { busy, run } = useAction();
  const [editing, setEditing] = useState(false);
  // 存檔後馬上用後端回傳的那筆，不等整個專案重新載入；不然這段時間清單和列印還是舊的室內／室外
  const [saved, setSaved] = useState<any>(null);
  const survey = saved && saved.updated_at > listed.updated_at ? saved : listed;
  const toast = useToast();
  const sc = useSurveyChecks(survey.id, survey.checks, survey.updated_at);
  const { checks } = sc;
  const [photoReady,setPhotoReady] = useState(false);
  const loaded = useRef({ requirements: survey.requirements || "", conclusion: survey.conclusion || "", risks: survey.risks || "", next_steps: survey.next_steps || "" });
  const [reqs, setReqs] = useState<SurveyRequirement[]>(() => parseJson(survey.requirements, []));
  const [concl, setConcl] = useState({ conclusion: survey.conclusion || "", risks: survey.risks || "", next_steps: survey.next_steps || "" });
  const [dirty, setDirty] = useState(false);
  const [suggest, setSuggest] = useState<null | { file_name: string; event: any; requirements: (SurveyRequirement & { pick: boolean })[] }>(null);
  const [reading, setReading] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const setting = survey.venue_setting || null;
  const progress = surveyProgress(checks, setting);

  // 勾選是一項一項存的，版本號會一直變；別人只動了勾選時，自動拿新版本再存一次（需求書、結論被別人改過才擋）
  const update = async (patch: any) => {
    try { return await call<any>("survey.update", { id: survey.id, expectedUpdatedAt: sc.ver.current, patch }); }
    catch (e) {
      if ((e as ApiError).code !== "CONFLICT_ERROR") throw e;
      const { survey: cur } = await call<any>("survey.get", { id: survey.id });
      const same = (Object.keys(loaded.current) as (keyof typeof loaded.current)[]).every(k => (cur[k] || "") === loaded.current[k]);
      if (!same) throw e;
      return call<any>("survey.update", { id: survey.id, expectedUpdatedAt: cur.updated_at, patch });
    }
  };
  const save = async (patch: any, ok = "已儲存") => {
    const r = await run(() => update(patch), ok);
    if (r) {
      setDirty(false); sc.ver.current = r.updated_at; setSaved(r);
      // 記住自己存過的內容，下次比對「別人有沒有改」才準
      (Object.keys(loaded.current) as (keyof typeof loaded.current)[]).forEach(k => { if (k in patch) loaded.current[k] = r[k] || ""; });
      reload();
    }
    return r;
  };
  const saveAll = () => save({ requirements: reqs, ...concl });
  const copyLink = async () => {
    const url = surveyLink(survey.id);
    try { await navigator.clipboard.writeText(url); toast("已複製連結，貼給同仁就能在手機上勾選"); }
    catch { prompt("複製這個連結給同仁：", url); }
  };

  const print = async () => {
    // 先存再印，紙本和系統一致；開視窗要在使用者點擊當下，所以先印、再記錄列印
    const current = { ...survey, checks: JSON.stringify(checks), requirements: JSON.stringify(reqs), ...concl };
    if (!printSurvey(project, current, nameOf)) return;
    if (dirty) await save({ requirements: reqs, ...concl }, "已儲存");
    await run(() => call("survey.markPrinted", { id: survey.id }), "已記錄列印");
    reload();
  };

  const pickFile = async (f?: File) => {
    if (!f) return;
    setReading(true);
    try {
      const body = await readRequirementFile(f, unzip);
      const r = await run(() => call<any>("survey.readRequirements", { project_id: project.id, file_name: f.name, ...body }));
      if (r) setSuggest({ ...r, requirements: r.requirements.map((x: any) => ({ ...x, pick: true })) });
    } catch (e) { alert((e as Error).message); }
    finally { setReading(false); if (fileRef.current) fileRef.current.value = ""; }
  };
  const acceptSuggest = async () => {
    if (!suggest) return;
    const merged = reqs.concat(suggest.requirements.filter(r => r.pick).map(({ pick, ...r }) => r));
    const patch: any = { requirements: merged, requirement_file: suggest.file_name };
    if (!survey.est_attendance && suggest.event.attendance) patch.est_attendance = suggest.event.attendance;
    const r = await save(patch, "已加入 " + suggest.requirements.filter(x => x.pick).length + " 項特別需求");
    if (r) { setReqs(merged); setSuggest(null); }
  };
  const addReq = async () => {
    const item = prompt("要特別確認的事（例：口譯廂 2 間）");
    if (!item) return;
    const merged = reqs.concat({ section: "紀錄與下一步", item: item.trim() });
    // 馬上存，線上勾選的同仁才看得到這一項
    if (await save({ requirements: merged }, "已加入")) { setReqs(merged); }
  };
  const removeReq = async (i: number) => {
    const merged = reqs.filter((_, n) => n !== i);
    // 勾選結果跟著位置走：刪掉後面的往前移
    const out: Record<string, SurveyCheck> = {};
    Object.entries(checks).forEach(([k, v]) => {
      const m = /^r(\d+)$/.exec(k); if (!m) out[k] = v; else if (+m[1] < i) out[k] = v; else if (+m[1] > i) out["r" + (+m[1] - 1)] = v; });
    if (await save({ requirements: merged, checks: out }, "已移除")) { setReqs(merged); sc.setChecks(out); }
  };
  const setStatus = (status: string) => save({ status, requirements: reqs, ...concl }, status === "已完成" ? "場勘完成，專案工作也標成完成" : "已更新");
  const remove = () => { if (confirm("刪除這次場勘？對應的場勘工作會改成取消。")) run(() => call("survey.delete", { id: survey.id, expectedUpdatedAt: survey.updated_at }), "已刪除").then(r => r && reload()); };
  const updateInfo = async (v: any) => { if (Object.keys(v).length) { const r = await save(v); if (r) setEditing(false); } else setEditing(false); };

  const rowFor = (i: SurveyItem, extra?: string) => (
    <tr key={i.id}>
      <td><b>{i.title}</b>{i.optional && <small className="tag">選填</small>}{i.place === "out" && <small className="tag">室外</small>}{extra && <small className="tag">{extra}</small>}{i.hint && <small className="muted block">{i.hint}</small>}</td>
      <td><CheckState value={checks[i.id]?.state || ""} onChange={state => sc.setState(i.id, state)} /></td>
      <td><NoteInput sc={sc} id={i.id} placeholder="備註／量到的數字" label={i.title + " 備註"} /></td>
    </tr>
  );

  return (
    <section className="card">
      <div className="svy-head">
        <button className="linklike" onClick={onToggle} aria-expanded={open}>
          <b>{survey.survey_date.replace(/-/g, "/")}・{survey.location}</b>
          <small className="muted block">{survey.status}・{setting || "室內／室外未選"}・必查 {progress.done}/{progress.total}・特別需求 {reqs.length} 項・{survey.printed_at ? "已列印 " + new Date(survey.printed_at).toLocaleString("zh-TW", { dateStyle: "short", timeStyle: "short" }) + "（" + nameOf(survey.printed_by) + "）" : <span className="red">場勘表還沒印</span>}</small>
        </button>
        <div className="svy-btns">
          <button className="btn primary" onClick={print} disabled={busy}>🖨 印場勘表</button>
          <button className="btn" onClick={copyLink}>🔗 線上勾選連結</button>
          {open && <button className="btn" onClick={() => setEditing(true)}>修改日期地點</button>}
        </div>
      </div>
      {open && (
        <>
          {!setting && <div className="banner warn"><span>還沒選室內或室外，下面列出全部項目。選好後會只列適用的項目。</span><button className="btn" onClick={() => setEditing(true)}>選室內／室外</button></div>}
          <h3>需求書特別需求</h3>
          <div className="toolbar">
            <button className="btn" onClick={() => fileRef.current?.click()} disabled={reading || busy}>{reading ? "AI 讀取中…（約半分鐘）" : "上傳需求書，AI 挑出特別需求"}</button>
            <button className="btn" onClick={addReq}>＋ 自己加一項</button>
            {survey.requirement_file && <span className="muted">來源：{survey.requirement_file}</span>}
            <input ref={fileRef} type="file" hidden accept=".pdf,.docx,.txt,.md" onChange={e => pickFile(e.target.files?.[0])} />
          </div>
          {reqs.length ? (
            <table className="svy-table"><tbody>{reqs.map((r, i) => (
              <tr key={i}>
                <td><b>{r.item}</b><small className="tag">{r.section}</small>{(r.detail || r.source) && <small className="muted block">{r.detail}{r.source ? "（" + r.source + "）" : ""}</small>}</td>
                <td><CheckState value={checks["r" + i]?.state || ""} onChange={state => sc.setState("r" + i, state)} /></td>
                <td><NoteInput sc={sc} id={"r" + i} placeholder="現場確認結果" label={r.item + " 結果"} /></td>
                <td><button className="btn danger-link" onClick={() => removeReq(i)} aria-label={"移除 " + r.item}>移除</button></td>
              </tr>
            ))}</tbody></table>
          ) : <p className="muted">還沒有特別需求。上傳需求書（PDF、Word），AI 會列出場勘要特別確認的事，你勾選後加入；印場勘表時放在最前面。</p>}

          <h3>場勘注意事項</h3>
          {!(survey.event_type || project.project_type) && <p className="muted small">還沒選活動類型，先列場地的注意事項。按「修改日期地點」選類型，會再加上該類型的。</p>}
          {cautionGroups(survey, project).map(g => (
            <div key={g.title}>
              <p className="muted small"><b>{g.title}</b>（{g.items.length} 項）</p>
              <table className="svy-table"><tbody>{g.items.map(i => rowFor(i))}</tbody></table>
            </div>
          ))}
          <SurveyPhotoPanel key={survey.id} survey={survey} onReadyChange={setPhotoReady} />
          <h3>必量尺寸（{forSetting(SURVEY_MEASURES, setting).length} 項・cm）</h3>
          <table className="svy-table"><tbody>{forSetting(SURVEY_MEASURES, setting).map(i => rowFor(i))}</tbody></table>
          <h3>依活動類型加拍／加量（有才勾）</h3>
          <table className="svy-table"><tbody>{SURVEY_EXTRAS.map(i => rowFor(i, i.when))}</tbody></table>
          {SURVEY_SECTIONS.map((s, n) => (
            <div key={s.id}>
              <h3>{n + 1}. {s.title}</h3>
              <table className="svy-table"><tbody>{forSetting(s.items, setting).map(i => rowFor(i))}</tbody></table>
            </div>
          ))}
          <h3>場勘結論</h3>
          <div className="svy-concl">
            <label className="full">結論：場地是否適用<textarea value={concl.conclusion} onChange={e => { setConcl({ ...concl, conclusion: e.target.value }); setDirty(true); }} placeholder="一句話即可，例：空間可行，舞台需延伸。" /></label>
            <label className="full">主要風險<textarea value={concl.risks} onChange={e => { setConcl({ ...concl, risks: e.target.value }); setDirty(true); }} placeholder="例：卸貨區共用，進場需錯開。" /></label>
            <label className="full">下一步（負責人／期限）<textarea value={concl.next_steps} onChange={e => { setConcl({ ...concl, next_steps: e.target.value }); setDirty(true); }} placeholder="例：小明 12/18 前追平面圖。" /></label>
          </div>
          <div className="svy-actions">
            <div className="svy-btns">
              <button className="btn primary" onClick={saveAll} disabled={busy || !dirty}>{dirty ? "儲存結論" : sc.saving ? "勾選儲存中…" : "已儲存（勾選會自動存）"}</button>
              {survey.status !== "已完成" && <button className="btn" onClick={() => setStatus("已完成")} title={photoReady?"":"請先補齊必拍照片"} disabled={busy||!photoReady}>場勘完成</button>}
              {survey.status === "已完成" && <button className="btn" onClick={() => setStatus("已排定")} disabled={busy}>改回已排定</button>}
            </div>
            <button className="btn danger-link" onClick={remove} disabled={busy}>刪除這次場勘</button>
          </div>
        </>
      )}
      {editing && (
        <Modal title="修改場勘" onClose={() => setEditing(false)}>
          <RecordForm fields={SURVEY_FIELDS} initial={survey} onSubmit={updateInfo} onCancel={() => setEditing(false)} busy={busy} />
        </Modal>
      )}
      {suggest && (
        <Modal title={"需求書的特別需求：" + suggest.file_name} onClose={() => setSuggest(null)} wide>
          <p className="muted">AI 從需求書挑出場勘要確認的事。請核對後勾選要加入的項目（可以改分類）。{suggest.event.attendance ? "需求書人數：" + suggest.event.attendance + " 人。" : ""}{suggest.event.venue ? "場地：" + suggest.event.venue + "。" : ""}</p>
          {suggest.requirements.length ? (
            <table className="svy-table"><tbody>{suggest.requirements.map((r, i) => (
              <tr key={i}>
                <td><input type="checkbox" checked={r.pick} aria-label={"加入 " + r.item} onChange={e => setSuggest({ ...suggest, requirements: suggest.requirements.map((x, n) => n === i ? { ...x, pick: e.target.checked } : x) })} /></td>
                <td><b>{r.item}</b><small className="muted block">{r.detail}{r.source ? "（" + r.source + "）" : ""}</small></td>
                <td><select value={r.section} aria-label="分類" onChange={e => setSuggest({ ...suggest, requirements: suggest.requirements.map((x, n) => n === i ? { ...x, section: e.target.value } : x) })}>
                  {SECTION_NAMES.map(n => <option key={n}>{n}</option>)}</select></td>
              </tr>
            ))}</tbody></table>
          ) : <p>需求書裡沒有找到場勘要特別確認的事。</p>}
          <div className="svy-btns">
            <button className="btn primary" onClick={acceptSuggest} disabled={busy || !suggest.requirements.some(r => r.pick)}>加入勾選的 {suggest.requirements.filter(r => r.pick).length} 項</button>
            <button className="btn" onClick={() => setSuggest(null)}>取消</button>
          </div>
        </Modal>
      )}
    </section>
  );
}

function NoteInput({ sc, id, placeholder, label }: { sc: ReturnType<typeof useSurveyChecks>; id: string; placeholder: string; label: string }) {
  const before = useRef<string | undefined>(undefined);
  return <input value={sc.checks[id]?.note || ""} placeholder={placeholder} aria-label={label}
    onFocus={() => { before.current = sc.checks[id]?.note; }} onChange={e => sc.setNote(id, e.target.value)} onBlur={() => sc.noteDone(id, before.current)} />;
}

function CheckState({ value, onChange }: { value: string; onChange: (v: any) => void }) {
  return (
    <select value={value} onChange={e => onChange(e.target.value)} aria-label="檢核結果" className={value === "pending" ? "red" : ""}>
      <option value="">未確認</option><option value="ok">☑ 已確認</option><option value="pending">⚑ 待確認</option><option value="na">— 不適用</option>
    </select>
  );
}
