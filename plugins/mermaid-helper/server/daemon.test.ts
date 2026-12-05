import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { request } from "node:http";
import { startDaemon } from "./daemon";
import { findBrowser } from "./snapshot";
import { normalizeProject } from "./storage";

const tmp = mkdtempSync(join(tmpdir(), "mh-daemon-"));
const root = join(tmp, "data");
const folder = join(tmp, "proj");
mkdirSync(folder, { recursive: true });

let d: ReturnType<typeof startDaemon>;
let origin: string;
beforeAll(() => {
  d = startDaemon({ root, port: 0, renderTimeoutMs: 300 });
  origin = d.url;
});
afterAll(async () => {
  await d.stop();
  rmSync(tmp, { recursive: true, force: true });
});

const streams: Stream[] = [];
afterEach(() => {
  for (const s of streams.splice(0)) s.close();
});

async function api(method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const init: RequestInit = { method, headers: { ...headers } };
  if (body !== undefined) {
    init.body = typeof body === "string" ? body : JSON.stringify(body);
    (init.headers as any)["Content-Type"] ??= "application/json";
  }
  const res = await fetch(d.url + path, init);
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {}
  return { status: res.status, json, text, headers: res.headers };
}
const V = () => ({ Origin: origin });

type Ev = { event: string; data: any };
type Stream = { events: Ev[]; next: (name: string, ms?: number) => Promise<Ev>; close: () => void };

async function openEvents(query = ""): Promise<Stream> {
  const ac = new AbortController();
  const res = await fetch(`${d.url}/api/events${query}`, { signal: ac.signal });
  expect(res.headers.get("content-type")).toContain("text/event-stream");
  const events: Ev[] = [];
  let listeners: (() => void)[] = [];
  let seen = 0;
  (async () => {
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value, { stream: true });
        let i;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (block.startsWith(":")) events.push({ event: "comment", data: block });
          else {
            const ev = /^event: (.*)$/m.exec(block)?.[1] ?? "message";
            const data = JSON.parse(/^data: (.*)$/m.exec(block)![1]);
            events.push({ event: ev, data });
          }
          listeners.forEach((f) => f());
        }
      }
    } catch {}
  })();
  const s: Stream = {
    events,
    next(name, ms = 1000) {
      return new Promise((res, rej) => {
        const t = setTimeout(() => rej(new Error(`no ${name} event`)), ms);
        const check = () => {
          for (; seen < events.length; seen++) {
            if (events[seen].event === name) {
              const e = events[seen++];
              clearTimeout(t);
              listeners = listeners.filter((f) => f !== check);
              return res(e);
            }
          }
        };
        listeners.push(check);
        check();
      });
    },
    close: () => ac.abort(),
  };
  streams.push(s);
  await s.next("hello");
  // Give the daemon a moment to register the client.
  await Bun.sleep(10);
  return s;
}

/** Waits until the daemon has dropped closed streams, so `no_tab` tests are reliable. */
async function noTabs() {
  for (const s of streams.splice(0)) s.close();
  for (let i = 0; i < 100 && d.clients.size; i++) await Bun.sleep(10);
  expect(d.clients.size).toBe(0);
}

const insert = (extra: Record<string, unknown> = {}) =>
  api("POST", "/api/drafts", { source: "flowchart LR\r\n  a --> b\r\n", title: "Login Flow", folder, ...extra });

const note = (over: Record<string, unknown> = {}) => ({
  id: "n1",
  type: "rect",
  color: "red",
  text: "here",
  geometry: { x: 1, y: 2, w: 3, h: 4 },
  from: null,
  pointsTo: null,
  covers: [{ kind: "node", id: "a", label: "a" }],
  nearest: { kind: "node", id: "a", label: "a" },
  selected: false,
  rev: 1,
  collapsed: [],
  created: "2026-11-29T18:19:02.123Z",
  ...over,
});

