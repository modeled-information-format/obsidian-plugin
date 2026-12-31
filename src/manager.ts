// The plugin's model of the vault: which files belong to a MIF bundle, the
// latest analysis of each, each bundle's relationship index, and every
// write the plugin makes. All writes go through the engine's
// format-preserving writer.

import { Events, MarkdownView, Notice, TFile, TFolder, Vault, type App, type TAbstractFile } from "obsidian";

import {
  scalarText,
  accessFields,
  accessKey,
  stripAccessFields,
  conceptPath,
  styledTarget,
  supersedingConceptText,
  addRelationship,
  exportPath,
  roundtripDrift,
  serializeJsonLd,
  staleExports,
  analyze,
  applyEdit,
  applyTextFix,
  citationMirrorDiagnostics,
  hasCitationSection,
  hasProcessSettings,
  syncCitations,
  buildIndex,
  buildRegistry,
  bundleDiagnostics,
  detectRewrites,
  frontmatterRelationships,
  isoSeconds,
  legacySigns,
  loadYaml,
  malformedMirrorLines,
  migrateConcept,
  migratedPath,
  mirrorDrift,
  removeRelationship,
  RESERVED_FILENAMES,
  resolveTarget,
  retarget,
  syncMirror,
  titleForTarget,
  toBundleConcept,
  toLf,
  updateFrontmatter,
  updateRelationship,
  validateBundleConfig,
  WriteError,
  memoSource,
  validityOf,
  buildKeywordIndex,
  contextLine,
  expandRows,
  EXPAND_TEXT,
  idFromUrn,
  isConceptFile,
  isHistory,
  keywordPassage,
  keywordRank,
  openingText,
  processSettings,
  titleOf,
  type KeywordIndex,
  type KeywordPassage,
  type Related,
  type RelatedEdge,
  type Analysis,
  type ConceptValidity,
  type ValiditySource,
  type BundleConcept,
  type BundleIndex,
  type Diagnostic,
  type Fix,
  type Frontmatter,
  type LegacySigns,
  type Namespaces,
  type Registry,
  type RelationshipInput,
  parseEntityFile,
  renderEntityFile,
  semanticDiagnostics,
  freshness,
  temporalDiagnostics,
  overrideRetrieval,
  resolveRetrieval,
  selectOntologies,
  type OntologyScope,
  type OntologySelection,
  type RetrievalSource,
  RETRIEVAL_KEY_NAMES,
  vaultBlockOf,
  writeRetrievalBlock,
  type RetrievalKey,
  type OverriddenRetrieval,
  type RetrievalResolution,
  type RetrievalValue,
  type RetrievalValues,
  type BundleSetting,
  type AccessCleanRow,
  type BlockCleanRow,
  parseMarkdown,
  type AccessEntry,
  type Freshness,
  type LocalAccess,
  type Corpus,
  type EntityRecord,
  type OntologyDef,
  type SemanticReport,
  bundleProblemText,
  checkBundleOntologies,
  describedEntity,
  checkConceptRelationships,
  entityClaim,
  entityFileFault,
  entityTypeToken,
  linkedBundle,
  linkedBundleEntries,
  linkedTarget,
  pathOutside,
  rulesOf,
  type BundleProblem,
  type EntityClaim,
  type LinkedBundle,
  type LinkedTarget,
} from "./engine";
import { frontmatterOf, isLinkedConcept, readLinkedBundles, systemDisk, type Disk, type LinkedSource } from "./linkedBundles";
import { AccessStore, type AccessSummary } from "./accessStore";
import { TitleModal } from "./modals";
import type { OntologyStore } from "./ontologyStore";
import type { MifSettings } from "./settings";

export interface FileAnalysis extends Analysis {
  path: string;
  root: string;
  legacy?: LegacySigns;
  /** The markdown body, for concepts. */
  body?: string;
}

export interface BundleInfo {
  root: string;
  namespaces?: Namespaces;
  registry: Registry;
  /** Problems with .mif/config.yaml, .mif/ontologies, or .mif/entities. */
  configIssues: string[];
  index?: BundleIndex;
  /** Definitions from the bundle's own .mif/ontologies/. */
  localOntologies: OntologyDef[];
  /** The ontologies the bundle works with: its own files and, by its ontologyScope setting, all or some of the download cache. */
  corpus: Corpus;
  /** How the corpus was chosen: what is loaded and why, and which cached ontologies the scope left out. */
  ontologies?: OntologySelection;
  reservedPrefixes: string[];
  sharedAgreements: Set<string>;
  /** Entities from .mif/entities/, by urn. */
  entities: Map<string, EntityRecord>;
  /** The files of .mif/entities/, by the entity that each says it describes. */
  entityClaims: EntityClaim[];
  /** The bundles it links to, with their concepts as last read. */
  linked: LinkedSource[];
  /** `linked`, ready to look targets up in; built when it is asked for. */
  linkedIndex?: LinkedBundle[];
  /** The entities that its concepts describe themselves, by URN. */
  described: Set<string>;
  /** What is wrong with the ontologies in use, and entities that several files claim. */
  ontologyProblems: BundleProblem[];
  /** `obsidian_mif` of .mif/config.yaml as it was read, when the file has it: the retrieval settings the bundle carries. */
  vaultBlock?: unknown;
}

interface FileState {
  analysis: Analysis;
  root: string;
  concept: BundleConcept | null;
  legacy: LegacySigns | null;
  semantic?: SemanticReport;
}

const RENAME_QUIET_MS = 1500;
/** Cap on waiting for Obsidian's link updater when it updates links itself. */
const RENAME_MAX_WAIT_AUTO_MS = 10_000;
/** Cap when Obsidian may ask first ("Automatically update internal links" not reported as on). */
const RENAME_MAX_WAIT_PROMPT_MS = 60_000;
/** Delay before re-checking renamed notes for damage. */
const RENAME_VERIFY_MS = 3000;

interface RenameBatch {
  /** Each bundle's index from before the first rename in the burst. */
  snapshot: Map<string, BundleIndex | undefined>;
  moves: Array<[string, string]>;
  timer: number;
  started: number;
  /** Vault paths (after the move) that Obsidian's link updater should rewrite. */
  expected: Set<string>;
  /** Vault paths written by something other than this plugin since the burst began. */
  external: Set<string>;
}

const MD_LINK = /\[[^\]]*\]\(([^)]+)\)/g;

/** Where Obsidian resolves a markdown link: "/x" from the vault root, else from the note's folder. */
function obsidianLinkPath(target: string, from: string): string | null {
  let t = target.trim().replace(/^<|>$/g, "").split("#")[0]!;
  if (!t || /^[a-z][a-z0-9+.-]*:/i.test(t)) return null;
  try {
    t = decodeURI(t);
  } catch {
    // keep as written
  }
  const dir = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
  const parts: string[] = [];
  for (const seg of (t.startsWith("/") ? t : `${dir}/${t}`).split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (!parts.length) return null;
      parts.pop();
    } else parts.push(seg);
  }
  const path = parts.join("/");
  return path.endsWith(".md") ? path : `${path}.md`;
}

type ManagedFix = Fix | (Fix & { dismiss: true; path: Array<string | number> });

const getIn = (obj: unknown, path: Array<string | number>) =>
  path.reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string | number, unknown>)[k] : undefined), obj);

const describeLegacy = (s: LegacySigns) =>
  [
    s.memoryExtension && "`.memory.md` file name",
    s.wikilinkRelationships && `${s.wikilinkRelationships} wiki-link relationship${s.wikilinkRelationships > 1 ? "s" : ""}`,
    s.snakeCaseFields.length && `0.1 field names in ${s.snakeCaseFields.join(", ")}`,
    s.slugId && "a slug id",
  ].filter(Boolean).join(", ");

const linkedOf = (info: BundleInfo): LinkedBundle[] => (info.linkedIndex ??= info.linked.map((s) => linkedBundle(s.name, s.root, s.concepts, s.files)));

/** `general` without what `own` says too: one problem of one relationship is reported once, by the check that knows more. */
function withoutRepeats(general: readonly Diagnostic[], own: readonly Diagnostic[]): Diagnostic[] {
  const said = (code: string, d: Diagnostic) => own.some((o) => o.code === code && o.path[1] === d.path[1]);
  return general.filter((d) => !(d.code === "broken-target" && said("missing-target", d)) && !(d.code === "undeclared-type" && said("undeclared-relationship", d)));
}

/**
 * What an error is about: its code and its place, without the position of a
 * list entry, which moves when an entry before it is removed. The message is
 * left out: it names other fields, such as a title, that a repair may change.
 */
const errorKey = (d: Diagnostic): string => [d.code, ...d.path.map((k) => (/^\d+$/.test(String(k)) ? "#" : String(k)))].join("\n");

/** Errors that end the ontology check of a concept, so that others show only once they are repaired. */
const ENDS_CHECK: ReadonlySet<string> = new Set(["ontology-not-found", "unknown-type"]);

export class MifManager extends Events {
  private readonly files = new Map<string, FileState>();
  private bundles = new Map<string, BundleInfo>();
  /** Bundle-wide diagnostics by vault path. */
  private bundleDiags = new Map<string, Diagnostic[]>();
  /** Values Obsidian rewrote out from under MIF (Spike B), per file. */
  private readonly rewrites = new Map<string, Diagnostic[]>();
  /** Files the user has typed into since their last save (Sync mode). */
  /** Notes with an edit that is not stamped yet, by the number of the last one. */
  private readonly dirty = new Map<string, number>();
  private edits = 0;
  /** Whether a note has changed since the indexes were built. */
  private indexBehind = false;
  private readonly stampTimers = new Map<string, number>();
  /** Files whose stamp waits until the user stops editing them (Sync mode). */
  private readonly pendingStamps = new Set<string>();
  /** EmbeddingReferences waiting for their note to stop being edited, by path. */
  private readonly pendingEmbeddings = new Map<string, Record<string, unknown>>();
  /** Text of each file the plugin last wrote, to ignore its own modify events. */
  private readonly ownWrites = new Map<string, string>();
  private scans = 0;
  /** The file system beside the vault, for a linked bundle outside it. */
  disk: () => Disk | undefined = () => systemDisk(this.app);
  /** How long the last rebuild of the indexes took, in ms. */
  private rebuildTook = 0;
  private indexTimer = 0;
  private renameBatch?: RenameBatch;

  /** Each bundle index's keyword indexes, without and with context lines, built when a search first needs one. */
  private readonly keywordIndexes = new WeakMap<BundleIndex, { plain?: KeywordIndex; context?: KeywordIndex }>();

  /** What this device knows of how often and how lately each concept was read; kept beside the bundle, never in a note. */
  readonly access: AccessStore;

  constructor(private readonly app: App, private settings: () => MifSettings, readonly store?: OntologyStore) {
    super();
    this.access = new AccessStore(() => this.app.vault.adapter, (event, detail) => this.debug(event, detail));
  }

  /** Developer log, only with Developer commands on. Written outside the vault index. */
  debug(event: string, detail: Record<string, unknown> = {}): void {
    if (!this.settings().showDevCommands) return;
    const line = `${new Date().toISOString()} ${event} ${JSON.stringify(detail)}\n`;
    console.debug("MIF", event, detail);
    const adapter = this.app.vault.adapter as { append?: (p: string, d: string) => Promise<void> };
    void adapter.append?.(`${this.app.vault.configDir}/plugins/mif/debug.log`, line).catch(() => undefined);
  }

