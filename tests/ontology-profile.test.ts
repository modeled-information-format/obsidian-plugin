// The ontology profile producer (src/engine/ontologyProfile.ts) over a small
// bundle: counts, pairs, undeclared links, measures, gaps, and the contract
// in src/ontologyViews/ontology-profile.schema.json.

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";

import {
  buildIndex,
  buildProfile,
  buildRegistry,
  chainSchema,
  declaredLink,
  ontologySize,
  parseOntology,
  profileOntologyId,
  toBundleConcept,
  typedOptions,
  type BundleConcept,
  type Corpus,
} from "../src/engine";
import type ViewsModule from "../src/ontologyViews/views.cjs";

const require = createRequire(import.meta.url);
const V = require("../src/ontologyViews/views.cjs") as typeof ViewsModule;
const schemaJson = JSON.parse(readFileSync(join(__dirname, "../src/ontologyViews/ontology-profile.schema.json"), "utf8")) as object;
const validate = new Ajv2020({ allErrors: true, strict: false }).compile(schemaJson);

const BASE = `
ontology:
  id: base
  version: "2.0.0"
entity_types:
  - name: document
    base: semantic
    description: A document
relationships:
  relates-to:
    description: General association
    from: []
    to: []
`;

const EXAMPLE = `
ontology:
  id: example
  version: "1.2.0"
  extends: [base]
namespaces:
  example:
    description: Example records
    children:
      rules:
        type_hint: semantic
entity_types:
  - name: capability
    base: semantic
    description: A capability
    schema:
      required: [name]
      properties:
        name: { type: string }
        level: { type: string }
  - name: rule
    base: semantic
    description: A rule
  - name: law
    base: semantic
    description: A law, a kind of rule
    subtype_of: [rule]
  - name: meeting
    base: episodic
    description: A meeting
  - name: phase
    base: semantic
  - name: role
    base: semantic
  - name: document
    base: semantic
    description: A document, defined again
relationships:
  binds:
    description: A rule binds a capability
    from: [rule]
    to: [capability]
  nested-in:
    from: [capability]
    to: [capability]
  owned-by:
    from: [capability]
    to: [role]
  cites-entity:
    from: []
    to: [organization]
`;

const corpusOf = (...texts: string[]): Corpus => {
  const c: Corpus = new Map();
  for (const t of texts) {
    const { def } = parseOntology(t, "test");
    c.set(def!.id, def!);
  }
  return c;
};

const note = (path: string, type: string | undefined, rels: Array<[string, string]> = [], extra = "") =>
  toBundleConcept(path, `---
id: ${path.replace(/[^a-z0-9]/gi, "-")}
type: semantic
created: 2026-01-01T00:00:00Z
ontology:
  id: example
${type ? `entity:\n  name: ${path}\n  entity_type: ${type}\n` : ""}${extra}${rels.length ? `relationships:\n${rels.map(([t, to]) => `  - type: ${t}\n    target: ${to}`).join("\n")}\n` : ""}---
# ${path}
`)!;

function bundle() {
  const concepts: BundleConcept[] = [
    note("caps/a.md", "capability", [["nested-in", "/caps/b.md"]], "  level: high\n"),
    note("caps/b.md", "capability"),
    note("rules/r.md", "rule", [["binds", "/caps/a.md"], ["binds", "/caps/b.md"], ["relates-to", "/Notes/m1.md"]]),
    note("rules/l.md", "law", [["binds", "/caps/a.md"], ["cites-entity", "urn:mif:entity:organization:acme"]]),
    note("Notes/m1.md", "meeting", [["nested-in", "/Notes/p.md"], ["relates-to", "/caps/a.md"], ["relates-to", "/plain.md"]], "namespace: example/unknown\n"),
    note("Notes/m2.md", "meeting", [["nested-in", "/Notes/p.md"], ["owned-by", "/.mif/entities/role/chair.yaml"]]),
    note("Notes/p.md", "phase"),
    note("Notes/x.md", "mystery"),
    note("plain.md", undefined),
  ];
  const files = [...concepts.map((c) => c.path), ".mif/entities/role/chair.yaml", ".mif/entities/organization/acme.yaml"];
  return buildIndex(concepts, buildRegistry(null), files);
}

