// Reuse, replace or start the viewer daemon. Used by the MCP adapter. Design: wiki/Design.md "MCP adapter".
import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, openSync, renameSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { API } from "./daemon";

const DAEMON = join(import.meta.dir, "daemon.ts");
const LOG_MAX = 1024 * 1024;
const START_MS = 3000;

export type Target = { root: string; port: number };
export type Running = { url: string; port: number; root: string; api: number };
type Health = { state: "down" } | { state: "foreign"; detail: string } | { state: "ours"; api: number; root: string };

export function defaultTarget(env = process.env): Target {
  return {
    root: resolve(env.MERMAID_HELPER_ROOT || join(homedir(), ".mermaid-helper")),
    port: Number(env.MERMAID_HELPER_PORT || 4178),
  };
}

export const logPath = (root: string) => join(root, "daemon.log");

async function health(port: number): Promise<Health> {
  let res: Response;
  try {
    res = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1000) });
  } catch (e) {
    if ((e as Error).name === "TimeoutError") return { state: "foreign", detail: "it accepts connections but does not answer" };
    return { state: "down" };
  }
  const body: any = await res.json().catch(() => null);
  if (body?.app !== "mermaid-helper" || typeof body.api !== "number")
    return { state: "foreign", detail: `GET /api/health answered HTTP ${res.status} without the mermaid-helper reply` };
  return { state: "ours", api: body.api, root: body.root };
}

const foreignError = (port: number, detail: string) =>
  new Error(`Port ${port} is used by another program (${detail}). Stop it, or set MERMAID_HELPER_PORT to another port.`);

/** Return a running daemon with our API version, starting or replacing one if needed. */
export async function ensureDaemon(target: Target = defaultTarget()): Promise<Running> {
  const { port, root } = target;
  const running = (h: { api: number; root: string }) => ({ url: `http://127.0.0.1:${port}`, port, root: h.root, api: h.api });

  let h = await health(port);
  if (h.state === "foreign") throw foreignError(port, h.detail);
  if (h.state === "ours" && h.api >= API) return running(h);
  if (h.state === "ours") {
    // Older daemon, likely from before a plugin update: ask it to stop, then take the port.
    await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: "POST" }).catch(() => {});
    if (!(await waitFor(port, (x) => x.state === "down")))
      throw new Error(`The old mermaid-helper daemon (api ${h.api}) on port ${port} did not stop after POST /api/shutdown.`);
  }

  spawnLauncher(target);
  const up = await waitFor(port, (x) => x.state === "foreign" || (x.state === "ours" && x.api >= API));
  if (up?.state === "foreign") throw foreignError(port, up.detail);
  if (up?.state === "ours") return running(up);
  throw new Error(`The mermaid-helper daemon did not start on port ${port} within ${START_MS / 1000} s. See its log: ${logPath(root)}`);
}

async function waitFor(port: number, ok: (h: Health) => boolean): Promise<Health | null> {
  const end = Date.now() + START_MS;
  while (Date.now() < end) {
    const h = await health(port);
    if (ok(h)) return h;
    await Bun.sleep(100);
  }
  return null;
}

// A detached launcher that exits at once leaves the daemon without a parent, so a
// process-tree kill of the session cannot reach it (Design.md "Spike findings").
function spawnLauncher({ root, port }: Target) {
  mkdirSync(root, { recursive: true });
  spawn(process.execPath, [import.meta.path, "--launch"], {
    detached: true,
    stdio: "ignore",
    windowsHide: true,
    cwd: root, // not the session folder, which a long-lived process would lock on Windows
    env: { ...process.env, MERMAID_HELPER_ROOT: root, MERMAID_HELPER_PORT: String(port) },
  }).unref();
}

function launch() {
  const { root } = defaultTarget();
  const log = logPath(root);
  try {
    if (statSync(log).size > LOG_MAX) renameSync(log, `${log}.1`);
  } catch {} // no log yet, or another launcher holds it open
  try {
    const fd = openSync(log, "a");
    spawn(process.execPath, [DAEMON], { detached: true, stdio: ["ignore", fd, fd], windowsHide: true, cwd: root, env: process.env }).unref();
  } catch (e) {
    appendFileSync(log, `${new Date().toISOString()} launcher: ${e}\n`);
  }
  process.exit(0);
}

if (import.meta.main && process.argv.includes("--launch")) launch();
