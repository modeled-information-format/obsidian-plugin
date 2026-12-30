// The process diagram in Obsidian: a process drawn from its records, with
// what the forms mean and what leads out of it below. It opens as a modal or
// in a tab and writes to no note. The model, the text of the diagram and the
// configuration it needs are the engine's (src/engine/process-diagram.ts).

import { Component, ItemView, MarkdownRenderer, Modal, Notice, TFile, type App, type ViewStateResult, type WorkspaceLeaf } from "obsidian";

import {
  branchNote, PROCESS_EXAMPLE, processesOf, processLegend, processMarkdown, processMermaid, processModel, processPaths, processSettings, recordName, unusedNames,
  type BundleIndex, type OutwardLink, type ProcessModel, type ProcessNames,
} from "./engine";
import type { MifManager } from "./manager";

export const PROCESS_DIAGRAM_VIEW = "mif-process-diagram";
const TITLE = "Process diagram";

export interface ProcessDiagramHost {
  app: App;
  manager: MifManager;
  /** The bundle the active note is in, or the first. */
  activeRoot(): string | undefined;
}

/** Which process is drawn: a bundle, and the path of the process record in it. */
export interface ProcessTarget {
  root?: string;
  process?: string;
}

/** The bundle of the active note, and the process that the note is or belongs to. */
export function activeProcess(host: ProcessDiagramHost): ProcessTarget {
  const root = host.activeRoot();
  if (root === undefined) return {};
  const { index, vaultBlock } = host.manager.bundleInfo(root) ?? {};
  const { names } = processSettings(vaultBlock);
  const file = host.app.workspace.getActiveFile();
  const process = index && names && file && host.manager.rootFor(file.path) === root ? processesOf(index, names, host.manager.toBundlePath(root, file.path))[0] : undefined;
  return process === undefined ? { root } : { root, process };
}

/** What there is to show: a process, or why there is none. */
interface Look {
  root?: string;
  /** The processes to choose from: path and name. */
  choices: Array<[string, string]>;
  process?: { index: BundleIndex; names: ProcessNames; path: string };
  why?: string;
  lines: string[];
  example?: boolean;
}

function look(host: ProcessDiagramHost, target: ProcessTarget): Look {
  const { manager } = host;
  const asked = target.process === undefined && target.root === undefined ? activeProcess(host) : target;
  const { root } = asked;
  const none = (why: string, more: Partial<Look> = {}): Look => ({ ...(root === undefined ? {} : { root }), choices: [], lines: [], why, ...more });
  const info = root === undefined ? undefined : manager.bundleInfo(root);
  if (root !== undefined && !info && manager.bundleRoots().length) return none(`${root ? `The bundle "${root}"` : "The vault bundle"} is no longer set up. Open the diagram again from a note of another bundle.`);
  if (root === undefined || !info) return none("Set up a MIF bundle first.");
  if (!info.index || manager.scanning) return none("The notes are still being read.");
  const { index } = info;
  const { names, problems } = processSettings(info.vaultBlock);
  if (!names) {
    const config = manager.configPath(root);
    return none(`The configuration of this bundle does not say how a process is recorded. Correct ${config}, then choose Refresh.`, {
      // The file's other problems too: one that cannot be read has no section either.
      lines: [...new Set([...problems.map((p) => `${config}${p.path}: ${p.message}`), ...info.configIssues])],
      example: true,
    });
  }
  const lines = unusedNames(index, names);
  const paths = processPaths(index, names);
  const path = asked.process ?? (asked.root === host.activeRoot() ? activeProcess(host).process : undefined) ?? paths[0];
  if (path === undefined) return none("No record of this bundle is a process.", { lines });
  const choices = paths.map((p): [string, string] => [p, recordName(index.concepts.get(p)!)]);
  // Another process in its place would pass for the one asked for.
  if (!paths.includes(path)) return none(`${path} is not a process of this bundle now. Choose another one above, or correct the record.`, { choices, lines });
  return { root, choices, lines, process: { index, names, path } };
}

