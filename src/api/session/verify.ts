// `verify`: a session file the harness itself wrote, through every operation in turn, each judged on its own: laid
// into a scratch home where the store expects it, read back as ATIF, written into a second scratch home, the next
// request derived, and the derivation checked against the real binary in the fence. One verdict per step, a count
// or a class with the reason's first line, never the session's content as such: a step's failure is a row, not a
// thrown error, and a step whose input step failed is skipped. Both homes sit in the plug-in's default layout under
// one root, the caller's `outDir` kept as it is, else a temp root removed before this returns. A check's differences
// under a path the plug-in declares the home's own are counted by class on the row and fail nothing, as a leaf the
// check set aside as the launcher's own is named on it, and so is a batch of results the live side holds in another
// order; the rest is drift. The caller's notice hears each line once per run: the derived step and the check each
// prepare the placement, and what `request` says about it before anything runs under it (a project configuration
// the harness drops) is said at each prepare.
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { sumBy, uniq } from "es-toolkit";
import { modelOf } from "../../atif/document/model.ts";
import { droppedBefore, type Harness } from "../../harnesses/contract/harness/harness.ts";
import type {
  HomeOwned,
  HomeOwnedKind,
  Owned,
  SessionDocument,
  SessionTarget,
} from "../../harnesses/contract/records/records.ts";
import { sessionDocumentOf } from "../../harnesses/contract/records/stream.ts";
import type { UnsupportedField } from "../../harnesses/contract/walk/walk.ts";
import {
  type Checked,
  type LauncherLeaf,
  launcherOwnedLines,
  liftedLines,
  reorderedLines,
  wireKind,
} from "../../profile/measure/compare.ts";
import type { DiffEntry } from "../../profile/measure/diff.ts";
import { type LiftedPlace, leafCoverage } from "../../profile/measure/unstable.ts";
import {
  AmbiguousLabelError,
  cacheRoot,
  type LabelRule,
  PROBE_MODEL,
  type Profile,
} from "../../profile/store/records.ts";
import { storedModel } from "../../profile/store/store.ts";
import type { HarnessId } from "../../request/records.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { firstLine } from "../../sandbox/process/util.ts";
import { messageOf } from "../../shared/error.ts";
import { freshDirectory, resolvedDirectory } from "../../shared/fs.ts";
import { tempRoot } from "../../shared/temp.ts";
import {
  type BoundHarness,
  bindHarness,
  harnessId,
  type Notice,
  profileAt,
  type ResolvedHarness,
  reducedForProvider,
  requestModelOf,
  type SessionProvider,
  SILENT,
  saidOnce,
  sessionProvider,
  underCaller,
} from "../profile/harnesses.ts";
import { type RequestInputs, request, requestCheck } from "../request/request.ts";
import { writeAtif } from "./atif.ts";
import { from } from "./from.ts";
import { claimedSession, recordedCwd, type ToResult, to } from "./to.ts";

/** The user turn the request is derived for when the caller names none. */
export const DEFAULT_TURN = "Continue.";

/** The five steps in the order they run: `lay` then `from` feed the rest, which each run on their own. */
export const VERIFY_STEPS = ["lay", "from", "to", "derived", "check"] as const;
const SOURCE_HOME = "source-home";
const TARGET_HOME = "target-home";
const ATIF_FILE = "session.atif.jsonl";
// The class of a check that ran and found drift, which no error names, and the note of one that found nothing.
const REMAINDER = "remainder";
const NO_REMAINDER = "no remainder";
// What heads the home's own classes on a check's row, the word of GAPS.md's row.
const HOME_OWNED_LABEL = "home-owned";
// What a remainder may be when the live side ran in a scratch home: the home's own listings, tools, and device id.
const SCRATCH_HOME_LINE = "the live side ran in a scratch home; --home lays a copy of yours";

/** One of the five steps. */
export type VerifyStep = (typeof VERIFY_STEPS)[number];

/** A step that ran as it should, with its count line. */
export interface OkVerdict<Step extends string> {
  readonly step: Step;
  readonly outcome: "ok";
  readonly note: string;
}

/**
 * A step that failed: a class (the error's name, or `remainder` for a check that found one), the first line of what
 * it said, and the fields a write dropped before it failed, none when nothing was.
 */
