// Vector store panel (desktop, with mif-cli): which concepts are ingested
// and which changed since.

import { ItemView, Notice, TFile, type WorkspaceLeaf } from "obsidian";

import type { CoverageState } from "./engine";
import { problemText, type MifCli } from "./cliBridge";
import type { MifManager } from "./manager";
import { openAtLine } from "./views";

export const COVERAGE_VIEW = "mif-coverage";

export interface StoreHost {
  manager: MifManager;
  cli: MifCli;
  /** Open the add-relationship dialog for `file` with a target already chosen. */
  editRelationship(file: TFile, index?: number, targetVaultPath?: string): void;
}

/** The bundle a store panel is about: the active note's, else the first. */
function activeRoot(view: ItemView, manager: MifManager): string | undefined {
  const file = view.app.workspace.getActiveFile();
  return (file ? manager.rootFor(file.path) : null) ?? manager.bundleRoots()[0];
}

const STATE_LABEL: Record<CoverageState, string> = { never: "Never ingested", changed: "Changed since ingest", current: "Up to date" };

export class CoverageView extends ItemView {
  private root?: string;
  private busy = false;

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
    await this.render();
  }

  private async render() {
    const el = this.contentEl;
    const why = this.host.cli.unavailable();
    this.root = activeRoot(this, this.host.manager) ?? this.root;
    const root = this.root;
    if (why || root === undefined) {
      el.empty();
      el.addClass("mif-view");
      el.createEl("p", { cls: "mif-muted", text: why ?? "No MIF bundle." });
      return;
    }
    const cov = await this.host.cli.coverage(root);
    el.empty();
    el.addClass("mif-view");
    const count = (s: CoverageState) => cov.rows.filter((r) => r.state === s).length;
    el.createEl("p", { text: `${root || "Vault bundle"}: ${count("current")} up to date · ${count("changed")} changed since ingest · ${count("never")} never ingested` });
    el.createEl("p", { cls: "mif-muted", text: "This lists what the plugin ingested. A note ingested by another tool shows as never ingested until you ingest new and changed notes here: mif-cli skips what its store already holds." });
    const refused = this.host.cli.refusals(root);
    const todo = cov.rows.filter((r) => r.state !== "current");
    const run = el.createEl("button", { cls: "mod-cta", text: this.busy ? "Ingesting…" : "Ingest new and changed" });
    run.disabled = this.busy || !cov.rows.length;
    run.onclick = async () => {
      this.busy = true;
      run.disabled = true;
      try {
        const r = await this.host.cli.ingestBundle(root, (done, total) => run.setText(`Ingesting ${done} / ${total}…`));
        new Notice(`MIF: ${r.stored} ingested, ${r.unchanged} already current${r.failed.length ? `, ${r.failed.length} refused` : ""}.`, 8000);
      } finally {
        this.busy = false;
        await this.render();
      }
    };
    if (refused.length) {
      el.createEl("h5", { text: `Refused by mif-cli (${refused.length})` });
      for (const r of refused) {
        const row = el.createDiv({ cls: "mif-rel-row mif-gap-row" });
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
      el.createEl("p", { cls: "mif-ok", text: cov.rows.length ? "Every concept is in the vector store as it stands." : "No concepts in this bundle." });
      return;
    }
    for (const state of ["changed", "never"] as const) {
      const rows = todo.filter((r) => r.state === state).sort((a, b) => a.path.localeCompare(b.path));
      if (!rows.length) continue;
      el.createEl("h5", { text: `${STATE_LABEL[state]} (${rows.length})` });
      for (const r of rows) {
        const row = el.createDiv({ cls: "mif-rel-row" });
        const vaultPath = this.host.manager.toVaultPath(root, r.path);
        const a = row.createEl("a", { text: r.path, href: "#" });
        a.onclick = (e) => {
          e.preventDefault();
          const f = this.app.vault.getAbstractFileByPath(vaultPath);
          if (f instanceof TFile) void openAtLine(this, f);
        };
        if (r.at) row.createSpan({ cls: "mif-muted", text: ` · ingested ${r.at.slice(0, 10)}` });
      }
    }
  }
}
