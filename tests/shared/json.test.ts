// The probe's placement substitution, the slot marker, and the slot filler each walked a wire body's string leaves
// their own way, and the marker's refusal printed the leaf's path its own way. One walk hands every string leaf with
// its keys from the root, keeps a list, an object, its key order, and an own key named __proto__ (a provider body
// may carry one), and leaves every other leaf as it is.
import { expect, test } from "bun:test";
import { type JsonKeys, type JsonValue, mapStrings, stringLeaves } from "../../src/shared/json.ts";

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
});
