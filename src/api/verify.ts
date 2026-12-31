// `verify`: a session file the harness itself wrote, through every operation in turn, each judged on its own: laid
// into a scratch home where the store expects it, read back as ATIF, written into a second scratch home, the next
// request derived, and the derivation checked against the real binary in the fence. One verdict per step, a count
// or a class with the reason's first line, never the session's content as such: a step's failure is a row, not a
// thrown error, and a step whose input step failed is skipped. Both homes sit in the plug-in's default layout under
// one root, the caller's `outDir` kept as it is, else a temp root removed before this returns.
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { modelOf } from "../atif/document/model.ts";
import {
  droppedBefore,
  type Harness,
  type SessionDocument,
} from "../harnesses/contract/records.ts";
import type { UnsupportedField } from "../harnesses/contract/walk.ts";
import type { Remainder } from "../profile/measure/compare.ts";
import type { HarnessId } from "../request/records.ts";
import type { FenceChoice } from "../sandbox/fence/select/records.ts";
import { firstLine } from "../sandbox/process/util.ts";
import { messageOf } from "../shared/error.ts";
import { freshDirectory } from "../shared/fs.ts";
import { tempRoot } from "../shared/temp.ts";
import { writeAtif } from "./atif.ts";
import { from } from "./from.ts";
import { harnessId, type Notice, pluginOf, type ResolvedHarness, SILENT } from "./harnesses.ts";
import { prefetch } from "./profile.ts";
import { request, requestCheck } from "./request.ts";
import { type ToResult, to } from "./to.ts";

/** The user turn the request is derived for when the caller names none. */
export const DEFAULT_TURN = "Continue.";

/** The five steps in the order they run: `lay` then `from` feed the rest, which each run on their own. */
export const VERIFY_STEPS = ["lay", "from", "to", "derived", "check"] as const;
const SOURCE_HOME = "source-home";
const TARGET_HOME = "target-home";
const ATIF_FILE = "session.atif.jsonl";
// The class of a check that ran and found a difference, which no error names.
const REMAINDER = "remainder";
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

