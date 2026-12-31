---
id: a566da52-b775-5391-9701-f4efd7b5231e
type: semantic
created: 2026-10-08T15:18:08Z
modified: 2026-12-31T08:41:26Z
namespace: semantic/reference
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

Settings are kept per device, in the plugin's `data.json`. The ones that
change what search, similarity, freshness, ingest, and access tracking
return, and which ontologies a bundle loads, can also be set in a bundle's own `.mif/config.yaml`, which travels with the
vault and wins: see
[Retrieval settings in the vault configuration file](#retrieval-settings-in-the-vault-configuration-file).
The names that the process diagram needs are only in that file; see
[Names for the process diagram](#names-for-the-process-diagram).

| Setting | Key | Default | What it does |
|---|---|---|---|
| Mode | `mode` | Observe | Both modes update `modified` on a concept you edited, once you leave it (never while you are typing in it). Observe otherwise validates and fixes on request; Sync also updates the `## Relationships` mirror and an existing `## Citations` section then |
| Bundle roots | `bundleRoots` | the whole vault | Folders that are MIF bundles, one per line; an empty line is the vault root; a note belongs to the deepest matching root |
| Excluded folders | `excludedFolders` | `_spike`, `templates` | Folders never treated as MIF |
| Download ontologies from mif-spec.dev | `downloadOntologies` | on | Fetch declared ontologies (and their `extends`), verified by sha256, cached in the plugin folder; the trash button clears the cache |
| Default ontology | `defaultOntology` | `mif-base` | Namespace hints for concepts that declare no ontology |
| Ontologies to load | `ontologyScope` | All cached ontologies (`all`) | Which downloaded ontologies a bundle works with. *All cached ontologies* (`all`): every ontology in this device's cache. *Only those the vault uses* (`vault`): the ontologies the bundle's concepts declare, the default ontology, and everything those extend, and no other cached ontology. A bundle's own `.mif/ontologies/` files are loaded either way. See [Ontologies to load](#ontologies-to-load) |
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
| Linked folders outside the vault | `linkedFolders` | none | Absolute paths, one per line (desktop). A bundle that `linked_bundles` in `.mif/config.yaml` names outside the vault is read only if it is in one of these folders |
| Strict mode | `strictMode` | off | Do not save a record or a new entity file that has errors: see [Strict mode](#strict-mode) |
| Check figures and dates against linked concepts | `claimDiagnostics` | off | Report `claim-figure-unstated` and `claim-date-unstated`: a line that links a concept and states a figure or date that concept does not state. Off by default, because a link is often a cross-reference and not a source. The MCP tool `mif_vault_check_claims` runs the same check on request whatever this is set to |
| Track access | `accessTracking` | off | Count how often and how lately each concept is read: when you open it in Obsidian, and when an MCP client reads it with `mif_vault_get_concept` or as a resource. A search hit or a listing is not a read. At most one read an hour is counted per concept. The counts are kept on this device in each bundle's `.mif/local/access.json`, in a folder git ignores; no note is written. Off records nothing and creates nothing. See [Files the plugin writes](files.md) |
| Access keeps concepts fresh | `accessReinforcesFreshness` | on | A concept with a decay model decays from the last read recorded on this device, as it does from `temporal.lastAccessed` in the note; the later of the two counts. Off: recorded reads never change freshness. `temporal.lastAccessed` already in a note is read either way |
| JSON-LD export folder | `exportFolder` | `dist/jsonld` | Where JSON-LD exports go |
| mif-cli path (desktop) | `mifCliPath` | empty (search) | Absolute path to mif-rs's `mif-cli` (0.15.0 or later), used as given. Empty: the first `mif-cli` found on `PATH`, then in `~/.cargo/bin`, `/opt/homebrew/bin`, and `/usr/local/bin` (Windows: `mif-cli.exe` on `PATH`, then `~\.cargo\bin`); relative `PATH` entries are skipped. **Test** runs it and shows which binary |
| Background ingest | `backgroundIngest` | off | Desktop, with mif-cli and an existing vector store: ingest a concept a few seconds after it is added or changed, and catch up on everything new or changed when Obsidian starts. Updates the store only; never writes a note and never starts a store |
| Write the embedding reference into notes | `writeEmbeddingReference` | on | The rule for the `embedding` block (model, version, dimensions, vector address). On: every concept the active vector index holds carries the block, naming that index's model. An ingest of the bundle that you start writes it on every such note that lacks it or names another model, whether the note was stored in that run or was already in the store; ingesting one note writes that note's. A note is written once you have left it. Background ingest and an MCP ingest never write a note, so notes they stored are without the block until your next ingest of the bundle; the bundle report and the coverage panel count them. Nothing is written while the index's model is not recorded, or into notes for an index that is not the active one. Off: no block is ever written. Blocks already in notes stay until you run **Remove embedding blocks from notes**. The store is the same either way, and the block does not count as a change to the note. mif-cli itself embeds a note once more after its block is written or removed |
| Expected embedding model | `embeddingModel` | empty | The embedding model the vault's vector index is expected to be built with, as mif-cli names it (for example the `model` in a note's `embedding` block, or in `.mif/index.json`). When set, search, similarity, the duplicate check, and the gap report are refused while the active index records another model or the installed mif-cli embeds with another, and an ingest with another model goes to a second index, never into the active one. Empty: the model the index records is the one that holds. mif-cli has no model option, so this names a model and does not choose one |
| Context lines in search results | `contextLines` | off | Search results carry one line in front of the matching passage that says what the concept is: its type and entity type, title, namespace, tags, entity name, key fields, summary, validity dates, and typed relationships as `type → title` (declared by the concept) or `type ← title` (declared to it). The line is composed from the note and the relationship index; no model is called. It does not change what mif-cli embeds or how the vector store ranks. With **Keyword fusion** on, the keyword ranking reads the line too. See [Search additions](#search-additions) |
| Keyword fusion | `keywordFusion` | off | Search also ranks the bundle's concepts by the words they share with the query, over each concept's title, body, and (with **Context lines** on) context line, and fuses that ranking with the vector store's by reciprocal rank fusion. A concept only the keyword ranking finds is listed as a keyword match, with no cosine. A search asked to rank by meaning alone (mode `semantic`, which the duplicate check before a write uses) is not fused. The keyword index is built in memory from the notes; nothing is written. See [Search additions](#search-additions) |
| Relationship expansion | `relationshipExpansion` | off | Search attaches to its first five results the concepts one typed relationship away, up to four each, with the relationship's type and direction and the start of each neighbour's text. They are attached to the result and are not results themselves. See [Search additions](#search-additions) |
| Duplicate threshold | `duplicateThreshold` | 0.55 | Cosine similarity at or above which a new concept is reported as a likely duplicate |
| Similar threshold | `similarThreshold` | 0.55 | Cosine similarity at or above which two unrelated concepts are a relationship gap |
| Mislink threshold | `mislinkThreshold` | 0.1 | Cosine similarity at or below which a typed relationship is reported as a possible mislink |
| Bulk add limit | `bulkAddLimit` | 1000 | How many relationships **Add to all**, or an MCP plan for every pair, may add at once before you must type the number to go ahead. Each pair is two relationships |
| MCP server (desktop) | `mcpEnabled` | off | Serve this vault's MIF concepts, typed relationships, and semantic search to MCP clients on `127.0.0.1`. Read-only unless **Allow MCP writes** is on. Per vault; off until turned on |
| MCP port | `mcpPort` | 27182 | The localhost port this vault's MCP server listens on. Each open vault needs its own. If the port is in use the server stays off and says so; it never moves to another port |
| MCP token | `mcpToken` | generated | Bearer token an MCP client must send. Generated the first time the server is turned on; **Regenerate** replaces it at once |
| Allow MCP writes | `mcpAllowWrites` | off | Let MCP clients create, edit, merge, and supersede concepts, and add, change, or remove typed relationships, citations, and entity references. A concept a client writes is marked `agent_inferred`, and one it writes, edits, or merges has trust `uncertain` until reviewed in the agent review panel. Every write shows a notice and is logged to `mcp-audit.log` in the plugin folder. A note with unsaved edits is never written |
| MCP graph tools | `mcpGraphTools` | off | Offer MCP clients two more read tools: `mif_vault_expand_neighborhood` (the concepts within one or two relationships of a concept, with the relationships among them) and `mif_vault_find_path` (the shortest paths between two concepts). Both are bounded and take concept ids only, so `mif_vault_search_concepts` also gains `name`, which finds a concept's id from a name that is only roughly right. Their descriptions list the relationship types the loaded ontologies define. With it off, clients are offered exactly the tools they were before. It changes what this device's server offers, not what any search returns, so it is a device setting and cannot be set in `.mif/config.yaml`. See [MCP server](mcp.md#graph-tools) |
| Review notes agents write into files | `reviewFileWrites` | off | List in the agent review panel the notes an agent writes straight into files (`sourceType: agent_inferred`), past the MCP server, from the day this is turned on. Which notes are known is kept in `.mif/agent-review.json`: ids, and no text |
| (asked once) | `reviewFileWritesAsked` | off | Whether you have answered the question that offers the setting above. It is asked once, in a notice that stays, in a vault where agents have written notes |
| MCP write limit | `mcpWriteLimit` | 30 | How many writes MCP clients may make within the write window. Past it a write is refused until earlier ones age out. A plan to relate every pair above a threshold, which you confirm each time, counts as one |
| MCP write window | `mcpWriteWindowMinutes` | 10 | The length of the write window, in minutes |
| Vault purpose | `mcpPurpose` | empty | One line telling an agent what this vault's memory is for |
| Pinned actions | `pinnedActions` | none | Actions pinned in the action box, in the order pinned. Set with the pin on each action. How often you use each action is kept on this device only, not in the settings |
| Developer commands | `showDevCommands` | off | Show the spike commands and write a developer log to the plugin folder |

## Search additions

Three settings add to what search returns: **Context lines in search
results**, **Keyword fusion**, and **Relationship expansion**. Each is off
by default and each works on its own. With all three off, search returns
exactly what it returned before they existed. They apply to the search
dialog, to **Find concepts similar to this note** (context lines only), to
the MCP tool `mif_vault_search_concepts`, and to the
[retrieval evaluation](evaluation.md), which can turn each on or off for one
run.

Keep one on only if the evaluation shows that it helps this vault's own
kinds of question. A change of this kind commonly helps some kinds of
question and hurts others, so compare the strata, not only the total. See
[Measure a retrieval change](../how-to/measure-retrieval.md).

None of them changes the vector store. The store belongs to mif-cli: the
plugin cannot change which text mif-cli embeds for a passage or how it
ranks. Each addition works on the list the store returns.

### What mif-cli already does

mif-cli's default ranking, `hybrid`, already fuses two rankings inside the
binary by reciprocal rank fusion: the semantic one (cosine similarity of
passage embeddings) and a lexical one over passage text. The passage text
of a document is its summary passage (title, entity name, and summary or
opening text) and its body sections. So an exact term in a title, a summary
or a body is already found by the store. The lexical ranking does not read
tags, the namespace, the entity type, relationship types, or the titles of
related concepts: those are what the plugin's keyword ranking adds.

### Context lines

The line for a concept, in this order, with a part left out when the note
does not state it:

```text
[type · entity type] Title | namespace … | tags … | entity … | key: value | summary | valid …, recorded … | type → Title | type ← Title
```

| Part | From |
|---|---|
| Type, entity type, title | The note's `type`, `entity.entity_type`, and `title` |
| Namespace | The note's `namespace` |
| Tags | The note's `tags`, at most 8 |
| Entity | The note's `entity.name`, when it differs from the title |
| Key fields | The text, number, and true-or-false values of the note's `entity` block besides `name` and `entity_type` (where the attributes an ontology declares for the entity type are written), then those of its `properties` block; at most 6, each at most 60 characters. The ontology is not consulted: the line states what the note states |
| Summary | The note's `summary`, at most 120 characters |
| Validity | The note's `temporal.validFrom`, `validUntil`, and `recordedAt`, to the day |
| Relationships | At most 6, both directions, to concepts of the same bundle, each as the relationship type and the other concept's title. Types a bundle or an ontology declares come first, then MIF's core types, then `relates-to`; within those, relationships the concept declares before ones declared to it |

The line is at most 400 characters. When it would be longer, parts are left
out in this order until it fits: the summary, the key fields, the tags, the
validity dates, the namespace, the relationships from the last, the entity
name.

Cost: an answer is longer by up to 400 characters a result.

The line is not embedded. Search by meaning ranks exactly as it does with
the setting off; the line helps a reader weigh a result, and it gives the
keyword ranking more to match.

### Keyword fusion

The keyword ranking is BM25F over three fields of each concept that has an
id: its title (weight 3), its context line (weight 2; empty unless
**Context lines** is on), and its body (weight 1), with `k1` 1.2 and `b`
0.75. A term in `n` of the bundle's `N` concepts weighs
`ln(1 + (N − n + 0.5) / (n + 0.5))`.

Terms are the runs of letters and digits of the text after Unicode NFKC and
lower-casing. There is no stemming and no stop list: `Mondays` does not
match `Monday`. An identifier whose parts are joined by `-`, `_`, `.`, `/`,
or `:` is a term whole, by each part, and by each run of neighbouring
parts, so `CON-P-92` is found by `CON-P-92`, by `P-92`, and by `92`. Text in
scripts written without spaces is also matched by pairs of characters.

The two rankings are fused by reciprocal rank fusion with `k` = 60: a
concept's value is the sum of `1 / (60 + rank)` over the rankings that have
it. The store is asked as before, in the ranking mode the search asked for;
the keyword ranking is cut to the same number of results; the best of the
fused list are returned. At equal values a result of the store comes first.
The entity type and folder filters apply to both rankings, and validity is
applied to the fused list as it is to the store's: a keyword match in a
superseded concept is shown under the concept that replaced it.

A concept only the keyword ranking found is marked as a keyword match. It
has no cosine, so `min_cosine` leaves it out, and it never counts towards
the duplicate threshold. Its passage is the paragraph of its body that
shares the most terms with the query, or its summary or opening text when
the match was in the title or the context line.

Cost and limits:

- The keyword index is built in memory the first time a search needs it
  after the notes changed, and written nowhere. On a test bundle of 3,000
  concepts of 150 words each it took about 0.13 seconds, and about 0.45
  seconds with 600 words each; a query took under a millisecond.
- The keyword ranking reads the notes as they are now, so it also finds
  concepts that changed since the last ingest or were never ingested.
- Rank fusion counts a concept's place in a list, not how strong the match
  was. A question made of common words brings weak keyword matches onto the
  page, and each one takes the place of a result the store ranked lower.
  This is the usual way the change hurts a kind of question.
- When an MCP search covers several bundles, their results are merged by
  the fused value when every bundle has the setting on, and by cosine
  otherwise, with keyword matches last.

### Relationship expansion

After ranking and after superseded versions are folded, each of the first
five results of a page gets up to four related concepts: those one typed
relationship away in either direction, in the same bundle, that hold at the
date asked about (not expired, not superseded, not yet to begin). The most
specific relationship types come first, as in a context line. Each is given
with the relationship's type and direction and its text: its `summary`, or
the first paragraph of its body, at most 300 characters. A related concept
that is itself a result of the page is named with its result number, and
its text is not repeated.

Related concepts are attached to a result. They are not results: they do
not change the order, the count, or the paging.

Cost: an answer is longer by up to 6,000 characters. The MCP tool's size
limit holds: when an answer would pass it, fewer results are returned and
the rest are on the next page.

### Reranking is not offered

A reranker reads the query with each candidate passage and scores the pair,
which needs a second model (a cross-encoder). mif-cli 0.13.0 has no rerank
command, and the plugin loads no model and makes no network call of its
own. Adding one would mean a model download and a new dependency, so there
is no reranking setting. It becomes possible if mif-cli gains a rerank
command that runs on the device.

## Strict mode

With `strictMode` on, the plugin does not save a record that would have an
error in [Diagnostic codes](diagnostics.md). It names the errors and leaves the
note as it is.

- **What it covers:** the commands, dialogs, and panels that change or create a
  concept, quick fixes, bulk changes to relationships, and the write tools of
  MCP clients.
- **Entity files:** a new file in `.mif/entities/` is saved only if its `id` and
  `type` describe the entity it is made for. Without them, no relationship finds
  the entity. If the file is refused, **Add entity reference** adds no reference
  to it either.
- **Repairs:** a change that removes at least one error and adds none is saved,
  so that a record with several errors can be repaired one at a time. Some
  errors hide others, such as an ontology that is not loaded. A repair that only
  shows what was hidden is saved too.
- **New list entries:** **Add citation** and the other **Add** buttons of the
  properties open a dialog, so that you fill in an entry before it is saved.
- **Stricter checks:** `undeclared-attribute`, `undeclared-metadata` and
  `undeclared-namespace` are errors and not warnings.
- **Ontologies:** if a change names an ontology that is not on this device, and
  **Download ontologies from mif-spec.dev** is on, the plugin downloads it
  first. Otherwise it refuses the change.

Strict mode does not hold back:

- what you type in the editor or in Obsidian's own properties;
- what the plugin keeps up to date by itself: the `modified` date, the mirrored
  sections in Sync mode, the `embedding` block, the relationship targets after a
  move, and the end date of a concept that another one supersedes;
- an entity file that is already there, faulty or not: a new reference to its
  entity is saved;
- a second file for an entity that another file already describes: that is the
  warning `repeated-entity`, and strict mode refuses only errors;
- undoing a bulk change to relationships, which puts back what was there;
- the relationships of other concepts that are pointed at another concept,
  because an MCP client superseded or merged the one they led to, or because you
  rejected a concept that superseded an older one;
- a change that leaves the record itself without errors, but not another record
  that links to it. The other record then shows the error.

## Ontologies to load

Nothing is built into the plugin: an ontology is either a file in the
bundle's `.mif/ontologies/` or one in this device's download cache, which
holds what was downloaded because a concept declared it (with what it
extends) and whatever **MIF: Download all ontologies from the spec catalog**
fetched. A bundle file wins over a cached ontology of the same id.

With `ontologyScope` at `all`, the default, a bundle works with every
ontology in the cache. What is loaded then depends on what this device
happens to have downloaded, so two devices can offer different entity types
for the same vault.

With `vault`, a bundle loads:

- every file in its own `.mif/ontologies/`;
- the ontologies its concepts declare in `ontology.id`;
- the default ontology;
- everything any of those extend, at any depth.

Each is taken from the bundle's files first and from the cache otherwise. No
other cached ontology is loaded for that bundle. An ontology a concept
declares is never left out: it is loaded as soon as a note declares it, and
let go once no note in the bundle does.

What follows the loaded set, and so changes with the scope:

- the entity types, namespaces, and relationship types that the checks, the
  new-concept dialog, the action box, the properties panel, the ontology
  views, and bases offer;
- what the MCP server offers: the ontologies listed and served as resources,
  the entity types of `mif_vault_list_entity_types`, subtype matching in
  filters, and the relationship types named in the descriptions of the graph
  tools.

The bundle report (**MIF: Open bundle report**) has a line per bundle with
the scope, each ontology loaded with its version and whether it came from a
bundle file or the cache, and under `vault` why it is loaded and which cached
ontologies were left out. The setting's own description in **Settings → MIF**
says the same, and an MCP client reads it from `mif_vault_get_status`.

The key can be set in a bundle's `.mif/config.yaml` like the retrieval
settings below, so that every device loads the same ontologies for the
bundle whatever its cache holds.

## Retrieval settings in the vault configuration file

Two devices that open the same vault with different settings get different
answers from it: other freshness, other duplicates, another gap report. To
make the answers the same everywhere, a bundle can carry its retrieval
settings in its own configuration file, `<bundle>/.mif/config.yaml`, the file
that already holds its relationship types. It is part of the vault, so it is
versioned and synced with the notes.

The settings go under the plugin's own key, `obsidian_mif`, in a `retrieval`
map. The names are the keys in the table above:

```yaml
# <bundle>/.mif/config.yaml
namespaces:
  wd: https://example.test/widgets#

obsidian_mif:
  retrieval:
    freshThreshold: 0.8
    ageingThreshold: 0.5
    duplicateThreshold: 0.6
    similarThreshold: 0.55
    mislinkThreshold: 0.1
    accessTracking: false
    accessReinforcesFreshness: true
    backgroundIngest: true
    writeEmbeddingReference: true
    embeddingModel: "all-MiniLM-L6-v2"
    contextLines: false
    keywordFusion: false
    relationshipExpansion: false
    ontologyScope: vault
```

Every key is optional. The MIF configuration schema allows other top-level
keys, so the block does not make the file invalid for other MIF tools, which
ignore it.

### Which settings

| Key | Accepts |
|---|---|
| `freshThreshold` | A number above 0, at most 1 |
| `ageingThreshold` | A number from 0 to 1, below `freshThreshold` |
| `duplicateThreshold` | A number from 0 to 1 |
| `similarThreshold` | A number from 0 to 1 |
| `mislinkThreshold` | A number from 0 to 1 |
| `accessTracking` | `true` or `false` |
| `accessReinforcesFreshness` | `true` or `false` |
| `backgroundIngest` | `true` or `false` |
| `writeEmbeddingReference` | `true` or `false` |
| `embeddingModel` | Text, at most 200 characters; empty for no expectation |
| `contextLines` | `true` or `false` |
| `keywordFusion` | `true` or `false` |
| `relationshipExpansion` | `true` or `false` |
| `ontologyScope` | `all` or `vault` |

`ontologyScope` is in this list though it is not about search: it decides
which entity types and relationship types a device offers and checks, and
which the MCP server describes, so it has to be the same on every device for
those to agree. See [Ontologies to load](#ontologies-to-load).

No other setting of this device is read from the file. The MCP token and port, the mif-cli
path, the bundle roots and excluded folders, and everything about how
Obsidian looks stay on the device.

`accessTracking` in the file turns counting on or off for everyone who opens
the vault; the counts themselves stay on each device, in
`.mif/local/access.json`.

To try a value without changing the file or this device's settings, give it
to one run of the [retrieval evaluation](evaluation.md): any setting in the
table above can be set for a single run, which records it.

### Which value wins

For each setting, per bundle:

1. The value in the bundle's `.mif/config.yaml`, when it sets one. The
   reports call this source *vault file* (`vault`).
2. Otherwise this device's setting (`device`).
3. A device setting that was never changed is the built-in value (`default`).

Each bundle has its own file, so two bundles in one vault can differ. A note
is judged by the settings of the bundle it is in. With nothing in the file,
everything behaves as it did before the file could hold settings.

In **Settings → MIF**, a setting the file sets shows the file's value, says
which file sets it, and cannot be changed there. When several bundles
disagree, the row says what each bundle uses and shows no single value. When
one bundle's file sets a value and another bundle has none, the control stays
open, because it still sets the value for that other bundle.

### A value the file gets wrong

A value of the wrong type or out of range, a key that is not a retrieval
setting, or an `ageingThreshold` that is not below `freshThreshold`, is
reported with the bundle's other configuration problems: in the bundle
report, and in the MCP `settings` report. That setting then takes this
device's value. The bundle's relationship types are not affected.

### Seeing what is in force

- The bundle report (**MIF: Open bundle report**) has a line per bundle with
  every retrieval setting, its value, and its source.
- An MCP client gets the same from `mif_vault_get_status` with
  `report: "settings"`. See [MCP server](mcp.md).

### Changing the file

Edit `.mif/config.yaml` in any editor, then run **MIF: Reload bundle
configuration** (or **Rescan all bundles**, or restart Obsidian). Obsidian
does not report changes inside folders whose names start with a dot, so the
plugin does not see an edit until then.

**MIF: Write retrieval settings to the vault configuration** writes the
settings now in force for a bundle into its file, creating the file if it is
not there, and reloads. It changes nothing else in the file. It writes
`embeddingModel` only when a model is known: the expected model is set, or
the bundle's notes name a single model in their `embedding` blocks. See
[Commands](commands.md).

## Names for the process diagram

The [process diagram](../how-to/process-diagram.md) is drawn from records whose
types your ontology names. The section `process_diagram` under `obsidian_mif`
in `<bundle>/.mif/config.yaml` says which names those are. This device has no
setting for it. After an edit, select **Refresh** in the open diagram.
If none is open, run **MIF: Reload bundle configuration**.

| Key | Holds | Needed |
|---|---|---|
| `processes` | Entity types of a process record | Yes |
| `contains` | Relationship types from a process to its elements | Yes |
| `order` | Relationship types from an element to the one that comes next | Yes |
| `steps`, `decisions`, `events`, `exceptions` | Entity types of each kind of element | No. An element of any other type is drawn in a form of its own, and named below the diagram |
| `exception_links` | Relationship types between an exception and other elements | No |
| `described_by` | Relationship types from a step to the process that describes it. A process is not itself an element of another one: use a step that it describes | No |
| `details` | Entity attributes whose value stands below an element's name. A value that is a list or a map is not shown | No |
| `branches` | Where a decision states its branches, as in the next table | No |

Each key except `branches` holds a list of names. Name each entity type and each
relationship type once only, in one list. Write an entity type exactly as the
records do. For a relationship type, `goesTo`, `goes_to`, and `goes-to` are the
same.

| Key in `branches` | Holds | Needed |
|---|---|---|
| `attribute` | The entity attribute with the list of branches | Yes |
| `label` | The key of a branch's label | Yes |
| `target` | The key that holds the `entity_id` of the element the branch leads to | Yes |
| `condition` | The key of a branch's condition, in words | No |
| `default` | The key that is `true` for the branch to take when no other fits | No |

### Mistakes in the section

- **A mistake of form** is a key that the plugin does not know, a value of the
  wrong kind, a missing key, or a type named twice. No diagram is drawn. The
  diagram's window and the bundle report name each mistake. A section with
  nothing in it counts as missing: only the diagram's window says so.
- **A name that no record has** does not stop the diagram. It is listed under
  **Names in the configuration that no record has** when it is in `processes`,
  `contains`, `order`, or `attribute` or `condition` of `branches`. Names of
  elements are listed when no record has any of them. If no record has a type in
  `processes`, there is no diagram, and the window shows the names instead.
- **A wrong name in** `steps`, `decisions`, `events`, or `exceptions` shows under
  **What does not fit together**, for each element of that type, as a type that
  the section does not name.
- **A wrong key in** `label` or `target` of `branches` shows under **What does
  not fit together**, as branches with no label or no target.
- **A name that finds nothing in** `exception_links`, `described_by`,
  `details`, or `default` is not listed, because a process can do without
  these.

To decide whether the configuration or the records are wrong, see
[Correct what does not fit together](../how-to/process-diagram.md#correct-what-does-not-fit-together).
