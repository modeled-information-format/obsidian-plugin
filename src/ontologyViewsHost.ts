// The ontology views in Obsidian: the health board, the atlas, the Lens, and
// the diagrams. Each opens as a modal or in a tab. The profile they render is
// built from the bundle's ontology chain and concepts (src/engine/ontologyProfile.ts);
// the views themselves are the pure renderers in src/ontologyViews/views.cjs.

import { Component, FileSystemAdapter, ItemView, MarkdownRenderer, Modal, Notice, Platform, TFile, type App, type WorkspaceLeaf } from "obsidian";

import { buildProfile, ontologySize, profileOntologyId, type OntologyProfile, type ProfileHistoryPoint } from "./engine";
import type { MifManager } from "./manager";
import { ONTOLOGY_VIEW } from "./semanticViews";
import V from "./ontologyViews/views.cjs";
import { clearable } from "./searchBox";

export const ONTOLOGY_HEALTH_VIEW = "mif-ontology-health";
export const ONTOLOGY_ATLAS_VIEW = "mif-ontology-atlas";
export const ONTOLOGY_LENS_VIEW = "mif-ontology-lens";
export const ONTOLOGY_DIAGRAMS_VIEW = "mif-ontology-diagrams";

/** What the views need of the plugin. */
export interface OntologyViewsHost {
  app: App;
  manager: MifManager;
  /** The ontology to profile when no concept declares one that is loaded. */
  defaultOntology(): string;
  /** Bundle-relative folders whose concepts count as notes. */
  noteFolders(): readonly string[];
  /** Whether a bundle-local ontology is a verbatim copy of the catalog's. */
  isCatalogCopy(def: { id: string; sha256?: string }): boolean;
  /** The bundle the active note is in, or the first. */
  activeRoot(): string | undefined;
  /** Show one of the plugin's panels. */
  revealPanel(type: string): Promise<void>;
}

interface Spec {
  type: string;
  title: string;
  icon: string;
  markdown?: boolean;
}

export const ONTOLOGY_VIEWS: readonly Spec[] = [
  { type: ONTOLOGY_HEALTH_VIEW, title: "Ontology health", icon: "activity" },
  { type: ONTOLOGY_ATLAS_VIEW, title: "Ontology atlas", icon: "map" },
  { type: ONTOLOGY_LENS_VIEW, title: "Ontology lens", icon: "focus" },
  { type: ONTOLOGY_DIAGRAMS_VIEW, title: "Ontology diagrams", icon: "workflow", markdown: true },
];

const LENS_ACTIONS = [
  { id: "atlas", label: "Show in the atlas" },
  { id: "health", label: "Ontology health" },
  { id: "files", label: "Search files of this type" },
  { id: "ontology", label: "Open the ontology panel" },
];

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// --- the profile -----------------------------------------------------------------

/** Growth of the extendable ontologies from git, desktop only; cached by HEAD and the files asked about. */
const historyCache = new Map<string, ProfileHistoryPoint[]>();

type ExecFile = (cmd: string, args: string[], opts: { cwd: string; maxBuffer?: number; timeout?: number }, cb: (err: Error | null, stdout: string) => void) => void;

async function gitHistory(app: App, files: string[]): Promise<ProfileHistoryPoint[]> {
  const adapter = app.vault.adapter;
  if (!files.length || !Platform.isDesktopApp || !(adapter instanceof FileSystemAdapter)) return [];
  const execFile = (window.require("child_process") as { execFile: ExecFile }).execFile;
  const cwd = adapter.getBasePath();
  const git = (args: string[]) =>
    new Promise<string>((resolve, reject) => execFile("git", args, { cwd, maxBuffer: 32 << 20, timeout: 60_000 }, (err, out) => (err ? reject(err) : resolve(out))));
  try {
    const head = (await git(["rev-parse", "HEAD"])).trim();
    const key = `${head}\u0000${files.join("\u0000")}`;
    const cached = historyCache.get(key);
    if (cached) return cached;
    const log = await git(["log", "--reverse", "--format=%h %ad", "--date=short", "--", ...files]);
    const out: ProfileHistoryPoint[] = [];
    for (const line of log.split("\n").map((l) => l.trim()).filter(Boolean)) {
      const [commit = "", date = ""] = line.split(" ");
      const point = { commit, date, types: 0, relationships: 0, attributes: 0 };
      for (const f of files) {
        let text: string;
        try {
          text = await git(["show", `${commit}:./${f}`]);
        } catch {
          continue; // not in that commit
        }
        const size = ontologySize(text);
        if (!size) continue;
        point.types += size.types;
        point.relationships += size.relationships;
        point.attributes += size.attributes;
      }
      out.push(point);
    }
    historyCache.set(key, out);
    return out;
  } catch {
    return []; // not a git repository, or no git
  }
}

