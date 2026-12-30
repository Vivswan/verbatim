// `request`: the request a harness sends at the next turn. Every path takes the trajectory as the store writes it,
// a field the store cannot carry refused by path, or dropped and listed with `dropUnsupported`, as `to` does.
//
// Derived clones the profile and fills the slots, under an exact profile alone; `live` runs the real binary in the
// sandbox on the written session; `requestCheck` runs both and returns what remains between them; `requestMap`
// returns where every block and message of either request came from.
//
// The derive numbers steps and parts on the document as written; every coordinate a caller reads, a refusal's path
// included, is mapped back to the caller's document.
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import {
  modelOf,
  rootTrajectory,
  stepIdAt,
  UnwritableDocumentError,
} from "../atif/document/model.ts";
import type { AtifTrajectory } from "../atif/document/records.ts";
import { readAtifFile } from "../atif/v2/read.ts";
import type { FieldKey, Removed } from "../harnesses/contract/paths.ts";
import {
  documentKeys,
  keysBeforeRemoval,
  pathBeforeRemoval,
  stripFields,
} from "../harnesses/contract/paths.ts";
import type {
  DroppedWrite,
  Placement,
  Harness as Plugin,
  SessionDocument,
  Turn,
  UnsupportedField,
} from "../harnesses/contract/records.ts";
import {
  printHarnessRef,
  refusalOf,
  UnsupportedFieldsError,
  withDropped,
  writeSession,
} from "../harnesses/contract/records.ts";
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
import { DIALECTS, reparsed } from "../request/dialects.ts";
import {
  type DialectName,
  type HarnessId,
  type Origin,
  originsOf,
  type Request,
  withOrigins,
} from "../request/records.ts";
import { translate } from "../request/translate.ts";
import { onOneLine } from "../sandbox/fence/select/plan.ts";
import type { FenceChoice } from "../sandbox/fence/select/records.ts";
import { sandboxPlacement } from "../sandbox/process/home.ts";
import { openSandbox, type Sandbox } from "../sandbox/process/run.ts";
import { messageOf } from "../shared/error.ts";
import type { JsonObject } from "../shared/json.ts";
import { tempRoot } from "../shared/temp.ts";
import { sessionOf } from "./atif.ts";
import {
  harnessId,
  heldBinary,
  type Notice,
  namedProvider,
  pluginOf,
  profileFor,
  type ResolvedHarness,
  SILENT,
} from "./harnesses.ts";
import { layoutOf, placementLayout, placementOf } from "./placement.ts";
import { workspaceOf } from "./to.ts";

// ajv-formats' full date format: four-digit year, the month's length, leap years.
const isCalendarDay = addFormats(new Ajv2020()).compile({ type: "string", format: "date" });
declare const CALENDAR_DAY: unique symbol;

/** A calendar day as YYYY-MM-DD; `calendarDay` is its only source, so a request never carries a malformed one. */
export type CalendarDay = string & { readonly [CALENDAR_DAY]: true };

/**
 * What every request runs with: the settled harness, the ATIF file, the turn, and the placement and slots the
 * caller fixes. `home` is the harness's own home, `osHome` the HOME it reads its `~/...` paths by, and `workspace`
 * where the workspace's files come from, the session's cwd being the trajectory's recorded one, else that
 * directory: each read as it is when named; absent, `osHome` and `workspace` are empty temp directories and `home`
 * sits where the plug-in lays it under `osHome`. `model` defaults to the trajectory's. `dropUnsupported`
 * drops the fields the harness's store cannot carry, as `to` does; without it such a field is refused by path.
 */
export interface RequestInputs {
  readonly harness: ResolvedHarness;
  readonly atif: string;
  readonly turn: Turn;
  readonly home?: string;
  readonly osHome?: string;
  readonly workspace?: string;
  readonly model?: string;
  readonly dropUnsupported?: boolean;
  readonly isolate?: FenceChoice;
  readonly notice?: Notice;
}

