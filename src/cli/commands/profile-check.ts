// `profile check`: rebuild the profile of one harness version and diff it against the stored one; drift is the
// report on stdout and exit 1.
import { parseArgs } from "node:util";
import { parseHarnessRef, printHarnessRef, profileCheck, resolveHarness } from "../../api/index.ts";
import { EXIT_DRIFT, EXIT_OK } from "../app/records.ts";
import { fenceChoice, ISOLATE_OPTION, notice, runCommand } from "../app/util.ts";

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

    // The reference settles before the fence is parsed, and the profile is read after both, so an unknown harness
    // is named before a wrong --isolate, and a wrong --isolate before a missing profile.
    const harness = await resolveHarness({ harness: parseHarnessRef(text) });
    const isolate = fenceChoice(values.isolate);
    const drift = await profileCheck({ harness, isolate, notice });
    if (drift.entries.length > 0) {
      process.stdout.write(drift.report);
      return EXIT_DRIFT;
    }

    process.stdout.write(`${printHarnessRef(drift.harness)}: no drift\n`);
    return EXIT_OK;
  });
}
