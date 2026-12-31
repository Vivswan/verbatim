// A model string the pin lists beyond the probe name: its run, one job of the release gate per string and route
// (the launcher's own, and each provider identity the plug-in declares, the build under `--provider` and the member
// written under it too, so `request` reads that provider's profile). A listed string claims what the probe name's
// remainder may not, so its profile must be exact (the verdict in report.ts); the long member written under the
// string goes through `to` and `request --check`, and the profile's kinds and settled paths are held to the
// harness's gaps page.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { writeAtifFile } from "../../../src/atif/v2/write.ts";
import { harnessNamed } from "../../../src/harnesses/contract/harness/registry.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import type { SuiteTrajectory } from "../../../src/profile/probe/suite/records.ts";
import { underModel } from "../../../src/profile/probe/suite/util.ts";
import {
  type Profile,
  type ProfileKey,
  printKeyModel,
  printProfileKey,
} from "../../../src/profile/store/records.ts";
import { droppedPaths } from "../../helpers/atif/dropped.ts";
import { gapKindVerdicts, settledFieldVerdicts } from "../../helpers/repo/gaps.ts";
import { gapsPage, refusedBullets } from "../../helpers/repo/gaps_rows.ts";
import { type Verdict, verdict } from "../../helpers/repo/verdict.ts";
import { listedProfileVerdict } from "./report.ts";
import { type Built, checkVerdict, type Run, refusal, requestCheck } from "./request.ts";

/**
 * What a listed string's run needs: the key it builds (the harness at its binary's version, the string, and the
 * provider identity the plug-in declares where the run goes under one), `verbatim` in the harness's environment, the
 * build of a key, the long member as the suite holds it, and a work directory of its own.
 */
export interface ListedInput {
  readonly key: ProfileKey;
  readonly cli: Run;
  readonly build: (key: ProfileKey) => Promise<Built>;
  readonly member: SuiteTrajectory;
  readonly work: string;
}

/** What a listed string's run came to: its verdicts, and the profile where the build produced one. */
export interface ListedRun {
  readonly verdicts: Verdict[];
  readonly profile: Profile | undefined;
}

/** The two gaps-page checks on a profile, both reading the harness's page once: every kind it reports has a row under its list, and every path it settled is a field the `atif-fields` row says the store refuses. */
export function gapsVerdicts(profile: Profile): Verdict[] {
  const name = profile.harness.name;
  const page = gapsPage(name);

  return [
    ...gapKindVerdicts(profile, page),
    ...settledFieldVerdicts(profile, refusedBullets(page, name)),
  ];
}

// The long member written under the string, and under the provider where the key names one, so the model and the
// provider are read from the trajectory as the build reads them, through `to --drop-unsupported` and
// `request --check` on its user turn inside the profile's fence. `to` reads the launcher's own profile of the string
// whatever the provider (`request` the provider's), so under a provider route it builds that profile on first use,
// and takes the fence for it, since its own default would pick one. What `to` dropped is read before its exit is
// judged, as the probe round trips read it, and the check is held to those paths, the same document through the
// same store, and judged by the profile's own exactness, which the verdict before it requires.
async function memberVerdicts(input: ListedInput, profile: Profile): Promise<Verdict[]> {
  const { cli, key, member, work } = input;
  const name = member.name;
  const ref = printHarnessRef(key.harness);
  const under = printKeyModel(key);
  mkdirSync(work, { recursive: true });
  const path = join(work, `${name}.atif.jsonl`);
  await writeAtifFile(
    path,
    underModel(
      member.trajectory,
      key.model,
      key.provider ?? harnessNamed(key.harness.name).ownProvider,
    ),
  );

  const to = await cli(
    "to",
    ref,
    "--atif",
    path,
    "--home",
    join(work, "home"),
    "--drop-unsupported",
    "--fence",
    profile.fence,
  );
  const dropped = droppedPaths(to.stderr);
  const wrote = verdict(
    `to ${name} under ${under} writes the session, dropping what the store refuses`,
    refusal("to", to),
  );
  const check = await requestCheck(cli, ref, path, ["--turn", member.turn.text], profile.fence);

  return [
    wrote.ok && dropped.length > 0 ? { ...wrote, detail: dropped.join("\n") } : wrote,
    checkVerdict(`${name} --turn under ${under}`, dropped, check, profile.derived_exact),
  ];
}

/**
 * One model string the pin lists beyond the probe name, under one route: the build under the key, its verdict
 * naming the fence it ran in, the profile's exact verdict, the long member's write and check under the string, and
 * the two gaps-page checks on that profile, each labelled under the key since the probe name's share the words. A
 * build that fails ends the string at its verdict.
 */
export async function listedModelRun(input: ListedInput): Promise<ListedRun> {
  const { key } = input;
  const build = await input.build(key);
  const profile = build.profile;
  const fence = profile === undefined ? "" : `, fence ${profile.fence}`;
  const verdicts = [
    verdict(`profile build ${printProfileKey(key)} makes the profile exist${fence}`, build.failure),
  ];
  if (profile === undefined) return { verdicts, profile };

  const under = (entry: Verdict): Verdict => ({
    ...entry,
    label: `under ${printKeyModel(key)}: ${entry.label}`,
  });
  verdicts.push(listedProfileVerdict(profile));
  verdicts.push(...(await memberVerdicts(input, profile)));
  verdicts.push(...gapsVerdicts(profile).map(under));

  return { verdicts, profile };
}
