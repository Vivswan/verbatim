// Drives one probe suite through the sandbox: each user step is a resume with the recorder scripted from the model
// steps that follow it, a compact step is the harness's own compaction, and what comes back is every call, the
// session as the plug-in reads it before each turn, and the side calls, which the build reads the profile off.
// The session is the plug-in's throughout: it mints the id, reads the session back, and names its files. The
// continuous probe drives the same suite as one process of the plug-in's continuous run, every user step typed into
// it up to the first compact step, the session read between turns from the copies the run leaves.
import { copyFile, cp, mkdir } from "node:fs/promises";
import { basename, join } from "node:path";
import { takeWhile } from "es-toolkit";
import { ATIF_SCHEMA_VERSION, type AtifTrajectory } from "../../../atif/document/records.ts";
import type { Harness as Plugin } from "../../../harnesses/contract/harness/harness.ts";
import type {
  Binary,
  Placement,
  SessionDocument,
  SessionFiles,
  Turn,
} from "../../../harnesses/contract/records/records.ts";
import { sessionDocumentOf } from "../../../harnesses/contract/records/stream.ts";
import { appendRecord } from "../../../recorder/log.ts";
import type { Answered, Recorded, ScriptedTurn } from "../../../recorder/records.ts";
import type { Metrics } from "../../../request/records.ts";
import { toolResultText } from "../../../request/util.ts";
import type { PickedFence } from "../../../sandbox/fence/select/records.ts";
import { sandboxPlacement } from "../../../sandbox/process/home.ts";
import type {
  LaidFile,
  RunInput,
  SandboxRun,
  SlotReading,
} from "../../../sandbox/process/records.ts";
import { openPickedSandbox, type Sandbox } from "../../../sandbox/process/run.ts";
import { isPresent } from "../../../shared/fs.ts";
import { type JsonObject, mapStrings } from "../../../shared/json.ts";
import type { SlotValues } from "../../measure/slots.ts";
import type { Fence, LiveRequest } from "../../store/records.ts";
import type { ModelStep, ProbeFile, ProbeSuite } from "./records.ts";
import { materializeRepository } from "./repository.ts";
import { beforeCompaction, type Segment, segmentsOf } from "./segments.ts";

// What a reply reports when its step names no counts of its own; the last reply before a compact step reports the
// plug-in's own number over either.
const BASE_USAGE: Metrics = {
  input_tokens: 1200,
  output_tokens: 40,
  cache_read_tokens: 0,
  cache_write_tokens: 0,
  reasoning_tokens: 0,
};

// The marks a suite's text carries for the sandbox's workspace and harness home.
const WORKSPACE_MARK = "{workspace}";
const HOME_MARK = "{home}";

// Where a turn's evidence keeps the recorder's log and the session's files.
const EVIDENCE_LOG = "requests.jsonl";
const EVIDENCE_SESSION_DIR = "session";
const EVIDENCE_TREE_DIR = "tree";
// Where a sandbox keeps the copies of its tree taken as each turn began, under its own root, so they go with it.
const TREES_DIR = "trees";
const HOMES_DIR = "homes";

// The mode a suite's file is laid with: a plain file's.
const TEXT_MODE = 0o644;

/** The text the recorder answers a turn the suite scripts nothing for: a compaction, or a written session's next turn. */
export const SUMMARY_TURN: ScriptedTurn = {
  text: "Summary of the session so far: the user asked, the model answered.",
  tool_calls: [],
  stop: "end_turn",
  usage: BASE_USAGE,
};

/**
 * What the recorder answers a live turn outside a suite with, in order. First the generic text: an ordinary turn
 * takes it as before, and a harness that judges a summary by its template refuses it and asks again with its
 * nudge. Then, for a harness whose plug-in says its compaction asks again, the reply the plug-in's own probe scripts
 * after its first compact step under `model`, which that template accepts, where the probe holds one. A harness
 * that takes the first reply gets the generic text alone, so a later call of its turn gets the recorder's done turn
 * and never the probe's summary. A due turn's first request is the compaction's either way.
 */
