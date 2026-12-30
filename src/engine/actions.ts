// What the action box offers, and in what order. The plugin supplies the
// loaded ontologies, the presses, the pins, and the time, and runs what is
// chosen.

import type { BaseType } from "./concept";
import type { Corpus } from "./ontology";

export const ACTION_TABS = ["Most used", "Create", "Edit", "Relationships", "Search", "Review", "Ontology", "Export and tools"] as const;
export type ActionTab = (typeof ACTION_TABS)[number];

export interface Action {
  /** Kept with presses and pins: never changed or reused. */
  id: string;
  label: string;
  /** An icon Obsidian carries. */
  icon: string;
  tab: Exclude<ActionTab, "Most used">;
  /** The plugin command it runs. */
  command?: string;
  /** What has to be true first, said when the command cannot run. */
  needs?: string;
  /** The command runs mif-cli, whose own reason for being unavailable comes first. */
  cli?: boolean;
  /** Offered only while developer commands are on. */
  developer?: boolean;
  /** The concept it starts, when it runs no command. */
  type?: { ontology: string; name: string; base: BaseType };
}

const CONCEPT = "Open a MIF concept first.";
const NOTE = "Open a note in a MIF bundle first.";
const REVIEW = "Open a note that is waiting for review first.";

const command = (tab: Action["tab"], id: string, label: string, icon: string, more: Pick<Action, "needs" | "cli" | "developer"> = {}): Action => ({ id, label, icon, tab, command: id, ...more });

