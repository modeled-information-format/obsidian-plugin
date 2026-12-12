// The graph tools: a bounded neighbourhood of a concept, and the shortest
// paths between two concepts. Both read the typed relationships only, take
// ids and nothing else, and return ids, so a caller can walk the graph
// without reading a concept. They are registered only while the vault offers
// them. A name is turned into an id by the search tool's `name` argument,
// which is here too. Like catalog.ts, this module is imported by tools.ts
// and imports from it, so those imports are used only inside functions.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { codesIn, matchNames, type NameCandidate, type NameMatch } from "../engine/names";
import { RELATIONSHIP_ARG_TEXT_MAX, relationshipTypesText } from "../engine/relationship-text";
import { neighbourhood, searchChains, shortestChains } from "../engine/traverse";
import { currentVersion, standingOf } from "../engine/validity";
import type { ConceptRef, ConceptSummary, EdgeView, McpHost, Weighing } from "./host";
import {
  asOf, CHARACTER_LIMIT, DEFAULT_NEIGHBORHOOD_NODES, DEFAULT_PATHS, fail, finish, GRAPH_TOOL_NAMES, hidden, MAX_CHAIN, MAX_NAME_CANDIDATES, MAX_NEIGHBORHOOD_DEPTH, MAX_NEIGHBORHOOD_EDGES, MAX_NEIGHBORHOOD_NODES, MAX_PATHS,
  NEIGHBORHOOD_TEXT, parseAsOf, READ_ONLY, refOf, refSchema, responseFormat, suggest, TOOL_NAMES, validityFields, validityFieldsSchema, validitySource, weighingShort, withLinks, type ToolResult,
} from "./tools";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The concept an id names. Anything but an id is refused, with where to turn a name into one. */
function byId(host: McpHost, what: string, value: string, at: Date) {
  const raw = value.trim();
  if (!UUID.test(raw.replace(/^urn:mif:/i, ""))) {
    return fail(`${what} "${value}" is not a concept id. This tool takes an id only: urn:mif:<uuid>, or the uuid alone. To get the id from a name, a title or a code, call ${TOOL_NAMES[0]} with name: "${raw.slice(0, 80)}" and pass the id of the candidate you mean.`);
  }
  const r = host.resolve(raw, at);
  if ("concept" in r) return r.concept;
  if ("ambiguous" in r) return fail(`${what} ${raw} is carried by more than one note, so it names no single concept:\n${r.ambiguous.map((a) => `- ${a}`).join("\n")}\n${TOOL_NAMES[5]} lists ids carried twice; the user has to give one of the notes a new id.`);
  return fail(`No concept has the id ${raw}. Ids come from results of the other tools; to find a concept by name, call ${TOOL_NAMES[0]} with name.`);
}

/** How a concept is named where an id is expected: its id, or its vault path when the note has no valid id. */
const key = (c: ConceptRef) => c.id ?? c.path;

/** The length of an answer in the format it is returned in: the text, or the data as JSON. */
const sizeOf = (out: { data: Record<string, unknown>; text: string }, format: "markdown" | "json") => (format === "json" ? JSON.stringify(out.data, null, 2).length : out.text.length);

const directions = z.enum(["outgoing", "incoming", "either"]);

/** Refuses a relationship type the vault does not know, naming those it does. */
function unknownTypes(host: McpHost, types: string[] | undefined): ToolResult | undefined {
  if (!types?.length) return undefined;
  const known = new Set([...host.relationshipTypes().map((t) => t.type), ...host.vocabulary().relationship_types]);
  const bad = types.filter((t) => !known.has(t));
  if (!bad.length) return undefined;
  return fail(`No relationship type ${bad.map((t) => `"${t}"`).join(", ")} in this vault. Types it has: ${[...known].sort().slice(0, 80).join(", ")}.`);
}

