// What an ontology allows a concept (§4.3, §7.6, §10.2, §10.8.6 to §10.8.8).
// OntologyRules resolves a chain of `extends`, and gives the problems of a
// concept, of its relationships, and of an ontology itself. The codes and the
// places are those of MIF's shared cases (tests/fixtures/ontology-check), and
// the behaviour is that of MIF's scripts/_ontology_check.py.

import { valueProblem, type AttributeDefinition } from "./attribute-schema";
import type { Frontmatter } from "./convert";
import { chainTraits, composeTraits, sameValue, type ComposedType, type Corpus, type EntityTypeDef, type NamespaceInfo, type OntologyDef } from "./ontology";
import { CORE_TYPES } from "./relationships";

/** The codes of the shared cases; `unchecked-value` is the plugin's own, for a value that nobody could judge. */
export type OntologyCode =
  | "wrong-value" | "missing-attribute" | "undeclared-attribute" | "unknown-type" | "wrong-base-type" | "undeclared-namespace"
  | "version-mismatch" | "undeclared-relationship" | "forbidden-source" | "forbidden-target" | "missing-target" | "ontology-not-found"
  | "trait-conflict" | "relationship-conflict" | "namespace-conflict" | "repeated-entity" | "no-records" | "no-ontologies" | "unchecked-value";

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
}

/** With an ontology of the chain missing, nobody can tell whether one of these is a problem. */
const UNKNOWN: ReadonlySet<OntologyCode> = new Set<OntologyCode>(["unknown-type", "undeclared-attribute", "undeclared-namespace", "undeclared-relationship"]);
const ALWAYS_WARNING: ReadonlySet<OntologyCode> = new Set<OntologyCode>(["missing-target", "repeated-entity", "unchecked-value"]);
const WARNING_BY_DEFAULT: ReadonlySet<OntologyCode> = new Set<OntologyCode>(["undeclared-attribute", "undeclared-namespace"]);

/** §4.3: what is undeclared is a warning, and an error in strict mode. A missing target always stays a warning (§5.3.1). */
export function problemSeverity(code: OntologyCode, strict: boolean): "error" | "warning" {
  return ALWAYS_WARNING.has(code) || (WARNING_BY_DEFAULT.has(code) && !strict) ? "warning" : "error";
}

const BASE_ROOTS = new Set(["semantic", "episodic", "procedural"]);
const ENTITY_KEYS = new Set(["name", "entity_type", "entity_id"]);
const CORE = new Set(CORE_TYPES.map((t) => t.token));
const SYMMETRIC_CORE = new Set(["relates-to", "conflicts-with"]);
/** Whether a relationship may run against its ends (§10.8.8). `stated`: the `symmetric` of its definition. */
export const isSymmetric = (type: string, stated: unknown): boolean => SYMMETRIC_CORE.has(type) || stated === true;
const RELATIONSHIP_NAME = /^([a-z0-9][a-z0-9-]*:)?[a-z0-9][a-z0-9-]*$/;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const has = (o: object, key: string) => Object.prototype.hasOwnProperty.call(o, key);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/** The path with the underscore form of a base-type root: `semantic/x` and `_semantic/x` are one namespace (§10.2). */
export const withUnderscore = (path: string): string => (BASE_ROOTS.has(path.split("/")[0]!) ? `_${path}` : path);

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

