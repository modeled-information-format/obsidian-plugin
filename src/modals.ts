// Dialogs for creating a concept and promoting a note to one.

import { FuzzySuggestModal, Modal, Notice, Setting, type App } from "obsidian";

import { attributeDefinition, BASE_TYPES, loadYaml, valueProblem, type BaseType, type ComposedType } from "./engine";

export interface NewConceptInput {
  type: BaseType;
  title: string;
  namespace: string;
  folder: string;
  ontology?: string;
  entityType?: string;
  /** The attributes that the entity type requires, as far as they were filled in. */
  attributes?: Record<string, unknown>;
}

/** An attribute the entity type requires, and whether its definition allows a value. */
export interface RequiredAttribute {
  name: string;
  allows: (value: unknown) => boolean;
}

/** The attributes that an entity type requires, but for its name, which the title gives; a trait may be what defines one. */
export function requiredAttributes(type: ComposedType | undefined): RequiredAttribute[] {
  const stated: unknown = type?.type.schema?.required;
  const names = Array.isArray(stated) ? stated.filter((name): name is string => typeof name === "string" && name !== "name" && name !== "entity_type") : [];
  return names.map((name) => {
    const definition = attributeDefinition(type!, name);
    return { name, allows: (value) => !definition || !valueProblem(definition, value) };
  });
}

/** What someone typed for an attribute, as its value: YAML, unless this is no YAML or only the text itself is allowed. */
export function attributeValue(typed: string, allows: (value: unknown) => boolean): unknown {
  const value = typed.trim();
  const read = yamlValue(value);
  return !allows(read) && allows(value) ? value : read;
}

function yamlValue(value: string): unknown {
  try {
    // A comment or `~` has no value in YAML; what was typed is kept then.
    const read = loadYaml(value);
    return (read === null || read === undefined) && value !== "null" ? value : read;
  } catch {
    return value;
  }
}

/** What the dialog can suggest from loaded ontologies. */
export interface OntologyHints {
  ontologies: string[];
  namespaces(ontology: string | undefined, type: BaseType): string[];
  entityTypes(ontology: string, type: BaseType): string[];
  required(ontology: string, entityType: string): RequiredAttribute[];
}

const TYPE_HELP: Record<BaseType, string> = {
  semantic: "Semantic — facts, decisions, concepts",
  episodic: "Episodic — events, incidents, records",
  procedural: "Procedural — runbooks, how-tos",
};

export class NewConceptModal extends Modal {
  private input: NewConceptInput;
  /** Recomputes namespace and entity-type suggestions (type or ontology changed). */
  private refreshHints?: () => void;

  constructor(
    app: App,
    private readonly root: string,
    /** Whether the concept was created; the dialog stays open if not. */
    private readonly onSubmit: (input: NewConceptInput) => Promise<boolean>,
    private readonly hints?: OntologyHints,
    /** Existing concepts that look like the typed title, for the duplicate warning. */
    private readonly similar?: (title: string) => Promise<Array<{ title: string; path?: string; cosine: number }>>,
    /** The type the dialog starts at. */
    private readonly preset?: { type: BaseType; ontology: string; entityType: string },
  ) {
    super(app);
    const type = preset?.type ?? "semantic";
    this.input = { type, title: "", namespace: "", folder: this.defaultFolder(type), ontology: preset?.ontology };
  }

  private defaultFolder(type: BaseType) {
    return this.root ? `${this.root}/${type}` : type;
  }

