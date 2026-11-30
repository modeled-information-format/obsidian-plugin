// Acting on the relationship gap report: filters, decisions, and the changes
// made to notes, over the in-memory vault.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { decided, editRelationships, filterGaps, parseDecisions, serializeDecisions, type GapRow, type RelationshipOp } from "../src/engine";
import { countOps, DECISIONS_FILE, GapActions, mostOps } from "../src/gapActions";
import { HISTORY_KEPT, MemoryHistory } from "../src/gapHistory";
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
  it("keeps every pair that is shown at the threshold, and no other", () => {
    const scores = [1, 0.9999, 0.9967, 0.995, 0.9946, 0.99, 0.985, 0.05, 0.0549, 0.0551, 0.06, -0.06];
    const pairs = scores.map((c) => row(1, 2, c));
    for (let limit = -100; limit <= 100; limit++) {
      const at = limit / 100;
      const shown = (c: number) => Number(c.toFixed(2));
      expect(filterGaps(pairs, { min: at }, facts).map((r) => r.cosine), `min ${at}`).toEqual(scores.filter((c) => shown(c) >= at));
      expect(filterGaps(pairs, { max: at }, facts).map((r) => r.cosine), `max ${at}`).toEqual(scores.filter((c) => shown(c) <= at));
    }
    expect(filterGaps(pairs, { min: 1 }, facts).map((r) => r.cosine)).toEqual([1, 0.9999, 0.9967]);
  });
  it("compares more closely when the threshold is given more closely", () => {
    const pairs = [1, 0.9999, 0.9967, 0.9966, 0.995].map((c) => row(1, 2, c));
    const n = (min: number) => filterGaps(pairs, { min }, facts).map((r) => r.cosine);
    expect(n(0.997)).toEqual([1, 0.9999, 0.9967, 0.9966]);
    expect(n(0.9967)).toEqual([1, 0.9999, 0.9967]);
    expect(n(0.9999)).toEqual([1, 0.9999]);
    expect(filterGaps(pairs, { min: 1e-7 }, facts)).toHaveLength(5);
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
  it("plans, makes, and undoes far more than a hundred pairs", async () => {
    const n = 30;
    const id = (i: number) => `c0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const notes = Object.fromEntries(Array.from({ length: n }, (_, i) => [`m${i}.md`, note(1).replace(/id: .*/, `id: ${id(i)}`)]));
    const { acts, text } = await vault(notes);
    const rows: GapRow[] = [];
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) rows.push({ a: id(i), b: id(j), aPath: `m${i}.md`, bPath: `m${j}.md`, cosine: 0.9 });
    expect(rows).toHaveLength(435);
    const plan = acts.planAdd("", rows, "relates-to");
    expect([countOps(plan), plan.size, mostOps(plan)]).toEqual([870, 30, 29]);
    const r = await acts.apply(plan, { record: { root: "", by: "user", label: () => "all" } });
    expect(r).toMatchObject({ relationships: 870, skipped: [] });
    expect(acts.planAdd("", rows, "relates-to").size).toBe(0);
    await acts.undo("", r.entry!);
    expect((await text("m7.md")).replace(/^modified: .*\n/m, "")).toBe(notes["m7.md"]);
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

describe("how targets are written", () => {
  const n = (i: number, targets: string[] = []) => note(i, targets.length ? `relationships:\n${targets.map((t) => `  - type: uses\n    target: ${t}\n`).join("")}` : "");
  const pair = (a: string, b: string, i: number, j: number): GapRow => ({ ...row(i, j), aPath: a, bPath: b });
  const targets = (t: string) => [...t.matchAll(/type: relates-to\n\s+target: (\S+)/g)].map((m) => m[1]);
  const add = async (notes: Record<string, string>, a: string, b: string, i: number, j: number) => {
    const v = await vault(notes);
    const r = await v.acts.apply(v.acts.planAdd("", [pair(a, b, i, j)], "relates-to"), { record: { root: "", by: "user", label: () => "x" } });
    expect(r.skipped).toEqual([]);
    return { ...v, entry: r.entry!, got: [targets(await v.text(a)), targets(await v.text(b))] };
  };
  const kit = { "x/a.md": n(1, ["../y/c.md"]), "x/b.md": n(2, ["a.md"]), "y/c.md": n(3), "d.md": n(4) };

  it("is relative in a bundle that writes them so, from each note's own folder", async () => {
    const v = await add(kit, "x/b.md", "y/c.md", 2, 3);
    expect(v.got).toEqual([["../y/c.md"], ["../x/b.md"]]);
    expect(await v.text("x/b.md")).toContain("- relates-to [Example 3](../y/c.md)");
    expect((await add(kit, "x/a.md", "d.md", 1, 4)).got).toEqual([["../d.md"], ["x/a.md"]]);
  });

  it("resolves to the very notes, so the pair is not offered or added again", async () => {
    const v = await add(kit, "x/b.md", "y/c.md", 2, 3);
    expect(v.acts.edges(pair("x/b.md", "y/c.md", 2, 3))).toHaveLength(2);
    expect(v.acts.planAdd("", [pair("x/b.md", "y/c.md", 2, 3)], "relates-to").size).toBe(0);
  });

  it("is undone to the very text", async () => {
    const v = await add(kit, "x/b.md", "y/c.md", 2, 3);
    await v.acts.undo("", v.entry);
    for (const p of ["x/b.md", "y/c.md"] as const) expect((await v.text(p)).replace(/^modified: .*\n/m, "")).toBe(kit[p]);
  });

  it("is bundle-absolute in a bundle that writes them so, and in one that has none", async () => {
    expect((await add({ "x/a.md": n(1, ["/y/c.md"]), "x/b.md": n(2), "y/c.md": n(3) }, "x/b.md", "y/c.md", 2, 3)).got).toEqual([["/y/c.md"], ["/x/b.md"]]);
    expect((await add({ "a.md": n(1), "b.md": n(2) }, "a.md", "b.md", 1, 2)).got).toEqual([["/b.md"], ["/a.md"]]);
  });

  it("is as the note's own are before the bundle's, and the bundle's where a note has as many of each", async () => {
    const bundle = { "x/a.md": n(1, ["b.md", "c.md"]), "x/b.md": n(2, ["/x/a.md"]), "x/c.md": n(3, ["a.md", "/x/b.md"]), "x/d.md": n(4) };
    expect((await add(bundle, "x/b.md", "x/d.md", 2, 4)).got).toEqual([["/x/d.md"], ["b.md"]]);
    expect((await add(bundle, "x/c.md", "x/d.md", 3, 4)).got).toEqual([["d.md"], ["c.md"]]);
  });

  it("is not thrown off by a few written the other way, such as by an earlier version", async () => {
    const bundle = { "x/a.md": n(1, ["b.md", "c.md", "/x/d.md"]), "x/b.md": n(2, ["/x/c.md"]), "x/c.md": n(3, ["a.md", "b.md"]), "x/d.md": n(4, ["a.md"]) };
    expect((await add(bundle, "x/a.md", "x/b.md", 1, 2)).got[0]).toEqual([]);
    const w = await vault({ ...bundle, "x/e.md": note(1).replace(/id: .*/, "id: c0000000-0000-4000-8000-000000000005") });
    await w.acts.apply(w.acts.planAdd("", [pair("x/a.md", "x/e.md", 1, 5)], "relates-to"));
    expect([targets(await w.text("x/a.md")), targets(await w.text("x/e.md"))]).toEqual([["e.md"], ["a.md"]]);
  });

  it("is the bundle's where nine in ten agree, also in a note whose only targets were written the other way", async () => {
    const id = (i: number) => `c0000000-0000-4000-8000-${String(i).padStart(12, "0")}`;
    const many = (n: number, odd: string[]) => Object.fromEntries([...Array.from({ length: n }, (_, i) => [`x/m${i}.md`, note(1, `relationships:\n  - type: uses\n    target: m${(i + 1) % n}.md\n`).replace(/id: .*/, `id: ${id(100 + i)}`)]), ["x/odd.md", note(2, `relationships:\n${odd.map((t) => `  - type: uses\n    target: ${t}\n`).join("")}`)]]);
    const { targetStyle } = await import("../src/engine");
    const style = async (n: number, odd: string[]) => targetStyle((await vault(many(n, odd))).manager.indexOfRoot("")!, "x/odd.md");
    expect(await style(30, ["/x/m1.md", "/x/m2.md"])).toBe("relative");
    // Three in four is a preference, not a rule: the note's own goes first.
    expect(await style(30, Array.from({ length: 10 }, (_, i) => `/x/m${i}.md`))).toBe("path");
    // And a handful of targets is too few to go by.
    expect(await style(10, ["/x/m1.md"])).toBe("path");
  });

  it("counts paths only, and encodes what a link needs encoded", async () => {
    const bundle = { "x/a.md": n(1, ["urn:mif:c0000000-0000-4000-8000-000000000002", "https://example.test/x.md", "a%20b.md"]), "x/a b.md": n(2) , "y/c (1).md": n(3) };
    expect((await add(bundle, "x/a b.md", "y/c (1).md", 2, 3)).got).toEqual([["../y/c%20%281%29.md"], ["../x/a%20b.md"]]);
  });

  it("falls back to bundle-absolute where a relative name would be read as something else", async () => {
    const { styledTarget } = await import("../src/engine");
    const { manager } = await vault({ "x/a.md": n(1, ["b.md"]), "x/b.md": n(2) });
    const index = manager.indexOfRoot("")!;
    expect(styledTarget(index, "x/b.md", "x/plain.md")).toBe("plain.md");
    expect(styledTarget(index, "x/b.md", "x/urn:odd.md")).toBe("/x/urn:odd.md");
    expect(styledTarget(index, "x/b.md", "x/mailto:me.md")).toBe("/x/mailto:me.md");
  });
});

describe("undo history", () => {
  const record = { root: "", by: "user", label: (n: number, notes: number) => `${n} in ${notes}` };
  const bare = (s: string) => s.replace(/^modified: .*\n/m, "");
  async function set(notes?: Record<string, string>) {
    const h = await vault(notes);
    const history = new MemoryHistory();
    /** As after a restart: nothing remembered but the history. */
    const restart = () => new GapActions(h.v.app as never, h.manager, history);
    return { ...h, history, restart, acts: restart() };
  }
  const all = [1, 2, 3, 4].map((n) => `n${n}.md`);

  it("undoes a bulk change to the very text, after a restart", async () => {
    const { acts, restart, text } = await set();
    const before = await Promise.all(all.map(text));
    await acts.apply(acts.planAdd("", [row(1, 2), row(3, 4)], "relates-to"), { record });
    expect(await text("n1.md")).toContain("relates-to");
    const later = restart();
    const [entry] = await later.undoable("");
    expect(entry).toMatchObject({ label: "4 in 4", by: "user", root: "" });
    expect(await later.undo("", entry!.id)).toEqual({ done: 4, what: "notes", skipped: [], more: false });
    expect((await Promise.all(all.map(text))).map(bare)).toEqual(before);
    expect(await later.undoable("")).toEqual([]);
    await expect(later.undo("", entry!.id)).rejects.toThrow(/already/);
  });

  it("keeps several, and undoes any of them without the others", async () => {
    const { acts, restart, text } = await set();
    await acts.apply(acts.planAdd("", [row(1, 2)], "relates-to"), { record });
    await acts.apply(acts.planAdd("", [row(1, 3)], "relates-to"), { record });
    const entries = await restart().undoable("");
    expect(entries).toHaveLength(2);
    await restart().undo("", entries[1]!.id);
    expect(await text("n1.md")).not.toContain("/n2.md");
    expect(await text("n1.md")).toContain("/n3.md");
    await restart().undo("", entries[0]!.id);
    expect(await text("n1.md")).not.toContain("relates-to");
  });

  it("keeps what was written in a note since", async () => {
    const { acts, restart, text, v } = await set();
    await acts.apply(acts.planAdd("", [row(1, 2)], "relates-to"), { record });
    await v.app.vault.process(v.files.get("n1.md") as never, (t: string) => `${t}\nWritten since.\n`);
    const later = restart();
    await later.undo("", (await later.undoable(""))[0]!.id);
    expect(await text("n1.md")).toContain("Written since.");
    expect(await text("n1.md")).not.toContain("relates-to");
  });

  it("restores removed relationships with their metadata, and changed types", async () => {
    const own = { "n1.md": note(1, rel(["uses", 2])), "n2.md": note(2), "n3.md": note(3, rel(["uses", 4])), "n4.md": note(4) };
    const { acts, restart, text } = await set(own);
    await acts.apply(acts.planRemove([row(1, 2)]), { record });
    await acts.apply(acts.planRetype([row(3, 4)], "implements"), { record });
    for (const e of await restart().undoable("")) await restart().undo("", e.id);
    expect(bare(await text("n1.md"))).toBe(own["n1.md"]);
    expect(bare(await text("n3.md"))).toBe(own["n3.md"]);
  });

  it("undoes what was done when the action was stopped part way, and says that much", async () => {
    const { acts, restart, text } = await set();
    let n = 0;
    const r = await acts.apply(acts.planAdd("", [row(1, 2), row(3, 4)], "relates-to"), { record, stop: () => n++ >= 1 });
    expect(r.changed).toHaveLength(1);
    const later = restart();
    const [entry] = await later.undoable("");
    expect(entry!.label).toBe("1 in 1");
    expect((await later.undo("", entry!.id)).done).toBe(1);
    expect((await Promise.all(all.map(text))).join()).not.toContain("relates-to");
  });

  it("can undo a change Obsidian stopped in the middle of", async () => {
    const { acts, restart, history, text } = await set();
    const noted = vi.spyOn(history, "addNote");
    let calls = 0;
    const halt = new Promise<never>(() => {});
    noted.mockImplementation(async (id, n) => (++calls === 2 ? halt : MemoryHistory.prototype.addNote.call(history, id, n)));
    void acts.apply(acts.planAdd("", [row(1, 2)], "relates-to"), { record });
    await vi.waitFor(() => expect(calls).toBe(2));
    noted.mockRestore();
    const later = restart();
    await later.undo("", (await later.undoable(""))[0]!.id);
    expect(await text("n1.md")).not.toContain("relates-to");
  });

  it("leaves a note that is being edited, and undoes it when asked again", async () => {
    const { acts, restart, manager, text } = await set();
    await acts.apply(acts.planAdd("", [row(1, 2)], "relates-to"), { record });
    vi.mocked(manager.isBeingEdited).mockImplementation(async (f) => f.path === "n2.md");
    const later = restart();
    const id = (await later.undoable(""))[0]!.id;
    expect(await later.undo("", id)).toMatchObject({ done: 1, more: true, skipped: [{ path: "n2.md", why: "it is open and being edited" }] });
    vi.mocked(manager.isBeingEdited).mockResolvedValue(false);
    expect(await restart().undo("", id)).toMatchObject({ done: 1, more: false });
    expect(await text("n2.md")).not.toContain("relates-to");
  });

  it("changes nothing when undoing it cannot be recorded, and stops when that fails part way", async () => {
    const { acts, history, text, disk } = await set();
    const before = await Promise.all(all.map(text));
    const add = vi.spyOn(history, "add").mockRejectedValue(new Error("disk full"));
    await expect(acts.apply(acts.planAdd("", [row(1, 2)], "relates-to"), { record })).rejects.toThrow("disk full");
    await expect(acts.decide("", "unlinked", [row(1, 2)], "me")).rejects.toThrow("disk full");
    expect(await Promise.all(all.map(text))).toEqual(before);
    expect(disk.size).toBe(0);
    add.mockRestore();
    vi.spyOn(history, "addNote").mockRejectedValueOnce(new Error("disk full"));
    const r = await acts.apply(acts.planAdd("", [row(1, 2), row(3, 4)], "relates-to"), { record });
    expect(r.changed).toHaveLength(1);
    expect(r.skipped).toHaveLength(3);
    expect(r.skipped[0]!.why).toMatch(/could not be recorded/);
  });

  it("undoes decisions to what each pair held before", async () => {
    const { acts, restart } = await set();
    await acts.decide("", "mislinks", [row(1, 2)], "me");
    await acts.decide("", "unlinked", [row(1, 3)], "me");
    const before = await acts.decisions("");
    // One pair kept before, one already marked, one new.
    await acts.decide("", "unlinked", [row(1, 2), row(1, 3), row(3, 4)], "user");
    const later = restart();
    const [entry] = await later.undoable("");
    expect(entry!.label).toBe("2 pairs marked not related");
    expect(await later.undo("", entry!.id)).toMatchObject({ done: 2, what: "decisions" });
    expect(await later.decisions("")).toEqual(before);
  });

  it("leaves a pair that was decided again since", async () => {
    const { acts, restart } = await set();
    await acts.decide("", "unlinked", [row(1, 2), row(3, 4)], "user");
    const id = (await acts.undoable(""))[0]!.id;
    await acts.decide("", "mislinks", [row(1, 2)], "other");
    expect(await restart().undo("", id)).toMatchObject({ done: 1, skipped: [{ why: "it has been decided again since" }] });
    const left = [...(await acts.decisions("")).values()];
    expect(left).toMatchObject([{ decision: "keep", by: "other" }]);
  });

  it("offers decisions made together that were never recorded, such as by an earlier version", async () => {
    const { restart, disk } = await set();
    const entry = (decision: string, at: string) => ({ decision, at, by: "user" });
    const pairs = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`a${i}|b${i}`, entry("not-related", "2026-11-30T01:54:02Z")]));
    disk.set(DECISIONS_FILE, JSON.stringify({ version: 1, pairs: { ...pairs, "x|y": entry("keep", "2026-11-01T00:00:00Z") } }));
    const acts = restart();
    const entries = await acts.undoable("");
    expect(entries.map((e) => e.label)).toEqual(["100 pairs marked not related"]);
    expect(await acts.undo("", entries[0]!.id)).toMatchObject({ done: 100, skipped: [] });
    expect([...(await acts.decisions("")).keys()]).toEqual(["x|y"]);
  });

  it("lists nothing for an action that changed nothing, or for another bundle", async () => {
    const { acts } = await set();
    await acts.apply(new Map([["gone.md", [{ op: "add", type: "relates-to", target: "/n1.md" }]]]), { record });
    expect(await acts.undoable("")).toEqual([]);
    await acts.apply(acts.planAdd("", [row(1, 2)], "relates-to"), { record });
    expect(await acts.undoable("elsewhere")).toEqual([]);
  });

  it("keeps the latest actions only", async () => {
    const history = new MemoryHistory();
    for (let i = 0; i < HISTORY_KEPT + 5; i++) await history.add({ id: String(i), root: "", at: "t", by: "x", label: String(i) });
    expect((await history.list()).map((e) => e.id)).toEqual(Array.from({ length: HISTORY_KEPT }, (_, i) => String(HISTORY_KEPT + 4 - i)));
  });

  it("does not undo two things at once", async () => {
    const { acts } = await set();
    await acts.apply(acts.planAdd("", [row(1, 2)], "relates-to"), { record });
    const id = (await acts.undoable(""))[0]!.id;
    const [a, b] = await Promise.allSettled([acts.undo("", id), acts.undo("", id)]);
    expect([a.status, b.status]).toEqual(["fulfilled", "rejected"]);
  });

  it("puts every bulk change by an agent in the history", () => {
    const src = readFileSync(join(__dirname, "../src/mcpHost.ts"), "utf8");
    expect(src.match(/gapActions\.apply\(/g)).toHaveLength(1);
    expect(src).toMatch(/gapActions\.apply\(changes, \{[^]*?record: \{ root: bundle, by: who/);
  });
});

it("has no path to a note except the guarded write", () => {
  const src = readFileSync(join(__dirname, "../src/gapActions.ts"), "utf8");
  expect(src).not.toMatch(/vault\.(process|modify|create|delete)/);
});
