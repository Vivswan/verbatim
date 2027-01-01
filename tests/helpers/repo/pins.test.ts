// The pins file's grammar, which nothing else enforces before a binary is fetched: a text that is not an object, a
// pin that is not an object of version and models, a key the pin does not have, a version that is not a string or
// is no reference in the CLI grammar, a name no plug-in has, a models value that is missing or the flat list the
// file once held, a family named outside the kebab word, a family that is no list or an empty one, a member that is
// not a string or is empty, a member twice in one family, the probe name anywhere (every pin carries it), and one
// string under two families, which no schema keyword sees, are each refused at their path; a good file yields each
// plug-in with its version and families in the file's order, an empty object of families included, and the two
// readings of a pin's strings, the release reading being each family's first member, so a reordered family moves
// its release string (the pick rule CONTRIBUTING.md states).
import { expect, setDefaultTimeout, test } from "bun:test";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import { STORE_CAP } from "../host/constants.ts";
import { type Pin, pinnedModels, pinsOf, releaseModels } from "./pins.ts";

setDefaultTimeout(STORE_CAP);

const NONE = "{}";
const FAMILY = '["claude-opus-5", "claude-sonnet-5"]';
const PINNED = [
  "{",
  '  "opencode": {',
  '    "version": "2.6.7",',
  `    "models": { "claude": ${FAMILY}, "gpt": ["gpt-6"] }`,
  "  },",
  '  "example": { "version": "1.0.0", "models": {} }',
  "}",
  "",
].join("\n");
const REFUSED: readonly [name: string, text: string, message: RegExp][] = [
  ["a list", '["opencode"]', /is not an object of harness name to pin: must be object/],
  ["a bare version", '{ "opencode": "2.6.7" }', /at \/opencode: must be object/],
  [
    "a key no pin has",
    `{ "opencode": { "version": "2.6.7", "models": ${NONE}, "latest": true } }`,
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
    "no models",
    '{ "opencode": { "version": "2.6.7" } }',
    /at \/opencode: must have required property 'models'/,
  ],
  [
    "models that are the flat list",
    '{ "opencode": { "version": "2.6.7", "models": ["claude-opus-5"] } }',
    /at \/opencode\/models: must be object/,
  ],
  [
    "a family named outside the kebab word",
    `{ "opencode": { "version": "2.6.7", "models": { "Claude": ${FAMILY} } } }`,
    /at \/opencode\/models: must match pattern/,
  ],
  [
    "a family that is the object the file once held",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "release": "a", "nightly": [] } } } }',
    /at \/opencode\/models\/claude: must be array/,
  ],
  [
    "a family that is one string",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": "a" } } }',
    /at \/opencode\/models\/claude: must be array/,
  ],
  [
    "an empty family",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": [] } } }',
    /at \/opencode\/models\/claude: must NOT have fewer than 1 items/,
  ],
  [
    "a member that is a number",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": ["a", 5] } } }',
    /at \/opencode\/models\/claude\/1: must be string/,
  ],
  [
    "an empty member",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": [""] } } }',
    /at \/opencode\/models\/claude\/0: must NOT have fewer than 1 characters/,
  ],
  [
    "a member twice in one family",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": ["a", "b", "a"] } } }',
    /at \/opencode\/models\/claude: must NOT have duplicate items/,
  ],
  [
    "the probe name as a member",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": ["a", "probe-model"] } } }',
    /lists the probe name probe-model for opencode, which every pin carries/,
  ],
  [
    "a string under two families",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": ["a", "b"], "gpt": ["c", "b"] } } }',
    /the pins file lists "b" twice for opencode/,
  ],
];

test.each(REFUSED)("%s is refused at its path", (_name, text, message) => {
  expect(() => pinsOf(text)).toThrow(message);
});

test("a good file yields each plug-in with its version and families, in the file's order, and a pin's strings read family by family, or each family's first member alone, so a reordered family moves its release string", () => {
  const pins = pinsOf(PINNED);
  const [first] = pins as [Pin, ...Pin[]];
  const [reordered] = pinsOf(PINNED.replace(FAMILY, '["claude-sonnet-5", "claude-opus-5"]')) as [
    Pin,
    ...Pin[],
  ];

  expect(pins).toEqual([
    {
      plugin: opencode,
      version: "2.6.7",
      families: [
        { name: "claude", members: ["claude-opus-5", "claude-sonnet-5"] },
        { name: "gpt", members: ["gpt-6"] },
      ],
    },
    { plugin: example, version: "1.0.0", families: [] },
  ]);
  expect(pinnedModels(first)).toEqual(["claude-opus-5", "claude-sonnet-5", "gpt-6"]);
  expect(releaseModels(first)).toEqual(["claude-opus-5", "gpt-6"]);
  expect(releaseModels(reordered)).toEqual(["claude-sonnet-5", "gpt-6"]);
  expect(pinsOf('{ "example": { "version": "latest", "models": {} } }')).toEqual([
    { plugin: example, version: "latest", families: [] },
  ]);
});
