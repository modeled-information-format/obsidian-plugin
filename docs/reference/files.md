---
id: 891e20cd-9ff9-43b1-ae85-0422def9cbd5
type: semantic
created: 2026-12-11T22:24:40Z
modified: 2026-12-11T22:42:09Z
namespace: _semantic/reference
title: Files the plugin writes
tags:
- reference
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-12-11T22:24:40Z
  recordedAt: 2026-12-11T22:24:40Z
  ttl: P1Y
provenance:
  "@type": Provenance
  sourceType: agent_inferred
  trustLevel: high_confidence
  agent: claude-code
  sourceRef: Written by an AI agent from the plugin source, by reading every call that writes, appends, creates, or deletes a file
relationships:
- type: relates-to
  target: settings.md
- type: relates-to
  target: commands.md
- type: relates-to
  target: mcp.md
- type: relates-to
  target: ../how-to/freshness.md
citations:
- "@type": Citation
  citationType: specification
  citationRole: source
  title: "MIF: Modeled Information Format specification"
  url: https://mif-spec.dev/
  accessed: 2026-12-11
- "@type": Citation
  citationType: specification
  citationRole: methodology
  title: "Diátaxis: Reference"
  url: https://diataxis.fr/reference/
  accessed: 2026-12-11
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: Files the plugin writes
  entity_type: reference-document
description: Every file the plugin, and mif-cli on its behalf, writes; where, when, and what kind of file it is.
diataxis_type: reference
---

# Files the plugin writes

Every file the plugin writes, and every file `mif-cli` writes when the plugin
runs it. `<bundle>` is a bundle root, `<plugin>` is the plugin's folder
(`<vault config folder>/plugins/mif`).

**Kind** says what the file is:

- *Content*: part of what the vault says. Meant to be kept and versioned.
- *Shared record*: a record people working on the same vault share. Meant to
  be versioned.
- *Rebuildable*: derived from content; deleting it loses nothing that cannot
  be made again.
- *Device-local*: what this device knows. Not meant to be versioned or synced.
- *Log*: an append-only record on this device.

## What reading does and does not write

Opening a concept in Obsidian, and reading through the MCP server
(`mif_vault_get_concept`, a concept resource, search, listings, relationship
and status reports), writes no note, no file under `.mif/` other than
`.mif/local/access.json`, and nothing else in this table except:

| File | Written on a read when |
|---|---|
| `<bundle>/.mif/local/access.json` | **Track access** is on |
| `<plugin>/debug.log` | **Developer commands** is on |

Search and the `store` and `gaps` reports run `mif-cli` against
`<bundle>/.mif/vectors.db`. The plugin changes nothing there on a read; what
SQLite does to the file when it is opened is mif-cli's.

## Notes

All writes to a note go through the format-preserving writer: lines that are
not being changed keep their exact text. No write lands in a note while it is
the active editor or an open editor holds unsaved text for it, unless you
started it in that note.

### Written without being asked

| What is written | When | Setting |
|---|---|---|
| `modified` | A few seconds after you edit a concept and leave it | always |
| `## Relationships` section, and an existing `## Citations` section, rebuilt from frontmatter | With the `modified` stamp | **Mode** is Sync |
| Relationship targets (frontmatter and body) that pointed at a moved concept, and a moved concept's own relative targets | After a note or folder is renamed or moved, once Obsidian's own link update has settled | always |
| A relationship line damaged by a rename | A few seconds after the rename is handled | always |
| `embedding` block | After an ingest you start stores the concept, once you have left the note | **Write the embedding reference into notes** is on |

Background ingest, access tracking, validation, search, and every panel write
no note.

### Written when you ask

| Action | What is written |
|---|---|
| New concept; Supersede this concept with a new one | A new note; superseding also sets the old concept's `temporal.validUntil` |
| Convert note to a concept | MIF frontmatter in the open note |
| A quick fix in the diagnostics panel | The fields the fix names |
| The properties panel, and nested fields in Obsidian's Properties panel | The field you edit |
| Add, edit, or remove a relationship; Regenerate body relationships | `relationships` and the `## Relationships` section |
| Add entity reference | `entities` |
| Write or update the ## Citations section | The `## Citations` section |
| Compress; Restore original content | The body, `summary`, `compressedAt`, `extensions.original_content` |
| Migrate version 0.1 notes to 1.0 | The note's frontmatter and relationships; a `.memory.md` file is renamed |
| Bulk actions in the relationship gap report, and their undo | `relationships` and the `## Relationships` section of each note |
| Promote in the agent review panel | `provenance.trustLevel` |
| Reject in the agent review panel | The note goes to the trash; a concept it superseded has its validity reopened |
| Remove access fields from notes | `temporal.accessCount` and `temporal.lastAccessed` are removed |
| MCP write tools, while **Allow MCP writes** is on | New concepts; edits to text, relationships, citations, and entity references; `temporal.validUntil` of a superseded or merged concept |

## In a bundle's `.mif/` folder

