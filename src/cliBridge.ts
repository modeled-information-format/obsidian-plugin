// Optional bridge to mif-rs's `mif-cli` 0.13.0 or later (desktop only; the
// binary comes from the mif-cli path setting, else from PATH and the usual
// install folders, see `findMifCli`). `ingest` embeds a concept into the
// bundle's `.mif/vectors.db` (the CLI downloads its embedding model from
// Hugging Face on first use); `search` and `find-similar` rank ingested
// concepts, and `prune` drops documents whose note is gone. What the plugin
// ingested is recorded in `.mif/ingest-ledger.json`, since the CLI cannot
// list its store. The binary runs with an argument list, never through a
// shell.

import { FileSystemAdapter, FuzzySuggestModal, MarkdownView, Modal, Notice, Platform, Setting, TFile, type App } from "obsidian";

import {
  conceptHash, coverage, embeddingReference, idFromUrn, MIN_CLI_VERSION, pairKey, parseIngest, parseIngestBatch, parseMatches, parseProblem, parsePrune, parseScored,
  parseStats, parseVersion, passageLine, relationshipGaps, snippet, versionAtLeast,
  DEFAULT_STORE, embeddingBlockState, emptyRegistry, INDEX_FILE, ledgerDigest, ledgerNameFor, modelMismatch, modelText, parseRegistry, recordedModel, sameModel, serializeRegistry, snapshot,
  storeNameFor, updatedRecord, validStoreName,
  type BlockCounts, type Coverage, type EmbeddingInfo, type GapPair, type IndexRecord, type IndexRegistry, type IndexSnapshot, type IndexVerification, type IngestResult, type Ledger, type Match,
  type Problem, type StoreStats,
  fillPage, foldHits, supersededExcerpt, validityText, type FilledPage, type RetrievalOverrides, type RetrievalValues, type Standing, type ValidRow,
  fuseRanks, type Related,
} from "./engine";
import { localPath, readLocalFile, writeLocalFile, type LocalAdapter } from "./localState";
import type { MifManager } from "./manager";
import type { MifSettings } from "./settings";
import { clearable } from "./searchBox";

interface Run {
  code: number;
  stdout: string;
  stderr: string;
}

type ExecFile = (file: string, args: string[], opts: { cwd?: string; timeout: number; maxBuffer: number }, cb: (err: (Error & { code?: number | string }) | null, stdout: string, stderr: string) => void) => Child | void;

/** What is used of a running process: its output as it comes, and how to end it. */
interface Child {
  stdout?: { on(event: "data", fn: (chunk: unknown) => void): unknown } | null;
  stderr?: { on(event: "data", fn: (chunk: unknown) => void): unknown } | null;
  kill?(): unknown;
}

/** What `findMifCli` needs from the machine. */
export interface LookupEnv {
  /** The PATH environment variable. */
  path: string;
  home: string;
  windows: boolean;
  /** Whether a path is an executable file. */
  isExecutable: (file: string) => boolean;
  /** Something that changes when the file at a path is replaced (its size and modification time); empty when it cannot be told. */
  stamp?: (file: string) => string;
}

/** The binary to run, or every folder searched without finding one. */
export type CliLookup = { bin: string } | { searched: string[] };

/**
 * Resolve the mif-cli binary. A non-empty setting wins and is used as given,
 * without consulting the machine.
 * Otherwise the PATH entries are searched, then the usual install folders:
 * Obsidian started from the macOS Dock or Finder gets launchd's minimal PATH,
 * not the login shell's, so a cargo or Homebrew install would not be on it.
 * The folders are listed rather than asking the login shell for its PATH,
 * because that runs the user's shell startup files, takes hundreds of
 * milliseconds, and is asynchronous, while `unavailable` must answer
 * synchronously for command palette checks. Relative PATH entries are
 * skipped: mif-cli runs with the vault as its working directory, so `.` would
 * resolve inside the vault.
 */
export function findMifCli(setting: string, machine: () => LookupEnv): CliLookup {
  const configured = setting.trim();
  if (configured) return { bin: configured };
  const env = machine();
  const sep = env.windows ? "\\" : "/";
  const absolute = env.windows ? /^(?:[A-Za-z]:)?[\\/]/ : /^\//;
  const usual = env.windows
    ? [env.home && `${env.home}\\.cargo\\bin`]
    : [env.home && `${env.home}/.cargo/bin`, "/opt/homebrew/bin", "/usr/local/bin"];
  const dirs = [...env.path.split(env.windows ? ";" : ":"), ...usual]
    .map((d) => (d ?? "").replace(/[\\/]+$/, ""))
    .filter((d, i, all) => d && absolute.test(d) && all.indexOf(d) === i);
  const name = env.windows ? "mif-cli.exe" : "mif-cli";
  for (const dir of dirs) {
    const bin = `${dir}${sep}${name}`;
    if (env.isExecutable(bin)) return { bin };
  }
  return { searched: dirs };
}

export const notFoundText = (searched: string[]) =>
  `mif-cli was not found on PATH or in the usual install folders (looked in ${searched.join(", ") || "no folders"}). Set its path in Settings → MIF → mif-cli path.`;

/** The real machine, through Electron's Node. Desktop only. */
function systemEnv(): LookupEnv {
  const fs = window.require("fs") as typeof import("fs");
  const os = window.require("os") as typeof import("os");
  const proc = window.require("process") as typeof import("process");
  return {
    path: proc.env.PATH ?? "",
    home: os.homedir(),
    windows: Platform.isWin,
    isExecutable: (file) => {
      try {
        if (!fs.statSync(file).isFile()) return false;
        if (!Platform.isWin) fs.accessSync(file, fs.constants.X_OK);
        return true;
      } catch {
        return false;
      }
    },
    stamp: (file) => {
      try {
        const s = fs.statSync(file);
        return `${s.size}-${Math.round(s.mtimeMs)}`;
      } catch {
        return "";
      }
    },
  };
}

export interface Hit extends Match {
  /** Vault path of the concept, when it is in the vault. */
  path?: string;
  /** The concept's context line, when the bundle's `contextLines` setting is on. */
  context?: string;
  /** With `keywordFusion` on: the reciprocal rank fusion value of the store's rank and the keyword rank. */
  fused?: number;
  /** With `keywordFusion` on: the rank the plugin's keyword ranking gave the concept, from 1, when it ranked it. */
  keywordRank?: number;
  /** Found by the keyword ranking alone: the store did not return it, so it has no cosine. */
  keywordOnly?: true;
}

/** A validity-aware result, with the concepts one typed relationship away when `relationshipExpansion` is on. */
export interface CurrentRow extends ValidRow<Hit> {
  related?: Related[];
}

/** How validity is applied to a search: the instant asked about, and whether history is listed as results. */
export interface ValidityOptions {
  /** List expired, not-yet-valid and superseded concepts as results of their own, marked. */
  includeExpired?: boolean;
  /** The instant validity is judged at; now when absent. */
  at?: Date;
}

/** One page of validity-aware results: at most the limit asked for, and whether more were found. */
export interface CurrentHits extends FilledPage<Hit> {
  rows: CurrentRow[];
  more: boolean;
}

export interface SearchOptions {
  limit?: number;
  /** Only concepts whose `entity.entity_type` is exactly this. */
  entityType?: string;
  /** Only concepts in this vault folder or below it. */
  folder?: string;
  /** Rank by cosine similarity alone; the default is the CLI's hybrid ranking. */
  semantic?: boolean;
  /** Search this index of the bundle (its store file name) and not the active one. */
  index?: string;
  /** Retrieval settings to use for this search in place of those in force; the configuration is not changed. */
  retrieval?: RetrievalOverrides;
}

export interface BundleIngest {
  stored: number;
  unchanged: number;
  failed: Array<{ path: string; problem: Problem }>;
  /** Stopped by the user: what was not reached is left as it was. */
  stopped?: boolean;
  /** The store file the ingest went to, and whether that is the bundle's active index. */
  store: string;
  active: boolean;
  /** Why nothing was ingested, when the ingest could not begin. */
  problem?: Problem;
  /** Notes given the `embedding` block when the ingest ended. */
  blocks?: number;
}

/** How far a bundle's ingest has come, for anyone who shows it. */
export interface IngestProgress {
  root: string;
  background: boolean;
  /** waiting: for another mif-cli command on this store. ingesting: what is new or changed. checking: the rest, which takes no time when it is current. */
  phase: "waiting" | "ingesting" | "checking";
  /** Notes to ingest, and of them done; the rest are only checked. */
  todo: number;
  done: number;
  /** Every note of the bundle. */
  total: number;
  seen: number;
  stored: number;
  failed: number;
  /** The note being ingested, as a vault path, and since when (ms). */
  current?: string;
  since: number;
  started: number;
  stopping: boolean;
}

/** What the bundle report shows about a bundle's vector store. */
export interface StoreStatus {
  stats?: StoreStats;
  /** Ids the store holds whose note is gone from the bundle. */
  prunable: string[];
  coverage: Coverage;
  index: IndexStatus;
}

export interface GapReport {
  unlinked: Array<GapPair & { aPath?: string; bPath?: string }>;
  mislinks: Array<GapPair & { aPath?: string; bPath?: string }>;
  /** Concepts compared (those the store holds). */
  compared: number;
}

const span = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
};

/** An ingest in words: what it is doing, how far it is, how long it has taken, and about how long is left. */
export function ingestText(p: IngestProgress, now = Date.now()): { title: string; detail: string; fraction: number } {
  const took = now - p.started;
  if (p.stopping) return { title: "Stopping…", detail: "What has been stored stays stored.", fraction: p.todo ? p.done / p.todo : 1 };
  if (p.phase === "checking") return { title: "Checking the rest", detail: `${p.seen} of ${p.total} notes looked at, ${p.stored} stored`, fraction: 1 };
  if (p.phase === "waiting" && !p.done) {
    return { title: p.total ? "Waiting for mif-cli" : "Getting ready", detail: `${p.total ? `${p.todo} notes to ingest. Another mif-cli command is using this store, or it is starting` : "Finding what changed"} · ${span(took)}`, fraction: 0 };
  }
  // The first notes include the time the model takes to load, so no guess is made from one or two.
  const left = p.done >= 3 ? ((took / p.done) * (p.todo - p.done)) : undefined;
  const on = p.current ? now - p.since : 0;
  return {
    title: `Ingesting ${p.done} of ${p.todo}`,
    detail: [`${span(took)} so far`, left === undefined ? "" : `about ${span(left)} left`, p.failed ? `${p.failed} refused` : "", p.current ? `now: ${p.current}${on > 5000 ? ` (${span(on)})` : ""}` : ""].filter(Boolean).join(" · "),
    fraction: p.todo ? p.done / p.todo : 1,
  };
}

/** Told of a command while it runs. */
interface Live {
  started(child: Child): void;
  line(text: string): void;
}

/** Notes in one run of mif-cli: few enough that little is lost when one is cut short. Notes it only checks take no time. */
const BATCH = 40;
const CHECK_BATCH = 100;
const versionText = (v: [number, number, number]) => v.join(".");

/** Device-local files of the model probe, under the bundle's `.mif/local/`. */
const PROBE_NOTE = "model-probe.md";
const PROBE_STORE = "model-probe.db";
/** Which model each mif-cli on this device embeds with, by binary path. */
export const BINARY_FILE = "binary-model.json";
const PROBE_TEXT = [
  "---",
  "id: 00000000-0000-4000-8000-000000000000",
  "type: semantic",
  "created: 2020-01-01T00:00:00Z",
  "---",
  "# Embedding model probe",
  "",
  "A short synthetic document. It is ingested into a throwaway store to learn which embedding model mif-cli uses.",
  "",
].join("\n");

