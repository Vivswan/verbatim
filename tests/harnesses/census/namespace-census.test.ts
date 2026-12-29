// The payload table's one invariant, pinned where the four censuses only exercise it: the unknown-key payload plants
// one key and the other two plant none, so the planted key's own path can cover that payload alone.
import { expect, test } from "bun:test";
import { NAMESPACE_PAYLOADS, plantedKey } from "./namespace-census.ts";

test("the unknown-key payload plants one key and the other two plant none", () => {
  expect(NAMESPACE_PAYLOADS.map(([, payload]) => plantedKey(payload))).toEqual([
    "extra",
    undefined,
    undefined,
  ]);
});
