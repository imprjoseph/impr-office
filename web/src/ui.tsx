/**
 * 共用元件：資料表、表單、對話框、提示、選單資料（人員、專案、客戶、供應商）。
 * 各頁只描述欄位，增刪改查的畫面行為都在這裡，整個系統的操作方式才會一致。
 */
import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { call, ApiError, localAuth, tokenAccount, Me } from "./api";
import { readXlsx, SheetRows } from "./xlsx";

// ---------- 格式 ----------
export const money = (n: unknown) => (n === null || n === undefined || n === "" ? "—" : Number(n).toLocaleString("zh-TW", { maximumFractionDigits: 0 }));
export const pct = (n: unknown) => (n === null || n === undefined || n === "" ? "—" : Math.round(Number(n) * 1000) / 10 + "%");
export const shortDate = (d?: string | null) => (d ? d.slice(5).replace("-", "/") : "—");
export const todayIso = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);

// ---------- 讀取資料 ----------
// 同一次開啟網頁內，各列表最後一次載入的結果：回到看過的頁面先顯示上次的資料，背景再更新，不用從空白等起。
// 只放在記憶體（關掉分頁就清掉），帳密不暫存。
const loadMemo = new Map<string, unknown>();
// 剛從 session.boot 拿到的資料：畫面第一次載入時直接用，不再打一次 API
const freshUntil = new Map<string, number>();
// 已經送出、還沒回來的請求：滑過專案就先開始載入，點進去時接著等同一個請求，不重送
const inflight = new Map<string, Promise<unknown>>();
// 固定選項（階段、類型、預算科目）：使用中不會變，拿過一次就不再重抓
const STATIC_ACTIONS = new Set(["project.options", "project.types", "budget.categories", "expense.options", "meeting.types"]);

/**
 * 下次開站先顯示上次的畫面：首頁、專案列表、最近開過的專案、固定選項存在這台裝置（localStorage），
 * 開站時立刻顯示，同時向後端重抓，回來後換成最新的。
 * - 和帳號綁在一起：換帳號、登出、帳號停用都會整包作廢；憑證到期後要同一個人重新登入成功才會再顯示。
 * - 最多保留 72 小時（跨週末後的早上仍可先顯示）；帳密類資料（credential.*）不在名單內，永遠不存。
 */
const STORE_KEY = "impr_office_snapshot_v1";
const STORE_MAX_AGE = 72 * 3600e3;
const STORE_MAX_CHARS = 1500000;
const STORE_MAX_PROJECTS = 8;
const persistable = (memoKey: string) => /^(session\.boot|dashboard\.me|project\.list|project\.get|survey\.get|attendance\.page)\|/.test(memoKey) || STATIC_ACTIONS.has(memoKey.split("|")[0]);
const tokenTag = tokenAccount;
let storeTimer: number | undefined;
let storeOrder: string[] = [];

function readStore(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return {};
    const s = JSON.parse(raw);
    if (!s || s.tag !== tokenTag() || !s.tag || Date.now() - s.at > STORE_MAX_AGE) { localStorage.removeItem(STORE_KEY); return {}; }
    storeOrder = Array.isArray(s.order) ? s.order : [];
    return s.entries || {};
  } catch { return {}; }
}

function saveStoreSoon() {
  window.clearTimeout(storeTimer);
  storeTimer = window.setTimeout(() => {
    const tag = tokenTag();
    if (!tag) return;
    // 專案只留最近開的幾個
    const projects = storeOrder.filter(k => k.startsWith("project.get|") || k.startsWith("survey.get|"));
    const drop = new Set(projects.slice(0, Math.max(0, projects.length - STORE_MAX_PROJECTS)));
    storeOrder = storeOrder.filter(k => !drop.has(k) && loadMemo.has(k));
    const entries: Record<string, unknown> = {};
    storeOrder.forEach(k => { entries[k] = loadMemo.get(k); });
    try {
      const json = JSON.stringify({ tag, at: Date.now(), order: storeOrder, entries });
      if (json.length > STORE_MAX_CHARS) { localStorage.removeItem(STORE_KEY); return; }
      localStorage.setItem(STORE_KEY, json);
    } catch { /* 空間不足或無痕模式：只是下次不能先顯示 */ }
  }, 800);
}

function remember(memoKey: string, data: unknown) {
  loadMemo.set(memoKey, data);
  if (!persistable(memoKey)) return;
  storeOrder = storeOrder.filter(k => k !== memoKey).concat(memoKey);
  saveStoreSoon();
}

/** 開站時把上次存的畫面資料放回記憶體。回傳上次的 session.boot（沒有就是 null）。 */
export function restoreSnapshot<T>(): T | null {
  const entries = readStore();
  Object.keys(entries).forEach(k => loadMemo.set(k, entries[k]));
  return (entries["session.boot|{}"] as T) || null;
}

/** 這台裝置有沒有這個帳號上次的畫面（登入前先看，決定登入時要不要順便帶開站資料）。 */
export function hasSnapshot(account: string): boolean {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) || "null");
    return !!s && s.tag === account.trim().toLowerCase() && Date.now() - s.at <= STORE_MAX_AGE && !!s.entries["session.boot|{}"];
  } catch { return false; }
}

export function forgetSnapshot() {
  window.clearTimeout(storeTimer);
  storeOrder = [];
  try { localStorage.removeItem(STORE_KEY); } catch { /* 無痕模式 */ }
}

