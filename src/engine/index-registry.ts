// What is recorded about a bundle's vector indexes: which embedding model
// built each one, with which software, and what it held when it was last
// counted. mif-cli owns the store files and says nothing about their model
// when asked, so the plugin keeps this beside them in `.mif/index.json`.
// Shapes and decisions only; reading and writing the file is the bridge's.

import type { EmbeddingInfo, Ledger, StoreStats } from "./cli";

/** The registry's file name, in the bundle's `.mif` folder. */
export const INDEX_FILE = "index.json";
/** The store every bundle starts with, and its ledger. */
export const DEFAULT_STORE = "vectors.db";
export const DEFAULT_LEDGER = "ingest-ledger.json";

/** What an index held when it was last counted, kept when it is built again or replaced. */
export interface IndexSnapshot {
  /** The store this was, when it is another index than the one that carries the snapshot. */
  store?: string;
  documents?: number;
  passages?: number;
  digest?: string;
  builtAt?: string;
}

/** One vector index. A record with no `model` is an index whose model is not recorded. */
export interface IndexRecord {
  model?: string;
  modelVersion?: string;
  dimensions?: number;
  normalized?: boolean;
  /** The plugin and mif-cli versions that last wrote to the index. */
  pluginVersion?: string;
  cliVersion?: string;
  /** When the plugin first ingested into this store file, and when it last changed it. */
  builtAt?: string;
  updatedAt?: string;
  /** Documents and passages mif-cli counted, as of the last bundle ingest or verification. */
  documents?: number;
  passages?: number;
  /** `ledgerDigest` of the index's ledger, as of the last ingest, prune, or verification. */
  digest?: string;
  previous?: IndexSnapshot;
}

export interface IndexRegistry {
  version: 1;
  /** File name of the store that search, similarity, and coverage use. */
  active: string;
  indexes: Record<string, IndexRecord>;
}

/** A store file name the plugin will read, write, or delete: `vectors.db` or `vectors.<slug>.db`, never a path. */
export const validStoreName = (name: unknown): name is string => typeof name === "string" && /^vectors(?:\.[a-z0-9][a-z0-9_-]*)*\.db$/.test(name) && name.length <= 120;

export const emptyRegistry = (): IndexRegistry => ({ version: 1, active: DEFAULT_STORE, indexes: {} });

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);
const count = (v: unknown) => (typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : undefined);

function snapshotOf(raw: unknown): IndexSnapshot | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const out: IndexSnapshot = {};
  if (validStoreName(r.store)) out.store = r.store;
  for (const key of ["documents", "passages"] as const) {
    const n = count(r[key]);
    if (n !== undefined) out[key] = n;
  }
  for (const key of ["digest", "builtAt"] as const) {
    const s = text(r[key]);
    if (s) out[key] = s;
  }
  return Object.keys(out).length ? out : undefined;
}

function recordOf(raw: unknown): IndexRecord {
  const out: IndexRecord = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const r = raw as Record<string, unknown>;
  for (const key of ["model", "modelVersion", "pluginVersion", "cliVersion", "builtAt", "updatedAt", "digest"] as const) {
    const s = text(r[key]);
    if (s) out[key] = s;
  }
  for (const key of ["dimensions", "documents", "passages"] as const) {
    const n = count(r[key]);
    if (n !== undefined) out[key] = n;
  }
  if (typeof r.normalized === "boolean") out.normalized = r.normalized;
  const previous = snapshotOf(r.previous);
  if (previous) out.previous = previous;
  return out;
}

/**
 * The registry a file holds, or undefined when the text is not one: not
 * JSON, not version 1, or naming a store that is not a store file name.
 */
export function parseRegistry(source: string): IndexRegistry | undefined {
  let doc: unknown;
  try {
    doc = JSON.parse(source);
  } catch {
    return undefined;
  }
  if (!doc || typeof doc !== "object" || Array.isArray(doc)) return undefined;
  const d = doc as Record<string, unknown>;
  if (d.version !== 1 || !validStoreName(d.active)) return undefined;
  const raw = d.indexes;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const indexes: Record<string, IndexRecord> = {};
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!validStoreName(name)) return undefined;
    indexes[name] = recordOf(value);
  }
  return { version: 1, active: d.active, indexes };
}

const RECORD_ORDER = ["model", "modelVersion", "dimensions", "normalized", "pluginVersion", "cliVersion", "builtAt", "updatedAt", "documents", "passages", "digest", "previous"] as const;

