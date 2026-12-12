// The pure parts of what the plugin adds to a search: the context line, the
// keyword ranking and its terms, reciprocal rank fusion, and the one hop of
// relationships. Every number below is worked by hand from the documented
// formulas. All content is invented.

import { describe, expect, it } from "vitest";

import {
  BM25_B, BM25_K1, buildKeywordIndex, CONTEXT_LINE_MAX, CONTEXT_RELATIONSHIPS, contextLine, EXPAND_HITS, EXPAND_NEIGHBOURS, expandRows, FIELD_WEIGHTS, fuseRanks, keywordPassage, keywordRank, openingText, RRF_K,
  tokenize, typeRank,
  type ExpansionSource, type KeywordDoc, type RelatedEdge, type RelatedTitle,
} from "../src/engine";

describe("the context line", () => {
  const fm = {
    id: "00000000-0000-4000-8000-000000000001",
    type: "semantic",
    title: "Gasket tolerance",
    namespace: "_semantic/parts",
    tags: ["seals", "tolerances"],
    summary: "How far a seal ring may sit from its seat.",
    entity: { "@type": "EntityReference", name: "Seal ring", entity_type: "component", material: "nitrile", rated_bar: 16, nested: { ignored: true } },
    properties: { status: "approved", list: ["ignored"] },
    temporal: { "@type": "TemporalMetadata", validFrom: "2026-01-01T00:00:00Z", recordedAt: "2026-01-02T00:00:00Z" },
  };
  const related: RelatedTitle[] = [
    { type: "relates-to", direction: "outgoing", title: "Pump overview" },
    { type: "uses", direction: "incoming", title: "Assembly steps" },
    { type: "wd:fits", direction: "outgoing", title: "Pump housing" },
    { type: "supersedes", direction: "outgoing", title: "Gasket tolerance, first issue" },
  ];

  it("says what the concept is from its fields and relationships, in a fixed order", () => {
    expect(contextLine(fm, related)).toBe(
      "[semantic · component] Gasket tolerance | namespace _semantic/parts | tags seals, tolerances | entity Seal ring | material: nitrile | rated_bar: 16 | status: approved | " +
        "How far a seal ring may sit from its seat. | valid from 2026-01-01, recorded 2026-01-02 | wd:fits → Pump housing | supersedes → Gasket tolerance, first issue | uses ← Assembly steps | relates-to → Pump overview",
    );
  });

  it("is the same whatever order the relationships come in, and names each once", () => {
    const line = contextLine(fm, related);
    expect(contextLine(fm, [...related].reverse())).toBe(line);
    expect(contextLine(fm, [...related, ...related])).toBe(line);
  });

  it("puts the most specific relationship types first: declared, then core, then relates-to", () => {
    expect([typeRank("wd:fits"), typeRank("supersedes"), typeRank("relates-to")]).toEqual([0, 1, 2]);
    const many = Array.from({ length: 10 }, (_, i): RelatedTitle => ({ type: "relates-to", direction: "outgoing", title: `Note ${String(i).padStart(2, "0")}` }));
    const line = contextLine({ type: "semantic", title: "Hub" }, [...many, { type: "part-of", direction: "incoming", title: "Spoke" }]);
    // The cap is on how many are named; the core type is kept and the last relates-to ones go.
    expect(line).toBe(`[semantic] Hub | part-of ← Spoke | ${many.slice(0, CONTEXT_RELATIONSHIPS - 1).map((r) => `relates-to → ${r.title}`).join(" | ")}`);
  });

  it("leaves out what the note does not state", () => {
    expect(contextLine({ type: "episodic", title: "Line stop" })).toBe("[episodic] Line stop");
    expect(contextLine({ type: "semantic", title: "Seal ring", entity: { name: "Seal ring", entity_type: "component" } })).toBe("[semantic · component] Seal ring");
    expect(contextLine({})).toBe("");
  });

  it("never runs past its cap: the summary goes first, then fields, tags, dates, the namespace, and relationships from the last", () => {
    const long = { ...fm, summary: "s".repeat(200), tags: Array.from({ length: 12 }, (_, i) => `tag-number-${i}`) };
    const line = contextLine(long, related);
    expect(line.length).toBeLessThanOrEqual(CONTEXT_LINE_MAX);
    expect(line).not.toContain("sss");
    expect(line).toContain("wd:fits → Pump housing");
    expect(line).toContain("namespace _semantic/parts");
    const wide = contextLine({ type: "semantic", title: "T".repeat(90), namespace: "n".repeat(250) }, Array.from({ length: 6 }, (_, i): RelatedTitle => ({ type: "uses", direction: "outgoing", title: `${"R".repeat(60)}${i}` })));
    expect(wide.length).toBeLessThanOrEqual(CONTEXT_LINE_MAX);
    expect(wide.startsWith(`[semantic] ${"T".repeat(90)} | uses → ${"R".repeat(60)}0`)).toBe(true);
    expect(wide).not.toContain("namespace");
  });

  it("gives a neighbour's text: the summary, else the first paragraph that is not a heading", () => {
    expect(openingText({ summary: "  A short\nsummary. " }, "# T\n\nBody.", 300)).toBe("A short summary.");
    expect(openingText({}, "# Title\n\n## Scope\n\nFirst  paragraph\nof the body.\n\nSecond.", 300)).toBe("First paragraph of the body.");
    expect(openingText({}, "# Only a heading\n", 300)).toBe("");
    expect(openingText({}, "x".repeat(400), 300)).toBe(`${"x".repeat(299)}…`);
  });
});

