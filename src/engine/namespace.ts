// One spelling for a namespace. `semantic/x` and `_semantic/x` are one
// namespace (MIF §10.2). The plugin writes and shows the first, and reads both.
// The visibility prefixes (`_public`, `_shared`, `_local`, `_system`) keep
// their underscore.

const BASE_TYPES = new Set(["semantic", "episodic", "procedural"]);

/** The base type a namespace root is for, in either spelling: `semantic` for `semantic` and `_semantic`. */
export function baseTypeOfRoot(root: string): string | undefined {
  const name = root.startsWith("_") ? root.slice(1) : root;
  return BASE_TYPES.has(name) ? name : undefined;
}

/** The path without the underscore before a base type: `semantic/x` for `_semantic/x`. Any other path is returned as it is. */
export function plainNamespace(path: string): string {
  const root = path.split("/")[0]!;
  return root.startsWith("_") && BASE_TYPES.has(root.slice(1)) ? path.slice(1) : path;
}

/** Whether a namespace is `within` or below it, in either spelling of both. */
export function inNamespace(namespace: string | undefined, within: string): boolean {
  if (namespace === undefined) return false;
  const path = plainNamespace(namespace);
  const above = plainNamespace(within);
  return path === above || path.startsWith(`${above}/`);
}
