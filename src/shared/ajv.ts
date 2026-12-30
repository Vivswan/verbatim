// The one error a refusal names out of those Ajv reports: a failing anyOf reports each branch's error, the first
// branch's first, so the deepest is named, the one the value came closest to. better-ajv-errors 4.0.0 is not this
// picker: on {item: {type: "a", left: 3}} against item: anyOf [{type: "a", left: string}, {type: "b", right: string}]
// it returns the other branch's missing key alone, and formats lines where each store spells the error itself.
import type { ErrorObject } from "ajv";

// How telling a fault is, most first: a missing or extra key (0), a type, enum, or const (1), a union or not (2).
const DISTANCE: ReadonlyMap<string, number> = new Map([
  ["type", 1],
  ["enum", 1],
  ["const", 1],
  ["oneOf", 2],
  ["anyOf", 2],
  ["not", 2],
]);

// The segments of the error's pointer: the root is none, `/a/b` two.
function depthOf(error: ErrorObject): number {
  return error.instancePath.split("/").length - 1;
}

function distanceOf(error: ErrorObject): number {
  return DISTANCE.get(error.keyword) ?? 0;
}

/**
 * The error deepest in the value among those Ajv reports, by its pointer's segments; at one depth, a key missing or
 * over before a type, an enum, or a const, and those before a union's own keyword or a `not`; at one depth and
 * distance, the first reported. Nothing when none is.
 */
export function deepestError(
  errors: readonly ErrorObject[] | null | undefined,
): ErrorObject | undefined {
  return [...(errors ?? [])].sort(
    (a, b) => depthOf(b) - depthOf(a) || distanceOf(a) - distanceOf(b),
  )[0];
}
