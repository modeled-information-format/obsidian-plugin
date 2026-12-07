// Folds the Properties block of MIF concepts with Obsidian's own fold: the
// one-line "Properties" heading, which a click opens. "reading" folds it
// in Reading view and leaves the editing views as Obsidian has them, with
// what the user opens staying open while the tab shows the note. "always"
// folds it in Live Preview too, and folds it again whenever the view
// changes mode or the user comes back to the tab. Source mode shows the
// frontmatter as text and is never touched, nor is a note that is not a
// concept. Nothing is written to a note.
//
// Obsidian keeps each note's folds, the Properties block among them, and
// saves them whenever any fold in the note changes. `keepNativeFold` keeps
// this fold out of what it saves, so a note has its own fold again once
// this lets go of it.
//
// A view's Properties editor (`metadataEditor`) and the fold store are not
// part of Obsidian's public API. A view or store without the expected shape
// is left alone.

/** Where concepts open with their Properties block folded. */
export type FoldMode = "off" | "reading" | "always";
export const FOLD_MODES: readonly FoldMode[] = ["off", "reading", "always"];

/** The part of Obsidian's Properties editor this uses. `save` false keeps the fold out of the note's saved folds. */
export interface FoldEditor {
  collapsed: boolean;
  setCollapse(collapsed: boolean, save?: boolean): void;
}

export interface FoldView {
  file: { path: string } | null;
  /** "preview" is Reading view; "source" is either editing view. */
  getMode(): string;
  /** `source` true is Source mode, false is Live Preview. */
  getState?(): { source?: unknown };
  metadataEditor?: FoldEditor;
}

export interface FoldHost {
  /** Every open markdown view. */
  views(): FoldView[];
  /** The note view the user is in or was last in, whatever side panel has the focus. */
  current(): unknown;
  isConcept(path: string): boolean;
  /** The vault-wide setting. */
  mode(): FoldMode;
  /** The note is kept open whatever the setting says. */
  keptOpen(path: string): boolean;
  /** The developer log. */
  debug?(event: string, detail: Record<string, unknown>): void;
}

/** The two ways a view shows the Properties block. */
type Showing = "reading" | "live";

interface State {
  path: string;
  /** How the view was showing this concept at the last sync, where this has a say. */
  showing?: Showing;
  /** The view was the user's current note at the last sync. */
  current: boolean;
  /** Obsidian's own fold when the view was last entered, put back on leaving. */
  native: boolean;
  /** What this last set the fold to. */
  set: boolean;
  /** The user's choice for this tab. */
  peek?: boolean;
  /** Obsidian applies a note's saved folds as it loads; until this time a difference is that, not the user. */
  settleUntil: number;
}

/** How long after a view is entered Obsidian may still be applying saved folds. */
export const SETTLE_MS = 400;

const editorOf = (view: FoldView): FoldEditor | undefined => {
  const me = view.metadataEditor;
  return me && typeof me.setCollapse === "function" && typeof me.collapsed === "boolean" ? me : undefined;
};

export class FrontmatterFold {
  private readonly seen = new WeakMap<FoldView, State>();

  constructor(private readonly host: FoldHost) {}

  /** How the view shows a concept's Properties block, where the setting gives this a say: Reading view, and Live Preview under "always". */
  private showing(view: FoldView): Showing | undefined {
    if (!editorOf(view) || !view.file || !this.host.isConcept(view.file.path)) return undefined;
    if (view.getMode() === "preview") return "reading";
    if (this.host.mode() === "always" && view.getMode() === "source" && view.getState?.().source === false) return "live";
    return undefined;
  }

  /** A concept shown where the fold applies. */
  applies(view: FoldView | null | undefined): view is FoldView {
    return !!view && !!this.showing(view);
  }

