import { ONTOLOGY_SCOPES, type OntologyScope } from "./engine/retrieval-settings";
import { FOLD_MODES, type FoldMode } from "./frontmatterFold";

export type SyncMode = "observe" | "sync";

export type NestedMode = "fields" | "hide" | "off";

/**
 * The settings of this device, saved in the plugin's data.json. The ones that change what search, similarity,
 * freshness, ingest and access tracking return (RETRIEVAL_KEYS in engine/retrieval-settings.ts) may also be set
 * in a bundle's .mif/config.yaml, which wins: read those through MifManager.retrieval, never from here.
 */
export interface MifSettings {
  /** Both stamp `modified` once you leave a concept you edited. Observe otherwise validates and fixes on request; Sync also keeps the mirrored sections in step. */
  mode: SyncMode;
  /** Vault-relative bundle roots; "" is the vault root. Longest match wins. */
  bundleRoots: string[];
  /** Vault-relative folders never treated as MIF, even inside a bundle. */
  excludedFolders: string[];
  showDevCommands: boolean;
  /** Download ontologies a bundle needs from mif-spec.dev (cached; verified by sha256). */
  downloadOntologies: boolean;
  /** Ontology used for namespace hints when a concept declares none. */
  defaultOntology: string;
  /** Which downloaded ontologies a bundle loads: "all" of them, or with "vault" only those its concepts declare, the default one, and what they extend. A bundle's own .mif/ontologies files are loaded either way. */
  ontologyScope: OntologyScope;
  /** Decay strength at or above which a concept is "fresh". */
  freshThreshold: number;
  /** Decay strength at or above which a concept is "ageing" (else "stale"). */
  ageingThreshold: number;
  /** Count how often and how lately each concept is read, in the bundle's .mif/local/access.json on this device. Never writes a note. */
  accessTracking: boolean;
  /** Let the last read recorded on this device count towards a concept's freshness, as `temporal.lastAccessed` in a note does. */
  accessReinforcesFreshness: boolean;
  /** Freshness dots in the file explorer (uses an undocumented Obsidian API). */
  explorerBadges: boolean;
  /** The bundle report leaves out the warnings of expired concepts (never their errors). */
  reportIgnoreExpired: boolean;
  /** Report, as info diagnostics, lines that state a figure or date the concept they link does not state. */
  claimDiagnostics: boolean;
  /** Absolute paths of the folders outside the vault that linked bundles may be read from. */
  linkedFolders: string[];
  /** Refuse to save a record with errors through the plugin's own commands; undeclared attributes and namespaces are errors. */
  strictMode: boolean;
  /** Vault folder for JSON-LD exports: <folder>/<bundle>/<path>.jsonld (spec §3.2: dist/jsonld). */
  exportFolder: string;
  /** Desktop only: absolute path to mif-rs's `mif-cli`; empty turns the bridge off. */
  mifCliPath: string;
  /** Desktop only: keep an existing vector store current as concepts are added and changed (never writes a note). */
  backgroundIngest: boolean;
  /** After a stored ingest you start, write the EmbeddingReference into the note's frontmatter. */
  writeEmbeddingReference: boolean;
  /** The embedding model the vector store is expected to be built with; empty for whatever mif-cli uses. */
  embeddingModel: string;
  /** Search results carry a line composed from the concept's type, title, key fields and relationships, in front of the passage. */
  contextLines: boolean;
  /** Search fuses the vector store's ranking with the plugin's own keyword ranking over the notes. */
  keywordFusion: boolean;
  /** Search attaches to its top results the concepts one typed relationship away, with their text. */
  relationshipExpansion: boolean;
  /** Cosine similarity at or above which a new concept is reported as a likely duplicate. */
  duplicateThreshold: number;
  /** Cosine similarity at or above which two unrelated concepts are a relationship gap. */
  similarThreshold: number;
  /** Cosine similarity at or below which a typed relationship is reported as a possible mislink. */
  mislinkThreshold: number;
  /** Relationships Add to all may add in one action before the user must type how many it is. */
  bulkAddLimit: number;
  /** Desktop only: serve this vault's MIF graph to MCP clients on localhost. Off until turned on for this vault. */
  mcpEnabled: boolean;
  /** The localhost port this vault's MCP server listens on; each open vault needs its own. */
  mcpPort: number;
  /** Bearer token MCP clients must send; generated the first time the server is turned on. */
  mcpToken: string;
  /** One line telling an agent what this vault's memory is for. */
  mcpPurpose: string;
  /** Let MCP clients write: create and supersede concepts, change relationships, add citations and entities, ingest. Off until turned on. */
  mcpAllowWrites: boolean;
  /** Offer MCP clients the two graph traversal tools (a bounded neighbourhood, and the shortest paths between two concepts) and finding a concept's id by a roughly right name. Off until turned on. */
  mcpGraphTools: boolean;
  /** Writes an MCP client may make within the window below; more are refused until the window moves on. */
  mcpWriteLimit: number;
  /** List notes agents write straight into files in the agent review panel, from the day this is turned on. */
  reviewFileWrites: boolean;
  /** The user has answered whether to list them, so the question is not put again. */
  reviewFileWritesAsked: boolean;
  /** Length in minutes of the window the write limit counts over. */
  mcpWriteWindowMinutes: number;
  /** Actions pinned in the action box, by id, in the order pinned. */
  pinnedActions: string[];
  /** Bundle-relative folders whose concepts the ontology views count as notes rather than documents. */
  ontologyNoteFolders: string[];
  /** Nested properties in Obsidian's Properties panel: drawn as fields, hidden, or left as Obsidian shows them. */
  nestedProperties: NestedMode;
  /** Let Obsidian's search reach inside nested properties with a dotted name (patches an undocumented part of search). */
  nestedSearch: boolean;
  /** Write each relationship's type on the edges of Obsidian's graph (draws into the graph's undocumented renderer). */
  graphLinkTypes: boolean;
  /** Vault folder for the bases the plugin writes. */
  basesFolder: string;
  /** Where concepts open with their Properties block folded (Obsidian's own fold; a click opens it): nowhere, in Reading view, or in Reading view and Live Preview. "reading" for a new install; a vault that already had settings starts at "off". */
  foldFrontmatter: FoldMode;
  /** Vault paths of concepts whose Properties block is never folded, whatever the setting above says. */
  frontmatterKeptOpen: string[];
}

