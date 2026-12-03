// The ontology views in Obsidian (src/ontologyViewsHost.ts): each view as a
// modal and in a tab, opening a file from the health board, the Lens's
// actions, and the profile built from a bundle.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { buildIndex, buildRegistry, parseOntology, toBundleConcept, type Corpus } from "../src/engine";
import { installDom } from "./support/dom";
import { notices, rendered, TFile } from "./support/obsidian-stub";

const ONTOLOGY = `
ontology:
  id: example
  version: "1.0.0"
entity_types:
  - name: capability
    base: semantic
  - name: meeting
    base: episodic
  - name: phase
    base: semantic
relationships:
  relates-to:
    from: []
    to: []
  nested-in:
    from: [capability]
    to: [capability]
`;

const concept = (path: string, type: string, rels: Array<[string, string]> = []) =>
  toBundleConcept(path, `---
id: ${path.replace(/\W/g, "-")}
type: semantic
created: 2026-01-01T00:00:00Z
ontology:
  id: example
entity:
  name: ${path}
  entity_type: ${type}
${rels.length ? `relationships:\n${rels.map(([t, to]) => `  - type: ${t}\n    target: ${to}`).join("\n")}\n` : ""}---
# ${path}
`)!;

function setup(opts: { bundle?: boolean } = {}) {
  const def = parseOntology(ONTOLOGY, "vault/.mif/ontologies/example.ontology.yaml").def!;
  const corpus: Corpus = new Map([[def.id, def]]);
  const concepts = [
    concept("caps/a.md", "capability", [["nested-in", "/caps/b.md"]]),
    concept("caps/b.md", "capability"),
    concept("Notes/m.md", "meeting", [["nested-in", "/Notes/p.md"]]),
    concept("Notes/p.md", "phase"),
  ];
  const index = buildIndex(concepts, buildRegistry(null), concepts.map((c) => c.path));
  const opened: string[] = [];
  const revealed: string[] = [];
  const leaves = new Map<string, { view: unknown }>();
  const files = new Map(concepts.map((c) => [`vault/${c.path}`, new TFile(`vault/${c.path}`)]));
  const app = {
    vault: {
      adapter: { exists: async () => false, read: async () => "" },
      getAbstractFileByPath: (p: string) => files.get(p) ?? null,
    },
    metadataCache: { getFileCache: () => ({ frontmatter: { entity: { entity_type: "meeting" } } }) },
    workspace: {
      getActiveFile: () => files.get("vault/Notes/m.md"),
      openLinkText: async (p: string) => void opened.push(p),
      on: () => ({}),
      getLeavesOfType: (t: string) => (leaves.has(t) ? [leaves.get(t)] : []),
      getLeaf: () => {
        const leaf = {
          app,
          view: undefined as unknown,
          async setViewState(s: { type: string }) {
            const { OntologyTabView, ONTOLOGY_VIEWS } = await import("../src/ontologyViewsHost");
            leaf.view = new OntologyTabView(leaf as never, ONTOLOGY_VIEWS.find((v) => v.type === s.type)!, host as never, controls);
            leaves.set(s.type, leaf);
            await (leaf.view as { open(): Promise<void> }).open();
          },
          loadIfDeferred: async () => {},
        };
        return leaf;
      },
      revealLeaf: async () => {},
    },
  };
  const reloads: number[] = [];
  const host = {
    app,
    manager: {
      bundleInfo: (root: string) =>
        opts.bundle === false || root !== "vault" ? undefined : { root, index, corpus, localOntologies: [def], entities: new Map() },
      /** As MifManager does: the .mif files read again, here an ontology edited on disk. */
      reloadBundleFiles: async () => {
        reloads.push(1);
        const next = parseOntology(ONTOLOGY.replace('version: "1.0.0"', 'version: "1.1.0"'), "vault/.mif/ontologies/example.ontology.yaml").def!;
        corpus.set(next.id, next);
      },
    },
    defaultOntology: () => "mif-base",
    noteFolders: () => ["Notes"],
    isCatalogCopy: () => false,
    activeRoot: () => "vault",
    revealPanel: async (t: string) => void revealed.push(t),
  };
  let controls!: import("../src/ontologyViewsHost").OntologyViewsControls;
  return {
    host,
    opened,
    revealed,
    reloads,
    leaves,
    async controls() {
      const m = await import("../src/ontologyViewsHost");
      controls = new m.OntologyViewsControls(host as never);
      return { m, controls };
    },
  };
}

