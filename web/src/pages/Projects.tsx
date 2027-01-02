import { useEffect, useRef, useState } from "react";
import { ContractBanner, Contracts } from "./Contracts";
import { SurveyBanner, Surveys } from "./Survey";
import { NeedsCard, TaskPlan } from "./TaskPlan";
import { call } from "../api";
import { projectYear } from "../ProjectPick";
import { MeetingList } from "./Meetings";
import { Place, useRowDrag } from "../rowDrag";
import { TaskRow, tasksFromGrid } from "../taskImport";
import { quoteTemplate, taskTemplate } from "../importTemplates";
import { SheetFile } from "../SheetFile";
import { ProjectImport } from "./ProjectImport";
import { openPrint } from "../print";
import { pdfSettlement, printSettlement, Settlement } from "../settlementPrint";
import { PROJECT_TYPES } from "../constants";
import { quoteAmount, quoteFromGrid } from "../quoteImport";
import { Grid } from "../xlsx";
import { Badge, Field, Loading, Modal, Page, RecordForm, SavingBadge, Table, Tabs, money, pct, shortDate, todayIso, useAction, useListSave, useLoad, preload, useLookups, useSaveQueue, useToast } from "../ui";

// 活動類型：和後端 PROJECT_TYPES 一致（「頒獎典禮」已改為「典禮」）
export { PROJECT_TYPES };

/** 客戶窗口的建議清單跟著選的客戶走（客戶的主要窗口＋聯絡人）。 */
function useClientContacts(initialClientId?: string | null) {
  const [clientId, setClientId] = useState<string | null>(initialClientId || null);
  const [contacts, setContacts] = useState<any[]>([]);
  useEffect(() => {
    if (!clientId) { setContacts([]); return; }
    let alive = true;
    call<any[]>("project.clientContacts", { client_id: clientId }).then(r => { if (alive) setContacts(r); }).catch(() => setContacts([]));
    return () => { alive = false; };
  }, [clientId]);
  return { contacts, setClientId };
}

function projectFields(contacts: any[], code?: "new" | "edit"): Field[] {
  return [
  ...(code ? [{ name: "code", label: "案件編號（專案代碼）", required: code === "edit",
    hint: code === "new" ? "空白會自動編號：民國年＋月＋流水號，例如 11601008" : "可以改成客戶或公司的編號，不能和其他專案重複" } as Field] : []),
  { name: "name", label: "專案名稱", required: true, full: true },
  { name: "client_id", label: "客戶", type: "client", hint: "清單裡沒有的客戶，請先到「資源 → 客戶」新增" },
  { name: "client_contact", label: "客戶窗口", type: "combo", options: contacts.map(c => [c.name, [c.title, c.info].filter(Boolean).join("・")] as [string, string]),
    hint: contacts.length ? "可從客戶的聯絡人選，選了會自動帶職稱與聯絡方式；也可以直接打名字" : "直接打名字；客戶資料有聯絡人時可以用選的" },
  { name: "client_contact_title", label: "窗口職稱" },
  { name: "client_contact_info", label: "窗口電話／Email" },
  { name: "project_type", label: "活動類型", type: "select", options: PROJECT_TYPES, hint: "依類型代入參考工作項目" },
  { name: "venue", label: "地點" },
  { name: "start_date", label: "活動日期", type: "date", hint: "套用範本時，工作截止日以這天為 T 日" },
  { name: "end_date", label: "結束日期", type: "date" },
  { name: "pm_account", label: "PM", type: "person", filter: (p: any) => p.office_role !== "admin" && p.kind !== "派遣" },
  { name: "drive_folder_url", label: "專案資料夾網址", type: "url", full: true },
  ];
}
const FINANCE_FIELDS: Field[] = [
  { name: "contract_amount", label: "合約金額", type: "number" },
  { name: "margin_threshold", label: "毛利警示門檻（0.2 = 20%）", type: "number" },
  { name: "invoice_date", label: "開發票日期", type: "date" },
  { name: "received_date", label: "入帳日期", type: "date", hint: "客戶款項實際入帳的日期" },
];

export function ProjectList() {
  const lk = useLookups();
  const list = useLoad<any[]>("project.list");
  const { data, error, loading } = list;
  // 新增時預先帶入的內容（從行事曆點某一天新增，就帶入活動日期）；null = 沒在新增
  const [creating, setCreating] = useState<any | null>(null);
  const [pasting, setPasting] = useState(false);
  const [view, setView] = useState(() => localStorage.getItem("impr_project_view") || "list");
  const switchView = (v: string) => { setView(v); localStorage.setItem("impr_project_view", v); };
  // 新專案的工作從哪來：plan 依客戶需求列出（建好後接著輸入需求）、copy 其他專案、file Excel、none 先不加
  const [source, setSource] = useState("plan");
  const [needs, setNeeds] = useState("");
  const [copyFrom, setCopyFrom] = useState("");
  const [keepOwners, setKeepOwners] = useState(false);
  const [sheet, setSheet] = useState<Grid | null>(null);
  const [newStart, setNewStart] = useState("");
  const opts = useLoad<any>(creating ? "project.options" : null);
  const imported = sheet ? tasksFromGrid(sheet, { people: lk.people, options: opts.data, ref: newStart || todayIso() }) : [];
  const openCreate = (seed: any) => { setCreating(seed); setNewType(""); setNewStart(seed.start_date || ""); setSource("plan"); setNeeds(""); setCopyFrom(""); setKeepOwners(false); setSheet(null); };
  const [newType, setNewType] = useState("");
  const newContacts = useClientContacts(null);
  const [stage, setStage] = useState("進行中");
  const [q, setQ] = useState("");
  // 年度與活動類型篩選，記在這台設備上
  const [year, setYear] = useState(() => localStorage.getItem("impr_project_year") || "");
  const [ptype, setPtype] = useState(() => localStorage.getItem("impr_project_type") || "");
  const pickYear = (v: string) => { setYear(v); localStorage.setItem("impr_project_year", v); };
  const pickType = (v: string) => { setPtype(v); localStorage.setItem("impr_project_type", v); };
  const yearOf = projectYear;
  const years = [...new Set((data || []).map(yearOf).filter(Boolean))].sort().reverse();
  const allTypes = useLoad<string[]>("project.types");
  const types = [...new Set([...(allTypes.data || []), ...(data || []).map(p => p.project_type || "其他")])];
  const { busy, run } = useAction();
  const closed = ["活動完成", "結案中", "已結案", "暫停"];
  const rows = (data || []).filter(p => (stage === "全部" || (stage === "進行中" ? !closed.includes(p.stage) : closed.includes(p.stage))) &&
    (!year || yearOf(p) === year) && (!ptype || (p.project_type || "其他") === ptype) &&
    (!q || (p.name + p.code + (p.client_name || "")).toLowerCase().includes(q.toLowerCase())));
  // 排序記在這台設備上；沒填活動日期的一律排最後，日期相同再依編號
  const [sort, setSort] = useState(() => localStorage.getItem("impr_project_sort") || "date-desc");
  const pickSort = (v: string) => { setSort(v); localStorage.setItem("impr_project_sort", v); };
  const byCode = (a: any, b: any) => String(a.code || "").localeCompare(String(b.code || ""), "en", { numeric: true });
  const sorted = [...rows].sort((a, b) => {
    const dir = sort.endsWith("asc") ? 1 : -1;
    if (sort.startsWith("code")) {
      // 數字案號在前，EVT 這類舊編號一律排後面
      const m = /^\d/.test(a.code || ""), n = /^\d/.test(b.code || "");
      return m !== n ? (m ? -1 : 1) : dir * byCode(a, b);
    }
    const x = a.start_date || "", y = b.start_date || "";
    if (!x !== !y) return x ? -1 : 1;
    return dir * (x.localeCompare(y) || byCode(a, b));
  });
  const create = async (values: any) => {
    if (source === "copy" && !copyFrom) { alert("請選擇要複製的專案"); return; }
    if (source === "file" && !imported.length) { alert("請先選擇要匯入的 Excel 檔"); return; }
    if ((source === "copy" || source === "file") && needs.trim().length < 10) { alert("列出工作前，請先寫客戶需求（至少 10 個字）。要上傳需求書或報價單，請改選「依客戶需求列出」。"); return; }
    const from = source === "copy" ? { copyFrom, keepOwners, needs } : source === "file" ? { tasks: imported.map(t => t.record), needs } : {};
    const r = await run(() => call<any>("project.create", { record: values, ...from }), "已建立專案");
    if (!r) return;
    setCreating(null); lk.refresh(["projects"]);
    // 行事曆上新增的留在行事曆，看得到排進去的位置；列表上新增的直接進專案
    if (source === "plan") location.hash = "#/projects/" + r.project.id + "/plan";
    else if (view === "calendar") list.reload(); else location.hash = "#/projects/" + r.project.id;
  };
  return (
    <Page title="專案與工作" sub="一場活動一個專案；每天更新狀態、最新進度、下一步、卡關原因，燈號由系統計算。"
      actions={<>
        <div className="seg" role="group" aria-label="檢視方式">
          <button className={view === "list" ? "on" : ""} onClick={() => switchView("list")}>列表</button>
          <button className={view === "calendar" ? "on" : ""} onClick={() => switchView("calendar")}>行事曆</button>
        </div>
        {lk.can("admin", "manager") && <button className="btn" disabled={!data} onClick={() => setPasting(true)}>貼上清單</button>}
        <button className="btn primary" onClick={() => openCreate({})}>＋ 新增專案</button>
      </>}>
      <div className="toolbar">
        <Tabs tabs={[["進行中", "進行中"], ["已結束", "已結束"], ["全部", "全部"]]} value={stage} onChange={setStage} />
        <select className="btn" value={year} onChange={e => pickYear(e.target.value)} aria-label="年度">
          <option value="">全部年度</option>
          {(year && !years.includes(year) ? [year, ...years] : years).map(y => <option key={y} value={y}>{y} 年</option>)}
        </select>
        <select className="btn" value={ptype} onChange={e => pickType(e.target.value)} aria-label="活動類型">
          <option value="">全部類型</option>
          {(ptype && !types.includes(ptype) ? [ptype, ...types] : types).map(t => <option key={t} value={t}>{t}</option>)}
        </select>
        {view === "list" && <select className="btn" value={sort} onChange={e => pickSort(e.target.value)} aria-label="排序">
          <option value="date-desc">日期：新到舊</option>
          <option value="date-asc">日期：舊到新</option>
          <option value="code-desc">編號：大到小</option>
          <option value="code-asc">編號：小到大</option>
        </select>}
        <input type="search" placeholder="搜尋名稱、編號、客戶" value={q} onChange={e => setQ(e.target.value)} aria-label="搜尋專案" />
      </div>
      <Loading error={error} loading={loading && !data} />
      {data && view === "calendar" && <ProjectCalendar list={list} rows={rows} onAdd={date => openCreate({ start_date: date })} />}
      {data && view === "list" && <Table rows={sorted} onRow={p => { location.hash = "#/projects/" + p.id; }} onRowIntent={p => preload("project.get", { id: p.id })} columns={[
        { key: "light", label: "燈號", render: p => p.light ? <Badge text={p.light} /> : "—" },
        { key: "name", label: "專案", render: p => <><b>{p.name}</b><small className="muted block">{p.code}・{p.project_type || "其他"}・{p.client_name || "—"}</small></> },
        { key: "start_date", label: "活動日", render: p => shortDate(p.start_date) },
        { key: "pm", label: "PM", render: p => lk.nameOf(p.pm_account), hideSm: true },
        { key: "stage", label: "階段", hideSm: true },
        { key: "progress", label: "完成", num: true, render: p => p.stats.done + "/" + p.stats.total },
        { key: "margin", label: "毛利", num: true, hideSm: true, render: p => p.margin_rate != null ? <span className={p.margin_alert ? "red" : ""}>{pct(p.margin_rate)}</span> : "—" },
      ]} empty="沒有符合的專案。" />}
      {pasting && <ProjectImport projects={data || []} onClose={() => setPasting(false)} onDone={() => { setPasting(false); list.reload(); lk.refresh(["projects"]); }} />}
      {creating && (
        <Modal title={"新增專案" + (creating.start_date ? "（" + creating.start_date + "）" : "")} onClose={() => setCreating(null)}>
          <RecordForm fields={projectFields(newContacts.contacts, "new").concat(lk.can("admin", "manager", "accountant") ? FINANCE_FIELDS : [])} initial={undefined} seed={creating}
            onSubmit={create} onCancel={() => setCreating(null)} busy={busy} submitLabel="建立"
            onValuesChange={(name, v) => { if (name === "project_type") setNewType(v || ""); if (name === "start_date") setNewStart(v || ""); if (name === "client_id") newContacts.setClientId(v || null); }}
            extra={<>
              <label className="field" style={{ marginTop: 12 }}><span>工作項目</span>
                <select value={source} onChange={e => setSource(e.target.value)}>
                  <option value="plan">依客戶需求列出（建議；下一步輸入需求或上傳檔案）</option>
                  <option value="copy">複製其他專案的工作</option>
                  <option value="file">從 Excel 匯入</option>
                  <option value="none">先不加</option>
                </select></label>
              {(source === "copy" || source === "file") && <label className="field full" style={{ marginTop: 12 }}><span>客戶需求（必填）</span>
                <textarea rows={4} maxLength={8000} value={needs} onChange={e => setNeeds(e.target.value)} placeholder="人數、形式、特別要求、期限…" /></label>}
              {source === "copy" && <>
                <div className="toolbar">
                  <select className="btn" style={{ flex: "1 1 260px", minWidth: 0 }} value={copyFrom} onChange={e => setCopyFrom(e.target.value)} aria-label="要複製的專案">
                    <option value="">請選擇專案</option>
                    {copySources(data || [], newType).map(p => <option key={p.id} value={p.id}>{p.name}（{p.start_date ? p.start_date.replace(/-/g, "/") : "日期未定"}・{p.stats.total} 項）</option>)}
                  </select>
                  <OwnerSelect keep={keepOwners} onChange={setKeepOwners} />
                </div>
                <p className="muted small">全部工作都會複製，狀態從「未開始」起算，截止日依兩案的活動日期推算{!newStart && "；還沒填活動日期，截止日會是空白"}。只要其中幾項的話，可以先不加，建好後在專案裡用「複製其他專案」勾選。</p>
              </>}
              {source === "file" && <>
                <TaskFile onSheet={setSheet} />
                {sheet && <ImportSummary rows={imported} />}
              </>}
              {source === "plan" && <p className="muted small" style={{ margin: "6px 0 0" }}>
                按「建立」後，接著輸入客戶需求，或上傳需求書、報價單。系統會對照過去類似的專案列出待辦。活動日期和活動類型先填好，會列得比較準。
              </p>}
            </>} />
        </Modal>
      )}
    </Page>
  );
}

