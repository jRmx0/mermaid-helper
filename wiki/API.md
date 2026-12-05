# API contract

The storage layout and HTTP/SSE API of the viewer daemon. The daemon ([issue 10](https://github.com/jRmx0/mermaid-helper/issues/10)), the MCP adapter and the viewer are built against this page. It follows the [Design](Design.md); where the design is silent, the choice is marked *(builder's call)*.

API version: **`api: 2`** (2 added the image route and the snapshot page). Any incompatible change to this page bumps it; the adapter restarts an older daemon (see [Design: MCP adapter](Design.md#mcp-adapter)). A daemon newer than the adapter is used as is *(builder's call)*.

## Conventions

- Daemon address: `http://127.0.0.1:4178`. Links handed to the user use `127.0.0.1`, not `localhost`, because `localhost` may resolve to `::1`, where the daemon does not listen *(builder's call)*.
- Bodies are JSON (`Content-Type: application/json; charset=utf-8`), UTF-8, one object per request and response. Request bodies with a field the route does not list fail with `400 bad_request`, on every route, not only notes *(builder's call)*.
- For tests only, `MERMAID_HELPER_ROOT` and `MERMAID_HELPER_PORT` override the data root and port. Every `4178` on this page (Host and Origin checks, links) then means that port.
- Times are ISO 8601 UTC with milliseconds, as `Date.prototype.toISOString()` writes them: `"2026-11-29T18:19:02.123Z"`.
- Revision numbers are integers from 1. In paths they are written without leading zeros.
- Diagram source is stored and returned with `\n` line endings; `\r\n` is converted on save so line numbers match in every tab *(builder's call)*.
- Types below are written TypeScript-style: `string | null`, `T[]`, `field?` for optional.

## Ids

- Format: `<slug>-<YYYYMMDD>-<HHmmss>-<mmm>`, UTC time of creation, e.g. `login-flow-20261129-181902-123`.
- Slug, from the title *(builder's call)*: Unicode NFKD, drop combining marks (so `Žemėlapis` → `zemelapis`), lowercase, every run of characters outside `[a-z0-9]` becomes `-`, trim `-` at both ends, cut to 60 characters (then trim `-` again). An empty slug becomes `draft`.
- If the folder already exists, the daemon adds 1 ms to the timestamp until it is free *(builder's call)*. Writes are serialized, so this cannot race.
- Every id from outside (path or body) must match `^[a-z0-9-]{1,80}$`, or the request fails with `400 bad_id` before any file access. Generated ids are at most 60 + 20 = 80 characters.
- The id never changes, also not on rename, so links keep working *(builder's call)*.

## Storage

Data root: `~/.mermaid-helper` (the user's home folder from `os.homedir()`). Drafts live in `~/.mermaid-helper/drafts/<id>/`:

```
~/.mermaid-helper/drafts/<id>/
  meta.json
  revisions/
    0001.mmd
    0002.mmd
  notes.json
  status.json
```

- Every file is written atomically (temp file in the same folder, then rename) with a short retry on Windows `EPERM`; writes are serialized inside the daemon ([Design](Design.md#viewer-daemon-daemonts)).
- Order on a save: revision file first, then `meta.json`. `meta.json` is the truth: a revision file not listed there is a leftover of a crash and may be overwritten by the next save *(builder's call)*.
- A draft folder whose `meta.json` cannot be read or parsed is left out of lists and logged, never deleted or repaired *(builder's call)*.
- Nothing is deleted except by `DELETE /api/drafts/<id>`, which removes the whole folder.

### `meta.json`

```ts
{
  id: string,            // same as the folder name
  title: string,         // 1..200 characters after trimming
  project: string,       // absolute folder path, see "Project resolution"
  pinned: boolean,
  archived: boolean,
  created: string,       // time
  changed: string,       // time of the last new revision or notes save
  revisions: {           // one entry per revision, in order; never edited
    rev: number,
    created: string,     // time
    restoredFrom?: number // set when the viewer's Restore made this revision
  }[]
}
```

- `revisions` holds the revision times, since `NNNN.mmd` files carry only source *(builder's call)*. The latest revision is `revisions.at(-1).rev`.
- `changed` moves on a new revision or a notes save; Pin, Archive and Rename leave it alone so they do not reorder the list *(builder's call)*.

### `revisions/NNNN.mmd`

The full Mermaid source of one save, number zero-padded to 4 digits (`0001.mmd`; from 10000 on the name simply has 5 digits; readers parse the number). Written once, never changed.

### `notes.json`

```ts
{
  seq: number,    // starts at 0, +1 on every notes save; used for conflict checks
  notes: Note[]   // including deleted notes, see "Notes"
}
```

Missing file means `{ seq: 0, notes: [] }`.

### `status.json`

Render results that tabs reported, keyed by revision number as a string. Only `ok` and `error` are stored; `no_tab` and `timeout` are answers of the moment and never stored.

```ts
{
  [rev: string]: {
    state: "ok" | "error",
    message?: string,       // error only
    line?: number | null,   // error only
    at: string              // time the result arrived
  }
}
```

Missing file means `{}`.

## Project resolution

Each draft belongs to a project: the **main git repository root** of the folder the adapter runs in, or the folder itself when it is not in git. The adapter sends `process.cwd()` as `folder`; the daemon resolves it, without running `git` *(builder's call)*:

1. Walk up from `folder` looking for an entry named `.git`.
2. None found: the project is `folder`.
3. `.git` is a folder: the project is the folder that contains it.
4. `.git` is a file (`gitdir: <path>`, a worktree or submodule): read `<path>/commondir` if it exists and resolve it against `<path>`; that is the main repo's `.git` folder, and the project is its parent. So every worktree of a repo resolves to the main repo. Without `commondir` (a submodule), the project is the folder that contains the `.git` file.

Normalization *(builder's call)*: absolute path, `/` as separator, no trailing slash, Windows drive letter upper case (`C:/Repos/mermaid-helper`). Projects are compared as strings after this.

`folder` must be an absolute path to an existing folder, else `400 bad_request`.

## Shared JSON shapes

### `DraftSummary`

One row of a draft list.

```ts
{
  id: string,
  title: string,
  project: string,
  rev: number,         // latest revision
  changed: string,
  notes: number,       // count of current (not deleted) notes
  pinned: boolean,
  archived: boolean,
  link: string         // "http://127.0.0.1:4178/view/<id>"
}
```

Lists are sorted pinned first, then `changed` newest first. Grouping by project is the viewer's job.

### `RenderResult`

```ts
{ state: "ok",      rev: number }
{ state: "error",   rev: number, message: string, line: number | null }
{ state: "no_tab",  rev: number }  // no viewer tab connected
{ state: "timeout", rev: number }  // a tab is connected, none answered in time
```

- `rev` is the revision that was (or was to be) rendered.
- `line` is 1-based within the full revision source, frontmatter included; `null` when Mermaid gives no line. The tab maps Mermaid's line to this numbering.

### `Note`

```ts
{
  id: string,                  // ^[A-Za-z0-9_-]{1,64}$, made by the tab, unique in the draft
  type: "pen" | "arrow" | "rect" | "ellipse" | "text",
  color: "red" | "yellow" | "green" | "blue" | "white", // named, so user and agent can say "the red note"
  text: string,                // the words of a text note, or a label on a shape; may be ""
  geometry: Geometry,          // where it was drawn, see below
  from: ElementRef | null,     // arrow: element at its tail; other types: null
  pointsTo: ElementRef | null, // arrow: element at its head; other types: null
  covers: ElementRef[],        // pen, rect, ellipse: elements whose box centre is inside the shape's bounds; others: []
  nearest: ElementRef | null,  // the element closest to the note (box-centre distance); null on an empty diagram
  selected: boolean,           // the user had this note selected at the last notes save (often meaning "this one")
  rev: number,                 // revision the note was drawn on
  collapsed: string[],         // ids of containers collapsed in that tab when it was drawn
  created: string,             // time
  deleted?: number             // set when the user deletes the note: the latest revision at that time
}
```

```ts
ElementRef = {
  kind: "node" | "container" | "edge",
  id: string,     // node / container: its id in the Mermaid source; edge: "<from>-><to>", "#2", "#3"... for parallel edges
  label: string   // text shown on it, "" when none
}

Geometry =                                                  // diagram (SVG user) units of revision `rev`, independent of zoom and pan
  | { points: [number, number][] }                         // pen (2+ points), arrow (exactly 2: tail, head)
  | { x: number, y: number, w: number, h: number }         // rect, ellipse (bounding box)
  | { x: number, y: number }                               // text (top-left)
```

*(builder's call)*: the edge id format, `geometry`, `id`, `created` and `deleted`. For diagram types where the source id of an element cannot be recovered from the SVG, `id` falls back to the SVG element's id.

The daemon checks every field's presence and type and rejects unknown fields with `400 bad_request`; it does not recompute `covers`, `nearest` and the rest, the tab does that before saving ([Design: Viewer](Design.md#viewer)).

## Notes rules

- **Carry forward** (user's decision): a note stays on every later revision until the user deletes it. New notes always go on the latest revision; the daemon accepts `1 <= rev <= latest` so a note drawn while a new revision arrives is not lost.
- **Delete is soft** *(builder's call)*: the tab sets `deleted` to the latest revision instead of removing the note, so old revisions can still show the notes that existed then. A note is:
  - **current** when it has no `deleted`;
  - **shown on revision N** when `rev <= N` and (`deleted` is absent or `N < deleted`). On the latest revision, those drawn on an older revision are faded with a `rev N` label.
- Editing a note (for example its text) replaces it in place; there is no note history.
- `draft_get_notes` (`GET /api/drafts/<id>/notes`) returns notes sorted by `created`, oldest first.
- Every notes save replaces the whole list. The tab sends the `seq` it last saw; if another tab saved in between, the save fails with `409 conflict` carrying the current list, and the tab merges its change into it and saves again *(builder's call)*. After every save the daemon broadcasts the full list ([`notes` event](#events)) and every tab on that draft replaces its copy.

## Render results

- On every new revision (insert, modify, restore) the daemon sends a [`render` event](#events) to **every** connected viewer tab, whatever it shows. Each tab renders the source off-screen and posts the result.
- **First result wins:** the first `ok`/`error` posted for a revision is stored in `status.json`; later posts for it are ignored (`accepted: false`). A result that arrives after a wait timed out is still stored.
- **Wait in save calls:** `POST /api/drafts` and `POST /api/drafts/<id>/revisions` answer only once the result is known, at most **3000 ms** after the revision is written:
  - no viewer tab connected when the revision is written: `no_tab` at once, no wait;
  - a result arrives: that result;
  - none within 3000 ms: `timeout`.
- **Latest result for `draft_get_notes`** *(builder's call)*: the stored result of the latest revision; if there is none, the daemon sends a new `render` event for it and waits the same way, so the answer is always one of the four states.
- Restore answers at once without waiting, since the user is looking at the viewer *(builder's call)*.

## Security

Applies to every request, pages and SSE included:

- **Host check:** `Host` must be `127.0.0.1:4178` or `localhost:4178` (case-insensitive), else `403 forbidden_host`. This blocks DNS rebinding.
- **Origin check on writes** (`POST`, `PUT`, `PATCH`, `DELETE`): `Origin` must be absent or exactly `http://127.0.0.1:4178` or `http://localhost:4178`, else `403 forbidden_origin`. `Origin: null` is rejected.
- **Viewer-only routes** (Pin, Archive, Rename, Restore, notes save, render result) require `Origin` to be **present** and one of the two above *(builder's call)*. Browsers always send `Origin` on these `fetch` calls and the adapter never does, so the agent cannot reach the user's actions.
- **No CORS:** the daemon never sends `Access-Control-*` headers. `OPTIONS` gets `405`.
- Requests with a body must send `Content-Type: application/json` (`415 unsupported_media_type` otherwise) and be at most 2 MiB (`413 too_large`); `source` is at most 1 MiB and must not be empty or only whitespace *(builder's call)*.
- Ids are checked against `^[a-z0-9-]{1,80}$` before any path is built.

## Errors

Every non-2xx API response:

```ts
{ error: { code: string, message: string } }   // message: one plain sentence; the adapter passes it to the agent
```

| Status | `code` | When |
|---|---|---|
| 400 | `bad_id` | Id does not match `^[a-z0-9-]{1,80}$` |
| 400 | `bad_request` | Missing or wrong field, bad JSON, bad `folder`, bad revision number |
| 403 | `forbidden_host` | Host check failed |
| 403 | `forbidden_origin` | Origin check failed |
| 404 | `not_found` | No such draft, revision or route |
| 405 | `method_not_allowed` | Route exists, method does not |
| 409 | `conflict` | Notes save with an old `seq`; the body also has `seq` and `notes` (the current list) |
| 413 | `too_large` | Body or source over the limit |
| 415 | `unsupported_media_type` | Body without `Content-Type: application/json` |
| 500 | `internal` | Anything else (logged) |

Page routes (`/`, `/view/<id>`) answer errors as plain text.

## Routes

"Viewer" in the Origin column means `Origin` must be present (see [Security](#security)); "writes" means absent or own origin.

| Method | Path | Origin | Used by |
|---|---|---|---|
| `GET` | `/api/health` | | adapter |
| `POST` | `/api/shutdown` | writes | adapter |
| `GET` | `/api/drafts` | | adapter, viewer |
| `POST` | `/api/drafts` | writes | adapter |
| `GET` | `/api/drafts/<id>` | | adapter, viewer |
| `PATCH` | `/api/drafts/<id>` | viewer | viewer (Pin, Archive, Rename) |
| `DELETE` | `/api/drafts/<id>` | writes | adapter, viewer |
| `GET` | `/api/drafts/<id>/revisions` | | viewer |
| `POST` | `/api/drafts/<id>/revisions` | writes | adapter |
| `GET` | `/api/drafts/<id>/revisions/<rev>` | | adapter, viewer |
| `POST` | `/api/drafts/<id>/restore` | viewer | viewer |
| `POST` | `/api/drafts/<id>/revisions/<rev>/render` | viewer | viewer |
| `GET` | `/api/drafts/<id>/revisions/<rev>/image` | | adapter |
| `GET` | `/api/drafts/<id>/notes` | | adapter |
| `PUT` | `/api/drafts/<id>/notes` | viewer | viewer |
| `GET` | `/api/events` | | viewer |
| `GET` | `/` | | user |
| `GET` | `/view/<id>` | | user |
| `GET` | `/snapshot/<id>/<rev>` | | the daemon's headless browser |
| `GET` | `/app/<file>` | | viewer (scripts, styles) *(builder's call)*; `<file>` is one name matching `^[A-Za-z0-9][A-Za-z0-9._-]*$`, no subfolders |

### `GET /api/health`

`200`:

```json
{ "app": "mermaid-helper", "api": 1, "root": "C:\\Users\\me\\.mermaid-helper" }
```

`root` is the absolute data root in the OS's own path form *(builder's call)*. The adapter treats anything else on port 4178 (no answer, not JSON, other `app`) as "something else on 4178".

### `POST /api/shutdown`

No body. `200 { "ok": true }`, then the daemon finishes writes in progress, closes SSE streams and exits within about 1 s. The adapter polls health until it stops answering before it respawns.

### `GET /api/drafts?folder=<path>&all=1`

Query (`folder` URL-encoded):

- `folder`: the adapter's working folder; required unless `all=1`.
- `all=1`: every draft of every project, archived included. Without it: drafts of `folder`'s project that are not archived.

`200`:

```ts
{ project: string | null,  // folder's project, null when no folder was sent
  drafts: DraftSummary[] }
```

### `POST /api/drafts` (insert)

Request:

```ts
{ source: string, title?: string, folder: string }
```

Missing or blank `title` becomes `"Untitled"` *(builder's call)*. Creates the folder, `meta.json` and `revisions/0001.mmd`, broadcasts `drafts`, sends `render` and waits.

`201`:

```ts
{ draft: DraftSummary, rev: 1, render: RenderResult }
```

### `GET /api/drafts/<id>`

`200`, everything a viewer tab needs to open a draft:

```ts
{
  draft: DraftSummary & {
    created: string,
    revisions: { rev: number, created: string, restoredFrom?: number }[]
  },
  source: string,             // latest revision
  notes: { seq: number, notes: Note[] },  // deleted notes included
  render: RenderResult | null // stored result of the latest revision, null when none; never waits
}
```

`404 not_found` if the draft does not exist.

### `PATCH /api/drafts/<id>` (Pin, Archive, Rename)

Request: any non-empty subset of

```ts
{ title?: string, pinned?: boolean, archived?: boolean }
```

`200 { draft: DraftSummary }`; broadcasts `drafts`.

### `DELETE /api/drafts/<id>`

Removes `~/.mermaid-helper/drafts/<id>/` with everything in it. `200 { "deleted": "<id>" }`; broadcasts `drafts`. `404` if it does not exist.

### `GET /api/drafts/<id>/revisions`

`200`:

```ts
{ revisions: { rev: number, created: string, restoredFrom?: number,
               render: RenderResult | null }[] }   // stored result, null when none
```

### `POST /api/drafts/<id>/revisions` (modify)

Request: `{ source: string }` (the whole diagram). Writes the next revision, broadcasts `drafts` and `revision`, sends `render` and waits.

`201 { draft: DraftSummary, rev: number, render: RenderResult }`. `404 not_found` if the draft does not exist (`draft_modify` never creates).

### `GET /api/drafts/<id>/revisions/<rev>`

`200`:

```ts
{ id: string, rev: number, created: string, restoredFrom?: number,
  source: string, render: RenderResult | null }
```

`404 not_found` for a revision that does not exist; `400 bad_request` when `<rev>` is not a positive integer.

### `POST /api/drafts/<id>/restore`

Request: `{ rev: number }`. Saves that revision's source as a new revision with `restoredFrom: rev`; notes are untouched. Broadcasts `drafts` and `revision`, sends `render`, does not wait.

`201 { draft: DraftSummary, rev: number }`

### `POST /api/drafts/<id>/revisions/<rev>/render`

Posted by a tab after a `render` event. Request:

```ts
{ state: "ok" } | { state: "error", message: string, line: number | null }
```

`404 not_found` when the draft or revision does not exist. `line`, when not `null`, is a positive integer.

`200`:

```ts
{ accepted: boolean,    // false when a result for this revision was already stored
  result: RenderResult } // the stored (winning) result
```

### `GET /api/drafts/<id>/revisions/<rev>/image`

For `draft_get_image`. Renders the revision in a headless browser (see [Design: Viewer daemon](Design.md#viewer-daemon-daemonts)); takes a few seconds and needs no viewer tab. Does not store a render result.

`200`:

```ts
{ id: string, rev: number,
  png: string,            // base64 PNG, device scale factor 2
  width: number, height: number,   // diagram size in CSS px
  elements: { kind: "node" | "container", id: string, label: string,
              box: { x: number, y: number, w: number, h: number },   // CSS px from the diagram's top left
              labelLineOffsets: number[] }[] }  // per label line: line center minus element center, px; 0 is centered
```

`404 not_found` for a missing draft or revision; `422 render_error` (with `line`) when the revision does not render; `501 no_browser` when no Chrome, Edge or Chromium is found (set `MERMAID_HELPER_BROWSER`); `502 snapshot_failed` when the browser did not finish (for example no network for jsDelivr).

### `GET /api/drafts/<id>/notes`

For `draft_get_notes`. May wait up to 3000 ms (see [Render results](#render-results)).

`200`:

```ts
{ rev: number,          // latest revision
  notes: Note[],        // current notes only (no `deleted`)
  render: RenderResult } // of the latest revision
```

### `PUT /api/drafts/<id>/notes`

Request:

```ts
{ seq: number, notes: Note[] }   // seq: the one the tab last saw; notes: the full list, deleted ones included
```

`200 { seq: number }` (the new one); updates `changed`, broadcasts `notes` and `drafts`. A note whose `rev` or `deleted` is after the latest revision fails with `400 bad_request`. On an old `seq`: `409` with `{ error: { code: "conflict", ... }, seq, notes }`.

### Pages

- `GET /`: the viewer with the drafts side panel and no draft open.
- `GET /snapshot/<id>/<rev>`: one revision at its natural size, no viewer UI, for the daemon's headless browser. It writes `{ state, ...layout facts }` as JSON into `<script id="layout">`.
- `GET /view/<id>`: the viewer with that draft open. An id that fails the regex or a missing draft gives a `404` page that still shows the side panel *(builder's call)*.

All are `text/html`. The pages load Mermaid, ELK, svg-pan-zoom and Shiki from jsDelivr and the viewer's own files from `/app/`.

## Events

One endpoint, **`GET /api/events`**, `Content-Type: text/event-stream`, one stream per viewer tab *(builder's call)*:

- `GET /api/events`: list and render events only (the `/` page).
- `GET /api/events?draft=<id>`: the same plus `revision` and `notes` for that draft (a `/view/<id>` tab).

The daemon disables Bun's idle timeout on the stream (`server.timeout(req, 0)`) and writes a `:ping` comment line every 30 s. A tab counts as **connected** for render purposes while it has an open stream. Each event's `data:` is one line of JSON.

| Event | Sent to | `data` | When |
|---|---|---|---|
| `hello` | the new stream | `{ api: number }` | On connect. A tab that sees a different `api` after reconnecting reloads *(builder's call)* |
| `drafts` | all streams | `{ drafts: DraftSummary[] }`, every draft, as `GET /api/drafts?all=1` | Insert, new revision, restore, notes save, pin, archive, rename, delete |
| `revision` | streams of that draft | `{ id, rev, created, restoredFrom?, source }` | New revision (modify, restore) |
| `notes` | streams of that draft | `{ id, seq, notes: Note[] }`, full list, deleted included | Every notes save |
| `render` | all streams | `{ id, rev, source }` | Every new revision; `draft_get_notes` with no stored result |

Example:

```
event: render
data: {"id":"login-flow-20261129-181902-123","rev":3,"source":"---\nconfig:\n  theme: redux-dark-color\n---\nflowchart LR\n  a --> b\n"}

:ping

```

A deleted draft disappears from the next `drafts` event; a tab showing it notices that itself.

## MCP tools onto routes

The adapter checks `/api/health` before every call ([Design: MCP adapter](Design.md#mcp-adapter)), sends `folder = process.cwd()` where noted, and turns an error response into an `isError: true` result with `error.message`.

| Tool | Route | Returns to the agent |
|---|---|---|
| `draft_insert { source, title? }` | `POST /api/drafts` `{ source, title, folder }` | `id`, `link`, `rev` (1), render result |
| `draft_modify { id, source }` | `POST /api/drafts/<id>/revisions` `{ source }` | `rev`, render result; `not_found` if `id` does not exist |
| `draft_get_notes { id }` | `GET /api/drafts/<id>/notes` | current notes (each with `rev` and `collapsed`), latest revision, its render result |
| `draft_get_image { id, rev }` | `GET /api/drafts/<id>/revisions/<rev>/image` | an MCP `image` block (the PNG) and a text block with the layout facts |
| `draft_get_revision { id, rev }` | `GET /api/drafts/<id>/revisions/<rev>` | `source`, `created` |
| `draft_find { all? }` | `GET /api/drafts?folder=<cwd>` (`&all=1` when `all`) | each draft's `id`, `title`, `project`, `rev`, `changed`, `notes`, `pinned`, `archived`, `link` |
| `draft_get_url { id }` | `GET /api/drafts/<id>` | `draft.link` |
| `draft_delete { id }` | `DELETE /api/drafts/<id>` | confirmation with the id |

No tool returns a file path; `draft_get_image` is the only one that returns an image. Pin, Archive, Rename and Restore have no tool.
