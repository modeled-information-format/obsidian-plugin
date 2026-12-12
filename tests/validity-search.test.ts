// What search does with concepts that have expired, are not yet valid, or
// have been superseded: through the MCP server, in the search dialog, and in
// the plugin's own duplicate check. The vault is invented: a returns policy
// in three versions, each superseding the one before, a warranty that ended
// with nothing replacing it, a price list that is not valid yet, and a few
// concepts that are simply current.

import * as http from "node:http";
import { beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MifCli, SearchModal } from "../src/cliBridge";
import { MifManager } from "../src/manager";
import { startEndpoint } from "../src/mcp/http";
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
  created: string;
  from?: string;
  until?: string;
  trust?: string;
  supersedes?: string;
}

const text = (s: Spec) =>
  [
    "---",
    `id: ${uuid(s.n)}`,
    "type: semantic",
    `created: ${s.created}`,
    `title: ${s.title}`,
    ...(s.from || s.until ? ["temporal:", '  "@type": TemporalMetadata', ...(s.from ? [`  validFrom: ${s.from}`, `  recordedAt: ${s.from}`] : []), ...(s.until ? [`  validUntil: ${s.until}`] : [])] : []),
    ...(s.trust ? ["provenance:", '  "@type": Provenance', "  sourceType: user_explicit", `  trustLevel: ${s.trust}`] : []),
    ...(s.supersedes ? ["relationships:", "  - type: supersedes", `    target: /${s.supersedes}`] : []),
    "---",
    `# ${s.title}`,
    "",
    s.body,
    "",
  ].join("\n");

const V1 = "policies/returns-v1.md";
const V2 = "policies/returns-v2.md";
const V3 = "policies/returns-v3.md";
const WARRANTY = "policies/gadget-warranty.md";
const PRICES = "policies/price-list-next.md";
const SHIPPING = "policies/shipping-zones.md";
const care = (i: number) => `notes/widget-care-${i}.md`;

const SPECS: Spec[] = [
  { n: 1, path: V1, title: "Widget returns policy", body: "Widgets may be returned within 14 days of delivery.", created: "2025-01-01T00:00:00Z", from: "2025-01-01T00:00:00Z", until: "2025-07-01T00:00:00Z", trust: "verified" },
  { n: 2, path: V2, title: "Widget returns policy", body: "Widgets may be returned within 30 days of delivery.", created: "2025-07-01T00:00:00Z", from: "2025-07-01T00:00:00Z", until: "2026-01-01T00:00:00Z", trust: "verified", supersedes: V1 },
  { n: 3, path: V3, title: "Widget returns policy", body: "Widgets may be returned within 45 days of delivery.", created: "2026-01-01T00:00:00Z", from: "2026-01-01T00:00:00Z", trust: "high_confidence", supersedes: V2 },
  { n: 4, path: WARRANTY, title: "Gadget warranty", body: "Gadgets carried a two year warranty.", created: "2024-01-01T00:00:00Z", from: "2024-01-01T00:00:00Z", until: "2025-10-01T00:00:00Z" },
  { n: 5, path: PRICES, title: "Price list for the coming years", body: "A widget will cost 12 credits.", created: "2026-06-01T00:00:00Z", from: "2099-01-01T00:00:00Z" },
  { n: 6, path: SHIPPING, title: "Widget shipping zones", body: "Widgets ship to three zones.", created: "2025-02-01T00:00:00Z" },
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => ({ n: 10 + i, path: care(i), title: `Widget care note ${i}`, body: `Care note ${i}: keep widgets dry.`, created: "2025-03-01T00:00:00Z" })),
];

/** The store's ranking for any query: the old versions first, the current ones further down. */
const RANKED: Array<[string, number]> = [
  [V1, 0.92],
  [V2, 0.9],
  [WARRANTY, 0.85],
  [PRICES, 0.8],
  [V3, 0.78],
  [SHIPPING, 0.7],
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => [care(i), 0.6 - i * 0.02] as [string, number]),
];

const limitOf = (args: string[]) => Number(args[args.indexOf("--limit") + 1]);

