// The three search additions (context lines, keyword fusion, relationship
// expansion) through the search the dialog and the evaluation use, through
// the MCP server, and in the evaluation: each off leaves search as it was,
// each on does its one thing, the two paths agree, and a small question set
// shows a number moving in a way that can be checked by hand. The vault is
// invented: a stamping press, the procedure that uses it, its warranty, and
// a few notes beside them.

import * as http from "node:http";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MifCli, SearchModal, type CurrentHits, type Hit } from "../src/cliBridge";
import type { EvalRun } from "../src/engine";
import { Evaluation } from "../src/evaluation";
import { MifManager } from "../src/manager";
import { startEndpoint } from "../src/mcp/http";
import { CHARACTER_LIMIT } from "../src/mcp/tools";
import { VaultMcpHost } from "../src/mcpHost";
import { OntologyStore } from "../src/ontologyStore";
import { DEFAULT_SETTINGS, type MifSettings } from "../src/settings";
import { installDom } from "./support/dom";
import { memoryAdapter, memoryApp } from "./support/obsidian-stub";

beforeAll(() => void installDom());

const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const urn = (n: number) => `urn:mif:${uuid(n)}`;

interface Spec {
  n: number;
  path: string;
  title: string;
  body: string;
  type?: string;
  entityType?: string;
  tags?: string[];
  from?: string;
  until?: string;
  rels?: Array<[type: string, target: string]>;
}

const noteText = (s: Spec) =>
  [
    "---",
    `id: ${uuid(s.n)}`,
    `type: ${s.type ?? "semantic"}`,
    "created: 2025-01-01T00:00:00Z",
    `title: ${s.title}`,
    ...(s.tags ? ["tags:", ...s.tags.map((t) => `  - ${t}`)] : []),
    ...(s.entityType ? ["entity:", `  name: ${s.title}`, `  entity_type: ${s.entityType}`] : []),
    ...(s.from || s.until ? ["temporal:", '  "@type": TemporalMetadata', ...(s.from ? [`  validFrom: ${s.from}`, `  recordedAt: ${s.from}`] : []), ...(s.until ? [`  validUntil: ${s.until}`] : [])] : []),
    ...(s.rels ? ["relationships:", ...s.rels.flatMap(([type, target]) => [`  - type: ${type}`, `    target: /${target}`])] : []),
    "---",
    `# ${s.title}`,
    "",
    s.body,
    "",
  ].join("\n");

const PRESS = "equipment/brindlewick-press.md";
const DIE = "procedures/die-change.md";
const WARRANTY = "policies/press-warranty.md";
const CANTEEN = "misc/canteen-menu.md";
const LINE = "equipment/stamping-line.md";
const OLD_DIE = "procedures/die-change-2024.md";
const BADGES = "policies/visitor-badges.md";
const ROTA = "misc/shift-rota.md";
const filler = (i: number) => `notes/filler-${i}.md`;

const SPECS: Spec[] = [
  { n: 1, path: PRESS, title: "Brindlewick press", body: "Stamps widget casings.", entityType: "machine", tags: ["stamping"], rels: [["part-of", LINE]] },
  { n: 2, path: DIE, title: "Die change", body: "Isolate power, then swap it.", type: "procedural", from: "2025-01-01T00:00:00Z", rels: [["uses", PRESS], ["supersedes", OLD_DIE]] },
  { n: 3, path: WARRANTY, title: "Press warranty terms", body: "Cover lasts 36 months from delivery.", rels: [["relates-to", PRESS]] },
  { n: 4, path: CANTEEN, title: "Canteen menu", body: "Soup on Mondays." },
  { n: 5, path: LINE, title: "Stamping line", body: "Three machines in a row feed one conveyor." },
  { n: 6, path: OLD_DIE, title: "Die change (2024)", body: "Swap it hot.", type: "procedural", from: "2024-01-01T00:00:00Z", until: "2025-01-01T00:00:00Z" },
  { n: 7, path: BADGES, title: "Visitor badges", body: "Badges are orange.", from: "2024-01-01T00:00:00Z", until: "2025-06-01T00:00:00Z" },
  { n: 8, path: ROTA, title: "Shift rota", body: "Two shifts run. Lunch at noon." },
  ...[1, 2, 3, 4].map((i) => ({ n: 8 + i, path: filler(i), title: `Filler ${i}`, body: `Nothing here, number ${i}.` })),
];
const BY_N = new Map(SPECS.map((s) => [s.n, s]));
const N_OF = new Map(SPECS.map((s) => [s.path, s.n]));

const AT = new Date("2026-06-01T00:00:00Z");

/** What the store returns for a query, best first; `*` is any other query. */
type Store = Record<string, Array<[n: number, cosine: number]>>;
const STORE: Store = {
  "What uses the Brindlewick press?": [[1, 0.6]],
  "How long is cover on a press?": [[1, 0.7], [5, 0.4], [4, 0.3]],
  "Monday lunch": [[9, 0.5], [10, 0.45], [4, 0.44]],
  "Where is the office on the moon at noon?": [[4, 0.3]],
  "*": [[1, 0.6], [5, 0.5], [4, 0.4], [9, 0.3], [10, 0.2], [11, 0.1]],
};

const QUESTIONS = `version: 1
k: 3
questions:
  - id: q-uses
    question: What uses the Brindlewick press?
    stratum: by-relationship
    gold: [${urn(2)}]
  - id: q-cover
    question: How long is cover on a press?
    stratum: neighbour-value
    gold: [${urn(1)}]
    exact: "36 months"
  - id: q-lunch
    question: Monday lunch
    stratum: lookup
    gold: [${urn(4)}]
  - id: q-moon
    question: Where is the office on the moon at noon?
    stratum: absent
    not_recorded: true
`;