const corpus = corpusOf(BASE, EXAMPLE);
const profile = buildProfile({
  ontologyId: "example",
  corpus,
  index: bundle(),
  root: "vault",
  entities: [{ typeSegment: "role" }, { typeSegment: "organization" }],
  noteFolders: ["Notes"],
  extendable: new Set(["example"]),
  files: new Map([["example", "vault/.mif/ontologies/example.ontology.yaml"]]),
  ledger: { items: [{ key: "namespace:example/settled", status: "accepted" }, { key: "x", status: "added" }, { key: "y", status: "reverted" }] },
  history: [{ commit: "a1", date: "2026-01-01", types: 3, relationships: 2, attributes: 1 }],
  now: new Date("2026-02-03T04:05:06.789Z"),
});

describe("the chain", () => {
  it("reads relationship declarations, an empty endpoint list as any type", () => {
    const s = chainSchema("example", corpus);
    expect(s.chain.map((o) => o.id)).toEqual(["base", "example"]);
    expect(s.rels.get("relates-to")).toMatchObject({ from: ["*"], to: ["*"], ontology: "base" });
    expect(declaredLink(s, "relates-to", "meeting", "phase")).toBe(true);
    expect(declaredLink(s, "cites-entity", "law", "organization")).toBe(true);
    expect(declaredLink(s, "nested-in", "meeting", "phase")).toBe(false);
    expect(declaredLink(s, "unheard-of", "meeting", "phase")).toBeNull();
  });

  it("reads a prefixed relationship name as the declaration after the prefix", () => {
    const s = chainSchema("example", corpus);
    expect(declaredLink(s, "ex:binds", "rule", "capability")).toBe(true);
    expect(declaredLink(s, "ex:binds", "meeting", "capability")).toBe(false);
    expect(declaredLink(s, "ex:unheard-of", "rule", "capability")).toBeNull();
  });

  it("admits a subtype wherever its supertype is allowed", () => {
    expect(declaredLink(chainSchema("example", corpus), "binds", "law", "capability")).toBe(true);
  });

  it("offers typed options for a pair, leaving out relates-to and relationships open at both ends", () => {
    const s = chainSchema("example", corpus);
    expect(typedOptions(s, "rule", "capability")).toEqual(["binds"]);
    expect(typedOptions(s, "meeting", "capability")).toEqual([]);
  });

  it("profiles the ontology whose chain covers the most concepts", () => {
    expect(profileOntologyId(new Map([["base", 2], ["example", 5]]), corpus)).toBe("example");
    expect(profileOntologyId(new Map([["base", 2]]), corpus)).toBe("base");
    expect(profileOntologyId(new Map([["nowhere", 4]]), corpus, "base")).toBe("base");
    expect(profileOntologyId(new Map(), corpus)).toBeUndefined();
  });

  it("measures an ontology definition for the history", () => {
    expect(ontologySize(EXAMPLE)).toEqual({ types: 7, relationships: 4, attributes: 2 });
    expect(ontologySize("{")).toBeUndefined();
  });
});