/** Where an ingest goes. */
interface Target {
  store: string;
  /** It is the bundle's active index. */
  active: boolean;
  /** The store file was not there when the ingest began. */
  fresh: boolean;
  /** The model of the mif-cli in use, when it had to be found out. */
  binary?: EmbeddingInfo;
  /** For a store that is built: what the index before it held. */
  follows?: IndexSnapshot;
  /** The build has been recorded. */
  built?: boolean;
  /** Something was recorded in the ledger. */
  touched?: boolean;
  /** The model the store's vectors are known to be of, when that is known: mif-cli must name the same on what it stores. */
  model?: EmbeddingInfo;
  /** The key of the binary the store was chosen for: a binary replaced since is not run against it. */
  binKey?: string;
  /** mif-cli stored documents with this other model: they are not recorded, and the ingest ends. */
  mixed?: EmbeddingInfo;
}

/** One index of a bundle, for a list. */
export interface IndexLine {
  store: string;
  active: boolean;
  /** The store file is there. */
  exists: boolean;
  record: IndexRecord;
  /** Entries in its ledger. */
  entries: number;
}

/** What is recorded about a bundle's indexes, and how its notes' `embedding` blocks stand. Reading it changes nothing. */
export interface IndexStatus {
  /** Vault path of the registry file. */
  file: string;
  /** The registry file exists. */
  recorded: boolean;
  /** It exists and could not be read: nothing is recorded until it is fixed or deleted. */
  unreadable: boolean;
  active: string;
  indexes: IndexLine[];
  /** The model the mif-cli in use embeds with, when this device already knows it. */
  binary?: EmbeddingInfo;
  /** The model name the settings expect; empty for none. */
  expected: string;
  /** Why a search of the active index would be refused now. */
  refusal?: string;
  blocks: BlockCounts & {
    /** `writeEmbeddingReference` is on for the bundle. */
    writes: boolean;
    /** Concepts of the bundle that carry an `embedding` block, held by the index or not. */
    carried: number;
  };
  /** What to do about what is not as it should be. */
  notes: string[];
}

const INGEST_BUNDLE = "“Ingest this bundle into the vector store”";

/** An index status as lines of text: the active index, any others, the embedding blocks, and what to do. */
export function indexStatusLines(s: IndexStatus): string[] {
  const lines: string[] = [];
  for (const i of s.indexes) {
    const r = i.record;
    lines.push(
      [
        `Index ${i.store}${i.active ? " (active)" : ""}${i.exists ? "" : " (its store file is missing)"}: model ${modelText(recordedModel(r))}`,
        r.documents === undefined ? "" : `${r.documents} documents${r.passages === undefined ? "" : `, ${r.passages} passages`} when last counted`,
        `${i.entries} in its ledger`,
        r.builtAt ? `built ${r.builtAt.slice(0, 10)}` : "",
        r.pluginVersion || r.cliVersion ? `plugin ${r.pluginVersion ?? "?"}, mif-cli ${r.cliVersion ?? "?"}` : "",
        r.digest ? `digest ${r.digest.slice(0, 12)}` : "",
      ].filter(Boolean).join(" · "),
    );
  }
  if (s.binary) lines.push(`This mif-cli embeds with ${modelText(s.binary)}.`);
  if (s.expected) lines.push(`The settings expect ${s.expected}.`);
  const b = s.blocks;
  if (b.held || b.carried) {
    lines.push(
      b.writes
        ? `Embedding block, of ${b.held} concepts the active index holds: ${b.match} match the index, ${b.missing} have none, ${b.differs} name another model${b.unjudged ? `, ${b.unjudged} cannot be compared` : ""}.`
        : `Embedding blocks are not written (the setting is off); ${b.carried} concept${b.carried === 1 ? " carries" : "s carry"} one.`,
    );
  }
  return [...lines, ...s.notes];
}

/** How the ledger names a concept: its bare id in lower case, whether a note or mif-cli wrote it with `urn:mif:` or without. */
const ledgerKey = (id: string) => idFromUrn(id.trim()).toLowerCase();

export class MifCli {
  /** Version reported by each binary that has been run, by path. */
  private readonly versions = new Map<string, [number, number, number] | null>();
  /** What each binary's file looked like when its version was asked, by path: a replaced binary is asked again. */
  private readonly stamps = new Map<string, string>();
  /** Ledgers by their vault path: each store has its own. */
  private readonly ledgers = new Map<string, Ledger>();
  private readonly timers = new Map<string, number>();
  /** The last command queued for each store, so only one mif-cli touches a store at a time. */
  private readonly queues = new Map<string, Promise<unknown>>();
  /** The last command of each bundle that is being made ready, so that commands reach a store in the order asked. */
  private readonly preps = new Map<string, Promise<unknown>>();
  /** The last change to each bundle's index registry: they are read, changed, and written one at a time. */
  private readonly registries = new Map<string, Promise<unknown>>();
  /** The model each binary embeds with, by path and version; null when asking it failed. */
  private readonly binaryModels = new Map<string, EmbeddingInfo | null>();
  /** Why the last probe of a binary's model failed. */
  private probeFailure?: string;
  /** The last ingest of each bundle: the next waits for it. */
  private readonly bundles = new Map<string, Promise<unknown>>();
  /** Notes with a background ingest queued or running, by path. */
  private readonly ingesting = new Set<string>();
  /** Notes mif-cli refused on their last ingest, by bundle root then vault path. */
  private readonly refused = new Map<string, Map<string, Problem>>();
  private readonly listeners = new Set<() => void>();
  private readonly watchers = new Set<() => void>();
  private readonly running = new Map<string, IngestProgress & { child?: Child }>();
  /** Bumped whenever the store or the ledger changes, so views know to refresh. */
  revision = 0;
  /** The plugin's version, recorded with each index it writes to. */
  pluginVersion = "";

  constructor(private readonly app: App, private readonly manager: MifManager, private readonly settings: () => MifSettings, private readonly exec?: ExecFile, private readonly env?: () => LookupEnv) {}

  /** Call `fn` whenever the store or ledger changes; returns the unsubscribe. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** Call `fn` whenever an ingest moves on; returns the unsubscribe. */
  onProgress(fn: () => void): () => void {
    this.watchers.add(fn);
    return () => this.watchers.delete(fn);
  }

  private moved(): void {
    for (const fn of this.watchers) fn();
  }

  /** The ingest of a bundle that is running now, if one is. */
  progress(root: string): IngestProgress | undefined {
    return this.running.get(root);
  }

  /** Every ingest of a bundle that is running, and how many single notes wait their turn in the background. */
  activity(): { bundles: IngestProgress[]; notes: number } {
    return { bundles: [...this.running.values()], notes: new Set([...this.ingesting, ...this.timers.keys()]).size };
  }

  /** End the ingest of a bundle. What it has stored stays stored, and is in the ledger. */
  stopIngest(root: string): void {
    const p = this.running.get(root);
    if (!p || p.stopping) return;
    p.stopping = true;
    p.child?.kill?.();
    this.moved();
  }

  private changed(): void {
    this.revision++;
    for (const fn of this.listeners) fn();
  }

  /** The binary to run; looked up on each call so a later install is found without a restart. */
  lookup(): CliLookup {
    return findMifCli(this.settings().mifCliPath, this.env ?? systemEnv);
  }

  /** Why the bridge cannot run, or undefined when it can (or its version is not known yet). */
  unavailable(): string | undefined {
    if (!this.exec && !Platform.isDesktopApp) return "The mif-cli bridge is desktop only.";
    if (!this.exec && !(this.app.vault.adapter instanceof FileSystemAdapter)) return "The vault is not on the local file system.";
    const found = this.lookup();
    if ("searched" in found) return notFoundText(found.searched);
    return this.tooOld(this.versions.get(found.bin));
  }

  private tooOld(v: [number, number, number] | null | undefined): string | undefined {
    if (v === undefined) return undefined;
    if (v === null) return "mif-cli did not report its version.";
    return versionAtLeast(v) ? undefined : `mif-cli ${versionText(v)} was found, and ${versionText(MIN_CLI_VERSION)} or later is needed. Update it (cargo install mif-cli).`;
  }

  /** What the binary's file looks like now; it changes when the binary is replaced. */
  private stamp(bin: string): string {
    try {
      return (this.env ?? systemEnv)().stamp?.(bin) ?? "";
    } catch {
      return "";
    }
  }

  /**
   * Run `--version` once per binary, and again when the binary's file has
   * been replaced; resolves to why the bridge cannot be used, or undefined.
   */
  async checkVersion(): Promise<string | undefined> {
    const found = this.lookup();
    if ("searched" in found) return notFoundText(found.searched);
    const stamp = this.stamp(found.bin);
    if (!this.versions.has(found.bin) || this.stamps.get(found.bin) !== stamp) {
      const r = await this.spawn(found.bin, ["--version"]);
      this.versions.set(found.bin, r.code === 0 ? (parseVersion(r.stdout) ?? null) : null);
      this.stamps.set(found.bin, stamp);
    }
    return this.tooOld(this.versions.get(found.bin));
  }

  private execFile(): ExecFile {
    if (this.exec) return this.exec;
    // Electron's Node, loaded only here so mobile never touches it.
    return (window.require("child_process") as { execFile: ExecFile }).execFile;
  }

  private abs(vaultPath: string): string {
    const adapter = this.app.vault.adapter as FileSystemAdapter;
    return typeof adapter.getFullPath === "function" ? adapter.getFullPath(vaultPath) : vaultPath;
  }

  private spawn(bin: string, args: string[], live?: Live): Promise<Run> {
    return new Promise((resolve) => {
      const child = this.execFile()(bin, ["--format", "json", ...args], { cwd: this.abs(""), timeout: live ? 60 * 60_000 : 10 * 60_000, maxBuffer: 16 << 20 }, (err, stdout, stderr) => {
        const code = err ? (typeof err.code === "number" ? err.code : -1) : 0;
        if (err && typeof err.code !== "number") stderr = `${stderr}\n${err.message}`;
        this.manager.debug("mif-cli", { args, code, stderr: stderr.slice(0, 300) });
        resolve({ code, stdout, stderr });
      });
      if (!live || !child) return;
      live.started(child);
      for (const from of [child.stdout, child.stderr]) {
        let rest = "";
        from?.on("data", (chunk) => {
          const lines = (rest + String(chunk)).split("\n");
          rest = lines.pop() ?? "";
          for (const line of lines) live.line(line);
        });
      }
    });
  }

  /**
   * Run a command, refusing a binary older than the bridge supports.
   * Commands against one store run one at a time, in the order asked: the
   * store is a SQLite file with no busy timeout, so two mif-cli processes
   * at once can fail with "database is locked".
   */
  private async run(args: string[], live?: Live): Promise<Run> {
    const why = await this.checkVersion();
    if (why) return { code: -1, stdout: "", stderr: why };
    return this.enqueue(args, live);
  }

  /** Put a command in its store's queue now; the version has been checked. */
  private enqueue(args: string[], live?: Live): Promise<Run> {
    const db = args.indexOf("--db-path");
    const store = db === -1 ? "" : (args[db + 1] ?? "");
    const next = (this.queues.get(store) ?? Promise.resolve()).then(() => {
      const found = this.lookup();
      return "bin" in found ? this.spawn(found.bin, args, live) : { code: -1, stdout: "", stderr: notFoundText(found.searched) };
    });
    const settled = next.catch(() => undefined);
    this.queues.set(store, settled);
    void settled.then(() => {
      if (this.queues.get(store) === settled) this.queues.delete(store);
    });
    return next;
  }