/** 可以複製的專案：有工作的，同活動類型排前面，其餘照活動日期新到舊。 */
function copySources(projects: any[], type?: string | null, exceptId?: string) {
  const same = (p: any) => Number((p.project_type || "其他") === (type || "其他"));
  return projects.filter(p => p.id !== exceptId && p.stats.total > 0).sort((a, b) => same(b) - same(a));
}

function OwnerSelect({ keep, onChange }: { keep: boolean; onChange: (keep: boolean) => void }) {
  return (
    <select className="btn" value={keep ? "keep" : "pm"} onChange={e => onChange(e.target.value === "keep")} aria-label="負責人">
      <option value="pm">負責人：本專案 PM</option><option value="keep">負責人：沿用原專案</option>
    </select>
  );
}

export function ProjectDetail({ id, start }: { id: string; start?: string }) {
  const lk = useLookups();
  const { data, error, loading, reload, setData } = useLoad<any>("project.get", { id });
  const opts = useLoad<any>("project.options");
  const [tab, setTab] = useState(start === "contract" || start === "survey" || start === "close" ? start : "tasks");
  const [planning, setPlanning] = useState(start === "plan");
  // 正在從別的專案複製（copy）或從 Excel 匯入（file）工作；ask＝還沒有客戶需求，要一起填
  const [adding, setAdding] = useState<{ mode: "copy" | "file"; ask: boolean; typed: string } | null>(null);
  // 網址的 /plan 只在剛建好時用一次；關掉後拿掉，重新整理才不會又跳出來
  const endPlan = () => { setPlanning(false); if (/\/plan$/.test(location.hash)) history.replaceState(null, "", location.hash.replace(/\/plan$/, "")); };
  const [editing, setEditing] = useState(false);
  const [newSurvey, setNewSurvey] = useState(false);
  const { busy, run } = useAction();
  if (!data) return <Page title="專案"><Loading error={error} loading={loading} /></Page>;
  const p = data.project;
  const noNeeds = !data.tasks.length && !(data.needs || []).length;
  const added = () => { setAdding(null); reload(); };
  const saveProject = async (patch: any) => {
    const r = await run(() => call("project.update", { id: p.id, expectedUpdatedAt: p.updated_at, patch }), "已儲存");
    if (r) { setEditing(false); reload(); lk.refresh(["projects"]); }
  };
  const canDelete = lk.can("admin", "manager") || p.pm_account === lk.me.account;
  const removeProject = async () => {
    const typed = prompt("刪除後，這個專案的工作、會議、預算科目都會一起刪除，供應商檔期會取消。\n確定要刪除請輸入專案名稱：「" + p.name + "」");
    if (typed === null) return;
    if (typed.trim() !== p.name.trim()) { alert("名稱不符，沒有刪除。"); return; }
    const r = await run(() => call<any>("project.delete", { id: p.id, expectedUpdatedAt: p.updated_at }), "已刪除專案「" + p.name + "」");
    if (r) { lk.refresh(["projects"]); location.hash = "#/projects"; }
  };
  // 階段先換到畫面上，背景寫入；失敗再換回來
  const setStage = async (stage: string) => {
    if (stage === "已結案") { setTab("close"); return; } // 結案要確認歸檔並經主管確認
    const before = p.stage;
    setData((d: any) => d && { ...d, project: { ...d.project, stage } });
    try {
      await call("project.setStage", { id: p.id, expectedUpdatedAt: p.updated_at, stage });
      reload();
    } catch (e) {
      setData((d: any) => d && { ...d, project: { ...d.project, stage: before } });
      alert("階段沒有改成功：" + (e as Error).message);
    }
  };
  return (
    <Page title={p.name} sub={p.code + "・" + (p.client_name || "客戶未填") + (p.client_contact ? "（窗口 " + p.client_contact + (p.client_contact_info ? " " + p.client_contact_info : "") + "）" : "") + "・" + (p.start_date ? p.start_date.replace(/-/g, "/") : "日期未定") + (p.venue ? "・" + p.venue : "")}
      actions={<>
        <a className="btn" href="#/projects">← 專案列表</a>
        <select className="btn" value={p.stage} onChange={e => setStage(e.target.value)} aria-label="執行階段" disabled={busy}>
          {(opts.data?.stages || [p.stage]).map((s: string) => <option key={s}>{s}</option>)}
        </select>
        <button className="btn" onClick={() => { setNewSurvey(true); setTab("survey"); }}>📋 場勘</button>
        <button className="btn" onClick={() => setEditing(true)}>編輯專案</button>
      </>}>
      {tab !== "contract" && p.stage !== "已結案" && p.stage !== "暫停" && <ContractBanner items={data.contracts || []} onOpen={() => setTab("contract")} />}
      {tab !== "survey" && <SurveyBanner surveys={data.surveys || []} onOpen={() => { setNewSurvey(!(data.surveys || []).length); setTab("survey"); }} />}
      <div className="stats">
        <div className="stat">{p.light ? <Badge text={p.light} /> : <b>—</b>}<span>燈號</span></div>
        <div className="stat"><b>{p.stats.done}/{p.stats.total}</b><span>完成</span></div>
        <div className="stat"><b className={p.stats.overdue ? "red" : ""}>{p.stats.overdue}</b><span>逾期</span></div>
        <div className="stat"><b className={p.stats.blocked ? "red" : ""}>{p.stats.blocked}</b><span>卡關</span></div>
        {data.canSeeFinance && <div className="stat"><b className={p.margin_alert ? "red" : ""}>{pct(p.margin_rate)}</b><span>毛利率</span></div>}
        <div className="stat"><b>{lk.nameOf(p.pm_account)}</b><span>PM</span></div>
      </div>
      <Tabs value={tab} onChange={setTab} tabs={([["tasks", "工作"], ["contract", "合約要求"], ["survey", "場勘"], ["meetings", "會議"], ["suppliers", "供應商檔期"]] as [string, string][])
        .concat(data.canSeeFinance ? [["budget", "報價單與毛利"]] : []).concat([["close", "結案"]])} />
      {tab === "tasks" && <Tasks project={p} tasks={data.tasks} needs={data.needs || []} options={opts.data} reload={reload} onPlan={() => setPlanning(true)} onAdd={mode => setAdding({ mode, ask: noNeeds, typed: "" })} />}
      {planning && <TaskPlan project={p} tasks={data.tasks} needs={data.needs || []} canSeeFinance={!!data.canSeeFinance} onClose={endPlan} onDone={() => { endPlan(); setTab("tasks"); reload(); }}
        onOther={(mode, saved, typed) => { setAdding({ mode, ask: !saved && noNeeds, typed }); endPlan(); setTab("tasks"); if (saved) reload(); }} />}
      {adding?.mode === "copy" && <TaskCopy project={p} askNeeds={adding.ask} typed={adding.typed} onClose={() => setAdding(null)} onDone={added} />}
      {adding?.mode === "file" && <TaskImport project={p} tasks={data.tasks} options={opts.data} askNeeds={adding.ask} typed={adding.typed} onClose={() => setAdding(null)} onDone={added} />}
      {tab === "contract" && <Contracts project={p} items={data.contracts || []} canSeeFinance={!!data.canSeeFinance} reload={reload} />}
      {tab === "survey" && <Surveys key={newSurvey ? "new" : "list"} project={p} surveys={data.surveys || []} reload={reload} startNew={newSurvey} />}
      {tab === "meetings" && <Meetings project={p} meetings={data.meetings} reload={reload} />}
      {tab === "suppliers" && <Bookings project={p} bookings={data.bookings} reload={reload} />}
      {tab === "budget" && <Budget project={p} reload={reload} />}
      {tab === "close" && <Close key={p.updated_at} project={p} bookings={data.bookings} items={data.archiveItems || []} roles={data.shareRoles || []} tasks={data.tasks} canSeeFinance={!!data.canSeeFinance} reload={reload} />}
      {editing && (
        <Modal title="編輯專案" onClose={() => setEditing(false)}>
          <ProjectEditForm project={p} finance={data.canSeeFinance} onSubmit={saveProject} onCancel={() => setEditing(false)} busy={busy}
            extra={canDelete && <button type="button" className="btn danger-link" disabled={busy} onClick={removeProject}>刪除這個專案</button>} />
        </Modal>
      )}
    </Page>
  );
}

function ProjectEditForm({ project, finance, onSubmit, onCancel, busy, extra }: { project: any; finance: boolean; onSubmit: (v: any) => void; onCancel: () => void; busy: boolean; extra?: any }) {
  const lk = useLookups();
  const cc = useClientContacts(project.client_id);
  // 案件編號只有主管、管理者、這個專案的 PM 能改（後端也會擋）
  const canCode = lk.can("admin", "manager") || project.pm_account === lk.me.account;
  return <RecordForm fields={projectFields(cc.contacts, canCode ? "edit" : undefined).concat(finance ? FINANCE_FIELDS : [])} initial={project} onSubmit={onSubmit} onCancel={onCancel} busy={busy}
    onValuesChange={(name, v) => { if (name === "client_id") cc.setClientId(v || null); }} extra={extra} />;
}

