/**
 * 資材：先分大項（資產／耗材），資產再分逐台（每台有財產編號）或整批（只記數量）。
 * - 逐台資產：開「單台清單」看每台狀態，勾選要借的台。
 * - 整批資產：借用填數量。
 * - 耗材：領用、入庫、盤點；低於安全存量標紅。
 */
import { useEffect, useState } from "react";
import { call } from "../api";
import { GridEditor, GridCol, rowKey } from "../grid";
import { Badge, Field, FieldInput, Loading, Modal, Page, RecordForm, Table, Tabs, shortDate, todayIso, useAction, useLoad, useLookups, useToast } from "../ui";

const maintIsDue = (i: any) => !!i.maint_status && i.maint_status !== "正常";
const batteryIsDue = (i: any) => !!i.battery_status && i.battery_status !== "正常";

const kindLabel = (i: any) => i.kind === "耗材" ? "耗材" : "資產・" + i.track_mode;

export default function Inventory() {
  const lk = useLookups();
  const items = useLoad<any[]>("inventory.withStock");
  const loans = useLoad<any[]>("loan.list");
  const opts = useLoad<any>("inventory.options");
  // 首頁的充放電提醒會直接開到保養檔
  const [view, setView] = useState(location.hash.endsWith("/maint") ? "maint" : "master");
  const [editing, setEditing] = useState<any | null | undefined>(undefined);
  const [borrowing, setBorrowing] = useState<any | null>(null);
  const [unitsOf, setUnitsOf] = useState<any | null>(null);
  const [stockOf, setStockOf] = useState<{ item: any; kind: string } | null>(null);
  const [returning, setReturning] = useState<any | null>(null);
  const [maintOf, setMaintOf] = useState<any | null>(null);
  const [batchAdd, setBatchAdd] = useState(false);
  const [batchBorrow, setBatchBorrow] = useState(false);
  const { busy, run } = useAction();
  const reload = () => { items.reload(); loans.reload(); };
  const giveBack = async (l: any, damaged: string[]) => {
    const r = await run(() => call("loan.return", { id: l.id, expectedUpdatedAt: l.updated_at, damaged_unit_ids: damaged }), "已歸還");
    if (r) { setReturning(null); reload(); }
  };
  const out = (loans.data || []).filter(l => l.status === "借出中");
  const overdue = out.filter(l => l.overdue).length;
  const maintDue = (items.data || []).filter(i => maintIsDue(i) || batteryIsDue(i)).length;
  const [marking, setMarking] = useState(false);
  const unmarked = (items.data || []).filter(i => i.battery_unmarked);
  return (
    <Page title="資材" sub="資材總檔依分類列出每項資材與保管人；借用檔記錄每一次借出與歸還。資產要歸還（逐台：每台有財產編號；整批：只記數量），耗材用掉就扣庫存。"
      actions={<>
        <button className="btn" onClick={() => setBatchBorrow(true)}>借用登記</button>
        <button className="btn primary" onClick={() => setBatchAdd(true)}>＋ 新增資材</button>
      </>}>
      <Tabs tabs={[["master", "資材總檔"], ["loans", "借用檔" + (out.length ? "（借出中 " + out.length + (overdue ? "・逾期 " + overdue : "") + "）" : "")],
        ["maint", "保養檔" + (maintDue ? "（待保養 " + maintDue + "）" : "")]]} value={view} onChange={setView} />
      {unmarked.length > 0 && <div className="banner warn"><span>有 {unmarked.length} 項電子類資材還沒標註有沒有電池；有電池的每月要充放電。</span><button className="btn small" onClick={() => setMarking(true)}>標註電池</button></div>}
      {view === "master"
        ? <Master items={items} categories={opts.data?.categories || []} onEdit={setEditing} onBorrow={setBorrowing} onUnits={setUnitsOf} onStock={(item, kind) => setStockOf({ item, kind })} onMaint={setMaintOf} />
        : view === "loans" ? <Loans loans={loans} busy={busy} onReturn={l => l.unit_ids ? setReturning(l) : giveBack(l, [])} />
        : <MaintLog items={items} onMaint={setMaintOf} />}
      {marking && <MarkBattery items={unmarked} onClose={() => setMarking(false)} onDone={() => { setMarking(false); items.reload(); }} />}
      {editing !== undefined && opts.data && <ItemForm item={editing} opts={opts.data} onClose={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); reload(); }}
        onMaint={() => { const i = editing; setEditing(undefined); setMaintOf(i); }} />}
      {maintOf && opts.data && <Maintenance item={(items.data || []).find(i => i.id === maintOf.id) || maintOf} opts={opts.data} onChanged={items.reload} onClose={() => setMaintOf(null)} />}
      {borrowing && <BorrowForm item={borrowing} unitIds={null} onClose={() => setBorrowing(null)} onDone={() => { setBorrowing(null); reload(); }} />}
      {unitsOf && opts.data && <Units item={unitsOf} opts={opts.data} onClose={() => { setUnitsOf(null); reload(); }} />}
      {stockOf && <StockMove item={stockOf.item} initialKind={stockOf.kind} onClose={() => setStockOf(null)} onDone={() => { setStockOf(null); reload(); }} />}
      {batchAdd && opts.data && <BatchAdd opts={opts.data} onClose={() => setBatchAdd(false)} onSingle={() => { setBatchAdd(false); setEditing(null); }}
        onDone={() => { setBatchAdd(false); reload(); }} />}
      {batchBorrow && items.data && <BatchBorrow items={items.data} onClose={() => setBatchBorrow(false)} onDone={() => { setBatchBorrow(false); reload(); setView("loans"); }} />}
      {returning && <ReturnUnits loan={returning} busy={busy} onClose={() => setReturning(null)} onReturn={d => giveBack(returning, d)} />}
          </Page>
  );
}

// 狀態篩選：和大項、中項分開，是資材「現在的狀況」
const STATUS_FILTERS: [string, string, (i: any) => boolean][] = [
  ["", "全部狀態", () => true],
  ["available", "可借用", i => i.kind !== "耗材" && i.available > 0],
  ["onloan", "借出中", i => i.on_loan > 0],
  ["none", "已全部借出", i => i.kind !== "耗材" && i.total > 0 && i.available <= 0],
  ["repair", "維修中", i => i.repair > 0],
  ["low", "庫存不足", i => !!i.low_stock],
  ["maint", "待保養（逾期、即將到期、未保養過）", i => !!i.maint_status && i.maint_status !== "正常"],
  ["charge", "待充放電（逾期、即將到期、未充放電過）", batteryIsDue],
  ["battery", "有電池", i => i.kind !== "耗材" && i.battery === "有"],
  ["nobattery", "還沒標註電池", i => !!i.battery_unmarked],
  ["nokeeper", "未指定保管人", i => !i.manager_account],
];