  private mirrorLines(text: string): string[] {
    const body = text.slice(text.indexOf("\n---", 4) + 4);
    return body.split("\n").filter((l) => /^-\s+\S+\s+\[/.test(l.trim()));
  }

  // --- membership -------------------------------------------------------------

  /** The bundle root a file belongs to, or null if it is not MIF territory. */
  rootFor(path: string): string | null {
    if (!path.endsWith(".md")) return null;
    if (RESERVED_FILENAMES.has(path.split("/").pop() ?? "")) return null;
    return this.rootContaining(path);
  }

  /** Deepest bundle root containing a path, ignoring file type. */
  private rootContaining(path: string): string | null {
    const s = this.settings();
    if (s.excludedFolders.some((f) => path === f || path.startsWith(`${f}/`))) return null;
    let best: string | null = null;
    for (const root of s.bundleRoots) {
      if ((root === "" || path.startsWith(`${root}/`)) && (best === null || root.length > best.length)) best = root;
    }
    return best;
  }

  toBundlePath(root: string, vaultPath: string): string {
    return root ? vaultPath.slice(root.length + 1) : vaultPath;
  }

  toVaultPath(root: string, bundlePath: string): string {
    return root ? `${root}/${bundlePath}` : bundlePath;
  }

  bundleRoots(): string[] {
    return [...this.bundles.keys()];
  }

  bundleInfo(root: string): BundleInfo | undefined {
    return this.bundles.get(root);
  }

  /** What is wrong with a bundle's ontologies and entities, one line each. */
  ontologyIssues(root: string): Array<{ severity: "error" | "warning"; text: string }> {
    const info = this.bundles.get(root);
    if (!info) return [];
    const at = root ? `${root}: ` : "";
    // A file of the bundle's own is named with its configuration; one from the cache only where a concept uses it.
    const used = new Set([...this.declaredOntologies(root)].flatMap((id) => rulesOf(info.corpus).chain(id)));
    const files = [...used].filter((d) => !info.localOntologies.includes(d)).flatMap((d) => d.problems ?? []);
    return [...files.map((p) => ({ severity: "error" as const, text: `${at}${p}` })), ...info.ontologyProblems.map((p) => ({ severity: p.severity, text: `${at}${bundleProblemText(p)}` }))];
  }

  /** What the target of a relationship leads to in a bundle that this one links to. */
  linkedTargetOf(root: string, target: string, from: string): LinkedTarget | undefined {
    const info = this.bundles.get(root);
    return info && linkedTarget(linkedOf(info), target, from);
  }

  async loadBundles(): Promise<void> {
    // Built aside and swapped in whole, so a reader never sees a bundle half loaded; each keeps its index until
    // the next rebuild.
    const next = new Map<string, BundleInfo>();
    for (const root of this.settings().bundleRoots) {
      const configPath = `${root ? `${root}/` : ""}.mif/config.yaml`;
      const info: BundleInfo = {
        root, configIssues: [], registry: buildRegistry(null), localOntologies: [], corpus: new Map(),
        reservedPrefixes: [], sharedAgreements: new Set(), entities: new Map(), entityClaims: [], linked: [], described: new Set(), ontologyProblems: [],
      };
      // .mif/ is a dot-folder Obsidian does not index, so read through the adapter.
      if (await this.app.vault.adapter.exists(configPath)) {
        try {
          const config = loadYaml(await this.app.vault.adapter.read(configPath)) as { namespaces?: Namespaces; reserved_prefixes?: unknown } | null;
          info.vaultBlock = vaultBlockOf(config);
          if (Array.isArray(config?.reserved_prefixes)) {
            info.reservedPrefixes = config.reserved_prefixes
              .map((p) => (typeof p === "string" ? p : (p as { prefix?: unknown })?.prefix))
              .filter((p): p is string => typeof p === "string");
          }
          // What is wrong with `linked_bundles` is said once, in the plain words of linkedBundleEntries below, although the schema checks it too.
          info.configIssues = validateBundleConfig(config ?? {}).filter((i) => !i.path.startsWith("/linked_bundles")).map((i) => `${configPath}${i.path === "/" ? "" : i.path}: ${i.message}`);
          const links = linkedBundleEntries(config);
          info.configIssues.push(...links.malformed.map((m) => `${configPath}${m}`));
          info.namespaces = config?.namespaces;
          // Like okf_validate: a malformed config does not opt the bundle in, and nobody can tell what it declares.
          const usable = !info.configIssues.length;
          info.registry = buildRegistry(usable ? (config as never) : null);
          if (!usable) info.registry.declared = null;
          info.configIssues.push(...info.registry.errors, ...links.repeated.map((m) => `${configPath}${m}`));
          if (usable && links.entries.length) {
            const read = await readLinkedBundles(this.app, root, links.entries, this.disk(), this.settings().linkedFolders);
            info.linked = read.sources;
            info.configIssues.push(...read.problems.map((m) => `${configPath}: ${m}`));
          }
          // After the registry: a wrong retrieval setting is reported, and does not undo the bundle's relationship types.
          info.configIssues.push(...resolveRetrieval(this.settings(), info.vaultBlock).problems.map((p) => `${configPath}${p.path}: ${p.message}`));
          // Only a section that is there can be wrong: a bundle without processes needs none.
          if (hasProcessSettings(info.vaultBlock)) info.configIssues.push(...processSettings(info.vaultBlock).problems.map((p) => `${configPath}${p.path}: ${p.message}`));
        } catch (err) {
          info.configIssues = [`${configPath}: ${(err as Error).message}`];
          info.registry.declared = null;
        }
      }
      await this.loadBundleSemantics(info);
      const before = this.bundles.get(root);
      info.index = before?.index;
      info.ontologyProblems = before?.ontologyProblems ?? [];
      next.set(root, info);
    }
    this.bundles = next;
    await this.access.load([...next.keys()]);
  }

  /**
   * Re-read every bundle's .mif files (configuration, ontologies, shared agreements, and entities) and rebuild the
   * indexes from the notes already read. Obsidian reports no change in a dot-folder, so this is the only way an edit
   * there reaches the bundle short of a rescan, which also re-reads every note.
   */
  async reloadBundleFiles(): Promise<void> {
    await this.loadBundles();
    for (const [path, state] of this.files) state.semantic = this.semanticFor(state, path);
    this.rebuildIndexes();
  }

  /** .mif/ontologies, .mif/shared-agreements, and .mif/entities for one bundle. */
  private async loadBundleSemantics(info: BundleInfo): Promise<void> {
    const adapter = this.app.vault.adapter;
    const mif = `${info.root ? `${info.root}/` : ""}.mif`;
    if (this.store) {
      const local = await this.store.loadBundleLocal(info.root);
      info.localOntologies = local.defs;
      info.configIssues.push(...local.errors);
      this.selectCorpus(info);
    }
    if (await adapter.exists(`${mif}/shared-agreements`)) {
      for (const f of (await adapter.list(`${mif}/shared-agreements`)).files) {
        const m = /([^/]+)\.ya?ml$/.exec(f);
        if (m) info.sharedAgreements.add(m[1]!);
      }
    }
    info.entities = new Map();
    info.entityClaims = [];
    const walk = async (dir: string): Promise<string[]> => {
      if (!(await adapter.exists(dir))) return [];
      const listed = await adapter.list(dir);
      return [...listed.files, ...(await Promise.all(listed.folders.map(walk))).flat()];
    };
    for (const f of (await walk(`${mif}/entities`)).filter((p) => /\.ya?ml$/.test(p))) {
      const text = await adapter.read(f);
      const claim = entityClaim(text, f);
      if (claim) info.entityClaims.push(claim);
      const { entity, error } = parseEntityFile(text, f);
      if (error) info.configIssues.push(error);
      if (entity) info.entities.set(entity.urn, entity);
      if (entity && !claim) info.configIssues.push(`${f}: has no usable id and type, so no relationship finds this entity`);
    }
  }

  /** The ontology ids the concepts of a bundle declare. */
  private declaredOntologies(root: string): Set<string> {
    const out = new Set<string>();
    for (const state of this.files.values()) {
      if (state.root !== root || !state.analysis.isConcept) continue;
      const id = (state.analysis.frontmatter?.ontology as { id?: unknown } | undefined)?.id;
      if (typeof id === "string" && id) out.add(id);
    }
    return out;
  }

  /**
   * Choose a bundle's corpus by its ontologyScope setting; returns whether the set of definitions changed.
   * `also`: ontology ids to count as declared besides those of the notes already read.
   */
  private selectCorpus(info: BundleInfo, also: string[] = []): boolean {
    if (!this.store) return false;
    // The bundle may not be among the loaded ones yet, so its settings are resolved from the block it carries.
    const scope = resolveRetrieval(this.settings(), info.vaultBlock).values.ontologyScope;
    const selection = selectOntologies({
      scope,
      local: info.localOntologies,
      cached: this.store.cached(),
      declared: [...this.declaredOntologies(info.root), ...also],
      defaultOntology: this.settings().defaultOntology || undefined,
    });
    const before = info.corpus;
    const same = before.size === selection.corpus.size && [...selection.corpus].every(([id, def]) => before.get(id) === def);
    info.ontologies = selection;
    if (!same) info.corpus = selection.corpus;
    return !same;
  }

  /**
   * With scope "vault" a bundle's corpus follows what its concepts declare: choose it again from the notes
   * as they are now, and check again the concepts of a bundle whose corpus changed.
   */
  private followDeclared(): void {
    for (const info of this.bundles.values()) {
      if (info.ontologies?.scope !== "vault" || !this.selectCorpus(info)) continue;
      for (const [path, state] of this.files) if (state.root === info.root) state.semantic = this.semanticFor(state, path);
    }
  }

  /** Re-derive every bundle's corpus from the store (after a download, or a change of scope). */
  refreshCorpora(): void {
    if (!this.store) return;
    for (const info of this.bundles.values()) this.selectCorpus(info);
    this.recomputeSemantics();
  }

  /**
   * Which ontologies a bundle has loaded and why, which cached ones its scope left out, and where the
   * scope setting comes from.
   */
  ontologyStatus(root: string): { scope: OntologyScope; source: RetrievalSource; selection: OntologySelection } | undefined {
    const info = this.bundles.get(root);
    if (!info) return undefined;
    const setting = this.retrieval(root).settings.ontologyScope;
    // Chosen again from the notes as they are, so the reasons are current; the corpus in use is the one last chosen.
    const selection = selectOntologies({
      scope: info.ontologies?.scope ?? setting.value,
      local: info.localOntologies,
      cached: this.store?.cached() ?? new Map<string, OntologyDef>(),
      declared: this.declaredOntologies(root),
      defaultOntology: this.settings().defaultOntology || undefined,
    });
    return { scope: selection.scope, source: setting.source, selection };
  }

  /** Ontology ids concepts declare that no corpus has yet. */
  missingOntologies(): string[] {
    const missing = new Set<string>();
    const def = this.settings().defaultOntology;
    for (const info of this.bundles.values()) if (def && !info.corpus.has(def)) missing.add(def);
    for (const state of this.files.values()) {
      const id = (state.analysis.frontmatter?.ontology as { id?: unknown } | undefined)?.id;
      const info = this.bundles.get(state.root);
      if (typeof id === "string" && info && !info.corpus.has(id)) missing.add(id);
    }
    return [...missing];
  }

  /** The mif-spec.dev catalog's canonical address for an ontology definition, when it is the one the catalog publishes. */
  ontologyAddress(def: { id: string; sha256?: string }): string | undefined {
    return this.store?.canonicalAddress(def);
  }

  /** Whether the known catalog lists an ontology id. */
  ontologyInCatalog(id: string): boolean {
    return this.store?.inCatalog(id) ?? false;
  }

  /** Learn the catalog (one request per session) when the download setting allows; the cached copy serves otherwise. */
  async refreshOntologyCatalog(): Promise<void> {
    if (!this.store || !this.settings().downloadOntologies) return;
    const known = await this.store.refreshCatalog();
    this.debug("ontology-catalog", { known, errors: this.store.status.errors });
  }

  /** Download what concepts need, when the setting allows. */
  async ensureOntologies(): Promise<void> {
    if (!this.store || !this.settings().downloadOntologies) return;
    const missing = this.missingOntologies();
    if (!missing.length) return;
    const got = await this.store.download(missing);
    this.debug("ontologies", { missing, got, errors: this.store.status.errors });
    if (got.length) this.refreshCorpora();
  }

  private semanticFor(state: Pick<FileState, "root" | "concept">, path: string): SemanticReport | undefined {
    const info = this.bundles.get(state.root);
    if (!info || !state.concept) return undefined;
    return semanticDiagnostics(state.concept.frontmatter, state.concept.body, path, {
      corpus: info.corpus,
      reservedPrefixes: info.reservedPrefixes,
      sharedAgreements: info.sharedAgreements,
      entities: info.entities,
      strict: this.settings().strictMode,
      downloadable: this.store ? new Set([...this.store.catalogIds()].filter((id) => !info.corpus.has(id))) : new Set(),
      defaultOntology: this.settings().defaultOntology || undefined,
      ...(info.ontologies?.scope === "vault" && this.store ? { leftOut: new Map(info.ontologies.leftOut.flatMap((id) => (this.store!.cached().has(id) ? [[id, this.store!.cached().get(id)!] as const] : []))) } : {}),
    });
  }

  recomputeSemantics(): void {
    for (const [path, state] of this.files) state.semantic = this.semanticFor(state, path);
    // What a relationship may lead to depends on the ontologies too.
    this.rebuildIndexes();
  }

  /** Where a bundle keeps its configuration, as a vault path. */
  configPath(root: string): string {
    return `${root ? `${root}/` : ""}.mif/config.yaml`;
  }

  /**
   * The retrieval settings in force for a bundle, each with where its value
   * comes from: the bundle's `.mif/config.yaml` when that sets it, otherwise
   * this device's settings. Everything that reads a retrieval setting reads
   * it here. A root that is not a loaded bundle gets this device's settings.
   */
  retrieval(root: string | null | undefined): RetrievalResolution {
    return resolveRetrieval(this.settings(), root === null || root === undefined ? undefined : this.bundles.get(root)?.vaultBlock);
  }

  /**
   * A bundle's retrieval settings with some replaced for one search or one
   * run. The search path reads its settings here, so that a setting can be
   * tried without changing the vault's or the device's configuration.
   */
  retrievalWith(root: string | null | undefined, overrides?: Record<string, unknown>): OverriddenRetrieval {
    return overrideRetrieval(this.retrieval(root), overrides);
  }

  /** The retrieval settings in force for the bundle a vault path is in. */
  retrievalFor(path: string): RetrievalValues {
    return this.retrieval(this.rootContaining(path)).values;
  }

  /** One retrieval setting as each bundle has it, for a surface that shows a single control for the whole vault. */
  retrievalAcross(key: RetrievalKey): BundleSetting[] {
    return [...this.bundles.keys()].map((root) => ({ root, file: this.configPath(root), ...this.retrieval(root).settings[key] }));
  }

  /**
   * The embedding model a bundle's index is known to be built with: the one
   * the settings expect, or else the one model its notes' `embedding` blocks
   * name. Undefined when none is named, or the notes name more than one.
   */
  knownEmbeddingModel(root: string): { model: string; from: "settings" | "notes" } | undefined {
    const expected = this.retrieval(root).values.embeddingModel;
    if (expected) return { model: expected, from: "settings" };
    const named = new Set<string>();
    for (const state of this.files.values()) {
      const model = state.root === root && state.analysis.isConcept ? (state.analysis.frontmatter?.embedding as { model?: unknown } | undefined)?.model : undefined;
      if (typeof model === "string" && model.trim()) named.add(model.trim());
    }
    return named.size === 1 ? { model: [...named][0]!, from: "notes" } : undefined;
  }

  /** What "Write retrieval settings" would put in a bundle's configuration file: every setting in force, and the embedding model only when one is known. */
  retrievalToWrite(root: string): Partial<RetrievalValues> {
    const { values } = this.retrieval(root);
    const out: Partial<Record<RetrievalKey, RetrievalValue>> = {};
    for (const key of RETRIEVAL_KEY_NAMES) if (key !== "embeddingModel") out[key] = values[key];
    const model = this.knownEmbeddingModel(root);
    if (model) out.embeddingModel = model.model;
    return out as Partial<RetrievalValues>;
  }

  /**
   * Write the retrieval settings in force for a bundle into its
   * `.mif/config.yaml`, as `obsidian_mif.retrieval`, creating the file and
   * folder when they are not there. Nothing else in the file changes. The
   * caller reloads the bundles afterwards.
   */
  async writeRetrieval(root: string): Promise<{ path: string; created: boolean; changed: boolean; written: Partial<RetrievalValues> } | { path: string; refused: string }> {
    const path = this.configPath(root);
    const adapter = this.app.vault.adapter;
    const exists = await adapter.exists(path);
    const before = exists ? await adapter.read(path) : undefined;
    const out = writeRetrievalBlock(before, this.retrievalToWrite(root));
    if ("refused" in out) return { path, refused: out.refused };
    const changed = out.text !== (before ?? "");
    if (changed) {
      const dir = path.slice(0, path.lastIndexOf("/"));
      if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
      await adapter.write(path, out.text);
    }
    this.debug("write-retrieval", { path, created: !exists, changed, keys: Object.keys(out.written) });
    return { path, created: !exists, changed, written: out.written };
  }

  /** The freshness bands in force for a bundle. */
  thresholds(root: string | null | undefined) {
    const s = this.retrieval(root).values;
    return { fresh: s.freshThreshold, ageing: s.ageingThreshold };
  }

  /** Live freshness of a concept (spec §9), or undefined for non-concepts. */
  freshnessOf(path: string, now = new Date()): Freshness | undefined {
    const state = this.files.get(path);
    const fm = state?.analysis.frontmatter;
    return fm && state.analysis.isConcept ? freshness(fm, now, this.thresholds(state.root), this.reinforcement(state.root, fm.id)) : undefined;
  }

  /** A concept's validity at an instant: its state, the dates it states, when it began and when it ends. */
  validityOf(path: string, now = new Date()): ConceptValidity | undefined {
    const f = this.freshnessOf(path, now);
    const fm = this.files.get(path)?.analysis.frontmatter;
    return f && fm ? validityOf(fm, f) : undefined;
  }

  /**
   * The vault at one instant, by vault path, for everything that tells current concepts from history:
   * each concept's validity, and the `supersedes` relationships in both directions.
   */
  validitySource(now = new Date()): ValiditySource {
    const ends = (path: string, side: "incoming" | "outgoing") => {
      const ctx = this.indexFor(path);
      if (!ctx) return [];
      return (ctx.index[side].get(ctx.bundlePath) ?? []).flatMap((e) => {
        const other = side === "incoming" ? e.from : e.resolved;
        return e.type === "supersedes" && other !== undefined && ctx.index.concepts.has(other) ? [this.toVaultPath(ctx.info.root, other)] : [];
      });
    };
    return memoSource({ at: now.getTime(), validity: (path) => this.validityOf(path, now), replacements: (path) => ends(path, "incoming"), replaces: (path) => ends(path, "outgoing") });
  }

  // --- search additions ---------------------------------------------------------------

  /** A concept's typed relationships, one hop and both directions, to concepts of its bundle, by bundle path. */
  private neighbours(index: BundleIndex, bundlePath: string): RelatedEdge[] {
    const out: RelatedEdge[] = [];
    for (const e of index.outgoing.get(bundlePath) ?? []) if (e.resolved && e.resolved !== bundlePath && index.concepts.has(e.resolved)) out.push({ type: e.type, direction: "outgoing", path: e.resolved });
    for (const e of index.incoming.get(bundlePath) ?? []) if (e.from !== bundlePath) out.push({ type: e.type, direction: "incoming", path: e.from });
    return out;
  }

  private contextOf(index: BundleIndex, bundlePath: string): string {
    const c = index.concepts.get(bundlePath);
    if (!c) return "";
    const name = (p: string) => titleOf(index.concepts.get(p)) ?? p.split("/").pop()!.replace(/\.md$/, "");
    return contextLine(c.frontmatter, this.neighbours(index, bundlePath).map((e) => ({ type: e.type, direction: e.direction, title: name(e.path) })));
  }

  /**
   * A concept's context line: what it is, in one line composed from its
   * frontmatter and its typed relationships (`contextLine` in the engine).
   * Undefined for a path that is not a concept of an indexed bundle.
   */
  contextLine(path: string): string | undefined {
    const ctx = this.indexFor(path);
    return ctx?.index.concepts.has(ctx.bundlePath) ? this.contextOf(ctx.index, ctx.bundlePath) : undefined;
  }

  /**
   * The keyword index of a bundle's concepts as they are now: title, body,
   * and the context line when `withContext`. Built in memory the first time
   * it is asked for after the bundle's index was rebuilt; nothing is written.
   * Concepts with no id are left out, as the vector store cannot hold them.
   */
  keywordIndex(root: string, withContext: boolean): KeywordIndex | undefined {
    const index = this.bundles.get(root)?.index;
    if (!index) return undefined;
    let held = this.keywordIndexes.get(index);
    if (!held) this.keywordIndexes.set(index, (held = {}));
    const slot = withContext ? "context" : "plain";
    if (!held[slot]) {
      const started = performance.now();
      const docs = [...index.concepts.values()]
        .filter((c) => typeof c.frontmatter.id === "string" && c.frontmatter.id)
        .map((c) => ({ key: c.path, title: titleOf(c) ?? "", context: withContext ? this.contextOf(index, c.path) : "", body: c.body }));
      held[slot] = buildKeywordIndex(docs);
      this.debug("keyword-index", { root, concepts: docs.length, withContext, ms: Math.round(performance.now() - started) });
    }
    return held[slot];
  }

  /**
   * A bundle's concepts ranked by the words they share with a query, best
   * first. `entityType` and `folder` (a vault folder) leave concepts out as
   * the same filters of the vector store do.
   */
  keywordSearch(root: string, query: string, opts: { limit: number; withContext: boolean; entityType?: string; folder?: string }): Array<{ path: string; id: string; title?: string; entityType?: string; conceptType?: string; score: number; fallback: string; passage?: KeywordPassage }> {
    const index = this.bundles.get(root)?.index;
    const keywords = this.keywordIndex(root, opts.withContext);
    if (!index || !keywords) return [];
    const prefix = opts.folder === undefined ? "" : this.toBundlePath(root, opts.folder).replace(/^\/+|\/+$/g, "");
    const typeOf = (fm: Frontmatter) => (fm.entity as { entity_type?: unknown } | undefined)?.entity_type;
    const allow = (key: string) => {
      if (prefix && !key.startsWith(`${prefix}/`)) return false;
      return opts.entityType === undefined || typeOf(index.concepts.get(key)!.frontmatter) === opts.entityType;
    };
    return keywordRank(keywords, query, { limit: opts.limit, allow }).map(({ key, score }) => {
      const c = index.concepts.get(key)!;
      const title = titleOf(c);
      const entityType = typeOf(c.frontmatter);
      const passage = keywordPassage(c.body, query);
      return {
        path: this.toVaultPath(root, key),
        id: `urn:mif:${idFromUrn(c.frontmatter.id as string)}`,
        ...(title ? { title } : {}),
        ...(typeof entityType === "string" && entityType ? { entityType } : {}),
        ...(typeof c.frontmatter.type === "string" ? { conceptType: c.frontmatter.type } : {}),
        score,
        fallback: openingText(c.frontmatter, c.body, EXPAND_TEXT),
        ...(passage ? { passage } : {}),
      };
    });
  }

  /**
   * One hop of typed relationships for the results of a page, by vault path:
   * for each of the first results, its neighbours that hold at `now`, with
   * their text (`expandRows` in the engine). A result in a bundle whose
   * `relationshipExpansion` setting is off gets none; `overrides` replaces
   * settings for this call. Undefined when the setting is off for every
   * result, so that nothing is attached.
   */
  expand(paths: ReadonlyArray<string | undefined>, now = new Date(), opts: { offset?: number; overrides?: Record<string, unknown> } = {}): Related[][] | undefined {
    const byRoot = new Map<string | null, boolean>();
    const wanted = (path: string) => {
      const root = this.rootFor(path);
      if (!byRoot.has(root)) byRoot.set(root, root !== null && this.retrievalWith(root, opts.overrides).values.relationshipExpansion);
      return byRoot.get(root)!;
    };
    if (!paths.some((p) => p !== undefined && wanted(p))) return undefined;
    const validity = this.validitySource(now);
    return expandRows(
      paths,
      {
        edges: (path) => {
          const ctx = wanted(path) ? this.indexFor(path) : undefined;
          return ctx ? this.neighbours(ctx.index, ctx.bundlePath).map((e) => ({ ...e, path: this.toVaultPath(ctx.info.root, e.path) })) : [];
        },
        text: (path) => {
          const ctx = this.indexFor(path);
          const c = ctx?.index.concepts.get(ctx.bundlePath);
          return c ? openingText(c.frontmatter, c.body, EXPAND_TEXT) || undefined : undefined;
        },
        current: (path) => !isHistory(path, validity),
      },
      { ...(opts.offset !== undefined ? { offset: opts.offset } : {}) },
    );
  }

  /**
   * What the access file adds to a concept's freshness: when it was last read
   * on this device, while "Access keeps concepts fresh" is on. Every place
   * that computes freshness, decay or a temporal diagnostic takes it from here.
   */
  private reinforcement(root: string, id: unknown): LocalAccess {
    if (!this.retrieval(root).values.accessReinforcesFreshness) return {};
    const key = accessKey(id);
    const last = key ? this.access.entry(root, key)?.last : undefined;
    return last ? { lastAccessed: last } : {};
  }

  /** How often and how lately the concept at a vault path was read on this device, when that is recorded. */
  accessOf(path: string): AccessEntry | undefined {
    const state = this.files.get(path);
    const key = state?.analysis.isConcept ? accessKey(state.analysis.frontmatter?.id) : undefined;
    return key ? this.access.entry(state!.root, key) : undefined;
  }

  /** Whether access is tracked, whether it counts towards freshness, and where a bundle keeps it. */
  accessStatus(root: string): AccessSummary & { tracking: boolean; reinforcesFreshness: boolean } {
    const s = this.retrieval(root).values;
    return { tracking: s.accessTracking, reinforcesFreshness: s.accessReinforcesFreshness, ...this.access.summary(root) };
  }

  /**
   * Opt-in access tracking: count one read of the concept at a vault path, at
   * most hourly per concept. The count goes to the bundle's access file,
   * written in batches; the note is never written. True when it was counted.
   */
  noteAccess(path: string, now = new Date()): boolean {
    const state = this.files.get(path);
    if (!state) return false;
    const s = this.retrieval(state.root).values;
    if (!s.accessTracking) return false;
    const key = state.analysis.isConcept ? accessKey(state.analysis.frontmatter?.id) : undefined;
    if (!key || !this.access.record(state.root, key, now)) return false;
    if (s.accessReinforcesFreshness) void this.refreshAfterAccess(path);
    return true;
  }

  /** A read that counts towards freshness moved the concept's strength: analyse it again and tell the views. */
  private async refreshAfterAccess(path: string): Promise<void> {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (file instanceof TFile) await this.analyzeFile(file, { quiet: true });
    this.trigger("changed", null);
  }

  /** Concepts whose frontmatter carries `temporal.accessCount` or `temporal.lastAccessed`, by vault path. */
  withAccessFields(): string[] {
    return [...this.files].filter(([, s]) => s.analysis.isConcept && accessFields(s.analysis.frontmatter)).map(([p]) => p).sort();
  }

  /**
   * Take `temporal.accessCount` and `temporal.lastAccessed` out of every
   * concept that carries them. While access is tracked, each note's values
   * are merged into the bundle's access file first (the larger count, the
   * later time) and that file is written before any note is changed; with
   * tracking off they are not kept. Where the file cannot be read or was not
   * written, the bundle's notes are skipped and keep their fields. A note
   * that is being edited is skipped.
   * Returns what was done with every concept, by path.
   */
  async removeAccessFields(): Promise<AccessCleanRow[]> {
    // Each bundle answers for itself: its configuration file may set access tracking.
    const keeps = new Map([...this.bundles.keys()].map((root) => [root, this.retrieval(root).values.accessTracking]));
    const keep = (root: string | undefined) => (root === undefined ? false : (keeps.get(root) ?? false));
    const any = [...keeps.values()].some(Boolean);
    const rows: AccessCleanRow[] = [];
    const todo: TFile[] = [];
    for (const [path, state] of [...this.files].sort(([a], [b]) => a.localeCompare(b))) {
      if (!state.analysis.isConcept) continue;
      const fields = accessFields(state.analysis.frontmatter);
      if (!fields) {
        rows.push({ path, result: "unchanged" });
        continue;
      }
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) {
        rows.push({ path, result: "skipped", detail: "the file is gone" });
        continue;
      }
      if (await this.isBeingEdited(file)) {
        rows.push({ path, result: "skipped", detail: "the note is open for editing; leave it and run the command again" });
        continue;
      }
      const key = accessKey(state.analysis.frontmatter?.id);
      if (keep(state.root) && key) this.access.fold(state.root, key, fields);
      todo.push(file);
    }
    // On disk before the first note loses its fields.
    if (any) await this.access.flush();
    for (const file of todo) {
      const state = this.files.get(file.path);
      // Where the values are to be kept and the access file does not hold them, the note keeps its fields.
      if (state && keep(state.root) && !this.access.saved(state.root)) {
        const status = this.access.summary(state.root);
        rows.push({ path: file.path, result: "skipped", detail: status.problem ?? `${status.file} could not be written, so the note's values would not be kept; the note is left as it is` });
        continue;
      }
      let removed: { count?: number; last?: string } | undefined;
      let ok: boolean;
      try {
        ok = await this.write(file, (text) => {
          const out = stripAccessFields(text);
          removed = out.removed;
          return out.text;
        }, { background: true });
      } catch (err) {
        rows.push({ path: file.path, result: "skipped", detail: (err as Error).message });
        continue;
      }
      if (!ok) {
        rows.push({ path: file.path, result: "skipped", detail: "the note could not be written without changing other values, or changed while it was being saved" });
        continue;
      }
      // The note may have changed since it was read: what was actually removed is what is kept.
      const key = accessKey(state?.analysis.frontmatter?.id);
      if (keep(state?.root) && key && state && removed) this.access.fold(state.root, key, removed);
      const what = [removed?.count === undefined ? "" : `accessCount ${removed.count}`, removed?.last === undefined ? "" : `lastAccessed ${removed.last}`].filter(Boolean).join(", ");
      rows.push(removed ? { path: file.path, result: "removed", ...(what ? { detail: what } : {}), kept: keep(state?.root) } : { path: file.path, result: "unchanged" });
      await this.analyzeFile(file, { quiet: true });
    }
    if (any) await this.access.flush();
    this.debug("remove-access-fields", { removed: rows.filter((r) => r.result === "removed").length, skipped: rows.filter((r) => r.result === "skipped").length, kept: any });
    this.rebuildIndexes();
    return rows.sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Concepts whose frontmatter carries an `embedding` block, by vault path; of one bundle when it is named. */
  withEmbeddingBlocks(root?: string): string[] {
    const has = (s: FileState) => s.analysis.isConcept && s.analysis.frontmatter?.embedding !== undefined && s.analysis.frontmatter.embedding !== null;
    return [...this.files].filter(([, s]) => (root === undefined || s.root === root) && has(s)).map(([p]) => p).sort();
  }

  /**
   * Take the `embedding` block out of every concept that carries one (of
   * one bundle when it is named). Only that block goes: every other line
   * of the note keeps its exact text. A note that is being edited is
   * skipped. The vector store is not touched. Returns what was done with
   * every concept, by path.
   */
  async removeEmbeddingBlocks(root?: string): Promise<BlockCleanRow[]> {
    const rows: BlockCleanRow[] = [];
    for (const [path, state] of [...this.files].sort(([a], [b]) => a.localeCompare(b))) {
      if (!state.analysis.isConcept || (root !== undefined && state.root !== root)) continue;
      const block = state.analysis.frontmatter?.embedding;
      if (block === undefined || block === null) {
        rows.push({ path, result: "unchanged" });
        continue;
      }
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) {
        rows.push({ path, result: "skipped", detail: "the file is gone" });
        continue;
      }
      if (await this.isBeingEdited(file)) {
        rows.push({ path, result: "skipped", detail: "the note is open for editing; leave it and run the command again" });
        continue;
      }
      // A block that was waiting to be written is not written after all.
      this.pendingEmbeddings.delete(path);
      let named: unknown;
      let had = false;
      let ok: boolean;
      try {
        ok = await this.write(file, (text) => {
          const before = parseMarkdown(text).frontmatter.embedding as { model?: unknown } | null | undefined;
          had = before !== undefined;
          named = before?.model;
          return updateFrontmatter(text, { embedding: undefined });
        }, { background: true });
      } catch (err) {
        rows.push({ path, result: "skipped", detail: (err as Error).message });
        continue;
      }
      if (!ok) {
        rows.push({ path, result: "skipped", detail: "the note could not be written without changing other values, or changed while it was being saved" });
        continue;
      }
      // The note may have changed since it was read: what was actually taken out is what is reported.
      rows.push(had ? { path, result: "removed", ...(typeof named === "string" ? { detail: named } : {}) } : { path, result: "unchanged" });
      await this.analyzeFile(file, { quiet: true });
    }
    this.debug("remove-embedding-blocks", { removed: rows.filter((r) => r.result === "removed").length, skipped: rows.filter((r) => r.result === "skipped").length });
    this.rebuildIndexes();
    return rows;
  }