  /**
   * Make a command of a bundle ready: find the store it goes to and put it
   * in that store's queue. One at a time per bundle, so that commands reach
   * the store in the order they were asked for however long each takes to
   * get ready. `fn` returns the running command wrapped, so that the next
   * one is not kept waiting for its result.
   */
  private prepare<T>(root: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.preps.get(root) ?? Promise.resolve()).then(fn, fn);
    const settled = next.catch(() => undefined);
    this.preps.set(root, settled);
    void settled.then(() => {
      if (this.preps.get(root) === settled) this.preps.delete(root);
    });
    return next;
  }

  /** Queue a command from inside `prepare`. */
  private async queued(args: string[], live?: Live): Promise<{ run: Promise<Run> }> {
    const why = await this.checkVersion();
    return { run: why ? Promise.resolve({ code: -1, stdout: "", stderr: why }) : this.enqueue(args, live) };
  }

  private fail(r: Run): Problem {
    return parseProblem(r.stderr) ?? { title: r.code === -1 ? r.stderr.trim() || "mif-cli did not run" : `mif-cli exited ${r.code}`, ...(r.code === -1 ? {} : { detail: r.stderr.trim().slice(0, 300) }) };
  }

  /** Vault path of a file in the bundle's `.mif` folder. */
  private mifPath(root: string, name: string): string {
    return `${root ? `${root}/` : ""}.mif/${name}`;
  }

  private dbPath(root: string, store: string = DEFAULT_STORE): string {
    return this.mifPath(root, store);
  }

  async version(): Promise<string> {
    const found = this.lookup();
    if ("searched" in found) throw new Error(notFoundText(found.searched));
    const r = await this.spawn(found.bin, ["--version"]);
    if (r.code !== 0) throw new Error(problemText(parseProblem(r.stderr)) ?? (r.stderr.trim() || `exit ${r.code}`));
    this.versions.set(found.bin, parseVersion(r.stdout) ?? null);
    this.stamps.set(found.bin, this.stamp(found.bin));
    return r.stdout.trim();
  }

  /** The version of the mif-cli in use, once it has been asked; undefined before. */
  cliVersion(): string | undefined {
    const found = this.lookup();
    const v = "bin" in found ? this.versions.get(found.bin) : undefined;
    return v ? versionText(v) : undefined;
  }

  // --- index registry -------------------------------------------------------------

  /** Vault path of a bundle's index registry. */
  indexPath(root: string): string {
    return this.mifPath(root, INDEX_FILE);
  }

  /**
   * What is recorded about a bundle's indexes, read from the file each time
   * (another device may have written it). A bundle with a store and no
   * registry has that store as its active index, its model not recorded;
   * nothing is written for it here.
   */
  async registry(root: string): Promise<IndexRegistry & { recorded: boolean; unreadable?: boolean }> {
    const adapter = this.app.vault.adapter;
    const adopted = async (): Promise<IndexRegistry> => {
      const reg = emptyRegistry();
      if (await adapter.exists(this.dbPath(root))) reg.indexes[DEFAULT_STORE] = {};
      return reg;
    };
    try {
      if (await adapter.exists(this.indexPath(root))) {
        const reg = parseRegistry(await adapter.read(this.indexPath(root)));
        return reg ? { ...reg, recorded: true } : { ...(await adopted()), recorded: true, unreadable: true };
      }
    } catch (err) {
      this.manager.debug("index-read-error", { root, message: (err as Error).message });
      return { ...(await adopted()), recorded: true, unreadable: true };
    }
    return { ...(await adopted()), recorded: false };
  }

  /** Read the registry, change it, and write it. A registry that cannot be read is left as it is. */
  private updateRegistry(root: string, change: (reg: IndexRegistry) => void): Promise<void> {
    const step = async () => {
      const { recorded: _recorded, unreadable, ...reg } = await this.registry(root);
      if (unreadable) {
        this.manager.debug("index-unreadable", { root });
        return;
      }
      change(reg);
      const adapter = this.app.vault.adapter as { write?: (p: string, d: string) => Promise<void>; mkdir?: (p: string) => Promise<void>; exists: (p: string) => Promise<boolean> };
      try {
        const dir = this.mifPath(root, "").slice(0, -1);
        if (!(await adapter.exists(dir))) await adapter.mkdir?.(dir);
        await adapter.write?.(this.indexPath(root), serializeRegistry(reg));
      } catch (err) {
        this.manager.debug("index-write-error", { root, message: (err as Error).message });
      }
    };
    const next = (this.registries.get(root) ?? Promise.resolve()).then(step, step);
    this.registries.set(root, next);
    void next.then(() => {
      if (this.registries.get(root) === next) this.registries.delete(root);
    });
    return next;
  }

  // --- the model of the binary ------------------------------------------------------

  /** The binary in use as a key: its path, its version, and what its file looks like. A replaced binary is another one. */
  private binKey(): string | undefined {
    const found = this.lookup();
    return "bin" in found ? `${found.bin}\n${this.cliVersion() ?? ""}\n${this.stamp(found.bin)}` : undefined;
  }

  private local(): LocalAdapter {
    return this.app.vault.adapter;
  }

  /** What this device has noted about its binaries' models, in the bundle's local state. */
  private async binaryCache(root: string): Promise<Record<string, EmbeddingInfo & { cliVersion?: string; stamp?: string; at?: string }>> {
    try {
      const text = await readLocalFile(this.local(), root, BINARY_FILE);
      const doc = text ? (JSON.parse(text) as { version?: number; binaries?: unknown }) : undefined;
      if (doc?.version === 1 && doc.binaries && typeof doc.binaries === "object") return doc.binaries as Record<string, EmbeddingInfo & { cliVersion?: string }>;
    } catch (err) {
      this.manager.debug("binary-model-read-error", { root, message: (err as Error).message });
    }
    return {};
  }

  /** Note the model the binary in use embeds with: for this session, and in the bundle's local state when it is not there. */
  private async learn(root: string, info: EmbeddingInfo): Promise<void> {
    const key = this.binKey();
    const found = this.lookup();
    if (!key || !("bin" in found)) return;
    this.binaryModels.set(key, info);
    const cache = await this.binaryCache(root);
    const had = cache[found.bin];
    const cliVersion = this.cliVersion();
    const stamp = this.stamp(found.bin);
    if (had && had.cliVersion === cliVersion && (had.stamp ?? "") === stamp && had.model === info.model && had.modelVersion === info.modelVersion && had.dimensions === info.dimensions && had.normalized === info.normalized) return;
    cache[found.bin] = { ...info, ...(cliVersion ? { cliVersion } : {}), ...(stamp ? { stamp } : {}), at: new Date().toISOString() };
    try {
      await writeLocalFile(this.local(), root, BINARY_FILE, `${JSON.stringify({ version: 1, binaries: cache }, null, 1)}\n`);
    } catch (err) {
      this.manager.debug("binary-model-write-error", { root, message: (err as Error).message });
    }
  }

  /**
   * The model the mif-cli in use embeds with. mif-cli states it only when
   * it stores a document, so it is taken from an ingest that has run, else
   * from the bundle's local state, else, with `probe`, by ingesting a
   * small synthetic document into a throwaway store under `.mif/local/`:
   * once per binary and version. Undefined when it is not known; it is
   * never guessed.
   */
  async binaryModel(root: string, probe = true, again = false): Promise<EmbeddingInfo | undefined> {
    if (this.unavailable() || (await this.checkVersion())) return undefined;
    const key = this.binKey();
    const found = this.lookup();
    if (!key || !("bin" in found)) return undefined;
    const known = this.binaryModels.get(key);
    if (known) return known;
    const cached = (await this.binaryCache(root))[found.bin];
    if (cached?.model && cached.dimensions && (cached.cliVersion ?? "") === (this.cliVersion() ?? "") && (cached.stamp ?? "") === this.stamp(found.bin)) {
      const info: EmbeddingInfo = { model: cached.model, ...(cached.modelVersion ? { modelVersion: cached.modelVersion } : {}), dimensions: cached.dimensions, normalized: !!cached.normalized };
      this.binaryModels.set(key, info);
      return info;
    }
    if (!probe || (known === null && !again)) return undefined;
    const info = await this.probe(root);
    if (info) await this.learn(root, info);
    else this.binaryModels.set(key, null);
    return info;
  }

  private async probe(root: string): Promise<EmbeddingInfo | undefined> {
    const adapter = this.app.vault.adapter as unknown as LocalAdapter & { remove?: (p: string) => Promise<void> };
    try {
      await writeLocalFile(adapter, root, PROBE_NOTE, PROBE_TEXT);
      const r = await this.run(["ingest", this.abs(localPath(root, PROBE_NOTE)), "--db-path", this.abs(localPath(root, PROBE_STORE))]);
      const info = r.code === 0 ? parseIngest(r.stdout)?.embedding : undefined;
      this.probeFailure = info ? undefined : (problemText(r.code === 0 ? { title: "mif-cli did not name its model" } : this.fail(r)) ?? "mif-cli did not name its model");
      return info;
    } catch (err) {
      this.probeFailure = (err as Error).message;
      return undefined;
    } finally {
      for (const name of [PROBE_NOTE, PROBE_STORE, `${PROBE_STORE}-wal`, `${PROBE_STORE}-shm`, `${PROBE_STORE}-journal`]) {
        try {
          if (await adapter.exists(localPath(root, name))) await adapter.remove?.(localPath(root, name));
        } catch (err) {
          this.manager.debug("probe-cleanup-error", { root, name, message: (err as Error).message });
        }
      }
    }
  }

  /**
   * The store a query runs against, or why it is refused: the active index,
   * or the one named. Refused when the index's recorded model is not the
   * one the mif-cli in use embeds with, or not the one the settings expect.
   * An index with no model recorded and no expectation is searched as it
   * always was: nothing is known to differ, and nothing is asked of mif-cli.
   */
  private async queryStore(root: string, index?: string, settings: RetrievalValues = this.manager.retrieval(root).values): Promise<{ store: string } | Problem> {
    const reg = await this.registry(root);
    const store = index ?? reg.active;
    if (index !== undefined && !(index in reg.indexes)) return { title: "No such index", detail: `${index} is not an index of this bundle. It has: ${Object.keys(reg.indexes).join(", ") || "none"}.` };
    if (!(await this.app.vault.adapter.exists(this.dbPath(root, store)))) return { title: "Nothing ingested yet", detail: `Run ${INGEST_BUNDLE} first.` };
    const recorded = recordedModel(reg.indexes[store]);
    const expected = store === reg.active ? settings.embeddingModel : "";
    if (!recorded && !expected) return { store };
    const binary = await this.binaryModel(root);
    return modelMismatch({ store, recorded, binary, expected }) ?? { store };
  }

  /**
   * The store an ingest goes to, or why nothing is ingested. A store never
   * holds vectors of two models: when the mif-cli in use embeds with
   * another model than the active index was built with (or than the
   * settings expect of an index whose model is not recorded), the ingest
   * goes to the index of the binary's own model, beside the active one.
   * Only an ingest of the whole bundle that the user started begins such
   * an index.
   */
  private async ingestTarget(root: string, opts: { background: boolean; single: boolean }): Promise<Target | Problem> {
    // The binary is identified before its store is chosen.
    await this.checkVersion();
    const reg = await this.registry(root);
    const adapter = this.app.vault.adapter;
    const recorded = recordedModel(reg.indexes[reg.active]);
    const expected = this.manager.retrieval(root).values.embeddingModel;
    let store = reg.active;
    let binary: EmbeddingInfo | undefined;
    if (recorded || expected) {
      binary = await this.binaryModel(root);
      const built = recorded ? modelText(recorded) : `${expected}, by the settings`;
      if (!binary) {
        return { title: "The embedding model of mif-cli could not be found out", detail: `${this.probeFailure ?? "It could not be asked"}. ${reg.active} was built with ${built}. Nothing was ingested, so that it is not given vectors of another model.` };
      }
      if (!(recorded ? sameModel(recorded, binary) : binary.model === expected)) {
        store = storeNameFor(binary, reg);
        if (!(await adapter.exists(this.dbPath(root, store))) && (opts.background || opts.single)) {
          return {
            title: "No index for the current embedding model",
            detail: `${reg.active} was built with ${built}, and this mif-cli embeds with ${modelText(binary)}. Nothing was ingested. Run “Build an index for the current model” to build a second index beside it, or use the mif-cli that matches.`,
          };
        }
      }
    }
    const fresh = !(await adapter.exists(this.dbPath(root, store)));
    const model = store === reg.active ? recorded : binary;
    const target: Target = { store, active: store === reg.active, fresh, ...(binary ? { binary } : {}), ...(model ? { model } : {}), binKey: this.binKey() };
    if (fresh) {
      // A store that is built again starts its ledger again; what the last one held is kept to compare with.
      const ledger = await this.ledger(root, store);
      const before = reg.indexes[store];
      if (Object.keys(ledger).length) {
        target.follows = { ...(snapshot(before) ?? {}), digest: await ledgerDigest(ledger) };
        for (const id of Object.keys(ledger)) delete ledger[id];
      } else if (!target.active && !before) {
        target.follows = { ...(snapshot(reg.indexes[reg.active]) ?? {}), store: reg.active, digest: await ledgerDigest(await this.ledger(root, reg.active)) };
      }
    }
    return target;
  }

  /** Why an ingest ended because mif-cli turned out to embed with another model than its store holds. */
  private mixedProblem(target: Target): Problem {
    return {
      title: "mif-cli changed its embedding model during the ingest",
      detail: `${target.store} holds vectors of ${modelText(target.model)}, and mif-cli stored documents with ${modelText(target.mixed)}. They are not recorded as ingested, and the ingest ended. Ingest again: with this mif-cli it goes to an index of its own model; with the mif-cli that matches ${target.store}, those documents are embedded again.`,
    };
  }

  // --- ledger ---------------------------------------------------------------------

  private ledgerPath(root: string, store: string): string {
    return this.mifPath(root, ledgerNameFor(store));
  }

  /** What the plugin has ingested into one of a bundle's stores (the active one unless named), by lower-case concept id. */
  async ledger(root: string, store?: string): Promise<Ledger> {
    const path = this.ledgerPath(root, store ?? (await this.registry(root)).active);
    const cached = this.ledgers.get(path);
    if (cached) return cached;
    let ledger: Ledger = {};
    try {
      const adapter = this.app.vault.adapter;
      if (await adapter.exists(path)) {
        const doc = JSON.parse(await adapter.read(path)) as { entries?: Ledger };
        if (doc.entries && typeof doc.entries === "object") ledger = doc.entries;
      }
    } catch (err) {
      this.manager.debug("ledger-read-error", { root, message: (err as Error).message });
    }
    // Two readers that both found nothing cached must end with one ledger, not two.
    const raced = this.ledgers.get(path);
    if (raced) return raced;
    this.ledgers.set(path, ledger);
    return ledger;
  }

  private async saveLedger(root: string, store: string): Promise<void> {
    const adapter = this.app.vault.adapter as { write?: (p: string, d: string) => Promise<void>; mkdir?: (p: string) => Promise<void>; exists: (p: string) => Promise<boolean> };
    const path = this.ledgerPath(root, store);
    try {
      const dir = path.slice(0, path.lastIndexOf("/"));
      if (!(await adapter.exists(dir))) await adapter.mkdir?.(dir);
      await adapter.write?.(path, `${JSON.stringify({ version: 1, entries: this.ledgers.get(path) ?? {} }, null, 1)}\n`);
    } catch (err) {
      this.manager.debug("ledger-write-error", { root, message: (err as Error).message });
    }
  }

  /** The bundle's concepts as (id, bundle path, content hash). */
  private concepts(root: string): Array<{ id: string; path: string; hash: string }> {
    const index = this.manager.bundleInfo(root)?.index;
    if (!index) return [];
    const out: Array<{ id: string; path: string; hash: string }> = [];
    for (const c of index.concepts.values()) {
      if (typeof c.frontmatter.id === "string") out.push({ id: c.frontmatter.id, path: c.path, hash: conceptHash(c.frontmatter, c.body) });
    }
    return out;
  }

  /** The hash of a note's content as the plugin last read it. */
  private hashOf(file: TFile): string | undefined {
    const a = this.manager.get(file.path);
    return a?.frontmatter ? conceptHash(a.frontmatter, a.body ?? "") : undefined;
  }

  /**
   * Note that a store holds `file` with the content that hashed to `hash`.
   * The hash is taken before mif-cli starts, never after: a note edited
   * while mif-cli runs must still read as changed. True when the concept
   * was not in the ledger before.
   */
  private async record(root: string, store: string, file: TFile, id: string, hash: string | undefined): Promise<boolean> {
    if (!hash) return false;
    const ledger = await this.ledger(root, store);
    const key = ledgerKey(id);
    const first = !ledger[key];
    ledger[key] = { path: this.manager.toBundlePath(root, file.path), hash, at: new Date().toISOString() };
    return first;
  }

  private refuse(root: string, path: string, problem: Problem | undefined): void {
    const map = this.refused.get(root) ?? new Map<string, Problem>();
    if (problem) map.set(path, problem);
    else map.delete(path);
    this.refused.set(root, map);
  }

  /** Notes of a bundle that mif-cli refused the last time they were ingested, with why. */
  refusals(root: string): Array<{ path: string; problem: Problem }> {
    return [...(this.refused.get(root) ?? [])].map(([path, problem]) => ({ path, problem })).sort((a, b) => a.path.localeCompare(b.path));
  }

  /** Which concepts of a bundle are ingested, changed since, or never ingested, by one of its indexes (the active one unless named). */
  async coverage(root: string, store?: string): Promise<Coverage> {
    return coverage(this.concepts(root), await this.ledger(root, store));
  }

  // --- ingest ---------------------------------------------------------------------

  /**
   * Embed one concept into its bundle's vector store. A background ingest
   * skips a document the store already holds and never writes to the note.
   */
  async ingest(file: TFile, opts: { background?: boolean } = {}): Promise<IngestResult | Problem> {
    const root = this.manager.rootFor(file.path);
    if (root === null) return { title: "Not in a MIF bundle" };
    const background = !!opts.background;
    const begun = await this.prepare(root, async () => {
      const target = await this.ingestTarget(root, { background, single: true });
      if ("title" in target) return target;
      const hash = this.hashOf(file);
      return { target, hash, ...(await this.queued(["ingest", this.abs(file.path), "--db-path", this.abs(this.dbPath(root, target.store)), ...(background ? ["--changed-only"] : [])])) };
    });
    if ("title" in begun) return begun;
    const { target, hash } = begun;
    const r = await begun.run;
    if (r.code !== 0) {
      const problem = this.fail(r);
      // A refusal is about the note; a CLI that did not run is not.
      if (r.code !== -1) this.refuse(root, file.path, problem);
      this.changed();
      return problem;
    }
    const result = parseIngest(r.stdout);
    if (!result) return { title: "Unexpected mif-cli output", detail: r.stdout.slice(0, 200) };
    this.refuse(root, file.path, undefined);
    const fresh = await this.recordAll(root, target, [[file, result, hash]], background);
    if (target.mixed) {
      this.changed();
      return this.mixedProblem(target);
    }
    if (!background && target.active) await this.completeBlocks(root, [file]);
    this.changed();
    // Likeness is asked of the active index: a note that went to another one is not compared.
    if (target.active) for (const f of fresh) await this.warnIfDuplicate(f);
    return result;
  }

  /**
   * Record results in the ledger and in the index registry. Returns the
   * notes stored for the first time. Notes are not written here.
   */
  private async recordAll(root: string, target: Target, results: Array<[TFile, IngestResult, string | undefined]>, background: boolean): Promise<TFile[]> {
    const fresh: TFile[] = [];
    let recorded = false;
    // mif-cli names its model on every document it stores.
    const said = results.find(([, r]) => r.stored && r.embedding)?.[1].embedding;
    if (said) await this.learn(root, said);
    if (said && target.model && !sameModel(target.model, said)) {
      // The binary was replaced after the store was chosen. What it stored is of another model:
      // it is left out of the ledger, so that it reads as not ingested and is embedded again.
      target.mixed = said;
      this.manager.debug("ingest-mixed-model", { root, store: target.store, expected: target.model.model, got: said.model });
      return fresh;
    }
    for (const [file, result, hash] of results) {
      if (!result.id || (!result.stored && !result.unchanged)) continue;
      recorded = true;
      if ((await this.record(root, target.store, file, result.id, hash)) && result.stored) fresh.push(file);
    }
    await this.saveLedger(root, target.store);
    if (!recorded) return fresh;
    target.touched = true;
    const digest = await ledgerDigest(await this.ledger(root, target.store));
    // The index's model: what a new store was built with, or what an ingest the user started stored into one whose model was not recorded.
    const model = said && (!background || target.fresh || !target.active) ? said : !target.active ? target.binary : undefined;
    await this.updateRegistry(root, (reg) => {
      reg.indexes[target.store] = updatedRecord(reg.indexes[target.store], {
        now: new Date().toISOString(),
        pluginVersion: this.pluginVersion || undefined,
        cliVersion: this.cliVersion(),
        ...(model ? { model } : {}),
        digest,
        built: target.fresh && !target.built,
        ...(target.follows ? { follows: target.follows } : {}),
      });
      target.built = true;
      // A bundle whose first index this is has it as its active one.
      if (!(reg.active in reg.indexes)) reg.active = target.store;
    });
    return fresh;
  }

  /**
   * The one rule for the `embedding` block: while `writeEmbeddingReference`
   * is on, every concept the active index holds carries the block that
   * index would write. Writes it on each of `files` (every concept of the
   * bundle when none are named) that the index holds and that lacks it or
   * carries another, once the note is no longer being edited. Nothing is
   * written while the index's model is not recorded. Returns how many notes
   * were given one.
   */
  private async completeBlocks(root: string, files?: TFile[]): Promise<number> {
    if (!this.manager.retrieval(root).values.writeEmbeddingReference) return 0;
    const reg = await this.registry(root);
    const info = recordedModel(reg.indexes[reg.active]);
    if (!info) return 0;
    const ledger = await this.ledger(root, reg.active);
    const all = files ?? this.manager.all().filter((a) => a.root === root && a.isConcept).map((a) => this.app.vault.getAbstractFileByPath(a.path)).filter((f): f is TFile => f instanceof TFile);
    let written = 0;
    for (const file of all) {
      const fm = this.manager.get(file.path)?.frontmatter;
      const id = fm?.id;
      if (typeof id !== "string" || !ledger[ledgerKey(id)]) continue;
      const block = embeddingReference(info, id);
      if (embeddingBlockState(fm?.embedding, block) === "match") continue;
      if (await this.manager.recordEmbedding(file, block)) written++;
    }
    return written;
  }

  /**
   * Ingest every new or changed concept of a bundle, then check the rest (a
   * store can have lost what the ledger says it holds). Each batch is recorded
   * when it ends, so that what an interrupted ingest did is not done again. A
   * background run never writes to a note. One ingest of a bundle at a time:
   * another waits for it.
   */
  async ingestBundle(root: string, progress?: (done: number, total: number) => void, opts: { background?: boolean } = {}): Promise<BundleIngest> {
    const before = this.bundles.get(root) ?? Promise.resolve();
    const run = before.catch(() => undefined).then(() => this.ingestAll(root, progress, !!opts.background));
    this.bundles.set(root, run);
    try {
      return await run;
    } finally {
      if (this.bundles.get(root) === run) this.bundles.delete(root);
    }
  }

  private async ingestAll(root: string, progress: ((done: number, total: number) => void) | undefined, background: boolean): Promise<BundleIngest> {
    const now = Date.now();
    const p: IngestProgress & { child?: Child } = { root, background, phase: "waiting", todo: 0, done: 0, total: 0, seen: 0, stored: 0, failed: 0, since: now, started: now, stopping: false };
    // Before anything is awaited: whoever asked for it sees at once that it has begun.
    this.running.set(root, p);
    this.moved();
    const out: BundleIngest = { stored: 0, unchanged: 0, failed: [], store: DEFAULT_STORE, active: true };
    let target: Target | undefined;
    try {
      const found = await this.prepare(root, () => this.ingestTarget(root, { background, single: false }));
      if ("title" in found) {
        out.problem = found;
        return out;
      }
      target = found;
      Object.assign(out, { store: target.store, active: target.active });
      const files = this.manager.all().filter((a) => a.root === root && a.isConcept).map((a) => this.app.vault.getAbstractFileByPath(a.path)).filter((f): f is TFile => f instanceof TFile);
      const states = new Map((await this.coverage(root, target.store)).rows.map((r) => [this.manager.toVaultPath(root, r.path), r.state]));
      const todo = files.filter((f) => states.get(f.path) !== "current");
      const rest = files.filter((f) => states.get(f.path) === "current");
      Object.assign(p, { todo: todo.length, total: files.length });
      let fresh: TFile[] = [];
      for (const [phase, list, size] of [["ingesting", todo, BATCH], ["checking", rest, CHECK_BATCH]] as const) {
        for (let i = 0; i < list.length && !p.stopping; i += size) {
          // Each batch runs the binary anew: one replaced since the store was chosen may embed with another model.
          if ((await this.checkVersion()) === undefined && this.binKey() !== target.binKey) {
            out.problem = { title: "mif-cli was replaced during the ingest", detail: `What was stored in ${target.store} so far stays. Ingest again to go on with the mif-cli now installed.` };
            return out;
          }
          const ok = await this.ingestBatch(root, target, list.slice(i, i + size), phase, p, out, background, fresh, progress);
          if (target.mixed) {
            out.problem = this.mixedProblem(target);
            return out;
          }
          if (!ok) {
            if (!p.stopping) return out;
            break;
          }
        }
      }
      // A handful of new notes is someone writing; a whole bundle is a first ingest, not news.
      if (fresh.length > 3 || !target.active) fresh = [];
      for (const file of fresh) await this.warnIfDuplicate(file);
      if (p.stopping) out.stopped = true;
      return out;
    } finally {
      if (target?.touched) await this.afterBundle(root, target, out, background);
      this.running.delete(root);
      this.moved();
      this.changed();
    }
  }

  /** When a bundle's ingest ends: count what the store holds now, and complete the notes' embedding blocks if the user started it. */
  private async afterBundle(root: string, target: Target, out: BundleIngest, background: boolean): Promise<void> {
    try {
      if (out.stored > 0 || !background) {
        const stats = await this.stats(root, target.store);
        if (stats) await this.updateRegistry(root, (reg) => void (reg.indexes[target.store] = updatedRecord(reg.indexes[target.store], { stats })));
      }
      if (!background && target.active) out.blocks = await this.completeBlocks(root);
    } catch (err) {
      this.manager.debug("after-ingest-error", { root, message: (err as Error).message });
    }
  }

  /** Ingest some notes in one run of the CLI, following it note by note. False when it did not run to its end. */
  private async ingestBatch(root: string, target: Target, batch: TFile[], phase: "ingesting" | "checking", p: IngestProgress & { child?: Child }, out: BundleIngest, background: boolean, fresh: TFile[], report?: (done: number, total: number) => void): Promise<boolean> {
    const paths = batch.map((f) => this.abs(f.path));
    const hashes = batch.map((f) => this.hashOf(f));
    const base = { done: p.done, seen: p.seen };
    const finished = new Set<number>();
    const follow = () => {
      p.seen = base.seen + finished.size;
      if (phase === "ingesting") p.done = base.done + finished.size;
      const next = batch.findIndex((_, n) => !finished.has(n));
      if (next === -1) delete p.current;
      else p.current = batch[next]!.path;
      p.since = Date.now();
      report?.(p.seen, p.total);
      this.moved();
    };
    p.phase = "waiting";
    this.moved();
    const r = await this.run(["ingest", ...paths, "--db-path", this.abs(this.dbPath(root, target.store)), "--changed-only"], {
      started: (child) => {
        p.child = child;
        p.phase = phase;
        // Asked to stop while it waited for its turn.
        if (p.stopping) child.kill?.();
        follow();
      },
      line: (text) => {
        const n = paths.findIndex((path) => text.startsWith(`${path}: `));
        if (n === -1 || finished.has(n)) return;
        finished.add(n);
        follow();
      },
    });
    delete p.child;
    const results = parseIngestBatch(r.stdout, r.stderr, paths);
    const cut = r.code === -1;
    // With one file a refusal is the file's own problem document, not a stderr line.
    const whole = r.code !== 0 && results.size === 0 ? this.fail(r) : undefined;
    const done: Array<[TFile, IngestResult, string | undefined]> = [];
    batch.forEach((file, n) => {
      const res = results.get(paths[n]!) ?? (p.stopping && cut ? undefined : (whole ?? { title: "No result from mif-cli" }));
      // Stopped before it was reached: it has not failed.
      if (!res) return;
      finished.add(n);
      if ("checks" in res) {
        if (res.stored) {
          out.stored++;
          p.stored++;
        } else if (res.unchanged) out.unchanged++;
        else out.failed.push({ path: file.path, problem: { title: "Not stored" } });
        done.push([file, res, hashes[n]]);
        this.refuse(root, file.path, undefined);
      } else {
        out.failed.push({ path: file.path, problem: res });
        if (!cut) this.refuse(root, file.path, res);
      }
    });
    p.failed = out.failed.length;
    fresh.push(...(await this.recordAll(root, target, done, background)));
    follow();
    return !cut;
  }

  /**
   * Bring every existing store up to date with its bundle: what was added
   * or changed while the plugin was not running, or by another tool. Never
   * starts a store and never writes a note. With `wanted`, only the bundles
   * it accepts.
   */
  async reconcile(wanted?: (root: string) => boolean): Promise<void> {
    if (this.unavailable() || (await this.checkVersion())) return;
    for (const root of this.manager.bundleRoots()) {
      if (wanted && !wanted(root)) continue;
      if (!(await this.hasStore(root))) continue;
      const r = await this.ingestBundle(root, undefined, { background: true });
      this.manager.debug("reconcile", { root, stored: r.stored, unchanged: r.unchanged, failed: r.failed.length, ...(r.problem ? { problem: r.problem.title } : {}) });
    }
  }

  /**
   * Ingest a concept a few seconds after its last change, into a store that
   * already exists (a first ingest downloads the model, so it stays a
   * command). The store is updated and the note is left alone. Requests for
   * one note collapse: a new one restarts the wait, and while an ingest of
   * the note is queued or running no second one starts.
   */
  scheduleIngest(file: TFile, delay = 5000): void {
    if (this.unavailable()) return;
    // Shown in the status bar once it is certain to be more than a passing one.
    this.moved();
    window.clearTimeout(this.timers.get(file.path));
    this.timers.set(file.path, window.setTimeout(() => {
      this.timers.delete(file.path);
      void this.backgroundIngest(file, delay);
    }, delay));
  }

  private async backgroundIngest(file: TFile, delay: number): Promise<void> {
    const root = this.manager.rootFor(file.path);
    const a = this.manager.get(file.path);
    if (root === null || !a?.isConcept || !a.frontmatter || typeof a.frontmatter.id !== "string") return;
    // The running ingest checks for later changes when it ends, and asks again itself.
    if (this.ingesting.has(file.path)) return;
    this.ingesting.add(file.path);
    let started: string | undefined;
    let done = false;
    try {
      if (!(await this.hasStore(root))) return;
      // mif-cli reads the file on disk: wait until an open editor has saved what it holds.
      if (await this.manager.hasUnsavedText(file)) {
        this.scheduleIngest(file, delay);
        return;
      }
      started = this.hashOf(file);
      // The active index's ledger: when the ingest goes to another index, mif-cli itself skips what that one holds.
      const entry = (await this.ledger(root))[ledgerKey(a.frontmatter.id)];
      if (entry?.hash === started) return;
      const r = await this.ingest(file, { background: true });
      done = "checks" in r;
      this.manager.debug("background-ingest", { path: file.path, result: "checks" in r ? (r.stored ? "stored" : "unchanged") : r.title });
    } finally {
      this.ingesting.delete(file.path);
      this.moved();
    }
    // Edited while mif-cli ran: the store holds the earlier text, so go again.
    if (done && started !== undefined && this.hashOf(file) !== started) this.scheduleIngest(file, delay);
  }

  /** Stop pending background ingests (the plugin is unloading). */
  dispose(): void {
    for (const t of this.timers.values()) window.clearTimeout(t);
    this.timers.clear();
    this.listeners.clear();
  }

  // --- store ----------------------------------------------------------------------

  /** The store must exist: searching a missing one makes the CLI create an empty file. The active index unless one is named. */
  async hasStore(root: string, store?: string): Promise<boolean> {
    return this.app.vault.adapter.exists(this.dbPath(root, store ?? (await this.registry(root)).active));
  }

  async stats(root: string, store?: string): Promise<StoreStats | undefined> {
    const name = store ?? (await this.registry(root)).active;
    if (!(await this.hasStore(root, name))) return { count: 0 };
    const r = await this.run(["corpus-stats", "--db-path", this.abs(this.dbPath(root, name))]);
    return r.code === 0 ? parseStats(r.stdout) : undefined;
  }

  private pruneArgs(root: string, store: string): string[] {
    // Excluded folders are never ingested, so a copy of a note there does not keep its document.
    const ignore = this.settings().excludedFolders.flatMap((f) => {
      const inside = root === "" ? f : f.startsWith(`${root}/`) ? f.slice(root.length + 1) : undefined;
      return inside ? ["--ignore", inside.includes("/") ? `${inside}/**` : inside] : [];
    });
    return ["prune", "--root", this.abs(root), "--db-path", this.abs(this.dbPath(root, store)), ...ignore];
  }

  /** Ids the active index holds that no note of the bundle carries; nothing is removed. */
  async prunable(root: string): Promise<string[] | Problem> {
    const store = (await this.registry(root)).active;
    if (!(await this.hasStore(root, store))) return [];
    const r = await this.run([...this.pruneArgs(root, store), "--dry-run"]);
    return r.code === 0 ? parsePrune(r.stdout) : this.fail(r);
  }

  /** Remove from the active index every document whose note is gone; returns the ids removed. */
  async prune(root: string): Promise<string[] | Problem> {
    const store = (await this.registry(root)).active;
    if (!(await this.hasStore(root, store))) return [];
    const r = await this.run(this.pruneArgs(root, store));
    if (r.code !== 0) return this.fail(r);
    const removed = parsePrune(r.stdout);
    const ledger = await this.ledger(root, store);
    for (const id of removed) delete ledger[ledgerKey(id)];
    await this.saveLedger(root, store);
    const digest = await ledgerDigest(ledger);
    await this.updateRegistry(root, (reg) => void (reg.indexes[store] = updatedRecord(reg.indexes[store], { now: new Date().toISOString(), pluginVersion: this.pluginVersion || undefined, cliVersion: this.cliVersion(), digest })));
    this.changed();
    return removed;
  }

  /** Store statistics, what could be pruned, ledger coverage, and the index record, for the bundle report. */
  async status(root: string): Promise<StoreStatus> {
    const prunable = await this.prunable(root);
    return { stats: await this.stats(root), prunable: Array.isArray(prunable) ? prunable : [], coverage: await this.coverage(root), index: await this.indexStatus(root) };
  }

  // --- indexes --------------------------------------------------------------------

  /** How the bundle's concepts that the active index holds carry their `embedding` block. */
  private async blockCounts(root: string, reg: IndexRegistry): Promise<IndexStatus["blocks"]> {
    const info = recordedModel(reg.indexes[reg.active]);
    const ledger = await this.ledger(root, reg.active);
    const out = { held: 0, match: 0, missing: 0, differs: 0, unjudged: 0, writes: this.manager.retrieval(root).values.writeEmbeddingReference, carried: 0 };
    // From each note as it was last read: the bundle's index is rebuilt less often than notes are written.
    for (const a of this.manager.all()) {
      if (a.root !== root || !a.isConcept || !a.frontmatter) continue;
      const id = a.frontmatter.id;
      const block = a.frontmatter.embedding;
      if (block !== undefined && block !== null) out.carried++;
      if (typeof id !== "string" || !ledger[ledgerKey(id)]) continue;
      out.held++;
      if (block === undefined || block === null) out.missing++;
      else if (!info) out.unjudged++;
      else out[embeddingBlockState(block, embeddingReference(info, id)) === "match" ? "match" : "differs"]++;
    }
    return out;
  }

  /**
   * What is recorded about a bundle's indexes, and what to do about what
   * is not as it should be. Reads only: the registry is not written, and
   * mif-cli is not asked for its model (that is known here once an ingest,
   * a search that needed it, or a verification has found it out).
   */
  async indexStatus(root: string): Promise<IndexStatus> {
    const reg = await this.registry(root);
    const adapter = this.app.vault.adapter;
    const indexes: IndexLine[] = [];
    for (const store of Object.keys(reg.indexes).sort((a, b) => (a === reg.active ? -1 : b === reg.active ? 1 : a.localeCompare(b)))) {
      indexes.push({ store, active: store === reg.active, exists: await adapter.exists(this.dbPath(root, store)), record: reg.indexes[store]!, entries: Object.keys(await this.ledger(root, store)).length });
    }
    const binary = await this.binaryModel(root, false);
    const expected = this.manager.retrieval(root).values.embeddingModel;
    const active = indexes.find((i) => i.active);
    const recorded = recordedModel(active?.record);
    const refusal = active?.exists ? modelMismatch({ store: reg.active, recorded, binary, expected }) : undefined;
    const blocks = await this.blockCounts(root, reg);
    const notes: string[] = [];
    if (reg.unreadable) notes.push(`${this.indexPath(root)} could not be read as an index registry. It is left as it is, and nothing is recorded until it is fixed or deleted.`);
    if (active?.exists && !recorded) {
      notes.push(`The embedding model of ${reg.active} is not recorded, so nothing checks that a search uses the same one. It is recorded by “Ingest this note into the vector store” on any note, or by “Record the current model as this index's model” if this mif-cli built the index.`);
    }
    if (refusal) notes.push(`Search is refused. ${refusal.detail}`);
    const other = binary ? indexes.find((i) => !i.active && i.exists && recordedModel(i.record) && sameModel(recordedModel(i.record)!, binary)) : undefined;
    if (other && recorded && binary && !sameModel(recorded, binary)) notes.push(`${other.store} is an index for the model this mif-cli uses. “Switch the active index” makes it the one that is searched.`);
    if (blocks.writes && recorded && blocks.missing + blocks.differs > 0) {
      notes.push(`${blocks.missing + blocks.differs} concept${blocks.missing + blocks.differs === 1 ? "" : "s"} the active index holds ${blocks.missing + blocks.differs === 1 ? "does" : "do"} not carry its embedding block (a background ingest never writes a note). ${INGEST_BUNDLE} writes it.`);
    }
    if (!blocks.writes && blocks.carried > 0) notes.push(`${blocks.carried} concept${blocks.carried === 1 ? " carries" : "s carry"} an embedding block though they are not written any more. “Remove embedding blocks from notes” takes them out.`);
    return { file: this.indexPath(root), recorded: reg.recorded, unreadable: !!reg.unreadable, active: reg.active, indexes, ...(binary ? { binary } : {}), expected, ...(refusal ? { refusal: refusal.detail } : {}), blocks, notes };
  }

  /**
   * Check an index against its bundle and against what it was before:
   * model and versions as recorded, documents and passages as mif-cli
   * counts them now, the bundle's concepts against the ledger, and the
   * ledger's digest against the previous one. The counts and the digest
   * are written to the registry. The active index unless one is named.
   */
  async verify(root: string, index?: string): Promise<IndexVerification | Problem> {
    const reg = await this.registry(root);
    const store = index ?? reg.active;
    if (!(store in reg.indexes) || !(await this.hasStore(root, store))) return { title: "Nothing ingested yet", detail: `${store} is not an index of this bundle, or its store file is missing. Run ${INGEST_BUNDLE} first.` };
    const binary = await this.binaryModel(root, true, true);
    const stats = await this.stats(root, store);
    const cov = await this.coverage(root, store);
    const ledger = await this.ledger(root, store);
    const digest = await ledgerDigest(ledger);
    let record: IndexRecord = reg.indexes[store]!;
    await this.updateRegistry(root, (now) => {
      record = now.indexes[store] = updatedRecord(now.indexes[store] ?? {}, { digest, ...(stats ? { stats } : {}) });
    });
    const recorded = recordedModel(record);
    const count = (state: string) => cov.rows.filter((r) => r.state === state).length;
    const refusal = modelMismatch({ store, recorded, binary, expected: store === reg.active ? this.manager.retrieval(root).values.embeddingModel : "" });
    this.changed();
    return {
      store,
      active: store === reg.active,
      ...(recorded ? { model: recorded } : {}),
      ...(binary ? { binary } : {}),
      ...(record.pluginVersion ? { pluginVersion: record.pluginVersion } : {}),
      ...(record.cliVersion ? { cliVersion: record.cliVersion } : {}),
      ...(record.builtAt ? { builtAt: record.builtAt } : {}),
      ...(stats ? { documents: stats.count, ...(stats.passages === undefined ? {} : { passages: stats.passages }) } : {}),
      concepts: cov.rows.length,
      ledger: Object.keys(ledger).length,
      current: count("current"),
      changed: count("changed"),
      never: count("never"),
      orphans: cov.orphans.length,
      digest,
      ...(record.previous ? { previous: record.previous, ...(record.previous.digest ? { digestMatches: record.previous.digest === digest } : {}) } : {}),
      ...(refusal ? { refusal: refusal.detail } : {}),
    };
  }

  /**
   * Whether the bundle can be given an index for the model the mif-cli in
   * use embeds with, beside its active one: the store it would be, or why
   * there is nothing to build.
   */
  async buildable(root: string): Promise<{ store: string; exists: boolean; binary: EmbeddingInfo; from: string } | Problem> {
    const reg = await this.registry(root);
    const recorded = recordedModel(reg.indexes[reg.active]);
    const expected = this.manager.retrieval(root).values.embeddingModel;
    if (!(await this.hasStore(root, reg.active))) return { title: "Nothing ingested yet", detail: `This bundle has no index. ${INGEST_BUNDLE} builds its first one.` };
    if (!recorded && !expected) {
      return { title: "The active index's model is not recorded", detail: `Nothing says ${reg.active} was built with another model than this mif-cli uses. If this mif-cli built it, run “Record the current model as this index's model”. If another model did, name that model as the expected embedding model in the settings, and run this again.` };
    }
    const binary = await this.binaryModel(root, true, true);
    if (!binary) return { title: "The embedding model of mif-cli could not be found out", detail: this.probeFailure ?? "It could not be asked." };
    if (recorded ? sameModel(recorded, binary) : binary.model === expected) return { title: "The active index is already for the current model", detail: `${reg.active} and this mif-cli both use ${modelText(binary)}. ${INGEST_BUNDLE} brings it up to date.` };
    const store = storeNameFor(binary, reg);
    return { store, exists: await this.hasStore(root, store), binary, from: recorded ? modelText(recorded) : expected };
  }

  /**
   * Record, as the model of an active index that names none, the model the
   * mif-cli in use embeds with. For a store this mif-cli built before the
   * plugin kept a registry: the plugin cannot see that for itself.
   */
  async recordCurrentModel(root: string): Promise<{ store: string; model: EmbeddingInfo } | Problem> {
    const reg = await this.registry(root);
    const store = reg.active;
    if (!(await this.hasStore(root, store))) return { title: "Nothing ingested yet", detail: `Run ${INGEST_BUNDLE} first.` };
    if (reg.unreadable) return { title: "The index registry could not be read", detail: `${this.indexPath(root)} is left as it is. Fix or delete it first.` };
    const recorded = recordedModel(reg.indexes[store]);
    if (recorded) return { title: "The model is already recorded", detail: `${store} was built with ${modelText(recorded)}.` };
    const binary = await this.binaryModel(root, true, true);
    if (!binary) return { title: "The embedding model of mif-cli could not be found out", detail: this.probeFailure ?? "It could not be asked." };
    const expected = this.manager.retrieval(root).values.embeddingModel;
    if (expected && binary.model !== expected) {
      return { title: "The settings expect another embedding model", detail: `This mif-cli embeds with ${modelText(binary)}, and the settings expect ${expected}. Change the expected embedding model, or use the mif-cli that matches, before recording.` };
    }
    await this.updateRegistry(root, (now) => void (now.indexes[store] = updatedRecord(now.indexes[store] ?? {}, { model: binary })));
    this.changed();
    return { store, model: binary };
  }

  /**
   * Make another index of the bundle the active one. When the mif-cli in
   * use cannot query it (its model is known to differ), nothing changes
   * and `confirm` says what switching would mean; pass `force` to switch
   * all the same.
   */
  async switchIndex(root: string, store: string, force = false): Promise<{ active: string } | { confirm: string } | Problem> {
    const reg = await this.registry(root);
    if (reg.unreadable) return { title: "The index registry could not be read", detail: `${this.indexPath(root)} is left as it is. Fix or delete it first.` };
    if (!(store in reg.indexes) || !(await this.hasStore(root, store))) return { title: "No such index", detail: `${store} is not an index of this bundle, or its store file is missing.` };
    if (store === reg.active) return { active: store };
    const refusal = modelMismatch({ store, recorded: recordedModel(reg.indexes[store]), binary: await this.binaryModel(root), expected: this.manager.retrieval(root).values.embeddingModel });
    if (refusal && !force) return { confirm: `${refusal.detail} If you switch now, search and similarity are refused in this bundle until that is so.` };
    await this.updateRegistry(root, (now) => {
      if (store in now.indexes) now.active = store;
    });
    this.changed();
    return { active: store };
  }

  /** Delete an index that is not the active one: its store file, its ledger, and its registry entry. */
  async removeIndex(root: string, store: string): Promise<{ removed: string[] } | Problem> {
    const reg = await this.registry(root);
    if (reg.unreadable) return { title: "The index registry could not be read", detail: `${this.indexPath(root)} is left as it is. Fix or delete it first.` };
    if (!validStoreName(store) || !(store in reg.indexes)) return { title: "No such index", detail: `${store} is not an index of this bundle.` };
    if (store === reg.active) return { title: "The active index is not removed", detail: `${store} is the index that is searched. Switch to another one first.` };
    const adapter = this.app.vault.adapter as { exists: (p: string) => Promise<boolean>; remove?: (p: string) => Promise<void> };
    if (typeof adapter.remove !== "function") return { title: "Files cannot be deleted here" };
    // An ingest of the bundle may be writing to this very store, and records what it stored when each batch ends.
    if (this.running.has(root)) return { title: "An ingest of this bundle is running", detail: `${store} is left as it is. Wait for the ingest to end, or stop it, and remove the index then.` };
    const removed: string[] = [];
    // No mif-cli command may be using the store while its file goes.
    await (this.queues.get(this.abs(this.dbPath(root, store))) ?? Promise.resolve());
    for (const path of [this.dbPath(root, store), `${this.dbPath(root, store)}-wal`, `${this.dbPath(root, store)}-shm`, `${this.dbPath(root, store)}-journal`, this.ledgerPath(root, store)]) {
      if (!(await adapter.exists(path))) continue;
      await adapter.remove(path);
      removed.push(path);
    }
    this.ledgers.delete(this.ledgerPath(root, store));
    await this.updateRegistry(root, (now) => {
      if (now.active !== store) delete now.indexes[store];
    });
    this.changed();
    return { removed };
  }

  // --- search ---------------------------------------------------------------------

  async search(root: string, query: string, options: SearchOptions | number = {}): Promise<Hit[] | Problem> {
    const o = typeof options === "number" ? { limit: options } : options;
    // Every retrieval setting the search honours is read from here, so one given for this search alone takes effect.
    const settings = this.manager.retrievalWith(root, o.retrieval).values;
    const begun = await this.prepare(root, async () => {
      const found = await this.queryStore(root, o.index, settings);
      if ("title" in found) return found;
      const args = ["search", query, "--db-path", this.abs(this.dbPath(root, found.store)), "--limit", String(o.limit ?? 10)];
      if (o.semantic) args.push("--mode", "semantic");
      if (o.entityType) args.push("--entity-type", o.entityType);
      const folder = o.folder === undefined ? undefined : this.manager.toBundlePath(root, o.folder).replace(/^\/+|\/+$/g, "");
      if (folder) args.push("--source-prefix", `${folder}/`);
      return this.queued(args);
    });
    if ("title" in begun) return begun;
    const r = await begun.run;
    if (r.code !== 0) return this.fail(r);
    const matches = parseMatches(r.stdout);
    if (!matches) return { title: "Unexpected mif-cli output", detail: r.stdout.slice(0, 200) };
    return this.resolve(root, matches);
  }

  /**
   * The search users and MCP clients get: the store's ranked list (`search`),
   * with what the bundle's settings add to it. With `keywordFusion` on, the
   * plugin's keyword ranking of the bundle's concepts for the same query and
   * filters is fused with the store's list by reciprocal rank fusion, and the
   * best `limit` are returned; a concept only the keyword side found has no
   * cosine and is marked. A search asked to rank by meaning alone
   * (`semantic`) is never fused: it is what a duplicate check compares
   * cosines in. With `contextLines` on, each hit carries its concept's
   * context line. With both off this is `search`, unchanged.
   */
  async ranked(root: string, query: string, options: SearchOptions = {}): Promise<Hit[] | Problem> {
    const hits = await this.search(root, query, options);
    if (!Array.isArray(hits)) return hits;
    const settings = this.manager.retrievalWith(root, options.retrieval).values;
    const fusing = settings.keywordFusion && !options.semantic;
    if (!fusing && !settings.contextLines) return hits;
    const fused = fusing ? this.fuse(root, query, hits, options, settings.contextLines) : hits;
    return settings.contextLines ? this.withContext(fused) : fused;
  }

  private withContext(hits: Hit[]): Hit[] {
    return hits.map((h) => {
      const context = h.path ? this.manager.contextLine(h.path) : undefined;
      return context ? { ...h, context } : h;
    });
  }

  private fuse(root: string, query: string, hits: Hit[], o: SearchOptions, withContext: boolean): Hit[] {
    const limit = o.limit ?? 10;
    const found = this.manager.keywordSearch(root, query, { limit, withContext, ...(o.entityType ? { entityType: o.entityType } : {}), ...(o.folder !== undefined ? { folder: o.folder } : {}) });
    const key = (id: string) => idFromUrn(id).toLowerCase();
    const fromStore = new Map<string, Hit>();
    for (const h of hits) if (!fromStore.has(key(h.id))) fromStore.set(key(h.id), h);
    const fromKeywords = new Map(found.map((k) => [key(k.id), k]));
    return fuseRanks([hits.map((h) => key(h.id)), found.map((k) => key(k.id))])
      .slice(0, limit)
      .map((f): Hit => {
        const keywordRank = f.ranks[1];
        const own = fromStore.get(f.key);
        if (own) return { ...own, fused: f.score, ...(keywordRank !== undefined ? { keywordRank } : {}) };
        const k = fromKeywords.get(f.key)!;
        const text = k.passage?.text ?? k.fallback;
        return {
          score: f.score,
          id: k.id,
          path: k.path,
          ...(k.title ? { title: k.title } : {}),
          ...(k.entityType ? { entityType: k.entityType } : {}),
          ...(k.conceptType ? { conceptType: k.conceptType } : {}),
          ...(k.passage?.heading ? { heading: k.passage.heading } : {}),
          ...(text ? { text } : {}),
          ...(k.passage ? { startLine: k.passage.startLine } : {}),
          fused: f.score,
          keywordRank: keywordRank!,
          keywordOnly: true,
        };
      });
  }

  /** The store's nearest neighbours of a note (`similar`), each with its context line when the bundle's `contextLines` setting is on. */
  async similarRanked(file: TFile, limit = 10, index?: string, retrieval?: RetrievalOverrides): Promise<Hit[] | Problem> {
    const hits = await this.similar(file, limit, index);
    if (!Array.isArray(hits)) return hits;
    return this.manager.retrievalWith(this.manager.rootFor(file.path), retrieval).values.contextLines ? this.withContext(hits) : hits;
  }

  async similar(file: TFile, limit = 10, index?: string): Promise<Hit[] | Problem> {
    const root = this.manager.rootFor(file.path);
    const id = this.manager.get(file.path)?.frontmatter?.id;
    if (root === null || typeof id !== "string") return { title: "Not a MIF concept" };
    const begun = await this.prepare(root, async () => {
      const found = await this.queryStore(root, index);
      if ("title" in found) return found.title === "Nothing ingested yet" ? { title: found.title, detail: "Ingest this note or its bundle first." } : found;
      return this.queued(["find-similar", `urn:mif:${id}`, "--db-path", this.abs(this.dbPath(root, found.store)), "--limit", String(limit)]);
    });
    if ("title" in begun) return begun;
    const r = await begun.run;
    if (r.code !== 0) return this.fail(r);
    // find-similar ranks by cosine similarity, so its score is one.
    return this.resolve(root, parseScored(r.stdout).map((m) => ({ ...m, cosine: m.score })));
  }

  /**
   * A search for what holds at an instant: current concepts, each carrying the matches of the versions it
   * replaced; expired concepts with nothing current replacing them, and concepts not yet valid, are left
   * out and counted. The store is asked for more than `limit`, since folding and leaving out shorten the list.
   */
  async searchCurrent(root: string, query: string, options: SearchOptions & ValidityOptions = {}): Promise<CurrentHits | Problem> {
    const { includeExpired, at, limit, ...rest } = options;
    return this.current(limit ?? 10, { includeExpired, at }, (n) => this.ranked(root, query, { ...rest, limit: n }), undefined, rest.retrieval);
  }

  /** The concepts nearest to a note that hold at an instant, folded as in `searchCurrent`; the note's own earlier versions are left out. */
  async similarCurrent(file: TFile, options: ValidityOptions & { limit?: number; index?: string; retrieval?: RetrievalOverrides } = {}): Promise<CurrentHits | Problem> {
    // The note itself is the store's nearest match, so one more is asked for.
    return this.current(options.limit ?? 10, options, async (n) => {
      const hits = await this.similarRanked(file, n + 1, options.index, options.retrieval);
      return Array.isArray(hits) ? hits.filter((h) => h.path !== file.path) : hits;
    }, file.path, options.retrieval);
  }

  private async current(limit: number, o: ValidityOptions, fetch: (n: number) => Promise<Hit[] | Problem>, anchor?: string, retrieval?: RetrievalOverrides): Promise<CurrentHits | Problem> {
    const at = o.at ?? new Date();
    const source = this.manager.validitySource(at);
    const filled = await fillPage<Hit, Problem>(
      limit + 1,
      async (n) => {
        const hits = await fetch(n);
        return Array.isArray(hits) ? { hits: hits.map((hit) => ({ ...(hit.path ? { path: hit.path } : {}), hit })), exhausted: hits.length < n } : hits;
      },
      (hits) => foldHits(hits, source, { includeExpired: o.includeExpired, ...(anchor ? { anchor } : {}) }),
    );
    if ("title" in filled) return filled;
    const rows: CurrentRow[] = filled.rows.slice(0, limit);
    // After ranking and folding: the neighbours of the first results, where the bundle's setting asks for them.
    const related = this.manager.expand(rows.map((r) => r.path), at, { ...(retrieval ? { overrides: retrieval } : {}) });
    return { ...filled, rows: related ? rows.map((r, i) => (related[i]!.length ? { ...r, related: related[i]! } : r)) : rows, more: filled.rows.length > limit };
  }

  /** A concept's title and validity at an instant, for a line of a result. */
  describe(path: string, at = new Date()): { title: string; validity: string } {
    const title = this.manager.get(path)?.frontmatter?.title;
    const v = this.manager.validityOf(path, at);
    return { title: typeof title === "string" && title ? title : path.split("/").pop()!.replace(/\.md$/, ""), validity: v ? validityText(v) : "" };
  }

  private resolve(root: string, hits: Match[]): Hit[] {
    const index = this.manager.bundleInfo(root)?.index;
    return hits.map((h) => {
      const bundlePath = index?.byId.get(idFromUrn(h.id).toLowerCase());
      const concept = bundlePath ? index!.concepts.get(bundlePath) : undefined;
      const title = concept && typeof concept.frontmatter.title === "string" ? concept.frontmatter.title : h.title;
      return { ...h, ...(bundlePath ? { path: this.manager.toVaultPath(root, bundlePath) } : {}), ...(title ? { title } : {}) };
    });
  }

  /** Existing concepts whose best passage is at least as close to `text` as the duplicate threshold. */
  async duplicatesOf(root: string, text: string): Promise<Hit[]> {
    if (this.unavailable() || !text.trim() || !(await this.hasStore(root))) return [];
    const hits = await this.search(root, text, { limit: 5, semantic: true });
    const floor = this.manager.similarity(root).duplicate;
    return Array.isArray(hits) ? hits.filter((h) => (h.cosine ?? 0) >= floor) : [];
  }

  /** After a concept's first ingest, say so when an existing concept is very similar. */
  private async warnIfDuplicate(file: TFile): Promise<void> {
    const hits = await this.similar(file, 3);
    if (!Array.isArray(hits)) return;
    const floor = this.manager.similarity(this.manager.rootFor(file.path)).duplicate;
    const close = hits.filter((h) => (h.cosine ?? 0) >= floor);
    if (!close.length) return;
    new Notice(`MIF: ${file.basename} may duplicate ${close.map((h) => `${h.title ?? h.path ?? h.id} (${(h.cosine ?? 0).toFixed(2)})`).join(", ")}.`, 12_000);
  }

  /**
   * Compare every ingested concept of a bundle with every other (one
   * `find-similar` per concept) and report pairs that look related but are
   * not, and related pairs that look unalike.
   */
  async gaps(root: string, progress?: (done: number, total: number) => void): Promise<GapReport | Problem> {
    const index = this.manager.bundleInfo(root)?.index;
    if (!index) return { title: "Not a MIF bundle" };
    const found = await this.queryStore(root);
    if ("title" in found) return found;
    const stats = await this.stats(root, found.store);
    if (!stats) return { title: "mif-cli could not read the vector store" };
    const idOf = new Map<string, string>();
    for (const [id, path] of index.byId) idOf.set(path, id);
    const similar = new Map<string, Map<string, number>>();
    const ids = [...index.concepts.values()].map((c) => c.frontmatter.id).filter((id): id is string => typeof id === "string");
    for (let i = 0; i < ids.length; i++) {
      const r = await this.run(["find-similar", `urn:mif:${ids[i]}`, "--db-path", this.abs(this.dbPath(root, found.store)), "--limit", String(Math.max(stats.count, 1))]);
      // A concept that was never ingested has no row; that is the coverage view's business.
      if (r.code === 0) similar.set(ids[i]!.toLowerCase(), new Map(parseScored(r.stdout).map((m) => [idFromUrn(m.id).toLowerCase(), m.score])));
      else if (r.code === -1) return this.fail(r);
      progress?.(i + 1, ids.length);
    }
    const related = new Set<string>();
    for (const [from, edges] of index.outgoing) {
      const a = idOf.get(from);
      for (const e of edges) {
        const b = e.resolved ? idOf.get(e.resolved) : undefined;
        if (a && b && a !== b) related.add(pairKey(a, b));
      }
    }
    const s = this.manager.similarity(root);
    const { unlinked, mislinks } = relationshipGaps(similar, related, s.similar, s.mislink);
    const place = (p: GapPair) => {
      const a = index.byId.get(p.a);
      const b = index.byId.get(p.b);
      return { ...p, ...(a ? { aPath: this.manager.toVaultPath(root, a) } : {}), ...(b ? { bPath: this.manager.toVaultPath(root, b) } : {}) };
    };
    // A pair with one side outside the bundle cannot be linked from here.
    return { unlinked: unlinked.map(place).filter((p) => p.aPath && p.bPath), mislinks: mislinks.map(place), compared: similar.size };
  }
}

