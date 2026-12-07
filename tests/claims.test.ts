// Claims against their sources (src/engine/claims.ts): the figures and dates a
// line asserts, the lines a cited concept does not bear out, citations the text
// and the frontmatter disagree on, the lines that rest on a changed statement,
// and the typed relationship a document's own text states.

import { describe, expect, it } from "vitest";

import {
  buildIndex,
  buildRegistry,
  bundleDiagnostics,
  checkClaims,
  citationMismatches,
  dependentLines,
  lineFigures,
  LinkResolver,
  proseLines,
  removedLines,
  statedRelationship,
  toBundleConcept,
  type BundleConcept,
} from "../src/engine";

const note = (path: string, body: string, extra = "") =>
  toBundleConcept(path, `---
id: ${path.replace(/[^a-z0-9]/gi, "-")}
type: semantic
created: 2026-01-01T00:00:00Z
title: ${path.split("/").pop()!.replace(/\.md$/, "")}
${extra}---
${body}
`)!;

const indexOf = (...concepts: BundleConcept[]) => buildIndex(concepts, buildRegistry(null), concepts.map((c) => c.path));

describe("the figures and dates a line asserts", () => {
  it("reads numbers with a unit, numbers of two or more digits, and ISO dates", () => {
    expect(lineFigures("Throughput rose 45% to 1,200 requests, a 3x gain, by 2026-03-01.")).toEqual({ figures: ["45", "1200", "3"], dates: ["2026-03-01"] });
    expect(lineFigures("It costs $4.5M and serves 9 teams.")).toEqual({ figures: ["4.5"], dates: [] });
  });

  it("keeps a figure that only follows a locator", () => {
    expect(lineFigures("After step 3 and 45 widgets failed").figures).toEqual(["45"]);
    expect(lineFigures("See lines 12 and 14, pages 30 to 32 of the report, and rows 10-20").figures).toEqual([]);
  });
  it("leaves out ids, link text, URLs, code, timestamps, versions, file names and locators", () => {
    const none = [
      "See CON-P-92 and EXP-2026-03 in [[Report 2025]].",
      "Read [the 2024 plan](plans/plan-2024.md) at https://example.test/v/2030/page.",
      "Run `sleep 30` as in notes-17.md, at 10:45 or 00:14:32.",
      "Release 2.14.0 (see page 12, lines 40-52, §5.4.1, step 11, Q3, P30D).",
      "- 2026-04-02 Decided to go ahead.",
      "Record 7b3c1e90-5a2f-4c8d-9e10-2f6a4b8c1d3e was kept.",
      "12. A numbered item.",
    ];
    for (const line of none) expect(lineFigures(line), line).toEqual({ figures: [], dates: [] });
  });

  it("does not read a source list's leading reference label as a figure", () => {
    expect(lineFigures("- [23] Kit: [Routing model](routing.md) and the records linked above.")).toEqual({ figures: [], dates: [] });
    expect(lineFigures("[7] Pricing page, read 2026-11-03.")).toEqual({ figures: [], dates: ["2026-11-03"] });
    // Only the label: a bracketed number further on, and a figure after the label, are still read.
    expect(lineFigures("- [23] Costs rose 40% ([12] in the appendix).").figures).toEqual(["40", "12"]);
  });
});

describe("prose lines", () => {
  it("skips headings, code, embeds, comments and the mirrored sections", () => {
    const body = ["# T", "one", "```", "45 in code", "```", "![[img.png]]", "%% hidden %%", "## Relationships", "", "- relates-to [B](/b.md)", "### Sub", "still mirror", "## After", "two"].join("\n");
    expect(proseLines(body).map((l) => l.text)).toEqual(["one", "two"]);
  });
});

