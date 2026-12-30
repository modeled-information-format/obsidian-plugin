// Nested frontmatter in Obsidian's own tools: the Properties panel rows, the
// search matcher, the graph's edge labels and the bases the plugin writes.
// The stand-ins below have the shape of Obsidian 1.15's internals.

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { loadYaml, NESTED_KEYS } from "../src/engine";
import { installDom } from "./support/dom";
import { memoryApp, MarkdownView, notices } from "./support/obsidian-stub";

const NOTE = `---
id: 00000000-0000-4000-8000-000000000001
type: semantic
created: 2026-01-01T00:00:00Z
title: Test Gate
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-01-01T00:00:00Z
  ttl: P1Y
provenance:
  sourceType: user_explicit
  trustLevel: user_stated
entity:
  name: Test Gate
  entity_type: workflow-pattern
  family: verification
  number: 16
relationships:
- type: relates-to
  target: other.md
---
# Test Gate

## Relationships

- relates-to [Other](other.md)
`;
const OTHER = `---
id: 00000000-0000-4000-8000-000000000002
type: semantic
created: 2026-01-01T00:00:00Z
title: Other
entity:
  name: Other
  entity_type: workflow-pattern
  family: behavioral
  number: 8
---
# Other
`;

interface Widget {
  type: string;
  validate(v: unknown): boolean;
  render(el: HTMLElement, value: unknown, ctx: { key: string; sourcePath: string }): { type: string; focus(): void };
}

/** Obsidian's property-type registry, as 1.15 has it. */
function registry() {
  const stock = (type: string): Widget => ({ type, validate: () => true, render: (el, value) => (el.createSpan({ cls: `stock-${type}`, text: JSON.stringify(value) }), { type, focus: () => undefined }) });
  const unknown = stock("unknown");
  const changed: string[] = [];
  const widgets: Record<string, Widget> = { text: stock("text"), multitext: stock("multitext"), number: stock("number"), checkbox: stock("checkbox") };
  return {
    changed,
    registeredTypeWidgets: widgets,
    getTypeInfo(key: string, value: unknown) {
      void key;
      const w = value !== null && typeof value === "object" && !(Array.isArray(value) && value.every((x) => typeof x === "string")) ? unknown : Array.isArray(value) ? widgets.multitext! : widgets.text!;
      return { expected: w, inferred: w };
    },
    trigger(_name: string, key: string) {
      changed.push(key);
    },
  };
}

async function vault(files: Record<string, string> = { "gate.md": NOTE, "other.md": OTHER }) {
  const { MifManager } = await import("../src/manager");
  const { DEFAULT_SETTINGS } = await import("../src/settings");
  const v = memoryApp(files);
  const opened: string[] = [];
  Object.assign(v.app.workspace, {
    on: () => ({}),
    getActiveFile: () => null,
    getLeavesOfType: () => [],
    getLeaf: () => ({ openFile: async (f: { path: string }) => void opened.push(f.path) }),
    openLinkText: async (path: string) => void opened.push(path),
  });
  const manager = new MifManager(v.app as never, () => ({ ...DEFAULT_SETTINGS }));
  await manager.loadBundles();
  await manager.scanAll();
  return { ...v, manager, opened };
}

