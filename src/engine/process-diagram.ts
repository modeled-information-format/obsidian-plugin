// A process drawn from its records. A bundle's own ontology decides what its
// process records and their relationships are called, so the bundle's
// configuration names them (`obsidian_mif.process_diagram` in
// `.mif/config.yaml`), and nothing here knows a name.
//
// The model holds what the records state and nothing else. What does not fit
// together is told in words beside the diagram, never repaired in it. Every
// list has a fixed order: the same records give the same text, whatever order
// their files are read in.

import { parseDocument } from "yaml";

import type { BundleConcept, BundleIndex, Edge } from "./bundle";
import { kebab, resolveTarget } from "./relationships";
import { PROCESS_BLOCK, VAULT_BLOCK } from "./retrieval-settings";

export type ElementRole = "step" | "decision" | "event" | "exception" | "other";

export interface ProcessNames {
  /** Entity types. */
  processes: string[];
  steps: string[];
  decisions: string[];
  events: string[];
  exceptions: string[];
  /** Relationship types. */
  contains: string[];
  order: string[];
  exceptionLinks: string[];
  describedBy: string[];
  /** Where a decision states its branches: the list, and the keys of one entry. */
  branches?: { attribute: string; label: string; target: string; condition?: string; default?: string };
  /** Entity attributes whose value is written below the name of an element. */
  details: string[];
}

export interface ProcessElement {
  /** Its place in the drawing's order: "n1" is the first. */
  id: string;
  path: string;
  name: string;
  role: ElementRole;
  entityType?: string;
  /** Values of the attributes named under `details`. */
  details: string[];
}

export interface ProcessLink {
  /** Element ids. */
  from: string;
  to: string;
  type: string;
  form: "order" | "exception" | "other";
  /** For a link that a branch takes: the label and the condition of each such branch. */
  branches: string[];
}

export interface OutwardLink {
  /** The element, or undefined for a link of the process itself. */
  from?: string;
  type: string;
  target: string;
  /** Bundle path of the target, when it is in the bundle. */
  path?: string;
  name: string;
  /** The branches of a shared decision that take it into another process. */
  branches?: string[];
}

/** The branches of an outward relationship, as text behind its target. */
export const branchNote = (l: OutwardLink): string => (l.branches?.length ? ` (${l.branches.join(" / ")})` : "");

export interface ProcessModel {
  path: string;
  name: string;
  elements: ProcessElement[];
  links: ProcessLink[];
  /** Processes that describe a step. */
  subprocesses: OutwardLink[];
  /** Relationships between the process and its elements that are not "contains"; the frame stands for the process. */
  framed: OutwardLink[];
  /** Other relationships that lead out of the process. */
  outward: OutwardLink[];
  /** What the records leave open or state twice, one sentence each. */
  problems: string[];
}

/** A section with invented names, for the messages that ask for one. */
export const PROCESS_EXAMPLE = [
  `${VAULT_BLOCK}:`,
  `  ${PROCESS_BLOCK}:`,
  "    processes: [workflow]        # entity types",
  "    steps: [work-step]",
  "    decisions: [crossing]",
  "    events: [signal]",
  "    exceptions: [detour]",
  "    contains: [holds-part]       # relationship types",
  "    order: [goes-to]",
  "    exception_links: [leaves-from, returns-to]",
  "    described_by: [explained-in]",
  "    branches:                    # where a decision states its branches",
  "      attribute: ways",
  "      label: name",
  "      condition: when",
  "      target: leads_to           # the entity_id of the next element",
  "      default: otherwise",
].join("\n");

const LISTS = {
  processes: "processes", steps: "steps", decisions: "decisions", events: "events", exceptions: "exceptions",
  contains: "contains", order: "order", exception_links: "exceptionLinks", described_by: "describedBy", details: "details",
} as const;
const LINK_LISTS = ["contains", "order", "exception_links", "described_by"] as const;
const REQUIRED = ["processes", "contains", "order"] as const;
const BRANCH_KEYS = ["attribute", "label", "target", "condition", "default"] as const;
const BRANCH_REQUIRED = ["attribute", "label", "target"] as const;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const isName = (v: unknown): v is string => typeof v === "string" && !!v.trim();

