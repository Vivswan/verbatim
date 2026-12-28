// An OpenCode session, and the sessions under it, as one ATIF document: each message a step, each tool part an
// action, each attachment a media part. Every row field has a home: the mapped ones in ATIF's own fields, the
// rest under verbatim's extension namespace, so the writer can put the rows back as they were.

import type { DatabaseSync, StatementSync } from "node:sqlite";
import { type Blobs, sha256Urn } from "../../../atif/blobs.ts";
import type {
  Action,
  ContentPart,
  Extensions,
  MediaPart,
  Sha256Urn,
  Step,
  StepMetrics,
  TextPart,
  Timestamp,
  TrajectoryWithSteps,
} from "../../../atif/records.ts";
import { ATIF_SCHEMA_VERSION, VERBATIM_EXTENSION_NAMESPACE } from "../../../atif/records.ts";
import { isPresent } from "../../../fs.ts";
import type { JsonObject } from "../../../json.ts";
import type { SessionDocument } from "../../records.ts";
import {
  type AssistantMessageData,
  type CompactionMessageData,
  type EventSequenceRow,
  HARNESS_NAME,
  type IdleMessageData,
  type MessageRow,
  type MessageTokens,
  type PartRow,
  type ProjectRow,
  type SessionRow,
  type TextPartData,
  type ToolPartData,
  type UserFile,
  type UserMessageData,
} from "../records.ts";
import { databasePath, openStoreCopy, parseLocation } from "./util.ts";

const MEDIA_TYPES = ["image", "audio", "video"] as const;

interface StoreReader {
  readonly session: (id: string) => SessionRow | undefined;
  readonly children: (id: string) => SessionRow[];
  readonly project: (id: string) => ProjectRow | undefined;
  readonly sequence: (id: string) => EventSequenceRow | undefined;
  readonly messages: (sessionId: string) => MessageRow[];
  readonly parts: (messageId: string) => PartRow[];
}

function ext(record: JsonObject): Extensions {
  return { [VERBATIM_EXTENSION_NAMESPACE]: { record } };
}

function isoTime(ms: number): Timestamp {
  return new Date(ms).toISOString();
}

function reader(db: DatabaseSync): StoreReader {
  const session = db.prepare("SELECT * FROM session_v2 WHERE id = ?");
  const children = db.prepare(
    "SELECT * FROM session_v2 WHERE parent_id = ? ORDER BY time_created, id",
  );
  const project = db.prepare("SELECT * FROM project WHERE id = ?");
  const sequence = db.prepare("SELECT * FROM event_sequence WHERE aggregate_id = ?");
  const messages = db.prepare("SELECT * FROM session_message WHERE session_id = ? ORDER BY seq");
  const parts = db.prepare("SELECT * FROM session_part WHERE message_id = ? ORDER BY ordinal");
  const rows = <T>(statement: StatementSync, key: string): T[] =>
    statement.all(key) as unknown as T[];

  return {
    session: (id) => rows<SessionRow>(session, id)[0],
    children: (id) => rows<SessionRow>(children, id),
    project: (id) => rows<ProjectRow>(project, id)[0],
    sequence: (id) => rows<EventSequenceRow>(sequence, id)[0],
    messages: (sessionId) => rows<MessageRow>(messages, sessionId),
    parts: (messageId) => rows<PartRow>(parts, messageId),
  };
}

function metrics(tokens: MessageTokens, cost: number): StepMetrics {
  return {
    input_tokens: tokens.input + tokens.cache.read + tokens.cache.write,
    output_tokens: tokens.output,
    cache_read_tokens: tokens.cache.read,
    cache_write_tokens: tokens.cache.write,
    reasoning_tokens: tokens.reasoning,
    cost_usd: cost,
  };
}

function rowIdentity(row: MessageRow): JsonObject {
  return {
    id: row.id,
    seq: row.seq,
    time_created: row.time_created,
    time_updated: row.time_updated,
  };
}

function partIdentity(row: PartRow): JsonObject {
  return { ordinal: row.ordinal, time_created: row.time_created, time_updated: row.time_updated };
}

function mediaPart(file: UserFile, blobs: Map<Sha256Urn, Uint8Array>): MediaPart {
  const prefix = file.mime.split("/")[0] ?? "";
  const found = MEDIA_TYPES.find((type) => type === prefix);
  const bytes = new Uint8Array(Buffer.from(file.data, "base64"));
  const digest = sha256Urn(bytes);
  blobs.set(digest, bytes);

  return {
    type: found ?? "document",
    source: { digest, media_type: file.mime, size_bytes: bytes.byteLength, filename: file.name },
  };
}

/** The attachments' `source` fields, one per media part in order, kept on the step since ATIF has no field for them. */
function userStep(row: MessageRow, blobs: Map<Sha256Urn, Uint8Array>): Step {
  const data = JSON.parse(row.data) as UserMessageData;
  const { text, files, time, ...rest } = data;
  const content: ContentPart[] = [
    { type: "text", text },
    ...files.map((file) => mediaPart(file, blobs)),
  ];

  return {
    source: "user",
    start_time: isoTime(time.created),
    content,
    extensions: ext({
      ...rowIdentity(row),
      time,
      files: files.map((file) => ({ source: file.source })),
      ...rest,
    }),
  };
}

