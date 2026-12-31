// The one shape of what this plug-in reads and takes back on trust: record.schema.json beside this module describes
// the rows rows.ts reads and the extension records read.ts emits (the rows behind a step, an action, a part, and a
// trajectory), so the reader's row rule and the walk's record rule are one schema, and a record a hand edited into
// another shape is named by its field out of shape deepest in it.

import type { ErrorObject, ValidateFunction } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import pointer from "json-pointer";
import { deepestError } from "../../../shared/ajv.ts";
import { isJsonObject } from "../../../shared/json.ts";
import { type FieldKey, fieldPath } from "../../contract/walk/paths.ts";
import schema from "./record.schema.json" with { type: "json" };

// The keywords whose fault names a property the instance path does not reach: one missing, one past the record, one
// whose name is out of shape.
const NAMED_KEYWORDS: Readonly<Record<string, string>> = {
  required: "missingProperty",
  additionalProperties: "additionalProperty",
  propertyNames: "propertyName",
};
// The schema is compiled on the first fault asked for, definition by definition, so the CLI starts without it.
let ajv: Ajv2020 | undefined;

/** A field of a value out of the shape the reader wrote, in the field grammar (empty at the root), and what is said of it. */
export interface Fault {
  readonly field: string;
  readonly said: string;
}

// strictRequired is off as in the ATIF validator: the allOf branches require properties their siblings declare;
// strictTuples is off because a compaction's entries are a boundary row and then, at most, its summary row.
function validatorOf(definition: string): ValidateFunction {
  ajv ??= new Ajv2020({ strict: true, strictRequired: false, strictTuples: false }).addSchema(
    schema,
  );
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate === undefined) throw new Error(`record.schema.json has no definition ${definition}`);

  return validate;
}

/**
 * The field `error` names on `value`, in the field grammar: `entries[0].row.uuid`, with the property a keyword
 * names appended. A segment of digits is an index only where the value holds an array there, so an object key of
 * digits keeps its quotes.
 */
export function spelledField(error: ErrorObject, value: unknown): string {
  const keys: FieldKey[] = [];
  let current: unknown = value;
  for (const segment of pointer.parse(error.instancePath)) {
    if (Array.isArray(current)) {
      keys.push(Number(segment));
      current = current[Number(segment)];
      continue;
    }

    keys.push(segment);
    current = isJsonObject(current) ? current[segment] : undefined;
  }
  const named = NAMED_KEYWORDS[error.keyword];
  const missing = named === undefined ? [] : [String(error.params[named])];

  return fieldPath(...keys, ...missing);
}

// What `error` says of its field, in the record grammar's words.
function saidOf(error: ErrorObject): string {
  if (error.keyword === "required") return "a required property";
  if (error.keyword === "additionalProperties") return "not a field of the record";
  if (error.keyword === "false schema") return "not a field of the record here";
  if (error.keyword === "const") return `must be ${JSON.stringify(error.params.allowedValue)}`;
  if (error.keyword === "enum")
    return `must be one of ${JSON.stringify(error.params.allowedValues)}`;

  return error.message ?? error.keyword;
}

/** The fault `error` reports on `value`: the field it names and what is said of it. */
export function errorFault(error: ErrorObject, value: unknown): Fault {
  return { field: spelledField(error, value), said: saidOf(error) };
}

/** The words of a fault: `entries[0].row.uuid: must be string`, or the saying alone at the root. */
export function faultText(fault: Fault): string {
  return fault.field === "" ? fault.said : `${fault.field}: ${fault.said}`;
}

/**
 * The deepest reported field of `value` out of the shape of `definition`, by its name under the schema's `$defs`
 * (`entries[0].row.uuid`, with `must be string` said of it), or the saying alone of the value itself; nothing when it
 * fits.
 */
export function faultOf(definition: string, value: unknown): Fault | undefined {
  const validate = validatorOf(definition);
  if (validate(value)) return undefined;

  const error = deepestError(validate.errors);
  if (error === undefined) return { field: "", said: "does not fit the record" };

  return errorFault(error, value);
}
