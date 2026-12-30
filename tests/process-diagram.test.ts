// The process diagram (src/engine/process-diagram.ts): the records of an
// invented process give exactly the expected text, and the text, read back,
// holds each element and each relationship of the records and nothing else.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parse } from "yaml";

import {
  buildIndex, buildRegistry, hasProcessSettings, loadYaml, mermaidText, PROCESS_EXAMPLE, processesOf, processMarkdown, processMermaid, processModel, processPaths, processSettings, toBundleConcept, unusedNames, vaultBlockOf,
  type BundleConcept, type ProcessNames,
} from "../src/engine";

const DIR = join(__dirname, "fixtures", "process-diagram");
const files = readdirSync(DIR).filter((f) => f.endsWith(".md")).sort();
const text = new Map(files.map((f) => [f, readFileSync(join(DIR, f), "utf8")]));

const index = (texts: Map<string, string>, order = [...texts.keys()]) =>
  buildIndex(order.filter((f) => texts.has(f)).map((f) => toBundleConcept(f, texts.get(f)!)).filter((c): c is BundleConcept => c !== null), buildRegistry(null), order);
const namesOf = (yaml: string): ProcessNames => {
  const { names, problems } = processSettings(vaultBlockOf(loadYaml(yaml)));
  expect(problems).toEqual([]);
  return names!;
};
const names = namesOf(readFileSync(join(DIR, ".mif", "config.yaml"), "utf8"));
const repair = (texts = text, order?: string[]) => processModel(index(texts, order), names, "repair.md")!;
/** The records with one text replaced in one file. */
const changed = (file: string, from: string, to: string) => {
  expect(text.get(file)).toContain(from);
  return new Map(text).set(file, text.get(file)!.replace(from, to));
};