/** The five verdicts, one per step. */
export interface VerifySteps {
  readonly lay: Verdict<"lay">;
  readonly from: Verdict<"from">;
  readonly to: ToVerdict;
  readonly derived: Verdict<"derived">;
  readonly check: Verdict<"check">;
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
 * `model`, `home`, and `workspace` are as `request` takes them (`model` the string the request is for over the
 * trajectory's, an empty one none; `home` a copy of the user's harness home the derive reads and the live side lays,
 * a scratch home when absent), `dropUnsupported` holds for every write, and `outDir` is an empty or absent
 * directory the homes and the ATIF file are kept under in place of a temp root, where the kernel resolves it.
 */
export interface VerifyOptions {
  readonly harness: ResolvedHarness;
  readonly file: string;
  readonly id?: string;
  readonly turn?: string;
  readonly model?: string;
  readonly home?: string;
  readonly workspace?: string;
  readonly dropUnsupported?: boolean;
  readonly outDir?: string;
  readonly isolate?: FenceChoice;
  readonly notice?: Notice;
}

/**
 * What a run found: the five verdicts, where things were put, and the model string the request was derived for
 * (the caller's, else the trajectory's; none when neither names one, which reads the probe profile).
 */
export interface VerifyResult {
  readonly harness: HarnessId;
  readonly file: string;
  readonly model: string | undefined;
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
  return document.trajectory.trajectories.reduce((sum, entry) => sum + entry.steps.length, 0);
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

// The profile a step reads, made to exist first, the binary fetched when the version is not installed, so no step
// refuses for want of one; a model naming none reads the probe profile. A built one is a no-op.
function ensureProfile(options: VerifyOptions, notice: Notice, name: string | undefined) {
  return prefetch({
    harness: harnessId(options.harness),
    models: [name ?? ""],
    isolate: options.isolate,
    notice,
  });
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

// A remainder's row: its size, the roots the differences sit under, and, with no home given, where the live side ran.
function remainderVerdict(remainder: Remainder, home: string | undefined): FailedVerdict<"check"> {
  const roots = [...new Set(remainder.entries.map((entry) => String(entry.keys[0] ?? entry.path)))];
  const where = home === undefined ? `; ${SCRATCH_HOME_LINE}` : "";
  const detail = `${remainder.entries.length} entries under ${roots.join(", ")}${where}`;

  return { step: "check", outcome: "failed", class: REMAINDER, detail, dropped: [] };
}

function countsOf(document: SessionDocument): string {
  return `${document.trajectory.trajectories.length} trajectories, ${stepCount(document)} steps`;
}

/**
 * Run the five steps on one session file: `lay`, then `from`; the other three each on their own.
 *
 * @throws {MismatchedHarnessError} the settled harness carries a binary of another version
 * @throws {Error} the harness names no plug-in, or the temp root cannot be made (the machine's temp directory is at
 *   fault for every file); an `outDir` that cannot be made or is not empty, like any step's own failure, is its row
 */
export async function verify(options: VerifyOptions): Promise<VerifyResult> {
  const notice = options.notice ?? SILENT;
  const plugin = pluginOf(options.harness);
  // An empty `model` is none, as `request` takes it; the trajectory's stands in once `from` has read it.
  const override = options.model || undefined;
  let model = override;
  await using stack = new AsyncDisposableStack();
  const rooted: Rooted =
    options.outDir === undefined
      ? { root: stack.use(tempRoot("verbatim-verify-")).path }
      : await keptFolder(options.outDir);
  const layout = layoutUnder(plugin.launch.homeUnder, rooted.root);
  const result = (steps: VerifySteps): VerifyResult => ({
    harness: harnessId(options.harness),
    file: options.file,
    model,
    layout,
    steps,
  });

  const lay = rooted.refused ?? (await layInto(plugin, options, layout.source));
  if (lay.outcome !== "ok") return result(restAfter(lay, skippedVerdict("from", "lay"), "lay"));

  let read: Verdict<"from">;
  // `to` writes under the trajectory's model; the request is derived for the caller's over it.
  let recorded: string | undefined;
  try {
    const document = await from({
      harness: { name: options.harness.name },
      home: layout.source.home,
      id: options.id,
    });
    await writeAtif({ document, path: layout.atif });
    recorded = modelOf(document.trajectory);
    model = override ?? recorded;
    read = ok("from", countsOf(document));
  } catch (error) {
    return result(restAfter(lay, failedVerdict("from", error), "from"));
  }

  const shared = {
    harness: options.harness,
    atif: layout.atif,
    workspace: options.workspace,
    dropUnsupported: options.dropUnsupported,
    isolate: options.isolate,
    notice,
  };
  let wrote: ToVerdict;
  try {
    await ensureProfile(options, notice, recorded);
    const written = await to({ ...shared, home: layout.target.home });
    wrote = { ...ok("to", `${written.dropped.length} dropped`), written };
  } catch (error) {
    wrote = failedVerdict("to", error);
  }

  const inputs = {
    ...shared,
    home: options.home,
    turn: { type: "user", text: options.turn ?? DEFAULT_TURN } as const,
    model: override,
  };
  let derived: Verdict<"derived">;
  try {
    await ensureProfile(options, notice, model);
    const made = await request({ ...inputs, live: false });
    derived = ok("derived", `${made.request.messages?.length ?? 0} messages`);
  } catch (error) {
    derived = failedVerdict("derived", error);
  }

  let check: Verdict<"check">;
  try {
    const remainder = await requestCheck(inputs);
    check =
      remainder.entries.length === 0
        ? ok("check", "no remainder")
        : remainderVerdict(remainder, options.home);
  } catch (error) {
    check = failedVerdict("check", error);
  }

  return result({ lay, from: read, to: wrote, derived, check });
}