export interface FailedVerdict<Step extends string> {
  readonly step: Step;
  readonly outcome: "failed";
  readonly class: string;
  readonly detail: string;
  readonly dropped: readonly UnsupportedField[];
}

/** A step not run, naming the step whose failure left it no input. */
export interface SkippedVerdict<Step extends string> {
  readonly step: Step;
  readonly outcome: "skipped";
  readonly after: VerifyStep;
}

/** One step's verdict. */
export type Verdict<Step extends string> =
  OkVerdict<Step> | FailedVerdict<Step> | SkippedVerdict<Step>;

/** The `to` step's verdict; an ok one carries what was written. */
export type ToVerdict =
  (OkVerdict<"to"> & { readonly written: ToResult }) | FailedVerdict<"to"> | SkippedVerdict<"to">;

/** One class of the home's own content among a check's differences: its kind, and how many differing wire leaves fell under its declared paths. */
export interface HomeOwnedCount {
  readonly kind: HomeOwnedKind;
  readonly entries: number;
}

/**
 * What a check that ran set aside, none of which fails the row: the home's own differences counted by class, the
 * leaves the launcher owns, each with its class and path, the batches the live side holds in another order, by
 * path, and the messages the harness added on its own timing, each by its kind and path.
 */
export interface SetAsideClasses {
  readonly homeOwned: readonly HomeOwnedCount[];
  readonly launcherOwned: readonly LauncherLeaf[];
  readonly reordered: readonly string[];
  readonly lifted: readonly LiftedPlace[];
}

/** The `check` step's verdict; one that ran carries what it set aside, which fails nothing. */
export type CheckVerdict =
  | (OkVerdict<"check"> & SetAsideClasses)
  | (FailedVerdict<"check"> & SetAsideClasses)
  | SkippedVerdict<"check">;

/** The five verdicts, one per step. */
export interface VerifySteps {
  readonly lay: Verdict<"lay">;
  readonly from: Verdict<"from">;
  readonly to: ToVerdict;
  readonly derived: Verdict<"derived">;
  readonly check: CheckVerdict;
}

/** A declared class with its paths compiled: whether a wire leaf's keys are at or under one of them. */
interface CoveredClass {
  readonly kind: HomeOwnedKind;
  covers(keys: readonly (string | number)[]): boolean;
}

/** A remainder split by the declaration: the home's own entries counted by class, in the declaration's order, and the drift left. */
interface Partition {
  readonly homeOwned: readonly HomeOwnedCount[];
  readonly drift: readonly DiffEntry[];
}

/** A home as the plug-in lays it out by default: the user's HOME and the harness's own home under it. */
export interface HomePair {
  readonly userHome: string;
  readonly home: string;
}

/** Where a run put things under its root: the laid home, the ATIF file `from` wrote, and the home `to` wrote into. */
export interface VerifyLayout {
  readonly root: string;
  readonly source: HomePair;
  readonly atif: string;
  readonly target: HomePair;
}

/**
 * What a run takes: the settled harness, the session file, and the session it means when the file holds several
 * (`id`, else the one the harness resumes when told nothing); `turn` is the user text the request is derived for,
 * `model`, `home`, `userHome` and `workspace` are as `request` takes them (`model` the string the request is for
 * over the trajectory's, an empty one none; `home` a copy of the user's harness home the derive reads and the live
 * side lays, a scratch home when absent; `userHome` the HOME the harness reads, whose configuration the write, the
 * derive and the check resolve the session's provider under, a scratch one when absent; `workspace` the directory
 * the files come from, which the written session claims as its cwd over the recorded one, as `to` claims it, while
 * the derive and the check claim the recorded one), `dropUnsupported` holds
 * for every write, `outDir` is an empty or absent directory the homes and the ATIF file are kept under in place
 * of a temp root, where the kernel resolves it, and `notice` hears what the steps report, each line once.
 */
export interface VerifyOptions {
  readonly harness: ResolvedHarness;
  readonly file: string;
  readonly id?: string;
  readonly turn?: string;
  readonly model?: string;
  readonly home?: string;
  readonly userHome?: string;
  readonly workspace?: string;
  readonly dropUnsupported?: boolean;
  readonly outDir?: string;
  readonly fence?: FenceChoice;
  readonly notice?: Notice;
}