describe("relates-to links a typed relationship is on offer for", () => {
  // Three rules each hold a capability as relates-to, and the ontology offers `binds` for that pair.
  // Only the first says so in its own text.
  const body = (path: string, type: string, rels: Array<[string, string]>, text: string) => {
    const c = note(path, type, rels);
    return toBundleConcept(path, `${c.text}\n${text}\n`)!;
  };
  const concepts = [
    note("caps/a.md", "capability"),
    body("rules/says.md", "rule", [["relates-to", "/caps/a.md"]], "This rule binds [A](/caps/a.md) from March."),
    body("rules/silent.md", "rule", [["relates-to", "/caps/a.md"]], "See also [A](/caps/a.md)."),
    body("rules/denies.md", "rule", [["relates-to", "/caps/a.md"]], "This rule no longer binds [A](/caps/a.md)."),
    body("Notes/m.md", "meeting", [["relates-to", "/caps/a.md"]], "The rule binds [A](/caps/a.md)."),
  ];
  const split = buildProfile({ ontologyId: "example", corpus, index: buildIndex(concepts, buildRegistry(null), concepts.map((c) => c.path)), root: "vault" });

  it("splits them into those a document states as typed and those nothing states", () => {
    const m = split.measures;
    expect(m.relatesTo).toBe(4);
    // The meeting's link has no typed relationship on offer, so it is in neither count.
    expect([m.relatesToTypable, m.relatesToStated, m.relatesToUnstated]).toEqual([3, 1, 2]);
    expect(split.stated).toEqual([{ file: "vault/rules/says.md", target: "vault/caps/a.md", from: "rule", to: "capability", rel: "binds", evidence: "This rule binds [A](/caps/a.md) from March." }]);
    expect(validate(split), JSON.stringify(validate.errors)).toBe(true);
  });

  it("shows both counts on the health board and lists the stated links with their sentence", () => {
    const tiles = V.healthTiles(split);
    expect(tiles).toContain('<div class="ov-big">1</div><div class="ov-small">relates-to links whose document states a typed relationship: safe to type</div>');
    expect(tiles).toContain('<div class="ov-big">2</div><div class="ov-small">relates-to links where a type is on offer and no document states it: a person must judge</div>');
    const list = V.statedList(split);
    expect(list).toContain('data-path="vault/rules/says.md"');
    expect(list).toContain("<b>binds</b>");
    expect(list).toContain("This rule binds [A](/caps/a.md) from March.");
    expect(V.healthBoard(split)).toContain("Relates-to links a document states as typed");
  });

  it("draws a profile from a producer that does not split the measure as before", () => {
    const { relatesToStated: _s, relatesToUnstated: _u, ...measures } = split.measures;
    const { stated: _list, ...rest } = split;
    const old = { ...rest, measures };
    expect(validate(old), JSON.stringify(validate.errors)).toBe(true);
    expect(V.healthTiles(old)).not.toContain("safe to type");
    expect(V.statedList(old)).toContain("does not say which");
    expect(V.healthBoard(old)).toContain("Link mix");
  });
});