export interface ProcessSettings {
  /** Undefined when no diagram can be drawn with what the section says. */
  names?: ProcessNames;
  problems: Array<{ path: string; message: string }>;
}

/** Whether a bundle's configuration has the section at all. */
export const hasProcessSettings = (vaultBlock: unknown): boolean => isRecord(vaultBlock) && vaultBlock[PROCESS_BLOCK] !== undefined && vaultBlock[PROCESS_BLOCK] !== null;

/** Reads the section from `obsidian_mif` of a bundle's configuration, as it was read. */
export function processSettings(vaultBlock: unknown): ProcessSettings {
  const at = `/${VAULT_BLOCK}/${PROCESS_BLOCK}`;
  const problems: ProcessSettings["problems"] = [];
  const say = (key: string, message: string) => problems.push({ path: key ? `${at}/${key}` : at, message });
  const block = isRecord(vaultBlock) ? vaultBlock[PROCESS_BLOCK] : undefined;
  if (block === undefined || block === null) {
    say("", "is not there, so nothing says which records are a process");
    return { problems };
  }
  if (!isRecord(block)) {
    say("", "must be a map of names");
    return { problems };
  }
  const names: ProcessNames = { processes: [], steps: [], decisions: [], events: [], exceptions: [], contains: [], order: [], exceptionLinks: [], describedBy: [], details: [] };
  for (const [key, value] of Object.entries(block)) {
    if (key === "branches") continue;
    if (!Object.hasOwn(LISTS, key)) {
      say(key, `is not a key this plugin reads here; it reads ${[...Object.keys(LISTS), "branches"].join(", ")}`);
    } else if (!Array.isArray(value) || !value.every(isName)) {
      say(key, "must be a list of names");
    } else {
      // Relationship types are compared in the one spelling that the index holds them in.
      const links = (LINK_LISTS as readonly string[]).includes(key);
      names[LISTS[key as keyof typeof LISTS]] = value.map((name: string) => (links ? kebab(name.trim()) : name.trim()));
    }
  }
  for (const key of REQUIRED) if (!names[key].length && !problems.some((p) => p.path === `${at}/${key}`)) say(key, "must name at least one type");
  // One name in two lists would leave it to chance how a record is drawn.
  for (const group of [["processes", "steps", "decisions", "events", "exceptions"], LINK_LISTS] as const) {
    const held = new Map<string, string>();
    for (const key of group) {
      for (const name of names[LISTS[key]]) {
        const other = held.get(name);
        if (other) say(key, `names '${name}', which ${other === key ? "is there twice" : `${other} names too`}`);
        held.set(name, key);
      }
    }
  }
  const { branches } = block;
  if (branches !== undefined) {
    if (!isRecord(branches)) say("branches", "must be a map");
    else {
      for (const [key, value] of Object.entries(branches)) {
        if (!(BRANCH_KEYS as readonly string[]).includes(key)) say(`branches/${key}`, `is not a key this plugin reads here; it reads ${BRANCH_KEYS.join(", ")}`);
        else if (!isName(value)) say(`branches/${key}`, "must be a name");
      }
      for (const key of BRANCH_REQUIRED) if (branches[key] === undefined) say(`branches/${key}`, "is missing");
      names.branches = branches as unknown as ProcessNames["branches"];
    }
  }
  return problems.length ? { problems } : { names, problems };
}

const entityOf = (c: BundleConcept | undefined): Record<string, unknown> => (isRecord(c?.frontmatter.entity) ? c.frontmatter.entity : {});
const typeOf = (c: BundleConcept | undefined): string | undefined => {
  const type = entityOf(c).entity_type;
  return typeof type === "string" ? type : undefined;
};
const nameOf = (c: BundleConcept): string => {
  const given = [entityOf(c).name, c.frontmatter.title].find(isName);
  return given?.trim() ?? c.path.split("/").pop()!.replace(/\.md$/, "");
};
/** `value` as YAML reads it, with each number and yes or no spelled as in `raw`, where nothing but text was read. */
function spelled(value: unknown, raw: unknown): unknown {
  if (Array.isArray(value)) return value.map((v, i) => spelled(v, Array.isArray(raw) ? raw[i] : undefined));
  if (isRecord(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, spelled(v, isRecord(raw) ? raw[k] : undefined)]));
  if (typeof value !== "number" && typeof value !== "boolean" && typeof value !== "bigint") return value;
  return typeof raw === "string" ? raw : String(value);
}

