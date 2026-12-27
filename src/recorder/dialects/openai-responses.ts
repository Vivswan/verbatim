// The Responses voice: the answer side of the OpenAI Responses dialect, the response and the event stream built
// from one list of output items (grammar: platform.openai.com/docs/api-reference/responses-streaming). The
// recorder's own choices, which the code cannot show as such:
//   the text events carry empty logprobs
//   a turn cut by max_tokens marks its last item incomplete, a status the response object lists
//   (platform.openai.com/docs/api-reference/responses/object)
//   the envelope echoes the request's settings where the response allows the value, the reference's default
//   otherwise (a null the request allows and the response does not falls back the same way)
//   tool_choice "auto" and reasoning null stand in where the reference documents no default; service_tier answers
//   "default" as the simulated served tier, apart from the request field's documented default "auto"
//   store is echoed although the schema lists it on the request alone: the reference's example payloads carry it
//   access_programs is never echoed: null on every response
//   every output_text part carries empty logprobs, the schema listing the field as required

import type { JsonObject, JsonValue } from "../../json.ts";
import { openaiResponses } from "../../request/dialects/openai-responses.ts";
import type { Request } from "../../request/records.ts";
import type { ScriptedTurn, SseEvent, Stamp, Voice } from "../records.ts";
import { openaiError, serialDigits } from "./util.ts";

const INCOMPLETE_REASON = "max_output_tokens";
const ECHOED: readonly Echoed[] = [
  { name: "temperature", fallback: 1, nullable: true },
  { name: "top_p", fallback: 1, nullable: true },
  { name: "tool_choice", fallback: "auto", nullable: false },
  { name: "tools", fallback: [], nullable: false },
  { name: "parallel_tool_calls", fallback: true, nullable: false },
  { name: "truncation", fallback: "disabled", nullable: true },
  { name: "text", fallback: { format: { type: "text" }, verbosity: "medium" }, nullable: false },
  { name: "reasoning", fallback: null, nullable: true },
  { name: "store", fallback: true, nullable: false },
  { name: "metadata", fallback: {}, nullable: true },
  { name: "instructions", fallback: null, nullable: true },
  { name: "max_output_tokens", fallback: null, nullable: true },
  { name: "previous_response_id", fallback: null, nullable: true },
  { name: "user", fallback: null, nullable: true },
  { name: "service_tier", fallback: "default", nullable: true },
  { name: "background", fallback: false, nullable: true },
];
const FIXED: JsonObject = { access_programs: null };

type ItemStatus = "completed" | "incomplete";

/** A request setting the response echoes: its value when the request sets none, and whether the response allows null. */
interface Echoed {
  readonly name: string;
  readonly fallback: JsonValue;
  readonly nullable: boolean;
}

type OutputText = {
  readonly type: "output_text";
  readonly text: string;
  readonly annotations: readonly JsonObject[];
  readonly logprobs: readonly JsonObject[];
};

type MessageItem = {
  readonly type: "message";
  readonly id: string;
  readonly status: ItemStatus;
  readonly role: "assistant";
  readonly content: readonly [OutputText];
};

type FunctionCallItem = {
  readonly type: "function_call";
  readonly id: string;
  readonly status: ItemStatus;
  readonly call_id: string;
  readonly name: string;
  readonly arguments: string;
};

type Item = MessageItem | FunctionCallItem;

interface Draft {
  readonly type: string;
  readonly fields: JsonObject;
}

// A turn with nothing to say has no message item, as the provider answers a bare function call. A turn cut by
// max_tokens was cut in its last item, which is the one marked incomplete.
function items(turn: ScriptedTurn, stamp: Stamp): Item[] {
  const output: Item[] = [];
  if (turn.text !== "") {
    output.push({
      type: "message",
      id: `msg_${serialDigits(stamp.serial)}_0`,
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text: turn.text, annotations: [], logprobs: [] }],
    });
  }

  for (const call of turn.tool_calls) {
    output.push({
      type: "function_call",
      id: `fc_${serialDigits(stamp.serial)}_${output.length}`,
      status: "completed",
      call_id: call.id,
      name: call.name,
      arguments: JSON.stringify(call.arguments),
    });
  }

  const last = output.at(-1);
  if (turn.stop === "max_tokens" && last !== undefined) {
    output[output.length - 1] = { ...last, status: "incomplete" };
  }

  return output;
}

