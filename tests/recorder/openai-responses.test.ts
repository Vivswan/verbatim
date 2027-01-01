// The Responses voice against the provider's documented shapes: an output item the SDKs' schemas reject, an
// event missing from the sequence the streaming reference lists, a sequence number off by one, or usage written
// under the wrong detail key would pass the recorder and fail inside the harness. A call of a tool the request
// declares custom (a grammar or free text in place of parameters) is a custom tool call item whose input is the
// text: answered as a function call, the harness ran the tool all the same and sent its output back as a
// `custom_tool_call_output` item, which the dialect read as an opaque part and the probe runner, reading tool
// results alone, took for no result (opencode 2.7.0 sends `patch` that way to a model listed with
// `capabilities.freeform`, and the build stopped at its edit step).
import { expect, setDefaultTimeout, test } from "bun:test";
import { openaiResponsesVoice } from "../../src/recorder/openai-responses.ts";
import type { ScriptedTurn, SseEvent, Stamp } from "../../src/recorder/records.ts";
import { openaiResponses } from "../../src/request/openai-responses.ts";
import type { JsonObject, JsonValue } from "../../src/shared/json.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";
import { fixtures, HARNESS, HEAD } from "../request/fixtures.ts";
import { toolTurn } from "./turns.ts";

setDefaultTimeout(STORE_CAP);

const WIRES = new Map(fixtures("openai-responses"));
const TOOL_CALL_WIRE = WIRES.get("tool-call") as JsonObject;
const REQUEST = openaiResponses.parse(TOOL_CALL_WIRE, HARNESS, HEAD);
const STAMP: Stamp = { serial: 7, time: new Date("2026-01-02T03:04:05Z") };
const CREATED_AT = 1_767_323_045;
const USAGE = {
  input_tokens: 120_000,
  output_tokens: 40,
  cache_read_tokens: 100_000,
  cache_write_tokens: 0,
  reasoning_tokens: 8,
};
const WIRE_USAGE = openaiResponses.renderUsage(USAGE);
const TOOL_TURN = toolTurn(USAGE);
const CUT_TURN: ScriptedTurn = { ...TOOL_TURN, tool_calls: [], stop: "max_tokens" };
const TEXT_PART: JsonObject = {
  type: "output_text",
  text: "Reading it.",
  annotations: [],
  logprobs: [],
};
const MESSAGE_ITEM: JsonObject = {
  type: "message",
  id: "msg_000007_0",
  status: "completed",
  role: "assistant",
  content: [TEXT_PART],
};
const CALL_ITEM: JsonObject = {
  type: "function_call",
  id: "fc_000007_1",
  status: "completed",
  call_id: "call_1",
  name: "read_file",
  arguments: '{"path":"notes.txt"}',
};
const RESPONSE: JsonObject = {
  id: "resp_000007",
  object: "response",
  created_at: CREATED_AT,
  status: "completed",
  incomplete_details: null,
  error: null,
  model: "example-model",
  access_programs: null,
  background: false,
  instructions: "You are a careful assistant.",
  max_output_tokens: 256,
  metadata: {},
  parallel_tool_calls: true,
  previous_response_id: null,
  reasoning: null,
  service_tier: "default",
  store: true,
  temperature: 1,
  text: { format: { type: "text" }, verbosity: "medium" },
  tool_choice: "auto",
  tools: TOOL_CALL_WIRE.tools ?? [],
  top_p: 1,
  truncation: "disabled",
  user: null,
  output: [MESSAGE_ITEM, CALL_ITEM],
  usage: WIRE_USAGE,
};
const NULL_ROWS: readonly [field: string, answered: JsonValue][] = [
  ["parallel_tool_calls", true],
  ["tool_choice", "auto"],
  ["tools", []],
  ["text", { format: { type: "text" }, verbosity: "medium" }],
  ["store", true],
  ["temperature", null],
  ["background", null],
];
const OPENING: JsonObject = { ...RESPONSE, status: "in_progress", output: [], usage: null };
const CUT_RESPONSE: JsonObject = {
  ...RESPONSE,
  status: "incomplete",
  incomplete_details: { reason: "max_output_tokens" },
  output: [{ ...MESSAGE_ITEM, status: "incomplete" }],
};
const TEXT_PLACE = { item_id: "msg_000007_0", output_index: 0, content_index: 0 };
const CALL_PLACE = { item_id: "fc_000007_1", output_index: 1 };
// A request declaring `apply_patch` custom, and the one scripted call of it: one string argument, the tool's
// free-form field, which goes out as the item's input.
const CUSTOM_REQUEST = openaiResponses.parse(
  WIRES.get("custom-tool-call") as JsonObject,
  HARNESS,
  HEAD,
);
const PATCH = "*** Begin Patch\n*** Update File: notes.txt\n@@\n-milk\n+milk, eggs\n*** End Patch";
const CUSTOM_TURN: ScriptedTurn = {
  text: "",
  tool_calls: [{ id: "call_2", name: "apply_patch", arguments: { patchText: PATCH } }],
  stop: "tool_use",
  usage: USAGE,
};
const CUSTOM_ITEM: JsonObject = {
  type: "custom_tool_call",
  id: "ctc_000007_0",
  status: "completed",
  call_id: "call_2",
  name: "apply_patch",
  input: PATCH,
};
const CUSTOM_PLACE = { item_id: "ctc_000007_0", output_index: 0 };

