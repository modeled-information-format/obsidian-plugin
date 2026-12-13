// The expanded diagram view as it draws (src/diagramView.ts): the button a
// diagram gets, which diagrams get one, and what the dialog's buttons and
// keys do.

import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("obsidian", () => import("./support/obsidian-stub"));

import { attach, DiagramModal, expand, scan, titleOf } from "../src/diagramView";
import { PAD, STEP } from "../src/diagramZoom";
import { installDom } from "./support/dom";
import { notices } from "./support/obsidian-stub";

type Win = ReturnType<typeof installDom>;
let win: Win;

beforeEach(() => {
  win = installDom();
  notices.length = 0;
  // happy-dom lays nothing out: the dialog's stage is given a size here.
  (win.HTMLElement.prototype as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = function (this: HTMLElement) {
    const staged = this.classList.contains("mif-diagram-stage");
    return { left: 0, top: 0, width: staged ? 1000 : 0, height: staged ? 600 : 0 };
  };
});

/** A page with one drawn diagram, inside `wrapper` (a class) when given. */
function page(wrapper = "markdown-rendered", after = ""): HTMLElement {
  const body = document.body as unknown as HTMLElement;
  body.innerHTML =
    `<div class="${wrapper}"><div class="block"><div class="mermaid">` +
    `<svg width="100%" style="max-width: 2000px; background: red" viewBox="0 0 2000 400"><g></g></svg></div></div>${after}</div>`;
  return body.querySelector(".block")!;
}

describe("a dialog's title", () => {
  it("is the first sentence of a figure caption", () => {
    expect(titleOf("Figure 1.1 - The spectrum of systems. Moving right, the model sees more.")).toBe("Figure 1.1 - The spectrum of systems");
    expect(titleOf("  Figure 2 - One\n line ")).toBe("Figure 2 - One line");
  });
  it("is plain when the text under the diagram is not a caption", () => {
    expect(titleOf("Systems differ mostly in two things.")).toBe("Diagram");
    expect(titleOf(null)).toBe("Diagram");
  });
});

describe("the Expand button", () => {
  it("is added once, however often the diagram is seen", () => {
    const host = page();
    const opened: HTMLElement[] = [];
    const open = (h: HTMLElement) => void opened.push(h);
    expect(attach(host, open)).toBe(true);
    expect(attach(host, open)).toBe(false);
    const found = host.querySelectorAll("button.mif-diagram-open");
    expect(found).toHaveLength(1);
    expect(found[0]!.getAttribute("aria-label")).toBe("Expand diagram");
    expect(host.classList.contains("mif-diagram-host")).toBe(true);
    (found[0] as HTMLElement).click();
    expect(opened).toEqual([host]);
  });

  it("does not let a press reach the editor under it", () => {
    const host = page();
    attach(host, () => {});
    const press = new win.MouseEvent("mousedown", { bubbles: true, cancelable: true });
    host.querySelector("button.mif-diagram-open")!.dispatchEvent(press as unknown as Event);
    expect(press.defaultPrevented).toBe(true);
  });

  it("goes on diagrams drawn from Markdown and nowhere else", () => {
    for (const drawn of ["markdown-reading-view", "markdown-source-view", "markdown-preview-view", "markdown-rendered"]) {
      page(drawn);
      expect(scan(document as unknown as ParentNode, () => {})).toBe(1);
      expect(scan(document as unknown as ParentNode, () => {})).toBe(0);
    }
    page("somewhere-else");
    expect(scan(document as unknown as ParentNode, () => {})).toBe(0);
    expect(document.querySelector(".mif-diagram-open")).toBeNull();
  });

  it("leaves a diagram to another plugin's button, whichever came first", () => {
    const host = page();
    const theirs = () => host.createEl("button", { cls: "other-open", attr: { "aria-label": "Expand diagram" } });
    theirs();
    expect(scan(document as unknown as ParentNode, () => {})).toBe(0);
    expect(host.querySelector(".mif-diagram-open")).toBeNull();

    const second = page();
    expect(scan(document as unknown as ParentNode, () => {})).toBe(1);
    second.createEl("button", { cls: "other-open", attr: { "aria-label": "Expand diagram" } });
    expect(scan(document as unknown as ParentNode, () => {})).toBe(0);
    expect(second.querySelector(".mif-diagram-open")).toBeNull();
    expect(second.querySelectorAll("button")).toHaveLength(1);
  });
});

describe("expanding a diagram", () => {
  it("opens a copy that is free of the note's width, under the caption as its title", () => {
    const opened: DiagramModal[] = [];
    const open = vi.spyOn(DiagramModal.prototype, "open").mockImplementation(function (this: DiagramModal) {
      opened.push(this);
    });
    const host = page("markdown-rendered", "<p></p><p>Figure 3 - How a request is routed. The rest.</p>");
    expand({} as never, host);
    open.mockRestore();
    expect(opened).toHaveLength(1);
    const { drawing, heading } = opened[0] as unknown as { drawing: HTMLElement; heading: string };
    expect(heading).toBe("Figure 3 - How a request is routed");
    expect(drawing.classList.contains("mermaid")).toBe(true);
    const copy = drawing.querySelector("svg")!;
    expect(copy).not.toBe(host.querySelector("svg"));
    expect(copy.getAttribute("width")).toBeNull();
    expect(copy.getAttribute("style")).not.toContain("max-width");
    expect(copy.getAttribute("style")).toContain("background");
    // The note's own drawing is untouched.
    expect(host.querySelector("svg")!.getAttribute("style")).toContain("max-width");
    expect(host.querySelector("svg")!.getAttribute("width")).toBe("100%");
  });

  it("says so when the diagram has not been drawn", () => {
    const host = page();
    host.querySelector("svg")!.remove();
    expand({} as never, host);
    expect(notices).toEqual(["This diagram has not been drawn yet."]);
  });
});

describe("the diagram dialog", () => {
  const natural = { w: 2000, h: 400 };
  const fitted = (1000 - 2 * PAD) / natural.w;
  const pct = (k: number) => `${Math.round(k * 100)}%`;

  function open() {
    const drawing = document.createElement("div") as unknown as HTMLElement;
    const m = new DiagramModal({} as never, drawing, natural, "Figure 1.1 - The spectrum of systems");
    const title = vi.spyOn(m, "setTitle");
    m.onOpen();
    const root = m as unknown as { modalEl: HTMLElement; contentEl: HTMLElement };
    const stage = root.contentEl.querySelector<HTMLElement>(".mif-diagram-stage")!;
    const scale = () => root.contentEl.querySelector(".mif-diagram-scale")!.textContent;
    const at = () => ["x", "y", "k"].map((p) => drawing.style.getPropertyValue(`--mif-diagram-${p}`));
    const button = (name: string) =>
      Array.from(root.contentEl.querySelectorAll<HTMLElement>("button")).find((b) => b.getAttribute("aria-label") === name || b.textContent === name)!;
    const press = (key: string, ctrlKey = false) => {
      const e = new win.KeyboardEvent("keydown", { key, ctrlKey, bubbles: true, cancelable: true });
      stage.dispatchEvent(e as unknown as Event);
      return e.defaultPrevented;
    };
    root.modalEl.append(root.contentEl);
    return { m, root, drawing, stage, scale, at, button, press, title };
  }

  it("opens with the drawing fitted to the stage, under its title", () => {
    const { root, drawing, stage, scale, at, title } = open();
    expect(title).toHaveBeenCalledWith("Figure 1.1 - The spectrum of systems");
    expect(root.modalEl.classList.contains("mif-diagram")).toBe(true);
    expect(drawing.parentElement).toBe(stage);
    expect(scale()).toBe(pct(fitted));
    expect(at()).toEqual([`${PAD}px`, `${(600 - natural.h * fitted) / 2}px`, String(fitted)]);
  });

  it("zooms with its buttons and returns with Fit and Actual size", () => {
    const { scale, at, button } = open();
    button("Zoom in").click();
    expect(scale()).toBe(pct(fitted * STEP));
    button("Zoom out").click();
    button("Zoom out").click();
    expect(scale()).toBe(pct(fitted / STEP));
    button("Actual size").click();
    expect(scale()).toBe("100%");
    expect(at()).toEqual(["-500px", "100px", "1"]);
    button("Fit").click();
    expect(scale()).toBe(pct(fitted));
  });

  it("zooms, fits and moves with the keyboard, and leaves other keys alone", () => {
    const { scale, at, press } = open();
    // Keys are heard on the dialog, which the stage sits in.
    expect(press("+")).toBe(true);
    expect(scale()).toBe(pct(fitted * STEP));
    expect(press("-")).toBe(true);
    expect(press("1")).toBe(true);
    expect(scale()).toBe("100%");
    expect(press("ArrowRight")).toBe(true);
    expect(at()).toEqual(["-560px", "100px", "1"]);
    expect(press("0")).toBe(true);
    expect(scale()).toBe(pct(fitted));
    expect(press("a")).toBe(false);
    expect(press("0", true)).toBe(false);
  });

  it("empties itself when it closes", () => {
    const { m, root } = open();
    m.onClose();
    expect(root.contentEl.children).toHaveLength(0);
  });
});
