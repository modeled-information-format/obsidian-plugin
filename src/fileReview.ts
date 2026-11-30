// Review of what agents write straight into files, past the MCP server. Such a
// note says it is agent_inferred and gives itself a trust level, so nothing
// asks the user. Which notes are known is kept for each bundle in
// .mif/agent-review.json: ids, and no text. A note that is not in it is new.

import type { App } from "obsidian";

import { isoSeconds } from "./engine";
import type { FileAnalysis, MifManager } from "./manager";

export const REVIEW_FILE = ".mif/agent-review.json";

/** "before": it was there when review began. "reviewed": the user has seen to it. */
type Known = "before" | "reviewed";

export interface ReviewState {
  since: string;
  known: Map<string, Known>;
}

/** Throws on a file it cannot read, so that it is never overwritten with less than it held. */
export function parseReview(text: string): ReviewState {
  const raw = JSON.parse(text) as { version?: unknown; since?: unknown; known?: unknown };
  if (raw?.version !== 1 || typeof raw.since !== "string" || typeof raw.known !== "object" || raw.known === null || Array.isArray(raw.known)) throw new Error("not a version 1 review file");
  const known = new Map<string, Known>();
  for (const [id, k] of Object.entries(raw.known as Record<string, unknown>)) {
    if (k !== "before" && k !== "reviewed") throw new Error(`the entry for ${id} is not one`);
    known.set(id, k);
  }
  return { since: raw.since, known };
}

/** Sorted, one to a line, so that two people's reviews merge. */
export function serializeReview(s: ReviewState): string {
  const rows = [...s.known].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([id, k]) => `    ${JSON.stringify(id)}: ${JSON.stringify(k)}`);
  return `{\n  "version": 1,\n  "since": ${JSON.stringify(s.since)},\n  "known": {${rows.length ? `\n${rows.join(",\n")}\n  ` : ""}}\n}\n`;
}

const provenance = (a: FileAnalysis) => {
  const p = a.isConcept ? a.frontmatter?.provenance : undefined;
  return p && typeof p === "object" ? (p as Record<string, unknown>) : undefined;
};
const byAgent = (a: FileAnalysis) => provenance(a)?.sourceType === "agent_inferred";

export class FileReview {
  private readonly states = new Map<string, ReviewState>();
  private readonly failed = new Map<string, string>();
  /** Files are read, changed, and written one at a time. */
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly app: App, private readonly manager: MifManager, private readonly on: () => boolean) {}

  private file(root: string): string {
    return `${root ? `${root}/` : ""}${REVIEW_FILE}`;
  }

  /** A note is known by its id, wherever it moves; one without an id, by its place. */
  private key(a: FileAnalysis): string {
    const id = a.frontmatter?.id;
    return typeof id === "string" && id ? id.toLowerCase() : `path:${this.manager.toBundlePath(a.root, a.path)}`;
  }

  private serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.queue.then(work);
    this.queue = next.catch(() => undefined);
    return next;
  }

  private async read(root: string): Promise<ReviewState | undefined> {
    const { adapter } = this.app.vault;
    const file = this.file(root);
    return (await adapter.exists(file)) ? parseReview(await adapter.read(file)) : undefined;
  }

  private async write(root: string, state: ReviewState): Promise<void> {
    const { adapter } = this.app.vault;
    const dir = `${root ? `${root}/` : ""}.mif`;
    if (!(await adapter.exists(dir))) await adapter.mkdir(dir);
    await adapter.write(this.file(root), serializeReview(state));
  }

  /**
   * Read what each bundle knows. A bundle that has no record gets one, of
   * every agent-written note it has now: review begins with the next. Only
   * once the notes have been read: a note not yet read would be new later.
   */
  load(): Promise<void> {
    return this.serial(async () => {
      this.states.clear();
      this.failed.clear();
      if (!this.on()) return;
      for (const root of this.manager.bundleRoots()) {
        try {
          let state = await this.read(root);
          if (!state) {
            const known = this.manager.all().filter((a) => a.root === root && byAgent(a)).map((a): [string, Known] => [this.key(a), "before"]);
            state = { since: isoSeconds(new Date()), known: new Map(known) };
            await this.write(root, state);
          }
          this.states.set(root, state);
        } catch (err) {
          this.failed.set(root, `${this.file(root)} could not be read, so the notes agents write there are not listed: ${(err as Error).message}`);
        }
      }
      this.manager.trigger("changed", null);
    });
  }

  /** How many notes say an agent wrote them. */
  written(): number {
    return this.manager.all().filter(byAgent).length;
  }

  problems(): string[] {
    return this.on() ? [...this.failed.values()] : [];
  }

  /** Notes an agent wrote since review began, and nobody has seen to. */
  pending(): FileAnalysis[] {
    if (!this.on() || !this.states.size) return [];
    return this.manager.all().filter((a) => {
      const state = this.states.get(a.root);
      return !!state && byAgent(a) && !state.known.has(this.key(a));
    });
  }

  /** The user has seen to these notes. What another device recorded meanwhile is kept. */
  settle(paths: string[]): Promise<boolean> {
    return this.serial(async () => {
      if (!this.on()) return false;
      const byRoot = new Map<string, string[]>();
      for (const path of paths) {
        const a = this.manager.get(path);
        if (a && this.states.has(a.root)) byRoot.set(a.root, [...(byRoot.get(a.root) ?? []), this.key(a)]);
      }
      for (const [root, keys] of byRoot) {
        const mine = this.states.get(root)!;
        const held = (await this.read(root)) ?? mine;
        const state: ReviewState = { since: held.since, known: new Map([...mine.known, ...held.known, ...keys.map((k): [string, Known] => [k, "reviewed"])]) };
        await this.write(root, state);
        this.states.set(root, state);
      }
      this.manager.trigger("changed", null);
      return byRoot.size > 0;
    });
  }
}
