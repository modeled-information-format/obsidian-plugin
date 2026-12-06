import { describe, expect, it } from "vitest";

import {
  conceptsBase, conditionExpression, digest, distinctValues, fieldExpression, isNestedValue, loadYaml, matchConditions, modelFromValue,
  nestedFields, nestedValues, NESTED_KEYS, operatorsFor, searchBase, TOP_FIELDS, type NestedField,
} from "../src/engine";

const note = {
  id: "c168d222-7a5a-5c49-89f5-915814804e6e",
  type: "semantic",
  created: "2026-10-27T14:48:29Z",
  tags: ["kind/pattern"],
  temporal: { "@type": "TemporalMetadata", validFrom: "2026-10-27T14:48:29Z", ttl: "P1Y", decay: { model: "step" } },
  provenance: { "@type": "Provenance", sourceType: "user_explicit", trustLevel: "user_stated", wasAttributedTo: { "@id": "https://example.org/about/", "@type": "prov:Agent" } },
  citations: [
    { "@type": "Citation", citationType: "article", title: "Dynamic Workflow Design Patterns", url: "https://example.org/a" },
    { "@type": "Citation", citationType: "book", title: "Second" },
  ],
  entity: { name: "Pattern 16: Test Gate", entity_type: "workflow-pattern", family: "verification", number: 16, also_known_as: ["Executable Check"], assessments: { "q-p16": ["a"] } },
  relationships: [{ type: "part-of-hub", target: "Family-V-Verification.md" }, { type: "related-pattern", target: "P12.md" }],
};
const other = { ...note, entity: { name: "Pattern 8", entity_type: "workflow-pattern", family: "behavioral", number: 8, assessments: { "q-p08": ["b"] } }, provenance: { sourceType: "inferred", trustLevel: "unverified", wasAttributedTo: { "@id": "https://example.org/x" } }, citations: undefined };

const field = (fields: NestedField[], id: string) => {
  const f = fields.find((x) => x.id === id);
  if (!f) throw new Error(`no field ${id}`);
  return f;
};

describe("nested fields", () => {
  const fields = nestedFields();

  it("names the schema's nested values and leaves top-level scalars alone", () => {
    const ids = fields.map((f) => f.id);
    expect(ids).toEqual(expect.arrayContaining(["temporal_valid_from", "temporal_ttl", "temporal_decay_model", "provenance_trust_level", "entity_entity_type", "citations_count", "citations_title", "relationships_type", "relationships_count"]));
    expect(ids).not.toContain("title");
    expect(new Set(ids).size).toBe(ids.length);
    expect(fields.every((f) => f.label && (f.count || f.path.length > 1))).toBe(true);
  });

  it("covers every nested top-level key of the schema", () => {
    expect(NESTED_KEYS).toEqual(expect.arrayContaining(["temporal", "provenance", "entity", "citations", "relationships", "ontology"]));
    expect(NESTED_KEYS).not.toContain("title");
  });

  it("writes Bases expressions: dot access, dates as dates, lists of objects by key", () => {
    expect(fieldExpression(field(fields, "provenance_trust_level"))).toBe("note.provenance.trustLevel");
    expect(fieldExpression(field(fields, "temporal_decay_model"))).toBe("note.temporal.decay.model");
    expect(fieldExpression(field(fields, "temporal_valid_from"))).toBe("if(note.temporal.validFrom, date(note.temporal.validFrom))");
    expect(fieldExpression(field(fields, "citations_title"))).toBe("if(note.citations, list(note.citations).map(value.title).filter(value))");
    expect(fieldExpression(field(fields, "relationships_count"))).toBe("if(note.relationships, list(note.relationships).length, 0)");
  });

  it("adds the attributes an entity type declares", () => {
    const withTypes = nestedFields({ entityTypes: [{ fields: { family: { type: "string", enum: ["verification", "behavioral"] }, number: { type: "integer" }, layout: { type: "object" } } }] });
    expect(field(withTypes, "entity_family")).toMatchObject({ kind: "text", path: ["entity", "family"], enum: ["verification", "behavioral"] });
    expect(field(withTypes, "entity_number").kind).toBe("number");
    expect(withTypes.some((f) => f.id === "entity_layout")).toBe(false);
  });

  it("adds keys the notes share, brackets keys that are not identifiers, and skips keys one note has alone", () => {
    const seen = nestedFields({ notes: [note, other] });
    expect(fieldExpression(field(seen, "entity_family"))).toBe("note.entity.family");
    expect(field(seen, "entity_number").kind).toBe("number");
    expect(fieldExpression(field(seen, "provenance_was_attributed_to_id"))).toBe('note.provenance.wasAttributedTo["@id"]');
    expect(seen.some((f) => f.id.startsWith("entity_assessments"))).toBe(false);
    expect(seen.some((f) => f.id === "entity_also_known_as")).toBe(false);
    expect(nestedFields({ notes: [note] }).some((f) => f.id === "entity_also_known_as")).toBe(true);
  });
});

