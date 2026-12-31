// The end state of a Codex thread in ATIF's words, by the one table the reader, the walk, and the writer share.
// A response's last item spells how the response ended: its Responses status, and the reason the hub's
// hand-written rollouts put beside an incomplete one; Codex 0.180.0 stores the status alone (`models.rs`). The
// last turn's end event spells how the run ended: `task_complete`, with its `error` on a failed turn
// (`core/src/tasks/mod.rs`), or `turn_aborted`; an `error` event never reaches the rollout (`rollout/src/policy.rs`).
// The word ATIF's schema lists stands where one fits, the harness's own word otherwise; the kept item and the kept
// line hold the harness's exact words either way.

import type { ErrorInfo } from "../../../atif/document/records.ts";
import { compact } from "../../../request/util.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import type { ContextLine } from "./records.ts";

/** How a stored item spells a response's end: its status, and the reason beside an incomplete one. */
export interface ItemStatus {
  readonly status: string;
  readonly reason?: string;
}

/** The last turn's end as the trajectory carries it. */
export interface TurnEnd {
  readonly status: string;
  readonly error?: ErrorInfo;
}

/** The item status a stop reason is written with, or why none is: the table's reason as the walk names it, or the word the status would read back as with the sentence spelled from it. */
export type Spelling =
  | { readonly kind: "item"; readonly item: ItemStatus }
  | { readonly kind: "refused"; readonly refused: string }
  | {
      readonly kind: "readsBack";
      readonly readsBackAs: string;
      readonly sentence: (word: string) => string;
    };

interface StopReasonRow extends ItemStatus {
  readonly stop: string;
  /** The row holds on a call item (true), a message item (false), or either (absent). */
  readonly call?: boolean;
}

/** How a step's last item ends it: a message or a call carries the status its stop reason reads from; any other item (a reasoning item, whose pinned variant has no status) carries none. */
export type ItemEnd = "message" | "call" | "none";

// The statuses the Responses API gives an output item; Codex stores one as read and sends it back on resume.
const ITEM_STATUSES: readonly string[] = ["in_progress", "completed", "incomplete"];

const TASK_STARTED = "task_started";
const TASK_COMPLETE = "task_complete";
const TURN_ABORTED = "turn_aborted";
const CONTEXT_WINDOW_EXCEEDED = "context_window_exceeded";

// The pairs the table maps, ATIF's word first: a completed message, a completed call (the response stopped to
// call tools), two of the reasons the Responses API gives an incomplete response (the others read as incomplete),
// and the two response states the hub's rollouts put on an item. The last two are read alone: no item status
// spells a failure or a cancellation.
const STOP_REASONS: readonly StopReasonRow[] = [
  { stop: "completed", status: "completed", call: false },
  { stop: "tools", status: "completed", call: true },
  { stop: "max_tokens", status: "incomplete", reason: "max_output_tokens" },
  { stop: "refused", status: "incomplete", reason: "content_filter" },
  { stop: "errored", status: "failed" },
  { stop: "cancelled", status: "cancelled" },
];

/** The status and reason a stored item carries, where it carries a status. */
export function itemStatusOf(item: JsonObject): ItemStatus | undefined {
  if (typeof item.status !== "string") return undefined;

  const details = isJsonObject(item.incomplete_details) ? item.incomplete_details : undefined;

  return compact({
    status: item.status,
    reason: typeof details?.reason === "string" ? details.reason : undefined,
  });
}

// The stop reason a status reads as on a call or a message: the table's, the status itself off the table.
function tableStop(item: ItemStatus, call: boolean): string {
  const row = STOP_REASONS.find(
    (candidate) =>
      candidate.status === item.status &&
      candidate.reason === item.reason &&
      (candidate.call ?? call) === call,
  );

  return row === undefined ? item.status : row.stop;
}

/**
 * The stop reason a last item reads as, by how it ends the step: a message's or a call's status through the table,
 * the status itself off the table; a call with no status is still a call the response stopped to make (`tools`), a
 * message with none ends the response with none, and an item of no other kind ends it with none whatever it carries.
 */
