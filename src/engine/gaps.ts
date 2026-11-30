// Acting on the relationship gap report: which pairs a filter keeps, what a
// person decided about a pair, and the changes an action makes to each note.

import { parseMarkdown } from "./convert";
import { pairKey, type GapPair } from "./cli";
import { syncMirror, type Registry } from "./relationships";
import { updateFrontmatter } from "./writer";

/** Pairs one action may change. */
export const GAP_BATCH = 100;

/** Relationships that record history: never changed or removed in bulk. */
export const HISTORY_TYPES: ReadonlySet<string> = new Set(["supersedes"]);

export type GapKind = "unlinked" | "mislinks";
export interface GapRow extends GapPair {
  aPath?: string;
  bPath?: string;
}

// --- filtering ---------------------------------------------------------------------

export interface GapFilter {
  /** Keep pairs at this cosine or above, compared as `roundedFor` says. */
  min?: number;
  /** Keep pairs at this cosine or below, compared the same way. */
  max?: number;
  /** Keep pairs with a concept of this entity type; "" keeps concepts that have none. */
  entityType?: string;
  /** Keep only pairs whose two concepts have the same entity type. */
  sameType?: boolean;
  /** Words that must all appear in the two titles and paths. */
  query?: string;
}

/** What a filter reads of a concept. `text` is its title and path in lower case. */
export interface GapFacts {
  entityType: string;
  text: string;
}

/** Decimals a cosine is shown with. */
export const COSINE_DECIMALS = 2;

/**
 * A cosine rounded as its limit is read: to the decimals shown, or to the
 * limit's own when it has more. A pair shown as 1.00 is then at or above 1,
 * whether it is 1 or 0.996; a limit of 0.996 tells them apart.
 */
export function roundedFor(cosine: number, limit: number): number {
  const own = /\.(\d+)$/.exec(String(limit))?.[1]?.length ?? 0;
  return Number(cosine.toFixed(Math.min(Math.max(own, COSINE_DECIMALS), 10)));
}

export function filterGaps<T extends GapRow>(rows: readonly T[], f: GapFilter, facts: (path: string) => GapFacts | undefined, drop: (row: T) => boolean = () => false): T[] {
  const words = (f.query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter((r) => {
    if (f.min !== undefined && roundedFor(r.cosine, f.min) < f.min) return false;
    if (f.max !== undefined && roundedFor(r.cosine, f.max) > f.max) return false;
    if (f.entityType !== undefined || f.sameType || words.length) {
      const a = r.aPath === undefined ? undefined : facts(r.aPath);
      const b = r.bPath === undefined ? undefined : facts(r.bPath);
      if (f.entityType !== undefined && a?.entityType !== f.entityType && b?.entityType !== f.entityType) return false;
      if (f.sameType && (!a || !b || a.entityType !== b.entityType)) return false;
      const text = `${a?.text ?? ""} ${b?.text ?? ""}`;
      if (!words.every((w) => text.includes(w))) return false;
    }
    return !drop(r);
  });
}

// --- decisions ---------------------------------------------------------------------

/** "not-related": a similar pair that needs no relationship. "keep": a relationship between unalike concepts that is right. */
export type GapDecision = "not-related" | "keep";
export const DECISION_FOR: Record<GapKind, GapDecision> = { unlinked: "not-related", mislinks: "keep" };

export interface DecisionEntry {
  decision: GapDecision;
  at: string;
  by: string;
}
/** Decisions by pair key (the two ids, lower one first). */
export type Decisions = Map<string, DecisionEntry>;

export const decided = (d: Decisions, kind: GapKind, row: GapPair): boolean => d.get(pairKey(row.a, row.b))?.decision === DECISION_FOR[kind];

/** The decisions a bundle's file holds. Throws on a file it cannot read, so that it is never overwritten with less than it held. */
export function parseDecisions(text: string | undefined): Decisions {
  const out: Decisions = new Map();
  if (text === undefined || text.trim() === "") return out;
  const raw = JSON.parse(text) as { version?: unknown; pairs?: unknown };
  if (raw?.version !== 1 || typeof raw.pairs !== "object" || raw.pairs === null || Array.isArray(raw.pairs)) throw new Error("not a version 1 decisions file");
  for (const [key, e] of Object.entries(raw.pairs as Record<string, Partial<DecisionEntry> | null>)) {
    if (!e || (e.decision !== "not-related" && e.decision !== "keep")) throw new Error(`the entry for ${key} is not a decision`);
    out.set(key, { decision: e.decision, at: String(e.at ?? ""), by: String(e.by ?? "") });
  }
  return out;
}

/** Sorted, one pair to a line, so that two people's decisions merge. */
export function serializeDecisions(d: Decisions): string {
  const rows = [...d].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, e]) => `    ${JSON.stringify(k)}: ${JSON.stringify(e)}`);
  return `{\n  "version": 1,\n  "pairs": {${rows.length ? `\n${rows.join(",\n")}\n  ` : ""}}\n}\n`;
}

// --- changes -----------------------------------------------------------------------

/** One change to a note's relationships[]. `target` is as the note writes it. */
export type RelationshipOp =
  | { op: "add"; type: string; target: string }
  | { op: "remove"; type: string; target: string }
  | { op: "retype"; type: string; target: string; to: string }
  /** Put a removed entry back as it was, metadata and all. */
  | { op: "restore"; index: number; entry: Record<string, unknown> };

/** Vault path to what changes there. */
export type Changes = Map<string, RelationshipOp[]>;

/**
 * Apply `ops` to a note's relationships, and say what would undo them. An op
 * that no longer fits the note (already there, already gone) is passed over.
 */
export function editRelationships(text: string, ops: readonly RelationshipOp[], titleFor?: (t: string) => string | undefined): { text: string; done: number; undo: RelationshipOp[] } {
  const fm = parseMarkdown(text).frontmatter;
  const list: unknown[] = Array.isArray(fm.relationships) ? [...(fm.relationships as unknown[])] : [];
  const at = (type: string, target: string) => list.findIndex((e) => !!e && typeof e === "object" && (e as Record<string, unknown>).type === type && (e as Record<string, unknown>).target === target);
  const undo: RelationshipOp[] = [];
  for (const op of ops) {
    if (op.op === "restore") {
      if (at(String(op.entry.type), String(op.entry.target)) >= 0) continue;
      list.splice(Math.min(op.index, list.length), 0, op.entry);
      undo.unshift({ op: "remove", type: String(op.entry.type), target: String(op.entry.target) });
      continue;
    }
    const i = at(op.type, op.target);
    if (op.op === "add") {
      if (i >= 0) continue;
      list.push({ type: op.type, target: op.target });
      undo.unshift({ op: "remove", type: op.type, target: op.target });
    } else if (op.op === "remove") {
      if (i < 0) continue;
      undo.unshift({ op: "restore", index: i, entry: list[i] as Record<string, unknown> });
      list.splice(i, 1);
    } else {
      if (i < 0 || op.to === op.type || at(op.to, op.target) >= 0) continue;
      list[i] = { ...(list[i] as Record<string, unknown>), type: op.to };
      undo.unshift({ op: "retype", type: op.to, target: op.target, to: op.type });
    }
  }
  if (!undo.length) return { text, done: 0, undo };
  return { text: syncMirror(updateFrontmatter(text, { relationships: list.length ? list : undefined }), titleFor), done: undo.length, undo };
}

/** Types that read the same from both ends: the only ones that may be declared on both notes of a pair. */
export const symmetricTypes = (r: Registry): string[] => [...r.types.values()].filter((t) => t.symmetric).map((t) => t.token);