/** 資材總檔：大項（資產／耗材）→ 中項（電腦與周邊設備、展示與輸出器材、文具…）分組；狀態、保管人另外篩選。 */
function Master({ items, categories, onEdit, onBorrow, onUnits, onStock, onMaint }: { items: any; categories: string[]; onEdit: (i: any) => void; onBorrow: (i: any) => void; onUnits: (i: any) => void; onStock: (i: any, kind: string) => void; onMaint: (i: any) => void }) {
  const lk = useLookups();
  const [kind, setKind] = useState("全部");
  const [category, setCategory] = useState("");
  const [status, setStatus] = useState("");
  const [keeper, setKeeper] = useState("");
  const [place, setPlace] = useState("");
  const [q, setQ] = useState("");
  const all: any[] = items.data || [];
  const places = Array.from(new Set(all.map(i => i.location).filter(Boolean))).sort();
  // 有照片的項目一次讀縮圖
  const photoIds = all.filter(i => i.has_photo).map(i => i.id);
  const photos = useLoad<Record<string, string>>(photoIds.length ? "inventory.photos" : null, { ids: photoIds });
  const cats = Array.from(new Set(categories.concat(all.filter(i => kind === "全部" || i.kind === kind).map(i => i.category || "未分類"))))
    .filter(c => all.some(i => (kind === "全部" || i.kind === kind) && (i.category || "未分類") === c));
  const keepers = Array.from(new Set(all.map(i => i.manager_account).filter(Boolean)));
  const statusTest = (STATUS_FILTERS.find(f => f[0] === status) || STATUS_FILTERS[0])[2];
  const count = (key: string) => all.filter((STATUS_FILTERS.find(f => f[0] === key) as any)[2]).length;
  const rows = all.filter(i => (kind === "全部" || i.kind === kind) && (!category || (i.category || "未分類") === category) && statusTest(i) &&
    (!keeper || i.manager_account === keeper) && (!place || i.location === place) &&
    (!q || [i.name, i.code, i.category, i.spec, i.location].some(v => String(v || "").toLowerCase().includes(q.toLowerCase()))));
  // 分組：大項 › 中項，中項依系統設定的清單順序
  const order = (c: string) => { const k = categories.indexOf(c); return k < 0 ? 999 : k; };
  const groups: Record<string, any[]> = {};
  rows.forEach(i => { const g = i.kind + "|" + (i.category || "未分類"); (groups[g] = groups[g] || []).push(i); });
  const keys = Object.keys(groups).sort((a, b) => {
    const [ka, ca] = a.split("|"), [kb, cb] = b.split("|");
    return ka === kb ? order(ca) - order(cb) || ca.localeCompare(cb) : ka === "資產" ? -1 : 1;
  });
  return <>
    <div className="toolbar">
      <Tabs tabs={[["全部", "全部"], ["資產", "資產"], ["耗材", "耗材"]]} value={kind} onChange={v => { setKind(v); setCategory(""); }} />
      <select value={category} onChange={e => setCategory(e.target.value)} aria-label="中項"><option value="">全部中項</option>{cats.map(c => <option key={c}>{c}</option>)}</select>
      <select value={status} onChange={e => setStatus(e.target.value)} aria-label="狀態">
        {STATUS_FILTERS.map(([k, label]) => <option key={k} value={k}>{label}{k ? "（" + count(k) + "）" : ""}</option>)}
      </select>
      <select value={keeper} onChange={e => setKeeper(e.target.value)} aria-label="保管人"><option value="">全部保管人</option>
        {keepers.map(k => <option key={k} value={k}>{lk.nameOf(k)}</option>)}</select>
      <select value={place} onChange={e => setPlace(e.target.value)} aria-label="放置地點"><option value="">全部放置地點</option>{places.map(p => <option key={p}>{p}</option>)}</select>
      <input type="search" placeholder="搜尋名稱、編號、規格、地點" value={q} onChange={e => setQ(e.target.value)} />
      <span className="muted small">{rows.length} 項</span>
    </div>
    <Loading error={items.error} loading={items.loading && !items.data} />
    {items.data && !rows.length && <p className="empty">沒有符合的資材。</p>}
    {keys.map(g => {
      const [k, cat] = g.split("|");
      return (
      <section key={g} className="inv-group">
        <h3><span className="muted">{k} ›</span> {cat} <span className="muted small">{groups[g].length} 項</span></h3>
        <Table rows={groups[g]} onRow={onEdit} columns={[
          { key: "photo", label: "", render: i => photos.data?.[i.id] ? <img className="thumb" src={photos.data[i.id]} alt={i.name} /> : <span className="thumb thumb-empty" /> },
          { key: "name", label: "名稱", render: i => <><b>{i.name}</b>{i.kind !== "耗材" && i.battery === "有" && <small className="tag">有電池</small>}<small className="muted block">{[i.code, i.spec].filter(Boolean).join("・")}</small></> },
          { key: "place", label: "放置地點", hideSm: true, render: i => i.location || <span className="muted">—</span> },
          { key: "mode", label: "管理方式", hideSm: true, render: i => i.kind === "耗材" ? "庫存" : i.track_mode },
          { key: "q", label: "數量", num: true, render: i => i.kind === "耗材"
            ? <span className={i.low_stock ? "red" : ""}>庫存 {i.total} {i.unit || ""}</span>
            : <span className={i.available <= 0 ? "red" : ""}>可用 {i.available}／{i.total} {i.unit || ""}</span> },
          { key: "st", label: "狀態", render: i => <span className="quote-list">
            {i.low_stock && <Badge text="庫存不足" tone="red" />}
            {i.on_loan > 0 && <Badge text={"借出中 " + i.on_loan} tone="yellow" />}
            {i.repair > 0 && <Badge text={"維修中 " + i.repair} tone="red" />}
            {!i.low_stock && !i.on_loan && !i.repair && <Badge text={i.kind === "耗材" ? "正常" : "可借用"} tone="green" />}
            {i.maint_status && i.maint_status !== "正常" && <MaintBadge item={i} />}
            {batteryIsDue(i) && <BatteryBadge item={i} />}
          </span> },
          { key: "keeper", label: "保管人", render: i => i.manager_account ? lk.nameOf(i.manager_account) : <span className="muted">未指定</span> },
          { key: "x", label: "", render: i => <span className="row-actions" onClick={e => e.stopPropagation()}>
            <button className="btn small" onClick={() => onEdit(i)}>編輯</button>
            {(i.needs_maintenance || i.battery_status) && <button className="btn small" onClick={() => onMaint(i)}>{i.needs_maintenance ? "保養" : "充放電"}</button>}
            {i.kind === "耗材" ? <>
              <button className="btn small primary" onClick={() => onStock(i, "領用")}>領用</button>
              <button className="btn small" onClick={() => onStock(i, "入庫")}>入庫</button>
            </> : i.track_mode === "逐台"
              ? <button className="btn small primary" onClick={() => onUnits(i)}>單台清單</button>
              : <button className="btn small primary" disabled={i.available <= 0} onClick={() => onBorrow(i)}>借用</button>}
          </span> },
        ]} />
      </section>
      );
    })}
  </>;
}

