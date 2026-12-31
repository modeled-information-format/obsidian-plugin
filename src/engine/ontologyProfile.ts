// The ontology profile: an ontology chain as a bundle uses it. It holds the
// schema, how many documents use each entity type and relationship type, the
// links the ontology does not declare, quality measures, open gaps, and
// growth. The ontology views (src/ontologyViews) render it. The contract is
// src/ontologyViews/ontology-profile.schema.json, profileVersion 1.

import type { Frontmatter } from "./convert";
import type { BundleIndex } from "./bundle";
import { LinkResolver, statedRelationship } from "./claims";
import { resolveTarget } from "./relationships";
import { loadYaml } from "./yaml11";
import { plainNamespace } from "./namespace";
import { isSymmetric, rulesOf } from "./ontology-rules";
import { flattenNamespaces, resolveChain, visibleTypes, type Corpus, type EntityTypeDef, type OntologyDef, type RelationshipDecl } from "./ontology";

export const PROFILE_VERSION = 1;

/** The target type of a link to a file that declares no entity type. */
export const UNTYPED = "(untyped)";

/** Where a document counts: with the documents, or with the working notes. */
export type ProfileScope = "kit" | "notes";

export interface ProfileOntology {
  id: string;
  version: string;
  extends: string[];
  file?: string;
  extendable?: boolean;
  namespaces?: string[];
  types: string[];
  relationships: string[];
}

export interface ProfileType {
  name: string;
  ontology: string;
  base?: string | null;
  description?: string;
  definedIn?: string[];
  attributes: Array<{ name: string; required: boolean; filled: number }>;
  count: { kit?: number; notes?: number; entities?: number; total: number };
}

export interface ProfileRelationship {
  name: string;
  ontology: string;
  from: string[];
  to: string[];
  description?: string;
  count: number;
}

export interface ProfilePair {
  from: string;
  rel: string;
  to: string;
  count: number;
  kitCount?: number;
  declared: boolean | null;
}

export interface ProfileUndeclared {
  from: string;
  rel: string;
  to: string;
  count: number;
  files: string[];
}

/** A generic link whose document states a typed relationship toward the same target. */
export interface ProfileStated {
  /** Vault path of the document that makes the link. */
  file: string;
  /** Vault path of the document it links. */
  target: string;
  from: string;
  to: string;
  /** The typed relationship the document states. */
  rel: string;
  /** The sentence or line that states it. */
  evidence: string;
}

export interface ProfileGap {
  key: string;
  what: string;
  action: "auto" | "propose" | "fix";
  count: number;
}

export interface ProfileHistoryPoint {
  commit?: string;
  date: string;
  types: number;
  relationships: number;
  attributes: number;
}

export interface OntologyProfile {
  profileVersion: 1;
  generatedAt: string;
  ontologyId: string;
  ontologyVersion: string;
  ontologies: ProfileOntology[];
  types: ProfileType[];
  relationships: ProfileRelationship[];
  pairs: ProfilePair[];
  undeclared: ProfileUndeclared[];
  /** The generic links counted in measures.relatesToStated, each with the sentence that states its type. */
  stated?: ProfileStated[];
  measures: {
    files: number;
    typesDefined: number;
    typesUsed: number;
    relationshipsDefined: number;
    relationshipsUsed: number;
    links: number;
    relatesTo: number;
    relatesToShare: number;
    /** Generic links whose pair of entity types the ontology offers a typed relationship for: relatesToStated + relatesToUnstated. */
    relatesToTypable?: number;
    /** Of relatesToTypable, the links whose own document states one of those types toward the target: safe to type. */
    relatesToStated?: number;
    /** Of relatesToTypable, the links no document states a type for: a type is on offer, and a person must judge. */
    relatesToUnstated?: number;
    undeclaredLinks: number;
    classUtilization: number;
    gapsOpen: number;
    ledgerAccepted?: number;
    ledgerReverted?: number;
    ledgerOpen?: number;
  };
  gaps: ProfileGap[];
  history: ProfileHistoryPoint[];
}