/** The registry as the file's text: the active store first, then every index by name, keys in one order. */
export function serializeRegistry(registry: IndexRegistry): string {
  const indexes: Record<string, IndexRecord> = {};
  for (const name of Object.keys(registry.indexes).sort()) {
    const from = registry.indexes[name]!;
    const to: Record<string, unknown> = {};
    for (const key of RECORD_ORDER) if (from[key] !== undefined) to[key] = key === "previous" ? snapshotOf(from.previous) : from[key];
    indexes[name] = to;
  }
  return `${JSON.stringify({ version: 1, active: registry.active, indexes }, null, 1)}\n`;
}

/** The model an index record names, or undefined when none is recorded. */
export function recordedModel(record: IndexRecord | undefined): EmbeddingInfo | undefined {
  if (!record?.model || !record.dimensions) return undefined;
  return { model: record.model, ...(record.modelVersion ? { modelVersion: record.modelVersion } : {}), dimensions: record.dimensions, normalized: record.normalized ?? false };
}

/**
 * Whether two models are the same for the purpose of comparing vectors:
 * the same name and dimensions, and the same version where both state one.
 */
export function sameModel(a: EmbeddingInfo, b: EmbeddingInfo): boolean {
  if (a.model !== b.model || a.dimensions !== b.dimensions) return false;
  return !a.modelVersion || !b.modelVersion || a.modelVersion === b.modelVersion;
}

/** A model in words: its name, a short version, and its dimensions. */
export function modelText(info: EmbeddingInfo | undefined): string {
  if (!info) return "not recorded";
  return `${info.model} (${info.modelVersion ? `version ${info.modelVersion.slice(0, 12)}, ` : ""}${info.dimensions} dimensions)`;
}

/** A model name as part of a file name: lower-case letters, digits, and single hyphens. */
export function modelSlug(model: string): string {
  return model.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "") || "model";
}

/**
 * The store file for a model: the registered index built with it when there
 * is one, else a new name made from the model, `vectors.<slug>.db`, made
 * distinct from every registered name by the version, the dimensions, or a
 * number.
 */
export function storeNameFor(info: EmbeddingInfo, registry: IndexRegistry): string {
  for (const [name, record] of Object.entries(registry.indexes)) {
    const model = recordedModel(record);
    if (model && sameModel(model, info)) return name;
  }
  const slug = modelSlug(info.model);
  const taken = (name: string) => name in registry.indexes;
  const candidates = [`vectors.${slug}.db`];
  if (info.modelVersion) candidates.push(`vectors.${slug}-${modelSlug(info.modelVersion).slice(0, 8)}.db`);
  candidates.push(`vectors.${slug}-${info.dimensions}.db`);
  for (const name of candidates) if (!taken(name)) return name;
  for (let n = 2; ; n++) if (!taken(`vectors.${slug}-${n}.db`)) return `vectors.${slug}-${n}.db`;
}

/** The ledger that goes with a store: `ingest-ledger.json` for `vectors.db`, `ingest-ledger.<slug>.json` for `vectors.<slug>.db`. */
export function ledgerNameFor(store: string): string {
  if (store === DEFAULT_STORE) return DEFAULT_LEDGER;
  return `ingest-ledger.${store.slice("vectors.".length, -".db".length)}.json`;
}

export interface ModelCheck {
  /** The store file the question is about. */
  store: string;
  /** The model the index record names, when it names one. */
  recorded?: EmbeddingInfo;
  /** The model the mif-cli in use embeds with, when it is known. */
  binary?: EmbeddingInfo;
  /** The model name the settings expect; empty for none. Only the active index answers to it. */
  expected?: string;
}

/**
 * Why a query against an index must be refused, or undefined when nothing
 * is known to differ. A query is embedded by the mif-cli in use, so its
 * vector can only be compared with vectors the same model made.
 */
