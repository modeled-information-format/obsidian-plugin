// What changed over a period, from the graph alone: concepts that were
// superseded and concepts whose validity ended. No vector store is needed.
// Like catalog.ts, this module is imported by tools.ts and imports from it,
// so those imports are used only inside registerChangeTools.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { inNamespace } from "../engine/namespace";
import { changesBetween, type Change } from "../engine/validity";
import type { ConceptRef, ConceptSummary, McpHost } from "./host";
import { detail, fail, finish, fit, page, READ_ONLY, refLine, refOf, refSchema, responseFormat, suggest, TOOL_NAMES, unknownValue, validityFields, validityFieldsSchema, validityOfWeighing, withLinks, type ToolResult } from "./tools";

/**
 * An instant from an ISO 8601 date or date-time. A date alone is the start of that day in UTC, or its
 * last millisecond when it closes a period, so that "until 2026-06-30" takes in the whole day.
 */
export function parseInstant(name: string, value: string, closing = false): Date | string {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value.trim());
  const d = new Date(dateOnly ? `${value.trim()}T${closing ? "23:59:59.999" : "00:00:00.000"}Z` : value);
  return Number.isNaN(d.getTime()) ? `${name} "${value}" is not a date. Use ISO 8601, for example "2026-06-01" or "2026-06-01T12:00:00Z".` : d;
}

