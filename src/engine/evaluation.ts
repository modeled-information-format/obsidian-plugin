// A local evaluation of retrieval: a set of questions kept with the vault,
// each run through search at a fixed result count and scored against the
// concepts a person said answer it. Everything is counted, nothing is judged:
// recall, hit rate and reciprocal rank from concept ids, exact match from the
// text search returned, and for questions the vault does not answer, whether
// search returned nothing that looks like an answer. The search itself is
// handed in, so the same scoring serves any index and any settings.

import { idFromUrn } from "./cli";
import { loadYaml } from "./yaml11";

/** Bundle-relative path of the question file. */
export const QUESTIONS_FILE = ".mif/eval/questions.yaml";
/** Folder of saved runs, inside the bundle's device-local state. */
export const RUNS_DIR = "eval";
/** Results per question when neither the file nor the run says. */
export const DEFAULT_K = 10;
export const MAX_K = 100;

export interface EvalQuestion {
  id: string;
  question: string;
  stratum: string;
  /** Ids of the concepts that answer it: bare uuids, lower case. Empty for a not-recorded question. */
  gold: string[];
  /** Values of which any one must appear in the returned text; empty when the question has none. */
  exact: string[];
  /** The vault holds no answer, and the right result is nothing that looks like one. */
  notRecorded: boolean;
}

export interface QuestionSet {
  version: 1;
  /** Result count the file asks for, when it states one. */
  k?: number;
  questions: EvalQuestion[];
}

export interface QuestionProblem {
  /** The question's id, when it has a usable one. */
  question?: string;
  /** Its position in the list, from 1. */
  index?: number;
  field?: string;
  message: string;
}

