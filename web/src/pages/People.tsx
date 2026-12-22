import { useState } from "react";
import { call } from "../api";
import { ROLE_LABEL } from "../App";
import { Badge, Field, Loading, Modal, Page, RecordForm, SavingBadge, Table, useAction, useListSave, useLoad, useLookups } from "../ui";

/**
 * 人員：帳號中心來的人，姓名、帳號、部門、主管、類型以帳號中心為準（這裡只補地區、合約等人事資料）；
 * 沒有帳號中心帳號的人（外部協力、還沒開帳號）可以在這裡「新增人員」，資料全部在這裡維護。
 */
export default function People() {
  const lk = useLookups();
  const pList = useLoad<any[]>("people.list");
  const { data, error, loading, reload } = pList;
  const ls = useListSave(pList);
  const [draft, setDraft] = useState<any>(null);
  const [editing, setEditing] = useState<any | null | undefined>(undefined);
  const [kind, setKind] = useState("");
  const [showRemoved, setShowRemoved] = useState(false);
  const { busy, run } = useAction();
  const canEdit = lk.can("admin", "manager");
  const isNew = editing === null;
  const manual = isNew || editing?.source === "manual";
  const accountAdmin = !!lk.me.accountAdmin;
  const close = () => { setEditing(undefined); setDraft(null); };
  const sync = async () => {
    const r = await run(() => call<any>("people.sync"));
    if (r) { alert("已從帳號中心同步：新增 " + r.added + " 人、更新 " + r.updated + " 人"); reload(); lk.refresh(["people"]); }
  };
  const save = (input: any) => {
    const before = editing || null;
    // 密碼只送出、不留在畫面資料裡；有填密碼就是連帳號一起開
    const { password, role, ...v } = input;
    if (!before && password && !v.account) { alert("要設密碼、讓同仁登入，請填帳號"); return; }
    if (!before && !password && role && accountAdmin && v.account && !confirm("沒有填密碼，「" + v.name + "」不能登入，只會建立人事資料。確定嗎？")) return;
    if (password && password.length < 6) { alert("密碼至少 6 個字元"); return; }
    close();
    ls.save(before, before ? v : { kind: "正職", source: password ? null : "manual", office_role: password ? role || "staff" : null, ...v }, () => !before && password
      ? call("account.create", { record: v, password, role }) : before
      ? call("people.update", { id: before.id, expectedUpdatedAt: before.updated_at, patch: v })
      : call("people.create", { record: v }),
      { ok: "已儲存", quietReload: false, onSaved: rec => {
        lk.refresh(["people"]);
        if (rec?.restored) alert("「" + rec.name + "」以前在名單上，已經加回來，過去的紀錄也接得上。" + (rec.source === "manual" ? "" : "\n姓名、部門、主管以帳號中心為準。"));
      }, onFail: () => { setDraft(input); setEditing(before); } });
  };
  const remove = () => {
    const before = editing;
    if (!before) return;
    const note = before.source === "manual" ? "" : "\n\n這個人的帳號還在帳號中心；要停止他登入，請到帳號中心停用。之後同步也不會把他加回來；要加回來，按人員頁上方的「已刪除的人」。";
    if (!confirm("確定刪除「" + before.name + "」？過去的紀錄會保留。" + note)) return;
    close();
    ls.remove(before, () => call("people.delete", { id: before.id, expectedUpdatedAt: before.updated_at }), { ok: "已刪除", onDone: () => lk.refresh(["people"]) });
  };
  const resetPassword = async () => {
    const p = editing;
    const password = prompt("「" + p.name + "」（" + p.account + "）的新密碼，至少 6 個字元：");
    if (password === null) return;
    if (password.trim().length < 6) { alert("密碼至少 6 個字元"); return; }
    await run(() => call("account.resetPassword", { account: p.account, password }), "已重設「" + p.name + "」的密碼，請告訴本人");
  };
  const managers = lk.people.filter(p => p.active !== false && p.kind !== "派遣");
  const fields: Field[] = [
    ...(manual ? [
      { name: "name", label: "姓名", required: true } as Field,
      ...(isNew && accountAdmin ? [
        { name: "account", label: "登入帳號", hint: "英文小寫、數字或 . _ -；不需要登入的人可以空白" } as Field,
        { name: "password", label: "密碼", hint: "至少 6 個字元。填了就會開帳號；空白則只建立人事資料，不能登入" } as Field,
        { name: "role", label: "系統角色", type: "select", options: [["staff", "同仁"], ["manager", "主管"], ["accountant", "會計"], ["admin", "管理者"]], hint: "派遣人員一律是派遣角色" } as Field,
      ] : [{ name: "account", label: "帳號／識別碼（空白自動產生）", hint: "沒有帳號中心帳號的人，不能登入系統。以前刪除過的人，請按「已刪除的人」加回來" } as Field]),
      { name: "kind", label: "類型", type: "select", options: ["正職", "派遣"], required: true } as Field,
      { name: "dept", label: "部門" } as Field,
      { name: "manager_account", label: "主管", type: "select", options: [["", "（無）"], ...managers.map(p => [p.account, p.name] as [string, string])] } as Field,
      { name: "email", label: "Email", type: "email" } as Field,
    ] : []),
    { name: "phone", label: "電話" }, { name: "region", label: "地區" },
    { name: "rating", label: "評價（1–5）", type: "number" },
    { name: "contract_start", label: "合約開始", type: "date" }, { name: "contract_end", label: "合約結束", type: "date" },
    { name: "note", label: "備註", type: "textarea" },
  ];
  const rows = (data || []).filter(p => !kind || p.kind === kind);
  return (
    <Page title="人員" sub="有帳號中心帳號的人：姓名、部門、主管在帳號中心維護，按「從帳號中心同步」更新；這裡補地區、合約等人事資料。沒有帳號的人（外部協力等）用「新增人員」在這裡建立。"
      actions={canEdit && <>
        <button className="btn" onClick={sync} disabled={busy}>從帳號中心同步</button>
        <button className="btn" onClick={() => setShowRemoved(true)}>已刪除的人</button>
        <button className="btn primary" onClick={() => setEditing(null)}>＋ 新增人員</button>
      </>}>
      <div className="toolbar">
        <select value={kind} onChange={e => setKind(e.target.value)} aria-label="類型"><option value="">全部</option><option>正職</option><option>派遣</option></select>
        <span className="muted">{rows.length} 人</span><SavingBadge pending={ls.pending} />
      </div>
      <Loading error={error} loading={loading && !data} />
      {data && <Table rows={rows} onRow={canEdit ? ls.guard(p => setEditing(p)) : undefined} columns={[
        { key: "name", label: "姓名", render: p => <><b>{p.name}</b><small className="muted block">{p.source === "manual" ? "手動新增" : p.account}</small></> },
        { key: "kind", label: "類型" }, { key: "dept", label: "部門", hideSm: true },
        { key: "manager", label: "主管", hideSm: true, render: p => lk.nameOf(p.manager_account) },
        { key: "role", label: "新系統", render: p => p.source === "manual" ? <Badge text="無帳號" /> : p.office_role ? <Badge text={ROLE_LABEL[p.office_role] || p.office_role} tone="green" /> : <Badge text="未開通" tone="yellow" /> },
        ...(canEdit ? [{ key: "x", label: "", render: (p: any) => <button className="btn small" disabled={p._pending} onClick={e => { e.stopPropagation(); setEditing(p); }}>編輯</button> }] : []),
      ]} />}
      {showRemoved && <RemovedPeople onClose={() => setShowRemoved(false)} onRestored={() => { reload(); lk.refresh(["people"]); }} />}
      {editing !== undefined && (
        <Modal title={editing ? editing.name : "新增人員"} onClose={close}>
          {editing && !manual && <p className="muted small">姓名、帳號、部門、主管、類型來自帳號中心（{editing.account}・{editing.dept || "無部門"}・主管 {lk.nameOf(editing.manager_account) || "無"}），要改請到帳號中心，再按「從帳號中心同步」。</p>}
          {isNew && <p className="muted small">{accountAdmin ? "填帳號和密碼，存檔後同仁就能登入。" : "這裡建立的人不能登入；要讓新同仁登入，請帳號管理員在這裡新增並設密碼。"}</p>}
          <RecordForm key={(editing ? editing.id : "new") + (draft ? "-draft" : "")} initial={editing || undefined} seed={draft ? { ...(editing || { kind: "正職" }), ...draft } : (isNew ? { kind: "正職", ...(accountAdmin ? { role: "staff" } : {}) } : undefined)}
            onSubmit={save} onCancel={close} fields={fields}
            extra={editing && <div className="toolbar">
              {accountAdmin && editing.source !== "manual" && <button type="button" className="btn" disabled={busy} onClick={resetPassword}>重設密碼</button>}
              <button type="button" className="btn danger-link" onClick={remove}>刪除這個人</button></div>} />
        </Modal>
      )}
    </Page>
  );
}

