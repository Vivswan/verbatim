// The session's instruction epoch (2.7.0 session/instruction-state.ts), read from the store in the placement the
// request is derived for: the day the system prompt's date line prints, and the date notice the runner stores
// before a turn on another day. The epoch is the store's, not the document's (GAPS `instruction-epoch`).
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import type { Turn } from "../../contract/records/records.ts";
import { DATE_SOURCE } from "../harness/records.ts";
import { instructionEpoch } from "../session/read.ts";

const DATE_VALUE = /^(?<year>\d{4})-\d{2}-(?<day>\d{2})$/;
// The day of a `Date.toDateString()` text, the form the epoch's date blob holds.
const DATE_TEXT = /^[A-Z][a-z]{2} (?<month>[A-Z][a-z]{2}) (?<day>\d{2}) (?<year>\d{4})$/;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** The text before the day in the notice the harness stores before a turn on another day than the epoch's (instructions/builtins.ts, the date source's `changed`), which it replays as a system message: a site of the date slot (derive.ts slotSite). */
export const DATE_NOW_PREFIX = "Today's date is now: ";
// The weekday and month named as the harness's `Date.toDateString()` spells them (en-US `Sep`, where en-GB has `Sept`).
const DATE_NAMES = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  weekday: "short",
  month: "short",
});

// The date-only form parses as UTC, so the local clock cannot move a day the zone skipped. The year prints as the
// slot spells it, since Intl prints the era year (0099 as 99, 0000 as 1). The CLI refuses a day the calendar lacks
// before it gets here.
export function dateText(value: string): string {
  const groups = DATE_VALUE.exec(value)?.groups;
  if (groups === undefined) {
    throw new Error(`the date slot takes YYYY-MM-DD, not ${JSON.stringify(value)}`);
  }

  const parts = DATE_NAMES.formatToParts(Date.parse(value));
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((found) => found.type === type)?.value ?? "";

  return `${part("weekday")} ${part("month")} ${groups.day} ${groups.year}`;
}

// The day as YYYY-MM-DD of the epoch's date blob, the `Date.toDateString()` text the harness hashed; a blob in
// any other form is refused by name, since the derive would print it where the harness prints its own.
function dayOfDateText(text: string): string {
  const groups = DATE_TEXT.exec(text)?.groups;
  const month = groups === undefined ? -1 : MONTHS.indexOf(groups.month ?? "");
  if (groups === undefined || month < 0) {
    throw new Error(
      `the instruction epoch's date is not in Date.toDateString() form: ${JSON.stringify(text)}`,
    );
  }

  return `${groups.year}-${String(month + 1).padStart(2, "0")}-${groups.day}`;
}

/** The session's instruction epoch: the sequence it started at, the day it started on and the day its values are current at, each as YYYY-MM-DD; none without an epoch. */
export interface InstructionEpoch {
  readonly start: number | undefined;
  readonly initial: string | undefined;
  readonly current: string | undefined;
}

const NONE: InstructionEpoch = { start: undefined, initial: undefined, current: undefined };

// The session's instruction epoch in the store under `home` (read.ts instructionEpoch): the date source's value at
// the epoch's start, which the system prompt prints, and its current value, which the next turn's observation
// compares the day to. The home is the placement's store copy, the harness home as it held the session before the
// turn (a build's turn); a request names none, since its live side writes a fresh session, which starts its epoch
// at the turn and prints the turn's own day, as does a home holding no store or no epoch for the session.
export function instructionEpochOf(home: string | undefined, sessionId: string): InstructionEpoch {
  const epoch = home === undefined ? undefined : instructionEpoch(home, sessionId);
  if (epoch === undefined) return NONE;

  // The date source's value is its `Date.toDateString()` text (instructions/builtins.ts); a blob of another shape
  // under its hash is a store the harness itself cannot render, refused by name.
  const day = (values: Readonly<Record<string, string>>): string | undefined => {
    const hash = values[DATE_SOURCE];
    if (hash === undefined) return undefined;
    const text = epoch.blobs[hash];
    if (typeof text !== "string") {
      throw new Error(
        `the instruction epoch's date blob ${hash} is no text: ${JSON.stringify(text)}`,
      );
    }

    return dayOfDateText(text);
  };

  return { start: epoch.start, initial: day(epoch.initial), current: day(epoch.current) };
}

/**
 * Whether a turn row replays at all, as the harness reads its history (session/history.ts messageEntries): an
 * instruction notice, a `system` row whose metadata names the `instructions` notice, replays only from the epoch's
 * start on, and never on a store holding no epoch, where the start reads as infinity; every other row replays. The
 * harness's other filter there, a `system` row before a native compaction, needs no rule here: a completed
 * compaction's checkpoint resets the history, so no row before it renders.
 *
 * @throws {Error} an instruction notice row without a sequence, which the store never holds (its `seq` column is
 *   not null): a row the epoch cannot place
 */
export function replaysNotice(row: JsonObject, epochStart: number | undefined): boolean {
  const notice =
    row.type === "system" && isJsonObject(row.metadata) && row.metadata.notice === "instructions";
  if (!notice) return true;
  if (typeof row.seq !== "number") {
    throw new Error(`an instruction notice row has no sequence: ${JSON.stringify(row)}`);
  }

  return row.seq >= (epochStart ?? Number.POSITIVE_INFINITY);
}

// The notice row the runner stores before a user turn's prompt where the day it observes differs from the epoch's
// current one (runner/llm.ts advanceToStep: prepareContext commits it, then inbox.promote stores the prompt): the
// date source's `changed` text under the `system` kind, which the derive replays and counts as it does a stored
// row; none without an epoch, on the epoch's own day, or with no day to compare. A manual compaction previews the
// observed values and neither commits nor sends an update (the runner's manual branch takes the preview's initial
// values and messages alone), so it stores none either.
export function dateNotice(
  epoch: InstructionEpoch,
  turn: Turn,
  day: string | undefined,
): JsonObject | undefined {
  if (turn.type !== "user" || epoch.current === undefined || day === undefined) return undefined;
  if (epoch.current === day) return undefined;

  return { type: "system", text: `${DATE_NOW_PREFIX}${dateText(day)}` };
}
