// An unstable span is named by the token the store's grammar owns around it on both sides, with the kind of its
// GAPS.md row: the word diff hands the build a fragment (the seconds of a clock, the tail of an id), a kind with no
// row fails the release tier's GAPS check, and a place no grammar holds fails the build naming both runs' slices; a
// longer digit run is no epoch, whichever part of it varied.

import { expect, setDefaultTimeout, test } from "bun:test";
import { unstableSpan } from "../../../../../src/harnesses/opencode/request/wire/unstable.ts";
import { structuralDiff } from "../../../../../src/profile/measure/diff.ts";
import { ownedVariation } from "../../../../../src/profile/measure/unstable.ts";
import type { JsonObject } from "../../../../../src/shared/json.ts";
import { STORE_CAP } from "../../../../helpers/host/constants.ts";
import { vary } from "../../../../helpers/profile/variation.ts";
import { gapRows } from "../../../../helpers/repo/gaps_rows.ts";

setDefaultTimeout(STORE_CAP);

test.each([
  {
    first: "session ses_0193f2a1b2c3Ab12Cd34Ef56Gh here",
    second: "session ses_0193f2a1b2c3Xy98Zw76Vu54Ts here",
    named: { start: 8, end: 38, kind: "session-id" },
  },
  {
    first: "msg_0193f2a1b2c3Ab12Cd34Ef56Gh",
    second: "msg_0193f2a1b2c3Xy98Zw76Vu54Ts",
    named: { start: 0, end: 30, kind: "message-id" },
  },
  {
    first: "part prt_0193f2a1b2c3Ab12Cd34Ef56Gh",
    second: "part prt_0193f2a1b2c3Xy98Zw76Vu54Ts",
    named: { start: 5, end: 35, kind: "message-id" },
  },
  {
    first: "created 1736935200000 ms",
    second: "created 1736935261000 ms",
    named: { start: 8, end: 21, kind: "timestamp" },
  },
])(
  "$first against $second is the token $named.start..$named.end, a $named.kind",
  ({ first, second, named }) => {
    expect(unstableSpan(vary(first, second))).toEqual(named);
    expect(gapRows("opencode", "unstable").has(named.kind)).toBe(true);
  },
);

// A cut result's note names its file in the Messages dialect's tool result text, a leaf the rules declare, where
// only declaring rules name a span: the file's id is one, and a session id standing in a result stays one.
const RESULT_LEAF = "body.messages[10].content[0].content";
const LISTED_LEAF = "body.messages[12].content[0].content[0].text";

test.each([
  {
    first: "saved to /h/tool-output/tool_0193f2a1b2c3Ab12Cd34Ef56Gh]",
    second: "saved to /h/tool-output/tool_0193f2a1b2c4Xy98Zw76Vu54Ts]",
    at: RESULT_LEAF,
    named: { start: 24, end: 55, kind: "output-id" },
  },
  {
    first: "saved to /h/shell/p/sh_0193f2a1b2c3Ab12Cd34Ef56Gh.out]",
    second: "saved to /h/shell/p/sh_0193f2a1b2c4Xy98Zw76Vu54Ts.out]",
    at: LISTED_LEAF,
    named: { start: 20, end: 49, kind: "output-id" },
  },
  {
    first: "child ses_0193f2a1b2c3Ab12Cd34Ef56Gh started",
    second: "child ses_0193f2a1b2c3Xy98Zw76Vu54Ts started",
    at: RESULT_LEAF,
    named: { start: 6, end: 36, kind: "session-id" },
  },
])(
  "$first against $second at a tool result leaf is the token $named.start..$named.end, a $named.kind",
  ({ first, second, at, named }) => {
    expect(unstableSpan(vary(first, second), at)).toEqual(named);
    expect(gapRows("opencode", "unstable").has(named.kind)).toBe(true);
  },
);

