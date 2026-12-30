// Strict mode: what a person or an MCP client saves through the plugin is
// refused when it leaves a record with errors, and a repair is not.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { parseOntology, rulesOf, topLevelModel } from "../src/engine";
import { ListItemModal, renderField } from "../src/fieldForm";
import { GapActions } from "../src/gapActions";
import { MifManager } from "../src/manager";
import { VaultWrites } from "../src/mcpWrites";
import { attributeValue, requiredAttributes } from "../src/modals";
import { OntologyStore } from "../src/ontologyStore";
import { DEFAULT_SETTINGS, loadSettings, type MifSettings } from "../src/settings";
import { installDom } from "./support/dom";
import { memoryAdapter, memoryApp, notices } from "./support/obsidian-stub";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const HARBOR = `ontology: { id: harbor, version: "1.0.0" }
namespaces: { _semantic: { children: { ports: {} } } }
entity_types:
  - name: quay
    base: semantic
    schema: { required: [code], properties: { code: { type: string }, depth: { type: number }, side: { enum: [north, south] } } }
  - { name: boat, base: semantic }
relationships:
  moors-at: { from: [boat], to: [quay] }
  tows: { from: [boat], to: [boat] }
`;
const note = (n: number, rest: string) => `---\nid: ${id(n)}\ntype: semantic\ncreated: 2026-01-01T00:00:00Z\ntitle: Note ${n}\n${rest}${rest ? "\n" : ""}---\n\n# Note ${n}\n\nText.\n`;
const quay = (n: number, attributes: string, rest = "") => note(n, `ontology:\n  id: harbor\nentity:\n  name: Quay\n  entity_type: quay\n${attributes}${rest}`.trimEnd());
const boat = (n: number) => note(n, "ontology:\n  id: harbor\nentity:\n  name: Heron\n  entity_type: boat");

async function open(files: Record<string, string>, over: Partial<MifSettings> = {}, dot: Record<string, string> = { ".mif/ontologies/harbor.ontology.yaml": HARBOR }) {
  const v = memoryApp(files);
  Object.assign(v.app.vault, { adapter: memoryAdapter(new Map(Object.entries(dot))) });
  const settings: MifSettings = { ...DEFAULT_SETTINGS, defaultOntology: "", downloadOntologies: false, strictMode: true, ...over };
  const store = new OntologyStore(v.app as never, "config/plugins/mif");
  await store.loadCache();
  const manager = new MifManager(v.app as never, () => settings, store);
  await manager.loadBundles();
  await manager.scanAll();
  const file = (path: string) => v.files.get(path)! as never;
  const text = async (path: string) => (v.app.vault as unknown as { read(f: never): Promise<string> }).read(file(path));
  const ref = (path: string) => {
    const fm = manager.get(path)?.frontmatter;
    return fm ? { id: `urn:mif:${String(fm.id)}`, title: String(fm.title), path } : undefined;
  };
  const mcp = new VaultWrites(v.app as never, manager, {} as never, () => settings, ref as never, "config/plugins/mif");
  return { v, manager, settings, store, file, text, mcp };
}

beforeEach(() => void notices.splice(0));

