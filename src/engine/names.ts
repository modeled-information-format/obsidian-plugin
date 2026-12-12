// Finding a concept by a name that is only roughly right: a typing slip, the
// words in another order, an accent left off, a code written without its
// dashes. Names are compared after normalisation, word by word, with edit
// distance for near misses. Pure and deterministic: no vector store and no
// model, so the same name gives the same candidates on every device.

/** Where a name of a concept comes from. */
export type NameKind = "title" | "code" | "entity-name" | "referenced-entity";

export interface NameSource {
  kind: NameKind;
  /** The name as written. */
  text: string;
}

export interface NameCandidate {
  /** What identifies the concept to the caller. */
  key: string;
  names: NameSource[];
}

export type NameHow = "exact" | "code" | "words" | "close";

export interface NameMatch {
  key: string;
  /** 0 to 1; 1 is the same name after normalisation. */
  score: number;
  /** The name that matched best, where it comes from, and how it matched. */
  kind: NameKind;
  text: string;
  how: NameHow;
}

/** Candidates below this are not returned. */
export const NAME_MIN_SCORE = 0.5;
/** A word of the name matches a word of a candidate when their likeness is at least this. */
export const NAME_WORD_LIKENESS = 0.72;
/** What each kind of name counts for: a concept's own title in full, a name it only refers to for less. */
export const NAME_KIND_WEIGHT: Record<NameKind, number> = { title: 1, code: 1, "entity-name": 0.97, "referenced-entity": 0.8 };

const MARKS = /\p{M}+/gu;
const NOT_WORD = /[^\p{L}\p{N}]+/gu;
/** An identifier: letters and digits joined by dashes, dots, slashes, underscores or colons, with a digit in it. */
const CODE = /[\p{L}\p{N}]+(?:[-_./:][\p{L}\p{N}]+)+|\p{L}+\p{N}+[\p{L}\p{N}]*|\p{N}+\p{L}+[\p{L}\p{N}]*/gu;

/** Lower case, compatibility forms folded, accents removed, everything that is not a letter or digit a single space. */
export function normalizeName(text: string): string {
  return text.normalize("NFKD").replace(MARKS, "").toLowerCase().replace(NOT_WORD, " ").trim();
}

/** A code as it compares: its letters and digits alone, so "CON-P-92", "con p 92" and "CONP92" are one. */
export const squashCode = (text: string) => normalizeName(text).replace(/ /g, "");

/** The identifiers in a text, as written: "CON-P-92", "v2.1", "RFC7231". Only ones that hold a digit. */
export function codesIn(text: string): string[] {
  return [...new Set([...text.normalize("NFKC").matchAll(CODE)].map((m) => m[0]).filter((c) => /\p{N}/u.test(c)))];
}

/** Edit distance with neighbouring letters swapped counted as one edit; gives up (returns `max` + 1) past `max`. */
export function editDistance(a: string, b: string, max = Infinity): number {
  const s = [...a];
  const t = [...b];
  if (Math.abs(s.length - t.length) > max) return max + 1;
  if (!s.length) return t.length;
  if (!t.length) return s.length;
  let before: number[] = [];
  let prev = Array.from({ length: t.length + 1 }, (_, j) => j);
  for (let i = 1; i <= s.length; i++) {
    const row = [i];
    let least = i;
    for (let j = 1; j <= t.length; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) v = Math.min(v, before[j - 2]! + 1);
      row.push(v);
      if (v < least) least = v;
    }
    if (least > max) return max + 1;
    before = prev;
    prev = row;
  }
  return prev[t.length]!;
}

/** How alike two words are, 0 to 1: 1 the same, a prefix of four letters or more counted by how much of the word it covers, else by edit distance. */
export function wordLikeness(a: string, b: string): number {
  if (a === b) return 1;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const longLength = [...long].length;
  const shortLength = [...short].length;
  // Digits are exact or nothing: "92" is not "93".
  if (/^\p{N}+$/u.test(a) || /^\p{N}+$/u.test(b)) return 0;
  if (shortLength >= 4 && long.startsWith(short)) return Math.max(0.8, shortLength / longLength);
  const allowed = longLength <= 3 ? 0 : longLength <= 6 ? 1 : longLength <= 11 ? 2 : 3;
  const d = editDistance(a, b, allowed);
  return d > allowed ? 0 : 1 - d / longLength;
}

