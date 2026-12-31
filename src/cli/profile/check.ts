// `profile check`: rebuild the profile of one harness version under one model string and diff it against the
// stored one; drift is the report on stdout and exit 1.
import { Command, type CommandUnknownOpts } from "commander";
import {
  parseHarnessRef,
  printProfileKey,
  profileCheck,
  resolveHarness,
} from "../../api/entry/index.ts";
import { EXIT_DRIFT, EXIT_OK } from "../app/records.ts";
import {
  action,
  concurrencyOption,
  type FlagsOf,
  fenceOption,
  harnessArgument,
  modelOption,
  notice,
  providerOption,
} from "../app/util.ts";

function line() {
  return new Command("check")
    .summary("rebuild the profile and diff it against the stored one; exit 1 on drift")
    .description(
      "Build the profile of a harness version under a model string again and diff it against the one stored: no drift prints one line and exits 0, drift prints the diff and exits 1.",
    )
    .addArgument(harnessArgument())
    .addOption(modelOption("rebuilt"))
    .addOption(providerOption("rebuilt"))
    .addOption(fenceOption("the rebuild"))
    .addOption(concurrencyOption("the rebuild"));
}

// The harness settles inside the action, after commander has read the whole line; the profile is read after it.
async function runProfileCheck(text: string, flags: FlagsOf<typeof line>): Promise<number> {
  const harness = await resolveHarness({ harness: parseHarnessRef(text) });
  const drift = await profileCheck({
    harness,
    model: flags.model,
    provider: flags.provider,
    fence: flags.fence,
    concurrency: flags.concurrency,
    notice,
  });
  const key = printProfileKey(drift);
  if (drift.entries.length > 0) {
    process.stdout.write(`${key}: drift\n${drift.report}`);
    return EXIT_DRIFT;
  }

  process.stdout.write(`${key}: no drift\n`);

  return EXIT_OK;
}

/** The `profile check` command: rebuild and compare; exit 1 on drift. */
export function profileCheckCommand(): CommandUnknownOpts {
  const command = line();

  return command.action(action(command, runProfileCheck));
}
