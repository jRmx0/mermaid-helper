import { expect, test } from "bun:test";
// @ts-ignore plain JS served to the browser
import { errorResult } from "./app/lines.js";

// Mermaid line numbers below were taken from Mermaid 12.3.0 in a browser for these exact sources.
const fm = "---\nconfig:\n  theme: redux-dark-color\n---\n";
const jison = (line: number) => ({ message: `Parse error on line ${line}:\n...`, hash: { token: "LINK", loc: { first_line: line } } });
const line = (source: string, err: unknown) => errorResult(source, err).line;

test("frontmatter lines are added and the message follows", () => {
  expect(errorResult(fm + "flowchart LR\n  a --> b\n  b --> --> c\n", jison(3))).toEqual({ message: "Parse error on line 7:\n...", line: 7 });
});

test("blank lines after the frontmatter", () => {
  expect(line(fm + "\n\nflowchart LR\n  a --> b\n  b --> --> c\n", jison(3))).toBe(9);
});

test("%% comment lines are skipped, with or without frontmatter", () => {
  expect(line(fm + "flowchart LR\n  %% note\n  a --> b\n  b --> --> c\n", jison(3))).toBe(8);
  expect(line("%% top\nflowchart LR\n  a --> b\n  b --> --> c\n", jison(3))).toBe(4);
});

test("langium errors: line from the message", () => {
  expect(line(fm + 'pie\n  %% c\n  "a" : x\n', new Error("Parsing failed: Lexer error on line 2, column 9"))).toBe(7);
});

test("end-of-input errors stay on the last line", () => {
  expect(line(fm + "flowchart LR\n  a -- > [\n", jison(3))).toBe(6);
});

test("Mermaid's own positioned errors are already in source lines", () => {
  expect(line(fm + "flowchart LR\n  a@{ shape: nope }\n", { message: "bad shape", hash: { token: null, loc: { first_line: 6 } } })).toBe(6);
});

test("no line gives null", () => {
  expect(errorResult(fm + "nonsense\n", new Error("No diagram type detected"))).toEqual({ message: "No diagram type detected", line: null });
});
