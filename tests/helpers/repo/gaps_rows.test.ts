// GAPS.md's structure, which nothing else reads whole; each fault below is held at zero over the real page, with a
// planted page as the control:
// - a row outside a `##` section or a `###` list, which rowsUnder drops, or under a list name not among the five,
//   which the kind check never visits (32 rows once sat in two section intros)
// - a kind a list holds twice, which rowKindsUnder folds into one, the reader the kind check and the harness tests use
// - a `##` heading the registry does not name, read by no test, or one heading two sections, which rowsUnder merges
// The `gated-models` row's reading, which the registry census holds to the pins: the row's own code spans past its
// kind are the strings, a bullet's spans and a span spelled as text count for nothing, and a section without the
// row, or with two, or a page without the section, fails by name.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HARNESSES } from "../../../src/harnesses/contract/registry.ts";
import {
  gatedModels,
  modelLabelsOf,
  ownNameOf,
  repeatedKinds,
  sectionsOf,
  strayRows,
} from "./gaps_rows.ts";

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

const GATED = [
  "# Gaps",
  "",
  "## alpha",
  "",
  "### settled",
  "",
  "- `gated-models` `a-1` and `a-2`, as the models column of README's harness table lists them",
  "  - a bullet naming `a-3` counts for nothing",
  "- `billing` a row after it",
  "",
  "## beta",
  "",
  "### settled",
  "",
  "- `gated-models` none beyond the probe name; a \\`span\\` spelled as text counts for nothing",
  "",
  "## gamma",
  "",
  "### settled",
  "",
  "- `gated-models` `g-1`",
  "- `gated-models` `g-2`",
  "",
  "## delta",
  "",
  "### settled",
  "",
  "- `billing` no gated-models row here",
  "",
].join("\n");

const LABELS = [
  "# Gaps",
  "",
  "## alpha",
  "",
  "### settled",
  "",
  "- `model-labels` the ids the harness shows under a catalog label",
  "  - `a-1` stores `Label One (High)` (placeholder `M1`)",
  "  - `a-2` and `a-3` store `Label Two` (`M2`, both)",
  "  - a label handed back, `Label One (High)`, opens with prose and names no pair",
  "",
  "## beta",
  "",
  "### settled",
  "",
  "- `model-labels` a bullet naming no label",
  "  - `b-1` stores nothing spelled with a space",
  "",
  "## gamma",
  "",
  "### settled",
  "",
  "- `model-labels` a bullet opening with its label",
  "  - `Label Three (Low)` is stored for `c-1`",
  "",
].join("\n");

test("the model-labels row reads each bullet opening with a code span as its ids then its label, in page order, a prose bullet counting for nothing; a bullet naming no label, or none before it, and a missing section refuse by name", () => {
  expect(modelLabelsOf(LABELS, "alpha")).toEqual([
    { id: "a-1", label: "Label One (High)" },
    { id: "a-2", label: "Label Two" },
    { id: "a-3", label: "Label Two" },
  ]);
  expect(() => modelLabelsOf(LABELS, "beta")).toThrow(
    "the beta model-labels bullet opening with `b-1` names no label",
  );
  expect(() => modelLabelsOf(LABELS, "gamma")).toThrow(
    "the gamma model-labels bullet opening with `Label Three (Low)` names no id before its label",
  );
  expect(() => modelLabelsOf(LABELS, "delta")).toThrow("GAPS.md has no ## delta section");
});

test("the gated-models row reads as its own code spans past the kind, none where it names none; a bullet's spans and a span spelled as text count for nothing; a section without the row, with two, or absent fails by name", () => {
  expect(gatedModels(GATED, "alpha")).toEqual({ models: ["a-1", "a-2"] });
  expect(gatedModels(GATED, "beta")).toEqual({ models: [] });
  expect(gatedModels(GATED, "gamma")).toEqual({
    failure: "GAPS.md gamma has 2 - `gated-models` rows under ### settled, not one",
  });
  expect(gatedModels(GATED, "delta")).toEqual({
    failure: "GAPS.md delta has 0 - `gated-models` rows under ### settled, not one",
  });
  expect(gatedModels(GATED, "epsilon")).toEqual({ failure: "GAPS.md has no ## epsilon section" });
});
