// Which ontologies a bundle loads: every cached one (scope "all"), or only
// those the vault uses (scope "vault"). The selection itself, then what the
// manager, the diagnostics and the MCP server make of it. Every ontology and
// note here is invented.

import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { ontologyScopeText, parseOntology, resolveRetrieval, retrievalValueProblem, selectOntologies, type Corpus, type OntologyDef } from "../src/engine";
import { MifCli } from "../src/cliBridge";
import { MifManager } from "../src/manager";
import { VaultMcpHost } from "../src/mcpHost";
import { OntologyStore } from "../src/ontologyStore";
import { DEFAULT_SETTINGS, loadSettings, type MifSettings } from "../src/settings";
import { memoryAdapter, memoryApp } from "./support/obsidian-stub";

const yaml = (id: string, opts: { extends?: string[]; types?: Array<{ name: string; traits?: string[]; subtype_of?: string[] }>; traits?: string[]; relationships?: Record<string, { description: string; from?: string[]; to?: string[] }>; version?: string } = {}) =>
  [
    "ontology:",
    `  id: ${id}`,
    `  version: ${opts.version ?? "1.0.0"}`,
    ...(opts.extends?.length ? [`  extends: [${opts.extends.join(", ")}]`] : []),
    ...(opts.traits?.length ? ["traits:", ...opts.traits.flatMap((t) => [`  ${t}:`, "    fields:", `      ${t}_field:`, "        type: string"])] : []),
    ...(opts.types?.length
      ? ["entity_types:", ...opts.types.flatMap((t) => [`  - name: ${t.name}`, "    base: semantic", ...(t.traits ? [`    traits: [${t.traits.join(", ")}]`] : []), ...(t.subtype_of ? [`    subtype_of: [${t.subtype_of.join(", ")}]`] : [])])]
      : []),
    ...(opts.relationships
      ? ["relationships:", ...Object.entries(opts.relationships).flatMap(([name, r]) => [`  ${name}:`, `    description: ${r.description}`, ...(r.from ? [`    from: [${r.from.join(", ")}]`] : []), ...(r.to ? [`    to: [${r.to.join(", ")}]`] : [])])]
      : []),
    "",
  ].join("\n");

const def = (id: string, opts: Parameters<typeof yaml>[1] = {}, source = `cache/${id}`): OntologyDef => {
  const parsed = parseOntology(yaml(id, opts), source);
  if (!parsed.def) throw new Error(parsed.errors.join("; "));
  return parsed.def;
};
const corpusOf = (...defs: OntologyDef[]): Corpus => new Map(defs.map((d) => [d.id, d]));

