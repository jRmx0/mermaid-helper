# Setup

## Prerequisites

[Bun](https://bun.sh) must be on the `PATH` of the Claude Code process: the plugin runs `bun server/adapter.ts` and starts its daemon with Bun. Check in the terminal you start Claude Code from:

```
bun --version
```

If you just installed Bun, restart Claude Code. Apps launched from a desktop icon (for example the Claude desktop app) keep the `PATH` they started with, so restart them too.

## Install

In Claude Code:

```
/plugin marketplace add jRmx0/mermaid-helper
/plugin install mermaid-helper@mermaid-helper
```

On Claude Code 2.1.275 or later, one step also works: `/plugin install mermaid-helper --marketplace jRmx0/mermaid-helper`. Then check `/mcp`: the `plugin:mermaid-helper:drafts` server should be connected.

## Update

Every commit on `release` is a new version.

- By hand: `/plugin marketplace update mermaid-helper` (CLI: `claude plugin marketplace update mermaid-helper`) refreshes the listing only; then update the plugin from the **Installed** tab of `/plugin`, or run `claude plugin update mermaid-helper@mermaid-helper`.
- Automatically: run `/plugin`, open the **Marketplaces** tab, select `mermaid-helper` and turn auto-update on. It is off by default for third-party marketplaces.

## Try unreleased work from `development`

Both are confirmed by the [Claude Code plugin docs](https://code.claude.com/docs/en/plugins/install.md):

- **Marketplace at a ref**: `/plugin marketplace add jRmx0/mermaid-helper#development` (CLI: `claude plugin marketplace add jRmx0/mermaid-helper#development`; `@development` also works on the CLI). A marketplace added at a ref follows the latest commit of that ref. Remove the `release` one first (`/plugin marketplace remove mermaid-helper`), since both would have the same name. Whether the plugin itself is then taken from `development` (its source is a relative path) is inferred from the docs, not stated: check the installed files.
- **Local clone, one session**: `claude --plugin-dir <clone>/plugins/mermaid-helper`. It loads for that session only and shows in `claude --plugin-dir <path> plugin list` as `mermaid-helper@inline`. An installed plugin of the same name is skipped while it is loaded.

## Switch off the old loose skills

Earlier versions of these skills were loose `mermaid-viewer` and `mermaid-agentflow` skills (for example uploaded to Claude Desktop). They trigger on the same requests and draw with browser tools. Remove or disable them so only the plugin's skills answer.

## Where drafts live

`~/.mermaid-helper/drafts/<id>/` (the daemon log is `~/.mermaid-helper/daemon.log`). Drafts are deleted only when you ask for it. See [Troubleshooting](Troubleshooting.md#reset-data) and the [API](API.md#storage).
