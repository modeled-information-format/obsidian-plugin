---
id: 2211dd05-d9d0-5038-816c-d8134303bdc3
type: procedural
created: 2026-10-09T09:55:09Z
modified: 2026-12-30T13:52:24Z
namespace: _procedural/learning
title: AGENTS.md
tags:
- how-to
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-10-09T09:55:09Z
  recordedAt: 2026-10-09T09:55:09Z
  ttl: P1Y
relationships:
- type: relates-to
  target: docs/README.md
- type: relates-to
  target: README.md
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: AGENTS.md
  entity_type: how-to-guide
---
# AGENTS.md

Guidance for coding agents working in this repository: an Obsidian plugin
that implements the MIF (Modeled Information Format) specification,
[mif-spec.dev](https://mif-spec.dev). User-facing documentation is in
[docs/](docs/README.md); the layout table in [README.md](README.md) maps the
tree.

## Architecture

- `src/engine/` is the MIF engine: pure TypeScript with no Obsidian import,
  so it runs under Vitest and can be swapped for a mif-rs WebAssembly build
  behind the same surface (see `docs/adr/ADR-001-engine-implementation.md`).
  Anything that needs the app, the vault, or the DOM lives in `src/*.ts`.
- `src/manager.ts` owns the vault model: bundles, per-file analysis, the
  relationship index, and every write to a note. All writes go through
  `MifManager.write`, which uses `Vault.process` and reads the result back.
- Never write into a note while the user is editing it. The automatic
  stamp (`modified` in both modes; in Sync mode also the `## Relationships`
  mirror and an existing `## Citations` section) waits until the note is no longer the active
  editor and no open editor holds unsaved text for it
  (`scheduleStamp`, `flushPendingStamps`). Automatic writes pass
  `{ background: true }`: they log refusals and mismatches to the debug log
  and retry, and raise no notice. Notices are for actions the user starts.
- Writes are format-preserving. Edit frontmatter through the writer
  (`updateFrontmatter`, `setScalarIn`, `editStructure`) or `applyEdit`,
  never by re-serializing YAML, so untouched lines keep their exact text.
- Markdown is canonical and JSON-LD is derived. Frontmatter
  `relationships[]` is authoritative and the body's `## Relationships`
  section mirrors it: change both through `addRelationship`,
  `updateRelationship`, `removeRelationship`, or `syncMirror`.
- Path targets are written through `linkTarget` / `relativeTarget`, which
  percent-encode space, parentheses, angle brackets, and `%`;
  `resolveTarget` decodes them.
- The settings that change what search, similarity, freshness, ingest, and
  access tracking return, and which ontologies a bundle loads, are listed
  once, in `RETRIEVAL_KEYS`
  (`src/engine/retrieval-settings.ts`). A bundle's `.mif/config.yaml` may set
  them under `obsidian_mif.retrieval`, and that wins over the device's
  settings. Read them through `MifManager.retrieval(root)` (or
  `thresholds(root)`, `similarity(root)`, `retrievalFor(path)`), never from
  `settings()`. A new retrieval setting is a key in `MifSettings`, an entry in
  `RETRIEVAL_KEYS`, and a row in the settings tab that shows when the file
  holds it.
- What an ontology allows is decided once, in `src/engine/ontology-rules.ts`
  (`rulesOf(corpus)`), as MIF's `scripts/_ontology_check.py` decides it:
  the `extends` chain, traits, namespaces, relationships, and attribute
  values. `src/engine/ontology-check.ts` finds what relationships lead to.
  `tests/fixtures/ontology-check/` is a copy of MIF's `test/ontology-check/`
  (its commit is in `SOURCE.json` there); `tests/ontology-check.test.ts` runs
  every case by default and in strict mode. Copy it again to follow MIF, and
  never edit a case here. The codes are MIF's.
- The JSON Schemas of attributes are known only at run time and are
  interpreted by `@cfworker/json-schema` (`src/engine/attribute-schema.ts`).
  Do not compile them: Ajv would need `new Function`.
- Strict mode (`strictMode`) refuses a write that leaves a record with errors,
  unless it repairs one and adds none (`MifManager.refusal`).
  `MifManager.write` asks it for every write the user started. Mark a write
  that only follows from another one with `{ follow: true }`. Code that creates
  a concept, or writes with `{ background: true }` for a client or in bulk,
  asks `refusal` itself and reports the reason. A new entity file has its own
  question, `entityRefusal`, which `createEntity` asks.
- Quick fixes are `Fix` objects with path-level `edits`, `updates`, or a
  `transform`; `applyTextFix` applies the text ones, and `VAULT_TRANSFORMS`
  lists those the manager performs against the vault.
- `src/engine/generated/` is built by `npm run validators` from `schemas/`.
  It is gitignored; never edit it by hand.
- The desktop-only mif-cli bridge (`src/cliBridge.ts`) needs mif-cli 0.15.0
  or later (`MIN_CLI_VERSION`) and parses its `search --format json`
  matches. It ingests notes into the bundle's vector store. With
  `writeEmbeddingReference` on, an ingest the user started writes an
  `EmbeddingReference` into the `embedding` block of every concept the
  active index holds (`MifCli.completeBlocks`, `embeddingReference`,
  `MifManager.recordEmbedding`), deferred like the stamp until the note is
  no longer being edited; with it off no block is written. A background
  ingest (the `backgroundIngest` setting: `scheduleIngest` on create and
  modify, `reconcile` at startup) updates the store only and never writes a
  note.
- A bundle's vector indexes are listed in `.mif/index.json`
  (`src/engine/index-registry.ts`): the active store and, per store, the
  model that built it, versions, counts, and a digest of its ledger. The
  registry is written only after an ingest, prune, verification, or
  cut-over (`MifCli.updateRegistry`), never on a read or search. Every
  query goes through `MifCli.queryStore`, which refuses when the index's
  model differs from the binary's (`binaryModel`, learned from ingest
  output or one probe per binary, cached in `.mif/local/`) or from the
  `embeddingModel` setting. Every ingest goes through `ingestTarget`: a
  store never holds vectors of two models, so an ingest with another model
  goes to that model's own store and ledger beside the active one.
