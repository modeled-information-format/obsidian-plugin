// The ontology views (src/ontologyViews/views.cjs) rendered from the fixture
// profile: counts, markers, escaping, and well-formed SVG and HTML.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, it } from "vitest";

import type { OntologyProfile } from "../src/engine";
import type ViewsModule from "../src/ontologyViews/views.cjs";

const require = createRequire(import.meta.url);
const V = require("../src/ontologyViews/views.cjs") as typeof ViewsModule;
// Read loosely: some tests hand the views a profile the contract does not allow.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const p: any = JSON.parse(readFileSync(join(__dirname, "fixtures/ontology-profile/fixture-profile.json"), "utf8")) as OntologyProfile;

/** Every opened tag closes, in order: enough to catch broken SVG and HTML in a string. */
function balanced(s: string) {
  const voids = new Set(["br", "img", "input", "hr", "meta", "link"]);
  const stack: string[] = [];
  for (const m of s.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*?)(\/?)>/g)) {
    const [, close, tag = "", , self] = m;
    if (self || voids.has(tag)) continue;
    if (close) { assert.equal(stack.pop(), tag, `closing </${tag}> out of order`); } else stack.push(tag);
  }
  assert.equal(stack.length, 0, `unclosed: ${stack.join(", ")}`);
}

describe("ontology views", () => {
  it("rejects another profile version", () => {
    assert.throws(() => V.healthBoard({ ...p, profileVersion: 2 }), /version 2/);
  });
  it("tiles show the measures", () => {
    const s = V.healthTiles(p);
    assert.match(s, /5 of 6/); assert.match(s, /3 of 4/); assert.match(s, /59%/); assert.match(s, /of 51 links/);
    assert.match(s, /ov-alert/); balanced(s);
  });
  it("link mix has one bar per relationship in use, relates-to as untyped", () => {
    const s = V.linkMix(p);
    assert.equal((s.match(/<rect /g) || []).length, 3);
    assert.match(s, /class="ov-mix-untyped"/); balanced(s);
  });
  it("matrix marks the undeclared cell and the declared, unused one", () => {
    const s = V.usageMatrix(p);
    const und = s.match(/class="ov-cell ov-used ov-undeclared"[^>]*data-from="meeting" data-to="phase" data-rel="nested-in"/);
    assert.ok(und, "meeting to phase is outlined as undeclared");
    assert.ok(!/data-from="rule" data-to="capability" data-rel/.test(s), "rule binds capability is declared");
    assert.doesNotMatch(s, /relates-to/, "relates-to is left out of the matrix");
    balanced(s);
  });
  it("undeclared list escapes file names and links each file", () => {
    const s = V.undeclaredList(p);
    assert.match(s, /meeting nested-in phase/); assert.match(s, /Example &lt;retro&gt;/);
    assert.equal((s.match(/class="ov-open"/g) || []).length, 3); balanced(s);
  });
  it("growth draws three series over the history", () => {
    const s = V.growth(p);
    assert.equal((s.match(/<polyline /g) || []).length, 3); assert.match(s, /6 entity types/); balanced(s);
  });
  it("growth says so when there is too little history", () => {
    assert.match(V.growth({ ...p, history: [p.history[0]] }), /Not enough history/);
  });
  it("board composes every view", () => {
    const s = V.healthBoard(p);
    for (const c of ["ov-tiles", "ov-mix", "ov-matrix", "ov-undeclared-list", "ov-growth"]) assert.ok(s.includes(c), c);
    balanced(s);
  });
  it("layers stack the chain, most derived first", () => {
    assert.deepEqual(V.layers(p), [["example"], ["base"]]);
  });
  it("atlas map has a tile per type, dashed when unused, marked when defined twice", () => {
    const s = V.atlasMap(p);
    assert.equal((s.match(/class="ov-type /g) || []).length, p.types.length);
    assert.match(s, /ov-type ov-unused" data-type="role"/);
    assert.match(s, /ov-dup" data-type="document"/);
    assert.match(s, /4 of 5 types used/);
    assert.ok(s.indexOf('data-ontology="example"') < s.indexOf('data-ontology="base"'), "derived ontology first");
    balanced(s);
  });
  it("type card shows attribute fill and relationships in use and unused", () => {
    const s = V.typeCard(p, "capability");
    assert.match(s, /level<\/td>.*?60%/s);
    assert.match(s, /\u2190 <b>binds<\/b>.*?12/s);
    assert.match(s, /owned-by<\/b>.*?unused/s);
    balanced(s);
  });
  it("type card names undeclared links and duplicate definitions", () => {
    assert.match(V.typeCard(p, "meeting"), /In use, not declared: meeting nested-in phase \(3\)/);
    assert.match(V.typeCard(p, "document"), /Defined in base and example/);
    assert.match(V.typeCard(p, "nothing"), /No type named nothing/);
  });
  it("atlas opens on the most used type", () => {
    const s = V.atlas(p);
    assert.match(s, /ov-card" data-type="capability"/); balanced(s);
  });
  it("neighborhood joins declared and used relationships, leaves relates-to out", () => {
    const h = V.neighborhood(p, "capability");
    assert.deepEqual(h.neighbors.map((e) => [e.type, e.count, e.declared]), [["rule", 12, true], ["role", 0, true]]);
    assert.deepEqual(h.neighbors[0]!.rels, [{ rel: "binds", dir: "in", count: 12, declared: true }]);
    assert.deepEqual(h.self, [{ rel: "nested-in", count: 6, declared: true }]);
    assert.deepEqual(V.neighborhood(p, "meeting").neighbors.map((e) => [e.type, e.declared]), [["phase", false]]);
  });
  it("lens graph draws used, unused, and undeclared edges, and a node per neighbor", () => {
    const s = V.lensGraph(p, "capability");
    assert.match(s, /ov-edge ov-edge-used/); assert.match(s, /ov-edge ov-edge-unused/);
    assert.match(s, /ov-node ov-unused" data-type="role"/); assert.match(s, /binds \u2190/);
    assert.equal((s.match(/class="ov-node /g) || []).length, 2);
    assert.match(V.lensGraph(p, "meeting"), /ov-edge ov-edge-undeclared/);
    balanced(s);
  });
  it("inspector matches gaps on a type name with regular expression characters as plain text", () => {
    const q = JSON.parse(JSON.stringify(p));
    q.types.push({ ...q.types.find((t: { name: string }) => t.name === "role"), name: "a.b(c" });
    q.gaps.push({ key: "fix:type:a.b(c:undefined", action: "fix", what: "a.b(c is used but not defined", count: 1 });
    q.gaps.push({ key: "fix:type:axb(c:undefined", action: "fix", what: "axb(c is used but not defined", count: 1 });
    const s = V.lensInspector(q, "a.b(c");
    assert.match(s, /a\.b\(c is used but not defined/); assert.doesNotMatch(s, /axb\(c is used/);
  });
  it("inspector gives feedback and the host's actions", () => {
    const s = V.lensInspector(p, "capability", { actions: [{ id: "atlas", label: "Open in <atlas>" }] });
    assert.match(s, /1 declared neighbor never used: role/);
    assert.match(s, /capability nested-in capability: 6/);
    assert.match(s, /data-action="atlas" data-type="capability">Open in &lt;atlas&gt;/);
    assert.match(V.lensInspector(p, "meeting"), /30 relates-to links beside 3 typed ones/);
    assert.match(V.lensInspector(p, "meeting"), /3 typed links the ontology does not declare/);
    assert.match(V.lensInspector(p, "meeting"), /Gap \(propose\): nested-in from meeting to phase/);
    assert.match(V.lensInspector(p, "document"), /Defined in base and example/);
    assert.match(V.lensInspector(p, "nothing"), /No type named nothing/);
    balanced(s);
  });
  it("lens opens on the most used type with one option per type", () => {
    const s = V.lens(p, null, { follow: true });
    assert.match(s, /ov-lens-view" data-type="capability"/);
    assert.equal((s.match(/<option /g) || []).length, p.types.length);
    assert.match(s, /class="ov-follow"/); balanced(s);
  });
  it("mermaid overview counts kit links only in kit scope, and marks undeclared links", () => {
    const all = V.mermaidOverview(p, { scope: "all" }).mermaid;
    assert.match(all, /T_meeting \.\.> T_phase : nested-in 3, not declared/);
    assert.match(all, /T_rule --> T_capability : binds 12/);
    assert.doesNotMatch(all, /relates-to/);
    const kit = V.mermaidOverview(p, { scope: "kit" });
    assert.doesNotMatch(kit.mermaid, /meeting|phase/, "no note-made link in the kit scope");
    assert.match(kit.mermaid, /class T_capability\["capability \u00b7 /);
  });
  it("mermaid overview merges types that link the same way", () => {
    const q = JSON.parse(JSON.stringify(p));
    q.types.push({ ...q.types.find((t: { name: string }) => t.name === "rule"), name: "law", count: { kit: 2, notes: 0, entities: 0, total: 2 } });
    q.pairs.push({ from: "law", rel: "binds", to: "capability", count: 4, kitCount: 4, declared: true });
    const s = V.mermaidOverview(q, { scope: "kit" }).mermaid;
    assert.match(s, /\["rule, law \u00b7 7"\]/); assert.match(s, /binds 16/);
  });
  it("mermaid per ontology draws every type and marks unused and undeclared relationships", () => {
    const s = V.mermaidOntology(p, "example", { scope: "all" });
    assert.match(s, /class T_role\["role \u00b7 0"\]/);
    assert.match(s, /T_capability \.\.> T_role : owned-by unused/);
    assert.match(s, /T_meeting \.\.> T_phase : nested-in 3, not declared/);
  });
  it("mermaid labels write a prefixed relationship name and quotes as entity codes", () => {
    const q = JSON.parse(JSON.stringify(p));
    q.relationships.push({ name: "farm:purchased-from", ontology: "example", from: ["capability"], to: ["role"] });
    q.pairs.push({ from: "capability", rel: "farm:purchased-from", to: "role", count: 5, kitCount: 5, declared: true });
    q.types.push({ ...q.types.find((t: { name: string }) => t.name === "role"), name: 'say"what', count: { kit: 1, notes: 0, entities: 0, total: 1 } });
    const ov = V.mermaidOverview(q, { scope: "all" }).mermaid, one = V.mermaidOntology(q, "example", { scope: "all" });
    for (const s of [ov, one]) {
      assert.match(s, / : farm#58;purchased-from 5/);
      for (const line of s.split("\n").filter((l: string) => / -->| \.\.>/.test(l))) assert.equal(line.split(":").length, 2, line);
    }
    assert.match(one, /class T_say_what\["say#quot;what/);
  });
  it("counts a prefixed relationship name toward its declaration in the per-ontology diagram, the type card, and the Lens", () => {
    const q = JSON.parse(JSON.stringify(p));
    q.pairs.push({ from: "capability", rel: "ex:owned-by", to: "role", count: 3, kitCount: 3, declared: true });
    assert.match(V.mermaidOntology(q, "example", { scope: "all" }), /T_capability --> T_role : owned-by 3/);
    assert.doesNotMatch(V.typeCard(q, "capability"), /owned-by<\/b>.*?unused/s);
    const nb = V.neighborhood(q, "capability").neighbors.find((n: { type: string }) => n.type === "role");
    assert.deepEqual(nb!.rels.map((r: { rel: string; count: number }) => [r.rel, r.count]), [["owned-by", 3]]);
  });
  it("per-ontology diagrams draw only the pairs in use of a relationship in use, and name the rest", () => {
    const q = JSON.parse(JSON.stringify(p));
    q.types.push(...["a", "b", "c"].map((name) => ({ ...q.types.find((t: { name: string }) => t.name === "role"), name })));
    q.relationships.push({ name: "concerns", ontology: "example", from: ["a", "b"], to: ["c", "role"] });
    let s = V.mermaidOntology(q, "example", { scope: "all" });
    assert.doesNotMatch(s, /concerns/);
    assert.match(V.diagramsMarkdown(q, { scope: "all" }), /Declared with no link in use, not drawn: concerns \(4 pairs\)\./);
    q.pairs.push({ from: "a", rel: "concerns", to: "c", count: 2, kitCount: 2, declared: true });
    s = V.mermaidOntology(q, "example", { scope: "all" });
    assert.match(s, /T_a --> T_c : concerns 2/); assert.equal((s.match(/concerns/g) || []).length, 1);
    assert.match(V.diagramsMarkdown(q, { scope: "all" }), /Declared pairs not in use, not drawn: concerns 3\./);
  });
  it("diagrams markdown has the overview and a section per ontology with types", () => {
    const s = V.diagramsMarkdown(p, { scope: "kit" });
    assert.match(s, /^### Overview/m); assert.match(s, /^### example 1\.2\.0/m); assert.match(s, /^### base /m);
    assert.equal((s.match(/```mermaid/g) || []).length, 4); assert.match(s, /^### Legend/m);
    assert.match(s, /1 entity type and 0 relationships/);
  });
  it("mermaid boxes take their ontology's color, dashed when unused, with a legend", () => {
    const s = V.mermaidOntology(p, "example", { scope: "all" });
    assert.match(s, /style T_capability fill:#FFE1D6,stroke:#E04A1A,stroke-width:2px,color:#1E1E1E\n/);
    assert.match(s, /style T_role fill:#FFE1D6,stroke:#E04A1A,stroke-width:2px,color:#1E1E1E,stroke-dasharray:5 4/);
    assert.match(V.mermaidOntology(p, "base", { scope: "all" }), /style T_document fill:#D5EEF1/);
    const l = V.mermaidLegend(p, { scope: "all" });
    assert.match(l, /example \u00b7 4 of 5 types in use/); assert.match(l, /T_ontology_example --\|> T_ontology_base : extends/); assert.match(l, /style T_ontology_base fill:#D5EEF1/);
    assert.match(V.mermaidLegend(p, { palette: [["#111111", "#222222"]] }), /fill:#111111/);
  });
  it("mermaid overview keeps types from different ontologies in separate boxes", () => {
    const q = JSON.parse(JSON.stringify(p));
    q.types.push({ ...q.types.find((t: { name: string }) => t.name === "document"), name: "law", ontology: "base", definedIn: ["base"], count: { kit: 2, notes: 0, entities: 0, total: 2 } });
    q.pairs.push({ from: "law", rel: "binds", to: "capability", count: 4, kitCount: 4, declared: true });
    const s = V.mermaidOverview(q, { scope: "kit" }).mermaid;
    assert.match(s, /\["rule \u00b7 5"\]/); assert.match(s, /\["law \u00b7 2"\]/);
  });
  it("stylesheet uses only theme variables for color", () => {
    assert.doesNotMatch(V.CSS, /#[0-9a-fA-F]{3,6}\b/);
  });

  it("names the profiled ontology and the extendable ones, not a particular vault's", () => {
    const s = V.healthBoard(p);
    assert.match(s, /ov-meta">example 1\.2\.0/);
    assert.match(s, /at each commit that changed example\./);
    assert.match(V.typeCard(p, "capability"), /10 documents, 0 notes/);
  });
  it("lets the host replace how markup is inserted", () => {
    const seen: string[] = [];
    const was = V.setHTML;
    V.setHTML = (_el, html) => void seen.push(html);
    try {
      const el = { addEventListener() {}, removeEventListener() {} } as unknown as HTMLElement;
      V.bindLens(el, p, {}).draw("rule");
    } finally {
      V.setHTML = was;
    }
    assert.equal(seen.length, 1);
    assert.match(seen[0]!, /ov-lens-view" data-type="rule"/);
  });
  it("the plugin stylesheet carries every view rule and maps every --ov- variable to the theme", () => {
    const css = readFileSync(join(__dirname, "../styles.css"), "utf8");
    for (const line of V.CSS.split("\n")) assert.ok(css.includes(line), `styles.css lacks: ${line}`);
    const used = new Set([...V.CSS.matchAll(/var\((--ov-[a-z0-9-]+)/g)].map((m) => m[1]!));
    for (const v of used) if (v !== "--ov-level") assert.match(css, new RegExp(`${v}:var\\(--`), `styles.css maps ${v}`);
  });
});
