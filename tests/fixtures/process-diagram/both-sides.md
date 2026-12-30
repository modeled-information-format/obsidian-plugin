---
id: 841c0374-8baa-58bf-bf4a-498aec8b6291
type: procedural
created: 2026-01-01T00:00:00Z
title: 'Repair both'
ontology:
  id: workshop-flow
  version: 0.1.0
entity:
  name: 'Repair both'
  entity_type: crossing
  entity_id: both-sides
  crossing_kind: all ways
  ways:
  - name: Brakes
    leads_to: brake-pads
  - name: Lights
    leads_to: lights
relationships:
- type: goes-to
  target: urn:mif:751d5d69-038f-5c7e-b759-fc84f74397ae
- type: goes-to
  target: urn:mif:9f0aee2f-43f7-55ad-a966-a78bd745dc25
---

# Repair both

An invented record.

## Relationships

- goes-to [brake-pads](urn:mif:751d5d69-038f-5c7e-b759-fc84f74397ae)
- goes-to [lights](urn:mif:9f0aee2f-43f7-55ad-a966-a78bd745dc25)
