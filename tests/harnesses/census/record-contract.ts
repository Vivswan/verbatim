// What the four record-contract files share: a leaf of a document read, planted, or removed at a key path, a
// holder edited in place, and the owned-leaf check every file runs over its table.
import { expect } from "bun:test";
import { deleteInUnsafe, getInUnsafe, setInUnsafe, updateInUnsafe } from "@thi.ng/paths";
import { isEmptyObject, omit } from "es-toolkit";
import { map as mapNodes } from "neotraverse";
import {
  type AtifTrajectory,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../src/atif/document/records.ts";
import type { SessionDocument } from "../../../src/harnesses/contract/records/records.ts";
import { schemaAt } from "../../../src/harnesses/contract/walk/paths.ts";
import {
  type FieldKey,
  fieldPath,
  isJsonObject,
  type JsonValue,
} from "../../../src/shared/json.ts";

/** The keys from a document's trajectory root to a leaf or a holder. */
export type Keys = readonly FieldKey[];

/** The key builders to a holder's payload under a plug-in's `record` suffix (its namespace and, where it has one, its `record` key). */
export interface Paths {
  readonly header: (...rest: FieldKey[]) => Keys;
  readonly step: (step: number, ...rest: FieldKey[]) => Keys;
  readonly part: (step: number, part: number, ...rest: FieldKey[]) => Keys;
  readonly action: (step: number, action: number, ...rest: FieldKey[]) => Keys;
}

/** One leaf the writer owns on read back: where it sits, the value planted there, and the writer's value when not the fixture's own. */
export interface Owned {
  readonly label: string;
  readonly keys: Keys;
  readonly plant: JsonValue;
  readonly back?: JsonValue;
}

/** The builders of the keys to the root trajectory's holders, each ending in `record` and the rest given. */
export function keysTo(record: Keys): Paths {
  return {
    header: (...rest) => ["trajectories", 0, "trajectory", ...record, ...rest],
    step: (step, ...rest) => ["trajectories", 0, "steps", step, ...record, ...rest],
    part: (step, part, ...rest) => [
      "trajectories",
      0,
      "steps",
      step,
      "content",
      part,
      ...record,
      ...rest,
    ],
    action: (step, action, ...rest) => [
      "trajectories",
      0,
      "steps",
      step,
      "actions",
      action,
      ...record,
      ...rest,
    ],
  };
}

/** The value at `keys` under the document's trajectory root. */
export function at(document: SessionDocument, keys: Keys): unknown {
  return getInUnsafe(document.trajectory, [...keys]);
}

/** The document with the value at `keys` replaced by `value`. */
export function planted(document: SessionDocument, keys: Keys, value: unknown): SessionDocument {
  return { ...document, trajectory: setInUnsafe(document.trajectory, [...keys], value) };
}

/** The document with the key at `keys` removed. */
export function without(document: SessionDocument, keys: Keys): SessionDocument {
  return {
    ...document,
    trajectory: deleteInUnsafe(document.trajectory, [...keys]) as AtifTrajectory,
  };
}

/** The document with the holder at `keys` (a step, a header, a step list) replaced by `edit` of it. */
export function edited<T>(
  document: SessionDocument,
  keys: Keys,
  edit: (holder: T) => T,
): SessionDocument {
  return {
    ...document,
    trajectory: updateInUnsafe(document.trajectory, [...keys], edit) as AtifTrajectory,
  };
}

/**
 * The protocol every owned leaf is held to: `plant`, a valid value conflicting with what the writer derives, is in
 * the document, passes `walk` unnamed, and after `roundTrip` the leaf is `back` (the pristine value when the row names none) and
 * never the plant.
 */
export async function expectOwned(
  pristine: SessionDocument,
  owned: Owned,
  walk: (document: SessionDocument) => string[],
  roundTrip: (document: SessionDocument) => Promise<SessionDocument> | SessionDocument,
): Promise<void> {
  const { keys, plant } = owned;
  // A row with no `back` expects the pristine value; one with `back`, that value, `null` included.
  const expected = "back" in owned ? owned.back : at(pristine, keys);
  const document = planted(pristine, keys, plant);
  expect(at(document, keys)).toEqual(plant);
  expect(walk(document)).toEqual([]);

  const read = await roundTrip(document);
  expect(at(read, keys), fieldPath(...keys)).toEqual(expected);
  expect(at(read, keys), fieldPath(...keys)).not.toEqual(plant);
}

/**
 * `value` with verbatim's extension namespace removed wherever an ATIF record carries extensions, so what a reader
 * exposes compares alone; `at` is the value's keys in the document (a step at `["steps", 0]`, the document itself
 * at none). An emptied map goes, the other namespaces stay as they are, and the JSON a tool owns (an action's
 * arguments, a part's data) is left whole, an `extensions` key of its own included. The value is a record, a list
 * of records or the document, never an extensions map itself: that map's holder is where an emptied map goes.
 */
export function withoutNamespace<T>(value: T, at: readonly FieldKey[] = []): T {
  if (schemaAt(at) === "namespaces") {
    throw new Error(
      `withoutNamespace takes a record or the document, not the extensions map at ${fieldPath(...at)}`,
    );
  }

  return mapNodes(value, (node, inner) => {
    const kind = schemaAt([...at, ...(node.path as FieldKey[])]);
    if (kind === "free") {
      node.update(inner, true);
      return;
    }
    if (kind !== "namespaces" || !isJsonObject(inner)) return;

    const kept = omit(inner, [VERBATIM_EXTENSION_NAMESPACE]);
    if (isEmptyObject(kept)) node.delete(true);
    else node.update(kept, true);
  }) as T;
}