/**
 * The entity with each value as its author wrote it: YAML reads an unquoted
 * Yes as true and 3.0 as 3, and a diagram has to say "Yes" and "3.0".
 */
function writtenEntity(c: BundleConcept): Record<string, unknown> {
  const block = c.text.split("\n").slice(1, c.bodyLine).join("\n").replace(/^---\s*$[\s\S]*/m, "");
  const raw: unknown = parseDocument(block, { schema: "failsafe", logLevel: "silent" }).toJS();
  return spelled(entityOf(c), isRecord(raw) ? raw.entity : undefined) as Record<string, unknown>;
}
/** What a diagram calls a record. */
export { nameOf as recordName };
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * Names in the section that no record of the bundle uses, where a process
 * cannot do without one: most likely a slip. That a bundle has no exception,
 * or no step that another process describes, is no fault and is not told.
 */
export function unusedNames(index: BundleIndex, names: ProcessNames): string[] {
  const types = new Set([...index.concepts.values()].map(typeOf));
  const links = new Set([...index.outgoing.values()].flatMap((list) => list.map((e) => e.type)));
  const kinds = ["steps", "decisions", "events", "exceptions"] as const;
  const noElement = !kinds.some((key) => names[key].some((name) => types.has(name)));
  const missing = (keys: ReadonlyArray<keyof typeof LISTS>, held: Set<string | undefined>, what: string) =>
    keys.flatMap((key) => names[LISTS[key]].filter((name) => !held.has(name)).map((name) => `${PROCESS_BLOCK}/${key} names the ${what} '${name}', and no record of this bundle has it.`));
  return [...missing(noElement ? ["processes", ...kinds] : ["processes"], types, "entity type"), ...missing(["contains", "order"], links, "relationship type"), ...unusedBranchKeys(index, names)];
}

/** The keys under "branches" without which every condition would be missing from the drawing in silence. */
function unusedBranchKeys(index: BundleIndex, names: ProcessNames): string[] {
  const { branches } = names;
  const decisions = [...index.concepts.values()].filter((c) => names.decisions.includes(typeOf(c) ?? ""));
  if (!branches || !decisions.length) return [];
  const lists = decisions.map((c) => entityOf(c)[branches.attribute]).filter((v) => v !== undefined);
  if (!lists.length) return [`${PROCESS_BLOCK}/branches/attribute names '${branches.attribute}', and no decision of this bundle has it.`];
  const { condition } = branches;
  if (condition === undefined || lists.flat().some((b) => isRecord(b) && Object.hasOwn(b, condition))) return [];
  return [`${PROCESS_BLOCK}/branches/condition names '${condition}', and no branch in this bundle has it.`];
}

/** The process records of a bundle, by path. */
export function processPaths(index: BundleIndex, names: ProcessNames): string[] {
  return [...index.concepts.values()].filter((c) => names.processes.includes(typeOf(c) ?? "")).map((c) => c.path).sort(byText);
}

/** The processes that a record belongs to: itself, or each one that contains it. */
export function processesOf(index: BundleIndex, names: ProcessNames, path: string): string[] {
  const all = new Set(processPaths(index, names));
  if (all.has(path)) return [path];
  const holders = (index.incoming.get(path) ?? []).filter((e) => names.contains.includes(e.type) && all.has(e.from));
  return [...new Set(holders.map((e) => e.from))].sort(byText);
}

interface Branch {
  text: string;
  target: string;
}