describe("reading nested values", () => {
  it("follows lists and ignores the case of keys", () => {
    expect(nestedValues(note, ["provenance", "trustlevel"])).toEqual(["user_stated"]);
    expect(nestedValues(note, ["citations", "title"])).toEqual(["Dynamic Workflow Design Patterns", "Second"]);
    expect(nestedValues(note, ["citations", "*", "title"])).toEqual(["Dynamic Workflow Design Patterns", "Second"]);
    expect(nestedValues(note, ["entity", "also_known_as"])).toEqual(["Executable Check"]);
    expect(nestedValues(note, ["temporal", "missing", "deeper"])).toEqual([]);
  });

  it("tells nested values from the ones Obsidian shows", () => {
    expect(isNestedValue(note.temporal)).toBe(true);
    expect(isNestedValue(note.citations)).toBe(true);
    expect(isNestedValue(note.tags)).toBe(false);
    expect(isNestedValue("text")).toBe(false);
  });
});

describe("conditions", () => {
  const fields = [...TOP_FIELDS, ...nestedFields({ notes: [note, other] })];
  const cond = (id: string, op: Parameters<typeof operatorsFor>[0] extends never ? never : "is" | "contains" | "before" | "after" | "set" | "unset", value?: string) => ({ field: field(fields, id), op, value });

  it("offers the operators a kind of value can answer", () => {
    expect(operatorsFor(field(fields, "temporal_valid_from"))).toContain("before");
    expect(operatorsFor(field(fields, "provenance_trust_level"))).toEqual(["is", "contains", "set", "unset"]);
  });

  it("matches notes the way the filter it writes does", () => {
    expect(matchConditions(note, [cond("provenance_trust_level", "is", "user_stated")])).toBe(true);
    expect(matchConditions(other, [cond("provenance_trust_level", "is", "user_stated")])).toBe(false);
    expect(matchConditions(note, [cond("entity_number", "after", "10"), cond("entity_family", "contains", "VERIF")])).toBe(true);
    expect(matchConditions(note, [cond("temporal_valid_from", "before", "2026-11-01")])).toBe(true);
    expect(matchConditions(note, [cond("temporal_valid_from", "after", "2026-11-01")])).toBe(false);
    expect(matchConditions(note, [cond("citations_title", "contains", "workflow")])).toBe(true);
    expect(matchConditions(other, [cond("citations_count", "is", "0")])).toBe(true);
    expect(matchConditions(note, [cond("citations_count", "after", "1")])).toBe(true);
    expect(matchConditions(other, [cond("citations_title", "unset")])).toBe(true);
    expect(matchConditions(note, [cond("type", "is", "semantic"), cond("tags", "is", "kind/pattern")])).toBe(true);
  });

  it("writes Bases filters that read the note directly", () => {
    expect(conditionExpression(cond("provenance_trust_level", "is", "user_stated"))).toBe('note.provenance.trustLevel == "user_stated"');
    expect(conditionExpression(cond("entity_number", "after", "10"))).toBe("note.entity.number > 10");
    expect(conditionExpression(cond("temporal_valid_from", "before", "2026-11-01"))).toBe('if(note.temporal.validFrom, date(note.temporal.validFrom) < date("2026-11-01"), false)');
    expect(conditionExpression(cond("citations_title", "contains", "Workflow"))).toContain('contains("workflow")');
    expect(conditionExpression(cond("citations_title", "unset"))).toMatch(/^!if\(/);
    expect(conditionExpression(cond("entity_family", "is", 'a "quoted" value'))).toBe('note.entity.family == "a \\"quoted\\" value"');
  });

  it("suggests the values notes hold, most used first", () => {
    expect(distinctValues([note, other, note], field(fields, "entity_family"))).toEqual(["verification", "behavioral"]);
  });
});

describe("base files", () => {
  const fields = nestedFields({ notes: [note, other] });

  it("writes a base with a formula and a display name for every field", () => {
    const base = loadYaml(conceptsBase(undefined, fields)) as Record<string, any>;
    expect(Object.keys(base.formulas)).toHaveLength(fields.length);
    expect(base.formulas.provenance_trust_level).toBe("note.provenance.trustLevel");
    expect(base.properties["formula.provenance_trust_level"].displayName).toBe("Trust level");
    expect(base.filters.and).toEqual(["note.id", "note.type", "note.created"]);
    expect(base.views.map((v: { type: string }) => v.type)).toEqual(["table", "mif-table"]);
  });

  it("keeps an existing base's own filters, views, formulas and names", () => {
    const existing = [
      "filters:", "  and:", '    - file.hasTag("kind/pattern")',
      "formulas:", '  mine: note.title + "!"', "  provenance_trust_level: old",
      "properties:", "  formula.provenance_trust_level:", "    displayName: Trust",
      "views:", "  - type: table", "    name: Mine", "    order:", "      - formula.mine", "custom: kept", "",
    ].join("\n");
    const base = loadYaml(conceptsBase(existing, fields)) as Record<string, any>;
    expect(base.filters.and).toEqual(['file.hasTag("kind/pattern")']);
    expect(base.formulas.mine).toBe('note.title + "!"');
    expect(base.formulas.provenance_trust_level).toBe("note.provenance.trustLevel");
    expect(base.properties["formula.provenance_trust_level"].displayName).toBe("Trust");
    expect(base.views).toHaveLength(1);
    expect(base.custom).toBe("kept");
  });

  it("is stable: updating a base it wrote changes nothing", () => {
    const once = conceptsBase(undefined, fields);
    expect(conceptsBase(once, fields)).toBe(once);
  });

  it("refuses a base that is not a mapping", () => {
    expect(() => conceptsBase("- a\n- b\n", fields)).toThrow(/mapping/);
  });

  it("writes a results base with the conditions as filters and their fields as columns", () => {
    const all = [...TOP_FIELDS, ...fields];
    const base = loadYaml(searchBase([{ field: field(all, "entity_family"), op: "is", value: "verification" }, { field: field(all, "type"), op: "is", value: "semantic" }])) as Record<string, any>;
    expect(base.filters.and).toEqual(["note.id", "note.type", "note.created", 'note.entity.family == "verification"', 'note.type == "semantic"']);
    expect(base.formulas).toEqual({ entity_family: "note.entity.family" });
    expect(base.views[0].order).toEqual(["file.name", "note.title", "formula.entity_family", "note.type"]);
  });
});

describe("base scope", () => {
  const fields = nestedFields({ notes: [note, other] });
  const all = [...TOP_FIELDS, ...fields];

  it("keeps a base to the bundle roots and out of the excluded folders", () => {
    const base = loadYaml(conceptsBase(undefined, fields, { roots: ["a", "b"], excluded: ["Notes", ""], reserved: ["index.md"] })) as Record<string, any>;
    expect(base.filters.and).toEqual(["note.id", "note.type", "note.created", { or: ['file.inFolder("a")', 'file.inFolder("b")'] }, '!file.inFolder("Notes")', 'file.name != "index.md"']);
    const search = loadYaml(searchBase([{ field: field(all, "type"), op: "is", value: "semantic" }], "x", { roots: [""], excluded: ["Notes"] })) as Record<string, any>;
    expect(search.filters.and).toEqual(["note.id", "note.type", "note.created", '!file.inFolder("Notes")', 'note.type == "semantic"']);
  });
});

describe("showing nested values", () => {
  it("says in a line what a value holds", () => {
    expect(digest(note.temporal)).toBe("valid from 2026-10-27T14:48:29Z · ttl P1Y · +1");
    expect(digest(note.relationships)).toBe("2 items: part-of-hub, related-pattern");
    expect(digest(note.citations)).toBe("2 items: Dynamic Workflow Design Patterns, Second");
    expect(digest([])).toBe("0 items");
  });

  it("reads a field model from a value no schema describes", () => {
    expect(modelFromValue("number", 16).kind).toBe("number");
    expect(modelFromValue("also_known_as", ["a", "b"])).toMatchObject({ kind: "strings", label: "Also known as" });
    expect(modelFromValue("intent", "x".repeat(200)).kind).toBe("textarea");
    expect(modelFromValue("hash", { algorithm: "sha256", value: "ab" })).toMatchObject({ kind: "object", children: [{ key: "algorithm" }, { key: "value" }] });
    expect(modelFromValue("assessments", { a: ["x"], b: { c: 1 } }).kind).toBe("raw");
  });
});
