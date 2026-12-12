// Validity at an instant, and what that does to a ranked list of search
// hits (spec §9 validity, §8.2 Supersedes). One definition serves the MCP
// search, the search dialog, the dependents report and the changes report:
//   - a concept is expired or not yet valid as `freshness` says;
//   - a concept that declares `supersedes` and states no validFrom is taken
//     to begin when it was recorded, or failing that created, so asking about
//     a date before then does not let it stand for what it later replaced;
//   - a concept is superseded when a concept that declares `supersedes` to it
//     is in force at the instant;
//   - the version to read in place of a concept that is history is the
//     nearest concept along the `supersedes` relationships that is current.
// A hit that is history and has such a version is folded into it as a note;
// one that has none is left out and counted.

import { snippet } from "./cli";
import type { Frontmatter } from "./convert";
import { parseTime, type Freshness, type FreshnessState } from "./temporal";

export interface ConceptValidity {
  /** Freshness state at the instant asked about. */
  state: FreshnessState;
  /** temporal.validFrom, validUntil and recordedAt, as the concept states them. */
  validFrom?: string;
  validUntil?: string;
  recordedAt?: string;
  /** When the concept began, in ms: validFrom, else recordedAt, else created. */
  began?: number;
  /** When its validity ends: validUntil, or recordedAt plus ttl. */
  expiresAt?: string;
}

/** A concept's validity from its frontmatter and its freshness at an instant. */
export function validityOf(fm: Frontmatter, f: Freshness): ConceptValidity {
  const began = parseTime(f.validFrom) ?? parseTime(f.recordedAt) ?? parseTime(fm.created);
  return {
    state: f.state,
    ...(f.validFrom ? { validFrom: f.validFrom } : {}),
    ...(typeof f.validUntil === "string" ? { validUntil: f.validUntil } : {}),
    ...(f.recordedAt ? { recordedAt: f.recordedAt } : {}),
    ...(began === null ? {} : { began }),
    ...(f.expiresAt ? { expiresAt: f.expiresAt } : {}),
  };
}

/** What the engine needs to know about a vault at one instant. Paths are whatever the caller uses to name a concept. */
export interface ValiditySource {
  /** The instant asked about, in ms. */
  at: number;
  validity(path: string): ConceptValidity | undefined;
  /** The concepts that declare `supersedes` to this one. */
  replacements(path: string): string[];
  /** The concepts this one declares `supersedes` to. */
  replaces(path: string): string[];
}

/** The same source, asking the vault about each concept once. */
export function memoSource(src: ValiditySource): ValiditySource {
  const cache = <T>(get: (path: string) => T) => {
    const seen = new Map<string, T>();
    return (path: string) => {
      if (!seen.has(path)) seen.set(path, get(path));
      return seen.get(path) as T;
    };
  };
  return { at: src.at, validity: cache((p) => src.validity(p)), replacements: cache((p) => src.replacements(p)), replaces: cache((p) => src.replaces(p)) };
}

/** How a concept stands at the instant: in force, replaced by one that is, past its validity, or not yet begun. */
export type Standing = "current" | "superseded" | "expired" | "not-yet-valid";

const begun = (path: string, src: ValiditySource): boolean => {
  const v = src.validity(path);
  if (!v || v.state === "not-yet-valid") return false;
  return !(src.replaces(path).length && v.began !== undefined && v.began > src.at);
};

/** In force at the instant: begun and not past its validity. A superseded concept can still be in force. */
const inForce = (path: string, src: ValiditySource): boolean => begun(path, src) && src.validity(path)!.state !== "expired";

export function standingOf(path: string, src: ValiditySource): Standing | undefined {
  const v = src.validity(path);
  if (!v) return undefined;
  if (!begun(path, src)) return "not-yet-valid";
  if (v.state === "expired") return "expired";
  return src.replacements(path).some((r) => r !== path && inForce(r, src)) ? "superseded" : "current";
}

/** Expired, not yet valid, or superseded at the instant: to be read as history, not as what holds. */
export const isHistory = (path: string, src: ValiditySource): boolean => {
  const s = standingOf(path, src);
  return s !== undefined && s !== "current";
};

/**
 * The concept to read in place of one that is history: the nearest current
 * concept along the `supersedes` relationships pointing at it, through
 * versions that have themselves ended. Among several at the same distance,
 * the first by path. Undefined when nothing current replaces it.
 */
export function currentVersion(path: string, src: ValiditySource): string | undefined {
  const seen = new Set([path]);
  let frontier = [path];
  while (frontier.length) {
    const next: string[] = [];
    for (const from of frontier) {
      for (const r of [...src.replacements(from)].sort()) {
        if (seen.has(r)) continue;
        seen.add(r);
        const s = standingOf(r, src);
        if (s === "current") return r;
        // A version that has not begun is later than the instant, and so is whatever replaced it.
        if (s === "expired" || s === "superseded") next.push(r);
      }
    }
    frontier = next;
  }
  return undefined;
}

