// What the MCP tool layer needs from the vault. Nothing in src/mcp imports
// Obsidian: the plugin supplies a host backed by MifManager and the mif-cli
// bridge (src/mcpHost.ts), and tests supply one over the in-memory vault.

import type { RelationshipTypeInfo } from "../engine/relationship-text";
import type { ConceptValidity } from "../engine/validity";

/** How much a recalled concept can be relied on. Returned with every concept. */
export interface Weighing {
  /** fresh, ageing, stale, expired, not-yet-valid, or timeless (no decay model and no expiry). */
  freshness: string;
  /** Decay strength from 0 to 1, when the concept has a decay model. */
  strength?: number;
  expires_at?: string;
  /** temporal.validFrom, validUntil and recordedAt, where the concept states them. */
  valid_from?: string;
  valid_until?: string;
  recorded_at?: string;
  /** provenance.trustLevel, when the concept records one. */
  trust?: string;
  /** provenance.sourceType, when the concept records one. */
  source_type?: string;
  /** MIF conformance level, 0 to 3. */
  level: number;
  errors: number;
  warnings: number;
}

export interface ConceptRef {
  /** Canonical MIF identifier, urn:mif:<uuid>; absent when the note has no valid id. */
  id?: string;
  /** Vault-relative path. */
  path: string;
  /** Bundle root; "" is the vault root. */
  bundle: string;
  title: string;
  type?: string;
}

export interface ConceptView extends ConceptRef {
  namespace?: string;
  entity_type?: string;
  weighing: Weighing;
  frontmatter: Record<string, unknown>;
  body: string;
  /** How often and how lately the concept was read on this device, when the vault tracks access. Kept outside the note; another device has its own. */
  local_access?: { count: number; last: string };
  /**
   * Set when the reference was a title or code that several concepts carry and this is the only one
   * valid at the time asked about: the vault paths of the others, which are expired or not yet valid.
   */
  set_aside?: string[];
}

/** A concept as it appears in a listing: identity plus what it can be filtered by. */
export interface ConceptSummary extends ConceptRef {
  namespace?: string;
  entity_type?: string;
}

/** An entity record from a bundle's .mif/entities/, or one only referenced by concepts. */
export interface EntityView {
  urn: string;
  name?: string;
  /** Declared type, e.g. "Person"; or the type segment of the urn. */
  type?: string;
  aliases: string[];
  bundle: string;
  /** False when concepts reference the urn but no entity record exists. */
  recorded: boolean;
  references: Array<{ concept: ConceptRef; role?: string }>;
}

/** How a bundle's vector store stands against its notes. */
export interface StoreView {
  bundle: string;
  /** Documents the store holds, when mif-cli could say. */
  stored?: number;
  current: number;
  /** Vault paths of concepts changed since they were ingested. */
  changed: string[];
  /** Vault paths of concepts never ingested. */
  never: string[];
  refused: Array<{ path: string; reason: string }>;
  /** Stored documents whose note is gone. */
  orphans: number;
  /** What is recorded about the bundle's vector indexes; absent from a host that keeps no record. */
  index?: StoreIndexView;
}

/** One vector index of a bundle, as its registry records it. A missing `model` means the model is not recorded. */
export interface IndexView {
  /** The store's file name in the bundle's `.mif` folder. */
  store: string;
  active: boolean;
  /** The store file is there. */
  exists: boolean;
  model?: string;
  model_version?: string;
  dimensions?: number;
  normalized?: boolean;
  plugin_version?: string;
  cli_version?: string;
  built_at?: string;
  updated_at?: string;
  /** Documents and passages mif-cli counted at the last bundle ingest or verification. */
  documents?: number;
  passages?: number;
  /** SHA-256 over the index's ledger: one sorted line per concept, its id and content hash. */
  digest?: string;
  /** Entries in the index's ledger now. */
  ledger_entries: number;
  /** What the index held before it was built again, or what the index it follows held. */
  previous?: { store?: string; documents?: number; passages?: number; digest?: string; built_at?: string; digest_matches?: boolean };
}

