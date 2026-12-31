// What varies in this harness's text between two probe runs, by the token agy's grammar owns around it.

import {
  ISO_TIMESTAMP,
  spanNamer,
  type UnstableRule,
  UUID_PATTERN,
} from "../../../profile/measure/unstable.ts";
import { LOCAL_TIME_LABEL, NOTICE_TIME_LABEL, SUMMARY_TIME_LABEL } from "./wire.ts";

// The conversation id agy spells twice in its system prompt, and the wall clock it stamps behind three labels: the
// new turn's local time line and a context summary's generation line (ISO 8601 with the machine's offset), and a
// resumed turn's restart notice (UTC seconds). A timestamp elsewhere in a message is the model's or a tool's, so
// the grammar holds the clock behind its labels alone. The clock's leaf is declared, since the two runs of one build can stamp the same second at every turn
// (measured on 1.6.6 in the fence) and a leaf the runs agree on is otherwise unmarked (GAPS `timestamp`).
const CLOCK_LEAVES = ["body.messages[*].content"];
const CLOCK_LABELS = [LOCAL_TIME_LABEL, NOTICE_TIME_LABEL, SUMMARY_TIME_LABEL]
  .map((label) => `(?<=${RegExp.escape(label)})`)
  .join("|");
const CLOCK: UnstableRule = {
  pattern: new RegExp(`(?:${CLOCK_LABELS})${ISO_TIMESTAMP.pattern.source}`, "g"),
  kind: ISO_TIMESTAMP.kind,
  leaves: CLOCK_LEAVES,
};
const UNSTABLE_RULES: readonly UnstableRule[] = [
  { pattern: UUID_PATTERN, kind: "conversation-id" },
  CLOCK,
];

/**
 * What varies where the two probe runs disagreed, by the token around the span: a UUID is the conversation id, an
 * ISO 8601 time behind one of agy's three clock labels is `timestamp`.
 *
 * Nothing comes back for a variation no rule holds on both sides.
 */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
