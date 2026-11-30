// Acting on the relationship gap report: filters, decisions, and the changes
// made to notes, over the in-memory vault.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { decided, editRelationships, filterGaps, parseDecisions, serializeDecisions, type GapRow, type RelationshipOp } from "../src/engine";
import { countOps, DECISIONS_FILE, GapActions } from "../src/gapActions";
import { MifManager } from "../src/manager";
import { OntologyStore } from "../src/ontologyStore";
import { DEFAULT_SETTINGS } from "../src/settings";
import { memoryApp } from "./support/obsidian-stub";

const note = (n: number, extra = "") => `---
id: c0000000-0000-4000-8000-00000000000${n}
type: semantic
created: 2026-01-01T00:00:00Z
title: Example ${n}
entity:
  name: Example ${n}
  entity_type: ${n < 3 ? "example" : "other"}
${extra}---

# Example ${n}

Words of ${n}.
`;
const rel = (...r: [string, number][]) => `relationships:\n${r.map(([t, n]) => `  - type: ${t}\n    target: /n${n}.md\n    metadata:\n      why: kept\n`).join("")}`;
const row = (a: number, b: number, cosine = 0.9): GapRow => ({ a: `c0000000-0000-4000-8000-00000000000${a}`, b: `c0000000-0000-4000-8000-00000000000${b}`, aPath: `n${a}.md`, bPath: `n${b}.md`, cosine });

async function vault(notes: Record<string, string> = { "n1.md": note(1), "n2.md": note(2), "n3.md": note(3), "n4.md": note(4) }) {
  const v = memoryApp(notes);
  const disk = new Map<string, string>();
  const adapter = v.app.vault.adapter as unknown as Record<string, unknown>;
  Object.assign(adapter, { exists: async (p: string) => disk.has(p), read: async (p: string) => disk.get(p)!, write: async (p: string, t: string) => void disk.set(p, t) });
  const manager = new MifManager(v.app as never, () => ({ ...DEFAULT_SETTINGS, bundleRoots: [""] }), new OntologyStore(v.app as never, ".obsidian/plugins/mif"));
  await manager.loadBundles();
  await manager.scanAll();
  vi.spyOn(manager, "isBeingEdited").mockResolvedValue(false);
  const text = (p: string) => v.app.vault.read(v.files.get(p) as never) as Promise<string>;
  return { v, manager, disk, text, acts: new GapActions(v.app as never, manager) };
}

describe("filtering", () => {
  const facts = (p: string) => ({ entityType: p < "n3.md" ? "example" : "other", text: `title of ${p}` });
  const rows = [row(1, 2, 0.95), row(1, 3, 0.9), row(3, 4, 0.6)];
  it("keeps pairs by threshold, entity type, same type, and words", () => {
    const n = (f: Parameters<typeof filterGaps>[1]) => filterGaps(rows, f, facts).map((r) => r.cosine);
    expect(n({})).toEqual([0.95, 0.9, 0.6]);
    expect(n({ min: 0.9 })).toEqual([0.95, 0.9]);
    expect(n({ max: 0.6 })).toEqual([0.6]);
    expect(n({ entityType: "example" })).toEqual([0.95, 0.9]);
    expect(n({ sameType: true })).toEqual([0.95, 0.6]);
    expect(n({ query: "N3 title" })).toEqual([0.9, 0.6]);
    expect(filterGaps(rows, {}, facts, (r) => r.cosine === 0.9)).toHaveLength(2);
  });
});

