// Claims against their sources. Three readings of a bundle's text, each from
// what the documents state and never from similarity:
//   - checkClaims: lines whose figures or dates the concepts they cite do not state,
//     and citations that the text and the frontmatter disagree on;
//   - dependentLines: lines in other concepts that rest on a statement that changed;
//   - statedRelationship: the typed relationship a concept's own text states for a link.

import type { BundleConcept, BundleIndex } from "./bundle";
import type { Frontmatter } from "./convert";
import { resolveTarget } from "./relationships";

export type ClaimProblemKind = "figure" | "date" | "citation-not-linked" | "citation-not-listed";

export const CLAIM_PROBLEM_TEXT: Record<ClaimProblemKind, string> = {
  figure: "states a figure no cited passage states",
  date: "states a date no cited concept states",
  "citation-not-linked": "a URL in citations that the text links nowhere",
  "citation-not-listed": "a URL the text links that citations lacks",
};

export interface ClaimProblem {
  /** Bundle path of the concept the line is in. */
  path: string;
  kind: ClaimProblemKind;
  /** 0-based line in the concept's body; absent for a citation problem. */
  line?: number;
  /** The line, or the URL. */
  text: string;
  /** The figures or dates no cited concept states. */
  missing?: string[];
  /** Bundle paths of the concepts the line cites. */
  sources?: string[];
}

/**
 * A line whose figures or dates the concepts it links do not state, and which names, by a source tag, an outside
 * source the concept itself lists with a web address. The check cannot read that source, so the line is neither
 * borne out nor wrong: it is reported apart from the problems, for a reader to hold to the page it names.
 */
export interface UnverifiableLine {
  /** Bundle path of the concept the line is in. */
  path: string;
  /** 0-based line in the concept's body. */
  line: number;
  text: string;
  /** The figures and dates the linked concepts do not state. */
  missing: string[];
  /** The source tags the line, or the heading over it, names, each with the address the concept lists for it. */
  outside: Array<{ tag: string; url: string }>;
  /** Bundle paths of the concepts the line links. */
  sources: string[];
}

export interface ClaimReport {
  /** Concepts read. */
  concepts: number;
  /** Lines that cite a concept, and so were checked. */
  lines: number;
  problems: ClaimProblem[];
  /** Lines that rest on an outside source the check cannot read. */
  unverifiable: UnverifiableLine[];
}

export interface DependentLine {
  /** Bundle path of the concept the line is in. */
  path: string;
  /** 0-based line in that concept's body. */
  line: number;
  text: string;
  /** The old statement it rests on. */
  rests_on: string;
  /** Why: it cites the changed concept (or one that concept supersedes), or a source the old statement cites. */
  via: "cites-changed-concept" | "cites-same-source";
  /** Bundle paths of the cited concepts the two have in common. */
  shared_sources: string[];
  /** The figures and dates the two have in common. */
  shared_figures: string[];
}

const STOP = new Set(
  ("a an the and or but if of to in on for with by at from as is are was were be been being this that these those it its we our you your they their " +
    "he she his her i me my not no yes ok okay so then than there here when where who what which why how all any each has have had will would can could " +
    "should may might must also into over under about after before between per via more most less some such only same other " +
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august september october november december " +
    "today tomorrow yesterday week month year note notes source sources summary section see").split(" "),
);
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const RELATIVE_DAY = /\b(?:today|tomorrow|yesterday|tonight|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next week|this week|last week|end of (?:the )?(?:day|week|month))\b/i;
// No lookbehind: Obsidian still runs on iOS versions that cannot parse one.
const FIGURE = /(?:^|[^\w.])\$?(\d+(?:\.\d+)?)(?=\s*(?:%|x\b|×|percent|k\b|K\b|M\b|B\b|bn\b)|(?![\w]))/g;
const UNIT_AFTER = /^\s*(?:%|x\b|×|percent)/;
const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/g;
const FILE_NAME = /[\w/&'-]+(?:\.[\w&'-]+)*\.(?:md|markdown|pdf|json|ya?ml|csv|tsv|txt|png|jpe?g|gif|svg|html?|docx?|xlsx?|pptx?)\b/gi;
const WIKI = /(!?)\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
const MD_LINK = /(!?)\[(?:[^\]]*)\]\(\s*(<[^>]*>|[^)\s]+)(?:\s+"[^"]*")?\s*\)/g;
const URL = /https?:\/\/[^\s<>\]"'`]+/g;
const MIRROR_HEADING = /^#{1,6}\s+(Relationships|Citations)\s*$/;

