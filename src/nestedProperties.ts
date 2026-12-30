// Nested frontmatter in Obsidian's own Properties panel. Obsidian shows an
// object-valued property as a line of JSON with a warning. This draws such a
// row as the fields it holds instead, edited through the plugin's
// format-preserving writer, or hides the rows and points at the MIF
// Properties panel. No note changes unless the user edits a field.
//
// Drawing the fields uses Obsidian's property-type registry, which is not
// part of its public API. Everything here checks the registry's shape first
// and falls back to hiding the rows when it is not what this code expects.

import { MarkdownView, Notice, TFile, type App, type Plugin } from "obsidian";

import { digest, isNestedValue, NESTED_KEYS, scalarText, topLevelModel, type Diagnostic } from "./engine";
import { ListItemModal, renderField, type FieldFormHost } from "./fieldForm";
import type { MifManager } from "./manager";
import type { NestedMode } from "./settings";

export const NESTED_WIDGET = "mif-nested";
const HIDE_CLASS = "mif-nested-hide";
const POINTER_CLASS = "mif-nested-pointer";

interface RenderContext {
  key: string;
  sourcePath: string;
}
interface Rendered {
  type: string;
  focus(mode?: string): void;
}
interface PropertyWidget {
  type: string;
  icon: string;
  name(): string;
  validate(value: unknown): boolean;
  render(el: HTMLElement, value: unknown, ctx: RenderContext): Rendered;
}
interface TypeInfo {
  expected: PropertyWidget;
  inferred: PropertyWidget;
}
interface TypeManager {
  registeredTypeWidgets: Record<string, PropertyWidget>;
  getTypeInfo(key: string, value: unknown): TypeInfo;
  trigger?(name: string, key: string): void;
}

export interface NestedHost {
  app: App;
  manager: MifManager;
  mode(): NestedMode;
  revealView(type: string): Promise<void>;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** The registry, when it has the shape this code was written against. */
export function typeManager(app: App): TypeManager | undefined {
  const m = (app as unknown as { metadataTypeManager?: Partial<TypeManager> }).metadataTypeManager;
  if (!m || typeof m.getTypeInfo !== "function" || m.getTypeInfo.length !== 2 || !isObj(m.registeredTypeWidgets)) return undefined;
  const text = m.registeredTypeWidgets.text;
  if (!text || typeof text.render !== "function" || typeof text.validate !== "function") return undefined;
  return m as TypeManager;
}

export class NestedProperties {
  /** What is in force: "hide" also when fields were asked for and the registry is not usable. */
  private active: NestedMode = "off";
  private original?: TypeManager["getTypeInfo"];
  private wrapper?: TypeManager["getTypeInfo"];
  /** Switched off when the patch is taken off while another plugin's wrapper sits on top of it: then it only passes through. */
  private gate?: { live: boolean };
  private patched?: TypeManager;
  /** Open rows: the shape of the value each was drawn from, and how to draw it again. */
  private readonly rows = new WeakMap<HTMLElement, { shape: string; redraw(value: unknown): void }>();
  /** Rows the user opened, by note and key, so a redraw after a save keeps them open. */
  private readonly opened = new Set<string>();
  private reserved = false;

  constructor(private readonly plugin: Plugin, private readonly host: NestedHost) {}

  /** The mode in force, for the settings tab to say when fields are not available. */
  get inForce(): NestedMode {
    return this.active;
  }

  /** Put the setting into force; safe to call again whenever it changes. */
  apply(): void {
    const want = this.host.mode();
    this.remove();
    if (want === "fields" && this.install()) this.active = "fields";
    else if (want !== "off") this.active = "hide";
    else this.active = "off";
    document.body.toggleClass(HIDE_CLASS, this.active === "hide");
    this.host.manager.debug("nested-properties", { asked: want, active: this.active });
    this.refresh();
    this.decorate();
  }

