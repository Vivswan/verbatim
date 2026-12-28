// `profile check`: rebuild the profile of one harness version and diff it against the stored one; drift is the
// report on stdout and exit 1.
import { parseArgs } from "node:util";
import { printHarnessRef } from "../../harnesses/records.ts";
import { checkProfile } from "../../profile/check.ts";
import { cacheRoot } from "../../profile/records.ts";
import { readProfile } from "../../profile/store.ts";
import { EXIT_DRIFT, EXIT_OK } from "../records.ts";
import {
  fenceChoice,
  heldBinary,
  ISOLATE_OPTION,
  notice,
  resolveHarness,
  runCommand,
} from "../util.ts";

const USAGE = "usage: verbatim profile check <harness>[@<version>] [--isolate <fence>]";

/** Rebuild and compare; exit 1 on drift. */
export async function runProfileCheck(args: readonly string[]): Promise<number> {
  return runCommand("profile check", async () => {
    const { values, positionals } = parseArgs({
      args: [...args],
      options: ISOLATE_OPTION,
      strict: true,
      allowPositionals: true,
    });
    const [text, ...extra] = positionals;
    if (text === undefined || extra.length > 0) throw new Error(USAGE);

    const resolved = await resolveHarness(text);
    const stored = await readProfile(cacheRoot(process.env), resolved.harness);
    const fence = fenceChoice(values.isolate);
    await using binary = await heldBinary(resolved);
    const drift = await checkProfile({
      plugin: resolved.plugin,
      binary,
      stored,
      fence,
      notice,
      env: process.env,
    });

    if (drift.entries.length > 0) {
      process.stdout.write(drift.report);
      return EXIT_DRIFT;
    }

    process.stdout.write(`${printHarnessRef(resolved.harness)}: no drift\n`);
    return EXIT_OK;
  });
}
