import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { makeId, normalizeProject, resolveProject, slugify, Store, writeAtomic } from "./storage";

const tmp = mkdtempSync(join(tmpdir(), "mh-storage-"));
afterAll(() => rmSync(tmp, { recursive: true, force: true }));

describe("ids", () => {
  test("slug rules", () => {
    expect(slugify("Login Flow")).toBe("login-flow");
    expect(slugify("Žemėlapis")).toBe("zemelapis");
    expect(slugify("  --Hello,  World!--  ")).toBe("hello-world");
    expect(slugify("")).toBe("draft");
    expect(slugify("日本語")).toBe("draft");
    const long = slugify("a".repeat(59) + " bbbb");
    expect(long).toBe("a".repeat(59)); // cut at 60 leaves a trailing "-", trimmed
  });
  test("id format", () => {
    const id = makeId("login-flow", new Date("2026-11-29T18:19:02.123Z"));
    expect(id).toBe("login-flow-20261129-181902-123");
    expect(makeId("a".repeat(60), new Date()).length).toBe(80);
  });
});

describe("project resolution", () => {
  const mk = (...p: string[]) => {
    const d = join(tmp, ...p);
    mkdirSync(d, { recursive: true });
    return d;
  };

  test("plain folder is its own project", async () => {
    const d = mk("plain", "sub");
    expect(await resolveProject(d)).toBe(normalizeProject(d));
  });

  test("subfolder of a git repo resolves to the repo root", async () => {
    const repo = mk("repo");
    mk("repo", ".git");
    const sub = mk("repo", "src", "deep");
    expect(await resolveProject(sub)).toBe(normalizeProject(repo));
  });

  test("worktree resolves to the main repo via commondir", async () => {
    const main = mk("main");
    const wtGit = mk("main", ".git", "worktrees", "wt");
    writeFileSync(join(wtGit, "commondir"), "../..\n");
    const wt = mk("elsewhere", "wt");
    writeFileSync(join(wt, ".git"), `gitdir: ${wtGit}\n`);
    expect(await resolveProject(join(wt))).toBe(normalizeProject(main));
    mk("elsewhere", "wt", "pkg");
    expect(await resolveProject(join(wt, "pkg"))).toBe(normalizeProject(main));
  });

  test("relative gitdir is resolved against the .git file's folder", async () => {
    const main = mk("rel");
    const wtGit = mk("rel", ".git", "worktrees", "w2");
    writeFileSync(join(wtGit, "commondir"), "../..");
    const wt = mk("rel", "w2");
    writeFileSync(join(wt, ".git"), "gitdir: ../.git/worktrees/w2");
    expect(await resolveProject(wt)).toBe(normalizeProject(main));
  });

  test("submodule (no commondir) is the folder with the .git file", async () => {
    mk("super", ".git", "modules", "sub");
    const sub = mk("super", "sub");
    writeFileSync(join(sub, ".git"), "gitdir: ../.git/modules/sub\n");
    expect(await resolveProject(sub)).toBe(normalizeProject(sub));
  });

  test("normalization", () => {
    if (process.platform === "win32") {
      expect(normalizeProject("c:\\Repos\\x\\")).toBe("C:/Repos/x");
      expect(normalizeProject("c:\\")).toBe("C:/");
    } else {
      expect(normalizeProject("/repos/x/")).toBe("/repos/x");
      expect(normalizeProject("/")).toBe("/");
    }
  });
});

describe("store", () => {
  test("atomic write replaces content and leaves no temp files", async () => {
    const d = join(tmp, "atomic");
    mkdirSync(d);
    const f = join(d, "x.json");
    await writeAtomic(f, "one");
    await writeAtomic(f, "two");
    expect(readFileSync(f, "utf8")).toBe("two");
    expect(readdirSync(d)).toEqual(["x.json"]);
  });

  test("serial runs operations one at a time in order", async () => {
    const s = new Store(join(tmp, "serial"));
    const log: string[] = [];
    const op = (name: string, ms: number) =>
      s.serial(async () => {
        log.push(`start ${name}`);
        await Bun.sleep(ms);
        log.push(`end ${name}`);
      });
    const failing = s.serial(async () => {
      throw new Error("boom");
    });
    await Promise.all([op("a", 20), op("b", 1), failing.catch(() => {})]);
    expect(log).toEqual(["start a", "end a", "start b", "end b"]);
  });

  test("revisions, meta and defaults", async () => {
    const s = new Store(join(tmp, "store"));
    await s.writeRevision("d-1", 1, "flowchart LR\n");
    await s.writeRevision("d-1", 12, "x");
    expect(readdirSync(join(s.dir("d-1"), "revisions")).sort()).toEqual(["0001.mmd", "0012.mmd"]);
    expect(await s.readRevision("d-1", 12)).toBe("x");
    expect(await s.readMeta("d-1")).toBeNull();
    expect(await s.readNotes("d-1")).toEqual({ seq: 0, notes: [] });
    expect(await s.readStatus("d-1")).toEqual({});
    const meta = { id: "d-1", title: "T", project: "/p", pinned: false, archived: false, created: "x", changed: "x", revisions: [{ rev: 1, created: "x" }] };
    await s.writeMeta(meta);
    expect(await s.readMeta("d-1")).toEqual(meta);
  });

  test("list skips drafts with missing or broken meta.json", async () => {
    const s = new Store(join(tmp, "list"));
    expect(await s.listMetas()).toEqual([]); // no drafts folder yet
    mkdirSync(s.dir("good"), { recursive: true });
    await s.writeMeta({ id: "good", title: "T", project: "/p", pinned: false, archived: false, created: "x", changed: "x", revisions: [{ rev: 1, created: "x" }] });
    mkdirSync(s.dir("broken"), { recursive: true });
    writeFileSync(join(s.dir("broken"), "meta.json"), "{not json");
    mkdirSync(s.dir("empty"), { recursive: true });
    const ids = (await s.listMetas()).map((m) => m.id);
    expect(ids).toEqual(["good"]);
  });
});
