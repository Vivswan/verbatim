// What every harness-running CLI test shares: the suite fixture with the example's profile built through the
// command, so a build that fails names the command's refusal.
import { type SuiteFixture, suiteFixture } from "../../helpers/profiles.ts";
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
