import { KeyboardEvent, PointerEvent, useEffect, useRef, useState } from "react";

export type Place = "before" | "after";

/**
 * 表格列拖曳排序：按住把手上下拖，滑鼠與手指都能用；也可以用鍵盤 ↑↓ 一次移一格。
 * 搭配 Table 的 rowClass；每個 <tr> 要有 data-id（Table 會放）。
 */
export function useRowDrag(ids: string[], onMove: (id: string, targetId: string, place: Place) => void) {
  const [drag, setDrag] = useState<{ id: string; over: string | null; place: Place } | null>(null);
  const live = useRef<{ id: string; x: number; y: number; over: string | null; place: Place; frame: number } | null>(null);
  const stop = () => {
    if (live.current) cancelAnimationFrame(live.current.frame);
    live.current = null;
    setDrag(null);
  };
  useEffect(() => () => { if (live.current) cancelAnimationFrame(live.current.frame); }, []);

  // 手指現在在哪一列的上半或下半
  const look = () => {
    const d = live.current;
    const tr = d && document.elementFromPoint(d.x, d.y)?.closest<HTMLElement>("tr[data-id]");
    if (!d || !tr || !ids.includes(tr.dataset.id!)) return;
    const box = tr.getBoundingClientRect();
    const over = tr.dataset.id === d.id ? null : tr.dataset.id!;
    const place: Place = d.y < box.top + box.height / 2 ? "before" : "after";
    if (over !== d.over || place !== d.place) { d.over = over; d.place = place; setDrag({ id: d.id, over, place }); }
  };
  // 每一格畫面看一次；靠近畫面上下緣時自動捲動
  const tick = () => {
    const d = live.current;
    if (!d) return;
    const edge = 90, h = window.innerHeight;
    const dy = d.y < edge ? d.y - edge : d.y > h - edge ? d.y - (h - edge) : 0;
    if (dy) window.scrollBy(0, dy / 6);
    look();
    d.frame = requestAnimationFrame(tick);
  };

  const handle = (id: string, title: string) => (
    <button type="button" className="drag-handle" aria-label={"移動 " + title + "（按住拖曳，或按上下鍵）"} title="按住上下拖曳，可移動順序"
      onClick={e => e.stopPropagation()}
      onPointerDown={(e: PointerEvent<HTMLButtonElement>) => {
        if (e.button !== 0 || live.current) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        live.current = { id, x: e.clientX, y: e.clientY, over: null, place: "before", frame: 0 };
        live.current.frame = requestAnimationFrame(tick);
        setDrag({ id, over: null, place: "before" });
      }}
      onPointerMove={e => { if (live.current) { live.current.x = e.clientX; live.current.y = e.clientY; } }}
      onPointerUp={e => {
        if (live.current) { live.current.x = e.clientX; live.current.y = e.clientY; look(); }
        const d = live.current;
        stop();
        if (d && d.over) onMove(d.id, d.over, d.place);
      }}
      onPointerCancel={stop}
      onKeyDown={(e: KeyboardEvent) => {
        e.stopPropagation(); // 不要觸發整列的 Enter
        if (e.key === "Escape") { stop(); return; }
        if (e.key !== "ArrowUp" && e.key !== "ArrowDown") return;
        e.preventDefault();
        const target = ids[ids.indexOf(id) + (e.key === "ArrowUp" ? -1 : 1)];
        if (target) onMove(id, target, e.key === "ArrowUp" ? "before" : "after");
      }}>⠿</button>
  );
  const rowClass = (r: { id: string }) => !drag ? "" : r.id === drag.id ? "dragging" : r.id === drag.over ? "drop-" + drag.place : "";
  return { handle, rowClass };
}
