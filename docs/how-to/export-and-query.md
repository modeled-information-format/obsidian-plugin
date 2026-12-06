---
id: 9ded833c-7ca0-52b9-a70c-6f3b7c362d8d
type: procedural
created: 2026-10-08T15:18:08Z
modified: 2026-12-06T21:09:08Z
namespace: _procedural/learning
title: Export JSON-LD and query MIF data
tags:
- how-to
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-10-08T15:18:08Z
  recordedAt: 2026-10-08T15:18:08Z
  ttl: P1Y
relationships:
- type: relates-to
  target: ../reference/api.md
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: Export JSON-LD and query MIF data
  entity_type: how-to-guide
description: Export JSON-LD projections, check round trips, and use MIF values, nested ones included, in Obsidian's Properties panel, search, graph, Bases, and Dataview.
diataxis_type: how-to
---

# Export JSON-LD and query MIF data

## Export JSON-LD

| Command | Exports |
|---|---|
| **MIF: Export this note as JSON-LD** | the open concept |
| **MIF: Export this note's folder as JSON-LD** | its folder |
| **MIF: Export all bundles as JSON-LD** | every bundle; projections of deleted concepts go to the trash |

Files go to `dist/jsonld/<bundle>/<path>.jsonld` (spec §3.2; change the
folder in settings), byte-identical to MIF's `mif_convert.py emit-jsonld`
except that a whole-number float such as `1.0` is written `1`. They are
derived output: if the vault is a git repository, ignore the folder. To see
`.jsonld` files in the file explorer, turn on **Settings → Files and links →
Detect all file extensions**.

The **MIF JSON-LD** panel (**MIF: Open JSON-LD panel**) shows the open note's
projection live, with **Copy** and **Export**.

## Check round trips

**MIF: Check that every concept round-trips losslessly** converts every
concept to JSON-LD and back and lists any that change (spec Invariant 4).

## Use nested properties in Obsidian's own tools

MIF keeps `temporal`, `provenance`, `entity`, `citations`, `relationships`
and a few more in nested objects. Obsidian's Properties panel, property
search, and the property picker in Bases only read top-level values. The
plugin bridges each of them without changing a note.

### Properties panel

With **Nested properties in Obsidian's Properties panel** set to **Fields**
(the default), a nested row shows one line saying what it holds. Open it to
edit the fields in place; a change is written to that line of the note and
nothing else. Relationships are listed to read, with a link to the Related
panel, which keeps the `## Relationships` section in step.

**Hidden** removes the nested rows and adds a line under the note's
properties that opens the MIF properties panel. Fields relies on a part of
Obsidian that is not in its public API; if an Obsidian update changes it,
the plugin hides the rows instead and says so in the developer log.

On Obsidian 1.16 and later the plugin also reserves the nested property
names, so the property type menu cannot set, say, `temporal` to text.

### Bases

Bases can read inside an object, but only through a formula. **MIF: Create
or update the concepts base** writes `MIF/MIF concepts.base` with one formula
for every nested value: those the MIF schema defines, the attributes your
ontology's entity types declare, and the keys more than one of your notes
carry. They appear in the base as `formula.provenance_trust_level`,
`formula.entity_family`, `formula.temporal_valid_from`, and so on, ready to
show as columns, filter, sort, and group by. Run the command again when the
ontology or the notes gain new keys; your own views, filters, and formulas
are kept.

In any base, the **MIF table** view shows the base's own properties plus
entity type, valid-from and expiry dates, relationship counts, MIF level,
freshness, trust, and issue counts for each note, respecting the base's
filters, sort, and grouping. Expiry here counts `ttl`, which a formula
cannot.

### Search

**MIF: Find concepts by property** asks for one or more conditions on any
property, such as *Trust level is user_stated* or *Valid from is before
2026-11-01*, lists the concepts that match, and opens the result as a base
(`MIF/MIF search.base`, rewritten on each search).

To use Obsidian's own search bar instead, turn on **Search inside nested
properties**. A dotted name then reaches inside a property:

```text
[provenance.trustLevel:user_stated]
[entity.family:verification]
[citations.title:workflow]
[temporal.validUntil]
```

The same works in `query` blocks and in the graph's colour groups. This
setting is off by default because it changes how an internal part of
Obsidian's search behaves; if an update to Obsidian moves that part, the
plugin leaves search untouched and tells you once.

### Graph

Obsidian's graph and backlinks already show every relationship that points
at a note, because the `## Relationships` section is made of links. Turn on
**Relationship types on Obsidian's graph** to have each of those edges say
what kind of relationship it is. It is off by default for the same reason as
the search setting. Relationships to `urn:mif:` targets have no note to
point at; the typed relationship graph (**MIF: Open typed relationship
graph**) shows those.

## Dataview and scripts

`app.plugins.plugins.mif.api` is read-only and computed live:

```js
// DataviewJS
const mif = app.plugins.plugins.mif.api;
dv.table(["Note", "Level", "Freshness", "Trust"],
  mif.concepts().map((c) => [dv.fileLink(c.path), c.level, c.freshness ?? "", c.trust ?? ""]));
```

See the [API reference](../reference/api.md). Plain frontmatter fields (type,
namespace, provenance) are also available to Dataview directly.

## Relationships

- relates-to [Plugin API](../reference/api.md)