/** A derived request's inputs: the date slot is the caller's to fix, today's by default. */
export interface DerivedRequestOptions extends RequestInputs {
  readonly live?: false;
  readonly date?: CalendarDay;
}

/** A live request's inputs: the real binary keeps its own clock, so it takes no date. */
export interface LiveRequestOptions extends RequestInputs {
  readonly live: true;
  readonly date?: never;
}

/** What a request runs with: derived from the profile, or with `live` captured from the real binary. */
export type RequestOptions = DerivedRequestOptions | LiveRequestOptions;

/** What a check runs with: the inputs both paths share; the live side keeps its clock, so the derived side takes today. */
export interface RequestCheckOptions extends RequestInputs {
  readonly date?: never;
}

/**
 * The request: in the neutral shape, and as the wire body, the live bytes or the derived request rendered through
 * the plug-in's dialect; `dropped` is what the write dropped, as `to` lists it.
 */
export interface RequestResult {
  readonly harness: HarnessId;
  readonly request: Request;
  readonly body: string;
  readonly dropped: readonly UnsupportedField[];
}

/** What a check found for the version it ran for: what remains between derived and live, the report, and what the write dropped. */
export interface RequestCheckResult extends Remainder {
  readonly harness: HarnessId;
  readonly dropped: readonly UnsupportedField[];
}

/** What a map runs with: a request's inputs; `live` maps the real binary's request, else the derived one. */
export type RequestMapOptions = RequestOptions;

/** Where every system block and message of the request came from: the alignment, and the rows a reader scans. `dropped` is what the write dropped, as `request` lists it. */
export interface RequestMapResult {
  readonly harness: HarnessId;
  readonly alignment: Alignment;
  readonly report: string;
  readonly dropped: readonly UnsupportedField[];
}

/**
 * A neutral request and the provider shape to render it in; where the shape is not the request's own dialect,
 * `dropUnsupported` drops what the shape has no place for, else such a field is refused by path.
 */
export interface RenderRequestOptions {
  readonly request: Request;
  readonly dialect: DialectName;
  readonly dropUnsupported?: boolean;
}

/** A request rendered in a provider's shape: the body, and the fields of the request the shape could not carry. */
export interface RenderedRequest {
  /** The body in the shape asked for. */
  readonly body: JsonObject;

  /** What the shape has no place for, dropped by path on the request given. */
  readonly dropped: readonly UnsupportedField[];

  /** What the shape carries otherwise than given: a result moved to its call's turn, a call id or tool name respelled. */
  readonly mapped: readonly UnsupportedField[];
}