- What holds at an instant is decided once, in `src/engine/validity.ts`
  (`standingOf`, `currentVersion`, `foldHits`, `fillPage`,
  `changesBetween`), over a `ValiditySource` that `MifManager.validitySource`
  builds for the plugin and `validitySource` in `src/mcp/tools.ts` builds
  for the MCP tools. The MCP search, the search dialog, find similar, the
  dependents report, and `mif_vault_list_changes` all use it: a hit in a
  superseded concept is folded into the concept that replaced it, and a
  page asks the store for more than it shows (`MifCli.searchCurrent`,
  `similarCurrent`). `MifCli.search`, `similar`, and `duplicatesOf` return
  the store's own list, expired concepts included: duplicate checks and the
  gap report depend on that.
- Three additions to search are composed in `src/engine/retrieve.ts`
  (context line, keyword index and ranking, rank fusion, relationship
  expansion) and applied in two places only: `MifCli.ranked` and
  `similarRanked` (context lines, keyword fusion) and
  `MifManager.expand` (related concepts, after folding). The dialog, the
  evaluation, and the MCP search all go through those. Each is a
  retrieval setting that is off by default, and with all off `ranked`
  returns `search`'s own array. `MifCli.search` and `similar` never apply
  them.
- Walking typed relationships is written once, in `src/engine/traverse.ts`:
  `walkEdges` and `searchChains` serve `mif_vault_list_relationships`, and
  with `neighbourhood` and `shortestChains` the two graph tools in
  `src/mcp/graph.ts`. Those tools, and the `name` argument of search
  (`src/engine/names.ts`, a matcher on names with no store and no model),
  are registered only while `mcpGraphTools` is on. With it off, `tools/list`,
  the server instructions, and the guide prompt must be exactly what they
  are without them: nothing a graph tool needs may change another tool's
  name, description, or schema outside that switch. Their descriptions list
  the relationship types of the loaded ontologies
  (`src/engine/relationship-text.ts`), and `McpService` sends
  `tools/list_changed` when that text changes. Every bound is a named
  constant beside `CHARACTER_LIMIT` in `src/mcp/tools.ts`.