describe("the claim check", () => {
  const source = note("sources/load-test.md", "# Load test\n\nThroughput reached 45 requests per second on 3 March 2026.\nThe budget is 900 dollars.\n");
  const dated = note("sources/2026-05-04 standup.md", "# Standup\n\nWe ship the gateway on Thursday.\n");
  const report = note(
    "reports/q1.md",
    [
      "# Q1",
      "",
      "Throughput is 45 requests per second ([[load-test]]).",
      "Throughput is 60 requests per second ([[load-test]]).",
      "Latency is 900 ms ([Load test](../sources/load-test.md)).",
      "The test ran on 2026-03-03 and again on 2026-03-09 ([[load-test]]).",
      "Throughput doubled to 90 (computed: 45 x 2) per [[load-test]].",
      "Shipping is set for 2026-05-07 ([[2026-05-04 standup]]).",
      "Uptime was 99.9% per https://example.test/status.",
      "No link here, 12345.",
      "",
      "## Relationships",
      "",
      "- derived-from [Load test](/sources/load-test.md)",
    ].join("\n"),
  );
  const index = indexOf(source, dated, report);

  it("reports a figure no cited passage about the same thing states, and a date the source does not state", () => {
    const r = checkClaims(index, ["reports/q1.md"]);
    expect(r.concepts).toBe(1);
    // Six lines link a concept; the URL-only line and the unlinked line are not checked.
    expect(r.lines).toBe(6);
    expect(r.problems.map((p) => [p.kind, p.missing, p.line])).toEqual([
      ["figure", ["60"], 3],
      // 900 stands in the source, but in a passage about the budget, which shares no content word with the claim.
      ["figure", ["900"], 4],
      ["date", ["2026-03-09"], 5],
    ]);
    expect(r.problems[0]!.sources).toEqual(["sources/load-test.md"]);
  });

  it("does not read a figure out of a decimal, a clock time or a date in the source", () => {
    const src = note("sources/bench.md", "# Bench\n\nThroughput measured 45.7 requests per second at 09:12 on 2026-10-30.\nThe throughput target for 2027 holds.\n");
    const rep = note("reports/run.md", "Throughput is 45 requests per second ([[bench]]).\nThroughput took 12 ms ([[bench]]).\nThroughput was 30 ([[bench]]).\nThroughput in 2026 and 2027 ([[bench]]).\n");
    expect(checkClaims(indexOf(src, rep), ["reports/run.md"]).problems.map((p) => p.missing)).toEqual([["45"], ["12"], ["30"]]);
  });

  it("accepts a date written in words, and one worked out from a weekday in a dated source", () => {
    const r = checkClaims(index, ["reports/q1.md"]);
    expect(r.problems.some((p) => p.missing?.includes("2026-03-03"))).toBe(false);
    expect(r.problems.some((p) => p.missing?.includes("2026-05-07"))).toBe(false);
  });

  it("checks every concept when none is named, and a concept that cites nothing has nothing to check", () => {
    const all = checkClaims(index);
    expect(all.concepts).toBe(3);
    expect(all.problems).toHaveLength(3);
  });

  it("resolves wiki links by file name or path, markdown links by path or id, and ignores embeds and self-links", () => {
    const links = new LinkResolver(index);
    expect(links.sources("[[load-test]] [[sources/load-test|shown]] [[load-test#Results]]", "reports/q1.md")).toEqual(["sources/load-test.md"]);
    expect(links.sources("[x](/sources/load-test.md) [y](<../sources/2026-05-04 standup.md>)", "reports/q1.md")).toEqual(["sources/load-test.md", "sources/2026-05-04 standup.md"]);
    expect(links.sources("![[load-test]] [[q1]] [[nowhere]] [z](https://example.test)", "reports/q1.md")).toEqual([]);
  });

  it("is part of the bundle checks when asked for, as information", () => {
    expect([...bundleDiagnostics(index).values()].flat().filter((d) => d.code.startsWith("claim-"))).toEqual([]);
    const ds = bundleDiagnostics(index, { claims: true }).get("reports/q1.md")!.filter((d) => d.code.startsWith("claim-"));
    expect(ds.map((d) => [d.severity, d.code])).toEqual([["info", "claim-figure-unstated"], ["info", "claim-figure-unstated"], ["info", "claim-date-unstated"]]);
    expect(ds[0]!.message).toBe("States 60, which no passage about the same thing in load-test states.");
    expect(ds[0]!.line).toBe(report.bodyLine + 3);
  });
});

