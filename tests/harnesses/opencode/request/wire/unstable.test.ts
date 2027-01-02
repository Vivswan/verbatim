// An unstable span is named by the token the store's grammar owns around it on both sides, with the kind of its
// GAPS.md row: the word diff hands the build a fragment (the seconds of a clock, the tail of an id), a kind with no
// row fails the release tier's GAPS check, and a place no grammar holds fails the build naming both runs' slices; a
// longer digit run is no epoch, whichever part of it varied.

import { expect, setDefaultTimeout, test } from "bun:test";
import { unstableSpan } from "../../../../../src/harnesses/opencode/request/wire/unstable.ts";
import { STORE_CAP } from "../../../../helpers/host/constants.ts";
import { vary } from "../../../../helpers/profile/variation.ts";
import { gapRows } from "../../../../helpers/repo/gaps_rows.ts";

setDefaultTimeout(STORE_CAP);

test.each([
  {
    first: "session ses_0193f2a1b2c3Ab12Cd34Ef56Gh here",
    second: "session ses_0193f2a1b2c3Xy98Zw76Vu54Ts here",
    named: { start: 8, end: 38, kind: "session-id" },
  },
  {
    first: "msg_0193f2a1b2c3Ab12Cd34Ef56Gh",
    second: "msg_0193f2a1b2c3Xy98Zw76Vu54Ts",
    named: { start: 0, end: 30, kind: "message-id" },
  },
  {
    first: "part prt_0193f2a1b2c3Ab12Cd34Ef56Gh",
    second: "part prt_0193f2a1b2c3Xy98Zw76Vu54Ts",
    named: { start: 5, end: 35, kind: "message-id" },
  },
  {
    first: "created 1736935200000 ms",
    second: "created 1736935261000 ms",
    named: { start: 8, end: 21, kind: "timestamp" },
  },
])(
  "$first against $second is the token $named.start..$named.end, a $named.kind",
  ({ first, second, named }) => {
    expect(unstableSpan(vary(first, second))).toEqual(named);
    expect(gapRows("opencode", "unstable").has(named.kind)).toBe(true);
  },
);

test.each([
  { first: "on Sat Dec 27 2026 the run", second: "on Sat Dec 28 2026 the run" },
  { first: "id 12345678901234", second: "id 99999998901234" },
  { first: "id 12345678901234", second: "id 12345678901299" },
])("$first against $second names no token, the control for the naming", ({ first, second }) => {
  expect(unstableSpan(vary(first, second))).toBeUndefined();
});
