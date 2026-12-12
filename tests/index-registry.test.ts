// The index registry: which embedding model built a bundle's vector index,
// refusing a query a different model would answer, a second index beside
// the first when the model changes, the one rule for the `embedding` block,
// and verification by counts and digest. Against a fake mif-cli and
// invented notes.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { BINARY_FILE, bundleIngestText, indexStatusLines, MifCli } from "../src/cliBridge";
import {
  blockCleanLines, conceptHash, DEFAULT_STORE, embeddingBlockState, embeddingReference, emptyRegistry, ledgerDigest, ledgerNameFor, modelMismatch, modelSlug, modelText, parseMarkdown,
  parseRegistry, parseStats, recordedModel, sameModel, serializeRegistry, snapshot, storeNameFor, updatedRecord, validStoreName, verificationLines,
  type EmbeddingInfo, type IndexRegistry, type IndexVerification, type Ledger,
} from "../src/engine";
import { MifManager } from "../src/manager";
import { DEFAULT_SETTINGS, type MifSettings } from "../src/settings";
import { MarkdownView, memoryApp, notices } from "./support/obsidian-stub";

const MINI: EmbeddingInfo = { model: "example/mini-embed", modelVersion: "aaaa1111bbbb2222", dimensions: 384, normalized: true };
const LARGE: EmbeddingInfo = { model: "example/large-embed", modelVersion: "cccc3333dddd4444", dimensions: 768, normalized: true };
const LARGE_STORE = "vectors.example-large-embed.db";