/** A problem as one line: "question q3 (3rd in the list), gold: …". */
export function questionProblemText(p: QuestionProblem): string {
  const where = [p.question !== undefined ? `question ${p.question}` : p.index !== undefined ? `question ${p.index} in the list` : "", p.field ?? ""].filter(Boolean).join(", ");
  return where ? `${where}: ${p.message}` : p.message;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const isRecord = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === "object" && !Array.isArray(v);
const show = (v: unknown): string => (v === null || v === undefined ? "nothing" : Array.isArray(v) ? "a list" : typeof v === "object" ? "a map" : JSON.stringify(v));
const TOP_KEYS = ["version", "k", "questions"];
const QUESTION_KEYS = ["id", "question", "stratum", "gold", "exact", "not_recorded"];

/**
 * How an exact value and the returned text are compared: Unicode NFKC,
 * lower case, and every run of white space as one space, with none at the
 * ends.
 */
export const normalizeExact = (text: string): string => text.normalize("NFKC").toLowerCase().normalize("NFKC").replace(/\s+/gu, " ").trim();

/**
 * Read a question file. Every problem is reported with the question and the
 * field it is in; `set` is given only when there is none. `knows` says
 * whether a concept with an id exists, so that a gold id nothing carries is
 * a problem and not a silent zero.
 */
export function parseQuestionSet(text: string, opts: { knows?: (id: string) => boolean } = {}): { set?: QuestionSet; problems: QuestionProblem[] } {
  const problems: QuestionProblem[] = [];
  let doc: unknown;
  try {
    doc = loadYaml(text);
  } catch (err) {
    return { problems: [{ message: `The file is not valid YAML: ${(err as Error).message.split("\n")[0]!.replace(/:$/, "")}.` }] };
  }
  if (!isRecord(doc)) return { problems: [{ message: "The file must be a map with version and questions." }] };
  for (const key of Object.keys(doc)) if (!TOP_KEYS.includes(key)) problems.push({ field: key, message: `is not a key of a question file; the keys are ${TOP_KEYS.join(", ")}` });
  if (doc.version !== 1) problems.push({ field: "version", message: doc.version === undefined ? "is missing; write version: 1" : `must be 1, not ${show(doc.version)}` });
  let k: number | undefined;
  if (doc.k !== undefined) {
    if (typeof doc.k === "number" && Number.isInteger(doc.k) && doc.k >= 1 && doc.k <= MAX_K) k = doc.k;
    else problems.push({ field: "k", message: `must be a whole number from 1 to ${MAX_K}, not ${show(doc.k)}` });
  }
  const questions: EvalQuestion[] = [];
  if (!Array.isArray(doc.questions)) problems.push({ field: "questions", message: doc.questions === undefined ? "is missing; it is the list of questions" : `must be a list of questions, not ${show(doc.questions)}` });
  else if (!doc.questions.length) problems.push({ field: "questions", message: "is empty; add at least one question" });
  else {
    const seen = new Set<string>();
    doc.questions.forEach((raw: unknown, i) => {
      const index = i + 1;
      if (!isRecord(raw)) {
        problems.push({ index, message: `must be a map with id, question, stratum and gold, not ${show(raw)}` });
        return;
      }
      const id = typeof raw.id === "string" && raw.id.trim() ? raw.id.trim() : undefined;
      const at = id !== undefined ? { question: id, index } : { index };
      const bad = (field: string, message: string) => problems.push({ ...at, field, message });
      if (id === undefined) bad("id", raw.id === undefined ? "is missing" : `must be text, not ${show(raw.id)}`);
      else if (seen.has(id)) bad("id", "is used by an earlier question; every id must be its own");
      else seen.add(id);
      for (const key of Object.keys(raw)) if (!QUESTION_KEYS.includes(key)) bad(key, `is not a key of a question; the keys are ${QUESTION_KEYS.join(", ")}`);
      const words = (field: "question" | "stratum"): string => {
        const v = raw[field];
        if (typeof v === "string" && v.trim()) return v.trim();
        bad(field, v === undefined ? "is missing" : `must be text, not ${show(v)}`);
        return "";
      };
      const question = words("question");
      const stratum = words("stratum");
      let notRecorded = false;
      if (raw.not_recorded !== undefined) {
        if (typeof raw.not_recorded === "boolean") notRecorded = raw.not_recorded;
        else bad("not_recorded", `must be true or false, not ${show(raw.not_recorded)}`);
      }
      const gold: string[] = [];
      if (raw.gold !== undefined && !Array.isArray(raw.gold)) bad("gold", `must be a list of concept ids, not ${show(raw.gold)}`);
      else {
        for (const g of (raw.gold as unknown[] | undefined) ?? []) {
          const bare = typeof g === "string" ? idFromUrn(g.trim()).toLowerCase() : "";
          if (!UUID.test(bare)) bad("gold", `${show(g)} is not a concept id; write urn:mif:<uuid> or the uuid alone`);
          else if (gold.includes(bare)) bad("gold", `${bare} is listed twice`);
          else {
            gold.push(bare);
            if (opts.knows && !opts.knows(bare)) bad("gold", `no concept of this bundle has the id ${bare}`);
          }
        }
      }
      const exact: string[] = [];
      if (raw.exact !== undefined) {
        const list = Array.isArray(raw.exact) ? (raw.exact as unknown[]) : [raw.exact];
        if (!list.length) bad("exact", "is an empty list; leave it out or give a value");
        for (const e of list) {
          if (typeof e !== "string") bad("exact", `${show(e)} must be text; put it in quotes`);
          else if (!normalizeExact(e)) bad("exact", "has a value with nothing in it");
          else exact.push(e);
        }
      }
      if (notRecorded) {
        if (gold.length || (Array.isArray(raw.gold) && raw.gold.length)) bad("gold", "must be left out of a question marked not_recorded: nothing answers it");
        if (raw.exact !== undefined) bad("exact", "must be left out of a question marked not_recorded: there is no value to find");
      } else if (Array.isArray(raw.gold) ? !raw.gold.length : raw.gold === undefined) {
        bad("gold", "is missing; list the ids of the concepts that answer the question, or mark it not_recorded: true");
      }
      questions.push({ id: id ?? "", question, stratum, gold, exact, notRecorded });
    });
  }
  return problems.length ? { problems } : { set: { version: 1, ...(k !== undefined ? { k } : {}), questions }, problems };
}

/** What a new question file holds: the format, explained, and no question yet. */
export const QUESTIONS_TEMPLATE = `# Questions for the retrieval evaluation of this bundle.
# "Run the retrieval evaluation" puts each question through search and counts
# what comes back. Nothing is sent anywhere and no model judges an answer.
#
# version       always 1.
# k             how many results are looked at for each question (default ${DEFAULT_K}).
# questions     the list. Each question has:
#   id            a short name of its own, used in reports and comparisons.
#   question      what is typed into search.
#   stratum       the group it is reported under: a kind of question you want
#                 a separate number for (lookup, dated, multi-concept, ...).
#   gold          the ids of the concepts that answer it (the id in each
#                 note's frontmatter, with or without urn:mif:).
#   exact         optional. A value the answer must contain, in quotes, or a
#                 list of values of which any one will do. It is looked for in
#                 the passages search returns, not in superseded versions.
#   not_recorded  optional. true for a question this vault does not answer:
#                 it is right when search returns nothing that looks like an
#                 answer. Such a question has no gold and no exact.
#
# Example (remove the # signs and use your own concepts' ids):
#
# questions:
#   - id: returns-window
#     question: How long does a customer have to return a widget?
#     stratum: lookup
#     gold:
#       - urn:mif:00000000-0000-4000-8000-000000000001
#     exact: "45 days"
#   - id: moon-office
#     question: Where is the office on the moon?
#     stratum: not recorded
#     not_recorded: true

version: 1
k: ${DEFAULT_K}
questions: []
`;

// --- running ------------------------------------------------------------------------

/** One result of a search, as the scoring needs it. */
export interface EvalHit {
  /** The concept's id, as a urn or bare. */
  id: string;
  /** Cosine similarity of the concept's own best passage; absent when the concept is listed only because a version it replaced matched. */
  cosine?: number;
  /** The text returned for the concept: its matching passage. */
  text?: string;
  /** The best cosine among the superseded versions folded into this result. */
  supersededCosine?: number;
  /** The concept's context line, when search returned one. Attached text: not the concept's own passage. */
  context?: string;
  /** The text of the concepts one relationship away that search attached to the result. Attached text. */
  related?: string[];
}

export type EvalSearch = { hits: EvalHit[] } | { failed: string };

export interface QuestionResult {
  id: string;
  stratum: string;
  question: string;
  notRecorded: boolean;
  /** Ids of the results looked at, best first: at most k. */
  ranked: string[];
  gold: string[];
  /** The gold ids among the results, in gold order. */
  found: string[];
  /** found / gold; absent for a not-recorded question. */
  recall?: number;
  /** Whether any gold id is among the results; absent for a not-recorded question. */
  hit?: boolean;
  /** Rank of the first gold id among the results, from 1; absent when none is there. */
  firstGoldRank?: number;
  /** 1 / firstGoldRank, or 0 when no gold id is among the results; absent for a not-recorded question. */
  reciprocalRank?: number;
  /**
   * Present when the question states an exact value. `found`, `value` and `in`: a value was in a result's own
   * passage, and which result. `attached`: a value was in text attached to a result (its context line, or the text
   * of a related concept), which value, under which result, and in which of the two. The two are looked for apart.
   */
  exact?: { wanted: string[]; found: boolean; value?: string; in?: string; attached?: { value: string; in: string; kind: "context" | "related" } };
  /** The highest cosine among the results, and the result that has it. */
  topCosine?: number;
  topCosineId?: string;
  /** For a not-recorded question: no result reached the threshold. */
  notRecordedCorrect?: boolean;
}

export interface EvalSummary {
  /** Every question of the group. */
  questions: number;
  /** Questions with gold ids: what recall, hit rate and MRR are means over. */
  answerable: number;
  recall: number | null;
  hitRate: number | null;
  mrr: number | null;
  /** Questions that state an exact value, and the share of them where it was found. */
  exactQuestions: number;
  exactRate: number | null;
  /** The share of them where it was found in a passage or in text attached to a result (context lines, related concepts). */
  exactAttachedRate: number | null;
  /** Questions marked not recorded, and the share of them where nothing looked like an answer. */
  notRecordedQuestions: number;
  notRecordedRate: number | null;
}

export interface EvalHeader {
  /** When the run began, UTC. */
  ranAt: string;
  /** The bundle's folder in the vault; "" for the vault itself. */
  bundle: string;
  /** Vault path of the question file, and the SHA-256 of its bytes as UTF-8. */
  questionFile: string;
  questionsSha256: string;
  /** Results looked at per question, and who set it. */
  k: number;
  kFrom: "run" | "file" | "default";
  /** hybrid: meaning and exact terms together. semantic: meaning alone. */
  mode: "hybrid" | "semantic";
  /** The instant validity was judged at. */
  asOf: string;
  /** Cosine at or above which a result looks like an answer to a not-recorded question, and where the number came from. */
  notRecordedThreshold: number;
  notRecordedThresholdFrom: "run" | "similarThreshold";
  /** The index searched: its store file, whether it is the active one, and what the registry records about it. */
  index: { store: string; active: boolean } & Record<string, unknown>;
  /** The model the mif-cli in use embeds with, when this device knows it. */
  binaryModel?: Record<string, unknown>;
  pluginVersion: string;
  cliVersion?: string;
  /** Every retrieval setting in force for the run, and where each value came from; "run" is an override. */
  retrieval: Record<string, { value: number | boolean | string; source: string }>;
  /** The settings overridden for this run only. */
  overrides: Record<string, number | boolean | string>;
}

export interface EvalRun {
  version: 1;
  kind: "mif-retrieval-evaluation";
  header: EvalHeader;
  overall: EvalSummary;
  /** Per stratum, by name. */
  strata: Record<string, EvalSummary>;
  questions: QuestionResult[];
}

const bare = (id: string) => idFromUrn(id).toLowerCase();

/** Score one question against the results search gave for it. Only the first k count. */
export function scoreQuestion(q: EvalQuestion, hits: EvalHit[], k: number, notRecordedThreshold: number): QuestionResult {
  const top = hits.slice(0, k);
  const ranked = top.map((h) => bare(h.id));
  const out: QuestionResult = { id: q.id, stratum: q.stratum, question: q.question, notRecorded: q.notRecorded, ranked, gold: q.gold, found: q.gold.filter((g) => ranked.includes(g)) };
  for (let i = 0; i < top.length; i++) {
    for (const c of [top[i]!.cosine, top[i]!.supersededCosine]) {
      if (c === undefined || (out.topCosine !== undefined && c <= out.topCosine)) continue;
      out.topCosine = c;
      out.topCosineId = ranked[i]!;
    }
  }
  if (q.notRecorded) {
    out.notRecordedCorrect = out.topCosine === undefined || out.topCosine < notRecordedThreshold;
    return out;
  }
  out.recall = q.gold.length ? out.found.length / q.gold.length : 0;
  out.hit = out.found.length > 0;
  const first = ranked.findIndex((id) => q.gold.includes(id));
  if (first !== -1) out.firstGoldRank = first + 1;
  out.reciprocalRank = first === -1 ? 0 : 1 / (first + 1);
  if (q.exact.length) {
    out.exact = { wanted: q.exact, found: false };
    const texts = top.map((h) => normalizeExact(h.text ?? ""));
    for (const value of q.exact) {
      const at = texts.findIndex((t) => t.includes(normalizeExact(value)));
      if (at === -1) continue;
      out.exact = { wanted: q.exact, found: true, value, in: ranked[at]! };
      break;
    }
    // Text attached to a result is looked at apart from the passages, so a value a neighbour states is never counted as the result's own.
    const attached = top.flatMap((h, i) => [
      ...(h.context ? [{ at: i, kind: "context" as const, text: normalizeExact(h.context) }] : []),
      ...(h.related ?? []).map((text) => ({ at: i, kind: "related" as const, text: normalizeExact(text) })),
    ]);
    for (const value of q.exact) {
      const hit = attached.find((a) => a.text.includes(normalizeExact(value)));
      if (!hit) continue;
      out.exact.attached = { value, in: ranked[hit.at]!, kind: hit.kind };
      break;
    }
  }
  return out;
}

const mean = (values: number[]): number | null => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : null);

