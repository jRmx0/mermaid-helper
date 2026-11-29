// mermaid-helper viewer. /view/<id> shows one draft and redraws it on every new revision;
// every tab (also /) answers the daemon's render requests for any draft, off-screen.
import { errorResult } from './lines.js';
import { COLORS, TEXT_SIZE, shownOn, toApi, fromApi, diffIds, merge } from './notes.js';
import { addRev } from './revisions.js';
import { mountPanel } from './drafts.js';
import { mountSource } from './source.js';

const NS = 'http://www.w3.org/2000/svg';
const ELK = 'https://cdn.jsdelivr.net/npm/@mermaid-js/layout-elk@1.0.2/dist/mermaid-layout-elk.esm.min.mjs';
const $ = id => document.getElementById(id);
const box = $('diagram'), offscreen = $('offscreen');
const idFromPath = () => location.pathname.match(/^\/view\/([a-z0-9-]{1,80})$/)?.[1] ?? null;
let draftId = idFromPath();                                 // changes when another draft opens in this tab (openDraft)

const showError = text => { $('error').textContent = text; $('error').hidden = !text; };
const showMessage = text => { $('message').textContent = text; $('message').hidden = !text; };
const showStatus = text => { $('status').textContent = text; $('status').hidden = !text; };

// ---------- Mermaid, one call at a time ----------
// Mermaid keeps global state while it renders, so visible redraws and render requests share one queue.
let queue = Promise.resolve(), svgCount = 0;
function mermaidRender(code) {
  const p = queue.then(() => mermaid.render('mh-svg-' + ++svgCount, code, offscreen));
  queue = p.catch(() => {});
  return p;
}

