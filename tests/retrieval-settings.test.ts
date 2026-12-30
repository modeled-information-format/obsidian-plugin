// Retrieval settings that travel with the vault: how a bundle's
// `.mif/config.yaml` and this device's settings resolve to the values in
// force, how the block is written without disturbing the rest of the file,
// and that every reader in the manager takes the resolved value.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import {
  accessCleanLines, loadYaml, resolveRetrieval, RETRIEVAL_DEFAULTS, RETRIEVAL_KEY_NAMES, retrievalLine, retrievalValueProblem, retrievalWriteLines,
  validateBundleConfig, vaultBlockOf, vaultOverride, writeRetrievalBlock, type RetrievalValues,
} from "../src/engine";
import { MifManager } from "../src/manager";
import { DEFAULT_SETTINGS, loadSettings, type MifSettings } from "../src/settings";
import { installDom } from "./support/dom";
import { memoryAdapter, memoryApp } from "./support/obsidian-stub";

const block = (retrieval: Record<string, unknown>) => ({ retrieval });

describe("the list of retrieval settings", () => {
  it("has the same built-in values as the device settings", () => {
    for (const key of RETRIEVAL_KEY_NAMES) expect(DEFAULT_SETTINGS[key], key).toBe(RETRIEVAL_DEFAULTS[key]);
    expect(loadSettings(null).embeddingModel).toBe("");
    expect(loadSettings({ embeddingModel: "  widget-embed-v1 " }).embeddingModel).toBe("widget-embed-v1");
    expect(loadSettings({ embeddingModel: 7 }).embeddingModel).toBe("");
  });

  it("names nothing that belongs to one device", () => {
    for (const key of ["mcpToken", "mcpPort", "mcpEnabled", "mifCliPath", "explorerBadges", "pinnedActions", "foldFrontmatter", "bundleRoots"]) expect(RETRIEVAL_KEY_NAMES).not.toContain(key);
  });

  it("checks a value against its setting", () => {
    expect(retrievalValueProblem("freshThreshold", 0.8)).toBeUndefined();
    expect(retrievalValueProblem("freshThreshold", 1)).toBeUndefined();
    expect(retrievalValueProblem("freshThreshold", 0)).toMatch(/above 0 and at most 1/);
    expect(retrievalValueProblem("ageingThreshold", 0)).toBeUndefined();
    expect(retrievalValueProblem("duplicateThreshold", 1.2)).toMatch(/from 0 to 1, not 1.2/);
    expect(retrievalValueProblem("duplicateThreshold", "0.5")).toMatch(/must be a number, not "0.5"/);
    expect(retrievalValueProblem("similarThreshold", Number.NaN)).toMatch(/must be a number/);
    expect(retrievalValueProblem("accessTracking", "yes")).toMatch(/true or false, not "yes"/);
    expect(retrievalValueProblem("accessTracking", false)).toBeUndefined();
    expect(retrievalValueProblem("embeddingModel", "")).toBeUndefined();
    expect(retrievalValueProblem("embeddingModel", ["a"])).toMatch(/must be text, not a list/);
    expect(retrievalValueProblem("embeddingModel", "x".repeat(201))).toMatch(/at most 200/);
  });
});