/**
 * What a run found: the five verdicts, where things were put, the model string the request was asked for (the
 * caller's, else the trajectory's; none when neither names one, which reads the probe profile), `launchModel`,
 * the string the request ran under and a field run resumes the harness under: the id a label resolves to through
 * the version's stored table or the build's own listing (`storedModel`), else the model, a failed build or lookup
 * included; absent where none is named, or the labels refused the label, which the derived row says; and
 * `launchProvider`, the provider entry the launch goes under as `request` launches it (the session's as the plug-in
 * resolves it, else the profile key's), absent where the session names none or the provider step did not run; and
 * `launchRefusal`, the refusal the provider resolution gave the override (its class and its message, which the
 * derived row carries too), so a field run launches nothing under a default entry after it; absent where it resolved.
 */
export interface VerifyResult {
  readonly harness: HarnessId;
  readonly file: string;
  readonly model: string | undefined;
  readonly launchModel: string | undefined;
  readonly launchProvider: string | undefined;
  readonly launchRefusal: LaunchRefusal | undefined;
  readonly layout: VerifyLayout;
  readonly steps: VerifySteps;
}

function layoutUnder(homeUnder: (userHome: string) => string, root: string): VerifyLayout {
  const pair = (name: string): HomePair => {
    const userHome = join(root, name);

    return { userHome, home: homeUnder(userHome) };
  };

  return {
    root,
    source: pair(SOURCE_HOME),
    atif: join(root, ATIF_FILE),
    target: pair(TARGET_HOME),
  };
}

function ok<Step extends string>(step: Step, note: string): OkVerdict<Step> {
  return { step, outcome: "ok", note };
}

/**
 * A step's failure as its row: the class is the error's own name, so a typed refusal reads as itself and a plain
 * error as `Error`; the detail is the message's first line, where every reader puts the reason; the dropped fields
 * are the ones the error carries from a write before it.
 */
export function failedVerdict<Step extends string>(
  step: Step,
  error: unknown,
): FailedVerdict<Step> {
  const name = error instanceof Error ? error.name : "Error";

  return {
    step,
    outcome: "failed",
    class: name,
    detail: firstLine(messageOf(error)),
    dropped: droppedBefore(error),
  };
}

/** A step not run, since `after` failed. */
export function skippedVerdict<Step extends string>(
  step: Step,
  after: VerifyStep,
): SkippedVerdict<Step> {
  return { step, outcome: "skipped", after };
}

/** The steps of a document across its trajectories. */
export function stepCount(document: SessionDocument): number {
  return sumBy(document.trajectory.trajectories, (entry) => entry.steps.length);
}

/** Where a run's files go: its root, and, for a kept folder that refused, the lay row, the root then spelled as given. */
interface Rooted {
  readonly root: string;
  readonly refused?: FailedVerdict<"lay">;
}

// A kept folder is made and must be empty, so `from` never reads an earlier run's session as this file's, and the
// layout is built where the kernel put it, so a folder spelled through a link and `..` lays where it was checked;
// one that cannot be made or is not empty is the lay row, nothing of it touched, the layout spelled as given, which
// no step then uses.
async function keptFolder(outDir: string): Promise<Rooted> {
  try {
    return { root: await freshDirectory(outDir, "verify lays into an empty folder") };
  } catch (error) {
    return { root: resolve(outDir), refused: failedVerdict("lay", error) };
  }
}

// The lay step; a copy that failed part-way leaves no source home under a kept folder, the temp root going whole.
async function layInto(
  plugin: Harness,
  options: VerifyOptions,
  source: HomePair,
): Promise<Verdict<"lay">> {
  try {
    await plugin.session.lay(options.file, source.home);

    return ok("lay", "laid");
  } catch (error) {
    if (options.outDir !== undefined) await rm(source.userHome, { recursive: true, force: true });

    return failedVerdict("lay", error);
  }
}

/** What a step's profile resolution reads: the bound harness, the options, the notice, and the laid homes. */
interface StepRun {
  readonly bound: BoundHarness;
  readonly options: VerifyOptions;
  readonly notice: Notice;
  readonly layout: VerifyLayout;
}

/** The workspace a step judges the document under, and the document as that step hands it to the store. */
interface StepClaim {
  readonly workspace: string;
  readonly session: SessionDocument;
}