export function stopReasonOf(item: ItemStatus | undefined, end: ItemEnd): string | undefined {
  if (end === "none") return undefined;

  const call = end === "call";
  if (item === undefined) return call ? "tools" : undefined;

  return tableStop(item, call);
}

/**
 * How the writer spells `stop` on a last item that is a call or a message: the table's pair for that kind of item,
 * else its pair for the other kind (whose status the read-back then names, `tools` on a message reading as
 * `completed`), else the word itself where it is an item status; refused where no item status spells it, or where
 * the status reads back as another word, naming that word.
 */
export function spellingOf(stop: string, call: boolean): Spelling {
  const row =
    STOP_REASONS.find(
      (candidate) => candidate.stop === stop && (candidate.call ?? call) === call,
    ) ?? STOP_REASONS.find((candidate) => candidate.stop === stop);
  let item: ItemStatus | undefined;
  if (row !== undefined) item = compact({ status: row.status, reason: row.reason });
  else if (ITEM_STATUSES.includes(stop)) item = { status: stop };
  if (item === undefined || !ITEM_STATUSES.includes(item.status)) {
    return {
      kind: "refused",
      refused: `no item status spells it: Codex stores a response's end as its last item's status, ${ITEM_STATUSES.join(", ")} (the Responses output item's), and a failure or a cancellation on the turn's end event`,
    };
  }

  const back = tableStop(item, call);
  if (back !== stop) {
    const status = item.status;

    return {
      kind: "readsBack",
      readsBackAs: back,
      sentence: (word) =>
        `would read back as ${JSON.stringify(word)}: the last item is a ${call ? "call" : "message"}, whose status ${JSON.stringify(status)} reads as that`,
    };
  }

  return { kind: "item", item };
}

/** The item with its status and reason spelled as `item` says, the reason's key gone where it carries none. */
export function withItemStatus(stored: JsonObject, item: ItemStatus): JsonObject {
  const { incomplete_details: _details, ...rest } = stored;

  return {
    ...rest,
    status: item.status,
    ...(item.reason === undefined ? {} : { incomplete_details: { reason: item.reason } }),
  };
}

// The code of a `codex_error_info`: a plain variant is its string, a variant with fields is the one key of its
// object (`CodexErrorInfoWire` in codex_error_info.rs), and anything else names none.
function codeOf(info: unknown): string | undefined {
  if (typeof info === "string") return info;
  if (!isJsonObject(info)) return undefined;

  const keys = Object.keys(info);

  return keys.length === 1 ? keys[0] : undefined;
}

/** The ATIF error an `ErrorEvent` object carries: its message, and its `codex_error_info` as the code; none without either. */
export function errorInfoOf(event: unknown): ErrorInfo | undefined {
  if (!isJsonObject(event)) return undefined;

  const info: ErrorInfo = compact({
    code: codeOf(event.codex_error_info),
    message: typeof event.message === "string" ? event.message : undefined,
  });

  return Object.keys(info).length === 0 ? undefined : info;
}

// A completed turn's end: completed without an error; with one, failed, as Codex's own replay marks a turn whose
// task_complete carries a terminal error (`handle_turn_complete` in thread_history.rs), context_limit when the
// context window was exceeded.
function completedEnd(error: unknown): TurnEnd {
  const info = errorInfoOf(error);
  if (info === undefined) return { status: "completed" };

  return {
    status: info.code === CONTEXT_WINDOW_EXCEEDED ? "context_limit" : "failed",
    error: info,
  };
}

/**
 * The end of the last turn the kept event lines record, in file order: none once a turn started that no end event
 * closes (the turn is in progress, and the file derives the status from the steps), else the end of the last
 * turn that closed.
 */
export function turnEndOf(lines: readonly ContextLine[]): TurnEnd | undefined {
  let end: TurnEnd | undefined;
  for (const line of lines) {
    if (line.type !== "event_msg") continue;

    const payload = line.payload as unknown as JsonObject;
    if (payload.type === TASK_STARTED) end = undefined;
    else if (payload.type === TASK_COMPLETE) end = completedEnd(payload.error);
    else if (payload.type === TURN_ABORTED) {
      end = compact({ status: "cancelled", error: errorInfoOf(payload.error) });
    }
  }

  return end;
}