export interface StoreIndexView {
  /** Vault path of the registry file. */
  file: string;
  /** The registry file exists. Without it the store is used as it is and its model is not recorded. */
  recorded: boolean;
  active: string;
  indexes: IndexView[];
  /** The model the mif-cli in use embeds with, when this device knows it. */
  cli_model?: { model: string; model_version?: string; dimensions: number };
  /** The model name the settings expect, when they name one. */
  expected_model?: string;
  /** Why semantic search of the active index is refused now. */
  search_refused?: string;
  /** How the concepts the active index holds carry their `embedding` block. */
  embedding_blocks: { written: boolean; held: number; match: number; missing: number; differs: number; unjudged: number; carried: number };
  /** What to do about what is not as it should be. */
  notes: string[];
}

export interface GapPairView {
  a?: ConceptRef;
  b?: ConceptRef;
  cosine: number;
}

export interface GapsView {
  bundle: string;
  compared: number;
  /** Similar concepts with no typed relationship in either direction. */
  unlinked: GapPairView[];
  /** Typed relationships whose two ends are unalike. */
  mislinks: GapPairView[];
  /** Pairs a person or a client already decided on, left out of both lists. */
  decided: number;
}

/** What to do with pairs of the gap report. */
export interface GapRequest {
  kind: "unlinked" | "mislinks";
  /** relate: declare `type` on both notes. retype, remove: the relationships between the pair. decide: record that the pair is right as it is. */
  action: "relate" | "retype" | "remove" | "decide";
  type?: string;
  /** retype, remove: only relationships of this type. */
  only?: string;
  min?: number;
  max?: number;
  entityType?: string;
  sameType?: boolean;
  query?: string;
  /** relate only: every pair that matches, not a page of them. Needs `min`. */
  all?: boolean;
  /** Only these pairs, by vault path. */
  pairs?: Array<[string, string]>;
  limit: number;
  offset: number;
}

/** What a request would do, held until it is applied or goes stale. Nothing has been written. */
export interface GapPlanView {
  plan: string;
  bundle: string;
  request: GapRequest;
  /** Pairs that match the request in all; `pairs` is the page of them this plan covers. */
  matching: number;
  /** How many pairs the plan covers; `pairs` lists them, or the first of them when it covers them all. */
  covers: number;
  pairs: GapPairView[];
  relationships: number;
  notes: number;
  /** The most relationships any one note gets or loses. */
  most: number;
}

export interface GapOutcome {
  relationships: number;
  decisions: number;
  changed: string[];
  skipped: Array<{ path: string; why: string }>;
}

/** An ontology the vault has loaded, from a bundle's .mif/ontologies/ or the mif-spec.dev catalog. */
export interface OntologyView {
  /** The ontology's identifier (ontology.id in its definition). */
  id: string;
  version: string;
  /** The ontology's address as a resource: always urn:mif:ontology:<id> (plan M63). */
  uri: string;
  /**
   * Where the definition is published, for information: the uri this vault's concepts declare for
   * it; failing that, its address in the mif-spec.dev catalog, when this definition is the one the
   * catalog publishes (same sha256). Absent for an ontology published nowhere this vault knows of.
   * It is not a resource address: the ontology is read at `uri`.
   */
  published_at?: string;
  /** Which of those it is. "local" also covers a bundle's edited copy of a catalog ontology. */
  address: "declared" | "catalog" | "local";
  /** Why it counts as "local". */
  address_note?: string;
  description?: string;
  extends: string[];
  entity_types: Array<{ name: string; base: string; subtype_of: string[]; description?: string }>;
  namespaces: string[];
  /** Bundles whose concepts can use it. */
  bundles: string[];
  /** Where the definition was loaded from. */
  source: string;
}

/** The values the vault actually uses, most used first: what a caller can filter by. */
export interface Vocabulary {
  types: string[];
  entity_types: string[];
  namespaces: string[];
  relationship_types: string[];
  folders: string[];
  trust: string[];
  bundles: string[];
}

export interface EdgeView {
  type: string;
  direction: "outgoing" | "incoming";
  /** The target as written in the source concept's frontmatter. */
  target: string;
  strength?: number;
  /** The concept at the other end, when the target resolves inside the bundle. */
  concept?: ConceptRef;
}

