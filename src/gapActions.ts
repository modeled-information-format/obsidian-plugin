// What the gap panel and the MCP gap tool do to the pairs a report holds: plan
// the changes to each note, make them, undo them, and remember decisions.
// Every bulk action is put in the undo history as it is made.
// A decision is kept in the bundle (.mif/gap-decisions.json) and changes no note.

import { TFile, type App } from "obsidian";

import {
  analyze, decided, DECISION_FOR, editRelationships, HISTORY_TYPES, isoSeconds, linkTarget, parseDecisions, serializeDecisions, styledTarget, symmetricTypes, titleForTarget, updateFrontmatter, pairKey,
  type Changes, type DecisionEntry, type Decisions, type GapFacts, type GapKind, type GapRow, type RelationshipOp,
} from "./engine";
import { openHistory, type History, type HistoryEntry } from "./gapHistory";
import type { MifManager } from "./manager";

export const DECISIONS_FILE = ".mif/gap-decisions.json";

/** A relationship between the two concepts of a pair, as the note at `from` declares it. */
export interface PairEdge {
  from: string;
  to: string;
  type: string;
  target: string;
  index: number;
}

export interface Outcome {
  /** Relationships added, removed, or changed. */
  relationships: number;
  /** Vault paths of the notes changed. */
  changed: string[];
  /** Notes left as they were, and why. */
  skipped: Array<{ path: string; why: string }>;
  undo: Changes;
  /** Each changed note's text before and after, so that undoing can return the very text that was there. */
  texts: Map<string, { before: string; after: string }>;
  /** The history entry that undoes this, when it was recorded and changed anything. */
  entry?: string;
}

export interface UndoResult {
  /** Notes or decisions put back. */
  done: number;
  what: "notes" | "decisions";
  /** Left for another try, or with nothing to put back, and why. */
  skipped: Array<{ path: string; why: string }>;
  /** Whether some can still be undone. */
  more: boolean;
}

const UNCHANGED = "it already is so";
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
const same = (a: DecisionEntry | null | undefined, b: DecisionEntry | null | undefined) => (!a && !b) || (!!a && !!b && a.decision === b.decision && a.at === b.at && a.by === b.by);
/** Entries that stand for decisions made together but never recorded here. */
const FROM_FILE = "file:";

/** Make one edit to a note. A string is why it was not made. */
export type NoteWriter = (path: string, edit: (text: string) => string) => Promise<true | string>;

const errorsOf = (text: string) => analyze(text).diagnostics.filter((d) => d.severity === "error");

export class GapActions {
  /** Decisions are read, changed, and written one at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  private undoing = false;
  private readonly watchers = new Set<() => void>();

  /** Told when something is undone. Returns how to stop listening. */
  onChanged(fn: () => void): () => void {
    this.watchers.add(fn);
    return () => void this.watchers.delete(fn);
  }
  changed(): void {
    for (const fn of this.watchers) fn();
  }

  constructor(private readonly app: App, private readonly manager: MifManager, readonly history: History = openHistory(app)) {}

  private file(root: string): string {
    return `${root ? `${root}/` : ""}${DECISIONS_FILE}`;
  }

  async decisions(root: string): Promise<Decisions> {
    const { adapter } = this.app.vault;
    const file = this.file(root);
    if (!(await adapter.exists(file))) return new Map();
    const text = await adapter.read(file);
    try {
      return parseDecisions(text);
    } catch (err) {
      throw new Error(`${file} could not be read, so nothing was decided: ${(err as Error).message}`);
    }
  }

