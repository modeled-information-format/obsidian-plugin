// The settings that change what search, similarity, freshness, ingest and
// access tracking return, and which ontologies a bundle loads, and where each
// one's value comes from: the bundle's
// own configuration file (`obsidian_mif.retrieval` in `.mif/config.yaml`),
// which travels with the vault, or the settings of this device. The file wins.
// The list is defined once, here; a new retrieval setting is one more entry.

import { isMap, isScalar, parseDocument, type Pair, type YAMLMap } from "yaml";

import { loadYaml } from "./yaml11";

/** The plugin's own top-level key in `.mif/config.yaml`. */
export const VAULT_BLOCK = "obsidian_mif";
/** The map inside it that holds the retrieval settings. */
export const RETRIEVAL_BLOCK = "retrieval";
/** The map inside it that names the parts of a process (process-diagram.ts reads it). */
export const PROCESS_BLOCK = "process_diagram";
/** What the plugin reads inside its own top-level key. */
export const VAULT_BLOCK_KEYS: readonly string[] = [RETRIEVAL_BLOCK, PROCESS_BLOCK];

export interface RetrievalValues {
  /** Decay strength at or above which a concept is "fresh". */
  freshThreshold: number;
  /** Decay strength at or above which a concept is "ageing" (else "stale"). */
  ageingThreshold: number;
  /** Cosine similarity at or above which a new concept is reported as a likely duplicate. */
  duplicateThreshold: number;
  /** Cosine similarity at or above which two unrelated concepts are a relationship gap. */
  similarThreshold: number;
  /** Cosine similarity at or below which a typed relationship is reported as a possible mislink. */
  mislinkThreshold: number;
  /** Count how often and how lately each concept is read, beside the bundle on each device. */
  accessTracking: boolean;
  /** Let a recorded read count towards a concept's freshness. */
  accessReinforcesFreshness: boolean;
  /** Keep an existing vector store current as concepts are added and changed. */
  backgroundIngest: boolean;
  /** After a stored ingest the user starts, write the EmbeddingReference into the note. */
  writeEmbeddingReference: boolean;
  /** The embedding model the index is expected to be built with; empty for whatever mif-cli uses. */
  embeddingModel: string;
  /** Put a line composed from each result's frontmatter and relationships in front of its passage. */
  contextLines: boolean;
  /** Fuse the vector store's ranking with the plugin's own keyword ranking over the notes. */
  keywordFusion: boolean;
  /** Attach to the top results the concepts one typed relationship away, with their text. */
  relationshipExpansion: boolean;
  /** Which ontologies a bundle loads: "all" is every cached one, "vault" only those the bundle uses and what they extend. */
  ontologyScope: OntologyScope;
}

/** Which ontologies a bundle loads from the device's download cache. */
export type OntologyScope = "all" | "vault";
export const ONTOLOGY_SCOPES: readonly OntologyScope[] = ["all", "vault"];

export type RetrievalKey = keyof RetrievalValues;
export type RetrievalValue = number | boolean | string;

interface KeyBase {
  /** What the setting is called in the settings tab. */
  label: string;
}
interface NumberKey extends KeyBase {
  type: "number";
  default: number;
  min: number;
  max: number;
  /** The lower bound itself is not allowed. */
  aboveMin?: boolean;
}
interface BooleanKey extends KeyBase {
  type: "boolean";
  default: boolean;
}
interface StringKey extends KeyBase {
  type: "string";
  default: string;
  maxLength: number;
  /** The only values the setting takes, when it is a choice. */
  options?: readonly string[];
}
export type RetrievalKeySpec = NumberKey | BooleanKey | StringKey;

/**
 * Every retrieval setting: its type, the values it accepts, and its built-in
 * default. A setting is read from the vault file only when it is listed here.
 */