describe("strict mode, for what a person changes", () => {
  it("is off unless set, and then nothing is refused", async () => {
    expect(DEFAULT_SETTINGS.strictMode).toBe(false);
    expect(loadSettings({ strictMode: "yes" }).strictMode).toBe(false);
    expect(loadSettings({ strictMode: true }).strictMode).toBe(true);
    const h = await open({ "q.md": quay(1, "  code: Q1") }, { strictMode: false });
    expect(await h.manager.editField(h.file("q.md"), ["entity", "depth"], "deep")).toBe(true);
    expect(await h.text("q.md")).toContain("depth: deep");
    expect(h.manager.get("q.md")!.diagnostics.filter((d) => d.severity === "error").map((d) => d.code)).toEqual(["wrong-value"]);
  });

  it("refuses a wrong value, says why, and leaves the note as it is", async () => {
    const h = await open({ "q.md": quay(1, "  code: Q1") });
    const before = await h.text("q.md");
    expect(await h.manager.editField(h.file("q.md"), ["entity", "depth"], "deep")).toBe(false);
    expect(await h.text("q.md")).toBe(before);
    expect(notices).toEqual([expect.stringMatching(/^MIF: not saved — strict mode saves no record with errors, and this one would have 1: 'quay' does not allow this value of 'depth'/)]);
    expect(await h.manager.editField(h.file("q.md"), ["entity", "depth"], 4)).toBe(true);
    expect(await h.text("q.md")).toContain("depth: 4");
  });

  it("makes errors of an undeclared attribute and an undeclared namespace", async () => {
    const files = { "q.md": quay(1, "  code: Q1"), "bad.md": quay(2, "  code: Q2\n  color: red") };
    const severity = async (strictMode: boolean) => (await open(files, { strictMode })).manager.get("bad.md")!.diagnostics.find((d) => d.code === "undeclared-attribute")!.severity;
    expect([await severity(false), await severity(true)]).toEqual(["warning", "error"]);
    const h = await open(files);
    expect(await h.manager.editField(h.file("q.md"), ["namespace"], "_semantic/roads")).toBe(false);
    expect(await h.manager.editField(h.file("q.md"), ["namespace"], "_semantic/ports")).toBe(true);
  });

  it("refuses a schema error too, on a concept without an ontology", async () => {
    const h = await open({ "a.md": note(1, "") });
    expect(await h.manager.editField(h.file("a.md"), ["type"], "narrative")).toBe(false);
    expect(notices).toHaveLength(1);
  });

  it("saves a repair of one of several errors, and nothing that repairs none or adds another", async () => {
    const h = await open({ "q.md": quay(1, "  side: west\n  depth: deep") });
    const edit = (path: string[], value: unknown) => h.manager.editField(h.file("q.md"), path, value);
    expect(await edit(["title"], "Another title")).toBe(false);
    expect(await edit(["entity", "depth"], 3)).toBe(true);
    // One error less and another one more is no repair.
    const now = await h.text("q.md");
    expect(h.manager.refusal("q.md", now.replace("side: west", "side: north\n  color: red"), now)).toContain("this one would have 2");
    expect(await edit(["entity", "side"], "north")).toBe(true);
    expect(await edit(["entity", "code"], "Q1")).toBe(true);
    expect(await edit(["title"], "Another title")).toBe(true);
  });

  it("counts an error that is there twice as two", async () => {
    const rel = `\nrelationships:\n  - type: moors-at\n    target: /q.md\n  - type: moors-at\n    target: "urn:mif:${id(1)}"`;
    const h = await open({ "q.md": quay(1, "  code: Q1"), "r.md": quay(2, "  code: Q2", rel) });
    expect(h.manager.get("r.md")!.diagnostics.filter((d) => d.code === "forbidden-source")).toHaveLength(2);
    expect(await h.manager.removeRelationship(h.file("r.md"), 1)).toBe(true);
    expect(await h.manager.removeRelationship(h.file("r.md"), 0)).toBe(true);
    h.manager.rebuildIndexes();
    expect(h.manager.get("r.md")!.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
  });

  it("refuses a relationship that the ontology does not allow, by what its target is", async () => {
    const h = await open({ "b.md": boat(1), "c.md": boat(2), "q.md": quay(3, "  code: Q1") });
    expect(await h.manager.addRelationship(h.file("b.md"), { type: "moors-at", target: "c.md" })).toBe(false);
    expect(await h.manager.addRelationship(h.file("b.md"), { type: "flies-to", target: "q.md" })).toBe(false);
    expect(await h.manager.addRelationship(h.file("b.md"), { type: "moors-at", target: "q.md" })).toBe(true);
    expect(await h.manager.updateRelationship(h.file("b.md"), 0, { type: "tows", target: "q.md" })).toBe(false);
    // A target that is not there is a warning in both modes.
    expect(await h.manager.addRelationship(h.file("b.md"), { type: "relates-to", target: "later.md" })).toBe(true);
  });

  it("judges a relationship by the entity type that the same change gives the note", async () => {
    const h = await open({ "b.md": note(1, 'ontology:\n  id: harbor\nentity:\n  name: Heron\n  entity_type: boat\nrelationships:\n  - type: tows\n    target: /b.md') });
    expect(h.manager.get("b.md")!.diagnostics.filter((d) => d.severity === "error" && d.code.startsWith("forbidden"))).toEqual([]);
    const now = await h.text("b.md");
    expect(h.manager.refusal("b.md", now.replace("entity_type: boat", "entity_type: quay\n  code: Q1"), now)).toMatch(/would have [23]:/);
  });

  it("does not hold back what only follows from another change", async () => {
    const h = await open({ "old.md": quay(1, "  side: west") });
    Object.assign(h.v.app.workspace, { openLinkText: async () => undefined });
    const created = await h.manager.createSuperseding(h.file("old.md"), "The new one");
    expect(created).toBeDefined();
    expect(await h.text("old.md")).toContain("validUntil:");
    expect(notices.filter((n) => n.includes("strict"))).toEqual([]);
  });

  it("leaves notes outside every bundle, and notes that are no concept, alone", async () => {
    const h = await open({ "in/a.md": "# Plain\n", "out/b.md": quay(1, "") }, { bundleRoots: ["in"] });
    expect(h.manager.refusal("in/a.md", "# Plainer\n", "# Plain\n")).toBeUndefined();
    expect(h.manager.refusal("out/b.md", quay(1, "  depth: x"))).toBeUndefined();
  });

  it("knows a cached ontology that the note is the first to name", async () => {
    const cached = { "config/plugins/mif/ontology-cache/harbor.ontology.yaml": HARBOR };
    const h = await open({ "a.md": note(1, "") }, { ontologyScope: "vault" }, cached);
    expect(h.manager.bundleInfo("")!.corpus.has("harbor")).toBe(false);
    expect(await h.manager.editField(h.file("a.md"), ["ontology"], { id: "harbor" })).toBe(true);
    expect(h.manager.bundleInfo("")!.corpus.has("harbor")).toBe(true);
  });

  it("downloads one that is not cached first, if the setting allows, and refuses otherwise", async () => {
    const files = { "a.md": note(1, "") };
    const cache = new Map<string, string>();
    const attempt = async (downloadOntologies: boolean) => {
      const h = await open(files, { downloadOntologies }, {});
      const asked: string[][] = [];
      vi.spyOn(h.store, "download").mockImplementation(async (wanted) => {
        const ids = [...wanted];
        asked.push(ids);
        cache.set("config/plugins/mif/ontology-cache/harbor.ontology.yaml", HARBOR);
        Object.assign(h.v.app.vault, { adapter: memoryAdapter(cache) });
        await h.store.loadCache();
        return ids;
      });
      return { ok: await h.manager.editField(h.file("a.md"), ["ontology"], { id: "harbor" }), asked };
    };
    expect(await attempt(false)).toEqual({ ok: false, asked: [] });
    expect(notices.at(-1)).toContain("Ontology 'harbor' is not loaded.");
    expect(await attempt(true)).toEqual({ ok: true, asked: [["harbor"]] });
  });
});

describe("strict mode, for what is written many at a time or by a client", () => {
  const author = { agent: "test" };

  it("skips a relationship in a bulk change that the ontology does not allow, and says why", async () => {
    const h = await open({ "b.md": boat(1), "c.md": boat(2) });
    const acts = new GapActions(h.v.app as never, h.manager);
    const change = (type: string) => acts.apply(new Map([["b.md", [{ op: "add" as const, type, target: "c.md" }]]]));
    expect((await change("moors-at")).skipped).toEqual([{ path: "b.md", why: expect.stringContaining("strict mode") as string }]);
    expect((await change("tows")).skipped).toEqual([]);
  });

  it("refuses an MCP client's relationship and edit with the reason, and writes nothing", async () => {
    const h = await open({ "b.md": boat(1), "c.md": boat(2), "bad.md": quay(3, "  side: west") });
    const before = await h.text("b.md");
    expect(await h.mcp.addRelationship("b.md", { type: "moors-at", target: "c.md" }, author)).toEqual({ refused: expect.stringMatching(/^b\.md was not changed: strict mode/) as string });
    expect(await h.text("b.md")).toBe(before);
    expect(await h.mcp.addRelationship("b.md", { type: "tows", target: "c.md" }, author)).toHaveProperty("concept");
    expect(await h.mcp.editConcept("bad.md", { summary: "Short." }, author)).toHaveProperty("refused");
    h.settings.strictMode = false;
    expect(await h.mcp.editConcept("bad.md", { summary: "Short." }, author)).toHaveProperty("concept");
  });

  it("refuses an MCP client's new concept with an undeclared relationship type", async () => {
    const dot = { ".mif/ontologies/harbor.ontology.yaml": HARBOR, ".mif/config.yaml": "relationship_types: []\n" };
    const h = await open({ "b.md": boat(1) }, {}, dot);
    const input = (type: string) => ({ title: "New", body: "Text.", type: "semantic", citations: [], entities: [], relationships: [{ type, target: "b.md" }] });
    expect(await h.mcp.createConcept(input("farm:tows") as never, author)).toEqual({ refused: expect.stringMatching(/^Nothing was created: strict mode/) as string });
    expect([...h.v.files.keys()]).toEqual(["b.md"]);
    expect(await h.mcp.createConcept(input("relates-to") as never, author)).toHaveProperty("concept");
  });
});

describe("strict mode, for repairs and for what follows from a change", () => {
  const errors = (h: Awaited<ReturnType<typeof open>>, path: string) => h.manager.get(path)!.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);

  it("does not date a note whose edit it refused", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const h = await open({ "q.md": quay(1, "  code: Q1") });
      const before = await h.text("q.md");
      expect(await h.manager.editField(h.file("q.md"), ["entity", "depth"], "deep")).toBe(false);
      await vi.advanceTimersByTimeAsync(5000);
      expect(await h.text("q.md")).toBe(before);
    } finally {
      vi.useRealTimers();
    }
  });

  it("saves the removal of a wrong list entry, though the errors of the later ones move", async () => {
    const h = await open({ "a.md": note(1, "citations:\n  - text only\n  - citationType: other\n    citationRole: background\n    url: https://example.com/tides") });
    expect(errors(h, "a.md").length).toBeGreaterThan(1);
    expect(await h.manager.editField(h.file("a.md"), ["citations", 0], undefined)).toBe(true);
    expect(errors(h, "a.md")).not.toEqual([]);
  });

  it("saves a repair that shows errors which were hidden, and not one that adds another", async () => {
    const crlf = note(1, "").replace("created: 2026-01-01T00:00:00Z\n", "").replace(/\n/g, "\r\n");
    const h = await open({ "a.md": crlf, "t.md": quay(2, "  color: red").replace("entity_type: quay", "entity_type: kay"), "o.md": quay(3, "").replace("id: harbor", "id: harbour") });
    expect(errors(h, "a.md")).toEqual(["crlf"]);
    await h.manager.applyFix(h.file("a.md"), h.manager.get("a.md")!.diagnostics[0]!.fixes[0]!);
    expect(errors(h, "a.md")).toEqual(["missing-created"]);

    expect(errors(h, "t.md")).toEqual(["unknown-type"]);
    const now = await h.text("t.md");
    expect(h.manager.refusal("t.md", now.replace("entity_type: kay\n  color: red", "entity_type: quay\n  color: red\n  depth: deep"), now)).toContain("strict mode");
    expect(await h.manager.editField(h.file("t.md"), ["entity", "entity_type"], "quay")).toBe(true);
    expect(errors(h, "t.md").sort()).toEqual(["missing-attribute", "undeclared-attribute"]);

    expect(errors(h, "o.md")).toEqual(["ontology-not-found"]);
    expect(await h.manager.editField(h.file("o.md"), ["ontology", "id"], "harbor")).toBe(true);
    expect(errors(h, "o.md")).toEqual(["missing-attribute"]);
  });

  it("judges a target as it is now, before the index is built again", async () => {
    const h = await open({ "b.md": boat(1), "c.md": boat(2) });
    const c = h.file("c.md");
    expect(await h.manager.write(c, () => quay(2, "  code: Q2"))).toBe(true);
    await h.manager.analyzeFile(c);
    expect(await h.manager.addRelationship(h.file("b.md"), { type: "tows", target: "c.md" })).toBe(false);
    expect(await h.manager.addRelationship(h.file("b.md"), { type: "moors-at", target: "c.md" })).toBe(true);
  });

  it("undoes a bulk change that repaired errors", async () => {
    const rel = "\nrelationships:\n  - type: moors-at\n    target: /c.md";
    const h = await open({ "b.md": boat(1).replace("entity_type: boat", `entity_type: boat${rel}`), "c.md": boat(2) });
    const acts = new GapActions(h.v.app as never, h.manager);
    const made = await acts.apply(new Map([["b.md", [{ op: "retype" as const, type: "moors-at", target: "/c.md", to: "tows" }]]]));
    expect(made.skipped).toEqual([]);
    const back = await acts.apply(made.undo, { restore: made.texts });
    expect(back.skipped).toEqual([]);
    expect(await h.text("b.md")).toContain("type: moors-at");
  });

  it("asks for an ontology only when the change is the first to name it", async () => {
    const h = await open({ "a.md": note(1, "ontology:\n  id: far") }, { downloadOntologies: true }, {});
    const asked = vi.spyOn(h.store, "download").mockResolvedValue([]);
    await h.manager.editField(h.file("a.md"), ["title"], "Other");
    expect(asked).not.toHaveBeenCalled();
    await h.manager.editField(h.file("a.md"), ["ontology", "id"], "farther");
    expect(asked).toHaveBeenCalledTimes(1);
  });

  it("points relationships back when a concept is rejected, whatever else is wrong with the notes", async () => {
    const from = "2026-02-01T00:00:00Z";
    const files = {
      "old.md": boat(1),
      "new.md": boat(2).replace("entity_type: boat", `entity_type: boat\ntemporal:\n  validFrom: ${from}\nrelationships:\n  - type: supersedes\n    target: /old.md`),
      "c.md": quay(3, "  side: west", "\nrelationships:\n  - type: relates-to\n    target: /new.md") + "\n## Relationships\n\n- relates-to [Note 2](/new.md)\n",
    };
    const h = await open(files);
    Object.assign(h.v.app, { fileManager: { ...(h.v.app as { fileManager?: object }).fileManager, trashFile: async (f: { path: string }) => { h.v.files.delete(f.path); h.manager.forget(f.path); } } });
    expect(errors(h, "c.md")).toEqual(["missing-attribute", "wrong-value"]);
    expect(await h.mcp.reject("new.md")).toBe(true);
    expect(await h.text("c.md")).toContain("target: /old.md");
  });
});

