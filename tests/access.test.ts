// Access tracking that does not write into notes: the engine's data shape,
// merge and throttle; the bundle's local-state folder; and MifManager over the
// in-memory vault, where reading must change no note and no ledger.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { ACCESS_FLUSH_MS } from "../src/accessStore";
import {
  accessCleanLines, accessFields, accessKey, analyze, conceptHash, foldAccess, freshness, laterOf, LOCAL_ACCESS_FIELD, parseAccess, parseMarkdown, recordAccess,
  serializeAccess, stripAccessFields, temporalDiagnostics, type AccessLog,
} from "../src/engine";
import { ensureLocalDir, localPath, readLocalFile, writeLocalFile } from "../src/localState";
import { MifManager } from "../src/manager";
import { DEFAULT_SETTINGS, loadSettings, type MifSettings } from "../src/settings";
import { MarkdownView, memoryAdapter, memoryApp } from "./support/obsidian-stub";

const WIDGET_ID = "11111111-2222-4333-8444-555555555555";
const GADGET_ID = "66666666-7777-4888-8999-aaaaaaaaaaaa";

/** A concept that decays: half its strength every 30 days from the last reinforcement. */
const decaying = (id: string, title: string, temporalExtra = "") => `---
id: ${id}
type: semantic
created: 2026-01-01T00:00:00Z
namespace: _semantic/widgets
title: ${title}
temporal:
  "@type": TemporalMetadata
  recordedAt: 2026-01-01T00:00:00Z
  decay:
    model: exponential
    halfLife: P30D
${temporalExtra}---
# ${title}

A ${title.toLowerCase()} is a made-up part.
`;

const WIDGET = decaying(WIDGET_ID, "Widget");
// Written by an earlier version of the plugin, or by another tool: quoted key, comment, and the two access fields.
const GADGET = decaying(GADGET_ID, "Gadget", "  accessCount: 7 # reads\n  lastAccessed: 2026-03-01T00:00:00Z\n");
const LEDGER = `${JSON.stringify({ version: 1, entries: { [WIDGET_ID]: { path: "widgets/widget.md", hash: "abc", at: "2026-01-02T00:00:00.000Z" } } }, null, 1)}\n`;
const ACCESS = ".mif/local/access.json";