/** The profile of a bundle's ontology chain, or why there is none. */
export async function vaultProfile(host: OntologyViewsHost, root: string): Promise<OntologyProfile | string> {
  const info = host.manager.bundleInfo(root);
  if (!info?.index) return "Set up a MIF bundle first.";
  const declared = new Map<string, number>();
  for (const c of info.index.concepts.values()) {
    const id = isObj(c.frontmatter.ontology) ? c.frontmatter.ontology.id : undefined;
    if (typeof id === "string") declared.set(id, (declared.get(id) ?? 0) + 1);
  }
  const ontologyId = profileOntologyId(declared, info.corpus, host.defaultOntology());
  if (!ontologyId) return declared.size ? "None of the ontologies the concepts declare is loaded. Download them, or add them to .mif/ontologies." : "No concept declares an ontology yet.";
  const local = new Map(info.localOntologies.map((d) => [d.id, d]));
  const extendable = new Set([...local.values()].filter((d) => !host.isCatalogCopy(d)).map((d) => d.id));
  const files = new Map([...local.values()].map((d) => [d.id, d.source]));
  const adapter = host.app.vault.adapter;
  const ledgerPath = `${root ? `${root}/` : ""}.mif/ontology-ledger.json`;
  let ledger: unknown;
  try {
    if (await adapter.exists(ledgerPath)) ledger = JSON.parse(await adapter.read(ledgerPath));
  } catch {
    ledger = undefined;
  }
  try {
    const chainFiles = [...extendable].map((id) => files.get(id)).filter((f): f is string => !!f).sort();
    return buildProfile({
      ontologyId,
      corpus: info.corpus,
      index: info.index,
      root,
      entities: info.entities.values(),
      noteFolders: host.noteFolders(),
      extendable,
      files,
      ledger,
      history: await gitHistory(host.app, chainFiles),
    });
  } catch (err) {
    return `The ontology chain of ${ontologyId} cannot be read: ${(err as Error).message}`;
  }
}

/** "Refreshed 20:35:51 in 0.7 s": the local time and the elapsed time since `started`. */
export function stamp(verb: string, started: number, now = new Date(), elapsed = performance.now() - started): string {
  const time = now.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  return `${verb} ${time} in ${elapsed < 1000 ? `${Math.max(1, Math.round(elapsed))} ms` : `${(elapsed / 1000).toFixed(1)} s`}`;
}

// --- rendering -----------------------------------------------------------------

/** What a modal and a tab have in common. */
abstract class Surface {
  unbind: (() => void) | null = null;
  center: string | null = null;
  follow = false;
  lens: { draw: (type: string) => void; unbind: () => void } | null = null;
  constructor(readonly spec: Spec, readonly host: OntologyViewsHost, readonly controls: OntologyViewsControls) {}
  abstract get el(): HTMLElement;
  abstract get component(): Component;
  abstract get isModal(): boolean;
  /** Close a modal before something else opens; a tab stays. */
  abstract dismiss(): void;
  lensOpts() {
    return this.isModal ? { follow: false, actions: LENS_ACTIONS } : { follow: true, followOn: this.follow, actions: LENS_ACTIONS };
  }

  /** Re-read the bundle's .mif files and its notes' latest state, then draw again. */
  async refresh(): Promise<void> {
    const body = this.el.querySelector<HTMLElement>(".mif-ov-bar ~ div");
    body?.empty();
    body?.createEl("p", { cls: "mif-muted", text: "Reading the ontology chain…" });
    const started = performance.now();
    await this.host.manager.reloadBundleFiles();
    await this.render({ started, verb: "Refreshed" });
  }

