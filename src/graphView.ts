// Typed relationship graph. Edges are coloured by relationship type, nodes by
// concept type and sized by how much they relate to. Around a note the graph is
// radial: the note in the middle, what it relates to around it by type, and the
// relationships between those only when one is pointed at. SVG, brand colours from styles.css. What is
// drawn keeps to a budget, whatever the size of the bundle (engine/graph.ts).
// Note: Obsidian's createSvg passes `cls` straight to classList.add, so
// several classes must be an array (unlike createEl, which splits strings).

import { ItemView, TFile, type WorkspaceLeaf } from "obsidian";

import { graphOf, layout, radialLayout, typeCounts, type Graph, type GraphNode } from "./engine";
import type { MifManager } from "./manager";
import { clearable } from "./searchBox";

export const GRAPH_VIEW = "mif-graph";
const SLOTS = 8; // --mif-graph-1 … --mif-graph-8
const SIZES = [30, 60, 120, 250] as const;
/** Edges drawn for each concept shown. */
const EDGES_PER_NODE = 4;
/** With more concepts than this, labels show for the best connected, and on hover. A radial graph labels what its rings have room for. */
const LABELLED = 24;
/** Screen pixels a label takes outside the rings of a radial graph. */
const LABEL_PX = 165;
/** About how wide the outer ring is drawn, and the least between two labels on a ring. */
const RING_PX = 160;
const LABEL_GAP_PX = 12;
/** The least time between two redraws the reader did not ask for. */
const QUIET_MS = 1500;

export interface GraphHost {
  manager: MifManager;
}

const short = (s: string) => (s.length > 26 ? `${s.slice(0, 25)}…` : s);

/** The concepts of a radial graph whose labels do not run into the one before them on their ring. */
export function roomForLabels(graph: Graph): Set<string> {
  const out = new Set<string>();
  const rings = graph.nodes.reduce((m, n) => Math.max(m, n.hop), 1);
  for (let hop = 1; hop <= rings; hop++) {
    // How far apart, in radians, two labels must be on this ring, as it is drawn when it fits the panel.
    const gap = LABEL_GAP_PX / ((RING_PX * hop) / rings);
    let last = -Infinity;
    let first = Infinity;
    for (const n of graph.nodes.filter((x) => x.hop === hop).sort((x, y) => (x.angle ?? 0) - (y.angle ?? 0))) {
      const at = n.angle ?? 0;
      // The last one on a ring also meets the first.
      if (at - last < gap || first + 2 * Math.PI - at < gap) continue;
      out.add(n.id);
      last = at;
      first = Math.min(first, at);
    }
  }
  return out;
}

export class GraphView extends ItemView {
  // Not `scope`: that is a View internal (keyboard scope).
  private reach: "local" | "bundle" = "local";
  private depth = 1;
  private most: number = 60;
  private hidden = new Set<string>();
  private lastKey = "";
  /** Where concepts were last drawn: a changed graph starts from there. */
  private placed = new Map<string, { x: number; y: number }>();
  private query = "";
  private svg?: SVGSVGElement;
  private shown = new Map<string, { el: Element; node: GraphNode }>();
  private resized?: () => void;

  constructor(leaf: WorkspaceLeaf, private readonly host: GraphHost) {
    super(leaf);
  }
  override getViewType() {
    return GRAPH_VIEW;
  }
  override getDisplayText() {
    return "MIF graph";
  }
  override getIcon() {
    return "waypoints";
  }

