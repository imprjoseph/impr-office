import { ReactNode, useState } from "react";
import { todayIso } from "./ui";

/** 專案屬於哪一年：案號開頭是民國年（11501002 → 115 → 2026）；其他編號（EVT-…）看活動日期，沒有就看建立日。 */
export function projectYear(p: any): string {
  const roc = String(p.code || "").match(/^(1\d{2})(?:\d{5}(?!\d)|[-_])/);
  return roc ? String(Number(roc[1]) + 1911) : String(p.start_date || p.created_at || "").slice(0, 4);
}

const byCode = (a: any, b: any) => String(a.code || "").localeCompare(String(b.code || ""), "en", { numeric: true });
const KEY = "impr_expense_year";

/**
 * 先選年度、再選專案。已選好的專案一定看得到：年度跟著它走；換年度時還沒改選之前，原本那案留在清單裡。
 * 新的一列沿用上次選的年度（記在這台設備；「全部年度」不記），第一次用是今年。
 */
export function ProjectPick({ projects, value, onPick, empty, label, children }: {
  projects: any[]; value: string; onPick: (id: string) => void; empty: string; label: string; children?: ReactNode;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const years = [...new Set(projects.map(projectYear).filter(Boolean))].sort().reverse();
  const current = projects.find(p => p.id === value);
  const saved = localStorage.getItem(KEY) || todayIso().slice(0, 4);
  const year = picked ?? (current ? projectYear(current) : years.includes(saved) ? saved : years[0] || "");
  const list = projects.filter(p => !year || projectYear(p) === year || p.id === value).sort(byCode);
  return <div className="proj-pick">
    <select value={year} onChange={e => { setPicked(e.target.value); if (e.target.value) localStorage.setItem(KEY, e.target.value); }} aria-label={label + "年度"}>
      {years.map(y => <option key={y} value={y}>{y} 年（{projects.filter(p => projectYear(p) === y).length} 案）</option>)}
      <option value="">全部年度</option>
    </select>
    <select value={value} onChange={e => onPick(e.target.value)} aria-label={label}>
      <option value="">{empty}</option>
      {list.map(p => <option key={p.id} value={p.id}>{p.code} {p.name}</option>)}
      {children}
    </select>
  </div>;
}