- The retrieval evaluation (`src/engine/evaluation.ts` scores,
  `src/evaluation.ts` runs) puts a bundle's `.mif/eval/questions.yaml`
  through `MifCli.searchCurrent`, the search users get, and saves each run
  under `.mif/local/eval/`. It is deterministic, sends nothing anywhere,
  and is not an MCP tool. A run can replace any setting in
  `RETRIEVAL_KEYS` for itself: `SearchOptions.retrieval` carries the
  overrides, and `MifCli.search` reads its settings once through
  `MifManager.retrievalWith(root, overrides)`. A retrieval setting the
  search path honours must be read from those values, never from
  `retrieval(root)` directly, or a run cannot try it on and off.
  `docs/reference/evaluation.md` defines every metric; change it with the
  scoring.
- Ingest must not race edits. Every mif-cli command against a store goes
  through `MifCli.run`, which runs one at a time per store (SQLite, no busy
  timeout). The ledger records the hash taken before mif-cli starts, never
  after; a note that changed during the run is scheduled again. A
  background ingest waits while an editor holds unsaved text
  (`MifManager.hasUnsavedText`), and one note never has two in flight.
- mif-cli cannot list its store, so the bridge records each ingest in the
  bundle's `.mif/ingest-ledger.json` (id, bundle path, `conceptHash`); a
  second index has its own ledger. `docs/reference/content-hash.md`
  specifies `conceptHash` and `ledgerDigest`, and a test computes both from
  that page alone: change the page and the test with either function.
  Coverage, the stale counts, and the first-ingest duplicate warning read
  the ledger; similarity thresholds compare `cosine`, never the hybrid
  `score`.

## Where the spec is silent

The plugin interprets MIF where the specification does not decide. Keep these
consistent, and document any new interpretation in the user docs:

- A concept without `temporal.decay` uses the `none` model: it is timeless
  until `ttl` or `validUntil` passes, then expired. The file explorer draws
  no freshness dot for timeless notes.
- A concept is superseded at an instant when a concept that declares
  `supersedes` to it is in force then, whether or not its own `validUntil`
  was set. A concept that declares `supersedes` and states no `validFrom`
  is taken to begin at `recordedAt`, or failing that `created`; one that
  replaces nothing and states no `validFrom` has no beginning. Search and
  `mif_vault_list_changes` rest on both (`src/engine/validity.ts`).
- The `ontologyScope` setting decides which ontologies a bundle works with
  (`selectOntologies`): with `all`, every cached ontology and the bundle's
  own files; with `vault`, the bundle's files, the ontologies its concepts
  declare, the default ontology, and what those extend. An ontology a concept
  declares is never left out.
- A discovery pattern matches or it does not, so a match has confidence 1
  (`discover`). Of two unrelated ontologies with the same pattern, both give
  their suggestion.
- An empty `from` or `to` allows any entity type; so does `*`, which mif-base
  2.0.0 wrote.
- A warning from this plugin is not evidence of a defect in the spec, the
  ontologies, or mif-rs. Before saying so, check the specification's text and
  whether those projects' own validators check the same thing, and quote the
  evidence.

## Commands

Node 22+. Every script that needs the generated validators builds them
first.

```bash
npm ci && npm run lint:install   # dependencies, and the isolated ESLint
npm run lint                     # ESLint with Obsidian's review rules
npm run typecheck                # tsc --noEmit
npm test                         # Vitest, including goldens from MIF's reference scripts
npx vitest run tests/<file>      # one test file
npm run build                    # main.js
npm run check:mobile             # main.js loads without Node or Electron
npm run check:docs               # reference docs match the source
npm run install-vault            # copy the build into test-vault for manual testing
```

Before calling a change done, run lint, typecheck, the full test suite,
build, `check:mobile`, and `check:docs`, and report their actual results.
Do not report "lint clean" without running `npm run lint`. Lint has no known
warnings; report any.

- ESLint lives in `tools/lint/` with its own TypeScript 5, because the
  build uses TypeScript 7, which has no JavaScript API for ESLint to load.
