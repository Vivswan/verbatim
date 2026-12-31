// The claude-code walk over a step: its retained records (held to the shape the reader wrote, else set aside), its
// parts and their payloads, its calls and their results, its model and metrics, and the turn and response content
// rules, ending in `checkStep`; the trajectory, header, environment and link rules, and the walk's entry, stay in
// unsupported.ts. Every path named is one the CLI can drop, and none under a record refused whole.

import { isDeepStrictEqual } from "node:util";
import { difference, isEmptyObject, omit, pick, takeWhile } from "es-toolkit";
import type { Blobs } from "../../../atif/document/blobs.ts";
import { appendedMarkers } from "../../../atif/document/model.ts";
import type {
  Action,
  ActionPart,
  ContentPart,
  MediaPart,
  Step,
  Trajectory,
} from "../../../atif/document/records.ts";
import { verbatimExtension } from "../../../atif/document/records.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import {
  type FieldKey,
  fieldKeys,
  fieldPath,
  pathUnder,
  strictlyUnder,
} from "../../contract/paths.ts";
import {
  allRefused,
  refuseField,
  refuseKeys,
  refuseNamespaceKeys,
  refuseNamespaces,
  refuseWhole,
  type UnsupportedField,
} from "../../contract/walk.ts";
import { readsBackAs } from "../harness/end-state.ts";
import {
  type Attachment,
  type Block,
  COMPACT_SUMMARY_KIND,
  META_KIND,
  NAMESPACE_KEYS,
  type RenderedFragment,
  type RowEntry,
  type RowRecord,
  type RowTail,
  type StoreRow,
  SYNTHETIC_KIND,
  SYNTHETIC_MODEL,
  type TrajectoryRecord,
} from "../harness/records.ts";
import {
  BUILT_KEYS,
  type FragmentSlot,
  fitsFragments,
  fragmentSlots,
  injectedKindOf,
  injectedOf,
  partKindOf,
} from "../store/parts.ts";
import {
  type AnsweredCall,
  callIdsOf,
  isNoticeStep,
  noticePlace,
  partRecordFault,
  type RecordKind,
  type ResultConflict,
  type ResultPlan,
  recordedBlocksOf,
  recordFault,
  recordKeys,
  resultPlan,
  rowKindOf,
  stepGroups,
  TAIL_RECORD,
  trajectoryRecordFault,
  turnRowOf,
} from "../store/retained.ts";
import { faultOf } from "../store/schema.ts";
import {
  DUPLICATE_ROWS,
  type FileUuids,
  REFUSED_STEP,
  type ResultStanding,
  type StepJudgment,
} from "./identities.ts";
import {
  ACTION_ORDER,
  ALL_REFUSED,
  BARE_BLOCK,
  BELOW_CACHE,
  BLOB_SIZE,
  BLOCK_TEXT_EXTRAS,
  BOUNDARY_COUNTS,
  BOUNDARY_FIELDS,
  BOUNDARY_ONLY,
  BUILT_KEY,
  CACHE_COUNTS,
  COUNTS_MISSING,
  EMPTY_ARGUMENTS,
  EMPTY_EXTRAS,
  EMPTY_LIST,
  EMPTY_REASONING,
  type EndSource,
  FALSE_FLAG,
  KEPT,
  LAYOUT_UNFILLED,
  MARK_NOT_CARRIED,
  NAMELESS_MODEL,
  NAMESPACE,
  NAMESPACE_KEY,
  NO_ACTION,
  NO_BLOB,
  NO_BLOCK,
  NO_BLOCK_LEFT,
  NO_DIGEST,
  NO_FIELD,
  NOT_HARNESS,
  NOTICE_BEHIND,
  NOTICE_ONLY,
  NOTICE_TEXT,
  ONE_ROW_END,
  ONE_TIME,
  OUTPUT_MARKER,
  type Out,
  PART_PAYLOADS,
  RECORD_ENCODING,
  RECORDED_USAGE,
  RENDERED_UNFILLED,
  RESPONSE_ONLY,
  RESULT_BLOCK,
  RESULT_CONTENT,
  RESULT_END,
  RESULT_FIELDS,
  RESULT_LATE,
  RESULT_LINE,
  RESULT_PLACED,
  RESULT_ROW_OPENING,
  RESULT_SHARED_END,
  RESULT_STRAY,
  RESULT_UNHELD,
  readsBackReason,
  SECOND_MARKER,
  SOURCE_EXTRAS,
  STRING_FRAGMENT,
  SUMMARY_ROW_UNWRITTEN,
  type Surviving,
  SYNTHETIC_EMPTY,
  SYNTHETIC_RESPONSE,
  TAIL_BEHIND,
  TAIL_EMPTY,
  TAIL_NOT_TURN,
  TAIL_OFF_SHAPE,
  TAIL_PAST,
  TAIL_RESULT_PART,
  TAIL_SOURCE,
  TAIL_TIME,
  TAIL_UNHELD,
  TAIL_WITH_RECORD,
  TEXT_EXTRAS_TYPE,
  TYPELESS_DATA,
  UNANSWERED_RESULT,
  UNRENDERED,
  UNWRITTEN_RECORD,
  USAGE_COUNTS,
  WRITTEN_HOLDERS,
  ZERO_COUNT,
  ZERO_COUNTS,
} from "./walk-reasons.ts";

function recordKindOf(step: Step): RecordKind {
  if (step.source === "agent") return "response";
  if (step.source === "user") return "person";

  return step.compaction === undefined ? "harness" : "compaction";
}

/** Every leaf the shared encoding check names on the document as given, by its path. */
export type Faults = ReadonlyMap<string, string>;

/**
 * What one walk carries beside the document: the bytes its media parts name, the encoding's findings, and for
 * the file under judgment the uuids its rows have taken and the sidechain's id its rows carry (none on the main
 * trajectory).
 */
export interface Walk {
  readonly blobs: Blobs;
  readonly faults: Faults;
  readonly uuids: FileUuids;
  readonly agentId: string | undefined;
  /** The plan of each response's results (resultPlan) by the step's path, kept for the header check after the steps. */
  readonly plans: Map<string, ResultPlan>;
  /** The records decided gone before the walk, by path, with why (the carried-answers rule, unsupported.ts): each is refused where the walk first reads it, so every rule after sees it gone. */
  readonly verdicts: ReadonlyMap<string, string>;
}

// Whether the reader writes verbatim's namespace at a holder (its keys from `trajectories` down), so a payload
// anywhere else is the shared rule's to refuse at the namespace.
export function writesNamespace(holder: readonly FieldKey[]): boolean {
  const shape = holder
    .slice(2)
    .map((key) => (typeof key === "number" ? "#" : key))
    .join(".");

  return WRITTEN_HOLDERS.has(shape);
}

// A key under verbatim's namespace past the ones the reader writes there has no row to go to (the shared rule);
// an empty payload is the shared leaf walk's to name.
export const NAMESPACE_WORDS = { key: NAMESPACE_KEY };

// Why a retained record at `recordAt` goes whole: a fault in its shape, else a leaf of its own the encoding would
// change, named here so the leaf check never names one under a record that stands.
function recordRefusal(
  fault: string | undefined,
  recordAt: readonly FieldKey[],
  faults: Faults,
): string | undefined {
  if (fault !== undefined)
    return `the retained record is not the shape the reader wrote (${fault})`;

  const prefix = fieldPath(...recordAt);
  for (const [path, why] of faults) {
    if (strictlyUnder(fieldKeys(path), recordAt)) {
      return `${RECORD_ENCODING} (${path.slice(prefix.length + 1)}: ${why})`;
    }
  }

  return undefined;
}

