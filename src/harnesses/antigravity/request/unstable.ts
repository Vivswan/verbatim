// What varies in this harness's text between two probe runs, by the token agy's grammar owns around it.

import {
  ISO_TIMESTAMP,
  type StampedRule,
  spanNamer,
  type UnstableRule,
  UUID_PATTERN,
} from "../../../profile/measure/unstable.ts";
import { CLOCK_PLACES, type ClockPlace } from "./wire.ts";

// The conversation id agy spells twice in its system prompt, and the wall clock it stamps into a user turn's local
// time line, a context summary's generation line (ISO 8601 with the machine's offset), and the restart notice (UTC
// seconds). The clock's rule is stamped: against a live request the derive's own stamps settle a message's content
// (`stamps` on the part), and the framed grammar serves the comparisons with no derived request, the build's two
// runs and a stored profile against a rebuilt one. The leaf is declared, since the two runs of one build can stamp
// the same second at every turn (measured on 1.6.6 in the fence) and a leaf the runs agree on is otherwise unmarked
// (GAPS `timestamp`).
const CLOCK_LEAVES = ["body.messages[*].content"];
// A place's grammar: the stamp between its fixed text, held to the message's frame: the whole message, its head,
// or the text after the frame's last close.
function placeGrammar(place: ClockPlace): string {
  const before = RegExp.escape(place.before);
  const after = RegExp.escape(place.after);
  const stamp = ISO_TIMESTAMP.pattern.source;

  switch (place.frame.kind) {
    case "message":
      return `(?<=^${before})${stamp}(?=${after}$)`;
    case "head":
      return `(?<=^${before})${stamp}(?=${after})`;
    case "afterLastClose":
      return `(?<=${before})${stamp}(?=${after})(?![\\s\\S]*${RegExp.escape(place.frame.close)})`;
  }
}

const CLOCK_GRAMMAR = Object.values(CLOCK_PLACES).map(placeGrammar).join("|");
const CLOCK: StampedRule = {
  pattern: new RegExp(CLOCK_GRAMMAR, "g"),
  kind: ISO_TIMESTAMP.kind,
  leaves: CLOCK_LEAVES,
  token: ISO_TIMESTAMP.pattern,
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
