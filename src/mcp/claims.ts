// Two read tools that hold what the vault says to its own sources: lines whose
// figures or dates the concepts they cite do not state, and the lines in other
// concepts that rest on a statement that changed. Both read what documents
// state; neither uses similarity. Results are compact by default: counts by
// concept and by kind of problem, with the lines themselves on request.

import type { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod/v4";
import { CLAIM_PROBLEM_TEXT } from "../engine/claims";
import type { ClaimProblemView, ConceptRef, DependentView, McpHost } from "./host";
import { asOf, cautious, conceptArg, detail, fail, finish, fit, hidden, page, parseAsOf, READ_ONLY, refLine, refSchema, resolveOrFail, responseFormat, suggest, TOOL_NAMES, withLinks, type ToolResult } from "./tools";

export const CLAIM_KINDS = ["figure", "date", "citation-not-linked", "citation-not-listed"] as const;

/** A line is shown up to this many characters. */
const LINE = 240;
/** Concepts named in a compact result. */
const TOP = 10;
/** Dependent lines an edit reports; the rest are counted. */
export const EDIT_DEPENDENTS = 8;

const cut = (s: string) => (s.length > LINE ? `${s.slice(0, LINE).trimEnd()}…` : s);
const inFolder = (path: string, folder: string) => {
  const f = folder.replace(/^\/+|\/+$/g, "");
  return !f || path.startsWith(`${f}/`);
};

/** One dependent line, as text. */
export const dependentLine = (d: DependentView) =>
  `  - ${d.concept.title} [${d.concept.path}], line ${d.line}: "${cut(d.text)}"` +
  `\n    rests on "${cut(d.rests_on)}"${d.shared_figures.length ? `, sharing ${d.shared_figures.join(", ")}` : ""}; ` +
  `${d.via === "cites-changed-concept" ? "it cites the changed concept" : `both cite ${d.shared_sources.map((s) => s.title).join(", ")}`}` +
  `${d.declares.length ? `, and its concept declares ${d.declares.join(", ")} to the changed concept` : ""}.`;

export function registerClaimTools(server: McpServer, host: McpHost): void {
  const vocab = host.vocabulary();
  const [, getConcept, , , , , , checkClaims, listDependents] = TOOL_NAMES;

  server.registerTool(
    checkClaims,
    {
      title: "Check claims against the concepts they cite",
      description:
        "Report the lines of this vault's concepts that say something their cited source does not. A line cites a concept when it links it (a wiki link or a markdown link). " +
        "Every figure (a number with or without a unit, a percentage) and every date such a line states must stand in a passage of a cited concept that shares a content word with the claim; " +
        "ids, link text, URLs, timestamps and file names are not figures, and a line that labels its own arithmetic \"(computed: ...)\" is exempt from the figure test. " +
        "It also reports where a concept's citations and its text disagree: a URL in citations that the text links nowhere, and a URL the text links that citations lacks. " +
        "A line that cites only outside URLs cannot be checked and passes. " +
        "A line whose figures the concepts it links do not state, but which names an outside source by a tag the concept lists with a web address (\"(S3)\" on the line or in a heading over it, with an entry \"S3. Pricing page, https://…\"), cannot be checked either: it is counted as unverifiable, not reported as a problem. Check one concept, several, a namespace, a folder, or the whole vault. " +
        "The result is compact: counts by kind of problem and by concept; pass detail: \"full\" for the lines themselves. " +
        `A reported line is evidence that the wording and its source differ, not proof that the claim is false: read the line and the cited concept with ${getConcept} before changing either. ` +
        "The check reads words and numbers, not meaning, so a claim it passes may still misstate its source.",
      inputSchema: z.object({
        concept: z.union([conceptArg, z.array(z.string().min(1)).min(1).max(50)]).optional().describe("Check only this concept, or these (up to 50): a vault path, an id, a title, or a code in a title. Omit to check every concept the other filters keep."),
        namespace: z.string().optional().describe("Only concepts in this namespace or below it. The examples are namespaces this vault uses.").meta(suggest(vocab.namespaces)),
        folder: z.string().optional().describe("Only concepts in this vault folder or below it. The examples are this vault's top folders.").meta(suggest(vocab.folders)),
        bundle: z.string().optional().describe('Only this bundle root; omit for every bundle. "" is the vault root.').meta(suggest(vocab.bundles)),
        kinds: z.array(z.enum(CLAIM_KINDS)).optional().describe('Only these kinds of problem: "figure" and "date" are lines that state what no cited concept states; "citation-not-linked" and "citation-not-listed" are disagreements between citations and the text.'),
        detail: detail.describe('"compact" (the default) gives counts by kind of problem and the concepts with the most problems; "full" lists each problem with its line, what is not stated, and the concepts it cites.'),
        limit: z.number().int().min(1).default(25).describe('With detail "full": maximum problems to list; at most 100.'),
        offset: z.number().int().min(0).default(0).describe('With detail "full": problems to skip, for the next page.'),
        response_format: responseFormat,
      }),
      outputSchema: z.object({
        checked_concepts: z.number(),
        checked_lines: z.number(),
        by_kind: z.record(z.string(), z.number()),
        by_concept: z.array(z.object({ path: z.string(), title: z.string(), count: z.number() })),
        concepts_with_problems: z.number(),
        unverifiable_lines: z.number(),
        ...page,
        problems: z.array(z.object({ path: z.string(), title: z.string(), kind: z.enum(CLAIM_KINDS), line: z.number().optional(), text: z.string(), missing: z.array(z.string()).optional(), sources: z.array(z.string()).optional() })).optional(),
      }),
      annotations: READ_ONLY,
    },
    (args): ToolResult => {
      const bundles = host.vault().bundles;
      if (args.bundle !== undefined && !bundles.includes(args.bundle)) return fail(`No bundle "${args.bundle}". Bundles in this vault: ${bundles.map((b) => `"${b}"`).join(", ")}.`);
      let paths: string[] | undefined;
      if (args.concept !== undefined) {
        paths = [];
        for (const name of Array.isArray(args.concept) ? args.concept : [args.concept]) {
          const c = resolveOrFail(host, name, new Date());
          if ("content" in c) return c;
          if (!paths.includes(c.path)) paths.push(c.path);
        }
      }
      if (args.namespace !== undefined || args.folder !== undefined || args.bundle !== undefined) {
        const named = paths ? new Set(paths) : undefined;
        paths = host
          .concepts()
          .filter((c) => (!named || named.has(c.path)) && (args.bundle === undefined || c.bundle === args.bundle) && (args.folder === undefined || inFolder(c.path, args.folder)) && (args.namespace === undefined || c.namespace === args.namespace || !!c.namespace?.startsWith(`${args.namespace}/`)))
          .map((c) => c.path);
        if (!paths.length) return fail(`No concept matches the filters given, so nothing was checked. Namespaces in use: ${vocab.namespaces.slice(0, 20).join(", ") || "none"}. Top folders: ${vocab.folders.slice(0, 20).join(", ") || "none"}.`);
      }
      const report = host.claims(paths);
      const wanted = args.kinds ? new Set<string>(args.kinds) : undefined;
      const problems = report.problems.filter((p) => !wanted || wanted.has(p.kind));
      const byKind: Record<string, number> = {};
      const perConcept = new Map<string, { path: string; title: string; count: number }>();
      for (const p of problems) {
        byKind[p.kind] = (byKind[p.kind] ?? 0) + 1;
        const c = perConcept.get(p.concept.path) ?? { path: p.concept.path, title: p.concept.title, count: 0 };
        c.count++;
        perConcept.set(p.concept.path, c);
      }
      const ranked = [...perConcept.values()].sort((a, b) => b.count - a.count || a.path.localeCompare(b.path));
      const full = args.detail === "full";
      const window = full ? problems.slice(args.offset, args.offset + Math.min(args.limit, 100)) : [];
      const head = [
        `Checked ${report.lines} line(s) that cite a concept, in ${report.concepts} concept(s): ${problems.length} problem(s) in ${ranked.length} concept(s)${wanted ? `, of the kinds asked for` : ""}.`,
        problems.length ? `By kind: ${CLAIM_KINDS.filter((k) => byKind[k]).map((k) => `${CLAIM_PROBLEM_TEXT[k]} (${k}) ${byKind[k]}`).join("; ")}.` : "",
        report.unverifiable ? `${report.unverifiable} line(s) rest on an outside source named by tag, which the check cannot read; they are not counted as problems.` : "",
        problems.length ? `${ranked.length > TOP ? `The ${TOP} concepts with the most` : "By concept"}: ${ranked.slice(0, TOP).map((c) => `${c.title} [${c.path}] ${c.count}`).join("; ")}.` : "",
      ];
      const out = fit(window, full ? problems.length : 0, args.offset, false, (items: ClaimProblemView[], p) => {
        const listed = items.map((x) => ({
          path: x.concept.path,
          title: x.concept.title,
          kind: x.kind,
          ...(x.line === undefined ? {} : { line: x.line }),
          text: cut(x.text),
          ...(x.missing ? { missing: x.missing } : {}),
          ...(x.sources ? { sources: x.sources.map((s) => s.path) } : {}),
        }));
        const lines = items.map((x, i) =>
          x.line === undefined
            ? `${p.offset + i + 1}. ${x.concept.title} [${x.concept.path}]: ${CLAIM_PROBLEM_TEXT[x.kind]}: ${x.text}`
            : `${p.offset + i + 1}. ${x.concept.title} [${x.concept.path}], line ${x.line}: states ${x.missing!.join(", ")}, which ${x.kind === "figure" ? "no passage about the same thing in" : "is not stated in"} ${x.sources!.map((s) => `${s.title} [${s.path}]`).join(", ")}${x.kind === "figure" ? " states" : ""}.\n   "${cut(x.text)}"`,
        );
        const notes = [
          full ? "" : problems.length ? `Pass detail: "full" for each line, or concept to check one concept.` : "",
          full && p.has_more ? `More: call again with offset ${p.next_offset}.` : "",
          problems.length ? `Each is evidence that a line and its source differ, not proof the claim is false. Read the cited concept with ${getConcept} before changing either.` : "",
        ];
        return {
          data: { checked_concepts: report.concepts, checked_lines: report.lines, by_kind: byKind, by_concept: ranked.slice(0, full ? 50 : TOP), concepts_with_problems: ranked.length, unverifiable_lines: report.unverifiable, ...p, total_count: problems.length, ...(full ? { problems: listed } : {}) },
          text: [...head, ...lines, ...notes].filter(Boolean).join("\n"),
        };
      });
      const shown = new Set((out.data.problems ?? []).map((x) => x.path));
      return withLinks(finish(out, args.response_format), window.filter((x) => shown.has(x.concept.path)).map((x) => x.concept));
    },
  );

  server.registerTool(
    listDependents,
    {
      title: "List the lines that rest on a statement that changed",
      description:
        "When a statement in a concept is replaced or removed, list the lines in other concepts that rest on it, so they can be brought up to date. " +
        "Give the concept and the old line or lines, as they read before the change. A line in another concept rests on an old line when it cites the same concept as the old line, " +
        "or cites the changed concept itself (or a concept that one supersedes), and shares a figure or date and a content word with the old line, or three content words. " +
        "Lines in concepts that have expired or been superseded are left out unless include_expired is true: they are history and are not corrected. " +
        "Read-only: it changes nothing. Call it before you change or supersede a fact, or after, with the lines that were there. " +
        `The lines are matched by shared citations, figures and words, not by meaning, so each is evidence of a dependency, not proof: read it with ${getConcept} before editing it, and expect that a dependent line worded differently may be missed.`,
      inputSchema: z.object({
        concept: conceptArg.describe("The concept whose statement changed: a vault path, an id, a title, or a code in a title."),
        old_lines: z.array(z.string().min(1).max(2_000)).min(1).max(100).describe("The statement as it read before the change: one line of the concept's text per item, with its links as written, e.g. [\"Throughput is 45 requests per second ([[Load test 2026-03]]).\"]."),
        include_expired: z.boolean().default(false).describe("Also return lines in concepts that have expired, are not yet valid, or have been superseded."),
        limit: z.number().int().min(1).default(25).describe("Maximum lines to return; at most 100."),
        offset: z.number().int().min(0).default(0).describe("Lines to skip, for the next page."),
        as_of: asOf,
        response_format: responseFormat,
      }),
      outputSchema: z.object({
        concept: refSchema,
        ...page,
        concepts: z.number(),
        excluded_expired: z.number(),
        dependents: z.array(
          z.object({
            path: z.string(),
            title: z.string(),
            line: z.number(),
            text: z.string(),
            rests_on: z.string(),
            via: z.enum(["cites-changed-concept", "cites-same-source"]),
            shared_sources: z.array(z.string()),
            shared_figures: z.array(z.string()),
            declares: z.array(z.string()),
            freshness: z.string().optional(),
          }),
        ),
      }),
      annotations: READ_ONLY,
    },
    (args): ToolResult => {
      const at = parseAsOf(args.as_of);
      if (typeof at === "string") return fail(at);
      const c = resolveOrFail(host, args.concept, at);
      if ("content" in c) return c;
      const olds = args.old_lines.flatMap((l) => l.split("\n")).map((l) => l.trim()).filter(Boolean);
      const { kept, excluded } = currentDependents(host, host.dependents(c.path, olds), at, args.include_expired);
      const window = kept.slice(args.offset, args.offset + Math.min(args.limit, 100));
      const total = new Set(kept.map((d) => d.concept.path)).size;
      const out = fit(window, kept.length, args.offset, false, (items, p) => {
        const dependents = items.map((d) => {
          const w = host.weigh(d.concept.path, at);
          return { path: d.concept.path, title: d.concept.title, line: d.line, text: cut(d.text), rests_on: cut(d.rests_on), via: d.via, shared_sources: d.shared_sources.map((s) => s.path), shared_figures: d.shared_figures, declares: d.declares, ...(cautious(w) ? { freshness: w!.freshness } : {}) };
        });
        const text = [
          kept.length
            ? `${kept.length} line(s) in ${total} other concept(s) rest on the ${olds.length} old line(s) of ${refLine(c, false)}:`
            : `No line in another concept rests on the ${olds.length} old line(s) of ${refLine(c, false)}: none cites it or a concept those lines cite while sharing a figure and a word, or three words, with them.`,
          ...items.map(dependentLine),
          excluded ? `${excluded} line(s) in expired or superseded concepts left out; pass include_expired: true to see them.` : "",
          p.has_more ? `More: call again with offset ${p.next_offset}.` : "",
          kept.length ? `Matched by shared citations, figures and words, not by meaning: read each line with ${getConcept} before changing it.` : "",
        ]
          .filter(Boolean)
          .join("\n");
        return { data: { concept: ref(c), ...p, concepts: total, excluded_expired: excluded, dependents }, text };
      });
      const shown = new Set((out.data.dependents as Array<{ path: string }>).map((d) => d.path));
      return withLinks(finish(out, args.response_format), [c, ...window.filter((d) => shown.has(d.concept.path)).map((d) => d.concept)]);
    },
  );
}

const ref = (c: ConceptRef): ConceptRef => ({ ...(c.id ? { id: c.id } : {}), path: c.path, bundle: c.bundle, title: c.title, ...(c.type ? { type: c.type } : {}) });

/** Dependent lines without those in concepts that are history: expired, not yet valid, or superseded by another concept. */
export function currentDependents(host: McpHost, all: DependentView[], at: Date, includeExpired = false): { kept: DependentView[]; excluded: number } {
  if (includeExpired) return { kept: all, excluded: 0 };
  const history = new Map<string, boolean>();
  const isHistory = (path: string) => {
    let h = history.get(path);
    if (h === undefined) {
      h = hidden(host.weigh(path, at)) || host.edges(path).some((e) => e.type === "supersedes" && e.direction === "incoming" && !!e.concept && !hidden(host.weigh(e.concept.path, at)));
      history.set(path, h);
    }
    return h;
  };
  const kept = all.filter((d) => !isHistory(d.concept.path));
  return { kept, excluded: all.length - kept.length };
}