/** The numbers of a group of scored questions. A rate over no question is null, never 0. */
export function summarize(results: QuestionResult[]): EvalSummary {
  const answerable = results.filter((r) => !r.notRecorded);
  const exact = results.filter((r) => r.exact);
  const absent = results.filter((r) => r.notRecorded);
  return {
    questions: results.length,
    answerable: answerable.length,
    recall: mean(answerable.map((r) => r.recall ?? 0)),
    hitRate: mean(answerable.map((r) => (r.hit ? 1 : 0))),
    mrr: mean(answerable.map((r) => r.reciprocalRank ?? 0)),
    exactQuestions: exact.length,
    exactRate: mean(exact.map((r) => (r.exact!.found ? 1 : 0))),
    exactAttachedRate: mean(exact.map((r) => (r.exact!.found || r.exact!.attached ? 1 : 0))),
    notRecordedQuestions: absent.length,
    notRecordedRate: mean(absent.map((r) => (r.notRecordedCorrect ? 1 : 0))),
  };
}

export interface RunOptions {
  header: EvalHeader;
  /** Called after each question with how many are done. */
  progress?: (done: number, total: number) => void;
  /** Asked before each question; true ends the run with nothing scored. */
  stopped?: () => boolean;
}

export type RunOutcome = { run: EvalRun } | { stopped: number } | { failed: { question: string; message: string } };

