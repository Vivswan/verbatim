// The timing table a reader of the job summary gets: each row aggregates the runs of its step alone, every step has
// a row even with no run, and a step that did not run shows no slowest, since a 0.0 there would read as measured.
//
// What the job's log gets, which nothing else enforces: the measurement line, the one place outside GitHub's UI the
// measurement can be read from, and nothing else of a summary while GitHub names a file.
import { expect, spyOn, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exampleProfile } from "../../helpers/profiles.ts";
import { withVariable } from "../../shared/registry.ts";
import { publishSummary, renderSummary } from "./report.ts";

test("the summary's timing table aggregates each step's own runs and shows no slowest for a step that did not run", () => {
  const summary = renderSummary(
    "example@1.0.0",
    undefined,
    [{ label: "prefetch example@1.0.0 builds the profile inside a fence", ok: true }],
    [
      { step: "prefetch", seconds: 30.94 },
      { step: "to", seconds: 1.04 },
      { step: "to", seconds: 2.5 },
      { step: "cross", seconds: 4.2 },
    ],
  );

  expect(summary.split("\n").filter((line) => line.startsWith("| "))).toEqual([
    "| step | runs | total (s) | slowest (s) |",
    "| --- | ---: | ---: | ---: |",
    "| prefetch | 1 | 30.9 | 30.9 |",
    "| to | 2 | 3.5 | 2.5 |",
    "| from | 0 | 0.0 | - |",
    "| request | 0 | 0.0 | - |",
    "| request --live | 0 | 0.0 | - |",
    "| request --check | 0 | 0.0 | - |",
    "| cross | 1 | 4.2 | 4.2 |",
  ]);
});

test("the summary goes whole to the file GitHub names and its measurement line alone to stdout, a diff line in a detail never passing for it, a summary with no profile sending nothing; with no file the whole summary is printed", async () => {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-report-"));
  using write = spyOn(process.stdout, "write").mockReturnValue(true);
  const file = join(scratch.path, "summary.md");
  const summary = renderSummary(
    "example@1.0.0",
    exampleProfile(),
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
    undefined,
    [
      {
        label: "prefetch example@1.0.0 builds the profile",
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

  expect(readFileSync(file, "utf8")).toBe(`${summary}${unbuilt}`);
  expect(write.mock.calls.map(([chunk]) => String(chunk))).toEqual([
    "- profile: example@1.0.0; fence: none; os: linux; derived_exact: true\n",
    summary,
  ]);
});
