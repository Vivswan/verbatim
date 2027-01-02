// `to`: a trajectory in, the harness's own session out, written into a home laid out so the harness's resume finds
// it. A field the harness's store cannot carry is refused by path, every one at once, before anything is written;
// --drop-unsupported drops exactly those fields, writes the session, and lists each dropped path on stderr.
import { Command, type CommandUnknownOpts } from "commander";
import {
  parseHarnessRef,
  printHarnessRef,
  resolveHarness,
  to,
  type WorkspaceSource,
} from "../../api/entry/index.ts";
import { labelOf } from "../app/help.ts";
import { EXIT_OK } from "../app/records.ts";
import {
  action,
  dropUnsupportedOption,
  type FlagsOf,
  fenceOption,
  harnessArgument,
  notice,
  report,
} from "../app/util.ts";

// How the summary line says where the workspace came from.
const SOURCES: Readonly<Record<WorkspaceSource, string>> = {
  given: "given",
  trajectory: "the trajectory's",
  process: "the process's",
};

function line() {
  return new Command("to")
    .summary("ATIF in, the harness's own session out")
    .description(
      "Write a trajectory as a session under a home laid out so the harness's own resume finds it. A field the harness's store cannot carry is refused by its path, every such field at once, with nothing written and exit 1.",
    )
    .usage("<harness> --atif <file> --home <dir> [options]")
    .addArgument(harnessArgument())
    .requiredOption("--atif <file>", "the trajectory to write")
    .requiredOption("--home <dir>", "the harness's home the session is written under")
    .option(
      "--user-home <dir>",
      "HOME as the harness reads it, whose configuration the write resolves the session's provider under (default: --home)",
    )
    .option(
      "--workspace <dir>",
      "the directory the session claims as its cwd, written as the harness would have recorded it there (default: the trajectory's recorded cwd, else the process's)",
    )
    .addOption(dropUnsupportedOption("the store"))
    .addOption(fenceOption("the profile built on first use"));
}

// The harness settles inside the action, after commander has read the whole line, so a wrong flag is named before
// any binary is probed; the store's refusal is the action's to print, with the flag that drops.
async function runTo(
  text: string,
  flags: FlagsOf<typeof line>,
  command: CommandUnknownOpts,
): Promise<number> {
  const harness = await resolveHarness({ harness: parseHarnessRef(text) });
  const result = await to({
    harness,
    atif: flags.atif,
    home: flags.home,
    userHome: flags.userHome,
    workspace: flags.workspace,
    dropUnsupported: flags.dropUnsupported === true,
    fence: flags.fence,
    notice,
  });

  report(labelOf(command), "dropped", result.dropped);
  process.stdout.write(
    `${printHarnessRef(result.harness)} session ${result.sessionId} under ${flags.home}, workspace ${result.workspace.path} (${SOURCES[result.workspace.source]})\n`,
  );
  for (const path of result.paths) process.stdout.write(`${path}\n`);

  return EXIT_OK;
}

/** The `to` command: write a trajectory as a session under a home. */
export function toCommand(): CommandUnknownOpts {
  const command = line();

  return command.action(action(command, runTo));
}
