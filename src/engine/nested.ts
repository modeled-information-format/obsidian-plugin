// Nested frontmatter and Obsidian's own tools. MIF keeps temporal,
// provenance, entity, citations and relationships in nested objects, which
// Obsidian's Properties panel, property search and Bases property picker do
// not reach. This module names every nested value (from mif.schema.json, the
// bundle's ontologies and the notes themselves) and turns the names into
// Bases formulas and filters. Nothing here changes a note.

import { SECTIONS, topLevelModel, type FieldModel } from "./form";
import type { PropertySchema } from "./ontology";
import { dumpYaml, loadYaml } from "./yaml11";

export type LeafKind = "text" | "number" | "boolean" | "datetime" | "date" | "list";

export interface NestedField {
  /** Name of the formula in a base: `formula.<id>`. */
  id: string;
  label: string;
  /** Frontmatter path; "*" stands for every item of a list. */
  path: string[];
  kind: LeafKind;
  /** The values the schema allows, when it lists them. */
  enum?: string[];
  /** A count of a list's items, not a value in the note. */
  count?: boolean;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const SCALAR_KINDS: Partial<Record<FieldModel["kind"], LeafKind>> = {
  text: "text", textarea: "text", enum: "text", uri: "text", duration: "text",
  number: "number", integer: "number", boolean: "boolean", datetime: "datetime", date: "date", strings: "list",
};
/** How deep the schema is followed; deeper values stay reachable by typing a formula. */
const MAX_DEPTH = 4;

const words = (k: string) => k.replace(/^@/, "").replace(/[_-]+/g, " ").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().trim();
const snake = (path: string[]) => path.filter((p) => p !== "*").map((p) => words(p).replace(/\s+/g, "_")).join("_");
const capital = (s: string) => s.replace(/^./, (c) => c.toUpperCase());

/** Top-level frontmatter keys whose values are objects or lists of objects. */
export const NESTED_KEYS: readonly string[] = [...SECTIONS.flatMap((s) => s.keys), "relationships"].filter((k) => {
  const kind = topLevelModel(k).kind;
  return kind === "object" || kind === "array" || kind === "map" || k === "extensions";
});

/** True for a value Obsidian's Properties panel cannot show: an object, or a list holding one. */
export const isNestedValue = (v: unknown): boolean => isObj(v) || (Array.isArray(v) && v.some((x) => isObj(x) || Array.isArray(x)));

function walk(model: FieldModel, path: string[], out: NestedField[], inList: boolean): void {
  if (path.length > MAX_DEPTH + (inList ? 1 : 0)) return;
  const leaf = SCALAR_KINDS[model.kind];
  if (leaf) {
    if (path.length < 2) return; // top-level scalars are ordinary properties already
    out.push({ id: snake(path), label: "", path, kind: inList ? "list" : leaf, enum: model.enum });
    return;
  }
  if (model.kind === "object") for (const child of model.children ?? []) walk(child, [...path, child.key], out, inList);
  if (model.kind === "array" && !inList && model.item) {
    out.push({ id: `${snake(path)}_count`, label: "", path, kind: "number", count: true });
    if (model.item.kind === "object") for (const child of model.item.children ?? []) walk(child, [...path, "*", child.key], out, true);
    else if (SCALAR_KINDS[model.item.kind]) out.push({ id: snake(path), label: "", path, kind: "list", enum: model.item.enum });
  }
}

/** A label for each field: the last key when that is unique, else with what it belongs to. */
function label(fields: NestedField[]): NestedField[] {
  const last = (f: NestedField) => (f.count ? `${words(f.path[f.path.length - 1]!)} count` : words(f.path[f.path.length - 1]!));
  const seen = new Map<string, number>();
  for (const f of fields) seen.set(last(f), (seen.get(last(f)) ?? 0) + 1);
  return fields.map((f) => {
    const own = last(f);
    const parents = f.path.slice(0, -1).filter((p) => p !== "*");
    const unique = seen.get(own) === 1 && !f.count && !["id", "type", "name", "title", "value"].includes(own);
    const parent = parents.length ? words(parents[parents.length - 1]!) : "";
    return { ...f, label: capital(unique || !parent || own.startsWith(parent) ? own : `${parent} ${own}`) };
  });
}

/** An entity type's own attributes, as an ontology declares them. */
export interface EntityAttributes {
  fields: Record<string, PropertySchema>;
}

function kindOfSchema(s: PropertySchema): LeafKind | undefined {
  const t = Array.isArray(s.type) ? (s.type as unknown[]).find((x) => x !== "null") : s.type;
  if (t === "string") return s.format === "date-time" ? "datetime" : s.format === "date" ? "date" : "text";
  if (t === "number" || t === "integer") return "number";
  if (t === "boolean") return "boolean";
  if (t === "array") return "list";
  return undefined;
}

function kindOfValue(v: unknown): LeafKind | undefined {
  if (typeof v === "string") return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v) ? "datetime" : /^\d{4}-\d{2}-\d{2}$/.test(v) ? "date" : "text";
  if (typeof v === "number") return "number";
  if (typeof v === "boolean") return "boolean";
  if (Array.isArray(v) && v.every((x) => x === null || ["string", "number", "boolean"].includes(typeof x))) return "list";
  return undefined;
}

