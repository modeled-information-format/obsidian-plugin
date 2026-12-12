---
id: fe92e849-0025-4ec3-9c1a-4c868055b01d
type: semantic
created: 2026-12-11T23:43:54Z
modified: 2026-12-12T00:10:00Z
namespace: _semantic/reference
title: Retrieval evaluation
tags:
- reference
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-12-11T23:43:54Z
  recordedAt: 2026-12-11T23:43:54Z
  ttl: P1Y
provenance:
  "@type": Provenance
  sourceType: agent_inferred
  trustLevel: high_confidence
  agent: claude-code
  sourceRef: Written by an AI agent from the plugin source (src/engine/evaluation.ts, src/evaluation.ts); the worked numbers are those tests/evaluation.test.ts checks
relationships:
- type: relates-to
  target: commands.md
- type: relates-to
  target: files.md
- type: relates-to
  target: settings.md
- type: relates-to
  target: api.md
- type: relates-to
  target: ../how-to/measure-retrieval.md
- type: relates-to
  target: ../how-to/semantic-search.md
citations:
- "@type": Citation
  citationType: specification
  citationRole: source
  title: "MIF: Modeled Information Format specification"
  url: https://mif-spec.dev/
  accessed: 2026-12-11
- "@type": Citation
  citationType: specification
  citationRole: methodology
  title: "Diátaxis: Reference"
  url: https://diataxis.fr/reference/
  accessed: 2026-12-11
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: Retrieval evaluation
  entity_type: reference-document
description: The question file's format, how a run is scored (every metric and its formula), what a saved run and a comparison hold.
diataxis_type: reference
---

# Retrieval evaluation

The evaluation puts a list of questions through search and counts what comes
back against the concepts you said answer each one. It runs on your computer
with `mif-cli` (desktop only). Nothing is sent anywhere, and no model judges
an answer: every number is a count over concept ids, returned text, and
cosine similarities.

It is not an MCP tool. Runs and their results stay on the machine, and an
agent connected to the vault cannot start one or read one through the MCP
server.

