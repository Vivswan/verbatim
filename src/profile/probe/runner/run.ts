// Drives one probe suite through the sandbox: each user step is a resume with the recorder scripted from the model
// steps that follow it, a compact step is the harness's own compaction, and what comes back is every call, the
// session as the plug-in reads it before each turn, and the side calls, which the build reads the profile off.
// The session is the plug-in's throughout: it mints the id, reads the session back, and names its files.
import { copyFile, mkdir, readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { ATIF_SCHEMA_VERSION, type AtifTrajectory } from "../../../atif/document/records.ts";
import type {
  Binary,
  Placement,
  Harness as Plugin,
  SessionDocument,
  SessionFiles,
  Turn,
} from "../../../harnesses/contract/records.ts";
import type { Answered, Recorded, ScriptedTurn } from "../../../recorder/records.ts";
import type { Metrics, Request } from "../../../request/records.ts";
import type { FenceChoice } from "../../../sandbox/fence/select/records.ts";
import type { SandboxRun } from "../../../sandbox/process/records.ts";
import { openSandbox, type Sandbox } from "../../../sandbox/process/run.ts";
import { isMissing, isPresent } from "../../../shared/fs.ts";
import type { JsonObject, JsonValue } from "../../../shared/json.ts";
import type { Fence } from "../../store/records.ts";
import type { ModelStep, ProbeSuite } from "./records.ts";

// What every reply reports, except the last one before a compact step, which reports the plug-in's own number.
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

/** The text the recorder answers a turn the suite scripts nothing for: a compaction, or a written session's next turn. */
export const SUMMARY_TURN: ScriptedTurn = {
  text: "Summary of the session so far: the user asked, the model answered.",
  tool_calls: [],
  stop: "end_turn",
  usage: BASE_USAGE,
};

/** What a probe runs with. */
export interface ProbeOptions {
  readonly plugin: Plugin;
  readonly binary: Binary;
  readonly model: string;
  readonly fence: FenceChoice;
  readonly notice: (line: string) => void;

  /** The sandbox is left open on this stack, so the caller can derive against its placement before disposing. */
  readonly sandboxes: AsyncDisposableStack;

  /** Where each run's requests.jsonl and session files are copied before the sandbox goes; absent keeps nothing. */
  readonly evidence?: string;
}

/** One turn of a suite as the probe saw it. */
export interface CapturedTurn {
  readonly turn: Turn;

  /** The session as the plug-in read it before the turn; a fresh document before the first. */
  readonly before: SessionDocument;

  /** The call the harness made at the turn, request and bytes; absent for a compaction it made no call for. */
  readonly first: Answered | undefined;

  /** Every scripted call of the run, the turn's own first. */
  readonly calls: readonly Answered[];
}

/** What one suite left: its turns, the calls nothing was scripted for, the session files, and where it ran. */
export interface ProbeCapture extends Placement {
  readonly suite: string;
  readonly turns: readonly CapturedTurn[];
  readonly sideCalls: readonly Recorded[];
  readonly files: SessionFiles;
  readonly os: string;
  readonly fence: Fence;
}

/** One turn taken in an open sandbox: the run, and its calls split into scripted ones and the rest. */
export interface TurnOutcome {
  readonly run: SandboxRun;
  readonly calls: readonly Answered[];
  readonly sideCalls: readonly Recorded[];
}

interface Segment {
  readonly turn: Turn;
  readonly replies: ModelStep[];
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

function substituteValue(value: JsonValue, placement: Placement): JsonValue {
  if (typeof value === "string") return substitute(value, placement);
  if (Array.isArray(value)) return value.map((item) => substituteValue(item, placement));
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, substituteValue(item, placement)]),
    );
  }

  return value;
}

function substituteTurn(turn: Turn, placement: Placement): Turn {
  return turn.type === "user" ? { type: "user", text: substitute(turn.text, placement) } : turn;
}

// A suite is user and compact turns, each followed by the replies the recorder gives until the next turn.
function segmentsOf(suite: ProbeSuite): Segment[] {
  const segments: Segment[] = [];

  for (const [index, step] of suite.steps.entries()) {
    if (step.type === "user" || step.type === "compact") {
      segments.push({ turn: step, replies: [] });
      continue;
    }

    const last = segments.at(-1);
    if (last === undefined) {
      throw new Error(`${suite.name}: step ${index + 1} is a model reply before any user turn`);
    }

    last.replies.push(step);
  }

  for (const [index, segment] of segments.entries()) {
    if (segment.turn.type === "user" && segment.replies.length === 0) {
      throw new Error(`${suite.name}: the user turn at segment ${index + 1} scripts no reply`);
    }
  }

  return segments;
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
    arguments: substituteValue(call.arguments, placement) as JsonObject,
  }));

  return {
    text: substitute(reply.text, placement),
    tool_calls: toolCalls,
    stop: toolCalls.length === 0 ? "end_turn" : "tool_use",
    usage,
  };
}

// `beforeCompact` is the usage of the segment's last reply when a compact step follows, else absent.
function scriptedTurns(
  segment: Segment,
  index: number,
  beforeCompact: Metrics | undefined,
  placement: Placement,
): ScriptedTurn[] {
  if (segment.replies.length === 0) return [SUMMARY_TURN];

  return segment.replies.map((reply, at) => {
    const last = at === segment.replies.length - 1;
    const usage = last ? (beforeCompact ?? BASE_USAGE) : BASE_USAGE;

    return scriptedTurn(reply, `call_${index + 1}_${at + 1}`, usage, placement);
  });
}

