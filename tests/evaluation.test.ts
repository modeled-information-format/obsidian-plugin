// The retrieval evaluation: the question file's format, the scoring (every
// number worked by hand below), comparing two runs, and a run against a
// bundle through the same search the dialog uses. The vault is invented: a
// widget returns policy in three versions, each superseding the one before,
// and a handful of current concepts about widgets, gadgets and sprockets.

import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { MifApi } from "../src/api";
import { MifCli } from "../src/cliBridge";
import {
  compareEvaluations, comparisonMarkdown, DEFAULT_K, evaluationMarkdown, normalizeExact, overrideRetrieval, parseQuestionSet, parseRun, questionProblemText, QUESTIONS_TEMPLATE, resolveRetrieval,
  RETRIEVAL_DEFAULTS, RETRIEVAL_KEY_NAMES, runEvaluation, runFileName, scoreQuestion, serializeRun, summarize,
  type EvalHeader, type EvalHit, type EvalRun, type EvalSearch, type QuestionSet,
} from "../src/engine";
import { Evaluation } from "../src/evaluation";
import { EvaluationModal, runOptions, savedRunText } from "../src/evaluationView";
import { MifManager } from "../src/manager";
import { OntologyStore } from "../src/ontologyStore";
import { DEFAULT_SETTINGS, type MifSettings } from "../src/settings";
import { installDom } from "./support/dom";
import { memoryAdapter, memoryApp, notices } from "./support/obsidian-stub";

beforeAll(() => void installDom());

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const urn = (n: number) => `urn:mif:${uuid(n)}`;

// --- the question file --------------------------------------------------------------

const FILE = `version: 1
k: 3
questions:
  - id: q-returns
    question: How long does a customer have to return a widget?
    stratum: lookup
    gold: [${urn(3)}]
    exact: "45 days"
  - id: q-old-returns
    question: Was the return window ever 14 days?
    stratum: history
    gold:
      - ${uuid(3).toUpperCase()}
    exact: "14 days"
  - id: q-ship-and-care
    question: Where do widgets ship, how are they kept, and what sizes do gizmos come in?
    stratum: multi
    gold: [${urn(4)}, ${urn(7)}, ${urn(8)}]
  - id: q-sprocket
    question: Which oil is used on sprockets?
    stratum: lookup
    gold: [${urn(6)}]
    exact: ["grade seven", "GRADE  7 oil"]
  - id: q-warranty
    question: How long is the gadget warranty?
    stratum: lookup
    gold: [${urn(5)}]
    exact: "Two  Year"
  - id: q-moon
    question: Where is the office on the moon?
    stratum: absent
    not_recorded: true
  - id: q-mars
    question: Which zone covers Mars?
    stratum: absent
    not_recorded: true
  - id: q-ghost
    question: Is the fourteen day window still in force?
    stratum: absent
    not_recorded: true
`;

const known = (id: string) => /0{11}[1-8]$/.test(id);
const problemsOf = (text: string) => parseQuestionSet(text, { knows: known }).problems.map(questionProblemText);
const one = (question: string) => `version: 1\nquestions:\n${question}`;

describe("the question file", () => {
  it("reads questions, with gold ids as bare lower-case uuids whichever way they are written", () => {
    const { set, problems } = parseQuestionSet(FILE, { knows: known });
    expect(problems).toEqual([]);
    expect(set!.k).toBe(3);
    expect(set!.questions.map((q) => q.id)).toEqual(["q-returns", "q-old-returns", "q-ship-and-care", "q-sprocket", "q-warranty", "q-moon", "q-mars", "q-ghost"]);
    expect(set!.questions[0]).toEqual({ id: "q-returns", question: "How long does a customer have to return a widget?", stratum: "lookup", gold: [uuid(3)], exact: ["45 days"], notRecorded: false });
    expect(set!.questions[1]!.gold).toEqual([uuid(3)]);
    expect(set!.questions[3]!.exact).toEqual(["grade seven", "GRADE  7 oil"]);
    expect(set!.questions[5]).toEqual({ id: "q-moon", question: "Where is the office on the moon?", stratum: "absent", gold: [], exact: [], notRecorded: true });
  });

  it("leaves k out when the file does not state it", () => {
    expect(parseQuestionSet(one(`  - { id: a, question: What?, stratum: s, gold: [${uuid(1)}] }\n`)).set).toEqual({ version: 1, questions: [{ id: "a", question: "What?", stratum: "s", gold: [uuid(1)], exact: [], notRecorded: false }] });
  });

  const table: Array<[string, string, string]> = [
    ["text that is not YAML", "version: 1\nquestions:\n  - id: a\n      question: { b\n", "The file is not valid YAML: "],
    ["a file that is a list", "- a\n- b\n", "The file must be a map with version and questions."],
    ["no version", `questions:\n  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}] }\n`, "version: is missing; write version: 1"],
    ["another version", `version: 2\nquestions:\n  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}] }\n`, "version: must be 1, not 2"],
    ["an unknown top-level key", `version: 1\nlimit: 5\nquestions:\n  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}] }\n`, "limit: is not a key of a question file; the keys are version, k, questions"],
    ["k that is not a whole number", `version: 1\nk: 2.5\nquestions:\n  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}] }\n`, "k: must be a whole number from 1 to 100, not 2.5"],
    ["k of zero", `version: 1\nk: 0\nquestions:\n  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}] }\n`, "k: must be a whole number from 1 to 100, not 0"],
    ["no questions key", "version: 1\n", "questions: is missing; it is the list of questions"],
    ["questions that are a map", "version: 1\nquestions: { a: 1 }\n", "questions: must be a list of questions, not a map"],
    ["an empty list", "version: 1\nquestions: []\n", "questions: is empty; add at least one question"],
    ["a question that is text", one("  - just text\n"), 'question 1 in the list: must be a map with id, question, stratum and gold, not "just text"'],
    ["a missing id", one(`  - { question: Q, stratum: s, gold: [${uuid(1)}] }\n`), "question 1 in the list, id: is missing"],
    ["an id that is a number", one(`  - { id: 7, question: Q, stratum: s, gold: [${uuid(1)}] }\n`), "question 1 in the list, id: must be text, not 7"],
    ["a duplicate id", one(`  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}] }\n  - { id: a, question: R, stratum: s, gold: [${uuid(2)}] }\n`), "question a, id: is used by an earlier question; every id must be its own"],
    ["a missing question", one(`  - { id: a, stratum: s, gold: [${uuid(1)}] }\n`), "question a, question: is missing"],
    ["a missing stratum", one(`  - { id: a, question: Q, gold: [${uuid(1)}] }\n`), "question a, stratum: is missing"],
    ["an empty stratum", one(`  - { id: a, question: Q, stratum: "  ", gold: [${uuid(1)}] }\n`), 'question a, stratum: must be text, not "  "'],
    ["an unknown question key", one(`  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}], answer: x }\n`), "question a, answer: is not a key of a question; the keys are id, question, stratum, gold, exact, not_recorded"],
    ["no gold and not marked not_recorded", one("  - { id: a, question: Q, stratum: s }\n"), "question a, gold: is missing; list the ids of the concepts that answer the question, or mark it not_recorded: true"],
    ["an empty gold list", one("  - { id: a, question: Q, stratum: s, gold: [] }\n"), "question a, gold: is missing; list the ids of the concepts that answer the question, or mark it not_recorded: true"],
    ["gold that is not a list", one(`  - { id: a, question: Q, stratum: s, gold: ${uuid(1)} }\n`), `question a, gold: must be a list of concept ids, not "${uuid(1)}"`],
    ["a gold id that is not a uuid", one("  - { id: a, question: Q, stratum: s, gold: [widget-policy] }\n"), 'question a, gold: "widget-policy" is not a concept id; write urn:mif:<uuid> or the uuid alone'],
    ["a gold id listed twice", one(`  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}, ${urn(1)}] }\n`), `question a, gold: ${uuid(1)} is listed twice`],
    ["a gold id no concept carries", one(`  - { id: a, question: Q, stratum: s, gold: [${uuid(99)}] }\n`), `question a, gold: no concept of this bundle has the id ${uuid(99)}`],
    ["gold on a not_recorded question", one(`  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}], not_recorded: true }\n`), "question a, gold: must be left out of a question marked not_recorded: nothing answers it"],
    ["exact on a not_recorded question", one('  - { id: a, question: Q, stratum: s, exact: "x", not_recorded: true }\n'), "question a, exact: must be left out of a question marked not_recorded: there is no value to find"],
    ["not_recorded that is not true or false", one(`  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}], not_recorded: maybe }\n`), 'question a, not_recorded: must be true or false, not "maybe"'],
    ["an exact value that is a number", one(`  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}], exact: 45 }\n`), "question a, exact: 45 must be text; put it in quotes"],
    ["an exact value with nothing in it", one(`  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}], exact: ["x", " "] }\n`), "question a, exact: has a value with nothing in it"],
    ["an empty exact list", one(`  - { id: a, question: Q, stratum: s, gold: [${uuid(1)}], exact: [] }\n`), "question a, exact: is an empty list; leave it out or give a value"],
  ];
  it.each(table)("reports %s", (_name, text, problem) => {
    const out = parseQuestionSet(text, { knows: known });
    expect(out.set).toBeUndefined();
    expect(out.problems.map(questionProblemText).find((p) => p.startsWith(problem.split("…")[0]!)), problemsOf(text).join(" | ")).toBeDefined();
  });

  it("reports every problem of a file at once, each with its question and field, and gives no set", () => {
    const text = one(`  - { id: a, question: Q, gold: [${uuid(99)}, nope] }\n  - { id: a, stratum: s, not_recorded: true, exact: "x" }\n`);
    expect(problemsOf(text)).toEqual([
      "question a, stratum: is missing",
      `question a, gold: no concept of this bundle has the id ${uuid(99)}`,
      'question a, gold: "nope" is not a concept id; write urn:mif:<uuid> or the uuid alone',
      "question a, id: is used by an earlier question; every id must be its own",
      "question a, question: is missing",
      "question a, exact: must be left out of a question marked not_recorded: there is no value to find",
    ]);
  });

  it("does not check gold ids against a vault it was not given", () => {
    expect(parseQuestionSet(one(`  - { id: a, question: Q, stratum: s, gold: [${uuid(99)}] }\n`)).problems).toEqual([]);
  });

  it("has a template that is a valid file but for holding no question yet", () => {
    expect(problemsOf(QUESTIONS_TEMPLATE)).toEqual(["questions: is empty; add at least one question"]);
    expect(QUESTIONS_TEMPLATE).toContain(`k: ${DEFAULT_K}`);
    // The example in the comments is itself a file that reads.
    const lines = QUESTIONS_TEMPLATE.split("\n");
    const from = lines.indexOf("# questions:");
    const example = lines.slice(from, lines.indexOf("", from)).map((l) => l.slice(2)).join("\n");
    expect(parseQuestionSet(`version: 1\n${example}\n`).set!.questions.map((q) => [q.id, q.notRecorded])).toEqual([["returns-window", false], ["moon-office", true]]);
  });
});

