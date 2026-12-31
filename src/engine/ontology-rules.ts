// What an ontology allows a concept (§4.3, §7.6, §10.2, §10.8.6 to §10.8.8).
// OntologyRules resolves a chain of `extends`, and gives the problems of a
// concept, of its relationships, and of an ontology itself. The codes and the
// places are those of MIF's shared cases (tests/fixtures/ontology-check), and
// the behaviour is that of MIF's scripts/_ontology_check.py.

import { valueProblem, type AttributeDefinition } from "./attribute-schema";
import type { Frontmatter } from "./convert";
import { plainNamespace } from "./namespace";
import { chainTraits, composeTraits, sameValue, type ComposedType, type Corpus, type EntityTypeDef, type NamespaceInfo, type OntologyDef } from "./ontology";
import { CORE_TYPES, type DeclaredFields } from "./relationships";

/** The codes of the shared cases; `unchecked-value` is the plugin's own, for a value that nobody could judge. */
export type OntologyCode =
  | "wrong-value" | "missing-attribute" | "undeclared-attribute" | "unknown-type" | "wrong-base-type" | "undeclared-namespace"
  | "version-mismatch" | "undeclared-relationship" | "forbidden-source" | "forbidden-target" | "missing-target" | "ontology-not-found"
  | "trait-conflict" | "relationship-conflict" | "namespace-conflict" | "repeated-entity" | "no-records" | "no-ontologies" | "unchecked-value"
  | "undeclared-metadata" | "unusable-phrase" | "unusable-name" | "fixed-core-type" | "inverse-of-symmetric" | "unknown-in-strategy" | "repeated-in-strategy";

export interface OntologyProblem {
  code: OntologyCode;
  /** Where it is, as a path of keys: into the concept, or into the ontology. */
  path: Array<string | number>;
  message: string;
}

/** What a relationship leads to: a concept or an entity, `{}` for one that cannot be judged, or undefined for a missing one. */
export type FindTarget = (target: string) => Frontmatter | undefined;

export interface CheckedRelationship {
  index: number;
  type: string;
  target: string;
  metadata?: Record<string, unknown>;
}

/** The `symmetric`, `inverse` and `weight` that hold for a relationship type (§8.2). A type without an inverse has `null`. */
export interface SettledType {
  symmetric: boolean;
  inverse: string | null;
  weight: number;
}

/** A route of a chain (§10.8.4): where it starts, and the direction of each type that it follows. */
export interface UsedStrategy {
  start: string;
  follow: Record<string, "outgoing" | "incoming" | "either">;
}

/** With an ontology of the chain missing, nobody can tell whether one of these is a problem. */
const UNKNOWN: ReadonlySet<OntologyCode> = new Set<OntologyCode>(["unknown-type", "undeclared-attribute", "undeclared-metadata", "undeclared-namespace", "undeclared-relationship"]);
const ALWAYS_WARNING: ReadonlySet<OntologyCode> = new Set<OntologyCode>([
  "missing-target", "repeated-entity", "unchecked-value", "unusable-phrase", "unusable-name", "fixed-core-type", "inverse-of-symmetric", "unknown-in-strategy", "repeated-in-strategy",
]);
const WARNING_BY_DEFAULT: ReadonlySet<OntologyCode> = new Set<OntologyCode>(["undeclared-attribute", "undeclared-metadata", "undeclared-namespace"]);

/**
 * §4.3: what is undeclared is a warning, and an error in strict mode. A missing target always stays a warning (§5.3.1),
 * and so does a statement about a relationship or a strategy that no tool uses (§8.2, §10.8.4, §10.8.8).
 */
export function problemSeverity(code: OntologyCode, strict: boolean): "error" | "warning" {
  return ALWAYS_WARNING.has(code) || (WARNING_BY_DEFAULT.has(code) && !strict) ? "warning" : "error";
}

