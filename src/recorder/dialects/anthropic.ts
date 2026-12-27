// The Anthropic voice: the answer side of the Messages dialect, the message and the event stream built from one
// list of content blocks (grammar: platform.claude.com/docs/en/build-with-claude/streaming). The recorder's own
// choices, which the code cannot show as such:
//   message_start counts one output token and no reasoning tokens
//   message_delta's usage carries the Message Delta Usage fields alone (platform.claude.com/docs/en/api/messages,
//   Message Delta Usage), cumulative, where the message carries the whole Usage object
//   container, stop_details, and diagnostics are null on the message; message_delta's delta carries container
//   and stop_details null beside the stop fields, the reference listing diagnostics on the message alone
//   a text block carries citations null and a tool_use block a direct caller, the fields the reference lists

import type { JsonObject } from "../../json.ts";
import { anthropic } from "../../request/dialects/anthropic.ts";
import type { Request } from "../../request/records.ts";
import type { ScriptedTurn, SseEvent, Stamp, Voice } from "../records.ts";
import { serialDigits } from "./util.ts";

const OPENING_OUTPUT_TOKENS = 1;
const MESSAGE_DELTA_USAGE_KEYS = [
  "input_tokens",
  "output_tokens",
  "cache_creation_input_tokens",
  "cache_read_input_tokens",
  "output_tokens_details",
  "server_tool_use",
];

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

// A key renderUsage stopped writing throws here instead of going missing from the event.
function deltaUsage(turn: ScriptedTurn): JsonObject {
  const usage = anthropic.renderUsage(turn.usage);

  return Object.fromEntries(
    MESSAGE_DELTA_USAGE_KEYS.map((key) => {
      const value = usage[key];
      if (value === undefined) throw new Error(`usage: renderUsage wrote no ${key}`);

      return [key, value];
    }),
  );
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
        usage: deltaUsage(turn),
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

/** The Anthropic voice, answering at /v1/messages. */
export const anthropicVoice: Voice<typeof anthropic.name> = {
  dialect: anthropic,
  message,
  events,
  error,
};