interface Settings {
  readonly session: SessionDocument;
  readonly turn: Turn;
  readonly model: string;
  readonly date: string;
  readonly home: string | undefined;
  readonly osHome: string | undefined;
  readonly workspace: string | undefined;
  readonly drop: boolean;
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

/** The document as the store writes it, the fields the write dropped, and what its lists lost: a write less its files. */
export type Reduced = Omit<DroppedWrite, "written">;

/** The live capture: the request, the placement it ran in, and the document as its write left it. */
interface Captured {
  readonly live: Live;
  readonly placement: Placement;
  readonly reduced: Reduced;
}

/** A request on the document as written, that document, and for a live request the derived reference it is read through, where there is one. */
export interface Mapped {
  readonly request: Request;
  readonly reference?: Request;
  readonly reduced: Reduced;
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
 * The profile's derivation is inexact, so the derived request would be off; no request is built. `live` or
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

// `date` is a derived request's alone, read by the operation at its boundary, so no other shape carries one in.
async function settingsOf(
  options: RequestInputs,
  date: CalendarDay | undefined,
): Promise<Settings> {
  const day = date ?? calendarDay(localDate());
  const session = sessionOf(await readAtifFile(options.atif));
  // The root is asked for before the model, which a given `model` would pass over; an empty name is none.
  rootTrajectory(session.trajectory);
  const model = (options.model || undefined) ?? modelOf(session.trajectory);
  if (model === undefined) throw new MissingModelError();

  return {
    session,
    turn: options.turn,
    model,
    date: day,
    home: options.home,
    osHome: options.osHome,
    workspace: options.workspace,
    drop: options.dropUnsupported === true,
  };
}

// A derived request's date; a live one takes none, the real binary keeping its own clock.
function dateOf(options: RequestOptions): CalendarDay | undefined {
  return options.live === true ? undefined : options.date;
}

// The cwd the trajectory records, which the session claims as `to` claims it; with none, the workspace claims its
// tree, the caller's directory or the temp one.
function claimOf(settings: Settings): string | undefined {
  const claimed = workspaceOf(settings.workspace, settings.session.trajectory);

  return claimed.source === "trajectory" ? claimed.path : undefined;
}

// The provider the written session names, which the live run resumes under: the trajectory's own where the plug-in
// declares it, read on the document less what the writer's refusal names where a drop removes it (a store with no
// place for the model's record loses `agent.model` whole), so the derive and the live turn read one profile.
function writtenProvider(plugin: Plugin, settings: Settings): string | undefined {
  const trajectory = settings.session.trajectory;
  const target = { home: settings.home ?? "", workspace: settings.workspace ?? "" };
  const refusal = settings.drop
    ? refusalOf(plugin.name, trajectory, (reduced) =>
        plugin.session.walk({ ...settings.session, trajectory: reduced }, target),
      )
    : undefined;
  const written =
    refusal === undefined ? trajectory : stripFields(trajectory, refusal.paths).document;

  return namedProvider(plugin, written);
}

// The plug-in is looked up first, then the inputs are read, then the profile: an unknown harness is named before a
// fault in the file, and a fault in the file before a missing profile.
async function prepare(options: RequestInputs, date?: CalendarDay): Promise<Prepared> {
  const notice = options.notice ?? SILENT;
  const resolved = options.harness;
  const plugin = pluginOf(resolved);
  const fence = options.isolate ?? "auto";
  // The document comes before the profile, so a document with no trajectory is the unwritable error on every
  // path, a missing profile notwithstanding.
  const settings = await settingsOf(options, date);
  const profile = await profileFor(
    resolved,
    settings.model,
    fence,
    notice,
    writtenProvider(plugin, settings),
  );

  return { resolved, plugin, profile, settings, fence, notice };
}

function valuesIn(placement: Placement, settings: Settings): SlotValues {
  return slotValues({ ...placement, model: settings.model, date: settings.date, env: process.env });
}

// The index a translated path holds at `at`; a key of another kind there is the derive's defect, named.
function indexAt(keys: readonly FieldKey[], at: number): number {
  const key = keys[at];
  if (typeof key !== "number") {
    throw new Error(
      `the derived request names ${JSON.stringify(keys)}, which is no place of the document`,
    );
  }

  return key;
}

/**
 * The origin on the caller's document, `given`, of one a derive wrote on the document as `written`, less what the
 * write `removed`: the step and the part are read back through the removals, since a step dropped whole shifts the
 * ids after it, a dropped `first_step_id` restarts them, and a part dropped shifts the parts after it; an origin
 * naming no step is as given.
 */
export function callerOrigin(
  given: AtifTrajectory,
  written: AtifTrajectory,
  removed: Removed,
): (origin: Origin) => Origin {
  const steps = documentKeys(written, "steps");
  const first = stepIdAt(rootTrajectory(written), 0);
  const root = rootTrajectory(given);
  const beforeRemoval = keysBeforeRemoval(removed);

  return (origin) => {
    if (!("step" in origin)) return origin;
    const part = origin.from === "part" ? ["content", origin.part] : [];
    const before = beforeRemoval([...steps, origin.step - first, ...part]);
    const step = stepIdAt(root, indexAt(before, steps.length));

    return origin.from === "part"
      ? { ...origin, step, part: indexAt(before, before.length - 1) }
      : { ...origin, step };
  };
}

// The derived request with its origins in the caller's coordinates, laid back through the pair the derive laid them
// with: what a result carries, since every coordinate a caller reads is the caller's own.
function withCallerOrigins(request: Request, toCaller: (origin: Origin) => Origin): Request {
  const { system, messages, parts } = originsOf(request);

  return withOrigins(request, {
    system,
    messages: messages.map(toCaller),
    parts: parts.map((entry) => ({ ...entry, origin: toCaller(entry.origin) })),
  });
}

// The caller's coordinates, on `given`, for what was derived or aligned on the document as `reduced`.
function callerOf(given: AtifTrajectory, reduced: Reduced): (origin: Origin) => Origin {
  return callerOrigin(given, reduced.document.trajectory, reduced.removed);
}

/**
 * Where the request's blocks and messages came from: aligned on the document as written, the one the request and
 * its reference were derived on (a request with no origins by its calls and its order on that document), then
 * every place read back to the caller's coordinates on `given`; a block or a message placed nowhere stays so. The
 * map and the check share it, so the two agree on the document and translate once.
 */
export function callerAlignmentOf(given: AtifTrajectory, mapped: Mapped): Alignment {
  const { request, reference, reduced } = mapped;
  const aligned = alignRequest(request, rootTrajectory(reduced.document.trajectory), reference);
  const toCaller = callerOf(given, reduced);
  const read = (origin: Origin | undefined) =>
    origin === undefined ? undefined : toCaller(origin);

  return {
    system: aligned.system,
    messages: aligned.messages.map(read),
    parts: aligned.parts.map((parts) => parts.map(read)),
  };
}

/**
 * A refusal a derive raised on the document as `written`, less what the write `removed`, spelled on the caller's
 * document, `given`: a class that carries a path is built again around the caller's spelling of it, read back
 * through the removals as every origin is; a refusal with no path and any other error are as given.
 */
export function callerRefusal(
  given: AtifTrajectory,
  written: AtifTrajectory,
  removed: Removed,
  error: unknown,
): unknown {
  if (error instanceof UnsupportedFieldsError) {
    const toCaller = pathBeforeRemoval(given, written, removed);
    const fields = error.fields.map((field) => ({ ...field, path: toCaller(field.path) }));

    return new UnsupportedFieldsError(error.harness, fields, error.of);
  }

  if (error instanceof UnwritableDocumentError && error.path !== undefined) {
    const path = pathBeforeRemoval(given, written, removed)(error.path);

    return new UnwritableDocumentError(error.why, { harness: error.harness, path });
  }

  return error;
}

// The plug-in is handed the profile with its measured fields filled, so what it clones is filled and the document's
// own words, which may spell a marker, are never touched. The document is the one as written, under every path, so
// the request's origins are in its coordinates, as is every alignment on it, until a result reads them back; a
// refusal the plug-in raises by path is read back here, the one place every derivation passes.
function derive(run: Prepared, reduced: Reduced, placement: Placement): Request {
  const values = valuesIn(placement, run.settings);
  const filled = fillProfile(run.profile, values, rendererOf(run.plugin));
  const { document, removed } = reduced;
  try {
    return run.plugin.deriveRequest(document, filled, run.settings.turn, placement, values);
  } catch (error) {
    throw callerRefusal(run.settings.session.trajectory, document.trajectory, removed, error);
  }
}

function refuseInexact(run: Prepared): void {
  if (run.profile.derived_exact) return;
  const kinds = [...new Set(run.profile.gaps.open.map((gap) => gap.kind))];

  throw new InexactProfileError(printHarnessRef(run.resolved), kinds);
}

// Work after a write that dropped fields: a failure in it carries the drop, as the write's own failure would, so a
// command lists what was dropped before the error.
async function afterDrop<T>(
  dropped: readonly UnsupportedField[],
  work: () => Promise<T>,
): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw withDropped(error, dropped);
  }
}