const ENTITY_KEYS = new Set(["name", "entity_type", "entity_id"]);
const CORE = new Set(CORE_TYPES.map((t) => t.token));
/** The inverse of each core type (§8.2). A symmetric one is its own. */
const CORE_INVERSES: ReadonlyMap<string, string> = new Map(CORE_TYPES.map((t) => [t.token, t.inverse ?? t.token]));
/** Whether a relationship may run against its ends (§10.8.8). `stated`: the `symmetric` of its definition, which counts for no core type. */
export const isSymmetric = (type: string, stated: unknown): boolean => (CORE_INVERSES.has(type) ? CORE_INVERSES.get(type) === type : stated === true);
const RELATIONSHIP_NAME = /^([a-z0-9][a-z0-9-]*:)?[a-z0-9][a-z0-9-]*$/;
/** The words that alone say no relationship (§10.8.8). */
const SMALL_WORDS = new Set("a an the am are be been being is was were did do does doing done had has have having".split(" "));

/**
 * `[field, message]` for each field in which a declaration of a core type differs from the table in §8.2.
 * An `inverse` in the entry is a type, as a concept writes it.
 */
export function fixedProblems(type: string, entry: Record<string, unknown>): Array<[string, string]> {
  const inverse = CORE_INVERSES.get(type);
  if (inverse === undefined) return [];
  const fixed: Array<[string, unknown]> = [["symmetric", inverse === type], ["inverse", inverse]];
  return fixed.filter(([field, value]) => has(entry, field) && entry[field] !== value).map(([field, value]) => [field, `'${type}' is a core type, so this is always ${JSON.stringify(value)} (§8.2).`]);
}

/** A phrase as a tool compares it: upper and lower case are the same, as are one space and several. */
const samePhrases = (value: unknown): unknown =>
  isObj(value) ? Object.fromEntries(Object.entries(value).map(([way, texts]) => [way, [...new Set(strings(texts).map((text) => text.toLowerCase().split(/\s+/).filter(Boolean).join(" ")))].sort()])) : value;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The id of the ontology a concept names. */
export function ontologyIdOf(fm: Frontmatter | undefined): string | undefined {
  const id = isObj(fm?.ontology) ? fm.ontology.id : undefined;
  return typeof id === "string" && id ? id : undefined;
}

const entityTypeOf = (fm: Frontmatter | undefined): string | undefined => {
  const name = isObj(fm?.entity) ? fm.entity.entity_type : undefined;
  return typeof name === "string" ? name : undefined;
};

interface Statement {
  value?: unknown;
  conflict: boolean;
}

/** The namespaces an ontology itself declares, by path without the underscore before a base type (`plainNamespace`). */
function ownNamespaces(def: OntologyDef): Map<string, { entry: Record<string, unknown> }> {
  const out = new Map<string, { entry: Record<string, unknown> }>();
  const walk = (tree: Record<string, unknown>, above: string) => {
    for (const [name, raw] of Object.entries(tree)) {
      const entry = isObj(raw) ? raw : {};
      const path = above + name;
      const key = plainNamespace(path);
      out.set(key, { entry: { ...out.get(key)?.entry, ...entry } });
      if (isObj(entry.children)) walk(entry.children, `${path}/`);
    }
  };
  walk(def.namespaceTree, "");
  return out;
}

/** Where the definition of an attribute is: in the entity type's own schema, or in a trait. */
export function attributeDefinition(composed: ComposedType, key: string): AttributeDefinition | undefined {
  const field = composed.fields.get(key);
  return field && (field.origin === "entity" ? { root: composed.type.schema, property: key } : { root: field.schema });
}

export class OntologyRules {
  private readonly held = new Map<string, unknown>();

  constructor(private readonly corpus: Corpus) {}

  /** Each result is for the chain of one ontology, and is worked out once. */
  private once<T>(key: string, make: () => T): T {
    if (!this.held.has(key)) this.held.set(key, make());
    return this.held.get(key) as T;
  }

  get size(): number {
    return this.corpus.size;
  }

  has(id: string): boolean {
    return this.corpus.has(id);
  }

  private parents(id: string): string[] {
    return this.corpus.get(id)?.extends ?? [];
  }

