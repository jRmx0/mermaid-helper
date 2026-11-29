// Drafts side panel (left): every draft grouped by project, with Pin, Archive, Delete, Rename and Export SVG.
// The pure helpers at the top are shared with the tests; mountPanel() is the only part that touches the DOM.

// Last path segment, for "C:\\Repos\\app" or "/home/me/app".
export const folderName = path => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

// Pinned first, then most recently changed (the daemon's order, kept here too after a client-side filter).
export const byPinThenChanged = (a, b) => (b.pinned - a.pinned) || b.changed.localeCompare(a.changed);

// [{ key, project, drafts }] for the rows to show, titles containing `query` (any case).
// Default view: drafts not archived; pinned ones of every project in one group first (key '', project null),
// the rest one group per project (key = project path). archived: only archived drafts, by project, pins not split out.
// Project groups are ordered by their most recently changed draft.
export function groupDrafts(drafts, { query = '', archived = false } = {}) {
  const q = query.trim().toLowerCase(), groups = new Map();
  drafts.filter(d => !!d.archived === archived && d.title.toLowerCase().includes(q)).forEach(d => {
    const key = !archived && d.pinned ? '' : d.project;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(d);
  });
  const newest = list => list.reduce((m, d) => d.changed > m ? d.changed : m, '');
  return [...groups].map(([key, list]) => ({ key, project: key || null, drafts: list.sort(byPinThenChanged) }))
    .sort((a, b) => (!b.key - !a.key) || newest(b.drafts).localeCompare(newest(a.drafts)));
}

