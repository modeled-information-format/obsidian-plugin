---
id: f069aae6-9344-56a7-9071-877176a455d6
type: procedural
created: 2026-10-08T15:18:08Z
modified: 2026-12-12T00:10:00Z
namespace: _procedural/learning
title: Search concepts by meaning with mif-cli
tags:
- how-to
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-10-08T15:18:08Z
  recordedAt: 2026-10-08T15:18:08Z
  ttl: P1Y
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: Search concepts by meaning with mif-cli
  entity_type: how-to-guide
description: Connect mif-rs's mif-cli, ingest concepts, search by meaning, keep the vector store current, find duplicates and missing relationships, make every computer that opens the vault search it the same way, and change the embedding model without losing the working index (desktop only).
diataxis_type: how-to
---

# Search concepts by meaning with mif-cli

Desktop only. Uses [mif-rs](https://github.com/modeled-information-format/mif-rs)'s
`mif-cli`, version 0.13.0 or later; the plugin itself sends nothing over the
network.

## 1. Connect the binary

1. Install `mif-cli` (`cargo install mif-cli`), or build it
   (`cargo build --release -p mif-cli` in mif-rs).
2. **Settings → MIF → mif-cli path:** leave it empty if `mif-cli` is on your
   `PATH` or in `~/.cargo/bin`, `/opt/homebrew/bin`, or `/usr/local/bin`;
   otherwise enter the absolute path to the binary. Then **Test** — a notice
   shows its version and the binary it ran. With a `mif-cli` older than
   0.13.0 the notice says so, and the mif-cli commands stay hidden until it
   is updated.

## 2. Ingest

- **MIF: Ingest this note into the vector store** — the open concept.
- **MIF: Ingest this bundle into the vector store** — every new or changed
  concept in the bundle. Concepts the store already holds unchanged are
  skipped; the notice counts them and lists any `mif-cli` refused (for
  example, schema-invalid notes) and why.

Embeddings go to the bundle's `.mif/vectors.db`. The first ingest downloads
the embedding model `all-MiniLM-L6-v2` from Hugging Face and caches it.

The ingest records which model built the index, with the plugin and
`mif-cli` versions, in the bundle's `.mif/index.json`. From then on a search
with a `mif-cli` that embeds with another model is refused and says why; see
[section 8](#8-change-the-embedding-model).

An ingest of the bundle also writes an `embedding` block into the
frontmatter of every concept the index holds, the MIF EmbeddingReference:
`model`, `modelVersion` (the model's hub revision), `dimensions`,
`normalized`, and `vectorUri: urn:mif:vector:<id>`, the vector's address in
the store. Ingesting one note writes that note's block. The vector itself is
not written to the note, and the block is written only once you have left
the note, never while you are editing it. The rule is all or none:

- **On** (the default): every concept the active index holds carries the
  block. Notes stored by background ingest get theirs at your next ingest of
  the bundle; until then the bundle report says how many are without.
- **Off**: turn off **Settings → MIF → Write the embedding reference into
  notes**, then run **MIF: Remove embedding blocks from notes** to take out
  the ones already written. It lists what it will do and asks first.

The store is the same either way.

A store written by `mif-cli` 0.12.0 or earlier keeps working, but its
documents have no passage text: no snippet, and no entity type to filter by.
Ingest the bundle again to add them. The bundle report counts such documents.

## 3. Search

- **MIF: Semantic search** — type a query and press Enter. Each result shows
  the note, the heading of the passage that matched, and that passage's
  text; click it to open the note at that heading. **Only** narrows results
  to one entity type (`entity.entity_type`) or one folder.
- **MIF: Find concepts similar to this note** — concepts closest to the open
  one (ingest it first).

Search ranks by meaning and by exact terms together, so an identifier finds
the passage that holds it. The number beside a result is the cosine
similarity of its best passage, from 0 to 1.

Both dialogs list what holds now:

- A concept's row shows the validity dates it states, for example
  `valid from 2026-01-01, recorded 2026-01-01`.
- When a concept that has been superseded matches, it is not a row of its
  own. It appears under the concept that replaced it, as a muted line that
  starts **Superseded version**, with its validity dates and the start of
  the passage that matched. Click it to open the old note. A concept that
  matched only through a version it replaced has no number beside it.
- A concept that has expired with nothing replacing it, or is not valid
  yet, is left out. The line under the results counts what was folded and
  what was left out.
- Tick **Include expired, superseded, and not-yet-valid concepts** to see
  every match as a row of its own, in the store's order. Rows that are not
  current are marked `expired`, `superseded`, or `not yet valid`, and name
  the concept that replaced them.

Three settings can add to what search returns. Each is off until you turn
it on in **Settings → MIF**, and each works alone:

- **Context lines in search results** puts one line above each passage that
  says what the concept is: its type, tags, key fields, and typed
  relationships. It does not change what mif-cli embeds or how it ranks.
- **Keyword fusion** also ranks the notes by the words they share with the
  query, including words in tags and in the titles of related concepts when
  context lines are on, and merges that ranking with the store's. A result
  only the keyword ranking found shows **keyword match** in place of a
  number.
- **Relationship expansion** lists, under each of the first five results,
  the concepts one typed relationship away, with the start of their text.

Turn one on only after measuring it on your own questions: a change like
these commonly helps some kinds of question and hurts others. See
[Measure a retrieval change](measure-retrieval.md), and
[Search additions](../reference/settings.md#search-additions) for exactly
what each does and costs.

The store keeps old versions on purpose: that is how a match in an old
version still leads you to the current one. To see how a concept came to be
superseded, open it and look at the related panel, or read
[Track freshness and validity](freshness.md).

## 4. Keep the store current

- Turn on **Settings → MIF → Background ingest**. A concept is then
  ingested a few seconds after it is added or changed, and when Obsidian
  starts the plugin ingests whatever was added or changed while it was not
  running, including notes written by other tools. This updates the store
  only: no note is written, whatever the embedding reference setting says.
  It works in Observe and Sync mode alike, and only for a bundle that
  already has a vector store, so ingest the bundle once first. With it off,
  nothing is ingested until you run a command.
- Background ingest waits for an open editor to save before it reads a
  note, runs one `mif-cli` at a time against a store, and ingests a note
  again if it changed while `mif-cli` was running.
- **MIF: Open vector store coverage** lists concepts that were never
  ingested, concepts that changed since they were, and notes `mif-cli`
  refused on their last ingest, with the reason. **Ingest new and
  changed** brings the store up to date.
- **While an ingest of a bundle runs,** that panel shows how many of the new
  and changed notes are done, which note `mif-cli` is on, how long it has
  taken, and about how long is left, whoever started it. The status bar shows
  it too, also for the catch-up at startup. **Stop** ends it. What was
  stored stays stored and is recorded with each batch of 40 notes, so an
  interrupted ingest goes on where it was. Embedding is most of the time:
  about 0.4 seconds for a note on a fast laptop. Unchanged notes take none.
- The **MIF bundle report** shows one line per vector store: documents and
  passages stored, the index's embedding model, notes changed since ingest,
  notes never ingested, and stored documents whose note is gone. **Prune…**
  (or **MIF: Prune the vector store**) lists those and removes them once you
  confirm. No note is touched.
- **MIF: Verify the vector index** (or **Verify the index** in the coverage
  panel) checks the index beyond coverage: the model it was built with
  against the one `mif-cli` uses now, the documents and passages `mif-cli`
  counts in the store against the bundle's concepts and the ledger, and a
  digest of what was ingested. After the index has been built again, it
  says whether the digest matches the one before and how the counts moved.

Coverage comes from a record the plugin keeps beside the store,
`.mif/ingest-ledger.json`, because `mif-cli` cannot list what its store
holds. A note ingested by another tool shows as never ingested until you run
**Ingest new and changed**, which skips what the store already has.
[Content hash and index digest](../reference/content-hash.md) says exactly
how the ledger's hash of a note and the index digest are computed, so that
both can be checked outside the plugin.

To build an index again from nothing, delete the store file
(`.mif/vectors.db`) and run **MIF: Ingest this bundle into the vector
store**. The ledger starts again with the store, and what the index held
before is kept in `.mif/index.json` for **Verify the vector index** to
compare with.

## 5. Find duplicates and missing relationships

- **MIF: New concept** lists existing concepts that resemble the title as
  you type it, and a notice names any concept a new note closely resembles
  the first time it is ingested. Both use **Duplicate threshold**. Both
  compare against every stored concept, expired and superseded ones
  included, so a new note that repeats an old version is still caught.
- The **MIF related** panel has a **Semantically related** section: the
  open concept's nearest neighbours in the store, expired ones included. **Add as relationship**
  opens the relationship dialog with that neighbour as the target.
- **MIF: Open relationship gap report**, then **Compare**: pairs of concepts
  at or above **Similar threshold** with no typed relationship in either
  direction, and typed relationships whose two ends score at or below
  **Mislink threshold**. It runs `mif-cli` once per concept, so a large
  bundle takes a while. Each list shows 100 pairs at a time;
  **Show 100 more** adds the next.

The three thresholds are cosine similarities in **Settings → MIF**. The
defaults (0.55, 0.55, 0.1) are starting values: adjust them to what the
reports show for your notes. A bundle can carry its own in its
configuration file; see step 7.

## 6. Act on relationship gaps

After **Compare**, each list has its own filters: the cosine to stop at,
entity type, the same entity type on both sides, and words in the titles or
paths. **Related, not similar** also filters by relationship type. Filters
hide pairs; they change nothing.

A cosine is compared as it is shown, to two decimals: **at or above 1.0** keeps
every pair shown as 1.00. Give more decimals (0.996) to compare more closely,
and point at a score to see all of it. When the threshold leaves nothing, the
list says which score comes nearest.

Act on one pair from its row, or tick pairs, up to 100 at a time, and use the
buttons above the list. **Select the first 100** takes the first 100 the
filter keeps; when they are done, it takes the next.

- **Similar, not related.** **Add relationships** declares one type on both
  notes of each pair, so it offers only types that read the same from both
  ends. **Not related** remembers that the pair needs none.
- **Related, not similar.** **Change type** and **Remove** act on the
  relationships between the pair, or only on those of the type in the filter.
  `supersedes` is history and is left alone. **Keep as is** remembers that
  they are right.

A target is written as the bundle writes them, relative (`../folder/note.md`)
or bundle-absolute (`/folder/note.md`), where nine in ten are alike. In a
mixed bundle it is written as most of the note's own are, or where it has
none, as most of the bundle's. The same goes for what an MCP client adds, for a
superseding concept, and for what **Add relationship** starts at.

To add to every pair at once, give **Similar, not related** a threshold and
use **Add to all**. It covers all the pairs at or above it that the other
filters keep, however many, except those marked not related, which it leaves
out even while they are shown. The confirmation says how many relationships
and notes that is, and the most any one note gains. Pairs multiply: 60 notes
alike in every pairing are 1,770 pairs, and 59 new relationships on each. Past the **Bulk add limit**
(1,000 relationships unless you change it in settings), you must type the
number of relationships before it can go ahead.

Each change to notes is confirmed first with how many relationships and notes
it covers, and can be stopped. Deciding several pairs at once is confirmed
too. A note that is being edited is left as it is and named afterward.

To undo, use **Undo** in the notice or at the top of the panel, or **Undo
history** there, or run **MIF: Undo bulk relationship changes**:

- The history holds the last 200 actions, an agent's included, and any of them
  can be undone, also after a restart.
- A note is put back as it was. One edited since keeps its edits, and only
  the relationships are taken back; one being edited now is left, and undoing
  again retries it.
- Decisions go back to what each pair held before. A pair decided again since
  is left. Two or more decisions made together that this device has no record
  of, such as ones synced from another, are listed too and can be taken back,
  but not what they replaced.
- There is no redo. A change made to a note that has been renamed since
  cannot be undone from here.
- The history is kept on this device, outside the vault, and holds the text
  of the notes changed. If it cannot be saved, the action is not made.

What you decide is kept in the bundle, in `.mif/gap-decisions.json`, and
changes no note. **Show decided pairs** lists them again, with **Undecide**.

## 7. Make two computers search one vault the same way

Settings are kept per computer. Two computers that open the same vault with
different thresholds report different duplicates, gaps, and freshness. To
give both the same answers, put the settings in the vault:

1. On the computer whose settings you want, open a note of the bundle and
   run **MIF: Write retrieval settings to the vault configuration**. It
   lists what it will write and asks first.
2. It writes the settings into the bundle's `.mif/config.yaml`, under
   `obsidian_mif.retrieval`, and leaves the rest of the file as it was.
3. Commit or sync `.mif/config.yaml` with the notes, as you do the rest of
   the vault.
4. On the other computer, once the file has arrived, run **MIF: Reload
   bundle configuration**. Obsidian does not report changes under `.mif/`,
   so the plugin reads the file again only then, or at the next start.

From then on the file's values are used on both, whatever each computer's
own settings say. **Settings → MIF** shows them as set by the file and does
not let you change them there. To change one, edit the file and reload.

To check, open the bundle report on each computer: its line of retrieval
settings should say *vault file* beside every value and show the same
values. An agent can check with `mif_vault_get_status` and
`report: "settings"`.

This makes the settings the same. It does not make the two vector stores the
same: unless you sync `.mif/vectors.db` itself, each computer ingests into
its own with the `mif-cli` it has installed. Ingest the bundle on both, and
use the same `mif-cli` version on both. `.mif/index.json` and the ledgers
describe the store files beside them: sync or version them if, and only if,
you do the same with the store files. The path to `mif-cli`, the MCP port
and token, and the bundle roots stay per computer.
[Settings](../reference/settings.md#retrieval-settings-in-the-vault-configuration-file)
lists which settings the file can hold and what happens to a value it gets
wrong.

## 8. Change the embedding model

A vector index can only be searched with the model that built it. `mif-cli`
has no model option: a new `mif-cli` release may embed with another model,
or another version of the same one. The plugin notices, because the index
names its model:

- Search, **Find concepts similar to this note**, the duplicate check, and
  the gap report are refused, with a message that names the index's model
  and the model `mif-cli` uses now. Nothing is returned from a store the
  query does not fit.
- Ingesting one note and background ingest store nothing and say why. The
  existing index is never given vectors of a second model.

The existing index keeps working with the `mif-cli` that built it. To move
to the new model without a gap:

1. **Keep the old binary.** Copy the `mif-cli` that built the index
   somewhere you can point **mif-cli path** at later. You need it to search
   the old index while you compare.
2. With the new `mif-cli` in use, run **MIF: Build an index for the current
   model**. It says which two models are involved and asks. It then ingests
   every concept into a second index, `.mif/vectors.<model>.db`, with its
   own ledger, beside the first. The first index stays the active one and is
   not changed, and no note is written. It takes as long as a first ingest.
3. Run **MIF: Verify the vector index** once the build is done, and compare
   the new index's line in the report with the active one's: the same
   number of documents, and the same digest, mean both hold the same
   concepts with the same content. The MCP `store` report gives the same
   figures.
4. Compare what the two return. Each index answers only the `mif-cli` that
   matches it, and the search commands use the active index. So: set
   **mif-cli path** to the old binary, run your questions with **MIF:
   Semantic search**, and note what comes back. Set it to the new binary,
   run **MIF: Switch the active index**, pick the new index, and run the
   same questions. Judge on your own questions and the notes you know
   should answer them. To put numbers on it, write the questions down once
   and run **MIF: Run the retrieval evaluation** against each index, with
   the matching binary, then **MIF: Compare two evaluation runs**: it
   searches the index you choose without switching the active one. See
   [Measure a retrieval change](measure-retrieval.md).
5. Keep the index you prefer active. To go back to the old one, run
   **MIF: Switch the active index** again and set **mif-cli path** back to
   the old binary; switching to an index the binary in use cannot query
   asks first. Switching changes one line of `.mif/index.json`. Search,
   similarity, coverage, the gap report, prune, and background ingest use
   the active index.
6. Run **MIF: Ingest this bundle into the vector store** once. With
   **Write the embedding reference into notes** on, this rewrites each
   note's `embedding` block to name the new model.
7. When you are sure, run **MIF: Remove an inactive index** and pick the old
   one. It deletes that store, its ledger, and its registry entry.

While a second index exists, ingests go to the index whose model the
`mif-cli` in use has, whichever is active. The inactive one therefore falls
behind as notes change; ingest the bundle with its binary before comparing
again.

### An index built before models were recorded

A `vectors.db` from an earlier plugin version has no model on record. It is
searched as before, and nothing is refused. The bundle report says the model
is not recorded. It is recorded by your next ingest of the bundle that
stores at least one note, from what `mif-cli` reports. If nothing has
changed and you know the `mif-cli` in use built the index, run **MIF: Record
the current model as this index's model**.

If you already replaced `mif-cli` and the old index was built by another
model, do not record the current one. Set **Settings → MIF → Expected
embedding model** to the model that built it (the `model` in a note's
`embedding` block names it). Search is then refused instead of answering
from mismatched vectors, and **Build an index for the current model** builds
the new index beside it.

