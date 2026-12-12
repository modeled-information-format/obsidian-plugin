// Walking typed relationships: the listing walk, a bounded neighbourhood, and
// the shortest chains between two nodes. The graphs here are invented.

import { describe, expect, it } from "vitest";
import { firstChain, neighbourhood, searchChains, shortestChains, walkEdges, type WalkEdge } from "../src/engine";

interface Edge extends WalkEdge {
  other: string;
}

/** A graph from "a -type-> b" lines; every edge is seen from both of its ends. */
function graph(...lines: string[]) {
  const edges = new Map<string, Edge[]>();
  const add = (node: string, edge: Edge) => edges.set(node, [...(edges.get(node) ?? []), edge]);
  for (const line of lines) {
    const [from, type, to] = line.split(" ") as [string, string, string];
    add(from, { type, direction: "outgoing", other: to });
    if (!to.startsWith("?")) add(to, { type, direction: "incoming", other: from });
  }
  return {
    edgesOf: (node: string) => edges.get(node) ?? [],
    // A target that starts with "?" resolves to nothing.
    node: (edge: Edge) => (edge.other.startsWith("?") ? undefined : edge.other),
  };
}

const shown = (rows: Array<{ hop: number; from: string; edge: Edge }>) => rows.map((r) => `${r.hop}:${r.from}${r.edge.direction === "outgoing" ? "→" : "←"}${r.edge.type}:${r.edge.other}`);

describe("walkEdges", () => {
  const g = graph("a uses b", "a uses c", "b uses d", "c cites d", "d uses e", "a cites ?gone");

  it("lists every relationship within the hops, breadth first, each once", () => {
    const one = walkEdges("a", 1, { ...g, allows: () => true, end: (e) => e.other });
    expect(shown(one.rows)).toEqual(["1:a→uses:b", "1:a→uses:c", "1:a→cites:?gone"]);
    const two = walkEdges("a", 2, { ...g, allows: () => true, end: (e) => e.other });
    // The edges back to a are the ones already listed, seen from the other end.
    expect(shown(two.rows)).toEqual(["1:a→uses:b", "1:a→uses:c", "1:a→cites:?gone", "2:b→uses:d", "2:c→cites:d"]);
  });

  it("follows only what is allowed at each hop, and counts what is hidden", () => {
    const typed = walkEdges("a", 2, { ...g, allows: (hop, e) => e.type === (hop === 1 ? "uses" : "cites"), end: (e) => e.other });
    expect(shown(typed.rows)).toEqual(["1:a→uses:b", "1:a→uses:c", "2:c→cites:d"]);
    const hiding = walkEdges("a", 3, { ...g, allows: () => true, end: (e) => e.other, hidden: (e) => e.other === "b" });
    // The relationship to b is left out at both places it is met: from a, and from d.
    expect(hiding.excluded).toBe(2);
    // b is not walked through, so d is reached through c alone.
    expect(shown(hiding.rows)).toEqual(["1:a→uses:c", "1:a→cites:?gone", "2:c→cites:d", "3:d→uses:e"]);
  });
});

