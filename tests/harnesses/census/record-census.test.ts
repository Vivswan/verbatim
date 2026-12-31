// The census's coverage predicate, pinned where the four censuses only exercise it: a refusal at the object or
// above covers any mutation; the planted key's own path covers the mutation that planted it alone, since the two
// that replace the object leave no such key, so a refusal there is an unrelated descendant that covers nothing. A
// namespace entry, a quoted key under an extensions map, is covered the same way once its path is read as keys.
import { expect, test } from "bun:test";
import { fieldKeys } from "../../../src/harnesses/contract/walk/paths.ts";
import { covered } from "./record-census.ts";

const OBJECT = ["steps", 0] as const;
const ENTRY = 'steps[0].extensions["com.github.vivswan.verbatim"]';

test("a refusal at the object or above covers every mutation, and the planted key's path covers the extra key alone", () => {
  expect(covered(["steps[0]"], OBJECT, undefined)).toBe(true);
  expect(covered(["steps[0]"], OBJECT, "extra")).toBe(true);
  expect(covered(["steps"], OBJECT, undefined)).toBe(true);
  expect(covered(["steps[0].extra"], OBJECT, "extra")).toBe(true);
  expect(covered(["steps[0].extra"], OBJECT, undefined)).toBe(false);
  expect(covered(["steps[0].other"], OBJECT, "extra")).toBe(false);
  expect(covered(["steps[0].extra.deeper"], OBJECT, "extra")).toBe(false);
  expect(covered(["steps[1]"], OBJECT, "extra")).toBe(false);

  const entry = fieldKeys(ENTRY);
  expect(covered([ENTRY], entry, undefined)).toBe(true);
  expect(covered(["steps[0].extensions"], entry, "extra")).toBe(true);
  expect(covered(["steps[0]"], entry, undefined)).toBe(true);
  expect(covered([`${ENTRY}.extra`], entry, "extra")).toBe(true);
  expect(covered([`${ENTRY}.extra`], entry, undefined)).toBe(false);
  expect(covered([`${ENTRY}.record`], entry, "extra")).toBe(false);
});