describe("choosing the ontologies a bundle loads", () => {
  // widgets extends parts, parts extends base-things; gadgets and shared-traits stand alone; loop-a and loop-b extend each other.
  const cached = corpusOf(
    def("base-things"),
    def("parts", { extends: ["base-things"] }),
    def("widgets", { extends: ["parts"] }),
    def("gadgets"),
    def("shared-traits", { traits: ["dated"] }),
    def("loop-a", { extends: ["loop-b"] }),
    def("loop-b", { extends: ["loop-a"] }),
  );

  it("with scope all loads every cached ontology, a bundle file over a cached one of its id, in the order the cache had", () => {
    const mine = def("parts", { version: "9.0.0" }, ".mif/ontologies/parts.ontology.yaml");
    const own = def("house-rules", {}, ".mif/ontologies/house-rules.ontology.yaml");
    const s = selectOntologies({ scope: "all", local: [mine, own], cached, declared: ["widgets"], defaultOntology: "base-things" });
    // What the corpus was before there was a scope: the cache, overlaid.
    const before = new Map(cached);
    for (const d of [mine, own]) before.set(d.id, d);
    expect([...s.corpus.keys()]).toEqual([...before.keys()]);
    for (const [id, d] of before) expect(s.corpus.get(id), id).toBe(d);
    expect(s.leftOut).toEqual([]);
    expect(s.missing).toEqual([]);
    expect(s.loaded.find((o) => o.id === "parts")).toEqual({ id: "parts", version: "9.0.0", from: "bundle", reasons: ["bundle-file", "extended"] });
    expect(s.loaded.find((o) => o.id === "gadgets")).toEqual({ id: "gadgets", version: "1.0.0", from: "cache", reasons: ["cached"] });
    expect(s.loaded.map((o) => o.id)).toEqual([...before.keys()].sort());
  });

  it("with scope vault loads what is declared, the default, and what they extend, and nothing else from the cache", () => {
    const s = selectOntologies({ scope: "vault", local: [], cached, declared: ["widgets"], defaultOntology: "gadgets" });
    expect(s.loaded).toEqual([
      { id: "base-things", version: "1.0.0", from: "cache", reasons: ["extended"] },
      { id: "gadgets", version: "1.0.0", from: "cache", reasons: ["default"] },
      { id: "parts", version: "1.0.0", from: "cache", reasons: ["extended"] },
      { id: "widgets", version: "1.0.0", from: "cache", reasons: ["declared"] },
    ]);
    expect([...s.corpus.keys()].sort()).toEqual(["base-things", "gadgets", "parts", "widgets"]);
    expect(s.leftOut).toEqual(["loop-a", "loop-b", "shared-traits"]);
    expect(s.missing).toEqual([]);
    // The same definition objects the cache holds: nothing is copied or changed.
    expect(s.corpus.get("widgets")).toBe(cached.get("widgets"));
  });

  it("gives every reason an ontology is loaded for", () => {
    const s = selectOntologies({ scope: "vault", local: [], cached, declared: ["widgets", "parts"], defaultOntology: "parts" });
    expect(s.loaded.find((o) => o.id === "parts")!.reasons).toEqual(["declared", "default", "extended"]);
  });

  it("with nothing declared and no default loads only the bundle's own files and what they extend", () => {
    expect(selectOntologies({ scope: "vault", local: [], cached, declared: [] }).loaded).toEqual([]);
    const own = def("house-rules", { extends: ["parts"] }, ".mif/ontologies/house-rules.ontology.yaml");
    const s = selectOntologies({ scope: "vault", local: [own], cached, declared: [] });
    expect(s.loaded.map((o) => [o.id, o.from, o.reasons])).toEqual([
      ["base-things", "cache", ["extended"]],
      ["house-rules", "bundle", ["bundle-file"]],
      ["parts", "cache", ["extended"]],
    ]);
    expect(s.leftOut).toEqual(["gadgets", "loop-a", "loop-b", "shared-traits", "widgets"]);
  });

  it("takes a bundle file over the cached ontology of the same id, follows the file's own extends, and does not count the cached one as left out", () => {
    // The bundle's parts extends gadgets, not base-things.
    const mine = def("parts", { extends: ["gadgets"], version: "9.0.0" }, ".mif/ontologies/parts.ontology.yaml");
    const s = selectOntologies({ scope: "vault", local: [mine], cached, declared: ["widgets"] });
    expect(s.corpus.get("parts")).toBe(mine);
    expect(s.loaded.map((o) => `${o.id} ${o.version} ${o.from}`)).toEqual(["gadgets 1.0.0 cache", "parts 9.0.0 bundle", "widgets 1.0.0 cache"]);
    expect(s.leftOut).toEqual(["base-things", "loop-a", "loop-b", "shared-traits"]);
  });

  it("reports an id that is nowhere, declared, default or extended, and loads the rest", () => {
    const broken = def("gizmos", { extends: ["not-published"] });
    const s = selectOntologies({ scope: "vault", local: [], cached: corpusOf(...cached.values(), broken), declared: ["gizmos", "never-heard-of"], defaultOntology: "no-such-default" });
    expect(s.loaded.map((o) => o.id)).toEqual(["gizmos"]);
    expect(s.missing).toEqual(["never-heard-of", "no-such-default", "not-published"]);
    expect(selectOntologies({ scope: "all", local: [], cached, declared: ["never-heard-of"] }).missing).toEqual(["never-heard-of"]);
  });

  it("ends an extends cycle where it closes", () => {
    const s = selectOntologies({ scope: "vault", local: [], cached, declared: ["loop-a"] });
    expect(s.loaded.map((o) => [o.id, o.reasons])).toEqual([["loop-a", ["declared", "extended"]], ["loop-b", ["extended"]]]);
  });

  it("never drops an ontology a concept declares, whatever else is asked for", () => {
    for (const id of cached.keys()) {
      for (const scope of ["all", "vault"] as const) expect(selectOntologies({ scope, local: [], cached, declared: [id] }).corpus.has(id), `${scope} ${id}`).toBe(true);
    }
  });

  it("ignores a declared id that is not text or is empty", () => {
    const s = selectOntologies({ scope: "vault", local: [], cached, declared: ["", 7 as unknown as string, "gadgets"] });
    expect(s.loaded.map((o) => o.id)).toEqual(["gadgets"]);
    expect(s.missing).toEqual([]);
  });

  it("says in words what is loaded, from where and why, and what was left out", () => {
    const own = def("house-rules", {}, ".mif/ontologies/house-rules.ontology.yaml");
    const vault = selectOntologies({ scope: "vault", local: [own], cached, declared: ["widgets", "never-heard-of"], defaultOntology: "gadgets" });
    expect(ontologyScopeText(vault)).toBe(
      'Ontology scope "vault": only the ontologies the vault uses are loaded. Loaded (5): base-things 1.0.0 (cache; extended by another), gadgets 1.0.0 (cache; the default ontology), house-rules 1.0.0 (bundle file), parts 1.0.0 (cache; extended by another), widgets 1.0.0 (cache; declared by concepts). ' +
        "3 cached ontologies were left out (loop-a, loop-b, shared-traits). Not available as a bundle file or in the cache: never-heard-of.",
    );
    expect(ontologyScopeText(vault, 2)).toContain("Loaded (5): base-things 1.0.0 (cache; extended by another), gadgets 1.0.0 (cache; the default ontology), and 3 more.");
    expect(ontologyScopeText(vault, 2)).toContain("(loop-a, loop-b, and 1 more)");
    const all = selectOntologies({ scope: "all", local: [own], cached: corpusOf(cached.get("gadgets")!), declared: [] });
    expect(ontologyScopeText(all)).toBe('Ontology scope "all": every cached ontology is loaded. Loaded (2): gadgets 1.0.0 (cache), house-rules 1.0.0 (bundle file).');
    const one = selectOntologies({ scope: "vault", local: [], cached: corpusOf(cached.get("gadgets")!, cached.get("shared-traits")!), declared: ["gadgets"] });
    expect(ontologyScopeText(one)).toContain("1 cached ontology was left out (shared-traits).");
    expect(ontologyScopeText(selectOntologies({ scope: "vault", local: [], cached: new Map(), declared: [] }))).toBe('Ontology scope "vault": only the ontologies the vault uses are loaded. Loaded (0): none. 0 cached ontologies were left out.');
  });
});