// The write's claim: `to`'s (claimedSession), the directory named and the document relocated to it.
function writeClaim(run: StepRun, document: SessionDocument): StepClaim {
  const { workspace, session } = claimedSession(run.bound.plugin, run.options.workspace, document);

  return { workspace: workspace.path, session };
}

// The derive's and the launch's claim: `request`'s, the recorded cwd, else the directory given as the kernel
// resolves it, else none, on the document as given.
function requestClaim(run: StepRun, document: SessionDocument): StepClaim {
  const given = run.options.workspace;
  const workspace =
    recordedCwd(document.trajectory) ??
    (given === undefined
      ? ""
      : resolvedDirectory(given, "name a workspace whose resolved path is UTF-8"));

  return { workspace, session: document };
}

/**
 * The provider the store writes the session under as a step reads it (the plug-in's `underProviders` through
 * namedProvider), given the request's `model`: none for `to`, which writes the recorded document alone, the
 * `--model` override for the request, so the `to` verdict never turns on the override.
 *
 * @throws {UnwritableDocumentError} as sessionProvider: a provider the launcher cannot launch under, or one the
 *   plug-in builds no profile under
 */
function providerUnder(
  run: StepRun,
  claim: StepClaim,
  model: string | undefined,
): string | undefined {
  return providerOf(run, claim, model).provider;
}

// The session's provider as `request` resolves it: under the caller's homes where named (the harness home's
// copy, the user home whose configuration the resolution reads), else the laid target's, and the step's claim on
// the document the step hands the store; the document reduced under `dropUnsupported` first, a refusal on the
// reduction named in the caller's coordinates (underCaller).
function providerOf(run: StepRun, claim: StepClaim, model: string | undefined): SessionProvider {
  const { bound, options, layout } = run;
  const { plugin } = bound;
  const { workspace, session } = claim;
  const target: SessionTarget = {
    home: options.home ?? layout.target.home,
    userHome: options.userHome ?? layout.target.userHome,
    workspace,
  };
  const settled = requestModelOf(model, session.trajectory);
  const reduced = reducedForProvider(
    plugin,
    session,
    target,
    options.dropUnsupported === true,
    settled,
  );

  return underCaller(session, reduced, () =>
    sessionProvider(plugin, reduced.document, target, settled),
  );
}

/** A provider resolution's refusal as a result carries it: the error's class (its name) and its message. */
export interface LaunchRefusal {
  readonly name: string;
  readonly message: string;
}

/** The launch's entry as the provider resolution gives it, or the refusal it gave (VerifyResult.launchProvider, launchRefusal). */
interface LaunchResolution {
  readonly provider: string | undefined;
  readonly refusal: LaunchRefusal | undefined;
}

// The entry the launch goes under, as `request` launches it (VerifyResult.launchProvider): the session's where the
// plug-in resolves entries, else the profile key's; a refusal is kept by class and message, the derived row's to
// fail on.
function launchProviderUnder(
  run: StepRun,
  document: SessionDocument,
  model: string | undefined,
): LaunchResolution {
  try {
    const { provider, resolved } = providerOf(run, requestClaim(run, document), model);

    return {
      provider: run.bound.plugin.session.underProviders === undefined ? provider : resolved,
      refusal: undefined,
    };
  } catch (error) {
    const name = error instanceof Error ? error.name : "Error";

    return { provider: undefined, refusal: { name, message: messageOf(error) } };
  }
}

/**
 * The profile `to` reads, made to exist first (the binary fetched where the reference took none from PATH), so the step
 * never refuses for want of one: the recorded model's, the probe profile where the session names none, a label
 * read under the first of its ids whose profile is stored (`record`, which `to` itself announces), under the
 * provider the store writes the recorded document under; a provider the launcher cannot launch under is this step's
 * refusal. A built one is a no-op.
 */
async function profileUnder(
  run: StepRun,
  document: SessionDocument,
  recorded: string | undefined,
): Promise<void> {
  const { bound, options, notice } = run;
  const provider = providerUnder(run, writeClaim(run, document), undefined);
  const writes =
    recorded === undefined
      ? undefined
      : await storedModel(
          cacheRoot(process.env),
          harnessId(options.harness),
          recorded,
          SILENT,
          "record",
          provider,
        );
  await ensureProfile(bound, options.fence, notice, writes, provider, "record");
}