  /** The ontology and all that it extends, parents first (§10.8.7). One that is not there is left out, and a cycle ends where it closes. */
  chain(id: string): OntologyDef[] {
    return this.once(`chain ${id}`, () => {
      const order: OntologyDef[] = [];
      const seen = new Set<string>();
      const read = (one: string) => {
        const def = this.corpus.get(one);
        if (!def || seen.has(one)) return;
        seen.add(one);
        for (const parent of def.extends) read(parent);
        order.push(def);
      };
      read(id);
      return order;
    });
  }

  private inChain(id: string, of: string): boolean {
    return this.once(`ids ${of}`, () => new Set(this.chain(of).map((d) => d.id))).has(id);
  }

  /** The ontologies that one of the chain extends and that are not there. */
  missing(id: string): string[] {
    return [...new Set(this.chain(id).flatMap((d) => d.extends.filter((p) => !this.corpus.has(p))))].sort();
  }

  /** Whether the ontology extends itself, directly or through another. */
  cyclic(id: string): boolean {
    return this.parents(id).some((p) => this.inChain(id, p));
  }

  /** The entity types of the chain; one read later replaces one read earlier, as a whole. */
  types(id: string): Map<string, EntityTypeDef & { ontology: string }> {
    return this.once(`types ${id}`, () => {
      const out = new Map<string, EntityTypeDef & { ontology: string }>();
      for (const def of this.chain(id)) for (const t of def.entityTypes) if (typeof t.name === "string" && t.name) out.set(t.name, { ...t, ontology: def.id });
      return out;
    });
  }

  /** The names of the relationships that the chain declares. */
  relationshipNames(id: string): Set<string> {
    return this.once(`relationships ${id}`, () => new Set(this.chain(id).flatMap((d) => Object.keys(stated(d)))));
  }

  /** One field of a relationship: from the nearest ontology that states it, or in conflict. */
  relationshipField(id: string, relationship: string, field: string): Statement {
    return this.once(JSON.stringify(["field", id, relationship, field]), () => this.nearest(id, field, (def) => (has(stated(def), relationship) ? stated(def)[relationship]! : {})));
  }

  /**
   * The namespaces of the chain, by path without the underscore before a
   * base type, whichever way an ontology spells it. Its `description` and
   * `type_hint` each come from the nearest ontology that states it; a
   * `type_hint` in conflict is left out.
   */
  namespaces(id: string): Map<string, NamespaceInfo> {
    return this.once(`namespaces ${id}`, () => {
      const out = new Map<string, NamespaceInfo>();
      for (const def of this.chain(id)) {
        for (const path of this.own(def).keys()) {
          const text = (field: string) => {
            const value = this.namespaceField(id, path, field).value;
            return typeof value === "string" ? value : null;
          };
          out.set(path, { type_hint: text("type_hint"), description: text("description"), replaces: text("replaces") });
        }
      }
      return out;
    });
  }

  private own(def: OntologyDef) {
    return this.once(`own ${def.id}`, () => ownNamespaces(def));
  }

  private namespaceField(id: string, path: string, field: string): Statement {
    return this.nearest(id, field, (def) => this.own(def).get(path)?.entry ?? {});
  }

  /** A statement in an ontology comes before one in an ontology that it extends. Where the ones left differ, the field is in conflict and has no value. */
  private nearest(id: string, field: string, entry: (def: OntologyDef) => Record<string, unknown>): Statement {
    const stating = this.chain(id).filter((d) => has(entry(d), field));
    const left = stating.filter((d) => !stating.some((by) => by !== d && this.inChain(d.id, by.id)));
    // The order of the entity types has no meaning.
    const values = left.map((d) => (field === "from" || field === "to" ? [...new Set(strings(entry(d)[field]))].sort() : entry(d)[field]));
    // Phrases that differ only in how they are written are the same.
    const compared = field === "phrases" ? values.map(samePhrases) : values;
    if (compared.some((v) => !sameValue(v, compared[0]))) return { conflict: true };
    return { conflict: false, value: values[0] };
  }

