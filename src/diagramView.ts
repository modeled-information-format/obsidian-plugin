// The expanded diagram view. Obsidian draws a Mermaid diagram to the width
// of the note's column, so a wide one is too small to read. Every drawn
// diagram gets a button that opens a copy of the drawing in a dialog close
// to the size of the window, where it can be zoomed and moved. The dialog
// copies what Obsidian has drawn; it changes no note.

import { Modal, Notice, setIcon, type App, type Plugin } from "obsidian";
import { centred, fit, NUDGE, pan, percent, STEP, zoomAt, type Size, type View } from "./diagramZoom";

const DIAGRAM = ".mermaid";
const HOST = "mif-diagram-host";
const OPEN = "mif-diagram-open";
const LABEL = "Expand diagram";
/** How much one unit of wheel movement scales the drawing. */
const WHEEL = 0.0015;
/** Where Markdown is drawn: the reading view, the editor, and anything rendered from Markdown. */
const DRAWN = ".markdown-reading-view, .markdown-source-view, .markdown-preview-view, .markdown-rendered";

/** A dialog's title from the text under a diagram: a figure caption's first sentence, or "Diagram". */
export function titleOf(caption: string | null | undefined): string {
  const t = (caption ?? "").replace(/\s+/g, " ").trim();
  if (!/^Figure\s+\d/.test(t)) return "Diagram";
  const first = /^(.*?[.!?])(?:\s|$)/.exec(t)?.[1] ?? t;
  return first.replace(/[.!?]$/, "");
}

export class DiagramModal extends Modal {
  private view: View = { k: 1, x: 0, y: 0 };
  /** Whether the reader has zoomed or moved the drawing; until then it is refitted when the dialog changes size. */
  private touched = false;
  private stage!: HTMLElement;
  private scale!: HTMLElement;
  private watcher: ResizeObserver | null = null;

  constructor(
    app: App,
    private drawing: HTMLElement,
    private natural: Size,
    private heading: string,
  ) {
    super(app);
  }

  private size(): Size {
    const r = this.stage.getBoundingClientRect();
    return { w: r.width, h: r.height };
  }

  private show(v: View, touched = true): void {
    this.view = v;
    this.touched = touched;
    this.drawing.style.setProperty("--mif-diagram-x", `${v.x}px`);
    this.drawing.style.setProperty("--mif-diagram-y", `${v.y}px`);
    this.drawing.style.setProperty("--mif-diagram-k", String(v.k));
    this.scale.setText(percent(v));
  }

  private toFit(): void {
    this.show(fit(this.natural, this.size()), false);
  }

  private actual(): void {
    this.show(centred(this.natural, this.size(), 1));
  }

  private step(factor: number): void {
    const s = this.size();
    this.show(zoomAt(this.view, factor, s.w / 2, s.h / 2));
  }

  override onOpen(): void {
    const { contentEl } = this;
    this.setTitle(this.heading);
    this.modalEl.addClass("mif-diagram");
    const bar = contentEl.createDiv({ cls: "mif-diagram-bar" });
    const icon = (label: string, name: string, run: () => void) => {
      const b = bar.createEl("button", { cls: "clickable-icon", attr: { "aria-label": label } });
      setIcon(b, name);
      b.addEventListener("click", run);
    };
    icon("Zoom out", "minus", () => this.step(1 / STEP));
    this.scale = bar.createSpan({ cls: "mif-diagram-scale", attr: { "aria-live": "polite" } });
    icon("Zoom in", "plus", () => this.step(STEP));
    bar.createEl("button", { text: "Fit" }).addEventListener("click", () => this.toFit());
    bar.createEl("button", { text: "Actual size" }).addEventListener("click", () => this.actual());
    this.stage = contentEl.createDiv({ cls: "mif-diagram-stage", attr: { tabindex: "0", "aria-label": this.heading } });
    this.stage.append(this.drawing);
    contentEl.createEl("p", {
      cls: "mif-diagram-keys",
      text: "Scroll to zoom, drag to move, + and − to zoom, 0 to fit, 1 for actual size, escape to close.",
    });
    this.listen();
    this.toFit();
    // The dialog may not have its size yet when it opens, and it changes size with the window.
    if (typeof ResizeObserver !== "undefined") {
      this.watcher = new ResizeObserver(() => {
        if (!this.touched) this.toFit();
      });
      this.watcher.observe(this.stage);
    }
    this.stage.focus();
  }