  /** Record a decision on each pair, or take it back. Returns how many changed. */
  decide(root: string, kind: GapKind, rows: readonly GapRow[], by: string, on = true): Promise<number> {
    const work = this.queue.then(async () => {
      const held = await this.decisions(root);
      const made: NonNullable<HistoryEntry["decisions"]> = [];
      const at = isoSeconds(new Date());
      for (const r of rows) {
        const key = pairKey(r.a, r.b);
        if (decided(held, kind, r) === on) continue;
        const before = held.get(key) ?? null;
        const after = on ? { decision: DECISION_FOR[kind], at, by } : null;
        if (after) held.set(key, after);
        else held.delete(key);
        made.push([key, before, after]);
      }
      const n = made.length;
      // Recorded first: what cannot be undone is not done.
      if (n) await this.history.add({ id: crypto.randomUUID(), root, at, by, label: `${plural(n, "pair")} ${on ? (DECISION_FOR[kind] === "keep" ? "kept as is" : "marked not related") : "undecided"}`, decisions: made });
      if (n) await this.app.vault.adapter.write(this.file(root), serializeDecisions(held));
      return n;
    });
    this.queue = work.catch(() => undefined);
    return work;
  }

  facts(path: string): GapFacts | undefined {
    const a = this.manager.get(path);
    if (!a) return undefined;
    const e = a.frontmatter?.entity as Record<string, unknown> | undefined;
    return { entityType: typeof e?.entity_type === "string" ? e.entity_type : "", text: `${this.manager.titleAt(path) ?? ""} ${path}`.toLowerCase() };
  }

  /** Types bulk adding may declare on both notes. */
  bothWays(root: string): string[] {
    const info = this.manager.bundleInfo(root);
    return info ? symmetricTypes(info.registry) : [];
  }

  /** Every relationship between the pair, from either end. */
  edges(row: GapRow): PairEdge[] {
    const { aPath, bPath } = row;
    if (!aPath || !bPath) return [];
    const one = (from: string, to: string): PairEdge[] => {
      const ctx = this.manager.indexFor(from);
      if (!ctx) return [];
      const want = this.manager.toBundlePath(ctx.info.root, to);
      return (ctx.index.outgoing.get(ctx.bundlePath) ?? []).filter((e) => e.resolved === want).map((e) => ({ from, to, type: e.type, target: e.target, index: e.index }));
    };
    return [...one(aPath, bPath), ...one(bPath, aPath)];
  }

  /** Declare `type` on both notes of each pair. A pair that has gained a relationship since is left out. */
  planAdd(root: string, rows: readonly GapRow[], type: string): Changes {
    if (!this.bothWays(root).includes(type)) throw new Error(`${type} does not read the same from both ends, so it cannot be declared on both notes.`);
    const out: Changes = new Map();
    const index = this.manager.indexOfRoot(root);
    // Added to in place: a plan for every pair of a large report can put thousands on one note.
    const put = (from: string, to: string) => {
      const target = this.manager.toBundlePath(root, to);
      const op: RelationshipOp = { op: "add", type, target: index ? styledTarget(index, this.manager.toBundlePath(root, from), target) : `/${linkTarget(target)}` };
      const ops = out.get(from);
      if (ops) ops.push(op);
      else out.set(from, [op]);
    };
    for (const r of rows) {
      if (!r.aPath || !r.bPath || r.aPath === r.bPath || this.edges(r).length) continue;
      put(r.aPath, r.bPath);
      put(r.bPath, r.aPath);
    }
    return out;
  }

  private planEdges(rows: readonly GapRow[], only: string | undefined, op: (e: PairEdge) => RelationshipOp): Changes {
    const out: Changes = new Map();
    for (const r of rows) {
      for (const e of this.edges(r)) {
        if (HISTORY_TYPES.has(e.type) || (only !== undefined && e.type !== only)) continue;
        out.set(e.from, [...(out.get(e.from) ?? []), op(e)]);
      }
    }
    return out;
  }

  /** Remove the relationships between each pair; only those of one type when `only` names it. */
  planRemove(rows: readonly GapRow[], only?: string): Changes {
    return this.planEdges(rows, only, (e) => ({ op: "remove", type: e.type, target: e.target }));
  }

  planRetype(rows: readonly GapRow[], to: string, only?: string): Changes {
    if (HISTORY_TYPES.has(to)) throw new Error(`${to} records history and is not given in bulk.`);
    return this.planEdges(rows, only, (e) => ({ op: "retype", type: e.type, target: e.target, to }));
  }