describe("health and pages", () => {
  test("health", async () => {
    const r = await api("GET", "/api/health");
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ app: "mermaid-helper", api: 2, root });
    expect(r.headers.get("content-type")).toBe("application/json; charset=utf-8");
  });

  test("pages and app files", async () => {
    expect((await api("GET", "/")).headers.get("content-type")).toContain("text/html");
    const missing = await api("GET", "/view/nope-1");
    expect(missing.status).toBe(404);
    expect(missing.headers.get("content-type")).toContain("text/html");
    expect((await api("GET", "/view/BAD")).status).toBe(404);
    expect((await api("GET", "/app/index.html")).status).toBe(200);
    const traversal = await api("GET", "/app/..%2Fdaemon.ts");
    expect(traversal.status).toBe(404);
    expect(traversal.headers.get("content-type")).toContain("text/plain");
    const { json } = await insert();
    expect((await api("GET", `/view/${json.draft.id}`)).status).toBe(200);
  });

  test("unknown route and method", async () => {
    expect((await api("GET", "/api/nope")).json.error.code).toBe("not_found");
    const r = await api("PUT", "/api/health", {});
    expect(r.status).toBe(405);
    expect(r.json.error.code).toBe("method_not_allowed");
    expect((await api("OPTIONS", "/api/drafts")).status).toBe(405);
  });
});

describe("security", () => {
  // fetch() rewrites Host, so send raw requests with node:http.
  const raw = (path: string, headers: Record<string, string>, method = "GET") =>
    new Promise<{ status: number; body: string }>((res, rej) => {
      const r = request({ host: "127.0.0.1", port: d.port, path, method, headers }, (resp) => {
        let body = "";
        resp.on("data", (c) => (body += c));
        resp.on("end", () => res({ status: resp.statusCode!, body }));
      });
      r.on("error", rej);
      r.end();
    });

  test("Host check", async () => {
    const evil = await raw("/api/health", { Host: `evil.example:${d.port}` });
    expect(evil.status).toBe(403);
    expect(JSON.parse(evil.body).error.code).toBe("forbidden_host");
    const page = await raw("/", { Host: "evil.example" });
    expect(page.status).toBe(403);
    expect(page.body).not.toContain("{"); // pages answer in plain text
    expect((await raw("/api/health", { Host: `LOCALHOST:${d.port}` })).status).toBe(200);
    expect((await raw("/api/health", { Host: `localhost:4179` })).status).toBe(403);
  });

  test("Origin check on writes", async () => {
    const r = await insert().then(() => api("POST", "/api/drafts", { source: "x", folder }, { Origin: "http://evil.example" }));
    expect(r.status).toBe(403);
    expect(r.json.error.code).toBe("forbidden_origin");
    expect((await api("POST", "/api/drafts", { source: "x", folder }, { Origin: "null" })).json.error.code).toBe("forbidden_origin");
    expect((await api("POST", "/api/drafts", { source: "x", folder }, V())).status).toBe(201);
    expect((await api("POST", "/api/drafts", { source: "x", folder }, { Origin: `http://localhost:${d.port}` })).status).toBe(201);
  });

  test("viewer-only routes need Origin present", async () => {
    const { json } = await insert();
    const id = json.draft.id;
    for (const [m, p, b] of [
      ["PATCH", `/api/drafts/${id}`, { pinned: true }],
      ["POST", `/api/drafts/${id}/restore`, { rev: 1 }],
      ["POST", `/api/drafts/${id}/revisions/1/render`, { state: "ok" }],
      ["PUT", `/api/drafts/${id}/notes`, { seq: 0, notes: [] }],
    ] as const) {
      const r = await api(m, p, b);
      expect(r.status).toBe(403);
      expect(r.json.error.code).toBe("forbidden_origin");
    }
  });

  test("no CORS headers", async () => {
    const r = await api("GET", "/api/health", undefined, { Origin: "http://evil.example" });
    expect([...r.headers.keys()].some((k) => k.startsWith("access-control-"))).toBe(false);
  });

  test("bad ids, content type and size limits", async () => {
    expect((await api("GET", "/api/drafts/Bad_Id")).json.error.code).toBe("bad_id");
    expect((await api("GET", `/api/drafts/${"a".repeat(81)}`)).json.error.code).toBe("bad_id");
    expect((await api("GET", "/api/events?draft=..")).json.error.code).toBe("bad_id");
    const ct = await api("POST", "/api/drafts", JSON.stringify({ source: "x", folder }), { "Content-Type": "text/plain" });
    expect(ct.status).toBe(415);
    expect(ct.json.error.code).toBe("unsupported_media_type");
    expect((await api("POST", "/api/drafts", "{nope")).json.error.code).toBe("bad_request");
    const big = await api("POST", "/api/drafts", { source: "x".repeat(2 * 1024 * 1024), folder });
    expect(big.status).toBe(413);
    const bigSource = await api("POST", "/api/drafts", { source: "x".repeat(1024 * 1024 + 1), folder });
    expect(bigSource.status).toBe(413);
    expect(bigSource.json.error.code).toBe("too_large");
  });
});