describe("editing a note's relationships", () => {
  const add: RelationshipOp[] = [{ op: "add", type: "relates-to", target: "/n2.md" }, { op: "add", type: "relates-to", target: "/n3.md" }];
  it("adds several at once and undoes them to the same text", () => {
    const r = editRelationships(note(1), add);
    expect(r.done).toBe(2);
    expect(r.text).toContain("- relates-to [n3](/n3.md)".replace("[n3]", r.text.match(/\[([^\]]*)\]\(\/n3\.md\)/)![0].replace("(/n3.md)", "")));
    expect(editRelationships(r.text, r.undo).text.replace(/\n+$/, "")).toBe(note(1).replace(/\n+$/, ""));
    expect(editRelationships(r.text, add)).toMatchObject({ done: 0, text: r.text });
  });
  it("puts a removed relationship back where it was, with its metadata", () => {
    const text = note(1, rel(["uses", 2], ["uses", 3]));
    const r = editRelationships(text, [{ op: "remove", type: "uses", target: "/n2.md" }]);
    expect(r.text).not.toContain("target: /n2.md");
    const back = editRelationships(r.text, r.undo);
    expect(back.text.indexOf("/n2.md")).toBeLessThan(back.text.indexOf("/n3.md"));
    expect(back.text.match(/why: kept/g)).toHaveLength(2);
  });
  it("changes a type, keeping the rest, and never makes a second of the same", () => {
    const text = note(1, rel(["uses", 2]));
    const r = editRelationships(text, [{ op: "retype", type: "uses", target: "/n2.md", to: "relates-to" }]);
    expect(r.text).toContain("why: kept");
    expect(editRelationships(r.text, r.undo).text).toContain("type: uses");
    const both = note(1, rel(["uses", 2], ["relates-to", 2]));
    expect(editRelationships(both, [{ op: "retype", type: "uses", target: "/n2.md", to: "relates-to" }]).done).toBe(0);
  });
  it("passes over what no longer fits", () => {
    expect(editRelationships(note(1), [{ op: "remove", type: "uses", target: "/n2.md" }, { op: "retype", type: "uses", target: "/n2.md", to: "x" }])).toMatchObject({ done: 0, undo: [] });
  });
});

describe("decisions", () => {
  it("are read back as written, sorted one to a line", () => {
    const d = new Map([["b|c", { decision: "keep", at: "t", by: "x" }], ["a|b", { decision: "not-related", at: "t", by: "x" }]] as const) as never;
    const text = serializeDecisions(d);
    expect(text.indexOf("a|b")).toBeLessThan(text.indexOf("b|c"));
    expect([...parseDecisions(text)]).toHaveLength(2);
    expect(JSON.parse(serializeDecisions(new Map()))).toEqual({ version: 1, pairs: {} });
    expect(parseDecisions(undefined).size).toBe(0);
  });
  it("refuse a file that is not theirs rather than overwrite it", async () => {
    for (const bad of ["{", '{"version":2,"pairs":{}}', '{"version":1,"pairs":{"a|b":{"decision":"maybe"}}}']) expect(() => parseDecisions(bad)).toThrow();
    const { acts, disk } = await vault();
    disk.set(DECISIONS_FILE, "{ broken");
    await expect(acts.decide("", "unlinked", [row(1, 2)], "me")).rejects.toThrow(/could not be read/);
    expect(disk.get(DECISIONS_FILE)).toBe("{ broken");
  });
  it("are kept in the bundle, change no note, hold when made at once, and can be taken back", async () => {
    const { acts, disk, text } = await vault();
    const before = await text("n1.md");
    await Promise.all([acts.decide("", "unlinked", [row(1, 2)], "me"), acts.decide("", "unlinked", [row(3, 4)], "me"), acts.decide("", "mislinks", [row(1, 3)], "me")]);
    const d = await acts.decisions("");
    expect(d.size).toBe(3);
    expect([decided(d, "unlinked", row(2, 1)), decided(d, "mislinks", row(1, 2)), decided(d, "mislinks", row(1, 3))]).toEqual([true, false, true]);
    expect(await acts.decide("", "unlinked", [row(1, 2)], "me", false)).toBe(1);
    expect((await acts.decisions("")).size).toBe(2);
    expect([...disk.keys()]).toEqual([DECISIONS_FILE]);
    expect(await text("n1.md")).toBe(before);
  });
});

