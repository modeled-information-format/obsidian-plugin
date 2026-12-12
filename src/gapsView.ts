// The relationship gap panel: compare, filter, and act on the pairs, one at a
// time or up to GAP_BATCH at once. Nothing is written without a confirmation
// that says what will change, and every bulk action can be undone from its history.

import { debounce, ItemView, Modal, Notice, Setting, TFile, type WorkspaceLeaf } from "obsidian";

import { problemText, type MifCli } from "./cliBridge";
import { COSINE_DECIMALS, decided, filterGaps, GAP_BATCH, HISTORY_TYPES, pairKey, type Changes, type Decisions, type GapFacts, type GapFilter, type GapKind, type GapRow } from "./engine";
import { countOps, GapActions, mostOps, type Outcome, type PairEdge } from "./gapActions";
import type { HistoryEntry } from "./gapHistory";
import type { MifManager } from "./manager";
import { ConfirmModal, ReportModal } from "./modals";
import { openAtLine } from "./views";
import { clearable } from "./searchBox";

export const GAPS_VIEW = "mif-gaps";

export interface GapsHost {
  manager: MifManager;
  cli: MifCli;
  /** Open the relationship dialog: on relationship `index`, or for a new one with a target already chosen. */
  editRelationship(file: TFile, index?: number, targetVaultPath?: string): void;
  /** Shared with the MCP server, so that the two do not write decisions over each other. */
  gapActions?: GapActions;
}

/** Rows drawn at a time. A report can hold a pair for every two concepts, and drawing them all freezes the app. */
const GAP_PAGE = 100;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

interface ListState {
  filter: GapFilter;
  /** For mislinks: only relationships of this type. */
  relType?: string;
  /** Selected pairs, by key. */
  selected: Set<string>;
  shown: number;
  /** What the list holds under its filter, as last drawn. */
  rows: GapRow[];
  el?: HTMLElement;
}

const fresh = (): ListState => ({ filter: {}, selected: new Set(), shown: GAP_PAGE, rows: [] });
const keyOf = (r: GapRow) => pairKey(r.a, r.b);

/** Pick one of a few, then confirm. */
class ChooseModal extends Modal {
  constructor(app: ItemView["app"], private readonly title: string, private readonly lines: string[], private readonly name: string, private readonly options: string[], private readonly action: string, private readonly onChoose: (v: string) => void) {
    super(app);
  }
  override onOpen() {
    this.setTitle(this.title);
    for (const line of this.lines) this.contentEl.createEl("p", { text: line });
    let value = this.options[0]!;
    new Setting(this.contentEl).setName(this.name).addDropdown((d) => {
      for (const o of this.options) d.addOption(o, o);
      d.setValue(value).onChange((v) => (value = v));
    });
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) =>
        b.setButtonText(this.action).setCta().onClick(() => {
          this.close();
          this.onChoose(value);
        }),
      );
  }
  override onClose() {
    this.contentEl.empty();
  }
}

/** Bulk actions, newest first, each with its own Undo. */
export class UndoModal extends Modal {
  constructor(app: ItemView["app"], private readonly acts: GapActions, private readonly root: string) {
    super(app);
  }
  override onOpen() {
    this.setTitle("Undo bulk relationship changes");
    void this.draw();
  }
  private async draw(said = "") {
    let entries: HistoryEntry[] = [];
    try {
      entries = await this.acts.undoable(this.root);
    } catch (err) {
      said = (err as Error).message;
    }
    const el = this.contentEl;
    el.empty();
    el.createEl("p", { cls: "mif-muted", text: "Only what each action changed is put back. A note edited since keeps its edits." });
    if (said) el.createEl("p", { text: said });
    if (!entries.length) el.createEl("p", { cls: "mif-muted", text: "Nothing to undo." });
    for (const e of entries) {
      const row = el.createDiv({ cls: "mif-undo-row" });
      const text = row.createDiv();
      text.createDiv({ text: e.label });
      text.createDiv({ cls: "mif-muted", text: `${new Date(e.at).toLocaleString()} · ${e.by}` });
      const b = row.createEl("button", { text: "Undo", attr: { "aria-label": `Undo: ${e.label}` } });
      b.onclick = () => {
        el.querySelectorAll("button").forEach((x) => (x.disabled = true));
        void undoAction(this.acts, this.root, e.id, (done, total) => b.setText(`${done} / ${total}`)).then((m) => this.draw(m));
      };
    }
  }
  override onClose() {
    this.contentEl.empty();
  }
}

