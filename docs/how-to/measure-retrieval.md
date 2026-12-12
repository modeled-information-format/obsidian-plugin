---
id: 0c988d67-f12d-4a6c-b27a-64123225e049
type: procedural
created: 2026-12-11T23:43:54Z
modified: 2026-12-12T00:10:00Z
namespace: _procedural/learning
title: Measure a retrieval change
tags:
- how-to
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-12-11T23:43:54Z
  recordedAt: 2026-12-11T23:43:54Z
  ttl: P1Y
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: Measure a retrieval change
  entity_type: how-to-guide
description: Write questions for a bundle, run them through search, change one retrieval setting or the index, run again, and compare the two runs (desktop only).
diataxis_type: how-to
---

# Measure a retrieval change

Use this before you keep a change to how a bundle is searched: a retrieval
setting, or a new embedding model. You write questions once, with the
concepts that answer them. The plugin runs them through search and counts.
Everything happens on your computer, and no model judges anything.

Desktop only. You need `mif-cli` connected and the bundle ingested
([Search concepts by meaning with mif-cli](semantic-search.md)). The file
format and every number are defined in
[Retrieval evaluation](../reference/evaluation.md).

## 1. Create the question file

Run **MIF: Create the evaluation question file**. It writes
`.mif/eval/questions.yaml` in the bundle of the open note, with the format
explained in comments and no question yet. The `.mif` folder is hidden in
Obsidian, so open the file in a text editor.

Keep the file with the vault (commit it, if the vault is in git). The
questions are then the same on every device and for every later run.

## 2. Write the questions

For each question give an `id`, the `question` as you would type it into
search, a `stratum`, and under `gold` the ids of the concepts that answer
it. A concept's id is the `id` in its frontmatter.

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
```

- Write questions the way they are really asked, not in the words of the
  note that answers them. A question copied from a note's title measures
  nothing.
- List every concept that is a right answer under `gold`. Recall is the
  share of them search returns.
- Add `exact` when the answer is a figure, a date, or a name that must come
  back in the text itself. Put it in quotes. Give a list when it may be
  written more than one way (`["45 days", "forty-five days"]`).
- For a fact that has changed over time, `gold` is the current concept.
  Search returns the current version with the old ones as notes under it,
  and an `exact` value is looked for in the current text only.

### Choose the strata

A stratum is a kind of question you want a separate number for. One number
over all questions hides a change that helps one kind and hurts another.
Useful strata are kinds of question that fail for different reasons, for
example:

- `lookup`: one concept answers, and the question uses its words;
- `paraphrase`: one concept answers, and the question uses other words;
- `identifier`: the question is a code, a part number, or a name;
- `multi`: several concepts are needed;
- `dated`: the answer has changed and the current one is wanted;
- `not recorded`: the vault holds no answer.

Aim for at least ten questions in a stratum you care about. With three
questions, one that flips moves the number by a third.

### Add questions the vault does not answer

Mark a question `not_recorded: true`, with no `gold`, when the vault holds
nothing on it. Choose questions that sound as if the vault could answer
them: about things the vault covers, asking for a fact it does not have.

These matter because search always returns its nearest matches, however far
they are. A change that makes search more eager can raise recall and at the
same time hand back confident-looking results for questions that have no
answer, which is how an agent comes to state something the vault never
said. A not-recorded question is right when no result reaches the
**Similar threshold** (the cosine at which two concepts count as similar).
The rate is reported on its own and never mixed into recall.

The rate measures one thing: whether anything scored at or above the
threshold. Similarity alone may not separate a question the vault cannot
answer from one it can, and no search setting makes it do so. Choose the
threshold from your own runs: compare the top cosine of your not-recorded
questions with the top cosine of the questions that have gold.

## 3. Run the baseline

Run **MIF: Run the retrieval evaluation** and press **Run** with every field
as it is. If the file has a problem, nothing runs and the dialog lists each
one with its question and field. Fix them and press **Run** again.

The report shows recall, hit rate, MRR, exact match, and the not-recorded
rate for each stratum and over all, then a row per question. Look at the
questions that missed before you change anything: a miss is sometimes a
wrong `gold` id or a concept that was never ingested.

The run is saved on this device, in `.mif/local/eval/`.

## 4. Change one thing and run again

Change one thing only, or you cannot say which change moved the numbers.

**A retrieval setting.** Run the evaluation again, open **Retrieval settings
for this run only** in the dialog, and give the value to try. It is used for
that run and recorded in its report. The vault's configuration file and
this device's settings stay as they are, so nothing changes for anyone
until you decide.

**A search addition.** Context lines, keyword fusion, and relationship
expansion ([Search additions](../reference/settings.md#search-additions))
are retrieval settings, so each is tried the same way. For example, to
measure keyword fusion:

1. Run the baseline with every field as it is. Its header shows
   `keywordFusion false`.
2. Run again. Under **Retrieval settings for this run only**, set **Keyword
   fusion** to on, and nothing else.
3. Compare the two runs. **What differs between the runs** reads
   `keywordFusion: false → true`.
4. Read the strata. Typically a stratum of questions that name an
   identifier or a tag gains, because the keyword ranking finds the exact
   term, while a stratum of questions in everyday words loses a little:
   notes that merely share a common word come onto the page and push a
   right answer past `k`. **Questions that got worse** names each one.
5. Keep the setting only if the strata you rely on gained and none you
   care about lost more than you accept. Otherwise leave it off: nothing
   was changed by trying.

Try the additions one at a time first, then together: keyword fusion reads
context lines only when both are on. Context lines alone do not change the
ranking, so recall stays the same. Text that context lines and relationship
expansion attach to a result is never counted as the result's own passage:
it shows in the column **Exact with attached text**, beside **Exact
match**, so you can see what the attached text added.

**An index built with another model.** Build the second index first
([Change the embedding model](semantic-search.md#8-change-the-embedding-model)).
Each index is searched only with the `mif-cli` whose model built it. Run
the evaluation once with the old binary in **mif-cli path** and the old
index chosen under **Index**, then once with the new binary and the new
index. Neither run changes which index is active.

**The notes themselves.** After rewriting or splitting concepts, ingest the
bundle and run again.

## 5. Compare

Run **MIF: Compare two evaluation runs**, pick the baseline first and the
new run second.

1. Read **What differs between the runs**. It should name the one thing you
   changed. If it says the question file changed, the numbers are over
   different questions: run the baseline again with the current file.
2. Read the numbers per stratum, not only the last row. Keep a change that
   helps the strata you care about and does not lower the not-recorded
   rate.
3. Read **Questions that got worse**. Each one is a question that used to
   work. Decide whether you can live with it.

To keep the change, set it where it belongs: in **Settings → MIF**, or for
every device with **MIF: Write retrieval settings to the vault
configuration**; for a new index, **MIF: Switch the active index**.

## Keep the runs

Saved runs are device-local and git ignores them. To keep a run with the
vault, copy its file out of `.mif/local/eval/`, or press **Save as a note**
in the report to keep the report as a markdown note.
