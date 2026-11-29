import { expect, test } from "bun:test";
// @ts-ignore plain JS served to the browser
import { addRev, revText } from "./app/revisions.js";

const t = "2026-11-29T18:19:02.123Z";

test("addRev appends a new revision and keeps the list sorted", () => {
  const list = [{ rev: 1, created: t }, { rev: 3, created: t }];
  expect(addRev(list, { rev: 2, created: t, restoredFrom: 1, source: "x" })).toEqual([
    { rev: 1, created: t }, { rev: 2, created: t, restoredFrom: 1 }, { rev: 3, created: t },
  ]);
  expect(list.length).toBe(2);
});

test("addRev ignores a revision it already has", () => {
  expect(addRev([{ rev: 1, created: t }], { rev: 1, created: t })).toBeNull();
});

test("revText shows position, local time and the restored mark", () => {
  const time = new Date(t).toLocaleString("en-GB", { dateStyle: "short", timeStyle: "medium" });
  expect(revText({ rev: 2, created: t }, 7, "en-GB")).toBe(`rev 2 of 7 · ${time}`);
  expect(revText({ rev: 4, created: t, restoredFrom: 1 }, 4, "en-GB")).toBe(`rev 4 of 4 · ${time} · restored from rev 1`);
});
