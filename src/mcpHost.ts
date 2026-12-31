// The vault side of the MCP server: a McpHost over MifManager and the
// mif-cli bridge, and the service that starts and stops the endpoint for
// this vault. Reads are here; what a client may write, and its rules, are in
// mcpWrites.ts.

import type { App } from "obsidian";
import type { Hit, IndexStatus, MifCli } from "./cliBridge";
import { buildProfile, chainSchema, checkClaims, plainNamespace, ontologyScopeText, openingText, orderRelationshipTypes, relationshipTypesOf, relationshipTypesText, type RelationshipTypeInfo, CORE_ENTITY_TYPES, decided, dependentLines, entitySlug, filterGaps, GAP_BATCH, profileOntologyId, trustOf, typedOptions, type Changes, type ConceptValidity, type Decisions, type GapKind, type GapRow } from "./engine";
import type { FileReview } from "./fileReview";
import { countOps, GapActions, mostOps, type Outcome } from "./gapActions";
import type { MifManager } from "./manager";
import type { McpEndpoint, startEndpoint } from "./mcp/http";
import type { AccessView, ClaimsView, DependentView, OntologyScopeView, RelatedView, RetrievalSettingsView, StoreIndexView, TypedLinksView } from "./mcp/host";
import type { Author, ConceptEdit, ConceptRef, ConceptSummary, ConceptView, EdgeView, EntityTypeView, EntityView, GapOutcome, GapPlanView, GapRequest, GapsView, McpHost, NewConceptInput, OntologyView, RelationshipWrite, Refused, Resolved, SearchHit, SearchRequest, StoreView, Unavailable, Vocabulary, Weighing } from "./mcp/host";
import { REVIEW_SOURCE, VaultWrites, type ReviewLevel } from "./mcpWrites";
import type { MifSettings } from "./settings";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/** How long a previewed gap plan can still be applied. */
const PLAN_MS = 15 * 60_000;

export class VaultMcpHost implements McpHost {
  constructor(
    private readonly app: App,
    private readonly manager: MifManager,
    private readonly cli: MifCli,
    private readonly settings: () => MifSettings,
    private readonly pluginDir: string = `${app.vault.configDir}/plugins/mif`,
  ) {
    this.gapActions = new GapActions(app, manager);
  }

  /** Shared with the gap panel. */
  readonly gapActions: GapActions;
  private readonly plans = new Map<string, { view: GapPlanView; rows: GapRow[]; changes: Changes; until: number }>();
  private written?: VaultWrites;

  /** The vault's write operations and their rules; see mcpWrites.ts. */
  private get write(): VaultWrites {
    return (this.written ??= new VaultWrites(this.app, this.manager, this.cli, this.settings, (path) => this.ref(path), this.pluginDir, () => this.entityTypes()));
  }

  writes() {
    return this.write.writes();
  }
  admit(count = 1) {
    return this.write.admit(count);
  }
  createConcept(input: NewConceptInput, author: Author) {
    return this.write.createConcept(input, author);
  }
  addRelationship(path: string, rel: RelationshipWrite, author: Author) {
    return this.write.addRelationship(path, rel, author);
  }
  updateRelationship(path: string, match: { type: string; target: string }, next: { type?: string; strength?: number }, author: Author) {
    return this.write.updateRelationship(path, match, next, author);
  }
  removeRelationship(path: string, match: { type: string; target: string }, author: Author) {
    return this.write.removeRelationship(path, match, author);
  }
  addCitation(path: string, citation: Record<string, unknown>, author: Author) {
    return this.write.addCitation(path, citation, author);
  }
  createEntity(bundle: string, entity: { type: string; name: string }, author: Author) {
    return this.write.createEntity(bundle, entity, author);
  }
  addEntityReference(path: string, entity: { urn: string; name?: string; role?: string }, author: Author) {
    return this.write.addEntityReference(path, entity, author);
  }
  ingest(bundle: string, author: Author, progress?: (done: number, total: number) => void) {
    return this.write.ingest(bundle, author, progress);
  }
  editConcept(path: string, edit: ConceptEdit, author: Author) {
    return this.write.editConcept(path, edit, author);
  }
  mergeConcepts(into: string, from: string[], body: string, author: Author) {
    return this.write.mergeConcepts(into, from, body, author);
  }

  /** Agent-written or agent-edited and not reviewed since: trustLevel uncertain, with sourceType agent_inferred or this server as sourceRef (spec §12). */
  reviewQueue(): ConceptRef[] {
    return this.manager.all().flatMap((a) => {
      const p = a.isConcept ? a.frontmatter?.provenance : undefined;
      const prov = p && typeof p === "object" ? (p as Record<string, unknown>) : undefined;
      const ref = prov?.trustLevel === "uncertain" && (prov.sourceType === "agent_inferred" || prov.sourceRef === REVIEW_SOURCE) ? this.ref(a.path) : undefined;
      return ref ? [ref] : [];
    });
  }

  /** Review of what agents write straight into files, where it is on. */
  fileReview?: FileReview;

  /** The review queue as the Review panel shows it: who wrote each concept, when, and whether past the MCP server. */
  reviewItems(): Array<{ concept: ConceptRef; agent: string; created?: string; direct: boolean; trust?: string }> {
    const queue = this.reviewQueue();
    const listed = new Set(queue.map((r) => r.path));
    const direct = (this.fileReview?.pending() ?? []).flatMap((a) => (listed.has(a.path) ? [] : (this.ref(a.path) ?? [])));
    return [...queue.map((concept) => ({ concept, direct: false })), ...direct.map((concept) => ({ concept, direct: true }))].map(({ concept, direct }) => {
      const fm = this.manager.get(concept.path)?.frontmatter ?? {};
      const prov = fm.provenance as Record<string, unknown>;
      const created = str(fm.created);
      const trust = str(prov.trustLevel);
      return { concept, direct, agent: [str(prov.agent) ?? "unknown agent", str(prov.agentVersion)].filter(Boolean).join(" "), ...(created ? { created } : {}), ...(trust ? { trust } : {}) };
    });
  }
  async promote(path: string, level: ReviewLevel): Promise<boolean> {
    const ok = await this.write.promote(path, level);
    // A promoted note is agent_inferred still: it must not come back as one nobody has seen.
    if (ok) await this.fileReview?.settle([path]);
    return ok;
  }
  /** The user accepts notes as they are, with the trust they give themselves. */
  accept(paths: string[]): Promise<boolean> {
    return this.fileReview?.settle(paths) ?? Promise.resolve(false);
  }
  reject(path: string) {
    return this.write.reject(path);
  }

