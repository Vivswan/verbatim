// The gate once took any JSON object on stdout for a printed request, `{}` included; the reader now asks for the
// neutral shape's required fields, and these are its controls: the shape comes back as the object, and what is
// not it comes back as nothing.
import { expect, test } from "bun:test";
import { neutralRequest } from "./request.ts";

const NEUTRAL = {
  harness: { name: "example", version: "1.0.0" },
  model: "example-model",
  params: { max_tokens: 1024 },
};

test.each([
  ["the neutral shape", JSON.stringify(NEUTRAL), true],
  [
    "the neutral shape with its lists",
    JSON.stringify({ ...NEUTRAL, system: [], messages: [] }),
    true,
  ],
  ["an empty object", "{}", false],
  [
    "a wire body, which names no harness and no params",
    '{"model":"m","max_tokens":1,"messages":[]}',
    false,
  ],
  [
    "a request whose harness names no version",
    JSON.stringify({ ...NEUTRAL, harness: { name: "example" } }),
    false,
  ],
  [
    "a request whose harness names no name",
    JSON.stringify({ ...NEUTRAL, harness: { version: "1.0.0" } }),
    false,
  ],
  ["a request without a model", JSON.stringify({ ...NEUTRAL, model: undefined }), false],
  ["a request without params", JSON.stringify({ ...NEUTRAL, params: undefined }), false],
  ["a request whose model is no string", JSON.stringify({ ...NEUTRAL, model: null }), false],
  ["a request whose params are a list", JSON.stringify({ ...NEUTRAL, params: [] }), false],
  ["a list", "[]", false],
  ["text that is no JSON", "verbatim request: refused", false],
])("%s: %p", (_name, text, printed) => {
  expect(neutralRequest(text)).toEqual(printed ? JSON.parse(text) : undefined);
});
