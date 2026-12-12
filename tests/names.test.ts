// Finding a concept by a roughly right name. Every name here is invented.

import { describe, expect, it } from "vitest";
import { codesIn, editDistance, matchNames, normalizeName, squashCode, wordLikeness, type NameCandidate } from "../src/engine";

const titled = (...titles: string[]): NameCandidate[] => titles.map((t, i) => ({ key: `n${i + 1}.md`, names: [{ kind: "title", text: t }, ...codesIn(t).map((text) => ({ kind: "code" as const, text }))] }));

const CATALOG = titled(
  "Sprocket Assembly Guide",
  "Sprocket Maintenance Schedule",
  "Café Opening Procedure",
  "WID-P-92 Widget Returns Policy",
  "WID-P-93 Widget Refund Policy",
  "Gear Ratio Table",
  "Returns Desk Staffing",
);
const top = (name: string, candidates = CATALOG) => matchNames(name, candidates)[0];

describe("normalising names", () => {
  it("folds case, accents, compatibility forms and punctuation", () => {
    expect(normalizeName("  Café—Opening_Procedure! ")).toBe("cafe opening procedure");
    expect(normalizeName("ＷＩＤ‑９２")).toBe("wid 92");
    expect(normalizeName("...")).toBe("");
    expect(squashCode("WID-P-92")).toBe("widp92");
  });

  it("finds the codes in a title", () => {
    expect(codesIn("WID-P-92 Widget Returns Policy, see v2.1 and RFC7231")).toEqual(["WID-P-92", "v2.1", "RFC7231"]);
    expect(codesIn("Sprocket Assembly Guide")).toEqual([]);
    expect(codesIn("State-of-the-art")).toEqual([]);
  });

  it("measures edit distance with a swap as one edit, and gives up past a bound", () => {
    expect(editDistance("sprocket", "sprokcet")).toBe(1);
    expect(editDistance("kitten", "sitting")).toBe(3);
    expect(editDistance("", "abc")).toBe(3);
    expect(editDistance("abcdefgh", "zzzzzzzz", 2)).toBe(3);
    expect(wordLikeness("92", "93")).toBe(0);
    expect(wordLikeness("policy", "polcy")).toBeGreaterThan(0.8);
    expect(wordLikeness("cat", "car")).toBe(0);
    expect(wordLikeness("maint", "maintenance")).toBe(0.8);
  });
});

describe("matching a name", () => {
  it("scores the same name 1 whatever its case, accents or punctuation", () => {
    expect(top("sprocket assembly guide")).toMatchObject({ key: "n1.md", score: 1, how: "exact", kind: "title" });
    expect(top("Cafe opening procedure")).toMatchObject({ key: "n3.md", score: 1, how: "exact" });
    expect(top("CAFÉ: OPENING PROCEDURE")).toMatchObject({ key: "n3.md", score: 1 });
  });

  it("finds a name through typing slips", () => {
    expect(top("Sproket Asembly Guide")).toMatchObject({ key: "n1.md", how: "close" });
    expect(top("sprokcet maintenence schedule")).toMatchObject({ key: "n2.md" });
    expect(top("gear ratoi table")).toMatchObject({ key: "n6.md" });
    expect(top("Sproket Asembly Guide")!.score).toBeLessThan(1);
    expect(top("Sproket Asembly Guide")!.score).toBeGreaterThan(0.8);
  });

  it("finds a name whose words come in another order, or only some of them", () => {
    expect(top("guide assembly sprocket")).toMatchObject({ key: "n1.md", how: "words" });
    expect(top("schedule for sprocket maintenance")).toMatchObject({ key: "n2.md" });
    // Part of a name scores below the whole name.
    const part = top("gear ratio")!;
    expect(part.key).toBe("n6.md");
    expect(part.score).toBeLessThan(top("gear ratio table")!.score);
  });

  it("finds a concept by the code in its title, however the code is written", () => {
    for (const written of ["WID-P-92", "wid-p-92", "WID P 92", "wid.p.92"]) expect(top(written), written).toMatchObject({ key: "n4.md", score: 1, how: "exact", kind: "code", text: "WID-P-92" });
    for (const written of ["widp92", "the WID-P-92 policy", "policy wid p 92"]) expect(top(written), written).toMatchObject({ key: "n4.md", score: 0.96, how: "code", kind: "code", text: "WID-P-92" });
    // A digit is exact: 93 is another concept, and 94 is none.
    expect(top("WID-P-93")).toMatchObject({ key: "n5.md" });
    expect(matchNames("WID-P-94", CATALOG).filter((m) => m.how === "code")).toEqual([]);
  });

  it("returns nothing for a name that is like none, and for an empty one", () => {
    expect(matchNames("quarterly budget forecast", CATALOG)).toEqual([]);
    expect(matchNames("  ", CATALOG)).toEqual([]);
    expect(matchNames("—", CATALOG)).toEqual([]);
  });

  it("orders ties the same way whatever order the candidates come in", () => {
    const twins = [
      { key: "z/b.md", names: [{ kind: "title" as const, text: "Widget Policy" }] },
      { key: "a/b.md", names: [{ kind: "title" as const, text: "Widget Policy" }] },
      { key: "m.md", names: [{ kind: "title" as const, text: "Widget Policy Notes" }] },
      { key: "k.md", names: [{ kind: "title" as const, text: "Widget Policy Draft" }] },
    ];
    const forward = matchNames("widget policy", twins);
    expect(forward.map((m) => m.key)).toEqual(["a/b.md", "z/b.md", "k.md", "m.md"]);
    expect(forward[0]!.score).toBe(forward[1]!.score);
    expect(forward[2]!.score).toBe(forward[3]!.score);
    expect(matchNames("widget policy", [...twins].reverse())).toEqual(forward);
    expect(matchNames("widget policy", twins, { limit: 2 }).map((m) => m.key)).toEqual(["a/b.md", "z/b.md"]);
  });

  it("matches the other names a concept goes by, and says which, with its own title counting for most", () => {
    const candidates: NameCandidate[] = [
      { key: "own.md", names: [{ kind: "title", text: "Northwind Traders" }] },
      { key: "entity.md", names: [{ kind: "title", text: "Supplier record 7" }, { kind: "entity-name", text: "Northwind Traders" }] },
      { key: "mentions.md", names: [{ kind: "title", text: "Order of bolts" }, { kind: "referenced-entity", text: "Northwind Traders" }, { kind: "referenced-entity", text: "NWT" }] },
    ];
    const found = matchNames("northwind traders", candidates);
    expect(found.map((m) => [m.key, m.kind, m.score])).toEqual([["own.md", "title", 1], ["entity.md", "entity-name", 0.97], ["mentions.md", "referenced-entity", 0.8]]);
    expect(matchNames("nwt", candidates)).toEqual([{ key: "mentions.md", score: 0.8, kind: "referenced-entity", text: "NWT", how: "exact" }]);
  });

  it("matches words run together or split apart", () => {
    expect(top("gearratio table")).toMatchObject({ key: "n6.md" });
    expect(top("returns desk staff ing")).toMatchObject({ key: "n7.md" });
  });
});