// File name for an exported SVG: the title without characters Windows or macOS refuse.
export const svgName = title => (title.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').trim() || 'diagram') + '.svg';

// ---------- DOM ----------
const ICONS = {
  pin: '<path d="M15 4.5l-4 4l-4 1.5l-1.5 1.5l7 7l1.5 -1.5l1.5 -4l4 -4"/><path d="M9 15l-4.5 4.5"/><path d="M14.5 4l5.5 5.5"/>',
  rename: '<path d="M4 20h4l10.5 -10.5a2.828 2.828 0 1 0 -4 -4l-10.5 10.5v4"/><path d="M13.5 6.5l4 4"/>',
  export: '<path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2 -2v-2"/><path d="M7 11l5 5l5 -5"/><path d="M12 4l0 12"/>',
  archive: '<path d="M3 4m0 2a2 2 0 0 1 2 -2h14a2 2 0 0 1 2 2v0a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2z"/><path d="M5 8v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2 -2v-10"/><path d="M10 12l4 0"/>',
  check: '<path d="M5 12l5 5l10 -10"/>',
  blank: '',
  more: '<path d="M4 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/><path d="M18 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0"/>',
  delete: '<path d="M4 7l16 0"/><path d="M10 11l0 6"/><path d="M14 11l0 6"/><path d="M5 7l1 12a2 2 0 0 0 2 2h8a2 2 0 0 0 2 -2l1 -12"/><path d="M9 7v-3a1 1 0 0 1 1 -1h4a1 1 0 0 1 1 1v3"/>',
};
const icon = name => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name]}</svg>`;

// openId: the draft shown in this tab (null on /); setCurrent(id) when it changes. open(id) shows a draft in this tab.
// svgFor(draft) resolves to the SVG text to export. status(text) shows a message in the viewer's status chip.
export function mountPanel({ openId, open, svgFor, status }) {
  const $ = id => document.getElementById(id), panel = $('left-panel'), list = $('drafts-list');
  let drafts = [], renaming = null, pendingDelete = null, menuFor = null, archivedView = false;
  let folded = new Set();                                   // keys of collapsed groups, kept per browser
  try { folded = new Set(JSON.parse(localStorage.getItem('mh-groups') || '[]')); } catch {}
  const narrow = matchMedia('(max-width: 700px)');
  let stored = null;
  try { stored = localStorage.getItem('mh-panel'); } catch {}
  setOpen(stored ? stored === 'open' : !(innerWidth && narrow.matches));   // a hidden pane loads at width 0: not "narrow"

  function setOpen(open) {
    const t = $('panel-toggle');
    panel.classList.toggle('collapsed', !open);
    (open ? panel.querySelector('.panel-head') : $('top-left')).prepend(t);   // collapsed: the toggle lives in the top bar
    t.setAttribute('aria-expanded', open);
    t.title = open ? 'Hide drafts' : 'Show drafts';
    dispatchEvent(new Event('resize'));                     // the stage changed size: let the diagram refit
  }
  $('panel-toggle').onclick = () => {
    const open = panel.classList.contains('collapsed');
    setOpen(open);
    $('panel-toggle').focus();                              // moving the button dropped its focus
    try { localStorage.setItem('mh-panel', open ? 'open' : 'closed'); } catch {}
  };
  // Typing in the panel is text, not the viewer's shortcut keys (Backspace would delete notes).
  panel.addEventListener('keydown', e => { if (e.target.matches('input')) e.stopPropagation(); });
  // A plain click opens the draft in place; Ctrl/Cmd/Shift/middle click keep the link's own new-tab behaviour.
  list.addEventListener('click', e => {
    const a = e.target.closest('a[data-id]');
    if (!a || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    open(a.dataset.id, a.querySelector('.title').textContent);
  });
  $('drafts-search').oninput = draw;
  // The More button by the search box picks the view: active drafts, or only archived ones.
  const setView = archived => {
    archivedView = archived;
    $('drafts-more').classList.toggle('on', archived);    // marks that the list is not the usual one
    $('drafts-search').placeholder = archived ? 'Search archived' : 'Search titles';
    draw();
  };
  $('drafts-more').onclick = () => showMenu($('drafts-more'), [
    item(archivedView ? 'blank' : 'check', 'Active drafts', () => setView(false), !archivedView),
    item(archivedView ? 'check' : 'blank', 'Archived drafts', () => setView(true), archivedView),
  ]);
  // A group header folds its group.
  list.addEventListener('click', e => {
    const h = e.target.closest('button.project');
    if (!h) return;
    const key = h.dataset.group;
    folded.has(key) ? folded.delete(key) : folded.add(key);
    try { localStorage.setItem('mh-groups', JSON.stringify([...folded])); } catch {}
    draw();
    list.querySelector(`button.project[data-group="${CSS.escape(key)}"]`)?.focus();
  });

  const patch = (d, body) => fetch(`/api/drafts/${d.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then(async res => { if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message || `HTTP ${res.status}`); })
    .catch(e => status(`Cannot change "${d.title}": ${e.message}`));

  function button(name, label, onclick) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'act'; b.title = b.ariaLabel = label; b.innerHTML = icon(name); b.onclick = onclick;
    return b;
  }

  function row(d) {
    const li = document.createElement('li');
    li.className = 'draft' + (d.archived ? ' archived' : '') + (d.pinned ? ' pinned' : '');
    if (renaming === d.id) {
      const input = document.createElement('input');
      input.className = 'rename'; input.value = d.title; input.ariaLabel = 'New title';
      let done = false;
      const finish = save => {
        if (done) return;
        done = true; renaming = null;
        const title = input.value.trim();
        if (save && title && title !== d.title) patch(d, { title });
        draw();
        list.querySelector(`a[data-id="${d.id}"]`)?.focus();
      };
      input.onkeydown = e => {
        if (e.key === 'Enter') finish(true);
        if (e.key === 'Escape') { e.preventDefault(); finish(false); }
      };
      input.onblur = () => finish(true);
      li.append(input);
      return li;
    }
    const a = document.createElement('a');
    a.href = `/view/${d.id}`; a.dataset.id = d.id;          // a real link: Ctrl/Cmd+click and middle click open a new tab
    if (d.id === openId) a.setAttribute('aria-current', 'page');
    const title = document.createElement('span');
    title.className = 'title'; title.textContent = d.title;
    a.append(title);
    const acts = document.createElement('span');
    acts.className = 'acts';
    const more = button('more', 'More actions', () => openMenu(d, more));
    more.setAttribute('aria-haspopup', 'menu');
    acts.append(more);
    if (menuFor === d.id) li.classList.add('menu-open');
    li.append(a, acts);
    return li;
  }

  // One popover menu for the row More buttons and the view button. Outside click and Esc close it.
  const rowMenu = $('row-menu');
  let menuAnchor = null;
  // checked: undefined for a plain item, true/false for a radio item.
  function item(name, label, run, checked) {
    const b = document.createElement('button');
    b.type = 'button'; b.role = checked === undefined ? 'menuitem' : 'menuitemradio'; b.innerHTML = `<span>${icon(name)}${label}</span>`;
    if (checked !== undefined) b.ariaChecked = checked;
    b.onclick = () => { rowMenu.hidePopover(); run(); };
    return b;
  }
  function showMenu(anchor, items) {
    rowMenu.replaceChildren(...items);
    menuAnchor = anchor;
    rowMenu.showPopover();
    const r = anchor.getBoundingClientRect(), h = rowMenu.offsetHeight;
    rowMenu.style.left = Math.max(4, Math.min(r.left, innerWidth - rowMenu.offsetWidth - 4)) + 'px';
    rowMenu.style.top = (r.bottom + 4 + h > innerHeight ? Math.max(4, r.top - 4 - h) : r.bottom + 4) + 'px';
    (rowMenu.querySelector('[aria-checked="true"]') ?? rowMenu.querySelector('button')).focus();
  }
  function openMenu(d, anchor) {
    menuFor = d.id;
    anchor.closest('li').classList.add('menu-open');
    showMenu(anchor, [
      item('pin', d.pinned ? 'Unpin' : 'Pin', () => patch(d, { pinned: !d.pinned })),
      item('rename', 'Rename', () => { renaming = d.id; draw(); const r = list.querySelector('.rename'); r.focus(); r.select(); }),
      item('export', 'Export SVG', () => exportSvg(d)),
      item('archive', d.archived ? 'Unarchive' : 'Archive', () => patch(d, { archived: !d.archived })),
      item('delete', 'Delete…', () => askDelete(d)),
    ]);
  }
  rowMenu.addEventListener('toggle', e => {
    if (e.newState !== 'closed') return;
    const id = menuFor;
    menuFor = null;
    list.querySelector('.menu-open')?.classList.remove('menu-open');
    if (document.activeElement === document.body)            // Esc or outside click: back to the button that opened it
      (id ? list.querySelector(`a[data-id="${id}"]`)?.closest('li').querySelector('.act') : menuAnchor)?.focus();
  });
  rowMenu.addEventListener('keydown', e => {
    e.stopPropagation();                                    // not the viewer's shortcut keys
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const bs = [...rowMenu.querySelectorAll('button')], i = bs.indexOf(document.activeElement);
    bs[(i + (e.key === 'ArrowDown' ? 1 : -1) + bs.length) % bs.length].focus();
  });

  function draw() {
    const query = $('drafts-search').value, groups = groupDrafts(drafts, { query, archived: archivedView });
    const focused = document.activeElement?.closest?.('#drafts-list .draft') && document.activeElement;
    const keep = focused && [focused.closest('li').querySelector('a')?.dataset.id, focused.ariaLabel];
    list.replaceChildren(...groups.map(({ key, project, drafts: ds }) => {
      const g = document.createElement('li');
      g.className = 'group';
      const open = !folded.has(key) || !!query.trim();      // a search shows every match
      const h = document.createElement('button');
      h.type = 'button'; h.className = 'project'; h.dataset.group = key; h.setAttribute('aria-expanded', open);
      h.innerHTML = '<svg class="icon chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6l-6 6"/></svg>';
      h.append(Object.assign(document.createElement('span'), { textContent: project ? folderName(project) : 'Pinned' }));
      h.title = project ?? 'Pinned drafts of every project';
      const ul = document.createElement('ul');
      ul.hidden = !open;
      ul.append(...ds.map(row));
      g.append(h, ul);
      return g;
    }));
    $('drafts-empty').hidden = groups.length > 0;
    $('drafts-empty').textContent = query.trim() ? 'No drafts match.' : archivedView ? 'No archived drafts.' : 'No drafts yet.';
    if (keep) {                                             // a live redraw keeps keyboard focus on the same control
      const a = list.querySelector(`a[data-id="${keep[0]}"]`);
      (a?.closest('li').querySelector(`button[aria-label="${keep[1]}"]`) ?? a)?.focus();
    }
  }

  async function exportSvg(d) {
    try {
      const svg = await svgFor(d);
      const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
      Object.assign(document.createElement('a'), { href: url, download: svgName(d.title) }).click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (e) { status(`Cannot export "${d.title}": ${e?.message || e}`); }
  }

  const dialog = $('delete-dialog');
  function askDelete(d) {
    pendingDelete = d;
    $('delete-name').textContent = d.title;
    dialog.showModal();                                     // Esc closes it (cancel); focus starts on Cancel
    $('delete-cancel').focus();
  }
  $('delete-cancel').onclick = () => dialog.close();
  dialog.onclose = () => { pendingDelete = null; };
  $('delete-confirm').onclick = async () => {
    const d = pendingDelete;
    dialog.close();
    const res = await fetch(`/api/drafts/${d.id}`, { method: 'DELETE' }).catch(e => ({ ok: false, statusText: e.message }));
    if (!res.ok) status(`Cannot delete "${d.title}": ${res.status ?? ''} ${res.statusText}`);
  };

  return {
    setCurrent(id) { openId = id; draw(); },
    // A full list from the daemon (drafts event or load).
    update(next) {
      drafts = next;
      if (renaming && drafts.some(d => d.id === renaming)) return;   // keep the rename box; finishing it redraws
      renaming = null;
      draw();
    },
    async load() {
      const res = await fetch('/api/drafts?all=1', { cache: 'no-store' }).catch(() => null);
      if (res?.ok) this.update((await res.json()).drafts);
    },
  };
}
