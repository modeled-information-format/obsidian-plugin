// Vector store panel (desktop, with mif-cli): which concepts are ingested
// and which changed since.

import { ItemView, Notice, TFile, type WorkspaceLeaf } from "obsidian";

import type { CoverageState } from "./engine";
import { bundleIngestText, indexStatusLines, ingestText, problemText, type MifCli } from "./cliBridge";
import type { MifManager } from "./manager";
import { openAtLine } from "./views";

export const COVERAGE_VIEW = "mif-coverage";

export interface StoreHost {
  manager: MifManager;
  cli: MifCli;
  /** Open the add-relationship dialog for `file` with a target already chosen. */
  editRelationship(file: TFile, index?: number, targetVaultPath?: string): void;
  /** Check a bundle's active index and show the report. */
  verifyIndex?(root: string): Promise<void>;
}

/** The bundle a store panel is about: the active note's, else the first. */
function activeRoot(view: ItemView, manager: MifManager): string | undefined {
  const file = view.app.workspace.getActiveFile();
  return (file ? manager.rootFor(file.path) : null) ?? manager.bundleRoots()[0];
}

/** Rows of a list drawn before "Show more". */
const PAGE = 100;

const STATE_LABEL: Record<CoverageState, string> = { never: "Never ingested", changed: "Changed since ingest", current: "Up to date" };

export class CoverageView extends ItemView {
  private root?: string;
  /** The progress of an ingest, kept apart from the lists: those are drawn again whenever a note changes. */
  private top?: HTMLElement;
  private body?: HTMLElement;
  private card?: ReturnType<CoverageView["makeCard"]>;
  private topKey = "";
  private readonly shown = new Map<CoverageState, number>();

  constructor(leaf: WorkspaceLeaf, private readonly host: StoreHost) {
    super(leaf);
  }
  override getViewType() {
    return COVERAGE_VIEW;
  }
  override getDisplayText() {
    return "MIF vector store coverage";
  }
  override getIcon() {
    return "database";
  }

