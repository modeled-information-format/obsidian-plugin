// What bulk actions on relationship gaps changed, so that they can be undone
// after the panel closes or Obsidian restarts. Kept on this device, outside
// the vault: it holds the text of notes, which must not reach a synced or
// committed file.

import type { App } from "obsidian";

import type { DecisionEntry, RelationshipOp } from "./engine";

/** One bulk action. */
export interface HistoryEntry {
  id: string;
  root: string;
  at: string;
  by: string;
  label: string;
  /** Decisions: what each pair held before (null for nothing), and what the action left there. */
  decisions?: Array<[key: string, before: DecisionEntry | null, after: DecisionEntry | null]>;
}

/** What one note was changed from and to, and the operations that take it back. */
export interface HistoryNote {
  path: string;
  undo: RelationshipOp[];
  before: string;
  after: string;
}

export interface History {
  /** Newest first. */
  list(): Promise<HistoryEntry[]>;
  /** Add an entry, or replace the one with its id. */
  add(entry: HistoryEntry): Promise<void>;
  remove(id: string): Promise<void>;
  addNote(id: string, note: HistoryNote): Promise<void>;
  removeNote(id: string, path: string): Promise<void>;
  notes(id: string): Promise<HistoryNote[]>;
}

/** Actions kept; the oldest goes when another is made. */
export const HISTORY_KEPT = 200;

const newest = (a: HistoryEntry, b: HistoryEntry) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0);

export class MemoryHistory implements History {
  private entries: HistoryEntry[] = [];
  private readonly held = new Map<string, Map<string, HistoryNote>>();
  async list() {
    return [...this.entries];
  }
  async add(entry: HistoryEntry) {
    this.entries = [entry, ...this.entries.filter((e) => e.id !== entry.id)];
    for (const e of this.entries.slice(HISTORY_KEPT)) await this.remove(e.id);
  }
  async remove(id: string) {
    this.entries = this.entries.filter((e) => e.id !== id);
    this.held.delete(id);
  }
  async addNote(id: string, note: HistoryNote) {
    const notes = this.held.get(id) ?? new Map<string, HistoryNote>();
    this.held.set(id, notes.set(note.path, note));
  }
  async removeNote(id: string, path: string) {
    this.held.get(id)?.delete(path);
  }
  async notes(id: string) {
    return [...(this.held.get(id)?.values() ?? [])];
  }
}

const ENTRIES = "entries";
const NOTES = "notes";
const NAME = "mif-gap-history-id";

const done = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error("the undo history could not be read"));
  });

/** In the browser's database. Every vault has its own: the name is kept in the vault's local storage. */
export class StoredHistory implements History {
  private db?: Promise<IDBDatabase>;
  /** Within one second, the later of two actions is still the newer. */
  private seq = 0;

  constructor(private readonly app: App) {}

  private open(): Promise<IDBDatabase> {
    return (this.db ??= (async () => {
      const held: unknown = this.app.loadLocalStorage(NAME);
      const name = typeof held === "string" && held ? held : crypto.randomUUID();
      if (name !== held) this.app.saveLocalStorage(NAME, name);
      const r = window.indexedDB.open(`mif-gap-history-${name}`, 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore(ENTRIES, { keyPath: "id" });
        r.result.createObjectStore(NOTES, { keyPath: ["id", "path"] });
      };
      return done(r);
    })().catch((err: unknown) => {
      this.db = undefined;
      throw err;
    }));
  }

  /** Run `work` in one transaction, and wait until it is committed. */
  private async write(work: (entries: IDBObjectStore, notes: IDBObjectStore) => void): Promise<void> {
    const tx = (await this.open()).transaction([ENTRIES, NOTES], "readwrite");
    const end = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = tx.onerror = () => reject(tx.error ?? new Error("the undo history could not be saved"));
    });
    work(tx.objectStore(ENTRIES), tx.objectStore(NOTES));
    await end;
  }

  private ofEntry(id: string) {
    return IDBKeyRange.bound([id, ""], [id, "￿"]);
  }

  async list() {
    const rows = await done((await this.open()).transaction(ENTRIES).objectStore(ENTRIES).getAll() as IDBRequest<Array<HistoryEntry & { seq: number }>>);
    return rows.sort((a, b) => newest(a, b) || b.seq - a.seq).map(({ seq: _seq, ...e }): HistoryEntry => e);
  }
  async add(entry: HistoryEntry) {
    await this.write((entries) => void entries.put({ ...entry, seq: ++this.seq }));
    for (const e of (await this.list()).slice(HISTORY_KEPT)) await this.remove(e.id);
  }
  async remove(id: string) {
    await this.write((entries, notes) => {
      entries.delete(id);
      notes.delete(this.ofEntry(id));
    });
  }
  async addNote(id: string, note: HistoryNote) {
    await this.write((_, notes) => void notes.put({ ...note, id }));
  }
  async removeNote(id: string, path: string) {
    await this.write((_, notes) => void notes.delete([id, path]));
  }
  async notes(id: string) {
    const rows = await done((await this.open()).transaction(NOTES).objectStore(NOTES).getAll(this.ofEntry(id)) as IDBRequest<HistoryNote[]>);
    return rows.map(({ path, undo, before, after }) => ({ path, undo, before, after }));
  }
}

export const openHistory = (app: App): History => (typeof window !== "undefined" && window.indexedDB ? new StoredHistory(app) : new MemoryHistory());