export function liveTurns(plugin: Pick<Plugin, "probe" | "launch">, model: string): ScriptedTurn[] {
  if (!plugin.launch.compactionAsksAgain) return [SUMMARY_TURN];

  for (const suite of plugin.probe(model)) {
    const at = suite.steps.findIndex((step) => step.type === "compact");
    const reply = at === -1 ? undefined : suite.steps[at + 1];
    if (reply?.type === "model") return [SUMMARY_TURN, { ...SUMMARY_TURN, text: reply.text }];
  }

  return [SUMMARY_TURN];
}

/** What a probe runs with; `provider` is the harness's provider identity the runs go under, the launcher's own when absent. */
export interface ProbeOptions {
  readonly plugin: Plugin;
  readonly binary: Binary;
  readonly model: string;
  readonly provider?: string;
  /** The fence every sandbox of the build runs through, picked once by the build. */
  readonly fence: PickedFence;

  /** The sandbox is left open on this stack, so the caller can derive against its placement before disposing. */
  readonly sandboxes: AsyncDisposableStack;

  /** Where each run's requests.jsonl and session files are copied before the sandbox goes; absent keeps nothing. */
  readonly evidence?: string;

  /** How a user turn is driven: as the launcher drives one, or, under `report`, through the plug-in's settings spec so the binary's settings report reaches stderr. */
  readonly drive?: RunInput["drive"];
}

/** A call the recorder answered with a scripted turn: what the probe measures a turn by. */
type ScriptedCall = Answered & { readonly answer: "scripted" };

/** One turn of a suite as the probe saw it, made by `capturedTurn` so the first call is the list's own. */
export interface CapturedTurn {
  readonly turn: Turn;

  /** The session as the plug-in read it before the turn; a fresh document before the first. */
  readonly before: SessionDocument;

  /** The tree the turn is derived under: a copy of the workspace as the turn began for a resumed turn, the opening's copy for every turn of one process; a suite's model may edit a file between turns. */
  readonly tree: string;

  /** The harness home the turn is derived under: a copy as the turn began, whose store holds the session as the harness held it then (its instruction epoch among it), where the home after the run holds the session as every later turn left it. */
  readonly home: string;

  /** The slot values the session's store fixed for the turn over the ones read where the harness ran (the plug-in's `pinned`), which the turn's live request is marked under; none for a store that fixes nothing. */
  readonly pinned: SlotValues;

  /** The call the harness made at the turn, request and bytes; absent for a compaction it made no call for. */
  readonly first: ScriptedCall | undefined;

  /** Every scripted call of the turn's run, the turn's own first. */
  readonly scriptedCalls: readonly ScriptedCall[];

  /** The turn's slot values as read where the harness ran, or the rule's refusal. */
  readonly slots: SlotReading;

  /** What the harness and the inner program wrote to stderr during the turn: the binary's own settings report, where the run was driven for it. */
  readonly stderr: string;
}

/** What one suite left: its turns, the calls nothing was scripted for, the session files, and where it ran, the sandbox's temp directory included. */
export interface ProbeCapture extends Placement {
  /** The temp directory the harness had, the sandbox's own: what the temp slot's rule fills for the run. */
  readonly temp: string;

  readonly suite: string;
  readonly turns: readonly CapturedTurn[];
  readonly sideCalls: readonly Recorded[];
  readonly files: SessionFiles;
  readonly os: string;
  readonly fence: Fence;
}

/** One turn taken in an open sandbox: the run, and its calls split into the scripted ones and the rest. */
export interface TurnOutcome {
  readonly run: SandboxRun;
  readonly scriptedCalls: readonly ScriptedCall[];
  readonly sideCalls: readonly Recorded[];
}

// A runtime prints a code excerpt before the message and a stack after it; the message is the last line that
// is neither indented nor a frame.
function failureLine(text: string): string {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const message = lines.findLast(
    (line) => !/^\s/.test(line) && !line.startsWith("at ") && !/^\d+ \|/.test(line),
  );

  return message ?? lines.at(-1) ?? "";
}

function substitute(text: string, placement: Placement): string {
  return text.replaceAll(WORKSPACE_MARK, placement.workspace).replaceAll(HOME_MARK, placement.home);
}

function substituteTurn(turn: Turn, placement: Placement): Turn {
  return turn.type === "user" ? { type: "user", text: substitute(turn.text, placement) } : turn;
}

// A user turn's text with the placement's marks filled; the segments a process is fed are user turns, the compact
// step and what follows it never among them.
function textOf(turn: Turn, placement: Placement): string {
  if (turn.type !== "user") throw new Error("a compact step is never typed into a process");

  return substitute(turn.text, placement);
}