// A step's or a call's retained record as the writer may trust it: the record as read, or nothing once it was
// refused whole (decided gone before the walk, out of shape, or failing the rule `also` holds it to), the step
// then written fresh from the ATIF.
function retained(
  out: Out,
  record: unknown,
  kind: RecordKind,
  at: readonly FieldKey[],
  walk: Walk,
  also?: (record: RowRecord) => string | undefined,
): RowRecord | undefined {
  if (record === undefined) return undefined;

  const { faults, agentId } = walk;
  const why =
    walk.verdicts.get(fieldPath(...recordKeys(at))) ??
    recordRefusal(recordFault(kind, record, agentId), recordKeys(at), faults) ??
    also?.(record as RowRecord);
  if (why === undefined) return record as RowRecord;

  refuseField(out, recordKeys(at), why);

  return undefined;
}

// A record whose rows the file will write claims their uuids; one under uuids the file already has goes whole,
// taking what the rules before named under it, its rows then written fresh. A record whose rows are never written (an unanswered call's) claims nothing.
function claimed(
  out: Out,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
  walk: Walk,
  result?: Action,
): RowRecord | undefined {
  if (record === undefined || walk.uuids.claim(record, result)) return record;

  refuseWhole(out, recordKeys(at), DUPLICATE_ROWS);

  return undefined;
}

// A compaction naming no summary writes its boundary row alone, so a retained summary entry (the row the reader
// read the summary from, with the rows before it) goes by its path, and the record kept is the boundary's entry,
// the one whose uuid the file will take.
function withoutUnwrittenSummary(
  out: Out,
  step: Step,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
): RowRecord | undefined {
  const summaryless = step.source === "system" && step.compaction?.summary === undefined;
  if (record === undefined || step.compaction === undefined || !summaryless) return record;
  if (record.entries.length < 2) return record;

  refuseField(out, [...recordKeys(at), "entries", 1], SUMMARY_ROW_UNWRITTEN);

  return { ...record, entries: record.entries.slice(0, 1) };
}

// A trajectory's retained record as the writer may trust it, or nothing once it was refused whole.
export function retainedOfTrajectory(
  out: Out,
  header: Trajectory,
  at: readonly FieldKey[],
  sidechain: boolean,
  walk: Pick<Walk, "faults" | "verdicts">,
): TrajectoryRecord | undefined {
  const record = verbatimExtension("trajectory", header)?.record;
  if (record === undefined) return undefined;

  const why =
    walk.verdicts.get(fieldPath(...recordKeys(at))) ??
    recordRefusal(trajectoryRecordFault(record, sidechain), recordKeys(at), walk.faults);
  if (why === undefined) return record as unknown as TrajectoryRecord;

  refuseField(out, recordKeys(at), why);

  return undefined;
}

// A media block carries its bytes from the document's blob, which only a digest names, at the blob's own size; a
// part without a digest, or naming one the document does not hold, goes whole.
function checkMedia(out: Out, part: MediaPart, at: readonly FieldKey[], blobs: Blobs): boolean {
  const { digest, size_bytes } = part.source;
  const bytes = digest === undefined ? undefined : blobs.get(digest);
  if (bytes === undefined) {
    refuseField(out, at, digest === undefined ? NO_DIGEST : NO_BLOB);
    return false;
  }

  refuseKeys(out, part, KEPT.media, at, NO_FIELD);
  refuseKeys(out, part.source, KEPT.mediaSource, [...at, "source"], NO_FIELD);
  if (size_bytes !== undefined && size_bytes !== bytes.byteLength) {
    refuseField(out, [...at, "source", "size_bytes"], BLOB_SIZE);
  }
  refuseNamespaces(out, part, at);

  return true;
}

// A marker names one of `actions`, the step's own, once, or goes whole.
function checkMarker(
  out: Out,
  part: ContentPart & { readonly type: "action" },
  actions: readonly Action[],
  named: ReadonlySet<string>,
  at: readonly FieldKey[],
): boolean {
  if (!actions.some((action) => action.action_id === part.action_id)) {
    refuseField(out, at, NO_ACTION);
    return false;
  }
  if (named.has(part.action_id)) {
    refuseField(out, at, SECOND_MARKER);
    return false;
  }

  refuseKeys(out, part, KEPT.marker, at, NO_FIELD);
  refuseNamespaces(out, part, at);

  return true;
}

// A data part is the block it holds, written verbatim: one the reader keeps whole, by a type it does not map to a
// part of its own; a payload the reader would read as another kind, or not at all, goes whole.
function checkData(
  out: Out,
  part: ContentPart & { readonly type: "data" },
  at: readonly FieldKey[],
): boolean {
  if (typeof part.data.type !== "string") {
    refuseField(out, at, TYPELESS_DATA);
    return false;
  }

  const kind = partKindOf(part.data as Block);
  if (kind !== "data") {
    refuseField(
      out,
      at,
      `its payload is a block the reader gives back as a ${kind} part; give it as one`,
    );
    return false;
  }

  // A result block's content is text or blocks on read (the schema's rule), so a content past that would never
  // read back: it goes by its own path (the one the document holds; the validator names a missing property under
  // it), and the block stands without it, as a result without a content reads.
  if (part.data.type === RESULT_BLOCK && faultOf("toolResultBlock", part.data) !== undefined) {
    refuseField(out, [...at, "data", "content"], RESULT_CONTENT);
  }

  refuseKeys(out, part, KEPT.data, at, NO_FIELD);
  refuseNamespaces(out, part, at);

  return true;
}

/**
 * What a part is judged against: the step's calls and the ones its markers already named (a marker names one),
 * and the walk (a media part names one of its blobs; a part's extras are judged against its drops).
 */
interface PartContext {
  readonly actions: readonly Action[];
  readonly named: ReadonlySet<string>;
  readonly walk: Walk;
}

// The part by its block's rule: its keys outside the table, or whole where the Messages API has no block for it.
function checkPartKind(
  out: Out,
  part: ContentPart,
  at: readonly FieldKey[],
  { actions, named, walk }: PartContext,
): boolean {
  if (part.type === "text") {
    refuseKeys(out, part, KEPT.text, at, NO_FIELD);
  } else if (part.type === "reasoning") {
    if (part.reasoning.text === undefined) {
      refuseField(out, at, EMPTY_REASONING);
      return false;
    }

    refuseKeys(out, part, KEPT.reasoning, at, NO_FIELD);
    refuseKeys(out, part.reasoning, KEPT.reasoningContent, [...at, "reasoning"], NO_FIELD);
  } else if (part.type === "image" || part.type === "document") {
    return checkMedia(out, part, at, walk.blobs);
  } else if (part.type === "action") {
    return checkMarker(out, part, actions, named, at);
  } else if (part.type === "data") {
    return checkData(out, part, at);
  } else {
    refuseField(out, at, `a ${part.type} part ${NO_BLOCK}`);
    return false;
  }

  refuseNamespaces(out, part, at);

  return true;
}

// The keys of a part's retained payload the kind carries back (PART_PAYLOADS); the others go by their path.
function ownPayloadOf(part: ContentPart): JsonObject | undefined {
  const payload = part.extensions?.[NAMESPACE];
  if (!isJsonObject(payload)) return undefined;

  const { keys } = PART_PAYLOADS[part.type];

  return pick(payload, keys);
}

// A field of a part's retained payload out of the reader's shape, among the keys its kind carries back,
// or nothing where it fits or there is none.
function payloadFaultOf(part: ContentPart): string | undefined {
  const payload = part.extensions?.[NAMESPACE];
  if (payload === undefined) return undefined;

  return partRecordFault(ownPayloadOf(part) ?? payload);
}

