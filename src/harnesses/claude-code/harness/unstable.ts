// What varies in this harness's text between two probe runs, by the grammars its store uses: the uuids it gives
// every row and the session, the ISO 8601 times it stamps, the reminders a compaction leaves for the files read
// before it, which the two builds of 2.1.353 gave in different orders, and the name it draws for a persisted
// output's file (GAPS `persisted-name`), which the derive fixes by the call id where no record keeps the drawn one;
// and the one message it adds on its own timing, the skills listing announced again on a later turn of one process.

import {
  ISO_TIMESTAMP,
  spanNamer,
  type UnstableRule,
  UUID_PATTERN,
} from "../../../profile/measure/unstable.ts";
import type { UnstableMessage } from "../../../profile/store/records.ts";
import { SKILLS_HEADER } from "../listings/skills.ts";
import { REMINDER_CLOSE, REMINDER_OPEN } from "../request/blocks.ts";

const FILE_REFERENCE: UnstableRule = {
  pattern: /Note: the file "[^"]*" was read or changed before this conversation was summarized/g,
  kind: "file-reference",
};
const PERSISTED_NAME: UnstableRule = {
  pattern: /tool-results\/b[0-9a-z]{8}\.txt/g,
  kind: "persisted-name",
};
const UNSTABLE_RULES: readonly UnstableRule[] = [
  { pattern: UUID_PATTERN, kind: "uuid" },
  ISO_TIMESTAMP,
  FILE_REFERENCE,
  PERSISTED_NAME,
];

// The skills listing as a skill_listing row renders it after the session's opening: the heading, a blank line, and
// one entry per line, inside a system-reminder where the string's layout wraps its pieces, bare where it does not;
// one tag without the other is no listing the harness sends (GAPS `skill-listing`).
const LISTING = `${RegExp.escape(SKILLS_HEADER)}\\n\\n- [^\\n]*(?:\\n- [^\\n]*)*`;
const SKILL_LISTING: UnstableMessage = {
  kind: "skill-listing",
  role: "system",
  pattern: new RegExp(
    `${RegExp.escape(REMINDER_OPEN)}${LISTING}${RegExp.escape(REMINDER_CLOSE)}|${LISTING}`,
    "g",
  ),
  history: "continuous",
};

/**
 * What varies where the two probe runs disagreed, by the token around the span: a UUID is `uuid`, an ISO 8601
 * time is `timestamp`, a compaction's file-reference reminder is `file-reference`, a persisted output's file name
 * inside its block is `persisted-name`; and the message the harness sends on its own timing, the skills listing
 * announced again, by its kind `skill-listing`.
 *
 * Nothing comes back for a variation no rule holds on both sides.
 */
export const unstableSpan = spanNamer(UNSTABLE_RULES, [SKILL_LISTING]);