// One recorder answer per model step: its text, and its tool calls under ids the harness answers to.
function scriptedTurn(
  reply: ModelStep,
  id: string,
  usage: Metrics,
  placement: Placement,
): ScriptedTurn {
  const toolCalls = reply.tool_calls.map((call, index) => ({
    id: `${id}_${index + 1}`,
    name: call.name,
    arguments: mapStrings(call.arguments, (text) => substitute(text, placement)) as JsonObject,
  }));

  return {
    text: substitute(reply.text, placement),
    tool_calls: toolCalls,
    stop: toolCalls.length === 0 ? "end_turn" : "tool_use",
    usage,
  };
}

/** The first user turn of `suite` as one run takes it in `placement`: the turn with the placement's marks filled, and the replies scripted for it. */
export function openingTurn(
  suite: ProbeSuite,
  placement: Placement,
): { readonly turn: Turn; readonly scripted: readonly ScriptedTurn[] } {
  const [segment] = segmentsOf(suite);
  if (segment === undefined) throw new Error(`${suite.name}: the suite has no steps`);

  return {
    turn: substituteTurn(segment.turn, placement),
    scripted: scriptedTurns(segment, 0, undefined, placement),
  };
}

/** The live request one answered call carried: its query, its headers, and its body parsed. */
export function liveRequestOf(call: Answered): LiveRequest {
  return {
    query: call.request.query,
    headers: call.request.headers,
    body: JSON.parse(call.body) as JsonObject,
  };
}

/** The recorder's answers for one segment: a reply per model step under its own counts, else the base; `beforeCompact` is the usage of the segment's last reply when a compact step follows, else absent; a segment with no reply gets the summary. */
export function scriptedTurns(
  segment: Segment,
  index: number,
  beforeCompact: Metrics | undefined,
  placement: Placement,
): ScriptedTurn[] {
  if (segment.replies.length === 0) return [SUMMARY_TURN];

  return segment.replies.map((reply, at) => {
    const last = at === segment.replies.length - 1;
    const own = reply.usage ?? BASE_USAGE;
    const usage = last ? (beforeCompact ?? own) : own;

    return scriptedTurn(reply, `call_${index + 1}_${at + 1}`, usage, placement);
  });
}

function isScripted(record: Recorded): record is ScriptedCall {
  return record.answer === "scripted";
}

/** Where a turn is derived: the tree and the harness home as the turn began, and the slot values the home's store fixed for it (the plug-in's `pinned`). */
interface TurnPaths {
  readonly tree: string;
  readonly home: string;
  readonly pinned: SlotValues;
}

/** The paths a resumed turn is derived under, copied as the turn begins under the label the turn goes by, with the values the copied home's store fixes for the session. */
export async function turnPaths(
  plugin: Plugin,
  sandbox: Sandbox,
  sessionId: string,
  label: string,
): Promise<TurnPaths> {
  const tree = await treeSnapshot(sandbox, label);
  const home = await homeSnapshot(sandbox, label);

  return { tree, home, pinned: plugin.session.pinned?.(home, sessionId) ?? {} };
}

/** One captured turn from its run's outcome: the first scripted call is the turn's own, absent for a turn that drew none. */
export function capturedTurn(
  turn: Turn,
  before: SessionDocument,
  paths: TurnPaths,
  outcome: TurnOutcome,
): CapturedTurn {
  const { scriptedCalls } = outcome;

  return {
    turn,
    before,
    ...paths,
    first: scriptedCalls[0],
    scriptedCalls,
    slots: outcome.run.slots,
    stderr: outcome.run.stderr,
  };
}

// The call after a scripted tool call carries its result under the call's id; the step says what it must contain.
function checkReplies(
  suite: string,
  index: number,
  segment: Segment,
  turns: readonly ScriptedTurn[],
  calls: readonly Answered[],
): void {
  if (segment.turn.type === "user" && calls.length !== segment.replies.length) {
    throw new Error(
      `${suite}: the user turn at segment ${index + 1} drew ${calls.length} model call(s) for ${segment.replies.length} scripted replies`,
    );
  }

  for (const [at, reply] of segment.replies.entries()) {
    for (const [position, call] of reply.tool_calls.entries()) {
      const id = turns[at]?.tool_calls[position]?.id ?? "";
      const next = calls[at + 1];
      const result = next === undefined ? undefined : toolResultText(next.request, id);
      if (result === undefined) {
        throw new Error(
          `${suite}: the harness returned no result for ${call.name} (${id}) at segment ${index + 1}`,
        );
      }

      if (!result.includes(call.expect.result_contains)) {
        throw new Error(
          `${suite}: the result of ${call.name} (${id}) at segment ${index + 1} does not contain ${JSON.stringify(call.expect.result_contains)}`,
        );
      }
    }
  }
}

