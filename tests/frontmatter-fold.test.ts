// Folding concepts' frontmatter in Reading view. The stand-in view has the
// shape of Obsidian 1.15's MarkdownView and its Properties editor.

import { describe, expect, it } from "vitest";

import { FrontmatterFold, keepNativeFold, SETTLE_MS, withNativeFold, type FoldInfo, type FoldMode, type FoldView } from "../src/frontmatterFold";
import { DEFAULT_SETTINGS, loadSettings } from "../src/settings";

/** `mode` is "preview" (Reading view), "live" (Live Preview) or "source" (Source mode). */
function view(path: string | null, mode = "preview", collapsed = false) {
  const saves: boolean[] = [];
  const v = {
    file: path ? { path } : null,
    mode,
    getMode: () => (v.mode === "preview" ? "preview" : "source"),
    getState: () => ({ source: v.mode === "source" }),
    metadataEditor: {
      collapsed,
      setCollapse(c: boolean, save = true) {
        this.collapsed = c;
        saves.push(save);
      },
    },
    saves,
  };
  return v;
}

function setup(views: FoldView[], over: { mode?: FoldMode; kept?: string[]; concepts?: string[] } = {}) {
  const state = { mode: over.mode ?? ("reading" as FoldMode), kept: over.kept ?? [], concepts: over.concepts ?? ["a.md", "b.md"], current: views[0] as FoldView | undefined };
  const fold = new FrontmatterFold({ views: () => views, current: () => state.current, isConcept: (p) => state.concepts.includes(p), mode: () => state.mode, keptOpen: (p) => state.kept.includes(p) });
  return { fold, state };
}

const LATER = SETTLE_MS + 1;

describe("frontmatter fold", () => {
  it("folds a concept in Reading view, without saving the fold", () => {
    const v = view("a.md");
    setup([v]).fold.sync(0);
    expect(v.metadataEditor.collapsed).toBe(true);
    expect(v.saves).toEqual([false]);
  });

  it("leaves editing views, other notes, and views with no Properties editor alone", () => {
    const editing = view("a.md", "live");
    const plain = view("notes/plain.md");
    const bare = { file: { path: "a.md" }, getMode: () => "preview" } as FoldView;
    const empty = view(null);
    setup([editing, plain, bare, empty]).fold.sync(0);
    expect(editing.saves).toEqual([]);
    expect(plain.saves).toEqual([]);
    expect(empty.saves).toEqual([]);
  });

  it("does nothing when the setting is off, so Obsidian's own fold stands", () => {
    const open = view("a.md");
    const folded = view("b.md", "preview", true);
    setup([open, folded], { mode: "off" }).fold.sync(0);
    expect(open.metadataEditor.collapsed).toBe(false);
    expect(folded.metadataEditor.collapsed).toBe(true);
    expect([...open.saves, ...folded.saves]).toEqual([]);
  });

  it("keeps what the user opened for as long as the tab shows the note", () => {
    const v = view("a.md");
    const { fold } = setup([v]);
    fold.sync(0);
    v.metadataEditor.setCollapse(false); // a click on the heading
    fold.sync(LATER);
    expect(v.metadataEditor.collapsed).toBe(false);
    v.mode = "live";
    fold.sync(LATER + 1);
    v.mode = "preview";
    fold.sync(LATER + 2);
    expect(v.metadataEditor.collapsed).toBe(false);
    v.file = { path: "b.md" }; // the tab moves to another concept
    fold.sync(LATER + 3);
    expect(v.metadataEditor.collapsed).toBe(true);
    v.file = { path: "a.md" }; // and back: the peek is gone
    fold.sync(LATER + 4);
    expect(v.metadataEditor.collapsed).toBe(true);
  });

  it("takes a click on the heading as the user's even just after the note opened", () => {
    const v = view("a.md");
    const { fold } = setup([v]);
    fold.sync(0);
    v.metadataEditor.setCollapse(false); // a click, noted as it happens
    fold.sync(1, true);
    v.mode = "live";
    fold.sync(2);
    v.mode = "preview";
    fold.sync(3);
    expect(v.metadataEditor.collapsed).toBe(false);
  });

  it("folds again when Obsidian applies a loading note's saved fold just after", () => {
    const v = view("a.md");
    const { fold } = setup([v]);
    fold.sync(0);
    v.metadataEditor.setCollapse(false, false); // Obsidian, loading the note
    fold.sync(SETTLE_MS / 2);
    expect(v.metadataEditor.collapsed).toBe(true);
  });

  it("gives Live Preview back the fold it had", () => {
    for (const native of [false, true]) {
      const v = view("a.md", "live", native);
      const { fold } = setup([v]);
      fold.sync(0);
      v.mode = "preview";
      fold.sync(1);
      expect(v.metadataEditor.collapsed).toBe(true);
      v.mode = "live";
      fold.sync(2);
      expect(v.metadataEditor.collapsed).toBe(native);
    }
  });

  it("never folds a note that is kept open, and folds it once it is not", () => {
    const v = view("a.md");
    const { fold, state } = setup([v], { kept: ["a.md"] });
    fold.sync(0);
    expect(v.metadataEditor.collapsed).toBe(false);
    state.kept = [];
    fold.reset("a.md");
    fold.sync(1);
    expect(v.metadataEditor.collapsed).toBe(true);
    state.kept = ["a.md"];
    fold.reset("a.md");
    fold.sync(2);
    expect(v.metadataEditor.collapsed).toBe(false);
  });

  it("toggles one note from the command, in Reading view only", () => {
    const v = view("a.md");
    const editing = view("b.md", "live");
    const { fold } = setup([v, editing]);
    fold.sync(0);
    expect(fold.toggle(v)).toBe(false);
    fold.sync(LATER);
    expect(v.metadataEditor.collapsed).toBe(false);
    expect(fold.toggle(v)).toBe(true);
    expect(fold.toggle(editing)).toBeUndefined();
    expect(v.saves.every((s) => s === false)).toBe(true);
  });

  it("gives every note back Obsidian's fold when the setting is turned off, and forgets peeks when it is turned on", () => {
    const a = view("a.md");
    const b = view("b.md", "preview", true);
    const { fold, state } = setup([a, b]);
    fold.sync(0);
    fold.toggle(a);
    state.mode = "off";
    fold.reset();
    fold.sync(LATER);
    expect(a.metadataEditor.collapsed).toBe(false);
    expect(b.metadataEditor.collapsed).toBe(true);
    state.mode = "reading";
    fold.reset();
    fold.sync(LATER + 1);
    expect(a.metadataEditor.collapsed).toBe(true);
  });

  it("folds a note once it becomes a concept", () => {
    const v = view("new.md");
    const { fold, state } = setup([v]);
    fold.sync(0);
    expect(v.metadataEditor.collapsed).toBe(false);
    state.concepts.push("new.md");
    fold.sync(1);
    expect(v.metadataEditor.collapsed).toBe(true);
  });
});