/** Undo one action, and say how it went. */
async function undoAction(acts: GapActions, root: string, id: string, progress?: (done: number, total: number) => void): Promise<string> {
  try {
    const r = await acts.undo(root, id, progress);
    const did = r.what === "notes" ? `Undone in ${plural(r.done, "note")}.` : `${plural(r.done, "decision")} undone.`;
    const left = r.skipped.length ? ` ${r.skipped.length} left as ${r.skipped.length === 1 ? "it is" : "they are"}: ${[...new Set(r.skipped.map((s) => s.why))].join("; ")}.${r.more ? " Undo again to retry." : ""}` : "";
    acts.changed();
    return did + left;
  } catch (err) {
    return (err as Error).message;
  }
}

export class GapsView extends ItemView {
  private report?: Record<GapKind, GapRow[]> & { compared: number };
  private root?: string;
  private message = "";
  private busy = false;
  /** Nothing to compare when last drawn: no bundle, or no mif-cli. */
  private empty = false;
  private showDecided = false;
  private decisions: Decisions = new Map();
  private readonly lists: Record<GapKind, ListState> = { unlinked: fresh(), mislinks: fresh() };
  private readonly cache = new Map<string, GapFacts | undefined>();
  private last?: { label: string; run: () => Promise<void> };
  private stopping = false;
  /** Pairs acted on since the comparison: undoing puts them back in their list. */
  private acted: Array<{ kind: GapKind; rows: GapRow[] }> = [];
  private readonly acts: GapActions;

  constructor(leaf: WorkspaceLeaf, private readonly host: GapsHost) {
    super(leaf);
    this.acts = host.gapActions ?? new GapActions(this.app, host.manager);
  }
  override getViewType() {
    return GAPS_VIEW;
  }
  override getDisplayText() {
    return "MIF relationship gaps";
  }
  override getIcon() {
    return "unlink";
  }

  override async onOpen() {
    // A panel restored with the workspace opens before the bundles are loaded. Once it shows a bundle, changes leave it as the reader has it.
    const retry = () => {
      this.cache.clear();
      if (this.empty) this.render();
    };
    this.registerEvent(this.host.manager.on("changed", retry));
    this.register(this.host.cli.onChange(retry));
    // Something was undone, here or in the dialog: the lists must show it.
    this.register(this.acts.onChanged(() => {
      this.last = undefined;
      void this.loadDecisions().then(() => {
        if (this.report && !this.busy) this.resettle();
        this.render();
      });
    }));
    this.render();
  }

  private activeRoot(): string | undefined {
    const file = this.app.workspace.getActiveFile();
    return (file ? this.host.manager.rootFor(file.path) : null) ?? this.host.manager.bundleRoots()[0];
  }

  private async compare(root: string) {
    this.busy = true;
    this.message = "Comparing…";
    this.render();
    try {
      const r = await this.host.cli.gaps(root, (done, total) => {
        this.message = `Comparing ${done} / ${total}…`;
        this.contentEl.querySelector(".mif-gaps-status")?.setText(this.message);
      });
      if ("compared" in r) {
        this.report = r;
        this.root = root;
        this.message = "";
        this.last = undefined;
        this.acted = [];
        for (const l of Object.values(this.lists)) Object.assign(l, { selected: new Set(), shown: GAP_PAGE });
        await this.loadDecisions();
      } else this.message = problemText(r) ?? "";
    } finally {
      this.busy = false;
      this.render();
    }
  }

  /** Whether they could be read. */
  private async loadDecisions(): Promise<boolean> {
    try {
      this.decisions = await this.acts.decisions(this.root ?? "");
      return true;
    } catch (err) {
      this.decisions = new Map();
      new Notice(`MIF: ${(err as Error).message}`, 10_000);
      return false;
    }
  }

  private facts = (path: string): GapFacts | undefined => {
    if (!this.cache.has(path)) this.cache.set(path, this.acts.facts(path));
    return this.cache.get(path);
  };

  private name(path: string | undefined, id: string): string {
    return path ? (this.host.manager.titleAt(path) ?? path) : id;
  }

