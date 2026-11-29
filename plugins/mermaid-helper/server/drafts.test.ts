import { expect, test } from "bun:test";
// @ts-ignore plain JS served to the browser
import { ago, folderName, groupDrafts, svgName } from "./app/drafts.js";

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

test("ago gives short relative times", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  expect(ago("2026-11-29T11:59:30Z", now)).toBe("just now");
  expect(ago("2026-11-29T11:55:00Z", now)).toBe("5 min");
  expect(ago("2026-11-29T09:00:00Z", now)).toBe("3 h");
  expect(ago("2026-11-27T12:00:00Z", now)).toBe("2 d");
  expect(ago("2026-10-01T12:00:00Z", now, "en-GB")).toBe(new Date("2026-10-01T12:00:00Z").toLocaleDateString("en-GB", { dateStyle: "medium" }));
});

test("folderName and svgName", () => {
  expect(folderName("C:\\Repos\\app")).toBe("app");
  expect(folderName("/home/me/app/")).toBe("app");
  expect(svgName('a/b: "c"')).toBe("a_b_ _c_.svg");
  expect(svgName("  ")).toBe("diagram.svg");
});