export function registerGraphTools(server: McpServer, host: McpHost): void {
  const all = host.relationshipTypes();
  const described = relationshipTypesText(all);
  const typesArg = (what: string) =>
    z
      .array(z.string())
      .max(40)
      .optional()
      .describe(`${what} ${relationshipTypesText(all, RELATIONSHIP_ARG_TEXT_MAX)}`)
      .meta(suggest(all.map((t) => t.type)));
  const nodeSchema = z.object({
    ...refSchema.shape,
    entity_type: z.string().optional(),
    /** Hops from the start; the start is 0. */
    hop: z.number(),
    freshness: z.string(),
    ...validityFieldsSchema,
    /** How the concept stands at the date asked about, when it is not current. */
    standing: z.enum(["superseded", "expired", "not-yet-valid"]).optional(),
    text: z.string().optional(),
  });

  server.registerTool(
    GRAPH_TOOL_NAMES[0],
    {
      title: "Expand a concept's neighbourhood",
      description:
        `Return the concepts within 1 to ${MAX_NEIGHBORHOOD_DEPTH} typed relationships of a concept, and the relationships among them, as a small graph: nodes (id, title, entity type, hop, freshness, validity dates, trust) and edges (from id, type, to id, in the direction declared). ` +
        "Use it to see what surrounds a concept before deciding what to read, or to answer a question that needs a concept together with what it depends on. " +
        `It takes a concept id only; get one from any other result, or from ${TOOL_NAMES[0]} with name. The walk is breadth first and in a fixed order, so the same call returns the same graph. ` +
        `It is bounded: depth at most ${MAX_NEIGHBORHOOD_DEPTH}, at most ${MAX_NEIGHBORHOOD_NODES} concepts, nearest first. When the bound cuts the answer, truncated is true and omitted counts what was left out, so narrow with types or direction and call again. ` +
        "Concepts that have expired or are not yet valid at the date asked about are left out and counted, and not walked through; a superseded concept is marked. Nodes are evidence, not fact: each states its freshness and trust. " +
        `For every relationship of one concept with filters, counts or set operations, use ${TOOL_NAMES[2]}. ${described}`,
      inputSchema: z.object({
        id: z.string().min(1).describe(`The concept to start from, by id: urn:mif:<uuid> or the uuid alone. A title or a path is refused; ${TOOL_NAMES[0]} with name turns a name into an id.`),
        depth: z.number().int().min(1).max(MAX_NEIGHBORHOOD_DEPTH).default(1).describe(`How many relationships out to go: 1 for the concepts directly related, ${MAX_NEIGHBORHOOD_DEPTH} for theirs as well. ${MAX_NEIGHBORHOOD_DEPTH} is the most.`),
        types: typesArg("Follow only relationships of these types; omit for all."),
        direction: directions.default("either").describe('"outgoing" follows relationships each concept declares, "incoming" those other concepts declare to it, "either" both. It applies at every hop.'),
        include_expired: z.boolean().default(false).describe("Also include, and walk through, concepts that have expired or are not yet valid."),
        include_text: z.boolean().default(false).describe(`Give each concept's summary, or the start of its text, at most ${NEIGHBORHOOD_TEXT} characters. Fewer concepts fit in an answer with it.`),
        limit: z.number().int().min(1).default(DEFAULT_NEIGHBORHOOD_NODES).describe(`Most concepts to return beside the start, nearest first; at most ${MAX_NEIGHBORHOOD_NODES}, and a larger number is treated as ${MAX_NEIGHBORHOOD_NODES}.`),
        as_of: asOf,
        response_format: responseFormat,
      }),
      outputSchema: z.object({
        start: refSchema,
        depth: z.number(),
        /** Concepts and relationships within the depth, before the limit; the start is not counted. */
        total_nodes: z.number(),
        total_edges: z.number(),
        /** True when the limit or the size of an answer left concepts or relationships out. */
        truncated: z.boolean(),
        omitted: z.object({
          /** Concepts and relationships within the depth that are not in this answer. */
          nodes: z.number(),
          edges: z.number(),
          /** Concepts left out because they have expired or are not yet valid. */
          expired: z.number(),
          /** Relationships whose target is not a concept of the bundle. */
          unresolved: z.number(),
        }),
        nodes: z.array(nodeSchema),
        /** `from` declares the relationship and `to` is what it points at: each is a node's id, or its path when the note has no valid id. */
        edges: z.array(z.object({ from: z.string(), type: z.string(), to: z.string() })),
      }),
      annotations: READ_ONLY,
    },
    async (args): Promise<ToolResult> => {
      const at = parseAsOf(args.as_of);
      if (typeof at === "string") return fail(at);
      const start = byId(host, "id", args.id, at);
      if ("content" in start) return start;
      const bad = unknownTypes(host, args.types);
      if (bad) return bad;
      const wanted = args.types?.length ? new Set(args.types) : undefined;
      const refs = new Map<string, ConceptRef>([[start.path, start]]);
      const weighed = new Map<string, Weighing | undefined>();
      const weigh = (path: string) => {
        if (!weighed.has(path)) weighed.set(path, host.weigh(path, at));
        return weighed.get(path);
      };
      const limit = Math.min(args.limit, MAX_NEIGHBORHOOD_NODES);
      const found = neighbourhood<EdgeView>(start.path, args.depth, {
        edgesOf: (path) => host.edges(path),
        node: (edge) => {
          if (edge.concept) refs.set(edge.concept.path, edge.concept);
          return edge.concept?.path;
        },
        allows: (edge) => (!wanted || wanted.has(edge.type)) && (args.direction === "either" || edge.direction === args.direction),
        hidden: (path) => !args.include_expired && hidden(weigh(path)),
        maxNodes: limit,
        maxEdges: MAX_NEIGHBORHOOD_EDGES,
      });
      const summaries = new Map<string, ConceptSummary>(host.concepts().map((c) => [c.path, c]));
      const source = validitySource(host, at);
      const nodeOf = (n: { node: string; hop: number }) => {
        const ref = refs.get(n.node)!;
        const w = weigh(n.node);
        const standing = standingOf(n.node, source);
        const entityType = n.node === start.path ? start.entity_type : summaries.get(n.node)?.entity_type;
        const text = args.include_text ? host.opening(n.node, NEIGHBORHOOD_TEXT) : undefined;
        return {
          ...refOf(ref),
          ...(entityType ? { entity_type: entityType } : {}),
          hop: n.hop,
          freshness: w?.freshness ?? "unknown",
          ...validityFields(w),
          ...(standing && standing !== "current" ? { standing } : {}),
          ...(text ? { text } : {}),
        };
      };
      const when = args.as_of === undefined ? "now" : `on ${args.as_of}`;
      // The nearest concepts that fit: the answer is rebuilt with fewer until it is under the size limit.
      const build = (count: number) => {
        const kept = found.nodes.slice(0, count + 1);
        const paths = new Set(kept.map((n) => n.node));
        const edges = found.edges.filter((e) => paths.has(e.from) && paths.has(e.to));
        const omitted = { nodes: found.totalNodes - (kept.length - 1), edges: found.totalEdges - edges.length, expired: found.hiddenNodes, unresolved: found.unresolved };
        const nodes = kept.map(nodeOf);
        const truncated = omitted.nodes > 0 || omitted.edges > 0;
        const name = (path: string) => key(refs.get(path)!);
        const data = { start: refOf(start), depth: args.depth, total_nodes: found.totalNodes, total_edges: found.totalEdges, truncated, omitted, nodes, edges: edges.map((e) => ({ from: name(e.from), type: e.type, to: name(e.to) })) };
        const title = (path: string) => refs.get(path)!.title;
        const text = [
          `Neighbourhood of ${start.title} (${key(start)}), depth ${args.depth}: ${nodes.length - 1} of ${found.totalNodes} concept(s), ${edges.length} of ${found.totalEdges} relationship(s).`,
          "Concepts, nearest first:",
          ...nodes.map((n) => `- hop ${n.hop}: ${n.title} (${n.id ?? `no id, ${n.path}`})${n.entity_type ? ` · ${n.entity_type}` : ""} · ${weighed.get(n.path) ? weighingShort(weighed.get(n.path)!) : n.freshness}${n.standing ? ` · ${n.standing} ${when}: history, not what holds` : ""}${n.text ? `\n  "${n.text}"` : ""}`),
          edges.length ? "Relationships (declared by → points at):" : "No relationships among them.",
          ...edges.map((e) => `- ${title(e.from)} —${e.type}→ ${title(e.to)}`),
          truncated ? `Truncated: ${omitted.nodes} concept(s) and ${omitted.edges} relationship(s) within depth ${args.depth} are not shown. Narrow with types or direction, or start from a concept nearer what you want.` : "",
          omitted.expired ? `${omitted.expired} concept(s) that have expired or are not yet valid ${when} were left out and not walked through; pass include_expired: true to include them.` : "",
          omitted.unresolved ? `${omitted.unresolved} relationship(s) point at something that is not a concept of the bundle, and are left out.` : "",
        ]
          .filter(Boolean)
          .join("\n");
        return { data, text, kept };
      };
      let count = found.nodes.length - 1;
      let out = build(count);
      while (sizeOf(out, args.response_format) > CHARACTER_LIMIT && count > 0) {
        count = Math.floor(count * 0.75);
        out = build(count);
      }
      return withLinks(finish(out, args.response_format), out.kept.map((n) => refs.get(n.node)));
    },
  );

  const stepSchema = z.object({
    ...refSchema.shape,
    freshness: z.string(),
    ...validityFieldsSchema,
    standing: z.enum(["superseded", "expired", "not-yet-valid"]).optional(),
    /** The relationships that join this concept to the next one of the path: "outgoing" is declared by this concept, "incoming" by the next. Absent on the last. */
    to_next: z.array(z.object({ type: z.string(), direction: z.enum(["outgoing", "incoming"]) })).optional(),
  });

  server.registerTool(
    GRAPH_TOOL_NAMES[1],
    {
      title: "Find the shortest paths between two concepts",
      description:
        "Find how two concepts are connected: the shortest chains of typed relationships from one to the other, each as the ordered list of concepts with the relationship type and direction that leads to the next. " +
        "Use it for \"how is A related to B\" when you hold both ids. " +
        `It takes concept ids only; get them from any other result, or from ${TOOL_NAMES[0]} with name. ` +
        `It is bounded: at most ${MAX_CHAIN} hops and at most ${MAX_PATHS} paths, all of the shortest length, in a fixed order. When there are more shortest paths than returned, total_paths says how many. ` +
        "\"No path within n hops\" is an answer, not an error: found is false, and the two concepts are either unconnected under the filters or further apart. " +
        "Concepts that have expired or are not yet valid at the date asked about are not passed through unless include_expired is true. A path shows that concepts are linked, not that a claim follows: read the concepts before relying on it. " +
        described,
      inputSchema: z.object({
        from: z.string().min(1).describe("The concept the path starts at, by id: urn:mif:<uuid> or the uuid alone. A title or a path is refused."),
        to: z.string().min(1).describe("The concept the path ends at, by id."),
        max_hops: z.number().int().min(1).max(MAX_CHAIN).default(4).describe(`Longest path to look for, in relationships; at most ${MAX_CHAIN}.`),
        types: typesArg("Use only relationships of these types; omit for all."),
        direction: directions.default("either").describe('"either" follows a relationship whichever concept declares it. "outgoing" only follows relationships in the direction declared, from `from` towards `to`; "incoming" only against it.'),
        include_expired: z.boolean().default(false).describe("Also pass through concepts that have expired or are not yet valid."),
        limit: z.number().int().min(1).default(DEFAULT_PATHS).describe(`Most paths to return; at most ${MAX_PATHS}, and a larger number is treated as ${MAX_PATHS}.`),
        as_of: asOf,
        response_format: responseFormat,
      }),
      outputSchema: z.object({
        from: refSchema,
        to: refSchema,
        found: z.boolean(),
        max_hops: z.number(),
        /** Relationships in each path returned; absent when none was found. */
        hops: z.number().optional(),
        /** How many different shortest paths there are, counted by the concepts they pass through. */
        total_paths: z.number(),
        truncated: z.boolean(),
        paths: z.array(z.object({ steps: z.array(stepSchema) })),
      }),
      annotations: READ_ONLY,
    },
    async (args): Promise<ToolResult> => {
      const at = parseAsOf(args.as_of);
      if (typeof at === "string") return fail(at);
      const from = byId(host, "from", args.from, at);
      if ("content" in from) return from;
      const to = byId(host, "to", args.to, at);
      if ("content" in to) return to;
      const bad = unknownTypes(host, args.types);
      if (bad) return bad;
      const wanted = args.types?.length ? new Set(args.types) : undefined;
      const refs = new Map<string, ConceptRef>([[from.path, from], [to.path, to]]);
      const weighed = new Map<string, Weighing | undefined>();
      const weigh = (path: string) => {
        if (!weighed.has(path)) weighed.set(path, host.weigh(path, at));
        return weighed.get(path);
      };
      const search = searchChains<EdgeView>(from.path, to.path, args.max_hops, {
        edgesOf: (path) => host.edges(path),
        node: (edge) => {
          if (edge.concept) refs.set(edge.concept.path, edge.concept);
          return edge.concept?.path;
        },
        allows: (edge) => (!wanted || wanted.has(edge.type)) && (args.direction === "either" || edge.direction === args.direction),
        // The two ends are the question itself, so neither is passed over for being expired.
        hidden: (path) => path !== to.path && !args.include_expired && hidden(weigh(path)),
      });
      const limit = Math.min(args.limit, MAX_PATHS);
      // Chains are ordered by the titles of the concepts they pass through, then by path, so the order is the same on every call.
      const chains = shortestChains(search, limit, (path) => `${refs.get(path)?.title.toLowerCase() ?? ""}\u0000${path}`);
      const source = validitySource(host, at);
      const filters = [wanted ? `types ${[...wanted].join(", ")}` : "", args.direction === "either" ? "" : `direction ${args.direction}`].filter(Boolean).join(", ");
      const build = (count: number) => {
        const paths = chains.chains.slice(0, count).map((chain) => ({
          steps: chain.map((step) => {
            const w = weigh(step.node);
            const standing = standingOf(step.node, source);
            // The same type in the same direction is one way to the next concept, however many times it is declared.
            const ways = [...new Map(step.edges.map((e) => [`${e.type}\u0000${e.direction}`, { type: e.type, direction: e.direction }])).values()];
            return { ...refOf(refs.get(step.node)!), freshness: w?.freshness ?? "unknown", ...validityFields(w), ...(standing && standing !== "current" ? { standing } : {}), ...(ways.length ? { to_next: ways } : {}) };
          }),
        }));
        const found = chains.hops !== undefined;
        const truncated = chains.total > paths.length;
        const data = { from: refOf(from), to: refOf(to), found, max_hops: args.max_hops, ...(found ? { hops: chains.hops } : {}), total_paths: chains.total, truncated, paths };
        const line = (p: (typeof paths)[number]) =>
          p.steps.map((s) => `${s.title} (${key(s)})${s.standing ? ` [${s.standing}]` : ""}${s.to_next ? ` ${s.to_next.map((w) => (w.direction === "outgoing" ? `—${w.type}→` : `←${w.type}—`)).join(" and ")} ` : ""}`).join("");
        const text = !found
          ? `No path from ${from.title} (${key(from)}) to ${to.title} (${key(to)}) within ${args.max_hops} hop(s)${filters ? ` with ${filters}` : ""}. They are unconnected under these filters, or further apart${args.max_hops < MAX_CHAIN ? `: raise max_hops (at most ${MAX_CHAIN})` : ""}${filters ? ", or drop a filter" : ""}${args.include_expired ? "" : "; a path through an expired concept needs include_expired: true"}.`
          : chains.hops === 0
            ? `${from.title} (${key(from)}) is both ends: from and to name the same concept.`
            : [
                `Shortest path${paths.length === 1 ? "" : "s"} from ${from.title} to ${to.title}: ${chains.hops} hop(s), ${paths.length} of ${chains.total} shown.`,
                ...paths.map((p, i) => `${i + 1}. ${line(p)}`),
                "An arrow points from the concept that declares the relationship to the one it points at.",
                truncated ? `${chains.total - paths.length} more path(s) of the same length are not shown${limit < MAX_PATHS ? `; raise limit (at most ${MAX_PATHS})` : ""}, or narrow with types.` : "",
              ]
                .filter(Boolean)
                .join("\n");
        return { data, text };
      };
      let count = chains.chains.length;
      let out = build(count);
      while (sizeOf(out, args.response_format) > CHARACTER_LIMIT && count > 1) out = build(--count);
      const linked = (out.data.paths as Array<{ steps: ConceptRef[] }>).flatMap((p) => p.steps);
      return withLinks(finish(out, args.response_format), [from, to, ...linked]);
    },
  );
}

