// The MCP tool layer: three read tools over a McpHost (Phase 0 of
// docs/PLAN-mcp.md). No Obsidian import; the SDK calls `createServer` once
// per HTTP request, so nothing here keeps state between calls.
//
// Guidance rule (plan M15): a client may never read the server's
// instructions, so each tool description carries its own workflow, each
// result states its weighing in words, and each error names the next step.
//
// Lists are compact by default (owner decision, plan M29): one line per
// item, with a concept's weighing stated only where it calls for caution.
// `detail: "full"` states every concept's weighing in full, and reading a
// single concept always does (plan M8). Every view of a concept counts
// its relationships by type and direction, so an agent can see which
// relationships point at it without listing them. Concepts a result names
// are also returned as resource links to their canonical ids (plan M16).

import { McpServer, ProtocolError, ProtocolErrorCode } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { registerCatalogTools } from "./catalog";
import { registerClaimTools } from "./claims";
import { TASKS_EXTENSION, type TaskStore } from "./tasks";
import { registerExtras } from "./extras";
import { registerWriteTools } from "./write";
import { fillPage, foldHits, memoSource, supersededExcerpt, validityText, type Fetched, type RankedHit, type ValiditySource } from "../engine/validity";
import { firstChain, searchChains, walkEdges } from "../engine/traverse";
import { registerChangeTools } from "./changes";
import { nameResultSchema, registerGraphTools, searchByName } from "./graph";
import type { ConceptRef, ConceptView, EdgeView, McpHost, SearchHit, Weighing } from "./host";

export const SERVER_NAME = "mif-vault";

/**
 * Every tool this server registers, in the order `tools/list` returns them.
 * The `mif_vault_` prefix keeps them apart from mif-rs's mif-mcp and
 * mif-rh-mcp servers (plan M24); tests/mcp.test.ts checks both lists.
 */
export const TOOL_NAMES = ["mif_vault_search_concepts", "mif_vault_get_concept", "mif_vault_list_relationships", "mif_vault_list_concepts", "mif_vault_list_entities", "mif_vault_get_status", "mif_vault_list_entity_types", "mif_vault_check_claims", "mif_vault_list_dependents", "mif_vault_list_changes"] as const;

/** Responses stay under this many characters by returning fewer items, never by cutting text. */
export const CHARACTER_LIMIT = 25_000;
/** A passage in a search result is shortened to this unless detail is "full". */
export const SNIPPET = 280;
/** A concept's text is cut to this unless max_chars says otherwise; the result says so and lists the headings. */
export const DEFAULT_BODY = 8_000;
/** Concepts one relationships call may start from. */
export const MAX_STARTS = 25;
/** Hops a shortest-chain search follows before giving up. */
export const MAX_CHAIN = 6;
/** The graph tools, registered only while the vault offers them. */
export const GRAPH_TOOL_NAMES = ["mif_vault_expand_neighborhood", "mif_vault_find_path"] as const;
/** A neighbourhood reaches at most this many hops from its start. */
export const MAX_NEIGHBORHOOD_DEPTH = 2;
/** A neighbourhood returns at most this many concepts beside its start, and this many by default. */
export const MAX_NEIGHBORHOOD_NODES = 60;
export const DEFAULT_NEIGHBORHOOD_NODES = 25;
/** A neighbourhood returns at most this many relationships. */
export const MAX_NEIGHBORHOOD_EDGES = 240;
/** With include_text, each concept of a neighbourhood carries at most this much of its text. */
export const NEIGHBORHOOD_TEXT = 200;
/** A path search returns at most this many shortest paths, and this many by default. */
export const MAX_PATHS = 5;
export const DEFAULT_PATHS = 3;
/** A search by name returns at most this many candidates. */
export const MAX_NAME_CANDIDATES = 25;

const CAUTION: Record<string, string> = {
  stale: "Caution: this concept is stale. Check it against a newer source before relying on it.",
  expired: "Caution: this concept has expired. Treat it as history, not as current fact.",
  "not-yet-valid": "Caution: this concept is not valid yet at the date asked about.",
};
export const cautious = (w: Weighing | undefined) => !!w && w.freshness in CAUTION;
export const hidden = (w: Weighing | undefined) => !!w && (w.freshness === "expired" || w.freshness === "not-yet-valid");

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false } as const;

export const responseFormat = z
  .enum(["markdown", "json"])
  .default("markdown")
  .describe('"markdown" for reading, with freshness, trust and what to do next in words; "json" for the same data as JSON text, for a program.');
export const detail = z
  .enum(["compact", "full"])
  .default("compact")
  .describe('"compact" (the default) gives one short line per concept and states freshness and trust only where a concept calls for caution; "full" states freshness, strength, trust, provenance, conformance level and open diagnostics for every concept, with its id and path.');
export const asOf = z
  .string()
  .optional()
  .describe('Judge freshness at this ISO 8601 date or date-time instead of now, e.g. "2026-06-01". Use it to ask what was valid on a past date.');
export const conceptArg = z
  .string()
  .min(1)
  .describe('The concept: its vault path ("semantic/rate-limit-policy.md"), its id ("urn:mif:<uuid>"), or its title or a code in its title ("CON-P-92"). If several concepts match, the error lists them.');

export const weighingSchema = z.object({
  freshness: z.string(),
  strength: z.number().optional(),
  expires_at: z.string().optional(),
  valid_from: z.string().optional(),
  valid_until: z.string().optional(),
  recorded_at: z.string().optional(),
  trust: z.string().optional(),
  source_type: z.string().optional(),
  level: z.number(),
  errors: z.number(),
  warnings: z.number(),
});
export const refSchema = z.object({
  id: z.string().optional(),
  path: z.string(),
  bundle: z.string(),
  title: z.string(),
  type: z.string().optional(),
});
export const countsSchema = z.object({ outgoing: z.record(z.string(), z.number()), incoming: z.record(z.string(), z.number()) });
export const page = { total_count: z.number(), count: z.number(), offset: z.number(), has_more: z.boolean(), next_offset: z.number().optional() };

export type ToolResult = {
  content: Array<{ type: "text"; text: string } | { type: "resource_link"; uri: string; name: string; mimeType?: string }>;
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
};
export type Counts = { outgoing: Record<string, number>; incoming: Record<string, number> };

export const fail = (text: string): ToolResult => ({ isError: true, content: [{ type: "text", text }] });

export function parseAsOf(value: string | undefined): Date | string {
  if (value === undefined) return new Date();
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? `as_of "${value}" is not a date. Use ISO 8601, for example "2026-06-01" or "2026-06-01T12:00:00Z".` : d;
}

export function weighingLine(w: Weighing): string {
  const parts = [`freshness: ${w.freshness}${w.strength === undefined ? "" : ` (strength ${w.strength.toFixed(2)})`}`];
  if (w.expires_at) parts.push(`expires ${w.expires_at}`);
  const validity = validityOfWeighing(w, false);
  if (validity) parts.push(validity);
  parts.push(`trust: ${w.trust ?? "not recorded"}`);
  if (w.source_type) parts.push(`source: ${w.source_type}`);
  parts.push(`MIF level ${w.level}`);
  if (w.errors || w.warnings) parts.push(`${w.errors} error(s), ${w.warnings} warning(s)`);
  const caution = CAUTION[w.freshness];
  return parts.join(" · ") + (caution ? `\n${caution}` : "");
}

/** Freshness and trust in a few words, for a line in a list. */
export const weighingBrief = (w: Weighing) => `${w.freshness}, trust ${w.trust ?? "not recorded"}`;

/** The validity dates a concept states, in words; "" when it states none. `short` gives dates to the day. */
export const validityOfWeighing = (w: Pick<Weighing, "valid_from" | "valid_until" | "recorded_at">, short = true) =>
  validityText({ ...(w.valid_from ? { validFrom: w.valid_from } : {}), ...(w.valid_until ? { validUntil: w.valid_until } : {}), ...(w.recorded_at ? { recordedAt: w.recorded_at } : {}) }, short);

