// The typed relationship graph: which concepts and edges to show, and a
// deterministic force-directed layout (same input, same picture).
//
// A neighbourhood can hold hundreds of concepts all related to each other, so
// a graph is drawn to a budget. What tells most comes first: a relationship
// of a type the bundle uses rarely says more about a concept than one of a
// type that joins nearly everything.

import type { BundleIndex, Edge } from "./bundle";

export interface GraphNode {
  /** Bundle path. */
  id: string;
  label: string;
  /** semantic / episodic / procedural. */
  conceptType?: string;
  entityType?: string;
  /** Hops from the centre; 0 for it, and for every node of a whole-bundle graph. */
  hop: number;
  /** Relationships it has in the bundle, drawn or not. */
  degree: number;
  /** In a neighbourhood: the concept it was reached from, and by which type. */
  parent?: string;
  via?: string;
  x: number;
  y: number;
  /** In a radial layout: which way out from the centre, in radians. */
  angle?: number;
}

export interface GraphEdge {
  from: string;
  to: string;
  type: string;
  /** Declared from both ends. */
  both?: boolean;
  /** The relationship by which one end was reached: what a neighbourhood is made of. */
  way?: boolean;
}

export interface Graph {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Relationship types present, sorted: the legend, and stable colour slots. */
  types: string[];
  /** How many of each type's relationships the bundle holds. */
  counts: Map<string, number>;
  /** Concepts or relationships were left out to keep to the budget. */
  cut: { nodes: boolean; edges: number };
}

export interface GraphOptions {
  center?: string;
  depth?: number;
  types?: Set<string>;
  /** The most concepts shown, and the most edges. */
  maxNodes?: number;
  maxEdges?: number;
}

const counted = new WeakMap<BundleIndex, Map<string, number>>();

/** Resolved relationships in the bundle, by type. Counted once for an index. */
export function typeCounts(index: BundleIndex): Map<string, number> {
  const held = counted.get(index);
  if (held) return held;
  const out = new Map<string, number>();
  for (const list of index.outgoing.values()) for (const e of list) if (e.resolved && index.concepts.has(e.resolved)) out.set(e.type, (out.get(e.type) ?? 0) + 1);
  counted.set(index, out);
  return out;
}

const degreeOf = (index: BundleIndex, id: string) => (index.outgoing.get(id)?.length ?? 0) + (index.incoming.get(id)?.length ?? 0);

/**
 * Concepts and resolved edges of a bundle. With `center`, only concepts
 * within `depth` hops of it (either direction). The work is bounded by the
 * budget, not by the size of the bundle: only concepts that are shown are
 * looked at for what they relate to.
 */
