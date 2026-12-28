// ATIF records into the OpenCode store: one session row per trajectory, one message row per step, one part row
// per content part. Each column comes from the step's own field, else from the identity record the reader kept,
// else from the profile's exemplar of that row kind, so a session read from the store writes back as it was and
// one from elsewhere gets rows shaped like the harness's own. A home with no store gets one from the profile's
// schema exemplar. The store has a home only for the fields the reader exposes; any other ATIF field would be
// dropped or rewritten on write, so it is refused by its path first.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { type Blobs, sha256Urn } from "../../../atif/blobs.ts";
import { hydrate } from "../../../atif/hydrate.ts";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  DataPart,
  Extensible,
  MediaPart,
  SessionRecord,
  Step,
  Timestamp,
  Trajectory,
  TrajectoryWithSteps,
} from "../../../atif/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE, verbatimExtension } from "../../../atif/records.ts";
import type { JsonObject } from "../../../json.ts";
import type { Profile } from "../../../profile/records.ts";
import type { SessionDocument, SessionFiles, SessionTarget } from "../../records.ts";
import {
  compactionOutcome,
  DATABASE_SIDECARS,
  finishOf,
  HARNESS_NAME,
  imageBytes,
  type MessageFinish,
  type MessageRow,
  type MessageTokens,
  type MessageType,
  namedActions,
  type PartRow,
  PROVIDER_ID,
  type ProjectRow,
  partIdentityOf,
  reasonOf,
  refusal,
  SESSION_TITLE,
  type SessionRow,
  stepKind,
  TABLE_COLUMNS,
  type Table,
  type ToolOutcome,
  toolOutcome,
} from "../records.ts";
import { checkSchema, databasePath } from "./util.ts";

const ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ID_RANDOM_LENGTH = 14;
const SESSION_ID_PREFIX = "ses_";
const MESSAGE_ID_PREFIX = "msg_";
const SLUG_PREFIX = "verbatim-";
const SLUG_LENGTH = 6;
const RAW_FINISH: Readonly<Partial<Record<MessageFinish, string>>> = {
  stop: "end_turn",
  "tool-calls": "tool_use",
  length: "max_tokens",
};
const ROW_KEYS = new Set(["id", "seq", "time_created", "time_updated", "idle", "ordinal", "files"]);
// The ATIF keys the store has a home for, per record kind: what the reader exposes and nothing more; every
// record's extensions may hold verbatim's namespace, which the reader wrote, and no other.
const KNOWN = {
  meta: ["schema_version", "document_type", "extensions"],
  entry: ["type", "session_id", "trajectory_id", "trajectory", "steps"],
  trajectory: [
    "parent_trajectory_id",
    "title",
    "start_time",
    "agent",
    "environments",
    "extensions",
  ],
  agent: ["name", "version", "model", "extensions"],
  model: ["name", "provider", "extensions"],
  environment: ["cwd", "extensions"],
  sessionRecord: ["type", "session_id", "session"],
  session: ["title", "start_time", "extensions"],
  userStep: ["source", "start_time", "content", "extensions"],
  agentStep: [
    "source",
    "agent_name",
    "start_time",
    "end_time",
    "model",
    "content",
    "actions",
    "error",
    "stop_reason",
    "metrics",
    "extensions",
  ],
  compactionStep: ["source", "start_time", "compaction", "metrics", "error", "extensions"],
  compaction: ["trigger", "summary", "extensions"],
  error: ["code", "message", "extensions"],
  metrics: [
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "reasoning_tokens",
    "cost_usd",
    "extensions",
  ],
  action: [
    "action_id",
    "name",
    "arguments",
    "output",
    "errored",
    "error",
    "start_time",
    "end_time",
    "extensions",
  ],
  text: ["type", "text", "extensions"],
  outputText: ["type", "text", "extensions"],
  marker: ["type", "action_id", "extensions"],
  image: ["type", "source", "extensions"],
  imageSource: ["digest", "media_type", "size_bytes", "filename"],
  data: ["type", "data", "extensions"],
} as const satisfies Readonly<Record<string, readonly string[]>>;
// The fields the ATIF file writer derives from the steps and the lineage: a value equal to the derivation says
// nothing the store lacks, so it passes, and any other value is refused.
const DERIVED: Readonly<Record<"trajectory" | "session", readonly string[]>> = {
  trajectory: [
    "ancestor_trajectory_ids",
    "child_trajectory_ids",
    "trajectory_depth",
    "status",
    "end_time",
    "final_metrics",
  ],
  session: ["end_time", "final_metrics"],
};
const SESSION_PASSTHROUGH = [
  "workspace_id",
  "fork_session_id",
  "fork_boundary",
  "path",
  "share_url",
  "summary_additions",
  "summary_deletions",
  "summary_files",
  "summary_diffs",
  "metadata",
  "revert",
  "permission",
  "agent",
  "time_busy",
  "time_idle",
  "time_viewed",
  "idle_outcome",
  "time_compacting",
  "time_archived",
  "time_suspended",
  "resume_attempts",
  "doorbell",
] as const;

/** The exemplar kinds the writer clones, each a row's `data` or a whole row with identity fields blanked. */
export type ExemplarKind =
  | "schema"
  | "project"
  | "session"
  | "message.user"
  | "message.assistant"
  | "message.compaction"
  | "message.idle"
  | "part.text"
  | "part.tool";

interface Rows {
  readonly session: SessionRow;
  readonly messages: MessageRow[];
  readonly parts: PartRow[];
}