// --- scoring, worked by hand --------------------------------------------------------

const TEXT: Record<number, string> = {
  3: "Widget returns policy\nWidgets may be returned within 45 days of delivery.",
  4: "Widget shipping zones\nWidgets ship to three zones.",
  5: "Gadget warranty\nGadgets carry a two year warranty.",
  6: "Sprocket oil\nSprockets are oiled each spring with Grade 7 oil.",
  7: "Widget care\nKeep widgets dry.",
  8: "Gizmo sizes\nGizmos come in sizes S and M.",
};
const hit = (n: number, cosine: number): EvalHit => ({ id: urn(n), cosine, text: TEXT[n]! });

/**
 * What search returns for each question, already folded as search folds:
 * for q-returns the current version 3 with its own match; for q-old-returns
 * and q-ghost version 3 standing in for version 1, which alone matched, so
 * it has no cosine and no passage of its own.
 */
const RESULTS: Record<string, EvalHit[]> = {
  "q-returns": [{ ...hit(3, 0.78), supersededCosine: 0.92 }, hit(4, 0.5), hit(7, 0.4), hit(8, 0.3)],
  "q-old-returns": [{ id: urn(3), supersededCosine: 0.95 }, hit(4, 0.3)],
  "q-ship-and-care": [hit(7, 0.8), hit(3, 0.7), hit(8, 0.65), hit(4, 0.6), hit(5, 0.5)],
  "q-sprocket": [hit(5, 0.7), hit(8, 0.6), hit(7, 0.55), hit(6, 0.5)],
  "q-warranty": [hit(4, 0.7), hit(5, 0.66)],
  "q-moon": [hit(7, 0.3), hit(8, 0.2)],
  "q-mars": [hit(4, 0.6)],
  "q-ghost": [{ id: urn(3), supersededCosine: 0.9 }],
};

const HEADER: EvalHeader = {
  ranAt: "2026-06-15T10:00:00Z",
  bundle: "",
  questionFile: ".mif/eval/questions.yaml",
  questionsSha256: "a".repeat(64),
  k: 3,
  kFrom: "file",
  mode: "hybrid",
  asOf: "2026-06-15T00:00:00Z",
  notRecordedThreshold: 0.55,
  notRecordedThresholdFrom: "similarThreshold",
  index: { store: "vectors.db", active: true, model: "example/mini-embed", dimensions: 384 },
  pluginVersion: "9.9.9",
  cliVersion: "0.13.0",
  retrieval: Object.fromEntries(RETRIEVAL_KEY_NAMES.map((k) => [k, { value: RETRIEVAL_DEFAULTS[k], source: "default" }])),
  overrides: {},
};

const SET = parseQuestionSet(FILE, { knows: known }).set as QuestionSet;
const byQuestion = (results: Record<string, EvalHit[]>) => async (question: string): Promise<EvalSearch> => ({ hits: results[SET.questions.find((q) => q.question === question)!.id]! });
const handRun = async (results = RESULTS, header = HEADER) => ((await runEvaluation(SET, byQuestion(results), { header })) as { run: EvalRun }).run;

