// Form fields for MIF frontmatter, generated from a field model. The MIF
// Properties panel and the nested rows of Obsidian's own Properties panel
// draw the same fields; each says how a change is saved.

import { Modal, setIcon, type App } from "obsidian";

import { checkInput, dumpYaml, isoSeconds, modelFromValue, scalarText, vocabularyLabel, type Diagnostic, type FieldModel } from "./engine";

export type Path = Array<string | number>;

export interface FieldFormHost {
  /** Save a value at a frontmatter path; `undefined` removes it. */
  commit(path: Path, value: unknown): void | Promise<void>;
  /** Add an entry to a list, in place of saving an empty one at once. */
  add?(path: Path, model: FieldModel, template: unknown): void;
  /** Namespaces to suggest for the top-level `namespace` field. */
  namespaceSuggestions?(): string[];
  /** Extra controls for a field, drawn before its input. */
  decorate?(control: HTMLElement, model: FieldModel, path: Path): void;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const show = (v: unknown) => (v === undefined || v === null ? "" : typeof v === "string" ? v : scalarText(v));
const yamlOf = (v: unknown) => (v === undefined || v === null || (isObj(v) && !Object.keys(v).length) ? "" : dumpYaml(v).trimEnd());

export function renderField(host: FieldFormHost, parent: HTMLElement, model: FieldModel, path: Path, value: unknown, diagnostics: Diagnostic[]): void {
  const row = parent.createDiv({ cls: `mif-field mif-kind-${model.kind}` });
  const label = row.createDiv({ cls: "mif-field-label", text: model.label + (model.required ? " *" : "") });
  if (model.description) label.setAttr("title", model.description);
  const control = row.createDiv({ cls: "mif-field-control" });
  const error = row.createDiv({ cls: "mif-field-error" });
  const here = diagnostics.filter((d) => d.path.length && d.path.join(".") === path.join("."));
  for (const d of here) row.createDiv({ cls: `mif-field-diag mif-${d.severity}-text`, text: d.message });

  const commitInput = (input: string) => {
    const checked = checkInput(model, input);
    if (checked.error) {
      error.setText(checked.error);
      return;
    }
    error.setText("");
    void host.commit(path, checked.remove ? undefined : checked.value);
  };

  switch (model.kind) {
    case "enum": {
      const sel = control.createEl("select", { cls: "dropdown" });
      sel.createEl("option", { value: "", text: model.required ? "—" : "(none)" });
      for (const v of model.enum ?? []) sel.createEl("option", { value: v, text: vocabularyLabel(model.key, v) ?? v });
      sel.value = show(value);
      sel.onchange = () => commitInput(sel.value);
      break;
    }
    case "boolean": {
      const box = control.createEl("input", { type: "checkbox" });
      box.checked = value === true;
      box.onchange = () => void host.commit(path, box.checked);
      break;
    }
    case "textarea":
    case "strings":
    case "map":
    case "raw": {
      host.decorate?.(control, model, path);
      const ta = control.createEl("textarea", { cls: "mif-textarea" });
      ta.value = model.kind === "strings" ? (Array.isArray(value) ? value.join("\n") : "") : model.kind === "textarea" ? show(value) : yamlOf(value);
      ta.rows = Math.min(8, Math.max(2, ta.value.split("\n").length));
      if (model.kind === "strings") ta.placeholder = "One per line";
      if (model.kind === "map" || model.kind === "raw") ta.placeholder = "YAML";
      ta.onchange = () => commitInput(ta.value);
      break;
    }
    case "object": {
      const obj = isObj(value) ? value : {};
      const box = control.createDiv({ cls: "mif-object" });
      for (const child of model.children ?? []) renderField(host, box, child, [...path, child.key], obj[child.key], diagnostics);
      if (model.open) {
        // Keys the schema does not list: a plain value gets a field of its
        // own, read from the value; the rest are edited together as YAML.
        const known = new Set((model.children ?? []).map((c) => c.key));
        const extra: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(obj)) {
          if (known.has(k) || k === "@type") continue;
          const read = modelFromValue(k, v);
          if (read.kind === "raw") extra[k] = v;
          else renderField(host, box, read, [...path, k], v, diagnostics);
        }
        const extraModel: FieldModel = { key: "other", label: "Other keys", kind: "map", description: "Extra keys this object allows (YAML)." };
        renderExtra(host, box, extraModel, path, obj, extra);
      }
      break;
    }
    case "array": {
      const list = Array.isArray(value) ? value : [];
      const box = control.createDiv({ cls: "mif-array" });
      list.forEach((item, i) => {
        const itemBox = box.createDiv({ cls: "mif-array-item" });
        const head = itemBox.createDiv({ cls: "mif-array-head" });
        head.createSpan({ cls: "mif-muted", text: `#${i + 1}` });
        const remove = head.createEl("button", { cls: "clickable-icon", attr: { "aria-label": "Remove" } });
        setIcon(remove, "trash-2");
        remove.onclick = () => void host.commit([...path, i], undefined);
        renderField(host, itemBox, { ...model.item!, label: "" }, [...path, i], item, diagnostics);
      });
      const add = box.createEl("button", { text: `Add ${model.label.replace(/s$/, "").toLowerCase()}` });
      add.onclick = () => {
        const template: unknown = structuredClone(model.template ?? "");
        if (host.add) host.add(path, model, template);
        else void host.commit([...path, list.length], template);
      };
      break;
    }
    default: {
      const input = control.createEl("input", { type: model.kind === "number" || model.kind === "integer" ? "number" : "text" });
      if (model.kind === "number") input.step = "any";
      input.value = show(value);
      if (model.kind === "datetime") input.placeholder = "2026-01-15T10:30:00Z";
      if (model.kind === "date") input.placeholder = "YYYY-MM-DD";
      if (model.kind === "duration") input.placeholder = "P90D";
      const suggestions = path.length === 1 && path[0] === "namespace" ? (host.namespaceSuggestions?.() ?? []) : model.suggestions;
      if (suggestions?.length) {
        const id = `mif-dl-${path.join("-")}`;
        const dl = control.createEl("datalist", { attr: { id } });
        for (const s of suggestions) dl.createEl("option", { value: s });
        input.setAttr("list", id);
      }
      input.onchange = () => commitInput(input.value);
      input.onkeydown = (e) => {
        if (e.key === "Enter") input.blur();
      };
      if (model.kind === "datetime" || model.kind === "date") {
        const now = control.createEl("button", { text: model.kind === "date" ? "Today" : "Now", cls: "mif-now" });
        now.onclick = () => {
          const stamp = isoSeconds(new Date());
          commitInput(model.kind === "date" ? stamp.slice(0, 10) : stamp);
        };
      }
    }
  }
}