describe("lines that rest on an outside source named by tag", () => {
  const person = note("people/Singh, Rakesh.md", "# Singh, Rakesh\n\nAccount manager on the AWS account team.\n");
  const sources = [
    "## Sources",
    "",
    "1. S1. Meeting note. [[Singh, Rakesh]]",
    "2. S3. Pricing, AWS. https://aws.example.test/quick/pricing",
    "3. C-S1. Admin console, read 2026-11-03. https://console.example.test/admin",
  ];
  const map = note(
    "assessments/map.md",
    [
      "# Map",
      "",
      "- Enterprise is $40 a user a month plus $250 an account, with 18 agent hours (S3, S13). The account team, through [[Singh, Rakesh]].",
      "- Enterprise is $40 a user a month. The account team, through [[Singh, Rakesh]].",
      "- Enterprise is $40 a user a month (S1). The account team, through [[Singh, Rakesh]].",
      "- Enterprise is $40 a user a month (S9). The account team, through [[Singh, Rakesh]].",
      "",
      "## Live console, 2026-11-03 (C-S1)",
      "",
      "| Plugins | Inventory of 3,496 items; skills by [[Singh, Rakesh]] |",
      "",
      "### Members",
      "",
      "- 64 members, among them [[Singh, Rakesh]].",
      "",
      "## Bottom line",
      "",
      "- 64 members, among them [[Singh, Rakesh]].",
      "",
      ...sources,
    ].join("\n"),
  );
  const index = indexOf(person, map);

  it("reports as unverifiable, not as a problem, a line whose tag the concept defines with a web address", () => {
    const r = checkClaims(index, ["assessments/map.md"]);
    expect(r.unverifiable.map((u) => [u.line, u.missing, u.outside.map((o) => o.tag)])).toEqual([
      [2, ["18", "250", "40"], ["S3"]],
      // A heading's tag names the source for its section, and for the sections under it.
      [9, ["3496"], ["C-S1"]],
      [13, ["64"], ["C-S1"]],
    ]);
    expect(r.unverifiable[0]!.outside[0]!.url).toBe("https://aws.example.test/quick/pricing");
    expect(r.unverifiable[0]!.sources).toEqual(["people/Singh, Rakesh.md"]);
  });

  it("still reports a line with no tag, a tag whose entry gives no address, an undefined tag, and a line past the tagged section", () => {
    const r = checkClaims(index, ["assessments/map.md"]);
    expect(r.problems.map((p) => [p.kind, p.line, p.missing])).toEqual([
      ["figure", 3, ["40"]],
      ["figure", 4, ["40"]],
      ["figure", 5, ["40"]],
      ["figure", 17, ["64"]],
    ]);
  });

  it("passes what the linked concepts state, and reports nothing for a tagged line they bear out", () => {
    const src = note("sources/price.md", "# Price\n\nEnterprise costs $40 a user a month.\n");
    const rep = note("reports/r.md", "Enterprise costs $40 a user a month (S3) ([[price]]).\n\n1. S3. Pricing. https://aws.example.test/quick/pricing\n");
    const r = checkClaims(indexOf(src, rep), ["reports/r.md"]);
    expect(r.problems).toEqual([]);
    expect(r.unverifiable).toEqual([]);
  });

  it("holds a tag to the concept's citations when it lists them", () => {
    const listed = (url: string) => `citations:\n  - "@type": Citation\n    citationType: documentation\n    citationRole: source\n    title: Pricing\n    url: ${url}\n`;
    const body = "Enterprise is $40 a user a month (S3), through [[Singh, Rakesh]].\n\n1. S3. Pricing. https://aws.example.test/quick/pricing\n";
    const kept = checkClaims(indexOf(person, note("a/kept.md", body, listed("https://aws.example.test/quick/pricing"))), ["a/kept.md"]);
    expect([kept.unverifiable.length, kept.problems.length]).toEqual([1, 0]);
    const other = checkClaims(indexOf(person, note("a/other.md", body, listed("https://other.example.test/"))), ["a/other.md"]);
    expect(other.unverifiable).toEqual([]);
    expect(other.problems.filter((p) => p.kind === "figure").map((p) => p.missing)).toEqual([["40"]]);
  });
});