describe("terms", () => {
  it("folds case and compatibility forms, and keeps letters of any script with their marks", () => {
    expect(tokenize("The Widget’s RETURN window")).toEqual(["the", "widget", "s", "return", "window"]);
    expect(tokenize("ＡＢＣ １２ Café naïve Ünïcode")).toEqual(["abc", "12", "café", "naïve", "ünïcode"]);
    expect(tokenize("Größe Ελληνικά Кириллица")).toEqual(["größe", "ελληνικά", "кириллица"]);
  });

  it("gives an identifier whole, by part, and by run of parts", () => {
    expect(tokenize("CON-P-92.")).toEqual(["con", "p", "92", "con-p-92", "con-p", "p-92"]);
    expect(tokenize("p-92")).toEqual(["p", "92", "p-92"]);
    // The joiner written does not matter.
    expect(tokenize("con_p.92")).toContain("con-p-92");
    expect(tokenize("docs/how-to:setup")).toEqual(expect.arrayContaining(["docs", "how", "to", "setup", "docs-how-to-setup", "how-to"]));
    // Past six parts: whole and by part only.
    expect(tokenize("a-b-c-d-e-f-g")).toEqual(["a", "b", "c", "d", "e", "f", "g", "a-b-c-d-e-f-g"]);
    expect(tokenize("ends. with, punctuation:")).toEqual(["ends", "with", "punctuation"]);
  });

  it("also indexes pairs of characters in scripts written without spaces", () => {
    expect(tokenize("返品方針")).toEqual(["返品方針", "返品", "品方", "方針"]);
  });
});

