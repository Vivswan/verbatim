// The variation two texts make where they first differ, for a plug-in's unstable-span tests: the first pair the
// word diff finds, carried with both whole texts, the way the build hands a plug-in a place the two runs disagreed on.

import { variations } from "../../../src/profile/measure/unstable.ts";
import type { Variation } from "../../../src/profile/store/records.ts";

/**
 * The variation at the first place `first` and `second` differ.
 *
 * @throws {Error} the two texts do not differ
 */
export function vary(first: string, second: string): Variation {
  const [pair] = variations(first, second);
  if (pair === undefined) throw new Error("the two texts do not differ");

  return { first: { text: first, span: pair.first }, second: { text: second, span: pair.second } };
}