/** The branches that a decision states. An entry that is no map, or lacks a label or a target, is told in `problems`. */
function branchesOf(c: BundleConcept, names: ProcessNames, problems: string[]): Branch[] {
  const keys = names.branches;
  const list = keys ? writtenEntity(c)[keys.attribute] : undefined;
  const read = keys ? entityOf(c)[keys.attribute] : undefined;
  if (!keys || list === undefined) return [];
  if (!Array.isArray(list)) {
    problems.push(`'${nameOf(c)}' has no list of branches in '${keys.attribute}'.`);
    return [];
  }
  const out: Branch[] = [];
  list.forEach((entry: unknown, i) => {
    const label = isRecord(entry) ? entry[keys.label] : undefined;
    const target = isRecord(entry) ? entry[keys.target] : undefined;
    if (!isRecord(entry) || !isName(label) || !isName(target)) {
      problems.push(`Branch ${i + 1} of '${nameOf(c)}' has no ${isName(label) ? "target" : "label"}.`);
      return;
    }
    const plain = label.trim();
    const condition = keys.condition ? entry[keys.condition] : undefined;
    if (condition && typeof condition !== "string") problems.push(`The condition of the branch '${plain}' of '${nameOf(c)}' is not text.`);
    const same: unknown = Array.isArray(read) ? read[i] : undefined;
    const isDefault = !!keys.default && isRecord(same) && same[keys.default] === true;
    const parts = [plain, ...(isName(condition) ? [condition.trim()] : []), ...(isDefault ? ["otherwise"] : [])];
    out.push({ text: parts[1] === undefined ? plain : `${plain}: ${parts.slice(1).join("; ")}`, target: target.trim() });
  });
  return out;
}