/**
 * Keep one turn's evidence under `dir/label`: the turn's calls, the recorder's log when the turn's run has one of
 * its own (the recorder writes it at the first call, so a compact turn with none has no log) or the turn's own
 * slice of a process's log written as one, the session's files under one folder by their base names, so a
 * store of several files (a database and its sidecars) is kept whole, and the tree the turn is derived under.
 */
export async function keepEvidence(
  dir: string,
  label: string,
  calls: string | readonly Recorded[],
  sessionFiles: readonly string[],
  tree: string,
): Promise<void> {
  const target = join(dir, label);
  await mkdir(join(target, EVIDENCE_SESSION_DIR), { recursive: true });
  await cp(tree, join(target, EVIDENCE_TREE_DIR), { recursive: true });
  if (typeof calls === "string") {
    if (isPresent(calls)) await copyFile(calls, join(target, EVIDENCE_LOG));
  } else {
    for (const call of calls) await appendRecord(join(target, EVIDENCE_LOG), call);
  }
  for (const path of sessionFiles) {
    await copyFile(path, join(target, EVIDENCE_SESSION_DIR, basename(path)));
  }
}

/** A document with one empty trajectory and no blobs: the session before its first turn. */
export function freshDocument(
  sessionId: string,
  agent: string,
  model: string,
  provider: string | undefined,
): SessionDocument {
  const named = provider === undefined ? { name: model } : { name: model, provider };
  const trajectory: AtifTrajectory = {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [],
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: sessionId,
        trajectory: { status: "running", agent: { name: agent, model: named } },
        steps: [],
      },
    ],
    extensions: [],
  };

  return { trajectory, blobs: new Map() };
}

/** The sandbox's tree as it stands, copied under the sandbox's root for the turn `label` names to be derived under. */
async function treeSnapshot(sandbox: Sandbox, label: string): Promise<string> {
  const copy = join(sandbox.root, TREES_DIR, label);
  await cp(sandbox.tree, copy, { recursive: true });

  return copy;
}

/** The sandbox's harness home as it stands, copied under the sandbox's root for the turn `label` names to be derived under: the session's store as the harness holds it before the turn. */
async function homeSnapshot(sandbox: Sandbox, label: string): Promise<string> {
  const copy = join(sandbox.root, HOMES_DIR, label);
  await cp(sandbox.home, copy, { recursive: true });

  return copy;
}

/**
 * The session under a home as the plug-in reads it, or `fallback` when the plug-in says the harness has not
 * written it yet. Anything else the read raises is raised.
 */
export async function sessionSnapshot(
  plugin: Plugin,
  home: string,
  sessionId: string,
  fallback: SessionDocument,
): Promise<SessionDocument> {
  const stream = await plugin.session.read(home, sessionId);

  return stream === undefined ? fallback : sessionDocumentOf(stream);
}

/** The harness's turn exited non-zero in the sandbox; `detail` is the failure without the run's label, `exitCode` and `stderr` the run's own. */
export class TurnExitError extends Error {
  readonly detail: string;
  readonly exitCode: number;
  readonly stderr: string;

  constructor(label: string, detail: string, run: { exitCode: number; stderr: string }) {
    super(`${label}: ${detail}`);
    this.name = "TurnExitError";
    this.detail = detail;
    this.exitCode = run.exitCode;
    this.stderr = run.stderr;
  }
}

/**
 * Take one turn in an open sandbox and split the calls its run logged into the scripted ones and the rest; a turn
 * the harness answered with no model call comes back with none.
 *
 * @throws {TurnExitError} the run exited non-zero; the last line of its stderr is in the detail
 */
