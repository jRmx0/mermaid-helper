import { expect, test } from "bun:test";
// @ts-ignore plain JS served to the browser
import { folderName, groupDrafts, svgName } from "./app/drafts.js";

const d = (id: string, project: string, changed: string, extra = {}) =>
  ({ id, title: id, project, changed, pinned: false, archived: false, ...extra });

test("groupDrafts groups by project, pinned first, then newest; groups by newest draft", () => {
  const list = [
    d("a1", "/p/a", "2026-11-01T00:00:00Z"),
    d("b1", "/p/b", "2026-11-03T00:00:00Z"),
    d("a2", "/p/a", "2026-11-02T00:00:00Z"),
    d("a3", "/p/a", "2026-10-01T00:00:00Z", { pinned: true }),
  ];
  expect(groupDrafts(list).map((g: any) => [g.project, g.drafts.map((x: any) => x.id)])).toEqual([
    ["/p/b", ["b1"]], ["/p/a", ["a3", "a2", "a1"]],
  ]);
});

test("groupDrafts hides archived unless asked and filters titles case-insensitively", () => {
  const list = [d("Alpha", "/p", "2026-11-01T00:00:00Z"), d("Beta", "/p", "2026-11-01T00:00:00Z", { archived: true })];
  expect(groupDrafts(list)[0].drafts.map((x: any) => x.id)).toEqual(["Alpha"]);
  expect(groupDrafts(list, { archived: true })[0].drafts.length).toBe(2);
  expect(groupDrafts(list, { query: " BET ", archived: true })[0].drafts.map((x: any) => x.id)).toEqual(["Beta"]);
  expect(groupDrafts(list, { query: "zzz" })).toEqual([]);
});


test("folderName and svgName", () => {
  expect(folderName("C:\\Repos\\app")).toBe("app");
  expect(folderName("/home/me/app/")).toBe("app");
  expect(svgName('a/b: "c"')).toBe("a_b_ _c_.svg");
  expect(svgName("  ")).toBe("diagram.svg");
});
