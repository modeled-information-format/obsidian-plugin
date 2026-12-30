// The bundles a bundle links to (`linked_bundles` in .mif/config.yaml,
// §5.3.1). Their concepts are only read, so that a relationship into one of
// them can be found and judged. A bundle inside the vault is read through the
// vault; one outside it needs the file system, which only desktop has.

import { FileSystemAdapter, Platform, type App } from "obsidian";

import { isConceptFile, parseMarkdown, type Frontmatter, type LinkedBundleEntry } from "./engine";

export interface LinkedSource {
  name: string;
  /** Its folder as a path from the bundle that links to it. */
  root?: string;
  /** Its folder in the vault, when it is there. */
  folder?: string;
  concepts: Map<string, Frontmatter>;
  /** Every file in it, by path. */
  files: Set<string>;
}

/** What was read of a folder. */
interface Contents {
  concepts: Map<string, Frontmatter>;
  files: Set<string>;
  /** How many files or folders could not be read. */
  unread: number;
}

/** The file system beside the vault. */
export interface Disk {
  /** The vault's folder. */
  base: string;
  fs: typeof import("node:fs/promises");
  path: typeof import("node:path");
}

export function systemDisk(app: App): Disk | undefined {
  const adapter = app.vault.adapter;
  if (!Platform.isDesktopApp || !(adapter instanceof FileSystemAdapter)) return undefined;
  return {
    base: adapter.getBasePath(),
    fs: (window.require("fs") as typeof import("node:fs")).promises,
    path: window.require("path") as Disk["path"],
  };
}

/** A folder that holds no concepts of a bundle: deleted notes, version control, and settings. `.mif` holds files a target can name. */
const isHidden = (name: string): boolean => name.startsWith(".");
const inHidden = (path: string): boolean => path.split("/").slice(0, -1).some(isHidden);
const isSkipped = (name: string): boolean => isHidden(name) && name !== ".mif";

/** Whether a path in a linked bundle can be one of its concepts. */
export const isLinkedConcept = (path: string): boolean => isConceptFile(path) && !inHidden(path);

const URI = /^[A-Za-z][A-Za-z0-9+.-]+:/;

/** The frontmatter of a concept's text, or undefined for a file that has none to read. */
export function frontmatterOf(text: string): Frontmatter | undefined {
  try {
    const fm: unknown = parseMarkdown(text).frontmatter;
    return fm && typeof fm === "object" && !Array.isArray(fm) ? (fm as Frontmatter) : undefined;
  } catch {
    return undefined;
  }
}