export async function runTurn(
  sandbox: Sandbox,
  turn: Turn,
  sessionId: string,
  turns: readonly ScriptedTurn[],
  label: string,
  drive?: RunInput["drive"],
): Promise<TurnOutcome> {
  const run = await sandbox.run({
    turn,
    sessionId,
    turns,
    ...(drive === undefined ? {} : { drive }),
  });
  if (run.exitCode !== 0) {
    throw new TurnExitError(
      label,
      `the ${turn.type} turn exited ${run.exitCode}: ${failureLine(run.stderr)}`,
      run,
    );
  }

  return {
    run,
    scriptedCalls: run.calls.filter(isScripted),
    sideCalls: run.calls.filter((record) => !isScripted(record)),
  };
}

/** Whether the harness compacts through a provider route under `provider`, which the recorder cannot answer. */
export function compactsRemotely(
  plugin: Pick<Plugin, "providers">,
  provider: string | undefined,
): boolean {
  return (
    plugin.providers?.some((own) => own.id === provider && own.compaction === "remote") === true
  );
}

// The sandbox a suite runs in: its files laid, the fence the options name, and the workspace made into the suite's
// repository where it declares one, before the harness reads the tree.
async function suiteSandbox(suite: ProbeSuite, options: ProbeOptions): Promise<Sandbox> {
  const sandbox = options.sandboxes.use(
    await openPickedSandbox(options.fence, {
      harness: options.plugin,
      homeLayout: "default",
      binary: options.binary,
      model: options.model,
      ...(options.provider === undefined ? {} : { provider: options.provider }),
      files: (placement) => suite.files(placement).map(laidText),
      configured: [],
    }),
  );
  if (suite.repository !== undefined) {
    const placement = sandboxPlacement(sandbox);
    await materializeRepository(placement.tree, suite.repository, suite.files(placement));
  }

  return sandbox;
}

/**
 * Run one suite as one process of the plug-in's continuous run, every user step up to the first compact step typed
 * into it in order (a compaction in one process is not driven), in its own sandbox: the session before each turn is
 * read from the copy the run left after the turn before, and each turn's calls are its slice of the one log.
 *
 * @throws {Error} the plug-in declares no continuous run, a step is out of order, the process failed, the harness
 *   called the model a different number of times than the suite scripted, or a tool result lacks what its step expects
 */
export async function runContinuousProbe(
  suite: ProbeSuite,
  options: ProbeOptions,
): Promise<ProbeCapture> {
  const segments = segmentsOf(suite);
  const driven = takeWhile(segments, (segment) => segment.turn.type === "user");
  const sandbox = await suiteSandbox(suite, options);
  const placement = sandboxPlacement(sandbox);
  const sessionId = options.plugin.session.mint();
  const fresh = freshDocument(sessionId, options.plugin.name, options.model, options.provider);
  const scripted = driven.map((segment, index) =>
    scriptedTurns(segment, index, undefined, placement),
  );
  const label = `${suite.name} as one process`;
  // The continuous captures carried no listing read anew after the opening, so every turn of one process is
  // derived under the opening's copy.
  const tree = await treeSnapshot(sandbox, "process");

  const run = await sandbox.drive({
    kind: "process",
    sessionId,
    segments: driven.map((segment, index) => ({
      text: textOf(segment.turn, placement),
      turns: scripted[index] ?? [],
    })),
  });
  if (run.exitCode !== 0) {
    throw new TurnExitError(
      label,
      `the process exited ${run.exitCode}: ${failureLine(run.stderr)}`,
      run,
    );
  }
  if (run.turns.length !== driven.length) {
    throw new Error(`${label}: ${run.turns.length} turns answered of ${driven.length}`);
  }

  const turns: CapturedTurn[] = [];
  let from = 0;
  for (const [index, segment] of driven.entries()) {
    const record = run.turns[index] as (typeof run.turns)[number];
    const before =
      index === 0
        ? fresh
        : await sessionSnapshot(
            options.plugin,
            (run.turns[index - 1] as (typeof run.turns)[number]).sessionHome,
            sessionId,
            fresh,
          );
    const calls = run.calls.slice(from, record.calls);
    from = record.calls;
    const own = scripted[index] ?? [];
    checkReplies(suite.name, index, segment, own, calls.filter(isScripted));
    if (options.evidence !== undefined) {
      await keepEvidence(
        options.evidence,
        `${suite.name}/process-${index + 1}-user`,
        calls,
        options.plugin.session.files(record.sessionHome, sessionId),
        tree,
      );
    }
    // One process holds its home for every turn, so the home as the run left it is each turn's, which pins nothing.
    turns.push(
      capturedTurn(
        substituteTurn(segment.turn, placement),
        before,
        { tree, home: sandbox.home, pinned: {} },
        {
          run,
          scriptedCalls: calls.filter(isScripted),
          sideCalls: calls.filter((record) => !isScripted(record)),
        },
      ),
    );
  }

  const paths = options.plugin.session.files(sandbox.home, sessionId);
  if (paths.length === 0) {
    throw new Error(`${label}: the harness left no session file for ${sessionId}`);
  }

  return {
    ...placement,
    suite: suite.name,
    turns,
    sideCalls: run.calls.filter((record) => !isScripted(record)),
    files: { sessionId, paths },
    os: run.os,
    fence: sandbox.fence,
    temp: sandbox.tempDir,
  };
}

