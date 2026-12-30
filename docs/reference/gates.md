---
id: 4d5ee6fc-c46f-59d5-8abd-a81495163371
type: semantic
created: 2026-10-08T15:18:08Z
modified: 2026-12-30T15:22:31Z
namespace: _semantic/reference
title: Quality gates and workflows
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
relationships:
- type: relates-to
  target: ../../SECURITY.md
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
  name: Quality gates and workflows
  entity_type: reference-document
description: Reference for this repository's workflows, their triggers, jobs, gates, attestation predicates, and signers.
diataxis_type: reference
---

# Quality gates and workflows

The workflows in `.github/workflows/`, as they are in this repository.
Predicate types, job names, and signing identities are normative.

---

## `ci.yml`: continuous integration

Trigger: push and pull request to `main`; `workflow_dispatch`.

| Job | What it does |
|---|---|
| `pin-check` | Calls `pin-check.yml`; fails if any `uses:` names an action by tag or branch instead of a full commit SHA |
| `validate-workflows` | Calls `reusable-actionlint.yml`; validates the workflow files |
| `plugin` | Installs dependencies, then runs `lint`, `typecheck`, `test`, `build`, `check:mobile`, and `check:docs` |
| `parity` | Builds mif-rs as WebAssembly from a pinned commit and compares it with the plugin's engine over every fixture |

---

## `quality-gates.yml`: merge-time gates

Trigger: push and pull request to `main`; weekly schedule (`37 6 * * 1`);
`workflow_dispatch`.

Each job calls the matching reusable workflow in the organization's `.github`
repository, pinned by commit SHA, and reports SARIF to GitHub code scanning.

| Job | Reusable workflow | Gate |
|---|---|---|
| `sast` | `reusable-sast-codeql.yml` | CodeQL, languages `actions` and `javascript-typescript` |
| `sca` | `reusable-sca-osv.yml` | OSV-Scanner over `package-lock.json`, `tools/lint/package-lock.json`, and `site/package-lock.json`; fails at severity `high` |
| `posture` | `reusable-scorecard.yml` | OpenSSF Scorecard; push and schedule only |
| `trivy` | `reusable-trivy.yml` | Trivy IaC and license scan |

Every gate job carries the guard `if: !github.event.repository.private`,
because code scanning needs GitHub Advanced Security on a private repository.
The repository is public, so the guard is true and the gates run.

---

## `style-gate.yml`: the organization's style check

Trigger: pull request.

| Job | What it does |
|---|---|
| `style-gate` | Calls `reusable-style-gate.yml` in the organization's `.github` repository, pinned by commit SHA. It checks the copy of `mif-brand.css` against its lock file, hard-coded hex colors in site source, banned words, where decision records are and how they are named, the docs folder names, and the required root files |

The rules are in the organization's
[style guide](https://github.com/modeled-information-format/.github/blob/main/STYLE-GUIDE.md).

---

## `deploy.yml`: the documentation site

Trigger: push and pull request to `main`; `workflow_dispatch`.

| Job | What it does |
|---|---|
| `build` | Installs the dependencies of `site/` with Node 24, builds the site from the pages in `docs/`, and checks every internal link of the built pages (`npm run check-links`). On a push to `main` it also uploads the built site as the Pages artifact |
| `deploy` | Publishes the artifact to GitHub Pages at `/obsidian-plugin`; on `main` only, never on a pull request |

---

## `release.yml`: attested release

Trigger: a tag that is a bare version (`1.2.3` or `1.2.3-beta.1`, no `v`), as
Obsidian requires; `workflow_dispatch` for a dry run that builds, tests, and
scans but signs and publishes nothing, on any ref. To repeat a release that failed,
re-run the run that the tag started: `gh run rerun <run-id> --failed`. GitHub allows
that for 30 days, and it runs the same commit again. After that, or if the fault is in
the tagged code or its workflow, correct it and release a new version.

Do not start this workflow by hand on the tag 0.9.0 or an older one. GitHub uses the
workflow file of the ref that you choose, and the file in those tags still signs and
publishes.

| Job | Needs | What it produces |
|---|---|---|
| `meta` | | Version; refuses a tag that disagrees with `manifest.json` or `versions.json` |
| `test` | | `lint`, `typecheck`, and `test` |
| `build` | `meta`, `test` | `main.js`, `mcp.cjs`, `manifest.json`, `styles.css`, each with SLSA build provenance; the provenance only when a tag is pushed |
| `source` | `meta` | A source snapshot tarball with SLSA build provenance; the subject of the gate verdicts. The provenance only when a tag is pushed |
| `sbom` | `meta`, `build` | A CycloneDX SBOM, attested on each of the four plugin files; the attestation only when a tag is pushed |
| `gate-sast`, `gate-sca`, `gate-trivy` | `meta` | CodeQL and Trivy scans as in `quality-gates.yml`, and OSV-Scanner over `package-lock.json` only, where `quality-gates.yml` also scans `tools/lint/package-lock.json` and `site/package-lock.json` |
| `attest-sast`, `attest-sca`, `attest-iac-license` | `meta`, `source`, the gate | A verdict attestation on the source snapshot, signed by the organization's `reusable-attest-scan.yml`; only when a tag is pushed |
| `vex` | `meta`, `source` | An OpenVEX disposition on the source snapshot, signed by `reusable-vex.yml`; only when a tag is pushed |
| `verify` | all of the above | Expects six artifacts (the four plugin files, the SBOM, and the source snapshot) and fails closed unless every attestation below verifies; only when a tag is pushed |
| `release` | `meta`, `verify` | The GitHub Release with the four plugin files, the SBOM, the source snapshot, and a checksums file; only when a tag is pushed |

The release gates also report to code scanning. They have no guard on the
repository's visibility, so a tagged release would fail in a private
repository without Advanced Security. The repository is public.

### Attestations

| Subject | Predicate | Signer |
|---|---|---|
| `main.js`, `mcp.cjs`, `manifest.json`, `styles.css` | `https://slsa.dev/provenance/v1` | This repository's `release.yml` |
| `main.js`, `mcp.cjs`, `manifest.json`, `styles.css` | `https://cyclonedx.org/bom` | This repository's `release.yml` |
| Source snapshot | `https://slsa.dev/provenance/v1` | This repository's `release.yml` |
| Source snapshot | `https://modeled-information-format.github.io/attestations/sast/v1` | `reusable-attest-scan.yml` |
| Source snapshot | `https://modeled-information-format.github.io/attestations/sca/v1` | `reusable-attest-scan.yml` |
| Source snapshot | `https://modeled-information-format.github.io/attestations/iac-license/v1` | `reusable-attest-scan.yml` |
| Source snapshot | `https://openvex.dev/ns/v0.2.0` | `reusable-vex.yml` |

[SECURITY.md](../../SECURITY.md) has the commands to verify a release.

## Relationships

- relates-to [Security Policy](../../SECURITY.md)
