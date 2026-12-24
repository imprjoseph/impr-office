/** 範本下載：Excel 匯入範本集中在這裡，同仁都能下載。 */
import { currentWork, downloadTemplate, quoteTemplate, taskTemplate, workTemplate } from "../importTemplates";
import { Loading, Page, todayIso, useLoad, useLookups } from "../ui";
import { downloadXlsx } from "../xlsx";

export default function Downloads() {
  const lk = useLookups();
  const cats = useLoad<string[]>("budget.categories");
  const work = useLoad<any[]>("template.list");
  const items: { title: string; text: string; ready?: boolean; go: () => void }[] = [
    { title: "專案工作匯入範本", text: "填好後到專案的「工作」頁，或新增專案時，按「從 Excel 匯入」。", go: () => downloadTemplate(taskTemplate()) },
    { title: "報價單品項匯入範本", text: "填好後到專案的「報價單與毛利」頁按「從 Excel 匯入」，由專案 PM 或財務角色匯入。", ready: !!cats.data, go: () => downloadTemplate(quoteTemplate(cats.data || [])) },
    { title: "工作範本匯入範本（空白）", text: "整理公司的標準工作用。填好後交給主管或管理者，在「系統設定 → 工作範本」匯入。", go: () => downloadTemplate(workTemplate()) },
    { title: "公司現有的工作範本", text: work.data ? "目前 " + work.data.length + " 項標準工作。可以直接在檔案裡修改，改完交給主管或管理者匯入更新。" : "目前系統裡的標準工作清單。", ready: !!work.data, go: () => downloadXlsx("工作範本_" + todayIso() + ".xlsx", currentWork(work.data || [])) },
  ];
  return (
    <Page title="範本下載" sub="每份 Excel 都附「填寫說明」頁；標示（範例）的列不會被匯入，可以留著。">
      <Loading error={cats.error || work.error} loading={false} />
      <div className="card table-wrap"><table><thead><tr><th>檔案</th><th></th></tr></thead><tbody>
        {items.map(i => (
          <tr key={i.title}><td><b>{i.title}</b><small className="muted block">{i.text}</small></td>
            <td className="num"><button className="btn" disabled={i.ready === false} onClick={i.go} aria-label={"下載" + i.title}>下載</button></td></tr>
        ))}
      </tbody></table></div>
      {lk.can("admin", "manager") && <p className="muted small">匯入工作範本：<a href="#/admin/templates">系統設定 → 工作範本</a></p>}
    </Page>
  );
}