export function modelMismatch(check: ModelCheck): { title: string; detail: string } | undefined {
  const { store, recorded, binary, expected } = check;
  if (recorded && binary && !sameModel(recorded, binary)) {
    return {
      title: "The index was built with a different embedding model",
      detail: `${store} was built with ${modelText(recorded)}, and this mif-cli embeds with ${modelText(binary)}. Scores between the two mean nothing, so nothing was searched. Either use the mif-cli that matches the index, or run “Build an index for the current model” and then “Switch the active index”.`,
    };
  }
  if (expected && recorded && recorded.model !== expected) {
    return {
      title: "The index was not built with the expected embedding model",
      detail: `The settings expect ${expected}, and ${store} was built with ${modelText(recorded)}. Nothing was searched. Switch to an index built with ${expected}, build one with a mif-cli that embeds with it, or change the expected embedding model.`,
    };
  }
  if (expected && binary && binary.model !== expected) {
    return {
      title: "mif-cli does not embed with the expected embedding model",
      detail: `The settings expect ${expected}, and this mif-cli embeds with ${modelText(binary)}. Nothing was searched. Use a mif-cli that embeds with ${expected}, or change the expected embedding model.`,
    };
  }
  return undefined;
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

/**
 * A digest of what an index holds, by the ledger: SHA-256, in hex, of the
 * UTF-8 text made of one line `<lower-case id> <content hash>\n` per ledger
 * entry, the lines sorted. Two indexes of the same concepts with the same
 * content have the same digest, whatever model embedded them and whenever.
 */
export async function ledgerDigest(ledger: Ledger): Promise<string> {
  const lines = Object.entries(ledger).map(([id, entry]) => `${id.toLowerCase()} ${entry.hash}\n`).sort();
  return hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(lines.join(""))));
}

/** What a record held when it was last counted, to keep as `previous`; undefined when it was never counted. */
export function snapshot(record: IndexRecord | undefined, store?: string): IndexSnapshot | undefined {
  if (!record || (record.digest === undefined && record.documents === undefined)) return undefined;
  const out: IndexSnapshot = {};
  if (store) out.store = store;
  for (const key of ["documents", "passages", "digest", "builtAt"] as const) if (record[key] !== undefined) (out as Record<string, unknown>)[key] = record[key];
  return out;
}

/** What an ingest, a prune, or a count learned about an index. */
export interface IndexUpdate {
  /** When the index was written to; left out for a count, which changes nothing in it. */
  now?: string;
  pluginVersion?: string;
  cliVersion?: string;
  /** The model to record: set only when the record names none. */
  model?: EmbeddingInfo;
  digest?: string;
  stats?: StoreStats;
  /** The store file was not there before: this is a build, and what the record held becomes `previous`. */
  built?: boolean;
  /** For a build with nothing of its own to keep: what the index it follows held. */
  follows?: IndexSnapshot;
}

/** The record after an update; the one passed in is not changed. */
export function updatedRecord(before: IndexRecord | undefined, update: IndexUpdate): IndexRecord {
  let out: IndexRecord = { ...(before ?? {}) };
  if (update.built || !before) {
    const previous = snapshot(before) ?? update.follows ?? before?.previous;
    // A build starts the counts again; the model stays, since a store is never given another one.
    out = { ...(recordedModel(before) ? { model: before!.model, modelVersion: before!.modelVersion, dimensions: before!.dimensions, normalized: before!.normalized } : {}), ...(update.now ? { builtAt: update.now } : {}), ...(previous ? { previous } : {}) };
  }
  if (update.model && !recordedModel(out)) {
    out.model = update.model.model;
    if (update.model.modelVersion) out.modelVersion = update.model.modelVersion;
    else delete out.modelVersion;
    out.dimensions = update.model.dimensions;
    out.normalized = update.model.normalized;
  }
  if (update.pluginVersion) out.pluginVersion = update.pluginVersion;
  if (update.cliVersion) out.cliVersion = update.cliVersion;
  if (update.digest !== undefined) out.digest = update.digest;
  if (update.stats) {
    out.documents = update.stats.count;
    if (update.stats.passages !== undefined) out.passages = update.stats.passages;
  }
  if (update.now) out.updatedAt = update.now;
  for (const key of Object.keys(out) as Array<keyof IndexRecord>) if (out[key] === undefined) delete out[key];
  return out;
}

/** What a verification found: the index as recorded, as counted now, and against what it was before. */
export interface IndexVerification {
  store: string;
  active: boolean;
  model?: EmbeddingInfo;
  /** The mif-cli in use embeds with this, when that is known. */
  binary?: EmbeddingInfo;
  pluginVersion?: string;
  cliVersion?: string;
  builtAt?: string;
  /** Counted by mif-cli now; undefined when it could not say. */
  documents?: number;
  passages?: number;
  /** Concepts in the bundle, and of them how the ledger has each. */
  concepts: number;
  ledger: number;
  current: number;
  changed: number;
  never: number;
  /** Ledger entries no concept carries any more. */
  orphans: number;
  digest: string;
  previous?: IndexSnapshot;
  /** Whether the digest equals the previous one; undefined when there is no previous digest. */
  digestMatches?: boolean;
  /** Why a search of this index would be refused now. */
  refusal?: string;
}