describe("nested rows in the Properties panel", () => {
  beforeEach(() => {
    installDom();
    notices.length = 0;
  });

  async function setup(mode: "fields" | "hide" | "off", types: unknown = registry()) {
    const v = await vault();
    const { NestedProperties, NESTED_WIDGET } = await import("../src/nestedProperties");
    (v.app as Record<string, unknown>).metadataTypeManager = types;
    const revealed: string[] = [];
    let current = mode;
    const nested = new NestedProperties({} as never, { app: v.app as never, manager: v.manager, mode: () => current, revealView: async (t) => void revealed.push(t) });
    nested.apply();
    return { ...v, nested, NESTED_WIDGET, revealed, types: types as ReturnType<typeof registry>, setMode: (m: typeof mode) => ((current = m), nested.apply()) };
  }
  const fm = (text: string) => loadYaml(text.split("---")[1]!) as Record<string, any>;

  it("draws a nested value with its own widget and leaves what Obsidian can show alone", async () => {
    const { types, NESTED_WIDGET, nested } = await setup("fields");
    expect(nested.inForce).toBe("fields");
    expect(types.getTypeInfo("temporal", { ttl: "P1Y" }).inferred.type).toBe(NESTED_WIDGET);
    expect(types.getTypeInfo("citations", [{ title: "A" }]).expected.type).toBe(NESTED_WIDGET);
    expect(types.getTypeInfo("title", "Test Gate").inferred.type).toBe("text");
    expect(types.getTypeInfo("tags", ["a", "b"]).inferred.type).toBe("multitext");
    expect(types.changed).toEqual(expect.arrayContaining(["temporal", "provenance", "entity", "relationships"]));
  });

  it("shows a summary, then the fields, and saves an edit to that line alone", async () => {
    const { types, texts, NESTED_WIDGET, nested, files, app } = await setup("fields");
    const view = new MarkdownView(files.get("gate.md")!, NOTE) as unknown as { containerEl: HTMLElement };
    view.containerEl = document.createElement("div") as unknown as HTMLElement;
    (app.workspace as unknown as { views: unknown[] }).views.push(view);
    const el = view.containerEl.createDiv();
    const value = fm(texts.get("gate.md")!).temporal;
    const rendered = types.registeredTypeWidgets[NESTED_WIDGET]!.render(el, value, { key: "temporal", sourcePath: "gate.md" });
    expect(rendered.type).toBe(NESTED_WIDGET);
    const details = el.querySelector("details")!;
    expect(details.querySelector("summary")!.textContent).toContain("ttl P1Y");
    expect(el.querySelectorAll("input")).toHaveLength(0);
    (details as unknown as { open: boolean }).open = true;
    details.dispatchEvent(new Event("toggle") as never);
    const ttl = Array.from(el.querySelectorAll<HTMLInputElement>("input")).find((i) => i.value === "P1Y")!;
    ttl.value = "P2Y";
    ttl.onchange!(new Event("change") as never);
    await vi.waitFor(() => expect(texts.get("gate.md")).toContain("ttl: P2Y"));
    expect(texts.get("gate.md")).toBe(NOTE.replace("ttl: P1Y", "ttl: P2Y"));
    // The open row is not drawn again, so its summary line is brought up to date in place.
    await vi.waitFor(() => {
      nested.decorate();
      expect(details.querySelector("summary")!.textContent).toContain("ttl P2Y");
    });
    // Redrawn after the save, the row is still open.
    const again = document.createElement("div") as unknown as HTMLElement;
    types.registeredTypeWidgets[NESTED_WIDGET]!.render(again, value, { key: "temporal", sourcePath: "gate.md" });
    expect((again.querySelector("details") as unknown as { open: boolean }).open).toBe(true);
  });

  it("gives a key no schema lists a field of its own", async () => {
    const { types, texts, NESTED_WIDGET } = await setup("fields");
    const el = document.createElement("div") as unknown as HTMLElement;
    types.registeredTypeWidgets[NESTED_WIDGET]!.render(el, fm(NOTE).entity, { key: "entity", sourcePath: "gate.md" });
    const details = el.querySelector("details")!;
    (details as unknown as { open: boolean }).open = true;
    details.dispatchEvent(new Event("toggle") as never);
    const family = Array.from(el.querySelectorAll<HTMLInputElement>("input")).find((i) => i.value === "verification")!;
    family.value = "evidence";
    family.onchange!(new Event("change") as never);
    await vi.waitFor(() => expect(texts.get("gate.md")).toBe(NOTE.replace("family: verification", "family: evidence")));
  });

  it("shows what the note still holds after an edit was refused", async () => {
    const { types, texts, NESTED_WIDGET, manager } = await setup("fields");
    vi.spyOn(manager, "refusal").mockReturnValue("strict mode says no");
    vi.spyOn(manager as unknown as { settings: () => object }, "settings").mockReturnValue({ ...(await import("../src/settings")).DEFAULT_SETTINGS, strictMode: true });
    const el = document.createElement("div") as unknown as HTMLElement;
    types.registeredTypeWidgets[NESTED_WIDGET]!.render(el, fm(NOTE).entity, { key: "entity", sourcePath: "gate.md" });
    const details = el.querySelector("details")!;
    (details as unknown as { open: boolean }).open = true;
    details.dispatchEvent(new Event("toggle") as never);
    const values = () => Array.from(el.querySelectorAll<HTMLInputElement>("input")).map((i) => i.value);
    const family = Array.from(el.querySelectorAll<HTMLInputElement>("input")).find((i) => i.value === "verification")!;
    family.value = "evidence";
    family.onchange!(new Event("change") as never);
    await vi.waitFor(() => expect(notices).toContain("MIF: the change was not saved."));
    expect(values()).toContain("verification");
    expect(values()).not.toContain("evidence");
    expect(texts.get("gate.md")).toBe(NOTE);
  });

  it("lists relationships to read and sends edits to the Related panel", async () => {
    const { types, NESTED_WIDGET, revealed, opened } = await setup("fields");
    const el = document.createElement("div") as unknown as HTMLElement;
    types.registeredTypeWidgets[NESTED_WIDGET]!.render(el, fm(NOTE).relationships, { key: "relationships", sourcePath: "gate.md" });
    const details = el.querySelector("details")!;
    (details as unknown as { open: boolean }).open = true;
    details.dispatchEvent(new Event("toggle") as never);
    expect(el.querySelector("li")!.textContent).toBe("relates-to Other");
    expect(el.querySelectorAll("input, textarea")).toHaveLength(0);
    el.querySelector<HTMLElement>("li a")!.click();
    expect(opened).toEqual(["other.md"]);
    Array.from(el.querySelectorAll<HTMLElement>("a")).at(-1)!.click();
    expect(revealed).toEqual(["mif-related"]);
  });

  it("draws a note that is not a concept to read only", async () => {
    const { types, NESTED_WIDGET } = await setup("fields");
    const el = document.createElement("div") as unknown as HTMLElement;
    types.registeredTypeWidgets[NESTED_WIDGET]!.render(el, { a: { b: 1 }, list: [{ c: "x" }] }, { key: "book", sourcePath: "elsewhere.md" });
    const details = el.querySelector("details")!;
    (details as unknown as { open: boolean }).open = true;
    details.dispatchEvent(new Event("toggle") as never);
    expect(el.querySelectorAll("dt")).toHaveLength(4);
    expect(el.querySelectorAll("input, textarea")).toHaveLength(0);
  });

  it("puts Obsidian's own reading back when turned off", async () => {
    const { types, nested, NESTED_WIDGET, setMode } = await setup("fields");
    setMode("off");
    expect(nested.inForce).toBe("off");
    expect(types.getTypeInfo("temporal", { ttl: "P1Y" }).inferred.type).toBe("unknown");
    expect(types.registeredTypeWidgets[NESTED_WIDGET]).toBeUndefined();
    expect(document.body.classList.contains("mif-nested-hide")).toBe(false);
  });

  it.each([
    ["no registry", null],
    ["an older call shape", { registeredTypeWidgets: { text: { render() {}, validate() {} } }, getTypeInfo: (_one: unknown) => ({}) }],
    ["no stock text widget", { registeredTypeWidgets: {}, getTypeInfo: (_k: string, _v: unknown) => ({}) }],
  ])("hides the rows when the registry is not what it expects: %s", async (_name, types) => {
    const { nested } = await setup("fields", types);
    expect(nested.inForce).toBe("hide");
    expect(document.body.classList.contains("mif-nested-hide")).toBe(true);
  });

  it("says in each open note how many properties are hidden, and offers the panel", async () => {
    const v = await setup("hide");
    const view = new MarkdownView(v.files.get("gate.md")!, NOTE) as unknown as { containerEl: HTMLElement };
    view.containerEl = document.createElement("div") as unknown as HTMLElement;
    const content = view.containerEl.createDiv({ cls: "metadata-container" }).createDiv({ cls: "metadata-content" });
    (v.app.workspace as unknown as { views: unknown[] }).views.push(view);
    v.nested.decorate();
    v.nested.decorate();
    const pointers = content.querySelectorAll(".mif-nested-pointer");
    expect(pointers).toHaveLength(1);
    expect(pointers[0]!.textContent).toContain("4 MIF properties are not shown here.");
    pointers[0]!.querySelector<HTMLElement>("a")!.click();
    expect(v.revealed).toEqual(["mif-properties"]);
    v.setMode("off");
    expect(content.querySelectorAll(".mif-nested-pointer")).toHaveLength(0);
  });

  it("has a hiding rule in styles.css for every nested key of the schema", () => {
    const css = readFileSync("styles.css", "utf8");
    for (const key of NESTED_KEYS) expect(css).toContain(`body.mif-nested-hide .metadata-property[data-property-key="${key.toLowerCase()}"]`);
  });
});

