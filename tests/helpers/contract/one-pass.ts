// The one-pass contract every differential asserts of its plug-in's walk, beside the shared helper's own fixed
// point: the walk names no path under a record it refuses whole, and names nothing on the document less what it
// named, so the refusal a writer gives is the walk's first pass and the CLI's one drop writes.
import { expect } from "bun:test";
import { uniq } from "es-toolkit";
import { UnwritableDocumentError } from "../../../src/atif/document/model.ts";
import type { AtifTrajectory } from "../../../src/atif/document/records.ts";
import {
  documentKeys,
  strictlyUnder,
  withoutFields,
} from "../../../src/harnesses/contract/walk/paths.ts";
import { foldEmptied, type Walk } from "../../../src/harnesses/contract/walk/walk.ts";
import type { FieldKey } from "../../../src/shared/json.ts";

/**
 * The walk's own paths on `document` and the document less them, after asserting none is under another and the
 * walk names nothing on the reduced document; with `unwritable`, the reduced document is one no drop makes
 * writable, which the walk refuses whole by that path, as the writer's fixed-point admit does.
 */
export function expectOnePass(
  walk: Walk,
  document: AtifTrajectory,
  label: string,
  unwritable?: string,
): { readonly paths: string[]; readonly reduced: AtifTrajectory } {
  const paths = uniq(foldEmptied(document, walk(document)).map((field) => field.path));
  const keyed = paths.map((path) => documentKeys(document, path));
  const under = paths.filter((_path, index) =>
    keyed.some((other) => strictlyUnder(keyed[index] as FieldKey[], other)),
  );
  expect(under, `${label}: named under a record refused whole`).toEqual([]);
  const reduced = withoutFields(document, paths);
  if (unwritable === undefined) {
    expect(walk(reduced), `${label}: refused again, after dropping what the walk named`).toEqual(
      [],
    );

    return { paths, reduced };
  }
  const thrown = ((): unknown => {
    try {
      walk(reduced);

      return undefined;
    } catch (error) {
      return error;
    }
  })();
  expect(thrown, `${label}: writable, after dropping what the walk named`).toBeInstanceOf(
    UnwritableDocumentError,
  );
  expect((thrown as UnwritableDocumentError).path, label).toBe(unwritable);

  return { paths, reduced };
}
