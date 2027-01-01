// The shape of what the reader retains under verbatim's namespace, as one JSON schema the walk holds every retained
// record to before anything dereferences it: a step's record is its row's columns and its payload as the `.proto`
// decodes it, a header's the trajectory row, the decoded metadata, and the side tables. The payload and metadata
// schemas are generated from the proto descriptor the codecs decode by, field for field, so they say exactly what
// the decoder emits: proto names, enums by name without the zero the wire drops, 64-bit counts as decimal text,
// bytes as base64, one key per oneof naming the member set, and nothing else.

import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import { Result } from "effect";
import protobuf from "protobufjs";
import { deepestError } from "../../../shared/ajv.ts";
import type { JsonObject } from "../../../shared/json.ts";
import { encodable } from "../../contract/walk/walk.ts";
import {
  BLOB_COLUMNS,
  type ConversationHeader,
  SIDE_TABLES,
  SIZED_TABLE,
  type StoredStep,
} from "../harness/records.ts";
import { isCanonicalBase64 } from "../session/util.ts";
import { protoRoot } from "./schema.ts";

const SCHEMA_ID = "verbatim:antigravity-record";
const STEP_MESSAGE = "gemini_coder.Step";
const METADATA_MESSAGE = "exa.cortex_pb.CortexTrajectoryMetadata";
const STEP_RECORD = "StepRecord";
const HEADER_RECORD = "HeaderRecord";

// What the decoder gives for each scalar: 32-bit integers as numbers within their range, 64-bit ones as decimal
// text within the wire's range (the pattern spells a decimal, the format bounds it), bytes as base64, strings as
// they are; every number is one the store's encodings give back as given.
const INT32: JsonObject = {
  type: "integer",
  minimum: -(2 ** 31),
  maximum: 2 ** 31 - 1,
  exact: true,
};
const UINT32: JsonObject = { type: "integer", minimum: 0, maximum: 2 ** 32 - 1, exact: true };
// A decimal with one spelling per value: no leading zero, and no negative zero, which the wire has no bit for.
const DECIMAL = /^(0|-?[1-9][0-9]*)$/;
const INT64_MIN = -(2n ** 63n);
const INT64_MAX = 2n ** 63n - 1n;
const UINT64_MAX = 2n ** 64n - 1n;
const INT64: JsonObject = { type: "string", pattern: DECIMAL.source, format: "int64" };
const UINT64: JsonObject = { type: "string", pattern: "^(0|[1-9][0-9]*)$", format: "uint64" };
const FLOAT: JsonObject = { type: "number", exact: true };
const TEXT: JsonObject = { type: "string", format: "well-formed" };
const BYTES: JsonObject = { type: "string", format: "canonical-base64" };
const BOOLEAN: JsonObject = { type: "boolean" };
const SCALARS: Readonly<Record<string, JsonObject>> = {
  int32: INT32,
  sint32: INT32,
  sfixed32: INT32,
  uint32: UINT32,
  fixed32: UINT32,
  int64: INT64,
  sint64: INT64,
  sfixed64: INT64,
  uint64: UINT64,
  fixed64: UINT64,
  float: FLOAT,
  double: FLOAT,
  bool: BOOLEAN,
  string: TEXT,
  bytes: BYTES,
};

/** A SQLite INTEGER column as a record spells it: a whole number node:sqlite binds and reads back exactly. */
const INTEGER_COLUMN: JsonObject = { type: "integer", exact: true };

function record(properties: JsonObject, required: readonly string[]): JsonObject {
  return { type: "object", properties, required: [...required], additionalProperties: false };
}

function list(items: JsonObject): JsonObject {
  return { type: "array", items };
}

// An enum field as the decoder emits it: one of its names less the zero the wire drops; one with no other name
// is never emitted, so no value fits it.
function enumSchema(type: protobuf.Enum): JsonObject {
  const names = Object.entries(type.valuesById)
    .filter(([number]) => Number(number) !== 0)
    .map(([, name]) => name);

  return names.length === 0 ? { not: {} } : { type: "string", enum: names };
}

function singleSchema(
  resolved: protobuf.Type | protobuf.Enum | null,
  scalar: JsonObject,
  defs: Map<string, JsonObject>,
): JsonObject {
  if (resolved instanceof protobuf.Enum) return enumSchema(resolved);
  if (resolved instanceof protobuf.Type) return { $ref: `#/$defs/${messageDef(resolved, defs)}` };

  return scalar;
}

// A message's field as the decoder emits it: a scalar by its kind, an enum by its names, a message by reference,
// a map by its values, a repeated field as a list.
function fieldSchema(field: protobuf.Field, defs: Map<string, JsonObject>): JsonObject {
  field.resolve();
  const resolved = field.resolvedType;
  const scalar = SCALARS[field.type];
  if (resolved === null && scalar === undefined) {
    throw new Error(`no schema for the proto scalar ${field.type}`);
  }

  const single = singleSchema(resolved, scalar ?? {}, defs);
  if (field.map) return { type: "object", propertyNames: TEXT, additionalProperties: single };

  return field.repeated ? list(single) : single;
}

// A message's schema, registered under its full name before its fields are walked, so a recursive message refers
// to itself; a oneof adds the key the decoder sets to the member's name.
function messageDef(type: protobuf.Type, defs: Map<string, JsonObject>): string {
  const name = type.fullName.replace(/^\./, "");
  if (defs.has(name)) return name;

  defs.set(name, {});
  const fields = type.fieldsArray.map((field) => [field.name, fieldSchema(field, defs)] as const);
  const oneofs = type.oneofsArray.map(
    (oneof) =>
      [oneof.name, { type: "string", enum: oneof.fieldsArray.map((field) => field.name) }] as const,
  );
  defs.set(name, record(Object.fromEntries([...fields, ...oneofs]), []));

  return name;
}

