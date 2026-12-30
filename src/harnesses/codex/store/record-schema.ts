// The retained records the writer dereferences, held to the shape the reader wrote before anything reads them:
// each record kind against extension.schema.json (the lines and items against the rollout's own schema), then
// every leaf against what JSON gives back (the shared leaf walk), since a record is bookkeeping and one value it
// would spell otherwise voids it. A record that fails names one fault; the walk refuses it whole.

import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import { deepestError } from "../../../shared/ajv.ts";
import { type LeafWalk, refuseLeaves, type UnsupportedField } from "../../contract/records.ts";
import { ENCODING } from "../harness/records.ts";
import extension from "./extension.schema.json" with { type: "json" };
import rollout from "./rollout.schema.json" with { type: "json" };
import { describeFault, type FaultWords } from "./rollout.ts";

// The shared leaf walk over a retained record, under the payload root: every leaf and key held to what JSON gives
// back as given, each place spelled dotted for the fault.
const LEAF_WALK: LeafWalk = {
  skip: () => false,
  spell: (keys) => keys.join("."),
  limits: ENCODING,
  root: "payload",
};

/** The record kinds the reader keeps, by the holder they sit on. */
export type RecordKind = "step" | "action" | "part" | "trajectory";

// strictRequired is off as in the ATIF validator. The schemas load on the first record checked, so a command
// that validates none pays nothing at start; Ajv compiles a definition on its first lookup and keeps it.
let loaded: Ajv2020 | undefined;

function validatorOf(kind: RecordKind): ValidateFunction {
  loaded ??= new Ajv2020({
    allErrors: false,
    strict: true,
    strictRequired: false,
    discriminator: true,
  })
    .addSchema(rollout, "rollout")
    .addSchema(extension, "extension");
  const validate = loaded.getSchema(`extension#/$defs/${kind}`);
  if (validate === undefined) throw new Error(`no record schema for ${kind}`);

  return validate;
}

const RECORD_WORDS: FaultWords = {
  root: "the record",
  unknownType: "has a type the reader never wrote",
  fallback: "is not as the reader wrote it",
};

/**
 * Why a retained record of `kind` is not one the reader wrote, or nothing when it is: the schema's deepest reported error,
 * else the first leaf JSON would spell otherwise (a negative zero, an integer past 2^53 - 1, a lone surrogate).
 */
export function recordFault(kind: RecordKind, record: unknown): string | undefined {
  const validate = validatorOf(kind);
  if (!validate(record)) {
    const error = deepestError(validate.errors);

    return error === undefined
      ? "the record is not as the reader wrote it"
      : describeFault(error, RECORD_WORDS);
  }

  const leaves: UnsupportedField[] = [];
  refuseLeaves(leaves, record, [], LEAF_WALK);
  const [first] = leaves;

  return first === undefined
    ? undefined
    : `${first.path} holds a value JSON would give back changed`;
}
