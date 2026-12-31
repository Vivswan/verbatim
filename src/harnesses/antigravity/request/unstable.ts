// What varies in this harness's text between two probe runs, by the token agy's grammar owns around it.

import {
  ISO_TIMESTAMP,
  spanNamer,
  type UnstableRule,
  UUID_PATTERN,
} from "../../../profile/measure/unstable.ts";
import { CLOCK_PLACES } from "./wire.ts";

// The conversation id agy spells twice in its system prompt, and the wall clock it stamps in three places: the new
// turn's local time line and a context summary's generation line (ISO 8601 with the machine's offset), and a resumed
// turn's restart notice (UTC seconds). The grammar holds a clock between the fixed text of its place alone: a
// timestamp anywhere else in a message, the clock's own label quoted by a tool's output or the user included, is
// content, and a difference there stands. The clock's leaf is declared, since the two runs of one build can stamp
// the same second at every turn (measured on 1.6.6 in the fence) and a leaf the runs agree on is otherwise unmarked
// (GAPS `timestamp`).
const CLOCK_LEAVES = ["body.messages[*].content"];
const CLOCK_GRAMMAR = Object.values(CLOCK_PLACES)
  .map(
    (place) =>
      `(?<=${RegExp.escape(place.before)})${ISO_TIMESTAMP.pattern.source}(?=${RegExp.escape(place.after)})`,
  )
  .join("|");
const CLOCK: UnstableRule = {
  pattern: new RegExp(CLOCK_GRAMMAR, "g"),
  kind: ISO_TIMESTAMP.kind,
  leaves: CLOCK_LEAVES,
};
const UNSTABLE_RULES: readonly UnstableRule[] = [
  { pattern: UUID_PATTERN, kind: "conversation-id" },
  CLOCK,
];

/**
 * What varies where the two probe runs disagreed, by the token around the span: a UUID is the conversation id, an
 * ISO 8601 time inside one of agy's three clock places is `timestamp`.
 *
 * Nothing comes back for a variation no rule holds on both sides.
 */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
