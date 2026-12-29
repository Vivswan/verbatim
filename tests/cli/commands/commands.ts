// What every harness-running CLI test shares: the suite fixture with the example's profile built through the
// command, so a build that fails names the command's refusal, and the one document no drop makes writable.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { readAtifFile } from "../../../src/atif/v2/read.ts";
import { writeAtifV2 } from "../../../src/atif/v2/write.ts";
import { type SuiteFixture, suiteFixture } from "../../helpers/profile/example.ts";
import { verbatimWith } from "../app/run.ts";

/**
 * Make the fixture; the profile build is a no-op once an earlier file built it.
 *
 * @param env - variables laid over the launcher's for the build, which a control uses to make it fail
 * @throws {Error} the build failed; the work directory is removed first
 */
export function fixture(env: Readonly<Record<string, string>> = {}): Promise<SuiteFixture> {
  return suiteFixture("verbatim-cli-", async () => {
    const built = await verbatimWith(env, "prefetch", "example");
    if (built.code !== 0) throw new Error(`prefetch failed: ${built.stderr}`);
  });
}

/**
 * The suite member with its root trajectory's id made `team/run`, which is not one path segment, written as
 * `nested-<tag>.atif.jsonl` under the fixture's work directory: the example's store names a session's file by that
 * id, so the document is one no drop makes writable, the planted unwritable input of the command tests.
 *
 * @throws {Error} the member has no trajectory
 */
export async function nestedRootFile(
  fx: SuiteFixture,
  member: string,
  tag: string,
): Promise<string> {
  const given = readAtifFile(fx.atif(member)).document;
  const [root, ...rest] = given.trajectories;
  if (root === undefined) throw new Error(`the ${member} fixture has no trajectory`);

  const nested = { ...given, trajectories: [{ ...root, trajectory_id: "team/run" }, ...rest] };
  const path = join(fx.work, `nested-${tag}.atif.jsonl`);
  await writeFile(path, writeAtifV2(nested));

  return path;
}