function sideRowSchema(sized: boolean): JsonObject {
  const columns: JsonObject = sized
    ? { idx: INTEGER_COLUMN, data: BYTES, size: INTEGER_COLUMN }
    : { idx: INTEGER_COLUMN, data: BYTES };

  return record(columns, sized ? ["idx", "size"] : ["idx"]);
}

// The one schema document: the proto messages the records hold, the step record, and the header record.
// protobufjs's Type.verify wants an integer or a Long for an int64 and an enum's number, so a decoded record
// (`seconds: "1700000000"`, an enum by its name) fails it (`integer|Long expected`, `enum value expected`) short of
// a lossy fromObject.
function recordSchemas(): JsonObject {
  const defs = new Map<string, JsonObject>();
  const root = protoRoot();
  const step = messageDef(root.lookupType(STEP_MESSAGE), defs);
  const metadata = messageDef(root.lookupType(METADATA_MESSAGE), defs);
  const columns = record(
    {
      idx: INTEGER_COLUMN,
      step_format: INTEGER_COLUMN,
      has_subtrajectory: INTEGER_COLUMN,
      ...Object.fromEntries(BLOB_COLUMNS.map((column) => [column, BYTES])),
    },
    ["idx", "step_format", "has_subtrajectory"],
  );
  // The store refuses a step whose payload names no type or status, so a record's payload always has both.
  const payload: JsonObject = { ...defs.get(step), required: ["type", "status"] };
  defs.set(STEP_RECORD, record({ columns, payload }, ["columns", "payload"]));
  defs.set(
    HEADER_RECORD,
    record(
      {
        trajectory: record(
          {
            trajectory_id: TEXT,
            cascade_id: TEXT,
            trajectory_type: INTEGER_COLUMN,
            source: INTEGER_COLUMN,
          },
          ["trajectory_id", "cascade_id", "trajectory_type", "source"],
        ),
        metadata: { $ref: `#/$defs/${metadata}` },
        tables: record(
          Object.fromEntries(
            SIDE_TABLES.map((table) => [table, list(sideRowSchema(table === SIZED_TABLE))]),
          ),
          SIDE_TABLES,
        ),
      },
      ["trajectory", "metadata", "tables"],
    ),
  );

  return { $id: SCHEMA_ID, $defs: Object.fromEntries(defs) };
}

let built: JsonObject | undefined;

/**
 * The schema document, the proto messages under `$defs` by full name, the two records under their own names;
 * built from the proto on first use, so a command that validates no record pays nothing at start.
 */
export function recordSchema(): JsonObject {
  built ??= recordSchemas();

  return built;
}

// A decimal text within a 64-bit range: the pattern alone would admit a count the wire cannot hold.
function decimalWithin(text: string, low: bigint, high: bigint): boolean {
  if (!DECIMAL.test(text)) return false;

  const value = BigInt(text);

  return value >= low && value <= high;
}

/** The kinds of retained record, by the holder the reader hung it on. */
export type RecordKind = "step" | "header";

interface Validators {
  readonly step: ValidateFunction<StoredStep>;
  readonly header: ValidateFunction<ConversationHeader>;
}

let compiled: Validators | undefined;

// The two validators, compiled on the first record checked.
function validators(): Validators {
  if (compiled !== undefined) return compiled;

  const ajv = new Ajv2020({ strict: true, allErrors: false })
    .addFormat("well-formed", (text) => text.isWellFormed())
    .addFormat("canonical-base64", isCanonicalBase64)
    .addFormat("int64", (text) => decimalWithin(text, INT64_MIN, INT64_MAX))
    .addFormat("uint64", (text) => decimalWithin(text, 0n, UINT64_MAX))
    .addKeyword({
      keyword: "exact",
      type: "number",
      schemaType: "boolean",
      validate: (required: boolean, value: number) => !required || encodable(value),
      error: { message: "is no number the store gives back as given" },
    })
    .addSchema(recordSchema());
  compiled = {
    step: ajv.compile<StoredStep>({ $ref: `${SCHEMA_ID}#/$defs/${STEP_RECORD}` }),
    header: ajv.compile<ConversationHeader>({ $ref: `${SCHEMA_ID}#/$defs/${HEADER_RECORD}` }),
  };

  return compiled;
}

// The deepest error as the reason the refusal carries: the field within the record, and what the schema says of it.
function reasonOf(errors: readonly ErrorObject[] | null | undefined): string {
  const error = deepestError(errors);
  if (error === undefined) return "record: does not match its schema";

  const extra = error.params.additionalProperty;
  const where = `${error.instancePath}${typeof extra === "string" ? `/${extra}` : ""}`;

  return `record${where}: ${error.message ?? error.keyword}`;
}

// One validator lifted: the record as its type, or the deepest fault the validator reported, read after it ran.
function heldTo<T>(validate: ValidateFunction<T>): (record: unknown) => Result.Result<T, string> {
  return Result.liftPredicate(validate, () => reasonOf(validate.errors));
}

/** The value held to `kind`'s schema: the record as its type, or why it is no record the reader gave back. */
export function checkRecord(kind: "step", record: unknown): Result.Result<StoredStep, string>;
export function checkRecord(
  kind: "header",
  record: unknown,
): Result.Result<ConversationHeader, string>;
export function checkRecord(
  kind: RecordKind,
  record: unknown,
): Result.Result<StoredStep | ConversationHeader, string>;
export function checkRecord(
  kind: RecordKind,
  record: unknown,
): Result.Result<StoredStep | ConversationHeader, string> {
  const { step, header } = validators();

  return kind === "step" ? heldTo(step)(record) : heldTo(header)(record);
}
