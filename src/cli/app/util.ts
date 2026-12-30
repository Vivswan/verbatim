// What every command shares: the action that turns a body's failure into a stderr line and an exit code, the lines
// a command lists what its write dropped by, the notice line an operation reports while it runs, the `<harness>`
// argument and the `--isolate` and `--drop-unsupported` options as every command spells them, and the spelling of
// a failed probe.
import { Argument, CommanderError, type CommandUnknownOpts, Option } from "commander";
import {
  droppedBefore,
  type FenceChoice,
  type HarnessStatus,
  type UnsupportedField,
  UnsupportedFieldsError,
  UnwritableDocumentError,
  WriteAfterDropError,
} from "../../api/index.ts";
import { labelOf } from "./help.ts";
import { EXIT_DRIFT, EXIT_USAGE } from "./records.ts";

const NOTICES_GIVEN = new Set<string>();

const DROP_FLAG = "--drop-unsupported";

// What `--isolate` accepts: a fence by name, or the first that works here.
const FENCES: readonly FenceChoice[] = ["auto", "bwrap", "unshare", "container", "none"];

/** The flags a command's line declares, as its action receives them. */
export type FlagsOf<Line extends () => CommandUnknownOpts> = ReturnType<ReturnType<Line>["opts"]>;

/**
 * Print what a command dropped, or what a shape carried otherwise than given, one `<kind> <path>: <why>` line each
 * on stderr.
 */
export function report(
  label: string,
  kind: "dropped" | "mapped",
  fields: readonly UnsupportedField[],
): void {
  for (const field of fields) {
    process.stderr.write(`${label}: ${kind} ${field.path}: ${field.why}\n`);
  }
}

// The input is at fault, not the invocation: the store's refusal of fields, or a document no drop makes writable,
// found on the first write or on the write after the drop, which carries it as its cause.
function isDocumentFault(error: Error): boolean {
  if (error instanceof WriteAfterDropError) return error.cause instanceof UnwritableDocumentError;

  return error instanceof UnsupportedFieldsError || error instanceof UnwritableDocumentError;
}

/**
 * The action of a leaf command: run its body, print any error it throws under the command's own label, after the
 * fields a write dropped before it when the error carries them, and leave the exit code on the process. A usage
 * error the body raises through the command is commander's, printed already and left to the entry; the store's
 * refusal of fields exits 1 and names the flag that drops them, and a document no drop makes writable exits 1
 * too, after a drop as before one, since the input is at fault; any other error exits 2, a refusal.
 */
export function action<Args extends unknown[]>(
  command: CommandUnknownOpts,
  body: (...args: Args) => Promise<number>,
): (...args: Args) => Promise<void> {
  return async (...args) => {
    try {
      process.exitCode = await body(...args);
    } catch (error) {
      if (error instanceof CommanderError || !(error instanceof Error)) throw error;
      const label = labelOf(command);
      report(label, "dropped", droppedBefore(error));
      process.stderr.write(`${label}: ${error.message}\n`);
      if (error instanceof UnsupportedFieldsError) {
        process.stderr.write(`${label}: ${DROP_FLAG} drops them and lists each dropped path\n`);
      }
      process.exitCode = isDocumentFault(error) ? EXIT_DRIFT : EXIT_USAGE;
    }
  };
}

/** A notice line on stderr, prefixed as the tool's; a line already given in this process is not repeated. */
export function notice(line: string): void {
  if (NOTICES_GIVEN.has(line)) return;
  NOTICES_GIVEN.add(line);
  process.stderr.write(`verbatim: ${line}\n`);
}

/** Every probe that failed, as `<harness>: <message>`, the spelling the listing and `prefetch` refuse with. */
export function probeFailures(statuses: readonly HarnessStatus[]): string[] {
  return statuses.flatMap((status) =>
    status.binary.state === "failed" ? [`${status.name}: ${status.binary.message}`] : [],
  );
}

/** The `<harness>` argument of a command that settles a version: `prefetch` alone settles `@latest`. */
export function harnessArgument(): Argument<"<harness>"> {
  return new Argument("<harness>", "<name>[@<version>]; the installed version when none is named");
}

/** The `--model <id>` option of a command that reads or rebuilds one stored profile: the model string it was built under, the probe name when absent. */
export function modelOption(verb: string): Option<"--model <id>"> {
  return new Option(
    "--model <id>",
    `the model string the profile ${verb} was built under (default: the probe name)`,
  );
}

/** The `--provider <id>` option the profile commands take beside `--model`: the harness's provider identity the profile was built under. */
export function providerOption(verb: string): Option<"--provider <id>"> {
  return new Option(
    "--provider <id>",
    `the harness's provider identity the profile ${verb} was built under, one the plug-in declares (default: the launcher's own)`,
  );
}

/** The `--isolate <fence>` option every runner takes; commander admits the fence names alone and defaults to auto. */
export function isolateOption(
  around: string,
): Option<"--isolate <fence>", undefined, "auto", undefined, false, FenceChoice> {
  return new Option("--isolate <fence>", `the fence around ${around}`)
    .choices(FENCES)
    .default("auto");
}

/**
 * The `--drop-unsupported` option every command that writes through a store takes, `to` and `request` alike; `what`
 * names what the command's drop covers ("the store", or "the store, or the shape asked for").
 */
export function dropUnsupportedOption(what: string): Option<typeof DROP_FLAG> {
  return new Option(
    DROP_FLAG,
    `drop what ${what} cannot carry, each dropped path listed on stderr`,
  );
}
