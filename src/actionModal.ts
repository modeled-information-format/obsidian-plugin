// The action box: run a MIF command, start a concept of a type, or open a concept.

import { Modal, Notice, Platform, setIcon, TFile, type App } from "obsidian";

import { ACTION_TABS, actionsInTab, findActions, findConcepts, pressed, type Action, type ActionTab, type ActionUses, type ConceptRef } from "./engine";
import { clearable } from "./searchBox";

const USES = "mif-action-uses";

/** What the box needs of the plugin. */
export interface ActionHost {
  /** Every action on offer now. */
  actions(): Action[];
  /** Why an action cannot run now; undefined when it can. */
  blocked(action: Action): string | undefined;
  run(action: Action): void;
  concepts(): ConceptRef[];
  pins(): readonly string[];
  togglePin(id: string): Promise<void>;
}

export class ActionModal extends Modal {
  private tab: ActionTab = "Most used";
  private query = "";
  private uses: ActionUses;
  private list!: HTMLElement;
  private tabs!: HTMLElement;

  constructor(app: App, private readonly host: ActionHost) {
    super(app);
    // Presses stay on this device: they are habit, and would change a synced
    // file at every press. Pins are chosen, and are kept with the settings.
    const held: unknown = this.app.loadLocalStorage(USES);
    this.uses = held && typeof held === "object" && !Array.isArray(held) ? (held as ActionUses) : {};
  }

  override onOpen(): void {
    this.modalEl.addClass("mif-actions");
    this.setTitle("MIF");
    const search = this.contentEl.createEl("input", { type: "search", cls: "mif-actions-search", attr: { placeholder: "Search actions and concepts", "aria-label": "Search actions and concepts" } });
    search.addEventListener("input", () => {
      this.query = search.value;
      this.draw();
    });
    clearable(search);
    search.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" || e.isComposing || !this.query.trim()) return;
      e.preventDefault();
      // The best match that can run; if none can, the first says why.
      const main = this.list.querySelector<HTMLElement>(".mif-action-main:not([aria-disabled])") ?? this.list.querySelector<HTMLElement>(".mif-action-main");
      main?.click();
    });
    this.tabs = this.contentEl.createDiv({ cls: "mif-actions-tabs", attr: { role: "tablist" } });
    for (const t of ACTION_TABS) {
      const b = this.tabs.createEl("button", { text: t, attr: { role: "tab", "data-tab": t } });
      b.addEventListener("click", () => this.show(t));
      b.addEventListener("keydown", (e) => {
        const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        this.show(ACTION_TABS[(ACTION_TABS.indexOf(t) + step + ACTION_TABS.length) % ACTION_TABS.length]!);
        this.tabs.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
      });
    }
    this.list = this.contentEl.createDiv({ cls: "mif-actions-list" });
    this.draw();
    // On a phone the keyboard would cover the box.
    if (!Platform.isMobile) window.setTimeout(() => search.focus(), 0);
  }

  private show(tab: ActionTab): void {
    this.tab = tab;
    this.draw();
    this.list.scrollTop = 0;
  }

  private draw(): void {
    const q = this.query.trim();
    if (q) this.tabs.hide();
    else this.tabs.show();
    this.tabs.querySelectorAll<HTMLElement>("[role=tab]").forEach((b) => {
      const on = b.dataset.tab === this.tab;
      b.setAttr("aria-selected", String(on));
      b.tabIndex = on ? 0 : -1;
      if (on) b.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
    this.list.empty();
    const now = Date.now();
    const actions = this.host.actions();
    if (!q) {
      for (const g of actionsInTab(this.tab, actions, this.uses, this.host.pins(), now)) {
        if (g.head) this.head(g.head);
        this.drawActions(g.actions, this.tab === "Most used" ? "tiles" : "rows");
      }
      return;
    }
    const found = findActions(actions, q, this.uses, now);
    const concepts = findConcepts(this.host.concepts(), q);
    if (found.length) this.drawActions(found, "rows");
    if (concepts.length) {
      this.head("Open a concept");
      const el = this.list.createDiv({ cls: "mif-actions-concepts" });
      for (const c of concepts) {
        const b = el.createEl("button", { cls: "mif-action-main" });
        b.createSpan({ text: c.title });
        b.createSpan({ text: c.kind, cls: "mif-actions-kind" });
        b.addEventListener("click", () => {
          const file = this.app.vault.getAbstractFileByPath(c.path);
          this.close();
          if (file instanceof TFile) void this.app.workspace.getLeaf(false).openFile(file);
        });
      }
    }
    if (!found.length && !concepts.length) this.list.createDiv({ cls: "mif-muted", text: "Nothing matches." });
  }

  private head(text: string): void {
    this.list.createDiv({ cls: "mif-actions-head", text });
  }

  private drawActions(actions: readonly Action[], look: "tiles" | "rows"): void {
    const el = this.list.createDiv({ cls: `mif-actions-${look}` });
    for (const a of actions) {
      const why = this.host.blocked(a);
      const pinned = this.host.pins().includes(a.id);
      const item = el.createDiv({ cls: "mif-action", attr: { "data-tab": a.tab, "data-action": a.id } });
      const b = item.createEl("button", { cls: "mif-action-main" });
      setIcon(b.createSpan({ cls: "mif-action-icon", attr: { "aria-hidden": "true" } }), a.icon);
      const text = b.createSpan({ cls: "mif-action-label", text: a.label });
      // Two ontologies can define a type of the same name.
      if (a.type && (look === "tiles" || this.query.trim())) text.createDiv({ cls: "mif-actions-kind", text: a.type.ontology });
      if (why) {
        b.setAttr("aria-disabled", "true");
        b.setAttr("aria-description", why);
        b.setAttr("title", why);
      }
      // Checked again when pressed: what it needs may have changed since it was drawn.
      b.addEventListener("click", () => this.choose(a));
      const pin = item.createEl("button", { cls: `mif-action-pin${pinned ? " is-pinned" : ""}`, attr: { "aria-label": `${pinned ? "Unpin" : "Pin"} ${a.label}`, "aria-pressed": String(pinned) } });
      setIcon(pin, "pin");
      pin.addEventListener("click", () => void this.pin(a.id));
    }
  }

  private async pin(id: string): Promise<void> {
    await this.host.togglePin(id);
    const top = this.list.scrollTop;
    this.draw();
    this.list.scrollTop = top;
    const item = Array.from(this.list.querySelectorAll<HTMLElement>(".mif-action")).find((e) => e.dataset.action === id);
    item?.querySelector<HTMLElement>(".mif-action-pin")?.focus({ preventScroll: true });
  }

  private choose(a: Action): void {
    const why = this.host.blocked(a);
    if (why) {
      new Notice(`MIF: ${why}`);
      return;
    }
    this.uses = pressed(this.uses, a.id, Date.now());
    this.app.saveLocalStorage(USES, this.uses);
    this.close();
    this.host.run(a);
  }

  override onClose(): void {
    this.contentEl.empty();
  }
}
