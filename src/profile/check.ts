// `profile check`: the stored profile against one built afresh. Two builds of one harness version differ in when
// they ran and where the binary sat, so those two paths are expected; every other difference is drift.
import { type DiffEntry, renderDiff, structuralDiff } from "./diff.ts";
import type { Profile } from "./records.ts";

const EXPECTED_TO_DIFFER: readonly (readonly string[])[] = [["built_at"], ["binary"]];
const OPTIONS = { labels: { before: "stored", after: "rebuilt" } } as const;

/** What a check found: the drift entries, and the report that prints them; both empty when the profile holds. */
export interface Drift {
  readonly entries: readonly DiffEntry[];
  readonly report: string;
}

/** The drift between the stored profile and a rebuilt one. */
export function profileDrift(stored: Profile, rebuilt: Profile): Drift {
  const entries = structuralDiff(stored, rebuilt, EXPECTED_TO_DIFFER);

  return { entries, report: renderDiff(entries, OPTIONS) };
}
