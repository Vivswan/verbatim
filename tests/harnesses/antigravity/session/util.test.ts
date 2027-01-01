// The store keeps instants as protobuf timestamps while ATIF carries RFC 3339 text in any offset or separator; a
// conversion that read only one spelling, or lost the fraction, would shift a step's time silently on the way in.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  isoToTimestamp,
  timestampToIso,
} from "../../../../src/harnesses/antigravity/session/util.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

test.each([
  ["2026-01-01T00:00:01.500000000Z", { seconds: "1767225601", nanos: 500000000 }],
  ["2026-01-01T01:00:00+01:00", { seconds: "1767225600" }],
  ["2026-01-01t00:00:00.000000007z", { seconds: "1767225600", nanos: 7 }],
  ["2026-01-01 00:00:00-00:30", { seconds: "1767227400" }],
  ["1969-12-31T23:59:59.750Z", { seconds: "-1", nanos: 750000000 }],
  ["2026-01-01T00:00:00.999999999Z", { seconds: "1767225600", nanos: 999999999 }],
])("%s is the protobuf timestamp %j", (text, expected) => {
  expect(isoToTimestamp(text)).toEqual(expected);
});

test("a timestamp survives the trip to RFC 3339 text and back to the nanosecond", () => {
  const timestamp = { seconds: "1767225601", nanos: 123456789 };

  expect(timestampToIso(timestamp)).toBe("2026-01-01T00:00:01.123456789Z");
  expect(isoToTimestamp(timestampToIso(timestamp))).toEqual(timestamp);
});

test("text that is not an RFC 3339 date-time refuses, naming it", () => {
  expect(() => isoToTimestamp("2026-13-01T00:00:00Z")).toThrow('"2026-13-01T00:00:00Z"');
  expect(() => isoToTimestamp("yesterday")).toThrow("not an RFC 3339 date-time");
});

test("a timestamp outside the years RFC 3339 spells, or with nanos outside one second, refuses by name", () => {
  expect(() => timestampToIso({ seconds: "253402300800" })).toThrow("seconds");
  expect(() => timestampToIso({ seconds: "-62167219201" })).toThrow("seconds");
  expect(() => timestampToIso({ seconds: "0", nanos: -5 })).toThrow("nanos");
  expect(() => timestampToIso({ seconds: "0", nanos: 1000000000 })).toThrow("nanos");
});
