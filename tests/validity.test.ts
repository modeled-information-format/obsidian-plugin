// The validity engine on its own: how a concept stands at an instant, which
// version stands in for one that is history, how ranked hits fold, how a
// page is filled, and what changed over a period. Concepts here are plain
// records; nothing reads a vault.

import { describe, expect, it } from "vitest";

import {
  changesBetween, currentVersion, FETCH_CAP, FETCH_FACTOR, fillPage, foldHits, isHistory, MAX_SUPERSEDED_NOTES, standingOf, SUPERSEDED_EXCERPT, supersededExcerpt, validityOf, validityText,
  freshness, type ConceptValidity, type ValiditySource,
} from "../src/engine";

const ms = (t: string) => Date.parse(t);

interface Rec {
  from?: string;
  until?: string;
  created?: string;
  replaces?: string[];
}

/** A vault of records at an instant: validity as the plugin computes it from frontmatter. */
function vault(records: Record<string, Rec>, at: string): ValiditySource {
  const fm = (r: Rec) => ({ created: r.created ?? r.from ?? "2020-01-01T00:00:00Z", ...(r.from || r.until ? { temporal: { ...(r.from ? { validFrom: r.from } : {}), ...(r.until ? { validUntil: r.until } : {}) } } : {}) });
  const now = new Date(at);
  return {
    at: now.getTime(),
    validity: (p): ConceptValidity | undefined => (records[p] ? validityOf(fm(records[p]), freshness(fm(records[p]), now)) : undefined),
    replacements: (p) => Object.keys(records).filter((k) => records[k]!.replaces?.includes(p)),
    replaces: (p) => records[p]?.replaces ?? [],
  };
}

// A value in three versions, each ending when the next begins.
const CHAIN: Record<string, Rec> = {
  v1: { from: "2025-01-01T00:00:00Z", until: "2025-07-01T00:00:00Z" },
  v2: { from: "2025-07-01T00:00:00Z", until: "2026-01-01T00:00:00Z", replaces: ["v1"] },
  v3: { from: "2026-01-01T00:00:00Z", replaces: ["v2"] },
  ended: { from: "2024-01-01T00:00:00Z", until: "2025-10-01T00:00:00Z" },
  future: { from: "2099-01-01T00:00:00Z" },
  plain: { created: "2025-02-01T00:00:00Z" },
};
const hits = (...paths: string[]) => paths.map((path) => ({ path, hit: path }));
const shape = (f: ReturnType<typeof foldHits<string>>) => f.rows.map((r) => [r.path, r.hit ?? null, r.superseded.map((s) => s.path)]);

describe("how a concept stands at an instant", () => {
  it("is current, expired or not yet valid as its dates say", () => {
    const now = vault(CHAIN, "2026-06-15");
    expect(["v1", "v2", "v3", "ended", "future", "plain"].map((p) => standingOf(p, now))).toEqual(["expired", "expired", "current", "expired", "not-yet-valid", "current"]);
    expect(standingOf("nothing", now)).toBeUndefined();
    const then = vault(CHAIN, "2025-03-01");
    expect(["v1", "v2", "v3", "ended"].map((p) => standingOf(p, then))).toEqual(["current", "not-yet-valid", "not-yet-valid", "current"]);
  });

  it("is superseded when a concept in force declares supersedes to it, though its own validity has not ended", () => {
    const loose: Record<string, Rec> = { old: { created: "2025-01-01T00:00:00Z" }, next: { created: "2026-03-01T00:00:00Z", replaces: ["old"] } };
    const now = vault(loose, "2026-06-15");
    expect(standingOf("old", now)).toBe("superseded");
    expect(standingOf("next", now)).toBe("current");
    expect(isHistory("old", now)).toBe(true);
    expect(isHistory("next", now)).toBe(false);
  });

  it("takes a superseding concept with no validFrom to begin when it was recorded or created", () => {
    const loose: Record<string, Rec> = { old: { created: "2025-01-01T00:00:00Z" }, next: { created: "2026-03-01T00:00:00Z", replaces: ["old"] }, alone: { created: "2026-03-01T00:00:00Z" } };
    const before = vault(loose, "2025-06-01");
    expect(standingOf("next", before)).toBe("not-yet-valid");
    expect(standingOf("old", before)).toBe("current");
    // Only a concept that replaces another is dated this way: one that replaces nothing is timeless, as before.
    expect(standingOf("alone", before)).toBe("current");
  });
});

