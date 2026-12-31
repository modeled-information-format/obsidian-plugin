---
id: ca9a36df-7dfc-4f82-919e-f290aedddea9
type: semantic
created: 2026-11-27T06:30:00Z
modified: 2026-12-31T06:45:34Z
namespace: semantic/reference
title: MCP server
tags:
- reference
- mcp
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-11-27T06:30:00Z
  recordedAt: 2026-11-27T06:30:00Z
  ttl: P1Y
provenance:
  "@type": Provenance
  sourceType: agent_inferred
  trustLevel: moderate_confidence
  agent: claude-code
  sourceRef: Written by an AI agent from the plugin source (src/mcp); tool and prompt names are pinned by tests/mcp.test.ts, and behaviour through a client by evals/mcp-client
relationships:
- type: relates-to
  target: ../how-to/mcp-server.md
- type: relates-to
  target: settings.md
- type: relates-to
  target: files.md
- type: relates-to
  target: ../adr/ADR-002-mcp-server.md
citations:
- "@type": Citation
  citationType: specification
  citationRole: source
  title: "Model Context Protocol specification, revision 2026-07-28"
  url: https://modelcontextprotocol.io/specification/2026-07-28
  accessed: 2026-11-26
- "@type": Citation
  citationType: specification
  citationRole: source
  title: "MIF: Modeled Information Format specification"
  url: https://mif-spec.dev/
  accessed: 2026-11-26
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: MCP server
  entity_type: reference-document
description: The plugin's MCP server - its address and security, tools, prompts, resources, the form of its results, its write rules, and what it sends to a listening client.
diataxis_type: reference
---

# MCP server

Desktop only; off until a vault turns it on. Its settings are in
[Settings](settings.md) (the rows that begin "MCP", and "Vault purpose").

## Server

| | |
|---|---|
| Name | `mif-vault` |
| Protocol | Model Context Protocol, revision 2026-07-28; clients of the 2025 revisions are also served |
| Transport | Streamable HTTP, stateless, at `http://127.0.0.1:<port>/mcp` |
| Port | 27182 by default, one per vault; if it is in use the server stays off and says so |
| Authentication | `Authorization: Bearer <token>`; the token is per vault |
| Refused | a `Host` or `Origin` that is not this computer (403), a missing or wrong token (401, and the message says which), OAuth discovery and registration paths such as `/register` and `/.well-known/oauth-*` (404, with a message that the server takes a Bearer token and has no OAuth), any other path (404), a body over 1 MiB (413) |

Every tool and prompt name begins `mif_vault_`, so none collides with the
tools of mif-rs's own MCP servers.

## Read tools

Always offered.