describe("strict mode, for lists and for errors that change their words", () => {
  const errors = (h: Awaited<ReturnType<typeof open>>, path: string) => h.manager.get(path)!.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);

  it("removes a wrong entry though a later one names a number", async () => {
    const h = await open({ "c.md": boat(1), "note-2.md": boat(2), "b.md": boat(3).replace("entity_type: boat", "entity_type: boat\nrelationships:\n  - type: moors-at\n    target: /c.md\n  - type: moors-at\n    target: /note-2.md") });
    expect(errors(h, "b.md").filter((c) => c === "forbidden-target")).toHaveLength(2);
    expect(await h.manager.removeRelationship(h.file("b.md"), 0)).toBe(true);
  });

  it("saves a repair that changes the words of another error", async () => {
    const h = await open({ "a.md": note(1, "citations:\n  - citationType: other\n    citationRole: background") });
    expect(errors(h, "a.md").length).toBeGreaterThan(1);
    expect(await h.manager.editField(h.file("a.md"), ["citations", 0, "title"], "Tides")).toBe(true);
    expect(await h.manager.editField(h.file("a.md"), ["citations", 0, "url"], "https://example.com/tides")).toBe(true);
  });

  it("does not take a wrong version for an error that was hidden", async () => {
    const h = await open({ "o.md": quay(1, "  code: Q1").replace("id: harbor", "id: harbour") });
    const now = await h.text("o.md");
    expect(errors(h, "o.md")).toEqual(["ontology-not-found"]);
    const strict = h.manager.refusal("o.md", now.replace("id: harbour", 'id: harbor\n  version: "9.9"'), now);
    const loose = h.manager.refusal("o.md", now.replace("id: harbour", "id: harbor"), now);
    expect([strict, loose]).toEqual([expect.stringContaining("version 9.9"), undefined]);
  });

  it("keeps the mark of an edit made while a refused one was waiting", async () => {
    const h = await open({ "a.md": note(1, "") }, { downloadOntologies: true }, {});
    vi.spyOn(h.store, "download").mockImplementation(async () => (h.manager.markDirty("a.md"), []));
    const stamps = vi.spyOn(h.manager, "scheduleStamp");
    expect(await h.manager.editField(h.file("a.md"), ["ontology"], { id: "far" })).toBe(false);
    expect(stamps).toHaveBeenCalled();
    stamps.mockClear();
    const quiet = await open({ "a.md": note(1, "") });
    const none = vi.spyOn(quiet.manager, "scheduleStamp");
    expect(await quiet.manager.editField(quiet.file("a.md"), ["type"], "narrative")).toBe(false);
    expect(none).not.toHaveBeenCalled();
  });

  it("points other concepts at the one that a client superseded theirs with", async () => {
    const h = await open({ "old.md": boat(1), "c.md": quay(2, "  side: west", "\nrelationships:\n  - type: relates-to\n    target: /old.md") + "\n## Relationships\n\n- relates-to [Note 1](/old.md)\n" });
    const made = await h.mcp.createConcept({ title: "Newer", body: "Text.", type: "semantic", citations: [], entities: [], relationships: [], supersedes: "old.md" } as never, { agent: "test" });
    expect(made).toMatchObject({ left: [] });
    expect(await h.text("c.md")).not.toContain("target: /old.md");
  });

  it("gives the reason for each note that a migration leaves", async () => {
    const h = await open({ "q.md": quay(1, "  side: west").replace("title: Note 1", "title: Note 1\naliases: [x]") });
    const why: string[] = [];
    vi.spyOn(h.manager, "refusal").mockReturnValue("strict mode says no");
    expect(await h.manager.migrate(h.file("q.md"), (r) => why.push(r))).toBe(false);
    expect([why, notices]).toEqual([["strict mode says no"], []]);
  });

  it("fills in a new citation before it is saved, and keeps the dialog open when it is refused", async () => {
    installDom();
    const h = await open({ "a.md": note(1, "") });
    const model = topLevelModel("citations");
    expect(await h.manager.addItem(h.file("a.md"), ["citations"], structuredClone(model.template))).toBe(false);
    const asked: Array<[unknown, unknown]> = [];
    const box = document.createElement("div");
    const host = { commit: () => expect.unreachable(), add: (path: unknown, _m: unknown, template: unknown) => void asked.push([path, template]) };
    renderField(host, box, model, ["citations"], undefined, []);
    const button = (el: HTMLElement, text: string) => Array.from(el.querySelectorAll<HTMLElement>("button")).find((b) => b.textContent === text)!;
    button(box, "Add citation").onclick!({} as never);
    expect(asked).toEqual([[["citations"], model.template]]);
    const modal = new ListItemModal({} as never, model, asked[0]![1], (item) => h.manager.addItem(h.file("a.md"), ["citations"], item));
    const closed = vi.spyOn(modal, "close");
    modal.onOpen();
    const save = async () => await (button(modal.contentEl, "Save").onclick as unknown as () => Promise<void>)();
    await save();
    expect(closed).not.toHaveBeenCalled();
    const inputs = Array.from(modal.contentEl.querySelectorAll<HTMLInputElement>("input, select"));
    const set = (label: string, value: string) => {
      const row = Array.from(modal.contentEl.querySelectorAll<HTMLElement>(".mif-field")).find((r) => r.querySelector(".mif-field-label")?.textContent === `${label} *`)!;
      const input = row.querySelector<HTMLInputElement>("input, select")!;
      input.value = value;
      (input.onchange as unknown as () => void)();
    };
    expect(inputs.length).toBeGreaterThan(3);
    const labels = Array.from(modal.contentEl.querySelectorAll<HTMLElement>(".mif-field-label")).map((l) => l.textContent).filter((l) => l?.endsWith(" *"));
    const values: Record<string, string> = { title: "Tides", url: "https://example.com/tides", type: "other", role: "background" };
    for (const l of labels) set(l!.slice(0, -2), Object.entries(values).find(([k]) => l!.toLowerCase().includes(k))![1]);
    await save();
    expect(closed).toHaveBeenCalledTimes(1);
    expect(h.manager.get("a.md")!.frontmatter!.citations).toMatchObject([{ title: "Tides", url: "https://example.com/tides" }]);
  });
});