  private listen(): void {
    const stage = this.stage;
    stage.addEventListener(
      "wheel",
      (e: WheelEvent) => {
        e.preventDefault();
        const r = stage.getBoundingClientRect();
        this.show(zoomAt(this.view, Math.exp(-e.deltaY * WHEEL), e.clientX - r.left, e.clientY - r.top));
      },
      { passive: false },
    );
    let from: { x: number; y: number } | null = null;
    stage.addEventListener("pointerdown", (e: PointerEvent) => {
      if (e.button !== 0) return;
      from = { x: e.clientX, y: e.clientY };
      stage.setPointerCapture?.(e.pointerId);
      stage.addClass("is-dragging");
    });
    stage.addEventListener("pointermove", (e: PointerEvent) => {
      if (!from) return;
      this.show(pan(this.view, e.clientX - from.x, e.clientY - from.y));
      from = { x: e.clientX, y: e.clientY };
    });
    const drop = () => {
      from = null;
      stage.removeClass("is-dragging");
    };
    stage.addEventListener("pointerup", drop);
    stage.addEventListener("pointercancel", drop);
    this.modalEl.addEventListener("keydown", (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const move: Record<string, [number, number]> = {
        ArrowLeft: [NUDGE, 0],
        ArrowRight: [-NUDGE, 0],
        ArrowUp: [0, NUDGE],
        ArrowDown: [0, -NUDGE],
      };
      const by = move[e.key];
      if (e.key === "+" || e.key === "=") this.step(STEP);
      else if (e.key === "-" || e.key === "_") this.step(1 / STEP);
      else if (e.key === "0") this.toFit();
      else if (e.key === "1") this.actual();
      else if (by) this.show(pan(this.view, by[0], by[1]));
      else return;
      e.preventDefault();
    });
  }

  override onClose(): void {
    this.watcher?.disconnect();
    this.contentEl.empty();
  }
}

/** Another plugin's button for the same purpose on this diagram, when there is one. */
function othersButton(host: HTMLElement): Element | null {
  for (const b of Array.from(host.querySelectorAll(`button[aria-label="${LABEL}"]`))) {
    if (!b.classList.contains(OPEN)) return b;
  }
  return null;
}

/** Give the element that holds a diagram its Expand button, once. A diagram
 * another plugin already gave such a button keeps that one alone. Returns
 * whether a button was added. */
export function attach(host: HTMLElement, open: (host: HTMLElement) => void): boolean {
  const mine = host.querySelector(`.${OPEN}`);
  if (othersButton(host)) {
    mine?.remove();
    return false;
  }
  if (mine) return false;
  host.addClass(HOST);
  const b = host.createEl("button", { cls: [OPEN, "clickable-icon"], attr: { "aria-label": LABEL, type: "button" } });
  setIcon(b, "maximize-2");
  // In the editor a press on a drawn block turns it back into its source; the button must not.
  b.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
  });
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    open(host);
  });
  return true;
}

/** The size the drawing was made at: its view box, or what it measures when it has none. */
function naturalSize(svg: SVGSVGElement): Size {
  const box = svg.viewBox?.baseVal;
  if (box && box.width > 0 && box.height > 0) return { w: box.width, h: box.height };
  const r = svg.getBoundingClientRect();
  return { w: r.width, h: r.height };
}

/** The text under a diagram: the next block with words in it, when it is a
 * figure caption. The editor puts a blank line's own element between the
 * two, and wraps the diagram more deeply than the reading view. */
function captionUnder(host: HTMLElement): string | null {
  for (let at: HTMLElement | null = host, i = 0; at && i < 3; at = at.parentElement, i++) {
    let next = at.nextElementSibling;
    for (let j = 0; next && j < 3 && !next.textContent?.trim(); j++) next = next.nextElementSibling;
    const text = next?.textContent?.trim();
    if (text && /^Figure\s+\d/.test(text)) return text;
  }
  return null;
}