/** The namespaces an ontology itself declares, by path with the underscore, as written in `entry`. */
function ownNamespaces(def: OntologyDef): Map<string, { written: string; entry: Record<string, unknown> }> {
  const out = new Map<string, { written: string; entry: Record<string, unknown> }>();
  const walk = (tree: Record<string, unknown>, above: string) => {
    for (const [name, raw] of Object.entries(tree)) {
      const entry = isObj(raw) ? raw : {};
      const path = above + name;
      const key = withUnderscore(path);
      out.set(key, { written: path, entry: { ...out.get(key)?.entry, ...entry } });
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
   * The namespaces of the chain, by path with the underscore. Its
   * `description` and `type_hint` each come from the nearest ontology that
   * states it; a `type_hint` in conflict is left out. `written` is the path
   * as the ontology read last spells it.
   */
  namespaces(id: string): Map<string, NamespaceInfo & { written: string }> {
    return this.once(`namespaces ${id}`, () => {
      const out = new Map<string, NamespaceInfo & { written: string }>();
      for (const def of this.chain(id)) {
        for (const [path, { written }] of this.own(def)) {
          const text = (field: string) => {
            const value = this.namespaceField(id, path, field).value;
            return typeof value === "string" ? value : null;
          };
          out.set(path, { written, type_hint: text("type_hint"), description: text("description"), replaces: text("replaces") });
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
    if (values.some((v) => !sameValue(v, values[0]))) return { conflict: true };
    return { conflict: false, value: values[0] };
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
    for (const name of this.relationshipNames(id)) {
      const fields = new Set(this.chain(id).flatMap((d) => (has(stated(d), name) ? Object.keys(stated(d)[name]!) : [])));
      fields.delete("description"); // it is for people
      for (const field of [...fields].sort()) {
        if (!this.relationshipField(id, name, field).conflict || parents.some((p) => this.relationshipField(p, name, field).conflict)) continue;
        out.push({ code: "relationship-conflict", path: ["relationships", name, field], message: `Ontologies that it extends state '${field}' of '${name}' differently. State it in '${id}' (§10.8.7).` });
      }
    }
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
      else if (!this.namespaces(id).has(withUnderscore(ns))) {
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
   * `declared` holds the types that .mif/config.yaml declares, or is null if
   * that file cannot be used.
   */
  relationshipProblems(fm: Frontmatter, relationships: readonly CheckedRelationship[], declared: ReadonlySet<string> | null, find: FindTarget): OntologyProblem[] {
    const id = ontologyIdOf(fm);
    if (id === undefined) return [];
    const out: OntologyProblem[] = [];
    for (const r of relationships) {
      const path = ["relationships", r.index];
      const found = find(r.target);
      if (!found) out.push({ code: "missing-target", path, message: `Nothing in this bundle, or in a bundle it links to, is ${r.target}.` });
      if (!this.has(id)) continue;
      if (!this.relationshipNames(id).has(r.type)) {
        if (!CORE.has(r.type) && declared !== null && !declared.has(r.type)) out.push({ code: "undeclared-relationship", path, message: this.undeclaredText(id, r.type) });
        continue;
      }
      out.push(...this.endProblems(id, fm, found, r).map((p) => ({ ...p, path })));
    }
    return this.known(id, out);
  }

  private undeclaredText(id: string, type: string): string {
    const alike = [...this.relationshipNames(id)].find((n) => !RELATIONSHIP_NAME.test(n) && n.replace(/[-_]/g, "").toLowerCase() === type.replace(/-/g, ""));
    if (alike) return `The ontology's name '${alike}' is not in lowercase with hyphens, as the type of a relationship has to be.`;
    return `Neither ${id}, the ontologies it extends, nor .mif/config.yaml declares the relationship type '${type}'.`;
  }

  private endProblems(id: string, fm: Frontmatter, found: Frontmatter | undefined, r: CheckedRelationship): Array<{ code: OntologyCode; message: string }> {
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
    const symmetric = isSymmetric(r.type, this.relationshipField(id, r.type, "symmetric").value);
    if (symmetric && fits(fm, "to") && fits(found, "from")) return [];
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

/** Every namespace an ontology may use, as spelled by its ontologies, with what holds for each. */
export function visibleNamespaces(id: string, corpus: Corpus): Map<string, NamespaceInfo> {
  return new Map([...rulesOf(corpus).namespaces(id).values()].map(({ written, ...info }) => [written, info]));
}
