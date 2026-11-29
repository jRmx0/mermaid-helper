---
name: mermaid-viewer
description: Show any Mermaid diagram to the user in a local viewer in the built-in browser pane, where the user can zoom, pan, collapse containers and draw notes, and the agent can read those notes back. Use this every time you are about to show, draw, draft, sketch or revise a diagram of any kind (flowchart, sequence, agentflow, class, state, ER, architecture, process or "draw me a picture of X"), even if the user does not say Mermaid or viewer. A diagram-type skill such as mermaid-agentflow gives the drawing rules and hands off to this skill for display. Never use an Artifact for a diagram.
---

# Mermaid viewer

The viewer is a drafting tool. You write a draft as a `.mmd` file, the user looks at it and adds notes, you change the draft, and at the end you give the final Mermaid source for a document.

The browser tools (`mcp__Claude_Browser__*`) exist only in the main session. A subagent cannot open or read the viewer. If you are a subagent, write the `.mmd` file and return its path, and the main session shows it.

This folder holds `viewer.html` and `serve.py`. Below, `<skill dir>` is this folder.

## 1. Write the draft

1. Use one fixed drafts folder: the system temp folder plus `mermaid-drafts`, for example `C:\Users\<you>\AppData\Local\Temp\mermaid-drafts`. Get the temp folder with `python -c "import tempfile; print(tempfile.gettempdir())"`. Never put drafts in the project.
2. Give each draft a unique name: a short topic slug and a timestamp, for example `order-flow-20261125-1430.mmd`. Notes are stored per file name, so two drafts never share notes.
3. If a `mermaid-<type>` skill exists for the diagram type (for example `mermaid-agentflow`), load it for the drawing rules. If none exists, read the Mermaid docs with Context7, library `/mermaid-js/mermaid`, version 12.3.0.
4. Start every draft with this frontmatter:

   ```
   ---
   config:
     theme: redux-dark-color
     look: neo
     layout: elk
   ---
   ```

   Use `theme: redux-color` only if the user asks for a light diagram. The style lives in the diagram itself because the source travels into the final document, and other renderers ignore the viewer's settings.

## 2. Show it

1. Start the server in the background with the Bash tool (`run_in_background: true`):

   ```
   python "<skill dir>/serve.py" --dir "<drafts folder>"
   ```

   It prints `Serving <folder> at http://localhost:4178/viewer.html?file=<name>.mmd`. If it says that port 4178 is in use, a server probably already runs. Make sure that `curl -s http://localhost:4178/<name>.mmd` returns your draft, and then reuse that server. Keep port 4178 if you can: notes are stored in the browser per origin (host and port), so a new port shows no old notes.
2. Open `http://localhost:4178/viewer.html?file=<name>.mmd` in the built-in browser pane, with `mcp__Claude_Browser__preview_start` and `url`, or with `mcp__Claude_Browser__navigate` if the pane is already open. Use `localhost`, not `127.0.0.1`: they are separate origins, so notes saved under one do not show under the other.
3. Wait about 3 seconds, then read the error line with `mcp__Claude_Browser__javascript_tool`:

   ```js
   await new Promise(r => setTimeout(r, 3000));
   const e = document.getElementById('error'); e.hidden ? 'ok' : e.textContent
   ```

   If it returns an error (file not found, or a Mermaid parse error with the line), fix the draft and reload.
4. Take one screenshot with `mcp__Claude_Browser__computer` to make sure that the diagram looks right. If `mcp__Claude_Browser__tabs_context` says the pane is hidden, the page has no size and the viewer waits. Ask the user to show the pane, or set a size with `mcp__Claude_Browser__resize_window` (for example 1280 x 800) and reload.
5. Tell the user that the diagram is open in the browser pane.

Never publish an Artifact for a diagram.

## 3. Iterate

To change the diagram, edit the `.mmd` file and reload the page (`location.reload()` with `javascript_tool`, or ask the user to press F5). The server sends no cache headers, so the reload shows the new file. Notes stay after a reload.

When the user says that they added notes, run `window.annotations()` in the pane with `javascript_tool`. It returns one object per note:

| Field | Meaning |
|---|---|
| `type` | `pen`, `arrow`, `rect`, `ellipse` or `text` |
| `color` | `red`, `yellow`, `green`, `blue` or `white` |
| `text` | the words of a text note |
| `from`, `pointsTo` | for an arrow: what its start and its tip touch |
| `covers` | for other shapes: every node or container that the shape overlaps |
| `nearest` | for other shapes: the node closest to the shape's center |
| `selected` | true if the user selected the note, often to say "this one" |
| `containersCollapsed` | the containers that are collapsed in the view |

A touched element reads like `node "Check the claims" (id: check)` or `container "Build stage" (id: build)`. The `id` is the id in the `.mmd` source. Apply each note to the source by that id, not by its position on screen. In a diagram without nodes (for example a sequence diagram) the targets are text labels, such as `label "Agent" (id: A)`. If a note touches nothing, read its `text` and its `nearest` element together.

## 4. Hand off

When the user approves the diagram, give the final Mermaid source, with its frontmatter, in a fenced `mermaid` block for the document.

## Viewer controls (for the user)

- Mouse wheel: zoom. Middle mouse button or arrow keys: pan. The left button never pans.
- Right-click menu: Fit to window `1`, Actual size `2`, Reload `F5`, Collapse all `3`, Expand all `4`. The Containers group shows only for Agentflow `flow` containers and flowchart `subgraph`s.
- Click a container title to collapse or expand it.
- Bottom toolbar: Select and move `V`, Pen `P`, Arrow `A`, Rectangle `R`, Ellipse `O`, Text `T`, color, Undo `Ctrl+Z`, Redo `Ctrl+Y`, Delete (`Del`, clears all if nothing is selected).
- Select: drag a box on empty space, or Shift+click to add. Drag to move the selection.
- Double-click a note to edit it: drag the handles to reshape, or type to change text. Shift+Enter adds a line.
