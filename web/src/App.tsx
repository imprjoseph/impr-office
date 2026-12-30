/**
 * 外框：左側選單（依角色顯示）、頁首、hash 路由（#/projects/xxx）。
 * 用 hash 路由是因為 GitHub Pages 沒有伺服器端改寫，重新整理子頁面才不會 404。
 */
import { lazy, Suspense, useEffect, useRef, useState, useTransition } from "react";
import { Banknote, BarChart3, Briefcase, Calculator, Building2, CalendarClock, ClipboardList, Download, FileText, Gavel, Home, KeyRound, Landmark, Newspaper, UserRoundSearch, LogOut, Menu, Package,
  Receipt, Settings, Sparkles, Truck, Users, UserRoundCog, X, MessagesSquare } from "lucide-react";
import { call, hasValidToken, LOGIN_EVENT, logout, Me, setLocalAuth } from "./api";
import { Login, PasswordModal } from "./pages/Login";
import { lookupIp, recentIp } from "./ip";
import { clearLoadMemo, expectBoot, Loading, LookupProvider, preloadOnce, primeLoad, restoreSnapshot, seedLoad, waitForBoot, ToastProvider, useLookups } from "./ui";
import { UPDATE_EVENT } from "./update";
import Dashboard from "./pages/Dashboard";

// 首頁以外的頁面用到才下載：第一次開網站要下載的程式小很多，手機上差最多。
const projects = () => import("./pages/Projects");
const partners = () => import("./pages/Partners");
const dispatch = () => import("./pages/Dispatch");
const survey = () => import("./pages/SurveyLink");
// 選單路徑 → 那一頁的程式：滑到選單上就先下載
const CODE: Record<string, () => Promise<any>> = {
  projects, dispatch, clients: partners, suppliers: partners, "dispatch-me": dispatch,
  meetings: () => import("./pages/Meetings"),
  tenders: () => import("./pages/Tenders"),
  "public-tenders": () => import("./pages/PublicTenders"),
  media: () => import("./pages/Media"),
  "price-refs": () => import("./pages/PriceRefs"),
  "part-timers": () => import("./pages/PartTimers"),
  people: () => import("./pages/People"),
  expenses: () => import("./pages/Expenses"),
  reimburse: () => import("./pages/Expenses"),
  attendance: () => import("./pages/Attendance"),
  timesheet: () => import("./pages/Timesheet"),
  resources: () => import("./pages/Resources"),
  ai: () => import("./pages/Ai"),
  admin: () => import("./pages/Admin"),
  downloads: () => import("./pages/Downloads"),
  reports: () => import("./pages/Reports"),
};
const ProjectList = lazy(() => projects().then(m => ({ default: m.ProjectList })));
const ProjectDetail = lazy(() => projects().then(m => ({ default: m.ProjectDetail })));
const SurveyLink = lazy(() => survey().then(m => ({ default: m.SurveyLink })));
const MeetingsPage = lazy(CODE.meetings);
const Tenders = lazy(CODE.tenders);
const PublicTenders = lazy(CODE["public-tenders"]);
const Media = lazy(CODE.media);
const PriceRefs = lazy(CODE["price-refs"]);
const PartTimers = lazy(CODE["part-timers"]);
const Clients = lazy(() => partners().then(m => ({ default: m.Clients })));
const Suppliers = lazy(() => partners().then(m => ({ default: m.Suppliers })));
const People = lazy(CODE.people);
const Expenses = lazy(CODE.expenses);
const Attendance = lazy(CODE.attendance);
const Dispatch = lazy(() => dispatch().then(m => ({ default: m.Dispatch })));
const DispatchMe = lazy(() => dispatch().then(m => ({ default: m.DispatchMe })));
const Timesheet = lazy(CODE.timesheet);
const Resources = lazy(CODE.resources);
const Ai = lazy(CODE.ai);
const Admin = lazy(CODE.admin);
const Downloads = lazy(CODE.downloads);
const Reports = lazy(CODE.reports);

/** 滑到（或碰到）選單：先下載那一頁的程式；沒有在開站後一起預抓的資料，這時先抓。 */
function intent(path: string) {
  CODE[path]?.().catch(() => undefined);
  if (path === "part-timers") preloadOnce("partTimer.list");
  if (path === "public-tenders") preloadOnce("publicTender.list", { q: "", includeClosed: false });
  if (path === "downloads") preloadOnce("template.list");
}

