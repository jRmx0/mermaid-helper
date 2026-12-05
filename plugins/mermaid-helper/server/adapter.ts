// Stdio MCP adapter: one per Claude Code session, stateless. Design: wiki/Design.md "MCP adapter";
// tool-to-route mapping: wiki/API.md "MCP tools onto routes". Only MCP messages go to stdout.
import { createInterface } from "node:readline";
import { API } from "./daemon";
import { ensureDaemon } from "./ensure";

const VERSION = "0.3.1";

const RENDER =
  "`render` says how the viewer rendered that revision: `ok`; `error` with `message` and `line` (1-based in the full source) — fix the source and call draft_modify; `no_tab` (no viewer tab open, so not checked: give the user the link); `timeout` (a tab is open but did not answer in about 3 s).";
const ID = { type: "string", description: "Draft id, as returned by draft_insert or draft_find." };
const SOURCE = {
  type: "string",
  description: "The complete Mermaid source of the diagram (frontmatter included), not a diff or fragment.",
};

type Tool = {
  name: string;
  description: string;
  inputSchema: { type: "object"; properties: Record<string, unknown>; required: string[]; additionalProperties: false };
  call: (a: Record<string, any>) => [method: string, path: string, body?: unknown];
  result: (r: any) => unknown;
  content?: (r: any) => object[]; // MCP content blocks, instead of the result as JSON text
};

const id = (a: Record<string, any>) => encodeURIComponent(String(a.id));
const schema = (properties: Record<string, unknown>, required: string[]) =>
  ({ type: "object", properties, required, additionalProperties: false }) as const;

export const TOOLS: Tool[] = [
  {
    name: "draft_insert",
    description: `Create a new Mermaid diagram draft in the current project and save its first revision. Use it once per new diagram; to change an existing draft use draft_modify. Returns the draft \`id\`, the \`link\` to give the user to open it in the viewer, \`rev\` (1) and \`render\`. ${RENDER}`,
    inputSchema: schema({ source: SOURCE, title: { type: "string", description: "Short human title shown in the viewer, e.g. \"Login flow\". Defaults to \"Untitled\"." } }, ["source"]),
    call: (a) => ["POST", "/api/drafts", { source: a.source, title: a.title, folder: process.cwd() }],
    result: (r) => ({ id: r.draft.id, link: r.draft.link, rev: r.rev, render: r.render }),
  },
  {
    name: "draft_modify",
    description: `Save a new revision of an existing draft. Always send the whole diagram source: it replaces the previous revision entirely. Older revisions and the user's notes are kept. Fails if the id does not exist (it never creates a draft). Returns the new \`rev\` and \`render\`. ${RENDER}`,
    inputSchema: schema({ id: ID, source: SOURCE }, ["id", "source"]),
    call: (a) => ["POST", `/api/drafts/${id(a)}/revisions`, { source: a.source }],
    result: (r) => ({ id: r.draft.id, rev: r.rev, render: r.render }),
  },
  {
    name: "draft_get_notes",
    description: `Read the notes the user drew on a draft in the viewer (pens, arrows, boxes, text), to act on their feedback. Each note has its \`color\`, \`text\`, the diagram elements it \`covers\`, \`pointsTo\`, \`from\` or is \`nearest\`, \`selected\` (often meaning "this one"), the \`rev\` it was drawn on and the containers \`collapsed\` at the time. Also returns the latest \`rev\` and its \`render\`. ${RENDER}`,
    inputSchema: schema({ id: ID }, ["id"]),
    call: (a) => ["GET", `/api/drafts/${id(a)}/notes`],
    result: (r) => r,
  },
  {
    name: "draft_get_image",
    description:
      "Look at a revision as drawn, to check your own diagram after draft_insert or draft_modify without the user. Renders it in a headless browser (no viewer tab needed, takes a few seconds) and returns a PNG image plus layout facts: `width`, `height` and, for each node and container, `kind`, `id`, `label`, `box` {x, y, w, h} in px and `labelLineOffsets` (each label line's center minus the element's center, in px: 0 is centered). Fails with the render error if the revision does not render, or if no Chrome, Edge or Chromium is installed.",
    inputSchema: schema({ id: ID, rev: { type: "integer", minimum: 1, description: "Revision number, as returned by draft_insert, draft_modify or draft_find." } }, ["id", "rev"]),
    call: (a) => ["GET", `/api/drafts/${id(a)}/revisions/${encodeURIComponent(String(a.rev))}/image`],
    result: ({ png, ...facts }) => facts,
    content: ({ png, ...facts }) => [
      { type: "image", data: png, mimeType: "image/png" },
      { type: "text", text: JSON.stringify(facts) },
    ],
  },
  {
    name: "draft_get_revision",
    description:
      "Read the full Mermaid source of one revision of a draft, for example the latest one before editing it, or an older one the user refers to. Returns `source`, `created` and the stored `render` result (null if none yet).",
    inputSchema: schema({ id: ID, rev: { type: "integer", minimum: 1, description: "Revision number, from 1." } }, ["id", "rev"]),
    call: (a) => ["GET", `/api/drafts/${id(a)}/revisions/${encodeURIComponent(String(a.rev))}`],
    result: (r) => r,
  },
  {
    name: "draft_find",
    description:
      "List the drafts of the current project that are not archived, pinned first, then most recently changed. Use it to find the id of a draft the user mentions. With `all: true` it lists every project's drafts, archived included. Each row: `id`, `title`, `project`, `rev` (latest), `changed`, `notes` (count of current notes), `pinned`, `archived`, `link`.",
    inputSchema: schema({ all: { type: "boolean", description: "Include other projects and archived drafts." } }, []),
    call: (a) => ["GET", `/api/drafts?folder=${encodeURIComponent(process.cwd())}${a.all ? "&all=1" : ""}`],
    result: (r) => r,
  },
  {
    name: "draft_get_url",
    description: "Get the viewer `link` of a draft, to give the user so they can open it in their browser. Do not open it yourself.",
    inputSchema: schema({ id: ID }, ["id"]),
    call: (a) => ["GET", `/api/drafts/${id(a)}`],
    result: (r) => ({ id: r.draft.id, link: r.draft.link }),
  },
  {
    name: "draft_delete",
    description:
      "Permanently delete a draft with all its revisions and notes. Call it only when the user explicitly asks to delete that draft; it cannot be undone.",
    inputSchema: schema({ id: ID }, ["id"]),
    call: (a) => ["DELETE", `/api/drafts/${id(a)}`],
    result: (r) => r,
  },
];

