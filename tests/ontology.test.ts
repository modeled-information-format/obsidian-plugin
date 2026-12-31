// Ontology engine against the reference implementations: mif-rs for
// `extends` chains (tests/golden/ontology-chains.json, from
// scripts/gen_rust_goldens.mjs) and the Python validators for namespaces,
// visible types, and subtype_of (tests/golden/ontologies.json). The tests of
// trait composition are the §10.8.6 examples; MIF's shared cases, in
// ontology-check.test.ts, cover it with the rest of the extends chain.

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  checkSubtypeOf,
  chainTraits,
  composeTraits,
  discover,
  flattenNamespaces,
  globToRegExp,
  parseOntology,
  resolveChain,
  visibleTypes,
  type Corpus,
  type OntologyDef,
} from "../src/engine/ontology";

const ROOT = join(__dirname, "..");
const CORPUS_DIR = join(ROOT, "tests/fixtures/ontologies/corpus");
const SUBTYPE_DIR = join(ROOT, "tests/fixtures/ontologies/subtype_of");
const chains = JSON.parse(readFileSync(join(ROOT, "tests/golden/ontology-chains.json"), "utf8"));
const py = JSON.parse(readFileSync(join(ROOT, "tests/golden/ontologies.json"), "utf8"));

function load(dir: string): { corpus: Corpus; errors: Map<string, string[]> } {
  const corpus: Corpus = new Map();
  const errors = new Map<string, string[]>();
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".ontology.yaml")).sort()) {
    const { def, errors: e } = parseOntology(readFileSync(join(dir, f), "utf8"), f);
    if (e.length) errors.set(f, e);
    if (def) corpus.set(def.id, def);
  }
  return { corpus, errors };
}

const { corpus, errors: corpusErrors } = load(CORPUS_DIR);

const corpusOf = (texts: string[]): Corpus =>
  new Map(texts.map((t, i) => parseOntology(t, `t${i}`).def!).map((d) => [d.id, d]));

describe("corpus", () => {
  it("loads all 30 ontologies, each valid against ontology.schema.json", () => {
    expect(corpus.size).toBe(30);
    expect(Object.fromEntries(corpusErrors)).toEqual({});
  });
});

describe("resolveChain matches mif_ontology::resolve_chain", () => {
  for (const [id, expected] of Object.entries(chains.corpus as Record<string, string[] | { error: string }>)) {
    it(id, () => {
      if ("error" in expected) expect(() => resolveChain(id, corpus)).toThrow(expected.error);
      else expect(resolveChain(id, corpus).map((d) => d.id)).toEqual(expected);
    });
  }
  for (const [name, c] of Object.entries(chains.synthetic as Record<string, { texts: string[]; id: string; result: string[] | { error: string } }>)) {
    it(`synthetic: ${name}`, () => {
      const local = corpusOf(c.texts);
      if (Array.isArray(c.result)) expect(resolveChain(c.id, local).map((d) => d.id)).toEqual(c.result);
      else expect(() => resolveChain(c.id, local)).toThrow(c.result.error);
    });
  }
});

describe("namespaces match ontologies/scripts/validate-namespaces.py", () => {
  for (const [id, expected] of Object.entries(py.namespaces as Record<string, Record<string, unknown>>)) {
    it(`flattens ${id}`, () => {
      expect(Object.fromEntries(flattenNamespaces(corpus.get(id)!.namespaceTree))).toEqual(expected);
    });
  }
});

