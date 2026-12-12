// The mif-cli 0.13.0 surface: match parsing, the ingest ledger and coverage,
// background ingest, prune, the duplicate check, and the relationship gap
// report, against a fake executable.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { ingestText, MifCli } from "../src/cliBridge";
import {
  conceptHash, coverage, parseIngest, parseIngestBatch, parseMatches, parsePrune, parseStats, parseVersion, passageLine, relationshipGaps, snippet, versionAtLeast,
} from "../src/engine";
import { MifManager } from "../src/manager";
import { RelatedView } from "../src/relations";
import { DEFAULT_SETTINGS, type MifSettings } from "../src/settings";
import { GapsView } from "../src/gapsView";
import { ConfirmModal } from "../src/modals";
import { CoverageView } from "../src/storeViews";
import { installDom } from "./support/dom";
import { memoryApp, notices } from "./support/obsidian-stub";

const fixture = (f: string) => readFileSync(join(__dirname, "fixtures/citations", f), "utf8");
const ID = { cited: "c0000000-0000-4000-8000-000000000001", uncited: "c0000000-0000-4000-8000-000000000003", long: "c0000000-0000-4000-8000-000000000004" };
const urn = (k: keyof typeof ID) => `urn:mif:${ID[k]}`;

// Output captured from mif-cli 0.13.0 (mif-rs 3149405), 2026-11-25.
const REAL = {
  stored: (path: string, k: keyof typeof ID) =>
    `${path}: lint=ok validate=ok roundtrip=lossless embedding_dim=384 passages=3 model=sentence-transformers/all-MiniLM-L6-v2 model_version=1110a243fdf4706b3f48f1d95db1a4f5529b4d41 normalized=true stored=true (id=${urn(k)}, db=/v/.mif/vectors.db)\n`,
  unchanged: (path: string, k: keyof typeof ID) => `${path}: unchanged stored=false (id=${urn(k)}, db=/v/.mif/vectors.db)\n`,
  refused: (path: string) => `${path}: error: MIF document failed schema validation: "citationType" is a required property\n`,
  batchFailed: '{"type":"https://modeled-information-format.github.io/mif-rs/references/errors/mif-cli-ingest-batch-failed/v1","title":"Some documents were not ingested","status":422,"detail":"1 of 5 documents were not ingested","exit_code":2}',
  search: JSON.stringify({
    matches: [
      { id: urn("long"), score: 0.032786883413791656, cosine: 0.653450071811676, bm25: -19.19605827331543, path: "long.md", title: "Long runbook", entity_type: null, concept_type: "procedural", heading: null, text: "Long runbook\nRotate keys monthly, verify each service, and record the rotation.", span: null },
      { id: urn("cited"), score: 0.0161, cosine: 0.21, bm25: null, path: "cited.md", title: "Cited fact", entity_type: "how-to-guide", concept_type: "semantic", heading: "Citations", text: "Cited fact\nCitations\nA cited line.", span: { start_char: 40, end_char: 60, start_line: 5, end_line: 6 } },
    ],
  }),
  similar: "0.5598  urn:mif:c0000000-0000-4000-8000-000000000003\n0.0500  urn:mif:c0000000-0000-4000-8000-000000000004\n",
  pruneDry: "would prune urn:mif:c0000000-0000-4000-8000-0000000000ff\nwould prune 1 documents, 4 found under /v (db=/v/.mif/vectors.db)\n",
  pruned: "pruned urn:mif:c0000000-0000-4000-8000-0000000000ff\npruned 1 documents, 4 found under /v (db=/v/.mif/vectors.db)\n",
  stats: "count=4 dim=384 db=/v/.mif/vectors.db passages=21 documents_without_passages=0 documents_without_text=2\n",
  notFound: '{"type":"https://modeled-information-format.github.io/mif-rs/references/errors/mif-cli-document-not-found/v1","title":"No document with the given id has been ingested","status":404,"detail":"no document with id \'urn:mif:x\' has been ingested into this vector store","exit_code":3}',
};

describe("mif-cli 0.13.0 output", () => {
  it("reads the version and compares it with the oldest one supported", () => {
    expect(parseVersion("mif-cli 0.13.0\n")).toEqual([0, 13, 0]);
    expect(versionAtLeast([0, 13, 0])).toBe(true);
    expect(versionAtLeast([1, 0, 0])).toBe(true);
    expect(versionAtLeast([0, 12, 9])).toBe(false);
    expect(parseVersion("nonsense")).toBeUndefined();
  });

  it("parses search matches with their passage", () => {
    expect(parseMatches(REAL.search)).toEqual([
      { id: urn("long"), score: 0.032786883413791656, cosine: 0.653450071811676, source: "long.md", title: "Long runbook", conceptType: "procedural", text: "Long runbook\nRotate keys monthly, verify each service, and record the rotation." },
      { id: urn("cited"), score: 0.0161, cosine: 0.21, source: "cited.md", title: "Cited fact", entityType: "how-to-guide", conceptType: "semantic", heading: "Citations", text: "Cited fact\nCitations\nA cited line.", startLine: 5 },
    ]);
    expect(parseMatches('{"matches":[]}')).toEqual([]);
    // The text form of 0.12.0 and earlier is not a result.
    expect(parseMatches("0.1052  urn:mif:x\n")).toBeUndefined();
  });

  it("finds the line to open for a match", () => {
    const note = "---\nid: x\n---\n\n# Title\n\nIntro.\n\n## Setup\n\nDo this.\n";
    expect(passageLine(note, "Setup", 2)).toBe(8);
    // A heading the note no longer has falls back to the span, counted from the body.
    expect(passageLine(note, "Gone", 3)).toBe(5);
    expect(passageLine(note)).toBeUndefined();
    expect(passageLine("no frontmatter\n\n## Setup\n", "Setup")).toBe(2);
  });

  it("makes a snippet without repeating the title", () => {
    expect(snippet("Long runbook\nRotate keys monthly,\n  verify each service.", "Long runbook")).toBe("Rotate keys monthly, verify each service.");
    expect(snippet("x".repeat(300), undefined, 50)).toHaveLength(50);
    expect(snippet(undefined)).toBe("");
  });

  it("parses stored, unchanged, and refused documents of a batch ingest", () => {
    expect(parseIngest(REAL.unchanged("/v/cited.md", "cited"))).toMatchObject({ unchanged: true, stored: false, id: urn("cited") });
    const r = parseIngestBatch(REAL.stored("/v/cited.md", "cited") + REAL.unchanged("/v/sub/long.md", "long"), `${REAL.refused("/v/broken.md")}${REAL.batchFailed}`, ["/v/cited.md", "/v/sub/long.md", "/v/broken.md", "/v/missing.md"]);
    expect(r.get("/v/cited.md")).toMatchObject({ stored: true, embedding: { dimensions: 384 } });
    expect(r.get("/v/sub/long.md")).toMatchObject({ unchanged: true });
    expect(r.get("/v/broken.md")).toMatchObject({ title: "Not ingested", detail: expect.stringContaining("citationType") });
    expect(r.has("/v/missing.md")).toBe(false);
  });

  it("parses prune and stats", () => {
    expect(parsePrune(REAL.pruneDry)).toEqual(["urn:mif:c0000000-0000-4000-8000-0000000000ff"]);
    expect(parsePrune(REAL.pruned)).toEqual(["urn:mif:c0000000-0000-4000-8000-0000000000ff"]);
    expect(parseStats(REAL.stats)).toEqual({ count: 4, dim: 384, passages: 21, withoutText: 2 });
  });
});