  dispose(): void {
    this.remove();
    this.active = "off";
    document.body.removeClass(HIDE_CLASS);
    this.refresh();
    this.decorate();
  }

  private install(): boolean {
    const manager = typeManager(this.host.app);
    if (!manager) return false;
    try {
      const widget = this.widget(manager);
      manager.registeredTypeWidgets[NESTED_WIDGET] = widget;
      // Read as a plain function: it is called with the registry as `this` below, and put back as it was.
      const original: TypeManager["getTypeInfo"] = Reflect.get(manager, "getTypeInfo");
      this.original = original;
      this.patched = manager;
      // Only a value Obsidian itself cannot show changes hands: anything it
      // infers a type for is left exactly as it was.
      const gate = { live: true };
      const wrapper = function (this: TypeManager, key: string, value: unknown): TypeInfo {
        const info = original.call(this, key, value);
        return gate.live && isNestedValue(value) && info?.inferred?.type === "unknown" ? { expected: widget, inferred: widget } : info;
      };
      manager.getTypeInfo = wrapper;
      this.wrapper = wrapper;
      this.gate = gate;
      this.reserve();
      return true;
    } catch (err) {
      this.host.manager.debug("nested-properties-error", { where: "install", message: (err as Error).message });
      this.remove();
      return false;
    }
  }

  /**
   * Obsidian 1.16 lets a plugin reserve a property name for its type, so the
   * type menu cannot set `temporal` to text. Earlier versions have no such
   * call, and the patch above already covers what they show.
   */
  private reserve(): void {
    const register = (this.plugin as unknown as { registerPropertyType?: (name: string, type: string) => void }).registerPropertyType;
    if (this.reserved || typeof register !== "function") return;
    try {
      for (const key of NESTED_KEYS) register.call(this.plugin, key, NESTED_WIDGET);
      this.reserved = true;
    } catch (err) {
      this.host.manager.debug("nested-properties-error", { where: "reserve", message: (err as Error).message });
    }
  }

  private remove(): void {
    const manager = this.patched;
    // Put the original back only where this wrapper is still the one in place: a patch another plugin laid over it stays.
    if (manager && this.original && Reflect.get(manager, "getTypeInfo") === this.wrapper) manager.getTypeInfo = this.original;
    if (this.gate) this.gate.live = false;
    this.gate = undefined;
    this.wrapper = undefined;
    if (manager && !this.reserved) delete manager.registeredTypeWidgets[NESTED_WIDGET];
    this.original = undefined;
    this.patched = undefined;
  }

  /** Ask open Properties panels to draw the nested rows again. */
  private refresh(): void {
    const manager = (this.host.app as unknown as { metadataTypeManager?: TypeManager }).metadataTypeManager;
    if (typeof manager?.trigger !== "function") return;
    const keys = new Set(NESTED_KEYS.map((k) => k.toLowerCase()));
    for (const a of this.host.manager.all()) for (const [k, v] of Object.entries(a.frontmatter ?? {})) if (isNestedValue(v)) keys.add(k.toLowerCase());
    try {
      for (const key of keys) manager.trigger("changed", key);
    } catch (err) {
      this.host.manager.debug("nested-properties-error", { where: "refresh", message: (err as Error).message });
    }
  }

  // --- the row -----------------------------------------------------------------------

  private widget(manager: TypeManager): PropertyWidget {
    return {
      type: NESTED_WIDGET,
      icon: "lucide-braces",
      name: () => "MIF structure",
      // A reserved name may hold anything in a note that is not MIF.
      validate: () => true,
      render: (el, value, ctx) => {
        if (!isNestedValue(value)) return this.plain(manager, el, value, ctx);
        // A reserved name outlives a change of the setting: then the row reads as Obsidian's own.
        if (this.active !== "fields") {
          el.createSpan({ cls: "metadata-property-value-item mod-unknown", text: JSON.stringify(value) });
          return { type: NESTED_WIDGET, focus: () => undefined };
        }
        try {
          this.draw(el, value, ctx);
        } catch (err) {
          this.host.manager.debug("nested-properties-error", { where: "render", key: ctx.key, message: (err as Error).message });
          el.empty();
          el.createSpan({ cls: "metadata-property-value-item mod-unknown", text: JSON.stringify(value) });
        }
        return { type: NESTED_WIDGET, focus: () => el.querySelector<HTMLElement>("summary")?.focus() };
      },
    };
  }