const ENVIRONMENTS_KEY = "environments";

// Whether a refused path is the cwd the fence was asked for, recorded as a trajectory's first environment's as
// `workspaceOf` reads it, or that environment or the list folded whole around it: the keys name the environments,
// the first one, or its `cwd`, and the first environment records the claim.
function namesRecordedCwd(document: AtifTrajectory, path: string, claim: string): boolean {
  const [, index, record, ...inside] = documentKeys(document, path);
  const recorded = document.trajectories[Number(index)]?.trajectory.environments?.[0]?.cwd;
  if (record !== "trajectory" || inside[0] !== ENVIRONMENTS_KEY || recorded !== claim) return false;

  const [, position, field] = inside;

  return inside.length === 1 || (position === 0 && (inside.length === 2 || field === "cwd"));
}

// The session written for the placement the turn runs in. A fence that could not show the workspace at the claim
// leaves the session claiming the tree, so the store refuses the recorded cwd as `to` would for that path; the
// refusal then says why the claim did not hold, since the fence, not the document, stood in the way. With the drop
// allowed the write drops and lists it as `to` does, the pick's notice having named the fence and the path.
async function writtenFor(
  run: Prepared,
  sandbox: Sandbox,
  placement: Placement,
): Promise<DroppedWrite> {
  const { plugin, settings, profile } = run;
  try {
    return await writeSession(plugin, settings.session, profile, placement, settings.drop);
  } catch (error) {
    const { placing } = sandbox;
    if (placing?.placed !== false || !(error instanceof UnsupportedFieldsError)) throw error;

    const note = onOneLine(
      `the ${sandbox.fence} fence leaves the workspace in the sandbox's own tree, not at ${placing.at}: ${placing.reason}`,
    );
    // A field the store would refuse with the workspace at the claim too (a store that carries no environment at
    // all) is not the fence's doing, so it keeps its own reason alone.
    const atClaim = refusalOf(plugin.name, settings.session.trajectory, (reduced) =>
      plugin.session.walk(
        { ...settings.session, trajectory: reduced },
        { home: placement.home, workspace: placing.at },
      ),
    );
    const unconditional = new Set(atClaim?.paths ?? []);
    throw new UnsupportedFieldsError(
      error.harness,
      error.fields.map((field) =>
        namesRecordedCwd(settings.session.trajectory, field.path, placing.at) &&
        !unconditional.has(field.path)
          ? { ...field, why: `${field.why}; ${note}` }
          : field,
      ),
    );
  }
}