export interface SearchHit {
  concept?: ConceptRef;
  /** The stored document's id, urn:mif:<uuid>. */
  id: string;
  title?: string;
  /** Cosine similarity of the best passage, 0 to 1. */
  cosine?: number;
  /** Heading of the matching passage; absent for the summary passage. */
  heading?: string;
  /** The matching passage's text. */
  passage?: string;
  /** The concept's context line, when the bundle's contextLines setting is on. */
  context?: string;
  /** With the bundle's keywordFusion setting on: the reciprocal rank fusion value the hit was ranked by. */
  fused?: number;
  /** With keywordFusion on: the rank the keyword ranking gave the concept, from 1, when it ranked it. */
  keyword_rank?: number;
  /** Found by the keyword ranking alone: the vector store did not return it, so it has no cosine. */
  keyword_only?: boolean;
}

/** A concept one typed relationship away from a search result. */
export interface RelatedView {
  concept: ConceptRef;
  type: string;
  /** outgoing: the result declares the relationship. incoming: this concept declares it to the result. */
  direction: "outgoing" | "incoming";
  /** Its summary, or the start of its text. Absent when it is itself a result of the page. */
  text?: string;
  /** Its number among the results, when it is one of them. */
  also_result?: number;
}

export interface SearchRequest {
  query: string;
  bundle: string;
  limit: number;
  semantic: boolean;
  entityType?: string;
  folder?: string;
}

/** A line, or a citation, that says something its source does not. */
export interface ClaimProblemView {
  concept: ConceptRef;
  /** figure, date: the line states one that no concept it cites states. citation-not-linked, citation-not-listed: `citations` and the text disagree on a URL. */
  kind: "figure" | "date" | "citation-not-linked" | "citation-not-listed";
  /** 1-based line in the note's file; absent for a citation problem. */
  line?: number;
  /** The line, or the URL. */
  text: string;
  /** The figures or dates not stated. */
  missing?: string[];
  /** The concepts the line cites. */
  sources?: ConceptRef[];
}

export interface ClaimsView {
  concepts: number;
  /** Lines that cite a concept, and so were checked. */
  lines: number;
  problems: ClaimProblemView[];
  /** Lines whose unstated figures or dates rest on an outside source the concept names by tag, which the check cannot read. */
  unverifiable: number;
}

/** A line in another concept that rests on a statement that changed. */
export interface DependentView {
  concept: ConceptRef;
  /** 1-based line in the note's file. */
  line: number;
  text: string;
  rests_on: string;
  via: "cites-changed-concept" | "cites-same-source";
  shared_sources: ConceptRef[];
  shared_figures: string[];
  /** Typed relationships the line's concept declares to the changed concept. */
  declares: string[];
}

/** A bundle's generic relates-to links against the typed relationships its ontology offers for them. */
export interface TypedLinksView {
  bundle: string;
  ontology: string;
  relates_to: number;
  /** Links whose pair of entity types the ontology offers a typed relationship for. */
  typable: number;
  /** Of those, the links whose own document states the type: safe to type. */
  stated: Array<{ from: ConceptRef; to: ConceptRef; type: string; evidence: string }>;
  /** Of those, how many no document states a type for. */
  unstated: number;
  /** The unstated links by pair of entity types, most links first, with the types on offer. */
  unstated_pairs: Array<{ from: string; to: string; count: number; options: string[] }>;
}

/**
 * Access tracking on this device: whether reads are counted, whether they count towards freshness, and where each
 * bundle keeps them. A bundle's configuration file may set either, so each bundle says for itself; the two at the
 * top are true when they hold for any of the bundles.
 */
export interface AccessView {
  tracking: boolean;
  reinforces_freshness: boolean;
  bundles: Array<{ bundle: string; tracking: boolean; reinforces_freshness: boolean; file: string; concepts: number; problem?: string }>;
}

/**
 * The settings that change what search, similarity, freshness, ingest and access tracking return, as one bundle has
 * them. `source` says where a value comes from: "vault" is the bundle's configuration file, which every device
 * reading the vault shares; "device" is this device's own settings; "default" is the built-in value.
 */
export interface RetrievalSettingsView {
  bundle: string;
  /** Vault path of the bundle's configuration file, whether or not it exists. */
  file: string;
  settings: Record<string, { value: number | boolean | string; source: "vault" | "device" | "default" }>;
  /** What is wrong with the retrieval settings in the file; a setting named here takes this device's value. */
  problems: string[];
}

