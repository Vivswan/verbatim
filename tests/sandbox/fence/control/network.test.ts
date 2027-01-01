// The control's reading is decided from the socket's code in one place, and only a loopback answer beside a
// no-route code proves a fence: a code mapped to the wrong reading, a check claiming a reading its code does not
// support, or a decision taking an answered connect for isolation would each let a probe reach the real network
// while the profile said it did not.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  fenceHolds,
  outboundReadingOf,
  parseNetworkCheck,
} from "../../../../src/sandbox/fence/control/network.ts";
import type { NetworkCheck } from "../../../../src/sandbox/fence/select/records.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const DECISIONS: readonly [loopback: boolean, code: string, holds: boolean][] = [
  [true, "ENETUNREACH", true],
  [true, "EHOSTUNREACH", false],
  [true, "ECONNREFUSED", false],
  [true, "connected", false],
  [true, "timeout", false],
  [true, "EACCES", false],
  [false, "ENETUNREACH", false],
];

test.each(DECISIONS)(
  "loopback %p and an outbound connection ending %s proves a fence: %p",
  (loopback, code, holds) => {
    const check: NetworkCheck = { loopback, outbound: { reading: outboundReadingOf(code), code } };

    expect(fenceHolds(check)).toBe(holds);
  },
);

test("a check is parsed only when its reading is the one its code decides", () => {
  const consistent: NetworkCheck = {
    loopback: true,
    outbound: { reading: "unreachable", code: "ENETUNREACH" },
  };
  const claimed = { loopback: true, outbound: { reading: "unreachable", code: "ECONNREFUSED" } };

  expect(parseNetworkCheck(consistent)).toEqual(consistent);
  expect(parseNetworkCheck(claimed)).toBeUndefined();
  expect(parseNetworkCheck({ loopback: true, outbound: { reading: "undecided" } })).toBeUndefined();
});