  /** Write one note, unless it is being edited or the change would add an error. Undoing puts back what was there, which strict mode does not hold back. */
  private readonly writer = (undoing: boolean): NoteWriter => async (path, edit) => {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return "the note is gone";
    if (await this.manager.isBeingEdited(file)) return "it is open and being edited";
    const before = await this.app.vault.read(file);
    const next = edit(before);
    if (next === before) return UNCHANGED;
    const held = errorsOf(before);
    const added = errorsOf(next).filter((d) => !held.some((e) => e.code === d.code && e.message === d.message));
    if (added.length) return `the change would make it invalid: ${added.map((d) => d.message).join("; ")}`;
    const refused = undoing ? undefined : this.manager.refusal(path, next, before);
    if (refused) return refused;
    // What is on disk must still be what was checked.
    let stale = false;
    const saved = await this.manager.write(file, (text) => {
      stale = text !== before;
      return stale ? text : next;
    }, { background: true });
    if (stale) return "it changed while being saved";
    if (!saved) return "it could not be saved";
    await this.manager.analyzeFile(file, { quiet: true });
    return true;
  };

  /** Make `changes`, one write to a note. `stop` is asked before each. */
  async apply(changes: Changes, opts: { write?: NoteWriter; progress?: (done: number, total: number) => void; stop?: () => boolean; restore?: Outcome["texts"]; record?: { root: string; by: string; label: (relationships: number, notes: number) => string } } = {}): Promise<Outcome> {
    const write = opts.write ?? this.writer(opts.restore !== undefined);
    const out: Outcome = { relationships: 0, changed: [], skipped: [], undo: new Map(), texts: new Map() };
    let done = 0;
    let lost: string | undefined;
    const entry: HistoryEntry | undefined = opts.record && changes.size ? { id: crypto.randomUUID(), root: opts.record.root, at: isoSeconds(new Date()), by: opts.record.by, label: opts.record.label(countOps(changes), changes.size) } : undefined;
    // Recorded first: what cannot be undone is not done.
    if (entry) await this.history.add(entry);
    for (const [path, ops] of changes) {
      if (lost !== undefined) {
        out.skipped.push({ path, why: `undoing it could not be recorded (${lost})` });
        continue;
      }
      if (opts.stop?.()) {
        out.skipped.push({ path, why: "stopped" });
        continue;
      }
      const ctx = this.manager.indexFor(path);
      const titleFor = ctx ? titleForTarget(ctx.index, ctx.bundlePath) : undefined;
      let text = { before: "", after: "" };
      const held = opts.restore?.get(path);
      let made: ReturnType<typeof editRelationships> | undefined;
      try {
        const r = await write(path, (now) => {
          made = editRelationships(now, ops, titleFor);
          if (!made.done) return now;
          // Untouched since: what was there is put back as it was. Otherwise only the relationships are.
          const next = updateFrontmatter(held && now === held.after ? held.before : made.text, { modified: isoSeconds(new Date()) });
          text = { before: now, after: next };
          return next;
        });
        if (r === true && made) {
          out.relationships += made.done;
          out.changed.push(path);
          out.undo.set(path, made.undo);
          out.texts.set(path, text);
          if (entry) await this.history.addNote(entry.id, { path, undo: made.undo, ...text }).catch((err: unknown) => (lost = err instanceof Error ? err.message : "not saved"));
        } else if (r !== true) out.skipped.push({ path, why: r });
      } catch (err) {
        out.skipped.push({ path, why: (err as Error).message });
      }
      opts.progress?.(++done, changes.size);
    }
    if (out.changed.length) this.manager.rebuildIndexes();
    if (entry) {
      if (out.changed.length) {
        out.entry = entry.id;
        // What was done, which is less than was planned when it was stopped. The entry undoes it either way.
        const label = opts.record!.label(out.relationships, out.changed.length);
        if (label !== entry.label) await this.history.add({ ...entry, label }).catch(() => undefined);
      } else await this.history.remove(entry.id);
    }
    return out;
  }