describe("the ontologyScope setting", () => {
  it("is all unless set, takes only its two values, and can be set by the vault file", () => {
    expect(DEFAULT_SETTINGS.ontologyScope).toBe("all");
    expect(loadSettings({ ontologyScope: "vault" }).ontologyScope).toBe("vault");
    expect(loadSettings({ ontologyScope: "some" }).ontologyScope).toBe("all");
    expect(loadSettings({ ontologyScope: 3 }).ontologyScope).toBe("all");
    expect(retrievalValueProblem("ontologyScope", "vault")).toBeUndefined();
    expect(retrievalValueProblem("ontologyScope", "some")).toBe('must be "all" or "vault", not "some"');
    expect(retrievalValueProblem("ontologyScope", true)).toMatch(/must be text/);
    const r = resolveRetrieval(DEFAULT_SETTINGS, { retrieval: { ontologyScope: "vault" } });
    expect(r.settings.ontologyScope).toEqual({ value: "vault", source: "vault" });
    const bad = resolveRetrieval({ ...DEFAULT_SETTINGS, ontologyScope: "vault" }, { retrieval: { ontologyScope: "everything" } });
    expect(bad.settings.ontologyScope).toEqual({ value: "vault", source: "device" });
    expect(bad.problems).toEqual([{ path: "/obsidian_mif/retrieval/ontologyScope", message: 'must be "all" or "vault", not "everything"; this device\'s setting is used' }]);
  });
});

