// ATIF records into the OpenCode store: one session row per trajectory, one message row per step, one part row
// per content part. Each column comes from the step's own field, else from the identity record the reader kept,
// else from the profile's exemplar of that row kind, so a session read from the store writes back as it was and
// one from elsewhere gets rows shaped like the harness's own. A home with no store gets one from the profile's
// schema exemplar. The store has a home only for the fields the reader exposes; any other ATIF field would be
// dropped or rewritten on write, so unsupported.ts refuses every one by its path before anything is created.
//
// The one mechanism behind an unchanged row coming back byte for byte and a changed one carrying nothing stale:
// the reader keeps each row's and part's data under its record whole, in the store's key order (an attachment's
// bytes as their digest, in their place), and every row here is written over that stored object (overStored): the
// writer's value takes each stored key's place, a value equal to the stored one being the stored one itself, bytes
// and nested order included, so an unchanged row, part, state, time, model, or attachment is serialized as read at
// every depth and only what changed is rendered anew. A message is unchanged only when its parts are the ones its
// rows had, in their order. Each own key rides only while the value it is bound to is the one the record read: an
// attachment's description, mention, and source with its bytes, mime, and name; a text part's native data with
// its text (the walk names it beside an edited text); a call's native data, executed flag, and state metadata with the call (its id, tool, status, input,
// result, error, and times as read; an input that differs is a changed call); an assistant row's credential,
// native data, snapshot, and retry with the response as read (its model, finish, error, usage, and parts), its
// stream marks with its start, and the model's variant with the model; a compaction's credential and native data
// with its summary; a session's model variant with its model. A row's annotations the store binds to nothing (its
// metadata, agents, skills) ride on any edit. Identity (ids, times, ordinals) always comes from the record.

import { createHash, randomInt } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { Session } from "@opencode/schema/session";
import { omit } from "es-toolkit";
import type { Blobs } from "../../../atif/document/blobs.ts";
import { rootTrajectory } from "../../../atif/document/model.ts";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  Extensible,
  MediaPart,
  ModelMetadata,
  SessionRecord,
  Step,
  Timestamp,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { instantOf } from "../../../atif/document/util.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { SQLITE_SIDECARS } from "../../../shared/fs.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { type FieldKey, fieldPath, trajectoryKeys } from "../../contract/paths.ts";
import {
  admitByWalk,
  type Placement,
  type SessionDocument,
  type SessionFiles,
  type SessionTarget,
} from "../../contract/records.ts";
import { storeSession } from "../../contract/walk.ts";
import { spellingOf, stopReasonOf, withCalls } from "../harness/end-state.ts";
import {
  attachmentBytes,
  attachmentPlacements,
  compactionOutcome,
  HARNESS_NAME,
  INLINE_PART,
  isSwitchRowType,
  MESSAGE_ID_PREFIX,
  MESSAGES_USAGE,
  type MessageRow,
  type MessageTokens,
  type MessageType,
  modelSpelling,
  namedActions,
  type PartPlacement,
  type PartRow,
  type ProjectRow,
  partIdentityOf,
  partPlacements,
  recordedIdOf,
  recordedUsageOf,
  refusal,
  responseModel,
  SESSION_TITLE,
  SESSION_USAGE_COLUMNS,
  type SessionRow,
  stepKind,
  storedError,
  TABLE_COLUMNS,
  type Table,
  type ToolOutcome,
  tokensOf,
  toolOutcome,
  unfinishedAs,
  usageAsRead,
} from "../harness/records.ts";
import { type ProjectRoots, projectIdOf } from "./project.ts";
import { walk } from "./unsupported.ts";
import { checkSchema, databasePath, sessionModelOf } from "./util.ts";

const ID_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ID_RANDOM_LENGTH = 14;
const SESSION_ID_PREFIX = "ses_";
const SLUG_PREFIX = "verbatim-";
const SLUG_LENGTH = 6;
// The raw finish the harness records beside each of its finish words, where it differs.
const RAW_FINISH: ReadonlyMap<string, string> = new Map([
  ["stop", "end_turn"],
  ["tool-calls", "tool_use"],
  ["length", "max_tokens"],
]);
// The keys a record carries beside a row's data: a message row's identity, its part count, and its trailing idle
// rows; a part row's identity, or the index of an item the message row held inline.
const MESSAGE_KEYS = ["id", "seq", "time_created", "time_updated", "parts", "idle"] as const;
const PART_KEYS = ["ordinal", "time_created", "time_updated", INLINE_PART] as const;
// The keys the writer owns on each row kind, the rest being the row's own that ride along as read.
const TOOL_KEYS = ["type", "id", "name", "executed", "state", "time"];
const TEXT_KEYS = ["type", "text"];
const USER_KEYS = ["time", "text", "files"];
const FILE_KEYS = ["data", "uri", "mime", "name"];
const ASSISTANT_KEYS = [
  "time",
  "agent",
  "model",
  "content",
  "finish",
  "rawFinish",
  "cost",
  "tokens",
  "error",
];
const COMPACTION_KEYS = [
  "metadata",
  "time",
  "status",
  "reason",
  "model",
  "credentialID",
  "native",
  "summary",
  "error",
  "cost",
  "tokens",
];
// The own keys bound to the response as read on an assistant row, and to the summary on a completed compaction.
const ASSISTANT_BOUND = ["credentialID", "native", "snapshot", "retry"] as const;
const COMPACTION_BOUND = ["credentialID", "native"] as const;
// The session columns the store binds to nothing, which ride on any edit as the record read them
// (recordedColumn); the exemplar's values fill a document from elsewhere.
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

/** A message row's two time columns. */
interface RowTimes {
  readonly created: number;
  readonly updated: number;
}

// The rows one step adds to its session: its message row, the idle rows after it, and its part rows.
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

// Each character drawn by randomInt, which samples its range evenly; a byte taken modulo the alphabet would not.
function mintId(prefix: string, at: number): string {
  let tail = "";
  for (let index = 0; index < ID_RANDOM_LENGTH; index++) {
    tail += ID_ALPHABET[randomInt(ID_ALPHABET.length)];
  }

  return `${prefix}${at.toString(16).padStart(12, "0")}${tail}`;
}