/** In the order they are offered until use says otherwise; the first twelve seed Most used. */
export const COMMAND_ACTIONS: readonly Action[] = [
  command("Create", "new-concept", "New concept", "file-plus"),
  command("Create", "convert-note", "Convert note", "file-input", { needs: "Open a note in a MIF bundle that is not yet a complete concept." }),
  command("Relationships", "add-relationship", "Add relationship", "link", { needs: CONCEPT }),
  command("Search", "cli-search", "Semantic search", "search", { cli: true }),
  command("Search", "find-by-property", "Find by property", "filter"),
  command("Search", "nested-base", "Concepts base", "table"),
  command("Edit", "open-properties", "Properties", "sliders-horizontal"),
  command("Review", "open-diagnostics", "Diagnostics", "stethoscope"),
  command("Relationships", "open-related", "Related", "waypoints"),
  command("Relationships", "open-graph", "Relationship graph", "git-fork"),
  command("Review", "open-report", "Bundle report", "list-checks"),
  command("Review", "open-review", "Agent review", "bot"),
  command("Review", "open-freshness", "Freshness", "clock"),
  command("Edit", "add-entity-reference", "Add entity reference", "at-sign", { needs: CONCEPT }),
  command("Edit", "supersede", "Supersede concept", "replace", { needs: CONCEPT }),
  command("Edit", "sync-citations", "Write citations section", "quote", { needs: "Open a concept that has citations first." }),
  command("Edit", "fold-frontmatter-note", "Open or fold frontmatter", "chevrons-down-up", { needs: "Open a concept in Reading view first, or in Live Preview when frontmatter is always folded." }),
  command("Edit", "fold-frontmatter-keep-open", "Keep frontmatter open", "pin", { needs: CONCEPT }),
  command("Edit", "fold-frontmatter-all", "Where frontmatter folds", "list-collapse"),
  command("Edit", "compress", "Compress to summary", "fold-vertical", { needs: "Open an uncompressed concept that has a summary first." }),
  command("Edit", "decompress", "Restore original", "unfold-vertical", { needs: "Open a compressed concept that kept its original content first." }),
  command("Edit", "migrate-legacy", "Migrate 0.1 notes", "arrow-up-circle"),
  command("Relationships", "open-entities", "Entities", "users"),
  command("Relationships", "regenerate-mirror", "Regenerate body relationships", "refresh-cw", { needs: CONCEPT }),
  command("Relationships", "open-gaps", "Relationship gaps", "unlink", { cli: true }),
  command("Relationships", "undo-gaps", "Undo bulk changes", "undo-2", { needs: "Set up a MIF bundle first." }),
  command("Search", "cli-similar", "Find similar concepts", "copy-check", { cli: true, needs: CONCEPT }),
  command("Search", "cli-ingest-note", "Ingest this note", "database", { cli: true, needs: CONCEPT }),
  command("Search", "cli-ingest-bundle", "Ingest this bundle", "database-zap", { cli: true, needs: "Set up a MIF bundle first." }),
  command("Search", "open-coverage", "Vector store coverage", "gauge", { cli: true }),
  command("Search", "cli-prune", "Prune vector store", "eraser", { cli: true, needs: "Set up a MIF bundle first." }),
  command("Search", "cli-verify-index", "Verify vector index", "shield-check", { cli: true, needs: "Set up a MIF bundle first." }),
  command("Search", "cli-build-index", "Build index for current model", "database-zap", { cli: true, needs: "Set up a MIF bundle first." }),
  command("Search", "cli-switch-index", "Switch active index", "arrow-left-right", { cli: true, needs: "Set up a MIF bundle first." }),
  command("Search", "cli-remove-index", "Remove inactive index", "trash-2", { cli: true, needs: "Set up a MIF bundle first." }),
  command("Search", "cli-record-index-model", "Record index model", "tag", { cli: true, needs: "Set up a MIF bundle first." }),
  command("Search", "eval-run", "Run retrieval evaluation", "clipboard-check", { cli: true, needs: "Set up a MIF bundle first." }),
  command("Search", "eval-compare", "Compare evaluation runs", "scale", { needs: "Set up a MIF bundle first." }),
  command("Search", "eval-template", "Create evaluation questions", "file-question", { needs: "Set up a MIF bundle first." }),
  command("Review", "review-promote", "Promote concept", "badge-check", { needs: REVIEW }),
  command("Review", "review-reject", "Reject concept", "trash-2", { needs: REVIEW }),
  command("Review", "roundtrip-check", "Check round trips", "repeat"),
  command("Export and tools", "open-jsonld", "JSON-LD", "braces"),
  command("Export and tools", "export-jsonld-note", "Export note", "file-output", { needs: CONCEPT }),
  command("Export and tools", "export-jsonld-folder", "Export folder", "folder-output", { needs: NOTE }),
  command("Export and tools", "export-jsonld-all", "Export all bundles", "package"),
  command("Ontology", "open-ontology", "Ontology panel", "network"),
  command("Ontology", "download-ontologies", "Download ontologies", "download"),
  command("Export and tools", "reload-bundles", "Reload configuration", "rotate-cw"),
  command("Export and tools", "rescan", "Rescan bundles", "scan-line"),
  command("Export and tools", "remove-access-fields", "Remove access fields", "eraser"),
  command("Export and tools", "write-retrieval-settings", "Write retrieval settings", "file-cog"),
  command("Export and tools", "remove-embedding-blocks", "Remove embedding blocks", "eraser"),
  command("Export and tools", "spike-frontmatter-fidelity", "Spike B: frontmatter", "flask-conical", { developer: true }),
  command("Export and tools", "spike-link-resolution", "Spike C: links", "flask-conical", { developer: true }),
  command("Export and tools", "toggle-mobile-emulation", "Mobile emulation", "smartphone", { developer: true, needs: "This Obsidian cannot emulate mobile." }),
  command("Ontology", "open-ontology-health", "Ontology health", "activity"),
  command("Ontology", "open-ontology-atlas", "Ontology atlas", "map"),
  command("Ontology", "open-ontology-lens", "Ontology lens", "focus"),
  command("Ontology", "open-ontology-diagrams", "Ontology diagrams", "workflow"),
  command("Ontology", "open-ontology-health-tab", "Ontology health in a tab", "activity"),
  command("Ontology", "open-ontology-atlas-tab", "Ontology atlas in a tab", "map"),
  command("Ontology", "open-ontology-lens-tab", "Ontology lens in a tab", "focus"),
  command("Ontology", "open-ontology-diagrams-tab", "Ontology diagrams in a tab", "workflow"),
  command("Ontology", "open-process-diagram", "Process diagram", "git-fork"),
  command("Ontology", "open-process-diagram-tab", "Process diagram in a tab", "git-fork"),
];

const TYPE_ICON: Record<BaseType, string> = { semantic: "lightbulb", episodic: "calendar-clock", procedural: "list-ordered" };

