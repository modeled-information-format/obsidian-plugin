// What the server offers beyond tools (Phase 1 of docs/PLAN-mcp.md):
// concepts and entities as resources at their canonical MIF identifiers,
// and two prompts. Like catalog.ts, this module is imported by tools.ts and
// imports from it, so those imports are used only inside registerExtras.

import { completable, ProtocolError, ProtocolErrorCode, ResourceNotFoundError, ResourceTemplate, type McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { inNamespace } from "../engine/namespace";
import type { McpHost } from "./host";
import { countEdges, countsLine, GRAPH_TOOL_NAMES, TOOL_NAMES, typedInFull, weighingLine } from "./tools";
import { WRITE_TOOL_NAMES } from "./write";

/** Prompts, in the order `prompts/list` returns them. Same prefix as the tools (plan M24). */
export const PROMPT_NAMES = ["mif_vault_guide", "mif_vault_recall"] as const;

/**
 * `urn:mif:<uuid>` names a concept, `urn:mif:entity:<type>:<slug>` an entity
 * (plan M23), and `urn:mif:ontology:<id>` an ontology (plan M63).
 */
export const RESOURCE_TEMPLATE = "urn:mif:{id}";

/** Resources returned by one `resources/list` request; the rest follow by cursor. */
export const RESOURCE_PAGE = 100;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** A note changes whenever its author saves it, and nothing tells the client: keep cached copies short-lived and private. */
const CACHE = { ttlMs: 5_000, cacheScope: "private" as const };

export function guide(host: McpHost): string {
  const v = host.vault();
  const [search, get, relate, list, entities, status, entityTypes, checkClaims, listDependents, listChanges] = TOOL_NAMES;
  return [
    `This is the MIF memory of the Obsidian vault "${v.name}".${v.purpose ? ` Its purpose: ${v.purpose.replace(/[.\s]+$/, "")}.` : ""}`,
    "",
    "What is in it. Concepts are notes: each has a type (semantic, episodic or procedural), a title, a namespace, often an entity type, and text. Concepts declare typed relationships to other concepts. Entities are named things that concepts refer to.",
    "",
    "How to find things.",
    `- You know a title or a code in a title: pass it straight to ${get} or ${relate}. No search is needed.`,
    `- You know a topic: ${search}. It needs the vector store; if that is missing it says so.`,
    `- You know facts about what you want (its type, its folder, how many relationships of a kind it has): ${list}.`,
    `- You want named things, such as people or standards: ${entities}. The types such things can have: ${entityTypes}.`,
    "",
    "How relationships work. A relationship is declared on one concept and points at another. Outgoing relationships are the ones a concept declares; incoming ones are declared by other concepts and point at it. " +
      `"What is grounded in X" and "what is briefed in X" are X's incoming relationships. Every view of a concept counts its relationships by type and direction, so read the counts before deciding which to list. ` +
      `${relate} can answer in one call what several concepts share (combine), follow a chain of types (path), connect two concepts (path_to), and compare related concepts (neighbor_counts).`,
    "",
    ...(host.graphTools()
      ? [
          "Walking the graph. " +
            `${GRAPH_TOOL_NAMES[0]} returns, for one concept, the concepts within one or two relationships and the relationships among them, as nodes and edges with ids: use it to see what surrounds a concept before choosing what to read. ` +
            `${GRAPH_TOOL_NAMES[1]} returns the shortest paths between two concepts; "no path" is an answer. Both are bounded, say so when the bound cut the answer (truncated, with counts of what was left out), and take ids only. ` +
            `When you have a name and not an id, ${search} with name returns the concepts whose names are closest, with ids and a score: it compares names as written, so check the candidate is the one meant before you use its id. ` +
            `Their descriptions list the relationship types this vault's ontologies define and what each means. For every relationship of a concept with filters, counts and set operations, ${relate} is still the tool.`,
          "",
        ]
      : []),
    "How far to rely on it. Treat what you recall as evidence, not fact. Each concept states its freshness (fresh, ageing, stale, expired, not yet valid, or timeless) and the trust its author recorded. " +
      "Expired concepts are left out unless you ask for them. Lists mark a concept only where it calls for caution. " +
      `When you use a concept, cite its title or path, and say so if it is stale, expired or low in trust. ${status} reports how complete and current the vault is as a whole.`,
    "",
    "What holds now, what held then, and what changed. " +
      `${search} returns what holds at the date asked about, which is now unless you pass as_of. A match in a concept that has been superseded is not a result of its own: it appears as a short note under the concept that replaced it, with the old concept's validity dates, so you see the old value as history beside the current one. ` +
      "A concept that expired with nothing replacing it, or is not valid yet, is left out and counted; include_expired: true lists every match as a result, marked. " +
      `Pass as_of to ${search}, ${get} or ${relate} to ask what was valid on a past date: the version valid then is returned, and later versions are left out. ` +
      `${listChanges} answers "what changed since a date": each supersession with the old and the new concept and when the new one took effect, then each concept whose validity ended with nothing replacing it. It reads the graph only and needs no vector store. ` +
      "Every search result states the validity dates its concept records (valid from, valid until, recorded) and its trust.",
    "",
    "Holding claims to their sources. A line that links another concept cites it. " +
      `${checkClaims} reports the lines whose figures or dates the cited concept does not state, and the citations a concept's text and frontmatter disagree on; run it on a concept before you rely on its numbers, and on what you wrote before you finish. ` +
      `When a fact changes, ${listDependents} lists the lines in other concepts that rest on the old statement, so they can be corrected too. ` +
      `${status} with report "links" says which generic relates-to links a document itself states as a typed relationship, which are safe to type, and how many merely have a type on offer, which need a person's judgment: never type a link because the two concepts are alike or because a type exists for their entity types.`,
    "",
    host.writes().allowed
      ? [
          `Writing. This vault allows writes. ${WRITE_TOOL_NAMES[0]} creates a concept or supersedes one; ${WRITE_TOOL_NAMES[1]} adds, changes or removes a typed relationship; ${WRITE_TOOL_NAMES[2]} adds a citation, records an entity, or adds an entity reference; ${WRITE_TOOL_NAMES[4]} edits a concept's text or merges concepts into one; ${WRITE_TOOL_NAMES[3]} brings semantic search up to date; ${WRITE_TOOL_NAMES[5]} acts on many pairs of the gap report at once, after the user confirms.`,
          "Check for what the vault already holds before you write. To correct or extend a concept, edit it; when the claim itself has changed, supersede it, and the old one is kept with its validity ended; when two concepts say the same thing, merge them. " +
            "What you write, edit or merge is saved as unverified under your client's name, and waits for the user's review in Obsidian. Superseding a concept and changing or removing a relationship need the user's agreement. " +
            "A note that is open with unsaved edits is not changed: the tool says so, and you try again later.",
        ].join(" ")
      : "This vault does not allow writes: this server only reads. The user can turn writes on in the plugin's settings.",
  ].join("\n");
}

export function registerExtras(server: McpServer, host: McpHost): void {
  // Every resource the vault has, in a fixed order: concepts by path, then entities, then ontologies that have a uri.
  const catalog = () => [
    ...host.concepts().flatMap((c) => (c.id ? [{ uri: c.id, name: c.title, description: [c.type, c.entity_type, c.path].filter(Boolean).join(" · "), mimeType: "text/markdown" }] : [])),
    ...host.entities().map((e) => ({ uri: e.urn, name: e.name ?? e.urn, description: [e.type, `${e.references.length} reference(s)`].filter(Boolean).join(" · "), mimeType: "application/json" })),
    ...host.ontologies().map((o) => ({ uri: o.uri, name: `${o.id} ${o.version}`, description: o.description ?? "MIF ontology", mimeType: "application/json" })),
  ];

  server.registerResource(
    "mif-record",
    new ResourceTemplate(RESOURCE_TEMPLATE, {
      // Listing is served page by page by the resources/list handler below; the SDK's own template listing has no cursor.
      list: undefined,
      complete: {
        // What can follow "urn:mif:": a concept's uuid, found by the start of the uuid or by words in its title; or "entity:<type>:<slug>".
        id: (typed) => {
          const want = typed.toLowerCase();
          const concepts = host.concepts().flatMap((c) => {
            const uuid = c.id?.replace(/^urn:mif:/, "");
            return uuid && (uuid.startsWith(want) || (want.length >= 2 && c.title.toLowerCase().includes(want))) ? [uuid] : [];
          });
          const entities = host.entities().flatMap((e) => {
            const rest = e.urn.replace(/^urn:mif:/i, "");
            return rest.toLowerCase().startsWith(want) || (want.length >= 2 && (e.name ?? "").toLowerCase().includes(want)) ? [rest] : [];
          });
          const ontologies = host.ontologies().flatMap((o) => {
            const rest = o.uri.replace(/^urn:mif:/i, "");
            return rest !== o.uri && rest.toLowerCase().startsWith(want) ? [rest] : [];
          });
          return [...concepts, ...entities, ...ontologies].slice(0, 100);
        },
      },
    }),
    {
      title: "MIF concept or entity",
      description: 'A concept at its canonical id, "urn:mif:<uuid>", as markdown with its weighing; an entity at "urn:mif:entity:<type>:<slug>", as JSON; or an ontology at "urn:mif:ontology:<id>", as JSON. Ids come from the tools\' results.',
      cacheHint: CACHE,
    },
    (uri) => {
      const href = uri.href;
      const id = href.replace(/^urn:mif:/i, "");
      if (/^entity:/i.test(id)) {
        const entity = host.entities().find((e) => e.urn.toLowerCase() === href.toLowerCase());
        if (!entity) throw new ResourceNotFoundError(href, `No entity ${href} in this vault. List entities with ${TOOL_NAMES[4]}.`);
        const data = { urn: entity.urn, name: entity.name, type: entity.type, aliases: entity.aliases, bundle: entity.bundle, recorded: entity.recorded, references: entity.references.map((r) => ({ path: r.concept.path, title: r.concept.title, id: r.concept.id, role: r.role })) };
        return { contents: [{ uri: href, mimeType: "application/json", text: JSON.stringify(data, null, 2) }] };
      }
      if (/^ontology:/i.test(id)) {
        const ontology = host.ontologies().find((o) => o.uri.toLowerCase() === href.toLowerCase());
        if (!ontology) throw new ResourceNotFoundError(href, `No ontology is addressed as ${href} in this vault. ${TOOL_NAMES[5]} lists the loaded ontologies and their addresses.`);
        return { contents: [{ uri: href, mimeType: "application/json", text: JSON.stringify(ontology, null, 2) }] };
      }
      if (!UUID.test(id)) throw new ResourceNotFoundError(href, `${href} is not a MIF id. A concept is urn:mif:<uuid>; an entity is urn:mif:entity:<type>:<slug>; an ontology is urn:mif:ontology:<id>.`);
      const r = host.resolve(href, new Date());
      // Two notes with one id: name both, never pick one.
      if ("ambiguous" in r) throw new ResourceNotFoundError(href, `${href} is carried by more than one note: ${r.ambiguous.join("; ")}. Read one by its path with ${TOOL_NAMES[1]}.`);
      if (!("concept" in r)) throw new ResourceNotFoundError(href, `No concept ${href} in this vault. Find concepts with ${TOOL_NAMES[0]} or ${TOOL_NAMES[3]}.`);
      const c = r.concept;
      host.noteAccess(c.path);
      const text = [`# ${c.title}`, `${c.id} · ${c.path}${c.type ? ` · ${c.type}` : ""}${c.namespace ? ` · ${c.namespace}` : ""}${c.entity_type ? ` · ${c.entity_type}` : ""}`, weighingLine(c.weighing), countsLine(countEdges(host.edges(c.path))), c.body.trim()].join("\n\n");
      return { contents: [{ uri: href, mimeType: "text/markdown", text }] };
    },
  );

  // resources/list, a page at a time. The cursor is opaque to the client: it is the offset of the next page.
  server.server.setRequestHandler("resources/list", (request) => {
    const cursor = request.params?.cursor;
    let offset = 0;
    if (cursor !== undefined) {
      offset = Number(/^o(\d+)$/.exec(cursor)?.[1] ?? NaN);
      if (!Number.isInteger(offset)) throw new ProtocolError(ProtocolErrorCode.InvalidParams, `Unknown cursor "${cursor}". Start again without a cursor.`);
    }
    const all = catalog();
    const resources = all.slice(offset, offset + RESOURCE_PAGE);
    return { resources, ...(offset + RESOURCE_PAGE < all.length ? { nextCursor: `o${offset + RESOURCE_PAGE}` } : {}) };
  });

  server.registerPrompt(
    PROMPT_NAMES[0],
    { title: "How to use this vault's memory", description: "The usage guide for this vault's MIF memory: what it holds, how to find things, how relationships work, and how far to rely on what you recall." },
    () => ({ messages: [{ role: "user" as const, content: { type: "text" as const, text: guide(host) } }] }),
  );

  const values = (pick: (c: { entity_type?: string; namespace?: string }) => string | undefined) => (typed: string | undefined) => {
    const seen = new Map<string, number>();
    for (const c of host.concepts()) {
      const v = pick(c);
      if (v) seen.set(v, (seen.get(v) ?? 0) + 1);
    }
    const start = (typed ?? "").toLowerCase();
    return [...seen]
      .filter(([v]) => v.toLowerCase().startsWith(start))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 100)
      .map(([v]) => v);
  };

  server.registerPrompt(
    PROMPT_NAMES[1],
    {
      title: "Recall what the vault holds on a topic",
      description: "Recall what this vault's memory holds on a topic, following typed relationships, and report it with its freshness, trust and sources.",
      argsSchema: z.object({
        topic: z.string().min(1).describe("What to recall, in a few words or a question."),
        // The SDK looks for the completion inside the optional wrapper, so completable goes on the inner schema.
        entity_type: completable(z.string().describe("Only this entity type, e.g. constraint."), values((c) => c.entity_type)).optional(),
        namespace: completable(z.string().describe("Only this namespace or below it."), values((c) => c.namespace)).optional(),
      }),
    },
    (args) => {
      const [search, get, relate, list] = TOOL_NAMES;
      // A client that fills a prompt's arguments from the words typed after a command (Claude Code does)
      // splits a topic of several words across them, quotes and all: "rate limits" arrives as topic
      // "rate and entity type limits". A filter that names nothing this vault has is part of the topic.
      const unquote = (v: string | undefined) => v?.replace(/^["'\s]+|["'\s]+$/g, "") || undefined;
      const vocab = host.vocabulary();
      const same = (x: string, y: string) => x.toLowerCase() === y.toLowerCase();
      let topic = unquote(args.topic) ?? args.topic;
      let entity_type = unquote(args.entity_type);
      let namespace = unquote(args.namespace);
      if (entity_type && ![...vocab.entity_types, ...host.entityTypes().map((t) => t.name)].some((t) => same(t, entity_type!))) {
        topic = `${topic} ${entity_type}`;
        entity_type = undefined;
      }
      if (namespace && !vocab.namespaces.some((n) => inNamespace(n.toLowerCase(), namespace!.toLowerCase()))) {
        topic = `${topic} ${namespace}`;
        namespace = undefined;
      }
      const scope = [entity_type ? `entity type "${entity_type}"` : "", namespace ? `namespace "${namespace}"` : ""].filter(Boolean).join(" and ");
      const text = [
        `Recall what the MIF memory of the vault "${host.vault().name}" holds about: ${topic}`,
        typedInFull("the topic, apart from a word that names an entity type or a namespace of this vault"),
        scope ? `Keep to ${scope}.` : "",
        "",
        `1. Find the concepts. If the topic names a title or a code, pass it to ${get}. Otherwise use ${search}${scope ? ` with the matching filter, or ${list} to list by those facts` : ""}. If search is unavailable, say so and use ${list}.`,
        `2. For each concept that matters, read its relationship counts, then use ${relate} to follow the types that bear on the topic, incoming as well as outgoing.`,
        `3. Read what you will rely on with ${get}; pass include: ["citations", "provenance"] where the source of a claim matters.`,
        "4. Report what the vault holds. For every claim, name the concept it comes from. Say which concepts are stale, expired or low in trust, and treat those as history, not current fact. Say plainly what the vault does not hold; do not fill gaps from your own knowledge without marking it as yours.",
      ]
        .filter((l) => l !== "")
        .join("\n");
      return { messages: [{ role: "user" as const, content: { type: "text" as const, text } }] };
    },
  );
}
