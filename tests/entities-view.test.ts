// The Entities panel: entity records and references, and concepts typed by their own entity block.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { installDom } from "./support/dom";
import { memoryApp } from "./support/obsidian-stub";

const note = (n: number, extra: string) => `---\nid: 00000000-0000-4000-8000-${String(n).padStart(12, "0")}\ntype: semantic\ncreated: 2026-01-01T00:00:00Z\n${extra}---\n# N\n`;
const typed = (n: number, type: string, name: string) => note(n, `entity:\n  name: ${name}\n  entity_type: ${type}\n`);

async function panel(files: Record<string, string>, roots = [""]) {
  const { MifManager } = await import("../src/manager");
  const { DEFAULT_SETTINGS } = await import("../src/settings");
  const { EntitiesView } = await import("../src/semanticViews");
  const v = memoryApp(files);
  (v.app as Record<string, unknown>).workspace = { on: () => ({}), getActiveFile: () => null, iterateAllLeaves: () => {} };
  const manager = new MifManager(v.app as never, () => ({ ...DEFAULT_SETTINGS, bundleRoots: roots }));
  await manager.loadBundles();
  await manager.scanAll();
  const view = new EntitiesView({ app: v.app } as never, { manager } as never);
  await (view as unknown as { open(): Promise<void> }).open();
  const el = (view as unknown as { contentEl: HTMLElement }).contentEl;
  const groups = () => Array.from(el.querySelectorAll<HTMLElement>("details"));
  const filter = (q: string) => {
    const input = el.querySelector("input")!;
    input.value = q;
    input.oninput!(new Event("input") as never);
  };
  return { el, manager, groups, filter, toggle: (i: number) => groups()[i]!.querySelector("summary")!.click() };
}

describe("typed concepts", () => {
  beforeEach(() => void installDom());

  it("gives the filter box a clear button that brings every group back", async () => {
    const p = await panel({ "a.md": typed(1, "animal", "Ewe 10"), "c.md": typed(3, "farm", "North") });
    const all = p.groups().length;
    p.filter("ewe");
    expect(p.groups().length).toBeLessThan(all);
    p.el.querySelector<HTMLElement>(".mif-search > .search-input-clear-button")!.click();
    expect(p.el.querySelector("input")!.value).toBe("");
    expect(p.groups().length).toBe(all);
  });

  const farm = {
    "a.md": typed(1, "animal", "Ewe 10"),
    "b.md": typed(2, "animal", "Ewe 2"),
    "c.md": typed(3, "farm", "North"),
    "d.md": note(4, "title: Untyped\n"),
    "e.md": note(5, "entity:\n  entity_type: farm\ntitle: Titled\n"),
    "bad.md": note(6, "entity: text\n"),
  };

  it("lists typed concepts though the bundle has no entities", async () => {
    const { el, groups } = await panel(farm);
    expect(el.textContent).toContain("0 entities in the vault bundle");
    expect(el.textContent).toContain("4 concepts with an entity type");
    expect(groups().map((g) => g.querySelector("summary")!.textContent)).toEqual(["animal 2", "farm 2"]);
  });

  it("draws a group's concepts only while it is open, in natural order, falling back to the title", async () => {
    const { groups, toggle } = await panel(farm);
    const names = (i: number) => Array.from(groups()[i]!.querySelectorAll("a")).map((a) => a.textContent);
    expect(names(0)).toEqual([]);
    toggle(0);
    expect(names(0)).toEqual(["Ewe 2", "Ewe 10"]);
    toggle(1);
    expect(names(1)).toEqual(["North", "Titled"]);
    toggle(0);
    expect(names(0)).toEqual([]);
  });

  it("keeps a group open when the list is redrawn", async () => {
    const { groups, toggle, manager } = await panel(farm);
    toggle(1);
    manager.trigger("changed");
    expect(groups()[1]!.hasAttribute("open")).toBe(true);
    expect(groups()[1]!.querySelectorAll("a")).toHaveLength(2);
  });

  it("filters by type, by name, and by path", async () => {
    const { el, groups, filter } = await panel(farm);
    const heads = () => groups().map((g) => g.querySelector("summary")!.textContent);
    filter("ANIM");
    expect(heads()).toEqual(["animal 2"]);
    filter("north");
    expect(heads()).toEqual(["farm 1"]);
    expect(el.textContent).toContain("1 of 4 concepts with an entity type");
    filter("e.md");
    expect(heads()).toEqual(["farm 1"]);
  });

  it("shows a long group a page at a time", async () => {
    const many = Object.fromEntries(Array.from({ length: 230 }, (_, i) => [`n${i}.md`, typed(i, "expense", `E ${i}`)]));
    const { groups, toggle } = await panel(many);
    toggle(0);
    const rows = () => groups()[0]!.querySelectorAll("a").length;
    const more = () => groups()[0]!.querySelector("button");
    expect([rows(), more()!.textContent]).toEqual([100, "Show 100 more"]);
    more()!.click();
    expect([rows(), more()!.textContent]).toEqual([200, "Show 30 more"]);
    more()!.click();
    expect([rows(), more()]).toEqual([230, null]);
  });

  it("lists only the shown bundle's concepts", async () => {
    const { manager } = await panel({ "x/a.md": typed(1, "animal", "A"), "y/b.md": typed(2, "farm", "B") }, ["x", "y"]);
    expect([...manager.typedConcepts("x").keys()]).toEqual(["animal"]);
    expect([...manager.typedConcepts("y").keys()]).toEqual(["farm"]);
  });
});