/**
 * Which ontologies one bundle has loaded. With scope "all" that is every ontology in this device's download cache
 * and the bundle's own files; with "vault" only the bundle's files, the ontologies its concepts declare, the
 * default ontology, and what those extend.
 */
export interface OntologyScopeView {
  bundle: string;
  scope: "all" | "vault";
  /** Where the scope setting comes from: the bundle's configuration file, this device's settings, or the built-in default. */
  scope_source: "vault" | "device" | "default";
  /** Each ontology loaded: "bundle" is a file in the bundle's .mif/ontologies, "cache" this device's download cache. */
  loaded: Array<{ id: string; version: string; source: "bundle" | "cache"; reasons: string[] }>;
  /** How many cached ontologies the scope left out of this bundle, and which. */
  left_out: number;
  left_out_ids: string[];
  /** Ontologies that are declared, the default, or extended, and are neither a bundle file nor cached. */
  missing: string[];
  /** The same in words. */
  text: string;
}

/** Why a request could not be served, in words an agent can act on. */
export interface Unavailable {
  unavailable: string;
}

/** `ambiguous` lists the candidates as "path — title", so the caller can pick one. */
export type Resolved = { concept: ConceptView } | { ambiguous: string[] } | { missing: true };

/** Who is writing: the MCP client, as it identified itself. Recorded in provenance; self-reported, not verified. */
export interface Author {
  agent: string;
  agent_version?: string;
}

/** Why a write was not made, in words an agent can act on. Nothing was changed. */
export interface Refused {
  refused: string;
}

/** What a supersession or merge did to the relationships other concepts declared to the concept set aside. */
export interface Repointed {
  /** Concepts whose relationships now name the replacement. */
  repointed: ConceptRef[];
  /** Concepts that could not be changed now, each with the reason. */
  left: string[];
}

export interface RelationshipWrite {
  type: string;
  /** Vault path of the concept the relationship points at. */
  target: string;
  strength?: number;
}

/** An entity type a bundle may record entities of: one of the core types, or one a loaded ontology defines. */
export interface EntityTypeView {
  /** As defined, e.g. "Person" or "agricultural-holding". */
  name: string;
  /** The type segment of an entity urn of this type, e.g. "person". */
  slug: string;
  /** "core", or the id of the ontology that defines it. */
  source: string;
  base?: string;
  description?: string;
  subtype_of: string[];
  bundles: string[];
  /** Entity records of this type. */
  entities: number;
  /** Concepts whose entity type this is. */
  concepts: number;
}

/** A change to an existing concept's own text. */
export interface ConceptEdit {
  /** The whole text, replacing the current one. */
  body?: string;
  /** One section replaced (or added), the rest left alone. */
  section?: { heading: string; text: string };
  summary?: string;
  tags?: string[];
}

export interface NewConceptInput {
  title: string;
  /** semantic, episodic or procedural. For a superseding concept, defaults to the old concept's. */
  type?: string;
  namespace?: string;
  /** Bundle-relative folder; defaults to a folder named for the type, or the old concept's folder. */
  folder?: string;
  bundle?: string;
  body: string;
  summary?: string;
  tags?: string[];
  entity_type?: string;
  relationships: RelationshipWrite[];
  citations: Array<Record<string, unknown>>;
  entities: Array<{ urn: string; name?: string; role?: string }>;
  valid_until?: string;
  /** Vault path of the concept this one supersedes: it gets a `supersedes` relationship, and the old one's validity ends now. */
  supersedes?: string;
}

export interface IngestView {
  bundle: string;
  stored: number;
  unchanged: number;
  failed: Array<{ path: string; reason: string }>;
}

