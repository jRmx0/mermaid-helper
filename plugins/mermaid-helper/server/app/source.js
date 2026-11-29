// Source panel (right, read-only): the shown revision's source with Shiki highlighting, line numbers, the render-error
// line, a diff against the previous revision and Copy. The pure helpers at the top are shared with the tests.

// Line diff of a -> b (arrays of lines): [{ op: 'same' | 'add' | 'del', text, n }], n = line number in b (in a for 'del').
// Plain LCS table: sources are a few hundred lines at most.
export function lineDiff(a, b) {
  const L = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const out = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) { out.push({ op: 'same', text: b[j], n: ++j }); i++; }
    else if (i < a.length && (j === b.length || L[i + 1][j] >= L[i][j + 1])) out.push({ op: 'del', text: a[i], n: ++i });
    else out.push({ op: 'add', text: b[j], n: ++j });
  }
  return out;
}

// Source -> lines as numbered in API render results (a final newline adds no line).
export const toLines = source => source.replace(/\n$/, '').split('\n');

// Number of leading frontmatter lines ("---" through the closing "---"), 0 when there is none.
export function frontmatterLines(lines) {
  if (lines[0]?.trim() !== '---') return 0;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === '---');
  return end < 0 ? 0 : end + 1;
}

// Index of the line with the diagram keyword: the first one that is not blank or a %% comment, -1 when there is none.
export const keywordLine = lines => lines.findIndex(l => l.trim() && !l.trim().startsWith('%%'));

// Shiki's mermaid grammar matches only the diagram types it knows; any other (agentflow-beta) gets no colors at all.
// Then tokenize it as a flowchart, the closest syntax, and put the real keyword back. tok(lines, lang) -> token lines.
function tokBody(lines, tok) {
  const out = tok(lines, 'mermaid'), k = keywordLine(lines);
  if (k < 0 || new Set(out.flat().map(t => t.color)).size > 1) return out;
  const kw = lines[k].trim().split(/\s/)[0], swapped = lines.with(k, lines[k].replace(kw, 'flowchart'));
  const res = tok(swapped, 'mermaid');
  const t = res[k].find(t => t.content.includes('flowchart'));
  if (t) t.content = t.content.replace('flowchart', kw);
  return res;
}

// ---------- DOM ----------
const CDN = 'https://cdn.jsdelivr.net/npm/', SHIKI = '4.6.0', THEME = 'tokyo-night';
const esc = s => s.replace(/[&<>]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c]);

// Shiki core with the JavaScript regex engine (no WASM), only the two grammars and one theme.
function loadShiki() {
  return Promise.all([
    import(`${CDN}@shikijs/core@${SHIKI}/+esm`),
    import(`${CDN}@shikijs/engine-javascript@${SHIKI}/+esm`),
    import(`${CDN}@shikijs/langs@${SHIKI}/dist/mermaid.mjs`),
    import(`${CDN}@shikijs/langs@${SHIKI}/dist/yaml.mjs`),
    import(`${CDN}@shikijs/themes@${SHIKI}/dist/${THEME}.mjs`),
  ]).then(([core, engine, mermaid, yaml, theme]) => core.createHighlighterCore({
    themes: [theme.default], langs: [...mermaid.default, ...yaml.default], engine: engine.createJavaScriptRegexEngine({ forgiving: true }),
  }));
}