export const problemText = (p: Problem | undefined) => (p ? `${p.title}${p.detail ? `: ${p.detail}` : ""}` : undefined);

/** Open a hit's note at the passage that matched. */
export async function openHit(app: App, hit: Hit): Promise<void> {
  const f = hit.path ? app.vault.getAbstractFileByPath(hit.path) : null;
  if (!(f instanceof TFile)) return;
  const line = passageLine(await app.vault.cachedRead(f), hit.heading, hit.startLine);
  const leaf = app.workspace.getLeaf(false);
  await leaf.openFile(f, line === undefined ? undefined : { eState: { line } });
  if (line !== undefined && leaf.view instanceof MarkdownView) {
    const editor = leaf.view.editor;
    editor.setCursor({ line, ch: 0 });
    editor.scrollIntoView({ from: { line, ch: 0 }, to: { line, ch: 0 } }, true);
  }
}

/** What the search dialog can filter by, from the bundle's own concepts. */
export interface SearchFilters {
  entityTypes: string[];
  folders: string[];
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const STANDING_TEXT: Record<Exclude<Standing, "current">, string> = { superseded: "superseded", expired: "expired", "not-yet-valid": "not yet valid" };

/**
 * Search box with filters and ranked results (also used for "find similar").
 * It lists what holds now: a match in a superseded concept is a muted note
 * under the concept that replaced it, and expired or not-yet-valid concepts
 * are left out and counted, unless the box to include them is ticked.
 */
export class SearchModal extends Modal {
  private results?: HTMLElement;
  private query = "";
  private entityType = "";
  private folder = "";
  private includeExpired = false;

