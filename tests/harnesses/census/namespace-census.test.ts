// The namespace census's coverage predicate, pinned where the four censuses only exercise it: the namespace entry
// itself or a holder above it covers every payload; the planted key's own path covers the unknown-key payload
// alone, since the other two payloads plant no key; any other descendant covers nothing, so a walk refusing a key
// the pristine payload held, for another reason, while leaving the planted key silent reads as uncovered.
import { expect, test } from "bun:test";
import { coveredBy, NAMESPACE_PAYLOADS, plantedKey } from "./namespace-census.ts";

const TARGET = 'steps[0].extensions["com.github.vivswan.verbatim"]';

test("the entry or a holder above covers every payload, the planted key's path the unknown-key payload alone", () => {
  expect(coveredBy([TARGET], TARGET, undefined)).toBe(true);
  expect(coveredBy(["steps[0].extensions"], TARGET, "extra")).toBe(true);
  expect(coveredBy(["steps[0]"], TARGET, undefined)).toBe(true);
  expect(coveredBy([`${TARGET}.extra`], TARGET, "extra")).toBe(true);
  expect(coveredBy([`${TARGET}.extra`], TARGET, undefined)).toBe(false);
  expect(coveredBy([`${TARGET}.record`], TARGET, "extra")).toBe(false);
  expect(coveredBy([`${TARGET}.extra.deeper`], TARGET, "extra")).toBe(false);
  expect(coveredBy(["steps[1]"], TARGET, "extra")).toBe(false);
});

test("the unknown-key payload plants one key and the other two plant none", () => {
  expect(NAMESPACE_PAYLOADS.map(([, payload]) => plantedKey(payload))).toEqual([
    "extra",
    undefined,
    undefined,
  ]);
});