  /**
   * What can be undone in a bundle, newest first. Decisions made together that
   * this device did not record are listed too, from the decisions file: they
   * can be taken back, though not what they replaced.
   */
  async undoable(root: string): Promise<HistoryEntry[]> {
    const entries = (await this.history.list()).filter((e) => e.root === root);
    const known = new Set(entries.flatMap((e) => (e.decisions ?? []).flatMap(([key, , after]) => (after ? [`${key}|${after.at}|${after.by}`] : []))));
    const groups = new Map<string, NonNullable<HistoryEntry["decisions"]>>();
    for (const [key, d] of await this.decisions(root)) {
      if (known.has(`${key}|${d.at}|${d.by}`)) continue;
      const group = JSON.stringify([d.at, d.by, d.decision]);
      groups.set(group, [...(groups.get(group) ?? []), [key, null, d]]);
    }
    for (const [group, decisions] of groups) {
      if (decisions.length < 2) continue;
      const { at, by, decision } = decisions[0]![2]!;
      entries.push({ id: `${FROM_FILE}${group}`, root, at, by, label: `${plural(decisions.length, "pair")} ${decision === "keep" ? "kept as is" : "marked not related"}`, decisions });
    }
    return entries.map((e, i) => ({ e, i })).sort((x, y) => (x.e.at < y.e.at ? 1 : x.e.at > y.e.at ? -1 : x.i - y.i)).map((x) => x.e);
  }

  /** Take back one bulk action. What has changed since is left as it is now, and said. */
  async undo(root: string, id: string, progress?: (done: number, total: number) => void): Promise<UndoResult> {
    if (this.undoing) throw new Error("Something is being undone already.");
    this.undoing = true;
    try {
      const entry = (await this.undoable(root)).find((e) => e.id === id);
      if (!entry) throw new Error("That has been undone already.");
      return entry.decisions ? await this.undoDecisions(entry, entry.decisions) : await this.undoNotes(entry, progress);
    } finally {
      this.undoing = false;
    }
  }

  private undoDecisions(entry: HistoryEntry, decisions: NonNullable<HistoryEntry["decisions"]>): Promise<UndoResult> {
    const work = this.queue.then(async (): Promise<UndoResult> => {
      const held = await this.decisions(entry.root);
      const skipped: UndoResult["skipped"] = [];
      let n = 0;
      for (const [key, before, after] of decisions) {
        if (!same(held.get(key), after)) {
          skipped.push({ path: key, why: "it has been decided again since" });
          continue;
        }
        if (before) held.set(key, before);
        else held.delete(key);
        n++;
      }
      if (n) await this.app.vault.adapter.write(this.file(entry.root), serializeDecisions(held));
      if (!entry.id.startsWith(FROM_FILE)) await this.history.remove(entry.id);
      return { done: n, what: "decisions", skipped, more: false };
    });
    this.queue = work.catch(() => undefined);
    return work;
  }

  private async undoNotes(entry: HistoryEntry, progress?: (done: number, total: number) => void): Promise<UndoResult> {
    const notes = await this.history.notes(entry.id);
    const out = await this.apply(new Map(notes.map((n) => [n.path, n.undo])), { restore: new Map(notes.map((n) => [n.path, n])), ...(progress ? { progress } : {}) });
    const wait = new Set(out.skipped.filter((s) => s.why !== UNCHANGED).map((s) => s.path));
    // A note that could not be written keeps its record, so that undoing can be tried again.
    for (const n of notes) if (!wait.has(n.path)) await this.history.removeNote(entry.id, n.path);
    if (!wait.size) await this.history.remove(entry.id);
    return { done: out.changed.length, what: "notes", skipped: out.skipped, more: wait.size > 0 };
  }
}

/** The most changes any one note gets. */
export const mostOps = (c: Changes): number => [...c.values()].reduce((n, ops) => Math.max(n, ops.length), 0);

export const countOps = (c: Changes): number => [...c.values()].reduce((n, ops) => n + ops.length, 0);
