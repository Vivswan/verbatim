// The paths at which a written document would not come back as given. The walk has two modes, chosen at
// the one place it steps into a field: ATIF's own records, under three rules, and the JSON a tool or a model owns,
// under none, where every byte counts. The rules: an extensions field is set aside on both sides, verbatim's own
// being the reader's bookkeeping and any other namespace having no home in the store; a start or end time counts
// as the same when it names the same instant, however spelled, to every fraction digit; a record of another type
// is another record, named whole rather than by its type field. The free-JSON positions are a table from the
// header and the steps, a list index as `*`, that a test derives from the three schema files, so a new one cannot
// go unlisted; beyond the first level of a canonical multi action the schema recurses and the table stops.

import { compareTimestamps } from "../../../atif/document/util.ts";
import { isJsonObject } from "../../../shared/json.ts";

/** The fields a time lives in, compared by instant. */
const TIME_KEYS = new Set(["start_time", "end_time"]);

/** The positions ATIF's schemas type as free JSON (`JsonObject`), under which every byte counts. */
export const OPAQUE_PATHS: ReadonlySet<string> = new Set([
  "steps.*.actions.*.arguments",
  "steps.*.actions.*.canonical.elicitation.requested_schema",
  "steps.*.actions.*.canonical.extension.data",
  "steps.*.actions.*.canonical.generate_media.model.parameters",
  "steps.*.actions.*.canonical.multi.actions.*.elicitation.requested_schema",
  "steps.*.actions.*.canonical.multi.actions.*.extension.data",
  "steps.*.actions.*.canonical.multi.actions.*.generate_media.model.parameters",
  "steps.*.actions.*.canonical.multi.actions.*.web_fetch.headers",
  "steps.*.actions.*.canonical.web_fetch.headers",
  "steps.*.actions.*.model.parameters",
  "steps.*.actions.*.output.*.data",
  "steps.*.content.*.data",
  "steps.*.model.parameters",
  "trajectory.agent.model.parameters",
  "trajectory.agent.tools.*.annotations",
  "trajectory.agent.tools.*.input_schema",
  "trajectory.agent.tools.*.output_schema",
]);

/** A path segment that is a list index. */
const INDEX = /^\d+$/;

/** The path with every list index as `*`, as the table spells positions. */
function positionOf(path: string): string {
  return path
    .split(".")
    .map((segment) => (INDEX.test(segment) ? "*" : segment))
    .join(".");
}

type Walk = (expected: unknown, actual: unknown, key: string, path: string, out: string[]) => void;

function under(path: string, key: string | number): string {
  return path === "" ? String(key) : `${path}.${key}`;
}

function keysOf(expected: Record<string, unknown>, actual: Record<string, unknown>): Set<string> {
  return new Set([...Object.keys(expected), ...Object.keys(actual)]);
}

function listDifference(
  expected: readonly unknown[],
  actual: readonly unknown[],
  key: string,
  path: string,
  walk: Walk,
  out: string[],
): void {
  for (let index = 0; index < Math.max(expected.length, actual.length); index += 1) {
    walk(expected[index], actual[index], key, under(path, index), out);
  }
}

// A tool's JSON: no rule applies, and nothing below changes the walk.
function opaqueDifference(
  expected: unknown,
  actual: unknown,
  key: string,
  path: string,
  out: string[],
): void {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    listDifference(expected, actual, key, path, opaqueDifference, out);
  } else if (isJsonObject(expected) && isJsonObject(actual)) {
    for (const field of keysOf(expected, actual)) {
      opaqueDifference(expected[field], actual[field], field, under(path, field), out);
    }
  } else if (!Object.is(expected, actual)) {
    out.push(path);
  }
}

// An ATIF record: extensions set aside, another type another record, and a step into a tool's JSON changes the
// walk for everything below.
function recordDifference(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
  path: string,
  out: string[],
): void {
  if (expected.type !== actual.type) {
    out.push(path);
    return;
  }
  for (const field of keysOf(expected, actual)) {
    if (field === "extensions") continue;

    const below = under(path, field);
    const walk = OPAQUE_PATHS.has(positionOf(below)) ? opaqueDifference : atifDifference;
    walk(expected[field], actual[field], field, below, out);
  }
}

// An ATIF leaf: a time by its instant where both sides spell one, anything else by its value.
function leafDifference(expected: unknown, actual: unknown, key: string): boolean {
  if (TIME_KEYS.has(key) && typeof expected === "string" && typeof actual === "string") {
    const order = compareTimestamps(expected, actual);
    if (order !== undefined) return order === 0;
  }

  return Object.is(expected, actual);
}

function atifDifference(
  expected: unknown,
  actual: unknown,
  key: string,
  path: string,
  out: string[],
): void {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    listDifference(expected, actual, key, path, atifDifference, out);
  } else if (isJsonObject(expected) && isJsonObject(actual)) {
    recordDifference(expected, actual, path, out);
  } else if (!leafDifference(expected, actual, key)) {
    out.push(path);
  }
}

/**
 * The paths, dotted from `path`, of every field at which `actual` is not `expected` as given, in document order;
 * none when the two are the same document.
 */
export function differences(expected: unknown, actual: unknown, path: string): string[] {
  const out: string[] = [];
  atifDifference(expected, actual, "", path, out);

  return out;
}

/** The first of `differences`, or undefined when the two are the same document. */
export function firstDifference(
  expected: unknown,
  actual: unknown,
  path: string,
): string | undefined {
  return differences(expected, actual, path)[0];
}
