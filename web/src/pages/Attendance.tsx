import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError, call } from "../api";
import { locate, locateSoon } from "../geo";
import { lookupIp, recentIp } from "../ip";
import { Badge, Loading, Modal, Page, RecordForm, Table, Tabs, preload, useAction, useLoad, useLookups, useToast } from "../ui";

const FLAG: Record<string, string> = { LATE: "遲到", EARLY: "早退", UNAPPROVED_OT: "未申請延時" };
const MODE: Record<string, string> = { OFFICE: "辦公室", TRIP: "出差", FIX: "補卡", SITE: "派遣現場" };
const thisMonth = () => new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 7);

/** 打卡設備識別碼：存在瀏覽器裡，管理者在系統設定登記後，這台設備在辦公室網路打卡才算辦公室打卡。 */
function deviceKey(): string {
  let k = localStorage.getItem("impr_device_key");
  if (!k) { k = "dev-" + crypto.randomUUID(); localStorage.setItem("impr_device_key", k); }
  return k;
}

// ---------- 打卡：先顯示、背景寫入 ----------
// 按下打卡就把這筆放進這台設備的待送清單（localStorage），畫面立刻顯示，再在背景送到後端。
// 網路斷了或系統忙碌就留在清單裡，每 20 秒、恢復連線、下次打開頁面時自動重送；後端以按下的時間記錄（最多往前 5 分鐘）。
interface QueuedPunch { qid: string; account: string; punch: "IN" | "OUT"; client_at: number; ip: string; device_key: string; extra?: any }
const QUEUE_KEY = "impr_punch_queue";
const readQueue = (): QueuedPunch[] => { try { return JSON.parse(localStorage.getItem(QUEUE_KEY) || "[]"); } catch { return []; } };
const writeQueue = (q: QueuedPunch[]) => localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
const RETRY_CODES = ["NETWORK", "INTERNAL", "LOCK_ERROR", "INTERNAL_ERROR"];
const taipei = (ms: number) => {
  const d = new Date(ms + 8 * 3600e3).toISOString();
  return { date: d.slice(0, 10), time: d.slice(11, 19) };
};

const pagePayload = (ip: string) => ({ month: thisMonth(), ip: ip || null, device_key: deviceKey() });
/** 開站後先抓好本月考勤，點進來就能打卡。要先查好 IP，內容才會和頁面要的一樣。 */
export const preloadAttendance = () => preload("attendance.page", pagePayload(recentIp()));

export default function Attendance() {
  const lk = useLookups();
  const tabs: [string, string][] = [["mine", "我的出勤"]];
  if (lk.can("admin", "manager")) tabs.push(["review", "待我審核"]);
  if (lk.can("admin", "manager", "accountant")) tabs.push(["monthly", "月報"]);
  const [tab, setTab] = useState("mine");
  return (
    <Page title="考勤" sub="辦公室網路＋登記設備打卡算辦公室打卡，其他地方打卡算出差、需主管確認；加班須事前申請。">
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      {tab === "mine" && <Mine />}
      {tab === "review" && <Review />}
      {tab === "monthly" && <Monthly />}
    </Page>
  );
}

