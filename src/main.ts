// MIF for Obsidian — authoring and Level 1 validation.

import { FileSystemAdapter, MarkdownRenderChild, MarkdownView, normalizePath, Notice, Platform, Plugin, TFile, type App, type Command, type WorkspaceLeaf } from "obsidian";

import { ActionModal } from "./actionModal";
import { accessCleanLines, blockCleanLines, comparisonMarkdown, evaluationMarkdown, modelText, recordedModel, retrievalWriteLines, verificationLines, COMMAND_ACTIONS, RESERVED_FILENAMES, compressionState, hasCitationSection, newConceptText, newOntologyReference, promoteToConcept, rulesOf, targetStyle, typeActions, updateFrontmatter, visibleNamespaces, visibleTypes, type BaseScope, type BaseType, type ConceptRef, type Corpus, type OntologyDef } from "./engine";
import { isFirstBodySection, renderCompressed } from "./compressionView";
import { MifManager } from "./manager";
import { BundlePicker, ConfirmModal, ConvertModal, NewConceptModal, ReportModal, requiredAttributes, slugify, type NewConceptInput, type OntologyHints } from "./modals";
import { DEFAULT_SETTINGS, loadSettings, type MifSettings } from "./settings";
import { MifSettingTab } from "./settingTab";
import { runFidelitySpike } from "./spikes/fidelity";
import { runLinkSpike } from "./spikes/links";
import { BUILD_ID } from "./build";
import { OntologyStore } from "./ontologyStore";
import { MigrationModal, RELATED_VIEW, RelatedView, RelationshipModal, type RelationshipDraft } from "./relations";
import { FileReview } from "./fileReview";
import { decorateExplorer, FRESHNESS_VIEW, FreshnessView, freshnessLabel } from "./freshnessView";
import { PROPERTIES_VIEW, PropertiesView } from "./propertiesView";
import { addEntityReference, ENTITIES_VIEW, EntitiesView, ONTOLOGY_VIEW, OntologyView } from "./semanticViews";
import { DIAGNOSTICS_VIEW, DiagnosticsView, REPORT_VIEW, ReportView } from "./views";
import { MifApi } from "./api";
import { registerMifBasesView } from "./basesView";
import { GraphLabels } from "./graphLabels";
import { FindByPropertyModal, writeConceptsBase } from "./nestedBases";
import { FOLD_MODES, FrontmatterFold, keepNativeFold, SETTLE_MS, type FoldView } from "./frontmatterFold";
import { NestedProperties } from "./nestedProperties";
import { NestedSearch } from "./nestedSearch";
import { bundleIngestText, indexLineText, IndexPicker, indexStatusLines, ingestNotice, ingestText, MifCli, problemText, SearchModal, type BundleIngest, type SearchFilters } from "./cliBridge";
import { Evaluation } from "./evaluation";
import { EvaluationModal, EvaluationReportModal, RunPicker } from "./evaluationView";
import { GAPS_VIEW, GapsView, UndoModal } from "./gapsView";
import { COVERAGE_VIEW, CoverageView } from "./storeViews";
import { GRAPH_VIEW, GraphView } from "./graphView";
import { JSONLD_VIEW, JsonLdView } from "./jsonldView";
import { McpService, VaultMcpHost, type McpModule } from "./mcpHost";
import { EMBEDDED_MCP, ensureMcpFile, type UnpackNode } from "./mcpUnpack";
import { reviewBanners, ReviewNotice } from "./reviewNotice";
import { confirmReject, PromoteModal, REVIEW_VIEW, ReviewView } from "./reviewView";
import { watchDiagrams } from "./diagramView";
import { openProcessDiagramTab, PROCESS_DIAGRAM_VIEW, ProcessDiagramModal, ProcessDiagramView } from "./processDiagramView";
import { ONTOLOGY_ATLAS_VIEW, ONTOLOGY_DIAGRAMS_VIEW, ONTOLOGY_HEALTH_VIEW, ONTOLOGY_LENS_VIEW, ONTOLOGY_VIEWS, OntologyTabView, OntologyViewsControls } from "./ontologyViewsHost";

export default class MifPlugin extends Plugin {
  override settings: MifSettings = DEFAULT_SETTINGS;
  manager!: MifManager;
  store!: OntologyStore;
  /** Read-only API for other plugins and DataviewJS: app.plugins.plugins.mif.api */
  api!: MifApi;
  cli!: MifCli;
  /** The retrieval evaluation: question files, runs, and comparisons. */
  evaluation!: Evaluation;
  mcp!: McpService;
  mcpHost!: VaultMcpHost;
  /** The ontology views: health board, atlas, Lens, and diagrams. */
  ontologyViews!: OntologyViewsControls;
  /** Nested frontmatter in Obsidian's own Properties panel, search and graph. */
  nestedProperties!: NestedProperties;
  frontmatterFold!: FrontmatterFold;
  nestedSearch!: NestedSearch;
  graphLabels!: GraphLabels;
  /** Whether the Bases core plugin was on when the plugin loaded. */
  private basesOn = false;
  /** The notice that nested search is not available has been shown since it last worked. */
  private searchWarned = false;
  private readonly boxCommands = new Map<string, Command>();
  private statusEl?: HTMLElement;
  private reviewEl?: HTMLElement;
  private ingestEl?: HTMLElement;
  private reviewRibbon?: HTMLElement;
  private reviewNotice?: ReviewNotice;
  /** The notes have been read: before, an empty queue would say nothing waits. */
  private scanned = false;

  override async onload(): Promise<void> {
    // Views are registered before anything is awaited: Obsidian may restore
    // the saved layout while onload is suspended, and a leaf restored before
    // its view type exists never gets the view.
    this.store = new OntologyStore(this.app, this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`);
    this.manager = new MifManager(this.app, () => this.settings, this.store);
    // Each factory is logged (developer log) so a view that never appears can be traced.
    const view = <V>(type: string, make: (leaf: WorkspaceLeaf) => V) =>
      this.registerView(type, (leaf) => {
        try {
          const v = make(leaf);
          this.manager.debug("view-created", { type });
          return v as never;
        } catch (err) {
          this.manager.debug("view-create-error", { type, message: (err as Error).message, stack: (err as Error).stack?.split("\n").slice(0, 6) });
          throw err;
        }
      });
    view(DIAGNOSTICS_VIEW, (leaf) => new DiagnosticsView(leaf, this));
    view(REPORT_VIEW, (leaf) => new ReportView(leaf, this));
    view(RELATED_VIEW, (leaf) => new RelatedView(leaf, this));
    view(ONTOLOGY_VIEW, (leaf) => new OntologyView(leaf, this));
    view(ENTITIES_VIEW, (leaf) => new EntitiesView(leaf, this));
    view(PROPERTIES_VIEW, (leaf) => new PropertiesView(leaf, this));
    view(FRESHNESS_VIEW, (leaf) => new FreshnessView(leaf, this));
    view(JSONLD_VIEW, (leaf) => new JsonLdView(leaf, this));
    view(GRAPH_VIEW, (leaf) => new GraphView(leaf, this));
    view(COVERAGE_VIEW, (leaf) => new CoverageView(leaf, this));
    view(GAPS_VIEW, (leaf) => new GapsView(leaf, { manager: this.manager, cli: this.cli, gapActions: this.mcpHost?.gapActions, editRelationship: (f, i, t) => this.editRelationship(f, i, t) }));
    view(REVIEW_VIEW, (leaf) => new ReviewView(leaf, this));
    const ontologyHost = {
      app: this.app,
      manager: this.manager,
      defaultOntology: () => this.settings.defaultOntology,
      noteFolders: () => this.settings.ontologyNoteFolders,
      isCatalogCopy: (def: { id: string; sha256?: string }) => this.manager.ontologyAddress(def) !== undefined,
      activeRoot: () => this.activeRoot(),
      revealPanel: (type: string) => this.revealView(type),
    };
    this.ontologyViews = new OntologyViewsControls(ontologyHost);
    for (const spec of ONTOLOGY_VIEWS) view(spec.type, (leaf) => new OntologyTabView(leaf, spec, ontologyHost, this.ontologyViews));
    view(PROCESS_DIAGRAM_VIEW, (leaf) => new ProcessDiagramView(leaf, ontologyHost));
    this.addCommand({ id: "open-process-diagram", name: "Open process diagram", callback: () => new ProcessDiagramModal(ontologyHost).open() });
    this.addCommand({ id: "open-process-diagram-tab", name: "Open process diagram in a tab", callback: () => void openProcessDiagramTab(ontologyHost) });
    this.cli = new MifCli(this.app, this.manager, () => this.settings);
    this.cli.pluginVersion = this.manifest.version;
    this.evaluation = new Evaluation(this.app, this.manager, this.cli, () => this.manifest.version);
    this.api = new MifApi(this.manager, this.evaluation);
    this.register(() => this.cli.dispose());
    // The MCP server: desktop only, off until this vault turns it on. Node's
    // http is reached lazily, so the plugin still loads on mobile.
    this.mcpHost = new VaultMcpHost(this.app, this.manager, this.cli, () => this.settings, this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`);
    this.mcpHost.fileReview = new FileReview(this.app, this.manager, () => this.settings.reviewFileWrites);
    this.mcp = new McpService(
      this.mcpHost,
      () => this.settings,
      () => (Platform.isDesktopApp ? (window.require("http") as typeof import("node:http")) : undefined),
      () => this.loadMcp(),
      this.manifest.version,
      (event, detail) => this.manager.debug(event, detail),
    );
    this.register(() => void this.mcp.dispose());
    // Bases (Obsidian 1.10+): a "MIF table" view with level, freshness, trust.
    this.basesOn = registerMifBasesView(this, this.api, this.manager);
    const debug = (event: string, detail?: Record<string, unknown>) => this.manager.debug(event, detail);
    this.nestedProperties = new NestedProperties(this, { app: this.app, manager: this.manager, mode: () => this.settings.nestedProperties, revealView: (type) => this.revealView(type) });
    this.register(() => this.nestedProperties.dispose());
    this.frontmatterFold = new FrontmatterFold({
      views: () => this.app.workspace.getLeavesOfType("markdown").map((leaf) => leaf.view).filter((v) => v instanceof MarkdownView),
      isConcept: (path) => !!this.manager.get(path)?.isConcept,
      current: () => this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit)?.view,
      mode: () => this.settings.foldFrontmatter,
      keptOpen: (path) => this.settings.frontmatterKeptOpen.includes(path),
      debug,
    });
    // A click on the Properties heading raises no workspace event. Note what the user chose as the click ends,
    // not on a timer: a window in the background runs its timers late, and the view may have changed by then.
    const watched = new WeakSet<Document>();
    const watchHeading = (doc: Document) => {
      if (watched.has(doc)) return;
      watched.add(doc);
      this.registerDomEvent(doc, "click", (evt) => {
        if ((evt.target as Element | null)?.closest?.(".metadata-properties-heading")) {
          this.frontmatterFold.sync(Date.now(), true);
        }
      });
    };
    watchHeading(document);
    this.registerEvent(this.app.workspace.on("window-open", (_win, win) => watchHeading(win.document)));
    // Pop-out windows that were open before the plugin loaded.
    this.app.workspace.onLayoutReady(() => this.app.workspace.iterateAllLeaves((leaf) => watchHeading(leaf.view.containerEl.ownerDocument)));
    // Every drawn Mermaid diagram gets a button that opens it large.
    watchDiagrams(this);
    const undoFoldStore = keepNativeFold(this.app, (path) => this.frontmatterFold.nativeFor(path));
    debug("fold-store", { kept: !!undoFoldStore });
    // Unloading gives every note back the fold Obsidian had for it.
    this.register(() => {
      window.clearTimeout(this.foldSettleTimer);
      this.frontmatterFold.reset();
      undoFoldStore?.();
    });
    this.nestedSearch = new NestedSearch(this.app, debug);
    this.register(() => this.nestedSearch.remove());
    this.graphLabels = new GraphLabels(this.app, this.manager, debug);
    this.register(() => this.graphLabels.stop());

