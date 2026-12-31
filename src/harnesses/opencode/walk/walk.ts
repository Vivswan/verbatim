// Every field of a document the OpenCode store has no home for, by its path and all at once, before a row is built:
// the document's own records, each trajectory's header, and its steps with their parts and actions, held to what
// the reader exposes and nothing more. Every retained record is held to the schema the reader emits first
// (record-schema.ts) and set aside where it fails, every verdict is taken on the document the drops would leave,
// and every leaf the store's JSON would give back changed is named last (the shared encoding check), so what the
// refusal names, dropped, is a document the rows take in one pass; nothing is named under a record refused whole.
// A requirement no path names (an agent step with no model name anywhere) is the writer's own error, thrown here
// before anything is named or created.

import { isDeepStrictEqual } from "node:util";
import { diffArrays } from "diff";
import { intersection } from "es-toolkit";
import { visit } from "tree-visit";
import { type Blobs, sha256Urn } from "../../../atif/document/blobs.ts";
import { rootTrajectory } from "../../../atif/document/model.ts";
import {
  type Action,
  type AtifTrajectory,
  type ContentPart,
  type DataPart,
  type ErrorInfo,
  type MediaPart,
  type ModelMetadata,
  type Step,
  type StepMetrics,
  type TextPart,
  type Trajectory,
  type TrajectoryWithSteps,
  VERBATIM_EXTENSION_NAMESPACE,
  verbatimExtension,
} from "../../../atif/document/records.ts";
import { type FieldKey, fieldPath, isJsonObject, type JsonObject } from "../../../shared/json.ts";
import type { SessionWalk } from "../../contract/harness/harness.ts";
import {
  documentKeys,
  pathUnder,
  rootIndex,
  trajectoryKeys,
  withoutFields,
} from "../../contract/walk/paths.ts";
import {
  allRefused,
  DERIVED_HEADER,
  EMPTY_EXTENSIONS,
  heldRecord,
  type KnownRecordRule,
  knownRecord,
  OTHER_NAMESPACE,
  OWN_HEADER,
  RECORD_KEYS,
  refuseDerived,
  refuseDocumentRecords,
  refuseEncoding,
  refuseField,
  refuseLeaves,
  refuseReadBack,
  type Skip,
  skipNamed,
  storeSession,
  UNSPELLED_ID,
  UNWRITTEN_NAMESPACE,
  type UnsupportedField,
  unspelledIds,
  type WalkResult,
  withoutDescendants,
} from "../../contract/walk/walk.ts";
import { spellingOf, withCalls } from "../harness/end-state.ts";
import { type Configuration, configurationOf, withProvider } from "../harness/provider.ts";
import {
  absentAction,
  attachmentKindOf,
  attachmentPlacements,
  COMPACTION_REASONS,
  compactionOutcomeOf,
  ENCODING,
  FLAG_FALSE_WITH_ERROR,
  FLAG_WITHOUT_ERROR,
  HARNESS_NAME,
  type IdleEntry,
  INLINE_PART,
  idleRecords,
  isAttachment,
  isRefused,
  MESSAGE_ID_PREFIX,
  METRIC_COLUMNS,
  metricsAsRecorded,
  modelSpelling,
  OPENCODE_VERSION,
  partIdentityOf,
  partPlacements,
  type Refused,
  ROOT_WITH_PARENT,
  recordedMessageIds,
  refusal,
  responseModel,
  stepKindOf,
  storedErrorOf,
  storedToolState,
  summaryOutcome,
  switchesWithinModel,
  type ToolError,
  UNFINISHED_STATES,
  uncarriedValue,
  unfinishedAs,
  WITHIN_MODEL_SWITCH,
  ZERO_AS_ABSENT,
} from "../harness/records.ts";
import type {
  AdmittedAttachment,
  AdmittedCall,
  AdmittedDocument,
  AdmittedPart,
  AdmittedReasoning,
  AdmittedSession,
  AdmittedStep,
  CallOutcome,
  CompactionState,
} from "../session/admitted.ts";
import { isReasoningTime, type RecordKind, recordFault } from "../store/record-schema.ts";

type Out = UnsupportedField[];

/**
 * The ATIF keys the store has a home for, per record kind: what the reader exposes and nothing more; every
 * record's extensions may hold verbatim's namespace, which the reader wrote, and no other.
 */
export const KNOWN = {
  trajectory: [
    "parent_trajectory_id",
    "title",
    "start_time",
    ...OWN_HEADER,
    ...DERIVED_HEADER,
    "agent",
    "environments",
    "extensions",
  ],
  agent: ["name", "version", "model", "extensions"],
  model: ["name", "provider", "extensions"],
  environment: ["cwd", "extensions"],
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
  metrics: [...METRIC_COLUMNS, "extensions"],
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
  attachment: ["type", "source", "extensions"],
  attachmentSource: ["digest", "media_type", "size_bytes", "filename"],
  data: ["type", "data", "extensions"],
} as const satisfies Readonly<Record<string, readonly string[]>>;

const NO_FIELD = "the store has no field for it";
const ALL_REFUSED = "none of its keys has a field, so the record goes whole";
const UNREACHABLE =
  "an OpenCode session is the root trajectory and the sessions under it; this one hangs on nothing the reader walks";
const DUPLICATE_ID =
  "the store keys a session by its id, and a record the reader walks already carries this one";
const MESSAGE_ID_FORM = `the store brands a message id with ${MESSAGE_ID_PREFIX} (${OPENCODE_VERSION}); this one opens otherwise`;
const DUPLICATE_MESSAGE_ID =
  "the store keys a message row by its id, and a row written before this one already carries it; without it the writer mints one";
const REPEATED_PART_PLACE =
  "a part record before this one in content order already names this place (a row's ordinal, or an inline item's index), so the writer would number this one afresh; a record without its place is none the reader wrote";
const ONE_DIRECTORY = "the store holds one directory";
const ONE_TITLE =
  "the session row has one title column, which the session record's title fills; this one differs from it";
const ONE_TEXT = "the store holds a user message as one text, then its attachments";
const NO_TEXT =
  "the store holds a user message as one text, then its attachments; this step has no text";
const FLAG_ALONE =
  "the store holds a failed call by its error alone, and gives the flag back only beside one";
const FLAG_WITH_ERROR_GONE =
  "the action's error goes, and the store gives the flag back only beside one";
const TEXT_RESULTS = "the store holds text results only";
const NO_DIGEST = "the store holds an attachment by its bytes, which only a digest names";
const KIND_BY_MIME =
  "the store holds an attachment by its mime, and the reader gives it back as the kind the mime names; this part is another kind";
const NATIVE_BOUND =
  "the row's native replay data describes the text the row had; beside another text it would stand in for that text's";
const MEDIA_REF_UNMEASURED =
  "the store's media reference to its blob directory is unmeasured in a default run; without it the attachment is written inline, its bytes in the row";
const IDLE_LIST_EMPTIED =
  "a step's idle list none of whose rows stands: the reader gives a step its list only where a row stands, so it goes whole";
const NO_BLOB =
  "the store holds an attachment by its bytes, and the document carries no blob under its digest";
const NO_MODEL_NAME =
  "the store spells a model by its name and provider; this one would have no name";
const EMPTY_PROVIDER =
  "the store spells a provider by a word; an empty one is none, so the agent's stands";
const ZERO_COUNT = "the store's zero is ATIF's absence here; name no count or a positive one";
const STORE_REASONS = `the store holds a compaction reason of ${COMPACTION_REASONS.join(", ")}; another word would read back changed`;
const NO_RESULT_LEFT =
  "the store holds a completed call's result as one or more texts, and this call's result holds none; the call goes with its marker";
const UNANSWERED =
  `the store holds a call as ${UNFINISHED_STATES.join(", ")}, completed, or error (${OPENCODE_VERSION}); ` +
  "a call with neither a result nor an error, and no record of an unfinished state (streaming with its input text, or running), is none of these, so it goes with its marker";
const FAILED_EMPTY_RESULT =
  "a failed call's result is its texts or none; a list with no text in it would read back as none";
const ALL_ZERO = "every count is zero, which the store's columns cannot tell from no usage at all";
const BOTH_COUNTS =
  "the row writes input and output tokens, and this record lacks one; its zero would read back as a count";
const NEGATIVE_INPUT =
  "the row's input column is the input count less the cache counts, which here falls below zero";