/**
 * Every nested value a base can show: those the MIF schema defines, the
 * attributes the bundle's entity types declare, and the keys the notes'
 * `entity` and `properties` blocks actually carry.
 */
export function nestedFields(opts: { entityTypes?: EntityAttributes[]; notes?: Array<Record<string, unknown>> } = {}): NestedField[] {
  const out: NestedField[] = [];
  for (const key of NESTED_KEYS) walk(topLevelModel(key), [key], out, false);
  const have = new Set(out.map((f) => f.id));
  const add = (path: string[], kind: LeafKind | undefined, values?: unknown) => {
    const id = snake(path);
    if (!kind || have.has(id)) return;
    have.add(id);
    out.push({ id, label: "", path, kind, enum: Array.isArray(values) ? values.map(String) : undefined });
  };
  for (const type of opts.entityTypes ?? []) for (const [k, s] of Object.entries(type.fields)) add(["entity", k], kindOfSchema(s), s.enum);
  // Keys the notes carry that no schema lists (an open `entity` block, a
  // provenance agent's "@id"), when more than one note has them: a map keyed
  // by something of the note's own would otherwise add a field for each key.
  const seen = new Map<string, { path: string[]; kind: LeafKind; notes: number }>();
  const notes = opts.notes ?? [];
  for (const fm of notes) {
    const here = new Map<string, { path: string[]; kind: LeafKind }>();
    const visit = (value: unknown, path: string[], inList: boolean) => {
      if (path.length > MAX_DEPTH + (inList ? 1 : 0)) return;
      if (isObj(value)) {
        for (const [k, v] of Object.entries(value)) if (k !== "@type") visit(v, [...path, k], inList);
      } else if (Array.isArray(value) && value.some(isObj)) {
        if (!inList) for (const item of value) visit(item, [...path, "*"], true);
      } else {
        const kind = kindOfValue(value);
        if (kind && path.length > 1) here.set(path.join("\u0000"), { path, kind: inList ? "list" : kind });
      }
    };
    for (const key of NESTED_KEYS) visit(fm[key], [key], false);
    for (const [k, v] of here) seen.set(k, { ...v, notes: (seen.get(k)?.notes ?? 0) + 1 });
  }
  for (const f of seen.values()) if (f.notes > 1 || notes.length === 1) add(f.path, f.kind);
  return label(out);
}

// --- Bases expressions -------------------------------------------------------------

const access = (seg: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(seg) ? `.${seg}` : `[${JSON.stringify(seg)}]`);
const chain = (root: string, path: string[]) => root + path.map(access).join("");

/** The path up to a list, and the path inside each of its items. */
function split(path: string[]): { list?: string[]; rest: string[] } {
  const star = path.indexOf("*");
  return star < 0 ? { rest: path } : { list: path.slice(0, star), rest: path.slice(star + 1) };
}

/** The plain Bases expression that reads a field, without type conversion. */
function raw(field: NestedField): string {
  const { list, rest } = split(field.path);
  if (!list) return chain("note", rest);
  const items = chain("note", list);
  return `if(${items}, list(${items}).map(${chain("value", rest)}).filter(value))`;
}

/** The Bases formula for a field: dates become dates, lists of objects become lists of one key. */
export function fieldExpression(field: NestedField): string {
  const e = raw(field);
  if (field.count) return `if(${e}, list(${e}).length, 0)`;
  if (field.kind === "datetime" || field.kind === "date") return `if(${e}, date(${e}))`;
  return e;
}

