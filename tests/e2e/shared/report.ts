// What one harness's run publishes: a verdict per check, rendered as markdown for the job summary
// (GITHUB_STEP_SUMMARY where GitHub names it, stdout otherwise), and the version the harness was green at as a step
// output (GITHUB_OUTPUT where named), which the nightly's pin bump reads.
import { appendFileSync } from "node:fs";
import { printHarnessRef } from "../../../src/harnesses/records.ts";
import type { Gap, Profile } from "../../../src/profile/records.ts";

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

function detailBlock(entry: Verdict): string {
  if (entry.detail === undefined || entry.detail === "") return "";

  return `\n<details><summary>${entry.label}</summary>\n\n${fenced(entry.detail)}\n\n</details>\n`;
}

/**
 * One harness's summary under its title: the profile's headline when a build produced one, one line per verdict,
 * then each detail under a fold.
 */
export function renderSummary(
  title: string,
  profile: Profile | undefined,
  verdicts: readonly Verdict[],
): string {
  const headline =
    profile === undefined
      ? []
      : [
          `- profile: ${printHarnessRef(profile.harness)}; fence: ${profile.fence}; os: ${profile.os}; derived_exact: ${profile.derived_exact}`,
          `- slots: ${kinds(profile.gaps.slots)}; unstable spans: ${profile.gaps.unstable.length}; open: ${kinds(profile.gaps.open)}; unverified: ${kinds(profile.gaps.unverified)}`,
          "",
        ];
  const lines = [
    `## ${title}`,
    "",
    ...headline,
    ...verdicts.map((entry) => `- ${entry.ok ? "ok" : "FAILED"}: ${entry.label}`),
    ...verdicts.map(detailBlock),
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