// A key of the payload the part's kind never carries back goes by its path, as on a step or a call, the keys the
// reader wrote standing: a data part's block is written as given, so none of its payload comes back.
function refusePayloadKeys(out: Out, part: ContentPart, at: readonly FieldKey[]): void {
  refuseNamespaceKeys(out, part, at, PART_PAYLOADS[part.type].keys, {
    key: part.type === "data" ? BARE_BLOCK : NAMESPACE_KEY,
  });
}

/**
 * What a part's own rules leave: what they named, whether it stands at all, and whether its retained payload is
 * the reader's shape, so the payload's rules (checkPartPayload) apply to it.
 */
interface PartStanding {
  readonly own: Out;
  readonly stands: boolean;
  readonly payload: boolean;
}

// A part by its block's rule (checkPartKind) and its retained payload's shape, the payload's own rules left to the
// caller, which may know the form the part renders in only once the drops are made.
function partStanding(
  part: ContentPart,
  at: readonly FieldKey[],
  context: PartContext,
): PartStanding {
  const own: Out = [];
  if (!checkPartKind(own, part, at, context)) return { own, stands: false, payload: false };

  // One judgment per holder: a payload out of shape goes whole, and no key of it is named beside.
  const fault = payloadFaultOf(part);
  if (fault !== undefined) {
    refuseField(
      own,
      [...at, "extensions", NAMESPACE],
      `the retained part payload is not the shape the reader wrote (${fault})`,
    );

    return { own, stands: true, payload: false };
  }

  refusePayloadKeys(own, part, at);

  return { own, stands: true, payload: true };
}

// Whether the part survives: false when it is refused whole, so a rule on what is left can tell, and nothing under
// it is named. `named` holds the calls the markers before this part named.
function checkPart(
  out: Out,
  part: ContentPart,
  at: readonly FieldKey[],
  context: PartContext,
): boolean {
  const { own, stands, payload } = partStanding(part, at, context);
  if (payload) checkPartPayload(own, part, at, context.walk);
  out.push(...own);

  return stands;
}

// A record of a part's payload the pass's drops leave with no key is named whole for `why`, with what took each
// key, so the walk settles in one pass: the reader writes no empty extras and no empty source extras
// (store/parts.ts). Nothing where a key stays, an emptied record under it included, or the record is named already.
function refuseEmptied(
  out: Out,
  record: JsonObject,
  at: readonly FieldKey[],
  why: string,
  walk: Walk,
): void {
  const gone = goneOf(out, walk);
  if (gone(at) || !Object.keys(record).every((key) => gone([...at, key]))) return;

  // Every key is gone at its own path (the guard above), so its reasons are here or in the faults.
  const taken = Object.keys(record).flatMap((key) => {
    const path = fieldPath(...at, key);
    const fault = walk.faults.get(path);
    const reasons = out.filter((field) => field.path === path).map((field) => field.why);

    return [...reasons, ...(fault === undefined ? [] : [fault])].map(
      (reason) => `${fieldPath(key)}: ${reason}`,
    );
  });
  refuseWhole(out, at, `${why} (${taken.join("; ")})`);
}

// A part's extras against what its block gives back (PART_PAYLOADS): empty extras (which the reader never
// writes), extras a row rendering the text as a bare string drops whole (`asString`), and under the extras a field
// the writer builds from the part, each by its path; extras the drops leave with no key are empty extras too.
function checkPartPayload(
  out: Out,
  part: ContentPart,
  at: readonly FieldKey[],
  walk: Walk,
  asString = false,
): void {
  const { built } = PART_PAYLOADS[part.type];
  const extrasAt = [...at, "extensions", NAMESPACE, "extras"];
  const extras = ownPayloadOf(part)?.extras;
  if (!isJsonObject(extras)) return;
  if (asString) {
    refuseField(out, extrasAt, STRING_FRAGMENT);
    return;
  }
  if (isEmptyObject(extras)) {
    refuseField(out, extrasAt, EMPTY_EXTRAS);
    return;
  }

  checkBuiltExtras(out, part, extras, extrasAt, built, walk);
  refuseEmptied(out, extras, extrasAt, EMPTY_EXTRAS, walk);
}

// The extras fields the writer builds from the part: the kind's own (`built`), a text's type other than text, and
// a media source's type, media type, and data; a source the drops leave with no key goes whole (refuseEmptied).
function checkBuiltExtras(
  out: Out,
  part: ContentPart,
  extras: JsonObject,
  at: readonly FieldKey[],
  built: readonly string[],
  walk: Walk,
): void {
  // A text's extras without the block's type, or with another, go whole: what would be left lacks it too.
  if (part.type === "text" && extras.type !== "text") {
    refuseField(out, at, TEXT_EXTRAS_TYPE);
    return;
  }

  for (const key of built) {
    if (extras[key] !== undefined) refuseField(out, [...at, key], BUILT_KEY);
  }
  if (!(part.type === "image" || part.type === "document") || extras.source === undefined) return;

  const { source } = extras;
  if (!isJsonObject(source) || isEmptyObject(source)) {
    refuseField(out, [...at, "source"], SOURCE_EXTRAS);
    return;
  }

  for (const key of BUILT_KEYS.source) {
    if (source[key] !== undefined) refuseField(out, [...at, "source", key], BUILT_KEY);
  }
  refuseEmptied(out, source, [...at, "source"], SOURCE_EXTRAS, walk);
}

// A text's injected mark comes back only where the row carries one: a system step's row gives its parts its own
// kind (`carried`), any other row none, so a mark the row will not give back goes by its path.
function refuseUncarriedMarks(
  out: Out,
  parts: readonly ContentPart[],
  standing: readonly number[],
  list: readonly FieldKey[],
  carried: string | undefined,
): void {
  for (const index of standing) {
    const part = parts[index];
    if (part?.type !== "text" || payloadFaultOf(part) !== undefined) continue;

    const mark = injectedKindOf(part);
    if (mark !== undefined && mark !== carried) {
      refuseField(out, [...list, index, "extensions", NAMESPACE, "injected"], MARK_NOT_CARRIED);
    }
  }
}

// A result's content is blocks like a message's, less calls: a marker read out of a tool_result goes whole. The
// flag and the end ride on the result row, which a call without an output never writes, and the flag only when it
// says the call errored.
// A recorded result row sits past the row holding each call it answers, its own and every later block's among the
// step's answered calls (a block whose call is gone leaves the row), or the writer's layout by line would put an
// answer before its question; the record goes whole and the results are written after every recorded row. A call
// the step's retained rows no longer hold (renamed) anchors no line while the rows around it keep theirs, so the
// record goes the same way, and the session written reads; with no retained response at all the writer sits the
// response ahead of its results.
function resultLineFault(
  action: Action,
  result: RowRecord,
  response: RowRecord | undefined,
  answered: ReadonlySet<string>,
): string | undefined {
  const entry = result.entries[0];
  if (response === undefined || entry === undefined) return undefined;

  // The head run alone: a result past a block of another kind is the plan's to refuse (RESULT_LATE).
  const held = takeWhile(
    recordedBlocksOf(entry.row).slice(1),
    (block) => block.type === RESULT_BLOCK,
  ).flatMap((block) =>
    typeof block.tool_use_id === "string" && answered.has(block.tool_use_id)
      ? [block.tool_use_id]
      : [],
  );
  for (const id of [action.action_id, ...held]) {
    const call = response.entries.find((row) => callIdsOf(row.row).includes(id));
    if (call === undefined) return RESULT_UNHELD;
    if (entry.line <= call.line) return RESULT_LINE;
  }

  return undefined;
}

