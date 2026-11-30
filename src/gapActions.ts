// What the gap panel and the MCP gap tool do to the pairs a report holds: plan
// the changes to each note, make them, undo them, and remember decisions.
// A decision is kept in the bundle (.mif/gap-decisions.json) and changes no note.

import { TFile, type App } from "obsidian";

import {
  analyze, decided, DECISION_FOR, editRelationships, HISTORY_TYPES, isoSeconds, linkTarget, parseDecisions, serializeDecisions, symmetricTypes, titleForTarget, updateFrontmatter, pairKey,
  type Changes, type Decisions, type GapFacts, type GapKind, type GapRow, type RelationshipOp,
} from "./engine";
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
}

/** Make one edit to a note. A string is why it was not made. */
export type NoteWriter = (path: string, edit: (text: string) => string) => Promise<true | string>;

const errorsOf = (text: string) => analyze(text).diagnostics.filter((d) => d.severity === "error");

export class GapActions {
  /** Decisions are read, changed, and written one at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly app: App, private readonly manager: MifManager) {}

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
      let n = 0;
      for (const r of rows) {
        const key = pairKey(r.a, r.b);
        if (decided(held, kind, r) === on) continue;
        if (on) held.set(key, { decision: DECISION_FOR[kind], at: isoSeconds(new Date()), by });
        else held.delete(key);
        n++;
      }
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
    const put = (from: string, to: string) => out.set(from, [...(out.get(from) ?? []), { op: "add", type, target: `/${linkTarget(this.manager.toBundlePath(root, to))}` }]);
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

  /** Write one note, unless it is being edited or the change would add an error. */
  private readonly write: NoteWriter = async (path, edit) => {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) return "the note is gone";
    if (await this.manager.isBeingEdited(file)) return "it is open and being edited";
    const before = await this.app.vault.read(file);
    const next = edit(before);
    if (next === before) return "it already is so";
    const held = errorsOf(before);
    const added = errorsOf(next).filter((d) => !held.some((e) => e.code === d.code && e.message === d.message));
    if (added.length) return `the change would make it invalid: ${added.map((d) => d.message).join("; ")}`;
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
  async apply(changes: Changes, opts: { write?: NoteWriter; progress?: (done: number, total: number) => void; stop?: () => boolean; restore?: Outcome["texts"] } = {}): Promise<Outcome> {
    const write = opts.write ?? this.write;
    const out: Outcome = { relationships: 0, changed: [], skipped: [], undo: new Map(), texts: new Map() };
    let done = 0;
    for (const [path, ops] of changes) {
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
        } else if (r !== true) out.skipped.push({ path, why: r });
      } catch (err) {
        out.skipped.push({ path, why: (err as Error).message });
      }
      opts.progress?.(++done, changes.size);
    }
    if (out.changed.length) this.manager.rebuildIndexes();
    return out;
  }
}

export const countOps = (c: Changes): number => [...c.values()].reduce((n, ops) => n + ops.length, 0);