const NEGATIVE_OUTPUT =
  "the row's output column is the output count less the reasoning count, which here falls below zero";
const NO_ERROR_LEFT =
  "a failed compaction's row holds its error, and this step's error has no row, so the step has none";
const STREAMING_INPUT =
  "the store read this call while its input still streamed and holds that text under the record; a streaming state takes no object, and the call has no result to complete it with";
const RUNNING_USAGE = `a running compaction row holds the summary so far and no usage (${OPENCODE_VERSION})`;
const EMPTY_ACTIONS =
  "an empty list of calls has no row of its own; the reader gives a message with no tool parts no list at all";
const ALL_CALLS_GO =
  "every call of the step goes, and the empty list left behind has no row of its own";
const EMPTY_CONTENT =
  "an empty content has no row of its own; the reader gives a message with no parts no content at all";
const EMPTY_ARGUMENTS =
  "the store writes a call with no arguments as an empty input, and the reader gives none back for one; name none";
const DATA_UNION = `the store's parts are text, reasoning (with a text), and tool (${OPENCODE_VERSION}); a data part is the reader's word for a reasoning row, and this payload is no such row`;
const REASONING_TIME = `a reasoning row's time holds a created instant in milliseconds and an optional completed one (${OPENCODE_VERSION})`;
const CALL_ORDER =
  "the store places calls in their markers' order, a call no part names after the content, which the reader gives back; this call stands elsewhere in the list, so it goes with its marker";
const UNCARRIED_COUNT = "a count the columns would give back changed goes with its record";
const NO_COMPACTION_LEFT =
  "every key of the compaction goes, and a system step without a compaction has no row";
const NON_RECORD_PAYLOAD =
  "verbatim's namespace here holds the record the reader wrote, and this value is no record";
const NATIVE_OBJECT = `a reasoning row's native replay data is an object (${OPENCODE_VERSION})`;
// The keys the reader writes under verbatim's namespace: a record on a step, an agent step's text or data part,
// and a call; the harness beside the record on a trajectory header; nothing anywhere else.
const RECORD_ONLY = ["record"] as const;
const HEADER_PAYLOAD = ["harness", "record"] as const;
// The header payload's harness is the reader's record of the store that wrote the row, its name and the version
// the session row says, which the writer writes back to the row: a key past the two would vanish, and a record
// that is not the reader's (a key missing, another name, a version that is no string) has nothing to stand in.
const HARNESS_KEY_GOES =
  "the reader writes the harness as its name and the row's version, which the writer writes back; a key past them would vanish";
const HARNESS_SHAPE =
  "the reader writes the harness as a record of its name and version; this value is no such record";
const HARNESS_RECORD = `the reader writes the harness as {name: ${JSON.stringify(HARNESS_NAME)}, version: <the session row's>}; another name, or a version that is no string, is no such record, and the reader gives the row's own back`;
const NO_KEYS = [] as const;
const NO_RECORD_OF_KIND = "the reader keeps no record on an owner of this kind";
// The keys a reasoning row carries (2.7.0 AssistantReasoning).
const REASONING_KEYS = ["type", "text", "native", "time"];
function duplicateMarker(id: string): string {
  return `the store places a call by one marker, and an earlier part of the step already names action ${id}`;
}
function withErrorGone(why: string, error: string): string {
  return `${why}; its error goes too: ${error}`;
}

function payloadKeyGoes(written: readonly string[]): string {
  return `the reader writes only ${written.join(" and ")} under verbatim's namespace here, and the writer gives nothing else back`;
}

// What the reader writes of a record it knows: the keys it keeps, and under verbatim's namespace the keys it
// wrote there (the shared rule): where it writes none, or the payload is no record, the payload goes whole.
function known(kept: readonly string[], written: readonly string[] = NO_KEYS): KnownRecordRule {
  return {
    kept,
    noField: NO_FIELD,
    namespace: {
      written,
      words: {
        key: payloadKeyGoes(written),
        unwritten: UNWRITTEN_NAMESPACE,
        shapeless: NON_RECORD_PAYLOAD,
      },
    },
  };
}

// An attachment is stored by its bytes, which a digest names, from the document's blob, under its mime alone: no
// digest, or no blob under it, leaves nothing to store, and a kind the mime does not name would read back as
// another, so the part goes whole; a size that disagrees with the bytes is refused by its path. A blob that does
// not hash to its digest is the document's defect, and the writer's own error. True when the part stands.
function knownAttachment(out: Out, part: MediaPart, at: FieldKey[], blobs: Blobs): boolean {
  const { digest, size_bytes: size } = part.source;
  if (digest === undefined) {
    refuseField(out, at, NO_DIGEST);
    return false;
  }

  const bytes = blobs.get(digest);
  if (bytes === undefined) {
    refuseField(out, at, NO_BLOB);
    return false;
  }

  if (sha256Urn(bytes) !== digest) {
    throw refusal(fieldPath(...at, "source", "digest"), "the blob under it does not hash to it");
  }

  const staleMime = uncarriedValue(part.source.media_type);
  if (staleMime !== undefined) {
    refuseField(
      out,
      at,
      `the store holds an attachment by its mime, and this one goes: ${staleMime}`,
    );
    return false;
  }
  if (attachmentKindOf(part.source.media_type) !== part.type) {
    refuseField(out, at, KIND_BY_MIME);
    return false;
  }

  knownRecord(out, part, at, {
    ...known(KNOWN.attachment),
    nested: [{ key: "source", kept: KNOWN.attachmentSource }],
  });
  if (size !== undefined && bytes.byteLength !== size) {
    refuseField(
      out,
      [...at, "source", "size_bytes"],
      `the blob under ${digest} holds ${bytes.byteLength} bytes`,
    );
  }

  return true;
}

// A data part is the reader's word for a reasoning row, the one row kind of the store's part union (text,
// reasoning with a text, tool; 2.7.0) the reader has no part for; a payload of any other shape has no row, so the
// part goes whole, and a key the row lacks goes by its path. The row's native replay data describes the text the
// row had, as a text part's does: left beside another text, it is refused by its path; a text the store would
// give back changed takes the part with it.
function knownData(out: Out, part: ContentPart & { type: "data" }, at: FieldKey[]): void {
  const { data } = part;
  if (data.type !== "reasoning" || typeof data.text !== "string") {
    refuseField(out, at, DATA_UNION);
    return;
  }
  const stale = uncarriedValue(data.text);
  if (stale !== undefined) {
    refuseField(out, at, stale);
    return;
  }

  knownRecord(out, part, at, {
    ...known(KNOWN.data, RECORD_ONLY),
    nested: [{ key: "data", kept: REASONING_KEYS }],
  });
  // The time as the schema has it, and no negative zero in it (the encoding check would name the leaf alone and
  // leave a time the schema refuses).
  if (data.time !== undefined && !(isReasoningTime(data.time) && noNegativeZero(data.time))) {
    refuseField(out, [...at, "data", "time"], REASONING_TIME);
  }
  if (data.native !== undefined && !isJsonObject(data.native)) {
    refuseField(out, [...at, "data", "native"], NATIVE_OBJECT);
  }
  refuseStaleReasoningNative(out, part, at);
}

// The row's native replay data describes the text the row had, as the record keeps it: beside another text with
// the data unchanged it would stand in for that text's, so it goes by its path.
function refuseStaleReasoningNative(
  out: Out,
  part: ContentPart & { type: "data" },
  at: readonly FieldKey[],
): void {
  const { data } = part;
  const read = partIdentityOf(part);
  const textChanged = typeof read.text === "string" && read.text !== data.text;
  if (textChanged && data.native !== undefined && isDeepStrictEqual(data.native, read.native)) {
    refuseField(out, [...at, "data", "native"], NATIVE_BOUND);
  }
}

// A text row's native replay data lives under the record alone and describes the text the row had (2.7.0 replays
// it beside the text on the same model and credential): beside an edited text it goes by its path, as a reasoning
// row's does.
function refuseStaleTextNative(
  out: Out,
  part: ContentPart & { type: "text" },
  at: readonly FieldKey[],
): void {
  const read = partIdentityOf(part);
  if (typeof read.text === "string" && read.text !== part.text && read.native !== undefined) {
    refuseField(out, [...at, ...RECORD_KEYS, "native"], NATIVE_BOUND);
  }
}

function noNegativeZero(time: unknown): boolean {
  return !isJsonObject(time) || Object.values(time).every((value) => !Object.is(value, -0));
}