describe("the access file's data", () => {
  it("names a concept by its bare lower-case id", () => {
    expect(accessKey(`urn:mif:${WIDGET_ID.toUpperCase()}`)).toBe(WIDGET_ID);
    expect(accessKey(` ${WIDGET_ID} `)).toBe(WIDGET_ID);
    expect(accessKey("")).toBeUndefined();
    expect(accessKey(7)).toBeUndefined();
  });

  it("round-trips, sorted by id, and refuses what it cannot read", () => {
    const log: AccessLog = new Map([["b", { count: 2, last: "2026-02-01T00:00:00Z" }], ["a", { count: 1, last: "2026-01-01T00:00:00Z" }]]);
    const text = serializeAccess(log);
    expect(text.indexOf('"a"')).toBeLessThan(text.indexOf('"b"'));
    expect(JSON.parse(text)).toEqual({ version: 1, concepts: { a: { count: 1, last: "2026-01-01T00:00:00Z" }, b: { count: 2, last: "2026-02-01T00:00:00Z" } } });
    expect([...parseAccess(text)]).toEqual([...log].reverse());
    expect(serializeAccess(new Map())).toBe('{\n  "version": 1,\n  "concepts": {}\n}\n');
    expect(parseAccess(serializeAccess(new Map())).size).toBe(0);
    expect(() => parseAccess('{"version": 2, "concepts": {}}')).toThrow(/version 1/);
    expect(() => parseAccess('{"version": 1, "concepts": {"a": {"count": "x", "last": "2026-01-01T00:00:00Z"}}}')).toThrow(/entry for a/);
    expect(() => parseAccess('{"version": 1, "concepts": {"a": {"count": 1, "last": "never"}}}')).toThrow(/entry for a/);
    expect(() => parseAccess("not json")).toThrow();
  });

  it("counts a read at most once an hour per concept", () => {
    const log: AccessLog = new Map();
    const t = (iso: string) => new Date(iso);
    expect(recordAccess(log, "a", t("2026-05-01T10:00:00Z"))).toBe(true);
    expect(recordAccess(log, "a", t("2026-05-01T10:59:59Z"))).toBe(false);
    expect(recordAccess(log, "b", t("2026-05-01T10:30:00Z"))).toBe(true);
    expect(log.get("a")).toEqual({ count: 1, last: "2026-05-01T10:00:00Z" });
    expect(recordAccess(log, "a", t("2026-05-01T11:00:00Z"))).toBe(true);
    expect(log.get("a")).toEqual({ count: 2, last: "2026-05-01T11:00:00Z" });
  });

  it("merges two records of a concept: the larger count and the later time", () => {
    const log: AccessLog = new Map([["a", { count: 3, last: "2026-02-01T00:00:00Z" }]]);
    expect(foldAccess(log, "a", { count: 7, last: "2026-01-01T00:00:00Z" })).toBe(true);
    expect(log.get("a")).toEqual({ count: 7, last: "2026-02-01T00:00:00Z" });
    expect(foldAccess(log, "a", { count: 2, last: "2026-03-01T00:00:00Z" })).toBe(true);
    expect(log.get("a")).toEqual({ count: 7, last: "2026-03-01T00:00:00Z" });
    expect(foldAccess(log, "a", { count: 7, last: "2026-03-01T00:00:00Z" })).toBe(false);
    // A count with no time at all has nowhere to go; a time with no count does.
    expect(foldAccess(log, "b", { count: 4 })).toBe(false);
    expect(foldAccess(log, "c", { last: "2026-03-01" })).toBe(true);
    expect(log.get("c")).toEqual({ count: 0, last: "2026-03-01T00:00:00Z" });
    expect(laterOf("2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z")).toBe("2026-01-02T00:00:00Z");
    expect(laterOf(undefined, "nonsense")).toBeUndefined();
  });
});

describe("taking the access fields out of a note", () => {
  it("removes only the two lines and says what they held", () => {
    const out = stripAccessFields(GADGET);
    expect(out.removed).toEqual({ count: 7, last: "2026-03-01T00:00:00Z" });
    expect(out.text).toBe(decaying(GADGET_ID, "Gadget"));
    expect(accessFields(parseMarkdown(out.text).frontmatter)).toBeUndefined();
  });

  it("leaves a note without them exactly as it is", () => {
    expect(stripAccessFields(WIDGET)).toEqual({ text: WIDGET });
    expect(stripAccessFields("No frontmatter here.\n")).toEqual({ text: "No frontmatter here.\n" });
  });

  it("keeps a temporal block that still holds its @type, and every other line's exact text", () => {
    const note = `---\nid: ${GADGET_ID}\ntype: semantic\ncreated: 2026-01-01T00:00:00Z\ntitle: 'Gadget'   # kept as written\ntemporal:\n  '@type': TemporalMetadata\n  lastAccessed: 2026-03-01T00:00:00Z\n  accessCount: 2\ntags: [a,   b]\n---\nBody.\n`;
    const out = stripAccessFields(note);
    expect(out.text).toBe(`---\nid: ${GADGET_ID}\ntype: semantic\ncreated: 2026-01-01T00:00:00Z\ntitle: 'Gadget'   # kept as written\ntemporal:\n  '@type': TemporalMetadata\ntags: [a,   b]\n---\nBody.\n`);
    expect(out.removed).toEqual({ count: 2, last: "2026-03-01T00:00:00Z" });
  });

  it("drops a temporal block left with nothing in it, as the writer does for any emptied block", () => {
    const note = `---\nid: ${GADGET_ID}\ntype: semantic\ncreated: 2026-01-01T00:00:00Z\ntemporal:\n  accessCount: 2\n---\nBody.\n`;
    const out = stripAccessFields(note);
    expect(out.text).toBe(`---\nid: ${GADGET_ID}\ntype: semantic\ncreated: 2026-01-01T00:00:00Z\n---\nBody.\n`);
    expect(out.removed).toEqual({ count: 2 });
  });

  it("does not make a concept look changed to the vector store", () => {
    const before = parseMarkdown(GADGET);
    const after = parseMarkdown(stripAccessFields(GADGET).text);
    expect(conceptHash(after.frontmatter, after.body)).toBe(conceptHash(before.frontmatter, before.body));
  });

  it("reports note by note", () => {
    const lines = accessCleanLines([
      { path: "a.md", result: "removed", detail: "accessCount 7" },
      { path: "b.md", result: "skipped", detail: "the note is open for editing" },
      { path: "c.md", result: "unchanged" },
    ], true);
    expect(lines[0]).toBe("Removed from 1 note, skipped 1 note, 1 note had no access fields.");
    expect(lines).toContain("Removed: a.md (accessCount 7)");
    expect(lines).toContain("Skipped: b.md (the note is open for editing)");
    expect(lines).toContain("Unchanged: c.md");
    expect(lines.join("\n")).toContain("kept in the bundle's local access file");
    expect(accessCleanLines([{ path: "a.md", result: "removed" }], false).join("\n")).toContain("tracking is off");
  });
});

