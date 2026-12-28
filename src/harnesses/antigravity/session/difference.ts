// The first path at which a written document would not come back as given. The walk has two modes, chosen at
// the one place it steps into a field: ATIF's own records, under three rules, and the JSON a tool or a model owns,
// under none, where every byte counts. The rules: an extensions field is set aside on both sides, verbatim's own
// being the reader's bookkeeping and any other namespace having no home in the store; a start or end time counts
// as the same when it names the same instant, however spelled, to every fraction digit; a record of another type
// is another record, named whole rather than by its type field. The free-JSON positions are a table from the
// header and the steps, a list index as `*`, that a test derives from the three schema files, so a new one cannot
// go unlisted; beyond the first level of a canonical multi action the schema recurses and the table stops.

import { compareTimestamps } from "../../../atif/util.ts";
import { isJsonObject } from "../../../json.ts";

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

type Walk = (expected: unknown, actual: unknown, key: string, path: string) => string | undefined;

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
): string | undefined {
  for (let index = 0; index < Math.max(expected.length, actual.length); index += 1) {
    const found = walk(expected[index], actual[index], key, under(path, index));
    if (found !== undefined) return found;
  }

  return undefined;
}

// A tool's JSON: no rule applies, and nothing below changes the walk.
function opaqueDifference(
  expected: unknown,
  actual: unknown,
  key: string,
  path: string,
): string | undefined {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    return listDifference(expected, actual, key, path, opaqueDifference);
  }
  if (isJsonObject(expected) && isJsonObject(actual)) {
    for (const field of keysOf(expected, actual)) {
      const found = opaqueDifference(expected[field], actual[field], field, under(path, field));
      if (found !== undefined) return found;
    }

    return undefined;
  }

  return Object.is(expected, actual) ? undefined : path;
}

// An ATIF record: extensions set aside, another type another record, and a step into a tool's JSON changes the
// walk for everything below.
function recordDifference(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
  path: string,
): string | undefined {
  if (expected.type !== actual.type) return path;
  for (const field of keysOf(expected, actual)) {
    if (field === "extensions") continue;

    const below = under(path, field);
    const walk = OPAQUE_PATHS.has(positionOf(below)) ? opaqueDifference : atifDifference;
    const found = walk(expected[field], actual[field], field, below);
    if (found !== undefined) return found;
  }

  return undefined;
}

// An ATIF leaf: a time by its instant where both sides spell one, anything else by its value.
function leafDifference(
  expected: unknown,
  actual: unknown,
  key: string,
  path: string,
): string | undefined {
  if (TIME_KEYS.has(key) && typeof expected === "string" && typeof actual === "string") {
    const order = compareTimestamps(expected, actual);
    if (order !== undefined) return order === 0 ? undefined : path;
  }

  return Object.is(expected, actual) ? undefined : path;
}

function atifDifference(
  expected: unknown,
  actual: unknown,
  key: string,
  path: string,
): string | undefined {
  if (Array.isArray(expected) && Array.isArray(actual)) {
    return listDifference(expected, actual, key, path, atifDifference);
  }
  if (isJsonObject(expected) && isJsonObject(actual)) {
    return recordDifference(expected, actual, path);
  }

  return leafDifference(expected, actual, key, path);
}

/**
 * The path, dotted from `path`, of the first field at which `actual` is not `expected` as given; undefined when
 * the two are the same document.
 */
export function firstDifference(
  expected: unknown,
  actual: unknown,
  path: string,
): string | undefined {
  return atifDifference(expected, actual, "", path);
}
