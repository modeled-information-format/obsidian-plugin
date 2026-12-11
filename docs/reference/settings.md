---
id: a566da52-b775-5391-9701-f4efd7b5231e
type: semantic
created: 2026-10-08T15:18:08Z
modified: 2026-12-11T22:24:40Z
namespace: _semantic/reference
title: Settings
tags:
- reference
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-10-08T15:18:08Z
  recordedAt: 2026-10-08T15:18:08Z
  ttl: P1Y
provenance:
  "@type": Provenance
  sourceType: agent_inferred
  trustLevel: high_confidence
  agent: claude-code
  sourceRef: Written by an AI agent from the plugin source; command, setting, and diagnostic names are checked against the source by scripts/check-docs.mjs
citations:
- "@type": Citation
  citationType: specification
  citationRole: source
  title: "MIF: Modeled Information Format specification"
  url: https://mif-spec.dev/
  accessed: 2026-10-09
- "@type": Citation
  citationType: specification
  citationRole: methodology
  title: "Diátaxis: Reference"
  url: https://diataxis.fr/reference/
  accessed: 2026-10-09
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: Settings
  entity_type: reference-document
description: Every setting in Settings → MIF, with its default.
diataxis_type: reference
---

# Settings

`npm run check:docs` fails if this table and the plugin's settings disagree.

