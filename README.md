# mermaid-helper

A Claude Code plugin for drafting Mermaid diagrams with an agent: the agent writes a draft, you open a link in your browser, watch it update live, draw notes on it, and the agent revises.

Status: v0.1.0 in preparation. See [Documentation](#documentation) and the [v0.1.0 issues](https://github.com/jRmx0/mermaid-helper/milestones).

## Install

In Claude Code:

```
/plugin marketplace add jRmx0/mermaid-helper
/plugin install mermaid-helper@mermaid-helper
```

On Claude Code 2.1.275 or later, one step also works: `/plugin install mermaid-helper --marketplace jRmx0/mermaid-helper`.

## Update

Every commit on `release` is a new version.

- By hand: `/plugin marketplace update mermaid-helper`, then update the plugin from the **Installed** tab of `/plugin`.
- Automatically: run `/plugin`, open the **Marketplaces** tab, select `mermaid-helper` and turn auto-update on. It is off by default for third-party marketplaces.

## Documentation

- [Workflow](wiki/Workflow.md): the drafting loop, for you and for the agent.
- [Architecture](wiki/Architecture.md): daemon, MCP adapter, viewer, storage, security.
- [Design](wiki/Design.md): intent, goals and decisions.
- [API](wiki/API.md): storage layout and HTTP/SSE routes.