  /** `initial` gives the dialog a fixed list to show in place of a query box: `load` returns it, with or without history. */
  constructor(app: App, private readonly cli: MifCli, private readonly root: string, private readonly initial?: { title: string; load: (includeExpired: boolean) => Promise<CurrentHits | Problem> }, private readonly filters?: SearchFilters) {
    super(app);
  }

  override onOpen() {
    this.setTitle(this.initial?.title ?? "MIF semantic search");
    if (!this.initial) {
      new Setting(this.contentEl).setName("Query").addText((t) => {
        t.setPlaceholder("What are you looking for?").onChange((v) => (this.query = v));
        t.inputEl.addEventListener("keydown", (e) => {
          if (e.key === "Enter") void this.search();
        });
        clearable(t.inputEl);
        window.setTimeout(() => t.inputEl.focus(), 0);
      }).addButton((b) => b.setButtonText("Search").setCta().onClick(() => void this.search()));
      const f = this.filters;
      if (f && (f.entityTypes.length || f.folders.length)) {
        const row = new Setting(this.contentEl).setName("Only");
        if (f.entityTypes.length) {
          row.addDropdown((d) => {
            d.addOption("", "Any entity type");
            for (const t of f.entityTypes) d.addOption(t, t);
            d.onChange((v) => {
              this.entityType = v;
              void this.search();
            });
          });
        }
        if (f.folders.length) {
          row.addDropdown((d) => {
            d.addOption("", "Any folder");
            for (const p of f.folders) d.addOption(p, p);
            d.onChange((v) => {
              this.folder = v;
              void this.search();
            });
          });
        }
      }
    }
    const label = this.contentEl.createEl("label", { cls: "mif-search-expired" });
    const box = label.createEl("input", { type: "checkbox" });
    label.createSpan({ text: "Include expired, superseded, and not-yet-valid concepts" });
    box.addEventListener("change", () => {
      this.includeExpired = box.checked;
      void this.search();
    });
    this.results = this.contentEl.createDiv({ cls: "mif-search-results" });
    if (this.initial) void this.search();
  }

