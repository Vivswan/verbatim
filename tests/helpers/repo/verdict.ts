// One check's outcome, as the end-to-end tier's summary lists it and the page verdicts (gaps.ts, readme.ts) make
// it: a label, whether it passed, and the failure, or what a passing check still has to show, as its detail.
import type { Gap } from "../../../src/profile/store/records.ts";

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

/** The distinct kinds of `gaps`, in their order, as one line; `none` for an empty list. */
export function kinds(gaps: readonly Gap[]): string {
  const names = [...new Set(gaps.map((gap) => gap.kind))];

  return names.length === 0 ? "none" : names.join(", ");
}