const thousands = (s: string) => s.replace(/(\d),(?=\d{3})/g, "$1");
/** A URL without what the sentence around it added: closing punctuation, and a ")" that no "(" inside the URL opens. */
function trimUrl(u: string): string {
  for (;;) {
    const cut = u.replace(/[/.,;:!?*_]+$/, "");
    const open = cut.split("(").length;
    const closed = cut.split(")").length;
    const next = cut.endsWith(")") && closed > open ? cut.slice(0, -1) : cut;
    if (next === u) return u;
    u = next;
  }
}

/** The URLs a text links. Code, fenced or inline, and comments are not the text. */
function textUrls(text: string): Set<string> {
  let fence = false;
  const lines = text.split("\n").filter((l) => {
    const mark = /^\s*(?:```|~~~)/.test(l);
    if (mark) fence = !fence;
    return !mark && !fence;
  });
  const prose = lines.join("\n").replace(/`[^`\n]*`/g, " ").replace(/%%[\s\S]*?%%/g, " ");
  return new Set((prose.match(URL) ?? []).map(trimUrl));
}

/** A line with what stands for a link, an address or a comment taken out: what is left is the claim's own words. */
const proseOf = (line: string) =>
  line
    .replace(/!?\[\[[^\]]*\]\]/g, " ")
    .replace(/(!?)\[([^\]]*)\]\([^)]*\)/g, " ")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/%%.*?%%/g, " ")
    .replace(/`[^`]*`/g, " ");

/** Content words of a text, cut to five letters so that inflections of a word compare equal. */
export function contentStems(text: string): Set<string> {
  const out = new Set<string>();
  for (const w of text.toLowerCase().match(/\p{L}[\p{L}-]{3,}/gu) ?? []) if (!STOP.has(w)) out.add(w.slice(0, 5));
  return out;
}

/**
 * The figures and dates a line asserts: numbers with a unit, numbers of two or more digits, and ISO dates.
 * Ids, link text, URLs, code, timestamps, versions, file names, a list item's leading date, and locators
 * ("page 3", "lines 12-14", "§5.4") are not figures.
 */
export function lineFigures(line: string): { figures: string[]; dates: string[] } {
  let s = proseOf(line).replace(/\[[a-z_-]+::[^\]]*\]/gi, " ");
  s = s.replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(?:\d{4}-\d{2}-\d{2}\s)?/, " ");
  // A reference label that opens an entry of a numbered source list ("[23] Kit: …") numbers the entry; it is not a figure.
  s = s.replace(/^\s*\[\d+\]\s+/, " ");
  s = s.replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, " ");
  s = s.replace(/\b\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?/g, (m) => m.slice(0, 10));
  s = s.replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, " ");
  s = s.replace(FILE_NAME, " ");
  s = s.replace(/§\s?\d+(?:\.\d+)*/g, " ");
  s = s.replace(/\b(?:lines?|L|rows?|slides?|pages?|p\.|pp\.|sections?|chapters?|steps?|figures?|fig\.|tables?|appendix|phases?|versions?|levels?|v)\s?\d+(?:\.\d+)*(?:\s*[-–/]\s*\d+(?:\.\d+)*|\s*(?:to|and|or|,)\s*\d+(?:\.\d+)*(?!\d)(?!\s+(?!(?:of|in|on|and|or|to)\b)\p{L}))*/giu, " ");
  s = s.replace(/\bv?\d+\.\d+\.\d+[\w.+-]*/g, " ");
  // An identifier: capital-led parts joined by hyphens, ending in or holding a number ("CON-P-92", "EXP-2026-03").
  s = s.replace(/\b[A-Z][A-Za-z0-9]*(?:-[A-Za-z0-9]+)+\b/g, (m) => (/\d/.test(m) ? " " : m));
  s = s.replace(/\b(?:Q[1-4]|P\d+[DWMY])\b/g, " ");
  s = thousands(s);
  const dates = s.match(ISO_DATE) ?? [];
  s = s.replace(ISO_DATE, " ");
  const figures: string[] = [];
  for (const m of s.matchAll(FIGURE)) {
    const n = m[1]!;
    if (n.length > 1 || UNIT_AFTER.test(s.slice(m.index + m[0].length))) figures.push(n);
  }
  return { figures, dates };
}

/** Resolves what a line links to the concepts of a bundle. */
export class LinkResolver {
  private readonly byName = new Map<string, string[]>();

  constructor(private readonly index: BundleIndex) {
    for (const path of index.concepts.keys()) {
      const name = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "").toLowerCase();
      this.byName.set(name, [...(this.byName.get(name) ?? []), path]);
    }
  }

  /** A wiki link's target, as Obsidian reads it: a path, or a file name wherever it is (the shortest path when several carry it). */
  wiki(target: string, from: string): string | undefined {
    const t = target.trim().replace(/\.md$/i, "");
    if (!t) return undefined;
    const direct = [`${t.replace(/^\/+/, "")}.md`, resolveTarget(`${t}.md`, from).bundlePath].find((p) => p && this.index.concepts.has(p));
    if (direct) return direct;
    const named = this.byName.get(t.slice(t.lastIndexOf("/") + 1).toLowerCase()) ?? [];
    const under = t.includes("/") ? named.filter((p) => p.toLowerCase().endsWith(`${t.toLowerCase()}.md`)) : named;
    return [...under].sort((a, b) => a.length - b.length || a.localeCompare(b))[0];
  }

  /** A markdown link's target: a bundle or relative path, or a concept's urn. */
  markdown(target: string, from: string): string | undefined {
    const r = resolveTarget(target, from);
    if (r.kind === "concept-urn") return r.id ? this.index.byId.get(r.id) : undefined;
    return r.kind === "path" && r.bundlePath && this.index.concepts.has(r.bundlePath) ? r.bundlePath : undefined;
  }

  /** The other concepts a line links, with where each link starts; an embedded image or note is not a citation. */
  links(line: string, from: string): Array<{ path: string; at: number; end: number }> {
    const out: Array<{ path: string; at: number; end: number }> = [];
    for (const m of line.matchAll(WIKI)) {
      const p = m[1] ? undefined : this.wiki(m[2]!, from);
      if (p && p !== from) out.push({ path: p, at: m.index, end: m.index + m[0].length });
    }
    for (const m of line.matchAll(MD_LINK)) {
      const p = m[1] ? undefined : this.markdown(m[2]!, from);
      if (p && p !== from) out.push({ path: p, at: m.index, end: m.index + m[0].length });
    }
    return out.sort((a, b) => a.at - b.at);
  }

  sources(line: string, from: string): string[] {
    return [...new Set(this.links(line, from).map((l) => l.path))];
  }
}

/**
 * A body's lines of prose, with their 0-based numbers. Left out: headings, embeds, comments, fenced code, and the
 * Relationships and Citations sections, which mirror the frontmatter and are not the document's own statements.
 */
export function proseLines(body: string): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  let fence = false;
  let mirror = 0;
  body.split("\n").forEach((text, line) => {
    if (/^\s*(```|~~~)/.test(text)) {
      fence = !fence;
      return;
    }
    if (fence) return;
    const h = /^(#{1,6})\s/.exec(text);
    if (h) {
      mirror = MIRROR_HEADING.test(text.trim()) ? h[1]!.length : mirror && h[1]!.length > mirror ? mirror : 0;
      return;
    }
    if (mirror || !text.trim() || /^\s*(?:!\[|%%)/.test(text) || /^\s*\|?[\s:|-]+\|?\s*$/.test(text)) return;
    out.push({ line, text });
  });
  return out;
}