/**
 * Put every question through `search` at the header's k, one at a time and
 * in the file's order, and score what comes back. A search that fails ends
 * the run: numbers over some of the questions would not be comparable with
 * anything.
 */
export async function runEvaluation(set: QuestionSet, search: (question: string, k: number) => Promise<EvalSearch>, options: RunOptions): Promise<RunOutcome> {
  const { header } = options;
  const results: QuestionResult[] = [];
  for (const q of set.questions) {
    if (options.stopped?.()) return { stopped: results.length };
    const got = await search(q.question, header.k);
    if ("failed" in got) return { failed: { question: q.id, message: got.failed } };
    results.push(scoreQuestion(q, got.hits, header.k, header.notRecordedThreshold));
    options.progress?.(results.length, set.questions.length);
  }
  const strata: Record<string, EvalSummary> = {};
  for (const name of [...new Set(results.map((r) => r.stratum))].sort()) strata[name] = summarize(results.filter((r) => r.stratum === name));
  return { run: { version: 1, kind: "mif-retrieval-evaluation", header, overall: summarize(results), strata, questions: results } };
}

/** A saved run read back, or undefined when the text is not one. */
export function parseRun(text: string): EvalRun | undefined {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!isRecord(doc) || doc.version !== 1 || doc.kind !== "mif-retrieval-evaluation") return undefined;
  if (!isRecord(doc.header) || typeof doc.header.ranAt !== "string" || !isRecord(doc.header.index) || !isRecord(doc.overall) || !isRecord(doc.strata) || !Array.isArray(doc.questions)) return undefined;
  return doc as unknown as EvalRun;
}

