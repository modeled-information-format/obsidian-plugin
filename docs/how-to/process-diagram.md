---
id: 48127da4-d547-4cb6-b1b2-faa48a9f75d3
type: procedural
created: 2026-12-30T10:46:43Z
modified: 2026-12-30T15:27:37Z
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
- The process record has a relationship to each of its elements.
- An element that another one follows has a relationship to that next element.
- An exception has relationships to the elements it concerns, such as the one
  where it leaves the normal path.
- A step that another process describes has a relationship to the record of that
  process.
- A decision lists its branches in its `entity`, if it has any. Each branch
  gives the `entity.entity_id` of the element it leads to, and the decision
  has a relationship to that same element.

This invented decision fits the example configuration below. The records of
the two elements it leads to have the `entity_id` `both-sides` and
`refused`:

```yaml
entity:
  name: Is the frame sound?
  entity_type: crossing
  entity_id: frame-sound
  ways:
  - name: Sound
    when: No crack is visible
    leads_to: both-sides
  - name: Cracked
    leads_to: refused
    otherwise: true
relationships:
- type: goes-to
  target: both-sides.md
- type: goes-to
  target: refused.md
```

## Name the types of your ontology

An ontology chooses its own names, so the bundle says which ones it uses.

1. Open `<bundle>/.mif/config.yaml` in an editor. Create the file if it is
   not there.
2. Add the section `process_diagram` under `obsidian_mif`, with the names
   from your ontology. If the file already has `obsidian_mif`, do not repeat
   that key: the file cannot be read when a key is there twice. This example is for an invented ontology of a bicycle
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
2. Run **MIF: Open process diagram**. To keep the diagram open while you work,
   run **MIF: Open process diagram in a tab** instead.

If the note belongs to several processes, the first one by file path opens. If
it belongs to none, the first process of the bundle by file path opens. Choose
another one from the list in the bar.

## Read the diagram

The frame is the process. **What the forms mean**, below the diagram, explains
each form that the diagram uses. A branch of a decision shows its label and its
condition, and the word "otherwise" if it is the default.

The lists below the diagram name the processes that describe a step, and the
relationships that are not drawn, such as one to a role or a tool. Select the
name of a record in the bundle to open it.

## Correct what does not fit together

The plugin draws no guess. It names the gaps that it finds under **What does
not fit together**. If this heading is not there, it found none. Examples are:

- a relationship to a record that is not in the bundle
- a branch that no relationship follows
- a relationship from a decision that none of its branches takes
- an element whose type the configuration does not name
- a record that leads to an element, but that the process does not contain

A decision that lists no branches is not named, because a decision that joins
branches has none.

First decide whether the records or the configuration is wrong. If the list names
many branches, or many elements of one type, compare the names in the
configuration with those in your records:

- If they differ, correct the side that has the mistake.
- If they agree, the records are wrong. For example, the elements have no
  `entity_id`, or the process contains another process as an element.

To correct records:

1. Select **Open in a tab**, if the diagram is not in a tab yet.
2. Search the vault for each name in the list, and correct that record. The
   name is the record's `entity.name`, or its `title` if it has none. The names
   in this list are not links.
3. Return to the diagram and select **Refresh**. A diagram does not change by
   itself.

Two processes may share an element. A relationship between two elements of the
other process is not named here, and neither is a branch that follows it. If one
leads from a shared element to an element that only the other process contains,
look under **Relationships that lead out of the process**: the list shows it, with
the branch in brackets. This can also be an element that you forgot to contain in
this process.

If conditions, the word "otherwise", details below a name, dotted arrows, or
boxes with double sides are missing, compare the names in the configuration with
those in your records. Below the diagram, **Names in the configuration that no
record has** lists some of the names that find nothing:
[Names for the process diagram](../reference/settings.md#names-for-the-process-diagram)
says which.

## Use the diagram elsewhere

Select **Copy as Markdown** to copy the diagram, as a Mermaid code block, and
what the lists say about the records. The same records and configuration always
give the same text, so you can compare two versions of it.

## Relationships

- relates-to [Settings](../reference/settings.md)
- relates-to [Commands](../reference/commands.md)
- relates-to [Work with relationships](relationships.md)
