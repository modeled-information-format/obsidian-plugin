// Each bundle's access file, <bundle>/.mif/local/access.json: read once when
// the bundle loads, changed in memory, and written back in batches. Nothing
// here decides whether access is tracked; a caller that does not record
// never causes a write, and no file or folder is made until something is
// recorded.

import { ACCESS_FILE, foldAccess, parseAccess, recordAccess, serializeAccess, type AccessEntry, type AccessLog } from "./engine";
import { localPath, readLocalFile, writeLocalFile, type LocalAdapter } from "./localState";

/** How long after the first unsaved change the files are written. */
export const ACCESS_FLUSH_MS = 10_000;

export interface AccessSummary {
  /** Vault path of the bundle's access file, whether or not it exists yet. */
  file: string;
  /** Concepts with access data. */
  concepts: number;
  /** Why the file is not used, when it could not be read. */
  problem?: string;
}

export class AccessStore {
  private logs = new Map<string, AccessLog>();
  /** Bundles whose file could not be read: left alone, never overwritten. */
  private failed = new Map<string, string>();
  /** Bundles whose file was there when it was last read or written. */
  private onDisk = new Set<string>();
  /** Concepts changed since the last write, by bundle: counted as read, or merged from a record kept elsewhere. */
  private dirty = new Map<string, Map<string, "read" | "fold">>();
  /** Bundles whose last write did not succeed: the file does not hold what the log does. */
  private unwritten = new Set<string>();
  private timer = 0;
  private writing: Promise<void> = Promise.resolve();

  constructor(private readonly adapter: () => LocalAdapter, private readonly debug: (event: string, detail?: Record<string, unknown>) => void = () => undefined) {}

  /**
   * Read every bundle's file afresh. What was counted and not yet written
   * is written first, so that a reload loses no read. A file somebody
   * deleted comes back holding only those reads, as it would at the next
   * write without a reload.
   */
  async load(roots: readonly string[]): Promise<void> {
    if (this.dirty.size) await this.flush();
    window.clearTimeout(this.timer);
    this.timer = 0;
    await this.writing;
    const logs = new Map<string, AccessLog>();
    const failed = new Map<string, string>();
    const onDisk = new Set<string>();
    for (const root of roots) {
      try {
        const text = await readLocalFile(this.adapter(), root, ACCESS_FILE);
        if (text !== undefined) onDisk.add(root);
        logs.set(root, text === undefined ? new Map<string, AccessEntry>() : parseAccess(text));
      } catch (err) {
        failed.set(root, `${localPath(root, ACCESS_FILE)} could not be read, so access is not recorded for this bundle: ${(err as Error).message}`);
        this.debug("access-read-error", { root, message: (err as Error).message });
      }
    }
    this.logs = logs;
    this.failed = failed;
    this.onDisk = onDisk;
    this.dirty = new Map();
    this.unwritten = new Set();
  }

  entry(root: string, key: string): AccessEntry | undefined {
    return this.logs.get(root)?.get(key);
  }

  summary(root: string): AccessSummary {
    const problem = this.failed.get(root);
    return { file: localPath(root, ACCESS_FILE), concepts: this.logs.get(root)?.size ?? 0, ...(problem ? { problem } : {}) };
  }

  /**
   * Whether what was recorded or merged for a bundle is in its file: the
   * file could be read, and the last write of it succeeded. Asked after
   * `flush`, before anything is done that relies on the file holding it.
   */
  saved(root: string): boolean {
    return !this.failed.has(root) && !this.unwritten.has(root);
  }

  /** Count one read; false when it was counted less than an hour ago, or the bundle's file cannot be used. */
  record(root: string, key: string, now: Date): boolean {
    const log = this.logFor(root);
    if (!log || !recordAccess(log, key, now)) return false;
    this.changed(root, key, "read");
    return true;
  }

  /** Merge a record of the concept from elsewhere (a note's own fields): larger count, later time. */
  fold(root: string, key: string, from: { count?: number; last?: string }): boolean {
    const log = this.logFor(root);
    if (!log || !foldAccess(log, key, from)) return false;
    this.changed(root, key, "fold");
    return true;
  }

  private logFor(root: string): AccessLog | undefined {
    if (this.failed.has(root)) return undefined;
    let log = this.logs.get(root);
    if (!log) this.logs.set(root, (log = new Map<string, AccessEntry>()));
    return log;
  }

  private changed(root: string, key: string, how: "read" | "fold"): void {
    const keys = this.dirty.get(root) ?? new Map<string, "read" | "fold">();
    if (keys.get(key) !== "fold") keys.set(key, how);
    this.dirty.set(root, keys);
    // One write for everything read in the window, not one for each read.
    if (!this.timer) this.timer = window.setTimeout(() => void this.flush(), ACCESS_FLUSH_MS);
  }

  /** Write every bundle's unsaved changes now. */
  flush(): Promise<void> {
    window.clearTimeout(this.timer);
    this.timer = 0;
    const next = this.writing.then(() => this.write());
    this.writing = next.catch(() => undefined);
    return next;
  }

  private async write(): Promise<void> {
    const dirty = this.dirty;
    this.dirty = new Map();
    for (const [root, keys] of dirty) {
      const log = this.logs.get(root);
      if (!log) continue;
      try {
        const adapter = this.adapter();
        // The file was deleted since it was read: what it held is gone, and only what happened since is kept.
        if (this.onDisk.has(root) && !(await adapter.exists(localPath(root, ACCESS_FILE)))) {
          for (const key of [...log.keys()]) {
            const how = keys.get(key);
            if (!how) log.delete(key);
            else if (how === "read") log.set(key, { count: 1, last: log.get(key)!.last });
          }
        }
        await writeLocalFile(adapter, root, ACCESS_FILE, serializeAccess(log));
        this.onDisk.add(root);
        this.unwritten.delete(root);
      } catch (err) {
        this.unwritten.add(root);
        // Still unsaved: the next write tries these again, with whatever changed since.
        const again = this.dirty.get(root) ?? new Map<string, "read" | "fold">();
        for (const [key, how] of keys) if (again.get(key) !== "fold") again.set(key, how);
        this.dirty.set(root, again);
        this.debug("access-write-error", { root, message: (err as Error).message });
      }
    }
  }

  /** The plugin is unloading: write what is unsaved. */
  dispose(): Promise<void> {
    return this.dirty.size ? this.flush() : this.writing;
  }
}