// The profile a step reads, made to exist as `request` makes it (`profileAt`): under the settled harness as given, so
// the binary is the one the settle took from PATH or the cache's fetched one, never a fresh probe; `model` as the
// step resolved it through the version's stored table, or as asked where the store holds no table, which the build
// resolves itself under `rule`; a model naming none reads the probe profile. A profile that stands builds nothing.
function ensureProfile(
  bound: BoundHarness,
  fence: FenceChoice | undefined,
  notice: Notice,
  model: string | undefined,
  provider: string | undefined,
  rule: LabelRule,
): Promise<Profile> {
  const key = {
    harness: harnessId(bound.resolved),
    model: model ?? PROBE_MODEL,
    ...(provider === undefined ? {} : { provider }),
  };

  return profileAt(bound, key, fence ?? "auto", notice, rule);
}

/** The derived step's verdict, with the string a field run resumes under (`launchModel`): the id the asked string resolved to, the string itself until a lookup or build has said otherwise, none where the labels refused it. */
interface DerivedVerdict {
  readonly derived: Verdict<"derived">;
  readonly launchModel: string | undefined;
}

// The request's profile is under the provider the document resolves to with the `--model` override (`providerOf`,
// the request's own reading, so a provider it cannot launch under is this row's refusal), keyed by the string the
// plug-in reads the override as (a spelling's model past its provider). The launch model is the id
// the asked string resolves to. With a stored table for the version, the id is settled before the build, so a build
// that fails leaves it standing for the result and the field run. With none stored, the label resolves through the
// build's own listing, so a failed probe leaves the asked string standing. A label no one id stands for leaves none,
// its refusal the derived row's. The request itself runs under the caller's model as given, none where the caller
// named none: it settles the document's own spelling with its path and resolves a label through the same table, the
// notice saying so once (saidOnce).
async function derivedVerdict(
  bound: BoundHarness,
  options: VerifyOptions,
  notice: Notice,
  inputs: RequestInputs,
  model: string | undefined,
  providerOf: () => SessionProvider,
): Promise<DerivedVerdict> {
  let launchModel = model;
  try {
    const { provider, model: spelled } = providerOf();
    if (model !== undefined) {
      // The string a field run resumes under is the one past a spelled provider, whatever the lookup below does.
      launchModel = spelled ?? model;
      launchModel = await storedModel(
        cacheRoot(process.env),
        harnessId(bound.resolved),
        launchModel,
        notice,
        "run",
        provider,
      );
    }
    const built = await ensureProfile(bound, options.fence, notice, launchModel, provider, "run");
    if (model !== undefined) launchModel = built.model;
    const made = await request({ ...inputs, live: false });

    return {
      derived: ok("derived", `${made.request.messages?.length ?? 0} messages`),
      launchModel,
    };
  } catch (error) {
    return {
      derived: failedVerdict("derived", error),
      launchModel: error instanceof AmbiguousLabelError ? undefined : launchModel,
    };
  }
}

// The verdicts once `lay` or `from` failed: the three steps that need the ATIF file wait on `after`.
function restAfter(lay: Verdict<"lay">, from: Verdict<"from">, after: VerifyStep): VerifySteps {
  return {
    lay,
    from,
    to: skippedVerdict("to", after),
    derived: skippedVerdict("derived", after),
    check: skippedVerdict("check", after),
  };
}

// The plug-in's home entries compiled once per run; a path outside the grammar or a kind declared twice is the
// plug-in's defect, thrown, since the count would fold the two under one kind in silence.
function coveredClasses(owned: readonly Owned[]): CoveredClass[] {
  const declared = owned.flatMap((entry): HomeOwned[] => (entry.owner === "home" ? [entry] : []));
  const kinds = declared.map((entry) => entry.kind);
  const twice = kinds.find((kind, index) => kinds.indexOf(kind) !== index);
  if (twice !== undefined) throw new Error(`the home-owned kind ${twice} is declared twice`);

  return declared.map(({ kind, paths }) => ({ kind, covers: leafCoverage(paths) }));
}

