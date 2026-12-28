// An ATIF document into a Claude Code session file. A step that came from this store restores its own rows around
// the content it now carries, in the order the file had them; a step from anywhere else is written as the rows the
// profile's exemplars show, with the identity fields set for the target. Content goes back where this store keeps
// it: after `role` in a user message, after `model` in a response, after `type` in a tool result block.

import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Blobs } from "../../../atif/blobs.ts";
import {
  type Action,
  type AtifTrajectory,
  type Step,
  type TrajectoryWithSteps,
  verbatimExtension,
} from "../../../atif/records.ts";
import type { Placement, SessionDocument, SessionFiles } from "../../../harnesses/records.ts";
import { isJsonObject, type JsonObject } from "../../../json.ts";
import type { Profile } from "../../../profile/records.ts";
import { anthropic } from "../../../request/dialects/anthropic.ts";
import {
  type ApiRequestRow,
  ASSISTANT_ROW_FIELDS,
  type AssistantFieldKind,
  type Attachment,
  type Block,
  isChainKind,
  RESULT_CALL_FIELD,
  RESULT_SOURCE_FIELD,
  type RenderedFragment,
  type RowEntry,
  type RowRecord,
  referencesOf,
  SESSION_FILE_SUFFIX,
  SESSION_SUFFIX,
  type StoreRow,
  SUBAGENT_META_SUFFIX,
  SUBAGENTS_DIR,
  type SubagentMeta,
  type TrajectoryRecord,
  valueAtPath,
  withValueAtPath,
} from "../records.ts";
import { composeMessages } from "../request/wire.ts";
import { type HashedMessage, messageHash, resultDigest } from "./hash.ts";
import { sessionPath } from "./locate.ts";
import {
  blockOfPart,
  contentOfParts,
  injectedKindOf,
  partsOfContent,
  responseBlocks,
} from "./parts.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SUBAGENT_REASON = "subagent";
const SUBAGENT_FILE_PREFIX = "agent-";
const COMPACT_SUMMARY_KIND = "compact_summary";
const SUBAGENT_META_KIND = "subagent-meta";
const META_KIND = "meta";
const DEFAULT_STOP = "end_turn";
const RESPONSE_PREFIX = "msg_";
// References other passes settle: the chain links by the link pass, a result's source by the call pass.
const OWN_PASSES: ReadonlySet<string> = new Set([
  "parentUuid",
  "logicalParentUuid",
  RESULT_SOURCE_FIELD,
]);

/** The exemplar kinds the writer clones for a step that brought no rows of its own. */
type ExemplarKind = "user" | "assistant" | "tool_result" | "system" | "compact_summary" | "meta";

/** Rows to emit, with the file line they held when they came from this store. */
interface Emitted {
  readonly line: number | undefined;
  readonly rows: readonly StoreRow[];
  /** A recorded row's uuid beside the uuid of the row that now stands for it, where rows were re-identified. */
  readonly renamed?: readonly (readonly [string, string])[];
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
  /** The tool_use ids the main session writes, which a sidechain's meta may name. */
  readonly calls: ReadonlySet<string>;
}

/** The writer's running state over one trajectory: the last row's time, for a row that brings none. */
interface Chain {
  timestamp: string;
}

// `object` with `key` set to `value` right after `after`, in one pass over its entries; at the end when `after` is
// absent, and never twice.
function insertAfter(
  object: Record<string, unknown>,
  after: string,
  key: string,
  value: unknown,
): Record<string, unknown> {
  const entries = Object.entries(object).filter(([name]) => name !== key);
  const at = entries.findIndex(([name]) => name === after);
  const placed: [string, unknown][] =
    at === -1
      ? [...entries, [key, value]]
      : [...entries.slice(0, at + 1), [key, value], ...entries.slice(at + 1)];

  return Object.fromEntries(placed);
}

function recordOf(step: Step): RowRecord | undefined {
  return verbatimExtension("step", step)?.record as RowRecord | undefined;
}

function recordOfAction(action: Action): RowRecord | undefined {
  return verbatimExtension("action", action)?.record as RowRecord | undefined;
}

function exemplarOf(context: Context, kind: ExemplarKind): StoreRow {
  const exemplar = context.profile.exemplars[kind];
  if (exemplar === undefined || typeof exemplar.type !== "string") {
    throw new Error(
      `profile ${context.profile.harness.name}@${context.profile.harness.version} has no ${kind} exemplar`,
    );
  }

  return exemplar as StoreRow;
}

function identityOf(
  context: Context,
  chain: Chain,
  timestamp: string | undefined,
): Record<string, unknown> {
  const at = timestamp ?? chain.timestamp;
  chain.timestamp = at;

  return {
    uuid: randomUUID(),
    isSidechain: context.agentId !== undefined,
    timestamp: at,
    sessionId: context.sessionId,
    cwd: context.cwd,
    ...(context.agentId === undefined ? {} : { agentId: context.agentId }),
  };
}