/** 借用檔：每一次借出與歸還。可依狀態、借用人、專案、資材篩選。 */
function Loans({ loans, busy, onReturn }: { loans: any; busy: boolean; onReturn: (l: any) => void }) {
  const lk = useLookups();
  const [status, setStatus] = useState("借出中");
  const [who, setWho] = useState("");
  const [q, setQ] = useState("");
  const all: any[] = loans.data || [];
  const people = Array.from(new Set(all.map(l => l.borrower_account).filter(Boolean)));
  const rows = all.filter(l => (status === "全部" || (status === "逾期" ? l.overdue : l.status === status)) && (!who || l.borrower_account === who) &&
    (!q || [l.item_name, l.unit_tags.join(" "), l.project_id ? lk.projectName(l.project_id) : "", l.note].some(v => String(v || "").toLowerCase().includes(q.toLowerCase()))));
  return <>
    <div className="toolbar">
      <Tabs tabs={[["借出中", "借出中"], ["逾期", "逾期"], ["已歸還", "已歸還"], ["全部", "全部"]]} value={status} onChange={setStatus} />
      <select value={who} onChange={e => setWho(e.target.value)} aria-label="借用人"><option value="">全部借用人</option>{people.map(p => <option key={p} value={p}>{lk.nameOf(p)}</option>)}</select>
      <input type="search" placeholder="搜尋資材、財產編號、專案" value={q} onChange={e => setQ(e.target.value)} />
      <span className="muted small">{rows.length} 筆</span>
    </div>
    <Loading error={loans.error} loading={loans.loading && !loans.data} />
    {loans.data && <Table rows={rows} empty="沒有符合的借用紀錄。" columns={[
      { key: "s", label: "狀態", render: l => l.overdue ? <Badge text="已逾期" /> : <Badge text={l.status} tone={l.status === "已歸還" ? "green" : "yellow"} /> },
      { key: "item", label: "資材", render: l => <><b>{l.item_name} × {l.quantity} {l.unit || ""}</b>{l.unit_tags.length > 0 && <small className="muted block">{l.unit_tags.join("、")}</small>}</> },
      { key: "who", label: "借用人", render: l => lk.nameOf(l.borrower_account) },
      { key: "p", label: "專案", hideSm: true, render: l => l.project_id ? lk.projectName(l.project_id) : "—" },
      { key: "d", label: "借出／歸還", render: l => <>{shortDate(l.loan_date)}<small className="muted block">{l.status === "已歸還" ? "還 " + shortDate(String(l.returned_at || "").slice(0, 10)) : "預計 " + shortDate(l.due_date)}</small></> },
      { key: "x", label: "", render: l => l.status === "借出中" ? <button className="btn small" disabled={busy} onClick={() => onReturn(l)}>歸還</button> : null },
    ]} />}
  </>;
}

function ItemForm({ item, opts, onClose, onSaved, onMaint }: { item: any | null; opts: any; onClose: () => void; onSaved: () => void; onMaint: () => void }) {
  // 列表不帶照片：編輯時先把這一項的照片讀進來，再顯示表單
  const photo = useLoad<Record<string, string>>(item?.has_photo ? "inventory.photos" : null, { ids: item ? [item.id] : [] });
  if (item?.has_photo && !photo.data) return <Modal title={item.name} onClose={onClose}><Loading error={photo.error} loading /></Modal>;
  return <ItemFormInner item={item && photo.data ? { ...item, photo: photo.data[item.id] || null } : item} opts={opts} onClose={onClose} onSaved={onSaved} onMaint={onMaint} />;
}

function ItemFormInner({ item, opts, onClose, onSaved, onMaint }: { item: any | null; opts: any; onClose: () => void; onSaved: () => void; onMaint: () => void }) {
  const [kind, setKind] = useState(item?.kind || "資產");
  const [needsMaint, setNeedsMaint] = useState(!!item?.needs_maintenance);
  const [mode, setMode] = useState(item?.track_mode || "整批");
  const [category, setCategory] = useState(item?.category || "");
  const electronic = (opts.electronicCategories as string[] || []).includes(category);
  const [converting, setConverting] = useState(false);
  const { busy, run } = useAction();
  const isNew = !item;
  const consumable = kind === "耗材";
  const fields: Field[] = [
    { name: "name", label: "名稱", required: true },
    { name: "code", label: "編號（空白自動給 R-0001…）" },
    { name: "kind", label: "大項", type: "select", options: opts.kinds, required: true, hint: "資產：用完要歸還；耗材：用掉就沒了" + (isNew ? "" : "。改大項或管理方式前，要先歸還所有借出") } as Field,
    ...(!consumable ? [{ name: "track_mode", label: "管理方式", type: "select", options: opts.modes, required: true,
      hint: "逐台：每台有財產編號（筆電、攝影機）；整批：只記數量（延長線、對講機）" + (isNew ? "" : "。整批改逐台會依數量建立單台資料；逐台改整批，數量改成未報廢的台數") } as Field] : []),
    { name: "category", label: "中項（電腦與周邊設備、展示與輸出器材、文具…）", type: "select", options: Array.from(new Set<string>((opts.categories as string[] || []).concat(item?.category ? [String(item.category)] : []))), required: true, hint: "清單由管理者在系統設定的 inventory_categories 增修" },
    ...(!consumable ? [{ name: "battery", label: "有沒有電池" + (electronic ? "" : "（選填）"), type: "select", options: ["有", "無"], required: electronic,
      hint: "含內建電池與充電電池；標「有」的每月要充放電一次，系統會提醒保管人" } as Field] : []),
    { name: "spec", label: "規格／型號" },
    { name: "unit", label: "單位（台、支、個…）" },
    ...(consumable
      ? [...(isNew ? [{ name: "quantity", label: "期初庫存", type: "number" } as Field] : []), { name: "safety_stock", label: "安全存量（低於就提醒）", type: "number" } as Field]
      : mode === "整批" ? [{ name: "quantity", label: "總數量", type: "number" } as Field]
      : (isNew || item.kind === "耗材" || item.track_mode !== "逐台") ? [{ name: "quantity", label: "台數（會自動建立單台資料，財產編號之後可改）", type: "number" } as Field] : []),
    { name: "location", label: "放置地點（例如：倉庫 B 第 2 層）" },
    { name: "manager_account", label: "保管人", type: "person", hint: "負責這項資材的人；逐台的可在單台清單另外指定每台的保管人" },
    { name: "needs_maintenance", label: "需要定期保養", type: "checkbox", hint: "勾選後可登記保養紀錄，並依週期提醒下次保養" },
    ...(needsMaint ? [
      { name: "maintenance_cycle_days", label: "保養週期（天，例如 90）", type: "number" } as Field,
      { name: "maintenance_note", label: "保養項目（例如：清濾網、鏡頭清潔；電池充放電另外算）", type: "textarea" } as Field,
    ] : []),
    { name: "photo", label: "照片", type: "image", full: true },
    { name: "photo_url", label: "原圖連結（選填，例如雲端硬碟）", type: "url", full: true },
    { name: "note", label: "備註", type: "textarea" },
  ];
  const save = async (v: any) => {
    const r = await run(async () => {
      if (!isNew) {
        // 大項／管理方式改了：用 setMode 轉換（會建立或收掉單台資料），其他欄位再一般更新
        const toKind = v.kind || "資產", toMode = toKind === "耗材" ? "整批" : (v.track_mode || "整批");
        const fromKind = item.kind || "資產", fromMode = fromKind === "耗材" ? "整批" : (item.track_mode || "整批");
        const { kind: _k, track_mode: _m, ...rest } = v; void _k; void _m;
        if (toKind === fromKind && toMode === fromMode) return call("inventory.update", { id: item.id, expectedUpdatedAt: item.updated_at, patch: rest });
        let cur = item;
        // 整批→逐台：先存數量等欄位，再依數量建立單台
        if (toMode === "逐台") cur = await call<any>("inventory.update", { id: cur.id, expectedUpdatedAt: cur.updated_at, patch: rest });
        cur = await call<any>("inventory.setMode", { id: cur.id, expectedUpdatedAt: cur.updated_at, kind: toKind, track_mode: toMode });
        if (toMode !== "逐台") {
          // 逐台→整批時數量由台數決定，表單上的舊數量不覆蓋（除非使用者自己改了）
          const patch: any = { ...rest };
          if (fromMode === "逐台" && Number(patch.quantity) === Number(item.quantity)) delete patch.quantity;
          if (toKind === "耗材") delete patch.quantity;
          cur = await call<any>("inventory.update", { id: cur.id, expectedUpdatedAt: cur.updated_at, patch });
        }
        return cur;
      }
      const unitMode = v.kind !== "耗材" && v.track_mode === "逐台";
      const created = await call<any>("inventory.create", { record: Object.assign({}, v, unitMode ? { track_mode: "整批" } : {}) });
      // 逐台：先以整批建立，再轉換，系統依台數建立單台資料
      return unitMode ? call("inventory.setMode", { id: created.id, expectedUpdatedAt: created.updated_at, kind: "資產", track_mode: "逐台" }) : created;
    }, "已儲存");
    if (r) onSaved();
  };
  const remove = async () => {
    if (!item) return;
    if (item.on_loan > 0) { alert("「" + item.name + "」還有借出中的紀錄，請先到借用檔歸還再刪除。"); return; }
    const extra = item.track_mode === "逐台" && item.total ? "，連同 " + item.total + " 台單台資料" : "";
    if (!confirm("確定刪除「" + item.name + "」" + (item.code ? "（" + item.code + "）" : "") + extra + "？\n借用與庫存異動的歷史紀錄會保留。")) return;
    const r = await run(() => call("inventory.delete", { id: item.id, expectedUpdatedAt: item.updated_at }), "已刪除");
    if (r) onSaved();
  };
  const convert = async (k: string, m: string) => {
    const r = await run(() => call("inventory.setMode", { id: item.id, expectedUpdatedAt: item.updated_at, kind: k, track_mode: m }), "已轉換為「" + (k === "耗材" ? "耗材" : k + "・" + m) + "」");
    if (r) onSaved();
  };
  return (
    <Modal title={item ? item.name : "新增資材"} onClose={onClose}>
      {!isNew && <p className="muted small">目前是「{kindLabel(item)}」。<button type="button" className="linkish" style={{ color: "var(--brand-2)" }} onClick={() => setConverting(!converting)}>轉換管理方式</button>
        {"　"}<button type="button" className="linkish" style={{ color: "var(--brand-2)" }} onClick={onMaint}>保養／維修紀錄{item.last_maint_date ? "（上次 " + shortDate(item.last_maint_date) + "）" : ""}</button></p>}
      {converting && (
        <div className="card">
          <p className="small">轉換前要先歸還所有借出。整批轉逐台時，系統依目前數量建立單台資料（財產編號 A-0001 起，之後可改）；逐台轉整批時，數量改成未報廢的台數。</p>
          <div className="page-actions">
            {[["資產", "逐台"], ["資產", "整批"], ["耗材", "整批"]].filter(([k, m]) => !(k === item.kind && m === item.track_mode)).map(([k, m]) => (
              <button key={k + m} className="btn small" disabled={busy} onClick={() => convert(k, m)}>改成 {k === "耗材" ? "耗材" : k + "・" + m}</button>
            ))}
          </div>
        </div>
      )}
      <RecordForm busy={busy} initial={item || { kind: "資產", track_mode: "整批" }} onCancel={onClose} onSubmit={save} fields={fields}
        onValuesChange={(n, v) => { if (n === "kind") setKind(v || "資產"); if (n === "track_mode") setMode(v || "整批"); if (n === "needs_maintenance") setNeedsMaint(!!v); if (n === "category") setCategory(v || ""); }}
        extra={!isNew && <button type="button" className="btn danger-link" disabled={busy} onClick={remove}>刪除這項資材</button>} />
    </Modal>
  );
}

