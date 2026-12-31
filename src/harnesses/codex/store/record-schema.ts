// The retained records the writer dereferences, held to the shape the reader wrote before anything reads them:
// each record kind against extension.schema.json (the lines and items against the rollout's own schema), then
// every leaf against what JSON gives back (the shared leaf walk), since a record is bookkeeping and one value it
// would spell otherwise voids it. A rendered call action is held the same way to the item kind's own action
// definition. A value that fails names one fault; the walk refuses the holder whole or by its path.

import Ajv2020, { type ValidateFunction } from "ajv/dist/2020.js";
import { deepestError } from "../../../shared/ajv.ts";
import { type LeafWalk, refuseLeaves, type UnsupportedField } from "../../contract/walk/walk.ts";
import { type BaseInstructions, ENCODING } from "../harness/records.ts";
import extension from "./extension.schema.json" with { type: "json" };
import rollout from "./rollout.schema.json" with { type: "json" };
import { describeFault, type FaultWords } from "./rollout.ts";
import type { ActionKind } from "./util.ts";

// The shared leaf walk over a retained record or a rendered action, under the payload root: every leaf and key
// held to what JSON gives back as given, each place spelled dotted for the fault.
const LEAF_WALK: LeafWalk = {
  skip: () => false,
  spell: (keys) => keys.join("."),
  limits: ENCODING,
  root: "payload",
};

// The definition of each call kind's action object in rollout.schema.json, which a rendered action is held to.
const ACTION_DEFINITION: Readonly<Record<ActionKind, string>> = {
  local_shell_call: "localShellAction",
  web_search_call: "webSearchAction",
};

const RECORD_WORDS: FaultWords = {
  root: "the record",
  unknownType: "has a type the reader never wrote",
  fallback: "is not as the reader wrote it",
};

const ACTION_WORDS: FaultWords = {
  root: "the action",
  unknownType: "has a type Codex does not read",
  fallback: "is not as Codex reads it",
};

const BASE_INSTRUCTIONS_WORDS: FaultWords = {
  root: "base_instructions",
  unknownType: "has a type the rollout schema does not admit",
  fallback: "is not as the rollout schema admits it",
};

// strictRequired is off as in the ATIF validator. The schemas load on the first value checked, so a command
// that validates none pays nothing at start; Ajv compiles a definition on its first lookup and keeps it.
let loaded: Ajv2020 | undefined;

/** The record kinds the reader keeps, by the holder they sit on. */
export type RecordKind = "step" | "action" | "part" | "trajectory";

function loadedSchemas(): Ajv2020 {
  loaded ??= new Ajv2020({
    allErrors: false,
    strict: true,
    strictRequired: false,
    discriminator: true,
  })
    .addSchema(rollout, "rollout")
    .addSchema(extension, "extension");

  return loaded;
}

function validatorAt(reference: string): ValidateFunction {
  const validate = loadedSchemas().getSchema(reference);
  if (validate === undefined) throw new Error(`no schema at ${reference}`);

  return validate;
}

// Why a value is not what a validator admits, or nothing when it is: the schema's deepest reported error, else the
// first leaf JSON would spell otherwise; the one routine behind the record and action checks.
function faultOf(
  validate: ValidateFunction,
  value: unknown,
  words: FaultWords,
): string | undefined {
  if (!validate(value)) {
    const error = deepestError(validate.errors);

    return error === undefined ? words.fallback : describeFault(error, words);
  }

  const leaves: UnsupportedField[] = [];
  refuseLeaves(leaves, value, [], LEAF_WALK);
  const [first] = leaves;

  return first === undefined
    ? undefined
    : `${first.path} holds a value JSON would give back changed`;
}

/**
 * Why the arguments of a local shell or web search action would not write an action Codex reads, or nothing when
 * they would: the schema's deepest reported error against the item kind's own action definition, else the first
 * leaf JSON would spell otherwise.
 */
export function actionFault(kind: ActionKind, action: unknown): string | undefined {
  return faultOf(validatorAt(`rollout#/$defs/${ACTION_DEFINITION[kind]}`), action, ACTION_WORDS);
}

/**
 * Why a retained record of `kind` is not one the reader wrote, or nothing when it is: the schema's deepest reported error,
 * else the first leaf JSON would spell otherwise (a negative zero, an integer past 2^53 - 1, a lone surrogate).
 */
export function recordFault(kind: RecordKind, record: unknown): string | undefined {
  return faultOf(validatorAt(`extension#/$defs/${kind}`), record, RECORD_WORDS);
}

/**
 * Holds a laid header's `base_instructions` to the rollout schema (the session_meta's own definition: a text, and a
 * provenance of one of its two variants where one stands), read as the record from then on.
 *
 * @throws {Error} naming why they are none the schema admits; no file the reader would refuse is written
 */
export function assertBaseInstructions(value: unknown): asserts value is BaseInstructions {
  const fault = faultOf(
    validatorAt("rollout#/$defs/sessionMetaLine/properties/payload/properties/base_instructions"),
    value,
    BASE_INSTRUCTIONS_WORDS,
  );
  if (fault === undefined) return;

  throw new Error(
    `the session_meta the writer lays carries base_instructions the rollout schema does not admit: ${fault}; no file the reader would refuse is written`,
  );
}
