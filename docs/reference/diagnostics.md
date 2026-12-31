---
id: ee631d51-96bf-5747-9235-6fb5ea59fd19
type: semantic
created: 2026-10-08T15:18:08Z
modified: 2026-12-31T08:41:26Z
namespace: semantic/reference
title: Diagnostic codes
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
  name: Diagnostic codes
  entity_type: reference-document
description: Every diagnostic the plugin reports, with its severity, meaning, and quick fixes.
diataxis_type: reference
---

# Diagnostic codes

Severity: **error** — the concept fails the MIF schema (Level 0), cannot be
read, or does not fit the ontology it names (which leaves its level as it is); **warning** — a real problem that does not change the level;
**info** — advisory. `npm run check:docs` fails if this table and the source
disagree.

## Reading and identity

| Code | Severity | Meaning | Fixes |
|---|---|---|---|
| `crlf` | error | Windows line endings; MIF tools cannot read the frontmatter | Convert to LF |
| `yaml-invalid` | error | The frontmatter is not valid YAML | — |
| `yaml-ambiguous` | warning | A value reads differently in MIF (YAML 1.1) and Obsidian (YAML 1.2), e.g. `yes`, `010` | Keep either reading |
| `rewritten` | warning | Obsidian's Properties panel changed such a value | Restore, or keep the new value |
| `missing-id` | error | No `id` | Add a new UUID |
| `id-not-uuid` | error | `id` is not a UUID (the 1.4 schema requires `@id` = `urn:mif:<uuid>`) | Replace with a new UUID, keeping the old as an alias |
| `missing-type` | error | No `type` | Set semantic / episodic / procedural |
| `missing-created` | error | No `created` | Set to now |
| `projection` | error | The note cannot be projected to JSON-LD | — |
| `projection-conflict` | warning | Two keys project to the same JSON-LD property and one would be lost | — |
| `schema-<keyword>` | error | Any other schema failure (`<keyword>` is the JSON Schema keyword, e.g. `schema-format`) | — |
| `level-gap` | info | What the next conformance level needs | Add the missing fields |
| `legacy-0.1` | warning | A MIF 0.1 note | Migrate to MIF 1.0 |
| `internal` | error | The plugin could not analyse the note (please report it) | — |

## Relationships (bundle-wide)

| Code | Severity | Meaning | Fixes |
|---|---|---|---|
| `mirror-drift` | error | Frontmatter `relationships` and the `## Relationships` body section disagree | Regenerate the body; add body-only lines to frontmatter |
| `mirror-malformed` | error | A damaged line in `## Relationships` | Regenerate the body |
| `undeclared-type` | error | A namespaced relationship type that the bundle's `.mif/config.yaml` does not declare, once it has `relationship_types` | — |
| `relationship-metadata` | error | Relationship `metadata` does not match the type's declared properties | — |
| `broken-target` | warning | A `urn:mif:<uuid>` target that matches no concept in the bundle or a bundle it links to | — |
| `broken-link` | warning | A markdown link in the body — including a `## Relationships` line, so a missing path target — to a `.md` file that does not exist | — |
| `temporal-inconsistency` | warning | A `derived-from` / `supersedes` / `cites` target created after this concept | — |
| `superseded` | warning | Another concept supersedes this one | — |
| `conflict` | info | This concept conflicts with another | — |

## The ontology a concept names

These follow §4.3 of the specification, and have the codes and severities of
MIF's shared cases. A concept that names no ontology has none of them. While
an ontology of the `extends` chain is not loaded, what is unknown or
undeclared is not reported, because the missing definition may declare it.