  /**
   * Bring every open view in line. Cheap, and safe to call on any workspace event.
   * `byUser` says the user has just clicked a Properties heading, so a changed fold is theirs.
   */
  sync(now = Date.now(), byUser = false): void {
    const mode = this.host.mode();
    const current = this.host.current();
    for (const view of this.host.views()) {
      const me = editorOf(view);
      if (!me) continue;
      let st = this.seen.get(view);
      if (st && st.path !== view.file?.path) {
        // The tab shows another note now; Obsidian has already given it that note's own fold.
        this.seen.delete(view);
        st = undefined;
      }
      const showing = this.showing(view);
      if (!showing) {
        if (st?.showing) {
          st.showing = undefined;
          me.setCollapse(st.native, false);
        }
        continue;
      }
      const fold = mode !== "off" && !this.host.keptOpen(view.file!.path);
      if (!st) {
        if (!fold) continue;
        st = { path: view.file!.path, current: false, native: me.collapsed, set: me.collapsed, settleUntil: 0 };
        this.seen.set(view, st);
      }
      const isCurrent = current === view;
      let clicked = false;
      if (st.showing !== showing) {
        // Entered, or moved between Reading view and Live Preview: Obsidian has just applied the note's own fold.
        st.showing = showing;
        st.native = me.collapsed;
        st.settleUntil = now + SETTLE_MS;
        if (mode === "always") st.peek = undefined;
        this.host.debug?.("fold-enter", { path: st.path, showing, native: st.native, fold, peek: st.peek });
      } else if (mode === "always" && isCurrent && !st.current && !byUser) {
        // Back in the tab: folded again.
        st.peek = undefined;
      } else if (me.collapsed !== st.set) {
        if (!byUser && now < st.settleUntil) {
          // Obsidian's saved fold for the note arrived after this one; keep what was set.
          st.native = me.collapsed;
        } else {
          // The user opened or closed it.
          st.peek = me.collapsed;
          clicked = byUser;
          this.host.debug?.("fold-peek", { path: st.path, collapsed: st.peek });
        }
      }
      // A click on the heading is the user being there, whether or not the pane has become the active one yet.
      st.current = isCurrent || clicked;
      const want = st.peek ?? (fold ? true : st.native);
      st.set = want;
      if (me.collapsed !== want) me.setCollapse(want, false);
    }
  }

  /** Open or close the Properties block of one view, as a click on its heading does. */
  toggle(view: FoldView): boolean | undefined {
    const me = editorOf(view);
    const showing = this.showing(view);
    if (!me || !showing) return undefined;
    let st = this.seen.get(view);
    if (!st || st.path !== view.file!.path) {
      st = { path: view.file!.path, current: false, native: me.collapsed, set: me.collapsed, settleUntil: 0 };
      this.seen.set(view, st);
    }
    st.showing = showing;
    st.current = this.host.current() === view;
    st.peek = !me.collapsed;
    st.set = st.peek;
    me.setCollapse(st.peek, false);
    return st.peek;
  }

  /** Obsidian's own fold for a note this is holding folded or open, for the fold store to save in place of what the view shows. */
  nativeFor(path: string): boolean | undefined {
    for (const view of this.host.views()) {
      const st = this.seen.get(view);
      if (st?.showing && st.path === path && view.file?.path === path) return st.native;
    }
    return undefined;
  }

  /** Forget what the user opened and closed (in one note, or everywhere) and give back Obsidian's own fold; `sync` then applies the settings afresh. */
  reset(path?: string): void {
    for (const view of this.host.views()) {
      const st = this.seen.get(view);
      if (!st || (path !== undefined && st.path !== path)) continue;
      this.seen.delete(view);
      const me = editorOf(view);
      if (me && st.showing && view.file?.path === st.path) me.setCollapse(st.native, false);
    }
  }
}

/** What Obsidian saves of a note's folds; the fold that starts on line 0 is the Properties block. */
export interface FoldInfo {
  folds: Array<{ from: number; to: number }>;
  lines: number;
}
interface FoldStore {
  savePath(path: string, info: FoldInfo | null): unknown;
}

/** The saved folds with the Properties block as Obsidian had it, not as this holds it. */
export function withNativeFold(info: FoldInfo | null, native: boolean): FoldInfo | null {
  if (!info || !Array.isArray(info.folds)) return info;
  const held = info.folds.find((f) => f.from === 0);
  if (!!held === native) return info;
  return { ...info, folds: native ? [{ from: 0, to: 0 }, ...info.folds] : info.folds.filter((f) => f.from !== 0) };
}

/**
 * Wrap the fold store's save so the folds this makes are not saved as the note's own.
 * Returns the undo, or undefined when the store is not the shape this was written against.
 */
export function keepNativeFold(app: unknown, nativeFor: (path: string) => boolean | undefined): (() => void) | undefined {
  const store = (app as { foldManager?: Partial<FoldStore> }).foldManager;
  if (!store || typeof store.savePath !== "function" || store.savePath.length !== 2) return undefined;
  const original = store.savePath;
  const wrapper: FoldStore["savePath"] = function (this: unknown, path, info) {
    const native = typeof path === "string" ? nativeFor(path) : undefined;
    return original.call(this, path, native === undefined ? info : withNativeFold(info, native));
  };
  store.savePath = wrapper;
  // Put the original back only where this wrapper is still the one in place: a patch another plugin laid over it stays.
  return () => {
    if (store.savePath === wrapper) store.savePath = original;
  };
}