// draftId(): the draft shown in this tab now; reset() when another one opens. show(rev, source) on every revision change; error(rev, line) after each render.
export function mountSource({ draftId }) {
  const $ = id => document.getElementById(id), panel = $('right-panel'), code = $('source-code'), note = $('source-note');
  const prev = new Map();                                   // rev -> source, for the diff
  let rev = 0, source = '', errLine = null, diff = false, shiki = null, copyTimer;

  const narrow = matchMedia('(max-width: 1000px)');
  let stored = null;
  try { stored = localStorage.getItem('mh-source'); } catch {}
  setOpen(stored ? stored === 'open' : !(innerWidth && narrow.matches));
  function setOpen(open) {
    const t = $('source-toggle');
    panel.classList.toggle('collapsed', !open);
    if (open) panel.querySelector('.panel-head').prepend(t); else $('top-right').append(t);   // collapsed: in the top bar
    t.setAttribute('aria-expanded', open);
    t.title = open ? 'Hide source' : 'Show source';
    dispatchEvent(new Event('resize'));                     // the stage changed size: let the diagram refit
  }
  $('source-toggle').onclick = () => {
    const open = panel.classList.contains('collapsed');
    setOpen(open);
    $('source-toggle').focus();                             // moving the button dropped its focus
    try { localStorage.setItem('mh-source', open ? 'open' : 'closed'); } catch {}
    if (open) scrollToError();
  };

  // Highlighted HTML per line; plain text until Shiki is in, or for good when it cannot load.
  const highlight = lines => {
    if (!shiki) return lines.map(esc);
    const fm = frontmatterLines(lines);
    const tok = (part, lang) => part.length ? shiki.codeToTokensBase(part.join('\n'), { lang, theme: THEME }) : [];
    return [...tok(lines.slice(0, fm), 'yaml'), ...tokBody(lines.slice(fm), tok)].map(line => line.map(t =>
      `<span style="color:${t.color}${t.fontStyle & 1 ? ';font-style:italic' : ''}${t.fontStyle & 2 ? ';font-weight:600' : ''}">${esc(t.content)}</span>`).join(''));
  };
  const row = (op, n, html) => `<div class="src-line ${op}"${op !== 'del' ? ` data-n="${n}"` : ''}><span class="no">${n}</span><span class="code">${html || ' '}</span></div>`;

  function draw() {
    const lines = toLines(source), html = highlight(lines);
    $('source-diff').disabled = rev <= 1;
    $('source-diff').setAttribute('aria-pressed', diff && rev > 1);
    if (diff && rev > 1 && !prev.has(rev - 1)) { loadPrev(rev - 1); code.innerHTML = '<div class="src-wait">Loading rev ' + (rev - 1) + '…</div>'; return; }
    if (diff && rev > 1) {
      const old = toLines(prev.get(rev - 1)), oldHtml = highlight(old);
      code.innerHTML = lineDiff(old, lines).map(d => row(d.op, d.n, (d.op === 'del' ? oldHtml : html)[d.n - 1])).join('');
    } else code.innerHTML = lines.map((l, i) => row('same', i + 1, html[i])).join('');
    code.querySelector(`[data-n="${errLine}"]`)?.classList.add('err');
    scrollToError();
  }
  const scrollToError = () => code.querySelector('.err')?.scrollIntoView({ block: 'center' });

  async function loadPrev(n) {
    const id = draftId(), res = await fetch(`/api/drafts/${id}/revisions/${n}`, { cache: 'no-store' }).catch(() => null);
    if (id !== draftId()) return;                           // another draft opened meanwhile
    if (!res?.ok) { diff = false; note.textContent = `Cannot load rev ${n} for the diff.`; note.hidden = false; return draw(); }
    prev.set(n, (await res.json()).source);
    if (n === rev - 1) draw();
  }

  $('source-diff').onclick = () => { diff = !diff; draw(); };
  $('source-copy').onclick = async () => {
    const b = $('source-copy');
    let ok = await navigator.clipboard?.writeText(source).then(() => true, () => false);
    if (!ok) {                                              // Clipboard API refused (embedded browsers): the old way
      const t = Object.assign(document.createElement('textarea'), { value: source });
      document.body.append(t); t.select();
      ok = document.execCommand('copy');
      t.remove(); b.focus();
    }
    b.ariaLabel = b.title = ok ? 'Copied' : 'Copy failed';
    b.classList.toggle('fail', !ok);
    b.classList.toggle('done', ok);
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { b.ariaLabel = 'Copy'; b.title = "Copy this revision's full source"; b.classList.remove('done', 'fail'); }, 1500);
  };

  let loading = null;                                       // Shiki loads on the first show, not on the / page
  const load = () => loading ??= loadShiki().then(h => { shiki = h; draw(); }, e => {
    console.warn('mermaid-helper: Shiki did not load', e);
    note.textContent = 'Syntax highlighting is unavailable (cannot load Shiki from cdn.jsdelivr.net); showing plain text.';
    note.hidden = false;
  });

  return {
    show(r, s) {
      if (r !== rev) errLine = null;
      prev.set(r, s);
      rev = r; source = s; panel.hidden = $('source-toggle').hidden = false;
      load();
      draw();
    },
    error(r, line) {
      if (r !== rev || line === errLine) return;
      errLine = line;
      draw();
    },
    hide() { panel.hidden = $('source-toggle').hidden = true; },
    reset() { prev.clear(); rev = 0; source = ''; errLine = null; note.hidden = true; },   // the old text stays until show()
  };
}
