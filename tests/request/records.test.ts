// The origins a derive lays on a request after its dialect's round trip: a count or an index that disagrees with
// the request is a derive's defect, and one that passed silently would name the wrong step in every --check and
// --map that followed.
import { expect, expectTypeOf, setDefaultTimeout, test } from "bun:test";
import {
  type Origins,
  originsAfterEdits,
  originsOf,
  type Request,
  type ResultPart,
  type TextPart,
  withOrigins,
} from "../../src/request/records.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const BARE: Request = {
  harness: { name: "example-harness", version: "1.0.0" },
  dialect: "anthropic",
  query: "",
  headers: {},
  model: "m",
  system: [{ text: "Be brief." }],
  messages: [
    {
      role: "user",
      parts: [
        { type: "text", text: "<reminder/>" },
        { type: "image", source: { kind: "url", url: "https://example.com/a.png" } },
        { type: "text", text: "Open notes.txt" },
      ],
    },
    { role: "user", parts: [{ type: "text", text: "Next." }] },
  ],
  params: { max_tokens: 1 },
};
const ORIGINS: Origins = {
  system: [{ from: "prompt" }],
  messages: [{ from: "step", step: 1 }, { from: "turn" }],
  parts: [
    { message: 0, part: 0, origin: { from: "injected", kind: "reminder" } },
    { message: 0, part: 1, origin: { from: "part", step: 2, part: 0 } },
  ],
};

test("origins laid on a request come back off it unchanged, an image part's own included", () => {
  const placed = withOrigins(BARE, ORIGINS);

  expect(originsOf(placed)).toEqual(ORIGINS);
  expect(placed.messages?.[0]?.parts[1]).toMatchObject({
    type: "image",
    origin: { from: "part", step: 2, part: 0 },
  });
  expect(placed.messages?.[0]?.parts[2]?.origin).toBeUndefined();
});

test.each([
  [
    "a message count that disagrees",
    { ...ORIGINS, messages: [{ from: "turn" as const }] },
    /messages/,
  ],
  ["a system count that disagrees", { ...ORIGINS, system: [] }, /system blocks/],
  [
    "a part origin on a message the request lacks",
    { ...ORIGINS, parts: [{ message: 5, part: 0, origin: { from: "turn" as const } }] },
    /part 0 of message 5/,
  ],
  [
    "a part origin past the message's parts",
    { ...ORIGINS, parts: [{ message: 1, part: 99, origin: { from: "turn" as const } }] },
    /part 99 of message 1/,
  ],
  [
    "two part origins for one part",
    {
      ...ORIGINS,
      parts: [...ORIGINS.parts, { message: 0, part: 0, origin: { from: "turn" as const } }],
    },
    /two origins for part 0 of message 0/,
  ],
])("%s is refused, never dropped", (_name, origins, message) => {
  expect(() => withOrigins(BARE, origins)).toThrow(message);
});

// The control is the compiler's: a TextPart may carry an origin, which a result's nested part never does. The
// typecheck over tests/ is the test; the runner strips the types and could fail nothing here.
const marked: TextPart = { type: "text", text: "Milk", origin: { from: "turn" } };
expectTypeOf(marked).not.toExtend<ResultPart>();

// A settings replay that takes a part out or puts one in moves the parts after it: the origins a derive laid by
// index follow each edit in order, a removed part's origin going, an inserted one arriving as the harness's own.
test("origins follow a replay's list edits: a part removed drops its origin and shifts the rest, a message removed shifts the parts' messages, an inserted part or block carries the injected origin", () => {
  const put = { from: "injected", kind: "settings" } as const;
  const origins: Origins = {
    system: [{ from: "prompt" }, { from: "injected", kind: "snapshot" }],
    messages: [
      { from: "step", step: 0 },
      { from: "step", step: 1 },
    ],
    parts: [
      { message: 0, part: 0, origin: { from: "injected", kind: "reminder" } },
      { message: 0, part: 2, origin: { from: "turn" } },
      { message: 1, part: 1, origin: { from: "injected", kind: "reminder" } },
    ],
  };

  expect(
    originsAfterEdits(
      origins,
      [
        { list: "/body/messages/0/content", index: 0, kind: "removed" },
        { list: "/body/messages/1/content", index: 0, kind: "inserted" },
        { list: "/body/system", index: 1, kind: "removed" },
      ],
      put,
    ),
  ).toEqual({
    system: [{ from: "prompt" }],
    messages: origins.messages,
    parts: [
      { message: 0, part: 1, origin: { from: "turn" } },
      { message: 1, part: 2, origin: { from: "injected", kind: "reminder" } },
      { message: 1, part: 0, origin: put },
    ],
  });
  expect(
    originsAfterEdits(origins, [{ list: "/body/messages", index: 0, kind: "removed" }], put),
  ).toEqual({
    system: origins.system,
    messages: [{ from: "step", step: 1 }],
    parts: [{ message: 0, part: 1, origin: { from: "injected", kind: "reminder" } }],
  });
  expect(
    originsAfterEdits(origins, [{ list: "/body/tools", index: 0, kind: "removed" }], put),
  ).toEqual(origins);
  // A list replaced whole: every block or message it now holds is the setting's, and no part under it is named.
  expect(
    originsAfterEdits(
      origins,
      [
        { list: "/body/system", kind: "replaced", length: 1 },
        { list: "/body/messages/0/content", kind: "replaced", length: 3 },
      ],
      put,
    ),
  ).toEqual({
    system: [put],
    messages: origins.messages,
    parts: [{ message: 1, part: 1, origin: { from: "injected", kind: "reminder" } }],
  });
  expect(
    originsAfterEdits(origins, [{ list: "/body/messages", kind: "replaced", length: 2 }], put),
  ).toEqual({ system: origins.system, messages: [put, put], parts: [] });
});
