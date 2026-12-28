// ATIF records into the OpenCode store: one session row per trajectory, one message row per step, one part row
// per content part. Each column comes from the step's own field, else from the identity record the reader kept,
// else from the profile's exemplar of that row kind, so a session read from the store writes back as it was and
// one from elsewhere gets rows shaped like the harness's own. A home with no store gets one from the profile's
// schema exemplar.

import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Blobs } from "../../../atif/blobs.ts";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  Extensible,
  MediaPart,
  Step,
  Timestamp,
  TrajectoryWithSteps,
} from "../../../atif/records.ts";
import { verbatimExtension } from "../../../atif/records.ts";
import type { JsonObject } from "../../../json.ts";
import type { Profile } from "../../../profile/records.ts";
import type { Placement, SessionDocument, SessionFiles } from "../../records.ts";
import {
  compactionOutcome,
  DATABASE_SIDECARS,
  imageBytes,
  type MessageRow,
  type MessageTokens,
  type MessageType,
  namedActions,
  type PartRow,
  type ProjectRow,
  partIdentityOf,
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
const RAW_FINISH: Readonly<Record<string, string>> = {
  stop: "end_turn",
  "tool-calls": "tool_use",
  length: "max_tokens",
};
const ROW_KEYS = new Set(["id", "seq", "time_created", "time_updated", "idle", "ordinal", "files"]);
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
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!ROW_KEYS.has(key)) data[key] = value;
  }

  return data;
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
function attachment(part: MediaPart, blobs: Blobs, kept: JsonObject | undefined): JsonObject {
  return {
    data: Buffer.from(imageBytes(part, blobs)).toString("base64"),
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
function toolState(action: Action, record: JsonObject): Record<string, unknown> {
  const outcome = toolOutcome(action);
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

function toolData(action: Action, exemplar: JsonObject): Record<string, unknown> {
  const record = verbatimExtension("action", action)?.record ?? {};
  const { type, status, state, time, ...rest } = dataFields(record);

  return {
    type: "tool",
    id: action.action_id,
    name: action.name,
    executed: record.executed ?? exemplar.executed ?? false,
    state: toolState(action, record),
    time: toolTime(action, time),
    ...rest,
  };
}

function partData(
  part: ContentPart,
  action: Action | undefined,
  profile: Profile,
): Record<string, unknown> {
  if (part.type === "text") return { type: "text", text: part.text };

  if (action !== undefined) return toolData(action, exemplarOf(profile, "part.tool"));

  if (part.type === "data") return { ...part.data };

  if (part.type === "reasoning") return { type: "reasoning", text: part.reasoning.text ?? "" };

  throw new Error(`a ${part.type} part has no place in an OpenCode assistant message`);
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
function partRows(step: Step, message: MessageRow, profile: Profile): PartRow[] {
  const actions = new Map(namedActions(step).map((action) => [action.action_id, action]));
  const rows: PartRow[] = [];
  for (const part of step.content ?? []) {
    const action = part.type === "action" ? actions.get(part.action_id) : undefined;
    const kept =
      action === undefined
        ? partIdentityOf(part)
        : (verbatimExtension("action", action)?.record ?? {});
    const data = partData(part, action, profile);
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

function userData(step: Step, record: JsonObject, blobs: Blobs): Record<string, unknown> {
  const created = ms(step.start_time, 0);
  const keptFiles = Array.isArray(record.files) ? (record.files as JsonObject[]) : [];
  const files = (step.content ?? [])
    .filter(
      (part): part is MediaPart =>
        part.type !== "text" &&
        part.type !== "action" &&
        part.type !== "data" &&
        part.type !== "reasoning",
    )
    .map((part, index) => attachment(part, blobs, keptFiles[index]));
  const { time: _time, files: _files, ...rest } = dataFields(record);

  return { time: { created }, text: text(step), files, ...rest };
}

function assistantModel(
  step: Step,
  record: JsonObject,
  exemplar: JsonObject,
  session: SessionRow,
): JsonObject {
  const sessionModel = JSON.parse(session.model ?? "{}") as JsonObject;
  const recordModel = (record.model ?? {}) as JsonObject;
  const exemplarModel = (exemplar.model ?? {}) as JsonObject;

  return {
    id: step.model?.name ?? String(sessionModel.id ?? ""),
    providerID: step.model?.provider ?? String(sessionModel.providerID ?? ""),
    variant: recordModel.variant ?? exemplarModel.variant ?? "default",
  };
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
  const finish = step.stop_reason;
  const data: Record<string, unknown> = {
    time: assistantTime(step, time),
    agent: step.agent_name ?? String(exemplar.agent ?? ""),
    model: assistantModel(step, record, exemplar, session),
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
function compactionStatus(step: Step, recorded: unknown): string {
  if (compactionOutcome(step) === "failed") return "failed";

  return typeof recorded === "string" && recorded !== "failed" ? recorded : "completed";
}

function compactionData(
  step: Step,
  record: JsonObject,
  session: SessionRow,
): Record<string, unknown> {
  const created = ms(step.start_time, 0);
  const { time: _time, status, model, error, metadata, ...rest } = dataFields(record);
  const errored = errorData(step, error, "compaction.failed");
  const data: Record<string, unknown> = {};
  if (metadata !== undefined) data.metadata = metadata;
  data.time = { created };
  data.status = compactionStatus(step, status);
  data.reason = step.compaction?.trigger ?? "auto";
  if (step.compaction?.summary !== undefined) {
    const sessionModel = model ?? (session.model === null ? undefined : JSON.parse(session.model));
    if (sessionModel !== undefined) data.model = sessionModel;
    data.summary = step.compaction.summary;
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
): Rows {
  const record = recordOf(step);
  const created = ms(step.start_time, session.time_created);
  const messages: MessageRow[] = [];
  const parts: PartRow[] = [];
  const kind = stepKind(step);
  if (kind === "user") {
    messages.push(
      messageRow(record, session.id, "user", userData(step, record, blobs), created, sequence),
    );
  } else if (kind === "agent") {
    const exemplar = exemplarOf(profile, "message.assistant");
    const message = messageRow(
      record,
      session.id,
      "assistant",
      assistantData(step, record, exemplar, session),
      created,
      sequence,
    );
    messages.push(message);
    parts.push(...partRows(step, message, profile));
  } else {
    messages.push(
      messageRow(
        record,
        session.id,
        "compaction",
        compactionData(step, record, session),
        created,
        sequence,
      ),
    );
  }

  messages.push(...idleRows(Array.isArray(record.idle) ? record.idle : [], session.id, sequence));

  return { session, messages, parts };
}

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
    if (step.source !== "agent") continue;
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
  target: Placement,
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
  const passthrough: Record<string, unknown> = {};
  for (const key of SESSION_PASSTHROUGH) passthrough[key] = record[key] ?? exemplar[key] ?? null;
  const parent = trajectory.parent_trajectory_id;

  return {
    ...(passthrough as unknown as Pick<SessionRow, (typeof SESSION_PASSTHROUGH)[number]>),
    id: ids.get(entry.trajectory_id) ?? entry.trajectory_id,
    project_id: project.id,
    slug: String(record.slug ?? exemplar.slug ?? mintSlug()),
    parent_id: parent === undefined ? null : (ids.get(parent) ?? parent),
    directory: target.workspace,
    title: trajectory.title ?? null,
    version: profile.harness.version,
    model:
      model === undefined
        ? ((exemplar.model as string | null) ?? null)
        : JSON.stringify({ id: model.name, providerID: model.provider }),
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

function openStore(database: string, profile: Profile): DatabaseSync {
  const fresh = !existsSync(database);
  if (fresh) mkdirSync(dirname(database), { recursive: true });

  const db = new DatabaseSync(database);
  try {
    if (fresh) bootstrap(db, exemplarOf(profile, "schema"));

    checkSchema(db);
  } catch (error) {
    db.close();
    if (fresh) {
      for (const suffix of ["", ...DATABASE_SIDECARS]) rmSync(database + suffix, { force: true });
    }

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
): void {
  const sequence = new Sequence();
  const record = (verbatimExtension("trajectory", entry.trajectory)?.record ?? {}) as JsonObject;
  const leading = idleRows(
    Array.isArray(record.leading_idle) ? record.leading_idle : [],
    session.id,
    sequence,
  );
  const rows = entry.steps.map((step) => stepRows(step, session, profile, sequence, blobs));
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
 * @throws {Error} the document has no single root trajectory, a session id is already in the store, the profile
 *   lacks an exemplar the rows need, or a media part names a blob the document does not carry
 */
export async function write(
  document: SessionDocument,
  profile: Profile,
  target: Placement,
): Promise<SessionFiles> {
  const { trajectory, blobs } = document;
  const roots = trajectory.trajectories.filter(
    (entry) => entry.trajectory.parent_trajectory_id === undefined,
  );
  const [root, ...moreRoots] = roots;
  if (root === undefined || moreRoots.length > 0) {
    throw new Error(`an OpenCode session is one root trajectory; the document has ${roots.length}`);
  }

  const database = databasePath(target.home);
  const db = openStore(database, profile);
  try {
    const ids = sessionIds(trajectory);
    const exists = db.prepare("SELECT id FROM session_v2 WHERE id = ?");
    db.exec("BEGIN");
    try {
      const rootRecord = (verbatimExtension("trajectory", root.trajectory)?.record ??
        {}) as JsonObject;
      const keptProject = (rootRecord.project ?? {}) as JsonObject;
      const project = projectRow(db, profile, target.workspace, keptProject);
      for (const entry of trajectory.trajectories) {
        const session = sessionRow(entry, ids, project, profile, target);
        if (exists.get(session.id) !== undefined) {
          throw new Error(`session ${session.id} is already in ${database}`);
        }

        writeSession(db, entry, session, profile, blobs);
      }

      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }

    return { sessionId: ids.get(root.trajectory_id) ?? root.trajectory_id, paths: [database] };
  } finally {
    db.close();
  }
}
