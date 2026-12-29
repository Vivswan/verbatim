// The retained-record census every plug-in runs: every object a retained record holds (the record itself and each
// object beneath it, lists walked by element), three mutations at each that no reader gives back as given, and the
// one question of the walk's first pass: named by the object's path or one above it, and nothing on a second pass.
// One table and one enumeration, so the four censuses close the one class: an object a schema leaves open, where
// a key the reader never emits would vanish on write. The enumeration is of the fixtures' objects, so each census
// also holds its fixtures to the objects its schema declares (schema-objects.ts) and plants what they lack.
import { updateInUnsafe } from "@thi.ng/paths";
import { type FieldKey, fieldKeys } from "../../../src/harnesses/contract/records.ts";
import { isJsonObject, type JsonValue } from "../../../src/shared/json.ts";

/** The mutations a census plants at every object of a retained record. */
export const RECORD_MUTATIONS: readonly (readonly [
  name: string,
  mutate: (object: Record<string, JsonValue>) => JsonValue,
])[] = [
  ["an extra key", (object) => ({ ...object, extra: 1 })],
  ["an empty map in place of the object", () => ({})],
  ["a value of another type in place of the object", () => "bad"],
];

/** The keys of every object inside `value`, the value itself first when it is one, lists walked by element. */
export function objectPaths(
  value: JsonValue,
  under: readonly FieldKey[] = [],
): (readonly FieldKey[])[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, index) => objectPaths(item, [...under, index]));
  }
  if (!isJsonObject(value)) return [];

  return [
    under,
    ...Object.entries(value).flatMap(([key, inner]) => objectPaths(inner, [...under, key])),
  ];
}

/** `value` with the object at `keys` replaced by `replacement`, every container on the way copied (the path exists). */
export function replacedAt(
  value: JsonValue,
  keys: readonly FieldKey[],
  replacement: (object: Record<string, JsonValue>) => JsonValue,
): JsonValue {
  if (keys.length === 0) return isJsonObject(value) ? replacement(value) : value;

  return updateInUnsafe(value, [...keys], (object: JsonValue) =>
    isJsonObject(object) ? replacement(object) : object,
  ) as JsonValue;
}

/**
 * Whether a walk's first pass covers a mutation planted at the object `keys` name: a refused path at the object,
 * at one above it (the record or a holder refused whole), or at the planted key's own path (`extra`, the one key
 * a census adds; none for a mutation that plants no key, so the parameter is given every time). An unrelated
 * descendant covers nothing: a refusal beneath the object that is not the planted key leaves the mutation standing.
 */
export function covered(
  refused: readonly string[],
  keys: readonly FieldKey[],
  planted: FieldKey | undefined,
): boolean {
  const prefix = (a: readonly FieldKey[], b: readonly FieldKey[]) =>
    a.length <= b.length && a.every((key, index) => key === b[index]);
  const own = planted === undefined ? undefined : [...keys, planted];

  return refused.some((path) => {
    const named = fieldKeys(path);

    return (
      prefix(named, keys) ||
      (own !== undefined && named.length === own.length && prefix(own, named))
    );
  });
}
