// What one harness's run publishes: a verdict per check and the seconds each step took, rendered as markdown for
// the job summary (GITHUB_STEP_SUMMARY where GitHub names it, stdout otherwise), and the version the harness was
// green at as a step output (GITHUB_OUTPUT where named), which the nightly's pin bump reads.
import { appendFileSync } from "node:fs";
import { printHarnessRef } from "../../../src/harnesses/contract/records.ts";
import type { Gap, Profile } from "../../../src/profile/store/records.ts";

// The timing table's rows, in its order, every one shown even at 0 runs.
const STEPS = ["prefetch", "to", "from", "request", "request --live", "request --check"] as const;

/** One step of a harness's run; `request` alone is the derived request. */
export type Step = (typeof STEPS)[number];

/** One CLI call: the step it made and its wall-clock seconds. */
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

/** A verdict from a check: ok with no failure, failed with the failure as its detail. */
export function verdict(label: string, failure?: string): Verdict {
  return failure === undefined ? { label, ok: true } : { label, ok: false, detail: failure };
}

/** The verdicts that failed. */
export function failed(verdicts: readonly Verdict[]): Verdict[] {
  return verdicts.filter((entry) => !entry.ok);
}

function kinds(gaps: readonly Gap[]): string {
  const names = [...new Set(gaps.map((gap) => gap.kind))];

  return names.length === 0 ? "none" : names.join(", ");
}

// A fence one backtick longer than any run inside the detail, so a prompt or a diff that quotes a fence stays inside.
function fenced(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((run) => run[0].length));
  const fence = "`".repeat(longest + 1);

  return `${fence}text\n${text.trimEnd()}\n${fence}`;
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
          `- profile: ${printHarnessRef(profile.harness)}; fence: ${profile.fence}; os: ${profile.os}; derived_exact: ${profile.derived_exact}`,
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

/** Append the markdown to the job summary where GitHub names one, else print it. */
export function publishSummary(markdown: string): void {
  const file = process.env.GITHUB_STEP_SUMMARY;
  if (file === undefined || file === "") {
    process.stdout.write(markdown);
    return;
  }

  appendFileSync(file, markdown);
}

/** Record a step output, `name=value`, where GitHub names the output file; nothing otherwise. */
export function publishOutput(name: string, value: string): void {
  const file = process.env.GITHUB_OUTPUT;
  if (file === undefined || file === "") return;

  appendFileSync(file, `${name}=${value}\n`);
}
