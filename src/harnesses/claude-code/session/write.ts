// An ATIF document into a Claude Code session file. A step that came from this store restores its own rows around
// the content it now carries, in the order the file had them; a step from anywhere else is written as the rows the
// profile's exemplars show, with the identity fields set for the target. Content goes back where this store keeps
// it: after `role` in a user message, after `model` in a response, after `type` in a tool result block. What no row
// has a place for is refused by path, every field at once (walk.ts), and every file's rows are built before
// the first is written, so a refusal leaves the home as it was. The task store the trajectory's task calls fill is
// laid beside the session (store/tasks.ts), so a live turn shows the list the derive shows.

import { randomUUID } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { deleteInUnsafe, getInUnsafe, setInUnsafe } from "@thi.ng/paths";
import { maxBy, memoize, pickBy } from "es-toolkit";
import type { Blobs } from "../../../atif/document/blobs.ts";
import { rootTrajectory } from "../../../atif/document/model.ts";
import type { Action, Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { anthropic } from "../../../request/anthropic.ts";
import type { Metrics } from "../../../request/records.ts";
import { isJsonObject, type JsonObject } from "../../../shared/json.ts";
import { framed, writeStaged } from "../../../shared/lines.ts";
import {
  admitByWalk,
  type ProfilesUnder,
  type RecordedProfiles,
} from "../../contract/harness/harness.ts";
import {
  type HarnessRef,
  type Placement,
  printHarnessRef,
  type SessionDocument,
  type SessionFiles,
  type SessionTarget,
} from "../../contract/records/records.ts";
import { rowStopReasonOf, stopReasonOf } from "../harness/end-state.ts";
import {
  type ApiRequestRow,
  ASSISTANT_ROW_FIELDS,
  type AssistantFieldKind,
  type Block,
  COMPACT_BOUNDARY,
  COMPACT_SUMMARY_KIND,
  HARNESS_NAME,
  isChainKind,
  LAST_PROMPT_KIND,
  NOTICE_KIND,
  RESULT_CALL_FIELD,
  RESULT_SOURCE_FIELD,
  type RenderedFragment,
  type RowEntry,
  type RowRecord,
  referencesOf,
  SESSION_FILE_SUFFIX,
  type StoreRow,
  SUBAGENT_META_KIND,
  SUBAGENT_META_SUFFIX,
  type SubagentMeta,
} from "../harness/records.ts";
import {
  bodyMessages,
  composeMessages,
  layoutOf,
  type StepEfforts,
  sentForms,
  type TurnControls,
  turnControlOf,
} from "../request/wire.ts";
import { deadLinesOf } from "../store/chain.ts";
import { type HashedMessage, messageHash, resultDigest } from "../store/hash.ts";
import {
  blockIdentities,
  blockOfPart,
  contentOfParts,
  fitsFragments,
  fragmentSlots,
  injectedOf,
  insertAfter,
  responseBlocks,
  resultBlock,
} from "../store/parts.ts";
import {
  callIdsOf,
  chainUuidsOf,
  emittedGroups,
  inFileOrder,
  noticeText,
  type RecordedBlock,
  type RestoredKind,
  type ResultGroup,
  type ResultPlace,
  type ResultPlan,
  type RowGroup,
  recordedBlocks,
  recordedBlocksOf,
  recordOf,
  recordOfTrajectory,
  resultPlanOf,
  rowKindOf,
  sidechainDestination,
  sideRowsOf,
  stepGroups,
  type TurnRowKind,
  tailOf,
  turnRowOf,
} from "../store/retained.ts";
import { lastRowEffort } from "../store/rows.ts";
import { replayTasks, taskDirectory, taskFiles } from "../store/tasks.ts";
import { isSidechainOf } from "../walk/identities.ts";
import { walk } from "../walk/walk.ts";
import { COUNT_NAMES, type Counts, countsOf } from "./counts.ts";
import { sessionIdOf, sessionPath } from "./locate.ts";

const RESPONSE_PREFIX = "msg_";

/** The count names a row's input fields are written from (withInputFields). */
const INPUT_NAMES = [
  "input_tokens",
  "cache_read_tokens",
  "cache_write_tokens",
] as const satisfies readonly (keyof Counts)[];

/** Each cache count beside the usage field a row spells it in. */
const CACHE_FIELDS = [
  ["cache_read_tokens", "cache_read_input_tokens"],
  ["cache_write_tokens", "cache_creation_input_tokens"],
] as const satisfies readonly (readonly [keyof Counts, string])[];

// References other passes settle: the chain links by the link pass, a result's source by the call pass.
const OWN_PASSES: ReadonlySet<string> = new Set([
  "parentUuid",
  "logicalParentUuid",
  RESULT_SOURCE_FIELD,
]);

/** What a row's usage is written against (usageOf): a row before the response's final, or the final row. */
type UsageReading =
  | {
      /** The response's reading, the counts the reader gave the step; the row is compared against it. */
      readonly reading: Counts;
      /** No final-row flag on a row before the final: such a row is edited exactly where the step's counts differ from the reading. */
      readonly edited?: never;
    }
  | {
      /** No reading on the final row: it is compared against its own counts, which the reading was taken from. */
      readonly reading?: undefined;
      /**
       * The final row, compared against its own counts; true where the step's counts differ from the response's
       * reading and the row is rendered anew, so a zero or null it spelled for a cache count the step lacks leaves
       * (a restored row keeps its bytes).
       */
      readonly edited: boolean;
    };

/** The exemplar kinds the writer clones for a step that brought no rows of its own. */
export type ExemplarKind =
  "user" | "assistant" | "tool_result" | "system" | "compact_summary" | "meta";

/** The profile holds no exemplar of a row kind a fresh step needs; `kind` is that row kind. */
export class MissingExemplarError extends Error {
  readonly kind: ExemplarKind;

  constructor(harness: HarnessRef, kind: ExemplarKind) {
    super(`profile ${printHarnessRef(harness)} has no ${kind} exemplar`);
    this.name = "MissingExemplarError";
    this.kind = kind;
  }
}

/** Rows to emit, with the file line they held when they came from this store. */
interface Emitted {
  readonly line: number | undefined;
  readonly rows: readonly StoreRow[];

  /** A recorded row's uuid beside the uuid of the row that now stands for it, where rows were re-identified. */
  readonly renamed?: readonly (readonly [string, string])[];

  /** The uuids of the chain rows among the group's side rows: off the chain the file was read by, they keep their own links and times. */
  readonly dead?: readonly string[];
}

// The group's chain rows on the chain, the ones its scans and times are about; a chain row off the chain (`dead`)
// keeps its own.
function liveChainRows(group: Emitted): Set<StoreRow> {
  const dead = new Set(group.dead ?? []);

  return new Set(group.rows.filter((row) => isChainKind(row.type) && !dead.has(String(row.uuid))));
}

/** What every synthesized row of one trajectory shares. */
interface Context {
  readonly sessionId: string;
  readonly cwd: string;
  readonly profile: Profile;
  readonly blobs: Blobs;
  readonly agentId: string | undefined;
  /** The trajectory's own model, for a step that names none; the exemplar's never stands in. */
  readonly model: string | undefined;

  /** The turns read from the blocks after a result row's results, by the row each names as its tail; the row takes their blocks back (resultRow). */
  readonly tails: ReadonlyMap<string, Step>;
}

/** The writer's running state over one trajectory: the last row's time, for a row that brings none. */
interface Chain {
  timestamp: string;
}

function exemplarOf(context: Context, kind: ExemplarKind): StoreRow {
  const exemplar = context.profile.exemplars[kind];
  if (exemplar === undefined || typeof exemplar.type !== "string") {
    throw new MissingExemplarError(context.profile.harness, kind);
  }

  return exemplar as StoreRow;
}

// The identity of the file a row is written into: the session's id and cwd, and its side (a sidechain's rows carry
// the sidechain's id, which the reader takes the ids from; the session's carry none).
function fileIdentity(context: Context): Record<string, unknown> {
  return {
    isSidechain: context.agentId !== undefined,
    sessionId: context.sessionId,
    cwd: context.cwd,
    ...(context.agentId === undefined ? {} : { agentId: context.agentId }),
  };
}

function identityOf(
  context: Context,
  chain: Chain,
  timestamp: string | undefined,
): Record<string, unknown> {
  const at = timestamp ?? chain.timestamp;
  chain.timestamp = at;

  return { uuid: randomUUID(), timestamp: at, ...fileIdentity(context) };
}

// A rendered row over a template (an exemplar, or a recorded row of any file): the template's fields under the
// identity of the file written, so no row keeps the side or agent of the file it came from.
function identified(
  template: StoreRow,
  context: Context,
  chain: Chain,
  timestamp: string | undefined,
): StoreRow {
  const { agentId: _retained, ...bare } = template;

  return { ...bare, ...identityOf(context, chain, timestamp) };
}

// A restored row keeps its uuid; its cwd follows the target workspace, which is the cwd the session claims, its
// sessionId the session's, and its side the file's: in a sidechain its agentId is the sidechain's, which the reader
// takes the ids from, and in the session it carries none, whatever file its rows came from.
function restored(entry: RowEntry, context: Context): StoreRow {
  return withIdentity(entry.row, context);
}

// A chain row under the identity of the file written (fileIdentity), as given where it already carries it.
function withIdentity(given: StoreRow, context: Context): StoreRow {
  const { agentId: _retained, ...row } = given;
  const identity = fileIdentity(context);
  const same =
    Object.entries(identity).every(([key, value]) => given[key] === value) &&
    (context.agentId !== undefined || given.agentId === undefined);

  return same ? given : { ...row, ...identity };
}

// A restored row at the step's time, or at the chain's where the step has none: a step whose time was dropped takes
// the time of the row before it, as a row from elsewhere does.
function restoredAt(
  entry: RowEntry,
  chain: Chain,
  context: Context,
  time: string | undefined,
): StoreRow {
  return timed(restored(entry, context), time ?? chain.timestamp, chain);
}

function messageRow(row: StoreRow, after: string, content: unknown): StoreRow {
  const message = isJsonObject(row.message) ? row.message : {};

  return { ...row, message: insertAfter(message, after, "content", content) };
}

// The row at `time` where one is given, as recorded otherwise; the chain's clock follows the time emitted, so the
// next row without a time of its own takes the one written before it, never one the step dropped.
function timed(row: StoreRow, time: string | undefined, chain: Chain): StoreRow {
  const at = time ?? row.timestamp;
  if (typeof at === "string" && at !== "") chain.timestamp = at;

  return time === undefined ? row : { ...row, timestamp: time };
}

// An attachment renders text, in strings or in text blocks, and its record keeps the fragments' form alone, which
// the parts go back in: each fragment takes its parts, a bare string's one text as a string (the walk refused its
// extras), a block fragment's as blocks. The walk refused content that did not fill the fragments, and the record's
// fragments where no content was left, so a misfit here is a defect of the walk.
function renderedAttachment(row: StoreRow, step: Step, context: Context): StoreRow {
  const fragments = Array.isArray(row.rendered) ? (row.rendered as RenderedFragment[]) : undefined;
  const parts = step.content ?? [];
  if (fragments === undefined) return row;
  if (!fitsFragments(fragments, parts)) {
    throw new Error(
      "an attachment's parts outside its fragments were refused by the walk before any row was built",
    );
  }

  const slots = fragmentSlots(fragments);
  const rendered = fragments.map((fragment, at) => {
    const own = parts.filter((_part, slot) => slots[slot]?.fragment === at);

    return {
      content:
        typeof fragment.content === "string"
          ? contentOfParts(own, [], context.blobs)
          : own.map((part) => blockOfPart(part, [], context.blobs)),
    };
  });

  return { ...row, rendered };
}

// A notice row with the text the step gives it (noticeText) where the row carries one; as read otherwise.
function noticeRow(row: StoreRow, step: Step): StoreRow {
  const content = noticeText(step, recordOf(step));

  return content === undefined ? row : { ...row, content };
}

// The harness's own response row with the step's parts as its blocks after `model`, where a response keeps its
// content; its flag, model, and zero usage stand as read (GAPS synthetic-row). The walk left at least one part.
function syntheticRow(row: StoreRow, step: Step, context: Context): StoreRow {
  const blocks = (step.content ?? []).map((part) => blockOfPart(part, [], context.blobs));

  return messageRow(row, "model", blocks);
}

// A row restored as read, the step's content put back where that row keeps it: an attachment's in its fragments, a
// notice's as its text, the harness's own response's as its blocks.
function restoredTurnRow(
  kind: RestoredKind,
  row: StoreRow,
  step: Step,
  context: Context,
): StoreRow {
  if (kind === "attachment") return renderedAttachment(row, step, context);
  if (kind === NOTICE_KIND) return noticeRow(row, step);

  return syntheticRow(row, step, context);
}

// A turn row of `kind`: the recorded row where the record holds one of that kind, the exemplar's row otherwise,
// with the step's content after `role`.
function turnRow(
  step: Step,
  kind: Exclude<TurnRowKind, RestoredKind>,
  entry: RowEntry | undefined,
  context: Context,
  chain: Chain,
): StoreRow {
  const content = contentOfParts(step.content ?? [], [], context.blobs);
  if (entry !== undefined) {
    return messageRow(restoredAt(entry, chain, context, step.start_time), "role", content);
  }

  const exemplar = exemplarOf(context, kind);

  return messageRow(identified(exemplar, context, chain, step.start_time), "role", content);
}

// A compaction step writes the boundary row and, when the step has a summary, the summary row after it: each is
// the recorded row of its kind where the record has one, the exemplar's otherwise, and the step says the trigger
// and the counts. The store writes all three on the boundary, so a step without one is refused by name. The summary
// row keeps its own time while the boundary's stands and takes the boundary's when the step moved it.
function compactionRows(step: Step, context: Context, chain: Chain): Emitted[] {
  const { trigger, tokens_before, tokens_after, summary } = step.compaction ?? {};
  if (trigger === undefined || tokens_before === undefined || tokens_after === undefined) {
    throw new Error("a boundary short of a field was refused by the walk before any row was built");
  }

  // The boundary row's group and the summary row's (stepGroups), each placing the row written for it.
  const groups = stepGroups(step);
  const groupOf = (type: string) => groups.find((group) => group.entries[0]?.row.type === type);
  const boundaryGroup = groupOf("system");
  const summaryGroup = groupOf("user");
  const boundaryEntry = boundaryGroup?.entries[0];
  const summaryEntry = summaryGroup?.entries[0];
  const start = step.start_time ?? chain.timestamp;
  const boundaryRow =
    boundaryEntry === undefined
      ? identified(exemplarOf(context, "system"), context, chain, start)
      : timed(restored(boundaryEntry, context), start, chain);
  const metadata = isJsonObject(boundaryRow.compactMetadata) ? boundaryRow.compactMetadata : {};
  const boundary = {
    ...boundaryRow,
    compactMetadata: {
      ...metadata,
      trigger,
      preTokens: tokens_before,
      postTokens: tokens_after,
    },
  };
  const emitted: Emitted[] = [placed(boundaryGroup, [boundary])];
  if (summary === undefined) return emitted;

  const moved = boundaryEntry === undefined || boundaryEntry.row.timestamp !== start;
  const summaryRow =
    summaryEntry === undefined
      ? identified(exemplarOf(context, COMPACT_SUMMARY_KIND), context, chain, start)
      : timed(restored(summaryEntry, context), moved ? start : undefined, chain);
  chain.timestamp = start;
  emitted.push(placed(summaryGroup, [messageRow(summaryRow, "role", summary)]));

  return emitted;
}

// The walk requires a model on every response before a row is built, so this names one.
function modelOf(step: Step, context: Context): string {
  const model = step.model?.name ?? context.model;
  if (model === undefined) {
    throw new Error("a response without a model was refused by the walk before any row was built");
  }

  return model;
}

function withField<T extends object>(
  holder: T,
  path: string | readonly (string | number)[],
  value: unknown,
): T {
  return value === undefined ? deleteInUnsafe(holder, path) : setInUnsafe(holder, path, value);
}

// The row's usage with its input fields as written. Where the step's input or a cache count differs from `was`,
// all three come from the step: the uncached input is the step's input less its cache counts (which the walk holds
// it to cover, BELOW_CACHE), and a cache count the step lacks leaves with its field. Where they are `was`, the
// row's own stand. One exception: a zero or null the row spelled for a count the step lacks leaves, since the
// reading left it out and the step names none; a positive count of an earlier row is the row's own and stands.
function withInputFields(base: JsonObject, was: Counts, now: Partial<Metrics>): JsonObject {
  const edited = INPUT_NAMES.some((name) => now[name] !== was[name]);
  const cached = (now.cache_read_tokens ?? 0) + (now.cache_write_tokens ?? 0);
  let usage: JsonObject = edited
    ? { ...base, input_tokens: (now.input_tokens ?? 0) - cached }
    : base;
  for (const [count, field] of CACHE_FIELDS) {
    const spelledNone = now[count] === undefined && (base[field] === 0 || base[field] === null);
    if (edited || spelledNone) usage = withField(usage, field, now[count]);
  }

  return usage;
}

// The recorded usage with the counts that differ from `was` rewritten: the input fields (withInputFields); the
// output where the output or the reasoning differs (countsOf reads the thinking tokens into the output); the
// thinking count set or, where the step dropped it, removed with its field.
function editedUsage(base: JsonObject, was: Counts, now: Partial<Metrics>): JsonObject {
  const outputKept =
    now.output_tokens === was.output_tokens && now.reasoning_tokens === was.reasoning_tokens;
  let usage: JsonObject = {
    ...withInputFields(base, was, now),
    output_tokens: outputKept ? (base.output_tokens ?? 0) : (now.output_tokens ?? 0),
  };

  if (now.reasoning_tokens === was.reasoning_tokens) return usage;

  const details = isJsonObject(usage.output_tokens_details) ? usage.output_tokens_details : {};
  const kept = withField(details, "thinking_tokens", now.reasoning_tokens);
  usage = withField(usage, "output_tokens_details", undefined);

  return Object.keys(kept).length === 0 ? usage : { ...usage, output_tokens_details: kept };
}

function usageIn(row: StoreRow): JsonObject {
  const message = isJsonObject(row.message) ? row.message : {};

  return isJsonObject(message.usage) ? message.usage : {};
}

/** The response's final recorded row, the highest-ranked by block index (recordedBlocks), and its counts: the reading the reader gave the step. */
interface ResponseReading {
  readonly final: RowEntry;
  readonly reading: Counts;
}

function responseReadingOf(recorded: readonly RecordedBlock[]): ResponseReading {
  const final = maxBy(recorded, (block) => block.position)?.entry;
  if (final === undefined) throw new Error("a recorded response holds a row");

  return { final, reading: countsOf(usageIn(final.row)) };
}

// A row's usage as written: its own where the step's counts are `reading`, else editedUsage. Two comparisons: a
// response's rows against the response's reading (its final recorded row's counts, the step's as read), so an
// unchanged step writes every row back; the final row against its own counts, so it carries the step's output and
// reasoning whatever row it was rendered from.
function usageOf(step: Step, recorded: unknown, against: UsageReading): JsonObject {
  const base = isJsonObject(recorded) ? recorded : {};
  const was = against.reading ?? countsOf(base);
  const now: Partial<Metrics> = step.metrics ?? {};
  const kept =
    COUNT_NAMES.every((name) => now[name] === was[name]) &&
    (against.reading !== undefined || !against.edited);

  return kept ? base : editedUsage(base, was, now);
}

// A restored response row: the step's model, stop reason, usage, and block over the record's message. The model
// the harness asked for stays recorded while the model is unchanged, and follows an edited one.
// Every row of one response shares its id, so the reader folds them back into one step: the step's own, or one
// minted for the step, never a retained row's standing in for one the step dropped.
function responseIdOf(step: Step): string {
  return step.metrics?.response_id ?? `${RESPONSE_PREFIX}${randomUUID()}`;
}

// The word a kept row writes for the step's stop reason: its own while it reads back as the step's (an unchanged
// row writes as read, `end_turn` beside a tool_use block included), else the table's; null where the step names none.
function rowStopWordOf(step: Step, message: JsonObject): string | null {
  if (step.stop_reason === undefined) return null;

  const kept = typeof message.stop_reason === "string" ? message.stop_reason : undefined;
  const call = (step.actions?.length ?? 0) > 0;
  if (kept !== undefined && stopReasonOf(kept, call) === step.stop_reason) return kept;

  return rowStopReasonOf(step.stop_reason);
}

function restoredResponseRow(
  step: Step,
  row: StoreRow,
  block: Block,
  id: string,
  context: Context,
  against: UsageReading,
): StoreRow {
  const message = isJsonObject(row.message) ? row.message : {};
  const model = modelOf(step, context);
  const fields = {
    ...message,
    id,
    model,
    stop_reason: rowStopWordOf(step, message),
    usage: usageOf(step, message.usage, against),
  };

  return {
    ...row,
    ...("requestedModel" in row && model !== message.model ? { requestedModel: model } : {}),
    message: insertAfter(fields, "model", "content", [block]),
  };
}

function responseMessage(
  step: Step,
  exemplar: StoreRow,
  block: Block,
  id: string,
  context: Context,
): Record<string, unknown> {
  const message = isJsonObject(exemplar.message) ? exemplar.message : {};
  const metrics = step.metrics;

  return {
    ...message,
    id,
    model: modelOf(step, context),
    content: [block],
    stop_reason: step.stop_reason === undefined ? null : rowStopReasonOf(step.stop_reason),
    usage: anthropic.renderUsage({
      input_tokens: metrics?.input_tokens ?? 0,
      output_tokens: metrics?.output_tokens ?? 0,
      cache_read_tokens: metrics?.cache_read_tokens ?? 0,
      cache_write_tokens: metrics?.cache_write_tokens ?? 0,
      reasoning_tokens: metrics?.reasoning_tokens ?? 0,
    }),
  };
}

// A step's start and end as the rows get them: its own, or for a start it dropped the time of the row before it,
// and for an end it dropped its start.
function stepTimes(step: Step, chain: Chain): { readonly start: string; readonly end: string } {
  const start = step.start_time ?? chain.timestamp;

  return { start, end: step.end_time ?? start };
}

function synthesizedAssistantRows(step: Step, context: Context, chain: Chain): StoreRow[] {
  const exemplar = exemplarOf(context, "assistant");
  const id = responseIdOf(step);
  const blocks = responseBlocks(step, context.blobs);
  const { start } = stepTimes(step, chain);

  return blocks.map((block, index) => ({
    ...identified(exemplar, context, chain, index === 0 ? start : undefined),
    message: responseMessage(step, exemplar, block, id, context),
    apiBlockIndex: index,
    requestedModel: modelOf(step, context),
  }));
}

// The harness keeps a tool's own result beside the block; a synthesized row keeps the result's text there.
function resultText(action: Action): string {
  const text = (action.output ?? [])
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");

  return action.errored === true ? `Error: ${text}` : text;
}

// The result blocks a recorded result row writes back, by the plan (resultPlan): each call the row holds
// (`holds`, in the row's order) over the block the record kept for it.
function recordedResults(
  step: Step,
  holds: readonly string[],
  places: ReadonlyMap<string, ResultPlace>,
  blobs: Blobs,
): Block[] {
  return holds.flatMap((id) => {
    const answered = (step.actions ?? []).find((action) => action.action_id === id);
    const template = places.get(id)?.template;

    return answered === undefined || template === undefined
      ? []
      : [resultBlock(answered, template, blobs)];
  });
}

// A recorded result row writes back whole under its uuid at `at` (GAPS several-block-result-row): its result
// blocks (recordedResults), then the blocks of the turn read as its tail. The harness's own structured copy of the
// result, `toolUseResult`, stands while the results hash as recorded and is the row's first result's text
// otherwise. A result no record holds writes the exemplar's row around a block of its own.
function resultRow(
  step: Step,
  { action, holds, entries }: ResultGroup,
  places: ReadonlyMap<string, ResultPlace>,
  context: Context,
  chain: Chain,
  at: string,
): StoreRow {
  const [entry] = entries;
  if (entry !== undefined) {
    const row = restored(entry, context);
    const message = isJsonObject(row.message) ? row.message : {};
    const results = recordedResults(step, holds, places, context.blobs);
    const unchanged = entry.digest !== undefined && entry.digest === resultDigest(results);
    const tail = context.tails.get(String(row.uuid));
    const trailing = (tail?.content ?? []).map((part) => blockOfPart(part, [], context.blobs));

    return {
      ...timed(row, at, chain),
      message: { ...message, content: [...results, ...trailing] },
      ...(unchanged ? {} : { toolUseResult: resultText(action) }),
    };
  }

  const exemplar = exemplarOf(context, "tool_result");
  const message = isJsonObject(exemplar.message) ? exemplar.message : {};

  return {
    ...identified(exemplar, context, chain, at),
    message: { ...message, content: [resultBlock(action, undefined, context.blobs)] },
    toolUseResult: resultText(action),
  };
}

// The fields a new row of a recorded response takes from the response's first row: the response's and the
// identity ones, which are set again per row; a call's or a field the roster does not name stays behind.
function responseTemplate(row: StoreRow): StoreRow {
  const kinds: Readonly<Record<string, AssistantFieldKind | undefined>> = ASSISTANT_ROW_FIELDS;

  return pickBy(
    row,
    (_value, key) => kinds[key] === "response" || kinds[key] === "identity",
  ) as StoreRow;
}

/** One row a response is written as: the block it holds, the row its fields come from, and, where a retained row stood for the block, that row's entry. */
interface PlannedRow {
  readonly block: Block;

  /** The block's own retained row, the first retained row's response fields, or the assistant exemplar. */
  readonly template: StoreRow;

  /** The retained row of the block's identity, where one stood for it. */
  readonly kept?: RowEntry;
}

/** A row restored as it was retained: its entry always present. */
interface RestoredRow extends PlannedRow {
  readonly kept: RowEntry;
}

/** The rows a response is written as, in writing order: restored as retained, or rendered one per block; with the retained blocks and the block identities they were planned from. */
type ResponsePlan =
  | {
      readonly restored: true;
      readonly rows: readonly RestoredRow[];
      readonly recorded: readonly RecordedBlock[];
      readonly identities: readonly (string | undefined)[];
    }
  | {
      readonly restored: false;
      readonly rows: readonly PlannedRow[];
      readonly recorded: readonly RecordedBlock[];
      readonly identities: readonly (string | undefined)[];
    };

// The one plan every writer of a response's rows follows, and the derive reads a turn's effort from (GAPS
// `per-turn-control`): the retained rows restored as they stand (in file order, as `recordOf` lists them) where
// `restored` says they stand for the blocks (the result plan's decision, restoredInPlace: as many, the same
// identities in order); else one row per block, a block a retained row stood for keeping that row, any other
// taking the first retained row's response fields, the assistant exemplar's where none was retained. The exemplar
// is asked for only on that last path, so a profile without one still restores a response whose every block has
// its row.
function plannedRows(
  step: Step,
  record: RowRecord | undefined,
  restored: boolean,
  exemplar: () => StoreRow,
  blobs: Blobs,
): ResponsePlan {
  const blocks = responseBlocks(step, blobs);
  const recorded = record === undefined ? [] : recordedBlocks(record);
  const identities = blockIdentities(blocks);
  if (restored) {
    const rows = recorded.map(
      (kept): RestoredRow => ({
        block: blocks[kept.position] as Block,
        template: kept.entry.row,
        kept: kept.entry,
      }),
    );

    return { restored: true, rows, recorded, identities };
  }

  const first = recorded[0]?.entry.row;
  const fallback = first === undefined ? exemplar() : responseTemplate(first);
  const own = new Map(recorded.map(({ entry, identity }) => [identity, entry]));
  const rows = blocks.map((block, index): PlannedRow => {
    const kept = own.get(identities[index] ?? "");

    return { block, template: kept?.row ?? fallback, ...(kept === undefined ? {} : { kept }) };
  });

  return { restored: false, rows, recorded, identities };
}

// A built run of rows at its group's place in the file, the group's side rows ahead of it, the chain rows among
// those (off the chain, GAPS forked-chain) named for the link pass.
function placed(group: RowGroup | undefined, rows: readonly StoreRow[]): Emitted {
  const before = (group?.entries ?? []).flatMap((entry) => entry.before);

  return { line: group?.line, rows: [...before, ...rows], dead: chainUuidsOf(before) };
}

// A response whose blocks changed in number or order is rendered from its blocks, one row per block, by the plan,
// into the first recorded row's group; a later recorded row's group keeps its side rows at its line and holds no
// row. A block a recorded row stood for keeps that row's fields and its own time, any other takes the first
// recorded row's response fields, which keep the response's id. A reference to a recorded row follows the block it
// was about.
function renderedAgentRows(
  step: Step,
  plan: ResponsePlan,
  groups: readonly RowGroup[],
  context: Context,
  chain: Chain,
  { reading }: ResponseReading,
): Emitted[] {
  const { recorded, identities } = plan;
  const { start } = stepTimes(step, chain);
  const id = responseIdOf(step);
  const final = plan.rows.length - 1;
  const now: Partial<Metrics> = step.metrics ?? {};
  const edited = COUNT_NAMES.some((name) => now[name] !== reading[name]);
  const rows: StoreRow[] = plan.rows.map(({ block, template, kept }, index) => {
    const own = typeof kept?.row.timestamp === "string" ? kept.row.timestamp : undefined;

    return {
      ...identified(
        restoredResponseRow(
          step,
          template,
          block,
          id,
          context,
          index === final ? { edited } : { reading },
        ),
        context,
        chain,
        index === 0 ? start : own,
      ),
      apiBlockIndex: index,
    };
  });
  const uuids = new Map(identities.map((identity, index) => [identity, rows[index]?.uuid]));
  const renamed = recorded.flatMap(({ entry, identity }) => {
    const target = uuids.get(identity);

    return typeof entry.row.uuid === "string" && typeof target === "string"
      ? [[entry.row.uuid, target] as const]
      : [];
  });

  const [head, ...rest] = groups;

  return [{ ...placed(head, rows), renamed }, ...rest.map((group) => placed(group, []))];
}

// The recorded rows stand for byte identity while the step has as many blocks as rows, with the same identities in
// the same order (the plan's restored case); otherwise per-row fields would land on the wrong rows, so the response
// is rendered. Each group's row is restored with the block the plan gives its entry. The step's start goes to the
// first row of the file, where the reader took it from; a later row keeps its own.
function restoredAgentRows(
  step: Step,
  plan: Extract<ResponsePlan, { restored: true }>,
  groups: readonly RowGroup[],
  context: Context,
  chain: Chain,
  { final, reading }: ResponseReading,
): Emitted[] {
  const byEntry = new Map(plan.rows.map((row) => [row.kept, row]));
  const { start } = stepTimes(step, chain);
  const id = responseIdOf(step);

  return groups.map((group, index) =>
    placed(
      group,
      group.entries.flatMap((entry) => {
        const planned = byEntry.get(entry);

        return planned === undefined
          ? []
          : [
              restoredResponseRow(
                step,
                timed(restored(entry, context), index === 0 ? start : undefined, chain),
                planned.block,
                id,
                context,
                entry === final ? { edited: false } : { reading },
              ),
            ];
      }),
    ),
  );
}

// A response's own rows: synthesized where no record holds any, else restored or rendered as the plan says, each
// at its group's place (resultPlanOf).
function responseRows(
  step: Step,
  { response, restored }: ResultPlan,
  context: Context,
  chain: Chain,
): Emitted[] {
  const record = recordOf(step);
  if (record === undefined) {
    return [placed(response[0], synthesizedAssistantRows(step, context, chain))];
  }

  const plan = plannedRows(
    step,
    record,
    restored,
    () => exemplarOf(context, "assistant"),
    context.blobs,
  );

  const read = responseReadingOf(plan.recorded);

  return plan.restored
    ? restoredAgentRows(step, plan, response, context, chain, read)
    : renderedAgentRows(step, plan, response, context, chain, read);
}

// The step's rows in file order. The reader takes the step's start from the first row and its end from the last,
// so a response row that reads back last carries the step's end, unless it is also the first, which carries the
// start; the chain's clock moves to the last row's time.
function endedInFileOrder(groups: readonly Emitted[], end: string, chain: Chain): Emitted[] {
  const ordered = inFileOrder(groups);
  const places = ordered.flatMap((group, at) => {
    const live = liveChainRows(group);

    return group.rows.flatMap((row, index) => (live.has(row) ? [{ at, index, row }] : []));
  });
  const first = places[0];
  const last = places.at(-1);
  if (last === undefined || first === undefined) return ordered;

  const carriesEnd = last.row.type === "assistant" && last !== first;
  const time = carriesEnd ? end : last.row.timestamp;
  if (typeof time === "string") chain.timestamp = time;
  if (!carriesEnd) return ordered;

  return ordered.map((group, at) =>
    at === last.at
      ? {
          ...group,
          rows: group.rows.map((row, index) =>
            index === last.index ? { ...row, timestamp: end } : row,
          ),
        }
      : group,
  );
}

// A step's rows keep the order the file had them in (a result row may have sat between two response rows); rows
// the step gained take the last line the step's rows reach and keep their place among the rows at that line
// (resultPlanOf), before a recorded result at that line only by call order (the sort is stable). Steps follow the
// step list, so a row never leaves its step for the end of the file. A result without an end sits at the end of
// the result before it, or at the step's start (the plan's times, which the walk reads the same). A result another
// call's record row holds writes in that row.
function agentRows(step: Step, context: Context, chain: Chain): Emitted[] {
  const { start, end } = stepTimes(step, chain);
  const plan = resultPlanOf(step);
  const emitted = responseRows(step, plan, context, chain);
  for (const group of plan.results) {
    const { action } = group;
    const holder = plan.places.get(action.action_id)?.holder;
    const at = plan.times.get(action.action_id) ?? start;
    const rows =
      holder !== undefined && holder !== action.action_id
        ? []
        : [resultRow(step, group, plan.places, context, chain, at)];
    emitted.push(placed(group, rows));
  }

  return endedInFileOrder(emitted, end, chain);
}

// A step whose source no longer maps to its recorded row's kind is rendered as the kind it maps to now, under a new
// identity the references to the recorded row follow.
function stepRows(step: Step, context: Context, chain: Chain): Emitted[] {
  // The turn read from the blocks after a result row's results writes no row of its own: the row takes its blocks
  // back (resultRow).
  if (tailOf(step) !== undefined) return [];
  if (step.source === "agent") return agentRows(step, context, chain);

  if (step.compaction !== undefined) return compactionRows(step, context, chain);

  // A turn's recorded row is its one group (stepGroups), which places the row written for it.
  const [group] = stepGroups(step);
  const entry = group?.entries[0];
  const mapped = turnRowOf(step, entry, injectedOf(step));
  if ("entry" in mapped) {
    const row = restoredAt(mapped.entry, chain, context, step.start_time);

    return [placed(group, [restoredTurnRow(mapped.kind, row, step, context)])];
  }

  const kept = entry !== undefined && rowKindOf(entry.row) === mapped.kind ? entry : undefined;
  const row = turnRow(step, mapped.kind, kept, context, chain);
  const renamed =
    entry !== undefined &&
    kept === undefined &&
    typeof entry.row.uuid === "string" &&
    typeof row.uuid === "string"
      ? [[entry.row.uuid, row.uuid] as const]
      : [];

  return [{ ...placed(group, [row]), renamed }];
}

// The links a chain row off the chain keeps: the ones it was read with (its parent, for a boundary the row it
// names as its logical parent, for a result row the row holding its call), each following a row re-identified
// since. A row is never moved onto the chain: a branch whose anchor a cut took keeps naming it, so the branch
// stays off every chain the reader takes (store/chain.ts reads a tree hanging from no row of the file as no
// chain's).
function deadLinked(row: StoreRow, renamed: ReadonlyMap<string, string>): StoreRow {
  const follow = (link: unknown): string | null =>
    typeof link === "string" ? (renamed.get(link) ?? link) : null;
  const logical = follow(row.logicalParentUuid);
  const source = follow(row[RESULT_SOURCE_FIELD]);

  return {
    ...row,
    parentUuid: follow(row.parentUuid),
    ...(logical === null ? {} : { logicalParentUuid: logical }),
    ...(source === null ? {} : { [RESULT_SOURCE_FIELD]: source }),
  };
}

// A chain row on the chain hangs from `parent`: the chain row before it, or for a result row of a parallel call the
// row holding its call (linked); a compaction boundary starts a new chain and names that row as its logical parent,
// or none when it is first.
function chainLinked(row: StoreRow, parent: string | null): StoreRow {
  if (row.type !== "system" || row.subtype !== COMPACT_BOUNDARY) {
    return { ...row, parentUuid: parent };
  }

  const { logicalParentUuid: _stale, ...rest } = row;

  return {
    ...(parent === null ? rest : { ...row, logicalParentUuid: parent }),
    parentUuid: null,
  };
}

// The response id a row's message carries, where it carries one.
function idOf(row: StoreRow): string | undefined {
  const message = isJsonObject(row.message) ? row.message : {};

  return typeof message.id === "string" ? message.id : undefined;
}

// The message id of each assistant row, by uuid.
function messagesOf(rows: readonly StoreRow[]): Map<string, string> {
  const messages = new Map<string, string>();
  for (const row of rows) {
    const id = idOf(row);
    if (row.type === "assistant" && typeof row.uuid === "string" && id !== undefined) {
      messages.set(row.uuid, id);
    }
  }

  return messages;
}

/**
 * The run of live chain rows of one response, fed the live chain rows in file order: a result row hangs from the
 * row holding its call while nothing but the response's own rows stand between them (the harness's parallel call,
 * GAPS `store-fields`); a notice between a call and its result breaks the run, an unmeasured shape, and the chain
 * then keeps going through it.
 */
class ResponseRun {
  readonly #messages: ReadonlyMap<string, string>;

  /** The assistant rows of the response the run is in, by uuid, emptied as a row of another response or of none begins. */
  readonly #rows = new Set<string>();

  #response: string | undefined;

  constructor(messages: ReadonlyMap<string, string>) {
    this.#messages = messages;
  }

  /** The row `row`, the next live chain row, hangs from directly: `holder`, the row holding its first result's call, where that row stands in the run; none otherwise. */
  directParent(row: StoreRow, holder: string | undefined): string | undefined {
    const ofResult = holder === undefined ? undefined : this.#messages.get(holder);
    const response = row.type === "assistant" ? idOf(row) : ofResult;
    if (response === undefined || response !== this.#response) {
      this.#response = response;
      this.#rows.clear();
    }
    if (row.type === "assistant" && typeof row.uuid === "string") this.#rows.add(row.uuid);

    return holder !== undefined && this.#rows.has(holder) ? holder : undefined;
  }
}

// Every chain row is linked by its place in the file (chainLinked): from the row `directParent` gives it, else from
// the chain row before it. A chain row off the chain the file was read by (`dead`, GAPS forked-chain) keeps its own
// links (deadLinked) and is the row before nothing. Computed over the final order, the links hold whatever rows
// were kept, rendered, or added, and equal the recorded ones on an unchanged session.
function linked(
  rows: readonly StoreRow[],
  dead: ReadonlySet<string>,
  renamed: ReadonlyMap<string, string>,
  directParent: (row: StoreRow) => string | undefined,
): StoreRow[] {
  let previous: string | null = null;
  const out: StoreRow[] = [];
  for (const row of rows) {
    if (!isChainKind(row.type)) {
      out.push(row);
      continue;
    }

    const uuid = typeof row.uuid === "string" ? row.uuid : null;
    if (uuid !== null && dead.has(uuid)) {
      out.push(deadLinked(row, renamed));
      continue;
    }

    out.push(chainLinked(row, directParent(row) ?? previous));
    previous = uuid;
  }

  return out;
}

// A row's reference to another row follows the row it names: renamed where that row was re-identified, dropped
// where it no longer exists. Only the fields the schema lists are touched; a tool's input or a text is opaque.
// The chain links are the link pass's own, a result's source the call pass's, and a request reference the index
// pruning's.
function settledReferences(
  row: StoreRow,
  uuids: ReadonlySet<string>,
  renamed: ReadonlyMap<string, string>,
): StoreRow {
  const follow = (uuid: unknown): string | undefined => {
    if (typeof uuid !== "string") return undefined;

    const target = renamed.get(uuid) ?? uuid;

    return uuids.has(target) ? target : undefined;
  };
  let out = row;
  for (const field of referencesOf(row.type)) {
    if (field.target !== "row" || OWN_PASSES.has(field.path)) continue;

    // An absent field stays absent: the library's setter would build the path to it.
    const value = getInUnsafe<unknown>(out, field.path);
    if (value === undefined) continue;

    const settledValue = field.list
      ? (Array.isArray(value) ? value : []).flatMap((uuid) => follow(uuid) ?? [])
      : follow(value);
    out = withField(out, field.path, settledValue);
  }

  return out;
}

/** A run of rows the harness sends as one message: a response's blocks, or consecutive tool results. */
interface MessageRun {
  readonly role: string;
  readonly id: string | undefined;
  readonly content: Block[];
}

function blocksOfMessage(message: JsonObject): Block[] {
  const { content } = message;
  if (typeof content === "string") return [{ type: "text", text: content }];

  return Array.isArray(content) ? [...(content as Block[])] : [];
}

// A response row joins the run with its response id; a result row joins a run of results.
function joins(run: MessageRun | undefined, row: StoreRow, content: readonly Block[]): boolean {
  if (run === undefined) return false;
  if (row.type === "assistant") return run.role === "assistant" && run.id === idOf(row);

  return run.role === "user" && content[0]?.type === "tool_result";
}

// The hashes the written file's own rows answer for: each message row, response, and run of results as the file
// holds them, each hashed as sent, its role and content (a stored response row's reply fields never went out). The
// messages the history composes to, where a blob's message comes from, are each string's (composedUnder).
function fileHashes(rows: readonly StoreRow[]): Set<string> {
  const hashes = new Set<string>();
  let run: MessageRun | undefined;
  const close = (): void => {
    if (run !== undefined) hashes.add(messageHash({ role: run.role, content: run.content }));
    run = undefined;
  };
  for (const row of rows) {
    const message = isJsonObject(row.message) ? row.message : undefined;
    if (row.type === "api-request-blob") continue;

    if ((row.type !== "user" && row.type !== "assistant") || message === undefined) {
      close();
      continue;
    }

    const content = blocksOfMessage(message);
    hashes.add(
      messageHash({ role: row.type, content: message.content as HashedMessage["content"] }),
    );
    if (joins(run, row, content)) {
      run?.content.push(...content);
      continue;
    }

    close();
    run = { role: row.type, id: idOf(row), content };
  }

  close();

  return hashes;
}

// The row that holds each call: the assistant row whose block is that tool_use.
function callHolders(rows: readonly StoreRow[]): Map<string, string> {
  const holders = new Map<string, string>();
  for (const row of rows) {
    if (typeof row.uuid !== "string") continue;

    for (const id of callIdsOf(row)) holders.set(id, row.uuid);
  }

  return holders;
}

// Whether a call reference the schema lists on the row names a call no row holds.
function namesNoCall(row: StoreRow, holders: ReadonlyMap<string, string>): boolean {
  return referencesOf(row.type).some((field) => {
    const value = field.target === "call" ? getInUnsafe<unknown>(row, field.path) : undefined;

    return value !== undefined && !holders.has(String(value));
  });
}

// The call a result row's first block answers; none for any other row (a user row opening with a text is no result
// row, whatever blocks follow).
function firstResultCall(row: StoreRow): string | undefined {
  if (row.type !== "user") return undefined;

  const [block] = recordedBlocksOf(row);

  return block?.type === "tool_result" ? String(block[RESULT_CALL_FIELD]) : undefined;
}

// The row holding the call a result row's first block answers, where `row` is one and a row holds the call.
function resultHolderOf(row: StoreRow, holders: ReadonlyMap<string, string>): string | undefined {
  const call = firstResultCall(row);

  return call === undefined ? undefined : holders.get(call);
}

// A result row names the row that holds its call, whichever row that is now; any other row keeps its fields.
function sourced(row: StoreRow, holders: ReadonlyMap<string, string>): StoreRow {
  const call = firstResultCall(row);

  return call === undefined ? row : withField(row, RESULT_SOURCE_FIELD, holders.get(call));
}

// The reader resumes a file from the row its last `last-prompt` row names, or that row's last descendant
// (store/chain.ts); where the edit took the named row (its record dropped, so its step's rows are minted anew), the
// reference would go (settledReferences) and the file would resume from its last chain row, a carried one where a
// branch trails. So that row names the chain's own last row instead, and the file resumes the conversation the
// trajectory was read as; a row the selector still names stands.
function reselected(
  rows: readonly StoreRow[],
  uuids: ReadonlySet<string>,
  renamed: ReadonlyMap<string, string>,
  dead: ReadonlySet<string>,
): StoreRow[] {
  const at = rows.findLastIndex((row) => row.type === LAST_PROMPT_KIND);
  const selector = rows[at];
  const named = selector?.leafUuid;
  if (
    selector === undefined ||
    typeof named !== "string" ||
    uuids.has(renamed.get(named) ?? named)
  ) {
    return [...rows];
  }

  const leaf = rows.findLast((row) => isChainKind(row.type) && !dead.has(String(row.uuid)))?.uuid;

  return typeof leaf === "string" ? rows.with(at, { ...selector, leafUuid: leaf }) : [...rows];
}

// Whether a spelling of the file's rows leaves off the chain the harness reads (store/chain.ts) exactly the rows
// the document holds off it, `dead`: the rows the reader carried, which the reread must carry again.
function readsAsIntended(rows: readonly StoreRow[], dead: ReadonlySet<string>): boolean {
  const off = new Set(
    [...deadLinesOf(rows)].flatMap((line) => {
      const uuid = rows[line - 1]?.uuid;

      return typeof uuid === "string" ? [uuid] : [];
    }),
  );

  return isDeepStrictEqual(off, dead);
}

// Every cross-row reference settled from the final rows, once: the file's selector (reselected), a result's source
// as the row that holds its call (a carried result row keeps the source it was read with, deadLinked), a
// bookkeeping row whose call is gone going with it, and then the chain links. The links are spelled with the direct
// result links first, and that spelling stands only where it leaves the document's own rows off the chain
// (readsAsIntended): one that would put a rerun's row off the chain behind its earlier denial, or a last-prompt
// anchor's continuation off it, would change what the reread selects, so the file-order links stand there.
function settled(
  rows: readonly StoreRow[],
  renamed: ReadonlyMap<string, string>,
  dead: ReadonlySet<string>,
): StoreRow[] {
  const holders = callHolders(rows);
  const uuids = new Set(chainUuidsOf(rows));
  const referenced = reselected(rows, uuids, renamed, dead)
    .filter((row) => !namesNoCall(row, holders))
    .map((row) => {
      const settledRow = settledReferences(row, uuids, renamed);

      return dead.has(String(row.uuid)) ? settledRow : sourced(settledRow, holders);
    });
  const run = new ResponseRun(messagesOf(rows));
  const direct = linked(referenced, dead, renamed, (row) =>
    run.directParent(row, resultHolderOf(row, holders)),
  );

  return readsAsIntended(direct, dead)
    ? direct
    : linked(referenced, dead, renamed, () => undefined);
}

// The rows as the reader takes them back (store/chain.ts): every chain row a step wrote is on the chain the file
// resumes from, and every carried row stays off it. An edit can move either (a step reordered puts the row a
// carried branch hangs from below the selector; the chain cut back to that row puts it where the selector then
// points, reselected; the branch then trails as the chain's end), and the reader would then give back another
// conversation than the one written, in silence; so the first row out of place refuses by name, before anything
// is written.
function checkResume(rows: readonly StoreRow[], dead: ReadonlySet<string>): void {
  const off = deadLinesOf(rows);
  for (const [at, row] of rows.entries()) {
    const line = at + 1;
    if (!isChainKind(row.type)) continue;

    const carried = dead.has(String(row.uuid));
    if (carried === off.has(line)) continue;

    const place = carried
      ? "a row the trajectory was read with off the chain, which the reader would now resume through"
      : "a step's row, which the reader would now leave off the chain";
    throw new Error(
      [
        `the file written would not read back as the trajectory: row ${String(row.uuid)} (line ${line}) is ${place},`,
        "since the edit moved the row a carried branch hangs from below the one the file's last last-prompt row names,",
        "cut the chain back to that row (which the last-prompt row then names),",
        "or left a carried row as the file's last chain row (GAPS forked-chain);",
        "keep the steps and the trailing rows in the order they were read, or drop the carried rows",
      ].join(" "),
    );
  }
}

// The groups' chain rows at `time`, where one is given; a chain row off the chain keeps its own.
function retimed(groups: readonly Emitted[], time: unknown): Emitted[] {
  if (typeof time !== "string") return [...groups];

  return groups.map((group) => {
    const live = liveChainRows(group);

    return {
      ...group,
      rows: group.rows.map((row) => (live.has(row) ? { ...row, timestamp: time } : row)),
    };
  });
}

// The turns read from the blocks after a result row's results, by the row each names as its tail.
function tailsOf(steps: readonly Step[]): Map<string, Step> {
  return new Map(
    steps.flatMap((step) => {
      const row = tailOf(step);

      return row === undefined ? [] : [[row, step] as const];
    }),
  );
}

/** A trajectory's file as the writer lays it out, its request index whole: its rows, settled, and each step's stored effort as its own written rows carry it (one entry per step, none for a step writing no response row). */
export interface FileRows {
  readonly rows: readonly StoreRow[];
  readonly efforts: StepEfforts;
}

function trajectoryRows(trajectory: TrajectoryWithSteps, given: Context): FileRows {
  const context: Context = { ...given, tails: tailsOf(trajectory.steps) };
  const chain: Chain = {
    timestamp: trajectory.trajectory.start_time ?? new Date().toISOString(),
  };
  let clock = chain.timestamp;
  const efforts: (string | undefined)[] = trajectory.steps.map(() => undefined);
  const emitted = emittedGroups(
    trajectory.steps,
    (step, index) => {
      clock = chain.timestamp;
      const groups = stepRows(step, context, chain);
      efforts[index] = lastRowEffort(groups.flatMap((group) => [...liveChainRows(group)]));

      return groups;
    },
    // A notice went back before rows already written: an untimed one takes the time of the chain row it now
    // follows (the last one among the groups before it, a group holding no chain row passed over), and the clock
    // stays at the last row written.
    (step, groups, before) => {
      chain.timestamp = clock;
      const row = before.flatMap((group) => [...liveChainRows(group)]).at(-1);

      return step.start_time === undefined ? retimed(groups, row?.timestamp) : groups;
    },
  );

  const record = recordOfTrajectory(trajectory.trajectory);
  const renamed = new Map(emitted.flatMap((group) => group.renamed ?? []));
  const after = record?.after ?? [];
  const dead = new Set([...emitted.flatMap((group) => group.dead ?? []), ...chainUuidsOf(after)]);
  // A row off the chain is written under the file's identity as a restored row is.
  const rows = [...emitted.flatMap((group) => group.rows), ...after].map((row) =>
    dead.has(String(row.uuid)) ? withIdentity(row, context) : row,
  );
  const written = settled(rows, renamed, dead);
  checkResume(written, dead);

  return { rows: written, efforts };
}

// The hashes of the messages the history composes to under `profile`: that profile's layout, every form the harness
// sent them in (sentForms), the per-turn control with each turn's stored effort (the file's last, else the
// profile's, for rows without one). A request hashed its messages under the string it went out under, so the forms
// that answer it are that string's.
function composedUnder(
  file: FileRows,
  trajectory: TrajectoryWithSteps,
  blobs: Blobs,
  profile: Profile,
): Set<string> {
  const { body } = profile.request.turn;
  const control = turnControlOf(body);
  const controls: TurnControls | undefined =
    control === undefined
      ? undefined
      : {
          control,
          efforts: file.efforts,
          fallback: lastRowEffort(file.rows) ?? control.effort,
        };
  const composed = composeMessages(trajectory, blobs, layoutOf(bodyMessages(body)), "all", {
    controls,
  })
    .seen.flatMap(sentForms)
    .map(messageHash);

  return new Set(composed);
}

// The write asked `profilesUnder` for every string `recordedModels` names, so a string without one here is that
// read's defect, never the session's.
function profileUnder(recorded: RecordedProfiles, model: string): Profile {
  const profile = recorded.get(model);
  if (profile === undefined) {
    throw new Error(
      `no profile was read under ${model}, a model string the session's request index records`,
    );
  }

  return profile;
}

// A request the written conversation cannot answer for under the model string its params name (GAPS
// `per-turn-control`), hash by hash and base by base, is dropped, and a response's `requestRef` to it goes with it;
// shapes and blobs name no row and stay. The file's own rows hash once; the forms are composed once per string.
function prunedIndex(
  file: FileRows,
  trajectory: TrajectoryWithSteps,
  blobs: Blobs,
  recorded: RecordedProfiles,
): StoreRow[] {
  const own = fileHashes(file.rows);
  const composed = memoize((model: string) =>
    composedUnder(file, trajectory, blobs, profileUnder(recorded, model)),
  );
  const kept = new Set<string>();
  for (const row of file.rows) {
    if (row.type !== "api-request") continue;

    const request = row as ApiRequestRow;
    const answered =
      request.tail.every((hash) => own.has(hash) || composed(request.params.model).has(hash)) &&
      (request.base === undefined || kept.has(request.base));
    if (answered) kept.add(request.id);
  }

  return file.rows.flatMap((row) => {
    if (row.type === "api-request") return kept.has(String(row.id)) ? [row] : [];
    if (
      row.type !== "assistant" ||
      typeof row.requestRef !== "string" ||
      kept.has(row.requestRef)
    ) {
      return [row];
    }

    const { requestRef: _dropped, ...rest } = row;

    return [rest];
  });
}

// fs-extra's outputFileSync is these two calls behind a name, no input handled differently, so node's own stay.
function writeText(path: string, text: string): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

/** Writes `rows` as the store's JSON Lines, one row per line, the directory made; no string holds the file. */
export async function writeRows(path: string, rows: readonly StoreRow[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeStaged(path, framed(rows));
}

// A recorded sidechain keeps its path under the session's folder, whatever that folder is now named; one from
// elsewhere lands directly under subagents/, both as `sidechainDestination` resolves them for the walk, which
// refused a trajectory whose path leaves the folder before any row was built.
function sidechainFile(trajectory: TrajectoryWithSteps, dir: string): string {
  const destination = sidechainDestination(trajectory, recordOfTrajectory(trajectory.trajectory));
  if (destination === undefined) {
    throw new Error(
      `sidechain ${trajectory.trajectory_id} names no transcript under its session folder, which the walk refuses first`,
    );
  }

  return resolve(dir, destination);
}

// A sidechain's meta file names the call that spawned it, so the file written follows the link the walk held.
//   a parent action                        -> the retained meta, or the exemplar, naming the action
//   none, a retained meta naming a call    -> the retained meta (a call on a branch off the chain, GAPS forked-chain)
//   none, a retained meta naming no call   -> the retained meta as read (unlinked, GAPS `unlinked-sidechain`)
//   none, no retained meta                 -> no file, since the reader takes the parent action from that file alone
function sidechainMeta(
  trajectory: TrajectoryWithSteps,
  context: Context,
): SubagentMeta | undefined {
  const meta = recordOfTrajectory(trajectory.trajectory)?.meta;
  const toolUseId = trajectory.trajectory.parent_action_id ?? meta?.toolUseId;
  if (toolUseId === undefined) return meta;

  const base = meta ?? context.profile.exemplars[SUBAGENT_META_KIND] ?? {};

  return { ...base, toolUseId };
}

/** One file to write: a session or sidechain transcript's rows, or a sidechain's meta. */
interface Pending {
  readonly path: string;
  readonly write: () => Promise<void>;
}

// A sidechain's transcript and, where it has one, its meta file, built and not yet written.
function sidechainFiles(
  trajectory: TrajectoryWithSteps,
  dir: string,
  context: Context,
  recorded: RecordedProfiles,
): Pending[] {
  const file = sidechainFile(trajectory, dir);
  const rows = prunedIndex(
    trajectoryRows(trajectory, context),
    trajectory,
    context.blobs,
    recorded,
  );
  const pending: Pending[] = [{ path: file, write: () => writeRows(file, rows) }];
  const meta = sidechainMeta(trajectory, context);
  if (meta === undefined) return pending;

  const metaFile = file.replace(SESSION_FILE_SUFFIX, SUBAGENT_META_SUFFIX);
  pending.push({ path: metaFile, write: () => writeFile(metaFile, JSON.stringify(meta)) });

  return pending;
}

// What every row of the session's own file shares, for the document written under `target`.
function mainContext(document: SessionDocument, profile: Profile, target: SessionTarget): Context {
  const main = rootTrajectory(document.trajectory);

  return {
    sessionId: sessionIdOf(main.trajectory_id),
    cwd: target.workspace,
    profile,
    blobs: document.blobs,
    agentId: undefined,
    model: main.trajectory.agent.model?.name,
    tails: new Map(),
  };
}

/**
 * The rows the session's own file holds when `document` is written under `target`, built as `writeSession` builds
 * them and written nowhere, the request index whole: what the harness reads back on resume, which the derive reads
 * the same way (the file's last effort, the first result row for each call), and the index neither reads (GAPS
 * `per-turn-control`). The document is one the walk let through.
 */
export function mainFileRows(
  document: SessionDocument,
  profile: Profile,
  target: SessionTarget,
): FileRows {
  return trajectoryRows(
    rootTrajectory(document.trajectory),
    mainContext(document, profile, target),
  );
}

// The model strings the request indexes of the admitted trajectories the write lays out record (each request row's
// `params.model`), in document order: the strings the write asks `profilesUnder` for, which reads each once, each
// request row composed under its own.
function recordedModels(trajectories: readonly TrajectoryWithSteps[]): readonly string[] {
  return trajectories.flatMap((trajectory) =>
    sideRowsOf(trajectory).flatMap((row) =>
      row.type === "api-request" ? [(row as ApiRequestRow).params.model] : [],
    ),
  );
}

/**
 * Admit the document for `writeSession`, nothing created: the store's refusal, whole, the walk naming the document
 * no drop makes writable on the way.
 *
 * @throws {UnsupportedFieldsError} the document carries a field no row has a place for, every one named by path
 * @throws {UnwritableDocumentError} no trajectory; the root's id not well formed (the file is named by its hash); a response naming no model, its trajectory none; a session left stepless
 */
export function admit(document: SessionDocument, _profile: Profile, target: SessionTarget): void {
  admitByWalk(HARNESS_NAME, walk, document, target);
}

/**
 * Writes `document` as a session under `target.home` for `target.workspace`: the whole document is validated and
 * every file's rows are built before the first file is written. Each request row of the index is kept where the
 * file answers for it under the profile `profilesUnder` reads for the row's own model string.
 *
 * @returns the session id the harness resumes by and every file written
 * @throws as `admit`, before anything is built
 * @throws {MissingExemplarError} a step needs an exemplar the profile lacks
 * @throws {Error} a recorded sidechain names a file outside the session folder, or a request row's string has no
 *   profile in `recorded`
 */
export async function writeSession(
  document: SessionDocument,
  profile: Profile,
  target: Placement,
  profilesUnder: ProfilesUnder,
): Promise<SessionFiles> {
  admit(document, profile, target);

  const main = rootTrajectory(document.trajectory);
  const sidechains = document.trajectory.trajectories.filter((trajectory) =>
    isSidechainOf(main, trajectory),
  );
  const recorded = await profilesUnder(recordedModels([main, ...sidechains]));
  const context = mainContext(document, profile, target);
  const { sessionId } = context;
  const path = sessionPath(target.home, target.workspace, sessionId);
  const rows = prunedIndex(trajectoryRows(main, context), main, context.blobs, recorded);
  const pending: Pending[] = [{ path, write: () => writeRows(path, rows) }];
  const sidechainDir = join(dirname(path), sessionId);
  for (const trajectory of sidechains) {
    pending.push(
      ...sidechainFiles(
        trajectory,
        sidechainDir,
        {
          ...context,
          agentId: trajectory.trajectory_id,
          model: trajectory.trajectory.agent.model?.name ?? context.model,
        },
        recorded,
      ),
    );
  }

  const tasks = taskFiles(target.home, sessionId, replayTasks(main));

  for (const file of pending) await file.write();

  // The task store is the replay's alone: the folder an earlier write of this session laid goes once the
  // transcripts are written, then the replay's files are laid.
  rmSync(taskDirectory(target.home, sessionId), { recursive: true, force: true });
  for (const file of tasks) writeText(file.path, file.text);

  return {
    sessionId,
    paths: [...pending.map((file) => file.path), ...tasks.map((file) => file.path)],
  };
}
