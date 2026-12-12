// The retrieval evaluation against a real bundle: reads the question file
// the vault keeps, puts each question through the search the dialog and the
// MCP tool use (`MifCli.searchCurrent`: validity-aware, the same index
// checks), and saves each run under the bundle's device-local state. A run
// reads the vault and writes one file, `.mif/local/eval/<time>-<index>.json`;
// no note, ledger, registry or store is changed, and nothing leaves the
// machine.

import type { App } from "obsidian";

import {
  compareEvaluations, DEFAULT_K, MAX_K, parseQuestionSet, parseRun, questionProblemText, QUESTIONS_FILE, QUESTIONS_TEMPLATE, runEvaluation, runFileName, RUNS_DIR, serializeRun,
  type EvalComparison, type EvalHeader, type EvalHit, type EvalRun, type EvalSearch, type QuestionSet,
} from "./engine";
import { problemText, type MifCli } from "./cliBridge";
import { ensureLocalDir, localPath } from "./localState";
import type { MifManager } from "./manager";

export interface EvaluationOptions {
  /** Vault path of the question file; the bundle's `.mif/eval/questions.yaml` when absent. */
  file?: string;
  /** Results looked at per question; the file's `k`, else 10, when absent. */
  k?: number;
  /** The index to search, by its store file name; the active one when absent. */
  index?: string;
  /** "hybrid" (the default) ranks by meaning and exact terms together; "semantic" by meaning alone. */
  mode?: "hybrid" | "semantic";
  /** Retrieval settings to use for this run only, by key. The vault's and the device's configuration are not changed. */
  retrieval?: Record<string, unknown>;
  /** Cosine at or above which a result looks like an answer to a not-recorded question; the similar threshold in force when absent. */
  notRecordedThreshold?: number;
  /** The instant validity is judged at; now when absent. */
  at?: Date;
  /** Save the run under `.mif/local/eval/`. On unless false. */
  save?: boolean;
  progress?: (done: number, total: number) => void;
  stopped?: () => boolean;
}

export type EvaluationResult =
  /** The run, and the vault path it was saved at. */
  | { run: EvalRun; file?: string }
  /** Why nothing was run: the question file or an option is wrong. */
  | { problems: string[] }
  /** Stopped after this many questions; nothing is saved. */
  | { stopped: number }
  /** A search failed; nothing is saved. */
  | { failed: string };

export interface LoadedQuestions {
  /** Vault path of the question file. */
  path: string;
  exists: boolean;
  set?: QuestionSet;
  sha256?: string;
  problems: string[];
}

export interface SavedRun {
  /** File name under `.mif/local/eval/`, and its vault path. */
  name: string;
  path: string;
  run: EvalRun;
}

const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const sha256 = async (text: string) => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));

export class Evaluation {
  constructor(private readonly app: App, private readonly manager: MifManager, private readonly cli: MifCli, private readonly pluginVersion: () => string) {}

  /** Vault path of a bundle's question file. */
  questionsPath(root: string): string {
    return `${root ? `${root}/` : ""}${QUESTIONS_FILE}`;
  }

  /** Vault path of the folder a bundle's runs are saved in. */
  runsPath(root: string): string {
    return localPath(root, RUNS_DIR);
  }

  /** Read and check a question file. Gold ids are checked against the bundle's concepts. */
  async questions(root: string, file?: string): Promise<LoadedQuestions> {
    const path = (file?.trim() || this.questionsPath(root)).replace(/^\/+/, "");
    if (path.split("/").includes("..")) return { path, exists: false, problems: [`${path} is not a path inside the vault.`] };
    const adapter = this.app.vault.adapter;
    if (!(await adapter.exists(path))) return { path, exists: false, problems: [`There is no question file at ${path}. “Create the evaluation question file” writes one to fill in.`] };
    const text = await adapter.read(path);
    const byId = this.manager.bundleInfo(root)?.index?.byId;
    const { set, problems } = parseQuestionSet(text, { knows: (id) => byId?.has(id) ?? false });
    return { path, exists: true, ...(set ? { set } : {}), sha256: await sha256(text), problems: problems.map(questionProblemText) };
  }

  /** Write the commented template as a bundle's question file when it has none. */
  async writeTemplate(root: string): Promise<{ path: string; created: boolean }> {
    const path = this.questionsPath(root);
    const adapter = this.app.vault.adapter;
    if (await adapter.exists(path)) return { path, created: false };
    const dir = path.slice(0, path.lastIndexOf("/"));
    const mif = dir.slice(0, dir.lastIndexOf("/"));
    if (!(await adapter.exists(mif))) await adapter.mkdir(mif);
    if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
    await adapter.write(path, QUESTIONS_TEMPLATE);
    return { path, created: true };
  }

