// Sidebar views: diagnostics for the active note, and the bundle report.

import { ItemView, MarkdownView, Notice, setIcon, TFile, type WorkspaceLeaf } from "obsidian";

import { modelText, ontologyScopeText, recordedModel, retrievalLine, TRUST_LEVELS, trustOf, type Diagnostic, type Level, type Severity } from "./engine";
import type { MifCli, StoreStatus } from "./cliBridge";
import type { FileAnalysis, MifManager } from "./manager";
import type { MifSettings } from "./settings";
import { clearable } from "./searchBox";

export const DIAGNOSTICS_VIEW = "mif-diagnostics";
export const REPORT_VIEW = "mif-report";

const SEVERITY_ICON: Record<Severity, string> = { error: "x-circle", warning: "alert-triangle", info: "info" };

export interface ViewHost {
  manager: MifManager;
  cli: MifCli;
  settings: MifSettings;
  saveSettings(): Promise<void>;
  convertActive(): void;
  /** Confirm and prune a bundle's vector store. */
  pruneStore(root: string): Promise<void>;
  revealView(type: string): Promise<void>;
}

/** Open a file and put the cursor on a 0-based line. */
export async function openAtLine(view: ItemView, file: TFile, line?: number): Promise<void> {
  const leaf = view.app.workspace.getLeaf(false);
  await leaf.openFile(file, line === undefined ? undefined : { eState: { line } });
  if (line !== undefined && leaf.view instanceof MarkdownView) {
    const editor = leaf.view.editor;
    editor.setCursor({ line, ch: 0 });
    editor.scrollIntoView({ from: { line, ch: 0 }, to: { line, ch: 0 } }, true);
  }
}

export function levelBadge(parent: HTMLElement, level: Level, isConcept = true): HTMLElement {
  const text = !isConcept ? "–" : level === 0 ? "✗" : `L${level}`;
  return parent.createSpan({ cls: `mif-level mif-level-${isConcept ? level : "none"}`, text });
}

const counts = (ds: Diagnostic[]) => ({
  error: ds.filter((d) => d.severity === "error").length,
  warning: ds.filter((d) => d.severity === "warning").length,
});

// --- diagnostics for the active note ------------------------------------------

export class DiagnosticsView extends ItemView {
  constructor(leaf: WorkspaceLeaf, private readonly host: ViewHost) {
    super(leaf);
  }

  override getViewType() {
    return DIAGNOSTICS_VIEW;
  }
  override getDisplayText() {
    return "MIF diagnostics";
  }
  override getIcon() {
    return "stethoscope";
  }

  override async onOpen() {
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.render()));
    this.registerEvent(this.app.workspace.on("file-open", () => this.render()));
    this.registerEvent(this.host.manager.on("changed", () => this.render()));
    this.render();
  }

  private render() {
    const el = this.contentEl;
    el.empty();
    el.addClass("mif-view");
    const file = this.app.workspace.getActiveFile();
    if (!file || file.extension !== "md") {
      el.createEl("p", { cls: "mif-muted", text: "Open a note to see its MIF diagnostics." });
      return;
    }
    const header = el.createDiv({ cls: "mif-header" });
    header.createEl("h4", { text: file.basename });
    const root = this.host.manager.rootFor(file.path);
    if (root === null) {
      el.createEl("p", { cls: "mif-muted", text: "This note is outside every MIF bundle (see MIF settings)." });
      return;
    }
    const a = this.host.manager.get(file.path);
    if (!a) {
      el.createEl("p", { cls: "mif-muted", text: "Analysing…" });
      return;
    }
    levelBadge(header, a.level, a.isConcept);
    if (!a.isConcept) {
      el.createEl("p", { text: "Not a MIF concept yet: it has no frontmatter." });
      const btn = el.createEl("button", { cls: "mod-cta", text: "Convert to MIF concept" });
      btn.onclick = () => this.host.convertActive();
      return;
    }
    if (a.diagnostics.length === 0) {
      el.createEl("p", { cls: "mif-ok", text: `Level ${a.level}. No issues.` });
      return;
    }
    const list = el.createDiv({ cls: "mif-diagnostics" });
    for (const d of a.diagnostics) this.renderDiagnostic(list, file, d);
  }

  private renderDiagnostic(parent: HTMLElement, file: TFile, d: Diagnostic) {
    const item = parent.createDiv({ cls: `mif-diagnostic mif-${d.severity}` });
    const head = item.createDiv({ cls: "mif-diagnostic-head" });
    setIcon(head.createSpan({ cls: "mif-icon" }), SEVERITY_ICON[d.severity]);
    head.createSpan({ cls: "mif-message", text: d.message });
    if (d.line !== undefined) {
      const loc = head.createEl("a", { cls: "mif-line", text: `line ${d.line + 1}`, href: "#" });
      loc.onclick = (e) => {
        e.preventDefault();
        void openAtLine(this, file, d.line);
      };
    }
    if (d.fixes.length) {
      const fixes = item.createDiv({ cls: "mif-fixes" });
      for (const fix of d.fixes) {
        const b = fixes.createEl("button", { text: fix.label });
        b.onclick = () => void this.host.manager.applyFix(file, fix);
      }
    }
  }
}

