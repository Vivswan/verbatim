// `profile check`: the stored profile against one built afresh. Two builds of one harness version differ in when
// they ran and where the binary sat, so those two paths are expected; every other difference is drift.

import type { Binary, Harness as Plugin } from "../../harnesses/contract/records.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { type DiffEntry, renderDiff, structuralDiff } from "../measure/diff.ts";
import type { Profile } from "../store/records.ts";
import { buildProfile } from "./build.ts";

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

/** What a check runs with: the stored profile and what rebuilds it. */
export interface CheckInput {
  readonly plugin: Plugin;
  readonly binary: Binary;
  readonly stored: Profile;
  readonly fence: FenceChoice;
  readonly notice: (line: string) => void;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/**
 * Rebuild the profile and compare it with the stored one.
 *
 * @throws {Error} the rebuild failed
 */
export async function checkProfile(input: CheckInput): Promise<Drift> {
  const rebuilt = await buildProfile({
    plugin: input.plugin,
    binary: input.binary,
    fence: input.fence,
    notice: input.notice,
    env: input.env,
  });

  return profileDrift(input.stored, rebuilt);
}