  semantic(path: string): SemanticReport | undefined {
    return this.files.get(path)?.semantic;
  }

  /** Every entity in a bundle: from files, and referenced-only, with referrers. */
  entityIndex(root: string): Map<string, { record?: EntityRecord; refs: Array<{ path: string; role?: string; name?: string }> }> {
    const out = new Map<string, { record?: EntityRecord; refs: Array<{ path: string; role?: string; name?: string }> }>();
    const info = this.bundles.get(root);
    for (const [urn, record] of info?.entities ?? []) out.set(urn, { record, refs: [] });
    for (const [path, state] of this.files) {
      if (state.root !== root) continue;
      const list = Array.isArray(state.analysis.frontmatter?.entities) ? (state.analysis.frontmatter.entities as unknown[]) : [];
      for (const r of list) {
        const ref = r as { entity?: { "@id"?: unknown }; role?: unknown; name?: unknown };
        const urn = ref?.entity?.["@id"];
        if (typeof urn !== "string") continue;
        if (!out.has(urn)) out.set(urn, { refs: [] });
        out.get(urn)!.refs.push({ path, role: typeof ref.role === "string" ? ref.role : undefined, name: typeof ref.name === "string" ? ref.name : undefined });
      }
    }
    return out;
  }

  /** A bundle's concepts that declare an entity type (`entity.entity_type`), by that type, sorted by name. */
  typedConcepts(root: string): Map<string, Array<{ path: string; name: string }>> {
    const out = new Map<string, Array<{ path: string; name: string }>>();
    const text = (v: unknown) => (typeof v === "string" && v.trim() ? v : undefined);
    for (const [path, state] of this.files) {
      if (state.root !== root || !state.analysis.isConcept) continue;
      const fm = state.analysis.frontmatter;
      const entity = fm?.entity as { entity_type?: unknown; name?: unknown } | null | undefined;
      const type = text(entity?.entity_type);
      if (!type) continue;
      const row = { path, name: text(entity?.name) ?? text(fm?.title) ?? path.split("/").pop()!.replace(/\.md$/, "") };
      const list = out.get(type);
      if (list) list.push(row);
      else out.set(type, [row]);
    }
    for (const list of out.values()) list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }) || a.path.localeCompare(b.path));
    return out;
  }

  /** The path and the text of a new file for the entity `urn`, or undefined when that is no id of an entity. */
  private newEntityFile(root: string, urn: string, name?: string, typeName?: string): { dir: string; path: string; text: string } | undefined {
    const [, typeSegment, slug] = /^urn:mif:entity:([a-z0-9-]+):([a-z0-9-]+)$/.exec(urn) ?? [];
    if (!typeSegment || !slug) return undefined;
    const dir = `${root ? `${root}/` : ""}.mif/entities/${typeSegment}`;
    const pascal = typeName ?? typeSegment.split("-").map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join("");
    // Not every name of a type reads back: Step2 is step2, and not step-2. Strict mode then writes the type as the id has it.
    const read = entityTypeToken(pascal);
    const sameType = !read || read.replaceAll("-", "") === typeSegment.replaceAll("-", "");
    const type = this.strict && read !== typeSegment && sameType ? typeSegment : pascal;
    return { dir, path: `${dir}/${slug}.yaml`, text: renderEntityFile({ typeName: type, name: name ?? slug, slug }) };
  }

  /** Write `.mif/entities/<type>/<slug>.yaml` (no-op if it exists) and reload. False when it is refused. */
  async createEntity(root: string, urn: string, name?: string, typeName?: string): Promise<boolean> {
    const made = this.newEntityFile(root, urn, name, typeName);
    if (!made) {
      new Notice(`MIF: ${urn} is not a urn:mif:entity:<type>:<slug> id.`);
      return false;
    }
    const { dir, path, text } = made;
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(path))) {
      const fault = this.strict ? entityFileFault(text, path, urn) : undefined;
      if (fault) {
        new Notice(`MIF: not saved — strict mode saves no entity file with errors, and the one for ${urn} would have one: ${fault}. Correct the id or the entityType of the reference.`, 10000);
        return false;
      }
      for (const d of [`${root ? `${root}/` : ""}.mif`, `${root ? `${root}/` : ""}.mif/entities`, dir]) if (!(await adapter.exists(d))) await adapter.mkdir(d);
      await adapter.write(path, text);
    }
    const info = this.bundles.get(root);
    if (info) await this.loadBundleSemantics(info);
    this.recomputeSemantics();
    return true;
  }

  // --- analysis ---------------------------------------------------------------

  get(path: string): FileAnalysis | undefined {
    const state = this.files.get(path);
    if (!state) return undefined;
    const described = this.bundles.get(state.root)?.described;
    const legacy = state.legacy
      ? [{
          severity: "warning" as const,
          code: "legacy-0.1",
          message: `Looks like MIF 0.1: ${describeLegacy(state.legacy)}.`,
          path: [],
          line: 0,
          fixes: [{ label: state.legacy.memoryExtension ? "Migrate to MIF 1.0 (renames the file)" : "Migrate to MIF 1.0", transform: "migrate" as const }],
        }]
      : [];
    return {
      ...state.analysis,
      diagnostics: [
        ...(this.rewrites.get(path) ?? []),
        ...legacy,
        ...state.analysis.diagnostics,
        ...(this.bundleDiags.get(path) ?? []),
        // A concept that describes an entity stands for it: a file of its own would claim it twice.
        ...(state.semantic?.diagnostics ?? []).filter((d) => d.code !== "entity-unresolved" || !d.fixes.some((f) => described?.has(String(f.data?.urn)))),
        ...(state.analysis.isConcept && state.analysis.frontmatter ? temporalDiagnostics(state.analysis.frontmatter, new Date(), this.thresholds(state.root), this.reinforcement(state.root, state.analysis.frontmatter.id)) : []),
      ],
      path,
      root: state.root,
      legacy: state.legacy ?? undefined,
      body: state.concept?.body,
    };
  }

  all(): FileAnalysis[] {
    return [...this.files.keys()].sort().map((p) => this.get(p)!);
  }

  /** Re-read bundle configuration and every note; returns how many notes were read. */
  async rescan(): Promise<number> {
    await this.loadBundles();
    await this.scanAll();
    void this.ensureOntologies();
    this.debug("rescan", { notes: this.files.size });
    return this.files.size;
  }

  /** Whether a scan is reading the notes: until it ends, an index can hold only some of them. */
  get scanning(): boolean {
    return this.scans > 0;
  }

  async scanAll(): Promise<void> {
    this.scans++;
    try {
      this.files.clear();
      const files = this.app.vault.getMarkdownFiles().filter((f) => this.rootFor(f.path) !== null);
      for (let i = 0; i < files.length; i++) {
        await this.analyzeFile(files[i]!, { quiet: true });
        if (i % 50 === 49) await new Promise((r) => window.setTimeout(r, 0));
      }
    } finally {
      this.scans--;
    }
    this.rebuildIndexes();
  }

  /** Keep the concepts of linked bundles in the vault as they are now; without `text`, the file is gone. */
  private followLinked(path: string, text?: string): boolean {
    let changed = false;
    for (const info of this.bundles.values()) {
      for (const source of info.linked) {
        if (source.folder === undefined || !path.startsWith(`${source.folder}/`)) continue;
        const at = path.slice(source.folder.length + 1);
        if (text === undefined) source.files.delete(at);
        else source.files.add(at);
        const fm = text === undefined || !isLinkedConcept(at) ? undefined : frontmatterOf(text);
        if (fm) source.concepts.set(at, fm);
        else source.concepts.delete(at);
        info.linkedIndex = undefined;
        changed = true;
      }
    }
    return changed;
  }

  async analyzeFile(file: TFile, opts: { quiet?: boolean } = {}): Promise<FileAnalysis | undefined> {
    const root = this.rootFor(file.path);
    const linkedTo = [...this.bundles.values()].some((b) => b.linked.some((s) => s.folder !== undefined && file.path.startsWith(`${s.folder}/`)));
    if (linkedTo && this.followLinked(file.path, isConceptFile(file.path) ? await this.app.vault.cachedRead(file) : "") && !opts.quiet) this.scheduleIndex();
    if (root === null) {
      if (this.files.delete(file.path) && !opts.quiet) this.scheduleIndex();
      return undefined;
    }
    const text = await this.app.vault.cachedRead(file);
    let analysis: Analysis;
    try {
      analysis = analyze(text, { namespaces: this.bundles.get(root)?.namespaces, localLastAccessed: (id) => this.reinforcement(root, id).lastAccessed });
    } catch (err) {
      // One file must never stop the scan; surface the failure on that file.
      console.error(`MIF: analysis failed for ${file.path}`, err);
      analysis = {
        isConcept: true,
        level: 0,
        diagnostics: [{ severity: "error", code: "internal", message: `MIF could not analyse this file: ${(err as Error).message}`, path: [], fixes: [] }],
      };
    }
    const previous = this.files.get(file.path);
    const ownWrite = this.ownWrites.get(file.path) === text;
    if (previous && analysis.frontmatter && !ownWrite) this.detectRewrites(file.path, previous.analysis, analysis.frontmatter);
    this.reconcileRewrites(file.path, analysis.frontmatter);

    const concept = analysis.isConcept ? toBundleConcept(this.toBundlePath(root, file.path), text) : null;
    const state: FileState = { analysis, root, concept, legacy: legacySigns(file.path, text) };
    // With scope "vault", an ontology this note is the first to declare is loaded before the note is checked against it.
    const info = this.bundles.get(root);
    const declares = (analysis.frontmatter?.ontology as { id?: unknown } | undefined)?.id;
    if (info?.ontologies?.scope === "vault" && analysis.isConcept && typeof declares === "string" && declares && !info.corpus.has(declares) && this.selectCorpus(info, [declares])) {
      for (const [path, other] of this.files) if (other.root === root && path !== file.path) other.semantic = this.semanticFor(other, path);
    }
    state.semantic = this.semanticFor(state, file.path);
    this.files.set(file.path, state);
    if (!opts.quiet) this.scheduleIndex();
    return this.get(file.path);
  }

  forget(path: string): void {
    this.followLinked(path);
    this.pendingEmbeddings.delete(path);
    this.files.delete(path);
    this.rewrites.delete(path);
    this.dirty.delete(path);
    this.pendingStamps.delete(path);
    this.ownWrites.delete(path);
    this.scheduleIndex();
  }

  private scheduleIndex(): void {
    this.indexBehind = true;
    window.clearTimeout(this.indexTimer);
    // In a large bundle a rebuild takes seconds, and something may change all the time (a background ingest): it never takes more than a share of the time.
    this.indexTimer = window.setTimeout(() => this.rebuildIndexes(), Math.max(150, this.rebuildTook * 4));
  }

  /** Rebuild every bundle's relationship index and its bundle-wide checks. */
  rebuildIndexes(): void {
    window.clearTimeout(this.indexTimer);
    this.indexBehind = false;
    const started = performance.now();
    this.followDeclared();
    const diags = new Map<string, Diagnostic[]>();
    const allFiles = this.app.vault.getFiles();
    for (const info of this.bundles.values()) {
      const concepts: BundleConcept[] = [];
      for (const state of this.files.values()) if (state.root === info.root && state.concept) concepts.push(state.concept);
      // Existence checks see every file under the root, excluded or not,
      // as okf_validate sees the filesystem.
      const files = allFiles
        .filter((f) => info.root === "" || f.path.startsWith(`${info.root}/`))
        .map((f) => this.toBundlePath(info.root, f.path));
      info.index = buildIndex(concepts, info.registry, files);
      info.described = new Set(concepts.flatMap((c) => describedEntity(c.frontmatter) ?? []));
      const linked = linkedOf(info);
      const found = checkBundleOntologies({ index: info.index, rules: rulesOf(info.corpus), entities: info.entityClaims, linked, strict: this.settings().strictMode });
      // A bundle without concepts or ontologies is not wrong here; a concept that names an ontology says itself that it is not loaded.
      info.ontologyProblems = found.bundle.filter((p) => p.code !== "no-records" && p.code !== "no-ontologies");
      const general = bundleDiagnostics(info.index, { claims: this.settings().claimDiagnostics, linked: (id) => linked.some((b) => b.byId.has(id)) });
      for (const bundlePath of new Set([...general.keys(), ...found.concepts.keys()])) {
        const own = found.concepts.get(bundlePath) ?? [];
        diags.set(this.toVaultPath(info.root, bundlePath), [...withoutRepeats(general.get(bundlePath) ?? [], own), ...own]);
      }
    }
    this.bundleDiags = diags;
    this.rebuildTook = performance.now() - started;
    this.trigger("changed", null);
  }

  /** The index of the bundle at `root`, once built. */
  indexOfRoot(root: string): BundleIndex | undefined {
    return this.bundles.get(root)?.index;
  }

  indexFor(path: string): { info: BundleInfo; index: BundleIndex; bundlePath: string } | undefined {
    const root = this.rootFor(path);
    const info = root === null ? undefined : this.bundles.get(root);
    if (!info?.index) return undefined;
    return { info, index: info.index, bundlePath: this.toBundlePath(info.root, path) };
  }

  /** Link-text lookup for mirror lines written from `path`. */
  private titleFor(path: string): (target: string) => string | undefined {
    const ctx = this.indexFor(path);
    return ctx ? titleForTarget(ctx.index, ctx.bundlePath) : () => undefined;
  }

  private detectRewrites(path: string, previous: Analysis, now: Frontmatter): void {
    const previousAnalysis = { ...previous, diagnostics: previous.diagnostics.filter((d) => d.code !== "rewritten") };
    const found = detectRewrites(previousAnalysis, now).map((d) => ({
      ...d,
      fixes: [...d.fixes, { label: "Keep the new value", dismiss: true, path: d.path }],
    }));
    if (found.length) this.rewrites.set(path, [...(this.rewrites.get(path) ?? []), ...found]);
  }

  /** Drop rewrite reports whose path no longer exists in the frontmatter. */
  private reconcileRewrites(path: string, fm: Frontmatter | undefined): void {
    const list = this.rewrites.get(path);
    if (!list) return;
    const kept = fm ? list.filter((d) => getIn(fm, d.path.slice(0, 1)) !== undefined) : [];
    if (kept.length) this.rewrites.set(path, kept);
    else this.rewrites.delete(path);
  }

  // --- writes -----------------------------------------------------------------

  /**
   * Write through the format-preserving writer; returns false on refusal.
   * Always via Vault.process — the route Obsidian's own Properties panel uses
   * for open notes; the open editor picks the change up. (Editing through
   * the Editor API dropped some changes in testing.) Every write is
   * read back: a mismatch is reported, never silent. A background write
   * (Sync mode's stamp) reports refusals and mismatches to the debug log
   * only, and its caller retries; a write the user started shows a notice.
   * With strict mode on, a write the user started is refused if it leaves
   * the record with errors. `follow` marks a write that only follows from
   * another one, or from a move: it is not checked, and neither is a
   * background write, whose caller asks `refusal` where the text is new.
   * `refused` takes the reason in place of the notice.
   */
  async write(file: TFile, edit: (text: string) => string, opts: { background?: boolean; follow?: boolean; refused?: (why: string) => void } = {}): Promise<boolean> {
    const checked = !opts.background && !opts.follow && this.settings().strictMode;
    let expected: string | undefined;
    try {
      if (checked) {
        const now = await this.app.vault.read(file);
        await this.fetchNamed(file.path, edit(now), now);
      }
      await this.app.vault.process(file, (text) => {
        const out = edit(text);
        const refused = checked ? this.refusal(file.path, out, text) : undefined;
        if (refused) throw new WriteError(refused);
        expected = out;
        this.ownWrites.set(file.path, out);
        return out;
      });
    } catch (err) {
      if (err instanceof WriteError || (err instanceof Error && err.name === "FrontmatterError")) {
        if (opts.refused) opts.refused(err.message);
        else if (!opts.background) new Notice(`MIF: not saved — ${err.message}`);
        this.debug("write-refused", { path: file.path, message: err.message, background: !!opts.background });
        return false;
      }
      this.debug("write-error", { path: file.path, message: (err as Error).message });
      throw err;
    }
    const actual = await this.app.vault.read(file);
    if (expected !== undefined && actual !== expected) {
      this.debug("write-mismatch", { path: file.path, expectedLength: expected.length, actualLength: actual.length, background: !!opts.background });
      if (!opts.background) new Notice(`MIF: ${file.basename} changed while saving; check the note.`);
      return false;
    }
    this.debug("write", { path: file.path, bytes: actual.length });
    return true;
  }

  /** The errors that the plugin would report for a concept with this text at this path. */
  private errorsOf(path: string, text: string): Diagnostic[] {
    const root = this.rootFor(path);
    const info = root === null ? undefined : this.bundles.get(root);
    if (root === null || !info) return [];
    const { diagnostics, isConcept, frontmatter } = analyze(text, { namespaces: info.namespaces });
    if (!isConcept) return [];
    const errors = (list: readonly Diagnostic[]) => list.filter((d) => d.severity === "error");
    const bundlePath = this.toBundlePath(root, path);
    const concept = toBundleConcept(bundlePath, text);
    if (!concept) return errors(diagnostics);
    // With scope "vault", an ontology that this text is the first to name is not loaded yet.
    const id = (frontmatter?.ontology as { id?: unknown } | undefined)?.id;
    if (typeof id === "string" && !info.corpus.has(id)) this.selectCorpus(info, [id]);
    if (!info.index) this.rebuildIndexes();
    const linked = linkedOf(info);
    const index = this.currentIndex(root, info.index!);
    const own = checkConceptRelationships({ index, rules: rulesOf(info.corpus), entities: info.entityClaims, linked, strict: this.settings().strictMode }, concept);
    const general = bundleDiagnostics(buildIndex([concept], info.registry, index.files)).get(bundlePath) ?? [];
    return errors([...diagnostics, ...(this.semanticFor({ root, concept }, path)?.diagnostics ?? []), ...withoutRepeats(general, own), ...own]);
  }

  /** The index with the concepts as they are now; its edges are those of the last rebuild. */
  private currentIndex(root: string, index: BundleIndex): BundleIndex {
    if (!this.indexBehind) return index;
    const concepts = new Map<string, BundleConcept>();
    const byId = new Map<string, string>();
    for (const { root: of, concept } of this.files.values()) {
      if (of !== root || !concept) continue;
      concepts.set(concept.path, concept);
      if (typeof concept.frontmatter.id === "string") byId.set(concept.frontmatter.id.toLowerCase(), concept.path);
    }
    return { ...index, concepts, byId, files: new Set([...index.files, ...concepts.keys()]) };
  }

  /**
   * The errors that `before` holds, with those that one of them kept from
   * being seen: a repair of that one shows them, and does not add them.
   */
  private errorsHeld(path: string, before: string, next: string, found: readonly Diagnostic[]): Diagnostic[] {
    const held = this.errorsOf(path, before);
    if (held.some((d) => d.code === "crlf") && !next.includes("\r\n")) return [...held, ...this.errorsHeld(path, toLf(before), next, found)];
    const gone = (d: Diagnostic) => !found.some((f) => f.code === d.code);
    const ended = held.filter((d) => ENDS_CHECK.has(d.code) && gone(d));
    if (ended.length) {
      const now = analyze(before).frontmatter;
      const then = analyze(next).frontmatter;
      const entityType = (then?.entity as { entity_type?: unknown } | undefined)?.entity_type;
      const id = (then?.ontology as { id?: unknown } | undefined)?.id;
      if (id !== undefined) {
        const same = updateFrontmatter(before, { ontology: { ...(now?.ontology as object | undefined), id }, ...(entityType === undefined ? {} : { entity: { ...(now?.entity as object | undefined), entity_type: entityType } }) });
        held.splice(0, held.length, ...ended, ...this.errorsOf(path, same));
      }
    }
    // Without a projection the schema was not asked at all; its errors on fields that the change left alone were there.
    if (held.some((d) => d.code === "projection" && gone(d))) {
      const [now, then] = [analyze(before).frontmatter, analyze(next).frontmatter];
      const alone = (d: Diagnostic) => JSON.stringify(getIn(now, d.path.slice(0, 1))) === JSON.stringify(getIn(then, d.path.slice(0, 1)));
      held.push(...found.filter((d) => d.code.startsWith("schema-") && d.path.length > 0 && alone(d)));
    }
    return held;
  }

  /**
   * Why strict mode does not save `next` at `path`, or undefined when it may
   * be saved: strict mode is off, the record has no error, or the change
   * repairs one and adds none. `before` is the text that is there now.
   */
  refusal(path: string, next: string, before?: string): string | undefined {
    if (!this.settings().strictMode || next === before) return undefined;
    const found = this.errorsOf(path, next);
    if (!found.length) return undefined;
    const held = before === undefined ? [] : this.errorsHeld(path, before, next, found).map(errorKey);
    const kept = [...held];
    const added = found.filter((d) => {
      const at = kept.indexOf(errorKey(d));
      if (at !== -1) kept.splice(at, 1);
      return at === -1;
    });
    if (!added.length && found.length < held.length) return undefined;
    return `strict mode saves no record with errors, and this one would have ${found.length}: ${[...new Set(found.map((d) => d.message))].join(" ")}`;
  }

  /** Download the ontology that a text is the first to name, when the setting allows, so that the text can be checked before it is saved. One that `before` names already has been asked for. */
  async fetchNamed(path: string, text: string, before?: string): Promise<void> {
    const root = this.rootFor(path);
    const info = root === null ? undefined : this.bundles.get(root);
    if (!info || !this.store || !this.settings().strictMode || !this.settings().downloadOntologies) return;
    const named = (t: string) => (analyze(t).frontmatter?.ontology as { id?: unknown } | undefined)?.id;
    const id = named(text);
    if (before !== undefined && named(before) === id) return;
    if (typeof id !== "string" || !id || info.corpus.has(id) || this.store.cached().has(id)) return;
    if ((await this.store.download([id])).length) this.refreshCorpora();
  }

  async applyFix(file: TFile, fix: ManagedFix): Promise<void> {
    this.debug("fix", { path: file.path, label: fix.label, transform: fix.transform ?? null });
    if ("dismiss" in fix) {
      const list = (this.rewrites.get(file.path) ?? []).filter((d) => d.path.join(".") !== fix.path.join("."));
      if (list.length) this.rewrites.set(file.path, list);
      else this.rewrites.delete(file.path);
      await this.analyzeFile(file);
      return;
    }
    if (fix.transform === "migrate") {
      await this.migrate(file);
      return;
    }
    if (fix.transform === "download-ontology" && this.store) {
      const id = scalarText(fix.data?.id ?? "");
      const got = await this.store.download([id], { retry: true });
      new Notice(got.length ? `MIF: downloaded ${got.join(", ")}.` : `MIF: could not download ${id}. ${this.store.status.errors.slice(-1)[0] ?? ""}`);
      this.refreshCorpora();
      return;
    }
    if (fix.transform === "supersede") {
      await this.supersede(file);
      return;
    }
    if (fix.transform === "create-entity") {
      const root = this.rootFor(file.path);
      if (root !== null) {
        await this.createEntity(root, scalarText(fix.data?.urn ?? ""), fix.data?.name as string | undefined, fix.data?.entityType as string | undefined);
      }
      return;
    }
    const isRestore = (this.rewrites.get(file.path) ?? []).some((d) => d.fixes.includes(fix));
    const titleFor = this.titleFor(file.path);
    const ok = await this.write(file, (text) => applyTextFix(text, fix, { titleFor }));
    if (ok && fix.transform === "compress") new Notice("MIF: compressed. The original text is in extensions.original_content; Restore original content undoes it.");
    if (ok && fix.transform === "decompress") new Notice("MIF: original content restored.");
    if (ok && isRestore) {
      const list = (this.rewrites.get(file.path) ?? []).filter((d) => !d.fixes.includes(fix));
      if (list.length) this.rewrites.set(file.path, list);
      else this.rewrites.delete(file.path);
    }
    await this.analyzeFile(file);
  }

  /** Whether strict mode is on. */
  get strict(): boolean {
    return this.settings().strictMode;
  }

  /** Whether a new list entry is filled in before it is saved: with strict mode on, an empty one may be refused. */
  get fillsInFirst(): boolean {
    return this.strict;
  }

  /** Add an entry at the end of a list in the frontmatter, as the note is now. */
  addItem(file: TFile, path: Array<string | number>, item: unknown): Promise<boolean> {
    const list = getIn(this.files.get(file.path)?.analysis.frontmatter, path);
    return this.editField(file, [...path, Array.isArray(list) ? list.length : 0], item);
  }

  /** Edit one frontmatter path from the Properties panel (a user edit, for Sync mode). */
  async editField(file: TFile, path: Array<string | number>, value: unknown): Promise<boolean> {
    const edited = this.dirty.has(file.path);
    this.markDirty(file.path);
    const mark = this.dirty.get(file.path);
    const before = await this.app.vault.read(file);
    const ok = await this.write(file, (text) => applyEdit(text, path, value));
    await this.analyzeFile(file);
    if (!ok) {
      // Nothing was written and nobody typed meanwhile: there is no edit to stamp.
      if (!edited && this.dirty.get(file.path) === mark && (await this.app.vault.read(file)) === before) this.dirty.delete(file.path);
      else this.scheduleStamp(file);
      return false;
    }
    this.scheduleStamp(file);
    return true;
  }

  // --- relationships ------------------------------------------------------------

  async addRelationship(file: TFile, rel: RelationshipInput): Promise<boolean> {
    const titleFor = this.titleFor(file.path);
    const ok = await this.write(file, (text) => addRelationship(text, rel, titleFor));
    await this.analyzeFile(file);
    return ok;
  }

  async updateRelationship(file: TFile, index: number, rel: RelationshipInput): Promise<boolean> {
    const titleFor = this.titleFor(file.path);
    const ok = await this.write(file, (text) => updateRelationship(text, index, rel, titleFor));
    await this.analyzeFile(file);
    return ok;
  }

  async removeRelationship(file: TFile, index: number): Promise<boolean> {
    const titleFor = this.titleFor(file.path);
    const ok = await this.write(file, (text) => removeRelationship(text, index, titleFor));
    await this.analyzeFile(file);
    return ok;
  }

  // --- migration ----------------------------------------------------------------

  /** Migrate one MIF 0.1 note in place, then drop a `.memory` infix. */
  async migrate(file: TFile, refused?: (why: string) => void): Promise<boolean> {
    const ok = await this.write(file, migrateConcept, refused ? { refused } : {});
    if (!ok) return false;
    const target = migratedPath(file.path);
    if (target !== file.path) {
      if (this.app.vault.getAbstractFileByPath(target)) {
        new Notice(`MIF: migrated ${file.path} but did not rename it — ${target} already exists.`);
      } else {
        await this.app.fileManager.renameFile(file, target);
      }
    }
    await this.analyzeFile(file);
    return true;
  }

  legacyFiles(): TFile[] {
    return [...this.files.entries()]
      .filter(([, s]) => s.legacy)
      .map(([p]) => this.app.vault.getAbstractFileByPath(p))
      .filter((f): f is TFile => f instanceof TFile);
  }

  // --- renames ------------------------------------------------------------------

  /**
   * Record a rename and, once the burst of events settles, rewrite every
   * relationship target that pointed at a moved concept (and each moved
   * concept's own relative targets). Uses the index from before the burst.
   */
  handleRename(file: TAbstractFile, oldPath: string): void {
    if (!this.renameBatch) {
      this.renameBatch = {
        snapshot: new Map([...this.bundles].map(([root, info]) => [root, info.index])),
        moves: [],
        timer: 0,
        started: Date.now(),
        expected: new Set(),
        external: new Set(),
      };
    }
    const batch = this.renameBatch;
    if (file instanceof TFolder) {
      Vault.recurseChildren(file, (child) => {
        if (child instanceof TFile) batch.moves.push([oldPath + child.path.slice(file.path.length), child.path]);
      });
    } else {
      batch.moves.push([oldPath, file.path]);
      this.forget(oldPath);
      if (file instanceof TFile) void this.analyzeFile(file);
    }
    this.predictLinkUpdates(batch);
    this.debug("rename", { from: oldPath, to: file.path, expected: [...batch.expected] });
    this.deferRenames();
  }

  /**
   * Notes Obsidian's link updater will rewrite for this burst of moves: each
   * moved note with relative links, and each note linking to a moved note.
   * The plugin must not edit these until Obsidian has (its edits use
   * offsets recorded at move time).
   */
  private predictLinkUpdates(batch: RenameBatch): void {
    const moved = new Map(batch.moves);
    const newPath = (p: string) => moved.get(p) ?? p;
    for (const [root, index] of batch.snapshot) {
      if (!index) continue;
      for (const c of index.concepts.values()) {
        const vaultPath = this.toVaultPath(root, c.path);
        for (const m of c.body.matchAll(MD_LINK)) {
          const raw = m[1]!.trim();
          const dest = obsidianLinkPath(raw, vaultPath);
          if (!dest) continue;
          const linksToMoved = moved.has(dest);
          const ownRelativeLink = moved.has(vaultPath) && !raw.startsWith("/");
          if (linksToMoved || ownRelativeLink) batch.expected.add(newPath(vaultPath));
        }
      }
    }
  }

  /**
   * Obsidian's own link updater rewrites links after a move using character
   * offsets it recorded beforehand. Writing to the same file first shifts
   * those offsets and Obsidian then splices into the wrong place (seen in
   * testing: `[Concep[Concept A](a.md)`). So rename edits wait until
   * the vault has been quiet — no modify or re-index events — for
   * RENAME_QUIET_MS, capped at RENAME_MAX_WAIT_MS.
   */
  async noteActivity(file?: TAbstractFile): Promise<void> {
    const batch = this.renameBatch;
    if (!batch) return;
    if (file instanceof TFile) {
      const text = await this.app.vault.cachedRead(file);
      const own = this.ownWrites.get(file.path) === text;
      if (!own) batch.external.add(file.path);
      if (batch.expected.has(file.path) || own) this.debug("modify", { path: file.path, own, mirror: this.mirrorLines(text) });
    }
    this.deferRenames();
  }

  /**
   * Whether Obsidian reports updating links itself. Obsidian 1.13.7 updated
   * links without asking even with an empty app.json, so
   * "not true" only means the longer cap applies, not that a dialog appears.
   */
  private obsidianAutoUpdatesLinks(): boolean {
    const vault = this.app.vault as unknown as { getConfig?: (key: string) => unknown };
    return vault.getConfig?.("alwaysUpdateLinks") === true;
  }

  private deferRenames(): void {
    const batch = this.renameBatch;
    if (!batch) return;
    window.clearTimeout(batch.timer);
    const cap = this.obsidianAutoUpdatesLinks() ? RENAME_MAX_WAIT_AUTO_MS : RENAME_MAX_WAIT_PROMPT_MS;
    const waited = Date.now() - batch.started;
    const pending = [...batch.expected].filter((p) => !batch.external.has(p));
    this.debug("defer", { waited, pending, external: [...batch.external] });
    if (waited >= cap) {
      batch.timer = window.setTimeout(() => void this.processRenames(), 0);
    } else if (pending.length) {
      // Still waiting for Obsidian's own rewrite of these; check again shortly.
      batch.timer = window.setTimeout(() => this.deferRenames(), Math.min(1000, cap - waited));
    } else {
      batch.timer = window.setTimeout(() => void this.processRenames(), Math.min(RENAME_QUIET_MS, cap - waited));
    }
  }

  private async processRenames(): Promise<void> {
    const batch = this.renameBatch;
    this.renameBatch = undefined;
    if (!batch) return;
    let updated = 0;
    for (const [root, index] of batch.snapshot) {
      if (!index) continue;
      const inRoot = (p: string) => (root === "" ? !p.startsWith("/") : p.startsWith(`${root}/`));
      const moved = new Map<string, string>();
      for (const [from, to] of batch.moves) {
        if (inRoot(from) && this.rootContaining(to) === root) moved.set(this.toBundlePath(root, from), this.toBundlePath(root, to));
      }
      if (moved.size === 0) continue;
      for (const concept of index.concepts.values()) {
        const self = { from: concept.path, to: moved.get(concept.path) ?? concept.path };
        const affected = frontmatterRelationships(concept.frontmatter).some((r) => {
          const res = resolveTarget(r.target, self.from);
          if (self.from !== self.to && pathOutside(r.target, self.from) !== undefined) return true;
          if (res.kind !== "path") return false;
          return moved.has(res.bundlePath!) || (self.from !== self.to && !r.target.startsWith("/"));
        });
        if (!affected) continue;
        const file = this.app.vault.getAbstractFileByPath(this.toVaultPath(root, self.to));
        if (!(file instanceof TFile)) continue;
        let changed = false;
        const ok = await this.write(file, (text) => {
          const out = retarget(text, self, moved);
          changed = out !== text;
          return out;
        }, { follow: true });
        if (ok && changed) updated++;
        this.debug("retarget", { path: file.path, changed, mirror: this.mirrorLines(this.ownWrites.get(file.path) ?? "") });
        await this.analyzeFile(file, { quiet: true });
      }
    }
    if (updated) new Notice(`MIF: updated relationship targets in ${updated} note${updated > 1 ? "s" : ""}.`);
    this.rebuildIndexes();
    const touched = [...new Set([...batch.expected, ...batch.moves.map(([, to]) => to)])];
    window.setTimeout(() => void this.verifyAfterRename(touched), RENAME_VERIFY_MS);
  }

  /**
   * Safety net after a rename: anything that still edited these notes with
   * stale offsets leaves a damaged mirror line. The frontmatter is
   * authoritative, so regenerating the mirror repairs it.
   */
  private async verifyAfterRename(paths: string[]): Promise<void> {
    let repaired = 0;
    for (const path of paths) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile) || this.rootFor(path) === null) continue;
      const text = await this.app.vault.cachedRead(file);
      const concept = toBundleConcept(path, text);
      if (!concept || malformedMirrorLines(concept.body).length === 0) continue;
      this.debug("repair", { path, mirror: this.mirrorLines(text) });
      const titleFor = this.titleFor(path);
      if (await this.write(file, (t) => syncMirror(t, titleFor), { follow: true })) repaired++;
      await this.analyzeFile(file);
    }
    if (repaired) new Notice(`MIF: repaired damaged relationship lines in ${repaired} note${repaired > 1 ? "s" : ""} after the move.`);
  }

  // --- Stamping an edited note (both modes) and keeping its mirrors (Sync mode) ----

  markDirty(path: string): void {
    if (this.rootFor(path) !== null) this.dirty.set(path, ++this.edits);
  }

  /**
   * After a user edit is saved, stamp `modified`; in Sync mode, resync the
   * mirrored sections as well. A concept's `modified` is a fact about the
   * note, so it follows an edit in either mode: a date that stays put while
   * the text changes misleads whoever reads it, a person or an MCP client.
   * The stamp never writes into a note while it is being edited: Obsidian saves
   * while you type, and a plugin write landing between keystrokes races the
   * editor. It waits until the note is no longer the active editor and no
   * open editor holds unsaved text for it, then runs (flushPendingStamps).
   */
  scheduleStamp(file: TFile): void {
    if (!this.dirty.has(file.path)) return;
    window.clearTimeout(this.stampTimers.get(file.path));
    this.stampTimers.set(
      file.path,
      window.setTimeout(() => {
        this.stampTimers.delete(file.path);
        this.dirty.delete(file.path);
        this.pendingStamps.add(file.path);
        void this.flushPendingStamps();
      }, 2000),
    );
  }

  /** Run every waiting stamp whose note is no longer being edited. Called when the active note or layout changes. */
  async flushPendingStamps(): Promise<void> {
    for (const path of [...this.pendingStamps]) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) {
        this.pendingStamps.delete(path);
        continue;
      }
      if (this.dirty.has(path) || this.stampTimers.has(path) || (await this.isBeingEdited(file))) continue;
      this.pendingStamps.delete(path);
      try {
        if (!(await this.stamp(file))) this.pendingStamps.add(path);
      } catch (err) {
        this.debug("stamp-error", { path, message: (err as Error).message });
      }
    }
    for (const [path, embedding] of [...this.pendingEmbeddings]) {
      const file = this.app.vault.getAbstractFileByPath(path);
      if (file instanceof TFile && (await this.isBeingEdited(file))) continue;
      this.pendingEmbeddings.delete(path);
      if (file instanceof TFile) await this.writeEmbedding(file, embedding);
    }
  }

  /** True while the note is the active editor, or an open editor holds text not yet saved to disk. */
  async isBeingEdited(file: TFile): Promise<boolean> {
    if (this.app.workspace.getActiveViewOfType(MarkdownView)?.file?.path === file.path) return true;
    return this.hasUnsavedText(file);
  }

  /** True while an open editor holds text for the note that is not on disk yet. */
  async hasUnsavedText(file: TFile): Promise<boolean> {
    const workspace = this.app.workspace;
    const buffers: string[] = [];
    workspace.iterateAllLeaves((leaf) => {
      const view = leaf.view;
      if (view instanceof MarkdownView && view.file?.path === file.path) buffers.push(view.editor.getValue());
    });
    if (!buffers.length) return false;
    const disk = await this.app.vault.read(file);
    return buffers.some((b) => b !== disk);
  }

  /** Stamp one note; false when the write did not stick and should be retried. */
  private async stamp(file: TFile): Promise<boolean> {
    const state = this.files.get(file.path);
    if (!state?.analysis.isConcept || !state.analysis.frontmatter?.id) return true;
    const titleFor = this.titleFor(file.path);
    return this.write(file, (text) => {
      // Skip when the only change since the last stamp is `modified` itself.
      if (this.ownWrites.get(file.path)?.replace(/^modified:.*$/m, "") === text.replace(/^modified:.*$/m, "")) return text;
      let out = updateFrontmatter(text, { modified: isoSeconds(new Date()) });
      // Observe mode stops here: it records that the note changed, and leaves the rest of it as written.
      if (this.settings().mode !== "sync") return out;
      const concept = toBundleConcept(file.path, out);
      if (concept && mirrorDrift(concept.frontmatter, concept.body)) out = syncMirror(out, titleFor);
      // An existing ## Citations section follows frontmatter too (never created here).
      if (concept && hasCitationSection(concept.body) && citationMirrorDiagnostics(concept.frontmatter, concept.body).some((d) => d.code !== "citation-body-only")) {
        out = syncCitations(out);
      }
      return out;
    }, { background: true });
  }

  /** The similarity thresholds in force for a bundle. */
  similarity(root: string | null | undefined): { duplicate: number; similar: number; mislink: number } {
    const s = this.retrieval(root).values;
    return { duplicate: s.duplicateThreshold, similar: s.similarThreshold, mislink: s.mislinkThreshold };
  }

  /** Whether adding this many relationships at once needs the user to type the number. */
  mustTypeCount(relationships: number): boolean {
    return relationships > this.settings().bulkAddLimit;
  }

  /** The title of the concept at a vault path, when it has one. */
  titleAt(path: string): string | undefined {
    const t = this.files.get(path)?.analysis.frontmatter?.title;
    return typeof t === "string" && t.trim() ? t : undefined;
  }

  /**
   * Record a successful ingest in the concept's frontmatter: the
   * EmbeddingReference `mif-cli` reported (model, version, dimensions,
   * normalization, vector address). Metadata only; the vector stays in the
   * bundle's store.
   */
  async recordEmbedding(file: TFile, embedding: Record<string, unknown>): Promise<boolean> {
    // Like the stamp, this never lands in a note that is being edited: it waits until you leave it.
    if (await this.isBeingEdited(file)) {
      this.pendingEmbeddings.set(file.path, embedding);
      return true;
    }
    return this.writeEmbedding(file, embedding);
  }

  private async writeEmbedding(file: TFile, embedding: Record<string, unknown>): Promise<boolean> {
    const ok = await this.write(file, (text) => updateFrontmatter(text, { embedding }, { keepUnchanged: true }), { background: true });
    if (ok) await this.analyzeFile(file);
    return ok;
  }

  /** Ask for the new concept's title, then supersede `file` with it. */
  async supersede(file: TFile): Promise<void> {
    const fm = this.files.get(file.path)?.analysis.frontmatter;
    if (!fm) return;
    const current = typeof fm.title === "string" && fm.title.trim() ? fm.title.trim() : file.basename;
    new TitleModal(this.app, "Supersede with a new concept", `The new concept supersedes “${current}”: same type and namespace, valid from now. “${current}” stops being valid now.`, current, "Create", async (title) => {
      return (await this.createSuperseding(file, title)) !== undefined;
    }).open();
  }

  /**
   * Create a concept titled `title` that supersedes `file` (same type and
   * namespace, valid from now, with a `supersedes` relationship), in the same
   * folder; end the old concept's validity now if it is still open; open it.
   */
  async createSuperseding(file: TFile, title: string): Promise<TFile | undefined> {
    const root = this.rootFor(file.path);
    const fm = this.files.get(file.path)?.analysis.frontmatter;
    if (root === null || !fm) return undefined;
    const now = new Date();
    const oldPath = this.toBundlePath(root, file.path);
    const folder = oldPath.includes("/") ? oldPath.slice(0, oldPath.lastIndexOf("/")) : "";
    const nextPath = conceptPath(folder, title, (p) => this.app.vault.getAbstractFileByPath(this.toVaultPath(root, p)) !== null);
    const index = this.indexOfRoot(root);
    const text = supersedingConceptText({ path: oldPath, frontmatter: fm }, { path: nextPath, id: crypto.randomUUID(), now, title, ...(index ? { target: styledTarget(index, nextPath, oldPath, "relative") } : {}) });
    const refused = this.refusal(this.toVaultPath(root, nextPath), text);
    if (refused) {
      new Notice(`MIF: not created — ${refused}`);
      return undefined;
    }
    const created = await this.app.vault.create(this.toVaultPath(root, nextPath), text);
    const temporal = fm.temporal && typeof fm.temporal === "object" ? (fm.temporal as Record<string, unknown>) : {};
    const until = typeof temporal.validUntil === "string" ? Date.parse(temporal.validUntil) : NaN;
    if (Number.isNaN(until) || until > now.getTime()) {
      await this.write(file, (t) => applyEdit(t, ["temporal", "validUntil"], isoSeconds(now)), { follow: true });
    }
    this.debug("supersede", { from: file.path, to: created.path });
    await this.analyzeFile(created, { quiet: true });
    await this.analyzeFile(file, { quiet: true });
    this.rebuildIndexes(); // the "superseded" banner shows at once
    new Notice(`MIF: created ${created.basename}, which supersedes ${file.basename}.`);
    void this.app.workspace.openLinkText(created.path, "", false);
    return created;
  }

  // --- JSON-LD export and the round-trip check ---------------------------

  /** A bundle's name in export paths: its folder name, or the vault's name for the root bundle. */
  bundleName(root: string): string {
    return root ? root.split("/").pop()! : this.app.vault.getName();
  }

  /**
   * Write JSON-LD projections for the concepts at or under `scope` (a vault
   * path: one note, a folder, a bundle root, or "" for every bundle), laid
   * out as mif_convert's emit-jsonld. When a whole bundle is exported,
   * projections whose concept no longer exists go to the trash.
   */
  async exportJsonLd(scope: string): Promise<{ written: number; skipped: string[]; removed: number; folder: string }> {
    const folder = this.settings().exportFolder.replace(/^\/+|\/+$/g, "") || "dist/jsonld";
    const inScope = (p: string) => scope === "" || p === scope || p.startsWith(`${scope}/`);
    let written = 0;
    const skipped: string[] = [];
    const byBundle = new Map<string, string[]>();
    for (const [path, state] of [...this.files].sort(([a], [b]) => a.localeCompare(b))) {
      if (!inScope(path) || !state.analysis.isConcept) continue;
      const bundlePath = this.toBundlePath(state.root, path);
      byBundle.set(state.root, [...(byBundle.get(state.root) ?? []), bundlePath]);
      const jsonld = state.analysis.jsonld;
      if (!jsonld) {
        skipped.push(path);
        continue;
      }
      await this.writeVaultFile(exportPath(folder, this.bundleName(state.root), bundlePath), serializeJsonLd(jsonld));
      written++;
    }
    let removed = 0;
    for (const root of this.bundleRoots()) {
      if (!(scope === "" || scope === root) || !this.bundles.has(root)) continue;
      const existing = this.app.vault.getFiles().map((f) => f.path);
      for (const stale of staleExports(existing, folder, this.bundleName(root), byBundle.get(root) ?? [])) {
        const f = this.app.vault.getAbstractFileByPath(stale);
        if (f instanceof TFile) {
          await this.app.fileManager.trashFile(f);
          removed++;
        }
      }
    }
    this.debug("export-jsonld", { scope, folder, written, skipped: skipped.length, removed });
    return { written, skipped, removed, folder };
  }

  private async writeVaultFile(path: string, text: string): Promise<void> {
    const parts = path.split("/");
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join("/");
      if (!this.app.vault.getAbstractFileByPath(dir)) await this.app.vault.createFolder(dir);
    }
    const existing = this.app.vault.getAbstractFileByPath(path);
    if (existing instanceof TFile) {
      if ((await this.app.vault.read(existing)) !== text) await this.app.vault.modify(existing, text);
    } else {
      await this.app.vault.create(path, text);
    }
  }

  /** Invariant 4 for every concept: markdown → JSON-LD → markdown must be lossless. */
  async roundtripReport(): Promise<Array<{ path: string; drift: string }>> {
    const out: Array<{ path: string; drift: string }> = [];
    for (const [path, state] of [...this.files].sort(([a], [b]) => a.localeCompare(b))) {
      if (!state.analysis.isConcept || !state.analysis.jsonld) continue;
      const file = this.app.vault.getAbstractFileByPath(path);
      if (!(file instanceof TFile)) continue;
      const drift = roundtripDrift(await this.app.vault.cachedRead(file), this.bundles.get(state.root)?.namespaces);
      if (drift) out.push({ path, drift });
    }
    this.debug("roundtrip", { drifting: out.length });
    return out;
  }

  dispose(): void {
    // Reads counted but not yet written go to the access file now.
    void this.access.dispose();
    for (const t of this.stampTimers.values()) window.clearTimeout(t);
    this.stampTimers.clear();
    window.clearTimeout(this.indexTimer);
    if (this.renameBatch) window.clearTimeout(this.renameBatch.timer);
  }
}
