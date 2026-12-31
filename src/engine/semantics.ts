// A concept against the ontology it names (§4.3, by ./ontology-rules), and
// advice on its namespace, its entities, and what discovery suggests. None of
// it changes the conformance level, which is a matter of the MIF schema.

import { citationAuthors } from "./citations";
import type { Diagnostic, Fix } from "./analyze";
import type { Frontmatter } from "./convert";
import { ENTITY_URN, referencedEntities, type EntityRecord } from "./entities";
import { discover, type Corpus, type DiscoveryHit, type OntologyDef } from "./ontology";
import { baseTypeOfRoot, plainNamespace } from "./namespace";
import { problemSeverity, rulesOf, type OntologyProblem } from "./ontology-rules";

/** Prefixes the spec reserves (§10.2). */
export const VISIBILITY_PREFIXES = ["_public", "_shared", "_local", "_system"] as const;

/** An ontology reference's `version` that means "the version of the definition loaded for this id" (MIF 1.5.0, §4.3). */
export const LATEST_ONTOLOGY_VERSION = "latest";

/**
 * The ontology reference a newly created concept carries. When the definition is loaded the reference
 * follows it (`version: latest`), so it does not go stale when the definition's version rises. When it is
 * not loaded there is nothing to follow, and the reference states no version.
 */
export function newOntologyReference(id: string, loaded: boolean): { id: string; version?: string } {
  return loaded ? { id, version: LATEST_ONTOLOGY_VERSION } : { id };
}

export interface SemanticContext {
  corpus: Corpus;
  /** Custom reserved prefixes from .mif/config.yaml `reserved_prefixes`. */
  reservedPrefixes: string[];
  /** Ids of `.mif/shared-agreements/<id>.yaml` files. */
  sharedAgreements: Set<string>;
  entities: Map<string, EntityRecord>;
  /** Ontology ids the remote catalog offers but are not loaded. */
  downloadable: Set<string>;
  /** Ontology assumed when a concept names none (for namespace hints only). */
  defaultOntology?: string;
  /**
   * Set when the bundle loads only the ontologies its vault uses: the cached
   * ontologies that were left out. A trait one of them defines is not
   * resolved, and the diagnostic says which one has it.
   */
  leftOut?: Corpus;
  /** Strict checks: what no ontology declares is an error. */
  strict?: boolean;
}

export interface SemanticReport {
  diagnostics: Diagnostic[];
  chain?: OntologyDef[];
  /** The ontology a concept declares (or the default used for hints). */
  ontologyId?: string;
  declared: boolean;
  discovery: DiscoveryHit[];
}

const info = (code: string, message: string, path: Array<string | number>, fixes: Fix[] = []): Diagnostic => ({ severity: "info", code, message, path, fixes });
const warn = (code: string, message: string, path: Array<string | number>, fixes: Fix[] = []): Diagnostic => ({ severity: "warning", code, message, path, fixes });

/** The `type_hint` that holds for a namespace: that of its path, or else of the nearest path above it that has one. */
function namespaceHint(ns: string, declared: ReadonlyMap<string, { type_hint?: string | null }>): { path: string; hint: string } | undefined {
  const parts = plainNamespace(ns).split("/");
  for (let i = parts.length; i > 0; i--) {
    const path = parts.slice(0, i).join("/");
    const hint = declared.get(path)?.type_hint;
    if (hint) return { path, hint };
  }
  return undefined;
}