// The parts of a call's output that stand: a marker read out of a tool_result goes whole, the rest go by their
// block's rule. An output none of whose parts stands goes whole with the shared fold, leaving a call without one.
function standingOutput(out: Out, action: Action, at: readonly FieldKey[], walk: Walk): number {
  const output: readonly ContentPart[] = action.output ?? [];
  const standing: number[] = [];
  for (const [index, part] of output.entries()) {
    if (part.type === "action") {
      refuseField(out, [...at, "output", index], OUTPUT_MARKER);
    } else if (
      checkPart(out, part, [...at, "output", index], { actions: [], named: new Set(), walk })
    ) {
      standing.push(index);
    }
  }
  refuseUncarriedMarks(out, output, standing, [...at, "output"], undefined);

  return standing.length;
}

// The call as the rows will hold it: as given while a part of its output stands, else without its output and the
// result fields that rode on it; with its result row's entries while the record stands (none for a fresh result,
// or for an unanswered call, which the plan never reads).
function checkAction(
  out: Out,
  action: Action,
  at: readonly FieldKey[],
  walk: Walk,
  response: RowRecord | undefined,
  answeredCalls: ReadonlySet<string>,
): AnsweredCall {
  refuseKeys(out, action, KEPT.action, at, NO_FIELD);
  refuseNamespaces(out, action, at);
  refuseNamespaceKeys(out, action, at, NAMESPACE_KEYS.action, NAMESPACE_WORDS);
  if (action.arguments !== undefined && isEmptyObject(action.arguments)) {
    refuseField(out, [...at, "arguments"], EMPTY_ARGUMENTS);
  }
  // An output every part of which goes is folded away, the call then unanswered and its record never written: no
  // rule of a written row holds that record, which goes by its path rather than in silence; an output given empty
  // is an empty result row, written as any.
  const standing = standingOutput(out, action, at, walk);
  const answered = action.output !== undefined && (action.output.length === 0 || standing > 0);
  if (!answered) {
    for (const key of RESULT_FIELDS) {
      if (action[key] !== undefined) refuseField(out, [...at, key], UNANSWERED_RESULT);
    }
    if (verbatimExtension("action", action)?.record !== undefined) {
      refuseField(out, recordKeys(at), UNWRITTEN_RECORD);
    }
    const unanswered = omit(action, ["output", "errored", "end_time"]);

    return { action: unanswered, entries: [] };
  }

  const trusted = retained(
    out,
    verbatimExtension("action", action)?.record,
    "result",
    at,
    walk,
    (result) => resultLineFault(action, result, response, answeredCalls),
  );
  const record = claimed(out, trusted, at, walk, action);
  if (action.errored === false) refuseField(out, [...at, "errored"], FALSE_FLAG);

  return { action, entries: record?.entries ?? [] };
}

// A model is written by its name: one naming the synthetic model goes whole (the harness's own row, which the
// reader gives back as a system step), as does a record with nothing carried or with no name (verbatim's
// namespace alone included); else its keys outside the table go. A response's and the trajectory's agent's model
// are judged here alike, the trajectory's standing in for a response naming none.
export function checkModel(
  out: Out,
  model: NonNullable<Step["model"]>,
  at: readonly FieldKey[],
): void {
  if (model.name === SYNTHETIC_MODEL) {
    refuseField(out, at, SYNTHETIC_RESPONSE);
  } else if (allRefused(model, KEPT.model)) {
    refuseField(out, at, ALL_REFUSED);
  } else if (model.name === undefined) {
    refuseField(out, at, NAMELESS_MODEL);
  } else {
    refuseKeys(out, model, KEPT.model, at, NO_FIELD);
    refuseNamespaces(out, model, at);
  }
}

// A response's usage goes whole when nothing in it has a field, or when it lacks a count the row always writes
// (a recorded response with that lack has no row at all, wholeStepRefusal); else its keys outside the table go, a
// zero cache or reasoning count (read back as absent), and the cache counts an input does not cover (the row
// writes the uncached input, which cannot be negative), the input standing.
function checkMetrics(
  out: Out,
  metrics: NonNullable<Step["metrics"]>,
  at: readonly FieldKey[],
  faults: Faults,
): void {
  if (allRefused(metrics, KEPT.metrics)) {
    refuseField(out, at, ALL_REFUSED);
    return;
  }
  const input = metrics.input_tokens;
  const output = metrics.output_tokens;
  if (
    !held(input, [...at, "input_tokens"], faults) ||
    !held(output, [...at, "output_tokens"], faults)
  ) {
    refuseField(out, at, COUNTS_MISSING);
    for (const why of encodingReasons(at, USAGE_COUNTS, faults)) refuseField(out, at, why);
    return;
  }

  refuseKeys(out, metrics, KEPT.metrics, at, NO_FIELD);
  refuseNamespaces(out, metrics, at);
  for (const count of ZERO_COUNTS) {
    if (metrics[count] === 0) refuseField(out, [...at, count], ZERO_COUNT);
  }
  const { cache_read_tokens = 0, cache_write_tokens = 0 } = metrics;
  if (input >= cache_read_tokens + cache_write_tokens) return;

  for (const count of CACHE_COUNTS) {
    if ((metrics[count] ?? 0) > 0) refuseField(out, [...at, count], BELOW_CACHE);
  }
}

/** Whether a value at `at` stands as given: present, and one the shared encoding check did not name. */
function held<T>(value: T | undefined, at: readonly FieldKey[], faults: Faults): value is T {
  return value !== undefined && !faults.has(fieldPath(...at));
}

// The encoding faults among `keys` under `at`, spelled under the record as the shared fold spells a field under
// one refused whole.
function encodingReasons(
  at: readonly FieldKey[],
  keys: readonly string[],
  faults: Faults,
  prefix = "",
): string[] {
  return keys.flatMap((key) => {
    const why = faults.get(fieldPath(...at, key));

    return why === undefined ? [] : [`${prefix}${key}: ${why}`];
  });
}

// A recorded response row always writes its input and output tokens, so a recorded step whose metrics would
// carry neither has no row; a fresh step renders its usage from the exemplar.
function recordedUsageMissing(
  step: Step,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
  faults: Faults,
): boolean {
  if (record === undefined) return false;

  const { metrics } = step;

  return (
    metrics === undefined ||
    allRefused(metrics, KEPT.metrics) ||
    !USAGE_COUNTS.every((count) => held(metrics[count], [...at, "metrics", count], faults))
  );
}

// Why a step has no row at all, before anything under it is looked at: a boundary short of what its row writes, or
// a recorded response without the usage its row writes; a count the encoding would change counts as short, its
// fault spelled under the step. Nothing when the step has a row.
function wholeStepRefusal(
  step: Step,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
  faults: Faults,
): string[] {
  const { compaction } = step;
  const boundaryShort =
    step.source === "system" &&
    compaction !== undefined &&
    (compaction.trigger === undefined ||
      !BOUNDARY_COUNTS.every((count) =>
        held(compaction[count], [...at, "compaction", count], faults),
      ));
  if (boundaryShort) {
    return [
      BOUNDARY_FIELDS,
      ...encodingReasons([...at, "compaction"], BOUNDARY_COUNTS, faults, "compaction."),
    ];
  }
  if (step.source === "agent" && recordedUsageMissing(step, record, at, faults)) {
    return [
      RECORDED_USAGE,
      ...encodingReasons([...at, "metrics"], USAGE_COUNTS, faults, "metrics."),
    ];
  }

  return [];
}