  private file(path: string | undefined): TFile | undefined {
    const f = path ? this.app.vault.getAbstractFileByPath(path) : null;
    return f instanceof TFile ? f : undefined;
  }

  private render() {
    const el = this.contentEl;
    el.empty();
    el.addClass("mif-view");
    const why = this.host.cli.unavailable();
    const root = this.activeRoot();
    if (root !== undefined) {
      const top = el.createDiv({ cls: "mif-gap-undo" });
      if (this.last && !this.busy) {
        const { label, run: back } = this.last;
        const undo = top.createEl("button", { text: label });
        undo.onclick = () => {
          this.last = undefined;
          void back();
        };
      }
      const past = top.createEl("button", { text: "Undo history…" });
      past.disabled = this.busy;
      past.onclick = () => new UndoModal(this.app, this.acts, this.root ?? root).open();
    }
    this.empty = Boolean(why) || root === undefined;
    if (why || root === undefined) {
      el.createEl("p", { cls: "mif-muted", text: why ?? "No MIF bundle." });
      return;
    }
    const s = this.host.manager.similarity(root);
    el.createEl("p", { cls: "mif-muted", text: `Compares every ingested concept of ${root || "the vault bundle"} with every other, one mif-cli run per concept. Thresholds (the bundle's .mif/config.yaml when it sets them, otherwise Settings → MIF): similar at ${s.similar} or above, mislink at ${s.mislink} or below.` });
    const run = el.createEl("button", { cls: "mod-cta", text: this.report ? "Compare again" : "Compare" });
    run.disabled = this.busy;
    run.onclick = () => void this.compare(root);
    el.createEl("p", { cls: "mif-gaps-status mif-muted", text: this.message });
    if (!this.report || this.root !== root) return;
    const bar = el.createDiv({ cls: "mif-gap-bar" });
    if (this.busy) {
      const stop = bar.createEl("button", { text: "Stop" });
      stop.onclick = () => {
        this.stopping = true;
        stop.disabled = true;
      };
    }
    this.check(bar, "Show decided pairs", this.showDecided, (on) => {
      this.showDecided = on;
      this.drawList("unlinked");
      this.drawList("mislinks");
    });
    this.section("unlinked");
    this.section("mislinks");
    el.createEl("p", { cls: "mif-muted", text: `${this.report.compared} concepts compared. Concepts that are not ingested are left out; see the coverage panel.` });
  }

  private check(el: HTMLElement, text: string, on: boolean, set: (on: boolean) => void, cls = ""): HTMLInputElement {
    const label = el.createEl("label", { cls: `mif-gap-check ${cls}`.trim() });
    const box = label.createEl("input", { attr: { type: "checkbox", "aria-label": text } });
    box.checked = on;
    box.onchange = () => set(box.checked);
    if (!cls) label.createSpan({ text });
    return box;
  }

  private select(el: HTMLElement, label: string, options: Array<[string, string]>, value: string, set: (v: string) => void) {
    const s = el.createEl("select", { cls: "dropdown", attr: { "aria-label": label } });
    for (const [v, t] of options) s.createEl("option", { text: t, attr: { value: v } });
    s.value = value;
    s.onchange = () => set(s.value);
  }

