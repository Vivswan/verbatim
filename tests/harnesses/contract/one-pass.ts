// The one-pass contract every differential asserts of its plug-in's walk, beside the shared helper's own fixed
// point: the walk names no path under a record it refuses whole, and names nothing on the document less what it
// named, so the refusal a writer gives is the walk's first pass and the CLI's one drop writes.
import { expect } from "bun:test";
import type { AtifTrajectory } from "../../../src/atif/document/records.ts";
import {
  documentKeys,
  type FieldKey,
  foldEmptied,
  type Walk,
  withoutFields,
} from "../../../src/harnesses/contract/records.ts";

function isUnder(keys: readonly FieldKey[], ancestor: readonly FieldKey[]): boolean {
  return ancestor.length < keys.length && ancestor.every((key, index) => key === keys[index]);
}

/**
 * The walk's own paths on `document` and the document less them, after asserting none is under another and the
 * walk names nothing on the reduced document.
 */
export function expectOnePass(
  walk: Walk,
  document: AtifTrajectory,
  label: string,
): { readonly paths: string[]; readonly reduced: AtifTrajectory } {
  const paths = [...new Set(foldEmptied(document, walk(document)).map((field) => field.path))];
  const keyed = paths.map((path) => documentKeys(document, path));
  const under = paths.filter((_path, index) =>
    keyed.some((other) => isUnder(keyed[index] as FieldKey[], other)),
  );
  expect(under, `${label}: named under a record refused whole`).toEqual([]);
  const reduced = withoutFields(document, paths);
  expect(walk(reduced), `${label}: refused again, after dropping what the walk named`).toEqual([]);

  return { paths, reduced };
}