// A boundary step holds neither content nor calls; a notice step makes no calls and carries content only where its
// row has a text; another person's step holds no calls. Their markers go with them where the content is checked
// (checkContent), under no content refused whole.
function checkTurnCalls(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  record: RowRecord | undefined,
): void {
  if (step.source === "system" && step.compaction !== undefined) {
    for (const key of ["content", "actions"] as const) {
      if (step[key] !== undefined) refuseField(out, [...at, key], BOUNDARY_ONLY);
    }
    return;
  }
  if (isNoticeStep(step, record)) {
    const texted = typeof record?.entries[0]?.row.content === "string";
    if (step.actions !== undefined) refuseField(out, [...at, "actions"], NOTICE_ONLY);
    if (!texted && step.content !== undefined) refuseField(out, [...at, "content"], NOTICE_ONLY);
    return;
  }
  if (step.actions !== undefined) refuseField(out, [...at, "actions"], RESPONSE_ONLY);
}

// A response's stop reason as the row will spell it: an API word given as the ATIF word, or `completed` on a
// response whose calls stand (a marker among the surviving parts for each; a response with calls stopped to call
// tools), reads back as the table's word, so it goes by its path naming that word.
function checkStopReason(out: Out, step: Step, at: readonly FieldKey[], left: Surviving): void {
  if (step.stop_reason === undefined) return;

  const call = left.parts.some((part) => part.type === "action");
  const back = readsBackAs(step.stop_reason, call);
  if (back !== undefined) refuseField(out, [...at, "stop_reason"], readsBackReason(back));
}

// A person's or the harness's step: a response row alone holds a model, a stop reason, usage, and calls; its one
// row carries one time, the step's start; a compaction is the harness's boundary row, which a person's step never
// is, and the boundary row with its summary row hold the summary alone.
function checkTurnStep(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  record: RowRecord | undefined,
): void {
  if (step.source === "user" && step.compaction !== undefined) {
    refuseField(out, [...at, "compaction"], NOT_HARNESS);
  }
  checkTurnCalls(out, step, at, record);
  for (const key of ["model", "stop_reason", "metrics"] as const) {
    if (step[key] !== undefined) refuseField(out, [...at, key], RESPONSE_ONLY);
  }
  if (step.end_time !== undefined) refuseField(out, [...at, "end_time"], ONE_TIME);
}

// The kind the harness injected the step's text as, as the writer will see it: off the text parts whose payload
// stands, since a payload out of the reader's shape goes in this pass with the kind it carried.
export function injectedLeft(step: Step): string | undefined {
  const texts = (step.content ?? []).filter(
    (part) => part.type === "text" && payloadFaultOf(part) === undefined,
  );

  return injectedOf({ ...step, content: texts });
}

// The mark a step's row gives its text parts back where the row is no attachment (whose kind is the mark): the
// kind of the row the step maps to (turnRowOf) where the reader writes that kind as a mark (a compact summary's,
// the harness's own response's), else meta for any other row of the harness's; a person's or the model's row none.
function carriedMark(step: Step, record: RowRecord | undefined): string | undefined {
  if (step.source !== "system") return undefined;

  const { kind } = turnRowOf(step, record?.entries[0], injectedLeft(step));

  return kind === COMPACT_SUMMARY_KIND || kind === SYNTHETIC_KIND ? kind : META_KIND;
}

// The row a system step restores, decided as the writer decides it (turnRowOf): a compaction writes its boundary
// rows, and otherwise the attachment row it was read from, unless the text left is marked a compact summary or
// meta, which are user rows.
export function attachmentRowOf(step: Step, record: RowRecord | undefined): StoreRow | undefined {
  if (step.source !== "system" || step.compaction !== undefined) return undefined;

  const mapped = turnRowOf(step, record?.entries[0], injectedLeft(step));

  return mapped.kind === "attachment" ? mapped.entry.row : undefined;
}

// A person's or the harness's record restores its row where the row is of the kind the step maps to (turnRowOf);
// of another kind (a user step over an attachment row, the harness's text marked meta over one, a meta row marked
// a summary) the writer would restore neither it nor the rows before it, so the record goes whole and the step
// writes fresh. A person's compaction goes by its path in the same pass, so the row is judged beside it. The
// shape held the record to its one entry.
function rowReplaced(step: Step, record: RowRecord): string | undefined {
  const held = recordKindOf(step);
  if (held === "response" || held === "compaction") return undefined;

  const entry = record.entries[0] as RowEntry;
  const mapped = turnRowOf(step, entry, injectedLeft(step)).kind;
  const kind = rowKindOf(entry.row);
  if (kind === mapped) return undefined;

  return `the step maps to a ${mapped} row, not the ${kind ?? entry.row.type} row retained, which the writer would not restore; the record goes with the rows before it, and the step writes fresh`;
}

/** A part's standing by its block's rule, at its index in the content. */
type StandingPart = JudgedPart & { readonly payload: boolean };

// A survivor's payload by the slot it fills, once the step's own drops are made: a bare string's text carries no
// extras (STRING_FRAGMENT), and a block's text goes whole where its extras would not stand, since the block it
// writes reads back with its type in them.
function slotted(
  judged: StandingPart,
  part: ContentPart,
  partAt: readonly FieldKey[],
  slot: FragmentSlot | undefined,
  walk: Walk,
): StandingPart {
  if (judged.payload) checkPartPayload(judged.own, part, partAt, walk, slot?.form === "string");
  if (
    slot?.form === "block" &&
    part.type === "text" &&
    !extrasStand(part, partAt, goneOf(judged.own, walk))
  ) {
    refuseWhole(judged.own, partAt, BLOCK_TEXT_EXTRAS);

    return { ...judged, stands: false };
  }

  return judged;
}

// Each part by its block's rule, then the survivors by the slots they fill where they fill the layout at all:
// `filled` says whether the ones left after the slots' own rules, which may take a text, still do.
function judgedBySlot(
  step: Step,
  fragments: readonly RenderedFragment[],
  contentAt: readonly FieldKey[],
  walk: Walk,
): { readonly judged: StandingPart[]; readonly filled: boolean } {
  const parts = step.content ?? [];
  const judged: StandingPart[] = parts.map((part, index) => ({
    index,
    ...turnPartStanding(step, part, [...contentAt, index], walk),
  }));
  const first = judged.filter(({ stands }) => stands);
  const fits = fitsFragments(
    fragments,
    first.map(({ index }) => parts[index] as ContentPart),
  );
  if (!fits) return { judged, filled: false };

  const slots = fragmentSlots(fragments);
  const bySlot = new Map(
    first.map(
      (entry, slot) =>
        [
          entry.index,
          slotted(
            entry,
            parts[entry.index] as ContentPart,
            [...contentAt, entry.index],
            slots[slot],
            walk,
          ),
        ] as const,
    ),
  );

  const final = judged.map((entry) => bySlot.get(entry.index) ?? entry);

  return { judged: final, filled: final.filter(({ stands }) => stands).length === first.length };
}

