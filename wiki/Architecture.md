# Architecture

How the plugin is built and where each piece lives. The reasoning behind the choices is in [Design](Design.md); the user-facing loop is in [Workflow](Workflow.md); exact routes, shapes and errors are in [API](API.md).

## Components

```mermaid
flowchart LR
  claude["Claude Code session"]
  adapter["MCP adapter<br/>adapter.ts, stdio<br/>one per session"]
  ensure["ensure.ts<br/>ensureDaemon + launcher"]
  daemon["Viewer daemon<br/>daemon.ts, Bun<br/>127.0.0.1:4178, one per machine"]
  store[("~/.mermaid-helper/drafts")]
  app["Viewer app<br/>server/app/*<br/>one or more browser tabs"]
  cdn["jsDelivr CDN<br/>Mermaid, ELK, svg-pan-zoom, Shiki"]

  claude -- "draft_* tools (JSON-RPC)" --> adapter
  adapter -- "health check, spawn if down" --> ensure
  ensure -. "launcher starts, then exits" .-> daemon
  adapter -- "HTTP" --> daemon
  daemon --- store
  daemon -- "pages, /app files" --> app
  daemon -- "SSE: drafts, revision, notes, render" --> app
  app -- "notes, render results, pin/archive/rename/restore" --> daemon
  app -- "loads libraries" --> cdn
```

## Daemon and adapter

