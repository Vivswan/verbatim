// The keys at which a written document would not come back as given: one walk over the two documents in step
// (pairLeaves), under three rules at ATIF's own positions and under none inside the JSON a tool or a model owns.
//
// The rules: an extensions map is set aside on both sides, verbatim's own being the reader's bookkeeping and any
// other namespace having no home in the store; a start or end time is the same when it names the same instant,
// however spelled; a record of another type is another record, named whole.
//
// Which JSON a tool owns, and which key is an extensions map, the schema says by position (`schemaAt`) under the
// root the caller names in the grammar's keys: the header bare, the steps under `steps`. Everything under a tool's
// JSON reads free, so the rules stop at its edge.

import { compareTimestamps } from "../../../atif/document/util.ts";
import {
  type FieldKey,
  isJsonObject,
  type JsonPair,
  ownValue,
  pairLeaves,
} from "../../../shared/json.ts";
import { schemaAt } from "../../contract/walk/paths.ts";

/** The fields a time lives in, compared by instant. */
const TIME_KEYS = new Set(["start_time", "end_time"]);

// Whether two sides spell one instant at a time field; anything else is the walk's to compare.
function sameInstant(expected: unknown, actual: unknown, key: FieldKey | undefined): boolean {
  const timed = typeof key === "string" && TIME_KEYS.has(key);
  if (!timed || typeof expected !== "string" || typeof actual !== "string") return false;

  return compareTimestamps(expected, actual) === 0;
}

// The rules at one pair, read off its own position; a keyed map has no type of its own, so the type rule skips it.
function atifRule({
  keys,
  before: expected,
  after: actual,
}: JsonPair): "skip" | "leaf" | undefined {
  const kind = schemaAt(keys);
  if (kind === "free") return undefined;
  if (kind === "namespaces") return "skip";
  if (isJsonObject(expected) && isJsonObject(actual)) {
    const retyped = kind !== "keyed" && ownValue(expected, "type") !== ownValue(actual, "type");

    return retyped ? "leaf" : undefined;
  }

  return sameInstant(expected, actual, keys.at(-1)) ? "skip" : undefined;
}

/**
 * The keys, under `root`, of every field at which `actual` is not `expected` as given, in document order; none
 * when the two are the same document.
 */
export function differences(
  expected: unknown,
  actual: unknown,
  root: readonly FieldKey[],
): (readonly FieldKey[])[] {
  return pairLeaves(expected, actual, root, { at: atifRule }).map((pair) => pair.keys);
}

/** The first of `differences`, or undefined when the two are the same document. */
export function firstDifference(
  expected: unknown,
  actual: unknown,
  root: readonly FieldKey[],
): readonly FieldKey[] | undefined {
  return differences(expected, actual, root)[0];
}