/** The session row's `model` column decoded; both fields absent where the column is null. */
interface SessionModel {
  readonly id?: string;
  readonly providerID?: string;
}

/** The derived fields a record may carry, and the record as the file writer would derive them again. */
interface Derived {
  readonly keys: readonly string[];
  readonly from: JsonObject;
}

/** Hands out sequence numbers for one session, in order. */
class Sequence {
  #seq = 0;

  /** The next sequence number: the recorded one when it still advances the order, else the one after the last. */
  next(recorded: unknown): number {
    this.#seq = typeof recorded === "number" && recorded > this.#seq ? recorded : this.#seq + 1;

    return this.#seq;
  }

  get last(): number {
    return this.#seq;
  }
}

function refuse(path: string, detail: string): never {
  throw refusal(path, detail);
}

// Every record's extensions may hold verbatim's namespace, the reader's own; another namespace has no home.
function knownExtensions(value: unknown, path: string): void {
  if (typeof value !== "object" || value === null) return;

  for (const namespace of Object.keys(value)) {
    if (namespace !== VERBATIM_EXTENSION_NAMESPACE) {
      refuse(`${path}.${namespace}`, `the store has no field for it`);
    }
  }
}

function knownKeys(
  record: object,
  allowed: readonly string[],
  path: string,
  derived?: Derived,
): void {
  for (const [key, value] of Object.entries(record)) {
    if (key === "extensions" && allowed.includes(key)) {
      knownExtensions(value, `${path}.extensions`);
      continue;
    }

    if (allowed.includes(key)) continue;

    if (derived?.keys.includes(key) === true) {
      if (isDeepStrictEqual(value, derived.from[key])) continue;

      refuse(`${path}.${key}`, `the store has no field for it, and the steps derive another value`);
    }

    refuse(`${path}.${key}`, `the store has no field for it`);
  }
}

// An image's blob is held to its digest and its size, so a stored attachment reads back as the document gave it.
function knownImage(part: MediaPart, path: string, blobs: Blobs): void {
  knownKeys(part, KNOWN.image, path);
  knownKeys(part.source, KNOWN.imageSource, `${path}.source`);
  const { digest, size_bytes: size } = part.source;
  const bytes = digest === undefined ? undefined : blobs.get(digest);
  if (digest === undefined || bytes === undefined) {
    refuse(`${path}.source.digest`, "the document carries no blob under it to store inline");
  }

  if (sha256Urn(bytes) !== digest) {
    refuse(`${path}.source.digest`, "the blob under it does not hash to it");
  }

  if (size !== undefined && bytes.byteLength !== size) {
    refuse(`${path}.source.size_bytes`, `the blob under ${digest} holds ${bytes.byteLength} bytes`);
  }
}

// A data part is the reader's word for a row of a type it has no part for; one spelling a type the store has a
// part for would read back as that part.
function knownData(part: DataPart, path: string): void {
  knownKeys(part, KNOWN.data, path);
  const inner = part.data.type;
  if (typeof inner !== "string" || inner === "text" || inner === "tool") {
    refuse(
      `${path}.data.type`,
      `the store holds a data part as a row of its own type, which cannot be ${JSON.stringify(inner)}`,
    );
  }
}

// A user step holds text and image parts, an agent step text, markers, and data parts; a reasoning part is
// unmeasured and any other kind has no row here.
function knownPart(part: ContentPart, path: string, kind: "user" | "agent", blobs: Blobs): void {
  if (part.type === "text") {
    knownKeys(part, KNOWN.text, path);
    return;
  }

  if (part.type === "image" && kind === "user") {
    knownImage(part, path, blobs);
    return;
  }

  if (part.type === "action" && kind === "agent") {
    knownKeys(part, KNOWN.marker, path);
    return;
  }

  if (part.type === "data" && kind === "agent") {
    knownData(part, path);
    return;
  }

  refuse(
    `${path}.type`,
    `the store holds no ${JSON.stringify(part.type)} part in ${kind === "user" ? "a user" : "an agent"} step; it carries text, image attachments, and tool calls`,
  );
}

// The store holds a failed call by its error alone, so an errored flag that disagrees with the error, or stands
// without one, has no row; the reader gives the flag back only beside an error.
function knownErrored(action: Action, path: string): void {
  if (action.errored === true && action.error === undefined) {
    refuse(
      `${path}.errored`,
      "the action is marked errored without error details; the store holds none to invent",
    );
  }

  if (action.errored === false) {
    const detail =
      action.error === undefined
        ? "the store holds a failed call by its error alone, and gives the flag back only beside one"
        : "the action carries error details with errored false; the store has no such state";
    refuse(`${path}.errored`, detail);
  }
}

function knownAction(action: Action, path: string): void {
  knownKeys(action, KNOWN.action, path);
  knownErrored(action, path);
  if (action.error !== undefined) knownKeys(action.error, KNOWN.error, `${path}.error`);
  for (const [index, part] of (action.output ?? []).entries()) {
    if (part.type !== "text") {
      refuse(
        `${path}.output[${index}].type`,
        `the store holds text results only, not a result part of type ${JSON.stringify(part.type)}`,
      );
    }

    knownKeys(part, KNOWN.outputText, `${path}.output[${index}]`);
  }
}