interface Scored {
  score: number;
  how: NameHow;
}

/** How well a wanted name matches one name of a candidate, before the kind of name is weighed. */
function scoreName(want: string, wantWords: string[], wantCodes: string[], name: NameSource): Scored {
  const have = normalizeName(name.text);
  if (!have) return { score: 0, how: "close" };
  if (have === want) return { score: 1, how: "exact" };
  if (name.kind === "code") {
    const code = squashCode(name.text);
    if (wantCodes.includes(code)) return { score: 0.96, how: "code" };
    // The code written with spaces, or run together, anywhere in the wanted name: a run of its words that spells the code.
    for (let i = 0; i < wantWords.length; i++) {
      let run = "";
      for (let j = i; j < wantWords.length && run.length < code.length; j++) {
        run += wantWords[j]!;
        if (run === code) return { score: 0.96, how: "code" };
      }
    }
    return { score: 0, how: "code" };
  }
  const haveWords = have.split(" ");
  // Each wanted word against the candidate's words, a candidate word used once, best pairs first.
  const pairs: Array<{ w: number; h: number; like: number }> = [];
  wantWords.forEach((w, wi) => haveWords.forEach((h, hi) => {
    const like = wordLikeness(w, h);
    if (like >= NAME_WORD_LIKENESS) pairs.push({ w: wi, h: hi, like });
  }));
  pairs.sort((a, b) => b.like - a.like || a.w - b.w || a.h - b.h);
  const usedW = new Set<number>();
  const usedH = new Set<number>();
  let sum = 0;
  let inexact = false;
  for (const p of pairs) {
    if (usedW.has(p.w) || usedH.has(p.h)) continue;
    usedW.add(p.w);
    usedH.add(p.h);
    sum += p.like;
    if (p.like < 1) inexact = true;
  }
  // How much of the wanted name was found, and how much of the candidate's name it accounts for.
  const found = sum / wantWords.length;
  const covered = usedH.size / haveWords.length;
  const words = found * (0.75 + 0.25 * covered);
  // The whole names as one string, for a slip that runs words together or splits one.
  const joinedWant = want.replace(/ /g, "");
  const joinedHave = have.replace(/ /g, "");
  const longest = Math.max([...joinedWant].length, [...joinedHave].length);
  const allowed = Math.min(3, Math.floor(longest / 5));
  const d = editDistance(joinedWant, joinedHave, allowed);
  const whole = d > allowed ? 0 : 0.97 * (1 - d / longest);
  if (whole > words) return { score: whole, how: d === 0 ? "words" : "close" };
  return { score: words, how: inexact || found < 1 ? "close" : "words" };
}

const round = (n: number) => Math.round(n * 1000) / 1000;

/**
 * The candidates a name most likely means, best first. A candidate's score is
 * that of its best name: the same name scores 1, a code found in the name
 * just below, then names by how many of the wanted words they hold (in any
 * order, each allowed a small slip) and how much of the name those words
 * account for. A name a concept only refers to counts for less than its own
 * title. Ties go to the candidate whose matching name is shorter, then by
 * that name, then by key, so the order never depends on the order given.
 */
export function matchNames(name: string, candidates: Iterable<NameCandidate>, opts: { limit?: number; min?: number } = {}): NameMatch[] {
  const want = normalizeName(name);
  if (!want) return [];
  const wantWords = want.split(" ");
  const wantCodes = codesIn(name).map(squashCode);
  const min = opts.min ?? NAME_MIN_SCORE;
  const out: NameMatch[] = [];
  for (const c of candidates) {
    let best: NameMatch | undefined;
    for (const n of c.names) {
      const s = scoreName(want, wantWords, wantCodes, n);
      const score = round(s.score * NAME_KIND_WEIGHT[n.kind]);
      if (score < min) continue;
      if (!best || score > best.score || (score === best.score && (n.text.length < best.text.length || (n.text.length === best.text.length && n.text < best.text)))) best = { key: c.key, score, kind: n.kind, text: n.text, how: s.how };
    }
    if (best) out.push(best);
  }
  out.sort((a, b) => b.score - a.score || a.text.length - b.text.length || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return opts.limit === undefined ? out : out.slice(0, opts.limit);
}
