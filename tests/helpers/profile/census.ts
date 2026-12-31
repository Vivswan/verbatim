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

/** One set of values for every measured field, as a build whose calls share a placement and a day has. */
export function markingOf(values: SlotValues): MarkingValues {
  return { prompt: values, turn: values, compact: values, members: {}, process: values };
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