  /** A value Obsidian can show, under a reserved name: its own widget draws it. */
  private plain(manager: TypeManager, el: HTMLElement, value: unknown, ctx: RenderContext): Rendered {
    const widgets = manager.registeredTypeWidgets;
    const stock = Array.isArray(value) ? widgets.multitext : typeof value === "number" ? widgets.number : typeof value === "boolean" ? widgets.checkbox : widgets.text;
    return (stock ?? widgets.text!).render(el, value, ctx);
  }

  private draw(el: HTMLElement, value: unknown, ctx: RenderContext): void {
    const file = this.host.app.vault.getAbstractFileByPath(ctx.sourcePath);
    const analysis = file instanceof TFile ? this.host.manager.get(file.path) : undefined;
    const concept = file instanceof TFile && analysis?.isConcept && analysis.frontmatter ? { file, fm: analysis.frontmatter, diagnostics: analysis.diagnostics } : undefined;
    const openKey = `${ctx.sourcePath}\n${ctx.key}`;
    const details = el.createEl("details", { cls: "mif-nested" });
    details.dataset.mifKey = ctx.key;
    details.dataset.mifPath = ctx.sourcePath;
    details.createEl("summary", { cls: "mif-nested-summary", text: digest(value) });
    const body = details.createDiv({ cls: "mif-nested-body mif-view" });
    let drawn = false;
    const put = (current: unknown) => {
      body.empty();
      if (concept && ctx.key === "relationships") this.relationships(body, concept.file);
      else if (concept && NESTED_KEYS.includes(ctx.key)) this.form(body, concept.file, ctx.key, current, this.host.manager.get(concept.file.path)?.diagnostics ?? concept.diagnostics, () => put(this.host.manager.get(concept.file.path)?.frontmatter?.[ctx.key] ?? current));
      else tree(body, current);
      this.rows.set(details, { shape: shape(current), redraw: put });
    };
    const fill = () => {
      if (drawn) return;
      drawn = true;
      // The plugin's own reading of the note, when it has one: it is what the writer edits.
      put(concept && concept.fm[ctx.key] !== undefined ? concept.fm[ctx.key] : value);
    };
    details.addEventListener("toggle", () => {
      if (details.open) {
        this.opened.add(openKey);
        fill();
      } else this.opened.delete(openKey);
    });
    if (this.opened.has(openKey)) {
      details.open = true;
      fill();
    }
  }

  /** `refused` draws the fields again, with what the note still holds. */
  private form(body: HTMLElement, file: TFile, key: string, value: unknown, diagnostics: Diagnostic[], refused: () => void): void {
    const { manager } = this.host;
    const host: FieldFormHost = {
      commit: async (path, next) => {
        const ok = await manager.editField(file, path, next);
        if (ok) return;
        new Notice("MIF: the change was not saved.");
        refused();
      },
      ...(manager.fillsInFirst ? { add: (path, model, template) => new ListItemModal(this.host.app, model, template, (item) => manager.addItem(file, path, item)).open() } : {}),
    };
    renderField(host, body, topLevelModel(key), [key], value, diagnostics);
  }