function BorrowForm({ item, unitIds, onClose, onDone }: { item: any; unitIds: string[] | null; onClose: () => void; onDone: () => void }) {
  const { busy, run } = useAction();
  const submit = async (v: any) => {
    const r = await run(() => call("loan.borrow", { record: Object.assign({ inventory_id: item.id }, v, unitIds ? { unit_ids: unitIds } : {}) }), "已登記借用");
    if (r) onDone();
  };
  return (
    <Modal title={"借用：" + item.name + (unitIds ? "（" + unitIds.length + " 台）" : "")} onClose={onClose}>
      <RecordForm busy={busy} initial={undefined} onCancel={onClose} onSubmit={submit} submitLabel="登記借用" fields={[
        ...(unitIds ? [] : [{ name: "quantity", label: "數量（可借 " + item.available + "）", type: "number", required: true } as Field]),
        { name: "borrower_account", label: "借用人（空白是自己）", type: "person" }, { name: "project_id", label: "用在哪個專案", type: "project" },
        { name: "due_date", label: "預計歸還日", type: "date" }, { name: "note", label: "備註", type: "textarea" },
      ]} />
    </Modal>
  );
}

function Units({ item, opts, onClose }: { item: any; opts: any; onClose: () => void }) {
  const lk = useLookups();
  const units = useLoad<any[]>("inventory.units", { inventory_id: item.id });
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [editing, setEditing] = useState<any | null | undefined>(undefined);
  const [borrow, setBorrow] = useState(false);
  const { busy, run } = useAction();
  const ids = Object.keys(picked).filter(k => picked[k]);
  const save = async (v: any) => {
    const r = await run(() => editing
      ? call("inventory.updateUnit", { id: editing.id, expectedUpdatedAt: editing.updated_at, patch: v })
      : call("inventory.addUnit", { inventory_id: item.id, record: v }), "已儲存");
    if (r) { setEditing(undefined); units.reload(); }
  };
  const remove = async () => {
    if (!editing || !confirm("確定刪除 " + editing.asset_tag + "？不用了建議改成「報廢」保留紀錄。")) return;
    const r = await run(() => call("inventory.deleteUnit", { id: editing.id, expectedUpdatedAt: editing.updated_at }), "已刪除");
    if (r) { setEditing(undefined); units.reload(); }
  };
  const tone = (s: string) => s === "可用" ? "green" : s === "借出" ? "yellow" : s === "維修" ? "red" : "";
  return (
    <Modal title={item.name + "：單台清單"} onClose={onClose} wide>
      <div className="toolbar">
        <span className="muted small">勾選「可用」的台後按借用。</span><span className="spacer" />
        <button className="btn small" onClick={() => setEditing(null)}>＋ 新增一台</button>
        <button className="btn small primary" disabled={!ids.length} onClick={() => setBorrow(true)}>借用所選（{ids.length}）</button>
      </div>
      <Loading error={units.error} loading={units.loading && !units.data} />
      {units.data && <Table rows={units.data} onRow={u => setEditing(u)} empty="還沒有單台資料。" columns={[
        { key: "c", label: "", render: u => <input type="checkbox" disabled={u.status !== "可用"} checked={!!picked[u.id]} onClick={e => e.stopPropagation()}
          onChange={e => setPicked({ ...picked, [u.id]: e.target.checked })} aria-label={u.asset_tag} /> },
        { key: "tag", label: "財產編號", render: u => <><b>{u.asset_tag}</b><small className="muted block">{u.serial_no ? "序號 " + u.serial_no : ""}</small></> },
        { key: "s", label: "狀態", render: u => <><Badge text={u.status} tone={tone(u.status)} />{u.borrower_account && <small className="muted block">{lk.nameOf(u.borrower_account)}{u.due_date ? "・" + shortDate(u.due_date) + " 還" : ""}</small>}</> },
        { key: "keeper", label: "保管人", render: u => u.custodian_account ? lk.nameOf(u.custodian_account) : <span className="muted">{item.manager_account ? lk.nameOf(item.manager_account) : "—"}</span> },
        { key: "loc", label: "位置", hideSm: true, render: u => u.location || "—" },
        { key: "w", label: "保固到", hideSm: true, render: u => u.warranty_until ? shortDate(u.warranty_until) : "—" },
      ]} />}
      {editing !== undefined && <Modal title={editing ? editing.asset_tag : "新增一台"} onClose={() => setEditing(undefined)}>
        <RecordForm busy={busy} initial={editing || undefined} onCancel={() => setEditing(undefined)} onSubmit={save} fields={[
          { name: "asset_tag", label: "財產編號（空白自動編）" }, { name: "serial_no", label: "序號" },
          ...(editing && editing.status === "借出" ? [] : [{ name: "status", label: "狀態", type: "select", options: opts.unitStatuses } as Field]),
          { name: "custodian_account", label: "這台的保管人（空白＝資材保管人）", type: "person" },
          { name: "location", label: "存放位置" }, { name: "purchase_date", label: "購入日", type: "date" }, { name: "cost", label: "購入金額", type: "number" },
          { name: "warranty_until", label: "保固到期", type: "date" }, { name: "note", label: "備註", type: "textarea" },
        ]} extra={editing && editing.status !== "借出" && <button type="button" className="btn danger-link" onClick={remove}>刪除這台</button>} />
      </Modal>}
      {borrow && <BorrowForm item={item} unitIds={ids} onClose={() => setBorrow(false)} onDone={() => { setBorrow(false); setPicked({}); units.reload(); }} />}
    </Modal>
  );
}