export function graphOf(index: BundleIndex, opts: GraphOptions = {}): Graph {
  const { types, maxNodes = Infinity, maxEdges = Infinity } = opts;
  const counts = typeCounts(index);
  const rarity = (type: string) => counts.get(type) ?? Infinity;
  const usable = (e: Edge): e is Edge & { resolved: string } => !!e.resolved && e.from !== e.resolved && index.concepts.has(e.resolved) && (!types || types.has(e.type));
  const hop = new Map<string, number>();
  /** The edge by which each concept was reached: always drawn, so none is left hanging. */
  const reached = new Map<string, Edge & { resolved: string }>();
  let cutNodes = false;
  const { center } = opts;
  if (center && index.concepts.has(center)) {
    hop.set(center, 0);
    let frontier = [center];
    for (let d = 1; d <= (opts.depth ?? 1) && frontier.length && !(cutNodes && hop.size >= maxNodes); d++) {
      // The most telling way to each new concept.
      const best = new Map<string, Edge & { resolved: string }>();
      for (const id of frontier) {
        for (const e of [...(index.outgoing.get(id) ?? []), ...(index.incoming.get(id) ?? [])]) {
          if (!usable(e)) continue;
          const other = e.from === id ? e.resolved : e.from;
          if (hop.has(other)) continue;
          const held = best.get(other);
          if (!held || rarity(e.type) < rarity(held.type)) best.set(other, e);
        }
      }
      const order = [...best].sort(([a, x], [b, y]) => rarity(x.type) - rarity(y.type) || (a < b ? -1 : a > b ? 1 : 0));
      const room = Math.max(0, maxNodes - hop.size);
      if (order.length > room) cutNodes = true;
      frontier = [];
      for (const [id, e] of order.slice(0, room)) {
        hop.set(id, d);
        reached.set(id, e);
        frontier.push(id);
      }
    }
  } else {
    let ids = [...index.concepts.keys()];
    if (ids.length > maxNodes) {
      cutNodes = true;
      const weight = new Map<string, number>();
      for (const list of index.outgoing.values()) {
        for (const e of list) {
          if (!usable(e)) continue;
          const w = 1 / rarity(e.type);
          weight.set(e.from, (weight.get(e.from) ?? 0) + w);
          weight.set(e.resolved, (weight.get(e.resolved) ?? 0) + w);
        }
      }
      ids = ids.sort((a, b) => (weight.get(b) ?? 0) - (weight.get(a) ?? 0) || (a < b ? -1 : 1)).slice(0, maxNodes);
    }
    for (const id of ids) hop.set(id, 0);
  }

  const nodes = [...hop.keys()].sort().map((id): GraphNode => {
    const fm = index.concepts.get(id)!.frontmatter;
    const entity = fm.entity as { entity_type?: unknown } | null | undefined;
    const title = typeof fm.title === "string" ? fm.title : id.split("/").pop()!.replace(/\.md$/, "");
    const by = reached.get(id);
    return {
      ...(by ? { parent: by.from === id ? by.resolved : by.from, via: by.type } : {}),
      id, label: title, hop: hop.get(id)!, degree: degreeOf(index, id), x: 0, y: 0,
      ...(typeof fm.type === "string" ? { conceptType: fm.type } : {}),
      ...(typeof entity?.entity_type === "string" ? { entityType: entity.entity_type } : {}),
    };
  });

  // One line for a relationship of one type between two concepts, whichever end declares it.
  const merged = new Map<string, GraphEdge>();
  for (const id of hop.keys()) {
    for (const e of index.outgoing.get(id) ?? []) {
      if (!usable(e) || !hop.has(e.resolved)) continue;
      const back = merged.get(`${e.resolved}\0${e.from}\0${e.type}`);
      if (back) back.both = true;
      else merged.set(`${e.from}\0${e.resolved}\0${e.type}`, { from: e.from, to: e.resolved, type: e.type });
    }
  }
  let edges = [...merged.values()];
  const ways = new Set([...reached.values()].flatMap((e) => [`${e.from}\0${e.resolved}\0${e.type}`, `${e.resolved}\0${e.from}\0${e.type}`]));
  for (const e of edges) if (ways.has(`${e.from}\0${e.to}\0${e.type}`)) e.way = true;
  const present = [...new Set(edges.map((e) => e.type))].sort();
  let cutEdges = 0;
  if (edges.length > maxEdges) {
    const first = (e: GraphEdge) => (e.way ? 0 : e.from === center || e.to === center ? 1 : 2);
    const ranked = edges.map((e, i) => ({ e, i, f: first(e), r: rarity(e.type) })).sort((a, b) => a.f - b.f || a.r - b.r || a.i - b.i);
    cutEdges = edges.length - maxEdges;
    edges = ranked.slice(0, maxEdges).map((x) => x.e);
  }
  return { nodes, edges, types: present, counts, cut: { nodes: cutNodes, edges: cutEdges } };
}

/** Mulberry32: a small seeded PRNG, so layouts are reproducible. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Fruchterman–Reingold layout in a `size` × `size` square centred on 0,
 * in place. Deterministic for a given graph and seed. `from` is where nodes
 * already are, so that a changed graph does not jump.
 */