async function answerRender({ id, rev, source }) {
  let body;
  try { await mermaidRender(source); body = { state: 'ok' }; }
  catch (e) { body = { state: 'error', ...errorResult(source, e) }; }
  // Lost results only cost the agent a timeout; nothing to retry.
  fetch(`/api/drafts/${id}/revisions/${rev}/render`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
}

// ---------- Draft state ----------
// Containers that Mermaid can collapse with id@{ view: "collapsed" }: Agentflow flows and flowchart subgraphs.
// id by title, e.g. flow writer["Drafting Agent"] -> "Drafting Agent" => "writer"; subgraph one[Top] -> "Top" => "one";
// a bare "subgraph one" has the id as its title.
let src = '', rev = 0, flows = new Map(), flowIds = new Set(), pz;
const collapsed = new Set();
function setSource(s, r) {
  src = s; rev = r;
  sourcePanel.show(r, s);
  flows = new Map([...src.matchAll(/^\s*(?:flow|subgraph)\s+([\w-]+)\s*(?:\[\s*"?([^"\]]*?)"?\s*\])?\s*$/gm)].map(m => [m[2] ?? m[1], m[1]]));
  flowIds = new Set(flows.values());
  collapsed.forEach(id => flowIds.has(id) || collapsed.delete(id));   // a container the new revision dropped
  document.querySelectorAll('#menu .containers').forEach(el => el.hidden = !flowIds.size);
}

// focus: a toggled container to keep under the cursor. Otherwise the view (real zoom and pan) is kept, or fitted on first draw.
async function render(focus) {
  const code = src + '\n' + [...collapsed].map(id => `  ${id}@{ view: "collapsed" }`).join('\n');
  let svg;
  const id = draftId;
  try { ({ svg } = await mermaidRender(code)); if (id !== draftId) return; lastSvg = svg; }
  catch (e) {                                                   // keep the last good diagram on screen under the error
    if (id !== draftId) return;                                 // another draft opened meanwhile
    if (!pz) box.replaceChildren();                             // what is on screen is another draft's diagram
    const { message, line } = errorResult(src, e);
    sourcePanel.error(rev, line);
    showError(`Render failed${line ? ` at line ${line}` : ''} (rev ${rev}):\n${message}`);
    return;
  }
  showError('');
  sourcePanel.error(rev, null);
  const keep = pz && { zoom: pz.getSizes().realZoom, pan: pz.getPan() };
  pz?.destroy();
  box.innerHTML = svg;
  const el = box.querySelector('svg');
  el.removeAttribute('style');                                  // drop Mermaid's max-width so the SVG fills the viewport
  pz = svgPanZoom(el, { zoomScaleSensitivity: 0.25, minZoom: 0.1, maxZoom: 20, dblClickZoomEnabled: false, panEnabled: false, fit: true, center: true });
  markToggles(el);
  drawAnnotations();
  if (!keep) return fit();
  pz.zoom(pz.getZoom() / pz.getSizes().realZoom * keep.zoom);   // same real scale as before
  const target = focus && findTarget(el, focus.id);
  if (target) {                                                 // keep the toggled container under the cursor
    const r = target.getBoundingClientRect();
    pz.panBy({ x: focus.x - (r.left + r.width / 2), y: focus.y - (r.top + r.height / 2) });
  } else pz.pan(keep.pan);                                      // same scale and pan: diagram units land where they were
}

// ---------- Drafts panel ----------
// Export SVG: the open draft exports what is on screen (its revision and collapsed containers, without notes);
// any other draft renders its latest revision off-screen through the same queue.
let lastSvg = null;
const panel = mountPanel({
  openId: draftId,
  open: (id, title) => openDraft(id, true, title),
  status: showStatus,
  async svgFor(d) {
    if (d.id === draftId && lastSvg && !gone) return lastSvg;
    const res = await fetch(`/api/drafts/${d.id}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return (await mermaidRender((await res.json()).source)).svg;
  },
});

// ---------- Source panel ----------
const sourcePanel = mountSource({ draftId: () => draftId });

// ---------- Top bar and panel widths ----------
// Typing in the top bar (name, revision select) is not the viewer's shortcut keys.
$('topbar').addEventListener('keydown', e => e.stopPropagation());

// Draft name: shows the title (kept live from the drafts list) and renames the draft on Enter or leaving the field.
const nameBox = $('draft-name');
function showName(title) {
  document.title = title;
  if (document.activeElement !== nameBox) nameBox.value = title;
  nameBox.hidden = false;
}
nameBox.onkeydown = e => {
  if (e.key === 'Enter') nameBox.blur();
  if (e.key === 'Escape') { nameBox.value = document.title; nameBox.blur(); }
};
nameBox.onblur = async () => {
  const title = nameBox.value.trim();
  if (!title || title === document.title) return void (nameBox.value = document.title);
  const res = await fetch(`/api/drafts/${draftId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) })
    .catch(e => ({ ok: false, statusText: e.message }));
  if (res.ok) return showName(title);                       // the drafts event confirms it shortly
  nameBox.value = document.title;
  const body = res.json ? await res.json().catch(() => null) : null;
  showStatus(`Cannot rename: ${body?.error?.message || res.statusText}`);
};

// Side panels resize by dragging their inner edge (or arrow keys on it); the width is kept per browser.
for (const [id, dir] of [['left-panel', 1], ['right-panel', -1]]) {
  const p = $(id), grip = p.querySelector('.resizer'), key = 'mh-w-' + id;
  const setW = w => p.style.setProperty('--w', Math.round(Math.max(180, Math.min(innerWidth * 0.7, w))) + 'px');
  const save = () => { try { localStorage.setItem(key, p.offsetWidth); } catch {} dispatchEvent(new Event('resize')); };
  try { const w = +localStorage.getItem(key); if (w) setW(w); } catch {}
  grip.onpointerdown = e => {
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    grip.classList.add('dragging');
    const x0 = e.clientX, w0 = p.offsetWidth;
    grip.onpointermove = m => setW(w0 + dir * (m.clientX - x0));
    grip.onpointerup = grip.onpointercancel = () => { grip.onpointermove = grip.onpointerup = grip.onpointercancel = null; grip.classList.remove('dragging'); save(); };
  };
  grip.onkeydown = e => {
    const step = { ArrowLeft: -20, ArrowRight: 20 }[e.key];
    if (!step) return;
    e.preventDefault(); e.stopPropagation();                // arrows would pan the diagram
    setW(p.offsetWidth + dir * step);
    save();
  };
}

// ---------- Revisions ----------
// rev is the revision on screen, latest the newest one. Older revisions are read-only (ro): no note edits, no selection.
// A new revision is followed only while on the latest; otherwise the "newer revision available" chip appears.
let revs = [], latest = 0, nav = 0;
const ro = () => rev < latest;
const following = () => rev === latest;
function setRevs(list) { revs = list; latest = revs.at(-1)?.rev ?? 0; }
function updateBar() {
  $('revbar').hidden = !latest;
  $('rev').replaceChildren(...revs.toReversed().map(r => new Option(`rev ${r.rev}`, r.rev, false, r.rev === rev)));
  $('restore').hidden = $('newer').hidden = !ro();
  document.querySelectorAll('#tools button').forEach(b => { if (b.id !== 'undo' && b.id !== 'redo') b.disabled = ro(); });
  if (ro()) { closeText(false); draft = null; setTool('select'); }
  drawAnnotations();                                        // undo/redo state and selection marks follow ro()
}
// A revision from a live event ({ rev, created, restoredFrom?, source }).
function onRevision(r) {
  const was = following(), next = addRev(revs, r);
  if (!next) return;
  setRevs(next);
  if (was) { setSource(r.source, r.rev); render(); }
  updateBar();
}
// Show revision n. View (zoom, pan, collapsed containers) is kept, as for a live redraw.
async function goTo(n) {
  const t = ++nav, res = await fetch(`/api/drafts/${draftId}/revisions/${n}`, { cache: 'no-store' });
  if (!res.ok) return showStatus(`Cannot load rev ${n}: HTTP ${res.status}`);
  const r = await res.json();
  if (t !== nav || gone) return;                            // the user picked another revision meanwhile
  const next = addRev(revs, r);
  if (next) setRevs(next);
  setSource(r.source, r.rev);
  updateBar();
  await render();
}
$('rev').onchange = e => goTo(+e.target.value);
$('newer').onclick = () => goTo(latest);
$('restore').onclick = async () => {
  const res = await fetch(`/api/drafts/${draftId}/restore`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rev }) })
    .catch(e => ({ ok: false, statusText: e.message }));
  if (!res.ok) return showStatus(`Restore failed: ${res.status ?? ''} ${res.statusText}`);
  goTo((await res.json()).rev);                             // the new latest; its revision event may come before or after
};

async function loadDraft() {
  const res = await fetch(`/api/drafts/${draftId}`, { cache: 'no-store' });
  if (res.status === 404) { showMessage(`Draft ${draftId} not found.`); return null; }
  if (!res.ok) throw new Error(`Cannot load draft ${draftId}: HTTP ${res.status}`);
  return res.json();
}

// ---------- Events ----------
// EventSource retries by itself after a dropped stream; when it gives up (CLOSED), start a new one.
let api = null, gone = false, stream = null;
// Per-draft events (notes, revision) go only to streams opened for that draft, so opening another draft reconnects.
function connect() {
  stream?.close();
  const es = stream = new EventSource('/api/events' + (draftId ? `?draft=${draftId}` : ''));
  es.addEventListener('hello', async e => {
    const h = JSON.parse(e.data);
    if (api !== null && h.api !== api) return location.reload();   // a different daemon version: load its viewer
    const again = api !== null;
    api = h.api;
    showStatus('');
    panel.load();                                                 // first load, or catch up after a reconnect
    if (again && draftId && !gone && rev) {                       // revisions may have been saved while disconnected
      const id = draftId, d = await loadDraft().catch(() => null);
      if (d && id === draftId) {
        const was = following();
        setRevs(d.draft.revisions);
        if (was && latest > rev) { setSource(d.source, latest); render(); }
        updateBar();
        applyNotes(d.notes.seq, d.notes.notes);
      }
      if (dirty.size || selDirty) schedule(0);                  // edits made while the daemon was away
    }
  });
  es.addEventListener('notes', e => {
    const n = JSON.parse(e.data);
    if (n.id === draftId && !gone) applyNotes(n.seq, n.notes);
  });
  es.addEventListener('render', e => answerRender(JSON.parse(e.data)));
  es.addEventListener('revision', e => {
    const r = JSON.parse(e.data);
    if (r.id === draftId && !gone && rev) onRevision(r);
  });
  es.addEventListener('drafts', e => {
    const all = JSON.parse(e.data).drafts;
    panel.update(all);
    if (!draftId || gone || !rev) return;
    const d = all.find(x => x.id === draftId);
    if (d) showName(d.title);
    else { gone = true; showMessage('This draft was deleted.'); box.replaceChildren(); $('tools').hidden = $('revbar').hidden = nameBox.hidden = true; sourcePanel.hide(); pz = null; }
  });
  es.onerror = () => {
    if (es !== stream) return;                                    // replaced by openDraft
    showStatus('Daemon not reachable, reconnecting…');
    if (es.readyState === EventSource.CLOSED) setTimeout(() => es === stream && connect(), 2000);
  };
}

// ---------- Diagram interaction ----------
// Nothing drawn yet (no draft, or its first render failed): the diagram ignores the mouse.
box.addEventListener('pointerdown', e => { if (!pz) e.stopImmediatePropagation(); }, true);

// Expanded container: its title is clickable. Collapsed container: Mermaid draws a node with element id "<svg id>-<flow id>".
const collapsedNode = (el, id) => el.querySelector(`.node[id="${el.id}-${id}"]`);
function markToggles(el) {
  el.querySelectorAll('.cluster').forEach(c => {
    const id = flows.get(c.querySelector('.cluster-label')?.textContent.trim());
    if (id) Object.assign(c.querySelector('.cluster-label').dataset, { toggle: id, action: 'Collapse' });
  });
  flowIds.forEach(id => {
    const n = collapsedNode(el, id);
    if (n) Object.assign(n.dataset, { toggle: id, action: 'Expand' });
  });
  el.querySelectorAll('[data-toggle]').forEach(t => {
    const tip = document.createElementNS(NS, 'title');
    tip.textContent = `${t.dataset.action} (click)`;
    t.prepend(tip);
  });
}
const findTarget = (el, id) => collapsedNode(el, id) || el.querySelector(`[data-toggle="${id}"]`)?.closest('.cluster');

// ---------- Annotations ----------
// Stored in diagram coordinates (inside svg-pan-zoom's viewport group), so they follow pan and zoom.
// anns holds every note of the draft (deleted ones too), as viewer notes (see notes.js); only those shownOn(rev) are drawn.
let anns = [], undoStack = [], redoStack = [], tool = 'select', color = '#ef4444', selected = new Set(), editing = null, draft = null;
const uid = () => Math.random().toString(36).slice(2, 9);
const shown = () => anns.filter(a => shownOn(a, rev));

// ---------- Saving to the daemon ----------
// Edits mark note ids dirty; 300 ms after the last edit the whole list goes to PUT .../notes with the last seen seq.
// On 409 (another tab saved first) this tab's changed notes are merged into the returned list and sent again.
let seq = 0, dirty = new Set(), inflight = new Set(), selDirty = false, lastSel = '', saveTimer, saving = false;
const touch = ids => { ids.forEach(id => dirty.add(id)); schedule(); };
const schedule = (ms = 300) => { clearTimeout(saveTimer); saveTimer = setTimeout(flush, ms); };
const putNotes = (keepalive = false) => fetch(`/api/drafts/${draftId}/notes`, {
  method: 'PUT', keepalive, headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ seq, notes: anns.map(a => toApi(a, selected)) }),
});
async function flush() {
  if (gone || (!dirty.size && !selDirty)) return;
  if (saving) return schedule();
  saving = true; inflight = dirty; dirty = new Set(); selDirty = false;
  try {
    let res = await putNotes();
    while (res.status === 409) {                            // merge into the current list and try again
      const c = await res.json();
      applyNotes(c.seq, c.notes);
      res = await putNotes();
    }
    if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message || `HTTP ${res.status}`);
    seq = Math.max(seq, (await res.json()).seq);
    showStatus('');
  } catch (e) {
    inflight.forEach(id => dirty.add(id)); selDirty = true;  // keep the change; retried on the next edit or reconnect
    showStatus(`Notes not saved: ${e.message}`);
    if (e instanceof TypeError) schedule(2000);             // fetch failed: daemon down, try again soon
  } finally { inflight = new Set(); saving = false; }
}
// Closing the tab inside the debounce window: send what is pending without waiting for an answer.
addEventListener('pagehide', () => { if (draftId && !gone && (dirty.size || selDirty)) putNotes(true).catch(() => {}); });