  /** Relationships are read here and edited in the Related panel, which keeps the body's mirror in step. */
  private relationships(body: HTMLElement, file: TFile): void {
    const ctx = this.host.manager.indexFor(file.path);
    const edges = ctx?.index.outgoing.get(ctx.bundlePath) ?? [];
    const list = body.createEl("ul", { cls: "mif-nested-relationships" });
    for (const edge of edges) {
      const li = list.createEl("li");
      li.createSpan({ cls: "mif-muted", text: `${edge.type} ` });
      const path = ctx && edge.resolved !== undefined ? this.host.manager.toVaultPath(ctx.info.root, edge.resolved) : undefined;
      if (path) {
        const a = li.createEl("a", { cls: "internal-link", text: this.host.manager.titleAt(path) ?? edge.target, href: "#" });
        a.onclick = (e) => {
          e.preventDefault();
          void this.host.app.workspace.openLinkText(path, file.path);
        };
      } else li.createSpan({ text: edge.target });
    }
    const edit = body.createEl("a", { cls: "mif-muted", text: "Edit in the related panel", href: "#" });
    edit.onclick = (e) => {
      e.preventDefault();
      void this.host.revealView("mif-related");
    };
  }

  // --- hidden rows -------------------------------------------------------------------

  /**
   * With the rows hidden, each open note says how many MIF properties are
   * not shown and offers the panel that edits them.
   */
  decorate(): void {
    this.host.app.workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (!(view instanceof MarkdownView)) return;
      const containers = Array.from(view.containerEl.querySelectorAll<HTMLElement>(".metadata-container .metadata-content"));
      const fm = view.file ? this.host.manager.get(view.file.path) : undefined;
      // A row open while its value is edited is not drawn again, so its summary line is brought up to date here.
      for (const details of Array.from(view.containerEl.querySelectorAll<HTMLElement>("details.mif-nested[data-mif-key]"))) {
        const now = fm?.frontmatter?.[details.dataset.mifKey ?? ""];
        const summary = details.querySelector<HTMLElement>(":scope > summary");
        if (now !== undefined && summary && view.file?.path === details.dataset.mifPath) {
          const text = digest(now);
          if (summary.textContent !== text) summary.textContent = text;
          // An item added or removed moves every index after it: the fields are drawn again from the value as it now is.
          const row = this.rows.get(details);
          if (row && row.shape !== shape(now)) row.redraw(now);
        }
      }
      const hidden = this.active === "hide" && fm?.isConcept ? Object.entries(fm.frontmatter ?? {}).filter(([k, v]) => NESTED_KEYS.includes(k) && isNestedValue(v)).length : 0;
      for (const container of containers) {
        const old = container.querySelector(`:scope > .${POINTER_CLASS}`);
        if (!hidden) {
          old?.remove();
          continue;
        }
        const el = (old as HTMLElement | null) ?? container.createDiv({ cls: POINTER_CLASS });
        el.empty();
        el.createSpan({ text: `${hidden} MIF ${hidden === 1 ? "property is" : "properties are"} not shown here. ` });
        const a = el.createEl("a", { text: "Open MIF properties", href: "#" });
        a.onclick = (e) => {
          e.preventDefault();
          void this.host.revealView("mif-properties");
        };
      }
    });
  }
}

/** What a value is made of, without what its fields hold: it changes when a key or a list item comes or goes. */
function shape(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) => (v !== null && typeof v === "object" ? v : 0)) ?? "";
}

/** A value drawn as it is, for notes the plugin does not edit. */
function tree(parent: HTMLElement, value: unknown, depth = 0): void {
  if (Array.isArray(value)) {
    const ol = parent.createEl("ol", { cls: "mif-nested-tree" });
    for (const item of value) tree(ol.createEl("li"), item, depth + 1);
    return;
  }
  if (isObj(value) && depth < 6) {
    const dl = parent.createEl("dl", { cls: "mif-nested-tree" });
    for (const [k, v] of Object.entries(value)) {
      dl.createEl("dt", { text: k });
      tree(dl.createEl("dd"), v, depth + 1);
    }
    return;
  }
  parent.createSpan({ text: value === null || value === undefined ? "" : typeof value === "string" ? value : isObj(value) ? JSON.stringify(value) : scalarText(value) });
}
