import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDaemon } from "./daemon";

const ADAPTER = join(import.meta.dir, "adapter.ts");

function freePort() {
  const s = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response() });
  const port = s.port!;
  s.stop(true);
  return port;
}

// The adapter as Claude Code runs it: a child process spoken to over stdio.
function adapter(port: number, root: string) {
  const p = Bun.spawn([process.execPath, ADAPTER], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: { ...process.env, MERMAID_HELPER_ROOT: root, MERMAID_HELPER_PORT: String(port) },
  });
  const lines: any[] = [];
  const waiting: ((v: any) => void)[] = [];
  (async () => {
    let buf = "";
    for await (const chunk of p.stdout.pipeThrough(new TextDecoderStream())) {
      buf += chunk;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const msg = JSON.parse(buf.slice(0, i)); // throws if anything but JSON reaches stdout
        buf = buf.slice(i + 1);
        waiting.length ? waiting.shift()!(msg) : lines.push(msg);
      }
    }
  })();
  const next = () => (lines.length ? Promise.resolve(lines.shift()) : new Promise((r) => waiting.push(r)));
  let n = 0;
  return {
    proc: p,
    raw: (s: string) => p.stdin.write(s),
    next,
    async request(method: string, params?: unknown) {
      const id = ++n;
      p.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
      const r = await next();
      expect(r.id).toBe(id);
      return r;
    },
    async tool(name: string, args: Record<string, unknown> = {}) {
      const r = await this.request("tools/call", { name, arguments: args });
      const res = r.result;
      return { isError: !!res.isError, text: res.content[0].text as string, json: () => JSON.parse(res.content[0].text) };
    },
  };
}

let root: string;
let port: number;
let daemon: ReturnType<typeof startDaemon>;
let a: ReturnType<typeof adapter>;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "mh-adapter-"));
  port = freePort();
  daemon = startDaemon({ root, port, renderTimeoutMs: 200 });
  a = adapter(port, root);
});
afterAll(async () => {
  a.proc.kill();
  await daemon.stop();
  rmSync(root, { recursive: true, force: true });
});

describe("protocol", () => {
  test("initialize echoes the protocol version", async () => {
    const r = await a.request("initialize", { protocolVersion: "2099-01-01", capabilities: {}, clientInfo: { name: "t", version: "1" } });
    expect(r.result).toMatchObject({ protocolVersion: "2099-01-01", capabilities: { tools: {} }, serverInfo: { name: "mermaid-helper" } });
  });

  test("notifications get no reply, ping does", async () => {
    a.raw(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
    a.raw(JSON.stringify({ jsonrpc: "2.0", method: "tools/list" }) + "\n"); // no id: still a notification
    const r = await a.request("ping"); // the very next message must be the ping's reply
    expect(r.result).toEqual({});
  });

  test("unknown method is -32601, unknown tool -32602, bad JSON -32700", async () => {
    expect((await a.request("resources/list")).error.code).toBe(-32601);
    expect((await a.request("tools/call", { name: "nope", arguments: {} })).error.code).toBe(-32602);
    a.raw("{not json\n");
    expect((await a.next()).error.code).toBe(-32700);
  });

  test("tools/list has the eight tools with schemas", async () => {
    const { tools } = (await a.request("tools/list")).result;
    expect(tools.map((t: any) => t.name)).toEqual([
      "draft_insert", "draft_modify", "draft_get_notes", "draft_get_image", "draft_get_revision", "draft_find", "draft_get_url", "draft_delete",
    ]);
    for (const t of tools) expect(t.inputSchema.type).toBe("object");
  });
});

describe("tools against a test daemon", () => {
  let id: string;
  const src1 = "flowchart LR\n  a --> b\n";
  const src2 = "flowchart LR\n  a --> b --> c\n";

  test("draft_insert", async () => {
    const r = await a.tool("draft_insert", { source: src1, title: "Login flow" });
    expect(r.isError).toBe(false);
    const v = r.json();
    id = v.id;
    expect(id).toStartWith("login-flow-");
    expect(v).toEqual({ id, link: `http://127.0.0.1:${port}/view/${id}`, rev: 1, render: { state: "no_tab", rev: 1 } });
  });

  test("draft_modify", async () => {
    expect((await a.tool("draft_modify", { id, source: src2 })).json()).toEqual({ id, rev: 2, render: { state: "no_tab", rev: 2 } });
  });

  test("draft_get_revision", async () => {
    expect((await a.tool("draft_get_revision", { id, rev: 1 })).json()).toMatchObject({ id, rev: 1, source: src1 });
  });

  test("draft_get_notes", async () => {
    expect((await a.tool("draft_get_notes", { id })).json()).toEqual({ rev: 2, notes: [], render: { state: "no_tab", rev: 2 } });
  });

  test("draft_find sends the adapter's folder; all lists every project", async () => {
    const mine = (await a.tool("draft_find")).json();
    expect(mine.drafts.map((d: any) => d.id)).toEqual([id]);
    expect(mine.drafts[0]).toMatchObject({ title: "Login flow", rev: 2, notes: 0, pinned: false, archived: false });
    const all = (await a.tool("draft_find", { all: true })).json();
    expect(all.project).toBe(mine.project);
    expect(all.drafts.map((d: any) => d.id)).toContain(id);
  });

  test("draft_get_url", async () => {
    expect((await a.tool("draft_get_url", { id })).json()).toEqual({ id, link: `http://127.0.0.1:${port}/view/${id}` });
  });

  test("errors come back as isError with the daemon's message", async () => {
    expect(await a.tool("draft_modify", { id: "no-such-draft", source: src1 })).toMatchObject({
      isError: true,
      text: "Draft no-such-draft does not exist.",
    });
    expect((await a.tool("draft_get_revision", { id, rev: 9 })).text).toBe(`Draft ${id} has no revision 9.`);
    expect(await a.tool("draft_modify", { id })).toMatchObject({ isError: true, text: "Missing argument: source." });
  });

  test("draft_delete", async () => {
    expect((await a.tool("draft_delete", { id })).json()).toEqual({ deleted: id });
    expect((await a.tool("draft_get_url", { id })).isError).toBe(true);
  });
});

test("a foreign program on the port is an isError result", async () => {
  const other = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("hello") });
  const b = adapter(other.port!, root);
  try {
    const r = await b.tool("draft_find");
    expect(r.isError).toBe(true);
    expect(r.text).toContain(`Port ${other.port} is used by another program`);
  } finally {
    b.proc.kill();
    other.stop(true);
  }
});

test("exits on stdin EOF", async () => {
  const b = adapter(port, root);
  b.proc.stdin.end();
  expect(await b.proc.exited).toBe(0);
});