  private async search() {
    if (!this.results || (!this.initial && !this.query.trim())) return;
    this.results.setText("Searching…");
    const asked = this.includeExpired;
    const found = this.initial
      ? await this.initial.load(asked)
      : await this.cli.searchCurrent(this.root, this.query, { entityType: this.entityType || undefined, folder: this.folder || undefined, includeExpired: asked });
    // A slower answer to an earlier setting of the box is not shown over a later one.
    if (asked === this.includeExpired) this.show(found);
  }

  private link(el: HTMLElement, text: string, hit: Hit) {
    const a = el.createEl("a", { text, href: "#" });
    a.onclick = (e) => {
      e.preventDefault();
      void openHit(this.app, hit);
      this.close();
    };
  }

  private show(found: CurrentHits | Problem) {
    const el = this.results!;
    el.empty();
    if ("title" in found) {
      el.createEl("p", { cls: "mif-error-text", text: problemText(found) });
      return;
    }
    if (!found.rows.length) el.createEl("p", { cls: "mif-muted", text: "No matches." });
    for (const r of found.rows) this.row(el, r);
    const notes = [
      found.folded ? `${plural(found.folded, "match", "matches")} in superseded concepts ${found.folded === 1 ? "is" : "are"} shown under the concept that replaced ${found.folded === 1 ? "it" : "them"}.` : "",
      found.own ? `${plural(found.own, "earlier version")} of this concept also matched.` : "",
      found.excluded ? `${plural(found.excluded, "expired or not-yet-valid concept")} left out.` : "",
      found.more ? "More concepts matched than are shown." : "",
    ].filter(Boolean);
    if (notes.length) el.createEl("p", { cls: "mif-search-note mif-muted", text: notes.join(" ") });
  }