describe("drafts", () => {
  test("insert writes storage and returns a summary", async () => {
    await noTabs();
    const r = await insert();
    expect(r.status).toBe(201);
    const { draft, rev, render } = r.json;
    expect(draft.id).toMatch(/^login-flow-\d{8}-\d{6}-\d{3}$/);
    expect(draft).toMatchObject({ title: "Login Flow", project: normalizeProject(folder), rev: 1, notes: 0, pinned: false, archived: false, link: `http://127.0.0.1:${d.port}/view/${draft.id}` });
    expect(rev).toBe(1);
    expect(render).toEqual({ state: "no_tab", rev: 1 });
    const dir = join(root, "drafts", draft.id);
    expect(readFileSync(join(dir, "revisions", "0001.mmd"), "utf8")).toBe("flowchart LR\n  a --> b\n");
    const meta = JSON.parse(readFileSync(join(dir, "meta.json"), "utf8"));
    expect(meta.revisions).toEqual([{ rev: 1, created: meta.created }]);
    expect(meta.created).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  });

  test("same title at the same moment gets distinct ids", async () => {
    const rs = await Promise.all([insert(), insert(), insert()]);
    const ids = new Set(rs.map((r) => r.json.draft.id));
    expect(ids.size).toBe(3);
  });

  test("title and field rules", async () => {
    expect((await insert({ title: "   " })).json.draft.title).toBe("Untitled");
    expect((await insert({ title: undefined })).json.draft.id).toMatch(/^untitled-/);
    expect((await insert({ title: "x".repeat(201) })).json.error.code).toBe("bad_request");
    expect((await insert({ source: " \n " })).json.error.code).toBe("bad_request");
    expect((await insert({ extra: 1 })).json.error.code).toBe("bad_request");
    expect((await insert({ folder: "relative/path" })).json.error.code).toBe("bad_request");
    expect((await insert({ folder: join(tmp, "missing") })).json.error.code).toBe("bad_request");
  });

  test("list by folder, all, pinned first", async () => {
    const other = join(tmp, "other");
    mkdirSync(other, { recursive: true });
    const a = (await insert({ title: "A" })).json.draft;
    const b = (await insert({ title: "B", folder: other })).json.draft;
    await api("PATCH", `/api/drafts/${a.id}`, { archived: true }, V());

    const mine = await api("GET", `/api/drafts?folder=${encodeURIComponent(folder)}`);
    expect(mine.json.project).toBe(normalizeProject(folder));
    expect(mine.json.drafts.some((x: any) => x.id === a.id)).toBe(false); // archived hidden
    expect(mine.json.drafts.some((x: any) => x.id === b.id)).toBe(false); // other project

    const all = await api("GET", "/api/drafts?all=1");
    expect(all.json.project).toBeNull();
    const ids = all.json.drafts.map((x: any) => x.id);
    expect(ids).toContain(a.id);
    expect(ids).toContain(b.id);

    await api("PATCH", `/api/drafts/${a.id}`, { pinned: true }, V());
    const pinned = await api("GET", "/api/drafts?all=1");
    expect(pinned.json.drafts[0].id).toBe(a.id);
    const changed = pinned.json.drafts.filter((x: any) => !x.pinned).map((x: any) => x.changed);
    expect(changed).toEqual([...changed].sort().reverse());

    expect((await api("GET", "/api/drafts")).json.error.code).toBe("bad_request");
  });

  test("get, patch and delete", async () => {
    const id = (await insert()).json.draft.id;
    const g = await api("GET", `/api/drafts/${id}`);
    expect(g.json.source).toBe("flowchart LR\n  a --> b\n");
    expect(g.json.notes).toEqual({ seq: 0, notes: [] });
    expect(g.json.render).toBeNull();
    expect(g.json.draft.revisions).toHaveLength(1);
    const before = g.json.draft.changed;

    const p = await api("PATCH", `/api/drafts/${id}`, { title: " Renamed ", pinned: true }, V());
    expect(p.json.draft).toMatchObject({ id, title: "Renamed", pinned: true, changed: before });
    expect((await api("PATCH", `/api/drafts/${id}`, {}, V())).json.error.code).toBe("bad_request");
    expect((await api("PATCH", `/api/drafts/${id}`, { pinned: "yes" }, V())).json.error.code).toBe("bad_request");
    expect((await api("PATCH", `/api/drafts/nope-1`, { pinned: true }, V())).status).toBe(404);

    expect((await api("DELETE", `/api/drafts/${id}`)).json).toEqual({ deleted: id });
    expect(existsSync(join(root, "drafts", id))).toBe(false);
    expect((await api("GET", `/api/drafts/${id}`)).status).toBe(404);
    expect((await api("DELETE", `/api/drafts/${id}`)).json.error.code).toBe("not_found");
  });
});

