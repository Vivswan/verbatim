// The pins file's grammar, which nothing else enforces before a binary is fetched: a text that is not an object, a
// pin that is not an object of version and models, a key the pin does not have, a version that is not a string or
// is no reference in the CLI grammar, a name no plug-in has, a models value that is missing or the flat list the
// file once held, a family named outside the kebab word, a family missing its release string or carrying a key it
// does not have, a release or nightly string that is not a string or is empty, a nightly string twice, the probe
// name anywhere (every pin carries it), and one string under two families or under both keys of one, which no
// schema keyword sees, are each refused at their path; a good file yields each plug-in with its version and
// families in the file's order, an empty object of families included, and the two readings of a pin's strings.
import { expect, test } from "bun:test";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import { type Pin, pinnedModels, pinsOf, releaseModels } from "./pins.ts";

const NONE = "{}";
const FAMILY = '{ "release": "claude-opus-5", "nightly": ["claude-sonnet-5"] }';
const PINNED = [
  "{",
  '  "opencode": {',
  '    "version": "2.6.7",',
  '    "models": {',
  `      "claude": ${FAMILY},`,
  '      "gpt": { "release": "gpt-6", "nightly": [] }',
  "    }",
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
    "a family without its release string",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "nightly": [] } } } }',
    /at \/opencode\/models\/claude: must have required property 'release'/,
  ],
  [
    "a family with a key it does not have",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "release": "a", "nightly": [], "gate": "a" } } } }',
    /at \/opencode\/models\/claude: must NOT have additional properties/,
  ],
  [
    "a release that is a number",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "release": 5, "nightly": [] } } } }',
    /at \/opencode\/models\/claude\/release: must be string/,
  ],
  [
    "an empty release",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "release": "", "nightly": [] } } } }',
    /at \/opencode\/models\/claude\/release: must NOT have fewer than 1 characters/,
  ],
  [
    "nightly strings that are one string",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "release": "a", "nightly": "b" } } } }',
    /at \/opencode\/models\/claude\/nightly: must be array/,
  ],
  [
    "a nightly string that is a number",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "release": "a", "nightly": ["b", 5] } } } }',
    /at \/opencode\/models\/claude\/nightly\/1: must be string/,
  ],
  [
    "a nightly string twice",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "release": "a", "nightly": ["b", "c", "b"] } } } }',
    /at \/opencode\/models\/claude\/nightly: must NOT have duplicate items/,
  ],
  [
    "the probe name as a release string",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "release": "probe-model", "nightly": [] } } } }',
    /lists the probe name probe-model for opencode, which every pin carries/,
  ],
  [
    "the probe name as a nightly string",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "release": "a", "nightly": ["probe-model"] } } } }',
    /lists the probe name probe-model for opencode, which every pin carries/,
  ],
  [
    "a string under two families",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "release": "a", "nightly": ["b"] }, "gpt": { "release": "c", "nightly": ["b"] } } } }',
    /the pins file lists "b" twice for opencode/,
  ],
  [
    "a release string among its own nightly strings",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "release": "a", "nightly": ["b", "a"] } } } }',
    /the pins file lists "a" twice for opencode/,
  ],
];

test.each(REFUSED)("%s is refused at its path", (_name, text, message) => {
  expect(() => pinsOf(text)).toThrow(message);
});

test("a good file yields each plug-in with its version and families, in the file's order, and a pin's strings read release first per family, or the release strings alone", () => {
  const pins = pinsOf(PINNED);
  const [first] = pins as [Pin, ...Pin[]];

  expect(pins).toEqual([
    {
      plugin: opencode,
      version: "2.6.7",
      families: [
        { name: "claude", release: "claude-opus-5", nightly: ["claude-sonnet-5"] },
        { name: "gpt", release: "gpt-6", nightly: [] },
      ],
    },
    { plugin: example, version: "1.0.0", families: [] },
  ]);
  expect(pinnedModels(first)).toEqual(["claude-opus-5", "claude-sonnet-5", "gpt-6"]);
  expect(releaseModels(first)).toEqual(["claude-opus-5", "gpt-6"]);
  expect(pinsOf('{ "example": { "version": "latest", "models": {} } }')).toEqual([
    { plugin: example, version: "latest", families: [] },
  ]);
});
