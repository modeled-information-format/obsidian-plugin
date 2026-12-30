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

let metaLookup: Lookup | undefined;
/** The schemas of JSON Schema itself: the only ones a `$ref` finds outside its own document. Nothing is fetched. */
function metaSchemas(): Lookup {
  if (!metaLookup) {
    const lookup: Lookup = {};
    for (const s of [metaSchema, core, applicator, unevaluated, validation, metaData, formatAnnotation, content]) dereference(copy(s) as unknown as Schema, lookup);
    metaLookup = lookup;
  }
  return metaLookup;
}

/** The innermost problem, which names what is wrong; the ones around it only say that something in them is. */
function describe(errors: OutputUnit[]): string {
  const last = errors[errors.length - 1];
  if (!last) return "The value does not fit its definition.";
  const at = last.instanceLocation.replace(/^#\/?/, "");
  return `${last.error}${at ? ` (at ${at})` : ""}`;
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

interface Prepared {
  root: unknown;
  lookup: Lookup;
}
const prepared = new WeakMap<object, Prepared>();

function prepare(root: unknown): Prepared {
  if (typeof root !== "object" || root === null) return { root, lookup: {} };
  let held = prepared.get(root);
  if (!held) {
    const own = copy(root);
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