describe("revisions", () => {
  test("modify, list, get one and restore", async () => {
    await noTabs();
    const id = (await insert()).json.draft.id;
    const m = await api("POST", `/api/drafts/${id}/revisions`, { source: "flowchart LR\n  a --> c\n" });
    expect(m.status).toBe(201);
    expect(m.json).toMatchObject({ rev: 2, draft: { rev: 2 }, render: { state: "no_tab", rev: 2 } });
    expect(readdirSync(join(root, "drafts", id, "revisions")).sort()).toEqual(["0001.mmd", "0002.mmd"]);

    const one = await api("GET", `/api/drafts/${id}/revisions/1`);
    expect(one.json).toMatchObject({ id, rev: 1, source: "flowchart LR\n  a --> b\n", render: null });
    expect((await api("GET", `/api/drafts/${id}/revisions/9`)).status).toBe(404);
    expect((await api("GET", `/api/drafts/${id}/revisions/01`)).json.error.code).toBe("bad_request");
    expect((await api("GET", `/api/drafts/${id}/revisions/0`)).json.error.code).toBe("bad_request");

    const r = await api("POST", `/api/drafts/${id}/restore`, { rev: 1 }, V());
    expect(r.status).toBe(201);
    expect(r.json).toMatchObject({ rev: 3, draft: { rev: 3 } });
    const three = await api("GET", `/api/drafts/${id}/revisions/3`);
    expect(three.json).toMatchObject({ rev: 3, restoredFrom: 1, source: "flowchart LR\n  a --> b\n" });
    expect((await api("POST", `/api/drafts/${id}/restore`, { rev: 7 }, V())).status).toBe(404);
    expect((await api("POST", `/api/drafts/${id}/restore`, { rev: "1" }, V())).json.error.code).toBe("bad_request");

    const list = await api("GET", `/api/drafts/${id}/revisions`);
    expect(list.json.revisions.map((x: any) => [x.rev, x.restoredFrom, x.render])).toEqual([
      [1, undefined, null],
      [2, undefined, null],
      [3, 1, null],
    ]);
  });

  test("modify of a missing draft is not_found and creates nothing", async () => {
    const r = await api("POST", "/api/drafts/nope-1/revisions", { source: "x" });
    expect(r.status).toBe(404);
    expect(existsSync(join(root, "drafts", "nope-1"))).toBe(false);
  });
});