  vault() {
    return { name: this.app.vault.getName(), purpose: this.settings().mcpPurpose.trim(), bundles: this.manager.bundleRoots() };
  }

  private ref(path: string): ConceptRef | undefined {
    const a = this.manager.get(path);
    if (!a?.isConcept) return undefined;
    const fm = a.frontmatter ?? {};
    const id = str(fm.id);
    return {
      ...(id && UUID.test(id) ? { id: `urn:mif:${id.toLowerCase()}` } : {}),
      path,
      bundle: a.root,
      title: str(fm.title) ?? path.split("/").pop()!.replace(/\.md$/, ""),
      ...(str(fm.type) ? { type: str(fm.type) } : {}),
    };
  }

  weigh(path: string, asOf: Date): Weighing | undefined {
    const a = this.manager.get(path);
    const f = this.manager.freshnessOf(path, asOf);
    if (!a?.isConcept || !f) return undefined;
    const provenance = a.frontmatter?.provenance;
    const sourceType = provenance && typeof provenance === "object" ? str((provenance as Record<string, unknown>).sourceType) : undefined;
    const trust = trustOf(a.frontmatter);
    return {
      freshness: f.state,
      ...(f.strength === undefined ? {} : { strength: f.strength }),
      ...(f.expiresAt ? { expires_at: f.expiresAt } : {}),
      ...(f.validFrom ? { valid_from: f.validFrom } : {}),
      ...(typeof f.validUntil === "string" ? { valid_until: f.validUntil } : {}),
      ...(f.recordedAt ? { recorded_at: f.recordedAt } : {}),
      ...(trust ? { trust } : {}),
      ...(sourceType ? { source_type: sourceType } : {}),
      level: a.level,
      errors: a.diagnostics.filter((d) => d.severity === "error").length,
      warnings: a.diagnostics.filter((d) => d.severity === "warning").length,
    };
  }

  validity(path: string, asOf: Date): ConceptValidity | undefined {
    return this.manager.get(path)?.isConcept ? this.manager.validityOf(path, asOf) : undefined;
  }

  private view(path: string, asOf: Date): ConceptView | undefined {
    const ref = this.ref(path);
    const weighing = this.weigh(path, asOf);
    const a = this.manager.get(path);
    if (!ref || !weighing || !a) return undefined;
    const fm = (a.frontmatter ?? {}) as Record<string, unknown>;
    const entity = fm.entity && typeof fm.entity === "object" ? (fm.entity as Record<string, unknown>) : undefined;
    const access = this.manager.accessOf(path);
    return {
      ...ref,
      ...(str(fm.namespace) ? { namespace: str(fm.namespace) } : {}),
      ...(str(entity?.entity_type) ? { entity_type: str(entity?.entity_type) } : {}),
      ...(access ? { local_access: { count: access.count, last: access.last } } : {}),
      weighing,
      frontmatter: structuredClone(fm),
      body: a.body ?? "",
    };
  }

  resolve(ref: string, asOf: Date): Resolved {
    const raw = ref.trim();
    const uuid = raw.replace(/^urn:mif:/i, "");
    let paths: string[] = [];
    let byName = false;
    if (UUID.test(uuid)) {
      // Every note is checked, not the bundle's id index: that index keeps one path per id, so it
      // cannot show two notes carrying the same id. Two matches are ambiguous, never a silent pick.
      const want = uuid.toLowerCase();
      paths = this.manager.all().flatMap((a) => (a.isConcept && str(a.frontmatter?.id)?.toLowerCase() === want ? [a.path] : []));
    } else {
      const p = raw.replace(/^\/+/, "");
      if (this.manager.get(p)?.isConcept) paths = [p];
      else paths = this.manager.bundleRoots().map((root) => this.manager.toVaultPath(root, p)).filter((v) => this.manager.get(v)?.isConcept);
      if (paths.length === 0) {
        paths = this.byTitle(raw);
        byName = true;
      }
    }
    paths = [...new Set(paths)].sort();
    // A superseded concept and the one that replaced it usually share a title. When exactly one of
    // the concepts a title names is valid at the time asked about, that one is meant; the others are
    // named in the answer, never dropped silently. An id or a path is never resolved this way.
    if (paths.length > 1 && byName) {
      const valid = paths.filter((p) => !["expired", "not-yet-valid"].includes(this.manager.freshnessOf(p, asOf)?.state ?? ""));
      if (valid.length === 1) {
        const concept = this.view(valid[0]!, asOf);
        if (concept) return { concept: { ...concept, set_aside: paths.filter((p) => p !== valid[0]) } };
      }
    }
    if (paths.length > 1) return { ambiguous: paths.slice(0, 12).map((v) => `${v} — ${this.ref(v)?.title ?? ""}`) };
    const concept = paths[0] === undefined ? undefined : this.view(paths[0], asOf);
    return concept ? { concept } : { missing: true };
  }

  /**
   * Concepts a title reference names, most specific reading first: the whole
   * title, then the reference as a word of the title ("C08" is a word of
   * "C08 Supply Chain" but not of "C08.01 Planning"), then any title that
   * contains it. The first reading that matches anything decides.
   */
  private byTitle(ref: string): string[] {
    const want = ref.trim().toLowerCase();
    if (want.length < 2) return [];
    const titled = this.manager.all().flatMap((a) => {
      const t = a.isConcept ? str(a.frontmatter?.title) : undefined;
      return t ? [{ path: a.path, title: t.toLowerCase() }] : [];
    });
    const exact = titled.filter((c) => c.title === want);
    if (exact.length) return exact.map((c) => c.path);
    const escaped = want.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const word = new RegExp(`(^|[^\\w.-])${escaped}($|[^\\w.-])`);
    const worded = titled.filter((c) => word.test(c.title));
    if (worded.length) return worded.map((c) => c.path);
    return titled.filter((c) => c.title.includes(want)).map((c) => c.path);
  }

  uniqueTitles(): Set<string> {
    const seen = new Map<string, number>();
    for (const a of this.manager.all()) {
      const t = a.isConcept ? str(a.frontmatter?.title)?.toLowerCase() : undefined;
      if (t) seen.set(t, (seen.get(t) ?? 0) + 1);
    }
    return new Set([...seen].filter(([, n]) => n === 1).map(([t]) => t));
  }

