---
id: 4223bf90-7a6d-5856-b2ba-cbdfd21cd5b6
type: procedural
created: 2026-01-01T00:00:00Z
title: 'Is the frame sound?'
ontology:
  id: workshop-flow
  version: 0.1.0
entity:
  name: 'Is the frame sound?'
  entity_type: crossing
  entity_id: frame-sound
  crossing_kind: one way
  ways:
  - name: Sound
    when: No crack is visible, and the frame is less than 5 mm out of line
    leads_to: both-sides
  - name: Cracked
    leads_to: refused
    otherwise: true
relationships:
- type: goes-to
  target: urn:mif:c1deab76-b27a-5ab4-b33b-3c8bf3391fcc
- type: goes-to
  target: urn:mif:841c0374-8baa-58bf-bf4a-498aec8b6291
---

# Is the frame sound?

An invented record.

## Relationships

- goes-to [refused](urn:mif:c1deab76-b27a-5ab4-b33b-3c8bf3391fcc)
- goes-to [both-sides](urn:mif:841c0374-8baa-58bf-bf4a-498aec8b6291)
