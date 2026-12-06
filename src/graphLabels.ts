// Relationship types on Obsidian's own graph. The graph already draws an
// edge for every path target, because the `## Relationships` section holds
// real links; it does not say what kind each one is. This writes the MIF
// type at the middle of each such edge.
//
// Obsidian has no API for the graph. The labels are drawn into the graph's
// own renderer, whose shape is checked on every pass; it is off unless the
// user turns it on, and anything unexpected removes the labels and stops.

import type { App } from "obsidian";

import type { MifManager } from "./manager";

interface GraphNode {
  id: string;
  x: number;
  y: number;
}
interface GraphLink {
  source: GraphNode;
  target: GraphNode;
  rendered?: boolean;
}
interface PixiText {
  x: number;
  y: number;
  alpha: number;
  visible: boolean;
  text: string;
  scale: { set(v: number): void };
  anchor: { set(x: number, y: number): void };
  style: { fill?: unknown };
  parent?: { removeChild(child: unknown): void } | null;
  destroy(): void;
  eventMode?: string;
}
interface Renderer {
  links: GraphLink[];
  hanger: { addChild(child: unknown): void } | null;
  scale: number;
  colors?: { text?: { rgb: number; a: number } };
  changed?(): void;
}
interface Pixi {
  Text: new (text: string, style: Record<string, unknown>) => PixiText;
}

const GRAPH_VIEWS = ["graph", "localgraph"];
/** Below this zoom the labels would be a smear; they fade out before it. */
const MIN_SCALE = 0.55;
const FONT_PX = 11;
/** Past this many edges on screen the labels are skipped: a full vault graph is not readable with them. */
const MAX_LABELS = 400;

/** `from\nto` (vault paths) to the relationship types declared from one to the other. */
export function edgeTypes(manager: MifManager): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const root of manager.bundleRoots()) {
    const index = manager.indexOfRoot(root);
    if (!index) continue;
    for (const [from, edges] of index.outgoing) {
      for (const edge of edges) {
        if (edge.resolved === undefined) continue;
        const key = `${manager.toVaultPath(root, from)}\n${manager.toVaultPath(root, edge.resolved)}`;
        const types = out.get(key) ?? [];
        if (!types.includes(edge.type)) types.push(edge.type);
        out.set(key, types);
      }
    }
  }
  return out;
}

function usable(r: unknown): r is Renderer {
  const x = r as Partial<Renderer> | null | undefined;
  return !!x && Array.isArray(x.links) && typeof x.scale === "number" && !!x.hanger && typeof x.hanger.addChild === "function";
}

export class GraphLabels {
  private frame?: number;
  private types = new Map<string, string[]>();
  private stale = true;
  private readonly labels = new Map<Renderer, Map<GraphLink, PixiText>>();
  private failed = false;
  private on = false;

  constructor(private readonly app: App, private readonly manager: MifManager, private readonly log: (event: string, detail?: Record<string, unknown>) => void) {}

  get running(): boolean {
    return this.frame !== undefined;
  }

  /** The relationship index changed: read the types again on the next pass. */
  invalidate(): void {
    this.stale = true;
  }

  set(on: boolean): void {
    this.on = on;
    this.wake();
    if (!on) {
      this.failed = false;
      this.stop();
    }
  }

  /** Start drawing if the setting is on and a graph is open; the loop rests while none is. Call when the layout changes. */
  wake(): void {
    if (this.on && !this.running && !this.failed && this.graphOpen()) {
      const tick = () => {
        this.frame = window.requestAnimationFrame(tick);
        try {
          this.pass();
        } catch (err) {
          this.failed = true;
          this.log("graph-labels-error", { message: (err as Error).message });
          this.stop();
        }
      };
      this.frame = window.requestAnimationFrame(tick);
    }
  }

  private graphOpen(): boolean {
    return GRAPH_VIEWS.some((type) => this.app.workspace.getLeavesOfType(type).length > 0);
  }

  stop(): void {
    if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
    this.frame = undefined;
    for (const [renderer, labels] of this.labels) {
      for (const text of labels.values()) drop(text);
      renderer.changed?.();
    }
    this.labels.clear();
  }

  private pass(): void {
    const renderers: Renderer[] = [];
    for (const type of GRAPH_VIEWS) {
      for (const leaf of this.app.workspace.getLeavesOfType(type)) {
        const r = (leaf.view as unknown as { renderer?: unknown }).renderer;
        if (usable(r)) renderers.push(r);
      }
    }
    // A closed graph takes its labels with it.
    for (const [renderer, labels] of this.labels) {
      if (renderers.includes(renderer)) continue;
      for (const text of labels.values()) drop(text);
      this.labels.delete(renderer);
    }
    if (!renderers.length) {
      // No graph is open: rest until the layout changes.
      if (!this.graphOpen()) this.stop();
      return;
    }
    const pixi = (window as unknown as { PIXI?: Pixi }).PIXI;
    if (!pixi?.Text) return;
    if (this.stale) {
      this.types = edgeTypes(this.manager);
      this.stale = false;
    }
    for (const renderer of renderers) this.draw(renderer, pixi);
  }

  private draw(renderer: Renderer, pixi: Pixi): void {
    const labels = this.labels.get(renderer) ?? new Map<GraphLink, PixiText>();
    this.labels.set(renderer, labels);
    const live = new Set<GraphLink>();
    const show = renderer.scale >= MIN_SCALE && renderer.links.length <= MAX_LABELS;
    let added = false;
    if (show) {
      for (const link of renderer.links) {
        if (!link.rendered || !link.source || !link.target) continue;
        const types = this.types.get(`${link.source.id}\n${link.target.id}`);
        if (!types) continue;
        live.add(link);
        const label = types.join(", ");
        let text = labels.get(link);
        if (!text) {
          text = new pixi.Text(label, { fontSize: FONT_PX * 2, fill: renderer.colors?.text?.rgb ?? 0x888888 });
          text.anchor.set(0.5, 0.5);
          text.eventMode = "none";
          renderer.hanger!.addChild(text);
          labels.set(link, text);
          added = true;
        } else if (text.text !== label) text.text = label;
        // Where both notes relate to each other there are two edges on one line: each label sits on its own side.
        const dx = link.target.x - link.source.x;
        const dy = link.target.y - link.source.y;
        const length = Math.hypot(dx, dy) || 1;
        const off = 7 / renderer.scale;
        text.x = (link.source.x + link.target.x) / 2 + (-dy / length) * off;
        text.y = (link.source.y + link.target.y) / 2 + (dx / length) * off;
        // Drawn at twice the size and scaled down, so the text stays sharp when zoomed in.
        text.scale.set(0.5 / renderer.scale);
        text.alpha = Math.min(1, (renderer.scale - MIN_SCALE) * 4) * (renderer.colors?.text?.a ?? 1);
        text.visible = true;
      }
    }
    for (const [link, text] of labels) {
      if (live.has(link)) continue;
      drop(text);
      labels.delete(link);
      added = true;
    }
    if (added) renderer.changed?.();
  }
}

function drop(text: PixiText): void {
  try {
    text.parent?.removeChild(text);
    text.destroy();
  } catch {
    // The graph it belonged to has already been torn down.
  }
}
