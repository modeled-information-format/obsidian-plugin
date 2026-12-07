// The settings tab: the same rows for an Obsidian that draws definitions and one that does not.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const made: Array<{ name: string; desc: string; heading: boolean }> = [];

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
  }
  return { ...stub, Setting };
});

import { DEFAULT_SETTINGS } from "../src/settings";
import { installDom } from "./support/dom";

type Def = { name?: string; desc?: string; heading?: string; type?: string; searchable?: boolean; items?: Array<{ name: string; desc: string; render: (s: unknown) => void }> };

async function tab(settings = {}) {
  const { MifSettingTab } = await import("../src/settingTab");
  const plugin = { settings: { ...DEFAULT_SETTINGS, ...settings }, store: { status: { cached: [] } }, mcp: { status: { state: "off" } } };
  const t = new MifSettingTab({} as never, plugin as never);
  return { t, defs: () => t.getSettingDefinitions() as unknown as Def[] };
}

describe("settings tab", () => {
  beforeEach(() => {
    installDom();
    made.length = 0;
  });

  it("gives the same headings, names, and descriptions either way, in the same order", async () => {
    const { t, defs } = await tab();
    const declared = defs().flatMap((d) => (d.type === "group" ? [...(d.heading ? [{ name: d.heading, desc: "", heading: true }] : []), ...d.items!.map((i) => ({ name: i.name, desc: i.desc, heading: false }))] : []));
    (t as unknown as { draw(): void }).draw();
    expect(made).toEqual(declared);
    expect(declared.filter((d) => !d.heading)).toHaveLength(32);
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
});
