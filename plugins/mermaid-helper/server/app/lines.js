// Pure helpers for render errors, shared by the viewer and its tests.

// Before parsing, Mermaid 12 drops the frontmatter (with blank lines after it), then `%%` comment lines,
// then leading whitespace (its cleanupComments), so its line numbers count only what is left.
// shortcut: multi-line %%{init}%% directives are not tracked; recheck this when bumping Mermaid.
const FRONTMATTER = /^-{3}\s*[\n\r](.*?)[\n\r]-{3}\s*[\n\r]+/s;
const COMMENT = /^\s*%%(?!{)[^\n]+\n?/gm;

// Mermaid error -> { message, line }: line is 1-based within the full source (frontmatter included), or null.
export function errorResult(source, err) {
  const message = String(err?.message ?? err ?? "Render failed.");
  const n = err?.hash?.loc?.first_line ?? Number(message.match(/\bline (\d+)/i)?.[1]);
  if (!Number.isInteger(n) || n < 1) return { message, line: null };
  // Mermaid's own positioned errors (flowchart shape errors, token null) already count every source line.
  const line = err?.hash && err.hash.token === null ? n : sourceLine(source, n);
  return { message: message.replace(/\bline \d+/i, `line ${line}`), line };
}

// Line n of the text Mermaid parsed -> line in the full source.
export function sourceLine(source, n) {
  const fm = source.match(FRONTMATTER)?.[0] ?? "";
  const body = source.slice(fm.length);
  const cuts = [];
  const kept = body.replace(COMMENT, (m, at) => (cuts.push([at, m.length]), ""));
  let off = kept.length - kept.trimStart().length;      // start of parsed line 1, in `kept`
  for (let i = 1; i < n; i++) {
    const nl = kept.indexOf("\n", off);
    if (nl < 0) break;                                   // past the end (EOF errors): stay on the last line
    off = nl + 1;
  }
  for (const [at, len] of cuts) if (at <= off) off += len; // back to an offset in `body`
  const line = (fm.match(/\n/g)?.length ?? 0) + (body.slice(0, off).match(/\n/g)?.length ?? 0) + 1;
  return Math.min(line, source.trimEnd().split("\n").length); // end-of-input errors point past the last line
}
