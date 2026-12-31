// An unstable span is named by the token the store's grammar owns around it on both sides, with the kind of its
// GAPS.md row: the conversation id agy spells in its prompt, and the wall clock it stamps into a turn, whose seconds
// alone the two runs differ in; a kind with no row fails the release tier's GAPS check, and a place no grammar holds
// fails the build naming both runs' slices.
import { expect, test } from "bun:test";
import { unstableSpan } from "../../../../src/harnesses/antigravity/request/unstable.ts";
import { vary } from "../../../helpers/profile/variation.ts";
import { gapRows } from "../../../helpers/repo/gaps_rows.ts";

test.each([
  {
    first: "The current local time is: 2026-03-04T09:00:07-05:00",
    second: "The current local time is: 2026-03-04T09:00:12-05:00",
    named: { start: 27, end: 52, kind: "timestamp" },
  },
  {
    first: "Conversation ID: c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c0",
    second: "Conversation ID: d1d1d1d1-d1d1-4d1d-8d1d-d1d1d1d1d1d1",
    named: { start: 17, end: 53, kind: "conversation-id" },
  },
])(
  "$first against $second is the token $named.start..$named.end, a $named.kind",
  ({ first, second, named }) => {
    expect(unstableSpan(vary(first, second))).toEqual(named);
    expect(gapRows("antigravity", "unstable").has(named.kind)).toBe(true);
  },
);

test.each([
  { first: "on Sat Dec 27 2026 the run", second: "on Sat Dec 28 2026 the run" },
  { first: "at 12026-03-04T09:00:07.000Z the run", second: "at 12026-03-04T09:00:12.000Z the run" },
])("$first against $second names no slice, the control for the naming", ({ first, second }) => {
  expect(unstableSpan(vary(first, second))).toBeUndefined();
});
