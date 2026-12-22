import { useState } from "react";
import { call, logout } from "../api";
import { CrudPage, Loading, Page, Table, Tabs, useAction, useLoad } from "../ui";
import { PROJECT_TYPES } from "./Projects";

export default function Admin() {
  const [tab, setTab] = useState("settings");
  return (
    <>
      <Tabs tabs={[["settings", "設定值"], ["migrate", "搬舊資料"], ["templates", "工作範本"], ["holidays", "假日"], ["devices", "打卡設備"], ["accounts", "帳號資料"], ["audit", "稽核紀錄"], ["ai", "AI 用量"]]} value={tab} onChange={setTab} />
      {tab === "settings" && <Settings />}
      {tab === "migrate" && <Migrate />}
      {tab === "templates" && <CrudPage title="工作範本（T-60）" sub="新專案或標案得標時，依活動日期自動產生這些工作；offset 以活動日為 T 日，T-60 填 -60。「適用類型」空白是通用工作（每種活動都會產生），有勾選的只在該類型的專案產生。" prefix="template" canWrite fields={[
        { name: "category", label: "工作分類", required: true }, { name: "title", label: "標準工作項目", required: true, full: true },
        { name: "offset_days", label: "期限（T 日加減天數）", type: "number", required: true }, { name: "priority", label: "重要性", type: "select", options: ["關鍵", "高", "中", "低"] },
        { name: "role", label: "建議負責角色" }, { name: "sort", label: "排序", type: "number" },
        { name: "project_types", label: "適用類型（不勾＝所有類型）", type: "multi", options: PROJECT_TYPES, full: true },
        { name: "done_criteria", label: "完成判斷", type: "textarea" }, { name: "tip", label: "實務提醒", type: "textarea" },
      ]} columns={[
        { key: "offset_days", label: "期限", render: t => "T" + (t.offset_days >= 0 ? "+" : "") + t.offset_days },
        { key: "types", label: "適用類型", render: t => t.project_types || "通用" },
        { key: "category", label: "分類" }, { key: "title", label: "工作項目" }, { key: "priority", label: "重要性", hideSm: true },
      ]} />}
      {tab === "holidays" && <CrudPage title="假日" sub="HOLIDAY 放假、WORKDAY 補班；沒列的日子依週一到週五判斷。" prefix="holiday" canWrite fields={[
        { name: "holiday_date", label: "日期", type: "date", required: true }, { name: "name", label: "名稱", required: true },
        { name: "kind", label: "類型", type: "select", options: [["HOLIDAY", "放假"], ["WORKDAY", "補班"]], required: true },
      ]} columns={[{ key: "holiday_date", label: "日期" }, { key: "name", label: "名稱" }, { key: "kind", label: "類型", render: h => h.kind === "WORKDAY" ? "補班" : "放假" }]} />}
      {tab === "devices" && <CrudPage title="打卡設備" sub="辦公室打卡要「辦公室 IP」加上這裡登記的設備；設備識別碼在該設備的考勤頁可以看到。" prefix="device" canWrite fields={[
        { name: "device_key", label: "設備識別碼", required: true, full: true }, { name: "name", label: "名稱（例如：櫃台桌機）" },
        { name: "registered_by", label: "登記人" }, { name: "active", label: "啟用", type: "checkbox" },
      ]} columns={[{ key: "name", label: "名稱" }, { key: "device_key", label: "識別碼" }, { key: "active", label: "啟用", render: d => d.active ? "是" : "否" }]} />}
      {tab === "accounts" && <Accounts />}
      {tab === "audit" && <Audit />}
      {tab === "ai" && <AiUsage />}
    </>
  );
}

function Settings() {
  const { data, error, loading, reload } = useLoad<any[]>("settings.list");
  const { busy, run } = useAction();
  const edit = async (s: any) => {
    const value = prompt(s.note || s.key, s.value ?? "");
    if (value === null) return;
    const r = await run(() => call("settings.update", { id: s.id, expectedUpdatedAt: s.updated_at, patch: { value } }), "已儲存");
    if (r) reload();
  };
  return (
    <Page title="設定值">
      <Loading error={error} loading={loading && !data} />
      {data && <Table rows={data} onRow={busy ? undefined : edit} columns={[{ key: "note", label: "說明" }, { key: "value", label: "設定值" }, { key: "key", label: "代號", hideSm: true }]} />}
    </Page>
  );
}

