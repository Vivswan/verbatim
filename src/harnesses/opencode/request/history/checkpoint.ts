// What a completed compaction becomes in the next request, as 2.7.0 builds it over the compaction's row
// (runner/to-llm-message.ts): the checkpoint text with the lists its metadata recorded, or a provider compaction's
// window in place of the text; the escaped closing tag was measured in the fence, a list and a window were not.
// Which row keeps a window is the package's own reading (history.ts isNativeCompaction). history.ts decides before
// the builders run which window replays and keeps that rule (`replayable`) to itself, so it is spelled here; the
// builders would throw on a window the rule passes over.

import { isNativeCompaction, NativeWindow } from "@opencode/core/session/history";
import { Option, Schema } from "effect";
import { isJsonObject, type JsonObject } from "../../../../shared/json.ts";
import { type Built, type Row, rowsBuilt, sessionRow } from "./render.ts";

// A provider compaction's window decodes as the harness reads it (history.ts NativeWindow): canonical messages
// stored as JSON, a legacy metadata key renamed.
const decodeWindow = Schema.decodeUnknownOption(NativeWindow);

/** What a completed compaction renders: the row the harness reads and its messages, a replayed window marked `native`, or nothing where the harness passes it over. */
export type Checkpoint =
  | {
      readonly kind: "messages";
      readonly row: Row;
      readonly built: readonly Built[];
      readonly native: boolean;
    }
  | { readonly kind: "skipped" };

/** A completed compaction as the derive reads it: the step's summary, the text it kept, the record's fields that stay with that summary (write.ts compactionRetained), and the request's model under its provider entry. */
export interface CheckpointInput {
  readonly summary: string;
  readonly recent: string;
  readonly record: JsonObject;
  readonly stepId: number;
  readonly model: string;
  readonly pinned: string;
}

// Whether the row's window replays for the request (history.ts replayable): the row's model is the request's under
// its provider entry and the window decodes; the derive knows no credential, so the harness's credential check holds.
function replayable(input: CheckpointInput, window: unknown): boolean {
  const { model, pinned, record } = input;
  const row = record.model;

  return (
    isJsonObject(row) &&
    row.providerID === pinned &&
    row.id === model &&
    Option.isSome(decodeWindow(window))
  );
}

/**
 * What a completed compaction renders in the request. A row with a summary alone renders the checkpoint text. A
 * row keeping a provider compaction's window (`native.messages`) renders the window's messages in its place, then
 * the lists in a message of their own where it recorded any; a window the request's model cannot replay, or one
 * that does not decode, is skipped: the harness passes the row over without a summary and the messages before it
 * stay. Every message is named by the compaction's step.
 */
export function checkpointOf(input: CheckpointInput): Checkpoint {
  const { summary, recent, record, stepId, model, pinned } = input;
  const metadata = isJsonObject(record.metadata) ? record.metadata : {};
  const row = {
    ...record,
    type: "compaction",
    status: "completed",
    summary,
    metadata: { ...metadata, recent },
  };
  const stored = sessionRow(row);
  const native = isNativeCompaction(stored);
  if (native && !replayable(input, stored.native.messages)) return { kind: "skipped" };

  const built = rowsBuilt([row], model, pinned, { fixed: { from: "step", step: stepId } });

  return { kind: "messages", row, built, native };
}