describe("citation mismatches", () => {
  const fm = { citations: [{ url: "https://example.test/a" }, { url: "https://example.test/b/" }] };
  it("reports a cited URL the text links nowhere and a linked URL citations lacks", () => {
    const body = "See [A](https://example.test/a), and https://example.test/c.\n\n## Relationships\n\n- relates-to https://example.test/b\n";
    expect(citationMismatches("x.md", fm, body).map((p) => [p.kind, p.text])).toEqual([
      ["citation-not-linked", "https://example.test/b"],
      ["citation-not-listed", "https://example.test/c"],
    ]);
  });
  it("is always part of the bundle checks, as information", () => {
    const c = note("x.md", "See https://example.test/c.", "citations:\n  - url: https://example.test/a\n");
    const ds = bundleDiagnostics(indexOf(c)).get("x.md")!.filter((d) => d.code.startsWith("citation-not-li"));
    expect(ds.map((d) => [d.severity, d.code, d.message])).toEqual([
      ["info", "citation-not-linked", "https://example.test/a is in `citations`, and the text links it nowhere."],
      ["info", "citation-not-listed", "The text links https://example.test/c, which `citations` does not list."],
    ]);
  });
  it("reads a URL with a parenthesis whole, and not a URL in code, a comment, or a citation that is no web address", () => {
    const cites = { citations: [{ url: "https://en.wikipedia.org/wiki/Foo_(bar)" }, { url: "doi:10.1000/xyz" }] };
    const body = "See [Foo](https://en.wikipedia.org/wiki/Foo_(bar)).\n\n```\ncurl https://y.test\n```\n\nRun `curl https://z.test` %%https://w.test%% and doi:10.1000/xyz.\n";
    expect(citationMismatches("x.md", cites, body)).toEqual([]);
    expect(citationMismatches("x.md", cites, "Bare (https://en.wikipedia.org/wiki/Foo_(bar)), done.")).toEqual([]);
  });
  it("asks nothing of a concept with no citations", () => {
    expect(citationMismatches("x.md", {}, "See https://example.test/c.")).toEqual([]);
  });
});

describe("dependent lines", () => {
  const source = note("sources/load-test.md", "# Load test\n\nThroughput reached 45 requests per second.\n");
  const old = note("policy/limit-v1.md", "# Limit v1\n\nThe limit is 40.\n");
  const policy = note("policy/limit.md", "# Limit\n\nThe limit is 45 requests per second ([[load-test]]).\n", "relationships:\n  - type: supersedes\n    target: /policy/limit-v1.md\n");
  const brief = note("briefs/brief.md", "# Brief\n\nPlan for 45 requests per second at peak ([[load-test]]).\nThe gateway team owns capacity ([[load-test]]).\n");
  const runbook = note("runbooks/scale.md", "# Scale\n\nScale out before the limit of requests per second is reached, as [[limit-v1]] sets it.\nUnrelated line about [[limit]].\n");
  const other = note("notes/other.md", "# Other\n\nWe have 45 chairs ([[brief]]).\n");
  const index = indexOf(source, old, policy, brief, runbook, other);
  const changed = "The limit is 45 requests per second ([[load-test]]).";

  it("finds lines that cite the same source and share a figure and a word, or three words", () => {
    const found = dependentLines(index, "policy/limit.md", [changed]);
    expect(found.map((d) => [d.path, d.via, d.shared_figures])).toEqual([
      ["briefs/brief.md", "cites-same-source", ["45"]],
      // Cites the record this one supersedes, and shares three content words with the old line.
      ["runbooks/scale.md", "cites-changed-concept", []],
    ]);
    expect(found[0]!.text).toBe("Plan for 45 requests per second at peak ([[load-test]]).");
    expect(found[0]!.rests_on).toBe(changed);
    expect(found[0]!.shared_sources).toEqual(["sources/load-test.md"]);
    expect(found[1]!.shared_sources).toEqual(["policy/limit-v1.md"]);
  });

  it("does not match on a shared figure alone, or a shared source alone", () => {
    const found = dependentLines(index, "policy/limit.md", [changed]);
    expect(found.some((d) => d.path === "notes/other.md")).toBe(false);
    expect(found.some((d) => d.text.startsWith("The gateway team"))).toBe(false);
    expect(found.some((d) => d.text.startsWith("Unrelated"))).toBe(false);
  });

  it("returns nothing for no old line, and never the changed concept itself", () => {
    expect(dependentLines(index, "policy/limit.md", [])).toEqual([]);
    expect(dependentLines(index, "policy/limit.md", ["# Limit", " "])).toEqual([]);
    expect(dependentLines(index, "sources/load-test.md", ["Throughput reached 45 requests per second."]).map((d) => d.path)).toEqual(["briefs/brief.md", "policy/limit.md"]);
  });

  it("names the lines an edit removed", () => {
    expect(removedLines("# T\n\nkept\nold one\n\n## Relationships\n\n- relates-to [B](/b.md)\n", "# T\n\nkept\nnew one\n")).toEqual(["old one"]);
  });
});