  override async onOpen() {
    let timer = 0;
    const later = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void this.render(), 300);
    };
    this.registerEvent(this.host.manager.on("changed", later));
    this.register(this.host.cli.onChange(later));
    this.register(() => window.clearTimeout(timer));
    this.register(this.host.cli.onProgress(() => this.renderProgress()));
    // The time goes on while mif-cli works on one note: what moves is seen to be alive.
    this.registerInterval(window.setInterval(() => {
      if (this.root !== undefined && this.host.cli.progress(this.root)) this.renderProgress();
    }, 1000));
    await this.render();
  }

  private async render() {
    const el = this.contentEl;
    const why = this.host.cli.unavailable();
    this.root = activeRoot(this, this.host.manager) ?? this.root;
    const root = this.root;
    if (why || root === undefined) {
      el.empty();
      this.top = this.body = this.card = undefined;
      el.addClass("mif-view");
      el.createEl("p", { cls: "mif-muted", text: why ?? "No MIF bundle." });
      return;
    }
    if (!this.top || !this.body) {
      el.empty();
      el.addClass("mif-view");
      this.top = el.createDiv();
      this.body = el.createDiv();
    }
    this.renderProgress();
    const cov = await this.host.cli.coverage(root);
    const body = this.body;
    if (!body || root !== this.root) return;
    body.empty();
    const count = (s: CoverageState) => cov.rows.filter((r) => r.state === s).length;
    body.createEl("p", { text: `${root || "Vault bundle"}: ${count("current")} up to date · ${count("changed")} changed since ingest · ${count("never")} never ingested` });
    const index = await this.host.cli.indexStatus(root);
    if (!this.body || root !== this.root) return;
    // The index: its model, what it held when last counted, and what to do when something is not as it should be.
    const lines = indexStatusLines(index);
    for (const line of lines) body.createEl("p", { cls: index.notes.includes(line) ? "mif-warning-text" : "mif-muted", text: line });
    if (index.indexes.some((i) => i.active && i.exists)) {
      const verify = body.createEl("button", { text: "Verify the index" });
      verify.onclick = () => void this.host.verifyIndex?.(root);
    }
    body.createEl("p", { cls: "mif-muted", text: "This lists what the plugin ingested. A note ingested by another tool shows as never ingested until you ingest new and changed notes here: mif-cli skips what its store already holds." });
    const refused = this.host.cli.refusals(root);
    const todo = cov.rows.filter((r) => r.state !== "current");
    if (refused.length) {
      body.createEl("h5", { text: `Refused by mif-cli (${refused.length})` });
      for (const r of refused) {
        const row = body.createDiv({ cls: "mif-rel-row mif-gap-row" });
        const a = row.createEl("a", { text: this.host.manager.toBundlePath(root, r.path), href: "#" });
        a.onclick = (e) => {
          e.preventDefault();
          const f = this.app.vault.getAbstractFileByPath(r.path);
          if (f instanceof TFile) void openAtLine(this, f);
        };
        row.createSpan({ cls: "mif-error-text", text: (problemText(r.problem) ?? "").slice(0, 240) });
      }
    }
    if (!todo.length) {
      body.createEl("p", { cls: "mif-ok", text: cov.rows.length ? "Every concept is in the vector store as it stands." : "No concepts in this bundle." });
      return;
    }
    for (const state of ["changed", "never"] as const) {
      const rows = todo.filter((r) => r.state === state).sort((a, b) => a.path.localeCompare(b.path));
      if (!rows.length) continue;
      body.createEl("h5", { text: `${STATE_LABEL[state]} (${rows.length})` });
      const list = body.createDiv();
      const more = body.createEl("button");
      let drawn = 0;
      const page = (to: number) => {
        for (const r of rows.slice(drawn, to)) {
          const row = list.createDiv({ cls: "mif-rel-row" });
          const vaultPath = this.host.manager.toVaultPath(root, r.path);
          const a = row.createEl("a", { text: r.path, href: "#" });
          a.onclick = (e) => {
            e.preventDefault();
            const f = this.app.vault.getAbstractFileByPath(vaultPath);
            if (f instanceof TFile) void openAtLine(this, f);
          };
          if (r.at) row.createSpan({ cls: "mif-muted", text: ` · ingested ${r.at.slice(0, 10)}` });
        }
        drawn = Math.min(to, rows.length);
        this.shown.set(state, Math.max(to, PAGE));
        const left = rows.length - drawn;
        if (left) more.setText(`Show ${Math.min(PAGE, left)} more (${left} not shown)`);
        else more.remove();
      };
      more.onclick = () => page(drawn + PAGE);
      page(this.shown.get(state) ?? PAGE);
    }
  }

  /** What an ingest of this bundle is doing, whoever started it; the button when none is. */
  private renderProgress() {
    const top = this.top;
    const root = this.root;
    if (!top || root === undefined) return;
    const p = this.host.cli.progress(root);
    const { notes } = this.host.cli.activity();
    if (!p) {
      const key = `idle ${notes > 1 ? notes : 0}`;
      if (this.topKey === key && top.childElementCount) return;
      this.topKey = key;
      this.card = undefined;
      top.empty();
      const run = top.createEl("button", { cls: "mod-cta", text: "Ingest new and changed" });
      run.onclick = () => void this.ingest(root);
      if (notes > 1) top.createEl("p", { cls: "mif-muted", text: `${notes} changed notes are waiting to be ingested in the background.` });
      return;
    }
    this.topKey = "running";
    // Made once and then kept up to date: a button drawn again under the pointer loses the click.
    this.card ??= this.makeCard(top);
    const { title, detail, fraction } = ingestText(p);
    const { head, stop, bar, text } = this.card;
    head.setText(`${title}${p.background ? " (in the background)" : ""}`);
    stop.disabled = p.stopping;
    if (p.phase === "ingesting" || p.done) bar.setAttribute("value", String(fraction));
    else bar.removeAttribute("value");
    bar.setAttr("aria-label", title);
    text.setText(detail);
  }

  private makeCard(top: HTMLElement) {
    top.empty();
    const card = top.createDiv({ cls: "mif-ingest", attr: { role: "status" } });
    const row = card.createDiv({ cls: "mif-ingest-head" });
    const head = row.createSpan();
    const stop = row.createEl("button", { text: "Stop" });
    stop.onclick = () => {
      if (this.root !== undefined) this.host.cli.stopIngest(this.root);
    };
    const bar = card.createEl("progress", { attr: { max: "1" } });
    const text = card.createDiv({ cls: "mif-muted mif-ingest-detail" });
    return { head, stop, bar, text };
  }

  private async ingest(root: string) {
    const r = await this.host.cli.ingestBundle(root);
    new Notice(r.problem || !r.active ? bundleIngestText(root, r) : `MIF: ${r.stopped ? "stopped. " : ""}${r.stored} ingested, ${r.unchanged} already current${r.failed.length ? `, ${r.failed.length} refused` : ""}.`, r.problem ? 12_000 : 8000);
    await this.render();
  }
}