/** The process at `path`, as its records state it. */
export function processModel(index: BundleIndex, names: ProcessNames, path: string): ProcessModel | undefined {
  const process = index.concepts.get(path);
  if (!process) return undefined;
  const problems: string[] = [];
  const model: ProcessModel = { path, name: nameOf(process), elements: [], links: [], subprocesses: [], framed: [], outward: [], problems };
  // A record's relationships, without a repeated one and one that has no target.
  const stated = new Map<string, Edge[]>();
  const outgoing = (from: string): Edge[] => {
    const known = stated.get(from);
    if (known) return known;
    const seen = new Set<string>();
    const list = (index.outgoing.get(from) ?? []).filter((e) => {
      const name = nameOf(index.concepts.get(from)!);
      // Two places in one document are two targets.
      const place = e.target.includes("#") ? e.target.slice(e.target.indexOf("#")) : "";
      const key = `${e.type}\n${e.resolved ? `${e.resolved}${place}` : e.target}`;
      if (e.kind === "empty") problems.push(`'${name}' states the relationship '${e.type}' ${place ? `to '${place}', which names no record` : "without a target"}.`);
      else if (seen.has(key)) problems.push(`'${name}' states the relationship '${e.type}' to '${e.resolved ? nameOf(index.concepts.get(e.resolved)!) : e.target}' more than once.`);
      else {
        seen.add(key);
        return true;
      }
      return false;
    });
    stated.set(from, list);
    return list;
  };
  const isFile = (e: Edge) => {
    const at = resolveTarget(e.target, e.from).bundlePath;
    return at !== undefined && index.files.has(at);
  };

  // Two processes may share an element: a relationship between two elements of another process belongs there.
  const holders = (at: string) =>
    (index.incoming.get(at) ?? []).filter((e) => names.contains.includes(e.type) && e.from !== path && names.processes.includes(typeOf(index.concepts.get(e.from)) ?? "")).map((e) => e.from);
  const elsewhere = (e: Edge) => e.resolved !== undefined && holders(e.from).some((p) => holders(e.resolved!).includes(p));
  const entityIds = new Map<string, string | undefined>();
  const entityIdOf = (at: string) => {
    if (!entityIds.has(at)) {
      const id = writtenEntity(index.concepts.get(at)!).entity_id;
      entityIds.set(at, isName(id) ? id.trim() : undefined);
    }
    return entityIds.get(at);
  };
  // So does a branch of a shared decision that follows such a relationship.
  const branchElsewhere = (at: string, entityId: string) => outgoing(at).find((e) => names.order.includes(e.type) && elsewhere(e) && entityIdOf(e.resolved!) === entityId)?.resolved;

  // Its elements, in the order in which the process names them.
  const held: string[] = [];
  for (const e of outgoing(path)) {
    if (!names.contains.includes(e.type)) continue;
    if (!e.resolved) problems.push(`'${model.name}' contains ${e.target}, which is ${isFile(e) ? "no MIF record" : "not in this bundle"}.`);
    else if (e.resolved === path) problems.push(`'${model.name}' contains itself.`);
    else if (!held.includes(e.resolved)) held.push(e.resolved);
  }
  if (!held.length) problems.push(`'${model.name}' contains no element.`);
  const inside = new Set(held);

  // Each decision's branches, by the element that each leads to.
  const taken = new Map<string, Map<string, string[]>>();
  const lost = new Map<string, Branch[]>();
  const away = new Map<string, Map<string, string[]>>();
  const byEntityId = new Map<string, string[]>();
  for (const at of held) {
    const id = entityIdOf(at);
    if (id !== undefined) byEntityId.set(id, [...(byEntityId.get(id) ?? []), at]);
  }
  const roles = new Map(held.map((at) => [at, roleOf(typeOf(index.concepts.get(at)), names)]));
  for (const at of held) {
    if (roles.get(at) !== "decision") continue;
    const to = new Map<string, string[]>();
    for (const branch of branchesOf(index.concepts.get(at)!, names, problems)) {
      const found = byEntityId.get(branch.target) ?? [];
      if (found.length === 1) to.set(found[0]!, [...(to.get(found[0]!) ?? []), branch.text]);
      else {
        lost.set(at, [...(lost.get(at) ?? []), branch]);
        const other = found.length ? undefined : branchElsewhere(at, branch.target);
        if (other !== undefined) {
          const outside = away.get(at) ?? new Map<string, string[]>();
          away.set(at, outside.set(other, [...(outside.get(other) ?? []), branch.text]));
        } else problems.push(`The branch '${branch.text}' of '${nameOf(index.concepts.get(at)!)}' leads to '${branch.target}', which is the entity_id of ${found.length ? "more than one element" : "no element of this process"}.`);
      }
    }
    taken.set(at, to);
  }

  const order = drawingOrder(held, (at) => {
    const next = outgoing(at).filter((e) => names.order.includes(e.type) && e.resolved && inside.has(e.resolved)).map((e) => e.resolved!);
    // A decision's branches come in the order in which it states them.
    const stated = [...(taken.get(at)?.keys() ?? [])].filter((to) => next.includes(to));
    return [...new Set([...stated, ...next])];
  });
  const ids = new Map(order.map((at, i) => [at, `n${i + 1}`]));
  for (const at of order) {
    const c = index.concepts.get(at)!;
    const entity = names.details.length ? writtenEntity(c) : {};
    const details = names.details.map((key) => entity[key]).filter(isName).map((v) => v.trim());
    model.elements.push({ id: ids.get(at)!, path: at, name: nameOf(c), role: roles.get(at)!, entityType: typeOf(c), details });
    if (roles.get(at) === "other") problems.push(`'${nameOf(c)}' ${typeOf(c) ? `has the entity type '${typeOf(c)}', which ${PROCESS_BLOCK} does not name` : "has no entity type"}.`);
  }

  for (const at of order) linksOf(at);
  function linksOf(at: string): void {
    const name = nameOf(index.concepts.get(at)!);
    const drawn: ProcessLink[] = [];
    for (const e of outgoing(at)) {
      const to = e.resolved && ids.get(e.resolved);
      if (!to || names.describedBy.includes(e.type)) {
        leadsOut(e, ids.get(at));
        continue;
      }
      if (drawn.some((l) => l.type === e.type && l.to === to)) {
        problems.push(`'${name}' states the relationship '${e.type}' to '${nameOf(index.concepts.get(e.resolved!)!)}' more than once.`);
        continue;
      }
      const form = names.order.includes(e.type) ? "order" : names.exceptionLinks.includes(e.type) ? "exception" : "other";
      const branches = form === "order" ? (taken.get(at)?.get(e.resolved!) ?? []) : [];
      drawn.push({ from: ids.get(at)!, to, type: e.type, form, branches });
    }
    const rank = (l: ProcessLink) => Number(l.to.slice(1));
    model.links.push(...drawn.sort((a, b) => rank(a) - rank(b) || byText(a.type, b.type)));
    const branches = taken.get(at);
    if (!branches) return;
    for (const [to, texts] of branches) {
      if (drawn.some((l) => l.form === "order" && l.to === ids.get(to))) continue;
      for (const text of texts) problems.push(`The branch '${text}' of '${name}' leads to '${nameOf(index.concepts.get(to)!)}', and no relationship does.`);
    }
    if (!branches.size && !lost.has(at)) return;
    for (const l of drawn) if (l.form === "order" && !l.branches.length) problems.push(`'${name}' leads to '${model.elements.find((el) => el.id === l.to)!.name}', and no branch does.`);
  }

  function leadsOut(e: Edge, from?: string): void {
    const c = e.resolved ? index.concepts.get(e.resolved) : undefined;
    const link: OutwardLink = { ...(from ? { from } : {}), type: e.type, target: e.target, ...(c ? { path: c.path } : {}), name: c ? nameOf(c) : e.target };
    const branches = c && from && names.order.includes(e.type) ? away.get(e.from)?.get(c.path) : undefined;
    if (branches) link.branches = branches;
    const within = c && (from ? c.path === path : inside.has(c.path));
    (names.describedBy.includes(e.type) ? model.subprocesses : within ? model.framed : model.outward).push(link);
    const source = from ? model.elements.find((el) => el.id === from)!.name : model.name;
    // An entity can be told by its identifier alone, and an address is outside every bundle.
    const looked = (e.kind === "path" || e.kind === "concept-urn") && !c && !isFile(e);
    if (looked) problems.push(`'${source}' has the relationship '${e.type}' to ${e.target}, which is not in this bundle.`);
    else if (from && !elsewhere(e) && (names.order.includes(e.type) || names.exceptionLinks.includes(e.type))) problems.push(`'${source}' has the relationship '${e.type}' to '${link.name}', which is no element of this process.`);
  }
  for (const e of outgoing(path)) if (!names.contains.includes(e.type)) leadsOut(e);
  for (const list of [model.subprocesses, model.framed, model.outward]) {
    const rank = (l: OutwardLink) => (l.from ? Number(l.from.slice(1)) : 0);
    list.sort((a, b) => rank(a) - rank(b) || byText(a.type, b.type) || byText(a.name, b.name) || byText(a.target, b.target));
  }

  // Records that take part in the flow, and that the process does not contain.
  for (const at of order) {
    const from = (index.incoming.get(at) ?? []).filter((e) => !inside.has(e.from) && [...names.order, ...names.exceptionLinks].includes(e.type) && !elsewhere(e));
    for (const e of from.sort((a, b) => byText(a.from, b.from) || byText(a.type, b.type))) {
      problems.push(`'${nameOf(index.concepts.get(e.from)!)}' has the relationship '${e.type}' to '${nameOf(index.concepts.get(at)!)}', and is no element of this process.`);
    }
  }
  model.problems = [...new Set(problems)];
  return model;
}

