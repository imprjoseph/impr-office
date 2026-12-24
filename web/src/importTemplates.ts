import { QUOTE_SHEET_HEADER } from "./quoteImport";
import { TASK_SHEET_HEADER } from "./taskImport";
import { TEMPLATE_SHEET_HEADER } from "./templateImport";
import { PROJECT_TYPES, TASK_PRIORITIES } from "./constants";
import { todayIso } from "./ui";
import { XSheet, downloadXlsx } from "./xlsx";

// 匯入範本：第一張填資料、第二張是說明。欄名在說明裡加「」，匯入時才不會被當成表頭。「（範例）」開頭的列匯入時略過。
const guide = (rows: [string, string][]): XSheet => ({ name: "填寫說明", header: ["欄位", "怎麼填"], widths: [16, 80], rows });
export const taskTemplate = (): XSheet[] => [
  { name: "工作", header: TASK_SHEET_HEADER, widths: [32, 14, 12, 12, 14, 14, 10, 12, 36],
    rows: [["（範例）完成主視覺初稿", "視覺設計", "", "", { date: todayIso() }, { date: todayIso() }, "高", "未開始", "範例列不會匯入，可以留著"]] },
  guide([
    ["「工作項目」", "必填，一列一項。專案裡已有同名工作會略過。"],
    ["「工作分類」", "例如 視覺設計、場地規劃、餐飲伴手禮。"],
    ["「負責人」", "填系統裡的姓名或帳號；空白或找不到，由專案 PM 負責。"],
    ["「協辦人」", "填系統裡的姓名或帳號，可空白。"],
    ["「開始日」「截止日」", "2027/3/1、民國 116/3/1 或 3/1 都可以；只寫月日的取離活動日期最近的那一年。"],
    ["「重要性」", "關鍵、高、中、低；空白＝中。"],
    ["「狀態」", "未開始、進行中、待內部確認、待客戶確認、待廠商回覆、卡關、已完成、取消；空白＝未開始。"],
    ["「備註」", "可空白。"],
    ["一次最多", "300 項。"],
  ])];
export const quoteTemplate = (categories: string[]): XSheet[] => [
  { name: "報價項目", header: QUOTE_SHEET_HEADER, widths: [12, 28, 16, 32, 12, 8, 8, 12, 12, 18, 30],
    rows: [["場地", "（範例）國際會議廳", "全日", "含舞台、桌椅、場地清潔", 60000, 1, "日", 55000, 40000, "", "範例列不會匯入，可以留著"]] },
  guide([
    ["「科目」", categories.join("、") + "。空白或對不上的，匯入畫面可以再選。"],
    ["「項目」", "必填，一列一項。"],
    ["「規格」「說明」", "會印在給客戶的報價單上。"],
    ["「單價」「數量」「單位」", "對客戶的單價；總價由系統用單價 × 數量算，數量空白＝1。"],
    ["「優惠價」", "這一項優惠後的總金額（不是單價）；空白＝照總價。"],
    ["「預估成本」", "這一項的總成本，不會印在報價單上；主管核定後就是這一項可請款的金額。"],
    ["「供應商」", "填系統裡的供應商名稱；找不到會寫進內部備註。"],
    ["「內部備註」", "不會印在報價單上。"],
    ["一次最多", "300 項。"],
  ])];

const WORK_WIDTHS = [14, 36, 8, 10, 14, 30, 30, 40, 8];
const workGuide = () => guide([
  ["「工作分類」", "必填，例如 視覺設計、場地規劃。"],
  ["「標準工作項目」", "必填，一列一項。分類和項目都和系統裡相同的，會更新那一筆；沒有的才新增。"],
  ["「期限」", "以活動日為準加減的天數：活動前 60 天填 -60，活動後 7 天填 7，活動當天填 0。也可以寫 T-60、T+7。"],
  ["「重要性」", TASK_PRIORITIES.join("、") + "；新增時空白＝中。"],
  ["「建議負責角色」", "例如 PM、設計、場務，可空白。"],
  ["「適用類型」", "用頓號分隔：" + PROJECT_TYPES.join("、") + "。每種專案都要做的填「所有類型」。"],
  ["「完成判斷」「實務提醒」", "會帶進專案工作的備註，可空白。"],
  ["「排序」", "數字小的排前面；空白的新項目排在最後。"],
  ["更新時的空白格", "空白＝保留系統裡原本的內容，不會清掉。"],
  ["刪掉的列", "從檔案刪掉一列，不會刪除系統裡的範本；要刪請到「系統設定 → 工作範本」。"],
  ["一次最多", "500 項。"],
]);
export const workTemplate = (): XSheet[] => [
  { name: "工作範本", header: TEMPLATE_SHEET_HEADER, widths: WORK_WIDTHS,
    rows: [["視覺設計", "（範例）完成主視覺初稿", -45, "高", "設計", "論壇、記者會", "主辦確認", "範例列不會匯入，可以留著", null]] }, workGuide()];
/** 系統現有的工作範本，欄位和匯入範本相同，改完可以直接匯回來。 */
export const currentWork = (rows: any[]): XSheet[] => [
  { name: "工作範本", header: TEMPLATE_SHEET_HEADER, widths: WORK_WIDTHS,
    rows: rows.slice().sort((a, b) => (a.sort ?? 1e9) - (b.sort ?? 1e9)).map(t => [t.category, t.title, t.offset_days, t.priority, t.role, t.project_types || "所有類型", t.done_criteria, t.tip, t.sort]) },
  workGuide()];

export const downloadTemplate = (x: XSheet[]) => downloadXlsx(x[0].name + "匯入範本.xlsx", x);