export const serializeRun = (run: EvalRun): string => `${JSON.stringify(run, null, 2)}\n`;

/** The file a run is saved as: its UTC time to the second, then the index it searched. */
export function runFileName(ranAt: string, store: string, again = 0): string {
  const time = ranAt.replace(/\.\d+(?=Z$)/, "").replace(/[-:]/g, "");
  return `${time}-${store.replace(/\.db$/, "").replace(/[^A-Za-z0-9._-]/g, "_")}${again ? `-${again + 1}` : ""}.json`;
}

// --- the report ---------------------------------------------------------------------

const rate = (v: number | null | undefined) => (v === null || v === undefined ? "–" : v.toFixed(3));
const cell = (v: number | null | undefined, n: number) => (v === null || v === undefined ? "–" : `${v.toFixed(3)} (${n})`);
const setting = (v: unknown) => (typeof v === "string" ? (v ? JSON.stringify(v) : "not set") : String(v));
const SOURCE: Record<string, string> = { vault: "vault file", device: "this device", default: "default", run: "this run" };
/** Text for a table cell: a backslash is escaped before a pipe is, so one that ends an id cannot undo the pipe's escape. */
const pipe = (text: string) => text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\s+/g, " ");
const short = (id: string) => id.slice(0, 8);

function modelWords(m: Record<string, unknown> | undefined): string {
  if (!m || typeof m.model !== "string") return "model not recorded";
  return [m.model, typeof m.modelVersion === "string" ? `version ${m.modelVersion}` : "", typeof m.dimensions === "number" ? `${m.dimensions} dimensions` : ""].filter(Boolean).join(", ");
}