describe("neighbourhood", () => {
  const g = graph("hub uses n3", "hub uses n1", "hub cites n2", "n1 uses far1", "n2 uses far2", "n3 cites n1", "far1 cites far2", "hub uses ?gone", "old uses hub");
  const opts = { ...g, allows: () => true, maxNodes: 60, maxEdges: 240 };

  it("returns the nodes nearest first and in a fixed order, with the relationships among them", () => {
    const one = neighbourhood("hub", 1, opts);
    // By type, then outgoing before incoming, then the far end: cites n2, uses n1, uses n3, then old's incoming uses.
    expect(one.nodes).toEqual([{ node: "hub", hop: 0 }, { node: "n2", hop: 1 }, { node: "n1", hop: 1 }, { node: "n3", hop: 1 }, { node: "old", hop: 1 }]);
    // n3 cites n1 joins two of the farthest nodes, and is part of the neighbourhood.
    expect(one.edges).toEqual([
      { from: "hub", type: "cites", to: "n2" },
      { from: "hub", type: "uses", to: "n1" },
      { from: "hub", type: "uses", to: "n3" },
      { from: "old", type: "uses", to: "hub" },
      { from: "n3", type: "cites", to: "n1" },
    ]);
    expect(one).toMatchObject({ totalNodes: 4, totalEdges: 5, omittedNodes: 0, omittedEdges: 0, unresolved: 1, hiddenNodes: 0 });
    const two = neighbourhood("hub", 2, opts);
    expect(two.nodes.map((n) => `${n.node}@${n.hop}`)).toEqual(["hub@0", "n2@1", "n1@1", "n3@1", "old@1", "far2@2", "far1@2"]);
    expect(two.edges).toContainEqual({ from: "far1", type: "cites", to: "far2" });
    expect(two.totalEdges).toBe(8);
  });

  it("gives the same answer however the edges are stored", () => {
    const reversed = graph(...["hub uses n3", "hub uses n1", "hub cites n2", "n1 uses far1", "n2 uses far2", "n3 cites n1", "far1 cites far2", "hub uses ?gone", "old uses hub"].reverse());
    expect(neighbourhood("hub", 2, { ...reversed, allows: () => true, maxNodes: 60, maxEdges: 240 })).toEqual(neighbourhood("hub", 2, opts));
  });

  it("keeps the nearest nodes under the cap and counts what it left out", () => {
    const capped = neighbourhood("hub", 2, { ...opts, maxNodes: 3 });
    expect(capped.nodes.map((n) => n.node)).toEqual(["hub", "n2", "n1", "n3"]);
    // Only relationships between returned nodes are returned.
    expect(capped.edges).toEqual([
      { from: "hub", type: "cites", to: "n2" },
      { from: "hub", type: "uses", to: "n1" },
      { from: "hub", type: "uses", to: "n3" },
      { from: "n3", type: "cites", to: "n1" },
    ]);
    expect(capped).toMatchObject({ totalNodes: 6, omittedNodes: 3, totalEdges: 8, omittedEdges: 4 });
    const fewEdges = neighbourhood("hub", 1, { ...opts, maxEdges: 2 });
    expect(fewEdges.edges).toHaveLength(2);
    expect(fewEdges.omittedEdges).toBe(3);
  });

  it("follows only the types and direction allowed, and never walks through a hidden node", () => {
    const outgoing = neighbourhood("hub", 2, { ...opts, allows: (e) => e.direction === "outgoing" && e.type === "uses" });
    expect(outgoing.nodes.map((n) => n.node)).toEqual(["hub", "n1", "n3", "far1"]);
    const hiding = neighbourhood("hub", 2, { ...opts, hidden: (n) => n === "n1" });
    expect(hiding.nodes.map((n) => n.node)).toEqual(["hub", "n2", "n3", "old", "far2"]);
    expect(hiding.hiddenNodes).toBe(1);
    expect(hiding.edges.some((e) => e.from === "n1" || e.to === "n1")).toBe(false);
  });
});