A single **viewer daemon** per machine owns all data and serves the viewer. Each Claude Code session starts its own **MCP adapter**, a stateless stdio server that turns the seven `draft_*` tools into HTTP calls to the daemon. This is the Docker CLI / `dockerd` pattern: the thin client starts the daemon when it is not running. The alternative of making the HTTP server itself the MCP server was rejected because nothing starts it when it is down ([Design](Design.md#approaches-considered)).

- **Adapter** (`server/adapter.ts`): hand-written newline-delimited JSON-RPC (`initialize`, `tools/list`, `tools/call`, `ping`), no SDK, nothing but MCP messages on stdout. Declared in `plugins/mermaid-helper/.mcp.json` and run with `bun`. Tool failures are `isError: true` results carrying the daemon's error message. It sends its working folder with `draft_insert` and `draft_find`, so the daemon can resolve the draft's project.
- **Daemon** (`server/daemon.ts`): `Bun.serve` on `127.0.0.1:4178`, no npm dependencies. Serves the API, the viewer pages and SSE. Every write goes through it and it pushes the events itself; nothing watches files.
- **Overrides:** `MERMAID_HELPER_ROOT` and `MERMAID_HELPER_PORT` change the data root and port (used by tests).

### Process lifetime

On every tool call the adapter calls `ensureDaemon()` (`server/ensure.ts`), which checks `GET /api/health`:

| Health answer | Action |
|---|---|
| Our daemon, `api` the same or newer | Use it |
| Our daemon, older `api` (a plugin update while an old daemon ran) | `POST /api/shutdown`, wait until it stops answering, then respawn |
| Nothing | Spawn and poll health for up to 3 s |
| Something else on the port | Fail with a clear message naming `MERMAID_HELPER_PORT`; never loop |

**Spawning through a launcher.** The adapter starts a detached `bun ensure.ts --launch` (`stdio: "ignore"`, `windowsHide`, `unref`). The launcher spawns the daemon the same way, appending stdout and stderr to `<root>/daemon.log` (rotated once to `daemon.log.1` past 1 MB), and exits at once. The daemon's parent is then gone, so a process-tree kill when the session ends does not reach it. The daemon therefore **outlives the session** and is shared by all sessions until it is shut down or the machine restarts. Verified on Windows 11 for session end, forced tree kill and quitting the desktop app ([Design: spike findings](Design.md#spike-findings-windows-2026-11-29)). If two adapters spawn at once, the loser gets `EADDRINUSE` and exits quietly.

### Version handshake and shutdown

`GET /api/health` returns `{ app: "mermaid-helper", api, root }`. The `api` number is bumped on any incompatible change to [API](API.md); the adapter replaces an older daemon and uses a newer one as is. Browser tabs get `hello { api }` on every SSE connect and reload if the number changed after a reconnect. `POST /api/shutdown` finishes writes in progress, closes the SSE streams and exits within about a second. Nothing stops the daemon automatically; delete nothing by hand, shut it down through that route (or end the `bun` process) if you need it gone.

## Storage

```
~/.mermaid-helper/
  daemon.log
  drafts/<id>/
    meta.json        title, project, pinned, archived, created, changed, revision list
    revisions/0001.mmd   one file per save, never changed
    notes.json       { seq, notes }, soft-deleted notes kept
    status.json      render result per revision (ok / error only)
```

- Ids are `<slug>-<YYYYMMDD>-<HHmmss>-<mmm>` and never change, so links survive a rename.
- Files are written atomically (temp file, then rename) with a short retry on Windows `EPERM`; writes are serialized in the daemon. A save writes the revision file first, then `meta.json`, which is the truth.
- A **project** is the main git repository root of the session's folder (every worktree of a repo maps to the main repo), or the folder itself outside git. The daemon resolves it by reading `.git` and `commondir`, never by running `git`.
- Nothing is deleted except by `draft_delete` or the viewer's Delete. Full shapes: [API: Storage](API.md#storage).

## SSE and render requests

Every viewer tab opens `GET /api/events` (with `?draft=<id>` on `/view/<id>`). The daemon sends `drafts` (the full list), `revision` and `notes` (for that draft) and `render`, and a `:ping` comment every 30 s, with Bun's idle timeout disabled for the stream.

**Render check.** Mermaid needs a DOM, so the daemon cannot validate source. On every new revision it sends a `render` event to **every** connected tab, whatever each shows. Each tab renders the source off-screen and posts `ok` or `error` (message and line) to the draft; the first result for a revision wins and is stored in `status.json`. Save calls wait up to 3 s for it: no connected tab gives `no_tab` at once, no answer gives `timeout`. So one open tab validates every save, including the first `draft_insert`. A viewer's notes are saved with a `seq`; a stale save gets `409` and the tab merges and retries. Event and route details: [API: Events](API.md#events).

## Security

The daemon is local-only and protects itself against web pages in the user's browser:

- Binds `127.0.0.1` only; links use `127.0.0.1`, not `localhost`.
- **Host check** (`127.0.0.1:4178` or `localhost:4178`) blocks DNS rebinding.
- **Origin check** on writes; no CORS headers at all, so other sites cannot read or write.
- **Viewer-only routes** (Pin, Archive, Rename, Restore, notes save, render result) require an `Origin` header. Browsers always send it and the adapter never does, so the agent cannot perform the user's actions.
- Ids are validated before any path is built; bodies must be JSON, at most 2 MiB (source 1 MiB).
- No tool returns a file path. Mermaid, ELK, svg-pan-zoom and Shiki come from the CDN, so the viewer page needs internet access.

Details: [API: Security](API.md#security).

## Viewer app

Plain browser ES modules in `server/app/`, no build step, served from `/app/<file>`. The pure helpers are shared with the Bun tests; DOM code stays in `viewer.js` and the mount functions.

| File | Role |
|---|---|
| `index.html` | Page shell, styles, loads Mermaid and svg-pan-zoom from the CDN |
| `viewer.js` | Main module: opens the draft, SSE, diagram render and redraw in place, zoom, pan, collapse, note tools and saving, revision selector and Restore, answers `render` requests for any draft |
| `drafts.js` | Drafts side panel: grouping by project, search, Pin, Archive, Rename, Delete, Export SVG |
| `source.js` | Read-only source panel: lazy-loaded Shiki highlighting, line numbers, diff against the previous revision, Copy |
| `notes.js` | Note helpers: color names, conversion to and from the API shape, which notes show on which revision, merge after a `409` |
| `revisions.js` | Revision-list helpers (keeps the list sorted when an event was missed) |
| `lines.js` | Maps Mermaid's error line to the full source, frontmatter included |

Panel open/closed state is kept per browser in `localStorage`; collapse state is per tab and not shared.

## Where things live

| Path | Contents |
|---|---|
| `.claude-plugin/marketplace.json` | The repo is its own marketplace with one plugin |
| `plugins/mermaid-helper/.claude-plugin/plugin.json` | Plugin manifest, no `version` (every commit is a new version) |
| `plugins/mermaid-helper/.mcp.json` | Starts the adapter via `${CLAUDE_PLUGIN_ROOT}` |
| `plugins/mermaid-helper/server/` | `adapter.ts`, `ensure.ts`, `daemon.ts`, `storage.ts`, `validate.ts`, tests (`*.test.ts`) |
| `plugins/mermaid-helper/server/app/` | The viewer app |
| `plugins/mermaid-helper/skills/` | `mermaid-viewer` (the loop), `mermaid-agentflow` and `mermaid-flowchart` (one diagram type each, with examples) |
| `wiki/` | These pages; not shipped with the plugin |
| `.github/workflows/` | CI (`bun test`, plugin validation) and the issue-closing workflow |

Only `plugins/mermaid-helper/` is copied into an install; the repo README, `CLAUDE.md`, `wiki/` and CI stay out.
