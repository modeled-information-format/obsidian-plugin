// Ontologies (spec §4.3, §10.8): parsing, `extends` resolution, namespace
// trees, entity types, traits, and discovery patterns.
//
// Ported behaviour and its references (pinned by goldens in tests/golden):
//   resolveChain        mif-rs mif_ontology::resolve_chain (ontology-chains.json)
//   flattenNamespaces   ontologies repo scripts/validate-namespaces.py
//   visibleTypes,       MIF scripts/validate-ontologies.py
//   checkSubtypeOf      (visible_types, check_subtype_of)
// What an extends chain makes of several definitions of one name (§10.8.7) is
// in ./ontology-rules, and follows MIF scripts/_ontology_check.py.

import { scalarText } from "./convert";
import { loadYaml } from "./yaml11";
import { schemaProblem } from "./attribute-schema";
import { ONTOLOGY_SCHEMA_ID, validateAgainst } from "./validate";

export interface NamespaceInfo {
  type_hint?: string | null;
  description?: string | null;
  replaces?: string | null;
}

export interface PropertySchema {
  type?: string;
  [k: string]: unknown;
}

export interface TraitDef {
  description?: string;
  extends?: string[];
  fields?: Record<string, PropertySchema>;
  requires?: string[];
}

export interface EntityTypeDef {
  name: string;
  base: "semantic" | "episodic" | "procedural";
  description?: string;
  traits?: string[];
  subtype_of?: string[];
  schema?: { required?: string[]; properties?: Record<string, PropertySchema> };
  [k: string]: unknown;
}

export interface DiscoveryPattern {
  /** Regex over note text (unified content_pattern or legacy content_patterns[].pattern). */
  content?: string;
  /** Unified file_pattern (a glob) or legacy file_patterns[].pattern (a regex). */
  file?: { pattern: string; kind: "glob" | "regex" };
  namespaces: string[];
  entity?: string;
  context?: string;
}

/** A route through the graph that an ontology offers (§10.8.4): where it starts, and the types that it follows. */
export interface DiscoveryStrategy {
  name: string;
  start: string;
  follow: Array<{ type: string; direction: "outgoing" | "incoming" | "either" }>;
}

/** A relationship type an ontology declares (`relationships:` in its definition). */
export interface RelationshipDecl {
  description?: string;
  /** Entity types allowed at the source; empty or "*" admits any type (mif-base 2.0.0). */
  from: string[];
  /** Entity types allowed at the target; empty or "*" admits any type. */
  to: string[];
  symmetric?: boolean;
}

export interface OntologyDef {
  /** What is wrong with its file. */
  problems?: string[];
  id: string;
  version: string;
  description?: string;
  extends: string[];
  namespaceTree: Record<string, unknown>;
  entityTypes: EntityTypeDef[];
  traits: Record<string, TraitDef>;
  /** Relationship types by name, as written; absent on definitions built by hand. */
  relationships?: Record<string, RelationshipDecl>;
  /** The same as written: what an ontology states matters in an `extends` chain, and a default is no statement (§10.8.7). */
  statedRelationships?: Record<string, Record<string, unknown>>;
  discovery: { enabled: boolean; threshold: number; patterns: DiscoveryPattern[]; /** The routes as written (§10.8.4); absent on definitions built by hand. */ strategies?: DiscoveryStrategy[] };
  /** Where it was loaded from, for messages. */
  source: string;
  /** SHA-256 of the definition's text as loaded, hex; set by whoever read the file. */
  sha256?: string;
}

export type Corpus = Map<string, OntologyDef>;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]).filter((x): x is string => typeof x === "string");

/** validate-ontologies._entity_types: list, or a name-keyed map. */
function entityTypes(raw: unknown): EntityTypeDef[] {
  if (isObj(raw)) return Object.entries(raw).map(([name, v]) => ({ ...(isObj(v) ? v : {}), name }) as EntityTypeDef);
  if (Array.isArray(raw)) return raw.filter(isObj) as EntityTypeDef[];
  return [];
}