const flag = (args: string[], name: string) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);

async function vault(opts: { settings?: Partial<MifSettings>; config?: string; store?: Store; specs?: Spec[] } = {}) {
  const specs = opts.specs ?? SPECS;
  const byN = new Map(specs.map((s) => [s.n, s]));
  const v = memoryApp(Object.fromEntries(specs.map((s) => [s.path, noteText(s)])));
  const disk = new Map<string, string>([[".mif/vectors.db", "db"], [".mif/eval/questions.yaml", QUESTIONS], ...(opts.config ? [[".mif/config.yaml", opts.config] as [string, string]] : [])]);
  (v.app.vault as { adapter: unknown }).adapter = { ...memoryAdapter(disk), remove: async (p: string) => void disk.delete(p) };
  const settings: MifSettings = { ...DEFAULT_SETTINGS, downloadOntologies: false, mifCliPath: "/bin/mif-cli", ...opts.settings };
  const ontologyStore = new OntologyStore(v.app as never, ".obsidian/plugins/mif");
  await ontologyStore.loadCache();
  const manager = new MifManager(v.app as never, () => settings, ontologyStore);
  await manager.loadBundles();
  await manager.scanAll();
  manager.rebuildIndexes();
  const ranking = opts.store ?? STORE;
  const calls: string[][] = [];
  const exec = (_file: string, args: string[], _o: unknown, cb: (e: (Error & { code?: number }) | null, out: string, err: string) => void) => {
    const a = args.slice(2);
    if (a[0] === "--version") return cb(null, "mif-cli 0.13.0\n", "");
    calls.push(a);
    const limit = Number(flag(a, "--limit"));
    if (a[0] === "search") {
      const prefix = flag(a, "--source-prefix");
      const type = flag(a, "--entity-type");
      const matches = (ranking[a[1]!] ?? ranking["*"] ?? [])
        .map(([n, cosine]) => ({ s: byN.get(n)!, cosine }))
        .filter(({ s }) => (!prefix || s.path.startsWith(prefix)) && (!type || s.entityType === type))
        .slice(0, limit)
        .map(({ s, cosine }) => ({ id: urn(s.n), score: cosine / 10, cosine, bm25: null, path: s.path, title: s.title, entity_type: s.entityType ?? null, concept_type: s.type ?? "semantic", heading: null, text: `${s.title}\n${s.body}`, span: null }));
      return cb(null, JSON.stringify({ matches }), "");
    }
    if (a[0] === "find-similar") return cb(null, (ranking["*"] ?? []).slice(0, limit).map(([n, cosine]) => `${cosine.toFixed(4)}  ${urn(n)}`).join("\n") + "\n", "");
    cb(null, "", "");
  };
  const cli = new MifCli(v.app as never, manager, () => settings, exec as never, () => ({ path: "", home: "/h", windows: false, isExecutable: () => false }));
  cli.pluginVersion = "9.9.9";
  const host = new VaultMcpHost(v.app as never, manager, cli, () => settings);
  const evaluation = new Evaluation(v.app as never, manager, cli, () => "9.9.9");
  return { host, cli, manager, evaluation, calls, mem: v, disk, settings };
}

const TOKEN = "t".repeat(64);
type Called = { isError?: boolean; content: Array<{ type: string; text?: string }>; structuredContent?: Record<string, unknown> };
const textOf = (r: Called) => r.content.map((c) => c.text ?? "").join("\n");