// A user message is one text with its attachments after it, so a user step holds one text part first and image
// parts after; a second text, or an image before the text, would come back joined or reordered.
function knownUserContent(step: Step, path: string): void {
  const [first, ...rest] = step.content ?? [];
  if (first?.type !== "text") {
    refuse(
      `${path}.content[0]`,
      "the store holds a user message as one text, then its attachments",
    );
  }

  const second = rest.findIndex((part) => part.type === "text");
  if (second !== -1) {
    refuse(
      `${path}.content[${second + 1}]`,
      "the store holds a user message as one text, then its attachments",
    );
  }
}

function knownParts(step: Step, path: string, kind: "user" | "agent", blobs: Blobs): void {
  for (const [index, part] of (step.content ?? []).entries()) {
    knownPart(part, `${path}.content[${index}]`, kind, blobs);
  }
}

// A user step is checked as one text with its attachments, an agent step as text, markers, and data parts with
// every call named by a marker, and a compaction step as its summary or its error.
function knownStep(step: Step, path: string, blobs: Blobs): void {
  const kind = stepKind(step, path);
  if (kind === "user") {
    knownKeys(step, KNOWN.userStep, path);
    knownUserContent(step, path);
    knownParts(step, path, "user", blobs);
  } else if (kind === "agent") {
    knownKeys(step, KNOWN.agentStep, path);
    if (step.model !== undefined) knownKeys(step.model, KNOWN.model, `${path}.model`);
    for (const [index, action] of (step.actions ?? []).entries()) {
      knownAction(action, `${path}.actions[${index}]`);
    }

    knownParts(step, path, "agent", blobs);
    namedActions(step, path);
  } else {
    knownKeys(step, KNOWN.compactionStep, path);
    knownKeys(step.compaction ?? {}, KNOWN.compaction, `${path}.compaction`);
    compactionOutcome(step, path);
  }

  if (step.error !== undefined) knownKeys(step.error, KNOWN.error, `${path}.error`);
  if (step.metrics !== undefined) knownKeys(step.metrics, KNOWN.metrics, `${path}.metrics`);
}

// The store names the harness itself and the version that wrote the row, keys the session by the root's id, and
// gives it one directory, which the placement decides; the file writer's step numbering starts at one.
function knownTrajectory(
  entry: TrajectoryWithSteps,
  derived: TrajectoryWithSteps,
  path: string,
  rootId: string,
  profile: Profile,
  blobs: Blobs,
): void {
  knownKeys(entry, KNOWN.entry, path);
  if (entry.session_id !== undefined && entry.session_id !== rootId) {
    refuse(`${path}.session_id`, `the store keys the session by the root trajectory's id`);
  }

  const { trajectory } = entry;
  const {
    first_step_id: firstStepId,
    step_count: stepCount,
    ...fields
  } = trajectory as Trajectory & {
    readonly step_count?: unknown;
  };
  if (firstStepId !== undefined && firstStepId !== 1) {
    refuse(`${path}.trajectory.first_step_id`, `the store numbers steps from one`);
  }

  if (stepCount !== undefined && stepCount !== entry.steps.length) {
    refuse(`${path}.trajectory.step_count`, `the store holds ${entry.steps.length} steps here`);
  }

  knownKeys(fields, KNOWN.trajectory, `${path}.trajectory`, {
    keys: DERIVED.trajectory,
    from: derived.trajectory as unknown as JsonObject,
  });
  knownKeys(trajectory.agent, KNOWN.agent, `${path}.trajectory.agent`);
  if (trajectory.agent.name !== HARNESS_NAME) {
    refuse(`${path}.trajectory.agent.name`, `the store names the harness itself`);
  }

  const { version, model } = trajectory.agent;
  if (version !== undefined && version !== profile.harness.version) {
    refuse(
      `${path}.trajectory.agent.version`,
      `the store names the version that writes the row, ${profile.harness.version}`,
    );
  }

  if (model !== undefined) knownKeys(model, KNOWN.model, `${path}.trajectory.agent.model`);
  const environments = trajectory.environments ?? [];
  if (environments.length > 1) {
    refuse(`${path}.trajectory.environments[1]`, `the store holds one directory`);
  }

  for (const [index, environment] of environments.entries()) {
    knownKeys(environment, KNOWN.environment, `${path}.trajectory.environments[${index}]`);
  }

  for (const [index, step] of entry.steps.entries()) {
    knownStep(step, `${path}.steps[${index}]`, blobs);
  }
}

// The session record is read off the root's row, so what it supplies can say nothing the root does not.
function knownSession(
  record: SessionRecord,
  derived: SessionRecord,
  path: string,
  root: TrajectoryWithSteps,
): void {
  knownKeys(record, KNOWN.sessionRecord, path);
  if (record.session_id !== root.trajectory_id) {
    refuse(`${path}.session_id`, `the store keys the session by the root trajectory's id`);
  }

  knownKeys(record.session, KNOWN.session, `${path}.session`, {
    keys: DERIVED.session,
    from: derived.session as unknown as JsonObject,
  });
  for (const key of ["title", "start_time"] as const) {
    const given = record.session[key];
    if (given !== undefined && given !== root.trajectory[key]) {
      refuse(`${path}.session.${key}`, `the store holds one ${key}, the root trajectory's`);
    }
  }
}

