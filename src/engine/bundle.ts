// Bundle-wide relationship index and the checks that need more than one
// file: mirror sync, declared custom types, relationship metadata, broken
// links, and temporal consistency of derivation edges. Each check is ported
// from MIF's scripts/okf_validate.py; tests compare against its goldens.

import type { Diagnostic } from "./analyze";
import { parseMarkdown, type Frontmatter } from "./convert";
import {
  describeDrift,
  malformedMirrorLines,
  frontmatterRelationships,
  linkTarget,
  mirrorDrift,
  relativeTarget,
  resolveTarget,
  type PropertyDeclaration,
  type Registry,
  type RelType,
  type TargetKind,
} from "./relationships";
import { citationMismatches, ClaimChecker } from "./claims";

export interface BundleConcept {
  /** Bundle-relative path without a leading slash, e.g. "sub/c.md". */
  path: string;
  text: string;
  frontmatter: Frontmatter;
  body: string;
  /** 0-based file line where the body starts. */
  bodyLine: number;
}

export interface Edge {
  from: string;
  /** Index in the source's relationships[]. */
  index: number;
  type: string;
  target: string;
  strength?: number;
  kind: TargetKind;
  /** Bundle path of the target concept, when it exists in the bundle. */
  resolved?: string;
}

export interface BundleIndex {
  concepts: Map<string, BundleConcept>;
  byId: Map<string, string>;
  outgoing: Map<string, Edge[]>;
  incoming: Map<string, Edge[]>;
  registry: Registry;
  /** Every file in the bundle (any extension), bundle-relative. */
  files: Set<string>;
}

export const titleOf = (c: BundleConcept | undefined): string | undefined =>
  c && typeof c.frontmatter.title === "string" ? c.frontmatter.title : undefined;

export function buildIndex(concepts: BundleConcept[], registry: Registry, files: Iterable<string>): BundleIndex {
  const index: BundleIndex = {
    concepts: new Map(concepts.map((c) => [c.path, c])),
    byId: new Map(),
    outgoing: new Map(),
    incoming: new Map(),
    registry,
    files: new Set(files),
  };
  for (const c of concepts) {
    if (typeof c.frontmatter.id === "string") index.byId.set(c.frontmatter.id.toLowerCase(), c.path);
  }
  for (const c of concepts) {
    const edges: Edge[] = [];
    for (const r of frontmatterRelationships(c.frontmatter)) {
      const res = resolveTarget(r.target, c.path);
      let resolved: string | undefined;
      if (res.kind === "path" && index.concepts.has(res.bundlePath!)) resolved = res.bundlePath;
      if (res.kind === "concept-urn") resolved = index.byId.get(res.id!);
      const edge: Edge = { from: c.path, index: r.index, type: r.type, target: r.target, strength: r.strength, kind: res.kind, resolved };
      edges.push(edge);
      if (!resolved) continue;
      // Added to in place: copying the list for each edge is quadratic in how many point at one concept.
      const to = index.incoming.get(resolved);
      if (to) to.push(edge);
      else index.incoming.set(resolved, [edge]);
    }
    index.outgoing.set(c.path, edges);
  }
  return index;
}

/** Link text for a target from the index: its title, if it resolves. */
export function titleForTarget(index: BundleIndex, from: string): (target: string) => string | undefined {
  return (target) => {
    const res = resolveTarget(target, from);
    const path = res.kind === "path" ? res.bundlePath : res.kind === "concept-urn" ? index.byId.get(res.id!) : undefined;
    return path ? titleOf(index.concepts.get(path)) : undefined;
  };
}

// --- dates (okf_validate._parse_created / _is_date_only) ------------------------

const ISO = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?\s*(Z|[+-]\d{2}:?\d{2})?$/;

export function parseCreated(value: unknown): number | null {
  if (typeof value !== "string" || !value) return null;
  const m = ISO.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d, h = "0", mi = "0", s = "0", frac = "0", tz] = m;
  let ms = Date.UTC(+y!, +mo! - 1, +d!, +h, +mi, +s, Math.round(Number(`0.${frac}`) * 1000));
  if (Number.isNaN(ms)) return null;
  if (tz && tz !== "Z") {
    const sign = tz[0] === "-" ? -1 : 1;
    const digits = tz.slice(1).replace(":", "");
    ms -= sign * (Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2))) * 60_000;
  }
  return ms;
}

export const isDateOnly = (value: unknown) => typeof value === "string" && !value.includes("T") && !value.trim().includes(" ");

// --- checks ------------------------------------------------------------------------

const DERIVATION_TYPES = new Set(["derived-from", "supersedes", "cites"]);
const MD_LINK_RE = /\[[^\]]+\]\(([^)]+)\)/g;

