> **Moved.** This plugin now lives in [jRmx0/plugins](https://github.com/jRmx0/plugins), folder `plugins/mermaid-helper`. Install it with `claude plugin marketplace add jRmx0/plugins` and `claude plugin install mermaid-helper@plugins`. This repo is archived.

# mermaid-helper

A Claude Code plugin for drafting Mermaid diagrams with an agent: the agent writes a draft, you open a link in your browser, watch it update live, draw notes on it, and the agent revises.

Status: v0.3.1 released. See [Documentation](#documentation) and the [releases](https://github.com/jRmx0/mermaid-helper/releases). Requires [Bun](https://bun.sh) (see [Setup](wiki/Setup.md)).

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

- [Setup](wiki/Setup.md): prerequisites, install, update, trying `development`.
- [Troubleshooting](wiki/Troubleshooting.md): port, daemon, tools, CDN, reset.
- [Adding a diagram type](wiki/Adding-a-diagram-type.md): the `skills/mermaid-<type>/` convention.
- [Workflow](wiki/Workflow.md): the drafting loop, for you and for the agent.
- [Architecture](wiki/Architecture.md): daemon, MCP adapter, viewer, storage, security.
- [Design](wiki/Design.md): intent, goals and decisions.
- [API](wiki/API.md): storage layout and HTTP/SSE routes.
