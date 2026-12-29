// What varies in this harness's text between two probe runs, by the grammars its store uses: the uuids it gives
// every row and the session, and the ISO 8601 times it stamps.

import {
  ISO_TIMESTAMP,
  spanNamer,
  type UnstableRule,
  UUID_PATTERN,
} from "../../../profile/measure/unstable.ts";

const UNSTABLE_RULES: readonly UnstableRule[] = [
  { pattern: UUID_PATTERN, kind: "uuid" },
  ISO_TIMESTAMP,
];

/**
 * What varies where the two probe runs disagreed, by the token around the span: a UUID is `uuid`, an ISO 8601
 * time is `timestamp`.
 *
 * @throws {Error} no rule's match holds the span on both sides, naming the slices
 */
export const unstableSpan = spanNamer(UNSTABLE_RULES);
