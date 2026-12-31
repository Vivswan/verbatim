// `request`: the request a harness sends at the next turn. Every path takes the trajectory as the store writes it,
// a field the store cannot carry refused by path, or dropped and listed with `dropUnsupported`, as `to` does.
//
// Derived clones the profile and fills the slots, under an exact profile alone, and is served only when it offers
// every tool the trajectory's agent declares; `live` runs the real binary in the sandbox on the written session;
// `requestCheck` runs both and returns what remains between them; `requestMap` returns where every block and
// message of either request came from.
//
// The derive numbers steps and parts on the document as written; every coordinate a caller reads, a refusal's path
// included, is mapped back to the caller's document.
import { cp, stat } from "node:fs/promises";
import { join, relative } from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import { difference, escapeRegExp, uniq, uniqBy, xor } from "es-toolkit";
import { quote } from "shlex";
import {
  modelOf,
  rootTrajectory,
  stepIdAt,
  UnwritableDocumentError,
} from "../../atif/document/model.ts";
import type { AtifTrajectory } from "../../atif/document/records.ts";
import type {
  Harness as Plugin,
  RecordedProfiles,
  Reduced,
} from "../../harnesses/contract/harness/harness.ts";
import {
  ExternalRunError,
  InexactProfileError,
  reduceSession,
  withDropped,
  writeSession,
} from "../../harnesses/contract/harness/harness.ts";
import type {
  Placement,
  SessionDocument,
  SessionTarget,
  SlotInputs,
  Turn,
} from "../../harnesses/contract/records/records.ts";
import { printHarnessRef } from "../../harnesses/contract/records/records.ts";
import type { Removed } from "../../harnesses/contract/walk/paths.ts";
import { documentKeys, removalOf } from "../../harnesses/contract/walk/paths.ts";
import type { UnsupportedField } from "../../harnesses/contract/walk/walk.ts";
import { UnsupportedFieldsError } from "../../harnesses/contract/walk/walk.ts";
import { fetchForFence } from "../../profile/build/build.ts";
import {
  type Alignment,
  alignRequest,
  type Checked,
  checkedRequest,
  printMap,
} from "../../profile/measure/compare.ts";
import {
  fillPrompt,
  localDate,
  rendererOf,
  rulesOf,
  type SlotValues,
  slotValues,
} from "../../profile/measure/slots.ts";
import { runTurn, SUMMARY_TURN } from "../../profile/probe/runner/run.ts";
import { modelUnder, openUnder, type Profile } from "../../profile/store/records.ts";
import { DIALECTS, reparsed } from "../../request/dialects.ts";
import {
  type DialectName,
  type HarnessId,
  type Head,
  HISTORIES,
  type History,
  type Origin,
  originsOf,
  type Request,
  type ResultOrders,
  toolNames,
  withOrigins,
} from "../../request/records.ts";
import { translate } from "../../request/translate.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { sandboxPlacement } from "../../sandbox/process/home.ts";
import { layoutOf, placementLayout, placementOf } from "../../sandbox/process/placement.ts";
import type { SlotReading } from "../../sandbox/process/records.ts";
import { openSandbox } from "../../sandbox/process/run.ts";
import { messageOf } from "../../shared/error.ts";
import { freshDirectory, rebased, resolvedDirectory, within } from "../../shared/fs.ts";
import type { FieldKey, JsonObject } from "../../shared/json.ts";
import { osTempDir } from "../../shared/temp.ts";
import {
  type BoundHarness,
  binaryFor,
  bindHarness,
  harnessId,
  type Notice,
  profileFor,
  profilesUnder,
  type ResolvedHarness,
  reducedForProvider,
  SILENT,
  sessionProvider,
} from "../profile/harnesses.ts";
import { sessionOf } from "../session/atif.ts";
import { recordedCwd } from "../session/to.ts";

// ajv-formats' full date format: four-digit year, the month's length, leap years.
const isCalendarDay = addFormats(new Ajv2020()).compile({ type: "string", format: "date" });
// What may stand right before a path in a refusal's words, and what may follow one: a path starts the text or
// follows a character no path holds, and ends at the text's end, a separator, white space, or a sentence's own
// punctuation; a sibling such as `user+2` or a longer prefix such as `/var/tmp/...` is left as it is.
const PATH_LEFT = "(?<![\\w./\\\\+@~%-])";
const PATH_RIGHT = "(?=$|[\\s/\\\\,;:'\"()\\[\\]<>]|\\.(?:\\s|$))";

declare const CALENDAR_DAY: unique symbol;

/** A calendar day as YYYY-MM-DD; `calendarDay` is its only source, so a request never carries a malformed one. */
export type CalendarDay = string & { readonly [CALENDAR_DAY]: true };

