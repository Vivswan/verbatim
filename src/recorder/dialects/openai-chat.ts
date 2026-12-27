// The Chat voice: the answer side of the OpenAI Chat Completions dialect, the completion and the chunk stream
// built from one assistant message (grammar: platform.openai.com/docs/api-reference/chat-streaming). The
// recorder's own choices, which the code cannot show as such:
//   a message of tool calls alone has null content, in the completion and in the opening role chunk
//   the usage chunk, and the null usage on the other chunks, only under stream_options.include_usage true
import { openaiChat } from "../../request/dialects/openai-chat.ts";
import { isObject } from "../../request/dialects/util.ts";
import type { JsonObject, Request } from "../../request/records.ts";
import type { ScriptedTurn, SseEvent, Stamp, StopReason, Voice } from "../records.ts";
import { openaiError, serialDigits } from "./util.ts";

const NAME = "openai-chat";
const DONE = "[DONE]";
const FINISH_REASONS: Readonly<Record<StopReason, string>> = {
  end_turn: "stop",
  tool_use: "tool_calls",
  max_tokens: "length",
};

type ToolCall = {
  readonly id: string;
  readonly type: "function";
  readonly function: { readonly name: string; readonly arguments: string };
};

type AssistantMessage = {
  readonly role: "assistant";
  readonly content: string | null;
  readonly refusal: null;
  readonly tool_calls: readonly ToolCall[];
};

// A message of tool calls alone has null content; `assistantMessage` is the one place that decides it.
function assistantMessage(turn: ScriptedTurn): AssistantMessage {
  const tool_calls = turn.tool_calls.map((call) => ({
    id: call.id,
    type: "function" as const,
    function: { name: call.name, arguments: JSON.stringify(call.arguments) },
  }));

  return {
    role: "assistant",
    content: turn.text === "" ? null : turn.text,
    refusal: null,
    tool_calls,
  };
}

// The provider leaves tool_calls out of a message that has none.
function rendered(message: AssistantMessage): JsonObject {
  const { tool_calls, ...rest } = message;
  if (tool_calls.length === 0) return rest;

  return message;
}

function envelope(request: Request, stamp: Stamp, object: string): JsonObject {
  return {
    id: `chatcmpl-${serialDigits(stamp.serial)}`,
    object,
    created: Math.floor(stamp.time.getTime() / 1000),
    model: request.model,
  };
}

function message(turn: ScriptedTurn, request: Request, stamp: Stamp): JsonObject {
  const choice = {
    index: 0,
    message: rendered(assistantMessage(turn)),
    logprobs: null,
    finish_reason: FINISH_REASONS[turn.stop],
  };

  return {
    ...envelope(request, stamp, "chat.completion"),
    choices: [choice],
    usage: openaiChat.renderUsage(turn.usage),
  };
}

// The role chunk opens the text with an empty string when text follows, with null otherwise: the recorder's
// choice, as the header says.
function deltas(message: AssistantMessage): JsonObject[] {
  const opening = message.content === null ? null : "";
  const out: JsonObject[] = [{ role: message.role, content: opening, refusal: message.refusal }];
  if (message.content !== null) out.push({ content: message.content });

  message.tool_calls.forEach((call, index) => {
    const head = { index, ...call, function: { ...call.function, arguments: "" } };
    out.push({ tool_calls: [head] });
    out.push({ tool_calls: [{ index, function: { arguments: call.function.arguments } }] });
  });

  return out;
}

// stream_options is no neutral field, so the dialect leaves it in the extras, where the voice reads it.
function countsUsage(request: Request): boolean {
  const options = request.params.extras?.stream_options;

  return isObject(options) && options.include_usage === true;
}

function events(turn: ScriptedTurn, request: Request, stamp: Stamp): SseEvent[] {
  const head = envelope(request, stamp, "chat.completion.chunk");
  const counted = countsUsage(request);
  const chunk = (delta: JsonObject, finish_reason: string | null): SseEvent => {
    const data = { ...head, choices: [{ index: 0, delta, logprobs: null, finish_reason }] };
    if (!counted) return { data };

    return { data: { ...data, usage: null } };
  };
  const out = deltas(assistantMessage(turn)).map((delta) => chunk(delta, null));
  out.push(chunk({}, FINISH_REASONS[turn.stop]));
  if (counted)
    out.push({ data: { ...head, choices: [], usage: openaiChat.renderUsage(turn.usage) } });
  out.push({ data: DONE });

  return out;
}

/** The Chat voice, answering at /v1/chat/completions. */
export const openaiChatVoice: Voice = {
  name: NAME,
  dialect: openaiChat,
  message,
  events,
  error: openaiError,
};