function taskFields(options: any): Field[] {
  return [
    { name: "title", label: "工作項目", required: true, full: true },
    { name: "category", label: "工作分類", type: "select", options: options?.categories || [] },
    { name: "priority", label: "重要性", type: "select", options: options?.priorities || [] },
    { name: "owner_account", label: "負責人", type: "person" },
    { name: "assistant_account", label: "協辦人", type: "person" },
    { name: "start_date", label: "開始日", type: "date" },
    { name: "due_date", label: "截止日", type: "date" },
    { name: "status", label: "狀態", type: "select", options: options?.statuses || [] },
    { name: "waiting_on", label: "等待對象" },
    { name: "progress_note", label: "最新進度", type: "textarea" },
    { name: "next_step", label: "下一步", type: "textarea" },
    { name: "blocker", label: "卡關原因", type: "textarea", hint: "狀態是卡關時必填" },
    { name: "note", label: "備註", type: "textarea" },
  ];
}

function Tasks({ project, tasks, needs, options, reload, onPlan, onAdd }: { project: any; tasks: any[]; needs: any[]; options: any; reload: () => void; onPlan: () => void; onAdd: (mode: "copy" | "file") => void }) {
  // 還沒有工作的專案，要先有客戶需求才能整批列工作（後端也會擋）
  const locked = !tasks.length && !needs.length;
  const lk = useLookups();
  const toast = useToast();
  const [editing, setEditing] = useState<any | null | undefined>(undefined);
  const [filter, setFilter] = useState("open");
  const [importing, setImporting] = useState(false);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const { busy, run } = useAction();
  // 狀態與進度改動先顯示在畫面上，停手 1.5 秒後一次寫入
  const queue = useSaveQueue("task.updateMany", reload);
  // 已完成、取消的燈號就是狀態本身；其他燈號等伺服器重算
  const [order, setOrder] = useState<string[] | null>(null);
  const placed = order ? [...tasks].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id)) : tasks;
  const shown = queue.apply(placed).map(t => ["已完成", "取消"].includes(t.status) ? { ...t, light: t.status } : t);
  const rows = shown.filter(t => filter === "all" || (filter === "mine" ? t.owner_account === lk.me.account : !["已完成", "取消"].includes(t.status)));
  // 移動：畫面先動，依序一筆一筆送出；全部存好、讀到新資料後，改用伺服器的順序
  const moves = useRef({ waiting: 0, last: Promise.resolve() as Promise<unknown> });
  const [moving, setMoving] = useState(0);
  useEffect(() => { if (!moves.current.waiting) setOrder(null); }, [tasks]);
  const move = (id: string, targetId: string, place: Place) => {
    setOrder(cur => {
      const ids = (cur || tasks.map(t => t.id)).filter(x => x !== id);
      ids.splice(ids.indexOf(targetId) + (place === "after" ? 1 : 0), 0, id);
      return ids;
    });
    const m = moves.current;
    setMoving(++m.waiting);
    m.last = m.last.then(async () => {
      const r = await run(() => call("task.move", { project_id: project.id, id, target_id: targetId, place }));
      setMoving(--m.waiting);
      if (!r && !m.waiting) setOrder(null);
      if (!m.waiting) reload();
    });
  };
  const drag = useRowDrag(rows.map(t => t.id), move);
  const sorted = tasks.some(t => t.sort_order);
  const resetOrder = async () => {
    if (!confirm("改回依截止日排列？大家移動過的順序會取消。")) return;
    const r = await run(() => call("task.resetOrder", { project_id: project.id }), "已改回依截止日排列");
    if (r) reload();
  };
  const save = async (values: any) => {
    if (editing) {
      if (values.status === "卡關" && !(values.blocker ?? editing.blocker)) { alert("改成「卡關」要填卡關原因"); return; }
      queue.enqueue(editing, values);
      setEditing(undefined);
      return;
    }
    const r = await run(() => call("task.create", { project_id: project.id, record: values }), "已新增");
    if (r) { setEditing(undefined); reload(); }
  };
  const quick = (t: any, status: string) => {
    // 卡關一定要寫原因：直接打開編輯視窗
    if (status === "卡關" && !t.blocker) { setEditing({ ...t, status }); return; }
    queue.enqueue(t, { status });
  };
  const remove = async () => {
    if (!editing || !confirm("確定刪除工作「" + editing.title + "」？")) return;
    const r = await run(() => call("task.delete", { id: editing.id, expectedUpdatedAt: editing.updated_at }), "已刪除");
    if (r) { setEditing(undefined); reload(); }
  };
  // 批次刪除只開放主管與管理者（後端也會擋）
  const canPick = lk.can("admin", "manager");
  // 只算畫面上看得到的：切換「未完成／我的／全部」後，看不到的不會被一起刪掉
  const chosen = rows.filter(t => picked[t.id]);
  const allPicked = rows.length > 0 && chosen.length === rows.length;
  const unsaved = queue.waiting > 0 || queue.saving > 0;
  const toggle = (id: string) => setPicked({ ...picked, [id]: !picked[id] });
  const removeChosen = async () => {
    const names = chosen.slice(0, 8).map(t => "・" + t.title).join("\n") + (chosen.length > 8 ? "\n…等 " + chosen.length + " 項" : "");
    if (!confirm("確定刪除這 " + chosen.length + " 項工作？\n\n" + names)) return;
    const r = await run(() => call<{ removed: string[]; skipped: any[] }>("task.deleteMany",
      { project_id: project.id, items: chosen.map(t => ({ id: t.id, expectedUpdatedAt: t.updated_at })) }));
    if (!r) return;
    toast("已刪除 " + r.removed.length + " 項工作" + (r.skipped.length ? "；" + r.skipped.length + " 項沒有刪（別人剛改過或已刪除），請確認後再試" : ""), r.skipped.length ? "err" : "ok");
    setPicked({});
    reload();
  };
  return (
    <>
      <div className="toolbar">
        <Tabs tabs={[["open", "未完成"], ["mine", "我的"], ["all", "全部"]]} value={filter} onChange={setFilter} />
        <span className="spacer" />
        {(queue.waiting > 0 || queue.saving > 0) && <span className="muted small save-state">{queue.saving > 0 ? "儲存中…" : queue.waiting + " 項待儲存"}</span>}
        {moving > 0 && <span className="muted small save-state">順序儲存中…</span>}
        {sorted && !moving && <button className="btn" disabled={busy} onClick={resetOrder}>依截止日排列</button>}
        {!locked && <>
          <button className="btn" onClick={onPlan}>依需求列待辦</button>
          <button className="btn" onClick={() => setImporting(true)}>代入參考工作</button>
          <button className="btn" onClick={() => onAdd("copy")}>複製其他專案</button>
          <button className="btn" onClick={() => onAdd("file")}>從 Excel 匯入</button>
        </>}
        <button className={"btn" + (locked ? "" : " primary")} onClick={() => setEditing(null)}>＋ 新增工作</button>
      </div>
      <NeedsCard needs={needs} onPlan={onPlan} />
      {tasks.length === 0 && (
        <div className="card hint-card">
          <b>{locked ? "列出工作前，先輸入客戶需求。" : "這個專案還沒有工作。"}</b>
          <span className="muted">{locked ? "寫下客戶需求，或上傳需求書、報價單，系統會對照過去類似的專案列出待辦事項；也可以直接從別的專案複製，或從 Excel 匯入。" : "客戶需求已經存好，可以依需求列出待辦，或用上面的其他方式加入。"}</span>
          <button className="btn primary" onClick={onPlan}>{locked ? "輸入客戶需求" : "依需求列待辦"}</button>
          <button className="btn" onClick={() => onAdd("copy")}>從別的專案複製</button>
          <button className="btn" onClick={() => onAdd("file")}>從 Excel 匯入</button>
        </div>
      )}
      {importing && <TemplateImport project={project} onClose={() => setImporting(false)} onDone={() => { setImporting(false); reload(); }} />}
      {chosen.length > 0 && (
        <div className="toolbar pick-bar">
          <b>已勾選 {chosen.length} 項</b>
          <button className="btn small" onClick={() => setPicked({})}>取消勾選</button>
          <span className="spacer" />
          <button className="btn danger" disabled={busy || unsaved} onClick={removeChosen}>{busy ? "刪除中…" : unsaved ? "等待儲存…" : "刪除 " + chosen.length + " 項"}</button>
        </div>
      )}
      <Table rows={rows} onRow={t => setEditing(t)} rowClass={drag.rowClass} empty="沒有工作。" columns={[
        ...(rows.length > 1 ? [{ key: "move", label: "", render: (t: any) => drag.handle(t.id, t.title) }] : []),
        ...(canPick ? [{ key: "pick", label: <label className="pick"><input type="checkbox" checked={allPicked} aria-label="全選"
          ref={el => { if (el) el.indeterminate = chosen.length > 0 && !allPicked; }}
          onChange={() => setPicked(allPicked ? {} : Object.fromEntries(rows.map(t => [t.id, true])))} /></label>,
          render: (t: any) => <label className="pick" onClick={e => e.stopPropagation()}><input type="checkbox" checked={!!picked[t.id]} onChange={() => toggle(t.id)} aria-label={"勾選 " + t.title} /></label> }] : []),
        { key: "light", label: "燈號", render: t => <Badge text={t.light} /> },
        { key: "title", label: "工作", render: t => <><b>{t.title}</b><small className="muted block">{t.code}・{t.category || "未分類"}{t.next_step ? "・下一步：" + t.next_step : ""}</small></> },
        { key: "owner", label: "負責人", render: t => lk.nameOf(t.owner_account) },
        { key: "due", label: "截止", render: t => shortDate(t.due_date) },
        { key: "status", label: "狀態", render: t => (
          <select value={t.status} onClick={e => e.stopPropagation()} onChange={e => quick(t, e.target.value)} aria-label="狀態">
            {(options?.statuses || [t.status]).map((s: string) => <option key={s}>{s}</option>)}
          </select>
        ) },
      ]} />
      {editing !== undefined && (
        <Modal title={editing ? editing.code + " " + editing.title : "新增工作"} onClose={() => setEditing(undefined)} wide>
          <RecordForm fields={taskFields(options)} initial={editing || undefined} onSubmit={save} onCancel={() => setEditing(undefined)} busy={busy}
            extra={editing && <button type="button" className="btn danger-link" onClick={remove}>刪除這項工作</button>} />
        </Modal>
      )}
    </>
  );
}