describe("resolving a bundle's retrieval settings", () => {
  it("with nothing in the vault file gives this device's values, and calls an unchanged one the default", () => {
    for (const vault of [undefined, null, {}, block({})]) {
      const r = resolveRetrieval(DEFAULT_SETTINGS, vault);
      expect(r.values).toEqual(RETRIEVAL_DEFAULTS);
      expect(r.problems).toEqual([]);
      for (const key of RETRIEVAL_KEY_NAMES) expect(r.settings[key], key).toEqual({ value: RETRIEVAL_DEFAULTS[key], source: "default" });
    }
    const device = { ...DEFAULT_SETTINGS, freshThreshold: 0.9, accessTracking: true, embeddingModel: "widget-embed-v1" };
    const r = resolveRetrieval(device);
    expect(r.settings.freshThreshold).toEqual({ value: 0.9, source: "device" });
    expect(r.settings.accessTracking).toEqual({ value: true, source: "device" });
    expect(r.settings.embeddingModel).toEqual({ value: "widget-embed-v1", source: "device" });
    expect(r.settings.ageingThreshold).toEqual({ value: 0.5, source: "default" });
    // Every key: the value in force is exactly the device's.
    for (const key of RETRIEVAL_KEY_NAMES) expect(r.values[key], key).toBe(device[key]);
  });

  it("lets the vault file win, key by key", () => {
    const device = { ...DEFAULT_SETTINGS, freshThreshold: 0.9, duplicateThreshold: 0.7, backgroundIngest: true };
    const r = resolveRetrieval(device, block({ freshThreshold: 0.6, ageingThreshold: 0.3, backgroundIngest: false, writeEmbeddingReference: false, embeddingModel: " widget-embed-v1 ", accessTracking: true }));
    expect(r.problems).toEqual([]);
    expect(r.settings.freshThreshold).toEqual({ value: 0.6, source: "vault" });
    expect(r.settings.ageingThreshold).toEqual({ value: 0.3, source: "vault" });
    expect(r.settings.backgroundIngest).toEqual({ value: false, source: "vault" });
    expect(r.settings.writeEmbeddingReference).toEqual({ value: false, source: "vault" });
    expect(r.settings.embeddingModel).toEqual({ value: "widget-embed-v1", source: "vault" });
    expect(r.settings.accessTracking).toEqual({ value: true, source: "vault" });
    expect(r.settings.duplicateThreshold).toEqual({ value: 0.7, source: "device" });
    expect(r.settings.similarThreshold).toEqual({ value: 0.55, source: "default" });
    // A vault value equal to the default is still the vault's.
    expect(resolveRetrieval(DEFAULT_SETTINGS, block({ mislinkThreshold: 0.1 })).settings.mislinkThreshold).toEqual({ value: 0.1, source: "vault" });
  });

  it("reports a bad vault value and falls back to this device's", () => {
    const device = { ...DEFAULT_SETTINGS, duplicateThreshold: 0.7 };
    const r = resolveRetrieval(device, block({ duplicateThreshold: "high", similarThreshold: 2, accessTracking: "on", embeddingModel: 3, speed: "fast", mislinkThreshold: 0.2 }));
    expect(r.settings.duplicateThreshold).toEqual({ value: 0.7, source: "device" });
    expect(r.settings.similarThreshold).toEqual({ value: 0.55, source: "default" });
    expect(r.settings.accessTracking).toEqual({ value: false, source: "default" });
    expect(r.settings.embeddingModel).toEqual({ value: "", source: "default" });
    expect(r.settings.mislinkThreshold).toEqual({ value: 0.2, source: "vault" });
    expect(r.problems.map((p) => p.path).sort()).toEqual([
      "/obsidian_mif/retrieval/accessTracking",
      "/obsidian_mif/retrieval/duplicateThreshold",
      "/obsidian_mif/retrieval/embeddingModel",
      "/obsidian_mif/retrieval/similarThreshold",
      "/obsidian_mif/retrieval/speed",
    ]);
    expect(r.problems.find((p) => p.path.endsWith("/speed"))!.message).toMatch(/is not a retrieval setting/);
    expect(r.problems.find((p) => p.path.endsWith("/similarThreshold"))!.message).toMatch(/from 0 to 1, not 2; this device's setting is used/);
  });

  it("reports a block of the wrong shape and uses this device's values throughout", () => {
    for (const [vault, path] of [["yes", "/obsidian_mif"], [["a"], "/obsidian_mif"], [{ retrieval: [1] }, "/obsidian_mif/retrieval"], [{ retrieval: "fast" }, "/obsidian_mif/retrieval"]] as const) {
      const r = resolveRetrieval(DEFAULT_SETTINGS, vault);
      expect(r.values).toEqual(RETRIEVAL_DEFAULTS);
      expect(r.problems.map((p) => p.path)).toEqual([path]);
    }
    const r = resolveRetrieval(DEFAULT_SETTINGS, { retrieval: { freshThreshold: 0.8 }, retreival: {} });
    expect(r.settings.freshThreshold.source).toBe("vault");
    expect(r.problems).toEqual([{ path: "/obsidian_mif/retreival", message: "is not a key this plugin reads here; it reads retrieval, process_diagram" }]);
  });

  it("keeps the two freshness bands in order: a vault value that breaks it gives way", () => {
    // The file raises ageing above this device's fresh.
    const a = resolveRetrieval(DEFAULT_SETTINGS, block({ ageingThreshold: 0.8 }));
    expect(a.settings.ageingThreshold).toEqual({ value: 0.5, source: "default" });
    expect(a.settings.freshThreshold).toEqual({ value: 0.75, source: "default" });
    expect(a.problems).toHaveLength(1);
    expect(a.problems[0]!.message).toMatch(/ageingThreshold \(0.8\) must be below freshThreshold \(0.75\)/);
    // Both from the file, in the wrong order: both give way.
    const b = resolveRetrieval({ ...DEFAULT_SETTINGS, freshThreshold: 0.9 }, block({ freshThreshold: 0.4, ageingThreshold: 0.6 }));
    expect(b.values).toMatchObject({ freshThreshold: 0.9, ageingThreshold: 0.5 });
    expect(b.problems.map((p) => p.path)).toEqual(["/obsidian_mif/retrieval/freshThreshold", "/obsidian_mif/retrieval/ageingThreshold"]);
    // In order: both hold.
    expect(resolveRetrieval(DEFAULT_SETTINGS, block({ freshThreshold: 0.9, ageingThreshold: 0.8 })).problems).toEqual([]);
  });

  it("takes the default for a device value that cannot be the setting's", () => {
    const r = resolveRetrieval({ freshThreshold: "0.9", accessTracking: 1 });
    expect(r.values).toEqual(RETRIEVAL_DEFAULTS);
  });

  it("reads the block out of a parsed configuration file", () => {
    expect(vaultBlockOf(loadYaml("namespaces: {}\nobsidian_mif:\n  retrieval:\n    freshThreshold: 0.8\n"))).toEqual({ retrieval: { freshThreshold: 0.8 } });
    expect(vaultBlockOf(loadYaml("namespaces: {}\n"))).toBeUndefined();
    expect(vaultBlockOf(null)).toBeUndefined();
  });

  it("is allowed by the bundle configuration schema", () => {
    expect(validateBundleConfig(loadYaml("obsidian_mif:\n  retrieval:\n    freshThreshold: 0.8\n"))).toEqual([]);
  });

  it("says every setting, its value and its source on one line", () => {
    const line = retrievalLine(resolveRetrieval({ ...DEFAULT_SETTINGS, duplicateThreshold: 0.7 }, block({ freshThreshold: 0.8, embeddingModel: "widget-embed-v1" })));
    expect(line).toContain("freshThreshold 0.8 (vault file)");
    expect(line).toContain("duplicateThreshold 0.7 (this device)");
    expect(line).toContain("ageingThreshold 0.5 (default)");
    expect(line).toContain('embeddingModel "widget-embed-v1" (vault file)');
    expect(retrievalLine(resolveRetrieval(DEFAULT_SETTINGS))).toContain("embeddingModel not set (default)");
    for (const key of RETRIEVAL_KEY_NAMES) expect(line).toContain(`${key} `);
  });
});

describe("one control for several bundles", () => {
  const b = (root: string, value: number | boolean | string, source: "vault" | "device" | "default") => ({ root, file: `${root ? `${root}/` : ""}.mif/config.yaml`, value, source });
  it("says nothing when no file sets the value", () => {
    expect(vaultOverride([b("", 0.75, "default"), b("team", 0.75, "default")])).toEqual({ locked: false, note: "" });
    expect(vaultOverride([])).toEqual({ locked: false, note: "" });
  });
  it("is locked, with the value, when every bundle's file sets the same one", () => {
    const one = vaultOverride([b("", 0.8, "vault")]);
    expect(one).toMatchObject({ locked: true, value: 0.8 });
    expect(one.note).toBe("Set to 0.8 by the vault configuration file .mif/config.yaml; the setting here is not used. Change it in the file, then run “Reload bundle configuration”.");
    const two = vaultOverride([b("", true, "vault"), b("team", true, "vault")]);
    expect(two).toMatchObject({ locked: true, value: true });
    expect(two.note).toContain(".mif/config.yaml, team/.mif/config.yaml");
  });
  it("says so plainly when the files disagree, and gives no single value", () => {
    const o = vaultOverride([b("", 0.8, "vault"), b("team", 0.6, "vault")]);
    expect(o.locked).toBe(true);
    expect(o.value).toBeUndefined();
    expect(o.note).toContain("the bundles differ: the vault bundle uses 0.8 from .mif/config.yaml; bundle \"team\" uses 0.6 from team/.mif/config.yaml");
  });
  it("stays open when some bundle still uses this device's value, and says which", () => {
    const o = vaultOverride([b("", 0.8, "vault"), b("team", 0.75, "default")]);
    expect(o.locked).toBe(false);
    expect(o.value).toBeUndefined();
    expect(o.note).toBe('The bundles differ: the vault bundle uses 0.8 from .mif/config.yaml; bundle "team" uses the setting here (0.75).');
  });
});

describe("writing the block into a configuration file", () => {
  const VALUES: Partial<RetrievalValues> = { freshThreshold: 0.8, ageingThreshold: 0.4, accessTracking: true, embeddingModel: "widget-embed-v1" };
  const CONFIG = `# Widget team bundle. Keep the comments.
namespaces:
  wd: https://example.test/widgets#   # trailing comment

relationship_types:
  - name: wd:fits-into      # custom type
    inverse: wd:holds
    description: "A part fits into an assembly"

reserved_prefixes: [wd, gz]
`;
  const read = (out: ReturnType<typeof writeRetrievalBlock>) => {
    if ("refused" in out) throw new Error(out.refused);
    return out;
  };
  const retrievalOf = (text: string) => (loadYaml(text) as { obsidian_mif: { retrieval: Record<string, unknown> } }).obsidian_mif.retrieval;

  it("creates the file's text when there is none", () => {
    for (const before of [undefined, ""]) {
      const out = read(writeRetrievalBlock(before, VALUES));
      expect(out.text).toBe('obsidian_mif:\n  retrieval:\n    freshThreshold: 0.8\n    ageingThreshold: 0.4\n    accessTracking: true\n    embeddingModel: "widget-embed-v1"\n');
      expect(out.written).toEqual(VALUES);
    }
    expect(read(writeRetrievalBlock("# only a comment\n", { accessTracking: false })).text).toBe("# only a comment\nobsidian_mif:\n  retrieval:\n    accessTracking: false\n");
  });

  it("adds the block after everything else and leaves every other byte as it was", () => {
    const out = read(writeRetrievalBlock(CONFIG, VALUES));
    expect(out.text.startsWith(CONFIG.trimEnd())).toBe(true);
    expect(out.text.slice(0, CONFIG.length - 1)).toBe(CONFIG.slice(0, -1));
    expect(out.text.slice(CONFIG.length - 1)).toBe('\nobsidian_mif:\n  retrieval:\n    freshThreshold: 0.8\n    ageingThreshold: 0.4\n    accessTracking: true\n    embeddingModel: "widget-embed-v1"\n');
    expect(retrievalOf(out.text)).toEqual(VALUES);
    // The rest of the file means what it meant.
    const { obsidian_mif: _, ...rest } = loadYaml(out.text) as Record<string, unknown>;
    expect(rest).toEqual(loadYaml(CONFIG));
    // A file with no final line break gets none added before its own content ends.
    expect(read(writeRetrievalBlock("namespaces:\n  wd: https://example.test/w#", { accessTracking: true })).text).toBe("namespaces:\n  wd: https://example.test/w#\nobsidian_mif:\n  retrieval:\n    accessTracking: true");
  });

  it("changes only the values of settings already in the block, keeping comments, order, and the settings it was not given", () => {
    const before = `${CONFIG}obsidian_mif:
  # shared by every device
  retrieval:
    similarThreshold: 0.6   # tuned for short notes
    freshThreshold: 0.7 # was 0.75
    accessTracking: false

    speed: fast
# the end
`;
    const out = read(writeRetrievalBlock(before, VALUES));
    expect(out.text).toBe(`${CONFIG}obsidian_mif:
  # shared by every device
  retrieval:
    similarThreshold: 0.6   # tuned for short notes
    freshThreshold: 0.8 # was 0.75
    accessTracking: true

    speed: fast
    ageingThreshold: 0.4
    embeddingModel: "widget-embed-v1"
# the end
`);
    // Writing the same values again changes nothing at all.
    expect(read(writeRetrievalBlock(out.text, VALUES)).text).toBe(out.text);
  });

  it("fills an empty block, and adds the map to a block that has other keys", () => {
    expect(read(writeRetrievalBlock("a: 1\nobsidian_mif:\nb: 2\n", { accessTracking: true })).text).toBe("a: 1\nobsidian_mif:\n  retrieval:\n    accessTracking: true\nb: 2\n");
    expect(read(writeRetrievalBlock("a: 1\nobsidian_mif: {}\nb: 2\n", { accessTracking: true })).text).toBe("a: 1\nobsidian_mif:\n  retrieval:\n    accessTracking: true\nb: 2\n");
    expect(read(writeRetrievalBlock("obsidian_mif:\n  retrieval:   # settings\nb: 2\n", { accessTracking: true })).text).toBe("obsidian_mif:\n  retrieval:\n    accessTracking: true   # settings\nb: 2\n");
    expect(read(writeRetrievalBlock("obsidian_mif:\n    other: 1 # kept\nb: 2\n", { mislinkThreshold: 0.2 })).text).toBe("obsidian_mif:\n    other: 1 # kept\n    retrieval:\n      mislinkThreshold: 0.2\nb: 2\n");
  });

  it("handles a value written as nothing, as a null, or over several lines", () => {
    expect(read(writeRetrievalBlock("obsidian_mif:\n  retrieval: ~\nb: 2\n", { accessTracking: true })).text).toBe("obsidian_mif:\n  retrieval:\n    accessTracking: true\nb: 2\n");
    expect(read(writeRetrievalBlock("obsidian_mif:\n  retrieval:\n    freshThreshold:   # to be decided\n    accessTracking: null\n", { freshThreshold: 0.8, accessTracking: true })).text).toBe(
      "obsidian_mif:\n  retrieval:\n    freshThreshold: 0.8   # to be decided\n    accessTracking: true\n",
    );
    // The last entry of the block is a nested map: new settings go after all of it.
    expect(read(writeRetrievalBlock("obsidian_mif:\n  retrieval:\n    notes:\n      a: 1\n      b:\n        - x\nz: 1\n", { accessTracking: true })).text).toBe(
      "obsidian_mif:\n  retrieval:\n    notes:\n      a: 1\n      b:\n        - x\n    accessTracking: true\nz: 1\n",
    );
    // The file's last top-level value spans lines and has a comment after it.
    expect(read(writeRetrievalBlock("---\nnotes: |\n  line one\n  line two\n# after\n", { accessTracking: true })).text).toBe("---\nnotes: |\n  line one\n  line two\nobsidian_mif:\n  retrieval:\n    accessTracking: true\n# after\n");
  });

  it("replaces a value of the wrong shape", () => {
    const out = read(writeRetrievalBlock("obsidian_mif:\n  retrieval:\n    freshThreshold: [1, 2]\n    accessTracking: 'yes'\n", { freshThreshold: 0.8, accessTracking: true }));
    expect(out.text).toBe("obsidian_mif:\n  retrieval:\n    freshThreshold: 0.8\n    accessTracking: true\n");
  });

  it("keeps Windows line endings", () => {
    const out = read(writeRetrievalBlock("a: 1\r\nb: 2\r\n", { accessTracking: true }));
    expect(out.text).toBe("a: 1\r\nb: 2\r\nobsidian_mif:\r\n  retrieval:\r\n    accessTracking: true\r\n");
  });

  it("writes nothing when given nothing, and leaves out what it was not given", () => {
    expect(read(writeRetrievalBlock(CONFIG, {})).text).toBe(CONFIG);
    expect(read(writeRetrievalBlock(undefined, { accessTracking: true })).text).not.toContain("embeddingModel");
  });

  it("refuses, changing nothing, a file it cannot add to safely", () => {
    expect(writeRetrievalBlock("a: [1, 2\n", VALUES)).toMatchObject({ refused: expect.stringContaining("not valid YAML") });
    expect(writeRetrievalBlock("- a\n- b\n", VALUES)).toMatchObject({ refused: expect.stringContaining("top level") });
    expect(writeRetrievalBlock("{a: 1}\n", VALUES)).toMatchObject({ refused: expect.stringContaining("top level") });
    expect(writeRetrievalBlock("obsidian_mif: {retrieval: {freshThreshold: 0.7}}\n", VALUES)).toMatchObject({ refused: expect.stringContaining("between braces") });
    expect(writeRetrievalBlock("obsidian_mif:\n  retrieval: {freshThreshold: 0.7}\n", VALUES)).toMatchObject({ refused: expect.stringContaining("between braces") });
    expect(writeRetrievalBlock("obsidian_mif: fast\n", VALUES)).toMatchObject({ refused: expect.stringContaining("not a map") });
    expect(writeRetrievalBlock("obsidian_mif:\n  retrieval: fast\n", VALUES)).toMatchObject({ refused: expect.stringContaining("not a map of settings") });
    expect(writeRetrievalBlock(undefined, { freshThreshold: 7 })).toMatchObject({ refused: expect.stringContaining("freshThreshold must be above 0") });
  });

  it("lists what a write names", () => {
    expect(retrievalWriteLines(VALUES)).toEqual(["freshThreshold: 0.8", "ageingThreshold: 0.4", "accessTracking: true", 'embeddingModel: "widget-embed-v1"']);
  });
});

// --- the manager ------------------------------------------------------------------------

const WIDGET_ID = "11111111-2222-4333-8444-555555555555";
const GADGET_ID = "66666666-7777-4888-8999-aaaaaaaaaaaa";

/** A concept that decays: half its strength every 30 days. */
const decaying = (id: string, title: string, extra = "") => `---
id: ${id}
type: semantic
created: 2026-01-01T00:00:00Z
namespace: _semantic/widgets
title: ${title}
temporal:
  "@type": TemporalMetadata
  recordedAt: 2026-01-01T00:00:00Z
  decay:
    model: exponential
    halfLife: P30D
${extra}---
# ${title}

A ${title.toLowerCase()} is a made-up part.
`;

const config = (retrieval: Record<string, unknown>) => `obsidian_mif:\n  retrieval:\n${Object.entries(retrieval).map(([k, v]) => `    ${k}: ${JSON.stringify(v)}\n`).join("")}`;

async function setup(opts: { settings?: Partial<MifSettings>; dot?: Record<string, string>; notes?: Record<string, string> } = {}) {
  const v = memoryApp(opts.notes ?? { "widgets/widget.md": decaying(WIDGET_ID, "Widget"), "plain.md": "Just a note.\n" });
  const dotFiles = new Map<string, string>(Object.entries(opts.dot ?? {}));
  (v.app.vault as { adapter: unknown }).adapter = memoryAdapter(dotFiles);
  const settings: MifSettings = { ...DEFAULT_SETTINGS, ...opts.settings };
  const manager = new MifManager(v.app as never, () => settings);
  await manager.loadBundles();
  await manager.scanAll();
  manager.rebuildIndexes();
  return { ...v, dotFiles, settings, manager, notes: () => Object.fromEntries(v.texts) };
}

describe("a bundle's retrieval settings in the manager", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    // 30 days after the concept was recorded: its strength is one half.
    vi.setSystemTime(new Date("2026-01-31T00:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("with nothing in the vault file are this device's, for every setting and every reader", async () => {
    const device: Partial<MifSettings> = { freshThreshold: 0.9, ageingThreshold: 0.6, duplicateThreshold: 0.7, similarThreshold: 0.65, mislinkThreshold: 0.2, accessTracking: true, accessReinforcesFreshness: false, backgroundIngest: true, writeEmbeddingReference: false, embeddingModel: "widget-embed-v1", contextLines: true, keywordFusion: true, relationshipExpansion: true, ontologyScope: "vault" };
    const files: Array<Record<string, string>> = [{}, { ".mif/config.yaml": "namespaces:\n  wd: https://example.test/widgets#\n" }];
    for (const dot of files) {
      const v = await setup({ settings: device, dot });
      const r = v.manager.retrieval("");
      for (const key of RETRIEVAL_KEY_NAMES) expect(r.settings[key], key).toEqual({ value: device[key], source: "device" });
      expect(v.manager.thresholds("")).toEqual({ fresh: 0.9, ageing: 0.6 });
      expect(v.manager.similarity("")).toEqual({ duplicate: 0.7, similar: 0.65, mislink: 0.2 });
      expect(v.manager.accessStatus("")).toMatchObject({ tracking: true, reinforcesFreshness: false });
      expect(v.manager.retrievalFor("widgets/widget.md")).toEqual(r.values);
      expect(v.manager.bundleInfo("")!.configIssues).toEqual([]);
    }
    const plain = await setup();
    for (const key of RETRIEVAL_KEY_NAMES) expect(plain.manager.retrieval("").settings[key], key).toEqual({ value: DEFAULT_SETTINGS[key], source: "default" });
    expect(plain.manager.freshnessOf("widgets/widget.md")!.state).toBe("ageing");
  });

  it("change what freshness says when the vault file sets the bands", async () => {
    // Strength one half: "ageing" by the default bands (fresh 0.75, ageing 0.5).
    const v = await setup({ dot: { ".mif/config.yaml": config({ freshThreshold: 0.45, ageingThreshold: 0.2 }) } });
    expect(v.manager.thresholds("")).toEqual({ fresh: 0.45, ageing: 0.2 });
    expect(v.manager.freshnessOf("widgets/widget.md")!.state).toBe("fresh");
    expect(v.manager.get("widgets/widget.md")!.diagnostics.map((d) => d.code)).not.toContain("temporal-ageing");
    // The device's own settings no longer matter for these keys.
    v.settings.freshThreshold = 0.99;
    v.settings.ageingThreshold = 0.9;
    expect(v.manager.freshnessOf("widgets/widget.md")!.state).toBe("fresh");

    const strict = await setup({ dot: { ".mif/config.yaml": config({ freshThreshold: 0.95, ageingThreshold: 0.9 }) } });
    expect(strict.manager.freshnessOf("widgets/widget.md")!.state).toBe("stale");
  });

  it("are each bundle's own when two bundles have different files", async () => {
    const v = await setup({
      settings: { bundleRoots: ["team", "lab"], duplicateThreshold: 0.6 },
      notes: { "team/widget.md": decaying(WIDGET_ID, "Widget"), "lab/gadget.md": decaying(GADGET_ID, "Gadget") },
      dot: { "team/.mif/config.yaml": config({ freshThreshold: 0.45, ageingThreshold: 0.2, duplicateThreshold: 0.9, accessTracking: true }), "lab/.mif/config.yaml": config({ similarThreshold: 0.3 }) },
    });
    expect(v.manager.freshnessOf("team/widget.md")!.state).toBe("fresh");
    expect(v.manager.freshnessOf("lab/gadget.md")!.state).toBe("ageing");
    expect(v.manager.similarity("team")).toEqual({ duplicate: 0.9, similar: 0.55, mislink: 0.1 });
    expect(v.manager.similarity("lab")).toEqual({ duplicate: 0.6, similar: 0.3, mislink: 0.1 });
    expect(v.manager.retrieval("lab").settings.duplicateThreshold).toEqual({ value: 0.6, source: "device" });
    expect(v.manager.retrievalFor("team/widget.md").duplicateThreshold).toBe(0.9);
    expect(v.manager.retrievalFor("lab/gadget.md").duplicateThreshold).toBe(0.6);
    expect(v.manager.retrievalAcross("duplicateThreshold")).toEqual([
      { root: "team", file: "team/.mif/config.yaml", value: 0.9, source: "vault" },
      { root: "lab", file: "lab/.mif/config.yaml", value: 0.6, source: "device" },
    ]);
    // Access is tracked where the bundle's file says so, and nowhere else.
    expect(v.manager.noteAccess("team/widget.md")).toBe(true);
    expect(v.manager.noteAccess("lab/gadget.md")).toBe(false);
    expect(v.manager.accessStatus("team").tracking).toBe(true);
    expect(v.manager.accessStatus("lab").tracking).toBe(false);
    await v.manager.access.flush();
    expect([...v.dotFiles.keys()].filter((p) => p.includes("/local/")).sort()).toEqual(["team/.mif/local/.gitignore", "team/.mif/local/access.json"]);
    // A path outside every bundle, and a root that is no bundle, get this device's settings.
    expect(v.manager.retrievalFor("elsewhere/x.md").duplicateThreshold).toBe(0.6);
    expect(v.manager.retrieval("nowhere").settings.duplicateThreshold.source).toBe("device");
  });

  it("let the vault file turn access tracking off for a device that has it on, and decide whether reads keep concepts fresh", async () => {
    const off = await setup({ settings: { accessTracking: true }, dot: { ".mif/config.yaml": config({ accessTracking: false }) } });
    expect(off.manager.noteAccess("widgets/widget.md")).toBe(false);
    const on = await setup({ dot: { ".mif/config.yaml": config({ accessTracking: true, accessReinforcesFreshness: false }) } });
    expect(on.manager.noteAccess("widgets/widget.md")).toBe(true);
    // The read is recorded and does not move freshness.
    expect(on.manager.accessOf("widgets/widget.md")).toMatchObject({ count: 1 });
    expect(on.manager.freshnessOf("widgets/widget.md")!.state).toBe("ageing");
    const fresh = await setup({ settings: { accessReinforcesFreshness: false }, dot: { ".mif/config.yaml": config({ accessTracking: true, accessReinforcesFreshness: true }) } });
    expect(fresh.manager.noteAccess("widgets/widget.md")).toBe(true);
    expect(fresh.manager.freshnessOf("widgets/widget.md")!.state).toBe("fresh");
  });

  it("report a bad value as a problem with the bundle's configuration, beside its other problems, and keep the relationship types", async () => {
    const text = `relationship_types:\n  - name: FitsInto\n    namespace: widget\n    description: A part fits into an assembly\n${config({ freshThreshold: 3, speed: 1, similarThreshold: 0.4 })}`;
    const v = await setup({ dot: { ".mif/config.yaml": text } });
    const info = v.manager.bundleInfo("")!;
    expect(info.configIssues).toEqual([
      ".mif/config.yaml/obsidian_mif/retrieval/speed: is not a retrieval setting; the settings are " + RETRIEVAL_KEY_NAMES.join(", "),
      ".mif/config.yaml/obsidian_mif/retrieval/freshThreshold: must be above 0 and at most 1, not 3; this device's setting is used",
    ]);
    expect(info.registry.types.has("widget:fits-into")).toBe(true);
    expect(v.manager.thresholds("")).toEqual({ fresh: 0.75, ageing: 0.5 });
    expect(v.manager.similarity("").similar).toBe(0.4);
  });

  it("report a wrong section about processes too, and nothing when a bundle has none", async () => {
    const at = async (lines: string) => (await setup({ dot: { ".mif/config.yaml": `obsidian_mif:\n${lines}` } })).manager.bundleInfo("")!.configIssues;
    expect(await at("  process_diagram:\n    processes: [workflow]\n    contains: [holds-part]\n")).toEqual([".mif/config.yaml/obsidian_mif/process_diagram/order: must name at least one type"]);
    expect(await at("  process_diagram:\n    processes: [workflow]\n    contains: [holds-part]\n    order: [goes-to]\n")).toEqual([]);
    expect(await at("  retrieval: {}\n")).toEqual([]);
  });

  it("follow the file after a reload, and not before", async () => {
    const v = await setup();
    expect(v.manager.similarity("").duplicate).toBe(0.55);
    v.dotFiles.set(".mif/config.yaml", config({ duplicateThreshold: 0.8 }));
    // Obsidian reports no change in a dot-folder.
    expect(v.manager.similarity("").duplicate).toBe(0.55);
    await v.manager.reloadBundleFiles();
    expect(v.manager.similarity("").duplicate).toBe(0.8);
    v.dotFiles.delete(".mif/config.yaml");
    await v.manager.rescan();
    expect(v.manager.retrieval("").settings.duplicateThreshold).toEqual({ value: 0.55, source: "default" });
  });

  it("know the embedding model only when the settings name one, or the notes name a single one", async () => {
    const embedded = (id: string, title: string, model: string) => decaying(id, title).replace("---\n# ", `embedding:\n  "@type": EmbeddingReference\n  model: ${model}\n  dimensions: 384\n  normalized: true\n---\n# `);
    const none = await setup();
    expect(none.manager.knownEmbeddingModel("")).toBeUndefined();
    expect(none.manager.retrievalToWrite("")).not.toHaveProperty("embeddingModel");
    const one = await setup({ notes: { "a.md": embedded(WIDGET_ID, "Widget", "widget-embed-v1"), "b.md": embedded(GADGET_ID, "Gadget", "widget-embed-v1") } });
    expect(one.manager.knownEmbeddingModel("")).toEqual({ model: "widget-embed-v1", from: "notes" });
    expect(one.manager.retrievalToWrite("").embeddingModel).toBe("widget-embed-v1");
    const two = await setup({ notes: { "a.md": embedded(WIDGET_ID, "Widget", "widget-embed-v1"), "b.md": embedded(GADGET_ID, "Gadget", "widget-embed-v2") } });
    expect(two.manager.knownEmbeddingModel("")).toBeUndefined();
    const set = await setup({ settings: { embeddingModel: "gadget-embed" }, notes: { "a.md": embedded(WIDGET_ID, "Widget", "widget-embed-v1") } });
    expect(set.manager.knownEmbeddingModel("")).toEqual({ model: "gadget-embed", from: "settings" });
  });
});