/**
 * What every request runs with: the settled harness, the trajectory, the turn, and the placement and slots the
 * caller fixes. `atif` is the trajectory as an ATIF file's path, or as the document
 * `await sessionDocumentOf(await from(options))` gives, read as a file written from it would be.
 *
 * `home` is the harness's own home, `userHome` the HOME it reads its `~/...` paths by, and `workspace` where the
 * workspace's files come from, the session's cwd being the trajectory's recorded one, else that directory: each
 * as the kernel resolves it when named (resolvedDirectory); absent, `userHome` and `workspace` are empty temp
 * directories and `home` sits where the plug-in lays it under `userHome`.
 *
 * `model` defaults to the trajectory's; a label the harness shows one id under (the profile's `model_labels`) runs
 * under that id, and one under several is refused (`AmbiguousLabelError`). `dropUnsupported` drops the fields the
 * harness's store cannot carry, as
 * `to` does; without it such a field is refused by path.
 * `history` says how the harness met the steps that carry none of its rows, `resumed` by default.
 */
export interface RequestInputs {
  readonly harness: ResolvedHarness;
  readonly atif: string | SessionDocument;
  readonly turn: Turn;
  readonly home?: string;
  readonly userHome?: string;
  readonly workspace?: string;
  readonly model?: string;
  readonly dropUnsupported?: boolean;
  readonly fence?: FenceChoice;
  readonly notice?: Notice;
  readonly history?: History;
}

/** A derived request's inputs: the date slot is the caller's to fix, today's by default; it writes no session, so it keeps none. */
export interface DerivedRequestOptions extends RequestInputs {
  readonly live?: false;
  readonly date?: CalendarDay;
  readonly keepSession?: never;
}

/**
 * A live request's inputs: the real binary keeps its own clock, so it takes no date, and it opens the written
 * session at the turn, so it gives the resumed history alone and refuses the continuous one by name
 * (ContinuousLiveError). `keepSession` is a directory the session files the harness left in the sandbox's home are
 * copied into once the request is captured, each at its path under that home, so the directory is a home the store
 * reads; made when absent, refused unless empty.
 */
export interface LiveRequestOptions extends RequestInputs {
  readonly live: true;
  readonly date?: never;
  readonly keepSession?: string;
}

/** What a request runs with: derived from the profile, or with `live` captured from the real binary. */
export type RequestOptions = DerivedRequestOptions | LiveRequestOptions;

/**
 * What a check runs with: the inputs both paths share; the live side keeps its clock, so the derived side takes the day the
 * live call arrived, and gives the resumed history, so the derived side takes that and the continuous one is refused by
 * name (ContinuousLiveError).
 */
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
export interface RequestCheckResult extends Checked {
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

/** A request rendered in a provider's shape: where it goes and what it carries above the body, the body, and the fields of the request the shape could not carry. */
export interface RenderedRequest extends Head {
  /** The shape's path, which the query follows. */
  readonly path: string;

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
  readonly history: History;
  readonly model: string;
  readonly date: string;
  readonly home: string | undefined;
  readonly userHome: string | undefined;
  readonly workspace: string | undefined;
  readonly claim: string | undefined;
  readonly drop: boolean;
  readonly keep: string | undefined;
}

/** What both paths run with, settled before either runs: the harness and its plug-in, the placement, the profile, the inputs; disposed, the placement's scratch roots go. */
interface Prepared extends AsyncDisposable {
  readonly harness: BoundHarness;
  readonly placement: Placement;
  readonly profile: Profile;
  readonly provider: string | undefined;
  /** The provider identity the launch pins: the one the session resolves to where the plug-in resolves it, else the key's. */
  readonly launchProvider: string | undefined;
  /** The caller's homes and workspace, the configuration the session's provider was resolved under. */
  readonly target: SessionTarget & { readonly tree: string };
  readonly settings: Settings;
  readonly fence: FenceChoice;
  readonly notice: Notice;
}

interface Live {
  readonly request: Request;
  readonly body: string;
}

/** The live capture: the request, the day its call arrived (the day the harness printed), the placement it ran in, and the document as its write left it. */
interface Captured {
  readonly live: Live;
  readonly day: CalendarDay;
  readonly placement: Placement;

  readonly reduced: Reduced;

  /** The slot values as read inside the fence where the live turn ran, or the rule's refusal. */
  readonly slots: SlotReading;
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

/** A live run or a check was asked for the continuous history, which the real binary cannot give: it opens the written session at the turn, the resumed history. */
export class ContinuousLiveError extends Error {
  constructor() {
    super(
      "the continuous history has no live request: the real binary opens the written session at the turn, so a live run and a check give the resumed history alone",
    );
    this.name = "ContinuousLiveError";
  }
}

/** The plug-in derives no continuous history; `why` is its own word on what it has not measured. */
export class ContinuousHistoryError extends Error {
  constructor(harness: string, why: string) {
    super(`${harness} derives the resumed history alone: ${why}`);
    this.name = "ContinuousHistoryError";
  }
}

/** Which list a derived request that omits declared tools served: the profile's own under the model string (`profile`), or one the derive built apart from it (`derive`: the session's own, or a list less a tool the placement's settings deny). */
export type MissingToolsSource = "profile" | "derive";

/**
 * The derived request omits tools the trajectory's agent declares, so a reference to one would reach the provider
 * with nothing defining it; no request is served. `source` says whether the omitting list is the profile's own under
 * the model string or one the derive built apart from it. `live` runs the real binary with its own tool list.
 */
export class MissingToolsError extends Error {
  readonly tools: readonly string[];
  readonly source: MissingToolsSource;

