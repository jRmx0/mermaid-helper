# Design

Approved 2026-11-29. This page is the current design of the mermaid-helper plugin. Work is planned in [GitHub Issues](https://github.com/jRmx0/mermaid-helper/issues) under milestone `v0.1.0`.

## Intent

A Claude Code plugin for drafting Mermaid diagrams together with an agent. The agent writes a draft, the user opens a link in their own browser, sees the diagram update live as the agent changes it, and draws notes on it. The agent reads the notes back and revises. At the end the user copies the final Mermaid source into a document.

It replaces two loose skills (`mermaid-agentflow`, `mermaid-viewer`) that used a Python server and Claude Desktop's in-app browser tools.

## Goals

- Install on any machine from one public repo, `jRmx0/mermaid-helper`, which is also its own plugin marketplace.
- Add diagram types later: one `skills/mermaid-<type>/` skill per type, all sharing one viewer.
- Live updates: the open page redraws when the agent saves, without a manual refresh.
- Drafts are permanent, grouped by project, with full version history.
- Clear structure and documentation of the workflow.

## Non-goals

- Editing the diagram source in the viewer. The source panel is read-only; the agent edits.
- Server-side Mermaid validation (it needs a DOM). The open page reports render results.
- Bundling Mermaid locally. Mermaid, ELK, svg-pan-zoom and Shiki load from the jsDelivr CDN.

## Anti-goals

- The agent never drives a browser (no `mcp__Claude_Browser__*`, no Artifact). It only gives the user a link.
- Nothing is deleted without the user asking: no temp folders, no automatic cleanup.
- No `npm install` / `bun install` step on a new machine.

## Constraints

- Bun (verified 1.4.3) must be on the `PATH` of the Claude Code process. No Python.
- Windows is the primary platform; macOS and Linux should work.
- Mermaid 12.3.0 (`agentflow-beta` needs it).
- Claude Code may defer MCP tools; skills load them with `ToolSearch` first.

## Approaches considered

| Approach | Trade-off | Outcome |
|---|---|---|
| Bun HTTP server; agent uses curl and files | Simplest, but the agent manages a background process and parses HTTP by hand | Rejected |
| HTTP server that is itself an MCP server (`type: http`) | One shared process, but nothing starts it: a session that opens while it is down cannot connect | Rejected |
| **Viewer daemon + MCP adapter as its auto-spawning client** | Real tools for the agent, reliable start, one daemon shared by all sessions; costs one extra small file | **Chosen** |

The pattern is a daemon with a thin auto-spawning client (like the Docker CLI and `dockerd`), where the client is an Adapter from HTTP to MCP tools.

## Architecture

```mermaid
flowchart LR
  user["User's browser<br/>(any number of tabs)"]
  daemon["Viewer daemon<br/>Bun, 127.0.0.1:4178<br/>one per machine"]
  store[("~/.mermaid-helper/drafts")]
  adapter["MCP adapter<br/>stdio, one per session"]
  claude["Claude Code session"]

  claude -- "draft_* tools" --> adapter
  adapter -- "HTTP; spawns daemon if down" --> daemon
  daemon -- "SSE: draft and notes changes" --> user
  user -- "notes, render results, UI actions" --> daemon
  daemon --- store
```

### Viewer daemon (`daemon.ts`)

- Bun + TypeScript, no npm dependencies. Binds `127.0.0.1:4178` only.
- Serves the viewer app, the drafts API and an SSE stream. Every write goes through the daemon, which pushes SSE events directly; there is no file watching.
- `GET /api/health` returns `{ app: "mermaid-helper", api: <N>, root }`. `POST /api/shutdown` stops it.
- SSE requests disable Bun's idle timeout (`server.timeout(req, 0)`) and send a `:ping` every 30 s.
- Security: reject any `Host` other than `127.0.0.1:4178` / `localhost:4178`; on writes, require `Origin` absent or the daemon's own origin; no CORS headers; draft ids must match `^[a-z0-9-]{1,80}$`.
- Writes are serialized inside the daemon, atomic (temp file + rename), with a short retry on Windows `EPERM`.
- Draft images (`snapshot.ts`, issue #50): for `draft_get_image` the daemon starts a local Chrome, Edge or Chromium headless (`MERMAID_HELPER_BROWSER`, else the usual install paths) with a throwaway profile on `/snapshot/<id>/<rev>`. That page renders the revision with the viewer's Mermaid setup and writes layout facts into the DOM. The daemon runs the browser twice: `--dump-dom` for the facts, then `--screenshot` at the diagram's size (device scale factor 2). No viewer tab is needed, so an agent or subagent can check its own render. With no browser the route answers `501 no_browser`.

### MCP adapter

- A stdio MCP server declared in the plugin, started by Claude Code once per session, stateless. Hand-written newline-delimited JSON-RPC, no SDK: `initialize` (echo the client's `protocolVersion`, `capabilities: { tools: {} }`), `tools/list`, `tools/call`, `ping`; never reply to notifications; `-32601` for anything else; tool failures as `isError: true` results; exit on stdin EOF. Nothing but MCP messages on stdout; diagnostics go to stderr.
- On every tool call: check `/api/health`.
  - Down: spawn the daemon through a short-lived launcher so it outlives the session (see [Spike findings](#spike-findings-windows-2026-11-29)), then poll health for about 3 s. If two adapters spawn at once, the loser gets `EADDRINUSE` and exits quietly.
  - Older `api` than the adapter's: `POST /api/shutdown`, then respawn. This handles plugin updates while an old daemon runs.
  - Something else on 4178: fail with a clear message, never loop.
- Sends its working folder with `draft_insert` so the daemon can set the draft's project.

### Storage

```
~/.mermaid-helper/drafts/<id>/
  meta.json        title, project, pinned, archived, created, changed
  revisions/
    0001.mmd       one file per save, never changed
  notes.json       notes; each records the revision it was drawn on
  status.json      render result per revision
```

- Id: `<slug>-<timestamp with milliseconds>`.
- Project: the main git repository root of the session's folder (worktrees belong to their main repo); the folder itself when it is not in git.
- Nothing is deleted except by `draft_delete` or the viewer's Delete.

### Tools

| Tool | Input | Returns |
|---|---|---|
| `draft_insert` | `source`, `title?` | `id`, link, revision 1, render result |
| `draft_modify` | `id`, `source` | new revision, render result; fails if `id` does not exist |
| `draft_get_notes` | `id` | all current notes (each with the revision it was drawn on and the containers collapsed at the time), latest render result |
| `draft_get_image` | `id`, `rev` | a PNG of that revision as drawn, plus layout facts (box and label-line centering of each node and container). For the agent's own check; the user's feedback still comes through notes. |
| `draft_get_revision` | `id`, `rev` | that revision's source and time |
| `draft_find` | `all?` | current project's active drafts; `all: true` adds other projects and archived drafts. Each: id, title, project, revision, changed, note count, pinned, archived, link |
| `draft_get_url` | `id` | link |
| `draft_delete` | `id` | confirmation. The skill calls it only when the user asks. |

- Full source on every save: `draft_modify` replaces the whole diagram.
- Render result: carries the revision it rendered. It distinguishes `ok`, `error` (message and line), `no tab open`, and `tab open but not rendered in time`. Save tools wait up to about 3 s for a result.
- Who renders (builder's call): on every save the daemon sends a render request over SSE to every connected viewer tab, whatever it shows (`/`, another draft, an old revision). Each tab renders the draft off-screen and posts the result; the first result for that revision wins. `no tab open` only when no viewer tab is connected. So one open viewer tab validates every save, including the first `draft_insert`.
- No file paths are returned: drafts are reached only through the tools.
- Pin, Archive, Rename and Restore are viewer-only: they are the user's actions.

### Viewer

Three areas, one page per draft (`/view/<id>`); `/` shows the side panel with no draft open. Any number of tabs, on the same or different drafts.

- **Side panels:** both resize by dragging their inner edge (or arrow keys on it); widths are kept per browser. A collapsed panel takes no space; its toggle moves into the top bar.
- **Top bar (over the diagram, spans the space of collapsed panels):** panel toggles, the draft name (edit it to rename the draft) and the revision selector.
- **Drafts side panel (left, collapsible):** pinned drafts of every project in a Pinned group first, the rest grouped by project, most recently changed first. Each group folds (kept per browser; a search shows every match). The More button next to the search box switches between active drafts and only the archived ones (it stays highlighted while archived ones are shown). Updates live. Search by title. A row's More button (shown on hover) opens its actions: Pin, Rename, Export SVG, Archive, Delete (with confirmation). Click opens the draft in the same tab without reloading the page (Back and Forward work), Ctrl+click in a new tab.
- **Diagram (centre):** zoom, pan, collapsible containers, note tools (pen, arrow, rectangle, ellipse, text). Redraws in place on a new revision and keeps zoom, pan and collapsed containers.
  - Revision selector (`rev 7`). Follows new revisions only while on the latest; on an older one shows a "newer revision available" chip.
  - Notes carry forward (user's decision): a note stays on every later revision until the user deletes it. Notes drawn on an older revision are shown faded with a `rev N` label. New notes always go on the latest revision.
  - Old revisions are read-only (no new notes) and show the notes that existed at that revision.
  - Restore saves an old revision's source as a new revision.
- **Source panel (right, read-only):** Shiki highlighting with its `mermaid` grammar (a diagram type the grammar does not know, such as `agentflow-beta`, is highlighted as a flowchart), line numbers, the render-error line highlighted, a diff toggle against the previous revision, and a Copy button.
- Notes are saved to the daemon, already enriched with what they cover (`covers`, `nearest`, `from`, `pointsTo`) and with the containers that were collapsed when the note was drawn, so the agent can read them with no tab open. Collapse state itself is per tab and not shared (builder's call).
- `draft_get_notes` returns all current notes, each with the revision it was drawn on, so the agent can tell which predate its last change. After each save the daemon broadcasts the full notes list and every tab on that draft replaces its copy.
- Shows a clear message when the CDN cannot be reached.

### Skills

- `mermaid-viewer`: how to use the tools: load deferred tools, insert, give the user the link, read notes, modify, hand off the final source. No browser tools, no Python. Subagents can use the tools too.
- `mermaid-<type>` (first: `mermaid-agentflow`): drawing rules and examples for one diagram type; hands off to `mermaid-viewer`.
- Every draft starts with frontmatter: `theme: redux-dark-color`, `look: neo`, `layout: elk` (`redux-color` only when the user asks for light).

## Repo layout

```
.claude-plugin/marketplace.json   marketplace with one plugin: ./plugins/mermaid-helper
plugins/mermaid-helper/
  .claude-plugin/plugin.json      no "version": every commit is a new version
  .mcp.json                       the adapter, via ${CLAUDE_PLUGIN_ROOT}
  skills/mermaid-viewer/
  skills/mermaid-agentflow/
  skills/mermaid-flowchart/
  server/                         daemon, adapter, viewer app
README.md  CLAUDE.md  wiki/
```

The plugin sits in a subfolder so `wiki/`, tests and the repo `CLAUDE.md` are not copied into every install.

## Risks

- **Daemon killed at session end (Windows).** Claude Code ends the MCP server's process tree when a session closes. Solved by the launcher spawn below, verified for session end, forced tree kill and quitting the desktop app.

## Spike findings (Windows, 2026-11-29)

From [issue 1](https://github.com/jRmx0/mermaid-helper/issues/1), on Windows 11, Bun 1.4.3, Claude Code 2.1.329. Four spawn methods were tried from a stdio MCP server, each starting a small Bun HTTP server:

| Method | Headless `claude -p` session ends | Forced tree kill (`taskkill /T /F` on the parent) |
|---|---|---|
| Attached child (control) | dies | dies |
| `spawn(bun, …, { detached: true, stdio: "ignore", windowsHide: true }).unref()` | survives | **dies**: tree kill follows the live parent link |
| `cmd /c start "" /b bun …` | survives | survives |
| **Launcher**: detached Bun process that spawns the daemon detached, then exits | survives | survives |

- **Use the launcher.** The adapter spawns a launcher (detached, `stdio: "ignore"`, `windowsHide: true`, `unref`). The launcher spawns the daemon the same way and exits at once. The daemon's parent is then gone, so no tree kill reaches it. It is pure Bun, with no `cmd` quoting. Built as `ensure.ts --launch`: the same file that holds `ensureDaemon()` is the launcher.
- **Job object:** processes started by the Claude desktop app run inside a Windows job without `KILL_ON_JOB_CLOSE`, so orphans are not killed when the job's handles close. Verified: a launcher-spawned daemon kept running (same pid) after quitting and reopening the desktop app.
- **Exclusive bind:** a second Bun server on a taken port fails with `EADDRINUSE`; Bun does not share the port on Windows.
- **`bun` on PATH:** the Claude Code process and its MCP servers see `~/.bun/bin` on `PATH` (desktop app and CLI).
- **Working folder:** the MCP server starts in the session's folder (`process.cwd()`), so the adapter can use it as the draft's project folder.
- **Old loose skills.** Not installed in `~/.claude/skills` and no old drafts exist, so no migration. If the old zip was uploaded as skills elsewhere (for example Claude Desktop), the setup page says to switch them off, since they trigger on the same requests and use browser tools.
- **Plugin cache path is versioned.** An old daemon may serve files from a plugin copy removed after an update. The version handshake restarts it.

## Left to the builder

- Exact API routes and JSON shapes: written down in [API contract](API.md).
- Viewer styling and layout details within the three areas.
- Daemon log location: decided as `<root>/daemon.log` (stdout and stderr, appended; rotated once to `daemon.log.1` past 1 MB at each spawn). The spawn-or-reuse logic is `ensureDaemon()` in `plugins/mermaid-helper/server/ensure.ts`.