  edges(path: string): EdgeView[] {
    const ctx = this.manager.indexFor(path);
    if (!ctx) return [];
    const at = (bundlePath: string | undefined) => (bundlePath === undefined ? undefined : this.ref(this.manager.toVaultPath(ctx.info.root, bundlePath)));
    const edge = (direction: EdgeView["direction"], e: { type: string; target: string; strength?: number }, other: string | undefined): EdgeView => {
      const concept = at(other);
      return { type: e.type, direction, target: e.target, ...(e.strength === undefined ? {} : { strength: e.strength }), ...(concept ? { concept } : {}) };
    };
    return [
      ...(ctx.index.outgoing.get(ctx.bundlePath) ?? []).map((e) => edge("outgoing", e, e.resolved)),
      ...(ctx.index.incoming.get(ctx.bundlePath) ?? []).map((e) => edge("incoming", e, e.from)),
    ];
  }

  signatures(): Map<string, string> {
    // A short hash is enough: a collision only means one change goes untold.
    const hash = (text: string) => {
      let h = 5381;
      for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
      return `${text.length}:${h}`;
    };
    const out = new Map<string, string>();
    for (const a of this.manager.all()) {
      const id = a.isConcept ? this.ref(a.path)?.id : undefined;
      // A duplicated id is not resolvable to one note; the first note stands for it here.
      if (id && !out.has(id)) out.set(id, hash(`${a.path}\n${JSON.stringify(a.frontmatter ?? {})}\n${a.body ?? ""}`));
    }
    for (const e of this.entities()) out.set(e.urn, hash(JSON.stringify([e.name, e.type, e.aliases, e.recorded, e.references.map((r) => [r.concept.path, r.role])])));
    for (const o of this.ontologies()) out.set(o.uri, hash(JSON.stringify([o.id, o.version, o.entity_types, o.namespaces])));
    return out;
  }

  concepts(): ConceptSummary[] {
    return this.manager.all().flatMap((a) => {
      const ref = a.isConcept ? this.ref(a.path) : undefined;
      if (!ref) return [];
      const fm = (a.frontmatter ?? {}) as Record<string, unknown>;
      const entity = fm.entity && typeof fm.entity === "object" ? (fm.entity as Record<string, unknown>) : undefined;
      return [{ ...ref, ...(str(fm.namespace) ? { namespace: str(fm.namespace) } : {}), ...(str(entity?.entity_type) ? { entity_type: str(entity?.entity_type) } : {}) }];
    });
  }

  entities(): EntityView[] {
    const out: EntityView[] = [];
    for (const bundle of this.manager.bundleRoots()) {
      for (const [urn, e] of this.manager.entityIndex(bundle)) {
        const references = e.refs.flatMap((r) => {
          const concept = this.ref(r.path);
          return concept ? [{ concept, ...(r.role ? { role: r.role } : {}) }] : [];
        });
        const name = e.record?.name ?? e.refs.find((r) => r.name)?.name;
        // urn:mif:entity:<type>:<slug>
        const type = e.record?.type ?? e.record?.typeSegment ?? urn.split(":")[3];
        out.push({ urn, ...(name ? { name } : {}), ...(type ? { type } : {}), aliases: e.record?.aliases ?? [], bundle, recorded: !!e.record, references });
      }
    }
    return out.sort((a, b) => a.urn.localeCompare(b.urn));
  }

  thresholds(bundle: string) {
    return this.manager.similarity(bundle);
  }

  private async cliProblem(): Promise<Unavailable | undefined> {
    const why = this.cli.unavailable() ?? (await this.cli.checkVersion());
    return why ? { unavailable: `This needs mif-cli: ${why}` } : undefined;
  }

  private hit(h: Hit): SearchHit {
    const concept = h.path ? this.ref(h.path) : undefined;
    return {
      id: h.id,
      ...(concept ? { concept } : {}),
      ...(h.title ? { title: h.title } : {}),
      ...(h.cosine === undefined ? {} : { cosine: h.cosine }),
      ...(h.heading ? { heading: h.heading } : {}),
      ...(h.text ? { passage: h.text } : {}),
      ...(h.context ? { context: h.context } : {}),
      ...(h.fused === undefined ? {} : { fused: h.fused }),
      ...(h.keywordRank === undefined ? {} : { keyword_rank: h.keywordRank }),
      ...(h.keywordOnly ? { keyword_only: true } : {}),
    };
  }

  related(paths: Array<string | undefined>, offset: number, asOf: Date): RelatedView[][] {
    const found = this.manager.expand(paths, asOf, { offset });
    return paths.map((_, i) =>
      (found?.[i] ?? []).flatMap((n) => {
        const concept = this.ref(n.path);
        return concept ? [{ concept, type: n.type, direction: n.direction, ...(n.text ? { text: n.text } : {}), ...(n.also !== undefined ? { also_result: n.also } : {}) }] : [];
      }),
    );
  }

