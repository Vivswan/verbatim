// What every command shares: the action that turns a body's failure into a stderr line and an exit code, the lines
// a command lists what its write dropped by, the notice line an operation reports while it runs, the `<harness>`
// argument and the `--isolate` and `--drop-unsupported` options as every command spells them, and the spelling of
// a failed probe.
import {
  Argument,
  CommanderError,
  type CommandUnknownOpts,
  InvalidArgumentError,
  Option,
} from "commander";
import {
  type Concurrency,
  ConcurrencyError,
  concurrencyOf,
  droppedBefore,
  type FenceChoice,
  type HarnessStatus,
  type UnsupportedField,
  UnsupportedFieldsError,
  UnwritableDocumentError,
  WriteAfterDropError,
} from "../../api/index.ts";
import { integerOf } from "../../shared/json.ts";
import { labelOf } from "./help.ts";
import { EXIT_DRIFT, EXIT_USAGE } from "./records.ts";

const NOTICES_GIVEN = new Set<string>();

const CONCURRENCY_RULE = "a whole number of sandboxes, 1 or more";

const DROP_FLAG = "--drop-unsupported";

// What `--isolate` accepts: a fence by name, or the first that works here.
const FENCES: readonly FenceChoice[] = ["auto", "bwrap", "unshare", "container", "none"];

/** The flags a command's line declares, as its action receives them. */
export type FlagsOf<Line extends () => CommandUnknownOpts> = ReturnType<ReturnType<Line>["opts"]>;

/** What a command dropped, or what a shape carried otherwise than given, as `<label>: <kind> <path>: <why>` lines. */
export function reportLines(
  label: string,
  kind: "dropped" | "mapped",
  fields: readonly UnsupportedField[],
): string[] {
  return fields.map((field) => `${label}: ${kind} ${field.path}: ${field.why}`);
}

/**
 * Print what a command dropped, or what a shape carried otherwise than given, one `<kind> <path>: <why>` line each
 * on stderr.
 */
export function report(
  label: string,
  kind: "dropped" | "mapped",
  fields: readonly UnsupportedField[],
): void {
  for (const line of reportLines(label, kind, fields)) process.stderr.write(`${line}\n`);
}

// Commander hands a valued option whatever word follows it, so `--home --tar` would name a file "--tar" and
// `--turn --compact` would make a turn of a flag: a value that is one of the command's own flags is refused.
// A value that merely starts with a dash (a turn text) stays a value.
export function refuseFlagValues(command: CommandUnknownOpts): void {
  const flags = new Set(
    command
      .createHelp()
      .visibleOptions(command)
      .flatMap((o) => [o.short, o.long]),
  );
  for (const option of command.options.filter((o) => o.required || o.optional)) {
    const inner = option.parseArg;
    option.argParser((value: string, previous: unknown) => {
      if (flags.has(value)) throw new InvalidArgumentError("a flag of this command, not a value");

      return inner === undefined ? value : inner(value, previous);
    });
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
 * refusal of fields exits 1 and names, in one sentence, why (the store, or the shape asked for, would not give
 * them back as given) and the flag that drops them, and a document no drop makes writable exits 1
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
        process.stderr.write(
          `${label}: verbatim refuses what the store, or the shape asked for, would not give back as given, and ${DROP_FLAG} drops these fields and lists each dropped path\n`,
        );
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

/** The fence flag under one of its spellings: the names admitted are the fence names alone, the default auto. */
type FenceOption<Flag extends string> = Option<
  Flag,
  undefined,
  "auto",
  undefined,
  false,
  FenceChoice
>;

function fenceChoice<Flag extends string>(flags: Flag, around: string): FenceOption<Flag> {
  return new Option(flags, `the fence around ${around}`).choices(FENCES).default("auto");
}

/** The `--isolate <fence>` option the runners take today; `verify` already takes it as `--fence`, the name every runner moves to. */
export function isolateOption(around: string): FenceOption<"--isolate <fence>"> {
  return fenceChoice("--isolate <fence>", around);
}

/** The `--fence <fence>` option a runner takes: commander admits the fence names alone and defaults to auto. */
export function fenceOption(around: string): FenceOption<"--fence <fence>"> {
  return fenceChoice("--fence <fence>", around);
}

// The value by its spelling first, so a fraction that rounds to a whole number is refused with every other
// non-integer; then the library states the rule and commander names the flag beside it, before any probe runs.
function concurrencyArgument(text: string): Concurrency {
  const count = integerOf(text);
  if (count === undefined) throw new InvalidArgumentError(CONCURRENCY_RULE);

  try {
    return concurrencyOf(count);
  } catch (error) {
    if (!(error instanceof ConcurrencyError)) throw error;
    throw new InvalidArgumentError(CONCURRENCY_RULE);
  }
}

/** The `--concurrency <n>` option a command that builds a profile takes; `around` names what runs under it. */
export function concurrencyOption(
  around: string,
): Option<"--concurrency <n>", undefined, undefined, Concurrency> {
  return new Option(
    "--concurrency <n>",
    `how many sandboxes ${around} runs at once, a whole number of 1 or more (default: the host's threads, half under the container fence, at most eight)`,
  ).argParser(concurrencyArgument);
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
