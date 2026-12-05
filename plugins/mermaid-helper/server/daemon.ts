// The viewer daemon: drafts API, SSE events and the viewer pages. Contract: wiki/API.md.
import { stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { ID_RE, makeId, type Meta, resolveProject, slugify, Store, type StoredResult } from "./storage";
import { findBrowser, takeSnapshot } from "./snapshot";
import { bad, checkNotes, checkSource, checkTitle, HttpError, isPosInt, shape } from "./validate";

export const API = 2;
const MAX_BODY = 2 * 1024 * 1024;
const APP_DIR = join(import.meta.dir, "app");

export type RenderResult =
  | { state: "ok"; rev: number }
  | { state: "error"; rev: number; message: string; line: number | null }
  | { state: "no_tab" | "timeout"; rev: number };

export type DaemonOptions = {
  root: string;
  port: number; // 0 picks a free port (tests)
  renderTimeoutMs?: number;
  pingMs?: number;
  browser?: string | null; // headless browser for draft images; undefined: look for one (snapshot.ts)
  onShutdown?: () => void;
};

type Client = { draft: string | null; send: (chunk: string) => void; close: () => void };
type Ctx = { req: Request; url: URL; params: Record<string, string>; srv: any };
type Handler = (c: Ctx) => Promise<Response> | Response;

const notFound = (what = "No such route.") => new HttpError(404, "not_found", what);
const json = (v: unknown, status = 200) =>
  new Response(JSON.stringify(v), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
const sseEvent = (name: string, data: unknown) => `event: ${name}\ndata: ${JSON.stringify(data)}\n\n`;
const now = () => new Date().toISOString();
const latest = (m: Meta) => m.revisions.at(-1)!.rev;

function toResult(rev: number, s: StoredResult | undefined): RenderResult | null {
  if (!s) return null;
  return s.state === "ok" ? { state: "ok", rev } : { state: "error", rev, message: s.message ?? "", line: s.line ?? null };
}

async function readBody(req: Request): Promise<Record<string, any>> {
  const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
  if (type !== "application/json") throw new HttpError(415, "unsupported_media_type", "The body must be sent as application/json.");
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) throw new HttpError(413, "too_large", "The body is over 2 MiB.");
  const buf = await req.arrayBuffer();
  if (buf.byteLength > MAX_BODY) throw new HttpError(413, "too_large", "The body is over 2 MiB.");
  let v: unknown;
  try {
    v = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(buf));
  } catch {
    throw bad("The body is not valid JSON.");
  }
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw bad("The body must be a JSON object.");
  return v as Record<string, any>;
}

async function projectOf(folder: unknown): Promise<string> {
  if (typeof folder !== "string" || !isAbsolute(folder)) throw bad("folder must be an absolute path.");
  if (!(await stat(folder).catch(() => null))?.isDirectory()) throw bad("folder is not an existing folder.");
  return resolveProject(folder);
}