describe("the keyword ranking", () => {
  const docs: KeywordDoc[] = [
    { key: "d1", title: "alpha", context: "", body: "beta beta gamma" },
    { key: "d2", title: "delta", context: "", body: "beta" },
    { key: "d3", title: "gamma", context: "", body: "epsilon" },
  ];
  const index = buildKeywordIndex(docs);
  // A term in n of N documents weighs ln(1 + (N − n + 0.5) / (n + 0.5)).
  const idf = (n: number, N = 3) => Math.log(1 + (N - n + 0.5) / (n + 0.5));
  // A field's count, weighted and normalised by the field's length against its mean.
  const part = (weight: number, count: number, length: number, mean: number) => (weight * count) / (1 - BM25_B + (BM25_B * length) / mean);
  const score = (termWeight: number, tf: number) => (termWeight * tf) / (BM25_K1 + tf);

  it("uses the documented constants", () => {
    expect([BM25_K1, BM25_B, FIELD_WEIGHTS, RRF_K]).toEqual([1.2, 0.75, { title: 3, context: 2, body: 1 }, 60]);
  });

  it("scores by BM25F: worked by hand for a term in the body", () => {
    // "beta": in 2 of 3 documents. Body lengths 3, 1, 1; mean 5/3.
    const d1 = score(idf(2), part(1, 2, 3, 5 / 3)); // tf 2 / 1.6 = 1.25
    const d2 = score(idf(2), part(1, 1, 1, 5 / 3)); // tf 1 / 0.7
    expect(part(1, 2, 3, 5 / 3)).toBeCloseTo(1.25, 12);
    const ranked = keywordRank(index, "beta");
    expect(ranked.map((r) => r.key)).toEqual(["d2", "d1"]);
    expect(ranked[0]!.score).toBeCloseTo(d2, 12);
    expect(ranked[1]!.score).toBeCloseTo(d1, 12);
  });

  it("counts a term in the title three times one in the body", () => {
    // "gamma": the title of d3 (length 1, mean 1) and the body of d1.
    const ranked = keywordRank(index, "GAMMA");
    expect(ranked.map((r) => r.key)).toEqual(["d3", "d1"]);
    expect(ranked[0]!.score).toBeCloseTo(score(idf(2), part(3, 1, 1, 1)), 12);
    expect(ranked[1]!.score).toBeCloseTo(score(idf(2), part(1, 1, 3, 5 / 3)), 12);
  });

  it("adds up the terms of a query, each once, and lists only documents that share one", () => {
    const both = keywordRank(index, "beta gamma gamma");
    expect(both.map((r) => r.key)).toEqual(["d1", "d3", "d2"]);
    expect(both[0]!.score).toBeCloseTo(score(idf(2), part(1, 2, 3, 5 / 3)) + score(idf(2), part(1, 1, 3, 5 / 3)), 12);
    expect(keywordRank(index, "zeta")).toEqual([]);
    expect(keywordRank(index, "")).toEqual([]);
  });

  it("reads the context line as a field of its own, weighted between title and body", () => {
    const withContext = buildKeywordIndex([
      { key: "a", title: "Lockout steps", context: "[procedural] Lockout steps | applies-to → Brindlewick press", body: "Isolate power before maintenance." },
      { key: "b", title: "Brindlewick press", context: "[semantic] Brindlewick press | applies-to ← Lockout steps", body: "A press for stamping widget casings." },
      { key: "c", title: "Canteen menu", context: "[semantic] Canteen menu", body: "Soup on Mondays." },
    ]);
    expect(keywordRank(withContext, "brindlewick").map((r) => r.key)).toEqual(["b", "a"]);
    const without = buildKeywordIndex([
      { key: "a", title: "Lockout steps", context: "", body: "Isolate power before maintenance." },
      { key: "b", title: "Brindlewick press", context: "", body: "A press for stamping widget casings." },
    ]);
    expect(keywordRank(without, "brindlewick").map((r) => r.key)).toEqual(["b"]);
  });

  it("finds an identifier whole and by part, the whole match first", () => {
    const parts = buildKeywordIndex([
      { key: "exact", title: "Housing", context: "", body: "See part CON-P-92 for the housing." },
      { key: "partial", title: "Other", context: "", body: "Bin 92 holds spare bolts and nuts." },
      { key: "none", title: "Else", context: "", body: "Nothing of the kind here at all." },
    ]);
    expect(keywordRank(parts, "con-p-92").map((r) => r.key)).toEqual(["exact", "partial"]);
    expect(keywordRank(parts, "P-92").map((r) => r.key)).toEqual(["exact", "partial"]);
    expect(keywordRank(parts, "con").map((r) => r.key)).toEqual(["exact"]);
  });

  it("leaves documents out before cutting the list, and breaks ties by key", () => {
    const same = buildKeywordIndex([
      { key: "z", title: "", context: "", body: "widget" },
      { key: "a", title: "", context: "", body: "widget" },
      { key: "m", title: "", context: "", body: "widget" },
    ]);
    expect(keywordRank(same, "widget").map((r) => r.key)).toEqual(["a", "m", "z"]);
    expect(keywordRank(same, "widget", { limit: 2 }).map((r) => r.key)).toEqual(["a", "m"]);
    expect(keywordRank(same, "widget", { limit: 2, allow: (k) => k !== "a" }).map((r) => r.key)).toEqual(["m", "z"]);
  });

  it("builds an index of a few thousand concepts, context lines included, in well under a second or two", () => {
    const words = ["widget", "gadget", "sprocket", "flange", "gasket", "press", "housing", "return", "policy", "warranty", "tolerance", "supplier", "invoice", "batch", "inspection", "torque"];
    const body = (i: number) => Array.from({ length: 150 }, (_, w) => words[(i * 7 + w * 13 + (w % 5) * i) % words.length]).join(" ");
    const started = performance.now();
    const made: KeywordDoc[] = Array.from({ length: 3000 }, (_, i) => ({
      key: `notes/n${i}.md`,
      title: `Note ${i} on ${words[i % words.length]}`,
      context: contextLine({ type: "semantic", title: `Note ${i}`, namespace: "_semantic/notes", tags: [words[i % 16]!, words[(i + 3) % 16]!] }, [
        { type: "uses", direction: "outgoing", title: `Note ${(i + 1) % 3000}` },
        { type: "relates-to", direction: "incoming", title: `Note ${(i + 2999) % 3000}` },
      ]),
      body: body(i),
    }));
    const big = buildKeywordIndex(made);
    const took = performance.now() - started;
    expect(big.keys).toHaveLength(3000);
    expect(keywordRank(big, "note 1500 sprocket", { limit: 10 })).toHaveLength(10);
    // Generous: the point is that it is a fraction of a second on an ordinary machine, not that it is exact.
    expect(took).toBeLessThan(10_000);
  });

  it("picks the paragraph of a body that holds the most of the query's terms", () => {
    const body = "# Returns\n\nWidgets ship in boxes.\n\n## Window\n\nA widget may be returned\nwithin 45 days.\n\n## Other\n\nReturned widgets are inspected within a week.\n";
    expect(keywordPassage(body, "returned within 45 days")).toEqual({ text: "A widget may be returned within 45 days.", heading: "Window", startLine: 7 });
    expect(keywordPassage(body, "boxes")).toEqual({ text: "Widgets ship in boxes.", heading: "Returns", startLine: 3 });
    // Equal counts: the first paragraph that has them.
    expect(keywordPassage(body, "returned")!.heading).toBe("Window");
    expect(keywordPassage(body, "sprocket")).toBeUndefined();
    expect(keywordPassage("No heading here, only widgets.", "widgets")).toEqual({ text: "No heading here, only widgets.", startLine: 1 });
  });
});