/** What a modal and a tab have in common. */
class Surface {
  target: ProcessTarget = {};
  /** The drawing under way: a later one makes an earlier one stop. */
  private turn = 0;
  /** What is on the screen in place of a diagram, or undefined when a diagram is. */
  private instead?: string;
  constructor(
    private readonly host: ProcessDiagramHost,
    private readonly el: HTMLElement,
    private readonly component: Component,
    /** In a modal: how to close it, and how to go on in a tab. */
    private readonly modal?: { close: () => void; openTab: (target: ProcessTarget) => void },
  ) {}

  /**
   * Draws, and tries again while there is nothing to draw: a tab restored at
   * startup is there before the notes are read. What would only say the same
   * again is left alone, so that a choice being made is not disturbed.
   */
  async start(): Promise<void> {
    this.component.registerEvent(this.host.manager.on("changed", () => {
      if (this.instead === undefined) return;
      const now = look(this.host, this.target);
      if (now.process || JSON.stringify(now) !== this.instead) void this.render();
    }));
    await this.render();
  }

  async refresh(): Promise<void> {
    try {
      await this.host.manager.reloadBundleFiles();
    } catch (err) {
      new Notice(`MIF: could not read the .mif files: ${(err as Error).message}`);
    }
    await this.render();
  }

  async render(): Promise<void> {
    const turn = ++this.turn;
    const { el, host, modal } = this;
    const now = look(host, this.target);
    const { root, choices, process, why, lines, example } = now;
    this.instead = process ? undefined : JSON.stringify(now);
    el.empty();
    el.addClass("mif-ov-host");
    const bar = el.createDiv({ cls: "mif-ov-bar" });
    if (modal) bar.createEl("h2", { text: TITLE, cls: "mif-ov-title" });
    const button = (text: string, label: string, run: (b: HTMLButtonElement) => void) => {
      const b = bar.createEl("button", { text });
      b.setAttribute("aria-label", label);
      b.addEventListener("click", () => run(b));
    };
    button("Refresh", "Read the notes and the .mif files again", (b) => {
      b.disabled = true;
      void this.refresh();
    });
    if (modal) {
      button("Open in a tab", "Open this diagram in a tab", () => {
        modal.close();
        modal.openTab(this.target);
      });
    }
    const body = el.createDiv({ cls: "mif-ov-markdown" });
    const say = (text: string) => body.createEl("p", { cls: "mif-muted", text });

    if (choices.length > (process ? 1 : 0)) {
      const pick = bar.createEl("select", { cls: "dropdown" });
      pick.setAttribute("aria-label", "Process");
      for (const [path, name] of choices) pick.createEl("option", { text: name }).value = path;
      if (process) pick.value = process.path;
      else pick.selectedIndex = -1;
      pick.addEventListener("change", () => {
        this.target = { root, process: pick.value };
        if (!modal) void host.app.workspace.requestSaveLayout();
        void this.render();
      });
    }
    if (!process || root === undefined) {
      say(why ?? "");
      list(body, undefined, lines);
      if (example) {
        say("An example with invented names. Put the names of your own ontology in their place:");
        body.createEl("pre").createEl("code", { text: PROCESS_EXAMPLE });
      }
      return;
    }
    this.target = { root, process: process.path };
    const model = processModel(process.index, process.names, process.path)!;
    button("Copy as Markdown", "Copy the diagram and the lists below it as Markdown", () => void copy(processMarkdown(model)));

    const drawing = body.createDiv({ cls: "markdown-rendered" });
    await MarkdownRenderer.render(host.app, `\`\`\`mermaid\n${processMermaid(model)}\n\`\`\``, drawing, "", this.component);
    if (turn !== this.turn) return;
    list(body, "What does not fit together", model.problems);
    list(body, "Names in the configuration that no record has", lines);
    list(body, "What the forms mean", processLegend(model));
    this.links(body, root, model, "Described by another process", model.subprocesses);
    this.links(body, root, model, "Relationships between the process and its elements", model.framed);
    this.links(body, root, model, "Relationships that lead out of the process", model.outward);
  }

