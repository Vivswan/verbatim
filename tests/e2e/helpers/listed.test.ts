// The string's run, the release gate's job per string, proved end to end on the example harness, the template
// plug-in, under no fence, since the example reaches nothing and the fence is the real harnesses' proof: every
// verdict passes, the member the run wrote carries the string as its model, and a build that fails ends the run at
// its verdict. The profile verdict itself is report.test.ts's.
import { expect, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { modelOf } from "../../../src/atif/document/model.ts";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { LONG } from "../../../src/profile/probe/suite/long.ts";
import { cacheRoot, type ProfileKey, printProfileKey } from "../../../src/profile/store/records.ts";
import { readProfile } from "../../../src/profile/store/store.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { exampleBinary } from "../../helpers/profile/example.ts";
import { failed } from "../../helpers/repo/verdict.ts";
import { listedModelRun } from "./listed.ts";
import { type Built, refusal, verbatimIn } from "./request.ts";

// A string the example's pin would list: anything but the probe name.
const LISTED = "example-string";

test(
  "the string's run on the example: the build under the string, its exact verdict, the long member written under it through to and the check, and the example's gaps-page rows, every one passing; a build that fails ends the run at its verdict",
  async () => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-listed-run-"));
    const cache = join(scratch.path, "cache");
    const binary = await exampleBinary();
    const harness = { name: example.name, version: binary.version };
    const cli = verbatimIn({ XDG_CACHE_HOME: cache });
    const build = async (key: ProfileKey): Promise<Built> => {
      const outcome = await cli(
        "profile build",
        printHarnessRef(key.harness),
        "--model",
        key.model,
        "--rebuild",
        "--fence",
        "none",
      );
      const failure = refusal("profile build", outcome);
      if (failure !== undefined) return { failure };

      return { profile: await readProfile(cacheRoot({ XDG_CACHE_HOME: cache }), key) };
    };
    const input = { harness, model: LISTED, cli, member: LONG };

    const run = await listedModelRun({ ...input, build, work: join(scratch.path, "run") });
    const unbuilt = await listedModelRun({
      ...input,
      build: async () => ({ failure: "the fence fell" }),
      work: join(scratch.path, "unbuilt"),
    });

    const labels = run.verdicts.map((entry) => entry.label);
    expect(failed(run.verdicts)).toEqual([]);
    expect(labels.slice(0, 4)).toEqual([
      `profile build ${printProfileKey({ harness, model: LISTED })} makes the profile exist, fence none`,
      `the profile under "${LISTED}" is exact`,
      `to ${LONG.name} under "${LISTED}" writes the session, dropping what the store refuses`,
      `request --check ${LONG.name} --turn under "${LISTED}"`,
    ]);
    expect(labels.slice(4)).not.toEqual([]);
    for (const label of labels.slice(4)) expect(label).toStartWith(`under "${LISTED}": `);
    expect(run.profile?.model).toBe(LISTED);
    const written = await readAtifFile(join(scratch.path, "run", `${LONG.name}.atif.jsonl`));
    expect(modelOf(written.document)).toBe(LISTED);
    expect(unbuilt).toEqual({
      verdicts: [
        {
          label: `profile build ${printProfileKey({ harness, model: LISTED })} makes the profile exist`,
          ok: false,
          detail: "the fence fell",
        },
      ],
      profile: undefined,
    });
  },
  BUILD_CAP,
);