export const RETRIEVAL_KEYS: { readonly [K in RetrievalKey]: RetrievalKeySpec & { default: RetrievalValues[K] } } = {
  freshThreshold: { type: "number", label: "Fresh threshold", default: 0.75, min: 0, max: 1, aboveMin: true },
  ageingThreshold: { type: "number", label: "Ageing threshold", default: 0.5, min: 0, max: 1 },
  duplicateThreshold: { type: "number", label: "Duplicate threshold", default: 0.55, min: 0, max: 1 },
  similarThreshold: { type: "number", label: "Similar threshold", default: 0.55, min: 0, max: 1 },
  mislinkThreshold: { type: "number", label: "Mislink threshold", default: 0.1, min: 0, max: 1 },
  accessTracking: { type: "boolean", label: "Track access", default: false },
  accessReinforcesFreshness: { type: "boolean", label: "Access keeps concepts fresh", default: true },
  backgroundIngest: { type: "boolean", label: "Background ingest", default: false },
  writeEmbeddingReference: { type: "boolean", label: "Write the embedding reference into notes", default: true },
  embeddingModel: { type: "string", label: "Expected embedding model", default: "", maxLength: 200 },
  contextLines: { type: "boolean", label: "Context lines in search results", default: false },
  keywordFusion: { type: "boolean", label: "Keyword fusion", default: false },
  relationshipExpansion: { type: "boolean", label: "Relationship expansion", default: false },
  ontologyScope: { type: "string", label: "Ontologies to load", default: "all", maxLength: 10, options: ONTOLOGY_SCOPES },
};

export const RETRIEVAL_KEY_NAMES = Object.keys(RETRIEVAL_KEYS) as RetrievalKey[];

export const isRetrievalKey = (key: string): key is RetrievalKey => Object.prototype.hasOwnProperty.call(RETRIEVAL_KEYS, key);

/** The built-in value of every retrieval setting. */
export const RETRIEVAL_DEFAULTS = Object.fromEntries(RETRIEVAL_KEY_NAMES.map((k) => [k, RETRIEVAL_KEYS[k].default])) as unknown as RetrievalValues;

const show = (v: unknown) => (typeof v === "string" ? JSON.stringify(v) : v !== null && typeof v === "object" ? (Array.isArray(v) ? "a list" : "a map") : String(v));

/** Why a value cannot be this setting's, or undefined when it can. */
export function retrievalValueProblem(key: RetrievalKey, value: unknown): string | undefined {
  const spec = RETRIEVAL_KEYS[key];
  if (spec.type === "boolean") return typeof value === "boolean" ? undefined : `must be true or false, not ${show(value)}`;
  if (spec.type === "string") {
    if (typeof value !== "string") return `must be text, not ${show(value)}`;
    if (spec.options && !spec.options.includes(value.trim())) return `must be ${spec.options.map((o) => JSON.stringify(o)).join(" or ")}, not ${show(value)}`;
    return value.length > spec.maxLength ? `must be at most ${spec.maxLength} characters` : undefined;
  }
  if (typeof value !== "number" || !Number.isFinite(value)) return `must be a number, not ${show(value)}`;
  const low = spec.aboveMin ? value > spec.min : value >= spec.min;
  return low && value <= spec.max ? undefined : `must be ${spec.aboveMin ? `above ${spec.min} and at most` : `from ${spec.min} to`} ${spec.max}, not ${value}`;
}

export type RetrievalSource = "vault" | "device" | "default";

export interface ResolvedSetting<T extends RetrievalValue = RetrievalValue> {
  value: T;
  /** "vault": the bundle's configuration file sets it. "device": this device's settings do. "default": neither changed the built-in value. */
  source: RetrievalSource;
}

export interface RetrievalProblem {
  /** Where in the configuration file, as a path below its root: "/obsidian_mif/retrieval/freshThreshold". */
  path: string;
  message: string;
}