/** What a Mermaid label says once it is drawn. */
const said = (label: string) => label.split("<br/>").map((l) => l.replace(/#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))));
const ARROW: Record<string, string> = { "-->": "order", "-.->": "exception", "--o": "other" };

/** Elements and links read from the text alone. A line that is neither fails. */
function readBack(mermaid: string) {
  const lines = mermaid.split("\n");
  expect(lines[0]).toBe("flowchart TB");
  expect(lines[1]).toMatch(/^ {2}subgraph process\["[^"]*"\]$/);
  expect(lines[2]).toBe("    direction TB");
  expect(lines.at(-1)).toBe("  end");
  const elements = new Map<string, string[]>();
  const links: Array<{ from: string; to: string; form: string; label: string[] }> = [];
  for (const line of lines.slice(3, -1)) {
    const node = /^ {4}(n\d+)(?:\[\[|\(\[|\{\{|\[\/|\[|\{)"([^"]*)"(?:\]\]|\]\)|\}\}|\/\]|\]|\})$/.exec(line);
    const link = /^ {4}(n\d+) (-->|-\.->|--o)(?:\|"([^"]*)"\|)? (n\d+)$/.exec(line);
    if (node) {
      expect(elements.has(node[1]!)).toBe(false);
      elements.set(node[1]!, said(node[2]!));
    } else if (link) links.push({ from: elements.get(link[1]!)![0]!, to: elements.get(link[4]!)![0]!, form: ARROW[link[2]!]!, label: link[3] === undefined ? [] : said(link[3]) });
    else expect.fail(`neither an element nor a link: ${line}`);
  }
  return { elements: [...elements.values()].map(([name]) => name!), links };
}

/** The same from the records, read here without the engine. */
function fromRecords() {
  interface Entry { type: string; target: string }
  interface Way { name: string; when?: string; leads_to: string; otherwise?: boolean }
  const records = [...text.values()].map((t) => parse(t.split("---\n")[1]!) as { id: string; entity: { name: string; entity_id: string; ways?: Way[] }; relationships?: Entry[] });
  const byUrn = new Map(records.map((r) => [`urn:mif:${r.id}`, r]));
  const process = records.find((r) => r.entity.name === "Repair a bicycle")!;
  const inside = process.relationships!.filter((r) => r.type === "holds-part").map((r) => byUrn.get(r.target)!);
  const links = inside.flatMap((from) =>
    (from.relationships ?? []).flatMap((r) => {
      const to = byUrn.get(r.target);
      if (!to || !inside.includes(to)) return [];
      const form = r.type === "goes-to" ? "order" : r.type === "leaves-from" || r.type === "returns-to" ? "exception" : "other";
      const ways = (from.entity.ways ?? []).filter((w) => w.leads_to === to.entity.entity_id);
      const label = form === "order" ? ways.map((w) => (w.when ? `${w.name}: ${w.when}` : w.otherwise ? `${w.name}: otherwise` : w.name)) : [r.type];
      return [{ from: from.entity.name, to: to.entity.name, form, label }];
    }),
  );
  return { elements: inside.map((r) => r.entity.name), links };
}
const sorted = (list: unknown[]) => list.map((v) => JSON.stringify(v)).sort();

describe("the text of a process diagram", () => {
  it("is the expected file", async () => {
    await expect(processMarkdown(repair())).toMatchFileSnapshot("./fixtures/process-diagram/expected/repair.txt");
  });

  it("is the same in any order of the files", () => {
    const expected = processMarkdown(repair());
    for (const order of [[...files].reverse(), [...files.slice(7), ...files.slice(0, 7)]]) expect(processMarkdown(repair(text, order))).toBe(expected);
  });

  it("holds every element and relationship of the records, and nothing else", () => {
    const drawn = readBack(processMermaid(repair()));
    const stated = fromRecords();
    expect(stated.elements).toHaveLength(13);
    expect(stated.links.length).toBeGreaterThan(14);
    expect(sorted(drawn.elements)).toEqual(sorted(stated.elements));
    expect(sorted(drawn.links)).toEqual(sorted(stated.links));
  });

  it("lists each relationship that leads out, and has nothing to say of whole records", () => {
    const model = repair();
    expect(model.problems).toEqual([]);
    expect(model.subprocesses.map((l) => [l.type, l.name, l.path])).toEqual([["explained-in", "Order a part", "order-a-part.md"]]);
    expect(model.outward.map((l) => [l.type, l.name])).toEqual([
      ["run-by", "Mechanic"],
      ["run-by", "Mechanic"],
      ["needs-tool", "urn:mif:entity:tool:torque-wrench"],
    ]);
  });

  it("writes what Mermaid reads as syntax as character codes", () => {
    for (const label of ['a "b" [c] {d} <e>|f; #g & `h` *i* _j_ 5%% $k$ x@y =', "1. first", "12) next", "- item", "+ item", "https://x.example/a", "end"]) {
      const written = mermaidText(label);
      expect(written).not.toMatch(/["[\]{}<>|&`*_$@=]|%%|^[-+]|^\d+[.)]|\/\//);
      expect(said(written)).toEqual([label]);
    }
    expect(mermaidText(" two\n lines ")).toBe("two lines");
  });
});

describe("records that do not fit together", () => {
  const problems = (texts: Map<string, string>) => repair(texts).problems;

  it("names an element, and a target, that is not there", () => {
    const texts = new Map(text);
    texts.delete("test-ride.md");
    const model = repair(texts);
    expect(model.problems).toEqual([
      expect.stringMatching(/^'Repair a bicycle' contains urn:mif:\S+, which is not in this bundle\.$/),
      expect.stringMatching(/^'Both repaired' has the relationship 'goes-to' to urn:mif:\S+, which is not in this bundle\.$/),
    ]);
    expect(readBack(processMermaid(model)).elements).toHaveLength(12);
  });

  it("names a branch without a relationship, and a relationship without a branch", () => {
    expect(problems(changed("frame-sound.md", "leads_to: refused", "leads_to: handed-over"))).toEqual([
      "The branch 'Cracked: otherwise' of 'Is the frame sound?' leads to 'Bicycle handed over', and no relationship does.",
      "'Is the frame sound?' leads to 'Repair refused', and no branch does.",
    ]);
  });

  it("names a branch to something that is no element, or has no label", () => {
    expect(problems(changed("frame-sound.md", "leads_to: refused", "leads_to: nowhere"))).toEqual([
      "The branch 'Cracked: otherwise' of 'Is the frame sound?' leads to 'nowhere', which is the entity_id of no element of this process.",
      "'Is the frame sound?' leads to 'Repair refused', and no branch does.",
    ]);
    expect(problems(changed("frame-sound.md", "- name: Cracked\n    leads_to", "- leads_to"))[0]).toBe("Branch 2 of 'Is the frame sound?' has no label.");
  });

  it("draws an element of an unnamed type, and says so", () => {
    const model = repair(changed("test-ride.md", "entity_type: work-step", "entity_type: outing"));
    expect(model.problems).toEqual(["'Test ride' has the entity type 'outing', which process_diagram does not name."]);
    expect(processMermaid(model)).toContain('[/"Test ride<br/>outing"/]');
  });

  it("draws a relationship that is stated twice once, and says so", () => {
    const line = /- type: goes-to\n {2}target: \S+\n/.exec(text.get("test-ride.md")!)![0];
    const model = repair(changed("test-ride.md", line, line + line));
    expect(model.problems).toEqual(["'Test ride' states the relationship 'goes-to' to 'Do the brakes hold?' more than once."]);
    expect(model.links).toEqual(repair().links);
  });

  it("names a record that takes part in the flow and is not contained", () => {
    const line = new RegExp(`- type: holds-part\\n {2}target: urn:mif:${/id: (\S+)/.exec(text.get("lights.md")!)![1]!}\\n`).exec(text.get("repair.md")!)![0];
    expect(problems(changed("repair.md", line, ""))).toEqual([
      "The branch 'Lights' of 'Repair both' leads to 'lights', which is the entity_id of no element of this process.",
      "'Repair both' has the relationship 'goes-to' to 'Fix the lights <front|rear>; #1 first', which is no element of this process.",
      "'Fix the lights <front|rear>; #1 first' has the relationship 'goes-to' to 'Both repaired', and is no element of this process.",
    ]);
  });

  it("writes values as the record does, whatever YAML makes of them", () => {
    const texts = changed("brakes-hold.md", "name: Hold\n    when: The bicycle stops within 3 m\n    leads_to: handed-over", "name: Yes\n    when: 3.0\n    leads_to: 012");
    texts.set("handed-over.md", text.get("handed-over.md")!.replace("entity_id: handed-over\n  moment: end", "entity_id: 012\n  moment: No"));
    const model = repair(texts);
    expect(model.problems).toEqual([]);
    expect(model.links.flatMap((l) => l.branches)).toContain("Yes: 3.0");
    expect(model.elements.find((e) => e.path === "handed-over.md")!.details).toEqual(["No"]);
  });

  it("leaves out an explicit null, and takes a value that YAML merges in", () => {
    const none = repair(changed("brakes-hold.md", "when: It takes 3 m or more", "when: ~"));
    expect(none.problems).toEqual([]);
    expect(none.links.flatMap((l) => l.branches)).toContain("Slip");
    const texts = changed("brakes-hold.md", "- name: Slip\n    when: It takes 3 m or more\n", "- <<: {name: Slip, when: 4.0}\n");
    expect(repair(texts).links.flatMap((l) => l.branches)).toContain("Slip: 4");
  });

  it("tells two places in one document apart, and one between two elements only once", () => {
    const add = (lines: string) => repair(changed("test-ride.md", "relationships:\n", `relationships:\n${lines}`));
    const two = add("- type: run-by\n  target: /mechanic.md#a\n- type: run-by\n  target: /mechanic.md#b\n");
    expect(two.problems).toEqual([]);
    expect(two.outward).toHaveLength(repair().outward.length + 2);
    expect(add("- type: goes-to\n  target: /brakes-hold.md#a\n").problems).toEqual(["'Test ride' states the relationship 'goes-to' to 'Do the brakes hold?' more than once."]);
    expect(add("- type: run-by\n  target: '#a'\n").problems).toEqual(["'Test ride' states the relationship 'run-by' to '#a', which names no record."]);
  });

  it("names a condition that is not text", () => {
    expect(problems(changed("brakes-hold.md", "when: It takes 3 m or more", "when: [3, 4]"))).toEqual(["The condition of the branch 'Slip' of 'Do the brakes hold?' is not text."]);
  });

  it("names a relationship without a target, and knows a file that is no record", () => {
    const add = (lines: string) => changed("test-ride.md", "relationships:\n", `relationships:\n${lines}`);
    const none = repair(add("- type: run-by\n"));
    expect(none.problems).toEqual(["'Test ride' states the relationship 'run-by' without a target."]);
    expect(none.outward).toEqual(repair().outward);
    const form = repair(add("- type: uses-form\n  target: /forms/ride.pdf\n"), [...files, "forms/ride.pdf"]);
    expect(form.problems).toEqual([]);
    expect(form.outward.map((l) => l.target)).toContain("/forms/ride.pdf");
    expect(problems(add("- type: uses-form\n  target: /forms/ride.pdf\n"))).toEqual(["'Test ride' has the relationship 'uses-form' to /forms/ride.pdf, which is not in this bundle."]);
  });

  it("lists a relationship between the process and an element apart from those that lead out", () => {
    const model = repair(changed("repair.md", "relationships:\n", "relationships:\n- type: begins-with\n  target: /check.md\n"));
    expect(model.framed.map((l) => [l.type, l.name])).toEqual([["begins-with", "1. Check the bicycle: frame & wheels"]]);
    expect(model.outward).toEqual(repair().outward);
    expect(processMarkdown(model)).toContain("## Relationships between the process and its elements\n\n- Repair a bicycle: begins-with 1\\. Check the bicycle: frame \\& wheels");
  });

  it("keeps characters that Obsidian reads as syntax out of the words below", () => {
    const shown = processMarkdown(repair(new Map(text).set("mechanic.md", text.get("mechanic.md")!.replaceAll("'Mechanic'", "'~~$5~~ %%a%% ==b=='"))));
    expect(shown).toContain("run-by &#126;&#126;&#36;5&#126;&#126; &#37;&#37;a&#37;&#37; &#61;&#61;b&#61;&#61;");
  });

  it("does not hold a shared element's relationships in another process against this one", () => {
    const [ride, hold] = ["test-ride.md", "brakes-hold.md"].map((f) => /id: (\S+)/.exec(text.get(f)!)![1]!);
    const show = "e0a7a9a6-3f0b-4b61-9d35-6f8f0a5b7c11";
    const element = (id: string) => `- type: holds-part\n  target: urn:mif:${id}\n`;
    const record = (id: string, name: string, type: string, links: string) => `---\nid: ${id}\ntype: procedural\ncreated: 2026-01-01T00:00:00Z\ntitle: ${name}\nentity:\n  name: ${name}\n  entity_type: ${type}\nrelationships:\n${links}---\n\n# ${name}\n`;
    const texts = new Map(text)
      .set("sell.md", record("0b8a4e55-51a0-4f0e-8c0b-0f2f6b1f7a22", "Sell a bicycle", "workflow", element(show) + element(ride!)))
      .set("show.md", record(show, "Show the bicycle", "work-step", `- type: goes-to\n  target: urn:mif:${ride}\n`));
    expect(repair(texts).problems).toEqual([]);
    const sale = processModel(index(texts), names, "sell.md")!;
    expect(sale.problems).toEqual([]);
    expect(sale.outward.map((l) => [l.type, l.name])).toEqual([["goes-to", "Do the brakes hold?"]]);
    // Without the first process, nothing explains where the flow goes.
    texts.set("repair.md", texts.get("repair.md")!.replace(element(hold!), ""));
    expect(processModel(index(texts), names, "sell.md")!.problems).toEqual(["'Test ride' has the relationship 'goes-to' to 'Do the brakes hold?', which is no element of this process."]);
  });

  it("does not hold a shared decision's branch into another process against this one", () => {
    const hold = "09898588-c76b-5647-9f0e-67095786bb63";
    const pads = "751d5d69-038f-5c7e-b759-fc84f74397ae";
    const sell = (...ids: string[]) =>
      `---\nid: 0b8a4e55-51a0-4f0e-8c0b-0f2f6b1f7a22\ntype: procedural\ncreated: 2026-01-01T00:00:00Z\ntitle: Sell\nentity:\n  name: Sell\n  entity_type: workflow\nrelationships:\n${ids.map((id) => `- type: holds-part\n  target: urn:mif:${id}\n`).join("")}---\n\n# Sell\n`;
    const sale = (texts: Map<string, string>) => processModel(index(texts), names, "sell.md")!;

    // The decision and one of the two elements it leads to: the other is in the repair only.
    const shared = sale(new Map(text).set("sell.md", sell(hold, pads)));
    expect(shared.problems.filter((p) => p.includes("branch"))).toEqual([]);
    expect(shared.links.filter((l) => l.form === "order" && l.branches.length).map((l) => l.branches)).toEqual([["Slip: It takes 3 m or more"]]);
    expect(shared.outward.find((l) => l.name === "Bicycle handed over")!.branches).toEqual(["Hold: The bicycle stops within 3 m"]);
    expect(processMarkdown(shared)).toContain("goes-to Bicycle handed over (Hold: The bicycle stops within 3 m)");

    // Without the relationship that the branch follows, the branch is named here too.
    const handed = /^id: (.*)$/m.exec(text.get("handed-over.md")!)![1]!;
    const decision = text.get("brakes-hold.md")!;
    const alone = decision.replace(new RegExp(`- type: goes-to\\n  target: urn:mif:${handed}\\n`), "");
    expect(alone).not.toBe(decision);
    expect(sale(new Map(text).set("sell.md", sell(hold, pads)).set("brakes-hold.md", alone)).problems.join("\n")).toContain("leads to 'handed-over', which is the entity_id of no element of this process");

    // A branch to no element of either process is still named, in both.
    const wrong = changed("brakes-hold.md", "leads_to: handed-over", "leads_to: nowhere").set("sell.md", sell(hold, pads));
    const message = "The branch 'Hold: The bicycle stops within 3 m' of 'Do the brakes hold?' leads to 'nowhere', which is the entity_id of no element of this process.";
    expect(sale(wrong).problems).toContain(message);
    expect(repair(wrong).problems).toContain(message);

    // So is one to an element of a process that does not contain the decision.
    const repairs = text.get("repair.md")!;
    const entry = `- type: holds-part\n  target: urn:mif:${hold}\n`;
    expect(repairs).toContain(entry);
    const apart = new Map(text).set("sell.md", sell(hold, pads)).set("repair.md", repairs.replace(entry, ""));
    expect(sale(apart).problems).toContain("The branch 'Hold: The bicycle stops within 3 m' of 'Do the brakes hold?' leads to 'handed-over', which is the entity_id of no element of this process.");
  });

  it("holds a branch against the process if what contains both ends is no process", () => {
    const hold = "09898588-c76b-5647-9f0e-67095786bb63";
    const holder = (type: string) => `---\nid: 0b8a4e55-51a0-4f0e-8c0b-0f2f6b1f7a23\ntype: semantic\ncreated: 2026-01-01T00:00:00Z\ntitle: Shop\nentity:\n  name: Shop\n  entity_type: ${type}\nrelationships:\n- type: holds-part\n  target: urn:mif:${hold}\n- type: holds-part\n  target: handed-over.md\n---\n\n# Shop\n`;
    const handed = /^id: (.*)$/m.exec(text.get("handed-over.md")!)![1]!;
    const repairs = text.get("repair.md")!;
    const without = repairs.replace(`- type: holds-part\n  target: urn:mif:${handed}\n`, "");
    expect(without).not.toBe(repairs);
    const problems = (type: string) => repair(new Map(text).set("repair.md", without).set("shop.md", holder(type))).problems.filter((p) => p.includes("andover") || p.includes("handed"));
    expect(problems("workflow")).toEqual([]);
    const said = problems("department").join("\n");
    expect(said).toContain("leads to 'handed-over', which is the entity_id of no element of this process");
    expect(said).toContain("'Do the brakes hold?' has the relationship 'goes-to' to 'Bicycle handed over', which is no element of this process.");
  });

  it("still names a shared decision's relationship here that no branch takes", () => {
    const texts = changed("brakes-hold.md", "leads_to: brake-pads", "leads_to: handed-over");
    texts.set("sell.md", `---\nid: 0b8a4e55-51a0-4f0e-8c0b-0f2f6b1f7a22\ntype: procedural\ncreated: 2026-01-01T00:00:00Z\ntitle: Sell\nentity:\n  name: Sell\n  entity_type: workflow\nrelationships:\n- type: holds-part\n  target: urn:mif:09898588-c76b-5647-9f0e-67095786bb63\n- type: holds-part\n  target: urn:mif:751d5d69-038f-5c7e-b759-fc84f74397ae\n---\n\n# Sell\n`);
    const pads = /name: (.*)/.exec(text.get("brake-pads.md")!)![1]!.replace(/^'|'$/g, "");
    expect(processModel(index(texts), names, "sell.md")!.problems.filter((p) => p.includes("branch"))).toEqual([`'Do the brakes hold?' leads to '${pads}', and no branch does.`]);
  });

  it("says that a process contains no element", () => {
    expect(processModel(index(changed("order-a-part.md", "holds-part", "run-by")), names, "order-a-part.md")!.problems).toEqual(["'Order a part' contains no element."]);
  });
});

describe("the names of a bundle", () => {
  const at = "/obsidian_mif/process_diagram";
  const refused = (block: unknown) => {
    const { names: none, problems } = processSettings({ process_diagram: block });
    expect(none).toBeUndefined();
    return problems.map((p) => `${p.path} ${p.message}`);
  };

  it("are read from the example that the messages show", () => {
    expect(namesOf(PROCESS_EXAMPLE)).toEqual({ ...names, details: [] });
  });

  it("may be spelled as the records spell a relationship type", () => {
    const { names: read } = processSettings({ process_diagram: { processes: ["workflow"], contains: ["HoldsPart"], order: ["goes_to"] } });
    expect([read!.contains, read!.order]).toEqual([["holds-part"], ["goes-to"]]);
  });

  it("are asked for when the section is not there", () => {
    for (const block of [undefined, null, {}, { retrieval: {} }]) {
      expect(processSettings(block)).toEqual({ problems: [{ path: at, message: "is not there, so nothing says which records are a process" }] });
      expect(hasProcessSettings(block)).toBe(false);
    }
  });

  it("are refused when the section is wrong", () => {
    expect(refused("workflow")).toEqual([`${at} must be a map of names`]);
    expect(refused({ processes: ["workflow"], contains: [] })).toEqual([`${at}/contains must name at least one type`, `${at}/order must name at least one type`]);
    const right = { processes: ["a"], contains: ["b"], order: ["c"] };
    expect(refused({ ...right, steps: "step" })).toEqual([`${at}/steps must be a list of names`]);
    expect(refused({ ...right, setps: ["step"] })[0]).toMatch(/\/setps is not a key this plugin reads here/);
    expect(refused({ ...right, steps: ["a"] })).toEqual([`${at}/steps names 'a', which processes names too`]);
    expect(refused({ ...right, branches: { attribute: "ways", label: 3, where: "x" } })).toEqual([
      `${at}/branches/label must be a name`,
      `${at}/branches/where is not a key this plugin reads here; it reads attribute, label, target, condition, default`,
      `${at}/branches/target is missing`,
    ]);
  });

  it("are told when no record has them and a process needs them", () => {
    const i = index(text);
    expect(unusedNames(i, names)).toEqual([]);
    expect(unusedNames(i, { ...names, processes: ["workflow", "worfklow"], order: ["goes-too"] })).toEqual([
      "process_diagram/processes names the entity type 'worfklow', and no record of this bundle has it.",
      "process_diagram/order names the relationship type 'goes-too', and no record of this bundle has it.",
    ]);
    // A process may well have no exception, no event and no step that another process describes.
    expect(unusedNames(i, { ...names, events: ["none"], exceptions: ["none"], exceptionLinks: ["none"], describedBy: ["none"] })).toEqual([]);
    expect(unusedNames(i, { ...names, steps: ["work-stpe"], decisions: [], events: [], exceptions: [] })).toEqual(["process_diagram/steps names the entity type 'work-stpe', and no record of this bundle has it."]);
  });

  it("are told when a branch key finds nothing, because the conditions would be missing", () => {
    const i = index(text);
    const branches = names.branches!;
    expect(unusedNames(i, { ...names, branches: { ...branches, attribute: "wayz" } })).toEqual(["process_diagram/branches/attribute names 'wayz', and no decision of this bundle has it."]);
    expect(unusedNames(i, { ...names, branches: { ...branches, condition: "wehn" } })).toEqual(["process_diagram/branches/condition names 'wehn', and no branch in this bundle has it."]);
    // No branch need be a default, and no decision need be there.
    expect(unusedNames(i, { ...names, branches: { ...branches, default: "none" } })).toEqual([]);
    expect(unusedNames(i, { ...names, decisions: [] })).toEqual([]);
  });

  it("find the process of a record", () => {
    const i = index(text);
    expect(processPaths(i, names)).toEqual(["order-a-part.md", "repair.md"]);
    expect(processesOf(i, names, "repair.md")).toEqual(["repair.md"]);
    expect(processesOf(i, names, "lights.md")).toEqual(["repair.md"]);
    expect(processesOf(i, names, "mechanic.md")).toEqual([]);
  });
});