describe("writing the settings in force to the vault configuration", () => {
  it("creates the file with every setting but an unknown embedding model, and the bundle then reads them from it", async () => {
    const v = await setup({ settings: { freshThreshold: 0.9, accessTracking: true } });
    const notes = v.notes();
    const out = await v.manager.writeRetrieval("");
    expect(out).toMatchObject({ path: ".mif/config.yaml", created: true, changed: true });
    expect(v.dotFiles.get(".mif/config.yaml")).toBe(
      "obsidian_mif:\n  retrieval:\n    freshThreshold: 0.9\n    ageingThreshold: 0.5\n    duplicateThreshold: 0.55\n    similarThreshold: 0.55\n    mislinkThreshold: 0.1\n    accessTracking: true\n    accessReinforcesFreshness: true\n    backgroundIngest: false\n    writeEmbeddingReference: true\n    contextLines: false\n    keywordFusion: false\n    relationshipExpansion: false\n    ontologyScope: \"all\"\n",
    );
    expect([...v.dotFiles.keys()]).toEqual([".mif/config.yaml"]);
    expect(v.notes()).toEqual(notes);
    await v.manager.reloadBundleFiles();
    const r = v.manager.retrieval("");
    for (const key of RETRIEVAL_KEY_NAMES.filter((k) => k !== "embeddingModel")) expect(r.settings[key].source, key).toBe("vault");
    expect(r.settings.embeddingModel).toEqual({ value: "", source: "default" });
    expect(v.manager.bundleInfo("")!.configIssues).toEqual([]);
    // Another device with different settings reads the same values from the file.
    const other = await setup({ settings: { freshThreshold: 0.6, accessTracking: false, duplicateThreshold: 0.99 }, dot: Object.fromEntries(v.dotFiles) });
    expect(other.manager.retrieval("").values).toEqual(r.values);
    // Written again, nothing changes.
    expect(await v.manager.writeRetrieval("")).toMatchObject({ created: false, changed: false });
  });

  it("keeps the rest of an existing file byte for byte, and writes a known model", async () => {
    const before = "# Team bundle\nnamespaces:\n  wd: https://example.test/widgets#  # ours\n\nreserved_prefixes: [wd]\n";
    const v = await setup({ settings: { bundleRoots: ["team"], embeddingModel: "widget-embed-v1", mislinkThreshold: 0.2 }, notes: { "team/widget.md": decaying(WIDGET_ID, "Widget") }, dot: { "team/.mif/config.yaml": before } });
    const out = await v.manager.writeRetrieval("team");
    expect(out).toMatchObject({ path: "team/.mif/config.yaml", created: false, changed: true });
    const after = v.dotFiles.get("team/.mif/config.yaml")!;
    expect(after.startsWith(before)).toBe(true);
    expect(after.slice(before.length)).toContain('    embeddingModel: "widget-embed-v1"\n');
    expect(after.slice(before.length)).toContain("    mislinkThreshold: 0.2\n");
    await v.manager.reloadBundleFiles();
    expect(v.manager.bundleInfo("team")!.reservedPrefixes).toEqual(["wd"]);
    expect(v.manager.retrieval("team").settings.embeddingModel).toEqual({ value: "widget-embed-v1", source: "vault" });
  });

  it("overwrites a bad value in the file with the one in force, and leaves a file it cannot read untouched", async () => {
    const v = await setup({ dot: { ".mif/config.yaml": config({ freshThreshold: 9, similarThreshold: 0.4 }) } });
    await v.manager.writeRetrieval("");
    await v.manager.reloadBundleFiles();
    expect(v.manager.bundleInfo("")!.configIssues).toEqual([]);
    expect(v.manager.retrieval("").values).toMatchObject({ freshThreshold: 0.75, similarThreshold: 0.4 });
    const broken = await setup({ dot: { ".mif/config.yaml": "namespaces: [1, 2\n" } });
    const out = await broken.manager.writeRetrieval("");
    expect(out).toMatchObject({ refused: expect.stringContaining("not valid YAML") });
    expect(broken.dotFiles.get(".mif/config.yaml")).toBe("namespaces: [1, 2\n");
  });
});

