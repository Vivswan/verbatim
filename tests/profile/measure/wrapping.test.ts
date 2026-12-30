// The wrapping is what the derive puts around the user's text and the tool outputs: a prefix block attributed to
// the user, a framing read off a lone result as if it were fixed text, or a compaction prompt taken from the wrong
// message would each produce a derived request that differs from the live one on every turn.
import { expect, test } from "bun:test";
import { type WrappingEvidence, wrappingOf } from "../../../src/profile/measure/wrapping.ts";
import type { Message, Request } from "../../../src/request/records.ts";

const HARNESS = { name: "example", version: "1.0.0" };

function request(messages: Message[]): Request {
  return { harness: HARNESS, dialect: "anthropic", model: "m", messages, params: {} };
}

let calls = 0;

// Each result gets a call id of its own, as distinct tool calls do; a repeated history repeats the ids.
function resultTurn(...texts: string[]): Request {
  return request([
    {
      role: "user",
      parts: texts.map((text) => {
        calls += 1;
        return { type: "tool_result", call_id: `c${calls}`, parts: [{ type: "text", text }] };
      }),
    },
  ]);
}

const FIRST = request([
  {
    role: "user",
    parts: [
      { type: "text", text: "<env>cwd</env>" },
      { type: "text", text: "Say hello." },
      { type: "text", text: "<reminder/>" },
    ],
  },
]);
const COMPACTION = request([
  { role: "user", parts: [{ type: "text", text: "Say hello." }] },
  { role: "assistant", parts: [{ type: "text", text: "Hello." }] },
  { role: "user", parts: [{ type: "text", text: "Summarize so far." }] },
]);
const FULL: WrappingEvidence = {
  first: FIRST,
  firstUserText: "Say hello.",
  all: [FIRST, resultTurn("<r>alpha</r>", "<r>beta gamma</r>"), resultTurn("<r>x</r>")],
  compaction: COMPACTION,
};

test("the blocks beside the user's text, the framing three results share, and the compaction's last message", () => {
  expect(wrappingOf(FULL)).toEqual({
    wrapping: {
      first_turn_prefix: [{ type: "text", text: "<env>cwd</env>" }],
      first_turn_suffix: [{ type: "text", text: "<reminder/>" }],
      tool_result: { prefix: "<r>", suffix: "</r>" },
      compaction_prompt: "Summarize so far.",
    },
    unverified: [],
  });
});

test("a prefix and a suffix that overlap inside the shortest result do not both claim its text", () => {
  const reading = wrappingOf({ ...FULL, all: [resultTurn("abab", "ab")] });

  expect(reading.wrapping.tool_result).toEqual({ prefix: "ab", suffix: "" });
});

test("the user's text is found in a later message when the harness put a message before it", () => {
  const first = request([
    { role: "user", parts: [{ type: "text", text: "<env>cwd</env>" }] },
    {
      role: "user",
      parts: [
        { type: "text", text: "<note/>" },
        { type: "text", text: "Say hello." },
      ],
    },
  ]);

  const reading = wrappingOf({ ...FULL, first });

  expect(reading.wrapping.first_turn_prefix).toEqual([{ type: "text", text: "<note/>" }]);
  expect(reading.wrapping.first_turn_suffix).toEqual([]);
  expect(reading.unverified).toEqual([]);
});

test("a compaction request whose last message has no text leaves the prompt empty and unverified", () => {
  const reading = wrappingOf({ ...FULL, compaction: request([{ role: "user", parts: [] }]) });

  expect(reading.wrapping.compaction_prompt).toBe("");
  expect(reading.unverified.map((gap) => gap.note)).toEqual([
    "no compaction request with a text to read the prompt from",
  ]);
});

test("a result repeated through later requests' history, or two results with one text, is one result", () => {
  const repeated = resultTurn("<r>alpha</r>");
  const twice = {
    ...repeated,
    messages: [...(repeated.messages ?? []), ...(repeated.messages ?? [])],
  };
  const sameText = wrappingOf({ ...FULL, all: [resultTurn("same", "same")] });

  expect(wrappingOf({ ...FULL, all: [repeated, twice] }).wrapping.tool_result).toEqual({
    prefix: "",
    suffix: "",
  });
  expect(sameText.wrapping.tool_result).toEqual({ prefix: "", suffix: "" });
  expect(sameText.unverified.map((gap) => gap.note)).toEqual([
    "fewer than two distinct tool results to read a framing from",
  ]);
});

test("a framing is cut at code points, so a shared surrogate half is never framing", () => {
  const reading = wrappingOf({ ...FULL, all: [resultTurn("\u{1F600}a", "\u{1F601}b")] });

  expect(reading.wrapping.tool_result).toEqual({ prefix: "", suffix: "" });
});

test("what the evidence lacks is empty and listed as unverified, one line each", () => {
  const reading = wrappingOf({
    first: request([{ role: "user", parts: [{ type: "text", text: "Wrapped: Say hello." }] }]),
    firstUserText: "Say hello.",
    all: [resultTurn("only one")],
    compaction: undefined,
  });

  expect(reading.wrapping).toEqual({
    first_turn_prefix: [],
    first_turn_suffix: [],
    tool_result: { prefix: "", suffix: "" },
    compaction_prompt: "",
  });
  expect(reading.unverified.map((gap) => gap.note)).toEqual([
    "the user's first text is not a block of its own",
    "fewer than two distinct tool results to read a framing from",
    "no compaction request with a text to read the prompt from",
  ]);
});