  /** The `symmetric`, `inverse` and `weight` that hold for a relationship type (§8.2). `declared` holds the fields that .mif/config.yaml states. */
  settled(id: string, type: string, declared?: DeclaredFields): SettledType {
    const first = <T>(field: keyof DeclaredFields, fallback: T): T => {
      if (declared && has(declared, field)) return declared[field] as T;
      const value = this.relationshipField(id, type, field).value;
      return value === undefined || value === null ? fallback : (value as T);
    };
    const weight = first("weight", 1);
    const fixed = CORE_INVERSES.get(type);
    if (fixed !== undefined) return { symmetric: fixed === type, inverse: fixed, weight };
    const symmetric = first("symmetric", false);
    return { symmetric, inverse: symmetric ? type : first<string | null>("inverse", null), weight };
  }

  /** Whether a type is symmetric, and another inverse is stated for it. Two that differ cannot both be the type itself. */
  contradicts(id: string, type: string, declared?: DeclaredFields): boolean {
    if (CORE_INVERSES.has(type) || !this.settled(id, type, declared).symmetric) return false;
    if (declared && has(declared, "inverse")) return declared.inverse !== type;
    const { value, conflict } = this.relationshipField(id, type, "inverse");
    return conflict || (value !== undefined && value !== null && value !== type);
  }

  /** Whether unrelated ontologies state a field differently that counts for the relationship (§8.2, §10.8.7). */
  private inConflict(id: string, type: string, field: string): boolean {
    if (field === "description" || field === "mappings") return false; // they change nothing for a concept
    const fixed = CORE_INVERSES.has(type) ? field === "symmetric" || field === "inverse" : field === "inverse" && this.settled(id, type).symmetric;
    return !fixed && this.relationshipField(id, type, field).conflict;
  }

  /**
   * The phrases of a relationship that a tool uses, by direction, and the reason why it does not use another one,
   * by its place in `phrases` (§10.8.8).
   */
  phrases(id: string, relationship: string): { used: Record<string, string[]>; unused: Array<{ path: Array<string | number>; reason: string }> } {
    return this.once(JSON.stringify(["phrases", id, relationship]), () => {
      const symmetric = this.settled(id, relationship).symmetric;
      const used: Record<string, string[]> = {};
      const unused: Array<{ path: Array<string | number>; reason: string }> = [];
      const stated = this.relationshipField(id, relationship, "phrases").value;
      for (const [way, texts] of Object.entries(isObj(stated) ? stated : {})) {
        if (way === "backward" && symmetric) {
          unused.push({ path: [way], reason: "A symmetric relationship has only 'forward'." });
          continue;
        }
        strings(texts).forEach((text, i) => {
          if ((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).every((word) => SMALL_WORDS.has(word))) unused.push({ path: [way, i], reason: `The phrase '${text}' has no word that says a relationship.` });
          else (used[way] ??= []).push(text);
        });
      }
      return { used, unused };
    });
  }

  /** The routes of the chain, by name (§10.8.4). One read later replaces one read earlier, and so does a later entry for the same type. */
  strategies(id: string): Record<string, UsedStrategy> {
    const out: Record<string, UsedStrategy> = {};
    for (const def of this.chain(id)) {
      for (const one of def.discovery.strategies ?? []) out[one.name] = { start: one.start, follow: Object.fromEntries(one.follow.map((f) => [f.type, f.direction])) };
    }
    return out;
  }