describe("freshness and a read recorded outside the note", () => {
  const now = new Date("2026-04-01T00:00:00Z"); // 90 days after recordedAt: three half-lives
  const fm = parseMarkdown(WIDGET).frontmatter;

  it("decays from the local read when one is passed in, and not otherwise", () => {
    const plain = freshness(fm, now);
    expect(plain.strength).toBeCloseTo(0.125, 3);
    expect(plain.state).toBe("stale");
    const read = freshness(fm, now, undefined, { lastAccessed: "2026-03-31T00:00:00Z" });
    expect(read.state).toBe("fresh");
    expect(read.since).toEqual({ field: LOCAL_ACCESS_FIELD, at: "2026-03-31T00:00:00Z" });
    expect(read.reason).toContain("since access on this device");
  });

  it("takes the later of the note's own lastAccessed and the local read", () => {
    const noted = parseMarkdown(GADGET).frontmatter; // lastAccessed 2026-03-01 in the note
    expect(freshness(noted, now).since?.field).toBe("temporal.lastAccessed");
    expect(freshness(noted, now, undefined, { lastAccessed: "2026-02-01T00:00:00Z" }).since).toEqual({ field: "temporal.lastAccessed", at: "2026-03-01T00:00:00Z" });
    expect(freshness(noted, now, undefined, { lastAccessed: "2026-03-20T00:00:00Z" }).since?.field).toBe(LOCAL_ACCESS_FIELD);
  });

  it("gives the diagnostics and the analysis the same answer", () => {
    expect(temporalDiagnostics(fm, now).map((d) => d.code)).toContain("freshness-stale");
    expect(temporalDiagnostics(fm, now, undefined, { lastAccessed: "2026-03-31T00:00:00Z" }).map((d) => d.code)).not.toContain("freshness-stale");
    // The compression hint reads strength: a long, young, weak concept is a candidate until a read counts.
    const long = WIDGET.replace("created: 2026-01-01T00:00:00Z", "created: 2026-03-20T00:00:00Z").replace("halfLife: P30D", "halfLife: P2D") + Array.from({ length: 120 }, (_, i) => `Line ${i} about widgets.\n`).join("\n");
    const codes = (localLastAccessed?: (id: unknown) => string | undefined) => analyze(long, { now: () => now, ...(localLastAccessed ? { localLastAccessed } : {}) }).diagnostics.map((d) => d.code);
    expect(codes()).toContain("compression-candidate");
    expect(codes((id) => (id === WIDGET_ID ? "2026-03-31T00:00:00Z" : undefined))).not.toContain("compression-candidate");
  });
});

