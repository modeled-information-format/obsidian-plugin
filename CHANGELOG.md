---
id: 261c31c4-a9bf-4d16-94e2-812b3188ad67
type: episodic
created: 2026-12-24T11:45:00Z
modified: 2026-12-31T09:05:00Z
namespace: episodic/changelog
title: Changelog
tags:
- changelog
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-12-24T11:45:00Z
  recordedAt: 2026-12-24T11:45:00Z
provenance:
  "@type": Provenance
  sourceType: agent_inferred
  trustLevel: moderate_confidence
  agent: claude-code
  sourceRef: Written by an AI agent from the notes and dates of the repository's GitHub releases
relationships:
- type: relates-to
  target: README.md
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: Changelog
  entity_type: changelog
---
# Changelog

All notable changes to MIF for Obsidian are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/). A version is the
one in `manifest.json`, and its tag is the bare version, with no `v`, as
Obsidian requires.

Entries up to 0.9.0 were written on 2026-12-24 from the notes of each
[GitHub release](https://github.com/modeled-information-format/obsidian-plugin/releases),
which list every pull request. Dates are the release's publication date, UTC.

## [Unreleased]

### Added

- A process diagram: **Open process diagram** draws a process from its
  records, with the condition on each branch, and names the records that do
  not fit together. The section `process_diagram` under `obsidian_mif` in
  `.mif/config.yaml` names the types of the bundle's ontology.
- A concept is checked against the ontology it names as the MIF specification
  requires (§4.3): the values of its attributes, trait fields included, undeclared
  attributes, and the entity types at both ends of its relationships.
- Seven more checks of MIF's shared cases, from MIF 1.6 to 1.9. One is on a
  concept: `undeclared-metadata`, for a metadata key that the relationship
  does not take, and the value of a declared key is now checked
  (`wrong-value`). Six are warnings for the bundle about a statement in an
  ontology or in `.mif/config.yaml` that is not used: `unusable-name`,
  `unusable-phrase`, `fixed-core-type`, `inverse-of-symmetric`,
  `unknown-in-strategy` and `repeated-in-strategy`.
- **Strict mode**, off by default: the plugin's commands, dialogs and panels,
  and MCP clients, cannot save a record that has errors, or an entity file that
  does not describe its entity.
- The **New concept** dialog has a field for each attribute that the entity type
  requires.
- `linked_bundles` in `.mif/config.yaml`: a relationship can lead to a concept
  of another bundle.
- A documentation site, built from `docs/` with Astro and Starlight under
  `site/`, and a workflow that deploys it to GitHub Pages.
- `CONTRIBUTING.md`, this changelog, `.editorconfig`, `.markdownlint.json`,
  and the organization's `style-gate` check on pull requests.

### Changed

- A namespace is written without an underscore before its base type:
  `semantic/decisions`, not `_semantic/decisions`. The plugin proposes and
  shows this form in the **New concept** dialog, the namespace field, the
  quick fixes, the ontology panel, the messages of diagnostics and the
  ontology list for MCP clients, whichever way an ontology spells it. Both
  spellings are one namespace: a note that says `_semantic/...` goes on
  working, with no warning. The `namespace` filter of an MCP tool finds
  concepts in either spelling, and `group_by: namespace` counts them as one
  group. The ontology profile reports an undeclared namespace once, and an
  item of the ledger in either spelling settles it. `namespace-type` now
  also checks a root without the underscore. The visibility prefixes `_public`, `_shared`,
  `_local` and `_system` keep theirs.
- Diagnostics on ontologies have the codes and severities of MIF's shared
  cases. `ontology-unknown` is now `ontology-not-found`, `ontology-version`
  is `version-mismatch`, `namespace-undeclared` is `undeclared-namespace`,
  `entity-type-unknown` is `unknown-type`, `entity-type-base` is
  `wrong-base-type`, and `entity-fields` and `trait-requires` are
  `missing-attribute`. Most are errors now. The level of a concept does not
  depend on them.
- The inheritance rules of §10.8.7 hold. A trait counts only if an ontology of
  the `extends` chain defines it. An ontology may state another `type_hint`
  than one it extends. Discovery needs `enabled: true` in the ontology in use,
  and its pattern replaces an inherited one with the same text.
- The `symmetric`, `inverse` and `weight` of a relationship type come from the
  nearest ontology that states them, and `.mif/config.yaml` comes before the
  ontology (§8.2). A relationship that the bundle's configuration makes
  symmetric may run against its `from` and `to`. A core type keeps what the
  specification gives it. Trait fields that differ only in their `mappings`
  are no `trait-conflict`.
- The schemas in `schemas/` are those of MIF 1.9. An ontology may state
  `phrases`, `inverse`, `weight` and `metadata` for a relationship, and
  discovery strategies. A declaration in `.mif/config.yaml` may state a
  `weight`.
- The decision records are named `docs/adr/ADR-NNN-kebab-title.md`, and
  `docs/tutorial/` is `docs/tutorials/`, as the organization's style guide
  requires. No setting, command, or file the plugin writes changed.

### Fixed

- A run of `release.yml` that is started by hand signs and publishes nothing, on any
  ref. Until now one started on a version tag published. To repeat a release that
  failed, re-run the run that the tag started, within 30 days; otherwise release a
  new version.

## [0.9.0] - 2026-12-13

### Added

- Open a Mermaid diagram in an expanded view.

## [0.8.0] - 2026-12-13

### Added

- An ontology reference may say `latest` (MIF 1.5.0).

## [0.7.0] - 2026-12-12

### Added

- Access tracking outside notes, retrieval settings held by the bundle, a
  model-aware index, validity-aware search, and the retrieval evaluation.

## [0.6.1] - 2026-12-07

### Fixed

- The claims check skips reference labels, and reports lines that rest on
  tagged outside sources as unverifiable.

## [0.6.0] - 2026-12-07

### Added

- MCP: check claims against sources, list dependent lines, and split the
  typed-link measure.

## [0.5.0] - 2026-12-07

### Added

- Fold a concept's Properties block, in Reading view or always.

## [0.4.1] - 2026-12-06

### Added

- A clear button on every search and filter box.

## [0.4.0] - 2026-12-06

### Added

- The ontology views read entity files' properties and relationships.
- Nested frontmatter works in Obsidian's own tools.

## [0.3.2] - 2026-12-03

### Added

- An ontology view states when it was built and how long that took.

## [0.3.1] - 2026-12-03

### Fixed

- **Refresh** in the ontology views reads the `.mif` files again.

## [0.3.0] - 2026-12-02

### Added

- The ontology health, atlas, Lens, and diagram views.

## [0.2.0] - 2026-11-30

### Added

- The `mif-vault-memory` skill and its evaluation runner.
- The action box, an actionable gap report with undo, and a rebuilt graph.
- Ingest progress you can see, and agent review that cannot be missed.
- A bulk add past a limit asks for the number to be typed.

### Changed

- A new relationship target is written the way the bundle writes its own.

## [0.1.0] - 2026-11-27

The first release. It has the content of 0.1.0-rc.1, published the same day:

### Added

- An `EmbeddingReference` is written into a concept after a stored ingest.
- Passage search, store coverage, and relationship gaps. That release
  required `mif-cli` 0.13.0.
- The MCP server: a vault served to agents on the same computer as weighed,
  pull-only memory.

### Fixed

- Ingest does not race edits, and background ingest has its own setting.
- Key quoting is kept when the `embedding` block is rewritten.

[Unreleased]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.9.0...HEAD
[0.9.0]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.8.0...0.9.0
[0.8.0]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.7.0...0.8.0
[0.7.0]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.6.1...0.7.0
[0.6.1]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.6.0...0.6.1
[0.6.0]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.5.0...0.6.0
[0.5.0]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.4.1...0.5.0
[0.4.1]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.4.0...0.4.1
[0.4.0]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.3.2...0.4.0
[0.3.2]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.3.1...0.3.2
[0.3.1]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.3.0...0.3.1
[0.3.0]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.2.0...0.3.0
[0.2.0]: https://github.com/modeled-information-format/obsidian-plugin/compare/0.1.0...0.2.0
[0.1.0]: https://github.com/modeled-information-format/obsidian-plugin/releases/tag/0.1.0

## Relationships

- relates-to [MIF for Obsidian](README.md)