/** 畫面出來後在背景跑：一個請求把各頁第一眼的資料拿回來（只放記憶體，不存在裝置上）。 */
async function warmUp() {
  const attendance = async () => {
    if (!recentIp()) await lookupIp().catch(() => undefined);
    (await CODE.attendance()).preloadAttendance();
  };
  projects().catch(() => undefined);
  await Promise.all([
    call<{ pages: { action: string; payload: Record<string, unknown>; data: unknown }[] }>("session.warm")
      .then(w => w.pages.forEach(p => seedLoad(p.action, p.payload, p.data))).catch(() => undefined),
    attendance().catch(() => undefined),
  ]);
  // 公開標案讀的是另一份大試算表，最慢；最後才抓，不和其他請求搶
  preloadOnce("publicTender.list", { q: "", includeClosed: false });
}

interface Boot {
  me: Me; lookups: Record<string, any[]> | null; dashboard: unknown;
  options?: Record<string, unknown> | null;
  page?: { action: string; payload: Record<string, unknown>; data: unknown } | null;
}

interface NavItem { path: string; label: string; icon: any; roles?: string[] }
const INTERNAL = ["admin", "manager", "accountant", "staff"];
const NAV: { group: string; items: NavItem[] }[] = [
  { group: "", items: [{ path: "", label: "我的工作台", icon: Home, roles: INTERNAL }] },
  { group: "專案", items: [
    { path: "projects", label: "專案與工作", icon: Briefcase, roles: INTERNAL },
    { path: "meetings", label: "會議紀錄", icon: MessagesSquare, roles: INTERNAL },
    { path: "tenders", label: "標案", icon: Gavel, roles: INTERNAL },
    { path: "ai", label: "AI 文件與設計", icon: Sparkles, roles: INTERNAL },
  ] },
  { group: "費用", items: [
    { path: "expenses", label: "請款", icon: Banknote, roles: INTERNAL },
    { path: "reimburse", label: "報銷", icon: Receipt, roles: INTERNAL },
    { path: "price-refs", label: "報價參考", icon: Calculator, roles: INTERNAL },
    { path: "reports", label: "毛利報表", icon: BarChart3, roles: ["admin", "manager", "accountant"] },
  ] },
  { group: "人力", items: [
    { path: "attendance", label: "考勤", icon: CalendarClock, roles: INTERNAL },
    { path: "dispatch", label: "派遣", icon: Truck, roles: INTERNAL },
    { path: "dispatch-me", label: "我的派遣", icon: Truck, roles: ["dispatch"] },
    { path: "timesheet", label: "工時週報", icon: ClipboardList, roles: INTERNAL },
    { path: "people", label: "人員", icon: Users, roles: INTERNAL },
  ] },
  { group: "資源", items: [
    { path: "clients", label: "客戶", icon: Building2, roles: INTERNAL },
    { path: "suppliers", label: "供應商", icon: UserRoundCog, roles: INTERNAL },
    { path: "public-tenders", label: "公開標案", icon: Landmark, roles: INTERNAL },
    { path: "media", label: "媒體", icon: Newspaper, roles: INTERNAL },
    { path: "part-timers", label: "工讀生", icon: UserRoundSearch, roles: INTERNAL },
    { path: "resources", label: "資材與知識", icon: Package, roles: INTERNAL },
    { path: "downloads", label: "範本下載", icon: Download, roles: INTERNAL },
  ] },
  { group: "管理", items: [{ path: "admin", label: "系統設定", icon: Settings, roles: ["admin", "manager"] }] },
];

/**
 * 換頁用 transition：那一頁的程式還沒到就先留著原本畫面（變淡），到了直接換。
 * 不這樣做，React 會先閃「載入中」，而且一閃就固定至少 0.3 秒，即使程式早就下載好了。
 */
