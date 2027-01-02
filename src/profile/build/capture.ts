// The probe stage of a build: each suite run in a sandbox of its own under the pool's permits, twice resumed and,
// where the plug-in derives the continuous history, once as one process; the binary's listing read first in a
// sandbox of the build's own where the launch reads one; and what the later stages read off a capture: its first
// call, its last user turn, its compaction, each call's live request and slot values, its exemplars and side calls.

import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { uniqBy } from "es-toolkit";
import type {
  CapturedUnder,
  ListingInput,
  Harness as Plugin,
} from "../../harnesses/contract/harness/harness.ts";
import { callerUser } from "../../harnesses/contract/harness/launch.ts";
import type { Binary } from "../../harnesses/contract/records/records.ts";
import type { Answered } from "../../recorder/records.ts";
import type { Request } from "../../request/records.ts";
import type { FenceChoice, PickedFence } from "../../sandbox/fence/select/records.ts";
import { harnessEnvironment, recorderEndpoint } from "../../sandbox/process/environment.ts";
import { sandboxPlacement } from "../../sandbox/process/home.ts";
import { openPickedSandbox, type Sandbox } from "../../sandbox/process/run.ts";
import type { JsonObject } from "../../shared/json.ts";
import { processZone, type SlotValues } from "../measure/slots.ts";
import type { ProbeSuite } from "../probe/runner/records.ts";
import {
  type CapturedTurn,
  type ProbeCapture,
  runContinuousProbe,
  runProbe,
} from "../probe/runner/run.ts";
import {
  CATALOG_EXEMPLAR,
  type Exemplars,
  type LabelRule,
  type LiveRequest,
  labelNotice,
  type ModelLabel,
  modelUnder,
  type SideCall,
  type TurnValues,
} from "../store/records.ts";
import { type BuildFence, type Concurrency, settledInOrder, underPermit } from "./pool.ts";

// A command run of the binary (a listing, a catalog read) asks for no reply, so the launcher's variables point it
// at a loopback port nothing listens on.
const LISTING_ENDPOINT = "http://127.0.0.1:9";

/**
 * What a build runs with; `model` is the string asked for, which every probe and writer turn asks the harness for
 * and the profile is keyed by, or, where the plug-in's listing shows it as a label of an id, that id (`modelUnder`
 * under `rule`: `run` refuses a label under several ids, `record` builds the first's); `provider` is the plug-in's
 * provider identity every run goes under, the launcher's own when absent, the key's other half.
 */
export interface BuildInput {
  readonly plugin: Plugin;
  readonly binary: Binary;
  readonly model: string;
  readonly provider?: string;
  readonly fence: FenceChoice;
  readonly notice: (line: string) => void;
  readonly rule: LabelRule;

  /** Where the probe's requests and session files are copied; absent keeps nothing. */
  readonly evidence?: string;

  /**
   * How many sandboxes the build runs at once: the fence's pool, one per fence for the process, is made with this
   * many permits at its first use, and a build asking another size of a pool already made is refused; absent, the
   * pool as it is, or the fence's cap at its first use.
   */
  readonly concurrency?: Concurrency;
}

/** What a listing's command run of the sandbox's binary is asked under: the model, the provider identity where the plug-in has one, and the session id the launcher's variables name, minted where the caller names none. */
interface ListingOptions {
  readonly model: string;
  readonly provider?: string;
  readonly sessionId?: string;
}

/** One resumed run of the probe suites: every capture in the plug-in's order, and the base suite's, the first of them. */
export interface Run {
  readonly captures: readonly ProbeCapture[];
  readonly base: ProbeCapture;
}

/** A captured turn that drew a model call. */
export type AnsweredTurn = CapturedTurn & { readonly first: Answered };

/** The first compaction a run drew a call for, with the capture it ran in: a plug-in's base suite need not compact. */
export interface CapturedCompaction {
  readonly capture: ProbeCapture;
  readonly turn: AnsweredTurn;
}

/** What the probe stage captured: the two resumed runs and the continuous run's captures. */
interface Captured {
  readonly first: Run;
  readonly second: Run;
  readonly continuous: readonly ProbeCapture[];
}