// An attachment row renders nothing, which takes no content, or fragments its record keeps the layout of, which
// the parts left after their own drops fill, or the content goes whole (each part left by its path, the fold
// lifting them, own reasons first) and the layout with it, since the row then writes unrendered. An empty content
// is a list the row cannot tell from none, which fills no layout either.
function checkAttachmentContent(
  out: Out,
  step: Step,
  row: StoreRow,
  at: readonly FieldKey[],
  walk: Walk,
): void {
  const parts = step.content ?? [];
  const kind = String((row.attachment as Attachment | undefined)?.type);
  const contentAt = [...at, "content"];
  const fragments = Array.isArray(row.rendered) ? (row.rendered as RenderedFragment[]) : undefined;
  if (fragments === undefined) {
    if (step.content !== undefined) {
      refuseField(out, contentAt, parts.length === 0 ? EMPTY_LIST : `the ${kind} ${UNRENDERED}`);
    }
    return;
  }
  if (step.content !== undefined && parts.length === 0) refuseField(out, contentAt, EMPTY_LIST);

  const { judged, filled } = judgedBySlot(step, fragments, contentAt, walk);
  const standing = judged.filter(({ stands }) => stands).map(({ index }) => index);
  refuseUncarriedMarks(out, parts, standing, contentAt, kind);
  for (const { own } of judged) out.push(...own);
  if (filled) return;

  for (const index of standing) {
    refuseWhole(out, [...contentAt, index], `the ${kind} ${LAYOUT_UNFILLED}`);
  }
  refuseField(out, [...recordKeys(at), "entries", 0, "row", "rendered"], RENDERED_UNFILLED);
}

// Whether a notice's content stands to be judged as a turn's text rendered as a bare string: a notice without a
// text had its content refused whole (checkTurnCalls); one with a text holds one text part, whose extras the bare
// string drops (checkPartPayload), any other content going whole; with no content at all (the part dropped) the
// row keeps its own string.
function noticeTextStands(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  record: RowRecord | undefined,
): boolean {
  if (typeof record?.entries[0]?.row.content !== "string") return false;

  const parts = step.content;
  if (parts === undefined) return false;
  if (parts.length === 1 && parts[0]?.type === "text") return true;

  refuseField(out, [...at, "content"], NOTICE_TEXT);

  return false;
}

// The parts of a step that is no response, checked as its row holds them, and the ones that survive: a boundary
// row holds none (its content went whole with its calls), an attachment row's fill its fragments
// (checkAttachmentContent), a notice row's one text is its bare string, a person's row every part with the markers
// of its calls going as the calls do. An empty content is a list the row cannot tell from none, and a person's row
// opening with a result block is read as a result (the harness's own response row never is); a tail's parts go
// back after its row's results (`tailed`),
// where any result block would read as one past the row's others. What comes back is how many parts stand, since
// a tail left with none would vanish from its row.
function checkTurnContent(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  walk: Walk,
  record: RowRecord | undefined,
  tail: StoreRow | undefined,
): number {
  const tailed = tail !== undefined;
  const parts = step.content ?? [];
  if (step.source === "system" && step.compaction !== undefined) return 0;
  const notice = isNoticeStep(step, record);
  if (notice && !noticeTextStands(out, step, at, record)) return 0;

  const attachment = attachmentRowOf(step, record);
  if (attachment !== undefined) {
    checkAttachmentContent(out, step, attachment, at, walk);
    return 0;
  }
  if (step.content !== undefined && parts.length === 0) {
    refuseField(out, [...at, "content"], EMPTY_LIST);
    return 0;
  }

  // The harness's own response row is never read as a result row, so no block of it opens one.
  const synthetic = turnRowOf(step, record?.entries[0], injectedLeft(step)).kind === SYNTHETIC_KIND;
  const { judged, openers } = judgedParts(
    step,
    [...parts.keys()],
    at,
    walk,
    !tailed && !synthetic,
    notice,
  );
  const standing = judged.filter(({ index, stands }) => stands && !openers.includes(index));
  refuseUncarriedMarks(
    out,
    parts,
    standing.map(({ index }) => index),
    [...at, "content"],
    tail === undefined ? carriedMark(step, record) : markOfRow(tail),
  );

  return pushJudged(out, judged, openers, parts, [...at, "content"], tailed);
}

// Each judged part's outcome: an opener goes whole as a result row's, a result among a tail's blocks goes whole as
// misplaced, any other carries its own findings; how many stand comes back.
function pushJudged(
  out: Out,
  judged: readonly JudgedPart[],
  openers: readonly number[],
  parts: readonly ContentPart[],
  contentAt: readonly FieldKey[],
  tailed: boolean,
): number {
  let left = 0;
  for (const { index, own, stands } of judged) {
    if (openers.includes(index)) {
      refuseField(out, [...contentAt, index], RESULT_ROW_OPENING);
    } else if (tailed && stands && isResultPart(parts[index])) {
      refuseField(out, [...contentAt, index], TAIL_RESULT_PART);
    } else {
      out.push(...own);
      if (stands) left += 1;
    }
  }

  return left;
}

/** A turn's part by its row's rule: what the walk named on it, and whether it stands. */
interface JudgedPart {
  readonly index: number;
  readonly own: Out;
  readonly stands: boolean;
}

// The parts of a turn at `checked`, each judged (turnPart; `asString` where the row renders its text as a bare
// string), and among the ones standing the result blocks at the head (`opening` where the row is a person's), which
// open result rows and go whole in turn.
export function judgedParts(
  step: Step,
  checked: readonly number[],
  at: readonly FieldKey[],
  walk: Walk,
  opening: boolean,
  asString = false,
): { readonly judged: JudgedPart[]; readonly openers: number[] } {
  const parts = step.content ?? [];
  const judged = checked.map((index) => ({
    index,
    ...turnPart(step, parts[index] as ContentPart, [...at, "content", index], walk, asString),
  }));
  const standing = judged.filter(({ stands }) => stands).map(({ index }) => index);

  return { judged, openers: opening ? openingResults(parts, standing) : [] };
}

// A part of a turn by its row's rule, with what the walk names on it held apart, since a part refused whole
// afterwards takes that with it: a marker goes whole where the step's calls go. The payload's rules wait on the
// caller, which knows the form the part renders in.
function turnPartStanding(
  step: Step,
  part: ContentPart,
  partAt: readonly FieldKey[],
  walk: Walk,
): PartStanding {
  if (step.actions !== undefined && part.type === "action") {
    const own: Out = [];
    refuseField(own, partAt, RESPONSE_ONLY);

    return { own, stands: false, payload: false };
  }

  return partStanding(part, partAt, { actions: step.actions ?? [], named: new Set(), walk });
}

// A part of a turn, its payload judged by the form its row renders in: blocks, or a bare string (`asString`).
function turnPart(
  step: Step,
  part: ContentPart,
  partAt: readonly FieldKey[],
  walk: Walk,
  asString: boolean,
): { readonly own: Out; readonly stands: boolean } {
  const standing = turnPartStanding(step, part, partAt, walk);
  if (standing.payload) checkPartPayload(standing.own, part, partAt, walk, asString);

  return { own: standing.own, stands: standing.stands };
}

// A data part the reader read out of a tool_result block.
function isResultPart(part: ContentPart | undefined): boolean {
  return part?.type === "data" && part.data.type === RESULT_BLOCK;
}

// The result blocks at the head of a person's content, among the parts the drops leave: each opens a result row,
// so each goes whole in turn.
function openingResults(parts: readonly ContentPart[], standing: readonly number[]): number[] {
  return takeWhile(standing, (index) => isResultPart(parts[index]));
}

// The end a response reads back with (EndSource): its start, when its one row is all there is; the time of the
// result row that stands last in the file, when one does (the rows placed and timed as the plan says: by line, a
// result without an end at the time of the one before it in the rows' order, or the start); its own, when a
// response row stands last after every result, which carries the step's end as given.
function endReadBack(step: Step, left: Surviving): EndSource {
  const { restored, response, results, times } = left.plan;
  if (results.length === 0) {
    return left.parts.length > 1 ? { carried: true } : { carried: false, time: step.start_time };
  }

  const last = results.at(-1);
  const responseLast = restored
    ? Math.max(...response.map((group) => group.line ?? Number.NEGATIVE_INFINITY))
    : Number.NEGATIVE_INFINITY;
  if (last === undefined || responseLast > (last.line ?? Number.NEGATIVE_INFINITY)) {
    return { carried: true };
  }

  return { carried: false, time: times.get(last.action.action_id) };
}