async function connect(v: Awaited<ReturnType<typeof vault>>) {
  const endpoint = await startEndpoint(http, { host: v.host, port: 0, token: () => TOKEN, version: "0.0.1", structured: true });
  const client = new Client({ name: "vitest", version: "0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint.url), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Called;
  return { call, close: async () => void (await client.close(), await endpoint.close()) };
}

type Near = { concept: { path: string }; type: string; direction: string; text?: string; also_result?: number };
type Result = { id: string; concept?: { path: string }; cosine?: number; passage?: string; matched?: string; context?: string; keyword_rank?: number; related?: Near[]; superseded?: Array<{ concept: { path: string } }> } & Record<string, unknown>;
const results = (r: Called) => r.structuredContent!.results as Result[];
const SEARCH = "mif_vault_search_concepts";
const rowsOf = (found: CurrentHits | { title: string }) => (found as CurrentHits).rows;
const ON = { contextLines: true, keywordFusion: true, relationshipExpansion: true } as const;

const PRESS_CONTEXT = "[semantic · machine] Brindlewick press | tags stamping | part-of → Stamping line | uses ← Die change | relates-to ← Press warranty terms";
const DIE_CONTEXT = "[procedural] Die change | valid from 2025-01-01, recorded 2025-01-01 | supersedes → Die change (2024) | uses → Brindlewick press";

describe("with every switch off, search is what it was", () => {
  it("has all three off by default, and returns the store's own list with nothing added", async () => {
    expect([DEFAULT_SETTINGS.contextLines, DEFAULT_SETTINGS.keywordFusion, DEFAULT_SETTINGS.relationshipExpansion]).toEqual([false, false, false]);
    const v = await vault();
    const raw = (await v.cli.search("", "anything", { limit: 4 })) as Hit[];
    const ranked = (await v.cli.ranked("", "anything", { limit: 4 })) as Hit[];
    expect(JSON.stringify(ranked)).toBe(JSON.stringify(raw));
    expect(Object.keys(ranked[0]!).sort()).toEqual(["conceptType", "cosine", "entityType", "id", "path", "score", "source", "text", "title"]);
    const found = (await v.cli.searchCurrent("", "anything", { limit: 4, at: AT })) as CurrentHits;
    expect(found.rows.map((r) => Object.keys(r).sort())).toEqual(Array.from({ length: 4 }, () => ["hit", "path", "standing", "superseded", "supersededMore"]));
    expect(found.rows.map((r) => JSON.stringify(r.hit))).toEqual(raw.map((h) => JSON.stringify(h)));
    // The keyword index is not built when nothing asks for it.
    expect((v.manager as unknown as { keywordIndexes: WeakMap<object, unknown> }).keywordIndexes.has(v.manager.indexOfRoot("")!)).toBe(false);
  });

  it("gives an MCP result the fields it had, and no line it did not have", async () => {
    const v = await vault();
    const c = await connect(v);
    try {
      const r = await c.call(SEARCH, { query: "anything", limit: 2, detail: "full" });
      expect(Object.keys(r.structuredContent!).sort()).toEqual(["count", "examined", "excluded_expired", "folded_superseded", "has_more", "next_offset", "offset", "results", "store_exhausted", "thresholds", "total_count"]);
      expect(results(r).map((x) => Object.keys(x))).toEqual([
        ["id", "concept", "title", "cosine", "passage", "weighing"],
        ["id", "concept", "title", "cosine", "passage", "weighing"],
      ]);
      const text = textOf(r);
      for (const absent of ["Context:", "Related,", "keyword"]) expect(text).not.toContain(absent);
    } finally {
      await c.close();
    }
  });

  it("is switched by each setting alone: the other two add nothing", async () => {
    for (const key of ["contextLines", "keywordFusion", "relationshipExpansion"] as const) {
      const v = await vault({ settings: { [key]: true } });
      const found = (await v.cli.searchCurrent("", "anything", { limit: 4, at: AT })) as CurrentHits;
      const hit = found.rows[0]!.hit!;
      expect([hit.context !== undefined, hit.fused !== undefined, found.rows[0]!.related !== undefined], key).toEqual([key === "contextLines", key === "keywordFusion", key === "relationshipExpansion"]);
    }
  });

  it("leaves the store's own list, and the duplicate check, as they were with every switch on", async () => {
    const off = await vault();
    const on = await vault({ settings: ON });
    expect(JSON.stringify(await on.cli.search("", "anything", { limit: 5 }))).toBe(JSON.stringify(await off.cli.search("", "anything", { limit: 5 })));
    const file = on.mem.files.get(PRESS)!;
    expect(JSON.stringify(await on.cli.similar(file as never, 5))).toBe(JSON.stringify(await off.cli.similar(off.mem.files.get(PRESS) as never, 5)));
    expect(await on.cli.duplicatesOf("", "anything")).toEqual(await off.cli.duplicatesOf("", "anything"));
  });
});

describe("context lines", () => {
  it("composes the line from the note and both directions of its relationships", async () => {
    const v = await vault();
    expect(v.manager.contextLine(PRESS)).toBe(PRESS_CONTEXT);
    expect(v.manager.contextLine(DIE)).toBe(DIE_CONTEXT);
    expect(v.manager.contextLine(CANTEEN)).toBe("[semantic] Canteen menu");
    expect(v.manager.contextLine("nowhere.md")).toBeUndefined();
  });

  it("puts the line on every hit of a search and of find similar, and changes nothing else", async () => {
    const off = await vault();
    const v = await vault({ settings: { contextLines: true } });
    const found = rowsOf(await v.cli.searchCurrent("", "anything", { limit: 3, at: AT }));
    expect(found.map((r) => r.hit!.context)).toEqual([PRESS_CONTEXT, "[semantic] Stamping line | part-of ← Brindlewick press", "[semantic] Canteen menu"]);
    const plain = rowsOf(await off.cli.searchCurrent("", "anything", { limit: 3, at: AT }));
    expect(found.map(({ hit, ...row }) => ({ ...row, hit: { ...hit, context: undefined } }))).toEqual(plain.map(({ hit, ...row }) => ({ ...row, hit: { ...hit, context: undefined } })));
    // The store is asked exactly as before: the line is not sent to it.
    expect(v.calls).toEqual(off.calls);
    const similar = rowsOf(await v.cli.similarCurrent(v.mem.files.get(CANTEEN) as never, { limit: 2, at: AT }));
    expect(similar.map((r) => [r.path, r.hit!.context])).toEqual([[PRESS, PRESS_CONTEXT], [LINE, "[semantic] Stamping line | part-of ← Brindlewick press"]]);
  });

  it("is returned by the MCP search in front of the passage, as a field of its own", async () => {
    const v = await vault({ settings: { contextLines: true } });
    const c = await connect(v);
    try {
      const r = await c.call(SEARCH, { query: "anything", limit: 1 });
      expect(results(r)[0]).toMatchObject({ concept: { path: PRESS }, context: PRESS_CONTEXT, passage: "Brindlewick press Stamps widget casings." });
      const lines = textOf(r).split("\n");
      const at = lines.indexOf(`   Context: ${PRESS_CONTEXT}`);
      expect(at).toBeGreaterThan(0);
      expect(lines[at + 1]).toBe("   Brindlewick press Stamps widget casings.");
      const similar = await c.call(SEARCH, { similar_to: CANTEEN, limit: 1 });
      expect(results(similar)[0]).toMatchObject({ concept: { path: PRESS }, context: PRESS_CONTEXT });
    } finally {
      await c.close();
    }
  });
});

describe("keyword fusion", () => {
  const Q = "What uses the Brindlewick press?";

  it("ranks the bundle's concepts by shared words: titles and bodies, and context lines only when they are on", async () => {
    const v = await vault();
    // Without context lines only two notes hold a word of the question: the press in its title, the warranty in its title.
    expect(v.manager.keywordSearch("", Q, { limit: 10, withContext: false }).map((k) => k.path)).toEqual([PRESS, WARRANTY]);
    // With them, the procedure that uses the press is found through its relationship, and so is the line the press is part of.
    expect(v.manager.keywordSearch("", Q, { limit: 10, withContext: true }).map((k) => k.path)).toEqual([PRESS, DIE, WARRANTY, LINE]);
  });

  it("fuses the keyword ranking with the store's by reciprocal rank fusion, and marks what only the keywords found", async () => {
    const v = await vault({ settings: { keywordFusion: true, contextLines: true } });
    const hits = (await v.cli.ranked("", Q, { limit: 10 })) as Hit[];
    // Store: press 1. Keywords: press 1, die change 2, warranty 3, line 4.
    expect(hits.map((h) => [h.path, h.keywordRank, h.keywordOnly ?? false])).toEqual([[PRESS, 1, false], [DIE, 2, true], [WARRANTY, 3, true], [LINE, 4, true]]);
    expect(hits.map((h) => h.fused)).toEqual([1 / 61 + 1 / 61, 1 / 62, 1 / 63, 1 / 64]);
    expect(hits[0]).toMatchObject({ cosine: 0.6, score: 0.06 });
    // A keyword match has no cosine; its passage is the paragraph that shares most words, else the opening of the note.
    expect(hits[1]).toEqual({ score: 1 / 62, id: urn(2), path: DIE, title: "Die change", conceptType: "procedural", text: "Isolate power, then swap it.", fused: 1 / 62, keywordRank: 2, keywordOnly: true, context: DIE_CONTEXT });
    expect(hits[2]).toMatchObject({ path: WARRANTY, text: "Cover lasts 36 months from delivery." });
    expect(hits[2]!.cosine).toBeUndefined();
  });

  it("does not fuse a search asked to rank by meaning alone", async () => {
    const v = await vault({ settings: { keywordFusion: true } });
    const hits = (await v.cli.ranked("", Q, { limit: 10, semantic: true })) as Hit[];
    // The store's list as it came: the keyword matches are not added, and nothing is marked as fused.
    expect(hits.map((h) => h.path)).toEqual([PRESS]);
    expect(hits.map((h) => [h.fused, h.keywordRank, h.keywordOnly])).toEqual([[undefined, undefined, undefined]]);
  });

  it("keeps a store hit ahead of a keyword match at the same rank, and returns no more than was asked for", async () => {
    const v = await vault({ settings: { keywordFusion: true } });
    // Store: filler 1, filler 2, canteen. Keywords for "lunch": the rota alone.
    const hits = (await v.cli.ranked("", "Monday lunch", { limit: 10 })) as Hit[];
    expect(hits.map((h) => h.path)).toEqual([filler(1), ROTA, filler(2), CANTEEN]);
    expect(hits.map((h) => h.fused)).toEqual([1 / 61, 1 / 61, 1 / 62, 1 / 63]);
    expect(((await v.cli.ranked("", "Monday lunch", { limit: 2 })) as Hit[]).map((h) => h.path)).toEqual([filler(1), ROTA]);
  });

  it("applies the entity type and folder filters to the keyword side as to the store", async () => {
    const v = await vault({ settings: { keywordFusion: true, contextLines: true } });
    expect(((await v.cli.ranked("", Q, { limit: 10, folder: "policies" })) as Hit[]).map((h) => h.path)).toEqual([WARRANTY]);
    expect(((await v.cli.ranked("", Q, { limit: 10, folder: "procedures" })) as Hit[]).map((h) => h.path)).toEqual([DIE]);
    expect(((await v.cli.ranked("", Q, { limit: 10, entityType: "machine" })) as Hit[]).map((h) => h.path)).toEqual([PRESS]);
    expect(((await v.cli.ranked("", Q, { limit: 10, entityType: "nothing-has-this" })) as Hit[])).toEqual([]);
  });

  it("applies validity to keyword matches: a superseded one folds into its replacement, an expired one is left out", async () => {
    const v = await vault({ settings: { keywordFusion: true }, store: { "*": [] } });
    // "hot" is only in the 2024 procedure, which the current one supersedes.
    const hot = (await v.cli.searchCurrent("", "hot", { limit: 5, at: AT })) as CurrentHits;
    expect(hot.rows.map((r) => [r.path, r.hit, r.superseded.map((s) => [s.path, s.hit.keywordOnly])])).toEqual([[DIE, undefined, [[OLD_DIE, true]]]]);
    expect(hot.folded).toBe(1);
    // "orange" is only in a note whose validity ended with nothing replacing it.
    const orange = (await v.cli.searchCurrent("", "orange", { limit: 5, at: AT })) as CurrentHits;
    expect([orange.rows, orange.excluded]).toEqual([[], 1]);
    expect(rowsOf(await v.cli.searchCurrent("", "orange", { limit: 5, at: AT, includeExpired: true })).map((r) => [r.path, r.standing])).toEqual([[BADGES, "expired"]]);
    // Asked about a date when each held, they are results.
    expect(rowsOf(await v.cli.searchCurrent("", "hot", { limit: 5, at: new Date("2024-06-01T00:00:00Z") })).map((r) => r.path)).toEqual([OLD_DIE]);
  });

  it("reads the notes as they are now: an edit shows at the next search, with no file written", async () => {
    const v = await vault({ settings: { keywordFusion: true }, store: { "*": [] } });
    const before = new Map(v.disk);
    expect(((await v.cli.ranked("", "flugelbinder", { limit: 5 })) as Hit[])).toEqual([]);
    const first = v.manager.keywordIndex("", false);
    expect(v.manager.keywordIndex("", false)).toBe(first);
    v.mem.texts.set(CANTEEN, noteText({ ...BY_N.get(4)!, body: "Soup on Mondays. The flugelbinder is kept here." }));
    await v.manager.scanAll();
    v.manager.rebuildIndexes();
    expect(v.manager.keywordIndex("", false)).not.toBe(first);
    expect(((await v.cli.ranked("", "flugelbinder", { limit: 5 })) as Hit[]).map((h) => [h.path, h.text])).toEqual([[CANTEEN, "Soup on Mondays. The flugelbinder is kept here."]]);
    expect(new Map(v.disk)).toEqual(before);
  });

  it("through the MCP server: the same order, keyword matches marked, and min_cosine leaves them out", async () => {
    const v = await vault({ settings: { keywordFusion: true, contextLines: true } });
    const c = await connect(v);
    try {
      const r = await c.call(SEARCH, { query: Q, limit: 10 });
      expect(results(r).map((x) => [x.concept?.path, x.matched, x.keyword_rank, x.cosine])).toEqual([[PRESS, undefined, 1, 0.6], [DIE, "keyword", 2, undefined], [WARRANTY, "keyword", 3, undefined], [LINE, "keyword", 4, undefined]]);
      const text = textOf(r);
      expect(text).toContain("2. Die change [procedures/die-change.md] — keyword match, no cosine");
      expect(text).toContain("A keyword match was found by this vault's keyword ranking of the notes and not by the vector store");
      const floor = await c.call(SEARCH, { query: Q, limit: 10, min_cosine: 0.1 });
      expect(results(floor).map((x) => x.concept?.path)).toEqual([PRESS]);
    } finally {
      await c.close();
    }
  });
});

describe("relationship expansion", () => {
  it("attaches the neighbours of the first results, with type, direction and text, and adds no result", async () => {
    const off = await vault();
    const v = await vault({ settings: { relationshipExpansion: true } });
    const found = (await v.cli.searchCurrent("", "anything", { limit: 6, at: AT })) as CurrentHits;
    const plain = (await off.cli.searchCurrent("", "anything", { limit: 6, at: AT })) as CurrentHits;
    expect(found.rows.map((r) => r.path)).toEqual(plain.rows.map((r) => r.path));
    expect(found.rows.map(({ related: _related, ...row }) => row)).toEqual(plain.rows);
    expect(found.rows[0]!.related).toEqual([
      // The line is result 2 of the page, so its text is there and not repeated.
      { type: "part-of", direction: "outgoing", path: LINE, also: 2 },
      { type: "uses", direction: "incoming", path: DIE, text: "Isolate power, then swap it." },
      { type: "relates-to", direction: "incoming", path: WARRANTY, text: "Cover lasts 36 months from delivery." },
    ]);
    expect(found.rows[1]!.related).toEqual([{ type: "part-of", direction: "incoming", path: PRESS, also: 1 }]);
    // A result with no typed relationship carries nothing; only the first five results are looked at.
    expect(found.rows.slice(2).map((r) => r.related)).toEqual([undefined, undefined, undefined, undefined]);
    expect(v.calls).toEqual(off.calls);
  });

  it("leaves out neighbours that do not hold at the date asked about", async () => {
    const v = await vault({ settings: { relationshipExpansion: true }, store: { "*": [[2, 0.7]] } });
    // Now: the 2024 procedure is superseded, so only the press is attached.
    expect(rowsOf(await v.cli.searchCurrent("", "die", { limit: 3, at: AT }))[0]!.related).toEqual([{ type: "uses", direction: "outgoing", path: PRESS, text: "Stamps widget casings." }]);
    // Asked about 2024, when the earlier procedure was the one in force, it is a neighbour too.
    const then = rowsOf(await v.cli.searchCurrent("", "die", { limit: 3, at: new Date("2024-06-01T00:00:00Z"), includeExpired: true }));
    expect(then.map((r) => [r.path, r.standing, r.related])).toEqual([
      [DIE, "not-yet-valid", [{ type: "supersedes", direction: "outgoing", path: OLD_DIE, text: "Swap it hot." }, { type: "uses", direction: "outgoing", path: PRESS, text: "Stamps widget casings." }]],
    ]);
  });

  it("through the MCP server: the same neighbours under the result, with validity and trust, not as results", async () => {
    const v = await vault({ settings: { relationshipExpansion: true } });
    const c = await connect(v);
    try {
      const r = await c.call(SEARCH, { query: "anything", limit: 3 });
      expect(results(r).map((x) => x.concept?.path)).toEqual([PRESS, LINE, CANTEEN]);
      expect(results(r)[0]!.related).toEqual([
        { concept: expect.objectContaining({ path: LINE, title: "Stamping line" }), type: "part-of", direction: "outgoing", also_result: 2 },
        { concept: expect.objectContaining({ path: DIE }), type: "uses", direction: "incoming", valid_from: "2025-01-01T00:00:00Z", recorded_at: "2025-01-01T00:00:00Z", text: "Isolate power, then swap it." },
        { concept: expect.objectContaining({ path: WARRANTY }), type: "relates-to", direction: "incoming", text: "Cover lasts 36 months from delivery." },
      ]);
      const text = textOf(r);
      expect(text).toContain("   Related, part-of → Stamping line [equipment/stamping-line.md]: result 2");
      expect(text).toContain('   Related, relates-to ← Press warranty terms [policies/press-warranty.md] — "Cover lasts 36 months from delivery."');
      expect(text).toContain("Related concepts are one typed relationship from the result they are under: context for it, not results of the search.");
      // On the second page the numbers are those of the whole list.
      const next = await c.call(SEARCH, { query: "anything", limit: 1, offset: 1 });
      expect(results(next)[0]!.related).toEqual([{ concept: expect.objectContaining({ path: PRESS }), type: "part-of", direction: "incoming", text: "Stamps widget casings." }]);
    } finally {
      await c.close();
    }
  });

  it("keeps an answer under the size limit with every switch on and long notes", async () => {
    const long = "A long line about presses and widgets. ".repeat(40);
    const specs: Spec[] = Array.from({ length: 40 }, (_, i) => ({ n: i + 1, path: `big/note-${i + 1}.md`, title: `Big note ${i + 1}`, body: long, tags: Array.from({ length: 8 }, (_, t) => `tag-${i}-${t}`), rels: [1, 2, 3, 4, 5].map((d) => ["uses", `big/note-${((i + d) % 40) + 1}.md`] as [string, string]) }));
    const v = await vault({ settings: ON, specs, store: { "*": specs.map((s, i) => [s.n, 0.9 - i * 0.01] as [number, number]) } });
    const c = await connect(v);
    try {
      const r = await c.call(SEARCH, { query: "presses", limit: 50, detail: "full" });
      expect(textOf(r).length).toBeLessThanOrEqual(CHARACTER_LIMIT);
      const shown = results(r);
      expect(shown.length).toBeGreaterThan(0);
      expect(shown.length).toBeLessThan(40);
      expect(r.structuredContent).toMatchObject({ has_more: true, next_offset: shown.length });
      // A neighbour named as "also result n" is on the page as shown.
      for (const x of shown) for (const n of x.related ?? []) if (n.also_result !== undefined) expect(n.also_result).toBeLessThanOrEqual(shown.length);
      expect(shown[0]!.related).toHaveLength(4);
      expect(shown.slice(5).every((x) => x.related === undefined)).toBe(true);
    } finally {
      await c.close();
    }
  });
});

describe("the dialog and the MCP server return the same thing", () => {
  it("for every combination of the three switches", async () => {
    const combos = [0, 1, 2, 3, 4, 5, 6, 7].map((bits) => ({ contextLines: !!(bits & 1), keywordFusion: !!(bits & 2), relationshipExpansion: !!(bits & 4) }));
    for (const settings of combos) {
      const v = await vault({ settings });
      const c = await connect(v);
      try {
        for (const query of ["What uses the Brindlewick press?", "Monday lunch", "anything"]) {
          const mine = rowsOf(await v.cli.searchCurrent("", query, { limit: 5 }));
          const theirs = results(await c.call(SEARCH, { query, limit: 5, detail: "full" }));
          const label = `${JSON.stringify(settings)} ${query}`;
          expect(theirs.map((x) => x.concept?.path), label).toEqual(mine.map((r) => r.path));
          expect(theirs.map((x) => x.context), label).toEqual(mine.map((r) => r.hit?.context));
          expect(theirs.map((x) => x.matched === "keyword"), label).toEqual(mine.map((r) => r.hit?.keywordOnly === true));
          expect(theirs.map((x) => x.keyword_rank), label).toEqual(mine.map((r) => r.hit?.keywordRank));
          expect(theirs.map((x) => x.cosine), label).toEqual(mine.map((r) => r.hit?.cosine));
          expect(theirs.map((x) => x.passage), label).toEqual(mine.map((r) => r.hit?.text?.replace(/\s+/g, " ").trim()));
          expect(theirs.map((x) => x.related?.map((n) => [n.type, n.direction, n.concept.path, n.text, n.also_result])), label).toEqual(mine.map((r) => r.related?.map((n) => [n.type, n.direction, n.path, n.text, n.also])));
        }
      } finally {
        await c.close();
      }
    }
  });

  it("reads the switches from the vault's configuration file, and reports where each value comes from", async () => {
    const v = await vault({ config: "obsidian_mif:\n  retrieval:\n    keywordFusion: true\n    relationshipExpansion: false\n", settings: { relationshipExpansion: true, contextLines: true } });
    const r = v.manager.retrieval("").settings;
    expect([r.contextLines, r.keywordFusion, r.relationshipExpansion]).toEqual([{ value: true, source: "device" }, { value: true, source: "vault" }, { value: false, source: "vault" }]);
    const row = rowsOf(await v.cli.searchCurrent("", "anything", { limit: 1 }))[0]!;
    expect([row.hit!.context !== undefined, row.hit!.fused !== undefined, row.related]).toEqual([true, true, undefined]);
    const c = await connect(v);
    try {
      const status = await c.call("mif_vault_get_status", { report: "settings" });
      const settings = (status.structuredContent!.settings as Array<{ settings: Record<string, { value: unknown; source: string }> }>)[0]!.settings;
      expect(settings.keywordFusion).toEqual({ value: true, source: "vault" });
      expect(settings.relationshipExpansion).toEqual({ value: false, source: "vault" });
      expect(settings.contextLines).toEqual({ value: true, source: "device" });
      expect(textOf(status)).toContain("keywordFusion true (vault file)");
    } finally {
      await c.close();
    }
  });
});

describe("the search dialog", () => {
  const open = async (modal: SearchModal, query: string) => {
    modal.onOpen();
    const m = modal as unknown as { query: string; search(): Promise<void>; contentEl: HTMLElement };
    m.query = query;
    await m.search();
    return m.contentEl;
  };

  it("shows the context line above the passage, a keyword match in place of a score, and neighbours under the result", async () => {
    const v = await vault({ settings: ON });
    const el = await open(new SearchModal(v.mem.app as never, v.cli, ""), "What uses the Brindlewick press?");
    const rows = Array.from(el.querySelectorAll(".mif-search-hit"));
    expect(rows.map((r) => r.querySelector(".mif-rel-row a")!.textContent)).toEqual(["Brindlewick press", "Die change", "Press warranty terms", "Stamping line"]);
    expect(rows.map((r) => r.querySelector(".mif-rel-row span")!.textContent)).toEqual(["0.60", "keyword match", "keyword match", "keyword match"]);
    expect(rows[0]!.querySelector(".mif-search-context")!.textContent).toBe(PRESS_CONTEXT);
    expect(rows[0]!.querySelector(".mif-search-context")!.nextElementSibling!.classList.contains("mif-search-snippet")).toBe(true);
    // Every neighbour of the press is a result here, so each is named with its number.
    expect(Array.from(rows[0]!.querySelectorAll(".mif-search-related")).map((n) => n.textContent)).toEqual(["part-of → Stamping line (result 4)", "uses ← Die change (result 2)", "relates-to ← Press warranty terms (result 3)"]);
  });

  it("shows a neighbour's text when it is not a result, and none of this with the switches off", async () => {
    const on = await vault({ settings: { relationshipExpansion: true } });
    const el = await open(new SearchModal(on.mem.app as never, on.cli, ""), "anything");
    expect(Array.from(el.querySelector(".mif-search-hit")!.querySelectorAll(".mif-search-related")).map((n) => n.textContent)).toEqual([
      "part-of → Stamping line (result 2)",
      "uses ← Die change — Isolate power, then swap it.",
      "relates-to ← Press warranty terms — Cover lasts 36 months from delivery.",
    ]);
    const off = await vault();
    const plain = await open(new SearchModal(off.mem.app as never, off.cli, ""), "anything");
    expect(plain.querySelectorAll(".mif-search-context, .mif-search-related")).toHaveLength(0);
    expect(plain.textContent).not.toContain("keyword match");
  });
});

describe("the evaluation tries each switch on and off", () => {
  const evaluate = async (retrieval: Record<string, unknown> = {}, settings: Partial<MifSettings> = {}) => {
    const v = await vault({ settings });
    const out = (await v.evaluation.evaluate("", { at: AT, save: false, retrieval })) as { run: EvalRun };
    expect(out.run, JSON.stringify(out)).toBeDefined();
    return { ...v, run: out.run, q: (id: string) => out.run.questions.find((x) => x.id === id)! };
  };
  const short = (n: number) => uuid(n);

  it("with every switch off scores the store's own results", async () => {
    const { run, q } = await evaluate();
    expect(run.header.overrides).toEqual({});
    for (const key of ["contextLines", "keywordFusion", "relationshipExpansion"]) expect(run.header.retrieval[key]).toEqual({ value: false, source: "default" });
    // The procedure that uses the press is not what the store returns for the question about it.
    expect(q("q-uses")).toMatchObject({ ranked: [short(1)], recall: 0, hit: false });
    // The press is found, but "36 months" is in the warranty note, which is not a result.
    expect(q("q-cover")).toMatchObject({ ranked: [short(1), short(5), short(4)], recall: 1, exact: { wanted: ["36 months"], found: false } });
    expect(q("q-cover").exact!.attached).toBeUndefined();
    expect(q("q-lunch")).toMatchObject({ ranked: [short(9), short(10), short(4)], recall: 1, firstGoldRank: 3 });
    expect(q("q-moon")).toMatchObject({ notRecordedCorrect: true, topCosine: 0.3 });
    expect(run.overall).toEqual({ questions: 4, answerable: 3, recall: 2 / 3, hitRate: 2 / 3, mrr: (0 + 1 + 1 / 3) / 3, exactQuestions: 1, exactRate: 0, exactAttachedRate: 0, notRecordedQuestions: 1, notRecordedRate: 1 });
  });

  it("keyword fusion alone does not reach an answer that is only in a relationship, and costs the question it crowds", async () => {
    const { run, q } = await evaluate({ keywordFusion: true });
    expect(run.header.retrieval.keywordFusion).toEqual({ value: true, source: "run" });
    // Keywords without context lines: the press (title), the warranty (title). Fused with the store's [press]: press, warranty.
    expect(q("q-uses")).toMatchObject({ ranked: [short(1), short(3)], recall: 0 });
    // Store: filler 1, filler 2, canteen. Keywords for "Monday lunch": the rota ("Lunch"); "Mondays" is not "Monday".
    // Fused: filler 1 (1/61), rota (1/61, behind the store's on a tie), filler 2 (1/62), canteen (1/63): the gold falls out of the first three.
    expect(q("q-lunch")).toMatchObject({ ranked: [short(9), short(8), short(10)], recall: 0, hit: false });
    expect(run.strata["by-relationship"]!.recall).toBe(0);
    expect(run.strata.lookup!.recall).toBe(0);
  });

  it("context lines alone change no number: the store ranks as before", async () => {
    const base = await evaluate();
    const { run: withLines } = await evaluate({ contextLines: true });
    expect(withLines.overall).toEqual(base.run.overall);
    expect(withLines.questions.map((x) => x.ranked)).toEqual(base.run.questions.map((x) => x.ranked));
  });

  it("keyword fusion with context lines finds the answer through the relationship's title", async () => {
    const { run, q } = await evaluate({ keywordFusion: true, contextLines: true });
    // Keywords now: press 1, die change 2 (its line says "uses → Brindlewick press"), warranty 3, line 4.
    // Fused with the store's [press]: press (2/61), die change (1/62), warranty (1/63).
    expect(q("q-uses")).toMatchObject({ ranked: [short(1), short(2), short(3)], recall: 1, hit: true, firstGoldRank: 2, reciprocalRank: 0.5 });
    expect(run.strata["by-relationship"]).toMatchObject({ recall: 1, hitRate: 1, mrr: 0.5 });
    // The same change still costs the other question.
    expect(run.strata.lookup!.recall).toBe(0);
  });

  it("relationship expansion finds a value a neighbour states, in a column of its own", async () => {
    const { run, q } = await evaluate({ relationshipExpansion: true });
    expect(q("q-cover")).toMatchObject({ ranked: [short(1), short(5), short(4)], recall: 1 });
    // Not in the press's own passage; in the warranty note attached to it.
    expect(q("q-cover").exact).toEqual({ wanted: ["36 months"], found: false, attached: { value: "36 months", in: short(1), kind: "related" } });
    expect(run.strata["neighbour-value"]).toMatchObject({ exactQuestions: 1, exactRate: 0, exactAttachedRate: 1 });
    expect(run.overall).toMatchObject({ recall: 2 / 3, exactRate: 0, exactAttachedRate: 1 });
  });

  it("no switch moves the not-recorded number: a keyword match has no cosine to reach the threshold", async () => {
    for (const retrieval of [{}, { keywordFusion: true }, { contextLines: true }, { relationshipExpansion: true }, ON]) {
      const { run, q } = await evaluate(retrieval);
      expect(q("q-moon").notRecordedCorrect, JSON.stringify(retrieval)).toBe(true);
      expect(q("q-moon").topCosine).toBe(0.3);
      expect(run.overall.notRecordedRate).toBe(1);
    }
    // With fusion on the question gets a keyword result as well (the rota says "at noon"): it has no cosine, so it cannot look like an answer.
    const { q } = await evaluate({ keywordFusion: true });
    expect(q("q-moon").ranked).toEqual([short(4), short(8)]);
  });

  it("an override turns a switch off for a run where the settings have it on, and the comparison names what differed", async () => {
    const on = await evaluate({}, ON);
    expect(on.run.header.retrieval.keywordFusion).toEqual({ value: true, source: "device" });
    expect(on.q("q-uses").recall).toBe(1);
    const off = await evaluate({ keywordFusion: false, contextLines: false, relationshipExpansion: false }, ON);
    expect(off.run.header.overrides).toEqual({ keywordFusion: false, contextLines: false, relationshipExpansion: false });
    const base = await evaluate();
    expect(off.run.questions).toEqual(base.run.questions);
    expect(off.run.overall).toEqual(base.run.overall);
    const c = on.evaluation.compare(base.run, on.run);
    expect(c.differences).toEqual(["contextLines: false → true", "keywordFusion: false → true", "relationshipExpansion: false → true"]);
    expect(c.flips.map((f) => [f.id, f.metric, f.change])).toEqual([["q-uses", "hit", "gained"], ["q-cover", "exact-attached", "gained"], ["q-lunch", "hit", "lost"]]);
    expect(c.strata["by-relationship"]!.delta.recall).toBe(1);
    expect(c.strata.lookup!.delta.recall).toBe(-1);
    expect(c.strata["neighbour-value"]!.delta).toMatchObject({ exactRate: 0, exactAttachedRate: 1 });
  });

  it("counts a value in a context line as attached text too, never as the result's own", async () => {
    const specs = SPECS.map((s) => (s.n === 1 ? { ...s, tags: ["stamping", "bay-b4"] } : s));
    const v = await vault({ specs });
    v.disk.set(".mif/eval/questions.yaml", `version: 1\nk: 3\nquestions:\n  - id: q-bay\n    question: anything\n    stratum: lookup\n    gold: [${urn(1)}]\n    exact: "bay-b4"\n`);
    const plain = (await v.evaluation.evaluate("", { at: AT, save: false })) as { run: EvalRun };
    expect(plain.run.questions[0]!.exact).toEqual({ wanted: ["bay-b4"], found: false });
    const lines = (await v.evaluation.evaluate("", { at: AT, save: false, retrieval: { contextLines: true } })) as { run: EvalRun };
    expect(lines.run.questions[0]!.exact).toEqual({ wanted: ["bay-b4"], found: false, attached: { value: "bay-b4", in: uuid(1), kind: "context" } });
    expect(N_OF.get(PRESS)).toBe(1);
  });
});
