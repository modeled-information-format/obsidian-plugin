// The concepts of a bundle against the ontologies they name (§4.3): what
// needs more than one file. It finds what each relationship leads to, in the
// bundle, among its entities, and in the bundles it links to (§5.3.1), and
// reports what is wrong with the ontologies in use. ./ontology-rules decides
// what an ontology allows.

import type { Diagnostic } from "./analyze";
import { relationshipLine, type BundleConcept, type BundleIndex } from "./bundle";
import { RESERVED_FILENAMES, type Frontmatter } from "./convert";
import { fixedProblems, ontologyIdOf, problemSeverity, type OntologyProblem, type OntologyRules } from "./ontology-rules";
import { frontmatterRelationships, relativePathFrom, resolveTarget } from "./relationships";
import { loadYaml } from "./yaml11";

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

// --- entities ---------------------------------------------------------------------

/** A file of `.mif/entities/`: the entity it describes is named by its `id` and `type`, not by its path (§7.4). */
export interface EntityClaim {
  urn: string;
  /** The entity type, in lowercase with hyphens. */
  kind: string;
  file: string;
}

/** An entity type in lowercase with hyphens (§7.1): BoardGame is board-game. */
export const entityTypeToken = (name: string): string =>
  name.trim().replace(/([a-z0-9])(?=[A-Z])/g, "$1-").replace(/([A-Z])(?=[A-Z][a-z])/g, "$1-").replace(/[\s_]+/g, "-").toLowerCase();

/** The entity that a file of `.mif/entities/` describes, or undefined when it has no usable `id` and `type`. */
export function entityClaim(text: string, file: string): EntityClaim | undefined {
  let data: unknown;
  try {
    data = loadYaml(text);
  } catch {
    return undefined;
  }
  if (!isObj(data) || typeof data.id !== "string" || typeof data.type !== "string" || !data.id.trim() || !data.type.trim()) return undefined;
  const kind = entityTypeToken(data.type);
  return { urn: `urn:mif:entity:${kind}:${data.id.trim()}`, kind, file };
}

/** Why the text of a file in `.mif/entities/` does not describe the entity `urn`, or undefined when it does. */
export function entityFileFault(text: string, file: string, urn: string): string | undefined {
  const claim = entityClaim(text, file);
  if (!claim) return "it has no usable id and type";
  return claim.urn === urn ? undefined : `its id and type describe ${claim.urn}`;
}

/** The entity that a concept describes (§7.6). A short `entity_id` needs the entity type. */
export function describedEntity(fm: Frontmatter): string | undefined {
  const entity = isObj(fm.entity) ? fm.entity : {};
  const id = typeof entity.entity_id === "string" ? entity.entity_id.trim() : "";
  if (!id) return undefined;
  if (id.startsWith("urn:") || id.includes("://")) return id.startsWith("urn:mif:entity:") ? id : undefined;
  return typeof entity.entity_type === "string" && entity.entity_type.trim() ? `urn:mif:entity:${entityTypeToken(entity.entity_type)}:${id}` : undefined;
}

// --- linked bundles ----------------------------------------------------------------

/** A bundle that `.mif/config.yaml` links to, as declared. */
export interface LinkedBundleEntry {
  name: string;
  /** A path, relative to the bundle that declares it or absolute, or a URI. */
  location: string;
}

/** The concepts of a linked bundle. One that could not be read has none. */
export interface LinkedBundle {
  name: string;
  /** Its folder as a path from the bundle that links to it, such as "../harbors"; undefined when no path leads there. */
  root?: string;
  /** Its concepts, by their path in it. */
  concepts: Map<string, Frontmatter>;
  byId: Map<string, string>;
  /** Every file in it, by path. */
  files: ReadonlySet<string>;
}