export interface RetrievalResolution {
  /** The value in force for each setting. */
  values: RetrievalValues;
  settings: { [K in RetrievalKey]: ResolvedSetting<RetrievalValues[K]> };
  /** What is wrong with the vault file's block. A setting with a problem takes this device's value. */
  problems: RetrievalProblem[];
}

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * The retrieval settings in force for one bundle. `device` is this device's
 * settings; `vaultBlock` is the value of `obsidian_mif` in the bundle's
 * configuration file, or undefined when the file has none. A value the file
 * sets wins. A value it sets wrongly is reported and this device's is used.
 */
export function resolveRetrieval(device: Partial<Record<RetrievalKey, unknown>>, vaultBlock?: unknown): RetrievalResolution {
  const problems: RetrievalProblem[] = [];
  const at = `/${VAULT_BLOCK}`;
  let fromVault: Record<string, unknown> = {};
  if (vaultBlock !== undefined && vaultBlock !== null) {
    if (!isRecord(vaultBlock)) problems.push({ path: at, message: `must be a map with a ${RETRIEVAL_BLOCK} map inside it, not ${show(vaultBlock)}` });
    else {
      for (const key of Object.keys(vaultBlock)) {
        if (!VAULT_BLOCK_KEYS.includes(key)) problems.push({ path: `${at}/${key}`, message: `is not a key this plugin reads here; it reads ${VAULT_BLOCK_KEYS.join(", ")}` });
      }
      const block = vaultBlock[RETRIEVAL_BLOCK];
      if (isRecord(block)) fromVault = block;
      else if (block !== undefined && block !== null) problems.push({ path: `${at}/${RETRIEVAL_BLOCK}`, message: `must be a map of settings, not ${show(block)}` });
    }
  }
  for (const key of Object.keys(fromVault)) {
    if (!isRetrievalKey(key)) problems.push({ path: `${at}/${RETRIEVAL_BLOCK}/${key}`, message: `is not a retrieval setting; the settings are ${RETRIEVAL_KEY_NAMES.join(", ")}` });
  }

  const deviceValue = (key: RetrievalKey): RetrievalValue => {
    const v = device[key];
    const fallback = RETRIEVAL_KEYS[key].default;
    if (v === undefined || retrievalValueProblem(key, v) !== undefined) return fallback;
    return typeof v === "string" ? v.trim() : (v as RetrievalValue);
  };
  const out: Record<string, ResolvedSetting> = {};
  const setFromDevice = (key: RetrievalKey) => {
    const value = deviceValue(key);
    out[key] = { value, source: value === RETRIEVAL_KEYS[key].default ? "default" : "device" };
  };
  for (const key of RETRIEVAL_KEY_NAMES) {
    setFromDevice(key);
    if (!Object.prototype.hasOwnProperty.call(fromVault, key)) continue;
    const value = fromVault[key];
    const problem = retrievalValueProblem(key, value);
    if (problem) problems.push({ path: `${at}/${RETRIEVAL_BLOCK}/${key}`, message: `${problem}; this device's setting is used` });
    else out[key] = { value: typeof value === "string" ? value.trim() : (value as RetrievalValue), source: "vault" };
  }
  // The two freshness bands only make sense in order. When the file is what breaks the order, the file's values give way.
  const fresh = out.freshThreshold!;
  const ageing = out.ageingThreshold!;
  if ((ageing.value as number) >= (fresh.value as number) && (fresh.source === "vault" || ageing.source === "vault")) {
    for (const key of ["freshThreshold", "ageingThreshold"] as const) {
      if (out[key]!.source !== "vault") continue;
      problems.push({ path: `${at}/${RETRIEVAL_BLOCK}/${key}`, message: `ageingThreshold (${String(ageing.value)}) must be below freshThreshold (${String(fresh.value)}); this device's setting is used` });
      setFromDevice(key);
    }
  }
  const settings = out as unknown as RetrievalResolution["settings"];
  const values = Object.fromEntries(RETRIEVAL_KEY_NAMES.map((k) => [k, settings[k].value])) as unknown as RetrievalValues;
  return { values, settings, problems };
}

/** Retrieval settings given for one search or one run, in place of those in force. */
export type RetrievalOverrides = Partial<Record<RetrievalKey, RetrievalValue>>;