// A turn cut off by max_tokens is an incomplete response, which the provider closes with response.incomplete.
function completion(turn: ScriptedTurn): { status: string; incomplete_details: JsonObject | null } {
  if (turn.stop === "max_tokens") {
    return { status: "incomplete", incomplete_details: { reason: INCOMPLETE_REASON } };
  }

  return { status: "completed", incomplete_details: null };
}

function echoedValue(field: Echoed, value: JsonValue | undefined): JsonValue {
  if (value === undefined) return field.fallback;

  if (value === null && !field.nullable) return field.fallback;

  return value;
}

function echoed(request: Request): JsonObject {
  const wire = openaiResponses.render(request);
  const fields: Record<string, JsonValue> = { ...FIXED };
  for (const field of ECHOED) fields[field.name] = echoedValue(field, wire[field.name]);

  return fields;
}

function envelope(
  output: readonly Item[],
  turn: ScriptedTurn,
  request: Request,
  stamp: Stamp,
): JsonObject {
  return {
    id: `resp_${serialDigits(stamp.serial)}`,
    object: "response",
    created_at: Math.floor(stamp.time.getTime() / 1000),
    ...completion(turn),
    error: null,
    model: request.model,
    ...echoed(request),
    output,
    usage: openaiResponses.renderUsage(turn.usage),
  };
}

function message(turn: ScriptedTurn, request: Request, stamp: Stamp): JsonObject {
  return envelope(items(turn, stamp), turn, request, stamp);
}

function draft(type: string, fields: JsonObject): Draft {
  return { type, fields };
}

function messageItemDrafts(item: MessageItem, output_index: number): Draft[] {
  const [part] = item.content;
  const place = { item_id: item.id, output_index, content_index: 0 };
  const opening = { ...item, status: "in_progress", content: [] };

  return [
    draft("response.output_item.added", { output_index, item: opening }),
    draft("response.content_part.added", { ...place, part: { ...part, text: "" } }),
    draft("response.output_text.delta", { ...place, delta: part.text, logprobs: [] }),
    draft("response.output_text.done", { ...place, text: part.text, logprobs: [] }),
    draft("response.content_part.done", { ...place, part }),
    draft("response.output_item.done", { output_index, item }),
  ];
}

function functionCallDrafts(item: FunctionCallItem, output_index: number): Draft[] {
  const place = { item_id: item.id, output_index };
  const opening = { ...item, status: "in_progress", arguments: "" };

  return [
    draft("response.output_item.added", { output_index, item: opening }),
    draft("response.function_call_arguments.delta", { ...place, delta: item.arguments }),
    draft("response.function_call_arguments.done", { ...place, arguments: item.arguments }),
    draft("response.output_item.done", { output_index, item }),
  ];
}

function itemDrafts(item: Item, output_index: number): Draft[] {
  if (item.type === "message") return messageItemDrafts(item, output_index);

  return functionCallDrafts(item, output_index);
}

function events(turn: ScriptedTurn, request: Request, stamp: Stamp): SseEvent[] {
  const output = items(turn, stamp);
  const final = envelope(output, turn, request, stamp);
  const opening = {
    ...final,
    status: "in_progress",
    incomplete_details: null,
    output: [],
    usage: null,
  };
  const drafts = [
    draft("response.created", { response: opening }),
    draft("response.in_progress", { response: opening }),
    ...output.flatMap(itemDrafts),
    draft(`response.${completion(turn).status}`, { response: final }),
  ];

  return drafts.map(({ type, fields }, sequence_number) => ({
    event: type,
    data: { type, sequence_number, ...fields },
  }));
}

/** The Responses voice, answering at /v1/responses. */
export const openaiResponsesVoice: Voice<typeof openaiResponses.name> = {
  dialect: openaiResponses,
  message,
  events,
  error: openaiError,
};
