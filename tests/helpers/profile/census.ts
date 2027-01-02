// The undeclared-site census as a test reads it: one set of values for every measured field, as a build whose calls
// share a placement and a day has, and the stored rows under them, with the prose a plug-in declares where a test
// pins that the census passes it over.
import type { SlotProse } from "../../../src/harnesses/contract/harness/harness.ts";
import {
  type MarkingValues,
  type MeasuredFields,
  type SlotRenderer,
  type SlotValues,
  undeclaredSiteGap,
  undeclaredSites,
} from "../../../src/profile/measure/slots.ts";
import type { TurnValues } from "../../../src/profile/store/records.ts";

/** A live body's values with nothing pinned over its reading, as every plug-in whose store fixes no value prints them. */
export function unpinned(values: SlotValues): TurnValues {
  return { read: values, pinned: {} };
}

/** One set of values for every measured field, as a build whose calls share a placement and a day has. */
export function markingOf(values: SlotValues): MarkingValues {
  const body = unpinned(values);

  return { prompt: values, turn: body, compact: body, members: {}, process: body };
}

/** The stored rows of a census under one set of values: the slot, its spelling, and the leaf, as the profile keeps them; `prose` as the plug-in declares it. */
export function censusNotes(
  marked: MeasuredFields,
  values: SlotValues,
  render: SlotRenderer,
  prose?: SlotProse,
): string[] {
  return undeclaredSites(marked, markingOf(values), render, undefined, prose).map(
    (site) => undeclaredSiteGap(site).note,
  );
}
