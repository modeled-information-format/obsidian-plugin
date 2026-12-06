// Nested frontmatter in Obsidian's own search. `[property:value]` looks at
// top-level properties only; with this on, a dotted name reaches inside:
// `[provenance.trustLevel:user_stated]`, `[citations.title:workflow]`,
// `[entity.family]`. Search, embedded `query` blocks and the graph's colour
// groups all read the same matcher, so all of them gain it.
//
// Obsidian has no API for this. The matcher's class is reached by compiling
// one throwaway `query` block, and one method on it is wrapped. It is off unless the
// user turns it on, and anything unexpected leaves search untouched.

import { Component, MarkdownRenderer, type App } from "obsidian";

import { nestedValues } from "./engine";

interface SearchInput {
  strings: Record<string, unknown>;
  cache?: { frontmatter?: Record<string, unknown> } | null;
  cloneForPropertyContent(value: unknown): SearchInput;
}
interface Matcher {
  match(input: SearchInput): unknown;
  text?: unknown;
  key?: Matcher;
  value?: Matcher | null;
  matchers?: Matcher[];
  matcher?: Matcher;
}
type PropertyMatch = { properties: Array<{ key: string; pos?: [number, number] }> };

const PROBE = "mif-nested-probe";

/** The matcher for `[name]` or `[name:value]` inside a compiled query. */
function findPropertyMatcher(root: unknown, depth = 0): Matcher | undefined {
  if (!root || typeof root !== "object" || depth > 6) return undefined;
  const m = root as Matcher;
  if (typeof m.match === "function" && m.key && typeof m.key === "object" && "value" in m) return m;
  for (const child of [m.matcher, ...(Array.isArray(m.matchers) ? m.matchers : [])]) {
    const found = findPropertyMatcher(child, depth + 1);
    if (found) return found;
  }
  return undefined;
}

const scalar = (v: unknown): v is string | number | boolean => v !== null && typeof v !== "object";

/**
 * A result row prints the whole top-level value, which for an object is
 * "[object Object]". Give the value the text to print instead: each path asked
 * about and what it holds. The property is not enumerable, so nothing that
 * lists, copies or saves the value sees it, and while Obsidian's own matcher
 * runs the value reads as it always did, so a plain `[entity:x]` finds what
 * it found before.
 */
const parts = new WeakMap<object, Map<string, string>>();
let plain = false;

/** Add what one path holds to a value's text; returns where that part starts in it. */
function label(target: unknown, name: string, held: string): number {
  if (target === null || typeof target !== "object") return 0;
  let mine = parts.get(target);
  if (!mine) {
    mine = new Map();
    parts.set(target, mine);
    const shown = mine;
    try {
      Object.defineProperty(target, "toString", { value: () => (plain ? "[object Object]" : [...shown.values()].join(" \u00b7 ")), enumerable: false, configurable: true, writable: true });
    } catch {
      // A frozen value keeps Obsidian's own text.
    }
  }
  // A path keeps its place, so the positions given for an earlier condition on the same value stay right.
  // Names differing only in case are one path.
  const id = name.toLowerCase();
  mine.set(id, `${name}: ${held}`);
  let start = 0;
  for (const [k, v] of mine) {
    if (k === id) break;
    start += v.length + 3;
  }
  return start + name.length + 2;
}

const heldAt = (from: unknown, rest: string[]) => nestedValues(from, rest).filter(scalar).join(", ") || "\u2014";

/** Label a top-level value (each item of a list) for a path; returns where the path's values start in an object's text. */
function describe(top: unknown, rest: string[]): number {
  const name = rest.join(".");
  if (Array.isArray(top)) {
    for (const item of top) label(item, name, heldAt(item, rest));
    return 0;
  }
  return label(top, name, heldAt(top, rest));
}

/** Run Obsidian's own matcher with nested values reading as they do without this patch. */
export function asObsidian<T>(run: () => T): T {
  plain = true;
  try {
    return run();
  } finally {
    plain = false;
  }
}

/**
 * What a dotted property query matches in one note: the top-level key, when
 * the path below it leads to a value the query's own value matcher accepts,
 * with where in the row's text the match is. `undefined` leaves the answer to
 * Obsidian.
 */