// A user step holds text and attachment parts, an agent step text, markers, and data parts; a reasoning part is
// unmeasured and any other kind has no row here, so the part is refused whole. True when the part stands.
function knownPart(
  out: Out,
  part: ContentPart,
  at: FieldKey[],
  kind: "user" | "agent",
  blobs: Blobs,
): boolean {
  if (part.type === "text") {
    const stale = uncarriedValue(part.text);
    if (stale !== undefined) {
      refuseField(out, at, stale);
      return false;
    }

    knownRecord(out, part, at, known(KNOWN.text, kind === "agent" ? RECORD_ONLY : NO_KEYS));
    if (kind === "agent") refuseStaleTextNative(out, part, at);
    return true;
  }
  if (isAttachment(part) && kind === "user") return knownAttachment(out, part, at, blobs);
  if (part.type === "action" && kind === "agent") {
    knownRecord(out, part, at, known(KNOWN.marker));
    return true;
  }
  if (part.type === "data" && kind === "agent") {
    knownData(out, part, at);
    return true;
  }

  const owner = kind === "user" ? "a user" : "an agent";
  refuseField(
    out,
    at,
    `the store holds no ${JSON.stringify(part.type)} part in ${owner} step; it carries text, attachments, and tool calls`,
  );

  return false;
}

// Why an error has no row, or nothing: the store's error carries a type, which the reader gives back as the
// code, and a message, and the writer invents neither.
function errorGone(error: ErrorInfo, at: FieldKey[]): string | undefined {
  const stored = storedErrorOf(error, fieldPath(...at));
  if (isRefused(stored)) return stored.detail;

  return uncarriedValue(error.code) ?? uncarriedValue(error.message);
}

// An error with no row goes whole; true when it does.
function knownError(out: Out, error: ErrorInfo, at: FieldKey[]): boolean {
  const gone = errorGone(error, at);
  if (gone !== undefined) {
    refuseField(out, at, gone);
    return true;
  }

  knownRecord(out, error, at, known(KNOWN.error));

  return false;
}

// Whether a result has a text the store keeps: one it would give back changed goes by its path (knownOutput), so
// it is no text left.
function hasText(parts: readonly ContentPart[]): boolean {
  return parts.some((part) => part.type === "text" && uncarriedValue(part.text) === undefined);
}

// A failed call's result is its texts or none: one with no text in it goes whole, since the store would hold
// the call by its error alone and give no result back; a completed call's non-text result parts are refused by
// their paths (a call left with no text goes whole with its marker, `callGoes`).
function knownOutput(out: Out, action: Action, at: FieldKey[], failed: boolean): void {
  const output = action.output ?? [];
  if (failed && action.output !== undefined && !hasText(output)) {
    refuseField(out, [...at, "output"], FAILED_EMPTY_RESULT);
    return;
  }

  for (const [index, part] of output.entries()) {
    const stale = part.type === "text" ? uncarriedValue(part.text) : undefined;
    if (part.type !== "text") {
      refuseField(
        out,
        [...at, "output", index],
        `${TEXT_RESULTS}, not a result part of type ${JSON.stringify(part.type)}`,
      );
    } else if (stale === undefined) {
      knownRecord(out, part, [...at, "output", index], known(KNOWN.outputText));
    } else {
      refuseField(out, [...at, "output", index], stale);
    }
  }
}

// Whether the call stays unanswered as the store read it, in the one unfinished state named: no result, no
// error the store can hold, and a record in that state (streaming only with its input text, 2.7.0).
function unansweredAs(action: Action, state: (typeof UNFINISHED_STATES)[number]): boolean {
  const error = action.error === undefined ? undefined : errorGone(action.error, []);
  const errorStays = action.error !== undefined && error === undefined;

  return (
    action.output === undefined && !errorStays && unfinishedAs(storedToolState(action)) === state
  );
}

// A call's arguments: an object beside a streamed input text, or an empty one (what the store writes for a call
// with none, and gives none back for), goes by its path; a value the store would give back changed by its own.
function knownArguments(out: Out, action: Action, at: FieldKey[]): void {
  if (action.arguments === undefined) return;
  if (unansweredAs(action, "streaming")) {
    refuseField(out, [...at, "arguments"], STREAMING_INPUT);
  } else if (Object.keys(action.arguments).length === 0) {
    refuseField(out, [...at, "arguments"], EMPTY_ARGUMENTS);
  } else {
    const spell = (keys: readonly FieldKey[]): string => fieldPath(...keys);
    refuseLeaves(out, action.arguments, [...at, "arguments"], {
      skip: () => false,
      spell,
      limits: ENCODING,
      root: "payload",
    });
  }
}

// The errored flag is held to the store's one rule: a failed call is held by its error alone, so the flag
// stands only as true beside an error that stays. A call read while its input streamed holds that text under
// the record, so an object beside it, with nothing to complete the call, is refused by its path.
function knownAction(out: Out, action: Action, at: FieldKey[]): void {
  knownRecord(out, action, at, known(KNOWN.action, RECORD_ONLY));
  const errorGoes = action.error !== undefined && knownError(out, action.error, [...at, "error"]);
  if (action.errored === true && action.error === undefined) {
    refuseField(out, [...at, "errored"], FLAG_WITHOUT_ERROR);
  } else if (action.errored === true && errorGoes) {
    refuseField(out, [...at, "errored"], FLAG_WITH_ERROR_GONE);
  } else if (action.errored === false) {
    refuseField(
      out,
      [...at, "errored"],
      action.error === undefined ? FLAG_ALONE : FLAG_FALSE_WITH_ERROR,
    );
  }
  knownArguments(out, action, at);
  knownOutput(out, action, at, action.error !== undefined && !errorGoes);
}

// An attachment's record may hold the store's media reference the reader read its bytes through, which a default
// run's handling of is unmeasured: it is refused by its path while an attachment the step still carries once its
// own drops are made takes that record (attachmentPlacements, the writer's resolution), and the bytes go inline
// without it; the record of an attachment that goes is never written nor named.
function knownFileRecords(
  out: Out,
  step: Step,
  at: FieldKey[],
  survivors: readonly MediaPart[],
): void {
  for (const { kept } of attachmentPlacements({ ...step, content: survivors })) {
    if (kept?.record.uri !== undefined) {
      refuseField(out, [...at, ...RECORD_KEYS, "files", kept.index, "uri"], MEDIA_REF_UNMEASURED);
    }
  }
}

// An attachment as the step's own drops leave it: a name the store's encoding would not give back goes by its
// path (refuseEncoding), so it is absent here.
function settledAttachment(part: MediaPart): MediaPart {
  if (uncarriedValue(part.source.filename) === undefined) return part;

  const { filename: _gone, ...source } = part.source;

  return { ...part, source };
}

// A user message is one text with its attachments after it: an attachment before the first text, and every text
// after it, are refused by their paths; a step with no text at all has no row and is refused whole, with nothing
// under it.
function knownUserStep(out: Out, step: Step, at: FieldKey[], blobs: Blobs): void {
  const content = step.content ?? [];
  const first = content.findIndex((part) => part.type === "text");
  const firstText = content[first];
  const stale = firstText?.type === "text" ? uncarriedValue(firstText.text) : undefined;
  if (first === -1 || stale !== undefined) {
    refuseField(
      out,
      at,
      stale === undefined ? NO_TEXT : `${NO_TEXT.split(";")[0]}; its text goes: ${stale}`,
    );
    return;
  }

  knownRecord(out, step, at, known(KNOWN.userStep, RECORD_ONLY));
  const survivors: MediaPart[] = [];
  for (const [index, part] of content.entries()) {
    if (index < first || (index > first && part.type === "text")) {
      refuseField(out, [...at, "content", index], ONE_TEXT);
    } else if (
      knownPart(out, part, [...at, "content", index], "user", blobs) &&
      isAttachment(part)
    ) {
      survivors.push(settledAttachment(part));
    }
  }
  knownFileRecords(out, step, at, survivors);
}

// Why a call goes whole with its marker, or nothing, judged on what the drops leave: an error the store can hold
// keeps a failed call; else a result with text keeps a completed one, one without text goes (2.7.0 holds a
// completed result as a non-empty list), and no result at all goes unless the store read the call in an
// unfinished state, the one state it has for such a call.
function callGoes(action: Action): string | undefined {
  const error = action.error === undefined ? undefined : errorGone(action.error, []);
  if (action.error !== undefined && error === undefined) return undefined;

  const why = (reason: string): string =>
    error === undefined ? reason : withErrorGone(reason, error);
  if (action.output !== undefined) return hasText(action.output) ? undefined : why(NO_RESULT_LEFT);

  return unfinishedAs(storedToolState(action)) === undefined ? why(UNANSWERED) : undefined;
}