/** A suite's file as the sandbox lays it: its text as UTF-8 bytes, with a plain file's mode. */
export function laidText(file: ProbeFile): LaidFile {
  return {
    kind: "file",
    root: file.root,
    path: file.path,
    bytes: Buffer.from(file.text),
    mode: TEXT_MODE,
  };
}

/**
 * Run one suite start to end in its own sandbox; under a provider that compacts remotely, up to its compact step,
 * since the recorder answers a model turn and not the provider's compaction route (measured on a harness under its
 * built-in provider: the compact turn exited on "Failed to run pre-sampling compact").
 *
 * @throws {Error} the suite refuses the placement, a step is out of order, a turn failed, the harness called the
 *   model a different number of times than the suite scripted, or a tool result lacks what its step expects
 */
export async function runProbe(suite: ProbeSuite, options: ProbeOptions): Promise<ProbeCapture> {
  const segments = compactsRemotely(options.plugin, options.provider)
    ? beforeCompaction(segmentsOf(suite))
    : segmentsOf(suite);
  const sandbox = await suiteSandbox(suite, options);
  const placement = sandboxPlacement(sandbox);
  const refused = suite.refusal?.(placement);
  if (refused !== undefined) throw new Error(refused);

  const sessionId = options.plugin.session.mint();
  const fresh = freshDocument(
    sessionId,
    options.plugin.name,
    options.model,
    options.provider ?? options.plugin.ownProvider,
  );
  const beforeCompact: Metrics = {
    ...BASE_USAGE,
    input_tokens: options.plugin.launch.tokensBeforeCompact,
  };
  const turns: CapturedTurn[] = [];
  const sideCalls: Recorded[] = [];
  let last: TurnOutcome | undefined;

  for (const [index, segment] of segments.entries()) {
    const before = await sessionSnapshot(options.plugin, sandbox.home, sessionId, fresh);
    const turn = substituteTurn(segment.turn, placement);
    const paths = await turnPaths(options.plugin, sandbox, sessionId, `${index + 1}-${turn.type}`);
    const nextIsCompact = segments[index + 1]?.turn.type === "compact";
    const label = `${suite.name} segment ${index + 1}`;

    const scripted = scriptedTurns(
      segment,
      index,
      nextIsCompact ? beforeCompact : undefined,
      placement,
    );
    const outcome = await runTurn(sandbox, turn, sessionId, scripted, label, options.drive);
    checkReplies(suite.name, index, segment, scripted, outcome.scriptedCalls);
    if (options.evidence !== undefined) {
      await keepEvidence(
        options.evidence,
        `${suite.name}/${index + 1}-${turn.type}`,
        outcome.run.requestsLog,
        options.plugin.session.files(sandbox.home, sessionId),
        paths.tree,
      );
    }

    turns.push(capturedTurn(turn, before, paths, outcome));
    sideCalls.push(...outcome.sideCalls);
    last = outcome;
  }

  if (last === undefined) throw new Error(`${suite.name}: the suite has no steps`);

  const paths = options.plugin.session.files(sandbox.home, sessionId);
  if (paths.length === 0) {
    throw new Error(`${suite.name}: the harness left no session file for ${sessionId}`);
  }

  return {
    ...placement,
    temp: sandbox.tempDir,
    suite: suite.name,
    turns,
    sideCalls,
    files: { sessionId, paths },
    os: last.run.os,
    fence: sandbox.fence,
  };
}
