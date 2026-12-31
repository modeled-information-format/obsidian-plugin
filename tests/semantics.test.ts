// Advisory ontology / namespace / entity checks on MIF's own example
// memories (tests/fixtures/memories, from MIF docs/examples/memories).

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { parseMarkdown } from "../src/engine/convert";
import { entityReference, parseEntityFile, renderEntityFile, entitySlug } from "../src/engine/entities";
import { parseOntology, type Corpus } from "../src/engine/ontology";
import { newOntologyReference, semanticDiagnostics, usefulSuggestions, type SemanticContext } from "../src/engine/semantics";
import { updateFrontmatter } from "../src/engine/writer";

const dir = join(__dirname, "fixtures/ontologies/corpus");
const corpus: Corpus = new Map(readdirSync(dir).map((f) => parseOntology(readFileSync(join(dir, f), "utf8"), f).def!).map((d) => [d.id, d]));
const ctx = (over: Partial<SemanticContext> = {}): SemanticContext => ({
  corpus, reservedPrefixes: [], sharedAgreements: new Set(), entities: new Map(), downloadable: new Set(), defaultOntology: "mif-base", ...over,
});
const memory = (p: string) => parseMarkdown(readFileSync(join(__dirname, "fixtures/memories", p), "utf8"));
const codes = (p: string, c = ctx()) => {
  const { frontmatter, body } = memory(p);
  return semanticDiagnostics(frontmatter, body, p, c).diagnostics.map((d) => d.code);
};
const BASE = "---\nid: 11111111-2222-4333-8444-555555555555\ntype: semantic\ncreated: 2026-01-01T00:00:00Z\n---\n\nBody.\n";
const run = (fm: Record<string, unknown>, c = ctx(), body = "") => {
  const text = updateFrontmatter(BASE, fm);
  const p = parseMarkdown(text);
  return semanticDiagnostics(p.frontmatter, body || p.body, "x.md", c);
};

describe("MIF example memories", () => {
  it("accept _semantic/land against an ontology that declares semantic/land", () => {
    expect(codes("agriculture/soil-profile-example.md")).toEqual(["version-mismatch"]);
  });
  it("report a pinned ontology version that differs from the loaded definition", () => {
    const loaded = corpus.get("regenerative-agriculture")!.version;
    const r = run({ ontology: { id: "regenerative-agriculture", version: "9.9.9" } });
    expect(loaded).not.toBe("9.9.9");
    expect(r.diagnostics.filter((d) => d.code === "version-mismatch").map((d) => d.message)).toEqual([`Names version 9.9.9 of 'regenerative-agriculture'; the loaded definition is ${loaded}.`]);
  });
  it("report no version mismatch for the loaded version, for latest, or for no version", () => {
    const loaded = corpus.get("regenerative-agriculture")!.version;
    for (const ontology of [{ id: "regenerative-agriculture", version: loaded }, { id: "regenerative-agriculture", version: "latest" }, { id: "regenerative-agriculture" }]) {
      expect(run({ ontology }).diagnostics.map((d) => d.code)).not.toContain("version-mismatch");
    }
  });
  it("treat only the exact word latest as following the definition", () => {
    expect(run({ ontology: { id: "regenerative-agriculture", version: "Latest" } }).diagnostics.map((d) => d.code)).toContain("version-mismatch");
  });
  it("give a new concept a reference that follows a loaded definition, and no version for one that is not loaded", () => {
    expect(newOntologyReference("regenerative-agriculture", true)).toEqual({ id: "regenerative-agriculture", version: "latest" });
    expect(newOntologyReference("nowhere", false)).toEqual({ id: "nowhere" });
    const r = run({ ontology: newOntologyReference("regenerative-agriculture", true) });
    expect(r.diagnostics.map((d) => d.code)).not.toContain("version-mismatch");
  });
  it("flag the publishing ontology that exists nowhere", () => {
    expect(codes("publishing/state-adoption-example.md")).toEqual(["ontology-not-found"]);
  });
  it("offer a download when the catalog has the ontology", () => {
    const { frontmatter, body } = memory("publishing/state-adoption-example.md");
    const r = semanticDiagnostics(frontmatter, body, "x", ctx({ downloadable: new Set(["k12-educational-publishing"]) }));
    expect(r.diagnostics[0]!.fixes[0]!.transform).toBe("download-ontology");
  });
  it("do not type-check entities without a declared ontology", () => {
    expect(codes("agriculture/ram-001-breeding-record.md")).toEqual(["entity-type-no-ontology"]);
  });
  it("find nothing in the biology-lab examples but the older version that they name", () => {
    // MIF's examples name version 0.1.0 of biology-research-lab, and the copy of the ontology is 0.3.0.
    expect(codes("biology-lab/grant-example.md")).toEqual(["version-mismatch"]);
    expect(codes("biology-lab/protocol-example.md")).toEqual(["version-mismatch"]);
  });
  it("produce discovery hits from the ontology chain", () => {
    const { frontmatter, body } = memory("agriculture/soil-profile-example.md");
    expect(semanticDiagnostics(frontmatter, body, "x", ctx()).discovery.length).toBeGreaterThan(0);
  });
});

