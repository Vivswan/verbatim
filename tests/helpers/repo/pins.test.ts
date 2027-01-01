// The pins file's grammar, which nothing else enforces before a binary is fetched: a text that is not an object, a
// pin that is not an object of version and models, a key the pin does not have, a version that is not a string or
// is no reference in the CLI grammar, a name no plug-in has, a models value that is missing or the flat list the
// file once held, a family named outside the kebab word, a family that is a bare list or has no members or an empty
// list of them, a member that is not a string or is empty, a member twice in one family, the probe name anywhere
// (every pin carries it), a provider that is no string, is empty, is one the plug-in declares none of or is the
// launcher's own identity, and one string twice under one route across families, which no schema keyword sees, are
// each refused at their path; a good file yields each plug-in with its version and families in the file's order, an
// empty object of families included, the strings once each (a string under two routes stands in two families), and
// the cells per family route, the release cells being each family's first member, so a reordered family moves its
// release string (the pick rule CONTRIBUTING.md states).
import { expect, setDefaultTimeout, test } from "bun:test";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import { STORE_CAP } from "../host/constants.ts";
import {
  allMembers,
  cellsOf,
  type Pin,
  pinnedModels,
  pinsOf,
  releaseMembers,
  routeOfRun,
} from "./pins.ts";

setDefaultTimeout(STORE_CAP);

const NONE = "{}";
const FAMILY = '{ "members": ["claude-opus-5", "claude-sonnet-5"] }';
const PINNED = [
  "{",
  '  "opencode": {',
  '    "version": "2.6.7",',
  `    "models": { "claude": ${FAMILY}, "gpt": { "provider": "openai", "members": ["gpt-6"] } }`,
  "  },",
  '  "example": {',
  '    "version": "1.0.0",',
  '    "models": {',
  '      "own": { "members": ["example-string"] },',
  '      "routed": { "provider": "example-provider", "members": ["example-string"] }',
  "    }",
  "  }",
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
    "a family that is the list the file once held",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": ["a"] } } }',
    /at \/opencode\/models\/claude: must be object/,
  ],
  [
    "a family that is one string",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": "a" } } }',
    /at \/opencode\/models\/claude: must be object/,
  ],
  [
    "a family with no members",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "provider": "openai" } } } }',
    /at \/opencode\/models\/claude: must have required property 'members'/,
  ],
  [
    "a family with a key it does not have",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "members": ["a"], "route": "openai" } } } }',
    /at \/opencode\/models\/claude: must NOT have additional properties/,
  ],
  [
    "an empty family",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "members": [] } } } }',
    /at \/opencode\/models\/claude\/members: must NOT have fewer than 1 items/,
  ],
  [
    "a member that is a number",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "members": ["a", 5] } } } }',
    /at \/opencode\/models\/claude\/members\/1: must be string/,
  ],
  [
    "an empty member",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "members": [""] } } } }',
    /at \/opencode\/models\/claude\/members\/0: must NOT have fewer than 1 characters/,
  ],
  [
    "a member twice in one family",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "members": ["a", "b", "a"] } } } }',
    /at \/opencode\/models\/claude\/members: must NOT have duplicate items/,
  ],
  [
    "the probe name as a member",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "members": ["a", "probe-model"] } } } }',
    /lists the probe name probe-model for opencode, which every pin carries/,
  ],
  [
    "a provider that is a number",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "provider": 5, "members": ["a"] } } } }',
    /at \/opencode\/models\/claude\/provider: must be string/,
  ],
  [
    "an empty provider",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "provider": "", "members": ["a"] } } } }',
    /at \/opencode\/models\/claude\/provider: must NOT have fewer than 1 characters/,
  ],
  [
    "a provider the plug-in declares none of",
    '{ "example": { "version": "1.0.0", "models": { "own": { "provider": "nope", "members": ["a"] } } } }',
    /example declares no provider nope to build a profile under; it declares example-provider/,
  ],
  [
    "a provider that is the launcher's own identity",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "provider": "anthropic", "members": ["a"] } } } }',
    /names anthropic for opencode's claude family, the launcher's own identity, which a family runs under when it names none/,
  ],
  [
    "a string twice under the launcher's own route",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "members": ["a", "b"] }, "gpt": { "members": ["c", "b"] } } } }',
    /the pins file lists "b" twice under the launcher's own route for opencode/,
  ],
  [
    "a string twice under one provider",
    '{ "opencode": { "version": "2.6.7", "models": { "claude": { "provider": "openai", "members": ["a", "b"] }, "gpt": { "provider": "openai", "members": ["b"] } } } }',
    /the pins file lists "b" twice under openai for opencode/,
  ],
];