const moved = (now: number | undefined, before: number | undefined, what: string) => {
  if (now === undefined || before === undefined) return undefined;
  const by = now - before;
  return `${what}: ${now} now, ${before} before (${by === 0 ? "no change" : by > 0 ? `${by} more` : `${-by} fewer`})`;
};

/** A verification as lines of text. */
export function verificationLines(v: IndexVerification): string[] {
  const lines = [
    `Index ${v.store}${v.active ? " (active)" : " (not active)"}.`,
    `Embedding model: ${modelText(v.model)}.${v.model ? "" : " Ingest a note with “Ingest this note into the vector store”, or run “Record the current model as this index's model” if this mif-cli built it."}`,
    `mif-cli in use embeds with: ${v.binary ? modelText(v.binary) : "unknown (it could not be asked)"}.`,
    `Written by plugin ${v.pluginVersion ?? "not recorded"} with mif-cli ${v.cliVersion ?? "not recorded"}${v.builtAt ? `; built ${v.builtAt}` : ""}.`,
    `Store: ${v.documents ?? "an unknown number of"} documents, ${v.passages ?? "an unknown number of"} passages.`,
    `Bundle: ${v.concepts} concepts; the ledger has ${v.ledger} entries: ${v.current} up to date, ${v.changed} changed since ingest, ${v.never} never ingested, ${v.orphans} whose note is gone.`,
    `Digest: ${v.digest}`,
  ];
  if (v.documents !== undefined && v.documents !== v.ledger) {
    lines.push(`The store holds ${v.documents} documents and the ledger lists ${v.ledger}. ${v.documents > v.ledger ? "Another tool ingested the rest, or the ledger was lost: ingest new and changed notes to list them." : "The store has lost documents the ledger lists: ingest the bundle to put them back."}`);
  }
  if (v.previous) {
    const of = v.previous.store ? `the index it follows, ${v.previous.store}` : `the index as it was before it was built again${v.previous.builtAt ? ` (built ${v.previous.builtAt})` : ""}`;
    lines.push(`Compared with ${of}:`);
    if (v.digestMatches !== undefined) lines.push(v.digestMatches ? "The digest matches: both hold the same concepts with the same content." : `The digest differs from ${v.previous.digest}: the concepts or their content are not what they were.`);
    for (const line of [moved(v.documents, v.previous.documents, "Documents"), moved(v.passages, v.previous.passages, "Passages")]) if (line) lines.push(line);
  } else lines.push("There is no earlier index to compare with.");
  if (v.refusal) lines.push(`Search is refused: ${v.refusal}`);
  return lines;
}

export type BlockState = "match" | "missing" | "differs";

/** How a concept's `embedding` block stands against the one its index would write. */
export function embeddingBlockState(block: unknown, expected: Record<string, unknown>): BlockState {
  if (block === undefined || block === null) return "missing";
  if (typeof block !== "object" || Array.isArray(block)) return "differs";
  const b = block as Record<string, unknown>;
  for (const key of ["model", "modelVersion", "dimensions", "normalized", "vectorUri"]) if (b[key] !== expected[key]) return "differs";
  return "match";
}

/** How the concepts an index holds carry their `embedding` block. */
export interface BlockCounts {
  /** Concepts the index holds. */
  held: number;
  /** Of them: with the block the index would write, with none, and with another. */
  match: number;
  missing: number;
  differs: number;
  /** With a block that cannot be compared, because the index's model is not recorded. */
  unjudged: number;
}

export type BlockCleanResult = "removed" | "skipped" | "unchanged";

/** What removing the `embedding` block did with one note. */
export interface BlockCleanRow {
  path: string;
  result: BlockCleanResult;
  /** Why it was skipped; for a removed note, the model the block named. */
  detail?: string;
}

/** The removal's report as lines of text. */
export function blockCleanLines(rows: readonly BlockCleanRow[]): string[] {
  const of = (r: BlockCleanResult) => rows.filter((row) => row.result === r);
  const [removed, skipped, unchanged] = [of("removed"), of("skipped"), of("unchanged")];
  const n = (c: number) => `${c} note${c === 1 ? "" : "s"}`;
  return [
    `The embedding block was removed from ${n(removed.length)}. ${n(skipped.length)} skipped. ${n(unchanged.length)} had none.`,
    ...removed.map((r) => `Removed: ${r.path}${r.detail ? ` (${r.detail})` : ""}`),
    ...skipped.map((r) => `Skipped: ${r.path}${r.detail ? `: ${r.detail}` : ""}`),
  ];
}
