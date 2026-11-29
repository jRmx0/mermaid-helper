// Pure revision-list helpers, shared by the viewer and its tests (wiki/API.md: GET /api/drafts/<id>, `revision` event).

// The list with `entry` ({ rev, created, restoredFrom? }) added, or null when that revision is already known.
// Revisions only ever grow by one at the end, but a missed event (reconnect) may leave a gap, so keep the list sorted.
export function addRev(list, { rev, created, restoredFrom }) {
  if (list.some(r => r.rev === rev)) return null;
  return [...list, { rev, created, ...(restoredFrom ? { restoredFrom } : {}) }].sort((a, b) => a.rev - b.rev);
}

