// The promise GAPS.md's intro makes: every kind a built profile reports has a row, "- `kind` ...", under that
// harness's `## <name>` heading, in the `### <list>` the profile reports it in. A kind with no such row is a verdict
// that fails. The rows are read by the parser both tiers share, tests/helpers/gaps_rows.ts.
import type { Profile } from "../../../src/profile/store/records.ts";
import { rowKindsUnder } from "../../helpers/gaps_rows.ts";
import { type Verdict, verdict } from "./report.ts";

// The lists a profile's gaps come in, each a `### <list>` under the harness's heading.
const LISTS = ["slots", "unstable", "open", "unverified"] as const;

/** One verdict per kind the profile reports in each list: ok when GAPS.md has its row under the harness's list. */
export function gapKindVerdicts(profile: Profile, markdown: string): Verdict[] {
  const { name } = profile.harness;
  const kinds = rowKindsUnder(markdown, name);
  if (kinds === undefined) {
    return [verdict(`GAPS.md has a ## ${name} section`, `no "## ${name}" heading`)];
  }

  return LISTS.flatMap((list) => {
    const rows = kinds.get(list) ?? new Set<string>();
    const noteByKind = new Map<string, string>();
    for (const gap of profile.gaps[list]) {
      if (!noteByKind.has(gap.kind)) noteByKind.set(gap.kind, gap.note);
    }

    return [...noteByKind].map(([kind, note]) =>
      verdict(
        `GAPS.md ${name} ${list}: a row for \`${kind}\``,
        rows.has(kind)
          ? undefined
          : `the profile reports the ${list} kind ${kind} (${note}); no row under ## ${name}, ### ${list} starts with it`,
      ),
    );
  });
}
