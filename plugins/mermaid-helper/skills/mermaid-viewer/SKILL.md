---
name: mermaid-viewer
description: Use every time you are about to show, draw, draft, sketch or revise a diagram of any kind (flowchart, sequence, agentflow, class, state, ER, architecture, process, or "draw me a picture of X"), even if the user does not say Mermaid, also when the user says they added notes to a diagram or asks about an earlier draft. Diagrams are drafted with the mermaid-helper draft_* tools and the user opens the link in their own browser. Never use an Artifact, an inline widget or any browser tool for a diagram.
---

# Mermaid viewer

A diagram is a draft kept by the mermaid-helper daemon. You save the full Mermaid source with the `draft_*` tools, look at your own render with `draft_get_image`, the user opens the draft's link in their own browser, looks at it and draws notes on it, you read the notes and save a new revision, and at the end you hand off the final source.

You never open the link and never use browser tools (`mcp__Claude_Browser__*`, `mcp__claude-in-chrome__*`, computer use) or an Artifact for a diagram. To see the diagram yourself, use `draft_get_image`: the daemon draws it in a headless browser, so it works with no viewer tab and in a subagent. The tools are all you need, so a subagent can draft diagrams the same way.

## Tools

All eight tools have the prefix `mcp__plugin_mermaid-helper_drafts__`. If they are listed as deferred tools, load all of them first with one `ToolSearch` call:

```
select:mcp__plugin_mermaid-helper_drafts__draft_insert,mcp__plugin_mermaid-helper_drafts__draft_modify,mcp__plugin_mermaid-helper_drafts__draft_get_notes,mcp__plugin_mermaid-helper_drafts__draft_get_image,mcp__plugin_mermaid-helper_drafts__draft_get_revision,mcp__plugin_mermaid-helper_drafts__draft_find,mcp__plugin_mermaid-helper_drafts__draft_get_url,mcp__plugin_mermaid-helper_drafts__draft_delete
```

| Tool | Use it to |
|---|---|
| `draft_insert` | create a new draft (`source`, `title`); returns `id`, `link`, `rev`, `render` |
| `draft_modify` | save a new revision: the whole `source`, never a diff; returns `rev`, `render` |
| `draft_get_notes` | read the user's notes and the latest `render` |
| `draft_get_image` | look at one revision as drawn (`id`, `rev`): a PNG plus the box of each node and container |
| `draft_get_revision` | read the source of one revision (`id`, `rev`) |
| `draft_find` | list this project's drafts (`all: true` for every project and archived ones) |
| `draft_get_url` | get a draft's `link` again |
| `draft_delete` | delete a draft for good, only when the user asks for that draft to be deleted |

## 1. Write the source

1. If a `mermaid-<type>` skill exists for the diagram type (for example `mermaid-agentflow`), load it for the drawing rules. Otherwise read the Mermaid docs with Context7, library `/mermaid-js/mermaid`, version 12.3.0.
2. Start every diagram with this frontmatter:

   ```
   ---
   config:
     theme: redux-dark-color
     look: neo
     layout: elk
   ---
   ```

   Use `theme: redux-color` only if the user asks for a light diagram. The style lives in the source because the source travels into the final document.

## 2. Insert and give the link

1. Call `draft_insert` with the source and a short `title` (for example "Login flow").
2. Give the user the `link` once and ask them to open it in their browser. Do not open it yourself.
3. Read `render`:
   - `ok`: the diagram rendered in an open viewer tab.
   - `error`: `message` and `line` (1-based, frontmatter included). Fix the source and call `draft_modify`.
   - `no_tab`: no viewer tab is open, so the source is not checked yet. Say so; it is checked when they open the link.
   - `timeout`: a tab is open but did not answer. Call `draft_get_notes` later to get the result.
4. Check your own work (see "Checking your render") before the user looks at it.

## 3. Revise from notes

When the user says they added notes, or asks for a change:

1. Call `draft_get_notes`. Also check its `render` and fix an `error` first.
2. Apply each note to the source by element id (see "Reading notes"), not by position on the screen.
3. Call `draft_modify` with the whole new source. Do not give the link again: the open tab redraws by itself. Read `render` as above.
4. Check your own work again (see "Checking your render").

Notes carry forward: a note stays on every later revision until the user deletes it. A note whose `rev` is lower than the revision you last saved predates your last change and may be done already; act on notes drawn on your latest revision first, and ask if an old one is unclear. Never ask the user to delete notes for you.

## 4. Earlier drafts and revisions

- To resume a draft the user mentions, call `draft_find` and match the `title`; then `draft_get_revision` with the latest `rev` before you edit it, and `draft_get_url` if they need the link.
- When the user refers to an older version ("as it was before", "rev 3"), read it with `draft_get_revision`.
- Drafts are permanent. Call `draft_delete` only when the user asks to delete that draft.

## 5. Hand off

When the user approves the diagram, give the final source, with its frontmatter, in a fenced `mermaid` block for the document.

## Checking your render

After every `draft_insert` and `draft_modify`, call `draft_get_image` with the `id` and the new `rev`, look at the image, and fix what you see before you tell the user the draft is ready. `render: no_tab` does not matter here: the image does not need a viewer tab.

1. Look for: overlapping or cut-off labels, crossed or tangled lines that a different order would avoid, a title or label line that is not centered, wrong colors or styles, and elements that are missing or in the wrong container.
2. Use the layout facts for what the eye cannot judge well. `labelLineOffsets` gives each label line's center minus its element's center, in px: an offset other than 0 (or one or two px) means that line is not centered. `box` gives each element's position and size.
3. If you find a problem, fix the source, call `draft_modify`, and check the new revision. Stop after three tries and tell the user what is still wrong.
4. If `draft_get_image` fails because no Chrome, Edge or Chromium is installed (or the headless page cannot load Mermaid from cdn.jsdelivr.net), say so once and go on with `render` alone. The fix for the user is to install one, or to set `MERMAID_HELPER_BROWSER` to the browser's program path.

The image is for your own check. It never replaces the user's feedback: the user's notes still come only through `draft_get_notes`.

## Reading notes

Each note from `draft_get_notes` has:

| Field | Meaning |
|---|---|
| `type` | `pen`, `arrow`, `rect`, `ellipse` or `text` |
| `color` | `red`, `yellow`, `green`, `blue` or `white`; the user may say "the red note" |
| `text` | the words of a text note, or a label on a shape; may be empty |
| `from`, `pointsTo` | arrow only: the element at its tail and at its head |
| `covers` | pen, rect, ellipse: the elements inside the shape |
| `nearest` | the element closest to the note |
| `selected` | the user had it selected, often meaning "this one" |
| `rev` | the revision it was drawn on |
| `collapsed` | ids of the containers that were collapsed when it was drawn |

An element is `{ kind, id, label }`: `kind` is `node`, `container` or `edge`; `id` is the id in the source (an edge is `<from>-><to>`); `label` is its text. If a note touches nothing, read its `text` together with its `nearest` element.

## Viewer for the user

If the user asks what they can do in the viewer: zoom, pan and collapse containers; draw notes with the note tools (pen, arrow, rectangle, ellipse, text) in named colors; step through revisions and restore an old one; use the drafts side panel to find, pin, archive, rename, delete or export drafts; and read or copy the source, with a diff against the previous revision, in the source panel. Pin, archive, rename and restore are theirs alone: the tools cannot do them.
