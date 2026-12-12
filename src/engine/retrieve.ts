// What the plugin can add to a search on top of the vector store's own
// ranking, each part pure and deterministic, with no model call:
//   - a context line per concept, composed from its frontmatter and its typed
//     relationships;
//   - a keyword ranking (BM25F) over each concept's title, context line and
//     body, built in memory from the notes as they are;
//   - reciprocal rank fusion of that ranking with the store's;
//   - one hop of typed relationships attached to the top results, with each
//     neighbour's text.
// None of this changes what the store embeds or how it ranks: the store's
// list goes in as it came, and with every switch off nothing here runs.

import type { Frontmatter } from "./convert";
import { CORE_TYPES } from "./relationships";
import { validityText } from "./validity";

// --- shared -------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const flat = (text: string) => text.replace(/\s+/g, " ").trim();
const capped = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const scalarText = (v: unknown): string | undefined => (typeof v === "string" ? flat(v) || undefined : typeof v === "number" || typeof v === "boolean" ? String(v) : undefined);

export type RelatedDirection = "outgoing" | "incoming";

const CORE = new Set(CORE_TYPES.map((t) => t.token));

/**
 * How much a relationship type says, lowest first: a type a bundle or an
 * ontology declares, then a core type, then `relates-to`, which says only
 * that two concepts have something to do with each other.
 */
export const typeRank = (type: string): number => (type === "relates-to" ? 2 : CORE.has(type) ? 1 : 0);

const bySpecificity = <T extends { type: string; direction: RelatedDirection }>(key: (x: T) => string) => (a: T, b: T) =>
  typeRank(a.type) - typeRank(b.type) || (a.direction === b.direction ? 0 : a.direction === "outgoing" ? -1 : 1) || a.type.localeCompare(b.type) || key(a).localeCompare(key(b));

/**
 * The text that stands for a concept when it is named beside a result: its
 * frontmatter `summary` when it has one, else the first paragraph of its body
 * that is not a heading. White space is flattened and the text is cut at `max`.
 */
