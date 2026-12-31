// The check of concepts against their ontologies as a vault shows it: MIF's
// shared cases through MifManager, the bundles that a bundle links to, and
// the attributes, codes and messages that the shared cases leave open.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { bundleProblemText, chainSchema, declaredLink, entitySlug, relationshipTypesOf, retarget, typedOptions, type BundleProblem } from "../src/engine";
import { loadYaml } from "../src/engine/yaml11";
import { entityTypeToken } from "../src/engine/ontology-check";
import type { Disk } from "../src/linkedBundles";
import { MifManager } from "../src/manager";
import { OntologyStore } from "../src/ontologyStore";
import { DEFAULT_SETTINGS } from "../src/settings";
import { installDom } from "./support/dom";
import { memoryAdapter, memoryApp } from "./support/obsidian-stub";

const ROOT = path.join(__dirname, "fixtures/ontology-check");
const CASES = path.join(ROOT, "cases");
const CODES = new Set(Object.keys(loadYaml(readFileSync(path.join(ROOT, "codes.yaml"), "utf8")) as object));
const walk = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).flatMap((f) => (statSync(path.join(dir, f)).isDirectory() ? walk(path.join(dir, f)) : [path.join(dir, f)])) : []);

/** A vault with these files; those under a dot-folder reach the plugin through the adapter only, as in Obsidian. */
async function open(files: Record<string, string>, bundleRoots: string[], disk?: Disk, linkedFolders: string[] = []) {
  const v = memoryApp(Object.fromEntries(Object.entries(files).filter(([p]) => !p.split("/").some((s) => s.startsWith(".")))));
  const adapter = memoryAdapter(new Map(Object.entries(files)));
  Object.assign(v.app.vault, { adapter, configDir: "config" });
  const settings = { ...DEFAULT_SETTINGS, bundleRoots, defaultOntology: "", downloadOntologies: false, linkedFolders };
  const store = new OntologyStore(v.app as never, "config/plugins/mif");
  await store.loadCache();
  const manager = new MifManager(v.app as never, () => settings as never, store);
  manager.disk = () => disk;
  await manager.loadBundles();
  await manager.scanAll();
  const edit = async (p: string, text: string) => {
    await adapter.write(p, text);
    await v.app.vault.process(v.files.get(p)!, () => text);
    await manager.analyzeFile(v.files.get(p)! as never, { quiet: true });
    manager.rebuildIndexes();
  };
  const codes = (p: string) => manager.get(p)!.diagnostics.filter((d) => d.severity !== "info").map((d) => `${d.severity} ${d.code} ${d.path.join(".")}`);
  return { ...v, manager, edit, codes };
}

const place = (p: Array<string | number>) => p.reduce<string>((at, k) => (typeof k === "number" ? `${at}[${k}]` : at ? `${at}.${k}` : k), "");

// The cases that the plugin does not pass yet in a vault. One of them must fail.
const PENDING = new Set((loadYaml(readFileSync(path.join(__dirname, "ontology-check.pending.yaml"), "utf8")) as { vault: string[] | null }).vault ?? []);

