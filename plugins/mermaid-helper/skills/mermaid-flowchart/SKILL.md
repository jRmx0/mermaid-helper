---
name: mermaid-flowchart
description: Draw Mermaid flowcharts of processes, pipelines and decision trees. Use when the user wants a flowchart, a process or workflow diagram, a CI/CD or data pipeline, a decision tree, an approval flow, a retry loop, or asks to "draw the steps of X". Hands the drawing to the mermaid-viewer skill, which saves the draft and gives the link.
---

# Mermaid flowchart

A flowchart (keyword `flowchart`, stable in Mermaid 12.3.0) shows steps, decisions and the order between them. The `@{ shape: ... }` node syntax needs Mermaid 11.3.0 or later.

## Flowchart or another type

Use a flowchart for a process with steps and branches: a business process, a CI pipeline, a decision tree, a retry loop.

Use `mermaid-agentflow` when the steps are done by AI agents with tools and reference documents. Use a sequence diagram when the point is who sends which message to whom and in what order, and a state diagram when the point is the states one thing moves through.

## Syntax reference

Header: `flowchart` and a direction on the same line: `TD` (or `TB`), `LR`, `BT`, `RL`. Use `TD` for processes and decision trees, `LR` for pipelines.

| Node | Shape | Use for |
|---|---|---|
| `id[Text]` | Rectangle | A step |
| `id([Text])` | Stadium | Start and end |
| `id{Text}` | Diamond | A decision; label it as a question |
| `id[/Text/]` | Parallelogram | Input or output |
| `id[(Text)]` | Cylinder | A database |
| `id@{ shape: doc, label: "Text" }` | Document | A document or report |
| `id@{ shape: delay, label: "Text" }` | Half-rounded rectangle | A wait or delay |
| `id@{ shape: hex, label: "Text" }` | Hexagon | A side effect: deploy, send, publish |

The full shape list with meanings is the table "Complete List of New Shapes" in the flowchart docs (Context7: library `/mermaid-js/mermaid`, version 12.3.0, query "flowchart expanded node shapes complete list").

| Edge | Meaning |
|---|---|
| `a --> b` | Sequence |
| `a -- yes --> b` | Sequence with a label. `a -->\|yes\| b` is the same. |
| `a -.-> b` | Weak link: reads, writes, optional |
| `a ==> b` | The main path, when you want to stress it |
| `a --> b --> c` | A chain |
| `a --> b & c` | Fan out to b and c; `a & b --> c` fans in |

Group nodes with a subgraph. An edge can start or end at the subgraph id.

```
subgraph build["Build"]
  install[Install deps] --> compile[Compile]
end
```

Mark nodes with a class, for example a failure end: `classDef bad stroke:#e5484d,stroke-width:2px` and `class failed bad`. Use classes sparingly; the theme already styles nodes.

## Drawing rules

- Start the source with the frontmatter that the `mermaid-viewer` skill prescribes (theme, look, layout), then the `flowchart` header.
- Declare every node once, with its label, at the top; write the edges below. Short ids, labels in the shape.
- Give every flow one start and at least one end (stadium shapes).
- Label every edge out of a decision (`yes`/`no`, or the case).
- Do not use `end`, `call`, `class`, `click`, `style` or `subgraph` as node ids: they are keywords and give a parse error (for example `call` fails with "got 'CALLBACKNAME'"). `End` or `done` is fine.
- Put a label with `(`, `)`, `[`, `]`, `{`, `}` or `"` in quotes: `id["Retry (max 3)"]`.

## Examples

All examples in `examples/` render with Mermaid 12.3.0.

| File | Shows |
|---|---|
| `examples/01-simple-process.mmd` | TD process: start and end, decision, database, document, weak links |
| `examples/02-ci-pipeline.mmd` | LR pipeline: two subgraphs, fan out and fan in with `&`, thick edge, an edge from a subgraph |
| `examples/03-retry-loop.mmd` | TD retry loop: input, two decisions, delay, a loop back, a class on the failure end |

## Checklist before you save the diagram

- The source starts with the viewer skill's frontmatter.
- The header is `flowchart` with the direction on the same line.
- No node id is a keyword.
- Every decision edge has a label.

## Last step

Hand off to the `mermaid-viewer` skill: it saves the draft with `draft_insert` and gives the user the link.