// --- in the manager, and through the MCP host ------------------------------------------------

const CACHE = ".obsidian/plugins/mif/ontology-cache";
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const concept = (n: number, title: string, opts: { ontology?: string; entityType?: string; relationships?: Array<{ type: string; target: string }> } = {}) =>
  [
    "---",
    `id: ${uuid(n)}`,
    "type: semantic",
    "created: 2026-01-01T00:00:00Z",
    `title: ${title}`,
    ...(opts.ontology ? ["ontology:", '  "@type": OntologyReference', `  id: ${opts.ontology}`, "  version: 1.0.0"] : []),
    ...(opts.entityType ? ["entity:", `  name: ${title}`, `  entity_type: ${opts.entityType}`] : []),
    ...(opts.relationships?.length ? ["relationships:", ...opts.relationships.flatMap((r) => [`  - type: ${r.type}`, `    target: ${r.target}`])] : []),
    "---",
    `# ${title}`,
    "",
    `${title} is an invented thing.`,
    "",
  ].join("\n");

// The device's cache: a chain of three, an unrelated ontology with its own entity type, one that only defines a trait, and the default.
const CACHED: Record<string, string> = {
  "mif-base": yaml("mif-base", { types: [{ name: "thing" }] }),
  "base-things": yaml("base-things", { types: [{ name: "object" }] }),
  parts: yaml("parts", { extends: ["base-things"], types: [{ name: "part", subtype_of: ["object"] }] }),
  widgets: yaml("widgets", { extends: ["parts"], types: [{ name: "widget", traits: ["dated"], subtype_of: ["part"] }] }),
  gadgets: yaml("gadgets", { types: [{ name: "gadget" }] }),
  "shared-traits": yaml("shared-traits", { traits: ["dated"] }),
};

async function setup(opts: { settings?: Partial<MifSettings>; notes?: Record<string, string>; dot?: Record<string, string>; cached?: string[]; roots?: string[] } = {}) {
  const v = memoryApp(opts.notes ?? { "widgets/sprocket.md": concept(1, "Sprocket", { ontology: "widgets", entityType: "widget" }), "widgets/plain.md": concept(2, "Plain thing") });
  const dotFiles = new Map<string, string>([
    ...(opts.cached ?? Object.keys(CACHED)).map((id) => [`${CACHE}/${id}.ontology.yaml`, CACHED[id]!] as [string, string]),
    ...Object.entries(opts.dot ?? {}),
  ]);
  (v.app.vault as { adapter: unknown }).adapter = memoryAdapter(dotFiles);
  const settings: MifSettings = { ...DEFAULT_SETTINGS, downloadOntologies: false, ...(opts.roots ? { bundleRoots: opts.roots } : {}), ...opts.settings };
  const store = new OntologyStore(v.app as never, ".obsidian/plugins/mif");
  await store.loadCache();
  const manager = new MifManager(v.app as never, () => settings, store);
  await manager.loadBundles();
  await manager.scanAll();
  const cli = new MifCli(v.app as never, manager, () => settings, (() => undefined) as never, () => ({ path: "", home: "/h", windows: false, isExecutable: () => false }));
  const host = new VaultMcpHost(v.app as never, manager, cli, () => settings);
  const loaded = (root = "") => [...manager.bundleInfo(root)!.corpus.keys()].sort();
  const codes = (path: string) => manager.get(path)!.diagnostics.filter((d) => /^(ontology|entity-type|trait)/.test(d.code)).map((d) => `${d.severity} ${d.code}`);
  const edit = async (path: string, text: string) => {
    await v.app.vault.process(v.files.get(path)!, () => text);
    await manager.analyzeFile(v.files.get(path)! as never, { quiet: true });
  };
  return { ...v, dotFiles, settings, store, manager, host, loaded, codes, edit };
}