async function vault(opts: { ranked?: Array<[string, number]>; specs?: Spec[]; settings?: Partial<MifSettings> } = {}) {
  const specs = opts.specs ?? SPECS;
  const ranked = opts.ranked ?? RANKED;
  const byPath = new Map(specs.map((s) => [s.path, s]));
  const v = memoryApp(Object.fromEntries(specs.map((s) => [s.path, text(s)])));
  (v.app.vault as { adapter: unknown }).adapter = memoryAdapter(new Map([[".mif/vectors.db", "db"]]));
  const settings: MifSettings = { ...DEFAULT_SETTINGS, downloadOntologies: false, mifCliPath: "/bin/mif-cli", ...opts.settings };
  const ontologyStore = new OntologyStore(v.app as never, ".obsidian/plugins/mif");
  await ontologyStore.loadCache();
  const manager = new MifManager(v.app as never, () => settings, ontologyStore);
  await manager.loadBundles();
  await manager.scanAll();
  manager.rebuildIndexes();
  const calls: string[][] = [];
  const exec = (_file: string, args: string[], _o: unknown, cb: (e: (Error & { code?: number }) | null, out: string, err: string) => void) => {
    const a = args.slice(2);
    if (a[0] === "--version") return cb(null, "mif-cli 0.13.0\n", "");
    calls.push(a);
    const top = ranked.slice(0, limitOf(a));
    if (a[0] === "search") {
      const matches = top.map(([path, cosine]) => {
        const s = byPath.get(path)!;
        return { id: urn(s.n), score: cosine / 10, cosine, bm25: null, path, title: s.title, entity_type: null, concept_type: "semantic", heading: null, text: `${s.title}\n${s.body}`, span: null };
      });
      return cb(null, JSON.stringify({ matches }), "");
    }
    if (a[0] === "find-similar") return cb(null, top.map(([path, cosine]) => `${cosine.toFixed(4)}  ${urn(byPath.get(path)!.n)}`).join("\n") + "\n", "");
    if (a[0] === "corpus-stats") return cb(null, `count=${specs.length} dim=384 db=/v/.mif/vectors.db passages=${specs.length} documents_without_passages=0 documents_without_text=0\n`, "");
    cb(null, "", "");
  };
  const cli = new MifCli(v.app as never, manager, () => settings, exec as never, () => ({ path: "", home: "/h", windows: false, isExecutable: () => false }));
  return { host: new VaultMcpHost(v.app as never, manager, cli, () => settings), cli, manager, calls, mem: v };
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

type Old = { concept: { path: string }; valid_from?: string; valid_until?: string; recorded_at?: string; trust?: string; cosine?: number; excerpt?: string };
type Result = { id: string; concept?: { path: string }; cosine?: number; passage?: string; weighing?: Record<string, unknown>; superseded?: Old[]; standing?: string; replaced_by?: { path: string }; matched?: string } & Record<string, unknown>;
const results = (r: Called) => r.structuredContent!.results as Result[];
const paths = (r: Called) => results(r).map((h) => h.concept?.path);

const SEARCH = "mif_vault_search_concepts";
const CHANGES = "mif_vault_list_changes";
const searches = (v: { calls: string[][] }) => v.calls.filter((a) => a[0] === "search").map(limitOf);
/** A date on which version 3 is in force and the price list is not. */
const NOW = "2026-06-15";

describe("search through the MCP server returns what holds at the date asked about", () => {
  it("returns the current version with the versions it replaced as notes under it, and no old version as a result", async () => {
    const v = await vault();
    const c = await connect(v);
    const r = await c.call(SEARCH, { query: "returns", as_of: NOW });
    // Version 3 takes the place of version 1, the best match; the ended warranty and the future price list are left out.
    expect(paths(r)).toEqual([V3, SHIPPING, ...[1, 2, 3, 4, 5, 6, 7, 8].map(care)]);
    expect(r.structuredContent).toMatchObject({ count: 10, total_count: 10, has_more: false, excluded_expired: 2, folded_superseded: 2, examined: 14, store_exhausted: true });
    const top = results(r)[0]!;
    expect(top).toMatchObject({ id: urn(3), cosine: 0.78, passage: "Widget returns policy Widgets may be returned within 45 days of delivery." });
    expect(top.standing).toBeUndefined();
    // Most recently ended first, each with its dates, trust, and what it said.
    expect(top.superseded).toEqual([
      { concept: expect.objectContaining({ path: V2, id: urn(2) }), valid_from: "2025-07-01T00:00:00Z", valid_until: "2026-01-01T00:00:00Z", recorded_at: "2025-07-01T00:00:00Z", trust: "verified", cosine: 0.9, excerpt: "Widgets may be returned within 30 days of delivery." },
      { concept: expect.objectContaining({ path: V1, id: urn(1) }), valid_from: "2025-01-01T00:00:00Z", valid_until: "2025-07-01T00:00:00Z", recorded_at: "2025-01-01T00:00:00Z", trust: "verified", cosine: 0.92, excerpt: "Widgets may be returned within 14 days of delivery." },
    ]);
    for (const h of results(r).slice(1)) expect(h.superseded).toBeUndefined();
    const text = textOf(r);
    expect(text).toContain("1. Widget returns policy [policies/returns-v3.md] — cosine 0.78");
    expect(text).toContain('   Superseded version: Widget returns policy [policies/returns-v2.md] (valid 2025-07-01 to 2026-01-01, recorded 2025-07-01) — "Widgets may be returned within 30 days of delivery."');
    expect(text).toContain('   Superseded version: Widget returns policy [policies/returns-v1.md] (valid 2025-01-01 to 2025-07-01, recorded 2025-01-01) — "Widgets may be returned within 14 days of delivery."');
    expect(text).toContain(`2 match(es) in superseded concepts are shown under the concept that replaced them: they are history, not what holds on ${NOW}.`);
    expect(text).toContain("2 expired or not-yet-valid concept(s) left out; pass include_expired: true to see them.");
    expect(text).not.toContain("Gadget warranty");
    expect(text).not.toContain("Price list");
    await c.close();
  });

  it("states validity dates and trust for every result, in the compact line, the full line and the data", async () => {
    const v = await vault();
    const c = await connect(v);
    const r = await c.call(SEARCH, { query: "returns", as_of: NOW, limit: 2 });
    expect(results(r)[0]!.weighing).toMatchObject({ freshness: "timeless", trust: "high_confidence", valid_from: "2026-01-01T00:00:00Z", recorded_at: "2026-01-01T00:00:00Z" });
    expect(results(r)[0]!.weighing).not.toHaveProperty("valid_until");
    // A concept that states no dates and no trust has none to give.
    expect(Object.keys(results(r)[1]!.weighing!).sort()).toEqual(["errors", "freshness", "level", "warnings"]);
    expect(textOf(r)).toContain("   timeless, trust high_confidence · valid from 2026-01-01, recorded 2026-01-01");
    expect(textOf(r)).toContain("   timeless, trust not recorded\n");
    const full = await c.call(SEARCH, { query: "returns", as_of: NOW, limit: 1, detail: "full" });
    expect(textOf(full)).toContain("valid from 2026-01-01T00:00:00Z, recorded 2026-01-01T00:00:00Z · trust: high_confidence");
    expect(textOf(full)).toContain(`   Superseded version: Widget returns policy (${urn(2)}, policies/returns-v2.md) (valid 2025-07-01T00:00:00Z to 2026-01-01T00:00:00Z, recorded 2025-07-01T00:00:00Z)`);
    const old = await c.call(SEARCH, { query: "returns", as_of: "2025-03-01", limit: 1 });
    expect(results(old)[0]!.weighing).toMatchObject({ trust: "verified", valid_from: "2025-01-01T00:00:00Z", valid_until: "2025-07-01T00:00:00Z", recorded_at: "2025-01-01T00:00:00Z" });
    expect(textOf(old)).toContain("valid 2025-01-01 to 2025-07-01, recorded 2025-01-01");
    // The same dates are on a concept read on its own.
    expect(textOf(await c.call("mif_vault_get_concept", { concept: V1, include_body: false, as_of: NOW }))).toContain("valid 2025-01-01T00:00:00Z to 2025-07-01T00:00:00Z, recorded 2025-01-01T00:00:00Z");
    await c.close();
  });

  it("at a past date returns the version valid then, with the versions before it as notes and later versions left out", async () => {
    const v = await vault();
    const c = await connect(v);
    // Between version 1 and version 2: version 1 holds, and nothing had been superseded yet.
    const first = await c.call(SEARCH, { query: "returns", as_of: "2025-03-01" });
    expect(paths(first).slice(0, 3)).toEqual([V1, WARRANTY, SHIPPING]);
    expect(results(first)[0]!.superseded).toBeUndefined();
    expect(first.structuredContent).toMatchObject({ excluded_expired: 3, folded_superseded: 0 });
    // While version 2 held: it is the result, version 1 its note, version 3 and the price list not yet valid.
    const second = await c.call(SEARCH, { query: "returns", as_of: "2025-09-01" });
    expect(paths(second).slice(0, 3)).toEqual([V2, WARRANTY, SHIPPING]);
    expect(results(second)[0]!.superseded!.map((o) => o.concept.path)).toEqual([V1]);
    expect(second.structuredContent).toMatchObject({ excluded_expired: 2, folded_superseded: 1 });
    expect(textOf(second)).toContain("not what holds on 2025-09-01");
    // Before any version began: none of them is returned.
    const before = await c.call(SEARCH, { query: "returns", as_of: "2024-06-01" });
    expect(paths(before)).not.toEqual(expect.arrayContaining([V1]));
    expect(paths(before)[0]).toBe(WARRANTY);
    expect(before.structuredContent).toMatchObject({ excluded_expired: 4, folded_superseded: 0 });
    await c.close();
  });

  it("with include_expired lists every match as a result of its own, in the store's order, each marked", async () => {
    const v = await vault();
    const c = await connect(v);
    const r = await c.call(SEARCH, { query: "returns", include_expired: true, as_of: NOW, limit: 6 });
    expect(paths(r)).toEqual([V1, V2, WARRANTY, PRICES, V3, SHIPPING]);
    expect(results(r).map((h) => [h.standing ?? null, h.replaced_by?.path ?? null])).toEqual([["expired", V3], ["expired", V3], ["expired", null], ["not-yet-valid", null], [null, null], [null, null]]);
    for (const h of results(r)) expect(h.superseded).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ excluded_expired: 0, folded_superseded: 0, has_more: true });
    expect(textOf(r)).toContain("Caution: this concept has expired. Treat it as history, not as current fact.\n   Replaced by Widget returns policy [policies/returns-v3.md].");
    expect(textOf(r)).toContain("Caution: this concept is not valid yet at the date asked about.");
    await c.close();
  });

  it("fills the page: it asks the store for more than the page, so old versions at the top do not empty it", async () => {
    const v = await vault();
    const c = await connect(v);
    const r = await c.call(SEARCH, { query: "returns", as_of: NOW, limit: 2 });
    expect(searches(v)).toEqual([9]);
    expect(paths(r)).toEqual([V3, SHIPPING]);
    expect(r.structuredContent).toMatchObject({ count: 2, total_count: 5, has_more: true, next_offset: 2, examined: 9, store_exhausted: false });
    const next = await c.call(SEARCH, { query: "returns", as_of: NOW, limit: 2, offset: 2 });
    expect(paths(next)).toEqual([care(1), care(2)]);
    expect(next.structuredContent).toMatchObject({ offset: 2, has_more: true, next_offset: 4 });
    // The last page says there is no more.
    const last = await c.call(SEARCH, { query: "returns", as_of: NOW, limit: 5, offset: 5 });
    expect(paths(last)).toEqual([4, 5, 6, 7, 8].map(care));
    expect(last.structuredContent).toMatchObject({ count: 5, total_count: 10, has_more: false, store_exhausted: true });
    expect(last.structuredContent).not.toHaveProperty("next_offset");
    await c.close();
  });

  it("asks once more when the first answer leaves the page short and the store had more, and says so when it still had more", async () => {
    const ended = (n: number): Spec => ({ n: 100 + n, path: `ended/notice-${n}.md`, title: `Ended notice ${n}`, body: `Notice ${n} is over.`, created: "2024-01-01T00:00:00Z", from: "2024-01-01T00:00:00Z", until: "2025-01-01T00:00:00Z" });
    const twelve = Array.from({ length: 12 }, (_, i) => ended(i + 1));
    const current = SPECS.filter((s) => s.path === SHIPPING || s.path === care(1) || s.path === care(2));
    const v = await vault({ specs: [...twelve, ...current], ranked: [...twelve.map((s, i) => [s.path, 0.9 - i * 0.01] as [string, number]), [SHIPPING, 0.5], [care(1), 0.4], [care(2), 0.3]] });
    const c = await connect(v);
    const r = await c.call(SEARCH, { query: "notice", as_of: NOW, limit: 1 });
    expect(searches(v)).toEqual([6, 24]);
    expect(paths(r)).toEqual([SHIPPING]);
    expect(r.structuredContent).toMatchObject({ count: 1, total_count: 3, has_more: true, excluded_expired: 12, examined: 15, store_exhausted: true });
    await c.close();

    const forty = Array.from({ length: 40 }, (_, i) => ended(i + 1));
    const deep = await vault({ specs: [...forty, ...current], ranked: [...forty.map((s, i) => [s.path, 0.9 - i * 0.01] as [string, number]), [SHIPPING, 0.2]] });
    const d = await connect(deep);
    const short = await d.call(SEARCH, { query: "notice", as_of: NOW, limit: 1 });
    expect(searches(deep)).toEqual([6, 24]);
    expect(short.structuredContent).toMatchObject({ count: 0, has_more: false, excluded_expired: 24, examined: 24, store_exhausted: false });
    expect(textOf(short)).toContain("The first 24 matches in the store were read; it holds more that were not.");
    await d.close();
  });

  it("lists the current version when only a version it replaced matched, and says how it matched", async () => {
    const v = await vault({ ranked: [[SHIPPING, 0.8], [V1, 0.6]] });
    const c = await connect(v);
    const r = await c.call(SEARCH, { query: "fourteen days", as_of: NOW });
    expect(paths(r)).toEqual([SHIPPING, V3]);
    expect(results(r)[1]).toMatchObject({ id: urn(3), matched: "replaced-version", concept: { path: V3, title: "Widget returns policy" }, weighing: { valid_from: "2026-01-01T00:00:00Z" } });
    expect(results(r)[1]).not.toHaveProperty("cosine");
    expect(results(r)[1]).not.toHaveProperty("passage");
    expect(results(r)[1]!.superseded!.map((o) => [o.concept.path, o.cosine])).toEqual([[V1, 0.6]]);
    expect(textOf(r)).toContain("2. Widget returns policy [policies/returns-v3.md] — matched through a version it replaced");
    // A cosine floor is applied to what matched: the old version below it brings nothing in.
    expect(paths(await c.call(SEARCH, { query: "fourteen days", as_of: NOW, min_cosine: 0.7 }))).toEqual([SHIPPING]);
    await c.close();
  });

  it("carries three old versions under a result and counts the rest", async () => {
    const chain: Spec[] = [1, 2, 3, 4, 5, 6].map((i) => ({
      n: 200 + i, path: `sizes/gizmo-size-${i}.md`, title: "Gizmo size", body: `A gizmo is ${i} units wide.`, created: `202${i - 1}-01-01T00:00:00Z`, from: `202${i - 1}-01-01T00:00:00Z`,
      ...(i < 6 ? { until: `202${i}-01-01T00:00:00Z` } : {}), ...(i > 1 ? { supersedes: `sizes/gizmo-size-${i - 1}.md` } : {}),
    }));
    const v = await vault({ specs: chain, ranked: chain.slice(0, 5).map((s, i) => [s.path, 0.9 - i * 0.1] as [string, number]) });
    const c = await connect(v);
    const r = await c.call(SEARCH, { query: "gizmo", as_of: NOW });
    expect(paths(r)).toEqual(["sizes/gizmo-size-6.md"]);
    expect(results(r)[0]!.superseded!.map((o) => o.concept.path)).toEqual([5, 4, 3].map((i) => `sizes/gizmo-size-${i}.md`));
    expect(results(r)[0]).toMatchObject({ superseded_more: 2, matched: "replaced-version" });
    expect(textOf(r)).toContain("and 2 earlier superseded version(s) that also matched.");
    expect(r.structuredContent).toMatchObject({ folded_superseded: 5 });
    await c.close();
  });

  it("folds a concept that was superseded without its validity being ended, and dates a replacement with no validFrom by when it was created", async () => {
    const loose: Spec[] = [
      { n: 301, path: "sizes/sprocket-old.md", title: "Sprocket pitch", body: "Sprockets have a 4 unit pitch.", created: "2025-01-01T00:00:00Z" },
      { n: 302, path: "sizes/sprocket-new.md", title: "Sprocket pitch", body: "Sprockets have a 5 unit pitch.", created: "2026-03-01T00:00:00Z", supersedes: "sizes/sprocket-old.md" },
    ];
    const v = await vault({ specs: loose, ranked: [["sizes/sprocket-old.md", 0.9], ["sizes/sprocket-new.md", 0.8]] });
    const c = await connect(v);
    const now = await c.call(SEARCH, { query: "pitch", as_of: NOW });
    expect(paths(now)).toEqual(["sizes/sprocket-new.md"]);
    expect(results(now)[0]!.superseded!.map((o) => o.concept.path)).toEqual(["sizes/sprocket-old.md"]);
    expect(textOf(now)).toContain("   Superseded version: Sprocket pitch [sizes/sprocket-old.md] — \"Sprockets have a 4 unit pitch.\"");
    // Before the replacement was written, the old one is what held.
    const then = await c.call(SEARCH, { query: "pitch", as_of: "2025-06-01" });
    expect(paths(then)).toEqual(["sizes/sprocket-old.md"]);
    expect(then.structuredContent).toMatchObject({ excluded_expired: 1, folded_superseded: 0 });
    const all = await c.call(SEARCH, { query: "pitch", as_of: NOW, include_expired: true });
    expect(results(all).map((h) => [h.concept!.path, h.standing ?? null, h.replaced_by?.path ?? null])).toEqual([["sizes/sprocket-old.md", "superseded", "sizes/sprocket-new.md"], ["sizes/sprocket-new.md", null, null]]);
    expect(textOf(all)).toContain("   Superseded by Sprocket pitch [sizes/sprocket-new.md]: treat it as history, not as current fact.");
    await c.close();
  });

  it("treats similar_to the same way, and leaves a concept's own old versions out of its neighbours", async () => {
    const v = await vault();
    const c = await connect(v);
    const r = await c.call(SEARCH, { similar_to: SHIPPING, as_of: NOW, limit: 3 });
    expect(v.calls.at(-1)!.slice(0, 2)).toEqual(["find-similar", urn(6)]);
    expect(limitOf(v.calls.at(-1)!)).toBe(12);
    expect(paths(r)).toEqual([V3, care(1), care(2)]);
    expect(results(r)[0]!.superseded!.map((o) => o.concept.path)).toEqual([V2, V1]);
    expect(r.structuredContent).toMatchObject({ count: 3, has_more: true, excluded_expired: 2, folded_superseded: 2 });
    const own = await c.call(SEARCH, { similar_to: V3, as_of: NOW, limit: 3 });
    expect(paths(own)).toEqual([SHIPPING, care(1), care(2)]);
    expect(own.structuredContent).toMatchObject({ folded_superseded: 0, excluded_expired: 2 });
    expect(textOf(own)).toContain("2 earlier version(s) of Widget returns policy also matched and are left out.");
    const peers = await c.call(SEARCH, { similar_to: SHIPPING, as_of: NOW, limit: 3, include_expired: true });
    expect(paths(peers)).toEqual([V1, V2, WARRANTY]);
    await c.close();
  });
});