// A newer list from the daemon (load, notes event, reconnect, 409): it replaces the local copy, except notes this tab
// changed and has not saved yet. Undo history from before would undo the other tab's work, so it is dropped.
function applyNotes(newSeq, list) {
  if (newSeq <= seq && anns.length) return;
  const mine = new Set([...dirty, ...inflight]);
  anns = merge(list.map(fromApi), anns, mine);
  seq = newSeq;
  if (!mine.size) { undoStack = []; redoStack = []; }
  const ids = new Set(anns.filter(a => shownOn(a, latest)).map(a => a.id));   // not shown(): an old revision keeps the selection
  selected = new Set([...selected].filter(id => ids.has(id)));
  if (editing && !ids.has(editing)) editing = null;
  drawAnnotations();
}

function commit(next) {
  const before = anns;
  undoStack.push(JSON.stringify(anns)); redoStack = [];
  anns = next; drawAnnotations(); touch(diffIds(before, anns));
}
function step(from, to) {
  if (!from.length || ro()) return;
  const before = anns;
  to.push(JSON.stringify(anns)); anns = JSON.parse(from.pop());
  selected = new Set(); editing = null; drawAnnotations(); touch(diffIds(before, anns));
}
const undo = () => step(undoStack, redoStack), redo = () => step(redoStack, undoStack);