/** `value` with `next` at `path`; `undefined` removes what is there. */
function withValue(value: unknown, path: Path, next: unknown): unknown {
  const [key, ...rest] = path;
  if (key === undefined) return next;
  const inner = withValue((value as Record<string | number, unknown> | undefined)?.[key], rest, next);
  if (typeof key === "number") {
    const list = Array.isArray(value) ? [...(value as unknown[])] : [];
    if (inner === undefined) list.splice(key, 1);
    else list[key] = inner;
    return list;
  }
  const out = { ...(isObj(value) ? value : {}) };
  if (inner === undefined) delete out[key];
  else out[key] = inner;
  return out;
}

/** Fill in a new list entry, and save it as a whole. The dialog stays open if it is not saved. */
export class ListItemModal extends Modal {
  constructor(app: App, private readonly model: FieldModel, private item: unknown, private readonly onSave: (item: unknown) => Promise<boolean>) {
    super(app);
  }

  override onOpen() {
    this.setTitle(`Add ${this.model.label.replace(/s$/, "").toLowerCase()}`);
    const form = this.contentEl.createDiv({ cls: "mif-view" });
    const draw = () => {
      form.empty();
      const host: FieldFormHost = {
        commit: (path, value) => {
          this.item = withValue(this.item, path, value);
          // A list has gained or lost an entry; other fields show what was typed already.
          if (Array.isArray(value) || value === undefined || typeof path[path.length - 1] === "number") draw();
        },
      };
      renderField(host, form, { ...this.model.item!, label: "" }, [], this.item, []);
    };
    draw();
    const save = this.contentEl.createEl("button", { text: "Save", cls: "mod-cta" });
    save.onclick = async () => {
      save.disabled = true;
      try {
        if (await this.onSave(this.item)) this.close();
      } finally {
        save.disabled = false;
      }
    };
  }

  override onClose() {
    this.contentEl.empty();
  }
}

/** Extra keys of an open object, edited as YAML and merged back. */
function renderExtra(host: FieldFormHost, parent: HTMLElement, model: FieldModel, path: Path, obj: Record<string, unknown>, extra: Record<string, unknown>): void {
  const row = parent.createDiv({ cls: "mif-field mif-kind-map" });
  row.createDiv({ cls: "mif-field-label", text: model.label }).setAttr("title", model.description ?? "");
  const ta = row.createDiv({ cls: "mif-field-control" }).createEl("textarea", { cls: "mif-textarea" });
  const error = row.createDiv({ cls: "mif-field-error" });
  ta.value = yamlOf(extra);
  ta.rows = Math.min(6, Math.max(2, ta.value.split("\n").length));
  ta.placeholder = "key: value";
  ta.onchange = () => {
    const checked = checkInput(model, ta.value);
    if (checked.error) {
      error.setText(checked.error);
      return;
    }
    const next: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) if (!(k in extra)) next[k] = v;
    Object.assign(next, (checked.value as Record<string, unknown>) ?? {});
    void host.commit(path, next);
  };
}