/** What the launch's listing read in the build's own sandbox: the names the binary shows model ids under, the model the build runs under by them (the asked string, or the id it is a label of), and that model's catalog entry. */
interface Listings {
  readonly labels: readonly ModelLabel[];
  readonly model: string;
  readonly catalog: JsonObject | undefined;
}

/** Whether a captured turn drew a model call, narrowing it to one that did. */
export function answered(turn: CapturedTurn): turn is AnsweredTurn {
  return turn.first !== undefined;
}

/**
 * The slot values of a live turn as read inside the fence where the harness ran (its environment, its view of the
 * files, its call's day), never computed here; a rule that refused there fails the build by its words. The turn's
 * own reading, which its derive takes.
 */
export function readOf(turn: AnsweredTurn, where: string): SlotValues {
  if ("refusal" in turn.slots) {
    throw new Error(`${where}: a slot rule refused inside the fence: ${turn.slots.refusal}`);
  }

  return turn.slots.values;
}

/**
 * The slot values a live turn's request is filled under: the fence's reading with the values the session's store
 * fixed for the turn laid over it (`pinned`, a day the harness took when the session began and keeps printing where
 * the prompt prints the slot).
 */
export function valuesOf(turn: AnsweredTurn, where: string): SlotValues {
  return { ...readOf(turn, where), ...turn.pinned };
}

/**
 * The slot values a live turn's request printed, which its body is marked under and the census reads: the fence's
 * reading, and the values the store pinned for the turn beside it, since the harness prints a pinned value where
 * the prompt prints the slot and the turn's own reading where it announces the change (a date notice on a later
 * day than the epoch's).
 */
export function printedOf(turn: AnsweredTurn, where: string): TurnValues {
  return { read: readOf(turn, where), pinned: turn.pinned };
}

// A plug-in that declares one dialect under the model while the harness speaks another is refused at the first
// capture that shows it.
function checkDialect(input: BuildInput, capture: ProbeCapture): void {
  const declared = input.plugin.dialect(input.model, input.provider);
  for (const turn of capture.turns) {
    const dialect = turn.first?.dialect;
    if (dialect !== undefined && dialect !== declared) {
      throw new Error(
        `the recorder saw ${dialect} calls from ${input.plugin.name} under ${input.model}, whose plug-in declares ${declared}`,
      );
    }
  }
}

async function captureSuite(
  input: BuildInput,
  picked: PickedFence,
  suite: ProbeSuite,
  run: number,
  sandboxes: AsyncDisposableStack,
): Promise<ProbeCapture> {
  const capture = await runProbe(suite, {
    plugin: input.plugin,
    binary: input.binary,
    model: input.model,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    fence: picked,
    sandboxes,
    ...(input.evidence === undefined ? {} : { evidence: join(input.evidence, `run-${run}`) }),
  });
  checkDialect(input, capture);

  return capture;
}

/**
 * What a command run of the sandbox's binary goes with (a plug-in's listing, a catalog read): the launcher's own
 * variables for a run in `sandbox` under `options`, pointed at a loopback endpoint nothing answers with no window,
 * since such a run asks for no reply; and the binary run inside the fence under variables laid over the sandbox's
 * environment.
 */
export async function listingInput(
  plugin: Plugin,
  sandbox: Sandbox,
  binary: Binary,
  options: ListingOptions,
): Promise<ListingInput> {
  const { model, provider, sessionId } = options;
  const variables = await plugin.launch.env({
    ...sandboxPlacement(sandbox),
    endpoint: recorderEndpoint(LISTING_ENDPOINT, plugin.dialect(model)),
    window: undefined,
    model,
    ...(provider === undefined ? {} : { provider }),
    sessionId: sessionId ?? randomUUID(),
    tempDir: sandbox.tempDir,
    runtimeDir: sandbox.runtimeDir,
    // The command program composes the same base inside the fence, this process's account and zone handed in.
    environment: harnessEnvironment(process.env, sandbox, {}, processZone(), callerUser()),
  });

  return {
    binary,
    variables,
    command: (args, timeout, own = {}) => sandbox.command({ args, own, timeout }),
  };
}

/**
 * A sandbox of the build's own around its binary under the picked fence: the default layout, nothing laid, nothing
 * configured, as a suite member's or a listing's run takes it.
 */