export function openingText(fm: Frontmatter, body: string, max: number): string {
  const summary = scalarText(fm.summary);
  if (summary) return capped(summary, max);
  for (const block of body.split(/\n\s*\n/)) {
    const text = flat(block.split("\n").filter((l) => !/^#{1,6}\s/.test(l.trim())).join(" "));
    if (text) return capped(text, max);
  }
  return "";
}

// --- the context line ----------------------------------------------------------------

/** The longest a context line gets. */
export const CONTEXT_LINE_MAX = 400;
/** Relationships a context line names at most. */
export const CONTEXT_RELATIONSHIPS = 6;
/** Key fields a context line states at most. */
export const CONTEXT_FIELDS = 6;
/** Tags a context line lists at most. */
export const CONTEXT_TAGS = 8;
const CONTEXT_VALUE = 60;
const CONTEXT_TITLE = 100;
const CONTEXT_SUMMARY = 120;

export interface RelatedTitle {
  type: string;
  /** outgoing: the concept declares the relationship. incoming: the other concept declares it to this one. */
  direction: RelatedDirection;
  title: string;
}

/**
 * One line that says what a concept is, from its frontmatter and its typed
 * relationships alone:
 *
 *   [type · entity type] Title | namespace … | tags … | entity … | key: value |
 *   summary | valid …, recorded … | type → Title | type ← Title
 *
 * The key fields are the scalar values of the note's `entity` block besides
 * `name` and `entity_type` (where the attributes an ontology declares for the
 * entity type are written), then those of its `properties` block. `→` is a
 * relationship the concept declares, `←` one declared to it; the most
 * specific types come first. The line is at most CONTEXT_LINE_MAX characters:
 * when it would be longer, the summary goes first, then the key fields, the
 * tags, the validity dates, the namespace, the relationships from the last,
 * and the entity name, and what is left is cut.
 */
export function contextLine(fm: Frontmatter, related: readonly RelatedTitle[] = []): string {
  const entity = isRecord(fm.entity) ? fm.entity : {};
  const kinds = [scalarText(fm.type), scalarText(entity.entity_type)].filter(Boolean).join(" · ");
  const title = capped(scalarText(fm.title) ?? "", CONTEXT_TITLE);
  const head = [kinds ? `[${kinds}]` : "", title].filter(Boolean).join(" ");
  // Each part with the order it is dropped in when the line is too long: the highest number goes first.
  const parts: Array<{ text: string; drop: number }> = [];
  const add = (text: string | undefined, drop: number) => {
    if (text) parts.push({ text, drop });
  };
  add(scalarText(fm.namespace) && `namespace ${scalarText(fm.namespace)}`, 200);
  const tags = Array.isArray(fm.tags) ? fm.tags.map(scalarText).filter((t): t is string => !!t).slice(0, CONTEXT_TAGS) : [];
  add(tags.length ? `tags ${tags.join(", ")}` : undefined, 400);
  const name = scalarText(entity.name);
  add(name && name !== title ? `entity ${capped(name, CONTEXT_VALUE)}` : undefined, 100);
  const fields: string[] = [];
  for (const [block, skip] of [[entity, ["name", "entity_type"]], [isRecord(fm.properties) ? fm.properties : {}, []]] as Array<[Record<string, unknown>, string[]]>) {
    for (const [key, value] of Object.entries(block)) {
      const text = key.startsWith("@") || skip.includes(key) ? undefined : scalarText(value);
      if (text && fields.length < CONTEXT_FIELDS) fields.push(`${key}: ${capped(text, CONTEXT_VALUE)}`);
    }
  }
  fields.forEach((f, i) => add(f, 500 + i));
  const summary = scalarText(fm.summary);
  add(summary && capped(summary, CONTEXT_SUMMARY), 600);
  const t = isRecord(fm.temporal) ? fm.temporal : {};
  const when = (v: unknown) => (typeof v === "string" && v ? v : undefined);
  add(validityText({ ...(when(t.validFrom) ? { validFrom: when(t.validFrom) } : {}), ...(when(t.validUntil) ? { validUntil: when(t.validUntil) } : {}), ...(when(t.recordedAt) ? { recordedAt: when(t.recordedAt) } : {}) }), 300);
  const seen = new Set<string>();
  const rels = [...related]
    .filter((r) => r.title && r.type)
    .sort(bySpecificity<RelatedTitle>((r) => r.title))
    .filter((r) => {
      const key = `${r.type}\n${r.direction}\n${r.title}`;
      return seen.has(key) ? false : (seen.add(key), true);
    })
    .slice(0, CONTEXT_RELATIONSHIPS);
  rels.forEach((r, i) => add(`${r.type} ${r.direction === "outgoing" ? "→" : "←"} ${capped(flat(r.title), CONTEXT_TITLE)}`, 150 + i));
  const line = () => [head, ...parts.map((p) => p.text)].filter(Boolean).join(" | ");
  while (line().length > CONTEXT_LINE_MAX && parts.length) {
    let worst = 0;
    for (let i = 1; i < parts.length; i++) if (parts[i]!.drop > parts[worst]!.drop) worst = i;
    parts.splice(worst, 1);
  }
  return capped(line(), CONTEXT_LINE_MAX);
}

// --- keyword ranking -----------------------------------------------------------------

const WORD = /[\p{L}\p{N}\p{M}]+(?:[-_./:][\p{L}\p{N}\p{M}]+)*/gu;
const JOINER = /[-_./:]/;
/** Scripts written without spaces between words: a run of them is also indexed as pairs of characters. */
const UNSPACED = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]+$/u;
/** An identifier with more parts than this is indexed whole and by part, not by every run of parts. */
const MAX_RUN_PARTS = 6;

/**
 * The terms of a text: Unicode NFKC, lower case, then every run of letters,
 * digits and marks. An identifier whose parts are joined by `-`, `_`, `.`,
 * `/` or `:` gives itself whole (its joiners written as `-`), each part, and
 * each run of neighbouring parts, so `CON-P-92` is found by `CON-P-92`, by
 * `P-92` and by `92`. No stemming and no stop list: a word matches itself.
 */
export function tokenize(text: string): string[] {
  const out: string[] = [];
  for (const m of text.normalize("NFKC").toLowerCase().matchAll(WORD)) {
    const parts = m[0].split(JOINER).filter(Boolean);
    for (const part of parts) {
      out.push(part);
      if (part.length > 2 && UNSPACED.test(part)) {
        const chars = [...part];
        for (let i = 0; i + 1 < chars.length; i++) out.push(chars[i]! + chars[i + 1]!);
      }
    }
    if (parts.length < 2) continue;
    out.push(parts.join("-"));
    if (parts.length > MAX_RUN_PARTS) continue;
    for (let size = 2; size < parts.length; size++) for (let i = 0; i + size <= parts.length; i++) out.push(parts.slice(i, i + size).join("-"));
  }
  return out;
}

export interface KeywordDoc {
  /** What names the document in a ranking. */
  key: string;
  title: string;
  /** The concept's context line; empty when context lines are not indexed. */
  context: string;
  body: string;
}

/** BM25's saturation and length normalisation, and how much a term counts in each field. */
export const BM25_K1 = 1.2;
export const BM25_B = 0.75;
export const FIELD_WEIGHTS = { title: 3, context: 2, body: 1 } as const;
const FIELDS = ["title", "context", "body"] as const;

export interface KeywordIndex {
  keys: string[];
  /** Per field, each document's length in terms, and the mean over the documents. */
  lengths: [Float64Array, Float64Array, Float64Array];
  mean: [number, number, number];
  /** Per term: document number, then its count in the title, the context line and the body, repeated. */
  postings: Map<string, number[]>;
}

/** An index of the documents' terms, held in memory. Nothing is written anywhere. */
export function buildKeywordIndex(docs: readonly KeywordDoc[]): KeywordIndex {
  const n = docs.length;
  const lengths: KeywordIndex["lengths"] = [new Float64Array(n), new Float64Array(n), new Float64Array(n)];
  const postings = new Map<string, number[]>();
  docs.forEach((doc, d) => {
    const counts = new Map<string, [number, number, number]>();
    FIELDS.forEach((field, f) => {
      const terms = tokenize(doc[field]);
      lengths[f]![d] = terms.length;
      for (const term of terms) {
        let c = counts.get(term);
        if (!c) counts.set(term, (c = [0, 0, 0]));
        c[f]!++;
      }
    });
    for (const [term, c] of counts) {
      const list = postings.get(term);
      if (list) list.push(d, c[0], c[1], c[2]);
      else postings.set(term, [d, c[0], c[1], c[2]]);
    }
  });
  const mean = lengths.map((l) => (n ? l.reduce((a, b) => a + b, 0) / n : 0)) as KeywordIndex["mean"];
  return { keys: docs.map((d) => d.key), lengths, mean, postings };
}

export interface KeywordHit {
  key: string;
  score: number;
}

/**
 * The documents that share a term with the query, best first by BM25F: per
 * term, the counts in the three fields are weighted, normalised by each
 * field's length against its mean, summed, and saturated; the term's weight
 * is ln(1 + (N − n + 0.5) / (n + 0.5)) for a term in n of N documents. Ties
 * go by key. `allow` leaves documents out before the list is cut to `limit`.
 */
export function keywordRank(index: KeywordIndex, query: string, opts: { limit?: number; allow?: (key: string) => boolean } = {}): KeywordHit[] {
  const n = index.keys.length;
  const scores = new Float64Array(n);
  const weights = FIELDS.map((f) => FIELD_WEIGHTS[f]);
  for (const term of new Set(tokenize(query))) {
    const list = index.postings.get(term);
    if (!list) continue;
    const df = list.length / 4;
    const idf = Math.log(1 + (n - df + 0.5) / (df + 0.5));
    for (let i = 0; i < list.length; i += 4) {
      const d = list[i]!;
      let tf = 0;
      for (let f = 0; f < 3; f++) {
        const count = list[i + 1 + f]!;
        if (count) tf += (weights[f]! * count) / (1 - BM25_B + (BM25_B * index.lengths[f]![d]!) / index.mean[f]!);
      }
      scores[d]! += (idf * tf) / (BM25_K1 + tf);
    }
  }
  const out: KeywordHit[] = [];
  for (let d = 0; d < n; d++) if (scores[d]! > 0 && (!opts.allow || opts.allow(index.keys[d]!))) out.push({ key: index.keys[d]!, score: scores[d]! });
  out.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));
  return opts.limit === undefined ? out : out.slice(0, opts.limit);
}