// The live run: the caller's placement laid into the sandbox (the workspace whole, under the homes only what the
// plug-in reads), the session written into the sandbox's home as `to` writes it, one turn taken, the first scripted
// call kept. The binary and the sandbox go on the caller's stack, so a comparison that follows reads the placement
// the turn ran in. A harness home the caller named apart from its default place is laid apart from the OS home, as
// the caller has it, so a file under the OS home's default tree never lands on one of its files. A cwd the
// trajectory records is asked of the sandbox, whose fence shows the laid workspace there when it can.
async function captureLive(run: Prepared, stack: AsyncDisposableStack): Promise<Captured> {
  const { resolved, plugin, settings, fence, notice } = run;
  await fetchForFence(fence, notice);
  const binary = stack.use(await heldBinary(resolved, notice));
  const claim = claimOf(settings);
  const given = stack.use(
    await placementOf(
      plugin,
      { home: settings.home, osHome: settings.osHome, workspace: settings.workspace },
      claim,
    ),
  );
  const files = await placementLayout(plugin, given);
  // The fence is asked for the workspace the session claims when the trajectory records one or the caller named
  // the directory; a temp tree claims nothing, so the run sits in the sandbox's own.
  const asked =
    claim === undefined && settings.workspace === undefined ? undefined : given.workspace;
  const sandbox = stack.use(
    await openSandbox({
      harness: plugin,
      homeLayout: layoutOf(plugin, given),
      binary,
      model: settings.model,
      files,
      fence,
      notice,
      ...(asked === undefined ? {} : { workspaceAt: asked }),
    }),
  );
  const placement = sandboxPlacement(sandbox);
  const { written, ...reduced } = await writtenFor(run, sandbox, placement);
  const { dropped } = reduced;
  const outcome = await afterDrop(dropped, () =>
    runTurn(sandbox, settings.turn, written.sessionId, [SUMMARY_TURN], "the live request"),
  );
  const first = outcome.scriptedCalls[0];
  if (first === undefined) {
    throw withDropped(
      new Error(`the harness made no model call for this ${settings.turn.type} turn`),
      dropped,
    );
  }

  return { live: { request: first.request, body: first.body }, placement, reduced };
}

