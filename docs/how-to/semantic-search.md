---
id: f069aae6-9344-56a7-9071-877176a455d6
type: procedural
created: 2026-10-08T15:18:08Z
modified: 2026-12-11T22:42:09Z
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
description: Connect mif-rs's mif-cli, ingest concepts, search by meaning, keep the vector store current, find duplicates and missing relationships, and make every computer that opens the vault search it the same way (desktop only).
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

A stored ingest also writes an `embedding` block into the note's frontmatter,
the MIF EmbeddingReference: `model`, `modelVersion` (the model's hub
revision), `dimensions`, `normalized`, and `vectorUri: urn:mif:vector:<id>`,
the vector's address in the store. The vector itself is not written to the
note, and the block is written only once you have left the note, never
while you are editing it. To keep notes untouched, turn off **Settings → MIF → Write the
embedding reference into notes**; the store is the same either way, and
blocks already written stay.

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
- The **MIF bundle report** shows one line per vector store: documents
  stored, notes changed since ingest, notes never ingested, and stored
  documents whose note is gone. **Prune…** (or **MIF: Prune the vector
  store**) lists those and removes them once you confirm. No note is touched.

Coverage comes from a record the plugin keeps beside the store,
`.mif/ingest-ledger.json`, because `mif-cli` cannot list what its store
holds. A note ingested by another tool shows as never ingested until you run
**Ingest new and changed**, which skips what the store already has.

## 5. Find duplicates and missing relationships

- **MIF: New concept** lists existing concepts that resemble the title as
  you type it, and a notice names any concept a new note closely resembles
  the first time it is ingested. Both use **Duplicate threshold**.
- The **MIF related** panel has a **Semantically related** section: the
  open concept's nearest neighbours in the store. **Add as relationship**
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
use the same `mif-cli` version on both. The path to `mif-cli`, the MCP port and token,
and the bundle roots stay per computer.
[Settings](../reference/settings.md#retrieval-settings-in-the-vault-configuration-file)
lists which settings the file can hold and what happens to a value it gets
wrong.
