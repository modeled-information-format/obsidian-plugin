// Walking a graph of typed relationships: the relationships within a number
// of hops of a node, a bounded neighbourhood of nodes and edges, and the
// shortest chains between two nodes. Pure and generic: a caller supplies the
// edges of a node and says which edge leads where, so the same walk serves
// the relationship listing, the neighbourhood tool and the path tool.

/** What a walk needs of an edge: its type, and whether the node it was read from declares it or has it declared to it. */
export interface WalkEdge {
  type: string;
  direction: "outgoing" | "incoming";
}

export interface WalkSource<E extends WalkEdge> {
  /** The edges of a node, in both directions. Their order is the order they are followed in. */
  edgesOf(node: string): readonly E[];
  /** The node at the other end of an edge, when it is one that can be walked on from. */
  node(edge: E): string | undefined;
}

export interface WalkRow<E> {
  /** How many hops from the start the edge was found at, from 1. */
  hop: number;
  /** The node the edge was read from. */
  from: string;
  edge: E;
}

export interface WalkOptions<E extends WalkEdge> extends WalkSource<E> {
  /** What stands for the far end of an edge that is no node (a target that does not resolve), so that the edge is still listed once. */
  end?(edge: E): string;
  /** Whether an edge found at a hop is followed. */
  allows(hop: number, edge: E): boolean;
  /** Whether an allowed edge is left out because of what it leads to; such edges are counted. */
  hidden?(edge: E): boolean;
}

/**
 * Every relationship within `hops` of `start`, breadth first. An edge between
 * two nodes that are both reached is seen from both ends and listed once, at
 * the hop it was first found. Edges are followed from the nodes found at
 * hops below `hops`, so an edge between two nodes of the last hop is not
 * listed.
 */
export function walkEdges<E extends WalkEdge>(start: string, hops: number, o: WalkOptions<E>): { rows: WalkRow<E>[]; excluded: number } {
  const rows: WalkRow<E>[] = [];
  const seen = new Set([start]);
  const listed = new Set<string>();
  let excluded = 0;
  let frontier = [start];
  for (let hop = 1; hop <= hops && frontier.length; hop++) {
    const next: string[] = [];
    for (const from of frontier) {
      for (const edge of o.edgesOf(from)) {
        if (!o.allows(hop, edge)) continue;
        const other = o.node(edge);
        const far = other ?? o.end?.(edge) ?? "";
        const [a, b] = edge.direction === "outgoing" ? [from, far] : [far, from];
        const key = `${a}\u0000${edge.type}\u0000${b}`;
        if (listed.has(key)) continue;
        if (o.hidden?.(edge)) {
          excluded++;
          continue;
        }
        listed.add(key);
        rows.push({ hop, from, edge });
        if (other !== undefined && !seen.has(other)) {
          seen.add(other);
          next.push(other);
        }
      }
    }
    frontier = next;
  }
  return { rows, excluded };
}

/** By type, then outgoing before incoming, then the far end: an order that does not depend on how the edges were stored. */
export const edgeOrder =
  <E extends WalkEdge>(far: (edge: E) => string) =>
  (a: E, b: E): number =>
    (a.type < b.type ? -1 : a.type > b.type ? 1 : 0) || (a.direction === b.direction ? 0 : a.direction === "outgoing" ? -1 : 1) || (far(a) < far(b) ? -1 : far(a) > far(b) ? 1 : 0);

export interface NeighbourNode {
  node: string;
  /** Hops from the start; the start itself is 0. */
  hop: number;
}

export interface NeighbourEdge {
  /** The node that declares the relationship. */
  from: string;
  type: string;
  /** The node it points at. */
  to: string;
}

export interface Neighbourhood {
  /** The start, then the nodes reached, nearest first; within a hop in the order found. */
  nodes: NeighbourNode[];
  /** The relationships among those nodes, each once, in the direction declared, in the order found. */
  edges: NeighbourEdge[];
  /** Nodes and edges within the depth before any cap, the start not counted. */
  totalNodes: number;
  totalEdges: number;
  /** Left out by the caps. */
  omittedNodes: number;
  omittedEdges: number;
  /** Distinct nodes left out by `hidden`, and allowed edges that lead to nothing that is a node. */
  hiddenNodes: number;
  unresolved: number;
}