// A response's end stands only where a row of its own carries it; elsewhere it reads back as another time (one
// unknown here, where neither the step nor its call names a time, is the chain's), and an end given otherwise is
// refused by its path.
function checkEnd(out: Out, step: Step, at: readonly FieldKey[], left: Surviving): void {
  if (step.end_time === undefined) return;

  if (left.plan.results.length > 0) {
    const end = endReadBack(step, left);
    if (!end.carried && end.time !== step.end_time) {
      refuseField(out, [...at, "end_time"], RESULT_END);
    }
    return;
  }
  if (left.parts.length <= 1 && step.end_time !== step.start_time) {
    refuseField(out, [...at, "end_time"], ONE_ROW_END);
  }
}

// The calls as the reader gives them back, the markers' in content order and then the ones ATIF appends for the
// calls no part names (appendedMarkers), against the list as given: equal, the list stands; else the calls go
// with their markers, since the reader gives them back in block order.
function callsInOrder(
  parts: readonly ContentPart[],
  markers: readonly number[],
  appended: readonly ActionPart[],
  actions: readonly Action[],
): boolean {
  const named = [
    ...markers.map((index) => (parts[index] as ActionPart).action_id),
    ...appended.map((part) => part.action_id),
  ];

  return isDeepStrictEqual(
    actions.map((action) => action.action_id),
    named,
  );
}

// The parts of a response that survive their own rules, by index.
function survivingParts(out: Out, step: Step, at: readonly FieldKey[], walk: Walk): number[] {
  const parts = step.content ?? [];
  const named = new Set<string>();
  const survivors: number[] = [];
  for (const [index, part] of parts.entries()) {
    if (
      checkPart(out, part, [...at, "content", index], { actions: step.actions ?? [], named, walk })
    ) {
      survivors.push(index);
      if (part.type === "action") named.add(part.action_id);
    }
  }

  return survivors;
}

// A response's parts and calls as the rows will hold them: every part by its block's rule, each call where its
// marker stands or after the content where no part names it (the markers ATIF appends, which read back there),
// listed in that order, and an empty list of parts or of calls as none.
function checkResponseContent(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  walk: Walk,
  record: RowRecord | undefined,
): Surviving {
  const parts = step.content ?? [];
  const actions = step.actions ?? [];
  const own: Out = [];
  if (step.actions !== undefined && actions.length === 0) {
    refuseField(own, [...at, "actions"], EMPTY_LIST);
  }
  if (step.content !== undefined && parts.length === 0) {
    refuseField(own, [...at, "content"], EMPTY_LIST);
  }

  const survivors = survivingParts(own, step, at, walk);
  refuseUncarriedMarks(own, parts, survivors, [...at, "content"], undefined);
  const markers = survivors.filter((index) => parts[index]?.type === "action");
  const appended = appendedMarkers(step);
  if (!callsInOrder(parts, markers, appended, actions)) {
    // The calls go whole with their markers, so nothing named under either stands.
    const whole = [[...at, "actions"], ...markers.map((index) => [...at, "content", index])];
    out.push(...own.filter((field) => !whole.some((keys) => pathUnder(field.path, keys))));
    if (step.actions !== undefined) refuseField(out, [...at, "actions"], ACTION_ORDER);
    for (const index of markers) refuseField(out, [...at, "content", index], ACTION_ORDER);

    const left = difference(survivors, markers).map((index) => parts[index] as ContentPart);

    return { parts: left, plan: planned(walk, step, at, left, record, []) };
  }

  out.push(...own);
  const answered = new Set(
    actions.flatMap((action) => (action.output === undefined ? [] : [action.action_id])),
  );
  const calls = actions.map((action, index) =>
    checkAction(out, action, [...at, "actions", index], walk, record, answered),
  );
  const left = [...survivors.map((index) => parts[index] as ContentPart), ...appended];
  const answeredCalls = calls.filter(({ action }) => action.output !== undefined);
  const plan = planned(walk, step, at, left, record, answeredCalls);
  refuseSharedRows(out, actions, answeredCalls, plan, at, walk);

  return { parts: left, plan };
}

// The plan of a response's results over what stands, kept by the step's path for the header check after the steps.
function planned(
  walk: Walk,
  step: Step,
  at: readonly FieldKey[],
  parts: readonly ContentPart[],
  record: RowRecord | undefined,
  answered: readonly AnsweredCall[],
): ResultPlan {
  const plan = resultPlan(parts, record, answered, step.start_time);
  walk.plans.set(fieldPath(...at), plan);

  return plan;
}

// What the plan of the results (resultPlan) refuses goes by its path: a record the rows cannot carry, whole, its
// claim on its rows given back so the results write fresh and no tail stands on the row; and a held result's end
// apart from the time its row is written at, since the row carries one time, its holder's.
function refuseSharedRows(
  out: Out,
  actions: readonly Action[],
  answered: readonly AnsweredCall[],
  plan: ResultPlan,
  at: readonly FieldKey[],
  walk: Walk,
): void {
  const reasons: Readonly<Record<ResultConflict, string>> = {
    placed: RESULT_PLACED,
    stray: RESULT_STRAY,
    late: RESULT_LATE,
  };
  for (const [index, action] of actions.entries()) {
    const conflict = plan.refused.get(action.action_id);
    if (conflict !== undefined) {
      refuseField(out, recordKeys([...at, "actions", index]), reasons[conflict]);
      const record = answered.find((call) => call.action.action_id === action.action_id);
      if (record !== undefined) walk.uuids.release({ entries: record.entries });
    }

    const place = plan.places.get(action.action_id);
    const shared = place !== undefined && place.holder !== action.action_id;
    if (
      shared &&
      action.end_time !== undefined &&
      action.end_time !== plan.times.get(action.action_id)
    ) {
      refuseField(out, [...at, "actions", index, "end_time"], RESULT_SHARED_END);
    }
  }
}

// A turn read from the blocks after a result row's results names that row as its tail: the row takes the turn's
// blocks back on write, and a boundary preserving the row preserves the turn. The tail stands on a turn with no
// record of its own that reads as the row gives it (its marks, its time, blocks to carry), naming a result row
// still open: a record before it holds the row and no step settled since but the tails of the row's siblings;
// otherwise it goes by its path and the turn writes fresh. The row comes back when it stands, since the turn's
// content is then judged as the row's blocks after its results (checkTurnContent).
function checkTail(
  out: Out,
  step: Step,
  at: readonly FieldKey[],
  walk: Walk,
): ResultStanding | undefined {
  const payload = verbatimExtension("step", step);
  if (payload?.tail === undefined) return undefined;

  const judged = tailJudged(step, payload.record, payload.tail, walk);
  if (typeof judged !== "string") return judged;

  refuseField(out, [...at, "extensions", NAMESPACE, "tail"], judged);

  return undefined;
}