/** The longest passage given for a concept only the keyword ranking found. */
export const KEYWORD_PASSAGE = 600;

export interface KeywordPassage {
  text: string;
  /** The heading the paragraph is under, when it is under one. */
  heading?: string;
  /** First line of the paragraph in the body; the body's first line is 1. */
  startLine: number;
}

/**
 * The paragraph of a body that holds the most of the query's terms, the
 * first such when several hold as many; undefined when none holds any (the
 * concept matched in its title or its context line).
 */
export function keywordPassage(body: string, query: string): KeywordPassage | undefined {
  const wanted = new Set(tokenize(query));
  if (!wanted.size) return undefined;
  const lines = body.split("\n");
  // Held in an object: both are set from the closure below.
  const state: { heading?: string; best?: KeywordPassage; hits: number } = { hits: 0 };
  let para: string[] = [];
  let start = 0;
  const close = () => {
    if (para.length) {
      const text = flat(para.join(" "));
      let hits = 0;
      for (const term of new Set(tokenize(text))) if (wanted.has(term)) hits++;
      if (hits > state.hits) {
        state.hits = hits;
        state.best = { text: capped(text, KEYWORD_PASSAGE), ...(state.heading ? { heading: state.heading } : {}), startLine: start };
      }
    }
    para = [];
  };
  lines.forEach((raw, i) => {
    const h = /^#{1,6}\s+(.*?)\s*#*\s*$/.exec(raw.trim());
    if (h || !raw.trim()) {
      close();
      if (h) state.heading = h[1];
      return;
    }
    if (!para.length) start = i + 1;
    para.push(raw);
  });
  close();
  return state.best;
}