function relationshipDecls(raw: unknown): Record<string, RelationshipDecl> {
  const out: Record<string, RelationshipDecl> = {};
  if (!isObj(raw)) return out;
  for (const [name, v] of Object.entries(raw)) {
    const d = isObj(v) ? v : {};
    out[name] = {
      ...(typeof d.description === "string" ? { description: d.description } : {}),
      from: strings(d.from),
      to: strings(d.to),
      ...(typeof d.symmetric === "boolean" ? { symmetric: d.symmetric } : {}),
    };
  }
  return out;
}

function discovery(raw: unknown): OntologyDef["discovery"] {
  const d = isObj(raw) ? raw : {};
  const patterns: DiscoveryPattern[] = [];
  for (const p of Array.isArray(d.patterns) ? d.patterns.filter(isObj) : []) {
    patterns.push({
      content: typeof p.content_pattern === "string" ? p.content_pattern : undefined,
      file: typeof p.file_pattern === "string" ? { pattern: p.file_pattern, kind: "glob" } : undefined,
      namespaces: strings(p.suggest_namespace),
      entity: typeof p.suggest_entity === "string" ? p.suggest_entity : undefined,
    });
  }
  for (const p of Array.isArray(d.content_patterns) ? d.content_patterns.filter(isObj) : []) {
    if (typeof p.pattern !== "string") continue;
    patterns.push({
      content: p.pattern,
      namespaces: [...strings(p.namespace), ...strings(p.namespaces)],
      entity: typeof p.suggest_entity === "string" ? p.suggest_entity : undefined,
      context: typeof p.context === "string" ? p.context : undefined,
    });
  }
  for (const p of Array.isArray(d.file_patterns) ? d.file_patterns.filter(isObj) : []) {
    if (typeof p.pattern !== "string") continue;
    patterns.push({
      file: { pattern: p.pattern, kind: "regex" },
      namespaces: strings(p.namespaces),
      entity: typeof p.suggest_entity === "string" ? p.suggest_entity : undefined,
      context: typeof p.context === "string" ? p.context : undefined,
    });
  }
  return {
    enabled: d.enabled === true,
    threshold: typeof d.confidence_threshold === "number" ? d.confidence_threshold : 0.8,
    patterns,
    strategies: (Array.isArray(d.strategies) ? d.strategies.filter(isObj) : []).flatMap((s) => (typeof s.name === "string" && typeof s.start === "string" ? [{ name: s.name, start: s.start, follow: (Array.isArray(s.follow) ? s.follow : []).flatMap(followed) }] : [])),
  };
}

/** _ontology_check._followed: an entry of `follow` is a type, or a type with a direction; without one, it is followed either way. */
function followed(entry: unknown): DiscoveryStrategy["follow"] {
  if (typeof entry === "string") return [{ type: entry, direction: "either" }];
  if (!isObj(entry) || typeof entry.type !== "string") return [];
  return [{ type: entry.type, direction: entry.direction === "outgoing" || entry.direction === "incoming" ? entry.direction : "either" }];
}

/** _ontology_check._content_errors: what makes a definition unusable for a check although its form is right. */
function contentErrors(data: Record<string, unknown>): string[] {
  const types = entityTypes(data.entity_types);
  const names = types.map((t) => t.name);
  const errors = [...new Set(names.filter((n, i) => names.indexOf(n) !== i))].sort().map((n) => `the entity type '${n}' is there twice`);
  const schemas: Array<[string, unknown]> = types.map((t) => [`entity_types.${t.name}`, t.schema ?? {}]);
  for (const [name, t] of Object.entries(isObj(data.traits) ? data.traits : {})) {
    for (const [field, schema] of Object.entries(isObj(t) && isObj(t.fields) ? t.fields : {})) schemas.push([`traits.${name}.${field}`, schema]);
  }
  for (const [name, r] of Object.entries(isObj(data.relationships) ? data.relationships : {})) {
    for (const [key, schema] of Object.entries(isObj(r) && isObj(r.metadata) ? r.metadata : {})) schemas.push([`relationships.${name}.metadata.${key}`, schema]);
  }
  for (const [place, schema] of schemas) {
    const problem = schemaProblem(schema);
    if (problem) errors.push(`${place} is not a valid JSON Schema: ${problem}`);
  }
  return errors;
}