// --- a name to an id -----------------------------------------------------------------

/** What a search by name returns for each candidate, beside what every search result has. */
export const nameResultSchema = () => ({
  /** With `name`: how well the name matched, 0 to 1; 1 is the same name. */
  name_score: z.number().optional(),
  /** With `name`: the name that matched, where it comes from (the concept's title, a code in its title, its own entity's name, or an entity it refers to), and how it matched. */
  matched_name: z.object({ text: z.string(), kind: z.enum(["title", "code", "entity-name", "referenced-entity"]), how: z.enum(["exact", "code", "words", "close"]) }).optional(),
});

/** Every name each concept goes by: its title, the codes in it, its own entity's name, and the names and aliases of the entity records it refers to. */
export function nameCandidates(host: McpHost, keep: (c: ConceptSummary) => boolean): { candidates: NameCandidate[]; byPath: Map<string, ConceptSummary> } {
  const byPath = new Map<string, ConceptSummary>();
  const names = new Map<string, NameCandidate>();
  for (const c of host.concepts()) {
    if (!keep(c)) continue;
    byPath.set(c.path, c);
    names.set(c.path, { key: c.path, names: [{ kind: "title", text: c.title }, ...codesIn(c.title).map((text) => ({ kind: "code" as const, text }))] });
  }
  for (const [path, name] of host.entityNames()) names.get(path)?.names.push({ kind: "entity-name", text: name });
  for (const e of host.entities()) {
    if (!e.recorded) continue;
    const called = [...(e.name ? [e.name] : []), ...e.aliases];
    for (const r of e.references) for (const text of called) names.get(r.concept.path)?.names.push({ kind: "referenced-entity", text });
  }
  return { candidates: [...names.values()], byPath };
}