describe("render results", () => {
  test("a tab's result answers the save; first result wins", async () => {
    const tab = await openEvents();
    const saving = insert();
    const ev = await tab.next("render");
    expect(ev.data.rev).toBe(1);
    expect(ev.data.source).toBe("flowchart LR\n  a --> b\n");
    const post = await api("POST", `/api/drafts/${ev.data.id}/revisions/1/render`, { state: "error", message: "Parse error", line: 2 }, V());
    expect(post.json).toEqual({ accepted: true, result: { state: "error", rev: 1, message: "Parse error", line: 2 } });
    expect((await saving).json.render).toEqual({ state: "error", rev: 1, message: "Parse error", line: 2 });

    const late = await api("POST", `/api/drafts/${ev.data.id}/revisions/1/render`, { state: "ok" }, V());
    expect(late.json).toEqual({ accepted: false, result: { state: "error", rev: 1, message: "Parse error", line: 2 } });
    const status = JSON.parse(readFileSync(join(root, "drafts", ev.data.id, "status.json"), "utf8"));
    expect(status["1"]).toMatchObject({ state: "error", message: "Parse error", line: 2 });
    expect((await api("GET", `/api/drafts/${ev.data.id}`)).json.render.state).toBe("error");
  });

  test("timeout when a tab is connected but silent; late result is still stored", async () => {
    await openEvents();
    const t0 = Date.now();
    const r = await insert();
    expect(r.json.render).toEqual({ state: "timeout", rev: 1 });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(250);
    const id = r.json.draft.id;
    expect((await api("POST", `/api/drafts/${id}/revisions/1/render`, { state: "ok" }, V())).json.accepted).toBe(true);
    expect((await api("GET", `/api/drafts/${id}/revisions/1`)).json.render).toEqual({ state: "ok", rev: 1 });
  });

  test("render result validation", async () => {
    const id = (await insert()).json.draft.id;
    const post = (b: unknown, rev = 1) => api("POST", `/api/drafts/${id}/revisions/${rev}/render`, b, V());
    expect((await post({ state: "maybe" })).json.error.code).toBe("bad_request");
    expect((await post({ state: "error", message: "x" })).json.error.code).toBe("bad_request");
    expect((await post({ state: "ok", extra: 1 })).json.error.code).toBe("bad_request");
    expect((await post({ state: "ok" }, 5)).status).toBe(404);
    expect((await post({ state: "error", message: "x", line: null })).json.result).toEqual({ state: "error", rev: 1, message: "x", line: null });
  });

  test("get notes renders on demand when nothing is stored", async () => {
    await noTabs();
    const id = (await insert()).json.draft.id;
    expect((await api("GET", `/api/drafts/${id}/notes`)).json.render).toEqual({ state: "no_tab", rev: 1 });
    const tab = await openEvents();
    const getting = api("GET", `/api/drafts/${id}/notes`);
    const ev = await tab.next("render");
    expect(ev.data).toMatchObject({ id, rev: 1 });
    await api("POST", `/api/drafts/${id}/revisions/1/render`, { state: "ok" }, V());
    expect((await getting).json).toEqual({ rev: 1, notes: [], render: { state: "ok", rev: 1 } });
  });

  test("restore sends render but does not wait", async () => {
    const tab = await openEvents();
    const saving = insert();
    await tab.next("render");
    const id = (await saving).json.draft.id;
    const t0 = Date.now();
    const r = await api("POST", `/api/drafts/${id}/restore`, { rev: 1 }, V());
    expect(Date.now() - t0).toBeLessThan(250);
    expect(r.json.render).toBeUndefined();
    expect((await tab.next("render")).data).toMatchObject({ id, rev: 2 });
  });
});