interface Evidence {
  passages: string[];
  text: string;
  /** The date the concept is about, YYYY-MM-DD, when it has one. */
  when: string;
}

const dateOf = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}/.test(v) ? v.slice(0, 10) : v instanceof Date && !Number.isNaN(v.getTime()) ? v.toISOString().slice(0, 10) : "");
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

function evidenceOf(c: BundleConcept): Evidence {
  const fm = c.frontmatter;
  // Each top-level frontmatter field is a passage of its own, so a figure in one field is not read against another's words.
  const fields = Object.entries(fm).map(([k, v]) => `${k}: ${typeof v === "string" ? v : (JSON.stringify(v) ?? "")}`);
  const passages = [...c.body.split("\n"), ...fields].map(thousands);
  const name = c.path.slice(c.path.lastIndexOf("/") + 1);
  const when = dateOf(fm.date) || dateOf(obj(fm.entity).date) || (/^\d{4}-\d{2}-\d{2}/.exec(name)?.[0] ?? "") || dateOf(obj(fm.temporal).validFrom) || dateOf(fm.created);
  return { passages, text: passages.join("\n"), when };
}

function dateStated(iso: string, ev: Evidence): boolean {
  if (ev.text.includes(iso) || iso === ev.when) return true;
  const [, m, d] = iso.split("-");
  const month = MONTHS[Number(m) - 1];
  if (!month) return false;
  const day = String(Number(d));
  const mon = `(?:${month}|${month.slice(0, 3)})`;
  if (new RegExp(`\\b(?:${day}(?:st|nd|rd|th)?\\s+(?:of\\s+)?${mon}\\b|${mon}\\.?\\s+${day}(?:st|nd|rd|th)?\\b)`, "i").test(ev.text)) return true;
  // A date worked out from "Thursday" or "next week" in a dated source, within two weeks of that source's date.
  if (ev.when && RELATIVE_DAY.test(ev.text)) {
    const days = Math.abs(Date.parse(iso) - Date.parse(ev.when)) / 86_400_000;
    return Number.isFinite(days) && days <= 14;
  }
  return false;
}