  /** One list: its filters, which stay as they are while the rows below them are redrawn. */
  private section(kind: GapKind) {
    const state = this.lists[kind];
    const all = this.report![kind];
    const box = this.contentEl.createDiv({ cls: "mif-gap-section" });
    box.createEl("h5", { text: `${kind === "unlinked" ? "Similar, not related" : "Related, not similar"} (${all.length})` });
    if (!all.length) {
      box.createEl("p", { cls: "mif-muted", text: "None." });
      return;
    }
    const redraw = () => {
      state.shown = GAP_PAGE;
      this.drawList(kind);
    };
    const later = debounce(redraw, 200, true);
    const bar = box.createDiv({ cls: "mif-gap-bar" });
    const word = kind === "unlinked" ? "at or above" : "at or below";
    const limit = bar.createEl("input", { attr: { type: "number", step: "0.01", min: "-1", max: "1", "aria-label": `Show pairs ${word}`, placeholder: `${word} 0.${kind === "unlinked" ? "9" : "05"}` } });
    const end = kind === "unlinked" ? "min" : "max";
    limit.value = state.filter[end] === undefined ? "" : String(state.filter[end]);
    limit.oninput = () => {
      const n = limit.value.trim() === "" ? NaN : Number(limit.value);
      state.filter[end] = Number.isFinite(n) ? n : undefined;
      later();
    };
    const types = new Map<string, number>();
    for (const r of all) for (const t of new Set([this.facts(r.aPath ?? "")?.entityType, this.facts(r.bPath ?? "")?.entityType])) if (t !== undefined) types.set(t, (types.get(t) ?? 0) + 1);
    const ranked = [...types].sort((x, y) => y[1] - x[1]);
    this.select(bar, "Entity type", [["*", "Any entity type"], ...ranked.map(([t, n]): [string, string] => [`=${t}`, `${t || "no entity type"} (${n})`])], state.filter.entityType === undefined ? "*" : `=${state.filter.entityType}`, (v) => {
      state.filter.entityType = v === "*" ? undefined : v.slice(1);
      redraw();
    });
    if (kind === "mislinks") {
      const rels = new Map<string, number>();
      for (const r of all) for (const t of new Set(this.acts.edges(r).map((e) => e.type))) rels.set(t, (rels.get(t) ?? 0) + 1);
      this.select(bar, "Relationship type", [["", "Any relationship type"], ...[...rels].sort((x, y) => y[1] - x[1]).map(([t, n]): [string, string] => [t, `${t} (${n})`])], state.relType ?? "", (v) => {
        state.relType = v || undefined;
        redraw();
      });
    }
    this.check(bar, "Same entity type only", !!state.filter.sameType, (on) => {
      state.filter.sameType = on;
      redraw();
    });
    const query = bar.createEl("input", { attr: { type: "search", placeholder: "Title or path", "aria-label": "Title or path" } });
    query.value = state.filter.query ?? "";
    query.oninput = () => {
      state.filter.query = query.value;
      later();
    };
    clearable(query);
    state.el = box.createDiv();
    this.drawList(kind);
  }

  private shownEdges(kind: GapKind, r: GapRow): PairEdge[] {
    const { relType } = this.lists[kind];
    return this.acts.edges(r).filter((e) => relType === undefined || e.type === relType);
  }

  private drawList(kind: GapKind) {
    const state = this.lists[kind];
    const el = state.el;
    if (!el || !this.report) return;
    el.empty();
    const drop = (r: GapRow) => (!this.showDecided && decided(this.decisions, kind, r)) || (kind === "mislinks" && state.relType !== undefined && !this.shownEdges(kind, r).length);
    state.rows = filterGaps(this.report[kind], state.filter, this.facts, drop);
    const here = new Set(state.rows.map(keyOf));
    for (const k of state.selected) if (!here.has(k)) state.selected.delete(k);
    const bar = el.createDiv({ cls: "mif-gap-bar" });
    const said = bar.createSpan({ cls: "mif-muted" });
    const buttons = this.actions(bar, kind);
    if (kind === "unlinked") this.addAll(bar, state);
    const next = state.rows.slice(0, GAP_BATCH);
    const all = this.check(bar, `Select the first ${GAP_BATCH}`, false, (on) => {
      state.selected = new Set(on ? next.map(keyOf) : []);
      for (const b of rowBoxes) b.box.checked = state.selected.has(b.key);
      update();
    });
    const rowBoxes: Array<{ box: HTMLInputElement; key: string }> = [];
    const update = () => {
      const n = state.selected.size;
      said.setText(`${state.rows.length === this.report![kind].length ? "" : `${plural(state.rows.length, "pair")} match. `}${n ? `${n} selected.` : ""}`);
      all.checked = n > 0 && n === next.length;
      for (const b of buttons) b.disabled = this.busy || n === 0;
    };
    if (!state.rows.length) el.createEl("p", { cls: "mif-muted", text: this.report[kind].length ? this.noneMatch(kind, drop) : "None." });
    const rows = el.createDiv();
    const more = el.createEl("button");
    let drawn = 0;
    const page = (to: number) => {
      for (const r of state.rows.slice(drawn, to)) rowBoxes.push({ key: keyOf(r), box: this.row(rows.createDiv({ cls: "mif-rel-row mif-gap-row" }), kind, r, update) });
      drawn = Math.min(to, state.rows.length);
      state.shown = Math.max(to, GAP_PAGE);
      const left = state.rows.length - drawn;
      if (left) more.setText(`Show ${Math.min(GAP_PAGE, left)} more (${left} not shown)`);
      else more.remove();
    };
    more.onclick = () => page(drawn + GAP_PAGE);
    page(state.shown);
    update();
  }