| Tool | What it does | Main options |
|---|---|---|
| `mif_vault_search_concepts` | Finds concepts by meaning, or the concepts nearest to one, as they hold at the date asked about: a match in a superseded concept is a note under the concept that replaced it, and every result states its validity dates and trust. Needs `mif-cli` and an ingested bundle. | `query`, `similar_to`, `min_cosine`, `mode`, `entity_type`, `folder`, `bundle`, `include_expired`, `as_of`, `limit`, `offset` |
| `mif_vault_get_concept` | Reads one concept by path, id, title, or a code in its title. Where the vault tracks access, states how often and how lately the concept was read on this device (`local_access`), and counts this read. | `include_body`, `section`, `max_chars`, `include` (citations, provenance, entities), `include_frontmatter`, `as_of` |
| `mif_vault_list_relationships` | Lists typed relationships of one or several concepts: in one call, those each concept declares and those other concepts declare to it, with the entity type of the concept asked about and of each related concept that declares one. | `direction`, `types`, `depth`, `combine` (each, intersect, union, subtract), `path`, `path_to`, `neighbor_counts`, `counts_only`, `as_of` |
| `mif_vault_list_concepts` | Lists concepts by their facts. | `type`, `namespace`, `entity_type`, `folder`, `bundle`, `title_contains`, `freshness`, `trust`, `relationship`, `group_by`, `sort`, `limit`, `offset` |
| `mif_vault_list_entities` | Lists the entities concepts refer to. | `type`, `name_contains`, `bundle`, `referenced_by`, `include_references`, `group_by_type` |
| `mif_vault_get_status` | Reports on the vault: `graph` (counts, freshness, trust, ontologies, under `ontology_scope` per bundle the scope in force (`all` or `vault`) and where it is set, each ontology loaded with its version, whether it came from a bundle file or this device's cache and why it is loaded, and how many cached ontologies the scope left out and which, ids carried twice, concepts awaiting review, and whether access is tracked, with each bundle's access file and how many concepts it holds), `store` (per bundle: vector store coverage, and under `index` the bundle's vector indexes as `.mif/index.json` records them: for each its store file, whether it is the active one, embedding model, model version, dimensions, plugin and mif-cli versions, when it was built and last written, documents and passages when last counted, ledger entries, the index digest, and what it held before it was built again with whether the digest matches; the model of the mif-cli in use when this device knows it; the expected model; why search is refused, if it is; and how many concepts the active index holds carry a matching `embedding` block, none, or one of another model), `settings` (per bundle, each retrieval setting in force with its value and its source: `vault` for the bundle's `.mif/config.yaml`, `device` for this device's settings, `default` for the built-in value; and what is wrong with the file's block, if anything), `links` (the `relates-to` links whose own document states a typed relationship, each with the sentence that states it, apart from those a type is only on offer for), `gaps` (similar concepts with no relationship; relationships between unalike concepts). | `report`, `bundle`, `scope`, `limit`, `offset` |
| `mif_vault_list_entity_types` | Lists the types an entity may be recorded as. | `bundle`, `source`, `name_contains` |
| `mif_vault_check_claims` | Reports the lines that state a figure or a date the concept they cite does not state, and the URLs a concept's `citations` and its text disagree on. Checks one concept, several, a namespace, a folder, a bundle, or the whole vault. Counts by kind and by concept unless `detail` is `full`. | `concept`, `namespace`, `folder`, `bundle`, `kinds`, `detail`, `limit`, `offset` |
| `mif_vault_list_dependents` | Given a concept and the lines of it that were replaced or removed, lists the lines in other concepts that rest on them. Changes nothing. | `concept`, `old_lines`, `include_expired`, `limit`, `offset`, `as_of` |
| `mif_vault_list_changes` | Lists what changed over a period, oldest first: each concept that was superseded, with the concept that replaced it and when that took effect, then each concept whose validity ended with nothing replacing it. Reads the graph only; needs no vector store. | `since`, `until`, `bundle`, `type`, `namespace`, `entity_type`, `folder`, `limit`, `offset` |

A `namespace` filter finds that namespace and what is below it.
`semantic/policies` and the older spelling `_semantic/policies` are one
namespace: a filter in either spelling finds concepts written in either, and
`group_by: "namespace"` counts them as one group, named without the
underscore. The
examples of the filter are the namespaces as the notes of the vault hold
them. The namespaces of an ontology are listed without the underscore before
a base type, whichever way the ontology spells them.

## Graph tools

Offered only while **Settings → MIF → MCP graph tools** is on. It is off by
default, and with it off `tools/list`, the server's instructions, and the
guide prompt are what they were before these tools existed. Turning it on or
off needs no restart: a client listening for list changes is told at once,
and one that keeps the list for the minute the server allows sees the change
when it asks again. The setting adds read tools only; it neither adds nor
removes a write tool.

| Tool | What it does | Main options |
|---|---|---|
| `mif_vault_expand_neighborhood` | Returns the concepts within one or two typed relationships of a concept, and the relationships among them, as nodes and edges. A node has the concept's id, path, title, entity type, hop, freshness, validity dates, and trust; an edge has the id that declares it, its type, and the id it points at. Reads the graph only. | `id`, `depth`, `types`, `direction`, `include_expired`, `include_text`, `limit`, `as_of` |
| `mif_vault_find_path` | Returns the shortest paths between two concepts: each an ordered list of concepts, each with the relationship types and direction that lead to the next. Finding no path is an answer (`found: false`), not an error. Reads the graph only. | `from`, `to`, `max_hops`, `types`, `direction`, `include_expired`, `limit`, `as_of` |
| `mif_vault_search_concepts` with `name` | Finds a concept's id from a name that is only roughly right. Give exactly one of `query`, `similar_to`, and `name`. Needs no vector store and no `mif-cli`. | `name`, `entity_type`, `folder`, `bundle`, `include_expired`, `limit`, `offset`, `as_of` |