/** A figure as a passage states it: the number itself, not the tail of a decimal, a clock time or a date. */
const figureIn = (f: string) => new RegExp(`(?:^|[^\\d.:])${f.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\d:]|\\.\\d)`);
/** A passage with its dates and clock times taken out, so that "30" is not read out of "2026-10-30". */
const withoutDates = (text: string) => text.replace(/\b\d{4}-\d{2}-\d{2}(?:T[\d:.]+(?:Z|[+-]\d{2}:?\d{2})?)?/g, " ").replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, " ");

// --- outside sources a line names by tag ---------------------------------------------

/** A source tag: capital letters and digits, hyphen-joined, ending in a digit ("S3", "C-S1", "P-S23"). */
const TAG = /\b[A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*\d\b/g;
/** A list entry that defines a tag: the entry opens with it ("3. S3. Amazon Quick pricing …", "- [S3] …", "P-S23 …"). */
const TAG_ENTRY = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?\[?([A-Z][A-Z0-9]*(?:-[A-Z0-9]+)*\d)\]?[.:)]?\s/;

/** The tags a text names in parentheses: "(S3, S13)", "(console C-S1)", "(S41 and S32; S3 and S32)". */
function tagsIn(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\(([^()]*)\)/g)) out.push(...(m[1]!.match(TAG) ?? []));
  return out;
}

/**
 * The outside sources a concept defines by tag: each entry of its body that opens with a tag and gives a web address.
 * When the concept lists `citations`, the address must be one of them as well, so a tag stands only for a source the
 * concept declares. An entry that gives no address, such as one that links notes, defines no outside source: a line
 * that names it is held to the concepts it links, as any other.
 */
