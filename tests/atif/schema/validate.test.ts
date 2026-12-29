// RFC 6901 is an external contract the pointer reader answers for: a pointer is split on "/", each token's "~1"
// then "~0" escapes undone in that order, nothing percent-decoded (the fragment form decodes once before it is
// handed here), the empty pointer the whole document and "/" the empty key.
import { expect, test } from "bun:test";
import { pointerSegments } from "../../../src/atif/schema/validate.ts";

const CASES: readonly [pointer: string, segments: string[]][] = [
  ["", []],
  ["/", [""]],
  ["/$defs/step", ["$defs", "step"]],
  ["/a~1b/c~0d", ["a/b", "c~d"]],
  ["/m~01n", ["m~1n"]],
  ["/a%20b/x%2Fy", ["a%20b", "x%2Fy"]],
  ["/0/1", ["0", "1"]],
];

test.each(CASES)("%j splits per RFC 6901", (pointer, segments) => {
  expect(pointerSegments(pointer)).toEqual(segments);
});