describe("changing notes", () => {
  it("declares the relationship on both notes, one write each, and undoes it", async () => {
    const { acts, text, manager } = await vault();
    const write = vi.spyOn(manager, "write");
    const plan = acts.planAdd("", [row(1, 2), row(1, 3)], "relates-to");
    expect(countOps(plan)).toBe(4);
    const r = await acts.apply(plan);
    expect(r).toMatchObject({ relationships: 4, skipped: [] });
    expect(write).toHaveBeenCalledTimes(3);
    expect(await text("n1.md")).toMatch(/target: \/n2\.md[\s\S]*target: \/n3\.md/);
    expect(await text("n2.md")).toContain("- relates-to [Example 1](/n1.md)");
    expect(await text("n1.md")).toMatch(/modified: 20/);
    expect(acts.planAdd("", [row(1, 2)], "relates-to").size).toBe(0);
    await acts.apply(r.undo);
    expect(await text("n1.md")).not.toContain("relates-to");
    expect(await text("n2.md")).not.toContain("relates-to");
  });
  it("declares only a type that reads the same from both ends", async () => {
    const { acts } = await vault();
    expect(acts.bothWays("")).toContain("relates-to");
    for (const t of ["supersedes", "derived-from", "part-of", "made-up"]) expect(() => acts.planAdd("", [row(1, 2)], t)).toThrow(/both ends/);
  });
  it("removes and retypes from either end, by type, and leaves history alone", async () => {
    const { acts, text } = await vault({ "n1.md": note(1, rel(["uses", 2], ["supersedes", 2])), "n2.md": note(2, rel(["implements", 1])), "n3.md": note(3), "n4.md": note(4) });
    expect(acts.edges(row(1, 2)).map((e) => [e.from, e.type])).toEqual([["n1.md", "uses"], ["n1.md", "supersedes"], ["n2.md", "implements"]]);
    expect(countOps(acts.planRemove([row(1, 2)]))).toBe(2);
    expect(countOps(acts.planRemove([row(1, 2)], "supersedes"))).toBe(0);
    expect(() => acts.planRetype([row(1, 2)], "supersedes")).toThrow(/history/);
    const re = await acts.apply(acts.planRetype([row(1, 2)], "relates-to", "uses"));
    expect(re.relationships).toBe(1);
    expect(await text("n1.md")).toContain("type: supersedes");
    await acts.apply(re.undo);
    const gone = await acts.apply(acts.planRemove([row(1, 2)]));
    expect(gone.relationships).toBe(2);
    expect(await text("n1.md")).toContain("type: supersedes");
    await acts.apply(gone.undo);
    expect(await text("n1.md")).toMatch(/type: uses[\s\S]*why: kept[\s\S]*type: supersedes/);
  });
  it("undoes a removal to the very text, or only the relationship when the note has changed since", async () => {
    const own = `${note(1, rel(["uses", 2]))}\n## Relationships\n\n- uses [Example 2](/n2.md)\n\n## After\n\nLater.\n`;
    const { acts, text, v } = await vault({ "n1.md": own, "n2.md": note(2), "n3.md": note(3) });
    const bare = (s: string) => s.replace(/^modified: .*\n/m, "");
    const gone = await acts.apply(acts.planRemove([row(1, 2)]));
    expect(await text("n1.md")).not.toContain("uses");
    await acts.apply(gone.undo, { restore: gone.texts });
    expect(bare(await text("n1.md"))).toBe(own);
    const again = await acts.apply(acts.planRemove([row(1, 2)]));
    await v.app.vault.process(v.files.get("n1.md") as never, (t: string) => `${t}\nWritten since.\n`);
    await acts.apply(again.undo, { restore: again.texts });
    expect(await text("n1.md")).toMatch(/Written since\./);
    expect(await text("n1.md")).toContain("why: kept");
  });
  it("skips a note being edited, gone, or changed meanwhile, and says so", async () => {
    const { acts, manager, text } = await vault();
    const before = await text("n2.md");
    vi.mocked(manager.isBeingEdited).mockImplementation(async (f) => f.path === "n2.md");
    const plan = acts.planAdd("", [row(1, 2)], "relates-to");
    plan.set("gone.md", [{ op: "add", type: "relates-to", target: "/n1.md" }]);
    const r = await acts.apply(plan);
    expect(r.changed).toEqual(["n1.md"]);
    expect(r.skipped).toEqual([{ path: "n2.md", why: "it is open and being edited" }, { path: "gone.md", why: "the note is gone" }]);
    expect(await text("n2.md")).toBe(before);
    expect([...r.undo.keys()]).toEqual(["n1.md"]);
  });
  it("stops when asked, and reports what was left", async () => {
    const { acts } = await vault();
    let n = 0;
    const r = await acts.apply(acts.planAdd("", [row(1, 2), row(3, 4)], "relates-to"), { stop: () => n++ >= 1 });
    expect(r.changed).toHaveLength(1);
    expect(r.skipped.map((s) => s.why)).toEqual(["stopped", "stopped", "stopped"]);
  });
  it("never writes a note into invalidity", async () => {
    const { acts, text } = await vault();
    const before = await text("n1.md");
    const r = await acts.apply(new Map([["n1.md", [{ op: "add", type: "", target: "" }]]]));
    expect(r.skipped[0]!.why).toMatch(/invalid/);
    expect(await text("n1.md")).toBe(before);
  });
});

it("has no path to a note except the guarded write", () => {
  const src = readFileSync(join(__dirname, "../src/gapActions.ts"), "utf8");
  expect(src).not.toMatch(/vault\.(process|modify|create|delete)/);
});