  constructor(
    harness: string,
    model: string,
    tools: readonly string[],
    source: MissingToolsSource,
  ) {
    const count = tools.length === 1 ? "a tool" : `${tools.length} tools`;
    const names = tools.join(", ");
    super(
      source === "profile"
        ? `the profile for ${harness} under ${model} lacks ${count} the trajectory's agent declares, so the derived request omits ${tools.length === 1 ? "it" : "them"}: ${names}`
        : `the derived request for ${harness} under ${model} omits ${count} the trajectory's agent declares: ${names}`,
    );
    this.name = "MissingToolsError";
    this.tools = tools;
    this.source = source;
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

// A root the caller named, as the kernel resolves it (resolvedDirectory), so the placement, the store's judgment of
// the document, and the walk's target name the one directory the spelling reaches; nothing for none named.
function resolvedRoot(given: string | undefined, root: string): string | undefined {
  if (given === undefined) return undefined;

  return resolvedDirectory(given, `name a ${root} whose resolved path is UTF-8`);
}

// The history the plug-in composes the document under: the asked one, or the one its rows settle (a session the
// harness wrote is met by its rows whatever was asked), so the gate reads the rows of the history that runs. Read
// off the document as the derive gets it, after the write judged it and dropped what the store has no place for,
// since the plug-in reads its own records there and a foreign document's are not its shape.
function effectiveHistory(plugin: Plugin, session: SessionDocument, asked: History): History {
  const { continuousHistory } = plugin;

  return continuousHistory.derived ? continuousHistory.history(session, asked) : "resumed";
}

// The history a derive on the written document runs under: the asked one as the plug-in settles it on that document.
function historyOf(run: Prepared, reduced: Reduced): History {
  return effectiveHistory(run.harness.plugin, reduced.document, run.settings.history);
}

// The history asked for, held to the two there are: a spelling outside them (a caller past the types) is refused
// by name, so the gate and the derive never meet a value they match no rows of.
function historyAsked(options: RequestInputs): History {
  const history = options.history ?? "resumed";
  if (!HISTORIES.includes(history)) {
    throw new Error(`a history is one of ${HISTORIES.join(", ")}, not ${JSON.stringify(history)}`);
  }

  return history;
}

// `date` is a derived request's alone and `keep` a live one's, each read by the operation at its boundary, so no
// other shape carries them in; the kept directory is made once the placement has accepted the roots (prepare).
async function settingsOf(
  options: RequestInputs,
  date: CalendarDay | undefined,
  keep: string | undefined,
): Promise<Settings> {
  const day = date ?? calendarDay(localDate());
  const session = await sessionOf(options.atif);
  // An empty model name is none.
  const model = (options.model || undefined) ?? modelOf(session.trajectory);
  if (model === undefined) throw new MissingModelError();
  // The cwd the trajectory records is the session's claim, as `to` claims it (with none, the workspace claims its
  // tree, the caller's directory or the temp one, settled at the placement); read before the roots, so a document
  // with no trajectory is refused before a root that is not there.
  const claim = recordedCwd(session.trajectory);
  // The roots the caller named are settled after the document and before the profile, and held as the kernel
  // resolves them, so what is laid, judged, and copied lands in the directory checked.
  const home = resolvedRoot(options.home, "harness home");
  const userHome = resolvedRoot(options.userHome, "user home");
  const workspace = resolvedRoot(options.workspace, "workspace");

  return {
    session,
    turn: options.turn,
    history: historyAsked(options),
    model,
    date: day,
    home,
    userHome,
    workspace,
    claim,
    drop: options.dropUnsupported === true,
    keep,
  };
}

// A derived request's date; a live one takes none, the real binary keeping its own clock.
function dateOf(options: RequestOptions): CalendarDay | undefined {
  return options.live === true ? undefined : options.date;
}

// A live request's kept directory; a derived one writes no session, so it keeps none.
function keptOf(options: RequestOptions): string | undefined {
  return options.live === true ? options.keepSession : undefined;
}

// Whether a directory a caller could name stands at `path`: one this process cannot look up (a parent it may not
// traverse, a file on the way) counts as none, since --workspace would refuse it the same, and the lookup never
// fails the request it advises on.
async function standsHere(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

// A caller who named no workspace gets an empty one, with the session's cwd the trajectory's recorded one; where
// that directory stands on this host, its files are what such a caller means, so the notice names the flag that
// reads them, its argument quoted for a shell. A recorded cwd absent here draws nothing: the empty workspace is
// the placement there is.
async function noticeRecordedCwd(settings: Settings, notice: Notice): Promise<void> {
  const { claim } = settings;
  if (settings.workspace !== undefined || claim === undefined || !(await standsHere(claim))) return;

  notice(
    `the trajectory records ${claim} as its working directory, a directory on this host; its files enter the request only through --workspace ${quote(claim)}`,
  );
}

/** What an operation runs as: live, the real binary (a check runs one too), which gives the resumed history alone; derived takes the date. */
interface Mode {
  readonly live: boolean;
  readonly date?: CalendarDay;
  /** A live run's directory to keep the session under; none keeps nothing. */
  readonly keep?: string;
}

// The history asked for is refused before anything is read where it cannot be given: by a plug-in that derives the
// resumed history alone, by its own word; by a live run or a check, which the real binary serves by opening the
// written session at the turn, whatever a caller outside the types asks.
function refuseHistory(plugin: Plugin, history: History, live: boolean): void {
  if (history !== "continuous") return;
  const { continuousHistory } = plugin;
  if (!continuousHistory.derived)
    throw new ContinuousHistoryError(plugin.name, continuousHistory.why);
  if (live) throw new ContinuousLiveError();
}

// A request asked under a label the harness shows an id under runs under that id, the session having recorded the
// label of the id it ran under: the id's profile serves the derive, and the live run launches under it (`modelUnder`,
// GAPS model-labels). Nothing moves for an id, or for a string the profile's labels do not show.
async function underLabel(
  harness: BoundHarness,
  asked: Profile,
  settings: Settings,
  fence: FenceChoice,
  notice: Notice,
  provider: string | undefined,
): Promise<Pick<Prepared, "profile" | "settings">> {
  const model = modelUnder(asked, settings.model);
  if (model === settings.model) return { profile: asked, settings };

  notice(
    `${printHarnessRef(harness.resolved)} shows ${model} under the name ${JSON.stringify(settings.model)}, so the request runs under ${model}`,
  );

  return {
    profile: await profileFor(harness, model, fence, notice, provider),
    settings: { ...settings, model },
  };
}

// The plug-in is looked up first, then the inputs are read, then the placement is made, then the profile: an
// unknown harness is named before a fault in the file or the document, that before a root not there or no
// directory, that before a kept directory taken, and that before a missing profile, whose build would run a
// sandbox and a live path fetch a binary.
async function prepare(options: RequestInputs, mode: Mode): Promise<Prepared> {
  const notice = options.notice ?? SILENT;
  const harness = bindHarness(options.harness);
  const fence = options.fence ?? "auto";
  refuseHistory(harness.plugin, historyAsked(options), mode.live);
  const given = await settingsOf(options, mode.date, mode.keep);
  await noticeRecordedCwd(given, notice);
  await using stack = new AsyncDisposableStack();
  const placement = stack.use(
    await placementOf(
      harness.plugin,
      { home: given.home, userHome: given.userHome, workspace: given.workspace },
      given.claim,
    ),
  );
  // The kept directory is made once the placement has accepted every root the caller named (a root that is a
  // regular file is refused there), so a refused placement leaves no directory behind; held as the kernel resolves
  // it, so the copy lands in the directory checked.
  const settings: Settings = {
    ...given,
    keep:
      given.keep === undefined
        ? undefined
        : await freshDirectory(given.keep, "a kept session goes into an empty directory"),
  };
  // The session's provider is read on the document as the store would write it, under the homes the derive reads
  // (the placement's, the configuration under its user home) and the workspace the placement claims, the one the
  // derive judges the document against, so the write, the launch and the derive read one resolution; a refusal on
  // the reduction is named in the caller's coordinates, what the drop removed carried with it.
  const target = {
    home: placement.home,
    userHome: placement.userHome,
    workspace: placement.workspace,
    tree: placement.tree,
  };
  const reduced = reducedForProvider(harness.plugin, settings.session, target, settings.drop);
  const { resolved, provider } = underCaller(settings.session, reduced, () =>
    sessionProvider(harness.plugin, reduced.document, target, settings.model),
  );
  const asked = await profileFor(harness, settings.model, fence, notice, provider);
  const under = await underLabel(harness, asked, settings, fence, notice, provider);

  const kept = stack.move();

  return {
    harness,
    placement,
    ...under,
    provider,
    // The launch goes under the entry the session resolves to where the plug-in resolves one, the key's otherwise.
    launchProvider: harness.plugin.session.underProviders === undefined ? provider : resolved,
    target,
    fence,
    notice,
    [Symbol.asyncDispose]: () => kept.disposeAsync(),
  };
}

// The slot values of a request made here, in `placement` from this process's environment and files: a derived
// request is made where the caller stands.
function valuesIn(run: Prepared, placement: Placement, environment: SlotInputs["env"]): SlotValues {
  const { settings } = run;

  // The temp directory is the OS's as given: a derived request is made where the caller stands, and a fenced run's
  // values read the sandbox's own inside the fence.
  return slotValues(
    {
      ...placement,
      temp: osTempDir(),
      model: settings.model,
      date: settings.date,
      env: environment,
    },
    rulesOf(run.harness.plugin),
  );
}

// The sandbox's two roots with the caller's, the longer first so a harness home under the user home is matched
// whole, and one spelling once, the harness home's answer standing where both roots coincide.
function callerRoots(placement: Placement, given: Placement): (readonly [string, string])[] {
  const roots = (["home", "userHome"] as const).map(
    (root) => [placement[root], given[root]] as const,
  );

  return uniqBy(roots, ([from]) => from).sort(([a], [b]) => b.length - a.length);
}

/**
 * `text` with the sandbox placement's harness home and user home, as a refusal spelled them inside the fence,
 * respelled as the caller's own: one pass over both roots, each matched as a whole path or the head of one
 * (`PATH_LEFT`, `PATH_RIGHT`) and replaced as a value; the sandbox is gone before a reader sees the text.
 */
export function callerText(text: string, placement: Placement, given: Placement): string {
  if (placement === given) return text;

  const roots = callerRoots(placement, given);
  const spelled = new Map(roots);
  const pattern = new RegExp(
    `${PATH_LEFT}(?:${roots.map(([from]) => escapeRegExp(from)).join("|")})${PATH_RIGHT}`,
    "g",
  );

  return text.replace(pattern, (from) => spelled.get(from) ?? from);
}

/**
 * A refusal a plug-in raised against a sandbox's placement, read back on the caller's own: an external-run refusal
 * by its file, rebased segment by segment under the caller's home or user home; a plain error by its words, the
 * sandbox's homes respelled as the caller's (`callerText`), the error kept as its cause; a typed refusal names
 * document paths and is as given, as is anything under the caller's own placement.
 */
export function callerPlaced(error: unknown, placement: Placement, given: Placement): unknown {
  if (placement === given) return error;
  if (error instanceof ExternalRunError) {
    const file = callerRoots(placement, given).reduce(
      (path, [from, to]) => (path === error.run.file ? rebased(path, from, to) : path),
      error.run.file,
    );

    return file === error.run.file ? error : new ExternalRunError({ ...error.run, file });
  }
  if (error instanceof Error && error.constructor === Error) {
    const message = callerText(error.message, placement, given);

    return message === error.message ? error : new Error(message, { cause: error });
  }

  return error;
}

// The slot values of a live turn, read inside the fence where the harness ran, so the derived half fills with what
// the harness saw; a rule that refused there refuses the derive by its words, the sandbox's homes respelled as the
// caller's (`callerText`).
function liveValues(run: Prepared, captured: Captured): SlotValues {
  if ("refusal" in captured.slots) {
    throw new Error(callerText(captured.slots.refusal, captured.placement, run.placement));
  }

  return captured.slots.values;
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
  const beforeRemoval = removalOf(removed).keysBefore;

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
 * A refusal's coordinates on the caller's document: a derive raised it on the document as `written`, less what
 * the write `removed`; a class that carries a path is built again around the caller's spelling of it on `given`,
 * read back through the removals as every origin is; a refusal with no path and any other error are as given.
 */
export function callerCoordinates(
  given: AtifTrajectory,
  written: AtifTrajectory,
  removed: Removed,
  error: unknown,
): unknown {
  const toCaller = removalOf(removed).pathBefore(given, written);
  if (error instanceof UnsupportedFieldsError) {
    const fields = error.fields.map((field) => ({ ...field, path: toCaller(field.path) }));

    return new UnsupportedFieldsError(error.harness, fields, error.of);
  }

  if (error instanceof UnwritableDocumentError && error.path !== undefined) {
    const path = toCaller(error.path);

    return new UnwritableDocumentError(error.why, { harness: error.harness, path });
  }

  return error;
}

// A refusal raised against `placement` on the document as written, read back on the caller's own: its files and
// words under the caller's homes (`callerPlaced`), then its document paths through what the write removed
// (`callerCoordinates`).
function callerRefused(
  run: Prepared,
  reduced: Reduced,
  placement: Placement,
  error: unknown,
): unknown {
  return callerCoordinates(
    run.settings.session.trajectory,
    reduced.document.trajectory,
    reduced.removed,
    callerPlaced(error, placement, run.placement),
  );
}

// The profiles under the strings the plug-in names for the document, read before the derive under the own profile's
// provider, since the derive is synchronous and starts no fenced build, which a missing profile needs; a refusal the
// plug-in raises by path while naming them is read back as the derive's own.
async function namedProfiles(
  run: Prepared,
  reduced: Reduced,
  placement: Placement,
  values: SlotValues,
): Promise<RecordedProfiles> {
  const { document } = reduced;
  let models: readonly string[];
  try {
    models = run.harness.plugin.namedModels(
      document,
      run.profile,
      run.settings.turn,
      placement,
      values,
    );
  } catch (error) {
    throw callerRefused(run, reduced, placement, error);
  }

  return profilesUnder(run.harness, run.profile, run.fence, run.notice, run.provider)(models);
}

// The plug-in is handed the profiles, the own one as built, its slots marked, and every value, and the history the
// document runs under: it fills what it clones and cuts what it regenerates in the marked text, so no filler walks
// the document's own words, which may spell a marker. The document is the one as written, under every path, so the
// request's origins are in its coordinates, as is every alignment on it, until a result reads them back; a refusal
// the plug-in raises by path is read back here, the one place every derivation passes.
async function derive(
  run: Prepared,
  reduced: Reduced,
  placement: Placement,
  values: SlotValues,
  history: History,
  resultOrders: ResultOrders = [],
): Promise<Request> {
  const { plugin } = run.harness;
  const { document } = reduced;
  const named = await namedProfiles(run, reduced, placement, values);
  try {
    return plugin.deriveRequest(
      document,
      { own: run.profile, named },
      run.settings.turn,
      placement,
      values,
      history,
      resultOrders,
    );
  } catch (error) {
    throw callerRefused(run, reduced, placement, error);
  }
}

// The open rows of the history that runs alone decide: a continuous-only difference leaves the resumed derive,
// which --live proves, served.
function refuseInexact(run: Prepared, history: History): void {
  const open = openUnder(run.profile, history);
  if (open.length === 0) return;

  throw new InexactProfileError(
    harnessId(run.harness.resolved),
    run.harness.plugin.lines.current,
    history,
    open,
  );
}

// The derived request is refused by name when it omits a tool the root trajectory's agent declares: the history may
// reference such a tool (a ToolSearch result's tool_reference) with nothing defining it, since the Messages API
// expands one from `tools` alone. The attribution follows the list the derive served: the profile's own, built
// under the model string without the tool (a home offering more than the probe's), or one of the derive's making
// (the session's own, or a list less a tool the placement's settings deny). Only the served request refuses;
// `requestCheck` keeps deriving, its comparison being where a tool-list difference is measured.
function refuseMissingTools(run: Prepared, document: AtifTrajectory, request: Request): void {
  const declared = rootTrajectory(document).trajectory.agent.tools ?? [];
  const missing = difference(uniq(declared.map((tool) => tool.name)), toolNames(request.tools));
  if (missing.length === 0) return;

  const clone = xor(toolNames(request.tools), toolNames(run.profile.tools)).length === 0;
  const source = clone ? "profile" : "derive";
  throw new MissingToolsError(
    printHarnessRef(run.harness.resolved),
    run.profile.model,
    missing,
    source,
  );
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

// The files the store lists for the session, as the harness left them after the turn, each copied to its path
// under the sandbox's harness home, so the directory is a home the store reads back. A file the store names
// outside its home is its defect, refused before anything lands outside the directory.
async function keepSessionFiles(
  plugin: Plugin,
  placement: Placement,
  sessionId: string,
  into: string,
): Promise<void> {
  const files = plugin.session.files(placement.home, sessionId);
  if (files.length === 0) {
    throw new Error(
      `the ${plugin.name} store lists no file for session ${sessionId} under ${placement.home} after the turn`,
    );
  }

  for (const file of files) {
    if (!within(placement.home, file)) {
      throw new Error(`the ${plugin.name} store lists ${file} outside its home ${placement.home}`);
    }

    await cp(file, join(into, relative(placement.home, file)), { recursive: true });
  }
}

// The live run: the caller's placement laid into the sandbox (the workspace whole, under the homes only what the
// plug-in reads, the paths the home's configuration names outside it shown where they stand, read-only where the
// fence's own fresh tree would hide them), the session written into the sandbox's home as `to` writes it, one turn
// taken, the first scripted call kept, and the session files kept where the caller asked, once the call is in hand
// and before the sandbox goes. The sandbox goes on the caller's stack, so a comparison that follows reads the
// placement the turn ran
// in. A harness home the caller named apart from its default place is laid apart from the user home, as
// the caller has it, so a file under the user home's default tree never lands on one of its files. A cwd the
// trajectory records is asked of the sandbox, whose fence shows the laid workspace there, or which refuses.
async function captureLive(run: Prepared, stack: AsyncDisposableStack): Promise<Captured> {
  const { harness, settings, fence, notice, profile, placement: given } = run;
  const { plugin } = harness;
  // The live run writes the session, whose store reads a profile under every string its request index records; the
  // derived half reads the profiles the plug-in names for it in `derive`.
  const under = profilesUnder(harness, profile, fence, notice, run.provider);
  await fetchForFence(fence, notice);
  const binary = await binaryFor(harness, notice);
  const { claim } = settings;
  // The launch's walk first, so a workspace it refuses by name is refused before the layout reads the placement.
  const configured = plugin.launch.configuredPaths(given);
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
      ...(run.launchProvider === undefined ? {} : { provider: run.launchProvider }),
      files,
      configured,
      fence,
      notice,
      ...(asked === undefined ? {} : { workspaceAt: asked }),
    }),
  );
  const placement = sandboxPlacement(sandbox);
  const { written, ...reduced } = await writeSession(
    plugin,
    settings.session,
    profile,
    placement,
    under,
    settings.drop,
  );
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

  if (settings.keep !== undefined) {
    const into = settings.keep;
    await afterDrop(dropped, () => keepSessionFiles(plugin, placement, written.sessionId, into));
  }

  // The call's instant in the zone the sandbox handed the harness as TZ (this process's) is the day the harness
  // printed, read as a build reads its day.
  return {
    live: { request: first.request, body: first.body },
    day: calendarDay(localDate(new Date(first.time))),
    placement,
    reduced: resolvedReduced(run, reduced),
    slots: outcome.run.slots,
  };
}

// The reduction with its document as the plug-in resolves it under the caller's configuration, the reading prepare
// launched under, so the derive beside a live run resolves nothing anew off the pin the launch laid in the fence's
// home; the drops and the removal map stay the reduction's, and a refusal is named in the caller's coordinates.
function resolvedReduced(run: Prepared, reduced: Reduced): Reduced {
  const hook = run.harness.plugin.session.underProviders;
  if (hook === undefined) return reduced;

  const document = underCaller(run.settings.session, reduced, () =>
    hook(reduced.document, run.target, run.settings.model),
  );

  return { ...reduced, document };
}

// `work` on a reduction, its refusal read back to the caller's coordinates through the removal map, what the drop
// removed carried with it.
function underCaller<T>(given: SessionDocument, reduced: Reduced, work: () => T): T {
  try {
    return work();
  } catch (error) {
    throw withDropped(
      callerCoordinates(given.trajectory, reduced.document.trajectory, reduced.removed, error),
      reduced.dropped,
    );
  }
}

// The run as a derive beside the capture takes it: under the live call's day, whatever this process's clock read
// when the run started, so a check or a map that crosses midnight in between compares one day.
function underDay(run: Prepared, day: CalendarDay): Prepared {
  return { ...run, settings: { ...run.settings, date: day } };
}

async function liveRequest(run: Prepared): Promise<RequestResult> {
  await using stack = new AsyncDisposableStack();
  const { live, reduced } = await captureLive(run, stack);

  // The recorder's log is JSON, which a negative zero or a number no double holds does not survive; the body is
  // the bytes the harness sent, so the request is read off it again.
  return {
    harness: harnessId(run.harness.resolved),
    request: reparsed(live.request, live.body),
    body: live.body,
    dropped: reduced.dropped,
  };
}

// Derived: the document as the store would write it, from an exact profile alone (the store's refusal first, an
// input's fault before the profile's), in the placement given, the rest of it empty temp directories; no session
// is written, since a derived request lays nothing in the placement's home.
async function derivedOf(run: Prepared): Promise<Mapped> {
  const { settings, placement } = run;
  // The document is judged against the workspace the placement claims, the one directory the derive admits it
  // under and renders for: the trajectory's recorded cwd, else the tree the derive reads (the directory given as
  // the kernel resolves it, else the empty temp one). `to` judges the same with a cwd recorded or a directory
  // given; with neither it claims the process's directory, which a derived request never claims.
  const reduced = resolvedReduced(
    run,
    await reduceSession(
      run.harness.plugin,
      settings.session,
      run.profile,
      { home: placement.home, userHome: placement.userHome, workspace: placement.workspace },
      settings.drop,
    ),
  );
  const request = await afterDrop(reduced.dropped, async () => {
    const history = historyOf(run, reduced);
    refuseInexact(run, history);
    const derived = await derive(
      run,
      reduced,
      placement,
      valuesIn(run, placement, process.env),
      history,
    );
    refuseMissingTools(run, reduced.document.trajectory, derived);

    return derived;
  });

  return { request, reduced };
}

// The derived request in the caller's coordinates; the body is the request rendered compact through the plug-in's
// dialect, as the harness would send it.
async function derivedRequest(run: Prepared): Promise<RequestResult> {
  const { request: written, reduced } = await derivedOf(run);
  const request = withCallerOrigins(written, callerOf(run.settings.session.trajectory, reduced));

  return {
    harness: harnessId(run.harness.resolved),
    request,
    body: JSON.stringify(DIALECTS[request.dialect].render(request)),
    dropped: reduced.dropped,
  };
}

/** The request the harness sends at the turn, derived from the profile or, with `live`, captured from the real binary.
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {AtifError} the file or the document breaks a rule of ATIF, or a blob does not hash to its digest
 * @throws {MissingModelError} the trajectory names no model and `model` was not given
 * @throws {AmbiguousLabelError} the model, given or the trajectory's, is a label the profile's labels show several ids under
 * @throws {UnsupportedFieldsError} the store cannot carry a field and `dropUnsupported` is not set; no request is built
 * @throws {InexactProfileError} derived, and the profile's derivation is inexact
 * @throws {MissingToolsError} derived, and the derived request omits a tool the trajectory's agent declares
 * @throws {UnwritableDocumentError} the document holds no trajectory, no drop makes it writable for the store, or the derive gives no request for a field of it, named by its path on the caller's document
 * @throws {WriteAfterDropError} the write less the fields the writer refused failed
 * @throws {TurnExitError | NoFenceError} live: the turn exited non-zero, or, under `auto`, no fence shows the workspace at the cwd the session claims (the refusal carries every fence's probe, each failed by kind)
 * @throws {Error} a workspace inside a repository, which the fence does not carry, named with the repository
 * @throws {Error} live with `keepSession`: the directory holds anything, or the store lists no file for the session after the turn
 * @throws {Error} no plug-in, no model call in the live turn, a refusal of a path the document lacks, or no binary to build a profile the
 *   cache lacks (MissingProfileError) or holds from other probe suites, slot rules, declared leaves, or derive rules, or a file the build does not read as a profile (StaleProfileError)
 */
export async function request(options: RequestOptions): Promise<RequestResult> {
  await using run = await prepare(options, {
    live: options.live === true,
    date: dateOf(options),
    keep: keptOf(options),
  });

  return await (options.live === true ? liveRequest(run) : derivedRequest(run));
}

// The derived request for the placement a live turn ran in and the document as its write left it, as the reference
// a live map reads; a derive the plug-in refuses leaves the live request to its calls and its order, and says so.
// (An inexact profile is no refusal here: a derive that is off still pairs with the live request wherever the two
// hold the same messages.)
async function referenceFor(run: Prepared, captured: Captured): Promise<Request | undefined> {
  const { reduced, placement } = captured;
  try {
    // A live map runs resumed, which prepare held the asked history to.
    return await derive(run, reduced, placement, liveValues(run, captured), "resumed");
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
  const captured = await captureLive(run, stack);
  const { live, day, reduced } = captured;

  return {
    request: live.request,
    reference: await referenceFor(underDay(run, day), captured),
    reduced,
  };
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
  await using run = await prepare(options, {
    live: options.live === true,
    date: dateOf(options),
    keep: keptOf(options),
  });
  const mapped = options.live === true ? await liveMapped(run) : await derivedOf(run);
  const alignment = await afterDrop(mapped.reduced.dropped, async () =>
    callerAlignmentOf(run.settings.session.trajectory, mapped),
  );

  return {
    harness: harnessId(run.harness.resolved),
    alignment,
    report: printMap(alignment),
    dropped: mapped.reduced.dropped,
  };
}

/**
 * Both paths in the placement the live turn ran in, and what remains between them. The one live run measures no
 * variation of its own: the profile's unstable leaves, which the build's two runs measured, are where the plug-in's
 * grammar settles a differing leaf, the stamps the derive laid on a part settle a leaf a stamped rule declares, and
 * a leaf the plug-in declares the launcher's own is set aside by class, named in the report and never counted.
 *
 * @throws as `request` with `live`
 */
export async function requestCheck(options: RequestCheckOptions): Promise<RequestCheckResult> {
  await using run = await prepare(options, { live: true });
  const { plugin } = run.harness;

  await using stack = new AsyncDisposableStack();
  const captured = await captureLive(run, stack);
  const { live, day, placement, reduced } = captured;
  const checked = underDay(run, day);
  const remainder = await afterDrop(reduced.dropped, async () => {
    // A check runs resumed, which prepare held the asked history to.
    const values = liveValues(run, captured);

    return checkedRequest(
      (resultOrders) => derive(checked, reduced, placement, values, "resumed", resultOrders),
      live,
      fillPrompt(run.profile.prompt, values, rendererOf(plugin), rulesOf(plugin)),
      DIALECTS[plugin.dialect(checked.settings.model, run.provider)],
      { unstable: { paths: run.profile.unstable_leaves, namer: plugin }, owned: plugin.owned },
      (derived) =>
        callerAlignmentOf(run.settings.session.trajectory, { request: derived, reduced }),
    );
  });

  return { harness: harnessId(run.harness.resolved), ...remainder, dropped: reduced.dropped };
}

/**
 * The request in a provider's wire shape: its own dialect's as it is; another's in that shape's vocabulary alone,
 * the source's own keys, its provider's own headers, and the parts the shape cannot spell dropped and listed, or
 * refused by path. The path is the shape's, the query and the headers the request's as the shape keeps them.
 *
 * @throws {UnsupportedFieldsError} the shape has no place for a field of the request and `dropUnsupported` is not set
 * @throws {Error} the shape requires a field the request does not name
 */
export function renderRequest(options: RenderRequestOptions): RenderedRequest {
  const { request, dropped, mapped } = translate(options.request, options.dialect);
  if (dropped.length > 0 && options.dropUnsupported !== true) {
    throw new UnsupportedFieldsError(`the ${options.dialect} shape`, dropped, "the request");
  }

  const dialect = DIALECTS[options.dialect];

  return {
    path: dialect.path,
    query: request.query,
    headers: request.headers,
    body: dialect.render(request),
    dropped,
    mapped,
  };
}