export interface ProfileInput {
  /** The ontology whose chain is profiled. */
  ontologyId: string;
  corpus: Corpus;
  /** The bundle's concepts and their relationships. */
  index: BundleIndex;
  /** The bundle root, vault-relative ("" for the vault root): file paths in the profile are vault paths. */
  root?: string;
  /**
   * Entity files, by their type folder (`.mif/entities/<type>/…`). Their `properties` count toward how often a
   * type's attributes are filled, and their `relationships` toward the links; `file` is the vault path.
   */
  entities?: Iterable<{ typeSegment: string; name?: string; properties?: Record<string, unknown>; relationships?: ReadonlyArray<{ type: string; target: string }>; file?: string }>;
  /** Bundle-relative folders whose concepts count as notes; everything else counts as documents. */
  noteFolders?: readonly string[];
  /** Ontology ids the bundle may extend (local definitions that are not verbatim catalog copies). */
  extendable?: ReadonlySet<string>;
  /** Where each ontology was read from, vault-relative, by id. */
  files?: ReadonlyMap<string, string>;
  /** The parsed `.mif/ontology-ledger.json`, when the bundle keeps one. */
  ledger?: unknown;
  history?: ProfileHistoryPoint[];
  now?: Date;
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isEmpty = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);

/** A typed link and the file that makes it: a concept (`path`, bundle-relative) or an entity file (`file`, a vault path; always counted with the documents). */
interface ProfileLink { path: string; file?: string; kit?: boolean; from: string; rel: string; to: string; /** Bundle path of the concept linked, when it is one. */ target?: string }
const RELATES_TO = new Set(["relates-to", "relates_to"]);
const ENTITY_URN_PREFIX = /^urn:mif:entity:([a-z0-9][a-z0-9-]*):/;
const ENTITY_FILE = /^\.mif\/entities\/([^/]+)\//;
const isoSeconds = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
const round4 = (x: number) => Math.round(x * 10_000) / 10_000;

/** A declaration with each empty or missing endpoint list read as ["*"]: mif-base 2.0.0 writes "any type" as an empty list. */
export function anyEnds(decl: RelationshipDecl): RelationshipDecl {
  return { ...decl, from: decl.from.length ? [...decl.from] : ["*"], to: decl.to.length ? [...decl.to] : ["*"] };
}

/** The chain's view of its types and relationships: a later definition of a type replaces an earlier one, and each field of a relationship is that of the nearest ontology that states it (§10.8.7). */
export interface ChainSchema {
  chain: OntologyDef[];
  types: Map<string, { ontology: string; def: EntityTypeDef }>;
  rels: Map<string, RelationshipDecl & { ontology: string }>;
  namespaces: Set<string>;
}

export function chainSchema(ontologyId: string, corpus: Corpus): ChainSchema {
  const chain = resolveChain(ontologyId, corpus);
  const types = new Map<string, { ontology: string; def: EntityTypeDef }>();
  const rels = new Map<string, RelationshipDecl & { ontology: string }>();
  const namespaces = new Set<string>();
  const rules = rulesOf(corpus);
  for (const o of chain) {
    for (const t of o.entityTypes) if (typeof t.name === "string" && t.name) types.set(t.name, { ontology: o.id, def: t });
    for (const name of Object.keys(o.relationships ?? {})) {
      const field = (key: string) => rules.relationshipField(ontologyId, name, key).value;
      const description = o.relationships![name]!.description ?? rels.get(name)?.description;
      rels.set(name, {
        ...anyEnds({ ...(description === undefined ? {} : { description }), from: rules.ends(ontologyId, name, "from"), to: rules.ends(ontologyId, name, "to"), ...(typeof field("symmetric") === "boolean" ? { symmetric: field("symmetric") as boolean } : {}) }),
        ontology: o.id,
      });
    }
    for (const ns of flattenNamespaces(o.namespaceTree).keys()) namespaces.add(plainNamespace(ns));
  }
  return { chain, types, rels, namespaces };
}

