// The pins file's grammar, which nothing else enforces before a binary is fetched: a text that is not an object, a
// pin that is not an object of version and models, a key the pin does not have, a version that is not a string or
// is no reference in the CLI grammar, a name no plug-in has, and a models list that is missing, holds a non-string
// or an empty string, repeats a string, or names the probe name (every pin carries it) are each refused at their
// path; a good file yields each plug-in with its version and models in the file's order, an empty list included.
import { expect, test } from "bun:test";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import { pinsOf } from "./pins.ts";

const NONE = "[]";
const PINNED = [
  "{",
  '  "opencode": { "version": "2.6.7", "models": ["claude-opus-5"] },',
  '  "example": { "version": "1.0.0", "models": [] }',
  "}",
  "",
].join("\n");
const REFUSED: readonly [name: string, text: string, message: RegExp][] = [
  ["a list", '["opencode"]', /is not an object of harness name to pin: must be object/],
  ["a bare version", '{ "opencode": "2.6.7" }', /at \/opencode: must be object/],
  [
    "a key no pin has",
    '{ "opencode": { "version": "2.6.7", "models": [], "latest": true } }',
    /at \/opencode: must NOT have additional properties/,
  ],
  [
    "a version that is a number",
    `{ "opencode": { "version": 2, "models": ${NONE} } }`,
    /at \/opencode\/version: must be string/,
  ],
  [
    "a version outside the grammar",
    `{ "opencode": { "version": "2.6 beta", "models": ${NONE} } }`,
    /malformed harness reference/,
  ],
  [
    "a name outside the grammar",
    `{ "OpenCode": { "version": "2.6.7", "models": ${NONE} } }`,
    /malformed harness reference/,
  ],
  [
    "a name no plug-in has",
    `{ "nope": { "version": "1.0.0", "models": ${NONE} } }`,
    /unknown harness "nope"/,
  ],
  [
    "no models list",
    '{ "opencode": { "version": "2.6.7" } }',
    /at \/opencode: must have required property 'models'/,
  ],
  [
    "models that are one string",
    '{ "opencode": { "version": "2.6.7", "models": "probe-model" } }',
    /at \/opencode\/models: must be array/,
  ],
  [
    "a model that is a number",
    '{ "opencode": { "version": "2.6.7", "models": ["claude-opus-5", 5] } }',
    /at \/opencode\/models\/1: must be string/,
  ],
  [
    "an empty model string",
    '{ "opencode": { "version": "2.6.7", "models": [""] } }',
    /at \/opencode\/models\/0: must NOT have fewer than 1 characters/,
  ],
  [
    "a model twice",
    '{ "opencode": { "version": "2.6.7", "models": ["a", "claude-opus-5", "a"] } }',
    /at \/opencode\/models: must NOT have duplicate items/,
  ],
  [
    "the probe name",
    '{ "opencode": { "version": "2.6.7", "models": ["probe-model", "claude-opus-5"] } }',
    /lists the probe name probe-model for opencode, which every pin carries/,
  ],
];

test.each(REFUSED)("%s is refused at its path", (_name, text, message) => {
  expect(() => pinsOf(text)).toThrow(message);
});

test("a good file yields each plug-in with its version and models, in the file's order", () => {
  expect(pinsOf(PINNED)).toEqual([
    { plugin: opencode, version: "2.6.7", models: ["claude-opus-5"] },
    { plugin: example, version: "1.0.0", models: [] },
  ]);
  expect(pinsOf('{ "example": { "version": "latest", "models": [] } }')).toEqual([
    { plugin: example, version: "latest", models: [] },
  ]);
});