export function semanticDiagnostics(fm: Frontmatter, body: string, path: string, ctx: SemanticContext): SemanticReport {
  const out: Diagnostic[] = [];
  const type = typeof fm.type === "string" ? fm.type : undefined;
  const ns = typeof fm.namespace === "string" ? fm.namespace : undefined;

  // --- ontology reference and chain --------------------------------------------------
  const ref = fm.ontology && typeof fm.ontology === "object" ? (fm.ontology as Record<string, unknown>) : undefined;
  const declaredId = typeof ref?.id === "string" ? ref.id : undefined;
  const ontologyId = declaredId ?? (ctx.defaultOntology && ctx.corpus.has(ctx.defaultOntology) ? ctx.defaultOntology : undefined);
  const rules = rulesOf(ctx.corpus);
  let chain: OntologyDef[] | undefined;
  const download = (id: string): Fix[] => (ctx.downloadable.has(id) ? [{ label: `Download ${id} from mif-spec.dev`, transform: "download-ontology", data: { id } }] : []);
  if (ontologyId && ctx.corpus.has(ontologyId)) {
    chain = rules.chain(ontologyId);
    if (rules.cyclic(ontologyId)) out.push(warn("ontology-chain", `Ontology '${ontologyId}' extends itself, directly or through another ontology.`, ["ontology"]));
    const missing = rules.missing(ontologyId);
    if (missing.length) {
      out.push(warn("ontology-chain", `Ontology '${ontologyId}' extends ${missing.map((m) => `'${m}'`).join(", ")}, not loaded here. What it does not declare is not reported, because the missing definition may declare it.`, ["ontology"], missing.flatMap(download)));
    }
  }

  // --- the ontology it names (§4.3) ------------------------------------------------------
  const fixesFor = (p: OntologyProblem): Fix[] => {
    if (p.code === "ontology-not-found") return download(declaredId!);
    if (p.code === "wrong-base-type") {
      const base = rules.types(declaredId!).get((fm.entity as { entity_type: string }).entity_type)!.base;
      return [{ label: `Set type to ${base}`, updates: { type: base } }];
    }
    if (p.code === "undeclared-namespace") {
      const near = [...rules.namespaces(declaredId!).keys()].filter((n) => n.split("/").length === 2 && (!type || n.startsWith(type))).slice(0, 4);
      return near.map((n) => ({ label: `Use ${n}`, updates: { namespace: n } }));
    }
    return [];
  };
  for (const p of rules.conceptProblems(fm, body)) out.push({ severity: problemSeverity(p.code, ctx.strict ?? false), code: p.code, message: p.message, path: p.path, fixes: fixesFor(p) });

  // --- namespace (§10) -------------------------------------------------------------------
  if (ns) {
    const root = ns.split("/")[0]!;
    const base = baseTypeOfRoot(root);
    if (root.startsWith("_") && !base && !(VISIBILITY_PREFIXES as readonly string[]).includes(root) && !ctx.reservedPrefixes.includes(root)) {
      out.push(info("namespace-reserved", `'${root}' uses the reserved underscore prefix but is not a known reserved namespace (§10.2).`, ["namespace"]));
    }
    if (base && type && base !== type) {
      out.push(warn("namespace-type", `Namespace '${ns}' is for ${base} concepts, but this one is ${type}.`, ["namespace"], [
        { label: `Set namespace root to ${type}`, updates: { namespace: [type, ...ns.split("/").slice(1)].join("/") } },
      ]));
    }
    if (root === "_shared") {
      const agreement = ns.split("/")[1];
      if (agreement && !ctx.sharedAgreements.has(agreement)) {
        out.push(info("namespace-shared", `'_shared/${agreement}' has no .mif/shared-agreements/${agreement}.yaml (§10.4).`, ["namespace"]));
      }
    }
    if (declaredId && ctx.corpus.has(declaredId) && type) {
      const held = namespaceHint(ns, rules.namespaces(declaredId));
      if (held && held.hint !== type) out.push(warn("namespace-type-hint", `${declaredId} marks '${held.path}' as ${held.hint}, but this concept is ${type}.`, ["namespace"]));
    }
  }

  // --- entity type (frontmatter `entity`) -------------------------------------------------
  const entity = fm.entity && typeof fm.entity === "object" ? (fm.entity as Record<string, unknown>) : undefined;
  const entityType = typeof entity?.entity_type === "string" ? entity.entity_type : undefined;
  // Entity types are checked only against an ontology the concept declares;
  // the default ontology drives namespace hints, not typing.
  const composed = entityType && declaredId ? rules.composed(declaredId, entityType) : undefined;
  if (composed) {
    // With an ontology of the chain missing, nobody can tell what it would define: `ontology-chain` says so.
    for (const t of rules.missing(declaredId!).length ? [] : composed.unresolved) {
      const holders = [...ctx.corpus.values(), ...(ctx.leftOut?.values() ?? [])].filter((d) => Object.prototype.hasOwnProperty.call(d.traits, t)).map((d) => `'${d.id}'`).sort();
      const message = `'${entityType}' uses trait '${t}', which no ontology of the chain of '${declaredId}' defines`;
      const undownloaded = [...ctx.downloadable].some((id) => !ctx.leftOut?.has(id));
      if (holders.length) out.push(warn("trait-unresolved", `${message}. Defined by ${holders.join(", ")}: the chain has to extend an ontology to use its traits (§10.8.7).`, ["entity", "entity_type"]));
      else if (undownloaded) out.push(info("trait-unresolved", `${message}; it may be in one not downloaded yet (MIF: Download all ontologies from the spec catalog).`, ["entity", "entity_type"]));
      else out.push(warn("trait-unresolved", `${message}.`, ["entity", "entity_type"]));
    }
    for (const c of composed.cycles) out.push(warn("trait-cycle", `Trait cycle: ${c}.`, ["entity", "entity_type"]));
  } else if (entityType && !declaredId) {
    out.push(info("entity-type-no-ontology", `Entity type '${entityType}' cannot be checked: the concept declares no ontology.`, ["entity"]));
  }

  // --- entity references (`entities[]`) ---------------------------------------------------
  for (const r of referencedEntities(fm)) {
    if (!ENTITY_URN.test(r.urn)) {
      out.push(info("entity-urn", `'${r.urn}' is not in the urn:mif:entity:<type>:<slug> form (Appendix C).`, ["entities", r.index]));
    } else if (!ctx.entities.has(r.urn)) {
      out.push(info("entity-unresolved", `No entity file for ${r.urn}.`, ["entities", r.index], [{ label: "Create the entity file", transform: "create-entity", data: { urn: r.urn, name: r.name, entityType: r.entityType } }] ));
    }
  }

  // --- citation authors given as entity references (§5.4.6) ---------------------------------
  for (const a of citationAuthors(fm)) {
    if (!ENTITY_URN.test(a.urn)) {
      out.push(info("entity-urn", `Citation author '${a.urn}' is not in the urn:mif:entity:<type>:<slug> form (Appendix C).`, a.path));
    } else if (!ctx.entities.has(a.urn)) {
      out.push(info("entity-unresolved", `No entity file for citation author ${a.urn}.`, a.path, [{ label: "Create the entity file", transform: "create-entity", data: { urn: a.urn, name: a.name, entityType: a.entityType } }]));
    }
  }

  // --- discovery (suggestions only) -------------------------------------------------------
  // A suggestion is shown as the plugin writes a namespace, whichever way the ontology spells it.
  const discovery = chain ? discover(chain, body, path).map((h) => ({ ...h, namespaces: [...new Set(h.namespaces.map(plainNamespace))] })) : [];
  const suggestNs = new Set(discovery.flatMap((h) => h.namespaces));
  if (suggestNs.size && !ns) {
    out.push(info("discovery-namespace", `Content suggests namespace ${[...suggestNs].slice(0, 3).join(", ")}.`, ["namespace"],
      [...suggestNs].slice(0, 3).map((n) => ({ label: `Set namespace to ${n}`, updates: { namespace: n } }))));
  }
  const suggestEntity = [...new Set(discovery.map((h) => h.entity).filter((e): e is string => !!e))];
  if (suggestEntity.length === 1 && !entityType) {
    const name = typeof fm.title === "string" ? fm.title : path.split("/").pop()!.replace(/\.md$/, "");
    out.push(info("discovery-entity", `Content suggests entity type '${suggestEntity[0]}'.`, ["entity"], [
      { label: `Mark as ${suggestEntity[0]}`, updates: { entity: { ...(entity ?? {}), name: entity?.name ?? name, entity_type: suggestEntity[0] } } },
    ]));
  }

  return { diagnostics: out, chain, ontologyId, declared: !!declaredId, discovery };
}


/**
 * Discovery hits worth showing: only suggestions that would change the
 * concept, and only listed in full when it still lacks a namespace or an
 * entity type (otherwise the panel offers them behind a link).
 */
export function usefulSuggestions(hits: DiscoveryHit[], namespace: string | undefined, entityType: string | undefined): { hits: DiscoveryHit[]; collapsed: boolean } {
  const useful = hits
    .map((h) => ({ ...h, namespaces: h.namespaces.filter((n) => namespace === undefined || plainNamespace(n) !== plainNamespace(namespace)), entity: h.entity === entityType ? undefined : h.entity }))
    .filter((h) => h.namespaces.length > 0 || h.entity !== undefined);
  return { hits: useful, collapsed: !!namespace && !!entityType };
}