// A restored row keeps its uuid; its cwd follows the target workspace, which is the cwd the session claims.
function restored(entry: RowEntry, context: Context): StoreRow {
  if (typeof entry.row.cwd !== "string" || entry.row.cwd === context.cwd) return entry.row;

  return { ...entry.row, cwd: context.cwd };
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

/** The row kinds a step that is not a response or a compaction writes as. */
type TurnRowKind = "user" | "meta" | "compact_summary" | "attachment";

/** The row a step maps to: a turn row of a kind, or the recorded attachment row it was read from. */
type StepRow =
  | { readonly kind: Exclude<TurnRowKind, "attachment"> }
  | { readonly kind: "attachment"; readonly entry: RowEntry };

function rowKindOf(row: StoreRow): TurnRowKind | undefined {
  if (row.type === "attachment") return "attachment";
  if (row.type !== "user") return undefined;
  if (row.isCompactSummary === true) return COMPACT_SUMMARY_KIND;

  return row.isMeta === true ? "meta" : "user";
}

// A user step is a user row. A system step is the attachment row it was read from, rendered or not; text the
// harness wrote in the user's voice, or a step from elsewhere this store has no row of its own for, is a user row
// marked meta.
function stepKindOf(step: Step, entry: RowEntry | undefined): StepRow {
  if (step.source !== "system") return { kind: "user" };

  const injected = (step.content ?? []).map(injectedKindOf).find((kind) => kind !== undefined);
  if (injected === COMPACT_SUMMARY_KIND) return { kind: COMPACT_SUMMARY_KIND };
  if (entry !== undefined && entry.row.type === "attachment" && injected !== META_KIND) {
    return { kind: "attachment", entry };
  }

  return { kind: "meta" };
}

// An attachment renders text, in strings or in text blocks. Its fragments stay as the harness wrote them while the
// step's parts are the ones they read as. Edited texts go back in the fragments' own form, strings or blocks. A part
// that is not text refuses by name.
function renderedAttachment(row: StoreRow, step: Step, context: Context): StoreRow {
  const fragments = Array.isArray(row.rendered) ? (row.rendered as RenderedFragment[]) : undefined;
  const parts = step.content ?? [];
  const kind = String((row.attachment as Attachment | undefined)?.type);
  if (fragments === undefined) {
    if (parts.length === 0) return row;

    throw new Error(`the ${kind} attachment is unrendered and cannot take content`);
  }

  const read = fragments.flatMap((fragment) =>
    partsOfContent(fragment.content, kind).map(({ part }) => part),
  );
  if (isDeepStrictEqual(read, parts)) return row;

  const texts = parts.flatMap((part) => (part.type === "text" ? [part.text] : []));
  if (texts.length !== parts.length) {
    throw new Error(
      `the ${kind} attachment renders text only and cannot take a part that is not text`,
    );
  }

  if (parts.length === 0) {
    const { rendered: _gone, ...rest } = row;

    return rest;
  }

  const asStrings = fragments.every((fragment) => typeof fragment.content === "string");
  const rendered = asStrings
    ? texts.map((text) => ({ content: text }))
    : [{ content: parts.map((part) => blockOfPart(part, [], context.blobs)) }];

  return { ...row, rendered };
}

// A turn row of `kind`: the recorded row where the record holds one of that kind, the exemplar's row otherwise,
// with the step's content after `role`.
function turnRow(
  step: Step,
  kind: Exclude<TurnRowKind, "attachment">,
  entry: RowEntry | undefined,
  context: Context,
  chain: Chain,
): StoreRow {
  const content = contentOfParts(step.content ?? [], [], context.blobs);
  if (entry !== undefined) {
    return messageRow(restoredAt(entry, chain, context, step.start_time), "role", content);
  }

  const exemplar = exemplarOf(context, kind);

  return messageRow(
    { ...exemplar, ...identityOf(context, chain, step.start_time) },
    "role",
    content,
  );
}

// A compaction step writes the boundary row and, when the step has a summary, the summary row after it: each is
// the recorded row of its kind where the record has one, the exemplar's otherwise, and the step says the trigger
// and the counts. The store writes all three on the boundary, so a step without one is refused by name. The summary
// row keeps its own time while the boundary's stands and takes the boundary's when the step moved it.
function compactionRows(
  step: Step,
  record: RowRecord | undefined,
  context: Context,
  chain: Chain,
): Emitted[] {
  const { trigger, tokens_before, tokens_after, summary } = step.compaction ?? {};
  if (trigger === undefined || tokens_before === undefined || tokens_after === undefined) {
    throw new Error(
      "a compaction step names its trigger, tokens_before, and tokens_after; the store's boundary row writes all three",
    );
  }

  const boundaryEntry = record?.entries.find((entry) => entry.row.type === "system");
  const summaryEntry = record?.entries.find((entry) => entry.row.type === "user");
  const start = step.start_time ?? chain.timestamp;
  const boundaryRow =
    boundaryEntry === undefined
      ? { ...exemplarOf(context, "system"), ...identityOf(context, chain, start) }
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
  const emitted: Emitted[] = [
    { line: boundaryEntry?.line, rows: [...(boundaryEntry?.before ?? []), boundary] },
  ];
  if (summary === undefined) {
    if (summaryEntry !== undefined)
      emitted.push({ line: summaryEntry.line, rows: summaryEntry.before });

    return emitted;
  }

  const moved = boundaryEntry === undefined || boundaryEntry.row.timestamp !== start;
  const summaryRow =
    summaryEntry === undefined
      ? { ...exemplarOf(context, COMPACT_SUMMARY_KIND), ...identityOf(context, chain, start) }
      : timed(restored(summaryEntry, context), moved ? start : undefined, chain);
  chain.timestamp = start;
  emitted.push({
    line: summaryEntry?.line,
    rows: [...(summaryEntry?.before ?? []), messageRow(summaryRow, "role", summary)],
  });

  return emitted;
}

function modelOf(step: Step, context: Context): string {
  const model = step.model?.name ?? context.model;
  if (model === undefined) {
    throw new Error("an agent step names no model and the trajectory names none either");
  }

  return model;
}

/** The counts the reader exposes from a usage object, zero cache and reasoning counts left out as the reader does. */
type Counts = Partial<
  Record<
    | "input_tokens"
    | "output_tokens"
    | "cache_read_tokens"
    | "cache_write_tokens"
    | "reasoning_tokens",
    number
  >
>;

function exposedCounts(usage: JsonObject): Counts {
  const read = anthropic.parseUsage(usage);
  const { cache_read_tokens, cache_write_tokens, reasoning_tokens } = read;

  return {
    input_tokens: read.input_tokens,
    output_tokens: read.output_tokens,
    ...(cache_read_tokens === 0 ? {} : { cache_read_tokens }),
    ...(cache_write_tokens === 0 ? {} : { cache_write_tokens }),
    ...(reasoning_tokens === 0 ? {} : { reasoning_tokens }),
  };
}

// A field set to `value`, or removed where the count is gone; `value` undefined with the key absent is a no-op.
function withCount(usage: JsonObject, key: string, value: number | undefined): JsonObject {
  if (value === undefined) {
    const { [key]: _gone, ...rest } = usage;

    return rest as JsonObject;
  }

  return { ...usage, [key]: value };
}

// The recorded usage with the counts that differ from the record's reading rewritten: the uncached input from the
// effective counts, each other count set or, where the step dropped it, removed with its field.
function editedUsage(base: JsonObject, was: Counts, now: Counts): JsonObject {
  const total = now.input_tokens ?? 0;
  const cacheRead = now.cache_read_tokens ?? 0;
  const cacheWrite = now.cache_write_tokens ?? 0;
  if (total < cacheRead + cacheWrite) {
    throw new Error(
      `input_tokens ${total} is below the cached counts ${cacheRead} read and ${cacheWrite} written`,
    );
  }

  let usage: JsonObject = {
    ...base,
    input_tokens: total - cacheRead - cacheWrite,
    output_tokens: now.output_tokens ?? 0,
  };
  if (now.cache_read_tokens !== was.cache_read_tokens) {
    usage = withCount(usage, "cache_read_input_tokens", now.cache_read_tokens);
  }

  if (now.cache_write_tokens !== was.cache_write_tokens) {
    usage = withCount(usage, "cache_creation_input_tokens", now.cache_write_tokens);
  }

  if (now.reasoning_tokens === was.reasoning_tokens) return usage;

  const details = isJsonObject(usage.output_tokens_details) ? usage.output_tokens_details : {};
  const kept = withCount(details, "thinking_tokens", now.reasoning_tokens);
  usage = withCount(usage, "output_tokens_details", undefined);

  return Object.keys(kept).length === 0 ? usage : { ...usage, output_tokens_details: kept };
}

// Each count the reader exposes is written from the step where it differs from what the record reads as, and the
// record's field stands where it does not; a count the step dropped takes the record's field with it. An unchanged
// step keeps the recorded usage byte for byte, and one that dropped a count the store always writes is refused.
function usageOf(step: Step, recorded: unknown): JsonObject {
  const base = isJsonObject(recorded) ? recorded : {};
  const was = exposedCounts(base);
  const now: Counts = step.metrics ?? {};
  for (const required of ["input_tokens", "output_tokens"] as const) {
    if (now[required] === undefined) {
      throw new Error(
        `an agent step cannot drop ${required}; the store writes it on every response row`,
      );
    }
  }

  const names = [
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
    "reasoning_tokens",
  ] as const;

  return names.every((name) => now[name] === was[name]) ? base : editedUsage(base, was, now);
}

// A restored response row: the step's model, stop reason, usage, and block over the record's message. The model
// the harness asked for stays recorded while the model is unchanged, and follows an edited one.
function restoredResponseRow(step: Step, row: StoreRow, block: Block, context: Context): StoreRow {
  const message = isJsonObject(row.message) ? row.message : {};
  const model = modelOf(step, context);
  const fields = {
    ...message,
    ...(step.metrics?.response_id === undefined ? {} : { id: step.metrics.response_id }),
    model,
    stop_reason: step.stop_reason ?? null,
    usage: usageOf(step, message.usage),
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
    stop_reason: step.stop_reason ?? DEFAULT_STOP,
    usage: anthropic.renderUsage({
      input_tokens: metrics?.input_tokens ?? 0,
      output_tokens: metrics?.output_tokens ?? 0,
      cache_read_tokens: metrics?.cache_read_tokens ?? 0,
      cache_write_tokens: metrics?.cache_write_tokens ?? 0,
      reasoning_tokens: metrics?.reasoning_tokens ?? 0,
    }),
  };
}

// A response's first row carries the step's start; a later last row carries the step's end where no result row
// follows, since the reader takes the end from the step's last row and the start from its first.
function rowTime(
  index: number,
  last: number,
  answered: boolean,
  start: string,
  end: string,
): string | undefined {
  if (index === 0) return start;
  if (index === last && !answered) return end;

  return undefined;
}

// A step's start and end as the rows get them: its own, or for a start it dropped the time of the row before it,
// and for an end it dropped its start.
function stepTimes(step: Step, chain: Chain): { readonly start: string; readonly end: string } {
  const start = step.start_time ?? chain.timestamp;

  return { start, end: step.end_time ?? start };
}

// Every row of one response shares its id, so the reader folds them back into one step.
function synthesizedAssistantRows(step: Step, context: Context, chain: Chain): StoreRow[] {
  const exemplar = exemplarOf(context, "assistant");
  const id = step.metrics?.response_id ?? `${RESPONSE_PREFIX}${randomUUID()}`;
  const blocks = responseBlocks(step, context.blobs);
  if (blocks.length === 0) {
    throw new Error("an agent step with no content and no actions has no row in this store");
  }

  const answered = (step.actions ?? []).some((action) => action.output !== undefined);
  const { start, end } = stepTimes(step, chain);

  return blocks.map((block, index) => ({
    ...exemplar,
    ...identityOf(context, chain, rowTime(index, blocks.length - 1, answered, start, end)),
    message: responseMessage(step, exemplar, block, id, context),
    apiBlockIndex: index,
    requestedModel: modelOf(step, context),
  }));
}

// The template is the harness's own block minus its content; `is_error` always says what the action says, present
// where the harness wrote it or where the action errored.
function resultBlock(action: Action, template: Block | undefined, blobs: Blobs): Block {
  const content = contentOfParts(action.output ?? [], [], blobs);
  const base: Record<string, unknown> = template ?? {
    tool_use_id: action.action_id,
    type: "tool_result",
  };
  const errored = action.errored === true;
  const withError = "is_error" in base || errored ? { ...base, is_error: errored } : base;

  return insertAfter(
    { ...withError, tool_use_id: action.action_id },
    "type",
    "content",
    content,
  ) as Block;
}

// The harness keeps a tool's own result beside the block; a synthesized row keeps the result's text there.
function resultText(action: Action): string {
  const text = (action.output ?? [])
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");

  return action.errored === true ? `Error: ${text}` : text;
}

// A recorded result keeps its row at `at`; the harness's own structured copy of the result, `toolUseResult`, stands
// while the result's content hashes as recorded and is the result's text otherwise.
function resultRow(action: Action, context: Context, chain: Chain, at: string): Emitted {
  const record = recordOfAction(action);
  const entry = record?.entries[0];
  if (entry !== undefined) {
    const row = restored(entry, context);
    const message = isJsonObject(row.message) ? row.message : {};
    const [template] = Array.isArray(message.content) ? (message.content as Block[]) : [];
    const block = resultBlock(action, template, context.blobs);
    const unchanged = entry.digest !== undefined && entry.digest === resultDigest(block);

    return {
      line: entry.line,
      rows: [
        ...entry.before,
        {
          ...timed(row, at, chain),
          message: { ...message, content: [block] },
          ...(unchanged ? {} : { toolUseResult: resultText(action) }),
        },
      ],
    };
  }

  const exemplar = exemplarOf(context, "tool_result");
  const message = isJsonObject(exemplar.message) ? exemplar.message : {};
  const [template] = Array.isArray(message.content) ? (message.content as Block[]) : [];

  return {
    line: undefined,
    rows: [
      {
        ...exemplar,
        ...identityOf(context, chain, at),
        message: { ...message, content: [resultBlock(action, template, context.blobs)] },
        toolUseResult: resultText(action),
      },
    ],
  };
}

function indexOf(entry: RowEntry): number {
  return typeof entry.row.apiBlockIndex === "number" ? entry.row.apiBlockIndex : 0;
}

function blockOf(row: StoreRow): Block {
  const message = isJsonObject(row.message) ? row.message : {};
  const [block] = Array.isArray(message.content) ? (message.content as Block[]) : [];

  return block ?? { type: "" };
}

// A block's identity within its response: a call by its id, any other block by its kind and its rank among the
// blocks of that kind.
function identitiesOf(blocks: readonly Block[]): string[] {
  const ranks = new Map<string, number>();

  return blocks.map((block) => {
    if (block.type === "tool_use" && typeof block.id === "string") return `call:${block.id}`;

    const rank = ranks.get(block.type) ?? 0;
    ranks.set(block.type, rank + 1);

    return `${block.type}#${rank}`;
  });
}

/** A recorded row of a response: its position among the response's blocks, and the identity of the block it held. */
interface RecordedBlock {
  readonly entry: RowEntry;
  readonly position: number;
  readonly identity: string;
}

// The reader keeps blocks in `apiBlockIndex` order as a dense list, so a recorded row's position is its rank by that
// index; each row carries the kind and, for a call, the id of the block it held. The list keeps the file's order.
function recordedBlocks(record: RowRecord): RecordedBlock[] {
  const ordered = [...record.entries].sort((a, b) => indexOf(a) - indexOf(b));
  const identities = identitiesOf(ordered.map((entry) => blockOf(entry.row)));
  const ranked = new Map(
    ordered.flatMap((entry, position) => {
      const identity = identities[position];

      return identity === undefined ? [] : [[entry, { entry, position, identity }] as const];
    }),
  );

  return record.entries.flatMap((entry) => ranked.get(entry) ?? []);
}

// The fields a new row of a recorded response takes from the response's first row: the response's and the
// identity ones, which are set again per row; a call's or a field the roster does not name stays behind.
function responseTemplate(row: StoreRow): StoreRow {
  const kinds: Readonly<Record<string, AssistantFieldKind | undefined>> = ASSISTANT_ROW_FIELDS;

  return Object.fromEntries(
    Object.entries(row).filter(([key]) => kinds[key] === "response" || kinds[key] === "identity"),
  ) as StoreRow;
}

// A response whose blocks changed in number or order is rendered from its blocks, one row per block. A block a
// recorded row stood for keeps that row's fields. Any other block takes the first recorded row's response fields,
// which keep the response's id. A reference to a recorded row follows the block it was about.
function renderedAgentRows(
  step: Step,
  recorded: readonly RecordedBlock[],
  blocks: readonly Block[],
  identities: readonly string[],
  context: Context,
  chain: Chain,
): Emitted {
  const first = recorded[0]?.entry;
  const fallback =
    first === undefined ? exemplarOf(context, "assistant") : responseTemplate(first.row);
  const templates = new Map(recorded.map(({ entry, identity }) => [identity, entry.row]));
  const answered = (step.actions ?? []).some((action) => action.output !== undefined);
  const { start, end } = stepTimes(step, chain);
  const rows: StoreRow[] = blocks.map((block, index) => {
    const recordedRow = templates.get(identities[index] ?? "");
    const own = typeof recordedRow?.timestamp === "string" ? recordedRow.timestamp : undefined;

    return {
      ...restoredResponseRow(step, recordedRow ?? fallback, block, context),
      ...identityOf(context, chain, rowTime(index, blocks.length - 1, answered, start, end) ?? own),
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

  return {
    line: first?.line,
    rows: [...recorded.flatMap(({ entry }) => entry.before), ...rows],
    renamed,
  };
}

// The recorded rows stand for byte identity while the step has as many blocks as rows, with the same identities in
// the same order. Otherwise per-row fields would land on the wrong rows, so the response is rendered. The rows are
// restored in file order, each with the block at its position. The step's times go to the first and last rows of
// the file, where the reader took them from; a middle row keeps its own.
function restoredAgentRows(
  step: Step,
  record: RowRecord,
  context: Context,
  chain: Chain,
): Emitted[] {
  const blocks = responseBlocks(step, context.blobs);
  if (blocks.length === 0) {
    throw new Error("an agent step with no content and no actions has no row in this store");
  }

  const recorded = recordedBlocks(record);
  const identities = identitiesOf(blocks);
  const same =
    blocks.length === recorded.length &&
    recorded.every(({ position, identity }) => identities[position] === identity);
  if (recorded.length === 0 || !same) {
    return [renderedAgentRows(step, recorded, blocks, identities, context, chain)];
  }

  const answered = (step.actions ?? []).some((action) => action.output !== undefined);
  const last = blocks.length - 1;
  const { start, end } = stepTimes(step, chain);

  return recorded.map(({ entry, position }, index) => {
    const row = restoredResponseRow(
      step,
      timed(restored(entry, context), rowTime(index, last, answered, start, end), chain),
      blocks[position] as Block,
      context,
    );

    return { line: entry.line, rows: [...entry.before, row] };
  });
}

// The step's rows in file order. The reader takes the step's start from the first row and its end from the last,
// so a response row that reads back last carries the step's end, unless it is also the first, which carries the
// start; the chain's clock moves to the last row's time.
function endedInFileOrder(groups: readonly Emitted[], end: string, chain: Chain): Emitted[] {
  const ordered = inStepOrder(groups);
  const places = ordered.flatMap((group, at) =>
    group.rows.flatMap((row, index) => (isChainKind(row.type) ? [{ at, index, row }] : [])),
  );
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

// A result without a line of its own sits with its response, after the response's rows and its recorded results. A
// result without an end sits at the end of the result before it, or at the step's start.
function agentRows(step: Step, context: Context, chain: Chain): Emitted[] {
  const record = recordOf(step);
  const { start, end } = stepTimes(step, chain);
  let last = start;
  const emitted =
    record === undefined
      ? [{ line: undefined, rows: synthesizedAssistantRows(step, context, chain) }]
      : restoredAgentRows(step, record, context, chain);
  const lines = [
    ...(record?.entries ?? []),
    ...(step.actions ?? []).flatMap((action) => recordOfAction(action)?.entries ?? []),
  ].flatMap((entry) => (entry.line === undefined ? [] : [entry.line]));
  const anchor = lines.length === 0 ? undefined : Math.max(...lines);

  for (const action of step.actions ?? []) {
    if (action.output === undefined) continue;

    last = action.end_time ?? last;
    const result = resultRow(action, context, chain, last);
    emitted.push(result.line === undefined ? { ...result, line: anchor } : result);
  }

  return endedInFileOrder(emitted, end, chain);
}

// A step whose source no longer maps to its recorded row's kind is rendered as the kind it maps to now, under a new
// identity the references to the recorded row follow.
function stepRows(step: Step, context: Context, chain: Chain): Emitted[] {
  if (step.source === "agent") return agentRows(step, context, chain);

  const record = recordOf(step);
  if (step.compaction !== undefined) return compactionRows(step, record, context, chain);

  const entry = record?.entries[0];
  const mapped = stepKindOf(step, entry);
  if (mapped.kind === "attachment") {
    const row = restoredAt(mapped.entry, chain, context, step.start_time);

    return [
      {
        line: mapped.entry.line,
        rows: [...mapped.entry.before, renderedAttachment(row, step, context)],
      },
    ];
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

  return [{ line: entry?.line, rows: [...(entry?.before ?? []), row], renamed }];
}

// Every chain row's parent is the chain row before it in the file; a compaction boundary starts a new chain and
// names that row as its logical parent, or none when it is first. Computed once over the final order, the links
// hold whatever rows were kept, rendered, or added, and equal the recorded ones on an unchanged session.
function linked(rows: readonly StoreRow[]): StoreRow[] {
  let previous: string | null = null;
  const out: StoreRow[] = [];
  for (const row of rows) {
    if (!isChainKind(row.type)) {
      out.push(row);
      continue;
    }

    if (row.type === "system") {
      const { logicalParentUuid: _stale, ...rest } = row;
      out.push({
        ...(previous === null ? rest : { ...row, logicalParentUuid: previous }),
        parentUuid: null,
      });
    } else {
      out.push({ ...row, parentUuid: previous });
    }

    previous = typeof row.uuid === "string" ? row.uuid : null;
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

    const value = valueAtPath(out, field.path);
    if (value === undefined) continue;

    const settledValue = field.list
      ? (Array.isArray(value) ? value : []).flatMap((uuid) => follow(uuid) ?? [])
      : follow(value);
    out = withValueAtPath(out, field.path, settledValue);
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

function idOf(row: StoreRow): string | undefined {
  const message = isJsonObject(row.message) ? row.message : {};

  return typeof message.id === "string" ? message.id : undefined;
}

// The hashes the written conversation can answer for: each message the composition of the steps sends, which is
// where a blob's message comes from, and each message row, response, and run of results as the file holds them.
function answerableHashes(rows: readonly StoreRow[], composed: ReadonlySet<string>): Set<string> {
  const hashes = new Set<string>(composed);
  let run: MessageRun | undefined;
  const close = (): void => {
    if (run !== undefined) hashes.add(messageHash(run));
    run = undefined;
  };
  for (const row of rows) {
    const message = isJsonObject(row.message) ? row.message : undefined;
    if (row.type === "api-request-blob") continue;

    if ((row.type !== "user" && row.type !== "assistant") || message === undefined) {
      close();
      continue;
    }

    hashes.add(messageHash(message as unknown as HashedMessage));
    const content = blocksOfMessage(message);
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

// A request the written conversation cannot answer for, hash by hash and base by base, is dropped, and a response's
// `requestRef` to it goes with it; shapes and blobs name no row and stay.
function prunedIndex(rows: readonly StoreRow[], composed: ReadonlySet<string>): StoreRow[] {
  const hashes = answerableHashes(rows, composed);
  const kept = new Set<string>();
  for (const row of rows) {
    if (row.type !== "api-request") continue;

    const request = row as ApiRequestRow;
    const answerable =
      request.tail.every((hash) => hashes.has(hash)) &&
      (request.base === undefined || kept.has(request.base));
    if (answerable) kept.add(request.id);
  }

  return rows.flatMap((row) => {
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

// The row that holds each call: the assistant row whose block is that tool_use.
function callHolders(rows: readonly StoreRow[]): Map<string, string> {
  const holders = new Map<string, string>();
  for (const row of rows) {
    if (row.type !== "assistant" || typeof row.uuid !== "string") continue;

    for (const block of blocksOfMessage(isJsonObject(row.message) ? row.message : {})) {
      if (block.type === "tool_use" && typeof block.id === "string")
        holders.set(block.id, row.uuid);
    }
  }

  return holders;
}

// Whether a call reference the schema lists on the row names a call no row holds.
function namesNoCall(row: StoreRow, holders: ReadonlyMap<string, string>): boolean {
  return referencesOf(row.type).some((field) => {
    const value = field.target === "call" ? valueAtPath(row, field.path) : undefined;

    return value !== undefined && !holders.has(String(value));
  });
}

// A result row names the row that holds its call, whichever row that is now.
function sourced(row: StoreRow, holders: ReadonlyMap<string, string>): StoreRow {
  if (row.type !== "user") return row;

  const [block] = blocksOfMessage(isJsonObject(row.message) ? row.message : {});
  if (block?.type !== "tool_result") return row;

  return withValueAtPath(row, RESULT_SOURCE_FIELD, holders.get(String(block[RESULT_CALL_FIELD])));
}

// The one pass that settles every cross-row reference from the final rows: a result's source is the row that holds
// its call, and a bookkeeping row whose call is gone goes with it.
function settled(
  rows: readonly StoreRow[],
  renamed: ReadonlyMap<string, string>,
  composed: ReadonlySet<string>,
): StoreRow[] {
  const linkedRows = linked(rows);
  const uuids = new Set(
    linkedRows.flatMap((row) =>
      isChainKind(row.type) && typeof row.uuid === "string" ? [row.uuid] : [],
    ),
  );
  const holders = callHolders(linkedRows);
  const referenced = linkedRows
    .filter((row) => !namesNoCall(row, holders))
    .map((row) => sourced(settledReferences(row, uuids, renamed), holders));

  return prunedIndex(referenced, composed);
}

// A step's rows keep the order the file had them in (a result row may have sat between two response rows); rows
// the step gained have no line and follow the recorded row they were anchored to. Steps follow the step list, so a
// row never leaves its step for the end of the file.
function inStepOrder(groups: readonly Emitted[]): Emitted[] {
  return groups
    .map((group, sequence) => ({ group, sequence }))
    .sort(
      (a, b) => (a.group.line ?? Infinity) - (b.group.line ?? Infinity) || a.sequence - b.sequence,
    )
    .map(({ group }) => group);
}

function trajectoryRows(trajectory: TrajectoryWithSteps, context: Context): StoreRow[] {
  const chain: Chain = {
    timestamp: trajectory.trajectory.start_time ?? new Date().toISOString(),
  };
  const emitted: Emitted[] = [];
  for (const step of trajectory.steps) {
    emitted.push(...inStepOrder(stepRows(step, context, chain)));
  }

  const record = verbatimExtension("trajectory", trajectory.trajectory)?.record as
    | TrajectoryRecord
    | undefined;
  const renamed = new Map(emitted.flatMap((group) => group.renamed ?? []));
  const composed = new Set(composeMessages(trajectory, context.blobs).seen.map(messageHash));

  return settled(
    [...emitted.flatMap((group) => group.rows), ...(record?.after ?? [])],
    renamed,
    composed,
  );
}

/** Writes rows as the store's JSONL, one row per line, the directory made as needed. */
export function writeRows(path: string, rows: readonly StoreRow[]): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
}

function recordOfTrajectory(trajectory: TrajectoryWithSteps): TrajectoryRecord | undefined {
  return verbatimExtension("trajectory", trajectory.trajectory)?.record as
    | TrajectoryRecord
    | undefined;
}

// A recorded sidechain keeps its path under the session's folder, whatever that folder is now named; one from
// elsewhere lands directly under subagents/. A path that leaves the folder, or names the folder itself, is refused:
// the document, not the store, is wrong. The folder is resolved first, so a relative home compares like an absolute one.
function sidechainFile(trajectory: TrajectoryWithSteps, dir: string): string {
  const root = resolve(dir);
  const record = recordOfTrajectory(trajectory);
  const relativePath =
    record === undefined
      ? join(SUBAGENTS_DIR, `${SUBAGENT_FILE_PREFIX}${trajectory.trajectory_id}${SESSION_SUFFIX}`)
      : record.file.split("/").slice(1).join("/");
  const file = resolve(root, relativePath);
  if (!file.startsWith(`${root}${sep}`)) {
    throw new Error(
      `sidechain ${trajectory.trajectory_id} names a file outside its session folder: ${record?.file ?? relativePath}`,
    );
  }

  return file;
}

// A sidechain's meta file names the call that spawned it, from the trajectory's parent action: the recorded meta
// carries the rest where there is one, the exemplar's for a sidechain from elsewhere. A recorded sidechain without
// a meta file is a kind that has none and gets none; one with a meta file and no parent action is refused by name,
// since the store's meta file names its call.
function sidechainMeta(
  trajectory: TrajectoryWithSteps,
  context: Context,
): SubagentMeta | undefined {
  const record = recordOfTrajectory(trajectory);
  const toolUseId = trajectory.trajectory.parent_action_id;
  if (record !== undefined && record.meta === undefined) return undefined;
  if (toolUseId === undefined) {
    if (record === undefined) return undefined;

    throw new Error(
      `sidechain ${trajectory.trajectory_id} names no parent action; its meta file names the call that spawned it`,
    );
  }

  if (!context.calls.has(toolUseId)) {
    throw new Error(
      `sidechain ${trajectory.trajectory_id} names call ${toolUseId} that the session no longer has`,
    );
  }

  const base = record?.meta ?? context.profile.exemplars[SUBAGENT_META_KIND] ?? {};

  return { ...base, toolUseId };
}

function writeSidechain(trajectory: TrajectoryWithSteps, dir: string, context: Context): string[] {
  const file = sidechainFile(trajectory, dir);
  writeRows(file, trajectoryRows(trajectory, context));
  const meta = sidechainMeta(trajectory, context);
  if (meta === undefined) return [file];

  const metaFile = file.replace(SESSION_FILE_SUFFIX, SUBAGENT_META_SUFFIX);
  writeFileSync(metaFile, JSON.stringify(meta));

  return [file, metaFile];
}

/**
 * The trajectory the session is: the first that is not a subagent.
 *
 * @throws {Error} every trajectory is a subagent
 */
export function mainTrajectoryOf(document: AtifTrajectory): TrajectoryWithSteps {
  const main = document.trajectories.find(
    (candidate) => candidate.trajectory.parent_reason !== SUBAGENT_REASON,
  );
  if (main === undefined) throw new Error("the document has no trajectory that is not a subagent");

  return main;
}

/**
 * Writes `document` as a session under `target.home` for `target.workspace`.
 *
 * @returns the session id the harness resumes by and every file written
 * @throws {Error} the document has no main trajectory, or a step needs an exemplar the profile lacks
 */
export function writeSession(
  document: SessionDocument,
  profile: Profile,
  target: Placement,
): SessionFiles {
  const main = mainTrajectoryOf(document.trajectory);
  const sessionId = UUID.test(main.trajectory_id) ? main.trajectory_id : randomUUID();
  const context: Context = {
    sessionId,
    cwd: target.workspace,
    profile,
    blobs: document.blobs,
    agentId: undefined,
    model: main.trajectory.agent.model?.name,
    calls: new Set(
      main.steps.flatMap((step) => (step.actions ?? []).map((action) => action.action_id)),
    ),
  };
  const path = sessionPath(target.home, target.workspace, sessionId);
  writeRows(path, trajectoryRows(main, context));

  const paths = [path];
  const sidechainDir = join(dirname(path), sessionId);
  for (const trajectory of document.trajectory.trajectories) {
    if (trajectory === main || trajectory.trajectory.parent_trajectory_id !== main.trajectory_id)
      continue;

    paths.push(
      ...writeSidechain(trajectory, sidechainDir, {
        ...context,
        agentId: trajectory.trajectory_id,
        model: trajectory.trajectory.agent.model?.name ?? context.model,
      }),
    );
  }

  return { sessionId, paths };
}
