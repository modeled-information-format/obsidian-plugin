// Bases for nested frontmatter. Bases can read inside an object, but only
// through a formula someone writes for each path. This writes them: one base
// with a formula for every nested value the vault's concepts hold, and a
// results base for "find by property". The files are bases, never notes.

import { Modal, Notice, TFile, normalizePath, type App } from "obsidian";

import {
  composeTraits, conceptsBase, describeConditions, distinctValues, loadedTraits, matchConditions, nestedFields, OPERATOR_LABELS, operatorsFor, resolveChain,
  searchBase, TOP_FIELDS, type BaseScope, type Condition, type EntityAttributes, type NestedField, type Operator,
} from "./engine";
import type { MifManager } from "./manager";
import { clearable } from "./searchBox";

export const CONCEPTS_BASE = "MIF concepts.base";
export const SEARCH_BASE = "MIF search.base";

/** The frontmatter of every concept the plugin knows. */
function conceptNotes(manager: MifManager): Array<{ path: string; fm: Record<string, unknown> }> {
  return manager.all().filter((a) => a.isConcept && a.frontmatter).map((a) => ({ path: a.path, fm: a.frontmatter as Record<string, unknown> }));
}

/** The attributes every entity type of every loaded ontology declares, traits included. */
function entityAttributes(manager: MifManager): EntityAttributes[] {
  const out: EntityAttributes[] = [];
  for (const root of manager.bundleRoots()) {
    const corpus = manager.bundleInfo(root)?.corpus;
    if (!corpus) continue;
    for (const def of corpus.values()) {
      for (const type of def.entityTypes) {
        const fields = { ...(type.schema?.properties ?? {}) };
        try {
          for (const [name, field] of composeTraits({ ...type, ontology: def.id }, loadedTraits(resolveChain(def.id, corpus), corpus)).fields) fields[name] ??= field.schema;
        } catch {
          // An ontology whose chain does not resolve still gives its types' own attributes.
        }
        out.push({ fields });
      }
    }
  }
  return out;
}

/** Every nested value this vault's concepts can hold. */
export function vaultFields(manager: MifManager): NestedField[] {
  return nestedFields({ entityTypes: entityAttributes(manager), notes: conceptNotes(manager).map((n) => n.fm) });
}

async function writeBase(app: App, folder: string, name: string, make: (existing: string | undefined) => string): Promise<TFile> {
  const dir = normalizePath(folder);
  const path = normalizePath(dir && dir !== "/" ? `${dir}/${name}` : name);
  if (dir && dir !== "/" && !app.vault.getAbstractFileByPath(dir)) await app.vault.createFolder(dir);
  const existing = app.vault.getAbstractFileByPath(path);
  if (existing instanceof TFile) {
    await app.vault.process(existing, (text) => make(text));
    return existing;
  }
  return app.vault.create(path, make(undefined));
}

/** Write (or bring up to date) the base that carries a formula for every nested value, and open it. */
export async function writeConceptsBase(app: App, manager: MifManager, folder: string, scope: BaseScope): Promise<void> {
  const fields = vaultFields(manager);
  try {
    const file = await writeBase(app, folder, CONCEPTS_BASE, (existing) => conceptsBase(existing, fields, scope));
    new Notice(`MIF: ${file.path} has a formula for each of ${fields.length} nested values.`);
    await app.workspace.getLeaf(false).openFile(file);
  } catch (err) {
    new Notice(`MIF: the base was not written. ${(err as Error).message}`);
  }
}

/** Ask for conditions on any property, nested or not; show what matches and open it as a base. */
export class FindByPropertyModal extends Modal {
  private readonly fields: NestedField[];
  private readonly notes: Array<{ path: string; fm: Record<string, unknown> }>;
  private conditions: Condition[];
  private rowsEl!: HTMLElement;
  private resultsEl!: HTMLElement;

  constructor(app: App, private readonly manager: MifManager, private readonly folder: string, private readonly basesOn: boolean, private readonly within: BaseScope) {
    super(app);
    this.fields = [...TOP_FIELDS, ...vaultFields(manager)];
    this.notes = conceptNotes(manager);
    this.conditions = [{ field: this.fields.find((f) => f.id === "provenance_trust_level") ?? this.fields[0]!, op: "is", value: "" }];
  }

  override onOpen(): void {
    this.setTitle("Find concepts by property");
    this.modalEl.addClass("mif-find");
    this.rowsEl = this.contentEl.createDiv({ cls: "mif-find-rows" });
    const actions = this.contentEl.createDiv({ cls: "mif-find-actions" });
    actions.createEl("button", { text: "Add a condition" }).onclick = () => {
      this.conditions.push({ field: this.fields[0]!, op: "is", value: "" });
      this.drawRows();
      this.drawResults();
    };
    const open = actions.createEl("button", { text: "Open as a base", cls: "mod-cta" });
    open.onclick = () => void this.openBase();
    if (!this.basesOn) {
      open.disabled = true;
      open.setAttr("title", "Turn on the Bases core plugin to open the result as a base.");
    }
    this.resultsEl = this.contentEl.createDiv({ cls: "mif-search-results" });
    this.drawRows();
    this.drawResults();
  }

