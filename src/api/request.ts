// `request`: the request a harness sends at the next turn. Derived clones the profile and fills the slots, allowed
// only when the profile is exact; `live` runs the real binary in the sandbox on the written session; `requestCheck`
// runs both and returns what remains between them; `requestMap` returns where every block and message of the
// derived or the live request came from.
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { modelOf, rootTrajectory } from "../atif/document/model.ts";
import { readAtifFile } from "../atif/v2/read.ts";
import type {
  Placement,
  Harness as Plugin,
  SessionDocument,
  Turn,
} from "../harnesses/contract/records.ts";
import { printHarnessRef } from "../harnesses/contract/records.ts";
import { fetchForFence } from "../profile/build/build.ts";
import {
  type Alignment,
  alignRequest,
  compareRequests,
  printMap,
  type Remainder,
} from "../profile/measure/compare.ts";
import {
  fillProfile,
  fillPrompt,
  localDate,
  rendererOf,
  type SlotValues,
  slotValues,
} from "../profile/measure/slots.ts";
import { runTurn, SUMMARY_TURN } from "../profile/probe/runner/run.ts";
import type { Profile } from "../profile/store/records.ts";
import { DIALECTS } from "../request/dialects.ts";
import type { DialectName, HarnessId, Request } from "../request/records.ts";
import type { FenceChoice } from "../sandbox/fence/select/records.ts";
import { openSandbox } from "../sandbox/process/run.ts";
import { messageOf } from "../shared/error.ts";
import type { JsonObject } from "../shared/json.ts";
import { sessionOf } from "./atif.ts";
import {
  harnessId,
  heldBinary,
  type Notice,
  pluginOf,
  profileFor,
  type ResolvedHarness,
  SILENT,
} from "./harnesses.ts";
import { layoutOf, placementLayout, placementOf } from "./placement.ts";

// ajv-formats' full date format: four-digit year, the month's length, leap years.
const isCalendarDay = addFormats(new Ajv2020()).compile({ type: "string", format: "date" });
declare const CALENDAR_DAY: unique symbol;

/** A calendar day as YYYY-MM-DD; `calendarDay` is its only source, so a request never carries a malformed one. */
export type CalendarDay = string & { readonly [CALENDAR_DAY]: true };

/**
 * What a request runs with: the settled harness, the ATIF file, the turn, and the slots the caller fixes. `home` is
 * the harness's own home, `osHome` the HOME it reads its `~/...` paths by, and `workspace` the session's cwd: each
 * read as it is when named; absent, `osHome` and `workspace` are empty temp directories and `home` sits where the
 * plug-in lays it under `osHome`. `model` defaults to the trajectory's, `date` to today's.
 */
export interface RequestOptions {
  readonly harness: ResolvedHarness;
  readonly atif: string;
  readonly turn: Turn;
  readonly home?: string;
  readonly osHome?: string;
  readonly workspace?: string;
  readonly model?: string;
  readonly date?: CalendarDay;
  readonly live?: boolean;
  readonly isolate?: FenceChoice;
  readonly notice?: Notice;
}

/** What a check runs with: a request's inputs; the check runs both paths itself. */
export type RequestCheckOptions = Omit<RequestOptions, "live">;

/** The request: in the neutral shape, and as the wire body, the live bytes or the derived request rendered through the plug-in's dialect. */
export interface RequestResult {
  readonly harness: HarnessId;
  readonly request: Request;
  readonly body: string;
}

/** What a check found for the version it ran for: what remains between derived and live, and the report. */
export interface RequestCheckResult extends Remainder {
  readonly harness: HarnessId;
}

/** What a map runs with: a request's inputs; `live` maps the real binary's request, else the derived one. */
export type RequestMapOptions = RequestOptions;

/** Where every system block and message of the request came from: the alignment, and the rows a reader scans. */
export interface RequestMapResult {
  readonly harness: HarnessId;
  readonly alignment: Alignment;
  readonly report: string;
}

/** A neutral request and the provider shape to render it in. */
export interface RenderRequestOptions {
  readonly request: Request;
  readonly dialect: DialectName;
}

interface Settings {
  readonly session: SessionDocument;
  readonly turn: Turn;
  readonly model: string;
  readonly date: string;
  readonly home: string | undefined;
  readonly osHome: string | undefined;
  readonly workspace: string | undefined;
}

/** What both paths run with, settled before either runs: the harness and its plug-in, the profile, the inputs. */
interface Prepared {
  readonly resolved: ResolvedHarness;
  readonly plugin: Plugin;
  readonly profile: Profile;
  readonly settings: Settings;
  readonly fence: FenceChoice;
  readonly notice: Notice;
}

interface Live {
  readonly request: Request;
  readonly body: string;
}

interface Captured {
  readonly live: Live;
  readonly placement: Placement;
}

