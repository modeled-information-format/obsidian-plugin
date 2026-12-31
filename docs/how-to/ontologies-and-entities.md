---
id: 2a3e788e-9e4f-5a93-bae8-c945c14e2c33
type: procedural
created: 2026-10-08T15:18:08Z
modified: 2026-12-31T06:45:34Z
namespace: procedural/learning
title: Use ontologies, namespaces, and entities
tags:
- how-to
- mif-obsidian-plugin
temporal:
  "@type": TemporalMetadata
  validFrom: 2026-10-08T15:18:08Z
  recordedAt: 2026-10-08T15:18:08Z
  ttl: P1Y
ontology:
  "@type": OntologyReference
  id: mif-docs
  version: 1.0.0
  uri: https://mif-spec.dev/ontologies/mif-docs
entity:
  name: Use ontologies, namespaces, and entities
  entity_type: how-to-guide
description: Declare an ontology, get namespace and entity-type hints, and keep entity references resolvable.
diataxis_type: how-to
---

# Use ontologies, namespaces, and entities

A concept that names an ontology is checked against it. The checks never
change a concept's level.

## Load ontologies

- Put ontology files in the bundle's `.mif/ontologies/`; they always work
  offline and take precedence.
- With **Download ontologies from mif-spec.dev** on (the default), an
  ontology a concept declares is downloaded with the ontologies it extends,
  checked against the catalog's sha256, and cached. **MIF: Download all
  ontologies from the spec catalog** fetches everything at once.

## Load only the ontologies the vault uses

By default a bundle works with every ontology in this device's cache. After
**Download all ontologies**, that is the whole catalog: entity types from
ontologies the vault never uses are offered in the new-concept dialog and the
action box, and an MCP client is told about all of them.

1. In **Settings → MIF → Ontologies**, set **Ontologies to load** to **Only
   those the vault uses**. The bundle then loads its own `.mif/ontologies/`
   files, the ontologies its concepts declare, the default ontology, and
   everything those extend. The setting's description lists what each bundle
   has loaded now and how many cached ontologies were left out.
2. Open the bundle report (**MIF: Open bundle report**) and read the
   **Ontologies** line of each bundle: every ontology loaded, its version,
   whether it is a bundle file or from the cache, and why it is loaded.
3. To make every device load the same set, put the choice in the bundle's
   `.mif/config.yaml` and reload:

   ```yaml
   obsidian_mif:
     retrieval:
       ontologyScope: vault
   ```

An ontology a concept declares is never left out. Declaring a new one in a
note loads it at once, if it is a bundle file or cached; with **Download
ontologies** on, one that is neither is downloaded as before.

## Declare and check

Set `ontology.id` in a concept (Properties panel → **Ontology**). The **MIF
ontology** panel (**MIF: Open ontology panel**) then shows the `extends`
chain, the namespaces it declares, entity types, and suggestions from the
ontology's discovery patterns, if that ontology has `discovery.enabled: true`.

The diagnostics then hold the concept to the chain:

- **Attributes:** the value of each attribute in `entity` must fit the JSON
  Schema that the entity type or one of its traits gives it. An attribute
  that is required must be there, and one that nothing defines is a warning.
- **Relationships:** the type must be declared, and its `from` and `to` must
  allow the entity types at both ends.
- **The rest:** the ontology, its version, the namespace, and the entity type.