  async similar(path: string, limit: number): Promise<SearchHit[] | Unavailable> {
    const down = await this.cliProblem();
    if (down) return down;
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file || !("extension" in file)) return { unavailable: `No note at ${path}.` };
    const hits = await this.cli.similarRanked(file as never, limit);
    if (!Array.isArray(hits)) return { unavailable: [hits.title, hits.detail].filter(Boolean).join(": ") };
    return hits.map((h) => this.hit(h));
  }

  async store(bundle: string): Promise<StoreView | Unavailable> {
    const down = await this.cliProblem();
    if (down) return down;
    if (!(await this.cli.hasStore(bundle))) return { unavailable: "Nothing ingested yet: this bundle has no vector store. Ask the user to run “Ingest this bundle into the vector store” in Obsidian." };
    const status = await this.cli.status(bundle);
    const at = (state: string) => status.coverage.rows.filter((r) => r.state === state).map((r) => this.manager.toVaultPath(bundle, r.path));
    return {
      bundle,
      ...(status.stats ? { stored: status.stats.count } : {}),
      current: at("current").length,
      changed: at("changed"),
      never: at("never"),
      refused: this.cli.refusals(bundle).map((r) => ({ path: r.path, reason: [r.problem.title, r.problem.detail].filter(Boolean).join(": ") })),
      orphans: status.prunable.length,
      index: this.indexView(status.index),
    };
  }

  private indexView(s: IndexStatus): StoreIndexView {
    return {
      file: s.file,
      recorded: s.recorded,
      active: s.active,
      indexes: s.indexes.map((i) => {
        const r = i.record;
        const p = r.previous;
        return {
          store: i.store,
          active: i.active,
          exists: i.exists,
          ...(r.model ? { model: r.model } : {}),
          ...(r.modelVersion ? { model_version: r.modelVersion } : {}),
          ...(r.dimensions === undefined ? {} : { dimensions: r.dimensions }),
          ...(r.normalized === undefined ? {} : { normalized: r.normalized }),
          ...(r.pluginVersion ? { plugin_version: r.pluginVersion } : {}),
          ...(r.cliVersion ? { cli_version: r.cliVersion } : {}),
          ...(r.builtAt ? { built_at: r.builtAt } : {}),
          ...(r.updatedAt ? { updated_at: r.updatedAt } : {}),
          ...(r.documents === undefined ? {} : { documents: r.documents }),
          ...(r.passages === undefined ? {} : { passages: r.passages }),
          ...(r.digest ? { digest: r.digest } : {}),
          ledger_entries: i.entries,
          ...(p
            ? {
                previous: {
                  ...(p.store ? { store: p.store } : {}),
                  ...(p.documents === undefined ? {} : { documents: p.documents }),
                  ...(p.passages === undefined ? {} : { passages: p.passages }),
                  ...(p.digest ? { digest: p.digest } : {}),
                  ...(p.builtAt ? { built_at: p.builtAt } : {}),
                  ...(p.digest && r.digest ? { digest_matches: p.digest === r.digest } : {}),
                },
              }
            : {}),
        };
      }),
      ...(s.binary ? { cli_model: { model: s.binary.model, ...(s.binary.modelVersion ? { model_version: s.binary.modelVersion } : {}), dimensions: s.binary.dimensions } } : {}),
      ...(s.expected ? { expected_model: s.expected } : {}),
      ...(s.refusal ? { search_refused: s.refusal } : {}),
      embedding_blocks: { written: s.blocks.writes, held: s.blocks.held, match: s.blocks.match, missing: s.blocks.missing, differs: s.blocks.differs, unjudged: s.blocks.unjudged, carried: s.blocks.carried },
      notes: s.notes,
    };
  }

  claims(paths?: string[]): ClaimsView {
    const out: ClaimsView = { concepts: 0, lines: 0, problems: [], unverifiable: 0 };
    for (const root of this.manager.bundleRoots()) {
      const index = this.manager.indexOfRoot(root);
      if (!index) continue;
      const mine = paths?.filter((p) => this.manager.rootFor(p) === root).map((p) => this.manager.toBundlePath(root, p));
      if (mine && !mine.length) continue;
      const report = checkClaims(index, mine);
      const at = (bundlePath: string) => this.ref(this.manager.toVaultPath(root, bundlePath));
      out.concepts += report.concepts;
      out.lines += report.lines;
      out.unverifiable += report.unverifiable.filter((u) => at(u.path)).length;
      for (const p of report.problems) {
        const concept = at(p.path);
        if (!concept) continue;
        out.problems.push({
          concept,
          kind: p.kind,
          ...(p.line === undefined ? {} : { line: (index.concepts.get(p.path)?.bodyLine ?? 0) + p.line + 1 }),
          text: p.text,
          ...(p.missing ? { missing: p.missing } : {}),
          ...(p.sources ? { sources: p.sources.flatMap((s) => at(s) ?? []) } : {}),
        });
      }
    }
    return out;
  }

  dependents(path: string, oldLines: string[], skip: string[] = []): DependentView[] {
    const ctx = this.manager.indexFor(path);
    if (!ctx) return [];
    const at = (bundlePath: string) => this.ref(this.manager.toVaultPath(ctx.info.root, bundlePath));
    const left = new Set(skip);
    return dependentLines(ctx.index, ctx.bundlePath, oldLines).flatMap((d) => {
      const concept = at(d.path);
      if (!concept || left.has(concept.path)) return [];
      const declares = (ctx.index.outgoing.get(d.path) ?? []).filter((e) => e.resolved === ctx.bundlePath).map((e) => e.type);
      return [{
        concept,
        line: (ctx.index.concepts.get(d.path)?.bodyLine ?? 0) + d.line + 1,
        text: d.text,
        rests_on: d.rests_on,
        via: d.via,
        shared_sources: d.shared_sources.flatMap((s) => at(s) ?? []),
        shared_figures: d.shared_figures,
        declares: [...new Set(declares)].sort(),
      }];
    });
  }

  typedLinks(bundle: string): TypedLinksView | Unavailable {
    const info = this.manager.bundleInfo(bundle);
    if (!info?.index) return { unavailable: `Bundle "${bundle}" has no index yet.` };
    const declared = new Map<string, number>();
    for (const c of info.index.concepts.values()) {
      const o = c.frontmatter.ontology;
      const id = o && typeof o === "object" && !Array.isArray(o) ? (o as Record<string, unknown>).id : undefined;
      if (typeof id === "string") declared.set(id, (declared.get(id) ?? 0) + 1);
    }
    const ontology = profileOntologyId(declared, info.corpus, this.settings().defaultOntology);
    if (!ontology) return { unavailable: declared.size ? "None of the ontologies this bundle's concepts declare is loaded, so there are no typed relationships to offer." : "No concept in this bundle declares an ontology, so there are no typed relationships to offer." };
    try {
      const profile = buildProfile({ ontologyId: ontology, corpus: info.corpus, index: info.index, root: bundle, entities: info.entities.values(), noteFolders: this.settings().ontologyNoteFolders });
      const schema = chainSchema(ontology, info.corpus);
      const said = new Map<string, number>();
      for (const s of profile.stated ?? []) said.set(`${s.from}\u0000${s.to}`, (said.get(`${s.from}\u0000${s.to}`) ?? 0) + 1);
      const pairs = profile.pairs.flatMap((p) => {
        const options = p.rel === "relates-to" ? typedOptions(schema, p.from, p.to) : [];
        const count = p.count - (said.get(`${p.from}\u0000${p.to}`) ?? 0);
        return options.length && count > 0 ? [{ from: p.from, to: p.to, count, options }] : [];
      });
      return {
        bundle,
        ontology,
        relates_to: profile.measures.relatesTo,
        typable: profile.measures.relatesToTypable ?? 0,
        stated: (profile.stated ?? []).flatMap((s) => {
          const from = this.ref(s.file);
          const to = this.ref(s.target);
          return from && to ? [{ from, to, type: s.rel, evidence: s.evidence }] : [];
        }),
        unstated: profile.measures.relatesToUnstated ?? 0,
        unstated_pairs: pairs.sort((a, b) => b.count - a.count),
      };
    } catch (err) {
      return { unavailable: `The ontology chain of ${ontology} cannot be read: ${(err as Error).message}` };
    }
  }

  duplicateIds(): Array<{ id: string; paths: string[] }> {
    const by = new Map<string, string[]>();
    for (const a of this.manager.all()) {
      const id = a.isConcept ? str(a.frontmatter?.id)?.toLowerCase() : undefined;
      if (id && UUID.test(id)) by.set(id, [...(by.get(id) ?? []), a.path]);
    }
    return [...by].filter(([, paths]) => paths.length > 1).map(([id, paths]) => ({ id: `urn:mif:${id}`, paths: paths.sort() })).sort((a, b) => a.id.localeCompare(b.id));
  }

  noteAccess(path: string): void {
    this.manager.noteAccess(path);
  }

  accessStatus(bundles: string[]): AccessView {
    const each = bundles.map((bundle) => {
      const a = this.manager.accessStatus(bundle);
      return { bundle, tracking: a.tracking, reinforces_freshness: a.reinforcesFreshness, file: a.file, concepts: a.concepts, ...(a.problem ? { problem: a.problem } : {}) };
    });
    // With no bundle to ask, this device's own settings answer.
    const device = this.manager.retrieval(undefined).values;
    return {
      tracking: each.length ? each.some((b) => b.tracking) : device.accessTracking,
      reinforces_freshness: each.length ? each.some((b) => b.reinforces_freshness) : device.accessReinforcesFreshness,
      bundles: each,
    };
  }

  retrievalSettings(bundles: string[]): RetrievalSettingsView[] {
    return bundles.map((bundle) => {
      const r = this.manager.retrieval(bundle);
      const file = this.manager.configPath(bundle);
      return { bundle, file, settings: { ...r.settings }, problems: r.problems.map((p) => `${file}${p.path}: ${p.message}`) };
    });
  }

  graphTools(): boolean {
    return this.settings().mcpGraphTools === true;
  }

  relationshipTypes(): RelationshipTypeInfo[] {
    const roots = this.manager.bundleRoots();
    const infos = roots.flatMap((root) => this.manager.bundleInfo(root) ?? []);
    // A bundle's own declared types (.mif/config.yaml relationship_types); the core types are added by the engine.
    const own = infos.flatMap((info) => [...info.registry.types.values()].filter((t) => !t.core).map((t): RelationshipTypeInfo => ({ type: t.token, ...(t.description ? { description: t.description } : {}), from: [], to: [], source: "bundle configuration" })));
    return orderRelationshipTypes(relationshipTypesOf(infos.map((info) => info.corpus), own), this.vocabulary().relationship_types);
  }

  entityNames(): Map<string, string> {
    const out = new Map<string, string>();
    for (const a of this.manager.all()) {
      const entity = a.isConcept ? a.frontmatter?.entity : undefined;
      const name = entity && typeof entity === "object" ? str((entity as Record<string, unknown>).name) : undefined;
      if (name) out.set(a.path, name);
    }
    return out;
  }

  opening(path: string, max: number): string | undefined {
    const a = this.manager.get(path);
    return a?.isConcept ? openingText(a.frontmatter ?? {}, a.body ?? "", max) || undefined : undefined;
  }

  ontologyScopes(bundles: string[]): OntologyScopeView[] {
    return bundles.flatMap((bundle) => {
      const status = this.manager.ontologyStatus(bundle);
      if (!status) return [];
      const { selection } = status;
      return [{
        bundle,
        scope: status.scope,
        scope_source: status.source,
        loaded: selection.loaded.map((o) => ({ id: o.id, version: o.version, source: o.from, reasons: [...o.reasons] })),
        left_out: selection.leftOut.length,
        left_out_ids: [...selection.leftOut],
        missing: [...selection.missing],
        text: ontologyScopeText(selection, 40),
      }];
    });
  }

  /** The ontology catalog says where ontologies are published; learn it before serving, when the user allows downloads. */
  async prepare(): Promise<void> {
    await this.manager.refreshOntologyCatalog();
  }

  ontologies(): OntologyView[] {
    // Every ontology is addressed as urn:mif:ontology:<id> (owner decision, plan M63). Where it is
    // published is kept as information: the uri this vault's concepts declare for it; failing that,
    // its address in the mif-spec.dev catalog, if this definition is the catalog's own (same sha256).
    const uris = new Map<string, string>();
    for (const a of this.manager.all()) {
      const o = a.isConcept ? a.frontmatter?.ontology : undefined;
      if (o && typeof o === "object") {
        const ref = o as Record<string, unknown>;
        const id = str(ref.id);
        const uri = str(ref.uri);
        if (id && uri && !uris.has(id)) uris.set(id, uri);
      }
    }
    const out = new Map<string, OntologyView>();
    for (const bundle of this.manager.bundleRoots()) {
      for (const def of this.manager.bundleInfo(bundle)?.corpus.values() ?? []) {
        const seen = out.get(def.id);
        if (seen) {
          if (!seen.bundles.includes(bundle)) seen.bundles.push(bundle);
          continue;
        }
        const namespaces: string[] = [];
        const walk = (tree: unknown, prefix: string) => {
          if (!tree || typeof tree !== "object" || Array.isArray(tree)) return;
          for (const [k, v] of Object.entries(tree as Record<string, unknown>)) {
            if (k === "children") walk(v, prefix);
            else if (v && typeof v === "object" && !Array.isArray(v)) {
              namespaces.push(plainNamespace(prefix ? `${prefix}/${k}` : k));
              walk((v as Record<string, unknown>).children, prefix ? `${prefix}/${k}` : k);
            }
          }
        };
        walk(def.namespaceTree, "");
        const declared = uris.get(def.id);
        const catalog = declared ? undefined : this.manager.ontologyAddress(def);
        const note = declared || catalog ? undefined : this.manager.ontologyInCatalog(def.id) ? "This copy differs from the one the mif-spec.dev catalog publishes under the same id." : "Not listed in the mif-spec.dev catalog, or the catalog is not known.";
        out.set(def.id, {
          id: def.id,
          version: def.version,
          uri: `urn:mif:ontology:${def.id}`,
          ...(declared ?? catalog ? { published_at: declared ?? catalog } : {}),
          address: declared ? "declared" : catalog ? "catalog" : "local",
          ...(note ? { address_note: note } : {}),
          ...(def.description ? { description: def.description } : {}),
          extends: [...def.extends],
          entity_types: def.entityTypes.map((t) => ({ name: t.name, base: t.base, subtype_of: [...(t.subtype_of ?? [])], ...(t.description ? { description: t.description } : {}) })),
          namespaces: [...new Set(namespaces)],
          bundles: [bundle],
          source: def.source,
        });
      }
    }
    return [...out.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  subtypes(type: string): string[] {
    const norm = (t: string) => t.toLowerCase().replace(/[^a-z0-9]/g, "");
    const children = new Map<string, Set<string>>();
    for (const o of this.ontologies()) {
      for (const t of o.entity_types) {
        for (const parent of t.subtype_of) children.set(norm(parent), (children.get(norm(parent)) ?? new Set()).add(t.name));
      }
    }
    const found = new Map<string, string>([[norm(type), type]]);
    const queue = [norm(type)];
    while (queue.length) {
      for (const child of children.get(queue.shift()!) ?? []) {
        if (found.has(norm(child))) continue;
        found.set(norm(child), child);
        queue.push(norm(child));
      }
    }
    return [...found.values()];
  }

  entityTypes(): EntityTypeView[] {
    const out = new Map<string, EntityTypeView>();
    const roots = this.manager.bundleRoots();
    for (const name of CORE_ENTITY_TYPES) out.set(entitySlug(name), { name, slug: entitySlug(name), source: "core", subtype_of: [], bundles: [...roots], entities: 0, concepts: 0 });
    for (const o of this.ontologies()) {
      for (const t of o.entity_types) {
        const slug = entitySlug(t.name);
        const seen = out.get(slug);
        if (seen) {
          for (const b of o.bundles) if (!seen.bundles.includes(b)) seen.bundles.push(b);
          continue;
        }
        out.set(slug, { name: t.name, slug, source: o.id, base: t.base, ...(t.description ? { description: t.description } : {}), subtype_of: [...t.subtype_of], bundles: [...o.bundles], entities: 0, concepts: 0 });
      }
    }
    for (const e of this.entities()) {
      const t = e.recorded ? out.get(e.urn.split(":")[3] ?? "") : undefined;
      if (t) t.entities++;
    }
    for (const a of this.manager.all()) {
      const entity = a.isConcept ? a.frontmatter?.entity : undefined;
      const type = entity && typeof entity === "object" ? str((entity as Record<string, unknown>).entity_type) : undefined;
      const t = type ? out.get(entitySlug(type)) : undefined;
      if (t) t.concepts++;
    }
    // Core types first, in their own order; then each ontology's, by name.
    const all = [...out.values()];
    return [...all.filter((t) => t.source === "core"), ...all.filter((t) => t.source !== "core").sort((a, b) => a.source.localeCompare(b.source) || a.name.localeCompare(b.name))];
  }

  private vocab?: { at: number; value: Vocabulary };

  vocabulary(): Vocabulary {
    // Asked for on every request, to put the vault's own values into the tool schemas; a few seconds stale is fine.
    if (this.vocab && Date.now() - this.vocab.at < 5_000) return this.vocab.value;
    const count = () => new Map<string, number>();
    const add = (m: Map<string, number>, v: string | undefined) => v && m.set(v, (m.get(v) ?? 0) + 1);
    const types = count(), entityTypes = count(), namespaces = count(), relationships = count(), folders = count(), trust = count();
    for (const a of this.manager.all()) {
      if (!a.isConcept) continue;
      const fm = (a.frontmatter ?? {}) as Record<string, unknown>;
      add(types, str(fm.type));
      add(namespaces, str(fm.namespace));
      add(entityTypes, fm.entity && typeof fm.entity === "object" ? str((fm.entity as Record<string, unknown>).entity_type) : undefined);
      add(trust, trustOf(a.frontmatter));
      if (a.path.includes("/")) add(folders, a.path.slice(0, a.path.indexOf("/")));
      for (const r of Array.isArray(fm.relationships) ? fm.relationships : []) add(relationships, r && typeof r === "object" ? str((r as Record<string, unknown>).type) : undefined);
    }
    const ranked = (m: Map<string, number>) => [...m].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([v]) => v);
    const value = { types: ranked(types), entity_types: ranked(entityTypes), namespaces: ranked(namespaces), relationship_types: ranked(relationships), folders: ranked(folders), trust: ranked(trust), bundles: this.manager.bundleRoots() };
    this.vocab = { at: Date.now(), value };
    return value;
  }

  async gaps(bundle: string, progress?: (done: number, total: number) => void): Promise<GapsView | Unavailable> {
    const down = await this.cliProblem();
    if (down) return down;
    const report = await this.cli.gaps(bundle, progress);
    if (!("unlinked" in report)) return { unavailable: [report.title, report.detail].filter(Boolean).join(": ") };
    const decisions = await this.decisionsOf(bundle);
    if ("unavailable" in decisions) return decisions;
    const open = (kind: GapKind, rows: GapRow[]) => rows.filter((r) => !decided(decisions.held, kind, r));
    const [unlinked, mislinks] = [open("unlinked", report.unlinked), open("mislinks", report.mislinks)];
    const pair = (p: { aPath?: string; bPath?: string; cosine: number }) => {
      const a = p.aPath ? this.ref(p.aPath) : undefined;
      const b = p.bPath ? this.ref(p.bPath) : undefined;
      return { ...(a ? { a } : {}), ...(b ? { b } : {}), cosine: p.cosine };
    };
    const left = report.unlinked.length + report.mislinks.length - unlinked.length - mislinks.length;
    return { bundle, compared: report.compared, unlinked: unlinked.map(pair), mislinks: mislinks.map(pair), decided: left };
  }

  private async decisionsOf(bundle: string): Promise<{ held: Decisions } | Unavailable> {
    try {
      return { held: await this.gapActions.decisions(bundle) };
    } catch (err) {
      return { unavailable: (err as Error).message };
    }
  }

  private gapPair(r: GapRow) {
    const a = r.aPath ? this.ref(r.aPath) : undefined;
    const b = r.bPath ? this.ref(r.bPath) : undefined;
    return { ...(a ? { a } : {}), ...(b ? { b } : {}), cosine: r.cosine };
  }

  async planGaps(bundle: string, request: GapRequest, progress?: (done: number, total: number) => void): Promise<GapPlanView | Refused | Unavailable> {
    const down = await this.cliProblem();
    if (down) return down;
    const report = await this.cli.gaps(bundle, progress);
    if (!("unlinked" in report)) return { unavailable: [report.title, report.detail].filter(Boolean).join(": ") };
    const decisions = await this.decisionsOf(bundle);
    if ("unavailable" in decisions) return decisions;
    const acts = this.gapActions;
    const wanted = request.pairs && new Set(request.pairs.flatMap(([a, b]) => [`${a}|${b}`, `${b}|${a}`]));
    const drop = (r: GapRow) =>
      !r.aPath || !r.bPath || decided(decisions.held, request.kind, r) || (wanted !== undefined && !wanted.has(`${r.aPath}|${r.bPath}`)) || (request.only !== undefined && !acts.edges(r).some((e) => e.type === request.only));
    const rows = filterGaps<GapRow>(report[request.kind], { min: request.min, max: request.max, entityType: request.entityType, sameType: request.sameType, query: request.query }, (p) => acts.facts(p), drop);
    // Every pair only to add, and only above a threshold: the tool checks this too, and what is planned here is what is written.
    if (request.all && (request.action !== "relate" || request.kind !== "unlinked" || request.min === undefined)) return { refused: "Every pair can be planned only to relate unlinked pairs at or above a threshold." };
    const page = request.all ? rows : rows.slice(request.offset, request.offset + Math.min(request.limit, GAP_BATCH));
    let changes: Changes;
    try {
      changes = this.gapChanges(bundle, request, page);
    } catch (err) {
      return { refused: (err as Error).message };
    }
    const plan = crypto.randomUUID();
    const view: GapPlanView = { plan, bundle, request, matching: rows.length, covers: page.length, pairs: (request.all ? page.slice(0, request.limit) : page).map((r) => this.gapPair(r)), relationships: countOps(changes), notes: changes.size, most: mostOps(changes) };
    const now = Date.now();
    for (const [id, p] of this.plans) if (p.until <= now) this.plans.delete(id);
    // A few plans at a time: an agent that keeps planning must not fill memory.
    while (this.plans.size >= 8) this.plans.delete(this.plans.keys().next().value!);
    this.plans.set(plan, { view, rows: page, changes, until: now + PLAN_MS });
    return view;
  }

  private gapChanges(bundle: string, q: GapRequest, rows: GapRow[]): Changes {
    if (q.action === "relate") return this.gapActions.planAdd(bundle, rows, q.type ?? "");
    if (q.action === "remove") return this.gapActions.planRemove(rows, q.only);
    if (q.action === "retype") return this.gapActions.planRetype(rows, q.type ?? "", q.only);
    return new Map();
  }

  declares(type: string): boolean {
    return this.manager.bundleRoots().some((r) => this.manager.bundleInfo(r)?.registry.types.has(type));
  }

  gapPlan(plan: string): GapPlanView | undefined {
    const p = this.plans.get(plan);
    return p && p.until > Date.now() ? p.view : undefined;
  }

  gapNeedsCount({ request, relationships }: GapPlanView): boolean {
    return !!request.all && this.manager.mustTypeCount(relationships);
  }

  async applyGaps(plan: string, author: Author, typed?: number, progress?: (done: number, total: number) => void): Promise<GapOutcome | Refused> {
    const held = this.plans.get(plan);
    if (!held || held.until <= Date.now()) return { refused: "That plan is gone. Preview again." };
    // The tool asks for the number; this is what holds it to the number.
    if (this.gapNeedsCount(held.view) && typed !== held.view.relationships) return { refused: `The plan adds ${held.view.relationships} relationships, and the user must type that number first.` };
    // Taken before the work starts, so that it is made once however often it is asked for.
    this.plans.delete(plan);
    const { view, rows } = held;
    const { request, bundle } = view;
    const who = `${author.agent}${author.agent_version ? ` ${author.agent_version}` : ""}`;
    if (request.action === "decide") {
      try {
        const decisions = await this.gapActions.decide(bundle, request.kind, rows, who);
        this.write.gapsDone(author, "gaps-decide", `${decisions} decided`, `decided ${decisions} pair(s) of the relationship gap report`);
        return { relationships: 0, decisions, changed: [], skipped: [] };
      } catch (err) {
        return { refused: (err as Error).message };
      }
    }
    // Only what was previewed is changed. A pair that has gained a relationship since, or been decided on, is dropped by planning it again; the rest pass over what no longer fits.
    let changes = held.changes;
    if (request.action === "relate") {
      const decisions = await this.decisionsOf(bundle);
      if ("unavailable" in decisions) return { refused: decisions.unavailable };
      changes = this.gapChanges(bundle, request, rows.filter((r) => !decided(decisions.held, request.kind, r)));
    }
    const action = `gaps-${request.action}`;
    const verb = { relate: "added", remove: "removed", retype: "changed", decide: "" }[request.action];
    let r: Outcome;
    try {
      r = await this.gapActions.apply(changes, {
        write: (path, edit) => this.write.changeForGaps(path, author, action, edit),
        ...(progress ? { progress } : {}),
        record: { root: bundle, by: who, label: (n, notes) => `${n} relationship${n === 1 ? "" : "s"} ${verb} in ${notes} note${notes === 1 ? "" : "s"}` },
      });
    } catch (err) {
      return { refused: (err as Error).message };
    }
    this.write.gapsDone(author, action, `${r.relationships} ${verb}, ${r.skipped.length} note(s) left`, `${verb} ${r.relationships} relationship(s) in ${r.changed.length} note(s)`);
    return { relationships: r.relationships, decisions: 0, changed: r.changed, skipped: r.skipped };
  }

  async search(request: SearchRequest): Promise<SearchHit[] | Unavailable> {
    const why = this.cli.unavailable() ?? (await this.cli.checkVersion());
    if (why) return { unavailable: `Semantic search needs mif-cli: ${why}` };
    // The search the dialog and the evaluation use: the store's list, with what the bundle's retrieval settings add to it.
    const hits = await this.cli.ranked(request.bundle, request.query, {
      limit: request.limit,
      semantic: request.semantic,
      ...(request.entityType ? { entityType: request.entityType } : {}),
      ...(request.folder ? { folder: request.folder } : {}),
    });
    if (!Array.isArray(hits)) return { unavailable: [hits.title, hits.detail].filter(Boolean).join(": ") };
    return hits.map((h) => this.hit(h));
  }
}