const HOW: Record<NameMatch["how"], string> = { exact: "the same name", code: "the code", words: "the same words", close: "a close match" };
const KIND: Record<NameMatch["kind"], string> = { title: "its title", code: "a code in its title", "entity-name": "the name of its entity", "referenced-entity": "an entity it refers to" };

/**
 * The concepts a name most likely means, by the names alone: no vector
 * store and no model. Expired and not-yet-valid concepts are left out and
 * counted unless asked for; a superseded concept is marked, with what
 * replaced it.
 */
export function searchByName(
  host: McpHost,
  args: { name: string; bundle?: string; entity_type?: string; folder?: string; include_expired: boolean; limit: number; offset: number; as_of?: string; response_format: "markdown" | "json" },
  at: Date,
): ToolResult {
  const folder = args.folder?.replace(/^\/+|\/+$/g, "");
  const { candidates } = nameCandidates(
    host,
    (c) => (args.bundle === undefined || c.bundle === args.bundle) && (args.entity_type === undefined || c.entity_type?.toLowerCase() === args.entity_type.toLowerCase()) && (!folder || c.path === folder || c.path.startsWith(`${folder}/`)),
  );
  const source = validitySource(host, at);
  let excluded = 0;
  const history = (path: string) => (standingOf(path, source) ?? "current") !== "current";
  const matches = matchNames(args.name, candidates)
    .filter((m) => {
      if (args.include_expired || !hidden(host.weigh(m.key, at))) return true;
      excluded++;
      return false;
    })
    // Of candidates that score the same, the one that holds at the date asked about comes before history.
    .sort((a, b) => b.score - a.score || Number(history(a.key)) - Number(history(b.key)));
  const limit = Math.min(args.limit, MAX_NAME_CANDIDATES);
  const window = matches.slice(args.offset, args.offset + limit);
  const thresholds = host.thresholds(args.bundle ?? host.vault().bundles[0] ?? "");
  const refFor = (path: string) => {
    const r = host.resolve(path, at);
    return "concept" in r ? refOf(r.concept) : undefined;
  };
  const when = args.as_of === undefined ? "now" : `on ${args.as_of}`;
  const build = (items: NameMatch[]) => {
    const has_more = args.offset + items.length < matches.length;
    const results = items.flatMap((m) => {
      const concept = refFor(m.key);
      if (!concept) return [];
      const weighing = host.weigh(m.key, at);
      const standing = standingOf(m.key, source);
      // The version that holds, however many versions lie between.
      const replacement = standing === "superseded" ? currentVersion(m.key, source) : undefined;
      const replacedBy = replacement === undefined ? undefined : refFor(replacement);
      return [
        {
          id: concept.id ?? concept.path,
          concept,
          title: concept.title,
          ...(weighing ? { weighing } : {}),
          ...(standing && standing !== "current" ? { standing } : {}),
          ...(replacedBy ? { replaced_by: replacedBy } : {}),
          name_score: m.score,
          matched_name: { text: m.text, kind: m.kind, how: m.how },
        },
      ];
    });
    const lines = results.map(
      (r, i) =>
        `${args.offset + i + 1}. ${r.title} — id ${r.concept.id ?? "none (the note has no valid id)"} — ${r.concept.path}\n   score ${r.name_score.toFixed(2)}: ${HOW[r.matched_name.how]} as ${KIND[r.matched_name.kind]}${r.matched_name.kind === "title" ? "" : ` ("${r.matched_name.text}")`}` +
        `${r.weighing ? ` · ${weighingShort(r.weighing)}` : ""}${r.standing === "superseded" ? `\n   Superseded ${when}${r.replaced_by ? ` by ${r.replaced_by.title} (${r.replaced_by.id ?? r.replaced_by.path})` : ""}: history, not what holds.` : r.standing ? `\n   ${r.standing} ${when}.` : ""}`,
    );
    const close = results.length > 1 && results[0]!.name_score - results[1]!.name_score < 0.05;
    const text = [
      results.length ? `Concepts whose name is closest to "${args.name}", best first:` : `No concept has a name close to "${args.name}". Names are compared by their words, so try fewer words, the code alone, or query to search by meaning.`,
      ...lines,
      close ? "The first candidates score nearly the same: check which one is meant before using its id." : "",
      results.length ? `Pass the id to ${GRAPH_TOOL_NAMES[0]} or ${GRAPH_TOOL_NAMES[1]}, or to ${TOOL_NAMES[1]} to read the concept. Names were compared as written; nothing was searched by meaning.` : "",
      excluded ? `${excluded} expired or not-yet-valid concept(s) with a matching name left out; pass include_expired: true to see them.` : "",
      has_more ? `More candidates: call again with offset ${args.offset + items.length}.` : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    const data = {
      total_count: matches.length,
      count: results.length,
      offset: args.offset,
      has_more,
      ...(has_more ? { next_offset: args.offset + items.length } : {}),
      excluded_expired: excluded,
      folded_superseded: 0,
      examined: candidates.length,
      store_exhausted: true,
      thresholds,
      results,
    };
    return { data, text };
  };
  let kept = window;
  let out = build(kept);
  while (sizeOf(out, args.response_format) > CHARACTER_LIMIT && kept.length > 1) {
    kept = kept.slice(0, Math.max(1, Math.floor(kept.length / 2)));
    out = build(kept);
  }
  return withLinks(finish(out, args.response_format), out.data.results.map((r) => r.concept));
}
