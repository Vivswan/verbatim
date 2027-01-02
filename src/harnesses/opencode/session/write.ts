// ATIF records into the OpenCode store: one session row per trajectory, one message row per step, one part row
// per content part. Each column comes from the step's own field, else from the identity record the reader kept,
// else from the profile's exemplar of that row kind, so a session read from the store writes back as it was and
// one from elsewhere gets rows shaped like the harness's own. A home with no store gets one from the profile's
// schema exemplar. The store has a home only for the fields the reader exposes; any other ATIF field would be
// dropped or rewritten on write, so walk.ts refuses every one by its path before anything is created.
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

import { existsSync, readdirSync, rmdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { update } from "@opencode/core/session/message-updater";
import { Slug } from "@opencode/core/util/slug";
import { Identifier } from "@opencode/schema/identifier";
import { Session } from "@opencode/schema/session";
import { setIn } from "@thi.ng/paths";
import { Effect } from "effect";
import { omit } from "es-toolkit";
import { outputFileSync } from "fs-extra/esm";
import { type RootProvider, rootModelProvider } from "../../../atif/document/model.ts";
import type {
  Action,
  AtifTrajectory,
  ContentPart,
  MediaPart,
  SessionRecord,
  Step,
  Timestamp,
  TrajectoryWithSteps,
} from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { instantOf } from "../../../atif/document/util.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { isPresent, madeDirectory, SQLITE_SIDECARS } from "../../../shared/fs.ts";
import { fieldPath, isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { osTempDir } from "../../../shared/temp.ts";
import {
  type ProfilesUnder,
  type RequestModel,
  type ResolvedSession,
  recordedRoot,
  refusedProvider,
} from "../../contract/harness/harness.ts";
import type {
  Placement,
  SessionDocument,
  SessionFiles,
  SessionTarget,
} from "../../contract/records/records.ts";
import { pathUnder, rootIndex, trajectoryKeys } from "../../contract/walk/paths.ts";
import {
  admit as admitWalk,
  RECORD_KEYS,
  refusalOf,
  storeSession,
  type UnsupportedFieldsError,
} from "../../contract/walk/walk.ts";
import {
  GitUnmodelled,
  type ProjectRoot,
  projectConfigurationsOf,
  resolvedProject,
} from "../discovery/discovery.ts";
import { stopReasonOf, withCalls } from "../harness/end-state.ts";
import {
  type Configuration,
  configurationOf,
  launchable,
  refuseProjectOverrides,
  resolveProvider,
  withProvider,
} from "../harness/provider.ts";
import {
  ABORTED_TYPE,
  HARNESS_NAME,
  INLINE_PART,
  interruptedError,
  isKindedTurnRowType,
  MESSAGE_ID_PREFIX,
  MESSAGES_USAGE,
  type MessageModel,
  type MessageRow,
  type MessageTokens,
  type MessageType,
  notReferenceRequested,
  OPENCODE_VERSION,
  type PartRow,
  type ProjectRow,
  recordedIdOf,
  recordedUsageOf,
  requestSpelling,
  SESSION_TITLE,
  SESSION_USAGE_COLUMNS,
  type SessionRow,
  type SpelledModel,
  spelledProvider,
  TABLE_COLUMNS,
  type Table,
  type ToolError,
  tokensOf,
  unfinishedAs,
  usageAsRead,
} from "../harness/records.ts";
import { runEnvironmentOf } from "../launch/launch.ts";
import { hostProjectId } from "../launch/project.ts";
import { isMessageModel } from "../store/record-schema.ts";
import { admission, reachable, unsupportedFields } from "../walk/walk.ts";
import type {
  AdmittedAgentStep,
  AdmittedAttachment,
  AdmittedCompactionStep,
  AdmittedDocument,
  AdmittedMarker,
  AdmittedPart,
  AdmittedSession,
  AdmittedStep,
  AdmittedUserStep,
  CallOutcome,
} from "./admitted.ts";
import {
  carriedOutput,
  cutStateOf,
  outputFile,
  type SavedOutput,
  type StoreSite,
  storedOutput,
  wholeDigest,
} from "./output.ts";
import { projectIdOf } from "./project.ts";
import { checkSchema, databasePath, derivedParts, spelledId } from "./util.ts";

const SESSION_ID_PREFIX = "ses_";
// The root's agent model record as the walk and rootModelProvider spell it, bare for the root.
const ROOT_AGENT_MODEL = fieldPath("agent", "model");
// The raw finish the harness records beside each of its finish words, where it differs.
const RAW_FINISH: ReadonlyMap<string, string> = new Map([
  ["stop", "end_turn"],
  ["tool-calls", "tool_use"],
  ["length", "max_tokens"],
]);
// The keys a record carries beside a row's data: a message row's identity, its part count, and its trailing idle
// rows; a part row's identity, or the index of an item the message row held inline.
const MESSAGE_KEYS = ["id", "seq", "time_created", "time_updated", "parts", "idle"] as const;
// `restored` is the reader's digest of a whole output it took back from a cut row's file (output.ts wholeOutput).
const PART_KEYS = ["ordinal", "time_created", "time_updated", INLINE_PART, "restored"] as const;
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
// The abort the settlement gives an incomplete response on resume (runner/llm.ts settleAssistant).
const STEP_INTERRUPTED = "Step interrupted";
// The message id the settlement's events name, the one row its adapter holds.
const SETTLED_ROW = "settled";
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
type ExemplarKind =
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

// The rows one step adds to its session: its message row, the idle rows after it, and its part rows, with the
// whole outputs its cut results keep beside the store.
interface Rows {
  readonly session: SessionRow;
  readonly messages: MessageRow[];
  readonly parts: PartRow[];
  readonly saved: SavedOutput[];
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

  return spelledId(SESSION_ID_PREFIX, ms(start, parts.time), parts.tail);
}

// The instant the columns count, by the text's digits through the ATIF parser: Date.parse reads a fraction past three
// digits by rules of its own (V8 makes `.0010000000Z` ten milliseconds), and the walk admits only what the count
// gives back.
function ms(time: Timestamp | undefined, fallback: number): number {
  if (time === undefined) return fallback;

  return instantOf(time) ?? fallback;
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

// An attachment in the store's inline form, its bytes as the walk admitted them. The record the reader kept for
// this very attachment (the same bytes, mime, and name) comes back as read, the bytes in their place and the
// source as the row had it, whatever its type (2.7.0 admits a uri source beside inline bytes); another attachment
// is rendered from the part with an inline source.
function attachment(file: AdmittedAttachment): Record<string, unknown> {
  const kept = file.kept?.record;
  const data = Buffer.from(file.bytes).toString("base64");

  return overStored(kept ?? {}, { data, ...attachmentFields(file.part, kept) }, FILE_KEYS);
}

// The fields a file row names an attachment by: its mime, the source the reader kept, else inline, and its name.
function attachmentFields(part: MediaPart, kept: JsonObject | undefined): Record<string, unknown> {
  return {
    mime: part.source.media_type,
    source: isJsonObject(kept?.source) ? kept.source : { type: "inline" },
    ...(part.source.filename === undefined ? {} : { name: part.source.filename }),
  };
}

/** A row's data and the whole output the writer lays beside the store for it, where the row holds a cut result. */
interface Built {
  readonly data: Record<string, unknown>;
  readonly saved?: SavedOutput;
}

/** A call's state with the whole output to lay beside it, where the state holds a cut result. */
interface BuiltState {
  readonly state: Record<string, unknown>;
  readonly saved?: SavedOutput;
}

// The call's state: as its record read it, for the call the record read; else rendered from the ATIF alone,
// its status, input, text result, and error. A streaming state keeps the input text the record read (the walk
// refused an object beside it); a running state carries metadata (2.7.0), the record's or an empty one; a
// completed result is stored as the harness stores one (storedOutput), cut past its limits with the whole text
// saved at `file`, the one the note names.
function toolState(call: Call, file: string): BuiltState {
  const { action, outcome, input, state, unchanged } = call;
  if (unchanged) return { state };

  if (outcome.kind === "completed") {
    const stored = storedOutput(outcome.output, file, action.name);
    const { status } = outcome;

    return {
      state: { status, input, content: stored.content, metadata: stored.metadata },
      saved: stored.saved,
    };
  }

  const output = outcome.kind === "failed" ? outcome.output : undefined;
  const fresh = {
    status: outcome.status,
    input,
    ...(output === undefined ? {} : { content: output }),
    ...(outcome.kind === "failed" ? { error: outcome.error } : {}),
  };

  return { state: outcome.status === "running" ? { ...fresh, metadata: {} } : fresh };
}

// The call's times: the recorded creation while it precedes the action's start, the start and end from the
// action; a call with neither a start nor a recorded creation is created with its part row.
function toolTime(
  action: Action,
  recorded: unknown,
  fallback: number,
): { readonly created: number; readonly ran?: number; readonly completed?: number } {
  const kept = (recorded ?? {}) as { created?: unknown };
  const ran = action.start_time === undefined ? undefined : ms(action.start_time, fallback);
  const recordedCreated = typeof kept.created === "number" ? kept.created : undefined;
  const created = Math.min(recordedCreated ?? ran ?? fallback, ran ?? Number.POSITIVE_INFINITY);

  return {
    created,
    ...(ran === undefined ? {} : { ran }),
    ...(action.end_time === undefined ? {} : { completed: ms(action.end_time, created) }),
  };
}

// A call's row data written over the record's while the call is the one the record read (its native replay
// data, its executed flag as the row had it, its state and times as read where they stand); an edited call is
// rendered from the ATIF alone, its executed flag the exemplar's as for a call from elsewhere (2.7.0 has the flag
// optional). The whole output of a cut result goes beside the store: a fresh one at the file the note names
// (outputFile), a restored one under the store's own tool-output folder by the recorded file's name.
function toolData(
  marker: AdmittedMarker,
  exemplar: JsonObject,
  fallback: number,
  site: StoreSite,
): Built {
  const { action } = marker.call;
  const call = callOf(marker);
  const { stored, unchanged } = call;
  const executed = executedFlag(unchanged ? stored : undefined, exemplar);
  const time = toolTime(action, stored.time, fallback);
  const file = outputFile(site, { id: action.action_id, name: action.name }, time);
  const built = toolState(call, file);
  const fresh = {
    type: "tool",
    id: action.action_id,
    name: action.name,
    ...(executed === undefined ? {} : { executed }),
    state: built.state,
    time,
  };
  const saved = built.saved ?? restoredOutput(call, site);

  return {
    data: overStored(unchanged ? stored : {}, fresh, TOOL_KEYS),
    ...(saved === undefined ? {} : { saved }),
  };
}

/**
 * Whether a part is still the one its record read: a text by its text, a call by its state and input, a
 * reasoning row by its whole data. The derive replays a record's native data on such a part alone, as the writer
 * keeps it there alone.
 */
function partAsRead(part: AdmittedPart): boolean {
  switch (part.kind) {
    case "call":
      return callOf(part).unchanged;
    case "text":
      return partFields(part.identity).text === part.part.text;
    case "reasoning":
      return isDeepStrictEqual(partFields(part.identity), part.part.data);
    default:
      return part satisfies never;
  }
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

// Whether an agent step's parts are the ones its row had, in their order: as many as the record counted, each as
// read and at the ordinal its row had, and the row's inline list still describing them.
function partsAsRead(record: JsonObject, parts: readonly AdmittedPart[]): boolean {
  return (
    record.parts === parts.length &&
    inlineAsRead(
      record,
      parts.map((part) => part.identity),
    ) &&
    parts.every(
      (part) =>
        (part.identity.ordinal ?? part.identity[INLINE_PART]) === part.slot && partAsRead(part),
    )
  );
}

// `fallback` is the part row's creation time.
function partData(part: AdmittedPart, profile: Profile, fallback: number, site: StoreSite): Built {
  switch (part.kind) {
    case "text":
      // The walk named the record's native data beside an edited text, so the record is written over as read.
      return {
        data: overStored(
          partFields(part.identity),
          { type: "text", text: part.part.text },
          TEXT_KEYS,
        ),
      };
    case "call":
      return toolData(part, exemplarOf(profile, "part.tool"), fallback, site);
    case "reasoning":
      return { data: { ...part.part.data } };
    default:
      return part satisfies never;
  }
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

/** The part rows of one response, and the whole outputs to lay beside the store for the cut results among them. */
interface PartsBuilt {
  readonly rows: PartRow[];
  readonly saved: SavedOutput[];
}

// One row per part in the rows' order (the walk's placements, a call no part names after the content). A part
// the message row held inline stays there while the message is as read (`inline`), and takes a row of its own
// once the message changed, as the harness writes a new message.
function partRows(
  step: AdmittedAgentStep,
  message: MessageRow,
  profile: Profile,
  inline: boolean,
  site: StoreSite,
): PartsBuilt {
  const rows: PartRow[] = [];
  const saved: SavedOutput[] = [];
  for (const part of step.parts) {
    const action = part.kind === "call" ? part.call.action : undefined;
    const times = partTimes(part.identity, action, message.time_created);
    const built = partData(part, profile, times.created, site);
    // An inline part's whole output is laid all the same: the row stays inline, the file goes beside the store.
    if (built.saved !== undefined) saved.push(built.saved);
    if (inline && typeof part.identity[INLINE_PART] === "number") continue;

    rows.push({
      message_id: message.id,
      session_id: message.session_id,
      ordinal: rows.length,
      type: String(built.data.type),
      call_id: action === undefined ? null : action.action_id,
      time_created: times.created,
      time_updated: times.updated,
      data: JSON.stringify(built.data),
    });
  }

  return { rows, saved };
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
// A minted id is the harness's own ascending one, given the row's creation time rather than the write's.
function messageRow(
  record: JsonObject,
  sessionId: string,
  type: MessageType,
  data: Record<string, unknown>,
  times: RowTimes,
  sequence: Sequence,
): MessageRow {
  return {
    id: recordedIdOf(record) ?? `${MESSAGE_ID_PREFIX}${Identifier.create(false, times.created)}`,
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
/** How a call's result stands to the one its record read: as read, the whole output the reader restored from the record's file (its digest under the record), or another. */
type ResultStanding = "asRead" | "restored" | "changed";

// The result as the record read it, each item by its type and text, none where the state holds none.
function storedContent(stored: JsonObject): Record<string, unknown>[] | undefined {
  if (!Array.isArray(stored.content)) return undefined;

  return stored.content.map((item) => {
    const { type, text } = (item ?? {}) as JsonObject;

    return { type, text };
  });
}

// Where the call's result stands to the record's. Where the reader restored the whole output from the record's
// file, its digest under the record is the one measure: the output equal to it is restored, anything else is
// another result, the row's own excerpt included, which the reader never gave back. Else the items as read are
// unchanged and anything else changed.
function resultStanding(
  stored: JsonObject,
  identity: JsonObject,
  outcome: CallOutcome,
): ResultStanding {
  const output = outcome.kind === "unanswered" ? undefined : outcome.output;
  if (typeof identity.restored === "string" && outcome.kind === "completed") {
    return identity.restored === wholeDigest(outcome.output) ? "restored" : "changed";
  }

  return isDeepStrictEqual(storedContent(stored), output) ? "asRead" : "changed";
}

// The whole output the reader restored from an unchanged cut row's file, to lay under the store's own tool-output
// folder; none for a row written fresh, or one whose text is the output itself.
function restoredOutput(call: Call, site: StoreSite): SavedOutput | undefined {
  const { state, identity, outcome, unchanged } = call;
  if (!unchanged || outcome.kind !== "completed") return undefined;
  if (resultStanding(state, identity, outcome) !== "restored") return undefined;

  return carriedOutput(outcome.output, cutStateOf(state), call.action.name, site.dataDir);
}

// Whether the call is the one the record read: the same id, tool, status, input, result, error, and times, so the
// record's own keys (its metadata, its native data, its executed flag) still describe it; the retained input is
// the baseline the action's arguments are judged against, and a call whose input differs is rendered from the
// ATIF alone, its metadata gone, since that metadata described another input.
function unchangedCall(
  stored: JsonObject,
  recorded: JsonObject,
  identity: JsonObject,
  action: Action,
  input: unknown,
  outcome: CallOutcome,
): boolean {
  const error = isJsonObject(stored.error)
    ? { type: stored.error.type, message: stored.error.message }
    : undefined;

  return (
    recorded.id === action.action_id &&
    recorded.name === action.name &&
    stored.status === outcome.status &&
    isDeepStrictEqual(stored.input, input) &&
    resultStanding(stored, identity, outcome) !== "changed" &&
    isDeepStrictEqual(error, outcome.kind === "failed" ? outcome.error : undefined) &&
    timesAsRead(recorded, action)
  );
}
// A call as its row sees it, see callOf.
interface Call {
  readonly action: Action;
  readonly identity: JsonObject;
  readonly stored: JsonObject;
  readonly state: JsonObject;
  readonly outcome: CallOutcome;
  readonly input: unknown;
  readonly unchanged: boolean;
}
// A call as its row sees it: the record's identity and data, the state it read, the outcome and status the walk
// admitted, the input the row writes (the text a streaming state received so far, else the action's arguments),
// and whether it is still the call the record read.
function callOf(marker: AdmittedMarker): Call {
  const { action, outcome } = marker.call;
  const { identity } = marker;
  const stored = partFields(identity);
  const state = isJsonObject(stored.state) ? stored.state : {};
  const input = outcome.status === "streaming" ? state.input : (action.arguments ?? {});
  const unchanged =
    isJsonObject(stored.state) && unchangedCall(state, stored, identity, action, input, outcome);

  return { action, identity, stored, state, outcome, input, unchanged };
}
// The call's executed flag as the row carries it: the record's while the call is the one the record read, else
// the exemplar's as for a call from elsewhere (2.7.0 has the flag optional).
function executedFlag(stored: JsonObject | undefined, exemplar: JsonObject): boolean | undefined {
  const flag = stored === undefined ? (exemplar.executed ?? false) : stored.executed;

  return typeof flag === "boolean" ? flag : undefined;
}
// A user row's data over the row's: the attachments in the step's order, each over the record it takes (the walk's
// placements), and the `files` list only where the step has some or the row had one (2.7.0 has it optional).
function userData(step: AdmittedUserStep, created: number): Record<string, unknown> {
  const { record } = step;
  const keptFiles = Array.isArray(record.files) ? record.files : undefined;
  const made = step.attachments.map((file) => ({
    file: attachment(file),
    kept: file.kept?.record,
  }));
  const read = rowFields(record);
  const fresh = {
    time: { created },
    text: text(step.step),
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
// the step's code as the type with its message, as the walk admitted it.
function errorData(error: ToolError | undefined, recorded: unknown): JsonObject | undefined {
  if (error === undefined) return undefined;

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
    read.variant === model.variant &&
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
  step: AdmittedAgentStep,
  exemplar: JsonObject,
  created: number,
): { readonly data: Record<string, unknown>; readonly asRead: boolean } {
  const { step: given, record, parts } = step;
  const read = rowFields(record);
  const { time, content, finish: recorded, rawFinish, error } = read;
  // The row's own finish while it reads as the step's word, else the table's spelling the walk admitted.
  const finish = recordedFinishStands(given, recorded) ? recorded : step.spelledFinish;
  const raw = recorded === finish ? rawFinish : rawFinishOf(finish);
  const errored = errorData(step.error, error);
  const agent = given.agent_name ?? String(exemplar.agent ?? "");
  const model: JsonObject = { ...step.model };
  const asRead =
    read.agent === agent &&
    responseAsRead(given, read, model, errored, partsAsRead(record, parts), finish);
  const fresh = {
    time: assistantTime(given, time, created),
    agent,
    model,
    content: asRead && placedInline(parts.map((part) => part.identity)) ? (content ?? []) : [],
    ...(finish === undefined ? {} : { finish }),
    ...(raw === undefined ? {} : { rawFinish: raw }),
    ...usageData(given, record),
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
 * A person's step as its row's data, what the package's builders read (to-llm-message.ts userContent, recent-text.ts
 * messageToText): its text, its skills and its attachments as the row holds them, the bytes inline. A row's times
 * are not among what the builders read, so a step without a start takes the epoch.
 */
export function userRow(step: AdmittedUserStep): Record<string, unknown> {
  return { type: "user", ...userData(step, ms(step.step.start_time, 0)) };
}

/**
 * A response's step as its row's data with its parts as their rows hold them, in their order (history.ts withParts),
 * what the package's builders read (to-llm-message.ts assistant); `site` is where the store keeps a cut result's
 * whole output, which a row's note names.
 */
export function assistantRow(
  step: AdmittedAgentStep,
  profile: Profile,
  site: StoreSite,
): Record<string, unknown> {
  const created = ms(step.step.start_time, 0);
  const { data } = assistantData(step, exemplarOf(profile, "message.assistant"), created);

  return {
    type: "assistant",
    ...data,
    content: step.parts.map((part) => partData(part, profile, created, site).data),
  };
}

// The runner's failure of an unfinished call on resume (runner/llm.ts settleStaleToolCalls): the abort naming the
// tool, a running state's metadata read and kept where it holds any; nothing for a call that finished. The updater
// reads the row by the message id, which names the one row the adapter holds.
function toolFailure(part: JsonObject): JsonObject | undefined {
  const state = isJsonObject(part.state) ? part.state : {};
  const unfinished = part.type === "tool" ? unfinishedAs(state) : undefined;
  if (unfinished === undefined) return undefined;

  const metadata = unfinished === "running" ? state.metadata : undefined;
  const kept = isJsonObject(metadata) && Object.keys(metadata).length > 0;

  return {
    type: "session.tool.failed",
    data: {
      assistantMessageID: SETTLED_ROW,
      id: String(part.id),
      error: interruptedError(String(part.name), metadata),
      ...(kept ? { metadata } : {}),
      executed: part.executed === true,
    },
  };
}

// The runner's failure of the step on resume (runner/llm.ts settleAssistant): the abort in place of whatever the
// row held.
function stepFailure(): JsonObject {
  return {
    type: "session.step.failed",
    data: {
      assistantMessageID: SETTLED_ROW,
      error: { type: ABORTED_TYPE, message: STEP_INTERRUPTED },
    },
  };
}

/**
 * A response's row as the resume settlement leaves it (runner/llm.ts drain): a tool failure per unfinished call, then
 * the step's failure, reduced by the package's updater (message-updater.ts update) over an adapter holding the row
 * alone; a completed row stays as it is. The updater stamps completion times with the resume's time, which no record
 * holds; the builders read a call's `time.ran` alone (to-llm-message.ts ranTool), as written, so the epoch stands.
 */
export function settledRow(row: Record<string, unknown>): Record<string, unknown> {
  const time = isJsonObject(row.time) ? row.time : {};
  if (time.completed !== undefined) return row;

  let assistant = structuredClone(row);
  const parts = Array.isArray(assistant.content) ? assistant.content.filter(isJsonObject) : [];
  const adapter = {
    getAssistant: () => Effect.succeed(assistant),
    updateAssistant: (next: Record<string, unknown>) =>
      Effect.sync(() => {
        assistant = next;
      }),
    updateAssistantPart: (
      _message: string,
      match: { readonly type: string; readonly callID?: string },
      recipe: (part: JsonObject) => void,
    ) =>
      Effect.sync(() => {
        // The last part under the id, as both of the package's own adapters match it.
        const part = parts.findLast(
          (candidate) => candidate.type === match.type && candidate.id === match.callID,
        );
        if (part !== undefined) recipe(part);
      }),
  };
  const apply = (event: JsonObject) =>
    Effect.runSync(update(adapter as never, { created: 0, ...event } as never));
  for (const part of parts) {
    const failure = toolFailure(part);
    if (failure !== undefined) apply(failure);
  }
  apply(stepFailure());

  return assistant;
}

/** A step as the row the recent part of a checkpoint reads (recent-text.ts messageToText): a person's and a response's row as the builders read them, a compaction its kind alone. */
export function recentRow(
  step: AdmittedStep,
  profile: Profile,
  site: StoreSite,
): Record<string, unknown> {
  switch (step.kind) {
    case "user":
      return userRow(step);
    case "agent":
      return assistantRow(step, profile, site);
    case "compaction":
      return { type: "compaction" };
    default:
      return step satisfies never;
  }
}

// A compaction row in the state the walk admitted (2.7.0), in the row's key order where it had one: running holds
// the summary so far and no usage, completed the summary with the model, credential, and native data its row
// kept and the usage, failed the error and the usage; the row's metadata comes back as read in every state, and
// a field of another state never does.
function compactionData(step: AdmittedCompactionStep, created: number): Record<string, unknown> {
  const { step: given, record, outcome } = step;
  const read = rowFields(record);
  const { model, error, metadata } = read;
  const errored = step.outcome === "failed" ? errorData(step.error, error) : undefined;
  const summary = step.outcome === "failed" ? undefined : step.summary;
  const reason = given.compaction?.trigger ?? "auto";
  const stored = compactionRetained(given, record);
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
    ...(outcome === "running" ? {} : usageData(given, record)),
  };

  return rowData(stored, fresh, COMPACTION_KEYS);
}

// A switch row and a notice row name their kind on the record; an idle row is the list's own kind.
function idleKind(type: unknown): MessageType {
  return isKindedTurnRowType(type) ? type : "idle";
}

/** An entry of a holder's idle list as its row's data under the kind its row takes (idleKind). */
export function idleRow(entry: unknown): Record<string, unknown> {
  const { type, ...record } = (entry ?? {}) as JsonObject;

  return { type: idleKind(type), ...rowFields(record) };
}

function idleRows(
  records: readonly unknown[],
  sessionId: string,
  sequence: Sequence,
): MessageRow[] {
  return records.map((entry) => {
    const { type, ...record } = (entry ?? {}) as JsonObject;

    return messageRow(
      record,
      sessionId,
      idleKind(type),
      rowFields(record),
      idleTimes(record),
      sequence,
    );
  });
}

function stepRows(
  step: AdmittedStep,
  session: SessionRow,
  profile: Profile,
  sequence: Sequence,
  site: StoreSite,
): Rows {
  const { record } = step;
  const { start_time: start } = step.step;
  const created = ms(start, session.time_created);
  const messages: MessageRow[] = [];
  const parts: PartRow[] = [];
  const saved: SavedOutput[] = [];
  const times = stepTimes(record, start, created);
  switch (step.kind) {
    case "user":
      messages.push(
        messageRow(record, session.id, "user", userData(step, created), times, sequence),
      );
      break;
    case "agent": {
      const exemplar = exemplarOf(profile, "message.assistant");
      const built = assistantData(step, exemplar, created);
      const message = messageRow(record, session.id, "assistant", built.data, times, sequence);
      messages.push(message);
      const made = partRows(step, message, profile, built.asRead, site);
      parts.push(...made.rows);
      saved.push(...made.saved);
      break;
    }
    case "compaction":
      messages.push(
        messageRow(
          record,
          session.id,
          "compaction",
          compactionData(step, created),
          times,
          sequence,
        ),
      );
      break;
    default:
      step satisfies never;
  }

  messages.push(...idleRows(Array.isArray(record.idle) ? record.idle : [], session.id, sequence));

  return { session, messages, parts, saved };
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

// The record's model where it stands as the session row's column: the record's whole, as read (its variant
// included, 2.7.0), while the agent's model is the one it read and names no variant of its own; none otherwise, so
// an edit of the suffix alone, or of the model, is the edit.
function keptColumn(spelled: MessageModel, record: JsonObject): MessageModel | undefined {
  const kept = isMessageModel(record.model) ? record.model : undefined;
  if (spelled.variant !== undefined || kept === undefined) return undefined;

  return kept.id === spelled.id && kept.providerID === spelled.providerID ? kept : undefined;
}

// Whether the session's model column stays null, so the round trip gives a null column back as read (GAPS
// `model-column`): the session was read from the store (`fromStore`), its record kept no model, and the agent's
// model is the one the reader filled in for it, the newest response's bare id. Any other agent model goes on the
// column, since a null one would let the harness select the agent's own model over it.
function inferredColumn(session: AdmittedSession, record: JsonObject, fromStore: boolean): boolean {
  const newest = session.steps.findLast((step) => step.kind === "agent");

  return (
    fromStore &&
    !isJsonObject(record.model) &&
    session.model !== undefined &&
    session.model.variant === undefined &&
    newest?.kind === "agent" &&
    newest.model.id === session.model.id &&
    newest.model.providerID === session.model.providerID
  );
}

/**
 * The session row's model column as the writer writes it, with the field its spelling came from: null where the
 * column is inferred (inferredColumn) or the agent names no model; else the retained record's `model` where it
 * stands as the column (keptColumn), or the agent's model name as the walk spelled it; what the harness resumes on
 * where the column is set (runner/model.ts select).
 */
export function sessionModelSpelling(session: AdmittedSession): SpelledModel | null {
  const retained = verbatimExtension("trajectory", session.entry.trajectory);
  const record = (retained?.record ?? {}) as JsonObject;
  if (
    session.model === undefined ||
    inferredColumn(session, record, isJsonObject(retained?.record))
  ) {
    return null;
  }

  const kept = keptColumn(session.model, record);

  return kept === undefined
    ? { model: session.model, path: fieldPath("agent", "model", "name") }
    : { model: kept, path: fieldPath(...RECORD_KEYS, "model") };
}

/** The session row's model column as the writer writes it (sessionModelSpelling), the spelling alone. */
export function sessionModelColumn(session: AdmittedSession): MessageModel | null {
  return sessionModelSpelling(session)?.model ?? null;
}

function sessionRow(
  session: AdmittedSession,
  ids: ReadonlyMap<string, string>,
  project: ProjectRow,
  profile: Profile,
  target: SessionTarget,
): SessionRow {
  const { entry } = session;
  const exemplar = exemplarOf(profile, "session");
  const retained = verbatimExtension("trajectory", entry.trajectory);
  const record = (retained?.record ?? {}) as JsonObject;
  const column = sessionModelColumn(session);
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
    slug: String(record.slug ?? exemplar.slug ?? Slug.create()),
    parent_id: parent === undefined ? null : (ids.get(parent) ?? parent),
    directory: target.workspace,
    title: trajectory.title ?? SESSION_TITLE,
    version,
    model: column === null ? null : JSON.stringify(column),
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
 * the `workspace` is the directory it recorded, else the one the harness resolves for `project`, the discovery's
 * over the placement (`projectIdOf`); what `deriveRequest` names in the project header, since a request's own
 * write is into a fresh store.
 */
export function writtenProjectId(
  root: TrajectoryWithSteps,
  project: ProjectRoot,
  workspace: string,
): string {
  const record = (verbatimExtension("trajectory", root.trajectory)?.record ?? {}) as JsonObject;
  const kept = (record.project ?? {}) as JsonObject;

  return recordedProjectId(kept, workspace) ?? projectIdOf(project);
}

// The project id the writer gives a workspace: the discovery's over the placement's view, or, where the discovery
// refuses a git state outside its canonical shapes, this host's git's own reading at the tree (the writer runs for
// a live run or an import, which read the repository with git itself; the derive alone holds to the table).
function placedProjectId(target: Placement): string {
  try {
    return projectIdOf(resolvedProject(target));
  } catch (cause) {
    if (cause instanceof GitUnmodelled) return hostProjectId(target);

    throw cause;
  }
}

// The project row for the workspace: the one already there, else the root's recorded project over the exemplar,
// under the id it was read with where the workspace is the directory it recorded (the row as read, byte for
// byte), and under the id the harness resolves at the placement's roots where it names another directory (git at
// the tree, the claimed workspace in a digest, the user home for git's environment).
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
  const id = recorded !== undefined && !taken ? recorded : placedProjectId(target);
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

// The file, its sidecars, and the directories this write made for it go, deepest first and only while empty (the
// shared unmade takes a directory's contents with it); what stood before the write stays.
function removeStore(database: string, made: readonly Buffer[]): void {
  for (const suffix of ["", ...SQLITE_SIDECARS]) rmSync(database + suffix, { force: true });
  for (const dir of made.toReversed()) {
    if (existsSync(dir) && readdirSync(dir).length === 0) rmdirSync(dir);
  }
}

// Each trajectory's session id, by `sessionIdOf`.
function sessionIds(document: AtifTrajectory): Map<string, string> {
  return new Map(document.trajectories.map((entry) => [entry.trajectory_id, sessionIdOf(entry)]));
}

// The session's rows inserted; the whole outputs its cut results keep beside the store come back for the caller to
// lay, since the rows' transaction and the files' laying are undone apart.
function writeSession(
  db: DatabaseSync,
  session: AdmittedSession,
  row: SessionRow,
  profile: Profile,
  site: StoreSite,
): SavedOutput[] {
  const sequence = new Sequence();
  const record = (verbatimExtension("trajectory", session.entry.trajectory)?.record ??
    {}) as JsonObject;
  const leading = idleRows(
    Array.isArray(record.leading_idle) ? record.leading_idle : [],
    row.id,
    sequence,
  );
  const rows = session.steps.map((step) => stepRows(step, row, profile, sequence, site));
  insert(db, "session_v2", row as unknown as Record<string, unknown>);
  for (const made of [...leading, ...rows.flatMap((built) => built.messages)]) {
    insert(db, "session_message", made as unknown as Record<string, unknown>);
  }

  for (const made of rows.flatMap((built) => built.parts)) {
    insert(db, "session_part", made as unknown as Record<string, unknown>);
  }

  const recorded = (record.event_sequence ?? {}) as JsonObject;
  const recordedSeq = typeof recorded.seq === "number" ? recorded.seq : 0;
  insert(db, "event_sequence", {
    aggregate_id: row.id,
    seq: Math.max(recordedSeq, sequence.last),
    owner_id: recorded.owner_id ?? null,
  });

  return rows.flatMap((built) => built.saved);
}

// A whole output laid at the path its row's note names, the folders on the way made; one already there (the
// harness's own, or an earlier write's) stands. The paths laid come back for `unlay`.
function lay(outputs: readonly SavedOutput[], laid: string[]): void {
  for (const { path, text } of outputs) {
    if (isPresent(path)) continue;

    outputFileSync(path, text);
    laid.push(path);
  }
}

// The files a failed write laid taken back, with each folder they left empty up to the data directory.
function unlay(laid: readonly string[], dataDir: string): void {
  for (const path of laid) {
    rmSync(path, { force: true });
    for (let dir = dirname(path); dir !== dataDir; dir = dirname(dir)) {
      if (!existsSync(dir) || readdirSync(dir).length > 0) break;

      rmdirSync(dir);
    }
  }
}

/**
 * The document as the walk admits it, nothing created: the store's refusal, whole, the walk naming the document
 * no drop makes writable on the way, else the document as the last pass admitted it (admitted.ts; the contract's
 * admit runs the passes to the fixed point), the one way to the rows for `write` and to the derivation.
 *
 * @throws {UnsupportedFieldsError} every field the store has no home for, by its path
 * @throws {UnwritableDocumentError} a document no drop makes writable (no trajectory, an unspelled root id, an
 *   agent step naming no model, a blob that does not hash to its digest)
 */
export function admitted(
  document: SessionDocument,
  configuration?: Configuration,
  named?: string,
): AdmittedDocument {
  return admitWalk(HARNESS_NAME, document.trajectory, (reduced) =>
    admission(reduced, document.blobs, configuration, named),
  );
}

/**
 * Admit the document for `write`, nothing created: the store's refusal, whole; `model` is the request's, whose
 * spelled provider the rows naming none take (requestSpelling).
 *
 * @throws as `admitted`
 */
export function admit(
  document: SessionDocument,
  _profile: Profile,
  target: SessionTarget,
  model?: RequestModel,
): void {
  admitted(
    document,
    configurationOf(target.userHome, runEnvironmentOf(target, osTempDir())),
    spelledProvider(model),
  );
}

/**
 * The provider the request's settled model runs under where the document lends its root none (resolveProvider),
 * its failing outcomes refused as the request settled the model (the contract's refusedRequested and
 * refusedProvider).
 *
 * @throws as `refusedRequested`: `noReference`
 * @throws as `refusedProvider` with the model as the source: `unresolved`, in the resolution's words
 */
function settledProvider(model: RequestModel, configuration: Configuration | undefined): string {
  const resolution = resolveProvider(model.name, configuration);
  if (resolution.kind === "noReference") throw notReferenceRequested(model);
  if (resolution.kind === "unresolved") {
    throw refusedProvider(HARNESS_NAME, { kind: "model", model }, resolution.why);
  }

  return resolution.provider;
}

// Whether the walk's refusal names the root's agent model, or the record lending the root its provider, whole or
// by a field: no provider is read off such a record, and the request's model is settled beside none.
function namesRootModel(
  refusal: UnsupportedFieldsError,
  recorded: RootProvider | undefined,
): boolean {
  const holders = recorded === undefined ? [ROOT_AGENT_MODEL] : [ROOT_AGENT_MODEL, recorded.holder];

  return refusal.paths.some((path) => holders.some((holder) => pathUnder(path, holder)));
}

/**
 * The document with its trajectories under the providers the store writes them under, as the launcher would
 * launch it, the root's provider with its source, and the model string the request runs under: every walked
 * trajectory resolved as the writer resolves it (withProvider), and a root lending no provider given the request's
 * `model` on its agent under the provider it resolves to (settledProvider), the one source of a provider such a
 * document has.
 *
 * A request's model spelled `<provider>/<id>[#variant]` (requestSpelling) names the entry the request runs under,
 * as the harness resumes a session under another model: a record naming no provider takes it, one naming its own
 * keeps it, and the root's provider is the spelled one with the model as its source, so a refusal of it is the
 * argument's.
 *
 * A workspace whose project file sets any key but `$schema` is refused before any of it.
 *
 * @throws {UnsupportedFieldsError} the store's refusal, whole (refusalOf), where the walk names the root's agent
 *   model or the record lending the root its provider and nothing dropped it
 * @throws {UnwritableDocumentError} as the walk throws it on the document as given
 * @throws as `requestSpelling`, `withProvider` and `settledProvider`; as `refusedProvider` from the root's source: a
 *   provider the launcher cannot launch under (an entry neither the catalog nor the configuration carries, so no
 *   package picks its wire)
 * @throws {Error} as `refuseProjectOverrides`
 */
export function underProviders(
  document: SessionDocument,
  target: SessionTarget & { readonly tree?: string },
  model?: RequestModel,
): ResolvedSession {
  // The project files the harness would load are its discovery's over the view the caller's roots give: the tree
  // bound at the workspace the session records, and the directories above that workspace on this host; none is
  // read where no tree is named.
  const environment = runEnvironmentOf(target, osTempDir());
  if (target.tree !== undefined) {
    refuseProjectOverrides(projectConfigurationsOf({ ...target, tree: target.tree }, environment));
  }
  const spelled = model === undefined ? undefined : requestSpelling(model);
  const rootAt = rootIndex(document.trajectory);
  const configuration = configurationOf(target.userHome, environment);
  // Every trajectory the walk would write is resolved, as the walk resolves them, so a derive beside a live run
  // reads the caller's resolution for a child too, not the pin's; a model naming no provider that no entry lists
  // is that model's own refusal, here and in the walk alike, and no provider is read off another response for it.
  const { walked } = reachable(document.trajectory);
  let resolved = withProvider(
    document,
    configuration,
    (index) => walked.has(index),
    spelled?.provider,
  );
  // A provider is read off a model record the walk admits alone. Where the walk names the root's agent model or
  // the record lending the root its provider, whole or by a field, the store's refusal stands whole before any
  // profile is read, every field at once, as `to` gives it; the walk reads the spelled provider as the rows do.
  const recorded = rootModelProvider(resolved.trajectory);
  const refusal = refusalOf(HARNESS_NAME, resolved.trajectory, (reduced) =>
    unsupportedFields(reduced, document.blobs, configuration, spelled?.provider),
  );
  if (refusal !== undefined && namesRootModel(refusal, recorded)) throw refusal;

  let root = recordedRoot(recorded);
  // A root lending no provider runs under the request's model: a step of another source naming a model lends
  // none, so its name is settled and validated like the argument's; a spelled provider is the one it runs under.
  if (root === undefined && model !== undefined && spelled !== undefined) {
    const provider = spelled.provider ?? settledProvider(model, configuration);
    resolved = setIn(
      resolved,
      ["trajectory", "trajectories", rootAt, "trajectory", "agent", "model"],
      { name: spelled.model, provider },
    );
    root = { provider, source: { kind: "model", model } };
  }
  if (model !== undefined && spelled?.provider !== undefined) {
    root = { provider: spelled.provider, source: { kind: "model", model } };
  }
  if (root !== undefined && !launchable(root.provider, configuration)) {
    const where = configuration?.path ?? "the configuration under the user home";
    throw refusedProvider(
      HARNESS_NAME,
      root.source,
      `opencode cannot launch under ${root.provider}: neither the catalog OpenCode ${OPENCODE_VERSION} carries nor ${where} names such an entry,` +
        " so no package picks its wire; name one the launcher can launch under on the agent's model or in the request's model string, or lay a configuration naming it under the user home",
    );
  }

  return { document: resolved, root, model: spelled?.model };
}

/**
 * Write a document's trajectories into the store under `target.home`, each claiming `target.workspace`.
 *
 * @returns the root session's id and the database file
 * @throws as `admitted`, before anything is created
 * @throws {Error} after the open: a session id already in the store, or a missing exemplar; a store this write created is removed
 */
export async function write(
  document: SessionDocument,
  profile: Profile,
  target: Placement,
  _under?: ProfilesUnder,
  model?: RequestModel,
): Promise<SessionFiles> {
  // The rows spell the providers the walk resolves under the user home's configuration and the request's spelled
  // provider, the launch's and the derive's reading alike.
  const walked = admitted(
    document,
    configurationOf(target.userHome, runEnvironmentOf(target, osTempDir())),
    spelledProvider(model),
  );

  const { trajectory } = document;
  const { root } = walked;
  const database = databasePath(target.home);
  const fresh = !existsSync(database);
  // A fresh store's directories come from madeDirectory, which names every one it made for removeStore.
  const made = fresh
    ? madeDirectory(dirname(database), "name a home whose resolved path is UTF-8").made
    : [];
  let written = false;
  using stack = new DisposableStack();
  // Registered before the open, so it runs after the close: a fresh store the write did not finish goes again, an
  // open that failed included.
  if (fresh) {
    stack.defer(() => {
      if (!written) removeStore(database, made);
    });
  }
  const db = stack.use(new DatabaseSync(database));
  if (fresh) bootstrap(db, exemplarOf(profile, "schema"));
  checkSchema(db);

  const ids = sessionIds(trajectory);
  const exists = db.prepare("SELECT id FROM session_v2 WHERE id = ?");
  const dataDir = dirname(database);
  const laid: string[] = [];
  db.exec("BEGIN");
  try {
    const rootRecord = (verbatimExtension("trajectory", root.entry.trajectory)?.record ??
      {}) as JsonObject;
    const keptProject = (rootRecord.project ?? {}) as JsonObject;
    const project = projectRow(db, profile, target, keptProject);
    for (const session of walked.sessions) {
      const base = trajectoryKeys(trajectory, session.index);
      const row = sessionRow(session, ids, project, profile, target);
      const titledRow = titled(row, session === root ? storeSession(trajectory) : undefined);
      // A session already in the store is the destination's state, not a document no drop makes writable,
      // so it is a plain error, raised after the store is opened.
      if (exists.get(titledRow.id) !== undefined) {
        throw new Error(
          `${HARNESS_NAME} refuses ${fieldPath(...base, "trajectory_id")}: session ${titledRow.id} is already in ${database}`,
        );
      }

      const site: StoreSite = { dataDir, sessionId: titledRow.id, projectId: project.id };
      lay(writeSession(db, session, titledRow, profile, site), laid);
    }

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    unlay(laid, dataDir);
    throw error;
  }

  written = true;

  return {
    sessionId: ids.get(root.entry.trajectory_id) ?? root.entry.trajectory_id,
    paths: [database],
  };
}

/** A fresh session id as the harness mints one (`Session.ID.create`): a 12-hex prefix combining the descending timestamp and a counter, then 14 random characters; the harness's listing sorts by time_updated with the id as the tie-break. */
export function mint(): string {
  return Session.ID.create();
}
