// Headless snapshot of one revision for draft_get_image: a local Chrome or Edge loads /snapshot/<id>/<rev> twice,
// once to read the layout facts from the DOM and once for a screenshot sized to the diagram. Design: wiki/Design.md.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { HttpError } from "./validate";

const CANDIDATES: Record<string, string[]> = {
  win32: [
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
    `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`,
  ],
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ],
  linux: ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"],
};

/** MERMAID_HELPER_BROWSER, else the first Chrome, Edge or Chromium found in the usual places, else null. */
export function findBrowser(env = process.env): string | null {
  if (env.MERMAID_HELPER_BROWSER) return env.MERMAID_HELPER_BROWSER;
  return (CANDIDATES[process.platform] ?? []).find((p) => existsSync(p)) ?? null;
}

export type Snapshot = { png: string; facts: Record<string, any> };
const MAX_SIDE = 4000; // CSS px; the PNG has twice as many pixels (device scale factor 2)
const TIMEOUT_MS = 60_000;

function run(browser: string, args: string[]): Promise<string> {
  return new Promise((res, rej) => {
    const p = spawn(browser, args, { stdio: ["ignore", "pipe", "ignore"], windowsHide: true });
    let out = "";
    p.stdout.on("data", (c) => (out += c));
    const timer = setTimeout(() => p.kill(), TIMEOUT_MS);
    p.on("error", (e) => (clearTimeout(timer), rej(new HttpError(500, "no_browser", `Cannot start the browser ${browser}: ${e.message}`))));
    p.on("close", () => (clearTimeout(timer), res(out)));
  });
}

/** Renders `url` in a headless browser with a throwaway profile. Throws HttpError on a render error or a browser failure. */
export async function takeSnapshot(browser: string, url: string): Promise<Snapshot> {
  const dir = await mkdtemp(join(tmpdir(), "mh-snap-"));
  // The own profile keeps the headless run apart from a browser the user has open.
  const base = ["--headless=new", "--disable-gpu", "--no-first-run", "--no-default-browser-check", "--hide-scrollbars",
    `--user-data-dir=${join(dir, "profile")}`, "--force-device-scale-factor=2", "--virtual-time-budget=30000"];
  try {
    const dom = await run(browser, [...base, "--dump-dom", url]);
    const json = dom.match(/<script id="layout" type="application\/json">([\s\S]*?)<\/script>/)?.[1];
    if (!json) throw new HttpError(502, "snapshot_failed", "The headless browser did not finish rendering the snapshot page (no network for cdn.jsdelivr.net?).");
    const facts = JSON.parse(json);
    if (facts.state !== "ok") throw new HttpError(422, "render_error", `The revision does not render: ${facts.message}`, { line: facts.line ?? null });
    const pad = 32; // snapshot.html pads the diagram by 16 px on each side
    const size = [facts.width + pad, facts.height + pad].map((n: number) => Math.min(Math.ceil(n), MAX_SIDE));
    const file = join(dir, "shot.png");
    await run(browser, [...base, `--window-size=${size[0]},${size[1]}`, `--screenshot=${file}`, url]);
    const png = await readFile(file).catch(() => null);
    if (!png) throw new HttpError(502, "snapshot_failed", "The headless browser did not write a screenshot.");
    delete facts.state;
    return { png: png.toString("base64"), facts };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