function headerLines(h: EvalHeader): string[] {
  const overrides = Object.entries(h.overrides);
  return [
    `- Run at: ${h.ranAt}`,
    `- Bundle: ${h.bundle || "(vault root)"}`,
    `- Question file: ${h.questionFile} (SHA-256 ${h.questionsSha256})`,
    `- Results looked at per question (k): ${h.k} (${h.kFrom === "run" ? "set for this run" : h.kFrom === "file" ? "from the question file" : "the default"})`,
    `- Ranking: ${h.mode}`,
    `- Validity judged at: ${h.asOf}`,
    `- Index: ${h.index.store} (${h.index.active ? "the active index" : "not the active index"}), ${modelWords(h.index)}`,
    `- mif-cli: ${h.cliVersion ?? "version not known"}${h.binaryModel ? `, embedding with ${modelWords(h.binaryModel)}` : ""}`,
    `- Plugin: ${h.pluginVersion || "version not known"}`,
    `- Not-recorded threshold: cosine ${h.notRecordedThreshold} (${h.notRecordedThresholdFrom === "run" ? "set for this run" : "the similar threshold in force"})`,
    `- Retrieval settings: ${Object.entries(h.retrieval).map(([key, s]) => `${key} ${setting(s.value)} (${SOURCE[s.source] ?? s.source})`).join(", ")}`,
    `- Overridden for this run: ${overrides.length ? overrides.map(([key, v]) => `${key} ${setting(v)}`).join(", ") : "nothing"}`,
  ];
}

const summaryRow = (name: string, s: EvalSummary) =>
  `| ${pipe(name)} | ${s.questions} | ${cell(s.recall, s.answerable)} | ${cell(s.hitRate, s.answerable)} | ${cell(s.mrr, s.answerable)} | ${cell(s.exactRate, s.exactQuestions)} | ${cell(s.exactAttachedRate, s.exactQuestions)} | ${cell(s.notRecordedRate, s.notRecordedQuestions)} |`;

function questionRow(r: QuestionResult): string {
  const top = r.topCosine === undefined ? "–" : `${r.topCosine.toFixed(3)} (${short(r.topCosineId!)})`;
  if (r.notRecorded) return `| ${pipe(r.id)} | ${pipe(r.stratum)} | – | – | – | – | ${r.notRecordedCorrect ? "right" : "wrong"} | ${top} | ${r.ranked.length} |`;
  const missed = r.gold.filter((g) => !r.found.includes(g));
  const exact = r.exact ? (r.exact.found ? `found in ${short(r.exact.in!)}` : "missed") : "–";
  const a = r.exact?.attached;
  const attached = !r.exact ? "–" : a ? (a.kind === "context" ? `in the context line of ${short(a.in)}` : `in a concept related to ${short(a.in)}`) : "no";
  return `| ${pipe(r.id)} | ${pipe(r.stratum)} | ${rate(r.recall)} (${r.found.length} of ${r.gold.length}${missed.length ? `; missed ${missed.map(short).join(", ")}` : ""}) | ${r.firstGoldRank ?? "–"} | ${exact} | ${attached} | – | ${top} | ${r.ranked.length} |`;
}

/** A run as markdown: what was run, the numbers per stratum, and a row per question. */
export function evaluationMarkdown(run: EvalRun): string {
  const k = run.header.k;
  const names = Object.keys(run.strata).sort();
  return [
    "# Retrieval evaluation",
    "",
    ...headerLines(run.header),
    "",
    "## Results",
    "",
    "Each cell is the number, then in brackets how many questions it is over. A dash means no question of that kind.",
    "",
    "Exact match counts a value found in a result's own passage. Exact with attached text also counts one found in text attached to a result: its context line, or a related concept's text.",
    "",
    `| Stratum | Questions | Recall@${k} | Hit@${k} | MRR | Exact match | Exact with attached text | Not recorded |`,
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
    ...names.map((n) => summaryRow(n, run.strata[n]!)),
    summaryRow("All", run.overall),
    "",
    "## Questions",
    "",
    "Concept ids are shortened to their first eight characters.",
    "",
    `| Id | Stratum | Recall@${k} | First gold at | Exact | In attached text | Not recorded | Top cosine | Results |`,
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...run.questions.map(questionRow),
    "",
  ].join("\n");
}

// --- comparing two runs -------------------------------------------------------------

export type EvalMetric = "recall" | "hitRate" | "mrr" | "exactRate" | "exactAttachedRate" | "notRecordedRate";
const METRICS: readonly EvalMetric[] = ["recall", "hitRate", "mrr", "exactRate", "exactAttachedRate", "notRecordedRate"];

export interface SummaryDelta {
  /** The group in each run; absent when that run has no question in it. */
  a?: EvalSummary;
  b?: EvalSummary;
  /** b minus a; null when either run has no number. */
  delta: Record<EvalMetric, number | null>;
}

