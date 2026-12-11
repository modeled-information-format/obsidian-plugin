// Access signals: how often and how lately a concept was read on this device.
// They are kept beside the bundle, never in a note, so that reading changes
// no file a vault keeps under version control. This module is the data: its
// shape on disk, how two records of one concept merge, the hourly throttle,
// and taking `temporal.accessCount` / `temporal.lastAccessed` out of a note
// that already carries them.

import { isoSeconds } from "./analyze";
import { parseMarkdown } from "./convert";
import { applyEdit } from "./form";
import { parseTime } from "./temporal";

/** The file's name inside a bundle's local-state folder. */
export const ACCESS_FILE = "access.json";

/** A concept counts as read again only this long after it was last counted. */
export const ACCESS_THROTTLE_MS = 3_600_000;

export interface AccessEntry {
  count: number;
  /** ISO 8601, to the second, UTC. */
  last: string;
}

/** By concept id: a bare uuid in lower case, so a renamed note keeps its record. */
export type AccessLog = Map<string, AccessEntry>;

/** The key a concept is recorded under, or undefined when it has no id. */
export function accessKey(id: unknown): string | undefined {
  if (typeof id !== "string") return undefined;
  const key = id.trim().replace(/^urn:mif:/i, "").toLowerCase();
  return key || undefined;
}

/** Throws on a file it cannot read, so that it is never overwritten with less than it held. */
export function parseAccess(text: string): AccessLog {
  const raw = JSON.parse(text) as { version?: unknown; concepts?: unknown };
  if (raw?.version !== 1 || typeof raw.concepts !== "object" || raw.concepts === null || Array.isArray(raw.concepts)) throw new Error("not a version 1 access file");
  const log: AccessLog = new Map();
  for (const [id, value] of Object.entries(raw.concepts as Record<string, unknown>)) {
    const e = value as { count?: unknown; last?: unknown } | null;
    const key = accessKey(id);
    if (!key || !e || typeof e.count !== "number" || !Number.isInteger(e.count) || e.count < 0 || typeof e.last !== "string" || parseTime(e.last) === null) {
      throw new Error(`the entry for ${id} is not one`);
    }
    log.set(key, { count: e.count, last: e.last });
  }
  return log;
}

/** Sorted, one concept to a line, so that the file reads the same whatever order concepts were opened in. */
export function serializeAccess(log: AccessLog): string {
  const rows = [...log].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, e]) => `    ${JSON.stringify(id)}: {"count": ${e.count}, "last": ${JSON.stringify(e.last)}}`);
  return `{\n  "version": 1,\n  "concepts": {${rows.length ? `\n${rows.join(",\n")}\n  ` : ""}}\n}\n`;
}

/**
 * Count one read of a concept at `now`. False, and nothing changes, when it
 * was last counted less than `throttleMs` ago.
 */
export function recordAccess(log: AccessLog, key: string, now: Date, throttleMs = ACCESS_THROTTLE_MS): boolean {
  const held = log.get(key);
  const last = held ? parseTime(held.last) : null;
  if (last !== null && now.getTime() - last < throttleMs) return false;
  log.set(key, { count: (held?.count ?? 0) + 1, last: isoSeconds(now) });
  return true;
}

/** The later of two instants as written; one that is not a time is ignored. */
export function laterOf(a: string | undefined, b: string | undefined): string | undefined {
  const ta = parseTime(a);
  const tb = parseTime(b);
  if (ta === null) return tb === null ? undefined : b;
  if (tb === null) return a;
  return tb > ta ? b : a;
}

/**
 * Merge another record of the same concept into the log: the larger count and
 * the later time, so that neither record loses anything. True when the log changed.
 */
export function foldAccess(log: AccessLog, key: string, from: { count?: number; last?: string }): boolean {
  const held = log.get(key);
  const count = Math.max(held?.count ?? 0, typeof from.count === "number" && Number.isFinite(from.count) && from.count > 0 ? Math.floor(from.count) : 0);
  const t = parseTime(laterOf(held?.last, from.last));
  // A count with no time at all cannot be kept: an entry says when.
  if (t === null) return false;
  const next = { count, last: isoSeconds(new Date(t)) };
  if (held && held.count === next.count && held.last === next.last) return false;
  log.set(key, next);
  return true;
}

