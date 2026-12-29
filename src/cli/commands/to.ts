// `to`: a trajectory in, the harness's own session out, written into a home laid out so the harness's resume finds
// it. A field the harness's store cannot carry is refused by path, every one at once, before anything is written;
// --drop-unsupported drops exactly those fields, writes the session, and lists each dropped path on stderr.
import { Command, type CommandUnknownOpts } from "commander";
import {
  parseHarnessRef,
  printHarnessRef,
  resolveHarness,
  type ToResult,
  to,
  UnsupportedFieldsError,
  type WorkspaceSource,
} from "../../api/index.ts";
import { messageOf } from "../../shared/error.ts";
import { labelOf } from "../app/help.ts";
import { EXIT_DRIFT, EXIT_OK } from "../app/records.ts";
import {
  action,
  type FlagsOf,
  harnessArgument,
  isolateOption,
  notice,
  reportDropped,
} from "../app/util.ts";

const DROP_FLAG = "--drop-unsupported";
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
      "--workspace <dir>",
      "the session's cwd (default: the trajectory's, else the process's)",
    )
    .option(DROP_FLAG, "drop what the store cannot carry, each dropped path listed on stderr")
    .addOption(isolateOption("the profile built on first use"));
}

/**
 * A failed write as the command reports it: the store's refusal with the flag that drops; anything else, a failure
 * after the drop included, is the action's to print, the dropped fields first.
 *
 * @returns exit 1
 * @throws the error, when it is not the store's refusal
 */
function failed(error: unknown, label: string): number {
  if (!(error instanceof UnsupportedFieldsError)) throw error;

  process.stderr.write(
    `${label}: ${messageOf(error)}\n${label}: ${DROP_FLAG} drops them, writes the session, and lists each dropped path\n`,
  );
  return EXIT_DRIFT;
}

// The harness settles inside the action, after commander has read the whole line, so a wrong flag is named before
// any binary is probed.
async function runTo(
  text: string,
  flags: FlagsOf<typeof line>,
  command: CommandUnknownOpts,
): Promise<number> {
  const harness = await resolveHarness({ harness: parseHarnessRef(text) });
  let result: ToResult;
  try {
    result = await to({
      harness,
      atif: flags.atif,
      home: flags.home,
      workspace: flags.workspace,
      dropUnsupported: flags.dropUnsupported === true,
      isolate: flags.isolate,
      notice,
    });
  } catch (error) {
    return failed(error, labelOf(command));
  }

  reportDropped(labelOf(command), result.dropped);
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