| Setting | Key | Default | What it does |
|---|---|---|---|
| Mode | `mode` | Observe | Both modes update `modified` on a concept you edited, once you leave it (never while you are typing in it). Observe otherwise validates and fixes on request; Sync also updates the `## Relationships` mirror and an existing `## Citations` section then |
| Bundle roots | `bundleRoots` | the whole vault | Folders that are MIF bundles, one per line; an empty line is the vault root; a note belongs to the deepest matching root |
| Excluded folders | `excludedFolders` | `_spike`, `templates` | Folders never treated as MIF |
| Download ontologies from mif-spec.dev | `downloadOntologies` | on | Fetch declared ontologies (and their `extends`), verified by sha256, cached in the plugin folder; the trash button clears the cache |
| Default ontology | `defaultOntology` | `mif-base` | Namespace hints for concepts that declare no ontology |
| Note folders for the ontology views | `ontologyNoteFolders` | none | Folders, relative to the bundle, whose concepts the ontology views count as notes; every other concept counts as a document, so the views can show documents alone |
| Thresholds — fresh | `freshThreshold` | 0.75 | Decay strength at or above which a concept is *fresh* |
| Thresholds — ageing | `ageingThreshold` | 0.5 | At or above: *ageing*; below: *stale* |
| Freshness dots in the file explorer | `explorerBadges` | on | Colour concepts in the file explorer by freshness |
| Nested properties in Obsidian's Properties panel | `nestedProperties` | Fields | How Obsidian's own Properties panel shows `temporal`, `provenance`, `entity`, `citations` and the other nested MIF properties, which it can otherwise only show as a line of JSON. *Fields*: each row opens into the fields it holds, edited in place through the plugin's writer. *Hidden*: the rows are removed and the note points to the MIF properties panel. *As Obsidian shows them*: nothing changes. Fields uses an undocumented Obsidian API; where that is not as expected, the rows are hidden instead |
| Search inside nested properties | `nestedSearch` | off | Let Obsidian's search, `query` blocks, and graph groups take a dotted property name: `[provenance.trustLevel:user_stated]`. Patches an undocumented part of search and turns itself off if that changes |
| Relationship types on Obsidian's graph | `graphLinkTypes` | off | Write each relationship's type on its edge in Obsidian's graph and local graph. Draws into the graph's undocumented renderer and stops if that changes |
| Folder for bases | `basesFolder` | `MIF` | Where **Create or update the concepts base** and **Find concepts by property** write their base files; empty is the vault root |
| Fold frontmatter | `foldFrontmatter` | In Reading view for a new install; Off in a vault that already used the plugin | Where concepts open with their Properties block folded to Obsidian's one-line **Properties** heading; click the heading to open it. *In Reading view* (`reading`) folds it there only, and what you open stays open for as long as the tab shows the note. *Always* (`always`) folds it in Live Preview too, and folds it again whenever you change view or come back to the tab. *Off* (`off`) leaves it to Obsidian. Source mode and notes that are not concepts are left as Obsidian has them. No note is changed |
| Notes whose frontmatter stays open | `frontmatterKeptOpen` | none | Concepts that are never folded, whatever the setting above says. Set with the command **Keep this note's frontmatter open**; follows a note when it is renamed |
| Ignore expired (bundle report) | `reportIgnoreExpired` | off | Leave the warnings of expired concepts out of the bundle report; their errors still count. Set with the checkbox in the report |
| Check figures and dates against linked concepts | `claimDiagnostics` | off | Report `claim-figure-unstated` and `claim-date-unstated`: a line that links a concept and states a figure or date that concept does not state. Off by default, because a link is often a cross-reference and not a source. The MCP tool `mif_vault_check_claims` runs the same check on request whatever this is set to |
| Track access | `accessTracking` | off | Count how often and how lately each concept is read: when you open it in Obsidian, and when an MCP client reads it with `mif_vault_get_concept` or as a resource. A search hit or a listing is not a read. At most one read an hour is counted per concept. The counts are kept on this device in each bundle's `.mif/local/access.json`, in a folder git ignores; no note is written. Off records nothing and creates nothing. See [Files the plugin writes](files.md) |
| Access keeps concepts fresh | `accessReinforcesFreshness` | on | A concept with a decay model decays from the last read recorded on this device, as it does from `temporal.lastAccessed` in the note; the later of the two counts. Off: recorded reads never change freshness. `temporal.lastAccessed` already in a note is read either way |
| JSON-LD export folder | `exportFolder` | `dist/jsonld` | Where JSON-LD exports go |
| mif-cli path (desktop) | `mifCliPath` | empty (search) | Absolute path to mif-rs's `mif-cli` (0.13.0 or later), used as given. Empty: the first `mif-cli` found on `PATH`, then in `~/.cargo/bin`, `/opt/homebrew/bin`, and `/usr/local/bin` (Windows: `mif-cli.exe` on `PATH`, then `~\.cargo\bin`); relative `PATH` entries are skipped. **Test** runs it and shows which binary |
| Background ingest | `backgroundIngest` | off | Desktop, with mif-cli and an existing vector store: ingest a concept a few seconds after it is added or changed, and catch up on everything new or changed when Obsidian starts. Updates the store only; never writes a note and never starts a store |
| Write the embedding reference into notes | `writeEmbeddingReference` | on | After an ingest you start, write the `embedding` block (model, version, dimensions, vector address) into the note, once you have left it. Off leaves notes untouched. Background ingest never writes it. Blocks already written are left as they are |
| Duplicate threshold | `duplicateThreshold` | 0.55 | Cosine similarity at or above which a new concept is reported as a likely duplicate |
| Similar threshold | `similarThreshold` | 0.55 | Cosine similarity at or above which two unrelated concepts are a relationship gap |
| Mislink threshold | `mislinkThreshold` | 0.1 | Cosine similarity at or below which a typed relationship is reported as a possible mislink |
| Bulk add limit | `bulkAddLimit` | 1000 | How many relationships **Add to all**, or an MCP plan for every pair, may add at once before you must type the number to go ahead. Each pair is two relationships |
| MCP server (desktop) | `mcpEnabled` | off | Serve this vault's MIF concepts, typed relationships, and semantic search to MCP clients on `127.0.0.1`. Read-only unless **Allow MCP writes** is on. Per vault; off until turned on |
| MCP port | `mcpPort` | 27182 | The localhost port this vault's MCP server listens on. Each open vault needs its own. If the port is in use the server stays off and says so; it never moves to another port |
| MCP token | `mcpToken` | generated | Bearer token an MCP client must send. Generated the first time the server is turned on; **Regenerate** replaces it at once |
| Allow MCP writes | `mcpAllowWrites` | off | Let MCP clients create, edit, merge, and supersede concepts, and add, change, or remove typed relationships, citations, and entity references. A concept a client writes is marked `agent_inferred`, and one it writes, edits, or merges has trust `uncertain` until reviewed in the agent review panel. Every write shows a notice and is logged to `mcp-audit.log` in the plugin folder. A note with unsaved edits is never written |
| Review notes agents write into files | `reviewFileWrites` | off | List in the agent review panel the notes an agent writes straight into files (`sourceType: agent_inferred`), past the MCP server, from the day this is turned on. Which notes are known is kept in `.mif/agent-review.json`: ids, and no text |
| (asked once) | `reviewFileWritesAsked` | off | Whether you have answered the question that offers the setting above. It is asked once, in a notice that stays, in a vault where agents have written notes |
| MCP write limit | `mcpWriteLimit` | 30 | How many writes MCP clients may make within the write window. Past it a write is refused until earlier ones age out. A plan to relate every pair above a threshold, which you confirm each time, counts as one |
| MCP write window | `mcpWriteWindowMinutes` | 10 | The length of the write window, in minutes |
| Vault purpose | `mcpPurpose` | empty | One line telling an agent what this vault's memory is for |
| Pinned actions | `pinnedActions` | none | Actions pinned in the action box, in the order pinned. Set with the pin on each action. How often you use each action is kept on this device only, not in the settings |
| Developer commands | `showDevCommands` | off | Show the spike commands and write a developer log to the plugin folder |