describe("the version that stands in for a concept that is history", () => {
  it("is the current end of the chain, through versions that have themselves ended", () => {
    expect(currentVersion("v1", vault(CHAIN, "2026-06-15"))).toBe("v3");
    expect(currentVersion("v2", vault(CHAIN, "2026-06-15"))).toBe("v3");
    expect(currentVersion("v1", vault(CHAIN, "2025-09-01"))).toBe("v2");
    expect(currentVersion("ended", vault(CHAIN, "2026-06-15"))).toBeUndefined();
  });

  it("is nothing while the replacement has not begun, and nothing when the versions supersede each other", () => {
    const gap: Record<string, Rec> = { a: { from: "2025-01-01T00:00:00Z", until: "2025-05-01T00:00:00Z" }, b: { from: "2025-06-15T00:00:00Z", replaces: ["a"] } };
    expect(currentVersion("a", vault(gap, "2025-06-01"))).toBeUndefined();
    expect(currentVersion("a", vault(gap, "2025-07-01"))).toBe("b");
    const loop: Record<string, Rec> = { x: { created: "2025-01-01T00:00:00Z", replaces: ["y"] }, y: { created: "2025-01-01T00:00:00Z", replaces: ["x"] } };
    expect(currentVersion("x", vault(loop, "2026-01-01"))).toBeUndefined();
  });

  it("is the nearest current one, and the first by path among several as near", () => {
    const branch: Record<string, Rec> = {
      old: { from: "2025-01-01T00:00:00Z", until: "2025-06-01T00:00:00Z" },
      "b-second": { from: "2025-06-01T00:00:00Z", replaces: ["old"] },
      "a-first": { from: "2025-06-01T00:00:00Z", replaces: ["old"] },
    };
    expect(currentVersion("old", vault(branch, "2026-01-01"))).toBe("a-first");
  });
});

describe("folding ranked hits", () => {
  const now = vault(CHAIN, "2026-06-15");

  it("keeps current hits, folds old versions into the current one at the best rank any of them had, and leaves the rest out", () => {
    const f = foldHits(hits("v1", "v2", "ended", "future", "v3", "plain"), now);
    // v3 takes v1's place, keeps its own match, and carries v2 then v1: the most recently ended first.
    expect(shape(f)).toEqual([["v3", "v3", ["v2", "v1"]], ["plain", "plain", []]]);
    expect(f).toMatchObject({ excluded: 2, folded: 2, own: 0 });
    expect(f.rows[0]).toMatchObject({ standing: "current", supersededMore: 0 });
  });

  it("leaves a replacement where it already ranks higher, and lists one that did not match itself", () => {
    expect(shape(foldHits(hits("v3", "plain", "v1"), now))).toEqual([["v3", "v3", ["v1"]], ["plain", "plain", []]]);
    expect(shape(foldHits(hits("plain", "v2"), now))).toEqual([["plain", "plain", []], ["v3", null, ["v2"]]]);
  });

  it("applies the same rule at a past instant: the version valid then is the row, and later versions are left out", () => {
    const between = foldHits(hits("v1", "v2", "v3", "ended", "future", "plain"), vault(CHAIN, "2025-03-01"));
    expect(shape(between)).toEqual([["v1", "v1", []], ["ended", "ended", []], ["plain", "plain", []]]);
    expect(between.excluded).toBe(3);
    const later = foldHits(hits("v1", "v2", "v3", "ended"), vault(CHAIN, "2025-09-01"));
    expect(shape(later)).toEqual([["v2", "v2", ["v1"]], ["ended", "ended", []]]);
    expect(later).toMatchObject({ excluded: 1, folded: 1 });
  });

  it("with history included, makes every hit a row in the store's order, marked, with what replaces it", () => {
    const f = foldHits(hits("v1", "v2", "ended", "future", "v3"), now, { includeExpired: true });
    expect(f.rows.map((r) => [r.path, r.standing, r.replacedBy ?? null, r.superseded.length])).toEqual([
      ["v1", "expired", "v3", 0],
      ["v2", "expired", "v3", 0],
      ["ended", "expired", null, 0],
      ["future", "not-yet-valid", null, 0],
      ["v3", "current", null, 0],
    ]);
    expect(f).toMatchObject({ excluded: 0, folded: 0 });
  });

  it("carries a few old versions as notes and counts the rest", () => {
    const many: Record<string, Rec> = {};
    for (let i = 1; i <= 6; i++) many[`w${i}`] = { from: `202${i}-01-01T00:00:00Z`, ...(i < 6 ? { until: `202${i + 1}-01-01T00:00:00Z` } : {}), ...(i > 1 ? { replaces: [`w${i - 1}`] } : {}) };
    const f = foldHits(hits("w1", "w2", "w3", "w4", "w5"), vault(many, "2026-06-15"));
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0]!.path).toBe("w6");
    expect(f.rows[0]!.superseded.map((s) => s.path)).toEqual(["w5", "w4", "w3"]);
    expect(f.rows[0]!.superseded).toHaveLength(MAX_SUPERSEDED_NOTES);
    expect(f.rows[0]!.supersededMore).toBe(2);
    expect(f.folded).toBe(5);
  });

  it("keeps a hit the vault no longer has, a hit listed twice once, and a concept whose replacements lead nowhere", () => {
    const f = foldHits([{ hit: "gone" }, ...hits("plain", "plain")], now);
    expect(f.rows.map((r) => [r.path ?? null, r.hit])).toEqual([[null, "gone"], ["plain", "plain"]]);
    const loop: Record<string, Rec> = { x: { created: "2025-01-01T00:00:00Z", replaces: ["y"] }, y: { created: "2025-01-01T00:00:00Z", replaces: ["x"] } };
    expect(shape(foldHits(hits("x", "y"), vault(loop, "2026-01-01")))).toEqual([["x", "x", []], ["y", "y", []]]);
  });

  it("leaves the concept whose neighbours were asked for, and its own old versions, out of its neighbours", () => {
    const f = foldHits(hits("v1", "plain", "v2"), now, { anchor: "v3" });
    expect(shape(f)).toEqual([["plain", "plain", []]]);
    expect(f).toMatchObject({ own: 2, folded: 0, excluded: 0 });
  });
});