/** What mcp.cjs exports: the server code, loaded apart from the plugin's main bundle. */
export interface McpModule {
  startEndpoint: typeof startEndpoint;
}

export type McpStatus = { state: "off" } | { state: "running"; url: string } | { state: "failed"; reason: string };

/** Whether the settings switch should read on: the server is wanted and its last start did not fail. */
export const mcpServing = (enabled: boolean, status: McpStatus): boolean => enabled && status.state !== "failed";

/**
 * Keeps the settings switch showing whether the server is serving, not only
 * whether it is wanted. Obsidian's toggle calls its change handler when its
 * value is set from code, so `showing` lets that handler tell a correction
 * of the display from the user's own click.
 */
export class SwitchMirror {
  showing = false;
  constructor(private readonly toggle: { getValue(): boolean; setValue(on: boolean): unknown }) {}

  show(serving: boolean): void {
    if (this.toggle.getValue() === serving) return;
    this.showing = true;
    try {
      this.toggle.setValue(serving);
    } finally {
      this.showing = false;
    }
  }
}

/**
 * Runs this vault's MCP endpoint according to its settings. One vault, one
 * port: a port that cannot be bound leaves the server off and says why; it
 * never moves to another port, so a client's URL cannot end up pointing at a
 * different vault.
 */
export class McpService {
  private endpoint?: McpEndpoint;
  private running?: { port: number; writes: boolean; graph: string };
  private queue: Promise<unknown> = Promise.resolve();
  /** The resources as last told to clients, to work out what changed since. */
  private told?: Map<string, string>;
  private pending?: number;
  status: McpStatus = { state: "off" };