describe("what changed since a date, through the MCP server", () => {
  type Change = { kind: string; at: string; from: { path: string } & Record<string, unknown>; to?: { path: string } & Record<string, unknown>; reason?: string; replaced_by?: Array<{ path: string }> };
  const changes = (r: Called) => r.structuredContent!.changes as Change[];

  it("lists each supersession with both concepts and when the new one took effect, then endings nothing replaced, from the graph alone", async () => {
    const v = await vault();
    const c = await connect(v);
    const r = await c.call(CHANGES, { since: "2025-06-01", until: "2026-02-01" });
    expect(r.isError).toBeFalsy();
    expect(changes(r).map((x) => [x.kind, x.at, x.from.path, x.to?.path ?? null])).toEqual([
      ["superseded", "2025-07-01T00:00:00Z", V1, V2],
      ["ended", "2025-10-01T00:00:00Z", WARRANTY, null],
      ["superseded", "2026-01-01T00:00:00Z", V2, V3],
    ]);
    expect(r.structuredContent).toMatchObject({ total_count: 3, count: 3, has_more: false, superseded: 2, ended: 1, since: "2025-06-01T00:00:00.000Z", until: "2026-02-01T23:59:59.999Z" });
    expect(changes(r)[0]).toMatchObject({
      from: { id: urn(1), title: "Widget returns policy", valid_from: "2025-01-01T00:00:00Z", valid_until: "2025-07-01T00:00:00Z", recorded_at: "2025-01-01T00:00:00Z", trust: "verified" },
      to: { id: urn(2), valid_from: "2025-07-01T00:00:00Z", valid_until: "2026-01-01T00:00:00Z", trust: "verified" },
    });
    expect(changes(r)[1]).toMatchObject({ reason: "validUntil" });
    expect(changes(r)[1]).not.toHaveProperty("replaced_by");
    const text = textOf(r);
    expect(text).toContain("3 change(s) from 2025-06-01 to 2026-02-01: 2 supersession(s), 1 ending(s) with no replacement in the period.");
    expect(text).toContain("- 2025-07-01: Widget returns policy [policies/returns-v2.md] (valid 2025-07-01 to 2026-01-01, recorded 2025-07-01, trust verified) superseded Widget returns policy [policies/returns-v1.md] (valid 2025-01-01 to 2025-07-01, recorded 2025-01-01, trust verified)");
    expect(text).toContain("- 2025-10-01: Gadget warranty [policies/gadget-warranty.md] (valid 2024-01-01 to 2025-10-01, recorded 2024-01-01) ended (validUntil passed). Nothing supersedes it.");
    // The vector store was never asked.
    expect(v.calls).toEqual([]);
    await c.close();
  });

  it("takes in the whole of the last day, pages, filters by scope, and says when nothing changed", async () => {
    const v = await vault();
    const c = await connect(v);
    expect(changes(await c.call(CHANGES, { since: "2026-01-01", until: "2026-01-01" })).map((x) => x.to?.path)).toEqual([V3]);
    expect(changes(await c.call(CHANGES, { since: "2025-07-01T00:00:01Z", until: "2025-12-31" })).map((x) => x.kind)).toEqual(["ended"]);
    // No until: up to now, which is after version 3 began.
    expect(changes(await c.call(CHANGES, { since: "2025-12-01" })).map((x) => x.to?.path)).toEqual([V3]);
    const page = await c.call(CHANGES, { since: "2025-01-01", until: "2026-12-31", limit: 1, offset: 1 });
    expect(page.structuredContent).toMatchObject({ total_count: 3, count: 1, offset: 1, has_more: true, next_offset: 2, superseded: 2, ended: 1 });
    expect(changes(page).map((x) => x.from.path)).toEqual([WARRANTY]);
    expect(changes(await c.call(CHANGES, { since: "2025-01-01", until: "2026-12-31", folder: "policies" }))).toHaveLength(3);
    const none = await c.call(CHANGES, { since: "2025-01-01", until: "2026-12-31", folder: "notes" });
    expect(none.structuredContent).toMatchObject({ total_count: 0, changes: [] });
    expect(textOf(none)).toContain("Nothing was superseded and no validity ended from 2025-01-01 to 2026-12-31 within these filters.");
    expect(changes(await c.call(CHANGES, { since: "2025-01-01", until: "2026-12-31", type: "semantic", bundle: "" }))).toHaveLength(3);
    const full = await c.call(CHANGES, { since: "2026-01-01", until: "2026-01-01", detail: "full", response_format: "json" });
    expect(JSON.parse(textOf(full))).toEqual(full.structuredContent);
    await c.close();
  });

  it("names the replacement of an ending when it took effect outside the period, and refuses dates it cannot use", async () => {
    const gap: Spec[] = [
      { n: 401, path: "rates/toll-old.md", title: "Bridge toll", body: "The toll is 2 credits.", created: "2025-01-01T00:00:00Z", from: "2025-01-01T00:00:00Z", until: "2025-05-01T00:00:00Z" },
      { n: 402, path: "rates/toll-new.md", title: "Bridge toll", body: "The toll is 3 credits.", created: "2025-06-15T00:00:00Z", from: "2025-06-15T00:00:00Z", supersedes: "rates/toll-old.md" },
    ];
    const v = await vault({ specs: gap, ranked: [] });
    const c = await connect(v);
    const r = await c.call(CHANGES, { since: "2025-04-01", until: "2025-05-31" });
    expect(changes(r)).toHaveLength(1);
    expect(changes(r)[0]).toMatchObject({ kind: "ended", from: { path: "rates/toll-old.md" }, replaced_by: [{ path: "rates/toll-new.md", valid_from: "2025-06-15T00:00:00Z" }] });
    expect(textOf(r)).toContain("ended (validUntil passed). Superseded outside this period by Bridge toll [rates/toll-new.md] (valid from 2025-06-15, recorded 2025-06-15).");
    for (const bad of [{ since: "last week" }, { since: "2025-06-01", until: "soon" }, { since: "2026-01-01", until: "2025-01-01" }, { since: "2025-01-01", bundle: "nowhere" }, { since: "2025-01-01", type: "imaginary" }, {}]) {
      const e = await c.call(CHANGES, bad).then((x) => x, (err: Error) => ({ isError: true, content: [{ type: "text", text: err.message }] }) as Called);
      expect(e.isError, JSON.stringify(bad)).toBe(true);
    }
    expect(textOf(await c.call(CHANGES, { since: "last week" }))).toContain('since "last week" is not a date');
    await c.close();
  });
});