describe("the profile", () => {
  it("meets the contract", () => {
    expect(validate(profile), JSON.stringify(validate.errors)).toBe(true);
    expect(profile.generatedAt).toBe("2026-02-03T04:05:06Z");
    expect(profile.ontologyVersion).toBe("1.2.0");
  });

  it("lists the chain, base first, with what each ontology defines", () => {
    expect(profile.ontologies.map((o) => [o.id, o.extendable, o.file])).toEqual([["base", false, undefined], ["example", true, "vault/.mif/ontologies/example.ontology.yaml"]]);
    expect(profile.ontologies[1]!.namespaces).toEqual(["example", "example/rules"]);
    expect(profile.ontologies[1]!.relationships).toEqual(["binds", "nested-in", "owned-by", "cites-entity"]);
  });

  it("counts documents, notes, and entity files toward the definition in use", () => {
    const t = (name: string, ontology = "example") => profile.types.find((x) => x.name === name && x.ontology === ontology)!;
    expect(t("capability").count).toEqual({ kit: 2, notes: 0, entities: 0, total: 2 });
    expect(t("meeting").count).toEqual({ kit: 0, notes: 2, entities: 0, total: 2 });
    expect(t("role").count).toEqual({ kit: 0, notes: 0, entities: 1, total: 1 });
    expect(t("document", "base").count.total).toBe(0);
    expect(t("document", "base").definedIn).toEqual(["base", "example"]);
    expect(t("capability").attributes).toEqual([{ name: "name", required: true, filled: 2 }, { name: "level", required: false, filled: 1 }]);
  });

  it("types each link's target: a concept, an entity file, an entity URN, or a file with no type", () => {
    const pair = (from: string, rel: string, to: string) => profile.pairs.find((q) => q.from === from && q.rel === rel && q.to === to);
    expect(pair("rule", "binds", "capability")).toMatchObject({ count: 2, kitCount: 2, declared: true });
    expect(pair("law", "cites-entity", "organization")).toMatchObject({ count: 1, declared: true });
    expect(pair("meeting", "owned-by", "role")).toMatchObject({ count: 1, kitCount: 0, declared: false });
    expect(pair("meeting", "relates-to", "(untyped)")).toMatchObject({ count: 1, declared: null });
    expect(profile.pairs[0]).toMatchObject({ from: "rule", rel: "binds", count: 2 });
  });

  it("lists undeclared links with their vault paths, most links first", () => {
    expect(profile.undeclared).toEqual([
      { from: "meeting", rel: "nested-in", to: "phase", count: 2, files: ["vault/Notes/m1.md", "vault/Notes/m2.md"] },
      { from: "meeting", rel: "owned-by", to: "role", count: 1, files: ["vault/Notes/m2.md"] },
    ]);
  });

  it("measures use, untyped share, and the ledger", () => {
    const m = profile.measures;
    expect(m.files).toBe(8);
    expect(m.links).toBe(11);
    expect(m.relatesTo).toBe(3);
    expect(m.relatesToShare).toBe(0.2727);
    expect(m.relatesToTypable).toBe(0);
    expect([m.relatesToStated, m.relatesToUnstated]).toEqual([0, 0]);
    expect(profile.stated).toEqual([]);
    expect(m.undeclaredLinks).toBe(3);
    expect(m.relationshipsDefined).toBe(5);
    expect(m.relationshipsUsed).toBe(5);
    expect(m.typesDefined).toBe(7);
    expect(m.typesUsed).toBe(6);
    expect(m.classUtilization).toBe(0.8571);
    expect([m.ledgerAccepted, m.ledgerReverted, m.ledgerOpen]).toEqual([1, 1, 1]);
  });

  it("finds gaps: undeclared links, unknown types and namespaces, duplicate types", () => {
    const g = Object.fromEntries(profile.gaps.map((x) => [x.key, [x.action, x.count]]));
    expect(g).toEqual({
      "fix:type:mystery:undefined": ["fix", 1],
      "namespace:example/unknown": ["propose", 1],
      "domain:nested-in:meeting->phase": ["propose", 2],
      "domain:owned-by:meeting->role": ["propose", 1],
      "fix:type:document:duplicate": ["fix", 2],
    });
    expect(profile.measures.gapsOpen).toBe(5);
  });

  it("proposes no widening of an ontology the bundle may not extend", () => {
    const p = buildProfile({ ontologyId: "example", corpus, index: bundle(), extendable: new Set() });
    expect(p.gaps.find((x) => x.key === "domain:nested-in:meeting->phase")?.action).toBe("fix");
    expect(p.measures.ledgerAccepted).toBeUndefined();
    expect(p.undeclared[0]!.files[0]).toBe("Notes/m1.md");
  });

  it("reads entity files: their properties fill attributes, and their relationships are links", () => {
    const withEntities = buildProfile({
      ontologyId: "example",
      corpus,
      index: bundle(),
      root: "vault",
      entities: [
        { typeSegment: "capability", name: "Lift", properties: { level: "high" }, relationships: [{ type: "nested-in", target: "urn:mif:entity:capability:carry" }, { type: "owned-by", target: "/.mif/entities/role/chair.yaml" }], file: "vault/.mif/entities/capability/lift.yaml" },
        { typeSegment: "capability", name: "Carry", properties: { level: "" }, relationships: [{ type: "binds", target: "/caps/a.md" }, { type: "relates-to", target: "/nowhere.md" }], file: "vault/.mif/entities/capability/carry.yaml" },
        { typeSegment: "role" },
      ],
      noteFolders: ["Notes"],
      extendable: new Set(["example"]),
    });
    const cap = withEntities.types.find((x) => x.name === "capability" && x.ontology === "example")!;
    expect(cap.count).toEqual({ kit: 2, notes: 0, entities: 2, total: 4 });
    expect(cap.attributes).toEqual([{ name: "name", required: true, filled: 4 }, { name: "level", required: false, filled: 2 }]);
    const pair = (from: string, rel: string, to: string) => withEntities.pairs.find((q) => q.from === from && q.rel === rel && q.to === to);
    expect(pair("capability", "nested-in", "capability")).toMatchObject({ count: 2, kitCount: 2, declared: true });
    expect(pair("capability", "owned-by", "role")).toMatchObject({ count: 1, kitCount: 1, declared: true });
    expect(withEntities.undeclared.find((u) => u.rel === "binds" && u.from === "capability")).toEqual({ from: "capability", rel: "binds", to: "capability", count: 1, files: ["vault/.mif/entities/capability/carry.yaml"] });
    expect(withEntities.measures.links).toBe(profile.measures.links + 3);
    expect(V.typeCard(withEntities, "capability")).toContain("50%");
  });

  it("renders in every view", () => {
    for (const s of [V.healthBoard(profile), V.atlas(profile), V.lens(profile, null), V.diagramsMarkdown(profile, { scope: "all" })]) expect(s.length).toBeGreaterThan(100);
    expect(V.undeclaredList(profile)).toContain('data-path="vault/Notes/m1.md"');
  });
});