describe("frontmatter always folded", () => {
  it("folds in Live Preview as well as Reading view, and never in Source mode", () => {
    const reading = view("a.md");
    const live = view("b.md", "live");
    const source = view("a.md", "source");
    const plain = view("notes/plain.md", "live");
    setup([reading, live, source, plain], { mode: "always" }).fold.sync(0);
    expect(reading.metadataEditor.collapsed).toBe(true);
    expect(live.metadataEditor.collapsed).toBe(true);
    expect(source.saves).toEqual([]);
    expect(plain.saves).toEqual([]);
    expect([...reading.saves, ...live.saves]).toEqual([false, false]);
  });

  it("lets a click open it, and keeps it open while the user stays", () => {
    const v = view("a.md", "live");
    const { fold } = setup([v], { mode: "always" });
    fold.sync(0);
    v.metadataEditor.setCollapse(false);
    fold.sync(1, true);
    fold.sync(LATER); // typing, saving: nothing about where the user is has changed
    fold.sync(LATER + 1);
    expect(v.metadataEditor.collapsed).toBe(false);
  });

  it("folds it again when the view changes mode", () => {
    const v = view("a.md", "live");
    const { fold } = setup([v], { mode: "always" });
    fold.sync(0);
    v.metadataEditor.setCollapse(false);
    fold.sync(1, true);
    v.mode = "preview";
    fold.sync(LATER);
    expect(v.metadataEditor.collapsed).toBe(true);
    v.metadataEditor.setCollapse(false);
    fold.sync(LATER * 2, true);
    v.mode = "live";
    fold.sync(LATER * 3);
    expect(v.metadataEditor.collapsed).toBe(true);
  });

  it("folds it again when the user comes back to the tab", () => {
    const a = view("a.md", "live");
    const b = view("b.md", "live");
    const { fold, state } = setup([a, b], { mode: "always" });
    fold.sync(0);
    a.metadataEditor.setCollapse(false);
    fold.sync(1, true);
    state.current = b;
    fold.sync(LATER);
    expect(a.metadataEditor.collapsed).toBe(false); // still open beside the tab now in use
    state.current = a;
    fold.sync(LATER + 1);
    expect(a.metadataEditor.collapsed).toBe(true);
  });

  it("gives Live Preview back Obsidian's fold when the setting goes back to Reading view", () => {
    const v = view("a.md", "live");
    const { fold, state } = setup([v], { mode: "always" });
    fold.sync(0);
    expect(v.metadataEditor.collapsed).toBe(true);
    state.mode = "reading";
    fold.reset();
    fold.sync(1);
    expect(v.metadataEditor.collapsed).toBe(false);
  });

  it("still leaves a kept-open note open", () => {
    const v = view("a.md", "live");
    setup([v], { mode: "always", kept: ["a.md"] }).fold.sync(0);
    expect(v.metadataEditor.collapsed).toBe(false);
  });

  it("keeps a peek made in a pane that only then becomes the current one", () => {
    const a = view("a.md", "live");
    const b = view("b.md", "live");
    const { fold, state } = setup([a, b], { mode: "always" });
    fold.sync(0);
    b.metadataEditor.setCollapse(false); // a click in the other pane
    fold.sync(LATER, true);
    state.current = b; // the click made it the active pane
    fold.sync(LATER + 1);
    expect(b.metadataEditor.collapsed).toBe(false);
  });
});

