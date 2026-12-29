// `profile check`: rebuild the profile of one harness version and diff it against the stored one; drift is the
// report on stdout and exit 1.
import { Command, type CommandUnknownOpts } from "commander";
import { parseHarnessRef, printHarnessRef, profileCheck, resolveHarness } from "../../api/index.ts";
import { EXIT_DRIFT, EXIT_OK } from "../app/records.ts";
import { action, type FlagsOf, harnessArgument, isolateOption, notice } from "../app/util.ts";

function line() {
  return new Command("check")
    .summary("rebuild the profile and diff it against the stored one; exit 1 on drift")
    .description(
      "Build the profile of a harness version again and diff it against the one stored: no drift prints one line and exits 0, drift prints the diff and exits 1.",
    )
    .addArgument(harnessArgument())
    .addOption(isolateOption("the rebuild"));
}

// The harness settles inside the action, after commander has read the whole line; the profile is read after it.
async function runProfileCheck(text: string, flags: FlagsOf<typeof line>): Promise<number> {
  const harness = await resolveHarness({ harness: parseHarnessRef(text) });
  const drift = await profileCheck({ harness, isolate: flags.isolate, notice });
  if (drift.entries.length > 0) {
    process.stdout.write(drift.report);
    return EXIT_DRIFT;
  }

  process.stdout.write(`${printHarnessRef(drift.harness)}: no drift\n`);
  return EXIT_OK;
}

/** The `profile check` command: rebuild and compare; exit 1 on drift. */
export function profileCheckCommand(): CommandUnknownOpts {
  const command = line();

  return command.action(action(command, runProfileCheck));
}