    this.settings = loadSettings(await this.loadData());
    this.addSettingTab(new MifSettingTab(this.app, this));

    this.statusEl = this.addStatusBarItem();
    this.statusEl.addClass("mif-status", "mod-clickable");
    this.statusEl.onclick = () => void this.revealView(DIAGNOSTICS_VIEW);
    // How many agent-written concepts wait for review; hidden when none do.
    this.reviewEl = this.addStatusBarItem();
    this.reviewEl.addClass("mif-status", "mod-clickable");
    this.reviewEl.onclick = () => void this.revealView(REVIEW_VIEW);
    this.reviewEl.hide();
    // Any ingest, also one nobody asked for (catching up at startup); hidden when there is none.
    this.ingestEl = this.addStatusBarItem();
    this.ingestEl.addClass("mif-status", "mod-clickable");
    this.ingestEl.onclick = () => void this.revealView(COVERAGE_VIEW);
    this.ingestEl.hide();
    this.register(this.cli.onProgress(() => this.refreshIngest()));
    this.registerInterval(window.setInterval(() => this.refreshIngest(), 1000));
    this.reviewNotice = new ReviewNotice({
      count: () => (this.scanned ? this.mcpHost.reviewItems().length : 0),
      unasked: () => (this.scanned && !this.settings.reviewFileWrites && !this.settings.reviewFileWritesAsked ? (this.mcpHost.fileReview?.written() ?? 0) : 0),
      open: () => void this.revealView(REVIEW_VIEW),
      answer: (on) => void this.setFileReview(on),
    });
    this.register(() => this.reviewNotice?.dispose());
    // In every window: a note can be open in one of its own.
    this.register(() => this.app.workspace.iterateAllLeaves((leaf) => leaf.view.containerEl.querySelectorAll(".mif-review-banner").forEach((e) => e.remove())));
    // A reminder comes back by itself, also while nothing changes.
    this.registerInterval(window.setInterval(() => this.refreshReview(), 60_000));
    this.register(() => this.manager.dispose());

    this.registerCommands();
    this.addRibbonIcon("layout-grid", "MIF: run an action or open a concept", () => this.openActions());
    // On a phone there is no status bar: the count is here too.
    this.reviewRibbon = this.addRibbonIcon("bot", "MIF agent review", () => void this.revealView(REVIEW_VIEW));
    this.reviewRibbon.addClass("mif-review-ribbon");
    this.addRibbonIcon("list-checks", "MIF bundle report", () => void this.revealView(REPORT_VIEW));

