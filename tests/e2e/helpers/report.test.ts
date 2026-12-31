// The timing table a reader of the job summary gets: each row aggregates the runs of its step alone, every step has
// a row even with no run, and a step that did not run shows no slowest, since a 0.0 there would read as measured.
//
// What the job's log gets, which nothing else enforces: the measurement line of each profile built, the one place
// outside GitHub's UI the measurement can be read from, and nothing else of a summary while GitHub names a file; and
// the profile check's line, written as its verdict is made.
//
// The profile check's three verdicts, on constructed drift values: no entries is no drift, an entry is drift named
// at its path with the report as the detail, and a rebuild that failed names why.
import { expect, spyOn, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Drift } from "../../../src/profile/build/check.ts";
import { withVariable } from "../../helpers/host/env.ts";
import { exampleProfile } from "../../helpers/profile/example.ts";
import { profileCheckVerdict, publishSummary, renderSummary } from "./report.ts";

const REF = "example@1.0.0";
// A drift of the prompt's text alone: the entry at its path, and an example report the verdict forwards as the detail.
const PLANTED: Drift = {
  entries: [
    {
      keys: ["prompt", "text"],
      path: "prompt.text",
      before: "You are example. Be brief.",
      after: "You are example.",
    },
  ],
  report: "the stored and the rebuilt prompt text, as the check renders them",
};

test("the summary's timing table aggregates each step's own runs and shows no slowest for a step that did not run", () => {
  const summary = renderSummary(
    "example@1.0.0",
    [],
    [{ label: "profile build example@1.0.0 builds the profile inside a fence", ok: true }],
    [
      { step: "profile build", seconds: 30.94 },
      { step: "to", seconds: 1.04 },
      { step: "to", seconds: 2.5 },
      { step: "cross", seconds: 4.2 },
    ],
  );

  expect(summary.markdown.split("\n").filter((line) => line.startsWith("| "))).toEqual([
    "| step | runs | total (s) | slowest (s) |",
    "| --- | ---: | ---: | ---: |",
    "| profile build | 1 | 30.9 | 30.9 |",
    "| profile check | 0 | 0.0 | - |",
    "| to | 2 | 3.5 | 2.5 |",
    "| from | 0 | 0.0 | - |",
    "| request | 0 | 0.0 | - |",
    "| request --live | 0 | 0.0 | - |",
    "| request --check | 0 | 0.0 | - |",
    "| cross | 1 | 4.2 | 4.2 |",
  ]);
});

test("the summary goes whole to the file GitHub names and its measurement lines alone to stdout, one per profile, no profile sending nothing; with no file the whole summary is printed", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-report-"));
  using write = spyOn(process.stdout, "write").mockReturnValue(true);
  const file = join(scratch.path, "summary.md");
  const summary = renderSummary(
    "example@1.0.0",
    [exampleProfile(), exampleProfile({ model: "claude-opus-5" }, ["messages"])],
    [
      {
        label: "request --check fresh --turn",
        ok: false,
        detail: "- profile: default\n+ profile: live",
      },
    ],
    [],
  );

  const unbuilt = renderSummary(
    "example@1.0.0",
    [],
    [
      {
        label: "profile build example@1.0.0 builds the profile",
        ok: false,
        detail: "- profile: default",
      },
    ],
    [],
  );

  await withVariable("GITHUB_STEP_SUMMARY", file, async () => {
    publishSummary(summary);
    publishSummary(unbuilt);
  });
  await withVariable("GITHUB_STEP_SUMMARY", undefined, async () => publishSummary(summary));

  expect(readFileSync(file, "utf8")).toBe(`${summary.markdown}${unbuilt.markdown}`);
  // The headline block is the paragraph under the title; a diff line in a detail further down spells the lead too.
  const headline = summary.markdown.split("\n\n")[1] ?? "";
  expect(headline.split("\n").filter((line) => line.startsWith("- profile: "))).toEqual([
    ...summary.measurements,
  ]);
  expect(unbuilt.markdown.split("\n\n")[1]).not.toContain("- profile: ");
  expect(write.mock.calls.map(([chunk]) => String(chunk))).toEqual([
    "- profile: example@1.0.0 --model probe-model; fence: none; os: linux; derived_exact: true\n",
    "- profile: example@1.0.0 --model claude-opus-5; fence: none; os: linux; derived_exact: false\n",
    summary.markdown,
  ]);
});

test("the profile check's verdict: no entries passes, an entry fails naming its path with the report as the detail, a failed rebuild fails with its cause; each label goes to stderr as its verdict is made", () => {
  using write = spyOn(process.stderr, "write").mockReturnValue(true);

  const clean = profileCheckVerdict(REF, { drift: { entries: [], report: "" } });
  const drifted = profileCheckVerdict(REF, { drift: PLANTED });
  const failed = profileCheckVerdict(REF, { failure: "the harness's turn exited 1" });

  for (const verdict of [clean, drifted, failed]) {
    expect(verdict.label).toStartWith(`profile check ${REF}`);
  }
  expect(clean).toMatchObject({ ok: true });
  expect(clean.detail).toBeUndefined();
  expect(drifted.label).toContain("prompt.text");
  expect(drifted).toMatchObject({ ok: false, detail: PLANTED.report });
  expect(failed).toMatchObject({ ok: false, detail: "the harness's turn exited 1" });
  expect(write.mock.calls.map(([chunk]) => String(chunk))).toEqual(
    [clean, drifted, failed].map((verdict) => `${verdict.label}\n`),
  );
});