export function linkedBundle(name: string, root: string | undefined, concepts: Iterable<[string, Frontmatter]>, files: Iterable<string> = []): LinkedBundle {
  const out: LinkedBundle = { name, ...(root === undefined ? {} : { root }), concepts: new Map(), byId: new Map(), files: new Set(files) };
  for (const [path, fm] of concepts) {
    out.concepts.set(path, fm);
    if (typeof fm.id === "string" && fm.id && !out.byId.has(fm.id.toLowerCase())) out.byId.set(fm.id.toLowerCase(), path);
  }
  return out;
}

/** What a target leads to in a linked bundle. Without `frontmatter`, it is a file or folder that is no concept. */
export interface LinkedTarget {
  bundle: string;
  path: string;
  frontmatter?: Frontmatter;
}

/** What the target of a relationship of the concept at `from` leads to in the bundles that its own links to, in the order declared. */
export function linkedTarget(linked: readonly LinkedBundle[], raw: string, from: string): LinkedTarget | undefined {
  const res = resolveTarget(raw, from);
  if (res.kind === "concept-urn") {
    const holder = linked.find((b) => b.byId.has(res.id!));
    const path = holder?.byId.get(res.id!);
    return holder && { bundle: holder.name, path: path!, frontmatter: holder.concepts.get(path!)! };
  }
  if (res.kind !== "path" && res.kind !== "external") return undefined;
  const at = relativePathFrom(raw, from);
  if (at === undefined) return undefined;
  for (const b of linked) {
    if (b.root === undefined || (at !== b.root && !at.startsWith(`${b.root}/`))) continue;
    const path = at.slice(b.root.length + 1);
    const frontmatter = b.concepts.get(path);
    if (frontmatter) return { bundle: b.name, path, frontmatter };
    if (b.files.has(path) || [...b.files].some((f) => path === "" || f.startsWith(`${path}/`))) return { bundle: b.name, path };
  }
  return undefined;
}

/** The `linked_bundles` of a bundle's configuration. A problem in its form makes the configuration unusable; a name that is there twice does not. */
export function linkedBundleEntries(config: unknown): { entries: LinkedBundleEntry[]; malformed: string[]; repeated: string[] } {
  const raw = isObj(config) ? config.linked_bundles : undefined;
  const entries: LinkedBundleEntry[] = [];
  const malformed: string[] = [];
  const repeated: string[] = [];
  if (raw === undefined || raw === null) return { entries, malformed, repeated };
  if (!Array.isArray(raw)) return { entries, malformed: ["/linked_bundles: must be a list"], repeated };
  raw.forEach((e: unknown, i) => {
    const at = `/linked_bundles/${i}`;
    if (!isObj(e) || typeof e.name !== "string" || typeof e.location !== "string") return void malformed.push(`${at}: must have a name and a location, both text`);
    if (!/^[a-z0-9][a-z0-9-]*$/.test(e.name)) return void malformed.push(`${at}/name: must be in lowercase with hyphens`);
    if (!e.location) return void malformed.push(`${at}/location: must not be empty`);
    const extra = Object.keys(e).find((k) => k !== "name" && k !== "location");
    if (extra !== undefined) return void malformed.push(`${at}: must NOT have additional properties ('${extra}')`);
    if (entries.some((x) => x.name === e.name)) return void repeated.push(`${at}: the name '${e.name}' is declared more than once`);
    entries.push({ name: e.name, location: e.location });
  });
  return { entries, malformed, repeated };
}

/** Whether a file name in a linked bundle can be a concept. */
export const isConceptFile = (path: string): boolean => path.endsWith(".md") && !RESERVED_FILENAMES.has(path.split("/").pop()!);

// --- the check ----------------------------------------------------------------------

export interface BundleOntologyInput {
  index: BundleIndex;
  rules: OntologyRules;
  entities: readonly EntityClaim[];
  linked: readonly LinkedBundle[];
  strict: boolean;
}

/** A problem of the bundle, or of an ontology in use, and not of one concept. */
export interface BundleProblem extends OntologyProblem {
  severity: "error" | "warning";
  ontology?: string;
}

