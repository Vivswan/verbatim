// The Chat voice against the provider's documented shapes: a finish_reason outside the provider's vocabulary, a
// null-versus-empty content the SDKs treat differently, a chunk sequence an accumulator cannot rebuild, or a
// stream without its [DONE] line would pass the recorder and fail inside the harness.
import { expect, setDefaultTimeout, test } from "bun:test";
import { openaiChatVoice } from "../../src/recorder/openai-chat.ts";
import type { ScriptedTurn, SseEvent, Stamp, StopReason } from "../../src/recorder/records.ts";
import { openaiChat } from "../../src/request/openai-chat.ts";
import type { JsonObject } from "../../src/shared/json.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";
import { HEAD as BARE_HEAD, fixtures, HARNESS } from "../request/fixtures.ts";
import { toolTurn } from "./turns.ts";

setDefaultTimeout(STORE_CAP);

const WIRES = new Map(fixtures("openai-chat"));
const TOOL_CALL_WIRE = WIRES.get("tool-call") as JsonObject;
const REQUEST = openaiChat.parse(TOOL_CALL_WIRE, HARNESS, BARE_HEAD);
const STAMP: Stamp = { serial: 7, time: new Date("2026-01-02T03:04:05Z") };
const CREATED = 1_767_323_045;
const USAGE = {
  input_tokens: 120_000,
  output_tokens: 40,
  cache_read_tokens: 100_000,
  cache_write_tokens: 0,
  reasoning_tokens: 8,
};
const WIRE_USAGE = openaiChat.renderUsage(USAGE);
const TOOL_TURN = toolTurn(USAGE);
const TOOL_CALL: JsonObject = {
  id: "call_1",
  type: "function",
  function: { name: "read_file", arguments: '{"path":"notes.txt"}' },
};
const CHOICE: JsonObject = {
  index: 0,
  message: { role: "assistant", content: "Reading it.", refusal: null, tool_calls: [TOOL_CALL] },
  logprobs: null,
  finish_reason: "tool_calls",
};
const COMPLETION: JsonObject = {
  id: "chatcmpl-000007",
  object: "chat.completion",
  created: CREATED,
  model: "example-model",
  choices: [CHOICE],
  usage: WIRE_USAGE,
};
const HEAD: JsonObject = {
  id: "chatcmpl-000007",
  object: "chat.completion.chunk",
  created: CREATED,
  model: "example-model",
};
const FINISH_REASONS: readonly [stop: StopReason, finish_reason: string][] = [
  ["end_turn", "stop"],
  ["tool_use", "tool_calls"],
  ["max_tokens", "length"],
];
const USAGE_ROWS: readonly [name: string, extra: JsonObject, counted: boolean][] = [
  ["no stream_options", {}, false],
  ["include_usage false", { stream_options: { include_usage: false } }, false],
  ["include_usage true", { stream_options: { include_usage: true } }, true],
];

function chunk(delta: JsonObject, finish_reason: string | null, counted: boolean): SseEvent {
  const data = { ...HEAD, choices: [{ index: 0, delta, logprobs: null, finish_reason }] };
  if (!counted) return { data };

  return { data: { ...data, usage: null } };
}

function firstChoice(turn: ScriptedTurn): JsonObject {
  const [choice] = openaiChatVoice.message(turn, REQUEST, STAMP).choices as JsonObject[];
  if (choice === undefined) throw new Error("the completion has no choice");

  return choice;
}

test.each(FINISH_REASONS)(
  "a completion for a %s stop: the envelope, one choice with finish_reason %s, created from the stamp, usage in the provider's names",
  (stop, finish_reason) => {
    expect(openaiChatVoice.message({ ...TOOL_TURN, stop }, REQUEST, STAMP)).toStrictEqual({
      ...COMPLETION,
      choices: [{ ...CHOICE, finish_reason }],
    });
  },
);

test.each(USAGE_ROWS)(
  "the chunk stream with %s: role, text, each tool call in two pieces, finish, the usage chunk only when asked, [DONE]",
  (_name, extra, counted) => {
    const request = openaiChat.parse({ ...TOOL_CALL_WIRE, ...extra }, HARNESS, BARE_HEAD);
    const head = {
      index: 0,
      id: "call_1",
      type: "function",
      function: { name: "read_file", arguments: "" },
    };
    const expected: SseEvent[] = [
      chunk({ role: "assistant", content: "", refusal: null }, null, counted),
      chunk({ content: "Reading it." }, null, counted),
      chunk({ tool_calls: [head] }, null, counted),
      chunk(
        { tool_calls: [{ index: 0, function: { arguments: '{"path":"notes.txt"}' } }] },
        null,
        counted,
      ),
      chunk({}, "tool_calls", counted),
    ];
    if (counted) expected.push({ data: { ...HEAD, choices: [], usage: WIRE_USAGE } });
    expected.push({ data: "[DONE]" });

    expect(openaiChatVoice.events(TOOL_TURN, request, STAMP)).toStrictEqual(expected);
  },
);

test("a turn of tool calls alone has null content in the message and in the role chunk", () => {
  const turn: ScriptedTurn = { ...TOOL_TURN, text: "" };
  const [first] = openaiChatVoice.events(turn, REQUEST, STAMP);

  expect((firstChoice(turn).message as JsonObject).content).toBeNull();
  expect(first).toStrictEqual(
    chunk({ role: "assistant", content: null, refusal: null }, null, false),
  );
});