export interface OverriddenRetrieval {
  /** The value in force for each setting, with the overrides applied. */
  values: RetrievalValues;
  /** As a resolution's, with "run" as the source of a setting that was overridden. */
  settings: { [K in RetrievalKey]: { value: RetrievalValues[K]; source: RetrievalSource | "run" } };
  /** The overrides that were applied. */
  applied: RetrievalOverrides;
  /** Overrides that were not applied, and why: a key that is not a retrieval setting, or a value it cannot take. */
  problems: string[];
}

/**
 * A bundle's retrieval settings with some of them replaced for one search
 * or one run, the configuration left as it is. Any setting in
 * `RETRIEVAL_KEYS` can be overridden. An override that is not a setting, or
 * not a value the setting accepts, is reported and the value in force is
 * used.
 */
export function overrideRetrieval(resolution: RetrievalResolution, overrides: Record<string, unknown> | undefined): OverriddenRetrieval {
  const settings: Record<string, { value: RetrievalValue; source: RetrievalSource | "run" }> = Object.fromEntries(RETRIEVAL_KEY_NAMES.map((k) => [k, { ...resolution.settings[k] }]));
  const applied: RetrievalOverrides = {};
  const problems: string[] = [];
  for (const [key, raw] of Object.entries(overrides ?? {})) {
    if (raw === undefined) continue;
    if (!isRetrievalKey(key)) {
      problems.push(`${key} is not a retrieval setting; the settings are ${RETRIEVAL_KEY_NAMES.join(", ")}`);
      continue;
    }
    const problem = retrievalValueProblem(key, raw);
    if (problem) {
      problems.push(`${key} ${problem}`);
      continue;
    }
    const value = typeof raw === "string" ? raw.trim() : (raw as RetrievalValue);
    settings[key] = { value, source: "run" };
    applied[key] = value;
  }
  const fresh = settings.freshThreshold!.value as number;
  const ageing = settings.ageingThreshold!.value as number;
  if (ageing >= fresh && (applied.freshThreshold !== undefined || applied.ageingThreshold !== undefined)) {
    problems.push(`ageingThreshold (${ageing}) must be below freshThreshold (${fresh})`);
    for (const key of ["freshThreshold", "ageingThreshold"] as const) {
      settings[key] = { ...resolution.settings[key] };
      delete applied[key];
    }
  }
  const values = Object.fromEntries(RETRIEVAL_KEY_NAMES.map((k) => [k, settings[k]!.value])) as unknown as RetrievalValues;
  return { values, settings: settings as unknown as OverriddenRetrieval["settings"], applied, problems };
}

/** `obsidian_mif` of a parsed configuration file, or undefined when it has none. */
export function vaultBlockOf(config: unknown): unknown {
  return isRecord(config) && Object.prototype.hasOwnProperty.call(config, VAULT_BLOCK) ? config[VAULT_BLOCK] : undefined;
}

const SOURCE_TEXT: Record<RetrievalSource, string> = { vault: "vault file", device: "this device", default: "default" };

/** How a value is shown in a report: text in quotes, and an empty one as "not set". */
export const retrievalValueText = (v: RetrievalValue) => (typeof v === "string" ? (v ? JSON.stringify(v) : "not set") : String(v));

/** One line of a report: every setting, its value, and where the value comes from. */
export function retrievalLine(resolution: RetrievalResolution): string {
  return RETRIEVAL_KEY_NAMES.map((k) => `${k} ${retrievalValueText(resolution.settings[k].value)} (${SOURCE_TEXT[resolution.settings[k].source]})`).join(", ");
}

/** One retrieval setting as one bundle has it. */
export interface BundleSetting {
  root: string;
  /** Vault path of the bundle's configuration file. */
  file: string;
  value: RetrievalValue;
  source: RetrievalSource;
}

