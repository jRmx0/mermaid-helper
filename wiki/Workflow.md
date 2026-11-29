# Workflow

How a drafting session runs, for the user and for the agent. How the pieces work inside is in [Architecture](Architecture.md); exact routes are in [API](API.md).

## The loop

```mermaid
sequenceDiagram
  actor U as User
  participant A as Agent
  participant D as Daemon
  participant B as Viewer tab

  U->>A: Ask for a diagram
  A->>A: Load mermaid-viewer and the type skill, write source
  A->>D: draft_insert
  D-->>B: render request (if a tab is open)
  B-->>D: render result
  D-->>A: id, link, rev 1, render result
  A-->>U: Link
  U->>B: Open link, watch it draw
  loop Until the user approves
    U->>B: Draw notes (pen, arrow, rect, ellipse, text)
    B->>D: Save notes
    U->>A: "I added notes"
    A->>D: draft_get_notes
    D-->>A: Notes and latest render result
    A->>D: draft_modify (whole source)
    D-->>B: New revision, redraws in place
  end
  U->>B: Revisions, Restore, source panel
  A-->>U: Final source in a mermaid block
```

## User and agent, step by step

1. **Ask.** You ask for a diagram ("draw how the login works"). You do not need to say Mermaid.
2. **Load.** The agent loads the `mermaid-viewer` skill, the `mermaid-<type>` skill for the diagram type if one exists (today `mermaid-agentflow` and `mermaid-flowchart`), and the seven `draft_*` tools (Claude Code may defer them; the skill loads them with one `ToolSearch`). It writes the full source, starting with the style frontmatter (`redux-dark-color`, `neo`, `elk`).
3. **Insert.** `draft_insert` saves revision 1 and returns the draft's `id`, its `link` and a `render` result. The agent gives you the link once. It never opens it and never uses a browser tool or an Artifact.
4. **Open and check.** You open the link in your browser. The first start of the daemon happens here, invisibly, on the first tool call. Any open viewer tab renders each new revision off-screen and reports the result, so the agent learns whether the source parses:
   - `ok`: it rendered.
   - `error` with `message` and `line`: the agent fixes the source with `draft_modify`.
   - `no_tab`: no viewer tab was open, so the source is checked when you open the link.
   - `timeout`: a tab is open but did not answer in about 3 s; `draft_get_notes` later returns the result.
5. **Draw notes.** In the viewer you mark the diagram with the note tools. Notes are saved as you draw, together with what they touch.
6. **Tell the agent.** The agent does not watch for notes. You say you added them (or just ask for a change); it calls `draft_get_notes`, reads them by element id, fixes any render `error` first, and calls `draft_modify` with the whole new source. The open tab redraws by itself and keeps your zoom, pan and collapsed containers; no new link is needed.
7. **Repeat** until you are happy.
8. **Hand-off.** The agent gives the final source, frontmatter included, in a fenced `mermaid` block for your document. You can also copy it from the source panel.

## Resuming a draft later

Drafts are permanent and grouped by project. In a new session, ask the agent to continue "the login flow". It calls `draft_find` (this project's drafts; `all: true` for every project and archived ones), matches the title, reads the latest source with `draft_get_revision` before editing, and `draft_get_url` if you need the link again. Asking for an older version ("as it was at rev 3") reads that revision. `draft_delete` runs only when you ask for a draft to be deleted.

## What you can do in the viewer

- **Diagram:** zoom, pan, collapse containers. A new revision redraws in place.
- **Note tools:** pen, arrow, rectangle, ellipse, text, in five named colors (red, yellow, green, blue, white), so you can say "the red note". Arrows record the elements at tail and head; shapes record what they cover. Notes carry forward: a note stays on every later revision until you delete it; notes from an older revision appear faded with a `rev N` label. The agent is told to treat notes drawn on its latest revision first and to ask if an old one is unclear.
- **Revisions:** the selector (`rev 7`) steps through history. On the latest revision the tab follows new saves; on an older one it shows a "newer revision available" chip. Old revisions are read-only and show the notes that existed then. **Restore** saves an old revision's source as a new revision (notes are untouched).
- **Drafts side panel (left):** all drafts grouped by project, pinned first, live search by title. Pin, Archive, Rename, Delete (with confirmation) and Export SVG. Click opens in the tab, Ctrl+click in a new one.
- **Source panel (right, read-only):** highlighted source with line numbers, the render-error line marked, a diff against the previous revision, and Copy. You cannot edit the source in the viewer; the agent does that.

Pin, Archive, Rename and Restore are yours alone: the daemon only accepts them from a browser, so the agent cannot do them.

## Rules the agent follows

- Full source on every save, never a diff.
- One link per draft, given once.
- No browser tools, no Artifact, no cleanup of drafts or notes on its own.
- A subagent can draft diagrams the same way, since the tools are all it needs.

If the viewer shows a CDN message, Mermaid, ELK, svg-pan-zoom or Shiki could not load from jsDelivr: check the internet connection and reload.