function checkProperty(value: unknown, type: PropertyDeclaration["type"]): boolean {
  switch (type) {
    case "string": return typeof value === "string";
    case "boolean": return typeof value === "boolean";
    case "integer": return typeof value === "number" && Number.isInteger(value);
    case "decimal": return typeof value === "number";
    case "date": return typeof value === "string" && isDateOnly(value) && parseCreated(value) !== null;
    case "datetime": return typeof value === "string" && !isDateOnly(value) && parseCreated(value) !== null;
    default: return true;
  }
}

const pyRepr = (v: unknown) =>
  typeof v === "string" ? `'${v}'` : typeof v === "number" && Number.isInteger(v) && !Number.isSafeInteger(v) ? String(v) : JSON.stringify(v);

/** okf_validate._relationship_metadata_errors */
export function metadataErrors(ns: string | undefined, props: PropertyDeclaration[] | undefined, metadata: unknown): string[] {
  if (!metadata || typeof metadata !== "object") return [];
  const errors: string[] = [];
  for (const prop of props ?? []) {
    const key = `${ns}:${prop.name}`;
    if (!(key in (metadata as Record<string, unknown>))) continue;
    const value = (metadata as Record<string, unknown>)[key];
    if (!checkProperty(value, prop.type)) {
      errors.push(`metadata['${key}']: expected type '${prop.type}', got ${pyRepr(value)}`);
      continue;
    }
    if (prop.type === "string" && prop.enum && !prop.enum.includes(value)) {
      errors.push(`metadata['${key}']: ${pyRepr(value)} is not one of the declared enum values ${JSON.stringify(prop.enum)}`);
    }
    if ((prop.type === "integer" || prop.type === "decimal") && prop.range) {
      const [lo, hi] = prop.range;
      if (!((value as number) >= lo && (value as number) <= hi)) {
        errors.push(`metadata['${key}']: ${pyRepr(value)} is outside the declared range [${lo}, ${hi}]`);
      }
    }
  }
  return errors;
}

/** File line of relationships[index] (or of the relationships key). */
export function relationshipLine(c: BundleConcept, index?: number): number | undefined {
  const lines = c.text.split("\n");
  const key = lines.findIndex((l, i) => i < c.bodyLine && /^relationships:/.test(l));
  if (key === -1 || index === undefined) return key === -1 ? undefined : key;
  const indent = lines[key + 1]?.search(/-\s/) ?? -1;
  let seen = -1;
  for (let i = key + 1; i < c.bodyLine; i++) {
    const line = lines[i]!;
    if (/^\S/.test(line)) break;
    if (line.search(/-\s/) === indent && line.slice(0, indent).trim() === "" && ++seen === index) return i;
  }
  return key;
}

/** Index entry for a concept file, or null when it has no parseable frontmatter. */
export function toBundleConcept(path: string, text: string): BundleConcept | null {
  let parsed: { frontmatter: Frontmatter; body: string };
  try {
    parsed = parseMarkdown(text);
  } catch {
    return null;
  }
  const bodyOffset = text.length - parsed.body.length;
  const bodyLine = (text.slice(0, bodyOffset).match(/\n/g) ?? []).length;
  return { path, text, frontmatter: parsed.frontmatter, body: parsed.body, bodyLine };
}

export interface BundleCheckOptions {
  /**
   * Also report lines that state a figure or date the concept they link does not state. These read a link as a
   * citation, which it often is not, so they are asked for; citations the text and frontmatter disagree on are exact
   * and always reported.
   */
  claims?: boolean;
  /** Whether a bundle that this one links to has the concept with this id (§5.3.1). */
  linked?: (id: string) => boolean;
}

/** The declaration of a type that is the inverse of another (§8.1.1), with that type's properties. The inverse of two types has none that hold. */
function inverseType(registry: Registry, token: string): RelType | undefined {
  const of = [...registry.types.values()].filter((t) => t.inverse === token && t.inverse !== t.token);
  return of.length > 1 ? { ...of[0]!, properties: undefined } : of[0];
}

