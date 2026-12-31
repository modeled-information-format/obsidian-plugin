// MIF's shared cases for the check of concepts against their ontologies
// (tests/fixtures/ontology-check, whose README says what they mean), run on
// the plugin's own diagnostics, by default and in strict mode.

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { buildIndex, buildRegistry, checkBundleOntologies, entityClaim, linkedBundle, linkedBundleEntries, parseMarkdown, parseOntology, rulesOf, semanticDiagnostics, toBundleConcept, type Corpus } from "../src/engine";
import { loadYaml } from "../src/engine/yaml11";

const ROOT = join(__dirname, "fixtures/ontology-check");
const CASES = join(ROOT, "cases");
const CODES = new Set(Object.keys(loadYaml(readFileSync(join(ROOT, "codes.yaml"), "utf8")) as object));

interface Expected {
  problems: Array<{ code: string; record?: string; ontology?: string; place: string; severity: string; strict?: string }>;
}
const walk = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).flatMap((f) => (statSync(join(dir, f)).isDirectory() ? walk(join(dir, f)) : [join(dir, f)])) : []);
const read = (p: string) => readFileSync(p, "utf8");
const placeOf = (path: Array<string | number>) => path.reduce<string>((at, k) => (typeof k === "number" ? `${at}[${k}]` : at ? `${at}.${k}` : k), "");

function problemsOf(name: string, strict: boolean): string[] {
  const dir = join(CASES, name);
  const records = join(dir, "records");
  const corpus: Corpus = new Map(walk(join(dir, "ontologies")).filter((f) => f.endsWith(".yaml")).map((f) => {
    const { def, errors } = parseOntology(read(f), relative(dir, f));
    expect(errors).toEqual([]);
    return [def!.id, def!] as const;
  }));
  const configPath = join(records, ".mif/config.yaml");
  const config = existsSync(configPath) ? loadYaml(read(configPath)) : null;
  const files = walk(records).map((f) => relative(records, f)).filter((f) => !f.startsWith("."));
  const index = buildIndex(files.filter((f) => f.endsWith(".md")).map((f) => toBundleConcept(f, read(join(records, f)))!), buildRegistry(config as never), files);
  const linked = linkedBundleEntries(config).entries.map((e) => {
    const root = join(records, e.location);
    return linkedBundle(e.name, relative(records, root), walk(root).map((f) => [relative(root, f), parseMarkdown(read(f)).frontmatter]));
  });
  const entities = walk(join(records, ".mif/entities")).flatMap((f) => entityClaim(read(f), relative(records, f)) ?? []);
  const report = checkBundleOntologies({ index, rules: rulesOf(corpus), entities, linked, strict });
  const line = (code: string, of: string, path: Array<string | number>, severity: string) => `${code} | ${of} | ${placeOf(path)} | ${severity}`;
  const out = report.bundle.map((p) => line(p.code, p.ontology ?? "-", p.path, p.severity));
  // With no ontology at all, that is the only problem of the bundle.
  if (corpus.size) {
    for (const c of index.concepts.values()) {
      const own = semanticDiagnostics(c.frontmatter, c.body, c.path, { corpus, reservedPrefixes: [], sharedAgreements: new Set(), entities: new Map(), downloadable: new Set(), strict }).diagnostics;
      for (const d of [...own, ...(report.concepts.get(c.path) ?? [])]) if (CODES.has(d.code)) out.push(line(d.code, String(c.frontmatter.id), d.path, d.severity));
    }
  }
  return out.sort();
}

// The cases that the plugin does not pass yet. One of them must fail.
const PENDING = new Set((loadYaml(read(join(__dirname, "ontology-check.pending.yaml"))) as { engine: string[] | null }).engine ?? []);

describe("MIF's shared cases", () => {
  const names = readdirSync(CASES).sort();
  it("are all here", () => expect(names).toHaveLength(166));
  it("has no pending case that is not there", () => expect([...PENDING].filter((n) => !names.includes(n))).toEqual([]));
  for (const name of names) {
    const { problems } = loadYaml(read(join(CASES, name, "expected.yaml"))) as Expected;
    for (const strict of [false, true]) {
      (PENDING.has(name) ? it.fails : it)(`${name}${strict ? " (strict)" : ""}`, () => {
        const expected = problems.map((p) => `${p.code} | ${p.record ?? p.ontology ?? "-"} | ${p.place} | ${strict ? (p.strict ?? p.severity) : p.severity}`).sort();
        expect(problemsOf(name, strict)).toEqual(expected);
      });
    }
  }
});
