---
id: e83f6fe9-76b3-58e6-a111-48a712280afe
type: semantic
created: 2026-10-08T15:18:08Z
modified: 2026-12-11T22:42:09Z
namespace: _semantic/reference
title: Commands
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
  name: Commands
  entity_type: reference-document
description: Every command the plugin adds to the command palette.
diataxis_type: reference
---

# Commands

All appear in the command palette prefixed with **MIF:**. Commands marked
*concept* are offered only while a MIF concept is open. `npm run check:docs`
fails if this list and the source disagree.

## Authoring

| Command | What it does |
|---|---|
| New concept | Create a concept from a dialog (type, title, ontology, entity type, namespace, folder) |
| Convert note to a concept | Add MIF frontmatter to the open note |
| Add relationship | *Concept.* Add a typed relationship (frontmatter and body mirror) |
| Regenerate body relationships from frontmatter | *Concept.* Rewrite the `## Relationships` section from frontmatter |
| Add entity reference | *Concept.* Reference an existing or new entity |
| Write or update the ## Citations section from frontmatter | *Concept with citations.* Create or update the body section |
| Compress this concept to its summary | *Concept with a summary.* Body → summary; original kept in `extensions.original_content` |
| Restore original content of a compressed concept | *Compressed concept.* Undo compression exactly |
| Migrate version 0.1 notes to 1.0 | Migrate every MIF 0.1 note in the bundles |
| Supersede this concept with a new one | *Concept.* Ask for a title, create a concept with it that supersedes this one, end this one's validity now, and open the new note |

## Panels

| Command | Opens |
|---|---|
| Open the action box | Every action by category, entity types to create, pins, and a search over actions and concepts (also a ribbon icon) |
| Open diagnostics | Diagnostics and quick fixes for the open note |
| Open related panel | Outgoing and incoming relationships, timeline, banners |
| Open properties panel | Form editor for every MIF field |
| Open or fold this note's frontmatter | *Concept in Reading view, or in Live Preview when frontmatter is always folded.* Open or fold the Properties block; the same as clicking its heading |
| Keep this note's frontmatter open | *Concept.* Never fold this note's Properties block, whatever the setting says; run again to follow the setting |
| Change where frontmatter is folded | Move **Fold frontmatter** to its next choice: Off, In Reading view, Always |
| Open ontology panel | Ontology chain, namespaces, entity types, suggestions |
| Open entities panel | Every entity and the notes that reference it, and every concept with an entity type of its own, by type |
| Open freshness panel | Concepts that are expired, stale, ageing, or not yet valid |
| Find concepts by property | Ask for conditions on any property, nested ones included (trust level, entity attributes, validity dates, citation titles, relationship types); lists what matches and opens the result as a base |
| Create or update the concepts base | Write `MIF concepts.base` with a formula for every nested value the vault's concepts hold, so Bases can show, filter, sort, and group by them. Run again after the ontology or the notes gain new keys: your own views, filters, and formulas are kept |
| Open agent review panel | Concepts an MCP client wrote or edited that are not yet reviewed, and, with **Review notes agents write into files** on, new ones an agent wrote straight into a file: promote one to a trust level, or reject it to the trash |
| Promote agent-written concept | On a note waiting for review: choose the trust level to give it ("user stated" by default). Who wrote it stays on record |
| Reject agent-written concept | On a note waiting for review: move it to the trash, after confirming. A concept it superseded becomes valid again |
| Open bundle report | Every note's level and issues, with filters |
| Open JSON-LD panel | The open note's JSON-LD projection and round trip |
| Open typed relationship graph | Relationships coloured by type |

## Ontology views

Each view opens as a modal; its **in a tab** command opens it in a tab of
the main area instead, and the modal's **Open in a tab** button moves it
there. They read the ontology chain of the active note's bundle.

| Command | Opens |
|---|---|
| Open ontology health | The health board: types and relationships in use, the share of untyped `relates-to` links, a matrix of which types link to which against what the ontology declares, the undeclared links with their files (click one to open it), and growth |
| Open ontology health in a tab | The health board in a tab |
| Open ontology atlas | Every ontology in the chain as a band, a tile per entity type shaded by use, and a card per type with its attributes, how often they are filled, and its relationships |
| Open ontology atlas in a tab | The atlas in a tab |
| Open ontology lens | The schema around one type: its declared and used relationships as a graph, with feedback and actions. It opens on the active note's entity type |
| Open ontology lens in a tab | The Lens in a tab, where it can follow the active note |
| Open ontology diagrams | Mermaid diagrams: a legend, an overview of the typed links in use, and one diagram per ontology |
| Open ontology diagrams in a tab | The diagrams in a tab |

