// `request`: the request a harness sends at the next turn. Derived clones the profile and fills the slots, allowed
// only when the profile is exact; `--live` runs the real binary in the sandbox on the written session; `--check`
// runs both and prints what remains.
import { parseArgs } from "node:util";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { modelOf } from "../atif/model.ts";
import { readAtifFile } from "../atif/read.ts";
import type { Placement, SessionDocument, Turn } from "../harnesses/records.ts";
import { printHarnessRef } from "../harnesses/records.ts";
import { fetchForFence } from "../profile/build.ts";
import { compareRequests } from "../profile/compare.ts";
import { runTurn, SUMMARY_TURN } from "../profile/probe/run.ts";
import type { Profile } from "../profile/records.ts";
import {
  fillProfile,
  fillPrompt,
  localDate,
  rendererOf,
  type SlotValues,
  slotValues,
} from "../profile/slots.ts";
import { DIALECTS } from "../request/dialects/dialects.ts";
import type { Request } from "../request/records.ts";
import { openSandbox } from "../sandbox/run.ts";
import { EXIT_DRIFT, EXIT_OK } from "./records.ts";
import {
  fenceChoice,
  heldBinary,
  ISOLATE_OPTION,
  notice,
  placementFiles,
  placementOf,
  profileFor,
  type ResolvedHarness,
  resolveHarness,
  runCommand,
  sessionOf,
} from "./util.ts";

const USAGE =
  "usage: verbatim request <harness>[@<version>] --atif <file> (--turn <text> | --compact) [--home <dir>] [--workspace <dir>] [--model <id>] [--date <YYYY-MM-DD>] [--as <shape>] [--check | --live] [--isolate <fence>]";
const SHAPES = ["neutral", "wire", "anthropic", "openai-responses", "openai-chat"] as const;
const OPTIONS = {
  atif: { type: "string" },
  turn: { type: "string" },
  compact: { type: "boolean" },
  home: { type: "string" },
  workspace: { type: "string" },
  model: { type: "string" },
  date: { type: "string" },
  as: { type: "string" },
  check: { type: "boolean" },
  live: { type: "boolean" },
  ...ISOLATE_OPTION,
} as const;
// ajv-formats' full date format: four-digit year, the month's length, leap years.
const isCalendarDay = addFormats(new Ajv2020()).compile({ type: "string", format: "date" });

type Shape = (typeof SHAPES)[number];

interface Settings {
  readonly session: SessionDocument;
  readonly turn: Turn;
  readonly shape: Shape;
  readonly model: string;
  readonly date: string;
  readonly home: string | undefined;
  readonly workspace: string | undefined;
}

function shapeOf(value: string): Shape {
  const found = SHAPES.find((shape) => shape === value);
  if (found === undefined) throw new Error(`--as takes one of ${SHAPES.join(", ")}, not ${value}`);

  return found;
}

function turnOf(text: string | undefined, compact: boolean | undefined): Turn {
  if (text !== undefined && compact !== true) return { type: "user", text };
  if (text === undefined && compact === true) return { type: "compact" };

  throw new Error(`one of --turn <text> or --compact; ${USAGE}`);
}

function settingsOf(values: Record<string, string | boolean | undefined>): Settings {
  if (typeof values.atif !== "string") throw new Error(USAGE);
  const session = sessionOf(readAtifFile(values.atif));
  const model = typeof values.model === "string" ? values.model : modelOf(session.trajectory);
  if (model === undefined) throw new Error("the trajectory names no model; pass --model <id>");

  const date = typeof values.date === "string" ? values.date : localDate();
  if (!isCalendarDay(date)) {
    throw new Error(`--date takes a calendar day as YYYY-MM-DD, not ${date}`);
  }

  return {
    session,
    turn: turnOf(
      typeof values.turn === "string" ? values.turn : undefined,
      values.compact === true,
    ),
    shape: shapeOf(typeof values.as === "string" ? values.as : "neutral"),
    model,
    date,
    home: typeof values.home === "string" ? values.home : undefined,
    workspace: typeof values.workspace === "string" ? values.workspace : undefined,
  };
}

function valuesIn(placement: Placement, settings: Settings): SlotValues {
  return slotValues({ ...placement, model: settings.model, date: settings.date, env: process.env });
}

// The plug-in is handed the profile with its measured fields filled, so what it clones is filled and the document's
// own words, which may spell a marker, are never touched.
function derive(
  resolved: ResolvedHarness,
  profile: Profile,
  settings: Settings,
  placement: Placement,
): Request {
  const values = valuesIn(placement, settings);
  const filled = fillProfile(profile, values, rendererOf(resolved.plugin));

  return resolved.plugin.deriveRequest(settings.session, filled, settings.turn, placement, values);
}

function refuseInexact(resolved: ResolvedHarness, profile: Profile): void {
  if (profile.derived_exact) return;
  const kinds = [...new Set(profile.gaps.open.map((gap) => gap.kind))].join(", ");

  throw new Error(
    `the derived request is off for ${printHarnessRef(resolved.harness)}: open gaps ${kinds}; run with --live`,
  );
}