function StockMove({ item, initialKind, onClose, onDone }: { item: any; initialKind: string; onClose: () => void; onDone: () => void }) {
  const lk = useLookups();
  const moves = useLoad<any[]>("stock.moves", { inventory_id: item.id });
  const [kind, setKind] = useState(initialKind);
  const { busy, run } = useAction();
  const submit = async (v: any) => {
    const r = await run(() => call("stock.move", { record: Object.assign({ inventory_id: item.id, kind }, v) }), kind + "完成");
    if (r) onDone();
  };
  return (
    <Modal title={item.name + "（庫存 " + item.total + " " + (item.unit || "") + "）"} onClose={onClose} wide>
      <Tabs tabs={[["領用", "領用"], ["入庫", "入庫"], ["盤點調整", "盤點"]]} value={kind} onChange={setKind} />
      <RecordForm key={kind} busy={busy} initial={undefined} onCancel={onClose} onSubmit={submit} submitLabel={kind === "盤點調整" ? "更新庫存" : kind} fields={[
        { name: "quantity", label: kind === "盤點調整" ? "實際清點數量" : kind + "數量", type: "number", required: true },
        ...(kind === "領用" ? [{ name: "project_id", label: "用在哪個專案", type: "project" } as Field, { name: "account", label: "領用人（空白是自己）", type: "person" } as Field] : []),
        { name: "note", label: "備註", type: "textarea" },
      ]} />
      <h3>進出紀錄</h3>
      <Loading error={moves.error} loading={moves.loading && !moves.data} />
      {moves.data && <Table rows={moves.data.slice(0, 50)} empty="沒有紀錄。" columns={[
        { key: "d", label: "日期", render: m => shortDate(m.move_date) },
        { key: "k", label: "類型", render: m => m.kind },
        { key: "q", label: "數量", num: true, render: m => <span className={m.quantity < 0 ? "red" : ""}>{m.quantity > 0 ? "+" : ""}{m.quantity}</span> },
        { key: "b", label: "結存", num: true, render: m => m.balance },
        { key: "w", label: "人／專案", hideSm: true, render: m => lk.nameOf(m.account) + (m.project_id ? "・" + lk.projectName(m.project_id) : "") },
      ]} />}
    </Modal>
  );
}

function ReturnUnits({ loan, busy, onClose, onReturn }: { loan: any; busy: boolean; onClose: () => void; onReturn: (damaged: string[]) => void }) {
  const ids = String(loan.unit_ids).split(",");
  const [damaged, setDamaged] = useState<Record<string, boolean>>({});
  return (
    <Modal title={"歸還：" + loan.item_name} onClose={onClose}>
      <p className="muted small">有損壞的請勾選，會改成「維修」；其他回到「可用」。</p>
      <div className="chips">{ids.map((id, i) => (
        <label key={id} className={"chip" + (damaged[id] ? " on" : "")}><input type="checkbox" checked={!!damaged[id]} onChange={e => setDamaged({ ...damaged, [id]: e.target.checked })} />{loan.unit_tags[i]}{damaged[id] ? " 損壞" : ""}</label>
      ))}</div>
      <div className="modal-foot"><button className="btn" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={busy} onClick={() => onReturn(ids.filter(id => damaged[id]))}>確認歸還</button></div>
    </Modal>
  );
}

function MaintBadge({ item }: { item: any }) {
  const s = item.maint_status;
  return <Badge text={s === "逾期" ? "保養逾期 " + shortDate(item.next_maint_date) : s === "即將到期" ? "待保養 " + shortDate(item.next_maint_date) : "未保養過"} tone={s === "逾期" ? "red" : "yellow"} />;
}

function BatteryBadge({ item }: { item: any }) {
  const s = item.battery_status;
  return <Badge text={s === "逾期" ? "充放電逾期 " + shortDate(item.battery_next) : s === "即將到期" ? "待充放電 " + shortDate(item.battery_next) : "未充放電過"} tone={s === "逾期" ? "red" : "yellow"} />;
}

/** 一次標註多項電子類資材有沒有電池；沒選的先跳過。 */
function MarkBattery({ items, onClose, onDone }: { items: any[]; onClose: () => void; onDone: () => void }) {
  const { busy, run } = useAction();
  const [marks, setMarks] = useState<Record<string, string>>({});
  const n = Object.keys(marks).length;
  const save = async () => {
    const r = await run(() => call("inventory.markBattery", { marks: Object.entries(marks).map(([id, battery]) => ({ id, battery })) }), "已標註 " + n + " 項");
    if (r) onDone();
  };
  return (
    <Modal wide title="標註有沒有電池" onClose={onClose}>
      <p className="muted small">含內建電池與充電電池。標「有」的每月要充放電一次。不確定的可以先不選，之後再標。</p>
      {items.map(i => (
        <div key={i.id} className="battery-row" role="radiogroup" aria-label={i.name + " 有沒有電池"}>
          <span><b>{i.name}</b><small className="muted block">{[i.code, i.category, i.spec].filter(Boolean).join("・")}</small></span>
          {["有", "無"].map(v => <label key={v}><input type="radio" name={"bat-" + i.id} checked={marks[i.id] === v} onChange={() => setMarks({ ...marks, [i.id]: v })} /> {v}</label>)}
        </div>
      ))}
      <div className="modal-foot"><button className="btn" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={busy || !n} onClick={save}>{busy ? "儲存中…" : "儲存 " + n + " 項"}</button></div>
    </Modal>
  );
}

/** 待充放電清單：勾選後一次登記；下次期限是下個月同一天。 */
function ChargeList({ items, onMaint, onDone }: { items: any; onMaint: (i: any) => void; onDone: () => void }) {
  const lk = useLookups();
  const { busy, run } = useAction();
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [date, setDate] = useState(todayIso());
  const all: any[] = (items.data || []).filter((i: any) => i.battery_status);
  const due = all.filter(batteryIsDue).sort((a, b) => String(a.battery_next || "").localeCompare(String(b.battery_next || "")));
  const ids = due.filter(i => picked[i.id]).map(i => i.id);
  const save = async () => {
    const r = await run(() => call<any>("maintenance.chargeMany", { ids, maint_date: date }), "已登記充放電");
    if (!r) return;
    if (r.onLoan.length) alert("這幾台借出中，沒有登記，歸還後請補做：" + r.onLoan.join("、"));
    setPicked({}); onDone();
  };
  return <>
    <h3>每月充放電 <span className="muted small">有電池的共 {all.length} 項，其中 {due.length} 項要處理</span></h3>
    {due.length > 0 && <div className="toolbar">
      <button className="btn small" onClick={() => setPicked(ids.length === due.length ? {} : Object.fromEntries(due.map(i => [i.id, true])))}>{ids.length === due.length ? "全不選" : "全選"}</button>
      <label className="small">充放電日期 <input type="date" value={date} max={todayIso()} onChange={e => setDate(e.target.value)} /></label>
      <button className="btn primary small" disabled={busy || !ids.length || !date} onClick={save}>{busy ? "登記中…" : "登記 " + ids.length + " 項已充放電"}</button>
    </div>}
    <Table rows={due} onRow={onMaint} empty={all.length ? "有電池的資材這個月都充放電過了。" : "目前沒有標註「有電池」的資材。"} columns={[
      { key: "c", label: "", render: i => <input type="checkbox" checked={!!picked[i.id]} onClick={e => e.stopPropagation()} onChange={e => setPicked({ ...picked, [i.id]: e.target.checked })} aria-label={"勾選 " + i.name} /> },
      { key: "n", label: "資材", render: i => <><b>{i.name}</b><small className="muted block">{[i.code, i.location, i.battery_due_tags.join("、")].filter(Boolean).join("・")}</small></> },
      { key: "s", label: "狀態", render: i => <BatteryBadge item={i} /> },
      { key: "l", label: "上次充放電", hideSm: true, render: i => i.battery_last ? shortDate(i.battery_last) : "—" },
      { key: "k", label: "保管人", hideSm: true, render: i => i.manager_account ? lk.nameOf(i.manager_account) : <span className="muted">未指定</span> },
    ]} />
  </>;
}