function roleOf(type: string | undefined, names: ProcessNames): ElementRole {
  if (!type) return "other";
  if (names.steps.includes(type)) return "step";
  if (names.decisions.includes(type)) return "decision";
  if (names.events.includes(type)) return "event";
  return names.exceptions.includes(type) ? "exception" : "other";
}

/** `held` as the flow runs: from what nothing leads to, each element before what follows it; what is left after that in its own order. */
function drawingOrder(held: string[], next: (at: string) => string[]): string[] {
  const follows = new Set(held.flatMap((at) => next(at).filter((to) => to !== at)));
  const starts = held.filter((at) => !follows.has(at) && next(at).length);
  const out = new Set<string>();
  for (const start of [...starts, ...held]) {
    const queue = [start];
    for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
      if (out.has(at)) continue;
      out.add(at);
      queue.push(...next(at));
    }
  }
  return [...out];
}

// --- text --------------------------------------------------------------------------

/**
 * Text for a quoted Mermaid label. Every character that Mermaid, or the
 * Markdown it reads in labels, could take as syntax is written as its code.
 */
export function mermaidText(text: string): string {
  const code = (c: string) => `#${c.codePointAt(0)};`;
  return text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/["#;:<>&|\\`*_~[\]{}$@=]|%(?=%)|^[-+]|^\d+(?=[.)])|\/\//g, (c) => (/^\d/.test(c) ? `${code(c[0]!)}${c.slice(1)}` : [...c].map(code).join("")));
}

const SHAPES: Record<ElementRole, readonly [string, string]> = {
  step: ["[", "]"],
  decision: ["{", "}"],
  event: ["([", "])"],
  exception: ["{{", "}}"],
  other: ["[/", "/]"],
};
const ARROWS: Record<ProcessLink["form"], string> = { order: "-->", exception: "-.->", other: "--o" };

/** The process as the text of a Mermaid flowchart. */
export function processMermaid(model: ProcessModel): string {
  const described = new Map<string, string[]>();
  for (const s of model.subprocesses) if (s.from) described.set(s.from, [...(described.get(s.from) ?? []), s.name]);
  // Without its own direction, Mermaid turns what is in a frame sideways.
  const out = ["flowchart TB", `  subgraph process["${mermaidText(model.name)}"]`, "    direction TB"];
  for (const el of model.elements) {
    const lines = [el.name, ...el.details, ...(el.role === "other" && el.entityType ? [el.entityType] : []), ...(described.get(el.id) ?? []).map((name) => `Described in ${name}`)];
    const [open, close] = described.has(el.id) && el.role === "step" ? ["[[", "]]"] : SHAPES[el.role];
    out.push(`    ${el.id}${open}"${lines.map(mermaidText).join("<br/>")}"${close}`);
  }
  for (const l of model.links) {
    const lines = l.form === "order" ? l.branches : [l.type];
    out.push(`    ${l.from} ${ARROWS[l.form]}${lines.length ? `|"${lines.map(mermaidText).join("<br/>")}"|` : ""} ${l.to}`);
  }
  out.push("  end");
  return out.join("\n");
}

const FORMS: ReadonlyArray<readonly [(m: ProcessModel) => boolean, string]> = [
  [(m) => m.elements.some((e) => e.role === "step"), "Box: a step."],
  [(m) => m.subprocesses.some((s) => m.elements.some((e) => e.id === s.from && e.role === "step")), "Box with double sides: a step that another process describes."],
  [(m) => m.elements.some((e) => e.role === "decision"), "Diamond: the flow splits or joins."],
  [(m) => m.elements.some((e) => e.role === "event"), "Rounded box: an event."],
  [(m) => m.elements.some((e) => e.role === "exception"), "Hexagon: an exception."],
  [(m) => m.elements.some((e) => e.role === "other"), "Slanted box: an element of another type, which is written in it."],
  [(m) => m.links.some((l) => l.form === "order"), "Arrow: what comes next. On a branch, the words give its label and its condition."],
  [(m) => m.links.some((l) => l.form === "exception"), "Dotted arrow: a relationship of an exception, with its type."],
  [(m) => m.links.some((l) => l.form === "other"), "Line that ends in a circle: any other relationship between two elements, with its type."],
];

/** What each form in this diagram means, in a fixed order. */
export const processLegend = (model: ProcessModel): string[] => FORMS.filter(([used]) => used(model)).map(([, text]) => text);

// Obsidian reads more than Markdown: $ is math, ~~ strikes out, == highlights and %% hides. Those become references.
const plain = (text: string) =>
  text
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\`*_[\]<>|#&]/g, "\\$&")
    .replace(/[$~=%]/g, (c) => `&#${c.charCodeAt(0)};`)
    .replace(/^(\d+)([.)])/, "$1\\$2")
    .replace(/^[-+]/, "\\$&");

/** The diagram with everything that belongs below it, as Markdown. */
export function processMarkdown(model: ProcessModel): string {
  const named = new Map(model.elements.map((e) => [e.id, e.name]));
  const row = (l: OutwardLink) => `- ${plain((l.from && named.get(l.from)) ?? model.name)}: ${plain(l.type)} ${plain(`${l.name}${branchNote(l)}`)}`;
  const section = (title: string, lines: string[]) => (lines.length ? ["", `## ${title}`, "", ...lines] : []);
  return [
    `# ${plain(model.name)}`,
    "",
    "```mermaid",
    processMermaid(model),
    "```",
    ...section("What the forms mean", processLegend(model).map((text) => `- ${text}`)),
    ...section("Described by another process", model.subprocesses.map(row)),
    ...section("Relationships between the process and its elements", model.framed.map(row)),
    ...section("Relationships that lead out of the process", model.outward.map(row)),
    ...section("What does not fit together", model.problems.map((text) => `- ${plain(text)}`)),
    "",
  ].join("\n");
}