  /** The problems of the routes that the ontology itself states. With a parent that is not there, nobody can tell what is unknown. */
  private strategyProblems(id: string): OntologyProblem[] {
    const out: OntologyProblem[] = [];
    const types = this.types(id);
    const relationships = this.relationshipNames(id);
    const whole = this.isWhole(id);
    const inverses = new Map([...CORE_INVERSES.keys(), ...relationships].map((type) => [this.settled(id, type).inverse, type]));
    const names = new Set<string>();
    (this.corpus.get(id)?.discovery.strategies ?? []).forEach((one, i) => {
      const path = ["discovery", "strategies", i];
      if (names.has(one.name)) out.push({ code: "repeated-in-strategy", path: [...path, "name"], message: `There are two strategies with the name '${one.name}'. The last one holds.` });
      names.add(one.name);
      if (!types.has(one.start) && whole) out.push({ code: "unknown-in-strategy", path: [...path, "start"], message: `No ontology of the chain defines the entity type '${one.start}'.` });
      const seen = new Set<string>();
      one.follow.forEach(({ type }, j) => {
        if (seen.has(type)) out.push({ code: "repeated-in-strategy", path: [...path, "follow", j], message: `'${type}' is in two entries. The last one holds.` });
        else if (!CORE_INVERSES.has(type) && !relationships.has(type) && whole) {
          const of = inverses.get(type);
          const advice = of === undefined ? "" : ` It is the inverse of '${of}': follow that one with 'direction: incoming'.`;
          out.push({ code: "unknown-in-strategy", path: [...path, "follow", j], message: `'${type}' is no core type, and no ontology of the chain defines it.${advice}` });
        }
        seen.add(type);
      });
    });
    return out;
  }

  /** The attributes of an entity type of the chain, those of its traits included, or undefined when no ontology of the chain defines it. */
  composed(id: string, entityType: string): ComposedType | undefined {
    return this.once(JSON.stringify(["composed", id, entityType]), () => {
      const type = this.types(id).get(entityType);
      return type && composeTraits(type, chainTraits(this.chain(id)));
    });
  }

  /** The entity types that one end of a relationship allows in the chain, in the order that the ontology stating them has; empty for any. */
  ends(id: string, name: string, field: "from" | "to"): string[] {
    const allowed = strings(this.relationshipField(id, name, field).value);
    const as = this.chain(id).map((d) => strings(has(stated(d), name) ? stated(d)[name]![field] : undefined)).reverse();
    return as.find((list) => sameValue([...list].sort(), [...allowed].sort())) ?? allowed;
  }

  /** The entity type and all that it is a subtype of (§7.3.1). */
  private kinds(id: string, entityType: string): Set<string> {
    const types = this.types(id);
    const found = new Set<string>();
    const todo = [entityType];
    while (todo.length) {
      const name = todo.pop()!;
      if (found.has(name)) continue;
      found.add(name);
      todo.push(...strings(types.get(name)?.subtype_of));
    }
    return found;
  }

  private isWhole(id: string): boolean {
    return this.missing(id).length === 0;
  }

  /**
   * Whether an ontology that is not there cannot change what the entity type
   * is a subtype of. One chain that knows all about it is enough, unless the
   * other one says that it is a subtype of something unknown.
   */
  private canJudge(id: string, own: string, entityType: string): boolean {
    let known = false;
    for (const one of [id, own]) {
      const types = this.types(one);
      const all = [...this.kinds(one, entityType)].every((k) => types.has(k));
      if (types.has(entityType) && !all && !this.isWhole(one)) return false;
      known ||= all;
    }
    return known || [id, own].every((one) => this.has(one) && this.isWhole(one));
  }