function isScripted(record: Recorded): record is Answered {
  return record.answer === "scripted";
}

// A scripted tool call's result is the tool_result under its id in the call that followed; nothing else counts.
function resultOf(request: Request, callId: string): string | undefined {
  for (const message of request.messages ?? []) {
    for (const part of message.parts) {
      if (part.type !== "tool_result" || part.call_id !== callId) continue;

      return (part.parts ?? [])
        .filter((inner) => inner.type === "text")
        .map((inner) => inner.text)
        .join("");
    }
  }

  return undefined;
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
      const result = next === undefined ? undefined : resultOf(next.request, id);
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

// The recorder writes its log at the first call, so a turn the harness answered with none left no file; a log
// that is there and cannot be read is raised.
async function readLog(path: string): Promise<Recorded[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if (isMissing(error)) return [];

    throw error;
  }

  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => JSON.parse(line) as Recorded);
}

/**
 * Keep one turn's evidence under `dir/label`: the recorder's log when the turn drew a call (the recorder writes it
 * at the first call, so a compact turn with none has no log), and the session's files under one folder by their
 * base names, so a store of several files (a database and its sidecars) is kept whole.
 */
export async function keepEvidence(
  dir: string,
  label: string,
  requestsLog: string,
  sessionFiles: readonly string[],
): Promise<void> {
  const target = join(dir, label);
  await mkdir(join(target, EVIDENCE_SESSION_DIR), { recursive: true });
  if (isPresent(requestsLog)) await copyFile(requestsLog, join(target, EVIDENCE_LOG));
  for (const path of sessionFiles) {
    await copyFile(path, join(target, EVIDENCE_SESSION_DIR, basename(path)));
  }
}

/** A document with one empty trajectory and no blobs: the session before its first turn. */
export function freshDocument(sessionId: string, agent: string, model: string): SessionDocument {
  const trajectory: AtifTrajectory = {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [],
    trajectories: [
      {
        type: "trajectory",
        trajectory_id: sessionId,
        trajectory: { status: "running", agent: { name: agent, model: { name: model } } },
        steps: [],
      },
    ],
    extensions: [],
  };

  return { trajectory, blobs: new Map() };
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
  return (await plugin.session.read(home, sessionId)) ?? fallback;
}

/** The harness's turn exited non-zero in the sandbox; `detail` is the failure without the run's label. */
export class TurnExitError extends Error {
  readonly detail: string;

  constructor(label: string, detail: string) {
    super(`${label}: ${detail}`);
    this.name = "TurnExitError";
    this.detail = detail;
  }
}

/**
 * Take one turn in an open sandbox and read its log. The recorder writes the log at the first call, so a turn
 * the harness answered with no model call has none, and comes back with no calls.
 *
 * @throws {TurnExitError} the run exited non-zero; the last line of its stderr is in the detail
 */
export async function runTurn(
  sandbox: Sandbox,
  turn: Turn,
  sessionId: string,
  turns: readonly ScriptedTurn[],
  label: string,
): Promise<TurnOutcome> {
  const run = await sandbox.run({ turn, sessionId, turns });
  if (run.exitCode !== 0) {
    throw new TurnExitError(
      label,
      `the ${turn.type} turn exited ${run.exitCode}: ${failureLine(run.stderr)}`,
    );
  }

  const records = await readLog(run.requestsLog);

  return {
    run,
    calls: records.filter(isScripted),
    sideCalls: records.filter((record) => !isScripted(record)),
  };
}

/**
 * Run one suite start to end in its own sandbox.
 *
 * @throws {Error} a step is out of order, a turn failed, the harness called the model a different number of
 *   times than the suite scripted, or a tool result lacks what its step expects
 */
export async function runProbe(suite: ProbeSuite, options: ProbeOptions): Promise<ProbeCapture> {
  const segments = segmentsOf(suite);
  const sandbox = options.sandboxes.use(
    await openSandbox({
      harness: options.plugin,
      homeLayout: "default",
      binary: options.binary,
      model: options.model,
      files: suite.files,
      env: {},
      fence: options.fence,
      notice: options.notice,
    }),
  );
  const placement: Placement = {
    home: sandbox.home,
    osHome: sandbox.osHome,
    workspace: sandbox.workspace,
  };
  const sessionId = options.plugin.session.mint();
  const fresh = freshDocument(sessionId, options.plugin.name, options.model);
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
    const nextIsCompact = segments[index + 1]?.turn.type === "compact";
    const label = `${suite.name} segment ${index + 1}`;

    const scripted = scriptedTurns(
      segment,
      index,
      nextIsCompact ? beforeCompact : undefined,
      placement,
    );
    const outcome = await runTurn(sandbox, turn, sessionId, scripted, label);
    checkReplies(suite.name, index, segment, scripted, outcome.calls);
    if (options.evidence !== undefined) {
      await keepEvidence(
        options.evidence,
        `${suite.name}/${index + 1}-${turn.type}`,
        outcome.run.requestsLog,
        options.plugin.session.files(sandbox.home, sessionId),
      );
    }

    turns.push({ turn, before, first: outcome.calls[0], calls: outcome.calls });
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
    suite: suite.name,
    turns,
    sideCalls,
    files: { sessionId, paths },
    os: last.run.os,
    fence: sandbox.fence,
  };
}
