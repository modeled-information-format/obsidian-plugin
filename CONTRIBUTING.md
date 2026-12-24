---
id: ef0273e2-fcfe-49a3-95f1-107b7ec6d5b9
type: procedural
created: 2026-12-24T11:45:00Z
modified: 2026-12-24T12:15:00Z
namespace: _procedural/learning
title: Contributing
tags:
- how-to
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-12-24T11:45:00Z
  recordedAt: 2026-12-24T11:45:00Z
  ttl: P1Y
relationships:
- type: relates-to
  target: AGENTS.md
- type: relates-to
  target: README.md
- type: relates-to
  target: SECURITY.md
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: Contributing
  entity_type: how-to-guide
---
# Contributing

Thank you for your interest in MIF for Obsidian, the Obsidian plugin for the
Modeled Information Format (MIF).

Read [AGENTS.md](AGENTS.md) first. It describes the architecture, the
commands, and the rules a change must hold to; they bind people as well as
coding agents. Open an issue before a change that adds a feature or alters
what the plugin writes to a note, so that it can be decided before it is
built.

Report a security problem privately, as [SECURITY.md](SECURITY.md) says, and
not in an issue.

## Prerequisites

- Node 22 or later.
- Python 3 with PyYAML, only to regenerate the golden test files.
- Rust and `wasm-pack`, only for the parity oracle against mif-rs.
- Node 22.12 or later, only for the documentation site in `site/`. Its
  workflow builds it with Node 24.

## Make a change

1. Fork the repository, clone your fork, and create a branch:

   ```bash
   git switch -c feat/your-change
   ```

2. Install the dependencies, and the isolated ESLint:

   ```bash
   npm ci && npm run lint:install
   ```

3. Make the change, then run every gate and read its result:

   ```bash
   npm run lint
   npm run typecheck
   npm test
   npm run build
   npm run check:mobile
   npm run check:docs
   ```

4. Open a pull request against `main`. `main` is protected: a change reaches
   it only through a squash-merged pull request that is up to date, with
   every required check passing and every conversation resolved.

Sign every commit, and pin every GitHub Action to a full commit SHA.

## Documentation

The pages under `docs/` follow [Diátaxis](https://diataxis.fr/) and are
served at <https://modeled-information-format.github.io/obsidian-plugin/>.
Each page is a MIF record typed by the `mif-docs` ontology; keep its `id`
when you edit it and update `modified`. `npm run check:docs` fails when a
diagnostic code, a command name, or a settings key is in the source and not
in `docs/reference/`, or the other way round.

To build the site and check its links:

```bash
cd site
npm ci
npm run build
npm run check-links
```

Decision records are in `docs/adr/`, named `ADR-NNN-kebab-title.md`.

## Style

The organization's
[style guide](https://github.com/modeled-information-format/.github/blob/main/STYLE-GUIDE.md)
states the wording, file, and site rules. The `style-gate` check runs it on
every pull request.

## License

By contributing you agree that your contribution is licensed under the
[MIT license](LICENSE).

## Relationships

- relates-to [AGENTS.md](AGENTS.md)
- relates-to [MIF for Obsidian](README.md)
- relates-to [Security Policy](SECURITY.md)