describe("nested property search", () => {
  const input = (frontmatter: Record<string, unknown> | undefined, content = true) => ({
    strings: content ? { content: "" } : {},
    cache: frontmatter ? { frontmatter } : null,
    cloneForPropertyContent: (value: unknown) => ({ strings: { content: String(value) }, cache: null, cloneForPropertyContent: () => ({}) as never }),
  });
  const text = (wanted: string) => ({ match: (i: { strings: Record<string, unknown> }) => (String(i.strings.content).toLowerCase().includes(wanted) ? { content: [[0, 1]] } : null) });
  const query = (name: string, value?: string) => ({ match: () => null, key: { match: () => null, text: name }, value: value === undefined ? null : text(value) });
  const note = loadYaml(NOTE.split("---")[1]!) as Record<string, unknown>;

  it("matches a dotted name against the value inside, whatever the case of the keys", async () => {
    const { matchNested } = await import("../src/nestedSearch");
    const fm = structuredClone(note);
    // "trustLevel: " is 12 long, so the match at 0..1 of the value is at 12..13 of the row's text.
    expect(matchNested(query("provenance.trustLevel", "user_stated") as never, input(fm) as never)).toEqual({ properties: [{ key: "provenance", pos: [12, 13] }] });
    expect(matchNested(query("Provenance.trustlevel", "user_stated") as never, input(fm) as never)).toEqual({ properties: [{ key: "provenance", pos: [12, 13] }] });
    expect(matchNested(query("relationships.type", "relates") as never, input(fm) as never)).toEqual({ properties: [{ key: "relationships" }] });
    expect(matchNested(query("entity.family") as never, input(fm) as never)).toEqual({ properties: [{ key: "entity" }] });
  });

  it("gives the row the nested value to print in place of [object Object], and nothing that lists the value sees it", async () => {
    const { matchNested } = await import("../src/nestedSearch");
    const fm = structuredClone(note);
    const before = JSON.stringify(fm);
    matchNested(query("provenance.trustLevel", "user_stated") as never, input(fm) as never);
    matchNested(query("relationships.type", "relates") as never, input(fm) as never);
    expect(String(fm.provenance)).toBe("trustLevel: user_stated");
    expect(String((fm.relationships as unknown[])[0])).toBe("type: relates-to");
    expect(JSON.stringify(fm)).toBe(before);
    expect(Object.keys(fm.provenance as object)).not.toContain("toString");
  });

  it("does not match a missing path or another value, and leaves plain names to Obsidian", async () => {
    const { matchNested } = await import("../src/nestedSearch");
    expect(matchNested(query("provenance.trustLevel", "unverified") as never, input(note) as never)).toBeNull();
    expect(matchNested(query("entity.missing") as never, input(note) as never)).toBeNull();
    expect(matchNested(query("nothing.here", "x") as never, input(note) as never)).toBeNull();
    expect(matchNested(query("provenance.trustLevel", "x") as never, input(undefined) as never)).toBeNull();
    expect(matchNested(query("title", "Test") as never, input(note) as never)).toBeUndefined();
    expect(matchNested(query("provenance.trustLevel", "user") as never, input(note, false) as never)).toBeUndefined();
  });

  it("wraps the matcher of a compiled query, and puts it back", async () => {
    installDom();
    const { NestedSearch } = await import("../src/nestedSearch");
    const stub = await import("./support/obsidian-stub");
    class PropertyMatcher {
      constructor(public key: { text: string }, public value: ReturnType<typeof text> | null) {}
      match(_i: unknown): unknown {
        return null;
      }
    }
    const original = PropertyMatcher.prototype.match;
    // Post-processing a `query` block hands back a component holding the compiled query.
    type Ctx = { el: HTMLElement; addChild(c: unknown): void };
    const renderer = stub.MarkdownRenderer as unknown as { postProcess?: (app: unknown, ctx: Ctx) => void };
    renderer.postProcess = (_app, ctx) => {
      expect(ctx.el.querySelector("code.language-query")?.textContent).toBe("[mif-nested-probe]");
      ctx.addChild({ searchQuery: { matcher: { matchers: [new PropertyMatcher({ text: "probe" }, null)] } } });
    };
    const search = new NestedSearch({} as never, () => undefined);
    expect(await search.set(true)).toBe(true);
    expect(search.installed).toBe(true);
    expect(new PropertyMatcher({ text: "provenance.trustLevel" }, text("user_stated")).match(input(structuredClone(note)))).toEqual({ properties: [{ key: "provenance", pos: [12, 13] }] });
    expect(new PropertyMatcher({ text: "title" }, text("x")).match(input(note))).toBeNull();
    await search.set(false);
    expect(PropertyMatcher.prototype.match).toBe(original);
    renderer.postProcess = () => undefined;
    expect(await search.set(true)).toBe(false);
    delete renderer.postProcess;
    expect(await search.set(true)).toBe(false);
    expect(search.installed).toBe(false);
  });
});