/** 單一資材的保養紀錄：上面是保養設定與下次保養日，下面是歷次紀錄；可登記新的一筆。 */
function Maintenance({ item, opts, onClose, onChanged }: { item: any; opts: any; onClose: () => void; onChanged: () => void }) {
  const lk = useLookups();
  const logs = useLoad<any[]>("maintenance.list", { inventory_id: item.id });
  const units = useLoad<any[]>(item.track_mode === "逐台" ? "inventory.units" : null, { inventory_id: item.id });
  const [editing, setEditing] = useState<any | null | undefined>(undefined);
  // 新增紀錄的預填：一般保養或充放電
  const [charging, setCharging] = useState(false);
  const preset = charging ? { kind: "充放電", content: "每月充放電" } : { kind: "定期保養", content: item.maintenance_note || null };
  const add = (charge: boolean) => { setCharging(charge); setEditing(null); };
  const { busy, run } = useAction();
  const cycle = Number(item.maintenance_cycle_days) || 0;
  const save = async (v: any) => {
    const r = await run(() => editing
      ? call("maintenance.update", { id: editing.id, expectedUpdatedAt: editing.updated_at, patch: v })
      // 新增時表單預填的類型與保養項目沒改不會送出，這裡補上
      : call("maintenance.add", { record: Object.assign({ inventory_id: item.id, ...preset }, v) }), "已儲存保養紀錄");
    if (r) { setEditing(undefined); onChanged(); logs.reload(); units.reload(); }
  };
  const remove = async () => {
    if (!editing || !confirm("確定刪除這筆保養紀錄？")) return;
    const r = await run(() => call("maintenance.delete", { id: editing.id, expectedUpdatedAt: editing.updated_at }), "已刪除");
    if (r) { setEditing(undefined); onChanged(); logs.reload(); }
  };
  const unitOpts: [string, string][] = (units.data || []).filter(u => u.status !== "報廢").map(u => [u.id, u.asset_tag + (u.status !== "可用" ? "（" + u.status + "）" : "")]);
  const fields: Field[] = [
    { name: "maint_date", label: "保養日期（空白是今天）", type: "date" },
    { name: "kind", label: "類型", type: "select", options: opts.maintKinds, required: true },
    ...(!editing && unitOpts.length ? [{ name: "unit_ids", label: "哪幾台（不選＝整項）", type: "multi", options: unitOpts, full: true, hint: "結果選「需維修」會把這幾台改成維修中；「正常／已修復」會把維修中的改回可用" } as Field] : []),
    { name: "content", label: "保養內容", type: "textarea", required: true },
    { name: "result", label: "結果", type: "select", options: opts.maintResults },
    { name: "performer_account", label: "執行人（空白是自己）", type: "person" },
    { name: "vendor", label: "送修／保養廠商" },
    { name: "cost", label: "費用", type: "number" },
    { name: "next_due_date", label: charging && !editing ? "下次充放電日（空白是下個月同一天）" : "下次保養日" + (cycle ? "（空白依週期 " + cycle + " 天推算）" : ""), type: "date" },
    { name: "note", label: "備註", type: "textarea" },
  ];
  return (
    <Modal wide title={"保養紀錄：" + item.name + (item.code ? "（" + item.code + "）" : "")} onClose={onClose}>
      <div className="card">
        {item.needs_maintenance
          ? <p className="small">保養週期：{cycle ? "每 " + cycle + " 天" : "未設定"}{"　"}上次保養：{item.last_maint_date ? shortDate(item.last_maint_date) : "—"}
            {"　"}下次保養：{item.next_maint_date ? shortDate(item.next_maint_date) : "—"}{"　"}{item.maint_status && item.maint_status !== "正常" && <MaintBadge item={item} />}
            {item.maintenance_note && <span className="muted block">保養項目：{item.maintenance_note}</span>}</p>
          : <p className="small muted">這項沒有勾「需要定期保養」，不會提醒；維修或檢查還是可以記在這裡。要定期保養請到「編輯」勾選並設定週期。</p>}
        {item.battery_status && <p className="small">電池：每月充放電{"　"}上次：{item.battery_last ? shortDate(item.battery_last) : "—"}{"　"}期限：{item.battery_next ? shortDate(item.battery_next) : "—"}{"　"}{batteryIsDue(item) && <BatteryBadge item={item} />}
          {item.battery_due_tags.length > 0 && <span className="muted block">要處理的台：{item.battery_due_tags.join("、")}</span>}</p>}
      </div>
      <div className="page-actions">{item.battery_status && <button className="btn small primary" onClick={() => add(true)}>＋ 登記充放電</button>}
        <button className={"btn small" + (item.battery_status ? "" : " primary")} onClick={() => add(false)}>＋ 登記保養</button></div>
      <Loading error={logs.error} loading={logs.loading && !logs.data} />
      {logs.data && <Table rows={logs.data} onRow={l => setEditing(l)} empty="還沒有保養紀錄。" columns={[
        { key: "d", label: "日期", render: l => shortDate(l.maint_date) },
        { key: "k", label: "類型", render: l => <><b>{l.kind}</b>{l.unit_tags.length > 0 && <small className="muted block">{l.unit_tags.join("、")}</small>}</> },
        { key: "c", label: "內容", render: l => <>{l.content}{l.vendor && <small className="muted block">{l.vendor}</small>}</> },
        { key: "r", label: "結果", render: l => l.result ? <Badge text={l.result} tone={l.result === "需維修" || l.result === "已報廢" ? "red" : "green"} /> : "—" },
        { key: "p", label: "執行人", hideSm: true, render: l => l.performer_account ? lk.nameOf(l.performer_account) : "—" },
        { key: "m", label: "費用", num: true, hideSm: true, render: l => l.cost != null ? Number(l.cost).toLocaleString() : "—" },
      ]} />}
      {editing !== undefined && <Modal title={editing ? "保養紀錄 " + shortDate(editing.maint_date) : charging ? "登記充放電" : "登記保養"} onClose={() => setEditing(undefined)}>
        <RecordForm busy={busy} initial={editing || preset} onCancel={() => setEditing(undefined)} onSubmit={save} fields={fields}
          extra={editing && <button type="button" className="btn danger-link" onClick={remove}>刪除這筆</button>} />
      </Modal>}
    </Modal>
  );
}

