import { expect, test } from "bun:test";
// @ts-ignore plain JS served to the browser
import { lineDiff, toLines, frontmatterLines, keywordLine } from "./app/source.js";

const ops = (a: string[], b: string[]) => lineDiff(a, b).map((d: any) => `${d.op[0]}${d.n} ${d.text}`);

test("lineDiff marks added, removed and kept lines with their line numbers", () => {
  expect(ops(["a", "b", "c"], ["a", "x", "c", "d"])).toEqual(["s1 a", "d2 b", "a2 x", "s3 c", "a4 d"]);
});

test("lineDiff of equal, empty and fully replaced sources", () => {
  expect(ops(["a", "b"], ["a", "b"])).toEqual(["s1 a", "s2 b"]);
  expect(ops([], ["a"])).toEqual(["a1 a"]);
  expect(ops(["a"], [])).toEqual(["d1 a"]);
  expect(ops(["a"], ["b"])).toEqual(["d1 a", "a1 b"]);
});

test("lineDiff keeps every line of both sides", () => {
  const a = ["flowchart TD", "  A --> B", "  B --> C", "  C --> D"], b = ["flowchart LR", "  A --> B", "  C --> D", "  D --> E"];
  const d = lineDiff(a, b);
  expect(d.filter((x: any) => x.op !== "add").map((x: any) => x.text)).toEqual(a);
  expect(d.filter((x: any) => x.op !== "del").map((x: any) => x.text)).toEqual(b);
});

test("toLines drops only the final newline", () => {
  expect(toLines("a\nb\n")).toEqual(["a", "b"]);
  expect(toLines("a\n\n")).toEqual(["a", ""]);
});

test("frontmatterLines counts the --- block", () => {
  expect(frontmatterLines(["---", "config:", "  theme: dark", "---", "flowchart TD"])).toBe(4);
  expect(frontmatterLines(["flowchart TD", "---"])).toBe(0);
  expect(frontmatterLines(["---", "never closed"])).toBe(0);
});

test("keywordLine skips blank and %% comment lines", () => {
  expect(keywordLine(["", "%% note", "  agentflow-beta LR", "a --> b"])).toBe(2);
  expect(keywordLine(["", "%% only"])).toBe(-1);
});