function textPart(data: TextPartData): TextPart {
  return { type: "text", text: data.text };
}

/**
 * A call's result as the store holds it: text items. Any other item kind is unmeasured and refused by name.
 *
 * @throws {Error} a content item that is not a text item
 */
function outputParts(
  callId: string,
  content: readonly TextPartData[] | undefined,
): TextPart[] | undefined {
  if (content === undefined) return undefined;

  return content.map((item) => {
    if (item.type !== "text" || typeof item.text !== "string") {
      throw new Error(
        `call ${callId} holds a result item of type ${JSON.stringify(item.type)}, which this plug-in has no part for`,
      );
    }

    return { type: "text", text: item.text };
  });
}

function action(row: PartRow, data: ToolPartData): Action {
  const { state, time, id, name, type, ...rest } = data;
  const { input, content, error, status, ...stateRest } = state;
  const output = outputParts(id, content);

  return {
    action_id: id,
    name,
    arguments: input,
    ...(output === undefined ? {} : { output }),
    ...(error === undefined
      ? {}
      : { errored: true, error: { code: error.type, message: error.message } }),
    ...(time.ran === undefined ? {} : { start_time: isoTime(time.ran) }),
    ...(time.completed === undefined ? {} : { end_time: isoTime(time.completed) }),
    extensions: ext({ ...partIdentity(row), type, status, time, state: stateRest, ...rest }),
  };
}

interface AssistantParts {
  readonly content: ContentPart[];
  readonly actions: Action[];
}

/** Each row's identity rides on its own part: an action's on the action, a text or data part's on the part. */
function assistantParts(rows: readonly PartRow[]): AssistantParts {
  const content: ContentPart[] = [];
  const actions: Action[] = [];
  for (const row of rows) {
    const data = JSON.parse(row.data) as JsonObject;
    if (data.type === "tool") {
      const made = action(row, data as unknown as ToolPartData);
      actions.push(made);
      content.push({ type: "action", action_id: made.action_id });
    } else if (data.type === "text") {
      content.push({
        ...textPart(data as unknown as TextPartData),
        extensions: ext(partIdentity(row)),
      });
    } else {
      content.push({ type: "data", data, extensions: ext(partIdentity(row)) });
    }
  }

  return { content, actions };
}

/** A message's error in ATIF's words, the mapping the tool action uses: `type` is the code. */
function stepError(error: JsonObject): { code?: string; message: string } {
  const message = String(error.message ?? "");

  return typeof error.type === "string" ? { code: error.type, message } : { message };
}

function assistantStep(row: MessageRow, parts: readonly PartRow[]): Step {
  const data = JSON.parse(row.data) as AssistantMessageData;
  const { time, agent, model, tokens, cost, finish, error, ...rest } = data;
  const recordedFinish: JsonObject = finish === undefined ? {} : { finish };
  const { content, actions } = assistantParts(parts);
  const step: Step = {
    source: "agent",
    agent_name: agent,
    start_time: isoTime(time.created),
    model: { name: model.id, provider: model.providerID },
    content,
    actions,
    metrics: metrics(tokens, cost),
    ...(time.completed === undefined ? {} : { end_time: isoTime(time.completed) }),
    ...(finish === undefined ? {} : { stop_reason: finish }),
    ...(error === undefined ? {} : { error: stepError(error) }),
  };

  const { id: modelId, providerID, ...modelRest } = model;
  const record: JsonObject = {
    ...rowIdentity(row),
    time,
    model: modelRest,
    ...recordedFinish,
    ...(error === undefined ? {} : { error }),
    ...rest,
  };

  return { ...step, extensions: ext(record) };
}

function compactionStep(row: MessageRow): Step {
  const data = JSON.parse(row.data) as CompactionMessageData;
  const { time, reason, summary, tokens, cost, error, ...rest } = data;
  const step: Step = {
    source: "system",
    start_time: isoTime(time.created),
    compaction: summary === undefined ? { trigger: reason } : { trigger: reason, summary },
    metrics: metrics(tokens, cost),
    ...(error === undefined ? {} : { error: stepError(error) }),
  };
  const record: JsonObject = {
    ...rowIdentity(row),
    time,
    ...(error === undefined ? {} : { error }),
    ...rest,
  };

  return { ...step, extensions: ext(record) };
}

function idleRecord(row: MessageRow): JsonObject {
  const data = JSON.parse(row.data) as IdleMessageData;

  return { ...rowIdentity(row), ...data };
}

function attachIdle(step: Step, idle: JsonObject): Step {
  const payload = step.extensions?.[VERBATIM_EXTENSION_NAMESPACE] ?? {};
  const record = (payload.record ?? {}) as JsonObject;
  const idles = Array.isArray(record.idle) ? [...(record.idle as JsonObject[])] : [];
  idles.push(idle);

  return { ...step, extensions: ext({ ...record, idle: idles }) };
}

