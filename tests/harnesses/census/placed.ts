// A value set at a key path with every container on the way made where it is missing, a list where the key is
// an index and a record otherwise: what the census controls need to put a payload at a holder the schema offers
// and a document lacks. @thi.ng/paths makes a record for a missing index, so it cannot stand in.
import { isJsonObject } from "../../../src/shared/json.ts";

/** The value with `leaf` set at `keys`, each missing container made on the way. */
export function placed(value: unknown, keys: readonly (string | number)[], leaf: unknown): unknown {
  const [key, ...rest] = keys;
  if (key === undefined) return leaf;
  if (typeof key === "number") {
    const list = Array.isArray(value) ? [...value] : [];
    list[key] = placed(list[key], rest, leaf);

    return list;
  }
  const record = isJsonObject(value) ? value : {};

  return { ...record, [key]: placed(record[key], rest, leaf) };
}