/** The type and every type it specializes through subtype_of, nearest first. */
export function supertypes(schema: ChainSchema, type: string): string[] {
  const out: string[] = [];
  const todo = [type];
  while (todo.length) {
    const t = todo.shift()!;
    if (out.includes(t)) continue;
    out.push(t);
    const sub = schema.types.get(t)?.def.subtype_of;
    if (Array.isArray(sub)) todo.push(...sub.filter((x): x is string => typeof x === "string"));
  }
  return out;
}

const admits = (schema: ChainSchema, allowed: string[], type: string) => allowed.includes("*") || supertypes(schema, type).some((t) => allowed.includes(t));

/** Whether the chain allows a relationship of this type from one type to another; null when no ontology declares it. */
/**
 * The chain's declaration of a link's relationship type: under its own name, or
 * under the name after a namespace prefix (a bundle that writes
 * farm:purchased-from for the ontology's purchased-from).
 */
export function relationshipDecl(schema: ChainSchema, rel: string) {
  const own = schema.rels.get(rel);
  if (own) return own;
  const i = rel.indexOf(":");
  return i > 0 ? schema.rels.get(rel.slice(i + 1)) : undefined;
}

export function declaredLink(schema: ChainSchema, rel: string, from: string, to: string): boolean | null {
  const d = relationshipDecl(schema, rel);
  if (!d) return null;
  const fits = (a: string, b: string) => admits(schema, d.from, a) && admits(schema, d.to, b);
  return fits(from, to) || (isSymmetric(rel, d.symmetric) && fits(to, from));
}

/** Typed relationships, other than relates-to and those open to any type at both ends, that a link between the two types could use. */
export function typedOptions(schema: ChainSchema, from: string, to: string): string[] {
  const out: string[] = [];
  for (const [name, d] of schema.rels) {
    if (RELATES_TO.has(name)) continue;
    if (d.from.includes("*") && d.to.includes("*")) continue;
    if (declaredLink(schema, name, from, to)) out.push(name);
  }
  return out.sort();
}

const entityTypeOf = (fm: Frontmatter): string | undefined => {
  const t = isObj(fm.entity) ? fm.entity.entity_type : undefined;
  return typeof t === "string" && t ? t : undefined;
};

const inFolder = (path: string, folder: string) => {
  const f = folder.replace(/^\/+|\/+$/g, "");
  return !f || path === f || path.startsWith(`${f}/`);
};

/** A key's count in a counter that keeps insertion order, as Python's Counter does. */
function bump<K>(m: Map<K, number>, k: K, n = 1) {
  m.set(k, (m.get(k) ?? 0) + n);
}

/**
 * The ontology the views profile for a bundle: of the ontologies its concepts
 * declare, the one whose chain covers the most concepts; on a tie, the longer
 * chain, then the one declared most.
 */
export function profileOntologyId(declared: ReadonlyMap<string, number>, corpus: Corpus, fallback?: string): string | undefined {
  let best: { id: string; covered: number; depth: number; own: number } | undefined;
  for (const id of declared.keys()) {
    if (!corpus.has(id)) continue;
    let chain: OntologyDef[];
    try {
      chain = resolveChain(id, corpus);
    } catch {
      continue;
    }
    const ids = new Set(chain.map((o) => o.id));
    let covered = 0;
    for (const [d, n] of declared) if (ids.has(d)) covered += n;
    const c = { id, covered, depth: chain.length, own: declared.get(id) ?? 0 };
    if (!best || c.covered > best.covered || (c.covered === best.covered && (c.depth > best.depth || (c.depth === best.depth && c.own > best.own)))) best = c;
  }
  return best?.id ?? (fallback && corpus.has(fallback) ? fallback : undefined);
}