/** The access fields a concept's frontmatter carries, if any. */
export function accessFields(frontmatter: Record<string, unknown> | undefined): { count?: number; last?: string } | undefined {
  const t = frontmatter?.temporal;
  if (!t || typeof t !== "object" || Array.isArray(t)) return undefined;
  const temporal = t as Record<string, unknown>;
  if (!("accessCount" in temporal) && !("lastAccessed" in temporal)) return undefined;
  return {
    ...(typeof temporal.accessCount === "number" ? { count: temporal.accessCount } : {}),
    ...(typeof temporal.lastAccessed === "string" ? { last: temporal.lastAccessed } : {}),
  };
}

export interface Stripped {
  text: string;
  /** What the note carried, to be kept elsewhere; undefined when it carried neither field. */
  removed?: { count?: number; last?: string };
}

/**
 * A note's text without `temporal.accessCount` and `temporal.lastAccessed`.
 * Only those lines go: every other line keeps its exact text, and a
 * `temporal` block that still holds anything (its `@type` included) stays.
 */
export function stripAccessFields(text: string): Stripped {
  let removed: Stripped["removed"];
  try {
    removed = accessFields(parseMarkdown(text).frontmatter);
  } catch {
    // No frontmatter, or none that can be read: there is nothing this can safely take out.
    return { text };
  }
  if (!removed) return { text };
  let out = text;
  for (const field of ["accessCount", "lastAccessed"]) {
    const temporal = parseMarkdown(out).frontmatter.temporal as Record<string, unknown> | undefined;
    if (temporal && typeof temporal === "object" && field in temporal) out = applyEdit(out, ["temporal", field], undefined);
  }
  return { text: out, removed };
}

export type AccessCleanResult = "removed" | "skipped" | "unchanged";

/** What the clean-up did with one note. */
export interface AccessCleanRow {
  path: string;
  result: AccessCleanResult;
  /** Why it was skipped; for a removed note, what was taken out. */
  detail?: string;
  /** For a removed note: whether what was taken out went into its bundle's access file. Unset, the report's own answer holds. */
  kept?: boolean;
}

/** The clean-up's report as lines of text: what was removed, what was skipped and why, what had nothing to remove. */
export function accessCleanLines(rows: readonly AccessCleanRow[], kept: boolean): string[] {
  const of = (r: AccessCleanResult) => rows.filter((row) => row.result === r);
  const [removed, skipped, unchanged] = [of("removed"), of("skipped"), of("unchanged")];
  const n = (count: number) => `${count} note${count === 1 ? "" : "s"}`;
  // Bundles may differ on whether access is tracked, so each removed note can say for itself.
  const keptOf = (r: AccessCleanRow) => r.kept ?? kept;
  const mixed = removed.some(keptOf) && !removed.every(keptOf);
  return [
    `Removed from ${n(removed.length)}, skipped ${n(skipped.length)}, ${n(unchanged.length)} had no access fields.`,
    !removed.length
      ? ""
      : mixed
        ? "Access tracking is on for some bundles and off for others. What was removed is kept in the bundle's local access file where tracking is on, and not kept where it is off; each line says which."
        : keptOf(removed[0]!)
          ? "What was removed is kept in the bundle's local access file."
          : "Access tracking is off, so what was removed was not kept.",
    ...removed.map((r) => `Removed: ${r.path}${r.detail ? ` (${r.detail})` : ""}${mixed ? (keptOf(r) ? "; kept" : "; not kept") : ""}`),
    ...skipped.map((r) => `Skipped: ${r.path}${r.detail ? ` (${r.detail})` : ""}`),
    ...unchanged.map((r) => `Unchanged: ${r.path}`),
  ].filter(Boolean);
}