describe("coverage and gaps", () => {
  it("hashes what a concept says, not what the plugin stamps on it", () => {
    const fm = { id: "x", title: "T", temporal: { validFrom: "2026-01-01", accessCount: 1 } };
    const h = conceptHash(fm, "Body");
    expect(conceptHash({ ...fm, modified: "2026-02-02", embedding: { model: "m" }, temporal: { validFrom: "2026-01-01", accessCount: 9, lastAccessed: "now" } }, "Body")).toBe(h);
    expect(conceptHash(fm, "Body changed")).not.toBe(h);
    expect(conceptHash({ ...fm, title: "Other" }, "Body")).not.toBe(h);
  });

  it("sorts concepts into current, changed, and never ingested, and finds orphans", () => {
    const c = coverage(
      [{ id: "A", path: "a.md", hash: "1" }, { id: "b", path: "b.md", hash: "2" }, { id: "c", path: "c.md", hash: "3" }],
      { a: { path: "a.md", hash: "1", at: "t" }, b: { path: "b.md", hash: "old", at: "t" }, gone: { path: "g.md", hash: "9", at: "t" } },
    );
    expect(c.rows.map((r) => [r.id, r.state])).toEqual([["a", "current"], ["b", "changed"], ["c", "never"]]);
    expect(c.orphans).toEqual(["gone"]);
  });

  it("reports similar pairs with no relationship, and related pairs that are unalike", () => {
    const similar = new Map([
      ["a", new Map([["b", 0.8], ["c", 0.05], ["d", 0.7]])],
      ["b", new Map([["a", 0.79], ["c", 0.3]])],
    ]);
    const r = relationshipGaps(similar, new Set(["a|c", "a|d"]), 0.55, 0.1);
    expect(r.unlinked).toEqual([{ a: "a", b: "b", cosine: 0.8 }]);
    expect(r.mislinks).toEqual([{ a: "a", b: "c", cosine: 0.05 }]);
  });

  it("takes a pair once, at its higher score, whichever end it was scored from", () => {
    const ids = Array.from({ length: 40 }, (_, i) => `n${i}`);
    let seed = 7;
    const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    // One way, both ways, or not at all, with both scores a pair can disagree on.
    const similar = new Map(ids.map((a) => [a, new Map(ids.filter(() => rand() < 0.7).map((b) => [b, rand()]))]));
    const related = new Set(ids.flatMap((a) => ids.filter((b) => a < b && rand() < 0.3).map((b) => `${a}|${b}`)));
    const best = new Map<string, number>();
    for (const [a, m] of similar) for (const [b, s] of m) if (a !== b) best.set(a < b ? `${a}|${b}` : `${b}|${a}`, Math.max(s, best.get(a < b ? `${a}|${b}` : `${b}|${a}`) ?? -1));
    for (const [high, low] of [[0.55, 0.1], [0.5, 0.5], [0.2, 0.8]] as const) {
      const r = relationshipGaps(similar, related, high, low);
      const keys = (ps: { a: string; b: string; cosine: number }[]) => ps.map((p) => `${p.a}|${p.b}=${p.cosine}`).sort();
      const want = (keep: (k: string, s: number) => boolean) => [...best].filter(([k, s]) => keep(k, s)).map(([k, s]) => `${k}=${s}`).sort();
      expect(keys(r.unlinked)).toEqual(want((k, s) => !related.has(k) && s >= high));
      expect(keys(r.mislinks)).toEqual(want((k, s) => related.has(k) && s <= low));
      expect(r.unlinked.map((p) => p.cosine)).toEqual(r.unlinked.map((p) => p.cosine).sort((x, y) => y - x));
    }
  });
});

type Answer = { code: number; stdout?: string; stderr?: string };

/** `hold` may return a promise that a command waits on before it answers, to keep mif-cli "running". */
async function bridge(answer: (args: string[]) => Answer, settings: Partial<MifSettings> = {}, extra: Record<string, string> = {}, hold?: (args: string[]) => Promise<void> | undefined) {
  const v = memoryApp({ "cited.md": fixture("cited.md"), "uncited.md": fixture("uncited.md"), "long.md": fixture("long.md"), ...extra });
  const disk = new Map<string, string>([[".mif/vectors.db", "db"]]);
  Object.assign(v.app.vault.adapter, {
    exists: async (p: string) => disk.has(p) || p === ".mif",
    read: async (p: string) => disk.get(p) ?? "",
    write: async (p: string, d: string) => void disk.set(p, d),
    mkdir: async () => {},
  });
  const live = { ...DEFAULT_SETTINGS, mifCliPath: "/bin/mif-cli", ...settings };
  const manager = new MifManager(v.app as never, () => live);
  await manager.loadBundles();
  await manager.scanAll();
  manager.rebuildIndexes();
  const calls: string[][] = [];
  const finished: string[][] = [];
  const exec = (_file: string, args: string[], _o: unknown, cb: (e: (Error & { code?: number }) | null, out: string, err: string) => void) => {
    const a = args.slice(2);
    if (a[0] === "--version") return cb(null, "mif-cli 0.13.0\n", "");
    calls.push(a);
    const finish = () => {
      finished.push(a);
      const r = answer(a);
      cb(r.code ? Object.assign(new Error("exit"), { code: r.code }) : null, r.stdout ?? "", r.stderr ?? "");
    };
    const wait = hold?.(a);
    if (wait) void wait.then(finish);
    else finish();
  };
  const cli = new MifCli(v.app as never, manager, () => live, exec as never, () => ({ path: "", home: "/h", windows: false, isExecutable: () => false }));
  const file = (p: string) => v.files.get(p) as never;
  const text = (p: string) => v.app.vault.read(v.files.get(p) as never) as Promise<string>;
  /** Change a note on disk as a saved edit does, and let the manager read it. */
  const edit = async (p: string, add: string) => {
    await v.app.vault.process(v.files.get(p) as never, (t: string) => `${t}\n${add}\n`);
    await manager.analyzeFile(v.files.get(p) as never);
    manager.rebuildIndexes();
  };
  return { v, manager, cli, calls, finished, disk, file, text, live, edit };
}

/** Answers ingest with a stored line per file, and find-similar with nothing close. */
const storing = (a: string[]): Answer => {
  if (a[0] !== "ingest") return { code: 0, stdout: "(no matches)\n" };
  const files = a.slice(1, a.indexOf("--db-path"));
  const key = (f: string) => (f.replace(".md", "") as keyof typeof ID);
  return { code: 0, stdout: files.map((f) => REAL.stored(f, key(f))).join("") };
};

