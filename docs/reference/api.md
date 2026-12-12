---
id: b0372a3e-d945-577c-a240-8dbd99acee4e
type: semantic
created: 2026-10-08T15:18:08Z
modified: 2026-12-11T23:50:00Z
namespace: _semantic/reference
title: Plugin API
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
  name: Plugin API
  entity_type: reference-document
description: The read-only API other plugins and DataviewJS can call.
diataxis_type: reference
---

# Plugin API

```js
const mif = app.plugins.plugins.mif.api; // version 1
```

Everything is computed live from the notes, and nothing writes a note. The
one member that writes a file is `evaluation.run`, which saves its run on
this device.

| Member | Returns |
|---|---|
| `version` | `1` |
| `concept(path)` | `MifConceptInfo`, or `undefined` if the note is not a concept in a bundle |
| `concepts()` | `MifConceptInfo[]` for every concept, sorted by path |
| `relations(path)` | `{ outgoing: MifRelation[], incoming: MifRelation[] }` |
| `jsonld(path)` | A copy of the note's JSON-LD projection, or `undefined` |
| `evaluation` | The retrieval evaluation, below |

`MifConceptInfo`:

| Field | Type | Meaning |
|---|---|---|
| `path` | string | Vault path |
| `id` | string? | Frontmatter `id` |
| `type` | string? | semantic / episodic / procedural |
| `namespace` | string? | Frontmatter `namespace` |
| `entityType` | string? | `entity.entity_type` |
| `level` | 0–3 | MIF conformance level (0 = fails the schema) |
| `errors`, `warnings` | number | Diagnostic counts |
| `freshness` | string? | fresh / ageing / stale / expired / not-yet-valid / timeless |
| `strength` | number? | Decay strength, 0–1 |
| `trust` | string? | `provenance.trustLevel` |
| `compressed` | boolean | Has `compressedAt` |

`MifRelation`: `type` (kebab-case token), `target` (as written), `path`
(vault path of the other concept, when it resolves).

## `evaluation`

The [retrieval evaluation](evaluation.md) of a bundle. `bundle` is the
bundle's folder in the vault, `""` for a vault that is itself the bundle.
Nothing is sent anywhere.

| Member | Returns |
|---|---|
| `evaluation.questions(bundle, file?)` | A promise of `{ path, exists, set?, sha256?, problems }`: the question file read and checked. `set` (the questions) is present only when `problems` is empty |
| `evaluation.run(bundle, options?)` | A promise of the outcome of a run. Desktop only: it searches with mif-cli |
| `evaluation.runs(bundle)` | A promise of the runs saved on this device, the latest first: `{ name, path, run }[]` |
| `evaluation.compare(a, b)` | The second run set against the first: `differences`, `overall`, `strata`, `flips`, `onlyInA`, `onlyInB` |

`options` of `run`, all optional:

| Option | Type | Meaning |
|---|---|---|
| `file` | string | Vault path of the question file. Default `<bundle>/.mif/eval/questions.yaml` |
| `k` | number | Results looked at per question. Default: the file's `k`, else 10 |
| `index` | string | Store file name of the index to search. Default: the active index |
| `mode` | `"hybrid"` or `"semantic"` | Ranking. Default `"hybrid"` |
| `retrieval` | object | Retrieval settings to use for this run only, by settings key, for example `{ similarThreshold: 0.6 }`. The configuration is not changed |
| `notRecordedThreshold` | number | Cosine at or above which a result looks like an answer. Default: the similar threshold in force |
| `at` | Date | The instant validity is judged at. Default: now |
| `save` | boolean | `false` to save nothing. Default: the run is saved under `<bundle>/.mif/local/eval/` |
| `progress` | `(done, total) => void` | Called after each question |
| `stopped` | `() => boolean` | Asked before each question; `true` ends the run |

`run` resolves to one of:

| Shape | When |
|---|---|
| `{ run, file? }` | The run, as it is saved (see [Saved runs](evaluation.md#saved-runs)), and the vault path it was saved at |
| `{ problems: string[] }` | Nothing was run: the question file or an option is wrong |
| `{ stopped: number }` | Stopped after that many questions; nothing was saved |
| `{ failed: string }` | A search failed; nothing was saved |

```js
const out = await app.plugins.plugins.mif.api.evaluation.run("", { retrieval: { similarThreshold: 0.6 } });
if (out.run) console.log(out.run.overall.recall, out.run.strata);
```