describe("filling a page", () => {
  const fold = (h: Array<{ path?: string; hit: string }>) => foldHits(h, vault(CHAIN, "2026-06-15"));

  it("asks the store for a multiple of what the page needs, once, when that fills it", async () => {
    const asked: number[] = [];
    const r = await fillPage(3, async (n) => (asked.push(n), { hits: hits("v1", "v2", "v3", "plain", "plain2"), exhausted: true }), fold);
    expect(asked).toEqual([3 * FETCH_FACTOR]);
    expect(r).toMatchObject({ asks: 1, examined: 5, exhausted: true });
  });

  it("asks once more for a longer list when the page is short and the store had more, and never a third time", async () => {
    const asked: number[] = [];
    const all = [...Array.from({ length: 30 }, () => "ended"), "v3", "plain"];
    const r = await fillPage(2, async (n) => (asked.push(n), { hits: hits(...all.slice(0, n)), exhausted: all.length < n }), fold);
    expect(asked).toEqual([6, 24]);
    expect(r).toMatchObject({ asks: 2, exhausted: false, examined: 24 });
    const again: number[] = [];
    const full = await fillPage(2, async (n) => (again.push(n), { hits: hits(...Array.from({ length: n }, () => "ended")), exhausted: false }), fold);
    expect(again).toEqual([6, 24]);
    expect(full).toMatchObject({ asks: 2, exhausted: false, rows: [] });
  });

  it("does not ask again when the store has no more, never asks for more than the cap, and passes a failure through", async () => {
    const asked: number[] = [];
    await fillPage(5, async (n) => (asked.push(n), { hits: hits("ended"), exhausted: true }), fold);
    expect(asked).toEqual([15]);
    const big: number[] = [];
    await fillPage(400, async (n) => (big.push(n), { hits: [], exhausted: false }), fold);
    expect(big).toEqual([FETCH_CAP]);
    expect(await fillPage<string, { title: string }>(5, async () => ({ title: "Nothing ingested yet" }), fold)).toEqual({ title: "Nothing ingested yet" });
  });
});