/** Parse and schema-check an ontology definition (YAML). */
export function parseOntology(text: string, source: string): { def?: OntologyDef; errors: string[] } {
  let data: unknown;
  try {
    data = loadYaml(text);
  } catch (err) {
    return { errors: [`${source}: invalid YAML: ${(err as Error).message}`] };
  }
  const errors = validateAgainst(ONTOLOGY_SCHEMA_ID, data).map((i) => `${source}${i.path === "/" ? "" : i.path}: ${i.message}`);
  if (!isObj(data) || !isObj(data.ontology) || typeof data.ontology.id !== "string") {
    return { errors: errors.length ? errors : [`${source}: missing ontology.id`] };
  }
  const o = data.ontology;
  // Only for a file whose form is right: the rest would repeat what is wrong with it.
  if (!errors.length) errors.push(...contentErrors(data).map((e) => `${source}: ${e}`));
  return {
    errors,
    def: {
      ...(errors.length ? { problems: errors } : {}),
      id: o.id as string,
      version: scalarText(o.version ?? ""),
      description: typeof o.description === "string" ? o.description : undefined,
      extends: strings(o.extends),
      namespaceTree: isObj(data.namespaces) ? data.namespaces : {},
      entityTypes: entityTypes(data.entity_types),
      traits: isObj(data.traits) ? (data.traits as Record<string, TraitDef>) : {},
      relationships: relationshipDecls(data.relationships),
      statedRelationships: isObj(data.relationships) ? Object.fromEntries(Object.entries(data.relationships).map(([name, v]) => [name, isObj(v) ? v : {}])) : {},
      discovery: discovery(data.discovery),
      source,
    },
  };
}

// --- extends ---------------------------------------------------------------------

export class OntologyError extends Error {
  override name = "OntologyError";
}

/**
 * mif_ontology::resolve_chain: depth-first over parents in declared order,
 * de-duplicated, base first and `id` last. Throws on a missing id or cycle
 * with the same messages as mif-rs.
 */
export function resolveChain(id: string, corpus: Corpus): OntologyDef[] {
  const chain: OntologyDef[] = [];
  const done = new Set<string>();
  const visiting = new Set<string>();
  const visit = (oid: string) => {
    if (done.has(oid)) return;
    if (visiting.has(oid)) throw new OntologyError(`ontology '${oid}' is part of an extends cycle`);
    const def = corpus.get(oid);
    if (!def) throw new OntologyError(`ontology '${oid}' not found in the supplied corpus`);
    visiting.add(oid);
    for (const parent of def.extends) visit(parent);
    visiting.delete(oid);
    done.add(oid);
    chain.push(def);
  };
  visit(id);
  return chain;
}

// --- namespaces ---------------------------------------------------------------------

/** validate-namespaces._flatten_namespaces */
export function flattenNamespaces(tree: unknown, prefix = ""): Map<string, NamespaceInfo> {
  const flat = new Map<string, NamespaceInfo>();
  if (!isObj(tree)) return flat;
  for (const [name, entry] of Object.entries(tree)) {
    if (!isObj(entry)) continue;
    const path = prefix ? `${prefix}/${name}` : name;
    flat.set(path, {
      type_hint: (entry.type_hint as string | undefined) ?? null,
      description: (entry.description as string | undefined) ?? null,
      replaces: (entry.replaces as string | undefined) ?? null,
    });
    if (isObj(entry.children)) for (const [k, v] of flattenNamespaces(entry.children, path)) flat.set(k, v);
  }
  return flat;
}

// --- entity types ---------------------------------------------------------------------

/** validate-ontologies.visible_types: own definitions win; later parents override earlier. */
export function visibleTypes(id: string, corpus: Corpus, seen = new Set<string>()): Map<string, EntityTypeDef & { ontology: string }> {
  const merged = new Map<string, EntityTypeDef & { ontology: string }>();
  const def = corpus.get(id);
  if (!def || seen.has(id)) return merged;
  seen.add(id);
  for (const parent of def.extends) for (const [k, v] of visibleTypes(parent, corpus, seen)) merged.set(k, v);
  for (const t of def.entityTypes) if (typeof t.name === "string" && t.name) merged.set(t.name, { ...t, ontology: id });
  return merged;
}

const requiredSet = (t: EntityTypeDef | undefined) => new Set(strings(t?.schema?.required));