export interface Flip {
  id: string;
  stratum: string;
  /** hit: a gold concept came into or dropped out of the results. recall: the share of gold found moved without that. exact, not-recorded: right became wrong or the other way. exact-attached: the exact value came into or dropped out of the attached text, the passages being as wrong as before. */
  metric: "hit" | "recall" | "exact" | "exact-attached" | "not-recorded";
  change: "gained" | "lost";
  from: number | boolean;
  to: number | boolean;
}

export interface EvalComparison {
  a: { ranAt: string; store: string };
  b: { ranAt: string; store: string };
  /** What differs between the two runs besides the results: these are what the deltas may be owed to. */
  differences: string[];
  overall: SummaryDelta;
  strata: Record<string, SummaryDelta>;
  /** Questions in both runs whose result changed, in the first run's order. */
  flips: Flip[];
  /** Question ids only one of the runs has. */
  onlyInA: string[];
  onlyInB: string[];
}

const deltaOf = (a: EvalSummary | undefined, b: EvalSummary | undefined): SummaryDelta => ({
  ...(a ? { a } : {}),
  ...(b ? { b } : {}),
  // A run saved before a number existed has none for it.
  delta: Object.fromEntries(METRICS.map((m) => [m, a && b && typeof a[m] === "number" && typeof b[m] === "number" ? b[m] - a[m] : null])) as Record<EvalMetric, number | null>,
});

/**
 * Set a second run against a first: the change in every number, per stratum
 * and over all, and each question whose result changed, so that a change
 * that helps one kind of question and hurts another shows as both.
 */
export function compareEvaluations(a: EvalRun, b: EvalRun): EvalComparison {
  const differences: string[] = [];
  const ha = a.header;
  const hb = b.header;
  if (ha.questionsSha256 !== hb.questionsSha256) differences.push("The question file changed between the runs: the numbers are over different questions or different gold.");
  if (ha.bundle !== hb.bundle) differences.push(`Bundle: ${ha.bundle || "(vault root)"} → ${hb.bundle || "(vault root)"}`);
  if (ha.k !== hb.k) differences.push(`k: ${ha.k} → ${hb.k}`);
  if (ha.mode !== hb.mode) differences.push(`Ranking: ${ha.mode} → ${hb.mode}`);
  if (ha.notRecordedThreshold !== hb.notRecordedThreshold) differences.push(`Not-recorded threshold: ${ha.notRecordedThreshold} → ${hb.notRecordedThreshold}`);
  if (ha.index.store !== hb.index.store) differences.push(`Index: ${ha.index.store} → ${hb.index.store}`);
  if (modelWords(ha.index) !== modelWords(hb.index)) differences.push(`Index model: ${modelWords(ha.index)} → ${modelWords(hb.index)}`);
  if (ha.index.digest !== hb.index.digest) differences.push("The index's content digest differs: the concepts ingested were not the same.");
  if ((ha.cliVersion ?? "") !== (hb.cliVersion ?? "")) differences.push(`mif-cli: ${ha.cliVersion ?? "not known"} → ${hb.cliVersion ?? "not known"}`);
  if (ha.pluginVersion !== hb.pluginVersion) differences.push(`Plugin: ${ha.pluginVersion || "not known"} → ${hb.pluginVersion || "not known"}`);
  for (const key of [...new Set([...Object.keys(ha.retrieval), ...Object.keys(hb.retrieval)])]) {
    const va = ha.retrieval[key]?.value;
    const vb = hb.retrieval[key]?.value;
    if (va !== vb) differences.push(`${key}: ${va === undefined ? "not a setting then" : setting(va)} → ${vb === undefined ? "not a setting then" : setting(vb)}`);
  }
  const strata: Record<string, SummaryDelta> = {};
  for (const name of [...new Set([...Object.keys(a.strata), ...Object.keys(b.strata)])].sort()) strata[name] = deltaOf(a.strata[name], b.strata[name]);
  const inB = new Map(b.questions.map((q) => [q.id, q]));
  const inA = new Set(a.questions.map((q) => q.id));
  const flips: Flip[] = [];
  for (const qa of a.questions) {
    const qb = inB.get(qa.id);
    if (!qb) continue;
    const flip = (metric: Flip["metric"], from: number | boolean, to: number | boolean) => flips.push({ id: qa.id, stratum: qb.stratum, metric, change: Number(to) > Number(from) ? "gained" : "lost", from, to });
    if (qa.hit !== undefined && qb.hit !== undefined) {
      if (qa.hit !== qb.hit) flip("hit", qa.hit, qb.hit);
      else if (qa.recall !== qb.recall) flip("recall", qa.recall ?? 0, qb.recall ?? 0);
    }
    if (qa.exact && qb.exact && qa.exact.found !== qb.exact.found) flip("exact", qa.exact.found, qb.exact.found);
    else if (qa.exact && qb.exact && !qa.exact.found && !!qa.exact.attached !== !!qb.exact.attached) flip("exact-attached", !!qa.exact.attached, !!qb.exact.attached);
    if (qa.notRecordedCorrect !== undefined && qb.notRecordedCorrect !== undefined && qa.notRecordedCorrect !== qb.notRecordedCorrect) flip("not-recorded", qa.notRecordedCorrect, qb.notRecordedCorrect);
  }
  return {
    a: { ranAt: ha.ranAt, store: ha.index.store },
    b: { ranAt: hb.ranAt, store: hb.index.store },
    differences,
    overall: deltaOf(a.overall, b.overall),
    strata,
    flips,
    onlyInA: a.questions.filter((q) => !inB.has(q.id)).map((q) => q.id),
    onlyInB: b.questions.filter((q) => !inA.has(q.id)).map((q) => q.id),
  };
}