describe("the note's own saved fold", () => {
  const info = (...from: number[]): FoldInfo => ({ folds: from.map((f) => ({ from: f, to: f + 2 })), lines: 40 });

  it("is saved as Obsidian had it, not as the plugin holds it", () => {
    expect(withNativeFold(info(0, 12), false)).toEqual(info(12));
    expect(withNativeFold(info(12), true)?.folds.map((f) => f.from)).toEqual([0, 12]);
    const same = info(0, 12);
    expect(withNativeFold(same, true)).toBe(same);
    expect(withNativeFold(null, true)).toBeNull();
  });

  it("names the native fold only for a note it is holding", () => {
    const v = view("a.md");
    const editing = view("b.md", "live", true);
    const { fold } = setup([v, editing]);
    fold.sync(0);
    expect(fold.nativeFor("a.md")).toBe(false);
    expect(fold.nativeFor("b.md")).toBeUndefined();
    v.mode = "live";
    fold.sync(1);
    expect(fold.nativeFor("a.md")).toBeUndefined();
  });

  it("wraps the fold store's save and puts it back", () => {
    const saved: Array<[string, FoldInfo | null]> = [];
    const savePath = function (path: string, i: FoldInfo | null) {
      saved.push([path, i]);
    };
    const app = { foldManager: { savePath } };
    const undo = keepNativeFold(app, (p) => (p === "a.md" ? false : undefined));
    app.foldManager.savePath("a.md", info(0, 12));
    app.foldManager.savePath("b.md", info(0, 12));
    expect(saved.map(([, i]) => i!.folds.map((f) => f.from))).toEqual([[12], [0, 12]]);
    undo!();
    expect(app.foldManager.savePath).toBe(savePath);
  });

  it("leaves a fold store of another shape alone", () => {
    expect(keepNativeFold({}, () => true)).toBeUndefined();
    expect(keepNativeFold({ foldManager: { savePath: (a: unknown) => a } }, () => true)).toBeUndefined();
  });
});

describe("fold settings", () => {
  it("folds in a new install and not in a vault that already had settings", () => {
    expect(DEFAULT_SETTINGS.foldFrontmatter).toBe("reading");
    expect(loadSettings(null).foldFrontmatter).toBe("reading");
    expect(loadSettings(undefined).foldFrontmatter).toBe("reading");
    expect(loadSettings({ mode: "sync" }).foldFrontmatter).toBe("off");
    expect(loadSettings({}).foldFrontmatter).toBe("off");
    expect(loadSettings({ foldFrontmatter: "always" }).foldFrontmatter).toBe("always");
    expect(loadSettings({ foldFrontmatter: "sometimes" }).foldFrontmatter).toBe("off");
  });

  it("reads the on or off an earlier build saved", () => {
    expect(loadSettings({ foldFrontmatter: true }).foldFrontmatter).toBe("reading");
    expect(loadSettings({ foldFrontmatter: false }).foldFrontmatter).toBe("off");
  });

  it("keeps only real paths in the kept-open list", () => {
    expect(loadSettings({ frontmatterKeptOpen: ["a.md", "a.md", 3] }).frontmatterKeptOpen).toEqual(["a.md"]);
    expect(loadSettings({ frontmatterKeptOpen: "a.md" }).frontmatterKeptOpen).toEqual([]);
  });
});