// Why a call goes whole on its own account, or nothing: an id or a name the store would give back changed, or
// the fate of its result (callGoes); such a call is no part of the markers' order, since the drops leave it out.
function callDoomed(action: Action): string | undefined {
  return uncarriedValue(action.action_id) ?? uncarriedValue(action.name) ?? callGoes(action);
}

// Why a call goes whole with its marker, or nothing: its own fate, or a place in the list its markers do not give it.
function callWhole(action: Action, misordered: ReadonlySet<string>): string | undefined {
  return callDoomed(action) ?? (misordered.has(action.action_id) ? CALL_ORDER : undefined);
}

// Why a marker goes, or nothing: it names no action of the step, an earlier marker named its action, or its
// call goes whole and takes it.
function markerGoes(
  id: string,
  actions: ReadonlyMap<string, Action>,
  named: ReadonlySet<string>,
  misordered: ReadonlySet<string>,
): string | undefined {
  const action = actions.get(id);
  if (action === undefined) return absentAction(id);
  if (named.has(id)) return duplicateMarker(id);

  return callWhole(action, misordered);
}

// The calls the list places out of their markers' order: the store writes a call where its marker stands and the
// reader gives the calls back in that order, so the longest run of the list that agrees with the markers stands and
// every other marked call goes with its marker; a call no part names stands after the content (markedContent), so
// one listed before a standing marked call goes too; a call that goes on its own account (callDoomed) is no part
// of the order, since the drops leave it out.
function misorderedCalls(step: Step): Set<string> {
  const standing = (step.actions ?? []).filter((action) => callDoomed(action) === undefined);
  const ids = new Set(standing.map((action) => action.action_id));
  // The calls' order as the markers give it, each at its first marker.
  const order = new Set<string>();
  for (const part of step.content ?? []) {
    if (part.type === "action" && ids.has(part.action_id)) order.add(part.action_id);
  }
  const named = intersection([...ids], [...order]);
  // The common subsequence of the two orders is the run that stands (the diff's unchanged chunks); any other
  // named call is out of order.
  const kept = new Set(
    diffArrays([...order], named).flatMap((change) =>
      change.added || change.removed ? [] : change.value,
    ),
  );
  const misordered = new Set(named).difference(kept);
  const last = standing.findLastIndex((action) => kept.has(action.action_id));
  for (const [index, action] of standing.entries()) {
    if (!order.has(action.action_id) && index < last) misordered.add(action.action_id);
  }

  return misordered;
}

// The markers in place, each by its own path where it goes.
function knownMarkers(
  out: Out,
  step: Step,
  at: FieldKey[],
  blobs: Blobs,
  misordered: ReadonlySet<string>,
): void {
  const actions = new Map((step.actions ?? []).map((action) => [action.action_id, action]));
  const named = new Set<string>();
  for (const [index, part] of (step.content ?? []).entries()) {
    const here = [...at, "content", index];
    const goes =
      part.type === "action" ? markerGoes(part.action_id, actions, named, misordered) : undefined;
    if (part.type === "action" && actions.has(part.action_id)) named.add(part.action_id);
    if (goes === undefined) knownPart(out, part, here, "agent", blobs);
    else refuseField(out, here, goes);
  }
}

// A model is spelled by its name and provider; one with no name, or nothing else carried, goes whole, and an
// empty provider by its path, the agent's standing for none.
function knownModel(out: Out, model: ModelMetadata | undefined, at: FieldKey[]): void {
  if (model === undefined) return;

  const nameless = model.name === undefined || model.name === "";
  const stale = uncarriedValue(model.name) ?? uncarriedValue(model.provider);
  if (nameless || stale !== undefined || allRefused(model, KNOWN.model)) {
    refuseField(out, at, nameless ? NO_MODEL_NAME : (stale ?? ALL_REFUSED));
    return;
  }

  knownRecord(out, model, at, known(KNOWN.model));
  if (model.provider === "") refuseField(out, [...at, "provider"], EMPTY_PROVIDER);
}

// Why a metrics record goes whole, or nothing: no key with a column, every count zero (which reads back as no
// usage), a missing input or output count (whose zero would read back), or an input below the cache counts or an
// output below the reasoning count (whose column would be negative).
function metricsWhole(metrics: StepMetrics): string | undefined {
  if (allRefused(metrics, KNOWN.metrics)) return ALL_REFUSED;
  const stale = METRIC_COLUMNS.flatMap((count) => uncarriedValue(metrics[count]) ?? []).at(0);
  if (stale !== undefined) return `${UNCARRIED_COUNT}: ${stale}`;

  if (METRIC_COLUMNS.every((count) => metrics[count] === undefined || metrics[count] === 0)) {
    return ALL_ZERO;
  }
  if (metrics.input_tokens === undefined || metrics.output_tokens === undefined) return BOTH_COUNTS;

  const cached = (metrics.cache_read_tokens ?? 0) + (metrics.cache_write_tokens ?? 0);
  if (metrics.input_tokens < cached) return NEGATIVE_INPUT;

  return metrics.output_tokens < (metrics.reasoning_tokens ?? 0) ? NEGATIVE_OUTPUT : undefined;
}

// The counts the store writes as columns: a zero cache, reasoning, or cost count reads back as absent, so an
// explicit zero is refused by path; a record the columns cannot hold as given goes whole. The usage a row carried
// is written back as read while the step's carried counts are what it reads as (metricsAsRecorded, the writer's
// rule too), so only the keys with no column and the zeros are named then.
function knownMetrics(out: Out, step: Step, at: FieldKey[]): void {
  const metrics = step.metrics;
  if (metrics === undefined) return;

  const stale = METRIC_COLUMNS.some((count) => uncarriedValue(metrics[count]) !== undefined);
  const whole = metricsAsRecorded(step) && !stale ? undefined : metricsWhole(metrics);
  if (whole !== undefined) {
    refuseField(out, [...at, "metrics"], whole);
    return;
  }

  knownRecord(out, metrics, [...at, "metrics"], known(KNOWN.metrics));
  for (const count of ZERO_AS_ABSENT) {
    if (metrics[count] === 0) refuseField(out, [...at, "metrics", count], ZERO_COUNT);
  }
}

// Whether the pass has named a field at or under a path.
function namedUnder(out: Out, at: FieldKey[]): boolean {
  return out.some((field) => pathUnder(field.path, at));
}

// The name the message row would spell for a step's model, or the agent's where the step's is nameless or
// absent, since a nameless model goes whole: a step left with neither has no row, which no path names, so the
// writer's own error says so, once the pass names nothing under the step's model or the agent's (namedUnder): a
// nameless agent model or an empty provider goes by its path first, and the pass after the drop resolves what is
// left or says so.
function requireModel(step: Step, agent: ModelMetadata | undefined, at: FieldKey[]): void {
  // A model the walk refuses whole (a name the store would give back changed) is as absent as none.
  const standing = (model: ModelMetadata | undefined): ModelMetadata | undefined =>
    (uncarriedValue(model?.name) ?? uncarriedValue(model?.provider)) ? undefined : model;
  const spelled = (model: ModelMetadata | undefined): string | undefined =>
    model?.name === undefined || model.name === "" ? undefined : model.name;
  const own = standing(step.model);
  const fallback = standing(agent);
  const name = spelled(own) ?? spelled(fallback);
  const given = own?.name ?? fallback?.name;
  // The holder the name came from: the step, or the agent where the step names none and the agent some.
  const holder =
    own?.name === undefined && fallback?.name !== undefined
      ? fieldPath(...at.slice(0, -2), "agent")
      : fieldPath(...at);
  // A provider comes from the step, else the agent's model, which the writer resolves where it names none; a step
  // with neither has no row, so the spelling's own error says so (modelSpelling), the one refusal the writer shares.
  const provider = (model: ModelMetadata | undefined): string | undefined =>
    model?.provider === "" ? undefined : model?.provider;
  modelSpelling(name === undefined ? given : name, provider(own) ?? provider(fallback), holder);
}