  /** Draw the view. The bar ends with when it was built and how long that took, a reload included. */
  async render(timing: { started: number; verb: string } = { started: performance.now(), verb: "Built" }): Promise<void> {
    this.unbind?.();
    this.unbind = null;
    const el = this.el;
    el.empty();
    el.addClass("mif-ov-host");
    const bar = el.createDiv({ cls: "mif-ov-bar" });
    if (this.isModal) bar.createEl("h2", { text: this.spec.title, cls: "mif-ov-title" });
    const refresh = bar.createEl("button", { text: "Refresh" });
    refresh.setAttribute("aria-label", "Read the notes and the .mif files again");
    refresh.addEventListener("click", () => {
      refresh.disabled = true;
      void this.refresh();
    });
    if (this.isModal) {
      const tab = bar.createEl("button", { text: "Open in a tab" });
      tab.addEventListener("click", () => {
        this.dismiss();
        void this.controls.openTab(this.spec.type);
      });
    }
    const note = bar.createSpan({ cls: "mif-muted" });
    const body = el.createDiv({ cls: this.spec.markdown ? "mif-ov-markdown markdown-rendered" : "" });
    body.createEl("p", { cls: "mif-muted", text: "Reading the ontology chain…" });
    const root = this.host.activeRoot();
    const p = root === undefined ? "Set up a MIF bundle first." : await vaultProfile(this.host, root);
    body.empty();
    if (typeof p === "string") {
      body.createEl("p", { cls: "mif-muted", text: p });
      return;
    }
    const label = `${p.ontologyId} ${p.ontologyVersion}${root ? ` · ${root}` : ""}`;
    note.setText(label);
    try {
      await this.draw(body, p);
    } catch (err) {
      body.setText((err as Error).message);
    }
    note.setText(`${label} · ${stamp(timing.verb, timing.started)}`);
  }

  private async draw(body: HTMLElement, p: OntologyProfile): Promise<void> {
    switch (this.spec.type) {
      case ONTOLOGY_HEALTH_VIEW:
        V.setHTML(body, V.healthBoard(p));
        this.unbind = V.bind(body, p, {
          open: (path) => {
            this.dismiss();
            this.controls.openFile(path);
          },
        });
        return;
      case ONTOLOGY_ATLAS_VIEW:
        V.setHTML(body, V.atlas(p, this.center ? { type: this.center } : undefined));
        this.unbind = V.bindAtlas(body, p);
        body.querySelectorAll<HTMLInputElement>(".ov-search").forEach((find) => clearable(find));
        return;
      case ONTOLOGY_LENS_VIEW: {
        V.setHTML(body, V.lens(p, this.center ?? activeType(this.host.app), this.lensOpts()));
        const h = V.bindLens(body, p, {
          action: (id, type) => void this.controls.lensAction(id, type, this),
          center: (type) => {
            this.center = type;
          },
          follow: (on) => {
            this.follow = on;
            if (on) this.followActive();
          },
        }, this.lensOpts());
        this.lens = h;
        this.unbind = h.unbind;
        return;
      }
      case ONTOLOGY_DIAGRAMS_VIEW:
        await MarkdownRenderer.render(this.host.app, V.diagramsMarkdown(p, { scope: "all", level: 2 }), body, "", this.component);
        return;
    }
  }

  followActive(): void {
    const type = activeType(this.host.app);
    if (type && type !== this.center && this.lens) this.lens.draw(type);
  }
}

/** The entity type of the note in the active editor, if it declares one. */
function activeType(app: App): string | null {
  const f = app.workspace.getActiveFile();
  const fm = f ? app.metadataCache.getFileCache(f)?.frontmatter : undefined;
  const t = isObj(fm?.entity) ? fm.entity.entity_type : undefined;
  return typeof t === "string" && t ? t : null;
}

class ModalSurface extends Surface {
  constructor(spec: Spec, host: OntologyViewsHost, controls: OntologyViewsControls, private readonly modal: OntologyModal) {
    super(spec, host, controls);
  }
  get el() {
    return this.modal.contentEl;
  }
  get component() {
    return this.modal.component;
  }
  get isModal() {
    return true;
  }
  dismiss() {
    this.modal.close();
  }
}

class TabSurface extends Surface {
  constructor(spec: Spec, host: OntologyViewsHost, controls: OntologyViewsControls, private readonly view: OntologyTabView) {
    super(spec, host, controls);
  }
  get el() {
    return this.view.contentEl;
  }
  get component() {
    return this.view;
  }
  get isModal() {
    return false;
  }
  dismiss() {}
}

