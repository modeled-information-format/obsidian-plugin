---
id: 09898588-c76b-5647-9f0e-67095786bb63
type: procedural
created: 2026-01-01T00:00:00Z
title: 'Do the brakes hold?'
ontology:
  id: workshop-flow
  version: 0.1.0
entity:
  name: 'Do the brakes hold?'
  entity_type: crossing
  entity_id: brakes-hold
  crossing_kind: one way
  ways:
  - name: Hold
    when: The bicycle stops within 3 m
    leads_to: handed-over
  - name: Slip
    when: It takes 3 m or more
    leads_to: brake-pads
relationships:
- type: goes-to
  target: urn:mif:b4a6e1e6-148b-5c4b-a724-8d87c1216273
- type: goes-to
  target: urn:mif:751d5d69-038f-5c7e-b759-fc84f74397ae
---

# Do the brakes hold?

An invented record.

## Relationships

- goes-to [handed-over](urn:mif:b4a6e1e6-148b-5c4b-a724-8d87c1216273)
- goes-to [brake-pads](urn:mif:751d5d69-038f-5c7e-b759-fc84f74397ae)