  override onOpen() {
    this.setTitle("New MIF concept");
    let folderText: { setValue(v: string): unknown } | undefined;
    new Setting(this.contentEl).setName("Type").addDropdown((d) => {
      for (const t of BASE_TYPES) d.addOption(t, TYPE_HELP[t]);
      d.setValue(this.input.type).onChange((v) => {
        const wasDefault = this.input.folder === this.defaultFolder(this.input.type);
        this.input.type = v as BaseType;
        this.refreshHints?.();
        if (wasDefault) {
          this.input.folder = this.defaultFolder(this.input.type);
          folderText?.setValue(this.input.folder);
        }
      });
    });
    let dupTimer = 0;
    let dupEl: HTMLElement | undefined;
    const checkDuplicates = () => {
      window.clearTimeout(dupTimer);
      if (!this.similar) return;
      const similar = this.similar;
      const check = async () => {
        const title = this.input.title;
        const found = title.length >= 4 ? await similar(title).catch(() => []) : [];
        // The answer to an earlier keystroke is stale.
        if (title !== this.input.title || !dupEl) return;
        dupEl.empty();
        if (!found.length) return;
        dupEl.createEl("p", { cls: "mif-warning-text", text: "Similar concepts already exist:" });
        for (const f of found) dupEl.createEl("p", { cls: "mif-muted", text: `${f.cosine.toFixed(2)}  ${f.title}${f.path ? ` — ${f.path}` : ""}` });
      };
      dupTimer = window.setTimeout(() => void check(), 600);
    };
    new Setting(this.contentEl).setName("Title").addText((t) => {
      t.setPlaceholder("API rate limit policy").onChange((v) => {
        this.input.title = v.trim();
        checkDuplicates();
      });
      window.setTimeout(() => t.inputEl.focus(), 0);
      t.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") void this.submit();
      });
    });
    dupEl = this.contentEl.createDiv({ cls: "mif-duplicates" });
    // Suggestions come from a <datalist> refreshed when type or ontology changes.
    const nsList = this.contentEl.createEl("datalist", { attr: { id: "mif-ns-suggestions" } });
    let attributesEl: HTMLElement | undefined;
    const chooseType = (entityType: string | undefined) => {
      this.input.entityType = entityType;
      const attributes: Record<string, unknown> = {};
      this.input.attributes = attributes;
      if (!attributesEl) return;
      attributesEl.empty();
      for (const { name, allows } of entityType && this.input.ontology ? (this.hints?.required(this.input.ontology, entityType) ?? []) : []) {
        new Setting(attributesEl).setName(name).setDesc(`${entityType} requires it.`).addText((t) =>
          t.onChange((v) => {
            if (v.trim()) attributes[name] = attributeValue(v, allows);
            else delete attributes[name];
          }),
        );
      }
    };
    let typeSelect: { selectEl: HTMLSelectElement; setValue(v: string): unknown } | undefined;
    const refresh = () => {
      nsList.empty();
      for (const n of this.hints?.namespaces(this.input.ontology, this.input.type) ?? []) nsList.createEl("option", { value: n });
      if (typeSelect) {
        const sel = typeSelect.selectEl;
        sel.empty();
        sel.createEl("option", { value: "", text: "None" });
        for (const t of this.input.ontology ? (this.hints?.entityTypes(this.input.ontology, this.input.type) ?? []) : []) sel.createEl("option", { value: t, text: t });
        chooseType(undefined);
      }
    };
    if (this.hints?.ontologies.length) {
      new Setting(this.contentEl)
        .setName("Ontology")
        .setDesc("Optional. Declares the ontology this concept follows.")
        .addDropdown((d) => {
          d.addOption("", "None");
          for (const o of this.hints!.ontologies) d.addOption(o, o);
          if (this.input.ontology) d.setValue(this.input.ontology);
          d.onChange((v) => {
            this.input.ontology = v || undefined;
            refresh();
          });
        });
      new Setting(this.contentEl)
        .setName("Entity type")
        .setDesc("Optional. Types this concept as one of the ontology's entity types.")
        .addDropdown((d) => {
          typeSelect = d;
          d.onChange((v) => chooseType(v || undefined));
        });
      attributesEl = this.contentEl.createDiv({ cls: "mif-required-attributes" });
    }
    new Setting(this.contentEl)
      .setName("Namespace")
      .setDesc("Optional. Setting one also adds modified and temporal, giving a level 2 concept.")
      .addText((t) => {
        t.setPlaceholder("_semantic/policies").onChange((v) => (this.input.namespace = v.trim()));
        t.inputEl.setAttr("list", "mif-ns-suggestions");
      });
    this.refreshHints = refresh;
    refresh();
    if (this.preset && typeSelect) {
      chooseType(this.preset.entityType);
      (typeSelect as { setValue(v: string): unknown }).setValue(this.preset.entityType);
    }
    new Setting(this.contentEl).setName("Folder").addText((t) => {
      folderText = t;
      t.setValue(this.input.folder).onChange((v) => (this.input.folder = v.trim().replace(/^\/+|\/+$/g, "")));
    });
    new Setting(this.contentEl).addButton((b) => b.setButtonText("Create").setCta().onClick(() => void this.submit()));
  }

  private async submit() {
    if (!this.input.title) {
      new Notice("Give the concept a title.");
      return;
    }
    if (await this.onSubmit(this.input)) this.close();
  }

  override onClose() {
    this.contentEl.empty();
  }
}

export class ConvertModal extends Modal {
  private type: BaseType = "semantic";