  /** The problems of the ontology itself. A conflict that one of its parents has already is the parent's. */
  ontologyProblems(id: string): OntologyProblem[] {
    const out: OntologyProblem[] = [];
    const parents = this.parents(id).filter((p) => this.has(p));
    this.parents(id).forEach((parent, i) => {
      if (!this.has(parent)) out.push({ code: "ontology-not-found", path: ["ontology", "extends", i], message: `It extends '${parent}', which is not loaded.` });
    });
    for (const name of this.types(id).keys()) {
      const above = new Set(parents.flatMap((p) => (this.composed(p, name)?.conflicts ?? []).map((c) => c.field)));
      for (const c of this.composed(id, name)!.conflicts) {
        if (above.has(c.field)) continue;
        out.push({ code: "trait-conflict", path: ["entity_types", name, c.field], message: `The traits ${c.definitions.map((d) => `'${d.origin}'`).join(" and ")} define '${c.field}' differently. State it in the schema of '${name}' (§10.8.6).` });
      }
    }
    const def = this.corpus.get(id);
    const all = def ? stated(def) : {};
    for (const name of this.relationshipNames(id)) {
      const fields = new Set(this.chain(id).flatMap((d) => (has(stated(d), name) ? Object.keys(stated(d)[name]!) : [])));
      for (const field of [...fields].sort()) {
        if (!this.inConflict(id, name, field) || parents.some((p) => this.inConflict(p, name, field))) continue;
        out.push({ code: "relationship-conflict", path: ["relationships", name, field], message: `Ontologies that it extends state '${field}' of '${name}' differently. State it in '${id}' (§10.8.7).` });
      }
      const own = has(all, name) ? all[name]! : {};
      if (has(all, name) && !RELATIONSHIP_NAME.test(name)) {
        out.push({ code: "unusable-name", path: ["relationships", name], message: "No concept can use this name, because the type of a relationship is in lowercase with hyphens." });
      }
      for (const [field, reason] of fixedProblems(name, own)) out.push({ code: "fixed-core-type", path: ["relationships", name, field], message: reason });
      if (this.contradicts(id, name) && (has(own, "symmetric") || has(own, "inverse") || !parents.some((p) => this.contradicts(p, name)))) {
        out.push({ code: "inverse-of-symmetric", path: ["relationships", name, "inverse"], message: `'${name}' is symmetric, so it is its own inverse (§8.2).` });
      }
      for (const { path, reason } of this.phrases(id, name).unused) {
        // A phrase that a parent already does not use is the parent's, unless this ontology states the phrases itself.
        if (!has(own, "phrases") && parents.some((p) => this.phrases(p, name).unused.some((u) => sameValue(u.path, path)))) continue;
        out.push({ code: "unusable-phrase", path: ["relationships", name, "phrases", ...path], message: reason });
      }
    }
    out.push(...this.strategyProblems(id));
    for (const path of [...this.namespaces(id).keys()].sort()) {
      if (!this.namespaceField(id, path, "type_hint").conflict || parents.some((p) => this.namespaceField(p, path, "type_hint").conflict)) continue;
      out.push({ code: "namespace-conflict", path: ["namespaces", path, "type_hint"], message: `Ontologies that it extends give '${path}' a different type_hint. State it in '${id}' (§10.8.7).` });
    }
    return out;
  }

  /** What is wrong with a concept on its own: its ontology, namespace, entity type and attributes. `body` is its content. */
  conceptProblems(fm: Frontmatter, body: string): OntologyProblem[] {
    const id = ontologyIdOf(fm);
    if (id === undefined) return [];
    const def = this.corpus.get(id);
    if (!def) return [{ code: "ontology-not-found", path: ["ontology", "id"], message: `Ontology '${id}' is not loaded.` }];
    const out: OntologyProblem[] = [];
    const version = (fm.ontology as Record<string, unknown>).version;
    if (version !== undefined && version !== null && version !== "latest" && version !== def.version) {
      out.push({ code: "version-mismatch", path: ["ontology", "version"], message: `Names version ${text(version)} of '${id}'; the loaded definition is ${def.version}.` });
    }
    const ns = fm.namespace;
    if (ns !== undefined && ns !== null) {
      if (typeof ns !== "string") out.push({ code: "undeclared-namespace", path: ["namespace"], message: "The namespace is not text. Put it in quotes." });
      else if (!this.namespaces(id).has(plainNamespace(ns))) {
        out.push({ code: "undeclared-namespace", path: ["namespace"], message: `Namespace '${ns}' is not declared by ${id} or the ontologies it extends.` });
      }
    }
    const name = entityTypeOf(fm);
    if (name !== undefined) out.push(...this.entityProblems(id, fm, body, fm.entity as Record<string, unknown>, name));
    return this.known(id, out);
  }

  private known(id: string, problems: OntologyProblem[]): OntologyProblem[] {
    return this.has(id) && !this.isWhole(id) ? problems.filter((p) => !UNKNOWN.has(p.code)) : problems;
  }