| Code | Severity | Meaning | Fixes |
|---|---|---|---|
| `ontology-not-found` | error | The ontology is not loaded. For the bundle: an ontology in use extends one that is not loaded | Download it from mif-spec.dev |
| `version-mismatch` | error | The version named differs from the loaded definition's. `version: latest` and no version never raise it | — |
| `undeclared-namespace` | warning | No ontology of the chain declares the namespace. `semantic/x` and the older spelling `_semantic/x` are the same; a path below a declared one is not declared by it | Use a declared namespace |
| `unknown-type` | error | No ontology of the chain defines the entity type | — |
| `wrong-base-type` | error | The entity type belongs to another base type | Set `type` |
| `wrong-value` | error | The value of an attribute does not fit the JSON Schema that the entity type, or one of its traits, gives it. Or the value of a metadata key of a relationship does not fit what the relationship declares | — |
| `unchecked-value` | warning | The definition of an attribute, or of a metadata key, could not be used, for example because its `$ref` leads nowhere, so its value was not checked | — |
| `missing-attribute` | error | An attribute the entity type requires in `entity`, or a field a trait requires on the concept, is not there | — |
| `undeclared-attribute` | warning | Neither the entity type nor a trait of it defines the attribute. `name`, `entity_type`, and `entity_id` are always allowed | — |
| `undeclared-relationship` | error | The type is no core type, and neither the chain nor `.mif/config.yaml` declares it. It replaces `undeclared-type` where both would hold | — |
| `forbidden-source` | error | The relationship's `from` does not allow this concept's entity type | — |
| `forbidden-target` | error | The relationship's `to` does not allow the entity type of its target | — |
| `missing-target` | warning | The target is not in the bundle or a bundle it links to. It replaces `broken-target` on a concept that names an ontology | — |
| `undeclared-metadata` | warning | The relationship declares in the ontology which `metadata` it takes, and the key is not in it. `validFrom` and `validUntil` are always allowed, and a relationship without such a block takes any key | — |

The bundle report lists these for the bundle as a whole, because they belong
to an ontology or to several files:

| Code | Severity | Meaning | Fixes |
|---|---|---|---|
| `trait-conflict` | error | Traits of one entity type define a field differently, and nothing settles it (§10.8.6). Its value is not judged | — |
| `relationship-conflict` | error | Unrelated ontologies of a chain state a field of a relationship differently (§10.8.7). The field counts as not stated | — |
| `namespace-conflict` | error | Unrelated ontologies of a chain give a namespace a different `type_hint` (§10.8.7). The hint counts as not stated | — |
| `repeated-entity` | warning | Several files describe the same entity, so no relationship to it is judged | — |
| `unusable-name` | warning | An ontology gives a relationship a name that is not in lowercase with hyphens, such as one with an underscore, so no concept can use it | — |
| `unusable-phrase` | warning | A phrase of a relationship has only small words, such as "does", or a symmetric relationship has `backward` (§10.8.8). The phrase is not used | — |
| `fixed-core-type` | warning | An ontology or `.mif/config.yaml` states another `symmetric` or `inverse` for a core type than the specification (§8.2). The statement is not used | — |
| `inverse-of-symmetric` | warning | A symmetric relationship type, which is its own inverse, has another `inverse` in an ontology or in `.mif/config.yaml` (§8.2). The statement is not used | — |
| `unknown-in-strategy` | warning | A discovery strategy starts from an entity type, or follows a relationship type, that is no core type and that no ontology of the chain defines (§10.8.4) | — |
| `repeated-in-strategy` | warning | Two discovery strategies of one ontology have the same name, or one of them has a relationship type in two entries. The last one holds | — |
| `no-records` | error | The bundle has no concept to check. A result of the check that a vault never shows | — |
| `no-ontologies` | error | There is no ontology to check against. Not shown either: each concept that names one has `ontology-not-found` | — |

A problem of `.mif/config.yaml` names no ontology. Its place starts with
the number of the declaration, such as `relationship_types.0.inverse`.