export function matchNested(matcher: Matcher, input: SearchInput): PropertyMatch | null | undefined {
  const name = matcher.key?.text;
  if (typeof name !== "string" || !name.includes(".")) return undefined;
  if (!Object.hasOwn(input.strings, "content")) return undefined;
  const fm = input.cache?.frontmatter;
  if (!fm) return null;
  const [top, ...rest] = name.split(".").map((s) => s.trim()).filter(Boolean);
  if (top === undefined || !rest.length) return undefined;
  const key = Object.keys(fm).find((k) => k.toLowerCase() === top.toLowerCase());
  if (key === undefined) return null;
  const held = fm[key];
  const values = nestedValues(held, rest);
  if (!values.length) return null;
  if (matcher.value === null || matcher.value === undefined) {
    describe(held, rest);
    return { properties: [{ key }] };
  }
  const found: Array<[number, number]> = [];
  let hit = false;
  // Where each value starts among the path's values in the row's text.
  let offset = 0;
  for (const v of values.filter(scalar)) {
    const got = matcher.value.match(input.cloneForPropertyContent(v)) as { content?: unknown } | null | undefined;
    if (got && got.content) {
      hit = true;
      if (!Array.isArray(held) && Array.isArray(got.content)) {
        for (const pos of got.content as unknown[]) {
          if (Array.isArray(pos) && typeof pos[0] === "number" && typeof pos[1] === "number") found.push([offset + pos[0], offset + pos[1]]);
        }
      }
    }
    offset += String(v).length + 2;
  }
  if (!hit) return null;
  const start = describe(held, rest);
  return { properties: found.length ? found.map(([a, b]): { key: string; pos: [number, number] } => ({ key, pos: [start + a, start + b] })) : [{ key }] };
}

export class NestedSearch {
  private proto?: Matcher;
  private original?: Matcher["match"];
  private wrapper?: Matcher["match"];
  /** Switched off when the patch is taken off while another plugin's wrapper sits on top of it: then it only passes through. */
  private gate?: { live: boolean };

  constructor(private readonly app: App, private readonly log: (event: string, detail?: Record<string, unknown>) => void) {}

  get installed(): boolean {
    return this.original !== undefined;
  }

  /** Turn the patch on or off. Returns whether it is now in the state asked for. */
  async set(on: boolean): Promise<boolean> {
    if (!on) {
      this.remove();
      return true;
    }
    if (this.installed) return true;
    try {
      const proto = this.probe();
      if (!proto || typeof proto.match !== "function" || proto.match.length !== 1) {
        this.log("nested-search", { installed: false, reason: "matcher not found" });
        return false;
      }
      // Read as a plain function: it is called with the matcher as `this` below, and put back as it was.
      const original: Matcher["match"] = Reflect.get(proto, "match");
      this.proto = proto;
      this.original = original;
      const log = this.log;
      const gate = { live: true };
      const wrapper = function (this: Matcher, input: SearchInput) {
        if (!gate.live) return original.call(this, input);
        // A top-level property whose own name has a dot in it still matches as before.
        const usual = asObsidian(() => original.call(this, input));
        if (usual) return usual;
        try {
          const nested = matchNested(this, input);
          return nested === undefined ? usual : nested;
        } catch (err) {
          log("nested-search-error", { message: (err as Error).message });
          return usual;
        }
      };
      proto.match = wrapper;
      this.wrapper = wrapper;
      this.gate = gate;
      this.log("nested-search", { installed: true });
      return true;
    } catch (err) {
      this.log("nested-search", { installed: false, reason: (err as Error).message });
      this.remove();
      return false;
    }
  }

  remove(): void {
    // Put the original back only where this wrapper is still the one in place: a patch another plugin laid over it stays.
    if (this.proto && this.original && Reflect.get(this.proto, "match") === this.wrapper) this.proto.match = this.original;
    if (this.gate) this.gate.live = false;
    this.gate = undefined;
    this.proto = undefined;
    this.original = undefined;
    this.wrapper = undefined;
  }

  /**
   * Compile `[probe]` the way a note's `query` block is compiled, and take the
   * prototype of its matcher. Obsidian builds those blocks in its own
   * post-processing step, which `MarkdownRenderer.render` leaves out.
   */
  private probe(): Matcher | undefined {
    const post: unknown = Reflect.get(MarkdownRenderer, "postProcess");
    if (typeof post !== "function") return undefined;
    const holder = new Component();
    const el = createDiv();
    el.createEl("pre").createEl("code", { cls: "language-query", text: `[${PROBE}]` });
    const made: unknown[] = [];
    try {
      holder.load();
      try {
        Reflect.apply(post, MarkdownRenderer, [this.app, {
          docId: PROBE, sourcePath: "", promises: [], el, containerEl: el, displayMode: true, getSectionInfo: () => null,
          addChild: (child: Component) => {
            made.push(child);
            holder.addChild(child);
          },
        }]);
      } catch (err) {
        // The block is built first; another plugin's post-processor failing afterwards does not undo that.
        this.log("nested-search-probe", { message: (err as Error).message });
      }
      for (const child of made) {
        const found = findPropertyMatcher((child as { searchQuery?: { matcher?: unknown } }).searchQuery?.matcher);
        if (found) return Object.getPrototypeOf(found) as Matcher;
      }
      return undefined;
    } finally {
      // Unloading stops the search the block started.
      holder.unload();
      el.remove();
    }
  }
}