  override async onOpen() {
    let timer = 0;
    let drawn = 0;
    const later = (wait: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // Not while it cannot be seen: it is brought up to date when it is shown.
        if (!this.visible()) return;
        drawn = Date.now();
        this.render();
      }, wait);
    };
    this.registerEvent(this.app.workspace.on("file-open", () => later(200)));
    this.registerEvent(this.app.workspace.on("layout-change", () => later(200)));
    this.registerEvent(this.app.workspace.on("active-leaf-change", () => later(200)));
    // A background ingest changes something all the time.
    this.registerEvent(this.host.manager.on("changed", () => later(Math.max(200, drawn + QUIET_MS - Date.now()))));
    this.registerDomEvent(window, "resize", () => this.resized?.());
    this.register(() => window.clearTimeout(timer));
    if (this.visible()) this.render();
  }

  private visible(): boolean {
    const el = this.contentEl as HTMLElement & { isShown?: () => boolean };
    return el.isShown ? el.isShown() : true;
  }

  /** Current graph, before layout (exposed for tests). */
  graph(): { graph: Graph; root: string; center?: string; legend: string[] } | undefined {
    const file = this.app.workspace.getActiveFile();
    const ctx = file ? this.host.manager.indexFor(file.path) : undefined;
    const root = ctx?.info.root ?? this.host.manager.bundleRoots()[0] ?? "";
    const index = ctx?.index ?? this.host.manager.bundleInfo(root)?.index;
    if (!index) return undefined;
    const center = this.reach === "local" ? ctx?.bundlePath : undefined;
    const known = new Set(typeCounts(index).keys());
    const graph = graphOf(index, {
      ...(center === undefined ? {} : { center }), depth: this.depth, types: new Set([...known].filter((t) => !this.hidden.has(t))),
      maxNodes: this.most, maxEdges: this.most * EDGES_PER_NODE,
    });
    // What can be shown, and what is hidden, so that it can be shown again.
    const legend = [...new Set([...graph.types, ...[...this.hidden].filter((t) => known.has(t))])].sort();
    return { graph, root, ...(center === undefined ? {} : { center }), legend };
  }

  private render() {
    // Never leave the panel blank: show and log any drawing error (as the Properties panel does).
    try {
      this.draw();
    } catch (err) {
      const e = err as Error;
      this.lastKey = "";
      this.contentEl.createEl("p", { cls: "mif-error-text", text: `MIF graph failed: ${e.message}` });
      this.host.manager.debug("graph-error", { message: e.message, stack: e.stack?.split("\n").slice(0, 8) });
    }
  }

  private choose(el: HTMLElement, label: string, options: Array<[string, string]>, value: string, set: (v: string) => void) {
    const s = el.createEl("select", { cls: "dropdown", attr: { "aria-label": label } });
    for (const [v, text] of options) s.createEl("option", { value: v, text });
    s.value = value;
    s.onchange = () => {
      set(s.value);
      this.render();
    };
  }

  private draw() {
    const g = this.graph();
    const key = JSON.stringify([this.reach, this.depth, this.most, [...this.hidden], g?.center, g?.graph.nodes.map((n) => [n.id, n.label]), g?.graph.edges.map((e) => `${e.from}>${e.type}>${e.to}`), g?.graph.cut]);
    if (key === this.lastKey) return;
    this.lastKey = key;
    const el = this.contentEl;
    el.empty();
    this.shown = new Map();
    this.svg = undefined;
    this.resized = undefined;
    el.addClass("mif-view", "mif-graph-view");

    const controls = el.createDiv({ cls: "mif-controls" });
    this.choose(controls, "What to show", [["local", "Around this note"], ["bundle", "Whole bundle"]], this.reach, (v) => (this.reach = v as "local" | "bundle"));
    if (this.reach === "local") this.choose(controls, "Hops", [1, 2, 3].map((d): [string, string] => [String(d), `${d} hop${d > 1 ? "s" : ""}`]), String(this.depth), (v) => (this.depth = Number(v)));
    this.choose(controls, "Concepts shown", SIZES.map((n): [string, string] => [String(n), `Up to ${n} concepts`]), String(this.most), (v) => (this.most = Number(v)));
    if (!g) {
      el.createEl("p", { cls: "mif-muted", text: "No MIF bundle is loaded." });
      return;
    }
    const { graph, root, center, legend } = g;
    if (this.reach === "local" && !center) {
      el.createEl("p", { cls: "mif-muted", text: "Open a MIF concept to see its neighbourhood, or show the whole bundle." });
      return;
    }
    const find = controls.createEl("input", { type: "search", placeholder: "Find in graph", attr: { "aria-label": "Find in graph" } });
    find.value = this.query;
    find.oninput = () => {
      this.query = find.value;
      this.mark();
    };
    clearable(find);

    // Legend: one swatch per relationship type; click to hide / show, Alt-click to show only it.
    const slot = new Map(legend.map((t, i) => [t, (i % SLOTS) + 1]));
    const legendEl = el.createDiv({ cls: "mif-graph-legend" });
    for (const t of legend) {
      const item = legendEl.createEl("button", { cls: `mif-graph-type${this.hidden.has(t) ? " is-hidden" : ""}`, attr: { "aria-pressed": String(!this.hidden.has(t)), title: "Click to hide or show. Alt-click to show only this type." } });
      item.createSpan({ cls: `mif-graph-swatch mif-graph-c${slot.get(t)}` });
      item.createSpan({ text: t });
      item.createSpan({ cls: "mif-muted", text: String(graph.counts.get(t) ?? 0) });
      item.onclick = (ev) => {
        const alone = legend.every((x) => (x === t) !== this.hidden.has(x));
        if (ev.altKey) this.hidden = new Set(alone ? [] : legend.filter((x) => x !== t));
        else if (this.hidden.has(t)) this.hidden.delete(t);
        else this.hidden.add(t);
        this.render();
      };
    }
    if (this.hidden.size) {
      const all = legendEl.createEl("button", { text: "Show all types" });
      all.onclick = () => {
        this.hidden.clear();
        this.render();
      };
    }

    const radial = center !== undefined;
    if (radial) radialLayout(graph);
    else {
      layout(graph, { size: 1000, iterations: graph.nodes.length > 100 ? 150 : 300, ...(this.placed.size ? { from: this.placed } : {}) });
      this.placed = new Map(graph.nodes.map((n) => [n.id, { x: n.x, y: n.y }]));
    }
    const svg = el.createSvg("svg", { cls: radial ? ["mif-graph", "is-radial"] : "mif-graph", attr: { role: "img", "aria-label": `${graph.nodes.length} concepts and ${graph.edges.length} relationships` } });
    this.svg = svg;
    const pad = 80;
    const bound = (pick: (n: GraphNode) => number) => {
      let lo = Infinity;
      let hi = -Infinity;
      for (const n of graph.nodes) {
        lo = Math.min(lo, pick(n));
        hi = Math.max(hi, pick(n));
      }
      return { lo, hi };
    };
    const { lo: x0, hi: x1 } = bound((n) => n.x);
    const { lo: y0, hi: y1 } = bound((n) => n.y);
    const box = { x: x0 - pad, y: y0 - pad, w: x1 - x0 + 2 * pad, h: y1 - y0 + 2 * pad };
    const view = { ...box };
    // Labels, dots, and lines keep a constant on-screen size at any zoom:
    // --mif-graph-scale is graph units per screen pixel.
    const scaleNow = () => {
      const px = svg.clientWidth || svg.getBoundingClientRect?.().width || 0;
      return px > 0 ? Math.max(view.w / px, view.h / (svg.clientHeight || px)) : 1;
    };
    const apply = () => {
      svg.setAttribute("viewBox", `${view.x} ${view.y} ${view.w} ${view.h}`);
      svg.style.setProperty("--mif-graph-scale", String(scaleNow()));
    };
    this.resized = apply;
    apply();

    const defs = svg.createSvg("defs");
    for (let i = 1; i <= SLOTS; i++) {
      const m = defs.createSvg("marker", { attr: { id: `mif-arrow-${i}`, viewBox: "0 0 10 10", refX: "18", refY: "5", markerWidth: "6", markerHeight: "6", orient: "auto-start-reverse" } });
      m.createSvg("path", { attr: { d: "M 0 0 L 10 5 L 0 10 z" }, cls: ["mif-graph-fill", `mif-graph-c${i}`] });
    }
    const pos = new Map(graph.nodes.map((n) => [n.id, n]));
    const near = new Map<string, Set<string>>(graph.nodes.map((n) => [n.id, new Set([n.id])]));
    const lines: Array<{ el: Element; from: string; to: string }> = [];
    for (const e of graph.edges) {
      const a = pos.get(e.from)!;
      const b = pos.get(e.to)!;
      const c = slot.get(e.type)!;
      const line = svg.createSvg("line", { cls: ["mif-graph-edge", `mif-graph-c${c}`, ...(radial && !e.way ? ["is-cross"] : [])], attr: { x1: String(a.x), y1: String(a.y), x2: String(b.x), y2: String(b.y), "marker-end": `url(#mif-arrow-${c})`, ...(e.both ? { "marker-start": `url(#mif-arrow-${c})` } : {}) } });
      line.createSvg("title").textContent = `${a.label} — ${e.type} ${e.both ? "↔" : "→"} ${b.label}`;
      near.get(e.from)!.add(e.to);
      near.get(e.to)!.add(e.from);
      lines.push({ el: line, from: e.from, to: e.to });
    }
    // In a crowd only the centre and the best connected are labelled, until pointed at.
    const ranked = [...graph.nodes].sort((a, b) => near.get(b.id)!.size - near.get(a.id)!.size || (a.id < b.id ? -1 : 1));
    const labelled = radial ? roomForLabels(graph) : new Set(ranked.slice(0, LABELLED).map((n) => n.id));
    const light = (id?: string) => {
      const around = id === undefined ? undefined : near.get(id);
      svg.classList.toggle("is-focused", !!around);
      for (const [other, s] of this.shown) s.el.classList.toggle("is-near", !!around?.has(other));
      for (const l of lines) l.el.classList.toggle("is-near", id !== undefined && (l.from === id || l.to === id));
    };
    for (const n of graph.nodes) {
      const size = radial ? 5 : 5 + Math.min(5, Math.log2(1 + near.get(n.id)!.size));
      const node = svg.createSvg("g", {
        cls: ["mif-graph-node", `mif-graph-${n.conceptType ?? "none"}`, ...(n.id === center ? ["is-center"] : []), ...(labelled.has(n.id) || n.id === center ? ["is-labelled"] : [])],
        attr: { transform: `translate(${n.x} ${n.y})`, tabindex: "0", role: "link", "aria-label": n.label },
      });
      node.createSvg("title").textContent = `${n.label}${n.entityType ? ` (${n.entityType})` : ""} — ${n.degree} relationship${n.degree === 1 ? "" : "s"}\n${n.id}`;
      // A transparent, larger hit target: the dot alone is hard to click.
      node.createSvg("circle", { cls: "mif-graph-hit" });
      node.createSvg("circle", { cls: n.id === center ? ["mif-graph-dot", "is-center"] : ["mif-graph-dot"], attr: { style: `--mif-graph-size: ${size.toFixed(1)}` } });
      // Radial labels read outwards, the right way up on either side.
      const left = n.angle !== undefined && Math.cos(n.angle) < 0;
      const turn = n.angle === undefined ? 0 : (n.angle * 180) / Math.PI + (left ? 180 : 0);
      node.createSvg("text", { cls: left ? ["is-left"] : [], attr: { style: `--mif-graph-turn: ${turn.toFixed(2)}deg` } }).textContent = short(n.label);
      this.shown.set(n.id, { el: node, node: n });
      // A click (not the end of a drag) opens the concept in the main editor;
      // openLinkText picks the main area even though the graph is in a sidebar.
      const open = () => {
        const path = this.host.manager.toVaultPath(root, n.id);
        const f = this.app.vault.getAbstractFileByPath(path);
        this.host.manager.debug("graph-click", { path, found: f instanceof TFile });
        if (f instanceof TFile) void this.app.workspace.openLinkText(f.path, "", false);
      };
      node.addEventListener("pointerdown", (ev) => ev.stopPropagation());
      node.addEventListener("click", (ev) => {
        ev.stopPropagation();
        open();
      });
      node.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") open();
      });
      for (const on of ["pointerenter", "focus"]) node.addEventListener(on, () => light(n.id));
      for (const off of ["pointerleave", "blur"]) node.addEventListener(off, () => light());
    }
    this.mark();

    // Pan with drag, zoom with the wheel towards the pointer, double-click to fit.
    let drag: { x: number; y: number } | undefined;
    svg.addEventListener("pointerdown", (ev) => (drag = { x: ev.clientX, y: ev.clientY }));
    svg.addEventListener("pointerup", () => (drag = undefined));
    svg.addEventListener("pointerleave", () => (drag = undefined));
    svg.addEventListener("pointermove", (ev) => {
      if (!drag) return;
      const scale = scaleNow();
      view.x -= (ev.clientX - drag.x) * scale;
      view.y -= (ev.clientY - drag.y) * scale;
      drag = { x: ev.clientX, y: ev.clientY };
      apply();
    });
    svg.addEventListener("wheel", (ev) => {
      ev.preventDefault();
      const f = ev.deltaY > 0 ? 1.15 : 1 / 1.15;
      const r = svg.getBoundingClientRect();
      const s = scaleNow();
      // The graph is centred in the panel, so the pointer is measured from its middle.
      const px = view.x + view.w / 2 + (ev.clientX - r.left - r.width / 2) * s;
      const py = view.y + view.h / 2 + (ev.clientY - r.top - r.height / 2) * s;
      view.x = px - (px - view.x) * f;
      view.y = py - (py - view.y) * f;
      view.w *= f;
      view.h *= f;
      apply();
    }, { passive: false });
    const fit = () => {
      Object.assign(view, box);
      if (radial) {
        // Every side needs room for a label, which keeps its size on screen: what is left is for the rings.
        const w = svg.clientWidth || 600;
        const h = svg.clientHeight || 600;
        const reach = graph.nodes.reduce((m, n) => Math.max(m, Math.hypot(n.x, n.y)), 1);
        const scale = reach / Math.max(60, Math.min(w, h) / 2 - LABEL_PX);
        Object.assign(view, { x: (-w / 2) * scale, y: (-h / 2) * scale, w: w * scale, h: h * scale });
        apply();
        return;
      }
      apply();
      // Widen the right margin so the longest label is not clipped
      // (labels are ~7 screen px per character at 12px).
      const scale = Number(svg.style.getPropertyValue("--mif-graph-scale")) || 1;
      const longest = graph.nodes.reduce((m, n) => Math.max(m, labelled.has(n.id) ? short(n.label).length : 0), 0);
      const extra = Math.max(0, (longest * 7 + 16) * scale - pad);
      if (extra > 0) {
        view.w += extra;
        view.h *= view.w / (view.w - extra);
        view.y -= (view.h - (view.h * (view.w - extra)) / view.w) / 2;
        apply();
      }
    };
    svg.addEventListener("dblclick", fit);
    // Sizes depend on the rendered width, known only once the panel is laid out.
    window.requestAnimationFrame(fit);

    const { cut } = graph;
    const parts = [`${graph.nodes.length} concepts`, `${graph.edges.length} relationships`];
    el.createEl("p", { cls: "mif-muted", text: `${parts.join(" · ")} · drag to pan, scroll to zoom, double-click to fit, click a concept to open it` });
    if (cut.nodes || cut.edges) {
      el.createEl("p", { cls: "mif-graph-cut mif-muted", text: `Not all is shown: ${[cut.nodes ? "more concepts are in reach" : "", cut.edges ? `${cut.edges} more relationships join these` : ""].filter(Boolean).join(", and ")}. Relationships of the types this bundle uses least come first; hide a type to make room for others.` });
    }
    this.host.manager.debug("graph", { reach: this.reach, root, center: center ?? null, nodes: graph.nodes.length, edges: graph.edges.length, cut, viewBox: svg.getAttribute("viewBox"), svgChildren: svg.childElementCount });
  }

  /** Point out the concepts that match what is looked for. */
  private mark() {
    const q = this.query.trim().toLowerCase();
    this.svg?.classList.toggle("is-searching", q !== "");
    for (const { el, node } of this.shown.values()) el.classList.toggle("is-found", q !== "" && `${node.label} ${node.id} ${node.entityType ?? ""}`.toLowerCase().includes(q));
  }
}