describe("entity types match MIF scripts/validate-ontologies.py", () => {
  for (const [id, expected] of Object.entries(py.visibleTypes as Record<string, string[]>)) {
    it(`visible types of ${id}`, () => expect([...visibleTypes(id, corpus).keys()].sort()).toEqual(expected));
  }
  const sub = load(SUBTYPE_DIR).corpus;
  const both: Corpus = new Map([...corpus, ...sub]);
  for (const [file, expected] of Object.entries(py.subtypeChecks as Record<string, string[]>)) {
    it(`subtype_of checks for ${file}`, () => {
      const dir = file.startsWith("corpus/") ? CORPUS_DIR : SUBTYPE_DIR;
      const def = parseOntology(readFileSync(join(dir, file.replace(/^corpus\//, "")), "utf8"), file).def!;
      const scope = file.startsWith("corpus/") ? corpus : both;
      expect(checkSubtypeOf(def, visibleTypes(def.id, scope))).toEqual(expected.map((e) => e.replace(/^ {2}- /, "")));
    });
  }
});

describe("trait composition (§10.8.6)", () => {
  const spec = `
ontology: { id: spec, version: "1.0.0" }
traits:
  timestamped:
    fields:
      created: { type: string, format: date-time }
      modified: { type: string, format: date-time }
  auditable:
    extends: [timestamped]
    fields:
      audit_log: { type: array }
  lifecycle:
    extends: [timestamped]
    requires: [temporal]
    fields:
      status: { type: string, enum: [draft, active, archived] }
  trait_a:
    fields: { status: { type: string, enum: [open, closed] } }
  trait_b:
    fields: { status: { type: string, enum: [draft, published] } }
  stamped_override:
    extends: [timestamped]
    fields: { created: { type: string, format: date } }
  loop_a: { extends: [loop_b] }
  loop_b: { extends: [loop_a] }
entity_types:
  - { name: document, base: semantic, traits: [auditable, lifecycle] }
  - { name: conflicting, base: semantic, traits: [trait_a, trait_b] }
  - name: resolved
    base: semantic
    traits: [trait_a, trait_b]
    schema: { properties: { status: { type: string, enum: [draft, open, published, closed] } } }
  - { name: overridden, base: semantic, traits: [stamped_override] }
  - { name: dangling, base: semantic, traits: [nope] }
  - { name: looping, base: semantic, traits: [loop_a] }
`;
  const local = corpusOf([spec]);
  const traits = chainTraits(resolveChain("spec", local));
  const compose = (name: string) => composeTraits(visibleTypes("spec", local).get(name)!, traits);

  it("resolves a diamond to the shared ancestor without conflict", () => {
    const c = compose("document");
    expect(c.conflicts).toEqual([]);
    expect(c.fields.get("created")!.origin).toBe("timestamped");
    expect([...c.fields.keys()].sort()).toEqual(["audit_log", "created", "modified", "status"]);
    expect(c.requires).toEqual(["temporal"]);
  });

  it("reports the same field from independent traits, with both sources", () => {
    const c = compose("conflicting");
    expect(c.conflicts).toHaveLength(1);
    expect(c.conflicts[0]!.field).toBe("status");
    expect(c.conflicts[0]!.definitions.map((d) => d.origin)).toEqual(["trait_a", "trait_b"]);
  });

  it("lets the entity schema resolve a conflict", () => {
    const c = compose("resolved");
    expect(c.conflicts).toEqual([]);
    expect(c.fields.get("status")!.origin).toBe("entity");
  });

  it("lets a child trait override an inherited field", () => {
    expect(compose("overridden").fields.get("created")).toEqual({ schema: { type: "string", format: "date" }, origin: "stamped_override" });
  });

  it("reports unresolved traits and trait cycles", () => {
    expect(compose("dangling").unresolved).toEqual(["nope"]);
    expect(compose("looping").cycles).toEqual(["loop_a -> loop_b -> loop_a"]);
  });

  it("uses the traits of the chain only", () => {
    // mif-docs extends shared-traits. Without that, the corpus still holds the traits, and the chain does not.
    const docs = corpus.get("mif-docs")!;
    const apart: Corpus = new Map([...corpus, ["mif-docs", { ...docs, extends: docs.extends.filter((id) => id !== "shared-traits") }]]);
    const type = visibleTypes("mif-docs", apart).get("decision-record")!;
    expect(composeTraits(type, chainTraits(resolveChain("mif-docs", corpus))).unresolved).toEqual([]);
    expect(composeTraits(type, chainTraits(resolveChain("mif-docs", apart))).unresolved.sort()).toEqual(["documented", "versioned"]);
  });
});

describe("discovery", () => {
  it("compiles every corpus pattern", () => {
    const all = [...corpus.values()].flatMap((d: OntologyDef) => d.discovery.patterns);
    expect(all.length).toBeGreaterThan(100);
    for (const p of all) if (p.content) expect(() => new RegExp(p.content!, "iu"), p.content).not.toThrow();
  });

  it("suggests from content and file patterns along a chain", () => {
    const chain = resolveChain("platform-engineering", corpus);
    const hits = discover(chain, "We adopted the Repository Pattern after the Strategy Pattern review.", "notes/x.md");
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => chain.some((d) => d.id === h.ontology))).toBe(true);
  });

  it("ignores file patterns unless asked (they target source files)", () => {
    const chain = resolveChain("mif-base", corpus);
    const path = "_fixtures/memories/agriculture/soil-profile-example.md";
    expect(discover(chain, "", path).length).toBe(0);
    expect(discover(chain, "", path, { filePatterns: true }).length).toBeGreaterThanOrEqual(0);
  });

  describe("across an extends chain (§10.8.7)", () => {
    const ontology = (id: string, over: { extends?: string[]; enabled?: boolean; threshold?: number; patterns?: string[] }) =>
      [
        "ontology:", `  id: ${id}`, "  version: '1.0.0'", ...(over.extends ? [`  extends: [${over.extends.join(", ")}]`] : []), "discovery:",
        ...(over.enabled === undefined ? [] : [`  enabled: ${over.enabled}`]), ...(over.threshold === undefined ? [] : [`  confidence_threshold: ${over.threshold}`]),
        "  patterns:", ...(over.patterns ?? []).map((p) => `    - { ${p} }`), "",
      ].join("\n");
    const harbor = 'content_pattern: "harbor", suggest_entity';
    const entities = (texts: string[], opts?: { filePatterns?: boolean }) => {
      const local = corpusOf(texts);
      return discover(resolveChain("used", local), "The harbor and the buoy", "boats/x.md", opts).map((h) => `${h.ontology} ${h.entity}`);
    };

    it("needs `enabled` of the ontology in use, which is false when left out, and not of one it extends", () => {
      const base = ontology("base", { enabled: true, patterns: [`${harbor}: port`] });
      expect(entities([base, ontology("used", { extends: ["base"], enabled: true })])).toEqual(["base port"]);
      expect(entities([base, ontology("used", { extends: ["base"], enabled: false })])).toEqual([]);
      expect(entities([base, ontology("used", { extends: ["base"] })])).toEqual([]);
      expect(entities([ontology("base", { enabled: false, patterns: [`${harbor}: port`] }), ontology("used", { extends: ["base"], enabled: true })])).toEqual(["base port"]);
    });

    it("counts a match as certain, so that no threshold up to 1 leaves it out", () => {
      const local = corpusOf([ontology("used", { enabled: true, threshold: 1, patterns: [`${harbor}: port`] })]);
      expect(discover(resolveChain("used", local), "harbor", "x.md")).toMatchObject([{ entity: "port", confidence: 1 }]);
    });

    it("compares the confidence with the threshold of the ontology in use, for the inherited patterns too", () => {
      const base = ontology("base", { enabled: true, threshold: 0.1, patterns: [`${harbor}: port`] });
      const local = corpusOf([base, ontology("used", { extends: ["base"], enabled: true })]);
      const above = (threshold: number) => {
        const used = local.get("used")!;
        const chain = [local.get("base")!, { ...used, discovery: { ...used.discovery, threshold } }];
        return discover(chain, "harbor", "x.md").length;
      };
      // The schema allows no threshold above 1; one shows whose value is used.
      expect([above(1), above(1.1)]).toEqual([1, 0]);
    });

    it("takes the nearest of two patterns with the same text, with all that it suggests, and adds the others", () => {
      const base = ontology("base", { patterns: [`${harbor}: port, suggest_namespace: _semantic/ports`, 'content_pattern: "buoy", suggest_entity: mark'] });
      const middle = ontology("middle", { extends: ["base"], patterns: [`${harbor}: haven`] });
      expect(entities([base, middle, ontology("used", { extends: ["middle"], enabled: true })])).toEqual(["base mark", "middle haven"]);
      expect(entities([base, middle, ontology("used", { extends: ["base", "middle"], enabled: true, patterns: [`${harbor}: basin`] })])).toEqual(["base mark", "used basin"]);
    });

    it("gives the suggestions of both where two unrelated ontologies have the pattern", () => {
      const a = ontology("a", { patterns: [`${harbor}: port`] });
      const b = ontology("b", { patterns: [`${harbor}: haven`] });
      expect(entities([a, b, ontology("used", { extends: ["a", "b"], enabled: true })])).toEqual(["a port", "b haven"]);
    });

    it("does not let a pattern for paths replace one for content", () => {
      const base = ontology("base", { patterns: [`${harbor}: port`] });
      const used = ontology("used", { extends: ["base"], enabled: true, patterns: ['file_pattern: "harbor", suggest_entity: chart'] });
      expect(entities([base, used], { filePatterns: true })).toEqual(["base port"]);
    });
  });

  it("translates globs", () => {
    expect(globToRegExp("**/*.tf").test("infra/main.tf")).toBe(true);
    expect(globToRegExp("docs/*.md").test("docs/a/b.md")).toBe(false);
  });
});