/** 專案建立後再代入參考工作：列出適用的範本與截止日，已有的自動不勾，同仁勾選後加入。 */
function TemplateImport({ project, onClose, onDone }: { project: any; onClose: () => void; onDone: () => void }) {
  const { data, error, loading } = useLoad<any>("task.templatePreview", { project_id: project.id });
  const [picked, setPicked] = useState<Record<string, boolean> | null>(null);
  const { busy, run } = useAction();
  const items: any[] = data?.items || [];
  const sel = picked || Object.fromEntries(items.filter(i => !i.exists).map(i => [i.template_id, true]));
  const count = items.filter(i => sel[i.template_id] && !i.exists).length;
  const toggle = (id: string) => setPicked({ ...sel, [id]: !sel[id] });
  const all = (on: boolean) => setPicked(Object.fromEntries(items.filter(i => !i.exists).map(i => [i.template_id, on])));
  const add = async () => {
    const ids = items.filter(i => sel[i.template_id] && !i.exists).map(i => i.template_id);
    const r = await run(() => call<any[]>("task.addFromTemplates", { project_id: project.id, template_ids: ids }), "已加入 " + ids.length + " 項工作");
    if (r) onDone();
  };
  return (
    <Modal title="代入參考工作" onClose={onClose} wide>
      <Loading error={error} loading={loading && !data} />
      {data && <>
        <p className="muted small">
          活動類型「{data.project_type}」適用 {items.length} 項{data.start_date ? "，截止日以活動日 " + data.start_date + " 推算" : ""}。
          專案裡已經有的（同名工作）不會重複加入。工作範本可在「系統設定 → 工作範本」調整。
        </p>
        {!data.start_date && <p className="error">這個專案還沒填活動日期，無法推算截止日。請先到「編輯專案」填活動日期。</p>}
        <div className="toolbar"><button className="btn small" onClick={() => all(true)}>全選</button><button className="btn small" onClick={() => all(false)}>全不選</button>
          <span className="muted small">已選 {count} 項</span></div>
        <div className="table-wrap"><table><thead><tr><th></th><th>截止</th><th>分類</th><th>工作項目</th><th className="hide-sm">重要性</th></tr></thead>
          <tbody>{items.map(i => (
            <tr key={i.template_id} className={i.exists ? "muted" : "clickable"} onClick={() => !i.exists && toggle(i.template_id)}>
              <td><input type="checkbox" disabled={i.exists} checked={!i.exists && !!sel[i.template_id]} onChange={() => toggle(i.template_id)} onClick={e => e.stopPropagation()} aria-label={i.title} /></td>
              <td>{i.due_date ? shortDate(i.due_date) : "T" + (i.offset_days >= 0 ? "+" : "") + i.offset_days}</td>
              <td>{i.category}</td>
              <td>{i.title}{i.exists && <small className="block">已在專案中</small>}</td>
              <td className="hide-sm">{i.priority}</td>
            </tr>
          ))}</tbody></table></div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>取消</button>
          <button className="btn primary" disabled={busy || !count || !data.start_date} onClick={add}>{busy ? "加入中…" : "加入 " + count + " 項工作"}</button>
        </div>
      </>}
    </Modal>
  );
}

/** 複製其他專案的工作：先選專案，再勾選工作；截止日依兩案活動日期的差距平移，狀態從未開始起算。 */
function TaskCopy({ project, askNeeds, typed, onClose, onDone }: { project: any; askNeeds: boolean; typed: string; onClose: () => void; onDone: () => void }) {
  const list = useLoad<any[]>("project.list");
  const [q, setQ] = useState("");
  const [from, setFrom] = useState<any | null>(null);
  const [needs, setNeeds] = useState(typed); // 放在這一層，換專案時寫好的不會不見
  const rows = copySources(list.data || [], project.project_type, project.id)
    .filter(p => !q || (p.name + p.code + (p.client_name || "")).toLowerCase().includes(q.toLowerCase()));
  return (
    <Modal title={from ? "複製「" + from.name + "」的工作" : "複製其他專案的工作"} onClose={onClose} wide>
      {from ? <TaskCopyPick key={from.id} project={project} from={from} askNeeds={askNeeds} needs={needs} setNeeds={setNeeds} onBack={() => setFrom(null)} onDone={onDone} /> : <>
        <p className="muted small">選一個專案，下一步再勾選要複製的工作。同活動類型的排在前面。</p>
        <div className="toolbar"><input type="search" placeholder="搜尋名稱、編號、客戶" value={q} onChange={e => setQ(e.target.value)} aria-label="搜尋要複製的專案" /></div>
        <Loading error={list.error} loading={list.loading && !list.data} />
        {list.data && <Table rows={rows} onRow={setFrom} empty="沒有可以複製的專案。" columns={[
          { key: "name", label: "專案", render: p => <><b>{p.name}</b><small className="muted block">{p.code}・{p.project_type || "其他"}・{p.client_name || "—"}</small></> },
          { key: "start_date", label: "活動日", render: p => p.start_date ? p.start_date.replace(/-/g, "/") : "—" },
          { key: "total", label: "工作", num: true, render: p => p.stats.total + " 項" },
        ]} />}
      </>}
    </Modal>
  );
}

/** 專案還沒有客戶需求時，複製或匯入工作要一起填。 */
function NeedsField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return <label className="field full" style={{ marginBottom: 12 }}><span>這個案子的客戶需求（必填，至少 10 個字）</span>
    <textarea rows={3} maxLength={8000} value={value} onChange={e => onChange(e.target.value)} placeholder="人數、形式、特別要求、期限…" /></label>;
}

function TaskCopyPick({ project, from, askNeeds, needs, setNeeds, onBack, onDone }: { project: any; from: any; askNeeds: boolean; needs: string; setNeeds: (v: string) => void; onBack: () => void; onDone: () => void }) {
  const lk = useLookups();
  const ids = { project_id: project.id, from_project_id: from.id };
  const { data, error, loading } = useLoad<any>("task.copyPreview", ids);
  const [picked, setPicked] = useState<Record<string, boolean> | null>(null);
  const [keepOwners, setKeepOwners] = useState(false);
  const { busy, run } = useAction();
  const items: any[] = data?.items || [];
  const open = items.filter(i => !i.exists);
  // 原專案取消的工作預設不勾
  const sel = picked || Object.fromEntries(open.map(i => [i.id, i.status !== "取消"]));
  const chosen = open.filter(i => sel[i.id]);
  const toggle = (id: string) => setPicked({ ...sel, [id]: !sel[id] });
  const all = (on: boolean) => setPicked(Object.fromEntries(open.map(i => [i.id, on])));
  const ownerOf = (i: any) => (keepOwners && i.owner_account) || data.pm_account;
  const short = askNeeds && needs.trim().length < 10;
  const add = async () => {
    const r = await run(() => call<any[]>("task.copyFromProject", { ...ids, ...(askNeeds ? { needs: needs.trim() } : {}), task_ids: chosen.map(i => i.id), keep_owners: keepOwners }), "已複製 " + chosen.length + " 項工作");
    if (r) onDone();
  };
  return (
    <>
      {askNeeds && <NeedsField value={needs} onChange={setNeeds} />}
      <Loading error={error} loading={loading && !data} />
      {data && <>
        <p className="muted small">
          {data.start_date && data.from_start_date && "截止日已依活動日期推算（" + data.from_start_date.replace(/-/g, "/") + " → " + data.start_date.replace(/-/g, "/") + "）。"}
          複製後狀態都是「未開始」，不帶原本的進度；專案裡已經有的同名工作不會重複加入。
        </p>
        {!(data.start_date && data.from_start_date) && <p className="error">
          {data.start_date ? "原專案" : "這個專案"}沒有填活動日期，無法推算截止日，複製後截止日會是空白。{!data.start_date && "建議先到「編輯專案」填活動日期。"}</p>}
        <div className="toolbar"><button className="btn small" onClick={() => all(true)}>全選</button><button className="btn small" onClick={() => all(false)}>全不選</button>
          <span className="muted small">已選 {chosen.length} 項</span><span className="spacer" />
          <OwnerSelect keep={keepOwners} onChange={setKeepOwners} /></div>
        <div className="table-wrap"><table><thead><tr><th></th><th>截止</th><th>分類</th><th>工作項目</th><th className="hide-sm">負責人</th></tr></thead>
          <tbody>{items.map(i => (
            <tr key={i.id} className={i.exists ? "muted" : "clickable"} onClick={() => !i.exists && toggle(i.id)}>
              <td><input type="checkbox" disabled={i.exists} checked={!i.exists && !!sel[i.id]} onChange={() => toggle(i.id)} onClick={e => e.stopPropagation()} aria-label={i.title} /></td>
              <td>{i.due_date ? shortDate(i.due_date) : "—"}</td>
              <td>{i.category || "未分類"}</td>
              <td>{i.title}{i.exists ? <small className="block">已在專案中</small> : i.status === "取消" && <small className="muted block">原專案已取消</small>}</td>
              <td className="hide-sm">{lk.nameOf(ownerOf(i))}</td>
            </tr>
          ))}</tbody></table></div>
      </>}
      <div className="modal-foot">
        {short && chosen.length > 0 && <span className="muted small">寫好客戶需求就能複製</span>}
        <button className="btn" onClick={onBack}>← 換專案</button>
        <button className="btn primary" disabled={busy || short || !chosen.length} onClick={add}>{busy ? "複製中…" : "複製 " + chosen.length + " 項工作"}</button>
      </div>
    </>
  );
}

function TaskFile({ onSheet }: { onSheet: (g: Grid | null) => void }) {
  return <SheetFile onSheet={onSheet} accepts={g => tasksFromGrid(g, { people: [], options: null, ref: todayIso() }).length > 0}
    missing="找不到工作項目。表頭要有「工作項目」這一欄，可以下載匯入範本來填（範本裡的範例列不會匯入）。"
    template={taskTemplate} />;
}

function ImportSummary({ rows }: { rows: TaskRow[] }) {
  const bad = rows.filter(r => r.notes.length);
  return (
    <div className="small">
      <p className="muted">讀到 {rows.length} 項工作：{rows.slice(0, 5).map(r => r.record.title).join("、")}{rows.length > 5 ? "…" : ""}。沒寫負責人的由 PM 負責。</p>
      {bad.length > 0 && <details><summary>{bad.length} 項有欄位對不上，仍會匯入</summary>
        <ul>{bad.map(r => <li key={r.key}>{r.record.title}：{r.notes.join("；")}</li>)}</ul></details>}
    </div>
  );
}

/** 從 Excel 匯入工作到既有專案：先預覽、勾選，已有的同名工作不會重複。 */
function TaskImport({ project, tasks, options, askNeeds, typed, onClose, onDone }: { project: any; tasks: any[]; options: any; askNeeds: boolean; typed: string; onClose: () => void; onDone: () => void }) {
  const lk = useLookups();
  const [sheet, setSheet] = useState<Grid | null>(null);
  const [needs, setNeeds] = useState(typed);
  const short = askNeeds && needs.trim().length < 10;
  const [off, setOff] = useState<Record<string, boolean>>({});
  const { busy, run } = useAction();
  const key = (s: string) => s.replace(/\s/g, "").toLowerCase();
  const have = new Set(tasks.map(t => key(t.title)));
  const rows = sheet ? tasksFromGrid(sheet, { people: lk.people, options, ref: project.start_date || todayIso() }).map(r => ({ ...r, exists: have.has(key(r.record.title)) })) : [];
  const chosen = rows.filter(r => !r.exists && !off[r.key]);
  const toggle = (k: string) => setOff(o => ({ ...o, [k]: !o[k] }));
  const add = async () => {
    const r = await run(() => call<any[]>("task.importMany", { project_id: project.id, ...(askNeeds ? { needs: needs.trim() } : {}), tasks: chosen.map(c => c.record) }), "已匯入 " + chosen.length + " 項工作");
    if (r) onDone();
  };
  return (
    <Modal title="從 Excel 匯入工作" onClose={onClose} wide>
      <p className="muted small">表頭要有「工作項目」；分類、負責人、截止日、重要性、狀態、備註有寫就一起帶入。沒寫負責人的由 PM 負責。</p>
      {askNeeds && <NeedsField value={needs} onChange={setNeeds} />}
      <TaskFile onSheet={g => { setSheet(g); setOff({}); }} />
      {sheet && <>
        <div className="toolbar"><button className="btn small" onClick={() => setOff({})}>全選</button>
          <button className="btn small" onClick={() => setOff(Object.fromEntries(rows.map(r => [r.key, true])))}>全不選</button>
          <span className="muted small">已選 {chosen.length} 項</span></div>
        <div className="table-wrap"><table><thead><tr><th></th><th>截止</th><th>分類</th><th>工作項目</th><th className="hide-sm">負責人</th><th className="hide-sm">狀態</th></tr></thead>
          <tbody>{rows.map(r => (
            <tr key={r.key} className={r.exists ? "muted" : "clickable"} onClick={() => !r.exists && toggle(r.key)}>
              <td><input type="checkbox" disabled={r.exists} checked={!r.exists && !off[r.key]} onChange={() => toggle(r.key)} onClick={e => e.stopPropagation()} aria-label={r.record.title} /></td>
              <td>{r.record.due_date ? shortDate(r.record.due_date) : "—"}</td>
              <td>{r.record.category || "未分類"}</td>
              <td>{r.record.title}{r.exists && <small className="block">已在專案中</small>}{r.notes.length > 0 && <small className="red block">{r.notes.join("；")}</small>}</td>
              <td className="hide-sm">{lk.nameOf(r.record.owner_account || project.pm_account)}</td>
              <td className="hide-sm">{r.record.status || "未開始"}</td>
            </tr>
          ))}</tbody></table></div>
      </>}
      <div className="modal-foot">
        {short && chosen.length > 0 && <span className="muted small">寫好客戶需求就能匯入</span>}
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={busy || short || !chosen.length} onClick={add}>{busy ? "匯入中…" : "匯入 " + chosen.length + " 項工作"}</button>
      </div>
    </Modal>
  );
}