/** What a map aligns: the request, and for a live one the derived request it is read through, where there is one. */
interface Mapped {
  readonly request: Request;
  readonly reference: Request | undefined;
}

/** The text is not a day of the calendar as YYYY-MM-DD; `text` is what was given. */
export class CalendarDayError extends Error {
  readonly text: string;

  constructor(text: string) {
    super(`a calendar day is YYYY-MM-DD, not ${text}`);
    this.name = "CalendarDayError";
    this.text = text;
  }
}

/** The trajectory names no model and `model` was not given; nothing was read past the trajectory. */
export class MissingModelError extends Error {
  constructor() {
    super("the trajectory names no model");
    this.name = "MissingModelError";
  }
}

/**
 * The profile's derivation is inexact, so the derived request would be off; nothing was run. `live` or
 * `requestCheck` reads the real binary instead.
 */
export class InexactProfileError extends Error {
  constructor(harness: string, kinds: readonly string[]) {
    super(`the derived request is off for ${harness}: open gaps ${kinds.join(", ")}`);
    this.name = "InexactProfileError";
  }
}

/**
 * Parse a calendar day, the one way a request's `date` is made.
 *
 * @throws {CalendarDayError} the text is not a day of the calendar as YYYY-MM-DD
 */
export function calendarDay(text: string): CalendarDay {
  if (!isCalendarDay(text)) throw new CalendarDayError(text);

  return text as CalendarDay;
}

function settingsOf(options: RequestCheckOptions): Settings {
  const date = options.date ?? calendarDay(localDate());
  const session = sessionOf(readAtifFile(options.atif));
  // The root is asked for before the model, which a given `model` would pass over.
  rootTrajectory(session.trajectory);
  const model = options.model ?? modelOf(session.trajectory);
  if (model === undefined) throw new MissingModelError();

  return {
    session,
    turn: options.turn,
    model,
    date,
    home: options.home,
    osHome: options.osHome,
    workspace: options.workspace,
  };
}

// The plug-in is looked up first, then the inputs are read, then the profile: an unknown harness is named before a
// fault in the file, and a fault in the file before a missing profile.
async function prepare(options: RequestCheckOptions): Promise<Prepared> {
  const notice = options.notice ?? SILENT;
  const resolved = options.harness;
  const plugin = pluginOf(resolved);
  const fence = options.isolate ?? "auto";
  // The document comes before the profile, so a document with no trajectory is the unwritable error on every
  // path, a missing profile notwithstanding.
  const settings = settingsOf(options);
  const profile = await profileFor(resolved, fence, notice);

  return { resolved, plugin, profile, settings, fence, notice };
}

function valuesIn(placement: Placement, settings: Settings): SlotValues {
  return slotValues({ ...placement, model: settings.model, date: settings.date, env: process.env });
}

// The plug-in is handed the profile with its measured fields filled, so what it clones is filled and the document's
// own words, which may spell a marker, are never touched.
function derive(run: Prepared, placement: Placement): Request {
  const values = valuesIn(placement, run.settings);
  const filled = fillProfile(run.profile, values, rendererOf(run.plugin));

  return run.plugin.deriveRequest(
    run.settings.session,
    filled,
    run.settings.turn,
    placement,
    values,
  );
}

function refuseInexact(run: Prepared): void {
  if (run.profile.derived_exact) return;
  const kinds = [...new Set(run.profile.gaps.open.map((gap) => gap.kind))];

  throw new InexactProfileError(printHarnessRef(run.resolved), kinds);
}

// The live run: the caller's placement laid into the sandbox (the workspace whole, under the homes only what the
// plug-in reads), the session written into the sandbox's home, one turn taken, the first scripted call kept. The
// binary and the sandbox go on the caller's stack, so a comparison that follows reads the placement the turn ran in.
// A harness home the caller named apart from its default place is laid apart from the OS home, as the caller has
// it, so a file under the OS home's default tree never lands on one of its files.
async function captureLive(run: Prepared, stack: AsyncDisposableStack): Promise<Captured> {
  const { resolved, plugin, profile, settings, fence, notice } = run;
  await fetchForFence(fence, notice);
  const binary = stack.use(await heldBinary(resolved, notice));
  const given = stack.use(
    await placementOf(plugin, {
      home: settings.home,
      osHome: settings.osHome,
      workspace: settings.workspace,
    }),
  );
  const files = await placementLayout(plugin, given);
  const sandbox = stack.use(
    await openSandbox({
      harness: plugin,
      homeLayout: layoutOf(plugin, given),
      binary,
      model: settings.model,
      files,
      env: {},
      fence,
      notice,
    }),
  );
  const placement: Placement = {
    home: sandbox.home,
    osHome: sandbox.osHome,
    workspace: sandbox.workspace,
  };
  const written = await plugin.session.write(settings.session, profile, placement);
  const outcome = await runTurn(
    sandbox,
    settings.turn,
    written.sessionId,
    [SUMMARY_TURN],
    "the live request",
  );
  const first = outcome.calls[0];
  if (first === undefined) {
    throw new Error(`the harness made no model call for this ${settings.turn.type} turn`);
  }

  return { live: { request: first.request, body: first.body }, placement };
}

