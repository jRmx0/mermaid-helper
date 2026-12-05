// mermaid-helper snapshot page: /snapshot/<id>/<rev> renders one revision at its natural size for a headless browser
// (daemon route .../image). It writes the layout facts as JSON into <script id="layout"> and its result into the title.
import { errorResult } from './lines.js';

const ELK = 'https://cdn.jsdelivr.net/npm/@mermaid-js/layout-elk@1.0.2/dist/mermaid-layout-elk.esm.min.mjs';
const LIGHT = /^\s*theme:\s*(redux-color|default|neutral|forest|base)\s*$/m;
const done = (facts) => {
  document.getElementById('layout').textContent = JSON.stringify(facts).replace(/</g, '\\u003c');
  document.title = facts.state;
};

// One rect per text line of a label, from the client rects of its text (several inline boxes on one line are merged).
function lines(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  const rows = [];
  for (const r of range.getClientRects()) {
    if (!r.width) continue;
    const row = rows.find(x => Math.abs(x.top - r.top) < r.height / 2);
    if (row) { row.left = Math.min(row.left, r.left); row.right = Math.max(row.right, r.right); }
    else rows.push({ top: r.top, left: r.left, right: r.right });
  }
  return rows.sort((a, b) => a.top - b.top);
}

function facts(svg, src) {
  const o = svg.getBoundingClientRect();
  const box = r => ({ x: Math.round(r.left - o.left), y: Math.round(r.top - o.top), w: Math.round(r.width), h: Math.round(r.height) });
  // offset of each label line's center from the element's center, in px: 0 means centered
  const offsets = (labelEl, r) => labelEl ? lines(labelEl).map(l => Math.round((l.left + l.right) / 2 - (r.left + r.width / 2))) : [];
  const srcIds = new Set([...src.matchAll(/^\s*subgraph\s+([\w-]+)/gm)].map(m => m[1]));
  const elements = [...svg.querySelectorAll('.node, .cluster')].map(el => {
    const r = el.getBoundingClientRect();
    const cluster = el.classList.contains('cluster') || srcIds.has(el.id);
    const labelEl = cluster ? el.querySelector('.cluster-label') : el.querySelector('.label, .nodeLabel');
    const id = el.id.match(/-flowchart-(.+)-\d+$/)?.[1] ?? el.id.replace(/^mh-snap-/, '');
    const label = (labelEl ?? el).textContent.replace(/\s+/g, ' ').trim();
    return { kind: cluster ? 'container' : 'node', id, label, box: box(r), labelLineOffsets: offsets(labelEl, r) };
  });
  return { width: Math.ceil(o.width), height: Math.ceil(o.height), elements };
}

const [, id, rev] = location.pathname.match(/^\/snapshot\/([a-z0-9-]{1,80})\/([1-9][0-9]*)$/) ?? [];
try {
  if (!id) throw new Error('Bad snapshot path.');
  const res = await fetch(`/api/drafts/${id}/revisions/${rev}`);
  const r = await res.json();
  if (!res.ok) throw new Error(r?.error?.message ?? `HTTP ${res.status}`);
  if (LIGHT.test(r.source)) document.body.classList.add('light');
  mermaid.registerLayoutLoaders((await import(ELK)).default);
  mermaid.initialize({ startOnLoad: false, suppressErrorRendering: true });
  let svg;
  try { ({ svg } = await mermaid.render('mh-snap', r.source, document.getElementById('offscreen'))); }
  catch (e) { done({ state: 'error', ...errorResult(r.source, e) }); throw e; }
  document.getElementById('diagram').innerHTML = svg;
  const el = document.querySelector('#diagram svg'), vb = el.viewBox.baseVal;
  if (vb?.width) { el.setAttribute('width', vb.width); el.setAttribute('height', vb.height); } // natural size, not width:100%
  await document.fonts.ready;
  done({ state: 'ok', ...facts(el, r.source) });
} catch (e) {
  if (!document.title.startsWith('error')) done({ state: 'error', message: String(e?.message ?? e), line: null });
}
