// The Anthropic voice against the provider's documented shapes: a message key the SDK reads, the event sequence
// the streaming reference lists, or a usage number written under the wrong provider name would pass the recorder
// and fail inside the harness, where nothing points back here.
import { expect, setDefaultTimeout, test } from "bun:test";
import { anthropicVoice } from "../../src/recorder/anthropic.ts";
import type { ScriptedTurn, Stamp } from "../../src/recorder/records.ts";
import { anthropic } from "../../src/request/anthropic.ts";
import type { JsonObject } from "../../src/shared/json.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";
import { fixtures, HARNESS, HEAD } from "../request/fixtures.ts";
import { toolTurn } from "./turns.ts";

setDefaultTimeout(STORE_CAP);

const WIRES = new Map(fixtures("anthropic"));
const REQUEST = anthropic.parse(WIRES.get("tool-call"), HARNESS, HEAD);
const STAMP: Stamp = { serial: 7, time: new Date("2026-01-02T03:04:05Z") };
const USAGE = {
  input_tokens: 120_000,
  output_tokens: 40,
  cache_read_tokens: 100_000,
  cache_write_tokens: 2_000,
  reasoning_tokens: 8,
};
const WIRE_USAGE = anthropic.renderUsage(USAGE);
const TOOL_TURN = toolTurn(USAGE);
const TOOL_ONLY_TURN: ScriptedTurn = { ...TOOL_TURN, text: "" };
const TEXT_BLOCK: JsonObject = { type: "text", text: "Reading it.", citations: null };
const TOOL_BLOCK: JsonObject = {
  type: "tool_use",
  id: "call_1",
  name: "read_file",
  caller: { type: "direct" },
  input: { path: "notes.txt" },
};
const MESSAGE: JsonObject = {
  id: "msg_000007",
  type: "message",
  role: "assistant",
  model: "example-model",
  content: [TEXT_BLOCK, TOOL_BLOCK],
  stop_reason: "tool_use",
  stop_sequence: null,
  stop_details: null,
  container: null,
  diagnostics: null,
  usage: WIRE_USAGE,
};

test("a non-streaming message: the provider's envelope, one block per part, and the usage in the provider's names", () => {
  expect(anthropicVoice.message(TOOL_TURN, REQUEST, STAMP)).toStrictEqual(MESSAGE);
});

test("a turn with no text has no text block, in the message and in the stream", () => {
  const message = anthropicVoice.message(TOOL_ONLY_TURN, REQUEST, STAMP);
  const openings = anthropicVoice
    .events(TOOL_ONLY_TURN, REQUEST, STAMP)
    .filter((event) => event.event === "content_block_start")
    .map((event) => (event.data as JsonObject).content_block);

  expect(message.content).toStrictEqual([TOOL_BLOCK]);
  expect(openings).toStrictEqual([{ ...TOOL_BLOCK, input: {} }]);
});

test("the event stream follows the streaming reference: start, three events per block, a cumulative delta carrying the Message Delta Usage fields alone, stop; the start counts one output token and no reasoning", () => {
  const opening = {
    ...MESSAGE,
    content: [],
    stop_reason: null,
    usage: anthropic.renderUsage({ ...USAGE, output_tokens: 1, reasoning_tokens: 0 }),
  };

  expect(anthropicVoice.events(TOOL_TURN, REQUEST, STAMP)).toStrictEqual([
    { event: "message_start", data: { type: "message_start", message: opening } },
    {
      event: "content_block_start",
      data: {
        type: "content_block_start",
        index: 0,
        content_block: { type: "text", text: "", citations: null },
      },
    },
    {
      event: "content_block_delta",
      data: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "Reading it." },
      },
    },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
    {
      event: "content_block_start",
      data: {
        type: "content_block_start",
        index: 1,
        content_block: { ...TOOL_BLOCK, input: {} },
      },
    },
    {
      event: "content_block_delta",
      data: {
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"path":"notes.txt"}' },
      },
    },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 1 } },
    {
      event: "message_delta",
      data: {
        type: "message_delta",
        delta: {
          stop_reason: "tool_use",
          stop_sequence: null,
          container: null,
          stop_details: null,
        },
        usage: {
          input_tokens: 18_000,
          output_tokens: 40,
          cache_creation_input_tokens: 2_000,
          cache_read_input_tokens: 100_000,
          output_tokens_details: { thinking_tokens: 8 },
          server_tool_use: null,
        },
      },
    },
    { event: "message_stop", data: { type: "message_stop" } },
  ]);
});

test("a refused body gets the provider's error envelope, request id included", () => {
  expect(anthropicVoice.error("messages must be a list", STAMP)).toStrictEqual({
    type: "error",
    error: { type: "invalid_request_error", message: "messages must be a list" },
    request_id: "req_000007",
  });
});