describe("scoring a set worked by hand", () => {
  it("scores each question from the first k results only", async () => {
    const run = await handRun();
    const q = Object.fromEntries(run.questions.map((r) => [r.id, r]));
    // The one gold concept is first: recall 1/1, first gold at rank 1, reciprocal rank 1/1. "45 days" is in its passage.
    expect(q["q-returns"]).toEqual({
      id: "q-returns", stratum: "lookup", question: "How long does a customer have to return a widget?", notRecorded: false,
      ranked: [uuid(3), uuid(4), uuid(7)], gold: [uuid(3)], found: [uuid(3)], recall: 1, hit: true, firstGoldRank: 1, reciprocalRank: 1,
      exact: { wanted: ["45 days"], found: true, value: "45 days", in: uuid(3) }, topCosine: 0.92, topCosineId: uuid(3),
    });
    // The gold concept is found, standing in for the version that said "14 days"; that text is not in any passage returned.
    expect(q["q-old-returns"]).toMatchObject({ ranked: [uuid(3), uuid(4)], found: [uuid(3)], recall: 1, hit: true, firstGoldRank: 1, reciprocalRank: 1, exact: { wanted: ["14 days"], found: false } });
    // Three gold; the first three results hold two of them (7 and 8; 4 is fourth): recall 2/3, first gold at rank 1.
    expect(q["q-ship-and-care"]).toMatchObject({ ranked: [uuid(7), uuid(3), uuid(8)], found: [uuid(7), uuid(8)], recall: 2 / 3, hit: true, firstGoldRank: 1, reciprocalRank: 1 });
    expect(q["q-ship-and-care"]!.exact).toBeUndefined();
    // The gold concept is fourth, so outside k = 3: recall 0, no hit, reciprocal rank 0, and its passage does not count for the exact value.
    expect(q["q-sprocket"]).toMatchObject({ ranked: [uuid(5), uuid(8), uuid(7)], found: [], recall: 0, hit: false, reciprocalRank: 0, exact: { wanted: ["grade seven", "GRADE  7 oil"], found: false } });
    expect(q["q-sprocket"]!.firstGoldRank).toBeUndefined();
    // Gold at rank 2: reciprocal rank 1/2. "Two  Year" matches "two year" written with a no-break space.
    expect(q["q-warranty"]).toMatchObject({ ranked: [uuid(4), uuid(5)], recall: 1, hit: true, firstGoldRank: 2, reciprocalRank: 0.5, exact: { found: true, value: "Two  Year", in: uuid(5) } });
    // Not recorded: right when the best cosine among the results is below 0.55.
    expect(q["q-moon"]).toEqual({ id: "q-moon", stratum: "absent", question: "Where is the office on the moon?", notRecorded: true, ranked: [uuid(7), uuid(8)], gold: [], found: [], topCosine: 0.3, topCosineId: uuid(7), notRecordedCorrect: true });
    expect(q["q-mars"]).toMatchObject({ topCosine: 0.6, notRecordedCorrect: false });
    // A result that is there because a version it replaced matched at 0.9 looks like an answer.
    expect(q["q-ghost"]).toMatchObject({ ranked: [uuid(3)], topCosine: 0.9, topCosineId: uuid(3), notRecordedCorrect: false });
    for (const id of ["q-moon", "q-mars", "q-ghost"]) for (const key of ["recall", "hit", "reciprocalRank", "exact"]) expect(q[id]).not.toHaveProperty(key);
  });

  it("gives each stratum and the whole set the numbers the questions add up to", async () => {
    const run = await handRun();
    expect(Object.keys(run.strata)).toEqual(["absent", "history", "lookup", "multi"]);
    // lookup: q-returns (1, hit, 1, exact found), q-sprocket (0, miss, 0, exact missed), q-warranty (1, hit, 1/2, exact found).
    expect(run.strata.lookup).toEqual({ questions: 3, answerable: 3, recall: 2 / 3, hitRate: 2 / 3, mrr: 0.5, exactQuestions: 3, exactRate: 2 / 3, exactAttachedRate: 2 / 3, notRecordedQuestions: 0, notRecordedRate: null });
    expect(run.strata.history).toEqual({ questions: 1, answerable: 1, recall: 1, hitRate: 1, mrr: 1, exactQuestions: 1, exactRate: 0, exactAttachedRate: 0, notRecordedQuestions: 0, notRecordedRate: null });
    expect(run.strata.multi).toEqual({ questions: 1, answerable: 1, recall: 2 / 3, hitRate: 1, mrr: 1, exactQuestions: 0, exactRate: null, exactAttachedRate: null, notRecordedQuestions: 0, notRecordedRate: null });
    // absent: one right of three; recall, hit rate and MRR are over no question, so they are no number, not 0.
    expect(run.strata.absent).toEqual({ questions: 3, answerable: 0, recall: null, hitRate: null, mrr: null, exactQuestions: 0, exactRate: null, exactAttachedRate: null, notRecordedQuestions: 3, notRecordedRate: 1 / 3 });
    // All: five questions with gold. Recall (1 + 1 + 2/3 + 0 + 1) / 5; hit 4/5; MRR (1 + 1 + 1 + 0 + 1/2) / 5; exact 2 of 4; not recorded 1 of 3.
    expect(run.overall.questions).toBe(8);
    expect(run.overall.answerable).toBe(5);
    expect(run.overall.recall).toBeCloseTo(11 / 15, 12);
    expect(run.overall.hitRate).toBe(0.8);
    expect(run.overall.mrr).toBe(0.7);
    expect(run.overall).toMatchObject({ exactQuestions: 4, exactRate: 0.5, notRecordedQuestions: 3, notRecordedRate: 1 / 3 });
    expect(run).toMatchObject({ version: 1, kind: "mif-retrieval-evaluation", header: HEADER });
    expect(summarize([])).toEqual({ questions: 0, answerable: 0, recall: null, hitRate: null, mrr: null, exactQuestions: 0, exactRate: null, exactAttachedRate: null, notRecordedQuestions: 0, notRecordedRate: null });
  });

  it("asks search for the header's k, one question at a time in the file's order, and reports progress", async () => {
    const asked: Array<[string, number]> = [];
    const seen: Array<[number, number]> = [];
    await runEvaluation(SET, async (question, k) => {
      asked.push([question, k]);
      return { hits: [] };
    }, { header: { ...HEADER, k: 7 }, progress: (done, total) => seen.push([done, total]) });
    expect(asked).toEqual(SET.questions.map((q) => [q.question, 7]));
    expect(seen).toEqual(SET.questions.map((_, i) => [i + 1, 8]));
  });

  it("stops when asked with nothing scored, and ends on a search that fails", async () => {
    let n = 0;
    expect(await runEvaluation(SET, async () => ({ hits: [] }), { header: HEADER, stopped: () => n++ >= 2 })).toEqual({ stopped: 2 });
    expect(await runEvaluation(SET, async (q) => (q.includes("sprockets") ? { failed: "the index is of another model" } : { hits: [] }), { header: HEADER })).toEqual({ failed: { question: "q-sprocket", message: "the index is of another model" } });
  });

  it("keeps a table cell whole when an id holds a pipe or ends in a backslash", async () => {
    const run = await handRun();
    run.questions[0]!.id = "a|b\\";
    // The backslash is escaped first, so it cannot undo the escape of the pipe after it.
    expect(evaluationMarkdown(run)).toContain("| a\\|b\\\\ |");
  });

  it("writes the report with every number of the run", async () => {
    const md = evaluationMarkdown(await handRun());
    expect(md).toContain("- Question file: .mif/eval/questions.yaml (SHA-256 " + "a".repeat(64) + ")");
    expect(md).toContain("- Results looked at per question (k): 3 (from the question file)");
    expect(md).toContain("- Index: vectors.db (the active index), example/mini-embed, 384 dimensions");
    expect(md).toContain("- mif-cli: 0.13.0");
    expect(md).toContain("- Not-recorded threshold: cosine 0.55 (the similar threshold in force)");
    expect(md).toContain("similarThreshold 0.55 (default)");
    expect(md).toContain("- Overridden for this run: nothing");
    expect(md).toContain("| Stratum | Questions | Recall@3 | Hit@3 | MRR | Exact match | Exact with attached text | Not recorded |");
    expect(md).toContain("| absent | 3 | – | – | – | – | – | 0.333 (3) |");
    expect(md).toContain("| history | 1 | 1.000 (1) | 1.000 (1) | 1.000 (1) | 0.000 (1) | 0.000 (1) | – |");
    expect(md).toContain("| lookup | 3 | 0.667 (3) | 0.667 (3) | 0.500 (3) | 0.667 (3) | 0.667 (3) | – |");
    expect(md).toContain("| multi | 1 | 0.667 (1) | 1.000 (1) | 1.000 (1) | – | – | – |");
    expect(md).toContain("| All | 8 | 0.733 (5) | 0.800 (5) | 0.700 (5) | 0.500 (4) | 0.500 (4) | 0.333 (3) |");
    expect(md).toContain("| q-ship-and-care | multi | 0.667 (2 of 3; missed 00000000) | 1 | – | – | – | 0.800 (00000000) | 3 |");
    expect(md).toContain("| q-old-returns | history | 1.000 (1 of 1) | 1 | missed | no | – | 0.950 (00000000) | 2 |");
    expect(md).toContain("| q-moon | absent | – | – | – | – | right | 0.300 (00000000) | 2 |");
    expect(md).toContain("| q-mars | absent | – | – | – | – | wrong | 0.600 (00000000) | 1 |");
  });
});

describe("exact match", () => {
  it("compares after NFKC, lower case, and white space as single spaces", () => {
    expect(normalizeExact("  Two  Year\n")).toBe("two year");
    expect(normalizeExact("ＡＢＣ １２")).toBe("abc 12");
    expect(normalizeExact("ﬁrst\tOFFICE")).toBe("first office");
    expect(normalizeExact("Café")).toBe(normalizeExact("Café"));
  });

  const q = { id: "q", question: "?", stratum: "s", gold: [uuid(1)], notRecorded: false };
  it("is found when any one of the values is in a passage among the first k", () => {
    const hits: EvalHit[] = [{ id: urn(2), text: "Nothing here." }, { id: urn(1), text: "The fee is 12 CREDITS\nper widget." }, { id: urn(3), text: "It costs twelve credits." }];
    expect(scoreQuestion({ ...q, exact: ["twelve credits", "12 credits per"] }, hits, 2, 0.5).exact).toEqual({ wanted: ["twelve credits", "12 credits per"], found: true, value: "12 credits per", in: uuid(1) });
    expect(scoreQuestion({ ...q, exact: ["twelve credits", "12 credits per"] }, hits, 3, 0.5).exact).toMatchObject({ found: true, value: "twelve credits", in: uuid(3) });
    expect(scoreQuestion({ ...q, exact: ["12 credits"] }, hits, 1, 0.5).exact).toEqual({ wanted: ["12 credits"], found: false });
    // Part of a word is still the value occurring in the text.
    expect(scoreQuestion({ ...q, exact: ["redit"] }, hits, 3, 0.5).exact!.found).toBe(true);
  });

  it("is found in a passage of a concept that is not gold, and is not asked of a question without a value", () => {
    expect(scoreQuestion({ ...q, exact: ["nothing here"] }, [{ id: urn(2), text: "Nothing here." }], 5, 0.5)).toMatchObject({ recall: 0, hit: false, exact: { found: true, in: uuid(2) } });
    expect(scoreQuestion({ ...q, exact: [] }, [{ id: urn(1), text: "x" }], 5, 0.5).exact).toBeUndefined();
  });

  it("does not count a result that has no passage of its own: what a superseded version said is not support", () => {
    // The current concept is listed because the version it replaced matched; the old text reaches scoring nowhere.
    const standIn: EvalHit = { id: urn(1), supersededCosine: 0.9 };
    expect(scoreQuestion({ ...q, exact: ["14 days"] }, [standIn], 5, 0.5)).toMatchObject({ recall: 1, hit: true, exact: { found: false } });
  });
});