[Diagnostic codes](../reference/diagnostics.md#the-ontology-a-concept-names)
lists each of them. Conflicts between ontologies, and an entity that several
files describe, are in the bundle report (**MIF: Open bundle report**).

To use the traits of another ontology, name that ontology in `extends`. A
trait of an ontology that is only loaded does not count.

Write a namespace without an underscore before its base type:
`semantic/decisions`. The plugin proposes this form, whichever way the
ontology spells it. The older spelling `_semantic/decisions` is the same
namespace: a note that has it is checked the same way and gets no warning.
The visibility prefixes `_public`, `_shared`, `_local` and `_system` keep
their underscore.

**Default ontology** (settings) supplies namespace hints for concepts that
declare none.

To keep errors out of the vault, turn on **Settings → MIF → Strict mode**. The
plugin then does not save a record that has errors:
[Strict mode](../reference/settings.md#strict-mode) says what it covers. The
**New concept** dialog has a field for each attribute that the entity type
requires. If a trait requires a field that the dialog does not have, create the
concept without its entity type, add what is missing, and set the entity type
last.

## Link to another bundle

A relationship can lead to a concept of another bundle. Name that bundle in
`.mif/config.yaml`, and run **MIF: Reload bundle configuration**:

```yaml
linked_bundles:
  - name: harbors
    location: ../harbors
```

`name` is in lowercase with hyphens. `location` is a folder, relative to the
bundle or absolute. The plugin reads the concepts there and never writes to
them. It does not look in folders whose name starts with a dot, such as `.trash`.
A folder inside the vault is followed as its notes change.

A folder outside the vault is read on desktop only, and only if you allow it: add
the folder, or one that holds it, to **Settings → MIF → Linked folders outside the
vault**. It is read again when you reload the bundle configuration.

The bundle report names a linked bundle that cannot be read.

Write the target as the concept's `urn:mif:<id>` if you expect files in the
other bundle to move: the plugin corrects paths only when it is the note with
the relationship that moves.

## See how the bundle uses its ontology

The ontology views show the ontology chain as the bundle's concepts use it.
Open them from the action box's **Ontology** tab, or with the commands
**MIF: Open ontology health**, **atlas**, **lens**, and **diagrams**. Each
opens as a modal; the **in a tab** commands, or **Open in a tab** in the
modal, keep it open beside your notes. A view in a tab does not redraw on its
own. **Refresh** reads the bundle's `.mif` folder again (its ontologies,
entities, and configuration, which Obsidian reports no changes to) and draws
from the notes' latest state. The bar ends with when the view was built or
refreshed and how long that took.

- **Health board:** how many entity and relationship types are in use, how
  many links are untyped `relates-to`, and a matrix of which types link to
  which. A cell outlined in the alert color is a link the ontology does not
  declare; the list below it names the files, and clicking one opens it.
  Two tiles split the `relates-to` links that the ontology offers a typed
  relationship for. The first counts those whose own document states the
  type: the type's name opens a clause, or follows the document as its
  subject, and the link is its object, as in
  `Flows to [Billing](billing.md)` or `This rule binds [Billing](billing.md)`. These are safe to type, and the list
  **Relates-to links a document states as typed** shows each with its
  sentence. The second counts those where a type is on offer and no document
  states it; a person must judge each of these, because a type that exists
  for a pair of entity types is not a statement about the two documents.
- **Atlas:** every ontology in the `extends` chain, most derived first, with
  a tile per entity type shaded by how many files use it. A dashed tile is
  declared and unused; a marked one is defined in two ontologies. Click a
  tile for its card: attributes and how often files fill them, and its
  relationships with their use.
- **Lens:** one type and its neighbors, drawn from what is declared and what
  is in use, with feedback such as declared neighbors never used. In a tab,
  **Follow the active note** recenters it as you move between notes.
- **Diagrams:** Mermaid diagrams of the chain, colored by ontology.

What the views count:

- The chain is that of the ontology whose chain covers the most concepts in
  the bundle; **Default ontology** is used when none is loaded.
- A concept counts toward its `entity.entity_type`. A link's target type is
  the target concept's entity type, the type folder of an entity file, or
  the type in an `urn:mif:entity:<type>:` reference. A relationship whose
  `from` or `to` list is empty or `*` admits any type, and a subtype is
  admitted wherever its `subtype_of` parent is.
- **Note folders for the ontology views** (settings) counts concepts there
  as notes and every other concept as a document.
- An ontology in `.mif/ontologies/` that is not a verbatim copy of the
  catalog's is one the bundle may extend: a link it would need to declare is
  a gap to propose, and on desktop the growth chart follows its git history.
- When the bundle keeps `.mif/ontology-ledger.json`, the board counts its
  accepted, reverted, and open additions, and leaves settled gaps out.

## Entities

- **Add a reference:** **MIF: Add entity reference** picks an entity of the
  bundle or creates one (`.mif/entities/<type>/<slug>.yaml`). In strict mode, a
  file that would not describe that entity is not saved.
- **Missing entity file:** the `entity-unresolved` diagnostic has a **Create
  the entity file** fix; it also covers entity authors of citations.
- **See them all:** **MIF: Open entities panel** lists every entity and the
  notes that reference it. Below them, **Typed concepts** lists the concepts
  that declare an entity type of their own (`entity.entity_type`), grouped by
  it; click a type to open its list. A concept's own entity type is not an
  entity reference, so a bundle can have many typed concepts and no entities.
  The filter covers both.
