// The one shape of what this plug-in reads and takes back on trust: record.schema.json beside this module describes
// the rows rows.ts reads and the extension records read.ts emits (the rows behind a step, an action, a part, and a
// trajectory), so the reader's row rule and the walk's record rule are one schema, and a record a hand edited into
// another shape is named by its field out of shape deepest in it.

import type { ErrorObject, ValidateFunction } from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { pointerSegments } from "../../../atif/schema/validate.ts";
import { deepestError } from "../../../shared/ajv.ts";
import { fieldPath } from "../../contract/paths.ts";
import schema from "./record.schema.json" with { type: "json" };

const INDEX = /^\d+$/;
// The keywords whose fault names a property the instance path does not reach: one missing, one past the record.
const NAMED_KEYWORDS: Readonly<Record<string, string>> = {
  required: "missingProperty",
  additionalProperties: "additionalProperty",
};
// The schema is compiled on the first fault asked for, definition by definition, so the CLI starts without it.
let ajv: Ajv2020 | undefined;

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

// The instance path as a field path reads: `entries[0].row.uuid`, with a missing property appended.
function spelled(error: ErrorObject): string {
  const keys = pointerSegments(error.instancePath).map((key) =>
    INDEX.test(key) ? Number(key) : key,
  );
  const named = NAMED_KEYWORDS[error.keyword];
  const missing = named === undefined ? [] : [String(error.params[named])];

  return fieldPath(...keys, ...missing);
}

function said(error: ErrorObject): string {
  if (error.keyword === "required") return "a required property";
  if (error.keyword === "additionalProperties") return "not a field of the record";
  if (error.keyword === "false schema") return "not a field of the record here";
  if (error.keyword === "const") return `must be ${JSON.stringify(error.params.allowedValue)}`;
  if (error.keyword === "enum")
    return `must be one of ${JSON.stringify(error.params.allowedValues)}`;

  return error.message ?? error.keyword;
}

/**
 * The deepest reported field of `value` out of the shape of `definition`, by its name under the schema's `$defs`, as
 * `entries[0].row.uuid: must be string`, or `must be object` of the value itself; nothing when it fits.
 */
export function faultOf(definition: string, value: unknown): string | undefined {
  const validate = validatorOf(definition);
  if (validate(value)) return undefined;

  const error = deepestError(validate.errors);
  if (error === undefined) throw new Error("the validator refused and named no error");

  const field = spelled(error);

  return field === "" ? said(error) : `${field}: ${said(error)}`;
}