// Wire is the body as sent: the live bytes, or the derived request rendered compact through the plug-in's
// dialect; the other shapes print for reading.
function render(
  request: Request,
  shape: Shape,
  resolved: ResolvedHarness,
  raw: string | undefined,
): string {
  if (shape === "neutral") return `${JSON.stringify(request, null, 2)}\n`;
  if (shape === "wire") {
    const body = raw ?? JSON.stringify(DIALECTS[resolved.plugin.dialect].render(request));
    return body.endsWith("\n") ? body : `${body}\n`;
  }

  return `${JSON.stringify(DIALECTS[shape].render(request), null, 2)}\n`;
}

// The live run: the session written into the sandbox's home, one turn taken, the first scripted call kept. The
// binary and the sandbox go on the caller's stack, so a comparison that follows reads the placement the turn ran in.
async function captureLive(
  resolved: ResolvedHarness,
  profile: Profile,
  settings: Settings,
  fence: ReturnType<typeof fenceChoice>,
  stack: AsyncDisposableStack,
): Promise<{ live: { request: Request; body: string }; placement: Placement }> {
  await fetchForFence(fence, notice);
  const binary = stack.use(await heldBinary(resolved));
  const files = [
    ...(await placementFiles(settings.home, "home")),
    ...(await placementFiles(settings.workspace, "workspace")),
  ];
  const sandbox = stack.use(
    await openSandbox({
      harness: resolved.plugin,
      binary,
      model: settings.model,
      files: () => files,
      env: {},
      fence,
      notice,
    }),
  );
  const placement = { home: sandbox.home, workspace: sandbox.workspace };
  const written = await resolved.plugin.session.write(settings.session, profile, placement);
  const outcome = await runTurn(
    sandbox,
    settings.turn,
    written.sessionId,
    [SUMMARY_TURN],
    "request --live",
  );
  const first = outcome.calls[0];
  if (first === undefined) {
    throw new Error(`the harness made no model call for this ${settings.turn.type} turn`);
  }

  return { live: { request: first.request, body: first.body }, placement };
}

// --check: both paths in the placement the live turn ran in, and what remains between them. One live run is all
// there is here, so no message text is known to vary; the build's two runs are what decide that.
async function checkMode(
  resolved: ResolvedHarness,
  profile: Profile,
  settings: Settings,
  fence: ReturnType<typeof fenceChoice>,
): Promise<number> {
  await using stack = new AsyncDisposableStack();
  const { live, placement } = await captureLive(resolved, profile, settings, fence, stack);
  const derived = derive(resolved, profile, settings, placement);
  const remainder = compareRequests(
    derived,
    live,
    fillPrompt(profile.prompt, valuesIn(placement, settings), rendererOf(resolved.plugin)),
    DIALECTS[resolved.plugin.dialect],
    [],
  );
  process.stdout.write(remainder.report);

  return remainder.entries.length === 0 ? EXIT_OK : EXIT_DRIFT;
}

// --live: the real binary's request, printed in the shape asked for.
async function liveMode(
  resolved: ResolvedHarness,
  profile: Profile,
  settings: Settings,
  fence: ReturnType<typeof fenceChoice>,
): Promise<number> {
  await using stack = new AsyncDisposableStack();
  const { live } = await captureLive(resolved, profile, settings, fence, stack);
  process.stdout.write(render(live.request, settings.shape, resolved, live.body));

  return EXIT_OK;
}

// Derived: allowed only from an exact profile, in the placement given or two empty temp directories.
async function derivedMode(
  resolved: ResolvedHarness,
  profile: Profile,
  settings: Settings,
): Promise<number> {
  refuseInexact(resolved, profile);
  await using placement = await placementOf(settings.home, settings.workspace);
  process.stdout.write(
    render(derive(resolved, profile, settings, placement), settings.shape, resolved, undefined),
  );

  return EXIT_OK;
}

/** Print the next request, derived or live, or the diff between the two. */
export async function runRequest(args: readonly string[]): Promise<number> {
  return runCommand("request", async () => {
    const { values, positionals } = parseArgs({
      args: [...args],
      options: OPTIONS,
      strict: true,
      allowPositionals: true,
    });
    const [name, ...extra] = positionals;
    if (name === undefined || extra.length > 0) throw new Error(USAGE);
    if (values.check === true && values.live === true)
      throw new Error("--check runs both; drop --live");
    if (values.check === true && values.as !== undefined) {
      throw new Error("--check prints the remainder, not a request; drop --as");
    }

    const resolved = await resolveHarness(name);
    const fence = fenceChoice(values.isolate);
    const settings = settingsOf(values);
    const profile = await profileFor(resolved, fence);

    if (values.check === true) return checkMode(resolved, profile, settings, fence);
    if (values.live === true) return liveMode(resolved, profile, settings, fence);

    return derivedMode(resolved, profile, settings);
  });
}