const ID = { widget: "a0000000-0000-4000-8000-000000000001", gadget: "a0000000-0000-4000-8000-000000000002", sprocket: "a0000000-0000-4000-8000-000000000003" };
const note = (id: string, title: string, body: string) => `---\nid: ${id}\ntype: semantic\ncreated: 2026-01-05T10:00:00Z\ntitle: ${title}\n---\n\n# ${title}\n\n${body}\n`;
const NOTES = {
  "widget.md": note(ID.widget, "Widget policy", "Widgets are counted every Tuesday."),
  "gadget.md": note(ID.gadget, "Gadget policy", "Gadgets are stored in the blue shed."),
  "sprocket.md": note(ID.sprocket, "Sprocket policy", "Sprockets are oiled each spring."),
};
const idOf = (file: string) => ID[file.replace(/^.*\//, "").replace(".md", "") as keyof typeof ID] ?? "00000000-0000-4000-8000-000000000000";

type Answer = { code: number; stdout?: string; stderr?: string };

/**
 * A vault of three invented concepts and a fake mif-cli that embeds with
 * `model.info`. Its `ingest` stores every file it is given, or reports it
 * unchanged under `--changed-only` when that store already holds the file's
 * text; `corpus-stats` counts what the store holds.
 */
async function rig(opts: { notes?: Record<string, string>; disk?: Record<string, string>; settings?: Partial<MifSettings>; store?: boolean; answer?: (args: string[]) => Answer | undefined } = {}) {
  const v = memoryApp(opts.notes ?? NOTES);
  const disk = new Map<string, string>(Object.entries({ ...(opts.store === false ? {} : { ".mif/vectors.db": "db" }), ...(opts.disk ?? {}) }));
  const writes: string[] = [];
  const dirs = () => new Set([...disk.keys()].flatMap((f) => f.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"))));
  Object.assign(v.app.vault.adapter, {
    exists: async (p: string) => disk.has(p) || dirs().has(p) || p === ".mif",
    read: async (p: string) => disk.get(p) ?? "",
    write: async (p: string, d: string) => {
      writes.push(p);
      disk.set(p, d);
    },
    mkdir: async () => {},
    remove: async (p: string) => {
      disk.delete(p);
      stores.delete(p);
    },
  });
  /** What each store holds: file → the text it was stored with. */
  const stores = new Map<string, Map<string, string>>();
  const live = { ...DEFAULT_SETTINGS, mifCliPath: "/bin/mif-cli", ...(opts.settings ?? {}) };
  const manager = new MifManager(v.app as never, () => live);
  await manager.loadBundles();
  await manager.scanAll();
  manager.rebuildIndexes();
  /** The mif-cli installed: installing another changes `stamp`, as replacing the file changes its size and time. */
  const model = { info: MINI, version: "0.13.0", stamp: "1" };
  const install = (info: EmbeddingInfo, version: string) => Object.assign(model, { info, version, stamp: String(Number(model.stamp) + 1) });
  const calls: string[][] = [];
  const exec = (_file: string, args: string[], _o: unknown, cb: (e: (Error & { code?: number }) | null, out: string, err: string) => void) => {
    const a = args.slice(2);
    if (a[0] === "--version") return cb(null, `mif-cli ${model.version}\n`, "");
    calls.push(a);
    const custom = opts.answer?.(a);
    if (custom) return cb(custom.code ? Object.assign(new Error("exit"), { code: custom.code }) : null, custom.stdout ?? "", custom.stderr ?? "");
    const db = a[a.indexOf("--db-path") + 1]!;
    if (a[0] === "ingest") {
      const held = stores.get(db) ?? new Map<string, string>();
      stores.set(db, held);
      // The real mif-cli creates the store file; the plugin only finds it there afterwards.
      disk.set(db, "db");
      const files = a.slice(1, a.indexOf("--db-path"));
      const out = files.map((f) => {
        const text = v.texts.get(f) ?? disk.get(f) ?? "";
        const where = `(id=urn:mif:${idOf(f)}, db=/v/${db})`;
        if (a.includes("--changed-only") && held.get(f) === text) return `${f}: unchanged stored=false ${where}\n`;
        held.set(f, text);
        const m = model.info;
        return `${f}: lint=ok validate=ok roundtrip=lossless embedding_dim=${m.dimensions} passages=2 model=${m.model} model_version=${m.modelVersion} normalized=${m.normalized} stored=true ${where}\n`;
      });
      return cb(null, out.join(""), "");
    }
    if (a[0] === "corpus-stats") {
      const n = stores.get(db)?.size ?? 0;
      return cb(null, `count=${n} dim=${model.info.dimensions} db=/v/${db} passages=${n * 2} documents_without_passages=0 documents_without_text=0\n`, "");
    }
    if (a[0] === "search") return cb(null, JSON.stringify({ matches: [{ id: `urn:mif:${ID.gadget}`, score: 0.03, cosine: 0.7, path: "gadget.md", title: "Gadget policy" }] }), "");
    if (a[0] === "prune") return cb(null, "pruned 0 documents, 3 found under /v\n", "");
    return cb(null, "(no matches)\n", "");
  };
  const cli = new MifCli(v.app as never, manager, () => live, exec as never, () => ({ path: "", home: "/h", windows: false, isExecutable: () => false, stamp: () => model.stamp }));
  cli.pluginVersion = "9.9.9";
  const file = (p: string) => v.files.get(p) as never;
  const text = (p: string) => v.texts.get(p)!;
  const registry = () => (disk.has(".mif/index.json") ? (JSON.parse(disk.get(".mif/index.json")!) as IndexRegistry) : undefined);
  const edit = async (p: string, add: string) => {
    await v.app.vault.process(v.files.get(p) as never, (t: string) => `${t}\n${add}\n`);
    await manager.analyzeFile(v.files.get(p) as never);
    manager.rebuildIndexes();
  };
  const reload = async () => {
    await manager.reloadBundleFiles();
  };
  return { v, manager, cli, calls, disk, writes, stores, model, install, live, file, text, registry, edit, reload };
}

const recorded = (info: EmbeddingInfo, more: Record<string, unknown> = {}, store = DEFAULT_STORE) =>
  JSON.stringify({ version: 1, active: store, indexes: { [store]: { model: info.model, modelVersion: info.modelVersion, dimensions: info.dimensions, normalized: info.normalized, ...more } } });

describe("the registry's shape", () => {
  const reg: IndexRegistry = {
    version: 1,
    active: DEFAULT_STORE,
    indexes: {
      [LARGE_STORE]: { model: LARGE.model, dimensions: 768, normalized: true, builtAt: "2026-03-01T00:00:00.000Z", previous: { store: DEFAULT_STORE, digest: "d1", documents: 3 } },
      [DEFAULT_STORE]: { digest: "d1", documents: 3, passages: 6, model: MINI.model, modelVersion: MINI.modelVersion, dimensions: 384, normalized: true, pluginVersion: "1.0.0", cliVersion: "0.13.0", updatedAt: "2026-02-01T00:00:00.000Z" },
    },
  };

  it("reads back what it writes, with the indexes by name and each record's keys in one order", () => {
    const text = serializeRegistry(reg);
    expect(parseRegistry(text)).toEqual(reg);
    expect(text.endsWith("\n")).toBe(true);
    expect(Object.keys((JSON.parse(text) as IndexRegistry).indexes)).toEqual([DEFAULT_STORE, LARGE_STORE]);
    expect(Object.keys((JSON.parse(text) as IndexRegistry).indexes[DEFAULT_STORE]!)).toEqual(["model", "modelVersion", "dimensions", "normalized", "pluginVersion", "cliVersion", "updatedAt", "documents", "passages", "digest"]);
    expect(serializeRegistry(parseRegistry(text)!)).toBe(text);
  });

  it("is not a registry when it is not JSON, not version 1, or names something that is not a store file", () => {
    expect(parseRegistry("not json")).toBeUndefined();
    expect(parseRegistry("[]")).toBeUndefined();
    expect(parseRegistry(JSON.stringify({ version: 2, active: DEFAULT_STORE, indexes: {} }))).toBeUndefined();
    expect(parseRegistry(JSON.stringify({ version: 1, active: "../notes.md", indexes: {} }))).toBeUndefined();
    expect(parseRegistry(JSON.stringify({ version: 1, active: DEFAULT_STORE, indexes: { "../../other/vectors.db": {} } }))).toBeUndefined();
    expect(parseRegistry(JSON.stringify({ version: 1, active: DEFAULT_STORE }))).toBeUndefined();
  });

  it("drops values of the wrong kind and keeps the rest", () => {
    const got = parseRegistry(JSON.stringify({ version: 1, active: DEFAULT_STORE, indexes: { [DEFAULT_STORE]: { model: 7, dimensions: "384", documents: 3, normalized: "yes", previous: "none", digest: " d " } } }));
    expect(got!.indexes[DEFAULT_STORE]).toEqual({ documents: 3, digest: "d" });
  });

  it("accepts only store file names, never a path", () => {
    for (const ok of ["vectors.db", "vectors.example-mini-embed.db", "vectors.a_b-2.db"]) expect(validStoreName(ok)).toBe(true);
    for (const bad of ["", "vectors", "other.db", "vectors..db", "vectors.A.db", "sub/vectors.db", "vectors.db/..", "vectors.x.db ", 7, null]) expect(validStoreName(bad)).toBe(false);
  });

  it("names a store and its ledger from the model", () => {
    expect(modelSlug("sentence-transformers/all-MiniLM-L6-v2")).toBe("sentence-transformers-all-minilm-l6-v2");
    expect(modelSlug("///")).toBe("model");
    expect(storeNameFor(LARGE, emptyRegistry())).toBe(LARGE_STORE);
    expect(validStoreName(storeNameFor({ ...LARGE, model: "Ünïcode Model/v2 (beta)" }, emptyRegistry()))).toBe(true);
    // An index already built with this model is the one to use.
    expect(storeNameFor(LARGE, reg)).toBe(LARGE_STORE);
    expect(storeNameFor(MINI, reg)).toBe(DEFAULT_STORE);
    // The same model name in another version, or with other dimensions, gets its own file.
    expect(storeNameFor({ ...LARGE, modelVersion: "eeee5555" }, { ...reg, indexes: { ...reg.indexes, [LARGE_STORE]: { ...reg.indexes[LARGE_STORE], modelVersion: "cccc3333" } } })).toBe("vectors.example-large-embed-eeee5555.db");
    expect(storeNameFor({ model: LARGE.model, dimensions: 1024, normalized: true }, reg)).toBe("vectors.example-large-embed-1024.db");
    expect(ledgerNameFor(DEFAULT_STORE)).toBe("ingest-ledger.json");
    expect(ledgerNameFor(LARGE_STORE)).toBe("ingest-ledger.example-large-embed.json");
  });

  it("takes two models as the same by name, dimensions, and version where both state one", () => {
    expect(sameModel(MINI, { ...MINI })).toBe(true);
    expect(sameModel(MINI, { ...MINI, modelVersion: undefined })).toBe(true);
    expect(sameModel(MINI, { ...MINI, modelVersion: "ffff" })).toBe(false);
    expect(sameModel(MINI, { ...MINI, dimensions: 768 })).toBe(false);
    expect(sameModel(MINI, LARGE)).toBe(false);
    expect(recordedModel({})).toBeUndefined();
    expect(recordedModel({ model: MINI.model })).toBeUndefined();
    expect(recordedModel(reg.indexes[DEFAULT_STORE])).toEqual(MINI);
    expect(modelText(undefined)).toBe("not recorded");
    expect(modelText(MINI)).toBe("example/mini-embed (version aaaa1111bbbb, 384 dimensions)");
  });

  it("refuses a query only when something is known to differ, and names both models", () => {
    expect(modelMismatch({ store: DEFAULT_STORE })).toBeUndefined();
    expect(modelMismatch({ store: DEFAULT_STORE, binary: LARGE })).toBeUndefined();
    expect(modelMismatch({ store: DEFAULT_STORE, recorded: MINI })).toBeUndefined();
    expect(modelMismatch({ store: DEFAULT_STORE, recorded: MINI, binary: MINI, expected: MINI.model })).toBeUndefined();
    const differs = modelMismatch({ store: DEFAULT_STORE, recorded: MINI, binary: LARGE })!;
    expect(differs.detail).toContain("example/mini-embed");
    expect(differs.detail).toContain("example/large-embed");
    expect(differs.detail).toContain("Build an index for the current model");
    expect(modelMismatch({ store: DEFAULT_STORE, recorded: MINI, binary: { ...MINI, modelVersion: "other" } })).toBeDefined();
    expect(modelMismatch({ store: DEFAULT_STORE, recorded: MINI, binary: MINI, expected: LARGE.model })!.title).toBe("The index was not built with the expected embedding model");
    expect(modelMismatch({ store: DEFAULT_STORE, binary: MINI, expected: LARGE.model })!.title).toBe("mif-cli does not embed with the expected embedding model");
  });

  it("records a model once, keeps what a build replaces, and leaves a count's time alone", () => {
    const first = updatedRecord(undefined, { now: "t1", pluginVersion: "1.0.0", cliVersion: "0.13.0", model: MINI, digest: "d1" });
    expect(first).toEqual({ model: MINI.model, modelVersion: MINI.modelVersion, dimensions: 384, normalized: true, pluginVersion: "1.0.0", cliVersion: "0.13.0", builtAt: "t1", updatedAt: "t1", digest: "d1" });
    // A store is never given another model.
    expect(updatedRecord(first, { now: "t2", model: LARGE }).model).toBe(MINI.model);
    const counted = updatedRecord(first, { stats: parseStats("count=3 dim=384 passages=7")! });
    expect(counted).toMatchObject({ documents: 3, passages: 7, updatedAt: "t1" });
    const rebuilt = updatedRecord(counted, { now: "t3", digest: "d2", built: true });
    expect(rebuilt).toMatchObject({ model: MINI.model, builtAt: "t3", digest: "d2", previous: { documents: 3, passages: 7, digest: "d1", builtAt: "t1" } });
    expect(rebuilt.documents).toBeUndefined();
    // A new index beside another keeps what that one held.
    expect(updatedRecord(undefined, { now: "t4", model: LARGE, follows: { store: DEFAULT_STORE, digest: "d1" } }).previous).toEqual({ store: DEFAULT_STORE, digest: "d1" });
    expect(snapshot({})).toBeUndefined();
    expect(snapshot(counted, DEFAULT_STORE)).toEqual({ store: DEFAULT_STORE, documents: 3, passages: 7, digest: "d1", builtAt: "t1" });
  });

  it("compares an embedding block with the one the index would write", () => {
    const block = embeddingReference(MINI, ID.widget);
    expect(embeddingBlockState(undefined, block)).toBe("missing");
    expect(embeddingBlockState({ ...block }, block)).toBe("match");
    expect(embeddingBlockState({ ...block, sourceText: "kept by someone" }, block)).toBe("match");
    expect(embeddingBlockState({ ...block, model: LARGE.model }, block)).toBe("differs");
    expect(embeddingBlockState({ ...block, modelVersion: undefined }, block)).toBe("differs");
    expect(embeddingBlockState("text", block)).toBe("differs");
  });

  it("puts a verification in words: the digest matching, and how the counts moved", () => {
    const v: IndexVerification = { store: DEFAULT_STORE, active: true, model: MINI, binary: MINI, pluginVersion: "1.0.0", cliVersion: "0.13.0", documents: 4, passages: 9, concepts: 4, ledger: 4, current: 4, changed: 0, never: 0, orphans: 0, digest: "d1", previous: { documents: 3, passages: 9, digest: "d1" }, digestMatches: true };
    const lines = verificationLines(v);
    expect(lines).toContain("The digest matches: both hold the same concepts with the same content.");
    expect(lines).toContain("Documents: 4 now, 3 before (1 more)");
    expect(lines).toContain("Passages: 9 now, 9 before (no change)");
    const other = verificationLines({ ...v, model: undefined, binary: undefined, documents: 2, previous: { store: LARGE_STORE, digest: "d0", documents: 3 }, digestMatches: false, refusal: "why" });
    expect(other.join("\n")).toContain("Embedding model: not recorded.");
    expect(other.join("\n")).toContain("unknown (it could not be asked)");
    expect(other.join("\n")).toContain(`Compared with the index it follows, ${LARGE_STORE}:`);
    expect(other.join("\n")).toContain("The digest differs from d0");
    expect(other.join("\n")).toContain("Documents: 2 now, 3 before (1 fewer)");
    expect(other.join("\n")).toContain("The store has lost documents the ledger lists");
    expect(other.at(-1)).toBe("Search is refused: why");
    expect(verificationLines({ ...v, previous: undefined, digestMatches: undefined })).toContain("There is no earlier index to compare with.");
  });
});

describe("a store from before the registry", () => {
  it("is adopted as the active index, its model not recorded, and is searched as it always was", async () => {
    const r = await rig();
    const before = new Map(r.disk);
    expect(await r.cli.search("", "blue shed")).toMatchObject([{ path: "gadget.md" }]);
    expect(await r.cli.similar(r.file("widget.md"))).toEqual([]);
    // Nothing was asked of mif-cli about its model, and nothing was written.
    expect(r.calls.map((c) => c[0])).toEqual(["search", "find-similar"]);
    expect(r.calls[0]).toContain(".mif/vectors.db");
    expect(new Map(r.disk)).toEqual(before);
    expect(r.writes).toEqual([]);
    const status = await r.cli.indexStatus("");
    expect(status).toMatchObject({ recorded: false, active: DEFAULT_STORE, indexes: [{ store: DEFAULT_STORE, active: true, exists: true, record: {} }] });
    expect(status.refusal).toBeUndefined();
    expect(status.notes.join(" ")).toContain("is not recorded");
    expect(status.notes.join(" ")).toContain("Record the current model as this index's model");
    expect(r.writes).toEqual([]);
  });

  it("gets its registry at the next ingest; one the user started records the model mif-cli names", async () => {
    const r = await rig();
    expect(await r.cli.ingest(r.file("widget.md"))).toMatchObject({ stored: true });
    const reg = r.registry()!;
    expect(reg.active).toBe(DEFAULT_STORE);
    expect(reg.indexes[DEFAULT_STORE]).toMatchObject({ model: MINI.model, modelVersion: MINI.modelVersion, dimensions: 384, normalized: true, pluginVersion: "9.9.9", cliVersion: "0.13.0" });
    expect(reg.indexes[DEFAULT_STORE]!.updatedAt).toMatch(/^\d{4}-/);
    // The store was there before: nothing says when it was built.
    expect(reg.indexes[DEFAULT_STORE]!.builtAt).toBeUndefined();
    expect(reg.indexes[DEFAULT_STORE]!.digest).toBe(await ledgerDigest(await r.cli.ledger("")));
    // No probe was needed: the ingest itself named the model.
    expect(r.calls.filter((c) => c[0] === "ingest")).toHaveLength(1);
  });

  it("a background ingest writes the registry and does not guess the model of what was there before", async () => {
    const r = await rig();
    expect(await r.cli.ingest(r.file("widget.md"), { background: true })).toMatchObject({ stored: true });
    const reg = r.registry()!;
    expect(reg.indexes[DEFAULT_STORE]!.model).toBeUndefined();
    expect(reg.indexes[DEFAULT_STORE]!.digest).toBeDefined();
    expect((await r.cli.indexStatus("")).notes.join(" ")).toContain("is not recorded");
  });

  it("records the current model only when asked to, and only once", async () => {
    const r = await rig();
    expect(await r.cli.recordCurrentModel("")).toEqual({ store: DEFAULT_STORE, model: MINI });
    expect(r.registry()!.indexes[DEFAULT_STORE]).toMatchObject({ model: MINI.model, dimensions: 384 });
    // It is not an ingest: the index has not been written to.
    expect(r.registry()!.indexes[DEFAULT_STORE]!.updatedAt).toBeUndefined();
    expect(await r.cli.recordCurrentModel("")).toMatchObject({ title: "The model is already recorded" });
    const none = await rig({ store: false });
    expect(await none.cli.recordCurrentModel("")).toMatchObject({ title: "Nothing ingested yet" });
    const expects = await rig({ settings: { embeddingModel: LARGE.model } });
    expect(await expects.cli.recordCurrentModel("")).toMatchObject({ title: "The settings expect another embedding model" });
    expect(expects.registry()).toBeUndefined();
  });

  it("a first ingest of a bundle with no store records the model and when it was built", async () => {
    const r = await rig({ store: false });
    const out = await r.cli.ingestBundle("");
    expect(out).toMatchObject({ stored: 3, store: DEFAULT_STORE, active: true });
    const rec = r.registry()!.indexes[DEFAULT_STORE]!;
    expect(rec).toMatchObject({ model: MINI.model, documents: 3, passages: 6 });
    expect(rec.builtAt).toBeDefined();
    expect(rec.previous).toBeUndefined();
  });
});

describe("the model of the mif-cli in use", () => {
  it("is asked once per binary, through a throwaway store under the bundle's local state, and remembered there", async () => {
    const r = await rig({ disk: { ".mif/index.json": recorded(MINI) } });
    expect(await r.cli.binaryModel("")).toEqual(MINI);
    expect(r.calls).toEqual([["ingest", ".mif/local/model-probe.md", "--db-path", ".mif/local/model-probe.db"]]);
    // The probe's note and store are gone; what it learned stays, out of version control.
    expect([...r.disk.keys()].filter((k) => k.includes("model-probe"))).toEqual([]);
    expect(r.disk.get(".mif/local/.gitignore")).toBe("*\n");
    const cache = JSON.parse(r.disk.get(`.mif/local/${BINARY_FILE}`)!) as { binaries: Record<string, { model: string; cliVersion: string }> };
    expect(cache.binaries["/bin/mif-cli"]).toMatchObject({ model: MINI.model, cliVersion: "0.13.0" });
    expect(await r.cli.binaryModel("")).toEqual(MINI);
    expect(r.calls).toHaveLength(1);
    // The probe note is a document mif-cli accepts: frontmatter with id, type and created, and a body.
    expect(r.writes.filter((w) => w.includes("model-probe"))).toEqual([".mif/local/model-probe.md"]);
  });

  it("is read from the local state by a later session, and asked again when the binary's version changed", async () => {
    const first = await rig({ disk: { ".mif/index.json": recorded(MINI) } });
    await first.cli.binaryModel("");
    const later = await rig({ disk: Object.fromEntries(first.disk) });
    expect(await later.cli.binaryModel("")).toEqual(MINI);
    expect(later.calls).toEqual([]);
    const upgraded = await rig({ disk: Object.fromEntries(first.disk) });
    upgraded.install(LARGE, "0.14.0");
    expect(await upgraded.cli.binaryModel("")).toEqual(LARGE);
    expect(upgraded.calls.map((c) => c[0])).toEqual(["ingest"]);
  });

  it("is unknown, and said to be, when mif-cli cannot be asked; nothing is guessed", async () => {
    const r = await rig({ disk: { ".mif/index.json": recorded(MINI) }, answer: (a) => (a[0] === "ingest" ? { code: 2, stderr: '{"title":"The embedding model could not be loaded","status":500}' } : undefined) });
    expect(await r.cli.binaryModel("")).toBeUndefined();
    expect((await r.cli.indexStatus("")).binary).toBeUndefined();
    // Nothing is known to differ, so a search is not refused.
    expect(await r.cli.search("", "blue shed")).toMatchObject([{ path: "gadget.md" }]);
    // An ingest could mix models into the store, so it is.
    const out = await r.cli.ingest(r.file("widget.md"));
    expect(out).toMatchObject({ title: "The embedding model of mif-cli could not be found out" });
    expect((out as { detail: string }).detail).toContain("could not be loaded");
    expect(r.stores.size).toBe(0);
    const v = (await r.cli.verify("")) as IndexVerification;
    expect(verificationLines(v).join("\n")).toContain("unknown (it could not be asked)");
  });

  it("is asked again when the binary's file is replaced, even at the same version", async () => {
    const r = await rig({ disk: { ".mif/index.json": recorded(MINI) } });
    expect(await r.cli.search("", "blue shed")).toMatchObject([{ path: "gadget.md" }]);
    r.install(LARGE, "0.13.0");
    expect(await r.cli.search("", "blue shed")).toMatchObject({ title: "The index was built with a different embedding model" });
    expect(r.calls.filter((c) => c[1] === ".mif/local/model-probe.md")).toHaveLength(2);
  });

  it("a store is not recorded as holding what mif-cli stored with another model than its own", async () => {
    const r = await rig({ disk: { ".mif/index.json": recorded(MINI) } });
    await r.cli.binaryModel("");
    // The binary changes its model in a way nothing shows beforehand.
    r.model.info = LARGE;
    const one = (await r.cli.ingest(r.file("widget.md"))) as { title: string; detail: string };
    expect(one.title).toBe("mif-cli changed its embedding model during the ingest");
    expect(one.detail).toContain("example/mini-embed");
    expect(one.detail).toContain("example/large-embed");
    expect(await r.cli.ledger("")).toEqual({});
    expect(r.registry()!.indexes[DEFAULT_STORE]).toMatchObject({ model: MINI.model });
    expect(r.registry()!.indexes[DEFAULT_STORE]!.updatedAt).toBeUndefined();
    expect(r.text("widget.md")).toBe(NOTES["widget.md"]);
    // What was learned is kept: the next ingest goes by the model the binary really has.
    expect(await r.cli.ingest(r.file("widget.md"))).toMatchObject({ title: "No index for the current embedding model" });
    const fresh = await rig({ disk: { ".mif/index.json": recorded(MINI) } });
    await fresh.cli.binaryModel("");
    fresh.model.info = LARGE;
    const bundle = await fresh.cli.ingestBundle("");
    // mif-cli did write them: the count says so, the ledger does not take them, and the notice says what happened.
    expect(bundle).toMatchObject({ stored: 3, problem: { title: "mif-cli changed its embedding model during the ingest" } });
    expect(bundleIngestText("", bundle)).toContain("the ingest ended early");
    expect(bundleIngestText("", bundle)).toContain("They are not recorded as ingested");
    expect(await fresh.cli.ledger("")).toEqual({});
  });

  it("is not asked for by a status report", async () => {
    const r = await rig({ disk: { ".mif/index.json": recorded(MINI) } });
    const status = await r.cli.indexStatus("");
    expect(status.binary).toBeUndefined();
    expect(r.calls).toEqual([]);
    expect(r.writes).toEqual([]);
  });
});

describe("refusing a query a different model would answer", () => {
  it("refuses search, similarity, the duplicate check and the gap report, naming both models and what to do", async () => {
    const r = await rig({ disk: { ".mif/index.json": recorded(MINI) } });
    r.model.info = LARGE;
    const refused = (await r.cli.search("", "blue shed")) as { title: string; detail: string };
    expect(refused.title).toBe("The index was built with a different embedding model");
    expect(refused.detail).toContain("vectors.db was built with example/mini-embed (version aaaa1111bbbb, 384 dimensions)");
    expect(refused.detail).toContain("this mif-cli embeds with example/large-embed (version cccc3333dddd, 768 dimensions)");
    expect(refused.detail).toContain("Build an index for the current model");
    expect(await r.cli.similar(r.file("widget.md"))).toMatchObject({ title: refused.title });
    expect(await r.cli.gaps("")).toMatchObject({ title: refused.title });
    expect(await r.cli.duplicatesOf("", "Gadget policy")).toEqual([]);
    // mif-cli was asked for its model, and for nothing else.
    expect(r.calls.map((c) => c[0])).toEqual(["ingest"]);
    expect(r.calls[0]![1]).toBe(".mif/local/model-probe.md");
    const status = await r.cli.indexStatus("");
    expect(status.refusal).toContain("example/large-embed");
    expect(indexStatusLines(status).join("\n")).toContain("Search is refused.");
  });

  it("refuses on a version or a dimension alone", async () => {
    const version = await rig({ disk: { ".mif/index.json": recorded(MINI) } });
    version.model.info = { ...MINI, modelVersion: "9999000011112222" };
    expect(await version.cli.search("", "q")).toMatchObject({ title: "The index was built with a different embedding model" });
    const dims = await rig({ disk: { ".mif/index.json": recorded(MINI) } });
    dims.model.info = { ...MINI, dimensions: 512 };
    expect(await dims.cli.search("", "q")).toMatchObject({ title: "The index was built with a different embedding model" });
  });

  it("searches when the models agree", async () => {
    const r = await rig({ disk: { ".mif/index.json": recorded(MINI) } });
    expect(await r.cli.search("", "blue shed")).toMatchObject([{ path: "gadget.md" }]);
    expect(r.calls.map((c) => c[0])).toEqual(["ingest", "search"]);
  });

  it("refuses when the vault configuration names another model than the index's, or than mif-cli's", async () => {
    const r = await rig({ disk: { ".mif/index.json": recorded(MINI), ".mif/config.yaml": `obsidian_mif:\n  retrieval:\n    embeddingModel: ${LARGE.model}\n` } });
    await r.reload();
    expect(await r.cli.search("", "q")).toMatchObject({ title: "The index was not built with the expected embedding model" });
    // An index with no model recorded: the configuration still holds mif-cli to its model.
    const legacy = await rig({ disk: { ".mif/config.yaml": `obsidian_mif:\n  retrieval:\n    embeddingModel: ${LARGE.model}\n` } });
    await legacy.reload();
    expect(await legacy.cli.search("", "q")).toMatchObject({ title: "mif-cli does not embed with the expected embedding model" });
    const agrees = await rig({ disk: { ".mif/index.json": recorded(MINI), ".mif/config.yaml": `obsidian_mif:\n  retrieval:\n    embeddingModel: ${MINI.model}\n` } });
    await agrees.reload();
    expect(await agrees.cli.search("", "q")).toMatchObject([{ path: "gadget.md" }]);
  });

  it("never writes the registry, a ledger, or a note on a search, a similarity query, a gap report or a status", async () => {
    const r = await rig({ disk: { ".mif/index.json": recorded(MINI), ".mif/ingest-ledger.json": JSON.stringify({ version: 1, entries: {} }) } });
    // The model is known already, so that only the queries themselves are watched.
    await r.cli.binaryModel("");
    const before = new Map(r.disk);
    const notes = new Map(r.v.texts);
    r.writes.length = 0;
    await r.cli.search("", "blue shed");
    await r.cli.search("", "blue shed", { index: DEFAULT_STORE, semantic: true });
    await r.cli.similar(r.file("widget.md"));
    await r.cli.duplicatesOf("", "Gadget policy");
    await r.cli.gaps("");
    await r.cli.status("");
    await r.cli.indexStatus("");
    await r.cli.coverage("");
    expect(r.writes).toEqual([]);
    expect(new Map(r.disk)).toEqual(before);
    expect(new Map(r.v.texts)).toEqual(notes);
  });

  it("leaves a registry it cannot read exactly as it is, and says so", async () => {
    const r = await rig({ disk: { ".mif/index.json": "{ not json" } });
    expect(await r.cli.ingest(r.file("widget.md"))).toMatchObject({ stored: true });
    expect(r.disk.get(".mif/index.json")).toBe("{ not json");
    const status = await r.cli.indexStatus("");
    expect(status.unreadable).toBe(true);
    expect(status.notes[0]).toContain("could not be read as an index registry");
    expect(await r.cli.switchIndex("", DEFAULT_STORE)).toMatchObject({ title: "The index registry could not be read" });
  });
});

describe("a second index beside the first", () => {
  beforeEach(() => void (notices.length = 0));

  /** A bundle ingested with MINI, whose mif-cli then changes to LARGE. */
  async function changed(settings: Partial<MifSettings> = {}) {
    const r = await rig({ store: false, settings });
    await r.cli.ingestBundle("");
    r.install(LARGE, "0.14.0");
    r.calls.length = 0;
    return r;
  }

  it("is where an ingest of the bundle goes once the model has changed; the first index is untouched and stays active", async () => {
    const r = await changed();
    const first = { store: new Map(r.stores.get(".mif/vectors.db")), ledger: r.disk.get(".mif/ingest-ledger.json"), record: r.registry()!.indexes[DEFAULT_STORE] };
    expect(await r.cli.buildable("")).toMatchObject({ store: LARGE_STORE, exists: false, binary: LARGE });
    const out = await r.cli.ingestBundle("");
    expect(out).toMatchObject({ stored: 3, unchanged: 0, store: LARGE_STORE, active: false });
    expect(bundleIngestText("", out)).toContain("This is not the active index");
    // Every ingest went to the second store, never to the first.
    const ingests = r.calls.filter((c) => c[0] === "ingest" && !c[1]!.includes("model-probe"));
    expect(ingests.every((c) => c[c.indexOf("--db-path") + 1] === `.mif/${LARGE_STORE}`)).toBe(true);
    expect(r.stores.get(".mif/vectors.db")).toEqual(first.store);
    expect(r.disk.get(".mif/ingest-ledger.json")).toBe(first.ledger);
    const reg = r.registry()!;
    expect(reg.active).toBe(DEFAULT_STORE);
    expect(reg.indexes[DEFAULT_STORE]).toEqual(first.record);
    expect(reg.indexes[LARGE_STORE]).toMatchObject({ model: LARGE.model, modelVersion: LARGE.modelVersion, dimensions: 768, cliVersion: "0.14.0", documents: 3, passages: 6 });
    // Its own ledger, and what the first index held to compare with.
    const ledger = JSON.parse(r.disk.get(".mif/ingest-ledger.example-large-embed.json")!) as { entries: Ledger };
    expect(Object.keys(ledger.entries).sort()).toEqual(Object.values(ID).sort());
    expect(reg.indexes[LARGE_STORE]!.previous).toMatchObject({ store: DEFAULT_STORE, digest: first.record!.digest, documents: 3 });
    expect(reg.indexes[LARGE_STORE]!.digest).toBe(first.record!.digest);
    // No note was written for an index that is not the active one.
    expect(r.text("widget.md")).toContain(`model: ${MINI.model}`);
  });

  it("is not begun by a single note or in the background, which say what to run", async () => {
    const r = await changed();
    for (const background of [false, true]) {
      const out = (await r.cli.ingest(r.file("widget.md"), { background })) as { title: string; detail: string };
      expect(out.title).toBe("No index for the current embedding model");
      expect(out.detail).toContain("Build an index for the current model");
    }
    const bundle = await r.cli.ingestBundle("", undefined, { background: true });
    expect(bundle).toMatchObject({ stored: 0, problem: { title: "No index for the current embedding model" } });
    expect(bundleIngestText("", bundle)).toContain("nothing was ingested");
    expect(r.disk.has(`.mif/${LARGE_STORE}`)).toBe(false);
    // A refused note is one mif-cli refused: this is not that.
    expect(r.cli.refusals("")).toEqual([]);
  });

  it("is kept up to date by single and background ingests once it exists", async () => {
    const r = await changed();
    await r.cli.ingestBundle("");
    r.calls.length = 0;
    await r.edit("gadget.md", "Gadgets are also counted.");
    expect(await r.cli.ingest(r.file("gadget.md"), { background: true })).toMatchObject({ stored: true });
    expect(r.calls[0]).toEqual(["ingest", "gadget.md", "--db-path", `.mif/${LARGE_STORE}`, "--changed-only"]);
    // Coverage is the active index's, which still holds the earlier text.
    expect((await r.cli.coverage("")).rows.find((x) => x.path === "gadget.md")!.state).toBe("changed");
    expect((await r.cli.coverage("", LARGE_STORE)).rows.find((x) => x.path === "gadget.md")!.state).toBe("current");
  });

  it("can be searched by name while the first stays the one that is searched by default, each with the mif-cli that matches it", async () => {
    const r = await changed();
    await r.cli.ingestBundle("");
    r.calls.length = 0;
    expect(await r.cli.search("", "blue shed")).toMatchObject({ title: "The index was built with a different embedding model" });
    expect(await r.cli.search("", "blue shed", { index: LARGE_STORE })).toMatchObject([{ path: "gadget.md" }]);
    expect(r.calls).toEqual([["search", "blue shed", "--db-path", `.mif/${LARGE_STORE}`, "--limit", "10"]]);
    expect(await r.cli.similar(r.file("widget.md"), 5, LARGE_STORE)).toEqual([]);
    expect(await r.cli.search("", "blue shed", { index: "vectors.nowhere.db" })).toMatchObject({ title: "No such index" });
    // The earlier mif-cli queries the first index and is refused the second.
    r.install(MINI, "0.13.0");
    expect(await r.cli.search("", "blue shed", { index: DEFAULT_STORE })).toMatchObject([{ path: "gadget.md" }]);
    expect(await r.cli.search("", "blue shed", { index: LARGE_STORE })).toMatchObject({ title: "The index was built with a different embedding model" });
  });

  it("becomes the active index on cut-over, and search follows", async () => {
    const r = await changed();
    await r.cli.ingestBundle("");
    const status = await r.cli.indexStatus("");
    expect(status.indexes.map((i) => [i.store, i.active])).toEqual([[DEFAULT_STORE, true], [LARGE_STORE, false]]);
    expect(status.notes.join(" ")).toContain(`${LARGE_STORE} is an index for the model this mif-cli uses`);
    expect(await r.cli.switchIndex("", LARGE_STORE)).toEqual({ active: LARGE_STORE });
    expect(r.registry()!.active).toBe(LARGE_STORE);
    r.calls.length = 0;
    expect(await r.cli.search("", "blue shed")).toMatchObject([{ path: "gadget.md" }]);
    expect(r.calls[0]).toContain(`.mif/${LARGE_STORE}`);
    expect((await r.cli.coverage("")).rows.every((x) => x.state === "current")).toBe(true);
    // The notes still name the first model until the bundle is ingested by the user again.
    const after = await r.cli.indexStatus("");
    expect(after.blocks).toMatchObject({ held: 3, match: 0, differs: 3 });
    expect((await r.cli.ingestBundle("")).blocks).toBe(3);
    expect(r.text("widget.md")).toContain(`model: ${LARGE.model}`);
    expect((await r.cli.indexStatus("")).blocks).toMatchObject({ match: 3, differs: 0, missing: 0 });
  });

  it("asks before activating an index this mif-cli cannot query, and does it when told to", async () => {
    const r = await changed();
    await r.cli.ingestBundle("");
    await r.cli.switchIndex("", LARGE_STORE);
    // Back to the first index, with the mif-cli that cannot query it.
    const asked = (await r.cli.switchIndex("", DEFAULT_STORE)) as { confirm: string };
    expect(asked.confirm).toContain("search and similarity are refused in this bundle until");
    expect(r.registry()!.active).toBe(LARGE_STORE);
    expect(await r.cli.switchIndex("", DEFAULT_STORE, true)).toEqual({ active: DEFAULT_STORE });
    expect(await r.cli.search("", "q")).toMatchObject({ title: "The index was built with a different embedding model" });
    expect(await r.cli.switchIndex("", "vectors.nowhere.db")).toMatchObject({ title: "No such index" });
  });

  it("can be removed while it is inactive: its store, its ledger and its entry, and never the active one", async () => {
    const r = await changed();
    await r.cli.ingestBundle("");
    expect(await r.cli.removeIndex("", DEFAULT_STORE)).toMatchObject({ title: "The active index is not removed" });
    expect(await r.cli.removeIndex("", "../notes.db")).toMatchObject({ title: "No such index" });
    const first = { store: r.disk.get(".mif/vectors.db"), ledger: r.disk.get(".mif/ingest-ledger.json") };
    const notes = new Map(r.v.texts);
    // While an ingest of the bundle runs it may be writing to the store: nothing is removed.
    const running = (r.cli as unknown as { running: Map<string, unknown> }).running;
    const held = new Map(r.disk);
    running.set("", {});
    expect(await r.cli.removeIndex("", LARGE_STORE)).toMatchObject({ title: "An ingest of this bundle is running" });
    expect(new Map(r.disk)).toEqual(held);
    running.delete("");
    expect(await r.cli.removeIndex("", LARGE_STORE)).toEqual({ removed: [`.mif/${LARGE_STORE}`, ".mif/ingest-ledger.example-large-embed.json"] });
    expect([...r.disk.keys()].filter((k) => k.includes("large"))).toEqual([]);
    expect(Object.keys(r.registry()!.indexes)).toEqual([DEFAULT_STORE]);
    expect(r.disk.get(".mif/vectors.db")).toBe(first.store);
    expect(r.disk.get(".mif/ingest-ledger.json")).toBe(first.ledger);
    expect(new Map(r.v.texts)).toEqual(notes);
    // Built again, it starts from nothing.
    expect(await r.cli.ingestBundle("")).toMatchObject({ stored: 3, store: LARGE_STORE });
  });

  it("is what an ingest goes to when the settings name the model of an index that records none", async () => {
    // The store was built by a mif-cli using LARGE before anything was recorded; the one in use embeds with MINI.
    const r = await rig({ settings: { embeddingModel: LARGE.model } });
    expect(await r.cli.buildable("")).toMatchObject({ store: "vectors.example-mini-embed.db", from: LARGE.model });
    expect(await r.cli.ingestBundle("")).toMatchObject({ stored: 3, store: "vectors.example-mini-embed.db", active: false });
    expect(r.stores.has(".mif/vectors.db")).toBe(false);
  });

  it("has nothing to build when the models agree, or when nothing says they differ", async () => {
    const same = await rig({ store: false });
    await same.cli.ingestBundle("");
    expect(await same.cli.buildable("")).toMatchObject({ title: "The active index is already for the current model" });
    expect(await (await rig()).cli.buildable("")).toMatchObject({ title: "The active index's model is not recorded" });
    expect(await (await rig({ store: false })).cli.buildable("")).toMatchObject({ title: "Nothing ingested yet" });
  });
});

describe("the embedding block: on every note the active index holds, or on none", () => {
  beforeEach(() => void (notices.length = 0));
  const block = (id: string, info = MINI) => `embedding:\n  "@type": EmbeddingReference\n  model: ${info.model}\n  modelVersion: ${info.modelVersion}\n  dimensions: ${info.dimensions}\n  vectorUri: urn:mif:vector:${id}\n  normalized: true\n`;

  it("finds a concept in the ledger whether its note writes the id bare or as a urn", async () => {
    const r = await rig({ notes: { ...NOTES, "widget.md": note(`urn:mif:${ID.widget.toUpperCase()}`, "Widget policy", "Widgets are counted every Tuesday.") } });
    expect(await r.cli.ingestBundle("")).toMatchObject({ stored: 3, blocks: 3 });
    expect(r.text("widget.md")).toContain("vectorUri: urn:mif:vector:");
    expect((await r.cli.indexStatus("")).blocks).toMatchObject({ held: 3, match: 3, missing: 0 });
  });

  it("an ingest of the bundle that the user started writes it on every concept the index holds, stored now or already there", async () => {
    const r = await rig();
    // The store already holds two of the three, put there in the background: their notes carry no block.
    await r.cli.ingest(r.file("widget.md"), { background: true });
    await r.cli.ingest(r.file("gadget.md"), { background: true });
    expect(r.text("widget.md")).toBe(NOTES["widget.md"]);
    expect((await r.cli.indexStatus("")).blocks).toMatchObject({ held: 2, missing: 2, match: 0 });
    const out = await r.cli.ingestBundle("");
    expect(out).toMatchObject({ stored: 1, unchanged: 2, blocks: 3 });
    for (const [path, id] of [["widget.md", ID.widget], ["gadget.md", ID.gadget], ["sprocket.md", ID.sprocket]] as const) expect(r.text(path)).toContain(block(id));
    expect((await r.cli.indexStatus("")).blocks).toMatchObject({ held: 3, match: 3, missing: 0, differs: 0, writes: true });
    // Writing the block did not make a note look changed.
    expect((await r.cli.coverage("")).rows.every((x) => x.state === "current")).toBe(true);
    // A second run has nothing to write.
    expect((await r.cli.ingestBundle("")).blocks).toBe(0);
  });

  it("replaces a block that names another model, and nothing else in the note", async () => {
    const r = await rig({ disk: { ".mif/index.json": recorded(MINI) } });
    const old = NOTES["widget.md"].replace("title: Widget policy\n", `title: Widget policy\n${block(ID.widget, LARGE)}`);
    await r.v.app.vault.process(r.v.files.get("widget.md") as never, () => old);
    await r.manager.analyzeFile(r.v.files.get("widget.md") as never);
    r.manager.rebuildIndexes();
    await r.cli.ingestBundle("");
    expect(r.text("widget.md")).toBe(old.replace(block(ID.widget, LARGE), block(ID.widget)));
  });

  it("ingesting one note writes that note's block and no other", async () => {
    const r = await rig();
    await r.cli.ingest(r.file("gadget.md"), { background: true });
    await r.cli.ingest(r.file("widget.md"));
    expect(r.text("widget.md")).toContain(block(ID.widget));
    expect(r.text("gadget.md")).toBe(NOTES["gadget.md"]);
    const status = await r.cli.indexStatus("");
    expect(status.blocks).toMatchObject({ held: 2, match: 1, missing: 1 });
    expect(status.notes.join(" ")).toContain("1 concept the active index holds does not carry its embedding block");
    expect(status.notes.join(" ")).toContain("Ingest this bundle into the vector store");
  });

  it("a background ingest never writes a note", async () => {
    const r = await rig({ store: false });
    await r.cli.ingestBundle("", undefined, { background: true });
    expect(new Map(r.v.texts)).toEqual(new Map(Object.entries(NOTES)));
    expect((await r.cli.indexStatus("")).blocks).toMatchObject({ held: 3, missing: 3 });
  });

  it("waits until a note is no longer being edited", async () => {
    const r = await rig();
    const ws = r.v.app.workspace as { views: unknown[]; active: unknown };
    ws.active = new MarkdownView(r.v.files.get("widget.md") as never, NOTES["widget.md"]);
    ws.views = [ws.active];
    await r.cli.ingestBundle("");
    expect(r.text("widget.md")).toBe(NOTES["widget.md"]);
    expect(r.text("gadget.md")).toContain(block(ID.gadget));
    ws.active = null;
    ws.views = [];
    await r.manager.flushPendingStamps();
    expect(r.text("widget.md")).toContain(block(ID.widget));
  });

  it("writes nothing while the index's model is not recorded", async () => {
    const r = await rig();
    // Everything is already in the store, so mif-cli names no model.
    for (const f of Object.keys(NOTES)) r.stores.set(".mif/vectors.db", (r.stores.get(".mif/vectors.db") ?? new Map<string, string>()).set(f, NOTES[f as keyof typeof NOTES]));
    r.disk.set(".mif/ingest-ledger.json", JSON.stringify({ version: 1, entries: Object.fromEntries(Object.entries(NOTES).map(([f, t]) => [idOf(f), { path: f, hash: conceptHash(parseMarkdown(t).frontmatter, parseMarkdown(t).body), at: "t" }])) }));
    expect(await r.cli.ingestBundle("")).toMatchObject({ stored: 0, unchanged: 3, blocks: 0 });
    expect(new Map(r.v.texts)).toEqual(new Map(Object.entries(NOTES)));
    expect(r.registry()!.indexes[DEFAULT_STORE]!.model).toBeUndefined();
  });

  it("with the setting off no block is ever written, by this device's setting or by the vault's", async () => {
    const device = await rig({ store: false, settings: { writeEmbeddingReference: false } });
    expect((await device.cli.ingestBundle("")).blocks).toBe(0);
    await device.cli.ingest(device.file("widget.md"));
    expect(new Map(device.v.texts)).toEqual(new Map(Object.entries(NOTES)));
    const vault = await rig({ store: false, disk: { ".mif/config.yaml": "obsidian_mif:\n  retrieval:\n    writeEmbeddingReference: false\n" } });
    await vault.reload();
    await vault.cli.ingestBundle("");
    expect(new Map(vault.v.texts)).toEqual(new Map(Object.entries(NOTES)));
    expect((await vault.cli.indexStatus("")).blocks).toMatchObject({ writes: false, carried: 0 });
  });

  it("the removal takes the block out of every note, changes nothing else, and skips a note being edited", async () => {
    const r = await rig({ store: false });
    await r.cli.ingestBundle("");
    const commented = r.text("gadget.md").replace("title: Gadget policy\n", "title: 'Gadget policy'   # kept as written\ntags: [a,   b]\n");
    await r.v.app.vault.process(r.v.files.get("gadget.md") as never, () => commented);
    await r.manager.analyzeFile(r.v.files.get("gadget.md") as never);
    r.live.writeEmbeddingReference = false;
    const status = await r.cli.indexStatus("");
    expect(status.blocks).toMatchObject({ writes: false, carried: 3 });
    expect(status.notes.join(" ")).toContain("Remove embedding blocks from notes");
    expect(r.manager.withEmbeddingBlocks()).toEqual(["gadget.md", "sprocket.md", "widget.md"]);
    const ws = r.v.app.workspace as { views: unknown[]; active: unknown };
    ws.active = new MarkdownView(r.v.files.get("sprocket.md") as never, r.text("sprocket.md"));
    ws.views = [ws.active];
    const held = r.text("sprocket.md");
    const rows = await r.manager.removeEmbeddingBlocks();
    expect(rows).toEqual([
      { path: "gadget.md", result: "removed", detail: MINI.model },
      { path: "sprocket.md", result: "skipped", detail: "the note is open for editing; leave it and run the command again" },
      { path: "widget.md", result: "removed", detail: MINI.model },
    ]);
    expect(r.text("widget.md")).toBe(NOTES["widget.md"]);
    expect(r.text("gadget.md")).toBe(NOTES["gadget.md"].replace("title: Gadget policy\n", "title: 'Gadget policy'   # kept as written\ntags: [a,   b]\n"));
    expect(r.text("sprocket.md")).toBe(held);
    expect(blockCleanLines(rows)[0]).toBe("The embedding block was removed from 2 notes. 1 note skipped. 0 notes had none.");
    ws.active = null;
    ws.views = [];
    expect((await r.manager.removeEmbeddingBlocks()).map((x) => x.result)).toEqual(["unchanged", "removed", "unchanged"]);
    expect(r.manager.withEmbeddingBlocks()).toEqual([]);
    // Taking the block out did not make a note look changed either, and the store was not touched.
    expect((await r.cli.coverage("")).rows.filter((x) => x.path !== "gadget.md").every((x) => x.state === "current")).toBe(true);
  });

  it("a block that was waiting for the note to be left is not written after the removal", async () => {
    const r = await rig();
    const ws = r.v.app.workspace as { views: unknown[]; active: unknown };
    ws.active = new MarkdownView(r.v.files.get("widget.md") as never, NOTES["widget.md"]);
    ws.views = [ws.active];
    await r.cli.ingest(r.file("widget.md"));
    await r.cli.ingest(r.file("gadget.md"));
    ws.active = null;
    ws.views = [];
    r.live.writeEmbeddingReference = false;
    await r.manager.removeEmbeddingBlocks();
    await r.manager.flushPendingStamps();
    expect(r.text("gadget.md")).toBe(NOTES["gadget.md"]);
  });
});

describe("verifying an index", () => {
  it("reports model, versions, the store's counts against the bundle and the ledger, and a digest", async () => {
    const r = await rig({ store: false });
    await r.cli.ingest(r.file("widget.md"));
    await r.cli.ingest(r.file("gadget.md"));
    const v = (await r.cli.verify("")) as IndexVerification;
    expect(v).toMatchObject({ store: DEFAULT_STORE, active: true, model: MINI, binary: MINI, pluginVersion: "9.9.9", cliVersion: "0.13.0", documents: 2, passages: 4, concepts: 3, ledger: 2, current: 2, changed: 0, never: 1, orphans: 0 });
    expect(v.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(v.previous).toBeUndefined();
    expect(v.refusal).toBeUndefined();
    // The counts and the digest are kept, so that a later build has something to be compared with.
    expect(r.registry()!.indexes[DEFAULT_STORE]).toMatchObject({ documents: 2, passages: 4, digest: v.digest });
    expect(verificationLines(v)).toContain("Store: 2 documents, 4 passages.");
    expect(await (await rig({ store: false })).cli.verify("")).toMatchObject({ title: "Nothing ingested yet" });
  });

  it("says after a rebuild whether the digest matches the previous index and how the counts moved", async () => {
    const r = await rig({ store: false });
    await r.cli.ingestBundle("");
    const first = (await r.cli.verify("")) as IndexVerification;
    const built = r.registry()!.indexes[DEFAULT_STORE]!.builtAt;
    // The store file is deleted to build the index again.
    r.disk.delete(".mif/vectors.db");
    r.stores.clear();
    expect((await r.cli.coverage("")).rows.every((x) => x.state === "current")).toBe(true);
    const again = await r.cli.ingestBundle("");
    expect(again).toMatchObject({ stored: 3, unchanged: 0 });
    const second = (await r.cli.verify("")) as IndexVerification;
    expect(second.previous).toEqual({ documents: 3, passages: 6, digest: first.digest, builtAt: built });
    expect(second).toMatchObject({ digest: first.digest, digestMatches: true, documents: 3, passages: 6 });
    expect(verificationLines(second).join("\n")).toContain("The digest matches");
    expect(verificationLines(second).join("\n")).toContain("Documents: 3 now, 3 before (no change)");

    // Built again after a note changed: the digest says the content is not what it was.
    await r.edit("gadget.md", "Gadgets are also counted.");
    r.disk.delete(".mif/vectors.db");
    r.stores.clear();
    await r.cli.ingestBundle("");
    const third = (await r.cli.verify("")) as IndexVerification;
    expect(third.digestMatches).toBe(false);
    expect(third.previous!.digest).toBe(first.digest);
    expect(verificationLines(third).join("\n")).toContain(`The digest differs from ${first.digest}`);
  });

  it("starts the ledger again when the store is built again, so that coverage is true while it is", async () => {
    const r = await rig({ store: false });
    await r.cli.ingestBundle("");
    r.disk.delete(".mif/vectors.db");
    r.stores.clear();
    await r.cli.ingest(r.file("widget.md"));
    expect((await r.cli.coverage("")).rows.map((x) => [x.path, x.state]).sort()).toEqual([["gadget.md", "never"], ["sprocket.md", "never"], ["widget.md", "current"]]);
  });

  it("the digest is the same for the same concepts and content, whatever model embedded them and whenever", async () => {
    const a: Ledger = { [ID.widget]: { path: "widget.md", hash: "00000000aaaaaaaa", at: "2026-01-01T00:00:00Z" }, [ID.gadget]: { path: "gadget.md", hash: "11111111bbbbbbbb", at: "2026-01-02T00:00:00Z" } };
    const b: Ledger = { [ID.gadget]: { path: "moved/gadget.md", hash: "11111111bbbbbbbb", at: "2027-05-05T00:00:00Z" }, [ID.widget.toUpperCase()]: { path: "widget.md", hash: "00000000aaaaaaaa", at: "2027-05-05T00:00:00Z" } };
    expect(await ledgerDigest(a)).toBe(await ledgerDigest(b));
    expect(await ledgerDigest({ ...a, [ID.gadget]: { ...a[ID.gadget]!, hash: "22222222cccccccc" } })).not.toBe(await ledgerDigest(a));
    expect(await ledgerDigest({})).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  });

  it("a prune updates the digest", async () => {
    const r = await rig({ store: false });
    await r.cli.ingestBundle("");
    const before = r.registry()!.indexes[DEFAULT_STORE]!.digest;
    const ledger = await r.cli.ledger("");
    const r2 = await rig({ disk: Object.fromEntries(r.disk), answer: (a) => (a[0] === "prune" ? { code: 0, stdout: `pruned urn:mif:${ID.sprocket}\n` } : undefined) });
    expect(await r2.cli.prune("")).toEqual([`urn:mif:${ID.sprocket}`]);
    const after = r2.registry()!.indexes[DEFAULT_STORE]!.digest;
    expect(after).not.toBe(before);
    const { [ID.sprocket]: _gone, ...rest } = ledger;
    expect(after).toBe(await ledgerDigest(rest));
  });
});

// --- the documented content hash -----------------------------------------------------

/**
 * The content hash and the index digest, written from
 * docs/reference/content-hash.md alone: no code of the plugin is used. The
 * input is the string the document says is hashed.
 */
function documentedHash(hashed: string): string {
  const MASK = 0xffffffffn;
  let a = 0x811c9dc5n;
  let b = 0x01000193n;
  for (let i = 0; i < hashed.length; i++) {
    const unit = BigInt(hashed.charCodeAt(i));
    a = ((a ^ unit) * 0x01000193n) & MASK;
    b = ((b ^ unit) * 0x85ebca6bn + a) & MASK;
  }
  return a.toString(16).padStart(8, "0") + b.toString(16).padStart(8, "0");
}

/** The string that is hashed, built as the document says from a note's frontmatter already read as it describes, and its body. */
function documentedString(frontmatter: Record<string, unknown>, body: string): string {
  const kept: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(frontmatter)) if (key !== "modified" && key !== "embedding" && key !== "temporal") kept[key] = value;
  const temporal = frontmatter.temporal;
  if (temporal !== undefined) {
    if (temporal && typeof temporal === "object" && !Array.isArray(temporal)) {
      const t: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(temporal)) if (key !== "accessCount" && key !== "lastAccessed") t[key] = value;
      kept.temporal = t;
    } else kept.temporal = temporal;
  }
  return `${JSON.stringify(kept)}\n${body}`;
}

const documentedDigest = (entries: Array<[id: string, hash: string]>) =>
  createHash("sha256").update(entries.map(([id, hash]) => `${id.toLowerCase()} ${hash}\n`).sort().join(""), "utf8").digest("hex");

describe("the content hash as documented", () => {
  const doc = readFileSync(join(__dirname, "../docs/reference/content-hash.md"), "utf8");
  /** The fenced block that follows a marker line in the document. */
  const fenced = (marker: string) => {
    const at = doc.indexOf(marker);
    expect(at, marker).toBeGreaterThan(-1);
    const open = doc.indexOf("```", at);
    const start = doc.indexOf("\n", open) + 1;
    return doc.slice(start, doc.indexOf("\n```", start));
  };

  // Each fixture: a note, and its frontmatter as the document says it is read (written out by hand, not parsed here).
  const fixtures: Array<{ name: string; note: string; read: Record<string, unknown>; body: string }> = [
    {
      name: "a plain note",
      note: NOTES["widget.md"],
      read: { id: ID.widget, type: "semantic", created: "2026-01-05T10:00:00Z", title: "Widget policy" },
      body: "\n# Widget policy\n\nWidgets are counted every Tuesday.\n",
    },
    {
      name: "non-ASCII text, dates in several forms, numbers, and nested maps",
      note: [
        "---",
        "id: B0000000-0000-4000-8000-00000000000A",
        "type: semantic",
        "created: 2026-01-05 09:30:00+00:00",
        "modified: 2026-02-01T08:00:00Z",
        "title: Café widgets – naïve counts 📦",
        "tags: [widgets, policy]",
        "temporal:",
        '  "@type": TemporalMetadata',
        "  validFrom: 2026-01-05",
        "  validUntil: 2026-12-31T23:59:59.500+02:00",
        "  ttl: P90D",
        "  accessCount: 3",
        "  lastAccessed: 2026-01-20T12:00:00Z",
        "provenance:",
        "  confidence: 0.80",
        "  reviewed: yes",
        "  sources:",
        "    - name: Shed ledger",
        "      pages: 012",
        "      weight: 1e3",
        "embedding:",
        "  model: example/mini-embed",
        "  dimensions: 384",
        "---",
        "",
        "# Café widgets",
        "",
        "Widgets cost ¥120 — “naïve” counts are 0.\tTabs and \\ backslashes stay.",
        "",
      ].join("\n"),
      read: {
        id: "B0000000-0000-4000-8000-00000000000A",
        type: "semantic",
        created: "2026-01-05T09:30:00Z",
        title: "Café widgets – naïve counts 📦",
        tags: ["widgets", "policy"],
        temporal: { "@type": "TemporalMetadata", validFrom: "2026-01-05", validUntil: "2026-12-31T23:59:59.500000+02:00", ttl: "P90D", accessCount: 3, lastAccessed: "2026-01-20T12:00:00Z" },
        provenance: { confidence: 0.8, reviewed: true, sources: [{ name: "Shed ledger", pages: 10, weight: "1e3" }] },
        modified: "2026-02-01T08:00:00Z",
        embedding: { model: "example/mini-embed", dimensions: 384 },
      },
      body: "\n# Café widgets\n\nWidgets cost ¥120 — “naïve” counts are 0.\tTabs and \\ backslashes stay.\n",
    },
    {
      name: "no temporal block, an empty body, and a key that is a whole number",
      note: "---\nid: b0000000-0000-4000-8000-00000000000b\ntype: episodic\ncreated: 2026-03-03\nzeta: last written\n7: seven\nnothing: ~\n---\n",
      read: { 7: "seven", id: "b0000000-0000-4000-8000-00000000000b", type: "episodic", created: "2026-03-03", zeta: "last written", nothing: null },
      body: "",
    },
    {
      name: "a temporal block that only held access fields",
      note: "---\nid: b0000000-0000-4000-8000-00000000000c\ntype: semantic\ncreated: 2026-03-03T00:00:00Z\ntemporal:\n  accessCount: 2\n---\nBody with no blank line first.\n",
      read: { id: "b0000000-0000-4000-8000-00000000000c", type: "semantic", created: "2026-03-03T00:00:00Z", temporal: { accessCount: 2 } },
      body: "Body with no blank line first.\n",
    },
  ];

  for (const f of fixtures) {
    it(`matches the plugin on ${f.name}`, () => {
      const parsed = parseMarkdown(f.note);
      // The frontmatter is read as the document says: the hand-written reading is the plugin's.
      expect(parsed.frontmatter).toEqual(f.read);
      expect(parsed.body).toBe(f.body);
      expect(documentedHash(documentedString(f.read, f.body))).toBe(conceptHash(parsed.frontmatter, parsed.body));
    });
  }

  it("puts temporal last and leaves out exactly the five fields", () => {
    const f = fixtures[1]!;
    expect(documentedString(f.read, f.body)).toBe(
      '{"id":"B0000000-0000-4000-8000-00000000000A","type":"semantic","created":"2026-01-05T09:30:00Z","title":"Café widgets – naïve counts 📦","tags":["widgets","policy"],' +
        '"provenance":{"confidence":0.8,"reviewed":true,"sources":[{"name":"Shed ledger","pages":10,"weight":"1e3"}]},' +
        '"temporal":{"@type":"TemporalMetadata","validFrom":"2026-01-05","validUntil":"2026-12-31T23:59:59.500000+02:00","ttl":"P90D"}}\n' +
        f.body,
    );
    expect(documentedString(fixtures[3]!.read, fixtures[3]!.body)).toBe('{"id":"b0000000-0000-4000-8000-00000000000c","type":"semantic","created":"2026-03-03T00:00:00Z","temporal":{}}\nBody with no blank line first.\n');
    expect(documentedString(fixtures[2]!.read, "")).toBe('{"7":"seven","id":"b0000000-0000-4000-8000-00000000000b","type":"episodic","created":"2026-03-03","zeta":"last written","nothing":null}\n');
  });

  it("counts UTF-16 code units, so a character outside the basic plane is two", () => {
    expect("📦".length).toBe(2);
    expect(documentedHash("{}\n📦")).toBe(conceptHash({}, "📦"));
    expect(documentedHash("{}\n📦")).toBe(documentedHash(`{}\n${String.fromCharCode(0xd83d, 0xdce6)}`));
    expect(documentedHash("{}\n")).toBe(conceptHash({}, ""));
  });

  it("the worked example in the document is true: its note gives its string, its hash, and its digest", () => {
    const exampleNote = `${fenced("<!-- example: note -->")}\n`;
    const exampleString = `${fenced("<!-- example: string -->")}\n`;
    const exampleHash = fenced("<!-- example: hash -->").trim();
    const parsed = parseMarkdown(exampleNote);
    expect(documentedString(parsed.frontmatter, parsed.body)).toBe(exampleString);
    expect(documentedHash(exampleString)).toBe(exampleHash);
    expect(conceptHash(parsed.frontmatter, parsed.body)).toBe(exampleHash);
    // The digest of an index that holds that one concept, and of one that holds a second.
    const lines = fenced("<!-- example: digest lines -->").split("\n").map((l) => l.split(" ") as [string, string]);
    expect(lines[0]).toEqual([String(parsed.frontmatter.id).toLowerCase(), exampleHash]);
    expect(documentedDigest(lines)).toBe(fenced("<!-- example: digest -->").trim());
  });

  it("the digest as documented is the plugin's", async () => {
    const ledger: Ledger = { [ID.widget]: { path: "widget.md", hash: "00000000aaaaaaaa", at: "t" }, [ID.gadget.toUpperCase()]: { path: "gadget.md", hash: "11111111bbbbbbbb", at: "t" } };
    expect(await ledgerDigest(ledger)).toBe(documentedDigest([[ID.widget, "00000000aaaaaaaa"], [ID.gadget, "11111111bbbbbbbb"]]));
  });
});