/** Older versions one result carries as notes; the rest are counted. */
export const MAX_SUPERSEDED_NOTES = 3;
/** Characters of an older version's matching passage kept in its note. */
export const SUPERSEDED_EXCERPT = 160;

export interface RankedHit<T> {
  /** The concept the hit is of; absent when the store holds a document the vault no longer has. */
  path?: string;
  hit: T;
}

export interface ValidRow<T> {
  path?: string;
  /** The concept's own match. Absent when it is listed only because a concept it replaced matched. */
  hit?: T;
  standing?: Standing;
  /** Matches of the versions it replaced, most recent first, at most MAX_SUPERSEDED_NOTES. */
  superseded: Array<{ path: string; hit: T }>;
  /** Replaced versions that matched beyond those in `superseded`. */
  supersededMore: number;
  /** When history is listed as peers: the current concept that replaces this one. */
  replacedBy?: string;
}

export interface Folded<T> {
  rows: ValidRow<T>[];
  /** Hits left out: expired with nothing current replacing them, or not yet valid. */
  excluded: number;
  /** Hits folded into the concept that replaced them. */
  folded: number;
  /** Hits in versions the anchor replaced: neighbours of a concept that are its own history. Left out. */
  own: number;
}

/**
 * The validity-aware list from ranked hits. A hit that is current stays. A
 * hit that is history and has a current version is folded into that version,
 * which takes the hit's place unless it already ranks higher. A hit that is
 * history with no current version is left out and counted. With
 * `includeExpired` nothing is folded or left out: every hit is a row, marked
 * with how it stands and with the concept that replaces it. `anchor` names
 * the concept whose neighbours the hits are: it is never a row itself.
 */
export function foldHits<T>(hits: Array<RankedHit<T>>, source: ValiditySource, opts: { includeExpired?: boolean; maxNotes?: number; anchor?: string } = {}): Folded<T> {
  const src = memoSource(source);
  const cap = opts.maxNotes ?? MAX_SUPERSEDED_NOTES;
  const rows: ValidRow<T>[] = [];
  const byPath = new Map<string, ValidRow<T>>();
  const notes = new Map<ValidRow<T>, Array<{ path: string; hit: T }>>();
  let excluded = 0;
  let folded = 0;
  const rowFor = (path: string): ValidRow<T> => {
    let row = byPath.get(path);
    if (!row) {
      row = { path, standing: standingOf(path, src), superseded: [], supersededMore: 0 };
      byPath.set(path, row);
      rows.push(row);
    }
    return row;
  };
  for (const h of hits) {
    if (h.path === undefined) {
      rows.push({ hit: h.hit, superseded: [], supersededMore: 0 });
      continue;
    }
    const standing = standingOf(h.path, src);
    if (standing === undefined) {
      rows.push({ path: h.path, hit: h.hit, superseded: [], supersededMore: 0 });
      continue;
    }
    if (opts.includeExpired || standing === "current") {
      const row = rowFor(h.path);
      row.hit ??= h.hit;
      if (standing !== "current") {
        const now = currentVersion(h.path, src);
        if (now) row.replacedBy = now;
      }
      continue;
    }
    const now = standing === "not-yet-valid" ? undefined : currentVersion(h.path, src);
    // A superseded concept whose replacements lead to nothing current (they supersede each other) still holds.
    if (!now && standing === "superseded") {
      const row = rowFor(h.path);
      row.hit ??= h.hit;
      continue;
    }
    if (!now) {
      excluded++;
      continue;
    }
    const row = rowFor(now);
    const list = notes.get(row) ?? [];
    if (!list.some((n) => n.path === h.path)) {
      list.push({ path: h.path, hit: h.hit });
      folded++;
    }
    notes.set(row, list);
  }
  // Most recent first: by when each version's validity ended, then by when it began.
  const ended = (path: string) => parseTime(src.validity(path)?.expiresAt) ?? src.validity(path)?.began ?? 0;
  for (const [row, list] of notes) {
    const sorted = list.map((n, i) => ({ n, i })).sort((a, b) => ended(b.n.path) - ended(a.n.path) || a.i - b.i).map((x) => x.n);
    row.superseded = sorted.slice(0, cap);
    row.supersededMore = sorted.length - row.superseded.length;
  }
  // The concept whose neighbours were asked for is not its own neighbour, and neither are the versions it replaced.
  const self = opts.anchor === undefined ? undefined : byPath.get(opts.anchor);
  if (!self) return { rows, excluded, folded, own: 0 };
  const own = (notes.get(self) ?? []).length;
  return { rows: rows.filter((r) => r !== self), excluded, folded: folded - own, own };
}

/** The store is asked for this many times what the page needs, since folding and leaving out shorten the list. */
export const FETCH_FACTOR = 3;
/** The most hits one search asks a store for. */
export const FETCH_CAP = 500;

