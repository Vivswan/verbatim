// What varies in this harness's text between two probe runs, by the token the store's grammar owns around it.

import { spanNamer, type UnstableRule } from "../../../../profile/measure/unstable.ts";

const UNSTABLE_RULES: readonly UnstableRule[] = [
  { pattern: /(?<![0-9A-Za-z_])ses_[0-9A-Za-z]+/g, kind: "session-id" },
  { pattern: /(?<![0-9A-Za-z_])(?:msg|prt)_[0-9A-Za-z]+/g, kind: "message-id" },
  { pattern: /(?<!\d)\d{13}(?!\d)/g, kind: "timestamp" },
  // The trace context 2.6.7 mints per request in two headers (measured), each in its whole form: B3's single header
  // as trace, span, the sampled flag, and the parent span; W3C's traceparent as version 00, trace, span, and flags 01.
  {
    pattern: /(?<![0-9a-f])[0-9a-f]{32}-[0-9a-f]{16}-1-[0-9a-f]{16}(?![0-9a-f])/g,
    kind: "trace-id",
  },
  { pattern: /(?<![0-9a-f])00-[0-9a-f]{32}-[0-9a-f]{16}-01(?![0-9a-f])/g, kind: "trace-id" },
];

/**
 * What varies where the two probe runs disagreed, by the token around the span and the store's own grammars: a
 * `ses_` id is `session-id`, a `msg_` or `prt_` id is `message-id`, a millisecond epoch is `timestamp`, a B3 or
 * W3C trace context is `trace-id`.
 *
 * Nothing comes back for a variation no rule holds on both sides.
 */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