// The row a tail stands on, or why it goes by its path.
function tailJudged(
  step: Step,
  record: unknown,
  tail: unknown,
  walk: Walk,
): ResultStanding | string {
  if (step.source === "agent" || step.compaction !== undefined) return TAIL_NOT_TURN;
  if (record !== undefined) return TAIL_WITH_RECORD;

  const fault = faultOf(TAIL_RECORD, tail);
  if (fault !== undefined) return `${TAIL_OFF_SHAPE} (${fault})`;

  const { row } = tail as RowTail;
  const held = walk.uuids.resultStanding(row);
  if (held === undefined) return TAIL_UNHELD;
  if (held.standing === "past") return TAIL_PAST;
  if (held.standing === "behind") return TAIL_BEHIND;
  if (step.source !== (rowKindOf(held.row) === "user" ? "user" : "system")) return TAIL_SOURCE;
  if (step.start_time !== undefined && step.start_time !== held.end) return TAIL_TIME;
  if ((step.content ?? []).length === 0) return TAIL_EMPTY;

  return held;
}

// The mark a result row gives a tail's texts back: its own kind where the harness wrote it, none for the person's.
function markOfRow(row: StoreRow): string | undefined {
  const kind = rowKindOf(row);

  return kind === META_KIND || kind === COMPACT_SUMMARY_KIND ? kind : undefined;
}

/** What the rules before a turn's content settled: the record it trusted, the result row its tail stands on, and the line a notice goes back to. */
interface TurnPlacement {
  readonly record: RowRecord | undefined;
  readonly tail: ResultStanding | undefined;
  readonly noticeAt: number | undefined;
}

// A turn's or a compaction's own fields and content, then its judgment: a standing tail, a notice placed back, or
// the rows it writes. The harness's own response row holds a block or none at all, so a step mapping to one with
// no part standing goes whole, its claim given back.
function checkTurn(
  out: Out,
  own: Out,
  step: Step,
  at: readonly FieldKey[],
  walk: Walk,
  { record, tail, noticeAt }: TurnPlacement,
): StepJudgment {
  checkTurnStep(own, step, at, record);
  if (step.compaction !== undefined && step.source === "system") {
    refuseKeys(own, step.compaction, KEPT.compaction, [...at, "compaction"], NO_FIELD);
    refuseNamespaces(own, step.compaction, [...at, "compaction"]);
  }
  const left = checkTurnContent(own, step, at, walk, record, tail?.row);
  if (
    left === 0 &&
    turnRowOf(step, record?.entries[0], injectedLeft(step)).kind === SYNTHETIC_KIND
  ) {
    refuseField(out, at, SYNTHETIC_EMPTY);
    if (record !== undefined) walk.uuids.release(record);

    return REFUSED_STEP;
  }

  const emptied = tail !== undefined && left === 0;
  if (emptied) refuseField(own, [...at, "extensions", NAMESPACE, "tail"], TAIL_EMPTY);
  out.push(...own);
  if (tail !== undefined && !emptied) return { kind: "tail", row: String(tail.row.uuid) };
  if (noticeAt !== undefined) return { kind: "notice", line: noticeAt };

  return { kind: "rows", groups: stepGroups(step, { record, tailed: false }) };
}

// Where a notice goes back among the step before's rows (noticePlace over the span the file keeps), with the record
// that places it: the line, or none for any other step. A notice whose line sits before a result row whose tail a
// turn before it took would be carried back ahead of that turn, so its record goes by its path, its claim given
// back, and the notice writes fresh at the end like any turn.
function noticePlaced(
  out: Out,
  step: Step,
  record: RowRecord | undefined,
  at: readonly FieldKey[],
  walk: Walk,
): { readonly record: RowRecord | undefined; readonly noticeAt: number | undefined } {
  if (record === undefined || !isNoticeStep(step, record)) return { record, noticeAt: undefined };

  const groups = stepGroups(step, { record, tailed: false });
  const line = groups[0]?.line;
  if (line === undefined || noticePlace(step, record, groups, walk.uuids.span) === -1) {
    return { record, noticeAt: undefined };
  }
  if (!walk.uuids.tailTakenAfter(line)) return { record, noticeAt: line };

  refuseField(out, recordKeys(at), NOTICE_BEHIND);
  walk.uuids.release(record);

  return { record: undefined, noticeAt: undefined };
}

// A response's own fields, content and calls, then its end; a response left with no block goes whole (nothing
// comes back), else its plan does.
function checkResponseStep(
  out: Out,
  own: Out,
  step: Step,
  at: readonly FieldKey[],
  walk: Walk,
  record: RowRecord | undefined,
): ResultPlan | undefined {
  if (step.compaction !== undefined) refuseField(own, [...at, "compaction"], NOT_HARNESS);
  if (step.model !== undefined) checkModel(own, step.model, [...at, "model"]);
  if (step.metrics !== undefined) checkMetrics(own, step.metrics, [...at, "metrics"], walk.faults);
  const left = checkResponseContent(own, step, at, walk, record);
  if (left.parts.length === 0) {
    refuseField(out, at, NO_BLOCK_LEFT);
    return undefined;
  }

  // The step's held result rows are placed as the writer places them: the start a tail after them must have, and
  // the order the tails must come in.
  walk.uuids.place(left.plan);
  checkEnd(own, step, at, left);
  checkStopReason(own, step, at, left);
  out.push(...own);

  return left.plan;
}

// A response's own fields have their rules; another step's kind refuses them whole, so no leaf is named under
// them, and only the boundary row's compaction has its keys looked at. A person's calls go whole (checkTurnStep)
// and their markers with them (checkTurnContent), so nothing under them is named again.
export function checkStep(out: Out, step: Step, at: readonly FieldKey[], walk: Walk): StepJudgment {
  const own: Out = [];
  const { faults } = walk;
  const trusted = retained(
    own,
    verbatimExtension("step", step)?.record,
    recordKindOf(step),
    at,
    walk,
    (held) => rowReplaced(step, held),
  );
  const { record, noticeAt } = noticePlaced(
    own,
    step,
    claimed(own, withoutUnwrittenSummary(own, step, trusted, at), at, walk),
    at,
    walk,
  );
  const whole = wholeStepRefusal(step, record, at, faults);
  if (whole.length > 0) {
    for (const why of whole) refuseField(out, at, why);
    return REFUSED_STEP;
  }

  refuseKeys(own, step, KEPT.step, at, NO_FIELD);
  refuseNamespaces(own, step, at);
  refuseNamespaceKeys(own, step, at, NAMESPACE_KEYS.step, NAMESPACE_WORDS);
  const tail = checkTail(own, step, at, walk);
  if (step.source !== "agent") {
    return checkTurn(out, own, step, at, walk, { record, tail, noticeAt });
  }

  const plan = checkResponseStep(out, own, step, at, walk, record);

  return plan === undefined ? REFUSED_STEP : { kind: "rows", groups: stepGroups(step, { plan }) };
}

/** Whether the drops of this pass take the value at `keys`: a leaf the encoding names, or anything under a path a rule named. */
type Gone = (keys: readonly FieldKey[]) => boolean;

// Whether a part's extras are there for the writer, which then gives blocks: present and not taken by the drops
// (checkPartPayload names extras they leave with no key, so an emptied record is taken too).
export function extrasStand(part: ContentPart, partAt: readonly FieldKey[], gone: Gone): boolean {
  const extras = (part.extensions?.[NAMESPACE] as { extras?: unknown } | undefined)?.extras;

  return extras !== undefined && !gone([...partAt, "extensions", NAMESPACE, "extras"]);
}

// What this pass takes off a part: the leaves the encoding names, and whatever the part's own judgment named.
export function goneOf(own: readonly UnsupportedField[], walk: Walk): Gone {
  const roots = own.map((field) => fieldKeys(field.path));

  return (keys) => {
    const path = fieldPath(...keys);

    return walk.faults.has(path) || roots.some((root) => pathUnder(path, root));
  };
}
