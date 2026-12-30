---
id: 75a481d5-5f49-5c27-be88-56b4025e8af8
type: semantic
created: 2026-10-07T23:48:49Z
modified: 2026-12-30T10:46:43Z
namespace: _semantic/reference
title: MIF for Obsidian
tags:
- reference
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-10-07T23:48:49Z
  recordedAt: 2026-10-07T23:48:49Z
  ttl: P1Y
provenance:
  "@type": Provenance
  sourceType: agent_inferred
  trustLevel: moderate_confidence
  agent: claude-code
  sourceRef: Written by an AI agent from the plugin source
relationships:
- type: relates-to
  target: docs/README.md
- type: relates-to
  target: docs/tutorials/getting-started.md
- type: relates-to
  target: SECURITY.md
citations:
- "@type": Citation
  citationType: specification
  citationRole: source
  title: "MIF: Modeled Information Format specification"
  url: https://mif-spec.dev/
  accessed: 2026-10-09
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: MIF for Obsidian
  entity_type: reference-document
---
<!-- diataxis_type: how-to -->

<p align="center">
  <img src=".github/social-preview.png" width="860"
       alt="MIF for Obsidian: author, validate, and sync MIF notes. The chevron-M mark and
            wordmark on a dark field, the line 'Markdown is canonical. JSON-LD is derived.',
            and what the plugin works with (diagnostics, relationships, ontologies,
            freshness, citations, JSON-LD) as machine-cyan and human-amber chips.">
</p>

# MIF for Obsidian