/** 從 Excel 匯入報價項目：先預覽、選科目、勾選；標題列、合計列、已有的同名項目預設不勾。 */
function QuoteImport({ project, lines, categories, onClose, onDone }: { project: any; lines: any[]; categories: string[]; onClose: () => void; onDone: () => void }) {
  const lk = useLookups();
  const [sheet, setSheet] = useState<Grid | null>(null);
  const [checked, setChecked] = useState<Record<string, boolean>>({});
  const [cat, setCat] = useState<Record<string, string>>({});
  const [fallback, setFallback] = useState("雜支");
  const { busy, run } = useAction();
  const key = (l: any) => (l.item + "|" + (l.spec || "")).replace(/\s/g, "").toLowerCase();
  const have = new Set(lines.map(key));
  const rows = sheet ? quoteFromGrid(sheet, { categories, suppliers: lk.suppliers }).map(r => ({ ...r, exists: have.has(key(r.record)) })) : [];
  const on = (r: any) => checked[r.key] ?? !(r.off || r.exists);
  const catOf = (r: any) => cat[r.key] || r.record.category || fallback;
  const chosen = rows.filter(on);
  const quote = chosen.reduce((s, r) => s + quoteAmount(r.record), 0);
  const cost = chosen.reduce((s, r) => s + (r.record.cost_estimate || 0), 0);
  const toggle = (r: any) => setChecked(c => ({ ...c, [r.key]: !on(r) }));
  const add = async () => {
    const r = await run(() => call<any[]>("budget.importLines", { project_id: project.id, lines: chosen.map(c => ({ ...c.record, category: catOf(c) })) }), "已匯入 " + chosen.length + " 項，毛利已重算");
    if (r) onDone();
  };
  return (
    <Modal title="從 Excel 匯入報價項目" onClose={onClose} wide="x">
      <p className="muted small">表頭要有「項目」和金額（單價、總價、優惠價或預估成本）。檔案裡的單價、總價當成對客戶的報價；備註存成內部備註，不印在報價單上。</p>
      <SheetFile onSheet={g => { setSheet(g); setChecked({}); setCat({}); }} accepts={g => quoteFromGrid(g, { categories: [], suppliers: [] }).length > 0}
        missing="找不到報價項目。表頭要有「項目」，還要有「單價」或「總價」，可以下載匯入範本來填（範本裡的範例列不會匯入）。"
        template={() => quoteTemplate(categories)} />
      {sheet && <>
        <div className="toolbar"><span className="muted small">對不上科目的歸到</span>
          <select className="btn" value={fallback} onChange={e => setFallback(e.target.value)} aria-label="對不上科目的歸到">{categories.map(c => <option key={c}>{c}</option>)}</select>
          <span className="spacer" /><span className="small">已選 {chosen.length} 項・報價 <b>{money(quote)}</b> 元・預估成本 {money(cost)} 元</span></div>
        <div className="table-wrap"><table><thead><tr><th></th><th>項目</th><th>科目</th><th className="num hide-sm">單價</th><th className="num hide-sm">數量</th><th className="num">報價</th><th className="num hide-sm">預估成本</th></tr></thead>
          <tbody>{rows.map(r => (
            <tr key={r.key} className={on(r) ? "clickable" : "clickable muted"} onClick={() => toggle(r)}>
              <td><input type="checkbox" checked={on(r)} onChange={() => toggle(r)} onClick={e => e.stopPropagation()} aria-label={r.record.item} /></td>
              <td>{r.record.item}{(r.record.spec || r.record.description) && <small className="muted block">{[r.record.spec, r.record.description].filter(Boolean).join("・")}</small>}
                {r.exists && <small className="block">報價單已有同名項目，預設不匯入</small>}
                {r.notes.length > 0 && <small className={r.off ? "block" : "red block"}>{r.notes.join("；")}</small>}</td>
              <td>{on(r) && <select value={catOf(r)} onClick={e => e.stopPropagation()} onChange={e => setCat(c => ({ ...c, [r.key]: e.target.value }))} aria-label={r.record.item + " 科目"}>{categories.map(c => <option key={c}>{c}</option>)}</select>}</td>
              <td className="num hide-sm">{r.record.unit_price != null ? money(r.record.unit_price) : "—"}</td>
              <td className="num hide-sm">{r.record.unit_price != null ? (r.record.quantity ?? 1) + (r.record.unit ? " " + r.record.unit : "") : "—"}</td>
              <td className="num">{money(quoteAmount(r.record))}{r.record.discount_price != null && <small className="muted block">優惠價</small>}</td>
              <td className="num hide-sm">{r.record.cost_estimate != null ? money(r.record.cost_estimate) : "—"}</td>
            </tr>
          ))}</tbody></table></div>
      </>}
      <div className="modal-foot">
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={busy || !chosen.length} onClick={add}>{busy ? "匯入中…" : "匯入 " + chosen.length + " 項"}</button>
      </div>
    </Modal>
  );
}

/** 從報價參考加入預算：搜尋品項，每項選用公司估算或某家廠商的價格、填數量；預估成本 = 單價 × 數量。 */
function PricePicker({ project, categories, onClose, onDone }: { project: any; categories: string[]; onClose: () => void; onDone: () => void }) {
  const { data, error, loading } = useLoad<any[]>("priceRef.compare");
  const [q, setQ] = useState("");
  const [category, setCategory] = useState("硬體設備");
  const [picked, setPicked] = useState<Record<string, { ref: string; qty: string }>>({});
  const { busy, run } = useAction();
  const groups = (data || []).filter(g => !q || [g.item, g.type].some(v => String(v || "").toLowerCase().includes(q.toLowerCase())));
  const keyOf = (g: any) => g.item + "|" + (g.type || "");
  const options = (g: any) => [...(g.estimate ? [g.estimate] : []), ...g.quotes].filter((x: any) => x.unit_price != null);
  const priceOf = (g: any, id: string) => options(g).find((x: any) => x.id === id)?.unit_price || 0;
  const chosen = (data || []).filter(g => picked[keyOf(g)] && Number(picked[keyOf(g)].qty) > 0);
  const total = chosen.reduce((s, g) => s + priceOf(g, picked[keyOf(g)].ref) * Number(picked[keyOf(g)].qty), 0);
  const quoteTotal = chosen.reduce((s, g) => s + (g.quote_price || 0) * Number(picked[keyOf(g)].qty), 0);
  const set = (g: any, patch: Partial<{ ref: string; qty: string }>) => {
    const k = keyOf(g);
    const cur = picked[k] || { ref: (g.lowest || g.estimate || options(g)[0] || {}).id || "", qty: "" };
    setPicked({ ...picked, [k]: { ...cur, ...patch } });
  };
  const add = async () => {
    const items = chosen.map(g => ({ price_ref_id: picked[keyOf(g)].ref, quantity: Number(picked[keyOf(g)].qty) }));
    const r = await run(() => call("budget.addFromPrices", { project_id: project.id, category, items }), "已加入 " + items.length + " 個科目，毛利已重算");
    if (r) onDone();
  };
  return (
    <Modal title="從報價參考加入預算" onClose={onClose} wide>
      <div className="toolbar">
        <input type="search" placeholder="搜尋品項" value={q} onChange={e => setQ(e.target.value)} />
        <label className="small">加入科目 <select value={category} onChange={e => setCategory(e.target.value)}>{categories.map(c => <option key={c}>{c}</option>)}</select></label>
      </div>
      <Loading error={error} loading={loading && !data} />
      {data && (data.length === 0 ? <p className="muted">還沒有報價資料。請到「費用 → 報價參考」匯入或新增。</p> :
        <div className="table-wrap"><table><thead><tr><th>品項</th><th>成本用哪個價格</th><th className="num">對客戶報價</th><th className="num">數量</th><th className="num">成本／報價小計</th></tr></thead>
          <tbody>{groups.map(g => {
            const k = keyOf(g), p = picked[k], opts = options(g);
            return (
              <tr key={k}>
                <td><b>{g.item}</b><small className="muted block">{g.type || ""}</small></td>
                <td>{opts.length ? <select value={p?.ref || (g.lowest || g.estimate || opts[0]).id} onChange={e => set(g, { ref: e.target.value })}>
                  {opts.map((x: any) => <option key={x.id} value={x.id}>{(x.vendor_name || "公司估算") + "：" + money(x.unit_price) + " / " + (x.unit || g.unit || "")}</option>)}
                </select> : <span className="muted">沒有單價</span>}</td>
                <td className="num">{g.quote_price != null ? money(g.quote_price) : <span className="muted">未填</span>}</td>
                <td className="num"><input type="number" min="0" style={{ width: 90 }} value={p?.qty || ""} disabled={!opts.length} onChange={e => set(g, { qty: e.target.value })} aria-label={g.item + " 數量"} /></td>
                <td className="num">{p && Number(p.qty) > 0 ? <>{money(priceOf(g, p.ref) * Number(p.qty))}<small className="muted block">{g.quote_price != null ? money(g.quote_price * Number(p.qty)) : "—"}</small></> : "—"}</td>
              </tr>
            );
          })}</tbody></table></div>)}
      <div className="modal-foot">
        <span className="muted small">已選 {chosen.length} 項，預估成本 {money(total)} 元・對客戶報價 {money(quoteTotal)} 元{quoteTotal > 0 ? "・毛利率 " + pct((quoteTotal - total) / quoteTotal) : ""}</span>
        <button className="btn" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={busy || !chosen.length} onClick={add}>{busy ? "加入中…" : "加入預算"}</button>
      </div>
    </Modal>
  );
}

function Meetings({ project, reload }: { project: any; meetings: any[]; reload: () => void }) {
  return <MeetingList projectId={project.id} onChanged={reload} />;
}

function Bookings({ project, bookings, reload }: { project: any; bookings: any[]; reload: () => void }) {
  const lk = useLookups();
  const [open, setOpen] = useState(false);
  const { busy, run } = useAction();
  const book = async (v: any) => {
    const r = await run(() => call("supplier.book", Object.assign({ project_id: project.id }, v)), "已預約");
    if (r) { setOpen(false); reload(); }
  };
  const cancel = async (b: any) => {
    if (!confirm("取消這筆預約？取消後檔期就釋出給其他專案。")) return;
    const r = await run(() => call("supplier.cancelBooking", { id: b.id, expectedUpdatedAt: b.updated_at }), "已取消預約");
    if (r) reload();
  };
  return (
    <>
      <div className="toolbar"><span className="muted">預約時會檢查供應商檔期，同一天交接也算衝突。</span><span className="spacer" /><button className="btn primary" onClick={() => setOpen(true)}>＋ 預約供應商</button></div>
      <Table rows={bookings} empty="還沒有預約供應商。" columns={[
        { key: "supplier", label: "供應商", render: b => lk.suppliers.find(s => s.id === b.supplier_id)?.name || "—" },
        { key: "range", label: "期間", render: b => shortDate(b.start_date) + "–" + shortDate(b.end_date) },
        { key: "note", label: "備註", hideSm: true },
        { key: "x", label: "", render: b => <button className="btn small" onClick={() => cancel(b)} disabled={busy}>取消</button> },
      ]} />
      {open && (
        <Modal title="預約供應商" onClose={() => setOpen(false)}>
          <RecordForm busy={busy} onCancel={() => setOpen(false)} onSubmit={book} submitLabel="預約" initial={undefined} fields={[
            { name: "supplier_id", label: "供應商", type: "supplier", required: true, full: true },
            { name: "start_date", label: "開始", type: "date", required: true },
            { name: "end_date", label: "結束", type: "date", required: true },
            { name: "note", label: "備註", type: "textarea" },
          ]} />
        </Modal>
      )}
    </>
  );
}