describe("validity in words", () => {
  it("states the dates a concept records, to the day in the short form", () => {
    expect(validityText({ validFrom: "2025-01-01T00:00:00Z", validUntil: "2025-07-01T00:00:00Z", recordedAt: "2025-01-02T09:00:00Z" })).toBe("valid 2025-01-01 to 2025-07-01, recorded 2025-01-02");
    expect(validityText({ validFrom: "2026-01-01T00:00:00Z" })).toBe("valid from 2026-01-01");
    expect(validityText({ validUntil: "2026-01-01T00:00:00Z" })).toBe("valid until 2026-01-01");
    expect(validityText({ recordedAt: "2026-01-01T00:00:00Z" }, false)).toBe("recorded 2026-01-01T00:00:00Z");
    expect(validityText({})).toBe("");
  });

  it("reads a concept's dates from its frontmatter: an open validUntil is not a date, and it began when first stated", () => {
    const fm = { created: "2025-01-05T00:00:00Z", temporal: { validUntil: null, recordedAt: "2025-01-03T00:00:00Z" } };
    const v = validityOf(fm, freshness(fm, new Date("2026-01-01")));
    expect(v).toEqual({ state: "timeless", recordedAt: "2025-01-03T00:00:00Z", began: ms("2025-01-03T00:00:00Z") });
    const ttl = { created: "2025-01-01T00:00:00Z", temporal: { recordedAt: "2025-01-01T00:00:00Z", ttl: "P30D" } };
    expect(validityOf(ttl, freshness(ttl, new Date("2026-01-01")))).toMatchObject({ state: "expired", expiresAt: "2025-01-31T00:00:00Z" });
  });

  it("shortens an old version's passage for its note, without the title the row already shows", () => {
    const long = `Widget returns policy\n${"Widgets may be returned within 30 days. ".repeat(12)}`;
    const e = supersededExcerpt(long, "Widget returns policy");
    expect(e.length).toBeLessThanOrEqual(SUPERSEDED_EXCERPT);
    expect(e.startsWith("Widgets may be returned")).toBe(true);
    expect(e.endsWith("…")).toBe(true);
  });
});

describe("what changed over a period", () => {
  const source = vault(CHAIN, "2026-06-15");
  const inputs = (records: Record<string, Rec>, src: ValiditySource) => Object.keys(records).map((path) => ({ path, validity: src.validity(path)!, replaces: records[path]!.replaces ?? [] }));
  const between = (since: string, until: string, records = CHAIN, src = source) => changesBetween(inputs(records, src), ms(since), ms(until));

  it("lists each supersession when its replacement began, and each ending nothing replaced, oldest first", () => {
    expect(between("2025-06-01", "2026-02-01")).toEqual([
      { kind: "superseded", at: "2025-07-01T00:00:00Z", from: "v1", to: "v2" },
      { kind: "ended", at: "2025-10-01T00:00:00Z", from: "ended", reason: "validUntil" },
      { kind: "superseded", at: "2026-01-01T00:00:00Z", from: "v2", to: "v3" },
    ]);
  });

  it("includes both ends of the period, and nothing outside it", () => {
    expect(between("2026-01-01T00:00:00Z", "2026-01-01T00:00:00Z").map((c) => [c.kind, c.from])).toEqual([["superseded", "v2"]]);
    expect(between("2025-08-01", "2025-09-30")).toEqual([]);
    expect(between("2026-02-01", "2026-06-15")).toEqual([]);
  });

  it("reports an ending whose replacement began outside the period as an ending, naming the replacement", () => {
    const gap: Record<string, Rec> = { a: { from: "2025-01-01T00:00:00Z", until: "2025-05-01T00:00:00Z" }, b: { from: "2025-06-15T00:00:00Z", replaces: ["a"] } };
    const src = vault(gap, "2026-01-01");
    expect(between("2025-04-01", "2025-05-31", gap, src)).toEqual([{ kind: "ended", at: "2025-05-01T00:00:00Z", from: "a", reason: "validUntil", replacedBy: ["b"] }]);
    expect(between("2025-06-01", "2025-06-30", gap, src)).toEqual([{ kind: "superseded", at: "2025-06-15T00:00:00Z", from: "a", to: "b" }]);
    // One period that holds both reports the supersession, which says the ending too.
    expect(between("2025-04-01", "2025-06-30", gap, src).map((c) => c.kind)).toEqual(["superseded"]);
  });

  it("dates a supersession by when the replacement was created when it states no validFrom, and says when a ttl ran out", () => {
    const loose: Record<string, Rec> = { old: { created: "2025-01-01T00:00:00Z" }, next: { created: "2026-03-01T00:00:00Z", replaces: ["old", "missing"] } };
    expect(between("2026-01-01", "2026-12-31", loose, vault(loose, "2026-06-15"))).toEqual([{ kind: "superseded", at: "2026-03-01T00:00:00Z", from: "old", to: "next" }]);
    const fm = { created: "2025-01-01T00:00:00Z", temporal: { recordedAt: "2025-01-01T00:00:00Z", ttl: "P30D" } };
    const validity = validityOf(fm, freshness(fm, new Date("2026-01-01")));
    expect(changesBetween([{ path: "note", validity, replaces: [] }], ms("2025-01-01"), ms("2025-12-31"))).toEqual([{ kind: "ended", at: "2025-01-31T00:00:00Z", from: "note", reason: "ttl" }]);
  });
});