describe("namespace checks", () => {
  it("flag a base-type root that contradicts type, in either spelling, with a fix that writes no underscore", () => {
    for (const namespace of ["episodic/incidents", "_episodic/incidents"]) {
      const d = run({ namespace }).diagnostics.find((x) => x.code === "namespace-type")!;
      expect(d.message).toBe(`Namespace '${namespace}' is for episodic concepts, but this one is semantic.`);
      expect(d.fixes.map((f) => [f.label, f.updates])).toEqual([["Set namespace root to semantic", { namespace: "semantic/incidents" }]]);
    }
  });
  it("accept a base-type root that fits type, in either spelling", () => {
    for (const namespace of ["semantic/decisions", "_semantic/decisions", "semantic", "_semantic"]) {
      expect(run({ namespace }).diagnostics.map((d) => d.code)).toEqual([]);
    }
  });
  it("treat a root that only looks like a base type as any other name", () => {
    expect(run({ namespace: "semantics/x" }).diagnostics.map((d) => d.code)).toEqual([]);
    expect(run({ type: "episodic", namespace: "constructor/x" }).diagnostics.map((d) => d.code)).toEqual([]);
  });
  it("flag unknown reserved prefixes unless the bundle declares them", () => {
    expect(run({ namespace: "_team/x" }).diagnostics.map((d) => d.code)).toContain("namespace-reserved");
    expect(run({ namespace: "_team/x" }, ctx({ reservedPrefixes: ["_team"] })).diagnostics.map((d) => d.code)).not.toContain("namespace-reserved");
  });
  it("flag a _shared namespace without an agreement file", () => {
    // The spec's own example id "acme+bigcorp" is not a valid namespace segment
    // (mif.schema.json namespace pattern has no "+").
    expect(run({ namespace: "_shared/acme-bigcorp" }).diagnostics.map((d) => d.code)).toContain("namespace-shared");
    expect(run({ namespace: "_shared/acme-bigcorp" }, ctx({ sharedAgreements: new Set(["acme-bigcorp"]) })).diagnostics.map((d) => d.code)).toEqual([]);
  });
  it("flag a namespace the declared ontology does not cover, and a type_hint mismatch", () => {
    const a = run({ namespace: "nowhere/at-all", ontology: { id: "mif-base" } }).diagnostics.map((d) => d.code);
    expect(a).toContain("undeclared-namespace");
    for (const namespace of ["semantic/decisions", "_semantic/decisions"]) {
      const b = run({ type: "episodic", namespace, ontology: { id: "mif-base" } }).diagnostics;
      expect(b.map((d) => d.code)).toEqual(expect.arrayContaining(["namespace-type", "namespace-type-hint"]));
      expect(b.find((d) => d.code === "namespace-type-hint")!.message).toBe("mif-base marks 'semantic/decisions' as semantic, but this concept is episodic.");
    }
  });
  it("accept a declared namespace in either spelling", () => {
    for (const namespace of ["semantic/decisions", "_semantic/decisions"]) {
      expect(run({ namespace, ontology: { id: "mif-base" } }).diagnostics.map((d) => d.code)).not.toContain("undeclared-namespace");
    }
  });
  it("propose namespaces without an underscore before the base type", () => {
    const d = run({ namespace: "nowhere/at-all", ontology: { id: "mif-base" } }).diagnostics.find((x) => x.code === "undeclared-namespace")!;
    expect(d.fixes.length).toBeGreaterThan(0);
    for (const f of d.fixes) {
      expect(f.label).toMatch(/^Use semantic\//);
      expect((f.updates as { namespace: string }).namespace).toMatch(/^semantic\//);
    }
  });
  it("suggest the namespaces of discovery without an underscore, whichever way the ontology spells them", () => {
    const spelled = (root: string) => parseOntology(`ontology: { id: harbor, version: 1.0.0 }\nnamespaces: { ${root}: { children: { ports: {} } } }\ndiscovery: { enabled: true, patterns: [{ content_pattern: "quay", suggest_namespace: [${root}/ports] }] }\n`, "harbor.ontology.yaml").def!;
    for (const root of ["_semantic", "semantic"]) {
      const r = run({ ontology: { id: "harbor" } }, ctx({ corpus: new Map([["harbor", spelled(root)]]), defaultOntology: undefined }), "The quay is long.");
      expect(r.discovery.map((h) => h.namespaces)).toEqual([["semantic/ports"]]);
      const d = r.diagnostics.find((x) => x.code === "discovery-namespace")!;
      expect(d.message).toBe("Content suggests namespace semantic/ports.");
      expect(d.fixes.map((f) => f.updates)).toEqual([{ namespace: "semantic/ports" }]);
    }
  });
});

describe("entity type checks", () => {
  const adr = { ontology: { id: "mif-docs" }, entity: { name: "ADR-1", entity_type: "decision-record" } };
  const unresolved = (c: SemanticContext) => run(adr, c).diagnostics.filter((d) => d.code === "trait-unresolved");
  // mif-docs extends shared-traits. These tests are about a chain that does not hold the traits it uses.
  const docs = corpus.get("mif-docs")!;
  const apart = new Map([...corpus, ["mif-docs", { ...docs, extends: docs.extends.filter((id) => id !== "shared-traits") }]]);
  const withoutSharedTraits = new Map([...apart].filter(([id]) => id === "mif-base" || id === "mif-docs"));
  it("find every trait of an ontology that extends the one defining them", () => {
    expect(unresolved(ctx())).toEqual([]);
  });
  it("say which loaded ontology outside the chain defines a trait", () => {
    const d = unresolved(ctx({ corpus: apart }));
    expect(d.map((x) => x.severity)).toEqual(["warning", "warning"]);
    expect(d[0]!.message).toMatch(/^'decision-record' uses trait 'versioned', which no ontology of the chain of 'mif-docs' defines\. Defined by .*'shared-traits'.*: the chain has to extend an ontology to use its traits \(§10\.8\.7\)\.$/);
  });
  it("note traits no loaded ontology defines as info while catalog ontologies remain to download", () => {
    const d = unresolved(ctx({ corpus: withoutSharedTraits, downloadable: new Set(["shared-traits"]) }));
    expect(d.map((x) => [x.severity, x.message])).toEqual([
      ["info", expect.stringContaining("'versioned'")], ["info", expect.stringContaining("'documented'")],
    ]);
  });
  it("warn about traits no loaded ontology defines once nothing is left to download", () => {
    expect(unresolved(ctx({ corpus: withoutSharedTraits })).map((x) => x.severity)).toEqual(["warning", "warning"]);
  });
  it("report an unknown entity type and a base mismatch", () => {
    expect(run({ ontology: { id: "mif-base" }, entity: { name: "x", entity_type: "nope" } }).diagnostics.map((d) => d.code)).toContain("unknown-type");
  });
});

describe("entities", () => {
  const file = "id: jane-doe\ntype: Person\nname: Jane Doe\naliases: [Jane]\nproperties: { role: maintainer }\n";

  it("parse .mif/entities/<type>/<slug>.yaml into a urn", () => {
    expect(parseEntityFile(file, "bundle/.mif/entities/person/jane-doe.yaml").entity).toMatchObject({
      urn: "urn:mif:entity:person:jane-doe", name: "Jane Doe", type: "Person", aliases: ["Jane"],
    });
    expect(parseEntityFile(file, "elsewhere/jane.yaml").error).toBeDefined();
    expect(parseEntityFile("name: A\nrelationships:\n- type: refines\n  target: urn:mif:entity:force:b\n- target: no-type\n", ".mif/entities/force/a.yaml").entity!.relationships).toEqual([{ type: "refines", target: "urn:mif:entity:force:b" }]);
    expect(parseEntityFile("name: A\n", ".mif/entities/force/a.yaml").entity!.relationships).toEqual([]);
  });

  it("flag unresolved and malformed references", () => {
    const ref = entityReference({ urn: "urn:mif:entity:person:jane-doe", name: "Jane Doe", entityType: "Person" });
    const bad = entityReference({ urn: "urn:mif:entity:auth-service" });
    const r = run({ entities: [ref, bad] });
    expect(r.diagnostics.map((d) => d.code)).toEqual(["entity-unresolved", "entity-urn"]);
    const known = parseEntityFile(file, ".mif/entities/person/jane-doe.yaml").entity!;
    expect(run({ entities: [ref] }, ctx({ entities: new Map([[known.urn, known]]) })).diagnostics).toEqual([]);
  });

  it("render and slug", () => {
    expect(entitySlug("Jane Doe")).toBe("jane-doe");
    expect(entitySlug("BigCorp")).toBe("big-corp");
    const text = renderEntityFile({ typeName: "Person", name: "Jane Doe", slug: "jane-doe" });
    expect(parseEntityFile(text, ".mif/entities/person/jane-doe.yaml").entity!.name).toBe("Jane Doe");
  });
});

describe("suggestions shown in the Ontology panel", () => {
  const hits = [
    { ontology: "o", namespaces: ["semantic/land"], entity: "soil-profile", match: "Soil", confidence: 1 },
    { ontology: "o", namespaces: ["_semantic/farm"], entity: "land-parcel", match: "Field", confidence: 1 },
  ];
  it("lists everything for a concept missing namespace or type", () => {
    expect(usefulSuggestions(hits, undefined, undefined)).toMatchObject({ collapsed: false, hits: { length: 2 } });
  });
  it("drops suggestions equal to current values and collapses a complete concept", () => {
    const r = usefulSuggestions(hits, "semantic/land", "soil-profile");
    expect(r.collapsed).toBe(true);
    expect(r.hits).toEqual([{ ontology: "o", namespaces: ["_semantic/farm"], entity: "land-parcel", match: "Field", confidence: 1 }]);
  });
  it("drops a suggestion that the concept holds in the other spelling", () => {
    expect(usefulSuggestions(hits, "_semantic/land", "soil-profile").hits.map((h) => h.namespaces)).toEqual([["_semantic/farm"]]);
    expect(usefulSuggestions(hits, "semantic/farm", "land-parcel").hits.map((h) => h.namespaces)).toEqual([["semantic/land"]]);
  });
});