it("reads what is typed for a required attribute by its definition, a trait's too", () => {
  const def = parseOntology(`ontology: { id: yard, version: '1.0.0' }
traits: { coded: { fields: { code: { type: string } } } }
entity_types:
  - { name: shed, base: semantic, traits: [coded], schema: { required: [name, code, size, grade], properties: { size: { type: number }, grade: { enum: ["1", "2"] } } } }
`, "yard.yaml").def!;
  const shed = rulesOf(new Map([["yard", def]])).composed("yard", "shed")!;
  const read = Object.fromEntries(requiredAttributes(shed).map((a) => [a.name, attributeValue("1", a.allows)]));
  expect(read).toEqual({ code: "1", size: 1, grade: "1" });
  Object.assign(shed.type, { schema: { required: "code" } });
  expect(requiredAttributes(shed)).toEqual([]);
});

it("reads what is typed for an attribute as its value", () => {
  const any = () => true;
  expect(attributeValue(" 4.5 ", any)).toBe(4.5);
  expect(attributeValue("[north, south]", any)).toEqual(["north", "south"]);
  expect(attributeValue("42", (v) => typeof v === "string")).toBe("42");
  expect(attributeValue("a: b: c", any)).toBe("a: b: c");
  expect([attributeValue("#12", any), attributeValue("~", any), attributeValue("null", any)]).toEqual(["#12", "~", null]);
});