/** 把已經拿到的資料先放進暫存，對應頁面第一次載入時就不必再呼叫。 */
export function primeLoad(action: string, payload: Record<string, unknown> | undefined, data: unknown) {
  const memoKey = action + "|" + JSON.stringify(payload || {});
  remember(memoKey, data);
  freshUntil.set(memoKey, Date.now() + 10000);
}

// 開站請求（session.boot）還在路上時，它會帶回的那幾頁先顯示上次的資料，等它回來再換，不重複呼叫
let bootWait: { promise: Promise<unknown>; keys: Set<string> } | null = null;
// 先顯示上次畫面時，頁面會比外框早一步開始載入；先說好「開站請求馬上要送」，頁面才會等它、不自己再打一次
let bootSoon: (() => void) | null = null;
export function expectBoot(keys: string[]) {
  bootWait = { promise: new Promise<void>(done => { bootSoon = done; }), keys: new Set(keys.filter(Boolean)) };
}
export function waitForBoot(promise: Promise<unknown>, keys: string[]) {
  const soon = bootSoon;
  bootSoon = null;
  const mine = { promise: promise.catch(() => undefined), keys: new Set(keys.filter(Boolean)) };
  bootWait = mine;
  mine.promise.then(() => { if (soon) soon(); if (bootWait === mine) bootWait = null; });
}

/** 背景預抓回來的資料：這段時間內使用者已經打開過（或正在載入）的頁面不覆蓋，免得蓋掉剛存的內容。 */
export function seedLoad(action: string, payload: Record<string, unknown>, data: unknown) {
  const memoKey = action + "|" + JSON.stringify(payload);
  if (loadMemo.has(memoKey) || inflight.has(memoKey)) return;
  loadMemo.set(memoKey, data);
  freshUntil.set(memoKey, Date.now() + 10000);
}
/** 滑到選單上就先抓；已經有上次結果的不抓（點進去會先顯示、再更新）。 */
export function preloadOnce(action: string, payload?: Record<string, unknown>) {
  if (!loadMemo.has(action + "|" + JSON.stringify(payload || {}))) preload(action, payload);
}

/** 預先載入（例如滑鼠移到專案上）：點進去時直接用這個請求的結果。 */
export function preload(action: string, payload?: Record<string, unknown>) {
  const memoKey = action + "|" + JSON.stringify(payload || {});
  if (inflight.has(memoKey) || (freshUntil.get(memoKey) || 0) > Date.now()) return;
  fetchOnce(action, payload, memoKey).then(d => { freshUntil.set(memoKey, Date.now() + 10000); return d; }).catch(() => undefined);
}

/** 有上次的結果就先給，再給最新的（給不適合用 useLoad 的地方，例如選了專案才要抓科目）。 */
export function loadThen<T>(action: string, payload: Record<string, unknown>, use: (d: T) => void) {
  const memoKey = action + "|" + JSON.stringify(payload);
  if (loadMemo.has(memoKey)) use(loadMemo.get(memoKey) as T);
  fetchOnce<T>(action, payload, memoKey).then(use).catch(() => undefined);
}

function fetchOnce<T>(action: string, payload: Record<string, unknown> | undefined, memoKey: string, reuse = true): Promise<T> {
  const running = inflight.get(memoKey);
  if (running && reuse) return running as Promise<T>;
  const p: Promise<T> = call<T>(action, payload).then(d => {
    // 較晚送出的請求已經接手時，這個舊結果不覆蓋暫存
    if (!NO_MEMO.test(action) && inflight.get(memoKey) === p) remember(memoKey, d);
    return d;
  }).finally(() => { if (inflight.get(memoKey) === p) inflight.delete(memoKey); });
  inflight.set(memoKey, p);
  return p;
}
const NO_MEMO = /^credential\./;

