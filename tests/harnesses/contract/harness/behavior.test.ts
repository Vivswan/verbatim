// What a behavior answers at each version of a hand-authored two-rule line, pinned where semver's reading of a range
// is the fact the readers lean on: `<0.179.0` leaves 0.179.0 to the next rule, a prerelease is read as the release
// it leads into (0.179.0-rc.1 holds the newer rule, 0.172.0-beta.2 the floor's), and a version above the current
// line is read as the current line's, which the newer rule's upper bound at the current makes observable: the
// store is newer than the verified version, and `from`'s notice names both. Below the floor and an unreadable
// version refuse by behavior name with the line, which is what a reader passes on; a gap, an overlap, and the
// registry a line keeps are the registry census's controls. A line or a declaration out of grammar refuses at
// construction, so a behavior file fails at load and never at a read.
import { expect, setDefaultTimeout, test } from "bun:test";
import {
  behavior,
  type Line,
  lineOf,
  type Rules,
} from "../../../../src/harnesses/contract/harness/behavior.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";

setDefaultTimeout(STORE_CAP);

const LINE = lineOf("0.172.0", "0.180.0");
const TWO_ROWS = "two rows for one call";
const ONE_ROW = "one row holds the call and its result";
const RESULT_ROW = behavior(LINE, "result-row", [
  { name: "two-rows", range: ">=0.172.0 <0.179.0", rule: TWO_ROWS },
  { name: "one-row", range: ">=0.179.0 <=0.180.0", rule: ONE_ROW },
]);
const READS = "this plug-in reads 0.172.0 through 0.180.0";

test.each([
  ["the floor", "0.172.0", TWO_ROWS],
  ["a prerelease of the floor, read as the floor", "0.172.0-beta.2", TWO_ROWS],
  ["just under the boundary", "0.178.9", TWO_ROWS],
  ["a prerelease of the boundary, read as the release it leads into", "0.179.0-rc.1", ONE_ROW],
  ["the boundary itself", "0.179.0", ONE_ROW],
  ["the current line", "0.180.0", ONE_ROW],
  ["above the current line, read as the current line's", "0.181.2", ONE_ROW],
])("for resolves %s (%s) to the one rule holding there", (_name, version, rule) => {
  expect(RESULT_ROW.for(version)).toBe(rule);
});

test.each([
  [
    "below the floor",
    "0.171.9",
    `result-row: written by 0.171.9, below the floor 0.172.0; ${READS}`,
  ],
  ["not a version", "0.9", `result-row: written by "0.9", which is not a semver version; ${READS}`],
])("for refuses %s by behavior name with the line", (_name, version, message) => {
  expect(() => RESULT_ROW.for(version)).toThrow(message);
});

const REFUSED: readonly (readonly [name: string, rules: Rules<number>, message: string])[] = [
  [
    "a range semver does not read",
    [{ name: "odd", range: "newer than 0.179", rule: 1 }],
    'behavior planted, rule odd: "newer than 0.179" is not a semver range',
  ],
  [
    "two rules under one name",
    [
      { name: "same", range: "<0.179.0", rule: 1 },
      { name: "same", range: ">=0.179.0", rule: 2 },
    ],
    "behavior planted declares the rule same twice",
  ],
];

test.each(REFUSED)(
  "declaring %s refuses at construction, naming the behavior",
  (_name, rules, message) => {
    expect(() => behavior(LINE, "planted", rules)).toThrow(message);
  },
);

// The type refuses an impostor line (the brand is `lineOf`'s alone), so the one planted here is cast through
// unknown, as an untyped caller would hand one over.
test("a behavior is refused on a line lineOf did not make, and a second behavior of one name on a line", () => {
  const plain = { floor: "0.172.0", current: "0.180.0", behaviors: [] } as unknown as Line;

  expect(() => behavior(plain, "planted", [{ name: "any", range: "*", rule: 1 }])).toThrow(
    "behavior planted: the line is not one lineOf made",
  );
  expect(() => behavior(LINE, "result-row", [{ name: "any", range: "*", rule: 1 }])).toThrow(
    "behavior result-row is declared twice on the line",
  );
});

test.each([
  [
    "a floor above the current",
    "0.181.0",
    "0.180.0",
    "the floor 0.181.0 is above the current line 0.180.0",
  ],
  [
    "a current that is not a version",
    "0.172.0",
    "latest",
    'the line\'s current "latest" is not a semver version',
  ],
  [
    "a floor that is not a version",
    "0.172",
    "0.180.0",
    'the line\'s floor "0.172" is not a semver version',
  ],
  // withinLine and `for` read every version as its release, so a line whose current were 0.180.0-rc.1 would read
  // 0.180.0 as above itself and refuse its own current.
  [
    "a prerelease current",
    "0.172.0",
    "0.180.0-rc.1",
    "the line's current 0.180.0-rc.1 is a prerelease; a line's floor and current are releases",
  ],
  [
    "a prerelease floor",
    "0.172.0-beta.2",
    "0.180.0",
    "the line's floor 0.172.0-beta.2 is a prerelease; a line's floor and current are releases",
  ],
])("lineOf refuses %s", (_name, floor, current, message) => {
  expect(() => lineOf(floor, current)).toThrow(message);
});
