// A bundle's device-local state: files under <bundle>/.mif/local/ that hold
// what this device knows and can lose, never what the bundle says. The folder
// gets a .gitignore holding `*` when it is created, so a vault under git does
// not track it without anybody configuring anything. Deleting the folder
// loses only that state. It is a dot-folder, so everything goes through the
// vault adapter.

/** The part of Obsidian's DataAdapter this needs. */
export interface LocalAdapter {
  exists(path: string): Promise<boolean>;
  read(path: string): Promise<string>;
  write(path: string, data: string): Promise<void>;
  mkdir(path: string): Promise<void>;
}

/** Bundle-relative folder of device-local state. */
export const LOCAL_DIR = ".mif/local";

/** Vault path of a bundle's local-state folder, or of a file in it. */
export const localPath = (root: string, name?: string): string => `${root ? `${root}/` : ""}${LOCAL_DIR}${name ? `/${name}` : ""}`;

/** Make the folder if it is not there, with its .gitignore; returns its vault path. */
export async function ensureLocalDir(adapter: LocalAdapter, root: string): Promise<string> {
  const dir = localPath(root);
  if (await adapter.exists(dir)) return dir;
  const mif = dir.slice(0, -"/local".length);
  if (!(await adapter.exists(mif))) await adapter.mkdir(mif);
  await adapter.mkdir(dir);
  // Written with the folder only: a .gitignore somebody removed since is theirs to leave out.
  await adapter.write(`${dir}/.gitignore`, "*\n");
  return dir;
}

/** A local-state file's text, or undefined when there is none. */
export async function readLocalFile(adapter: LocalAdapter, root: string, name: string): Promise<string | undefined> {
  const path = localPath(root, name);
  return (await adapter.exists(path)) ? adapter.read(path) : undefined;
}

export async function writeLocalFile(adapter: LocalAdapter, root: string, name: string, text: string): Promise<void> {
  await ensureLocalDir(adapter, root);
  await adapter.write(localPath(root, name), text);
}
