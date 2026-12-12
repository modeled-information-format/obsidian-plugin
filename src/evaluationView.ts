// Dialogs of the retrieval evaluation: the options of a run with its
// progress, the report, and the choice of saved runs to compare.

import { Component, FuzzySuggestModal, MarkdownRenderer, Modal, Notice, Setting, type App } from "obsidian";

import { RETRIEVAL_KEY_NAMES, RETRIEVAL_KEYS, retrievalValueText, type EvalRun, type RetrievalKey } from "./engine";
import type { Evaluation, EvaluationOptions, EvaluationResult, SavedRun } from "./evaluation";
import type { MifManager } from "./manager";

const SOURCE_TEXT: Record<string, string> = { vault: "vault file", device: "this device", default: "default" };
const bundleName = (root: string) => (root ? `bundle "${root}"` : "the vault bundle");

/**
 * What the fields of the run dialog hold, as text, turned into the options
 * of a run. A field left empty is not an option; a number that is not one
 * is passed on as it is, so that the run refuses it by name.
 */
export function runOptions(fields: { file: string; k: string; index: string; mode: string; threshold: string; retrieval: Partial<Record<RetrievalKey, string>> }, defaultFile: string): EvaluationOptions {
  const number = (text: string) => (text.trim() === "" ? undefined : Number(text));
  const retrieval: Record<string, unknown> = {};
  for (const key of RETRIEVAL_KEY_NAMES) {
    const text = fields.retrieval[key]?.trim() ?? "";
    if (text === "") continue;
    const type = RETRIEVAL_KEYS[key].type;
    retrieval[key] = type === "boolean" ? text === "true" : type === "number" ? Number(text) : text;
  }
  const k = number(fields.k);
  const threshold = number(fields.threshold);
  return {
    ...(fields.file.trim() && fields.file.trim() !== defaultFile ? { file: fields.file.trim() } : {}),
    ...(k !== undefined ? { k } : {}),
    ...(fields.index ? { index: fields.index } : {}),
    ...(fields.mode === "semantic" ? { mode: "semantic" as const } : {}),
    ...(threshold !== undefined ? { notRecordedThreshold: threshold } : {}),
    ...(Object.keys(retrieval).length ? { retrieval } : {}),
  };
}

/** The options of a run, then its progress with a way to stop it. */
export class EvaluationModal extends Modal {
  private readonly fields = { file: "", k: "", index: "", mode: "hybrid", threshold: "", retrieval: {} as Partial<Record<RetrievalKey, string>> };
  private stop = false;
  private running = false;

  constructor(
    app: App,
    private readonly evaluation: Evaluation,
    private readonly manager: MifManager,
    private readonly root: string,
    /** The bundle's indexes that have a store, the active one first. */
    private readonly indexes: Array<{ store: string; active: boolean; label: string }>,
    private readonly onDone: (result: { run: EvalRun; file?: string }) => void,
  ) {
    super(app);
    this.fields.file = evaluation.questionsPath(root);
  }

  override onOpen() {
    this.setTitle("Run the retrieval evaluation");
    this.form();
  }

  override onClose() {
    // Closing the dialog while questions are being searched ends the run.
    this.stop = true;
    this.contentEl.empty();
  }

  private form(problems: string[] = []) {
    const el = this.contentEl;
    el.empty();
    el.createEl("p", { text: `Puts every question of the question file of ${bundleName(this.root)} through search and counts what comes back. Nothing is sent anywhere and no note is changed. The run is saved on this device, under ${this.evaluation.runsPath(this.root)}.` });
    if (problems.length) {
      const box = el.createDiv({ cls: "mif-eval-problems" });
      box.createEl("p", { text: `Nothing was run. ${problems.length === 1 ? "There is a problem" : `There are ${problems.length} problems`} to fix first:` });
      const list = box.createEl("ul");
      for (const p of problems) list.createEl("li", { text: p });
    }
    const resolved = this.manager.retrieval(this.root);
    new Setting(el).setName("Question file").setDesc("Vault path of the questions.").addText((t) => t.setValue(this.fields.file).onChange((v) => (this.fields.file = v)));
    new Setting(el).setName("Results per question").setDesc("How many results are looked at for each question. Empty: what the file says, else 10.").addText((t) => t.setPlaceholder("From the file").setValue(this.fields.k).onChange((v) => (this.fields.k = v)));
    if (this.indexes.length > 1) {
      new Setting(el).setName("Index").setDesc("An index is searched only with the mif-cli whose model built it.").addDropdown((d) => {
        for (const i of this.indexes) d.addOption(i.active ? "" : i.store, i.label);
        d.setValue(this.fields.index).onChange((v) => (this.fields.index = v));
      });
    }
    new Setting(el).setName("Ranking").setDesc("Hybrid is what the search dialog uses.").addDropdown((d) => d.addOption("hybrid", "Hybrid: meaning and exact terms").addOption("semantic", "Semantic: meaning alone").setValue(this.fields.mode).onChange((v) => (this.fields.mode = v)));
    new Setting(el)
      .setName("Not-recorded threshold")
      .setDesc("A question marked not recorded is right when no result's cosine reaches this. Empty: the similar threshold in force.")
      .addText((t) => t.setPlaceholder(String(resolved.values.similarThreshold)).setValue(this.fields.threshold).onChange((v) => (this.fields.threshold = v)));
    const more = el.createEl("details", { cls: "mif-eval-overrides" });
    more.createEl("summary", { text: "Retrieval settings for this run only" });
    more.createEl("p", { text: "A value given here is used for this run and recorded in its report. The vault's and this device's settings stay as they are." });
    for (const key of RETRIEVAL_KEY_NAMES) {
      const spec = RETRIEVAL_KEYS[key];
      const now = resolved.settings[key];
      const row = new Setting(more).setName(spec.label).setDesc(`${key}. In force: ${retrievalValueText(now.value)} (${SOURCE_TEXT[now.source] ?? now.source}).`);
      const set = (v: string) => {
        if (v === "") delete this.fields.retrieval[key];
        else this.fields.retrieval[key] = v;
      };
      if (spec.type === "boolean") row.addDropdown((d) => d.addOption("", "As in force").addOption("true", "On").addOption("false", "Off").setValue(this.fields.retrieval[key] ?? "").onChange(set));
      else row.addText((t) => t.setPlaceholder("As in force").setValue(this.fields.retrieval[key] ?? "").onChange(set));
    }
    new Setting(el)
      .addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
      .addButton((b) => b.setButtonText("Run").setCta().onClick(() => void this.run()));
  }