export function startDaemon(opts: DaemonOptions) {
  const root = resolve(opts.root);
  const store = new Store(root);
  const renderTimeout = opts.renderTimeoutMs ?? 3000;
  const clients = new Set<Client>();
  const waiters = new Map<string, ((r: RenderResult) => void)[]>();
  let port = opts.port;
  const link = (id: string) => `http://127.0.0.1:${port}/view/${id}`;

  // ---- events and render waits ----

  function broadcast(name: string, data: unknown, draft?: string) {
    const chunk = sseEvent(name, data);
    for (const c of clients) if (draft === undefined || c.draft === draft) c.send(chunk);
  }

  function awaitRender(id: string, rev: number, source: string): Promise<RenderResult> {
    if (clients.size === 0) return Promise.resolve({ state: "no_tab", rev });
    return new Promise((res) => {
      const key = `${id}/${rev}`;
      const done = (r: RenderResult) => {
        clearTimeout(timer);
        const rest = (waiters.get(key) ?? []).filter((f) => f !== done);
        rest.length ? waiters.set(key, rest) : waiters.delete(key);
        res(r);
      };
      const timer = setTimeout(() => done({ state: "timeout", rev }), renderTimeout);
      waiters.set(key, [...(waiters.get(key) ?? []), done]);
      broadcast("render", { id, rev, source });
    });
  }

  // ---- drafts ----

  async function summarize(m: Meta) {
    const notes = (await store.readNotes(m.id)).notes.filter((n) => n.deleted === undefined).length;
    const { id, title, project, changed, pinned, archived } = m;
    return { id, title, project, rev: latest(m), changed, notes, pinned, archived, link: link(id) };
  }

  async function allSummaries() {
    const rows = await Promise.all((await store.listMetas()).map(summarize));
    return rows.sort((a, b) => Number(b.pinned) - Number(a.pinned) || (a.changed < b.changed ? 1 : a.changed > b.changed ? -1 : 0));
  }

  // Called inside store.serial so `drafts` events go out in write order.
  const emitDrafts = async () => broadcast("drafts", { drafts: await allSummaries() });

  async function mustMeta(id: string): Promise<Meta> {
    const m = await store.readMeta(id);
    if (!m) throw notFound(`Draft ${id} does not exist.`);
    return m;
  }

  /** Inside store.serial: writes the next revision, then meta.json, and broadcasts. */
  async function appendRevision(m: Meta, source: string, restoredFrom?: number) {
    const rev = latest(m) + 1;
    const created = now();
    await store.writeRevision(m.id, rev, source);
    m.revisions.push(restoredFrom === undefined ? { rev, created } : { rev, created, restoredFrom });
    m.changed = created;
    await store.writeMeta(m);
    broadcast("revision", { id: m.id, rev, created, ...(restoredFrom === undefined ? {} : { restoredFrom }), source }, m.id);
    await emitDrafts();
    return { draft: await summarize(m), rev };
  }

  // ---- route handlers ----

  const health: Handler = () => json({ app: "mermaid-helper", api: API, root });

  const shutdown: Handler = () => {
    setTimeout(async () => {
      await stop();
      opts.onShutdown?.();
    }, 10);
    return json({ ok: true });
  };

  const listDrafts: Handler = async ({ url }) => {
    const folder = url.searchParams.get("folder");
    const all = url.searchParams.get("all") === "1";
    if (folder === null && !all) throw bad("folder is required unless all=1.");
    const project = folder === null ? null : await projectOf(folder);
    let drafts = await allSummaries();
    if (!all) drafts = drafts.filter((d) => d.project === project && !d.archived);
    return json({ project, drafts });
  };

  const insert: Handler = async ({ req }) => {
    const b = shape(await readBody(req), "The body", ["source", "folder"], ["title"]);
    const source = checkSource(b.source);
    const title = b.title === undefined || (typeof b.title === "string" && !b.title.trim()) ? "Untitled" : checkTitle(b.title);
    const project = await projectOf(b.folder);
    const draft = await store.serial(async () => {
      const slug = slugify(title);
      let t = Date.now();
      while (await store.exists(makeId(slug, new Date(t)))) t++;
      const created = now();
      const meta: Meta = { id: makeId(slug, new Date(t)), title, project, pinned: false, archived: false, created, changed: created, revisions: [{ rev: 1, created }] };
      await store.writeRevision(meta.id, 1, source);
      await store.writeMeta(meta);
      await emitDrafts();
      return summarize(meta);
    });
    return json({ draft, rev: 1, render: await awaitRender(draft.id, 1, source) }, 201);
  };

  const getDraft: Handler = async ({ params: { id } }) => {
    const m = await mustMeta(id);
    const rev = latest(m);
    const [source, notes, status] = await Promise.all([store.readRevision(id, rev), store.readNotes(id), store.readStatus(id)]);
    return json({
      draft: { ...(await summarize(m)), created: m.created, revisions: m.revisions },
      source,
      notes,
      render: toResult(rev, status[rev]),
    });
  };

  const patchDraft: Handler = async ({ req, params: { id } }) => {
    const b = shape(await readBody(req), "The body", [], ["title", "pinned", "archived"]);
    if (!Object.keys(b).length) throw bad("Send at least one of title, pinned, archived.");
    const title = b.title === undefined ? undefined : checkTitle(b.title);
    for (const k of ["pinned", "archived"]) if (k in b && typeof b[k] !== "boolean") throw bad(`${k} must be a boolean.`);
    const draft = await store.serial(async () => {
      const m = await mustMeta(id);
      if (title !== undefined) m.title = title;
      if ("pinned" in b) m.pinned = b.pinned;
      if ("archived" in b) m.archived = b.archived;
      await store.writeMeta(m);
      await emitDrafts();
      return summarize(m);
    });
    return json({ draft });
  };

  const deleteDraft: Handler = async ({ params: { id } }) => {
    await store.serial(async () => {
      if (!(await store.exists(id))) throw notFound(`Draft ${id} does not exist.`);
      await store.remove(id);
      await emitDrafts();
    });
    return json({ deleted: id });
  };

  const listRevisions: Handler = async ({ params: { id } }) => {
    const m = await mustMeta(id);
    const status = await store.readStatus(id);
    return json({ revisions: m.revisions.map((r) => ({ ...r, render: toResult(r.rev, status[r.rev]) })) });
  };

  const modify: Handler = async ({ req, params: { id } }) => {
    const b = shape(await readBody(req), "The body", ["source"]);
    const source = checkSource(b.source);
    const out = await store.serial(async () => appendRevision(await mustMeta(id), source));
    return json({ ...out, render: await awaitRender(id, out.rev, source) }, 201);
  };

  const getRevision: Handler = async ({ params: { id, rev } }) => {
    const n = Number(rev);
    const m = await mustMeta(id);
    const entry = m.revisions.find((r) => r.rev === n);
    if (!entry) throw notFound(`Draft ${id} has no revision ${n}.`);
    const [source, status] = await Promise.all([store.readRevision(id, n), store.readStatus(id)]);
    return json({ id, ...entry, source, render: toResult(n, status[n]) });
  };

  const restore: Handler = async ({ req, params: { id } }) => {
    const b = shape(await readBody(req), "The body", ["rev"]);
    if (!isPosInt(b.rev)) throw bad("rev must be a positive integer.");
    const out = await store.serial(async () => {
      const m = await mustMeta(id);
      if (!m.revisions.some((r) => r.rev === b.rev)) throw notFound(`Draft ${id} has no revision ${b.rev}.`);
      const source = await store.readRevision(id, b.rev);
      return { ...(await appendRevision(m, source, b.rev)), source };
    });
    broadcast("render", { id, rev: out.rev, source: out.source }); // the user is looking: no wait
    return json({ draft: out.draft, rev: out.rev }, 201);
  };

  const image: Handler = async ({ req, srv, params: { id, rev } }) => {
    srv.timeout(req, 150); // two headless browser runs outlast Bun's 10 s idle timeout
    const n = Number(rev);
    const m = await mustMeta(id);
    if (!m.revisions.some((r) => r.rev === n)) throw notFound(`Draft ${id} has no revision ${n}.`);
    const browser = opts.browser === undefined ? findBrowser() : opts.browser;
    if (!browser)
      throw new HttpError(501, "no_browser", "No Chrome, Edge or Chromium found for the headless snapshot. Install one, or set MERMAID_HELPER_BROWSER to its program path and restart the daemon.");
    const { png, facts } = await takeSnapshot(browser, `http://127.0.0.1:${port}/snapshot/${id}/${n}`);
    return json({ id, rev: n, png, ...facts });
  };

  const postRender: Handler = async ({ req, params: { id, rev } }) => {
    const n = Number(rev);
    const b = await readBody(req);
    if (b.state === "ok") shape(b, "The body", ["state"]);
    else if (b.state === "error") {
      shape(b, "The body", ["state", "message", "line"]);
      if (typeof b.message !== "string") throw bad("message must be a string.");
      if (b.line !== null && !isPosInt(b.line)) throw bad("line must be a positive integer or null.");
    } else throw bad("state must be ok or error.");
    const out = await store.serial(async () => {
      const m = await mustMeta(id);
      if (!m.revisions.some((r) => r.rev === n)) throw notFound(`Draft ${id} has no revision ${n}.`);
      const status = await store.readStatus(id);
      const accepted = !status[n];
      if (accepted) {
        status[n] = b.state === "ok" ? { state: "ok", at: now() } : { state: "error", message: b.message, line: b.line, at: now() };
        await store.writeStatus(id, status);
      }
      return { accepted, result: toResult(n, status[n])! };
    });
    for (const f of waiters.get(`${id}/${n}`) ?? []) f(out.result);
    return json(out);
  };

  const getNotes: Handler = async ({ params: { id } }) => {
    const m = await mustMeta(id);
    const rev = latest(m);
    const render = toResult(rev, (await store.readStatus(id))[rev]) ?? (await awaitRender(id, rev, await store.readRevision(id, rev)));
    const notes = (await store.readNotes(id)).notes
      .filter((n) => n.deleted === undefined)
      .sort((a, b) => (a.created < b.created ? -1 : a.created > b.created ? 1 : 0));
    return json({ rev, notes, render });
  };

  const putNotes: Handler = async ({ req, params: { id } }) => {
    const b = shape(await readBody(req), "The body", ["seq", "notes"]);
    if (!Number.isInteger(b.seq) || b.seq < 0) throw bad("seq must be a non-negative integer.");
    const notes = checkNotes(b.notes);
    const seq = await store.serial(async () => {
      const m = await mustMeta(id);
      const top = latest(m);
      const over = notes.find((n) => n.rev > top || (n.deleted ?? 0) > top);
      if (over) throw bad(`Note ${over.id} names a revision after the latest, ${top}.`);
      const cur = await store.readNotes(id);
      if (b.seq !== cur.seq)
        throw new HttpError(409, "conflict", "The notes changed in another tab; merge and save again.", { seq: cur.seq, notes: cur.notes });
      const next = { seq: cur.seq + 1, notes };
      await store.writeNotes(id, next);
      m.changed = now();
      await store.writeMeta(m);
      broadcast("notes", { id, ...next }, id);
      await emitDrafts();
      return next.seq;
    });
    return json({ seq });
  };

  const events: Handler = ({ req, url, srv }) => {
    const draft = url.searchParams.get("draft");
    if (draft !== null && !ID_RE.test(draft)) throw new HttpError(400, "bad_id", "The draft id is not valid.");
    srv.timeout(req, 0);
    const enc = new TextEncoder();
    let client: Client;
    const stream = new ReadableStream({
      start(ctl) {
        client = {
          draft,
          send: (s) => {
            try {
              ctl.enqueue(enc.encode(s));
            } catch {
              clients.delete(client);
            }
          },
          close: () => {
            try {
              ctl.close();
            } catch {}
          },
        };
        clients.add(client);
        client.send(sseEvent("hello", { api: API }));
      },
      cancel() {
        clients.delete(client);
      },
    });
    req.signal.addEventListener("abort", () => clients.delete(client));
    return new Response(stream, { headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" } });
  };

  const html = async (status = 200) =>
    new Response(Bun.file(join(APP_DIR, "index.html")), { status, headers: { "Content-Type": "text/html; charset=utf-8" } });
  const viewPage: Handler = async ({ params: { page } }) =>
    html(ID_RE.test(page) && (await store.readMeta(page).catch(() => null)) ? 200 : 404);
  const appFile: Handler = async ({ params: { file } }) => {
    const f = Bun.file(join(APP_DIR, file));
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(file) || !(await f.exists())) throw notFound("No such file.");
    return new Response(f);
  };

  // ---- routing ----

  // Viewer-only routes need Origin present (the adapter never sends one).
  const routes: [string, Record<string, Handler>, string[]][] = [
    ["/api/health", { GET: health }, []],
    ["/api/shutdown", { POST: shutdown }, []],
    ["/api/drafts", { GET: listDrafts, POST: insert }, []],
    ["/api/drafts/:id", { GET: getDraft, PATCH: patchDraft, DELETE: deleteDraft }, ["PATCH"]],
    ["/api/drafts/:id/revisions", { GET: listRevisions, POST: modify }, []],
    ["/api/drafts/:id/revisions/:rev", { GET: getRevision }, []],
    ["/api/drafts/:id/restore", { POST: restore }, ["POST"]],
    ["/api/drafts/:id/revisions/:rev/image", { GET: image }, []],
    ["/api/drafts/:id/revisions/:rev/render", { POST: postRender }, ["POST"]],
    ["/api/drafts/:id/notes", { GET: getNotes, PUT: putNotes }, ["PUT"]],
    ["/api/events", { GET: events }, []],
    ["/", { GET: () => html() }, []],
    ["/view/:page", { GET: viewPage }, []],
    ["/snapshot/:id/:rev", { GET: () => new Response(Bun.file(join(APP_DIR, "snapshot.html")), { headers: { "Content-Type": "text/html; charset=utf-8" } }) }, []],
    ["/app/:file", { GET: appFile }, []],
  ];

  function match(path: string) {
    const segs = path.split("/");
    for (const [pattern, methods, viewerOnly] of routes) {
      const ps = pattern.split("/");
      if (ps.length !== segs.length) continue;
      const params: Record<string, string> = {};
      if (ps.every((p, i) => (p.startsWith(":") ? ((params[p.slice(1)] = segs[i]), segs[i] !== "") : p === segs[i])))
        return { methods, viewerOnly, params };
    }
    return null;
  }

  async function handle(req: Request, srv: any): Promise<Response> {
    const url = new URL(req.url);
    const isApi = url.pathname === "/api" || url.pathname.startsWith("/api/");
    try {
      const host = (req.headers.get("host") ?? "").toLowerCase();
      if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`) throw new HttpError(403, "forbidden_host", "The Host header is not allowed.");
      const origin = req.headers.get("origin");
      const ownOrigin = origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
      const write = ["POST", "PUT", "PATCH", "DELETE"].includes(req.method);
      if (write && origin !== null && !ownOrigin) throw new HttpError(403, "forbidden_origin", "The Origin header is not allowed.");
      if (req.method === "OPTIONS") throw new HttpError(405, "method_not_allowed", "OPTIONS is not supported.");
      const m = match(url.pathname);
      if (!m) throw notFound(isApi ? "No such route." : "No such page.");
      const handler = m.methods[req.method];
      if (!handler) throw new HttpError(405, "method_not_allowed", `${req.method} is not allowed here.`);
      if (m.viewerOnly.includes(req.method) && !ownOrigin) throw new HttpError(403, "forbidden_origin", "Only the viewer may do this.");
      if (m.params.id !== undefined && !ID_RE.test(m.params.id)) throw new HttpError(400, "bad_id", "The draft id is not valid.");
      if (m.params.rev !== undefined && !/^[1-9][0-9]*$/.test(m.params.rev)) throw bad("The revision number must be a positive integer.");
      return await handler({ req, url, params: m.params, srv });
    } catch (e) {
      let err = e as HttpError;
      if (!(e instanceof HttpError)) {
        console.error("mermaid-helper:", e);
        err = new HttpError(500, "internal", "The daemon hit an internal error.");
      }
      if (!isApi) return new Response(err.message, { status: err.status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
      return json({ error: { code: err.code, message: err.message }, ...err.extra }, err.status);
    }
  }

  const server = Bun.serve({ hostname: "127.0.0.1", port: opts.port, fetch: handle });
  port = server.port!;
  const ping = setInterval(() => {
    for (const c of clients) c.send(":ping\n\n");
  }, opts.pingMs ?? 30_000);

  let stopping: Promise<void> | undefined;
  function stop() {
    return (stopping ??= (async () => {
      clearInterval(ping);
      await store.serial(async () => {}); // let writes in progress finish
      for (const c of clients) c.close();
      clients.clear();
      await server.stop(true);
    })());
  }

  return { port, root, url: `http://127.0.0.1:${port}`, stop, clients };
}

if (import.meta.main) {
  const root = process.env.MERMAID_HELPER_ROOT || join(homedir(), ".mermaid-helper");
  const port = Number(process.env.MERMAID_HELPER_PORT || 4178);
  try {
    const d = startDaemon({ root, port, onShutdown: () => process.exit(0) });
    console.error(`${new Date().toISOString()} mermaid-helper daemon on ${d.url}, data in ${d.root}`);
  } catch (e) {
    if ((e as { code?: string }).code !== "EADDRINUSE") throw e;
    // Another daemon won the race for the port; the adapters reuse it.
    console.error(`${new Date().toISOString()} mermaid-helper: port ${port} already in use, exiting.`);
    process.exit(0);
  }
}