export const DEFAULT_SETTINGS: MifSettings = {
  mode: "observe",
  bundleRoots: [""],
  excludedFolders: ["_spike", "templates"],
  showDevCommands: false,
  downloadOntologies: true,
  defaultOntology: "mif-base",
  ontologyScope: "all",
  freshThreshold: 0.75,
  ageingThreshold: 0.5,
  accessTracking: false,
  accessReinforcesFreshness: true,
  explorerBadges: true,
  reportIgnoreExpired: false,
  claimDiagnostics: false,
  linkedFolders: [],
  strictMode: false,
  exportFolder: "dist/jsonld",
  mifCliPath: "",
  backgroundIngest: false,
  writeEmbeddingReference: true,
  embeddingModel: "",
  contextLines: false,
  keywordFusion: false,
  relationshipExpansion: false,
  duplicateThreshold: 0.55,
  similarThreshold: 0.55,
  mislinkThreshold: 0.1,
  bulkAddLimit: 1000,
  mcpEnabled: false,
  mcpPort: 27182,
  mcpToken: "",
  mcpPurpose: "",
  mcpAllowWrites: false,
  mcpGraphTools: false,
  mcpWriteLimit: 30,
  reviewFileWrites: false,
  reviewFileWritesAsked: false,
  mcpWriteWindowMinutes: 10,
  pinnedActions: [],
  ontologyNoteFolders: [],
  nestedProperties: "fields",
  nestedSearch: false,
  graphLinkTypes: false,
  basesFolder: "MIF",
  foldFrontmatter: "reading",
  frontmatterKeptOpen: [],
};

const clean = (p: string) => p.trim().replace(/^\/+|\/+$/g, "");

/** Load saved data, migrating the earlier single `bundleRoot` setting. */
export function loadSettings(data: unknown): MifSettings {
  const saved = (data ?? {}) as Partial<MifSettings> & { bundleRoot?: string };
  const settings: MifSettings = { ...DEFAULT_SETTINGS, ...saved };
  if (saved.bundleRoots === undefined && typeof saved.bundleRoot === "string") {
    settings.bundleRoots = [clean(saved.bundleRoot)];
  }
  settings.bundleRoots = [...new Set(settings.bundleRoots.map(clean))];
  if (settings.bundleRoots.length === 0) settings.bundleRoots = [""];
  settings.excludedFolders = settings.excludedFolders.map(clean).filter(Boolean);
  settings.ontologyNoteFolders = Array.isArray(settings.ontologyNoteFolders) ? settings.ontologyNoteFolders.filter((p) => typeof p === "string").map(clean).filter(Boolean) : [];
  settings.pinnedActions = Array.isArray(settings.pinnedActions) ? [...new Set(settings.pinnedActions.filter((p) => typeof p === "string"))] : [];
  if (!["fields", "hide", "off"].includes(settings.nestedProperties)) settings.nestedProperties = DEFAULT_SETTINGS.nestedProperties;
  settings.linkedFolders = Array.isArray(settings.linkedFolders) ? settings.linkedFolders.filter((p) => typeof p === "string" && p.trim()).map((p) => p.trim()) : [];
  settings.strictMode = settings.strictMode === true;
  settings.basesFolder = typeof settings.basesFolder === "string" ? clean(settings.basesFolder) : DEFAULT_SETTINGS.basesFolder;
  if (!ONTOLOGY_SCOPES.includes(settings.ontologyScope)) settings.ontologyScope = DEFAULT_SETTINGS.ontologyScope;
  settings.embeddingModel = typeof settings.embeddingModel === "string" ? settings.embeddingModel.trim() : DEFAULT_SETTINGS.embeddingModel;
  // A vault that used the plugin before the fold existed keeps its frontmatter as it was; only a new install folds.
  const savedFold: unknown = saved.foldFrontmatter;
  // Earlier builds kept this as on or off.
  if (typeof savedFold === "boolean") settings.foldFrontmatter = savedFold ? "reading" : "off";
  else if (!FOLD_MODES.includes(savedFold as FoldMode)) settings.foldFrontmatter = data === null || data === undefined ? DEFAULT_SETTINGS.foldFrontmatter : "off";
  settings.frontmatterKeptOpen = Array.isArray(settings.frontmatterKeptOpen) ? [...new Set(settings.frontmatterKeptOpen.filter((p) => typeof p === "string"))] : [];
  delete (settings as { bundleRoot?: string }).bundleRoot;
  return settings;
}

export const parseLines = (text: string) => text.split("\n").map(clean);
