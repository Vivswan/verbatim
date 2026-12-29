// What one harness's run publishes: a verdict per check and the seconds each step took, as markdown for the job
// summary (GITHUB_STEP_SUMMARY where GitHub names it, stdout otherwise), the measurement line on stdout for the
// job's log, and the version the harness was green at as a step output (GITHUB_OUTPUT where named), which the
// nightly's pin bump reads. The profile check's verdict logs its line as it is made.
import { appendFileSync } from "node:fs";
import { fenced } from "../../../scripts/markdown.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records.ts";
import type { Drift } from "../../../src/profile/build/check.ts";
import type { Gap, Profile } from "../../../src/profile/store/records.ts";

// The timing table's rows, in its order, every one shown even at 0 runs.
const STEPS = [
  "prefetch",
  "profile check",
  "to",
  "from",
  "request",
  "request --live",
  "request --check",
  "cross",
] as const;

// The lead of a summary's measurement line, and where the line sits in a rendered summary: under the title and its
// blank line, so a line inside a fenced detail never passes for it.
const MEASUREMENT = "- profile: ";
const MEASUREMENT_LINE = 2;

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

/** One check's outcome; `detail` is why it failed, or what a passing check still has to show (a remainder). */
export interface Verdict {
  readonly label: string;
  readonly ok: boolean;
  readonly detail?: string;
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

/** A verdict from a check: ok with no failure, failed with the failure as its detail. */
export function verdict(label: string, failure?: string): Verdict {
  return failure === undefined ? { label, ok: true } : { label, ok: false, detail: failure };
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

/** The verdicts that failed. */
export function failed(verdicts: readonly Verdict[]): Verdict[] {
  return verdicts.filter((entry) => !entry.ok);
}

/** The distinct kinds of `gaps`, in their order, as one line; `none` for an empty list. */
export function kinds(gaps: readonly Gap[]): string {
  const names = [...new Set(gaps.map((gap) => gap.kind))];

  return names.length === 0 ? "none" : names.join(", ");
}

// What the build measured, one line: the profile's reference, its fence and os, and whether derived is exact.
function measurementLine(profile: Profile): string {
  return `${MEASUREMENT}${printHarnessRef(profile.harness)}; fence: ${profile.fence}; os: ${profile.os}; derived_exact: ${profile.derived_exact}`;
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
 * One harness's summary under its title: the profile's headline when a build produced one, one line per verdict,
 * the seconds each step took, then each detail under a fold.
 */
export function renderSummary(
  title: string,
  profile: Profile | undefined,
  verdicts: readonly Verdict[],
  timings: readonly Timing[],
): string {
  const headline =
    profile === undefined
      ? []
      : [
          measurementLine(profile),
          `- slots: ${kinds(profile.gaps.slots)}; unstable spans: ${profile.gaps.unstable.length}; open: ${kinds(profile.gaps.open)}; unverified: ${kinds(profile.gaps.unverified)}; settled: ${kinds(profile.gaps.settled)}`,
          "",
        ];
  const lines = [
    `## ${title}`,
    "",
    ...headline,
    ...verdicts.map((entry) => `- ${entry.ok ? "ok" : "FAILED"}: ${entry.label}`),
    "",
    ...timingTable(timings),
    ...verdicts.flatMap(detailBlock),
  ];

  return `${lines.join("\n")}\n`;
}

/**
 * Append the markdown to the job summary where GitHub names one, its measurement line going to stdout as well, so
 * the job's log carries what the build measured; print it whole otherwise.
 */
export function publishSummary(markdown: string): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file === undefined || file === "") {
    process.stdout.write(markdown);
    return;
  }

  appendFileSync(file, markdown);
  const measurement = markdown.split("\n")[MEASUREMENT_LINE];
  if (measurement?.startsWith(MEASUREMENT)) process.stdout.write(`${measurement}\n`);
}

/** Record a step output, `name=value`, where GitHub names the output file; nothing otherwise. */
export function publishOutput(name: string, value: string): void {
  const file = process.env.GITHUB_OUTPUT;
  if (file === undefined || file === "") return;

  appendFileSync(file, `${name}=${value}\n`);
}
