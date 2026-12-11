// An API for other plugins and scripts (DataviewJS, Templater, …):
// `app.plugins.plugins.mif.api`. Values are computed live, the same as the
// panels show, and nothing here writes a note. The one thing that writes at
// all is `evaluation.run`, which saves its run in the bundle's device-local
// state unless told not to.

import { compressionState, trustOf, type EvalComparison, type EvalRun, type Level } from "./engine";
import type { Evaluation, EvaluationOptions, EvaluationResult, LoadedQuestions, SavedRun } from "./evaluation";
import type { MifManager } from "./manager";

export interface MifConceptInfo {
  path: string;
  id?: string;
  type?: string;
  namespace?: string;
  /** The ontology entity type the concept declares (`entity.entity_type`). */
  entityType?: string;
  level: Level;
  errors: number;
  warnings: number;
  freshness?: string;
  strength?: number;
  trust?: string;
  compressed: boolean;
}

export interface MifRelation {
  type: string;
  /** Vault path of the other concept, when it resolves. */
  path?: string;
  target: string;
}

/** The retrieval evaluation of a bundle, named by its folder in the vault ("" for the vault itself). */
export interface MifEvaluationApi {
  /** Read and check a bundle's question file (or the one at `file`): its problems, and the questions when there are none. */
  questions(bundle: string, file?: string): Promise<LoadedQuestions>;
  /** Run the questions through search and score them. Desktop only: it searches with mif-cli. */
  run(bundle: string, options?: EvaluationOptions): Promise<EvaluationResult>;
  /** The runs saved on this device, the latest first. */
  runs(bundle: string): Promise<SavedRun[]>;
  /** The second run set against the first. */
  compare(a: EvalRun, b: EvalRun): EvalComparison;
}

export class MifApi {
  readonly version = 1;
  /** Present when the plugin was given its evaluation; absent in a bare test double. */
  readonly evaluation?: MifEvaluationApi;

  constructor(private readonly manager: MifManager, evaluation?: Evaluation) {
    if (evaluation) {
      this.evaluation = {
        questions: (bundle, file) => evaluation.questions(bundle, file),
        run: (bundle, options) => evaluation.evaluate(bundle, options),
        runs: (bundle) => evaluation.runs(bundle),
        compare: (a, b) => evaluation.compare(a, b),
      };
    }
  }

  /** MIF facts about one note, or undefined when it is not a concept in a bundle. */
  concept(path: string): MifConceptInfo | undefined {
    const a = this.manager.get(path);
    if (!a?.isConcept) return undefined;
    const fm = a.frontmatter ?? {};
    const f = this.manager.freshnessOf(path);
    return {
      path,
      id: typeof fm.id === "string" ? fm.id : undefined,
      type: typeof fm.type === "string" ? fm.type : undefined,
      namespace: typeof fm.namespace === "string" ? fm.namespace : undefined,
      entityType: fm.entity && typeof fm.entity === "object" && typeof (fm.entity as Record<string, unknown>).entity_type === "string" ? ((fm.entity as Record<string, unknown>).entity_type as string) : undefined,
      level: a.level,
      errors: a.diagnostics.filter((d) => d.severity === "error").length,
      warnings: a.diagnostics.filter((d) => d.severity === "warning").length,
      freshness: f?.state,
      strength: f?.strength,
      trust: trustOf(a.frontmatter),
      compressed: compressionState(a.frontmatter).compressed,
    };
  }

  /** Every concept the plugin knows, sorted by path. */
  concepts(): MifConceptInfo[] {
    return this.manager.all().map((a) => this.concept(a.path)).filter((c): c is MifConceptInfo => !!c);
  }

  /** Outgoing and incoming typed relationships of a note. */
  relations(path: string): { outgoing: MifRelation[]; incoming: MifRelation[] } {
    const ctx = this.manager.indexFor(path);
    if (!ctx) return { outgoing: [], incoming: [] };
    const vault = (p: string | undefined) => (p === undefined ? undefined : this.manager.toVaultPath(ctx.info.root, p));
    return {
      outgoing: (ctx.index.outgoing.get(ctx.bundlePath) ?? []).map((e) => ({ type: e.type, target: e.target, path: vault(e.resolved) })),
      incoming: (ctx.index.incoming.get(ctx.bundlePath) ?? []).map((e) => ({ type: e.type, target: e.target, path: vault(e.from) })),
    };
  }

  /** The JSON-LD projection of a note (a copy), when it has one. */
  jsonld(path: string): Record<string, unknown> | undefined {
    const j = this.manager.get(path)?.jsonld;
    return j ? structuredClone(j) : undefined;
  }
}