export interface VaultOverride {
  /** Every bundle's configuration file sets the value, so this device's setting is not used anywhere. */
  locked: boolean;
  /** The value in force, when every bundle's file sets the same one. */
  value?: RetrievalValue;
  /** What to say beside the setting; empty when no bundle's file sets it. */
  note: string;
}

/**
 * How a setting stands across the vault's bundles, for a surface that shows
 * one control for the whole vault. When the bundles differ it says so, bundle
 * by bundle, and gives no single value.
 */
export function vaultOverride(bundles: readonly BundleSetting[]): VaultOverride {
  const set = bundles.filter((b) => b.source === "vault");
  if (!set.length) return { locked: false, note: "" };
  const name = (b: BundleSetting) => (b.root ? `bundle "${b.root}"` : "the vault bundle");
  const how = "Change it in the file, then run “Reload bundle configuration”.";
  const locked = set.length === bundles.length;
  if (locked && set.every((b) => b.value === set[0]!.value)) {
    const files = set.length === 1 ? `the vault configuration file ${set[0]!.file}` : `the vault configuration files (${set.map((b) => b.file).join(", ")})`;
    return { locked, value: set[0]!.value, note: `Set to ${retrievalValueText(set[0]!.value)} by ${files}; the setting here is not used. ${how}` };
  }
  const each = bundles.map((b) => (b.source === "vault" ? `${name(b)} uses ${retrievalValueText(b.value)} from ${b.file}` : `${name(b)} uses the setting here (${retrievalValueText(b.value)})`)).join("; ");
  return locked
    ? { locked, note: `Set by the vault configuration files, and the bundles differ: ${each}. The setting here is not used. ${how}` }
    : { locked, note: `The bundles differ: ${each}.` };
}

// --- writing the block ---------------------------------------------------------------

export type RetrievalWrite = { text: string; written: Partial<RetrievalValues> } | { refused: string };

const yamlValue = (v: RetrievalValue) => (typeof v === "string" ? JSON.stringify(v) : String(v));

/** The settings a write names, one per line, as they stand in the file. */
export function retrievalWriteLines(values: Partial<RetrievalValues>): string[] {
  return RETRIEVAL_KEY_NAMES.filter((k) => values[k] !== undefined).map((k) => `${k}: ${yamlValue(values[k]!)}`);
}

const columnOf = (text: string, offset: number) => offset - (text.lastIndexOf("\n", offset - 1) + 1);

/** The end of the line an offset is on (before its line break). */
function lineEnd(text: string, offset: number): number {
  const nl = text.indexOf("\n", offset);
  const end = nl === -1 ? text.length : nl;
  return text[end - 1] === "\r" && end > offset ? end - 1 : end;
}

type Edit = { from: number; to: number; text: string };

const keyName = (pair: Pair) => (isScalar(pair.key) ? String(pair.key.value) : undefined);
const findPair = (map: YAMLMap, name: string) => map.items.find((p) => keyName(p) === name);
const rangeOf = (node: unknown) => (node as { range?: [number, number, number] | null } | null)?.range ?? undefined;

/** Where the value of a pair begins: just after the colon that follows its key. */
function afterColon(text: string, pair: Pair): number | undefined {
  const key = rangeOf(pair.key);
  if (!key) return undefined;
  const colon = text.indexOf(":", key[1]);
  return colon === -1 ? undefined : colon + 1;
}

/** Where the text of a pair's value ends. A value that is not written at all ends where it starts, whatever follows on the line. */
function valueEnd(text: string, start: number, node: unknown): number {
  const r = rangeOf(node);
  return r && r[1] > start && text.slice(start, r[1]).trim() ? r[1] : start;
}

/** The end of a block map's last entry: the end of the line its last value ends on. */
function endOfEntries(text: string, map: YAMLMap): number | undefined {
  let end = -1;
  for (const pair of map.items) {
    const key = rangeOf(pair.key);
    if (!key) return undefined;
    const start = afterColon(text, pair) ?? key[1];
    end = Math.max(end, valueEnd(text, start, pair.value));
  }
  if (end === -1) return undefined;
  // A value that spans lines is reported as ending after its last line break.
  while (end > 0 && /\s/.test(text[end - 1]!)) end--;
  return lineEnd(text, end);
}

