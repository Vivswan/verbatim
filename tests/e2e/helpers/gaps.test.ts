// GAPS.md's row grammar as the tier reads it, which nothing else enforces: a kind counts only under its harness's `##`
// heading and in its `###` list, at the top level of its list; a heading of several words or above the harness level
// closes the section before it, a heading below the list level ends the list, a fenced or quoted example and a nested
// bullet are no rows, and a settled row documents no open or unverified kind.
import { expect, test } from "bun:test";
import { profileOf } from "../../../src/profile/store/records.ts";
import { rowKindsUnder } from "../../helpers/gaps_rows.ts";
import { EXAMPLE_FIELDS } from "../../helpers/profiles.ts";
import { gapKindVerdicts } from "./gaps.ts";

const PAGE = [
  "# Gaps",
  "",
  "Every row below starts with its kind in backticks, as in `- \\`kind\\` what the probe saw`.",
  "",
  "## alpha",
  "",
  "### slots",
  "",
  "- `cwd` the working directory the session claims",
  "- `model` the model id",
  "",
  "### unverified",
  "",
  "- `probe` the probe suite has not run",
  "  - `nested` a bullet under a row, never a row of its own",
  "",
  "```text",
  "- `fenced` an example inside a fence, never a row",
  "```",
  "",
  "> - `quoted` an example inside a quote, never a row",
  "",
  "#### Aside",
  "",
  "- `aside` a row under a heading below the list level, in no list",
  "",
  "### settled",
  "",
  "- `compaction` the compact route works",
  "",
  "## Other notes",
  "",
  "### open",
  "",
  "- `stray` a row in a list under a heading of two words",
  "",
  "## beta",
  "",
  "### open",
  "",
  "- `system` derived differs from live",
  "",
  "# Appendix",
  "",
  "### open",
  "",
  "- `appendix` a row after a heading above the harness level, in no section",
  "",
].join("\n");

const ALPHA = profileOf(
  { ...EXAMPLE_FIELDS, harness: { name: "alpha", version: "1" } },
  {
    slots: [{ kind: "cwd", note: "the workspace path" }],
    unstable: [],
    open: [{ kind: "model", note: "derived differs from live at model" }],
    unverified: [{ kind: "compaction", note: "the compact step produced no model call" }],
  },
);

test("rows are read per harness and per list; a fence, a quote, a nested bullet, a heading below the list or above the harness, a two-word heading, and a missing section count for nothing", () => {
  expect(rowKindsUnder(PAGE, "alpha")).toEqual(
    new Map([
      ["slots", new Set(["cwd", "model"])],
      ["unverified", new Set(["probe"])],
      ["settled", new Set(["compaction"])],
    ]),
  );
  expect(rowKindsUnder(PAGE, "beta")).toEqual(new Map([["open", new Set(["system"])]]));
  expect(rowKindsUnder(PAGE, "gamma")).toBeUndefined();
});

test("a kind passes only with a row in its own list: a slots row covers no open kind, a settled row no unverified one, and a missing section fails outright", () => {
  const verdicts = gapKindVerdicts(ALPHA, PAGE).map((entry) => [entry.label, entry.ok]);
  const missing = gapKindVerdicts({ ...ALPHA, harness: { name: "gamma", version: "1" } }, PAGE).map(
    (entry) => [entry.label, entry.ok],
  );

  expect(verdicts).toEqual([
    ["GAPS.md alpha slots: a row for `cwd`", true],
    ["GAPS.md alpha open: a row for `model`", false],
    ["GAPS.md alpha unverified: a row for `compaction`", false],
  ]);
  expect(missing).toEqual([["GAPS.md has a ## gamma section", false]]);
});
