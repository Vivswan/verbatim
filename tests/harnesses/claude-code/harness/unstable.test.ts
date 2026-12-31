// An unstable span is named by the token the store's grammar owns around it on both sides, with the kind of its
// GAPS.md row: the word diff hands the build a fragment (the seconds of a clock, the tail of a uuid), a kind with no
// row fails the release tier's GAPS check, and a place no grammar holds fails the build naming both runs' slices.
import { expect, test } from "bun:test";
import { unstableSpan } from "../../../../src/harnesses/claude-code/harness/unstable.ts";
import { vary } from "../../../helpers/profile/variation.ts";
import { gapRows } from "../../../helpers/repo/gaps_rows.ts";

test.each([
  {
    first: "session 11111111-1111-4111-8111-111111111111 began",
    second: "session 11111111-1111-4111-8111-222222222222 began",
    named: { start: 8, end: 44, kind: "uuid" },
  },
  {
    first: "at 2026-03-04T09:00:07.000Z the run",
    second: "at 2026-03-04T09:00:12.000Z the run",
    named: { start: 3, end: 27, kind: "timestamp" },
  },
  {
    first:
      '<system-reminder>\nNote: the file "/w/notes.txt" was read or changed before this conversation was summarized. Its contents',
    second:
      '<system-reminder>\nNote: the file "/w/hello.sh" was read or changed before this conversation was summarized. Its contents',
    named: { start: 18, end: 107, kind: "file-reference" },
  },
])(
  "$first against $second is the token $named.start..$named.end, a $named.kind",
  ({ first, second, named }) => {
    expect(unstableSpan(vary(first, second))).toEqual(named);
    expect(gapRows("claude-code", "unstable").has(named.kind)).toBe(true);
  },
);

test.each([
  { first: "on Sat Dec 27 2026 the run", second: "on Sat Dec 28 2026 the run" },
  {
    first: "key ff11111111-1111-4111-8111-111111111111 here",
    second: "key ff11111111-1111-4111-8111-222222222222 here",
  },
])("$first against $second names nothing, the control for the naming", ({ first, second }) => {
  expect(unstableSpan(vary(first, second))).toBeUndefined();
});