  /** Why a list is empty: when only the threshold empties it, the score that comes nearest. */
  private noneMatch(kind: GapKind, drop: (r: GapRow) => boolean): string {
    const { filter } = this.lists[kind];
    const end = kind === "unlinked" ? "min" : "max";
    if (filter[end] === undefined) return "None match.";
    const rest = filterGaps(this.report![kind], { ...filter, [end]: undefined }, this.facts, drop);
    if (!rest.length) return "None match.";
    const near = rest.reduce((n, r) => (kind === "unlinked" ? Math.max(n, r.cosine) : Math.min(n, r.cosine)), rest[0]!.cosine);
    return `None match. The ${kind === "unlinked" ? "highest" : "lowest"} score of the ${plural(rest.length, "other pair")} is ${near}.`;
  }

  private row(el: HTMLElement, kind: GapKind, r: GapRow, changed: () => void): HTMLInputElement {
    const state = this.lists[kind];
    const key = keyOf(r);
    const box = this.check(el, `Select ${this.name(r.aPath, r.a)} and ${this.name(r.bPath, r.b)}`, state.selected.has(key), (on) => {
      if (on && state.selected.size >= GAP_BATCH) {
        box.checked = false;
        new Notice(`MIF: ${GAP_BATCH} pairs at a time.`);
        return;
      }
      if (on) state.selected.add(key);
      else state.selected.delete(key);
      changed();
    }, "mif-gap-pick");
    el.createSpan({ cls: "mif-muted", text: r.cosine.toFixed(COSINE_DECIMALS), attr: { title: `Cosine ${r.cosine}` } });
    for (const [path, id] of [[r.aPath, r.a], [r.bPath, r.b]] as const) {
      const a = el.createEl("a", { text: this.name(path, id), href: "#" });
      a.onclick = (e) => {
        e.preventDefault();
        const f = this.file(path);
        if (f) void openAtLine(this, f);
      };
    }
    const edges = kind === "mislinks" ? this.shownEdges(kind, r) : [];
    if (edges.length) el.createSpan({ cls: "mif-muted", text: edges.map((e) => `${this.name(e.from, e.from)} ${e.type}`).join("; ") });
    const acts = el.createSpan({ cls: "mif-row-actions" });
    const link = (text: string, run: () => void) => {
      const a = acts.createEl("a", { text, href: "#" });
      a.onclick = (e) => {
        e.preventDefault();
        if (!this.busy) run();
      };
    };
    if (this.file(r.aPath) && this.file(r.bPath)) link("Open both", () => void this.openBoth(r));
    const done = decided(this.decisions, kind, r);
    if (kind === "unlinked") {
      link("Add relationship", () => {
        const f = this.file(r.aPath);
        if (f) this.host.editRelationship(f, undefined, r.bPath);
      });
      link(done ? "Undecide" : "Not related", () => void this.decide(kind, [r], !done));
    } else {
      const one = edges.length === 1 ? edges[0] : undefined;
      if (one) link("Change", () => {
        const f = this.file(one.from);
        const now = this.acts.edges(r).find((e) => e.from === one.from && e.type === one.type && e.target === one.target);
        if (f && now) this.host.editRelationship(f, now.index);
      });
      if (edges.some((e) => !HISTORY_TYPES.has(e.type))) link("Remove", () => this.confirmRemove([r]));
      link(done ? "Undecide" : "Keep", () => void this.decide(kind, [r], !done));
    }
    return box;
  }

  private async openBoth(r: GapRow) {
    const [a, b] = [this.file(r.aPath), this.file(r.bPath)];
    if (!a || !b) return;
    const { workspace } = this.app;
    const left = workspace.getLeaf("tab");
    await left.openFile(a);
    await workspace.createLeafBySplit(left, "vertical").openFile(b);
  }

  private picked(kind: GapKind): GapRow[] {
    const { rows, selected } = this.lists[kind];
    return rows.filter((r) => selected.has(keyOf(r))).slice(0, GAP_BATCH);
  }

