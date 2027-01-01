// The epoch count of an RFC 3339 text is cut from its digits, never summed in binary64: a fraction of
// `.999999999` added to a count near 1.7e12 lands on the next millisecond (the double's spacing there is about
// a quarter of a microsecond), which a formatter printing the second would carry over.
import { expect, setDefaultTimeout, test } from "bun:test";
import { instantOf } from "../../../src/atif/document/util.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const SECOND = Date.UTC(2025, 0, 15, 10, 0, 2);

test.each([
  ["2025-01-15T10:00:02.999Z", SECOND + 999],
  ["2025-01-15T10:00:02.999999999Z", SECOND + 999],
  ["2025-01-15T10:00:02.9995Z", SECOND + 999],
  ["2025-01-15T11:00:02.001+01:00", SECOND + 1],
  ["1969-12-31T23:59:59.9995Z", -1],
  ["2026-06-30T23:59:60.5Z", Date.UTC(2026, 6, 1) + 500],
  ["2025-01-15 10:00:02Z", SECOND],
  ["not a time", undefined],
])("instantOf(%j) is %p", (text, expected) => {
  expect(instantOf(text)).toBe(expected);
});
