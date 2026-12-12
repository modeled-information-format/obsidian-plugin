// The graph tools of the MCP server: a bounded neighbourhood, the shortest
// paths between two concepts, and finding a concept's id by a roughly right
// name. Served by the real endpoint on a loopback port over an in-memory
// vault. Every ontology, concept and name here is invented.

import * as http from "node:http";
import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { MifCli } from "../src/cliBridge";
import { RELATIONSHIP_ARG_TEXT_MAX, RELATIONSHIP_TEXT_MAX } from "../src/engine";
import { MifManager } from "../src/manager";
import { guide } from "../src/mcp/extras";
import { startEndpoint } from "../src/mcp/http";
import { CHARACTER_LIMIT, GRAPH_TOOL_NAMES, instructions, MAX_CHAIN, MAX_NAME_CANDIDATES, MAX_NEIGHBORHOOD_DEPTH, MAX_NEIGHBORHOOD_NODES, MAX_PATHS, NEIGHBORHOOD_TEXT, TOOL_NAMES } from "../src/mcp/tools";
import { WRITE_TOOL_NAMES } from "../src/mcp/write";
import { McpService, VaultMcpHost } from "../src/mcpHost";
import { OntologyStore } from "../src/ontologyStore";
import { DEFAULT_SETTINGS, type MifSettings } from "../src/settings";
import { memoryAdapter, memoryApp } from "./support/obsidian-stub";

const TOKEN = "t".repeat(64);
const CACHE = ".obsidian/plugins/mif/ontology-cache";
const [EXPAND, FIND_PATH] = GRAPH_TOOL_NAMES;
const SEARCH = TOOL_NAMES[0];
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const urn = (n: number) => `urn:mif:${uuid(n)}`;

type Rel = [type: string, target: string];
const concept = (n: number, title: string, opts: { ontology?: string; entityType?: string; entityName?: string; relationships?: Rel[]; temporal?: string[]; entities?: string[]; summary?: string; body?: string; noId?: boolean } = {}) =>
  [
    "---",
    ...(opts.noId ? [] : [`id: ${uuid(n)}`]),
    "type: semantic",
    "created: 2026-01-01T00:00:00Z",
    `title: ${title}`,
    ...(opts.summary ? [`summary: ${opts.summary}`] : []),
    ...(opts.temporal ? ["temporal:", '  "@type": TemporalMetadata', ...opts.temporal.map((l) => `  ${l}`)] : []),
    ...(opts.ontology ? ["ontology:", '  "@type": OntologyReference', `  id: ${opts.ontology}`, "  version: 1.0.0"] : []),
    ...(opts.entityType || opts.entityName ? ["entity:", `  name: ${opts.entityName ?? title}`, ...(opts.entityType ? [`  entity_type: ${opts.entityType}`] : [])] : []),
    ...(opts.entities?.length ? ["entities:", ...opts.entities.flatMap((id) => ["  - entity:", `      "@id": ${id}`, "    role: subject"])] : []),
    ...(opts.relationships?.length ? ["relationships:", ...opts.relationships.flatMap(([type, target]) => [`  - type: ${type}`, `    target: ${target}`])] : []),
    "---",
    `# ${title}`,
    "",
    opts.body ?? `${title} is an invented thing.`,
    "",
  ].join("\n");

const ontology = (id: string, relationships: Record<string, { description: string; from?: string[]; to?: string[] }>, opts: { extends?: string[]; types?: string[] } = {}) =>
  [
    "ontology:",
    `  id: ${id}`,
    "  version: 1.0.0",
    ...(opts.extends?.length ? [`  extends: [${opts.extends.join(", ")}]`] : []),
    ...(opts.types?.length ? ["entity_types:", ...opts.types.flatMap((t) => [`  - name: ${t}`, "    base: semantic"])] : []),
    ...(Object.keys(relationships).length ? ["relationships:", ...Object.entries(relationships).flatMap(([name, r]) => [`  ${name}:`, `    description: ${r.description}`, ...(r.from ? [`    from: [${r.from.join(", ")}]`] : []), ...(r.to ? [`    to: [${r.to.join(", ")}]`] : [])])] : []),
    "",
  ].join("\n");

const WIDGETS = ontology(
  "widgets",
  {
    "fits-on": { description: "The widget is mounted on the part. It turns with it.", from: ["widget"], to: ["part"] },
    "needs-part": { description: "The thing cannot work without the part", from: ["widget", "part"], to: ["part"] },
  },
  { types: ["widget", "part"] },
);
const GADGETS = ontology("gadgets", { "powers-gadget": { description: "The cell powers the gadget", from: ["cell"], to: ["gadget"] } }, { types: ["gadget", "cell"] });

// Sprocket fits on Axle and needs Bearing; Axle needs Bearing; Bearing is made by the foundry; the schedule covers Sprocket.
// An expired bearing, a policy and the version it replaced, a note with no id, and an island with no relationships.
const NOTES: Record<string, string> = {
  "parts/sprocket.md": concept(1, "Sprocket", { ontology: "widgets", entityType: "widget", summary: "A toothed wheel that turns the axle.", relationships: [["fits-on", "/parts/axle.md"], ["needs-part", "/parts/bearing.md"], ["needs-part", "/parts/old-bearing.md"], ["relates-to", "/parts/missing.md"]] }),
  "parts/axle.md": concept(2, "Axle", { ontology: "widgets", entityType: "part", relationships: [["needs-part", "/parts/bearing.md"]] }),
  "parts/bearing.md": concept(3, "Bearing", { ontology: "widgets", entityType: "part", relationships: [["derived-from", "/suppliers/foundry.md"]], entities: ["urn:mif:entity:organization:northwind"] }),
  "suppliers/foundry.md": concept(4, "Northwind Foundry profile", { entityName: "Northwind Foundry" }),
  "plans/schedule.md": concept(5, "Sprocket Maintenance Schedule", { relationships: [["relates-to", "/parts/sprocket.md"], ["relates-to", "/parts/axle.md"]] }),
  "parts/old-bearing.md": concept(6, "Bronze Bearing", { temporal: ["validFrom: 2025-01-01T00:00:00Z", "validUntil: 2025-06-01T00:00:00Z"], relationships: [["derived-from", "/suppliers/foundry.md"]] }),
  "policies/returns-v1.md": concept(7, "WID-P-92 Widget Returns Policy", { temporal: ["validFrom: 2025-01-01T00:00:00Z"] }),
  "policies/returns-v2.md": concept(8, "WID-P-92 Widget Returns Policy", { temporal: ["validFrom: 2026-03-01T00:00:00Z"], relationships: [["supersedes", "/policies/returns-v1.md"], ["relates-to", "/parts/sprocket.md"]] }),
  "notes/island.md": concept(9, "Café Opening Procedure"),
  "notes/unnumbered.md": concept(10, "Loose note", { noId: true, relationships: [["relates-to", "/parts/axle.md"]] }),
};
const ENTITY = "id: northwind\ntype: Organization\nname: Northwind Foundry\naliases: [NWF, Northwind Castings]\nproperties: {}\n";