describe("search", () => {
  it("passes the entity type and folder filters, and resolves matches to notes", async () => {
    const { cli, calls } = await bridge(() => ({ code: 0, stdout: REAL.search }));
    const hits = await cli.search("", "rotate keys", { limit: 5, entityType: "how-to-guide", folder: "runbooks/keys" });
    expect(calls[0]).toEqual(["search", "rotate keys", "--db-path", ".mif/vectors.db", "--limit", "5", "--entity-type", "how-to-guide", "--source-prefix", "runbooks/keys/"]);
    expect(hits).toMatchObject([
      { path: "long.md", title: "Long runbook", cosine: 0.653450071811676 },
      { path: "cited.md", heading: "Citations", startLine: 5, entityType: "how-to-guide" },
    ]);
  });

  it("says so when the output is not what 0.13.0 prints", async () => {
    const { cli } = await bridge(() => ({ code: 0, stdout: "0.1052  urn:mif:x\n" }));
    expect(await cli.search("", "q")).toMatchObject({ title: "Unexpected mif-cli output" });
  });

  it("lists likely duplicates of a title by cosine similarity, not the hybrid score", async () => {
    const { cli, calls } = await bridge(() => ({ code: 0, stdout: REAL.search }));
    expect((await cli.duplicatesOf("", "Key rotation runbook")).map((h) => h.path)).toEqual(["long.md"]);
    expect(calls[0]).toContain("semantic");
    expect(await cli.duplicatesOf("", "  ")).toEqual([]);
  });

  it("judges a duplicate by the bundle's configuration file when that sets the threshold", async () => {
    // The closest hit has cosine 0.65: a duplicate by this device's 0.55, not by the vault file's 0.7.
    const { cli, manager, disk } = await bridge(() => ({ code: 0, stdout: REAL.search }));
    expect(await cli.duplicatesOf("", "Key rotation runbook")).toHaveLength(1);
    disk.set(".mif/config.yaml", "obsidian_mif:\n  retrieval:\n    duplicateThreshold: 0.7\n");
    await manager.reloadBundleFiles();
    expect(await cli.duplicatesOf("", "Key rotation runbook")).toEqual([]);
    disk.set(".mif/config.yaml", "obsidian_mif:\n  retrieval:\n    duplicateThreshold: 0.2\n");
    await manager.reloadBundleFiles();
    expect((await cli.duplicatesOf("", "Key rotation runbook")).map((h) => h.path)).toEqual(["long.md", "cited.md"]);
  });
});

describe("ingest, the embedding reference, and the ledger", () => {
  beforeEach(() => void (notices.length = 0));

  it("leaves the embedding reference out when the bundle's configuration file turns it off, whatever this device says", async () => {
    const off = await bridge(storing);
    off.disk.set(".mif/config.yaml", "obsidian_mif:\n  retrieval:\n    writeEmbeddingReference: false\n");
    await off.manager.reloadBundleFiles();
    expect(await off.cli.ingest(off.file("cited.md"))).toMatchObject({ stored: true });
    expect(await off.text("cited.md")).not.toContain("vectorUri");
    const on = await bridge(storing, { writeEmbeddingReference: false });
    on.disk.set(".mif/config.yaml", "obsidian_mif:\n  retrieval:\n    writeEmbeddingReference: true\n");
    await on.manager.reloadBundleFiles();
    expect(await on.cli.ingest(on.file("cited.md"))).toMatchObject({ stored: true });
    expect(await on.text("cited.md")).toContain("vectorUri: urn:mif:vector:c0000000-0000-4000-8000-000000000001");
  });

  it("catches up only the bundles it is asked to", async () => {
    const { cli, calls } = await bridge(storing);
    await cli.reconcile(() => false);
    expect(calls).toEqual([]);
    await cli.reconcile((root) => root === "");
    expect(calls.filter((c) => c[0] === "ingest")).toHaveLength(1);
  });

  it("writes the embedding reference by default and records the ingest in the ledger", async () => {
    const { cli, text, file, disk } = await bridge(storing);
    expect(await cli.ingest(file("cited.md"))).toMatchObject({ stored: true });
    expect(await text("cited.md")).toContain("vectorUri: urn:mif:vector:c0000000-0000-4000-8000-000000000001");
    const ledger = JSON.parse(disk.get(".mif/ingest-ledger.json")!) as { version: number; entries: Record<string, { path: string; hash: string }> };
    expect(ledger.version).toBe(1);
    expect(ledger.entries[ID.cited]).toMatchObject({ path: "cited.md" });
    // Writing the reference did not make the note look changed.
    expect((await cli.coverage("")).rows.find((r) => r.path === "cited.md")!.state).toBe("current");
  });

  it("leaves the note alone when the setting is off", async () => {
    const { cli, text, file } = await bridge(storing, { writeEmbeddingReference: false });
    const before = await text("cited.md");
    expect(await cli.ingest(file("cited.md"))).toMatchObject({ stored: true });
    expect(await text("cited.md")).toBe(before);
    expect((await cli.coverage("")).rows.find((r) => r.path === "cited.md")!.state).toBe("current");
  });

  it("a background ingest skips unchanged documents and never writes the note", async () => {
    const { cli, text, file, calls } = await bridge(storing);
    const before = await text("cited.md");
    expect(await cli.ingest(file("cited.md"), { background: true })).toMatchObject({ stored: true });
    expect(calls[0]).toEqual(["ingest", "cited.md", "--db-path", ".mif/vectors.db", "--changed-only"]);
    expect(await text("cited.md")).toBe(before);
  });

  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  it("schedules one background ingest per burst of edits, and none for a note the store already has", async () => {
    const { cli, file, calls } = await bridge(storing);
    cli.scheduleIngest(file("cited.md"), 10);
    cli.scheduleIngest(file("cited.md"), 10);
    await wait(60);
    expect(calls.filter((c) => c[0] === "ingest")).toHaveLength(1);
    cli.scheduleIngest(file("cited.md"), 10);
    await wait(60);
    expect(calls.filter((c) => c[0] === "ingest")).toHaveLength(1);
  });

  it("does not start a vector store in the background", async () => {
    const { cli, file, calls, disk } = await bridge(storing);
    disk.delete(".mif/vectors.db");
    cli.scheduleIngest(file("cited.md"), 10);
    await wait(60);
    expect(calls).toEqual([]);
  });

  it("ingests a bundle in one run, counting stored, unchanged, and refused notes", async () => {
    const { cli, calls } = await bridge((a) => {
      if (a[0] !== "ingest") return { code: 0, stdout: "(no matches)\n" };
      return { code: 2, stdout: REAL.stored("cited.md", "cited") + REAL.unchanged("uncited.md", "uncited"), stderr: REAL.refused("long.md") + REAL.batchFailed };
    });
    const r = await cli.ingestBundle("");
    expect(r).toMatchObject({ stored: 1, unchanged: 1 });
    expect(r.failed).toEqual([{ path: "long.md", problem: { title: "Not ingested", detail: expect.stringContaining("citationType") } }]);
    expect(calls.filter((c) => c[0] === "ingest")).toHaveLength(1);
    expect(calls[0]!.at(-1)).toBe("--changed-only");
    const cov = await cli.coverage("");
    expect(Object.fromEntries(cov.rows.map((x) => [x.path, x.state]))).toEqual({ "cited.md": "current", "uncited.md": "current", "long.md": "never" });
  });

  it("shows a note as changed once its content differs from what was ingested", async () => {
    const { v, cli, manager, file } = await bridge(storing, { writeEmbeddingReference: false });
    await cli.ingest(file("uncited.md"));
    await v.app.vault.process(file("uncited.md"), (t: string) => `${t}\nA new paragraph.\n`);
    await manager.analyzeFile(file("uncited.md"));
    manager.rebuildIndexes();
    expect((await cli.coverage("")).rows.find((r) => r.path === "uncited.md")!.state).toBe("changed");
  });

  it("warns when a newly ingested concept is very like an existing one", async () => {
    const { cli, file } = await bridge((a) => (a[0] === "find-similar" ? { code: 0, stdout: REAL.similar } : storing(a)), { writeEmbeddingReference: false });
    await cli.ingest(file("cited.md"));
    expect(notices.join("\n")).toMatch(/cited may duplicate Uncited \(0\.56\)/);
    notices.length = 0;
    // Only the first ingest of a concept is news.
    await cli.ingest(file("cited.md"));
    expect(notices).toEqual([]);
  });
});