const words = (name: string) => {
  const s = name.replace(/[-_]+/g, " ").trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/**
 * One action for each entity type each loaded ontology defines: ontologies the
 * bundle's concepts use most come first, then the rest by id; types by name.
 */
export function typeActions(corpus: Corpus, used: ReadonlyMap<string, number>): Action[] {
  const n = (id: string) => used.get(id) ?? 0;
  return [...corpus.values()]
    .sort((a, b) => n(b.id) - n(a.id) || a.id.localeCompare(b.id))
    .flatMap((def) => {
      const byName = new Map(def.entityTypes.filter((t) => typeof t.name === "string" && t.name && t.base in TYPE_ICON).map((t) => [t.name, t]));
      return [...byName.values()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((t): Action => ({ id: `type:${def.id}:${t.name}`, label: words(t.name), icon: TYPE_ICON[t.base], tab: "Create", type: { ontology: def.id, name: t.name, base: t.base } }));
    });
}

/** Presses of one action, fading: `score` as it stood at `at`. */
export interface ActionUse {
  score: number;
  at: number;
}
export type ActionUses = Readonly<Record<string, ActionUse>>;

const HALF_LIFE = 30 * 24 * 60 * 60 * 1000;

export const useScore = (u: ActionUse | undefined, now: number): number =>
  u && Number.isFinite(u.score) && Number.isFinite(u.at) ? u.score * 0.5 ** (Math.max(0, now - u.at) / HALF_LIFE) : 0;

/** A press counts one, and half as much for every thirty days since. */
export const pressed = (uses: ActionUses, id: string, now: number): ActionUses => ({ ...uses, [id]: { score: useScore(uses[id], now) + 1, at: now } });

/** Most used first. What has not been used keeps the order given. */
export const byUse = (actions: readonly Action[], uses: ActionUses, now: number): Action[] =>
  actions.map((a) => ({ a, s: useScore(uses[a.id], now) })).sort((x, y) => y.s - x.s).map((x) => x.a);

export interface ActionGroup {
  head?: string;
  actions: Action[];
}

/** One tab's actions. The first holds what is pinned, in the order pinned, then the most used. Entity types are grouped by their ontology. */
export function actionsInTab(tab: ActionTab, actions: readonly Action[], uses: ActionUses, pins: readonly string[], now: number, most = 12): ActionGroup[] {
  if (tab === "Most used") {
    const pinned = pins.flatMap((id) => actions.filter((a) => a.id === id));
    const rest = byUse(actions.filter((a) => !pinned.includes(a)), uses, now);
    return [{ actions: [...pinned, ...rest.slice(0, Math.max(0, most - pinned.length))] }];
  }
  const groups = new Map<string | undefined, Action[]>();
  for (const a of actions) {
    if (a.tab !== tab) continue;
    const key = a.type?.ontology;
    const g = groups.get(key);
    if (g) g.push(a);
    else groups.set(key, [a]);
  }
  return [...groups].map(([head, g]) => ({ head, actions: byUse(g, uses, now) }));
}

const flat = (s: string) => s.toLowerCase().replace(/\s+/g, " ").trim();

/** Whether every word looked for is in the text. */
export const matchesWords = (text: string, query: string): boolean => {
  const t = flat(text);
  return flat(query).split(" ").every((w) => t.includes(w));
};

export const findActions = (actions: readonly Action[], query: string, uses: ActionUses, now: number): Action[] =>
  byUse(actions.filter((a) => matchesWords(`${a.label} ${a.tab} ${a.type ? `${a.type.name} ${a.type.ontology} ${a.type.base}` : ""}`, query)), uses, now);

export interface ConceptRef {
  path: string;
  title: string;
  /** Its entity type, or its base type. */
  kind: string;
}

/** Concepts to open for a search, best first: a title that starts with it, then one that holds it, then a path or type that does. */
export function findConcepts(concepts: readonly ConceptRef[], query: string, most = 20): ConceptRef[] {
  const q = flat(query);
  if (!q) return [];
  const rank = (c: ConceptRef) => (flat(c.title).startsWith(q) ? 0 : matchesWords(c.title, q) ? 1 : 2);
  return concepts
    .filter((c) => matchesWords(`${c.title} ${c.path} ${c.kind} ${words(c.kind)}`, q))
    .map((c) => ({ c, r: rank(c) }))
    .sort((a, b) => a.r - b.r || a.c.title.localeCompare(b.c.title, undefined, { numeric: true }))
    .slice(0, most)
    .map((x) => x.c);
}
