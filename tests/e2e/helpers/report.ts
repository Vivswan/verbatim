// What one harness's run publishes: a verdict per check and the seconds each step took, as markdown for the job
// summary (GITHUB_STEP_SUMMARY where GitHub names it, stdout otherwise), the measurement line of each profile built
// on stdout and each failed verdict with its detail on stderr for the job's log, which is all a reader away from
// GitHub's UI has (the API serves the log, never the summary), and the version the harness was green at as a step
// output (GITHUB_OUTPUT where named), which the nightly's pin bump reads. The profile check's verdict logs its line
// as it is made.
import { appendFileSync } from "node:fs";
import { fenced } from "../../../scripts/markdown.ts";
import type { Drift } from "../../../src/profile/build/check.ts";
import {
  type Profile,
  printKeyModel,
  printProfileKey,
} from "../../../src/profile/store/records.ts";
import { failed, kinds, type Verdict, verdict } from "../../helpers/repo/verdict.ts";

// The timing table's rows, in its order, every one shown even at 0 runs.
const STEPS = [
  "profile build",
  "profile check",
  "to",
  "from",
  "request",
  "request --live",
  "request --check",
  "cross",
] as const;

// The lead of the profile check's label.
const CHECK = "profile check ";

/**
 * One step of a harness's run; `request` alone is the derived request, `cross` the cross member's own: each of its
 * CLI calls, and each source's probe run, a run of the step too.
 */
export type Step = (typeof STEPS)[number];

/** One measured run of a step: the step and its wall-clock seconds. */
export interface Timing {
  readonly step: Step;
  readonly seconds: number;
}

/** What `profile check` came to: the drift between the stored profile and one rebuilt, or why none was rebuilt. */
export type Checked =
  | { readonly drift: Drift; readonly failure?: never }
  | { readonly drift?: never; readonly failure: string };

/** What the check came to in the label's words, and what the summary shows under it. */
interface CheckOutcome {
  readonly text: string;
  readonly detail?: string;
}

/** One harness's summary: the markdown for the job summary, and for the log the measurement line of each profile built and each failed verdict with its detail. */
export interface Summary {
  readonly markdown: string;
  readonly measurements: readonly string[];
  readonly failures: readonly string[];
}

function checkOutcome(checked: Checked): CheckOutcome {
  if (checked.failure !== undefined) return { text: "the rebuild failed", detail: checked.failure };

  const paths = checked.drift.entries.map((entry) => entry.path);
  if (paths.length === 0) return { text: "no drift" };

  return { text: `drift at ${paths.join(", ")}`, detail: checked.drift.report };
}

/**
 * The profile check's verdict, its label the one line: no drift, the paths that drifted (the diff as the detail),
 * or a rebuild that failed (why, as the detail). The line goes to the log as the verdict is made, since the summary
 * alone sits in GitHub's UI and a run that hangs later never publishes it.
 */
export function profileCheckVerdict(ref: string, checked: Checked): Verdict {
  const outcome = checkOutcome(checked);
  const label = `${CHECK}${ref}: ${outcome.text}`;
  process.stderr.write(`${label}\n`);

  return verdict(label, outcome.detail);
}

/** The verdict on a listed string's profile (a model string the pin lists beyond the probe name, which must build exact under each route): exact, its open kinds named otherwise. */
export function listedProfileVerdict(profile: Profile): Verdict {
  const model = printKeyModel(profile);
  const open = kinds(profile.gaps.open);

  return verdict(
    `the profile under ${model} is exact`,
    profile.derived_exact ? undefined : `the profile under ${model} is inexact: open kinds ${open}`,
  );
}

// What one build measured, one line: the profile's key, its fence and os, and whether derived is exact.
function measurementLine(profile: Profile): string {
  return `- profile: ${printProfileKey(profile)}; fence: ${profile.fence}; os: ${profile.os}; derived_exact: ${profile.derived_exact}`;
}

// A profile's headline: its measurement line, then its gap lists by kind.
function headlineOf(profile: Profile): string[] {
  return [
    measurementLine(profile),
    `- slots: ${kinds(profile.gaps.slots)}; unstable spans: ${profile.gaps.unstable.length}; open: ${kinds(profile.gaps.open)}; unverified: ${kinds(profile.gaps.unverified)}; settled: ${kinds(profile.gaps.settled)}`,
  ];
}

// A failed verdict as the log shows it: its label, then its detail where it has one.
function failureBlock(entry: Verdict): string {
  const detail = entry.detail === undefined || entry.detail === "" ? "" : `\n${entry.detail}`;

  return `FAILED: ${entry.label}${detail}\n`;
}

/** The failed verdicts among `verdicts` as the log shows them, one block each, for a summary rendered elsewhere. */
export function failuresOf(verdicts: readonly Verdict[]): string[] {
  return failed(verdicts).map(failureBlock);
}

function detailBlock(entry: Verdict): string[] {
  if (entry.detail === undefined || entry.detail === "") return [];

  return [
    `\n<details><summary>${entry.label}</summary>\n\n${fenced(entry.detail)}\n\n</details>\n`,
  ];
}

// A step that did not run shows no slowest: a 0.0 there would read as a measured value.
function timingRow(step: Step, timings: readonly Timing[]): string {
  const seconds = timings.filter((entry) => entry.step === step).map((entry) => entry.seconds);
  const total = seconds.reduce((sum, value) => sum + value, 0);
  const slowest = seconds.length === 0 ? "-" : Math.max(...seconds).toFixed(1);

  return `| ${step} | ${seconds.length} | ${total.toFixed(1)} | ${slowest} |`;
}

function timingTable(timings: readonly Timing[]): string[] {
  return [
    "| step | runs | total (s) | slowest (s) |",
    "| --- | ---: | ---: | ---: |",
    ...STEPS.map((step) => timingRow(step, timings)),
  ];
}

/**
 * One harness's summary under its title: a headline per profile a build produced, in the builds' order, one line
 * per verdict, the seconds each step took, then each detail under a fold; and, on their own, the measurement lines
 * and the failed verdicts with their details.
 */
export function renderSummary(
  title: string,
  profiles: readonly Profile[],
  verdicts: readonly Verdict[],
  timings: readonly Timing[],
): Summary {
  const headline = profiles.length === 0 ? [] : [...profiles.flatMap(headlineOf), ""];
  const lines = [
    `## ${title}`,
    "",
    ...headline,
    ...verdicts.map((entry) => `- ${entry.ok ? "ok" : "FAILED"}: ${entry.label}`),
    "",
    ...timingTable(timings),
    ...verdicts.flatMap(detailBlock),
  ];

  return {
    markdown: `${lines.join("\n")}\n`,
    measurements: profiles.map(measurementLine),
    failures: failuresOf(verdicts),
  };
}

/**
 * Append the markdown to the job summary where GitHub names one, the measurement lines going to stdout and the
 * failures to stderr as well, so the job's log carries what each build measured and why each failed check failed;
 * print the markdown whole otherwise.
 */
export function publishSummary(summary: Summary): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file === undefined || file === "") {
    process.stdout.write(summary.markdown);
    return;
  }

  appendFileSync(file, summary.markdown);
  for (const line of summary.measurements) process.stdout.write(`${line}\n`);
  for (const block of summary.failures) process.stderr.write(block);
}

/** Record a step output, `name=value`, where GitHub names the output file; nothing otherwise. */
export function publishOutput(name: string, value: string): void {
  const file = process.env.GITHUB_OUTPUT;
  if (file === undefined || file === "") return;

  appendFileSync(file, `${name}=${value}\n`);
}