// The bytes of an id's digest a session id is spelled from, so one trajectory id gives one session id on every
// write and the derive names the same session in its headers.
const ID_TIME_BYTES = 6;

// A session id's two parts from `seed`'s digest: the time as its first bytes, the tail as the next ones read into the
// alphabet (a byte's remainder is as even as an id needs).
function derivedParts(seed: string): { readonly time: number; readonly tail: string } {
  const digest = createHash("sha256").update(seed).digest();
  const time = digest.subarray(0, ID_TIME_BYTES).readUIntBE(0, ID_TIME_BYTES);
  let tail = "";
  for (let index = 0; index < ID_RANDOM_LENGTH; index++) {
    tail += ID_ALPHABET[(digest[ID_TIME_BYTES + index] ?? 0) % ID_ALPHABET.length];
  }

  return { time, tail };
}

/**
 * The session id the store holds a trajectory under: the trajectory's own id when it is in the store's grammar and
 * well formed (the id column gives a lone surrogate back replaced); else one spelled from the trajectory alone, its
 * start (the header's, else the first step's) as the time part and its id's digest as the tail, an untimed one
 * taking both parts from the digest, so the writer and `deriveRequest` name one session and no clock is read.
 */
export function sessionIdOf(entry: TrajectoryWithSteps): string {
  const id = entry.trajectory_id;
  if (id.startsWith(SESSION_ID_PREFIX) && id.isWellFormed()) return id;

  const parts = derivedParts(id);
  const start = entry.trajectory.start_time ?? entry.steps[0]?.start_time;
  const created = ms(start, parts.time);

  return `${SESSION_ID_PREFIX}${created.toString(16).padStart(12, "0")}${parts.tail}`;
}

/** A fresh session slug: the writer's prefix and six lowercase letters, each drawn evenly. */
export function mintSlug(): string {
  let tail = "";
  for (let index = 0; index < SLUG_LENGTH; index++) tail += ID_ALPHABET[randomInt(26) + 36];

  return `${SLUG_PREFIX}${tail}`;
}

// The instant the columns count, by the text's digits through the ATIF parser: Date.parse reads a fraction past three
// digits by rules of its own (V8 makes `.0010000000Z` ten milliseconds), and the walk admits only what the count
// gives back.
function ms(time: Timestamp | undefined, fallback: number): number {
  if (time === undefined) return fallback;

  return instantOf(time) ?? fallback;
}

function recordOf(owner: Extensible): JsonObject {
  const payload = verbatimExtension("step", owner);

  return payload?.record ?? {};
}

// The finish the step's stop reason spells as (harness/end-state.ts); none where the step names none.
function finishOf(step: Step): string | undefined {
  return step.stop_reason === undefined
    ? undefined
    : spellingOf(step.stop_reason, withCalls(step)).finish;
}

// Whether the finish a row recorded still reads as the step's stop reason on the response as it stands, so an
// unchanged row keeps its finish and what the store bound to the response (a finish of stop beside tool parts
// reads as `tools`, as tool-calls does).
function recordedFinishStands(step: Step, recorded: unknown): recorded is string {
  return (
    typeof recorded === "string" && stopReasonOf(recorded, withCalls(step)) === step.stop_reason
  );
}

function rawFinishOf(finish: string | undefined): string | undefined {
  return finish === undefined ? undefined : (RAW_FINISH.get(finish) ?? finish);
}

function rowFields(record: JsonObject): JsonObject {
  return omit(record, MESSAGE_KEYS);
}

function partFields(record: JsonObject): JsonObject {
  return omit(record, PART_KEYS);
}

// An object the store held, written over as read: the writer's value takes each stored key's place, and one equal
// to the stored value is the stored value itself (its bytes, its nested key order); a stored key the writer owns
// and no longer gives goes, a key new to the object appends in the writer's order, and every other stored key
// rides. With nothing stored, the writer's object stands alone.
function overStored(
  stored: JsonObject,
  fresh: Record<string, unknown>,
  owned: readonly string[],
): Record<string, unknown> {
  const kept = Object.entries(stored).flatMap(([key, value]) => {
    if (Object.hasOwn(fresh, key)) {
      return [[key, isDeepStrictEqual(value, fresh[key]) ? value : fresh[key]] as const];
    }

    return owned.includes(key) ? [] : [[key, value] as const];
  });
  const added = Object.entries(fresh).filter(([key]) => !Object.hasOwn(stored, key));

  return Object.fromEntries([...kept, ...added]);
}

// A row's data: unchanged (in every key the writer owns, unless the caller judged it), the stored object written
// over as read; changed, rendered in the writer's order, a value equal to the stored one being the stored one (a
// nested object as read), with the row's own keys after.
function rowData(
  stored: JsonObject,
  fresh: Record<string, unknown>,
  owned: readonly string[],
  unchanged = owned.every((key) => isDeepStrictEqual(stored[key], fresh[key])),
): Record<string, unknown> {
  if (unchanged) return overStored(stored, fresh, owned);

  const rendered = Object.entries(fresh).map(
    ([key, value]) => [key, isDeepStrictEqual(stored[key], value) ? stored[key] : value] as const,
  );
  const own = Object.entries(stored).filter(
    ([key]) => !owned.includes(key) && !Object.hasOwn(fresh, key),
  );

  return Object.fromEntries([...rendered, ...own]);
}

// A column the store binds to nothing, as the record read it, a null included where 2.7.0 declares the column
// nullable; the exemplar's value where the record has no such key, and null where neither has one.
function recordedColumn<T extends string | number | null>(
  kept: JsonObject,
  exemplar: JsonObject,
  column: string,
): T | null {
  if (Object.hasOwn(kept, column)) return kept[column] as T | null;

  return (exemplar[column] ?? null) as T | null;
}

/**
 * The profile's exemplar of a row kind, a copy.
 *
 * @throws {Error} the profile holds none of that kind
 */