export interface McpHost {
  /** Called once before the endpoint starts, for anything the host must fetch first. */
  prepare?(): Promise<void>;
  vault(): { name: string; purpose: string; bundles: string[] };
  /**
   * Every resource's uri with a signature that changes when its content does: what change
   * notifications are worked out from. Concepts without a valid id are not resources and are left out.
   */
  signatures(): Map<string, string>;
  /**
   * A concept by urn:mif:<uuid>, bare uuid, vault path, bundle path
   * ("/semantic/x.md"), or title: the whole title, a code that stands as a
   * word in exactly one title ("CON-P-92"), or text only one title contains.
   * `asOf` is the instant freshness is judged at.
   */
  resolve(ref: string, asOf: Date): Resolved;
  /** Lower-cased titles that exactly one concept carries; such a title names its concept on its own. */
  uniqueTitles(): Set<string>;
  /** Typed relationships of the concept at a vault path, one hop, both directions. */
  edges(path: string): EdgeView[];
  /** A concept's weighing, for the far end of an edge or a search hit. */
  weigh(path: string, asOf: Date): Weighing | undefined;
  /** A concept's validity at an instant: its state, the dates it states, when it began and when it ends. */
  validity(path: string, asOf: Date): ConceptValidity | undefined;
  search(request: SearchRequest): Promise<SearchHit[] | Unavailable>;
  /**
   * For the results of one page, by vault path and in order (undefined for one not in the vault), the concepts
   * one typed relationship away that hold at `asOf`, with their text: one list per result. Every list is empty
   * unless the result's bundle has its relationshipExpansion setting on. `offset` is how many results came
   * before the page.
   */
  related(paths: Array<string | undefined>, offset: number, asOf: Date): RelatedView[][];
  /** Every concept in the vault, sorted by path. */
  concepts(): ConceptSummary[];
  /** Entity records and referenced entities of every bundle, sorted by urn. */
  entities(): EntityView[];
  /** The concepts nearest in meaning to the one at a vault path. */
  similar(path: string, limit: number): Promise<SearchHit[] | Unavailable>;
  store(bundle: string): Promise<StoreView | Unavailable>;
  /** Slow: one mif-cli run per concept of the bundle; `progress` is called after each. */
  gaps(bundle: string, progress?: (done: number, total: number) => void): Promise<GapsView | Unavailable>;
  /** Every ontology the vault's bundles have loaded, sorted by id. */
  ontologies(): OntologyView[];
  /** An entity type and every type the loaded ontologies declare as its subtype, at any depth. Names compare without case or punctuation. */
  subtypes(type: string): string[];
  vocabulary(): Vocabulary;
  /** The entity types entities may be recorded as: the core types, and those the loaded ontologies define. */
  entityTypes(): EntityTypeView[];
  /** Check what the concepts at these vault paths state against the concepts they cite; every concept when none are named. */
  claims(paths?: string[]): ClaimsView;
  /** Lines in other concepts that rest on these lines of the concept at a vault path, which were replaced or removed. `skip`: vault paths not to look in. */
  dependents(path: string, oldLines: string[], skip?: string[]): DependentView[];
  /** A bundle's relates-to links: those a document states a typed relationship for, and those a type is merely on offer for. */
  typedLinks(bundle: string): TypedLinksView | Unavailable;
  /** Ids carried by more than one note, with the vault paths of each. */
  duplicateIds(): Array<{ id: string; paths: string[] }>;
  /**
   * A client read the concept at a vault path in full. Counted, at most hourly per concept, in the
   * bundle's device-local access file while the vault tracks access; otherwise nothing happens. Never
   * writes a note. A search hit or a line in a listing is not a read.
   */
  noteAccess(path: string): void;
  /** How access tracking stands for these bundles. */
  accessStatus(bundles: string[]): AccessView;
  /** The retrieval settings in force for each of these bundles, and where each value comes from. */
  retrievalSettings(bundles: string[]): RetrievalSettingsView[];
  /**
   * Whether the vault offers the graph traversal tools (a bounded neighbourhood, the shortest paths between two
   * concepts) and finding a concept's id by a roughly right name. Off unless the user turned it on.
   */
  graphTools(): boolean;
  /**
   * The relationship types the vault can use, for a tool description: those its bundles' loaded ontologies and
   * configuration declare, each with its meaning and the entity types it joins where stated, then the MIF core
   * types none of them describes. The types concepts use come first; each group is by name.
   */
  relationshipTypes(): RelationshipTypeInfo[];
  /** The name each concept gives its own entity (`entity.name`), by vault path. */
  entityNames(): Map<string, string>;
  /** What stands for the concept at a vault path beside another result: its summary, or the start of its text, at most `max` characters. */
  opening(path: string, max: number): string | undefined;
  /** Which ontologies each of these bundles has loaded, under which scope, and how many cached ones were left out. */
  ontologyScopes(bundles: string[]): OntologyScopeView[];