// --- fusion --------------------------------------------------------------------------

/** The constant of reciprocal rank fusion: a document at rank r of a list adds 1 / (RRF_K + r). */
export const RRF_K = 60;

export interface Fused {
  key: string;
  /** The sum over the lists of 1 / (k + rank). */
  score: number;
  /** The document's rank in each list, from 1; undefined where a list does not have it. */
  ranks: Array<number | undefined>;
}

/**
 * Reciprocal rank fusion of ranked lists of keys, best first. A key's score
 * is the sum of 1 / (k + rank) over the lists that have it. Equal scores go
 * by the better rank in the first list, then the next, then by key, so two
 * documents each found by one list alone at the same rank come out with the
 * first list's ahead.
 */
export function fuseRanks(lists: ReadonlyArray<readonly string[]>, k = RRF_K): Fused[] {
  const byKey = new Map<string, Fused>();
  lists.forEach((list, l) => {
    let rank = 0;
    for (const key of list) {
      let f = byKey.get(key);
      if (!f) byKey.set(key, (f = { key, score: 0, ranks: lists.map(() => undefined) }));
      // A key listed twice counts at its first place.
      if (f.ranks[l] !== undefined) continue;
      rank++;
      f.ranks[l] = rank;
      f.score += 1 / (k + rank);
    }
  });
  const place = (r: number | undefined) => r ?? Number.POSITIVE_INFINITY;
  return [...byKey.values()].sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    for (let l = 0; l < lists.length; l++) if (place(a.ranks[l]) !== place(b.ranks[l])) return place(a.ranks[l]) - place(b.ranks[l]);
    return a.key.localeCompare(b.key);
  });
}

// --- one hop of relationships ----------------------------------------------------------

/** Results of a page that get their neighbours attached: the first this many. */
export const EXPAND_HITS = 5;
/** Neighbours attached to one result at most. */
export const EXPAND_NEIGHBOURS = 4;
/** Characters of a neighbour's text. */
export const EXPAND_TEXT = 300;

export interface RelatedEdge {
  type: string;
  direction: RelatedDirection;
  /** The concept at the other end. */
  path: string;
}

export interface Related extends RelatedEdge {
  /** The neighbour's summary, or the opening of its body. Absent when it has neither, or is itself a result of the page. */
  text?: string;
  /** The neighbour is itself a result of the page: its number there, from 1. Its text is with that result. */
  also?: number;
}

export interface ExpansionSource {
  /** A concept's typed relationships, one hop, both directions, to concepts that exist. */
  edges(path: string): RelatedEdge[];
  /** A neighbour's text, already cut to length. */
  text(path: string): string | undefined;
  /** Whether a concept holds at the instant asked about: not expired, not superseded, not yet to begin. */
  current(path: string): boolean;
}

/**
 * For the first EXPAND_HITS results of a page, the concepts one typed
 * relationship away, at most EXPAND_NEIGHBOURS each: the most specific
 * relationship types first, a relationship the result declares before one
 * declared to it, then by type and path. A neighbour reached by several
 * relationships is listed once, by the first of them. Neighbours that do not
 * hold at the instant are left out. A neighbour that is itself a result of
 * the page is marked with its number and carries no text. `paths` are the
 * page's results in order (undefined for one that is not in the vault) and
 * `offset` is how many results came before the page. The answer has one list
 * per result, empty beyond the cap.
 */
export function expandRows(paths: ReadonlyArray<string | undefined>, source: ExpansionSource, opts: { offset?: number; hits?: number; neighbours?: number } = {}): Related[][] {
  const position = new Map<string, number>();
  paths.forEach((p, i) => {
    if (p !== undefined && !position.has(p)) position.set(p, (opts.offset ?? 0) + i + 1);
  });
  const hits = opts.hits ?? EXPAND_HITS;
  const most = opts.neighbours ?? EXPAND_NEIGHBOURS;
  return paths.map((path, i) => {
    if (path === undefined || i >= hits) return [];
    const out: Related[] = [];
    const seen = new Set<string>([path]);
    for (const e of [...source.edges(path)].sort(bySpecificity<RelatedEdge>((x) => x.path))) {
      if (out.length >= most) break;
      if (seen.has(e.path)) continue;
      seen.add(e.path);
      if (!source.current(e.path)) continue;
      const also = position.get(e.path);
      if (also !== undefined) {
        out.push({ type: e.type, direction: e.direction, path: e.path, also });
        continue;
      }
      const text = source.text(e.path);
      out.push({ type: e.type, direction: e.direction, path: e.path, ...(text ? { text } : {}) });
    }
    return out;
  });
}