export interface BundleOntologyReport {
  /** By bundle path: what is wrong with the relationships of a concept. */
  concepts: Map<string, Diagnostic[]>;
  bundle: BundleProblem[];
}

const RESERVED_URNS = ["urn:mif:entity:", "urn:mif:agent:", "urn:mif:activity:", "urn:mif:conversation:", "urn:mif:vector:", "urn:mif:bundle:"];

/** What a relationship target of the concept at `from` leads to: see FindTarget. */
function finder(input: BundleOntologyInput, claims: ReadonlyMap<string, Frontmatter[]>) {
  const { index, linked } = input;
  const configUsable = index.registry.declared !== null;
  /** What holds when the bundle has no such target: without a usable configuration, nobody can tell what the linked bundles hold. */
  const absent = configUsable ? undefined : {};
  return (raw: string, from: string): Frontmatter | undefined => {
    const target = raw.trim();
    if (target.startsWith("urn:mif:entity:")) {
      const by = claims.get(target);
      return by && (by.length === 1 ? by[0] : {});
    }
    const res = resolveTarget(target, from);
    /** A file that is no concept, or a folder, is there, and is not judged. */
    const elsewhere = () => {
      const there = linkedTarget(linked, target, from);
      return there && (there.frontmatter ?? {});
    };
    if (res.kind === "concept-urn") {
      const own = index.byId.get(res.id!);
      return own === undefined ? (elsewhere() ?? absent) : index.concepts.get(own)!.frontmatter;
    }
    if (res.kind === "other-urn") return target.startsWith("urn:mif:") && !RESERVED_URNS.some((p) => target.startsWith(p)) ? undefined : {};
    if (res.kind === "path") {
      const path = res.bundlePath!;
      const concept = index.concepts.get(path);
      if (concept) return concept.frontmatter;
      if (index.files.has(path) || path === "" || path.startsWith(".mif/") || [...index.files].some((f) => f.startsWith(`${path}/`))) return elsewhere() ?? {};
      return elsewhere();
    }
    // A path that leaves the bundle: only a bundle that it links to is read.
    return relativePathFrom(target, from) === undefined ? {} : (elsewhere() ?? absent);
  };
}

/** What claims each entity: a file of its own, or a concept of this bundle that describes it. Linked bundles are not searched for entities. */
function entityClaims(input: BundleOntologyInput): { claims: Map<string, Frontmatter[]>; files: Map<string, string[]> } {
  const claims = new Map<string, Frontmatter[]>();
  const files = new Map<string, string[]>();
  const claim = (urn: string, fm: Frontmatter, file: string) => {
    claims.set(urn, [...(claims.get(urn) ?? []), fm]);
    files.set(urn, [...(files.get(urn) ?? []), file]);
  };
  for (const e of input.entities) claim(e.urn, { entity: { entity_type: e.kind } }, e.file);
  for (const c of input.index.concepts.values()) {
    const urn = describedEntity(c.frontmatter);
    if (urn) claim(urn, c.frontmatter, c.path);
  }
  return { claims, files };
}

function relationshipDiagnostics(input: BundleOntologyInput, c: BundleConcept, find: ReturnType<typeof finder>): Diagnostic[] {
  const { index, rules, strict } = input;
  return rules.relationshipProblems(c.frontmatter, frontmatterRelationships(c.frontmatter), index.registry.declared, (target) => find(target, c.path)).map((p) => ({
    severity: problemSeverity(p.code, strict),
    code: p.code,
    message: p.message,
    path: p.path,
    line: relationshipLine(c, p.path[1] as number),
    fixes: [],
  }));
}

