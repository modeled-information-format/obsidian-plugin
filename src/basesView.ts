// An Obsidian Bases view ("MIF table"). Bases filters, sorts, and
// groups notes by their properties; this view adds the values MIF computes
// live and never writes to frontmatter: level, freshness, trust, issues, and
// what sits in nested frontmatter that a base reaches only through formulas:
// entity type, validity dates, and how many relationships go out and come in.
// Bases (Obsidian 1.10) sets the plugin's minAppVersion: Obsidian's review
// rules do not allow APIs newer than it, even behind a runtime check.

import { BasesView, type Plugin, type QueryController } from "obsidian";

import type { MifApi } from "./api";
import { freshnessLabel } from "./freshnessView";
import type { MifManager } from "./manager";

export const BASES_VIEW = "mif-table";

/** The date of a timestamp, as the table shows it. */
const day = (stamp: string | null | undefined) => (typeof stamp === "string" ? stamp.slice(0, 10) : "");

export function registerMifBasesView(plugin: Plugin, api: MifApi, manager: MifManager): boolean {
  return plugin.registerBasesView(BASES_VIEW, {
    name: "MIF table",
    icon: "list-checks",
    factory: (controller, containerEl) => new MifBasesView(controller, containerEl, api, manager),
  });
}

class MifBasesView extends BasesView {
  readonly type = BASES_VIEW;

  constructor(controller: QueryController, private readonly containerEl: HTMLElement, private readonly api: MifApi, private readonly manager: MifManager) {
    super(controller);
  }

  override onDataUpdated(): void {
    const el = this.containerEl;
    el.empty();
    el.addClass("mif-view", "mif-bases");
    const props = this.data.properties.filter((p) => p !== "file.name");
    const table = el.createDiv({ cls: "mif-report" }).createEl("table");
    const head = table.createEl("thead").createEl("tr");
    for (const h of ["Note", ...props.map((p) => this.config.getDisplayName(p)), "Entity type", "Valid from", "Expires", "Relationships", "MIF level", "Freshness", "Trust", "Issues"]) head.createEl("th", { text: h });
    const body = table.createEl("tbody");
    let rows = 0;
    for (const group of this.data.groupedData) {
      if (group.hasKey()) body.createEl("tr", { cls: "mif-bases-group" }).createEl("td", { text: group.key?.toString() ?? "", attr: { colspan: String(props.length + 9) } });
      for (const entry of group.entries) {
        rows++;
        const tr = body.createEl("tr");
        const link = tr.createEl("td").createEl("a", { text: entry.file.basename, href: "#" });
        link.onclick = (e) => {
          e.preventDefault();
          void this.app.workspace.getLeaf(false).openFile(entry.file);
        };
        for (const p of props) tr.createEl("td", { text: entry.getValue(p)?.toString() ?? "" });
        const info = this.api.concept(entry.file.path);
        if (!info) {
          for (let i = 0; i < 4; i++) tr.createEl("td");
          tr.createEl("td", { cls: "mif-muted", text: "—" });
          for (let i = 0; i < 3; i++) tr.createEl("td");
          continue;
        }
        const f = this.manager.freshnessOf(entry.file.path);
        const relations = this.api.relations(entry.file.path);
        tr.createEl("td", { text: info.entityType ?? "" });
        tr.createEl("td", { text: day(f?.validFrom) });
        tr.createEl("td", { text: day(f?.expiresAt) });
        tr.createEl("td", { cls: "mif-muted", text: relations.outgoing.length || relations.incoming.length ? `${relations.outgoing.length} out · ${relations.incoming.length} in` : "" });
        tr.createEl("td").createSpan({ cls: `mif-level mif-level-${info.level}`, text: info.level === 0 ? "✗" : `L${info.level}` });
        tr.createEl("td").createSpan({ cls: f ? `mif-fresh mif-fresh-${f.state}` : "", text: f && f.state !== "timeless" ? freshnessLabel(f) : "" });
        tr.createEl("td", { cls: "mif-muted", text: info.trust ?? "" });
        tr.createEl("td", { cls: info.errors ? "mif-error-text" : info.warnings ? "mif-warning-text" : "mif-muted", text: info.errors || info.warnings ? `${info.errors}✗ ${info.warnings}⚠` : "" });
      }
    }
    if (!rows) el.createEl("p", { cls: "mif-muted", text: "No notes match this base." });
  }
}