// An entry is the first declared class's whose paths cover it; one no class covers is drift. A class with no entry
// is left off the count.
function partitioned(entries: readonly DiffEntry[], classes: readonly CoveredClass[]): Partition {
  const counts = new Map<HomeOwnedKind, number>(classes.map((owned) => [owned.kind, 0]));
  const drift: DiffEntry[] = [];
  for (const entry of entries) {
    const owner = classes.find((owned) => owned.covers(entry.keys));
    if (owner === undefined) {
      drift.push(entry);
      continue;
    }

    counts.set(owner.kind, (counts.get(owner.kind) ?? 0) + 1);
  }

  const homeOwned = [...counts].flatMap(([kind, owned]) =>
    owned === 0 ? [] : [{ kind, entries: owned }],
  );

  return { homeOwned, drift };
}

// The home's own classes as a row lists them, `home-owned: tools 1, settings 2`; `printSetAside` leaves it out for none.
function printHomeOwned(counts: readonly HomeOwnedCount[]): string {
  const listed = counts.map((count) => `${count.kind} ${count.entries}`).join(", ");

  return `${HOME_OWNED_LABEL}: ${listed}`;
}

/**
 * The classes a check set aside as its row lists them after the verdict, `home-owned: tools 1; launcher-owned:
 * entrypoint at body.metadata.user_id`: the home's counted, then the launcher's leaves as the check named them,
 * then the reordered batches, then the lifted messages; empty for none.
 */
export function printSetAside(classes: SetAsideClasses): string {
  return [
    ...(classes.homeOwned.length === 0 ? [] : [printHomeOwned(classes.homeOwned)]),
    ...launcherOwnedLines(classes.launcherOwned),
    ...reorderedLines(classes.reordered),
    ...liftedLines(classes.lifted),
  ].join("; ");
}

// The check's row once it ran: ok, the classes it set aside listed, where nothing else differs; else the drift's size
// and roots, those classes after them, and, with no home given, where the live side ran.
function checkVerdict(
  remainder: Checked,
  classes: readonly CoveredClass[],
  home: string | undefined,
): CheckVerdict {
  const { homeOwned, drift } = partitioned(remainder.entries, classes);
  const setAside: SetAsideClasses = {
    homeOwned,
    launcherOwned: remainder.launcherOwned,
    reordered: remainder.reordered,
    lifted: remainder.lifted.map(({ kind, path }) => ({ kind, path })),
  };
  const listed = printSetAside(setAside);
  if (drift.length === 0)
    return { ...ok("check", listed === "" ? NO_REMAINDER : listed), ...setAside };

  const roots = uniq(drift.map((entry) => wireKind(entry.keys)));
  const classed = listed === "" ? "" : `; ${listed}`;
  const where = home === undefined ? `; ${SCRATCH_HOME_LINE}` : "";

  return {
    step: "check",
    outcome: "failed",
    class: REMAINDER,
    detail: `${drift.length} entries under ${roots.join(", ")}${classed}${where}`,
    dropped: [],
    ...setAside,
  };
}

function countsOf(document: SessionDocument): string {
  return `${document.trajectory.trajectories.length} trajectories, ${stepCount(document)} steps`;
}

/** The from step's verdict, with the document it read back and the model that document records where it ran as it should. */
type FromStep =
  | {
      readonly from: OkVerdict<"from">;
      readonly document: SessionDocument;
      readonly recorded: string | undefined;
    }
  | { readonly from: FailedVerdict<"from"> };

// The from step: the laid session read back through the plug-in, its recorded model read, and the document written
// as the ATIF file the later steps read, what `from` says going to the run's notice; a failure of any is the row.
// The model is read inside the boundary since a document with no trajectory has none: `modelOf` refuses it as every
// writer does, and that refusal is this row, never a throw out of `verify`; read before the write, a kept folder
// holds no ATIF file of a document the row refused.
async function readLaid(
  options: VerifyOptions,
  layout: VerifyLayout,
  notice: Notice,
): Promise<FromStep> {
  try {
    const document = await sessionDocumentOf(
      await from({
        harness: { name: options.harness.name },
        home: layout.source.home,
        id: options.id,
        notice,
      }),
    );
    const recorded = modelOf(document.trajectory);
    await writeAtif({ session: document, path: layout.atif });

    return { from: ok("from", countsOf(document)), document, recorded };
  } catch (error) {
    return { from: failedVerdict("from", error) };
  }
}