| File | Written by | When | Kind |
|---|---|---|---|
| `<bundle>/.mif/entities/<type>/<slug>.yaml` | plugin | You create an entity (panel, quick fix, or an MCP client with writes on) | Content |
| `<bundle>/.mif/config.yaml` | plugin | You run **Write retrieval settings to the vault configuration** and confirm. Created, with `.mif/`, if it is not there. Only `obsidian_mif.retrieval` is written | Content: the bundle's configuration, shared by every device |
| `<bundle>/.mif/gap-decisions.json` | plugin | You or an MCP client decide on a pair in the relationship gap report, or undo that | Shared record |
| `<bundle>/.mif/agent-review.json` | plugin | **Review notes agents write into files** is turned on (a first record of the notes there now), and each time you accept, promote, or reject a note in review | Shared record |
| `<bundle>/.mif/vectors.db`, and any files SQLite keeps beside it | mif-cli | An ingest (a command, an MCP ingest, or background ingest) and a prune | Rebuildable: ingest the bundle again |
| `<bundle>/.mif/ingest-ledger.json` | plugin | After each ingest batch and each prune. Never on a read | Rebuildable: ingest the bundle again |
| `<bundle>/.mif/local/.gitignore` | plugin | Once, when the plugin creates `.mif/local/`. Holds `*`, so git ignores the folder | Device-local |
| `<bundle>/.mif/local/access.json` | plugin | **Track access** is on and a concept was read: about ten seconds after the first read not yet written, and when the plugin unloads. One write covers every read in between. Also by **Remove access fields from notes** while tracking is on | Device-local |

The plugin reads and never writes `<bundle>/.mif/ontologies/` and
`<bundle>/.mif/shared-agreements/`. It writes `<bundle>/.mif/config.yaml`
only when you run **Write retrieval settings to the vault configuration**,
and then only the `obsidian_mif.retrieval` settings: every other key,
comment, and line of the file is left byte for byte as it was. Nothing
writes that file on a read, in the background, or through the MCP server.
[Settings](settings.md#retrieval-settings-in-the-vault-configuration-file)
describes the block.

### `access.json`

```json
{
  "version": 1,
  "concepts": {
    "0b6f2f0e-5a3c-4d1b-9c57-2a6f0d9e4b11": {"count": 3, "last": "2026-12-01T09:30:00Z"}
  }
}
```

| Field | Type | Meaning |
|---|---|---|
| `version` | number | `1` |
| `concepts` | object | One entry per concept read, keyed by the concept's `id` in lower case; a renamed note keeps its entry |
| `count` | integer | Reads counted on this device: at most one an hour per concept |
| `last` | string | When the last counted read was, ISO 8601 UTC to the second |

A read is opening the concept in Obsidian, `mif_vault_get_concept`, or reading
the concept as an MCP resource. A search hit, a listing, and a relationship
are not reads. With **Track access** off nothing is recorded and neither the
file nor the folder is created. Deleting the file, or all of `.mif/local/`,
loses the access data and nothing else; run **Reload bundle configuration**
afterwards, or the plugin drops the old counts at its next write. A file that
cannot be read is left as it is and reported in the bundle report.

## In the vault

| File | Written by | When | Kind |
|---|---|---|---|
| `<JSON-LD export folder>/<bundle name>/<path>.jsonld` | plugin | An export command. Exporting a whole bundle moves projections whose concept is gone to the trash | Rebuildable: export again |
| `<Folder for bases>/MIF concepts.base` | plugin | **Create or update the concepts base** | Rebuildable, apart from views and filters you added to it |
| `<Folder for bases>/MIF search.base` | plugin | **Find concepts by property**, when you open the result as a base | Rebuildable |
| `_spike/` reports and test notes | plugin | The two developer spike commands | Rebuildable |

## In the plugin's folder

| File | Written by | When | Kind |
|---|---|---|---|
| `<plugin>/data.json` | plugin | A setting changes, an action is pinned, a kept-open note is renamed or deleted. Holds the settings and the MCP token | Device-local |
| `<plugin>/ontology-cache/` (`index.json` and one `.ontology.yaml` per ontology) | plugin | An ontology or the catalog is downloaded from mif-spec.dev | Rebuildable: download again |
| `<plugin>/mcp.cjs` | plugin | The MCP server starts and the file is missing or differs from the copy inside `main.js` | Rebuildable |
| `<plugin>/mcp-audit.log` | plugin | Each write an MCP client makes or is refused, and each promote or reject in the agent review panel | Log |
| `<plugin>/debug.log` | plugin | **Developer commands** is on: scans, writes, panel opens, MCP events | Log |

## Outside the vault

| Where | Written by | When | Kind |
|---|---|---|---|
| The app's IndexedDB, database `mif-gap-history-<name>` | plugin | A bulk action or decision in the relationship gap report. Holds the text of changed notes, for undo | Device-local |
| The app's local storage for the vault | plugin | An action in the action box is used (how often, for ordering); the name of the history database | Device-local |
| mif-cli's own model cache | mif-cli | The first ingest downloads the embedding model | Rebuildable |

## Relationships

- relates-to [Settings](settings.md)
- relates-to [Commands](commands.md)
- relates-to [MCP server](mcp.md)
- relates-to [Track freshness and validity](../how-to/freshness.md)
