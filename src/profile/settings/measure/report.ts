// The binary's report of a laid settings file, as the plug-ins read it off stderr: a heading line opens a block, each
// indented line under it names one entry, and a line that is not indented closes it. The headings and the entry
// line's grammar are each binary's own; the block walk is the same for every one.

import type { SettingsRejection } from "../../../harnesses/contract/harness/harness.ts";

const ENTRY_LINE = /^\s+\S/;
const LINE_BREAK = /\r?\n/;

/** One entry line of a report block: the kind its heading named, and the line trimmed. */
export interface ReportLine {
  readonly kind: SettingsRejection["kind"];
  readonly line: string;
}

/** The entry lines of every report block in `stderr`, in order; `opens` names the kind a heading line opens, nothing for any other line. */
export function reportLines(
  stderr: string,
  opens: (line: string) => SettingsRejection["kind"] | undefined,
): ReportLine[] {
  const found: ReportLine[] = [];
  let kind: SettingsRejection["kind"] | undefined;
  for (const line of stderr.split(LINE_BREAK)) {
    const opened = opens(line);
    if (opened !== undefined) {
      kind = opened;
      continue;
    }

    if (kind === undefined) continue;

    if (!ENTRY_LINE.test(line)) {
      kind = undefined;
      continue;
    }

    found.push({ kind, line: line.trim() });
  }

  return found;
}