// A response's own fields: its keys, its model, an agent name the store gives back as given, and a content with
// parts in it (the reader gives a message with no parts no content at all); its stop reason is judged once its
// calls are (knownStopReason).
function knownResponseFields(out: Out, step: Step, at: FieldKey[]): void {
  knownRecord(out, step, at, known(KNOWN.agentStep, RECORD_ONLY));
  knownModel(out, step.model, [...at, "model"]);
  if (step.content !== undefined && step.content.length === 0) {
    refuseField(out, [...at, "content"], EMPTY_CONTENT);
  }
}

// A response's stop reason among the store's finishes, judged on the calls that stand (`call`): a response whose
// calls all go stopped with none, so its `completed` spells as stop; a word the store holds no finish for, or
// whose finish would read back as another word, goes by its path.
function knownStopReason(out: Out, step: Step, at: FieldKey[], call: boolean): void {
  if (step.stop_reason === undefined) return;

  const spelled = spellingOf(step.stop_reason, call);
  switch (spelled.kind) {
    case "finish":
      return;
    case "refused":
      refuseField(out, [...at, "stop_reason"], spelled.refused);
      return;
    case "readsBack":
      refuseReadBack(out, [...at, "stop_reason"], spelled.readsBackAs, spelled.sentence);
      return;
    default:
      spelled satisfies never;
  }
}

// The store places a call by the part that names it, a call no part names after the content: a marker naming no
// action of the step, a call out of its markers' order, and a call with no text result go whole by their paths,
// and nothing under them is named; a list every call of which goes, or one given empty, goes whole, since the
// reader gives no empty list back.
function knownAgentStep(
  out: Out,
  step: Step,
  at: FieldKey[],
  blobs: Blobs,
  agent: ModelMetadata | undefined,
): void {
  knownResponseFields(out, step, at);
  if (
    !namedUnder(out, [...at, "model"]) &&
    !namedUnder(out, [...at.slice(0, -2), "agent", "model"])
  ) {
    requireModel(step, agent, at);
  }
  const misordered = misorderedCalls(step);
  knownMarkers(out, step, at, blobs, misordered);
  const actions = step.actions ?? [];
  const fates = actions.map((action) => callWhole(action, misordered));
  knownStopReason(
    out,
    step,
    at,
    fates.some((fate) => fate === undefined),
  );
  if (step.actions !== undefined && fates.every((fate) => fate !== undefined)) {
    const folded = fates.map((fate, index) => `actions[${index}]: ${fate}`);
    refuseField(
      out,
      [...at, "actions"],
      fates.length === 0 ? EMPTY_ACTIONS : [ALL_CALLS_GO, ...folded].join("; "),
    );
  } else {
    for (const [index, action] of actions.entries()) {
      const fate = fates[index];
      if (fate === undefined) knownAction(out, action, [...at, "actions", index]);
      else refuseField(out, [...at, "actions", index], fate);
    }
  }
  if (step.error !== undefined) knownError(out, step.error, [...at, "error"]);
  knownMetrics(out, step, at);
}

// Whether the compaction's trigger is a reason the store lacks.
function triggerGoes(step: Step): boolean {
  const trigger = step.compaction?.trigger;
  const reasons: readonly string[] = COMPACTION_REASONS;

  return trigger !== undefined && !reasons.includes(trigger);
}

// The compaction record's own keys and its trigger among the store's reasons (its row's state word is the record
// schema's).
function knownCompaction(out: Out, step: Step, at: FieldKey[]): void {
  knownRecord(out, step.compaction ?? {}, [...at, "compaction"], known(KNOWN.compaction));
  if (triggerGoes(step)) refuseField(out, [...at, "compaction", "trigger"], STORE_REASONS);
}

// Why a key of the compaction as given goes, or nothing: a summary the store would give back changed, a trigger
// outside the store's reasons, an extensions map (empty, which no store carries; under verbatim's namespace,
// which the reader writes nothing under here; under another's, which it never writes), or a field with no row.
function compactionKeyGoes(
  step: Step,
  key: string,
  staleSummary: string | undefined,
): string | undefined {
  const compaction = step.compaction ?? {};
  if (key === "summary") return staleSummary;
  if (key === "trigger") return triggerGoes(step) ? STORE_REASONS : undefined;
  if (key === "extensions") {
    const namespaces = isJsonObject(compaction.extensions)
      ? Object.keys(compaction.extensions)
      : [];
    if (namespaces.length === 0) return EMPTY_EXTENSIONS;

    return namespaces.includes(VERBATIM_EXTENSION_NAMESPACE)
      ? UNWRITTEN_NAMESPACE
      : OTHER_NAMESPACE;
  }

  return NO_FIELD;
}

// Why a compaction step goes whole past its outcome, or nothing: a failed one whose error has no row; a key the
// store lacks goes by its path, but a compaction every given key of which goes would empty under the fold, and a
// system step without one has no row, so the step goes whole on the one pass; one given empty stands, its trigger
// the store's own.
function compactionWhole(
  given: Step,
  outcome: ReturnType<typeof compactionOutcomeOf>,
  at: FieldKey[],
  staleSummary: string | undefined,
): string | undefined {
  const gone = given.error === undefined ? undefined : errorGone(given.error, [...at, "error"]);
  if (outcome === "failed" && gone !== undefined) return `${NO_ERROR_LEFT}; error: ${gone}`;
  const keys = Object.keys(given.compaction ?? {});
  const fates = keys.map((key) => compactionKeyGoes(given, key, staleSummary));
  if (keys.length > 0 && fates.every((fate) => fate !== undefined)) {
    const folded = keys.map((key, index) => `compaction.${key}: ${fates[index]}`);

    return [NO_COMPACTION_LEFT, ...folded].join("; ");
  }

  return undefined;
}

// A compaction row holds its summary (a running one the summary so far), or its error when it failed: a step
// with neither goes whole, as does a failed one whose error has no row, and an error beside a summary goes by
// itself; a running one holds no usage, judged on the state the summary leaves once that error goes. Nothing is
// named under a step refused whole.
function knownCompactionStep(out: Out, given: Step, at: FieldKey[]): void {
  // A summary the store would give back changed is judged as absent: it goes by its path where the error stays
  // and takes the step where nothing would be left.
  const staleSummary = uncarriedValue(given.compaction?.summary);
  const { summary: _stale, ...bare } = given.compaction ?? {};
  const step = staleSummary === undefined ? given : { ...given, compaction: bare };
  const outcome = compactionOutcomeOf(step, fieldPath(...at));
  if (isRefused(outcome) && outcome.path === fieldPath(...at)) {
    out.push({ path: outcome.path, why: staleSummary ?? outcome.detail });
    return;
  }

  const whole = compactionWhole(given, outcome, at, staleSummary);
  if (whole !== undefined) {
    refuseField(out, at, whole);
    return;
  }
  if (staleSummary !== undefined) refuseField(out, [...at, "compaction", "summary"], staleSummary);

  knownRecord(out, step, at, known(KNOWN.compactionStep, RECORD_ONLY));
  knownCompaction(out, step, at);
  if (isRefused(outcome)) out.push({ path: outcome.path, why: outcome.detail });
  else if (step.error !== undefined) knownError(out, step.error, [...at, "error"]);
  // An error beside a summary goes, so the summary's own state is what the row takes.
  const settled = isRefused(outcome) ? summaryOutcome(step) : outcome;
  if (settled === "running" && step.metrics !== undefined) {
    refuseField(out, [...at, "metrics"], RUNNING_USAGE);
  } else {
    knownMetrics(out, step, at);
  }
}

// A user step is checked as one text with its attachments, an agent step as text, markers, and data parts with
// every call named by a marker, and a compaction step as its summary or its error; a system step with no
// compaction has no row and goes whole, and another step's compaction goes by itself, the step then held to its
// own kind, unless that refuses the step whole, which takes the compaction with it.
function knownStep(
  out: Out,
  step: Step,
  at: FieldKey[],
  blobs: Blobs,
  agent: ModelMetadata | undefined,
): void {
  const kind = stepKindOf(step, fieldPath(...at));
  if (isRefused(kind)) {
    if (step.source === "system") {
      out.push({ path: kind.path, why: kind.detail });
      return;
    }

    const { compaction: _refused, ...rest } = step;
    // The one list stays shared, so a rule reading what the pass named (namedUnder) sees the header's fields; the
    // compaction's refusal goes before the step's own, unless the step went whole, which took it along.
    const before = out.length;
    knownStep(out, rest, at, blobs, agent);
    if (!out.slice(before).some((field) => field.path === fieldPath(...at))) {
      out.splice(before, 0, { path: kind.path, why: kind.detail });
    }
    return;
  }

  if (kind === "user") knownUserStep(out, step, at, blobs);
  else if (kind === "agent") knownAgentStep(out, step, at, blobs, agent);
  else knownCompactionStep(out, step, at);
}