## Export and checks

| Command | What it does |
|---|---|
| Export this note as JSON-LD | *Concept.* Write its projection to the export folder |
| Export this note's folder as JSON-LD | Export the open note's folder |
| Export all bundles as JSON-LD | Export everything; stale projections go to the trash |
| Check that every concept round-trips losslessly | List concepts whose markdown → JSON-LD → markdown changes |

## Ontologies and bundles

| Command | What it does |
|---|---|
| Download all ontologies from the spec catalog | Download and verify every ontology from mif-spec.dev |
| Reload bundle configuration | Re-read `.mif/config.yaml` (namespaces, relationship types, and the retrieval settings under `obsidian_mif.retrieval`), ontologies, entities, and each bundle's access file. Run it after editing a file under `.mif/`: Obsidian reports no change there. A bundle whose file has just turned **Background ingest** on has its existing vector store caught up |
| Rescan all bundles | Re-read every note (the bundle report's **Rescan**) |
| Remove access fields from notes | Take `temporal.accessCount` and `temporal.lastAccessed` out of every concept that carries them, after saying how many and asking. With **Track access** on, each note's values are first merged into the bundle's `.mif/local/access.json` (the larger count, the later time); with it off they are not kept. Nothing else in a note changes, a note open for editing is skipped, and a report lists every note as removed, skipped (with the reason), or unchanged |
| Write retrieval settings to the vault configuration | Write the retrieval settings now in force for a bundle (the two freshness bands, the three similarity thresholds, access tracking and whether it keeps concepts fresh, background ingest, the embedding reference, and the expected embedding model when one is known) into `obsidian_mif.retrieval` of that bundle's `.mif/config.yaml`, after saying what will be written and asking. The bundle is the active note's; with no note open and several bundles, it asks which. The file and its folder are created if they are not there; every other key, comment, and line of the file stays as it is. A file that is not valid YAML, or whose `obsidian_mif` block is written between braces on one line, is left untouched and the report says why. Afterwards the configuration is reloaded and a report lists what was written. From then on those values hold on every device that reads the vault. See [Settings](settings.md#retrieval-settings-in-the-vault-configuration-file) |

## mif-cli (desktop, when mif-cli 0.13.0 or later is found)

| Command | What it does |
|---|---|
| Ingest this note into the vector store | *Concept.* Embed it into the bundle's `.mif/vectors.db` |
| Ingest this bundle into the vector store | Embed every new or changed concept of the bundle; concepts the store already holds unchanged are skipped |
| Semantic search | Rank ingested concepts against a query, show the passage that matched, and open the note there; filter by entity type and folder |
| Undo bulk relationship changes | List the last bulk changes and decisions made from the relationship gap report, by you or an agent, and undo any of them |
| Find concepts similar to this note | *Concept.* Rank ingested concepts by similarity to it |
| Prune the vector store | List the stored documents whose note is gone and, once confirmed, remove them from the store |
| Open vector store coverage | Open the panel of concepts never ingested or changed since they were ingested |
| Open relationship gap report | Open the panel of similar concepts with no relationship, and related concepts that are unalike |

## Developer (when **Developer commands** is on)

| Command | What it does |
|---|---|
| Spike B: frontmatter write fidelity | Developer experiment; writes a report under `_spike/` |
| Spike C: relationship link resolution | Developer experiment; writes a report under `_spike/` |
| Toggle mobile emulation (developer) | Switch Obsidian between desktop and its mobile layout, to check the plugin on "mobile" |

## Action box

**Open the action box** shows the commands above as tiles and rows, under
tabs. **Most used** holds up to twelve: what is pinned, in the order pinned,
then what you use most on this device, where a press counts half as much for
every thirty days since. Until there is any use it starts from a set list.
More than twelve pins are all shown.

- **Create** also lists every entity type of every loaded ontology, grouped
  by ontology, the ones your concepts use most first. Choosing one opens
  **New concept** with its type, ontology, and entity type filled in.
- **Ontology** holds the ontology panel, the ontology download, and the
  four ontology views, each as a modal and in a tab.
- **Search** covers every tab, and concepts by title, path, entity type, or
  base type. Enter chooses the first match that can run.
- **An action that cannot run now** is dimmed. Its tooltip, or pressing it,
  says what it needs.
- **Pins** are the `pinnedActions` setting. Presses are kept in local
  storage, so they are not synced with the vault.
