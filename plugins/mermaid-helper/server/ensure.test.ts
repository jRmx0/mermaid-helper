import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { API, startDaemon } from "./daemon";
import { ensureDaemon, logPath, type Target } from "./ensure";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
});

function freePort() {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = s.port!;
  s.stop(true);
  return port;
}

function target(): Target {
  const root = mkdtempSync(join(tmpdir(), "mh-ensure-"));
  const t = { root, port: freePort() };
  // Stop any daemon spawned on this port, then remove the root (retry: Windows may still hold the log).
  cleanup.push(async () => {
    await fetch(`http://127.0.0.1:${t.port}/api/shutdown`, { method: "POST" }).catch(() => {});
    for (let i = 0; i < 20; i++) {
      try {
        rmSync(root, { recursive: true, force: true });
        return;
      } catch {
        await Bun.sleep(100);
      }
    }
  });
  return t;
}

const health = async (port: number) => (await fetch(`http://127.0.0.1:${port}/api/health`)).json();

describe("ensureDaemon", () => {
  test("reuses a running daemon with our api", async () => {
    const t = target();
    const d = startDaemon(t);
    cleanup.push(() => d.stop());
    const r = await ensureDaemon(t);
    expect(r).toEqual({ url: `http://127.0.0.1:${t.port}`, port: t.port, root: d.root, api: API });
    expect(existsSync(logPath(t.root))).toBe(false); // nothing was spawned
  });

  test("starts a detached daemon when the port is free", async () => {
    const t = target();
    const r = await ensureDaemon(t);
    expect(r.api).toBe(API);
    expect(await health(t.port)).toEqual({ app: "mermaid-helper", api: API, root: t.root });
    expect(readFileSync(logPath(t.root), "utf8")).toContain("mermaid-helper daemon on");
  }, 15_000);

  test("replaces a daemon with an older api", async () => {
    const t = target();
    let shutdowns = 0;
    const old = Bun.serve({
      hostname: "127.0.0.1",
      port: t.port,
      fetch(req) {
        if (new URL(req.url).pathname === "/api/shutdown") {
          shutdowns++;
          setTimeout(() => old.stop(true), 10);
          return Response.json({ ok: true });
        }
        return Response.json({ app: "mermaid-helper", api: API - 1, root: "old" });
      },
    });
    cleanup.push(() => old.stop(true));
    const r = await ensureDaemon(t);
    expect(shutdowns).toBe(1);
    expect(r).toMatchObject({ api: API, root: t.root });
  }, 15_000);

  for (const [name, reply] of [
    ["plain text", () => new Response("hello")],
    ["another app's JSON", () => Response.json({ app: "other", api: 9 })],
  ] as const) {
    test(`refuses a foreign process answering ${name}`, async () => {
      const t = target();
      const s = Bun.serve({ hostname: "127.0.0.1", port: t.port, fetch: reply });
      cleanup.push(() => s.stop(true));
      await expect(ensureDaemon(t)).rejects.toThrow(`Port ${t.port} is used by another program`);
      await Bun.sleep(300);
      expect(existsSync(logPath(t.root))).toBe(false); // no spawn attempt
    });
  }

  test("two callers at once both get the one daemon", async () => {
    const t = target();
    const [a, b] = await Promise.all([ensureDaemon(t), ensureDaemon(t)]);
    expect(a).toEqual(b);
    expect(a.api).toBe(API);
  }, 15_000);
});

test("daemon exits quietly when its port is taken", async () => {
  const t = target();
  const s = Bun.serve({ hostname: "127.0.0.1", port: t.port, fetch: () => new Response() });
  cleanup.push(() => s.stop(true));
  const p = Bun.spawn([process.execPath, join(import.meta.dir, "daemon.ts")], {
    env: { ...process.env, MERMAID_HELPER_ROOT: t.root, MERMAID_HELPER_PORT: String(t.port) },
    stderr: "pipe",
  });
  expect(await p.exited).toBe(0);
  expect(await new Response(p.stderr).text()).toContain("already in use, exiting");
}, 15_000);