describe("reciprocal rank fusion", () => {
  it("adds 1 / (60 + rank) for each list a key is in", () => {
    const out = fuseRanks([["a", "b", "c"], ["c", "a", "d"]]);
    expect(out.map((f) => f.key)).toEqual(["a", "c", "b", "d"]);
    expect(out[0]).toEqual({ key: "a", score: 1 / 61 + 1 / 62, ranks: [1, 2] });
    expect(out[1]).toEqual({ key: "c", score: 1 / 63 + 1 / 61, ranks: [3, 1] });
    expect(out[2]).toEqual({ key: "b", score: 1 / 62, ranks: [2, undefined] });
    expect(out[3]).toEqual({ key: "d", score: 1 / 63, ranks: [undefined, 3] });
  });

  it("breaks a tie for the first list, then by key", () => {
    // Each found by one list alone, at the same ranks: the first list's come first.
    expect(fuseRanks([["s1", "s2"], ["k1", "k2"]]).map((f) => f.key)).toEqual(["s1", "k1", "s2", "k2"]);
    expect(fuseRanks([[], ["b", "a"]]).map((f) => f.key)).toEqual(["b", "a"]);
    expect(fuseRanks([["x"], []], 0)).toEqual([{ key: "x", score: 1, ranks: [1, undefined] }]);
  });

  it("counts a key listed twice at its first place, and leaves one list as it was", () => {
    expect(fuseRanks([["a", "b", "a", "c"]]).map((f) => [f.key, f.ranks[0]])).toEqual([["a", 1], ["b", 2], ["c", 3]]);
    expect(fuseRanks([["c", "a", "b"], []]).map((f) => f.key)).toEqual(["c", "a", "b"]);
  });
});