export function registerChangeTools(server: McpServer, host: McpHost): void {
  const vocab = host.vocabulary();
  // A concept named in a change: its identity, the validity dates it states, and its trust.
  const sideSchema = z.object({ ...refSchema.shape, ...validityFieldsSchema });
  server.registerTool(
    TOOL_NAMES[9],
    {
      title: "List what changed since a date",
      description:
        "List what changed in this vault's MIF concepts over a period, oldest first: every concept that was superseded (the old concept, the one that replaced it, and when the replacement took effect), " +
        "then every concept whose validity ended with nothing replacing it in the period. Use it to answer \"what changed since <date>\", and to bring earlier notes or conclusions up to date. " +
        "A supersession is dated by the replacement's validFrom, or failing that when it was recorded or created; an ending by validUntil, or by recordedAt plus ttl. " +
        "It reads the typed relationships and validity dates only, so it needs no vector store, and it does not report edits made to a concept in place. " +
        `Each entry is evidence of what the vault recorded, with both concepts' validity dates and trust; cite the concepts, and read one with ${TOOL_NAMES[1]} (pass as_of to read an old version as it stood). ` +
        `To search for what held on a past date, pass as_of to ${TOOL_NAMES[0]}.`,
      inputSchema: z.object({
        since: z.string().min(1).describe('Start of the period, an ISO 8601 date or date-time, e.g. "2026-06-01". A date alone means the start of that day (UTC).'),
        until: z.string().min(1).optional().describe('End of the period, included; omit for now. A date alone means the end of that day (UTC).'),
        bundle: z.string().optional().describe('Only this bundle root; omit for every bundle. "" is the vault root.').meta(suggest(vocab.bundles)),
        type: z.string().optional().describe('Only changes to concepts of this type: "semantic", "episodic" or "procedural".').meta(suggest(vocab.types)),
        namespace: z.string().optional().describe('Only changes to concepts in this namespace or below it. The examples are namespaces this vault uses.').meta(suggest(vocab.namespaces)),
        entity_type: z.string().optional().describe("Only changes to concepts of exactly this entity type. The examples are the entity types this vault uses.").meta(suggest(vocab.entity_types)),
        folder: z.string().optional().describe("Only changes to concepts in this vault folder or below it. The examples are this vault's top folders.").meta(suggest(vocab.folders)),
        limit: z.number().int().min(1).default(50).describe("Maximum changes to return; at most 200, and a larger number is treated as 200."),
        offset: z.number().int().min(0).default(0).describe("Changes to skip, for the next page."),
        detail,
        response_format: responseFormat,
      }),
      outputSchema: z.object({
        since: z.string(),
        until: z.string(),
        ...page,
        /** How many of all the changes in the period are supersessions, and how many are endings. */
        superseded: z.number(),
        ended: z.number(),
        changes: z.array(
          z.object({
            kind: z.enum(["superseded", "ended"]),
            /** When the replacement took effect, or the validity ended. */
            at: z.string(),
            /** The concept that was replaced, or whose validity ended. */
            from: sideSchema,
            /** The concept that replaced it. */
            to: sideSchema.optional(),
            /** For an ending: validUntil passed, or the ttl ran out. */
            reason: z.enum(["validUntil", "ttl"]).optional(),
            /** For an ending: concepts that supersede it, taking effect outside the period. */
            replaced_by: z.array(sideSchema).optional(),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    async (args): Promise<ToolResult> => {
      const since = parseInstant("since", args.since);
      if (typeof since === "string") return fail(since);
      const until = args.until === undefined ? new Date() : parseInstant("until", args.until, true);
      if (typeof until === "string") return fail(until);
      if (until.getTime() < since.getTime()) return fail(`until (${args.until}) is before since (${args.since}). Give the earlier date as since.`);
      for (const [what, given, valid] of [
        ["concept type", args.type, vocab.types],
        ["entity type", args.entity_type, vocab.entity_types],
      ] as const) {
        const bad = given === undefined ? undefined : unknownValue(what, given, valid);
        if (bad) return bad;
      }
      if (args.bundle !== undefined && !vocab.bundles.includes(args.bundle)) return fail(`No bundle "${args.bundle}". Bundles in this vault: ${vocab.bundles.map((b) => `"${b}"`).join(", ")}.`);
      const full = args.detail === "full";
      const folder = args.folder?.replace(/^\/+|\/+$/g, "");
      const ns = args.namespace?.replace(/\/+$/, "");
      const concepts = new Map<string, ConceptSummary>(host.concepts().map((c) => [c.path, c]));
      const inScope = (path: string | undefined) => {
        const c = path === undefined ? undefined : concepts.get(path);
        if (!c) return false;
        if (args.bundle !== undefined && c.bundle !== args.bundle) return false;
        if (args.type && c.type !== args.type) return false;
        if (ns && !inNamespace(c.namespace, ns)) return false;
        if (args.entity_type && c.entity_type?.toLowerCase() !== args.entity_type.toLowerCase()) return false;
        if (folder && c.path !== folder && !c.path.startsWith(`${folder}/`)) return false;
        return true;
      };
      const inputs = [...concepts.keys()].flatMap((path) => {
        const validity = host.validity(path, until);
        if (!validity) return [];
        const replaces = host.edges(path).flatMap((e) => (e.type === "supersedes" && e.direction === "outgoing" && e.concept ? [e.concept.path] : []));
        return [{ path, validity, replaces }];
      });
      // A supersession is in scope when either concept is; an ending when its concept is.
      const rows = changesBetween(inputs, since.getTime(), until.getTime()).filter((c) => inScope(c.from) || inScope(c.to));
      const side = (path: string) => ({ ...refOf(concepts.get(path)!), ...validityFields(host.weigh(path, until)) });
      const label = (s: ConceptRef & { valid_from?: string; valid_until?: string; recorded_at?: string; trust?: string }) => {
        const facts = [validityOfWeighing(s, !full), s.trust ? `trust ${s.trust}` : ""].filter(Boolean).join(", ");
        return `${refLine(s, full)}${facts ? ` (${facts})` : ""}`;
      };
      const window = rows.slice(args.offset, args.offset + Math.min(args.limit, 200));
      const count = (kind: Change["kind"]) => rows.filter((c) => c.kind === kind).length;
      const period = `${args.since} to ${args.until ?? "now"}`;
      const out = fit(window, rows.length, args.offset, false, (items, p) => {
        const changes = items.map((c) => ({
          kind: c.kind,
          at: c.at,
          from: side(c.from),
          ...(c.to ? { to: side(c.to) } : {}),
          ...(c.reason ? { reason: c.reason } : {}),
          ...(c.replacedBy ? { replaced_by: c.replacedBy.map(side) } : {}),
        }));
        const lines = changes.map((c) => {
          const when = full ? c.at : c.at.slice(0, 10);
          if (c.to) return `- ${when}: ${label(c.to)} superseded ${label(c.from)}`;
          const why = c.reason === "ttl" ? "its ttl ran out" : "validUntil passed";
          const later = c.replaced_by?.length ? `Superseded outside this period by ${c.replaced_by.map((r) => label(r)).join(", ")}.` : "Nothing supersedes it.";
          return `- ${when}: ${label(c.from)} ended (${why}). ${later}`;
        });
        const head = rows.length
          ? `${rows.length} change(s) from ${period}: ${count("superseded")} supersession(s), ${count("ended")} ending(s) with no replacement in the period.`
          : `Nothing was superseded and no validity ended from ${period}${args.bundle !== undefined || args.type || ns || args.entity_type || folder ? " within these filters" : ""}. Edits made to a concept in place are not listed here.`;
        const notes = [
          rows.length ? `In a supersession the first concept is the one that holds from that date; the second is history. Read either with ${TOOL_NAMES[1]}.` : "",
          p.has_more ? `More: call again with offset ${p.next_offset}.` : "",
        ].filter(Boolean);
        return { data: { since: since.toISOString(), until: until.toISOString(), ...p, superseded: count("superseded"), ended: count("ended"), changes }, text: [[head, ...lines].join("\n"), ...notes].join("\n\n") };
      });
      const shown = out.data.changes as Array<{ from: ConceptRef; to?: ConceptRef }>;
      return withLinks(finish(out, args.response_format), shown.flatMap((c) => [c.to, c.from]));
    },
  );
}
