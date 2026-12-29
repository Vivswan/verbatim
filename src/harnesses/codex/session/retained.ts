// The retained records the writer dereferences, held to the shape the reader wrote before anything reads them:
// each record kind against extension.schema.json (the lines and items against the rollout's own schema), then
// every leaf against what JSON gives back (the shared leaf walk), since a record is bookkeeping and one value it
// would spell otherwise voids it. A record that fails names its first fault; the walk refuses it whole.

import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020.js";
import { type LeafWalk, refuseLeaves, type UnsupportedField } from "../../contract/records.ts";
import extension from "../store/extension.schema.json" with { type: "json" };
import rollout from "../store/rollout.schema.json" with { type: "json" };

// The shared leaf walk over a retained record, under the payload root: every leaf and key held to what JSON gives
// back as given, each place spelled dotted for the fault.
const LEAF_WALK: LeafWalk = {
  skip: () => false,
  spell: (keys) => keys.join("."),
  limits: { strings: "wellFormed" },
  root: "payload",
};

/** The record kinds the reader keeps, by the holder they sit on. */
export type RecordKind = "step" | "action" | "part" | "trajectory";

// strictRequired is off as in the ATIF validator.
// The validators compile on the first record checked, so a command that validates none pays nothing at start.
let compiled: Readonly<Record<RecordKind, ValidateFunction>> | undefined;

function validators(): Readonly<Record<RecordKind, ValidateFunction>> {
  if (compiled !== undefined) return compiled;

  const ajv = new Ajv2020({
    allErrors: false,
    strict: true,
    strictRequired: false,
    discriminator: true,
  });
  ajv.addSchema(rollout, "rollout");
  ajv.addSchema(extension, "extension");
  compiled = {
    step: ajv.compile({ $ref: "extension#/$defs/step" }),
    action: ajv.compile({ $ref: "extension#/$defs/action" }),
    part: ajv.compile({ $ref: "extension#/$defs/part" }),
    trajectory: ajv.compile({ $ref: "extension#/$defs/trajectory" }),
  };

  return compiled;
}

// ajv's first error, as a place in the record and what is wrong there.
function describe(error: ErrorObject): string {
  const at =
    error.instancePath === "" ? "the record" : error.instancePath.slice(1).replaceAll("/", ".");
  if (error.keyword === "discriminator") {
    const tag = error.params as { readonly tagValue?: unknown };

    return `${at} has a type the reader never wrote: ${JSON.stringify(tag.tagValue)}`;
  }
  if (error.keyword === "required") {
    return `${at} lacks "${String((error.params as { readonly missingProperty: string }).missingProperty)}"`;
  }

  return `${at} ${error.message ?? "is not as the reader wrote it"}`;
}

/**
 * Why a retained record of `kind` is not one the reader wrote, or nothing when it is: the schema's first error,
 * else the first leaf JSON would spell otherwise (a negative zero, an integer past 2^53 - 1, a lone surrogate).
 */
export function recordFault(kind: RecordKind, record: unknown): string | undefined {
  const validate = validators()[kind];
  if (!validate(record)) {
    const [first] = validate.errors ?? [];

    return first === undefined ? "the record is not as the reader wrote it" : describe(first);
  }

  const leaves: UnsupportedField[] = [];
  refuseLeaves(leaves, record, [], LEAF_WALK);
  const [first] = leaves;

  return first === undefined
    ? undefined
    : `${first.path} holds a value JSON would give back changed`;
}