  // --- writes (plan, Phase 2). Offered only while the vault's "Allow writes" setting is on. ---
  // Every write: is refused while its note is open with unsaved edits or is the active editor;
  // is checked against the MIF schema before anything is saved; never edits a note's own prose;
  // is logged; and raises a notice in Obsidian. A concept an agent creates is marked agent-written
  // and unverified (provenance.sourceType agent_inferred, trustLevel uncertain) with the client's name.

  writes(): { allowed: boolean; limit: number; window_minutes: number };
  /** Count one write against the limit; refused once the window is full. */
  admit(count?: number): Refused | undefined;
  /** Work out what a request would do to the gap report's pairs. Writes nothing. */
  planGaps(bundle: string, request: GapRequest, progress?: (done: number, total: number) => void): Promise<GapPlanView | Refused | Unavailable>;
  /** The plan of that name, while it stands. */
  gapPlan(plan: string): GapPlanView | undefined;
  /** Whether a bundle declares the relationship type, or MIF does. */
  declares(type: string): boolean;
  /** Whether the user must type how many relationships the plan adds before it is made. */
  gapNeedsCount(plan: GapPlanView): boolean;
  /** Make a plan's changes, once. `typed`: the number the user typed, when gapNeedsCount. */
  applyGaps(plan: string, author: Author, typed?: number, progress?: (done: number, total: number) => void): Promise<GapOutcome | Refused>;
  /** `carried`: for a superseding concept, how many relationships it took over from the one it replaces. */
  createConcept(input: NewConceptInput, author: Author): Promise<({ concept: ConceptRef; carried: number } & Repointed) | Refused>;
  addRelationship(path: string, rel: RelationshipWrite, author: Author): Promise<{ concept: ConceptRef } | Refused>;
  /** Change the type or strength of the relationship `path` declares to `match.target`. */
  updateRelationship(path: string, match: { type: string; target: string }, next: { type?: string; strength?: number }, author: Author): Promise<{ concept: ConceptRef } | Refused>;
  removeRelationship(path: string, match: { type: string; target: string }, author: Author): Promise<{ concept: ConceptRef } | Refused>;
  addCitation(path: string, citation: Record<string, unknown>, author: Author): Promise<{ concept: ConceptRef } | Refused>;
  createEntity(bundle: string, entity: { type: string; name: string }, author: Author): Promise<{ urn: string; created: boolean } | Refused>;
  addEntityReference(path: string, entity: { urn: string; name?: string; role?: string }, author: Author): Promise<{ concept: ConceptRef } | Refused>;
  /**
   * Change a concept's own text. The mirrored Relationships and Citations sections are rebuilt from
   * the frontmatter, never taken from the edit. The concept goes back to review: trustLevel uncertain,
   * with the client recorded.
   */
  editConcept(path: string, edit: ConceptEdit, author: Author): Promise<{ concept: ConceptRef } | Refused>;
  /**
   * Merge the concepts at `from` into the one at `into`: it takes `body` as its text and their relationships,
   * citations and entity references, and supersedes each of them; each is kept with its validity ended.
   */
  mergeConcepts(into: string, from: string[], body: string, author: Author): Promise<({ concept: ConceptRef; merged: ConceptRef[]; warnings: string[] } & Repointed) | Refused>;
  /** Bring a bundle's vector store up to date. Changes the store only, never a note. */
  ingest(bundle: string, author: Author, progress?: (done: number, total: number) => void): Promise<IngestView | Unavailable>;
  /** Concepts an agent wrote or edited that nobody has reviewed since: trustLevel uncertain, and either sourceType agent_inferred or sourceRef "mcp:mif-vault". */
  reviewQueue(): ConceptRef[];
  /** A bundle's cosine thresholds for duplicates, relationship gaps and mislinks. */
  thresholds(bundle: string): { duplicate: number; similar: number; mislink: number };
}
