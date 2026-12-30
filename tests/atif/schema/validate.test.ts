// RFC 6901 is an external contract json-pointer's parse answers for on the schema resolver's and the refusals'
// behalf: a pointer is split on "/", each token's "~1" then "~0" escapes undone in that order, nothing
// percent-decoded (the fragment form decodes once before it is handed over), the empty pointer the whole document
// and "/" the empty key.
import { expect, test } from "bun:test";
import pointer from "json-pointer";

const CASES: readonly [pointer: string, segments: string[]][] = [
  ["", []],
  ["/", [""]],
  ["/$defs/step", ["$defs", "step"]],
  ["/a~1b/c~0d", ["a/b", "c~d"]],
  ["/m~01n", ["m~1n"]],
  ["/a%20b/x%2Fy", ["a%20b", "x%2Fy"]],
  ["/0/1", ["0", "1"]],
];

test.each(CASES)("%j splits per RFC 6901", (text, segments) => {
  expect(pointer.parse(text)).toEqual(segments);
});
