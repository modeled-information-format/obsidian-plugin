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
const BY_PATH = new Map(SPECS.map((s) => [s.path, s]));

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

type Result = { id: string; concept?: { path: string }; cosine?: number; passage?: string; weighing?: Record<string, unknown> } & Record<string, unknown>;
const results = (r: Called) => r.structuredContent!.results as Result[];
const paths = (r: Called) => results(r).map((h) => h.concept?.path);

const SEARCH = "mif_vault_search_concepts";
/** A date on which version 3 is in force and the price list is not. */
const NOW = "2026-06-15";

describe("before validity-aware search: what the MCP search did", () => {
  it("held expired concepts in the store beside their replacements, and returned them as peers when asked", async () => {
    const v = await vault();
    const c = await connect(v);
    const r = await c.call(SEARCH, { query: "returns", include_expired: true, as_of: NOW, limit: 6 });
    expect(paths(r)).toEqual([V1, V2, WARRANTY, PRICES, V3, SHIPPING]);
    // Nothing tied an old version to the one that replaced it.
    for (const h of results(r)) expect(Object.keys(h).sort()).toEqual(["concept", "cosine", "id", "passage", "title", "weighing"]);
    await c.close();
  });

  it("asked the store for one more than the page, dropped what was not valid, and did not ask again", async () => {
    const v = await vault();
    const c = await connect(v);
    const r = await c.call(SEARCH, { query: "returns", as_of: NOW, limit: 2 });
    expect(limitOf(v.calls.at(-1)!)).toBe(3);
    expect(v.calls.filter((a) => a[0] === "search")).toHaveLength(1);
    // The three best matches were all history, so the page came back empty though version 3 matched further down.
    expect(r.structuredContent).toMatchObject({ count: 0, total_count: 0, has_more: false, excluded_expired: 3 });
    expect(textOf(r)).toContain('No concepts matched "returns".');
    await c.close();
  });

  it("stated freshness and trust for a hit, and not its validity dates", async () => {
    const v = await vault();
    const c = await connect(v);
    const r = await c.call(SEARCH, { query: "returns", as_of: NOW });
    expect(paths(r).slice(0, 2)).toEqual([V3, SHIPPING]);
    expect(r.structuredContent).toMatchObject({ excluded_expired: 4 });
    expect(results(r)[0]!.weighing).toMatchObject({ freshness: "timeless", trust: "high_confidence", source_type: "user_explicit" });
    expect(Object.keys(results(r)[0]!.weighing!).sort()).toEqual(["errors", "freshness", "level", "source_type", "trust", "warnings"]);
    expect(textOf(r)).not.toMatch(/2026-01-01/);
    await c.close();
  });

  it("judged validity at as_of, so an earlier date returned the versions valid then, as peers", async () => {
    const v = await vault();
    const c = await connect(v);
    const r = await c.call(SEARCH, { query: "returns", as_of: "2025-03-01" });
    expect(paths(r).slice(0, 3)).toEqual([V1, WARRANTY, SHIPPING]);
    expect(r.structuredContent).toMatchObject({ excluded_expired: 3 });
    await c.close();
  });

  it("treated similar_to the same way", async () => {
    const v = await vault();
    const c = await connect(v);
    const r = await c.call(SEARCH, { similar_to: SHIPPING, as_of: NOW, limit: 3 });
    expect(v.calls.at(-1)!.slice(0, 2)).toEqual(["find-similar", urn(6)]);
    expect(limitOf(v.calls.at(-1)!)).toBe(4);
    expect(r.structuredContent).toMatchObject({ count: 0, excluded_expired: 4 });
    await c.close();
  });
});

describe("before validity-aware search: the plugin's own dialogs and checks", () => {
  const open = async (modal: SearchModal) => {
    modal.onOpen();
    const m = modal as unknown as { query: string; search(): Promise<void>; contentEl: HTMLElement };
    m.query = "returns";
    await m.search();
    return m.contentEl;
  };

  it("the search dialog listed whatever the store returned, expired or not, unmarked", async () => {
    const v = await vault();
    const el = await open(new SearchModal(v.mem.app as never, v.cli, ""));
    const rows = Array.from(el.querySelectorAll(".mif-search-hit"));
    expect(rows).toHaveLength(10);
    expect(rows.slice(0, 5).map((r) => r.querySelector("a")?.textContent)).toEqual(["Widget returns policy", "Widget returns policy", "Gadget warranty", "Price list for the coming years", "Widget returns policy"]);
    expect(el.textContent).not.toMatch(/expired|superseded|valid/i);
  });

  it("the duplicate check saw expired concepts", async () => {
    const v = await vault();
    const hits = await v.cli.duplicatesOf("", "Widgets may be returned within 14 days of delivery.");
    expect(hits.map((h) => h.path)).toEqual([V1, V2, WARRANTY, PRICES, V3]);
  });
});

void BY_PATH;