// --- bundle report ------------------------------------------------------------

export class ReportView extends ItemView {
  private query = "";
  private level: "all" | Level | "none" = "all";
  private issuesOnly = false;
  /** Provenance trust filter (§12.2): "all", a trust level, "at-least:<level>", or "none". */
  private trust = "all";

  constructor(leaf: WorkspaceLeaf, private readonly host: ViewHost) {
    super(leaf);
  }

  override getViewType() {
    return REPORT_VIEW;
  }
  override getDisplayText() {
    return "MIF bundle report";
  }
  override getIcon() {
    return "list-checks";
  }

  override async onOpen() {
    let timer = 0;
    this.registerEvent(
      this.host.manager.on("changed", () => {
        window.clearTimeout(timer);
        timer = window.setTimeout(() => this.renderTable(), 250);
      }),
    );
    this.register(this.host.cli.onChange(() => void this.renderStore()));
    this.renderShell();
  }

  private tableEl?: HTMLElement;
  private summaryEl?: HTMLElement;
  private storeEl?: HTMLElement;
  /** Store status per bundle root, as of one store revision. */
  private store?: { revision: number; byRoot: Map<string, StoreStatus> };
  private storeRun = 0;

  /**
   * One line per bundle with a vector store: how many documents it holds,
   * how many notes changed since or were never ingested, and how many stored
   * documents have lost their note. Asks mif-cli once per store revision.
   */
  private async renderStore() {
    const el = this.storeEl;
    const cli = this.host.cli;
    if (!el) return;
    if (cli.unavailable()) {
      el.empty();
      return;
    }
    // A newer call replaces this one; only the latest draws.
    const run = ++this.storeRun;
    if (this.store?.revision !== cli.revision) {
      const revision = cli.revision;
      const byRoot = new Map<string, StoreStatus>();
      for (const root of this.host.manager.bundleRoots()) if (await cli.hasStore(root)) byRoot.set(root, await cli.status(root));
      this.store = { revision, byRoot };
    } else {
      // Notes change far more often than the store: recount coverage, keep what mif-cli said.
      for (const [root, status] of this.store.byRoot) {
        status.coverage = await cli.coverage(root);
        status.index = await cli.indexStatus(root);
      }
    }
    if (run !== this.storeRun || !this.store) return;
    el.empty();
    for (const [root, s] of this.store.byRoot) {
      const n = (state: string) => s.coverage.rows.filter((r) => r.state === state).length;
      const p = el.createEl("p", { cls: "mif-store-line" });
      const active = s.index.indexes.find((i) => i.active);
      p.createSpan({ text: `Vector store${root ? ` (${root})` : ""}: ${s.stats?.count ?? "?"} documents${s.stats?.passages === undefined ? "" : `, ${s.stats.passages} passages`} in ${s.index.active} · model ${modelText(recordedModel(active?.record))}` });
      const flag = (count: number, text: string) => {
        if (count) p.createSpan({ cls: "mif-warning-text", text: ` · ${count} ${text}` });
      };
      flag(n("changed"), "changed since ingest");
      flag(n("never"), "never ingested");
      flag(cli.refusals(root).length, "refused");
      flag(s.prunable.length, "to prune");
      flag(s.stats?.withoutText ?? 0, "need re-ingest for snippets");
      flag(s.index.indexes.length - 1, "other index(es)");
      if (s.index.refusal) p.createSpan({ cls: "mif-error-text", text: " · search refused: model mismatch" });
      // What is not as it should be with the index, and what to do about it.
      for (const note of s.index.notes) el.createEl("p", { cls: "mif-warning-text mif-store-line", text: note });
      const actions = p.createSpan({ cls: "mif-row-actions" });
      actions.createEl("a", { text: "Coverage", href: "#" }).onclick = (e) => {
        e.preventDefault();
        void this.host.revealView("mif-coverage");
      };
      if (s.prunable.length) {
        actions.createEl("a", { text: "Prune…", href: "#" }).onclick = (e) => {
          e.preventDefault();
          void this.host.pruneStore(root);
        };
      }
    }
  }