describe("the worked example of the reference page", () => {
  it("gives the numbers the page states", () => {
    const [A, B, C, D, E] = [1, 2, 3, 4, 5].map(uuid) as [string, string, string, string, string];
    const hits: EvalHit[] = [{ id: D, text: "x" }, { id: B, text: "Widgets ship to Three  Zones" }, { id: A, text: "y" }, { id: E, text: "z" }];
    const r = scoreQuestion({ id: "q", question: "?", stratum: "s", gold: [A, B, C], exact: ["three zones"], notRecorded: false }, hits, 4, 0.55);
    expect(r.recall!.toFixed(3)).toBe("0.667");
    expect(r).toMatchObject({ found: [A, B], hit: true, firstGoldRank: 2, reciprocalRank: 0.5, exact: { found: true, in: B } });
  });
});

describe("questions the vault does not answer", () => {
  const q = { id: "q", question: "?", stratum: "s", gold: [], exact: [], notRecorded: true };
  it("are right when no result among the first k reaches the threshold, and wrong at it or above", () => {
    const hits: EvalHit[] = [{ id: urn(1), cosine: 0.4 }, { id: urn(2), cosine: 0.54 }, { id: urn(3), cosine: 0.8 }];
    expect(scoreQuestion(q, hits, 2, 0.55)).toMatchObject({ notRecordedCorrect: true, topCosine: 0.54, topCosineId: uuid(2) });
    expect(scoreQuestion(q, hits, 2, 0.54).notRecordedCorrect).toBe(false);
    expect(scoreQuestion(q, hits, 3, 0.55)).toMatchObject({ notRecordedCorrect: false, topCosine: 0.8, topCosineId: uuid(3) });
    expect(scoreQuestion(q, hits, 3, 0.81).notRecordedCorrect).toBe(true);
  });

  it("are right when search returns nothing, or nothing with a cosine", () => {
    expect(scoreQuestion(q, [], 10, 0.55)).toMatchObject({ notRecordedCorrect: true, ranked: [] });
    expect(scoreQuestion(q, [], 10, 0.55).topCosine).toBeUndefined();
    expect(scoreQuestion(q, [{ id: urn(1) }], 10, 0).notRecordedCorrect).toBe(true);
  });

  it("count a version that was folded into a result", () => {
    expect(scoreQuestion(q, [{ id: urn(1), cosine: 0.2, supersededCosine: 0.7 }], 10, 0.55)).toMatchObject({ notRecordedCorrect: false, topCosine: 0.7 });
  });

  it("never enter recall, hit rate or MRR", async () => {
    const run = await handRun();
    const withGold = summarize(run.questions.filter((r) => !r.notRecorded));
    for (const key of ["recall", "hitRate", "mrr", "exactRate"] as const) expect(run.overall[key], key).toBe(withGold[key]);
  });
});

// --- comparing ----------------------------------------------------------------------

describe("comparing two runs", () => {
  /** A second run in which a switch helped one stratum and hurt others. */
  const AFTER: Record<string, EvalHit[]> = {
    ...RESULTS,
    // The sprocket concept comes first now: a hit gained, and the exact value with it.
    "q-sprocket": [hit(6, 0.9), hit(5, 0.7)],
    // The warranty drops out of the results: a hit lost, and the exact value with it.
    "q-warranty": [hit(4, 0.7), hit(7, 0.6), hit(8, 0.5), hit(5, 0.4)],
    // Still a hit, with one gold concept fewer among the first three.
    "q-ship-and-care": [hit(7, 0.8), hit(3, 0.7), hit(5, 0.65), hit(8, 0.6)],
    // Something now looks like an answer to one, and nothing to the other.
    "q-moon": [hit(7, 0.58)],
    "q-mars": [hit(4, 0.5)],
  };
  const overridden = { ...HEADER, ranAt: "2026-06-15T11:00:00Z", retrieval: { ...HEADER.retrieval, similarThreshold: { value: 0.5, source: "run" } }, overrides: { similarThreshold: 0.5 }, notRecordedThreshold: 0.55 };

  it("gives the change per stratum and over all, and every question that changed", async () => {
    const c = compareEvaluations(await handRun(), await handRun(AFTER, overridden));
    // lookup after: q-returns (1, 1), q-sprocket (1, 1), q-warranty (0, 0): recall 2/3 as before, MRR 2/3 from 1/2.
    expect(c.strata.lookup!.delta.recall).toBeCloseTo(0, 12);
    expect(c.strata.lookup!.delta.mrr).toBeCloseTo(2 / 3 - 0.5, 12);
    expect(c.strata.lookup!.delta.exactRate).toBeCloseTo(0, 12);
    // multi: recall 2/3 → 1/3.
    expect(c.strata.multi!.delta).toMatchObject({ hitRate: 0, mrr: 0, exactRate: null, notRecordedRate: null });
    expect(c.strata.multi!.delta.recall).toBeCloseTo(-1 / 3, 12);
    expect(c.strata.history!.delta).toEqual({ recall: 0, hitRate: 0, mrr: 0, exactRate: 0, exactAttachedRate: 0, notRecordedRate: null });
    // absent: one right of three before (moon), one after (mars).
    expect(c.strata.absent!.delta).toEqual({ recall: null, hitRate: null, mrr: null, exactRate: null, exactAttachedRate: null, notRecordedRate: 0 });
    // All: recall (1 + 1 + 1/3 + 1 + 0) / 5 = 2/3, from 11/15.
    expect(c.overall.delta.recall).toBeCloseTo(2 / 3 - 11 / 15, 12);
    expect(c.overall.a!.recall).toBeCloseTo(11 / 15, 12);
    expect(c.overall.b!.recall).toBeCloseTo(2 / 3, 12);
    expect(c.flips).toEqual([
      { id: "q-ship-and-care", stratum: "multi", metric: "recall", change: "lost", from: 2 / 3, to: 1 / 3 },
      { id: "q-sprocket", stratum: "lookup", metric: "hit", change: "gained", from: false, to: true },
      { id: "q-sprocket", stratum: "lookup", metric: "exact", change: "gained", from: false, to: true },
      { id: "q-warranty", stratum: "lookup", metric: "hit", change: "lost", from: true, to: false },
      { id: "q-warranty", stratum: "lookup", metric: "exact", change: "lost", from: true, to: false },
      { id: "q-moon", stratum: "absent", metric: "not-recorded", change: "lost", from: true, to: false },
      { id: "q-mars", stratum: "absent", metric: "not-recorded", change: "gained", from: false, to: true },
    ]);
    expect(c.differences).toEqual(["similarThreshold: 0.55 → 0.5"]);
    expect([c.onlyInA, c.onlyInB]).toEqual([[], []]);
    const md = comparisonMarkdown(c);
    expect(md).toContain("- similarThreshold: 0.55 → 0.5");
    expect(md).toContain("| lookup | 0.667 → 0.667 (0.000) | 0.667 → 0.667 (0.000) | 0.500 → 0.667 (+0.167) | 0.667 → 0.667 (0.000) | 0.667 → 0.667 (0.000) | – → – (–) |");
    expect(md).toContain("| multi | 0.667 → 0.333 (−0.333) |");
    expect(md).toContain("## Questions that got better (3)");
    expect(md).toContain("- q-sprocket [lookup]: a gold concept is now among the results");
    expect(md).toContain("- q-mars [absent]: nothing looks like an answer now");
    expect(md).toContain("## Questions that got worse (4)");
    expect(md).toContain("- q-ship-and-care [multi]: recall 0.667 → 0.333");
    expect(md).toContain("- q-warranty [lookup]: the exact value is no longer found");
    expect(md).toContain("- q-moon [absent]: something now looks like an answer");
  });

  it("finds nothing between a run and itself", async () => {
    const run = await handRun();
    const c = compareEvaluations(run, run);
    expect(c.flips).toEqual([]);
    expect(c.differences).toEqual([]);
    expect(c.overall.delta).toEqual({ recall: 0, hitRate: 0, mrr: 0, exactRate: 0, exactAttachedRate: 0, notRecordedRate: 0 });
    expect(comparisonMarkdown(c)).toContain("Nothing that is recorded: same questions, index, settings and versions.");
  });

  it("says what else differs between the runs, and which questions only one of them has", async () => {
    const a = await handRun();
    const b = await handRun(RESULTS, { ...HEADER, k: 5, mode: "semantic", questionsSha256: "b".repeat(64), cliVersion: "0.14.0", index: { store: "vectors.example-large-embed.db", active: false, model: "example/large-embed", dimensions: 768, digest: "d2" } });
    b.questions = b.questions.filter((q) => q.id !== "q-moon");
    b.questions.push({ ...a.questions[0]!, id: "q-new" });
    const c = compareEvaluations(a, b);
    expect(c.differences).toEqual([
      "The question file changed between the runs: the numbers are over different questions or different gold.",
      "k: 3 → 5",
      "Ranking: hybrid → semantic",
      "Index: vectors.db → vectors.example-large-embed.db",
      "Index model: example/mini-embed, 384 dimensions → example/large-embed, 768 dimensions",
      "The index's content digest differs: the concepts ingested were not the same.",
      "mif-cli: 0.13.0 → 0.14.0",
    ]);
    expect(c.onlyInA).toEqual(["q-moon"]);
    expect(c.onlyInB).toEqual(["q-new"]);
    expect(c.a).toEqual({ ranAt: HEADER.ranAt, store: "vectors.db" });
  });

  it("reads back a saved run, and passes over text that is not one", async () => {
    const run = await handRun();
    expect(parseRun(serializeRun(run))).toEqual(run);
    for (const text of ["", "{", "[]", '{"version":1}', JSON.stringify({ ...run, kind: "other" }), JSON.stringify({ ...run, version: 2 })]) expect(parseRun(text)).toBeUndefined();
  });

  it("names a run's file by its time and index", () => {
    expect(runFileName("2026-06-15T10:00:05Z", "vectors.db")).toBe("20260615T100005Z-vectors.json");
    expect(runFileName("2026-06-15T10:00:05.123Z", "vectors.example-large-embed.db", 1)).toBe("20260615T100005Z-vectors.example-large-embed-2.json");
  });
});