/** A path with "." and ".." worked out; one that leaves its start keeps the ".." it needs. */
function normal(path: string): string {
  const out: string[] = [];
  for (const seg of path.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === ".." && out.length && out[out.length - 1] !== "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}

const holds = (folder: string, path: string) => folder === "" || path === folder || path.startsWith(`${folder}/`);

/** The path from one folder of the vault to another. */
function between(from: string, to: string): string {
  const a = from ? from.split("/") : [];
  const b = to ? to.split("/") : [];
  let same = 0;
  while (same < a.length && same < b.length && a[same] === b[same]) same++;
  return [...a.slice(same).map(() => ".."), ...b.slice(same)].join("/");
}

async function readVaultFolder(app: App, folder: string): Promise<Contents> {
  const adapter = app.vault.adapter;
  const out: Contents = { concepts: new Map(), files: new Set(), unread: 0 };
  const walk = async (dir: string): Promise<void> => {
    const listed = await adapter.list(dir);
    for (const file of [...listed.files].sort()) {
      const path = file.slice(folder.length + 1);
      out.files.add(path);
      if (!isLinkedConcept(path)) continue;
      try {
        const fm = frontmatterOf(await adapter.read(file));
        if (fm) out.concepts.set(path, fm);
      } catch {
        out.unread++;
      }
    }
    for (const sub of [...listed.folders].sort()) if (!isSkipped(sub.split("/").pop()!)) await walk(sub);
  };
  await walk(folder);
  return out;
}

async function readDiskFolder(disk: Disk, folder: string): Promise<Contents> {
  const concepts = new Map<string, Frontmatter>();
  const files = new Set<string>();
  let unread = 0;
  const walk = async (dir: string, at: string): Promise<void> => {
    let entries: import("node:fs").Dirent[];
    try {
      entries = await disk.fs.readdir(dir, { withFileTypes: true });
    } catch (err) {
      if (!at) throw err;
      unread++;
      return;
    }
    // A link to a folder is not followed: it can lead back here.
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = at ? `${at}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!isSkipped(e.name)) await walk(disk.path.join(dir, e.name), path);
        continue;
      }
      files.add(path);
      if (isLinkedConcept(path)) {
        try {
          const fm = frontmatterOf(await disk.fs.readFile(disk.path.join(dir, e.name), "utf8"));
          if (fm) concepts.set(path, fm);
        } catch {
          unread++;
        }
      }
    }
  };
  await walk(folder, "");
  return { concepts, files, unread };
}

/**
 * Read the bundles that the one at `root` (a vault folder) links to, in the
 * order declared. One that cannot be read stays in the list without concepts,
 * and `problems` says why. A folder outside the vault is read only if it is
 * one of `allowed`, or in one: the bundle's author wrote the location, and not
 * the person whose disk it is.
 */
export async function readLinkedBundles(app: App, root: string, entries: readonly LinkedBundleEntry[], disk: Disk | undefined, allowed: readonly string[]): Promise<{ sources: LinkedSource[]; problems: string[] }> {
  const sources: LinkedSource[] = [];
  const problems: string[] = [];
  for (const { name, location } of entries) {
    const none = (why: string) => {
      problems.push(`linked bundle '${name}': location ${location} ${why}`);
      sources.push({ name, concepts: new Map(), files: new Set() });
    };
    if (URI.test(location)) {
      none("is a URI, which the plugin does not read; its concepts are not found");
      continue;
    }
    const partly = (unread: number) => {
      if (unread) problems.push(`linked bundle '${name}': ${unread} file${unread === 1 ? "" : "s"} or folder${unread === 1 ? "" : "s"} of ${location} could not be read; a relationship into one of them is reported as missing`);
    };
    try {
      const written = location.replace(/\\/g, "/");
      const absolute = written.startsWith("/") || /^[A-Za-z]:/.test(written);
      let folder = absolute ? undefined : normal(`${root}/${written}`);
      if (folder?.startsWith("..")) folder = undefined;
      let outside: string | undefined;
      if (folder === undefined) {
        if (!disk) {
          none("is outside the vault, which can be read only on desktop; its concepts are not found");
          continue;
        }
        const full = disk.path.resolve(disk.base, root, location);
        const inVault = disk.path.relative(disk.base, full).split(disk.path.sep).join("/");
        if (inVault === "" || (inVault !== ".." && !inVault.startsWith("../") && !disk.path.isAbsolute(inVault))) folder = inVault;
        else outside = full;
      }
      if (folder !== undefined) {
        if (holds(folder, root)) none("is this bundle or a folder that holds it; it is not read");
        else if (!(await app.vault.adapter.exists(folder))) none("is not a folder; its concepts are not found");
        else {
          const { concepts, files, unread } = await readVaultFolder(app, folder);
          partly(unread);
          sources.push({ name, folder, root: between(root, folder), concepts, files });
        }
        continue;
      }
      const permitted = allowed.some((folder) => {
        const from = disk!.path.relative(disk!.path.resolve(folder), outside!);
        return disk!.path.isAbsolute(folder) && from !== ".." && !from.startsWith(`..${disk!.path.sep}`) && !disk!.path.isAbsolute(from);
      });
      if (!permitted) {
        none(`is outside the vault, and Settings → MIF → Linked folders outside the vault does not list ${outside!}; its concepts are not found`);
        continue;
      }
      const stat = await disk!.fs.stat(outside!).catch(() => undefined);
      if (!stat?.isDirectory()) {
        none("is not a folder; its concepts are not found");
        continue;
      }
      const own = await disk!.fs.realpath(disk!.path.join(disk!.base, root));
      const real = await disk!.fs.realpath(outside!);
      const up = disk!.path.relative(real, own);
      if (up === "" || (!up.startsWith("..") && !disk!.path.isAbsolute(up))) {
        none("is this bundle or a folder that holds it; it is not read");
        continue;
      }
      const { concepts, files, unread } = await readDiskFolder(disk!, real);
      partly(unread);
      const from = disk!.path.relative(disk!.path.join(disk!.base, root), outside!);
      sources.push({ name, ...(disk!.path.isAbsolute(from) ? {} : { root: from.split(disk!.path.sep).join("/") }), concepts, files });
    } catch (err) {
      none(`cannot be read (${(err as Error).message}); its concepts are not found`);
    }
  }
  const holders = new Map<string, string>();
  const doubles = new Map<string, number>();
  for (const { name, concepts } of sources) {
    for (const id of new Set([...concepts.values()].map((fm) => (typeof fm.id === "string" ? fm.id.toLowerCase() : "")).filter(Boolean))) {
      const first = holders.get(id);
      if (first === undefined) holders.set(id, name);
      else doubles.set(`${first}\n${name}`, (doubles.get(`${first}\n${name}`) ?? 0) + 1);
    }
  }
  for (const [pair, count] of doubles) {
    const [first, second] = pair.split("\n");
    problems.push(`linked bundles '${first}' and '${second}' both hold ${count} concept${count === 1 ? "" : "s"} with the same id; a relationship by id leads to the one in '${first}'`);
  }
  return { sources, problems };
}
