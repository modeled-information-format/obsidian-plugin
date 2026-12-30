// The check of concepts against their ontologies as a vault shows it: MIF's
// shared cases through MifManager, the bundles that a bundle links to, and
// the attributes, codes and messages that the shared cases leave open.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { bundleProblemText, type BundleProblem } from "../src/engine";
import { loadYaml } from "../src/engine/yaml11";
import type { Disk } from "../src/linkedBundles";
import { MifManager } from "../src/manager";
import { OntologyStore } from "../src/ontologyStore";
import { DEFAULT_SETTINGS } from "../src/settings";
import { memoryAdapter, memoryApp } from "./support/obsidian-stub";

const ROOT = path.join(__dirname, "fixtures/ontology-check");
const CASES = path.join(ROOT, "cases");
const CODES = new Set(Object.keys(loadYaml(readFileSync(path.join(ROOT, "codes.yaml"), "utf8")) as object));
const walk = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).flatMap((f) => (statSync(path.join(dir, f)).isDirectory() ? walk(path.join(dir, f)) : [path.join(dir, f)])) : []);

/** A vault with these files; those under a dot-folder reach the plugin through the adapter only, as in Obsidian. */
async function open(files: Record<string, string>, bundleRoots: string[], disk?: Disk) {
  const v = memoryApp(Object.fromEntries(Object.entries(files).filter(([p]) => !p.split("/").some((s) => s.startsWith(".")))));
  const adapter = memoryAdapter(new Map(Object.entries(files)));
  Object.assign(v.app.vault, { adapter, configDir: "config" });
  const settings = { ...DEFAULT_SETTINGS, bundleRoots, defaultOntology: "", downloadOntologies: false };
  const store = new OntologyStore(v.app as never, "config/plugins/mif");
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

describe("MIF's shared cases in a vault", () => {
  interface Expected {
    problems: Array<{ code: string; record?: string; ontology?: string; place: string; severity: string }>;
  }
  for (const name of readdirSync(CASES).sort()) {
    it(name, async () => {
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
        const v = await open(vault(location, target), ["fleet"], disk);
        expect(v.manager.bundleInfo("fleet")!.configIssues).toEqual([]);
        expect(targets(v.codes("fleet/boat.md")), `${location} ${target}`).toEqual([]);
      }
    });

    it("are not read when the folder holds the bundle, or when it is not there", async () => {
      for (const [location, why] of [[base, "is this bundle or a folder that holds it"], ["../..", "is this bundle or a folder that holds it"], ["../../nowhere", "is not a folder"]] as const) {
        const v = await open(vault(location, `"urn:mif:${id(5)}"`), ["fleet"], disk);
        expect(v.manager.bundleInfo("fleet")!.configIssues, location).toEqual([expect.stringContaining(why)]);
      }
    });

    it("do not count a file with a reserved name as a concept", async () => {
      const v = await open(vault("../../quays", `"urn:mif:${id(6)}"`), ["fleet"], disk);
      expect(targets(v.codes("fleet/boat.md"))).toEqual(["warning missing-target relationships.0"]);
    });
  });
});
