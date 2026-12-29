// The keys at which a written document would not come back as given. The walk has two modes, chosen where it
// steps into a field: ATIF's own records, under three rules, and the JSON a tool or a model owns, under none.
//
// The rules: an extensions map is set aside on both sides, verbatim's own being the reader's bookkeeping and any
// other namespace having no home in the store; a start or end time is the same when it names the same instant,
// however spelled; a record of another type is another record, named whole.
//
// Which JSON a tool owns, and which key is an extensions map, the schema says by position (`schemaAt`) under the
// root the caller names in the grammar's keys: the header bare, the steps under `steps`.

import { compareTimestamps } from "../../../atif/document/util.ts";
import { isJsonObject } from "../../../shared/json.ts";
import { type FieldKey, schemaAt } from "../../contract/records.ts";

/** The fields a time lives in, compared by instant. */
const TIME_KEYS = new Set(["start_time", "end_time"]);

type Walk = (
  expected: unknown,
  actual: unknown,
  keys: readonly FieldKey[],
  out: FieldKey[][],
) => void;

function keysOf(expected: Record<string, unknown>, actual: Record<string, unknown>): Set<string> {
  return new Set([...Object.keys(expected), ...Object.keys(actual)]);
}

// A record's own value at `key`: a key one side lacks is absent there, never the prototype's answer.
function ownValue(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

function listDifference(
  expected: readonly unknown[],
  actual: readonly unknown[],
  keys: readonly FieldKey[],
  walk: Walk,
  out: FieldKey[][],
): void {
  for (let index = 0; index < Math.max(expected.length, actual.length); index += 1) {
    walk(expected[index], actual[index], [...keys, index], out);
  }
}

// A tool's JSON: no rule applies, and nothing below changes the walk.
function opaqueDifference(
  expected: unknown,
  actual: unknown,
  keys: readonly FieldKey[],
  out: FieldKey[][],
): void {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    listDifference(expected, actual, keys, opaqueDifference, out);
  } else if (isJsonObject(expected) && isJsonObject(actual)) {
    for (const field of keysOf(expected, actual)) {
      opaqueDifference(ownValue(expected, field), ownValue(actual, field), [...keys, field], out);
    }
  } else if (!Object.is(expected, actual)) {
    out.push([...keys]);
  }
}

// An ATIF record: its extensions map set aside, another type another record (a keyed map has no type of its own),
// and a step into a tool's JSON changes the walk for everything below.
function recordDifference(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
  keys: readonly FieldKey[],
  out: FieldKey[][],
): void {
  if (schemaAt(keys) !== "keyed" && ownValue(expected, "type") !== ownValue(actual, "type")) {
    out.push([...keys]);
    return;
  }
  for (const field of keysOf(expected, actual)) {
    const below = [...keys, field];
    const kind = schemaAt(below);
    if (kind === "namespaces") continue;

    const walk = kind === "free" ? opaqueDifference : atifDifference;
    walk(ownValue(expected, field), ownValue(actual, field), below, out);
  }
}

// An ATIF leaf: the same time by its instant where both sides spell one, the same value otherwise.
function sameLeaf(expected: unknown, actual: unknown, key: FieldKey | undefined): boolean {
  const timed = typeof key === "string" && TIME_KEYS.has(key);
  if (timed && typeof expected === "string" && typeof actual === "string") {
    const order = compareTimestamps(expected, actual);
    if (order !== undefined) return order === 0;
  }

  return Object.is(expected, actual);
}

function atifDifference(
  expected: unknown,
  actual: unknown,
  keys: readonly FieldKey[],
  out: FieldKey[][],
): void {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    listDifference(expected, actual, keys, atifDifference, out);
  } else if (isJsonObject(expected) && isJsonObject(actual)) {
    recordDifference(expected, actual, keys, out);
  } else if (!sameLeaf(expected, actual, keys.at(-1))) {
    out.push([...keys]);
  }
}

/**
 * The keys, under `root`, of every field at which `actual` is not `expected` as given, in document order; none
 * when the two are the same document.
 */
export function differences(
  expected: unknown,
  actual: unknown,
  root: readonly FieldKey[],
): FieldKey[][] {
  const out: FieldKey[][] = [];
  atifDifference(expected, actual, root, out);

  return out;
}

/** The first of `differences`, or undefined when the two are the same document. */
export function firstDifference(
  expected: unknown,
  actual: unknown,
  root: readonly FieldKey[],
): FieldKey[] | undefined {
  return differences(expected, actual, root)[0];
}