function event(sequence_number: number, type: string, fields: JsonObject): SseEvent {
  return { event: type, data: { type, sequence_number, ...fields } };
}

test("a non-streaming response: the envelope, one item per part, created_at from the stamp, usage in the provider's names", () => {
  expect(openaiResponsesVoice.message(TOOL_TURN, REQUEST, STAMP)).toStrictEqual(RESPONSE);
});

// parallel_tool_calls is the setting the request schema allows as null where the response schema does not, so the
// response falls back to the reference's value; tools, text, tool_choice, and store take no null on either schema
// and are normalized the same way defensively; a null the response allows is echoed (the OpenAPI Response versus
// CreateResponse schemas).
test.each(NULL_ROWS)(
  "a request setting %s null is answered as %j, in the answer and in the stream's opening",
  (field, answered) => {
    const request = openaiResponses.parse({ ...TOOL_CALL_WIRE, [field]: null }, HARNESS, HEAD);
    const [created = { data: {} }] = openaiResponsesVoice.events(TOOL_TURN, request, STAMP);
    const opening = (created.data as JsonObject).response as JsonObject;

    expect(openaiResponsesVoice.message(TOOL_TURN, request, STAMP)[field]).toStrictEqual(answered);
    expect(opening[field]).toStrictEqual(answered);
  },
);

test("access_programs is never echoed: a request with an access_programs object is answered null", () => {
  const request = openaiResponses.parse({ ...TOOL_CALL_WIRE, access_programs: {} }, HARNESS, HEAD);

  expect(openaiResponsesVoice.message(TOOL_TURN, request, STAMP).access_programs).toBeNull();
});

test("the envelope echoes the settings the request carries, in the request's own wire form", () => {
  const wire = WIRES.get("params") as JsonObject;
  const response = openaiResponsesVoice.message(
    TOOL_TURN,
    openaiResponses.parse(wire, HARNESS, HEAD),
    STAMP,
  );

  expect(response).toMatchObject({
    temperature: 0.5,
    max_output_tokens: 1024,
    reasoning: { effort: "high", summary: "auto" },
    store: false,
    metadata: { trace: "t-1" },
    text: { format: { type: "text" }, verbosity: "low" },
    tool_choice: "auto",
    truncation: "auto",
    parallel_tool_calls: true,
  });
});