describe("following an ingest", () => {
  beforeEach(() => void (notices.length = 0));
  const N = 60;
  const id = (i: number) => `d0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
  const many = Object.fromEntries(Array.from({ length: N }, (_, i) => [`m${String(i).padStart(2, "0")}.md`, `---\nid: ${id(i)}\ntype: semantic\ncreated: 2026-01-01T00:00:00Z\ntitle: M ${i}\n---\n# M ${i}\n`]));
  const lineFor = (path: string) => REAL.stored(path, "cited").replace(ID.cited, path.startsWith("m") ? id(Number(path.slice(1, 3))) : ID[path.replace(".md", "") as keyof typeof ID]);

  /** A bundle with a mif-cli whose output comes when the test says so. */
  async function streaming(settings: Partial<MifSettings> = {}) {
    const b = await bridge(() => ({ code: 0 }), { writeEmbeddingReference: false, ...settings }, many);
    type Call = { files: string[]; say(path: string): void; raw(text: string): void; refuse(path: string): void; end(): void; killed: boolean };
    const calls: Call[] = [];
    (b.cli as unknown as { exec: unknown }).exec = (_f: string, args: string[], _o: unknown, cb: (e: (Error & { code?: number }) | null, out: string, err: string) => void) => {
      const a = args.slice(2);
      if (a[0] === "--version") return cb(null, "mif-cli 0.13.0\n", "");
      if (a[0] !== "ingest") return cb(null, "", "");
      const on: Record<string, (t: string) => void> = {};
      let out = "";
      let err = "";
      const files = a.slice(1, a.indexOf("--db-path"));
      const call: Call = {
        files,
        raw: (t) => {
          out += t;
          on.stdout?.(t);
        },
        say: (path) => call.raw(lineFor(path)),
        refuse: (path) => {
          err += REAL.refused(path);
          on.stderr?.(REAL.refused(path));
        },
        end: () => cb(err ? Object.assign(new Error("exit"), { code: 2 }) : null, out, err),
        killed: false,
      };
      calls.push(call);
      const pipe = (name: string) => ({ on: (_e: string, fn: (t: string) => void) => void (on[name] = fn) });
      return {
        stdout: pipe("stdout"),
        stderr: pipe("stderr"),
        kill: () => {
          call.killed = true;
          cb(Object.assign(new Error("killed"), { code: null as never }), out, err);
        },
      };
    };
    const all = async () => {
      for (let n = 0; n < 12; n++) {
        await settle();
        const c = calls.at(-1);
        if (!c || (c as { ended?: boolean }).ended) continue;
        for (const f of c.files) c.say(f);
        (c as { ended?: boolean }).ended = true;
        c.end();
      }
    };
    return { ...b, runs: calls, all };
  }
  const settle = async () => {
    for (let i = 0; i < 25; i++) await new Promise((r) => setTimeout(r, 0));
  };

  it("says that it has begun at once, before mif-cli has", async () => {
    const { cli, all } = await streaming();
    let told = 0;
    cli.onProgress(() => told++);
    const run = cli.ingestBundle("");
    await Promise.resolve();
    await Promise.resolve();
    expect(cli.progress("")).toMatchObject({ phase: "waiting", background: false });
    expect(told).toBeGreaterThan(0);
    await all();
    await run;
    expect(cli.progress("")).toBeUndefined();
  });

  it("moves on with each note, names the one being worked on, and counts only what there is to do", async () => {
    const { cli, runs, all } = await streaming();
    const run = cli.ingestBundle("");
    await settle();
    const [c] = runs;
    expect(c!.files).toHaveLength(40);
    expect(cli.progress("")).toMatchObject({ phase: "ingesting", todo: 63, total: 63, done: 0, current: c!.files[0] });
    c!.say(c!.files[0]!);
    expect(cli.progress("")).toMatchObject({ done: 1, current: c!.files[1] });
    // Half a line is no line yet.
    const second = lineFor(c!.files[1]!);
    c!.raw(second.slice(0, 30));
    expect(cli.progress("")).toMatchObject({ done: 1 });
    c!.raw(second.slice(30));
    expect(cli.progress("")).toMatchObject({ done: 2 });
    c!.refuse(c!.files[2]!);
    expect(cli.progress("")).toMatchObject({ done: 3, current: c!.files[3] });
    for (const f of c!.files.slice(3)) c!.say(f);
    (c as { ended?: boolean }).ended = true;
    c!.end();
    await all();
    expect(await run).toMatchObject({ stored: 62 });
  });

  it("does what is new or changed first, and only then checks the rest", async () => {
    const { cli, runs, all, edit } = await streaming();
    const first = cli.ingestBundle("");
    await all();
    await first;
    runs.length = 0;
    await edit("m41.md", "Changed.");
    await edit("m07.md", "Changed.");
    const again = cli.ingestBundle("");
    await settle();
    expect(runs[0]!.files.sort()).toEqual(["m07.md", "m41.md"]);
    expect(cli.progress("")).toMatchObject({ todo: 2, total: 63 });
    await all();
    await again;
    expect(runs.slice(1).flatMap((r) => r.files)).toHaveLength(61);
  });

  it("remembers each batch as it ends, so that what was cut short is not done again", async () => {
    const { cli, runs, disk } = await streaming();
    void cli.ingestBundle("");
    await settle();
    for (const f of runs[0]!.files) runs[0]!.say(f);
    runs[0]!.end();
    await settle();
    // Obsidian quits here: the second batch never ends.
    expect(runs).toHaveLength(2);
    expect(Object.keys((JSON.parse(disk.get(".mif/ingest-ledger.json")!) as { entries: object }).entries)).toHaveLength(40);
  });

  it("stops when asked, keeps what was done, and calls nothing failed that was not reached", async () => {
    const { cli, runs } = await streaming();
    const run = cli.ingestBundle("");
    await settle();
    for (const f of runs[0]!.files.slice(0, 5)) runs[0]!.say(f);
    cli.stopIngest("");
    expect(runs[0]!.killed).toBe(true);
    const r = await run;
    expect(r).toMatchObject({ stored: 5, failed: [], stopped: true });
    expect(runs).toHaveLength(1);
    expect(cli.refusals("")).toEqual([]);
    expect((await cli.coverage("")).rows.filter((x) => x.state === "current")).toHaveLength(5);
    expect(cli.progress("")).toBeUndefined();
  });

  it("reports a mif-cli that dies by itself as a failure, not as a stop", async () => {
    const { cli, runs } = await streaming();
    const run = cli.ingestBundle("");
    await settle();
    runs[0]!.say(runs[0]!.files[0]!);
    (runs[0] as unknown as { killed: boolean }).killed = true;
    (cli as unknown as { running: Map<string, { child: { kill(): void } }> }).running.get("")!.child.kill();
    const r = await run;
    expect(r.stopped).toBeUndefined();
    expect(r.stored).toBe(1);
    expect(r.failed.length).toBe(39);
    expect(cli.refusals("")).toEqual([]);
  });

  it("runs one ingest of a bundle at a time", async () => {
    const { cli, runs, all } = await streaming();
    const a = cli.ingestBundle("", undefined, { background: true });
    const b = cli.ingestBundle("");
    await settle();
    expect(runs).toHaveLength(1);
    expect(cli.progress("")).toMatchObject({ background: true });
    await all();
    await all();
    await Promise.all([a, b]);
    expect(runs.slice(0, 2).flatMap((r) => r.files)).toHaveLength(63);
  });

  it("puts it in words", () => {
    const p = { root: "", background: false, phase: "ingesting" as const, todo: 532, done: 100, total: 1306, seen: 100, stored: 98, failed: 2, current: "a.md", since: 39_000, started: 0, stopping: false };
    expect(ingestText(p, 40_000)).toEqual({ title: "Ingesting 100 of 532", detail: "40 s so far · about 2 min 53 s left · 2 refused · now: a.md", fraction: 100 / 532 });
    expect(ingestText(p, 52_000).detail).toContain("now: a.md (13 s)");
    // No guess before there is something to go by.
    expect(ingestText({ ...p, done: 1 }, 4000).detail).not.toContain("left");
    expect(ingestText({ ...p, phase: "waiting", done: 0, total: 0 }, 2000)).toMatchObject({ title: "Getting ready", detail: "Finding what changed · 2 s" });
    expect(ingestText({ ...p, phase: "waiting", done: 0 }, 61_000)).toMatchObject({ title: "Waiting for mif-cli", detail: expect.stringContaining("1 min 1 s") });
    expect(ingestText({ ...p, phase: "checking" }, 1).title).toBe("Checking the rest");
    expect(ingestText({ ...p, stopping: true }, 1).title).toBe("Stopping…");
  });

  it("is shown in the coverage panel, by whoever it was started, and survives the lists being drawn again", async () => {
    installDom();
    const { cli, manager, v, runs, all } = await streaming();
    (v.app as Record<string, unknown>).workspace = { on: () => ({}), getActiveFile: () => null, iterateAllLeaves: () => {} };
    const view = new CoverageView({ app: v.app } as never, { manager, cli, editRelationship: () => {} } as never) as unknown as { open(): Promise<void>; render(): Promise<void>; contentEl: HTMLElement };
    await view.open();
    const el = view.contentEl;
    expect(el.textContent).toContain("Ingest new and changed");
    const run = cli.ingestBundle("", undefined, { background: true });
    await settle();
    runs[0]!.say(runs[0]!.files[0]!);
    expect(el.textContent).toContain("Ingesting 1 of 63 (in the background)");
    const stop = el.querySelector(".mif-ingest button") as HTMLButtonElement;
    const bar = el.querySelector("progress")!;
    expect(Number(bar.getAttribute("value"))).toBeCloseTo(1 / 63);
    // A note changes, and the lists are drawn again: the same card goes on.
    await view.render();
    runs[0]!.say(runs[0]!.files[1]!);
    expect(el.textContent).toContain("Ingesting 2 of 63");
    expect(el.querySelector(".mif-ingest button")).toBe(stop);
    expect(el.querySelectorAll(".mif-rel-row")).toHaveLength(63);
    stop.click();
    expect(el.textContent).toContain("Stopping…");
    await run;
    await all();
    await settle();
    expect(el.querySelector(".mif-ingest")).toBeNull();
    expect(el.textContent).toContain("Ingest new and changed");
  });
});