async function liveRequest(run: Prepared): Promise<RequestResult> {
  await using stack = new AsyncDisposableStack();
  const { live } = await captureLive(run, stack);

  return { harness: harnessId(run.resolved), ...live };
}

// Derived: allowed only from an exact profile, in the placement given, the rest of it empty temp directories; the
// body is the request rendered compact through the plug-in's dialect, as the harness would send it.
async function derivedRequest(run: Prepared): Promise<RequestResult> {
  refuseInexact(run);
  await using placement = await placementOf(run.plugin, {
    home: run.settings.home,
    osHome: run.settings.osHome,
    workspace: run.settings.workspace,
  });
  const request = derive(run, placement);

  return {
    harness: harnessId(run.resolved),
    request,
    body: JSON.stringify(DIALECTS[run.plugin.dialect].render(request)),
  };
}

/**
 * The request the harness sends at the turn, derived from the profile or, with `live`, captured from the real binary.
 *
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {MissingModelError} the trajectory names no model and `model` was not given
 * @throws {InexactProfileError} derived, and the profile's derivation is inexact
 * @throws {UnwritableDocumentError} the document holds no trajectory
 * @throws {TurnExitError} the live turn exited non-zero
 * @throws {Error} the harness names no plug-in, the profile is missing, or the live turn made no model call
 */
export async function request(options: RequestOptions): Promise<RequestResult> {
  const run = await prepare(options);

  return options.live === true ? liveRequest(run) : derivedRequest(run);
}

// The derived request for the placement a live turn ran in, as the reference a live map reads; a derive the
// plug-in refuses leaves the live request to its calls and its order, and says so. (An inexact profile is no
// refusal here: a derive that is off still pairs with the live request while the two hold as many messages and
// system blocks, message for message where they agree in side and calls.)
function referenceFor(run: Prepared, placement: Placement): Request | undefined {
  try {
    return derive(run, placement);
  } catch (error) {
    run.notice(
      `the derived request could not be built, so the live one is mapped by its calls and its order: ${messageOf(error)}`,
    );

    return undefined;
  }
}

// The real binary's request, and the derived one for the same placement where the plug-in builds it.
async function liveMapped(run: Prepared): Promise<Mapped> {
  await using stack = new AsyncDisposableStack();
  const { live, placement } = await captureLive(run, stack);

  return { request: live.request, reference: referenceFor(run, placement) };
}

/**
 * Where each system block and message of the request came from: the derived request's by the origins its derive
 * wrote on it; with `live` the real binary's, through the derived request for the same placement while the two hold
 * as many messages and system blocks, message for message where the two agree in side and calls, else by the
 * action ids it carries and its order. With `live`, a derived request the plug-in cannot build is no error:
 * `notice` says so and the live request is mapped by its calls and its order.
 *
 * @throws as `request`
 */
export async function requestMap(options: RequestMapOptions): Promise<RequestMapResult> {
  const run = await prepare(options);
  const mapped: Mapped =
    options.live === true
      ? await liveMapped(run)
      : { request: (await derivedRequest(run)).request, reference: undefined };
  const alignment = alignRequest(
    mapped.request,
    rootTrajectory(run.settings.session.trajectory),
    mapped.reference,
  );

  return {
    harness: harnessId(run.resolved),
    alignment,
    report: printMap(alignment),
  };
}

/**
 * Both paths in the placement the live turn ran in, and what remains between them. One live run is all there is
 * here, so no message text is known to vary; the build's two runs are what decide that.
 *
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {MissingModelError} the trajectory names no model and `model` was not given
 * @throws {UnwritableDocumentError} the document holds no trajectory
 * @throws {TurnExitError} the live turn exited non-zero
 * @throws {Error} as `request` with `live`
 */
export async function requestCheck(options: RequestCheckOptions): Promise<RequestCheckResult> {
  const run = await prepare(options);

  await using stack = new AsyncDisposableStack();
  const { live, placement } = await captureLive(run, stack);
  const derived = derive(run, placement);
  const remainder = compareRequests(
    derived,
    live,
    fillPrompt(run.profile.prompt, valuesIn(placement, run.settings), rendererOf(run.plugin)),
    DIALECTS[run.plugin.dialect],
    [],
    alignRequest(derived, rootTrajectory(run.settings.session.trajectory)),
  );

  return { harness: harnessId(run.resolved), ...remainder };
}

/** The request in a provider's wire shape. */
export function renderRequest({ request, dialect }: RenderRequestOptions): JsonObject {
  return DIALECTS[dialect].render(request);
}