export type Operator = "is" | "contains" | "before" | "after" | "set" | "unset";

export interface Condition {
  field: NestedField;
  op: Operator;
  value?: string;
}

/** Operators that make sense for a field, in the order a picker offers them. */
export function operatorsFor(field: NestedField): Operator[] {
  if (field.kind === "boolean") return ["is", "set", "unset"];
  if (field.kind === "number" || field.kind === "datetime" || field.kind === "date") return ["is", "before", "after", "set", "unset"];
  return ["is", "contains", "set", "unset"];
}

export const OPERATOR_LABELS: Record<Operator, string> = { is: "is", contains: "contains", before: "is before", after: "is after", set: "has a value", unset: "has no value" };

const quote = (s: string) => JSON.stringify(s);

/** A Bases filter for one condition. It reads the note directly, so it needs no formula. */
export function conditionExpression(c: Condition): string {
  const { field } = c;
  const e = raw(field);
  const v = (c.value ?? "").trim();
  if (c.op === "set" || c.op === "unset") {
    const has = field.count || field.kind === "list" ? `if(${e}, list(${e}).length > 0, false)` : `if(${e}, true, false)`;
    return c.op === "set" ? has : `!${has}`;
  }
  if (field.count) {
    const n = `if(${e}, list(${e}).length, 0)`;
    return `${n} ${c.op === "before" ? "<" : c.op === "after" ? ">" : "=="} ${Number(v) || 0}`;
  }
  if (field.kind === "list") {
    return c.op === "contains"
      ? `if(${e}, list(${e}).filter(value.toString().lower().contains(${quote(v.toLowerCase())})).length > 0, false)`
      // As text, so a list of numbers answers the value typed.
      : `if(${e}, list(${e}).filter(value.toString() == ${quote(v)}).length > 0, false)`;
  }
  if (field.kind === "number") return `${e} ${c.op === "before" ? "<" : c.op === "after" ? ">" : "=="} ${Number(v) || 0}`;
  if (field.kind === "boolean") return `${e} == ${v === "true"}`;
  if (field.kind === "datetime" || field.kind === "date") {
    // The day as the note writes it: a date() here would move it to the local day.
    if (c.op === "is") return `if(${e}, ${e}.toString().slice(0, 10) == ${quote(v.slice(0, 10))}, false)`;
    return `if(${e}, date(${e}) ${c.op === "before" ? "<" : ">"} date(${quote(v)}), false)`;
  }
  return c.op === "contains" ? `if(${e}, ${e}.toString().lower().contains(${quote(v.toLowerCase())}), false)` : `${e} == ${quote(v)}`;
}

// --- reading nested values ---------------------------------------------------------

/**
 * The values at a path. A list on the way is followed into every item,
 * whether or not the path says "*", and keys match without regard to case,
 * which is how Obsidian matches property names.
 */
export function nestedValues(root: unknown, path: string[]): unknown[] {
  let at: unknown[] = [root];
  for (const seg of path) {
    const next: unknown[] = [];
    for (const v of at) {
      const items = Array.isArray(v) ? v : [v];
      for (const item of items) {
        if (seg === "*") next.push(item);
        else if (isObj(item)) {
          const key = Object.keys(item).find((k) => k === seg) ?? Object.keys(item).find((k) => k.toLowerCase() === seg.toLowerCase());
          if (key !== undefined) next.push(item[key]);
        }
      }
    }
    at = next;
  }
  return at.flatMap((v): unknown[] => (Array.isArray(v) ? (v as unknown[]) : [v])).filter((v) => v !== undefined && v !== null);
}

/** A value a Bases `if()` takes as present: false, 0 and empty text read as missing there, so they do here. */
const present = (v: unknown) => v !== false && v !== 0 && v !== "";

/** The moment a date or timestamp names, as Bases' date() reads it: a bare date is local midnight. */
function moment(s: string): number {
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.trim());
  return day ? new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3])).getTime() : Date.parse(s);
}

const text = (v: unknown) => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v));