  private row(el: HTMLElement, r: CurrentRow) {
    const h = r.hit;
    const known = r.path === undefined ? undefined : this.cli.describe(r.path);
    const item = el.createDiv({ cls: "mif-search-hit" });
    if (r.standing && r.standing !== "current") item.addClass("mif-search-history");
    const row = item.createDiv({ cls: "mif-rel-row" });
    // Hybrid scores are rank-fusion values with no scale of their own; cosine is the readable one.
    if (h) row.createSpan({ cls: "mif-muted", text: h.keywordOnly ? "keyword match" : (h.cosine ?? h.score).toFixed(2) });
    if (r.path) {
      this.link(row, known?.title ?? h?.title ?? r.path, h ?? { id: "", score: 0, path: r.path });
    } else {
      row.createSpan({ text: h?.title ?? h?.id ?? "" });
      row.createSpan({ cls: "mif-muted", text: " (not in this vault)" });
    }
    if (h?.heading) row.createSpan({ cls: "mif-search-heading", text: `› ${h.heading}` });
    if (h?.entityType) row.createSpan({ cls: "mif-muted", text: ` · ${h.entityType}` });
    if (r.standing && r.standing !== "current") row.createSpan({ cls: "mif-search-standing", text: STANDING_TEXT[r.standing] });
    if (known?.validity) row.createSpan({ cls: "mif-search-validity mif-muted", text: known.validity });
    if (!h) row.createSpan({ cls: "mif-muted", text: "matched through a version it replaced" });
    if (r.replacedBy) {
      const by = item.createDiv({ cls: "mif-search-superseded mif-muted" });
      by.createSpan({ text: "Replaced by " });
      this.link(by, this.cli.describe(r.replacedBy).title, { id: "", score: 0, path: r.replacedBy });
    }
    if (h?.context) item.createDiv({ cls: "mif-search-context mif-muted", text: h.context });
    const text = snippet(h?.text, h?.title);
    if (text) item.createDiv({ cls: "mif-search-snippet mif-muted", text });
    for (const old of r.superseded) {
      const was = this.cli.describe(old.path);
      const note = item.createDiv({ cls: "mif-search-superseded mif-muted" });
      note.createSpan({ text: "Superseded version: " });
      this.link(note, was.title, old.hit);
      const excerpt = supersededExcerpt(old.hit.text, old.hit.title);
      note.createSpan({ text: `${was.validity ? ` (${was.validity})` : ""}${excerpt ? ` — “${excerpt}”` : ""}` });
    }
    if (r.supersededMore) item.createDiv({ cls: "mif-search-superseded mif-muted", text: `and ${plural(r.supersededMore, "earlier superseded version")} that also matched` });
    for (const n of r.related ?? []) {
      const line = item.createDiv({ cls: "mif-search-related mif-muted" });
      line.createSpan({ text: `${n.type} ${n.direction === "outgoing" ? "→" : "←"} ` });
      this.link(line, this.cli.describe(n.path).title, { id: "", score: 0, path: n.path });
      line.createSpan({ text: n.also !== undefined ? ` (result ${n.also})` : n.text ? ` — ${n.text}` : "" });
    }
  }