const layer = () => {
  const vp = box.querySelector('.svg-pan-zoom_viewport');
  let g = vp.querySelector(':scope > #ann-layer');
  if (!g) { g = document.createElementNS(NS, 'g'); g.id = 'ann-layer'; vp.appendChild(g); }
  return g;
};
const toDiagram = e => {
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(layer().getScreenCTM().inverse());
  return [Math.round(p.x * 10) / 10, Math.round(p.y * 10) / 10];
};
const toScreen = ([x, y]) => new DOMPoint(x, y).matrixTransform(layer().getScreenCTM());
function arrowMarker(c) {
  const svg = box.querySelector('svg'), id = 'ann-arrow-' + c.slice(1);
  if (!svg.querySelector('#' + id)) {
    const m = document.createElementNS(NS, 'marker');
    Object.entries({ id, viewBox: '0 0 10 10', refX: 8, refY: 5, markerWidth: 5, markerHeight: 5, orient: 'auto-start-reverse' }).forEach(([k, v]) => m.setAttribute(k, v));
    m.innerHTML = `<path d="M1 1L9 5L1 9z" fill="${c}"/>`;
    (svg.querySelector('defs') || svg.insertBefore(document.createElementNS(NS, 'defs'), svg.firstChild)).appendChild(m);
  }
  return `url(#${id})`;
}
function shape(a) {
  const [p, q = p] = a.points, x = Math.min(p[0], q[0]), y = Math.min(p[1], q[1]), w = Math.abs(q[0] - p[0]), h = Math.abs(q[1] - p[1]);
  // About 3 px on screen at any zoom, so the width need not be stored.
  const attrs = { stroke: a.color, 'stroke-width': 3, 'vector-effect': 'non-scaling-stroke', fill: 'none', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' };
  let el;
  if (a.type === 'pen') { el = document.createElementNS(NS, 'path'); attrs.d = 'M' + a.points.map(pt => pt.join(' ')).join(' L'); }
  else if (a.type === 'arrow') { el = document.createElementNS(NS, 'line'); Object.assign(attrs, { x1: p[0], y1: p[1], x2: q[0], y2: q[1], 'marker-end': arrowMarker(a.color) }); }
  else if (a.type === 'rect') { el = document.createElementNS(NS, 'rect'); Object.assign(attrs, { x, y, width: w, height: h, rx: 4 }); }
  else if (a.type === 'ellipse') { el = document.createElementNS(NS, 'ellipse'); Object.assign(attrs, { cx: x + w / 2, cy: y + h / 2, rx: w / 2, ry: h / 2 }); }
  else if (a.type === 'text') {
    el = document.createElementNS(NS, 'text');
    a.text.split('\n').forEach((line, i) => {                // one tspan per line, 1.25em apart like the textarea
      const t = document.createElementNS(NS, 'tspan');
      t.setAttribute('x', p[0]);
      if (i) t.setAttribute('dy', '1.25em');
      t.textContent = line || ' ';
      el.appendChild(t);
    });
    Object.assign(attrs, { x: p[0], y: p[1], fill: a.color, stroke: 'none', 'font-size': TEXT_SIZE,'dominant-baseline': 'central', 'font-family': 'Inter, system-ui, sans-serif' });
  }
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  el.classList.add('ann');
  el.dataset.ann = a.id;
  if (a.type !== 'text') el.setAttribute('pointer-events', 'visibleStroke');
  if (selected.has(a.id) && !ro()) el.classList.add('ann-selected');
  if (a.rev < rev) el.setAttribute('opacity', 0.45);       // drawn on an older revision
  return el;
}
// "rev N" above the top-left of a note drawn on an older revision.
function revLabel(a) {
  const s = layer().getScreenCTM().a, [x, y] = bounds(a.points), t = document.createElementNS(NS, 'text');
  Object.entries({ x, y: y - (a.type === 'text' ? 14 : 6) / s, fill: a.color, opacity: 0.7, 'font-size': 11 / s, 'pointer-events': 'none',
                   'font-family': 'Inter, system-ui, sans-serif' }).forEach(([k, v]) => t.setAttribute(k, v));
  t.textContent = `rev ${a.rev}`;
  return t;
}
function drawAnnotations() {
  const sel = [...selected].sort().join();                  // the selection is saved too (Note.selected)
  if (sel !== lastSel) { lastSel = sel; selDirty = true; schedule(); }
  if (!pz || !box.querySelector('.svg-pan-zoom_viewport')) return;   // !pz: nothing drawn, or the last draft's SVG
  const g = layer(), list = shown();
  const kids = [...list.map(shape), ...list.filter(a => a.rev < rev).map(revLabel), ...(draft ? [shape(draft)] : [])];
  const ea = editing && !ro() && anns.find(a => a.id === editing);
  if (ea) kids.push(handles(ea));
  g.replaceChildren(...kids);
  document.getElementById('undo').disabled = ro() || !undoStack.length;
  document.getElementById('redo').disabled = ro() || !redoStack.length;
}

// Edit mode (double-click in Select and move): an arrow gets a handle on each end,
// other shapes get four corner handles that stretch the shape against the opposite corner.
const bounds = pts => {
  const xs = pts.map(p => p[0]), ys = pts.map(p => p[1]);
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
};
function handlePoints(a) {
  if (a.type === 'arrow') return a.points;
  const [x1, y1, x2, y2] = bounds(a.points);
  return [[x1, y1], [x2, y1], [x2, y2], [x1, y2]];          // clockwise, so the opposite corner is (i + 2) % 4
}
function handles(a) {
  const g = document.createElementNS(NS, 'g'), s = layer().getScreenCTM().a;
  if (a.type !== 'arrow') {                                  // dashed frame shows what the corners act on
    const [x1, y1, x2, y2] = bounds(a.points), f = document.createElementNS(NS, 'rect');
    Object.entries({ x: x1, y: y1, width: x2 - x1, height: y2 - y1, fill: 'none', stroke: '#818cf8',
                     'stroke-width': 1 / s, 'stroke-dasharray': `${4 / s} ${3 / s}`, 'pointer-events': 'none' }).forEach(([k, v]) => f.setAttribute(k, v));
    g.appendChild(f);
  }
  handlePoints(a).forEach(([x, y], i) => {
    const c = document.createElementNS(NS, 'circle');
    Object.entries({ cx: x, cy: y, r: 5 / s, fill: '#1e1d2a', stroke: '#818cf8', 'stroke-width': 2 / s }).forEach(([k, v]) => c.setAttribute(k, v));
    c.classList.add('handle');
    c.dataset.handle = i;
    g.appendChild(c);
  });
  return g;
}

function setTool(t) {
  if (ro() && t !== 'select') return;                       // old revision: no drawing
  tool = t;
  document.querySelectorAll('[data-tool]').forEach(b => b.classList.toggle('active', b.dataset.tool === t));
  box.classList.toggle('drawing', ['pen', 'arrow', 'rect', 'ellipse'].includes(t));
  box.classList.toggle('texting', t === 'text');
  if (t !== 'select') select(null);
}
// selected is a Set of note ids; edit mode (handles) only ever applies to one of them.
function select(id) { selected = new Set(id ? [id] : []); if (id !== editing) editing = null; drawAnnotations(); }
// Delete is soft: the note keeps its place in the list with `deleted` set to the latest revision.
function remove() {
  if (ro()) return;
  const ids = selected.size ? selected : new Set(shown().map(a => a.id));   // nothing selected: clear all (Undo brings it back)
  if (!ids.size) return;
  commit(anns.map(a => ids.has(a.id) ? { ...a, deleted: rev } : a));
  select(null);
}

// Middle mouse button pans, in every tool. Left button never pans (svg-pan-zoom's own panning stays off).
let mid = null;
box.addEventListener('mousedown', e => { if (e.button === 1) e.preventDefault(); });   // no browser autoscroll
box.addEventListener('pointerdown', e => {
  if (e.button !== 1) return;
  e.preventDefault();
  mid = { x: e.clientX, y: e.clientY };
  box.classList.add('panning');
  box.setPointerCapture(e.pointerId);
});
box.addEventListener('pointermove', e => {
  if (!mid) return;
  pz.panBy({ x: e.clientX - mid.x, y: e.clientY - mid.y });
  mid = { x: e.clientX, y: e.clientY };
});
box.addEventListener('pointerup', e => {
  if (e.button !== 1 || !mid) return;
  mid = null;
  box.classList.remove('panning');
});

// Select tool on a note: press selects it (Shift adds or removes it), drag moves every selected note,
// a quick second press on the same note opens edit mode.
let moving = null, lastPress = null;
box.addEventListener('pointerdown', e => {
  const el = e.button === 0 && tool === 'select' && !ro() && e.target.closest('[data-ann]');
  if (!el) return;
  const a = anns.find(x => x.id === el.dataset.ann);
  if (e.shiftKey) {
    selected.has(a.id) ? selected.delete(a.id) : selected.add(a.id);
    editing = null; lastPress = null;
    return drawAnnotations();
  }
  // Own double-click detection: a press redraws the note, so the browser never pairs the two clicks into a dblclick.
  const now = performance.now(), dbl = lastPress && lastPress.id === a.id && now - lastPress.t < 400;
  lastPress = dbl ? null : { id: a.id, t: now };
  if (dbl && a.type === 'text') return editText(a);
  if (dbl) { selected = new Set([a.id]); editing = a.id; }
  else if (!selected.has(a.id)) select(a.id);             // pressing an already selected note keeps the group
  const group = anns.filter(x => selected.has(x.id)).map(x => ({ x, orig: x.points.map(p => [...p]) }));
  moving = { group, start: toDiagram(e), before: JSON.stringify(anns), moved: false };
  box.setPointerCapture(e.pointerId);
  drawAnnotations();
});
box.addEventListener('pointermove', e => {
  if (!moving) return;
  const [x, y] = toDiagram(e), dx = x - moving.start[0], dy = y - moving.start[1], r = v => Math.round(v * 10) / 10;
  moving.group.forEach(({ x: a, orig }) => a.points = orig.map(([px, py]) => [r(px + dx), r(py + dy)]));
  moving.moved = true;
  drawAnnotations();
});
box.addEventListener('pointerup', e => {
  if (e.button !== 0 || !moving) return;
  if (moving.moved) { undoStack.push(moving.before); redoStack = []; drawAnnotations(); redrawn(moving.group.map(g => g.x.id)); }
  moving = null;
});

// Select tool on empty space: drag a selection box; notes fully inside it get selected (Shift adds to the selection).
// A press without a drag clears the selection.
const marqueeEl = document.getElementById('marquee');
let marquee = null;
box.addEventListener('pointerdown', e => {
  if (e.button !== 0 || tool !== 'select' || ro() || e.target.closest('[data-ann], .handle')) return;
  marquee = { x: e.clientX, y: e.clientY, add: e.shiftKey, base: new Set(e.shiftKey ? selected : []) };
  box.setPointerCapture(e.pointerId);
});
box.addEventListener('pointermove', e => {
  if (!marquee) return;
  const x1 = Math.min(marquee.x, e.clientX), y1 = Math.min(marquee.y, e.clientY);
  const x2 = Math.max(marquee.x, e.clientX), y2 = Math.max(marquee.y, e.clientY);
  if (x2 - x1 < 4 && y2 - y1 < 4) return;
  Object.assign(marqueeEl.style, { left: x1 + 'px', top: y1 + 'px', width: x2 - x1 + 'px', height: y2 - y1 + 'px' });
  marqueeEl.hidden = false;
  const inside = [...layer().querySelectorAll('[data-ann]')].filter(el => {
    const r = el.getBoundingClientRect();
    return r.left >= x1 && r.right <= x2 && r.top >= y1 && r.bottom <= y2;
  }).map(el => el.dataset.ann);
  selected = new Set([...marquee.base, ...inside]); editing = null;
  drawAnnotations();
});
box.addEventListener('pointerup', e => {
  if (e.button !== 0 || !marquee) return;
  if (marqueeEl.hidden && !marquee.add) select(null);     // plain click on empty space
  marqueeEl.hidden = true;
  marquee = null;
});

// Dragging an edit-mode handle reshapes the note.
let reshaping = null;
box.addEventListener('pointerdown', e => {
  const h = e.button === 0 && tool === 'select' && e.target.closest('.handle');
  if (!h) return;
  const a = anns.find(x => x.id === editing);
  reshaping = { a, i: +h.dataset.handle, orig: a.points.map(p => [...p]), corners: handlePoints(a), before: JSON.stringify(anns), moved: false };
  box.setPointerCapture(e.pointerId);
});
box.addEventListener('pointermove', e => {
  if (!reshaping) return;
  const p = toDiagram(e), { a, i, orig, corners } = reshaping;
  if (a.type === 'arrow') { a.points = orig.map(q => [...q]); a.points[i] = p; }
  else {
    const anchor = corners[(i + 2) % 4], from = corners[i];
    const f = k => Math.abs(from[k] - anchor[k]) < 0.01 ? 1 : (p[k] - anchor[k]) / (from[k] - anchor[k]);
    const fx = f(0), fy = f(1), r = v => Math.round(v * 10) / 10;
    a.points = orig.map(([x, y]) => [r(anchor[0] + (x - anchor[0]) * fx), r(anchor[1] + (y - anchor[1]) * fy)]);
  }
  reshaping.moved = true;
  drawAnnotations();
});
box.addEventListener('pointerup', e => {
  if (e.button !== 0 || !reshaping) return;
  const { a, moved, before } = reshaping;
  reshaping = null;
  drawAnnotations();
  if (moved) { undoStack.push(before); redoStack = []; redrawn([a.id]); }
});


box.addEventListener('pointerdown', e => {
  if (e.button !== 0 || tool === 'select') return;
  e.preventDefault();
  if (tool === 'text') return openText(e);
  const p = toDiagram(e);
  draft = { id: uid(), type: tool, color, points: tool === 'pen' ? [p] : [p, p] };
  box.setPointerCapture(e.pointerId);
});
box.addEventListener('pointermove', e => {
  if (!draft) return;
  const p = toDiagram(e);
  draft.type === 'pen' ? draft.points.push(p) : (draft.points[1] = p);
  drawAnnotations();
});
box.addEventListener('pointerup', e => {
  if (e.button !== 0 || !draft) return;
  const [p, q = p] = draft.points, size = Math.hypot(q[0] - p[0], q[1] - p[1]) * pz.getSizes().realZoom;
  const keep = draft.type === 'pen' ? draft.points.length > 2 : size > 4;   // ignore accidental clicks
  const done = draft; draft = null;
  if (!keep) return drawAnnotations();
  commit([...anns, newNote(done)]);
  redrawn([done.id]);
});
// A note as the API stores it (in viewer form); from, pointsTo, covers, nearest, rev and collapsed are set by redrawn().
const newNote = ({ id, type, color, points }, text = '') =>
  ({ id, type, color, text, points, from: null, pointsTo: null, covers: [], nearest: null, rev, collapsed: [], created: new Date().toISOString() });

const textInput = document.getElementById('text-input');
let textAt = null;
// Text tool: a click starts a new note. Select and move: a double-click on a text note edits it in place.
function openText(e) {
  closeText(true);                                          // a click while typing saves the open text first
  showText({ point: toDiagram(e), color });
}
function editText(a) {
  closeText(true);
  selected = new Set([a.id]); editing = null; drawAnnotations();
  layer().querySelector(`[data-ann="${a.id}"]`).style.visibility = 'hidden';   // the textarea replaces it while editing
  showText({ id: a.id, point: a.points[0], color: a.color }, a.text);
}
function showText(at, value = '') {
  textAt = at;
  const px = TEXT_SIZE * layer().getScreenCTM().a, s = toScreen(at.point);   // diagram units -> screen px
  at.lh = px * 1.25;
  Object.assign(textInput.style, { left: s.x + 'px', top: s.y - at.lh / 2 + 'px', color: at.color, fontSize: px + 'px', lineHeight: at.lh + 'px' });
  textInput.value = value;
  fitInput();
  textInput.hidden = false;
  setTimeout(() => { textInput.focus(); textInput.select(); });
}
function fitInput() {
  const lines = textInput.value.split('\n');
  textInput.cols = Math.max(8, ...lines.map(l => l.length + 2));
  textInput.style.height = lines.length * textAt.lh + 'px';
}
textInput.addEventListener('input', fitInput);
function closeText(keep) {
  if (textInput.hidden) return;
  const text = textInput.value.trim(), at = textAt;
  textInput.hidden = true;
  if (!at.id) {
    if (!keep || !text) return;
    const id = uid();
    commit([...anns, newNote({ id, type: 'text', color: at.color, points: [at.point] }, text)]);
    return redrawn([id]);
  }
  const old = anns.find(x => x.id === at.id);
  if (!old || !keep || text === old.text) drawAnnotations();   // redraw shows the hidden original again
  else if (!text) commit(anns.map(x => x.id === at.id ? { ...x, deleted: rev } : x));   // emptied: delete the note
  else { commit(anns.map(x => x.id === at.id ? { ...x, text } : x)); redrawn([at.id]); }
}
textInput.addEventListener('keydown', e => {
  e.stopPropagation();                                      // typed digits and letters are text, not shortcuts
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); closeText(true); }   // Shift+Enter adds a new line
  if (e.key === 'Escape') closeText(false);
});
textInput.addEventListener('blur', () => closeText(true));