  private renderShell() {
    const el = this.contentEl;
    el.empty();
    el.addClass("mif-view");
    this.summaryEl = el.createDiv({ cls: "mif-summary" });
    this.storeEl = el.createDiv({ cls: "mif-summary" });
    const controls = el.createDiv({ cls: "mif-controls" });
    const search = controls.createEl("input", { type: "search", placeholder: "Filter by path" });
    search.oninput = () => {
      this.query = search.value.toLowerCase();
      this.renderTable();
    };
    clearable(search);
    const select = controls.createEl("select");
    for (const [value, label] of [["all", "All levels"], ["0", "Invalid"], ["1", "L1"], ["2", "L2"], ["3", "L3"], ["none", "Not concepts"]]) {
      select.createEl("option", { value: value!, text: label });
    }
    select.onchange = () => {
      this.level = select.value === "all" || select.value === "none" ? select.value : (Number(select.value) as Level);
      this.renderTable();
    };
    const trust = controls.createEl("select");
    trust.createEl("option", { value: "all", text: "Any trust" });
    for (const level of Object.keys(TRUST_LEVELS)) {
      if (level !== "uncertain") trust.createEl("option", { value: `at-least:${level}`, text: `${level} or better` });
    }
    for (const level of Object.keys(TRUST_LEVELS)) trust.createEl("option", { value: level, text: `Only ${level}` });
    trust.createEl("option", { value: "none", text: "No trust level" });
    trust.onchange = () => {
      this.trust = trust.value;
      this.renderTable();
    };
    const issues = controls.createEl("label", { cls: "mif-toggle" });
    const box = issues.createEl("input", { type: "checkbox" });
    issues.appendText(" Issues only");
    box.onchange = () => {
      this.issuesOnly = box.checked;
      this.renderTable();
    };
    const expired = controls.createEl("label", { cls: "mif-toggle", attr: { title: "Leave out the warnings of expired concepts. Their errors still count." } });
    const ignore = expired.createEl("input", { type: "checkbox" });
    ignore.checked = this.host.settings.reportIgnoreExpired;
    expired.appendText(" Ignore expired");
    ignore.onchange = () => {
      this.host.settings.reportIgnoreExpired = ignore.checked;
      void this.host.saveSettings();
      this.renderTable();
    };
    const rescan = controls.createEl("button", { text: "Rescan" });
    rescan.onclick = async () => {
      rescan.disabled = true;
      rescan.setText("Rescanning…");
      try {
        const n = await this.host.manager.rescan();
        new Notice(`MIF: rescanned ${n} note${n === 1 ? "" : "s"}.`);
      } finally {
        rescan.disabled = false;
        rescan.setText("Rescan");
      }
    };
    this.tableEl = el.createDiv({ cls: "mif-report" });
    this.renderTable();
  }

  /** The diagnostics the report counts: an expired concept's warnings are left out when asked. */
  private reported(a: FileAnalysis): Diagnostic[] {
    if (!this.host.settings.reportIgnoreExpired || !a.diagnostics.some((d) => d.severity === "warning")) return a.diagnostics;
    if (this.host.manager.freshnessOf(a.path)?.state !== "expired") return a.diagnostics;
    return a.diagnostics.filter((d) => d.severity !== "warning");
  }

  private matches(a: FileAnalysis, reported: Diagnostic[]): boolean {
    if (this.query && !a.path.toLowerCase().includes(this.query)) return false;
    if (this.level === "none" && a.isConcept) return false;
    if (typeof this.level === "number" && (!a.isConcept || a.level !== this.level)) return false;
    if (this.issuesOnly && reported.every((d) => d.severity === "info")) return false;
    if (this.trust !== "all") {
      const t = trustOf(a.frontmatter);
      const order = Object.keys(TRUST_LEVELS);
      if (this.trust === "none") return a.isConcept && t === undefined;
      if (this.trust.startsWith("at-least:")) {
        const rank = t === undefined ? -1 : order.indexOf(t);
        return rank !== -1 && rank <= order.indexOf(this.trust.slice("at-least:".length));
      }
      return t === this.trust;
    }
    return true;
  }

