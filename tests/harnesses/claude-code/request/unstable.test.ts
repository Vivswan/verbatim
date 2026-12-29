// An unstable span is named by the token the store's grammar owns around it on both sides, with the kind of its
// GAPS.md row: the word diff hands the build a fragment (the seconds of a clock, the tail of a uuid), a kind with no
// row fails the end-to-end GAPS check, and a place no grammar holds fails the build naming both runs' slices.
import { expect, test } from "bun:test";
import { unstableSpan } from "../../../../src/harnesses/claude-code/request/unstable.ts";
import { gapRows } from "../../../helpers/gaps_rows.ts";
import { vary } from "../../../helpers/variation.ts";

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
])(
  "$first against $second is refused with both slices, the control for the naming",
  ({ first, second }) => {
    expect(() => unstableSpan(vary(first, second))).toThrow("which no rule names");
  },
);
