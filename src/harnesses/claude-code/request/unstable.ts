// What varies in this harness's text between two probe runs, by the grammars its store uses: the uuids it gives
// every row and the session, the ISO 8601 times it stamps, and the reminders a compaction leaves for the files read
// before it, which the two builds of 2.1.353 gave in different orders.

import {
  ISO_TIMESTAMP,
  spanNamer,
  type UnstableRule,
  UUID_PATTERN,
} from "../../../profile/measure/unstable.ts";

const FILE_REFERENCE: UnstableRule = {
  pattern: /Note: the file "[^"]*" was read or changed before this conversation was summarized/g,
  kind: "file-reference",
};
const UNSTABLE_RULES: readonly UnstableRule[] = [
  { pattern: UUID_PATTERN, kind: "uuid" },
  ISO_TIMESTAMP,
  FILE_REFERENCE,
];

/**
 * What varies where the two probe runs disagreed, by the token around the span: a UUID is `uuid`, an ISO 8601
 * time is `timestamp`, a compaction's file-reference reminder is `file-reference`.
 *
 * Nothing comes back for a variation no rule holds on both sides.
 */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