describe("relationship types on the graph", () => {
  beforeEach(() => void installDom());

  it("knows the types between two notes by their vault paths", async () => {
    const { manager } = await vault();
    const { edgeTypes } = await import("../src/graphLabels");
    expect([...edgeTypes(manager)]).toEqual([["gate.md\nother.md", ["relates-to"]]]);
  });

  it("labels the edges it knows at their middle, and takes the labels away again", async () => {
    const v = await vault();
    const { GraphLabels } = await import("../src/graphLabels");
    const added: Array<{ text: string; x: number; y: number; visible: boolean; destroyed?: boolean }> = [];
    class Text {
      x = 0;
      y = 0;
      alpha = 1;
      visible = false;
      destroyed = false;
      scale = { set: () => undefined };
      anchor = { set: () => undefined };
      style = {};
      parent = null;
      constructor(public text: string) {}
      destroy() {
        this.destroyed = true;
      }
    }
    const node = (id: string, x: number, y: number) => ({ id, x, y });
    const renderer = {
      links: [
        { source: node("gate.md", 0, 0), target: node("other.md", 100, 0), rendered: true },
        { source: node("other.md", 100, 0), target: node("third.md", 100, 100), rendered: true },
      ],
      hanger: { addChild: (t: (typeof added)[number]) => void added.push(t) },
      scale: 1,
      changes: 0,
      changed() {
        this.changes++;
      },
    };
    Object.assign(v.app.workspace, { getLeavesOfType: (type: string) => (type === "graph" ? [{ view: { renderer } }] : []) });
    (window as unknown as Record<string, unknown>).PIXI = { Text };
    let frame: (() => void) | undefined;
    (window as unknown as Record<string, unknown>).requestAnimationFrame = (fn: () => void) => ((frame = fn), 1);
    (window as unknown as Record<string, unknown>).cancelAnimationFrame = () => (frame = undefined);
    const labels = new GraphLabels(v.app as never, v.manager, () => undefined);
    labels.set(true);
    frame!();
    expect(added.map((t) => t.text)).toEqual(["relates-to"]);
    expect(added[0]).toMatchObject({ x: 50, y: 7, visible: true });
    expect(renderer.changes).toBe(1);
    frame!();
    expect(added).toHaveLength(1);
    renderer.scale = 0.2;
    frame!();
    expect(added[0]!.destroyed).toBe(true);
    labels.set(false);
    expect(labels.running).toBe(false);
  });

  it("stops for good when the renderer is not what it expects", async () => {
    const v = await vault();
    const { GraphLabels } = await import("../src/graphLabels");
    const errors: string[] = [];
    const renderer = { links: [{ source: { id: "gate.md", x: 0, y: 0 }, target: { id: "other.md", x: 1, y: 1 }, rendered: true }], hanger: { addChild: () => undefined }, scale: 1 };
    Object.assign(v.app.workspace, { getLeavesOfType: () => [{ view: { renderer } }] });
    (window as unknown as Record<string, unknown>).PIXI = { Text: class { constructor() { throw new Error("no text"); } } };
    let frame: (() => void) | undefined;
    (window as unknown as Record<string, unknown>).requestAnimationFrame = (fn: () => void) => ((frame = fn), 1);
    (window as unknown as Record<string, unknown>).cancelAnimationFrame = () => (frame = undefined);
    const labels = new GraphLabels(v.app as never, v.manager, (event) => void errors.push(event));
    labels.set(true);
    frame!();
    expect(errors).toEqual(["graph-labels-error"]);
    expect(labels.running).toBe(false);
    labels.set(true);
    expect(labels.running).toBe(false);
  });
});