async function vault(opts: { settings?: Partial<MifSettings>; notes?: Record<string, string>; dot?: Record<string, string> } = {}) {
  const v = memoryApp(opts.notes ?? NOTES);
  const dotFiles = new Map<string, string>(Object.entries(opts.dot ?? { ".mif/ontologies/widgets.ontology.yaml": WIDGETS, ".mif/entities/organization/northwind.yaml": ENTITY }));
  (v.app.vault as { adapter: unknown }).adapter = memoryAdapter(dotFiles);
  const settings: MifSettings = { ...DEFAULT_SETTINGS, downloadOntologies: false, mcpGraphTools: true, ...opts.settings };
  const store = new OntologyStore(v.app as never, ".obsidian/plugins/mif");
  await store.loadCache();
  const manager = new MifManager(v.app as never, () => settings, store);
  await manager.loadBundles();
  await manager.scanAll();
  manager.rebuildIndexes();
  const cli = new MifCli(v.app as never, manager, () => settings, (() => undefined) as never, () => ({ path: "", home: "/h", windows: false, isExecutable: () => false }));
  return { ...v, dotFiles, settings, store, manager, host: new VaultMcpHost(v.app as never, manager, cli, () => settings) };
}

type Called = { isError?: boolean; content: Array<{ type: string; text?: string; uri?: string }>; structuredContent?: Record<string, unknown> };
async function connect(v: Awaited<ReturnType<typeof vault>>, structured = true) {
  const endpoint = await startEndpoint(http, { host: v.host, port: 0, token: () => TOKEN, version: "0.0.1", structured });
  const client = new Client({ name: "vitest", version: "0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  await client.connect(new StreamableHTTPClientTransport(new URL(endpoint.url), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
  const call = async (name: string, args: Record<string, unknown>) => (await client.callTool({ name, arguments: args })) as Called;
  return { endpoint, client, call, close: async () => void (await client.close(), await endpoint.close()) };
}
const text = (r: Called) => r.content.find((c) => c.type === "text")?.text ?? "";


describe("the tool list", () => {
  it("is what it was with the setting off: no graph tools, no name argument, nothing said of them", async () => {
    const v = await vault({ settings: { mcpGraphTools: false } });
    for (const structured of [true, false]) {
      const c = await connect(v, structured);
      const tools = (await c.client.listTools()).tools;
      expect(tools.map((t) => t.name)).toEqual([...TOOL_NAMES]);
      const search = tools.find((t) => t.name === SEARCH)!;
      expect(Object.keys(search.inputSchema.properties ?? {})).not.toContain("name");
      expect(JSON.stringify(tools)).not.toMatch(/expand_neighborhood|find_path|name_score|matched_name|roughly right/);
      // The argument does not exist, so it is refused by name, and the tools are not there to call.
      const refused = await c.call(SEARCH, { name: "sprocket" });
      expect(refused.isError).toBe(true);
      expect(text(refused)).toMatch(/name/);
      await expect(c.call(EXPAND, { id: urn(1) })).rejects.toThrow(/not found/);
      await c.close();
    }
    expect(instructions(v.host)).not.toMatch(/expand_neighborhood|find_path/);
    expect(guide(v.host)).not.toMatch(/expand_neighborhood|find_path|Walking the graph/);
    expect(DEFAULT_SETTINGS.mcpGraphTools).toBe(false);
  });

  it("gains the two graph tools and the name argument with the setting on, and keeps the write tools", async () => {
    const v = await vault({ settings: { mcpAllowWrites: true } });
    const c = await connect(v);
    const tools = (await c.client.listTools()).tools;
    expect(tools.map((t) => t.name)).toEqual([...TOOL_NAMES, ...GRAPH_TOOL_NAMES, ...WRITE_TOOL_NAMES]);
    const search = tools.find((t) => t.name === SEARCH)!;
    expect(Object.keys(search.inputSchema.properties ?? {})).toContain("name");
    expect(search.description).toMatch(/pass name to turn a name that is only roughly right into a concept id/);
    for (const name of GRAPH_TOOL_NAMES) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      expect(tool.outputSchema).toBeDefined();
    }
    expect(instructions(v.host)).toMatch(/mif_vault_expand_neighborhood .* mif_vault_find_path/);
    expect(guide(v.host)).toMatch(/Walking the graph\. mif_vault_expand_neighborhood/);
    await c.close();
    // The setting adds read tools only: with writes off the write tools are absent as before, and nothing else decides them.
    const readOnly = await vault();
    const r = await connect(readOnly);
    expect((await r.client.listTools()).tools.map((t) => t.name)).toEqual([...TOOL_NAMES, ...GRAPH_TOOL_NAMES]);
    await r.close();
  });
});

describe("tool descriptions made from the loaded ontologies", () => {
  const described = async (v: Awaited<ReturnType<typeof vault>>) => {
    const c = await connect(v);
    const tools = (await c.client.listTools()).tools;
    await c.close();
    const of = (name: string) => tools.find((t) => t.name === name)!;
    const types = (name: string) => (of(name).inputSchema.properties as Record<string, { description: string; examples: string[] }>).types!;
    return { expand: of(EXPAND).description!, path: of(FIND_PATH).description!, expandTypes: types(EXPAND), pathTypes: types(FIND_PATH) };
  };

  it("name each relationship type, its meaning in one line, and the entity types it joins", async () => {
    const d = await described(await vault());
    for (const description of [d.expand, d.path]) {
      expect(description).toContain("fits-on (widget → part): The widget is mounted on the part;");
      expect(description).toContain("needs-part (widget or part → part): The thing cannot work without the part;");
      // A core type no ontology describes keeps its own meaning, with no ends.
      expect(description).toContain("supersedes: Replaces older memory");
      expect(description).not.toContain("powers-gadget");
    }
    // The types the vault's concepts use come first.
    expect(d.expandTypes.examples.slice(0, 5)).toEqual(["derived-from", "fits-on", "needs-part", "relates-to", "supersedes"]);
    expect(d.expandTypes.description).toContain("fits-on (widget → part)");
    expect(d.pathTypes.description).toContain("needs-part (widget or part → part)");
    expect(d.expandTypes.description.length).toBeLessThan(RELATIONSHIP_ARG_TEXT_MAX + 80);
  });

  it("fall back to the core relationship types when no ontology is loaded", async () => {
    const d = await described(await vault({ dot: {} }));
    expect(d.expand).toContain("No loaded ontology declares relationship types, so the MIF core types apply: ");
    expect(d.expand).toContain("relates-to: General relationship");
    expect(d.expand).not.toContain("fits-on");
    expect(d.expandTypes.examples).toContain("supersedes");
  });

  it("follow the ontology scope: a cached ontology the vault does not use is described only with scope all", async () => {
    const dot = { ".mif/ontologies/widgets.ontology.yaml": WIDGETS, [`${CACHE}/gadgets.ontology.yaml`]: GADGETS };
    const all = await described(await vault({ dot }));
    expect(all.expand).toContain("powers-gadget (cell → gadget): The cell powers the gadget");
    expect(all.pathTypes.examples).toContain("powers-gadget");
    const narrowed = await vault({ dot, settings: { ontologyScope: "vault" } });
    const only = await described(narrowed);
    expect(only.expand).not.toContain("powers-gadget");
    expect(only.expand).toContain("fits-on (widget → part)");
    expect(only.pathTypes.examples).not.toContain("powers-gadget");
    // A type the narrowed set does not have is refused by name.
    const c = await connect(narrowed);
    const refused = await c.call(EXPAND, { id: urn(1), types: ["powers-gadget"] });
    expect(refused.isError).toBe(true);
    expect(text(refused)).toMatch(/No relationship type "powers-gadget" in this vault\. Types it has: .*fits-on/);
    await c.close();
  });

  it("are cut at a fixed length, saying how many types were left out", async () => {
    const many = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`joins-kind-${String(i).padStart(2, "0")}`, { description: `Thing ${i} is joined to another thing in the way number ${i} describes at some length`, from: ["widget"], to: ["part"] }]));
    const d = await described(await vault({ dot: { ".mif/ontologies/widgets.ontology.yaml": ontology("widgets", many, { types: ["widget", "part"] }) } }));
    const sentence = d.expand.slice(d.expand.indexOf("Relationship types this vault's"));
    expect(sentence.length).toBeLessThanOrEqual(RELATIONSHIP_TEXT_MAX);
    const left = Number(/; and (\d+) more\.$/.exec(sentence)?.[1]);
    const listed = sentence.split("; ").length - 1;
    // 80 declared and the 9 core types: every one is either listed or counted.
    expect(listed + left).toBe(89);
    expect(left).toBeGreaterThan(40);
    expect(d.expandTypes.description).toMatch(/; and \d+ more\.$/);
    // The examples are capped too.
    expect(d.expandTypes.examples).toHaveLength(40);
  });

  it("change when the ontologies do, and listening clients are told the tool list changed", async () => {
    const v = await vault();
    const free = await startEndpoint(http, { host: v.host, port: 0, token: () => TOKEN, version: "0" });
    const settings = Object.assign(v.settings, { mcpEnabled: true, mcpToken: TOKEN, mcpPort: free.port, mcpGraphTools: false });
    await free.close();
    const events: Array<Record<string, unknown> | undefined> = [];
    const service = new McpService(v.host, () => settings, () => http, () => ({ startEndpoint }), "0.0.1", (event, detail) => void (event === "mcp-tools-changed" && events.push(detail)));
    expect((await service.sync()).state).toBe("running");
    // A client may keep the list for the minute the server allows; a new client asks afresh, as one told of the change does.
    const listed = async () => {
      const client = new Client({ name: "vitest", version: "0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
      await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${settings.mcpPort}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${TOKEN}` } } }));
      const { tools } = await client.listTools();
      await client.close();
      return tools;
    };
    const names = async () => (await listed()).map((t) => t.name);
    const description = async () => (await listed()).find((t) => t.name === EXPAND)?.description ?? "";
    expect(await names()).toEqual([...TOOL_NAMES]);

    // Nothing changed: nothing is told.
    await service.sync();
    service.changed(0);
    await new Promise((r) => setTimeout(r, 20));
    expect(events).toEqual([]);

    // The setting is turned on: the list changes, with no restart of the server.
    settings.mcpGraphTools = true;
    await service.sync();
    expect(events).toEqual([{ graph: true }]);
    expect(await names()).toEqual([...TOOL_NAMES, ...GRAPH_TOOL_NAMES]);
    expect(await description()).not.toContain("glued-to");

    // The bundle's ontology gains a relationship type: the descriptions are made again.
    v.dotFiles.set(".mif/ontologies/widgets.ontology.yaml", ontology("widgets", { "glued-to": { description: "The part is glued to the other", from: ["part"], to: ["part"] } }, { types: ["widget", "part"] }));
    await v.manager.loadBundles();
    await v.manager.scanAll();
    v.manager.rebuildIndexes();
    service.changed(0);
    await vi.waitFor(() => expect(events).toEqual([{ graph: true }, { graph: true, relationshipTypes: true }]));
    expect(await description()).toContain("glued-to (part → part): The part is glued to the other");
    expect(await description()).not.toContain("fits-on (widget");

    // And off again.
    settings.mcpGraphTools = false;
    await service.sync();
    expect(events.at(-1)).toEqual({ graph: false });
    expect(await names()).toEqual([...TOOL_NAMES]);
    await service.dispose();
  });
});

describe("mif_vault_expand_neighborhood", () => {
  it("returns the concepts one relationship away and the relationships among them, by id", async () => {
    const v = await vault();
    const c = await connect(v);
    const r = await c.call(EXPAND, { id: urn(1) });
    expect(r.isError).toBeFalsy();
    const d = r.structuredContent as { nodes: Array<Record<string, unknown>>; edges: unknown[] } & Record<string, unknown>;
    expect(d).toMatchObject({ depth: 1, total_nodes: 4, total_edges: 6, truncated: false, omitted: { nodes: 0, edges: 0, expired: 1, unresolved: 1 } });
    expect(d.nodes.map((n) => [n.title, n.hop, n.entity_type])).toEqual([["Sprocket", 0, "widget"], ["Axle", 1, "part"], ["Bearing", 1, "part"], ["Sprocket Maintenance Schedule", 1, undefined], ["WID-P-92 Widget Returns Policy", 1, undefined]]);
    expect(d.nodes[4]).toMatchObject({ id: urn(8), freshness: "timeless", valid_from: "2026-03-01T00:00:00Z" });
    expect(d.edges).toEqual([
      { from: urn(1), type: "fits-on", to: urn(2) },
      { from: urn(1), type: "needs-part", to: urn(3) },
      { from: urn(5), type: "relates-to", to: urn(1) },
      { from: urn(8), type: "relates-to", to: urn(1) },
      // Relationships between two of the neighbours are part of the neighbourhood.
      { from: urn(2), type: "needs-part", to: urn(3) },
      { from: urn(5), type: "relates-to", to: urn(2) },
    ]);
    expect(text(r)).toContain("Neighbourhood of Sprocket (urn:mif:00000000-0000-4000-8000-000000000001), depth 1: 4 of 4 concept(s), 6 of 6 relationship(s).");
    expect(text(r)).toContain("- Sprocket —fits-on→ Axle");
    expect(text(r)).toContain("1 concept(s) that have expired or are not yet valid now were left out and not walked through");
    expect(text(r)).toContain("1 relationship(s) point at something that is not a concept of the bundle");
    // The same call gives the same answer, and the bare uuid names the same concept.
    expect((await c.call(EXPAND, { id: urn(1) })).structuredContent).toEqual(d);
    expect((await c.call(EXPAND, { id: uuid(1).toUpperCase() })).structuredContent).toEqual(d);
    // Every concept named is linked as a resource.
    expect(r.content.filter((x) => x.type === "resource_link").map((x) => x.uri)).toEqual([urn(1), urn(2), urn(3), urn(5), urn(8)]);
    await c.close();
  });

  it("goes two relationships out, marks history, and gives text when asked", async () => {
    const c = await connect(await vault());
    const r = await c.call(EXPAND, { id: urn(1), depth: 2, include_expired: true, include_text: true });
    const d = r.structuredContent as { nodes: Array<Record<string, unknown>>; edges: Array<Record<string, string>> } & Record<string, unknown>;
    expect(d.nodes.map((n) => `${n.title as string}@${n.hop as number}`)).toEqual([
      "Sprocket@0", "Axle@1", "Bearing@1", "Bronze Bearing@1", "Sprocket Maintenance Schedule@1", "WID-P-92 Widget Returns Policy@1", "Loose note@2", "Northwind Foundry profile@2", "WID-P-92 Widget Returns Policy@2",
    ]);
    expect(d.nodes[0]!.text).toBe("A toothed wheel that turns the axle.");
    expect(d.nodes[1]!.text).toBe("Axle is an invented thing.");
    expect(d.nodes[3]).toMatchObject({ standing: "expired", freshness: "expired", valid_until: "2025-06-01T00:00:00Z" });
    expect(d.nodes[8]).toMatchObject({ id: urn(7), standing: "superseded" });
    // A note with no valid id is named by its path, in the node and in its edges.
    expect(d.nodes[6]).toMatchObject({ path: "notes/unnumbered.md", title: "Loose note" });
    expect(d.nodes[6]!.id).toBeUndefined();
    expect(d.edges).toContainEqual({ from: "notes/unnumbered.md", type: "relates-to", to: urn(2) });
    expect(d.edges).toContainEqual({ from: urn(8), type: "supersedes", to: urn(7) });
    expect(d).toMatchObject({ total_nodes: 8, total_edges: 11, truncated: false, omitted: { expired: 0 } });
    expect(text(r)).toContain("superseded now: history, not what holds");
    // Without include_text there is none.
    const bare = (await c.call(EXPAND, { id: urn(1) })).structuredContent as { nodes: Array<Record<string, unknown>> };
    expect(bare.nodes.every((n) => n.text === undefined)).toBe(true);
    await c.close();
  });

  it("narrows by type and direction, and judges validity at the date asked about", async () => {
    const c = await connect(await vault());
    const titles = async (args: Record<string, unknown>) => ((await c.call(EXPAND, { id: urn(1), ...args })).structuredContent as { nodes: Array<{ title: string }> }).nodes.map((n) => n.title);
    expect(await titles({ types: ["needs-part"] })).toEqual(["Sprocket", "Bearing"]);
    expect(await titles({ direction: "outgoing" })).toEqual(["Sprocket", "Axle", "Bearing"]);
    expect(await titles({ direction: "incoming" })).toEqual(["Sprocket", "Sprocket Maintenance Schedule", "WID-P-92 Widget Returns Policy"]);
    expect(await titles({ direction: "outgoing", depth: 2 })).toEqual(["Sprocket", "Axle", "Bearing", "Northwind Foundry profile"]);
    // On a date when the bronze bearing was valid it is part of the neighbourhood, and the later policy is not yet.
    expect(await titles({ as_of: "2025-03-01" })).toEqual(["Sprocket", "Axle", "Bearing", "Bronze Bearing", "Sprocket Maintenance Schedule"]);
    const bad = await c.call(EXPAND, { id: urn(1), as_of: "last week" });
    expect(bad.isError).toBe(true);
    await c.close();
  });

  it("takes an id and nothing else, and says where a name becomes an id", async () => {
    const c = await connect(await vault());
    for (const id of ["Sprocket", "parts/sprocket.md", "/parts/sprocket.md", "WID-P-92", "urn:mif:not-a-uuid"]) {
      const r = await c.call(EXPAND, { id });
      expect(r.isError, id).toBe(true);
      expect(text(r), id).toContain("is not a concept id. This tool takes an id only: urn:mif:<uuid>, or the uuid alone.");
      expect(text(r), id).toContain(`call ${SEARCH} with name:`);
    }
    const unknown = await c.call(EXPAND, { id: urn(999) });
    expect(unknown.isError).toBe(true);
    expect(text(unknown)).toContain(`No concept has the id ${urn(999)}`);
    // The depth is capped by the schema itself.
    const deep = await c.call(EXPAND, { id: urn(1), depth: MAX_NEIGHBORHOOD_DEPTH + 1 });
    expect(deep.isError).toBe(true);
    expect((await c.call(EXPAND, { id: urn(1), depth: 0 })).isError).toBe(true);
    expect((await c.call(EXPAND, { id: urn(1), hops: 2 })).isError).toBe(true);
    await c.close();
  });

  it("is bounded: the nearest concepts up to the cap, with what was left out counted, and never over the size limit", async () => {
    // A hub with 150 spokes, each with a long title and a long summary, and a rim joining each spoke to the next.
    const notes: Record<string, string> = { "hub.md": concept(1, "Hub") };
    for (let i = 0; i < 150; i++) {
      const n = 100 + i;
      notes[`spokes/s${n}.md`] = concept(n, `Spoke ${n}`, { summary: `Spoke ${n} ${"carries load from the rim to the hub ".repeat(8)}`, relationships: [["part-of", "/hub.md"], ...(i < 149 ? [["relates-to", `/spokes/s${n + 1}.md`] as Rel] : [])] });
    }
    const c = await connect(await vault({ notes, dot: {} }));
    type Out = { nodes: Array<{ title: string; hop: number; text?: string }>; edges: Array<{ from: string; to: string }>; truncated: boolean; total_nodes: number; total_edges: number; omitted: { nodes: number; edges: number } };
    const dflt = (await c.call(EXPAND, { id: urn(1) })).structuredContent as Out;
    expect(dflt.nodes).toHaveLength(26);
    expect(dflt).toMatchObject({ truncated: true, total_nodes: 150, total_edges: 299, omitted: { nodes: 125 } });
    // Every edge returned joins two concepts returned, and every edge within the depth is either returned or counted.
    expect(dflt.edges.length + dflt.omitted.edges).toBe(299);

    const most = await c.call(EXPAND, { id: urn(1), limit: 500 });
    const m = most.structuredContent as Out;
    expect(m.nodes).toHaveLength(MAX_NEIGHBORHOOD_NODES + 1);
    expect(m.omitted.nodes).toBe(150 - MAX_NEIGHBORHOOD_NODES);
    const ids = new Set((m.nodes as unknown as Array<{ id: string }>).map((n) => n.id));
    expect(m.edges.every((e) => ids.has(e.from) && ids.has(e.to))).toBe(true);
    expect(text(most).length).toBeLessThanOrEqual(CHARACTER_LIMIT);
    expect(text(most)).toMatch(/Truncated: 90 concept\(s\) and \d+ relationship\(s\) within depth 1 are not shown/);
    // The spokes come in a fixed order: by relationship type, then direction, then path.
    expect(m.nodes.slice(1, 4).map((n) => n.title.slice(0, 9))).toEqual(["Spoke 100", "Spoke 101", "Spoke 102"]);

    // With text, fewer fit: the answer is cut to the size limit, in both formats, and says so.
    for (const response_format of ["markdown", "json"]) {
      const full = await c.call(EXPAND, { id: urn(1), limit: 60, include_text: true, response_format });
      const f = full.structuredContent as Out;
      // The text is the markdown or the data as JSON, whichever was asked for.
      expect(text(full).length).toBeLessThanOrEqual(CHARACTER_LIMIT);
      if (response_format === "json") expect(JSON.parse(text(full))).toEqual(f);
      // As JSON the same answer is longer, so fewer concepts fit.
      if (response_format === "json") expect(f.nodes.length).toBeLessThan(61);
      expect(f.nodes.length).toBeGreaterThan(10);
      expect(f.truncated).toBe(true);
      expect(f.omitted.nodes).toBe(150 - (f.nodes.length - 1));
      expect(f.nodes[1]!.text!.length).toBeLessThanOrEqual(NEIGHBORHOOD_TEXT);
    }
    await c.close();

    // Long titles: the markdown answer is cut to the size limit too.
    const long: Record<string, string> = { "hub.md": concept(1, "Hub") };
    for (let i = 0; i < 80; i++) long[`spokes/s${i}.md`] = concept(100 + i, `Spoke ${100 + i} ${"of the great invented wheel ".repeat(8)}`.trim(), { relationships: [["part-of", "/hub.md"], ["relates-to", `/spokes/s${(i + 1) % 80}.md`]] });
    const c2 = await connect(await vault({ notes: long, dot: {} }));
    const cut = await c2.call(EXPAND, { id: urn(1), limit: 60 });
    const k = cut.structuredContent as Out;
    expect(text(cut).length).toBeLessThanOrEqual(CHARACTER_LIMIT);
    expect(k.nodes.length).toBeLessThan(61);
    expect(k.nodes.length).toBeGreaterThan(10);
    expect(k).toMatchObject({ truncated: true, total_nodes: 80, omitted: { nodes: 80 - (k.nodes.length - 1) } });
    expect(k.edges.length + k.omitted.edges).toBe(k.total_edges);
    await c2.close();
  });
});

describe("mif_vault_find_path", () => {
  it("returns the shortest paths in a fixed order, each step with the relationship to the next", async () => {
    const c = await connect(await vault());
    const r = await c.call(FIND_PATH, { from: urn(5), to: urn(4) });
    const d = r.structuredContent as { paths: Array<{ steps: Array<Record<string, unknown>> }> } & Record<string, unknown>;
    expect(d).toMatchObject({ found: true, hops: 3, total_paths: 2, truncated: false, max_hops: 4 });
    expect(d.paths.map((p) => p.steps.map((s) => s.title))).toEqual([
      ["Sprocket Maintenance Schedule", "Axle", "Bearing", "Northwind Foundry profile"],
      ["Sprocket Maintenance Schedule", "Sprocket", "Bearing", "Northwind Foundry profile"],
    ]);
    expect(d.paths[0]!.steps.map((s) => s.to_next)).toEqual([[{ type: "relates-to", direction: "outgoing" }], [{ type: "needs-part", direction: "outgoing" }], [{ type: "derived-from", direction: "outgoing" }], undefined]);
    expect(d.paths[0]!.steps.map((s) => s.id)).toEqual([urn(5), urn(2), urn(3), urn(4)]);
    expect(text(r)).toContain(`1. Sprocket Maintenance Schedule (${urn(5)}) —relates-to→ Axle (${urn(2)}) —needs-part→ Bearing (${urn(3)}) —derived-from→ Northwind Foundry profile (${urn(4)})`);
    // The other way round the same relationships read against their direction.
    const back = (await c.call(FIND_PATH, { from: urn(4), to: urn(5), limit: 1 })).structuredContent as typeof d;
    expect(back).toMatchObject({ found: true, hops: 3, total_paths: 2, truncated: true });
    expect(back.paths).toHaveLength(1);
    expect(back.paths[0]!.steps.map((s) => s.title)).toEqual(["Northwind Foundry profile", "Bearing", "Axle", "Sprocket Maintenance Schedule"]);
    expect(back.paths[0]!.steps[0]!.to_next).toEqual([{ type: "derived-from", direction: "incoming" }]);
    expect((await c.call(FIND_PATH, { from: urn(5), to: urn(4) })).structuredContent).toEqual(d);
    await c.close();
  });

  it("answers that there is no path, without an error", async () => {
    const c = await connect(await vault());
    const island = await c.call(FIND_PATH, { from: urn(1), to: urn(9) });
    expect(island.isError).toBeFalsy();
    expect(island.structuredContent).toMatchObject({ found: false, total_paths: 0, paths: [], truncated: false, max_hops: 4 });
    expect((island.structuredContent as Record<string, unknown>).hops).toBeUndefined();
    expect(text(island)).toMatch(/^No path from Sprocket \(urn:mif:[^)]+\) to Café Opening Procedure \(urn:mif:[^)]+\) within 4 hop\(s\)\./);
    // Too few hops, a type that does not connect them, a direction that does not: all the same kind of answer.
    for (const args of [{ max_hops: 2 }, { types: ["fits-on"] }, { direction: "incoming" }]) {
      const none = await c.call(FIND_PATH, { from: urn(5), to: urn(4), ...args });
      expect(none.isError, JSON.stringify(args)).toBeFalsy();
      expect(none.structuredContent, JSON.stringify(args)).toMatchObject({ found: false, paths: [] });
    }
    expect(text(await c.call(FIND_PATH, { from: urn(5), to: urn(4), types: ["fits-on"], max_hops: MAX_CHAIN }))).toContain("with types fits-on. They are unconnected under these filters, or further apart, or drop a filter");
    await c.close();
  });

  it("narrows by type and direction, and passes through an expired concept only when asked", async () => {
    const c = await connect(await vault());
    const titles = async (args: Record<string, unknown>) => ((await c.call(FIND_PATH, args)).structuredContent as { paths: Array<{ steps: Array<{ title: string; standing?: string }> }> }).paths.map((p) => p.steps.map((s) => `${s.title}${s.standing ? ` [${s.standing}]` : ""}`));
    expect(await titles({ from: urn(5), to: urn(4), direction: "outgoing" })).toHaveLength(2);
    expect(await titles({ from: urn(1), to: urn(3), types: ["fits-on", "needs-part"], limit: 5 })).toEqual([["Sprocket", "Bearing"]]);
    expect(await titles({ from: urn(1), to: urn(2), types: ["needs-part"] })).toEqual([["Sprocket", "Bearing", "Axle"]]);
    // With only the bronze bearing's relationships allowed there is a way through it, but it has expired.
    const through = { from: urn(1), to: urn(6) };
    expect(await titles(through)).toEqual([["Sprocket", "Bronze Bearing [expired]"]]);
    const viaExpired = { from: urn(6), to: urn(2), types: ["needs-part", "fits-on"] };
    expect(await titles(viaExpired)).toEqual([["Bronze Bearing [expired]", "Sprocket", "Axle"]]);
    // From the foundry to the sprocket without the current bearing: only through the expired one.
    const notes = { ...NOTES, "parts/bearing.md": concept(3, "Bearing") };
    const c2 = await connect(await vault({ notes }));
    const none = (await c2.call(FIND_PATH, { from: urn(4), to: urn(1) })).structuredContent as { found: boolean };
    expect(none.found).toBe(false);
    const withExpired = (await c2.call(FIND_PATH, { from: urn(4), to: urn(1), include_expired: true })).structuredContent as { found: boolean; paths: Array<{ steps: Array<{ title: string; standing?: string }> }> };
    expect(withExpired.paths.map((p) => p.steps.map((s) => s.title))).toEqual([["Northwind Foundry profile", "Bronze Bearing", "Sprocket"]]);
    expect(withExpired.paths[0]!.steps[1]!.standing).toBe("expired");
    await c2.close();
    await c.close();
  });

  it("takes ids only, caps the hops and the paths, and stays under the size limit", async () => {
    const c = await connect(await vault());
    const named = await c.call(FIND_PATH, { from: "Sprocket", to: urn(3) });
    expect(named.isError).toBe(true);
    expect(text(named)).toContain('from "Sprocket" is not a concept id.');
    const namedTo = await c.call(FIND_PATH, { from: urn(1), to: "parts/bearing.md" });
    expect(text(namedTo)).toContain('to "parts/bearing.md" is not a concept id.');
    expect((await c.call(FIND_PATH, { from: urn(1), to: urn(3), max_hops: MAX_CHAIN + 1 })).isError).toBe(true);
    const same = await c.call(FIND_PATH, { from: urn(1), to: urn(1) });
    expect(same.structuredContent).toMatchObject({ found: true, hops: 0, total_paths: 1 });
    expect(text(same)).toContain("from and to name the same concept");
    await c.close();

    // Five layers of four concepts with very long titles between two ends: 1024 shortest paths of six hops.
    const notes: Record<string, string> = { "s.md": concept(1, "Start", { relationships: [0, 1, 2, 3].map((k) => ["uses", `/l0/n${k}.md`] as Rel) }), "t.md": concept(2, "Goal") };
    for (let layer = 0; layer < 5; layer++) {
      for (let k = 0; k < 4; k++) {
        const next: Rel[] = layer < 4 ? [0, 1, 2, 3].map((j) => ["uses", `/l${layer + 1}/n${j}.md`] as Rel) : [["uses", "/t.md"]];
        notes[`l${layer}/n${k}.md`] = concept(10 + layer * 4 + k, `Layer ${layer} node ${k} ${"with a very long invented title ".repeat(30)}`.trim(), { relationships: next });
      }
    }
    const big = await connect(await vault({ notes, dot: {} }));
    const r = await big.call(FIND_PATH, { from: urn(1), to: urn(2), max_hops: 6, limit: 50 });
    const d = r.structuredContent as { paths: Array<{ steps: Array<{ title: string }> }>; total_paths: number; truncated: boolean; hops: number };
    expect(d).toMatchObject({ hops: 6, total_paths: 1024, truncated: true });
    expect(d.paths.length).toBeLessThanOrEqual(MAX_PATHS);
    expect(d.paths.length).toBeGreaterThan(0);
    expect(text(r).length).toBeLessThanOrEqual(CHARACTER_LIMIT);
    const asJson = await big.call(FIND_PATH, { from: urn(1), to: urn(2), max_hops: 6, limit: 50, response_format: "json" });
    expect(text(asJson).length).toBeLessThanOrEqual(CHARACTER_LIMIT);
    expect((JSON.parse(text(asJson)) as { paths: unknown[]; total_paths: number }).total_paths).toBe(1024);
    // The first path is the first by title at every step.
    expect(d.paths[0]!.steps.map((s) => s.title.slice(0, 14))).toEqual(["Start", "Layer 0 node 0", "Layer 1 node 0", "Layer 2 node 0", "Layer 3 node 0", "Layer 4 node 0", "Goal"]);
    expect(text(r)).toMatch(/\d+ more path\(s\) of the same length are not shown/);
    await big.close();
  });
});

describe("finding a concept's id by name", () => {
  const found = async (c: Awaited<ReturnType<typeof connect>>, args: Record<string, unknown>) => {
    const r = await c.call(SEARCH, args);
    expect(r.isError, text(r)).toBeFalsy();
    return { r, results: (r.structuredContent as { results: Array<{ id: string; title: string; name_score: number; standing?: string; replaced_by?: { id: string }; matched_name: { text: string; kind: string; how: string } }> }).results };
  };

  it("finds a concept through typing slips, another word order, a missing accent, and a code", async () => {
    const c = await connect(await vault());
    const slip = await found(c, { name: "sproket maintenence" });
    expect(slip.results.map((x) => [x.id, x.matched_name.kind, x.matched_name.how])).toEqual([[urn(5), "title", "close"]]);
    expect(slip.results[0]!.name_score).toBeGreaterThan(0.75);
    expect(slip.results[0]!.name_score).toBeLessThan(1);
    expect(text(slip.r)).toContain(`1. Sprocket Maintenance Schedule — id ${urn(5)} — plans/schedule.md`);
    expect(text(slip.r)).toContain("Names were compared as written; nothing was searched by meaning.");
    expect((await found(c, { name: "schedule maintenance sprocket" })).results[0]).toMatchObject({ id: urn(5), matched_name: { how: "words" } });
    expect((await found(c, { name: "cafe opening procedure" })).results[0]).toMatchObject({ id: urn(9), name_score: 1, matched_name: { how: "exact", kind: "title" } });
    // The code is carried by a policy and the version it replaced: the one that holds comes first, the other is marked.
    const code = await found(c, { name: "widp92" });
    expect(code.results.map((x) => [x.id, x.standing, x.replaced_by?.id, x.matched_name.kind, x.matched_name.text])).toEqual([
      [urn(8), undefined, undefined, "code", "WID-P-92"],
      [urn(7), "superseded", urn(8), "code", "WID-P-92"],
    ]);
    expect(text(code.r)).toContain("The first candidates score nearly the same: check which one is meant before using its id.");
    expect(text(code.r)).toContain(`Superseded now by WID-P-92 Widget Returns Policy (${urn(8)}): history, not what holds.`);
    // On a date before the replacement took effect, the old version is the one that held.
    const then = await found(c, { name: "widp92", as_of: "2025-06-01", include_expired: true });
    expect(then.results.map((x) => [x.id, x.standing])).toEqual([[urn(7), undefined], [urn(8), "not-yet-valid"]]);
    await c.close();
  });

  it("names the version that holds for a concept replaced more than once", async () => {
    const notes = {
      "a.md": concept(1, "Kettle rule first draft"),
      "b.md": concept(2, "Kettle rule second draft", { relationships: [["supersedes", "/a.md"]] }),
      "c.md": concept(3, "Kettle rule as adopted", { relationships: [["supersedes", "/b.md"]] }),
    };
    const c = await connect(await vault({ notes, dot: {} }));
    const first = (await found(c, { name: "Kettle rule first draft" })).results[0]!;
    expect([first.id, first.standing, first.replaced_by?.id]).toEqual([urn(1), "superseded", urn(3)]);
    await c.close();
  });

  it("matches the name of a concept's entity and the names and aliases of entities it refers to", async () => {
    const c = await connect(await vault());
    // The foundry's profile is titled otherwise but names its entity; the bearing only refers to the entity record.
    const foundry = await found(c, { name: "northwind foundry" });
    expect(foundry.results.map((x) => [x.title, x.matched_name.kind, x.name_score])).toEqual([["Northwind Foundry profile", "entity-name", 0.97], ["Bearing", "referenced-entity", 0.8]]);
    const alias = await found(c, { name: "Northwind Castings" });
    expect(alias.results.map((x) => [x.title, x.matched_name.kind, x.matched_name.text])).toEqual([["Bearing", "referenced-entity", "Northwind Castings"]]);
    expect(text(alias.r)).toContain('the same name as an entity it refers to ("Northwind Castings")');
    await c.close();
  });

  it("leaves out expired concepts unless asked, applies the filters, pages, and returns nothing for no match", async () => {
    const c = await connect(await vault());
    const gone = await c.call(SEARCH, { name: "bronze bearing" });
    expect((gone.structuredContent as { results: Array<{ title: string }>; excluded_expired: number }).results.map((x) => x.title)).toEqual(["Bearing"]);
    expect(gone.structuredContent).toMatchObject({ excluded_expired: 1 });
    expect(text(gone)).toContain("1 expired or not-yet-valid concept(s) with a matching name left out");
    const kept = await found(c, { name: "bronze bearing", include_expired: true });
    expect(kept.results.map((x) => [x.title, x.standing])).toEqual([["Bronze Bearing", "expired"], ["Bearing", undefined]]);
    expect((await found(c, { name: "bearing", entity_type: "part" })).results.map((x) => x.title)).toEqual(["Bearing"]);
    expect((await found(c, { name: "sprocket", folder: "plans" })).results.map((x) => x.title)).toEqual(["Sprocket Maintenance Schedule"]);
    const first = await c.call(SEARCH, { name: "sprocket", limit: 1 });
    expect(first.structuredContent).toMatchObject({ total_count: 2, count: 1, has_more: true, next_offset: 1 });
    expect((first.structuredContent as { results: Array<{ title: string }> }).results[0]!.title).toBe("Sprocket");
    const second = await c.call(SEARCH, { name: "sprocket", limit: 1, offset: 1 });
    expect((second.structuredContent as { results: Array<{ title: string }> }).results[0]!.title).toBe("Sprocket Maintenance Schedule");
    const none = await c.call(SEARCH, { name: "quarterly budget forecast" });
    expect(none.isError).toBeFalsy();
    expect(none.structuredContent).toMatchObject({ total_count: 0, results: [] });
    expect(text(none)).toContain('No concept has a name close to "quarterly budget forecast".');
    await c.close();
  });

  it("takes exactly one of query, similar_to and name, and needs no vector store or mif-cli", async () => {
    const v = await vault();
    const c = await connect(v);
    for (const args of [{}, { name: "sprocket", query: "sprocket" }, { name: "sprocket", similar_to: urn(1) }]) {
      const r = await c.call(SEARCH, args);
      expect(r.isError).toBe(true);
      expect(text(r)).toBe("Give exactly one of query (what to look for), similar_to (a concept to find neighbours of) or name (a name to find the concept id for).");
    }
    const cosine = await c.call(SEARCH, { name: "sprocket", min_cosine: 0.5 });
    expect(cosine.isError).toBe(true);
    expect(text(cosine)).toContain("min_cosine applies to query and similar_to");
    // This vault has no vector store and no mif-cli: a query cannot be answered, a name can.
    expect((await c.call(SEARCH, { query: "sprocket" })).isError).toBe(true);
    expect((await c.call(SEARCH, { name: "sprocket" })).isError).toBeFalsy();
    await c.close();
  });

  it("returns at most a fixed number of candidates and stays under the size limit", async () => {
    const notes: Record<string, string> = {};
    for (let i = 0; i < 120; i++) notes[`w/widget-${i}.md`] = concept(200 + i, `Widget ${"long invented name ".repeat(25)}${i}`);
    const c = await connect(await vault({ notes, dot: {} }));
    for (const response_format of ["markdown", "json"]) {
      const r = await c.call(SEARCH, { name: "widget long invented name", limit: 50, response_format });
      const d = r.structuredContent as { total_count: number; count: number; has_more: boolean };
      expect(d.total_count).toBe(120);
      expect(d.count).toBeLessThanOrEqual(MAX_NAME_CANDIDATES);
      expect(d.has_more).toBe(true);
      expect(text(r).length).toBeLessThanOrEqual(CHARACTER_LIMIT);
    }
    await c.close();
  });
});

describe("the status report", () => {
  it("says which ontologies a narrowed bundle loaded and how many cached ones were left out", async () => {
    const dot = { ".mif/ontologies/widgets.ontology.yaml": WIDGETS, [`${CACHE}/gadgets.ontology.yaml`]: GADGETS };
    const c = await connect(await vault({ dot, settings: { ontologyScope: "vault" } }));
    const r = await c.call(TOOL_NAMES[5], { report: "graph" });
    expect((r.structuredContent as { graph: { ontology_scope: unknown[] } }).graph.ontology_scope).toEqual([
      { bundle: "", scope: "vault", scope_source: "device", loaded: [{ id: "widgets", version: "1.0.0", source: "bundle", reasons: ["bundle-file", "declared"] }], left_out: 1, left_out_ids: ["gadgets"], missing: ["mif-base"] },
    ]);
    expect(text(r)).toContain('Ontology scope "vault": only the ontologies the vault uses are loaded.');
    expect(text(r)).toMatch(/1 cached ontolog(y|ies) (was|were) left out \(gadgets\)/);
    expect(text(r)).toContain("The scope is set on this device.");
    await c.close();
  });
});
