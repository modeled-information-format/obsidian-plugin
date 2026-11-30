// The action box: what it offers, in what order, and what a press does.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { ACTION_TABS, actionsInTab, byUse, COMMAND_ACTIONS, findActions, findConcepts, parseOntology, pressed, typeActions, useScore, type Action, type ActionUses, type Corpus } from "../src/engine";
import { installDom } from "./support/dom";
import { notices, TFile } from "./support/obsidian-stub";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 10, 1);

const corpus = (...names: string[]): Corpus =>
  new Map(names.map((n) => {
    const def = parseOntology(readFileSync(join(__dirname, `fixtures/ontologies/corpus/${n}.ontology.yaml`), "utf8"), n).def!;
    return [def.id, def];
  }));

describe("what is offered", () => {
  it("has an action for every command the plugin adds, and no others", () => {
    const main = readFileSync(join(__dirname, "../src/main.ts"), "utf8");
    const added = [...main.matchAll(/addCommand\(\{\s*id: "([^"]+)"/g), ...main.matchAll(/spike\("([^"]+)"/g)].map((m) => m[1]!);
    expect(COMMAND_ACTIONS.map((a) => a.command).sort()).toEqual(added.filter((id) => id !== "open-actions").sort());
  });

  it("gives every action its own id and every tab something to show", () => {
    expect(new Set(COMMAND_ACTIONS.map((a) => a.id)).size).toBe(COMMAND_ACTIONS.length);
    for (const t of ACTION_TABS) expect(actionsInTab(t, COMMAND_ACTIONS, {}, [], NOW)[0]!.actions.length).toBeGreaterThan(0);
  });

  it("offers every entity type of every loaded ontology, the most used ontology first", () => {
    const c = corpus("mif-docs", "agriculture", "software-engineering");
    const all = typeActions(c, new Map([["software-engineering", 3]]));
    const expected = [...c.values()].flatMap((d) => d.entityTypes.map((t) => `type:${d.id}:${t.name}`));
    expect(all.map((a) => a.id).sort()).toEqual(expected.sort());
    const heads = actionsInTab("Create", [...COMMAND_ACTIONS, ...all], {}, [], NOW).map((g) => g.head);
    expect(heads).toEqual([undefined, "software-engineering", ...["agriculture", "mif-docs"].filter((id) => c.get(id)!.entityTypes.length)]);
  });
});

describe("order", () => {
  it("halves a press every thirty days", () => {
    const uses = pressed({}, "a", NOW);
    expect(useScore(uses.a, NOW)).toBe(1);
    expect(useScore(uses.a, NOW + 30 * DAY)).toBeCloseTo(0.5);
    expect(useScore(pressed(uses, "a", NOW + 30 * DAY).a, NOW + 30 * DAY)).toBeCloseTo(1.5);
  });

  it("ignores stored uses that are not numbers", () => {
    expect(useScore({ score: "x", at: NOW } as never, NOW)).toBe(0);
  });

  it("seeds Most used from the list, ranks by use, and puts pins first", () => {
    const ids = (uses: ActionUses, pins: string[]) => actionsInTab("Most used", COMMAND_ACTIONS, uses, pins, NOW)[0]!.actions.map((a) => a.id);
    expect(ids({}, [])).toEqual(COMMAND_ACTIONS.slice(0, 12).map((a) => a.id));
    expect(ids(pressed({}, "rescan", NOW), [])[0]).toBe("rescan");
    const pinned = ids(pressed({}, "rescan", NOW), ["compress", "open-graph", "type:gone:gone"]);
    expect(pinned.slice(0, 3)).toEqual(["compress", "open-graph", "rescan"]);
    expect(pinned).toHaveLength(12);
    expect(new Set(pinned).size).toBe(12);
  });

  it("keeps the given order among unused actions", () => {
    expect(byUse(COMMAND_ACTIONS, {}, NOW)).toEqual(COMMAND_ACTIONS);
  });
});

describe("search", () => {
  it("finds actions by every word, across tabs", () => {
    expect(findActions(COMMAND_ACTIONS, "export NOTE", {}, NOW).map((a) => a.id)).toContain("export-jsonld-note");
    expect(findActions(COMMAND_ACTIONS, "zzz", {}, NOW)).toEqual([]);
  });

  it("finds concepts by title, path, or type, titles that start with it first", () => {
    const c = [
      { path: "x/soil/plan.md", title: "Plan", kind: "semantic" },
      { path: "b.md", title: "North soil", kind: "soil-profile" },
      { path: "a.md", title: "Soil map", kind: "semantic" },
    ];
    expect(findConcepts(c, "soil").map((r) => r.title)).toEqual(["Soil map", "North soil", "Plan"]);
    expect(findConcepts(c, "soil profile").map((r) => r.path)).toEqual(["b.md"]);
    expect(findConcepts(c, " ")).toEqual([]);
  });
});

describe("the box", () => {
  let stored: Record<string, unknown>;
  let pins: string[];
  let ran: string[];
  let opened: string[];
  let why: string | undefined;
  beforeEach(() => {
    installDom();
    stored = {};
    pins = [];
    ran = [];
    opened = [];
    why = undefined;
    notices.length = 0;
  });

  async function box() {
    const { ActionModal } = await import("../src/actionModal");
    const app = {
      loadLocalStorage: (k: string) => stored[k] ?? null,
      saveLocalStorage: (k: string, v: unknown) => void (stored[k] = v),
      vault: { getAbstractFileByPath: (p: string) => new TFile(p) },
      workspace: { getLeaf: () => ({ openFile: async (f: TFile) => void opened.push(f.path) }) },
    };
    const modal = new ActionModal(app as never, {
      actions: () => [...COMMAND_ACTIONS],
      concepts: () => [{ path: "soil.md", title: "Zebra soil", kind: "soil-profile" }],
      blocked: (a: Action) => (a.id === "new-concept" ? undefined : why),
      run: (a: Action) => void ran.push(a.id),
      pins: () => pins,
      togglePin: async (id: string) => void (pins = pins.includes(id) ? pins.filter((p) => p !== id) : [...pins, id]),
    });
    modal.onOpen();
    const el = (modal as unknown as { contentEl: HTMLElement }).contentEl;
    const item = (id: string) => el.querySelector<HTMLElement>(`[data-action="${id}"]`)!;
    const input = el.querySelector("input")!;
    const type = (q: string) => {
      input.value = q;
      input.dispatchEvent(new Event("input"));
    };
    return { el, item, type, input };
  }

  it("draws twelve tiles, runs one, and remembers the press on this device", async () => {
    const { el, item } = await box();
    expect(el.querySelectorAll(".mif-actions-tiles .mif-action")).toHaveLength(12);
    item("open-graph").querySelector<HTMLElement>(".mif-action-main")!.click();
    expect(ran).toEqual(["open-graph"]);
    expect(stored["mif-action-uses"]).toMatchObject({ "open-graph": { score: 1 } });
  });

  it("dims an action that cannot run, says why, and does not count or run it", async () => {
    why = "Open a MIF concept first.";
    const { item } = await box();
    const main = item("add-relationship").querySelector<HTMLElement>(".mif-action-main")!;
    expect(main.getAttribute("aria-disabled")).toBe("true");
    expect(main.getAttribute("title")).toBe(why);
    main.click();
    expect(ran).toEqual([]);
    expect(stored).toEqual({});
    expect(notices).toEqual([`MIF: ${why}`]);
    expect(item("new-concept").querySelector(".mif-action-main")!.hasAttribute("aria-disabled")).toBe(false);
  });

  it("pins and unpins", async () => {
    const { el, item } = await box();
    const pin = () => item("open-graph").querySelector<HTMLElement>(".mif-action-pin")!;
    pin().click();
    await vi.waitFor(() => expect(el.querySelector(".mif-action")!.getAttribute("data-action")).toBe("open-graph"));
    expect(pin().getAttribute("aria-label")).toBe("Unpin Relationship graph");
    pin().click();
    await vi.waitFor(() => expect(pins).toEqual([]));
  });

  it("switches tabs", async () => {
    const { el, item } = await box();
    el.querySelector<HTMLElement>('[data-tab="Review"][role="tab"]')!.click();
    expect(item("roundtrip-check")).not.toBeNull();
    expect(item("new-concept")).toBeNull();
  });

  it("searches concepts and opens the one chosen, and says when nothing matches", async () => {
    const { el, type, input } = await box();
    type("zebra");
    const e = new Event("keydown") as Event & { key?: string };
    Object.defineProperty(e, "key", { value: "Enter" });
    input.dispatchEvent(e);
    expect(opened).toEqual(["soil.md"]);
    type("nothing like this");
    expect(el.textContent).toContain("Nothing matches.");
  });
});
