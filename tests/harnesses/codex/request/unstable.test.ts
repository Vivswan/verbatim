// What the grammar would get wrong silently: a span it names under the wrong kind or not at all, a kind the GAPS
// rows do not name, or a minted id whose clock group moved under its prefix read as the harness's own change.

import { expect, setDefaultTimeout, test } from "bun:test";
import { uniq } from "es-toolkit";
import { unstableSpan } from "../../../../src/harnesses/codex/request/unstable.ts";
import { ownedThroughout, variations } from "../../../../src/profile/measure/unstable.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { vary } from "../../../helpers/profile/variation.ts";
import { gapRows, gapsPagePath } from "../../../helpers/repo/gaps_rows.ts";

setDefaultTimeout(STORE_CAP);

// What Codex mints at the turn is what varies between two runs: a UUIDv7 is named whole with the prefix Codex
// spells it under, the v4 sampling request id under its key inside the turn metadata string, and the millisecond
// start inside that string. A date, a v4 elsewhere or a v5 id, or an ISO clock is nobody's, the control.
//
// The prefix is the token's: the word diff keeps `msg_` glued to the id's first segment, the v7 timestamp's top 32
// bits, so a derived id minted in another 65.536-second window than the live one differs in that token. A rule
// owning the bare id alone could not hold it: a build of 0.179.0 once reported the notes member's injected ids as
// derived differences for that reason.
//
// A prefix that differs, one side bare, or a prefix Codex spells no item under, is nobody's.
test.each([
  {
    first: "msg_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
    second: "msg_019b5c2e-7c1a-7a2b-9f3e-ffffffffffff",
    named: { start: 0, end: 40, kind: "minted-id" },
  },
  {
    first: "msg_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
    second: "msg_019b5c2f-0000-7000-8000-000000000000",
    named: { start: 0, end: 40, kind: "minted-id" },
  },
  {
    first: '"id":"fco_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f"',
    second: '"id":"fco_019b5c2f-0000-7000-8000-000000000000"',
    named: { start: 6, end: 46, kind: "minted-id" },
  },
  {
    first: '"turn_id":"019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f"',
    second: '"turn_id":"019b5c2f-0000-7000-8000-000000000000"',
    named: { start: 11, end: 47, kind: "minted-id" },
  },
  {
    first: '"sampling_request_id":"d562d97e-9bd8-4f62-afaf-0d120eb55efb"',
    second: '"sampling_request_id":"396851ad-1c2e-4b7d-8e9f-0a1b2c3d4e5f"',
    named: { start: 23, end: 59, kind: "minted-id" },
  },
  {
    first: '{"turn_started_at_unix_ms":1798529927199,"model":"m"}',
    second: '{"turn_started_at_unix_ms":1798529999999,"model":"m"}',
    named: { start: 27, end: 40, kind: "turn-start" },
  },
  {
    first: "1798603765.1653333",
    second: "1798603771.5691824",
    named: { start: 0, end: 18, kind: "create-time" },
  },
])("$first against $second is named $named.kind", ({ first, second, named }) => {
  expect(unstableSpan(vary(first, second))).toEqual(named);
});

test.each([
  { first: "on Sat Dec 27 2026 the run", second: "on Sat Dec 28 2026 the run" },
  {
    first: "msg_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
    second: "fco_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
  },
  {
    first: "msg_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
    second: "019b5c2f-0000-7000-8000-000000000000",
  },
  {
    first: "external_019b5c2e-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
    second: "external_019b5c2f-7c1a-7a2b-9f3e-0a1b2c3d4e5f",
  },
  {
    first: "thread 019b5c2e-7c1a-4a2b-9f3e-0a1b2c3d4e5f started",
    second: "thread 019b5c2e-7c1a-4a2b-9f3e-ffffffffffff started",
  },
  {
    first: "msg_019b5c2e-7c1a-5a2b-9f3e-0a1b2c3d4e5f",
    second: "msg_019b5c2e-7c1a-5a2b-9f3e-ffffffffffff",
  },
  { first: "at 2026-03-04T09:00:07.000Z the run", second: "at 2026-03-04T09:00:12.000Z the run" },
  { first: "count 1798603765 so far", second: "count 1798603771 so far" },
])("$first against $second is nobody's", ({ first, second }) => {
  expect(unstableSpan(vary(first, second))).toBeUndefined();
});

test(`${gapsPagePath("codex")}'s unstable rows are the kinds the rules name`, () => {
  // The grammar names a kind once per rule, the minted id once per prefix; the rows name each kind once.
  expect([...gapRows("codex", "unstable")].sort()).toEqual(uniq(unstableSpan.kinds).sort());
});

// A v7 id's first group is the top 32 bits of its clock, so two ids minted 65,536 ms apart differ there, under the
// `msg_` the word diff keeps with the group; a build read inexact on such a turn by the clock.
test("a minted id whose first group moved under its prefix is the grammar's own, the pair trimmed to the id", () => {
  const first = "item msg_01a2c41f-0000-7000-8000-000000000001 sent";
  const across = "item msg_01a2c420-0000-7000-8000-000000000002 sent";

  expect(ownedThroughout(first, across, variations(first, across), { unstableSpan })).toBe(true);
});