export function useLoad<T>(action: string | null, payload?: Record<string, unknown>, deps: unknown[] = []) {
  const key = JSON.stringify(payload || {});
  const memoKey = action + "|" + key;
  const [data, setData] = useState<T | null>(() => (action && loadMemo.has(memoKey) ? loadMemo.get(memoKey) as T : null));
  const [error, setError] = useState<string>("");
  const [loading, setLoading] = useState(false);
  // 畫面上的資料屬於哪個請求：切換分頁或月份時，新的還沒回來前 stale 為 true；晚到的舊請求不會蓋掉新的
  const wantKey = useRef(memoKey);
  wantKey.current = memoKey;
  const dataKey = useRef(memoKey);
  const show = (d: T) => { dataKey.current = memoKey; setData(d); };
  // reuse：第一次載入可以接著等「預先載入」已送出的請求；存檔後的重新載入一定重抓
  const load = useCallback(async (reuse: boolean) => {
    if (!action) return;
    if (loadMemo.has(memoKey)) show(loadMemo.get(memoKey) as T);
    setLoading(true);
    setError("");
    try {
      const d = await fetchOnce<T>(action, payload, memoKey, reuse);
      if (wantKey.current === memoKey) show(d);
    } catch (e) {
      if (wantKey.current === memoKey) setError((e as Error).message);
    } finally {
      if (wantKey.current === memoKey) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, key, ...deps]);
  const reload = useCallback(() => load(false), [load]);
  // 第一次載入：剛從 session.boot 拿到的就直接用（存檔後呼叫 reload 一定重抓）
  useEffect(() => {
    if (action && loadMemo.has(memoKey) && ((freshUntil.get(memoKey) || 0) > Date.now() || STATIC_ACTIONS.has(action))) { show(loadMemo.get(memoKey) as T); setLoading(false); setError(""); return; }
    const wait = bootWait;
    if (action && wait && wait.keys.has(memoKey)) {
      let alive = true;
      setLoading(true);
      wait.promise.then(() => {
        if (!alive) return;
        if ((freshUntil.get(memoKey) || 0) > Date.now() && loadMemo.has(memoKey)) { show(loadMemo.get(memoKey) as T); setLoading(false); }
        else load(true);
      });
      return () => { alive = false; };
    }
    load(true);
  }, [load]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 只改畫面上的資料（連同暫存），不連後端：存檔時先顯示、不必等重新載入。 */
  const mutate = useCallback((fn: (d: T) => T) => {
    setData(d => {
      if (d === null || dataKey.current !== memoKey) return d;
      const next = fn(d);
      if (action && !NO_MEMO.test(action)) remember(memoKey, next);
      return next;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [action, key]);
  return { data, error, loading, reload, setData, mutate, stale: data !== null && dataKey.current !== memoKey };
}

/**
 * 列表的「先顯示、背景存檔」：按下儲存就關掉表單、列表立刻改好，請求在背景送出。
 * - 成功：用後端回傳的那筆取代畫面上的暫時資料；全部送完後再安靜重新載入一次，補上後端才算得出的欄位（不顯示載入中）。
 * - 失敗：列表還原、跳出原因，並把剛填的內容交回 onFail，讓頁面重新打開表單，不必重打。
 * - 還沒存完的列標成「儲存中」，點了不會打開（避免拿舊版本去改而衝突）；此時關閉網頁會先詢問。
 */
export function useListSave(list: { mutate: (fn: (d: any[]) => any[]) => void; reload: () => Promise<void> | void }) {
  const toast = useToast();
  const [pending, setPending] = useState(0);
  const pendingRef = useRef(0);
  const reloadAfter = useRef(false);
  const listRef = useRef(list);
  listRef.current = list;

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (pendingRef.current > 0) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const track = async <R,>(request: () => Promise<R>, quietReload: boolean) => {
    pendingRef.current++; setPending(pendingRef.current);
    if (quietReload) reloadAfter.current = true;
    try { return await request(); }
    finally {
      pendingRef.current--; setPending(pendingRef.current);
      if (pendingRef.current === 0 && reloadAfter.current) { reloadAfter.current = false; listRef.current.reload(); }
    }
  };
  const fail = (e: unknown) => {
    const err = e as ApiError;
    toast(err.code === "CONFLICT_ERROR" ? "資料已被別人修改，已重新載入，請再改一次" : "沒有存成功：" + err.message, "err");
    if (err.code === "CONFLICT_ERROR") reloadAfter.current = true;
  };

  /** before：原本那筆（新增時為 null）；values：表單送出的欄位；request：真正的存檔請求，回傳存好的那筆。 */
  const save = (before: any | null, values: any, request: () => Promise<any>,
    opts: { ok?: string; quietReload?: boolean; onSaved?: (rec: any) => void; onFail?: (values: any) => void } = {}) => {
    const tempId = before ? before.id : "tmp_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6);
    const { mutate } = listRef.current;
    mutate(rows => before
      ? rows.map(r => (r.id === before.id ? { ...r, ...values, _pending: true } : r))
      : [{ ...values, id: tempId, _pending: true }, ...rows]);
    return track(request, opts.quietReload !== false).then(rec => {
      const saved = rec && typeof rec === "object" && rec.id ? rec : null;
      listRef.current.mutate(rows => {
        const has = rows.some(r => r.id === tempId);
        if (!saved) return rows.map(r => (r.id === tempId ? { ...r, _pending: false } : r));
        if (has) return rows.map(r => (r.id === tempId ? { ...r, ...saved, _pending: false } : r));
        return before ? rows : [saved, ...rows]; // 修改的那筆不在目前清單（已切到別的分頁）就不要硬塞進去
      });
      if (opts.ok) toast(opts.ok);
      opts.onSaved && opts.onSaved(saved);
      return saved;
    }, e => {
      listRef.current.mutate(rows => before
        ? rows.map(r => (r.id === before.id ? before : r))
        : rows.filter(r => r.id !== tempId));
      fail(e);
      opts.onFail && opts.onFail(values);
      return undefined;
    });
  };

  const remove = (before: any, request: () => Promise<unknown>, opts: { ok?: string; onDone?: () => void } = {}) => {
    listRef.current.mutate(rows => rows.filter(r => r.id !== before.id));
    return track(request, false).then(() => {
      if (opts.ok) toast(opts.ok);
      opts.onDone && opts.onDone();
    }, e => {
      listRef.current.mutate(rows => (rows.some(r => r.id === before.id) ? rows : [before, ...rows]));
      fail(e);
    });
  };

  /** 給 Table 的 onRow 包一層：儲存中的列先不打開。 */
  const guard = <A,>(fn?: (r: A) => void) => (fn ? (r: any) => { if (r && r._pending) toast("這筆還在儲存，請稍候"); else fn(r); } : undefined);

  return { save, remove, guard, pending };
}

/** 背景存檔的進度提示，放在列表上方工具列。 */
export function SavingBadge({ pending }: { pending: number }) {
  return pending > 0 ? <span className="muted small save-state">儲存中…</span> : null;
}

/** 登出或換帳號時清掉暫存，下一個人不會看到上一個人的資料。 */
export function clearLoadMemo(keepSnapshot = false) {
  loadMemo.clear(); freshUntil.clear(); inflight.clear();
  if (keepSnapshot) { window.clearTimeout(storeTimer); storeOrder = []; } else forgetSnapshot();
}

// ---------- 登入者與選單資料 ----------
interface Lookups {
  me: Me;
  people: any[];
  projects: any[];
  clients: any[];
  suppliers: any[];
  nameOf: (account?: string | null) => string;
  projectName: (id?: string | null) => string;
  refresh: (which?: string[]) => Promise<void>;
  can: (...roles: string[]) => boolean;
}
const LookupContext = createContext<Lookups | null>(null);
export const useLookups = () => useContext(LookupContext)!;

export function LookupProvider({ me, initial, children }: { me: Me; initial?: Record<string, any[]> | null; children: ReactNode }) {
  const internal = me.role !== "dispatch";
  const [state, setState] = useState(() => ({ people: [] as any[], projects: [] as any[], clients: [] as any[], suppliers: [] as any[], ...(initial || {}) }));
  // 主管與管理者每次開啟系統，在背景從帳號中心同步一次人員（不擋畫面）；同步完再更新人員名單。
  // 帳號已經併進公司資料庫時不用：帳號一有增修，後端當下就更新人員。
  useEffect(() => {
    if (!internal || localAuth() || !["admin", "manager"].includes(me.role) || sessionStorage.getItem("impr_people_synced")) return;
    sessionStorage.setItem("impr_people_synced", "1");
    call("people.sync").then(() => call<any[]>("people.list")).then(people => setState(st => ({ ...st, people })))
      .catch(() => sessionStorage.removeItem("impr_people_synced"));
  }, [internal, me.role]);
  const refresh = useCallback(async (which = ["people", "projects", "clients", "suppliers"]) => {
    if (!internal) return;
    const actions: Record<string, string> = { people: "people.list", projects: "project.list", clients: "client.list", suppliers: "supplier.list" };
    const results = await Promise.all(which.map(w => call<any[]>(actions[w]).catch(() => [])));
    setState(s => Object.assign({}, s, Object.fromEntries(which.map((w, i) => [w, results[i]]))));
  }, [internal, me.role]);
  // session.boot 已經帶來就不再各打一次
  useEffect(() => { if (!initial) refresh(); }, [refresh]); // eslint-disable-line react-hooks/exhaustive-deps
  // 先顯示的是上次的選單資料：開站請求回來後換成最新的
  const firstInitial = useRef(initial);
  useEffect(() => {
    if (initial && initial !== firstInitial.current) setState(st => ({ ...st, ...initial }));
  }, [initial]);
  const value = useMemo<Lookups>(() => ({
    me, ...state, refresh,
    nameOf: a => (a ? (state.people.find(p => p.account === a)?.name || a) : "—"),
    projectName: id => (id ? (state.projects.find(p => p.id === id)?.name || "（已刪除的專案）") : "—"),
    can: (...roles) => roles.includes(me.role),
  }), [me, state, refresh]);
  return <LookupContext.Provider value={value}>{children}</LookupContext.Provider>;
}

// ---------- 提示 ----------
const ToastContext = createContext<(msg: string, kind?: "ok" | "err") => void>(() => {});
export const useToast = () => useContext(ToastContext);
export function ToastProvider({ children }: { children: ReactNode }) {
  const [msg, setMsg] = useState<{ text: string; kind: string } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const show = useCallback((text: string, kind: "ok" | "err" = "ok") => {
    setMsg({ text, kind });
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setMsg(null), kind === "err" ? 6000 : 2600);
  }, []);
  return (
    <ToastContext.Provider value={show}>
      {children}
      {msg && <div className={"toast " + msg.kind} role="status">{msg.text}</div>}
    </ToastContext.Provider>
  );
}

/** 包住會寫入的操作：按鈕忙碌中、成功提示、失敗顯示原因。資料衝突時提示重新整理。 */
export function useAction() {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const run = useCallback(async <T,>(fn: () => Promise<T>, ok?: string): Promise<T | undefined> => {
    setBusy(true);
    try {
      const r = await fn();
      if (ok) toast(ok);
      return r;
    } catch (e) {
      const err = e as ApiError;
      toast(err.code === "CONFLICT_ERROR" ? "資料已被別人修改，請重新整理後再試" : err.message, "err");
      return undefined;
    } finally {
      setBusy(false);
    }
  }, [toast]);
  return { busy, run };
}

// ---------- 版面 ----------
export function Page({ title, actions, children, sub }: { title: string; actions?: ReactNode; children: ReactNode; sub?: string }) {
  return (
    <section className="page">
      <header className="page-head">
        <div><h1>{title}</h1>{sub && <p className="muted">{sub}</p>}</div>
        <div className="page-actions">{actions}</div>
      </header>
      {children}
    </section>
  );
}

export function Tabs({ tabs, value, onChange }: { tabs: [string, string][]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="tabs" role="tablist">
      {tabs.map(([k, label]) => (
        <button key={k} role="tab" aria-selected={value === k} className={value === k ? "tab on" : "tab"} onClick={() => onChange(k)}>{label}</button>
      ))}
    </div>
  );
}

export function Badge({ text, tone }: { text: string; tone?: string }) {
  const auto = /紅燈|已逾期|卡關|駁回|退回|已退回|rejected|lost/.test(text) ? "red"
    : /黃燈|即將到期|待|部分付款|久未更新|submitted|approved|preparing|evaluating/.test(text) ? "yellow"
    : /綠燈|已完成|核准|已付款|已確認|won|paid|正常|已歸還|active/.test(text) ? "green" : "";
  return <span className={"badge " + (tone || auto)}>{text}</span>;
}

export function Empty({ text }: { text: string }) {
  return <p className="empty">{text}</p>;
}

export function Loading({ error, loading }: { error?: string; loading?: boolean }) {
  if (error) return <p className="error">載入失敗：{error}</p>;
  if (loading) return <p className="muted">載入中…</p>;
  return null;
}

// ---------- 資料表 ----------
export interface Column<T> { key: string; label: ReactNode; render?: (row: T) => ReactNode; num?: boolean; hideSm?: boolean }
// 列資料一律當 any：後端回傳的欄位依表而異，逐表寫型別的成本大於好處。
export function Table({ rows, columns, onRow, onRowIntent, rowClass, empty }: { rows: any[]; columns: Column<any>[]; onRow?: (r: any) => void; onRowIntent?: (r: any) => void; rowClass?: (r: any) => string; empty?: string }) {
  // 滑鼠停在某列一下（或手指按下）就先開始載入，點下去時資料多半已經在路上
  const intentTimer = useRef<number | undefined>(undefined);
  const intent = onRowIntent ? (r: any) => ({
    onMouseEnter: () => { window.clearTimeout(intentTimer.current); intentTimer.current = window.setTimeout(() => onRowIntent(r), 120); },
    onMouseLeave: () => window.clearTimeout(intentTimer.current),
    onTouchStart: () => onRowIntent(r),
    onFocus: () => onRowIntent(r),
  }) : () => ({});
  if (!rows.length) return <Empty text={empty || "沒有資料"} />;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr>{columns.map(c => <th key={c.key} className={(c.num ? "num " : "") + (c.hideSm ? "hide-sm" : "")}>{c.label}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={r.id || i} data-id={r.id} className={(onRow ? "clickable" : "") + (r._pending ? " pending" : "") + (rowClass ? " " + rowClass(r) : "")} tabIndex={onRow ? 0 : undefined}
              onClick={onRow ? () => onRow(r) : undefined} onKeyDown={onRow ? e => { if (e.key === "Enter") onRow(r); } : undefined} {...intent(r)}>
              {columns.map(c => <td key={c.key} className={(c.num ? "num " : "") + (c.hideSm ? "hide-sm" : "")}>{c.render ? c.render(r) : String((r as any)[c.key] ?? "—")}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- 對話框與表單 ----------
export function Modal({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean | "x" }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="modal-bg" onMouseDown={e => { if (e.target === e.currentTarget) onClose(); }}>
      <div className={"modal" + (wide === "x" ? " wide xwide" : wide ? " wide" : "")} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal-head"><h2>{title}</h2><button className="x" onClick={onClose} aria-label="關閉">×</button></div>
        {children}
      </div>
    </div>
  );
}

export type FieldType = "text" | "number" | "date" | "time" | "textarea" | "select" | "person" | "project" | "client" | "supplier" | "checkbox" | "url" | "email" | "multi" | "image" | "combo";
export interface Field { name: string; label: string; type?: FieldType; options?: string[] | [string, string][]; required?: boolean; hint?: string; full?: boolean; filter?: (row: any) => boolean }

export function FieldInput({ f, value, onChange }: { f: Field; value: any; onChange: (v: any) => void }) {
  const lk = useLookups();
  const id = "f-" + f.name;
  const common = { id, name: f.name, required: f.required };
  const opts = (rows: any[], val: (r: any) => string, label: (r: any) => string) => (
    <select {...common} value={value ?? ""} onChange={e => onChange(e.target.value || null)}>
      <option value="">{f.required ? "請選擇" : "（不指定）"}</option>
      {rows.filter(f.filter || (() => true)).map(r => <option key={val(r)} value={val(r)}>{label(r)}</option>)}
    </select>
  );
  switch (f.type) {
    case "textarea": return <textarea {...common} value={value ?? ""} onChange={e => onChange(e.target.value)} />;
    case "number": return <input {...common} type="number" inputMode="decimal" step="any" value={value ?? ""} onChange={e => onChange(e.target.value === "" ? null : Number(e.target.value))} />;
    case "date": case "time": case "url": case "email": return <input {...common} type={f.type} value={value ?? ""} onChange={e => onChange(e.target.value)} />;
    case "checkbox": return <input {...common} type="checkbox" checked={!!value} onChange={e => onChange(e.target.checked)} />;
    case "image": return <ImageInput value={value} onChange={onChange} />;
    // 複選：存成頓號分隔的文字（例如「論壇、研討會」）
    case "multi": {
      const picked = String(value || "").split(/[,、，]/).map(s => s.trim()).filter(Boolean);
      const toggle = (o: string) => {
        const next = picked.includes(o) ? picked.filter(x => x !== o) : [...picked, o];
        onChange(next.length ? next.join("、") : null);
      };
      return (
        <div className="chips" id={id}>{(f.options || []).map(o => {
          const v = Array.isArray(o) ? o[0] : o, l = Array.isArray(o) ? o[1] : o;
          return <label key={v} className={"chip" + (picked.includes(v) ? " on" : "")}><input type="checkbox" checked={picked.includes(v)} onChange={() => toggle(v)} />{l}</label>;
        })}</div>
      );
    }
    // 可選可打：下拉建議清單，清單沒有的也能直接輸入
    case "combo": return <>
      <input {...common} list={id + "-list"} value={value ?? ""} onChange={e => onChange(e.target.value)} autoComplete="off" />
      <datalist id={id + "-list"}>{(f.options || []).map(o => Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={o} value={o} />)}</datalist>
    </>;
    case "select": return (
      <select {...common} value={value ?? ""} onChange={e => onChange(e.target.value || null)}>
        <option value="">{f.required ? "請選擇" : "（不指定）"}</option>
        {(f.options || []).map(o => Array.isArray(o) ? <option key={o[0]} value={o[0]}>{o[1]}</option> : <option key={o}>{o}</option>)}
      </select>
    );
    case "person": return opts(lk.people, r => r.account, r => r.name + (r.dept ? "（" + r.dept + "）" : ""));
    case "project": return opts(lk.projects, r => r.id, r => r.code + " " + r.name);
    case "client": return opts(lk.clients, r => r.id, r => r.name);
    case "supplier": return opts(lk.suppliers, r => r.id, r => r.name + (r.category ? "（" + r.category + "）" : ""));
    default: return <input {...common} value={value ?? ""} onChange={e => onChange(e.target.value)} />;
  }
}

/** 表單：只送有變動的欄位（更新時），新增時送全部有值的欄位。 */
export function RecordForm({ fields, initial, seed, onSubmit, onCancel, submitLabel, busy, extra, onValuesChange }: {
  /** initial：原本那筆（有就只送出改過的欄位）；seed：預先填入的內容（存檔失敗時放回剛填的，不影響比對）。 */
  fields: Field[]; initial?: any; seed?: any; onSubmit: (values: any) => void; onCancel: () => void; submitLabel?: string; busy?: boolean; extra?: ReactNode;
  onValuesChange?: (name: string, value: any) => void;
}) {
  const [values, setValues] = useState<any>(() => Object.fromEntries(fields.map(f => [f.name, (seed || initial) ? (seed || initial)[f.name] ?? null : null])));
  // 中途才出現的欄位（例如改大項後才出現的管理方式）沒在 values 裡：用原本那筆的值，不要變成空白
  const valueOf = (name: string) => (name in values ? values[name] : (seed || initial)?.[name] ?? null);
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    const out: any = {};
    fields.forEach(f => {
      const v = valueOf(f.name);
      if (initial) { if ((initial[f.name] ?? null) !== (v ?? null)) out[f.name] = v === "" ? null : v; }
      else if (v !== null && v !== "" && v !== undefined) out[f.name] = v;
    });
    onSubmit(out);
  };
  return (
    <form onSubmit={submit}>
      <div className="form-grid">
        {fields.map(f => (
          <label key={f.name} className={"field" + (f.full || f.type === "textarea" ? " full" : "")} htmlFor={"f-" + f.name}>
            <span>{f.label}{f.required ? " *" : ""}</span>
            <FieldInput f={f} value={valueOf(f.name)} onChange={v => { setValues((s: any) => ({ ...s, [f.name]: v })); onValuesChange && onValuesChange(f.name, v); }} />
            {f.hint && <small className="muted">{f.hint}</small>}
          </label>
        ))}
      </div>
      {extra}
      <div className="modal-foot">
        <button type="button" className="btn" onClick={onCancel}>取消</button>
        <button type="submit" className="btn primary" disabled={busy}>{busy ? "處理中…" : submitLabel || "儲存"}</button>
      </div>
    </form>
  );
}

/**
 * 一般主資料頁：列表、搜尋、新增、編輯、刪除。prefix 對應後端 crudRoutes_ 的路由前綴。
 */
export function CrudPage({ title, sub, prefix, fields, columns, canWrite, listAction, searchKeys, onChanged, importAction, importHint, actions }: {
  title: string; sub?: string; prefix: string; fields: Field[]; columns: Column<any>[]; canWrite: boolean;
  listAction?: string; searchKeys?: string[]; onChanged?: () => void;
  /** 有填就多一顆「從 Excel 匯入」：檔案在瀏覽器裡讀，直接送到後端這個動作。 */
  importAction?: string; importHint?: string;
  /** 頁首多放的按鈕；拿得到目前的資料和重新載入。 */
  actions?: (rows: any[] | null, reload: () => void) => ReactNode;
}) {
  const list = useLoad<any[]>(listAction || prefix + ".list");
  const { data, error, loading, reload } = list;
  const [editing, setEditing] = useState<any | null | undefined>(undefined);
  // 存檔失敗時把剛填的內容放回表單（新增時沒有原本那筆，只能靠這個）
  const [draft, setDraft] = useState<any>(null);
  const [q, setQ] = useState("");
  const ls = useListSave(list);
  const rows = (data || []).filter(r => !q || (searchKeys || fields.map(f => f.name)).some(k => String(r[k] ?? "").toLowerCase().includes(q.toLowerCase())));
  const close = () => { setEditing(undefined); setDraft(null); };
  const save = (values: any) => {
    const before = editing || null;
    close();
    ls.save(before, values, () => before
      ? call(prefix + ".update", { id: before.id, expectedUpdatedAt: before.updated_at, patch: values })
      : call(prefix + ".create", { record: values }), {
      ok: "已儲存", quietReload: false,
      onSaved: () => { onChanged && onChanged(); },
      onFail: v => { setDraft(v); setEditing(before); },
    });
  };
  const remove = () => {
    if (!editing || !confirm("確定要刪除「" + (editing.name || editing.title || editing.service || "這筆") + "」？刪除後在列表上就看不到了。")) return;
    const before = editing;
    close();
    ls.remove(before, () => call(prefix + ".delete", { id: before.id, expectedUpdatedAt: before.updated_at }), { ok: "已刪除", onDone: () => { onChanged && onChanged(); } });
  };
  return (
    <Page title={title} sub={sub} actions={<>
      {actions && actions(data || null, () => { reload(); onChanged && onChanged(); })}
      {importAction && <ImportButton action={importAction} hint={importHint} onDone={() => { reload(); onChanged && onChanged(); }} />}
      {canWrite && <button className="btn primary" onClick={() => setEditing(null)}>＋ 新增</button>}
    </>}>
      <div className="toolbar"><input type="search" placeholder="搜尋" value={q} onChange={e => setQ(e.target.value)} aria-label="搜尋" /><span className="muted">{rows.length} 筆</span><SavingBadge pending={ls.pending} /></div>
      <Loading error={error} loading={loading && !data} />
      {data && <Table rows={rows} columns={columns} onRow={canWrite ? ls.guard(r => setEditing(r)) : undefined} />}
      {editing !== undefined && (
        <Modal title={editing ? "編輯" : "新增" + title} onClose={close}>
          <RecordForm key={draft ? "draft" : "form"} fields={fields} initial={editing || undefined} seed={draft ? Object.assign({}, editing || {}, draft) : undefined}
            onSubmit={save} onCancel={close}
            extra={editing && <button type="button" className="btn danger-link" onClick={remove}>刪除這筆</button>} />
        </Modal>
      )}
    </Page>
  );
}

/**
 * 從 Excel 匯入：選檔後在瀏覽器裡讀出各工作表，先顯示要匯入的工作表與筆數（不顯示內容），確認後送到後端。
 * 檔案不經過其他服務，也不留在瀏覽器裡。
 */
export function ImportButton({ action, hint, onDone }: { action: string; hint?: string; onDone: () => void }) {
  const [sheets, setSheets] = useState<SheetRows[] | null>(null);
  const [fileName, setFileName] = useState("");
  const [err, setErr] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const { busy, run } = useAction();
  const pick = async (f?: File | null) => {
    if (!f) return;
    setErr(""); setFileName(f.name);
    try { setSheets((await readXlsx(f)).filter(s => s.rows.length)); }
    catch (e) { setErr((e as Error).message || "讀不到這個檔案，請確認是 .xlsx"); setSheets([]); }
    if (input.current) input.current.value = "";
  };
  const go = async () => {
    const r = await run(() => call<any>(action, { sheets: (sheets || []).map(s => ({ name: s.name, rows: s.rows })) }));
    if (r) { toast("匯入完成：新增 " + r.inserted + " 筆、更新 " + r.updated + " 筆、略過 " + r.skipped + " 筆"); setSheets(null); onDone(); }
  };
  const total = (sheets || []).reduce((n, s) => n + s.rows.length, 0);
  return <>
    <button className="btn" onClick={() => input.current?.click()}>從 Excel 匯入</button>
    <input ref={input} type="file" accept=".xlsx" hidden onChange={e => pick(e.target.files?.[0])} />
    {sheets && <Modal title={"匯入：" + fileName} onClose={() => setSheets(null)}>
      {err && <p className="error">{err}</p>}
      {hint && <p className="muted small">{hint}</p>}
      {sheets.length > 0 && <>
        <p>讀到 {sheets.length} 個工作表，共 {total} 列：</p>
        <ul className="small">{sheets.map(s => <li key={s.name}>{s.name}：{s.rows.length} 列（欄位：{s.header.filter(Boolean).join("、")}）</li>)}</ul>
        <p className="muted small">已存在的資料會更新、不會重複新增。</p>
      </>}
      {!err && sheets.length === 0 && <p className="error">這個檔案裡沒有讀到資料列。</p>}
      <div className="modal-foot"><button className="btn" onClick={() => setSheets(null)}>取消</button>
        <button className="btn primary" disabled={busy || !total} onClick={go}>{busy ? "匯入中…" : "匯入 " + total + " 列"}</button></div>
    </Modal>}
  </>;
}

/**
 * 先改畫面、稍後一次寫入：狀態這類小改動立刻顯示在畫面上，停手 1.5 秒後把累積的改動用一個請求送出
 * （批次動作，例如 task.updateMany）。同一筆改多次會合併成一次。失敗的那筆還原並提示，其他照存。
 * 還有沒存的改動時離開頁面會先詢問。
 */
export function useSaveQueue(batchAction: string, onSaved: () => void, delayMs = 1500) {
  const toast = useToast();
  const pending = useRef<Record<string, { expected: string; patch: Record<string, unknown> }>>({});
  const [overrides, setOverrides] = useState<Record<string, Record<string, unknown>>>({});
  const [saving, setSaving] = useState(0);
  const [waiting, setWaiting] = useState(0);
  const timer = useRef<number | null>(null);
  const flushRef = useRef<() => void>(() => {});

  const flush = useCallback(async () => {
    if (timer.current) { window.clearTimeout(timer.current); timer.current = null; }
    const batch = pending.current;
    pending.current = {};
    setWaiting(0);
    const ids = Object.keys(batch);
    if (!ids.length) return;
    setSaving(n => n + ids.length);
    try {
      const results = await call<any[]>(batchAction, { items: ids.map(id => ({ id, expectedUpdatedAt: batch[id].expected, patch: batch[id].patch })) });
      const failed = results.filter(r => !r.ok);
      setOverrides(o => {
        const next = { ...o };
        results.forEach(r => {
          if (r.ok) next[r.id] = { ...(next[r.id] || {}), ...r.record };
          else delete next[r.id];
        });
        return next;
      });
      if (failed.length) toast(failed.length + " 筆沒有存成功（" + (failed[0].code === "CONFLICT_ERROR" ? "別人剛改過，已還原成最新的" : failed[0].error) + "）", "err");
      onSaved();
    } catch (e) {
      setOverrides(o => { const next = { ...o }; ids.forEach(id => { delete next[id]; }); return next; });
      toast("儲存失敗：" + (e as Error).message + "，畫面已還原", "err");
    } finally {
      setSaving(n => n - ids.length);
    }
  }, [batchAction, onSaved, toast]);
  flushRef.current = flush;

  /** 改一筆：畫面立刻套用，排進待存清單。row 要有 id、updated_at。 */
  const enqueue = useCallback((row: any, patch: Record<string, unknown>) => {
    const cur = pending.current[row.id];
    const ov = overrides[row.id] as any;
    const expected = cur ? cur.expected : (ov && ov.updated_at) || row.updated_at;
    pending.current[row.id] = { expected, patch: { ...(cur ? cur.patch : {}), ...patch } };
    setWaiting(Object.keys(pending.current).length);
    setOverrides(o => ({ ...o, [row.id]: { ...(o[row.id] || {}), ...patch } }));
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => flushRef.current(), delayMs);
  }, [overrides, delayMs]);

  /** 把待存與剛存好的改動套到列表上（伺服器的新資料到了、版本一樣或更新時就以伺服器為準）。 */
  const apply = useCallback(<T extends { id: string; updated_at?: string }>(rows: T[]): T[] => rows.map(r => {
    const ov = overrides[r.id] as any;
    if (!ov) return r;
    if (!pending.current[r.id] && ov.updated_at && r.updated_at && r.updated_at >= ov.updated_at) return r;
    return { ...r, ...ov };
  }), [overrides]);

  // 離開頁面前：還有沒送的就先送；關分頁時提醒
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => { if (Object.keys(pending.current).length) { e.preventDefault(); e.returnValue = ""; } };
    window.addEventListener("beforeunload", warn);
    return () => { window.removeEventListener("beforeunload", warn); flushRef.current(); };
  }, []);

  return { enqueue, apply, flush, saving, waiting };
}

/**
 * 照片欄：選圖（手機可直接拍照）後在瀏覽器裡縮到長邊 480px、轉 JPEG，存成 data URL（約 30KB 內），
 * 直接放進資料庫，不用另外的雲端硬碟權限。原圖要保留的話另外貼「原圖連結」。
 */
export async function compressImage(file: File, maxSide = 480, maxChars = 44000): Promise<string> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error("讀不到這張圖片")); i.src = url; });
    let side = maxSide;
    for (let attempt = 0; attempt < 6; attempt++) {
      const scale = Math.min(1, side / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
      for (const q of [0.75, 0.6, 0.45]) {
        const data = canvas.toDataURL("image/jpeg", q);
        if (data.length <= maxChars) return data;
      }
      side = Math.round(side * 0.75);
    }
    throw new Error("這張圖片太大，請換一張");
  } finally {
    URL.revokeObjectURL(url);
  }
}

function ImageInput({ value, onChange }: { value: any; onChange: (v: any) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const pick = async (f?: File | null) => {
    if (!f) return;
    setErr(""); setBusy(true);
    try { onChange(await compressImage(f)); } catch (e) { setErr((e as Error).message); }
    finally { setBusy(false); if (input.current) input.current.value = ""; }
  };
  return (
    <div className="image-input">
      {value ? <img src={value} alt="照片" /> : <div className="image-empty">沒有照片</div>}
      <div className="page-actions">
        <button type="button" className="btn small" disabled={busy} onClick={() => input.current?.click()}>{busy ? "處理中…" : value ? "換照片" : "選擇照片／拍照"}</button>
        {value && <button type="button" className="btn small danger-link" onClick={() => onChange(null)}>移除</button>}
      </div>
      <input ref={input} type="file" accept="image/*" capture="environment" hidden onChange={e => pick(e.target.files?.[0])} />
      {err && <p className="error small">{err}</p>}
    </div>
  );
}
