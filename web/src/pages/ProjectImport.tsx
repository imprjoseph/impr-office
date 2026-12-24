import { useMemo, useState } from "react";
import { call } from "../api";
import { Modal, useAction } from "../ui";
import { matchesOf, parseProjects } from "../projectImport";

/**
 * 貼上清單批次建立專案。choice：new 新增、skip 略過、專案 id ＝ 系統裡已有這一案，只把編號改成清單上的。
 * 名稱相近但不相同的要由人判斷，沒選之前不能匯入，避免同一案建兩次。
 */
export function ProjectImport({ projects, onClose, onDone }: { projects: any[]; onClose: () => void; onDone: () => void }) {
  const [text, setText] = useState("");
  const [choices, setChoices] = useState<Record<string, string>>({});
  const { busy, run } = useAction();
  const { rows, bad } = useMemo(() => parseProjects(text), [text]);
  const list = useMemo(() => {
    const byCode = new Map(projects.map(p => [String(p.code).toLowerCase(), p]));
    const seen = new Set<string>();
    return rows.map((r, i) => {
      const key = r.code.toLowerCase(), same = byCode.get(key), repeated = seen.has(key);
      seen.add(key);
      return { ...r, key: i + "|" + r.code, same, repeated, matches: same || repeated ? [] : matchesOf(r, projects) };
    });
  }, [rows, projects]);
  const choiceOf = (r: typeof list[number]) => (r.same || r.repeated ? "skip" : choices[r.key] ?? (r.matches.length ? "" : "new"));
  const picked = list.map(r => ({ r, c: choiceOf(r) }));
  const undecided = picked.filter(x => !x.c).length;
  const links = picked.filter(x => x.c && x.c !== "new" && x.c !== "skip");
  const dupLink = links.length !== new Set(links.map(x => x.c)).size;
  const creating = picked.filter(x => x.c === "new").length;
  const go = async () => {
    const r = await run(() => call<any>("project.importMany", { rows: picked.filter(x => x.c !== "skip").map(({ r, c }) => ({ code: r.code, name: r.name, closed: r.closed, id: c === "new" ? null : c })) }));
    if (!r) return;
    alert("已新增 " + r.created + " 個專案" + (r.updated ? "，更新 " + r.updated + " 個專案的編號" : "") + "。");
    onDone();
  };
  // 要判斷的排前面，其餘照清單順序
  const ordered = [...picked].sort((a, b) => Number(!!b.r.matches.length) - Number(!!a.r.matches.length));
  return (
    <Modal title="貼上清單建立專案" wide onClose={onClose}>
      <p className="muted small">從 Excel 複製「案號、專案名稱」兩欄貼上，一行一案。「已結案」那一行以下的會建成已結案。PM、客戶、活動日期先空白，之後在專案裡補。</p>
      <textarea rows={list.length ? 4 : 10} value={text} onChange={e => { setText(e.target.value); setChoices({}); }} placeholder={"11601002\t世界腎臟日園遊會\n已結案\n11501001\t…"} aria-label="專案清單" style={{ width: "100%" }} />
      {bad.length > 0 && <p className="error">有 {bad.length} 行讀不懂，不會匯入：{bad.slice(0, 5).join("；")}</p>}
      {list.length > 0 && <>
        <p>讀到 <b>{list.length}</b> 案：新增 {creating}，更新編號 {links.length}，略過 {picked.filter(x => x.c === "skip").length}{undecided > 0 && <span className="red">，{undecided} 案要確認是不是已經在系統裡</span>}</p>
        <div className="table-wrap"><table><thead><tr><th>案件編號</th><th>專案名稱</th><th>狀態</th><th>處理方式</th></tr></thead>
          <tbody>{ordered.map(({ r, c }) => (
            <tr key={r.key}>
              <td>{r.code}</td><td>{r.name}</td><td style={{ whiteSpace: "nowrap" }}>{r.closed ? "已結案" : "進行中"}</td>
              <td>{r.same ? <span className="muted">編號已在系統：{r.same.name}</span> : r.repeated ? <span className="muted">清單裡編號重複，略過</span> :
                <select style={{ width: 200, maxWidth: "36vw" }} value={c} onChange={e => setChoices({ ...choices, [r.key]: e.target.value })} aria-label={"處理方式 " + r.code}>
                  {r.matches.length > 0 && <option value="">請確認…</option>}
                  <option value="new">新增專案</option>
                  {r.matches.map(m => <option key={m.id} value={m.id}>已有：{m.code} {m.name}（改編號）</option>)}
                  <option value="skip">略過</option>
                </select>}</td>
            </tr>))}</tbody></table></div>
      </>}
      {dupLink && <p className="error">有兩案選到同一個現有專案，請改選。</p>}
      <div className="modal-foot"><button className="btn" onClick={onClose}>取消</button>
        <button className="btn primary" disabled={busy || undecided > 0 || dupLink || !(creating + links.length)} onClick={go}>{busy ? "匯入中…" : "匯入 " + (creating + links.length) + " 案"}</button></div>
    </Modal>
  );
}
