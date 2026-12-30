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

async function readVaultFolder(app: App, folder: string): Promise<Map<string, Frontmatter>> {
  const adapter = app.vault.adapter;
  const out = new Map<string, Frontmatter>();
  const walk = async (dir: string): Promise<void> => {
    const listed = await adapter.list(dir);
    for (const file of [...listed.files].sort()) {
      if (!isConceptFile(file)) continue;
      const fm = frontmatterOf(await adapter.read(file));
      if (fm) out.set(file.slice(folder.length + 1), fm);
    }
    for (const sub of [...listed.folders].sort()) await walk(sub);
  };
  await walk(folder);
  return out;
}

async function readDiskFolder(disk: Disk, folder: string): Promise<{ concepts: Map<string, Frontmatter>; unread: number }> {
  const concepts = new Map<string, Frontmatter>();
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
      if (e.isDirectory()) await walk(disk.path.join(dir, e.name), path);
      else if (isConceptFile(path)) {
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
  return { concepts, unread };
}

/**
 * Read the bundles that the one at `root` (a vault folder) links to, in the
 * order declared. One that cannot be read stays in the list without concepts,
 * and `problems` says why.
 */
export async function readLinkedBundles(app: App, root: string, entries: readonly LinkedBundleEntry[], disk: Disk | undefined): Promise<{ sources: LinkedSource[]; problems: string[] }> {
  const sources: LinkedSource[] = [];
  const problems: string[] = [];
  for (const { name, location } of entries) {
    const none = (why: string) => {
      problems.push(`linked bundle '${name}': location ${location} ${why}`);
      sources.push({ name, concepts: new Map() });
    };
    if (URI.test(location)) {
      none("is a URI, which the plugin does not read; its concepts are not found");
      continue;
    }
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
        else sources.push({ name, folder, root: between(root, folder), concepts: await readVaultFolder(app, folder) });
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
      const { concepts, unread } = await readDiskFolder(disk!, real);
      if (unread) problems.push(`linked bundle '${name}': ${unread} file${unread === 1 ? "" : "s"} or folder${unread === 1 ? "" : "s"} of ${location} could not be read; a relationship into one of them is reported as missing`);
      const from = disk!.path.relative(disk!.path.join(disk!.base, root), outside!);
      sources.push({ name, ...(disk!.path.isAbsolute(from) ? {} : { root: from.split(disk!.path.sep).join("/") }), concepts });
    } catch (err) {
      none(`cannot be read (${(err as Error).message}); its concepts are not found`);
    }
  }
  return { sources, problems };
}