// --- overrides ----------------------------------------------------------------------

describe("retrieval settings given for one run", () => {
  const base = resolveRetrieval({ ...DEFAULT_SETTINGS, duplicateThreshold: 0.6 }, { retrieval: { similarThreshold: 0.4 } });

  it("replace the value in force and are marked as the run's, with everything else as it was", () => {
    const o = overrideRetrieval(base, { similarThreshold: 0.7, accessTracking: true, embeddingModel: " widget-embed-v1 " });
    expect(o.problems).toEqual([]);
    expect(o.applied).toEqual({ similarThreshold: 0.7, accessTracking: true, embeddingModel: "widget-embed-v1" });
    expect(o.values).toEqual({ ...base.values, similarThreshold: 0.7, accessTracking: true, embeddingModel: "widget-embed-v1" });
    expect(o.settings.similarThreshold).toEqual({ value: 0.7, source: "run" });
    expect(o.settings.duplicateThreshold).toEqual({ value: 0.6, source: "device" });
    expect(o.settings.freshThreshold).toEqual({ value: 0.75, source: "default" });
    // The resolution it was made from is not changed.
    expect(base.settings.similarThreshold).toEqual({ value: 0.4, source: "vault" });
  });

  it("can be given for every retrieval setting there is", () => {
    for (const key of RETRIEVAL_KEY_NAMES) {
      const value = typeof RETRIEVAL_DEFAULTS[key] === "boolean" ? !RETRIEVAL_DEFAULTS[key] : typeof RETRIEVAL_DEFAULTS[key] === "number" ? (key === "ageingThreshold" ? 0.3 : 0.9) : key === "ontologyScope" ? "vault" : "example/other-embed";
      const o = overrideRetrieval(base, { [key]: value });
      expect(o.problems, key).toEqual([]);
      expect(o.settings[key], key).toEqual({ value, source: "run" });
    }
  });

  it("with none given are the settings in force", () => {
    for (const none of [undefined, {}, { similarThreshold: undefined }]) {
      const o = overrideRetrieval(base, none);
      expect(o.values).toEqual(base.values);
      expect(o.settings).toEqual(base.settings);
      expect(o.applied).toEqual({});
    }
  });

  it("report a key that is not a setting and a value the setting cannot take, and use neither", () => {
    const o = overrideRetrieval(base, { rerank: true, similarThreshold: 7, backgroundIngest: "yes", duplicateThreshold: 0.2 });
    expect(o.problems).toEqual([expect.stringMatching(/^rerank is not a retrieval setting; the settings are freshThreshold, /), "similarThreshold must be from 0 to 1, not 7", 'backgroundIngest must be true or false, not "yes"']);
    expect(o.applied).toEqual({ duplicateThreshold: 0.2 });
    expect(o.values.similarThreshold).toBe(0.4);
  });

  it("refuse freshness bands out of order", () => {
    const o = overrideRetrieval(base, { ageingThreshold: 0.8 });
    expect(o.problems).toEqual(["ageingThreshold (0.8) must be below freshThreshold (0.75)"]);
    expect(o.applied).toEqual({});
    expect(o.values.ageingThreshold).toBe(0.5);
  });
});

// --- a run against a bundle ---------------------------------------------------------

interface Spec {
  n: number;
  path: string;
  title: string;
  body: string;
  created: string;
  from?: string;
  until?: string;
  supersedes?: string;
}

const noteText = (s: Spec) =>
  [
    "---",
    `id: ${uuid(s.n)}`,
    "type: semantic",
    `created: ${s.created}`,
    `title: ${s.title}`,
    ...(s.from || s.until ? ["temporal:", '  "@type": TemporalMetadata', ...(s.from ? [`  validFrom: ${s.from}`, `  recordedAt: ${s.from}`] : []), ...(s.until ? [`  validUntil: ${s.until}`] : [])] : []),
    ...(s.supersedes ? ["relationships:", "  - type: supersedes", `    target: /${s.supersedes}`] : []),
    "---",
    `# ${s.title}`,
    "",
    s.body,
    "",
  ].join("\n");

const P = { 1: "policies/returns-v1.md", 2: "policies/returns-v2.md", 3: "policies/returns-v3.md", 4: "policies/shipping-zones.md", 5: "policies/gadget-warranty.md", 6: "notes/sprocket-oil.md", 7: "notes/widget-care.md", 8: "notes/gizmo-sizes.md" } as const;
const body = (n: number) => TEXT[n]!.split("\n")[1]!;
const title = (n: number) => TEXT[n]!.split("\n")[0]!;
const SPECS: Spec[] = [
  { n: 1, path: P[1], title: "Widget returns policy", body: "Widgets may be returned within 14 days of delivery.", created: "2025-01-01T00:00:00Z", from: "2025-01-01T00:00:00Z", until: "2025-07-01T00:00:00Z" },
  { n: 2, path: P[2], title: "Widget returns policy", body: "Widgets may be returned within 30 days of delivery.", created: "2025-07-01T00:00:00Z", from: "2025-07-01T00:00:00Z", until: "2026-01-01T00:00:00Z", supersedes: P[1] },
  { n: 3, path: P[3], title: title(3), body: body(3), created: "2026-01-01T00:00:00Z", from: "2026-01-01T00:00:00Z", supersedes: P[2] },
  ...[4, 5, 6, 7, 8].map((n) => ({ n, path: P[n as 4], title: title(n), body: body(n), created: "2025-02-01T00:00:00Z" })),
];

/** The store's own ranking for each question, before search folds it: old versions of the returns policy rank above the current one. */
const STORE: Record<string, Array<[number, number]>> = {
  "q-returns": [[1, 0.92], [2, 0.9], [3, 0.78], [4, 0.5], [7, 0.4], [8, 0.3]],
  "q-old-returns": [[1, 0.95], [4, 0.3]],
  "q-ship-and-care": [[7, 0.8], [3, 0.7], [8, 0.65], [4, 0.6], [5, 0.5]],
  "q-sprocket": [[5, 0.7], [8, 0.6], [7, 0.55], [6, 0.5]],
  "q-warranty": [[4, 0.7], [5, 0.66]],
  "q-moon": [[7, 0.3], [8, 0.2]],
  "q-mars": [[4, 0.6]],
  "q-ghost": [[1, 0.9]],
};

