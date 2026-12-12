// The relationship types of a vault put into words for a tool description.
// The ontologies here are invented.

import { describe, expect, it } from "vitest";
import { oneLineMeaning, orderRelationshipTypes, parseOntology, RELATIONSHIP_MEANING_MAX, relationshipTypesOf, relationshipTypesText, relationshipTypeText, type Corpus, type RelationshipTypeInfo } from "../src/engine";

const def = (id: string, relationships: string) => {
  const parsed = parseOntology(`ontology:\n  id: ${id}\n  version: 1.0.0\nrelationships:\n${relationships}`, `test/${id}`);
  if (!parsed.def) throw new Error(parsed.errors.join("; "));
  return parsed.def;
};
const corpus = (...defs: Array<ReturnType<typeof def>>): Corpus => new Map(defs.map((d) => [d.id, d]));

describe("relationship types in words", () => {
  const widgets = def("widgets", "  fits-on:\n    description: The widget is mounted on the part. It turns with it.\n    from: [widget]\n    to: [part, axle, shaft, rod]\n  uses:\n    description: The widget uses the tool\n");
  const gadgets = def("gadgets", "  fits-on:\n    description: A gadget version of fitting\n  powers:\n    description: The cell powers the gadget\n    from: [cell]\n    to: [gadget]\n");

  it("takes each type from the ontologies, with the core types none of them describes after", () => {
    const types = relationshipTypesOf([corpus(widgets, gadgets)]);
    const byType = new Map(types.map((t) => [t.type, t]));
    // Declared by two ontologies: the first by id that describes it.
    expect(byType.get("fits-on")).toEqual({ type: "fits-on", description: "A gadget version of fitting", from: [], to: [], source: "gadgets" });
    expect(byType.get("powers")).toMatchObject({ from: ["cell"], to: ["gadget"], source: "gadgets" });
    // An ontology's description of a core type replaces the core one.
    expect(byType.get("uses")).toMatchObject({ description: "The widget uses the tool", source: "widgets" });
    expect(byType.get("supersedes")).toMatchObject({ source: "core", from: [], to: [] });
    expect(types.filter((t) => t.source === "core")).toHaveLength(8);
    // The same ontology loaded by two bundles counts once; a bundle's own type is kept unless an ontology has it.
    const own: RelationshipTypeInfo = { type: "house-rule", description: "A rule of this vault", from: [], to: [], source: "bundle configuration" };
    expect(relationshipTypesOf([corpus(widgets), corpus(widgets)], [own, { ...own, type: "fits-on" }]).map((t) => t.type).filter((t) => ["fits-on", "house-rule"].includes(t))).toEqual(["fits-on", "house-rule"]);
  });

  it("writes a type with the entity types it joins and the first sentence of its meaning", () => {
    const [fits] = relationshipTypesOf([corpus(widgets)]);
    expect(relationshipTypeText(fits!)).toBe("fits-on (widget → part or axle or shaft or 1 more): The widget is mounted on the part");
    expect(relationshipTypeText({ type: "uses", from: [], to: [], source: "core" })).toBe("uses");
    expect(relationshipTypeText({ type: "made-by", description: "Who made it.", from: [], to: ["maker"], source: "x" })).toBe("made-by (any → maker): Who made it");
    expect(oneLineMeaning("First line\n  continues here. Second sentence.")).toBe("First line continues here");
    expect(oneLineMeaning("x".repeat(300))).toHaveLength(RELATIONSHIP_MEANING_MAX);
    expect(oneLineMeaning(undefined)).toBe("");
  });

  it("puts the types in use first, each group by name, whatever order they came in", () => {
    const types = relationshipTypesOf([corpus(widgets, gadgets)]);
    const ordered = orderRelationshipTypes(types, ["supersedes", "fits-on", "not-declared"]).map((t) => t.type);
    expect(ordered.slice(0, 3)).toEqual(["fits-on", "supersedes", "conflicts-with"]);
    expect(orderRelationshipTypes([...types].reverse(), ["supersedes", "fits-on"]).map((t) => t.type)).toEqual(ordered);
  });

  it("fits the list to a length and counts what it left out; with no ontology it says the core types apply", () => {
    const types = orderRelationshipTypes(relationshipTypesOf([corpus(widgets, gadgets)]));
    const whole = relationshipTypesText(types);
    expect(whole.startsWith("Relationship types this vault's loaded ontologies and configuration declare, with the MIF core types: ")).toBe(true);
    expect(whole.endsWith(".")).toBe(true);
    expect(whole).not.toContain(" more.");
    for (const max of [400, 250, 160]) {
      const cut = relationshipTypesText(types, max);
      expect(cut.length).toBeLessThanOrEqual(max);
      const left = Number(/; and (\d+) more\.$/.exec(cut)![1]);
      expect(cut.split("; ").length - 1 + left).toBe(types.length);
    }
    expect(relationshipTypesText(types, 50)).toBe("Relationship types this vault's loaded ontologies and configuration declare, with the MIF core types: 11 more (none fits here).");
    const core = relationshipTypesText(orderRelationshipTypes(relationshipTypesOf([])));
    expect(core.startsWith("No loaded ontology declares relationship types, so the MIF core types apply: conflicts-with: ")).toBe(true);
    expect(core).toContain("supersedes: Replaces older memory");
  });
});