/** 保養檔：上面列待保養的資材，下面是全部保養紀錄。 */
function MaintLog({ items, onMaint }: { items: any; onMaint: (i: any) => void }) {
  const lk = useLookups();
  const logs = useLoad<any[]>("maintenance.list");
  const [q, setQ] = useState("");
  const [kind, setKind] = useState("");
  const all: any[] = items.data || [];
  const due = all.filter(i => i.maint_status && i.maint_status !== "正常")
    .sort((a, b) => String(a.next_maint_date || "").localeCompare(String(b.next_maint_date || "")));
  const tracked = all.filter(i => i.needs_maintenance).length;
  const rows = (logs.data || []).filter(l => (!kind || l.kind === kind) &&
    (!q || [l.item_name, l.item_code, l.content, l.vendor, l.unit_tags.join(" ")].some(v => String(v || "").toLowerCase().includes(q.toLowerCase()))));
  const byId: Record<string, any> = Object.fromEntries(all.map(i => [i.id, i]));
  return <>
    <ChargeList items={items} onMaint={onMaint} onDone={() => { items.reload(); logs.reload(); }} />
    <h3>待保養 <span className="muted small">需定期保養的共 {tracked} 項，其中 {due.length} 項要處理</span></h3>
    <Table rows={due} onRow={onMaint} empty={tracked ? "需定期保養的資材都還沒到期。" : "目前沒有需定期保養的資材。在資材的「編輯」勾選「需要定期保養」並設定週期，就會出現在這裡。"} columns={[
      { key: "n", label: "資材", render: i => <><b>{i.name}</b><small className="muted block">{[i.code, i.maintenance_note].filter(Boolean).join("・")}</small></> },
      { key: "s", label: "狀態", render: i => <MaintBadge item={i} /> },
      { key: "l", label: "上次保養", render: i => i.last_maint_date ? shortDate(i.last_maint_date) : "—" },
      { key: "k", label: "保管人", hideSm: true, render: i => i.manager_account ? lk.nameOf(i.manager_account) : <span className="muted">未指定</span> },
      { key: "x", label: "", render: i => <button className="btn small primary" onClick={e => { e.stopPropagation(); onMaint(i); }}>登記保養</button> },
    ]} />
    <h3>保養紀錄</h3>
    <div className="toolbar">
      <select value={kind} onChange={e => setKind(e.target.value)} aria-label="類型"><option value="">全部類型</option>
        {["定期保養", "充放電", "檢查", "清潔", "校正", "維修"].map(k => <option key={k}>{k}</option>)}</select>
      <input type="search" placeholder="搜尋資材、編號、內容、廠商" value={q} onChange={e => setQ(e.target.value)} />
      <span className="muted small">{rows.length} 筆</span>
    </div>
    <Loading error={logs.error} loading={logs.loading && !logs.data} />
    {logs.data && <Table rows={rows} onRow={l => byId[l.inventory_id] && onMaint(byId[l.inventory_id])} empty="還沒有保養紀錄。" columns={[
      { key: "d", label: "日期", render: l => shortDate(l.maint_date) },
      { key: "i", label: "資材", render: l => <><b>{l.item_name}</b><small className="muted block">{[l.item_code, l.unit_tags.join("、")].filter(Boolean).join("・")}</small></> },
      { key: "k", label: "類型", render: l => l.kind },
      { key: "c", label: "內容", render: l => <>{l.content}{l.vendor && <small className="muted block">{l.vendor}</small>}</> },
      { key: "r", label: "結果", render: l => l.result ? <Badge text={l.result} tone={l.result === "需維修" || l.result === "已報廢" ? "red" : "green"} /> : "—" },
      { key: "p", label: "執行人", hideSm: true, render: l => l.performer_account ? lk.nameOf(l.performer_account) : "—" },
      { key: "m", label: "費用", num: true, hideSm: true, render: l => l.cost != null ? Number(l.cost).toLocaleString() : "—" },
    ]} />}
  </>;
}

type NewItem = { _k: string; name?: string; kind?: string; track_mode?: string; category?: string | null; battery?: string | null; spec?: string; quantity?: number | null; unit?: string; location?: string; manager_account?: string | null; note?: string };

/** 表格一次新增多項資材。逐台管理的先以整批建立，再轉成逐台（系統依數量建立單台資料）。 */
function BatchAdd({ opts, onClose, onDone, onSingle }: { opts: any; onClose: () => void; onDone: () => void; onSingle: () => void }) {
  const toast = useToast();
  const { busy, run } = useAction();
  const blank = (last?: NewItem): NewItem => ({ _k: rowKey(), kind: last?.kind || "資產", track_mode: last?.track_mode || "整批", category: last?.category || null, unit: last?.unit || "", location: last?.location || "", manager_account: last?.manager_account || null, quantity: null });
  const [rows, setRows] = useState<NewItem[]>(() => [blank()]);
  const isElectronic = (r: NewItem) => r.kind !== "耗材" && (opts.electronicCategories as string[] || []).includes(r.category || "");
  const cols: GridCol<NewItem>[] = [
    { key: "name", label: "名稱", required: true, width: "11rem", cell: (r, set) => <input value={r.name || ""} onChange={e => set({ name: e.target.value })} aria-label="名稱" /> },
    { key: "kind", label: "大項", width: "6rem", cell: (r, set) => <select value={r.kind} onChange={e => set({ kind: e.target.value })} aria-label="大項">{(opts.kinds as string[]).map(k => <option key={k}>{k}</option>)}</select> },
    { key: "mode", label: "管理方式", width: "6rem", cell: (r, set) => r.kind === "耗材" ? <span className="muted small">庫存</span>
      : <select value={r.track_mode} onChange={e => set({ track_mode: e.target.value })} aria-label="管理方式">{(opts.modes as string[]).map(k => <option key={k}>{k}</option>)}</select> },
    { key: "category", label: "中項", required: true, width: "10rem", cell: (r, set) => <select value={r.category || ""} onChange={e => set({ category: e.target.value || null })} aria-label="中項">
        <option value="">請選擇</option>{(opts.categories as string[]).map(c => <option key={c}>{c}</option>)}</select> },
    { key: "battery", label: "電池", width: "5.5rem", cell: (r, set) => r.kind === "耗材" ? <span className="muted small">—</span>
      : <select value={r.battery || ""} onChange={e => set({ battery: e.target.value || null })} aria-label="電池"><option value="">{isElectronic(r) ? "請選" : "—"}</option><option>有</option><option>無</option></select> },
    { key: "spec", label: "規格／型號", width: "9rem", cell: (r, set) => <input value={r.spec || ""} onChange={e => set({ spec: e.target.value })} aria-label="規格" /> },
    { key: "qty", label: "數量", num: true, width: "5rem", cell: (r, set) => <input type="number" min="0" inputMode="numeric" value={r.quantity ?? ""} onChange={e => set({ quantity: e.target.value === "" ? null : Number(e.target.value) })} aria-label="數量" /> },
    { key: "unit", label: "單位", width: "4.5rem", cell: (r, set) => <input value={r.unit || ""} onChange={e => set({ unit: e.target.value })} aria-label="單位" placeholder="台" /> },
    { key: "loc", label: "放置地點", width: "8rem", cell: (r, set) => <input value={r.location || ""} onChange={e => set({ location: e.target.value })} aria-label="放置地點" /> },
    { key: "mgr", label: "保管人", width: "8rem", cell: (r, set) => <FieldInput f={{ name: "manager_account", label: "保管人", type: "person" }} value={r.manager_account} onChange={v => set({ manager_account: v })} /> },
    { key: "note", label: "備註", width: "8rem", cell: (r, set) => <input value={r.note || ""} onChange={e => set({ note: e.target.value })} aria-label="備註" /> },
  ];
  const save = async () => {
    const bad = rows.findIndex(r => !String(r.name || "").trim() || !r.category);
    if (bad >= 0) { toast("第 " + (bad + 1) + " 列：請填名稱、選中項", "err"); return; }
    const noBattery = rows.findIndex(r => isElectronic(r) && !r.battery);
    if (noBattery >= 0) { toast("第 " + (noBattery + 1) + " 列是電子類，請選有沒有電池", "err"); return; }
    const records = rows.map(({ _k, ...r }) => {
      const rec: any = { ...r, track_mode: "整批" };
      if (r.kind === "耗材") delete rec.battery;
      Object.keys(rec).forEach(k => { if (rec[k] === "" || rec[k] === null || rec[k] === undefined) delete rec[k]; });
      return rec;
    });
    const ok = await run(async () => {
      const made = await call<any[]>("inventory.createMany", { records });
      // 逐台的轉換（依數量建立單台）
      for (let i = 0; i < made.length; i++) {
        if (rows[i].kind !== "耗材" && rows[i].track_mode === "逐台") {
          await call("inventory.setMode", { id: made[i].id, expectedUpdatedAt: made[i].updated_at, kind: "資產", track_mode: "逐台" });
        }
      }
      return made;
    }, "已新增 " + rows.length + " 項資材");
    if (ok) onDone();
  };
  return (
    <Modal wide="x" title="新增資材（表格）" onClose={onClose}>
      <GridEditor rows={rows} onChange={setRows} cols={cols} newRow={blank}
        footer={<button type="button" className="linkish" style={{ color: "var(--brand-2)" }} onClick={onSingle}>要上傳照片或設定保養週期？改用單筆表單</button>} />
      <p className="muted small">逐台：每台有財產編號（筆電、攝影機），會依數量建立單台資料；整批：只記數量（延長線、對講機）；耗材的數量是期初庫存。同名的資材會擋下，整批都不會寫入。</p>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" disabled={busy} onClick={save}>{busy ? "新增中…" : "新增 " + rows.length + " 項"}</button>
      </div>
    </Modal>
  );
}