describe("notes", () => {
  test("save, conflict, soft delete, get", async () => {
    const id = (await insert()).json.draft.id;
    const put = (seq: number, notes: unknown[]) => api("PUT", `/api/drafts/${id}/notes`, { seq, notes }, V());
    const changedBefore = (await api("GET", `/api/drafts/${id}`)).json.draft.changed;
    await Bun.sleep(5);

    const first = await put(0, [note({ id: "b", created: "2026-11-29T18:19:03.000Z" }), note({ id: "a" })]);
    expect(first.json).toEqual({ seq: 1 });
    const g = await api("GET", `/api/drafts/${id}`);
    expect(g.json.notes.seq).toBe(1);
    expect(g.json.draft.notes).toBe(2);
    expect(g.json.draft.changed > changedBefore).toBe(true);

    const conflict = await put(0, []);
    expect(conflict.status).toBe(409);
    expect(conflict.json.error.code).toBe("conflict");
    expect(conflict.json.seq).toBe(1);
    expect(conflict.json.notes.map((n: any) => n.id)).toEqual(["b", "a"]);

    await api("POST", `/api/drafts/${id}/revisions`, { source: "flowchart LR\n  z\n" });
    const del = await put(1, [note({ id: "b", created: "2026-11-29T18:19:03.000Z", deleted: 2 }), note({ id: "a" })]);
    expect(del.json).toEqual({ seq: 2 });
    const got = await api("GET", `/api/drafts/${id}/notes`);
    expect(got.json.rev).toBe(2);
    expect(got.json.notes.map((n: any) => n.id)).toEqual(["a"]);
    expect((await api("GET", `/api/drafts/${id}`)).json.notes.notes).toHaveLength(2); // deleted kept
  });

  test("note validation", async () => {
    const id = (await insert()).json.draft.id;
    const put = (notes: unknown[]) => api("PUT", `/api/drafts/${id}/notes`, { seq: 0, notes }, V());
    const cases = [
      note({ id: "bad id" }),
      note({ type: "star" }),
      note({ color: "pink" }),
      note({ extra: 1 }),
      note({ rev: 2 }), // after latest
      note({ rev: 0 }),
      note({ type: "arrow", geometry: { points: [[0, 0]] } }),
      note({ type: "text", geometry: { x: 1, y: 2, w: 3, h: 4 } }),
      note({ covers: [{ kind: "node", id: "a" }] }),
      note({ nearest: { kind: "blob", id: "a", label: "" } }),
      note({ collapsed: [1] }),
      note({ created: "yesterday" }),
      note({ selected: "no" }),
    ];
    const { nearest: _, ...missing } = note();
    for (const n of [...cases, missing]) expect((await put([n])).json.error?.code).toBe("bad_request");
    expect((await put([note(), note()])).json.error.code).toBe("bad_request"); // duplicate id
    expect((await put([note({ type: "arrow", geometry: { points: [[0, 0], [5, 5]] }, from: null, pointsTo: { kind: "edge", id: "a->b", label: "" } })])).status).toBe(200);
    expect((await api("PUT", `/api/drafts/${id}/notes`, { seq: -1, notes: [] }, V())).json.error.code).toBe("bad_request");
  });
});