const text = (s: string, isError = false) => ({ content: [{ type: "text", text: s }], ...(isError ? { isError } : {}) });

async function callTool(name: string, args: Record<string, any>) {
  const tool = TOOLS.find((t) => t.name === name)!;
  const missing = tool.inputSchema.required.filter((k) => args[k] === undefined);
  if (missing.length) return text(`Missing argument: ${missing.join(", ")}.`, true);
  try {
    const { url } = await ensureDaemon();
    const [method, path, body] = tool.call(args);
    const res = await fetch(url + path, {
      method,
      ...(body ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) } : {}),
    });
    const r: any = await res.json().catch(() => null);
    if (!res.ok) return text(r?.error?.message ?? `The daemon answered HTTP ${res.status}.`, true);
    return tool.content ? { content: tool.content(r) } : text(JSON.stringify(tool.result(r)));
  } catch (e) {
    return text((e as Error).message, true);
  }
}

type Msg = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };

export async function handle(m: Msg): Promise<object | null> {
  const isRequest = m.id !== undefined && m.id !== null;
  if (!isRequest) return null; // notifications (and responses) never get a reply
  const ok = (result: unknown) => ({ jsonrpc: "2.0", id: m.id, result });
  const err = (code: number, message: string) => ({ jsonrpc: "2.0", id: m.id, error: { code, message } });
  switch (m.method) {
    case "initialize":
      return ok({
        protocolVersion: m.params?.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "mermaid-helper", version: VERSION },
      });
    case "ping":
      return ok({});
    case "tools/list":
      return ok({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case "tools/call": {
      const name = m.params?.name;
      if (!TOOLS.some((t) => t.name === name)) return err(-32602, `Unknown tool: ${name}`);
      const args = m.params?.arguments ?? {};
      if (typeof args !== "object" || Array.isArray(args)) return err(-32602, "arguments must be an object.");
      return ok(await callTool(name, args));
    }
    default:
      return err(-32601, `Method not found: ${m.method}`);
  }
}

function main() {
  const send = (v: object) => process.stdout.write(JSON.stringify(v) + "\n");
  const pending = new Set<Promise<void>>();
  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  rl.on("line", (line) => {
    if (!line.trim()) return;
    let m: Msg;
    try {
      m = JSON.parse(line);
    } catch {
      return send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
    }
    if (typeof m !== "object" || m === null || Array.isArray(m))
      return send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid Request" } });
    const p = handle(m)
      .then((r) => void (r && send(r)))
      .catch((e) => console.error(e))
      .finally(() => pending.delete(p));
    pending.add(p);
  });
  // Finish calls in flight, then exit: the session is gone.
  rl.on("close", async () => {
    await Promise.all(pending);
    process.exit(0);
  });
  console.error(`mermaid-helper MCP adapter ${VERSION} (api ${API}) on stdio`);
}

if (import.meta.main) main();