/** 刪除過或停用的人：按「加回」恢復原本那筆，過去的紀錄接得上。 */
function RemovedPeople({ onClose, onRestored }: { onClose: () => void; onRestored: () => void }) {
  const { data, error, loading, reload } = useLoad<any[]>("people.removed");
  const { busy, run } = useAction();
  const restore = async (p: any) => {
    const r = await run(() => call<any>("people.restore", { id: p.id }), "已加回「" + p.name + "」");
    if (r) { reload(); onRestored(); }
  };
  return (
    <Modal title="已刪除的人" onClose={onClose}>
      <p className="muted small">加回後恢復原本那筆資料。這裡不會開帳號：帳號中心已停用的人，加回後仍不能登入。</p>
      <Loading error={error} loading={loading && !data} />
      {data && <Table rows={data} empty="沒有刪除或停用的人。" columns={[
        { key: "name", label: "姓名", render: p => <><b>{p.name}</b><small className="muted block">{p.source === "manual" ? "手動新增" : p.account}{p.dept ? "・" + p.dept : ""}</small></> },
        { key: "s", label: "狀態", render: p => <Badge text={p.is_deleted ? "已刪除" : "已停用"} /> },
        { key: "x", label: "", render: p => <button className="btn small" disabled={busy} onClick={() => restore(p)}>加回</button> },
      ]} />}
    </Modal>
  );
}
