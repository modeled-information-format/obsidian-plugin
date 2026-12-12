// The settings tab: the same rows for an Obsidian that draws definitions and one that does not.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const made: Array<{ name: string; desc: string; heading: boolean }> = [];
/** Every text box and switch a row drew: what it shows, whether it can be changed, and its change handler. */
type Control = { kind: "text" | "toggle" | "dropdown"; value?: unknown; placeholder?: string; disabled: boolean; change?: (v: never) => unknown };
const controls: Control[] = [];

vi.mock("obsidian", async () => {
  const stub = await import("./support/obsidian-stub");
  class Setting {
    row = { name: "", desc: "", heading: false };
    descEl = { createEl: () => ({}) };
    constructor() {
      made.push(this.row);
      const self: unknown = new Proxy(this, { get: (t, k) => (k in t ? (t as Record<string | symbol, unknown>)[k] : () => self) });
      return self as Setting;
    }
    setName(name: string) {
      this.row.name = name;
      return this;
    }
    setDesc(desc: string) {
      this.row.desc = desc;
      return this;
    }
    setHeading() {
      this.row.heading = true;
      return this;
    }
    private control(kind: Control["kind"], cb: (c: unknown) => unknown) {
      const c: Control = { kind, disabled: false };
      controls.push(c);
      const own: Record<string, unknown> = {
        inputEl: { addEventListener: () => undefined },
        setValue: (v: unknown) => ((c.value = v), self),
        setPlaceholder: (v: string) => ((c.placeholder = v), self),
        setDisabled: (v: boolean) => ((c.disabled = v), self),
        onChange: (fn: Control["change"]) => ((c.change = fn), self),
        getValue: () => c.value,
      };
      const self: unknown = new Proxy(own, { get: (t, k) => (k in t ? t[k as string] : () => self) });
      cb(self);
      return this;
    }
    addText(cb: (c: unknown) => unknown) {
      return this.control("text", cb);
    }
    addToggle(cb: (c: unknown) => unknown) {
      return this.control("toggle", cb);
    }
    addDropdown(cb: (c: unknown) => unknown) {
      return this.control("dropdown", cb);
    }
  }
  return { ...stub, Setting };
});

import { resolveRetrieval, RETRIEVAL_KEY_NAMES, type RetrievalKey } from "../src/engine";
import { DEFAULT_SETTINGS } from "../src/settings";
import { installDom } from "./support/dom";

type Def = { name?: string; desc?: string; heading?: string; type?: string; searchable?: boolean; items?: Array<{ name: string; desc: string; render: (s: unknown) => void }> };

/** `vault`: per bundle root, the retrieval settings its configuration file sets. With none given, one bundle whose file sets nothing. */
async function tab(settings = {}, vault: Record<string, Record<string, unknown>> = { "": {} }) {
  const { MifSettingTab } = await import("../src/settingTab");
  const live = { ...DEFAULT_SETTINGS, ...settings };
  const saved: string[] = [];
  const manager = {
    retrievalAcross: (key: RetrievalKey) => Object.entries(vault).map(([root, block]) => ({ root, file: `${root ? `${root}/` : ""}.mif/config.yaml`, ...resolveRetrieval(live, { retrieval: block }).settings[key] })),
    trigger: () => undefined,
    scanAll: async () => undefined,
    bundleRoots: () => Object.keys(vault),
    ontologyStatus: () => undefined,
    refreshCorpora: () => void refreshed.push(live.ontologyScope),
  };
  const refreshed: string[] = [];
  const synced: boolean[] = [];
  const plugin = { settings: live, manager, store: { status: { cached: [] } }, mcp: { status: { state: "off" }, sync: async () => (synced.push(live.mcpGraphTools), { state: "off" }) }, saveSettings: async () => void saved.push(JSON.stringify(live)), reconcileStores: async () => undefined };
  const t = new MifSettingTab({} as never, plugin as never);
  const defs = () => t.getSettingDefinitions() as unknown as Def[];
  /** Draw one row, and give back its description and the controls it drew. */
  const row = async (name: string) => {
    const { Setting } = await import("obsidian");
    const item = defs().flatMap((d) => d.items ?? []).find((i) => i.name === name)!;
    const from = controls.length;
    item.render(new Setting({} as never));
    return { desc: item.desc, controls: controls.slice(from) };
  };
  return { t, defs, row, live, saved, refreshed, synced };
}