/** Open the expanded view on the diagram a host holds. */
export function expand(app: App, host: HTMLElement): void {
  const svg = host.querySelector<SVGSVGElement>(`${DIAGRAM} svg`);
  if (!svg) {
    new Notice("This diagram has not been drawn yet.");
    return;
  }
  const natural = naturalSize(svg);
  const copy = svg.cloneNode(true) as SVGSVGElement;
  // Mermaid caps the drawing's width in its style attribute. The copy takes
  // its size from the element around it; its colours are in its own style
  // sheet, which stays.
  copy.style.removeProperty("max-width");
  copy.style.removeProperty("transform");
  copy.removeAttribute("width");
  copy.removeAttribute("height");
  // Obsidian colours a diagram through rules that begin at the diagram's own element, so the copy sits in one.
  const drawing = createDiv({ cls: ["mermaid", "mif-diagram-drawing"] });
  drawing.style.setProperty("--mif-diagram-w", `${natural.w}px`);
  drawing.style.setProperty("--mif-diagram-h", `${natural.h}px`);
  drawing.append(copy);
  new DiagramModal(app, drawing, natural, titleOf(captionUnder(host))).open();
}

/** Give every diagram drawn under `root` its button; returns how many it added. */
export function scan(root: ParentNode, open: (host: HTMLElement) => void): number {
  let added = 0;
  for (const m of Array.from(root.querySelectorAll<HTMLElement>(DIAGRAM))) {
    const host = m.parentElement;
    // The copy inside the dialog is a diagram too; it gets no button.
    if (!host || m.classList.contains("mif-diagram-drawing") || !m.closest(DRAWN)) continue;
    if (attach(host, open)) added++;
  }
  return added;
}

/** Put the Expand button on every diagram, in every window. Obsidian draws a
 * diagram some time after it draws the note, and draws it afresh as the
 * editor scrolls, so each document is watched and scanned once per frame in
 * which it changed. A double-click opens the view too, outside the editor,
 * where a click already means "edit this block". */
export function watchDiagrams(plugin: Plugin): void {
  const open = (host: HTMLElement) => expand(plugin.app, host);
  const watched = new Map<Document, MutationObserver>();
  const watch = (doc: Document) => {
    if (watched.has(doc) || !doc.body) return;
    const win = doc.defaultView ?? window;
    let queued = false;
    const later = () => {
      if (queued) return;
      queued = true;
      win.requestAnimationFrame(() => {
        queued = false;
        scan(doc, open);
      });
    };
    const watcher = new MutationObserver(later);
    watcher.observe(doc.body, { childList: true, subtree: true });
    watched.set(doc, watcher);
    later();
    plugin.registerDomEvent(doc, "dblclick", (e) => {
      const t = e.target as Element | null;
      const m = t?.closest?.<HTMLElement>(DIAGRAM);
      if (!m?.parentElement || !m.closest(DRAWN) || m.closest(".cm-editor") || m.closest(".mif-diagram")) return;
      e.preventDefault();
      open(m.parentElement);
    });
  };
  watch(document);
  plugin.registerEvent(plugin.app.workspace.on("window-open", (_win, win) => watch(win.document)));
  plugin.registerEvent(
    plugin.app.workspace.on("window-close", (_win, win) => {
      watched.get(win.document)?.disconnect();
      watched.delete(win.document);
    }),
  );
  // Pop-out windows that were open before the plugin loaded.
  plugin.app.workspace.onLayoutReady(() => plugin.app.workspace.iterateAllLeaves((leaf) => watch(leaf.view.containerEl.ownerDocument)));
  plugin.register(() => {
    for (const [doc, watcher] of watched) {
      watcher.disconnect();
      doc.querySelectorAll(`.${OPEN}`).forEach((b) => b.remove());
      doc.querySelectorAll(`.${HOST}`).forEach((h) => h.classList.remove(HOST));
    }
    watched.clear();
  });
}
