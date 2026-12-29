// The pins file's grammar, which nothing else enforces before a binary is fetched: a pin that is not a reference in
// the CLI grammar, a version that is not a string, a name no plug-in has, and a text that is not an object are each
// refused by name; a good file yields the plug-in and the version in the file's order.
import { expect, test } from "bun:test";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import { pinsOf } from "./pins.ts";

const REFUSED: readonly [name: string, text: string, message: RegExp][] = [
  ["a list", '["opencode"]', /must hold an object of harness name to version/],
  ["a version that is a number", '{ "opencode": 2 }', /pins opencode to 2, not a version/],
  ["a version outside the grammar", '{ "opencode": "2.6 beta" }', /malformed harness reference/],
  ["a name outside the grammar", '{ "OpenCode": "2.6.7" }', /malformed harness reference/],
  ["a name no plug-in has", '{ "nope": "1.0.0" }', /unknown harness "nope"/],
];

test.each(REFUSED)("%s is refused by name", (_name, text, message) => {
  expect(() => pinsOf(text)).toThrow(message);
});

test("a good file yields each plug-in with its version, in the file's order", () => {
  expect(pinsOf('{ "opencode": "2.6.7", "example": "1.0.0" }')).toEqual([
    [opencode, "2.6.7"],
    [example, "1.0.0"],
  ]);
  expect(pinsOf('{ "example": "latest" }')).toEqual([[example, "latest"]]);
});