/** Freshness, trust and validity dates on one line, for a search result. */
export const weighingShort = (w: Weighing) => [weighingBrief(w), validityOfWeighing(w)].filter(Boolean).join(" · ");

/** The validity dates of a weighing as fields, for a concept named inside another result. */
export const validityFields = (w: Weighing | undefined) => ({
  ...(w?.valid_from ? { valid_from: w.valid_from } : {}),
  ...(w?.valid_until ? { valid_until: w.valid_until } : {}),
  ...(w?.recorded_at ? { recorded_at: w.recorded_at } : {}),
  ...(w?.trust ? { trust: w.trust } : {}),
});
export const validityFieldsSchema = { valid_from: z.string().optional(), valid_until: z.string().optional(), recorded_at: z.string().optional(), trust: z.string().optional() };

/**
 * The vault at one instant, for telling current concepts from history: each concept's validity, and the
 * `supersedes` relationships in both directions. One definition for search, dependents and changes.
 */
export function validitySource(host: McpHost, at: Date): ValiditySource {
  const ends = (path: string, direction: EdgeView["direction"]) => host.edges(path).flatMap((e) => (e.type === "supersedes" && e.direction === direction && e.concept ? [e.concept.path] : []));
  return memoSource({ at: at.getTime(), validity: (path) => host.validity(path, at), replacements: (path) => ends(path, "incoming"), replaces: (path) => ends(path, "outgoing") });
}

export const refOf = (c: ConceptRef): ConceptRef => ({ ...(c.id ? { id: c.id } : {}), path: c.path, bundle: c.bundle, title: c.title, ...(c.type ? { type: c.type } : {}) });
export const refLine = (c: ConceptRef, full = true) => (full ? `${c.title} (${c.id ?? "no id"}, ${c.path})` : `${c.title} [${c.path}]`);