### Ids only

`id`, `from`, and `to` take `urn:mif:<uuid>` or the uuid alone. A title, a
code, or a path is refused, and the message says to call
`mif_vault_search_concepts` with `name`. Every other tool's results carry
ids, so a walk that starts from a search or a listing needs no name at all.
An id carried by two notes is refused as well, with the paths of both.

A note with no valid id can still be a node. It is named by its vault path,
in the node (which then has no `id`) and in the `from` and `to` of its
edges.

### Bounds

| Bound | Value |
|---|---|
| Depth of a neighbourhood | 1 or 2; a larger `depth` is refused |
| Concepts in a neighbourhood, beside the start | 25 by default, 60 at most; a larger `limit` is treated as 60 |
| Relationships in a neighbourhood | 240 at most |
| Text per concept with `include_text` | 200 characters: its `summary`, or the start of its text |
| Hops of a path | `max_hops` 1 to 6, 4 by default |
| Paths returned | 3 by default, 5 at most, all of the shortest length |
| Candidates for a name | 10 by default, 25 at most |
| Size of any answer | 25,000 characters, in the format returned |

A neighbourhood is walked breadth first. The relationships of each concept
are followed by type, then those it declares before those declared to it,
then by the path of the concept at the other end, so the same call returns
the same graph. The nearest concepts are kept. When a bound cut the answer,
`truncated` is true and `omitted` counts the concepts and relationships
within the depth that are not in it; `total_nodes` and `total_edges` are the
counts before the bound. Only relationships between two returned concepts
are returned. `omitted.expired` counts concepts left out for having expired
or not yet being valid, and `omitted.unresolved` counts relationships whose
target is not a concept of the bundle. Relationships stay inside a bundle,
so a neighbourhood and a path do too.

Paths are ordered by the titles of the concepts they pass through, step by
step from `from`, then by path. `total_paths` is the number of different
shortest paths, counted by the concepts they pass through, and `truncated`
is true when it is more than were returned. Two concepts joined by several
relationships are one step that lists each type and direction. In a step's
`to_next`, `outgoing` means the concept of that step declares the
relationship and `incoming` means the next one does.

`direction` on a neighbourhood applies at every hop: `outgoing` follows the
relationships each concept declares, `incoming` those declared to it. On a
path, `outgoing` follows relationships only in the direction declared, from
`from` towards `to`, and `incoming` only against it.

### Validity

Both tools judge validity at `as_of`, or now. A concept that has expired or
is not yet valid is left out of a neighbourhood and counted, and neither
tool walks through one, unless `include_expired` is true. The two ends of a
path are never left out for that reason. A superseded concept is kept and
marked `standing: "superseded"`, since the relationship that replaces it is
part of the graph. Nodes and steps state freshness, validity dates, and
trust like every other result.

### Finding an id by name

`name` is compared with the names each concept goes by:

| Name | `matched_name.kind` | Weight |
|---|---|---|
| Its title | `title` | 1 |
| A code in its title, such as `WID-P-92`, `v2.1`, or `RFC7231` | `code` | 1 |
| The name of its own entity (`entity.name`) | `entity-name` | 0.97 |
| The name or an alias of an entity record it refers to | `referenced-entity` | 0.8 |