Commands: **Create the evaluation question file**, **Run the retrieval
evaluation**, **Compare two evaluation runs** ([Commands](commands.md#retrieval-evaluation)).
For the steps, see [Measure a retrieval change](../how-to/measure-retrieval.md).

## The question file

`<bundle>/.mif/eval/questions.yaml`, unless another path is given when the
evaluation is run. It is a file to keep with the vault and version: every
device then measures with the same questions.

```yaml
version: 1
k: 10
questions:
  - id: returns-window
    question: How long does a customer have to return a widget?
    stratum: lookup
    gold:
      - urn:mif:00000000-0000-4000-8000-000000000001
    exact: "45 days"
  - id: moon-office
    question: Where is the office on the moon?
    stratum: not recorded
    not_recorded: true
```

| Key | Type | Required | Meaning |
|---|---|---|---|
| `version` | `1` | yes | The format's version |
| `k` | whole number, 1 to 100 | no | How many results are looked at for each question. Default 10. A value given when the evaluation is run wins |
| `questions` | list | yes, at least one | The questions |

Each question:

| Key | Type | Required | Meaning |
|---|---|---|---|
| `id` | text | yes | A name of its own, unique in the file. Reports and comparisons match questions by it |
| `question` | text | yes | What is put into search, as written |
| `stratum` | text | yes | The group the question is reported under |
| `gold` | list of concept ids | yes, at least one, unless `not_recorded` | The concepts that answer the question: the `id` of each note, as `urn:mif:<uuid>` or the uuid alone, in either case |
| `exact` | text, or a list of text | no | A value the returned text must contain. With a list, any one of the values counts. Write a number in quotes |
| `not_recorded` | `true` or `false` | no | `true` when the vault holds no answer, and the right result is nothing that looks like one. Such a question has no `gold` and no `exact` |

### What is checked before a run

A file with any problem does not run. Every problem is reported at once,
each with the question's `id` (or its place in the list) and the field:

- the file is not YAML, or not a map; `version` is missing or not `1`; a key
  that is not listed above, at the top or in a question;
- `k` is not a whole number from 1 to 100;
- `questions` is missing, not a list, or empty;
- `id`, `question`, or `stratum` is missing or not text; an `id` is used
  twice;
- `gold` is missing or empty on a question not marked `not_recorded`; is
  not a list; holds something that is not a concept id; lists an id twice;
  or names an id that no concept of the bundle carries;
- `gold` or `exact` on a question marked `not_recorded`;
- `exact` holds a value that is not text, or is empty;
- `not_recorded` is not `true` or `false`.

## What a run does

For each question, in the file's order, the question text is searched once
in the bundle's index with a limit of `k`, through the same search the
**Semantic search** dialog and `mif_vault_search_concepts` use. So the
results are what a user gets:

- concepts that hold at the instant of the run (one instant for the whole
  run, recorded in the report);
- a match in a superseded or expired concept is folded into the current
  concept that replaced it, which takes its place in the ranking;
- an expired concept that nothing current replaces, and a concept not yet
  valid, are left out.

A search that fails (for example an index the `mif-cli` in use cannot
query) ends the run, and nothing is saved. A run that is stopped saves
nothing either.

Options of a run:

| Option | Default | Meaning |
|---|---|---|
| Question file | `<bundle>/.mif/eval/questions.yaml` | Vault path of the questions |
| Results per question | the file's `k`, else 10 | `k` for this run |
| Index | the active index | Which of the bundle's indexes is searched. An index is searched only with the `mif-cli` whose model built it |
| Ranking | hybrid | Hybrid ranks by meaning and exact terms together, as the dialog does; semantic by meaning alone |
| Not-recorded threshold | the **Similar threshold** in force | The cosine at or above which a result looks like an answer |
| Retrieval settings for this run only | none | A value for any [retrieval setting](settings.md#retrieval-settings-in-the-vault-configuration-file), used for this run and recorded in it. The vault's configuration file and this device's settings are not changed |

Five retrieval settings change a run's numbers: **Similar threshold** (the
default not-recorded threshold), **Expected embedding model** (a run is
refused when the index or `mif-cli` has another model), and the three
[search additions](settings.md#search-additions): **Context lines in search
results**, **Keyword fusion**, and **Relationship expansion**. Each addition
can be turned on or off for one run, alone or together, whatever the vault
file and this device say.

## Scoring

Only the first `k` results of a question count. "Results" below means those.

| Metric | For | Definition |
|---|---|---|
| Recall@k | a question with `gold` | The share of its gold concepts that are among the results: `gold found / gold listed` |
| Hit@k | a question with `gold` | 1 when at least one gold concept is among the results, else 0 |
| Reciprocal rank | a question with `gold` | `1 / rank` of the first gold concept among the results, counting from 1; 0 when none is there |
| Exact match | a question with `exact` | 1 when the normalised value occurs in the normalised passage text of any result, else 0 |
| Exact with attached text | a question with `exact` | 1 when the value occurs in the passage text of any result, or in text attached to a result (its context line, or the text of a related concept), else 0 |
| Not recorded | a question marked `not_recorded` | 1 when no result has a cosine at or above the not-recorded threshold, else 0 |

Per stratum, and over all questions:

| Number | Definition |
|---|---|
| Questions | How many questions the group has |
| Recall@k | The mean of Recall@k over the group's questions that have `gold` |
| Hit@k | The mean of Hit@k over the same questions: the share of them with a gold concept among the results |
| MRR | The mean of the reciprocal rank over the same questions |
| Exact match | The mean of exact match over the group's questions that have `exact` |
| Exact with attached text | The mean of exact with attached text over the same questions |
| Not recorded | The mean of not recorded over the group's questions marked `not_recorded` |

A mean over no question is shown as a dash and saved as `null`; it is never
0. Questions marked `not_recorded` never enter recall, hit rate, or MRR.

### Exact match in detail

Both the value and the text are normalised the same way before they are
compared: Unicode NFKC, then lower case, then every run of white space
(line breaks and no-break spaces included) as one space, with none at the
ends. The value must then occur in the text as written, anywhere, including
inside a longer word or number: `"5 days"` occurs in `45 days`.

The text is the passage search returned for each result: the passage of
that concept that matched best. A value found only in what a superseded
version said does not count. When the current concept is a result because
the version it replaced matched, it has no passage of its own, and the old
version's text is not searched for the value: an exact value that only
history states is a miss. The passage does not have to belong to a gold
concept.

### Attached text

Two search additions attach text to a result that is not the result's own
passage: a context line, composed from the concept's fields and the titles
of the concepts it is related to, and the text of related concepts. A value
found there was not stated by the passage search matched, and a related
concept's text was not stated by the result at all.

So attached text never counts towards **Exact match**. It is looked at
apart, in the same way (the same normalisation, the first `k` results
only), and reported in a column of its own, **Exact with attached text**:
the share of questions whose value was in a passage or in attached text.
With no addition on, nothing is attached and the two columns are equal. The
difference between them is what the attached text added. A question's row
says whether the value was in a context line or in a related concept, and
under which result.

A keyword match's passage is a paragraph of the concept's own body, or its
own summary or opening text, so it counts towards **Exact match** like any
passage.

### Not recorded in detail

The not-recorded number says one thing: whether anything search returned
scored at or above the threshold. Similarity alone may not separate a
question the vault cannot answer from one it can: an unanswerable question
can have a close match, and an answerable one a distant match. No search
addition changes that, and a keyword match, having no cosine, never counts
here. Choose the threshold from this vault's own runs: look at the top
cosine of the questions you marked `not_recorded` beside the top cosine of
those with gold, in the report's **Questions** table.


A result's cosine is the cosine similarity of its best passage. When older
versions were folded into a result, the highest cosine among those shown
with it counts as well, because that match is why the result is there. A
result for which search reports no cosine is not counted. A question marked
`not_recorded` is right when the highest such cosine among the results is
below the threshold, or when there are no results.

### A worked example

Four results are looked at (`k: 4`) for a question with gold concepts A, B,
and C, and `exact: "three zones"`. Search returns D, B, A, E, and B's
passage reads "Widgets ship to Three  Zones".

- Recall@4 = 2 / 3 = 0.667 (A and B are found, C is not).
- Hit@4 = 1.
- Reciprocal rank = 1 / 2 = 0.5 (B, the first gold concept, is second).
- Exact match = 1 (`three zones` occurs in `widgets ship to three zones`).

## The report

The report of a run has three parts.

The header says what was run, so two runs can be told apart later:

| Line | Meaning |
|---|---|
| Run at | When the run began, UTC |
| Bundle | The bundle's folder |
| Question file | Its vault path and the SHA-256 of its text (UTF-8) |
| Results looked at per question (k) | `k`, and whether the run, the file, or the default set it |
| Ranking | hybrid or semantic |
| Validity judged at | The instant used to decide which concepts hold |
| Index | The store file, whether it is the active index, and the model the index registry records for it |
| mif-cli | Its version, and the model it embeds with when this device knows it |
| Plugin | The plugin's version |
| Not-recorded threshold | The cosine, and whether it was given for the run or is the similar threshold in force |
| Retrieval settings | Every retrieval setting in force for the run, each with where its value comes from: the vault file, this device, the default, or this run |
| Overridden for this run | The settings given for this run only |

**Results** is one row per stratum and one for all questions. Each cell is
the number to three decimals, then in brackets how many questions it is
over.

**Questions** is one row per question: recall with how many gold concepts
were found and which were missed, the rank of the first gold concept,
whether the exact value was found and in which concept, whether it was in
attached text (a context line or a related concept) and under which result,
right or wrong for a not-recorded question, the highest cosine among the results, and how many
results came back. Concept ids are shortened to their first eight
characters.

The report opens in a dialog. **Save as a note** writes it as a markdown
note in the bundle's folder; nothing is written as a note unless you press
it.

## Saved runs

Each run is saved as
`<bundle>/.mif/local/eval/<UTC time>-<index>.json`, for example
`20261211T183005Z-vectors.json`. The folder is device-local: git ignores it
(see [Files the plugin writes](files.md)), and deleting it loses the saved
runs and nothing else. To keep runs with the vault, copy the files
somewhere that is versioned.

A run writes that one file. It changes no note, no ledger, no index
registry, no configuration, and no store.

| Key | Meaning |
|---|---|
| `version` | `1` |
| `kind` | `mif-retrieval-evaluation` |
| `header` | What the report's header shows: `ranAt`, `bundle`, `questionFile`, `questionsSha256`, `k`, `kFrom`, `mode`, `asOf`, `notRecordedThreshold`, `notRecordedThresholdFrom`, `index` (the store, `active`, and the registry's record of it: model, model version, dimensions, versions, counts, digest), `binaryModel`, `pluginVersion`, `cliVersion`, `retrieval` (each setting's `value` and `source`), `overrides` |
| `overall` | The numbers over all questions: `questions`, `answerable` (questions with gold), `recall`, `hitRate`, `mrr`, `exactQuestions`, `exactRate`, `exactAttachedRate`, `notRecordedQuestions`, `notRecordedRate` |
| `strata` | The same numbers for each stratum, by name |
| `questions` | One entry per question: `id`, `stratum`, `question`, `notRecorded`, `ranked` (the ids of the results, best first), `gold`, `found`, and where they apply `recall`, `hit`, `firstGoldRank`, `reciprocalRank`, `exact` (`wanted`, `found`, the `value` and concept it was found `in`, and `attached` when a value was in attached text: the `value`, the result it was under (`in`), and `kind`, `context` or `related`), `topCosine`, `topCosineId`, `notRecordedCorrect` |

## Comparing two runs

**Compare two evaluation runs** takes a first run (A) and a second (B) and
reports:

- **What differs between the runs** besides the results: the question file's
  hash, `k`, the ranking, the not-recorded threshold, the index and its
  model and content digest, the `mif-cli` and plugin versions, and every
  retrieval setting whose value differs. These are what the changes may be
  owed to. When the question file changed, the numbers are not over the same
  questions and the report says so first.
- **Numbers**: each number per stratum and over all, as A, B, and B minus A.
- **Questions that got better** and **Questions that got worse**: every
  question in both runs whose result changed. A gold concept that came into
  or dropped out of the results; recall that moved while the question stayed
  a hit; an exact value found or lost; an exact value that came into or
  dropped out of attached text while no passage held it; a not-recorded
  question that turned
  right or wrong. A change that helps one stratum and hurts another shows
  in both lists.
- The ids of questions only one of the runs has.

## Relationships

- relates-to [Commands](commands.md)
- relates-to [Files the plugin writes](files.md)
- relates-to [Settings](settings.md)
- relates-to [Plugin API](api.md)
- relates-to [Measure a retrieval change](../how-to/measure-retrieval.md)
- relates-to [Search concepts by meaning with mif-cli](../how-to/semantic-search.md)