const MINI = { model: "example/mini-embed", modelVersion: "aaaa1111bbbb2222", dimensions: 384, normalized: true };
const REGISTRY = JSON.stringify({ version: 1, active: "vectors.db", indexes: { "vectors.db": { ...MINI, pluginVersion: "9.9.8", cliVersion: "0.13.0", builtAt: "2026-05-01T00:00:00.000Z", documents: 8, passages: 16, digest: "d1", previous: { digest: "d0" } } } });
/** The instant every run here judges validity at: version 3 of the returns policy is in force. */
const AT = new Date("2026-06-15T00:00:00Z");
const QUESTIONS = ".mif/eval/questions.yaml";

async function bundle(opts: { disk?: Record<string, string>; settings?: Partial<MifSettings>; questions?: string | null; store?: Record<string, Array<[number, number]>> } = {}) {
  const v = memoryApp(Object.fromEntries(SPECS.map((s) => [s.path, noteText(s)])));
  const disk = new Map<string, string>(Object.entries({ ".mif/vectors.db": "db", ...(opts.questions === null ? {} : { [QUESTIONS]: opts.questions ?? FILE }), ...(opts.disk ?? {}) }));
  (v.app.vault as { adapter: unknown }).adapter = { ...memoryAdapter(disk), remove: async (p: string) => void disk.delete(p) };
  const settings: MifSettings = { ...DEFAULT_SETTINGS, downloadOntologies: false, mifCliPath: "/bin/mif-cli", ...opts.settings };
  const ontologyStore = new OntologyStore(v.app as never, ".obsidian/plugins/mif");
  await ontologyStore.loadCache();
  const manager = new MifManager(v.app as never, () => settings, ontologyStore);
  await manager.loadBundles();
  await manager.scanAll();
  manager.rebuildIndexes();
  const ranking = opts.store ?? STORE;
  const byText = new Map(SET.questions.map((q) => [q.question, q.id]));
  const calls: string[][] = [];
  const exec = (_file: string, args: string[], _o: unknown, cb: (e: (Error & { code?: number }) | null, out: string, err: string) => void) => {
    const a = args.slice(2);
    if (a[0] === "--version") return cb(null, "mif-cli 0.13.0\n", "");
    calls.push(a);
    if (a[0] === "search") {
      const top = (ranking[byText.get(a[1]!) ?? ""] ?? []).slice(0, Number(a[a.indexOf("--limit") + 1]));
      const matches = top.map(([n, cosine]) => {
        const s = SPECS.find((x) => x.n === n)!;
        return { id: urn(n), score: cosine / 10, cosine, bm25: null, path: s.path, title: s.title, entity_type: null, concept_type: "semantic", heading: null, text: `${s.title}\n${s.body}`, span: null };
      });
      return cb(null, JSON.stringify({ matches }), "");
    }
    // Asked once per binary for the model it embeds with.
    if (a[0] === "ingest") return cb(null, `${a[1]}: lint=ok validate=ok roundtrip=lossless embedding_dim=384 passages=1 model=${MINI.model} model_version=${MINI.modelVersion} normalized=true stored=true (id=urn:mif:${uuid(0)}, db=/v/x)\n`, "");
    cb(null, "", "");
  };
  const cli = new MifCli(v.app as never, manager, () => settings, exec as never, () => ({ path: "", home: "/h", windows: false, isExecutable: () => false }));
  cli.pluginVersion = "9.9.9";
  const evaluation = new Evaluation(v.app as never, manager, cli, () => "9.9.9");
  const searches = () => calls.filter((a) => a[0] === "search");
  /** Every file beside the notes, and every note, as they stand now. */
  const snapshot = () => ({ disk: new Map(disk), notes: new Map(v.texts) });
  return { v, disk, settings, manager, cli, evaluation, calls, searches, snapshot };
}

const changed = (before: Map<string, string>, after: Map<string, string>) => [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k)).sort();
const sha256 = async (text: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))].map((b) => b.toString(16).padStart(2, "0")).join("");

