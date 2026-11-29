// Draft storage, ids and project resolution (wiki/API.md: Ids, Storage, Project resolution).
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

export const ID_RE = /^[a-z0-9-]{1,80}$/;

export type RevEntry = { rev: number; created: string; restoredFrom?: number };
export type Meta = {
  id: string;
  title: string;
  project: string;
  pinned: boolean;
  archived: boolean;
  created: string;
  changed: string;
  revisions: RevEntry[];
};
export type NotesFile = { seq: number; notes: any[] };
export type StoredResult = { state: "ok" | "error"; message?: string; line?: number | null; at: string };
export type StatusFile = Record<string, StoredResult>;

export function slugify(title: string): string {
  const s = title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/, "");
  return s || "draft";
}

export function makeId(slug: string, time: Date): string {
  const t = time.toISOString(); // 2026-11-29T18:19:02.123Z
  return `${slug}-${t.slice(0, 4)}${t.slice(5, 7)}${t.slice(8, 10)}-${t.slice(11, 13)}${t.slice(14, 16)}${t.slice(17, 19)}-${t.slice(20, 23)}`;
}

export function normalizeProject(p: string): string {
  let s = resolve(p).replaceAll("\\", "/");
  if (/^[a-z]:/.test(s)) s = s[0].toUpperCase() + s.slice(1);
  if (s.length > 1 && s.endsWith("/") && !/^[A-Z]:\/$/.test(s)) s = s.slice(0, -1);
  return s;
}

const statOrNull = (p: string) => stat(p).catch(() => null);

/** Main git repo root of `folder` (worktrees resolve to their main repo), else `folder`. No `git` is run. */
export async function resolveProject(folder: string): Promise<string> {
  let dir = resolve(folder);
  for (;;) {
    const git = join(dir, ".git");
    const st = await statOrNull(git);
    if (st?.isDirectory()) return normalizeProject(dir);
    if (st?.isFile()) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(await readFile(git, "utf8"));
      if (m) {
        const gitdir = resolve(dir, m[1]);
        const common = await readFile(join(gitdir, "commondir"), "utf8").catch(() => null);
        if (common !== null) return normalizeProject(dirname(resolve(gitdir, common.trim())));
      }
      return normalizeProject(dir);
    }
    const up = dirname(dir);
    if (up === dir) return normalizeProject(folder);
    dir = up;
  }
}

/** Temp file in the same folder, then rename; retries briefly on Windows EPERM/EACCES/EBUSY. */
export async function writeAtomic(file: string, data: string): Promise<void> {
  const tmp = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeFile(tmp, data);
  for (let i = 0; ; i++) {
    try {
      await rename(tmp, file);
      return;
    } catch (e: any) {
      if (i >= 10 || !["EPERM", "EACCES", "EBUSY"].includes(e?.code)) {
        await rm(tmp, { force: true });
        throw e;
      }
      await Bun.sleep(10 * (i + 1));
    }
  }
}

export class Store {
  private chain: Promise<unknown> = Promise.resolve();
  constructor(readonly root: string) {}

  /** Runs `fn` after every earlier serialized operation: all writes go through here. */
  serial<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.chain.then(fn);
    this.chain = p.catch(() => {});
    return p;
  }

  get draftsDir() {
    return join(this.root, "drafts");
  }
  dir(id: string) {
    return join(this.draftsDir, id);
  }
  private revFile(id: string, rev: number) {
    return join(this.dir(id), "revisions", `${String(rev).padStart(4, "0")}.mmd`);
  }

  private async readJson<T>(file: string, fallback: T): Promise<T> {
    try {
      return JSON.parse(await readFile(file, "utf8"));
    } catch (e: any) {
      if (e?.code === "ENOENT") return fallback;
      throw e;
    }
  }
  private writeJson(file: string, v: unknown) {
    return writeAtomic(file, JSON.stringify(v, null, 2) + "\n");
  }

  async exists(id: string) {
    return (await statOrNull(this.dir(id)))?.isDirectory() ?? false;
  }
  readMeta(id: string) {
    return this.readJson<Meta | null>(join(this.dir(id), "meta.json"), null);
  }
  readNotes(id: string) {
    return this.readJson<NotesFile>(join(this.dir(id), "notes.json"), { seq: 0, notes: [] });
  }
  readStatus(id: string) {
    return this.readJson<StatusFile>(join(this.dir(id), "status.json"), {});
  }
  readRevision(id: string, rev: number) {
    return readFile(this.revFile(id, rev), "utf8");
  }

  async writeRevision(id: string, rev: number, source: string) {
    const file = this.revFile(id, rev);
    await mkdir(dirname(file), { recursive: true });
    await writeAtomic(file, source);
  }
  writeMeta(meta: Meta) {
    return this.writeJson(join(this.dir(meta.id), "meta.json"), meta);
  }
  writeNotes(id: string, notes: NotesFile) {
    return this.writeJson(join(this.dir(id), "notes.json"), notes);
  }
  writeStatus(id: string, status: StatusFile) {
    return this.writeJson(join(this.dir(id), "status.json"), status);
  }
  remove(id: string) {
    return rm(this.dir(id), { recursive: true, force: true });
  }

  /** Every readable draft; folders with a missing or broken meta.json are logged and left out. */
  async listMetas(): Promise<Meta[]> {
    const names = await readdir(this.draftsDir).catch((e) => {
      if (e?.code === "ENOENT") return [] as string[];
      throw e;
    });
    const out: Meta[] = [];
    for (const name of names) {
      if (!ID_RE.test(name)) continue;
      try {
        const meta = await this.readMeta(name);
        if (meta) out.push(meta);
        else console.error(`mermaid-helper: draft ${name} has no meta.json, skipped`);
      } catch (e) {
        console.error(`mermaid-helper: draft ${name} has an unreadable meta.json, skipped:`, e);
      }
    }
    return out;
  }
}