  private actions(bar: HTMLElement, kind: GapKind): HTMLButtonElement[] {
    const button = (text: string, run: () => void) => {
      const b = bar.createEl("button", { text });
      b.onclick = run;
      return b;
    };
    const decideAll = (text: string) => button(text, () => this.confirmDecide(text, kind, this.picked(kind)));
    if (kind === "unlinked") return [button("Add relationships…", () => this.chooseAdd(this.picked(kind))), decideAll("Not related")];
    return [button("Change type…", () => this.chooseType(this.picked(kind))), button("Remove…", () => this.confirmRemove(this.picked(kind))), decideAll("Keep as is")];
  }

  /** Several decisions at once are asked about, as changes to notes are. */
  private confirmDecide(title: string, kind: GapKind, rows: GapRow[]) {
    if (rows.length < 2) {
      void this.decide(kind, rows, true);
      return;
    }
    new ConfirmModal(this.app, title, [
      `${plural(rows.length, "pair")} will be marked “${title}” and leave the list. No note changes.`,
      "You can undo this from Undo history.",
    ], title, () => this.decide(kind, rows, true)).open();
  }

  private async decide(kind: GapKind, rows: GapRow[], on: boolean) {
    if (!rows.length || this.root === undefined) return;
    const root = this.root;
    try {
      const n = await this.acts.decide(root, kind, rows, "user", on);
      await this.loadDecisions();
      if (n) await this.offerUndo(`${plural(n, "decision")}`);
    } catch (err) {
      new Notice(`MIF: ${(err as Error).message}`, 10_000);
    }
    this.lists[kind].selected.clear();
    this.render();
  }

  /** The pairs at or above the threshold that the filters keep, however many. Never one decided to be not related, shown or not. */
  private allRows(): GapRow[] {
    const { filter } = this.lists.unlinked;
    if (!this.report || filter.min === undefined) return [];
    return filterGaps(this.report.unlinked, filter, this.facts, (r) => decided(this.decisions, "unlinked", r));
  }

  /** Offered only with a threshold: without one it would relate everything the report holds. */
  private addAll(bar: HTMLElement, state: ListState) {
    const { min } = state.filter;
    const n = min === undefined ? 0 : state.rows.filter((r) => !decided(this.decisions, "unlinked", r)).length;
    const b = bar.createEl("button", { text: min === undefined ? "Add to all…" : `Add to all ${n} at or above ${min}…` });
    b.disabled = this.busy || n === 0;
    if (min === undefined) b.setAttr("title", "Give a threshold first.");
    // Decisions are read again: an agent may have made some since the list was drawn.
    b.onclick = () => void this.loadDecisions().then((ok) => {
      if (ok) this.chooseAdd(this.allRows(), min);
    });
  }

  private chooseAdd(rows: GapRow[], threshold?: number) {
    const root = this.root;
    if (!rows.length || root === undefined) return;
    const types = this.acts.bothWays(root);
    new ChooseModal(this.app, `Relate ${plural(rows.length, "pair")}`, ["The relationship is declared on both notes of each pair, so only types that read the same from both ends are offered. For another type, use Add relationship on one pair."], "Type", types, "Continue", (type) => {
      const plan = this.acts.planAdd(root, rows, type);
      const more = threshold === undefined ? [] : [
        `This is every pair at or above ${threshold} that your other filters keep, except those marked not related. The note that gains most gains ${plural(mostOps(plan), "relationship")}.`,
      ];
      this.confirm(`Add ${type} relationships`, plan, "unlinked", rows, "added", more, threshold !== undefined);
    }).open();
  }

  private chooseType(rows: GapRow[]) {
    const info = this.root === undefined ? undefined : this.host.manager.bundleInfo(this.root);
    if (!rows.length || !info) return;
    const types = [...info.registry.types.keys()].filter((t) => !HISTORY_TYPES.has(t));
    const only = this.lists.mislinks.relType;
    new ChooseModal(this.app, `Change the type on ${plural(rows.length, "pair")}`, [only ? `Only ${only} relationships change.` : "Every relationship between each pair changes, except supersedes. Choose a relationship type in the filter to change only that one.", "Each keeps its direction: check that the new type reads right from the note that declares it."], "New type", types, "Continue", (type) => {
      this.confirm(`Change to ${type}`, this.acts.planRetype(rows, type, only), "mislinks", rows, "changed");
    }).open();
  }