export interface NeighbourOptions<E extends WalkEdge> extends WalkSource<E> {
  allows(edge: E): boolean;
  /** Whether a node is left out, and not walked through. */
  hidden?(node: string): boolean;
  /** Nodes returned at most, the start not counted. */
  maxNodes: number;
  /** Edges returned at most. */
  maxEdges: number;
}

/**
 * The nodes within `depth` hops of `start` and the relationships among them,
 * breadth first and in a fixed order: the edges of each node are followed by
 * type, then direction, then far end. A relationship between two of the
 * farthest nodes is included. The nearest `maxNodes` are returned,
 * with the edges that join returned nodes; what the caps leave out is
 * counted, never dropped silently.
 */
export function neighbourhood<E extends WalkEdge>(start: string, depth: number, o: NeighbourOptions<E>): Neighbourhood {
  const sort = edgeOrder<E>((e) => o.node(e) ?? "");
  const hiddenNodes = new Set<string>();
  let unresolved = 0;
  const counted = new Set<E>();
  const { rows } = walkEdges<E>(start, depth, {
    edgesOf: (node) => [...o.edgesOf(node)].sort(sort),
    node: (edge) => o.node(edge),
    allows: (_hop, edge) => {
      if (!o.allows(edge)) return false;
      const other = o.node(edge);
      if (other === undefined) {
        if (!counted.has(edge)) unresolved++;
        counted.add(edge);
        return false;
      }
      if (o.hidden?.(other)) {
        hiddenNodes.add(other);
        return false;
      }
      return true;
    },
  });
  const hopOf = new Map<string, number>([[start, 0]]);
  const all: NeighbourEdge[] = [];
  for (const r of rows) {
    const other = o.node(r.edge)!;
    if (!hopOf.has(other)) hopOf.set(other, r.hop);
    all.push(r.edge.direction === "outgoing" ? { from: r.from, type: r.edge.type, to: other } : { from: other, type: r.edge.type, to: r.from });
  }
  // The walk does not read the edges of the farthest nodes. Those that join two nodes already reached belong to the neighbourhood too.
  const listed = new Set(all.map((e) => `${e.from}\u0000${e.type}\u0000${e.to}`));
  for (const [node, hop] of hopOf) {
    if (hop !== depth) continue;
    for (const edge of [...o.edgesOf(node)].sort(sort)) {
      const other = o.node(edge);
      if (other === undefined || !hopOf.has(other) || !o.allows(edge)) continue;
      const e = edge.direction === "outgoing" ? { from: node, type: edge.type, to: other } : { from: other, type: edge.type, to: node };
      const key = `${e.from}\u0000${e.type}\u0000${e.to}`;
      if (listed.has(key)) continue;
      listed.add(key);
      all.push(e);
    }
  }
  const reached = [...hopOf].map(([node, hop]) => ({ node, hop }));
  const nodes = reached.slice(0, Math.max(0, o.maxNodes) + 1);
  const kept = new Set(nodes.map((n) => n.node));
  const joining = all.filter((e) => kept.has(e.from) && kept.has(e.to));
  const edges = joining.slice(0, Math.max(0, o.maxEdges));
  return {
    nodes,
    edges,
    totalNodes: reached.length - 1,
    totalEdges: all.length,
    omittedNodes: reached.length - nodes.length,
    omittedEdges: all.length - edges.length,
    hiddenNodes: hiddenNodes.size,
    unresolved,
  };
}

export interface ChainOptions<E extends WalkEdge> extends WalkSource<E> {
  allows(edge: E): boolean;
  /** Whether a node is passed over: not stepped on, and not reached. */
  hidden?(node: string): boolean;
}

/** What a breadth-first search from one node towards another found: every node's distance and the edges that first reached it. */
export interface ChainSearch<E> {
  start: string;
  goal: string;
  /** Hops of the shortest chain, when there is one within the hops allowed. */
  hops?: number;
  /** For each node reached on the way: every edge from a node one hop nearer the start, in the order found. */
  reachedBy: Map<string, Array<WalkRow<E>>>;
}

/**
 * Search breadth first from `start` for `goal`, at most `maxHops` away,
 * following allowed edges in either direction as the caller's `allows`
 * permits. The search stops at the first hop that reaches the goal, so
 * every chain it holds is a shortest one.
 */