export function exemplarOf(profile: Profile, kind: ExemplarKind): JsonObject {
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

// An attachment in the store's inline form, its bytes from the blobs. The record the reader kept for this very
// attachment (the same bytes, mime, and name) comes back as read, the bytes in their place and the source as the
// row had it, whatever its type (2.7.0 admits a uri source beside inline bytes); another attachment is rendered
// from the part with an inline source.
function attachment(
  part: MediaPart,
  blobs: Blobs,
  kept: JsonObject | undefined,
  where: string,
): Record<string, unknown> {
  const data = Buffer.from(attachmentBytes(part, blobs, where)).toString("base64");

  return overStored(kept ?? {}, { data, ...attachmentFields(part, kept) }, FILE_KEYS);
}

// The fields a file row names an attachment by: its mime, the source the reader kept, else inline, and its name.
function attachmentFields(part: MediaPart, kept: JsonObject | undefined): Record<string, unknown> {
  return {
    mime: part.source.media_type,
    source: isJsonObject(kept?.source) ? kept.source : { type: "inline" },
    ...(part.source.filename === undefined ? {} : { name: part.source.filename }),
  };
}

// The call's state: as its record read it, for the call the record read; else rendered from the ATIF alone,
// its status, input, text result, and error. A streaming state keeps the input text the record read (the walk
// refused an object beside it); a running state carries metadata (2.7.0), the record's or an empty one.
function toolState(call: Call): Record<string, unknown> {
  const { outcome, status, input, state, unchanged } = call;
  if (unchanged) return state;

  const output = outcome.kind === "unanswered" ? undefined : outcome.output;
  const fresh = {
    status,
    input,
    ...(output === undefined ? {} : { content: output }),
    ...(outcome.kind === "failed" ? { error: outcome.error } : {}),
  };

  return status === "running" ? { ...fresh, metadata: {} } : fresh;
}

// The call's times: the recorded creation while it precedes the action's start, the start and end from the
// action; a call with neither a start nor a recorded creation is created with its part row.
function toolTime(action: Action, recorded: unknown, fallback: number): Record<string, unknown> {
  const kept = (recorded ?? {}) as { created?: unknown };
  const ran = action.start_time === undefined ? undefined : ms(action.start_time, fallback);
  const recordedCreated = typeof kept.created === "number" ? kept.created : undefined;
  const created = Math.min(recordedCreated ?? ran ?? fallback, ran ?? Number.POSITIVE_INFINITY);
  const time: Record<string, unknown> = { created };
  if (ran !== undefined) time.ran = ran;
  if (action.end_time !== undefined) time.completed = ms(action.end_time, created);

  return time;
}

// A call's row data written over the record's while the call is the one the record read (its native replay
// data, its executed flag as the row had it, its state and times as read where they stand); an edited call is
// rendered from the ATIF alone, its executed flag the exemplar's as for a call from elsewhere (2.7.0 has the flag
// optional).
function toolData(
  action: Action,
  exemplar: JsonObject,
  fallback: number,
  where: string,
): Record<string, unknown> {
  const call = callOf(action, where);
  const { stored, unchanged } = call;
  const executed = executedFlag(unchanged ? stored : undefined, exemplar);
  const fresh = {
    type: "tool",
    id: action.action_id,
    name: action.name,
    ...(executed === undefined ? {} : { executed }),
    state: toolState(call),
    time: toolTime(action, stored.time, fallback),
  };

  return overStored(unchanged ? stored : {}, fresh, TOOL_KEYS);
}

/**
 * Whether a part is still the one its record read: a text by its text, a call by its state and input, a part of a
 * row kind the reader has no part for by its whole data. The derive replays a record's native data on such a part
 * alone, as the writer keeps it there alone.
 */
export function partAsRead(part: ContentPart, action: Action | undefined, where: string): boolean {
  if (action !== undefined) return callOf(action, where).unchanged;
  if (part.type === "text") return partFields(partIdentityOf(part)).text === part.text;

  return part.type === "data" && isDeepStrictEqual(partFields(partIdentityOf(part)), part.data);
}

// Whether the row's own content list describes the parts: the reader takes a message's parts from that list
// where the message has no part rows, so the list is reused only while each part is the item it was read from,
// in its place, with no item over; parts read from rows stand whatever the list says (the row then takes an
// empty one); a step mixing the two forms is a changed response, so every part takes a row.
function inlineAsRead(record: JsonObject, identities: readonly JsonObject[]): boolean {
  const inline = Array.isArray(record.content) ? record.content : [];
  const isInline = (identity: JsonObject): boolean => typeof identity[INLINE_PART] === "number";
  if (identities.length > 0 && !identities.some(isInline)) return true;
  if (!identities.every(isInline)) return false;

  return (
    inline.length === identities.length &&
    identities.every((identity, index) => isDeepStrictEqual(inline[index], partFields(identity)))
  );
}

// Whether parts are the items their row held inline (each placed by an inline index), so the row's own content
// list is theirs; parts from rows leave it empty, as 2.7.0 writes it beside rows.
function placedInline(identities: readonly JsonObject[]): boolean {
  return (
    identities.length > 0 &&
    identities.every((identity) => typeof identity[INLINE_PART] === "number")
  );
}

// Whether an agent step's parts (their placements given) are the ones its row had, in their order: as many as
// the record counted, each as read and at the ordinal its row had, and the row's inline list still describing
// them.
function partsAsRead(
  record: JsonObject,
  placements: readonly PartPlacement[],
  where: string,
): boolean {
  return (
    record.parts === placements.length &&
    inlineAsRead(
      record,
      placements.map((placed) => placed.identity),
    ) &&
    placements.every(
      ({ part, action, identity, slot }) =>
        (identity.ordinal ?? identity[INLINE_PART]) === slot && partAsRead(part, action, where),
    )
  );
}

// `where` is the action's path for a marker, the part's own otherwise; `fallback` the part row's creation time.
function partData(
  part: ContentPart,
  action: Action | undefined,
  profile: Profile,
  fallback: number,
  where: string,
): Record<string, unknown> {
  if (part.type === "text") {
    // The walk named the record's native data beside an edited text, so the record is written over as read.
    return overStored(
      partFields(partIdentityOf(part)),
      { type: "text", text: part.text },
      TEXT_KEYS,
    );
  }

  if (action !== undefined) {
    return toolData(action, exemplarOf(profile, "part.tool"), fallback, where);
  }

  if (part.type === "data") return { ...part.data };

  throw new Error(
    `${where}: a ${part.type} part has no row in an agent step; the walk refuses one before a row is built`,
  );
}

// A part row's times. A part is created before its call runs, so the recorded creation stands while it precedes
// the action's start and follows a start edited to before it; the recorded update stands while the call's end is
// the one the row recorded (the harness stamps the column apart from the completion mark, 2.7.0), and follows an
// edited end.
function partTimes(
  identity: JsonObject,
  action: Action | undefined,
  fallback: number,
): { created: number; updated: number } {
  const recordedCreated =
    typeof identity.time_created === "number" ? identity.time_created : undefined;
  const recordedUpdated =
    typeof identity.time_updated === "number" ? identity.time_updated : undefined;
  const marks = isJsonObject(identity.time) ? identity.time : {};
  const ran = action?.start_time === undefined ? undefined : ms(action.start_time, fallback);
  const created = Math.min(recordedCreated ?? ran ?? fallback, ran ?? Number.POSITIVE_INFINITY);
  const completed = action?.end_time === undefined ? undefined : ms(action.end_time, created);
  const edited = completed !== undefined && completed !== marks.completed;
  const updated = (edited ? completed : recordedUpdated) ?? completed ?? created;

  return { created, updated: Math.max(updated, created) };
}

// One row per content part in order, a call no part names after them (markedContent). A part the
// message row held inline stays there while the message is as read (`inline`), and takes a row of its own once
// the message changed, as the harness writes a new message.
function partRows(
  step: Step,
  message: MessageRow,
  profile: Profile,
  where: string,
  inline: boolean,
): PartRow[] {
  // The markers are held to their actions first (namedActions throws for one naming no action, which the walk refused).
  namedActions(step, where);
  const rows: PartRow[] = [];
  for (const { part, slot, action, call, identity: kept } of partPlacements(step)) {
    if (inline && typeof kept[INLINE_PART] === "number") continue;

    const path = action === undefined ? `${where}.content[${slot}]` : `${where}.actions[${call}]`;
    const times = partTimes(kept, action, message.time_created);
    const data = partData(part, action, profile, times.created, path);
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

// A step's row's time columns as read while the step names a start that is the instant its data read (2.7.0
// writes the creation column as the data's instant on insert and on both creation rewrites, and a fork copies
// it; projector.ts); an edited or absent start moves the creation and floors the update at it, as a part row's does.
function stepTimes(record: JsonObject, start: Timestamp | undefined, created: number): RowTimes {
  const marks = isJsonObject(record.time) ? record.time : {};
  const column = record.time_created;
  const updated = typeof record.time_updated === "number" ? record.time_updated : undefined;
  if (typeof column === "number" && start !== undefined && marks.created === created) {
    return { created: column, updated: updated ?? column };
  }

  return { created, updated: Math.max(updated ?? created, created) };
}

// An idle row's time columns as read; the record schema requires both of an idle entry.
function idleTimes(record: JsonObject): RowTimes {
  return { created: record.time_created as number, updated: record.time_updated as number };
}

// A message row: the id and the sequence from the record where it has them, the times as the caller settled them.
function messageRow(
  record: JsonObject,
  sessionId: string,
  type: MessageType,
  data: Record<string, unknown>,
  times: RowTimes,
  sequence: Sequence,
): MessageRow {
  return {
    id: recordedIdOf(record) ?? mintId(MESSAGE_ID_PREFIX, times.created),
    session_id: sessionId,
    type,
    seq: sequence.next(record.seq),
    time_created: times.created,
    time_updated: times.updated,
    data: JSON.stringify(data),
  };
}

// Whether the call's times are the ones its record read: its start the recorded `ran`, its end the recorded
// `completed`, each absent together or equal.
function timesAsRead(recorded: JsonObject, action: Action): boolean {
  const time = isJsonObject(recorded.time) ? recorded.time : {};
  const same = (given: Timestamp | undefined, kept: unknown): boolean =>
    given === undefined ? kept === undefined : typeof kept === "number" && ms(given, -1) === kept;

  return same(action.start_time, time.ran) && same(action.end_time, time.completed);
}
// The call's status from its outcome; an unanswered call keeps the unfinished state it was read in, the one the
// store has for it: streaming with the input text so far, or running.
function toolStatus(outcome: ToolOutcome, stored: JsonObject, where: string): string {
  if (outcome.kind === "failed") return "error";
  if (outcome.kind === "completed") return "completed";
  if (unfinishedAs(stored) !== undefined) return stored.status as string;

  throw refusal(
    where,
    "an unanswered call has no state the store holds; the walk refuses one before a row is built",
  );
}
// Whether the call is the one the record read: the same id, tool, status, input, result, error, and times, so the
// record's own keys (its metadata, its native data, its executed flag) still describe it; the retained input is
// the baseline the action's arguments are judged against, and a call whose input differs is rendered from the
// ATIF alone, its metadata gone, since that metadata described another input.
function unchangedCall(
  stored: JsonObject,
  recorded: JsonObject,
  action: Action,
  input: unknown,
  outcome: ToolOutcome,
  status: string,
): boolean {
  const content = Array.isArray(stored.content)
    ? stored.content.map((item) => {
        const { type, text } = (item ?? {}) as JsonObject;

        return { type, text };
      })
    : undefined;
  const error = isJsonObject(stored.error)
    ? { type: stored.error.type, message: stored.error.message }
    : undefined;
  const output = outcome.kind === "unanswered" ? undefined : outcome.output;

  return (
    recorded.id === action.action_id &&
    recorded.name === action.name &&
    stored.status === status &&
    isDeepStrictEqual(stored.input, input) &&
    isDeepStrictEqual(content, output) &&
    isDeepStrictEqual(error, outcome.kind === "failed" ? outcome.error : undefined) &&
    timesAsRead(recorded, action)
  );
}
// A call as its row sees it, see callOf.
interface Call {
  readonly stored: JsonObject;
  readonly state: JsonObject;
  readonly outcome: ToolOutcome;
  readonly status: string;
  readonly input: unknown;
  readonly unchanged: boolean;
}
// A call as its row sees it: the record's data, the state it read, the outcome and status the step gives it, the
// input the row writes, and whether it is still the call the record read.
function callOf(action: Action, where: string): Call {
  const stored = partFields(partIdentityOf(action));
  const state = isJsonObject(stored.state) ? stored.state : {};
  const outcome = toolOutcome(action, where);
  const status = toolStatus(outcome, state, where);
  const input = status === "streaming" ? state.input : (action.arguments ?? {});
  const unchanged =
    isJsonObject(stored.state) && unchangedCall(state, stored, action, input, outcome, status);

  return { stored, state, outcome, status, input, unchanged };
}
// The call's executed flag as the row carries it: the record's while the call is the one the record read, else
// the exemplar's as for a call from elsewhere (2.7.0 has the flag optional).
function executedFlag(stored: JsonObject | undefined, exemplar: JsonObject): boolean | undefined {
  const flag = stored === undefined ? (exemplar.executed ?? false) : stored.executed;

  return typeof flag === "boolean" ? flag : undefined;
}
/**
 * Whether a call's record can be judged against the call (callOf): a call with no result and no unfinished state
 * has no row to judge by; the walk refuses it before a row is built, and the derive sends it without a result.
 */
export function callJudged(action: Action, where: string): boolean {
  const state = partFields(partIdentityOf(action)).state;

  return (
    toolOutcome(action, where).kind !== "unanswered" ||
    (isJsonObject(state) && unfinishedAs(state) !== undefined)
  );
}
/** The executed flag the call's row carries (executedFlag), as the derive reads it; a call no record can be judged by takes the exemplar's. */
export function callExecuted(
  action: Action,
  exemplar: JsonObject,
  where: string,
): boolean | undefined {
  if (!callJudged(action, where)) return executedFlag(undefined, exemplar);

  const call = callOf(action, where);

  return executedFlag(call.unchanged ? call.stored : undefined, exemplar);
}
/**
 * The input a call's row writes, under the status it writes it with (callOf): the text a streaming state received
 * so far, else the action's arguments.
 *
 * @param where - the action's path in the document, named by the refusal
 */
export function callInput(action: Action, where: string): Pick<Call, "status" | "input"> {
  const { status, input } = callOf(action, where);

  return { status, input };
}

// A user row's data over the row's: the attachments in the step's order, each over the record it takes
// (attachmentPlacements), and the `files` list only where the step has some or the row had one (2.7.0 has it
// optional).
function userData(
  step: Step,
  record: JsonObject,
  blobs: Blobs,
  created: number,
  where: string,
): Record<string, unknown> {
  const keptFiles = Array.isArray(record.files) ? record.files : undefined;
  const made = attachmentPlacements(step).map(({ part, slot, kept }) => ({
    file: attachment(part, blobs, kept?.record, `${where}.content[${slot}]`),
    kept: kept?.record,
  }));
  const read = rowFields(record);
  const fresh = {
    time: { created },
    text: text(step),
    ...(made.length === 0 && keptFiles === undefined
      ? {}
      : { files: made.map((entry) => entry.file) }),
  };
  // The attachments as read hold their bytes as a digest, so the row is judged unchanged by their identity and
  // order rather than by the bytes the writer puts back; its time and text as the other rows are.
  const asRead =
    isDeepStrictEqual(read.time, fresh.time) &&
    read.text === fresh.text &&
    (keptFiles?.length ?? 0) === made.length &&
    made.every((entry, index) => entry.kept !== undefined && entry.kept === keptFiles?.[index]);

  return rowData(read, fresh, USER_KEYS, asRead);
}

// The message's model: the step's, else the session's, a variant only where the record kept one for this very
// model (responseModel, the one resolution the derive reads by).
function assistantModel(
  step: Step,
  record: JsonObject,
  session: SessionRow,
  where: string,
): JsonObject {
  return { ...responseModel(step, sessionModelOf(session.model), where, record.model) };
}

// The step's own times, with the stream marks ATIF has no field for (the first token, the end of the stream)
// taken from the record while the start is the one it recorded, since they are instants of that stream.
function assistantTime(step: Step, recorded: unknown, created: number): Record<string, unknown> {
  const marks = isJsonObject(recorded) ? recorded : {};
  const streamed = marks.created === created;

  return {
    created,
    ...(streamed && typeof marks.firstToken === "number" ? { firstToken: marks.firstToken } : {}),
    ...(streamed && typeof marks.streamed === "number" ? { streamed: marks.streamed } : {}),
    ...(step.end_time === undefined ? {} : { completed: ms(step.end_time, created) }),
  };
}

// The step's error as the rows carry it: the record's full form while its type and message are the step's, else
// the step's code as the type with its message; the walk refused an error lacking either.
function errorData(step: Step, recorded: unknown, where: string): JsonObject | undefined {
  if (step.error === undefined) return undefined;

  const error = storedError(step.error, `${where}.error`);
  const kept = isJsonObject(recorded) ? recorded : undefined;

  return kept?.type === error.type && kept.message === error.message ? kept : { ...error };
}

// A row's usage, cost then tokens: the record's own, each where the row carried one, while the step's metrics are
// what that usage reads as (usageAsRead: the carried counts, or none beside a usage of zeros or none), so a cost
// without tokens or a usage of zeros comes back as it was; else from the step's metrics, and none for a step with
// none (2.7.0 has both optional).
function usageData(step: Step, record: JsonObject): Record<string, unknown> {
  const read = recordedUsageOf(record);
  if (usageAsRead(step)) {
    return {
      ...(read.cost === undefined ? {} : { cost: read.cost }),
      ...(read.tokens === undefined ? {} : { tokens: read.tokens }),
    };
  }
  if (step.metrics === undefined) return {};

  return { cost: step.metrics.cost_usd ?? 0, tokens: tokensOf(step) };
}

// Whether the response an assistant row recorded is the step's: the model the row writes, the finish it writes
// (`finish`), the error, the usage, and the parts as read, so the keys the store binds to that response
// (ASSISTANT_BOUND) still describe it.
function responseAsRead(
  step: Step,
  stored: JsonObject,
  model: JsonObject,
  errored: JsonObject | undefined,
  partsSame: boolean,
  finish: string | undefined,
): boolean {
  const read = isJsonObject(stored.model) ? stored.model : {};

  return (
    partsSame &&
    read.id === model.id &&
    read.providerID === model.providerID &&
    stored.finish === finish &&
    errored === stored.error &&
    usageAsRead(step)
  );
}

// An assistant row's data, in the row's key order where it had one, and whether the row is still the response it
// read; the keys bound to the response as read go with a changed one. A step on the finish its row had keeps the
// raw finish as read (2.7.0 has both optional); an edited finish takes the raw word. The row's `content` stands
// while the parts are the items it held inline, and empties once they take rows, as 2.7.0 writes it.
function assistantData(
  step: Step,
  record: JsonObject,
  exemplar: JsonObject,
  session: SessionRow,
  created: number,
  where: string,
): { readonly data: Record<string, unknown>; readonly asRead: boolean } {
  const read = rowFields(record);
  const { time, content, finish: recorded, rawFinish, error } = read;
  // The row's own finish while it reads as the step's word, else the table's spelling of that word (the walk
  // refused any other).
  const finish = recordedFinishStands(step, recorded) ? recorded : finishOf(step);
  const raw = recorded === finish ? rawFinish : rawFinishOf(finish);
  const errored = errorData(step, error, where);
  const agent = step.agent_name ?? String(exemplar.agent ?? "");
  const model = assistantModel(step, record, session, where);
  const placements = partPlacements(step);
  const asRead =
    read.agent === agent &&
    responseAsRead(step, read, model, errored, partsAsRead(record, placements, where), finish);
  const fresh = {
    time: assistantTime(step, time, created),
    agent,
    model,
    content:
      asRead && placedInline(placements.map((placed) => placed.identity)) ? (content ?? []) : [],
    ...(finish === undefined ? {} : { finish }),
    ...(raw === undefined ? {} : { rawFinish: raw }),
    ...usageData(step, record),
    ...(errored === undefined ? {} : { error: errored }),
  };

  return {
    data: rowData(asRead ? read : omit(read, ASSISTANT_BOUND), fresh, ASSISTANT_KEYS, asRead),
    asRead,
  };
}

/**
 * The fields of a compaction row the derive keeps with the summary: all of them while the step's summary is the
 * row's, else the row less the credential and native data, which belong to the summary the row recorded (the
 * writer's own rule, shared with the derive).
 */
export function compactionRetained(step: Step, record: JsonObject): JsonObject {
  const read = rowFields(record);

  return step.compaction?.summary === read.summary ? read : omit(read, COMPACTION_BOUND);
}

/**
 * A step as the row the recent part of a checkpoint reads (recent-text.ts messageToText): a person's text, skills
 * and attachments as the row holds them, a response's parts as their rows hold them, a compaction its kind alone.
 * The identity a row's columns carry is not among what the recent part reads, so none is minted.
 */
export function recentRow(
  step: Step,
  record: JsonObject,
  profile: Profile,
  where: string,
): Record<string, unknown> {
  const kind = stepKind(step, where);
  if (kind === "user") {
    // The recent part names an attachment by its fields alone, so its bytes are never read.
    const files = attachmentPlacements(step).map(({ part, kept }) =>
      attachmentFields(part, kept?.record),
    );

    return {
      type: "user",
      text: text(step),
      ...(record.skills === undefined ? {} : { skills: record.skills }),
      ...(files.length === 0 ? {} : { files }),
    };
  }
  if (kind === "agent") {
    namedActions(step, where);
    const content = partPlacements(step).map(({ part, slot, action, call }) =>
      partData(
        part,
        action,
        profile,
        0,
        action === undefined ? `${where}.content[${slot}]` : `${where}.actions[${call}]`,
      ),
    );

    return { type: "assistant", content };
  }

  return { type: "compaction" };
}

// A compaction row in the state the step's outcome names (2.7.0), in the row's key order where it had one:
// running holds the summary so far and no usage, completed the summary with the model, credential, and native
// data its row kept and the usage, failed the error and the usage; the row's metadata comes back as read in every
// state, and a field of another state never does.
function compactionData(
  step: Step,
  record: JsonObject,
  created: number,
  where: string,
): Record<string, unknown> {
  const read = rowFields(record);
  const { model, error, metadata } = read;
  const outcome = compactionOutcome(step, where);
  const errored = errorData(step, error, where);
  const summary = step.compaction?.summary;
  const reason = step.compaction?.trigger ?? "auto";
  const stored = compactionRetained(step, record);
  const completedOnly = Object.fromEntries(
    Object.entries({ model, credentialID: stored.credentialID, native: stored.native }).filter(
      ([, value]) => value !== undefined,
    ),
  );
  const fresh = {
    ...(metadata === undefined ? {} : { metadata }),
    time: { created },
    status: outcome,
    // A store reason, the harness's own where the step names none: the walk refused any other word.
    reason,
    ...(outcome === "completed" ? completedOnly : {}),
    ...(summary === undefined ? {} : { summary }),
    ...(errored === undefined ? {} : { error: errored }),
    ...(outcome === "running" ? {} : usageData(step, record)),
  };

  return rowData(stored, fresh, COMPACTION_KEYS);
}

function idleRows(
  records: readonly unknown[],
  sessionId: string,
  sequence: Sequence,
): MessageRow[] {
  const rows: MessageRow[] = [];
  for (const entry of records) {
    // A switch row names its kind on the record; an idle row is the list's own kind.
    const { type, ...record } = (entry ?? {}) as JsonObject;
    const kind = isSwitchRowType(type) ? type : "idle";
    rows.push(messageRow(record, sessionId, kind, rowFields(record), idleTimes(record), sequence));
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
  const times = stepTimes(record, step.start_time, created);
  if (kind === "user") {
    messages.push(
      messageRow(
        record,
        session.id,
        "user",
        userData(step, record, blobs, created, where),
        times,
        sequence,
      ),
    );
  } else if (kind === "agent") {
    const exemplar = exemplarOf(profile, "message.assistant");
    const built = assistantData(step, record, exemplar, session, created, where);
    const message = messageRow(record, session.id, "assistant", built.data, times, sequence);
    messages.push(message);
    parts.push(...partRows(step, message, profile, where, built.asRead));
  } else {
    messages.push(
      messageRow(
        record,
        session.id,
        "compaction",
        compactionData(step, record, created, where),
        times,
        sequence,
      ),
    );
  }

  messages.push(...idleRows(Array.isArray(record.idle) ? record.idle : [], session.id, sequence));

  return { session, messages, parts };
}

type SessionUsage = Pick<SessionRow, (typeof SESSION_USAGE_COLUMNS)[number]>;

// A message's usage in the session row's columns, from its tokens and cost as the row has them.
function usageColumns(counted: MessageTokens, cost: number): SessionUsage {
  return {
    cost,
    tokens_input: counted.input,
    tokens_output: counted.output,
    tokens_reasoning: counted.reasoning,
    tokens_cache_read: counted.cache.read,
    tokens_cache_write: counted.cache.write,
  };
}

function addUsage(total: SessionUsage, added: SessionUsage): SessionUsage {
  return Object.fromEntries(
    SESSION_USAGE_COLUMNS.map((column) => [column, total[column] + added[column]]),
  ) as unknown as SessionUsage;
}

// The steps' usage as the harness adds it up: every model call's tokens, the compaction calls' included, from the
// steps' metrics.
function sumUsage(steps: readonly Step[]): SessionUsage {
  const none: MessageTokens = { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } };

  return steps.reduce(
    (total, step) =>
      step.source === "user"
        ? total
        : addUsage(total, usageColumns(tokensOf(step), step.metrics?.cost_usd ?? 0)),
    usageColumns(none, 0),
  );
}

// A usage the record keeps as the six columns, where it keeps one whole.
function recordedUsage(value: unknown): SessionUsage | undefined {
  if (!isJsonObject(value)) return undefined;
  if (!SESSION_USAGE_COLUMNS.every((column) => typeof value[column] === "number")) return undefined;

  return value as unknown as SessionUsage;
}

// The session row's usage columns: the ones it had, moved by what the steps' usage changed since the rows were
// read (the messages' usage as read, a deleted step's included, against the steps' now; a forked session's
// columns start at zero while its copied messages carry theirs, 2.7.0, so the columns are no sum of the steps),
// never below zero, since the harness counts up alone; the steps' sum alone for a session from elsewhere.
function sessionUsage(steps: readonly Step[], record: JsonObject): SessionUsage {
  const now = sumUsage(steps);
  // A session record carries its columns and its messages' usage together (the record schema); one from
  // elsewhere neither.
  const columns = recordedUsage(record);
  const read = recordedUsage(record[MESSAGES_USAGE]);
  if (columns === undefined || read === undefined) return now;

  return Object.fromEntries(
    SESSION_USAGE_COLUMNS.map((column) => [
      column,
      Math.max(0, columns[column] + (now[column] - read[column])),
    ]),
  ) as unknown as SessionUsage;
}

// The session's model as the row spells it: the record's whole, as read (its variant included, 2.7.0), while the
// agent's model is the one it read, else the agent's alone.
function sessionModel(
  model: ModelMetadata,
  record: JsonObject,
  base: readonly FieldKey[],
): Record<string, unknown> {
  const spelled = modelSpelling(model.name, model.provider, fieldPath(...base, "agent"));
  const kept = isJsonObject(record.model) ? record.model : undefined;
  if (kept !== undefined && kept.id === spelled.id && kept.providerID === spelled.providerID) {
    return kept;
  }

  return spelled;
}

function sessionRow(
  entry: TrajectoryWithSteps,
  ids: ReadonlyMap<string, string>,
  project: ProjectRow,
  profile: Profile,
  target: SessionTarget,
  base: readonly FieldKey[],
): SessionRow {
  const exemplar = exemplarOf(profile, "session");
  const retained = verbatimExtension("trajectory", entry.trajectory);
  const record = (retained?.record ?? {}) as JsonObject;
  // The row's own version rides on the trajectory's mark, so a round trip writes it back; a fresh write stamps the
  // profile's.
  const version =
    typeof retained?.harness?.version === "string"
      ? retained.harness.version
      : profile.harness.version;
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
    SESSION_PASSTHROUGH.map((key) => [key, recordedColumn(record, exemplar, key)]),
  );
  const parent = trajectory.parent_trajectory_id;

  // The update stands as recorded while the start is before it; a start edited past it moves it, as a message
  // row's and a part row's do.
  return {
    ...(passthrough as unknown as Pick<SessionRow, (typeof SESSION_PASSTHROUGH)[number]>),
    id: ids.get(entry.trajectory_id) ?? entry.trajectory_id,
    project_id: project.id,
    slug: String(record.slug ?? exemplar.slug ?? mintSlug()),
    parent_id: parent === undefined ? null : (ids.get(parent) ?? parent),
    directory: target.workspace,
    title: trajectory.title ?? SESSION_TITLE,
    version,
    model: model === undefined ? null : JSON.stringify(sessionModel(model, record, base)),
    time_created: created,
    time_updated: Math.max(updated, created),
    ...sessionUsage(entry.steps, record),
  };
}

// The root's row is the session's: the session record's title fills its column first, the row's own where the
// record has none (the walk refuses a root title beside another on the record).
function titled(row: SessionRow, record: SessionRecord | undefined): SessionRow {
  const title = record?.session.title;

  return title === undefined ? row : { ...row, title };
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

// The id the root's recorded project keeps for the workspace: its own, where the workspace is the directory it
// recorded.
function recordedProjectId(kept: JsonObject, workspace: string): string | undefined {
  return kept.worktree === workspace && typeof kept.id === "string" ? kept.id : undefined;
}

/**
 * The project id the writer gives the root's session in a store holding no project yet: the recorded one where
 * the workspace is the directory it recorded, else the one the harness resolves at the roots (`projectIdOf`); what
 * `deriveRequest` names in the project header, since a request's own write is into a fresh store.
 */
export function writtenProjectId(root: TrajectoryWithSteps, roots: ProjectRoots): string {
  const record = (verbatimExtension("trajectory", root.trajectory)?.record ?? {}) as JsonObject;
  const kept = (record.project ?? {}) as JsonObject;

  return recordedProjectId(kept, roots.workspace) ?? projectIdOf(roots);
}

// The project row for the workspace: the one already there, else the root's recorded project over the exemplar,
// under the id it was read with where the workspace is the directory it recorded (the row as read, byte for
// byte), and under the id the harness resolves at the placement's roots where it names another directory (git at
// the tree, the claimed workspace in a digest, the OS home for git's environment).
function projectRow(
  db: DatabaseSync,
  profile: Profile,
  target: Placement,
  kept: JsonObject,
): ProjectRow {
  const { workspace } = target;
  const existing = db.prepare("SELECT * FROM project WHERE worktree = ?").get(workspace) as
    | ProjectRow
    | undefined;
  if (existing !== undefined) return existing;

  const exemplar = exemplarOf(profile, "project");
  const now = Date.now();
  // The recorded id stands only while no row of the destination holds it for another directory (one for this
  // directory was found above), since the store keys a project by its id.
  const recorded = recordedProjectId(kept, workspace);
  const taken =
    recorded !== undefined &&
    db.prepare("SELECT id FROM project WHERE id = ?").get(recorded) !== undefined;
  const id =
    recorded !== undefined && !taken
      ? recorded
      : projectIdOf({ workspace, tree: target.tree, osHome: target.osHome });
  // The id the writer would give the workspace held by a row for another directory is the destination's state,
  // named before the store's own constraint would.
  const held = db.prepare("SELECT worktree FROM project WHERE id = ?").get(id) as
    | { worktree: string }
    | undefined;
  if (held !== undefined) {
    throw new Error(
      `${HARNESS_NAME} refuses the project for ${workspace}: project id ${id} is already in the store under worktree ${held.worktree}`,
    );
  }
  const row: ProjectRow = {
    id,
    worktree: workspace,
    vcs: recordedColumn(kept, exemplar, "vcs"),
    name: recordedColumn(kept, exemplar, "name"),
    icon_url: recordedColumn(kept, exemplar, "icon_url"),
    icon_url_override: recordedColumn(kept, exemplar, "icon_url_override"),
    icon_color: recordedColumn(kept, exemplar, "icon_color"),
    time_created: recordedColumn<number>(kept, exemplar, "time_created") ?? now,
    time_updated: recordedColumn<number>(kept, exemplar, "time_updated") ?? now,
    time_initialized: recordedColumn(kept, exemplar, "time_initialized"),
    time_active: recordedColumn<number>(kept, exemplar, "time_active") ?? now,
    time_archived: recordedColumn(kept, exemplar, "time_archived"),
    sandboxes: String(kept.sandboxes ?? exemplar.sandboxes ?? "[]"),
    commands: recordedColumn(kept, exemplar, "commands"),
  };
  insert(db, "project", row as unknown as Record<string, unknown>);

  return row;
}

// The directories the database's path still lacks, deepest first: what opening a fresh store creates.
function missingDirectories(database: string): string[] {
  const missing: string[] = [];
  for (let dir = dirname(database); !existsSync(dir); dir = dirname(dir)) missing.push(dir);

  return missing;
}

// The file, its sidecars, and the directories this write made for it go; what stood before the write stays.
function removeStore(database: string, created: readonly string[]): void {
  for (const suffix of ["", ...SQLITE_SIDECARS]) rmSync(database + suffix, { force: true });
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

// Each trajectory's session id, by `sessionIdOf`.
function sessionIds(document: AtifTrajectory): Map<string, string> {
  return new Map(document.trajectories.map((entry) => [entry.trajectory_id, sessionIdOf(entry)]));
}

function writeSession(
  db: DatabaseSync,
  entry: TrajectoryWithSteps,
  session: SessionRow,
  profile: Profile,
  blobs: Blobs,
  base: readonly FieldKey[],
): void {
  const sequence = new Sequence();
  const record = (verbatimExtension("trajectory", entry.trajectory)?.record ?? {}) as JsonObject;
  const leading = idleRows(
    Array.isArray(record.leading_idle) ? record.leading_idle : [],
    session.id,
    sequence,
  );
  const rows = entry.steps.map((step, index) =>
    stepRows(step, session, profile, sequence, blobs, fieldPath(...base, "steps", index)),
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
 * Admit the document for `write`, nothing created: the store's refusal, whole, the walk naming the document no
 * drop makes writable on the way.
 *
 * @throws {UnsupportedFieldsError} every field the store has no home for, by its path
 * @throws {UnwritableDocumentError} a document no drop makes writable (no trajectory, an unspelled root id)
 */
export function admit(document: SessionDocument, _profile: Profile, target: SessionTarget): void {
  admitByWalk(HARNESS_NAME, walk, document, target);
}

/**
 * Write a document's trajectories into the store under `target.home`, each claiming `target.workspace`.
 *
 * @returns the root session's id and the database file
 * @throws as `admit`, before anything is created
 * @throws {Error} after the open: a session id already in the store, or a missing exemplar; a store this write created is removed
 */
export async function write(
  document: SessionDocument,
  profile: Profile,
  target: Placement,
): Promise<SessionFiles> {
  admit(document, profile, target);

  const { trajectory, blobs } = document;
  const root = rootTrajectory(trajectory);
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
      const project = projectRow(db, profile, target, keptProject);
      for (const [index, entry] of trajectory.trajectories.entries()) {
        const base = trajectoryKeys(trajectory, index);
        const row = sessionRow(entry, ids, project, profile, target, base);
        const session = titled(row, entry === root ? storeSession(trajectory) : undefined);
        // A session already in the store is the destination's state, not a document no drop makes writable,
        // so it is a plain error, raised after the store is opened.
        if (exists.get(session.id) !== undefined) {
          throw new Error(
            `${HARNESS_NAME} refuses ${fieldPath(...base, "trajectory_id")}: session ${session.id} is already in ${database}`,
          );
        }

        writeSession(db, entry, session, profile, blobs, base);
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

/** A fresh session id as the harness mints one (`Session.ID.create`): a 12-hex prefix combining the descending timestamp and a counter, then 14 random characters; the harness's listing sorts by time_updated with the id as the tie-break. */
export function mint(): string {
  return Session.ID.create();
}