export function bundleDiagnostics(index: BundleIndex, opts: BundleCheckOptions = {}): Map<string, Diagnostic[]> {
  const out = new Map<string, Diagnostic[]>();
  const add = (path: string, d: Diagnostic) => out.set(path, [...(out.get(path) ?? []), d]);
  const { registry } = index;

  for (const c of index.concepts.values()) {
    // (3) mirror sync
    const drift = mirrorDrift(c.frontmatter, c.body);
    if (drift) {
      const heading = c.body.split("\n").findIndex((l) => /^##\s+relationships\s*$/i.test(l.trim()));
      add(c.path, {
        severity: "error",
        code: "mirror-drift",
        message: describeDrift(drift),
        path: ["relationships"],
        line: heading !== -1 ? c.bodyLine + heading : relationshipLine(c),
        fixes: [
          ...(drift.missingInFrontmatter.length ? [{ label: "Add body-only relationships to frontmatter", transform: "mirror-adopt" as const }] : []),
          {
            label: drift.missingInFrontmatter.length
              ? `Regenerate the body mirror from frontmatter (drops ${drift.missingInFrontmatter.length} body-only line${drift.missingInFrontmatter.length > 1 ? "s" : ""})`
              : "Regenerate the body mirror from frontmatter",
            transform: "mirror",
          },
        ],
      });
    }

    for (const line of malformedMirrorLines(c.body)) {
      add(c.path, {
        severity: "error",
        code: "mirror-malformed",
        message: `Damaged relationship line: ${c.body.split("\n")[line]!.trim()}`,
        path: ["relationships"],
        line: c.bodyLine + line,
        fixes: [{ label: "Regenerate the body mirror from frontmatter", transform: "mirror" }],
      });
    }

    for (const edge of index.outgoing.get(c.path) ?? []) {
      // (7) custom types must be declared once the bundle's config declares relationship_types
      if (registry.typesDeclared && edge.type.includes(":")) {
        const declared = registry.types.get(edge.type) ?? inverseType(registry, edge.type);
        if (!declared) {
          add(c.path, {
            severity: "error",
            code: "undeclared-type",
            message: `Relationship type '${edge.type}' is not declared in .mif/config.yaml's relationship_types.`,
            path: ["relationships", edge.index, "type"],
            line: relationshipLine(c, edge.index),
            fixes: [],
          });
        } else {
          // (8) metadata values against declared properties
          const rel = (c.frontmatter.relationships as Array<Record<string, unknown>>)[edge.index];
          for (const msg of metadataErrors(declared.namespace, declared.properties, rel?.metadata)) {
            add(c.path, {
              severity: "error",
              code: "relationship-metadata",
              message: `Relationship '${edge.type}' ${msg}`,
              path: ["relationships", edge.index, "metadata"],
              line: relationshipLine(c, edge.index),
              fixes: [],
            });
          }
        }
      }
      // urn:mif:<uuid> targets that match no concept here, or in a bundle this one links to; a configuration that cannot be used may link to any
      if (edge.kind === "concept-urn" && !edge.resolved && registry.declared !== null && !opts.linked?.(edge.target.trim().slice("urn:mif:".length).toLowerCase())) {
        add(c.path, {
          severity: "warning",
          code: "broken-target",
          message: `No concept in this bundle has id ${edge.target.slice("urn:mif:".length)}.`,
          path: ["relationships", edge.index, "target"],
          line: relationshipLine(c, edge.index),
          fixes: [],
        });
      }
      // (6) a derivation target must not be newer than its source
      if (DERIVATION_TYPES.has(edge.type) && edge.resolved && edge.resolved !== c.path) {
        const target = index.concepts.get(edge.resolved)!;
        const srcRaw = c.frontmatter.created;
        const tgtRaw = target.frontmatter.created;
        const src = parseCreated(srcRaw);
        const tgt = parseCreated(tgtRaw);
        if (src !== null && tgt !== null) {
          const day = (ms: number) => Math.floor(ms / 86_400_000);
          const later = isDateOnly(srcRaw) || isDateOnly(tgtRaw) ? day(tgt) > day(src) : tgt > src;
          if (later) {
            add(c.path, {
              severity: "warning",
              code: "temporal-inconsistency",
              message: `'${edge.type}' target ${edge.target} was created ${String(tgtRaw)}, after this concept (${String(srcRaw)}).`,
              path: ["relationships", edge.index],
              line: relationshipLine(c, edge.index),
              fixes: [],
            });
          }
        }
      }
    }

    // Superseded / conflicting concepts (spec §8.2 Supersedes, ConflictsWith).
    for (const edge of index.incoming.get(c.path) ?? []) {
      const source = index.concepts.get(edge.from);
      const name = (source && typeof source.frontmatter.title === "string" ? source.frontmatter.title : edge.from);
      if (edge.type === "supersedes") {
        add(c.path, { severity: "warning", code: "superseded", message: `Superseded by ${name} (${edge.from}).`, path: [], line: 0, fixes: [] });
      } else if (edge.type === "conflicts-with") {
        add(c.path, { severity: "info", code: "conflict", message: `${name} (${edge.from}) declares a conflict with this concept.`, path: [], line: 0, fixes: [] });
      }
    }
    for (const edge of index.outgoing.get(c.path) ?? []) {
      if (edge.type === "conflicts-with" && edge.resolved) {
        const t = index.concepts.get(edge.resolved);
        const name = t && typeof t.frontmatter.title === "string" ? t.frontmatter.title : edge.resolved;
        add(c.path, { severity: "info", code: "conflict", message: `Conflicts with ${name} (${edge.resolved}).`, path: ["relationships", edge.index], line: relationshipLine(c, edge.index), fixes: [] });
      }
    }

    // (4) broken body links (any markdown link that resolves to a missing .md).
    // Unlike okf_validate, percent-encoding is decoded first (`%20` → space),
    // matching how Obsidian resolves the same link (Spike C).
    const bodyLines = c.body.split("\n");
    bodyLines.forEach((line, i) => {
      for (const m of line.matchAll(MD_LINK_RE)) {
        const res = resolveTarget(m[1]!, c.path);
        if (res.kind === "path" && res.bundlePath!.endsWith(".md") && !index.files.has(res.bundlePath!)) {
          add(c.path, {
            severity: "warning",
            code: "broken-link",
            message: `Broken link → ${m[1]}`,
            path: [],
            line: c.bodyLine + i,
            fixes: [],
          });
        }
      }
    });
  }

  // Citations the text and the frontmatter disagree on and, when asked for, what a line states against the
  // concepts it links. Each is a difference to look at, not a fault in the record, so each is information.
  const checker = new ClaimChecker(index);
  const names = (paths: string[] | undefined) => (paths ?? []).map((p) => titleOf(index.concepts.get(p)) ?? p).join(", ");
  for (const c of index.concepts.values()) {
    for (const p of opts.claims ? checker.concept(c.path).problems : citationMismatches(c.path, c.frontmatter, c.body)) {
      const line = p.line === undefined ? undefined : c.bodyLine + p.line;
      if (p.kind === "figure") {
        add(c.path, { severity: "info", code: "claim-figure-unstated", message: `States ${p.missing!.join(", ")}, which no passage about the same thing in ${names(p.sources)} states.`, path: [], line, fixes: [] });
      } else if (p.kind === "date") {
        add(c.path, { severity: "info", code: "claim-date-unstated", message: `States ${p.missing!.join(", ")}, which ${names(p.sources)} does not state.`, path: [], line, fixes: [] });
      } else if (p.kind === "citation-not-linked") {
        add(c.path, { severity: "info", code: "citation-not-linked", message: `${p.text} is in \`citations\`, and the text links it nowhere.`, path: ["citations"], fixes: [] });
      } else {
        add(c.path, { severity: "info", code: "citation-not-listed", message: `The text links ${p.text}, which \`citations\` does not list.`, path: ["citations"], fixes: [] });
      }
    }
  }
  return out;
}


// --- how targets are written ----------------------------------------------------------

/** "path" is bundle-absolute (/folder/note.md), "relative" is from the note's own folder. */
export type TargetStyle = "path" | "relative";

const tally = (edges: Iterable<Edge>): { path: number; relative: number } => {
  const out = { path: 0, relative: 0 };
  for (const e of edges) if (e.kind === "path") out[e.target.startsWith("/") ? "path" : "relative"]++;
  return out;
};
const bundleTally = new WeakMap<BundleIndex, { path: number; relative: number }>();

/** Every target of the bundle, by how it is written. Counted once for an index. */
function styleCounts(index: BundleIndex): { path: number; relative: number } {
  let all = bundleTally.get(index);
  if (!all) {
    all = { path: 0, relative: 0 };
    for (const edges of index.outgoing.values()) {
      const t = tally(edges);
      all.path += t.path;
      all.relative += t.relative;
    }
    bundleTally.set(index, all);
  }
  return all;
}

/**
 * How a new relationship target is written in the note at `from`. Other tools
 * read targets too, and a bundle that writes them one way may have tools that
 * read only that one: where nine in ten are written alike, that way, also in a
 * note whose few are not. Otherwise as most of the note's own are, or where it
 * has none or as many of each, as most of the bundle's. `otherwise` is for a
 * bundle that shows no preference.
 */
export function targetStyle(index: BundleIndex, from: string, otherwise: TargetStyle = "path"): TargetStyle {
  const all = styleCounts(index);
  const most: TargetStyle = all.relative === all.path ? otherwise : all.relative > all.path ? "relative" : "path";
  const total = all.path + all.relative;
  if (total >= 20 && all[most] >= total * 0.9) return most;
  const own = tally(index.outgoing.get(from) ?? []);
  return own.path === own.relative ? most : own.path > own.relative ? "path" : "relative";
}

/** The target by which the note at `from` names the one at `to`, both bundle paths, in its own style. */
export function styledTarget(index: BundleIndex, from: string, to: string, otherwise: TargetStyle = "path"): string {
  if (targetStyle(index, from, otherwise) === "relative") {
    const target = relativeTarget(from, to);
    // A name such as "urn:x.md" would be read as something other than a path.
    if (resolveTarget(target, from).bundlePath === to) return target;
  }
  return `/${linkTarget(to)}`;
}