function stepsOf(
  store: StoreReader,
  sessionId: string,
  blobs: Map<Sha256Urn, Uint8Array>,
): { steps: Step[]; leadingIdle: JsonObject[] } {
  const steps: Step[] = [];
  const leadingIdle: JsonObject[] = [];
  for (const row of store.messages(sessionId)) {
    if (row.type === "user") {
      steps.push(userStep(row, blobs));
    } else if (row.type === "assistant") {
      steps.push(assistantStep(row, store.parts(row.id)));
    } else if (row.type === "compaction") {
      steps.push(compactionStep(row));
    } else if (row.type === "idle") {
      const last = steps.pop();
      if (last === undefined) {
        leadingIdle.push(idleRecord(row));
      } else {
        steps.push(attachIdle(last, idleRecord(row)));
      }
    } else {
      throw new Error(
        `message ${row.id} has type ${JSON.stringify(row.type)}, which this plug-in has no step for`,
      );
    }
  }

  return { steps, leadingIdle };
}

function trajectoryOf(
  store: StoreReader,
  row: SessionRow,
  rootId: string,
  project: ProjectRow | undefined,
  blobs: Map<Sha256Urn, Uint8Array>,
): TrajectoryWithSteps {
  const { steps, leadingIdle } = stepsOf(store, row.id, blobs);
  const {
    id,
    parent_id,
    directory,
    title,
    version,
    model,
    time_created,
    tokens_input,
    tokens_output,
    tokens_reasoning,
    tokens_cache_read,
    tokens_cache_write,
    cost,
    ...rest
  } = row;
  const parsedModel = model === null ? undefined : (JSON.parse(model) as JsonObject);
  const sequence = store.sequence(id);
  const record: JsonObject = {
    ...rest,
    leading_idle: leadingIdle,
    ...(project === undefined ? {} : { project: { ...project } }),
    ...(sequence === undefined
      ? {}
      : { event_sequence: { seq: sequence.seq, owner_id: sequence.owner_id } }),
  };

  const trajectory: TrajectoryWithSteps = {
    type: "trajectory",
    session_id: rootId,
    trajectory_id: id,
    trajectory: {
      ...(parent_id === null ? {} : { parent_trajectory_id: parent_id }),
      ...(title === null ? {} : { title }),
      start_time: isoTime(time_created),
      agent: {
        name: HARNESS_NAME,
        version,
        ...(parsedModel === undefined
          ? {}
          : { model: { name: String(parsedModel.id), provider: String(parsedModel.providerID) } }),
      },
      environments: [{ cwd: directory }],
      extensions: {
        [VERBATIM_EXTENSION_NAMESPACE]: { harness: { name: HARNESS_NAME, version }, record },
      },
    },
    steps,
  };

  return trajectory;
}

function descendants(store: StoreReader, root: SessionRow): SessionRow[] {
  const rows = [root];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row !== undefined) rows.push(...store.children(row.id));
  }

  return rows;
}

// The root session and every session under it, as one document, off one open store.
function documentOf(rows: StoreReader, root: SessionRow): SessionDocument {
  const blobs = new Map<Sha256Urn, Uint8Array>();
  const trajectories = descendants(rows, root).map((row) =>
    trajectoryOf(rows, row, root.id, rows.project(row.project_id), blobs),
  );
  const trajectory = {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    sessions: [
      {
        type: "session",
        session_id: root.id,
        session: {
          ...(root.title === null ? {} : { title: root.title }),
          start_time: isoTime(root.time_created),
        },
      },
    ],
    trajectories,
    extensions: [],
  } as const;

  return { trajectory, blobs: blobs as Blobs };
}

/**
 * Read one OpenCode session and every session under it into an ATIF document.
 *
 * @param path - the location `locate` printed: `<database>#<session id>`
 * @returns the root session as a trajectory, each subagent session as a sibling trajectory, and the attachments'
 *   bytes as blobs by digest
 * @throws {Error} the store is missing, another version's, or has no such session
 */
export async function read(path: string): Promise<SessionDocument> {
  const location = parseLocation(path);
  using store = openStoreCopy(location.database);
  const rows = reader(store.db);
  const root = rows.session(location.sessionId);
  if (root === undefined) {
    throw new Error(`no session ${location.sessionId} in ${location.database}`);
  }

  return documentOf(rows, root);
}

/**
 * The session under `home` with `id` as one document, or nothing when the store does not hold it yet.
 *
 * @throws {Error} the store is another version's, or the session's rows cannot be read
 */
export async function readSession(home: string, id: string): Promise<SessionDocument | undefined> {
  const database = databasePath(home);
  if (!isPresent(database)) return undefined;

  using store = openStoreCopy(database);
  const rows = reader(store.db);
  const root = rows.session(id);

  return root === undefined ? undefined : documentOf(rows, root);
}