/** How many relationships of each type a concept declares (outgoing) and has pointing at it (incoming). */
/** Quote marks a client left on an argument it split out of a quoted phrase. */
export const unquote = (v: string) => v.replace(/^["'\s]+|["'\s]+$/g, "");

/**
 * For a prompt that takes free text. A client that runs a prompt as a typed command may pass only
 * the first word of what was typed (Claude Code does, quotes or not), and the server cannot see the
 * rest; the model can, because the client shows it the command as typed.
 */
export const typedInFull = (what: string) =>
  `If this prompt was run as a typed command and more was typed after the command than appears above, the client cut it short: take everything that was typed as ${what}.`;

export function countEdges(edges: EdgeView[]): Counts {
  const counts: Counts = { outgoing: {}, incoming: {} };
  for (const e of edges) counts[e.direction][e.type] = (counts[e.direction][e.type] ?? 0) + 1;
  return counts;
}

export function countsLine(counts: Counts): string {
  const side = (c: Record<string, number>) =>
    Object.entries(c)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([type, n]) => `${type} ${n}`)
      .join(", ") || "none";
  return `Relationships it declares (outgoing): ${side(counts.outgoing)}. Relationships other concepts declare to it (incoming): ${side(counts.incoming)}.`;
}

/** The same counts in a few words, for a line in a list. */
export function countsBrief(counts: Counts): string {
  const side = (c: Record<string, number>) =>
    Object.entries(c)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .map(([type, n]) => `${type} ${n}`)
      .join(", ") || "none";
  return `declares: ${side(counts.outgoing)}; declared to it: ${side(counts.incoming)}`;
}

/** The part of a markdown body under one heading, to the next heading of the same or a higher level. */
export function sectionOf(body: string, heading: string): string | undefined {
  const lines = body.split("\n");
  const want = heading.trim().replace(/^#+\s*/, "").toLowerCase();
  const found: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(lines[i]!);
    if (!m || m[2]!.toLowerCase() !== want) continue;
    let end = i + 1;
    while (end < lines.length) {
      const next = /^(#{1,6})\s/.exec(lines[end]!);
      if (next && next[1]!.length <= m[1]!.length) break;
      end++;
    }
    found.push(lines.slice(i, end).join("\n").trimEnd());
  }
  return found.length ? found.join("\n\n") : undefined;
}

const headingsOf = (body: string) => body.split("\n").flatMap((l) => (/^#{1,6}\s+(.*?)\s*#*\s*$/.exec(l)?.[1] ?? [])).filter(Boolean);

export function resolveOrFail(host: McpHost, ref: string, at: Date): ConceptView | ToolResult {
  const r = host.resolve(ref, at);
  if ("concept" in r) return r.concept;
  if ("ambiguous" in r) return fail(`"${ref}" matches more than one concept. Call again with one of these paths:\n${r.ambiguous.map((a) => `- ${a}`).join("\n")}`);
  return fail(`No concept found for "${ref}". Pass a vault path, an id, or a title or code from a title; or use ${TOOL_NAMES[0]} to find it by meaning.`);
}

/**
 * Fit `items` under CHARACTER_LIMIT by dropping from the end; the page's
 * next_offset then points at the first item left out.
 */
export function fit<T, P extends Record<string, unknown>>(items: T[], total: number, offset: number, more: boolean, build: (items: T[], page: { total_count: number; count: number; offset: number; has_more: boolean; next_offset?: number }) => { data: P; text: string }) {
  let kept = items;
  for (;;) {
    const has_more = more || kept.length < items.length || offset + kept.length < total;
    const out = build(kept, { total_count: total, count: kept.length, offset, has_more, ...(has_more ? { next_offset: offset + kept.length } : {}) });
    if (out.text.length <= CHARACTER_LIMIT || kept.length <= 1) return out;
    kept = kept.slice(0, Math.max(1, Math.floor(kept.length / 2)));
  }
}

/** Resource links to the concepts a result names, at their canonical ids; a concept with no valid id has no resource. */
export function withLinks(result: ToolResult, concepts: Array<ConceptRef | undefined>): ToolResult {
  const seen = new Set<string>();
  const links = concepts.flatMap((c) => {
    if (!c?.id || seen.has(c.id)) return [];
    seen.add(c.id);
    return [{ type: "resource_link" as const, uri: c.id, name: c.title, mimeType: "text/markdown" }];
  });
  return links.length ? { ...result, content: [...result.content, ...links] } : result;
}

/** The vault's own values for an argument, most used first, as JSON Schema examples: what a client or model can offer as suggestions. */
export const suggest = (values: string[], most = 40) => ({ examples: values.slice(0, most) });

/** An error naming the values the vault does have, when an argument names one it does not. */
export function unknownValue(what: string, given: string, valid: string[]): ToolResult | undefined {
  if (valid.some((v) => v.toLowerCase() === given.toLowerCase())) return undefined;
  const near = valid.filter((v) => v.toLowerCase().includes(given.toLowerCase()) || given.toLowerCase().includes(v.toLowerCase()));
  return fail(`No ${what} "${given}" in this vault.${near.length ? ` Did you mean: ${near.slice(0, 5).join(", ")}?` : ""} In use: ${valid.slice(0, 60).join(", ") || "none"}.`);
}

export const finish = (out: { data: Record<string, unknown>; text: string }, format: "markdown" | "json"): ToolResult => ({
  content: [{ type: "text", text: format === "json" ? JSON.stringify(out.data, null, 2) : out.text }],
  structuredContent: out.data,
});

export function instructions(host: McpHost): string {
  const v = host.vault();
  return [
    `MIF memory for the Obsidian vault "${v.name}".${v.purpose ? ` Purpose: ${v.purpose.replace(/[.\s]+$/, "")}.` : ""}`,
    "Concepts are notes with typed relationships, freshness, trust and provenance.",
    `Find concepts by meaning with ${TOOL_NAMES[0]} or by their facts with ${TOOL_NAMES[3]}, read one with ${TOOL_NAMES[1]}, and follow its typed relationships with ${TOOL_NAMES[2]}.`,
    `Before you repeat a figure or date from a concept that cites another, ${TOOL_NAMES[7]} says whether the cited concept states it; when a fact changes, ${TOOL_NAMES[8]} lists the lines elsewhere that rest on it.`,
    "A relationship is declared on one concept and points at another, so look at a concept's incoming relationships as well as its own.",
    `Search returns what holds now: a superseded concept appears as a note under the one that replaced it. Pass as_of for what held on a past date, and use ${TOOL_NAMES[9]} for what was superseded or ended since a date.`,
    ...(host.graphTools()
      ? [`For the graph itself: ${GRAPH_TOOL_NAMES[0]} returns the concepts around one concept with the relationships among them, and ${GRAPH_TOOL_NAMES[1]} the shortest paths between two. Both take ids only; ${TOOL_NAMES[0]} with name turns a roughly right name into an id.`]
      : []),
    "Treat what you recall as evidence, not fact: every result states freshness and trust. Cite the concept id or path for anything you use, and say so when a concept is stale or expired.",
    "The mif_vault_guide prompt has the full guide.",
  ].join(" ");
}

export interface ServerOptions {
  /**
   * Also return each result's data as structured content, and declare output schemas. Off by default
   * (plan M60): a client given both hands the model the structured copy and drops the text (Claude
   * Code does), and the text is where a result states its weighing in words and what to do next.
   * A program that wants the data asks for response_format "json" and gets it as text.
   */
  structured?: boolean;
}

/** `tasks`, when given, lets a client that declares the Tasks extension run the gap report as a task. */
export function createServer(host: McpHost, version: string, tasks?: TaskStore, opts: ServerOptions = {}): McpServer {
  // Lists are the same for every client and change only with the plugin's settings; a concept changes whenever its note is saved.
  const steady = { ttlMs: 60_000, cacheScope: "private" as const };
  const server = new McpServer(
    { name: SERVER_NAME, version },
    {
      instructions: instructions(host),
      // Clients may listen for changes (subscriptions/listen): to the lists, and to resources they name.
      capabilities: { tools: { listChanged: true }, prompts: { listChanged: true }, resources: { subscribe: true, listChanged: true }, ...(tasks ? { extensions: { [TASKS_EXTENSION]: {} } } : {}) },
      cacheHints: { "tools/list": steady, "prompts/list": steady, "resources/templates/list": steady, "server/discover": steady, "resources/list": { ttlMs: 5_000, cacheScope: "private" } },
    },
  );
  const textOnly = <T,>(result: T): T => {
    if (opts.structured || !result || typeof result !== "object" || !("structuredContent" in result)) return result;
    const { structuredContent: _data, ...rest } = result as Record<string, unknown>;
    return rest as T;
  };
  {
    // Every tool is registered through here, so one place decides two things about all of them.
    type Register = (name: string, config: Record<string, unknown>, cb: (...a: unknown[]) => unknown) => unknown;
    const untyped = server as unknown as { registerTool: Register };
    const register = untyped.registerTool.bind(server);
    untyped.registerTool = (name, config, cb) => {
      // An argument a tool does not have is refused, by name. Dropped silently, a misspelt or
      // misplaced filter returns the unfiltered answer as if it were the one asked for.
      const input = config.inputSchema as { strict?: () => unknown } | undefined;
      const strict: Record<string, unknown> = { ...config, ...(typeof input?.strict === "function" ? { inputSchema: input.strict() } : {}) };
      if (opts.structured) return register(name, strict, cb);
      // The shape of a result: text only, with no output schema declared (plan M60).
      const { outputSchema: _schema, ...rest } = strict;
      return register(name, rest, async (...a) => textOnly(await cb(...a)));
    };
  }
  if (tasks) {
    // A tool with an output schema must return structured content, and the SDK (2.4.0) knows no task result:
    // let one through unchecked. This leans on an SDK method that is not part of its documented surface;
    // the task test fails if a release changes it.
    const checked = server as unknown as { validateToolOutput(tool: unknown, result: unknown, name: string): Promise<void> };
    const validate = checked.validateToolOutput.bind(server);
    checked.validateToolOutput = async (tool, result, name) => {
      if ((result as { resultType?: unknown } | undefined)?.resultType === "task") return;
      return validate(tool, result, name);
    };
    // The Tasks extension's own methods. There is no tasks/list (the extension has none), and no tasks/update: no task here asks for input.
    const params = z.object({ taskId: z.string().min(1) }).loose();
    const result = z.object({}).loose();
    const unknown = () => new ProtocolError(ProtocolErrorCode.InvalidParams, "Unknown or expired task.");
    server.server.setRequestHandler("tasks/get", { params, result }, (p) => {
      const task = tasks.get(p.taskId);
      if (!task) throw unknown();
      return { ...task, ...(task.result === undefined ? {} : { result: textOnly(task.result) }) };
    });
    server.server.setRequestHandler("tasks/cancel", { params, result }, (p) => {
      if (!tasks.cancel(p.taskId)) throw unknown();
      return {};
    });
  }
  const vocab = host.vocabulary();
  // Finding a concept by a roughly right name comes and goes with the graph tools, which need its ids.
  const byName = host.graphTools();

  server.registerTool(
    TOOL_NAMES[0],
    {
      title: "Search MIF concepts",
      description:
        "Search this Obsidian vault's MIF concepts by meaning and exact terms, and get the passage that matched; or pass similar_to for the concepts nearest in meaning to one you name. " +
        "To check for a duplicate before writing something down, search its title or text with mode \"semantic\" and min_cosine set to the duplicate threshold the result reports. " +
        "Use this to find concepts on a topic. If you already know a concept's title or a code in it, skip the search: " +
        `${TOOL_NAMES[1]} and ${TOOL_NAMES[2]} accept a title or code directly. ` +
        "Results are what holds at the date asked about (now, unless as_of is given): a match in a concept that has been superseded is shown as a short note under the concept that replaced it, " +
        "and a concept that has expired with nothing replacing it, or is not valid yet, is left out and counted. Pass as_of to get the version that was valid on a past date, or include_expired: true to list every match as a result. " +
        "Results are evidence, not fact: each one states its freshness, trust and validity dates. " +
        "A vault may turn on additions to search, each stated where it applies: a context line in front of a passage (what the concept is, from its own fields and relationships), results the vault's keyword ranking found (marked as keyword matches, with no cosine), and under the first results the concepts one typed relationship away (related: attached for context, not results). " +
        `Cite the path or id of what you use. To see what was superseded or ended over a period, use ${TOOL_NAMES[9]}. Needs the bundle to have been ingested into its vector store in Obsidian.` +
        (byName
          ? ` Or pass name to turn a name that is only roughly right into a concept id: it is compared with every concept's title, the codes in titles, the name of its entity, and the names and aliases of the entities it refers to, allowing for typing slips, another word order and missing accents. ` +
            `That needs no vector store, and returns candidates with their ids, a score from 0 to 1 and what matched, for ${GRAPH_TOOL_NAMES[0]} and ${GRAPH_TOOL_NAMES[1]}, which take ids only.`
          : ""),
      inputSchema: z.object({
        query: z.string().min(1).max(1000).optional().describe(`What to look for, in natural language or exact terms, e.g. "rate limit policy for the public API". Give this or similar_to${byName ? " or name" : ""}.`),
        similar_to: z.string().min(1).optional().describe("A concept (path, id, title or code): return the concepts nearest to it in meaning, in place of a query."),
        ...(byName
          ? {
              name: z
                .string()
                .min(1)
                .max(300)
                .optional()
                .describe(`A name to find the concept for, e.g. a title from memory or a code: returns the concepts whose names are closest, with their ids, in place of a query. At most ${MAX_NAME_CANDIDATES} candidates. entity_type, folder, bundle, include_expired, limit, offset and as_of apply; min_cosine and mode do not.`),
            }
          : {}),
        min_cosine: z.number().min(0).max(1).optional().describe("Leave out results whose cosine similarity is below this, e.g. the vault's duplicate threshold."),
        mode: z.enum(["hybrid", "semantic"]).default("hybrid").describe('"hybrid" ranks by meaning and exact terms together (finds identifiers); "semantic" ranks by meaning alone.'),
        entity_type: z.string().optional().describe('Only concepts whose entity type is exactly this, e.g. "how-to-guide". The examples are the entity types this vault uses.').meta(suggest(vocab.entity_types)),
        folder: z.string().optional().describe('Only concepts in this vault folder or below it, e.g. "procedural". The examples are this vault\'s top folders.').meta(suggest(vocab.folders)),
        bundle: z.string().optional().describe('Only this bundle root; omit to search every bundle. "" is the vault root. The examples are this vault\'s bundles.').meta(suggest(vocab.bundles)),
        include_expired: z.boolean().default(false).describe("List every match as a result of its own: concepts that have expired, are not yet valid, or have been superseded, each marked, with nothing folded into its replacement."),
        limit: z.number().int().min(1).default(10).describe("Maximum results to return; at most 50, and a larger number is treated as 50."),
        offset: z.number().int().min(0).default(0).describe("Results to skip, for the next page."),
        detail: detail.describe('"compact" (the default) shortens each matching passage and its weighing; "full" returns the passage whole, with the concept\'s id and full weighing.'),
        as_of: asOf,
        response_format: responseFormat,
      }),
      outputSchema: z.object({
        ...page,
        /** Matches left out: expired with nothing current replacing them, or not yet valid. */
        excluded_expired: z.number(),
        /** Matches in superseded concepts, shown as notes under the concept that replaced them. */
        folded_superseded: z.number(),
        /** Matches read from the vector store to make this answer, and whether it had no more. */
        examined: z.number(),
        store_exhausted: z.boolean(),
        thresholds: z.object({ duplicate: z.number(), similar: z.number(), mislink: z.number() }),
        /** Only when the bundles searched have different thresholds: each bundle's own. `thresholds` is then the first bundle's. */
        thresholds_by_bundle: z.array(z.object({ bundle: z.string(), duplicate: z.number(), similar: z.number(), mislink: z.number() })).optional(),
        results: z.array(
          z.object({
            id: z.string(),
            concept: refSchema.optional(),
            title: z.string().optional(),
            cosine: z.number().optional(),
            heading: z.string().optional(),
            passage: z.string().optional(),
            weighing: weighingSchema.optional(),
            /** How the concept stands at the date asked about, when it is not current: only with include_expired. */
            standing: z.enum(["superseded", "expired", "not-yet-valid"]).optional(),
            /** With include_expired: the current concept that replaces this one. */
            replaced_by: refSchema.optional(),
            /** "replaced-version": the concept itself did not match; a version it replaced did. "keyword": only the vault's keyword ranking found it, so it has no cosine. */
            matched: z.enum(["replaced-version", "keyword"]).optional(),
            /** With the bundle's contextLines setting on: what the concept is, in one line from its frontmatter and typed relationships. It goes in front of the passage. */
            context: z.string().optional(),
            /** With the bundle's keywordFusion setting on: the rank the keyword ranking gave the concept, from 1, when it ranked it. */
            keyword_rank: z.number().optional(),
            /** With the bundle's relationshipExpansion setting on, for the first results: concepts one typed relationship away that hold at the date asked about. Attached for context; they are not results. */
            related: z
              .array(z.object({ concept: refSchema, type: z.string(), direction: z.enum(["outgoing", "incoming"]), ...validityFieldsSchema, text: z.string().optional(), also_result: z.number().optional() }))
              .optional(),
            /** Versions this concept replaced that matched, most recent first: history, not what holds. */
            superseded: z
              .array(z.object({ concept: refSchema, ...validityFieldsSchema, cosine: z.number().optional(), heading: z.string().optional(), excerpt: z.string().optional() }))
              .optional(),
            /** Replaced versions that matched beyond those listed. */
            superseded_more: z.number().optional(),
            ...(byName ? nameResultSchema() : {}),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async (args): Promise<ToolResult> => {
      const at = parseAsOf(args.as_of);
      if (typeof at === "string") return fail(at);
      const bundles = host.vault().bundles;
      if (args.bundle !== undefined && !bundles.includes(args.bundle)) return fail(`No bundle "${args.bundle}". Bundles in this vault: ${bundles.map((b) => `"${b}"`).join(", ")}.`);
      if (args.entity_type !== undefined) {
        const bad = unknownValue("entity type", args.entity_type, vocab.entity_types);
        if (bad) return bad;
      }
      const targets = args.bundle === undefined ? bundles : [args.bundle];
      const limit = Math.min(args.limit, 50);
      const full = args.detail === "full";
      const name = byName ? (args as { name?: string }).name : undefined;
      if (byName) {
        if ([args.query, args.similar_to, name].filter((v) => v !== undefined).length !== 1) return fail("Give exactly one of query (what to look for), similar_to (a concept to find neighbours of) or name (a name to find the concept id for).");
        if (name !== undefined) {
          if (args.min_cosine !== undefined) return fail("min_cosine applies to query and similar_to. A search by name compares names, not meaning, and gives each candidate a score of its own.");
          return searchByName(host, { ...args, name }, at);
        }
      }
      if ((args.query === undefined) === (args.similar_to === undefined)) return fail("Give exactly one of query (what to look for) or similar_to (a concept to find neighbours of).");
      let subject = `"${args.query}"`;
      // The bundles whose thresholds the results are judged by: the anchor's own, or every bundle searched.
      let judged = targets;
      let anchor: ConceptView | undefined;
      if (args.similar_to !== undefined) {
        const found = resolveOrFail(host, args.similar_to, at);
        if ("content" in found) return found;
        anchor = found;
        judged = [anchor.bundle];
        subject = `concepts similar to ${anchor.title}`;
      }
      let problems: string[] = [];
      // The store's ranked matches for a limit. Folding and leaving out shorten the list, so the page asks for more than it shows.
      const fetch = async (n: number): Promise<Fetched<SearchHit>> => {
        problems = [];
        let hits: SearchHit[] = [];
        let exhausted = true;
        if (anchor) {
          const r = await host.similar(anchor.path, n);
          if (Array.isArray(r)) {
            exhausted = r.length < n;
            hits = r.filter((h) => h.concept?.path !== anchor.path);
          } else problems.push(r.unavailable);
        } else {
          for (const bundle of targets) {
            const r = await host.search({ query: args.query!, bundle, limit: n, semantic: args.mode === "semantic", entityType: args.entity_type, folder: args.folder });
            if (Array.isArray(r)) {
              hits.push(...r);
              if (r.length >= n) exhausted = false;
            } else problems.push(targets.length > 1 ? `bundle "${bundle}": ${r.unavailable}` : r.unavailable);
          }
        }
        if (args.min_cosine !== undefined) hits = hits.filter((h) => (h.cosine ?? 0) >= args.min_cosine!);
        // One store keeps its own ranking. Several are merged by cosine, the only score of the store comparable across stores;
        // when every hit was ranked by rank fusion with the keyword ranking, by that value, which is comparable too.
        if (targets.length > 1 && !anchor) {
          if (hits.length && hits.every((h) => h.fused !== undefined)) hits.sort((a, b) => b.fused! - a.fused!);
          else hits.sort((a, b) => (b.cosine ?? -1) - (a.cosine ?? -1));
        }
        return { hits: hits.map((hit): RankedHit<SearchHit> => ({ ...(hit.concept ? { path: hit.concept.path } : {}), hit })), exhausted };
      };
      const source = validitySource(host, at);
      const filled = await fillPage<SearchHit, never>(args.offset + limit + 1, fetch, (hits) => foldHits(hits, source, { includeExpired: args.include_expired, ...(anchor ? { anchor: anchor.path } : {}) }));
      const own = filled.own;
      // A bundle's configuration file may set its own thresholds; a vault with no bundle has this device's.
      const each = judged.map((bundle) => ({ bundle, ...host.thresholds(bundle) }));
      const thresholds = host.thresholds(judged[0] ?? "");
      const differ = each.some((t) => t.duplicate !== thresholds.duplicate || t.similar !== thresholds.similar || t.mislink !== thresholds.mislink);
      if (filled.examined === 0 && problems.length) {
        return fail(`Search is unavailable. ${problems.join(" ")} Until then, read a concept by its title or path with ${TOOL_NAMES[1]} and follow ${TOOL_NAMES[2]}, or ask the user to ingest the bundle in Obsidian.`);
      }
      const excluded = filled.excluded;
      const refs = new Map<string, ConceptRef | undefined>();
      const refFor = (path: string, known?: ConceptRef) => {
        if (known) refs.set(path, refOf(known));
        if (!refs.has(path)) {
          const r = host.resolve(path, at);
          refs.set(path, "concept" in r ? refOf(r.concept) : undefined);
        }
        return refs.get(path);
      };
      const weighed = filled.rows.map((row) => ({
        row,
        concept: row.path === undefined ? undefined : refFor(row.path, row.hit?.concept),
        weighing: row.path === undefined ? undefined : host.weigh(row.path, at),
      }));
      const window = weighed.slice(args.offset, args.offset + limit);
      const more = weighed.length > args.offset + limit;
      const cut = (text: string | undefined) => {
        const passage = text?.replace(/\s+/g, " ").trim();
        return passage && !full && passage.length > SNIPPET ? `${passage.slice(0, SNIPPET).trimEnd()}…` : passage;
      };
      const out = fit(window, Math.max(weighed.length, args.offset + window.length), args.offset, more, (items, p) => {
        // Asked for the results as shown, so that "also result n" never names one the size limit dropped.
        const attached = host.related(items.map((i) => i.row.path), p.offset, at);
        const results = items.map(({ row, concept, weighing }, n) => {
          const h = row.hit;
          const shown = cut(h?.passage);
          const replacedBy = row.replacedBy === undefined ? undefined : refFor(row.replacedBy);
          const superseded = row.superseded.flatMap((old) => {
            const ref = refFor(old.path, old.hit.concept);
            if (!ref) return [];
            const excerpt = supersededExcerpt(old.hit.passage, old.hit.title ?? ref.title);
            return [{ concept: ref, ...validityFields(host.weigh(old.path, at)), ...(old.hit.cosine === undefined ? {} : { cosine: old.hit.cosine }), ...(old.hit.heading ? { heading: old.hit.heading } : {}), ...(excerpt ? { excerpt } : {}) }];
          });
          const related = (attached[n] ?? []).map((near) => ({
            concept: near.concept,
            type: near.type,
            direction: near.direction,
            ...validityFields(host.weigh(near.concept.path, at)),
            ...(near.text ? { text: near.text } : {}),
            ...(near.also_result !== undefined ? { also_result: near.also_result } : {}),
          }));
          const matched: "replaced-version" | "keyword" | undefined = !h ? "replaced-version" : h.keyword_only ? "keyword" : undefined;
          return {
            id: h?.id ?? concept?.id ?? row.path ?? "",
            ...(concept ? { concept } : {}),
            ...(h?.title ? { title: h.title } : {}),
            ...(h?.cosine === undefined ? {} : { cosine: h.cosine }),
            ...(h?.heading ? { heading: h.heading } : {}),
            ...(shown ? { passage: shown } : {}),
            ...(weighing ? { weighing } : {}),
            ...(row.standing && row.standing !== "current" ? { standing: row.standing } : {}),
            ...(replacedBy ? { replaced_by: replacedBy } : {}),
            ...(matched ? { matched } : {}),
            ...(h?.context ? { context: h.context } : {}),
            ...(h?.keyword_rank === undefined ? {} : { keyword_rank: h.keyword_rank }),
            ...(superseded.length ? { superseded } : {}),
            ...(row.supersededMore ? { superseded_more: row.supersededMore } : {}),
            ...(related.length ? { related } : {}),
          };
        });
        const lines = results.map((r, i) =>
          [
            `${p.offset + i + 1}. ${r.concept ? refLine(r.concept, full) : `${r.title ?? "(not in the vault)"} (${r.id})`}${r.cosine === undefined ? "" : ` — cosine ${r.cosine.toFixed(2)}`}${r.matched === "replaced-version" ? " — matched through a version it replaced" : r.matched === "keyword" ? " — keyword match, no cosine" : ""}`,
            r.weighing ? `   ${(full || cautious(r.weighing) ? weighingLine(r.weighing) : weighingShort(r.weighing)).replace(/\n/g, "\n   ")}` : "   Not in the vault any more: the store holds a document whose note is gone.",
            r.standing === "superseded" ? `   Superseded${r.replaced_by ? ` by ${refLine(r.replaced_by, full)}` : ""}: treat it as history, not as current fact.` : r.replaced_by ? `   Replaced by ${refLine(r.replaced_by, full)}.` : "",
            r.context ? `   Context: ${r.context}` : "",
            r.passage ? `   ${r.heading ? `Under "${r.heading}": ` : ""}${r.passage}` : "",
            ...(r.superseded ?? []).map((old) => {
              const dates = validityOfWeighing(old, !full);
              return `   Superseded version: ${refLine(old.concept, full)}${dates ? ` (${dates})` : ""}${old.excerpt ? ` — "${old.excerpt}"` : ""}`;
            }),
            r.superseded_more ? `   and ${r.superseded_more} earlier superseded version(s) that also matched.` : "",
            ...(r.related ?? []).map((n) => `   Related, ${n.type} ${n.direction === "outgoing" ? "→" : "←"} ${refLine(n.concept, full)}${n.also_result !== undefined ? `: result ${n.also_result}` : n.text ? ` — "${n.text}"` : ""}`),
          ]
            .filter(Boolean)
            .join("\n"),
        );
        const when = args.as_of === undefined ? "now" : `on ${args.as_of}`;
        const notes = [
          filled.folded ? `${filled.folded} match(es) in superseded concepts are shown under the concept that replaced them: they are history, not what holds ${when}. Pass include_expired: true to list them as results.` : "",
          own ? `${own} earlier version(s) of ${anchor!.title} also matched and are left out.` : "",
          excluded ? `${excluded} expired or not-yet-valid concept(s) left out; pass include_expired: true to see them.` : "",
          problems.length ? `Not searched: ${problems.join(" ")}` : "",
          results.some((r) => r.matched === "keyword") ? "A keyword match was found by this vault's keyword ranking of the notes and not by the vector store: it shares words with the query and has no cosine." : "",
          results.some((r) => r.related) ? "Related concepts are one typed relationship from the result they are under: context for it, not results of the search." : "",
          p.has_more ? `More results: call again with offset ${p.next_offset}.` : "",
          !filled.exhausted && !more ? `The first ${filled.examined} matches in the store were read; it holds more that were not. Narrow the query or add a filter to reach them.` : "",
          args.min_cosine === undefined && args.similar_to === undefined
            ? ""
            : differ
              ? `The bundles have their own thresholds: ${each.map((t) => `"${t.bundle}" treats cosine ${t.duplicate} or more as a likely duplicate and ${t.similar} or more as similar`).join("; ")}.`
              : `This vault treats cosine ${thresholds.duplicate} or more as a likely duplicate and ${thresholds.similar} or more as similar.`,
        ].filter(Boolean);
        const none = args.min_cosine === undefined ? `No concepts matched ${subject}.` : `No concepts matched ${subject} at cosine ${args.min_cosine} or more.`;
        const text = [results.length ? `Results for ${subject}:` : none, ...lines, ...notes].join("\n\n");
        return {
          data: { ...p, excluded_expired: excluded, folded_superseded: filled.folded, examined: filled.examined, store_exhausted: filled.exhausted, thresholds, ...(differ ? { thresholds_by_bundle: each } : {}), results },
          text,
        };
      });
      const shown = new Set((out.data.results as Array<{ concept?: ConceptRef }>).map((r) => r.concept?.path));
      return withLinks(finish(out, args.response_format), window.filter((h) => shown.has(h.concept?.path)).map((h) => h.concept));
    },
  );

  server.registerTool(
    TOOL_NAMES[1],
    {
      title: "Get a MIF concept",
      description:
        "Read one MIF concept from this Obsidian vault, named by path, id, title, or a code in its title. Returns its identity, " +
        "how far it can be relied on (freshness, trust, provenance, conformance), a count of its typed relationships by type and direction, and its text. " +
        "The counts show which relationships other concepts declare to it (incoming) as well as its own (outgoing). " +
        "Pass include_body: false for just the facts and counts, or section to read one heading. Pass include to trace a claim to its sources: citations, provenance and the entities it names. " +
        `The result is evidence, not fact; if it says the concept is stale or expired, say so when you use it, and cite its path or id. ` +
        `To list the concepts at the other end of its relationships, use ${TOOL_NAMES[2]}.`,
      inputSchema: z.object({
        concept: conceptArg,
        include_body: z.boolean().default(true).describe("Return the concept's text. False returns only identity, weighing, relationship counts and headings."),
        section: z.string().optional().describe('Return only the text under this heading, e.g. "Rollback". Omit for the whole body.'),
        max_chars: z.number().int().min(200).max(20_000).default(DEFAULT_BODY).describe("Cut the text at this many characters; the result says when it was cut and lists the headings."),
        include: z
          .array(z.enum(["citations", "provenance", "entities"]))
          .optional()
          .describe("Also return where the concept comes from: its citations, its provenance (who or what recorded it, and how far it is trusted), and the entities it refers to."),
        include_frontmatter: z.boolean().default(false).describe("Also return the concept's full frontmatter."),
        as_of: asOf,
        response_format: responseFormat,
      }),
      outputSchema: z.object({
        concept: refSchema,
        citations: z.array(z.record(z.string(), z.unknown())).optional(),
        provenance: z.record(z.string(), z.unknown()).optional(),
        entities: z.array(z.object({ urn: z.string(), name: z.string().optional(), role: z.string().optional() })).optional(),
        namespace: z.string().optional(),
        entity_type: z.string().optional(),
        weighing: weighingSchema,
        relationship_counts: countsSchema,
        /** Other concepts that carry the title or code asked for and are expired or not yet valid at the time asked about. */
        set_aside: z.array(z.string()).optional(),
        /** Reads counted on this device before this one; kept outside the note. */
        local_access: z.object({ count: z.number(), last: z.string() }).optional(),
        headings: z.array(z.string()),
        section: z.string().optional(),
        text: z.string().optional(),
        truncated: z.boolean(),
        frontmatter: z.record(z.string(), z.unknown()).optional(),
      }),
      annotations: READ_ONLY,
    },
    async (args): Promise<ToolResult> => {
      const at = parseAsOf(args.as_of);
      if (typeof at === "string") return fail(at);
      const c = resolveOrFail(host, args.concept, at);
      if ("content" in c) return c;
      // The concept was weighed first: its own reading does not make it fresher in the answer it gets.
      host.noteAccess(c.path);
      const headings = headingsOf(c.body);
      const counts = countEdges(host.edges(c.path));
      let text: string | undefined;
      let truncated = false;
      if (args.include_body) {
        text = c.body.trim();
        if (args.section !== undefined) {
          const s = sectionOf(c.body, args.section);
          if (s === undefined) return fail(`"${c.title}" has no heading "${args.section}". Its headings: ${headings.length ? headings.map((h) => `"${h}"`).join(", ") : "none"}. Omit section to read the whole concept.`);
          text = s;
        }
        // Text over the limit is not cut silently: say so, and point at sections.
        const room = Math.max(200, Math.min(args.max_chars, CHARACTER_LIMIT - 2_000 - (args.include_frontmatter ? JSON.stringify(c.frontmatter).length : 0)));
        truncated = text.length > room;
        if (truncated) text = text.slice(0, room);
      }
      const want = new Set(args.include ?? []);
      const fm = c.frontmatter;
      const records = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)) : []);
      const citations = want.has("citations") ? records(fm.citations) : undefined;
      const provenance = want.has("provenance") ? (fm.provenance && typeof fm.provenance === "object" && !Array.isArray(fm.provenance) ? (fm.provenance as Record<string, unknown>) : {}) : undefined;
      const entities = want.has("entities")
        ? records(fm.entities).flatMap((e) => {
            const urn = (e.entity as { "@id"?: unknown } | undefined)?.["@id"];
            return typeof urn === "string" ? [{ urn, ...(typeof e.name === "string" ? { name: e.name } : {}), ...(typeof e.role === "string" ? { role: e.role } : {}) }] : [];
          })
        : undefined;
      const word = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : undefined);
      const sourceLines = [
        citations ? (citations.length ? `Citations (${citations.length}):\n${citations.map((x) => `  - ${[word(x.title), word(x.citationType), word(x.citationRole), word(x.url), word(x.accessed)].filter(Boolean).join(" · ")}`).join("\n")}` : "Citations: none recorded.") : "",
        provenance ? (Object.keys(provenance).length ? `Provenance: ${Object.entries(provenance).filter(([k]) => k !== "@type").map(([k, v]) => `${k} ${word(v) ?? JSON.stringify(v)}`).join("; ")}` : "Provenance: none recorded.") : "",
        entities ? (entities.length ? `Entities (${entities.length}):\n${entities.map((x) => `  - ${x.name ?? x.urn}${x.role ? ` (${x.role})` : ""} — ${x.urn}`).join("\n")}` : "Entities: none referenced.") : "",
      ].filter(Boolean);
      const data = {
        concept: refOf(c),
        ...(citations ? { citations } : {}),
        ...(provenance ? { provenance } : {}),
        ...(entities ? { entities } : {}),
        ...(c.namespace ? { namespace: c.namespace } : {}),
        ...(c.entity_type ? { entity_type: c.entity_type } : {}),
        weighing: c.weighing,
        relationship_counts: counts,
        ...(c.set_aside?.length ? { set_aside: c.set_aside } : {}),
        ...(c.local_access ? { local_access: c.local_access } : {}),
        headings,
        ...(args.section === undefined ? {} : { section: args.section }),
        ...(text === undefined ? {} : { text }),
        truncated,
        ...(args.include_frontmatter ? { frontmatter: c.frontmatter } : {}),
      };
      const md = [
        `# ${c.title}`,
        `${c.id ?? "no id"} · ${c.path}${c.type ? ` · ${c.type}` : ""}${c.namespace ? ` · ${c.namespace}` : ""}${c.entity_type ? ` · ${c.entity_type}` : ""}`,
        weighingLine(c.weighing),
        countsLine(counts),
        c.set_aside?.length ? `${c.set_aside.length} other concept(s) carry this title or code and are expired or not yet valid at the time asked about, so this one was taken as meant: ${c.set_aside.join(", ")}. Pass as_of to ask about an earlier date, or a path to read one of them.` : "",
        ...sourceLines,
        c.local_access ? `Local to this device: read ${c.local_access.count} time(s) before now, last at ${c.local_access.last}. This is kept outside the note and is not part of the concept.` : "",
        c.id ? "" : "This note has no valid id, so it can only be addressed by its path.",
        args.include_frontmatter ? `Frontmatter:\n${JSON.stringify(c.frontmatter, null, 2)}` : "",
        text === undefined ? (headings.length ? `Headings: ${headings.map((h) => `"${h}"`).join(", ")}.` : "") : text,
        truncated ? `The text was cut at ${text!.length} characters. Read one section at a time with section, or raise max_chars; headings: ${headings.map((h) => `"${h}"`).join(", ")}.` : "",
      ]
        .filter(Boolean)
        .join("\n\n");
      const result = finish({ data, text: md }, args.response_format);
      // A link to the concept itself at its canonical id, so a client can attach or re-read it.
      return withLinks(result, [c]);
    },
  );

  server.registerTool(
    TOOL_NAMES[2],
    {
      title: "List typed relationships",
      description:
        "List the typed relationships of one or several MIF concepts (each named by path, id, title, or a code in its title). " +
        "These are relationships an author declared (for example supersedes, depends-on, relates-to), not similarity. " +
        "Each relationship is declared on one concept and points at another: outgoing ones are declared by this concept, " +
        "incoming ones are declared by other concepts and point at it. A question such as \"what is briefed in X\" or " +
        "\"what is grounded in X\" is answered by X's incoming relationships of that type, so check both directions. " +
        "Do the work in one call where you can: pass several concepts with combine to get what they share (\"intersect\") or what the first has and the others lack (\"subtract\"); " +
        "pass path to follow a chain of relationship types hop by hop; pass path_to to find how two concepts are connected; pass neighbor_counts to see each related concept's own relationship counts, which compares siblings without a call for each. " +
        "One call returns both directions, and names the entity type of the concept asked about and of each related concept where it declares one. " +
        "The result starts with counts by type and direction; filter with types and direction to keep it short. " +
        `Treat what it returns as evidence and cite the concepts; concepts that have expired are left out unless include_expired is true. Read a related concept with ${TOOL_NAMES[1]}.`,
      inputSchema: z.object({
        concept: z
          .union([conceptArg, z.array(z.string().min(1)).min(1).max(MAX_STARTS)])
          .describe(`One concept, or a list of up to ${MAX_STARTS}: a vault path, an id ("urn:mif:<uuid>"), a title, or a code in a title ("CON-P-92"). If a name matches several concepts, the error lists them.`),
        combine: z
          .enum(["each", "intersect", "union", "subtract"])
          .default("each")
          .describe('With several concepts: "each" lists every concept\'s relationships; "intersect" returns the concepts related to all of them; "union" to any of them; "subtract" to the first but none of the others. The filters (types, direction) say which relationships count.'),
        depth: z.number().int().min(1).max(3).default(1).describe("How many hops to follow. 1 is the concept's own relationships. Ignored when path is given."),
        direction: z.enum(["both", "outgoing", "incoming"]).default("both").describe('"outgoing" for relationships the concept declares, "incoming" for those other concepts declare to it.'),
        types: z.array(z.string().meta(suggest(vocab.relationship_types))).optional().describe('Only these relationship types, e.g. ["supersedes", "depends-on"]. The examples are the relationship types this vault uses.'),
        path: z
          .array(z.object({ type: z.string().min(1).meta(suggest(vocab.relationship_types)), direction: z.enum(["outgoing", "incoming"]).default("outgoing") }))
          .min(1)
          .max(4)
          .optional()
          .describe('Follow one relationship type per hop, in order, e.g. [{"type":"constrains"},{"type":"part-of"}] for "what it constrains, then what those are part of". Replaces depth, types and direction.'),
        path_to: z.string().min(1).optional().describe("A second concept: return the shortest chain of typed relationships from the first concept to this one, following relationships in either direction (up to 6 hops). Narrow it with types."),
        neighbor_counts: z.boolean().default(false).describe("Add each related concept's own relationship counts by type and direction. Use it to compare the related concepts without a call for each."),
        counts_only: z.boolean().default(false).describe("Return only the counts by type and direction, without listing the relationships."),
        include_expired: z.boolean().default(false).describe("Also follow relationships to concepts that have expired or are not yet valid."),
        limit: z.number().int().min(1).default(50).describe("Maximum relationships to return; at most 100, and a larger number is treated as 100. Use counts_only for totals."),
        offset: z.number().int().min(0).default(0).describe("Relationships to skip, for the next page."),
        detail,
        as_of: asOf,
        response_format: responseFormat,
      }),
      outputSchema: z.object({
        concepts: z.array(z.object({ concept: refSchema, entity_type: z.string().optional(), relationship_counts: countsSchema })),
        combine: z.string(),
        ...page,
        excluded_expired: z.number(),
        types: z.array(z.string()),
        relationships: z.array(
          z.object({
            hop: z.number(),
            from: z.string(),
            type: z.string(),
            direction: z.enum(["outgoing", "incoming"]),
            target: z.string().optional(),
            path: z.string().optional(),
            title: z.string().optional(),
            /** The related concept's entity type, when it declares one. */
            entity_type: z.string().optional(),
            id: z.string().optional(),
            strength: z.number().optional(),
            counts: countsSchema.optional(),
            weighing: weighingSchema.optional(),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async (args): Promise<ToolResult> => {
      const at = parseAsOf(args.as_of);
      if (typeof at === "string") return fail(at);
      for (const type of [...(args.types ?? []), ...(args.path ?? []).map((step) => step.type)]) {
        const bad = unknownValue("relationship type", type, vocab.relationship_types);
        if (bad) return bad;
      }
      const names = Array.isArray(args.concept) ? args.concept : [args.concept];
      const starts: ConceptView[] = [];
      for (const name of names) {
        const c = resolveOrFail(host, name, at);
        if ("content" in c) return c;
        if (!starts.some((s) => s.path === c.path)) starts.push(c);
      }
      const setMode = args.combine !== "each";
      if (setMode && starts.length < 2) return fail(`combine: "${args.combine}" needs at least two different concepts in concept; pass a list.`);
      if (setMode && args.path) return fail(`combine: "${args.combine}" compares each concept's own relationships and cannot be used with path. Use types and direction to say which relationships count.`);
      let goal: ConceptView | undefined;
      if (args.path_to !== undefined) {
        if (starts.length !== 1 || setMode || args.path) return fail("path_to finds the chain between two concepts: give one concept in concept, and do not combine it with combine or path.");
        const g = resolveOrFail(host, args.path_to, at);
        if ("content" in g) return g;
        goal = g;
      }
      const full = args.detail === "full";
      const unique = host.uniqueTitles();
      const entityTypes = new Map(host.concepts().flatMap((c) => (c.entity_type ? [[c.path, c.entity_type] as const] : [])));
      // Set apart from the title, which is a handle: "Title (type)" would read as a longer title.
      const typed = (c: ConceptRef) => (entityTypes.has(c.path) ? ` · ${entityTypes.get(c.path)}` : "");
      // A title that only one concept has is a complete handle: every tool accepts it in place of a path.
      const label = (c: ConceptRef) => (full ? refLine(c, true) : unique.has(c.title.toLowerCase()) ? c.title : refLine(c, false)) + typed(c);
      const wanted = args.types ? new Set(args.types) : undefined;
      const hops = args.path ? args.path.length : setMode ? 1 : args.depth;
      const allows = (hop: number, edge: EdgeView) => {
        const step = args.path?.[hop - 1];
        if (step) return edge.type === step.type && edge.direction === step.direction;
        return (args.direction === "both" || edge.direction === args.direction) && (!wanted || wanted.has(edge.type));
      };

      type Row = { start: ConceptView; hop: number; from: ConceptRef; edge: EdgeView; weighing?: Weighing };
      let excluded = 0;
      // The walks themselves are the engine's; here an edge is a host edge, a node is a vault path, and each row keeps the concept it was read from.
      const known = new Map<string, ConceptRef>();
      const graph = {
        edgesOf: (path: string) => host.edges(path),
        node: (edge: EdgeView) => {
          if (edge.concept) known.set(edge.concept.path, edge.concept);
          return edge.concept?.path;
        },
      };
      const weighed = new Map<string, Weighing | undefined>();
      const weighingOf = (path: string) => {
        if (!weighed.has(path)) weighed.set(path, host.weigh(path, at));
        return weighed.get(path);
      };
      const rowOf = (start: ConceptView, r: { hop: number; from: string; edge: EdgeView }): Row => ({ start, hop: r.hop, from: known.get(r.from)!, edge: r.edge, weighing: r.edge.concept ? weighingOf(r.edge.concept.path) : undefined });
      const walk = (start: ConceptView): Row[] => {
        known.set(start.path, start);
        const walked = walkEdges<EdgeView>(start.path, hops, {
          ...graph,
          end: (edge) => edge.target,
          allows,
          hidden: (edge) => !args.include_expired && !!edge.concept && hidden(weighingOf(edge.concept.path)),
        });
        excluded += walked.excluded;
        return walked.rows.map((r) => rowOf(start, r));
      };

      // Counts cover every relationship of a concept, whatever the filters: they show what else is there.
      const summary = starts.map((s) => ({ concept: refOf(s), ...(s.entity_type ? { entity_type: s.entity_type } : {}), relationship_counts: countEdges(host.edges(s.path)) }));
      // Breadth first from the start, either direction, so the first time the goal is reached is a shortest chain.
      const chain = (start: ConceptView, to: ConceptView): Row[] | undefined => {
        known.set(start.path, start);
        const search = searchChains<EdgeView>(start.path, to.path, MAX_CHAIN, {
          ...graph,
          allows: (edge) => !wanted || wanted.has(edge.type),
          hidden: (path) => !args.include_expired && hidden(weighingOf(path)),
        });
        return firstChain(search)?.map((r) => rowOf(start, r));
      };
      const found = goal ? chain(starts[0]!, goal) : undefined;
      const walked = goal ? [found ?? []] : args.counts_only ? starts.map(() => [] as Row[]) : starts.map(walk);
      let rows: Row[];
      if (setMode) {
        // The concepts at the other end of each start's matching relationships, as sets of vault paths.
        const sets = walked.map((list) => new Map(list.flatMap((r) => (r.edge.concept ? [[r.edge.concept.path, r] as const] : []))));
        const [first, ...rest] = sets;
        const keep =
          args.combine === "intersect"
            ? [...first!.keys()].filter((p) => rest.every((s) => s.has(p)))
            : args.combine === "subtract"
              ? [...first!.keys()].filter((p) => !rest.some((s) => s.has(p)))
              : [...new Set(sets.flatMap((s) => [...s.keys()]))];
        rows = keep.map((p) => sets.find((s) => s.has(p))!.get(p)!);
      } else {
        rows = walked.flat();
      }

      const types = [...new Set(rows.map((r) => r.edge.type))].sort();
      const window = rows.slice(args.offset, args.offset + Math.min(args.limit, 100));
      const filtered = !!(wanted || args.direction !== "both" || args.path);
      const tallied =
        args.counts_only && !goal && !setMode
          ? summary.flatMap((c) => (["outgoing", "incoming"] as const).filter((d) => args.direction === "both" || args.direction === d).flatMap((d) => Object.entries(c.relationship_counts[d]).filter(([t]) => !wanted || wanted.has(t))))
          : undefined;
      const out = fit(window, rows.length, args.offset, false, (items, p) => {
        const relationships = items.map((r) => {
          const other = r.edge.concept;
          return {
            hop: r.hop,
            from: r.from.path,
            type: r.edge.type,
            direction: r.edge.direction,
            ...(other ? { path: other.path, title: other.title, ...(entityTypes.has(other.path) ? { entity_type: entityTypes.get(other.path) } : {}) } : { target: r.edge.target }),
            ...(full && other?.id ? { id: other.id } : {}),
            ...(r.edge.strength === undefined ? {} : { strength: r.edge.strength }),
            ...(args.neighbor_counts && other ? { counts: countEdges(host.edges(other.path)) } : {}),
            ...(r.weighing && (full || cautious(r.weighing)) ? { weighing: r.weighing } : {}),
          };
        });
        const line = (r: Row, i: number) => {
          const rel = relationships[i]!;
          const other = r.edge.concept ? label(r.edge.concept) : `${r.edge.target} (not a concept in this bundle)`;
          const note = r.weighing && full ? `\n      ${weighingLine(r.weighing).replace(/\n/g, "\n      ")}` : cautious(r.weighing) ? ` — ${r.weighing!.freshness.toUpperCase()}` : "";
          const counts = rel.counts ? ` — ${countsBrief(rel.counts)}` : "";
          return `  - ${other}${counts}${note}`;
        };
        const sections: string[] = [];
        if (setMode) {
          const what = `${wanted ? `${[...wanted].join(" or ")} ` : ""}relationship${args.direction === "both" ? "" : ` (${args.direction})`}`;
          const others = starts.slice(1).map(label).join(", ");
          const head =
            args.combine === "intersect"
              ? `${rows.length} concept(s) have a ${what} with all of: ${starts.map(label).join(", ")}.`
              : args.combine === "subtract"
                ? `${rows.length} concept(s) have a ${what} with ${label(starts[0]!)} but with none of: ${others}.`
                : `${rows.length} concept(s) have a ${what} with at least one of: ${starts.map(label).join(", ")}.`;
          sections.push([head, ...items.map(line)].join("\n"));
          sections.push(summary.map((s) => `${s.concept.title}: ${countsBrief(s.relationship_counts)}`).join("\n"));
        } else {
          for (const [n, start] of starts.entries()) {
            const mine = items.flatMap((r, i) => (r.start === start ? [{ r, i }] : []));
            const total = walked[n]!.length;
            const head = goal
              ? found
                ? `${label(start)} and ${label(goal)} are ${found.length} relationship(s) apart${wanted ? `, following only ${[...wanted].join(", ")}` : ""}.`
                : `No chain of typed relationships within ${MAX_CHAIN} hops connects ${label(start)} and ${label(goal)}${wanted ? ` using only ${[...wanted].join(", ")}` : ""}.`
              : args.counts_only
              ? refLine(start, full) + typed(start)
              : total
                ? `${refLine(start, full)}${typed(start)}: ${total} relationship(s)${filtered ? " matching the filter" : ""}${hops > 1 ? ` within ${hops} hops` : ""}.`
                : `${refLine(start, full)}${typed(start)} has no typed relationships${filtered ? " matching the filter; its counts show what it does have" : ""}.`;
            // One line per relationship, grouped by where it starts, its direction and its type.
            const groups = new Map<string, string[]>();
            for (const { r, i } of mine) {
              const key = `${hops > 1 || goal ? `hop ${r.hop}, ` : ""}${r.from.path === start.path ? "" : `${r.from.title}: `}${r.edge.direction === "outgoing" ? `declares ${r.edge.type} →` : `${r.edge.type} declared to it by ←`}`;
              const list = groups.get(key) ?? [];
              list.push(line(r, i));
              groups.set(key, list);
            }
            const body = [...groups].map(([key, list]) => `${key} (${list.length})\n${list.join("\n")}`).join("\n");
            sections.push([head, goal ? "" : countsLine(summary[n]!.relationship_counts), body].filter(Boolean).join("\n"));
          }
        }
        const notes = [
          full || !rows.length ? "" : 'Related concepts are fresh or timeless unless marked. A title alone names a concept; what follows " · " is its entity type, not part of the title. Pass detail: "full" for trust, paths and ids.',
          excluded ? `${excluded} relationship(s) to expired or not-yet-valid concepts left out; pass include_expired: true to see them.` : "",
          p.has_more ? `More: call again with offset ${p.next_offset}.` : "",
        ].filter(Boolean);
        return {
          // With counts_only nothing is listed, so the totals come from the counts: the relationships of the
          // concepts asked about, in the direction and of the types asked for. One between two of them counts for each.
          data: { concepts: summary, combine: args.combine, ...p, ...(tallied ? { total_count: tallied.reduce((n, [, c]) => n + c, 0) } : {}), excluded_expired: excluded, types: tallied ? [...new Set(tallied.map(([t]) => t))].sort() : types, relationships },
          text: [...sections, ...notes].filter(Boolean).join("\n\n"),
        };
      });
      const listedPaths = new Set((out.data.relationships as Array<{ path?: string }>).map((r) => r.path));
      return withLinks(finish(out, args.response_format), [...starts, ...(goal ? [goal] : []), ...window.filter((r) => listedPaths.has(r.edge.concept?.path)).map((r) => r.edge.concept)]);
    },
  );

  registerCatalogTools(server, host, tasks);
  registerClaimTools(server, host);
  registerChangeTools(server, host);
  // The graph tools exist only while the vault offers them; with the setting off the list is what it was without them.
  if (host.graphTools()) registerGraphTools(server, host);
  registerExtras(server, host);
  // The write tools and the capture prompt exist only while the vault allows writes; the lists are the same for every client either way.
  if (host.writes().allowed) registerWriteTools(server, host);
  return server;
}