  private links(body: HTMLElement, root: string, model: ProcessModel, title: string, rows: OutwardLink[]): void {
    if (!rows.length) return;
    body.createEl("h3", { text: title });
    const ul = body.createEl("ul");
    for (const row of rows) {
      const li = ul.createEl("li");
      const from = model.elements.find((e) => e.id === row.from) ?? model;
      this.link(li, root, from.name, from.path);
      li.createSpan({ text: ` ${row.type} ` });
      this.link(li, root, row.name, row.path);
      if (row.branches?.length) li.createSpan({ text: branchNote(row) });
    }
  }

  private link(li: HTMLElement, root: string, text: string, path?: string): void {
    if (!path) {
      li.createSpan({ text });
      return;
    }
    const a = li.createEl("a", { text });
    a.setAttribute("href", "#");
    a.addEventListener("click", (e) => {
      e.preventDefault();
      this.modal?.close();
      const file = this.host.app.vault.getAbstractFileByPath(this.host.manager.toVaultPath(root, path));
      if (file instanceof TFile) void this.host.app.workspace.openLinkText(file.path, "", "tab");
      else new Notice(`MIF: not in the vault: ${path}`);
    });
  }
}

function list(body: HTMLElement, title: string | undefined, lines: string[]): void {
  if (!lines.length) return;
  if (title) body.createEl("h3", { text: title });
  const ul = body.createEl("ul");
  for (const text of lines) ul.createEl("li", { text });
}

async function copy(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    new Notice("MIF: copied the process diagram.");
  } catch (err) {
    new Notice(`MIF: could not copy: ${(err as Error).message}`);
  }
}

export class ProcessDiagramModal extends Modal {
  readonly component = new Component();
  readonly surface: Surface;
  constructor(host: ProcessDiagramHost) {
    super(host.app);
    this.surface = new Surface(host, this.contentEl, this.component, { close: () => this.close(), openTab: (target) => void openProcessDiagramTab(host, target) });
    this.surface.target = activeProcess(host);
  }
  override onOpen(): void {
    this.modalEl.addClass("mif-ov-modal");
    this.component.load();
    void this.surface.start();
  }
  override onClose(): void {
    this.component.unload();
    this.contentEl.empty();
  }
}

export class ProcessDiagramView extends ItemView {
  readonly surface: Surface;
  constructor(leaf: WorkspaceLeaf, host: ProcessDiagramHost) {
    super(leaf);
    this.surface = new Surface(host, this.contentEl, this);
  }
  override getViewType() {
    return PROCESS_DIAGRAM_VIEW;
  }
  override getDisplayText() {
    return TITLE;
  }
  override getIcon() {
    return "git-fork";
  }
  /** Kept with the layout, so that the tab shows the same process after a restart. */
  override getState(): Record<string, unknown> {
    return { ...super.getState(), ...this.surface.target };
  }
  override async setState(state: unknown, result: ViewStateResult): Promise<void> {
    await super.setState(state, result);
    const { root, process } = (state ?? {}) as Record<string, unknown>;
    this.surface.target = { ...(typeof root === "string" ? { root } : {}), ...(typeof process === "string" ? { process } : {}) };
    await this.surface.render();
  }
  override async onOpen() {
    await this.surface.start();
  }
}

/** Opens the diagram in a tab of the main area, or turns the one already open to this process. */
export async function openProcessDiagramTab(host: ProcessDiagramHost, target: ProcessTarget = activeProcess(host)): Promise<void> {
  const { workspace } = host.app;
  const leaf = workspace.getLeavesOfType(PROCESS_DIAGRAM_VIEW)[0] ?? workspace.getLeaf("tab");
  await leaf.setViewState({ type: PROCESS_DIAGRAM_VIEW, active: true, state: { ...target } });
  await workspace.revealLeaf(leaf);
}
