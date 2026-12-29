// `to`: a trajectory in, the harness's own session out, written into a home laid out so the harness's resume finds
// it. A field the harness's store cannot carry is refused by path, every one at once, before anything is written;
// --drop-unsupported drops exactly those fields, writes the session, and lists each dropped path on stderr.
import { parseArgs } from "node:util";
import {
  parseHarnessRef,
  printHarnessRef,
  resolveHarness,
  type ToResult,
  to,
  type UnsupportedField,
  UnsupportedFieldsError,
  type WorkspaceSource,
  WriteAfterDropError,
} from "../../api/index.ts";
import { messageOf } from "../../shared/error.ts";
import { EXIT_DRIFT, EXIT_OK } from "../app/records.ts";
import { fenceChoice, ISOLATE_OPTION, notice, runCommand } from "../app/util.ts";

const USAGE =
  "usage: verbatim to <harness>[@<version>] --atif <file> --home <dir> [--workspace <dir>] [--drop-unsupported] [--isolate <fence>]";
const DROP_FLAG = "drop-unsupported";
const OPTIONS = {
  atif: { type: "string" },
  home: { type: "string" },
  workspace: { type: "string" },
  [DROP_FLAG]: { type: "boolean" },
  ...ISOLATE_OPTION,
} as const;
// How the summary line says where the workspace came from.
const SOURCES: Readonly<Record<WorkspaceSource, string>> = {
  given: "given",
  trajectory: "the trajectory's",
  process: "the process's",
};

function reportDropped(fields: readonly UnsupportedField[]): void {
  for (const field of fields) {
    process.stderr.write(`verbatim to: dropped ${field.path}: ${field.why}\n`);
  }
}

/**
 * A failed write as the command reports it: what was dropped first, as it always was, then the store's refusal
 * with the flag that drops; anything else, the writer's own error included, is the runner's to print.
 *
 * @returns exit 1
 * @throws the error, when it is not the store's refusal
 */
function failed(error: unknown): number {
  if (error instanceof WriteAfterDropError) reportDropped(error.dropped);
  if (!(error instanceof UnsupportedFieldsError)) throw error;

  process.stderr.write(
    `verbatim to: ${messageOf(error)}\nverbatim to: --${DROP_FLAG} drops them, writes the session, and lists each dropped path\n`,
  );
  return EXIT_DRIFT;
}

/** Write a trajectory as a session under a home. */
export async function runTo(args: readonly string[]): Promise<number> {
  return runCommand("to", async () => {
    const { values, positionals } = parseArgs({
      args: [...args],
      options: OPTIONS,
      strict: true,
      allowPositionals: true,
    });
    const [name, ...extra] = positionals;
    if (
      name === undefined ||
      extra.length > 0 ||
      values.atif === undefined ||
      values.home === undefined
    ) {
      throw new Error(USAGE);
    }

    // The reference settles before the flags are parsed, so an unknown harness is named before a wrong --isolate.
    const harness = await resolveHarness({ harness: parseHarnessRef(name) });
    const isolate = fenceChoice(values.isolate);
    let result: ToResult;
    try {
      result = await to({
        harness,
        atif: values.atif,
        home: values.home,
        workspace: values.workspace,
        dropUnsupported: values[DROP_FLAG] === true,
        isolate,
        notice,
      });
    } catch (error) {
      return failed(error);
    }

    reportDropped(result.dropped);
    process.stdout.write(
      `${printHarnessRef(result.harness)} session ${result.sessionId} under ${values.home}, workspace ${result.workspace.path} (${SOURCES[result.workspace.source]})\n`,
    );
    for (const path of result.paths) process.stdout.write(`${path}\n`);

    return EXIT_OK;
  });
}