  /**
   * Run a bundle's questions through search and score them. Nothing is run
   * when the question file or an option has a problem: every problem comes
   * back. The run is saved unless `save` is false.
   */
  async evaluate(root: string, options: EvaluationOptions = {}): Promise<EvaluationResult> {
    const why = this.cli.unavailable() ?? (await this.cli.checkVersion());
    if (why) return { problems: [`The evaluation searches with mif-cli: ${why}`] };
    if (!this.manager.bundleInfo(root)) return { problems: [`${root || "The vault root"} is not a MIF bundle.`] };
    const loaded = await this.questions(root, options.file);
    const problems = [...loaded.problems];
    if (options.k !== undefined && !(Number.isInteger(options.k) && options.k >= 1 && options.k <= MAX_K)) problems.push(`The result count must be a whole number from 1 to ${MAX_K}, not ${String(options.k)}.`);
    const t = options.notRecordedThreshold;
    if (t !== undefined && !(typeof t === "number" && t >= 0 && t <= 1)) problems.push(`The not-recorded threshold must be a number from 0 to 1, not ${String(t)}.`);
    if (options.mode !== undefined && options.mode !== "hybrid" && options.mode !== "semantic") problems.push(`The ranking must be hybrid or semantic, not ${String(options.mode)}.`);
    const settings = this.manager.retrievalWith(root, options.retrieval);
    problems.push(...settings.problems.map((p) => `Retrieval setting for this run: ${p}.`));
    const registry = await this.cli.registry(root);
    const store = options.index ?? registry.active;
    if (options.index !== undefined && !(options.index in registry.indexes)) problems.push(`${options.index} is not an index of this bundle. It has: ${Object.keys(registry.indexes).join(", ") || "none"}.`);
    if (problems.length || !loaded.set) return { problems };

    const at = options.at ?? new Date();
    const { previous: _previous, ...record } = registry.indexes[store] ?? {};
    const cliVersion = this.cli.cliVersion();
    const header: EvalHeader = {
      ranAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      bundle: root,
      questionFile: loaded.path,
      questionsSha256: loaded.sha256!,
      k: options.k ?? loaded.set.k ?? DEFAULT_K,
      kFrom: options.k !== undefined ? "run" : loaded.set.k !== undefined ? "file" : "default",
      mode: options.mode ?? "hybrid",
      asOf: at.toISOString().replace(/\.\d{3}Z$/, "Z"),
      notRecordedThreshold: t ?? settings.values.similarThreshold,
      notRecordedThresholdFrom: t !== undefined ? "run" : "similarThreshold",
      index: { store, active: store === registry.active, ...record },
      pluginVersion: this.pluginVersion(),
      ...(cliVersion ? { cliVersion } : {}),
      retrieval: settings.settings,
      overrides: settings.applied,
    };
    const search = async (question: string, k: number): Promise<EvalSearch> => {
      const found = await this.cli.searchCurrent(root, question, { limit: k, at, semantic: header.mode === "semantic", retrieval: settings.applied, ...(options.index !== undefined ? { index: options.index } : {}) });
      if ("title" in found) return { failed: problemText(found) ?? found.title };
      return { hits: found.rows.map((row): EvalHit => {
        const own = row.path ? this.manager.get(row.path)?.frontmatter?.id : undefined;
        const old = row.superseded.map((s) => s.hit.cosine).filter((c): c is number => c !== undefined);
        return {
          id: row.hit?.id ?? (typeof own === "string" ? own : ""),
          ...(row.hit?.cosine !== undefined ? { cosine: row.hit.cosine } : {}),
          ...(row.hit?.text !== undefined ? { text: row.hit.text } : {}),
          ...(old.length ? { supersededCosine: Math.max(...old) } : {}),
          ...(row.hit?.context ? { context: row.hit.context } : {}),
          ...(row.related?.some((n) => n.text) ? { related: row.related.flatMap((n) => (n.text ? [n.text] : [])) } : {}),
        };
      }) };
    };
    const outcome = await runEvaluation(loaded.set, search, { header, ...(options.progress ? { progress: options.progress } : {}), ...(options.stopped ? { stopped: options.stopped } : {}) });
    if ("stopped" in outcome) return outcome;
    if ("failed" in outcome) return { failed: `Question ${outcome.failed.question} could not be searched: ${outcome.failed.message}` };
    // Known once a search of an index with a recorded model has asked the binary; never asked for here.
    const binary = await this.cli.binaryModel(root, false);
    if (binary) outcome.run.header.binaryModel = { ...binary };
    if (options.save === false) return { run: outcome.run };
    return { run: outcome.run, file: await this.save(root, outcome.run) };
  }

  private async save(root: string, run: EvalRun): Promise<string> {
    const adapter = this.app.vault.adapter;
    await ensureLocalDir(adapter, root);
    const dir = this.runsPath(root);
    if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
    for (let again = 0; ; again++) {
      const path = `${dir}/${runFileName(run.header.ranAt, run.header.index.store, again)}`;
      if (await adapter.exists(path)) continue;
      await adapter.write(path, serializeRun(run));
      return path;
    }
  }

  /** A bundle's saved runs, the latest first. A file that is not a run is passed over. */
  async runs(root: string): Promise<SavedRun[]> {
    const adapter = this.app.vault.adapter;
    const dir = this.runsPath(root);
    if (!(await adapter.exists(dir))) return [];
    const out: SavedRun[] = [];
    for (const path of (await adapter.list(dir)).files.filter((f) => f.endsWith(".json")).sort()) {
      const run = parseRun(await adapter.read(path));
      if (run) out.push({ name: path.slice(dir.length + 1), path, run });
    }
    // Runs begun in the same second are told apart by the number at the end of the name.
    return out.sort((a, b) => b.run.header.ranAt.localeCompare(a.run.header.ranAt) || b.name.length - a.name.length || b.name.localeCompare(a.name));
  }

  /** Set a second run against a first. */
  compare(a: EvalRun, b: EvalRun): EvalComparison {
    return compareEvaluations(a, b);
  }

  /** Save a report as a note in the bundle's folder, under a name nothing has yet; returns its vault path. */
  async saveNote(root: string, title: string, markdown: string): Promise<string> {
    const base = `${root ? `${root}/` : ""}${title.replace(/[\\/:*?"<>|#^[\]]/g, "-")}`;
    for (let n = 1; ; n++) {
      const path = `${base}${n === 1 ? "" : ` ${n}`}.md`;
      if (this.app.vault.getAbstractFileByPath(path)) continue;
      await this.app.vault.create(path, markdown);
      return path;
    }
  }
}