const isBlockMap = (node: unknown): node is YAMLMap => isMap(node) && !node.flow && node.items.length > 0;
const isEmptyValue = (node: unknown) => node === null || node === undefined || (isScalar(node) && (node.value === null || node.value === "")) || (isMap(node) && node.items.length === 0);

/**
 * Put retrieval settings into the text of a bundle's configuration file, as
 * `obsidian_mif.retrieval`. Only the values named are written; every other
 * byte of the file stays as it is: other keys, their order, comments and
 * blank lines, and the settings in the block that are not named. `text`
 * undefined or empty is a file that does not exist yet. Refuses, changing
 * nothing, when the file is not YAML it can add to safely.
 */
export function writeRetrievalBlock(text: string | undefined, values: Partial<RetrievalValues>): RetrievalWrite {
  const keys = RETRIEVAL_KEY_NAMES.filter((k) => values[k] !== undefined);
  for (const k of keys) {
    const problem = retrievalValueProblem(k, values[k]);
    if (problem) return { refused: `${k} ${problem}.` };
  }
  const written = Object.fromEntries(keys.map((k) => [k, values[k]])) as Partial<RetrievalValues>;
  const source = text ?? "";
  if (!keys.length) return { text: source, written };
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const entries = (indent: number, names: RetrievalKey[] = keys) => names.map((k) => `${" ".repeat(indent)}${k}: ${yamlValue(values[k]!)}`);

  const doc = parseDocument(source, { keepSourceTokens: true });
  if (doc.errors.length) return { refused: `The file is not valid YAML (${doc.errors[0]!.message.split("\n")[0]}). Fix it and run this again.` };
  const root: unknown = doc.contents;
  let edits: Edit[] | string;
  if (isEmptyValue(root)) {
    // Nothing but comments, or nothing at all.
    edits = [{ from: source.length, to: source.length, text: `${source && !source.endsWith("\n") ? eol : ""}${[`${VAULT_BLOCK}:`, `  ${RETRIEVAL_BLOCK}:`, ...entries(4)].join(eol)}${eol}` }];
  } else if (!isBlockMap(root)) {
    edits = "The file's top level is not a block of keys, so nothing can be added to it safely. Write it as one key per line and run this again.";
  } else {
    edits = planEdits(source, root, eol, keys, entries);
  }
  if (typeof edits === "string") return { refused: edits };

  let out = source;
  for (const e of [...edits].sort((a, b) => b.from - a.from)) out = out.slice(0, e.from) + e.text + out.slice(e.to);

  // Read back: the settings are there with the values asked for, and nothing else means anything different.
  let before: unknown;
  let after: unknown;
  try {
    before = source.trim() ? loadYaml(source) : {};
    after = loadYaml(out);
  } catch (err) {
    return { refused: `The file could not be read back after the change (${(err as Error).message.split("\n")[0]}); nothing was written.` };
  }
  const block = isRecord(after) && isRecord(after[VAULT_BLOCK]) ? after[VAULT_BLOCK][RETRIEVAL_BLOCK] : undefined;
  const landed = isRecord(block) && keys.every((k) => block[k] === values[k]);
  const strip = (config: unknown): unknown => {
    const base = isRecord(config) ? config : {};
    const own = base[VAULT_BLOCK];
    const kept = isRecord(own) ? Object.fromEntries(Object.entries(own).filter(([k]) => k !== RETRIEVAL_BLOCK)) : {};
    const others = isRecord(own) && isRecord(own[RETRIEVAL_BLOCK]) ? Object.fromEntries(Object.entries(own[RETRIEVAL_BLOCK]).filter(([k]) => !keys.includes(k as RetrievalKey))) : {};
    return { ...base, [VAULT_BLOCK]: { ...kept, [RETRIEVAL_BLOCK]: others } };
  };
  if (!landed || JSON.stringify(strip(before)) !== JSON.stringify(strip(after))) {
    return { refused: `The ${VAULT_BLOCK} block is written in a way this cannot add to without changing something else. Write it as one key per line and run this again.` };
  }
  return { text: out, written };
}

