// The one spelling of a namespace: no underscore before a base type (MIF §10.2).

import { describe, expect, it } from "vitest";

import { baseTypeOfRoot, inNamespace, plainNamespace } from "../src/engine/namespace";
import { parseOntology, type Corpus } from "../src/engine/ontology";
import { rulesOf, visibleNamespaces } from "../src/engine/ontology-rules";

describe("plainNamespace", () => {
  it("takes the underscore away before a base type only", () => {
    expect(plainNamespace("_semantic/decisions")).toBe("semantic/decisions");
    expect(plainNamespace("_episodic")).toBe("episodic");
    expect(plainNamespace("_procedural/runbooks/db")).toBe("procedural/runbooks/db");
    expect(plainNamespace("semantic/decisions")).toBe("semantic/decisions");
  });
  it("leaves the visibility prefixes and every other name as they are", () => {
    for (const path of ["_public/x", "_shared/acme", "_local", "_system/x", "_team/x", "_semantics/x", "team/_semantic/x", "constraints/security", ""]) {
      expect(plainNamespace(path)).toBe(path);
    }
  });
});

describe("baseTypeOfRoot", () => {
  it("names the base type of a root in either spelling", () => {
    expect(baseTypeOfRoot("semantic")).toBe("semantic");
    expect(baseTypeOfRoot("_episodic")).toBe("episodic");
    expect(baseTypeOfRoot("procedural")).toBe("procedural");
  });
  it("names none for another root", () => {
    for (const root of ["_shared", "semantics", "constructor", "toString", "__semantic", ""]) expect(baseTypeOfRoot(root)).toBeUndefined();
  });
});

describe("inNamespace", () => {
  it("finds a namespace and what is below it, in either spelling of both", () => {
    for (const held of ["semantic/policies", "_semantic/policies"]) {
      for (const within of ["semantic", "_semantic", "semantic/policies", "_semantic/policies"]) expect(inNamespace(held, within)).toBe(true);
      expect(inNamespace(held, "semantic/pol")).toBe(false);
      expect(inNamespace(held, "episodic")).toBe(false);
      expect(inNamespace(held, "semantic/policies/rate")).toBe(false);
    }
  });
  it("finds nothing for a concept without a namespace", () => {
    expect(inNamespace(undefined, "semantic")).toBe(false);
  });
});

describe("the namespaces an ontology offers", () => {
  const ontology = (id: string, namespaces: string, parent?: string) =>
    parseOntology(`ontology: { id: ${id}, version: 1.0.0${parent ? `, extends: [${parent}]` : ""} }\nnamespaces: ${namespaces}\n`, `${id}.ontology.yaml`).def!;
  const corpusOf = (...defs: Array<ReturnType<typeof ontology>>): Corpus => new Map(defs.map((d) => [d.id, d]));

  it("have no underscore before a base type, whichever way the ontology spells them", () => {
    for (const root of ["_semantic", "semantic"]) {
      const corpus = corpusOf(ontology("harbor", `{ ${root}: { children: { ports: { type_hint: semantic } } }, _shared: {} }`));
      expect([...visibleNamespaces("harbor", corpus).keys()].sort()).toEqual(["_shared", "semantic", "semantic/ports"]);
    }
  });
  it("are one namespace when an ontology and the one it extends spell it differently", () => {
    const corpus = corpusOf(
      ontology("base", "{ _semantic: { children: { ports: { description: Ports } } } }"),
      ontology("harbor", "{ semantic: { children: { ports: { type_hint: semantic } } } }", "base"),
    );
    expect([...visibleNamespaces("harbor", corpus).keys()].sort()).toEqual(["semantic", "semantic/ports"]);
    expect(visibleNamespaces("harbor", corpus).get("semantic/ports")).toMatchObject({ description: "Ports", type_hint: "semantic" });
  });
  it("show a conflict at the path without the underscore", () => {
    const corpus = corpusOf(
      ontology("north", "{ _semantic: { children: { ports: { type_hint: semantic } } } }"),
      ontology("south", "{ semantic: { children: { ports: { type_hint: episodic } } } }"),
      parseOntology("ontology: { id: harbor, version: 1.0.0, extends: [north, south] }\n", "harbor.ontology.yaml").def!,
    );
    expect(rulesOf(corpus).ontologyProblems("harbor").filter((p) => p.code === "namespace-conflict").map((p) => [p.path, p.message])).toEqual([
      [["namespaces", "semantic/ports", "type_hint"], "Ontologies that it extends give 'semantic/ports' a different type_hint. State it in 'harbor' (§10.8.7)."],
    ]);
  });
});
