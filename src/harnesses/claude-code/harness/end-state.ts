// The end of a Claude Code response in ATIF's words, by the one table the reader, the walk, and the writer share:
// the assistant row's `stop_reason`, the Messages API's word, is the step's stop reason and back, the response's
// calls telling `end_turn` apart (a response with calls stopped to call tools, whatever word the row holds). The
// word ATIF's schema lists stands where one fits, the API's own word otherwise, and the row under the step's
// record holds the API's word either way.

interface StopReasonRow {
  readonly stop: string;
  readonly row: string;
  /** The row holds on a response with calls (true), without (false), or either (absent). */
  readonly call?: boolean;
}

// The pairs the table maps, ATIF's word first, the writer's word for a stop its first row's; every other word
// (`stop_sequence`, `pause_turn`, `schema_enforcement_failed`) is its own both ways.
const STOP_REASONS: readonly StopReasonRow[] = [
  { stop: "completed", row: "end_turn", call: false },
  { stop: "tools", row: "tool_use" },
  { stop: "tools", row: "end_turn", call: true },
  { stop: "max_tokens", row: "max_tokens" },
  { stop: "refused", row: "refusal" },
  { stop: "context_limit", row: "model_context_window_exceeded" },
  { stop: "timed_out", row: "server_timeout" },
];

/** The stop reason a row's word reads as, on a response with calls or without; a word off the table is its own. */
export function stopReasonOf(row: string | undefined, call: boolean): string | undefined {
  if (row === undefined) return undefined;

  const found = STOP_REASONS.find(
    (candidate) => candidate.row === row && (candidate.call ?? call) === call,
  );

  return found === undefined ? row : found.stop;
}

/** The row's word the writer spells `stop` with: the table's, else the word itself. */
export function rowStopReasonOf(stop: string): string {
  return STOP_REASONS.find((candidate) => candidate.stop === stop)?.row ?? stop;
}

/** Why `stop` is refused on a response with calls or without: the word the writer spells it with reads back as another (an API word given as ATIF's, `completed` on a response with calls); none where it reads back as itself. */
export function readsBackAs(stop: string, call: boolean): string | undefined {
  const back = stopReasonOf(rowStopReasonOf(stop), call);

  return back === stop ? undefined : back;
}