  private usable(): Condition[] {
    return this.conditions.filter((c) => c.op === "set" || c.op === "unset" || (c.value ?? "").trim() !== "");
  }

  private drawRows(): void {
    this.rowsEl.empty();
    this.conditions.forEach((c, i) => {
      const row = this.rowsEl.createDiv({ cls: "mif-find-row" });
      const field = row.createEl("select", { cls: "dropdown" });
      const groups = new Map<string, HTMLElement>();
      for (const f of this.fields) {
        const group = f.path.length > 1 || f.count ? f.path[0]! : "note";
        const parent = groups.get(group) ?? field.createEl("optgroup", { attr: { label: group } });
        groups.set(group, parent);
        parent.createEl("option", { value: f.id, text: f.label });
      }
      field.value = c.field.id;
      field.onchange = () => {
        c.field = this.fields.find((f) => f.id === field.value) ?? c.field;
        if (!operatorsFor(c.field).includes(c.op)) c.op = "is";
        c.value = "";
        this.drawRows();
        this.drawResults();
      };
      const op = row.createEl("select", { cls: "dropdown" });
      for (const o of operatorsFor(c.field)) {
        const numeric = c.field.kind === "number";
        op.createEl("option", { value: o, text: numeric && o === "before" ? "is less than" : numeric && o === "after" ? "is more than" : OPERATOR_LABELS[o] });
      }
      op.value = c.op;
      op.onchange = () => {
        c.op = op.value as Operator;
        this.drawRows();
        this.drawResults();
      };
      if (c.op !== "set" && c.op !== "unset") {
        const id = `mif-find-values-${i}`;
        const value = row.createEl("input", { type: c.field.kind === "number" ? "number" : "text", attr: { list: id } });
        value.value = c.value ?? "";
        value.placeholder = c.field.kind === "datetime" || c.field.kind === "date" ? "YYYY-MM-DD" : c.field.kind === "boolean" ? "true or false" : "Value";
        const suggestions = c.field.kind === "boolean" ? ["true", "false"] : [...new Set([...(c.field.enum ?? []), ...distinctValues(this.notes.map((n) => n.fm), c.field)])];
        const list = row.createEl("datalist", { attr: { id } });
        for (const s of suggestions) list.createEl("option", { value: s });
        value.oninput = () => {
          c.value = value.value;
          this.drawResults();
        };
        value.onkeydown = (e) => {
          if (e.key === "Enter" && this.basesOn) void this.openBase();
        };
        clearable(value);
      }
      if (this.conditions.length > 1) {
        const remove = row.createEl("button", { text: "Remove" });
        remove.onclick = () => {
          this.conditions.splice(i, 1);
          this.drawRows();
          this.drawResults();
        };
      }
    });
  }

  private drawResults(): void {
    const el = this.resultsEl;
    el.empty();
    const conditions = this.usable();
    if (!conditions.length) {
      el.createEl("p", { cls: "mif-muted", text: "Give a value to see what matches." });
      return;
    }
    const hits = this.notes.filter((n) => matchConditions(n.fm, conditions));
    el.createEl("p", { cls: "mif-muted", text: `${hits.length} of ${this.notes.length} concepts: ${describeConditions(conditions)}.` });
    for (const hit of hits.slice(0, 50)) {
      const row = el.createDiv({ cls: "mif-search-hit" });
      const link = row.createEl("a", { cls: "internal-link", text: this.manager.titleAt(hit.path) ?? hit.path, href: "#" });
      link.onclick = (e) => {
        e.preventDefault();
        this.close();
        void this.app.workspace.openLinkText(hit.path, "");
      };
      row.createSpan({ cls: "mif-muted", text: ` ${hit.path}` });
    }
    if (hits.length > 50) el.createEl("p", { cls: "mif-muted", text: `And ${hits.length - 50} more: open as a base to see them all.` });
  }

  private async openBase(): Promise<void> {
    const conditions = this.usable();
    if (!conditions.length) {
      new Notice("MIF: give at least one condition a value.");
      return;
    }
    try {
      const text = searchBase(conditions, describeConditions(conditions).slice(0, 80), this.within);
      const file = await writeBase(this.app, this.folder, SEARCH_BASE, () => text);
      this.close();
      await this.app.workspace.getLeaf(false).openFile(file);
    } catch (err) {
      new Notice(`MIF: the base was not written. ${(err as Error).message}`);
    }
  }
}