[![CI](https://github.com/modeled-information-format/obsidian-plugin/actions/workflows/ci.yml/badge.svg)](https://github.com/modeled-information-format/obsidian-plugin/actions/workflows/ci.yml)
[![Quality gates](https://github.com/modeled-information-format/obsidian-plugin/actions/workflows/quality-gates.yml/badge.svg)](https://github.com/modeled-information-format/obsidian-plugin/actions/workflows/quality-gates.yml)
[![Docs](https://github.com/modeled-information-format/obsidian-plugin/actions/workflows/deploy.yml/badge.svg)](https://modeled-information-format.github.io/obsidian-plugin/)
[![Release](https://img.shields.io/github/v/release/modeled-information-format/obsidian-plugin)](https://github.com/modeled-information-format/obsidian-plugin/releases/latest)
[![License](https://img.shields.io/badge/license-MIT-green)](https://github.com/modeled-information-format/obsidian-plugin/blob/main/LICENSE)

An Obsidian plugin for authoring, validating, and syncing
[Modeled Information Format (MIF)](https://mif-spec.dev) bundles.

Status: before 1.0. Each version is a
[GitHub release](https://github.com/modeled-information-format/obsidian-plugin/releases).
The plugin is not in Obsidian's community plugin directory: install it by
copying a release's files into the vault, as the
[getting-started tutorial](docs/tutorials/getting-started.md) shows.

**Documentation:** <https://modeled-information-format.github.io/obsidian-plugin/>

## Conformance

The plugin implements **MIF 1.5.0 at Level 3 (Full)** (spec §13.3): it reads,
validates, and edits every Level 1–3 feature — identity, namespaces, entity
references, typed relationships with their body mirror, bi-temporal
metadata and decay, W3C-PROV-aligned provenance, embedding references,
citations, compression, and extensions — and projects concepts to JSON-LD
losslessly. Evidence: golden tests against MIF's reference scripts
(`mif_convert.py`, `okf_validate.py`, `migrate_0_1_to_1_0.py`), schema
validation against the vendored 1.5.0 schemas, and a parity oracle against
mif-rs.

## Network use

The plugin works offline, and sends nothing about your vault anywhere. One
optional feature uses the network: when
**Settings → MIF → Download ontologies from mif-spec.dev** is on (the
default), and a concept declares an ontology the vault does not have, the
plugin downloads it, and the ontologies it extends, from
`https://mif-spec.dev/ontologies/`. Each file is checked against the sha256
in the published catalog (`index.json`) before use and is cached in the
plugin folder. Nothing about your vault is sent. Turn the setting off to
never contact the network; ontologies in a bundle's `.mif/ontologies/`
folder always work offline.

The optional **MCP server** (desktop only, off until you turn it on for a
vault) lets an AI agent on the same computer, such as Claude Code, read the
vault's concepts and, if you also turn on **Allow MCP writes**, write to it.
It listens on `127.0.0.1` only, so nothing outside your computer can reach
it, and every request must carry the vault's token. What the agent does with
what it reads, including sending it to its own model provider, is that
agent's doing and is governed by its settings, not by this plugin. When the
server starts and **Download ontologies from mif-spec.dev** is on, the
plugin fetches the ontology catalog once to learn where ontologies are
published. See
[Give an AI agent your vault as memory over MCP](docs/how-to/mcp-server.md).

The optional **mif-cli bridge** (desktop only, off until `mif-cli` is found
on `PATH`, in a usual install folder, or at **Settings → MIF → mif-cli
path**) runs mif-rs's `mif-cli` (0.15.0 or later) on your machine. The plugin
itself sends nothing; `mif-cli ingest` downloads its embedding model
(`sentence-transformers/all-MiniLM-L6-v2`) from Hugging Face the first time
and caches it. Embeddings are stored in each bundle's `.mif/vectors.db`, with a record of what the plugin ingested in `.mif/ingest-ledger.json` and of the embedding model that built the index in `.mif/index.json`. A search with a `mif-cli` that embeds with another model is refused, and a second index can be built beside the first before switching. Search lists what holds now: a match in a superseded concept is shown under the concept that replaced it, with its validity dates, and expired concepts are left out unless asked for. A retrieval evaluation runs your own questions through that search and reports recall and exact match per kind of question, on your machine, with no model as judge ([how-to](docs/how-to/measure-retrieval.md)).

## Files outside the vault

The plugin reads notes outside the vault only on desktop, and only in the
folders that you list in **Settings → MIF → Linked folders outside the vault**
(none by default), when a bundle links to another one there. It never writes
to them.

## Using MIF data elsewhere

- **JSON-LD export:** commands export a note, a folder, or every bundle to
  `dist/jsonld/<bundle>/<path>.jsonld` (spec §3.2, the layout of MIF's `emit-jsonld`); the
  **MIF JSON-LD** panel shows the active note's projection and round trip.
- **Ontology views:** the health board, atlas, Lens, and Mermaid diagrams
  show the ontology chain as the bundle uses it, from the action box's
  **Ontology** tab, as a modal or in a tab
  ([how-to](docs/how-to/ontologies-and-entities.md#see-how-the-bundle-uses-its-ontology)).
- **Process diagram:** a process drawn from its records, with the condition
  on each branch, once the bundle's configuration names the types of its
  ontology ([how-to](docs/how-to/process-diagram.md)).
- **Expanded diagrams:** every drawn Mermaid diagram has an **Expand
  diagram** button that opens it in a dialog close to the size of the
  window, to zoom (scroll, `+`, `-`), move (drag, arrow keys), fit (`0`),
  and see at actual size (`1`). A double-click on a diagram in the reading
  view opens it too. No note is changed.
- **Nested properties in Obsidian's own tools:** the Properties panel shows
  `temporal`, `provenance`, `entity`, and the other nested MIF properties as
  fields instead of JSON; **Find concepts by property** and a generated base
  filter on them; optional settings add dotted names to Obsidian's search and
  relationship types to its graph
  ([how-to](docs/how-to/export-and-query.md#use-nested-properties-in-obsidians-own-tools)).
- **Bases:** choose the **MIF table** view in any base to see entity type,
  validity, relationships, level, freshness, trust, and issues beside your
  properties.
- **Dataview / scripts:** `app.plugins.plugins.mif.api` is read-only:

  ```js
  // DataviewJS
  const mif = app.plugins.plugins.mif.api;
  dv.table(["Note", "Level", "Freshness", "Trust"],
    mif.concepts().map((c) => [dv.fileLink(c.path), c.level, c.freshness ?? "", c.trust ?? ""]));
  ```

  `concept(path)`, `concepts()`, `relations(path)`, and `jsonld(path)` return
  values computed live; nothing is written to frontmatter.

## Documentation

User and maintainer documentation is in [docs/](docs/README.md), and the
[documentation site](https://modeled-information-format.github.io/obsidian-plugin/)
publishes those pages as they are: a
[getting-started tutorial](docs/tutorials/getting-started.md), how-to guides,
reference (commands, settings, diagnostic codes, API, the files the plugin
writes), and explanation.
Security and release verification: [SECURITY.md](SECURITY.md).

## Layout

| Path | What it is |
|---|---|
| `src/engine/` | Obsidian-free MIF engine: parsing, JSON-LD projection, round trip, validation, relationships, ontologies, temporal, citations, compression, export |
| `src/*.ts` | The plugin: manager (vault model and writes), panels, Bases view, graph, mif-cli bridge, API |
| `src/ontologyViews/` | The ontology views: dependency-free renderers (`views.cjs`) and the profile contract they render (`ontology-profile.schema.json`); `src/engine/ontologyProfile.ts` builds the profile and `src/ontologyViewsHost.ts` shows the views |
| `schemas/` | Vendored canonical schemas; `SOURCE.json` records the MIF commit |
| `tests/` | Vitest suite: goldens from MIF's reference scripts, headless panel tests, fixtures |
| `test-vault/` | Copy of `MIF/examples`; `npm run install-vault` stages the fixtures for manual testing |
| `spikes/mif-wasm/` | mif-rs compiled to WebAssembly: the parity oracle |
| `tools/lint/` | ESLint with Obsidian's review rules (isolated: it needs TypeScript 5's API) |
| `site/` | The documentation site: Astro and Starlight over the pages in `docs/`, which it links and does not copy |
| `.github/workflows/` | CI, quality gates, the style check, the documentation site's deploy, and the attested release pipeline (from mif-repo-template) |

## Develop

Requires Node 22+; Python 3 with PyYAML to regenerate goldens; Rust and
`wasm-pack` for the parity oracle. Scripts that read the MIF repository take
its path from `MIF_REPO` (golden regeneration also needs `ONTOLOGIES_REPO`
and `MNEMONIC_REPO`).

```bash
npm ci && npm run lint:install        # dependencies
npm run lint && npm run typecheck     # ESLint (Obsidian rules), TypeScript
npm test                              # tests, incl. golden parity with MIF's scripts
npm run build && npm run check:mobile # main.js, and the mobile load check
npm run check:docs                    # reference docs match the source
npm run install-vault                 # copy the build into test-vault and stage fixtures
```

Parity oracle: `(cd spikes/mif-wasm && wasm-pack build --release --target
nodejs --out-dir pkg-node)` (fetches the pinned mif-rs crates), after which
`npm test` also compares the engine with mif-rs. Live mif-cli test:
`MIF_CLI=/path/to/mif-cli npx vitest run tests/live-mif-cli.test.ts`.

Keeping up with MIF:

```bash
MIF_REPO=/path/to/MIF npm run mif-align -- origin/main               # test against a MIF ref
MIF_REPO=/path/to/MIF MIF_REF=origin/main npm run sync-schemas        # vendor its schemas
npm run golden                                                        # if the reference scripts changed
```

## License

[MIT](LICENSE).

## Relationships

- relates-to [Documentation](docs/README.md)
- relates-to [Getting started with MIF in Obsidian](docs/tutorials/getting-started.md)
- relates-to [Security Policy](SECURITY.md)
