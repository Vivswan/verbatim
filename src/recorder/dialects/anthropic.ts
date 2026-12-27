// The Anthropic voice: the answer side of the Messages dialect, the message and the event stream built from one
// list of content blocks (grammar: platform.claude.com/docs/en/build-with-claude/streaming). The recorder's own
// choices, which the code cannot show as such:
//   message_start counts one output token and no reasoning tokens
//   message_delta carries the full rendered usage, not output_tokens alone
//   a count body without max_tokens borrows a budget for the parse and has it taken back
//   container, stop_details, and diagnostics are null on the message; message_delta's delta carries container
//   and stop_details null beside the stop fields, the reference listing diagnostics on the message alone
//   a text block carries citations null and a tool_use block a direct caller, the fields the reference lists
import { anthropic } from "../../request/dialects/anthropic.ts";
import { compact, isObject } from "../../request/dialects/util.ts";
import type { Harness, JsonObject, Request } from "../../request/records.ts";
import type { ScriptedTurn, SseEvent, Stamp, Voice } from "../records.ts";
import { serialDigits } from "./util.ts";

const NAME = "anthropic";
const OPENING_OUTPUT_TOKENS = 1;
const BORROWED_BUDGET = 1;

type Block =
  | { readonly type: "text"; readonly text: string; readonly citations: null }
  | {
      readonly type: "tool_use";
      readonly id: string;
      readonly name: string;
      readonly caller: { readonly type: "direct" };
      readonly input: JsonObject;
    };

// A turn with nothing to say has no text block, as the provider answers a bare tool call.
function blocks(turn: ScriptedTurn): Block[] {
  const content: Block[] = [];
  if (turn.text !== "") content.push({ type: "text", text: turn.text, citations: null });

  for (const call of turn.tool_calls) {
    content.push({
      type: "tool_use",
      id: call.id,
      name: call.name,
      caller: { type: "direct" },
      input: call.arguments,
    });
  }

  return content;
}

function envelope(
  content: readonly Block[],
  turn: ScriptedTurn,
  request: Request,
  stamp: Stamp,
): JsonObject {
  return {
    id: `msg_${serialDigits(stamp.serial)}`,
    type: "message",
    role: "assistant",
    model: request.model,
    content,
    stop_reason: turn.stop,
    stop_sequence: null,
    stop_details: null,
    container: null,
    diagnostics: null,
    usage: anthropic.renderUsage(turn.usage),
  };
}

function message(turn: ScriptedTurn, request: Request, stamp: Stamp): JsonObject {
  return envelope(blocks(turn), turn, request, stamp);
}

// The block as it opens (empty), and the one delta that fills it.
function openingAndDelta(block: Block): readonly [JsonObject, JsonObject] {
  if (block.type === "text") {
    return [
      { ...block, text: "" },
      { type: "text_delta", text: block.text },
    ];
  }

  return [
    { ...block, input: {} },
    { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
  ];
}

function blockEvents(block: Block, index: number): SseEvent[] {
  const [opening, delta] = openingAndDelta(block);

  return [
    {
      event: "content_block_start",
      data: { type: "content_block_start", index, content_block: opening },
    },
    { event: "content_block_delta", data: { type: "content_block_delta", index, delta } },
    { event: "content_block_stop", data: { type: "content_block_stop", index } },
  ];
}

function events(turn: ScriptedTurn, request: Request, stamp: Stamp): SseEvent[] {
  const content = blocks(turn);
  const final = envelope(content, turn, request, stamp);
  const started = { ...turn.usage, output_tokens: OPENING_OUTPUT_TOKENS, reasoning_tokens: 0 };
  const opening = {
    ...final,
    content: [],
    stop_reason: null,
    usage: anthropic.renderUsage(started),
  };

  return [
    { event: "message_start", data: { type: "message_start", message: opening } },
    ...content.flatMap(blockEvents),
    {
      event: "message_delta",
      data: {
        type: "message_delta",
        delta: { stop_reason: turn.stop, stop_sequence: null, container: null, stop_details: null },
        usage: anthropic.renderUsage(turn.usage),
      },
    },
    { event: "message_stop", data: { type: "message_stop" } },
  ];
}

function error(message: string, stamp: Stamp): JsonObject {
  return {
    type: "error",
    error: { type: "invalid_request_error", message },
    request_id: `req_${serialDigits(stamp.serial)}`,
  };
}

/** What POST /v1/messages/count_tokens answers: the whole prompt's count, cached tokens included. */
export function countTokens(next: ScriptedTurn): JsonObject {
  return { input_tokens: next.usage.input_tokens };
}

/**
 * The count endpoint's body parsed as the Messages reader reads it. That reader requires max_tokens, which a
 * count body has no place for, so one is lent for the parse and taken back from the record.
 *
 * @throws {Error} whatever the Messages reader refuses
 */
export function parseCountBody(wire: unknown, harness: Harness): Request {
  if (!isObject(wire) || wire.max_tokens !== undefined) return anthropic.parse(wire, harness);

  const parsed = anthropic.parse({ ...wire, max_tokens: BORROWED_BUDGET }, harness);

  return { ...parsed, params: compact({ ...parsed.params, max_tokens: undefined }) };
}

/** The Anthropic voice, answering at /v1/messages. */
export const anthropicVoice: Voice = {
  name: NAME,
  dialect: anthropic,
  message,
  events,
  error,
};