async function liveRequest(run: Prepared): Promise<RequestResult> {
  await using stack = new AsyncDisposableStack();
  const { live, reduced } = await captureLive(run, stack);

  // The recorder's log is JSON, which a negative zero or a number no double holds does not survive; the body is
  // the bytes the harness sent, so the request is read off it again.
  return {
    harness: harnessId(run.resolved),
    request: reparsed(live.request, live.body),
    body: live.body,
    dropped: reduced.dropped,
  };
}

// The document a derive reads is exactly what `to` writes for `workspace`, the one `workspaceOf` claims: written
// through the one rule into a scratch home that goes at once, since a derived request lays nothing in the
// placement's own home.
async function reducedDocument(run: Prepared, workspace: string): Promise<Reduced> {
  await using stack = new AsyncDisposableStack();
  const scratch = stack.use(tempRoot("verbatim-request-write-")).path;
  const { written: _files, ...reduced } = await writeSession(
    run.plugin,
    run.settings.session,
    run.profile,
    { home: scratch, workspace },
    run.settings.drop,
  );

  return reduced;
}

// Derived: the document as the store writes it, from an exact profile alone (the store's refusal first, an input's
// fault before the profile's), in the placement given, the rest of it empty temp directories.
async function derivedOf(run: Prepared): Promise<Mapped> {
  const { settings } = run;
  await using placement = await placementOf(
    run.plugin,
    { home: settings.home, osHome: settings.osHome, workspace: settings.workspace },
    claimOf(settings),
  );
  // The write is judged against the workspace `to` claims for the same line (the trajectory's recorded cwd, else
  // the directory given as spelled, else the process's), so the two commands refuse and drop alike; the derive's
  // own placement claims the recorded cwd, else its tree, and reads the files under the tree.
  const judged = workspaceOf(settings.workspace, settings.session.trajectory).path;
  const reduced = await reducedDocument(run, judged);
  const request = await afterDrop(reduced.dropped, async () => {
    refuseInexact(run);

    return derive(run, reduced, placement);
  });

  return { request, reduced };
}

// The derived request in the caller's coordinates; the body is the request rendered compact through the plug-in's
// dialect, as the harness would send it.
async function derivedRequest(run: Prepared): Promise<RequestResult> {
  const { request: written, reduced } = await derivedOf(run);
  const request = withCallerOrigins(written, callerOf(run.settings.session.trajectory, reduced));

  return {
    harness: harnessId(run.resolved),
    request,
    body: JSON.stringify(DIALECTS[run.plugin.dialect].render(request)),
    dropped: reduced.dropped,
  };
}

/** The request the harness sends at the turn, derived from the profile or, with `live`, captured from the real binary.
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {MissingModelError} the trajectory names no model and `model` was not given
 * @throws {UnsupportedFieldsError} the store cannot carry a field and `dropUnsupported` is not set; no request is built
 * @throws {InexactProfileError} derived, and the profile's derivation is inexact
 * @throws {UnwritableDocumentError} the document holds no trajectory, no drop makes it writable for the store, or the derive gives no request for a field of it, named by its path on the caller's document
 * @throws {WriteAfterDropError} the write less the fields the writer refused failed
 * @throws {TurnExitError} the live turn exited non-zero
 * @throws {Error} no plug-in, no model call in the live turn, a refusal of a path the document lacks, or no binary to build a profile the cache lacks (MissingProfileError) or holds from other probe suites or slot rules (StaleProfileError)
 */