  constructor(app: App, private readonly name: string, private readonly onSubmit: (type: BaseType) => Promise<boolean>) {
    super(app);
  }

  override onOpen() {
    this.setTitle("Convert to MIF concept");
    this.contentEl.createEl("p", {
      text: `Adds id, type, and created to "${this.name}". Existing properties and the note's text are not changed.`,
    });
    new Setting(this.contentEl).setName("Type").addDropdown((d) => {
      for (const t of BASE_TYPES) d.addOption(t, TYPE_HELP[t]);
      d.setValue(this.type).onChange((v) => (this.type = v as BaseType));
    });
    new Setting(this.contentEl).addButton((b) =>
      b.setButtonText("Convert").setCta().onClick(async () => {
        if (await this.onSubmit(this.type)) this.close();
      }),
    );
  }

  override onClose() {
    this.contentEl.empty();
  }
}

/** File-name slug for a title: lowercase words joined by hyphens. */
export { slugify } from "./engine";

/** A yes / no confirmation with an explanation. */
export class ConfirmModal extends Modal {
  private typed = "";

  /** With `count`, the user must type that number before the action can be taken. */
  constructor(app: App, private readonly title: string, private readonly lines: string[], private readonly action: string, private readonly onConfirm: () => Promise<void>, private readonly count?: number) {
    super(app);
  }
  private ready(): boolean {
    return this.count === undefined || this.typed.trim().replace(/,/g, "") === String(this.count);
  }
  override onOpen() {
    this.setTitle(this.title);
    for (const line of this.lines) this.contentEl.createEl("p", { text: line });
    let input: HTMLInputElement | undefined;
    if (this.count !== undefined) {
      const label = this.contentEl.createEl("label", { text: `Type ${this.count} to go ahead: ` });
      input = label.createEl("input", { type: "text", attr: { inputmode: "numeric" } });
      input.addEventListener("input", () => (this.typed = input!.value));
    }
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) => {
        b.setDisabled(!this.ready());
        input?.addEventListener("input", () => {
          b.setDisabled(!this.ready());
        });
        b.setButtonText(this.action).setCta().onClick(() => {
          if (!this.ready()) return;
          b.setDisabled(true);
          void this.onConfirm().then(() => this.close());
        });
      });
  }
  override onClose() {
    this.contentEl.empty();
  }
}

/** Choose one of the vault's bundles, for an action that cannot tell which is meant. */
export class BundlePicker extends FuzzySuggestModal<string> {
  constructor(app: App, private readonly roots: string[], placeholder: string, private readonly onPick: (root: string) => void) {
    super(app);
    this.setPlaceholder(placeholder);
  }
  override getItems(): string[] {
    return this.roots;
  }
  override getItemText(root: string): string {
    return root || "(vault root)";
  }
  override onChooseItem(root: string): void {
    this.onPick(root);
  }
}

/** A read-only report: a title, lines of text, and Close. */
export class ReportModal extends Modal {
  constructor(app: App, private readonly title: string, private readonly lines: string[]) {
    super(app);
  }
  override onOpen() {
    this.setTitle(this.title);
    for (const line of this.lines) this.contentEl.createEl("p", { text: line });
    new Setting(this.contentEl).addButton((b) => b.setButtonText("Close").setCta().onClick(() => this.close()));
  }
  override onClose() {
    this.contentEl.empty();
  }
}

/** Ask for a title (pre-filled), then run `onSubmit` with it; the dialog stays open if that returns false. */
export class TitleModal extends Modal {
  private value: string;
  constructor(app: App, private readonly heading: string, private readonly description: string, initial: string, private readonly action: string, private readonly onSubmit: (title: string) => Promise<boolean>) {
    super(app);
    this.value = initial;
  }
  override onOpen() {
    this.setTitle(this.heading);
    this.contentEl.createEl("p", { text: this.description });
    let busy = false;
    const submit = async () => {
      if (busy) return;
      const title = this.value.trim();
      if (!title) {
        new Notice("MIF: enter a title.");
        return;
      }
      busy = true;
      try {
        if (await this.onSubmit(title)) this.close();
      } finally {
        busy = false;
      }
    };
    new Setting(this.contentEl).setName("Title").addText((t) => {
      t.setValue(this.value).onChange((v) => (this.value = v));
      t.inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") void submit();
      });
      window.setTimeout(() => t.inputEl.select(), 0);
    });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) => b.setButtonText(this.action).setCta().onClick(() => void submit()));
  }
  override onClose() {
    this.contentEl.empty();
  }
}
