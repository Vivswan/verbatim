// What the codex writer tests share: the fixture rollouts and the profile they were built with, a scratch home per
// test, the written file as its lines, the read-back expectation (each step as given, less what the walk refused,
// plus what GAPS names as the store's own on read back: a minted response id, the document's model, a blob's size,
// a time the given left to the store), and the step edits a test applies. Apart from the tests so that
// differential.test.ts (the differential), write.test.ts (the rollout shape), and write-items.test.ts (ids, retained
// lines, rendering) all read it and none imports another.
import { expect } from "bun:test";
import { mkdirSync, mkdtempDisposableSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { updateInUnsafe } from "@thi.ng/paths";
import { omit } from "es-toolkit";
import { jsonl } from "js-jsonl";
import { type Blobs, sha256Urn } from "../../../../src/atif/document/blobs.ts";
import { markedStep, modelOf, rootTrajectory } from "../../../../src/atif/document/model.ts";
import {
  type AtifTrajectory,
  type ContentPart,
  type Step,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../../src/atif/v2/read.ts";
import { turnEndOf } from "../../../../src/harnesses/codex/harness/end-state.ts";
import { harness } from "../../../../src/harnesses/codex/harness/harness.ts";
import type {
  PartExtension,
  StepExtension,
  TrajectoryExtension,
} from "../../../../src/harnesses/codex/harness/records.ts";
import { read } from "../../../../src/harnesses/codex/session/read.ts";
import { write } from "../../../../src/harnesses/codex/session/write.ts";
import { planItems } from "../../../../src/harnesses/codex/store/plan.ts";
import {
  extensionOf,
  freshRolloutName,
  isKeptRecord,
  keptExtension,
  parseRolloutName,
  renderRolloutName,
} from "../../../../src/harnesses/codex/store/util.ts";
import { admittedStep } from "../../../../src/harnesses/codex/walk/steps.ts";
import { unsupportedFields } from "../../../../src/harnesses/codex/walk/walk.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { withoutFields } from "../../../../src/harnesses/contract/walk/paths.ts";
import { DERIVED_HEADER } from "../../../../src/harnesses/contract/walk/walk.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { dataUrlOf } from "../../../../src/shared/data-url.ts";
import { type FieldKey, isJsonObject, type JsonObject } from "../../../../src/shared/json.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { fixtureProfile } from "../../../helpers/profile/fixtures.ts";
import { edited, planted } from "../../census/record-contract.ts";
import { brokenInvariants } from "../store/invariants.ts";

export const FIXTURES = resolve(import.meta.dir, "../../../fixtures/sessions/codex");
const ATIF_FIXTURES = resolve(import.meta.dir, "../../../fixtures/atif");
/** The hand-authored profile, under the current digests so it reads as current. */
export const PROFILE: Profile = fixtureProfile(harness);
export const WORKSPACE = "/home/example/project";
/** The agent's mirror of the base text, by its path in a session document. */
export const MIRROR_PATH = [
  "trajectories",
  0,
  "trajectory",
  "agent",
  "system_instructions",
] as const;
export const ROLLOUTS = [
  "text-turn.jsonl",
  "tool-calls.jsonl",
  "reasoning-and-custom-tool.jsonl",
  "second-turn.jsonl",
  "compaction.jsonl",
  "seeded.jsonl",
  "raw-arguments.jsonl",
  "two-answers.jsonl",
  "two-messages.jsonl",
  "lite.jsonl",
  "multi-agent.jsonl",
  "exec-update.jsonl",
  "legacy.jsonl",
  "openai.jsonl",
  "local-shell.jsonl",
  "web-search.jsonl",
  "carried-items.jsonl",
  "settings-record.jsonl",
];
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/**
 * The hand-authored reverted pair under FIXTURES/reverted, as Codex 0.180.0's `thread/revert` leaves one: the base
 * holds two turns, the child names the base's first nine lines (`cut`, `offset`) as its history and carries a third
 * turn; the base's second turn is the reverted tail, which no reading of the child reaches.
 */
export const REVERTED = {
  dir: join(FIXTURES, "reverted"),
  thread: "00000000-0000-4000-8000-000000000011",
  rollout: "00000000-0000-7000-8000-000000000012",
  base: "rollout-2026-03-04T12-00-00-00000000-0000-4000-8000-000000000011.jsonl",
  child:
    "rollout-2026-03-04T12-10-00-00000000-0000-4000-8000-000000000011_00000000-0000-7000-8000-000000000012.jsonl",
  cut: 9,
  offset: 5703,
} as const;
const STORE = "(the store's)";
export const NEXT_TURN = { type: "user", text: "Next." } as const;
export const PLACEMENT = {
  home: "/home/example/.codex",
  userHome: "/home/example",
  workspace: WORKSPACE,
  tree: WORKSPACE,
};
// The derivation's slots are the caller's: the date the fixtures were recorded on, and one model, so the
// comparison is over what the document gives the request (the trajectory's own model fallback is pinned in
// derive.test.ts).
export const RECORDED = { date: "2026-03-04", model: "example-model" };
// The harness blocks the differential writes as steps (GAPS `block-by-text`): the AGENTS.md block has two heading
// forms, bare (the removal notice's) and naming the directory, each followed at once by the INSTRUCTIONS tag, and
// a heading that goes on any other way is a person's text.
export const AGENTS_REMOVAL =
  "# AGENTS.md instructions\n\n<INSTRUCTIONS>\nThe previously provided AGENTS.md instructions no longer apply.\n</INSTRUCTIONS>";
export const AGENTS_DIRECTORY_HEADING = "# AGENTS.md instructions for ";
export const INSTRUCTIONS_TAG = "\n\n<INSTRUCTIONS>\n";
export const AGENTS_CHECKLIST = "# AGENTS.md instructions checklist\n\n- keep it short";

export interface Line {
  readonly timestamp: string;
  readonly type: string;
  /** Absent on a legacy-mode rollout's lines, which Codex numbers none of. */
  readonly ordinal?: number;
  readonly payload: Record<string, unknown>;
  readonly metadata?: Record<string, unknown>;
}

/** A paginated line's ordinal; a line without one is no line these edits were written for. */
export function ordinalOf(line: Line): number {
  if (line.ordinal === undefined) throw new Error(`the ${line.type} line carries no ordinal`);

  return line.ordinal;
}

/** What a write left: the newest file's path, every file's oldest first, the session id, and the lines of all the files in order. */
export interface Written {
  readonly path: string;
  readonly paths: readonly string[];
  readonly sessionId: string;
  readonly lines: Line[];
}

export async function withHome<T>(run: (home: string) => Promise<T>): Promise<T> {
  using home = mkdtempDisposableSync(join(tmpdir(), "verbatim-codex-write-"));

  return await run(home.path);
}

/** A valid rollout file name for a session_meta line: the writer's fresh name for the thread at the line's UTC time (Codex itself names a file by its local clock). */
export function rolloutFileName(meta: {
  readonly timestamp: string;
  readonly payload: { readonly id?: unknown };
}): string {
  return renderRolloutName(freshRolloutName(String(meta.payload.id), meta.timestamp));
}

/** The document with its kept rollout record naming `file`. */
export function withRolloutFile(document: SessionDocument, file: string): SessionDocument {
  const kept = keptRecordIndex(document.trajectory);

  return planted(document, ["extensions", kept, "extension", "data", "rollout", "file"], file);
}

/**
 * The lines written as a rollout under `directory`, one JSON object per line, under the name Codex gives a file,
 * since the reader records the name and the walk refuses one off the grammar (GAPS `rollout-file`); the path,
 * for reading it back.
 */
export function writeRollout(directory: string, lines: readonly Line[]): string {
  const [meta] = lines;
  if (meta === undefined) throw new Error("a rollout has a session_meta line");

  const path = join(directory, rolloutFileName(meta));
  mkdirSync(directory, { recursive: true });
  writeFileSync(path, `${jsonl.stringify(lines)}\n`);

  return path;
}

export function linesOf(path: string): Line[] {
  return jsonl.parse<Line>(readFileSync(path, "utf8"));
}

/**
 * The compaction fixture's lines as a post-turn compaction leaves them (GAPS `compaction-usage`: read at compact.rs
 * and turn.rs of rust-v0.180.0, unmeasured): the summary reply never recorded, its usage record under the
 * completed turn and counted in it, the compaction's turn context that turn's again with the next turn's right
 * behind it; the history numbers close over the reply, the ordinals run on.
 */
export function postTurnCompaction(lines: readonly Line[]): Line[] {
  const copy = structuredClone(lines) as Line[];
  const reply = copy.findIndex((line) => line.metadata?.compaction_output === true);
  const compacted = copy.findIndex((line) => line.type === "compacted");
  const usage = copy.findIndex(
    (line, index) => index > reply && index < compacted && line.type === "token_usage_record",
  );
  const completed = copy.slice(0, reply).findLast((line) => line.type === "turn_context");
  const world = copy.findIndex((line, index) => index > compacted && line.type === "world_state");
  if (reply === -1 || usage === -1 || completed === undefined || world === -1) {
    throw new Error(
      "the compaction fixture carries the pair, the completed turn and the world line after",
    );
  }

  const replyNumber = Number(copy[reply]?.metadata?.history_sequence);
  const record = copy[usage]?.payload as Record<string, unknown>;
  const turnId = completed.payload.turn_id;
  Object.assign(record, {
    turn_id: turnId,
    root_turn_id: turnId,
    turn_token_usage: record.thread_token_usage,
  });
  const payload = copy[compacted]?.payload as Record<string, unknown>;
  payload.latest_token_usage_record = structuredClone(record);
  const closing = (entry: Record<string, unknown>) => {
    for (const key of ["history_sequence", "sampled_through_sequence"]) {
      if (Number(entry[key]) > replyNumber) entry[key] = Number(entry[key]) - 1;
    }
  };
  for (const line of copy) {
    if (line.metadata !== undefined) closing(line.metadata);
    const entries = line.payload.replacement_history_metadata as
      | Record<string, unknown>[]
      | undefined;
    for (const entry of entries ?? []) closing(entry);
  }
  const next = copy.slice(compacted).find((line) => line.type === "token_usage_record");
  if (next !== undefined) {
    (next.payload as Record<string, unknown>).turn_token_usage = next.payload.usage;
  }
  copy.splice(world + 1, 0, structuredClone(completed));
  copy.splice(reply, 1);

  return copy.map((line, ordinal) => ({ ...line, ordinal }));
}

export async function writeInto(
  home: string,
  document: SessionDocument,
  workspace = WORKSPACE,
  profile = PROFILE,
): Promise<Written> {
  const files = await write(document, profile, placedAt(home, workspace));
  const path = files.paths.at(-1);
  if (path === undefined) throw new Error("nothing written");

  // A lineage's files hold one run of lines, so the invariants are held over all of them in order.
  const lines = files.paths.flatMap(linesOf);
  const window =
    (lines[0]?.payload.context_window as { window_id?: string } | undefined)?.window_id ?? "";
  expect(brokenInvariants(lines, window)).toEqual([]);

  return { path, paths: files.paths, sessionId: files.sessionId, lines };
}

/** The index of the root's rollout record among the document's extension records, the one the writer reads; -1 for none. */
export function keptRecordIndex(
  trajectory: AtifTrajectory,
  rootId = rootTrajectory(trajectory).trajectory_id,
): number {
  return trajectory.extensions.findIndex((record) => isKeptRecord(record, rootId));
}

/** The start of the derivation's refusal of a session_meta `source` Codex resumes as a non-root agent (resumed/home.ts `refuseNonRootSource`). */
export function nonRootRefusal(source: JsonObject): string {
  return `session_meta.source is ${JSON.stringify(source)}, which Codex resumes as a non-root agent:`;
}

const EXIT_LINE = /^Process exited with code (?<code>-?\d+)$/m;

// Whether a tool output's parts say the command failed: one text, its exit line a code other than zero (the
// reader's reading of an output; the derivation of `errored` and the fixtures' expectation share it).
export function outputFailed(parts: readonly ContentPart[] | undefined): boolean {
  const [only] = parts ?? [];
  const code =
    parts?.length === 1 && only?.type === "text"
      ? EXIT_LINE.exec(only.text)?.groups?.code
      : undefined;

  return code !== undefined && Number(code) !== 0;
}

// Most fixtures sit under descriptive names, which the reader records as the file, and `to` keeps only a name of
// Codex's form (GAPS `rollout-file`), so the read document takes a valid name from the fixture's own session_meta
// line; a fixture already under a name of the form (the reverted pair's) keeps it.
export async function readFixtureDocument(name: string): Promise<SessionDocument> {
  const document = await read(join(FIXTURES, name));
  const kept = keptExtension(document, rootTrajectory(document.trajectory).trajectory_id);
  if (kept === undefined) throw new Error(`${name} kept no rollout record`);
  if (parseRolloutName(basename(name)) !== undefined) return document;

  return withRolloutFile(document, rolloutFileName(kept.rollout.meta));
}

/** A trajectory from elsewhere, less what the rollout has no place for: what the CLI's --drop-unsupported leaves. */
// The file's derived header fields go too: a test edits the steps, which would leave the file's rollup stale.
export function foreign(name: string): SessionDocument {
  const { document } = parseAtifV2(readFileSync(join(ATIF_FIXTURES, name), "utf8"));
  const paths = unsupportedFields(document, WORKSPACE, new Map()).map((field) => field.path);

  return { trajectory: withoutFields(document, [...paths, ...DERIVED_HEADER]), blobs: new Map() };
}

// The fixtures put the root trajectory first; a document with none is no fixture, so an edit under it refuses
// rather than planting one (the census editors would).
function rootKeys(document: SessionDocument): FieldKey[] {
  if (document.trajectory.trajectories[0] === undefined) throw new Error("no trajectory");

  return ["trajectories", 0];
}

/** The document with its root agent naming `name` as its model, for a fixture that names none. */
export function withModel(document: SessionDocument, name: string): SessionDocument {
  return planted(document, [...rootKeys(document), "trajectory", "agent", "model"], { name });
}

/** The read document with its root trajectory's steps replaced, as a caller editing a trajectory would do. */
export function withSteps(
  document: SessionDocument,
  edit: (steps: readonly Step[]) => Step[],
): SessionDocument {
  return edited(document, [...rootKeys(document), "steps"], edit);
}

/** The document with its root trajectory replaced by what `edit` returns, the trajectories after it kept. */
export function withRoot(
  document: SessionDocument,
  edit: (root: TrajectoryWithSteps) => TrajectoryWithSteps,
): SessionDocument {
  return edited(document, rootKeys(document), edit);
}

/** The thread under another id, as a caller moving one renames it: the root trajectory's, its session's, and its records' alike. */
export function withThreadId(document: SessionDocument, id: string): SessionDocument {
  const rooted = withRoot(document, (root) => ({ ...root, trajectory_id: id, session_id: id }));

  return {
    ...rooted,
    trajectory: {
      ...rooted.trajectory,
      sessions: rooted.trajectory.sessions.map((record) => ({ ...record, session_id: id })),
      extensions: rooted.trajectory.extensions.map((record) => ({ ...record, trajectory_id: id })),
    },
  };
}

export function items(lines: readonly Line[]): Record<string, unknown>[] {
  return lines.filter((line) => line.type === "response_item").map((line) => line.payload);
}

export function firstText(item: Record<string, unknown> | undefined): string | undefined {
  const [part] = (item?.content as { text: string }[] | undefined) ?? [];

  return part?.text;
}

// A part without its extensions; an image as the reader gives it back: by digest with its blob's size where the
// edit names none (the store's own on read back, GAPS `atif-fields`; a size of its own is the walk's to judge,
// and stands here), a base64 data URL as the blob its bytes are, by digest with their size (the digest spelling the
// release tier's law compares a data URL in).
function bare(part: ContentPart, blobs: Blobs): Record<string, unknown> {
  const rest = omit(part, ["extensions"]);
  if (part.type !== "image") return rest;

  const { uri, ...source } = part.source;
  if (source.digest !== undefined) {
    const size = source.size_bytes ?? blobs.get(source.digest)?.byteLength;

    return {
      ...rest,
      source: { ...part.source, ...(size === undefined ? {} : { size_bytes: size }) },
    };
  }

  const bytes = uri === undefined ? undefined : dataUrlOf(uri)?.bytes;
  if (bytes === undefined) return rest;

  return {
    ...rest,
    source: { ...source, digest: sha256Urn(bytes), size_bytes: bytes.byteLength },
  };
}

/** The trajectory's base instructions as the edit has them: the base part's text, else the agent's mirror. */
export function baseTextOf(trajectory: TrajectoryWithSteps): string | undefined {
  const part = trajectory.steps
    .flatMap((step) => step.content ?? [])
    .find((own) => extensionOf<PartExtension>(own)?.injected?.kind === "base_instructions");

  return part?.type === "text" ? part.text : trajectory.trajectory.agent.system_instructions;
}

export type Side = "expected" | "actual";

/**
 * The value one side shows: the actual side always what was read; the expected side what the edited step calls
 * for, or, where the store chooses the value (STORE), that some string was read.
 */
function sideValue(side: Side, actual: string | undefined, expected: string | undefined): unknown {
  if (side === "actual") return actual;

  return expected === STORE ? expect.any(String) : expected;
}

/** A holder of an extensions map. */
type Extended = { readonly extensions?: Record<string, unknown> } | undefined;

/**
 * What the reader writes under verbatim's namespace on a holder: some record on an action, a part's record, a
 * step's record as stated, or none.
 */
type WrittenRecord = "action" | "part" | { readonly record: unknown } | false;

const USAGE_COUNTS = [
  "input_tokens",
  "cached_input_tokens",
  "cache_write_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
  "total_tokens",
] as const;

// The six counts the usage line carries for a step's metrics: a count the step has not is zero, the total the
// input and output counts.
function countsOf(metrics: NonNullable<Step["metrics"]>): Record<string, number> {
  return {
    input_tokens: metrics.input_tokens ?? 0,
    cached_input_tokens: metrics.cache_read_tokens ?? 0,
    cache_write_input_tokens: metrics.cache_write_tokens ?? 0,
    output_tokens: metrics.output_tokens ?? 0,
    reasoning_output_tokens: metrics.reasoning_tokens ?? 0,
    total_tokens: (metrics.input_tokens ?? 0) + (metrics.output_tokens ?? 0),
  };
}

// A step's record as the reader writes it back: a compaction's compacted line (some record); else its items (some
// list) and, where the step has metrics (it writes a usage line), the usage record: its counts the kept record's
// own object while the kept counts are the metrics' (the kept line goes back as read, every key of it), else the
// counts rendered from the metrics; the response id and the model as heldMetrics has them; the ids and totals
// beside them the final pass settles.
function heldStepRecord(edited: Step, model: string | undefined): unknown {
  if (edited.compaction !== undefined) return expect.any(Object);

  const metrics = edited.metrics;
  if (metrics === undefined) return { items: expect.any(Array) };

  const kept = extensionOf<StepExtension>(edited)?.usage?.payload;
  const counts = countsOf(metrics);
  const sameCounts =
    kept !== undefined && USAGE_COUNTS.every((key) => kept.usage[key] === counts[key]);
  const named = usageModel(edited, model);

  return {
    items: expect.any(Array),
    usage: {
      line: { timestamp: expect.any(String), ordinal: expect.any(Number) },
      payload: expect.objectContaining({
        response_id: sideValue("expected", undefined, metrics.response_id ?? STORE),
        ...(named === undefined ? {} : { model: sideValue("expected", undefined, named) }),
        usage: sameCounts ? kept.usage : counts,
      }),
    },
  };
}

// Whether a step's kept usage record goes back as read: its counts the metrics', its response id the step's, its
// model the step's own (absent with absent).
function usageUnchanged(edited: Step): boolean {
  const kept = extensionOf<StepExtension>(edited)?.usage?.payload;
  if (kept === undefined || edited.metrics === undefined) return false;

  const counts = countsOf(edited.metrics);

  return (
    USAGE_COUNTS.every((key) => kept.usage[key] === counts[key]) &&
    edited.metrics.response_id === kept.response_id &&
    edited.model?.name === kept.model
  );
}

// The model a step's usage line names on read back: the kept record's (none included) while the record goes
// back as read, else the step's, else the document's (the store's own where the document names none).
function usageModel(edited: Step, model: string | undefined): string | undefined {
  const kept = extensionOf<StepExtension>(edited)?.usage?.payload;

  return usageUnchanged(edited) ? kept?.model : (edited.model?.name ?? model ?? STORE);
}

// The record expected under verbatim's namespace where the reader writes one: some record on an action, a step's
// record as stated (heldStepRecord); on a content part that is no marker the item it came from and, where the
// edit marked the part (`own` is the edited part's record), that mark and no other (the walk refuses a mark the
// reader would not give back; a part the edit left unmarked may come back with the mark the reader derives from
// its text).
function recordExpected(written: Exclude<WrittenRecord, false>, own: unknown): unknown {
  if (typeof written === "object") return written.record;
  if (written !== "part") return expect.any(Object);

  const { item: given, injected: mark } = (own ?? {}) as { item?: unknown; injected?: unknown };
  // The index the reader gives back is the item's position, which is the given index while it stood.
  const item = typeof given === "number" ? given : expect.any(Number);

  return mark === undefined ? expect.objectContaining({ item }) : { item, injected: mark };
}

// The extensions a holder shows on read back: every namespace but verbatim's as given (the walk refuses them, so
// none survives a write), and verbatim's where the reader writes a record there (recordExpected); where it writes
// none, the payload as given, so one the walk let through comes back missing here.
function heldExtensions(side: Side, holder: Extended, written: WrittenRecord): unknown {
  const { [VERBATIM_EXTENSION_NAMESPACE]: own, ...others } = holder?.extensions ?? {};
  const verbatim = written !== false && side === "expected" ? recordExpected(written, own) : own;
  const all = {
    ...others,
    ...(verbatim === undefined ? {} : { [VERBATIM_EXTENSION_NAMESPACE]: verbatim }),
  };

  return Object.keys(all).length === 0 ? undefined : all;
}

// The actions as given: a call's start the store takes from its line where the given names none (an identity,
// as every timestamp is); its end comes back where it has an output line to ride on, and nowhere else; its flag
// is the output's own where the given names none (a one-text output's non-zero exit line, GAPS `atif-fields`).
function heldActions(
  side: Side,
  step: Step,
  edited: Step,
  blobs: Blobs,
): Record<string, unknown>[] | undefined {
  return step.actions?.map((action, k) => {
    const given = edited.actions?.[k];
    const derived = outputFailed(given?.output) ? true : undefined;

    return {
      action_id: action.action_id,
      name: action.name,
      arguments: action.arguments,
      output: action.output?.map((part) => ({
        ...bare(part, blobs),
        extensions: heldExtensions(side, part, false),
      })),
      extensions: heldExtensions(side, action, "action"),
      errored: side === "actual" ? action.errored : (given?.errored ?? derived),
      start_time: sideValue(side, action.start_time, given?.start_time ?? STORE),
      end_time: sideValue(
        side,
        action.end_time,
        given?.end_time ?? (given?.output === undefined ? undefined : STORE),
      ),
    };
  });
}

// The metrics as given (the walk has refused what the usage record would not carry); a response id the step
// does not name is minted and a step naming no model ran on the document's, the store's own on read back.
function heldMetrics(
  side: Side,
  step: Step,
  edited: Step,
  model: string | undefined,
): Record<string, unknown> | undefined {
  const metrics = side === "expected" ? edited.metrics : step.metrics;
  if (metrics === undefined) return undefined;

  return {
    input_tokens: metrics.input_tokens,
    output_tokens: metrics.output_tokens,
    cache_read_tokens: metrics.cache_read_tokens,
    cache_write_tokens: metrics.cache_write_tokens,
    reasoning_tokens: metrics.reasoning_tokens,
    response_id: sideValue(side, metrics.response_id, edited.metrics?.response_id ?? STORE),
    model: sideValue(side, step.model?.name, usageModel(edited, model)),
    extensions: heldExtensions(side, metrics, false),
    model_extensions: heldExtensions(side, step.model, false),
  };
}

/** What the trajectory lends every step's comparison: its model, and the document's blobs. */
export interface Lent {
  readonly model: string | undefined;
  readonly blobs: Blobs;
}

/**
 * A step as the file read back must show it for the step as edited: `expected` from the edited step, `actual`
 * from the step read back. Compared: the source, content parts without their extensions, actions (id, name,
 * arguments, output parts, flag, times), a compaction's summary, metrics (the five counts, the response id, the
 * model), the step's times; every other field has no Codex field (GAPS `atif-fields`, held to the ATIF schema
 * below). Nothing is normalized: a step the store would give back otherwise (a time no line of it carries, GAPS
 * `line-times`) is the walk's to refuse. STORE stands where the edited step leaves a value to the store (a time,
 * a response id), which GAPS names as the store's own.
 */
export function held(side: Side, step: Step, edited: Step, lent: Lent): Record<string, unknown> {
  const { model, blobs } = lent;
  // A call no part names comes back with its marker after the content (the store's own where the document names none).
  const parts = side === "expected" ? markedStep(step).content : step.content;

  return {
    source: step.source,
    content: parts?.map((part) => ({
      ...bare(part, blobs),
      extensions: heldExtensions(side, part, part.type === "action" ? false : "part"),
    })),
    actions: heldActions(side, step, edited, blobs),
    compaction: step.compaction?.summary,
    compaction_extensions: heldExtensions(side, step.compaction, false),
    metrics: heldMetrics(side, step, edited, model),
    extensions: heldExtensions(side, step, { record: heldStepRecord(edited, model) }),
    start_time: sideValue(side, step.start_time, edited.start_time ?? STORE),
    end_time: sideValue(side, step.end_time, edited.end_time ?? STORE),
    stop_reason: sideValue(
      side,
      step.stop_reason,
      edited.stop_reason ?? heldStopReason(edited, blobs),
    ),
  };
}

// A response's stop reason where the edited step names none: the store's own when the last item the step writes
// is a call (a call reads as tools with or without a status) or a message with a status (a kept one's, the
// exemplar's on a fresh one); none when it is a kept message without a status, a reasoning item, or no response.
// The edited step is the document as reduced, so the walk's own typing of it (admittedStep) holds.
function heldStopReason(edited: Step, blobs: Blobs): string | undefined {
  if (edited.source !== "agent" || edited.compaction !== undefined) return undefined;

  const last = planItems(admittedStep(edited, blobs)).items.at(-1);
  if (last?.kind === "call") return STORE;
  if (last?.kind !== "message") return undefined;

  const kept =
    last.kept === undefined ? undefined : extensionOf<StepExtension>(edited)?.items[last.kept];

  return kept !== undefined && kept.item.status === undefined ? undefined : STORE;
}

export function stepsOf(document: SessionDocument): readonly Step[] {
  return document.trajectory.trajectories[0]?.steps ?? [];
}

// What the store holds of the trajectory itself: its id (a fresh UUID when the edited id is no UUID), its start
// time (else the first step's), its provider as edited (the launcher's name a settings event must carry under a
// header naming none is the writer's fill, read back as none), its model (the last turn context's, which the
// writer sets to the trajectory's; the document's where the trajectory names none, the store's own on read back),
// and its base instructions as the base step has them (the session_meta mirror, the store's own where the
// trajectory names none).
export function heldTrajectory(
  side: Side,
  trajectory: TrajectoryWithSteps,
  edited: TrajectoryWithSteps,
  model: string | undefined,
  kept: TrajectoryExtension | undefined,
): Record<string, unknown> {
  return {
    // The run's error as edited, else the last turn's kept end event's in the order the writer lays the lines, by
    // ordinal (the store's own where the document names none).
    error:
      side === "expected"
        ? (edited.trajectory.error ??
          turnEndOf([...(kept?.rollout.lines ?? [])].toSorted((a, b) => a.ordinal - b.ordinal))
            ?.error)
        : trajectory.trajectory.error,
    trajectory_id: sideValue(
      side,
      trajectory.trajectory_id,
      UUID.test(edited.trajectory_id) ? edited.trajectory_id : STORE,
    ),
    start_time: sideValue(
      side,
      trajectory.trajectory.start_time,
      edited.trajectory.start_time ?? edited.steps[0]?.start_time ?? STORE,
    ),
    model: side === "expected" ? model : trajectory.trajectory.agent.model?.name,
    provider:
      side === "expected"
        ? edited.trajectory.agent.model?.provider
        : trajectory.trajectory.agent.model?.provider,
    system_instructions:
      side === "expected" ? baseTextOf(edited) : trajectory.trajectory.agent.system_instructions,
    // The thread's one environment: the workspace the file was written for, the store's own on read back.
    environments: side === "expected" ? [{ cwd: WORKSPACE }] : trajectory.trajectory.environments,
    extensions: heldExtensions(side, trajectory.trajectory, false),
    agent_extensions: heldExtensions(side, trajectory.trajectory.agent, false),
    model_extensions: heldExtensions(side, trajectory.trajectory.agent.model, false),
  };
}

/** The file read back shows the trajectory and every step as edited, within what the store holds. */
export function expectReadsBackAs(back: SessionDocument, edited: SessionDocument): void {
  const [root] = edited.trajectory.trajectories;
  const [readRoot] = back.trajectory.trajectories;
  if (root === undefined || readRoot === undefined) throw new Error("no trajectory");

  const model = modelOf(edited.trajectory);
  const kept = keptExtension(edited, root.trajectory_id);
  expect(heldTrajectory("actual", readRoot, root, model, kept)).toEqual(
    heldTrajectory("expected", root, root, model, kept),
  );

  const lent = { model, blobs: edited.blobs };
  const expected = root.steps;
  const actual = readRoot.steps;
  expect(actual).toHaveLength(expected.length);
  for (const [index, step] of expected.entries()) {
    const readBack = actual[index];
    if (readBack === undefined) throw new Error(`no step ${index} read back`);

    expect(held("actual", readBack, step, lent)).toEqual(held("expected", step, step, lent));
  }
}

export type Edit = (step: Step) => Step;

export function replacing(document: SessionDocument, at: number, edit: Edit): SessionDocument {
  return withSteps(document, (steps) => updateInUnsafe(steps, [at], edit));
}

/** A fresh text part marked as the base instructions (no kept item behind it). */
export function basePart(text: string): ContentPart {
  return {
    type: "text",
    text,
    extensions: { [VERBATIM_EXTENSION_NAMESPACE]: { injected: { kind: "base_instructions" } } },
  };
}

/**
 * A fresh system step carrying `text` as a marked base part after `before`, with no kept records: Codex 0.180.0
 * stores no base developer item on its ordinary route, so a case wanting a base step builds one.
 */
export function baseStep(text: string, before: readonly ContentPart[] = []): Step {
  return { source: "system", content: [...before, basePart(text)] };
}

export function inserting(document: SessionDocument, at: number, step: Step): SessionDocument {
  return withSteps(document, (steps) => steps.toSpliced(at, 0, step));
}

/** The step with the elements of its kept message retyped `type`: those at `at`, every one when none is given. */
export function withElementType(step: Step, type: string, at?: readonly number[]): Step {
  const record = extensionOf<StepExtension>(step);
  if (record === undefined) throw new Error("no record");

  const items = record.items.map((kept) =>
    kept.item.type !== "message" || !Array.isArray(kept.item.content)
      ? kept
      : {
          ...kept,
          item: {
            ...kept.item,
            content: kept.item.content.map((element, i) =>
              isJsonObject(element) && (at === undefined || at.includes(i))
                ? { ...element, type }
                : element,
            ),
          },
        },
  );

  return {
    ...step,
    extensions: {
      ...step.extensions,
      [VERBATIM_EXTENSION_NAMESPACE]: { ...record, items } as unknown as JsonObject,
    },
  };
}

/** The step uncounted: its metrics, model, and end (the usage line's time) gone, its retained usage record with them. */
export function uncounted(step: Step): Step {
  const rest = omit(step, ["metrics", "model", "end_time"]);
  const record = omit(extensionOf<StepExtension>(step) ?? { items: [] }, ["usage"]);

  return {
    ...rest,
    extensions: {
      ...step.extensions,
      [VERBATIM_EXTENSION_NAMESPACE]: record as unknown as JsonObject,
    },
  };
}

/** The typed refusal a write gives, or the error it threw instead. */
export async function refusalOf(
  document: SessionDocument,
  home: string,
  profile = PROFILE,
): Promise<unknown> {
  try {
    await write(document, profile, placedAt(home, WORKSPACE));
  } catch (error) {
    return error;
  }

  throw new Error("written, though the rollout has no place for a field of it");
}