Names are compared after folding case, accents, and punctuation, word by
word in any order, each word allowed a small typing slip (one edit in a word
of four to six letters, two up to eleven, three beyond; a swap of two
neighbouring letters is one edit). A number matches only itself. A code
matches however it is written: `WID-P-92`, `wid p 92`, and `widp92` are the
same code. Each candidate has `name_score` from 0 to 1 and `matched_name`
with the name that matched, its kind, and `how` (`exact`, `code`, `words`,
or `close`). A score of 1 is the same name; candidates below 0.5 are not
returned. Ties go to the concept that holds at the date asked about, then
the shorter name, then the name, then the path.

Nothing is searched by meaning, and no model or vector store is used, so the
same name returns the same candidates on every device. Expired and
not-yet-valid concepts are left out and counted unless `include_expired` is
true. A superseded concept is listed, marked, with the concept that replaced
it. `min_cosine` is refused with `name`, and `mode` has no effect.

### Relationship types in the descriptions

The descriptions of the two tools, and of their `types` argument, list the
relationship types the vault can use: those its bundles' loaded ontologies
declare, each with the first sentence of its description and the entity
types it joins where the ontology says so (`fits-on (widget → part): …`),
then a bundle's own `relationship_types`, then the MIF core types no
ontology describes. The types the vault's concepts use come first; each
group is in name order. The list is cut at 1,500 characters in a tool's
description and 500 in an argument's, and ends "and n more" with the number
left out. With no ontology loaded it says so and lists the core types.