/** Size of one ontology definition's own terms, for the growth history. */
export function ontologySize(text: string): { types: number; relationships: number; attributes: number } | undefined {
  let data: unknown;
  try {
    data = loadYaml(text);
  } catch {
    return undefined;
  }
  if (!isObj(data)) return undefined;
  const et = data.entity_types;
  const list = Array.isArray(et) ? et.filter(isObj) : isObj(et) ? Object.values(et).filter(isObj) : [];
  const attributes = list.reduce((n, t) => n + (isObj(t.schema) && isObj(t.schema.properties) ? Object.keys(t.schema.properties).length : 0), 0);
  return { types: list.length, relationships: isObj(data.relationships) ? Object.keys(data.relationships).length : 0, attributes };
}

/** Build the profile of a bundle's ontology chain. Pure: everything it reads is in the input. */
export function buildProfile(input: ProfileInput): OntologyProfile {
  const { index, corpus } = input;
  const schema = chainSchema(input.ontologyId, corpus);
  const prefix = input.root ? `${input.root}/` : "";
  const vaultPath = (p: string) => `${prefix}${p}`;
  const noteFolders = input.noteFolders ?? [];
  const extendable = input.extendable ?? new Set<string>();

  // Every concept that declares an entity type, and where it counts.
  const items: Array<{ path: string; fm: Frontmatter; type: string; where: ProfileScope }> = [];
  for (const c of index.concepts.values()) {
    const type = entityTypeOf(c.frontmatter);
    if (!type) continue;
    items.push({ path: c.path, fm: c.frontmatter, type, where: noteFolders.some((f) => inFolder(c.path, f)) ? "notes" : "kit" });
  }
  const typeOfPath = new Map(items.map((i) => [i.path, i.type]));
  const whereOf = new Map(items.map((i) => [i.path, i.where]));

  // Every link a typed concept makes, with its target's type.
  const links: ProfileLink[] = [];
  for (const it of items) {
    for (const e of index.outgoing.get(it.path) ?? []) {
      if (!e.type) continue;
      let to: string | undefined;
      if (e.kind === "other-urn") to = ENTITY_URN_PREFIX.exec(e.target.trim())?.[1];
      else if (e.kind === "concept-urn") to = e.resolved ? (typeOfPath.get(e.resolved) ?? UNTYPED) : undefined;
      else if (e.kind === "path") {
        if (e.resolved) to = typeOfPath.get(e.resolved) ?? UNTYPED;
        else {
          const bp = resolveTarget(e.target, e.from).bundlePath;
          const m = bp ? ENTITY_FILE.exec(bp) : null;
          to = m ? m[1] : bp && index.files.has(bp) ? UNTYPED : undefined;
        }
      }
      if (to) links.push({ path: it.path, from: it.type, rel: e.type, to, ...(e.resolved ? { target: e.resolved } : {}) });
    }
  }

  // Use of each type, and how often its attributes are filled.
  const count = new Map<string, { kit: number; notes: number; entities: number }>();
  const counter = (t: string) => {
    let c = count.get(t);
    if (!c) count.set(t, (c = { kit: 0, notes: 0, entities: 0 }));
    return c;
  };
  const fill = new Map<string, Map<string, number>>();
  for (const it of items) {
    counter(it.type)[it.where]++;
    const f = fill.get(it.type) ?? new Map<string, number>();
    fill.set(it.type, f);
    for (const [k, v] of Object.entries(isObj(it.fm.entity) ? it.fm.entity : {})) {
      if (!isEmpty(v)) bump(f, k);
    }
  }
  for (const e of input.entities ?? []) {
    counter(e.typeSegment).entities++;
    const f = fill.get(e.typeSegment) ?? new Map<string, number>();
    fill.set(e.typeSegment, f);
    // An entity file keeps its name beside its properties, not in them.
    for (const [k, v] of Object.entries({ ...(e.name ? { name: e.name } : {}), ...(e.properties ?? {}) })) if (!isEmpty(v)) bump(f, k);
    // A link an entity file makes: to an entity by URN or file path, or to a concept by bundle path.
    for (const r of e.relationships ?? []) {
      const target = r.target.trim();
      const bp = target.replace(/^\/+/, "");
      const to = ENTITY_URN_PREFIX.exec(target)?.[1] ?? ENTITY_FILE.exec(bp)?.[1] ?? typeOfPath.get(bp) ?? (index.files.has(bp) ? UNTYPED : undefined);
      if (to) links.push({ path: e.file ?? `.mif/entities/${e.typeSegment}`, file: e.file ?? vaultPath(`.mif/entities/${e.typeSegment}`), kit: true, from: e.typeSegment, rel: r.type, to });
    }
  }

  const relCount = new Map<string, number>();
  const pairs = new Map<string, { from: string; rel: string; to: string; count: number; kitCount: number }>();
  const undeclaredFiles = new Map<string, { from: string; rel: string; to: string; files: string[] }>();
  for (const l of links) {
    bump(relCount, l.rel);
    const k = `${l.from}\u0000${l.rel}\u0000${l.to}`;
    const p = pairs.get(k) ?? { from: l.from, rel: l.rel, to: l.to, count: 0, kitCount: 0 };
    p.count++;
    if (l.kit || whereOf.get(l.path) === "kit") p.kitCount++;
    pairs.set(k, p);
    if (l.to !== UNTYPED && declaredLink(schema, l.rel, l.from, l.to) === false) {
      const u = undeclaredFiles.get(k) ?? { from: l.from, rel: l.rel, to: l.to, files: [] };
      u.files.push(l.file ?? vaultPath(l.path));
      undeclaredFiles.set(k, u);
    }
  }

  // The chain: ontologies, their types, and their relationships.
  const definedIn = new Map<string, string[]>();
  for (const o of schema.chain) for (const t of o.entityTypes) if (t.name) definedIn.set(t.name, [...(definedIn.get(t.name) ?? []), o.id]);
  const ontologies: ProfileOntology[] = [];
  const types: ProfileType[] = [];
  const relationships: ProfileRelationship[] = [];
  for (const o of schema.chain) {
    const own = o.entityTypes.filter((t) => typeof t.name === "string" && t.name);
    ontologies.push({
      id: o.id,
      version: o.version,
      extends: [...o.extends],
      ...(input.files?.get(o.id) ? { file: input.files.get(o.id)! } : {}),
      extendable: extendable.has(o.id),
      namespaces: [...new Set([...flattenNamespaces(o.namespaceTree).keys()].map(plainNamespace))].sort(),
      types: own.map((t) => t.name),
      relationships: Object.keys(o.relationships ?? {}),
    });
    for (const t of own) {
      const required = new Set(Array.isArray(t.schema?.required) ? t.schema.required : []);
      // Files of a type count toward the definition the chain uses; a shadowed duplicate counts none.
      const c = schema.types.get(t.name)?.ontology === o.id ? (count.get(t.name) ?? { kit: 0, notes: 0, entities: 0 }) : { kit: 0, notes: 0, entities: 0 };
      const f = fill.get(t.name);
      types.push({
        name: t.name,
        ontology: o.id,
        base: t.base ?? null,
        description: typeof t.description === "string" ? t.description : "",
        definedIn: definedIn.get(t.name) ?? [o.id],
        attributes: Object.keys(isObj(t.schema?.properties) ? t.schema.properties : {}).map((name) => ({ name, required: required.has(name), filled: f?.get(name) ?? 0 })),
        count: { kit: c.kit, notes: c.notes, entities: c.entities, total: c.kit + c.notes + c.entities },
      });
    }
    for (const [name, r] of Object.entries(o.relationships ?? {})) {
      // The ends that hold in the chain, which another of its ontologies may state.
      const { from, to } = schema.rels.get(name)!;
      relationships.push({ name, ontology: o.id, from, to, description: r.description ?? "", count: relCount.get(name) ?? 0 });
    }
  }

  // Generic links a typed relationship is on offer for, and those of them whose own document states which.
  const resolver = new LinkResolver(index);
  const stated: ProfileStated[] = [];
  let typable = 0;
  for (const l of links) {
    if (l.rel !== "relates-to") continue;
    const options = typedOptions(schema, l.from, l.to);
    if (!options.length) continue;
    typable++;
    const concept = l.file === undefined && l.target ? index.concepts.get(l.path) : undefined;
    const s = concept ? statedRelationship(resolver, concept, l.target!, options) : undefined;
    if (s) stated.push({ file: vaultPath(l.path), target: vaultPath(l.target!), from: l.from, to: l.to, rel: s.type, evidence: s.evidence });
  }
  stated.sort((a, b) => a.file.localeCompare(b.file) || a.target.localeCompare(b.target));

  const gaps = profileGaps(schema, items, links, input, vaultPath);
  const ledger = isObj(input.ledger) && Array.isArray(input.ledger.items) ? input.ledger.items.filter(isObj) : undefined;
  const status = (s: string[]) => ledger?.filter((i) => typeof i.status === "string" && s.includes(i.status)).length ?? 0;
  let total = 0;
  for (const n of relCount.values()) total += n;
  const relatesTo = relCount.get("relates-to") ?? 0;
  const used = new Set(types.filter((t) => t.count.total).map((t) => t.name));
  const defined = new Set(types.map((t) => t.name));
  const sortedPairs = [...pairs.values()].map((p, i) => ({ p, i })).sort((a, b) => b.p.count - a.p.count || a.i - b.i).map((x) => x.p);
  const undeclared = [...undeclaredFiles.values()].map((u, i) => ({ u, i })).sort((a, b) => b.u.files.length - a.u.files.length || a.i - b.i)
    .map(({ u }) => ({ from: u.from, rel: u.rel, to: u.to, count: u.files.length, files: [...u.files].sort() }));

  return {
    profileVersion: PROFILE_VERSION,
    generatedAt: isoSeconds(input.now ?? new Date()),
    ontologyId: input.ontologyId,
    ontologyVersion: corpus.get(input.ontologyId)?.version ?? "",
    ontologies,
    types,
    relationships,
    pairs: sortedPairs.map((p) => ({ from: p.from, rel: p.rel, to: p.to, count: p.count, kitCount: p.kitCount, declared: p.to === UNTYPED ? null : declaredLink(schema, p.rel, p.from, p.to) })),
    undeclared,
    stated,
    measures: {
      files: items.length,
      typesDefined: defined.size,
      typesUsed: used.size,
      relationshipsDefined: new Set(relationships.map((r) => r.name)).size,
      relationshipsUsed: relCount.size,
      links: total,
      relatesTo,
      relatesToShare: total ? round4(relatesTo / total) : 0,
      relatesToTypable: typable,
      relatesToStated: stated.length,
      relatesToUnstated: typable - stated.length,
      undeclaredLinks: undeclared.reduce((n, u) => n + u.count, 0),
      classUtilization: defined.size ? round4(used.size / defined.size) : 0,
      gapsOpen: gaps.length,
      ...(ledger ? { ledgerAccepted: status(["accepted", "applied"]), ledgerReverted: status(["reverted", "rejected"]), ledgerOpen: status(["added", "proposed"]) } : {}),
    },
    gaps,
    history: input.history ?? [],
  };
}

