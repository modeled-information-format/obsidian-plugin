// The JSON Schemas that ontologies write for their attributes. They are only
// known at run time, and Obsidian's review rules allow no code generation
// there, so they are interpreted; the schemas of MIF itself are compiled at
// build time (./validate).

import { dereference, validate, type OutputUnit, type Schema } from "@cfworker/json-schema";
import applicator from "ajv/dist/refs/json-schema-2020-12/meta/applicator.json";
import content from "ajv/dist/refs/json-schema-2020-12/meta/content.json";
import core from "ajv/dist/refs/json-schema-2020-12/meta/core.json";
import formatAnnotation from "ajv/dist/refs/json-schema-2020-12/meta/format-annotation.json";
import metaData from "ajv/dist/refs/json-schema-2020-12/meta/meta-data.json";
import unevaluated from "ajv/dist/refs/json-schema-2020-12/meta/unevaluated.json";
import validation from "ajv/dist/refs/json-schema-2020-12/meta/validation.json";
import metaSchema from "ajv/dist/refs/json-schema-2020-12/schema.json";

const DRAFT = "2020-12";
type Lookup = Record<string, Schema | boolean>;

/** The definition of an attribute: a schema, or one property of the schema of an entity type, which a `$ref` in it can lead to. */
export interface AttributeDefinition {
  root: unknown;
  property?: string;
}

/** A value that its definition does not allow; `checked` is false when nobody could tell. */
export interface ValueProblem {
  checked: boolean;
  message: string;
}

/** `dereference` writes into the schema it is given, so it always gets a copy. */
const copy = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** Without `format`: whether this interpreter can use a pattern says nothing about the schema that holds it. */
const withoutFormats = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(withoutFormats)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).filter(([k, v]) => k !== "format" || typeof v !== "string").map(([k, v]) => [k, withoutFormats(v)]))
      : value;

let metaLookup: Lookup | undefined;
/** The schemas of JSON Schema itself: the only ones a `$ref` finds outside its own document. Nothing is fetched. */
function metaSchemas(): Lookup {
  if (!metaLookup) {
    const lookup: Lookup = {};
    for (const s of [metaSchema, core, applicator, unevaluated, validation, metaData, formatAnnotation, content]) dereference(withoutFormats(s) as Schema, lookup);
    metaLookup = lookup;
  }
  return metaLookup;
}

/** The innermost problem, which names what is wrong; the ones around it only say that something in them is. Where one of several forms had to fit, what each asks for. */
function describe(errors: OutputUnit[]): string {
  const choice = errors.findIndex((e) => e.keyword === "anyOf" || e.keyword === "oneOf");
  const last = errors[errors.length - 1];
  if (!last) return "The value does not fit its definition.";
  const place = choice === -1 ? last.instanceLocation : errors[choice]!.instanceLocation;
  const at = place.replace(/^#\/?/, "");
  const forms = choice === -1 ? [] : [...new Set(errors.slice(choice + 1).filter((e) => e.keyword !== "$ref").map((e) => e.error))];
  const text = choice === -1 ? last.error : [errors[choice]!.error, ...(forms.length ? [forms.join(" Or: ")] : [])].join(" ");
  return `${text}${at ? ` (at ${at})` : ""}`;
}

/** Why a schema is not valid JSON Schema, or undefined when it is. */
export function schemaProblem(schema: unknown): string | undefined {
  try {
    const lookup = metaSchemas();
    const out = validate(copy(schema), lookup[metaSchema.$id]!, DRAFT, lookup);
    return out.valid ? undefined : describe(out.errors);
  } catch (err) {
    return (err as Error).message.split("\n")[0]!;
  }
}

/** The same pattern without backslashes that mean nothing, such as in `\-`: other tools allow them, and the interpreter's Unicode mode does not. */
function plainPattern(pattern: string): string {
  let inClass = false;
  return pattern.replace(/\\([\s\S])|[[\]]/g, (whole, escaped: string | undefined) => {
    if (escaped === undefined) {
      inClass = whole === "[";
      return whole;
    }
    return /[\s"#%&',:;<=>@_`~!]/.test(escaped) || (escaped === "-" && !inClass) ? escaped : whole;
  });
}

function withPlainPatterns(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withPlainPatterns);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]): [string, unknown] => {
    if (k === "pattern" && typeof v === "string") return [k, plainPattern(v)];
    if (k === "patternProperties" && v && typeof v === "object") return [k, Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([p, s]) => [plainPattern(p), withPlainPatterns(s)]))];
    return [k, withPlainPatterns(v)];
  }));
}

interface Prepared {
  root: unknown;
  lookup: Lookup;
}
const prepared = new WeakMap<object, Prepared>();

function prepare(root: unknown): Prepared {
  if (typeof root !== "object" || root === null) return { root, lookup: {} };
  let held = prepared.get(root);
  if (!held) {
    const own = withPlainPatterns(root) as object;
    held = { root: own, lookup: dereference(own, { ...metaSchemas() }) };
    prepared.set(root, held);
  }
  return held;
}

/** What is wrong with the value of an attribute, or undefined when its definition allows it. */
export function valueProblem(definition: AttributeDefinition, value: unknown): ValueProblem | undefined {
  try {
    const { root, lookup } = prepare(definition.root);
    const schema = definition.property === undefined ? root : (root as { properties: Record<string, unknown> }).properties[definition.property];
    const out = validate(value, schema as Schema | boolean, DRAFT, lookup);
    return out.valid ? undefined : { checked: true, message: describe(out.errors) };
  } catch (err) {
    // A definition or a value that the interpreter cannot use, such as a `$ref` that leads nowhere.
    return { checked: false, message: (err as Error).message.split("\n")[0]!.slice(0, 200) };
  }
}
