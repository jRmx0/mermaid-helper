# Adding a diagram type

Each diagram type is one skill, `plugins/mermaid-helper/skills/mermaid-<type>/`. The `mermaid-viewer` skill does the saving and the link; a type skill only knows how to draw its type. Worked example: `skills/mermaid-agentflow/`.

## Layout

```
skills/mermaid-<type>/
  SKILL.md
  examples/01-<name>.mmd
  examples/02-<name>.mmd
```

## SKILL.md

- **Frontmatter**: `name: mermaid-<type>` and a `description` that triggers. Say what the type is for and the phrases that should load it ("Use when the user wants a diagram of ..."), and end with "Hands the drawing to the mermaid-viewer skill".
- **Body**, in this order (as in `mermaid-agentflow`):
  1. What the type is, its Mermaid keyword and the minimum Mermaid version.
  2. When to use it and when a plainer type (e.g. `flowchart`) fits better.
  3. Syntax reference: header, shapes, edges, grouping. Only syntax you rendered yourself.
  4. Drawing rules. Start the source with the frontmatter the `mermaid-viewer` skill prescribes.
  5. Examples: a table of files in `examples/` and what each shows. Every example must render.
  6. Checklist before saving.
  7. Last step: "Hand off to the `mermaid-viewer` skill: it saves the draft with `draft_insert` and gives the user the link."

## Check that the examples render

1. Start a daemon on a temporary root and port, so your real drafts are untouched:

   ```powershell
   $env:MERMAID_HELPER_ROOT = "$env:TEMP\mh-test"; $env:MERMAID_HELPER_PORT = "4190"
   bun plugins/mermaid-helper/server/daemon.ts
   ```

2. Open `http://127.0.0.1:4190` in a browser tab (a tab must be open, or the result is `no_tab`).
3. Post each example; the response carries `render`, which must be `ok` (on `error` it has `message` and `line`):

   ```
   curl -X POST http://127.0.0.1:4190/api/drafts -H "Content-Type: application/json" -d '{"title":"t","folder":"C:\\tmp","source":"<escaped source>"}'
   ```

   Build the JSON from the file with a tool (`jq -Rs '{title:"t",folder:"/tmp",source:.}' file.mmd`) rather than escaping by hand.
4. Stop it: `POST /api/shutdown`.

## Validate the plugin

```
claude plugin validate plugins/mermaid-helper
```

Then a headless trigger check, to see that the description loads your skill:

```
claude -p --plugin-dir plugins/mermaid-helper "Draw a <type> diagram of ..."
```

Confirm the answer used your skill and the `draft_*` tools, not an Artifact or browser tools.