function planEdits(source: string, root: YAMLMap, eol: string, keys: RetrievalKey[], entries: (indent: number, names?: RetrievalKey[]) => string[]): Edit[] | string {
  const flow = `The ${VAULT_BLOCK} block is written between braces on one line. Write it as one key per line and run this again.`;
  const lost = "The file could not be read precisely enough to change it safely.";
  const own = findPair(root, VAULT_BLOCK);
  if (!own) {
    const end = endOfEntries(source, root);
    if (end === undefined) return lost;
    // Keys of the top level may be indented; the new one lines up with them.
    const first = rangeOf(root.items[0]!.key);
    const indent = first ? columnOf(source, first[0]) : 0;
    const pad = " ".repeat(indent);
    return [{ from: end, to: end, text: `${eol}${[`${pad}${VAULT_BLOCK}:`, `${pad}  ${RETRIEVAL_BLOCK}:`, ...entries(indent + 4)].join(eol)}` }];
  }
  const ownKey = rangeOf(own.key);
  const ownStart = afterColon(source, own);
  if (!ownKey || ownStart === undefined) return lost;
  const ownIndent = columnOf(source, ownKey[0]);
  if (isEmptyValue(own.value)) {
    return [{ from: ownStart, to: valueEnd(source, ownStart, own.value), text: `${eol}${[`${" ".repeat(ownIndent + 2)}${RETRIEVAL_BLOCK}:`, ...entries(ownIndent + 4)].join(eol)}` }];
  }
  if (!isMap(own.value)) return `${VAULT_BLOCK} in the file is not a map of keys. Remove it or fix it, and run this again.`;
  if (!isBlockMap(own.value)) return flow;
  const inner = own.value;
  const innerFirst = rangeOf(inner.items[0]!.key);
  if (!innerFirst) return lost;
  const innerIndent = columnOf(source, innerFirst[0]);
  const block = findPair(inner, RETRIEVAL_BLOCK);
  if (!block) {
    const end = endOfEntries(source, inner);
    if (end === undefined) return lost;
    return [{ from: end, to: end, text: `${eol}${[`${" ".repeat(innerIndent)}${RETRIEVAL_BLOCK}:`, ...entries(innerIndent + 2)].join(eol)}` }];
  }
  const blockStart = afterColon(source, block);
  if (blockStart === undefined) return lost;
  if (isEmptyValue(block.value)) {
    return [{ from: blockStart, to: valueEnd(source, blockStart, block.value), text: `${eol}${entries(innerIndent + 2).join(eol)}` }];
  }
  if (!isMap(block.value)) return `${VAULT_BLOCK}.${RETRIEVAL_BLOCK} in the file is not a map of settings. Remove it or fix it, and run this again.`;
  if (!isBlockMap(block.value)) return flow;
  const map = block.value;
  const mapFirst = rangeOf(map.items[0]!.key);
  if (!mapFirst) return lost;
  const indent = columnOf(source, mapFirst[0]);
  const edits: Edit[] = [];
  const missing: RetrievalKey[] = [];
  for (const key of keys) {
    const pair = findPair(map, key);
    if (!pair) {
      missing.push(key);
      continue;
    }
    const start = afterColon(source, pair);
    if (start === undefined) return lost;
    const [text] = entries(0, [key]);
    // The value alone is replaced, so a comment after it on the line stays.
    edits.push({ from: start, to: valueEnd(source, start, pair.value), text: text!.slice(key.length + 1) });
  }
  if (missing.length) {
    const end = endOfEntries(source, map);
    if (end === undefined) return lost;
    edits.push({ from: end, to: end, text: `${eol}${entries(indent, missing).join(eol)}` });
  }
  return edits;
}