test("the event stream follows the streaming reference, numbered from zero", () => {
  expect(openaiResponsesVoice.events(TOOL_TURN, REQUEST, STAMP)).toStrictEqual([
    event(0, "response.created", { response: OPENING }),
    event(1, "response.in_progress", { response: OPENING }),
    event(2, "response.output_item.added", {
      output_index: 0,
      item: { ...MESSAGE_ITEM, status: "in_progress", content: [] },
    }),
    event(3, "response.content_part.added", { ...TEXT_PLACE, part: { ...TEXT_PART, text: "" } }),
    event(4, "response.output_text.delta", { ...TEXT_PLACE, delta: "Reading it.", logprobs: [] }),
    event(5, "response.output_text.done", { ...TEXT_PLACE, text: "Reading it.", logprobs: [] }),
    event(6, "response.content_part.done", { ...TEXT_PLACE, part: TEXT_PART }),
    event(7, "response.output_item.done", { output_index: 0, item: MESSAGE_ITEM }),
    event(8, "response.output_item.added", {
      output_index: 1,
      item: { ...CALL_ITEM, status: "in_progress", arguments: "" },
    }),
    event(9, "response.function_call_arguments.delta", {
      ...CALL_PLACE,
      delta: '{"path":"notes.txt"}',
    }),
    event(10, "response.function_call_arguments.done", {
      ...CALL_PLACE,
      arguments: '{"path":"notes.txt"}',
    }),
    event(11, "response.output_item.done", { output_index: 1, item: CALL_ITEM }),
    event(12, "response.completed", { response: RESPONSE }),
  ]);
});

test("a turn cut by max_tokens is an incomplete response, and the stream closes with it under response.incomplete", () => {
  const last = openaiResponsesVoice.events(CUT_TURN, REQUEST, STAMP).at(-1);

  expect(openaiResponsesVoice.message(CUT_TURN, REQUEST, STAMP)).toStrictEqual(CUT_RESPONSE);
  expect(last).toStrictEqual(event(8, "response.incomplete", { response: CUT_RESPONSE }));
});

test("a call of a tool the request declares custom is a custom tool call item carrying the one string argument as its input, streamed as the custom input events; the same call under a function tool of that name stays a function call", () => {
  const response = openaiResponsesVoice.message(CUSTOM_TURN, CUSTOM_REQUEST, STAMP);
  const stream = openaiResponsesVoice.events(CUSTOM_TURN, CUSTOM_REQUEST, STAMP);
  const asFunction = openaiResponses.parse(
    {
      ...TOOL_CALL_WIRE,
      tools: [{ ...(TOOL_CALL_WIRE.tools as JsonObject[])[0], name: "apply_patch" }],
    },
    HARNESS,
    HEAD,
  );

  expect(response.output).toStrictEqual([CUSTOM_ITEM]);
  expect(stream.slice(2, 6)).toStrictEqual([
    event(2, "response.output_item.added", {
      output_index: 0,
      item: { ...CUSTOM_ITEM, status: "in_progress", input: "" },
    }),
    event(3, "response.custom_tool_call_input.delta", { ...CUSTOM_PLACE, delta: PATCH }),
    event(4, "response.custom_tool_call_input.done", { ...CUSTOM_PLACE, input: PATCH }),
    event(5, "response.output_item.done", { output_index: 0, item: CUSTOM_ITEM }),
  ]);
  expect(openaiResponsesVoice.message(CUSTOM_TURN, asFunction, STAMP).output).toStrictEqual([
    {
      type: "function_call",
      id: "fc_000007_0",
      status: "completed",
      call_id: "call_2",
      name: "apply_patch",
      arguments: JSON.stringify({ patchText: PATCH }),
    },
  ]);
});

test("a scripted call of a custom tool with other than one string argument is refused by the call's id, the probe's own defect: the keys where the count is off, the key and its value's type where the one value is no string", () => {
  const twoFields: ScriptedTurn = {
    ...CUSTOM_TURN,
    tool_calls: [
      { id: "call_3", name: "apply_patch", arguments: { patchText: PATCH, dryRun: true } },
    ],
  };
  const notText: ScriptedTurn = {
    ...CUSTOM_TURN,
    tool_calls: [{ id: "call_4", name: "apply_patch", arguments: { patchText: 42 } }],
  };

  expect(() => openaiResponsesVoice.message(twoFields, CUSTOM_REQUEST, STAMP)).toThrow(
    'the scripted call call_3 of apply_patch, a custom tool of the request, must carry one string argument, the tool\'s free-form field; it carries ["patchText","dryRun"]',
  );
  expect(() => openaiResponsesVoice.message(notText, CUSTOM_REQUEST, STAMP)).toThrow(
    "the scripted call call_4 of apply_patch, a custom tool of the request, must carry one string argument, the tool's free-form field; its patchText is number",
  );
});