const signed = (v: number | null) => {
  if (v === null) return "–";
  const shown = Math.abs(v).toFixed(3);
  return `${Number(shown) === 0 ? "" : v > 0 ? "+" : "−"}${shown}`;
};
const moved = (d: SummaryDelta, m: EvalMetric) => `${rate(d.a?.[m])} → ${rate(d.b?.[m])} (${signed(d.delta[m])})`;
const deltaRow = (name: string, d: SummaryDelta) => `| ${pipe(name)} | ${METRICS.map((m) => moved(d, m)).join(" | ")} |`;
const FLIP_TEXT: Record<Flip["metric"], (f: Flip) => string> = {
  hit: (f) => (f.change === "gained" ? "a gold concept is now among the results" : "no gold concept is among the results any more"),
  recall: (f) => `recall ${Number(f.from).toFixed(3)} → ${Number(f.to).toFixed(3)}`,
  exact: (f) => (f.change === "gained" ? "the exact value is now found" : "the exact value is no longer found"),
  "exact-attached": (f) => (f.change === "gained" ? "the exact value is now in text attached to a result, though in no result's own passage" : "the exact value is no longer in text attached to a result"),
  "not-recorded": (f) => (f.change === "gained" ? "nothing looks like an answer now" : "something now looks like an answer"),
};

/** A comparison as markdown: what differs between the runs, every number before and after, and the questions that changed. */
export function comparisonMarkdown(c: EvalComparison): string {
  const list = (title: string, change: Flip["change"]) => {
    const rows = c.flips.filter((f) => f.change === change);
    return [`## ${title} (${rows.length})`, "", ...(rows.length ? rows.map((f) => `- ${f.id} [${f.stratum}]: ${FLIP_TEXT[f.metric](f)}`) : ["None."]), ""];
  };
  return [
    "# Retrieval evaluation: comparison",
    "",
    `- First run (A): ${c.a.ranAt}, index ${c.a.store}`,
    `- Second run (B): ${c.b.ranAt}, index ${c.b.store}`,
    "",
    "## What differs between the runs",
    "",
    ...(c.differences.length ? c.differences.map((d) => `- ${d}`) : ["Nothing that is recorded: same questions, index, settings and versions."]),
    "",
    "## Numbers",
    "",
    "Each cell is A → B, then the change in brackets. A dash means no question of that kind.",
    "",
    "| Stratum | Recall@k | Hit@k | MRR | Exact match | Exact with attached text | Not recorded |",
    "| --- | --- | --- | --- | --- | --- | --- |",
    ...Object.keys(c.strata).sort().map((n) => deltaRow(n, c.strata[n]!)),
    deltaRow("All", c.overall),
    "",
    ...list("Questions that got better", "gained"),
    ...list("Questions that got worse", "lost"),
    ...(c.onlyInA.length ? [`Only in the first run: ${c.onlyInA.join(", ")}`, ""] : []),
    ...(c.onlyInB.length ? [`Only in the second run: ${c.onlyInB.join(", ")}`, ""] : []),
  ].join("\n");
}