// The store names the harness itself and the version that wrote the row, and gives a session one directory, which
// the placement decides.
// The header payload's harness value: the reader's record of its name and the row's version, both required (the
// shared harness mark rule), else the harness goes whole.
const HARNESS_WORDS = { value: HARNESS_RECORD, shape: HARNESS_SHAPE, key: HARNESS_KEY_GOES };

function knownHeader(out: Out, header: Trajectory, at: FieldKey[]): void {
  knownRecord(out, header, at, {
    ...known(KNOWN.trajectory, HEADER_PAYLOAD),
    marks: [{ kind: "harness", name: HARNESS_NAME, words: HARNESS_WORDS }],
  });
  knownRecord(out, header.agent, [...at, "agent"], known(KNOWN.agent));
  knownModel(out, header.agent.model, [...at, "agent", "model"]);
  for (const [index, environment] of (header.environments ?? []).entries()) {
    if (index > 0) refuseField(out, [...at, "environments", index], ONE_DIRECTORY);
    else knownRecord(out, environment, [...at, "environments", index], known(KNOWN.environment));
  }
}

// The root's row is the session's, and its title column takes the session record's title first (the reader gives
// the column back on the record and on the root alike), so a root title beside another on the record has no
// column and goes by its path; with no title on the record the root's fills the column.
function checkSessionTitle(out: Out, document: AtifTrajectory, root: number): void {
  // A record title the column would not give back (the store's one string rule) is the encoding rule's, and
  // fills nothing.
  const record = storeSession(document)?.session.title;
  const own = document.trajectories[root]?.trajectory.title;
  const carried = record !== undefined && uncarriedValue(record) === undefined;
  if (carried && own !== undefined && own !== record) {
    refuseField(out, [...trajectoryKeys(document, root), "title"], ONE_TITLE);
  }
}

// The record kind the reader hangs on a step: a user, an assistant, or a compaction row's; none for a system step
// with no compaction, which has no row and goes whole.
function stepRecordKind(step: Step): RecordKind | undefined {
  if (step.source === "system") return step.compaction === undefined ? undefined : "compaction";

  return step.source === "user" ? "user" : "assistant";
}

// The record kind the reader hangs on a part: a text or a reasoning row's; none on a marker or an attachment,
// whose rows the reader keeps on the action and the step.
function partRecordKind(part: ContentPart): RecordKind | undefined {
  if (part.type === "text") return "text";

  return part.type === "data" ? "reasoning" : undefined;
}

// A retained record held to the schema the reader emits for its kind: one that fails is refused whole at its path,
// the schema's deepest error the reason, as is one on an owner the reader keeps no record on.
function refuseRecord(
  out: Out,
  kind: RecordKind | undefined,
  owner: Step | Trajectory | Action | ContentPart,
  at: FieldKey[],
): void {
  heldRecord(out, owner, at, {
    at: "record",
    present: "own",
    strip: "none",
    held: (record) => {
      const fault = kind === undefined ? NO_RECORD_OF_KIND : recordFault(kind, record);

      return fault === undefined ? { kind: "record", record } : { kind: "fault", fault };
    },
  });
}

// A step's own record by its kind, and those of its parts and calls (the reader keeps part records on an agent
// step alone; a payload elsewhere goes whole, knownRecord); a step with no row has nothing to hold.
function refuseStepRecords(out: Out, step: Step, at: FieldKey[]): void {
  const kind = stepRecordKind(step);
  if (kind === undefined) return;

  refuseRecord(out, kind, step, at);
  for (const [index, part] of (step.content ?? []).entries()) {
    if (kind === "assistant")
      refuseRecord(out, partRecordKind(part), part, [...at, "content", index]);
  }
  for (const [index, action] of (step.actions ?? []).entries()) {
    refuseRecord(out, "tool", action, [...at, "actions", index]);
  }
}

// Every retained record of the trajectories the reader walks, before anything dereferences one: the header's,
// each step's by its kind, and those of its parts and calls.
function refuseRecords(out: Out, document: AtifTrajectory, walked: ReadonlySet<number>): void {
  for (const [index, entry] of document.trajectories.entries()) {
    if (!walked.has(index)) continue;

    const at = trajectoryKeys(document, index);
    refuseRecord(out, "session", entry.trajectory, at);
    for (const [position, step] of entry.steps.entries()) {
      refuseStepRecords(out, step, [...at, "steps", position]);
    }
  }
}

/** The root's position, the positions the reader walks from it and their ids, and the positions whose id the store cannot spell. */
interface Reach {
  readonly root: number;
  readonly walked: ReadonlySet<number>;
  readonly walkedIds: ReadonlySet<string>;
  readonly unspelled: ReadonlySet<number>;
}

/** A trajectory record at its position in the document. */
type Placed = readonly [index: number, entry: TrajectoryWithSteps];

// The records the reader walks, by position: the root and every session under it through their parent ids, each
// id once, since the store keys a session by it, and none under an id the store would not keep (the id column
// gives a lone surrogate back replaced, and every child names its parent by it).
export function reachable(document: AtifTrajectory): Reach {
  const root = rootIndex(document);
  const unspelled = unspelledIds(document, HARNESS_NAME, document.trajectories.keys());
  const spelled = [...document.trajectories.entries()].filter(([index]) => !unspelled.has(index));
  const byParent = Map.groupBy(spelled, ([, entry]) => entry.trajectory.parent_trajectory_id);
  const walked = new Set<number>();
  const walkedIds = new Set<string>();
  visit<Placed>([root, rootTrajectory(document)], {
    getChildren: ([, entry]) => byParent.get(entry.trajectory_id) ?? [],
    reuseIndexPath: true,
    onEnter: ([index, entry]) => {
      if (walkedIds.has(entry.trajectory_id)) return "skip";

      walkedIds.add(entry.trajectory_id);
      walked.add(index);

      return undefined;
    },
  });

  return { root, walked, walkedIds, unspelled };
}

// The store keys a message row by its id and brands it with msg_ (2.7.0); the ids a trajectory's records name
// (a step's, its idle rows', the header's leading idle rows') are the ones the writer inserts, in its order
// (recordedMessageIds), so one another row already carries, or one opening otherwise, is refused by its path (an
// edited id is a document edit; without it the writer mints one); a step refused whole gets nothing named beneath,
// and a row already refused by its path (heldSwitches, before this pass) reserves no id.
function knownMessageIds(out: Out, document: AtifTrajectory, walked: ReadonlySet<number>): void {
  const skip = skipNamed(out, document);
  const seen = new Set<string>();
  for (const [index, entry] of document.trajectories.entries()) {
    if (!walked.has(index)) continue;

    const at = trajectoryKeys(document, index);
    for (const { id, keys } of recordedMessageIds(entry)) {
      if (namedAt(skip, document, at, keys)) continue;

      const why = idFault(id, seen);
      if (why !== undefined) refuseField(out, [...at, ...keys], why);
      seen.add(id);
    }
  }
}

// Why a recorded message id is refused: one off the store's brand, or one a row already seen carries; nothing otherwise.
function idFault(id: string, seen: ReadonlySet<string>): string | undefined {
  if (!id.startsWith(MESSAGE_ID_PREFIX)) return MESSAGE_ID_FORM;

  return seen.has(id) ? DUPLICATE_MESSAGE_ID : undefined;
}

// Whether keys from the trajectory at `at` sit at or under a path the walk already named (the shared skipNamed,
// over the document's own keys): nothing is named beneath a step, a record, or a list refused whole, and a
// discarded row or list reserves no id.
function namedAt(
  skip: Skip,
  document: AtifTrajectory,
  at: readonly FieldKey[],
  keys: readonly FieldKey[],
): boolean {
  return skip(documentKeys(document, fieldPath(...at, ...keys)));
}