    this.app.workspace.onLayoutReady(async () => {
      this.manager.debug("loaded", { build: BUILD_ID, version: this.manifest.version });
      // Before the scans: a search restored with the workspace should find the patch already there.
      this.applySearch();
      await this.store.loadCache();
      await this.manager.loadBundles();
      await this.manager.scanAll();
      void this.manager.ensureOntologies();
      await this.mcpHost.fileReview?.load();
      this.scanned = true;
      this.applyNested();
      this.registerVaultEvents();
      this.refreshStatus();
      if (this.settings.mcpEnabled) {
        void this.mcp.sync().then((status) => {
          if (status.state === "failed") new Notice(`MIF: ${status.reason}`, 10_000);
        });
      }
      // Learn the mif-cli version once, so its commands can say when it is too old;
      // then catch up on what was added or changed while the plugin was not running.
      if (Platform.isDesktopApp && "bin" in this.cli.lookup()) {
        void this.cli.checkVersion().then(() => this.reconcileStores());
      }
    });
  }

  private registerVaultEvents(): void {
    const { vault, workspace } = this.app;
    this.registerEvent(this.manager.on("changed", () => {
      this.refreshStatus();
      // Clients listening for changes are told which concepts changed.
      this.mcp.changed();
      this.scheduleExplorer();
      this.graphLabels.invalidate();
      this.nestedProperties.decorate();
      this.scheduleFold();
    }));
    this.registerEvent(workspace.on("file-open", (file) => {
      this.refreshStatus();
      this.scheduleFold();
      // Counted in the bundle's access file while access is tracked; the note is not written.
      if (file) this.manager.noteAccess(file.path);
      void this.manager.flushPendingStamps();
    }));
    // An edited note is stamped once you have left it (see MifManager.scheduleStamp).
    this.registerEvent(workspace.on("active-leaf-change", () => {
      void this.manager.flushPendingStamps();
      this.scheduleFold();
    }));
    this.registerEvent(workspace.on("layout-change", () => {
      this.scheduleExplorer();
      this.nestedProperties.decorate();
      this.scheduleFold();
      this.graphLabels.wake();
      void this.manager.flushPendingStamps();
    }));
    // Freshness moves with the clock: refresh badges every ten minutes.
    this.registerInterval(window.setInterval(() => {
      this.refreshStatus();
      this.scheduleExplorer();
    }, 600_000));
    this.scheduleExplorer();
    this.registerEvent(
      workspace.on("editor-change", (_editor, info) => {
        // Only typing counts as an edit to stamp. Obsidian also fires this when it reloads a note that
        // changed on disk (a sync, a git checkout) into an open tab; that note is not the one being typed in.
        if (info.file && workspace.activeEditor?.file?.path === info.file.path) this.manager.markDirty(info.file.path);
      }),
    );
    this.registerEvent(this.app.metadataCache.on("changed", () => void this.manager.noteActivity()));
    this.registerEvent(
      vault.on("modify", async (file) => {
        if (!(file instanceof TFile)) return;
        void this.manager.noteActivity(file);
        if (file.path.endsWith(".mif/config.yaml")) return this.reloadBundles();
        const a = await this.manager.analyzeFile(file);
        this.manager.scheduleStamp(file);
        // Keeps an existing vector store in step with the note, while the note's bundle has background ingest on; the note itself is not written.
        if (a?.isConcept && this.manager.retrievalFor(file.path).backgroundIngest) this.cli.scheduleIngest(file);
      }),
    );
    this.registerEvent(
      vault.on("create", async (file) => {
        if (!(file instanceof TFile)) return;
        const a = await this.manager.analyzeFile(file);
        // A note that arrives whole (copied in, written by another tool) gets no later edit to trigger on.
        if (a?.isConcept && this.manager.retrievalFor(file.path).backgroundIngest) this.cli.scheduleIngest(file);
      }),
    );
    this.registerEvent(vault.on("delete", (file) => {
      this.manager.forget(file.path);
      void this.moveKeptOpen(file.path, undefined);
    }));
    this.registerEvent(vault.on("rename", (file, oldPath) => {
      this.manager.handleRename(file, oldPath);
      void this.moveKeptOpen(oldPath, file.path);
    }));
  }

  async reloadBundles(): Promise<void> {
    const ingesting = (root: string) => this.manager.retrieval(root).values.backgroundIngest;
    const before = new Set(this.manager.bundleRoots().filter(ingesting));
    await this.manager.loadBundles();
    await this.manager.scanAll();
    await this.mcpHost.fileReview?.load();
    void this.manager.ensureOntologies();
    // A configuration file that has just turned background ingest on for a bundle: catch that bundle's store up, as turning the setting on does.
    const turnedOn = this.manager.bundleRoots().filter((root) => ingesting(root) && !before.has(root));
    if (turnedOn.length && Platform.isDesktopApp && "bin" in this.cli.lookup()) void this.cli.reconcile((root) => turnedOn.includes(root));
  }

  /** Bring up to date the existing vector store of every bundle that has background ingest on. */
  reconcileStores(): Promise<void> {
    return this.cli.reconcile((root) => this.manager.retrieval(root).values.backgroundIngest);
  }

  /** Turn review of directly written notes on or off; on, it begins with the next note. */
  async setFileReview(on: boolean): Promise<void> {
    this.settings.reviewFileWrites = on;
    this.settings.reviewFileWritesAsked = true;
    await this.saveSettings();
    await this.mcpHost.fileReview?.load();
    this.manager.trigger("changed", null);
  }

  addEntityReference(file: TFile): void {
    addEntityReference(this.app, this.manager, file);
  }

  /**
   * The MCP server's code is loaded only here: on desktop, when a vault turns
   * the server on. It is carried inside main.js and written out as mcp.cjs
   * beside it first (src/mcpUnpack.ts). Mobile never reads it.
   * It is named .cjs because Node decides how to load a .js file from the
   * nearest package.json above it, and a vault can sit inside a project whose
   * package.json says "type": "module"; .cjs is CommonJS wherever it is.
   */
  private loadMcp(): McpModule | undefined {
    const adapter = this.app.vault.adapter;
    if (!Platform.isDesktopApp || !(adapter instanceof FileSystemAdapter)) return undefined;
    try {
      const path = window.require("path") as typeof import("node:path");
      const file = path.join(adapter.getBasePath(), this.manifest.dir ?? `${this.app.vault.configDir}/plugins/${this.manifest.id}`, "mcp.cjs");
      const node = { fs: window.require("fs") as UnpackNode["fs"], zlib: window.require("zlib") as UnpackNode["zlib"], crypto: window.require("crypto") as UnpackNode["crypto"], Buffer: (window.require("buffer") as { Buffer: UnpackNode["Buffer"] }).Buffer };
      const unpacked = ensureMcpFile(file, EMBEDDED_MCP, node);
      if (unpacked !== "present") this.manager.debug("mcp-unpack", { result: unpacked });
      // A reloaded plugin must get the file now on disk, not the copy Node cached at the last load.
      const load = window.require;
      delete load.cache[load.resolve(file)];
      const mod = load(file) as Partial<McpModule>;
      return typeof mod.startEndpoint === "function" ? (mod as McpModule) : undefined;
    } catch (err) {
      this.manager.debug("mcp-load-failed", { message: (err as Error).message });
      return undefined;
    }
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  /** The folders the bases the plugin writes are kept to: the ones it reads concepts from. */
  private baseScope(): BaseScope {
    return { roots: this.settings.bundleRoots, excluded: this.settings.excludedFolders, reserved: [...RESERVED_FILENAMES] };
  }

  private foldSettleTimer = 0;

  /** Fold concepts' frontmatter in Reading view: now, and once more after Obsidian has applied a loading note's saved folds. */
  private scheduleFold(): void {
    window.clearTimeout(this.foldSettleTimer);
    this.frontmatterFold.sync();
    this.foldSettleTimer = window.setTimeout(() => this.frontmatterFold.sync(), SETTLE_MS / 2);
  }

  /** Put the fold setting into force, dropping what was opened and closed by hand. */
  applyFold(): void {
    this.frontmatterFold.reset();
    this.frontmatterFold.sync();
  }

  /** The open note's view, when it is a concept shown where the fold applies. */
  private foldTarget(): FoldView | undefined {
    const view = this.app.workspace.getActiveViewOfType(MarkdownView) as unknown as FoldView | null;
    return this.frontmatterFold.applies(view) ? view : undefined;
  }

  /** A kept-open note keeps that when it is renamed, and loses it when it is deleted. */
  private async moveKeptOpen(from: string, to: string | undefined): Promise<void> {
    const kept = this.settings.frontmatterKeptOpen;
    const moved = kept.flatMap((p) => (p === from ? (to ? [to] : []) : p.startsWith(`${from}/`) ? (to ? [`${to}${p.slice(from.length)}`] : []) : [p]));
    if (moved.length === kept.length && moved.every((p, i) => p === kept[i])) return;
    this.settings.frontmatterKeptOpen = moved;
    await this.saveSettings();
  }

  /** Put the nested-property settings into force: the Properties rows, the search patch, the graph labels. */
  applyNested(): void {
    this.nestedProperties.apply();
    this.graphLabels.set(this.settings.graphLinkTypes);
    this.applySearch();
  }

  private applySearch(): void {
    const was = this.nestedSearch.installed;
    void this.nestedSearch.set(this.settings.nestedSearch).then((ok) => {
      if (ok) this.searchWarned = false;
      else if (!this.searchWarned && (this.searchWarned = true)) new Notice("MIF: nested property search could not be turned on in this version of Obsidian. Find concepts by property still works.", 10_000);
      if (ok && this.nestedSearch.installed !== was) this.rerunDottedSearches();
    });
  }

  /** A search already showing a dotted property query ran before the patch changed: run it again. */
  private rerunDottedSearches(): void {
    for (const leaf of this.app.workspace.getLeavesOfType("search")) {
      const view = leaf.view as unknown as { getQuery?: () => unknown; setQuery?: (query: string) => void };
      try {
        const query = view.getQuery?.();
        if (typeof query === "string" && /\[[^\]:]*\.[^\]]*\]/.test(query)) view.setQuery?.(query);
      } catch {
        // The search view is not the shape expected: its results stay as they are until the next search.
      }
    }
  }

  private explorerTimer = 0;

  private scheduleExplorer(): void {
    window.clearTimeout(this.explorerTimer);
    this.explorerTimer = window.setTimeout(() => {
      const n = decorateExplorer(this.app, this.manager, this.settings.explorerBadges);
      this.manager.debug("explorer-badges", { decorated: n, enabled: this.settings.explorerBadges });
    }, 300);
  }

  private refreshReview(): void {
    const el = this.reviewEl;
    if (!el) return;
    const n = this.mcpHost.reviewItems().length;
    this.reviewNotice?.update();
    if (this.scanned) {
      reviewBanners(this.app, this.mcpHost, {
        promote: (path, title) => new PromoteModal(this.app, this, path, title).open(),
        accept: (path) => void this.mcpHost.accept([path]),
        reject: (path, title) => confirmReject(this.app, this, path, title),
      });
    }
    if (this.reviewRibbon) {
      this.reviewRibbon.toggleClass("has-review", n > 0);
      this.reviewRibbon.setAttr("data-count", n > 99 ? "99+" : String(n));
      this.reviewRibbon.setAttr("aria-label", n ? `MIF agent review: ${n} waiting` : "MIF agent review");
    }
    el.empty();
    if (!n) return void el.hide();
    el.show();
    el.addClass("mif-review-status");
    el.createSpan({ text: `${n} to review` });
    el.setAttr("aria-label", `${n} concept${n === 1 ? "" : "s"} an agent wrote or edited, to review — open the review panel`);
    el.setAttr("data-tooltip-position", "top");
  }

  private refreshStatus(): void {
    this.refreshReview();
    const el = this.statusEl;
    if (!el) return;
    el.empty();
    const file = this.app.workspace.getActiveFile();
    const a = file ? this.manager.get(file.path) : undefined;
    if (!file || !a) {
      el.hide();
      return;
    }
    el.show();
    const errors = a.diagnostics.filter((d) => d.severity === "error").length;
    const warnings = a.diagnostics.filter((d) => d.severity === "warning").length;
    const label = !a.isConcept ? "MIF –" : a.level === 0 ? "MIF ✗" : `MIF L${a.level}`;
    el.createSpan({ cls: `mif-level mif-level-${a.isConcept ? a.level : "none"}`, text: label });
    if (errors) el.createSpan({ cls: "mif-error-text", text: `${errors}✗` });
    if (warnings) el.createSpan({ cls: "mif-warning-text", text: `${warnings}⚠` });
    const fresh = a.isConcept ? this.manager.freshnessOf(file.path) : undefined;
    if (fresh && fresh.state !== "timeless") {
      el.createSpan({ cls: "mif-muted", text: "·" });
      el.createSpan({ cls: `mif-fresh mif-fresh-${fresh.state}`, text: freshnessLabel(fresh) });
    }
    el.setAttr("aria-label", a.isConcept ? "Open MIF diagnostics" : "Not a MIF concept — open diagnostics to convert");
    el.setAttr("data-tooltip-position", "top");
  }

  private refreshIngest(): void {
    const el = this.ingestEl;
    if (!el) return;
    const { bundles, notes } = this.cli.activity();
    const p = bundles[0];
    // One note is ingested before there is anything to read.
    const text = p ? (p.phase === "ingesting" && !p.stopping ? `MIF ingest ${p.done}/${p.todo}` : `MIF ingest: ${ingestText(p).title.toLowerCase()}`) : notes > 1 ? `MIF ingest: ${notes} waiting` : "";
    if (!text) {
      el.hide();
      return;
    }
    el.show();
    if (el.textContent !== text) el.setText(text);
    el.setAttr("aria-label", p ? ingestText(p).detail : "Changed notes waiting to be ingested");
    el.setAttr("data-tooltip-position", "top");
  }

  /**
   * Show one of the plugin's panels. A tab restored from the saved layout
   * may be deferred (Obsidian 1.7+) or hold a placeholder if it was restored
   * before the view type was registered; both are loaded or re-opened here.
   */
  async revealView(type: string): Promise<void> {
    try {
      await this.revealViewInner(type);
    } catch (err) {
      this.manager.debug("reveal-error", { type, message: (err as Error).message, stack: (err as Error).stack?.split("\n").slice(0, 6) });
      new Notice(`MIF: could not open the panel — ${(err as Error).message}`);
    }
  }

  private async revealViewInner(type: string): Promise<void> {
    const { workspace } = this.app;
    this.manager.debug("reveal", { type, existing: workspace.getLeavesOfType(type).map((l) => ({ deferred: l.isDeferred, view: l.view?.getViewType() })) });
    let leaf = workspace.getLeavesOfType(type)[0];
    if (!leaf) {
      leaf = workspace.getRightLeaf(false) ?? workspace.getLeaf(true);
      await leaf.setViewState({ type, active: true });
    }
    await workspace.revealLeaf(leaf);
    await leaf.loadIfDeferred();
    if (leaf.view.getViewType() !== type) {
      this.manager.debug("reopen-view", { type, found: leaf.view.getViewType() });
      await leaf.setViewState({ type, active: true });
    }
  }

  // --- commands -----------------------------------------------------------------

  private registerCommands(): void {
    this.addCommand({ id: "open-actions", name: "Open the action box", callback: () => this.openActions() });
    this.addCommand({
      id: "new-concept",
      name: "New concept",
      callback: () => this.newConcept(),
    });
    this.addCommand({
      id: "convert-note",
      name: "Convert note to a concept",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const a = file && this.manager.get(file.path);
        const eligible = !!file && file.extension === "md" && this.manager.rootFor(file.path) !== null
          && (!a || !a.isConcept || a.diagnostics.some((d) => d.code.startsWith("missing-")));
        if (eligible && !checking) this.convertActive();
        return eligible;
      },
    });
    this.addCommand({ id: "open-diagnostics", name: "Open diagnostics", callback: () => void this.revealView(DIAGNOSTICS_VIEW) });
    this.addCommand({ id: "open-related", name: "Open related panel", callback: () => void this.revealView(RELATED_VIEW) });
    this.addCommand({
      id: "add-relationship",
      name: "Add relationship",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const ok = !!file && !!this.manager.indexFor(file.path)?.index.concepts.has(this.manager.indexFor(file.path)!.bundlePath);
        if (ok && !checking) this.editRelationship(file);
        return ok;
      },
    });
    this.addCommand({
      id: "regenerate-mirror",
      name: "Regenerate body relationships from frontmatter",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const a = file && this.manager.get(file.path);
        const ok = !!a?.isConcept && !!a.frontmatter;
        if (ok && !checking) void this.manager.applyFix(file!, { label: "mirror", transform: "mirror" });
        return ok;
      },
    });
    this.addCommand({ id: "open-ontology", name: "Open ontology panel", callback: () => void this.revealView(ONTOLOGY_VIEW) });
    this.addCommand({ id: "open-properties", name: "Open properties panel", callback: () => void this.revealView(PROPERTIES_VIEW) });
    this.addCommand({
      id: "fold-frontmatter-note",
      name: "Open or fold this note's frontmatter",
      checkCallback: (checking) => {
        const view = this.foldTarget();
        if (!view) return false;
        if (!checking) this.frontmatterFold.toggle(view);
        return true;
      },
    });
    this.addCommand({
      id: "fold-frontmatter-keep-open",
      name: "Keep this note's frontmatter open",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        if (!file || !this.manager.get(file.path)?.isConcept) return false;
        if (!checking) {
          const kept = this.settings.frontmatterKeptOpen;
          const on = !kept.includes(file.path);
          this.settings.frontmatterKeptOpen = on ? [...kept, file.path] : kept.filter((p) => p !== file.path);
          void this.saveSettings();
          this.frontmatterFold.reset(file.path);
          this.frontmatterFold.sync();
          new Notice(on ? `MIF: frontmatter stays open in ${file.basename}.` : `MIF: ${file.basename} follows the fold setting again.`);
        }
        return true;
      },
    });
    this.addCommand({
      id: "fold-frontmatter-all",
      name: "Change where frontmatter is folded",
      callback: () => {
        this.settings.foldFrontmatter = FOLD_MODES[(FOLD_MODES.indexOf(this.settings.foldFrontmatter) + 1) % FOLD_MODES.length]!;
        void this.saveSettings();
        this.applyFold();
        new Notice({ off: "MIF: frontmatter is not folded.", reading: "MIF: concepts open with their frontmatter folded in Reading view.", always: "MIF: concepts' frontmatter is always folded, in Reading view and Live Preview." }[this.settings.foldFrontmatter]);
      },
    });
    this.addCommand({ id: "open-freshness", name: "Open freshness panel", callback: () => void this.revealView(FRESHNESS_VIEW) });
    this.addCommand({ id: "find-by-property", name: "Find concepts by property", callback: () => new FindByPropertyModal(this.app, this.manager, this.settings.basesFolder, this.basesOn, this.baseScope()).open() });
    this.addCommand({
      id: "nested-base",
      name: "Create or update the concepts base",
      callback: () => {
        if (!this.basesOn) return void new Notice("MIF: turn on the Bases core plugin, then reload the plugin.");
        void writeConceptsBase(this.app, this.manager, this.settings.basesFolder, this.baseScope());
      },
    });
    this.addCommand({ id: "open-review", name: "Open agent review panel", callback: () => void this.revealView(REVIEW_VIEW) });
    // Offered only on a note that is waiting for review.
    const awaiting = () => {
      const file = this.app.workspace.getActiveFile();
      return file ? this.mcpHost.reviewItems().find((r) => r.concept.path === file.path)?.concept : undefined;
    };
    this.addCommand({
      id: "review-promote",
      name: "Promote agent-written concept",
      checkCallback: (checking) => {
        const ref = awaiting();
        if (ref && !checking) new PromoteModal(this.app, this, ref.path, ref.title).open();
        return !!ref;
      },
    });
    this.addCommand({
      id: "review-reject",
      name: "Reject agent-written concept",
      checkCallback: (checking) => {
        const ref = awaiting();
        if (ref && !checking) confirmReject(this.app, this, ref.path, ref.title);
        return !!ref;
      },
    });
    this.addCommand({ id: "open-entities", name: "Open entities panel", callback: () => void this.revealView(ENTITIES_VIEW) });
    this.addCommand({
      id: "add-entity-reference",
      name: "Add entity reference",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const ok = !!file && !!this.manager.get(file.path)?.isConcept;
        if (ok && !checking) this.addEntityReference(file);
        return ok;
      },
    });
    this.addCommand({
      id: "download-ontologies",
      name: "Download all ontologies from the spec catalog",
      callback: async () => {
        new Notice("MIF: downloading the ontology catalog…");
        const got = await this.store.downloadAll();
        this.manager.refreshCorpora();
        const errors = this.store.status.errors.slice(-3);
        new Notice(`MIF: ${got.length} ontologies downloaded and verified.${errors.length ? ` Errors: ${errors.join("; ")}` : ""}`);
      },
    });
    this.addCommand({
      id: "reload-bundles",
      name: "Reload bundle configuration",
      callback: () => void this.reloadBundles(),
    });
    this.addCommand({
      id: "migrate-legacy",
      name: "Migrate version 0.1 notes to 1.0",
      callback: () => new MigrationModal(this.app, this.manager, this.manager.legacyFiles()).open(),
    });
    this.addCommand({ id: "open-report", name: "Open bundle report", callback: () => void this.revealView(REPORT_VIEW) });
    this.addCommand({
      id: "rescan",
      name: "Rescan all bundles",
      callback: async () => {
        const n = await this.manager.rescan();
        new Notice(`MIF: rescanned ${n} note${n === 1 ? "" : "s"}.`);
      },
    });
    this.addCommand({ id: "remove-access-fields", name: "Remove access fields from notes", callback: () => this.removeAccessFields() });
    this.addCommand({ id: "write-retrieval-settings", name: "Write retrieval settings to the vault configuration", callback: () => this.writeRetrievalSettings() });
    this.addCommand({ id: "remove-embedding-blocks", name: "Remove embedding blocks from notes", callback: () => this.removeEmbeddingBlocks() });
    this.addCommand({
      id: "supersede",
      name: "Supersede this concept with a new one",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const ok = !!file && !!this.manager.get(file.path)?.isConcept && this.manager.rootFor(file.path) !== null;
        if (ok && !checking) void this.manager.supersede(file);
        return ok;
      },
    });

    // JSON-LD, round trip, graph, and the mif-cli bridge.
    this.addCommand({ id: "open-ontology-health", name: "Open ontology health", callback: () => void this.ontologyViews.openModal(ONTOLOGY_HEALTH_VIEW) });
    this.addCommand({ id: "open-ontology-health-tab", name: "Open ontology health in a tab", callback: () => void this.ontologyViews.openTab(ONTOLOGY_HEALTH_VIEW) });
    this.addCommand({ id: "open-ontology-atlas", name: "Open ontology atlas", callback: () => void this.ontologyViews.openModal(ONTOLOGY_ATLAS_VIEW) });
    this.addCommand({ id: "open-ontology-atlas-tab", name: "Open ontology atlas in a tab", callback: () => void this.ontologyViews.openTab(ONTOLOGY_ATLAS_VIEW) });
    this.addCommand({ id: "open-ontology-lens", name: "Open ontology lens", callback: () => void this.ontologyViews.openModal(ONTOLOGY_LENS_VIEW) });
    this.addCommand({ id: "open-ontology-lens-tab", name: "Open ontology lens in a tab", callback: () => void this.ontologyViews.openTab(ONTOLOGY_LENS_VIEW) });
    this.addCommand({ id: "open-ontology-diagrams", name: "Open ontology diagrams", callback: () => void this.ontologyViews.openModal(ONTOLOGY_DIAGRAMS_VIEW) });
    this.addCommand({ id: "open-ontology-diagrams-tab", name: "Open ontology diagrams in a tab", callback: () => void this.ontologyViews.openTab(ONTOLOGY_DIAGRAMS_VIEW) });
    this.addCommand({ id: "open-jsonld", name: "Open JSON-LD panel", callback: () => void this.revealView(JSONLD_VIEW) });
    this.addCommand({ id: "open-graph", name: "Open typed relationship graph", callback: () => void this.revealView(GRAPH_VIEW) });
    const exportScope = async (scope: string, what: string) => {
      const r = await this.manager.exportJsonLd(scope);
      new Notice(`MIF: exported ${r.written} JSON-LD file${r.written === 1 ? "" : "s"} for ${what} to ${r.folder}/${r.skipped.length ? `; ${r.skipped.length} skipped (no projection — fix their errors)` : ""}${r.removed ? `; ${r.removed} stale moved to trash` : ""}.`, 8000);
    };
    this.addCommand({
      id: "export-jsonld-note",
      name: "Export this note as JSON-LD",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const ok = !!file && !!this.manager.get(file.path)?.isConcept;
        if (ok && !checking) void exportScope(file.path, file.basename);
        return ok;
      },
    });
    this.addCommand({
      id: "export-jsonld-folder",
      name: "Export this note's folder as JSON-LD",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const ok = !!file && this.manager.rootFor(file.path) !== null;
        if (ok && !checking) void exportScope(file.parent?.path === "/" ? "" : file.parent?.path ?? "", file.parent?.path || "the vault");
        return ok;
      },
    });
    this.addCommand({ id: "export-jsonld-all", name: "Export all bundles as JSON-LD", callback: () => void exportScope("", "all bundles") });
    this.addCommand({
      id: "roundtrip-check",
      name: "Check that every concept round-trips losslessly",
      callback: async () => {
        const drift = await this.manager.roundtripReport();
        new ReportModal(this.app, "MIF round-trip check", drift.length
          ? [`${drift.length} concept${drift.length === 1 ? "" : "s"} do not survive markdown → JSON-LD → markdown unchanged:`, ...drift.map((d) => `${d.path}: ${d.drift.split("\n")[0]}`)]
          : ["Every concept round-trips losslessly."]).open();
      },
    });
    const withCli = (run: () => Promise<void>) => {
      const why = this.cli.unavailable();
      if (why) new Notice(`MIF: ${why}`);
      else void run();
    };
    this.addCommand({
      id: "cli-ingest-note",
      name: "Ingest this note into the vector store",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const ok = !!file && !!this.manager.get(file.path)?.isConcept && !this.cli.unavailable();
        if (ok && !checking) withCli(async () => ingestNotice(file, await this.cli.ingest(file)));
        return ok;
      },
    });
    this.addCommand({
      id: "cli-ingest-bundle",
      name: "Ingest this bundle into the vector store",
      checkCallback: (checking) => {
        // The active note's bundle; otherwise (no note, or a .base / canvas open) the first bundle.
        const file = this.app.workspace.getActiveFile();
        const root = (file ? this.manager.rootFor(file.path) : null) ?? this.manager.bundleRoots()[0];
        const ok = root !== undefined && !this.cli.unavailable();
        if (ok && !checking) withCli(async () => {
          const r = await this.ingestWithNotice(root);
          new Notice(bundleIngestText(root, r), 12_000);
        });
        return ok;
      },
    });
    /** A command about the active bundle's vector indexes. */
    const forBundle = (run: (root: string) => Promise<void>) => (checking: boolean) => {
      const root = this.activeRoot();
      const ok = root !== undefined && !this.cli.unavailable();
      if (ok && !checking) withCli(() => run(root));
      return ok;
    };
    this.addCommand({ id: "cli-verify-index", name: "Verify the vector index", checkCallback: forBundle((root) => this.verifyIndex(root)) });
    this.addCommand({ id: "cli-build-index", name: "Build an index for the current model", checkCallback: forBundle((root) => this.buildIndex(root)) });
    this.addCommand({ id: "cli-switch-index", name: "Switch the active index", checkCallback: forBundle((root) => this.switchIndex(root)) });
    this.addCommand({ id: "cli-remove-index", name: "Remove an inactive index", checkCallback: forBundle((root) => this.removeIndex(root)) });
    this.addCommand({ id: "cli-record-index-model", name: "Record the current model as this index's model", checkCallback: forBundle((root) => this.recordIndexModel(root)) });
    /** A command about one bundle's evaluation: the active note's bundle, the only bundle, or the one picked. */
    const forEvaluation = (question: string, run: (root: string) => void) => () => {
      const roots = this.manager.bundleRoots();
      const active = this.app.workspace.getActiveFile();
      const own = active ? this.manager.rootFor(active.path) : null;
      if (own !== null) run(own);
      else if (roots.length === 1) run(roots[0]!);
      else if (roots.length === 0) new Notice("MIF: there is no MIF bundle to evaluate.");
      else new BundlePicker(this.app, roots, question, run).open();
    };
    this.addCommand({ id: "eval-run", name: "Run the retrieval evaluation", callback: forEvaluation("Evaluate retrieval in which bundle?", (root) => void this.runEvaluation(root)) });
    this.addCommand({ id: "eval-compare", name: "Compare two evaluation runs", callback: forEvaluation("Compare evaluation runs of which bundle?", (root) => void this.compareEvaluations(root)) });
    this.addCommand({ id: "eval-template", name: "Create the evaluation question file", callback: forEvaluation("Create the question file of which bundle?", (root) => void this.createQuestionFile(root)) });
    this.addCommand({
      id: "cli-search",
      name: "Semantic search",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const root = (file ? this.manager.rootFor(file.path) : null) ?? this.manager.bundleRoots()[0] ?? "";
        const ok = !this.cli.unavailable();
        if (ok && !checking) new SearchModal(this.app, this.cli, root, undefined, this.searchFilters(root)).open();
        return ok;
      },
    });
    this.addCommand({
      id: "cli-prune",
      name: "Prune the vector store",
      checkCallback: (checking) => {
        const root = this.activeRoot();
        const ok = root !== undefined && !this.cli.unavailable();
        if (ok && !checking) withCli(() => this.pruneStore(root));
        return ok;
      },
    });
    this.addCommand({
      id: "open-coverage",
      name: "Open vector store coverage",
      checkCallback: (checking) => {
        const ok = !this.cli.unavailable();
        if (ok && !checking) void this.revealView(COVERAGE_VIEW);
        return ok;
      },
    });
    this.addCommand({
      id: "open-gaps",
      name: "Open relationship gap report",
      checkCallback: (checking) => {
        const ok = !this.cli.unavailable();
        if (ok && !checking) void this.revealView(GAPS_VIEW);
        return ok;
      },
    });
    this.addCommand({
      id: "undo-gaps",
      name: "Undo bulk relationship changes",
      checkCallback: (checking) => {
        const root = this.activeRoot();
        if (root !== undefined && !checking) new UndoModal(this.app, this.mcpHost.gapActions, root).open();
        return root !== undefined;
      },
    });
    this.addCommand({
      id: "cli-similar",
      name: "Find concepts similar to this note",
      checkCallback: (checking) => {
        const file = this.app.workspace.getActiveFile();
        const ok = !!file && !!this.manager.get(file.path)?.isConcept && !this.cli.unavailable();
        if (ok && !checking) new SearchModal(this.app, this.cli, this.manager.rootFor(file.path) ?? "", { title: `Similar to ${file.basename}`, load: (includeExpired) => this.cli.similarCurrent(file, { includeExpired }) }).open();
        return ok;
      },
    });

    // Citations section and compression.
    const activeConcept = () => {
      const file = this.app.workspace.getActiveFile();
      const a = file ? this.manager.get(file.path) : undefined;
      return file && a?.isConcept && a.frontmatter ? { file, a, fm: a.frontmatter } : undefined;
    };
    this.addCommand({
      id: "sync-citations",
      name: "Write or update the ## Citations section from frontmatter",
      checkCallback: (checking) => {
        const c = activeConcept();
        const ok = !!c && Array.isArray(c.fm.citations) && c.fm.citations.length > 0;
        if (ok && !checking) void this.manager.applyFix(c.file, { label: hasCitationSection(c.a.body ?? "") ? "Update ## Citations" : "Write ## Citations", transform: "citations-sync" });
        return ok;
      },
    });
    this.addCommand({
      id: "compress",
      name: "Compress this concept to its summary",
      checkCallback: (checking) => {
        const c = activeConcept();
        const state = compressionState(c?.fm);
        const ok = !!c && !state.compressed && !!state.summary;
        if (ok && !checking) {
          new ConfirmModal(this.app, "Compress this concept", [
            "The body is replaced by the summary. The original text is kept in extensions.original_content, and the ## Relationships and ## Citations sections stay.",
            "“Restore original content” undoes it.",
          ], "Compress", () => this.manager.applyFix(c.file, { label: "Compress", transform: "compress" })).open();
        }
        return ok;
      },
    });
    this.addCommand({
      id: "decompress",
      name: "Restore original content of a compressed concept",
      checkCallback: (checking) => {
        const c = activeConcept();
        const ok = !!c && compressionState(c.fm).hasOriginal;
        if (ok && !checking) void this.manager.applyFix(c.file, { label: "Restore original content", transform: "decompress" });
        return ok;
      },
    });

    // Reading view: compressed concepts open with their summary / original (§5.6).
    this.registerMarkdownPostProcessor((el, ctx) => {
      const a = this.manager.get(ctx.sourcePath);
      if (!a?.isConcept || !a.frontmatter || !compressionState(a.frontmatter).compressed) return;
      // Decide once the section is attached: before that, Obsidian usually
      // has no section info and the element has no siblings to inspect.
      const child = new MarkdownRenderChild(el);
      let tries = 0;
      const place = () => {
        if (el.querySelector(":scope > .mif-compressed")) return;
        const first = isFirstBodySection(el, ctx.getSectionInfo(el));
        if (first === undefined && tries++ < 20) {
          window.requestAnimationFrame(place);
          return;
        }
        if (!first) return;
        const banner = createDiv();
        if (renderCompressed(this.app, banner, a.frontmatter!, a.body ?? "", ctx.sourcePath, child)) {
          el.prepend(...Array.from(banner.childNodes));
          this.manager.debug("compressed-banner", { path: ctx.sourcePath, tries });
        }
      };
      child.onload = () => place();
      ctx.addChild(child);
    });

    const spike = (id: string, name: string, run: (app: App) => Promise<string>) =>
      this.addCommand({
        id,
        name,
        checkCallback: (checking) => {
          if (!this.settings.showDevCommands) return false;
          if (!checking) {
            new Notice(`${name}: running…`);
            run(this.app)
              .then((summary) => new Notice(`${name}: done (${summary}). Report in _spike/.`))
              .catch((err: Error) => new Notice(`${name} failed: ${err.message}`, 0));
          }
          return true;
        },
      });
    spike("spike-frontmatter-fidelity", "Spike B: frontmatter write fidelity", runFidelitySpike);
    spike("spike-link-resolution", "Spike C: relationship link resolution", runLinkSpike);

    // Obsidian's (undocumented) mobile emulation, so the
    // plugin can be checked in the phone layout without the developer console.
    this.addCommand({
      id: "toggle-mobile-emulation",
      name: "Toggle mobile emulation (developer)",
      checkCallback: (checking) => {
        const app = this.app as unknown as { emulateMobile?: (on: boolean) => void; isMobile?: boolean };
        const ok = this.settings.showDevCommands && typeof app.emulateMobile === "function";
        if (ok && !checking) app.emulateMobile!(!Platform.isMobile);
        return ok;
      },
    });
  }

  /** The bundle a new concept goes to. */
  private newConceptRoot(): string {
    const active = this.app.workspace.getActiveFile();
    return (active && this.manager.rootFor(active.path)) ?? this.settings.bundleRoots[0] ?? "";
  }

  /** Every command is also kept by its own id, so the action box can ask whether it can run, and run it. */
  override addCommand(command: Command): Command {
    this.boxCommands.set(command.id, command);
    return super.addCommand(command);
  }

  private openActions(): void {
    const root = this.newConceptRoot();
    const concepts = this.manager.all().filter((a) => a.isConcept);
    const used = new Map<string, number>();
    for (const a of concepts) {
      const id = (a.frontmatter?.ontology as { id?: unknown } | undefined)?.id;
      if (a.root === root && typeof id === "string") used.set(id, (used.get(id) ?? 0) + 1);
    }
    const actions = [
      ...COMMAND_ACTIONS.filter((a) => !a.developer || this.settings.showDevCommands),
      ...typeActions(this.manager.bundleInfo(root)?.corpus ?? new Map<string, OntologyDef>(), used),
    ];
    const refs = concepts.map((a): ConceptRef => {
      const fm = a.frontmatter ?? {};
      const entity = fm.entity as { entity_type?: unknown } | undefined;
      const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);
      return { path: a.path, title: text(fm.title) ?? a.path.split("/").pop()!.replace(/\.md$/, ""), kind: text(entity?.entity_type) ?? text(fm.type) ?? "" };
    });
    new ActionModal(this.app, {
      actions: () => actions,
      concepts: () => refs,
      blocked: (a) => {
        if (a.type) return undefined;
        const c = this.boxCommands.get(a.command ?? "");
        if (c?.callback || c?.checkCallback?.(true)) return undefined;
        return (a.cli ? this.cli.unavailable() : undefined) ?? a.needs ?? "This is not available right now.";
      },
      run: (a) => {
        if (a.type) {
          this.newConcept({ type: a.type.base, ontology: a.type.ontology, entityType: a.type.name });
          return;
        }
        const c = this.boxCommands.get(a.command ?? "");
        if (c?.checkCallback) c.checkCallback(false);
        else void c?.callback?.();
      },
      pins: () => this.settings.pinnedActions,
      togglePin: async (id) => {
        const pins = this.settings.pinnedActions;
        this.settings.pinnedActions = pins.includes(id) ? pins.filter((p) => p !== id) : [...pins, id];
        await this.saveSettings();
      },
    }).open();
  }

  /** Open the New concept dialog, started at a type when one is given. */
  private newConcept(preset?: { type: BaseType; ontology: string; entityType: string }): void {
    const root = this.newConceptRoot();
    const info = this.manager.bundleInfo(root);
    const corpus: Corpus = info?.corpus ?? new Map<string, OntologyDef>();
    const hints: OntologyHints = {
      ontologies: [...corpus.keys()].sort(),
      namespaces: (ontology, type) => {
        const id = ontology ?? (this.settings.defaultOntology || undefined);
        if (!id || !corpus.has(id)) return [];
        return [...visibleNamespaces(id, corpus)].filter(([, n]) => !n.type_hint || n.type_hint === type).map(([p]) => p).sort();
      },
      entityTypes: (ontology, type) =>
        corpus.has(ontology) ? [...visibleTypes(ontology, corpus).values()].filter((t) => t.base === type).map((t) => t.name).sort() : [],
      required: (ontology, entityType) => {
        return requiredAttributes(rulesOf(corpus).composed(ontology, entityType));
      },
    };
    const similar = async (title: string) =>
      (await this.cli.duplicatesOf(root, title)).map((h) => ({ title: h.title ?? h.path ?? h.id, path: h.path, cosine: h.cosine ?? 0 }));
    new NewConceptModal(this.app, root, (input) => this.createConcept(input), hints, similar, preset).open();
  }

  /** Create the concept and open it; false when strict mode does not save it. */
  private async createConcept(input: NewConceptInput): Promise<boolean> {
    const folder = normalizePath(input.folder || "/");
    const base = `${folder === "/" ? "" : `${folder}/`}${slugify(input.title)}`;
    let path = `${base}.md`;
    for (let n = 2; this.app.vault.getAbstractFileByPath(path); n++) path = `${base}-${n}.md`;
    let text = newConceptText({
      type: input.type,
      title: input.title,
      namespace: input.namespace || undefined,
      id: crypto.randomUUID(),
      created: new Date(),
    });
    if (input.ontology) {
      const root = this.manager.rootFor(`${base}.md`) ?? "";
      const loaded = this.manager.bundleInfo(root)?.corpus.has(input.ontology) ?? false;
      const extra: Record<string, unknown> = { ontology: newOntologyReference(input.ontology, loaded) };
      if (input.entityType) extra.entity = { name: input.title, entity_type: input.entityType, ...input.attributes };
      text = updateFrontmatter(text, extra);
    }
    await this.manager.fetchNamed(path, text);
    const refused = this.manager.refusal(path, text);
    if (refused) {
      new Notice(`MIF: not created — ${refused}`);
      return false;
    }
    if (folder !== "/" && !this.app.vault.getAbstractFileByPath(folder)) await this.app.vault.createFolder(folder);
    const file = await this.app.vault.create(path, text);
    await this.app.workspace.getLeaf(false).openFile(file);
    if (this.manager.rootFor(path) === null) new Notice(`MIF: ${path} is outside every MIF bundle, so it won't be validated.`);
    return true;
  }

  /** The active note's bundle; otherwise (no note, or a .base / canvas open) the first bundle. */
  private activeRoot(): string | undefined {
    const file = this.app.workspace.getActiveFile();
    return (file ? this.manager.rootFor(file.path) : null) ?? this.manager.bundleRoots()[0];
  }

  /** Entity types and folders the bundle's concepts use, for the search dialog's filters. */
  private searchFilters(root: string): SearchFilters {
    const types = new Set<string>();
    const folders = new Set<string>();
    for (const a of this.manager.all()) {
      if (a.root !== root || !a.isConcept) continue;
      const t = (a.frontmatter?.entity as { entity_type?: unknown } | undefined)?.entity_type;
      if (typeof t === "string" && t) types.add(t);
      const parts = a.path.split("/").slice(0, -1);
      for (let i = 1; i <= parts.length; i++) {
        const folder = parts.slice(0, i).join("/");
        if (folder.length > root.length) folders.add(folder);
      }
    }
    return { entityTypes: [...types].sort(), folders: [...folders].sort() };
  }

  /** List what a prune would remove from a bundle's store, and remove it once confirmed. */
  async pruneStore(root: string): Promise<void> {
    const ids = await this.cli.prunable(root);
    if (!Array.isArray(ids)) {
      new Notice(`MIF: ${problemText(ids)}`, 10_000);
      return;
    }
    if (!ids.length) {
      new Notice("MIF: nothing to prune. Every stored document still has its note.");
      return;
    }
    const store = (await this.cli.registry(root)).active;
    new ConfirmModal(this.app, "Prune the vector store", [
      `${ids.length} stored document${ids.length === 1 ? " has" : "s have"} no note in ${root || "the vault bundle"} any more. Pruning removes their vectors from .mif/${store}; no note is touched.`,
      ids.slice(0, 8).join(", ") + (ids.length > 8 ? ", …" : ""),
    ], "Prune", async () => {
      const removed = await this.cli.prune(root);
      new Notice(Array.isArray(removed) ? `MIF: pruned ${removed.length} document${removed.length === 1 ? "" : "s"} from the vector store.` : `MIF: ${problemText(removed)}`, 8000);
    }).open();
  }

  /** Ingest a bundle with a notice that follows it, and say how it went. */
  private async ingestWithNotice(root: string): Promise<BundleIngest> {
    const notice = new Notice("MIF: ingesting…", 0);
    const tell = () => {
      const p = this.cli.progress(root);
      if (!p) return;
      const { title, detail } = ingestText(p);
      notice.setMessage(`MIF: ${title}\n${detail}`);
    };
    const off = this.cli.onProgress(tell);
    const beat = window.setInterval(tell, 1000);
    try {
      return await this.cli.ingestBundle(root);
    } finally {
      off();
      window.clearInterval(beat);
      notice.hide();
    }
  }

  /** Ask for the options of an evaluation run of a bundle, run it, and show its report. */
  async runEvaluation(root: string): Promise<void> {
    const why = this.cli.unavailable();
    if (why) {
      new Notice(`MIF: ${why}`);
      return;
    }
    const status = await this.cli.indexStatus(root);
    const indexes = status.indexes.filter((i) => i.exists).map((i) => ({ store: i.store, active: i.active, label: `${i.store}${i.active ? " (active)" : ""}: ${indexLineText(i)}` }));
    new EvaluationModal(this.app, this.evaluation, this.manager, root, indexes, ({ run, file }) => {
      const stamp = run.header.ranAt.replace(/:/g, "");
      new EvaluationReportModal(this.app, "Retrieval evaluation", evaluationMarkdown(run), file ? [`Saved on this device as ${file}.`] : [], () => this.evaluation.saveNote(root, `Retrieval evaluation ${stamp}`, evaluationMarkdown(run))).open();
    }).open();
  }

  /** Pick two of a bundle's saved runs and show the second against the first. */
  async compareEvaluations(root: string): Promise<void> {
    const runs = await this.evaluation.runs(root);
    if (runs.length < 2) {
      new Notice(`MIF: comparing needs two saved runs, and ${this.evaluation.runsPath(root)} holds ${runs.length === 0 ? "none" : "one"}. “Run the retrieval evaluation” saves one.`, 10_000);
      return;
    }
    new RunPicker(this.app, runs, "The first run (A): the one to compare from", (a) => {
      new RunPicker(this.app, runs.filter((r) => r !== a), "The second run (B): the one to compare to", (b) => {
        const markdown = comparisonMarkdown(this.evaluation.compare(a.run, b.run));
        const stamp = b.run.header.ranAt.replace(/:/g, "");
        new EvaluationReportModal(this.app, "Evaluation runs compared", markdown, [`A is ${a.path}; B is ${b.path}.`], () => this.evaluation.saveNote(root, `Retrieval evaluation comparison ${stamp}`, markdown)).open();
      }).open();
    }).open();
  }

  /** Write the commented question file of a bundle when it has none, and say where it is. */
  async createQuestionFile(root: string): Promise<void> {
    try {
      const out = await this.evaluation.writeTemplate(root);
      new ReportModal(this.app, "Evaluation question file", out.created
        ? [`Created ${out.path}.`, "It explains the format and holds no question yet. It is in a folder Obsidian does not show: edit it with a text editor, then run “Run the retrieval evaluation”.", "The file is meant to be kept with the vault, so every device measures with the same questions."]
        : [`${out.path} is already there and was not changed.`]).open();
    } catch (err) {
      new Notice(`MIF: the question file was not written: ${(err as Error).message}`, 10_000);
    }
  }

  /** Check a bundle's active index against the bundle and against what it was before, and show the report. */
  async verifyIndex(root: string): Promise<void> {
    const v = await this.cli.verify(root);
    if ("title" in v) {
      new Notice(`MIF: ${problemText(v)}`, 10_000);
      return;
    }
    const status = await this.cli.indexStatus(root);
    new ReportModal(this.app, "Vector index verification", [...verificationLines(v), ...indexStatusLines(status).filter((l) => !l.startsWith(`Index ${v.store}`))]).open();
  }

  /** Build an index for the model the mif-cli in use embeds with, beside the active one, once confirmed. */
  async buildIndex(root: string): Promise<void> {
    const b = await this.cli.buildable(root);
    if ("title" in b) {
      new Notice(`MIF: ${problemText(b)}`, 12_000);
      return;
    }
    const active = (await this.cli.registry(root)).active;
    new ConfirmModal(this.app, "Build an index for the current model", [
      `${active}, the active index of ${root ? `bundle "${root}"` : "the vault bundle"}, was built with ${b.from}. This mif-cli embeds with ${modelText(b.binary)}.`,
      b.exists
        ? `${b.store} is this bundle's index for that model. This ingests what is new or changed into it.`
        : `This ingests every concept of the bundle into a second index, ${b.store}, beside the first. It takes as long as a first ingest.`,
      `${active} is not changed and stays the index that is searched. When this is done, compare the two, then run “Switch the active index”. No note is written.`,
    ], "Build", async () => {
      const r = await this.ingestWithNotice(root);
      new Notice(bundleIngestText(root, r), 12_000);
    }).open();
  }

  /** List a bundle's indexes and make the one picked the active one. */
  async switchIndex(root: string): Promise<void> {
    const status = await this.cli.indexStatus(root);
    const others = status.indexes.filter((i) => !i.active && i.exists);
    if (!others.length) {
      new Notice(`MIF: ${status.active} is this bundle's only index. “Build an index for the current model” makes another when the model has changed.`, 10_000);
      return;
    }
    new IndexPicker(this.app, others, "Make which index the active one?", (line) => void (async () => {
      const done = (r: Awaited<ReturnType<MifCli["switchIndex"]>>) => {
        if ("active" in r) new Notice(`MIF: ${r.active} is now the active index of ${root ? `bundle "${root}"` : "the vault bundle"}. ${status.blocks.writes ? "Ingest the bundle to bring the notes' embedding blocks in line with it." : ""}`, 10_000);
        else if ("title" in r) new Notice(`MIF: ${problemText(r)}`, 10_000);
      };
      const r = await this.cli.switchIndex(root, line.store);
      if (!("confirm" in r)) return done(r);
      new ConfirmModal(this.app, "Switch the active index", [`${line.store} cannot be searched with this mif-cli.`, r.confirm], "Switch anyway", async () => done(await this.cli.switchIndex(root, line.store, true))).open();
    })()).open();
  }

  /** List a bundle's inactive indexes and delete the one picked, once confirmed. */
  async removeIndex(root: string): Promise<void> {
    const status = await this.cli.indexStatus(root);
    const others = status.indexes.filter((i) => !i.active);
    if (!others.length) {
      new Notice(`MIF: ${status.active} is this bundle's only index, and the active index is never removed.`, 8000);
      return;
    }
    new IndexPicker(this.app, others, "Remove which inactive index?", (line) => {
      new ConfirmModal(this.app, "Remove an inactive index", [
        `This deletes ${line.store} from ${root ? `${root}/` : ""}.mif/, with its ledger and its entry in index.json: ${indexLineText(line)}.`,
        `${status.active}, the active index, is not touched, and neither is any note. The deleted index can only be had again by building it.`,
      ], "Remove", async () => {
        const r = await this.cli.removeIndex(root, line.store);
        new Notice("title" in r ? `MIF: ${problemText(r)}` : `MIF: removed ${line.store} (${r.removed.length} file${r.removed.length === 1 ? "" : "s"}).`, 8000);
      }).open();
    }).open();
  }

  /** Record the model of the mif-cli in use as the model of an active index that names none, once confirmed. */
  async recordIndexModel(root: string): Promise<void> {
    const status = await this.cli.indexStatus(root);
    const active = status.indexes.find((i) => i.active);
    if (active && recordedModel(active.record)) {
      new Notice(`MIF: ${status.active} already names its model: ${modelText(recordedModel(active.record))}.`, 8000);
      return;
    }
    new ConfirmModal(this.app, "Record the current model as this index's model", [
      `${status.active} was built before its embedding model was recorded. This asks the mif-cli in use which model it embeds with, and records that as the model ${status.active} was built with.`,
      "Do this only if this mif-cli, or one with the same model, built the index. The plugin cannot check: mif-cli does not say what a store was built with. If you are not sure, build the index again instead.",
      "From then on a search with a mif-cli that uses another model is refused.",
    ], "Record", async () => {
      const r = await this.cli.recordCurrentModel(root);
      new Notice("title" in r ? `MIF: ${problemText(r)}` : `MIF: ${r.store} is recorded as built with ${modelText(r.model)}.`, 10_000);
    }).open();
  }

  /** Say what taking the `embedding` block out of notes will do, and do it once confirmed. */
  removeEmbeddingBlocks(): void {
    const paths = this.manager.withEmbeddingBlocks();
    if (!paths.length) {
      new Notice("MIF: no concept carries an embedding block. There is nothing to remove.");
      return;
    }
    const roots = [...new Set(paths.map((p) => this.manager.rootFor(p) ?? ""))];
    const writing = roots.filter((root) => this.manager.retrieval(root).values.writeEmbeddingReference);
    const name = (root: string) => (root ? `"${root}"` : "the vault bundle");
    new ConfirmModal(this.app, "Remove embedding blocks from notes", [
      `${paths.length} concept${paths.length === 1 ? " carries" : "s carry"} an embedding block in ${paths.length === 1 ? "its" : "their"} frontmatter. This removes that block from ${paths.length === 1 ? "it" : "each of them"} and changes nothing else in the note. The vector store is not touched, and search works as before.`,
      writing.length
        ? `“Write the embedding reference into notes” is on for ${writing.map(name).join(", ")}: there, the next ingest of the bundle that you start writes the blocks again. Turn the setting off first to keep them out.`
        : "“Write the embedding reference into notes” is off, so they are not written again.",
      "A note that is open for editing is skipped. You get a report of every note when it is done.",
      paths.slice(0, 8).join(", ") + (paths.length > 8 ? ", …" : ""),
    ], "Remove", async () => {
      const rows = await this.manager.removeEmbeddingBlocks();
      new ReportModal(this.app, "Embedding blocks removed from notes", blockCleanLines(rows)).open();
    }).open();
  }

  /**
   * Say what taking the access fields out of notes will do, and do it once confirmed. Access is kept in each
   * bundle's access file now; the fields are left over from when it was written into notes, or come from another tool.
   */
  removeAccessFields(): void {
    const paths = this.manager.withAccessFields();
    if (!paths.length) {
      new Notice("MIF: no concept carries temporal.accessCount or temporal.lastAccessed. There is nothing to remove.");
      return;
    }
    // Access tracking is a bundle's own setting: its configuration file may set it.
    const roots = [...new Set(paths.map((p) => this.manager.rootFor(p) ?? ""))];
    const tracked = roots.filter((root) => this.manager.retrieval(root).values.accessTracking);
    const kept = tracked.length === roots.length;
    const name = (root: string) => (root ? `"${root}"` : "the vault bundle");
    new ConfirmModal(this.app, "Remove access fields from notes", [
      `${paths.length} concept${paths.length === 1 ? " carries" : "s carry"} temporal.accessCount or temporal.lastAccessed in ${paths.length === 1 ? "its" : "their"} frontmatter. This removes those two fields from ${paths.length === 1 ? "it" : "each of them"} and changes nothing else in the note.`,
      kept
        ? "Access tracking is on, so each note's values are first merged into its bundle's .mif/local/access.json (the larger count and the later time), and nothing is lost."
        : tracked.length === 0
          ? "Access tracking is off, so the values are not kept anywhere. To keep them, cancel, turn on Track access in the settings, and run this again."
          : `Access tracking is on for ${tracked.map(name).join(", ")}: there, each note's values are first merged into the bundle's .mif/local/access.json. It is off for ${roots.filter((r) => !tracked.includes(r)).map(name).join(", ")}: there, the values are not kept anywhere. To keep them, cancel, turn tracking on for those bundles, and run this again.`,
      "A note that is open for editing is skipped. You get a report of every note when it is done.",
      paths.slice(0, 8).join(", ") + (paths.length > 8 ? ", …" : ""),
    ], "Remove", async () => {
      const rows = await this.manager.removeAccessFields();
      new ReportModal(this.app, "Access fields removed from notes", accessCleanLines(rows, kept)).open();
    }).open();
  }

  /**
   * Write the retrieval settings in force into a bundle's `.mif/config.yaml`, so that every device reading the
   * vault uses the same ones: the active note's bundle, or the only bundle, or the one the user picks.
   */
  writeRetrievalSettings(): void {
    const roots = this.manager.bundleRoots();
    const active = this.app.workspace.getActiveFile();
    const own = active ? this.manager.rootFor(active.path) : null;
    if (own !== null) return this.confirmRetrievalWrite(own);
    if (roots.length === 1) return this.confirmRetrievalWrite(roots[0]!);
    if (roots.length === 0) {
      new Notice("MIF: there is no MIF bundle to write settings for.");
      return;
    }
    new BundlePicker(this.app, roots, "Write retrieval settings for which bundle?", (root) => this.confirmRetrievalWrite(root)).open();
  }

  private confirmRetrievalWrite(root: string): void {
    const path = this.manager.configPath(root);
    const values = this.manager.retrievalToWrite(root);
    const model = this.manager.knownEmbeddingModel(root);
    const lines = retrievalWriteLines(values);
    new ConfirmModal(this.app, "Write retrieval settings to the vault configuration", [
      `This writes the retrieval settings now in force for ${root ? `bundle "${root}"` : "the vault bundle"} into ${path}, under obsidian_mif.retrieval. Nothing else in the file changes, and the file is created if it is not there.`,
      "From then on these values hold on every device that reads this vault, whatever its own settings say, and the settings tab shows them as set by the file. To change one later, edit the file and run “Reload bundle configuration”.",
      lines.join(", "),
      model
        ? model.from === "notes"
          ? `embeddingModel is written as ${model.model}: the one model this bundle's notes say they were embedded with.`
          : ""
        : "embeddingModel is left out: no expected model is set, and the notes do not name a single one.",
    ].filter(Boolean), "Write", async () => {
      const out = await this.manager.writeRetrieval(root);
      if ("refused" in out) {
        new ReportModal(this.app, "Retrieval settings were not written", [`${out.path} was not changed.`, out.refused]).open();
        return;
      }
      await this.reloadBundles();
      new ReportModal(this.app, "Retrieval settings written", [
        out.created ? `Created ${out.path}.` : out.changed ? `Updated ${out.path}.` : `${out.path} already held these values; it was not changed.`,
        ...retrievalWriteLines(out.written),
        "The bundle configuration was reloaded.",
        ...(this.manager.bundleInfo(root)?.configIssues ?? []),
      ]).open();
    }).open();
  }

  /** Open the add (index undefined) or edit dialog for a concept's relationship; `targetVaultPath` preselects the target of a new one. */
  editRelationship(file: TFile, index?: number, targetVaultPath?: string): void {
    const ctx = this.manager.indexFor(file.path);
    if (!ctx) return;
    const { index: bundleIndex, bundlePath, info } = ctx;
    const edge = index === undefined ? undefined : bundleIndex.outgoing.get(bundlePath)?.find((e) => e.index === index);
    const draft: RelationshipDraft = edge
      ? {
          type: edge.type,
          targetPath: edge.resolved,
          rawTarget: edge.resolved ? undefined : edge.target,
          style: edge.target.startsWith("urn:") ? "id" : edge.target.startsWith("/") ? "path" : "relative",
          strength: edge.strength,
        }
      : { type: "relates-to", style: targetStyle(bundleIndex, bundlePath), ...(targetVaultPath ? { targetPath: this.manager.toBundlePath(info.root, targetVaultPath) } : {}) };
    const types = [...info.registry.types.values()];
    const concepts = [...bundleIndex.concepts.values()].sort((a, b) => a.path.localeCompare(b.path));
    new RelationshipModal(this.app, types, concepts, bundlePath, draft, async (type, target, strength) => {
      const rel = { type, target, strength };
      return index === undefined ? this.manager.addRelationship(file, rel) : this.manager.updateRelationship(file, index, rel);
    }).open();
  }

  convertActive(): void {
    const file = this.app.workspace.getActiveFile();
    if (!file) return;
    new ConvertModal(this.app, file.basename, async (type: BaseType) => {
      const ok = await this.manager.write(file, (text) =>
        promoteToConcept(text, { type, id: crypto.randomUUID(), created: new Date(file.stat.ctime) }),
      );
      if (ok) await this.manager.analyzeFile(file);
      return ok;
    }).open();
  }
}