describe("a bundle's local-state folder", () => {
  it("is made with a .gitignore that ignores everything in it, once", async () => {
    const files = new Map<string, string>();
    const adapter = memoryAdapter(files);
    expect(await readLocalFile(adapter, "", "x.json")).toBeUndefined();
    expect(files.size).toBe(0);
    await writeLocalFile(adapter, "", "x.json", "{}");
    expect(files.get(".mif/local/.gitignore")).toBe("*\n");
    expect(await readLocalFile(adapter, "", "x.json")).toBe("{}");
    // Somebody removed the .gitignore: it is theirs to leave out.
    files.delete(".mif/local/.gitignore");
    await ensureLocalDir(adapter, "");
    expect(files.has(".mif/local/.gitignore")).toBe(false);
    expect(localPath("team", "x.json")).toBe("team/.mif/local/x.json");
    await writeLocalFile(adapter, "team", "x.json", "{}");
    expect(files.get("team/.mif/local/.gitignore")).toBe("*\n");
  });
});

async function setup(over: Partial<MifSettings> = {}, dot: Record<string, string> = {}) {
  const v = memoryApp({ "widgets/widget.md": WIDGET, "widgets/gadget.md": GADGET, "plain.md": "Just a note.\n" });
  const dotFiles = new Map<string, string>(Object.entries({ ".mif/ingest-ledger.json": LEDGER, ".mif/vectors.db": "db", ...dot }));
  (v.app.vault as { adapter: unknown }).adapter = memoryAdapter(dotFiles);
  const settings: MifSettings = { ...DEFAULT_SETTINGS, ...over };
  const manager = new MifManager(v.app as never, () => settings);
  await manager.loadBundles();
  await manager.scanAll();
  manager.rebuildIndexes();
  return { ...v, dotFiles, settings, manager, notes: () => Object.fromEntries(v.texts), dots: () => Object.fromEntries(dotFiles) };
}

