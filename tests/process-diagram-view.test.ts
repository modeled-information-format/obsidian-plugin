// The process diagram in Obsidian (src/processDiagramView.ts): which process
// opens, what stands below the drawing, its links and buttons, and what a
// bundle without the names of its process is told.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { buildIndex, buildRegistry, loadYaml, toBundleConcept, vaultBlockOf } from "../src/engine";
import { installDom } from "./support/dom";
import { notices, rendered, TFile } from "./support/obsidian-stub";

const DIR = join(__dirname, "fixtures", "process-diagram");
const files = readdirSync(DIR).filter((f) => f.endsWith(".md"));
const block = vaultBlockOf(loadYaml(readFileSync(join(DIR, ".mif", "config.yaml"), "utf8")));
const expected = readFileSync(join(DIR, "expected", "repair.txt"), "utf8");

async function setup(opts: { active?: string; vaultBlock?: unknown; bundle?: boolean; scanning?: boolean } = {}) {
  const m = await import("../src/processDiagramView");
  const index = buildIndex(files.map((f) => toBundleConcept(f, readFileSync(join(DIR, f), "utf8"))!), buildRegistry(null), files);
  const info: { index?: typeof index; [key: string]: unknown } = { root: "vault", configIssues: [] as string[], index, vaultBlock: "vaultBlock" in opts ? opts.vaultBlock : block };
  const opened: string[] = [];
  const reloads: number[] = [];
  const saves: number[] = [];
  const changed: Array<() => void> = [];
  const leaves: Array<{ view: InstanceType<typeof m.ProcessDiagramView>; setViewState(s: { state: unknown }): Promise<void> }> = [];
  const app = {
    vault: { getAbstractFileByPath: (p: string) => (files.includes(p.slice(6)) && p !== "vault/mechanic.md" ? new TFile(p) : null) },
    workspace: {
      getActiveFile: () => (opts.active ? new TFile(opts.active.includes("/") ? opts.active : `vault/${opts.active}`) : null),
      requestSaveLayout: async () => void saves.push(1),
      openLinkText: async (p: string) => void opened.push(p),
      getLeavesOfType: () => leaves,
      getLeaf: () => {
        const leaf = {
          app,
          view: undefined as never,
          // As Obsidian: a new view is opened, then given its state.
          async setViewState(s: { state: unknown }) {
            if (!leaf.view) {
              leaf.view = new m.ProcessDiagramView(leaf as never, host as never) as never;
              leaves.push(leaf);
              await (leaf.view as { onOpen(): Promise<void> }).onOpen();
            }
            await (leaf.view as { setState(a: unknown, b: unknown): Promise<void> }).setState(s.state, {});
          },
        };
        return leaf;
      },
      revealLeaf: async () => {},
    },
  };
  const host = {
    app,
    manager: {
      bundleInfo: (root: string) => (opts.bundle === false || root !== "vault" ? undefined : info),
      scanning: opts.scanning ?? false,
      on: (_name: string, fn: () => void) => changed.push(fn),
      bundleRoots: () => (opts.bundle === false ? [] : ["vault"]),
      rootFor: (p: string) => (p.startsWith("vault/") ? "vault" : null),
      toBundlePath: (_root: string, p: string) => p.slice(6),
      toVaultPath: (root: string, p: string) => `${root}/${p}`,
      configPath: (root: string) => `${root}/.mif/config.yaml`,
      reloadBundleFiles: async () => void reloads.push(1),
    },
    activeRoot: () => "vault",
  };
  return { m, host: host as never, manager: host.manager, info, index, opened, reloads, saves, changed, leaves };
}

const settle = () => new Promise((r) => setTimeout(r, 0));
const buttons = (el: HTMLElement) => Array.from(el.querySelectorAll("button"));
const press = (el: HTMLElement, text: string) => buttons(el).find((b) => b.textContent === text)!.click();
const headings = (el: HTMLElement) => Array.from(el.querySelectorAll("h3")).map((h) => h.textContent);

