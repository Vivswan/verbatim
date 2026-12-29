// The timing table a reader of the job summary gets: each row aggregates the runs of its step alone, every step has
// a row even with no run, and a step that did not run shows no slowest, since a 0.0 there would read as measured.
//
// What the job's log gets, which nothing else enforces: the measurement line of each profile built, the one place
// outside GitHub's UI the measurement can be read from, and nothing else of a summary while GitHub names a file; and
// the profile check's line, written as its verdict is made.
//
// The profile check's two readings, on the example, since no real harness builds here: a rebuild of a profile the
// example built is no drift, and a prompt planted into the stored profile is drift named at its path. The example
// is a script of the package that reaches nothing, so it builds with no fence, and the check follows the stored one.
import { expect, spyOn, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  prefetch,
  printHarnessRef,
  profileCheck,
  profileShow,
  resolveHarness,
} from "../../../src/api/index.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { profileDrift } from "../../../src/profile/build/check.ts";
import { withVariable } from "../../helpers/host/env.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { exampleProfile } from "../../helpers/profile/example.ts";
import { profileCheckVerdict, publishSummary, renderSummary } from "./report.ts";

test("the summary's timing table aggregates each step's own runs and shows no slowest for a step that did not run", () => {
  const summary = renderSummary(
    "example@1.0.0",
    [],
    [{ label: "prefetch example@1.0.0 builds the profile inside a fence", ok: true }],
    [
      { step: "prefetch", seconds: 30.94 },
      { step: "to", seconds: 1.04 },
      { step: "to", seconds: 2.5 },
      { step: "cross", seconds: 4.2 },
    ],
  );

  expect(summary.markdown.split("\n").filter((line) => line.startsWith("| "))).toEqual([
    "| step | runs | total (s) | slowest (s) |",
    "| --- | ---: | ---: | ---: |",
    "| prefetch | 1 | 30.9 | 30.9 |",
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

test(
  "on the example, a healthy rebuild is no drift, a prompt planted into the stored profile is drift at prompt.text with the diff as the detail, and a rebuild that failed names why; each line goes to stderr as its verdict is made",
  async () => {
    using write = spyOn(process.stderr, "write").mockReturnValue(true);
    await prefetch({ harness: { name: "example" }, isolate: "none" });
    const harness = await resolveHarness({ harness: { name: "example" } });
    const ref = printHarnessRef(harness);
    const stored = await profileShow({ harness });
    const rebuilt = await profileCheck({ harness, isolate: stored.fence });
    const planted = profileDrift(
      { ...stored, prompt: { ...stored.prompt, text: `${stored.prompt.text} Be brief.` } },
      stored,
      example,
    );

    expect(profileCheckVerdict(ref, { drift: rebuilt })).toEqual({
      label: `profile check ${ref}: no drift`,
      ok: true,
    });
    expect(profileCheckVerdict(ref, { drift: planted })).toEqual({
      label: `profile check ${ref}: drift at prompt.text`,
      ok: false,
      detail: planted.report,
    });
    expect(profileCheckVerdict(ref, { failure: "the harness's turn exited 1" })).toEqual({
      label: `profile check ${ref}: the rebuild failed`,
      ok: false,
      detail: "the harness's turn exited 1",
    });
    expect(write.mock.calls.map(([chunk]) => String(chunk))).toEqual([
      `profile check ${ref}: no drift\n`,
      `profile check ${ref}: drift at prompt.text\n`,
      `profile check ${ref}: the rebuild failed\n`,
    ]);
  },
  BUILD_CAP,
);
