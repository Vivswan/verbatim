// JSON as a type and three reads every module shares: the check that a value is a JSON object (every reader of a
// document or a wire body narrows through it, so a null or a list is refused in one place), the object a text
// encodes or nothing, and a record's own key, which the walks that compare two records read, so a key one side
// lacks is absent there and never the prototype's answer.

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