type BorrowRow = { _k: string; inventory_id?: string | null; quantity?: number | null; unit_ids?: string[]; note?: string };

/** 表格一次借多項：借用人、專案、日期整張共用，每列一項資材；逐台的勾要借哪幾台。 */
function BatchBorrow({ items, onClose, onDone }: { items: any[]; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const { busy, run } = useAction();
  const lendable = items.filter(i => i.kind !== "耗材" && i.available > 0);
  const byId = Object.fromEntries(items.map(i => [i.id, i]));
  const [head, setHead] = useState<any>({ borrower_account: null, project_id: null, loan_date: todayIso(), due_date: "", note: "" });
  const [rows, setRows] = useState<BorrowRow[]>(() => [{ _k: rowKey(), quantity: 1 }]);
  const [units, setUnits] = useState<Record<string, any[]>>({});
  useEffect(() => {
    rows.forEach(r => {
      const it = r.inventory_id && byId[r.inventory_id];
      if (!it || it.track_mode !== "逐台" || units[it.id]) return;
      setUnits(u => ({ ...u, [it.id]: [] }));
      call<any[]>("inventory.units", { inventory_id: it.id }).then(list => setUnits(u => ({ ...u, [it.id]: list.filter(x => x.status === "可用") })));
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rows]);
  const cols: GridCol<BorrowRow>[] = [
    { key: "item", label: "資材", required: true, width: "16rem", cell: (r, set) => <select value={r.inventory_id || ""} onChange={e => set({ inventory_id: e.target.value || null, unit_ids: [], quantity: 1 })} aria-label="資材">
        <option value="">請選擇</option>
        {lendable.map(i => <option key={i.id} value={i.id}>{i.name}{i.code ? "（" + i.code + "）" : ""}・可借 {i.available} {i.unit || ""}</option>)}
      </select> },
    { key: "qty", label: "數量／哪幾台", width: "16rem", cell: (r, set) => {
      const it = r.inventory_id && byId[r.inventory_id];
      if (!it) return <span className="muted small">先選資材</span>;
      if (it.track_mode !== "逐台") return <input type="number" min="1" max={it.available} inputMode="numeric" value={r.quantity ?? ""} onChange={e => set({ quantity: e.target.value === "" ? null : Number(e.target.value) })} aria-label="數量" />;
      const list = units[it.id] || [];
      const picked = r.unit_ids || [];
      return <div className="unit-picks">{list.length ? list.map(u => (
        <label key={u.id}><input type="checkbox" checked={picked.includes(u.id)} onChange={e => set({ unit_ids: e.target.checked ? [...picked, u.id] : picked.filter(x => x !== u.id) })} />{u.asset_tag}</label>
      )) : <span className="muted small">載入中…</span>}</div>;
    } },
    { key: "note", label: "備註", cell: (r, set) => <input value={r.note || ""} onChange={e => set({ note: e.target.value })} aria-label="備註" /> },
  ];
  const save = async () => {
    const bad = rows.findIndex(r => { const it = r.inventory_id && byId[r.inventory_id]; return !it || (it.track_mode === "逐台" ? !(r.unit_ids || []).length : !(Number(r.quantity) > 0)); });
    if (bad >= 0) { toast("第 " + (bad + 1) + " 列：請選資材，並填數量或勾選哪幾台", "err"); return; }
    const header: any = {};
    Object.keys(head).forEach(k => { if (head[k]) header[k] = head[k]; });
    const lines = rows.map(r => {
      const it = byId[r.inventory_id!];
      return it.track_mode === "逐台" ? { inventory_id: it.id, unit_ids: r.unit_ids, ...(r.note ? { note: r.note } : {}) } : { inventory_id: it.id, quantity: r.quantity, ...(r.note ? { note: r.note } : {}) };
    });
    const ok = await run(() => call("loan.borrowMany", { header, lines }), "已登記借用 " + rows.length + " 項");
    if (ok) onDone();
  };
  return (
    <Modal wide="x" title="借用登記（表格）" onClose={onClose}>
      <div className="form-head">
        <label>借用人（空白是自己）<FieldInput f={{ name: "borrower_account", label: "借用人", type: "person" }} value={head.borrower_account} onChange={v => setHead((h: any) => ({ ...h, borrower_account: v }))} /></label>
        <label>用在哪個專案<FieldInput f={{ name: "project_id", label: "專案", type: "project" }} value={head.project_id} onChange={v => setHead((h: any) => ({ ...h, project_id: v }))} /></label>
        <label>借出日<input type="date" value={head.loan_date} onChange={e => setHead((h: any) => ({ ...h, loan_date: e.target.value }))} /></label>
        <label>預計歸還日<input type="date" min={todayIso()} value={head.due_date} onChange={e => setHead((h: any) => ({ ...h, due_date: e.target.value }))} /></label>
        <label>備註（整張）<input value={head.note} onChange={e => setHead((h: any) => ({ ...h, note: e.target.value }))} /></label>
      </div>
      {!lendable.length ? <p className="muted">目前沒有可借的資材。</p> : <GridEditor rows={rows} onChange={setRows} cols={cols} newRow={() => ({ _k: rowKey(), quantity: 1 })} />}
      <p className="muted small">同一項分在兩列，加起來也不能超過可借數量；有一列不行，整張都不會登記。耗材不用借，請到資材總檔按「領用」。</p>
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onClose}>取消</button>
        <button type="button" className="btn primary" disabled={busy || !lendable.length} onClick={save}>{busy ? "登記中…" : "登記借用 " + rows.length + " 項"}</button>
      </div>
    </Modal>
  );
}