describe("a bundle's ontologies in the manager", () => {
  it("with scope all are the whole cache overlaid with the bundle's files, as before there was a scope", async () => {
    const v = await setup({ dot: { ".mif/ontologies/house-rules.ontology.yaml": yaml("house-rules") } });
    const info = v.manager.bundleInfo("")!;
    const before = v.store.corpusFor(info.localOntologies);
    expect([...info.corpus.keys()]).toEqual([...before.keys()]);
    for (const [id, d] of before) expect(info.corpus.get(id), id).toBe(d);
    // A trait that no ontology of the chain defines does not resolve, whatever else is loaded.
    expect(v.codes("widgets/sprocket.md")).toEqual(["warning trait-unresolved"]);
    expect(v.manager.ontologyStatus("")).toMatchObject({ scope: "all", source: "default", selection: { leftOut: [] } });
    expect(v.host.ontologies().map((o) => o.id)).toEqual(["base-things", "gadgets", "house-rules", "mif-base", "parts", "shared-traits", "widgets"]);
  });

  it("lists the namespaces of an ontology for a client without the underscore before a base type, each once", async () => {
    const harbor = `${yaml("harbor", { types: [{ name: "quay" }] })}\nnamespaces:\n  _semantic:\n    children:\n      ports: {}\n  semantic:\n    children:\n      ports: {}\n      roads: {}\n  _shared: {}\n`;
    const v = await setup({ dot: { ".mif/ontologies/harbor.ontology.yaml": harbor } });
    expect(v.host.ontologies().find((o) => o.id === "harbor")!.namespaces).toEqual(["semantic", "semantic/ports", "semantic/roads", "_shared"]);
  });

  it("with scope vault are the declared ones, the default, and what they extend; the rest of the cache is left out and counted", async () => {
    const v = await setup({ settings: { ontologyScope: "vault" } });
    expect(v.loaded()).toEqual(["base-things", "mif-base", "parts", "widgets"]);
    const status = v.manager.ontologyStatus("")!;
    expect(status).toMatchObject({ scope: "vault", source: "device" });
    expect(status.selection.leftOut).toEqual(["gadgets", "shared-traits"]);
    expect(status.selection.loaded).toEqual([
      { id: "base-things", version: "1.0.0", from: "cache", reasons: ["extended"] },
      { id: "mif-base", version: "1.0.0", from: "cache", reasons: ["default"] },
      { id: "parts", version: "1.0.0", from: "cache", reasons: ["extended"] },
      { id: "widgets", version: "1.0.0", from: "cache", reasons: ["declared"] },
    ]);
    // What MCP clients are offered follows: no gadget type, no shared-traits ontology.
    expect(v.host.ontologies().map((o) => o.id)).toEqual(["base-things", "mif-base", "parts", "widgets"]);
    expect(v.host.entityTypes().filter((t) => t.source !== "core").map((t) => t.name)).toEqual(["object", "thing", "part", "widget"]);
    expect(v.host.subtypes("object").sort()).toEqual(["object", "part", "widget"]);
    expect(v.host.signatures().has("urn:mif:ontology:gadgets")).toBe(false);
    const all = await setup();
    expect(all.host.entityTypes().map((t) => t.name)).toContain("gadget");
    expect(all.host.signatures().has("urn:mif:ontology:gadgets")).toBe(true);
  });

  it("says which ontology defines a trait that the chain does not, loaded or left out", async () => {
    const message = async (over: Parameters<typeof setup>[0]) => (await setup(over)).manager.get("widgets/sprocket.md")!.diagnostics.filter((d) => d.code === "trait-unresolved").map((d) => `${d.severity}: ${d.message}`);
    const found = "warning: 'widget' uses trait 'dated', which no ontology of the chain of 'widgets' defines. Defined by 'shared-traits': the chain has to extend an ontology to use its traits (§10.8.7).";
    expect(await message({ settings: { ontologyScope: "vault" } })).toEqual([found]);
    expect(await message({})).toEqual([found]);
    const none = ["warning: 'widget' uses trait 'dated', which no ontology of the chain of 'widgets' defines."];
    const cached = ["mif-base", "base-things", "parts", "widgets", "gadgets"];
    expect(await message({ settings: { ontologyScope: "vault" }, cached })).toEqual(none);
    expect(await message({ cached })).toEqual(none);
  });

  it("loads the ontology that defines the trait once the bundle carries one that extends it", async () => {
    const own = CACHED.widgets!.replace(/extends: \[(.*)\]/, "extends: [$1, shared-traits]");
    expect(own).not.toBe(CACHED.widgets);
    const v = await setup({ settings: { ontologyScope: "vault" }, dot: { ".mif/ontologies/widgets.ontology.yaml": own } });
    expect(v.loaded()).toEqual(["base-things", "mif-base", "parts", "shared-traits", "widgets"]);
    expect(v.codes("widgets/sprocket.md")).toEqual([]);
    expect(v.manager.ontologyStatus("")!.selection.leftOut).toEqual(["gadgets"]);
    expect(v.manager.ontologyStatus("")!.selection.loaded.find((o) => o.id === "shared-traits")).toMatchObject({ from: "cache", reasons: ["extended"] });
  });

  it("loads an ontology the moment a note declares it, and lets it go when no note does", async () => {
    const v = await setup({ settings: { ontologyScope: "vault" } });
    expect(v.loaded()).not.toContain("gadgets");
    await v.edit("widgets/plain.md", concept(2, "Plain thing", { ontology: "gadgets", entityType: "gadget" }));
    // Checked against the ontology it declares at once, not as unknown.
    expect(v.loaded()).toContain("gadgets");
    expect(v.codes("widgets/plain.md")).toEqual([]);
    v.manager.rebuildIndexes();
    expect(v.loaded()).toEqual(["base-things", "gadgets", "mif-base", "parts", "widgets"]);
    await v.edit("widgets/plain.md", concept(2, "Plain thing"));
    expect(v.loaded()).toContain("gadgets");
    v.manager.rebuildIndexes();
    expect(v.loaded()).toEqual(["base-things", "mif-base", "parts", "widgets"]);
    // The last note that declared the chain goes: only the default is left.
    await v.edit("widgets/sprocket.md", concept(1, "Sprocket"));
    v.manager.rebuildIndexes();
    expect(v.loaded()).toEqual(["mif-base"]);
    expect(v.manager.ontologyStatus("")!.selection.leftOut).toEqual(["base-things", "gadgets", "parts", "shared-traits", "widgets"]);
  });

  it("never reports a declared, cached ontology as unknown under either scope", async () => {
    for (const scope of ["all", "vault"] as const) {
      const v = await setup({
        settings: { ontologyScope: scope },
        notes: Object.fromEntries(["widgets", "gadgets", "parts", "base-things", "shared-traits", "mif-base"].map((id, i) => [`n${i}.md`, concept(i + 1, `Note ${i}`, { ontology: id })])),
      });
      for (let i = 0; i < 6; i++) expect(v.codes(`n${i}.md`), `${scope} n${i}`).not.toContain("error ontology-not-found");
      expect(v.loaded()).toEqual(["base-things", "gadgets", "mif-base", "parts", "shared-traits", "widgets"]);
    }
  });

  it("still reports an ontology that is declared and nowhere, and names it in the status", async () => {
    const v = await setup({ settings: { ontologyScope: "vault" }, notes: { "a.md": concept(1, "A", { ontology: "never-heard-of" }) } });
    expect(v.codes("a.md")).toEqual(["error ontology-not-found"]);
    expect(v.manager.ontologyStatus("")!.selection.missing).toEqual(["never-heard-of"]);
  });

  it("follows a change of the setting, of the default ontology, and of the cache", async () => {
    const v = await setup();
    expect(v.loaded()).toHaveLength(6);
    v.settings.ontologyScope = "vault";
    v.manager.refreshCorpora();
    expect(v.loaded()).toEqual(["base-things", "mif-base", "parts", "widgets"]);
    expect(v.codes("widgets/sprocket.md")).toEqual(["warning trait-unresolved"]);
    v.settings.defaultOntology = "gadgets";
    v.manager.refreshCorpora();
    expect(v.loaded()).toEqual(["base-things", "gadgets", "parts", "widgets"]);
    v.settings.defaultOntology = "";
    v.manager.refreshCorpora();
    expect(v.loaded()).toEqual(["base-things", "parts", "widgets"]);
    await v.store.clearCache();
    v.manager.refreshCorpora();
    expect(v.loaded()).toEqual([]);
    v.settings.ontologyScope = "all";
    v.manager.refreshCorpora();
    expect(v.loaded()).toEqual([]);
  });

  it("is set per bundle by the vault file, which wins over the device", async () => {
    const v = await setup({
      roots: ["a", "b"],
      notes: { "a/one.md": concept(1, "One", { ontology: "gadgets" }), "b/two.md": concept(2, "Two", { ontology: "gadgets" }) },
      dot: { "a/.mif/config.yaml": "obsidian_mif:\n  retrieval:\n    ontologyScope: vault\n" },
    });
    expect(v.loaded("a")).toEqual(["gadgets", "mif-base"]);
    expect(v.loaded("b")).toHaveLength(6);
    expect(v.manager.ontologyStatus("a")).toMatchObject({ scope: "vault", source: "vault" });
    expect(v.manager.ontologyStatus("b")).toMatchObject({ scope: "all", source: "default" });
    // Another device, set the other way round, loads the same for the bundle whose file says so.
    v.settings.ontologyScope = "vault";
    v.manager.refreshCorpora();
    expect(v.loaded("a")).toEqual(["gadgets", "mif-base"]);
    expect(v.loaded("b")).toEqual(["gadgets", "mif-base"]);
    expect(v.manager.ontologyStatus("b")).toMatchObject({ scope: "vault", source: "device" });
    // A bundle's corpus follows its own concepts only.
    await v.edit("b/two.md", concept(2, "Two", { ontology: "widgets" }));
    v.manager.rebuildIndexes();
    expect(v.loaded("a")).toEqual(["gadgets", "mif-base"]);
    expect(v.loaded("b")).toEqual(["base-things", "mif-base", "parts", "widgets"]);
    expect(v.manager.ontologyStatus("zzz")).toBeUndefined();
  });

  it("keeps the scope when the bundle files are read again", async () => {
    const v = await setup({ settings: { ontologyScope: "vault" } });
    await v.manager.reloadBundleFiles();
    expect(v.loaded()).toEqual(["base-things", "mif-base", "parts", "widgets"]);
    await v.manager.rescan();
    expect(v.loaded()).toEqual(["base-things", "mif-base", "parts", "widgets"]);
  });

  it("reports per bundle through the MCP host what is loaded, from where, and how many were left out", async () => {
    const v = await setup({ settings: { ontologyScope: "vault" }, dot: { ".mif/ontologies/house-rules.ontology.yaml": yaml("house-rules", { version: "0.3.0" }) } });
    expect(v.host.ontologyScopes([""])).toEqual([
      {
        bundle: "",
        scope: "vault",
        scope_source: "device",
        loaded: [
          { id: "base-things", version: "1.0.0", source: "cache", reasons: ["extended"] },
          { id: "house-rules", version: "0.3.0", source: "bundle", reasons: ["bundle-file"] },
          { id: "mif-base", version: "1.0.0", source: "cache", reasons: ["default"] },
          { id: "parts", version: "1.0.0", source: "cache", reasons: ["extended"] },
          { id: "widgets", version: "1.0.0", source: "cache", reasons: ["declared"] },
        ],
        left_out: 2,
        left_out_ids: ["gadgets", "shared-traits"],
        missing: [],
        text: expect.stringContaining('Ontology scope "vault": only the ontologies the vault uses are loaded. Loaded (5): '),
      },
    ]);
    expect(v.host.ontologyScopes(["nope"])).toEqual([]);
    expect(v.host.retrievalSettings([""])[0]!.settings.ontologyScope).toEqual({ value: "vault", source: "device" });
  });
});
