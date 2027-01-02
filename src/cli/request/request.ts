// `request`: the request a harness sends at the next turn, printed in the shape asked for: derived, the real
// binary's with --live, with --check the remainder between the two, each difference headed by the step it came
// from where it has one, or with --map where every message of the derived or the live request came from instead of
// the request. The neutral shape and a provider's carry the head (the query, the headers) with the body; the wire
// is the body's bytes. Every mode takes the trajectory as the store writes it: a field the store cannot carry is
// refused by path as `to` refuses it, and --drop-unsupported drops exactly those fields and lists each dropped path
// on stderr.
import { Command, type CommandUnknownOpts, InvalidArgumentError, Option } from "commander";
import {
  type CalendarDay,
  CalendarDayError,
  ContinuousLiveError,
  calendarDay,
  droppedBefore,
  ExternalRunError,
  HISTORIES,
  InexactProfileError,
  MissingModelError,
  parseHarnessRef,
  type RequestOptions,
  type RequestResult,
  renderRequest,
  request,
  requestCheck,
  requestMap,
  resolveHarness,
  type Turn,
  TurnExitError,
  type UnsupportedField,
  UnwritableDocumentError,
  withDropped,
} from "../../api/entry/index.ts";
import { labelOf } from "../app/help.ts";
import { EXIT_DRIFT, EXIT_OK } from "../app/records.ts";
import {
  action,
  dropUnsupportedOption,
  type FlagsOf,
  fenceOption,
  harnessArgument,
  notice,
  report,
} from "../app/util.ts";

const SHAPES = ["neutral", "wire", "anthropic", "openai-responses", "openai-chat"] as const;

const LIVE_ADVICE = /\b((?:run with|use) --live)\b/;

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
    .addOption(
      new Option(
        "--history <history>",
        "how the harness met the steps before the turn: resumed, a process opened on the written session at this turn, " +
          "its session-start pieces with the turn (what --live gives); continuous, one process from the first step, " +
          "those pieces with step 1 and at the turn only what a running process adds",
      )
        .choices(HISTORIES)
        .default("resumed"),
    )
    .addOption(dropUnsupportedOption("the store, or the shape asked for"))
    .optionsGroup("Placement:")
    .option("--home <dir>", "the harness's own home (default: its place under --user-home)")
    .option("--user-home <dir>", "HOME as the harness reads it (default: a new temp directory)")
    .option(
      "--workspace <dir>",
      "the directory the workspace's files come from (default: a new temp directory); the session's cwd is the trajectory's recorded one, else this directory, and a live run has the fence show the files there, or refuses",
    )
    .optionsGroup("Slots:")
    .option(
      "--model <id>",
      "the model under test: its profile (built on first use from the version's binary, and rebuilt when the probe suites, slot rules, declared leaves, or derive rules changed since) and the model slot; " +
        "a label the harness shows an id under runs under that id, whose profile serves (GAPS model-labels); " +
        "where the harness spells a model reference <provider>/<id>[#variant], the provider before the first / is the one the request runs under (GAPS wire); " +
        "default: the trajectory's agent.model, else the model of its last step that names one. The recorded model stays the session's history; " +
        "what the harness does with the switch (announce it, refuse it by name, derive under the new string) is its own, as GAPS.md's model-switch rows say",
    )
    .addOption(
      new Option(
        "--date <YYYY-MM-DD>",
        "the date slot (default: today); the real binary keeps its own clock",
      )
        .argParser(dateOf)
        .conflicts(["live", "check"]),
    )
    .optionsGroup("Output:")
    .addOption(
      new Option(
        "--as <shape>",
        "the request's shape; wire is the body the provider receives, a provider's shape its path, query, headers, and body, another provider's shape refuses the harness's own keys and headers unless --drop-unsupported",
      )
        .choices(SHAPES)
        .default("neutral"),
    )
    .addOption(
      new Option("--map", "where each message came from, instead of the request").conflicts("as"),
    )
    .addOption(
      new Option(
        "--check",
        "derived against live: each remaining difference headed by its step where it has one, a leaf the launcher owns named by class; exit 1 on any remaining difference",
      ).conflicts(["as", "map", "live"]),
    )
    .optionsGroup("Run:")
    .option("--live", "the real binary inside the fence, instead of the derivation")
    .option(
      "--keep-session <dir>",
      "with --live, copy the session files the harness left in the sandbox home into this directory, laid as the store lays them under a home, so `from --home <dir>` reads them (made when absent, refused unless empty)",
    )
    .addOption(fenceOption("--live, --check, and the profile built on first use"));
}

type Flags = FlagsOf<typeof line>;

// One of the two, which commander cannot require by itself, so the command raises the usage error as commander
// would; both at once is the conflict commander names.
function turnOf(flags: Flags, command: CommandUnknownOpts): Turn {
  if (flags.turn !== undefined) return { type: "user", text: flags.turn };
  if (flags.compact === true) return { type: "compact" };

  return command.error("one of --turn <text> or --compact is required");
}

// A flag that needs another, which commander cannot hold either (it holds a conflict, and an implied value), so
// the command raises the usage error in commander's words: a kept session is a live run's.
function keptOf(flags: Flags, command: CommandUnknownOpts): string | undefined {
  if (flags.keepSession !== undefined && flags.live !== true) {
    return command.error("option '--keep-session <dir>' needs option '--live'");
  }

  return flags.keepSession;
}

