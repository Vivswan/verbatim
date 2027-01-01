// The end of an agy planner response in ATIF's words, by the one table the reader, the walk, and the renderer
// share: the planner's `stop_reason`, a name of agy's StopReason enum (exa.codeium_common_pb), is the step's stop
// reason and back. The table assumes agy stamps STOP_REASON_STOP_PATTERN on every planner step, a text answer and
// a tool call alike (unverified in the fence), so the step's kind tells the two apart; the word ATIF's schema
// lists stands where one fits, the enum's own name otherwise, and the step's record holds the name either way.
// The walk holds a name to the enum itself (store/schema.ts); the table holds the words alone.

interface StopReasonRow {
  readonly stop: string;
  readonly name: string;
  /** The row holds on a step with calls (true), without (false), or either (absent). */
  readonly call?: boolean;
}

// The pairs the table maps, ATIF's word first; every other enum name is its own word both ways.
const STOP_REASONS: readonly StopReasonRow[] = [
  { stop: "completed", name: "STOP_REASON_STOP_PATTERN", call: false },
  { stop: "tools", name: "STOP_REASON_STOP_PATTERN", call: true },
  { stop: "max_tokens", name: "STOP_REASON_MAX_TOKENS" },
  { stop: "refused", name: "STOP_REASON_CONTENT_FILTER" },
  { stop: "errored", name: "STOP_REASON_ERROR" },
  { stop: "cancelled", name: "STOP_REASON_CLIENT_CANCELED" },
];

/** The stop reason a planner's enum name reads as, on a step with calls or without; a name off the table is its own word. */
export function stopReasonOf(name: string, call: boolean): string;
export function stopReasonOf(name: string | undefined, call: boolean): string | undefined;
export function stopReasonOf(name: string | undefined, call: boolean): string | undefined {
  if (name === undefined) return undefined;

  const row = STOP_REASONS.find(
    (candidate) => candidate.name === name && (candidate.call ?? call) === call,
  );

  return row === undefined ? name : row.stop;
}

/** The enum name the writer spells `stop` with on a step with calls or without: the table's, else the word itself (the walk holds it to the enum). */
export function enumNameOf(stop: string, call: boolean): string {
  const row = STOP_REASONS.find(
    (candidate) => candidate.stop === stop && (candidate.call ?? call) === call,
  );

  return row === undefined ? stop : row.name;
}
