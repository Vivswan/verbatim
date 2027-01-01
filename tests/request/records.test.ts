// The origins a derive lays on a request after its dialect's round trip: a count or an index that disagrees with
// the request is a derive's defect, and one that passed silently would name the wrong step in every --check and
// --map that followed.
import { expect, expectTypeOf, setDefaultTimeout, test } from "bun:test";
import {
  type Origins,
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