/** 把帳號中心的資料併進公司系統資料庫（只做一次）。 */
function Accounts() {
  const { data, error, loading } = useLoad<{ merged: boolean }>("account.status");
  const { busy, run } = useAction();
  const merge = async () => {
    if (!confirm("確定把帳號中心併入公司系統資料庫？\n\n完成後所有人（所有系統）都要重新登入一次，帳號密碼不變。")) return;
    const r = await run(() => call<any>("account.merge"));
    if (r) { alert("已合併 " + r.count + " 個帳號。請用原本的帳號密碼重新登入。"); logout(); }
  };
  return (
    <Page title="帳號資料" sub="帳號、密碼、各系統角色。同仁只能改自己的密碼；開帳號和重設密碼在「人員」頁。">
      <Loading error={error} loading={loading && !data} />
      {data && (data.merged
        ? <p>帳號資料已經在公司系統資料庫的「帳號」分頁，登入直接由本系統驗證。</p>
        : <div className="card"><p>帳號資料目前在另一個試算表「imPR 帳號中心」。合併後會放進公司系統資料庫的「帳號」分頁，其他系統照常使用，不必修改。</p>
          <p className="muted small">密碼是明碼，合併後能打開資料庫試算表的人都看得到，所以整個資料庫只能分享給管理者本人。</p>
          <button className="btn primary" disabled={busy} onClick={merge}>{busy ? "合併中…" : "合併帳號資料"}</button></div>)}
    </Page>
  );
}

function Audit() {
  const { data, error, loading } = useLoad<any[]>("audit.list");
  return (
    <Page title="稽核紀錄" sub="核准、付款、查看帳密等敏感操作。">
      <Loading error={error} loading={loading && !data} />
      {data && <Table rows={data} columns={[{ key: "t", label: "時間", render: a => (a.created_at || "").replace("T", " ").slice(0, 16) }, { key: "created_by", label: "操作者" }, { key: "action", label: "動作" }, { key: "detail", label: "內容", hideSm: true }]} />}
    </Page>
  );
}

function AiUsage() {
  const { data, error, loading } = useLoad<any>("ai.usage");
  return (
    <Page title="AI 用量">
      <Loading error={error} loading={loading && !data} />
      {data && <p>{data.month}：{data.jobs} 次，共 {data.tokens.toLocaleString()} tokens（上限 {data.limit.toLocaleString()}）。</p>}
    </Page>
  );
}

/** 搬舊資料：先試跑看報告，確認後正式搬。可重複執行，已搬過的會略過。 */
function Migrate() {
  const { data, error, loading, reload } = useLoad<any>("migration.status");
  const [result, setResult] = useState<any | null>(null);
  const { busy, run } = useAction();
  const go = async (dry: boolean) => {
    if (!dry && !confirm("確定要把舊資料正式寫進新系統？（已搬過的會自動略過，不會重複）")) return;
    setResult(null);
    const r = await run(() => call<any>("migration.run", { dry }), dry ? "試跑完成" : "搬資料完成");
    if (r) { setResult(r); reload(); }
  };
  return (
    <Page title="搬舊資料" sub="從舊系統的試算表讀資料寫進新系統。先按「試跑」看會搬多少、哪些人名對不上；確認後再按「正式搬」。可以重複執行，已經搬過的會略過。">
      <Loading error={error} loading={loading && !data} />
      {data && (
        <section className="card">
          <h2>資料來源</h2>
          <ul className="list">
            {data.sources.map((s: any) => (
              <li key={s.key}>{s.url ? <a href={s.url} target="_blank" rel="noreferrer"><b>{s.label}</b><span className="meta">開啟原試算表 ↗</span></a>
                : <a><b>{s.label}</b><span className="meta red">未設定試算表</span></a>}</li>
            ))}
          </ul>
          <p className="muted small">新系統目前有 {data.people} 位人員{data.people ? "" : "；執行時會先自動從帳號中心同步人員，舊資料的負責人才對得上"}。</p>
          <div className="page-actions">
            <button className="btn" disabled={busy} onClick={() => go(true)}>{busy ? "執行中…（可能要 1–3 分鐘）" : "試跑（不寫入）"}</button>
            <button className="btn primary" disabled={busy} onClick={() => go(false)}>正式搬</button>
          </div>
        </section>
      )}
      {result && (
        <section className="card">
          <h2>{result.dry ? "試跑結果（尚未寫入）" : "搬資料結果"}</h2>
          {result.synced && <p className="muted small">已先從帳號中心同步人員。</p>}
          <pre className="doc">{result.text}</pre>
        </section>
      )}
    </Page>
  );
}