- The parity oracle compares the engine with mif-rs compiled to
  WebAssembly; it runs only after `(cd spikes/mif-wasm && wasm-pack build
  --release --target nodejs --out-dir pkg-node)`. A difference must be
  listed in `KNOWN_GAPS` in `tests/wasm-parity.test.ts` with the spec gap
  that explains it.
- CI (`ci.yml`) runs `pin-check`, `validate-workflows` (actionlint), the
  `plugin` job (every command above), and `parity`. `deploy.yml` builds the
  documentation site in `site/` and checks its links on every pull request
  (`cd site && npm ci && npm run build && npm run check-links`), and deploys
  it from `main`. `style-gate.yml` runs the organization's style check. The code-scanning gates
  in `quality-gates.yml` carry the guard `!github.event.repository.private`,
  because code scanning needs GitHub Advanced Security on a private
  repository. The repository is public, so they run.
  `docs/reference/gates.md` describes every workflow.
- Scripts that read other repositories take their paths from the
  environment: `MIF_REPO` (`mif-align`, `sync-schemas`, `golden`), plus
  `ONTOLOGIES_REPO` and `MNEMONIC_REPO` for `golden`, and `MIF_CLI` for
  `tests/live-mif-cli.test.ts`. Never hard-code a local path.

## Keeping the docs true

- `npm run check:docs` fails when a diagnostic code, command name, or
  settings key exists in the source but not in `docs/reference/`, or the
  other way round. Adding any of these means documenting it in the same
  change.
- Docs follow Diátaxis, in `docs/tutorials/`, `docs/how-to/`,
  `docs/reference/`, and `docs/explanation/`. Decision records are
  `docs/adr/ADR-NNN-kebab-title.md`. The site in `site/` serves these pages
  through links under `site/src/content/docs/`; it holds no copy of them.
- Every doc, including `README.md`, `SECURITY.md`, and this file, is a MIF
  record typed by the `mif-docs` ontology (`entity_type` how-to-guide,
  tutorial, reference-document, explanation, decision-record, or changelog). Write a
  new doc with the matching mif-docs genre skill; keep its `id` when you
  edit it, update `modified`, and keep the `## Relationships` section in step
  with its frontmatter. How-tos and the tutorial stop at Level 2; reference,
  explanation, and the ADR carry provenance and reach Level 3.
- Validate a changed doc with the mif-docs validator,
  `mif-validate <file> --level 2|3`, and in Obsidian with this plugin.
- Code comments describe the code. They do not mention development phases,
  plans, or where in a local workspace a file came from.

## Obsidian behaviors that have bitten this code

- `createSvg` does not split a `cls` string: pass an array of classes.
- Never name an `ItemView` field `scope` or `open`; Obsidian's base class
  already uses those names.
- `MarkdownPostProcessorContext.getSectionInfo` returns null until the
  section is attached to the document; defer the work.
- Open notes from sidebar views with `workspace.openLinkText`.
- Status bar items are flex containers: space them with CSS `gap`. Mobile
  has no status bar.
- Node built-ins are reached only through `window.require(...)` inside
  desktop-gated code (the mif-cli bridge). `check:mobile` enforces this.
- Delete through `app.fileManager.trashFile`, and build config paths from
  `vault.configDir`, never `.obsidian`.

## Git

- Work on a branch. `main` is protected: a change reaches it only through a
  squash-merged pull request that is up to date, with every required check
  passing and every conversation resolved. Do not push, tag, release, merge, or
  open pull requests or issues unless the owner asks.
- Sign every commit (GPG, with `commit.gpgsign` on in the
  owner's git configuration). Never pass `--no-gpg-sign` or `-c commit.gpgsign=false`; if signing
  fails, stop and report it.
- Check `git status` and the staged file list before every commit. Commit
  only product content: code, tests, and user-facing docs. Never commit
  planning notes, findings, spike reports, alignment notes, or other
  working records, and ask before adding any new non-code document.
- Pin every GitHub Action to a full commit SHA, and verify the SHA exists
  before writing it.

## Relationships

- relates-to [Documentation](docs/README.md)
- relates-to [MIF for Obsidian](README.md)
