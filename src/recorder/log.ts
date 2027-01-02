// The recorder's log, requests.jsonl: one JSON line per call, appended as each is answered. The probe reads a turn's
// calls back from it, the next run's recorder continues the serials from its length, and a turn that drew no call
// leaves no file, which reads as no calls.
import { appendFile, readFile } from "node:fs/promises";
import { jsonl } from "js-jsonl";
import { isMissing } from "../shared/paths.ts";
import type { Recorded } from "./records.ts";

/** The log's file name under the recorder's directory. */
export const LOG_FILE = "requests.jsonl";

/**
 * Append one call's record as a line.
 *
 * @throws the write failed
 */
export function appendRecord(log: string, recorded: Recorded): Promise<void> {
  return appendFile(log, `${JSON.stringify(recorded)}\n`);
}

/**
 * Every call the log holds, in arrival order, a blank line skipped; none for a log never written.
 *
 * @throws the log could not be read for a reason other than its absence, or a line that is not blank is not JSON
 */
export async function readLog(log: string): Promise<Recorded[]> {
  let text: string;
  try {
    text = await readFile(log, "utf8");
  } catch (error) {
    if (isMissing(error)) return [];

    throw error;
  }

  return jsonl.parse<Recorded>(text);
}