const QUOTE_TONE: Record<string, string> = { "草稿": "", "送審中": "yellow", "已核定": "green", "退回修改": "red" };

/** 報價單：每一行有項目、規格、說明、單價、數量、總價、優惠價、預估成本、實際成本。主管核定後鎖住。 */
function Budget({ project, reload }: { project: any; reload: () => void }) {
  const lk = useLookups();
  const b = useLoad<any>("budget.get", { project_id: project.id });
  const cats = useLoad<string[]>("budget.categories");
  const [editing, setEditing] = useState<any | null | undefined>(undefined);
  const [change, setChange] = useState(false);
  const [fromPrices, setFromPrices] = useState(false);
  const [fromFile, setFromFile] = useState(false);
  const [info, setInfo] = useState(false);
  const { busy, run } = useAction();
  const done = () => { b.reload(); reload(); };
  const save = async (v: any) => {
    const r = await run(() => editing ? call("budget.updateLine", { id: editing.id, expectedUpdatedAt: editing.updated_at, patch: v })
      : call("budget.addLine", { project_id: project.id, record: v }), "已儲存，毛利已重算");
    if (r) { setEditing(undefined); done(); }
  };
  const remove = async () => {
    if (!editing || !confirm("刪除「" + editing.item + "」？")) return;
    const r = await run(() => call("budget.deleteLine", { id: editing.id, expectedUpdatedAt: editing.updated_at }), "已刪除");
    if (r) { setEditing(undefined); done(); }
  };
  const addChange = async (v: any) => {
    const r = await run(() => call("budget.addChange", { project_id: project.id, record: v }), "已記錄增減項，毛利已重算");
    if (r) { setChange(false); done(); }
  };
  const quoteAct = async (action: string, ok: string, ask?: string) => {
    let note: string | null = null;
    if (ask) { note = prompt(ask); if (note === null) return; }
    const r = await run(() => call("quote." + action, { project_id: project.id, note }), ok);
    if (r) done();
  };
  const saveInfo = async (v: any) => {
    const r = await run(() => call("quote.setInfo", { project_id: project.id, record: v }), "已儲存");
    if (r) { setInfo(false); b.reload(); }
  };
  if (!b.data) return <Loading error={b.error} loading />;
  const t = b.data.totals;
  const q = b.data.quote;
  const locked = q.status === "送審中" || q.status === "已核定";
  const boss = lk.can("admin", "manager");
  const listTotal = b.data.lines.reduce((s: number, l: any) => s + (l.list_total ?? (Number(l.quote_amount) || 0)), 0);
  const lineFields: Field[] = locked ? [
    { name: "cost_actual", label: "實際成本（手填，例如廠商發票）", type: "number", hint: "掛在這一項的已核准請款會自動加上，不用重填" },
    { name: "supplier_id", label: "供應商", type: "supplier" },
    { name: "note", label: "備註", type: "textarea" },
  ] : [
    { name: "category", label: "科目", type: "select", options: cats.data || [], required: true },
    { name: "item", label: "項目", required: true },
    { name: "spec", label: "規格" },
    { name: "unit", label: "單位（式、場、組…）" },
    { name: "description", label: "說明（會印在報價單上）", type: "textarea" },
    { name: "unit_price", label: "單價", type: "number" },
    { name: "quantity", label: "數量（空白＝1）", type: "number" },
    { name: "discount_price", label: "優惠價（這一項的金額；空白＝總價）", type: "number", hint: "總價 = 單價 × 數量；有填優惠價，報價合計用優惠價" },
    { name: "cost_estimate", label: "預估成本（主管核定後就是這一項可請款的金額）", type: "number" },
    { name: "cost_actual", label: "實際成本（手填，例如廠商發票）", type: "number", hint: "掛在這一項的已核准請款會自動加上，不用重填" },
    { name: "supplier_id", label: "供應商", type: "supplier" },
    { name: "note", label: "內部備註（不印在報價單上）", type: "textarea" },
  ];
  const overBadge = (e: any) => e.over_budget ? <Badge text={"超出核定 " + money(e.over_budget.over)} tone="red" /> : null;
  return (
    <>
      <div className="card quote-head">
        <div>
          <b>報價單</b> <Badge text={q.status} tone={QUOTE_TONE[q.status]} />
          {q.status === "已核定" && <small className="muted">　{lk.nameOf(q.approved_by)} 核定於 {shortDate(String(q.approved_at || "").slice(0, 10))}・核定報價 {money(q.approved_total)}・核定成本 {money(q.cost_approved_total)}</small>}
          {q.status === "送審中" && <small className="muted">　{shortDate(String(q.submitted_at || "").slice(0, 10))} 送審，等主管核定；送審中與核定後不能改報價與預估成本</small>}
          {q.review_note && <small className={q.status === "退回修改" ? "red block" : "muted block"}>主管意見：{q.review_note}</small>}
        </div>
        <div className="page-actions">
          {(q.status === "草稿" || q.status === "退回修改") && <button className="btn primary" disabled={busy || !b.data.lines.length} onClick={() => quoteAct("submit", "已送主管核定")}>送主管核定</button>}
          {boss && q.status === "送審中" && <>
            <button className="btn" disabled={busy} onClick={() => quoteAct("return", "已退回修改", "退回原因（PM 會看到）")}>退回修改</button>
            <button className="btn primary" disabled={busy} onClick={() => quoteAct("approve", "已核定，報價與預估成本已鎖定")}>核定</button>
          </>}
          {boss && q.status === "已核定" && <button className="btn" disabled={busy} onClick={() => quoteAct("return", "已退回成可修改", "為什麼要重新修改報價單？（會留紀錄）")}>退回修改</button>}
          <button className="btn" onClick={() => setInfo(true)}>報價日期與條款</button>
          <button className="btn" onClick={() => printQuote(project, b.data, lk)}>列印報價單</button>
        </div>
      </div>
      <div className="stats">
        <div className="stat"><b>{money(t.quote)}</b><span>報價合計（優惠後，含增減項）</span></div>
        <div className="stat"><b>{money(t.estimate)}</b><span>預估成本</span></div>
        <div className="stat"><b>{money(t.actual)}</b><span>實際成本（含費用、派遣）</span></div>
        <div className="stat"><b>{money(t.current)}</b><span>目前成本</span></div>
        <div className="stat"><b className={project.margin_alert ? "red" : ""}>{money(t.margin)}・{pct(t.marginRate)}</b><span>目前毛利</span></div>
      </div>
      <p className="muted small">目前成本：每一項取「預估」與「實際」較大者，再加上沒指定項目的費用、派遣人力（{money(b.data.labor.cost)} 元，{b.data.labor.hours} 小時）與增減項成本。請款可以分次申請，同一項累計超過預估成本（核定金額）會標紅。</p>
      <div className="toolbar"><h3>報價項目</h3><span className="spacer" />
        <button className="btn" onClick={() => setChange(true)}>＋ 增減項</button>
        {!locked && <><button className="btn" onClick={() => setFromFile(true)}>從 Excel 匯入</button><button className="btn" onClick={() => setFromPrices(true)}>從報價參考加入</button><button className="btn primary" onClick={() => setEditing(null)}>＋ 項目</button></>}
      </div>
      {fromFile && !locked && <QuoteImport project={project} lines={b.data.lines} categories={cats.data || []} onClose={() => setFromFile(false)} onDone={() => { setFromFile(false); done(); }} />}
      {fromPrices && <PricePicker project={project} categories={cats.data || []} onClose={() => setFromPrices(false)} onDone={() => { setFromPrices(false); done(); }} />}
      <Table rows={b.data.lines} onRow={l => setEditing(l)} empty="還沒有報價項目。" columns={[
        { key: "item", label: "項目", render: l => <><b>{l.item}</b><small className="muted block">{[l.category, l.spec, l.description].filter(Boolean).join("・")}{l.supplier_id ? "・" + (lk.suppliers.find(s => s.id === l.supplier_id)?.name || "") : ""}</small></> },
        { key: "unit_price", label: "單價", num: true, hideSm: true, render: l => l.unit_price != null ? money(l.unit_price) : "—" },
        { key: "quantity", label: "數量", num: true, hideSm: true, render: l => l.unit_price != null ? (l.quantity ?? 1) + (l.unit ? " " + l.unit : "") : "—" },
        { key: "total", label: "總價", num: true, render: l => money(l.list_total ?? l.quote_amount) },
        { key: "discount", label: "優惠價", num: true, render: l => l.discount_price != null ? <b>{money(l.discount_price)}</b> : <span className="muted">—</span> },
        { key: "cost_estimate", label: "預估成本", num: true, render: l => money(l.cost_estimate) },
        { key: "claimed", label: "已申請／實際", num: true, render: l => {
          const over = l.cost_estimate != null && l.claimed > Number(l.cost_estimate);
          return <><span className={over ? "red" : ""}>{money(l.claimed)}</span>{over && <small className="red block">超出 {money(l.claimed - Number(l.cost_estimate))}</small>}
            {l.claimed !== (Number(l.cost_actual) || 0) + l.expense_actual && <small className="muted block">已核准 {money((Number(l.cost_actual) || 0) + l.expense_actual)}</small>}</>;
        } },
      ]} />
      <p className="muted small">原價合計 {money(listTotal)}・優惠後合計 {money(b.data.lines.reduce((s: number, l: any) => s + (Number(l.quote_amount) || 0), 0))}{locked ? "・報價單已鎖定，點項目只能填實際成本、供應商、備註" : ""}</p>
      {b.data.changes.length > 0 && <>
        <h3>增減項紀錄</h3>
        <Table rows={b.data.changes} columns={[
          { key: "change_date", label: "日期", render: c => shortDate(c.change_date) },
          { key: "kind", label: "類型", render: c => <Badge text={c.kind} tone={c.kind === "增項" ? "yellow" : "green"} /> },
          { key: "description", label: "內容" },
          { key: "quote_delta", label: "報價變動", num: true, render: c => money(c.quote_delta) },
          { key: "cost_delta", label: "成本變動", num: true, render: c => money(c.cost_delta) },
        ]} />
      </>}
      {(b.data.expenses.length > 0 || b.data.pendingExpenses.length > 0) && <>
        <h3>請款 <span className="muted small">{b.data.unlinkedExpenses.length ? b.data.unlinkedExpenses.length + " 筆已核准的還沒指定項目" : ""}</span></h3>
        <p className="muted small">已核准、已付款的計入實際成本；送審中的先列出來，算在「已申請」。每筆可以指定對沖哪一項，改了馬上重算毛利。</p>
        <Table rows={[...b.data.pendingExpenses, ...b.data.expenses]} columns={[
          { key: "description", label: "內容", render: e => <><b>{e.description}</b><small className="muted block">{e.category}・{lk.nameOf(e.claimant_account)}{e.receipt_date ? "・" + shortDate(e.receipt_date) : ""}</small></> },
          { key: "status", label: "狀態", render: e => <span className="quote-list"><Badge text={e.status === "submitted" ? "待主管核准" : e.status === "paid" ? "已付款" : "已核准"} tone={e.status === "submitted" ? "yellow" : "green"} />{overBadge(e)}</span> },
          { key: "amount", label: "金額", num: true, render: e => <>{money(e.amount)}{e.shared && <small className="muted block">分攤自 {money(e.share_of)}</small>}</> },
          { key: "line", label: "對沖項目", render: e => (
            <select value={e.budget_line_id || ""} disabled={busy} aria-label="對沖項目"
              onChange={async ev => { const r = await run(() => call("expense.setBudgetLine", { id: e.id, budget_line_id: ev.target.value || null }), "已更新對沖項目，毛利已重算"); if (r) done(); }}>
              <option value="">（未指定）</option>
              {b.data.lines.map((l: any) => <option key={l.id} value={l.id}>{l.category}／{l.item}</option>)}
            </select>) },
        ]} />
      </>}
      {editing !== undefined && (
        <Modal title={editing ? (locked ? "填實際成本：" + editing.item : "編輯項目") : "新增報價項目"} onClose={() => setEditing(undefined)}>
          {locked && editing && <p className="muted small">報價單{q.status}，報價與預估成本不能改。單價 {money(editing.unit_price)} × {editing.quantity ?? 1}，預估成本 {money(editing.cost_estimate)}。</p>}
          <RecordForm busy={busy} initial={editing || undefined} onSubmit={save} onCancel={() => setEditing(undefined)}
            extra={editing && !locked && <button type="button" className="btn danger-link" onClick={remove}>刪除這一項</button>} fields={lineFields} />
        </Modal>
      )}
      {info && (
        <Modal title="報價日期與條款" onClose={() => setInfo(false)}>
          <RecordForm busy={busy} initial={{ quote_date: q.quote_date, quote_valid_until: q.valid_until, quote_terms: q.terms }} onSubmit={saveInfo} onCancel={() => setInfo(false)} fields={[
            { name: "quote_date", label: "報價日期（空白＝列印當天）", type: "date" },
            { name: "quote_valid_until", label: "報價有效期限", type: "date" },
            { name: "quote_terms", label: "付款條件與備註（印在報價單下方）", type: "textarea", hint: "例如：簽約付 50%，活動結束後 30 天內付清；以上金額未稅" },
          ]} />
        </Modal>
      )}
      {change && (
        <Modal title="增減項" onClose={() => setChange(false)}>
          <RecordForm busy={busy} initial={undefined} onSubmit={addChange} onCancel={() => setChange(false)} fields={[
            { name: "kind", label: "類型", type: "select", options: ["增項", "減項"], required: true },
            { name: "change_date", label: "日期", type: "date" },
            { name: "description", label: "內容", required: true, full: true },
            { name: "quote_delta", label: "報價變動（減項填負數）", type: "number" },
            { name: "cost_delta", label: "成本變動（減項填負數）", type: "number" },
            { name: "note", label: "備註", type: "textarea" },
          ]} />
        </Modal>
      )}
    </>
  );
}

