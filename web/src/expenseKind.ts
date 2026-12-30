/**
 * 請款與報銷：看明細的支付方式判斷，不另存欄位（後端 expenseGroupsOf_ 用同一套規則）。
 * 請款＝請公司付錢出去：付給廠商，或同仁暫支款（先拿錢再去辦事）。
 * 報銷＝錢已經花了：同仁代墊、公司刷卡、暫借款（沖銷之前拿的暫支款）。
 */
export type Kind = "pay" | "reimb";
export type Group = "vendor" | "advance" | "reimb";
export const ADVANCE = "同仁暫支款", SETTLE = "暫借款", VENDOR = "付給廠商";
export const REIMB_METHODS = ["同仁代墊", "公司刷卡", SETTLE];

const groupOf = (m?: string | null): Group => (m === VENDOR || m === "付給供應商" ? "vendor" : m === ADVANCE ? "advance" : "reimb");
/** 這張單有哪幾種；正常只有一種，分開之前的舊單可能混在一起。 */
export function groupsOf(e: any): Group[] {
  let items: any[] | null = null;
  try { items = typeof e?.items === "string" ? JSON.parse(e.items) : e?.items; } catch { /* 格式錯就看表頭 */ }
  return [...new Set((Array.isArray(items) && items.length ? items.map(r => groupOf(r.pay_method)) : [groupOf(e?.payee)]))];
}
/** 列在哪一頁：純報銷的在報銷，其餘（含混在一起的舊單）在請款。 */
export const kindOfClaim = (e: any): Kind => { const g = groupsOf(e); return g.length === 1 && g[0] === "reimb" ? "reimb" : "pay"; };
export const hrefOf = (k: Kind) => (k === "reimb" ? "#/reimburse" : "#/expenses");
/** 畫面上的說法：資料裡的「暫借款」是沖銷之前拿的暫支款。 */
export const payLabel = (m: string) => (m === SETTLE ? "沖銷暫支款" : m);