describe("races between edits and ingestion", () => {
  beforeEach(() => void (notices.length = 0));
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const gate = () => {
    let open!: () => void;
    const closed = new Promise<void>((r) => (open = r));
    return { closed, open };
  };
  const state = async (cli: MifCli, path: string) => (await cli.coverage("")).rows.find((r) => r.path === path)!.state;

  it("a note edited while mif-cli runs still reads as changed, and is ingested again", async () => {
    const g = gate();
    let held = false;
    const { cli, file, calls, edit } = await bridge(storing, { writeEmbeddingReference: false }, {}, (a) => {
      if (a[0] !== "ingest" || held) return undefined;
      held = true;
      return g.closed;
    });
    cli.scheduleIngest(file("uncited.md"), 10);
    await wait(40);
    expect(calls.filter((c) => c[0] === "ingest")).toHaveLength(1);
    // mif-cli has read the note and is still embedding it when the note changes.
    await edit("uncited.md", "Written while mif-cli was running.");
    cli.scheduleIngest(file("uncited.md"), 10);
    await wait(40);
    // No second mif-cli for the same note while the first runs.
    expect(calls.filter((c) => c[0] === "ingest")).toHaveLength(1);
    g.open();
    await wait(5);
    // The ledger holds what was embedded, not what the note says now.
    expect(await state(cli, "uncited.md")).toBe("changed");
    await wait(80);
    expect(calls.filter((c) => c[0] === "ingest")).toHaveLength(2);
    expect(await state(cli, "uncited.md")).toBe("current");
  });

  it("a manual ingest records the content it started with", async () => {
    const g = gate();
    const { cli, file, edit } = await bridge(storing, { writeEmbeddingReference: false }, {}, (a) => (a[0] === "ingest" ? g.closed : undefined));
    const running = cli.ingest(file("cited.md"));
    await wait(10);
    await edit("cited.md", "Added during the ingest.");
    g.open();
    await running;
    expect(await state(cli, "cited.md")).toBe("changed");
  });

  it("runs one mif-cli at a time against a store, in the order asked", async () => {
    const g = gate();
    let held = false;
    const { cli, file, calls, finished } = await bridge((a) => (a[0] === "search" ? { code: 0, stdout: REAL.search } : storing(a)), { writeEmbeddingReference: false }, {}, (a) => {
      if (a[0] !== "ingest" || held) return undefined;
      held = true;
      return g.closed;
    });
    const first = cli.ingest(file("cited.md"));
    const second = cli.ingest(file("uncited.md"));
    const search = cli.search("", "rotate keys");
    await wait(20);
    // The first ingest is running; nothing else has been started.
    expect(calls.map((c) => c[0])).toEqual(["ingest"]);
    g.open();
    await Promise.all([first, second, search]);
    expect(finished.filter((c) => c[0] !== "find-similar").map((c) => `${c[0]} ${c[1]}`)).toEqual(["ingest cited.md", "ingest uncited.md", "search rotate keys"]);
  });

  it("a failed command does not block the ones queued behind it", async () => {
    const { cli, file } = await bridge((a) => (a[1] === "cited.md" ? { code: 2, stderr: '{"title":"Document failed schema validation","status":422}' } : storing(a)), { writeEmbeddingReference: false });
    const [bad, good] = await Promise.all([cli.ingest(file("cited.md")), cli.ingest(file("uncited.md"))]);
    expect(bad).toMatchObject({ status: 422 });
    expect(good).toMatchObject({ stored: true });
  });

  it("waits for an open editor to save before a background ingest reads the file", async () => {
    const { v, cli, file, calls, text } = await bridge(storing);
    const { MarkdownView } = await import("./support/obsidian-stub");
    const ws = v.app.workspace as { views: unknown[] };
    // An editor holds text that is not on disk yet.
    ws.views = [new MarkdownView(v.files.get("cited.md") as never, "unsaved text")];
    cli.scheduleIngest(file("cited.md"), 10);
    await wait(60);
    expect(calls).toEqual([]);
    // Saved: the editor and the disk agree.
    ws.views = [new MarkdownView(v.files.get("cited.md") as never, await text("cited.md"))];
    await wait(60);
    expect(calls.filter((c) => c[0] === "ingest")).toHaveLength(1);
  });

  it("writes the embedding reference only once the note is no longer being edited", async () => {
    const { v, manager, cli, file, text } = await bridge(storing);
    const { MarkdownView } = await import("./support/obsidian-stub");
    const ws = v.app.workspace as { views: unknown[]; active: unknown };
    const before = await text("cited.md");
    ws.active = new MarkdownView(v.files.get("cited.md") as never, before);
    ws.views = [ws.active];
    expect(await cli.ingest(file("cited.md"))).toMatchObject({ stored: true });
    // The note is the active editor: nothing is written into it.
    expect(await text("cited.md")).toBe(before);
    await manager.flushPendingStamps();
    expect(await text("cited.md")).toBe(before);
    // You moved to another note.
    ws.active = null;
    ws.views = [];
    await manager.flushPendingStamps();
    expect(await text("cited.md")).toContain("vectorUri: urn:mif:vector:c0000000-0000-4000-8000-000000000001");
  });

  it("catches up an existing store without writing notes, and starts none", async () => {
    const { cli, calls, text, disk } = await bridge(storing);
    const before = await text("cited.md");
    await cli.reconcile();
    const ingests = calls.filter((c) => c[0] === "ingest");
    expect(ingests).toHaveLength(1);
    expect(ingests[0]!.at(-1)).toBe("--changed-only");
    expect(await text("cited.md")).toBe(before);
    expect(await state(cli, "long.md")).toBe("current");
    calls.length = 0;
    disk.delete(".mif/vectors.db");
    await cli.reconcile();
    expect(calls).toEqual([]);
  });

  it("lists the notes mif-cli refused until they are ingested", async () => {
    let fixed = false;
    const { cli, file } = await bridge((a) => (a[0] === "ingest" && !fixed ? { code: 2, stderr: '{"title":"Document failed schema validation","status":422}' } : storing(a)), { writeEmbeddingReference: false });
    await cli.ingest(file("cited.md"), { background: true });
    expect(cli.refusals("")).toEqual([{ path: "cited.md", problem: expect.objectContaining({ status: 422 }) }]);
    fixed = true;
    await cli.ingest(file("cited.md"), { background: true });
    expect(cli.refusals("")).toEqual([]);
  });
});