describe("events", () => {
  test("per-draft delivery: revision and notes only to that draft's streams", async () => {
    const a = (await insert({ title: "A" })).json.draft.id;
    const b = (await insert({ title: "B" })).json.draft.id;
    const list = await openEvents();
    const onA = await openEvents(`?draft=${a}`);
    const onB = await openEvents(`?draft=${b}`);

    const saving = api("POST", `/api/drafts/${a}/revisions`, { source: "flowchart LR\n  q\n" });
    const rev = await onA.next("revision");
    expect(rev.data).toMatchObject({ id: a, rev: 2, source: "flowchart LR\n  q\n" });
    expect(typeof rev.data.created).toBe("string");
    for (const s of [list, onA, onB]) {
      const ev = await s.next("drafts");
      expect(ev.data.drafts.find((x: any) => x.id === a).rev).toBe(2);
      expect((await s.next("render")).data).toMatchObject({ id: a, rev: 2 });
    }
    await api("POST", `/api/drafts/${a}/revisions/2/render`, { state: "ok" }, V());
    expect((await saving).json.render).toEqual({ state: "ok", rev: 2 });

    await api("PUT", `/api/drafts/${a}/notes`, { seq: 0, notes: [note()] }, V());
    const n = await onA.next("notes");
    expect(n.data).toMatchObject({ id: a, seq: 1 });
    expect(n.data.notes).toHaveLength(1);
    await list.next("drafts");
    await onB.next("drafts");
    await Bun.sleep(30);
    expect(list.events.some((e) => e.event === "revision" || e.event === "notes")).toBe(false);
    expect(onB.events.some((e) => e.event === "revision" || e.event === "notes")).toBe(false);
  });

  test("drafts event on delete and patch", async () => {
    const id = (await insert()).json.draft.id;
    const s = await openEvents();
    await api("PATCH", `/api/drafts/${id}`, { archived: true }, V());
    expect((await s.next("drafts")).data.drafts.find((x: any) => x.id === id).archived).toBe(true);
    await api("DELETE", `/api/drafts/${id}`);
    expect((await s.next("drafts")).data.drafts.some((x: any) => x.id === id)).toBe(false);
  });

  test("ping comment", async () => {
    const p = startDaemon({ root: join(tmp, "ping"), port: 0, pingMs: 30 });
    const res = await fetch(`${p.url}/api/events`);
    const reader = res.body!.getReader();
    let text = "";
    while (!text.includes(":ping")) text += new TextDecoder().decode((await reader.read()).value);
    expect(text).toStartWith('event: hello\ndata: {"api":2}\n\n');
    await reader.cancel();
    await p.stop();
  });
});

test("shutdown stops the daemon", async () => {
  let done!: () => void;
  const exited = new Promise<void>((r) => (done = r));
  const s = startDaemon({ root: join(tmp, "shut"), port: 0, onShutdown: () => done() });
  const r = await fetch(`${s.url}/api/shutdown`, { method: "POST" });
  expect(await r.json()).toEqual({ ok: true });
  await exited;
  expect(await fetch(`${s.url}/api/health`).then(() => "up", () => "down")).toBe("down");
});

describe("images", () => {
  const src = "flowchart LR\n  subgraph own[Owner]\n    a[Alpha] --> b[Beta]\n  end\n";

  test("missing revision is not_found; the snapshot page is served", async () => {
    const { json } = await api("POST", "/api/drafts", { source: src, title: "Img", folder });
    expect((await api("GET", `/api/drafts/${json.draft.id}/revisions/9/image`)).status).toBe(404);
    const page = await api("GET", `/snapshot/${json.draft.id}/1`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('id="layout"');
  });

  test("no browser is a 501 that names MERMAID_HELPER_BROWSER", async () => {
    const d2 = startDaemon({ root, port: 0, browser: null });
    try {
      const { json } = await api("POST", "/api/drafts", { source: src, title: "Img", folder });
      const res = await fetch(`${d2.url}/api/drafts/${json.draft.id}/revisions/1/image`);
      expect(res.status).toBe(501);
      expect((await res.json()).error.message).toContain("MERMAID_HELPER_BROWSER");
    } finally {
      await d2.stop();
    }
  });

  // Needs a local Chrome or Edge and the network (Mermaid comes from cdn.jsdelivr.net).
  test.skipIf(!findBrowser() || !!process.env.MH_SKIP_BROWSER)("a real headless render: PNG and layout facts", async () => {
    const { json } = await api("POST", "/api/drafts", { source: src, title: "Img", folder });
    const r = await api("GET", `/api/drafts/${json.draft.id}/revisions/1/image`);
    expect(r.status).toBe(200);
    expect(Buffer.from(r.json.png, "base64").subarray(1, 4).toString()).toBe("PNG");
    const ids = r.json.elements.map((e: any) => `${e.kind}:${e.id}`).sort();
    expect(ids).toEqual(["container:own", "node:a", "node:b"]);
    expect(r.json.elements.find((e: any) => e.id === "own").labelLineOffsets).toEqual([0]);
  }, 60_000);
});