// One idle list's switched rows (`switched`, of its `rows`): each by its path, or a step's list whole where
// every row of it goes, with what took each row.
function refuseSwitchedList(
  out: Out,
  at: readonly FieldKey[],
  rows: readonly IdleEntry[],
  switched: readonly IdleEntry[],
): void {
  const [first] = switched;
  if (first === undefined) return;

  const list = first.keys.slice(0, -1);
  if (list[0] !== "steps" || switched.length < rows.length) {
    for (const { keys } of switched)
      refuseField(out, [...at, ...keys], `the row ${WITHIN_MODEL_SWITCH}`);
    return;
  }

  const taken = switched.map(
    ({ keys }) => `${fieldPath(keys.at(-1) as FieldKey)}: the row ${WITHIN_MODEL_SWITCH}`,
  );
  refuseField(out, [...at, ...list], `${IDLE_LIST_EMPTIED} (${taken.join("; ")})`);
}

// A model-switched row within one provider and model (switchesWithinModel) is refused by its path with the
// reader's reason, so the writer gives back nothing the reader refuses and `to` drops the row alone; a step's idle
// list every row of which so goes is named whole instead, since the reader gives a step its list only where a row
// stands (the header's leading list it writes empty); nothing is named beneath a step or a record refused whole.
function heldSwitches(out: Out, document: AtifTrajectory, walked: ReadonlySet<number>): void {
  const skip = skipNamed(out, document);
  for (const [index, entry] of document.trajectories.entries()) {
    if (!walked.has(index)) continue;

    const at = trajectoryKeys(document, index);
    const lists = Map.groupBy(idleRecords(entry), ({ keys }) => fieldPath(...keys.slice(0, -1)));
    for (const rows of lists.values()) {
      const switched = rows.filter(
        ({ record, keys }) =>
          record.type === "model-switched" &&
          switchesWithinModel(record) &&
          !namedAt(skip, document, at, keys),
      );
      refuseSwitchedList(out, at, rows, switched);
    }
  }
}

/** A part's holder in a step, with its keys: the part itself, or the action a marker names. */
interface PartHolder {
  readonly holder: ContentPart | Action;
  readonly at: readonly FieldKey[];
}

// The holder of each part of a step in content order, with its keys (partPlacements, the writer's resolution
// too): the part itself, or the action its marker names, once; a second marker naming it is the marker rule's,
// and a marker naming no action holds nothing.
function partHolders(step: Step, stepAt: readonly FieldKey[]): PartHolder[] {
  const named = new Set<number>();

  return partPlacements(step).flatMap((placed): PartHolder[] => {
    if (placed.part.type !== "action") {
      return [{ holder: placed.part, at: [...stepAt, "content", placed.slot] }];
    }
    if (placed.action === undefined || named.has(placed.call)) return [];

    named.add(placed.call);

    return [{ holder: placed.action, at: [...stepAt, "actions", placed.call] }];
  });
}

// The key a part record is placed by: its inline index where the reader read it inline, else its row's ordinal.
function placementKeyOf(record: JsonObject): string | undefined {
  if (INLINE_PART in record) return INLINE_PART;

  return "ordinal" in record ? "ordinal" : undefined;
}

// The holders among `holders` (a step's, in content order) whose record repeats a place an earlier one names.
function repeatedPlaces(holders: readonly PartHolder[]): PartHolder[] {
  const seen = new Set<string>();
  const repeated: PartHolder[] = [];
  for (const held of holders) {
    const record = partIdentityOf(held.holder);
    const key = placementKeyOf(record);
    if (key === undefined) continue;

    const named = `${key}:${JSON.stringify(record[key])}`;
    if (seen.has(named)) repeated.push(held);
    seen.add(named);
  }

  return repeated;
}

// Two part records of a response naming one place (a row's ordinal, an inline item's index) would come back
// renumbered in content order, so the later holder's record goes whole: its place alone would leave a record the
// reader never wrote. Set aside before the step rules, like a record out of shape, so the holder is judged as one
// placed afresh (an unfinished call then unanswered, a text's native unbound); a holder the step rules refuse
// later still reserved its place on this pass. A response's part records are the validated ones.
function knownPartPlaces(out: Out, document: AtifTrajectory, walked: ReadonlySet<number>): void {
  for (const [index, entry] of document.trajectories.entries()) {
    if (!walked.has(index)) continue;

    const at = trajectoryKeys(document, index);
    for (const [position, step] of entry.steps.entries()) {
      if (step.source !== "agent") continue;

      for (const held of repeatedPlaces(partHolders(step, [...at, "steps", position]))) {
        refuseField(out, [...held.at, ...RECORD_KEYS], REPEATED_PART_PLACE);
      }
    }
  }
}

// Why a record the reader would not walk goes whole: its id is not well formed, repeats a walked one, or hangs on
// nothing the reader walks (the root's own id is the writer's error before anything is named).
function unwalkedWhy(
  entry: TrajectoryWithSteps,
  index: number,
  { walkedIds, unspelled }: Reach,
): string {
  if (unspelled.has(index)) return UNSPELLED_ID;

  return walkedIds.has(entry.trajectory_id) ? DUPLICATE_ID : UNREACHABLE;
}

/**
 * Every field of the document the store has no home for, in document order: every retained record not of the
 * reader's shape, whole; the document's own records; each trajectory's header and steps, judged with the refused
 * records set aside; every record the reader would not walk from the root, whole; and every leaf the store's
 * JSON would give back changed, by its path.
 *
 * @throws {UnwritableDocumentError} the document holds no trajectory (the shared error); an agent step names no
 *   model and the trajectory names none (once the pass names nothing under either model), an attachment's blob
 *   does not hash to its digest, or the root's id is not well formed: the writer's own errors, which no path names
 */
export function unsupportedFields(
  given: AtifTrajectory,
  blobs: Blobs,
  configuration?: Configuration,
): UnsupportedField[] {
  return walkPass(given, blobs, configuration).fields;
}

/** One pass of the rules: the fields named, and the document as the pass resolved it (the providers the writer resolves), the one the admission reads where the pass names nothing. */
interface WalkPass {
  readonly fields: UnsupportedField[];
  readonly resolved: AtifTrajectory;
}

function walkPass(given: AtifTrajectory, blobs: Blobs, configuration?: Configuration): WalkPass {
  const out: Out = [];
  const reach = reachable(given);
  const { root, walked } = reach;
  refuseRecords(out, given, walked);
  // A record refused whole is no record for the rest of the walk: it is set aside as named, so its owner renders
  // from the ATIF as one from elsewhere and what else sits under the namespace is walked on this pass; a record
  // is a key, never a list element, so every path keeps its place. A record repeating another's place is set
  // aside the same way, once the records out of shape (which reserve none) are gone.
  const shaped = withoutFields(
    given,
    out.map((field) => field.path),
  );
  const places: Out = [];
  knownPartPlaces(places, shaped, walked);
  out.push(...places);
  const named = withoutFields(
    shaped,
    places.map((field) => field.path),
  );
  // The providers the writer resolves (withProvider), over the walked trajectories alone: a model no entry lists
  // is the writer's own error before anything is named, as a nameless model is.
  const document = withProvider({ trajectory: named, blobs }, configuration, (index) =>
    walked.has(index),
  ).trajectory;
  for (const [index, entry] of document.trajectories.entries()) {
    const at = trajectoryKeys(document, index);
    if (!walked.has(index)) {
      refuseField(out, ["trajectories", index], unwalkedWhy(entry, index, reach));
      continue;
    }

    knownHeader(out, entry.trajectory, at);
    if (index === root && entry.trajectory.parent_trajectory_id !== undefined) {
      refuseField(out, [...at, "parent_trajectory_id"], ROOT_WITH_PARENT);
    }
    for (const [position, step] of entry.steps.entries()) {
      knownStep(out, step, [...at, "steps", position], blobs, entry.trajectory.agent.model);
    }
  }
  heldSwitches(out, document, walked);
  knownMessageIds(out, document, walked);
  checkSessionTitle(out, document, root);
  refuseDocumentRecords(out, document, { session: ["title"] });
  // The leaf check runs on the document as given, the records already named skipped, so a reason says what was
  // given (a record set aside is no empty payload).
  refuseEncoding(out, given, ENCODING);
  refuseDerived(out, document);

  // A field named under a record refused whole goes with it, its reason folded into the record's (the shared
  // fold), so the walk's one pass names each place once.
  return { fields: withoutDescendants(document, out), resolved: document };
}

/** One pass of the walk: the fields it names, and the document as admitted (session/admitted.ts), settled by the contract's admit on the pass that names none (session/write.ts admitted). */
export type Admission = WalkResult<AdmittedDocument>;