describe("prune and the gap report", () => {
  it("lists what a prune would remove without removing it, then prunes and forgets it", async () => {
    const { cli, calls, disk } = await bridge((a) => ({ code: 0, stdout: a.includes("--dry-run") ? REAL.pruneDry : REAL.pruned }), { excludedFolders: ["_spike", "notes/archive"] });
    disk.set(".mif/ingest-ledger.json", JSON.stringify({ version: 1, entries: { "c0000000-0000-4000-8000-0000000000ff": { path: "gone.md", hash: "h", at: "t" } } }));
    expect(await cli.prunable("")).toEqual(["urn:mif:c0000000-0000-4000-8000-0000000000ff"]);
    expect(calls[0]).toEqual(["prune", "--root", "", "--db-path", ".mif/vectors.db", "--ignore", "_spike", "--ignore", "notes/archive/**", "--dry-run"]);
    expect(await cli.prune("")).toHaveLength(1);
    expect(calls[1]).not.toContain("--dry-run");
    expect(JSON.parse(disk.get(".mif/ingest-ledger.json")!).entries).toEqual({});
  });

  it("finds similar pairs with no relationship and related pairs that are unalike", async () => {
    // In the fixtures cited.md relates to uncited.md, and long.md to cited.md; uncited and long are unrelated.
    const row: Record<string, string> = {
      [ID.cited]: `0.9000  ${urn("uncited")}\n0.0400  ${urn("long")}\n`,
      [ID.uncited]: `0.9000  ${urn("cited")}\n0.7000  ${urn("long")}\n`,
      [ID.long]: `0.0400  ${urn("cited")}\n0.7000  ${urn("uncited")}\n`,
    };
    const { cli, calls } = await bridge((a) => (a[0] === "corpus-stats" ? { code: 0, stdout: REAL.stats } : { code: 0, stdout: row[a[1]!.slice("urn:mif:".length)] ?? "" }));
    const r = await cli.gaps("");
    expect(r).toMatchObject({
      compared: 3,
      unlinked: [{ aPath: "uncited.md", bPath: "long.md", cosine: 0.7 }],
      mislinks: [{ aPath: "cited.md", bPath: "long.md", cosine: 0.04 }],
    });
    expect(calls.filter((c) => c[0] === "find-similar")).toHaveLength(3);
    expect(calls.find((c) => c[0] === "find-similar")!.slice(-2)).toEqual(["--limit", "4"]);
  });

  it("takes its thresholds from the bundle's configuration file when that sets them", async () => {
    const row: Record<string, string> = {
      [ID.cited]: `0.9000  ${urn("uncited")}\n0.0400  ${urn("long")}\n`,
      [ID.uncited]: `0.9000  ${urn("cited")}\n0.7000  ${urn("long")}\n`,
      [ID.long]: `0.0400  ${urn("cited")}\n0.7000  ${urn("uncited")}\n`,
    };
    // This device would report both pairs; the vault file asks for more before a pair is similar, and less before one is a mislink.
    const b = await bridge((a) => (a[0] === "corpus-stats" ? { code: 0, stdout: REAL.stats } : { code: 0, stdout: row[a[1]!.slice("urn:mif:".length)] ?? "" }), { similarThreshold: 0.5, mislinkThreshold: 0.3 });
    expect(await b.cli.gaps("")).toMatchObject({ unlinked: [{ cosine: 0.7 }], mislinks: [{ cosine: 0.04 }] });
    b.disk.set(".mif/config.yaml", "obsidian_mif:\n  retrieval:\n    similarThreshold: 0.8\n    mislinkThreshold: 0.01\n");
    await b.manager.reloadBundleFiles();
    expect(await b.cli.gaps("")).toMatchObject({ compared: 3, unlinked: [], mislinks: [] });
  });

  it("leaves out concepts that were never ingested", async () => {
    const { cli } = await bridge((a) => (a[0] === "corpus-stats" ? { code: 0, stdout: REAL.stats } : { code: 3, stderr: REAL.notFound }));
    expect(await cli.gaps("")).toMatchObject({ compared: 0, unlinked: [], mislinks: [] });
  });
});

