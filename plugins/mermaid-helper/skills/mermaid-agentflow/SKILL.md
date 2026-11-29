---
name: mermaid-agentflow
description: Draw Mermaid Agentflow diagrams (agentflow-beta) of AI agent workflows. Use when the user wants a diagram of an AI agent, a multi-agent pipeline, an agent's tools, reference documents, decisions, review loops or failure paths, or asks to "draw how the agents work together". Hands the drawing to the mermaid-viewer skill, which saves the draft and gives the link.
---

# Mermaid Agentflow

Agentflow is a beta Mermaid diagram type (Mermaid 12.3.0, keyword `agentflow-beta`) for AI agent workflows. It looks like a flowchart, but its shapes and edges have agent meanings: tasks, tools, reference documents, side effects and failure paths. The syntax can change before the stable release.

## Agentflow or flowchart

Use Agentflow when the diagram shows agents: what each agent does, which tools it calls, what it consults, where it decides, and where it fails.

Use a plain `flowchart` when the diagram has no agents, for example a business process, a CI pipeline or a decision tree. Use a plain flowchart also when the target renderer does not support Mermaid 12.3.0.

## Syntax reference

Header: `agentflow-beta` and a direction `TB`, `TD`, `BT`, `LR` or `RL` on the same line, for example `agentflow-beta TB`. A separate `direction TB` line also renders, but always write the direction on the header line.

Nodes are declared as in a flowchart: `id["Label"]`. The shape goes in an `@{ shape: ... }` block after the label: `search["kb_search"]@{ shape: tool }`.

| Shape alias | Meaning | Underlying shape |
|---|---|---|
| `task` | Work that an agent does | `roundedRect` |
| `tool` | A callable function, API or subroutine | `subroutine` |
| `input` | Data that enters the workflow | `lean-right` |
| `decision` | A branch point | `diamond` |
| `refdoc` | Reference material that an agent consults | `lin-doc` |
| `action` | A side effect: send, write, publish | `hexagon` |

Canonical Mermaid shape names also work. The flowchart docs list them with their purpose in the table "Complete List of New Shapes" (Context7: library `/mermaid-js/mermaid/mermaid_12.3.0`, query "flowchart expanded node shapes complete list").

| Edge | Meaning |
|---|---|
| `a --> b` | Sequence. Control or data flows from a to b. |
| `a -.- b` | Reference. a consults b. No control passes. |
| `a --x b` | Failure. The failure path out of a. |
| `a -- yes --> b` | A sequence edge with a label. |
| `a -- refund fails --x b` | A failure edge with a label. `a --x\|refund fails\| b` gives the same result. |
| `a -.-\|consults\| b` | A reference edge with a label. Only this pipe form works: `a -. consults .- b` and `a -- consults -.- b` fail with a parse error. |
| `a --> b --> c` | A chain. |

Containers group the nodes of one agent. Containers can nest. A node that you declare inside a container belongs to it.

```
flow writer["Writer Agent"]
  draft["Draft notes"]@{ shape: task }
end
```

Collapse a container to one summary node with `writer@{ view: "collapsed" }` on its own line after `end`. Edges that cross the container boundary then end at the summary node. Edges inside the container are not drawn.

Agentflow has its own configuration namespace `agentflow` with `nodeSpacing` and `rankSpacing` (default 50), `diagramPadding` (default 8), `titleTopMargin` (default 25) and `useMaxWidth` (default true).

## Drawing rules

Start the source with the frontmatter that the `mermaid-viewer` skill prescribes (theme, look, layout), then the `agentflow-beta` header. Other renderers use `default`, `classic` and `dagre` when the frontmatter does not set them.

## Examples

All examples in `examples/` render with Mermaid 12.3.0.

| File | Shows |
|---|---|
| `examples/01-single-agent.mmd` | One agent, LR, tool, refdoc, decision, two actions |
| `examples/02-review-loop.mmd` | Two agents, review loop, failure path |
| `examples/03-collapsed.mmd` | Three agents, the middle one collapsed, failure path out of it |

## Checklist before you save the diagram

- The source starts with the viewer skill's frontmatter.
- The header is `agentflow-beta` with the direction on the same line.

## Last step

Hand off to the `mermaid-viewer` skill: it saves the draft with `draft_insert` and gives the user the link.
