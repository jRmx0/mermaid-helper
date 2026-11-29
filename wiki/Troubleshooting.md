# Troubleshooting

Where things live: the daemon listens on `127.0.0.1:4178`; data and the daemon log are in `~/.mermaid-helper` (see [Setup](Setup.md)). The HTTP routes are in the [API](API.md).

## Port 4178 is used by another program

The draft tools fail with:

> Port 4178 is used by another program (<detail>). Stop it, or set MERMAID_HELPER_PORT to another port.

Stop the other program, or move the daemon: set `MERMAID_HELPER_PORT` in the environment Claude Code starts from, then restart Claude Code. Links then use the new port.

Check what holds the port (PowerShell): `Get-NetTCPConnection -LocalPort 4178 | Select OwningProcess` then `Get-Process -Id <pid>`.

## The daemon does not start

Error: `The mermaid-helper daemon did not start on port 4178 within <n> s. See its log: <path>`.

- Read `~/.mermaid-helper/daemon.log` (the previous one is `daemon.log.1`). Launcher failures are logged there too.
- `bun` must be on the PATH of the Claude Code process: `bun --version` in the same terminal. See [Setup](Setup.md#prerequisites).
- Try it by hand: `bun <plugin folder>/server/daemon.ts`; the error shows in the terminal.

## The tools are not listed, or are deferred

- Run `/mcp` in Claude Code: the `plugin:mermaid-helper:drafts` server must be connected. If it failed, `bun` is the usual cause.
- Check `/plugin`: the plugin is installed and enabled. Restart Claude Code after changing it.
- The tools are named `mcp__plugin_mermaid-helper_drafts__draft_*`. When Claude Code lists them as deferred, the agent loads them with `ToolSearch` (the `mermaid-viewer` skill does this). If it does not, ask it to "load the mermaid-helper draft tools".

## Render shows `no_tab`

No viewer tab was open when the revision was saved, so the diagram was not checked. Open the draft's link in your browser; it is rendered and checked on open. Ask the agent for the link again if needed (`draft_get_url`). `timeout` means a tab is open but did not answer in about 3 s; the agent can read the result later.

## The viewer says it cannot load Mermaid (CDN blocked)

The viewer loads Mermaid and the ELK layout from `cdn.jsdelivr.net`, and syntax highlighting (Shiki) from the same host. The page shows "Cannot load Mermaid from cdn.jsdelivr.net…" (or, for highlighting only, "Syntax highlighting is unavailable…"). Allow that host (firewall, proxy, ad blocker) and reload the page. There is no offline mode.

## Stop or restart the daemon

The daemon is started by the first session that needs it and keeps running. To stop it:

```powershell
Invoke-RestMethod -Method Post http://127.0.0.1:4178/api/shutdown
```

or, with curl (macOS, Linux, Git Bash):

```
curl -X POST http://127.0.0.1:4178/api/shutdown
```

It starts again by itself on the next draft tool call. The adapter also restarts a daemon with an older API version after a plugin update.

## Reset data

Drafts are plain files in `~/.mermaid-helper/drafts/<id>/`. Nothing deletes them except `draft_delete` or `DELETE /api/drafts/<id>`.

1. Stop the daemon (above).
2. Back up: copy `~/.mermaid-helper` somewhere safe.
3. Delete `~/.mermaid-helper/drafts` (everything) or a single `drafts/<id>` folder. Keep the rest.
4. A draft folder whose `meta.json` cannot be read is skipped and logged, never deleted for you.