/** Whether a note meets every condition: the same reading a base makes of them. */
export function matchConditions(fm: Record<string, unknown>, conditions: Condition[]): boolean {
  return conditions.every((c) => {
    const { field } = c;
    const values = nestedValues(fm, field.path);
    const v = (c.value ?? "").trim();
    if (c.op === "set") return values.some(present);
    if (c.op === "unset") return !values.some(present);
    if (field.count) {
      const n = values.length;
      return c.op === "before" ? n < (Number(v) || 0) : c.op === "after" ? n > (Number(v) || 0) : n === (Number(v) || 0);
    }
    return values.some((x) => {
      if (field.kind === "number") {
        const n = Number(x);
        return c.op === "before" ? n < Number(v) : c.op === "after" ? n > Number(v) : n === Number(v);
      }
      if (field.kind === "datetime" || field.kind === "date") {
        if (c.op === "is") return text(x).slice(0, 10) === v.slice(0, 10);
        const a = moment(text(x));
        const b = moment(v);
        return !Number.isNaN(a) && !Number.isNaN(b) && (c.op === "before" ? a < b : a > b);
      }
      if (field.kind === "boolean") return x === (v === "true");
      return c.op === "contains" ? text(x).toLowerCase().includes(v.toLowerCase()) : text(x) === v;
    });
  });
}

