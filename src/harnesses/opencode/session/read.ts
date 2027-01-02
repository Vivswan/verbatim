// An OpenCode session, and the sessions under it, as one ATIF document: each message a step, each tool part an
// action, each attachment a media part. Every row field has a home: the mapped ones in ATIF's own fields, the
// rest under verbatim's extension namespace, so the writer can put the rows back as they were.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DatabaseSync, StatementSync } from "node:sqlite";
import { Array as Arr } from "effect";
import { uniq } from "es-toolkit";
import { type Blobs, sha256Urn } from "../../../atif/document/blobs.ts";
import type {
  Action,
  ContentPart,
  Extensions,
  MediaPart,
  Sha256Urn,
  Step,
  TextPart,
  Timestamp,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import {
  ATIF_SCHEMA_VERSION,
  VERBATIM_EXTENSION_NAMESPACE,
} from "../../../atif/document/records.ts";
import { messageOf } from "../../../shared/error.ts";
import { isPresent } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { verifiedAt } from "../../contract/harness/harness.ts";
import type { SessionDocument } from "../../contract/records/records.ts";
import { stopReasonOf } from "../harness/end-state.ts";
import {
  type AssistantMessageData,
  attachmentKindOf,
  BLOBS_DIR,
  type CompactionMessageData,
  type EventSequenceRow,
  HARNESS_NAME,
  INLINE_PART,
  type InstructionBlobRow,
  type InstructionStateRow,
  isKindedTurnRowType,
  MEDIA_PREFIX,
  MEDIA_REF,
  MESSAGES_USAGE,
  type MessageRow,
  type MessageTokens,
  metricsOf,
  OPENCODE_VERSION,
  type PartRow,
  type ProjectRow,
  type SessionRow,
  type TextPartData,
  type ToolPartData,
  type ToolResultItem,
  type UserFile,
  type UserMessageData,
} from "../harness/records.ts";
import { inlineItemFault } from "../store/record-schema.ts";
import { wholeOutput } from "./output.ts";
import { databasePath, openStoreCopy } from "./util.ts";

// The rows of one open store, by the key each is looked up by; dataDir is the directory the database sits in,
// and blobFile the file the store keeps a blob's bytes in, by the hex hash a media reference names.
interface StoreReader {
  readonly dataDir: string;
  readonly tree: (id: string) => SessionRow[];
  readonly project: (id: string) => ProjectRow | undefined;
  readonly sequence: (id: string) => EventSequenceRow | undefined;
  readonly messages: (sessionId: string) => MessageRow[];
  readonly parts: (messageId: string) => PartRow[];
  readonly instructionState: (sessionId: string) => InstructionStateRow | undefined;
  readonly instructionBlobs: (hashes: readonly string[]) => InstructionBlobRow[];
  readonly blobFile: (hash: string) => string;
}

function ext(record: JsonObject): Extensions {
  return { [VERBATIM_EXTENSION_NAMESPACE]: { record } };
}

function isoTime(ms: number): Timestamp {
  return new Date(ms).toISOString();
}

function reader(db: DatabaseSync, dataDir: string): StoreReader {
  // The session and every session under it in one query, the root first and then each depth's rows by creation.
  // The outer ORDER BY carries the order: the order a recursive table's rows come out in is undefined without one
  // (https://www.sqlite.org/lang_with.html#recursive_common_table_expressions).
  const tree = db.prepare(`
    WITH RECURSIVE tree(id, depth) AS (
      SELECT id, 0 FROM session_v2 WHERE id = ?
      UNION ALL
      SELECT child.id, tree.depth + 1 FROM session_v2 AS child JOIN tree ON child.parent_id = tree.id
    )
    SELECT session_v2.* FROM tree JOIN session_v2 USING (id)
    ORDER BY tree.depth, session_v2.time_created, session_v2.id
  `);
  const project = db.prepare("SELECT * FROM project WHERE id = ?");
  const sequence = db.prepare("SELECT * FROM event_sequence WHERE aggregate_id = ?");
  const messages = db.prepare("SELECT * FROM session_message WHERE session_id = ? ORDER BY seq");
  const parts = db.prepare("SELECT * FROM session_part WHERE message_id = ? ORDER BY ordinal");
  const instructionState = db.prepare("SELECT * FROM instruction_state WHERE session_id = ?");
  const instructionBlob = db.prepare("SELECT * FROM instruction_blob WHERE hash = ?");
  const rows = <T>(statement: StatementSync, key: string): T[] =>
    statement.all(key) as unknown as T[];

  return {
    dataDir,
    tree: (id) => rows<SessionRow>(tree, id),
    project: (id) => rows<ProjectRow>(project, id)[0],
    sequence: (id) => rows<EventSequenceRow>(sequence, id)[0],
    messages: (sessionId) => rows<MessageRow>(messages, sessionId),
    parts: (messageId) => rows<PartRow>(parts, messageId),
    instructionState: (sessionId) => rows<InstructionStateRow>(instructionState, sessionId)[0],
    instructionBlobs: (hashes) =>
      hashes.flatMap((hash) => rows<InstructionBlobRow>(instructionBlob, hash)),
    blobFile: (hash) => join(dataDir, BLOBS_DIR, hash),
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

// An attachment as the media part it becomes and the record the reader keeps for it.
interface Attachment {
  readonly part: MediaPart;
  readonly record: JsonObject;
}

// An attachment's bytes: inline as base64, or under a media reference to the store's blob directory (2.7.0 keeps
// a file's bytes at <data>/blobs/<sha256 hex> and names them `media:<hex>`); a reference whose blob file the store
// lacks is refused by name: the legacy `blob` table the harness falls back to is not read here (GAPS `media-refs`).
function fileBytes(file: UserFile, store: StoreReader): Uint8Array {
  if ("data" in file) return new Uint8Array(Buffer.from(file.data, "base64"));

  const label = file.name ?? file.mime;
  if (!MEDIA_REF.test(file.uri)) {
    throw new Error(
      `attachment ${label} carries neither inline bytes nor a media reference; this plug-in has no shape for it`,
    );
  }

  const path = store.blobFile(file.uri.slice(MEDIA_PREFIX.length));
  if (!isPresent(path)) {
    throw new Error(
      `attachment ${label} is the media reference ${file.uri}, and the store holds no blob file at ${path} for it; this plug-in reads a reference only beside its blob`,
    );
  }

  return new Uint8Array(readFileSync(path));
}

// An attachment as the media part its mime makes it, and the record the reader keeps for it: the row's entry in
// its key order with the bytes' digest under `data` (the blob holds the bytes), so the writer puts the entry back
// as it was and tells this attachment from another by its bytes, mime, and name, the reference dropped or not.
function attachmentOf(
  file: UserFile,
  blobs: Map<Sha256Urn, Uint8Array>,
  store: StoreReader,
): Attachment {
  const bytes = fileBytes(file, store);
  const digest = sha256Urn(bytes);
  blobs.set(digest, bytes);
  const record: JsonObject = { ...file, data: digest };

  return {
    part: {
      type: attachmentKindOf(file.mime),
      source: {
        digest,
        media_type: file.mime,
        size_bytes: bytes.byteLength,
        ...(file.name === undefined ? {} : { filename: file.name }),
      },
    },
    record,
  };
}

// The row's data rides under the record in its key order, each attachment as its record, so the writer puts an
// unchanged row back as it was; a row without a `files` list (2.7.0 has it optional) keeps none.
function userStep(row: MessageRow, blobs: Map<Sha256Urn, Uint8Array>, store: StoreReader): Step {
  const data = JSON.parse(row.data) as UserMessageData;
  const attachments = (data.files ?? []).map((file) => attachmentOf(file, blobs, store));
  const record = Object.fromEntries(
    Object.entries(data).map(([key, value]) =>
      key === "files" ? [key, attachments.map((made) => made.record)] : [key, value],
    ),
  );

  return {
    source: "user",
    start_time: isoTime(data.time.created),
    content: [{ type: "text", text: data.text }, ...attachments.map((made) => made.part)],
    extensions: ext({ ...rowIdentity(row), ...record }),
  };
}

// A call's result as the reader carries it: the text items; a file item (schema/tool.ts Content; an image read stores
// one, measured) is refused by name.
function outputParts(
  callId: string,
  content: readonly ToolResultItem[] | undefined,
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

// The row's data goes under the record whole, in its key order (the state parsed, the tool's name beside it), so
// the writer can tell a call written back as read from one edited; a call whose input still streamed holds it as
// text there alone, since ATIF's arguments are an object. The arguments are the record's input copied, so an edit
// of one in place leaves the baseline the writer judges the call by as read. A cut result's whole output comes
// from the file the state names, the row keeping the cut text (gaps/opencode.md `tool-output`).
function action(identity: JsonObject, data: ToolPartData, dataDir: string): Action {
  const { state, time, id, name } = data;
  const { input } = state;
  const stored = "content" in state ? state.content : undefined;
  const metadata = "metadata" in state ? state.metadata : undefined;
  const whole =
    stored === undefined ? undefined : wholeOutput({ content: stored, metadata }, name, dataDir);
  const output = outputParts(id, whole?.content);
  const error = "error" in state ? state.error : undefined;
  // The whole output's digest rides beside the identity, so the writer tells it from an edited result.
  const restored: JsonObject = whole?.restored === undefined ? {} : { restored: whole.restored };

  // An empty input is what the store writes for a call with no arguments, so none are given back.
  return {
    action_id: id,
    name,
    ...(isJsonObject(input) && Object.keys(input).length > 0
      ? { arguments: structuredClone(input) }
      : {}),
    ...(output === undefined ? {} : { output }),
    ...(error === undefined ? {} : { errored: true, error: stepError(error) }),
    ...(time.ran === undefined ? {} : { start_time: isoTime(time.ran) }),
    ...(time.completed === undefined ? {} : { end_time: isoTime(time.completed) }),
    extensions: ext({ ...identity, ...restored, ...(data as unknown as JsonObject) }),
  };
}

// A message's parts as ATIF has them: its content in row order, and the calls its markers name.
interface AssistantParts {
  readonly content: ContentPart[];
  readonly actions: Action[];
}

// A part's data with the identity it rides under: a row's ordinal and times, or the index of an item the
// assistant row held in its own `content`.
interface PartItem {
  readonly identity: JsonObject;
  readonly data: JsonObject;
}

// Each item's identity rides on its own part: an action's on the action, a text or data part's on the part; the
// item's data rides under the record whole, in its key order, as the baseline the writer tells an unchanged part
// by (a text by its text, a row of another kind by its whole data) and the walk a replay datum's text. A data
// part's payload is that data copied, so an edit of it in place leaves the baseline as read.
function partsOf(items: readonly PartItem[], dataDir: string): AssistantParts {
  const content: ContentPart[] = [];
  const actions: Action[] = [];
  for (const { identity, data } of items) {
    const record = ext({ ...identity, ...data });
    if (data.type === "tool") {
      const made = action(identity, data as unknown as ToolPartData, dataDir);
      actions.push(made);
      content.push({ type: "action", action_id: made.action_id });
    } else if (data.type === "text") {
      const { text } = data as unknown as TextPartData;
      content.push({ type: "text", text, extensions: record });
    } else {
      content.push({ type: "data", data: structuredClone(data), extensions: record });
    }
  }

  return { content, actions };
}

// A message's parts: its part rows, or, where it has none, the items its own `content` holds (2.7.0 writes a
// message so with part rows off, and keeps one an older store wrote), each marked by its index there in place of
// a row's ordinal, so the writer puts an unchanged row back with them in place and gives an edited one part rows.
function assistantParts(
  rows: readonly PartRow[],
  inline: readonly JsonObject[],
  dataDir: string,
): AssistantParts {
  if (rows.length > 0 || inline.length === 0) {
    return partsOf(
      rows.map((row) => ({
        identity: partIdentity(row),
        data: JSON.parse(row.data) as JsonObject,
      })),
      dataDir,
    );
  }

  // Each part's record is its own copy of the item, apart from the message record's list, so an edit of one in
  // place leaves the other as read.
  return partsOf(
    inline.map((data, index) => ({
      identity: { [INLINE_PART]: index },
      data: structuredClone(data),
    })),
    dataDir,
  );
}

// A message's error in ATIF's words, the mapping the tool action uses: `type` is the code.
function stepError(error: JsonObject): { code?: string; message: string } {
  const message = String(error.message ?? "");

  return typeof error.type === "string" ? { code: error.type, message } : { message };
}

// A message's inline items, each a part 2.7.0 writes (InlineItem) before the reader takes it by its type; the
// list, an item off the union, and inline items beside part rows (2.7.0 appends an older store's after the rows)
// are each refused naming the message, never read as a data part or crashed on.
function inlineItems(row: MessageRow, content: unknown, rows: number): readonly JsonObject[] {
  if (!Array.isArray(content)) {
    throw new Error(
      `message ${row.id} holds no list of inline items under content (${OPENCODE_VERSION} writes one, empty where the parts are rows)`,
    );
  }
  if (rows > 0 && content.length > 0) {
    throw new Error(
      `message ${row.id} holds ${content.length} inline items beside its ${rows} part rows; this plug-in reads a message's parts from its rows or inline, never both`,
    );
  }
  for (const [index, item] of content.entries()) {
    const fault = inlineItemFault(item);
    if (fault !== undefined) {
      throw new Error(
        `message ${row.id} holds an inline item at content[${index}] that is no ${OPENCODE_VERSION} part (${fault}); this plug-in reads a text, a reasoning, or a tool with its state and time`,
      );
    }
  }

  return content as JsonObject[];
}

function assistantStep(row: MessageRow, parts: readonly PartRow[], dataDir: string): Step {
  const data = JSON.parse(row.data) as AssistantMessageData;
  const { time, agent, model, tokens, cost, finish, error } = data;
  const inline = inlineItems(row, data.content, parts.length);
  const { content, actions } = assistantParts(parts, inline, dataDir);
  const usage = metricsOf(tokens, cost);
  // A message with no parts has no content and no calls, not empty lists of them, so none is given back.
  const step: Step = {
    source: "agent",
    agent_name: agent,
    start_time: isoTime(time.created),
    model: { name: model.id, provider: model.providerID },
    ...(content.length === 0 ? {} : { content }),
    ...(actions.length === 0 ? {} : { actions }),
    ...(usage === undefined ? {} : { metrics: usage }),
    ...(time.completed === undefined ? {} : { end_time: isoTime(time.completed) }),
    ...(finish === undefined ? {} : { stop_reason: stopReasonOf(finish, actions.length > 0) }),
    ...(error === undefined ? {} : { error: stepError(error) }),
  };

  // The row's data whole, in its key order, and the part count: the writer tells a response still the row's (its
  // credential and native data stand) from one edited by its model, finish, error, usage, and parts.
  return {
    ...step,
    extensions: ext({
      ...rowIdentity(row),
      parts: content.length,
      ...(data as unknown as JsonObject),
    }),
  };
}

// A compaction row in whichever of its three states: the summary where the state holds one, the error where it
// failed, and the usage where the state carries one (a running row holds none).
function compactionStep(row: MessageRow): Step {
  const data = JSON.parse(row.data) as CompactionMessageData;
  const { time, reason } = data;
  const summary = data.status === "failed" ? undefined : data.summary;
  const error = data.status === "failed" ? data.error : undefined;
  const usage = data.status === "running" ? undefined : metricsOf(data.tokens, data.cost);
  const step: Step = {
    source: "system",
    start_time: isoTime(time.created),
    compaction: summary === undefined ? { trigger: reason } : { trigger: reason, summary },
    ...(usage === undefined ? {} : { metrics: usage }),
    ...(error === undefined ? {} : { error: stepError(error) }),
  };
  return { ...step, extensions: ext({ ...rowIdentity(row), ...(data as unknown as JsonObject) }) };
}

// The usage the session's message rows carry, summed as the session's columns count it (2.7.0 adds each settled
// message's tokens and cost), so the writer can move the columns by what a step's usage changed.
function messagesUsage(rows: readonly MessageRow[]): JsonObject {
  const total = {
    cost: 0,
    tokens_input: 0,
    tokens_output: 0,
    tokens_reasoning: 0,
    tokens_cache_read: 0,
    tokens_cache_write: 0,
  };
  for (const row of rows) {
    if (row.type !== "assistant" && row.type !== "compaction") continue;

    const data = JSON.parse(row.data) as { tokens?: MessageTokens; cost?: number };
    const tokens = data.tokens;
    total.cost += data.cost ?? 0;
    total.tokens_input += tokens?.input ?? 0;
    total.tokens_output += tokens?.output ?? 0;
    total.tokens_reasoning += tokens?.reasoning ?? 0;
    total.tokens_cache_read += tokens?.cache.read ?? 0;
    total.tokens_cache_write += tokens?.cache.write ?? 0;
  }

  return total;
}

// A turn row's record: the row's identity and data; a switch row and a notice row carry their type, since an idle
// row is the kind the list is named for. Every switch row is kept: 2.7.0 replays a switch of provider, model or
// agent as nothing and one within a model as an effort note, and a notice row as a system message of its text,
// as the derive replays them through the package's own builder (render.ts switchedBuilt).
function turnRowRecord(row: MessageRow): JsonObject {
  const data = JSON.parse(row.data) as JsonObject;
  if (!isKindedTurnRowType(row.type)) return { ...rowIdentity(row), ...data };

  return { ...rowIdentity(row), type: row.type, ...data };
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
      steps.push(userStep(row, blobs, store));
    } else if (row.type === "assistant") {
      steps.push(assistantStep(row, store.parts(row.id), store.dataDir));
    } else if (row.type === "compaction") {
      steps.push(compactionStep(row));
    } else if (row.type === "idle" || isKindedTurnRowType(row.type)) {
      const last = steps.pop();
      if (last === undefined) {
        leadingIdle.push(turnRowRecord(row));
      } else {
        steps.push(attachIdle(last, turnRowRecord(row)));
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
  const { id, parent_id, directory, title, version, model, time_created, ...rest } = row;
  const parsedModel = model === null ? undefined : (JSON.parse(model) as JsonObject);
  // The agent's model is the row's, else the newest assistant message's, as a resume takes it (runner/model.ts).
  const agentModel =
    parsedModel === undefined
      ? steps.findLast((step) => step.source === "agent" && step.model !== undefined)?.model
      : { name: String(parsedModel.id), provider: String(parsedModel.providerID) };
  const sequence = store.sequence(id);
  // The row's model whole (its variant included, 2.7.0), so the writer can tell an agent model still the row's;
  // its usage columns as read, since a fork's are no sum of its steps (2.7.0 starts them at zero).
  const record: JsonObject = {
    ...rest,
    ...(parsedModel === undefined ? {} : { model: parsedModel }),
    leading_idle: leadingIdle,
    [MESSAGES_USAGE]: messagesUsage(store.messages(row.id)),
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
        ...(agentModel === undefined ? {} : { model: agentModel }),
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

// A session's rows out of shape refuse at its conversion, the version its row says and the verified one named.
function convertedTrajectory(
  rows: StoreReader,
  row: SessionRow,
  rootId: string,
  blobs: Map<Sha256Urn, Uint8Array>,
): TrajectoryWithSteps {
  try {
    return trajectoryOf(rows, row, rootId, rows.project(row.project_id), blobs);
  } catch (error) {
    throw new Error(`${messageOf(error)}; ${verifiedAt(OPENCODE_VERSION, row.version)}`, {
      cause: error,
    });
  }
}

// The root session and every session under it, the root first, as one document off one open store.
function documentOf(
  rows: StoreReader,
  sessions: Arr.NonEmptyReadonlyArray<SessionRow>,
): SessionDocument {
  const [root] = sessions;
  const blobs = new Map<Sha256Urn, Uint8Array>();
  const trajectories = sessions.map((row) => convertedTrajectory(rows, row, root.id, blobs));
  const writtenBy = uniq(sessions.map((row) => row.version));
  const trajectory = {
    meta: { schema_version: ATIF_SCHEMA_VERSION, document_type: "trajectories" },
    // The row's title is the session's as it is the root trajectory's; the times and the rollup are the file's
    // to derive.
    sessions: [
      {
        type: "session",
        session_id: root.id,
        session: root.title === null ? {} : { title: root.title },
      },
    ],
    trajectories,
    extensions: [],
  } as const;

  return { trajectory, blobs: blobs as Blobs, writtenBy };
}

/** A session's instruction epoch as the store holds it: the sequence it started at, each source's value by blob hash at the start and now, and the blobs those hashes name, parsed. */
interface StoredInstructionEpoch {
  readonly start: number;
  readonly initial: Readonly<Record<string, string>>;
  readonly current: Readonly<Record<string, string>>;
  readonly blobs: Readonly<Record<string, unknown>>;
}

/**
 * The instruction epoch of the session `id` in the store under `home` (2.7.0 instruction-state.ts), the values the
 * system prompt's instruction sections render from and the next turn's observation compares to; nothing where
 * the home holds no store, or the store no epoch for the session (one the harness has not prompted yet, or a
 * written one, which starts its epoch at the next turn). The epoch is the store's, not the document's: the writer
 * gives none back, since its blobs name the home and temp directory the epoch was taken under.
 *
 * @throws {Error} the state names a blob the store lacks, which the harness refuses too (instruction-state.ts loadBlobs)
 */
export function instructionEpoch(home: string, id: string): StoredInstructionEpoch | undefined {
  const database = databasePath(home);
  if (!isPresent(database)) return undefined;

  using store = openStoreCopy(database);
  const rows = reader(store.db, dirname(database));
  const state = rows.instructionState(id);
  if (state === undefined) return undefined;

  const initial = JSON.parse(state.initial_values) as Record<string, string>;
  const current = JSON.parse(state.current_values) as Record<string, string>;
  const hashes = [...new Set([...Object.values(initial), ...Object.values(current)])];
  const blobs = new Map(
    rows.instructionBlobs(hashes).map((row) => [row.hash, JSON.parse(row.value)]),
  );
  const missing = hashes.find((hash) => !blobs.has(hash));
  if (missing !== undefined) {
    throw new Error(`the instruction epoch of ${id} names a blob the store lacks: ${missing}`);
  }

  return { start: state.epoch_start, initial, current, blobs: Object.fromEntries(blobs) };
}

/**
 * The session under `home` with `id` as one document, or nothing when the store does not hold it yet.
 *
 * @throws {Error} the store's tables are not the verified ones, or the session's rows cannot be read
 */
export async function readSession(home: string, id: string): Promise<SessionDocument | undefined> {
  const database = databasePath(home);
  if (!isPresent(database)) return undefined;

  using store = openStoreCopy(database);
  const rows = reader(store.db, dirname(database));
  const sessions = rows.tree(id);

  return Arr.isArrayNonEmpty(sessions) ? documentOf(rows, sessions) : undefined;
}
