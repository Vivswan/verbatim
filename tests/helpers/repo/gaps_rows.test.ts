// The gaps pages' structure, which nothing else reads whole; each fault below is held at zero over every real page,
// with a planted page as the control:
// - a row outside a `##` section or a `###` list, which rowsUnder drops, or under a list name not among the five,
//   which the kind check never visits (32 rows once sat in two section intros)
// - a kind a list holds twice, which rowKindsUnder folds into one, the reader the kind check and the harness tests use
// - a page the registry does not name, read by no test, a page headed by another name, or one heading two sections,
//   which rowsUnder merges, and the index linking anything but each page once
// The `gated-models` row's reading, which the registry census holds to the pins: the row's own code spans past its
// kind are the strings, a bullet's spans and a span spelled as text count for nothing, and a section without the
// row, or with two, or a page without the section, fails by name.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { HARNESSES } from "../../../src/harnesses/contract/harness/registry.ts";
import {
  GAPS_FOLDER,
  gapsPagePath,
  gapsPagesUnder,
  gatedModels,
  modelLabelsOf,
  ownNameOf,
  repeatedKinds,
  rowsUnder,
  sectionsOf,
  strayRows,
} from "./gaps_rows.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../..");
const PAGES = gapsPagesUnder(REPO_ROOT);
const INDEX = readFileSync(resolve(REPO_ROOT, "GAPS.md"), "utf8");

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

// The targets of the index's links into the gaps folder, in page order.
function pageLinks(markdown: string): string[] {
  const targets: string[] = [];
  Bun.markdown.render(markdown, {
    link: (children, { href }) => {
      if (href.startsWith(`${GAPS_FOLDER}/`)) targets.push(href);

      return children;
    },
  });

  return targets;
}

test("every row of the index and the gaps pages sits in a `##` section and one of the five `###` lists, where rowsUnder and the kind check read it (the index holds none); the planted page names the five places a row escapes", () => {
  expect([INDEX, ...PAGES.values()].flatMap(strayRows)).toEqual([]);
  expect(strayRows(PLANTED)).toEqual([
    { harness: undefined, list: undefined, kind: "above" },
    { harness: "alpha", list: undefined, kind: "intro" },
    { harness: "alpha", list: undefined, kind: "aside" },
    { harness: "alpha", list: "setled", kind: "typo" },
    { harness: undefined, list: "open", kind: "appendix" },
  ]);
});

test("no list of a gaps page holds a kind twice, which rowKindsUnder would fold into one; the planted repeat is named once, and the kind's row in another list is no repeat", () => {
  expect([...PAGES.values()].flatMap(repeatedKinds)).toEqual([]);
  expect(repeatedKinds(PLANTED)).toEqual([
    { harness: "alpha", list: "unverified", kind: "compaction" },
  ]);
});

// A behavior's rules on the page: one row per rule, the kind repeated under two ranges, which is no repeat; a row
// opening with neither word, or with the word before prose, is a rule for every version; a word glued to its
// version, the words out of order, a version semver does not read, and a bare colon are the page's faults.
const RANGED = [
  "## alpha",
  "",
  "### settled",
  "",
  "- `result-row` since 0.172.0 until 0.179.0: two rows for one call, the second holding the result",
  "- `result-row` since 0.179.0: one row holds the call and its result",
  "- `window` until 0.176.0: the legacy window",
  "- `reasoning` since no line differs: null, absent, or an array",
  "- `window` until 0.176.0: the same rule twice",
  "",
].join("\n");

test("a row opening `since <version> until <version>:` after its kind carries the two as its range, each word optional, and a kind repeats under another range without being a repeat", () => {
  const rows = rowsUnder(RANGED, "alpha")?.get("settled") ?? [];

  expect(rows.map(({ kind, since, until }) => [kind, since, until])).toEqual([
    ["result-row", "0.172.0", "0.179.0"],
    ["result-row", "0.179.0", undefined],
    ["window", undefined, "0.176.0"],
    ["reasoning", undefined, undefined],
    ["window", undefined, "0.176.0"],
  ]);
  expect(repeatedKinds(RANGED)).toEqual([
    { harness: "alpha", list: "settled", kind: "window", until: "0.176.0" },
  ]);
  const faults: readonly (readonly [row: string, message: string])[] = [
    ["- `window` until 0.176:", 'the `window` row\'s until "0.176" is not a semver version'],
    [
      "- `window` since 0.172.0until 0.176.0:",
      'the `window` row\'s range "since 0.172.0until 0.176.0" is not `since <version>`, `until <version>`, or both in that order',
    ],
    ["- `window` until 0.176.0 since 0.172.0:", "the `window` row's range"],
    // A keyword glued to its version, or set off by more than one space, read as a row with neither bound,
    // silently unrestricted; it is the form's fault.
    [
      "- `window` since0.172.0: the legacy window",
      'the `window` row\'s range "since0.172.0" is not `since <version>`, `until <version>`, or both in that order',
    ],
    [
      "- `window` until0.176.0: the legacy window",
      'the `window` row\'s range "until0.176.0" is not',
    ],
    [
      "- `window` since  0.172.0: the legacy window",
      'the `window` row\'s range "since  0.172.0" is not',
    ],
    ["- `window` : the legacy window", "the `window` row opens with a bare colon"],
  ];
  for (const [row, message] of faults) {
    expect(() => rowsUnder(`## alpha\n\n### settled\n\n${row}`, "alpha"), row).toThrow(message);
  }
});

test("the pages under gaps/ are the registry's harnesses, one each, headed `##` by its name once, and the index links each once: an unnamed page is read by no test, two sections under one name merge; the planted page's name heads two", () => {
  const names = HARNESSES.map((plugin) => plugin.name).toSorted();

  expect([...PAGES.keys()]).toEqual(names);
  expect([...PAGES].map(([name, page]) => [name, sectionsOf(page)])).toEqual(
    names.map((name) => [name, [name]]),
  );
  expect(pageLinks(INDEX).toSorted()).toEqual(names.map(gapsPagePath).toSorted());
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
