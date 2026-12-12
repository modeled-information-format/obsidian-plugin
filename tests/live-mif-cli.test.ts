// The mif-cli bridge against the real binary. Skipped unless
// MIF_CLI points at mif-rs's mif-cli:
//   MIF_CLI=/path/to/mif-cli npx vitest run tests/live-mif-cli.test.ts
// The first ingest downloads the embedding model from Hugging Face.

import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { MifCli } from "../src/cliBridge";
import { MifManager } from "../src/manager";
import { DEFAULT_SETTINGS } from "../src/settings";
import { memoryApp } from "./support/obsidian-stub";

const BIN = process.env.MIF_CLI ? resolve(process.env.MIF_CLI) : "";

describe.skipIf(!BIN)("mif-cli bridge, live", () => {
  const dir = mkdtempSync(join(tmpdir(), "mif-live-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const names = ["cited.md", "uncited.md", "long.md", "broken.md"];
  const files = Object.fromEntries(names.map((f) => [f, readFileSync(join(__dirname, "fixtures/citations", f), "utf8")]));
  for (const [f, t] of Object.entries(files)) writeFileSync(join(dir, f), t);

  async function setup() {
    const v = memoryApp(files);
    const adapter = v.app.vault.adapter as Record<string, unknown>;
    adapter.getFullPath = (p: string) => join(dir, p);
    adapter.exists = async (p: string) => existsSync(join(dir, p));
    mkdirSync(join(dir, ".mif"), { recursive: true });
    const manager = new MifManager(v.app as never, () => DEFAULT_SETTINGS);
    await manager.loadBundles();
    await manager.scanAll();
    const cli = new MifCli(v.app as never, manager, () => ({ ...DEFAULT_SETTINGS, mifCliPath: BIN }), execFile as never);
    return { v, manager, cli };
  }

  it("reports its version", async () => {
    const { cli } = await setup();
    expect(await cli.version()).toMatch(/^mif-cli \d+\.\d+\.\d+/);
  });

  it("refuses search before anything is ingested, without creating a store", async () => {
    const { cli } = await setup();
    expect(await cli.search("", "rotation")).toMatchObject({ title: "Nothing ingested yet" });
    expect(existsSync(join(dir, ".mif/vectors.db"))).toBe(false);
  });

  it("ingests the bundle, refusing the schema-invalid note", async () => {
    const { cli } = await setup();
    const r = await cli.ingestBundle("");
    expect(r.stored).toBe(3);
    expect(r.failed.map((f) => f.path)).toEqual(["broken.md"]);
    expect(r.failed[0]!.problem.detail).toContain("failed schema validation");
    expect(await cli.stats("")).toMatchObject({ count: 3, dim: 384 });
  }, 300_000);

  it("searches and finds similar concepts, mapped back to notes", async () => {
    const { v, cli } = await setup();
    const hits = await cli.search("", "rotate keys and verify each service", 3);
    expect(Array.isArray(hits)).toBe(true);
    const list = hits as Array<{ path?: string; score: number }>;
    expect(list[0]!.path).toBe("long.md");
    expect(list.every((h) => h.path && names.includes(h.path))).toBe(true);
    const similar = await cli.similar(v.files.get("cited.md") as never, 5);
    expect((similar as Array<{ path?: string }>).map((h) => h.path).sort()).toEqual(["long.md", "uncited.md"]);
  }, 120_000);

  it("returns the matching passage, filters by folder, and skips what is already stored", async () => {
    const { v, cli } = await setup();
    const hits = (await cli.search("", "rotate keys and verify each service", { limit: 3 })) as Array<{ path?: string; text?: string; cosine?: number; score: number }>;
    expect(hits[0]).toMatchObject({ path: "long.md", text: expect.stringContaining("Rotate keys monthly") });
    // Hybrid ranking: the score is a rank-fusion value, the cosine is the similarity.
    expect(hits[0]!.score).toBeLessThan(0.04);
    expect(hits[0]!.cosine).toBeGreaterThan(0.3);
    expect(await cli.search("", "rotate keys", { folder: "nowhere" })).toEqual([]);
    expect(await cli.ingest(v.files.get("cited.md") as never, { background: true })).toMatchObject({ unchanged: true, stored: false });
    const again = await cli.ingestBundle("");
    expect(again).toMatchObject({ stored: 0, unchanged: 3 });
    expect(again.failed.map((f) => f.path)).toEqual(["broken.md"]);
    expect(await cli.prunable("")).toEqual([]);
    expect(await cli.stats("")).toMatchObject({ count: 3, withoutText: 0 });
  }, 120_000);

  it("reports relationship gaps from pairwise similarity", async () => {
    const { cli } = await setup();
    const r = await cli.gaps("");
    expect(r).toMatchObject({ compared: 3 });
  }, 120_000);

  it("names its model when asked through a throwaway store, and the index it built records the same", async () => {
    // A bundle of its own, whose `.mif` folder is read and written on disk.
    const own = join(dir, "own");
    mkdirSync(join(own, ".mif"), { recursive: true });
    for (const f of ["cited.md", "uncited.md"]) writeFileSync(join(own, f), files[f]!);
    const v = memoryApp({ "cited.md": files["cited.md"]!, "uncited.md": files["uncited.md"]! });
    Object.assign(v.app.vault.adapter, {
      getFullPath: (p: string) => join(own, p),
      exists: async (p: string) => existsSync(join(own, p)),
      read: async (p: string) => readFileSync(join(own, p), "utf8"),
      write: async (p: string, d: string) => writeFileSync(join(own, p), d),
      mkdir: async (p: string) => void mkdirSync(join(own, p), { recursive: true }),
      remove: async (p: string) => rmSync(join(own, p), { force: true }),
    });
    const settings = { ...DEFAULT_SETTINGS, mifCliPath: BIN, writeEmbeddingReference: false };
    const manager = new MifManager(v.app as never, () => settings);
    await manager.loadBundles();
    await manager.scanAll();
    manager.rebuildIndexes();
    const cli = new MifCli(v.app as never, manager, () => settings, execFile as never);
    cli.pluginVersion = "0.0.0-test";

    const asked = await cli.binaryModel("");
    expect(asked).toMatchObject({ dimensions: 384, normalized: true });
    expect(asked!.model).toMatch(/MiniLM/);
    expect(asked!.modelVersion).toMatch(/^[0-9a-f]{40}$/);
    // The probe left nothing but what it learned.
    expect(existsSync(join(own, ".mif/local/model-probe.md"))).toBe(false);
    expect(existsSync(join(own, ".mif/local/model-probe.db"))).toBe(false);
    expect(existsSync(join(own, ".mif/local/binary-model.json"))).toBe(true);
    expect(existsSync(join(own, ".mif/vectors.db"))).toBe(false);

    expect(await cli.ingestBundle("")).toMatchObject({ stored: 2, store: "vectors.db", active: true });
    const registry = JSON.parse(readFileSync(join(own, ".mif/index.json"), "utf8")) as { active: string; indexes: Record<string, Record<string, unknown>> };
    expect(registry.active).toBe("vectors.db");
    expect(registry.indexes["vectors.db"]).toMatchObject({ model: asked!.model, modelVersion: asked!.modelVersion, dimensions: 384, documents: 2, pluginVersion: "0.0.0-test" });
    expect(registry.indexes["vectors.db"]!.passages).toBeGreaterThan(0);

    // A search changes neither the store nor the registry.
    const before = [readFileSync(join(own, ".mif/vectors.db")), readFileSync(join(own, ".mif/index.json"), "utf8")] as const;
    expect(await cli.search("", "rotation")).toBeInstanceOf(Array);
    expect(readFileSync(join(own, ".mif/vectors.db")).equals(before[0])).toBe(true);
    expect(readFileSync(join(own, ".mif/index.json"), "utf8")).toBe(before[1]);

    const verified = await cli.verify("");
    expect(verified).toMatchObject({ documents: 2, concepts: 2, ledger: 2, current: 2, model: asked, binary: asked });

    // An index that records another model is not queried.
    registry.indexes["vectors.db"]!.model = "example/other-model";
    writeFileSync(join(own, ".mif/index.json"), JSON.stringify(registry));
    expect(await cli.search("", "rotation")).toMatchObject({ title: "The index was built with a different embedding model" });
  }, 300_000);

  it("fuses its ranking with the plugin's keyword ranking, which reads what the store's text does not hold", async () => {
    // A bundle of its own of invented notes. One word is in a tag only, another in a relationship's title only.
    const own = join(dir, "fusion");
    mkdirSync(join(own, ".mif"), { recursive: true });
    const note = (n: number, title: string, body: string, extra: string[] = []) =>
      ["---", `id: f0000000-0000-4000-8000-00000000000${n}`, "type: semantic", "created: 2026-01-01T00:00:00Z", `title: ${title}`, ...extra, "---", `# ${title}`, "", body, ""].join("\n");
    const notes: Record<string, string> = {
      "press.md": note(1, "Brindlewick press", "Stamps widget casings on two shifts."),
      "die-change.md": note(2, "Die change", "Isolate power, then swap it.", ["relationships:", "  - type: uses", "    target: press.md"]),
      "canteen.md": note(3, "Canteen menu", "Soup on Mondays.", ["tags:", "  - zimtag"]),
      "rota.md": note(4, "Shift rota", "Two shifts run. Lunch at noon."),
      "line.md": note(5, "Stamping line", "Three machines in a row feed one conveyor."),
    };
    for (const [f, t] of Object.entries(notes)) writeFileSync(join(own, f), t);
    const v = memoryApp(notes);
    Object.assign(v.app.vault.adapter, {
      getFullPath: (p: string) => join(own, p),
      exists: async (p: string) => existsSync(join(own, p)),
      read: async (p: string) => readFileSync(join(own, p), "utf8"),
      write: async (p: string, d: string) => writeFileSync(join(own, p), d),
      mkdir: async (p: string) => void mkdirSync(join(own, p), { recursive: true }),
      remove: async (p: string) => rmSync(join(own, p), { force: true }),
    });
    const settings = { ...DEFAULT_SETTINGS, mifCliPath: BIN, writeEmbeddingReference: false };
    const manager = new MifManager(v.app as never, () => settings);
    await manager.loadBundles();
    await manager.scanAll();
    manager.rebuildIndexes();
    const cli = new MifCli(v.app as never, manager, () => settings, execFile as never);
    expect(await cli.ingestBundle("")).toMatchObject({ stored: 5 });

    type Row = { path?: string; cosine?: number; keywordRank?: number; keywordOnly?: boolean; context?: string; fused?: number };
    const on = { keywordFusion: true, contextLines: true };
    // Off: the store's own list, and the same list again.
    const plain = (await cli.ranked("", "zimtag", { limit: 5 })) as Row[];
    expect(plain).toEqual(await cli.search("", "zimtag", { limit: 5 }));
    expect(plain.every((h) => h.fused === undefined && h.context === undefined)).toBe(true);
    // On: only the keyword ranking knows the tag, so the tagged note is ranked by both lists and comes first.
    const tagged = (await cli.ranked("", "zimtag", { limit: 5, retrieval: on })) as Row[];
    expect(tagged[0]).toMatchObject({ path: "canteen.md", keywordRank: 1, context: "[semantic] Canteen menu | tags zimtag" });
    expect(tagged[0]!.cosine).toBeTypeOf("number");
    expect(tagged.filter((h) => h.keywordRank !== undefined)).toHaveLength(1);
    // The procedure's own text never names the press; its context line does, through the relationship.
    const uses = (await cli.ranked("", "uses Brindlewick", { limit: 5, retrieval: on })) as Row[];
    expect(uses.find((h) => h.path === "die-change.md")).toMatchObject({ context: "[semantic] Die change | uses → Brindlewick press" });
    expect(uses.find((h) => h.path === "die-change.md")!.keywordRank).toBeLessThanOrEqual(2);
    expect(uses.find((h) => h.path === "rota.md")!.keywordRank).toBeUndefined();
    expect(uses.every((h) => !h.keywordOnly)).toBe(true);
  }, 300_000);
});