describe("a namespace in either spelling", () => {
  const spelled = (root: string) => `
ontology:
  id: example
  version: "1.0.0"
namespaces:
  ${root}:
    children:
      ports: {}
entity_types:
  - name: capability
    base: semantic
    description: A capability
`;
  it("is listed without the underscore, and is declared for a concept that writes the other spelling", () => {
    for (const root of ["_semantic", "semantic"]) {
      const concepts = [
        note("a.md", "capability", [], "namespace: semantic/ports\n"),
        note("b.md", "capability", [], "namespace: _semantic/ports\n"),
        note("c.md", "capability", [], "namespace: semantic/roads\n"),
      ];
      const p = buildProfile({
        ontologyId: "example",
        corpus: corpusOf(spelled(root)),
        index: buildIndex(concepts, buildRegistry(null), concepts.map((c) => c.path)),
        root: "vault",
        entities: [],
        noteFolders: [],
        extendable: new Set(),
        files: new Map(),
        ledger: { items: [] },
        history: [],
        now: new Date("2026-02-03T04:05:06.789Z"),
      });
      expect(p.ontologies.map((o) => o.namespaces)).toEqual([["semantic", "semantic/ports"]]);
      expect(chainSchema("example", corpusOf(spelled(root))).namespaces).toEqual(new Set(["semantic", "semantic/ports"]));
      expect(p.gaps.filter((g) => g.key.startsWith("namespace:")).map((g) => g.key)).toEqual(["namespace:semantic/roads"]);
    }
  });
  it("is one gap when concepts spell an undeclared namespace both ways, and an item of the ledger in either spelling settles it", () => {
    const concepts = [
      note("a.md", "capability", [], "namespace: semantic/roads\n"),
      note("b.md", "capability", [], "namespace: _semantic/roads\n"),
      note("c.md", "capability", [], "namespace: _semantic/roads\n"),
    ];
    const gaps = (ledger: Array<{ key: string; status: string }>) => {
      const p = buildProfile({
        ontologyId: "example",
        corpus: corpusOf(spelled("semantic")),
        index: buildIndex(concepts, buildRegistry(null), concepts.map((c) => c.path)),
        root: "vault",
        entities: [],
        noteFolders: [],
        extendable: new Set(),
        files: new Map(),
        ledger: { items: ledger },
        history: [],
        now: new Date("2026-02-03T04:05:06.789Z"),
      });
      return { gaps: p.gaps.filter((g) => g.key.startsWith("namespace:")), open: p.measures.gapsOpen };
    };
    expect(gaps([])).toEqual({ gaps: [{ key: "namespace:semantic/roads", what: "namespace semantic/roads", action: "propose", count: 3 }], open: 1 });
    expect(gaps([{ key: "namespace:semantic/roads", status: "proposed" }]).gaps).toHaveLength(1);
    for (const key of ["namespace:semantic/roads", "namespace:_semantic/roads"]) {
      expect(gaps([{ key, status: "accepted" }])).toEqual({ gaps: [], open: 0 });
    }
  });
});