// Wire is the body as sent; the other shapes print for reading, a provider's with where it goes and what rides
// above the body, another provider's less what it has no place for, which the caller lists beside the store's
// drop, under the same flag.
function render(
  result: RequestResult,
  shape: Shape,
  drop: boolean,
): {
  readonly text: string;
  readonly dropped: readonly UnsupportedField[];
  readonly mapped: readonly UnsupportedField[];
} {
  if (shape === "neutral") {
    return { text: `${JSON.stringify(result.request, null, 2)}\n`, dropped: [], mapped: [] };
  }
  if (shape === "wire") {
    const text = result.body.endsWith("\n") ? result.body : `${result.body}\n`;

    return { text, dropped: [], mapped: [] };
  }

  const { path, query, headers, body, dropped, mapped } = renderRequest({
    request: result.request,
    dialect: shape,
    dropUnsupported: drop,
  });

  return { text: `${JSON.stringify({ path, query, headers, body }, null, 2)}\n`, dropped, mapped };
}

// The refusal with the flags named after its live advice, its class kept: a document fault stays one (its exit
// code and its coordinates), a plain Error is rebuilt, and another class stands as given.
function liveAdviceLeaving(error: Error, left: readonly string[]): Error {
  const leaving = (text: string): string =>
    text.replace(LIVE_ADVICE, `$1, without ${left.join(" and ")}`);
  if (error instanceof UnwritableDocumentError) {
    return new UnwritableDocumentError(leaving(error.why), {
      harness: error.harness,
      path: error.path,
    });
  }

  return error.constructor === Error ? new Error(leaving(error.message)) : error;
}

// A live turn that fails is reported under the command's own label, under --check as under --live; a refusal
// after a drop keeps the dropped fields, which the action lists first. An inexact profile's hint follows the
// history whose rows are open, the one that ran (a plug-in whose store settles a harness-written session's history
// runs it resumed whatever was asked, its `continuous-history` row), never the flag.
function withFlag(error: unknown, flags: Flags): unknown {
  if (error instanceof MissingModelError) return new Error(`${error.message}; pass --model <id>`);
  // The library refuses the pair in its order: a plug-in that derives the resumed history alone says so first,
  // by its own why; the live constraint comes after, and its way out is the flags to leave behind.
  if (error instanceof ContinuousLiveError) {
    return new Error(`${error.message}; derive it without --live and --check`);
  }
  const left = [
    ...(flags.check === true ? ["--check"] : []),
    ...(flags.date === undefined ? [] : ["--date"]),
    ...(flags.history === "continuous" ? ["--history continuous"] : []),
  ];
  if (error instanceof ExternalRunError) {
    return withDropped(new ExternalRunError(error.run, left), droppedBefore(error));
  }
  if (error instanceof InexactProfileError) {
    let hint =
      left.length === 0 ? "run with --live" : `run with --live, without ${left.join(" and ")}`;
    if (error instanceof InexactProfileError && error.history === "continuous") {
      hint = "run under --history resumed";
    }

    return withDropped(new Error(`${error.message}; ${hint}`), droppedBefore(error));
  }
  if (error instanceof TurnExitError) {
    return withDropped(new Error(`request --live: ${error.detail}`), droppedBefore(error));
  }
  if (left.length > 0 && error instanceof Error && LIVE_ADVICE.test(error.message)) {
    return withDropped(liveAdviceLeaving(error, left), droppedBefore(error));
  }

  return error;
}

// Commander has read the whole line and named any wrong flag or conflict; the turn, and the flag that needs --live,
// are the two rules it cannot hold, so they are checked first, then the harness settles, and only then is anything
// read, built, or run.
async function runRequest(
  text: string,
  flags: Flags,
  command: CommandUnknownOpts,
): Promise<number> {
  const turn = turnOf(flags, command);
  const keepSession = keptOf(flags, command);
  const harness = await resolveHarness({ harness: parseHarnessRef(text) });
  const inputs = {
    harness,
    atif: flags.atif,
    turn,
    home: flags.home,
    userHome: flags.userHome,
    workspace: flags.workspace,
    model: flags.model,
    dropUnsupported: flags.dropUnsupported === true,
    fence: flags.fence,
    notice,
  };
  // --date conflicts with --live, so a live request takes none and a derived one takes the flag's; a kept session
  // is a live run's alone; a live request and a check take the resumed history alone, a derived one the flag's.
  const options: RequestOptions =
    flags.live === true
      ? { ...inputs, live: true, keepSession, history: flags.history }
      : { ...inputs, live: false, date: flags.date, history: flags.history };
  try {
    if (flags.check === true) {
      const remainder = await requestCheck({ ...inputs, history: flags.history });
      report(labelOf(command), "dropped", remainder.dropped);
      process.stdout.write(remainder.report);

      return remainder.entries.length === 0 ? EXIT_OK : EXIT_DRIFT;
    }

    if (flags.map === true) {
      const map = await requestMap(options);
      report(labelOf(command), "dropped", map.dropped);
      process.stdout.write(map.report);

      return EXIT_OK;
    }

    const result = await request(options);
    // The store's drop is listed before the shape's, and before a refusal of the shape, which carries it.
    let rendered: ReturnType<typeof render>;
    try {
      rendered = render(result, flags.as, flags.dropUnsupported === true);
    } catch (error) {
      throw withDropped(error, result.dropped);
    }
    report(labelOf(command), "dropped", result.dropped);
    report(labelOf(command), "dropped", rendered.dropped);
    report(labelOf(command), "mapped", rendered.mapped);
    process.stdout.write(rendered.text);

    return EXIT_OK;
  } catch (error) {
    throw withFlag(error, flags);
  }
}

/** The `request` command: print the next request, derived or live, the map of where its messages came from, or the diff between the two. */
export function requestCommand(): CommandUnknownOpts {
  const command = line();

  return command.action(action(command, runRequest));
}