  private entityProblems(id: string, fm: Frontmatter, body: string, entity: Record<string, unknown>, name: string): OntologyProblem[] {
    const type = this.types(id).get(name);
    if (!type) return [{ code: "unknown-type", path: ["entity", "entity_type"], message: `Entity type '${name}' is not defined by ${id} or the ontologies it extends.` }];
    const out: OntologyProblem[] = [];
    if (fm.type && fm.type !== type.base) out.push({ code: "wrong-base-type", path: ["type"], message: `'${name}' is a ${type.base} type, but this concept is ${text(fm.type)}.` });
    const composed = this.composed(id, name)!;
    const conflicts = new Set(composed.conflicts.map((c) => c.field));
    const required = new Set(strings(type.schema?.required));
    for (const key of [...required].sort()) if (!has(entity, key)) out.push({ code: "missing-attribute", path: ["entity", key], message: `'${name}' requires '${key}' in \`entity\`.` });
    const present = (field: string) => (field === "content" && body.trim() !== "") || (has(fm, field) && fm[field] !== null && fm[field] !== undefined);
    for (const field of [...composed.requires].sort()) if (!present(field)) out.push({ code: "missing-attribute", path: [field], message: `A trait of '${name}' requires '${field}' on this concept.` });
    for (const [key, value] of Object.entries(entity)) {
      const field = composed.fields.get(key);
      if (conflicts.has(key)) continue;
      if (field) {
        const problem = valueProblem(attributeDefinition(composed, key)!, value);
        if (!problem) continue;
        const from = field.origin === "entity" ? `'${name}'` : `The trait '${field.origin}' of '${name}'`;
        out.push(problem.checked
          ? { code: "wrong-value", path: ["entity", key], message: `${from} does not allow this value of '${key}': ${problem.message}` }
          : { code: "unchecked-value", path: ["entity", key], message: `The value of '${key}' was not checked, because its definition could not be used: ${problem.message}` });
      } else if (!ENTITY_KEYS.has(key) && !required.has(key)) {
        out.push({ code: "undeclared-attribute", path: ["entity", key], message: `Neither '${name}' nor a trait of it defines the attribute '${key}'.` });
      }
    }
    return out;
  }

  /**
   * What is wrong with the relationships of a concept that names an ontology.
   * `declared` holds the types that .mif/config.yaml declares, each with the
   * fields that it states, or is null if that file cannot be used.
   */
  relationshipProblems(fm: Frontmatter, relationships: readonly CheckedRelationship[], declared: ReadonlyMap<string, DeclaredFields> | null, find: FindTarget): OntologyProblem[] {
    const id = ontologyIdOf(fm);
    if (id === undefined) return [];
    const out: OntologyProblem[] = [];
    for (const r of relationships) {
      const path = ["relationships", r.index];
      const found = find(r.target);
      if (!found) out.push({ code: "missing-target", path, message: `Nothing in this bundle, or in a bundle it links to, is ${r.target}.` });
      if (!this.has(id)) continue;
      // A name that is not in lowercase with hyphens declares nothing that a concept can use.
      if (!this.relationshipNames(id).has(r.type) || !RELATIONSHIP_NAME.test(r.type)) {
        if (!CORE.has(r.type) && declared !== null && !declared.has(r.type)) out.push({ code: "undeclared-relationship", path, message: this.undeclaredText(id, r.type) });
      } else out.push(...this.endProblems(id, fm, found, r, declared?.get(r.type)).map((p) => ({ ...p, path })));
      out.push(...this.metadataProblems(id, r));
    }
    return this.known(id, out);
  }

