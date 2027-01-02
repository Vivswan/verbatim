// The shared JSON module against what the platform and its libraries fix from outside. The one walk over a value's
// string leaves: the probe's placement substitution, the slot marker, and the slot filler each walked a wire body
// their own way, and the marker's refusal printed the leaf's path its own way; one walk hands every string leaf with
// its keys from the root, keeps a list, an object, its key order, and an own key named __proto__ (a provider body
// may carry one), and leaves every other leaf as it is. The lossless reader: JSON.parse rounds 9007199254740993 to
// 9007199254740992 and 0.1234567890123456789 to 0.12345678901234568 before any reader sees them, so a wire body
// carrying either rendered changed; which spellings the double holds is lossless-json's judgement, pinned per
// spelling so a change in its reading, or in the platform's source text and raw JSON, shows here.
// The byte-order comparator: JS sorts strings by UTF-16 code unit, which puts an astral character before U+FF5E,
// where Go's encoding/json and serde_json, writing keys in UTF-8 byte order, put it after.
// The field-path grammar: a field path is spelled by the writers and read by the CLI's --drop-unsupported, which must
// agree on every key kind.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  byUtf8Bytes,
  type FieldKey,
  fieldKeys,
  fieldPath,
  isFieldPath,
  isJsonObject,
  isNumberLiteral,
  type JsonKeys,
  type JsonValue,
  losslessJson,
  mapStrings,
  PATH_PATTERN,
  pairLeaves,
  stringLeaves,
} from "../../src/shared/json.ts";
import { STORE_CAP } from "../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const VALUE = JSON.parse(
  '{"a":["x",{"b":"y","n":1,"z":null,"__proto__":"p"}],"c":"","d":{},"e":[]}',
) as JsonValue;

test("mapStrings hands each string leaf with its keys in walk order, keeps the shape and key order, and leaves the other leaves alone", () => {
  const seen: [string, JsonKeys][] = [];
  const mapped = mapStrings(VALUE, (text, keys) => {
    seen.push([text, keys]);
    return text.toUpperCase();
  });

  expect(seen).toEqual([
    ["x", ["a", 0]],
    ["y", ["a", 1, "b"]],
    ["p", ["a", 1, "__proto__"]],
    ["", ["c"]],
  ]);
  expect(JSON.stringify(mapped)).toBe(
    '{"a":["X",{"b":"Y","n":1,"z":null,"__proto__":"P"}],"c":"","d":{},"e":[]}',
  );
  expect(JSON.stringify(VALUE)).toBe(
    '{"a":["x",{"b":"y","n":1,"z":null,"__proto__":"p"}],"c":"","d":{},"e":[]}',
  );
  expect(stringLeaves(VALUE)).toEqual(["x", "y", "p", ""]);
  expect(mapStrings("bare", (text) => `${text}!`)).toBe("bare!");
  expect(stringLeaves(7)).toEqual([]);
  // A kept literal is a leaf the walk hands back by reference, so its raw JSON still renders as the number.
  const literal = JSON.rawJSON("9007199254740993");
  if (!isNumberLiteral(literal)) throw new Error("a JSON number is a literal");
  const kept = mapStrings({ n: literal }, (text) => `${text}!`);
  expect(isJsonObject(kept) ? kept.n : undefined).toBe(literal);
  expect(stringLeaves({ n: literal })).toEqual([]);
});