describe("removing access fields when bundles differ on tracking", () => {
  it("keeps what it removes only where the bundle tracks access, and says which", async () => {
    const withFields = (id: string, title: string) => decaying(id, title, "  accessCount: 4\n  lastAccessed: 2026-03-01T00:00:00Z\n");
    const v = await setup({
      settings: { bundleRoots: ["team", "lab"] },
      notes: { "team/widget.md": withFields(WIDGET_ID, "Widget"), "lab/gadget.md": withFields(GADGET_ID, "Gadget") },
      dot: { "team/.mif/config.yaml": config({ accessTracking: true }) },
    });
    const rows = await v.manager.removeAccessFields();
    expect(rows).toMatchObject([{ path: "lab/gadget.md", result: "removed", kept: false }, { path: "team/widget.md", result: "removed", kept: true }]);
    expect(v.notes()["team/widget.md"]).not.toContain("accessCount");
    expect(v.notes()["lab/gadget.md"]).not.toContain("accessCount");
    expect(JSON.parse(v.dotFiles.get("team/.mif/local/access.json")!)).toMatchObject({ concepts: { [WIDGET_ID]: { count: 4 } } });
    expect(v.dotFiles.has("lab/.mif/local/access.json")).toBe(false);
    const lines = accessCleanLines(rows, false);
    expect(lines[1]).toContain("on for some bundles and off for others");
    expect(lines).toContain("Removed: lab/gadget.md (accessCount 4, lastAccessed 2026-03-01T00:00:00Z); not kept");
    expect(lines).toContain("Removed: team/widget.md (accessCount 4, lastAccessed 2026-03-01T00:00:00Z); kept");
  });
});