describe("the relationship a text states", () => {
  const b = note("caps/billing.md", "# Billing\n");
  const c = note("caps/ledger.md", "# Ledger\n");
  const options = ["bounded-by", "flows-to", "supersedes"];
  const stated = (body: string, target = "caps/billing.md") => {
    const a = note("caps/orders.md", body); // its title is "orders"
    return statedRelationship(new LinkResolver(indexOf(a, b, c)), a, target, options);
  };

  it("reads a type named at the start of a clause, or with the document as its subject, in any inflection", () => {
    expect(stated("Flows to [[ledger]] (draft) and the [[billing]] (final).")?.type).toBe("flows-to");
    expect(stated("Flows to [Billing](billing.md) each night.")).toEqual({ type: "flows-to", evidence: "Flows to [Billing](billing.md) each night." });
    expect(stated("**Flows to:** [[ledger]] and [[billing]].")?.type).toBe("flows-to");
    expect(stated("- Scope: bounded by [[billing]]; the rest is ours.")?.type).toBe("bounded-by");
    expect(stated("This capability is bounded by [[billing]].")?.type).toBe("bounded-by");
    expect(stated("It now flows to [[billing]].")?.type).toBe("flows-to");
    expect(stated("Orders supersedes [[billing]].")?.type).toBe("supersedes");
    expect(stated("| Output | flowing to [[billing]] | nightly |")?.type).toBe("flows-to");
  });

  it("states nothing when the type is negated, passive, about another subject, past the clause, or absent", () => {
    expect(stated("This capability does not flow to [[billing]].")).toBeUndefined();
    expect(stated("Is not bounded by [[billing]].")).toBeUndefined();
    expect(stated("This record is superseded by [[billing]].")).toBeUndefined();
    expect(stated("[[ledger]] flows to [[billing]].")).toBeUndefined();
    expect(stated("The finance team flows to [[billing]].")).toBeUndefined();
    expect(stated("This week we superseded [[billing]].")).toBeUndefined();
    expect(stated("Flows to the warehouse; see [[billing]].")).toBeUndefined();
    expect(stated("| Flows to the warehouse | [[billing]] |")).toBeUndefined();
    expect(stated("It is bounded by the same rules as [[billing]].")).toBeUndefined();
    expect(stated("Related to [[billing]].")).toBeUndefined();
    expect(stated("Not true: supersedes [[billing]].")).toBeUndefined();
    expect(stated("Never mind. Supersedes [[billing]]?")).toBeUndefined();
    expect(stated("```\nflows to [[billing]]\n```")).toBeUndefined();
    expect(stated("## Relationships\n\n- flows-to [Billing](billing.md)")).toBeUndefined();
  });

  it("states nothing when the text names two different types for the same target", () => {
    expect(stated("Flows to [[billing]].\nBounded by [[billing]].")).toBeUndefined();
  });
});
