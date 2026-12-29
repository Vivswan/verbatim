// A model string the pin lists beyond the probe name, judged from the profile its build wrote. A listed string
// claims what the probe name's remainder may not, so its profile must be exact; and a build that reports the
// catalog kind (the binary carries no row for the string, the shape a misspelling gets too, or the probe saw no
// model row at all) fails it here, where the GAPS.md kind check alone would pass the kind by its row.
import { CATALOG_KIND } from "../../../src/harnesses/claude-code/session/exemplars.ts";
import { type Gap, type Profile, printModel } from "../../../src/profile/store/records.ts";
import { kinds, type Verdict, verdict } from "../../helpers/repo/verdict.ts";

// The catalog gap a build reported, in whichever list it placed it.
function catalogGap(profile: Profile): Gap | undefined {
  return [...profile.gaps.open, ...profile.gaps.unverified, ...profile.gaps.settled].find(
    (gap) => gap.kind === CATALOG_KIND,
  );
}

/** The two verdicts on a listed string's profile: exact, its open kinds named otherwise; and no catalog gap reported, the gap's note otherwise. */
export function listedProfileVerdicts(profile: Profile): Verdict[] {
  const model = printModel(profile.model);
  const open = kinds(profile.gaps.open);

  return [
    verdict(
      `the profile under ${model} is exact`,
      profile.derived_exact
        ? undefined
        : `derived differs from live under ${model}: open kinds ${open}`,
    ),
    verdict(`the build under ${model} reports no ${CATALOG_KIND} gap`, catalogGap(profile)?.note),
  ];
}
