---
id: 48127da4-d547-4cb6-b1b2-faa48a9f75d3
type: procedural
created: 2026-12-30T10:46:43Z
modified: 2026-12-30T10:46:43Z
namespace: _procedural/learning
title: Draw a process from its records
tags:
- how-to
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-12-30T10:46:43Z
  recordedAt: 2026-12-30T10:46:43Z
  ttl: P1Y
relationships:
- type: relates-to
  target: ../reference/settings.md
- type: relates-to
  target: ../reference/commands.md
- type: relates-to
  target: relationships.md
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: Draw a process from its records
  entity_type: how-to-guide
description: Name the types that record a process in your bundle, open its diagram, and find records that do not fit together.
diataxis_type: how-to
---

# Draw a process from its records

If a bundle records a process as concepts, one for the process and one for
each step, decision, event, and exception, the plugin can draw it. The
diagram shows what the records state and nothing else. Opening it changes no
note.

## Before you start

- Each record has an `entity.entity_type`.
- The process record has a relationship to each of its elements, and each
  element has one to the element that comes next.

## Name the types of your ontology

An ontology chooses its own names, so the bundle says which ones it uses.

1. Open `<bundle>/.mif/config.yaml` in an editor. Create the file if it is
   not there.
2. Add the section `process_diagram` under `obsidian_mif`, with the names
   from your ontology. This example is for an invented ontology of a bicycle
   workshop:

   ```yaml
   obsidian_mif:
     process_diagram:
       processes: [workflow]
       steps: [work-step]
       decisions: [crossing]
       events: [signal]
       exceptions: [detour]
       contains: [holds-part]
       order: [goes-to]
       exception_links: [leaves-from, returns-to]
       described_by: [explained-in]
       branches:
         attribute: ways
         label: name
         condition: when
         target: leads_to
         default: otherwise
       details: [crossing_kind, moment]
   ```

3. Run **MIF: Reload bundle configuration**.

[Names for the process diagram](../reference/settings.md#names-for-the-process-diagram)
says what each key means and which ones you need.

## Open the diagram

1. Open the process record, or the record of any of its elements.
2. Run **MIF: Open process diagram**. To keep the diagram beside your notes,
   run **MIF: Open process diagram in a tab** instead.

If the note belongs to no process, the first process of the bundle opens.
If the bundle has several, choose another one from the list in the bar.

## Read the diagram

The frame is the process. **What the forms mean**, below the diagram, explains
each form that the diagram uses. A branch of a decision shows its label and its
condition, and the word "otherwise" if it is the default.

The lists below the diagram hold what is not drawn: a process that describes a
step, and relationships to records outside the process, such as a role or a
tool. Select a name to open its record.

## Correct what does not fit together

The plugin draws no guess. It names each gap under **What does not fit
together**, for example:

- a relationship to a record that is not in the bundle
- a branch that no relationship follows, or a relationship from a decision
  that no branch takes
- an element whose type the configuration does not name
- a record that leads to an element, but that the process does not contain

Correct the records, then select **Refresh**.

## Use the diagram elsewhere

Select **Copy as Markdown** to copy the diagram, as a Mermaid code block, and
the lists below it. The same records always give the same text, so you can
compare two versions of it.

## Relationships

- relates-to [Settings](../reference/settings.md)
- relates-to [Commands](../reference/commands.md)
- relates-to [Work with relationships](relationships.md)