/** The distinct values notes hold for a field, most used first: suggestions for a picker. */
export function distinctValues(notes: Array<Record<string, unknown>>, field: NestedField, limit = 50): string[] {
  if (field.count) return [];
  const counts = new Map<string, number>();
  for (const fm of notes) for (const v of nestedValues(fm, field.path)) if (!isObj(v)) counts.set(text(v), (counts.get(text(v)) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit).map(([v]) => v);
}

// --- base files --------------------------------------------------------------------

/** The filter that keeps a base to MIF concepts: a concept has an id, a type and a created stamp. */
const CONCEPT_FILTER = ["note.id", "note.type", "note.created"];
/** Where the plugin looks for concepts: its bundle roots, less the folders it leaves alone. */
export interface BaseScope {
  roots: string[];
  excluded: string[];
  /** File names that are never concepts. */
  reserved?: string[];
}

/** Filters that keep a base to the folders the plugin reads, so it lists what the plugin counts. */
function scopeFilters(scope?: BaseScope): unknown[] {
  if (!scope) return [];
  const roots = scope.roots.filter(Boolean);
  const out: unknown[] = [];
  if (roots.length && !scope.roots.includes("")) out.push(roots.length === 1 ? `file.inFolder(${quote(roots[0]!)})` : { or: roots.map((r) => `file.inFolder(${quote(r)})`) });
  for (const f of scope.excluded.filter(Boolean)) out.push(`!file.inFolder(${quote(f)})`);
  for (const name of scope.reserved ?? []) out.push(`file.name != ${quote(name)}`);
  return out;
}

/** The view the plugin registers with Bases. */
const MIF_TABLE = "mif-table";

function parseBase(textOrNothing: string | undefined): Obj {
  if (!textOrNothing?.trim()) return {};
  const parsed = loadYaml(textOrNothing);
  if (!isObj(parsed)) throw new Error("The base file is not a YAML mapping.");
  return parsed;
}

/**
 * A base that carries a formula for every nested field. Given the text of an
 * existing base, its own filters, views and formulas are kept (so a change of
 * scope reaches a new base only): only the
 * formulas of these fields are written, and a display name where it has none.
 */
export function conceptsBase(existing: string | undefined, fields: NestedField[], scope?: BaseScope): string {
  const base = parseBase(existing);
  const formulas: Obj = isObj(base.formulas) ? { ...base.formulas } : {};
  const properties: Obj = isObj(base.properties) ? { ...base.properties } : {};
  for (const f of fields) {
    formulas[f.id] = fieldExpression(f);
    const key = `formula.${f.id}`;
    const current = properties[key];
    if (!isObj(current) || current.displayName === undefined) properties[key] = { ...(isObj(current) ? current : {}), displayName: f.label };
  }
  const pick = (id: string) => (fields.some((f) => f.id === id) ? [`formula.${id}`] : []);
  const out: Obj = {
    filters: base.filters ?? { and: [...CONCEPT_FILTER, ...scopeFilters(scope)] },
    formulas,
    properties,
    views: base.views ?? [
      {
        type: "table",
        name: "All concepts",
        order: ["file.name", "note.title", "note.type", ...pick("entity_entity_type"), ...pick("provenance_trust_level"), ...pick("temporal_valid_from"), ...pick("relationships_count")],
      },
      // The MIF table has its own entity type, validity and relationship columns.
      { type: MIF_TABLE, name: "MIF table", order: ["note.type"] },
    ],
  };
  for (const [k, v] of Object.entries(base)) if (!(k in out)) out[k] = v;
  return dumpYaml(out);
}

/** A base listing the concepts that meet every condition, with a column for each field asked about. */
export function searchBase(conditions: Condition[], name = "Results", scope?: BaseScope): string {
  const fields = [...new Map(conditions.map((c) => [c.field.id, c.field])).values()];
  const nested = fields.filter((f) => f.path.length > 1 || f.count);
  const column = (f: NestedField) => (f.path.length > 1 || f.count ? `formula.${f.id}` : `note.${f.path[0]}`);
  return dumpYaml({
    filters: { and: [...CONCEPT_FILTER, ...scopeFilters(scope), ...conditions.map(conditionExpression)] },
    formulas: Object.fromEntries(nested.map((f) => [f.id, fieldExpression(f)])),
    properties: Object.fromEntries(nested.map((f) => [`formula.${f.id}`, { displayName: f.label }])),
    views: [{ type: "table", name, order: ["file.name", "note.title", ...fields.map(column)] }],
  });
}

/** Top-level properties a search may also ask about, beside the nested ones. */
export const TOP_FIELDS: NestedField[] = [
  { id: "type", label: "Type", path: ["type"], kind: "text", enum: topLevelModel("type").enum },
  { id: "namespace", label: "Namespace", path: ["namespace"], kind: "text" },
  { id: "tags", label: "Tags", path: ["tags"], kind: "list" },
];

/** A sentence for a set of conditions, for a view's name and the modal's summary. */
export function describeConditions(conditions: Condition[]): string {
  return conditions.map((c) => `${c.field.label} ${OPERATOR_LABELS[c.op]}${c.op === "set" || c.op === "unset" ? "" : ` ${c.value ?? ""}`}`).join(", ");
}

// --- showing a nested value --------------------------------------------------------

/** One line saying what a nested value holds, for a collapsed row. */
export function digest(value: unknown): string {
  const short = (v: unknown) => {
    const s = text(v);
    return s.length > 40 ? `${s.slice(0, 39)}…` : s;
  };
  if (Array.isArray(value)) {
    const names = value.map((v: unknown): unknown => (isObj(v) ? (v.title ?? v.name ?? v.type ?? v["@id"]) : v)).filter((v) => v !== undefined && v !== null && !isObj(v));
    const shown = names.slice(0, 3).map(short).join(", ");
    return `${value.length} ${value.length === 1 ? "item" : "items"}${shown ? `: ${shown}${names.length > 3 ? ", …" : ""}` : ""}`;
  }
  if (!isObj(value)) return short(value);
  const scalars = Object.entries(value).filter(([k, v]) => k !== "@type" && v !== null && !isObj(v) && !Array.isArray(v));
  const rest = Object.keys(value).filter((k) => k !== "@type").length - Math.min(3, scalars.length);
  const shown = scalars.slice(0, 3).map(([k, v]) => `${words(k)} ${short(v)}`).join(" · ");
  return shown ? `${shown}${rest > 0 ? ` · +${rest}` : ""}` : `${Object.keys(value).length} keys`;
}

/** A field model read from a value, for keys no schema describes. */
export function modelFromValue(key: string, value: unknown, depth = 0): FieldModel {
  const base = { key, label: capital(words(key)) || key };
  if (typeof value === "number") return { ...base, kind: "number" };
  if (typeof value === "boolean") return { ...base, kind: "boolean" };
  if (typeof value === "string") return { ...base, kind: value.length > 120 || value.includes("\n") ? "textarea" : "text" };
  if (Array.isArray(value) && value.length > 0 && value.every((x) => typeof x === "string")) return { ...base, kind: "strings" };
  if (isObj(value) && depth < 2 && Object.keys(value).length > 0 && Object.values(value).every((v) => v === null || !isObj(v))) {
    return { ...base, kind: "object", open: false, children: Object.entries(value).filter(([k]) => k !== "@type").map(([k, v]) => modelFromValue(k, v, depth + 1)) };
  }
  return { ...base, kind: "raw" };
}