// The document with every derived field removed, so the file writer's derivation fills them again from the steps,
// the lineage, and the declared start, as it did when the file was written, and a declared value is held to it.
function withoutDerived(document: AtifTrajectory): AtifTrajectory {
  const trajectories = document.trajectories.map((entry) => ({
    ...entry,
    trajectory: Object.fromEntries(
      Object.entries(entry.trajectory).filter(([key]) => !DERIVED.trajectory.includes(key)),
    ) as unknown as Trajectory,
  }));
  const sessions = document.sessions.map((record) => ({
    ...record,
    session: Object.fromEntries(
      Object.entries(record.session).filter(([key]) => !DERIVED.session.includes(key)),
    ),
  }));

  return { ...document, trajectories, sessions };
}

/**
 * Refuse, by its path, every field the store has no home for: on the document header, the session records, the
 * trajectories and their steps, and the document's own extension records. A field the ATIF file writer derives
 * passes while it equals the derivation; an extension outside verbatim's namespace is refused like any other field.
 *
 * @throws {Error} the first such field, by path
 */
function refuseUncarried(
  document: SessionDocument,
  root: TrajectoryWithSteps,
  profile: Profile,
): void {
  const { trajectory, blobs } = document;
  knownKeys(trajectory.meta, KNOWN.meta, "meta");
  const derived = hydrate(withoutDerived(trajectory));
  for (const [index, entry] of trajectory.trajectories.entries()) {
    const again = derived.trajectories[index] ?? entry;
    knownTrajectory(entry, again, `trajectories[${index}]`, root.trajectory_id, profile, blobs);
  }

  for (const [index, record] of trajectory.sessions.entries()) {
    knownSession(record, derived.sessions[index] ?? record, `sessions[${index}]`, root);
  }

  for (const index of trajectory.extensions.keys()) {
    refuse(`extensions[${index}]`, `the store has no field for an extension record`);
  }
}

function mintId(prefix: string, at: number): string {
  const bytes = randomBytes(ID_RANDOM_LENGTH);
  let tail = "";
  for (const byte of bytes) tail += ID_ALPHABET[byte % ID_ALPHABET.length];

  return `${prefix}${at.toString(16).padStart(12, "0")}${tail}`;
}

function mintSlug(): string {
  let tail = "";
  for (const byte of randomBytes(SLUG_LENGTH)) tail += ID_ALPHABET[(byte % 26) + 36];

  return `${SLUG_PREFIX}${tail}`;
}

function ms(time: Timestamp | undefined, fallback: number): number {
  if (time === undefined) return fallback;
  const parsed = Date.parse(time);

  return Number.isNaN(parsed) ? fallback : parsed;
}

function recordOf(owner: Extensible): JsonObject {
  const payload = verbatimExtension("step", owner);

  return payload?.record ?? {};
}

function dataFields(record: JsonObject): Record<string, unknown> {
  return Object.fromEntries(Object.entries(record).filter(([key]) => !ROW_KEYS.has(key)));
}

function exemplarOf(profile: Profile, kind: ExemplarKind): JsonObject {
  const found = profile.exemplars[kind];
  if (found === undefined) {
    throw new Error(
      `profile ${profile.harness.name}@${profile.harness.version} has no exemplar ${kind}`,
    );
  }

  return { ...found };
}