  override onClose() {
    this.contentEl.empty();
  }
}

/** One index in a few words: its model, what it holds, and when it was built. */
export function indexLineText(i: IndexLine): string {
  const r = i.record;
  return [
    `model ${modelText(recordedModel(r))}`,
    r.documents === undefined ? `${i.entries} in its ledger` : `${r.documents} documents${r.passages === undefined ? "" : `, ${r.passages} passages`}`,
    r.builtAt ? `built ${r.builtAt.slice(0, 10)}` : "",
    i.exists ? "" : "store file missing",
  ].filter(Boolean).join(" · ");
}

/** Choose one of a bundle's indexes. */
export class IndexPicker extends FuzzySuggestModal<IndexLine> {
  constructor(app: App, private readonly lines: IndexLine[], placeholder: string, private readonly onPick: (line: IndexLine) => void) {
    super(app);
    this.setPlaceholder(placeholder);
  }
  override getItems(): IndexLine[] {
    return this.lines;
  }
  override getItemText(line: IndexLine): string {
    return `${line.store} · ${indexLineText(line)}`;
  }
  override onChooseItem(line: IndexLine): void {
    this.onPick(line);
  }
}

/** How a bundle's ingest went, for a notice. */
export function bundleIngestText(root: string, r: BundleIngest): string {
  if (r.problem && !r.stored && !r.unchanged) return `MIF: nothing was ingested. ${problemText(r.problem)}`;
  if (r.problem) return `MIF: the ingest ended early. ${problemText(r.problem)} mif-cli had stored ${r.stored} concept${r.stored === 1 ? "" : "s"} in ${root ? `${root}/` : ""}.mif/${r.store} by then, and ${r.unchanged} were already current.`;
  const refused = r.failed.length ? `; ${r.failed.length} refused (${r.failed.slice(0, 3).map((f) => `${f.path}: ${problemText(f.problem)}`.slice(0, 160)).join("; ")}${r.failed.length > 3 ? "; …" : ""})` : "";
  const beside = r.active ? "" : " This is not the active index: this mif-cli embeds with another model than the active one was built with. Search still uses the active index until you run “Switch the active index”.";
  const blocks = r.blocks ? ` The embedding block was written to ${r.blocks} note${r.blocks === 1 ? "" : "s"}.` : "";
  return `MIF: ${r.stopped ? "stopped. " : ""}${r.stored} concepts ingested into ${root ? `${root}/` : ""}.mif/${r.store}, ${r.unchanged} already current${refused}.${beside}${blocks}`;
}

/** Notice for an ingest result. */
export function ingestNotice(file: TFile, r: IngestResult | Problem): void {
  if ("checks" in r) new Notice(r.stored ? `MIF: ${file.basename} ingested (${r.checks.embedding_dim ?? "?"}-dim embedding).` : r.unchanged ? `MIF: ${file.basename} is already in the vector store.` : `MIF: ${file.basename} was not stored.`);
  else new Notice(`MIF: ${file.basename} not ingested — ${problemText(r)}`, 10_000);
}