  private renderTable() {
    if (!this.tableEl || !this.summaryEl) return;
    const all = this.host.manager.all();
    const concepts = all.filter((a) => a.isConcept);
    const byLevel = [0, 1, 2, 3].map((l) => concepts.filter((a) => a.level === l).length);
    const reported = new Map(all.map((a) => [a.path, this.reported(a)]));
    const totals = counts([...reported.values()].flat());

    this.summaryEl.empty();
    this.summaryEl.createEl("p", {
      text: `${concepts.length} concepts · L3 ${byLevel[3]} · L2 ${byLevel[2]} · L1 ${byLevel[1]} · invalid ${byLevel[0]} · ${all.length - concepts.length} plain notes · ${totals.error} errors · ${totals.warning} warnings`,
    });
    // What is left out is always said, so a clean count is not mistaken for a clean bundle.
    const left = all.map((a) => counts(a.diagnostics).warning - counts(reported.get(a.path)!).warning).filter((n) => n > 0);
    if (left.length) {
      const n = left.reduce((x, y) => x + y, 0);
      this.summaryEl.createEl("p", { cls: "mif-muted", text: `Ignoring ${n} warning${n === 1 ? "" : "s"} on ${left.length} expired concept${left.length === 1 ? "" : "s"}.` });
    }
    for (const root of new Set(all.map((a) => a.root))) {
      if (root !== "") {
        this.summaryEl.createEl("p", {
          cls: "mif-warning-text",
          text: `Bundle "${root}" is not at the vault root: relationship targets like /semantic/x.md resolve from the vault root in Obsidian, so its backlinks and graph edges will be missing.`,
        });
      }
      for (const issue of this.host.manager.bundleInfo(root)?.configIssues ?? []) {
        this.summaryEl.createEl("p", { cls: "mif-error-text", text: issue });
      }
      for (const issue of this.host.manager.ontologyIssues(root)) this.summaryEl.createEl("p", { cls: `mif-${issue.severity}-text`, text: issue.text });
    }
    for (const root of this.host.manager.bundleRoots()) {
      // Each setting in force for the bundle, and whether its configuration file, this device, or the default gives it.
      this.summaryEl.createEl("p", { cls: "mif-muted", text: `Retrieval settings of ${root ? `bundle "${root}"` : "the vault bundle"} (${this.host.manager.configPath(root)}): ${retrievalLine(this.host.manager.retrieval(root))}.` });
      const ontologies = this.host.manager.ontologyStatus(root);
      // Which ontologies the bundle works with, where each came from, and what its scope left out of the cache.
      if (ontologies) this.summaryEl.createEl("p", { cls: "mif-muted", text: `Ontologies of ${root ? `bundle "${root}"` : "the vault bundle"}: ${ontologyScopeText(ontologies.selection, 40)}` });
      const access = this.host.manager.accessStatus(root);
      const where = `${access.concepts} concept${access.concepts === 1 ? " has" : "s have"} access data in ${access.file}`;
      this.summaryEl.createEl("p", {
        cls: access.problem ? "mif-error-text" : "mif-muted",
        text: access.problem ?? `Access tracking is ${access.tracking ? "on" : "off"} for this bundle on this device; ${where}${access.reinforcesFreshness ? ", and it counts towards freshness" : ", and it does not count towards freshness"}. No note is written.`,
      });
    }

    void this.renderStore();

    this.tableEl.empty();
    const rows = all.filter((a) => this.matches(a, reported.get(a.path)!));
    if (rows.length === 0) {
      this.tableEl.createEl("p", { cls: "mif-muted", text: all.length ? "Nothing matches the filters." : "No notes in any MIF bundle." });
      return;
    }
    const table = this.tableEl.createEl("table");
    const head = table.createEl("thead").createEl("tr");
    for (const h of ["Level", "Note", "Type", "Trust", "Errors", "Warnings"]) head.createEl("th", { text: h });
    const body = table.createEl("tbody");
    for (const a of rows) {
      const tr = body.createEl("tr");
      levelBadge(tr.createEl("td"), a.level, a.isConcept);
      const link = tr.createEl("td").createEl("a", { text: a.path, href: "#" });
      link.onclick = (e) => {
        e.preventDefault();
        const file = this.app.vault.getAbstractFileByPath(a.path);
        if (file instanceof TFile) void openAtLine(this, file);
      };
      tr.createEl("td", { text: typeof a.frontmatter?.type === "string" ? a.frontmatter.type : "" });
      tr.createEl("td", { cls: "mif-muted", text: trustOf(a.frontmatter) ?? "" });
      const c = counts(reported.get(a.path)!);
      tr.createEl("td", { cls: c.error ? "mif-error-text" : "", text: String(c.error) });
      tr.createEl("td", { cls: c.warning ? "mif-warning-text" : "", text: String(c.warning) });
    }
  }
}