/** validate-ontologies.check_subtype_of (messages without the leading "  - "). */
export function checkSubtypeOf(def: OntologyDef, visible: Map<string, EntityTypeDef>): string[] {
  const errors: string[] = [];
  const local = new Map(def.entityTypes.filter((t) => typeof t.name === "string" && t.name).map((t) => [t.name, t]));
  for (const [name, t] of local) {
    for (const p of strings(t.subtype_of)) {
      if (p === name) {
        errors.push(`entity_type '${name}': subtype_of cannot reference itself`);
        continue;
      }
      const parent = visible.get(p);
      if (!parent) {
        errors.push(`entity_type '${name}': subtype_of parent '${p}' is not a declared entity type in this ontology or any it extends`);
        continue;
      }
      const mine = requiredSet(t);
      const missing = [...requiredSet(parent)].filter((f) => !mine.has(f)).sort();
      if (missing.length) {
        errors.push(`entity_type '${name}': subtype_of '${p}' but its required set is missing parent field(s) [${missing.map((m) => `'${m}'`).join(", ")}] (a subtype must require at least the parent's)`);
      }
    }
  }
  // Cycles over local types only (as the reference).
  const graph = new Map([...local].map(([n, t]) => [n, strings(t.subtype_of).filter((p) => local.has(p) && p !== n)]));
  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  let cycle: string[] | undefined;
  const dfs = (n: string) => {
    if (cycle) return;
    state.set(n, 1);
    stack.push(n);
    for (const p of graph.get(n) ?? []) {
      if (state.get(p) === 1) {
        cycle = [...stack.slice(stack.indexOf(p)), p];
        return;
      }
      if (!state.get(p)) dfs(p);
      if (cycle) return;
    }
    stack.pop();
    state.set(n, 2);
  };
  for (const n of graph.keys()) if (!state.get(n) && !cycle) dfs(n);
  if (cycle) errors.push(`subtype_of cycle: ${cycle.join(" -> ")}`);
  return errors;
}

// --- traits (§10.8.6) ------------------------------------------------------------------

export interface ResolvedField {
  schema: PropertySchema;
  /** Trait (or "entity") that defines this field's effective definition. */
  origin: string;
}

export interface TraitConflict {
  field: string;
  definitions: Array<{ origin: string; schema: PropertySchema }>;
}

export interface ComposedType {
  type: EntityTypeDef & { ontology: string };
  /** The first definition of a field in conflict, for showing it; `conflicts` says that it does not hold. */
  fields: Map<string, ResolvedField>;
  /** MIF document fields the traits require (union over the trait closure). */
  requires: string[];
  conflicts: TraitConflict[];
  /** Traits named by the type (or by a trait's extends) that no ontology in the chain defines. */
  unresolved: string[];
  cycles: string[];
}

/** The traits of a chain; a trait read later replaces an earlier one of the same name, as a whole (§10.8.7). */
export function chainTraits(chain: OntologyDef[]): Map<string, TraitDef & { ontology: string }> {
  const traits = new Map<string, TraitDef & { ontology: string }>();
  for (const def of chain) for (const [name, t] of Object.entries(def.traits)) if (isObj(t)) traits.set(name, { ...t, ontology: def.id });
  return traits;
}