function useHash(): [string[], boolean] {
  const read = () => location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  const [parts, setParts] = useState(read);
  const [pending, start] = useTransition();
  useEffect(() => {
    const on = () => { start(() => setParts(read())); window.scrollTo(0, 0); };
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return [parts, pending];
}

function Shell() {
  const { me } = useLookups();
  const [[section, id, sub], pending] = useHash();
  const [open, setOpen] = useState(false);
  const [pwd, setPwd] = useState(false);
  const [updated, setUpdated] = useState(false);
  useEffect(() => {
    const on = () => setUpdated(true);
    window.addEventListener(UPDATE_EVENT, on);
    return () => window.removeEventListener(UPDATE_EVENT, on);
  }, []);
  const allowed = (i: NavItem) => !i.roles || i.roles.includes(me.role);
  const route = section || "";
  const page = (() => {
    // 派遣人員只有「我的派遣」：其他網址一律回到這頁（後端也只開放 dispatch.* 給派遣角色）。
    if (me.role === "dispatch") return <DispatchMe />;
    const item = NAV.flatMap(g => g.items).find(i => i.path === route);
    if (item && !allowed(item)) return <p className="error">你沒有這個功能的權限。</p>;
    switch (route) {
      case "": return <Dashboard />;
      case "projects": return id ? <ProjectDetail key={id + (sub || "")} id={id} start={sub} /> : <ProjectList />;
      case "survey": return id ? <SurveyLink key={id} id={id} /> : <ProjectList />;
      case "tenders": return <Tenders />;
      case "meetings": return <MeetingsPage />;
      case "public-tenders": return <PublicTenders />;
      case "media": return <Media />;
      case "price-refs": return <PriceRefs />;
      case "part-timers": return <PartTimers />;
      case "ai": return <Ai />;
      case "expenses": return <Expenses key="pay" kind="pay" />;
      case "reimburse": return <Expenses key="reimb" kind="reimb" />;
      case "reports": return <Reports />;
      case "attendance": return <Attendance />;
      case "dispatch": return <Dispatch />;
      case "dispatch-me": return <DispatchMe />;
      case "timesheet": return <Timesheet />;
      case "people": return <People />;
      case "clients": return <Clients />;
      case "suppliers": return <Suppliers />;
      case "resources": return <Resources />;
      case "downloads": return <Downloads />;
      case "admin": return <Admin start={id} />;
      default: return <p className="error">找不到這個頁面。</p>;
    }
  })();
  return (
    <div className="shell">
      <aside className={"nav" + (open ? " open" : "")}>
        <div className="nav-head">
          <a href="#/" onClick={() => setOpen(false)}><img src="./logo.png" alt="imPR 新動力公關" width={150} height={30} /></a>
          <button className="icon-btn only-sm" onClick={() => setOpen(false)} aria-label="關閉選單"><X size={20} /></button>
        </div>
        <nav>
          {NAV.map(g => {
            const items = g.items.filter(allowed);
            if (!items.length) return null;
            return (
              <div key={g.group} className="nav-group">
                {g.group && <div className="nav-label">{g.group}</div>}
                {items.map(i => {
                  const Icon = i.icon;
                  return (
                    <a key={i.path} href={"#/" + i.path} className={route === i.path ? "on" : ""} onClick={() => setOpen(false)}
                      onPointerEnter={() => intent(i.path)} onPointerDown={() => intent(i.path)} onFocus={() => intent(i.path)}>
                      <Icon size={18} aria-hidden /> {i.label}
                    </a>
                  );
                })}
              </div>
            );
          })}
        </nav>
        <div className="nav-foot">
          <button className="linkish" onClick={() => { setOpen(false); setPwd(true); }}><KeyRound size={16} aria-hidden /> 變更密碼</button>
          <button className="linkish" onClick={() => logout()}><LogOut size={16} aria-hidden /> 登出</button>
        </div>
      </aside>
      {open && <div className="nav-scrim" onClick={() => setOpen(false)} />}
      <div className="main">
        <header className="top">
          <button className="icon-btn only-sm" onClick={() => setOpen(true)} aria-label="開啟選單"><Menu size={22} /></button>
          <span className="spacer" />
          {updated && <button className="btn small" onClick={() => location.reload()}>系統已更新，按這裡換新版</button>}
          <span className="who">{me.name}<small>{ROLE_LABEL[me.role]}</small></span>
          <button className="icon-btn" onClick={() => setPwd(true)} aria-label="變更密碼" title="變更密碼"><KeyRound size={18} aria-hidden /></button>
        </header>
        <main className={pending ? "pending" : ""} aria-busy={pending}><Suspense fallback={<Loading loading />}>{page}</Suspense></main>
      </div>
      {pwd && <PasswordModal onClose={() => setPwd(false)} />}
    </div>
  );
}

export const ROLE_LABEL: Record<string, string> = { admin: "管理者", manager: "主管", accountant: "會計", staff: "同仁", dispatch: "派遣" };

/** 網址直接指到某個專案或場勘時，請 session.boot 一起帶回那一頁的資料。 */
function bootPage(): { action: string; payload: Record<string, unknown> } | undefined {
  const [section, id] = location.hash.replace(/^#\/?/, "").split("/").filter(Boolean);
  if (section === "projects" && id) return { action: "project.get", payload: { id } };
  if (section === "survey" && id) return { action: "survey.get", payload: { id } };
  return undefined;
}

/** 開站請求的內容。early.js 會先送出一模一樣的請求，這裡改了那裡也要改。 */
const bootPayload = () => ({ dashboard: !location.hash.replace(/^#\/?/, ""), page: bootPage() });

const LOOKUP_ACTIONS: Record<string, string> = { projects: "project.list", people: "people.list", clients: "client.list", suppliers: "supplier.list" };

/** 開站請求會一起帶回的頁面資料。 */
const bootKeys = () => {
  const { dashboard, page } = bootPayload();
  return [dashboard ? "dashboard.me|{}" : "", ...Object.values(LOOKUP_ACTIONS).map(a => a + "|{}"), page ? page.action + "|" + JSON.stringify(page.payload) : ""];
};
/** 上次的畫面；有的話先說好開站請求馬上會送，頁面不要自己再抓。 */
function lastScreen(): Boot | null {
  const last = restoreSnapshot<Boot>();
  if (last) expectBoot(bootKeys());
  return last;
}

export default function App() {
  const [needLogin, setNeedLogin] = useState(!hasValidToken());
  // 上次開站的畫面先顯示（存在這台裝置、和登入憑證綁在一起），背景再換成最新的
  const [cached] = useState(() => (hasValidToken() ? lastScreen() : null));
  const [me, setMe] = useState<Me | null>(cached?.me || null);
  const [lookups, setLookups] = useState<Record<string, any[]> | null>(cached?.lookups || null);
  const [error, setError] = useState("");
  const loginBoot = useRef<Boot | null>(null); // 登入時一起帶回的開站資料
  const loggedIn = (boot: Boot | null) => {
    loginBoot.current = boot;
    const last = boot ? null : lastScreen(); // 同一個人再登入：先顯示上次的畫面
    if (last) { setLookups(last.lookups); setMe(last.me); }
    setNeedLogin(false);
  };
  // 任何 API 回「登入失效」或按登出，都會送出 LOGIN_EVENT，外框就換成登入畫面。
  useEffect(() => {
    const show = (e: Event) => { clearLoadMemo(!!(e as CustomEvent).detail?.expired); setMe(null); setLookups(null); setError(""); setNeedLogin(true); };
    window.addEventListener(LOGIN_EVENT, show);
    return () => window.removeEventListener(LOGIN_EVENT, show);
  }, []);
  useEffect(() => {
    if (needLogin) return;
    // 一個請求拿齊登入者、選單資料、固定選項；在首頁連工作台、直接開專案時連那個專案一起
    const { dashboard: home, page } = bootPayload();
    const ready = loginBoot.current;
    loginBoot.current = null;
    const boot = ready ? Promise.resolve(ready) : call<Boot>("session.boot", { dashboard: home, page });
    // 先顯示上次畫面的那幾頁，等這個請求回來直接換成最新的，不各自再打一次
    waitForBoot(boot, bootKeys());
    boot.then(b => {
      setLocalAuth(!!(b as any).accountsLocal);
      if (b.dashboard) primeLoad("dashboard.me", undefined, b.dashboard);
      // 選單資料就是這幾頁的列表：直接給，點進去不必再抓
      Object.entries(LOOKUP_ACTIONS).forEach(([k, a]) => { if (b.lookups?.[k]) primeLoad(a, undefined, b.lookups[k]); });
      Object.entries(b.options || {}).forEach(([a, d]) => primeLoad(a, undefined, d));
      if (b.page) primeLoad(b.page.action, b.page.payload, b.page.data);
      primeLoad("session.boot", undefined, { me: b.me, lookups: b.lookups, dashboard: null });
      setLookups(b.lookups);
      setMe(b.me);
      if (b.me.role !== "dispatch") warmUp();
      else lookupIp().catch(() => undefined); // 打卡判斷辦公室用，先查好
    }).catch(e => { if (e.code !== "TOKEN") setError(e.message); });
  }, [needLogin]); // eslint-disable-line react-hooks/exhaustive-deps
  if (needLogin) return <Login onDone={loggedIn} bootPayload={bootPayload} />;
  if (error) return (
    <div className="boot"><FileText size={28} /><p>{error}</p>
      <div className="page-actions"><button className="btn" onClick={() => location.reload()}>重新整理</button><button className="btn" onClick={() => logout()}>換個帳號登入</button></div>
    </div>
  );
  if (!me) return <div className="boot"><p className="muted">載入中…</p></div>;
  return (
    <ToastProvider>
      <LookupProvider me={me} initial={lookups}><Shell /></LookupProvider>
    </ToastProvider>
  );
}