// The walk over two values in step carries the profile's diff and a store's read-back check, each by its own rules,
// so the rule both lean on is pinned here once.
test("pairLeaves walks two lists to the longer's end and two records by both sides' own keys, names any other differing pair a leaf (a kept literal by its text), and takes the walk's word over its rule", () => {
  const before = JSON.parse('{"z":[1,2],"a":{"__proto__":{},"k":"x"},"n":1,"s":"same"}');
  const after = JSON.parse('{"z":[1],"a":{"k":"y","m":true},"n":1,"s":"same","p":null}');

  expect(pairLeaves(before, after, ["root"], { at: () => undefined })).toEqual([
    { keys: ["root", "z", 1], before: 2, after: undefined },
    { keys: ["root", "a", "__proto__"], before: {}, after: undefined },
    { keys: ["root", "a", "k"], before: "x", after: "y" },
    { keys: ["root", "a", "m"], before: undefined, after: true },
    { keys: ["root", "p"], before: undefined, after: null },
  ]);
  const ruled = pairLeaves(before, after, [], {
    at: ({ keys }) => {
      if (keys.length !== 1) return undefined;
      if (keys[0] === "a") return "leaf";

      return keys[0] === "p" ? "skip" : undefined;
    },
    order: (names) => names.toSorted(),
  });
  expect(ruled.map((pair) => pair.keys)).toEqual([["a"], ["z", 1]]);
  // The order hook is asked for a record the walk enters alone, never for one passed by or named a leaf.
  const asked: string[][] = [];
  const entered = pairLeaves(
    [{ b: 0 }, { b: 0 }, { a: 0, b: 0 }],
    [{ b: 1 }, { b: 1 }, { a: 1, b: 1 }],
    [],
    {
      at: ({ keys }) => {
        if (keys[0] === 0) return "skip";

        return keys[0] === 1 ? "leaf" : undefined;
      },
      order: (names) => {
        asked.push([...names]);

        return names;
      },
    },
  );
  expect(entered.map((pair) => pair.keys)).toEqual([[1], [2, "a"], [2, "b"]]);
  expect(asked).toEqual([["a", "b"]]);
  expect(pairLeaves("same", "same", [], { at: () => undefined })).toEqual([]);
  const kept = (text: string) => ({ n: JSON.rawJSON(text) });
  const any = { at: () => undefined };
  expect(pairLeaves(kept("9007199254740993"), kept("9007199254740993"), [], any)).toEqual([]);
  expect(pairLeaves(kept("9007199254740993"), kept("1"), [], any).map((p) => p.keys)).toEqual([
    ["n"],
  ]);
});

// Each spelling with what the reader makes of it: kept as written, or the plain number as JSON.stringify spells it.
const SPELLINGS: readonly [spelling: string, read: "kept" | string][] = [
  ["42", "42"],
  ["0.5", "0.5"],
  ["-1.5", "-1.5"],
  ["1.0", "1"],
  ["1.50", "1.5"],
  ["1e2", "100"],
  ["0.30000000000000004", "0.30000000000000004"],
  ["9007199254740993", "kept"],
  ["9223372036854775807", "kept"],
  ["100000000000000000000", "kept"],
  ["0.1234567890123456789", "kept"],
  ["1.000000000000000000001", "kept"],
  ["-0", "kept"],
  ["-0.0", "kept"],
  ["1e400", "kept"],
  ["1e-400", "kept"],
];

test.each(SPELLINGS)("%s reads as %s", (spelling, read) => {
  const value = losslessJson(`{"n": ${spelling}}`);
  if (!isJsonObject(value)) throw new Error("the text is an object");

  expect(isNumberLiteral(value.n)).toBe(read === "kept");
  expect(JSON.stringify(value)).toBe(`{"n":${read === "kept" ? spelling : read}}`);
});

test("a kept literal is a leaf to the one object check, an object whose key is named rawJSON stays an object, and raw JSON that is no number is no literal", () => {
  const value = losslessJson('{"n": 9007199254740993, "o": {"rawJSON": "9007199254740993"}}');
  if (!isJsonObject(value)) throw new Error("the text is an object");

  expect([isJsonObject(value.n), isNumberLiteral(value.n)]).toEqual([false, true]);
  expect([isJsonObject(value.o), isNumberLiteral(value.o)]).toEqual([true, false]);
  expect(isNumberLiteral(JSON.rawJSON("true"))).toBe(false);
});

// JSON.parse keeps the last of a repeated key, which src/request/translate.ts reports beside the literals.
// A reader that refused the key (lossless-json's default on this input) would drop the body.
test("a repeated key reads as its last value, the literals kept", () => {
  expect(JSON.stringify(losslessJson('{"a": 1, "a": 2, "n": 9007199254740993}'))).toBe(
    '{"a":2,"n":9007199254740993}',
  );
});

function nested(depth: number): string {
  return `${"[".repeat(depth)}9007199254740993${"]".repeat(depth)}`;
}

