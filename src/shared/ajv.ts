// What the validators share of Ajv: a check of one value as a keyword, and the one error a refusal names out of
// those Ajv reports.
//
// The picker names the deepest error: a failing anyOf reports each branch's error, the first branch's first, and
// the deepest is the one the value came closest to. better-ajv-errors 4.0.0 is not this picker: on
// {item: {type: "a", left: 3}} against item: anyOf [{type: "a", left: string}, {type: "b", right: string}] it
// returns the other branch's missing key alone, and formats lines where each store spells the error itself.
import type { ErrorObject, FuncKeywordDefinition, JSONType } from "ajv";
import type { DataValidationCxt, SchemaValidateFunction } from "ajv/dist/types/index.js";
import pointer from "json-pointer";
import type { JsonValue } from "./json.ts";

// How telling a fault is, most first: a missing or extra key (0), a type, enum, or const (1), a union or not (2).
const DISTANCE: ReadonlyMap<string, number> = new Map([
  ["type", 1],
  ["enum", 1],
  ["const", 1],
  ["oneOf", 2],
  ["anyOf", 2],
  ["not", 2],
]);

/**
 * A check of one value of the keyword's JSON type, with the keyword's value in the schema and where the value
 * sits: the error it names (its message, and params if any), or nothing when the value passes.
 */
export type KeywordCheck<T> = (
  value: T,
  keywordValue: JsonValue,
  cxt: DataValidationCxt,
) => Partial<ErrorObject> | undefined;

/**
 * A check as an Ajv keyword over values of `type`: the error it returns is the one Ajv reports at the value,
 * the same object, so a caller may keep what it knows of the error by that object. The error carries `params`
 * and names the schema node the keyword sits on as `parentSchema`, which Ajv fills for its own keywords alone.
 */
export function checkKeyword<T>(
  keyword: string,
  type: JSONType,
  schemaType: JSONType,
  check: KeywordCheck<T>,
): FuncKeywordDefinition {
  const validate: SchemaValidateFunction = (
    keywordValue: JsonValue,
    value: T,
    parentSchema,
    cxt,
  ) => {
    if (cxt === undefined) throw new Error(`ajv ran ${keyword} without the value's context`);

    const error = check(value, keywordValue, cxt);
    validate.errors =
      error === undefined
        ? undefined
        : [Object.assign(error, { keyword, parentSchema, params: error.params ?? {} })];

    return error === undefined;
  };

  return { keyword, type, schemaType, errors: true, validate };
}

function depthOf(error: ErrorObject): number {
  return pointer.parse(error.instancePath).length;
}

function distanceOf(error: ErrorObject): number {
  return DISTANCE.get(error.keyword) ?? 0;
}

/**
 * The error deepest in the value among those Ajv reports, by its pointer's segments; at one depth, a key missing or
 * over before a type, an enum, or a const, and those before a union's own keyword or a `not`; at one depth and
 * distance, the first reported. Nothing when none is.
 */
export function deepestError(
  errors: readonly ErrorObject[] | null | undefined,
): ErrorObject | undefined {
  return [...(errors ?? [])].sort(
    (a, b) => depthOf(b) - depthOf(a) || distanceOf(a) - distanceOf(b),
  )[0];
}
