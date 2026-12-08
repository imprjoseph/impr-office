import { Dispatch, ReactNode, SetStateAction } from "react";

/**
 * 可編輯的表格：一列一筆，欄位直接在格子裡填。
 * 電腦上是表格；手機上每列變成一張卡片，格子前面顯示欄名。
 */
export interface GridCol<R> {
  key: string;
  label: string;
  /** 欄寬（例如 "7rem"）；不給就自動 */
  width?: string;
  num?: boolean;
  required?: boolean;
  cell: (row: R, set: (patch: Partial<R>) => void, index: number) => ReactNode;
}

export function GridEditor<R extends { _k: string }>({ rows, onChange, cols, newRow, addLabel, rowActions, footer, min = 1 }: {
  rows: R[];
  /** 直接給 useState 的 setter；每次修改都以最新的列為準，連續快速輸入不會互相蓋掉 */
  onChange: Dispatch<SetStateAction<R[]>>;
  cols: GridCol<R>[];
  /** 加一列時的預設值；拿到上一列，可以沿用專案、類別這類欄位 */
  newRow: (last: R | undefined) => R;
  addLabel?: string;
  /** 每列最後的額外按鈕（刪除以外） */
  rowActions?: (row: R, index: number) => ReactNode;
  footer?: ReactNode;
  min?: number;
}) {
  const set = (i: number) => (patch: Partial<R>) => onChange(rs => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const remove = (i: number) => onChange(rs => rs.filter((_, j) => j !== i));
  return (
    <div className="grid-edit">
      <div className="table-wrap">
        <table>
          <thead><tr><th className="gi">#</th>{cols.map(c => <th key={c.key} style={c.width ? { width: c.width } : undefined} className={c.num ? "num" : ""}>{c.label}{c.required && <span className="req">*</span>}</th>)}<th className="ga" /></tr></thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r._k}>
                <td className="gi" data-label="">{i + 1}</td>
                {cols.map(c => <td key={c.key} data-label={c.label} className={c.num ? "num" : ""}>{c.cell(r, set(i), i)}</td>)}
                <td className="ga">
                  {rowActions && rowActions(r, i)}
                  <button type="button" className="link danger" disabled={rows.length <= min} onClick={() => remove(i)} aria-label={"刪除第 " + (i + 1) + " 列"}>刪除</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="grid-foot">
        <button type="button" className="btn" onClick={() => onChange(rs => [...rs, newRow(rs[rs.length - 1])])}>{addLabel || "＋ 加一列"}</button>
        {footer}
      </div>
    </div>
  );
}

let seq = 0;
/** 每列的 React key（不存進資料庫） */
export const rowKey = () => "r" + Date.now().toString(36) + (seq++);