// The limit sits under the engines' reviver limits (node about two thousand levels, bun 4500), so the same bodies
// are refused on each; 100000 levels pass both limits, and the refusal still names the depth and the limit. An
// empty innermost container counts as a level like a filled one.
test("a body nested past 1000 levels is refused by its depth and the limit, one at the limit parses, and one past the engine's own limit is refused the same way", () => {
  expect(() => losslessJson(nested(1001))).toThrow(
    "the body nests 1001 levels deep, past the 1000 levels the reader follows",
  );
  expect(() => losslessJson(`${"[".repeat(1001)}${"]".repeat(1001)}`)).toThrow(
    "the body nests 1001 levels deep",
  );
  expect(JSON.stringify(losslessJson(nested(1000)))).toBe(nested(1000));
  expect(() => losslessJson(nested(100_000))).toThrow(
    "the body nests 100000 levels deep, past the 1000 levels the reader follows",
  );
  // bun's engine refuses the deep subtree while parsing, and the plain parse then keeps the shadowing key alone.
  expect(() => losslessJson(`{"a": ${nested(100_000)}, "a": 1}`)).toThrow(
    "the body nests deeper than the engine reads, past the 1000 levels the reader follows",
  );
});

test("an own __proto__ key survives the reader as an own key, the prototype untouched", () => {
  const value = losslessJson('{"__proto__": {"polluted": true}, "n": 1e400}');

  expect(Object.hasOwn(value as object, "__proto__")).toBe(true);
  expect(Object.getPrototypeOf(value)).toBe(Object.prototype);
});

// U+10000 is the surrogate pair D800 DC00 and the bytes F0 90 80 80; U+FF5E is the code unit FF5E and the bytes
// EF BD 9E. The default sort is the control: it puts the pair first, and the byte order puts it last.
test("byUtf8Bytes orders strings as UTF-8 bytes where JS's code unit order disagrees, an astral character against one at U+E000 or above", () => {
  const astral = "\u{10000}";
  const bmp = "\uFF5E";

  expect([astral, bmp].sort()).toEqual([astral, bmp]);
  expect([astral, bmp].sort(byUtf8Bytes)).toEqual([bmp, astral]);
  expect([bmp, astral].sort(byUtf8Bytes)).toEqual([bmp, astral]);
  expect(byUtf8Bytes("a", "a")).toBe(0);
});

// The CLI's --drop-unsupported drops what a writer's refusal named: the spelling the writers produce and the
// reading the CLI does are two functions that must agree on every key kind, or the wrong field is dropped.
const PATH_ROUND_TRIPS: readonly (readonly [string, readonly FieldKey[]])[] = [
  ["agent.version", ["agent", "version"]],
  ["steps[4].metrics.cache_read_tokens", ["steps", 4, "metrics", "cache_read_tokens"]],
  ['steps[2].extensions["com.example.other"]', ["steps", 2, "extensions", "com.example.other"]],
  [
    'steps[0].content[1].extensions["a \\"quoted\\" key"]',
    ["steps", 0, "content", 1, "extensions", 'a "quoted" key'],
  ],
  ["trajectories[1]", ["trajectories", 1]],
  ['steps[0].actions[0].arguments[""]', ["steps", 0, "actions", 0, "arguments", ""]],
  ['steps[0].extensions["a\\u0001b"]', ["steps", 0, "extensions", "a\u0001b"]],
  ["trajectories[1].steps[0].citations", ["trajectories", 1, "steps", 0, "citations"]],
  ['["not an identifier"].x', ["not an identifier", "x"]],
  ["[1].x", [1, "x"]],
];

const MALFORMED_PATHS = [
  "",
  ".agent",
  "steps[0]metrics",
  'agent["x"]y',
  '["\\u"]',
  '["a\u0001b"]',
  "steps[]",
  "steps[01]",
  "steps[-1]",
  "steps[a]",
  "agent..version",
  'x["unterminated]',
];

test.each(PATH_ROUND_TRIPS)("%s spells its keys and reads back to them", (path, keys) => {
  expect(fieldKeys(path)).toEqual([...keys]);
  expect(fieldPath(...keys)).toBe(path);
  expect(isFieldPath(path)).toBe(true);
});

// The pattern finds a path's shape in a text, an opening token and its continuations; the quoted key's JSON is the
// reader's to refuse, so of the malformed table only the two quoted keys JSON refuses have the shape.
test("the path pattern matches every round-trip path whole and, of the malformed, only the two JSON refuses", () => {
  const whole = new RegExp(`^(?:${PATH_PATTERN.source})$`);
  expect(PATH_ROUND_TRIPS.filter(([path]) => !whole.test(path))).toEqual([]);
  expect(MALFORMED_PATHS.filter((path) => whole.test(path))).toEqual(['["\\u"]', '["a\u0001b"]']);
});

test.each(MALFORMED_PATHS)("%j is not a field path", (path) => {
  expect(() => fieldKeys(path)).toThrow(/field path/);
  expect(isFieldPath(path)).toBe(false);
});
