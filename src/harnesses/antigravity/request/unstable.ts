// What varies in this harness's text between two probe runs, by the token agy's grammar owns around it.

import {
  ISO_TIMESTAMP,
  spanNamer,
  type UnstableRule,
  UUID_PATTERN,
} from "../../../profile/measure/unstable.ts";

// The conversation id agy spells twice in its system prompt, and the wall clock it stamps into the new turn's local
// time line (ISO 8601 with the machine's offset) and a resumed turn's restart notice (UTC seconds).
const UNSTABLE_RULES: readonly UnstableRule[] = [
  { pattern: UUID_PATTERN, kind: "conversation-id" },
  ISO_TIMESTAMP,
];

/**
 * What varies where the two probe runs disagreed, by the token around the span: a UUID is the conversation id, an
 * ISO 8601 time is `timestamp`.
 *
 * Nothing comes back for a variation no rule holds on both sides.
 */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