const NAMESPACE_GAP = "namespace:";

/** The key of a gap as the profile writes it. A ledger item for a namespace may hold the older spelling, with an underscore before the base type. */
function gapKey(key: string): string {
  return key.startsWith(NAMESPACE_GAP) ? `${NAMESPACE_GAP}${plainNamespace(key.slice(NAMESPACE_GAP.length))}` : key;
}

/**
 * What the ontology does not yet cover. Each gap names what to do:
 * `propose` an addition to an ontology the bundle may extend, or `fix` the
 * documents or the definitions. A key the ledger has settled is left out,
 * unless it is a fix.
 */
function profileGaps(
  schema: ChainSchema,
  items: Array<{ path: string; fm: Frontmatter; type: string }>,
  links: ProfileLink[],
  input: ProfileInput,
  vaultPath: (p: string) => string,
): ProfileGap[] {
  const out = new Map<string, ProfileGap & { where: string[] }>();
  const add = (key: string, what: string, where: string, action: ProfileGap["action"]) => {
    const g = out.get(key) ?? { key, what, action, count: 0, where: [] };
    g.where.push(where);
    out.set(key, g);
  };
  const chainIds = new Set(schema.chain.map((o) => o.id));
  const extendable = input.extendable ?? new Set<string>();
  // Documents of a type no ontology in the chain defines.
  for (const it of items) if (!schema.types.has(it.type)) add(`fix:type:${it.type}:undefined`, `entity type ${it.type} is used, and no ontology in the chain defines it`, vaultPath(it.path), "fix");
  // Namespaces the chain does not declare, on concepts that declare an ontology in the chain.
  for (const c of input.index.concepts.values()) {
    const ns = typeof c.frontmatter.namespace === "string" ? c.frontmatter.namespace : "";
    const oid = isObj(c.frontmatter.ontology) ? c.frontmatter.ontology.id : undefined;
    if (!ns || typeof oid !== "string" || !chainIds.has(oid) || schema.namespaces.has(plainNamespace(ns))) continue;
    // One gap for a namespace, whichever way its concepts spell it.
    add(`${NAMESPACE_GAP}${plainNamespace(ns)}`, `namespace ${plainNamespace(ns)}`, vaultPath(c.path), "propose");
  }
  // Typed links the chain does not declare: a proposal to widen the relationship when the ontology that declares it
  // may be extended and can name both types, else a fix.
  for (const l of links) {
    if (l.to === UNTYPED || declaredLink(schema, l.rel, l.from, l.to) !== false) continue;
    const owner = relationshipDecl(schema, l.rel)!.ontology;
    const sees = extendable.has(owner) && (() => {
      const v = visibleTypes(owner, input.corpus);
      return v.has(l.from) && v.has(l.to);
    })();
    add(`domain:${l.rel}:${l.from}->${l.to}`, `${l.rel} from ${l.from} to ${l.to}` + (sees || !extendable.has(owner) ? "" : `: ${owner} cannot name these types, so the link needs a relationship of an ontology that can`), l.file ?? vaultPath(l.path), sees ? "propose" : "fix");
  }
  // An entity type defined in more than one ontology of the chain: the last one is the one in use.
  const homes = new Map<string, string[]>();
  for (const o of schema.chain) for (const t of o.entityTypes) if (t.name) homes.set(t.name, [...(homes.get(t.name) ?? []), o.id]);
  for (const [name, hs] of homes) {
    if (hs.length < 2) continue;
    for (const o of hs) add(`fix:type:${name}:duplicate`, `entity type ${name} is defined in ${hs.join(" and ")}; the ${schema.types.get(name)!.ontology} definition is the one in use`, o, "fix");
  }
  const settled = new Set<string>();
  const ledgerItems = isObj(input.ledger) && Array.isArray(input.ledger.items) ? input.ledger.items.filter(isObj) : [];
  for (const i of ledgerItems) if (typeof i.key === "string" && typeof i.status === "string" && ["accepted", "applied", "reverted", "rejected"].includes(i.status)) settled.add(gapKey(i.key));
  return [...out.values()]
    .filter((g) => g.action === "fix" || !settled.has(g.key))
    .map((g) => ({ key: g.key, what: g.what, action: g.action, count: g.where.length }));
}