export async function request(options: RequestOptions): Promise<RequestResult> {
  const run = await prepare(options, dateOf(options));

  return options.live === true ? liveRequest(run) : derivedRequest(run);
}

// The derived request for the placement a live turn ran in and the document as its write left it, as the reference
// a live map reads; a derive the plug-in refuses leaves the live request to its calls and its order, and says so.
// (An inexact profile is no refusal here: a derive that is off still pairs with the live request wherever the two
// hold the same messages.)
function referenceFor(run: Prepared, reduced: Reduced, placement: Placement): Request | undefined {
  try {
    return derive(run, reduced, placement);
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
  const { live, placement, reduced } = await captureLive(run, stack);

  return { request: live.request, reference: referenceFor(run, reduced, placement), reduced };
}

/**
 * Where each system block and message of the request came from: the derived request's by the origins its derive
 * wrote on it; with `live`, the real binary's through the derived request for the same placement, as
 * `alignRequest` pairs the two by sequence (a message the derived request holds nothing for has no step), and by
 * the action ids it carries and its order without one. A derived request the plug-in cannot build is no error:
 * `notice` says so and the live request is mapped by its calls and its order. The alignment reads the document as
 * written, and every place it gives is read back to the caller's coordinates.
 *
 * @throws as `request`
 */
export async function requestMap(options: RequestMapOptions): Promise<RequestMapResult> {
  const run = await prepare(options, dateOf(options));
  const mapped = options.live === true ? await liveMapped(run) : await derivedOf(run);
  const alignment = await afterDrop(mapped.reduced.dropped, async () =>
    callerAlignmentOf(run.settings.session.trajectory, mapped),
  );

  return {
    harness: harnessId(run.resolved),
    alignment,
    report: printMap(alignment),
    dropped: mapped.reduced.dropped,
  };
}

/**
 * Both paths in the placement the live turn ran in, and what remains between them. The one live run measures no
 * variation of its own: the profile's unstable leaves, which the build's two runs measured, are where the plug-in's
 * grammar settles a differing message leaf.
 *
 * @throws as `request` with `live`
 */
export async function requestCheck(options: RequestCheckOptions): Promise<RequestCheckResult> {
  const run = await prepare(options);

  await using stack = new AsyncDisposableStack();
  const { live, placement, reduced } = await captureLive(run, stack);
  const remainder = await afterDrop(reduced.dropped, async () => {
    const derived = derive(run, reduced, placement);

    return compareRequests(
      derived,
      live,
      fillPrompt(run.profile.prompt, valuesIn(placement, run.settings), rendererOf(run.plugin)),
      DIALECTS[run.plugin.dialect],
      { paths: run.profile.unstable_leaves, namer: run.plugin },
      callerAlignmentOf(run.settings.session.trajectory, { request: derived, reduced }),
    );
  });

  return { harness: harnessId(run.resolved), ...remainder, dropped: reduced.dropped };
}

/**
 * The request in a provider's wire shape: its own dialect's as it is; another's in that shape's vocabulary alone,
 * the source's own keys and the parts the shape cannot spell dropped and listed, or refused by path.
 *
 * @throws {UnsupportedFieldsError} the shape has no place for a field of the request and `dropUnsupported` is not set
 * @throws {Error} the shape requires a field the request does not name
 */
export function renderRequest(options: RenderRequestOptions): RenderedRequest {
  const { request, dropped, mapped } = translate(options.request, options.dialect);
  if (dropped.length > 0 && options.dropUnsupported !== true) {
    throw new UnsupportedFieldsError(`the ${options.dialect} shape`, dropped, "the request");
  }

  return { body: DIALECTS[options.dialect].render(request), dropped, mapped };
}
