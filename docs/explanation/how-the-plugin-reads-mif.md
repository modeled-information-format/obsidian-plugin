---
id: 655d8ae7-596f-508d-9419-4153042b4db3
type: semantic
created: 2026-10-08T15:18:08Z
modified: 2026-12-31T09:05:00Z
namespace: semantic/architecture
title: How the plugin reads MIF
tags:
- explanation
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-10-08T15:18:08Z
  recordedAt: 2026-10-08T15:18:08Z
  ttl: P1Y
provenance:
  "@type": Provenance
  sourceType: agent_inferred
  trustLevel: moderate_confidence
  agent: claude-code
  sourceRef: Written by an AI agent from the plugin source and the MIF specification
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
  title: "Diátaxis: Explanation"
  url: https://diataxis.fr/explanation/
  accessed: 2026-10-09
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: How the plugin reads MIF
  entity_type: explanation
description: Why markdown stays canonical, how levels are decided, why some checks are advisory, and where the plugin interprets an open spec.
diataxis_type: explanation
---

# How the plugin reads MIF

## Markdown is the source; everything else is derived

MIF keeps a concept as a markdown file with YAML frontmatter; the JSON-LD
form is a projection of it (Invariant 2). The plugin never stores JSON-LD
beside a note: it shows it live, and exports it on request into a separate
folder. Every edit is made to the markdown, and the round trip to JSON-LD and
back must lose nothing (Invariant 4) — the JSON-LD panel and the round-trip
command check that.

## Edits touch only what they change

Obsidian's own frontmatter API rewrites values, reorders keys, and drops
empty blocks. The plugin never uses it: it edits the YAML text itself, one
value or one line at a time, and reads every write back. A fix that would
change anything else is refused.

## Frontmatter is authoritative; the body mirrors it

Relationships are defined in frontmatter `relationships[]` and mirrored in
`## Relationships` as markdown links, so tools that only read markdown — and
Obsidian's backlinks and graph — still see them (Invariant 3). Citations work
the same way with an optional `## Citations` section. When the two disagree,
frontmatter wins.

## Levels follow the tooling

A concept's level (shown as `MIF L1`–`L3`) is decided the way MIF's own
validators decide it: Level 1 if the JSON-LD passes the canonical schema,
Level 2 with `namespace`, `modified`, and `temporal`, Level 3 with
`provenance` and `temporal.validFrom`. The spec's §13 lists features rather
than fields, so the plugin follows the tools.

## Why some checks are advisory

A level says how much of MIF a concept carries, and the MIF schema decides
it. Nothing else the plugin checks changes a level. Provenance confidence
ranges and freshness bands, which the spec describes without making them
rules, are warnings and info.

## How a concept is held to its ontology

A concept that names an ontology is checked against it as the spec says a
tool must (§4.3): its attributes, the fields its traits give it, its
namespace, and its relationships. The errors and warnings are those of MIF's
shared cases, which the plugin runs in its own tests, so that it gives the
same result as the other MIF tools.

The ontologies that an ontology extends count as well (§10.8.7). Where
several of them define the same name, an entity type or a trait read later
replaces an earlier one as a whole. A field of a relationship, and the
`type_hint` of a namespace, come from the nearest ontology that states them.
Where two unrelated ontologies disagree, the plugin reports the conflict, and
judges nothing by the field in question.

Some statements in an ontology or in `.mif/config.yaml` cannot hold, and the
plugin does not use them (§8.2, §10.8.4, §10.8.8). A core type keeps the
`symmetric` and the `inverse` of the specification. A symmetric type is its
own inverse. A phrase with only small words, such as "does", names no
relationship. A relationship name with an underscore is one that no concept
can write. A discovery strategy cannot start from, or follow, what the chain
does not define. Each of these is a warning for the bundle, also in strict
mode, because the records themselves are not wrong. For the `symmetric`,
`inverse` and `weight` of a type, `.mif/config.yaml` comes before the
ontology. So a relationship that the bundle makes symmetric may run against
its `from` and `to`.

A relationship can say in its ontology which `metadata` it takes. Then each
key of a concept's relationship is held to that list, and each value to its
definition. `validFrom` and `validUntil` are always allowed. A relationship
that says nothing about metadata takes any key.

Discovery follows the ontology in use: its own `enabled` and
`confidence_threshold` hold for every pattern of the chain, and its pattern
replaces an inherited one with the same text. The spec leaves it to a tool how
to score a match. A pattern matches or it does not, so the plugin counts each
match as certain, and no threshold leaves one out.

The JSON Schemas that ontologies write are read by an interpreter, because
the plugin creates no code while it runs. Only the schema of an attribute is
checked. `format` limits a value, as in MIF's own check: a `date-time` needs a
time zone, for example. A keyword beside `properties`, such as `additionalProperties` or
`if`, has no effect, as in MIF's own check.

## What a document states, and what is only alike

Three of the plugin's checks read what a document says about another, and
none of them uses similarity. A line that links a concept cites it, so the
figures and dates on that line are held to the cited concept's text. When a
statement changes, the lines elsewhere that cite the same concept and repeat
its figures or wording are listed as resting on it. A generic `relates-to`
link counts as stated in a typed way only when the linking document names
the relationship at the start of a clause, or with itself as the subject,
with the link as its object, not negated and not in the passive. Two concepts that resemble each other, or whose entity types
the ontology offers a relationship for, are not a statement, and the plugin
leaves those to a person.

MIF does not define any of this. The checks are advisory: they are info
diagnostics that never change a level, and each finding is a difference in
wording to look at, not proof of an error. A link is often a cross-reference
and not a source, so the figure and date check stays out of the diagnostics
until its setting is turned on; an MCP client can ask for it at any time. They compare words and numbers,
so a claim they pass can still misstate its source.

## Where the spec is open

Where the spec, the schemas, and the reference tools disagree, the plugin
follows the canonical schema for conformance and the reference tools for
behaviour, and says so in the diagnostic's message. It is tested against
MIF's reference scripts (golden files) and against mif-rs compiled to
WebAssembly (the parity oracle).