With [strict mode](settings.md#strict-mode) on, `undeclared-attribute`,
`undeclared-metadata` and `undeclared-namespace` are errors, and the plugin
does not save a record that has errors. The six warnings about a statement
that is not used stay warnings.

## Ontology, namespace, entities (advisory)

| Code | Severity | Meaning | Fixes |
|---|---|---|---|
| `ontology-chain` | warning | The ontology extends itself, or one of its chain extends an ontology that is not loaded | Download the missing one |
| `namespace-reserved` | info | An underscore namespace root that is not a known reserved one | — |
| `namespace-type` | warning | The root `semantic`, `episodic` or `procedural` does not match `type`. The older spellings `_semantic`, `_episodic` and `_procedural` are read the same way | Set the matching root, without an underscore |
| `namespace-shared` | info | A `_shared/<agreement>` with no agreement file | — |
| `namespace-type-hint` | warning | The nearest ontology that states a `type_hint` for the namespace marks it for another concept type | — |
| `entity-type-no-ontology` | info | An entity type on a concept with no declared ontology | — |
| `trait-unresolved` | warning, or info while catalog ontologies are not yet downloaded | A trait that no ontology of the `extends` chain defines. Where another ontology on this device defines it, the warning names that ontology, which the chain has to extend | — |
| `trait-cycle` | warning | Traits include each other in a cycle | — |
| `entity-urn` | info | An entity reference not in `urn:mif:entity:<type>:<slug>` form | — |
| `entity-unresolved` | info | No `.mif/entities` file for a referenced entity (also citation authors) | Create the entity file |
| `discovery-namespace` | info | The ontology's discovery patterns suggest a namespace. Only where the ontology itself, and not one it extends, has `discovery.enabled: true` | Set it |
| `discovery-entity` | info | The same, for an entity type | Mark it |

## Temporal and freshness

| Code | Severity | Meaning | Fixes |
|---|---|---|---|
| `freshness-expired` | warning | Past `validUntil`, or `ttl` elapsed since `recordedAt` | Extend `validUntil` by its own span; remove `validUntil`; renew or remove `ttl`; supersede with a new concept |
| `freshness-stale` | info | Decay strength below the ageing threshold | Mark reviewed now; supersede with a new concept |
| `freshness-ageing` | info | Decay strength between the ageing and fresh thresholds | Mark reviewed now |
| `freshness-future` | info | Before `validFrom` | Make it valid now |
| `freshness-recorded` | info | Recorded decay strength far from the computed value | Record the computed value |
| `temporal-invalid` | warning | Inconsistent temporal data (bad duration, `validUntil` before `validFrom`, …) | Convert "90 days" → `P90D`; swap the dates; add a missing `halfLife` / `ttl`; reconcile strength aliases |

## Citations, provenance, compression

| Code | Severity | Meaning | Fixes |
|---|---|---|---|
| `citation-invalid` | error | `citations` is not a list, or an entry is not an object | Remove it |
| `citation-required` | error | A required citation field is missing | `@type`; `other` / `background` fallbacks |
| `citation-key` | error | A field citations do not allow, or an old name (`type`, `role`, …) | Rename; move into `note` |
| `citation-type` | error | Not a standard or namespaced citation type | The likely type; `other` |
| `citation-role` | error | Not a standard or namespaced citation role | The likely role; `background` |
| `citation-title` | error | Empty title | — |
| `citation-url` | error | Not a valid URI | Add `https://` |
| `citation-relevance` | error | Relevance not a number from 0 to 1 | Clamp; remove |
| `citation-date` | error | `date` / `accessed` not `YYYY-MM-DD` | Normalise |
| `citation-note` | error | `note` over 1000 characters | Move it to `## Citations` |
| `citation-author` | warning | Empty or unusable author | Remove it |
| `citation-duplicate` | warning | Two citations with the same URL | — |
| `citation-body-only` | warning | A `## Citations` entry with no frontmatter citation | Add body-only citations to frontmatter |
| `citation-mirror-drift` | warning | A `## Citations` entry differs from frontmatter | Update the section |
| `citation-not-in-body` | info | A citation missing from an existing `## Citations` section | Update the section |
| `citation-not-linked` | info | A URL in `citations` that the text links nowhere. Reported only for a concept that has citations | — |
| `citation-not-listed` | info | A URL the text links that `citations` does not list. Reported only for a concept that has citations | — |
| `claim-figure-unstated` | info | Only with **Check figures and dates against linked concepts** on. A line that links another concept states a figure that no passage of that concept sharing a content word with the line states. A line that labels its arithmetic `(computed: …)` is exempt | — |
| `claim-date-unstated` | info | Only with **Check figures and dates against linked concepts** on. A line that links another concept states a date that the concept does not state | — |
| `provenance-confidence` | info | Confidence outside the usual range for the source type (§12.1) | — |
| `provenance-trust` | info | `user_stated` without a user source, or an import marked highly trusted | — |
| `provenance-empty` | info | `provenance` is empty but still counts for Level 3 | — |
| `compressed-at-name` | warning | `compressed_at` (the pre-1.4 spelling) | Rename to `compressedAt` |
| `compression-no-summary` | warning | Marked compressed, with no `summary` | — |
| `compression-future` | warning | `compressedAt` in the future | — |
| `compression-candidate` | info | Long and old (or weak), per §5.6.2 | Compress (with a summary) |
