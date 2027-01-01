// The census's coverage predicate, pinned where the four censuses only exercise it. A refusal at the object or above
// covers any mutation.
//
// The planted key's own path covers the mutation that planted it alone: the two that replace the object leave no
// such key. A refusal there is an unrelated descendant that covers nothing. A namespace entry, a quoted key under
// an extensions map, is covered the same way once its path is read as keys.
//
// The object walk's entries, pinned where the censuses only consume them. A mutation's label and its coverage read an
// index as the number fieldKeys gives, and the controls follow the walk's pre-order. neotraverse's page promises no
// order, and a findPaths tooltip there shows a string index where its filterPaths example shows a number.
import { expect, setDefaultTimeout, test } from "bun:test";
import { fieldKeys } from "../../../src/harnesses/contract/walk/paths.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { covered, objectEntries } from "./record-census.ts";

setDefaultTimeout(STORE_CAP);

const OBJECT = ["steps", 0] as const;
const ENTRY = 'steps[0].extensions["com.github.vivswan.verbatim"]';

test("objectEntries lists every object in pre-order with its keys, the root first, an array index a number and a numeric-looking key a string", () => {
  const value = { list: [{ c: 2 }, 3, [{ d: 4 }]], a: { b: 1 }, "7": { e: 5 } };
  const entries = objectEntries(value);

  expect(entries[0]?.object).toBe(value);
  expect(entries).toEqual([
    { keys: [], object: value },
    { keys: ["7"], object: { e: 5 } },
    { keys: ["list", 0], object: { c: 2 } },
    { keys: ["list", 2, 0], object: { d: 4 } },
    { keys: ["a"], object: { b: 1 } },
  ]);
});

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