describe("MIF's shared cases in a vault", () => {
  interface Expected {
    problems: Array<{ code: string; record?: string; ontology?: string; place: string; severity: string }>;
  }
  for (const name of readdirSync(CASES).sort()) {
    (PENDING.has(name) ? it.fails : it)(name, async () => {
      const dir = path.join(CASES, name);
      const files: Record<string, string> = {};
      for (const f of walk(dir)) {
        const at = path.relative(dir, f);
        const to = at.startsWith("ontologies/") ? `records/.mif/${at.replace(/(\.ontology)?\.yaml$/, ".ontology.yaml")}` : at;
        if (/\.(md|yaml)$/.test(to) && to !== "expected.yaml") files[to] = readFileSync(f, "utf8");
      }
      const { manager } = await open(files, ["records"]);
      const info = manager.bundleInfo("records")!;
      expect(info.configIssues).toEqual([]);
      const found = [
        ...info.ontologyProblems.map((p) => `${p.code} | ${p.ontology ?? "-"} | ${place(p.path)} | ${p.severity}`),
        ...manager.all().flatMap((a) => a.diagnostics.filter((d) => CODES.has(d.code)).map((d) => `${d.code} | ${String(a.frontmatter!.id)} | ${place(d.path)} | ${d.severity}`)),
      ];
      const { problems } = loadYaml(readFileSync(path.join(dir, "expected.yaml"), "utf8")) as Expected;
      const expected = problems.map((p) => `${p.code} | ${p.record ?? p.ontology ?? "-"} | ${p.place} | ${p.severity}`);
      // In a vault, an empty bundle is no mistake, and with no ontology at all each concept says that its own is not loaded.
      if (name === "no-records") expect(found).toEqual([]);
      else if (name === "no-ontologies") expect(new Set(found.map((f) => f.split(" | ")[0]))).toEqual(new Set(["ontology-not-found"]));
      else expect(found.sort()).toEqual(expected.sort());
    });
  }
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const note = (n: number, rest: string, body = "Text.") => `---\nid: ${id(n)}\ntype: semantic\ncreated: 2026-01-01T00:00:00Z\ntitle: Note ${n}\n${rest}\n---\n\n${body}\n`;
const HARBOR = `ontology: { id: harbor, version: "1.0.0" }
traits:
  measured: { fields: { depth: { type: number, minimum: 0 }, built: { type: string, format: date } } }
entity_types:
  - name: quay
    base: semantic
    traits: [measured]
    schema:
      required: [code]
      $defs: { code: { type: string, pattern: "^Q[0-9]+$" } }
      properties:
        code: { $ref: "#/$defs/code" }
        side: { enum: [north, south] }
        broken: { $ref: "#/$defs/nowhere" }
        lights: { type: array, items: { type: object, required: [color], properties: { color: { type: string } } } }
  - { name: boat, base: semantic }
relationships:
  moors-at: { from: [boat], to: [quay] }
`;
const quay = (n: number, attributes: string, rest = "") => note(n, `ontology: { id: harbor }\nentity: { name: Quay, entity_type: quay, ${attributes} }${rest}`);

describe("attribute values", () => {
  const found = async (attributes: string) => {
    const { manager } = await open({ ".mif/ontologies/harbor.ontology.yaml": HARBOR, "q.md": quay(1, attributes) }, [""]);
    return manager.get("q.md")!.diagnostics.filter((d) => d.path[0] === "entity").map((d) => `${d.severity} ${d.code} ${d.path.join(".")}: ${d.message}`);
  };

  it("are held to the schema of the entity type and of its traits, and say which", async () => {
    expect(await found("code: Q1, side: north, depth: 4.5")).toEqual([]);
    expect(await found("code: Q1, side: west, depth: -1")).toEqual([
      `error wrong-value entity.side: 'quay' does not allow this value of 'side': Instance does not match any of ["north","south"].`,
      "error wrong-value entity.depth: The trait 'measured' of 'quay' does not allow this value of 'depth': -1 is less than 0.",
    ]);
  });

  it("read a date without quotes as its text", async () => {
    expect(await found("code: Q1, built: 1999-12-31")).toEqual([]);
    expect(await found("code: Q1, built: long ago")).toEqual([expect.stringContaining("error wrong-value entity.built")]);
  });

  it("follow a $ref inside the schema of the type", async () => {
    expect(await found("code: 7")).toEqual([expect.stringContaining("error wrong-value entity.code")]);
    expect(await found("code: X1")).toEqual([expect.stringContaining("error wrong-value entity.code")]);
  });

  it("name the place inside a value", async () => {
    expect(await found("code: Q1, lights: [{ color: red }, { color: 3 }]")).toEqual([expect.stringMatching(/^error wrong-value entity\.lights: .*\(at 1\/color\)$/)]);
  });

  it("name all the forms where one of several is allowed", async () => {
    const { manager } = await open({ ".mif/ontologies/harbor.ontology.yaml": HARBOR.replace("enum: [north, south]", "anyOf: [{ type: string }, { type: number }]"), "q.md": quay(1, "code: Q1, side: true") }, [""]);
    const { message } = manager.get("q.md")!.diagnostics.find((d) => d.code === "wrong-value")!;
    expect(message).toContain('Expected "string"');
    expect(message).toContain('Expected "number"');
  });

  it("are held to a pattern with needless backslashes, and not to one that the plugin cannot read, which makes the ontology no worse", async () => {
    const codes = async (pattern: string, code: string) => {
      const { manager } = await open({ ".mif/ontologies/harbor.ontology.yaml": HARBOR.replace('"^Q[0-9]+$"', () => `'${pattern}'`), "q.md": quay(1, `code: "${code}"`) }, [""]);
      expect(manager.bundleInfo("")!.configIssues).toEqual([]);
      return manager.get("q.md")!.diagnostics.filter((d) => d.code.endsWith("value")).map((d) => d.code);
    };
    expect(await codes("^Q\\-[0-9\\-\\:]+$", "Q-1-2:3")).toEqual([]);
    expect(await codes("^Q\\-[0-9\\-\\:]+$", "Q1")).toEqual(["wrong-value"]);
    expect(await codes("^\\AQ", "Q1")).toEqual(["unchecked-value"]);
  });

  it("are a warning, and no error, where the definition cannot be used", async () => {
    expect(await found("code: Q1, broken: x")).toEqual([expect.stringMatching(/^warning unchecked-value entity\.broken: The value of 'broken' was not checked/)]);
  });
});

describe("an ontology's own problems", () => {
  it("name the file whose attribute schemas are not JSON Schema, or that has a type twice", async () => {
    const wrong = HARBOR.replace("minimum: 0", "minimum: low").replace("- { name: boat, base: semantic }", "- { name: quay, base: semantic }");
    const { manager } = await open({ ".mif/ontologies/harbor.ontology.yaml": wrong, "q.md": quay(1, "code: Q1") }, [""]);
    expect(manager.bundleInfo("")!.configIssues).toEqual([
      ".mif/ontologies/harbor.ontology.yaml: the entity type 'quay' is there twice",
      expect.stringMatching(/^\.mif\/ontologies\/harbor\.ontology\.yaml: traits\.measured\.depth is not a valid JSON Schema: /),
    ]);
  });

  it("name a downloaded file with such a problem once a concept uses it", async () => {
    const twice = HARBOR.replace("- { name: boat, base: semantic }", "- { name: quay, base: semantic }");
    const cached = { "config/plugins/mif/ontology-cache/harbor.ontology.yaml": twice };
    const used = await open({ ...cached, "q.md": quay(1, "code: Q1") }, [""]);
    expect(used.manager.ontologyIssues("")).toEqual([{ severity: "error", text: "mif-spec.dev/harbor.ontology.yaml: the entity type 'quay' is there twice" }]);
    expect((await open({ ...cached, "q.md": note(1, "tags: [a]") }, [""])).manager.ontologyIssues("")).toEqual([]);
  });

  it("are listed for the bundle, with the ontology and the place", async () => {
    const parent = (name: string, side: string) => `ontology: { id: ${name}, version: "1.0.0" }\nrelationships: { moors-at: { to: [${side}] } }\n`;
    const { manager } = await open({
      ".mif/ontologies/a.ontology.yaml": parent("a", "quay"),
      ".mif/ontologies/b.ontology.yaml": parent("b", "buoy"),
      ".mif/ontologies/c.ontology.yaml": 'ontology: { id: c, version: "1.0.0", extends: [a, b] }\n',
      "x.md": note(1, "ontology: { id: c }"),
    }, [""]);
    expect(manager.ontologyIssues("")).toEqual([{ severity: "error", text: "Ontology 'c', relationships.moors-at.to: Ontologies that it extends state 'to' of 'moors-at' differently. State it in 'c' (§10.8.7). (relationship-conflict)" }]);
    expect(bundleProblemText({ code: "repeated-entity", path: ["urn:mif:entity:berth:x"], message: "Twice.", severity: "warning" } satisfies BundleProblem)).toBe("urn:mif:entity:berth:x: Twice. (repeated-entity)");
    expect(bundleProblemText({ code: "fixed-core-type", path: ["relationship_types", 0, "inverse"], message: "Fixed.", severity: "warning" } satisfies BundleProblem)).toBe(".mif/config.yaml, relationship_types.0.inverse: Fixed. (fixed-core-type)");
  });

  it("leave out what a missing parent may declare, and say so on the concept", async () => {
    const { codes } = await open({ ".mif/ontologies/harbor.ontology.yaml": HARBOR.replace('version: "1.0.0" }', 'version: "1.0.0", extends: [sea] }'), "q.md": quay(1, "code: 7, extra: 1") }, [""]);
    expect(codes("q.md")).toEqual(["warning ontology-chain ontology", "error wrong-value entity.code"]);
  });
});

describe("one problem of a relationship", () => {
  it("is reported once: as missing-target for a concept with an ontology, as broken-target for one without", async () => {
    const rel = `\nrelationships: [{ type: relates-to, target: "urn:mif:${id(9)}" }]`;
    const { codes } = await open({ ".mif/ontologies/harbor.ontology.yaml": HARBOR, "q.md": quay(1, "code: Q1", rel), "plain.md": note(2, rel.trim()) }, [""]);
    expect(codes("q.md").filter((c) => c.includes("target"))).toEqual(["warning missing-target relationships.0"]);
    expect(codes("plain.md").filter((c) => c.includes("target"))).toEqual(["warning broken-target relationships.0.target"]);
  });

  it("is reported once for an undeclared type, and is still reported where the ontology's chain is not whole", async () => {
    const files = { ".mif/config.yaml": "relationship_types: []\n", "q.md": quay(1, "code: Q1", `\nrelationships: [{ type: "farm:grazes", target: /q.md }]`) };
    const types = (codes: string[]) => codes.filter((c) => c.includes("undeclared"));
    expect(types((await open({ ...files, ".mif/ontologies/harbor.ontology.yaml": HARBOR }, [""])).codes("q.md"))).toEqual(["error undeclared-relationship relationships.0"]);
    const partial = HARBOR.replace('version: "1.0.0" }', 'version: "1.0.0", extends: [sea] }');
    expect(types((await open({ ...files, ".mif/ontologies/harbor.ontology.yaml": partial }, [""])).codes("q.md"))).toEqual(["error undeclared-type relationships.0.type"]);
  });
});

describe("the configuration and the files of a bundle", () => {
  it("leave custom relationship types alone until relationship_types is there", async () => {
    const plain = note(1, 'relationships: [{ type: "farm:grazes", target: /p.md }]');
    const codes = async (config: string) => (await open({ ".mif/config.yaml": config, "p.md": plain }, [""])).codes("p.md").filter((c) => c.includes("undeclared-type"));
    expect(await codes("linked_bundles: []\n")).toEqual([]);
    expect(await codes("relationship_types: []\n")).toEqual(["error undeclared-type relationships.0.type"]);
  });

  it("declare the inverse of a type too, with the type's properties", async () => {
    const config = "relationship_types: [{ name: Feeds, namespace: farm, inverse: FedBy, properties: [{ name: amount, type: integer }] }]\nnamespaces: { farm: \"https://example.org/farm\" }\n";
    const codes = async (type: string, metadata: string) => {
      const v = await open({ ".mif/config.yaml": config, "p.md": note(1, `relationships: [{ type: "${type}", target: /p.md, metadata: { "farm:amount": ${metadata} } }]`) }, [""]);
      expect(v.manager.bundleInfo("")!.configIssues).toEqual([]);
      return v.codes("p.md").filter((c) => /undeclared-type|metadata/.test(c)).map((c) => c.split(" ")[1]);
    };
    expect(await codes("farm:fed-by", "2")).toEqual([]);
    expect(await codes("farm:fed-by", "much")).toEqual(await codes("farm:feeds", "much"));
    expect(await codes("farm:eats", "2")).toEqual(["undeclared-type"]);
  });

  it("do not ask for a file of an entity that a concept describes", async () => {
    const urn = "urn:mif:entity:berth:north";
    const files = { "b.md": note(2, `entities: [{ "@type": EntityReference, entity: { "@id": "${urn}" }, name: North }]`) };
    const unresolved = async (more: Record<string, string>) => (await open({ ...files, ...more }, [""])).manager.get("b.md")!.diagnostics.filter((d) => d.code === "entity-unresolved").length;
    expect(await unresolved({})).toBe(1);
    expect(await unresolved({ "a.md": note(1, `entity: { name: North, entity_type: berth, entity_id: north }`) })).toBe(0);
  });

  it("have one name for an entity type written with capitals", () => {
    expect(["APIEndpoint", "BoardGame", "IBMCloud", "Person"].map((t) => [entitySlug(t), entityTypeToken(t)])).toEqual([["api-endpoint", "api-endpoint"], ["board-game", "board-game"], ["ibm-cloud", "ibm-cloud"], ["person", "person"]]);
  });

  it("show the ends of a relationship that hold in the chain, whichever ontology states them", async () => {
    const own = 'ontology: { id: a-fleet, version: "1.0.0", extends: [harbor] }\nrelationships: { moors-at: { description: Lies at } }\n';
    const { manager } = await open({ ".mif/ontologies/harbor.ontology.yaml": HARBOR, ".mif/ontologies/a-fleet.ontology.yaml": own, "p.md": note(1, "ontology: { id: a-fleet }") }, [""]);
    const { corpus } = manager.bundleInfo("")!;
    expect(chainSchema("a-fleet", corpus).rels.get("moors-at")).toMatchObject({ from: ["boat"], to: ["quay"], description: "Lies at" });
    expect(relationshipTypesOf([corpus]).find((t) => t.type === "moors-at")).toMatchObject({ from: ["boat"], to: ["quay"], source: "a-fleet" });
  });

  it("name an entity file that no relationship can find", async () => {
    const { manager } = await open({ ".mif/entities/berth/north-quay.yaml": "name: North quay\n", "p.md": note(1, "tags: [a]") }, [""]);
    expect(manager.bundleInfo("")!.configIssues).toEqual([".mif/entities/berth/north-quay.yaml: has no usable id and type, so no relationship finds this entity"]);
  });

  it("let a symmetric relationship run against its ends in the ontology views too", async () => {
    const text = HARBOR.replace("moors-at:", "conflicts-with: { from: [boat], to: [quay] }\n  beside: { from: [boat], to: [quay], symmetric: true }\n  moors-at:");
    const { manager } = await open({ ".mif/ontologies/harbor.ontology.yaml": text, "p.md": note(1, "ontology: { id: harbor }") }, [""]);
    const schema = chainSchema("harbor", manager.bundleInfo("")!.corpus);
    expect(["conflicts-with", "beside", "moors-at"].map((t) => declaredLink(schema, t, "quay", "boat"))).toEqual([true, true, false]);
    expect(typedOptions(schema, "quay", "boat")).toEqual(["beside", "conflicts-with"]);
  });
});

describe("linked bundles", () => {
  const boat = (target: string) => note(1, `ontology: { id: harbor }\nentity: { name: Heron, entity_type: boat }\nrelationships: [{ type: moors-at, target: ${target} }]`);
  const vault = (location: string, target: string, more: Record<string, string> = {}) => ({
    "fleet/.mif/ontologies/harbor.ontology.yaml": HARBOR,
    "fleet/.mif/config.yaml": `linked_bundles: [{ name: quays, location: "${location}" }]\n`,
    "fleet/boat.md": boat(target),
    ...more,
  });
  const targets = (codes: string[]) => codes.filter((c) => /target|undeclared/.test(c));

  it("inside the vault are found by id and by path, and followed as they change", async () => {
    for (const target of [`"urn:mif:${id(5)}"`, "../quays/deep/q.md"]) {
      const v = await open(vault("../quays", target, { "quays/deep/q.md": quay(5, "code: Q1") }), ["fleet"]);
      expect(v.manager.bundleInfo("fleet")!.configIssues).toEqual([]);
      expect(targets(v.codes("fleet/boat.md")), target).toEqual([]);
      await v.app.vault.process(v.files.get("quays/deep/q.md")!, () => note(5, "ontology: { id: harbor }\nentity: { name: Otter, entity_type: boat }"));
      await v.manager.analyzeFile(v.files.get("quays/deep/q.md")! as never, { quiet: true });
      v.manager.rebuildIndexes();
      expect(targets(v.codes("fleet/boat.md")), target).toEqual(["error forbidden-target relationships.0"]);
      v.manager.forget("quays/deep/q.md");
      v.manager.rebuildIndexes();
      expect(targets(v.codes("fleet/boat.md")), target).toEqual(["warning missing-target relationships.0"]);
    }
  });

  it("count a file that is no concept, and a folder, as there", async () => {
    const more = { "quays/deep/q.md": quay(5, "code: Q1"), "quays/index.md": "# Quays\n", "quays/map.pdf": "pdf" };
    for (const target of ["../quays/index.md", "../quays/map.pdf", "../quays/deep", "../quays"]) {
      expect(targets((await open(vault("../quays", target, more), ["fleet"])).codes("fleet/boat.md")), target).toEqual([]);
    }
    const v = await open(vault("../quays", "../quays/map.pdf", more), ["fleet"]);
    v.manager.forget("quays/map.pdf");
    v.manager.rebuildIndexes();
    expect(targets(v.codes("fleet/boat.md"))).toEqual(["warning missing-target relationships.0"]);
    // A file that is no concept is not read when it changes.
    const read = vi.spyOn(v.app.vault as unknown as { cachedRead(f: unknown): Promise<string> }, "cachedRead");
    await v.manager.analyzeFile({ path: "quays/map.pdf" } as never, { quiet: true });
    expect(read).not.toHaveBeenCalled();
    v.manager.rebuildIndexes();
    expect(targets(v.codes("fleet/boat.md"))).toEqual([]);
  });

  it("leave out what is in a hidden folder, such as a deleted copy", async () => {
    const old = note(5, "ontology: { id: harbor }\nentity: { name: Otter, entity_type: boat }");
    const target = `"urn:mif:${id(5)}"`;
    expect(targets((await open(vault("../quays", target, { "quays/.trash/q.md": old, "quays/q.md": quay(5, "code: Q1") }), ["fleet"])).codes("fleet/boat.md"))).toEqual([]);
    expect(targets((await open(vault("../quays", target, { "quays/.trash/q.md": old, "quays/p.md": quay(6, "code: Q1") }), ["fleet"])).codes("fleet/boat.md"))).toEqual(["warning missing-target relationships.0"]);
  });

  it("are named when two of them hold the same concept, and the first one counts", async () => {
    const files = {
      ...vault("../quays", `"urn:mif:${id(5)}"`, { "quays/q.md": quay(5, "code: Q1"), "piers/q.md": note(5, "ontology: { id: harbor }\nentity: { name: Otter, entity_type: boat }") }),
      "fleet/.mif/config.yaml": "linked_bundles: [{ name: quays, location: ../quays }, { name: piers, location: ../piers }]\n",
    };
    const v = await open(files, ["fleet"]);
    expect(v.manager.bundleInfo("fleet")!.configIssues).toEqual(["fleet/.mif/config.yaml: linked bundles 'quays' and 'piers' both hold 1 concept with the same id; a relationship by id leads to the one in 'quays'"]);
    expect(targets(v.codes("fleet/boat.md"))).toEqual([]);
  });

  it("cannot be told from missing when the configuration is broken, so no link by id is reported", async () => {
    const files = { "a.md": note(1, `relationships: [{ type: relates-to, target: "urn:mif:${id(5)}" }]`) };
    const codes = async (config: string) => (await open({ ...files, ".mif/config.yaml": config }, [""])).codes("a.md").filter((c) => c.includes("target"));
    expect(await codes("linked_bundles: [\n")).toEqual([]);
    expect(await codes("linked_bundles: []\n")).toEqual(["warning broken-target relationships.0.target"]);
  });

  it("keep their other concepts when one file cannot be read", async () => {
    const files = vault("../quays", `"urn:mif:${id(5)}"`, { "quays/q.md": quay(5, "code: Q1"), "quays/shut.md": quay(6, "code: Q1") });
    const v = await open(files, ["fleet"]);
    const { adapter } = v.app.vault as unknown as { adapter: { read(p: string): Promise<string> } };
    const read = adapter.read.bind(adapter);
    adapter.read = async (p) => {
      if (p === "quays/shut.md") throw new Error("EACCES");
      return read(p);
    };
    await v.manager.loadBundles();
    v.manager.rebuildIndexes();
    expect(v.manager.bundleInfo("fleet")!.configIssues).toEqual(["fleet/.mif/config.yaml: linked bundle 'quays': 1 file or folder of ../quays could not be read; a relationship into one of them is reported as missing"]);
    expect(targets(v.codes("fleet/boat.md"))).toEqual([]);
  });

  it("are still found by path after the concept moves to another folder", () => {
    const text = `${boat("../quays/the%20q.md#berth").trimEnd()}\n\n## Relationships\n\n- moors-at [Q](../quays/the%20q.md#berth)\n`;
    const moved = retarget(text, { from: "boat.md", to: "old/deep/boat.md" }, new Map([["boat.md", "old/deep/boat.md"]]));
    expect(moved).toContain("target: ../../../quays/the%20q.md#berth");
    expect(moved).toContain("- moors-at [Q](../../../quays/the%20q.md#berth)");
    expect(retarget(moved, { from: "old/deep/boat.md", to: "boat.md" }, new Map([["old/deep/boat.md", "boat.md"]]))).toBe(text);
    expect(retarget(text, { from: "boat.md", to: "boat.md" }, new Map([["a.md", "b.md"]]))).toBe(text);
    // An escape that stands for a character with a meaning of its own stays as it is.
    const escaped = boat("../quays/R%26D%2C%23.md");
    expect(retarget(escaped, { from: "boat.md", to: "ship.md" }, new Map([["boat.md", "ship.md"]]))).toBe(escaped);
    expect(retarget(escaped, { from: "boat.md", to: "old/boat.md" }, new Map([["boat.md", "old/boat.md"]]))).toContain("target: ../../quays/R%26D%2C%23.md");
  });

  describe("in the relationships panel", () => {
    beforeAll(() => installDom());
    it("show the title of the concept, and call nothing missing that is there", async () => {
      const { RelatedView } = await import("../src/relations");
      const drawn = async (target: string) => {
        const v = await open(vault("../quays", target, { "quays/q.md": quay(5, "code: Q1") }), ["fleet"]);
        Object.assign(v.app.workspace, { on: () => ({}), getActiveFile: () => v.files.get("fleet/boat.md") });
        const host = { manager: v.manager, settings: { ...DEFAULT_SETTINGS }, cli: { unavailable: () => "off", onChange: () => () => {}, revision: 0 }, editRelationship: () => {} };
        const view = new (RelatedView as unknown as new (l: unknown, h: unknown) => { open(): Promise<void>; contentEl: HTMLElement })({ app: v.app }, host);
        await view.open();
        return view.contentEl.querySelector(".mif-rel-row")!.textContent;
      };
      expect(await drawn(`"urn:mif:${id(5)}"`)).toContain("Note 5 (quays)");
      expect(await drawn("../quays/q.md")).toContain("Note 5 (quays)");
      expect(await drawn(`"urn:mif:${id(9)}"`)).toContain("(missing)");
    });
  });

  it("spare a concept without an ontology the broken-target warning", async () => {
    const files = { ...vault("../quays", "x", { "quays/q.md": quay(5, "code: Q1") }), "fleet/boat.md": note(1, `relationships: [{ type: relates-to, target: "urn:mif:${id(5)}" }]`) };
    expect(targets((await open(files, ["fleet"])).codes("fleet/boat.md"))).toEqual([]);
  });

  it("that cannot be read are named, and their concepts count as missing", async () => {
    for (const [location, why] of [
      ["https://example.org/quays", "is a URI"], ["../nowhere", "is not a folder"], ["..", "is this bundle or a folder that holds it"], [".", "is this bundle or a folder that holds it"], ["../../quays", "is outside the vault, which can be read only on desktop"],
    ] as const) {
      const v = await open(vault(location, `"urn:mif:${id(5)}"`), ["fleet"]);
      expect(v.manager.bundleInfo("fleet")!.configIssues, location).toEqual([expect.stringContaining(`linked bundle 'quays': location ${location} ${why}`)]);
      expect(targets(v.codes("fleet/boat.md")), location).toEqual(["warning missing-target relationships.0"]);
    }
  });

  it("in a configuration that is not valid leave what they may hold unjudged", async () => {
    const files = { ...vault("../quays", `"urn:mif:${id(5)}"`), "fleet/.mif/config.yaml": "linked_bundles: [{ name: Quays, location: ../quays }, { name: a }]\n" };
    const v = await open(files, ["fleet"]);
    expect(v.manager.bundleInfo("fleet")!.configIssues).toEqual([
      "fleet/.mif/config.yaml/linked_bundles/0/name: must be in lowercase with hyphens",
      "fleet/.mif/config.yaml/linked_bundles/1: must have a name and a location, both text",
    ]);
    expect(v.codes("fleet/boat.md").filter((c) => c.includes("missing-target"))).toEqual([]);
  });

  describe("outside the vault", () => {
    const base = mkdtempSync(path.join(tmpdir(), "mif-linked-"));
    afterAll(() => rmSync(base, { recursive: true, force: true }));
    mkdirSync(path.join(base, "vault/fleet"), { recursive: true });
    mkdirSync(path.join(base, "quays/deep"), { recursive: true });
    writeFileSync(path.join(base, "quays/deep/q.md"), quay(5, "code: Q1"));
    writeFileSync(path.join(base, "quays/index.md"), quay(6, "code: Q1"));
    const disk: Disk = { base: path.join(base, "vault"), fs, path };

    it("are read from the disk, by a relative or an absolute location", async () => {
      for (const [location, target] of [["../../quays", `"urn:mif:${id(5)}"`], ["../../quays", "../../quays/deep/q.md"], [path.join(base, "quays"), `"urn:mif:${id(5)}"`], [path.join(base, "quays"), "../../quays/deep/q.md"]] as const) {
        const v = await open(vault(location, target), ["fleet"], disk, [base]);
        expect(v.manager.bundleInfo("fleet")!.configIssues).toEqual([]);
        expect(targets(v.codes("fleet/boat.md")), `${location} ${target}`).toEqual([]);
      }
    });

    it("are read only in a folder that the settings allow", async () => {
      const read = async (folders: string[]) => (await open(vault("../../quays", `"urn:mif:${id(5)}"`), ["fleet"], disk, folders)).manager.bundleInfo("fleet")!.configIssues;
      for (const folders of [[], [path.join(base, "other")], [path.join(base, "qua")], ["../.."]]) {
        expect(await read(folders), folders.join()).toEqual([expect.stringContaining(`Linked folders outside the vault does not list ${path.join(base, "quays")}`)]);
      }
      for (const folders of [[base], [path.join(base, "other"), path.join(base, "quays") + path.sep]]) expect(await read(folders), folders.join()).toEqual([]);
    });

    it("are not read when the folder holds the bundle, or when it is not there", async () => {
      for (const [location, why] of [[base, "is this bundle or a folder that holds it"], ["../..", "is this bundle or a folder that holds it"], ["../../nowhere", "is not a folder"]] as const) {
        const v = await open(vault(location, `"urn:mif:${id(5)}"`), ["fleet"], disk, [base]);
        expect(v.manager.bundleInfo("fleet")!.configIssues, location).toEqual([expect.stringContaining(why)]);
      }
    });

    it("do not count a file with a reserved name as a concept", async () => {
      const v = await open(vault("../../quays", `"urn:mif:${id(6)}"`), ["fleet"], disk, [base]);
      expect(targets(v.codes("fleet/boat.md"))).toEqual(["warning missing-target relationships.0"]);
    });
  });
});