  /** The problems of the metadata of a relationship, if the chain says what it takes (§8.5, §10.8.8). */
  private metadataProblems(id: string, r: CheckedRelationship): OntologyProblem[] {
    const block = this.relationshipField(id, r.type, "metadata").value;
    if (!isObj(block) || !isObj(r.metadata)) return [];
    const out: OntologyProblem[] = [];
    for (const [key, value] of Object.entries(r.metadata)) {
      if (key === "validFrom" || key === "validUntil") continue; // always allowed, and the schema of MIF has their form
      const path = ["relationships", r.index, "metadata", key];
      if (!has(block, key)) {
        out.push({ code: "undeclared-metadata", path, message: `The relationship '${r.type}' does not take '${key}'.` });
        continue;
      }
      const problem = valueProblem({ root: block[key] }, value);
      if (!problem) continue;
      out.push(problem.checked
        ? { code: "wrong-value", path, message: `'${r.type}' does not allow this value of '${key}': ${problem.message}` }
        : { code: "unchecked-value", path, message: `The value of '${key}' was not checked, because its definition could not be used: ${problem.message}` });
    }
    return out;
  }

  private undeclaredText(id: string, type: string): string {
    const alike = [...this.relationshipNames(id)].find((n) => !RELATIONSHIP_NAME.test(n) && n.replace(/[-_]/g, "").toLowerCase() === type.replace(/-/g, ""));
    if (alike) return `The ontology's name '${alike}' is not in lowercase with hyphens, as the type of a relationship has to be.`;
    return `Neither ${id}, the ontologies it extends, nor .mif/config.yaml declares the relationship type '${type}'.`;
  }

  private endProblems(id: string, fm: Frontmatter, found: Frontmatter | undefined, r: CheckedRelationship, declared?: DeclaredFields): Array<{ code: OntologyCode; message: string }> {
    /** Whether the field allows the concept or entity. One without an entity type is not judged. */
    const fits = (end: Frontmatter | undefined, field: "from" | "to"): boolean => {
      const allowed = strings(this.relationshipField(id, r.type, field).value);
      const name = entityTypeOf(end);
      // "*" is how mif-base 2.0.0 writes "any type".
      if (!allowed.length || allowed.includes("*") || name === undefined) return true;
      const own = ontologyIdOf(end) ?? id;
      if (!this.canJudge(id, own, name)) return true;
      return allowed.some((a) => this.kinds(id, name).has(a) || this.kinds(own, name).has(a));
    };
    if (this.settled(id, r.type, declared).symmetric && fits(fm, "to") && fits(found, "from")) return [];
    const list = (field: "from" | "to") => strings(this.relationshipField(id, r.type, field).value).join(", ");
    const out: Array<{ code: OntologyCode; message: string }> = [];
    if (!fits(fm, "from")) out.push({ code: "forbidden-source", message: `'${r.type}' cannot start from '${entityTypeOf(fm)}', only from: ${list("from")}.` });
    if (!fits(found, "to")) out.push({ code: "forbidden-target", message: `'${r.type}' cannot lead to '${entityTypeOf(found)}' (${r.target}), only to: ${list("to")}.` });
    return out;
  }
}

const text = (v: unknown): string => (typeof v === "string" ? v : JSON.stringify(v));

/** The relationships of a definition as written; one built by hand has only the declarations, where an empty list says nothing. */
function stated(def: OntologyDef): Record<string, Record<string, unknown>> {
  if (def.statedRelationships) return def.statedRelationships;
  return Object.fromEntries(
    Object.entries(def.relationships ?? {}).map(([name, r]) => [
      name,
      { ...(r.from.length ? { from: r.from } : {}), ...(r.to.length ? { to: r.to } : {}), ...(r.symmetric === undefined ? {} : { symmetric: r.symmetric }), ...(r.description === undefined ? {} : { description: r.description }) },
    ]),
  );
}

const rules = new WeakMap<Corpus, OntologyRules>();
/** The rules of a corpus. A corpus is not changed once it is in use, so they are kept with it. */
export function rulesOf(corpus: Corpus): OntologyRules {
  let held = rules.get(corpus);
  if (!held) rules.set(corpus, (held = new OntologyRules(corpus)));
  return held;
}

/** Every namespace an ontology may use, with what holds for each. A path has no underscore before its base type, whichever way the ontologies spell it. */
export function visibleNamespaces(id: string, corpus: Corpus): Map<string, NamespaceInfo> {
  return rulesOf(corpus).namespaces(id);
}