describe("tracking access through the manager", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-01T00:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("is on a setting that defaults to off, and counts towards freshness by default", () => {
    expect(DEFAULT_SETTINGS.accessTracking).toBe(false);
    expect(DEFAULT_SETTINGS.accessReinforcesFreshness).toBe(true);
    // A vault that tracked access before keeps reads counting towards freshness.
    expect(loadSettings({ accessTracking: true })).toMatchObject({ accessTracking: true, accessReinforcesFreshness: true });
  });

  it("with tracking off records nothing and creates nothing", async () => {
    const v = await setup();
    const [notes, dots] = [v.notes(), v.dots()];
    expect(v.manager.noteAccess("widgets/widget.md")).toBe(false);
    expect(v.manager.noteAccess("widgets/gadget.md")).toBe(false);
    await vi.advanceTimersByTimeAsync(ACCESS_FLUSH_MS * 3);
    await v.manager.access.flush();
    v.manager.dispose();
    await vi.advanceTimersByTimeAsync(ACCESS_FLUSH_MS);
    expect(v.notes()).toEqual(notes);
    expect(v.dots()).toEqual(dots);
    expect(v.manager.accessOf("widgets/widget.md")).toBeUndefined();
    expect(v.manager.accessStatus("")).toMatchObject({ tracking: false, concepts: 0, file: ACCESS });
  });

  it("with tracking on leaves every note and the ingest ledger byte for byte, and writes only under .mif/local", async () => {
    const v = await setup({ accessTracking: true });
    const [notes, dots] = [v.notes(), v.dots()];
    expect(v.manager.noteAccess("widgets/widget.md")).toBe(true);
    expect(v.manager.noteAccess("widgets/gadget.md")).toBe(true);
    // Not a concept, and not a note at all: nothing to count.
    expect(v.manager.noteAccess("plain.md")).toBe(false);
    expect(v.manager.noteAccess("nowhere.md")).toBe(false);
    // Batched: nothing is on disk until the flush.
    expect(v.dots()).toEqual(dots);
    await vi.advanceTimersByTimeAsync(ACCESS_FLUSH_MS + 1);
    expect(v.notes()).toEqual(notes);
    const now = v.dots();
    expect(Object.keys(now).filter((p) => !(p in dots)).sort()).toEqual([".mif/local/.gitignore", ACCESS]);
    for (const [path, text] of Object.entries(dots)) expect(now[path], path).toBe(text);
    expect(now[".mif/local/.gitignore"]).toBe("*\n");
    expect(JSON.parse(now[ACCESS]!)).toEqual({ version: 1, concepts: { [WIDGET_ID]: { count: 1, last: "2026-04-01T00:00:00Z" }, [GADGET_ID]: { count: 1, last: "2026-04-01T00:00:00Z" } } });
    expect(v.manager.accessStatus("")).toMatchObject({ tracking: true, reinforcesFreshness: true, concepts: 2, file: ACCESS });
  });

  it("writes once for many reads, and counts a concept at most hourly", async () => {
    const v = await setup({ accessTracking: true });
    let writes = 0;
    const adapter = v.app.vault.adapter as unknown as { write: (p: string, d: string) => Promise<void> };
    const write = adapter.write;
    adapter.write = async (p, d) => {
      if (p === ACCESS) writes++;
      return write(p, d);
    };
    for (let i = 0; i < 5; i++) {
      v.manager.noteAccess("widgets/widget.md");
      v.manager.noteAccess("widgets/gadget.md");
      await vi.advanceTimersByTimeAsync(1000);
    }
    await vi.advanceTimersByTimeAsync(ACCESS_FLUSH_MS);
    expect(writes).toBe(1);
    expect(v.manager.accessOf("widgets/widget.md")).toEqual({ count: 1, last: "2026-04-01T00:00:00Z" });
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(v.manager.noteAccess("widgets/widget.md")).toBe(true);
    expect(v.manager.accessOf("widgets/widget.md")?.count).toBe(2);
  });

  it("writes what is unsaved when the plugin unloads", async () => {
    const v = await setup({ accessTracking: true });
    v.manager.noteAccess("widgets/widget.md");
    expect(v.dotFiles.has(ACCESS)).toBe(false);
    v.manager.dispose();
    await vi.advanceTimersByTimeAsync(0);
    expect(JSON.parse(v.dotFiles.get(ACCESS)!).concepts[WIDGET_ID].count).toBe(1);
  });

  it("keeps the record by id when the note is renamed, and reads it back after a restart", async () => {
    const v = await setup({ accessTracking: true });
    v.manager.noteAccess("widgets/widget.md");
    await v.manager.access.flush();
    const moved = v.move("widgets/widget.md", "parts/widget.md");
    v.manager.forget("widgets/widget.md");
    await v.manager.analyzeFile(moved as never);
    expect(v.manager.accessOf("parts/widget.md")).toEqual({ count: 1, last: "2026-04-01T00:00:00Z" });
    const again = new MifManager(v.app as never, () => v.settings);
    await again.loadBundles();
    await again.scanAll();
    expect(again.accessOf("parts/widget.md")).toEqual({ count: 1, last: "2026-04-01T00:00:00Z" });
  });

  it("writes what is unsaved before a reload reads the file again", async () => {
    const v = await setup({ accessTracking: true });
    v.manager.noteAccess("widgets/widget.md");
    // Counted, and the ten seconds before a write have not passed.
    expect(v.dotFiles.has(ACCESS)).toBe(false);
    await v.manager.loadBundles();
    expect(JSON.parse(v.dotFiles.get(ACCESS)!).concepts[WIDGET_ID]).toEqual({ count: 1, last: "2026-04-01T00:00:00Z" });
    expect(v.manager.accessOf("widgets/widget.md")).toEqual({ count: 1, last: "2026-04-01T00:00:00Z" });
  });

  it("loses only access data when the access file is deleted", async () => {
    const v = await setup({ accessTracking: true });
    v.manager.noteAccess("widgets/widget.md");
    v.manager.noteAccess("widgets/gadget.md");
    await v.manager.access.flush();
    const notes = v.notes();
    const ledger = v.dotFiles.get(".mif/ingest-ledger.json");
    v.dotFiles.delete(ACCESS);
    v.dotFiles.delete(".mif/local/.gitignore");
    await v.manager.reloadBundleFiles();
    expect(v.manager.accessOf("widgets/widget.md")).toBeUndefined();
    expect(v.manager.accessStatus("").concepts).toBe(0);
    expect(v.notes()).toEqual(notes);
    expect(v.dotFiles.get(".mif/ingest-ledger.json")).toBe(ledger);
    expect(v.manager.get("widgets/widget.md")?.isConcept).toBe(true);
    // Deleted while the plugin runs, with no reload: the next write does not bring the old counts back.
    await vi.advanceTimersByTimeAsync(3_600_000);
    v.manager.noteAccess("widgets/widget.md");
    v.manager.noteAccess("widgets/gadget.md");
    await v.manager.access.flush();
    await vi.advanceTimersByTimeAsync(3_600_000);
    v.dotFiles.delete(ACCESS);
    v.manager.noteAccess("widgets/widget.md");
    await v.manager.access.flush();
    expect(JSON.parse(v.dotFiles.get(ACCESS)!)).toEqual({ version: 1, concepts: { [WIDGET_ID]: { count: 1, last: "2026-04-01T02:00:00Z" } } });
  });

  it("leaves a file it cannot read alone, and says so", async () => {
    const v = await setup({ accessTracking: true }, { [ACCESS]: "{ not json" });
    expect(v.manager.noteAccess("widgets/widget.md")).toBe(false);
    await v.manager.access.flush();
    expect(v.dotFiles.get(ACCESS)).toBe("{ not json");
    expect(v.manager.accessStatus("").problem).toContain("could not be read");
  });

  it("counts a recorded read towards freshness, in every place that reports it, only while the setting is on", async () => {
    const v = await setup({ accessTracking: true });
    const codes = () => v.manager.get("widgets/widget.md")!.diagnostics.map((d) => d.code);
    expect(v.manager.freshnessOf("widgets/widget.md")?.state).toBe("stale");
    expect(codes()).toContain("freshness-stale");
    let changed = 0;
    v.manager.on("changed", () => changed++);
    v.manager.noteAccess("widgets/widget.md");
    await vi.advanceTimersByTimeAsync(0);
    expect(changed).toBeGreaterThan(0);
    expect(v.manager.freshnessOf("widgets/widget.md")).toMatchObject({ state: "fresh", since: { field: LOCAL_ACCESS_FIELD } });
    expect(codes()).not.toContain("freshness-stale");
    v.settings.accessReinforcesFreshness = false;
    expect(v.manager.freshnessOf("widgets/widget.md")).toMatchObject({ state: "stale", since: { field: "temporal.recordedAt" } });
    expect(codes()).toContain("freshness-stale");
    // The access itself is still recorded and still shown.
    expect(v.manager.accessOf("widgets/widget.md")?.count).toBe(1);
  });

  it("reads a note's own lastAccessed as before, whatever the settings", async () => {
    const v = await setup({ accessReinforcesFreshness: false });
    expect(v.manager.freshnessOf("widgets/gadget.md")?.since).toEqual({ field: "temporal.lastAccessed", at: "2026-03-01T00:00:00Z" });
  });
});