// Colors
const palette = document.getElementById('palette'), swatch = document.getElementById('swatch');
const setColor = c => { color = c; swatch.style.background = c; palette.hidden = true; };
Object.entries(COLORS).forEach(([c, name]) => {
  const b = document.createElement('button');
  b.title = b.ariaLabel = name;
  b.innerHTML = `<span class="swatch" style="background:${c}"></span>`;
  b.onclick = () => setColor(c);
  palette.appendChild(b);
});
document.getElementById('color').onclick = () => palette.hidden = !palette.hidden;
setColor(color);

document.querySelectorAll('[data-tool]').forEach(b => b.onclick = () => setTool(b.dataset.tool));
document.getElementById('undo').onclick = undo;
document.getElementById('redo').onclick = redo;
document.getElementById('trash').onclick = remove;
// Tools are picked with the mouse or a shortcut key only: buttons never take keyboard focus, so no focus ring appears.
document.querySelectorAll('#tools button, #menu button').forEach(b => {
  b.tabIndex = -1;
  b.addEventListener('mousedown', e => e.preventDefault());
});

// Fill in what notes `ids` touch (from, pointsTo, covers, nearest) from the diagram as drawn now, so the agent can read
// them with no tab open; the note then belongs to this revision and these collapsed containers. Called on draw and edit.
function redrawn(ids) {
  const svg = box.querySelector('svg'), list = anns.filter(a => ids.includes(a.id));
  if (!svg || !list.length) return;
  // source id by label, e.g. ok["Accurate?"] -> "Accurate?" => "ok", a1(Compile) or b1{Approved?} alike (containers included);
  // a flowchart node's element id ("<svg id>-flowchart-a1-1") is the fallback when a label is not found, then the SVG element id.
  const srcIds = new Map([...src.matchAll(/([\w-]+)\s*[[({>]+\s*"?([^"\])}\n]*?)"?\s*[\])}]+/g)].map(m => [m[2], m[1]]));
  // sequence diagrams: participant U as User -> "User" => "U"
  src.matchAll(/^\s*(?:participant|actor)\s+([\w-]+)\s+as\s+(.+?)\s*$/gm).forEach(m => srcIds.set(m[2], m[1]));
  // Types without .node elements (sequence, gantt, ...): every text label is a target.
  const els = svg.querySelectorAll('.node, .cluster');
  const targets = els.length
    ? [...els].map(el => {
        const label = el.querySelector('.nodeLabel')?.textContent.trim() ?? '';
        const id = srcIds.get(label) ?? el.id.match(/-flowchart-(.+)-\d+$/)?.[1] ?? el.id;
        return { kind: el.classList.contains('cluster') || flowIds.has(id) ? 'container' : 'node', id, label, r: el.getBoundingClientRect() };
      })
    : [...svg.querySelectorAll('text')].filter(el => el.textContent.trim() && !el.closest('#ann-layer')).map(el => {
        const label = el.textContent.trim();
        return { kind: 'node', id: srcIds.get(label) ?? el.id, label, r: el.getBoundingClientRect() };
      });
  const mid = r => ({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
  const inside = (pt, r) => pt.x >= r.left && pt.x <= r.right && pt.y >= r.top && pt.y <= r.bottom;
  const ref = t => t ? { kind: t.kind, id: t.id, label: t.label } : null;
  const at = pt => ref(targets.filter(t => inside(pt, t.r)).sort((a, b) => a.r.width * a.r.height - b.r.width * b.r.height)[0]);
  const nearest = pt => ref(targets.filter(t => t.kind !== 'container')
    .map(t => ({ t, d: Math.hypot(pt.x - mid(t.r).x, pt.y - mid(t.r).y) })).sort((a, b) => a.d - b.d)[0]?.t);
  list.forEach(a => {
    const el = layer().querySelector(`[data-ann="${a.id}"]`);
    if (!el) return;
    const r = el.getBoundingClientRect();
    Object.assign(a, { rev, collapsed: [...collapsed], nearest: nearest(mid(r)), from: null, pointsTo: null, covers: [] });
    if (a.type === 'arrow') [a.from, a.pointsTo] = a.points.map(p => at(toScreen(p)));
    else if (a.type !== 'text') a.covers = targets.filter(t => inside(mid(t.r), r)).map(ref);
  });
  drawAnnotations();                                        // a note moved onto the latest revision loses its fading
  touch(ids);
}

// A click toggles a container or selects an annotation; a drag (pan) does neither.
let down;
box.addEventListener('pointerdown', e => down = { x: e.clientX, y: e.clientY });
box.addEventListener('click', e => {
  if (tool !== 'select' || !down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4) return;
  const hit = document.elementFromPoint(e.clientX, e.clientY) || e.target;   // pointer capture retargets clicks to #diagram
  if (hit.closest('.handle, [data-ann]')) return;           // selection itself is handled on pointerdown/up
  const t = hit.closest('[data-toggle]');
  if (!t) return;
  const id = t.dataset.toggle;
  collapsed.has(id) ? collapsed.delete(id) : collapsed.add(id);
  render({ id, x: e.clientX, y: e.clientY });
});

// Fit into the area above the toolbar (with a margin), not the whole window, so the toolbar never covers the diagram.
// Computed from the content's own bounding box and svg-pan-zoom's state, never from on-screen rectangles:
// svg-pan-zoom applies zoom and pan on the next animation frame, so screen rectangles would still show the old view.
function fit() {
  if (!pz || !box.clientWidth || !box.clientHeight) return;      // hidden pane: nothing to fit into
  pz.resize();
  const m = 16, left = m, top = m, right = box.clientWidth - m;
  const bottom = document.getElementById('tools').getBoundingClientRect().top - box.getBoundingClientRect().top - m;
  const b = box.querySelector('.svg-pan-zoom_viewport').getBBox();   // diagram and notes, in content units
  const s = Math.min((right - left) / b.width, (bottom - top) / b.height);   // screen px per content unit
  pz.zoom(s / (pz.getSizes().realZoom / pz.getZoom()));    // svg-pan-zoom's zoom is relative to its own base scale
  pz.pan({ x: (left + right) / 2 - (b.x + b.width / 2) * s, y: (top + bottom) / 2 - (b.y + b.height / 2) * s });
}
// svg-pan-zoom's zoom 1 is the fitted size; realZoom is the true scale against the SVG's own pixels
const actual = () => { if (!pz) return; pz.zoom(pz.getZoom() / pz.getSizes().realZoom); pz.center(); };

const menu = document.getElementById('menu');
const closeMenu = () => menu.hidden = true;
box.addEventListener('contextmenu', e => {
  e.preventDefault();
  menu.hidden = false;
  const x = Math.min(e.clientX, innerWidth - menu.offsetWidth - 4);
  const y = Math.min(e.clientY, innerHeight - menu.offsetHeight - 4);
  menu.style.left = x + 'px'; menu.style.top = y + 'px';
});
document.getElementById('fit').onclick = () => { fit(); closeMenu(); };
document.getElementById('actual').onclick = () => { actual(); closeMenu(); };
document.getElementById('reload').onclick = () => location.reload();   // F5 does the same natively; notes are on the daemon
// Layout changes a lot when every container toggles, so fit the result instead of keeping the old view.
const setAll = async on => { if (!flowIds.size) return; closeMenu(); flowIds.forEach(id => on ? collapsed.add(id) : collapsed.delete(id)); await render(); fit(); };
document.getElementById('collapse-all').onclick = () => setAll(true);
document.getElementById('expand-all').onclick = () => setAll(false);
addEventListener('pointerdown', e => {
  if (!menu.contains(e.target)) closeMenu();
  if (!e.target.closest('#palette, #color')) palette.hidden = true;
});
addEventListener('wheel', closeMenu, { passive: true });
addEventListener('blur', closeMenu);
addEventListener('resize', fit);
addEventListener('keydown', e => {
  if (!pz) return;
  const k = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape') { closeMenu(); palette.hidden = true; return select(null); }
  if (mod && k === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (mod && k === 'y') { e.preventDefault(); return redo(); }
  if (mod) return;
  const tools = { v: 'select', p: 'pen', a: 'arrow', r: 'rect', o: 'ellipse', t: 'text' };
  const step = 60, pan = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] }[e.key];
  if (tools[k]) setTool(tools[k]);
  else if (e.key === 'Delete' || e.key === 'Backspace') remove();
  else if (e.key === '1') { fit(); closeMenu(); }
  else if (e.key === '2') { actual(); closeMenu(); }
  else if (e.key === '3') setAll(true);
  else if (e.key === '4') setAll(false);
  else if (pan) { pz.panBy({ x: pan[0], y: pan[1] }); e.preventDefault(); }
});
// ---------- Start ----------
try {
  if (typeof mermaid === 'undefined' || typeof svgPanZoom === 'undefined') throw new Error('scripts missing');
  mermaid.registerLayoutLoaders((await import(ELK)).default);
  // Neutral: the diagram's own frontmatter sets the style. A parse error shows in #error, not as Mermaid's error graphic.
  mermaid.initialize({ startOnLoad: false, suppressErrorRendering: true });
} catch {
  showMessage('Cannot load Mermaid from cdn.jsdelivr.net. Check the internet connection, then reload the page.');
  throw new Error('mermaid-helper: CDN scripts did not load');
}
// t: the openDraft call this load belongs to; a newer one makes it stop.
let opening = 0;
async function showDraft(t) {
  if (!draftId) { document.title = 'mermaid-helper'; sourcePanel.hide(); return showMessage('No draft open.'); }
  // Not found or failed: clear what the previous draft left on screen (openDraft keeps it until the new one is drawn).
  const blank = () => { box.replaceChildren(); $('tools').hidden = $('revbar').hidden = nameBox.hidden = true; sourcePanel.hide(); };
  try {
    const d = await loadDraft();
    if (t !== opening) return;
    if (!d) return blank();
    showName(d.draft.title);
    setRevs(d.draft.revisions);
    setSource(d.source, latest);
    applyNotes(d.notes.seq, d.notes.notes);
    // A hidden browser pane has a 0x0 window, where svg-pan-zoom fails: wait until the page gets a size.
    while (!box.clientWidth || !box.clientHeight) await new Promise(r => addEventListener('resize', r, { once: true }));
    if (t !== opening) return;
    $('tools').hidden = false;
    await render();
    setTool('select');
    updateBar();
  } catch (e) { if (t === opening) { blank(); showError(String(e?.message || e)); } }
}

// Open another draft in this tab without reloading: save the notes of the one being left, reset the per-draft state, load.
// push: add a history entry (a click in the panel); false for Back/Forward, where the URL already changed.
// The top bar, toolbar and old diagram stay on screen until the new draft replaces them, so nothing flickers.
async function openDraft(id, push, title) {
  if (id === draftId) return;
  const t = ++opening;
  closeText(true);
  while (saving) await new Promise(r => setTimeout(r, 50));
  clearTimeout(saveTimer);
  await flush();
  if (t !== opening) return;
  if (dirty.size || selDirty) {                             // not saved: stay, so no note is lost
    if (!push) history.replaceState(null, '', location.origin + (draftId ? `/view/${draftId}` : '/'));
    return showStatus('Notes not saved yet, so the draft stays open. Try again in a moment.');
  }
  clearTimeout(saveTimer);
  if (push) history.pushState(null, '', id ? `/view/${id}` : '/');
  draftId = id; nav++; gone = false;
  anns = []; undoStack = []; redoStack = []; selected = new Set(); editing = null; draft = null;
  seq = 0; lastSel = '';
  src = ''; rev = 0; lastSvg = null; setRevs([]); collapsed.clear();
  pz?.destroy(); pz = null;                                 // the old SVG stays until render() replaces it; next draw fits
  showError(''); showMessage(''); showStatus('');
  if (title) showName(title);
  if (!id) { box.replaceChildren(); $('tools').hidden = $('revbar').hidden = nameBox.hidden = true; }
  sourcePanel.reset();
  panel.setCurrent(id);
  connect();
  await showDraft(t);
}
addEventListener('popstate', () => openDraft(idFromPath(), false));

connect();
showDraft(opening);