/** 給客戶的報價單：只印項目、規格、說明、單價、數量、總價、優惠價；不印成本。未核定的加「草稿」浮水印。 */
function printQuote(project: any, data: any, lk: any) {
  const esc = (v: any) => String(v ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c] as string));
  const n = (v: any) => v == null || v === "" ? "" : Number(v).toLocaleString("zh-TW");
  const q = data.quote;
  const today = new Date().toISOString().slice(0, 10);
  const lines = data.lines as any[];
  const listTotal = lines.reduce((s, l) => s + (l.list_total ?? (Number(l.quote_amount) || 0)), 0);
  const finalTotal = lines.reduce((s, l) => s + (Number(l.quote_amount) || 0), 0);
  const rows = lines.map((l, i) => `<tr><td>${i + 1}</td><td><b>${esc(l.item)}</b>${l.description ? `<div class="d">${esc(l.description).replace(/\n/g, "<br>")}</div>` : ""}</td>
    <td>${esc(l.spec)}</td><td class="n">${n(l.unit_price)}</td><td class="n">${l.unit_price != null ? esc((l.quantity ?? 1) + (l.unit ? " " + l.unit : "")) : ""}</td>
    <td class="n">${n(l.list_total ?? l.quote_amount)}</td><td class="n">${l.discount_price != null ? n(l.discount_price) : ""}</td></tr>`).join("");
  const logo = new URL("./logo.png", location.href).href;
  const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>報價單 ${esc(project.code)} ${esc(project.name)}</title><style>
    body{font-family:"Noto Sans TC","PingFang TC","Microsoft JhengHei",sans-serif;color:#222;margin:32px;font-size:13px}
    h1{font-size:22px;margin:0 0 4px}.top{display:flex;justify-content:space-between;align-items:flex-start;margin-bottom:18px}
    .meta{display:grid;grid-template-columns:auto 1fr auto 1fr;gap:4px 12px;margin:12px 0 16px}.meta b{color:#555;font-weight:500}
    table{width:100%;border-collapse:collapse}th,td{border:1px solid #bbb;padding:6px 8px;vertical-align:top}th{background:#f2f2f2;text-align:left}
    .n{text-align:right;white-space:nowrap}.d{color:#555;font-size:12px;margin-top:2px}.tot td{font-weight:600}
    .terms{margin-top:16px;white-space:pre-wrap}.sign{margin-top:40px;display:flex;justify-content:space-between}
    .draft{position:fixed;top:40%;left:0;right:0;text-align:center;font-size:120px;color:rgba(200,0,0,.08);transform:rotate(-20deg);pointer-events:none}
    @media print{body{margin:12mm}}
  </style></head><body>${q.status === "已核定" ? "" : '<div class="draft">草稿</div>'}
  <div class="top"><div><h1>報價單</h1><div>${esc(project.code)}</div></div><img src="${logo}" alt="imPR 新動力公關" height="36"></div>
  <div class="meta"><b>客戶</b><span>${esc(project.client_name)}</span><b>報價日期</b><span>${esc(q.quote_date || today)}</span>
    <b>窗口</b><span>${esc([project.client_contact, project.client_contact_title].filter(Boolean).join(" "))}</span><b>有效期限</b><span>${esc(q.valid_until || "")}</span>
    <b>專案</b><span>${esc(project.name)}</span><b>活動日期</b><span>${esc(project.start_date || "")}${project.venue ? "・" + esc(project.venue) : ""}</span>
    <b>聯絡方式</b><span>${esc(project.client_contact_info)}</span><b>承辦</b><span>${esc(lk.nameOf(project.pm_account))}</span></div>
  <table><thead><tr><th>#</th><th>項目／說明</th><th>規格</th><th class="n">單價</th><th class="n">數量</th><th class="n">總價</th><th class="n">優惠價</th></tr></thead>
  <tbody>${rows}<tr class="tot"><td colspan="5" class="n">合計</td><td class="n">${n(listTotal)}</td><td class="n">${finalTotal !== listTotal ? n(finalTotal) : ""}</td></tr></tbody></table>
  <p>報價金額：新台幣 <b>${n(finalTotal)}</b> 元</p>
  ${q.terms ? `<div class="terms">${esc(q.terms)}</div>` : ""}
  <div class="sign"><span>報價單位：imPR 新動力公關</span><span>客戶確認簽章：＿＿＿＿＿＿＿＿＿＿</span></div>
  </body></html>`;
  openPrint(html);
}

interface Share { role: string; account: string; percent: string | number }
const shareTotal = (rows: Share[]) => Math.round(rows.reduce((s, r) => s + (Number(r.percent) || 0), 0) * 10) / 10;

/** 同仁分配：專案、執行、設計、現場各列幾位同仁和比例，全案合計 100%。 */
function Shares({ roles, rows, onChange }: { roles: string[]; rows: Share[]; onChange: (r: Share[]) => void }) {
  const lk = useLookups(), total = shareTotal(rows);
  const set = (i: number, patch: Partial<Share>) => onChange(rows.map((r, k) => (k === i ? { ...r, ...patch } : r)));
  return <>
    <h3>同仁協助分配</h3>
    <p className="muted small">會印在業績結算表。沒有的分工留空就好，全部合計要 100%。</p>
    {roles.map(role => (
      <div className="share-role" key={role}>
        <b>{role}</b>
        <div>
          {rows.map((r, i) => r.role === role && (
            <div className="share-row" key={i}>
              <select value={r.account} onChange={e => set(i, { account: e.target.value })} aria-label={role + "同仁"}>
                <option value="">選同仁</option>
                {lk.people.map(x => <option key={x.account} value={x.account}>{x.name}</option>)}
              </select>
              <input type="number" inputMode="decimal" min={0} max={100} step={0.1} value={r.percent} onChange={e => set(i, { percent: e.target.value })} aria-label={role + "比例"} /> %
              <button className="btn small" onClick={() => onChange(rows.filter((_, k) => k !== i))}>移除</button>
            </div>
          ))}
          <button className="btn small" onClick={() => onChange([...rows, { role, account: "", percent: "" }])}>＋ 加同仁</button>
        </div>
      </div>
    ))}
    <p>合計 <b className={total === 100 ? "" : "red"}>{total}%</b></p>
  </>;
}

/** 業績結算表：主管確認結案後才能列印；數字每次向後端拿最新的。 */
function SettlementButtons({ project }: { project: any }) {
  const { busy, run } = useAction();
  const go = async (fn: (s: Settlement) => unknown) => { const s = await run(() => call<Settlement>("project.settlement", { id: project.id })); if (s) await fn(s); };
  return <div className="modal-foot">
    <button className="btn" disabled={busy} onClick={() => go(pdfSettlement)}>業績結算表 PDF</button>
    <button className="btn primary" disabled={busy} onClick={() => go(printSettlement)}>列印業績結算表</button>
  </div>;
}

/** 結案：同仁逐項確認檔案已放回共檔後送出，主管確認才算已結案，之後才能列印業績結算表。 */
function Close({ project, bookings, items, roles, tasks, canSeeFinance, reload }: { project: any; bookings: any[]; items: string[]; roles: string[]; tasks: any[]; canSeeFinance: boolean; reload: () => void }) {
  const lk = useLookups();
  const supplierIds = [...new Set(bookings.map(b => b.supplier_id))];
  const [scores, setScores] = useState<Record<string, number>>(() => Object.fromEntries(parseJson<any[]>(project.close_ratings, []).map(r => [r.supplier_id, Number(r.score)])));
  const [checks, setChecks] = useState<Record<string, string>>(() => parseJson(project.close_checks, {}));
  const [location, setLocation] = useState<string>(project.archive_location || project.drive_folder_url || "");
  const [notes, setNotes] = useState({ success_notes: project.success_notes || "", improve_notes: project.improve_notes || "" });
  // 期程先用工作的最早與最晚日期、活動日期推算，可以改
  const [period, setPeriod] = useState(() => {
    const days = [project.start_date, project.end_date, ...tasks.filter(t => t.status !== "取消").flatMap(t => [t.start_date, t.due_date])].filter(Boolean).sort();
    return { period_start: project.period_start || days[0] || "", period_end: project.period_end || days[days.length - 1] || "" };
  });
  const [shares, setShares] = useState<Share[]>(() => { const s = parseJson<Share[]>(project.close_shares, []); return s.length ? s : project.pm_account ? [{ role: roles[0], account: project.pm_account, percent: "" }] : []; });
  const { busy, run } = useAction();
  const base = { id: project.id, expectedUpdatedAt: project.updated_at };
  const done = (r: any) => { if (r) { reload(); lk.refresh(["projects"]); } };

  if (project.stage === "已結案" || project.close_status === "待主管確認") {
    const pending = project.stage !== "已結案";
    const saved: Record<string, string> = parseJson(project.close_checks, {});
    const ratings: any[] = parseJson(project.close_ratings, []);
    const review = async (approve: boolean) => {
      const note = approve ? "" : prompt("退回原因（同仁會看到）：");
      if (note === null || (!approve && !note.trim())) return;
      if (approve && !confirm("確認檔案都已放回共檔，同意「" + project.name + "」結案？")) return;
      done(await run(() => call("project.closeReview", { ...base, approve, note }), approve ? "已結案" : "已退回"));
    };
    return (
      <div className="card">
        <h3>{pending ? "已送出結案，等主管確認" : "這個專案已結案"}</h3>
        {project.close_submitted_by && <p className="muted">送出：{lk.nameOf(project.close_submitted_by)}
          {!pending && project.close_reviewed_by && <>・主管確認：{lk.nameOf(project.close_reviewed_by)} {new Date(project.close_reviewed_at).toLocaleDateString("zh-TW")}</>}</p>}
        {project.archive_location && <p>共檔位置：{/^https?:\/\//.test(project.archive_location)
          ? <a href={project.archive_location} target="_blank" rel="noreferrer" style={{ overflowWrap: "anywhere" }}>{project.archive_location}</a> : project.archive_location}</p>}
        {Object.keys(saved).length > 0 && <ul className="list">{Object.entries(saved).map(([k, v]) => <li key={k}>{v === "done" ? "✅" : "—"} {k}　<span className="muted small">{v === "done" ? "已放回共檔" : "本案沒有"}</span></li>)}</ul>}
        {project.period_start && <p>專案期程：{project.period_start.replace(/-/g, "/")}～{(project.period_end || "").replace(/-/g, "/")}</p>}
        {project.close_shares && <p>同仁協助分配：{parseJson<Share[]>(project.close_shares, []).map(s => s.role + " " + lk.nameOf(s.account) + " " + s.percent + "%").join("、")}</p>}
        <p>成功經驗：{project.success_notes || "—"}</p>
        <p>待改進：{project.improve_notes || "—"}</p>
        {pending && ratings.length > 0 && <p>供應商評分：{ratings.map(r => (lk.suppliers.find(s => s.id === r.supplier_id)?.name || r.supplier_id) + " " + r.score + " 分").join("、")}</p>}
        {pending && <div className="modal-foot">
          <button className="btn" disabled={busy} onClick={async () => done(await run(() => call("project.setStage", { ...base, stage: "活動完成" }), "已撤回"))}>撤回</button>
          {lk.can("admin", "manager") && <>
            <button className="btn" disabled={busy} onClick={() => review(false)}>退回補件</button>
            <button className="btn primary" disabled={busy} onClick={() => review(true)}>確認結案</button>
          </>}
        </div>}
        {pending ? <p className="muted small">主管確認後，才能列印業績結算表。</p> : !canSeeFinance ? null : project.close_status === "已確認" && project.close_shares ? <SettlementButtons project={project} />
          : <p className="muted small">這案結案時還沒有檔案檢查或同仁分配。要列印業績結算表，請主管把上面的階段改回「結案中」，補好後重新送出。</p>}
      </div>
    );
  }

  const left = items.filter(x => !checks[x]);
  const todo = left.length ? "還有 " + left.length + " 項檔案沒確認" : !location.trim() ? "還沒填共檔位置" : !period.period_start || !period.period_end ? "還沒填專案期程"
    : period.period_end < period.period_start ? "期程的結束日期早於開始日期" : shares.some(s => !s.account || !(Number(s.percent) > 0)) ? "同仁分配有還沒填完的" : shareTotal(shares) !== 100 ? "同仁分配合計要 100%" : "";
  const submit = async () => {
    const ratings = Object.entries(scores).filter(([, s]) => s > 0).map(([supplier_id, score]) => ({ supplier_id, score }));
    done(await run(() => call("project.close", { ...base, checks: Object.fromEntries(items.map(x => [x, checks[x]])), archive_location: location, ratings, notes, period, shares: shares.map(s => ({ ...s, percent: Number(s.percent) })) }), "已送出，等主管確認"));
  };
  return (
    <div className="card">
      {project.close_status === "退回補件" && <p className="error">主管退回：{project.close_review_note}</p>}
      <h3>檔案是否放回共檔</h3>
      <p className="muted small">每一項都要確認；送出後由主管確認，才算結案，也才能列印業績結算表。</p>
      {items.map(x => (
        <div className="archive-row" key={x} role="radiogroup" aria-label={x}>
          <span>{x}</span>
          {[["done", "已放回共檔"], ["na", "本案沒有"]].map(([v, label]) => (
            <label key={v}><input type="radio" name={"archive-" + x} checked={checks[x] === v} onChange={() => setChecks({ ...checks, [x]: v })} /> {label}</label>
          ))}
        </div>
      ))}
      <label className="field full" style={{ margin: "12px 0" }}><span>共檔位置（雲端資料夾網址或存放地點）</span>
        <input value={location} onChange={e => setLocation(e.target.value)} /></label>
      <h3>專案期程</h3>
      <div className="form-grid">
        <label className="field"><span>開始</span><input type="date" value={period.period_start} onChange={e => setPeriod({ ...period, period_start: e.target.value })} /></label>
        <label className="field"><span>結束</span><input type="date" value={period.period_end} onChange={e => setPeriod({ ...period, period_end: e.target.value })} /></label>
      </div>
      <Shares roles={roles} rows={shares} onChange={setShares} />
      <h3>結案心得</h3>
      <div className="form-grid">
        <label className="field full"><span>成功經驗</span><textarea value={notes.success_notes} onChange={e => setNotes({ ...notes, success_notes: e.target.value })} /></label>
        <label className="field full"><span>待改進事項</span><textarea value={notes.improve_notes} onChange={e => setNotes({ ...notes, improve_notes: e.target.value })} /></label>
      </div>
      {supplierIds.length > 0 && <h3>供應商評分（1–5 分）</h3>}
      {supplierIds.map(id => (
        <div className="row3" key={id}>
          <span>{lk.suppliers.find(s => s.id === id)?.name || id}</span>
          <select value={scores[id] || 0} onChange={e => setScores({ ...scores, [id]: Number(e.target.value) })} aria-label="評分">
            <option value={0}>不評分</option>{[5, 4, 3, 2, 1].map(n => <option key={n} value={n}>{n} 分</option>)}
          </select>
        </div>
      ))}
      <div className="modal-foot">
        <span className="muted small">{todo}</span>
        <button className="btn primary" onClick={submit} disabled={busy || !!todo}>送主管確認結案</button>
      </div>
    </div>
  );
}

function parseJson<T>(text: string | null | undefined, fallback: T): T {
  try { return text ? JSON.parse(text) : fallback; } catch { return fallback; }
}

// ---------- 專案行事曆 ----------
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];
const isoOf = (d: Date) => d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");

/**
 * 月曆：專案依活動日期到結束日期排在每一天上（沒填結束日只排活動當天）。
 * 點空白處新增（帶入那天）；點專案就地修改或刪除，存檔在背景進行。沒填活動日期的列在下方。
 */
function ProjectCalendar({ list, rows, onAdd }: { list: any; rows: any[]; onAdd: (date: string) => void }) {
  const lk = useLookups();
  const today = todayIso();
  const [month, setMonth] = useState(() => today.slice(0, 7));
  const [editing, setEditing] = useState<any | null>(null);
  const ls = useListSave(list);
  const [y, m] = month.split("-").map(Number);
  const first = new Date(y, m - 1, 1);
  const start = new Date(y, m - 1, 1 - ((first.getDay() + 6) % 7));
  const days = Array.from({ length: 42 }, (_, i) => new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
  const weeks = days[35].getMonth() === m - 1 ? 6 : 5;
  const shift = (n: number) => { const d = new Date(y, m - 1 + n, 1); setMonth(isoOf(d).slice(0, 7)); };
  const dated = rows.filter(p => p.start_date);
  const undated = rows.filter(p => !p.start_date);
  const on = (iso: string) => dated.filter(p => p.start_date <= iso && iso <= (p.end_date && p.end_date >= p.start_date ? p.end_date : p.start_date));
  const tone = (p: any) => (p.light === "紅燈" ? "red" : p.light === "黃燈" ? "yellow" : ["已結案", "活動完成", "結案中"].includes(p.stage) ? "done" : p.stage === "暫停" ? "paused" : "");
  const canFinance = (p: any) => lk.can("admin", "manager", "accountant") || p.pm_account === lk.me.account;
  const canDelete = (p: any) => lk.can("admin", "manager") || p.pm_account === lk.me.account;

  const save = (patch: any) => {
    const before = editing;
    setEditing(null);
    if (!Object.keys(patch).length) return;
    ls.save(before, patch, () => call("project.update", { id: before.id, expectedUpdatedAt: before.updated_at, patch }),
      { ok: "已儲存", onSaved: () => lk.refresh(["projects"]), onFail: () => setEditing(before) });
  };
  const remove = () => {
    const p = editing;
    const typed = prompt("刪除後，這個專案的工作、會議、預算科目都會一起刪除，供應商檔期會取消。\n確定要刪除請輸入專案名稱：「" + p.name + "」");
    if (typed === null) return;
    if (typed.trim() !== String(p.name).trim()) { alert("名稱不符，沒有刪除。"); return; }
    setEditing(null);
    ls.remove(p, () => call("project.delete", { id: p.id, expectedUpdatedAt: p.updated_at }), { ok: "已刪除專案「" + p.name + "」", onDone: () => lk.refresh(["projects"]) });
  };
  const open = (e: React.MouseEvent, p: any) => {
    e.stopPropagation();
    if (p._pending) return;
    setEditing(p);
  };

  return (
    <div className="cal-wrap">
      <div className="cal-head">
        <button className="btn small" onClick={() => shift(-1)} aria-label="上個月">‹</button>
        <b>{y} 年 {m} 月</b>
        <button className="btn small" onClick={() => shift(1)} aria-label="下個月">›</button>
        <button className="btn small" onClick={() => setMonth(today.slice(0, 7))}>本月</button>
        <SavingBadge pending={ls.pending} />
        <span className="spacer" />
        <span className="muted small">點空白處新增專案，點專案可修改或刪除</span>
      </div>
      <div className="cal" style={{ gridTemplateRows: "auto repeat(" + weeks + ", minmax(92px, auto))" }}>
        {WEEKDAYS.map(w => <div key={w} className="cal-wd">{w}</div>)}
        {days.slice(0, weeks * 7).map(d => {
          const iso = isoOf(d);
          const items = on(iso);
          return (
            <div key={iso} className={"cal-day" + (d.getMonth() !== m - 1 ? " out" : "") + (iso === today ? " today" : "")}
              onClick={() => onAdd(iso)} title={"在 " + iso + " 新增專案"}>
              <span className="cal-num">{d.getDate()}</span>
              {items.map(p => (
                <button key={p.id} className={"cal-item " + tone(p) + (p._pending ? " pending" : "")} onClick={e => open(e, p)}
                  title={p.name + "（" + (p.start_date || "") + (p.end_date && p.end_date !== p.start_date ? "～" + p.end_date : "") + "）" + (p.venue ? "・" + p.venue : "")}>
                  {p.start_date === iso || d.getDay() === 1 ? p.name : "\u00a0"}
                </button>
              ))}
            </div>
          );
        })}
      </div>
      {undated.length > 0 && <div className="card" style={{ marginTop: 14 }}>
        <b>還沒排活動日期（{undated.length}）</b>
        <div className="cal-undated">{undated.map(p => <button key={p.id} className={"cal-item " + tone(p)} onClick={e => open(e, p)}>{p.name}</button>)}</div>
      </div>}
      {editing && (
        <Modal title={editing.name} onClose={() => setEditing(null)}>
          <p className="muted small" style={{ marginTop: 0 }}>{editing.code}・{editing.stage}・PM {lk.nameOf(editing.pm_account)}　<a href={"#/projects/" + editing.id}>開啟專案 →</a></p>
          <ProjectEditForm project={editing} finance={canFinance(editing)} onSubmit={save} onCancel={() => setEditing(null)} busy={false}
            extra={canDelete(editing) && <button type="button" className="btn danger-link" onClick={remove}>刪除這個專案</button>} />
        </Modal>
      )}
    </div>
  );
}
