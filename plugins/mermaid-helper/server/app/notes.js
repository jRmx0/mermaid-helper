// Pure note helpers, shared by the viewer and its tests (wiki/API.md: Note, Notes rules).
// The viewer draws notes from `points` and a hex color; the daemon stores `geometry` and a color name.

export const COLORS = { '#ef4444': 'red', '#facc15': 'yellow', '#22c55e': 'green', '#60a5fa': 'blue', '#f5f5f5': 'white' };
const HEX = Object.fromEntries(Object.entries(COLORS).map(([h, n]) => [n, h]));
export const TEXT_SIZE = 16;                  // diagram units, as Mermaid's own labels
const HALF_LINE = TEXT_SIZE * 1.25 / 2;       // text is drawn from the middle of its first line
const r = v => Math.round(v * 10) / 10;

// Shown on revision n: drawn on or before it and not yet deleted then.
export const shownOn = (note, n) => note.rev <= n && !(note.deleted <= n);

// Viewer note -> API Note. `selected` is this tab's selection at save time.
export function toApi({ points, color, ...rest }, selected) {
  const [p, q = p] = points;
  const geometry =
    rest.type === 'pen' || rest.type === 'arrow' ? { points }
    : rest.type === 'text' ? { x: p[0], y: r(p[1] - HALF_LINE) }
    : { x: Math.min(p[0], q[0]), y: Math.min(p[1], q[1]), w: r(Math.abs(q[0] - p[0])), h: r(Math.abs(q[1] - p[1])) };
  return { ...rest, color: COLORS[color], geometry, selected: selected.has(rest.id) };
}

// API Note -> viewer note (geometry back to points, color name back to hex).
export function fromApi({ geometry: g, color, selected, ...rest }) {
  const points = g.points ?? (rest.type === 'text' ? [[g.x, r(g.y + HALF_LINE)]] : [[g.x, g.y], [r(g.x + g.w), r(g.y + g.h)]]);
  return { ...rest, color: HEX[color], points };
}

// Ids of notes added, removed or changed between two lists.
export function diffIds(before, after) {
  const was = new Map(before.map(n => [n.id, JSON.stringify(n)]));
  const ids = new Set(after.filter(n => was.get(n.id) !== JSON.stringify(n)).map(n => n.id));
  const now = new Set(after.map(n => n.id));
  before.forEach(n => now.has(n.id) || ids.add(n.id));
  return ids;
}

// Another tab saved `server`: keep it, except the notes this tab changed (`ids`), which win.
// A changed id missing from `local` was removed here (undo of a new note), so it is dropped.
export function merge(server, local, ids) {
  const mine = new Map(local.filter(n => ids.has(n.id)).map(n => [n.id, n]));
  const out = server.filter(n => !ids.has(n.id) || mine.has(n.id)).map(n => mine.get(n.id) ?? n);
  const known = new Set(server.map(n => n.id));
  mine.forEach((n, id) => known.has(id) || out.push(n));
  return out;
}