export function openBuildSandbox(input: BuildInput, picked: PickedFence): Promise<Sandbox> {
  return openPickedSandbox(picked, {
    harness: input.plugin,
    homeLayout: "default",
    binary: input.binary,
    model: input.model,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    files: () => [],
    configured: [],
  });
}

// The string the build runs under: the id a label resolves to through the listing (`modelUnder` under the build's
// rule), the notice saying so; as asked for an id or a string in no row. Resolved before the runs, since they go
// under the id, as the session's own run did: the profile is keyed by it, where a read of the store under either
// string finds it (GAPS model-labels).
function underLabels(input: BuildInput, labels: readonly ModelLabel[]): string {
  const harness = { name: input.plugin.name, version: input.binary.version };
  const model = modelUnder(harness, labels, input.model, input.rule);
  if (model !== input.model) input.notice(labelNotice(harness, input.model, model));

  return model;
}

/**
 * What the plug-in's launch reads of its binary's listing, in a sandbox of the build's own under the launcher's
 * variables, one leaf under the permits like a suite: the names it shows model ids under, through which the asked
 * string resolves to the model the build runs under (`underLabels`), and that model's catalog entry; the asked
 * string itself and no sandbox where the launch reads neither.
 */
export async function listingsOf(input: BuildInput, fenced: BuildFence): Promise<Listings> {
  const { modelLabels, catalog } = input.plugin.launch;
  if (modelLabels === undefined && catalog === undefined) {
    return { labels: [], model: input.model, catalog: undefined };
  }

  return underPermit(fenced.pool, async () => {
    await using sandbox = await openBuildSandbox(input, fenced.picked);
    const listing = await listingInput(input.plugin, sandbox, input.binary, {
      model: input.model,
      ...(input.provider === undefined ? {} : { provider: input.provider }),
    });
    const labels = modelLabels === undefined ? [] : await modelLabels(listing);
    const model = underLabels(input, labels);

    // Awaited here, so the sandbox stands until the listing's last command has run.
    return {
      labels,
      model,
      catalog: catalog === undefined ? undefined : await catalog(listing, model),
    };
  });
}

// The base suite is the plug-in's first: its prompt is the bare one, and what a later suite's placement files add
// is the plug-in's derive to recompute. The suites run at once, as many as the permits admit, and come back in the
// plug-in's order; the sandboxes stay open on the stack until the derive has run against them.
async function captureRun(
  input: BuildInput,
  run: number,
  fenced: BuildFence,
  sandboxes: AsyncDisposableStack,
): Promise<Run> {
  const captures = await settledInOrder(
    input.plugin
      .probe(input.model)
      .map((suite) =>
        underPermit(fenced.pool, () => captureSuite(input, fenced.picked, suite, run, sandboxes)),
      ),
  );
  const base = captures[0];
  if (base === undefined) throw new Error(`${input.plugin.name} declares no probe suite`);

  return { captures, base };
}

// Each probe suite once more as one process of the plug-in's continuous run, where it declares one: the captures
// the continuous derive is held to, since a resumed turn's request shows a resume and never one process's later
// turn. None for a plug-in that derives the resumed history alone.
async function captureContinuous(
  input: BuildInput,
  fenced: BuildFence,
  sandboxes: AsyncDisposableStack,
): Promise<ProbeCapture[]> {
  if (!input.plugin.continuousHistory.derived) return [];

  return settledInOrder(
    input.plugin.probe(input.model).map((suite) =>
      underPermit(fenced.pool, async () => {
        const capture = await runContinuousProbe(suite, {
          plugin: input.plugin,
          binary: input.binary,
          model: input.model,
          ...(input.provider === undefined ? {} : { provider: input.provider }),
          fence: fenced.picked,
          sandboxes,
          ...(input.evidence === undefined ? {} : { evidence: join(input.evidence, "process") }),
        });
        checkDialect(input, capture);

        return capture;
      }),
    ),
  );
}

/**
 * The two resumed runs and the continuous one at once, each a leaf under the permits; the sandboxes stay open on
 * the stack until the derive has run against them.
 */
export async function captured(
  input: BuildInput,
  fenced: BuildFence,
  sandboxes: AsyncDisposableStack,
): Promise<Captured> {
  const [first, second, continuous] = await settledInOrder([
    captureRun(input, 1, fenced, sandboxes),
    captureRun(input, 2, fenced, sandboxes),
    captureContinuous(input, fenced, sandboxes),
  ]);

  return { first, second, continuous };
}