describe("the search dialog", () => {
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const open = async (modal: SearchModal, query?: string) => {
    modal.onOpen();
    const m = modal as unknown as { query: string; search(): Promise<void>; contentEl: HTMLElement };
    if (query !== undefined) m.query = query;
    await m.search();
    return m.contentEl;
  };
  const titles = (el: HTMLElement) => Array.from(el.querySelectorAll(".mif-search-hit")).map((r) => r.querySelector(".mif-rel-row a")?.textContent);
  const tick = async (el: HTMLElement, on: boolean) => {
    const box = el.querySelector<HTMLInputElement>(".mif-search-expired input")!;
    box.checked = on;
    box.dispatchEvent(new Event("change"));
    await settle();
    await settle();
  };

  it("lists current concepts, with a superseded match as a muted note under its replacement and validity dates on the row", async () => {
    const v = await vault();
    const el = await open(new SearchModal(v.mem.app as never, v.cli, ""), "returns");
    const rows = Array.from(el.querySelectorAll(".mif-search-hit"));
    expect(titles(el)).toEqual(["Widget returns policy", "Widget shipping zones", ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => `Widget care note ${i}`)]);
    expect(rows[0]!.querySelector(".mif-search-validity")!.textContent).toBe("valid from 2026-01-01, recorded 2026-01-01");
    expect(rows[0]!.querySelector(".mif-search-snippet")!.textContent).toBe("Widgets may be returned within 45 days of delivery.");
    const old = Array.from(rows[0]!.querySelectorAll(".mif-search-superseded"));
    expect(old.map((n) => n.textContent)).toEqual([
      "Superseded version: Widget returns policy (valid 2025-07-01 to 2026-01-01, recorded 2025-07-01) — “Widgets may be returned within 30 days of delivery.”",
      "Superseded version: Widget returns policy (valid 2025-01-01 to 2025-07-01, recorded 2025-01-01) — “Widgets may be returned within 14 days of delivery.”",
    ]);
    expect(old.every((n) => n.classList.contains("mif-muted"))).toBe(true);
    // A concept that states no dates shows none, and nothing current is marked.
    expect(rows[1]!.querySelector(".mif-search-validity")).toBeNull();
    expect(el.querySelector(".mif-search-standing")).toBeNull();
    expect(el.textContent).not.toContain("Gadget warranty");
    expect(el.querySelector(".mif-search-note")!.textContent).toBe("2 matches in superseded concepts are shown under the concept that replaced them. 2 expired or not-yet-valid concepts left out.");
    // The dialog shows ten, and asked the store for enough to fill them.
    expect(searches(v)).toEqual([33]);
  });

  it("has a box to include expired concepts, which lists every match as a row of its own, marked", async () => {
    const v = await vault();
    const el = await open(new SearchModal(v.mem.app as never, v.cli, ""), "returns");
    expect(el.querySelector(".mif-search-expired")!.textContent).toBe("Include expired, superseded, and not-yet-valid concepts");
    await tick(el, true);
    const rows = Array.from(el.querySelectorAll(".mif-search-hit"));
    expect(titles(el).slice(0, 5)).toEqual(["Widget returns policy", "Widget returns policy", "Gadget warranty", "Price list for the coming years", "Widget returns policy"]);
    expect(rows.slice(0, 5).map((r) => r.querySelector(".mif-search-standing")?.textContent ?? null)).toEqual(["expired", "expired", "expired", "not yet valid", null]);
    expect(rows.slice(0, 5).map((r) => r.classList.contains("mif-search-history"))).toEqual([true, true, true, true, false]);
    expect(rows[0]!.querySelector(".mif-search-validity")!.textContent).toBe("valid 2025-01-01 to 2025-07-01, recorded 2025-01-01");
    expect(rows[0]!.querySelector(".mif-search-superseded")!.textContent).toBe("Replaced by Widget returns policy");
    expect(rows[2]!.querySelector(".mif-search-superseded")).toBeNull();
    expect(el.querySelector(".mif-search-note")!.textContent).toBe("More concepts matched than are shown.");
    await tick(el, false);
    expect(titles(el)[1]).toBe("Widget shipping zones");
  });

  it("shows a current concept that only an old version matched, without a score of its own", async () => {
    const v = await vault({ ranked: [[V1, 0.6]] });
    const el = await open(new SearchModal(v.mem.app as never, v.cli, ""), "fourteen days");
    const row = el.querySelector(".mif-search-hit")!;
    expect(row.querySelector(".mif-rel-row")!.textContent).toBe("Widget returns policyvalid from 2026-01-01, recorded 2026-01-01matched through a version it replaced");
    expect(row.querySelector(".mif-search-snippet")).toBeNull();
    expect(row.querySelectorAll(".mif-search-superseded")).toHaveLength(1);
    expect(el.querySelector(".mif-search-note")!.textContent).toBe("1 match in superseded concepts is shown under the concept that replaced it.");
  });

  it("find similar uses the same rule, leaves out the note itself and its own old versions, and has the same box", async () => {
    const v = await vault();
    const similar = (path: string) => {
      const file = v.mem.files.get(path)!;
      return new SearchModal(v.mem.app as never, v.cli, "", { title: "Similar", load: (includeExpired) => v.cli.similarCurrent(file as never, { includeExpired }) });
    };
    const modal = similar(SHIPPING);
    modal.onOpen();
    await settle();
    await settle();
    const el = (modal as unknown as { contentEl: HTMLElement }).contentEl;
    expect(titles(el)).toEqual(["Widget returns policy", ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => `Widget care note ${i}`)]);
    expect(el.querySelectorAll(".mif-search-hit")[0]!.querySelectorAll(".mif-search-superseded")).toHaveLength(2);
    expect(el.textContent).not.toContain("Widget shipping zones");
    await tick(el, true);
    expect(titles(el).slice(0, 4)).toEqual(["Widget returns policy", "Widget returns policy", "Gadget warranty", "Price list for the coming years"]);
    const own = similar(V3);
    own.onOpen();
    await settle();
    await settle();
    const mine = (own as unknown as { contentEl: HTMLElement }).contentEl;
    expect(titles(mine)[0]).toBe("Widget shipping zones");
    expect(mine.querySelector(".mif-search-note")!.textContent).toBe("2 earlier versions of this concept also matched. 2 expired or not-yet-valid concepts left out.");
  });

  it("says why when the store cannot be searched", async () => {
    const v = await vault();
    const modal = new SearchModal(v.mem.app as never, v.cli, "", { title: "Similar", load: async () => ({ title: "Nothing ingested yet", detail: "Ingest this note or its bundle first." }) });
    modal.onOpen();
    await settle();
    expect((modal as unknown as { contentEl: HTMLElement }).contentEl.querySelector(".mif-error-text")!.textContent).toBe("Nothing ingested yet: Ingest this note or its bundle first.");
  });
});

describe("checks that still see history", () => {
  it("the plugin's duplicate check sees expired and superseded concepts, as it did", async () => {
    const v = await vault();
    const hits = await v.cli.duplicatesOf("", "Widgets may be returned within 14 days of delivery.");
    expect(hits.map((h) => h.path)).toEqual([V1, V2, WARRANTY, PRICES, V3]);
    expect(searches(v)).toEqual([5]);
  });

  it("the plain search and similar calls of the bridge return the store's own list, unfolded", async () => {
    const v = await vault();
    const hits = await v.cli.search("", "returns", { limit: 3 });
    expect(Array.isArray(hits) && hits.map((h) => h.path)).toEqual([V1, V2, WARRANTY]);
    const near = await v.cli.similar(v.mem.files.get(SHIPPING) as never, 3);
    expect(Array.isArray(near) && near.map((h) => h.path)).toEqual([V1, V2, WARRANTY]);
  });
});