describe("shortest chains", () => {
  // Two chains of two hops from a to z (through m and through k), one of three, and a second relationship between a and m.
  const g = graph("a uses m", "m uses z", "k cites a", "z cites k", "a uses p", "p uses q", "q uses z", "a cites m", "x uses y");
  const all = { ...g, allows: () => true };
  const names = (c: ReturnType<typeof shortestChains<Edge>>) => c.chains.map((chain) => chain.map((s) => `${s.node}${s.edges.length ? " " : ""}${s.edges.map((e) => `${e.direction === "outgoing" ? "→" : "←"}${e.type}`).join(",")}`).join(" | "));

  it("finds every shortest chain, in a fixed order, with each step's relationships as read from the nearer node", () => {
    const found = shortestChains(searchChains("a", "z", 6, all), 5);
    expect(found.hops).toBe(2);
    expect(found.total).toBe(2);
    expect(names(found)).toEqual(["a ←cites | k ←cites | z", "a →cites,→uses | m →uses | z"]);
    // The other way round, each relationship reads the other way.
    expect(names(shortestChains(searchChains("z", "a", 6, all), 5))).toEqual(["z →cites | k →cites | a", "z ←uses | m ←cites,←uses | a"]);
  });

  it("returns as many as asked and still counts them all; a rank decides the order", () => {
    const one = shortestChains(searchChains("a", "z", 6, all), 1);
    expect(names(one)).toEqual(["a ←cites | k ←cites | z"]);
    expect(one.total).toBe(2);
    const ranked = shortestChains(searchChains("a", "z", 6, all), 5, (n) => (n === "m" ? "0" : n));
    expect(names(ranked)[0]).toBe("a →cites,→uses | m →uses | z");
  });

  it("narrows by type and direction, and says so when nothing is within the hops", () => {
    const uses = shortestChains(searchChains("a", "z", 6, { ...g, allows: (e) => e.type === "uses" }), 5);
    expect(names(uses)).toEqual(["a →uses | m →uses | z"]);
    const declared = shortestChains(searchChains("z", "a", 6, { ...g, allows: (e) => e.direction === "outgoing" }), 5);
    expect(names(declared)).toEqual(["z →cites | k →cites | a"]);
    const longer = shortestChains(searchChains("a", "z", 6, { ...g, allows: (e) => e.type === "uses", hidden: (n) => n === "m" }), 5);
    expect(longer.hops).toBe(3);
    expect(names(longer)).toEqual(["a →uses | p →uses | q →uses | z"]);
    for (const none of [searchChains("a", "x", 6, all), searchChains("a", "z", 1, all), searchChains("a", "z", 2, { ...g, allows: (e) => e.type === "uses", hidden: (n) => n === "m" })]) {
      expect(none.hops).toBeUndefined();
      expect(shortestChains(none, 5)).toEqual({ total: 0, chains: [] });
      expect(firstChain(none)).toBeUndefined();
    }
    // A hidden goal is not reached.
    expect(searchChains("a", "z", 6, { ...all, hidden: (n) => n === "z" }).hops).toBeUndefined();
  });

  it("treats the same node at both ends as a chain of no hops", () => {
    expect(shortestChains(searchChains("a", "a", 6, all), 5)).toEqual({ hops: 0, total: 1, chains: [[{ node: "a", edges: [] }]] });
    expect(firstChain(searchChains("a", "a", 6, all))).toEqual([]);
  });

  it("gives the chain found first as the listing tool reports it", () => {
    const rows = firstChain(searchChains("a", "z", 6, all))!;
    expect(rows.map((r) => `${r.from}${r.edge.direction === "outgoing" ? "→" : "←"}${r.edge.type}:${r.edge.other}`)).toEqual(["a→uses:m", "m→uses:z"]);
  });

  it("counts many shortest chains without listing them", () => {
    // Four layers of three nodes between s and t: 81 chains of five hops.
    const lines: string[] = [];
    const layer = (i: number) => ["a", "b", "c"].map((n) => `${n}${i}`);
    for (const n of layer(0)) lines.push(`s to ${n}`);
    for (let i = 0; i < 3; i++) for (const from of layer(i)) for (const to of layer(i + 1)) lines.push(`${from} to ${to}`);
    for (const n of layer(3)) lines.push(`${n} to t`);
    const found = shortestChains(searchChains("s", "t", 6, { ...graph(...lines), allows: () => true }), 3);
    expect(found.total).toBe(81);
    expect(found.chains.map((c) => c.map((s) => s.node).join(">"))).toEqual(["s>a0>a1>a2>a3>t", "s>a0>a1>a2>b3>t", "s>a0>a1>a2>c3>t"]);
  });
});