/** The first turn's call, which every capture the build reads has drawn. */
export function firstAnswered(capture: ProbeCapture): AnsweredTurn {
  const turn = capture.turns[0];
  if (turn === undefined || !answered(turn)) {
    throw new Error(`${capture.suite}: the first turn drew no model call`);
  }

  return turn;
}

function firstCall(capture: ProbeCapture): Answered {
  return firstAnswered(capture).first;
}

/** The request of a capture's first call. */
export function firstRequest(capture: ProbeCapture): Request {
  return firstCall(capture).request;
}

/** The text of the run's base suite's first turn where that turn is the user's; empty otherwise. */
export function userTextOf(run: Run): string {
  const firstTurn = run.base.turns[0];

  return firstTurn?.turn.type === "user" ? firstTurn.turn.text : "";
}

/** The first compaction any of `captures` drew a call for, with its capture; none where no suite compacted. */
export function firstCompaction(captures: readonly ProbeCapture[]): CapturedCompaction | undefined {
  for (const capture of captures) {
    const turn = capture.turns.find(
      (candidate): candidate is AnsweredTurn =>
        candidate.turn.type === "compact" && answered(candidate),
    );
    if (turn !== undefined) return { capture, turn };
  }

  return undefined;
}

/**
 * A turn's live request as the build reads it: the head the recorder kept and the body read off the bytes as sent,
 * in the form the plug-in sends while its reading is every pinned value (`Harness.withoutNotices` under `values`;
 * as sent for a plug-in without one), so a build across midnight stores and compares what one inside a day does.
 * The derive's exactness reads the call itself.
 */
export function liveOf(turn: AnsweredTurn, input: BuildInput, values: TurnValues): LiveRequest {
  const { request, body } = turn.first;
  const live: LiveRequest = {
    query: request.query,
    headers: request.headers,
    body: JSON.parse(body) as JsonObject,
  };
  const under: CapturedUnder = {
    model: input.model,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    kind: turn.turn.type,
  };

  return input.plugin.withoutNotices?.(live, values, under) ?? live;
}

/**
 * The turn whose live body the plug-ins clone from: the base suite's last user turn that drew a call. build.ts's
 * draftFields marks that body apart, with the slot values of this turn's own call.
 */
export function lastUserTurn(base: ProbeCapture): AnsweredTurn {
  const lastUser = base.turns.findLast(
    (turn): turn is AnsweredTurn => turn.turn.type === "user" && answered(turn),
  );
  if (lastUser === undefined) throw new Error(`${base.suite}: no user turn drew a model call`);

  return lastUser;
}

/** Every scripted call of every turn of `captures`, in capture and turn order. */
export function allCalls(captures: readonly ProbeCapture[]): Answered[] {
  return captures.flatMap((capture) => capture.turns.flatMap((turn) => [...turn.scriptedCalls]));
}

/** The side calls once each by method and path, in first-seen order. */
export function sideCallsOf(captures: readonly ProbeCapture[]): SideCall[] {
  const calls = captures.flatMap((capture) =>
    capture.sideCalls.map((call): SideCall => ({ method: call.method, path: call.path })),
  );

  return uniqBy(calls, (call) => `${call.method} ${call.path}`);
}

/**
 * One record of each kind across the run's suites, the first suite's record winning, as the plug-in reads them;
 * and the model's catalog entry under `catalog` where the plug-in's launch read one from the binary's listing.
 */
export async function exemplarsOfRun(
  plugin: Plugin,
  run: Run,
  catalog: JsonObject | undefined,
): Promise<Exemplars> {
  const merged = new Map<string, Exemplars[string]>();
  for (const capture of run.captures) {
    const found = await plugin.session.exemplars(capture.files, capture.home);
    for (const [kind, record] of Object.entries(found)) {
      if (!merged.has(kind)) merged.set(kind, record);
    }
  }

  if (catalog !== undefined) {
    merged.set(CATALOG_EXEMPLAR, { type: CATALOG_EXEMPLAR, payload: catalog });
  }

  return Object.fromEntries(merged);
}