export function searchChains<E extends WalkEdge>(start: string, goal: string, maxHops: number, o: ChainOptions<E>): ChainSearch<E> {
  const reachedBy = new Map<string, Array<WalkRow<E>>>();
  if (start === goal) return { start, goal, hops: 0, reachedBy };
  const distance = new Map<string, number>([[start, 0]]);
  let frontier = [start];
  for (let hop = 1; hop <= maxHops && frontier.length; hop++) {
    const next: string[] = [];
    for (const from of frontier) {
      for (const edge of o.edgesOf(from)) {
        const other = o.node(edge);
        if (other === undefined || !o.allows(edge)) continue;
        const known = distance.get(other);
        if (known !== undefined && known < hop) continue;
        if (known === undefined) {
          if (o.hidden?.(other)) continue;
          distance.set(other, hop);
          next.push(other);
        }
        reachedBy.get(other)?.push({ hop, from, edge }) ?? reachedBy.set(other, [{ hop, from, edge }]);
      }
    }
    if (distance.has(goal)) return { start, goal, hops: hop, reachedBy };
    frontier = next;
  }
  return { start, goal, reachedBy };
}

/** The chain a search found first: at each node, the edge that reached it first. Undefined when the goal was not reached. */
export function firstChain<E>(search: ChainSearch<E>): Array<WalkRow<E>> | undefined {
  if (search.hops === undefined) return undefined;
  const rows: Array<WalkRow<E>> = [];
  for (let step = search.goal; step !== search.start; ) {
    const row = search.reachedBy.get(step)![0]!;
    rows.unshift(row);
    step = row.from;
  }
  return rows;
}

export interface ChainStep<E> {
  node: string;
  /** The edges that join this node to the next one of the chain, as read from this node; empty on the last node. */
  edges: E[];
}

export interface Chains<E> {
  /** Hops of every chain listed; undefined when the goal was not reached. */
  hops?: number;
  /** How many different shortest chains of nodes there are. */
  total: number;
  /** The first `limit` of them, each from the start to the goal. */
  chains: Array<Array<ChainStep<E>>>;
}

/**
 * The shortest chains a search found, as sequences of nodes, in a fixed
 * order: chains are compared node by node from the start, by `rank`
 * (the node's own key when none is given). Two nodes joined by several
 * relationships are one step that lists them all, by type then direction,
 * each as read from the node nearer the start.
 */
export function shortestChains<E extends WalkEdge>(search: ChainSearch<E>, limit: number, rank: (node: string) => string = (n) => n): Chains<E> {
  if (search.hops === undefined) return { total: 0, chains: [] };
  if (search.hops === 0) return { hops: 0, total: 1, chains: [[{ node: search.start, edges: [] }]] };
  // The nodes that lie on a shortest chain, found by walking back from the goal; and for each, the nodes that follow it.
  const onward = new Map<string, Map<string, E[]>>();
  const walked = new Set<string>();
  const queue = [search.goal];
  while (queue.length) {
    const node = queue.shift()!;
    if (walked.has(node)) continue;
    walked.add(node);
    for (const row of search.reachedBy.get(node) ?? []) {
      const next = onward.get(row.from) ?? new Map<string, E[]>();
      onward.set(row.from, next);
      next.set(node, [...(next.get(node) ?? []), row.edge]);
      queue.push(row.from);
    }
  }
  const byRank = (a: string, b: string) => (rank(a) < rank(b) ? -1 : rank(a) > rank(b) ? 1 : a < b ? -1 : a > b ? 1 : 0);
  const sort = edgeOrder<E>(() => "");
  const counts = new Map<string, number>();
  const count = (node: string): number => {
    if (node === search.goal) return 1;
    const known = counts.get(node);
    if (known !== undefined) return known;
    let n = 0;
    for (const next of onward.get(node)?.keys() ?? []) n += count(next);
    counts.set(node, n);
    return n;
  };
  const chains: Array<Array<ChainStep<E>>> = [];
  const extend = (node: string, sofar: Array<ChainStep<E>>): void => {
    if (chains.length >= limit) return;
    if (node === search.goal) return void chains.push([...sofar, { node, edges: [] }]);
    const next = onward.get(node);
    if (!next) return;
    for (const to of [...next.keys()].sort(byRank)) extend(to, [...sofar, { node, edges: [...next.get(to)!].sort(sort) }]);
  };
  extend(search.start, []);
  return { hops: search.hops, total: count(search.start), chains };
}
