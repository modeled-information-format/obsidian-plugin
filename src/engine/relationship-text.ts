// The relationship types a vault can use, put into words for a tool
// description: each type, what it means in one line, and the entity types it
// joins where an ontology says so. The text is capped, and what the cap
// leaves out is counted.

import { CORE_TYPES } from "./relationships";
import type { Corpus, OntologyDef } from "./ontology";
import { rulesOf, type OntologyRules } from "./ontology-rules";

export interface RelationshipTypeInfo {
  /** The type as written in `relationships[].type`. */
  type: string;
  description?: string;
  /** Entity types allowed at the source and at the target; empty when any type is. */
  from: string[];
  to: string[];
  /** "core" for a MIF core type no ontology describes, else the id of the ontology that declares it, or "bundle configuration". */
  source: string;
}

/** A description of the relationship types is cut to this many characters. */
export const RELATIONSHIP_TEXT_MAX = 1_500;
/** The same list inside an argument's description. */
export const RELATIONSHIP_ARG_TEXT_MAX = 500;
/** One type's meaning is cut to this. */
export const RELATIONSHIP_MEANING_MAX = 90;
/** Entity types named at one end of a relationship type. */
export const RELATIONSHIP_ENDS = 3;

const open = (ends: readonly string[]) => ends.length === 0 || ends.includes("*");
const flat = (text: string) => text.replace(/\s+/g, " ").trim();

/** The first sentence of a description, on one line, cut at RELATIONSHIP_MEANING_MAX. */
export function oneLineMeaning(description: string | undefined): string {
  const text = flat(description ?? "");
  if (!text) return "";
  const sentence = /^(.*?[.!?])(\s|$)/.exec(text)?.[1] ?? text;
  const bare = sentence.replace(/[.!?]+$/, "");
  return bare.length > RELATIONSHIP_MEANING_MAX ? `${bare.slice(0, RELATIONSHIP_MEANING_MAX - 1).trimEnd()}…` : bare;
}

const ends = (list: readonly string[]) => (open(list) ? "any" : `${list.slice(0, RELATIONSHIP_ENDS).join(" or ")}${list.length > RELATIONSHIP_ENDS ? ` or ${list.length - RELATIONSHIP_ENDS} more` : ""}`);

/** One type in words: `requires (widget → part): A widget needs the part`. The ends are left out when both are open. */
export function relationshipTypeText(t: RelationshipTypeInfo): string {
  const joins = open(t.from) && open(t.to) ? "" : ` (${ends(t.from)} → ${ends(t.to)})`;
  const meaning = oneLineMeaning(t.description);
  return `${t.type}${joins}${meaning ? `: ${meaning}` : ""}`;
}

/**
 * The relationship types the given ontologies declare, with the core MIF
 * types none of them describes after them. A type declared by several
 * ontologies is taken from the first in id order that gives it a
 * description, else the first. `extra` are a bundle's own declared types.
 */
export function relationshipTypesOf(corpora: Iterable<Corpus>, extra: readonly RelationshipTypeInfo[] = []): RelationshipTypeInfo[] {
  const out = new Map<string, RelationshipTypeInfo>();
  const defs = new Map<string, { def: OntologyDef; rules: OntologyRules }>();
  for (const corpus of corpora) for (const [id, def] of corpus) if (!defs.has(id)) defs.set(id, { def, rules: rulesOf(corpus) });
  for (const id of [...defs.keys()].sort()) {
    const { def, rules } = defs.get(id)!;
    // An end that this ontology leaves out can be stated by one that it extends (§10.8.7).
    const ends = (type: string, field: "from" | "to") => {
      const list = rules.ends(id, type, field);
      return open(list) ? [] : list;
    };
    for (const [type, decl] of Object.entries(def.relationships ?? {})) {
      const seen = out.get(type);
      if (seen && (seen.description || !decl.description)) continue;
      out.set(type, { type, ...(decl.description ? { description: decl.description } : {}), from: ends(type, "from"), to: ends(type, "to"), source: id });
    }
  }
  for (const t of extra) if (!out.has(t.type)) out.set(t.type, t);
  for (const t of CORE_TYPES) if (!out.has(t.token)) out.set(t.token, { type: t.token, ...(t.description ? { description: t.description } : {}), from: [], to: [], source: "core" });
  return [...out.values()];
}

/**
 * The order the types are described in: those the vault's concepts use
 * first, then the rest, each group by name. The order depends on which
 * types are in use, not on how often, so the text changes only when the
 * ontologies do or a type is used for the first time.
 */
export function orderRelationshipTypes(types: readonly RelationshipTypeInfo[], used: Iterable<string> = []): RelationshipTypeInfo[] {
  const inUse = new Set(used);
  const byName = (a: RelationshipTypeInfo, b: RelationshipTypeInfo) => (a.type < b.type ? -1 : a.type > b.type ? 1 : 0);
  return [...types.filter((t) => inUse.has(t.type)).sort(byName), ...types.filter((t) => !inUse.has(t.type)).sort(byName)];
}

/**
 * The types as one sentence for a description, at most `max` characters:
 * as many as fit, in the order given, then "and n more". When no ontology
 * declares any, it says so and lists the core MIF types.
 */
export function relationshipTypesText(types: readonly RelationshipTypeInfo[], max = RELATIONSHIP_TEXT_MAX): string {
  const fromOntology = types.some((t) => t.source !== "core");
  const lead = fromOntology ? "Relationship types this vault's loaded ontologies and configuration declare, with the MIF core types: " : "No loaded ontology declares relationship types, so the MIF core types apply: ";
  const parts: string[] = [];
  let length = lead.length;
  for (const t of types) {
    const text = relationshipTypeText(t);
    const rest = types.length - parts.length - 1;
    // Room for this one, its separator, and the count of what would still be left out.
    const tail = rest > 0 ? `; and ${rest} more.`.length : 1;
    if (length + text.length + (parts.length ? 2 : 0) + tail > max) break;
    parts.push(text);
    length += text.length + (parts.length > 1 ? 2 : 0);
  }
  const left = types.length - parts.length;
  if (!types.length) return `${lead}none.`;
  return `${lead}${parts.join("; ")}${left ? `${parts.length ? "; and " : ""}${left} more${parts.length ? "" : " (none fits here)"}.` : "."}`;
}
