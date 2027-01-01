// The structural diff of two JSON-shaped values, a profile or a request: the leaves where they differ, each by
// its path, and a human report of those leaves as unified patches of their pretty-printed text, so a changed
// prompt reads as its changed lines and a changed tool as its changed keys.

import { isDeepStrictEqual } from "node:util";
import { createTwoFilesPatch, FILE_HEADERS_ONLY } from "diff";
import { type PairWalk, pairLeaves } from "../../shared/json.ts";

const CONTEXT_LINES = 2;

/** One leaf that differs: `keys` are the path's components and `path` their display; a side with no value is undefined. */
export interface DiffEntry {
  readonly keys: readonly (string | number)[];
  readonly path: string;
  readonly before: unknown;
  readonly after: unknown;
}

/** What the two sides are called in the report; what stands behind a leaf's path, shown after it in the headers; and the after side's own path where it is not the entry's (a leaf the after side holds at another index), on the after header. */
export interface DiffOptions {
  readonly labels: { readonly before: string; readonly after: string };
  readonly placeOf?: (entry: DiffEntry) => string | undefined;
  readonly afterPathOf?: (entry: DiffEntry) => string | undefined;
}

/** A key path as the report prints it: `input[3].id`, `client_metadata.turn_id`. */
export function pathOf(keys: readonly (string | number)[]): string {
  return keys
    .map((key, index) => {
      if (typeof key === "number") return `[${key}]`;
      return index === 0 ? key : `.${key}`;
    })
    .join("");
}

// Two lists of unequal length are one leaf, the whole list included, so an added tool reads as the list before and
// after, not as every later index shifted; an ignored path, and a pair equal throughout, is passed by.
function ruleOf(ignored: ReadonlySet<string>): PairWalk["at"] {
  return ({ keys, before, after }) => {
    if (ignored.has(JSON.stringify(keys)) || isDeepStrictEqual(before, after)) return "skip";
    if (Array.isArray(before) && Array.isArray(after) && before.length !== after.length) {
      return "leaf";
    }

    return undefined;
  };
}

// Two strings are shown as they are, a missing final newline included, which the patch marks; anything else, and a
// string against a non-string, is shown as JSON, so `1` and `"1"` read apart.
function asText(value: unknown, other: unknown): string {
  if (typeof value === "string" && typeof other === "string") return value;
  if (value === undefined) return "";

  return `${JSON.stringify(value, null, 2)}\n`;
}

/**
 * The leaves where two values differ, in path order (each record's keys sorted).
 *
 * @param ignore - key paths, as component tuples, whose subtree is not compared
 * @returns empty when the values are equal everywhere but the ignored paths
 */
export function structuralDiff(
  before: unknown,
  after: unknown,
  ignore: readonly (readonly (string | number)[])[] = [],
): DiffEntry[] {
  const walk: PairWalk = {
    at: ruleOf(new Set(ignore.map((keys) => JSON.stringify(keys)))),
    order: (names) => names.toSorted(),
  };

  return pairLeaves(before, after, [], walk).map((pair) => ({ ...pair, path: pathOf(pair.keys) }));
}

function headingOf(path: string, place: string | undefined): string {
  return place === undefined ? path : `${path} (${place})`;
}

/**
 * The entries as one report: a unified patch per leaf, each header its side's path, what stands behind the leaf
 * when the options say, and its label; empty for none.
 */
export function renderDiff(entries: readonly DiffEntry[], options: DiffOptions): string {
  return entries
    .map((entry) => {
      const place = options.placeOf?.(entry);

      return createTwoFilesPatch(
        headingOf(entry.path, place),
        headingOf(options.afterPathOf?.(entry) ?? entry.path, place),
        asText(entry.before, entry.after),
        asText(entry.after, entry.before),
        options.labels.before,
        options.labels.after,
        { context: CONTEXT_LINES, headerOptions: FILE_HEADERS_ONLY },
      );
    })
    .join("");
}