describe("a run against a bundle", () => {
  it("scores what the validity-aware search returns: the same numbers as the hand-worked set, from the store's unfolded ranking", async () => {
    const b = await bundle();
    const out = (await b.evaluation.evaluate("", { at: AT })) as { run: EvalRun; file: string };
    const expected = await handRun();
    expect(out.run.questions).toEqual(expected.questions);
    expect(out.run.overall).toEqual(expected.overall);
    expect(out.run.strata).toEqual(expected.strata);
    // One search per question, each for more than k so that folding does not leave the page short: 3 × (k + 1).
    expect(b.searches().map((a) => [a[1], a[a.indexOf("--limit") + 1]])).toEqual(SET.questions.map((q) => [q.question, "12"]));
    expect(b.searches().every((a) => !a.includes("--mode"))).toBe(true);
  });

  it("does not take what a superseded version said as support for an exact value", async () => {
    const b = await bundle();
    const { run } = (await b.evaluation.evaluate("", { at: AT, save: false })) as { run: EvalRun };
    // Version 1 says "14 days" and is the store's best match; the result is version 3, and the value is a miss.
    expect(run.questions.find((q) => q.id === "q-old-returns")).toMatchObject({ ranked: [uuid(3), uuid(4)], hit: true, exact: { wanted: ["14 days"], found: false }, topCosine: 0.95 });
    // Asked about a date when version 1 was in force, the same question finds the value in version 1 itself.
    const then = (await b.evaluation.evaluate("", { at: new Date("2025-03-01T00:00:00Z"), save: false })) as { run: EvalRun };
    expect(then.run.questions.find((q) => q.id === "q-old-returns")).toMatchObject({ ranked: [uuid(1), uuid(4)], hit: false, exact: { found: true, in: uuid(1) } });
    expect(then.run.header.asOf).toBe("2025-03-01T00:00:00Z");
  });

  it("records the settings in force, the index's model record, the versions, the question file's hash and k", async () => {
    const b = await bundle({ disk: { ".mif/index.json": REGISTRY, ".mif/config.yaml": "obsidian_mif:\n  retrieval:\n    duplicateThreshold: 0.8\n" }, settings: { mislinkThreshold: 0.2 } });
    const { run } = (await b.evaluation.evaluate("", { at: AT })) as { run: EvalRun };
    const h = run.header;
    expect(h).toMatchObject({
      bundle: "", questionFile: QUESTIONS, questionsSha256: await sha256(FILE), k: 3, kFrom: "file", mode: "hybrid", asOf: "2026-06-15T00:00:00Z",
      notRecordedThreshold: 0.55, notRecordedThresholdFrom: "similarThreshold", pluginVersion: "9.9.9", cliVersion: "0.13.0", overrides: {},
      index: { store: "vectors.db", active: true, ...MINI, pluginVersion: "9.9.8", cliVersion: "0.13.0", builtAt: "2026-05-01T00:00:00.000Z", documents: 8, passages: 16, digest: "d1" },
      binaryModel: MINI,
    });
    expect(h.index).not.toHaveProperty("previous");
    expect(h.ranAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    // Every retrieval setting, with where its value comes from.
    expect(Object.keys(h.retrieval)).toEqual(RETRIEVAL_KEY_NAMES);
    expect(h.retrieval).toMatchObject({ duplicateThreshold: { value: 0.8, source: "vault" }, mislinkThreshold: { value: 0.2, source: "device" }, similarThreshold: { value: 0.55, source: "default" }, embeddingModel: { value: "", source: "default" } });
    const md = evaluationMarkdown(run);
    expect(md).toContain("- Index: vectors.db (the active index), example/mini-embed, version aaaa1111bbbb2222, 384 dimensions");
    expect(md).toContain("- mif-cli: 0.13.0, embedding with example/mini-embed, version aaaa1111bbbb2222, 384 dimensions");
    expect(md).toContain("duplicateThreshold 0.8 (vault file), similarThreshold 0.55 (default), mislinkThreshold 0.2 (this device)");
  });

  it("takes k from the run before the file, and the default when neither states it", async () => {
    const b = await bundle();
    const five = (await b.evaluation.evaluate("", { at: AT, k: 5, save: false })) as { run: EvalRun };
    expect(five.run.header).toMatchObject({ k: 5, kFrom: "run" });
    // With five results looked at, the fourth of q-ship-and-care counts: all three gold found.
    expect(five.run.questions.find((q) => q.id === "q-ship-and-care")).toMatchObject({ recall: 1, ranked: [uuid(7), uuid(3), uuid(8), uuid(4), uuid(5)] });
    expect(b.searches().at(-1)![b.searches().at(-1)!.indexOf("--limit") + 1]).toBe("18");
    const plain = await bundle({ questions: FILE.replace("k: 3\n", "") });
    expect(((await plain.evaluation.evaluate("", { at: AT, save: false })) as { run: EvalRun }).run.header).toMatchObject({ k: 10, kFrom: "default" });
  });

  it("writes one file, under .mif/local/eval/, and changes no note, ledger, registry, configuration or store", async () => {
    const b = await bundle({ disk: { ".mif/ingest-ledger.json": '{"version":1,"entries":{}}', ".mif/config.yaml": "namespaces: {}\n" } });
    const before = b.snapshot();
    const out = (await b.evaluation.evaluate("", { at: AT })) as { run: EvalRun; file: string };
    const after = b.snapshot();
    expect(changed(before.notes, after.notes)).toEqual([]);
    // The local-state folder is new, so its .gitignore comes with it; the run is the only other file.
    expect(changed(before.disk, after.disk)).toEqual([".mif/local/.gitignore", out.file].sort());
    expect(after.disk.get(".mif/local/.gitignore")).toBe("*\n");
    expect(out.file).toMatch(/^\.mif\/local\/eval\/\d{8}T\d{6}Z-vectors\.json$/);
    expect(parseRun(after.disk.get(out.file)!)).toEqual(out.run);
    expect(after.disk.get(out.file)!.endsWith("}\n")).toBe(true);
    // Only searches were asked of mif-cli: nothing was ingested, pruned or counted.
    expect(new Set(b.calls.map((a) => a[0]))).toEqual(new Set(["search"]));
    // A second run in the same second gets a name of its own.
    const again = (await b.evaluation.evaluate("", { at: AT })) as { file: string };
    expect(again.file).not.toBe(out.file);
    expect(changed(after.disk, b.snapshot().disk)).toEqual([again.file]);
  });

  it("with an index whose model is recorded writes nothing outside .mif/local/, and after the first search of a binary only the run", async () => {
    const b = await bundle({ disk: { ".mif/index.json": REGISTRY } });
    const before = b.snapshot();
    const first = (await b.evaluation.evaluate("", { at: AT })) as { file: string };
    const middle = b.snapshot();
    // Any search of an index with a recorded model asks a binary it has not met for its model, once, and notes it on this device.
    expect(changed(before.disk, middle.disk)).toEqual([".mif/local/.gitignore", ".mif/local/binary-model.json", first.file].sort());
    expect(middle.disk.get(".mif/index.json")).toBe(REGISTRY);
    const second = (await b.evaluation.evaluate("", { at: AT })) as { file: string };
    expect(changed(middle.disk, b.snapshot().disk)).toEqual([second.file]);
    expect(changed(before.notes, b.snapshot().notes)).toEqual([]);
  });

  it("saves nothing when told not to", async () => {
    const b = await bundle();
    const before = b.snapshot();
    const out = await b.evaluation.evaluate("", { at: AT, save: false });
    expect(out).not.toHaveProperty("file");
    expect(changed(before.disk, b.snapshot().disk)).toEqual([]);
  });

  it("uses a retrieval setting given for the run, records it as the run's, and leaves the configuration alone", async () => {
    const b = await bundle();
    const settingsBefore = JSON.stringify(b.settings);
    const { run } = (await b.evaluation.evaluate("", { at: AT, retrieval: { similarThreshold: 0.25 }, save: false })) as { run: EvalRun };
    expect(run.header).toMatchObject({ notRecordedThreshold: 0.25, notRecordedThresholdFrom: "similarThreshold", overrides: { similarThreshold: 0.25 } });
    expect(run.header.retrieval.similarThreshold).toEqual({ value: 0.25, source: "run" });
    expect(run.header.retrieval.duplicateThreshold).toEqual({ value: 0.55, source: "default" });
    // At 0.25 the best match of q-moon, 0.3, looks like an answer.
    expect(run.questions.find((q) => q.id === "q-moon")!.notRecordedCorrect).toBe(false);
    expect(run.overall.notRecordedRate).toBe(0);
    expect(evaluationMarkdown(run)).toContain("- Overridden for this run: similarThreshold 0.25");
    expect(evaluationMarkdown(run)).toContain("similarThreshold 0.25 (this run)");
    expect(JSON.stringify(b.settings)).toBe(settingsBefore);
    expect(b.manager.retrieval("").values.similarThreshold).toBe(0.55);
    expect(b.disk.has(".mif/config.yaml")).toBe(false);
    // A threshold given for the run itself wins over the setting.
    const own = (await b.evaluation.evaluate("", { at: AT, retrieval: { similarThreshold: 0.25 }, notRecordedThreshold: 0.65, save: false })) as { run: EvalRun };
    expect(own.run.header).toMatchObject({ notRecordedThreshold: 0.65, notRecordedThresholdFrom: "run" });
    expect(own.run.questions.find((q) => q.id === "q-mars")!.notRecordedCorrect).toBe(true);
  });

  it("hands the run's settings to the search itself: an expected model given for the run is checked there", async () => {
    const b = await bundle({ disk: { ".mif/index.json": REGISTRY } });
    const out = await b.evaluation.evaluate("", { at: AT, retrieval: { embeddingModel: "example/other-embed" } });
    expect(out).toEqual({ failed: expect.stringMatching(/^Question q-returns could not be searched: .*example\/other-embed/) });
    expect(b.searches()).toEqual([]);
    expect([...b.disk.keys()].filter((k) => k.startsWith(".mif/local/eval/"))).toEqual([]);
    // The same run with the model the index has goes through, and a plain search is as it was.
    expect(await b.evaluation.evaluate("", { at: AT, retrieval: { embeddingModel: MINI.model }, save: false })).toHaveProperty("run");
    expect(Array.isArray(await b.cli.search("", "How long is the gadget warranty?"))).toBe(true);
    expect(await b.cli.search("", "How long is the gadget warranty?", { retrieval: { embeddingModel: "example/other-embed" } })).toMatchObject({ title: expect.any(String) });
  });

  it("runs nothing when the question file or an option has a problem, and says every one", async () => {
    const bad = FILE.replace("    stratum: multi\n", "").replace(urn(6), urn(99));
    const b = await bundle({ questions: bad });
    const before = b.snapshot();
    expect(await b.evaluation.evaluate("", { at: AT, k: 0, notRecordedThreshold: 2, index: "vectors.other.db", mode: "fast" as never, retrieval: { similarThreshold: 7, rerank: true } })).toEqual({
      problems: [
        "question q-ship-and-care, stratum: is missing",
        `question q-sprocket, gold: no concept of this bundle has the id ${uuid(99)}`,
        "The result count must be a whole number from 1 to 100, not 0.",
        "The not-recorded threshold must be a number from 0 to 1, not 2.",
        "The ranking must be hybrid or semantic, not fast.",
        "Retrieval setting for this run: similarThreshold must be from 0 to 1, not 7.",
        expect.stringMatching(/^Retrieval setting for this run: rerank is not a retrieval setting; /),
        "vectors.other.db is not an index of this bundle. It has: vectors.db.",
      ],
    });
    expect(b.calls).toEqual([]);
    expect(changed(before.disk, b.snapshot().disk)).toEqual([]);
  });

  it("says where the question file should be when there is none, and reads one from another path", async () => {
    const b = await bundle({ questions: null, disk: { "eval/other-questions.yaml": FILE } });
    expect(await b.evaluation.evaluate("", { at: AT })).toEqual({ problems: ["There is no question file at .mif/eval/questions.yaml. “Create the evaluation question file” writes one to fill in."] });
    const out = (await b.evaluation.evaluate("", { at: AT, file: "/eval/other-questions.yaml", save: false })) as { run: EvalRun };
    expect(out.run.header.questionFile).toBe("eval/other-questions.yaml");
    expect(out.run.overall.questions).toBe(8);
    expect(await b.evaluation.evaluate("", { file: "../outside.yaml" })).toEqual({ problems: ["../outside.yaml is not a path inside the vault."] });
  });

  it("stops between questions with nothing saved, and reports a search that failed with its question", async () => {
    const b = await bundle();
    let asked = 0;
    expect(await b.evaluation.evaluate("", { at: AT, stopped: () => asked++ >= 3 })).toEqual({ stopped: 3 });
    expect(b.searches()).toHaveLength(3);
    expect([...b.disk.keys()].some((k) => k.startsWith(".mif/local"))).toBe(false);
    const none = await bundle({ disk: {} });
    none.disk.delete(".mif/vectors.db");
    expect(await none.evaluation.evaluate("", { at: AT })).toEqual({ failed: expect.stringMatching(/^Question q-returns could not be searched: Nothing ingested yet/) });
  });

  it("says why when mif-cli is not there", async () => {
    const b = await bundle({ settings: { mifCliPath: "" } });
    expect(await b.evaluation.evaluate("", { at: AT })).toEqual({ problems: [expect.stringMatching(/^The evaluation searches with mif-cli: /)] });
  });

  it("writes the template once, where the question file belongs, and never over a file that is there", async () => {
    const b = await bundle({ questions: null });
    expect(await b.evaluation.writeTemplate("")).toEqual({ path: QUESTIONS, created: true });
    expect(b.disk.get(QUESTIONS)).toBe(QUESTIONS_TEMPLATE);
    expect(await b.evaluation.evaluate("", { at: AT })).toEqual({ problems: ["questions: is empty; add at least one question"] });
    b.disk.set(QUESTIONS, FILE);
    expect(await b.evaluation.writeTemplate("")).toEqual({ path: QUESTIONS, created: false });
    expect(b.disk.get(QUESTIONS)).toBe(FILE);
  });

  it("lists saved runs latest first, passes over files that are not runs, and compares two", async () => {
    const b = await bundle();
    expect(await b.evaluation.runs("")).toEqual([]);
    const first = (await b.evaluation.evaluate("", { at: AT })) as { run: EvalRun; file: string };
    const second = (await b.evaluation.evaluate("", { at: AT, retrieval: { similarThreshold: 0.25 } })) as { run: EvalRun; file: string };
    b.disk.set(".mif/local/eval/notes.json", "{}");
    b.disk.set(".mif/local/eval/readme.txt", "x");
    const runs = await b.evaluation.runs("");
    expect(runs.map((r) => r.path)).toEqual([second.file, first.file]);
    expect(runs[0]!.name).toBe(second.file.slice(".mif/local/eval/".length));
    expect(runs[1]!.run).toEqual(first.run);
    const c = b.evaluation.compare(runs[1]!.run, runs[0]!.run);
    expect(c.differences).toEqual(["Not-recorded threshold: 0.55 → 0.25", "similarThreshold: 0.55 → 0.25"]);
    expect(c.flips).toEqual([{ id: "q-moon", stratum: "absent", metric: "not-recorded", change: "lost", from: true, to: false }]);
    expect(savedRunText(runs[0]!)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z · vectors\.db · k 3 · hybrid · recall 0\.733, exact 0\.500, not recorded 0\.000 · similarThreshold=0\.25$/);
  });

  it("saves a report as a note only when asked, under a name nothing has", async () => {
    const b = await bundle();
    const { run } = (await b.evaluation.evaluate("", { at: AT, save: false })) as { run: EvalRun };
    const notesBefore = new Set(b.v.texts.keys());
    const path = await b.evaluation.saveNote("", "Retrieval evaluation 2026-06-15T100000Z", evaluationMarkdown(run));
    expect(path).toBe("Retrieval evaluation 2026-06-15T100000Z.md");
    expect(b.v.texts.get(path)).toBe(evaluationMarkdown(run));
    expect(await b.evaluation.saveNote("", "Retrieval evaluation 2026-06-15T100000Z", "again")).toBe("Retrieval evaluation 2026-06-15T100000Z 2.md");
    expect([...b.v.texts.keys()].filter((k) => !notesBefore.has(k))).toHaveLength(2);
  });

  it("is on the plugin API", async () => {
    const b = await bundle();
    const api = new MifApi(b.manager, b.evaluation);
    const loaded = await api.evaluation!.questions("");
    expect(loaded).toMatchObject({ path: QUESTIONS, exists: true, problems: [], sha256: await sha256(FILE) });
    expect(loaded.set!.questions).toHaveLength(8);
    const out = (await api.evaluation!.run("", { at: AT })) as { run: EvalRun; file: string };
    expect(out.run.overall.hitRate).toBe(0.8);
    expect((await api.evaluation!.runs("")).map((r) => r.path)).toEqual([out.file]);
    expect(api.evaluation!.compare(out.run, out.run).flips).toEqual([]);
    expect(new MifApi(b.manager).evaluation).toBeUndefined();
  });
});

// --- the dialog ---------------------------------------------------------------------

describe("the run dialog", () => {
  const empty = { file: QUESTIONS, k: "", index: "", mode: "hybrid", threshold: "", retrieval: {} };

  it("turns empty fields into no option at all", () => {
    expect(runOptions(empty, QUESTIONS)).toEqual({});
  });

  it("turns what was typed into options, each setting by its type", () => {
    expect(runOptions({ file: " eval/q.yaml ", k: "5", index: "vectors.example-large-embed.db", mode: "semantic", threshold: "0.6", retrieval: { similarThreshold: "0.4", accessTracking: "false", backgroundIngest: "true", embeddingModel: "example/mini-embed", duplicateThreshold: " " } }, QUESTIONS)).toEqual({
      file: "eval/q.yaml", k: 5, index: "vectors.example-large-embed.db", mode: "semantic", notRecordedThreshold: 0.6,
      retrieval: { similarThreshold: 0.4, accessTracking: false, backgroundIngest: true, embeddingModel: "example/mini-embed" },
    });
  });

  it("passes on a number that is not one, so the run refuses it by name", async () => {
    const o = runOptions({ ...empty, k: "ten", retrieval: { similarThreshold: "high" } }, QUESTIONS);
    const b = await bundle();
    expect(await b.evaluation.evaluate("", o)).toEqual({ problems: ["The result count must be a whole number from 1 to 100, not NaN.", "Retrieval setting for this run: similarThreshold must be a number, not NaN."] });
  });

  it("runs, hands the run on, and saves it", async () => {
    const b = await bundle();
    const done: Array<{ run: EvalRun; file?: string }> = [];
    const modal = new EvaluationModal(b.v.app as never, b.evaluation, b.manager, "", [], (r) => done.push(r));
    modal.onOpen();
    expect(modal.contentEl.textContent).toContain("Nothing is sent anywhere and no note is changed. The run is saved on this device, under .mif/local/eval.");
    await modal.run();
    expect(done).toHaveLength(1);
    expect(done[0]!.run.overall.questions).toBe(8);
    expect(b.disk.has(done[0]!.file!)).toBe(true);
  });

  it("shows every problem and runs nothing", async () => {
    const b = await bundle({ questions: FILE.replace("    stratum: multi\n", "") });
    const done: unknown[] = [];
    const modal = new EvaluationModal(b.v.app as never, b.evaluation, b.manager, "", [], (r) => done.push(r));
    await modal.run();
    expect(done).toEqual([]);
    expect([...modal.contentEl.querySelectorAll(".mif-eval-problems li")].map((li) => li.textContent)).toEqual(["question q-ship-and-care, stratum: is missing"]);
    expect(modal.contentEl.textContent).toContain("Nothing was run. There is a problem to fix first:");
    expect(b.calls).toEqual([]);
  });

  it("says so when a search fails, and when the run is stopped by closing the dialog", async () => {
    const none = await bundle();
    none.disk.delete(".mif/vectors.db");
    const failed = new EvaluationModal(none.v.app as never, none.evaluation, none.manager, "", [], () => {});
    await failed.run();
    expect(failed.contentEl.querySelector(".mif-eval-problems li")!.textContent).toMatch(/^Question q-returns could not be searched: Nothing ingested yet.* Nothing was saved\.$/);

    const b = await bundle();
    const done: unknown[] = [];
    const modal = new EvaluationModal(b.v.app as never, b.evaluation, b.manager, "", [], (r) => done.push(r));
    const running = modal.run();
    modal.onClose();
    await running;
    expect(done).toEqual([]);
    expect(notices.at(-1)).toMatch(/^MIF: the evaluation was stopped after \d questions?\. Nothing was saved\.$/);
    expect([...b.disk.keys()].some((k) => k.startsWith(".mif/local/eval/"))).toBe(false);
  });
});
