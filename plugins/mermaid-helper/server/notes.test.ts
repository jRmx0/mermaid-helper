import { expect, test } from "bun:test";
// @ts-ignore plain JS served to the browser
import { diffIds, fromApi, merge, shownOn, toApi } from "./app/notes.js";
import { checkNotes } from "./validate.ts";

const base = { text: "", from: null, pointsTo: null, covers: [], nearest: null, rev: 1, collapsed: [], created: "2026-11-29T18:19:02.123Z" };
const viewer = [
  { ...base, id: "p", type: "pen", color: "#ef4444", points: [[0, 0], [5, 5], [9, 2]] },
  { ...base, id: "a", type: "arrow", color: "#60a5fa", points: [[1, 1], [20, 30]] },
  { ...base, id: "r", type: "rect", color: "#22c55e", points: [[30, 40], [10, 15.5]] },
  { ...base, id: "e", type: "ellipse", color: "#facc15", points: [[0, 0], [8, 4]], deleted: 2 },
  { ...base, id: "t", type: "text", color: "#f5f5f5", text: "hi", points: [[3, 20]] },
];

test("toApi writes exactly the fields the daemon accepts", () => {
  const api = viewer.map((n) => toApi(n, new Set(["a"])));
  expect(() => checkNotes(api)).not.toThrow();
  expect(api[1]).toMatchObject({ color: "blue", selected: true, geometry: { points: [[1, 1], [20, 30]] } });
  expect(api[2].geometry).toEqual({ x: 10, y: 15.5, w: 20, h: 24.5 });
  expect(api[4].geometry).toEqual({ x: 3, y: 10 });
  expect(api[0].selected).toBe(false);
});

test("fromApi undoes toApi (rect corners normalised)", () => {
  const back = viewer.map((n) => fromApi(toApi(n, new Set())));
  expect(back[2].points).toEqual([[10, 15.5], [30, 40]]);
  expect(back.filter((_: unknown, i: number) => i !== 2)).toEqual(viewer.filter((_, i) => i !== 2));
});

test("shownOn follows carry forward and soft delete", () => {
  const n = { rev: 2, deleted: 4 };
  expect([1, 2, 3, 4, 5].map((r) => shownOn(n, r))).toEqual([false, true, true, false, false]);
  expect(shownOn({ rev: 1 }, 9)).toBe(true);
});

test("diffIds finds added, removed and changed notes", () => {
  const a = [{ id: "x", v: 1 }, { id: "y", v: 1 }, { id: "z", v: 1 }];
  const b = [{ id: "x", v: 1 }, { id: "y", v: 2 }, { id: "w", v: 1 }];
  expect([...diffIds(a, b)].sort()).toEqual(["w", "y", "z"]);
});

test("merge keeps the other tab's list and this tab's changes", () => {
  const server = [{ id: "x", v: "server" }, { id: "y", v: "server" }, { id: "gone", v: "server" }, { id: "theirs", v: "new" }];
  const local = [{ id: "x", v: "old" }, { id: "y", v: "mine" }, { id: "mine", v: "new" }];
  // y edited here, mine drawn here, gone was drawn here then undone
  expect(merge(server, local, new Set(["y", "mine", "gone"]))).toEqual([
    { id: "x", v: "server" }, { id: "y", v: "mine" }, { id: "theirs", v: "new" }, { id: "mine", v: "new" },
  ]);
});
