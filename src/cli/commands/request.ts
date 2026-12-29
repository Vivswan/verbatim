// `request`: the request a harness sends at the next turn, printed in the shape asked for: derived, the real
// binary's with --live, with --check the remainder between the two, each difference headed by the step it came
// from where it has one, or with --map where every message of the derived or the live request came from instead of
// the request. --live and --check write the session less what the store refuses and list each dropped path on
// stderr, as `to --drop-unsupported` does.
import { Command, type CommandUnknownOpts, InvalidArgumentError, Option } from "commander";
import {
  type CalendarDay,
  CalendarDayError,
  calendarDay,
  droppedBefore,
  InexactProfileError,
  MissingModelError,
  parseHarnessRef,
  type RequestResult,
  renderRequest,
  request,
  requestCheck,
  requestMap,
  resolveHarness,
  type Turn,
  TurnExitError,
  withDropped,
} from "../../api/index.ts";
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

const SHAPES = ["neutral", "wire", "anthropic", "openai-responses", "openai-chat"] as const;

type Shape = (typeof SHAPES)[number];

// The library states the fact; commander names the flag beside it.
function dateOf(text: string): CalendarDay {
  try {
    return calendarDay(text);
  } catch (error) {
    if (!(error instanceof CalendarDayError)) throw error;
    throw new InvalidArgumentError("a calendar day is YYYY-MM-DD");
  }
}

function line() {
  return new Command("request")
    .summary("the request the harness sends at the next turn")
    .description(
      "Derive the request the harness would send to the model at the next turn, from its profile; --live runs the real binary instead, --check prints what differs between the two, and --map prints where each message came from.",
    )
    .usage("<harness> --atif <file> (--turn <text> | --compact) [options]")
    .addArgument(harnessArgument())
    .optionsGroup("Input:")
    .requiredOption("--atif <file>", "the trajectory so far")
    .option("--turn <text>", "the next user turn")
    .addOption(new Option("--compact", "a compaction in place of a user turn").conflicts("turn"))
    .optionsGroup("Placement:")
    .option("--home <dir>", "the harness's own home (default: its place under --os-home)")
    .option("--os-home <dir>", "HOME as the harness reads it (default: a new temp directory)")
    .option("--workspace <dir>", "the session's cwd (default: a new temp directory)")
    .optionsGroup("Slots:")
    .option("--model <id>", "the model slot (default: the trajectory's)")
    .addOption(
      new Option("--date <YYYY-MM-DD>", "the date slot (default: today)").argParser(dateOf),
    )
    .optionsGroup("Output:")
    .addOption(
      new Option("--as <shape>", "the request's shape; wire is the body the provider receives")
        .choices(SHAPES)
        .default("neutral"),
    )
    .addOption(
      new Option("--map", "where each message came from, instead of the request").conflicts("as"),
    )
    .addOption(
      new Option(
        "--check",
        "derived against live, each difference headed by its step where it has one; exit 1 on any",
      ).conflicts(["as", "map", "live"]),
    )
    .optionsGroup("Run:")
    .option("--live", "the real binary inside the fence, instead of the derivation")
    .addOption(isolateOption("--live, --check, and the profile built on first use"));
}

type Flags = FlagsOf<typeof line>;

// One of the two, which commander cannot require by itself, so the command raises the usage error as commander
// would; both at once is the conflict commander names.
function turnOf(flags: Flags, command: CommandUnknownOpts): Turn {
  if (flags.turn !== undefined) return { type: "user", text: flags.turn };
  if (flags.compact === true) return { type: "compact" };

  return command.error("one of --turn <text> or --compact is required");
}

// Wire is the body as sent; the other shapes print for reading.
function render(result: RequestResult, shape: Shape): string {
  if (shape === "neutral") return `${JSON.stringify(result.request, null, 2)}\n`;
  if (shape === "wire") return result.body.endsWith("\n") ? result.body : `${result.body}\n`;

  return `${JSON.stringify(renderRequest({ request: result.request, dialect: shape }), null, 2)}\n`;
}

// A live turn that fails is reported under the command's own label, under --check as under --live.
function withFlag(error: unknown): unknown {
  if (error instanceof MissingModelError) return new Error(`${error.message}; pass --model <id>`);
  if (error instanceof InexactProfileError) return new Error(`${error.message}; run with --live`);
  if (error instanceof TurnExitError) {
    return withDropped(new Error(`request --live: ${error.detail}`), droppedBefore(error));
  }

  return error;
}

// Commander has read the whole line and named any wrong flag or conflict; the turn is the one rule it cannot hold,
// so it is checked first, then the harness settles, and only then is anything read, built, or run.
async function runRequest(
  text: string,
  flags: Flags,
  command: CommandUnknownOpts,
): Promise<number> {
  const turn = turnOf(flags, command);
  const harness = await resolveHarness({ harness: parseHarnessRef(text) });
  const options = {
    harness,
    atif: flags.atif,
    turn,
    home: flags.home,
    osHome: flags.osHome,
    workspace: flags.workspace,
    model: flags.model,
    date: flags.date,
    isolate: flags.isolate,
    notice,
  };
  try {
    if (flags.check === true) {
      const remainder = await requestCheck(options);
      reportDropped(labelOf(command), remainder.dropped);
      process.stdout.write(remainder.report);

      return remainder.entries.length === 0 ? EXIT_OK : EXIT_DRIFT;
    }

    const live = flags.live === true;
    if (flags.map === true) {
      const map = await requestMap({ ...options, live });
      reportDropped(labelOf(command), map.dropped);
      process.stdout.write(map.report);

      return EXIT_OK;
    }

    const result = await request({ ...options, live });
    reportDropped(labelOf(command), result.dropped);
    process.stdout.write(render(result, flags.as));

    return EXIT_OK;
  } catch (error) {
    throw withFlag(error);
  }
}

/** The `request` command: print the next request, derived or live, the map of where its messages came from, or the diff between the two. */
export function requestCommand(): CommandUnknownOpts {
  const command = line();

  return command.action(action(command, runRequest));
}