  /** Run with what the fields hold: progress while it runs, then the report, or the form again with what was wrong. */
  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.stop = false;
    const el = this.contentEl;
    el.empty();
    const status = el.createEl("p", { text: "Reading the questions…" });
    const bar = el.createEl("progress", { attr: { max: "1", value: "0" } });
    new Setting(el).addButton((b) => b.setButtonText("Stop").onClick(() => {
      this.stop = true;
      status.setText("Stopping after the question being searched…");
    }));
    let result: EvaluationResult;
    try {
      result = await this.evaluation.evaluate(this.root, {
        ...runOptions(this.fields, this.evaluation.questionsPath(this.root)),
        progress: (done, total) => {
          bar.setAttribute("max", String(total));
          bar.setAttribute("value", String(done));
          if (!this.stop) status.setText(`${done} of ${total} questions searched`);
        },
        stopped: () => this.stop,
      });
    } catch (err) {
      result = { failed: (err as Error).message };
    }
    this.running = false;
    if ("run" in result) {
      this.close();
      this.onDone(result);
    } else if ("problems" in result) this.form(result.problems);
    else if ("stopped" in result) {
      new Notice(`MIF: the evaluation was stopped after ${result.stopped} question${result.stopped === 1 ? "" : "s"}. Nothing was saved.`, 8000);
      this.close();
    } else this.form([`${result.failed} Nothing was saved.`]);
  }
}

/** A report drawn from markdown, with a button that saves it as a note when asked. */
export class EvaluationReportModal extends Modal {
  private readonly component = new Component();

  constructor(app: App, private readonly title: string, private readonly markdown: string, private readonly notes: string[], private readonly saveNote: () => Promise<string>) {
    super(app);
  }

  override onOpen() {
    this.setTitle(this.title);
    this.modalEl.addClass("mif-eval-modal");
    this.component.load();
    for (const note of this.notes) this.contentEl.createEl("p", { cls: "mif-eval-note", text: note });
    const body = this.contentEl.createDiv({ cls: "mif-eval-report" });
    void MarkdownRenderer.render(this.app, this.markdown, body, "", this.component);
    new Setting(this.contentEl)
      .addButton((b) => b.setButtonText("Save as a note").onClick(async () => {
        b.setDisabled(true);
        try {
          new Notice(`MIF: report saved as ${await this.saveNote()}.`, 8000);
        } catch (err) {
          b.setDisabled(false);
          new Notice(`MIF: the report was not saved: ${(err as Error).message}`, 10_000);
        }
      }))
      .addButton((b) => b.setButtonText("Close").setCta().onClick(() => this.close()));
  }

  override onClose() {
    this.component.unload();
    this.contentEl.empty();
  }
}

/** One line for a saved run: when, which index, k, and its overall numbers. */
export function savedRunText(s: SavedRun): string {
  const h = s.run.header;
  const o = s.run.overall;
  const overrides = Object.entries(h.overrides).map(([k, v]) => `${k}=${String(v)}`).join(", ");
  const n = (v: number | null) => (v === null ? "–" : v.toFixed(3));
  return `${h.ranAt} · ${h.index.store} · k ${h.k} · ${h.mode} · recall ${n(o.recall)}, exact ${n(o.exactRate)}, not recorded ${n(o.notRecordedRate)}${overrides ? ` · ${overrides}` : ""}`;
}

/** Choose one of a bundle's saved runs. */
export class RunPicker extends FuzzySuggestModal<SavedRun> {
  constructor(app: App, private readonly runs: SavedRun[], placeholder: string, private readonly onPick: (run: SavedRun) => void) {
    super(app);
    this.setPlaceholder(placeholder);
  }
  override getItems(): SavedRun[] {
    return this.runs;
  }
  override getItemText(run: SavedRun): string {
    return savedRunText(run);
  }
  override onChooseItem(run: SavedRun): void {
    this.onPick(run);
  }
}