export interface Fetched<T> {
  hits: Array<RankedHit<T>>;
  /** The store returned fewer than it was asked for: it holds no further match. */
  exhausted: boolean;
}

export interface FilledPage<T> extends Folded<T> {
  /** Hits read from the store to produce the rows. */
  examined: number;
  /** The store had no further match beyond those examined. */
  exhausted: boolean;
  /** How many times the store was asked: 1, or 2 when the first answer left the page short. */
  asks: number;
}

/**
 * Enough validity-aware rows to fill a page that needs `need` of them: ask
 * the store for more than the page needs, and once more for a larger list
 * when folding and leaving out left it short and the store had more. `fetch`
 * returns the ranked hits for a limit, or anything else to stop with.
 */
export async function fillPage<T, P extends object>(
  need: number,
  fetch: (limit: number) => Promise<Fetched<T> | P>,
  fold: (hits: Array<RankedHit<T>>) => Folded<T>,
): Promise<FilledPage<T> | P> {
  const isFetched = (r: Fetched<T> | P): r is Fetched<T> => "hits" in r && Array.isArray(r.hits);
  let limit = Math.min(FETCH_CAP, Math.max(need, need * FETCH_FACTOR));
  for (let asks = 1; ; asks++) {
    const got = await fetch(limit);
    if (!isFetched(got)) return got;
    const folded = fold(got.hits);
    if (folded.rows.length >= need || got.exhausted || limit >= FETCH_CAP || asks === 2) return { ...folded, examined: got.hits.length, exhausted: got.exhausted, asks };
    limit = Math.min(FETCH_CAP, limit * 4);
  }
}

const day = (t: string) => (/^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : t);

/**
 * A concept's validity dates in words, or "" when it states none:
 * "valid 2025-01-01 to 2025-07-01, recorded 2025-01-01". `short` gives dates
 * to the day.
 */
export function validityText(v: { validFrom?: string; validUntil?: string; recordedAt?: string }, short = true): string {
  const show = (t: string) => (short ? day(t) : t);
  const span = v.validFrom && v.validUntil ? `valid ${show(v.validFrom)} to ${show(v.validUntil)}` : v.validFrom ? `valid from ${show(v.validFrom)}` : v.validUntil ? `valid until ${show(v.validUntil)}` : "";
  return [span, v.recordedAt ? `recorded ${show(v.recordedAt)}` : ""].filter(Boolean).join(", ");
}

/** An older version's matching passage, shortened for the note on its replacement. */
export const supersededExcerpt = (text: string | undefined, title?: string) => snippet(text, title, SUPERSEDED_EXCERPT);

export interface ChangeInput {
  path: string;
  validity: ConceptValidity;
  /** The concepts it declares `supersedes` to. */
  replaces: string[];
}

export interface Change {
  /** superseded: `to` replaced `from`. ended: `from` stopped being valid and nothing replaced it within the window. */
  kind: "superseded" | "ended";
  /** When: the replacement began, or the validity ended. */
  at: string;
  from: string;
  to?: string;
  /** For an ending: validUntil passed, or the ttl ran out. */
  reason?: "validUntil" | "ttl";
  /** For an ending: concepts that supersede it but began outside the window. */
  replacedBy?: string[];
}

const stamp = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/**
 * What changed between two instants (both included), oldest first: every
 * supersession whose replacement began in the window, then every concept
 * whose validity ended in it without such a supersession.
 */
export function changesBetween(concepts: Iterable<ChangeInput>, since: number, until: number): Change[] {
  const all = [...concepts];
  const known = new Set(all.map((c) => c.path));
  const within = (ms: number | null | undefined): ms is number => ms !== null && ms !== undefined && ms >= since && ms <= until;
  const rows: Array<Change & { ms: number }> = [];
  const covered = new Set<string>();
  const replacers = new Map<string, string[]>();
  for (const c of all) {
    for (const old of c.replaces) {
      if (!known.has(old) || old === c.path) continue;
      replacers.set(old, [...(replacers.get(old) ?? []), c.path]);
      if (!within(c.validity.began)) continue;
      rows.push({ kind: "superseded", at: stamp(c.validity.began), ms: c.validity.began, from: old, to: c.path });
      covered.add(old);
    }
  }
  for (const c of all) {
    const end = parseTime(c.validity.expiresAt);
    if (!within(end) || covered.has(c.path)) continue;
    const others = (replacers.get(c.path) ?? []).sort();
    rows.push({
      kind: "ended",
      at: stamp(end),
      ms: end,
      from: c.path,
      reason: parseTime(c.validity.validUntil) === end ? "validUntil" : "ttl",
      ...(others.length ? { replacedBy: others } : {}),
    });
  }
  return rows
    .sort((a, b) => a.ms - b.ms || a.kind.localeCompare(b.kind) || a.from.localeCompare(b.from) || (a.to ?? "").localeCompare(b.to ?? ""))
    .map(({ ms: _ms, ...change }) => change);
}