export class OntologyModal extends Modal {
  readonly component = new Component();
  readonly surface: Surface;
  afterRender?: (m: OntologyModal) => void;
  constructor(app: App, spec: Spec, host: OntologyViewsHost, controls: OntologyViewsControls, center?: string | null) {
    super(app);
    this.surface = new ModalSurface(spec, host, controls, this);
    this.surface.center = center ?? null;
  }
  override onOpen(): void {
    this.modalEl.addClass("mif-ov-modal");
    this.component.load();
    void this.surface.render().then(() => this.afterRender?.(this));
  }
  override onClose(): void {
    this.surface.unbind?.();
    this.component.unload();
    this.contentEl.empty();
  }
}

/** The spec of the tab view being constructed: ItemView's constructor calls getDisplayText() before the subclass can set a field. */
let constructing: Spec | undefined;

export class OntologyTabView extends ItemView {
  readonly surface: Surface;
  private readonly specOf: Spec;
  constructor(leaf: WorkspaceLeaf, spec: Spec, host: OntologyViewsHost, controls: OntologyViewsControls) {
    constructing = spec;
    try {
      super(leaf);
    } finally {
      constructing = undefined;
    }
    this.specOf = spec;
    this.surface = new TabSurface(spec, host, controls, this);
  }
  private get spec(): Spec {
    return this.specOf ?? constructing!; // specOf is unset while ItemView's constructor runs
  }
  override getViewType() {
    return this.spec.type;
  }
  override getDisplayText() {
    return this.spec.title;
  }
  override getIcon() {
    return this.spec.icon;
  }
  override async onOpen() {
    if (this.spec.type === ONTOLOGY_LENS_VIEW)
      this.registerEvent(this.app.workspace.on("active-leaf-change", () => {
        if (this.surface.follow) this.surface.followActive();
      }));
    await this.surface.render();
  }
  override async onClose() {
    this.surface.unbind?.();
  }
}

/** Opening the views, and what their links and buttons do. */
export class OntologyViewsControls {
  constructor(private readonly host: OntologyViewsHost) {}

  spec(type: string): Spec {
    return ONTOLOGY_VIEWS.find((s) => s.type === type)!;
  }

  /** Open a view as a modal. The Lens opens on the active note's entity type when it has one. */
  openModal(type: string, center?: string | null, afterRender?: (m: OntologyModal) => void): OntologyModal {
    const m = new OntologyModal(this.host.app, this.spec(type), this.host, this, center ?? (type === ONTOLOGY_LENS_VIEW ? activeType(this.host.app) : null));
    m.afterRender = afterRender;
    m.open();
    return m;
  }

  /** Open a view in a tab of the main area, or show the one already open. */
  async openTab(type: string): Promise<OntologyTabView | undefined> {
    const { workspace } = this.host.app;
    let leaf = workspace.getLeavesOfType(type)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type, active: true });
    }
    await workspace.revealLeaf(leaf);
    await leaf.loadIfDeferred();
    return leaf.view instanceof OntologyTabView ? leaf.view : undefined;
  }

  openFile(path: string): void {
    const f = this.host.app.vault.getAbstractFileByPath(path);
    if (f instanceof TFile) void this.host.app.workspace.openLinkText(f.path, "", "tab");
    else new Notice(`MIF: not in the vault: ${path}`);
  }

  /** Run a Lens action on a type. From a modal, the atlas and health board open as modals too. */
  async lensAction(id: string, type: string, from: Surface): Promise<void> {
    const select = (el: HTMLElement) => {
      const tile = Array.from(el.querySelectorAll<HTMLElement>(".ov-atlas-map .ov-type")).find((t) => t.dataset.type === type);
      if (tile) {
        tile.click();
        tile.scrollIntoView({ block: "center" });
      }
    };
    if (id === "atlas" || id === "health") {
      const view = id === "atlas" ? ONTOLOGY_ATLAS_VIEW : ONTOLOGY_HEALTH_VIEW;
      if (from.isModal) {
        from.dismiss();
        this.openModal(view, null, id === "atlas" ? (m) => select(m.contentEl) : undefined);
        return;
      }
      const tab = await this.openTab(view);
      if (tab && id === "atlas") select(tab.contentEl);
    } else if (id === "files") {
      from.dismiss();
      const search = (this.host.app as unknown as { internalPlugins?: { getPluginById(id: string): { instance?: { openGlobalSearch(q: string): void } } | null } }).internalPlugins?.getPluginById("global-search");
      if (search?.instance) search.instance.openGlobalSearch(`"entity_type: ${type}"`);
      else new Notice("MIF: turn on the core search plugin to find files of a type.");
    } else if (id === "ontology") {
      from.dismiss();
      await this.host.revealPanel(ONTOLOGY_VIEW);
    }
  }
}
