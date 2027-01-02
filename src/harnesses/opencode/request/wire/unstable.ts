// What varies in this harness's text between two probe runs, by the token the store's grammar owns around it.

import { spanNamer, type UnstableRule } from "../../../../profile/measure/unstable.ts";

// The Messages dialect's tool result text, as a string and as listed text blocks: where a cut result's note names its
// file (gaps `tool-output`), and where a result may carry a session or message id (a subagent's result names its
// child). A leaf a rule declares is named by its declaring rules alone, so every id that can stand there declares it.
const TOOL_RESULT_LEAVES = [
  "body.messages[*].content[*].content",
  "body.messages[*].content[*].content[*].text",
] as const;

const UNSTABLE_RULES: readonly UnstableRule[] = [
  { pattern: /(?<![0-9A-Za-z_])ses_[0-9A-Za-z]+/g, kind: "session-id", leaves: TOOL_RESULT_LEAVES },
  {
    pattern: /(?<![0-9A-Za-z_])(?:msg|prt)_[0-9A-Za-z]+/g,
    kind: "message-id",
    leaves: TOOL_RESULT_LEAVES,
  },
  { pattern: /(?<!\d)\d{13}(?!\d)/g, kind: "timestamp" },
  // The trace context 2.6.7 mints per request in two headers (measured), each in its whole form: B3's single header
  // as trace, span, the sampled flag, and the parent span; W3C's traceparent as version 00, trace, span, and flags 01.
  {
    pattern: /(?<![0-9a-f])[0-9a-f]{32}-[0-9a-f]{16}-1-[0-9a-f]{16}(?![0-9a-f])/g,
    kind: "trace-id",
  },
  { pattern: /(?<![0-9a-f])00-[0-9a-f]{32}-[0-9a-f]{16}-01(?![0-9a-f])/g, kind: "trace-id" },
  // The file a cut result's note names: `tool_` under tool-output, `sh_` under the shell tool's folder, each the
  // instant in hex and a tail the harness draws at random, one prefix held on both sides.
  {
    pattern: /(?<![0-9A-Za-z_])tool_[0-9a-f]{12}[0-9A-Za-z]{14}(?![0-9A-Za-z])/g,
    kind: "output-id",
    leaves: TOOL_RESULT_LEAVES,
  },
  {
    pattern: /(?<![0-9A-Za-z_])sh_[0-9a-f]{12}[0-9A-Za-z]{14}(?![0-9A-Za-z])/g,
    kind: "output-id",
    leaves: TOOL_RESULT_LEAVES,
  },
];

/**
 * What varies where the two probe runs disagreed, by the token around the span and the store's own grammars: a
 * `ses_` id is `session-id`, a `msg_` or `prt_` id is `message-id`, a millisecond epoch is `timestamp`, a B3 or
 * W3C trace context is `trace-id`, a saved output's file name is `output-id`.
 *
 * Nothing comes back for a variation no rule holds on both sides.
 */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