/** A modal's open() runs onOpen and resolves once the view is drawn. */
async function open(modal: { onOpen(): void; contentEl: HTMLElement }) {
  modal.onOpen();
  for (let i = 0; i < 20 && !modal.contentEl.querySelector(".ov-board, .ov-atlas, .ov-lens-view, .mif-ov-markdown p, p.mif-muted:not(:empty)"); i++) await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
}

describe("ontology views in Obsidian", () => {
  beforeEach(() => {
    const win = installDom();
    (globalThis as Record<string, unknown>).DOMParser = win.DOMParser;
    notices.length = 0;
    rendered.length = 0;
  });

  it("builds the profile of the chain the concepts declare, notes apart", async () => {
    const s = setup();
    const { m } = await s.controls();
    const p = await m.vaultProfile(s.host as never, "vault");
    if (typeof p === "string") throw new Error(p);
    expect(p.ontologyId).toBe("example");
    expect(p.ontologies[0]!.extendable).toBe(true);
    expect(p.types.find((t) => t.name === "meeting")!.count).toMatchObject({ kit: 0, notes: 1 });
    expect(p.undeclared[0]).toMatchObject({ from: "meeting", rel: "nested-in", to: "phase", files: ["vault/Notes/m.md"] });
    expect(p.history).toEqual([]);
  });

  it("says why there is no profile when the bundle is missing", async () => {
    const s = setup({ bundle: false });
    const { m } = await s.controls();
    expect(await m.vaultProfile(s.host as never, "vault")).toBe("Set up a MIF bundle first.");
  });

  it("opens the health board as a modal, and a file from it, closing the modal first", async () => {
    const s = setup();
    const { m, controls } = await s.controls();
    const modal = controls.openModal(m.ONTOLOGY_HEALTH_VIEW);
    const close = vi.spyOn(modal, "close");
    await open(modal);
    const el = modal.contentEl;
    expect(el.classList.contains("mif-ov-host")).toBe(true);
    expect(el.querySelector(".mif-ov-title")!.textContent).toBe("Ontology health");
    expect(el.querySelector(".ov-tiles")).not.toBeNull();
    expect(el.textContent).toContain("example 1.0.0");
    expect(el.querySelector(".mif-ov-bar .mif-muted")!.textContent).toMatch(/^example 1\.0\.0 · vault · Built \d\d:\d\d:\d\d in \d+ ms$/);
    const link = el.querySelector<HTMLElement>(".ov-open")!;
    expect(link.getAttribute("data-path")).toBe("vault/Notes/m.md");
    link.click();
    expect(close).toHaveBeenCalled();
    expect(s.opened).toEqual(["vault/Notes/m.md"]);
  });

  it("opens each view in a tab, with no modal title or tab button", async () => {
    const s = setup();
    const { m, controls } = await s.controls();
    for (const spec of m.ONTOLOGY_VIEWS) {
      const view = await controls.openTab(spec.type);
      expect(view, spec.type).toBeDefined();
      expect(view!.getDisplayText()).toBe(spec.title);
      expect(view!.contentEl.querySelector(".mif-ov-title")).toBeNull();
      expect(Array.from(view!.contentEl.querySelectorAll("button")).map((b) => b.textContent)).not.toContain("Open in a tab");
    }
    expect(s.leaves.get(m.ONTOLOGY_ATLAS_VIEW)!.view).toBeInstanceOf(m.OntologyTabView);
    expect((s.leaves.get(m.ONTOLOGY_ATLAS_VIEW)!.view as { contentEl: HTMLElement }).contentEl.querySelector(".ov-atlas-map")).not.toBeNull();
    expect(rendered.some((md) => md.includes("```mermaid"))).toBe(true);
  });

  it("stamps the time and how long the build took, in ms under a second and s above", async () => {
    const { stamp } = await import("../src/ontologyViewsHost");
    const at = new Date(2026, 11, 2, 20, 35, 51);
    expect(stamp("Built", 0, at, 12.4)).toBe("Built 20:35:51 in 12 ms");
    expect(stamp("Built", 0, new Date(2026, 11, 2, 0, 5, 0), 3)).toBe("Built 00:05:00 in 3 ms");
    expect(stamp("Refreshed", 0, at, 0.2)).toBe("Refreshed 20:35:51 in 1 ms");
    expect(stamp("Refreshed", 0, at, 707)).toBe("Refreshed 20:35:51 in 707 ms");
    expect(stamp("Refreshed", 0, at, 1449)).toBe("Refreshed 20:35:51 in 1.4 s");
  });

  it("Refresh reads the .mif files again before it draws", async () => {
    const s = setup();
    const { m, controls } = await s.controls();
    const modal = controls.openModal(m.ONTOLOGY_HEALTH_VIEW);
    await open(modal);
    expect(modal.contentEl.textContent).toContain("example 1.0.0");
    expect(s.reloads).toEqual([]);
    const button = Array.from(modal.contentEl.querySelectorAll("button")).find((b) => b.textContent === "Refresh")!;
    button.click();
    expect(button.disabled).toBe(true);
    for (let i = 0; i < 20 && !modal.contentEl.textContent!.includes("example 1.1.0"); i++) await new Promise((r) => setTimeout(r, 0));
    expect(s.reloads).toEqual([1]);
    expect(modal.contentEl.textContent).toContain("example 1.1.0");
    expect(modal.contentEl.querySelector(".mif-ov-bar .mif-muted")!.textContent).toMatch(/^example 1\.1\.0 · vault · Refreshed \d\d:\d\d:\d\d in \d+ ms$/);
    expect(Array.from(modal.contentEl.querySelectorAll("button")).find((b) => b.textContent === "Refresh")!.disabled).toBe(false);
  });

  it("moves a modal into a tab", async () => {
    const s = setup();
    const { m, controls } = await s.controls();
    const modal = controls.openModal(m.ONTOLOGY_ATLAS_VIEW);
    const close = vi.spyOn(modal, "close");
    await open(modal);
    Array.from(modal.contentEl.querySelectorAll("button")).find((b) => b.textContent === "Open in a tab")!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(close).toHaveBeenCalled();
    expect(s.leaves.has(m.ONTOLOGY_ATLAS_VIEW)).toBe(true);
  });

  it("opens the Lens on the active note's type, and its actions go to the atlas and the ontology panel", async () => {
    const s = setup();
    const { m, controls } = await s.controls();
    const lens = controls.openModal(m.ONTOLOGY_LENS_VIEW);
    await open(lens);
    expect(lens.contentEl.querySelector(".ov-lens-view")!.getAttribute("data-type")).toBe("meeting");
    expect(lens.contentEl.querySelector(".ov-follow")).toBeNull();
    const opens = vi.spyOn(controls, "openModal");
    lens.contentEl.querySelector<HTMLElement>('.ov-action[data-action="atlas"]')!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(opens).toHaveBeenCalledWith(m.ONTOLOGY_ATLAS_VIEW, null, expect.any(Function));
    const lens2 = controls.openModal(m.ONTOLOGY_LENS_VIEW);
    await open(lens2);
    lens2.contentEl.querySelector<HTMLElement>('.ov-action[data-action="ontology"]')!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(s.revealed).toEqual(["mif-ontology"]);
  });

  it("recenters the Lens on a neighbor, redrawing through the views", async () => {
    const s = setup();
    const { m } = await s.controls();
    const view = await (await s.controls()).controls.openTab(m.ONTOLOGY_LENS_VIEW);
    const el = view!.contentEl;
    expect(el.querySelector(".ov-follow")).not.toBeNull();
    el.querySelector<HTMLElement>('.ov-node[data-type="phase"]')!.dispatchEvent(new window.Event("click", { bubbles: true }) as never);
    expect(el.querySelector(".ov-lens-view")!.getAttribute("data-type")).toBe("phase");
  });
});