test.each(REFUSED)("%s is refused at its path", (_name, text, message) => {
  expect(() => pinsOf(text)).toThrow(message);
});

test("a good file yields each plug-in with its version and families in the file's order, its strings once each, and its cells per family route, the release cells each family's first member, so a reordered family moves its release string", () => {
  const pins = pinsOf(PINNED);
  const [first, second] = pins as [Pin, Pin, ...Pin[]];
  const [reordered] = pinsOf(
    PINNED.replace(FAMILY, '{ "members": ["claude-sonnet-5", "claude-opus-5"] }'),
  ) as [Pin, ...Pin[]];

  expect(pins).toEqual([
    {
      plugin: opencode,
      version: "2.6.7",
      families: [
        { name: "claude", members: ["claude-opus-5", "claude-sonnet-5"] },
        { name: "gpt", provider: "openai", members: ["gpt-6"] },
      ],
    },
    {
      plugin: example,
      version: "1.0.0",
      families: [
        { name: "own", members: ["example-string"] },
        { name: "routed", provider: "example-provider", members: ["example-string"] },
      ],
    },
  ]);
  expect(pinnedModels(first)).toEqual(["claude-opus-5", "claude-sonnet-5", "gpt-6"]);
  expect(pinnedModels(second)).toEqual(["example-string"]);
  expect(cellsOf(first, allMembers)).toEqual([
    { harness: "opencode", model: "probe-model" },
    { harness: "opencode", model: "claude-opus-5" },
    { harness: "opencode", model: "claude-sonnet-5" },
    { harness: "opencode", model: "gpt-6", provider: "openai" },
  ]);
  expect(cellsOf(first, releaseMembers)).toEqual([
    { harness: "opencode", model: "probe-model" },
    { harness: "opencode", model: "claude-opus-5" },
    { harness: "opencode", model: "gpt-6", provider: "openai" },
  ]);
  expect(cellsOf(reordered, releaseMembers)).toEqual([
    { harness: "opencode", model: "probe-model" },
    { harness: "opencode", model: "claude-sonnet-5" },
    { harness: "opencode", model: "gpt-6", provider: "openai" },
  ]);
  expect(cellsOf(second, allMembers)).toEqual([
    { harness: "example", model: "probe-model" },
    { harness: "example", model: "example-string" },
    { harness: "example", model: "example-string", provider: "example-provider" },
  ]);
  expect(pinsOf('{ "example": { "version": "latest", "models": {} } }')).toEqual([
    { plugin: example, version: "latest", families: [] },
  ]);
});

// The route a run is under, the rule the tier and the release gate's cache key share: the probe name's run is the
// launcher's own alone; a string's run is under a route of a family listing it, the variable absent or empty
// reading as the launcher's own, so a string listed under a provider alone refuses the launcher's own route and one
// listed under the launcher's own alone refuses the provider's; an identity the plug-in declares none of refuses
// by name before any family is read.
test("routeOfRun holds a run to a family's route: the probe name to the launcher's own, a string to a family listing it under the route asked, absent or empty as the launcher's own", () => {
  const [opencode, example] = pinsOf(PINNED) as [Pin, Pin, ...Pin[]];

  expect(routeOfRun(opencode, "probe-model", undefined)).toBeUndefined();
  expect(() => routeOfRun(opencode, "probe-model", "openai")).toThrow(
    "the probe name's run is the launcher's own; no provider openai beside it",
  );
  expect(routeOfRun(opencode, "gpt-6", "openai")).toBe("openai");
  expect(() => routeOfRun(opencode, "gpt-6", undefined)).toThrow(
    `opencode's "gpt-6" runs under openai, not the launcher's own route`,
  );
  expect(() => routeOfRun(opencode, "claude-opus-5", "openai")).toThrow(
    `opencode's "claude-opus-5" runs under the launcher's own route, not openai`,
  );
  expect(routeOfRun(example, "example-string", "")).toBeUndefined();
  expect(routeOfRun(example, "example-string", "example-provider")).toBe("example-provider");
  expect(() => routeOfRun(example, "example-string", "nope")).toThrow(
    "example declares no provider nope to build a profile under; it declares example-provider",
  );
});