test("a tool_ id against an sh_ id at a tool result leaf names no token: one prefix is held on both sides", () => {
  expect(
    unstableSpan(
      vary(
        "saved to /h/tool_0193f2a1b2c3Ab12Cd34Ef56Gh]",
        "saved to /h/sh_0193f2a1b2c4Xy98Zw76Vu54Ts]",
      ),
      RESULT_LEAF,
    ),
  ).toBeUndefined();
});

// A Messages body whose one tool result carries `text`: as the bare string the dialect sends one text as, or as a
// listed text block; and an assistant text block, a leaf no rule declares, the control.
const asString = (text: string): JsonObject => ({
  body: {
    messages: [
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call_1", content: text }] },
    ],
  },
});
const asListed = (text: string): JsonObject => ({
  body: {
    messages: [
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "call_1", content: [{ type: "text", text }] },
        ],
      },
    ],
  },
});
const asAssistantText = (text: string): JsonObject => ({
  body: { messages: [{ role: "assistant", content: [{ type: "text", text }] }] },
});

// Whether a comparison with no measured path owns the one difference between two bodies: the declared leaves settle
// it by their declaring rules alone (ownedVariation).
function ownedAlone(shape: (text: string) => JsonObject, first: string, second: string): boolean {
  const entries = structuralDiff(shape(first), shape(second));
  const [entry, ...more] = entries;
  if (entry === undefined || more.length > 0)
    throw new Error(`${entries.length} differences, one expected`);

  return ownedVariation({ paths: [], namer: { unstableSpan } }, entries)(entry);
}

// The declared leaves through the comparison itself: with no path measured unstable, a difference inside a declaring
// rule's token at a tool result leaf is the harness's own, in the string form and the listed form, for each file
// prefix and for the session and message ids; a word apart there is not, nor is a file id where no rule declares.
test.each([
  [
    "a tool_ id",
    "saved to /h/tool_0193f2a1b2c3Ab12Cd34Ef56Gh]",
    "saved to /h/tool_0193f2a1b2c4Xy98Zw76Vu54Ts]",
  ],
  [
    "an sh_ id",
    "saved to /h/sh_0193f2a1b2c3Ab12Cd34Ef56Gh.out]",
    "saved to /h/sh_0193f2a1b2c4Xy98Zw76Vu54Ts.out]",
  ],
  ["a session id", "child ses_0193f2a1b2c3Ab12Cd34Ef56Gh", "child ses_0193f2a1b2c3Xy98Zw76Vu54Ts"],
  ["a message id", "part prt_0193f2a1b2c3Ab12Cd34Ef56Gh", "part prt_0193f2a1b2c3Xy98Zw76Vu54Ts"],
])(
  "%s apart at a tool result leaf is owned, as a string and as a listed text",
  (_name, first, second) => {
    expect(ownedAlone(asString, first, second)).toBe(true);
    expect(ownedAlone(asListed, first, second)).toBe(true);
  },
);

test("a word apart at a tool result leaf is not owned, nor is a file id apart at an assistant text, which no rule declares", () => {
  expect(ownedAlone(asString, "saved alpha", "saved beta")).toBe(false);
  expect(ownedAlone(asListed, "saved alpha", "saved beta")).toBe(false);
  expect(
    ownedAlone(
      asAssistantText,
      "saved to /h/tool_0193f2a1b2c3Ab12Cd34Ef56Gh]",
      "saved to /h/tool_0193f2a1b2c4Xy98Zw76Vu54Ts]",
    ),
  ).toBe(false);
});

test.each([
  { first: "on Sat Dec 27 2026 the run", second: "on Sat Dec 28 2026 the run" },
  { first: "id 12345678901234", second: "id 99999998901234" },
  { first: "id 12345678901234", second: "id 12345678901299" },
])("$first against $second names no token, the control for the naming", ({ first, second }) => {
  expect(unstableSpan(vary(first, second))).toBeUndefined();
});