describe("bases the plugin writes", () => {
  beforeEach(() => {
    installDom();
    notices.length = 0;
  });

  it("writes a base with a formula for the schema's values and the vault's own entity keys, and keeps it up to date", async () => {
    const v = await vault();
    const { writeConceptsBase, CONCEPTS_BASE } = await import("../src/nestedBases");
    await writeConceptsBase(v.app as never, v.manager, "MIF", { roots: [""], excluded: [] });
    const path = `MIF/${CONCEPTS_BASE}`;
    const base = loadYaml(v.texts.get(path)!) as Record<string, any>;
    expect(base.formulas).toMatchObject({ provenance_trust_level: "note.provenance.trustLevel", entity_family: "note.entity.family", entity_number: "note.entity.number" });
    expect(v.folders.has("MIF")).toBe(true);
    expect(v.opened).toEqual([path]);
    // The user adds a view of their own; an update keeps it.
    v.texts.set(path, v.texts.get(path)!.replace("name: All concepts", "name: Mine"));
    await writeConceptsBase(v.app as never, v.manager, "MIF", { roots: [""], excluded: [] });
    expect(v.texts.get(path)).toContain("name: Mine");
    expect(notices.at(-1)).toMatch(/has a formula for each of \d+ nested values/);
  });

  it("finds concepts by a nested property and opens the result as a base", async () => {
    const v = await vault();
    const { FindByPropertyModal, SEARCH_BASE } = await import("../src/nestedBases");
    const modal = new FindByPropertyModal(v.app as never, v.manager, "", true, { roots: [""], excluded: ["Notes"] });
    modal.onOpen();
    const el = (modal as unknown as { contentEl: HTMLElement }).contentEl;
    const [field] = Array.from(el.querySelectorAll<HTMLSelectElement>("select"));
    field!.value = "entity_family";
    field!.onchange!(new Event("change") as never);
    const value = el.querySelector<HTMLInputElement>("input")!;
    expect(Array.from(el.querySelectorAll("datalist option")).map((o) => o.getAttribute("value"))).toEqual(["behavioral", "verification"]);
    value.value = "verification";
    value.oninput!(new Event("input") as never);
    expect(el.querySelector(".mif-search-results p")!.textContent).toBe("1 of 2 concepts: Family is verification.");
    expect(Array.from(el.querySelectorAll(".mif-search-hit a")).map((a) => a.textContent)).toEqual(["Test Gate"]);
    Array.from(el.querySelectorAll<HTMLButtonElement>("button")).find((b) => b.textContent === "Open as a base")!.click();
    await vi.waitFor(() => expect(v.opened).toEqual([SEARCH_BASE]));
    const base = loadYaml(v.texts.get(SEARCH_BASE)!) as Record<string, any>;
    expect(base.filters.and.at(-1)).toBe('note.entity.family == "verification"');
  });
});
