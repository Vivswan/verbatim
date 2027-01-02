// The wrapping is what the derive puts around the user's text and the tool outputs: a prefix block attributed to
// the user, a framing read off a lone result as if it were fixed text, or a compaction prompt taken from the wrong
// message would each produce a derived request that differs from the live one on every turn. The first turn's
// framing is read inside the user's block too: agy sends the user's text, the clock, and the settings change as
// one text, and a reader that found the text only as a block of its own stored none of that.
import { expect, setDefaultTimeout, test } from "bun:test";
import { type WrappingEvidence, wrappingOf } from "../../../src/profile/measure/wrapping.ts";
import type { FirstTurnFraming } from "../../../src/profile/store/records.ts";
import type { Message, Request } from "../../../src/request/records.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const HARNESS = { name: "example", version: "1.0.0" };
const NO_FRAMING = { blocks_before: [], text: { prefix: "", suffix: "" }, blocks_after: [] };

function request(messages: Message[]): Request {
  return {
    harness: HARNESS,
    dialect: "anthropic",
    query: "",
    headers: {},
    model: "m",
    messages,
    params: {},
  };
}

// Each result stands under the call id its key names, as distinct tool calls do; a repeated history repeats the ids.
function resultTurn(results: Readonly<Record<string, string>>): Request {
  return request([
    {
      role: "user",
      parts: Object.entries(results).map(([callId, text]) => ({
        type: "tool_result",
        call_id: callId,
        parts: [{ type: "text", text }],
      })),
    },
  ]);
}

function userTurn(...texts: string[]): Request {
  return request([{ role: "user", parts: texts.map((text) => ({ type: "text", text })) }]);
}

const FIRST = userTurn("<env>cwd</env>", "Say hello.", "<reminder/>");
const COMPACTION = request([
  { role: "user", parts: [{ type: "text", text: "Say hello." }] },
  { role: "assistant", parts: [{ type: "text", text: "Hello." }] },
  { role: "user", parts: [{ type: "text", text: "Summarize so far." }] },
]);
const FULL: WrappingEvidence = {
  first: FIRST,
  firstUserText: "Say hello.",
  all: [
    FIRST,
    resultTurn({ c1: "<r>alpha</r>", c2: "<r>beta gamma</r>" }),
    resultTurn({ c3: "<r>x</r>" }),
  ],
  compaction: COMPACTION,
};

test("the blocks beside the user's text, the framing three results share, and the compaction's last message; the first turn's reading comes back beside the wrapping", () => {
  const firstTurn: FirstTurnFraming = {
    blocks_before: [{ type: "text", text: "<env>cwd</env>" }],
    text: { prefix: "", suffix: "" },
    blocks_after: [{ type: "text", text: "<reminder/>" }],
  };

  expect(wrappingOf(FULL)).toEqual({
    wrapping: {
      first_turn: firstTurn,
      tool_result: { prefix: "<r>", suffix: "</r>" },
      compaction_prompt: "Summarize so far.",
    },
    firstTurn: { framing: firstTurn },
    unverified: [],
  });
});

test("the user's text inside one block is read as the text around it in that block, the blocks beside kept", () => {
  const framed =
    "<REQUEST>\nSay hello.\n</REQUEST>\n<META>\nnow: 2026-01-01T00:00:00+00:00.\n</META>\n<CHANGE>\nfrom None to m.\n</CHANGE>";

  const reading = wrappingOf({ ...FULL, first: userTurn("<env/>", framed, "<after/>") });

  expect(reading.wrapping.first_turn).toEqual({
    blocks_before: [{ type: "text", text: "<env/>" }],
    text: {
      prefix: "<REQUEST>\n",
      suffix:
        "\n</REQUEST>\n<META>\nnow: 2026-01-01T00:00:00+00:00.\n</META>\n<CHANGE>\nfrom None to m.\n</CHANGE>",
    },
    blocks_after: [{ type: "text", text: "<after/>" }],
  });
  expect(reading.unverified).toEqual([]);
});

test.each([
  ["twice in one block", userTurn("Say hello. Say hello.")],
  ["once in each of two blocks", userTurn("Say hello.", "Say hello.")],
])("the user's text standing %s is no framing, and unverified saying so", (_name, first) => {
  const reading = wrappingOf({ ...FULL, first });

  expect(reading.wrapping.first_turn).toEqual(NO_FRAMING);
  expect(reading.firstTurn).toEqual({ note: expect.stringMatching(/first text .* 2 times/) });
  expect(reading.unverified).toEqual([
    { kind: "wrapping", note: expect.stringMatching(/first text .* 2 times/) },
  ]);
});

test("a prefix and a suffix that overlap inside the shortest result do not both claim its text", () => {
  const reading = wrappingOf({ ...FULL, all: [resultTurn({ c1: "abab", c2: "ab" })] });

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

  expect(reading.wrapping.first_turn).toEqual({
    blocks_before: [{ type: "text", text: "<note/>" }],
    text: { prefix: "", suffix: "" },
    blocks_after: [],
  });
  expect(reading.unverified).toEqual([]);
});

test("a compaction request whose last message has no text leaves the prompt empty and unverified", () => {
  const reading = wrappingOf({ ...FULL, compaction: request([{ role: "user", parts: [] }]) });

  expect(reading.wrapping.compaction_prompt).toBe("");
  expect(reading.unverified.map((gap) => gap.note)).toEqual([
    expect.stringContaining("compaction request"),
  ]);
});

test("a result repeated through later requests' history, or two results with one text, is one result", () => {
  const repeated = resultTurn({ c1: "<r>alpha</r>" });
  const twice = {
    ...repeated,
    messages: [...(repeated.messages ?? []), ...(repeated.messages ?? [])],
  };
  const sameText = wrappingOf({ ...FULL, all: [resultTurn({ c1: "same", c2: "same" })] });

  expect(wrappingOf({ ...FULL, all: [repeated, twice] }).wrapping.tool_result).toEqual({
    prefix: "",
    suffix: "",
  });
  expect(sameText.wrapping.tool_result).toEqual({ prefix: "", suffix: "" });
  expect(sameText.unverified.map((gap) => gap.note)).toEqual([
    expect.stringContaining("tool results"),
  ]);
});

test("a framing is cut at code points, so a shared surrogate half is never framing", () => {
  const reading = wrappingOf({
    ...FULL,
    all: [resultTurn({ c1: "\u{1F600}a", c2: "\u{1F601}b" })],
  });

  expect(reading.wrapping.tool_result).toEqual({ prefix: "", suffix: "" });
});

test("what the evidence lacks is empty and listed as unverified, one line each", () => {
  const reading = wrappingOf({
    first: userTurn("Hello there."),
    firstUserText: "Say hello.",
    all: [resultTurn({ c1: "only one" })],
    compaction: undefined,
  });

  expect(reading.wrapping).toEqual({
    first_turn: NO_FRAMING,
    tool_result: { prefix: "", suffix: "" },
    compaction_prompt: "",
  });
  expect(reading.unverified.map((gap) => gap.note)).toEqual([
    expect.stringContaining("first text"),
    expect.stringContaining("tool results"),
    expect.stringContaining("compaction request"),
  ]);
});
