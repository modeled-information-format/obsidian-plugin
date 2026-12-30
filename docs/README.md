---
id: 7293619c-c184-5265-af9f-043fd575672f
type: semantic
created: 2026-10-08T15:18:08Z
modified: 2026-12-30T10:46:43Z
namespace: _semantic/reference
title: Documentation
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
  trustLevel: moderate_confidence
  agent: claude-code
  sourceRef: Written by an AI agent from the plugin source; command, setting, and diagnostic names are checked against the source by scripts/check-docs.mjs
relationships:
- type: relates-to
  target: tutorials/getting-started.md
- type: relates-to
  target: tutorials/agent-memory.md
- type: relates-to
  target: how-to/fix-problems.md
- type: relates-to
  target: how-to/relationships.md
- type: relates-to
  target: how-to/ontologies-and-entities.md
- type: relates-to
  target: how-to/process-diagram.md
- type: relates-to
  target: how-to/freshness.md
- type: relates-to
  target: how-to/citations-and-compression.md
- type: relates-to
  target: how-to/export-and-query.md
- type: relates-to
  target: how-to/semantic-search.md
- type: relates-to
  target: how-to/measure-retrieval.md
- type: relates-to
  target: how-to/mcp-server.md
- type: relates-to
  target: how-to/agent-skill.md
- type: relates-to
  target: how-to/migrate-from-0-1.md
- type: relates-to
  target: how-to/instantiate-with-copier.md
- type: relates-to
  target: reference/commands.md
- type: relates-to
  target: reference/settings.md
- type: relates-to
  target: reference/diagnostics.md
- type: relates-to
  target: reference/api.md
- type: relates-to
  target: reference/mcp.md
- type: relates-to
  target: reference/gates.md
- type: relates-to
  target: reference/files.md
- type: relates-to
  target: reference/content-hash.md
- type: relates-to
  target: reference/evaluation.md
- type: relates-to
  target: explanation/how-the-plugin-reads-mif.md
- type: relates-to
  target: explanation/vault-as-agent-memory.md
- type: relates-to
  target: explanation/attested-pipeline.md
- type: relates-to
  target: adr/ADR-001-engine-implementation.md
- type: relates-to
  target: adr/ADR-002-mcp-server.md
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
  name: Documentation
  entity_type: reference-document
description: Index of the MIF for Obsidian documentation, organised by Diátaxis type, plus the project's own records.
diataxis_type: reference
---

# MIF for Obsidian — documentation

These pages are the canonical documentation; the project site publishes
them as they are.

## Tutorials

- [Getting started](tutorials/getting-started.md) — first concept,
  relationships, Level 3, JSON-LD
- [Your first session with an agent and your vault](tutorials/agent-memory.md) —
  connect Claude Code, ask, capture, review

## How-to guides

- [Fix what the diagnostics report](how-to/fix-problems.md)
- [Work with relationships](how-to/relationships.md)
- [Use ontologies, namespaces, and entities](how-to/ontologies-and-entities.md)
- [Draw a process from its records](how-to/process-diagram.md)
- [Track freshness and validity](how-to/freshness.md)
- [Cite sources and compress long concepts](how-to/citations-and-compression.md)
- [Export JSON-LD and query MIF data](how-to/export-and-query.md)
- [Search concepts by meaning with mif-cli](how-to/semantic-search.md)
- [Measure a retrieval change](how-to/measure-retrieval.md)
- [Give an AI agent your vault as memory over MCP](how-to/mcp-server.md)
- [Install the vault memory skill for Claude Code and run its test cases](how-to/agent-skill.md)
- [Migrate MIF 0.1 notes](how-to/migrate-from-0-1.md)
- [Instantiate or update the release pipeline with Copier](how-to/instantiate-with-copier.md) (maintainers)

## Reference

- [Commands](reference/commands.md)
- [Settings](reference/settings.md)
- [Diagnostic codes](reference/diagnostics.md)
- [Plugin API](reference/api.md)
- [MCP server](reference/mcp.md)
- [Files the plugin writes](reference/files.md)
- [Content hash and index digest](reference/content-hash.md)
- [Retrieval evaluation](reference/evaluation.md)
- [Quality gates and workflows](reference/gates.md) (maintainers)

## Explanation

- [How the plugin reads MIF](explanation/how-the-plugin-reads-mif.md)
- [A vault as an agent's memory](explanation/vault-as-agent-memory.md)
- [The attested release pipeline](explanation/attested-pipeline.md) (maintainers)

## Decisions

- [ADR-001: engine implementation](adr/ADR-001-engine-implementation.md)
- [ADR-002: an MCP server in the plugin](adr/ADR-002-mcp-server.md)

## Relationships

- relates-to [Getting started with MIF in Obsidian](tutorials/getting-started.md)
- relates-to [Your first session with an agent and your vault](tutorials/agent-memory.md)
- relates-to [Fix what the diagnostics report](how-to/fix-problems.md)
- relates-to [Work with relationships](how-to/relationships.md)
- relates-to [Use ontologies, namespaces, and entities](how-to/ontologies-and-entities.md)
- relates-to [Draw a process from its records](how-to/process-diagram.md)
- relates-to [Track freshness and validity](how-to/freshness.md)
- relates-to [Cite sources and compress long concepts](how-to/citations-and-compression.md)
- relates-to [Export JSON-LD and query MIF data](how-to/export-and-query.md)
- relates-to [Search concepts by meaning with mif-cli](how-to/semantic-search.md)
- relates-to [Measure a retrieval change](how-to/measure-retrieval.md)
- relates-to [Give an AI agent your vault as memory over MCP](how-to/mcp-server.md)
- relates-to [Install the vault memory skill for Claude Code and run its test cases](how-to/agent-skill.md)
- relates-to [Migrate MIF 0.1 notes](how-to/migrate-from-0-1.md)
- relates-to [Instantiate this template with Copier](how-to/instantiate-with-copier.md)
- relates-to [Commands](reference/commands.md)
- relates-to [Settings](reference/settings.md)
- relates-to [Diagnostic codes](reference/diagnostics.md)
- relates-to [Plugin API](reference/api.md)
- relates-to [MCP server](reference/mcp.md)
- relates-to [Quality gates and workflows](reference/gates.md)
- relates-to [Files the plugin writes](reference/files.md)
- relates-to [Content hash and index digest](reference/content-hash.md)
- relates-to [Retrieval evaluation](reference/evaluation.md)
- relates-to [How the plugin reads MIF](explanation/how-the-plugin-reads-mif.md)
- relates-to [A vault as an agent's memory](explanation/vault-as-agent-memory.md)
- relates-to [The attested pipeline model](explanation/attested-pipeline.md)
- relates-to [ADR-001: MIF engine implementation for the Obsidian plugin](adr/ADR-001-engine-implementation.md)
- relates-to [ADR-002: An MCP server in the plugin](adr/ADR-002-mcp-server.md)