describe("settings tab", () => {
  beforeEach(() => {
    installDom();
    made.length = 0;
    controls.length = 0;
  });

  it("gives the same headings, names, and descriptions either way, in the same order", async () => {
    const { t, defs } = await tab();
    const declared = defs().flatMap((d) => (d.type === "group" ? [...(d.heading ? [{ name: d.heading, desc: "", heading: true }] : []), ...d.items!.map((i) => ({ name: i.name, desc: i.desc, heading: false }))] : []));
    (t as unknown as { draw(): void }).draw();
    expect(made).toEqual(declared);
    expect(declared.filter((d) => !d.heading)).toHaveLength(39);
  });

  it("gives every row a name of its own and a description, so that a search can find it", async () => {
    const rows = (await tab()).defs().flatMap((d) => d.items ?? []);
    expect(new Set(rows.map((r) => r.name)).size).toBe(rows.length);
    for (const r of rows) expect(r.desc.length, r.name).toBeGreaterThan(10);
  });

  it("puts nothing secret where a search can read it", async () => {
    const token = "secret-token-0123456789";
    const text = JSON.stringify((await tab({ mcpToken: token, mcpEnabled: true })).defs());
    expect(text).not.toContain(token);
  });

  it("draws every row's controls", async () => {
    const { Setting } = await import("obsidian");
    for (const d of (await tab()).defs()) for (const i of d.items ?? []) expect(() => i.render(new Setting({} as never)), i.name).not.toThrow();
  });

  it("redraws by update where Obsidian has it, and by drawing where it does not", async () => {
    const { t } = await tab();
    const x = t as unknown as { redraw(): void; draw(): void; update?: () => void };
    const draw = vi.spyOn(x, "draw");
    x.redraw();
    expect(draw).toHaveBeenCalledTimes(1);
    x.update = vi.fn();
    x.redraw();
    expect(x.update).toHaveBeenCalledTimes(1);
    expect(draw).toHaveBeenCalledTimes(1);
  });

  it("sets every setting the documentation says it does, except those set elsewhere", () => {
    const src = readFileSync(join(__dirname, "../src/settingTab.ts"), "utf8");
    // Set from the report, the action box, and the keep-open command.
    const elsewhere = new Set(["reportIgnoreExpired", "pinnedActions", "reviewFileWritesAsked", "frontmatterKeptOpen"]);
    for (const key of Object.keys(DEFAULT_SETTINGS)) expect(src.includes(`s.${key}`) || src.includes(`"${key}"`), key).toBe(!elsewhere.has(key));
  });

  describe("a retrieval setting the vault configuration file sets", () => {
    const NOTE = "by the vault configuration file .mif/config.yaml; the setting here is not used. Change it in the file, then run “Reload bundle configuration”.";

    it("is as before when no bundle's file sets it: this device's value, open to change, nothing said", async () => {
      const { row, live, saved } = await tab({ duplicateThreshold: 0.7, accessTracking: true });
      const dup = await row("Duplicate threshold");
      expect(dup.desc).toBe("Cosine similarity, 0 to 1, at or above which a new concept is reported as a likely duplicate of an existing one.");
      expect(dup.controls).toMatchObject([{ kind: "text", value: "0.7", disabled: false }]);
      await dup.controls[0]!.change!("0.8" as never);
      expect(live.duplicateThreshold).toBe(0.8);
      expect(saved).toHaveLength(1);
      const track = await row("Track access");
      expect(track.desc).not.toContain("vault configuration");
      expect(track.controls).toMatchObject([{ kind: "toggle", value: true, disabled: false }]);
      await track.controls[0]!.change!(false as never);
      expect(live.accessTracking).toBe(false);
      const bands = await row("Thresholds");
      expect(bands.controls).toMatchObject([{ value: "0.75", disabled: false }, { value: "0.5", disabled: false }]);
      expect((await row("Expected embedding model")).controls).toMatchObject([{ value: "", disabled: false, placeholder: "Empty: whatever mif-cli uses" }]);
    });

    it("shows the file's value, says the file sets it, and cannot be changed", async () => {
      const { row, live, saved } = await tab({ duplicateThreshold: 0.7, accessTracking: false }, { "": { duplicateThreshold: 0.9, accessTracking: true, ageingThreshold: 0.3, embeddingModel: "widget-embed-v1", backgroundIngest: true } });
      const dup = await row("Duplicate threshold");
      expect(dup.desc).toContain(`Set to 0.9 ${NOTE}`);
      expect(dup.controls).toMatchObject([{ kind: "text", value: "0.9", disabled: true }]);
      await dup.controls[0]!.change!("0.2" as never);
      expect(live.duplicateThreshold).toBe(0.7);
      const track = await row("Track access");
      expect(track.desc).toContain(`Set to true ${NOTE}`);
      expect(track.controls).toMatchObject([{ kind: "toggle", value: true, disabled: true }]);
      await track.controls[0]!.change!(false as never);
      expect(live.accessTracking).toBe(false);
      const ingest = await row("Background ingest");
      expect(ingest.controls).toMatchObject([{ value: true, disabled: true }]);
      await ingest.controls[0]!.change!(false as never);
      expect(live.backgroundIngest).toBe(false);
      // Of the two bands only the one the file sets is held.
      const bands = await row("Thresholds");
      expect(bands.desc).toContain(`ageingThreshold: Set to 0.3 ${NOTE}`);
      expect(bands.desc).not.toContain("freshThreshold:");
      expect(bands.controls).toMatchObject([{ value: "0.75", disabled: false }, { value: "0.3", disabled: true }]);
      await bands.controls[1]!.change!("0.1" as never);
      expect(live.ageingThreshold).toBe(0.5);
      const model = await row("Expected embedding model");
      expect(model.desc).toContain('Set to "widget-embed-v1" by the vault configuration file .mif/config.yaml');
      expect(model.controls).toMatchObject([{ value: "widget-embed-v1", disabled: true }]);
      await model.controls[0]!.change!("other" as never);
      expect(live.embeddingModel).toBe("");
      expect(saved).toEqual([]);
      // A setting the file does not set stays open.
      expect((await row("Similar threshold")).controls).toMatchObject([{ value: "0.55", disabled: false }]);
    });

    it("says plainly when bundles disagree, and shows no single value", async () => {
      const { row, live } = await tab({ similarThreshold: 0.6 }, { team: { duplicateThreshold: 0.9, similarThreshold: 0.8, accessTracking: true }, lab: { duplicateThreshold: 0.4, accessTracking: false } });
      // Both files set it, differently: held, and no value is shown as if it were the only one.
      const dup = await row("Duplicate threshold");
      expect(dup.desc).toContain('Set by the vault configuration files, and the bundles differ: bundle "team" uses 0.9 from team/.mif/config.yaml; bundle "lab" uses 0.4 from lab/.mif/config.yaml. The setting here is not used.');
      expect(dup.controls).toMatchObject([{ value: "", placeholder: "Differs by bundle", disabled: true }]);
      const track = await row("Track access");
      expect(track.desc).toContain('bundle "team" uses true from team/.mif/config.yaml; bundle "lab" uses false from lab/.mif/config.yaml');
      expect(track.controls).toMatchObject([{ disabled: true }]);
      // One file sets it and the other bundle uses this device's value: the control still sets that, and the row says who uses what.
      const similar = await row("Similar threshold");
      expect(similar.desc).toContain('The bundles differ: bundle "team" uses 0.8 from team/.mif/config.yaml; bundle "lab" uses the setting here (0.6).');
      expect(similar.controls).toMatchObject([{ value: "0.6", disabled: false }]);
      await similar.controls[0]!.change!("0.5" as never);
      expect(live.similarThreshold).toBe(0.5);
    });

    it("offers the ontology scope as a choice that reloads the ontologies, and holds it when the file sets it", async () => {
      const open = await tab();
      const scope = await open.row("Ontologies to load");
      expect(scope.desc).toContain("Only those the vault uses: the ontologies the bundle's concepts declare, the default ontology, and everything those extend");
      expect(scope.controls).toMatchObject([{ kind: "dropdown", value: "all", disabled: false }]);
      await scope.controls[0]!.change!("vault" as never);
      expect(open.live.ontologyScope).toBe("vault");
      expect(open.saved).toHaveLength(1);
      expect(open.refreshed).toEqual(["vault"]);
      const held = await tab({}, { "": { ontologyScope: "vault" } });
      const row = await held.row("Ontologies to load");
      expect(row.desc).toContain(`Set to "vault" ${NOTE}`);
      expect(row.controls).toMatchObject([{ kind: "dropdown", value: "vault", disabled: true }]);
      await row.controls[0]!.change!("all" as never);
      expect(held.live.ontologyScope).toBe("all");
      expect(held.saved).toEqual([]);
    });

    it("offers the MCP graph tools as a switch that is off, and brings the server in line when it is turned", async () => {
      const open = await tab();
      const graph = await open.row("MCP graph tools");
      expect(graph.desc).toContain("Off by default; with it off, clients are offered exactly the tools they were before.");
      expect(graph.controls).toMatchObject([{ kind: "toggle", value: false }]);
      await graph.controls[0]!.change!(true as never);
      expect(open.live.mcpGraphTools).toBe(true);
      expect(open.saved).toHaveLength(1);
      expect(open.synced).toEqual([true]);
      // It is a device setting: a bundle's configuration file cannot hold it.
      expect(RETRIEVAL_KEY_NAMES).not.toContain("mcpGraphTools");
    });

    it("has a row for every retrieval setting", async () => {
      const src = readFileSync(join(__dirname, "../src/settingTab.ts"), "utf8");
      for (const key of RETRIEVAL_KEY_NAMES) expect(src.includes(`"${key}"`), key).toBe(true);
    });
  });
});