/** What would be wrong with the relationships of a concept if the bundle held it as it is given here. */
export function checkConceptRelationships(input: BundleOntologyInput, concept: BundleConcept): Diagnostic[] {
  if (ontologyIdOf(concept.frontmatter) === undefined) return [];
  const { index } = input;
  const byId = new Map(index.byId);
  if (typeof concept.frontmatter.id === "string") byId.set(concept.frontmatter.id.toLowerCase(), concept.path);
  const held = { ...input, index: { ...index, byId, concepts: new Map(index.concepts).set(concept.path, concept) } };
  return relationshipDiagnostics(held, concept, finder(held, entityClaims(held).claims));
}

/** Everything the bundle holds against the ontologies its concepts name, but for what each concept shows on its own (`OntologyRules.conceptProblems`). */
export function checkBundleOntologies(input: BundleOntologyInput): BundleOntologyReport {
  const { index, rules, strict } = input;
  const report: BundleOntologyReport = { concepts: new Map(), bundle: [] };
  const add = (p: OntologyProblem, ontology?: string) => report.bundle.push({ ...p, severity: problemSeverity(p.code, strict), ...(ontology === undefined ? {} : { ontology }) });
  if (!index.concepts.size) {
    add({ code: "no-records", path: ["records"], message: "There is no concept to check." });
    return report;
  }
  if (!rules.size) {
    add({ code: "no-ontologies", path: ["ontologies"], message: "There is no ontology to check against." });
    return report;
  }

  const { claims, files } = entityClaims(input);
  for (const [urn, by] of [...files].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (by.length > 1) add({ code: "repeated-entity", path: [urn], message: `Several files claim this entity, so no relationship to it is judged: ${[...by].sort().join(", ")}.` });
  }

  const find = finder(input, claims);
  const used = new Set<string>();
  const named = new Set<string>();
  for (const c of index.concepts.values()) {
    const id = ontologyIdOf(c.frontmatter);
    if (id === undefined) continue;
    named.add(id);
    for (const def of rules.chain(id)) used.add(def.id);
    const problems = relationshipDiagnostics(input, c, find);
    if (problems.length) report.concepts.set(c.path, problems);
  }
  for (const id of [...used].sort()) for (const p of rules.ontologyProblems(id)) add(p, id);
  for (const p of declarationProblems(index.registry.declarations, rules, named)) add(p);
  return report;
}

/**
 * okf_validate._declaration_problems: each type that .mif/config.yaml declares and that states what does not hold
 * (§8.2), by itself or together with an ontology that a concept names. Such a problem is one of that file, so it names
 * no ontology, and its place starts with the number of the declaration.
 */
function declarationProblems(declarations: BundleIndex["registry"]["declarations"], rules: OntologyRules, named: ReadonlySet<string>): OntologyProblem[] {
  const out: OntologyProblem[] = [];
  declarations.forEach(({ type, stated }, i) => {
    const path = ["relationship_types", i];
    for (const [field, reason] of fixedProblems(type, { ...stated })) out.push({ code: "fixed-core-type", path: [...path, field], message: reason });
    // An ontology that is wrong alone has the problem itself.
    const others = [...named].sort().filter((id) => rules.relationshipNames(id).has(type) && !rules.contradicts(id, type));
    const by = ["", ...others].find((id) => rules.contradicts(id, type, stated));
    if (by === undefined) return;
    const also = by ? ` The ontology '${by}' states the other field.` : "";
    out.push({ code: "inverse-of-symmetric", path: [...path, stated.inverse === undefined ? "symmetric" : "inverse"], message: `'${type}' is symmetric, so it is its own inverse (§8.2).${also}` });
  });
  return out;
}

/** A problem of the bundle in one line, for the places that list problems of its files. */
export function bundleProblemText(p: BundleProblem): string {
  const place = p.path.join(".");
  // A place that starts with `relationship_types` is in the configuration of the bundle.
  const where = p.ontology !== undefined ? `Ontology '${p.ontology}', ` : p.path[0] === "relationship_types" ? ".mif/config.yaml, " : "";
  return `${where}${place}: ${p.message} (${p.code})`;
}