describe("the bundle report", () => {
  it("lists each bundle's retrieval settings with where each comes from, and the file's problems", async () => {
    installDom();
    const { ReportView } = await import("../src/views");
    const v = await setup({
      settings: { bundleRoots: ["team", "lab"], duplicateThreshold: 0.6 },
      notes: { "team/widget.md": decaying(WIDGET_ID, "Widget"), "lab/gadget.md": decaying(GADGET_ID, "Gadget") },
      dot: { "team/.mif/config.yaml": config({ freshThreshold: 0.8, accessTracking: "sometimes" }) },
    });
    (v.app as Record<string, unknown>).workspace = { on: () => ({}), getActiveFile: () => null, iterateAllLeaves: () => {} };
    const host = { manager: v.manager, settings: v.settings, saveSettings: async () => undefined, cli: { unavailable: () => "none", onChange: () => () => {}, revision: 0 } };
    const view = new ReportView({ app: v.app } as never, host as never);
    await (view as unknown as { open(): Promise<void> }).open();
    const lines = Array.from((view as unknown as { contentEl: HTMLElement }).contentEl.querySelectorAll("p")).map((p) => p.textContent!);
    const team = lines.find((l) => l.startsWith('Retrieval settings of bundle "team" (team/.mif/config.yaml): '))!;
    expect(team).toContain("freshThreshold 0.8 (vault file)");
    expect(team).toContain("duplicateThreshold 0.6 (this device)");
    expect(team).toContain("accessTracking false (default)");
    const lab = lines.find((l) => l.startsWith('Retrieval settings of bundle "lab" (lab/.mif/config.yaml): '))!;
    expect(lab).toContain("freshThreshold 0.75 (default)");
    expect(lines).toContain('team/.mif/config.yaml/obsidian_mif/retrieval/accessTracking: must be true or false, not "sometimes"; this device\'s setting is used');
  });
});