/** 我的出勤。派遣人員用 dispatch.* 的同一套功能（api 前綴不同），打卡在「今天」分頁。 */
export function Mine({ api = "attendance." }: { api?: string }) {
  const self = api === "attendance." ? { mine: "attendance.mine", options: "attendance.options" } : { mine: api + "attendanceMine", options: api + "attendanceOptions" };
  const lk = useLookups();
  const [month, setMonth] = useState(thisMonth());
  const isStaff = api === "attendance.";
  // 同仁：一個請求拿齊紀錄、選項、這台設備（attendance.page）；對外 IP 先用 10 分鐘內查過的，不必先等查 IP
  const [ip0] = useState(() => (isStaff ? recentIp() : ""));
  const page = useLoad<any>(isStaff ? "attendance.page" : null, { month, ip: ip0 || null, device_key: isStaff ? deviceKey() : null });
  const mineLoad = useLoad<any>(isStaff ? null : self.mine, { month });
  const optsLoad = useLoad<any>(isStaff ? null : self.options);
  const { data, error, loading, reload } = isStaff
    ? { data: page.data ? page.data.mine : null, error: page.error, loading: page.loading, reload: page.reload }
    : mineLoad;
  const opts = { data: isStaff ? page.data?.options : optsLoad.data };
  const [form, setForm] = useState<string | null>(null);
  const [trip, setTrip] = useState<string | null>(null);
  const [tripAt, setTripAt] = useState(0);
  const [ip, setIp] = useState(ip0);
  const ipRef = useRef(ip0);
  const { busy, run } = useAction();
  const toast = useToast();
  // 每次進來仍重查一次 IP（換了網路才會不同）；不同才另外問一次這台設備算不算辦公室
  useEffect(() => { lookupIp().then(v => { ipRef.current = v; setIp(v); }).catch(() => setIp(ip0)); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const whereLoad = useLoad<any>(isStaff && ip && ip !== ip0 ? "attendance.whereAmI" : null, { ip, device_key: deviceKey() }, [ip]);
  const useOwnWhere = !!ip && ip !== ip0;
  const where = { data: useOwnWhere ? whereLoad.data : (page.data?.where ?? null), reload: () => { useOwnWhere ? whereLoad.reload() : page.reload(); } };
  const [queue, setQueue] = useState<QueuedPunch[]>(() => readQueue().filter(q => q.account === lk.me.account));
  const [done, setDone] = useState("");
  const inflight = useRef<Record<string, boolean>>({});
  const reloadRef = useRef(reload);
  reloadRef.current = reload;
  // 打卡存檔後把後端回傳的那筆直接放上畫面，不必整頁重抓；另一張卡或加班時數也變了、或頁面正在載入（可能帶回舊資料）才重抓
  const showSaved = (rec: any, again: boolean) => {
    if (!page.data || page.loading || again || rec.work_date.slice(0, 7) !== month) { reload(); return; }
    page.mutate((d: any) => ({ ...d, mine: { ...d.mine, attendance: d.mine.attendance.filter((a: any) => a.id !== rec.id).concat(rec)
      .sort((a: any, b: any) => (a.work_date < b.work_date ? -1 : a.work_date > b.work_date ? 1 : 0)) } }));
  };
  const showSavedRef = useRef(showSaved);
  showSavedRef.current = showSaved;
  // 出差表單一打開就先定位，填完送出時不必再等
  useEffect(() => { if (trip) locate(); }, [trip]);
  const drop = (qid: string) => {
    writeQueue(readQueue().filter(x => x.qid !== qid));
    setQueue(readQueue().filter(x => x.account === lk.me.account));
  };
  const send = useCallback(async (q: QueuedPunch) => {
    if (inflight.current[q.qid]) return;
    inflight.current[q.qid] = true;
    try {
      const r = await call<any>("attendance.punch", Object.assign({}, q.extra || {}, { punch: q.punch, ip: q.ip || ipRef.current, device_key: q.device_key, client_at: q.client_at }));
      showSavedRef.current(r.record, r.reload !== false);
      drop(q.qid);
      setDone(d => d && (q.punch === "IN" ? "上班" : "下班") + "打卡 " + r.record.punch_time.slice(0, 5) + (r.record.mode === "TRIP" ? "（出差，待主管確認）" : ""));
      const label = (q.punch === "IN" ? "上班" : "下班") + "打卡已存檔 " + r.record.punch_time.slice(0, 5);
      if (r.flags.length) toast(label + "・" + r.flags.join("、"), "err"); else toast(label + (r.record.mode === "TRIP" ? "（出差，待主管確認）" : ""));
    } catch (e) {
      const err = e as ApiError;
      if (RETRY_CODES.includes(err.code)) return; // 留在清單裡，稍後自動重送
      drop(q.qid);
      setDone("");
      if (/地點|出差/.test(err.message) && !q.extra) { setTripAt(q.client_at); setTrip(q.punch); toast("這台設備目前不算辦公室，請填出差資訊", "err"); }
      else toast((q.punch === "IN" ? "上班" : "下班") + "打卡沒有成功：" + err.message, "err");
      reloadRef.current();
    } finally {
      delete inflight.current[q.qid];
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lk.me.account]);
  // 打開頁面、每 20 秒、恢復連線時，把還沒送出的打卡補送
  useEffect(() => {
    if (!isStaff) return;
    const flush = () => readQueue().filter(q => q.account === lk.me.account).forEach(send);
    flush();
    const t = window.setInterval(flush, 20000);
    window.addEventListener("online", flush);
    return () => { window.clearInterval(t); window.removeEventListener("online", flush); };
  }, [isStaff, lk.me.account, send]);

  const punch = (p: "IN" | "OUT", extra?: any, at?: number) => {
    const clientAt = at || Date.now();
    const today0 = taipei(clientAt).date;
    const inDone = (data?.attendance || []).find((a: any) => a.work_date === today0 && a.punch === "IN") || queue.find(q => q.punch === "IN" && taipei(q.client_at).date === today0);
    if (p === "IN" && inDone) { toast("今天已在 " + (inDone.punch_time || taipei(inDone.client_at).time).slice(0, 5) + " 打過上班卡", "err"); return; }
    // 已知這台設備不算辦公室：直接請他填出差資訊（時間仍以現在按下的為準）
    if (!extra && where.data && !where.data.office) { setTripAt(clientAt); setTrip(p); return; }
    const q: QueuedPunch = { qid: "q" + clientAt + Math.random().toString(36).slice(2, 6), account: lk.me.account, punch: p, client_at: clientAt, ip: ipRef.current, device_key: deviceKey(), extra };
    // 下班卡還沒送出又按一次：以最後一次為準
    writeQueue(readQueue().filter(x => !(x.account === q.account && x.punch === "OUT" && p === "OUT" && !inflight.current[x.qid])).concat(q));
    setQueue(readQueue().filter(x => x.account === lk.me.account));
    setTrip(null);
    setDone((p === "IN" ? "上班" : "下班") + "打卡 " + taipei(clientAt).time.slice(0, 5) + (extra ? "（出差）" : ""));
    send(q);
  };
  const tripSubmit = async (v: any) => {
    const geo = await locateSoon();
    punch(trip as "IN" | "OUT", Object.assign({}, v, geo), tripAt && Date.now() - tripAt < 5 * 60e3 ? tripAt : undefined);
  };
  const apply = async (kind: string, v: any) => {
    const action = api + ({ leave: "applyLeave", overtime: "applyOvertime", correction: "applyCorrection" } as Record<string, string>)[kind];
    const r = await run(() => call(action, { record: v }), "已送出，等待主管審核");
    if (r) { setForm(null); reload(); }
  };
  const cancelLeave = async (l: any) => {
    const r = await run(() => call(api + "cancelLeave", { id: l.id, expectedUpdatedAt: l.updated_at }), "已取消假單");
    if (r) reload();
  };
  const today = data?.today;
  // 還在送的打卡也一起顯示（標「儲存中」）
  const pendingRecs = queue.map(q => ({ id: q.qid, work_date: taipei(q.client_at).date, punch: q.punch, punch_time: taipei(q.client_at).time, mode: q.extra ? "TRIP" : "OFFICE", status: "儲存中", _pending: true }));
  const pendingIds = new Set(pendingRecs.map(r => r.work_date + r.punch));
  const allRecs = [...pendingRecs.filter(r => r.work_date.slice(0, 7) === month), ...(data?.attendance || []).filter((a: any) => !(a.punch === "OUT" && pendingIds.has(a.work_date + "OUT")))];
  const todayRecs = allRecs.filter((a: any) => a.work_date === (today || taipei(Date.now()).date));
  const tOf = (p: string) => { const r: any = todayRecs.find((a: any) => a.punch === p); return r ? r.punch_time.slice(0, 5) + (r._pending ? "（儲存中）" : "") : "—"; };
  return (
    <>
      {api === "attendance." && <div className="punch card">
        <div>
          <b>今天 {today ? today.replace(/-/g, "/") : ""}</b>
          <p className="muted">上班 {tOf("IN")}・下班 {tOf("OUT")}・補休餘額 {data?.compBalance ?? "—"} 小時</p>
          {done && <p className="ok-msg punch-done">✓ {done}　{queue.length ? <small>儲存中…{navigator.onLine ? "" : "（目前離線，恢復連線後自動補送）"}</small> : <small>已存檔</small>}</p>}
        </div>
        <div className="punch-btns">
          <button className="btn primary big" onClick={() => punch("IN")}>上班打卡</button>
          <button className="btn big" onClick={() => punch("OUT")}>下班打卡</button>
        </div>
      </div>}
      {isStaff && <ThisDevice ip={ip} w={where} />}
      <div className="toolbar">
        <input type="month" value={month} onChange={e => setMonth(e.target.value)} aria-label="月份" />
        <span className="spacer" />
        <button className="btn" onClick={() => setForm("leave")}>請假</button>
        <button className="btn" onClick={() => setForm("overtime")}>申請加班</button>
        <button className="btn" onClick={() => setForm("correction")}>補卡</button>
      </div>
      <Loading error={error} loading={loading && !data} />
      {data && <>
        <h3>打卡紀錄</h3>
        <Table rows={allRecs} empty="這個月沒有打卡紀錄。" columns={[
          { key: "d", label: "日期", render: a => a.work_date.slice(5).replace("-", "/") },
          { key: "p", label: "", render: a => a.punch === "IN" ? "上班" : "下班" },
          { key: "t", label: "時間", render: a => a.punch_time.slice(0, 5) },
          { key: "m", label: "方式", render: a => MODE[a.mode] || a.mode },
          { key: "s", label: "狀態", render: a => <>{a.status !== "正常" && <Badge text={a.status} />} {String(a.flag || "").split(",").filter(Boolean).map((f: string) => <Badge key={f} text={FLAG[f]} tone="red" />)}</> },
        ]} />
        <h3>請假、加班、補卡</h3>
        <Table rows={[...data.leaves.map((l: any) => ({ ...l, k: "請假" })), ...data.overtime.map((o: any) => ({ ...o, k: "加班" })), ...data.corrections.map((c: any) => ({ ...c, k: "補卡" }))]}
          empty="這個月沒有申請。" columns={[
            { key: "k", label: "類型", render: r => r.k + (r.leave_type ? "・" + r.leave_type : "") },
            { key: "when", label: "時間", render: r => r.k === "請假" ? r.start_date.slice(5) + " " + r.start_time + "～" + r.end_date.slice(5) + " " + r.end_time : r.k === "加班" ? r.work_date.slice(5) + " " + r.plan_start + "–" + r.plan_end : r.work_date.slice(5) + " " + r.request_time },
            { key: "h", label: "時數", num: true, render: r => r.hours ?? r.actual_hours ?? "—" },
            { key: "s", label: "狀態", render: r => <><Badge text={r.status} />{r.review_note && <small className="muted block">{r.review_note}</small>}</> },
            { key: "x", label: "", render: r => r.k === "請假" && r.status === "待審" ? <button className="btn small" onClick={() => cancelLeave(r)}>取消</button> : null },
          ]} />
      </>}
      {trip && (
        <Modal title="出差打卡" onClose={() => setTrip(null)}>
          <p className="muted">目前不是在辦公室網路的登記設備上，會記成出差打卡，由主管確認。</p>
          <RecordForm busy={busy} initial={undefined} onCancel={() => setTrip(null)} onSubmit={tripSubmit} submitLabel="打卡" fields={[
            { name: "location", label: "地點", required: true, full: true },
            { name: "reason", label: "事由", type: "select", options: opts.data?.tripReasons || [], required: true },
            { name: "reason_note", label: "說明（事由選其他時必填）", full: true },
          ]} />
        </Modal>
      )}
      {form === "leave" && <Modal title="請假" onClose={() => setForm(null)}><RecordForm busy={busy} initial={undefined} onCancel={() => setForm(null)} onSubmit={v => apply("leave", v)} submitLabel="送出" fields={[
        { name: "leave_type", label: "假別", type: "select", options: opts.data?.leaveTypes || [], required: true },
        { name: "start_date", label: "開始日", type: "date", required: true }, { name: "start_time", label: "開始時間", type: "time", required: true, hint: "以 30 分鐘為單位" },
        { name: "end_date", label: "結束日", type: "date", required: true }, { name: "end_time", label: "結束時間", type: "time", required: true },
        { name: "reason", label: "事由", type: "textarea", required: true },
      ]} /></Modal>}
      {form === "overtime" && <Modal title="申請加班（須事前申請）" onClose={() => setForm(null)}><RecordForm busy={busy} initial={undefined} onCancel={() => setForm(null)} onSubmit={v => apply("overtime", v)} submitLabel="送出" fields={[
        { name: "work_date", label: "日期", type: "date", required: true }, { name: "project_id", label: "專案", type: "project" },
        { name: "plan_start", label: "開始", type: "time", required: true }, { name: "plan_end", label: "結束", type: "time", required: true },
        { name: "reason", label: "事由", type: "textarea", required: true },
      ]} /></Modal>}
      {form === "correction" && <Modal title="補卡" onClose={() => setForm(null)}><RecordForm busy={busy} initial={undefined} onCancel={() => setForm(null)} onSubmit={v => apply("correction", v)} submitLabel="送出" fields={[
        { name: "work_date", label: "日期", type: "date", required: true }, { name: "punch", label: "補哪一張卡", type: "select", options: [["IN", "上班卡"], ["OUT", "下班卡"]], required: true },
        { name: "request_time", label: "實際時間", type: "time", required: true }, { name: "reason", label: "原因", type: "textarea", required: true },
      ]} /></Modal>}
    </>
  );
}

function Review() {
  const lk = useLookups();
  const { data, error, loading, reload } = useLoad<any>("attendance.pending");
  const { busy, run } = useAction();
  const review = async (kind: string, r: any, approve: boolean) => {
    const note = prompt((approve ? "核准" : "駁回") + "理由（至少 5 個字）");
    if (note === null) return;
    const ok = await run(() => call("attendance.review", { kind, id: r.id, expectedUpdatedAt: r.updated_at, approve, note }), approve ? "已核准" : "已駁回");
    if (ok) reload();
  };
  const trips = async (approve: boolean) => {
    const note = approve ? "" : prompt("退回理由（至少 5 個字）");
    if (note === null) return;
    const ok = await run(() => call("attendance.reviewTrips", { ids: data.trips.map((t: any) => t.id), approve, note }), approve ? "已確認出差打卡" : "已退回");
    if (ok) reload();
  };
  if (!data) return <Loading error={error} loading={loading} />;
  const actions = (kind: string) => (r: any) => <><button className="btn small" disabled={busy} onClick={() => review(kind, r, false)}>駁回</button> <button className="btn small primary" disabled={busy} onClick={() => review(kind, r, true)}>核准</button></>;
  return (
    <>
      <h3>請假（{data.leaves.length}）</h3>
      <Table rows={data.leaves} empty="沒有待審假單。" columns={[
        { key: "who", label: "申請人", render: r => lk.nameOf(r.account) }, { key: "t", label: "假別", render: r => r.leave_type + " " + r.hours + " 小時" },
        { key: "w", label: "時間", render: r => r.start_date.slice(5) + " " + r.start_time + "～" + r.end_date.slice(5) + " " + r.end_time },
        { key: "reason", label: "事由", hideSm: true }, { key: "a", label: "", render: actions("leave") },
      ]} />
      <h3>加班（{data.overtime.length}）</h3>
      <Table rows={data.overtime} empty="沒有待審加班。" columns={[
        { key: "who", label: "申請人", render: r => lk.nameOf(r.account) }, { key: "w", label: "時間", render: r => r.work_date.slice(5) + " " + r.plan_start + "–" + r.plan_end },
        { key: "reason", label: "事由" }, { key: "a", label: "", render: actions("overtime") },
      ]} />
      <h3>補卡（{data.corrections.length}）</h3>
      <Table rows={data.corrections} empty="沒有待審補卡。" columns={[
        { key: "who", label: "申請人", render: r => lk.nameOf(r.account) }, { key: "w", label: "時間", render: r => r.work_date.slice(5) + " " + (r.punch === "IN" ? "上班" : "下班") + " " + r.request_time },
        { key: "reason", label: "原因" }, { key: "a", label: "", render: actions("correction") },
      ]} />
      <div className="toolbar"><h3>出差打卡（{data.trips.length}）</h3><span className="spacer" />
        {data.trips.length > 0 && <><button className="btn small" disabled={busy} onClick={() => trips(false)}>全部退回</button><button className="btn small primary" disabled={busy} onClick={() => trips(true)}>全部確認</button></>}
      </div>
      <Table rows={data.trips} empty="沒有待確認的出差打卡。" columns={[
        { key: "who", label: "同仁", render: r => lk.nameOf(r.account) }, { key: "w", label: "時間", render: r => r.work_date.slice(5) + " " + (r.punch === "IN" ? "上班" : "下班") + " " + r.punch_time.slice(0, 5) },
        { key: "location", label: "地點" }, { key: "reason", label: "事由", hideSm: true },
      ]} />
    </>
  );
}

function Monthly() {
  const [month, setMonth] = useState(thisMonth());
  const { data, error, loading } = useLoad<any[]>("attendance.monthly", { month });
  return (
    <>
      <div className="toolbar"><input type="month" value={month} onChange={e => setMonth(e.target.value)} aria-label="月份" /></div>
      <Loading error={error} loading={loading && !data} />
      {data && <Table rows={data} columns={[
        { key: "name", label: "姓名" }, { key: "dept", label: "部門", hideSm: true }, { key: "days", label: "出勤天數", num: true },
        { key: "late", label: "遲到", num: true, render: r => <span className={r.late ? "red" : ""}>{r.late}</span> },
        { key: "early", label: "早退", num: true }, { key: "unapprovedOt", label: "未申請延時", num: true },
        { key: "leaveHours", label: "請假時數", num: true }, { key: "overtimeHours", label: "加班時數", num: true },
      ]} />}
    </>
  );
}

/**
 * 這台設備：目前的對外 IP、設備識別碼，以及打卡會不會算辦公室。
 * 公司 IP 設定：管理者在公司網路的每台打卡電腦上按「設為公司 IP」「登記這台設備」即可。
 */
function ThisDevice({ ip, w }: { ip: string; w: { data: any; reload: () => void } }) {
  const lk = useLookups();
  const key = deviceKey();
  const { busy, run } = useAction();
  const [open, setOpen] = useState(false);
  const admin = lk.can("admin");
  const addIp = async () => {
    if (!confirm("把 " + ip + " 設為公司 IP？\n請確認這台電腦現在連的是公司網路（不是手機熱點或家裡）。")) return;
    const r = await run(() => call("attendance.addOfficeIp", { ip }), "已加入公司 IP");
    if (r) w.reload();
  };
  const register = async () => {
    const name = prompt("幫這台設備取個名字（例如：櫃台桌機、Hazel 筆電）", w.data?.device_name || "");
    if (!name) return;
    const r = await run(() => call("attendance.registerDevice", { device_key: key, name }), "已登記這台設備");
    if (r) w.reload();
  };
  const d = w.data;
  if (!ip) return <p className="muted small">這台設備：抓不到對外 IP（可能被網路擋住），打卡會算出差。</p>;
  return (
    <div className="card small">
      <button type="button" className="linkish" onClick={() => setOpen(!open)}>
        這台設備：{d ? (d.office ? <Badge text="辦公室打卡" tone="green" /> : <Badge text="會算出差打卡" tone="yellow" />) : "檢查中…"} {open ? "▲" : "▼"}
      </button>
      {open && d && <div style={{ marginTop: 8 }}>
        <p>對外 IP：<b>{d.ip}</b> {d.ip_ok ? <Badge text="是公司 IP" tone="green" /> : <Badge text={d.office_ips_count ? "不是公司 IP" : "還沒設定公司 IP"} tone="red" />}</p>
        <p>設備：{d.device_ok ? <><Badge text="已登記" tone="green" /> {d.device_name}</> : <Badge text="未登記" tone="red" />}　<small className="muted">識別碼 {key}</small></p>
        {!d.office && <p className="muted">辦公室打卡要「公司 IP」和「已登記設備」兩個都符合。{admin ? "" : "請管理者在這台電腦上幫你設定。"}</p>}
        {admin && <div className="page-actions">
          {!d.ip_ok && <button className="btn small" disabled={busy} onClick={addIp}>把 {d.ip} 設為公司 IP</button>}
          {!d.device_ok && <button className="btn small primary" disabled={busy} onClick={register}>登記這台設備</button>}
        </div>}
      </div>}
    </div>
  );
}
