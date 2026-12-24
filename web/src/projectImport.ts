/** 貼上的專案清單（案號＋名稱，每行一案，從 Excel 複製貼上即可）轉成待匯入的列，並找出系統裡可能是同一案的專案。 */
export interface ProjectRow { code: string; name: string; closed: boolean }
export interface Match { id: string; name: string; code: string; score: number }

const norm = (s: string) => String(s || "").replace(/[\s_\-－＿・（）()&＆]+/g, "").toLowerCase();

/** 「已結案」之後的都算已結案，遇到「進行中」再切回來；標題列略過。讀不懂的行放在 bad。 */
export function parseProjects(text: string): { rows: ProjectRow[]; bad: string[] } {
  const rows: ProjectRow[] = [], bad: string[] = [];
  let closed = false;
  text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).forEach(line => {
    if (/^已結案/.test(line)) { closed = true; return; }
    if (/^(進行中|執行中|未結案)/.test(line)) { closed = false; return; }
    if (/^(案號|案件編號|編號)/.test(line)) return;
    const m = line.match(/^([A-Za-z0-9][A-Za-z0-9\-_.]*)[\s　]+(.+)$/);
    if (m && /\d/.test(m[1])) rows.push({ code: m[1], name: m[2].trim(), closed }); else bad.push(line);
  });
  return { rows, bad };
}

function similarity(a: string, b: string): number {
  const x = norm(a), y = norm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const grams = (s: string) => new Set(Array.from({ length: Math.max(1, s.length - 1) }, (_, i) => s.slice(i, i + 2)));
  const p = grams(x), q = grams(y);
  const common = [...p].filter(g => q.has(g)).length;
  return Math.min(0.99, common / Math.min(p.size, q.size) * 0.6 + (2 * common) / (p.size + q.size) * 0.4);
}

/** 系統裡名稱相近的專案，最像的在前（最多 3 個）。 */
export function matchesOf(row: ProjectRow, projects: any[]): Match[] {
  return projects.map(p => ({ id: p.id, name: p.name, code: p.code, score: similarity(row.name, p.name) }))
    .filter(m => m.score >= 0.45).sort((a, b) => b.score - a.score).slice(0, 3);
}