// A shape the rules refuse, met on the pass that named nothing: the walk's own invariant, never a reader's guard.
function unreachable(what: string, at: readonly FieldKey[], why: string): never {
  throw new Error(
    `the ${HARNESS_NAME} walk admitted ${fieldPath(...at)} and ${what} its rules refuse: ${why}`,
  );
}

function held<T>(result: T | Refused, what: string, at: readonly FieldKey[]): T {
  if (isRefused(result)) unreachable(what, at, result.detail);

  return result;
}

function heldError(error: ErrorInfo | undefined, at: readonly FieldKey[]): ToolError | undefined {
  if (error === undefined) return undefined;

  return held(storedErrorOf(error, fieldPath(...at)), "an error", at);
}

// A call's result as the store holds it: its texts, which are all the rules leave of it.
function heldOutput(action: Action, at: readonly FieldKey[]): readonly TextPart[] | undefined {
  return action.output?.map((part, index): TextPart => {
    if (part.type !== "text") unreachable("a result part", [...at, "output", index], TEXT_RESULTS);

    return { type: "text", text: part.text };
  });
}

// A call as its row writes it: failed by an error the store holds, completed by its texts, else unanswered in
// the unfinished state the store read it in.
function admittedCall(action: Action, at: readonly FieldKey[]): AdmittedCall {
  const error = heldError(action.error, [...at, "error"]);
  const output = heldOutput(action, at);
  let outcome: CallOutcome;
  if (error !== undefined) {
    outcome =
      output === undefined
        ? { kind: "failed", status: "error", error }
        : { kind: "failed", status: "error", error, output };
  } else if (output === undefined) {
    const status = unfinishedAs(storedToolState(action)) ?? unreachable("a call", at, UNANSWERED);
    outcome = { kind: "unanswered", status };
  } else {
    outcome = { kind: "completed", status: "completed", output };
  }

  return { action, outcome };
}

// A reasoning row's text and native replay data as the rules admitted them (knownData).
function admittedReasoning(
  part: DataPart,
  here: readonly FieldKey[],
): Pick<AdmittedReasoning, "text" | "native"> {
  const { data } = part;
  if (data.type !== "reasoning" || typeof data.text !== "string") {
    unreachable("a data part", here, DATA_UNION);
  }
  if (data.native !== undefined && !isJsonObject(data.native)) {
    unreachable("a reasoning row's native data", [...here, "data", "native"], NATIVE_OBJECT);
  }

  return { text: data.text, native: data.native };
}

// A response's parts in the rows' order (partPlacements): each text, reasoning row, and marker with the call it
// names, typed as the rules admitted them.
function admittedParts(step: Step, at: readonly FieldKey[]): AdmittedPart[] {
  return partPlacements(step).map((placed): AdmittedPart => {
    const { part, slot, identity } = placed;
    const here = [...at, "content", slot];
    if (part.type === "text") return { kind: "text", part, slot, identity };
    if (part.type === "data") {
      return { kind: "reasoning", part, ...admittedReasoning(part, here), slot, identity };
    }
    if (part.type !== "action") {
      unreachable("a part", here, `a ${part.type} part has no row in an agent step`);
    }
    if (placed.action === undefined) unreachable("a marker", here, absentAction(part.action_id));

    const call = admittedCall(placed.action, [...at, "actions", placed.call]);

    return { kind: "call", part, slot, identity, call };
  });
}

// A person's attachments with the record each takes (attachmentPlacements) and its bytes from the blobs.
function admittedAttachments(
  step: Step,
  blobs: Blobs,
  at: readonly FieldKey[],
): AdmittedAttachment[] {
  return attachmentPlacements(step).map(({ part, slot, kept }) => {
    const { digest } = part.source;
    const bytes = digest === undefined ? undefined : blobs.get(digest);
    if (bytes === undefined) {
      unreachable(
        "an attachment",
        [...at, "content", slot],
        digest === undefined ? NO_DIGEST : NO_BLOB,
      );
    }

    return { part, slot, kept, bytes };
  });
}

// The finish the table spells for a response's stop reason (harness/end-state.ts), none where the step names
// none: the spelling a rendered row takes; a row whose recorded finish still reads as the reason keeps its own
// (write.ts).
function spelledFinish(step: Step, at: readonly FieldKey[]): string | undefined {
  if (step.stop_reason === undefined) return undefined;

  const spelled = spellingOf(step.stop_reason, withCalls(step));
  if (spelled.kind !== "finish") {
    unreachable("a stop reason", [...at, "stop_reason"], `it spells no finish (${spelled.kind})`);
  }

  return spelled.finish;
}

// A compaction's state as the rules admitted it: failed with the error the store holds (the one it has where the
// summary is none), else running or completed with its summary.
function admittedCompaction(step: Step, at: readonly FieldKey[]): CompactionState {
  const outcome = held(compactionOutcomeOf(step, fieldPath(...at)), "a compaction", at);
  if (outcome === "failed") {
    const error = heldError(step.error, [...at, "error"]);
    if (error === undefined) unreachable("a failed compaction", at, NO_ERROR_LEFT);

    return { outcome, error };
  }

  const summary = step.compaction?.summary;
  if (summary === undefined) unreachable("a compaction", at, "it holds no summary");

  return { outcome, summary };
}

// A step as the row it becomes, with what the rules settled of it: the record the reader kept (empty for a step
// from elsewhere), and per kind its attachments, its model, error, finish and parts, or its state.
function admittedStep(
  step: Step,
  at: readonly FieldKey[],
  blobs: Blobs,
  session: AdmittedSession["model"],
): AdmittedStep {
  const record = verbatimExtension("step", step)?.record ?? {};
  const kind = held(stepKindOf(step, fieldPath(...at)), "a step", at);
  switch (kind) {
    case "user":
      return { kind, step, record, attachments: admittedAttachments(step, blobs, at) };
    case "agent":
      return {
        kind,
        step,
        record,
        model: responseModel(step, session, fieldPath(...at), record.model),
        error: heldError(step.error, [...at, "error"]),
        spelledFinish: spelledFinish(step, at),
        parts: admittedParts(step, at),
      };
    case "compaction":
      return { kind, step, record, ...admittedCompaction(step, at) };
    default:
      return kind satisfies never;
  }
}

// A session as its row and its steps' rows take it: the agent's model as the session row spells it (the one
// every response naming none takes), and each step admitted under it.
function admittedSession(
  document: AtifTrajectory,
  entry: TrajectoryWithSteps,
  index: number,
  blobs: Blobs,
): AdmittedSession {
  const at = trajectoryKeys(document, index);
  const agent = entry.trajectory.agent.model;
  const model =
    agent === undefined
      ? undefined
      : modelSpelling(agent.name, agent.provider, fieldPath(...at, "agent"));
  const steps = entry.steps.map((step, position) =>
    admittedStep(step, [...at, "steps", position], blobs, model),
  );

  return { entry, index, model, steps };
}

// The document on the pass that names nothing, every session of it admitted (the rules refused every record the
// reader would not walk, so each one left is a session the writer writes).
function admittedOf(document: AtifTrajectory, blobs: Blobs): AdmittedDocument {
  const sessions = document.trajectories.map((entry, index) =>
    admittedSession(document, entry, index, blobs),
  );
  const rootAt = rootIndex(document);
  const root = sessions[rootAt] ?? unreachable("the root", ["trajectories", rootAt], UNREACHABLE);

  return { root, sessions };
}

/**
 * One pass of the store's walk over the document and its blobs: every field it names (unsupportedFields), and
 * the document as admitted, the one shape the rows and the derivation build from, settled only on the pass that
 * names none.
 *
 * @throws as `unsupportedFields`; `settle` as the rows' own spelling (a session model the store holds no row for)
 */
export function admission(
  document: AtifTrajectory,
  blobs: Blobs,
  configuration?: Configuration,
): Admission {
  const { fields, resolved } = walkPass(document, blobs, configuration);

  // The rules' own resolution is the rows': the providers the writer resolves, read once, settled where the pass
  // names nothing.
  return { fields, settle: () => admittedOf(resolved, blobs) };
}

/** The store's walk: this plug-in's rules over the document and its blobs, the providers resolved under the user home's configuration (the launch and the derive read the same). */
export const walk: SessionWalk = (document, target) =>
  unsupportedFields(document.trajectory, document.blobs, configurationOf(target.userHome));
