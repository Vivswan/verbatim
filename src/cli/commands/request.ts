// `request`: the request a harness sends at the next turn, printed in the shape asked for: derived, the real
// binary's with --live, with --check the remainder between the two, each difference headed by the step it came
// from, or with --map where every message of the derived or the live request came from instead of the request.
// --live and --check write the session less what the store refuses and list each dropped path on stderr, as
// `to --drop-unsupported` does.
import { parseArgs } from "node:util";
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
import { EXIT_DRIFT, EXIT_OK } from "../app/records.ts";
import { fenceChoice, ISOLATE_OPTION, notice, reportDropped, runCommand } from "../app/util.ts";

const USAGE =
  "usage: verbatim request <harness>[@<version>] --atif <file> (--turn <text> | --compact) [--home <dir>] [--os-home <dir>] [--workspace <dir>] [--model <id>] [--date <YYYY-MM-DD>] [--as <shape> | --map] [--check | --live] [--isolate <fence>]";
const SHAPES = ["neutral", "wire", "anthropic", "openai-responses", "openai-chat"] as const;
const OPTIONS = {
  atif: { type: "string" },
  turn: { type: "string" },
  compact: { type: "boolean" },
  home: { type: "string" },
  "os-home": { type: "string" },
  workspace: { type: "string" },
  model: { type: "string" },
  date: { type: "string" },
  as: { type: "string" },
  map: { type: "boolean" },
  check: { type: "boolean" },
  live: { type: "boolean" },
  ...ISOLATE_OPTION,
} as const;

type Shape = (typeof SHAPES)[number];

/** What a request prints as: the request in a shape, or the map of where its messages came from. */
type Output = { readonly kind: "request"; readonly shape: Shape } | { readonly kind: "map" };

function shapeOf(value: string): Shape {
  const found = SHAPES.find((shape) => shape === value);
  if (found === undefined) throw new Error(`--as takes one of ${SHAPES.join(", ")}, not ${value}`);

  return found;
}

function outputOf(as: string | undefined, map: boolean | undefined): Output {
  if (map === true && as !== undefined) {
    throw new Error("--map prints the mapping, not a request; drop --as");
  }
  if (map === true) return { kind: "map" };

  return { kind: "request", shape: shapeOf(as ?? "neutral") };
}

function turnOf(text: string | undefined, compact: boolean | undefined): Turn {
  if (text !== undefined && compact !== true) return { type: "user", text };
  if (text === undefined && compact === true) return { type: "compact" };

  throw new Error(`one of --turn <text> or --compact; ${USAGE}`);
}

// Wire is the body as sent; the other shapes print for reading.
function render(result: RequestResult, shape: Shape): string {
  if (shape === "neutral") return `${JSON.stringify(result.request, null, 2)}\n`;
  if (shape === "wire") return result.body.endsWith("\n") ? result.body : `${result.body}\n`;

  return `${JSON.stringify(renderRequest({ request: result.request, dialect: shape }), null, 2)}\n`;
}

// The usage line and the conflicts between --check and the flags of a printed request, before anything runs.
function referenceOf(
  positionals: readonly string[],
  values: {
    readonly check?: boolean;
    readonly live?: boolean;
    readonly as?: string;
    readonly map?: boolean;
  },
): string {
  const [name, ...extra] = positionals;
  if (name === undefined || extra.length > 0) throw new Error(USAGE);
  if (values.check === true && values.live === true)
    throw new Error("--check runs both; drop --live");
  if (values.check === true && values.as !== undefined) {
    throw new Error("--check prints the remainder, not a request; drop --as");
  }
  if (values.check === true && values.map === true) {
    throw new Error("--check names the step beside each difference itself; drop --map");
  }

  return name;
}

// The library states the fact; the flag that answers it is the command's to name.
function dateOf(text: string): CalendarDay {
  try {
    return calendarDay(text);
  } catch (error) {
    if (!(error instanceof CalendarDayError)) throw error;
    throw new Error(`--date takes a calendar day as YYYY-MM-DD, not ${error.text}`);
  }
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

/** Print the next request, derived or live, the map of where its messages came from, or the diff between the two. */
export async function runRequest(args: readonly string[]): Promise<number> {
  return runCommand("request", async () => {
    const { values, positionals } = parseArgs({
      args: [...args],
      options: OPTIONS,
      strict: true,
      allowPositionals: true,
    });
    const name = referenceOf(positionals, values);

    // The reference settles first, then every flag is parsed in the order the command always had (the fence, the
    // date, the turn, the shape), and only then is anything read, built, or run: an unknown harness is named before
    // a wrong flag, and a wrong flag before a missing file or profile.
    const harness = await resolveHarness({ harness: parseHarnessRef(name) });
    const isolate = fenceChoice(values.isolate);
    if (values.atif === undefined) throw new Error(USAGE);
    const date = values.date === undefined ? undefined : dateOf(values.date);
    const turn = turnOf(values.turn, values.compact);
    const output = outputOf(values.as, values.map);
    const options = {
      harness,
      atif: values.atif,
      turn,
      home: values.home,
      osHome: values["os-home"],
      workspace: values.workspace,
      model: values.model,
      date,
      isolate,
      notice,
    };
    try {
      if (values.check === true) {
        const remainder = await requestCheck(options);
        reportDropped("request", remainder.dropped);
        process.stdout.write(remainder.report);

        return remainder.entries.length === 0 ? EXIT_OK : EXIT_DRIFT;
      }

      const live = values.live === true;
      if (output.kind === "map") {
        const map = await requestMap({ ...options, live });
        reportDropped("request", map.dropped);
        process.stdout.write(map.report);

        return EXIT_OK;
      }

      const result = await request({ ...options, live });
      reportDropped("request", result.dropped);
      process.stdout.write(render(result, output.shape));

      return EXIT_OK;
    } catch (error) {
      throw withFlag(error);
    }
  });
}