  private confirmRemove(rows: GapRow[]) {
    if (!rows.length) return;
    this.confirm("Remove relationships", this.acts.planRemove(rows, this.lists.mislinks.relType), "mislinks", rows, "removed");
  }

  /** Say what a plan changes, then make it. */
  private confirm(title: string, plan: Changes, kind: GapKind, rows: GapRow[], verb: string, more: string[] = [], everything = false) {
    const n = countOps(plan);
    if (!n) {
      new ReportModal(this.app, title, ["Nothing to change: the pairs have changed since the comparison, or hold only relationships that record history. Compare again to bring the list up to date."]).open();
      return;
    }
    new ConfirmModal(
      this.app,
      title,
      [`${plural(n, "relationship")} in ${plural(plan.size, "note")} will be ${verb}, for ${plural(rows.length, "pair")}.`, ...more, "A note that is being edited is left as it is. Similarity is a prompt to look: it does not show that two concepts are related, or that a relationship is wrong.", "You can undo this from Undo history, also after a restart."],
      title,
      async () => void this.make(plan, kind, rows, verb),
      everything && this.host.manager.mustTypeCount(n) ? n : undefined,
    ).open();
  }

  /** Put Undo where the last action was made: in the panel, and for a while in a notice. */
  private async offerUndo(what: string) {
    const root = this.root ?? "";
    const id = (await this.acts.undoable(root))[0]?.id;
    if (id === undefined) return;
    const run = async () => {
      this.message = await undoAction(this.acts, root, id);
      this.render();
    };
    this.last = { label: `Undo: ${what}`, run };
    const notice = new Notice(createFragment((f) => {
      f.createSpan({ text: `MIF: ${what}. ` });
      f.createEl("button", { text: "Undo" }).onclick = () => {
        notice.hide();
        void run();
      };
    }), 15_000);
  }

  private async make(plan: Changes, kind: GapKind, rows: GapRow[], verb: string) {
    this.busy = true;
    this.stopping = false;
    this.message = "Changing notes…";
    this.render();
    let out: Outcome | undefined;
    try {
      out = await this.acts.apply(plan, {
        stop: () => this.stopping,
        record: { root: this.root ?? "", by: "user", label: (n, notes) => `${plural(n, "relationship")} ${verb} in ${plural(notes, "note")}` },
        progress: (done, total) => this.contentEl.querySelector(".mif-gaps-status")?.setText(`Changing notes ${done} / ${total}…`),
      });
    } catch (err) {
      new Notice(`MIF: nothing was changed. ${(err as Error).message}`, 10_000);
    } finally {
      this.busy = false;
      this.message = "";
    }
    if (!out) {
      this.render();
      return;
    }
    this.settle(kind, rows);
    const { relationships, skipped, changed } = out;
    this.message = `${plural(relationships, "relationship")} ${verb} in ${plural(changed.length, "note")}${skipped.length ? `; ${plural(skipped.length, "note")} left as ${skipped.length === 1 ? "it was" : "they were"}` : ""}.`;
    this.acted.push({ kind, rows });
    this.last = undefined;
    if (out.entry) await this.offerUndo(`${plural(relationships, "relationship")} ${verb}`);
    this.render();
    if (skipped.length) new ReportModal(this.app, "Some notes were left as they were", skipped.slice(0, 50).map((s) => `${s.path}: ${s.why}.`)).open();
  }

  private resettle() {
    for (const a of this.acted) this.settle(a.kind, a.rows);
  }

  /** Bring the report's `rows` into line with the notes: a pair belongs to the list its relationships now put it in. */
  private settle(kind: GapKind, rows: GapRow[]) {
    if (!this.report) return;
    const acted = new Set(rows.map(keyOf));
    const s = this.host.manager.similarity(this.root);
    const rest = this.report[kind].filter((r) => !acted.has(keyOf(r)));
    const back = rows.filter((r) => (kind === "unlinked" ? !this.acts.edges(r).length && r.cosine >= s.similar : this.acts.edges(r).length && r.cosine <= s.mislink));
    this.report[kind] = [...rest, ...back].sort((x, y) => (kind === "unlinked" ? y.cosine - x.cosine : x.cosine - y.cosine));
    this.lists[kind].selected.clear();
  }
}