function text(step: Step): string {
  return (step.content ?? [])
    .filter((part): part is ContentPart & { type: "text" } => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

/** An image attachment with its bytes from the blobs, in the store's inline form. */
function attachment(
  part: MediaPart,
  blobs: Blobs,
  kept: JsonObject | undefined,
  where: string,
): JsonObject {
  return {
    data: Buffer.from(imageBytes(part, blobs, where)).toString("base64"),
    mime: part.source.media_type,
    source: kept?.source ?? { type: "inline" },
    name: part.source.filename ?? "",
  };
}

function tokens(step: Step): MessageTokens {
  const metrics = step.metrics ?? {};
  const read = metrics.cache_read_tokens ?? 0;
  const write = metrics.cache_write_tokens ?? 0;

  return {
    input: (metrics.input_tokens ?? 0) - read - write,
    output: metrics.output_tokens ?? 0,
    reasoning: metrics.reasoning_tokens ?? 0,
    cache: { read, write },
  };
}

/** The call's status from its outcome; the record's own wording stands only for an unanswered call it names as unfinished. */
function toolStatus(outcome: ToolOutcome, record: JsonObject): string {
  if (outcome.kind === "failed") return "error";
  if (outcome.kind === "completed") return "completed";

  const kept = typeof record.status === "string" ? record.status : undefined;
  const unfinished = kept !== undefined && kept !== "error" && kept !== "completed";

  return unfinished ? kept : "pending";
}

/** The call's state in the store's key order: status, input, its text result, its error, then what the record kept. */
function toolState(action: Action, record: JsonObject, where: string): Record<string, unknown> {
  const outcome = toolOutcome(action, where);
  const {
    status: _status,
    input: _input,
    content: _content,
    error: _error,
    ...kept
  } = (record.state ?? {}) as JsonObject;
  const result: Record<string, unknown> = {};
  if (outcome.kind !== "pending" && outcome.output !== undefined) result.content = outcome.output;
  if (outcome.kind === "failed") result.error = outcome.error;

  return { status: toolStatus(outcome, record), input: action.arguments ?? {}, ...result, ...kept };
}

/** The call's times: the recorded creation while it precedes the action's start, the start and end from the action. */
function toolTime(action: Action, recorded: unknown): Record<string, unknown> {
  const kept = (recorded ?? {}) as { created?: unknown };
  const ran = action.start_time === undefined ? undefined : ms(action.start_time, 0);
  const recordedCreated = typeof kept.created === "number" ? kept.created : undefined;
  const created = Math.min(recordedCreated ?? ran ?? 0, ran ?? Number.POSITIVE_INFINITY);
  const time: Record<string, unknown> = { created };
  if (ran !== undefined) time.ran = ran;
  if (action.end_time !== undefined) time.completed = ms(action.end_time, created);

  return time;
}

function toolData(action: Action, exemplar: JsonObject, where: string): Record<string, unknown> {
  const record = verbatimExtension("action", action)?.record ?? {};
  const { type, status, state, time, ...rest } = dataFields(record);

  return {
    type: "tool",
    id: action.action_id,
    name: action.name,
    executed: record.executed ?? exemplar.executed ?? false,
    state: toolState(action, record, where),
    time: toolTime(action, time),
    ...rest,
  };
}

// `where` is the action's path for a marker, the part's own otherwise.
function partData(
  part: ContentPart,
  action: Action | undefined,
  profile: Profile,
  where: string,
): Record<string, unknown> {
  if (part.type === "text") return { type: "text", text: part.text };

  if (action !== undefined) return toolData(action, exemplarOf(profile, "part.tool"), where);

  if (part.type === "data") return { ...part.data };

  refuse(`${where}.type`, `the store holds no ${JSON.stringify(part.type)} part in an agent step`);
}

/**
 * A part row's times. A part is created before its call runs, so the recorded creation stands while it precedes
 * the action's start and follows a start edited to before it; the update follows the action's end.
 */
function partTimes(
  identity: JsonObject,
  action: Action | undefined,
  fallback: number,
): { created: number; updated: number } {
  const recordedCreated =
    typeof identity.time_created === "number" ? identity.time_created : undefined;
  const recordedUpdated =
    typeof identity.time_updated === "number" ? identity.time_updated : undefined;
  const ran = action?.start_time === undefined ? undefined : ms(action.start_time, fallback);
  const created = Math.min(recordedCreated ?? ran ?? fallback, ran ?? Number.POSITIVE_INFINITY);
  const completed = action?.end_time === undefined ? undefined : ms(action.end_time, created);
  const updated = completed ?? recordedUpdated ?? created;

  return { created, updated: Math.max(updated, created) };
}

/** One row per content part in order; every action is named by a part, or the step is refused. */
function partRows(step: Step, message: MessageRow, profile: Profile, where: string): PartRow[] {
  const actions = new Map(namedActions(step, where).map((action) => [action.action_id, action]));
  const positions = new Map((step.actions ?? []).map((action, index) => [action.action_id, index]));
  const rows: PartRow[] = [];
  for (const [index, part] of (step.content ?? []).entries()) {
    const action = part.type === "action" ? actions.get(part.action_id) : undefined;
    const kept =
      action === undefined
        ? partIdentityOf(part)
        : (verbatimExtension("action", action)?.record ?? {});
    const path =
      action === undefined
        ? `${where}.content[${index}]`
        : `${where}.actions[${positions.get(action.action_id)}]`;
    const data = partData(part, action, profile, path);
    const times = partTimes(kept, action, message.time_created);
    rows.push({
      message_id: message.id,
      session_id: message.session_id,
      ordinal: rows.length,
      type: String(data.type),
      call_id: action === undefined ? null : action.action_id,
      time_created: times.created,
      time_updated: times.updated,
      data: JSON.stringify(data),
    });
  }

  return rows;
}

/** A message row: the id and sequence from the record when it has them, the times from the step's own. */
function messageRow(
  record: JsonObject,
  sessionId: string,
  type: MessageType,
  data: Record<string, unknown>,
  created: number,
  sequence: Sequence,
): MessageRow {
  const id =
    typeof record.id === "string" && record.id !== ""
      ? record.id
      : mintId(MESSAGE_ID_PREFIX, created);
  const updated = typeof record.time_updated === "number" ? record.time_updated : created;

  return {
    id,
    session_id: sessionId,
    type,
    seq: sequence.next(record.seq),
    time_created: created,
    time_updated: Math.max(updated, created),
    data: JSON.stringify(data),
  };
}

function userData(
  step: Step,
  record: JsonObject,
  blobs: Blobs,
  where: string,
): Record<string, unknown> {
  const created = ms(step.start_time, 0);
  const keptFiles = Array.isArray(record.files) ? (record.files as JsonObject[]) : [];
  const files: JsonObject[] = [];
  for (const [index, part] of (step.content ?? []).entries()) {
    if (part.type !== "image") continue;

    files.push(attachment(part, blobs, keptFiles[files.length], `${where}.content[${index}]`));
  }

  const { time: _time, files: _files, ...rest } = dataFields(record);

  return { time: { created }, text: text(step), files, ...rest };
}

function sessionModelOf(session: SessionRow): SessionModel {
  if (session.model === null) return {};

  const { id, providerID } = JSON.parse(session.model) as JsonObject;

  return {
    ...(typeof id === "string" ? { id } : {}),
    ...(typeof providerID === "string" ? { providerID } : {}),
  };
}

/**
 * A model as the store spells it, under the plug-in's provider where none is named.
 *
 * @throws {Error} the name or the provider is empty, which the harness refuses to decode
 */
function storeModel(
  name: string | undefined,
  provider: string | undefined,
  where: string,
): JsonObject {
  const providerID = provider ?? PROVIDER_ID;
  if (name === undefined || name === "" || providerID === "") {
    refuse(
      where,
      `the store holds no model named ${JSON.stringify(name)} under provider ${JSON.stringify(providerID)}`,
    );
  }

  return { id: name, providerID };
}

/**
 * The message's model: the step's, else the session's. A variant only where the record kept one: the harness
 * writes none of its own, and the `default` the writer once invented made its compaction keep less.
 */
function assistantModel(
  step: Step,
  record: JsonObject,
  session: SessionRow,
  where: string,
): JsonObject {
  const sessionModel = sessionModelOf(session);
  const variant = ((record.model ?? {}) as JsonObject).variant;
  const model = storeModel(
    step.model?.name ?? sessionModel.id,
    step.model?.provider ?? sessionModel.providerID,
    `${where}.model`,
  );

  return { ...model, ...(typeof variant === "string" ? { variant } : {}) };
}

/** The step's own times, with the stream marks ATIF has no field for taken from the record. */
function assistantTime(step: Step, recorded: unknown): Record<string, unknown> {
  const marks = (recorded ?? {}) as { firstToken?: unknown; streamed?: unknown };
  const created = ms(step.start_time, 0);
  const time: Record<string, unknown> = { created };
  if (typeof marks.firstToken === "number") time.firstToken = marks.firstToken;
  if (typeof marks.streamed === "number") time.streamed = marks.streamed;
  if (step.end_time !== undefined) time.completed = ms(step.end_time, created);

  return time;
}

/** The step's error: the record's full form while the message still matches, the step's code over its type. */
function errorData(step: Step, recorded: unknown, defaultType: string): unknown {
  if (step.error === undefined) return undefined;

  const kept = (recorded ?? {}) as { type?: unknown; message?: unknown };
  const type = step.error.code ?? (typeof kept.type === "string" ? kept.type : defaultType);
  if (recorded !== undefined && kept.message === step.error.message) return { ...kept, type };

  return { type, message: step.error.message ?? "" };
}

function assistantData(
  step: Step,
  record: JsonObject,
  exemplar: JsonObject,
  session: SessionRow,
  where: string,
): Record<string, unknown> {
  const {
    time,
    model: _model,
    content,
    finish: recorded,
    rawFinish,
    error,
    ...rest
  } = dataFields(record);
  const finish =
    step.stop_reason === undefined ? undefined : finishOf(step.stop_reason, `${where}.stop_reason`);
  const data: Record<string, unknown> = {
    time: assistantTime(step, time),
    agent: step.agent_name ?? String(exemplar.agent ?? ""),
    model: assistantModel(step, record, session, where),
    content: content ?? [],
  };
  if (finish !== undefined) {
    data.finish = finish;
    data.rawFinish = (recorded === finish ? rawFinish : undefined) ?? RAW_FINISH[finish] ?? finish;
  }

  data.cost = step.metrics?.cost_usd ?? 0;
  data.tokens = tokens(step);
  const errored = errorData(step, error, "unknown");
  if (errored !== undefined) data.error = errored;

  return { ...data, ...rest };
}

/** The compaction's status follows the step's outcome; the record's wording stands only while it is not the failed case. */
function compactionStatus(step: Step, recorded: unknown, where: string): string {
  if (compactionOutcome(step, where) === "failed") return "failed";

  return typeof recorded === "string" && recorded !== "failed" ? recorded : "completed";
}

/** A compaction row; the kept message, the model, and the summary stand only on a completed one. */
function compactionData(
  step: Step,
  record: JsonObject,
  session: SessionRow,
  where: string,
): Record<string, unknown> {
  const created = ms(step.start_time, 0);
  const { time: _time, status, model, error, metadata, ...rest } = dataFields(record);
  const errored = errorData(step, error, "compaction.failed");
  const summary = step.compaction?.summary;
  const data: Record<string, unknown> = {};
  if (summary !== undefined && metadata !== undefined) data.metadata = metadata;
  data.time = { created };
  data.status = compactionStatus(step, status, where);
  data.reason = reasonOf(step.compaction?.trigger ?? "auto", `${where}.compaction.trigger`);
  if (summary !== undefined) {
    const kept = model ?? (session.model === null ? undefined : sessionModelOf(session));
    if (kept !== undefined) data.model = kept;
    data.summary = summary;
  }

  if (errored !== undefined) data.error = errored;
  data.cost = step.metrics?.cost_usd ?? 0;
  data.tokens = tokens(step);

  return { ...data, ...rest };
}

function idleRows(
  records: readonly unknown[],
  sessionId: string,
  sequence: Sequence,
): MessageRow[] {
  const rows: MessageRow[] = [];
  for (const entry of records) {
    const record = (entry ?? {}) as JsonObject;
    const created = typeof record.time_created === "number" ? record.time_created : 0;
    rows.push(messageRow(record, sessionId, "idle", dataFields(record), created, sequence));
  }

  return rows;
}

function stepRows(
  step: Step,
  session: SessionRow,
  profile: Profile,
  sequence: Sequence,
  blobs: Blobs,
  where: string,
): Rows {
  const record = recordOf(step);
  const created = ms(step.start_time, session.time_created);
  const messages: MessageRow[] = [];
  const parts: PartRow[] = [];
  const kind = stepKind(step, where);
  if (kind === "user") {
    messages.push(
      messageRow(
        record,
        session.id,
        "user",
        userData(step, record, blobs, where),
        created,
        sequence,
      ),
    );
  } else if (kind === "agent") {
    const exemplar = exemplarOf(profile, "message.assistant");
    const message = messageRow(
      record,
      session.id,
      "assistant",
      assistantData(step, record, exemplar, session, where),
      created,
      sequence,
    );
    messages.push(message);
    parts.push(...partRows(step, message, profile, where));
  } else {
    messages.push(
      messageRow(
        record,
        session.id,
        "compaction",
        compactionData(step, record, session, where),
        created,
        sequence,
      ),
    );
  }

  messages.push(...idleRows(Array.isArray(record.idle) ? record.idle : [], session.id, sequence));

  return { session, messages, parts };
}

/** The session's totals as the harness adds them up: every model call's tokens, the compaction calls' included. */
function sumMetrics(
  steps: readonly Step[],
): Pick<
  SessionRow,
  | "cost"
  | "tokens_input"
  | "tokens_output"
  | "tokens_reasoning"
  | "tokens_cache_read"
  | "tokens_cache_write"
> {
  const total = {
    cost: 0,
    tokens_input: 0,
    tokens_output: 0,
    tokens_reasoning: 0,
    tokens_cache_read: 0,
    tokens_cache_write: 0,
  };
  for (const step of steps) {
    if (step.source === "user") continue;
    const counted = tokens(step);
    total.cost += step.metrics?.cost_usd ?? 0;
    total.tokens_input += counted.input;
    total.tokens_output += counted.output;
    total.tokens_reasoning += counted.reasoning;
    total.tokens_cache_read += counted.cache.read;
    total.tokens_cache_write += counted.cache.write;
  }

  return total;
}

function sessionRow(
  entry: TrajectoryWithSteps,
  ids: ReadonlyMap<string, string>,
  project: ProjectRow,
  profile: Profile,
  target: SessionTarget,
  where: string,
): SessionRow {
  const exemplar = exemplarOf(profile, "session");
  const record = (verbatimExtension("trajectory", entry.trajectory)?.record ?? {}) as JsonObject;
  const trajectory = entry.trajectory;
  const firstStep = entry.steps[0];
  const lastStep = entry.steps[entry.steps.length - 1];
  const created = ms(trajectory.start_time, ms(firstStep?.start_time, Date.now()));
  const updated =
    typeof record.time_updated === "number"
      ? record.time_updated
      : ms(lastStep?.end_time ?? lastStep?.start_time, created);
  const model = trajectory.agent.model;
  const passthrough = Object.fromEntries(
    SESSION_PASSTHROUGH.map((key) => [key, record[key] ?? exemplar[key] ?? null]),
  );
  const parent = trajectory.parent_trajectory_id;

  return {
    ...(passthrough as unknown as Pick<SessionRow, (typeof SESSION_PASSTHROUGH)[number]>),
    id: ids.get(entry.trajectory_id) ?? entry.trajectory_id,
    project_id: project.id,
    slug: String(record.slug ?? exemplar.slug ?? mintSlug()),
    parent_id: parent === undefined ? null : (ids.get(parent) ?? parent),
    directory: target.workspace,
    title: trajectory.title ?? SESSION_TITLE,
    version: profile.harness.version,
    model:
      model === undefined
        ? null
        : JSON.stringify(storeModel(model.name, model.provider, `${where}.trajectory.agent.model`)),
    time_created: created,
    time_updated: updated,
    ...sumMetrics(entry.steps),
  };
}

function insert(db: DatabaseSync, table: Table, row: Record<string, unknown>): void {
  const columns: readonly string[] = TABLE_COLUMNS[table];
  const values = columns.map((column) => {
    const value = row[column];

    return value === undefined ? null : (value as string | number | null);
  });
  db.prepare(
    `INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
  ).run(...values);
}

function bootstrap(db: DatabaseSync, schema: JsonObject): void {
  const statements = Array.isArray(schema.statements) ? schema.statements : [];
  const migrations = Array.isArray(schema.migrations) ? schema.migrations : [];
  db.exec("PRAGMA journal_mode = WAL");
  for (const statement of statements) db.exec(String(statement));
  const now = Date.now();
  for (const id of migrations) {
    db.prepare("INSERT INTO migration (id, time_completed) VALUES (?, ?)").run(String(id), now);
  }
}

/** A project column from the trajectory's record, else the exemplar, else null. */
function projectField<T extends string | number | null>(
  kept: JsonObject,
  exemplar: JsonObject,
  column: string,
): T | null {
  const value = kept[column] ?? exemplar[column];

  return value === undefined ? null : (value as T);
}

/** The project row for the workspace: the one already there, else the root's recorded project over the exemplar. */
function projectRow(
  db: DatabaseSync,
  profile: Profile,
  workspace: string,
  kept: JsonObject,
): ProjectRow {
  const existing = db.prepare("SELECT * FROM project WHERE worktree = ?").get(workspace) as
    | ProjectRow
    | undefined;
  if (existing !== undefined) return existing;

  const exemplar = exemplarOf(profile, "project");
  const now = Date.now();
  const row: ProjectRow = {
    id: createHash("sha1").update(workspace).digest("hex"),
    worktree: workspace,
    vcs: projectField(kept, exemplar, "vcs"),
    name: projectField(kept, exemplar, "name"),
    icon_url: projectField(kept, exemplar, "icon_url"),
    icon_url_override: projectField(kept, exemplar, "icon_url_override"),
    icon_color: projectField(kept, exemplar, "icon_color"),
    time_created: projectField<number>(kept, exemplar, "time_created") ?? now,
    time_updated: projectField<number>(kept, exemplar, "time_updated") ?? now,
    time_initialized: projectField(kept, exemplar, "time_initialized"),
    time_active: projectField<number>(kept, exemplar, "time_active") ?? now,
    time_archived: projectField(kept, exemplar, "time_archived"),
    sandboxes: String(kept.sandboxes ?? exemplar.sandboxes ?? "[]"),
    commands: projectField(kept, exemplar, "commands"),
  };
  insert(db, "project", row as unknown as Record<string, unknown>);

  return row;
}

/** The directories the database's path still lacks, deepest first: what opening a fresh store creates. */
function missingDirectories(database: string): string[] {
  const missing: string[] = [];
  for (let dir = dirname(database); !existsSync(dir); dir = dirname(dir)) missing.push(dir);

  return missing;
}

// The file, its sidecars, and the directories this write made for it go; what stood before the write stays.
function removeStore(database: string, created: readonly string[]): void {
  for (const suffix of ["", ...DATABASE_SIDECARS]) rmSync(database + suffix, { force: true });
  for (const dir of created) {
    if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
  }
}

function openStore(database: string, created: readonly string[], profile: Profile): DatabaseSync {
  const fresh = !existsSync(database);
  if (fresh) mkdirSync(dirname(database), { recursive: true });

  const db = new DatabaseSync(database);
  try {
    if (fresh) bootstrap(db, exemplarOf(profile, "schema"));

    checkSchema(db);
  } catch (error) {
    db.close();
    if (fresh) removeStore(database, created);

    throw error;
  }

  return db;
}

function sessionIds(document: AtifTrajectory): Map<string, string> {
  const ids = new Map<string, string>();
  for (const entry of document.trajectories) {
    const id = entry.trajectory_id;
    const created = ms(entry.trajectory.start_time, Date.now());
    ids.set(id, id.startsWith(SESSION_ID_PREFIX) ? id : mintId(SESSION_ID_PREFIX, created));
  }

  return ids;
}

function writeSession(
  db: DatabaseSync,
  entry: TrajectoryWithSteps,
  session: SessionRow,
  profile: Profile,
  blobs: Blobs,
  where: string,
): void {
  const sequence = new Sequence();
  const record = (verbatimExtension("trajectory", entry.trajectory)?.record ?? {}) as JsonObject;
  const leading = idleRows(
    Array.isArray(record.leading_idle) ? record.leading_idle : [],
    session.id,
    sequence,
  );
  const rows = entry.steps.map((step, index) =>
    stepRows(step, session, profile, sequence, blobs, `${where}.steps[${index}]`),
  );
  insert(db, "session_v2", session as unknown as Record<string, unknown>);
  for (const row of [...leading, ...rows.flatMap((made) => made.messages)]) {
    insert(db, "session_message", row as unknown as Record<string, unknown>);
  }

  for (const row of rows.flatMap((made) => made.parts)) {
    insert(db, "session_part", row as unknown as Record<string, unknown>);
  }

  const recorded = (record.event_sequence ?? {}) as JsonObject;
  const recordedSeq = typeof recorded.seq === "number" ? recorded.seq : 0;
  insert(db, "event_sequence", {
    aggregate_id: session.id,
    seq: Math.max(recordedSeq, sequence.last),
    owner_id: recorded.owner_id ?? null,
  });
}

/**
 * Write a document's trajectories into the store under `target.home`, each claiming `target.workspace`.
 *
 * @returns the root session's id and the database file
 * @throws {Error} the document has no single root trajectory, a field the store has no home for (by its path), a
 *   session id already in the store, a missing exemplar, or a media part naming a blob the document does not
 *   carry; a store this write created is removed again
 */
export async function write(
  document: SessionDocument,
  profile: Profile,
  target: SessionTarget,
): Promise<SessionFiles> {
  const { trajectory, blobs } = document;
  const roots = trajectory.trajectories.filter(
    (entry) => entry.trajectory.parent_trajectory_id === undefined,
  );
  const [root, ...moreRoots] = roots;
  if (root === undefined || moreRoots.length > 0) {
    refuse(
      "trajectories",
      `an OpenCode session is one root trajectory; the document has ${roots.length}`,
    );
  }

  refuseUncarried(document, root, profile);
  const database = databasePath(target.home);
  const fresh = !existsSync(database);
  const created = fresh ? missingDirectories(database) : [];
  const db = openStore(database, created, profile);
  let written = false;
  try {
    const ids = sessionIds(trajectory);
    const exists = db.prepare("SELECT id FROM session_v2 WHERE id = ?");
    db.exec("BEGIN");
    try {
      const rootRecord = (verbatimExtension("trajectory", root.trajectory)?.record ??
        {}) as JsonObject;
      const keptProject = (rootRecord.project ?? {}) as JsonObject;
      const project = projectRow(db, profile, target.workspace, keptProject);
      for (const [index, entry] of trajectory.trajectories.entries()) {
        const where = `trajectories[${index}]`;
        const session = sessionRow(entry, ids, project, profile, target, where);
        if (exists.get(session.id) !== undefined) {
          refuse(`${where}.trajectory_id`, `session ${session.id} is already in ${database}`);
        }

        writeSession(db, entry, session, profile, blobs, where);
      }

      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    written = true;

    return { sessionId: ids.get(root.trajectory_id) ?? root.trajectory_id, paths: [database] };
  } finally {
    db.close();
    if (!written && fresh) removeStore(database, created);
  }
}

/** A new session id in the store's grammar: `ses_`, the time in hex, then random letters and digits. */
export function mint(): string {
  return mintId(SESSION_ID_PREFIX, Date.now());
}