function outsideSources(c: BundleConcept): Map<string, string> {
  const cited = new Set<string>();
  for (const x of Array.isArray(c.frontmatter.citations) ? c.frontmatter.citations : []) {
    const url = obj(x).url;
    if (typeof url === "string" && /^https?:\/\//i.test(url)) cited.add(trimUrl(url));
  }
  const out = new Map<string, string>();
  for (const text of c.body.split("\n")) {
    const tag = TAG_ENTRY.exec(text)?.[1];
    if (!tag || out.has(tag)) continue;
    const url = [...textUrls(text)].find((u) => !cited.size || cited.has(u));
    if (url) out.set(tag, url);
  }
  return out;
}

/** Each prose line's tags from the headings over it: a heading that names a source tag names it for its section. */
function headingTags(body: string): Map<number, string[]> {
  const out = new Map<number, string[]>();
  const open: Array<{ level: number; tags: string[] }> = [];
  let fence = false;
  body.split("\n").forEach((text, line) => {
    if (/^\s*(```|~~~)/.test(text)) fence = !fence;
    const h = fence ? null : /^(#{1,6})\s+(.*)$/.exec(text);
    if (h) {
      const level = h[1]!.length;
      while (open.length && open.at(-1)!.level >= level) open.pop();
      open.push({ level, tags: tagsIn(h[2]!) });
      return;
    }
    const tags = open.flatMap((o) => o.tags);
    if (tags.length) out.set(line, tags);
  });
  return out;
}

/** Reads a bundle once and answers for any of its concepts. */
export class ClaimChecker {
  readonly links: LinkResolver;
  private readonly evidence = new Map<string, Evidence>();

  constructor(private readonly index: BundleIndex) {
    this.links = new LinkResolver(index);
  }

  private evidenceFor(path: string): Evidence {
    let e = this.evidence.get(path);
    if (!e) this.evidence.set(path, (e = evidenceOf(this.index.concepts.get(path)!)));
    return e;
  }

  /**
   * What a line states that the concepts it cites do not: a figure must stand in a passage of a cited concept that
   * shares a content word with the claim, so a figure lifted from another sentence does not pass; a date must be
   * stated by a cited concept. A line that labels its own arithmetic "(computed: …)" is exempt from the figure test.
   */
  line(text: string, from: string): { sources: string[]; figures: string[]; dates: string[] } {
    const sources = this.links.sources(text, from);
    if (!sources.length) return { sources, figures: [], dates: [] };
    const ev = sources.map((s) => this.evidenceFor(s));
    const { figures, dates } = lineFigures(text);
    const claim = contentStems(proseOf(text));
    const stated = (f: string) => {
      const pat = figureIn(f);
      // A year is stated by a date that holds it; any other figure is not.
      const year = /^(?:19|20)\d{2}$/.test(f);
      const hits = ev.flatMap((e) => e.passages.filter((p) => pat.test(year ? p : withoutDates(p))));
      return hits.length > 0 && (!claim.size || hits.some((p) => [...contentStems(p)].some((w) => claim.has(w))));
    };
    return {
      sources,
      figures: /\(computed\b/i.test(text) ? [] : [...new Set(figures.filter((f) => !stated(f)))].sort(),
      dates: [...new Set(dates.filter((d) => !ev.some((e) => dateStated(d, e))))].sort(),
    };
  }

  /**
   * One concept's problems, the lines that rest on an outside source, and how many of its lines cite a concept.
   *
   * A line that links a person or a living note as the contact for a fact, and takes the fact itself from a pricing
   * page or an administration console, is not wrong for the linked note's silence; nor can the check read the page.
   * So when a line names, in parentheses on the line or in a heading over it, a source tag that the concept defines
   * with a web address, what the linked concepts do not state is reported as unverifiable, not as a problem. The rule
   * stays strict: the linked concepts are still read, and whatever they do state passes as before; a tag the concept
   * does not define, or defines without an address, changes nothing; a line with no tag is held to what it links;
   * and the unverifiable lines are listed, each with the address it rests on, for a reader to check by hand.
   */
  concept(path: string): { lines: number; problems: ClaimProblem[]; unverifiable: UnverifiableLine[] } {
    const c = this.index.concepts.get(path);
    if (!c) return { lines: 0, problems: [], unverifiable: [] };
    const problems: ClaimProblem[] = [];
    const unverifiable: UnverifiableLine[] = [];
    let defined: Map<string, string> | undefined;
    let headed: Map<number, string[]> | undefined;
    let lines = 0;
    for (const { line, text } of proseLines(c.body)) {
      const r = this.line(text, path);
      if (!r.sources.length) continue;
      lines++;
      if (!r.figures.length && !r.dates.length) continue;
      defined ??= outsideSources(c);
      headed ??= headingTags(c.body);
      const outside = [...new Set([...tagsIn(text), ...(headed.get(line) ?? [])])].flatMap((tag) => {
        const url = defined!.get(tag);
        return url ? [{ tag, url }] : [];
      });
      if (outside.length) {
        unverifiable.push({ path, line, text: text.trim(), missing: [...r.figures, ...r.dates], outside, sources: r.sources });
        continue;
      }
      if (r.figures.length) problems.push({ path, kind: "figure", line, text: text.trim(), missing: r.figures, sources: r.sources });
      if (r.dates.length) problems.push({ path, kind: "date", line, text: text.trim(), missing: r.dates, sources: r.sources });
    }
    problems.push(...citationMismatches(path, c.frontmatter, c.body));
    return { lines, problems, unverifiable };
  }
}

/**
 * Where a concept's `citations` and its text disagree: a cited URL the text links nowhere, and a URL the text links
 * that `citations` lacks. A concept with no citations is not asked to list the URLs it links.
 */
export function citationMismatches(path: string, fm: Frontmatter, body: string): ClaimProblem[] {
  const cited = new Set<string>();
  for (const c of Array.isArray(fm.citations) ? fm.citations : []) {
    const url = obj(c).url;
    // Only a web address can be linked; a DOI or a shelf mark in `url` is not held to the text.
    if (typeof url === "string" && /^https?:\/\//i.test(url)) cited.add(trimUrl(url));
  }
  if (!cited.size) return [];
  // The Relationships section is the frontmatter's mirror; the rest of the body, a Citations section included, is the text.
  let mirror = false;
  const text = body
    .split("\n")
    .filter((l) => {
      const h = /^#{1,6}\s+(.*?)\s*$/.exec(l);
      if (h) mirror = h[1] === "Relationships";
      return !mirror;
    })
    .join("\n");
  const linked = textUrls(text);
  return [
    ...[...cited].filter((u) => !linked.has(u)).sort().map((u): ClaimProblem => ({ path, kind: "citation-not-linked", text: u })),
    ...[...linked].filter((u) => !cited.has(u)).sort().map((u): ClaimProblem => ({ path, kind: "citation-not-listed", text: u })),
  ];
}

/** Check every concept of a bundle, or the ones named. */
export function checkClaims(index: BundleIndex, paths?: Iterable<string>): ClaimReport {
  const checker = new ClaimChecker(index);
  const out: ClaimReport = { concepts: 0, lines: 0, problems: [], unverifiable: [] };
  for (const path of paths ?? [...index.concepts.keys()].sort()) {
    if (!index.concepts.has(path)) continue;
    const r = checker.concept(path);
    out.concepts++;
    out.lines += r.lines;
    out.problems.push(...r.problems);
    out.unverifiable.push(...r.unverifiable);
  }
  return out;
}

/**
 * The lines in other concepts that rest on a statement of the concept at `path` that was replaced or removed.
 * A line rests on an old statement when both cite the same concept, or the line cites the changed concept itself
 * (or one it supersedes, since a line written against the earlier record still stands on this fact), and the two
 * share a figure or date and a content word, or three content words.
 */
export function dependentLines(index: BundleIndex, path: string, oldLines: readonly string[]): DependentLine[] {
  const links = new LinkResolver(index);
  // The changed concept and every concept it supersedes, at any depth: one line of record.
  const self = new Set([path]);
  for (const todo = [path]; todo.length; ) {
    for (const e of index.outgoing.get(todo.pop()!) ?? []) {
      if (e.type === "supersedes" && e.resolved && !self.has(e.resolved)) {
        self.add(e.resolved);
        todo.push(e.resolved);
      }
    }
  }
  const olds = oldLines.flatMap((raw) => {
    const text = raw.trim();
    if (!text || /^#{1,6}\s/.test(text)) return [];
    const { figures, dates } = lineFigures(text);
    return [{ text, sources: new Set(links.sources(text, path)), figures: new Set([...figures, ...dates]), words: contentStems(proseOf(text)) }];
  });
  const found: DependentLine[] = [];
  if (!olds.length) return found;
  for (const c of [...index.concepts.values()].sort((a, b) => a.path.localeCompare(b.path))) {
    if (self.has(c.path)) continue;
    for (const { line, text } of proseLines(c.body)) {
      const mine = links.sources(text, c.path);
      if (!mine.length) continue;
      const { figures, dates } = lineFigures(text);
      const have = [...figures, ...dates];
      const words = contentStems(proseOf(text));
      for (const old of olds) {
        const direct = mine.filter((s) => self.has(s));
        const shared = mine.filter((s) => old.sources.has(s));
        if (!direct.length && !shared.length) continue;
        const figs = [...new Set(have.filter((f) => old.figures.has(f)))];
        const common = [...words].filter((w) => old.words.has(w)).length;
        if ((figs.length && common >= 1) || common >= 3) {
          found.push({ path: c.path, line, text: text.trim(), rests_on: old.text, via: direct.length ? "cites-changed-concept" : "cites-same-source", shared_sources: direct.length ? direct : shared, shared_figures: figs });
          break;
        }
      }
    }
  }
  return found;
}

/** The lines of `before` that `after` no longer holds, compared without surrounding space. */
export function removedLines(before: string, after: string): string[] {
  const kept = new Set(after.split("\n").map((l) => l.trim()));
  return proseLines(before).map((l) => l.text.trim()).filter((l) => !kept.has(l));
}

// --- the relationship a text states ------------------------------------------------

const NEGATION = /\b(?:not|no|never|neither|nor|without|cannot)\b|n't\b/i;
/** Where a clause ends. A table cell is a clause of its own. */
const CLAUSE_END = /;|\.(?:\s|$)|\?|!|\||, (?:while|but|so|which|and the|and this)\b|\bbut\b/g;
/** What may stand between the start of a clause and the relationship's name: nothing, or the document as subject. */
const AUXILIARY = "(?:(?:is|are|was|were|has|have|been|also|now|still|currently)\\s+)*";

/** What may stand between the relationship's name and the link it is about. */
const OBJECT_GAP = /^[\s,:*_]*(?:(?:and|or|the|a|an|its|both)\b[\s,:*_]*)*$/i;

/** A relationship type's name as it would be written in a sentence: "flows-to" matches "flows to", "flowing to", "flow to". */
function phrasePattern(name: string): RegExp | undefined {
  const words = name.slice(name.indexOf(":") + 1).toLowerCase().split(/[-_\s]+/).filter(Boolean);
  if (!words.length || !/^[a-z]+$/.test(words.join(""))) return undefined;
  const [verb, ...rest] = words as [string, ...string[]];
  let stem = /^(.{3,}?)(?:ing|ed|es|s)$/.exec(verb)?.[1] ?? verb;
  let head: string;
  if (stem.endsWith("e")) {
    stem = stem.slice(0, -1);
    head = `${stem}(?:e|es|ed|ing)`;
  } else head = `${stem}(?:e|s|es|ed|ing)?`;
  // A name followed by "by" is the passive: "superseded by X" states the reverse of "supersedes X".
  return new RegExp(`\\b${[head, ...rest].join("[\\s-]+")}\\b${rest.at(-1) === "by" ? "" : "(?!\\s+by\\b)"}`, "gi");
}

/** A concept's prose lines that link a concept, read once: a hub is asked about each of its links in turn. */
const LINKED_LINES = new WeakMap<BundleConcept, { text: string; all: ReturnType<LinkResolver["links"]> }[]>();
function linkedLines(links: LinkResolver, concept: BundleConcept) {
  let lines = LINKED_LINES.get(concept);
  if (!lines) {
    lines = proseLines(concept.body).flatMap(({ text }) => {
      const all = links.links(text, concept.path);
      return all.length ? [{ text, all }] : [];
    });
    LINKED_LINES.set(concept, lines);
  }
  return lines;
}

export interface StatedRelationship {
  type: string;
  /** The sentence or line that states it. */
  evidence: string;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The typed relationship a concept's own text states toward one concept it links, out of the types the ontology
 * offers for the pair. A type is stated when its name opens a clause, or follows only the document as its subject
 * ("it", "this rule", the document's title), is not negated or passive, and the link to the target follows before
 * the clause ends with nothing but other links and joining words between: "Flows to [Billing](billing.md)",
 * "This rule binds [[Ledger]] and [[Billing]]". A sentence whose subject is
 * something else ("the team assessed [[X]]") is a statement about that subject, not about this document. Two
 * different types stated for the same target are no statement: undefined. Nothing is read from the pair of
 * entity types or from likeness.
 */
export function statedRelationship(links: LinkResolver, concept: BundleConcept, target: string, options: readonly string[]): StatedRelationship | undefined {
  const patterns = options.flatMap((type) => {
    const re = phrasePattern(type);
    return re ? [{ type, re }] : [];
  });
  if (!patterns.length) return undefined;
  const title = typeof concept.frontmatter.title === "string" ? concept.frontmatter.title.trim().toLowerCase() : "";
  const subject = new RegExp(`^(?:(?:it|this\\s+[\\p{L}\\p{N}-]+${title ? `|${escapeRe(title).replace(/\s+/g, "\\s+")}` : ""})\\s+)?${AUXILIARY}$`, "u");
  const found = new Map<string, string>();
  for (const { text, all } of linkedLines(links, concept)) {
    if (!all.some((l) => l.path === target)) continue;
    // Punctuation inside a link is part of the link, not of the sentence.
    let plain = text;
    for (const l of all) plain = plain.slice(0, l.at) + "\uFFFC".repeat(l.end - l.at) + plain.slice(l.end);
    plain = plain.replace(/!?\[\[[^\]]*\]\]|!?\[[^\]]*\]\([^)]*\)/g, (m) => "\uFFFC".repeat(m.length));
    const ends = [...plain.matchAll(CLAUSE_END)].map((m) => ({ at: m.index, end: m.index + m[0].length }));
    for (const { type, re } of patterns) {
      for (const m of plain.matchAll(re)) {
        const start = m.index;
        const end = start + m[0].length;
        // A label ("Flows to: …") names the relationship for what follows it; any other colon opens a new clause.
        const from = Math.max(0, ...ends.filter((e) => e.end <= start).map((e) => e.end), ...[...plain.slice(0, start).matchAll(/:\s/g)].map((c) => c.index + c[0].length));
        const to = Math.min(plain.length, ...ends.filter((e) => e.at >= end).map((e) => e.at));
        const lead = plain.slice(from, start).replace(/[*_>#()]|^\s*(?:[-+]|\d+[.)])\s/g, " ").replace(/\s+/g, " ").trimStart().toLowerCase();
        // A denial before a colon still governs what follows it ("Not true: supersedes X"), and a question states nothing.
        const sentence = plain.slice(Math.max(0, ...ends.filter((e) => e.end <= start).map((e) => e.end)), start);
        if (plain[to] === "?" || NEGATION.test(sentence) || !subject.test(lead)) continue;
        // The link is the name's object: only other links, joining words and asides stand between them, so
        // "bound by the same rules as [X]" says nothing of X.
        const object = (l: { at: number }) => OBJECT_GAP.test(plain.slice(end, l.at).replace(/\uFFFC+/g, " ").replace(/\([^)]*\)/g, " "));
        if (all.some((l) => l.path === target && l.at >= end && l.at < to && object(l))) found.set(type, found.get(type) ?? text.trim());
      }
    }
  }
  if (found.size !== 1) return undefined;
  const [[type, evidence]] = [...found] as [[string, string]];
  return { type, evidence };
}