describe("panels", () => {
  installDom();
  type Viewish = { open(): Promise<void>; contentEl: HTMLElement };
  const make = (View: unknown, app: unknown, host: unknown) => new (View as new (l: unknown, h: unknown) => Viewish)({ app }, host);
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const activate = (v: { app: unknown; files: Map<string, unknown> }, path?: string) => {
    (v.app as Record<string, unknown>).workspace = { on: () => ({}), getActiveFile: () => (path ? v.files.get(path) : null), iterateAllLeaves: () => {} };
  };

  it("Related panel lists semantic neighbours and offers to relate the ones that are not", async () => {
    // Asked about long.md: cited.md (already related) and uncited.md (not).
    const { v, manager, cli } = await bridge(() => ({ code: 0, stdout: `0.8100  ${urn("cited")}\n0.6000  ${urn("uncited")}\n` }));
    activate(v, "long.md");
    const asked: Array<string | undefined> = [];
    const view = make(RelatedView, v.app, { manager, cli, editRelationship: (_f: unknown, _i: unknown, target?: string) => asked.push(target) });
    await view.open();
    await settle();
    await settle();
    const text = view.contentEl.textContent ?? "";
    expect(text).toContain("Semantically related");
    expect(text).toMatch(/0\.81Cited factrelated/);
    const add = [...view.contentEl.querySelectorAll("a")].filter((a) => a.textContent === "Add as relationship");
    expect(add).toHaveLength(1);
    add[0]!.click();
    expect(asked).toEqual(["uncited.md"]);
  });

  it("Coverage panel lists notes that were never ingested or changed since", async () => {
    const { v, manager, cli, file } = await bridge(storing, { writeEmbeddingReference: false });
    await cli.ingest(file("cited.md"));
    activate(v);
    const view = make(CoverageView, v.app, { manager, cli, editRelationship: () => {} });
    await view.open();
    const text = view.contentEl.textContent ?? "";
    expect(text).toContain("1 up to date · 0 changed since ingest · 2 never ingested");
    expect(text).toContain("Never ingested (2)");
    expect(text).toContain("long.md");
  });

  it("Gap panel compares on request and offers to relate a similar pair", async () => {
    const row: Record<string, string> = { [ID.cited]: "", [ID.uncited]: `0.9000  ${urn("long")}\n`, [ID.long]: `0.9000  ${urn("uncited")}\n` };
    const { v, manager, cli } = await bridge((a) => (a[0] === "corpus-stats" ? { code: 0, stdout: REAL.stats } : { code: 0, stdout: row[a[1]!.slice("urn:mif:".length)] ?? "" }));
    activate(v);
    const asked: Array<[string, string | undefined]> = [];
    const view = make(GapsView, v.app, { manager, cli, editRelationship: (f: { path: string }, _i: unknown, target?: string) => asked.push([f.path, target]) });
    await view.open();
    ([...view.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Compare") as HTMLButtonElement).click();
    for (let i = 0; i < 20; i++) await settle();
    expect(view.contentEl.textContent).toContain("Similar, not related (1)");
    [...view.contentEl.querySelectorAll("a")].find((a) => a.textContent === "Add relationship")!.click();
    expect(asked).toEqual([["uncited.md", "long.md"]]);
  });

  /** A panel holding a report of `n` pairs each way, without running mif-cli. */
  async function gapsPanel(n: number) {
    const { v, manager, cli } = await bridge(() => ({ code: 0, stdout: "" }));
    activate(v);
    const pair = (cosine: number) => Array.from({ length: n }, (_, i) => ({ a: ID.uncited, b: ID.long, aPath: "uncited.md", bPath: "long.md", cosine: cosine - i / 1e6 }));
    cli.gaps = async () => ({ unlinked: pair(0.9), mislinks: pair(0.1), compared: 3 });
    const view = make(GapsView, v.app, { manager, cli, editRelationship: () => {} });
    await view.open();
    const button = (text: string) => [...view.contentEl.querySelectorAll("button")].filter((b) => b.textContent!.startsWith(text)) as HTMLButtonElement[];
    const rows = () => view.contentEl.querySelectorAll(".mif-gap-row").length;
    const compare = async () => {
      button("Compare")[0]!.click();
      for (let i = 0; i < 20; i++) await settle();
    };
    await compare();
    return { view, button, rows, compare };
  }

  it("Gap panel draws a page of each list and counts the rest, however long the report", async () => {
    const { view, button, rows } = await gapsPanel(150_000);
    expect(rows()).toBe(200);
    expect(view.contentEl.textContent).toContain("Similar, not related (150000)");
    expect(button("Show").map((b) => b.textContent)).toEqual(["Show 100 more (149900 not shown)", "Show 100 more (149900 not shown)"]);
  });

  it("Gap panel shows the next page in place, and no button once all are shown", async () => {
    const { view, button, rows, compare } = await gapsPanel(250);
    button("Show")[0]!.click();
    expect(rows()).toBe(300);
    expect(button("Show").map((b) => b.textContent)).toEqual(["Show 50 more (50 not shown)", "Show 100 more (150 not shown)"]);
    button("Show")[0]!.click();
    expect(rows()).toBe(350);
    expect(button("Show")).toHaveLength(1);
    const order = [...view.contentEl.querySelectorAll("h5, .mif-gap-row")];
    expect(order.findIndex((e) => e.textContent!.startsWith("Related, not similar"))).toBe(251);
    await compare();
    expect(rows()).toBe(200);
  });

  it("Gap panel has no button when a list fits on a page", async () => {
    const { button, rows } = await gapsPanel(100);
    expect(rows()).toBe(200);
    expect(button("Show")).toEqual([]);
  });

  it("Gap panel filters by threshold, and selects and decides a hundred at a time", async () => {
    const { view, rows } = await gapsPanel(250);
    const disk = new Map<string, string>();
    Object.assign((view as unknown as { app: { vault: { adapter: object } } }).app.vault.adapter, { exists: async (p: string) => disk.has(p), read: async (p: string) => disk.get(p), write: async (p: string, t: string) => void disk.set(p, t) });
    const list = () => view.contentEl.querySelector(".mif-gap-section")!;
    const at = list().querySelector('input[type="number"]') as HTMLInputElement;
    at.value = "0.8999";
    at.dispatchEvent(new Event("input"));
    // Compared to four decimals, as the threshold is given.
    expect(list().textContent).toContain("151 pairs match.");
    const all = list().querySelector('input[aria-label="Select the first 100"]') as HTMLInputElement;
    const button = (t: string) => [...list().querySelectorAll("button")].find((b) => b.textContent === t) as HTMLButtonElement;
    expect(button("Not related").disabled).toBe(true);
    all.checked = true;
    all.dispatchEvent(new Event("change"));
    expect(list().textContent).toContain("selected");
    expect(button("Not related").disabled).toBe(false);
    expect(rows()).toBeGreaterThan(100);
    // Every stub pair is the same two notes, so one decision covers them all.
    // Several at once are asked about first, and nothing is decided until then.
    const asked = vi.spyOn(ConfirmModal.prototype, "open").mockImplementation(() => {});
    button("Not related").click();
    expect(asked).toHaveBeenCalledTimes(1);
    expect(disk.has(".mif/gap-decisions.json")).toBe(false);
    await (asked.mock.contexts[0] as unknown as { onConfirm(): Promise<void> }).onConfirm();
    asked.mockRestore();
    for (let i = 0; i < 20; i++) await settle();
    expect(JSON.parse(disk.get(".mif/gap-decisions.json")!).pairs).toHaveProperty([`${ID.uncited}|${ID.long}`]);
    expect(list().textContent).toContain("None match.");
    const undo = [...view.contentEl.querySelectorAll("button")].find((b) => b.textContent!.startsWith("Undo"))!;
    expect(undo.textContent).toBe("Undo: 1 decision");
    undo.click();
    for (let i = 0; i < 20; i++) await settle();
    expect(list().textContent).toContain("151 pairs match.");
  });

  it("Gap panel has the number typed for Add to all past the limit, and only then", async () => {
    const { view } = await gapsPanel(1);
    const v = view as unknown as { confirm(...a: unknown[]): void; host: { manager: { mustTypeCount(n: number): boolean } } };
    const plan = (n: number) => new Map([["a.md", Array.from({ length: n }, () => ({ op: "add", type: "relates-to", target: "/b.md" }))]]);
    const asked = vi.spyOn(ConfirmModal.prototype, "open").mockImplementation(() => {});
    const count = (n: number, everything: boolean) => {
      v.confirm("Add", plan(n), "unlinked", [], "added", [], everything);
      return (asked.mock.contexts.at(-1) as unknown as { count?: number }).count;
    };
    expect([count(1000, true), count(1001, true), count(1001, false)]).toEqual([undefined, 1001, undefined]);
    asked.mockRestore();
    const m = new ConfirmModal({} as never, "t", [], "Add", async () => {}, 1001);
    const p = m as unknown as { ready(): boolean };
    m.onOpen();
    const input = m.contentEl.querySelector("input")!;
    const type = (s: string) => {
      input.value = s;
      input.dispatchEvent(new Event("input"));
      return p.ready();
    };
    expect([p.ready(), type("100"), type("1001x"), type("1001"), type("1,001"), type("")]).toEqual([false, false, false, true, true, false]);
    expect((new ConfirmModal({} as never, "t", [], "Add", async () => {}) as unknown as { ready(): boolean }).ready()).toBe(true);
  });

  it("Gap panel offers to add to every pair at or above the threshold, but never one marked not related", async () => {
    const { view } = await gapsPanel(250);
    const v = view as unknown as { chooseAdd(rows: unknown[], at?: number): void; decisions: Map<string, unknown>; acts: { decisions(): Promise<unknown> }; report: { unlinked: Array<{ a: string; b: string }> }; lists: { unlinked: { selected: Set<string> } } };
    // Give every pair its own key; the notes behind them do not matter here.
    v.report.unlinked.forEach((r, i) => Object.assign(r, { a: `a${String(i).padStart(3, "0")}`, b: "b" }));
    const section = () => view.contentEl.querySelector(".mif-gap-section")!;
    const button = () => [...section().querySelectorAll("button")].find((b) => b.textContent!.startsWith("Add to all")) as HTMLButtonElement;
    const set = (value: string) => {
      const at = section().querySelector('input[type="number"]') as HTMLInputElement;
      at.value = value;
      at.dispatchEvent(new Event("input"));
    };
    expect([button().disabled, button().title]).toEqual([true, "Give a threshold first."]);
    set("0.95");
    expect(button().disabled).toBe(true);
    const asked = vi.spyOn(v, "chooseAdd").mockImplementation(() => {});
    const held = new Map([["a000|b", { decision: "not-related", at: "t", by: "user" }]]);
    vi.spyOn(v.acts, "decisions").mockImplementation(async () => held);
    set("0.9");
    expect(button().textContent).toBe("Add to all 250 at or above 0.9…");
    button().click();
    await vi.waitFor(() => expect(asked).toHaveBeenCalledTimes(1));
    // Far past the hundred a selection holds, nothing selected, and without the one decided since the list was drawn.
    expect(asked.mock.calls[0]![0]).toHaveLength(249);
    expect(asked.mock.calls[0]![1]).toBe(0.9);
    expect(v.lists.unlinked.selected.size).toBe(0);
    // Shown or not, a decided pair is not counted.
    const show = [...view.contentEl.querySelectorAll("label")].find((l) => l.textContent === "Show decided pairs")!.querySelector("input")!;
    show.checked = true;
    show.onchange!(new Event("change") as never);
    expect(button().textContent).toBe("Add to all 249 at or above 0.9…");
    expect([...view.contentEl.querySelectorAll(".mif-gap-section")][1]!.textContent).not.toContain("Add to all");
    // Decisions that cannot be read stop it.
    vi.spyOn(v.acts, "decisions").mockRejectedValue(new Error("unreadable"));
    button().click();
    await settle();
    await settle();
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("Gap panel says the nearest score when the threshold leaves nothing", async () => {
    const { view } = await gapsPanel(5);
    const section = (i: number) => view.contentEl.querySelectorAll(".mif-gap-section")[i]!;
    const set = (i: number, value: string) => {
      const at = section(i).querySelector('input[type="number"]') as HTMLInputElement;
      at.value = value;
      at.dispatchEvent(new Event("input"));
      return section(i).textContent;
    };
    expect(set(0, "1.0")).toContain("None match. The highest score of the 5 other pairs is 0.9.");
    expect(set(0, "0.9")).not.toContain("None match");
    expect(set(1, "0.05")).toContain("None match. The lowest score of the 5 other pairs is 0.099996.");
    const query = section(0).querySelector('input[aria-label="Title or path"]') as HTMLInputElement;
    query.value = "no such title";
    query.dispatchEvent(new Event("input"));
    expect(section(0).textContent).toMatch(/None match\.$/);
  });

  it("Gap panel opened before the bundles load draws again when they have, and leaves a drawn report alone", async () => {
    const { v, manager, cli } = await bridge(() => ({ code: 0, stdout: "" }));
    activate(v);
    const rootFor = vi.spyOn(manager, "rootFor").mockReturnValue(null);
    const roots = vi.spyOn(manager, "bundleRoots").mockReturnValue([]);
    const view = make(GapsView, v.app, { manager, cli, editRelationship: () => {} });
    await view.open();
    expect(view.contentEl.textContent).toContain("No MIF bundle.");
    manager.trigger("changed");
    expect(view.contentEl.textContent).toContain("No MIF bundle.");
    rootFor.mockRestore();
    roots.mockRestore();
    manager.trigger("changed");
    expect(view.contentEl.textContent).not.toContain("No MIF bundle.");
    const compare = () => [...view.contentEl.querySelectorAll("button")].find((b) => b.textContent === "Compare");
    const button = compare();
    expect(button?.textContent).toBe("Compare");
    manager.trigger("changed");
    expect(compare()).toBe(button);
  });
});