describe("removing access fields from notes", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-01T00:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("merges each note's values into the access file, then removes the fields and reports every concept", async () => {
    const v = await setup({ accessTracking: true }, { [ACCESS]: serializeAccess(new Map([[GADGET_ID, { count: 2, last: "2026-03-15T00:00:00Z" }]])) });
    expect(v.manager.withAccessFields()).toEqual(["widgets/gadget.md"]);
    const widget = v.texts.get("widgets/widget.md");
    const order: string[] = [];
    const adapter = v.app.vault.adapter as unknown as { write: (p: string, d: string) => Promise<void> };
    const write = adapter.write;
    adapter.write = async (p, d) => {
      order.push(`${p} ${v.texts.get("widgets/gadget.md")!.includes("accessCount") ? "before" : "after"}`);
      return write(p, d);
    };
    const rows = await v.manager.removeAccessFields();
    expect(rows).toEqual([
      { path: "widgets/gadget.md", result: "removed", detail: "accessCount 7, lastAccessed 2026-03-01T00:00:00Z", kept: true },
      { path: "widgets/widget.md", result: "unchanged" },
    ]);
    expect(v.texts.get("widgets/gadget.md")).toBe(decaying(GADGET_ID, "Gadget"));
    expect(v.texts.get("widgets/widget.md")).toBe(widget);
    // The larger count and the later time, on disk before the note lost its fields.
    expect(JSON.parse(v.dotFiles.get(ACCESS)!).concepts[GADGET_ID]).toEqual({ count: 7, last: "2026-03-15T00:00:00Z" });
    expect(order[0]).toBe(`${ACCESS} before`);
    expect(v.manager.withAccessFields()).toEqual([]);
    expect(v.manager.freshnessOf("widgets/gadget.md")?.since).toEqual({ field: LOCAL_ACCESS_FIELD, at: "2026-03-15T00:00:00Z" });
    // A second run has nothing to do.
    expect((await v.manager.removeAccessFields()).every((r) => r.result === "unchanged")).toBe(true);
  });

  it("skips a note that is being edited, and says why", async () => {
    const v = await setup({ accessTracking: true });
    const file = v.files.get("widgets/gadget.md")!;
    v.app.workspace.active = new MarkdownView(file as never, GADGET);
    const rows = await v.manager.removeAccessFields();
    expect(rows.find((r) => r.path === "widgets/gadget.md")).toMatchObject({ result: "skipped", detail: expect.stringContaining("open for editing") });
    expect(v.texts.get("widgets/gadget.md")).toBe(GADGET);
    // Nothing was merged for a note that was left alone.
    expect(v.dotFiles.has(ACCESS)).toBe(false);
  });

  it("leaves the notes of a bundle whose access file cannot be read, and says why", async () => {
    const v = await setup({ accessTracking: true }, { [ACCESS]: "not an access file" });
    const rows = await v.manager.removeAccessFields();
    expect(rows.find((r) => r.path === "widgets/gadget.md")).toMatchObject({ result: "skipped", detail: expect.stringContaining("could not be read") });
    expect(v.texts.get("widgets/gadget.md")).toBe(GADGET);
    expect(v.dotFiles.get(ACCESS)).toBe("not an access file");
  });

  it("leaves the notes when the access file could not be written, and removes the fields once it can be", async () => {
    const v = await setup({ accessTracking: true });
    const adapter = v.app.vault.adapter as unknown as { write: (p: string, d: string) => Promise<void> };
    const write = adapter.write;
    adapter.write = async (p, d) => {
      if (p === ACCESS) throw new Error("disk full");
      return write(p, d);
    };
    const rows = await v.manager.removeAccessFields();
    expect(rows.find((r) => r.path === "widgets/gadget.md")).toMatchObject({ result: "skipped", detail: expect.stringContaining("could not be written") });
    expect(v.texts.get("widgets/gadget.md")).toBe(GADGET);
    expect(v.dotFiles.has(ACCESS)).toBe(false);
    adapter.write = write;
    expect((await v.manager.removeAccessFields()).find((r) => r.path === "widgets/gadget.md")).toMatchObject({ result: "removed", kept: true });
    expect(v.texts.get("widgets/gadget.md")).toBe(decaying(GADGET_ID, "Gadget"));
    expect(JSON.parse(v.dotFiles.get(ACCESS)!).concepts[GADGET_ID]).toEqual({ count: 7, last: "2026-03-01T00:00:00Z" });
  });

  it("with tracking off removes the fields and keeps them nowhere", async () => {
    const v = await setup();
    const dots = v.dots();
    const rows = await v.manager.removeAccessFields();
    expect(rows.find((r) => r.path === "widgets/gadget.md")?.result).toBe("removed");
    expect(v.texts.get("widgets/gadget.md")).toBe(decaying(GADGET_ID, "Gadget"));
    expect(v.dots()).toEqual(dots);
  });
});