/** Whether two values are equal as in JSON Schema: the order of keys has no meaning, and 1 is neither `true` nor "1". */
export function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b) || a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => sameValue(v, b[i]));
  if (!isObj(a) || !isObj(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((k) => Object.prototype.hasOwnProperty.call(b, k) && sameValue(a[k], b[k]));
}

/** _ontology_check._checked: what a check reads of an attribute, which is not its matches to outside terms (§10.8.9). */
const checked = (definition: unknown): unknown => (isObj(definition) ? Object.fromEntries(Object.entries(definition).filter(([key]) => key !== "mappings")) : definition);

/** A field's definitions, by the trait that states each, with the traits whose definition it overrides. */
type FieldDefinitions = Map<string, { schema: PropertySchema; overrides: Set<string> }>;

function mergeDefinitions(into: Map<string, FieldDefinitions>, more: Map<string, FieldDefinitions>): void {
  for (const [field, definitions] of more) {
    const held = into.get(field) ?? new Map<string, { schema: PropertySchema; overrides: Set<string> }>();
    into.set(field, held);
    for (const [trait, d] of definitions) held.set(trait, { schema: d.schema, overrides: new Set([...d.overrides, ...(held.get(trait)?.overrides ?? [])]) });
  }
}

/**
 * Compose an entity type's fields from its traits per §10.8.6:
 *   - a trait's own field overrides the same field inherited via `extends`,
 *     also where another path reaches the overridden definition;
 *   - a field reached through a shared ancestor (diamond) is not a conflict;
 *   - the same field from independent traits is a conflict, unless the
 *     definitions are identical or the entity's schema defines the field;
 *   - entity `schema.properties` win over every trait.
 */
export function composeTraits(type: EntityTypeDef & { ontology: string }, traits: Map<string, TraitDef & { ontology: string }>): ComposedType {
  const unresolved = new Set<string>();
  const cycles = new Set<string>();
  const requires = new Set<string>();

  const fieldsOf = (name: string, stack: string[]): Map<string, FieldDefinitions> => {
    const out = new Map<string, FieldDefinitions>();
    if (stack.includes(name)) {
      cycles.add([...stack.slice(stack.indexOf(name)), name].join(" -> "));
      return out;
    }
    const t = traits.get(name);
    if (!t) {
      unresolved.add(name);
      return out;
    }
    for (const r of strings(t.requires)) requires.add(r);
    for (const parent of strings(t.extends)) mergeDefinitions(out, fieldsOf(parent, [...stack, name]));
    for (const [field, schema] of Object.entries(isObj(t.fields) ? t.fields : {})) {
      const below = out.get(field) ?? new Map<string, { schema: PropertySchema; overrides: Set<string> }>();
      const overrides = new Set([...below].flatMap(([trait, d]) => [trait, ...d.overrides]));
      out.set(field, new Map([[name, { schema, overrides }]]));
    }
    return out;
  };

  const found = new Map<string, FieldDefinitions>();
  for (const name of strings(type.traits)) mergeDefinitions(found, fieldsOf(name, []));
  const own = isObj(type.schema?.properties) ? type.schema.properties : {};
  const fields = new Map<string, ResolvedField>();
  const conflicts: TraitConflict[] = [];
  for (const [field, definitions] of found) {
    if (Object.prototype.hasOwnProperty.call(own, field)) continue; // the entity type wins (below)
    const overridden = new Set([...definitions.values()].flatMap((d) => [...d.overrides]));
    const left = [...definitions].filter(([trait]) => !overridden.has(trait)).map(([origin, d]) => ({ origin, schema: d.schema }));
    const first = left[0];
    // Nothing is left only where traits extend each other, which `cycles` says: any value is allowed.
    if (!first) fields.set(field, { schema: {}, origin: [...definitions.keys()][0]! });
    else {
      fields.set(field, first);
      if (left.some((d) => !sameValue(checked(d.schema), checked(first.schema)))) conflicts.push({ field, definitions: left });
    }
  }
  for (const [field, schema] of Object.entries(own)) fields.set(field, { schema, origin: "entity" });
  return { type, fields, requires: [...requires], conflicts, unresolved: [...unresolved], cycles: [...cycles] };
}

// --- discovery ----------------------------------------------------------------------------

export interface DiscoveryHit {
  ontology: string;
  entity?: string;
  namespaces: string[];
  context?: string;
  /** The matched text, or the path for file patterns. */
  match: string;
  /** How sure the match is, from 0 to 1. */
  confidence: number;
}

/** A pattern matches or it does not, and nothing in between is measured: a match is certain. */
const PATTERN_CONFIDENCE = 1;

/** Glob → RegExp (`**` any depth, `*` within a segment, `?` one character). */
export function globToRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      re += ".*";
      i++;
      if (glob[i + 1] === "/") i++;
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`, "i");
}

const compiled = new Map<string, RegExp | null>();
function regex(pattern: string): RegExp | null {
  if (!compiled.has(pattern)) {
    try {
      // Case-insensitive like mif-rh; invalid patterns are skipped, as there.
      compiled.set(pattern, new RegExp(pattern, "iu"));
    } catch {
      compiled.set(pattern, null);
    }
  }
  return compiled.get(pattern)!;
}

/**
 * Discovery hits for a note's text and path (§10.8.4, §10.8.7). `chain` ends
 * with the ontology the note uses. Its own `enabled` and
 * `confidence_threshold` hold for the patterns of the whole chain, and those
 * of an ontology it extends do not count. A pattern with the text of an
 * inherited one, for the same purpose, replaces it. Of two unrelated
 * ontologies with the same pattern, both give their suggestion: the
 * specification does not choose.
 */
export function discover(chain: OntologyDef[], text: string, path: string, opts: { filePatterns?: boolean } = {}): DiscoveryHit[] {
  const used = chain[chain.length - 1];
  if (!used?.discovery.enabled) return [];
  const byId = new Map(chain.map((d) => [d.id, d]));
  const extended = (def: OntologyDef, seen = new Set<string>()): Set<string> => {
    for (const parent of def.extends) {
      if (seen.has(parent)) continue;
      seen.add(parent);
      const p = byId.get(parent);
      if (p) extended(p, seen);
    }
    return seen;
  };
  const above = new Map(chain.map((d) => [d.id, extended(d)]));
  const contentKey = (p: DiscoveryPattern) => (p.content ? `content ${p.content}` : undefined);
  const fileKey = (p: DiscoveryPattern) => (p.file ? `file ${p.file.kind} ${p.file.pattern}` : undefined);
  const holders = new Map<string, string[]>();
  for (const def of chain) for (const p of def.discovery.patterns) for (const k of [contentKey(p), fileKey(p)]) if (k) holders.set(k, [...(holders.get(k) ?? []), def.id]);
  const replaced = (key: string, id: string) => holders.get(key)!.some((by) => by !== id && above.get(by)!.has(id));

  const hits: DiscoveryHit[] = [];
  for (const def of chain) {
    for (const p of def.discovery.patterns) {
      let match: string | undefined;
      if (p.content) {
        if (!replaced(contentKey(p)!, def.id)) match = regex(p.content)?.exec(text)?.[0];
      } else if (p.file && opts.filePatterns && !replaced(fileKey(p)!, def.id)) {
        // Off by default: file patterns target source files being edited, and
        // mif-rh (the only reference) ignores them.
        const re = p.file.kind === "glob" ? globToRegExp(p.file.pattern) : regex(p.file.pattern);
        match = re?.test(path) ? path : undefined;
      }
      if (match !== undefined) hits.push({ ontology: def.id, entity: p.entity, namespaces: p.namespaces, context: p.context, match, confidence: PATTERN_CONFIDENCE });
    }
  }
  return hits.filter((h) => h.confidence >= used.discovery.threshold);
}

// --- which ontologies a bundle loads -----------------------------------------------------

/** Why an ontology is loaded for a bundle. */
export type OntologyReason = "bundle-file" | "declared" | "default" | "extended" | "cached";

export interface LoadedOntology {
  id: string;
  version: string;
  /** "bundle": a file in the bundle's own .mif/ontologies. "cache": this device's download cache. */
  from: "bundle" | "cache";
  /** Every reason it is loaded, in the order of OntologyReason. With scope "all" a cached ontology needs none: it is "cached". */
  reasons: OntologyReason[];
}

export interface OntologySelection {
  scope: "all" | "vault";
  /** What the bundle works with: the definitions selected, a bundle file winning over a cached one of the same id. */
  corpus: Corpus;
  /** The same, as a report, sorted by id. */
  loaded: LoadedOntology[];
  /** Cached ontologies the scope left out of this bundle, sorted. Always empty with scope "all". */
  leftOut: string[];
  /** Ids that are declared, the default, or extended, and are neither a bundle file nor cached, sorted. */
  missing: string[];
}

export interface OntologySelectionInput {
  scope: "all" | "vault";
  /** Definitions from the bundle's own .mif/ontologies. Always loaded. */
  local: readonly OntologyDef[];
  /** This device's download cache. */
  cached: Corpus;
  /** Ontology ids the bundle's concepts declare (`ontology.id`). */
  declared: Iterable<string>;
  /** The ontology assumed for a concept that declares none. */
  defaultOntology?: string;
}

const REASON_ORDER: OntologyReason[] = ["bundle-file", "declared", "default", "extended", "cached"];

/**
 * The ontologies a bundle loads. With scope "all": every cached ontology,
 * overlaid with the bundle's own files. With scope "vault": the bundle's own
 * files, the ontologies its concepts declare, the default ontology, and
 * everything any of those extend, each taken from the bundle's files first
 * and the cache otherwise; no other cached ontology. An ontology a concept
 * declares is therefore loaded under either scope whenever it is available.
 */
export function selectOntologies(input: OntologySelectionInput): OntologySelection {
  const local = new Map(input.local.map((d) => [d.id, d]));
  const find = (id: string) => local.get(id) ?? input.cached.get(id);
  const declared = new Set([...input.declared].filter((id) => typeof id === "string" && id));
  const reasons = new Map<string, Set<OntologyReason>>();
  const missing = new Set<string>();
  const want = (id: string, reason: OntologyReason) => {
    if (!find(id)) return void missing.add(id);
    reasons.set(id, (reasons.get(id) ?? new Set()).add(reason));
  };
  for (const id of local.keys()) want(id, "bundle-file");
  for (const id of declared) want(id, "declared");
  if (input.defaultOntology) want(input.defaultOntology, "default");
  // Everything the wanted ones extend, at any depth; a cycle ends where it closes.
  const walked = new Set<string>();
  const queue = [...reasons.keys()];
  while (queue.length) {
    const id = queue.shift()!;
    if (walked.has(id)) continue;
    walked.add(id);
    for (const parent of find(id)?.extends ?? []) {
      want(parent, "extended");
      if (find(parent)) queue.push(parent);
    }
  }
  if (input.scope === "all") for (const id of input.cached.keys()) if (!reasons.has(id)) reasons.set(id, new Set<OntologyReason>(["cached"]));
  const corpus: Corpus = new Map();
  // Cached definitions in the cache's own order, then the bundle's files over them: the order every reader of the corpus saw before there was a scope.
  for (const [id, def] of input.cached) if (reasons.has(id)) corpus.set(id, def);
  for (const [id, def] of local) corpus.set(id, def);
  const loaded = [...corpus.values()]
    .map((def): LoadedOntology => ({ id: def.id, version: def.version, from: local.has(def.id) ? "bundle" : "cache", reasons: REASON_ORDER.filter((r) => reasons.get(def.id)?.has(r)) }))
    .sort((a, b) => a.id.localeCompare(b.id));
  const leftOut = [...input.cached.keys()].filter((id) => !corpus.has(id)).sort();
  return { scope: input.scope, corpus, loaded, leftOut, missing: [...missing].sort() };
}

const REASON_TEXT: Record<OntologyReason, string> = { "bundle-file": "bundle file", declared: "declared by concepts", default: "the default ontology", extended: "extended by another", cached: "in the cache" };

/** One loaded ontology in words: its id, version, where it came from, and with scope "vault" why it is loaded. */
export function loadedOntologyText(o: LoadedOntology, scope: "all" | "vault"): string {
  const why = o.reasons.filter((r) => r !== "bundle-file" && r !== "cached").map((r) => REASON_TEXT[r]);
  return `${o.id} ${o.version} (${o.from === "bundle" ? "bundle file" : "cache"}${scope === "vault" && why.length ? `; ${why.join(", ")}` : ""})`;
}

/**
 * A selection in one sentence or two: the scope, what is loaded (at most
 * `most` named, the rest counted), and how many cached ontologies were left
 * out.
 */
export function ontologyScopeText(selection: OntologySelection, most = 12): string {
  const { scope, loaded, leftOut, missing } = selection;
  const named = loaded.slice(0, most).map((o) => loadedOntologyText(o, scope));
  const list = loaded.length ? `${named.join(", ")}${loaded.length > named.length ? `, and ${loaded.length - named.length} more` : ""}` : "none";
  const what = scope === "vault" ? "only the ontologies the vault uses are loaded" : "every cached ontology is loaded";
  const left = scope === "vault" ? ` ${leftOut.length} cached ontolog${leftOut.length === 1 ? "y was" : "ies were"} left out${leftOut.length ? ` (${leftOut.slice(0, most).join(", ")}${leftOut.length > most ? `, and ${leftOut.length - most} more` : ""})` : ""}.` : "";
  const absent = missing.length ? ` Not available as a bundle file or in the cache: ${missing.join(", ")}.` : "";
  return `Ontology scope "${scope}": ${what}. Loaded (${loaded.length}): ${list}.${left}${absent}`;
}