// The user home as the kernel resolves it where the caller named one, as `request` holds its roots, read once for
// the provider step, the write, the derive and the check; none where none is named.
function resolvedUserHome(given: string | undefined): string | undefined {
  return given === undefined
    ? undefined
    : resolvedDirectory(given, "name a user home whose resolved path is UTF-8");
}

// Where a run puts things: a temp root the stack removes, or the caller's kept folder.
async function rootedUnder(
  outDir: string | undefined,
  stack: AsyncDisposableStack,
): Promise<Rooted> {
  return outDir === undefined
    ? { root: stack.use(tempRoot("verbatim-verify-")).path }
    : await keptFolder(outDir);
}

/**
 * Run the five steps on one session file: `lay`, then `from`; the other three each on their own.
 *
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {Error} the harness names no plug-in, its plug-in declares a home-owned path outside the pattern grammar
 *   or a kind twice, the temp root cannot be made (the machine's temp directory is at fault for every file), or a
 *   named `userHome` is no directory the kernel resolves to a UTF-8 path, before `lay` and `from` run (as `request`
 *   refuses its roots); an `outDir` that cannot be made or is not empty, like any step's own failure, is its row
 */
export async function verify(given: VerifyOptions): Promise<VerifyResult> {
  // An empty `model` is none, as `request` takes it, the trajectory's standing in once `from` has read it; an empty
  // `workspace` is none here, read once so the write, the derive and the check claim alike.
  const options = { ...given, workspace: given.workspace || undefined };
  const notice = saidOnce(options.notice ?? SILENT);
  const bound = bindHarness(options.harness);
  const { plugin } = bound;
  const classes = coveredClasses(plugin.owned);
  const override = options.model || undefined;
  let model = override;
  let launchModel: string | undefined;
  let launch: LaunchResolution = { provider: undefined, refusal: undefined };
  const userHome = resolvedUserHome(options.userHome);
  await using stack = new AsyncDisposableStack();
  const rooted = await rootedUnder(options.outDir, stack);
  const layout = layoutUnder(plugin.launch.homeUnder, rooted.root);
  const result = (steps: VerifySteps): VerifyResult => ({
    harness: harnessId(options.harness),
    file: options.file,
    model,
    launchModel,
    launchProvider: launch.provider,
    launchRefusal: launch.refusal,
    layout,
    steps,
  });

  const lay = rooted.refused ?? (await layInto(plugin, options, layout.source));
  if (lay.outcome !== "ok") return result(restAfter(lay, skippedVerdict("from", "lay"), "lay"));

  const fromStep = await readLaid(options, layout, notice);
  if (!("document" in fromStep)) return result(restAfter(lay, fromStep.from, "from"));
  const { document, recorded } = fromStep;
  // `to` writes under the trajectory's model; the request is derived for the caller's over it.
  model = override ?? recorded;

  const shared = {
    harness: options.harness,
    atif: layout.atif,
    workspace: options.workspace,
    dropUnsupported: options.dropUnsupported,
    fence: options.fence,
    notice,
  };
  const run: StepRun = { bound, options: { ...options, userHome }, notice, layout };
  let wrote: ToVerdict;
  try {
    await profileUnder(run, document, recorded);
    const written = await to({ ...shared, home: layout.target.home, userHome });
    wrote = { ...ok("to", `${written.dropped.length} dropped`), written };
  } catch (error) {
    wrote = failedVerdict("to", error);
  }

  launch = launchProviderUnder(run, document, override); // the override's entry: the derived step's, not `to`'s

  const inputs = {
    ...shared,
    home: options.home,
    userHome,
    turn: { type: "user", text: options.turn ?? DEFAULT_TURN } as const,
    model: override,
  };
  const made = await derivedVerdict(bound, options, notice, inputs, model, () =>
    providerOf(run, requestClaim(run, document), override),
  );
  launchModel = made.launchModel;
  const { derived } = made;

  let check: CheckVerdict;
  try {
    // The check runs under the caller's model, none where the caller named none, as the derive did: the request
    // settles the document's own spelling itself, with its path, and resolves a label as the derive did.
    const remainder = await requestCheck(inputs);
    check = checkVerdict(remainder, classes, options.home);
  } catch (error) {
    check = {
      ...failedVerdict("check", error),
      homeOwned: [],
      launcherOwned: [],
      reordered: [],
      lifted: [],
    };
  }

  return result({ lay, from: fromStep.from, to: wrote, derived, check });
}