export function layout(graph: Graph, opts: { size?: number; iterations?: number; seed?: number; from?: ReadonlyMap<string, { x: number; y: number }> } = {}): Graph {
  const size = opts.size ?? 1000;
  const n = graph.nodes.length;
  if (n === 0) return graph;
  const rand = prng(opts.seed ?? 7);
  const k = Math.sqrt((size * size) / n) * 0.6;
  const local = graph.nodes.some((node) => node.hop > 0);
  // Each starts on a ring as far out as its hops, so that the picture unfolds from the centre.
  for (const node of graph.nodes) {
    if (opts.from?.has(node.id)) {
      Object.assign(node, opts.from.get(node.id));
      continue;
    }
    const angle = rand() * 2 * Math.PI;
    const far = node.hop > 0 ? (size / 8) * (node.hop + rand() * 0.5) : local ? 0 : (size / 2) * Math.sqrt(rand());
    node.x = Math.cos(angle) * far;
    node.y = Math.sin(angle) * far;
  }
  if (n === 1) {
    graph.nodes[0]!.x = 0;
    graph.nodes[0]!.y = 0;
    return graph;
  }
  const at = new Map(graph.nodes.map((node, i) => [node.id, i]));
  const joined = new Float64Array(n);
  for (const e of graph.edges) {
    joined[at.get(e.from)!]!++;
    joined[at.get(e.to)!]!++;
  }
  const iterations = opts.iterations ?? 300;
  let temperature = size / 10;
  for (let it = 0; it < iterations; it++) {
    const dx = new Float64Array(n);
    const dy = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const a = graph.nodes[i]!;
        const b = graph.nodes[j]!;
        let x = a.x - b.x;
        let y = a.y - b.y;
        let d = Math.hypot(x, y);
        if (d < 0.01) {
          x = rand() - 0.5;
          y = rand() - 0.5;
          d = 0.01;
        }
        const f = (k * k) / d;
        dx[i]! += (x / d) * f;
        dy[i]! += (y / d) * f;
        dx[j]! -= (x / d) * f;
        dy[j]! -= (y / d) * f;
      }
    }
    for (const e of graph.edges) {
      const i = at.get(e.from)!;
      const j = at.get(e.to)!;
      if (i === j) continue;
      const a = graph.nodes[i]!;
      const b = graph.nodes[j]!;
      const x = a.x - b.x;
      const y = a.y - b.y;
      const d = Math.max(Math.hypot(x, y), 0.01);
      // A concept that everything joins would pull it all into one heap.
      const f = (d * d) / k / Math.sqrt(Math.max(1, Math.min(joined[i]!, joined[j]!)));
      dx[i]! -= (x / d) * f;
      dy[i]! -= (y / d) * f;
      dx[j]! += (x / d) * f;
      dy[j]! += (y / d) * f;
    }
    for (let i = 0; i < n; i++) {
      const node = graph.nodes[i]!;
      // Gentle pull to the centre keeps disconnected parts on screen.
      dx[i]! -= node.x * 0.01 * k;
      dy[i]! -= node.y * 0.01 * k;
      const d = Math.max(Math.hypot(dx[i]!, dy[i]!), 0.01);
      const step = Math.min(d, temperature);
      node.x = Math.max(-size / 2, Math.min(size / 2, node.x + (dx[i]! / d) * step));
      node.y = Math.max(-size / 2, Math.min(size / 2, node.y + (dy[i]! / d) * step));
    }
    temperature = Math.max(temperature * 0.97, 0.5);
  }
  return graph;
}

/**
 * Radial layout of a neighbourhood, in place: the centre in the middle, each
 * concept as many rings out as it is hops away, in the sector of the concept
 * it was reached from. Siblings stand together by relationship type, then
 * entity type, then name, so that a type reads as one sector.
 */
export function radialLayout(graph: Graph, opts: { ring?: number } = {}): Graph {
  const ring = opts.ring ?? 250;
  const children = new Map<string, GraphNode[]>();
  const roots: GraphNode[] = [];
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  for (const node of graph.nodes) {
    if (node.parent === undefined || !byId.has(node.parent)) {
      roots.push(node);
      continue;
    }
    const list = children.get(node.parent);
    if (list) list.push(node);
    else children.set(node.parent, [node]);
  }
  for (const list of children.values()) {
    list.sort((a, b) => (a.via ?? "").localeCompare(b.via ?? "") || (a.entityType ?? "").localeCompare(b.entityType ?? "") || a.label.localeCompare(b.label, undefined, { numeric: true }) || (a.id < b.id ? -1 : 1));
  }
  const leaves = (node: GraphNode): number => {
    const list = children.get(node.id);
    return list ? list.reduce((sum, c) => sum + leaves(c), 0) : 1;
  };
  const place = (node: GraphNode, from: number, to: number) => {
    const angle = (from + to) / 2;
    node.x = Math.cos(angle) * ring * node.hop;
    node.y = Math.sin(angle) * ring * node.hop;
    if (node.hop > 0) node.angle = angle;
    const list = children.get(node.id) ?? [];
    const total = list.reduce((sum, c) => sum + leaves(c), 0);
    let at = from;
    for (const c of list) {
      const wide = ((to - from) * leaves(c)) / total;
      place(c, at, at + wide);
      at += wide;
    }
  };
  // From the top, clockwise.
  for (const node of roots) place(node, -Math.PI / 2, (3 * Math.PI) / 2);
  return graph;
}
