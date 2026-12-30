// JSON as a type, the reads every module shares, and the one walk over a value's string leaves. The reads: the
// check that a value is a JSON object (every reader of a document or a wire body narrows through it, so a null or a
// list is refused in one place), the object a text encodes or nothing, a record less some keys, and a record's own
// key, which the walks that compare two records read, so a key one side lacks is absent there and never the
// prototype's answer. The walk is what the slot marker, the slot filler, and the probe's placement substitution map
// a wire body through.

/** Any value JSON can carry. */
export type JsonValue = string | number | boolean | null | readonly JsonValue[] | JsonObject;

/** A JSON object: string keys, JSON values. */
export interface JsonObject {
  readonly [key: string]: JsonValue;
}

/** Whether value is a JSON object: not null, not a list. */
export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The JSON object a text encodes, or nothing when it encodes anything else; each caller picks its own fallback. */
export function parsedObject(text: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(text);

    return isJsonObject(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** The record less the keys named, the rest shared. */
export function withoutKeys<T extends object, K extends string>(
  record: T,
  keys: readonly K[],
): Omit<T, K> {
  return Object.fromEntries(
    Object.entries(record).filter(([key]) => !(keys as readonly string[]).includes(key)),
  ) as Omit<T, K>;
}

/** A record's own value at `key`: a key the record lacks is absent, whatever its prototype answers (`__proto__`). */
export function ownValue(record: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The keys from a value's root down to one of its leaves: an object's key, a list's index. */
export type JsonKeys = readonly (string | number)[];

/**
 * `value` with every string leaf replaced by `map` of it and its keys from the root; a list, an object and its key
 * order (an own key named `__proto__` included) are kept, every other leaf as it is.
 */
// Hand-written over `traverse`: its paths are string keys, so an array index and an object key "0" read alike, and
// the refusal paths that tell them apart would be wrong.
export function mapStrings(
  value: JsonValue,
  map: (text: string, keys: JsonKeys) => string,
  keys: JsonKeys = [],
): JsonValue {
  if (typeof value === "string") return map(value, keys);
  if (Array.isArray(value))
    return value.map((item, index) => mapStrings(item, map, [...keys, index]));
  if (isJsonObject(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, mapStrings(item, map, [...keys, key])]),
    );
  }

  return value;
}

/** Every string leaf of `value` in walk order; the mapped copy is dropped, so one walk serves the readers and the writers. */
export function stringLeaves(value: JsonValue): string[] {
  const leaves: string[] = [];
  mapStrings(value, (text) => {
    leaves.push(text);
    return text;
  });

  return leaves;
}
