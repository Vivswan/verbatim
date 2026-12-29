// GAPS.md's structure, which nothing else reads whole; each fault below is held at zero over the real page, with a
// planted page as the control:
// - a row outside a `##` section or a `###` list, which rowsUnder drops, or under a list name not among the five,
//   which the kind check never visits (32 rows once sat in two section intros)
// - a kind a list holds twice, which rowKindsUnder folds into one, the reader the kind check and the harness tests use
// - a `##` heading the registry does not name, read by no test, or one heading two sections, which rowsUnder merges
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HARNESSES } from "../../../src/harnesses/contract/registry.ts";
import { ownNameOf, repeatedKinds, sectionsOf, strayRows } from "./gaps_rows.ts";

const GAPS = readFileSync(resolve(import.meta.dir, "../../../GAPS.md"), "utf8");

// The planted page: one of each fault above, each row saying which.
const PLANTED = [
  "# Gaps",
  "",
  "- `above` a row before any section",
  "",
  "## alpha",
  "",
  "Measured by the build:",
  "",
  "- `intro` a row in the section's intro, in no list",
  "  - a bullet it lends to no list",
  "",
  "### unverified",
  "",
  "- `compaction` the build measures one compaction",
  "- `listings` the tool listing is cloned",
  "- `compaction` the suites have no compact step",
  "",
  "#### Aside",
  "",
  "- `aside` a row under a heading below the list level",
  "",
  "### setled",
  "",
  "- `typo` a row under a list name not among the five",
  "",
  "### settled",
  "",
  "- `compaction` the compact route works, the kind's row in another list",
  "",
  "## alpha",
  "",
  "### open",
  "",
  "- `again` a row in a second section under the first's name",
  "",
  "# Appendix",
  "",
  "### open",
  "",
  "- `appendix` a row in a list under no section",
  "",
].join("\n");

test("every row of GAPS.md sits in a `##` section and one of the five `###` lists, where rowsUnder and the kind check read it; the planted page names the five places a row escapes", () => {
  expect(strayRows(GAPS)).toEqual([]);
  expect(strayRows(PLANTED)).toEqual([
    { harness: undefined, list: undefined, kind: "above" },
    { harness: "alpha", list: undefined, kind: "intro" },
    { harness: "alpha", list: undefined, kind: "aside" },
    { harness: "alpha", list: "setled", kind: "typo" },
    { harness: undefined, list: "open", kind: "appendix" },
  ]);
});

test("no list of GAPS.md holds a kind twice, which rowKindsUnder would fold into one; the planted repeat is named once, and the kind's row in another list is no repeat", () => {
  expect(repeatedKinds(GAPS)).toEqual([]);
  expect(repeatedKinds(PLANTED)).toEqual([
    { harness: "alpha", list: "unverified", kind: "compaction" },
  ]);
});

test("the `##` headings of GAPS.md are the registry's harnesses, once each and nothing else, since a section the registry does not name is read by no test and two sections under one name merge into one; the planted page's name heads two", () => {
  expect(sectionsOf(GAPS).toSorted()).toEqual(HARNESSES.map((plugin) => plugin.name).toSorted());
  expect(sectionsOf(PLANTED)).toEqual(["alpha", "alpha"]);
});

// The one spelling of a field across the page's readers: the field census hands a classification key, the read-back
// walk a document path's keys, and both must match the own bullets as the page writes them (an environment's field
// under `trajectory.environments`, never a singular), or the walk flags as a defect what the census passes as own.
test.each([
  ["action.output.text", "step.action.part.text", "a classification key, its root expanded"],
  ["steps.actions.output.text", "step.action.part.text", "a document path's keys, the same name"],
  [
    "trajectory.environments.cwd",
    "trajectory.environments.cwd",
    "an environment's field, the list by its key",
  ],
  ["step.content", "step.content", "a list named whole keeps its key"],
])("ownNameOf(%s) is %s: %s", (key, name) => {
  expect(ownNameOf(key)).toBe(name);
});