describe("one hop of relationships", () => {
  const edges: Record<string, RelatedEdge[]> = {
    press: [
      { type: "relates-to", direction: "outgoing", path: "overview" },
      { type: "uses", direction: "incoming", path: "steps" },
      { type: "wd:covered-by", direction: "outgoing", path: "warranty" },
      { type: "uses", direction: "outgoing", path: "die" },
      { type: "supersedes", direction: "outgoing", path: "old-press" },
      { type: "relates-to", direction: "incoming", path: "warranty" },
      { type: "relates-to", direction: "outgoing", path: "canteen" },
    ],
    die: [{ type: "uses", direction: "incoming", path: "press" }],
  };
  const source = (over: Partial<ExpansionSource> = {}): ExpansionSource => ({ edges: (p) => edges[p] ?? [], text: (p) => `Text of ${p}.`, current: (p) => p !== "old-press", ...over });

  it("attaches neighbours in order of how much the relationship says, each once, and only those that hold", () => {
    const [press] = expandRows(["press"], source());
    expect(press).toEqual([
      { type: "wd:covered-by", direction: "outgoing", path: "warranty", text: "Text of warranty." },
      { type: "uses", direction: "outgoing", path: "die", text: "Text of die." },
      { type: "uses", direction: "incoming", path: "steps", text: "Text of steps." },
      // old-press is superseded and left out; the fourth place goes to the first relates-to by path.
      { type: "relates-to", direction: "outgoing", path: "canteen", text: "Text of canteen." },
    ]);
    expect(press).toHaveLength(EXPAND_NEIGHBOURS);
  });

  it("marks a neighbour that is itself a result with its number, and gives it no text", () => {
    const out = expandRows(["press", undefined, "die"], source(), { offset: 10 });
    expect(out[0]![1]).toEqual({ type: "uses", direction: "outgoing", path: "die", also: 13 });
    expect(out[1]).toEqual([]);
    expect(out[2]).toEqual([{ type: "uses", direction: "incoming", path: "press", also: 11 }]);
  });

  it("expands only the first results of a page, and has a list for every result", () => {
    const paths = ["a", "b", "c", "d", "e", "press"];
    const out = expandRows(paths, source());
    expect(out).toHaveLength(6);
    expect(out[EXPAND_HITS]).toEqual([]);
    expect(expandRows(paths, source(), { hits: 6, neighbours: 1 })[5]).toEqual([{ type: "wd:covered-by", direction: "outgoing", path: "warranty", text: "Text of warranty." }]);
  });

  it("lists a neighbour with no text when it has none, and never the result itself", () => {
    const out = expandRows(["die"], source({ edges: () => [{ type: "uses", direction: "outgoing", path: "die" }, { type: "uses", direction: "outgoing", path: "press" }], text: () => undefined }));
    expect(out).toEqual([[{ type: "uses", direction: "outgoing", path: "press" }]]);
  });
});
