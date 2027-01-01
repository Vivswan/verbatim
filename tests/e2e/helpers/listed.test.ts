// The string's run, the release gate's job per string and route, proved end to end on the example harness, the
// template plug-in, under no fence, since the example reaches nothing and the fence is the real harnesses' proof:
// every verdict passes, the member the run wrote carries the cell's string as its model and its provider where the
// cell names one (the build then under `--provider`, the profile stored under it), and a build that fails ends the
// run at its verdict. The key comes from the cell as the gate's tests take it (`keyOfCell`) and the build runs the
// gate's own command (request.ts `buildFlags`), so the key the gate builds under is the one the written member
// selects. The profile verdict itself is report.test.ts's.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelOf } from "../../../src/atif/document/model.ts";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { LONG } from "../../../src/profile/probe/suite/long.ts";
import {
  cacheRoot,
  type ProfileKey,
  printKeyModel,
  printProfileKey,
  profileKeyOf,
} from "../../../src/profile/store/records.ts";
import { readProfile } from "../../../src/profile/store/store.ts";
import { CHILD_CAP } from "../../helpers/host/constants.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { exampleBinary } from "../../helpers/profile/example.ts";
import { type Cell, keyOfCell } from "../../helpers/repo/pins.ts";
import { failed } from "../../helpers/repo/verdict.ts";
import { listedModelRun } from "./listed.ts";
import { type Built, buildFlags, type Run, refusal, verbatimIn } from "./request.ts";

setDefaultTimeout(CHILD_CAP);

// A string the example's pin would list: anything but the probe name.
const LISTED = "example-string";
// The two routes of the example's string: the launcher's own, and the provider identity the example declares.
const ROUTES: readonly [route: string, cell: Cell][] = [
  ["the launcher's own route", { harness: example.name, model: LISTED }],
  [
    "the provider the example declares",
    { harness: example.name, model: LISTED, provider: example.providers?.[0]?.id ?? "" },
  ],
];

/** The run's fixture: the example's binary version, `verbatim` in a private cache, and the gate's build through it under no fence. */
interface Fixture {
  readonly version: string;
  readonly cli: Run;
  readonly build: (key: ProfileKey) => Promise<Built>;
}

// The example at its binary's version, built again into the scratch cache by the gate's own command under no fence.
async function fixture(cache: string): Promise<Fixture> {
  const binary = await exampleBinary();
  const cli = verbatimIn({ XDG_CACHE_HOME: cache });
  const build = async (key: ProfileKey): Promise<Built> => {
    const outcome = await cli("profile build", ...buildFlags(key, "none", true));
    const failure = refusal("profile build", outcome);
    if (failure !== undefined) return { failure };

    return { profile: await readProfile(cacheRoot({ XDG_CACHE_HOME: cache }), key) };
  };

  return { version: binary.version, cli, build };
}

test.each(ROUTES)(
  "the string's run on the example under %s: the gate's build under the cell's key, its exact verdict, the member written under the cell's model and provider through to and the check, and the gaps-page rows, all passing",
  async (_route, cell) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-listed-run-"));
    const { version, cli, build } = await fixture(join(scratch.path, "cache"));
    const key = keyOfCell(cell, version);
    const under = printKeyModel(key);
    const work = join(scratch.path, "run");

    const run = await listedModelRun({ key, cli, build, member: LONG, work });

    const labels = run.verdicts.map((entry) => entry.label);
    expect(failed(run.verdicts)).toEqual([]);
    expect(labels.slice(0, 4)).toEqual([
      `profile build ${printProfileKey(key)} makes the profile exist, fence none`,
      `the profile under ${under} is exact`,
      `to ${LONG.name} under ${under} writes the session, dropping what the store refuses`,
      `request --check ${LONG.name} --turn under ${under}`,
    ]);
    expect(labels.slice(4)).not.toEqual([]);
    for (const label of labels.slice(4)) expect(label).toStartWith(`under ${under}: `);
    expect(run.profile === undefined ? undefined : profileKeyOf(run.profile)).toEqual({
      harness: { name: cell.harness, version },
      model: cell.model,
      ...(cell.provider === undefined ? {} : { provider: cell.provider }),
    });
    const written = await readAtifFile(join(work, `${LONG.name}.atif.jsonl`));
    expect(modelOf(written.document)).toBe(cell.model);
    expect(
      written.document.trajectories.map((entry) => entry.trajectory.agent.model?.provider),
    ).toEqual(written.document.trajectories.map(() => cell.provider));
  },
  BUILD_CAP,
);

test(
  "a build that fails ends the run at its verdict",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-listed-run-"));
    const { version, cli } = await fixture(join(scratch.path, "cache"));
    const key = keyOfCell({ harness: example.name, model: LISTED }, version);

    const unbuilt = await listedModelRun({
      key,
      cli,
      build: async () => ({ failure: "the fence fell" }),
      member: LONG,
      work: join(scratch.path, "unbuilt"),
    });

    expect(unbuilt).toEqual({
      verdicts: [
        {
          label: `profile build ${printProfileKey(key)} makes the profile exist`,
          ok: false,
          detail: "the fence fell",
        },
      ],
      profile: undefined,
    });
  },
  BUILD_CAP,
);
