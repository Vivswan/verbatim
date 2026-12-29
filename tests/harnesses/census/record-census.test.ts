// The census's coverage predicate, pinned where the four censuses only exercise it: a refusal at the object or
// above covers any mutation; the planted key's own path covers the mutation that planted it alone, since the two
// that replace the object leave no such key, so a refusal there is an unrelated descendant that covers nothing.
import { expect, test } from "bun:test";
import { covered } from "./record-census.ts";

const OBJECT = ["steps", 0] as const;

test("a refusal at the object or above covers every mutation, and the planted key's path covers the extra key alone", () => {
  expect(covered(["steps[0]"], OBJECT, undefined)).toBe(true);
  expect(covered(["steps[0]"], OBJECT, "extra")).toBe(true);
  expect(covered(["steps"], OBJECT, undefined)).toBe(true);
  expect(covered(["steps[0].extra"], OBJECT, "extra")).toBe(true);
  expect(covered(["steps[0].extra"], OBJECT, undefined)).toBe(false);
  expect(covered(["steps[0].other"], OBJECT, "extra")).toBe(false);
  expect(covered(["steps[0].extra.deeper"], OBJECT, "extra")).toBe(false);
  expect(covered(["steps[1]"], OBJECT, "extra")).toBe(false);
});
