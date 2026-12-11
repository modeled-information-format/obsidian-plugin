---
id: 75b60db4-33ed-47ee-8f23-36a92f63c395
type: semantic
created: 2026-12-11T23:05:24Z
modified: 2026-12-11T23:05:24Z
namespace: _semantic/reference
title: Content hash and index digest
tags:
- reference
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-12-11T23:05:24Z
  recordedAt: 2026-12-11T23:05:24Z
  ttl: P1Y
provenance:
  "@type": Provenance
  sourceType: agent_inferred
  trustLevel: high_confidence
  agent: claude-code
  sourceRef: Written by an AI agent from the plugin source (conceptHash, ledgerDigest, and the frontmatter reader); a test computes the hash from this page alone and compares it with the plugin's
relationships:
- type: relates-to
  target: files.md
- type: relates-to
  target: commands.md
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
  name: Content hash and index digest
  entity_type: reference-document
description: How the ingest ledger's content hash of a concept and the digest of a vector index are computed, exactly enough to compute them outside the plugin.
diataxis_type: reference
---

# Content hash and index digest

The ingest ledger (`<bundle>/.mif/ingest-ledger.json`, and
`ingest-ledger.<slug>.json` for a second index) records, for each concept the
plugin ingested, a **content hash** of the note as it was when mif-cli read
it. A concept whose hash now differs is "changed since ingest". The **index
digest** in `<bundle>/.mif/index.json` is one value for everything a ledger
lists. This page gives both exactly. Neither is a security measure: the
content hash is a fast 64-bit checksum, used only to notice change.

## Content hash

The hash is 16 lower-case hexadecimal digits, computed from a note's text in
five steps.

### 1. Split the note

The note's text must start with `---` and a line feed. The frontmatter is
the shortest text from there up to a line feed followed by `---`. One line
feed after that `---`, if there is one, is dropped, and **everything after it
is the body**, unchanged: a blank line under the frontmatter is part of the
body, and so is the final line feed. As a regular expression over the whole
text: `^---\n([\s\S]*?)\n---\n?([\s\S]*)$`. A note with CRLF line endings
does not match and has no hash.

### 2. Read the frontmatter

The frontmatter is read as YAML 1.1 with the rules of PyYAML's `safe_load`,
which is what the MIF reference converter uses, with two differences that are
stated below. What matters for the hash:

| In the note | Read as |
|---|---|
| A date, `2026-01-05` | The string `"2026-01-05"` |
| A date and time, `2026-01-05 09:30:00+00:00` or `2026-01-05T09:30:00Z` | A string in the form Python's `isoformat()` gives, with a zero offset written `Z`: `"2026-01-05T09:30:00Z"`. `T` between date and time, two digits for each part, no fraction when it is zero and otherwise six digits (`.500` becomes `.500000`), another offset as `+02:00`, and no suffix when the note gives no zone |
| `yes`, `Yes`, `YES`, `true`, `True`, `TRUE`, `on`, `On`, `ON` | `true`; `no`, `false`, `off` in the same spellings are `false` |
| `~`, `null`, `Null`, `NULL`, or no value | `null` |
| An integer: `12`, `-3`, `0x1F`, `0b101`, `1_000` | A number. A leading `0` makes it octal (`012` is 10), and `1:30` is base 60 (90) |
| A float: `0.80`, `1.5e+3`, `.5` | A number. A float needs a dot, and an exponent needs a sign: `1e3` is the string `"1e3"` |
| A quoted scalar, or any other plain one | A string |
| A merge key, `<<: *anchor` | Merged into the mapping |

The two differences from PyYAML: dates and times become the strings above
and are never date objects; and a mapping with the same key twice is an
error, so the note has no hash, where PyYAML would keep the last.

A sequence becomes an array. A mapping becomes an object whose keys are
strings, in the order the note writes them, with one exception that comes
from JavaScript: keys that are whole numbers from 0 up to 4294967294 written
without a sign or leading zero (`7`, `2024`) come first in every mapping,
in ascending numeric order, ahead of all other keys.

### 3. Leave out what the plugin writes on the side

From the object read in step 2:

- remove the top-level key `modified`;
- remove the top-level key `embedding`, whatever it holds;
- if `temporal` is a mapping, remove `accessCount` and `lastAccessed` from
  it. Its other keys stay, and a `temporal` left empty stays as an empty
  mapping.

Then move `temporal`, if the note has one, to be the **last** key. The other
keys keep their order. A note without `temporal` gains nothing.

Nothing else is left out: `id` is hashed as the note writes it, without
changing its case.

### 4. Build the string

Write that object as JSON with no white space between tokens, as
JavaScript's `JSON.stringify(value)` does:

- strings in double quotes, escaping only `"` as `\"`, `\` as `\\`,
  the control characters U+0008, U+0009, U+000A, U+000C, U+000D as `\b`,
  `\t`, `\n`, `\f`, `\r`, any other character below U+0020 as `\u` and
  four lower-case hexadecimal digits, and a lone surrogate the same way.
  Every other character, including `/` and all non-ASCII text, is written
  as itself;
- numbers in the shortest form that reads back to the same value (`0.80` is
  `0.8`, `10.0` is `10`), exponent form only from 1e21 up and below 1e-6;
  infinities and not-a-number as `null`;
- `true`, `false`, `null`; arrays as `[a,b]`; objects as `{"key":value}`
  in the key order of step 3.

The string that is hashed is that JSON, one line feed (U+000A), and the body
from step 1.

### 5. Hash the string

Take the string as a sequence of **UTF-16 code units**: a character outside
the Basic Multilingual Plane counts as its two surrogates, one after the
other. Keep two unsigned 32-bit values, `a` and `b`, and for each code unit
`c`, in order:

```text
a starts at 0x811c9dc5
b starts at 0x01000193

a = ((a XOR c) * 0x01000193) mod 2^32
b = ((b XOR c) * 0x85ebca6b + a) mod 2^32      (with the a just computed)
```

The hash is `a` as eight lower-case hexadecimal digits, padded with zeros on
the left, followed by `b` in the same form. (`a` alone is 32-bit FNV-1a over
the code units.)

### Worked example

This note:

<!-- example: note -->
```markdown
---
id: 7C1D5E2A-9B3F-4A6C-8D0E-1F2A3B4C5D6E
type: semantic
created: 2026-01-05 09:30:00+00:00
modified: 2026-02-01T08:00:00Z
title: Café widget policy
tags: [widgets, policy]
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-01-05
  ttl: P90D
  accessCount: 3
  lastAccessed: 2026-01-20T12:00:00Z
provenance:
  confidence: 0.80
  trustLevel: user_stated
embedding:
  "@type": EmbeddingReference
  model: example/mini-embed
  dimensions: 384
---

# Café widget policy

Widgets are counted every Tuesday — 12 per crate.
```

gives this string, which ends with the body's final line feed. `modified`,
`embedding`, and the two access fields are gone, `created` is in its ISO
form, `0.80` is `0.8`, and `temporal` has moved behind `provenance`:

<!-- example: string -->
```text
{"id":"7C1D5E2A-9B3F-4A6C-8D0E-1F2A3B4C5D6E","type":"semantic","created":"2026-01-05T09:30:00Z","title":"Café widget policy","tags":["widgets","policy"],"provenance":{"confidence":0.8,"trustLevel":"user_stated"},"temporal":{"@type":"TemporalMetadata","validFrom":"2026-01-05","ttl":"P90D"}}

# Café widget policy

Widgets are counted every Tuesday — 12 per crate.
```

It is 364 code units long (368 bytes in UTF-8, which is not what is counted),
and its hash is:

<!-- example: hash -->
```text
35ba51a6252e5320
```

Changing `modified`, writing or removing the `embedding` block, or changing
the two access fields leaves the hash as it is. Any other change to the
frontmatter's values, the order of its keys, or a single character of the
body changes it. Rewriting a value in another YAML form that reads the same
(`0.8` for `0.80`, a quoted title) does not.

### What mif-cli does instead

mif-cli keeps its own record of what it stored and compares the whole
document, so `ingest --changed-only` stores a note again after only its
`modified` value or its `embedding` block changed, where the plugin's hash
says "unchanged". The result is the same vectors written again. This is why
the first check of a bundle after the plugin has written `embedding` blocks
stores those notes once more (observed with mif-cli 0.13.0).

## Ledger

```json
{
  "version": 1,
  "entries": {
    "7c1d5e2a-9b3f-4a6c-8d0e-1f2a3b4c5d6e": {"path": "policies/widgets.md", "hash": "35ba51a6252e5320", "at": "2026-12-01T09:30:00.000Z"}
  }
}
```

| Field | Type | Meaning |
|---|---|---|
| `version` | number | `1` |
| `entries` | object | One entry per concept the plugin ingested into this store, keyed by the concept's `id` in lower case |
| `path` | string | The note's path in the bundle when it was ingested |
| `hash` | string | The content hash, taken before mif-cli was started |
| `at` | string | When the ingest was recorded, ISO 8601 UTC |

## Index digest

The digest of an index is the SHA-256, as 64 lower-case hexadecimal digits,
of a text built from its ledger:

1. for each entry, one line: the key (the concept id in lower case), one
   space, the entry's `hash`, and a line feed;
2. sort the lines in ascending order of their characters' code points;
3. join them with nothing between, and encode as UTF-8.

`path` and `at` are not part of it. An empty ledger has the SHA-256 of the
empty text, `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`.

For a ledger holding the concept above and one more, the lines are:

<!-- example: digest lines -->
```text
7c1d5e2a-9b3f-4a6c-8d0e-1f2a3b4c5d6e 35ba51a6252e5320
a0000000-0000-4000-8000-000000000001 0123456789abcdef
```

and the digest is:

<!-- example: digest -->
```text
b78411bb6af01b3908990e90cec8d22a76b1d92c97f35455b6144125c640cc37
```

Two indexes have the same digest exactly when their ledgers list the same
concepts with the same content, whatever model embedded them, whenever, and
wherever the notes were at the time. It says what the plugin gave mif-cli. It
does not read the store: **Verify the vector index** sets it beside the
documents and passages mif-cli counts in the store.

## Relationships

- relates-to [Files the plugin writes](files.md)
- relates-to [Commands](commands.md)
- relates-to [Search concepts by meaning with mif-cli](../how-to/semantic-search.md)
