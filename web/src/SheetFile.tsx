import { useRef, useState } from "react";
import { Grid, XSheet, readGrids } from "./xlsx";
import { downloadTemplate } from "./importTemplates";

/** 選 Excel 檔與工作表。檔案在瀏覽器裡讀，不上傳到別的地方。 */
export function SheetFile({ onSheet, accepts, missing, template }: { onSheet: (g: Grid | null) => void; /** 這張工作表讀不讀得出東西 */ accepts: (g: Grid) => boolean; missing: string; template: () => XSheet[] }) {
  const input = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [sheets, setSheets] = useState<Grid[]>([]);
  const [at, setAt] = useState(0);
  const [err, setErr] = useState("");
  const pick = async (f?: File) => {
    if (input.current) input.current.value = "";
    if (!f) return;
    setErr(""); setName(f.name); setSheets([]); onSheet(null);
    try {
      const all = (await readGrids(f)).filter(accepts);
      if (!all.length) { setErr(missing); return; }
      setSheets(all); setAt(0); onSheet(all[0]);
    } catch (e) { setErr((e as Error).message || "讀不到這個檔案，請確認是 .xlsx"); }
  };
  return (
    <>
      <div className="toolbar">
        <button type="button" className="btn" onClick={() => input.current?.click()}>{name ? "換一個檔案" : "選擇 Excel 檔"}</button>
        <input ref={input} type="file" accept=".xlsx" hidden onChange={e => pick(e.target.files?.[0])} />
        {name && <span className="muted small">{name}</span>}
        {sheets.length > 1 && <select className="btn" value={at} onChange={e => { const i = Number(e.target.value); setAt(i); onSheet(sheets[i]); }} aria-label="工作表">
          {sheets.map((g, i) => <option key={i} value={i}>工作表：{g.name}</option>)}</select>}
        <span className="spacer" />
        <button type="button" className="btn" onClick={() => downloadTemplate(template())}>下載匯入範本</button>
      </div>
      {err && <p className="error">{err}</p>}
    </>
  );
}
