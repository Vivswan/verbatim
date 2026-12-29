// What every harness-running CLI test shares: the example's profile, built once into the launcher's cache for the
// whole run (the launcher removes that cache), and the suite's trajectories written as ATIF files under a work
// directory of the fixture's own, whose removal is registered the moment it exists.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { writeAtifV2 } from "../../../src/atif/v2/write.ts";
import { SUITE_TRAJECTORIES } from "../../../src/profile/probe/suite/trajectories.ts";
import { verbatimWith } from "../app/run.ts";

/** A work directory with the suite's ATIF files under `atif/<name>.atif.jsonl`, and the example's profile built. */
export interface Fixture extends AsyncDisposable {
  readonly work: string;
  atif(name: string): string;
}

/**
 * Make the fixture; the profile build is a no-op once an earlier file built it.
 *
 * @param env - variables laid over the launcher's for the build, which a control uses to make it fail
 * @throws {Error} the build failed; the work directory is removed first
 */
export async function fixture(env: Readonly<Record<string, string>> = {}): Promise<Fixture> {
  await using stack = new AsyncDisposableStack();
  const work = await mkdtemp(join(tmpdir(), "verbatim-cli-"));
  stack.defer(() => rm(work, { recursive: true, force: true }));

  await mkdir(join(work, "atif"), { recursive: true });
  for (const entry of SUITE_TRAJECTORIES) {
    await writeFile(join(work, "atif", `${entry.name}.atif.jsonl`), writeAtifV2(entry.trajectory));
  }

  const built = await verbatimWith(env, "prefetch", "example");
  if (built.code !== 0) throw new Error(`prefetch failed: ${built.stderr}`);

  const kept = stack.move();

  return {
    work,
    atif: (name) => join(work, "atif", `${name}.atif.jsonl`),
    [Symbol.asyncDispose]: () => kept.disposeAsync(),
  };
}