  constructor(
    private readonly host: McpHost,
    private readonly settings: () => MifSettings,
    /** Node's http module on desktop; undefined where there is none (mobile). */
    private readonly http: () => typeof import("node:http") | undefined,
    /** The server code from mcp.cjs; undefined when the file is missing or cannot be loaded. */
    private readonly load: () => McpModule | undefined,
    private readonly version: string,
    private readonly log: (event: string, detail?: Record<string, unknown>) => void = () => undefined,
  ) {}

  /** Bring the endpoint in line with the settings. Calls are serialized. */
  sync(): Promise<McpStatus> {
    const next = this.queue.then(() => this.apply());
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async apply(): Promise<McpStatus> {
    const s = this.settings();
    const want = s.mcpEnabled && s.mcpToken !== "";
    if (this.endpoint && (!want || this.running?.port !== s.mcpPort)) {
      await this.endpoint.close();
      this.endpoint = undefined;
      this.running = undefined;
      this.told = undefined;
      this.log("mcp-stopped");
    }
    if (!want) return (this.status = { state: "off" });
    if (this.endpoint) {
      // The write tools come and go with the setting: tell clients that are listening for list changes.
      if (this.running && this.running.writes !== s.mcpAllowWrites) {
        this.running.writes = s.mcpAllowWrites;
        // The write tools and the write prompts come and go together.
        this.endpoint.toolsChanged();
        this.endpoint.promptsChanged();
        this.log("mcp-tools-changed", { writes: s.mcpAllowWrites });
      }
      this.graphChanged();
      return this.status;
    }
    const http = this.http();
    if (!http) return (this.status = { state: "failed", reason: "The MCP server is desktop only." });
    const mcp = this.load();
    if (!mcp) return (this.status = { state: "failed", reason: "The MCP server's code (mcp.cjs) is missing from the plugin's folder. Reinstall the plugin's files." });
    if (!Number.isInteger(s.mcpPort) || s.mcpPort < 1024 || s.mcpPort > 65535) return (this.status = { state: "failed", reason: `Port ${s.mcpPort} is not between 1024 and 65535.` });
    try {
      // Never fatal: with no catalog, where an ontology is published is simply not reported.
      await this.host.prepare?.().catch((err: unknown) => this.log("mcp-prepare-failed", { message: (err as Error).message }));
      this.endpoint = await mcp.startEndpoint(http, {
        host: this.host,
        port: s.mcpPort,
        token: () => this.settings().mcpToken,
        version: this.version,
        onError: (error) => this.log("mcp-error", { message: error.message }),
      });
      this.running = { port: s.mcpPort, writes: s.mcpAllowWrites, graph: this.graphSignature() };
      this.told = this.host.signatures();
      this.log("mcp-started", { port: s.mcpPort });
      return (this.status = { state: "running", url: this.endpoint.url });
    } catch (err) {
      const code = (err as { code?: string }).code;
      const reason = code === "EADDRINUSE" ? `Port ${s.mcpPort} is already in use, perhaps by another vault. Choose a different port for this vault.` : `The MCP server did not start: ${(err as Error).message}`;
      this.log("mcp-start-failed", { port: s.mcpPort, code });
      return (this.status = { state: "failed", reason });
    }
  }

  /**
   * What the tool list says about the graph tools: whether they are offered, and the relationship types
   * their descriptions name, which come from the loaded ontologies.
   */
  private graphSignature(): string {
    return this.host.graphTools() ? `on\n${relationshipTypesText(this.host.relationshipTypes())}` : "off";
  }

  /** Tell listening clients the tool list changed when the graph tools were turned on or off, or the relationship types they describe changed. */
  private graphChanged(): void {
    if (!this.endpoint || !this.running) return;
    const now = this.graphSignature();
    if (now === this.running.graph) return;
    const offered = (sig: string) => sig !== "off";
    const toggled = offered(now) !== offered(this.running.graph);
    this.running.graph = now;
    this.endpoint.toolsChanged();
    this.log("mcp-tools-changed", { graph: offered(now), ...(toggled ? {} : { relationshipTypes: true }) });
  }

  /**
   * The vault changed: after a pause, tell listening clients which resources changed, and whether
   * the set of resources did. Called on the plugin's own change event, after analysis.
   */
  changed(delay = 1_000): void {
    if (!this.endpoint) return;
    if (this.pending !== undefined) window.clearTimeout(this.pending);
    this.pending = window.setTimeout(() => {
      this.pending = undefined;
      this.announce();
    }, delay);
  }

  private announce(): void {
    if (!this.endpoint) return;
    const now = this.host.signatures();
    const before = this.told ?? new Map<string, string>();
    this.told = now;
    const updated = [...now].filter(([uri, sig]) => before.has(uri) && before.get(uri) !== sig).map(([uri]) => uri);
    const listChanged = now.size !== before.size || [...now.keys()].some((uri) => !before.has(uri));
    for (const uri of updated) this.endpoint.resourceUpdated(uri);
    if (listChanged) this.endpoint.resourcesChanged();
    if (updated.length || listChanged) this.log("mcp-resources-changed", { updated: updated.length, listChanged });
    // The ontologies may have changed with the vault, and the graph tools' descriptions with them.
    this.graphChanged();
  }

  async dispose(): Promise<void> {
    if (this.pending !== undefined) window.clearTimeout(this.pending);
    this.pending = undefined;
    await this.queue;
    await this.endpoint?.close();
    this.endpoint = undefined;
    this.running = undefined;
    this.status = { state: "off" };
  }
}