The list follows the ontologies each bundle has loaded, so it follows
[`ontologyScope`](settings.md#ontologies-to-load): with `vault`, a cached
ontology the vault does not use is not described. When the ontologies
change, or a relationship type is used for the first time, the descriptions
are made again and clients are sent `notifications/tools/list_changed`. A
`types` value the vault does not have is refused, with the ones it has.

### What search returns for expired and superseded concepts

The vector store holds every ingested concept, expired or not, so an old
version of a fact often matches a query as well as its replacement does.
Search judges each match at one instant: now, or `as_of`.

| A match in a concept that, at that instant | Is returned as |
|---|---|
| is current | a result |
| has expired or been superseded, and a current concept replaces it | a note under that concept, in `superseded` |
| has expired, and nothing current replaces it | nothing; counted in `excluded_expired` |
| is not valid yet | nothing; counted in `excluded_expired` |

- A concept is superseded when a concept that declares `supersedes` to it is
  in force at the instant. The concept that replaces it is the nearest
  current one along those relationships, through versions that have
  themselves ended; among several as near, the first by path.
- The replacing concept takes the place in the ranking of the best match
  among itself and the versions it replaced. When it did not match itself,
  it is still the result: `matched` is `replaced-version`, and it has no
  `cosine` or `passage` of its own.
- Each note gives the old concept, the validity dates it states, its trust,
  the cosine of its match, and up to 160 characters of the passage that
  matched. A result carries up to three notes, the most recently ended
  first; `superseded_more` counts the rest. `folded_superseded` counts the
  matches shown this way.
- `as_of` applies the same rule at that date: the version valid then is the
  result, the versions before it are its notes, and later versions are left
  out as not yet valid.
- A concept that declares `supersedes` and states no `validFrom` is taken to
  begin when it was recorded, or failing that created. A concept that
  replaces nothing and states no `validFrom` has no beginning: it is
  returned at any `as_of`.
- `include_expired: true` folds and leaves out nothing: every match is a
  result, in the store's order. One that is not current has `standing`
  (`expired`, `superseded`, or `not-yet-valid`) and, when a current concept
  replaces it, `replaced_by`.
- Every result's `weighing` carries `valid_from`, `valid_until` and
  `recorded_at` where the concept states them, and `trust` where it records
  one. The text line gives them to the day; `detail: "full"` gives them
  whole.
- `similar_to` follows the same rule. The concept asked about is never its
  own neighbour, and neither are the versions it replaced: the result says
  how many of those matched.
- `min_cosine` is applied to what matched, before folding: an old version
  below it brings nothing in.
- Three [search additions](settings.md#search-additions), each a setting
  that is off by default, add fields to a result. With all three off a
  result has none of them and the answer is what it was without them.
  - **Context lines**: `context` is one line that says what the concept is
    (type, entity type, title, namespace, tags, key fields, validity, and
    typed relationships as `type → title` or `type ← title`). The text
    answer gives it on a line that starts `Context:`, before the passage.
    `passage` is unchanged. Results of `similar_to` carry it too.
  - **Keyword fusion**: the order is the fusion of the store's ranking with
    a keyword ranking of the bundle's notes. `keyword_rank` is a result's
    place in the keyword ranking, when it has one. A result only the
    keyword ranking found has `matched: "keyword"`, no `cosine`, and as
    `passage` the paragraph of the note that shares the most words with
    the query. `min_cosine` leaves such results out. Folding and validity
    apply to them as to any match.
  - **Relationship expansion**: each of the first five results of the page
    has `related`, up to four concepts one typed relationship away that
    hold at the date asked about. Each entry has `concept` (id, path,
    title), `type`, `direction` (`outgoing` when the result declares the
    relationship, `incoming` when the other concept does), the validity
    dates and trust the concept states, and `text`, the start of its
    summary or body, at most 300 characters. A related concept that is
    itself a result of the page has `also_result`, its number in the whole
    list, in place of `text`. Related concepts are context for the result
    they are under. They are not results: `count`, `total_count`, and
    paging do not include them.
  When a search covers several bundles, results are merged by the fused
  value when every bundle has keyword fusion on, and by cosine otherwise.
- The server asks the store for three times what the page needs, and once
  more for four times that when folding and leaving out left the page short
  and the store had more; never for more than 500 matches. `examined` is
  how many matches were read, and `store_exhausted` whether the store had
  no more. `total_count` counts the results found among those examined.

The plugin's own duplicate checks do not fold: the check before a new
concept is written, in Obsidian and through `mif_vault_write_concept`, and
the notice after a first ingest compare against every stored concept,
expired ones included. The gap report compares every ingested concept too.

### What counts as a change

`mif_vault_list_changes` reads `supersedes` relationships and validity
dates. Both ends of the period are included; a date alone as `since` is the
start of that day and as `until` the end of it, in UTC. Without `until` the
period ends now.

- A supersession is dated by when the replacing concept began: its
  `validFrom`, or failing that `recordedAt`, or failing that `created`.
- An ending is dated by when the concept's validity ended: `validUntil`, or
  `recordedAt` plus `ttl`. `reason` says which.
- A concept that was superseded within the period appears once, in its
  supersession. A concept whose validity ended within the period while the
  concept that supersedes it began outside it appears as an ending, with
  that concept in `replaced_by`.
- A scope filter keeps a supersession when either concept matches it.
- Each concept in an entry carries the validity dates it states and its
  trust.
- An edit made to a concept in place is not a change here, and neither is a
  new concept that replaces nothing.

### What the claim check reads

- A line cites a concept when it links it, by wiki link or by markdown link
  to its path or id. An embed is not a citation. Headings, fenced code,
  comments, and the `## Relationships` and `## Citations` sections are not
  checked.
- A figure is a number with a unit (`45%`, `3x`, `$4.5M`) or a number of two
  or more digits. Ids (`CON-P-92`), link text, URLs, code, times, version
  numbers, file names, a list item's leading date, and locators such as
  `page 12` or `§5.4` are not figures.
- A figure passes when a passage of a cited concept holds it and shares a
  content word with the line. A date passes when a cited concept states it,
  as an ISO date or in words (`3 March`), or when the cited concept is dated
  within two weeks of it and names a weekday or a relative day.
- A line that labels its own arithmetic `(computed: …)` is exempt from the
  figure test.
- A line that links only URLs is not checked.
- A line may name an outside source by tag, in parentheses on the line or
  in a heading over it: `(S3)`, `(S3, S13)`, `## Live console (C-S1)`. A
  tag counts when the concept defines it: an entry of its text opens with
  the tag and gives a web address (`3. S3. Pricing page, https://…`), and,
  when the concept lists `citations`, that address is one of them. When such
  a line states a figure or date that the concepts it links do not, the
  check cannot read the source it rests on, so the line is counted as
  unverifiable rather than reported as a problem. A linked person or living
  note on such a line is the contact for the fact, not its source. Whatever
  the linked concepts state still passes as before; a tag the concept does
  not define, or defines without an address, changes nothing.
- A leading reference label in a numbered source list (`- [23] Kit: …`) is
  not a figure.
- `citation-not-linked` and `citation-not-listed` compare the URLs in
  `citations` with the URLs in the text, and are reported only for a concept
  that has citations.

In Obsidian the citation findings are the info diagnostics
`citation-not-linked` and `citation-not-listed`. The figure and date
findings are `claim-figure-unstated` and `claim-date-unstated`, shown only
while **Check figures and dates against linked concepts** is on.

### What counts as a dependent line

A line in another concept rests on an old line when it cites a concept the
old line cites, or cites the changed concept or one it supersedes, and
shares with the old line a figure or date and a content word, or three
content words. Lines in concepts that have expired, are not yet valid, or
have been superseded are left out unless `include_expired` is true. The
concept that the changed concept supersedes is never listed. Each line
names the typed relationships its concept declares to the changed concept.

## Write tools

Offered only while **Allow MCP writes** is on.

| Tool | Operations | Asks the user |
|---|---|---|
| `mif_vault_write_concept` | `create`: a new concept, with its relationships, citations and entity references in the same call. `supersede`: a new concept that replaces an existing one, which is kept with its validity ended; the new one takes over the relationships the old one declared, and relationships other concepts declared to the old one are pointed at the new one. The result lists the lines in other concepts that rest on text the new concept does not keep. | Before superseding. When the vault already holds something close: keep both, merge, supersede, or write nothing. |
| `mif_vault_edit_concept` | `edit`: the whole text, one section, the summary or the tags; when it replaces or removes text, the result lists the lines in other concepts that rest on that text, up to 8, and changes none of them. `merge`: other concepts into this one; each is kept, superseded, with its validity ended, and relationships other concepts declared to it are pointed at this one. | No. |
| `mif_vault_write_relationship` | `add`, `update` (type, strength), `remove`. | Which type, when `add` gives none. Before `update` and `remove`. |
| `mif_vault_write_reference` | `add_citation`, `create_entity`, `add_entity_reference` (by urn or by name). | Which entity, when a name matches several. |
| `mif_vault_resolve_gaps` | `preview`: what an action would do to the pairs of the gap report that a threshold and scope keep, at most 100; writes nothing. `apply`: makes that plan once. Actions: `relate` and `decide` for similar pairs with no relationship, `retype`, `remove` and `decide` for relationships between unalike concepts. Each pair counts as a write. `all` with `min_cosine` relates every similar pair at or above the threshold, without the cap, except those decided on; it counts as one write, because you confirm its counts; past the **Bulk add limit** you must type the number of relationships. | Before every `apply`, by elicitation. A client that cannot ask cannot apply. |
| `mif_vault_ingest_concepts` | Embeds a bundle's new and changed concepts. Changes the vector store, its ledger, and `.mif/index.json`, and no note. Returns an error and stores nothing when the mif-cli in use embeds with another model than the active index and the bundle has no index for that model yet: a second index is begun only from Obsidian. | No. |

## Prompts

| Prompt | Arguments | Offered |
|---|---|---|
| `mif_vault_guide` | none | always |
| `mif_vault_recall` | `topic`, `entity_type`, `namespace` | always |
| `mif_vault_capture` | `what` | with writes on |
| `mif_vault_review_stale` | `namespace`, `limit` | with writes on |
| `mif_vault_curate_links` | `bundle`, `entity_type` | with writes on |
| `mif_vault_consolidate` | `topic` | with writes on |

A client that fills arguments from words typed after a command may split a
topic of several words across them, or pass only the first. `recall` takes a
filter that names nothing in the vault back into its topic, and every prompt
that takes free text tells the model to use all of what was typed.

## What is not a tool

The [retrieval evaluation](evaluation.md) is not an MCP tool. It is run from
Obsidian, and its questions, runs, and results are not readable through the
server.

## Retrieval settings and where they come from

The settings that change what the read tools return (the freshness bands
behind `freshness`, the cosine thresholds behind duplicates and the gap
report, access tracking, background ingest, the embedding reference, and the
expected embedding model) are resolved per bundle: a value in the bundle's
`.mif/config.yaml` wins over this device's setting. `mif_vault_get_status`
with `report: "settings"` lists them. A value whose source is `vault` is the
same on every device that reads the vault; one whose source is `device` or
`default` may differ on another. [Settings](settings.md#retrieval-settings-in-the-vault-configuration-file)
describes the file.

`mif_vault_search_concepts` returns `thresholds` for the bundle it searched.
When it searched several bundles whose thresholds differ, `thresholds` is the
first bundle's and `thresholds_by_bundle` lists each. The `graph` report's
`access` says, for each bundle, whether access is tracked and whether a read
counts towards freshness; the two values at its top are true when they hold
for any bundle.

No MCP tool writes `.mif/config.yaml`.

## Which ontologies the server knows

The server describes the ontologies each bundle has loaded, and nothing
else: the ontologies it lists and serves as resources, the entity types of
`mif_vault_list_entity_types`, the subtypes a filter by entity type matches,
and the typed relationships the `links` report offers all come from that
set. Which ontologies a bundle loads is the `ontologyScope` setting, one of
the settings the `settings` report lists: `all` is every ontology in the
device's download cache with the bundle's own files, and `vault` is only the
bundle's files, the ontologies its concepts declare, the default ontology,
and what those extend. See [Settings](settings.md#ontologies-to-load).

The `graph` report states it per bundle under `ontology_scope`:

| Field | Meaning |
|---|---|
| `scope` | `all` or `vault` |
| `scope_source` | `vault` (the bundle's configuration file), `device`, or `default` |
| `loaded` | each ontology: `id`, `version`, `source` (`bundle` for a file in the bundle's `.mif/ontologies/`, `cache` for the device's download cache), and `reasons` (`bundle-file`, `declared`, `default`, `extended`; with scope `all` a cached ontology loaded for no other reason has `cached`) |
| `left_out`, `left_out_ids` | how many cached ontologies the scope left out of the bundle, and which; always none with `all` |
| `missing` | ontologies that are declared, the default, or extended, and are neither a bundle file nor cached |

With scope `all`, two devices can describe different ontologies for the same
vault, because their caches differ. With `vault` set in the bundle's file
they describe the same ones, as far as each has them.

## Reading and access tracking

No read tool and no resource read writes a note, the ingest ledger, the
index registry, or any other file a vault keeps under version control.
`mif_vault_search_concepts` returns an error, and mif-cli is not run, when
the active index was built with another embedding model than the mif-cli in
use or than the settings expect; the error names both models. The first
search after mif-cli is installed or replaced asks it for its model once,
which writes `.mif/local/binary-model.json` on this device. With **Track access** on,
`mif_vault_get_concept` and reading a concept as a resource count as a read
of that concept: at most one an hour per concept, kept in the bundle's
`.mif/local/access.json` on this device. A search hit, a line in a listing,
a relationship, and a status report are not reads. A concept is weighed
before its own read is counted. With **Access keeps concepts fresh** on, a
counted read resets the decay of a concept that has a decay model, as
opening it in Obsidian does. With **Track access** off, nothing is recorded.
[Files the plugin writes](files.md) lists every file and when it is written.

## Resources

Every resource is addressed by a `urn:mif:` identifier.

| Resource | Address | Served as |
|---|---|---|
| Concept | `urn:mif:<uuid>`, the concept's MIF id | markdown, with its freshness, trust and relationship counts |
| Entity | `urn:mif:entity:<type>:<slug>` | JSON |
| Ontology | `urn:mif:ontology:<id>` | JSON: its entity types, namespaces, and what it extends |

`urn:mif:<uuid>` and `urn:mif:entity:…` are MIF's own identifiers.
`urn:mif:ontology:<id>` is this plugin's convention: the MIF specification
does not define it, and other MIF tools do not know it. Where an ontology
is published (the address concepts declare for it, or its address in the
mif-spec.dev catalog when the local copy is the catalog's own) is reported
as `published_at`, for information. Nothing is served at that address.

A note without a valid id is not a resource; tools address it by path. An
id that two notes carry is never resolved to one of them: both are named.

## Results

- A result is text. It states each concept's freshness (fresh, ageing,
  stale, expired, not yet valid, timeless) and trust, in words, and names
  the tool to use next where that helps.
- `response_format: "json"` returns the same data as JSON text, for a
  program. No structured copy is sent beside the text, and tools declare no
  output schema.
- A result that names concepts also carries a resource link to each.
- An argument a tool does not have is refused, by name.
- Expired and not-yet-valid concepts are left out of lists unless asked
  for, and the result says how many were left out. In search, a superseded
  concept is shown under the concept that replaced it.
- `as_of` moves the instant freshness and validity are judged at, on every
  tool that takes it.
- Wherever a concept's weighing is stated in full, it includes the validity
  dates the concept states.
- A title or code that several concepts carry resolves to the one valid at
  the time asked about, when there is exactly one; the result names the
  others. Otherwise the candidates are listed.

## Write rules

- A note that is the active editor, or has unsaved text in any editor, is
  not written to; the tool says so.
- A change that would add a schema error is refused, and the error is
  returned.
- With [strict mode](settings.md#strict-mode) on, a new concept with any error
  is refused, and so is a change that leaves errors, unless it repairs one and
  adds none. The reason is returned.
- The mirrored `## Relationships` and `## Citations` sections are rebuilt
  from the frontmatter; a tool cannot write them.
- A concept an agent writes is marked `sourceType: agent_inferred`. One it
  writes, edits or merges into gets `trustLevel: uncertain`, the client's
  name as `agent`, and `sourceRef: mcp:mif-vault`, and waits in the agent
  review panel. The client's name is what the client says it is.
- Every change to an existing note sets `modified`.
- A new concept's file is named for its title, capitals kept, and never
  overwrites a file.
- An entity is recorded only as a type its bundle has: Person,
  Organization, Technology, Concept, File, or a type a loaded ontology
  defines.
- Writes are limited to **MCP write limit** within **MCP write window**. An
  admitted write counts even if the vault then refuses it.
- Each write raises a notice in Obsidian and appends a line to
  `mcp-audit.log` in the plugin's folder: time, client, action, target,
  outcome.

## Questions for the user

Where the table above says the user is asked, the tool returns an
`input_required` result (MCP elicitation, form mode) and the client calls
again with the answer. A client that does not declare elicitation gets an
error that names the choices and the argument to call again with
(`confirm: true`, `on_duplicate`, `type`, `entity.urn`).

## Notifications

The server advertises list changes for tools, prompts and resources, and
resource subscriptions. To a client listening on `subscriptions/listen`:

| Notification | When |
|---|---|
| `notifications/resources/updated` | a concept, entity or ontology the client subscribed to changed |
| `notifications/resources/list_changed` | one was added or removed |
| `notifications/tools/list_changed`, `notifications/prompts/list_changed` | **Allow MCP writes** was switched |
| `notifications/tools/list_changed` | **MCP graph tools** was switched; or, while it is on, the relationship types its tools' descriptions list changed |

## Tasks

A client that declares the `io.modelcontextprotocol/tasks` extension on a
`mif_vault_get_status` call with `report: "gaps"` gets a task and polls
`tasks/get`; `tasks/cancel` drops its result. Tasks are held in memory for
ten minutes and do not survive the plugin reloading. Any other client waits
on the request, with progress notifications.

## Relationships

- relates-to [Give an AI agent your vault as memory over MCP](../how-to/mcp-server.md)
- relates-to [Settings](settings.md)
- relates-to [Files the plugin writes](files.md)
- relates-to [ADR-002: An MCP server in the plugin](../adr/ADR-002-mcp-server.md)
