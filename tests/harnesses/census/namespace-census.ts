// The namespace census every plug-in runs: each holder the ATIF schema gives an `extensions` map, three payloads
// under verbatim's own namespace that no reader gives back as given, and the one question of a walk's first pass,
// whether a payload is named by the namespace's path, by a holder the walk refuses whole above it, or by a key the
// reader's record check names beneath it. One table and one predicate, so the four censuses ask the same thing.
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../src/atif/document/records.ts";
import { fieldKeys } from "../../../src/harnesses/contract/records.ts";
import type { JsonValue } from "../../../src/shared/json.ts";
import { atifFields } from "../contract/atif-schema.ts";

/** The payloads under verbatim's namespace a census tries at every holder: an unknown key, an empty map, no record. */
export const NAMESPACE_PAYLOADS: readonly (readonly [name: string, payload: JsonValue])[] = [
  ["an unknown key", { extra: 1 }],
  ["an empty payload", {}],
  ["a non-record payload", "bad"],
];

/** Every census path whose field is an `extensions` map: the holders a namespace payload can sit under. */
export function extensionHolders(): string[] {
  return atifFields()
    .map((field) => field.path)
    .filter((path) => path.endsWith(".extensions") || path === "extensions");
}

/** The namespace entry's path under a holder's extensions map, in the grammar. */
export function namespacePath(holderExtensions: string): string {
  return `${holderExtensions}[${JSON.stringify(VERBATIM_EXTENSION_NAMESPACE)}]`;
}

/**
 * Whether a walk's first pass covers the namespace entry at `target`: a refused path equal to it, above it (the
 * holder or its extensions map refused whole), or beneath it (a key of the payload the record check names).
 */
export function coveredBy(refused: readonly string[], target: string): boolean {
  const wanted = fieldKeys(target);
  const prefix = (a: readonly (string | number)[], b: readonly (string | number)[]) =>
    a.length <= b.length && a.every((key, index) => key === b[index]);

  return refused.some((path) => {
    const keys = fieldKeys(path);

    return prefix(keys, wanted) || prefix(wanted, keys);
  });
}
