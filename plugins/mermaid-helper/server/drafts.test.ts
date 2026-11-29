import { expect, test } from "bun:test";
// @ts-ignore plain JS served to the browser
import { folderName, groupDrafts, svgName } from "./app/drafts.js";

const d = (id: string, project: string, changed: string, extra = {}) =>
  ({ id, title: id, project, changed, pinned: false, archived: false, ...extra });

const shape = (gs: any[]) => gs.map((g: any) => [g.key, g.drafts.map((x: any) => x.id)]);

test("groupDrafts puts pinned drafts of every project in their own group first, the rest by project, newest first", () => {
  const list = [
    d("a1", "/p/a", "2026-11-01T00:00:00Z"),
    d("b1", "/p/b", "2026-11-03T00:00:00Z"),
    d("a2", "/p/a", "2026-11-02T00:00:00Z"),
    d("a3", "/p/a", "2026-10-01T00:00:00Z", { pinned: true }),
    d("b2", "/p/b", "2026-09-01T00:00:00Z", { pinned: true }),
  ];
  expect(shape(groupDrafts(list))).toEqual([["", ["a3", "b2"]], ["/p/b", ["b1"]], ["/p/a", ["a2", "a1"]]]);
  expect(groupDrafts(list)[0].project).toBe(null);
});

test("groupDrafts shows either active or only archived drafts and filters titles case-insensitively", () => {
  const list = [d("Alpha", "/p", "2026-11-01T00:00:00Z"), d("Beta", "/p", "2026-11-01T00:00:00Z", { archived: true, pinned: true })];
  expect(shape(groupDrafts(list))).toEqual([["/p", ["Alpha"]]]);
  expect(shape(groupDrafts(list, { archived: true }))).toEqual([["/p", ["Beta"]]]);   // pins are not split out here
  expect(shape(groupDrafts(list, { query: " BET ", archived: true }))).toEqual([["/p", ["Beta"]]]);
  expect(groupDrafts(list, { query: "zzz" })).toEqual([]);
});


test("folderName and svgName", () => {
  expect(folderName("C:\\Repos\\app")).toBe("app");
  expect(folderName("/home/me/app/")).toBe("app");
  expect(svgName('a/b: "c"')).toBe("a_b_ _c_.svg");
  expect(svgName("  ")).toBe("diagram.svg");
});