async function modal(opts: Parameters<typeof setup>[0] = {}) {
  const s = await setup(opts);
  const box = new s.m.ProcessDiagramModal(s.host);
  const close = vi.spyOn(box, "close");
  box.onOpen();
  await settle();
  return { ...s, box, close, el: box.contentEl };
}

describe("the process diagram in Obsidian", () => {
  beforeEach(() => {
    installDom();
    notices.length = 0;
    rendered.length = 0;
  });

  it("draws the process that the active note belongs to, with the lists below it", async () => {
    const { el } = await modal({ active: "lights.md" });
    expect(rendered).toEqual([/```mermaid[\s\S]*?```/.exec(expected)![0]]);
    expect(headings(el)).toEqual(["What the forms mean", "Described by another process", "Relationships that lead out of the process"]);
    expect(Array.from(el.querySelectorAll("li")).map((li) => li.textContent)).toContain("Order the part explained-in Order a part");
  });

  it("opens the record of a link and closes the modal first; one that is gone is told", async () => {
    const { el, close, opened } = await modal({ active: "repair.md" });
    const link = (text: string) => Array.from(el.querySelectorAll("a")).find((a) => a.textContent === text)!;
    link("Order a part").click();
    expect(close).toHaveBeenCalled();
    expect(opened).toEqual(["vault/order-a-part.md"]);
    link("Mechanic").click();
    expect(notices).toEqual(["MIF: not in the vault: mechanic.md"]);
    expect(Array.from(el.querySelectorAll("a")).map((a) => a.textContent)).not.toContain("urn:mif:entity:tool:torque-wrench");
  });

  it("offers each process of the bundle, and draws the one chosen", async () => {
    const { el } = await modal();
    const pick = el.querySelector("select")!;
    expect(Array.from(pick.querySelectorAll("option")).map((o) => o.textContent)).toEqual(["Order a part", "Repair a bicycle"]);
    expect(rendered.at(-1)).toContain('subgraph process["Order a part"]');
    pick.value = "repair.md";
    pick.dispatchEvent(new window.Event("change"));
    await settle();
    expect(rendered.at(-1)).toContain('subgraph process["Repair a bicycle"]');
    expect(el.querySelector("select")!.value).toBe("repair.md");
  });

  it("copies the diagram and the lists as Markdown", async () => {
    const copied: string[] = [];
    vi.stubGlobal("navigator", { clipboard: { writeText: async (t: string) => void copied.push(t) } });
    const { el } = await modal({ active: "repair.md" });
    press(el, "Copy as Markdown");
    await settle();
    vi.unstubAllGlobals();
    expect(copied).toEqual([expected]);
    expect(notices).toEqual(["MIF: copied the process diagram."]);
  });

  it("goes on in one tab, which keeps its process", async () => {
    const { el, close, leaves, m, host } = await modal({ active: "repair.md" });
    press(el, "Open in a tab");
    await settle();
    expect(close).toHaveBeenCalled();
    const { view } = leaves[0]!;
    expect(view.getState()).toEqual({ root: "vault", process: "repair.md" });
    expect(buttons(view.contentEl).map((b) => b.textContent)).not.toContain("Open in a tab");
    await m.openProcessDiagramTab(host, { root: "vault", process: "order-a-part.md" });
    expect(leaves).toHaveLength(1);
    expect(view.getState()).toEqual({ root: "vault", process: "order-a-part.md" });
    expect(view.contentEl.querySelectorAll(".mif-ov-bar")).toHaveLength(1);
  });

  it("asks for the names when the configuration has none, and draws after Refresh", async () => {
    const { el, info, reloads } = await modal({ vaultBlock: undefined, active: "repair.md" });
    expect(rendered).toEqual([]);
    expect(el.textContent).toContain("Correct vault/.mif/config.yaml, then choose Refresh.");
    expect(el.textContent).toContain("vault/.mif/config.yaml/obsidian_mif/process_diagram: is not there");
    expect(el.querySelector("pre")!.textContent).toContain("processes: [workflow]");
    info.vaultBlock = block;
    press(el, "Refresh");
    await settle();
    expect(reloads).toEqual([1]);
    expect(rendered).toHaveLength(1);
  });

  it("says that no record is a process, and which name finds none", async () => {
    const { el } = await modal({ vaultBlock: { process_diagram: { processes: ["worfklow"], contains: ["holds-part"], order: ["goes-to"] } } });
    expect(el.textContent).toContain("No record of this bundle is a process.");
    expect(el.textContent).toContain("process_diagram/processes names the entity type 'worfklow', and no record of this bundle has it.");
  });

  it("shows the other problems of the configuration when it has no names", async () => {
    const s = await setup({ vaultBlock: undefined });
    s.info.configIssues = ["vault/.mif/config.yaml: bad indentation"];
    const box = new s.m.ProcessDiagramModal(s.host);
    box.onOpen();
    await settle();
    expect(box.contentEl.textContent).toContain("vault/.mif/config.yaml: bad indentation");
  });

  it("waits in a restored tab for the notes, then draws the process it was left with, once", async () => {
    const s = await setup();
    s.info.index = undefined;
    await s.m.openProcessDiagramTab(s.host, { root: "vault", process: "repair.md" });
    const { view } = s.leaves[0]!;
    expect(view.contentEl.textContent).toContain("The notes are still being read.");
    s.info.index = s.index;
    for (const fn of s.changed) fn();
    await settle();
    expect(rendered).toHaveLength(1);
    expect(rendered[0]).toContain('subgraph process["Repair a bicycle"]');
    for (const fn of s.changed) fn();
    await settle();
    expect(rendered).toHaveLength(1);
  });

  it("waits for the end of a scan, and then opens the process of the active note", async () => {
    const s = await modal({ active: "lights.md", scanning: true });
    expect(s.el.textContent).toContain("The notes are still being read.");
    s.manager.scanning = false;
    for (const fn of s.changed) fn();
    await settle();
    expect(rendered).toHaveLength(1);
    expect(rendered[0]).toContain('subgraph process["Repair a bicycle"]');
  });

  it("leaves a screen alone while a change to the notes would say the same", async () => {
    const s = await modal({ vaultBlock: undefined });
    const example = s.el.querySelector("pre");
    for (const fn of s.changed) fn();
    expect(s.el.querySelector("pre")).toBe(example);
    s.info.configIssues = ["another problem"];
    for (const fn of s.changed) fn();
    expect(s.el.textContent).toContain("another problem");
  });

  it("keeps a process that is not there now, and saves the one chosen instead", async () => {
    const s = await setup();
    await s.m.openProcessDiagramTab(s.host, { root: "vault", process: "gone.md" });
    const { view } = s.leaves[0]!;
    rendered.length = 0;
    await view.surface.render();
    expect(rendered).toEqual([]);
    expect(view.contentEl.textContent).toContain("gone.md is not a process of this bundle now.");
    expect(view.getState()).toEqual({ root: "vault", process: "gone.md" });
    const pick = view.contentEl.querySelector("select")!;
    pick.value = "repair.md";
    pick.dispatchEvent(new window.Event("change"));
    await settle();
    expect(view.getState()).toEqual({ root: "vault", process: "repair.md" });
    expect(s.saves).toEqual([1]);
  });

  it("tells a failed Refresh and stays usable", async () => {
    const { el, manager } = await modal({ active: "repair.md" });
    manager.reloadBundleFiles = async () => { throw new Error("no access"); };
    press(el, "Refresh");
    await settle();
    expect(notices).toEqual(["MIF: could not read the .mif files: no access"]);
    expect(buttons(el).find((b) => b.textContent === "Refresh")!.disabled).toBe(false);
  });

  it("does not take a note outside the bundle for one inside, and says when a bundle is gone", async () => {
    const s = await setup({ active: "other/repair.md" });
    expect(s.m.activeProcess(s.host)).toEqual({ root: "vault" });
    await s.m.openProcessDiagramTab(s.host, { root: "old" });
    expect(s.leaves[0]!.view.contentEl.textContent).toContain('The bundle "old" is no longer set up.');
  });

  it("asks for a bundle when there is none", async () => {
    expect((await modal({ bundle: false })).el.textContent).toContain("Set up a MIF bundle first.");
  });
});
