// ATIF v2 into a Codex rollout under a CODEX_HOME. A line the trajectory kept comes back at its ordinal with its
// item rebuilt in place; a line it did not keep comes from the profile's exemplar of its kind and lands right
// after the cursor, which kept lines move and each kept step's turn tail advances, so a step inserted anywhere
// lands where the trajectory has it. Every field that depends on the final order is settled in one pass over
// the sorted lines, kept and fresh alike: ordinals, history numbers, the turn a usage record belongs to, usage
// totals, the window chain, the usage a compaction names, and where each later header's history continues from.
// A thread Codex reverted is a lineage of files whose ordinals run on across them: the writer plans them as one
// run of lines and cuts it at the kept headers, one file each, so a step appended lands in the newest file and an
// earlier file comes back as the prefix its successor retained. The files alone are the session: codex-cli
// 0.179.0 resumes the newest by the id in its name with no index beside it, follows each header's history base
// by the rollout id in a file name, and the cwd it records is the target workspace.

import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { partitionWhen } from "@thi.ng/transducers";
import { difference, omit, zip } from "es-toolkit";
import { v7 } from "uuid";
import { rootTrajectory, UnwritableDocumentError } from "../../../atif/document/model.ts";
import type { Step, TrajectoryWithSteps } from "../../../atif/document/records.ts";
import type { Profile } from "../../../profile/store/records.ts";
import { compact } from "../../../request/util.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../shared/json.ts";
import { framed, type StagedWrite, stageWrite } from "../../../shared/lines.ts";
import {
  refusalOf,
  type SessionDocument,
  type SessionFiles,
  type SessionTarget,
} from "../../contract/records.ts";
import {
  type Compacted,
  type CompactionExtension,
  HARNESS_NAME,
  MODEL_PROVIDER,
  PAGINATED,
  type ResponseItemMetadata,
  type SessionMetaLine,
  type StepExtension,
  type TokenUsage,
  writtenProvider,
} from "../harness/records.ts";
import { type BuiltItem, exemplarOf, ItemBuilder, retainedAcross } from "../store/items.ts";
import { byPlace, type Key } from "../store/ordinals.ts";
import { type Plan, type PlannedLine, planLines, slotLine, slotTime } from "../store/plan.ts";
import {
  checkHomeHolds,
  compareRollouts,
  extensionOf,
  freshRolloutName,
  type KeptName,
  keptExtension,
  keptSegments,
  laterHeaderOrdinals,
  type RolloutName,
  rolloutPath,
  threadIdOf,
  usageOf,
  uuidSpelled,
} from "../store/util.ts";
import { baseInstructionsOf } from "./assignments.ts";
import { type Admission, admission, unwritableCompactions } from "./unsupported.ts";

const TURN_CONTEXT = "turn_context";
const TOKEN_USAGE = "token_usage_record";
const EVENT_MSG = "event_msg";
const TOKEN_COUNT = "token_count";
const TOKEN_COUNT_EXEMPLAR = "event_msg.token_count";
const THREAD_SETTINGS_APPLIED = "thread_settings_applied";
const THREAD_ID = "thread_id";
const COMPACTED = "compacted";
const SESSION_META = "session_meta";
const RESPONSE_ITEM = "response_item";
const NO_USAGE: TokenUsage = {
  input_tokens: 0,
  cached_input_tokens: 0,
  cache_write_input_tokens: 0,
  output_tokens: 0,
  reasoning_output_tokens: 0,
  total_tokens: 0,
};
const UNNUMBERED: ResponseItemMetadata = {
  history_sequence: 0,
  sampled_through_sequence: 0,
  client_authored: false,
};
const KEPT: Mark = { fresh: false };

// The persisted fields of 0.179.0's CodexHarnessMetadata past the five the tables name (31 less the one serde
// skips), typed in rollout.schema.json and carried as read on an item line and on a history metadata entry alike.
const ITEM_METADATA_FIELDS: readonly string[] = [
  "realtime_handoff",
  "realtime_session_input",
  "realtime_session_end_input",
  "image_replay_sources",
  "file_audio_transcripts",
  "inline_audio_transcripts",
  "omitted_tool_audio_transcripts",
  "guardian_sources",
  "guardian_review_ids",
  "guardian_mcp_handoff",
  "guardian_source_order_guidance",
  "guardian_retained_omissions",
  "additional_context_tool_output",
  "retain_across_windows",
  "retain_in_children",
  "fallback_token_limit_override",
  "tool_audio_budget_applied",
  "delivered_assistant_message",
  "delivered_assistant_message_incomplete",
  "harness_authored_configuration",
  "compaction_without_file_error_sources",
  "compaction_model_hash",
  "compaction_output",
  "inherited_user_message",
  "sender_user_messages",
];

// The keys of a structured item id (ResponseItemId's generated form): the id, and its allocation with the
// ModelFacingId fields serde flattens into it beside the optional prefix and suffix.
const ITEM_ID_KEYS: readonly string[] = [
  "id",
  "id_allocation",
  ...["prefix", "salt", "ordinal", "value", "suffix"].map((key) => `id_allocation.${key}`),
];

// The paths the schema spells below those fields (a transcript map's values, a review id's and a retained
// source's revision's structured form), carried as read with the field above them.
const ITEM_METADATA_LEAVES: readonly string[] = [
  "file_audio_transcripts.*",
  ...["guardian_review_ids", "retained_source.revision"].flatMap((field) =>
    ITEM_ID_KEYS.map((key) => `${field}.${key}`),
  ),
];

/**
 * Every other field of the census, each with what fills it: `kept` for a field written as read with its line or
 * item, `trajectory` for one the trajectory gives, `exemplar` for one a fresh line takes from the profile, `target`
 * for one the placement gives. With DERIVED_FIELDS and VERBATIM_FIELDS this names every property path of
 * rollout.schema.json; the roster test holds the three to the census both ways.
 */
export const CONTENT_FIELDS: Readonly<
  Record<string, "kept" | "trajectory" | "exemplar" | "target">
> = {
  session_meta: "trajectory",
  turn_context: "trajectory",
  world_state: "kept",
  response_item: "trajectory",
  event_msg: "trajectory",
  token_usage_record: "trajectory",
  compacted: "trajectory",
  "line.timestamp": "trajectory",
  "line.type": "kept",
  "line.payload": "kept",
  "line.metadata": "kept",
  "session_meta.timestamp": "trajectory",
  "session_meta.cwd": "target",
  "session_meta.cli_version": "exemplar",
  "session_meta.base_instructions": "trajectory",
  "session_meta.base_instructions.text": "trajectory",
  "session_meta.base_instructions.provenance": "kept",
  "session_meta.base_instructions.provenance.type": "kept",
  "session_meta.base_instructions.provenance.model": "kept",
  "session_meta.runtime_workspace_roots": "target",
  "session_meta.originator": "exemplar",
  "session_meta.source": "exemplar",
  "session_meta.source.custom": "exemplar",
  "session_meta.source.internal": "exemplar",
  "session_meta.source.subagent": "exemplar",
  "session_meta.source.subagent.thread_spawn": "exemplar",
  "session_meta.source.subagent.thread_spawn.parent_thread_id": "exemplar",
  "session_meta.source.subagent.thread_spawn.depth": "exemplar",
  "session_meta.source.subagent.other": "exemplar",
  "session_meta.thread_source": "exemplar",
  "session_meta.model_provider": "trajectory",
  "session_meta.account_scoped": "exemplar",
  "turn_context.cwd": "target",
  "turn_context.approval_policy": "exemplar",
  "turn_context.approval_policy.granular": "exemplar",
  "turn_context.approval_policy.granular.sandbox_approval": "exemplar",
  "turn_context.approval_policy.granular.rules": "exemplar",
  "turn_context.approval_policy.granular.skill_approval": "exemplar",
  "turn_context.approval_policy.granular.request_permissions": "exemplar",
  "turn_context.approval_policy.granular.mcp_elicitations": "exemplar",
  "turn_context.approvals_reviewer": "exemplar",
  "turn_context.sandbox_policy": "exemplar",
  "turn_context.permission_profile": "exemplar",
  "turn_context.summary": "exemplar",
  "turn_context.disabled_plugin_ids": "exemplar",
  "turn_context.multi_agent_version": "exemplar",
  "turn_context.realtime_active": "exemplar",
  "world_state.full": "kept",
  "world_state.state": "kept",
  "response_item.type": "trajectory",
  "response_item.role": "trajectory",
  "response_item.status": "kept",
  "response_item.content": "trajectory",
  "response_item.content.type": "trajectory",
  "response_item.content.text": "trajectory",
  "response_item.content.image_url": "trajectory",
  "response_item.name": "trajectory",
  "response_item.arguments": "trajectory",
  "response_item.output": "trajectory",
  "response_item.output.type": "trajectory",
  "response_item.output.text": "trajectory",
  "response_item.output.image_url": "trajectory",
  "response_item.input": "trajectory",
  "response_item.summary": "trajectory",
  "response_item.summary.type": "trajectory",
  "response_item.summary.text": "trajectory",
  "response_item.encrypted_content": "trajectory",
  "response_item.tools": "kept",
  "response_item.reasoning": "kept",
  "response_item.reasoning.effort": "kept",
  "response_item.metadata.client_authored": "kept",
  "compacted.replacement_history_metadata.client_authored": "kept",
  "compacted.replacement_history_metadata.retained_source": "kept",
  "compacted.replacement_history_metadata.retained_source.id.role": "kept",
  "compacted.replacement_history_metadata.retained_source.revision": "kept",
  "compacted.replacement_history_metadata.retained_source.complete": "kept",
  "response_item.metadata.retained_source": "kept",
  "response_item.metadata.retained_source.id.role": "kept",
  "response_item.metadata.retained_source.revision": "kept",
  "response_item.metadata.retained_source.complete": "kept",
  "event_msg.type": "exemplar",
  "event_msg.info": "exemplar",
  "event_msg.info.model_context_window": "exemplar",
  "event_msg.info.last_usage_includes_reasoning": "exemplar",
  "event_msg.info.last_token_usage": "trajectory",
  "event_msg.info.last_token_usage.input_tokens": "trajectory",
  "event_msg.info.last_token_usage.cached_input_tokens": "trajectory",
  "event_msg.info.last_token_usage.cache_write_input_tokens": "trajectory",
  "event_msg.info.last_token_usage.output_tokens": "trajectory",
  "event_msg.info.last_token_usage.reasoning_output_tokens": "trajectory",
  "event_msg.info.last_token_usage.total_tokens": "trajectory",
  "event_msg.rate_limits": "exemplar",
  "event_msg.turn_id": "kept",
  "event_msg.reason": "kept",
  "event_msg.message": "kept",
  "event_msg.num_turns": "kept",
  "token_usage_record.model": "trajectory",
  "token_usage_record.usage.input_tokens": "trajectory",
  "token_usage_record.usage.cached_input_tokens": "trajectory",
  "token_usage_record.usage.cache_write_input_tokens": "trajectory",
  "token_usage_record.usage.output_tokens": "trajectory",
  "token_usage_record.usage.reasoning_output_tokens": "trajectory",
  "token_usage_record.turn_token_usage.input_tokens": "trajectory",
  "token_usage_record.turn_token_usage.cached_input_tokens": "trajectory",
  "token_usage_record.turn_token_usage.cache_write_input_tokens": "trajectory",
  "token_usage_record.turn_token_usage.output_tokens": "trajectory",
  "token_usage_record.turn_token_usage.reasoning_output_tokens": "trajectory",
  "token_usage_record.thread_token_usage.input_tokens": "trajectory",
  "token_usage_record.thread_token_usage.cached_input_tokens": "trajectory",
  "token_usage_record.thread_token_usage.cache_write_input_tokens": "trajectory",
  "token_usage_record.thread_token_usage.output_tokens": "trajectory",
  "token_usage_record.thread_token_usage.reasoning_output_tokens": "trajectory",
  "compacted.message": "trajectory",
  "compacted.replacement_history.type": "trajectory",
  "compacted.replacement_history.role": "trajectory",
  "compacted.replacement_history.status": "kept",
  "compacted.replacement_history.tools": "kept",
  "compacted.replacement_history.reasoning": "kept",
  "compacted.replacement_history.reasoning.effort": "kept",
  "compacted.replacement_history.content": "trajectory",
  "compacted.replacement_history.content.type": "trajectory",
  "compacted.replacement_history.content.text": "trajectory",
  "compacted.replacement_history.content.image_url": "trajectory",
  "compacted.replacement_history.name": "trajectory",
  "compacted.replacement_history.arguments": "trajectory",
  "compacted.replacement_history.output": "trajectory",
  "compacted.replacement_history.output.type": "trajectory",
  "compacted.replacement_history.output.text": "trajectory",
  "compacted.replacement_history.output.image_url": "trajectory",
  "compacted.replacement_history.input": "trajectory",
  "compacted.replacement_history.summary": "trajectory",
  "compacted.replacement_history.summary.type": "trajectory",
  "compacted.replacement_history.summary.text": "trajectory",
  "compacted.replacement_history.encrypted_content": "trajectory",
  ...Object.fromEntries(
    [...ITEM_METADATA_FIELDS, ...ITEM_METADATA_LEAVES].flatMap((field) => [
      [`response_item.metadata.${field}`, "kept"],
      [`compacted.replacement_history_metadata.${field}`, "kept"],
    ]),
  ),
};

/** The order-dependent fields and the identities the final pass leaves as read, each with why. */
export const VERBATIM_FIELDS: Readonly<Record<string, string>> = {
  "response_item.metadata.user_input_order":
    "Codex's count of the person's inputs within a turn; the lines do not derive it",
  "response_item.metadata.retained_source.id": "the retained record's identity, kept whole",
  "compacted.replacement_history_metadata.user_input_order":
    "Codex's count of the person's inputs within a turn; the lines do not derive it",
  "compacted.replacement_history_metadata.retained_source.id":
    "the retained record's identity, kept whole",
  "compacted.replacement_history_metadata.retained_source.id.turn_id":
    "the retained record's own turn, an identity",
  "compacted.replacement_history_metadata.retained_source.id.message_id":
    "the retained record's own message, an identity",
  "response_item.metadata.retained_source.id.turn_id":
    "the retained record's own turn, an identity",
  "response_item.metadata.retained_source.id.message_id":
    "the retained record's own message, an identity",
  "response_item.id":
    "the item's own identity: kept through an edit of its content, fresh for a fresh item",
  "response_item.call_id": "the call's identity, which is the action's id",
  "compacted.replacement_history.id": "the retained item's own identity, as its line has it",
  "compacted.replacement_history.call_id": "the retained call's identity, as its line has it",
  "token_usage_record.response_id":
    "the response's own identity, kept unless the step names another",
  "compacted.compaction_response_id": "the compaction response's own identity",
  "compacted.window_id": "the window's own identity; the chain fields around it are derived",
  "session_meta.context_window": "the thread's first window, an identity the chain starts from",
  "session_meta.context_window.window_id": "the first window's own identity, which the chain names",
  "session_meta.history_mode": "the name of a mode, not a place in the history",
  "turn_context.turn_id":
    "the turn's own identity; usage records are pointed at it, it is not pointed",
  "turn_context.root_turn_id": "the turn's own identity",
  "token_usage_record.usage": "the response's own counts as Codex reported them",
  "token_usage_record.usage.total_tokens":
    "the sum of the response's own counts, written with them",
  "token_usage_record.turn_token_usage.total_tokens": "written whole with the turn total",
  "token_usage_record.thread_token_usage.total_tokens": "written whole with the thread total",
};

/**
 * How a line is placed: fresh lines, and a rebuilt compaction history, get their numbers in the final pass; a
 * history rebuilt here carries the kept entries of the items it retained, by id (none for a fresh compaction).
 */
interface Mark {
  readonly fresh: boolean;
  readonly sampledFrom?: Placed;
  readonly rebuilt?: ReadonlyMap<string, JsonObject>;
}

/**
 * A line before the final pass: placed by key, fresh or kept, and where its numbers come from: for a fresh item
 * the item its response was sampled through; for a compaction whose history was built here, the same, for the
 * history's own metadata.
 */
interface Placed {
  readonly key: Key;
  readonly order: number;
  readonly line: Record<string, JsonValue>;
  readonly fresh: boolean;
  readonly sampledFrom: Placed | undefined;
  /** A history rebuilt here: its kept metadata entries by the id of the item each described; none while it stands. */
  readonly rebuilt: ReadonlyMap<string, JsonObject> | undefined;
}

/** The settled metadata an entry retaining an item carries: the item's number, sampled point, and authorship. */
interface Settled {
  readonly history_sequence: number;
  readonly sampled_through_sequence?: number;
  readonly client_authored?: boolean;
}

/**
 * One entry of a compaction's replacement history with its number: fresh (numbered next; its id, where one item
 * alone carries it, is what a later history may retain by), retaining an item line of the file, or retaining an
 * entry of an earlier compaction's history (a summary carried forward), each by the id it carries.
 */
type HistoryEntry =
  | { readonly kind: "fresh"; readonly number: number; readonly id?: string }
  | {
      readonly kind: "line";
      readonly number: number;
      readonly id: string;
      readonly retained: Placed;
    }
  | { readonly kind: "prior"; readonly number: number; readonly id: string };

/**
 * The new history number of every item, of every kept number that still names a kept item, and of each entry
 * of each compaction's replacement history.
 */
interface Numbering {
  readonly numbers: ReadonlyMap<Placed, number>;
  readonly renumbered: ReadonlyMap<number, number>;
  readonly allocated: ReadonlyMap<Placed, readonly HistoryEntry[]>;
}

/**
 * What one writing run gives its body: the plan of its lines, where lines go, who builds items, the thread being
 * written, and the model a step that names none ran on (the document's, by the rule every reader shares; none
 * when the walk found no turn context or usage record to write).
 */
interface BodyRun {
  readonly profile: Profile;
  readonly target: SessionTarget;
  readonly plan: Plan;
  readonly lines: Lines;
  readonly builder: ItemBuilder;
  readonly model: string | undefined;
  readonly threadId: string;
}

/** A typed store record as the JSON it is on the line. */
function jsonOf(record: object): Record<string, JsonValue> {
  return record as Record<string, JsonValue>;
}

function payloadOf(line: Placed): Record<string, JsonValue> {
  return line.line.payload as Record<string, JsonValue>;
}

// A line's metadata as kept: its numbers as numbers where it has them; an absent one is absent, not zero.
function metadataOf(placed: Placed): ResponseItemMetadata {
  const metadata = placed.line.metadata;
  if (!isJsonObject(metadata)) return {};

  const number = (value: JsonValue | undefined) =>
    value === undefined ? undefined : Number(value);

  return compact({
    ...metadata,
    history_sequence: number(metadata.history_sequence),
    sampled_through_sequence: number(metadata.sampled_through_sequence),
    client_authored:
      metadata.client_authored === undefined ? undefined : metadata.client_authored === true,
  });
}

function usageIn(payload: Record<string, JsonValue>, key: string): TokenUsage {
  const value = payload[key];

  return isJsonObject(value) ? (value as unknown as TokenUsage) : NO_USAGE;
}

function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    cached_input_tokens: a.cached_input_tokens + b.cached_input_tokens,
    cache_write_input_tokens: a.cache_write_input_tokens + b.cache_write_input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    reasoning_output_tokens: a.reasoning_output_tokens + b.reasoning_output_tokens,
    total_tokens: a.total_tokens + b.total_tokens,
  };
}

function sampledNumber(placed: Placed, numbers: ReadonlyMap<Placed, number>): number {
  return placed.sampledFrom === undefined ? 0 : (numbers.get(placed.sampledFrom) ?? 0);
}

/** A compaction's history as its payload carries it: the items, and the metadata entries where the line has them. */
interface History {
  readonly items: readonly JsonValue[];
  readonly entries: readonly JsonValue[];
}

// The two lists of a compaction payload, read once for every rule over them; a fresh compaction's placeholder has
// no metadata list yet.
function historyOf(payload: JsonObject): History {
  const { replacement_history: items, replacement_history_metadata: entries } = payload;

  return {
    items: Array.isArray(items) ? items : [],
    entries: Array.isArray(entries) ? entries : [],
  };
}

function historyMetadata(placed: Placed): JsonObject[] {
  const { items, entries } = historyOf(payloadOf(placed));

  return items.map((_item, index) => {
    const old = entries[index];

    return isJsonObject(old) ? old : {};
  });
}

// The id an item retains by: a non-empty string; a blank id, or none, retains nothing (keyed on the bare string, a
// blank summary id would take a blank base item's number; write-items.test.ts plants both).
function retainingId(item: unknown): string | undefined {
  const id = isJsonObject(item) ? item.id : undefined;

  return typeof id === "string" && id !== "" ? id : undefined;
}

/** The id each item of one history retains by, in order: its retaining id where one item of the history alone carries it; an id two items share is ambiguous, so neither retains by it. */
export function retainingIds(items: readonly unknown[]): (string | undefined)[] {
  const ids = items.map(retainingId);
  const groups = Map.groupBy(ids, (id) => id);

  return ids.map((id) => (id !== undefined && groups.get(id)?.length === 1 ? id : undefined));
}

/** A kept compaction's history metadata entries by the id of the item each described, for a history rebuilt anew: an item still in the history keeps its entry's keys. */
export function keptEntriesOf(payload: Compacted): ReadonlyMap<string, JsonObject> {
  const ids = retainingIds(payload.replacement_history);
  const entries = payload.replacement_history_metadata ?? [];

  return new Map(
    ids.flatMap((id, index) => {
      const entry = entries[index];

      return id !== undefined && entry !== undefined ? [[id, entry] as const] : [];
    }),
  );
}

function historyItemIds(placed: Placed): (string | undefined)[] {
  return retainingIds(historyOf(payloadOf(placed)).items);
}

// What a history entry retains by its id: an item line of the file, else an entry of an earlier history.
function knownEntry(
  id: string,
  byId: ReadonlyMap<string, Placed>,
  numbers: ReadonlyMap<Placed, number>,
  priorEntries: ReadonlyMap<string, number>,
): HistoryEntry | undefined {
  const retained = byId.get(id);
  if (retained !== undefined)
    return { kind: "line", number: numbers.get(retained) ?? 0, id, retained };

  const prior = priorEntries.get(id);

  return prior === undefined ? undefined : { kind: "prior", number: prior, id };
}

// History numbers follow the final order, a compaction's replacement items counting as Codex counts them: an
// entry that retains an item of the file (by an id it alone carries) carries that item's number, any other takes
// the next one.
function numbering(sorted: readonly Placed[]): Numbering {
  const numbers = new Map<Placed, number>();
  const renumbered = new Map<number, number>();
  const byId = new Map<string, Placed>();
  const priorEntries = new Map<string, number>();
  const allocated = new Map<Placed, HistoryEntry[]>();
  let n = 0;
  for (const placed of sorted) {
    if (placed.line.type === RESPONSE_ITEM) {
      n += 1;
      numbers.set(placed, n);
      const own = metadataOf(placed).history_sequence;
      if (!placed.fresh && own !== undefined) renumbered.set(own, n);

      const id = retainingId(payloadOf(placed));
      if (id !== undefined) byId.set(id, placed);
    }

    if (placed.line.type !== COMPACTED) continue;

    const entries = historyItemIds(placed).map((id): HistoryEntry => {
      const known = id === undefined ? undefined : knownEntry(id, byId, numbers, priorEntries);
      if (known !== undefined) return known;

      n += 1;
      if (id !== undefined) priorEntries.set(id, n);

      return id === undefined ? { kind: "fresh", number: n } : { kind: "fresh", number: n, id };
    });
    allocated.set(placed, entries);
  }

  return { numbers, renumbered, allocated };
}

// A kept sampled point follows the item it named to its new number while that item still comes before the one
// that sampled it; else (the item gone, or moved after) the item the response now follows.
function followedSample(found: Numbering, placed: Placed, own: number, oldSampled: number): number {
  const followed = found.renumbered.get(oldSampled);

  return followed !== undefined && followed < own ? followed : sampledNumber(placed, found.numbers);
}

// Codex numbers lines under a paginated header alone (`RolloutOrdinalState::for_new_rollout`, ordinal.rs): under a
// legacy one, the default of a header naming no mode, it writes none, and the reader placed the kept lines by position.
function numberOrdinals(sorted: readonly Placed[], _pass: FinalPass): void {
  let paginated = false;
  for (const [index, placed] of sorted.entries()) {
    if (placed.line.type === SESSION_META) paginated = payloadOf(placed).history_mode === PAGINATED;
    if (paginated) placed.line.ordinal = index;
    else delete placed.line.ordinal;
  }
}

// The trajectory's model is the last turn context's as read, so the last turn context the file keeps names it:
// a fresh context already does, and a kept one whose turn became last (the turns after it removed) is set to it.
function settleModel(sorted: readonly Placed[], pass: FinalPass): void {
  const last = sorted.findLast((placed) => placed.line.type === TURN_CONTEXT);
  if (last === undefined || pass.model === undefined) return;

  payloadOf(last).model = pass.model;
}

// One history entry's metadata: what it retains (an item line's, or an earlier entry's), else its own, which a
// later history may retain in turn; `base` is the entry this one starts from (baseEntry).
function settledEntry(
  placed: Placed,
  entry: HistoryEntry | undefined,
  base: JsonObject,
  found: Numbering,
  settledEntries: Map<string, Settled>,
): Settled {
  const prior = entry?.kind === "prior" ? settledEntries.get(entry.id) : undefined;
  const retained = entry?.kind === "line" ? metadataOf(entry.retained) : prior;
  if (retained !== undefined) {
    return compact({
      history_sequence: entry?.number ?? 0,
      sampled_through_sequence: retained.sampled_through_sequence,
      client_authored: retained.client_authored,
    });
  }

  const own = entry?.number ?? 0;
  // An entry settled anew (a rebuilt history) takes the derivation's numbers, and the flag of the kept entry of
  // its item, the fresh default without one; a kept entry follows its own and carries an absent one as read.
  if (placed.rebuilt !== undefined) {
    return {
      history_sequence: own,
      sampled_through_sequence: sampledNumber(placed, found.numbers),
      client_authored: base.client_authored === true,
    };
  }

  return compact({
    history_sequence: own,
    sampled_through_sequence: sampledFrom(found, placed, own, base.sampled_through_sequence),
    client_authored: base.client_authored === undefined ? undefined : base.client_authored === true,
  });
}

// The entry a history entry starts from: the old entry at its place while the history stands; once rebuilt, the
// kept entry of the item this one describes (by its retaining id), else nothing.
function baseEntry(placed: Placed, old: JsonObject, id: string | undefined): JsonObject {
  if (placed.rebuilt === undefined) return old;

  return (id === undefined ? undefined : placed.rebuilt.get(id)) ?? {};
}

// One history metadata entry as written: its base under the settled keys; an entry that retains a line, or an
// earlier history's entry, carries that one's metadata, an absent key of it included, so the absence is not
// filled from the base.
function historyEntry(
  entry: HistoryEntry | undefined,
  base: JsonObject,
  settled: Settled,
): JsonObject {
  const merged: JsonObject = { ...base, ...settled };
  if (entry === undefined || entry.kind === "fresh") return merged;

  const absent = difference(["sampled_through_sequence", "client_authored"], Object.keys(settled));

  return omit(merged, absent);
}

// A kept sampled_through_sequence followed to its new number; an absent one stays absent, never invented.
function sampledFrom(
  found: Numbering,
  placed: Placed,
  own: number,
  kept: JsonValue | undefined,
): number | undefined {
  return kept === undefined ? undefined : followedSample(found, placed, own, Number(kept));
}

// A kept sampled_through_sequence follows the item it named to its new number, or, with that item gone, the item
// the response now follows; a fresh item's, and a rebuilt history's new entries, name the last item before the
// response began; a history entry that retains an item of the file, or an entry of an earlier history (a summary
// carried forward), carries that one's settled metadata, since both come before it in the walk.
function numberHistory(sorted: readonly Placed[], _pass: FinalPass): void {
  const found = numbering(sorted);
  const settledEntries = new Map<string, Settled>();
  for (const placed of sorted) {
    if (placed.line.type === COMPACTED) {
      const entries = found.allocated.get(placed) ?? [];
      payloadOf(placed).replacement_history_metadata = historyMetadata(placed).map((old, index) => {
        const entry = entries[index];
        const id = entry?.id;
        const base = baseEntry(placed, old, id);
        const settled = settledEntry(placed, entry, base, found, settledEntries);
        if (entry?.kind !== "line" && id !== undefined) settledEntries.set(id, settled);

        return historyEntry(entry, base, settled);
      });
      continue;
    }

    if (placed.line.type !== RESPONSE_ITEM) continue;

    // A kept line without metadata is written without one, as the serializer wrote it.
    if (!placed.fresh && !isJsonObject(placed.line.metadata)) continue;

    const metadata = metadataOf(placed);
    const own = found.numbers.get(placed) ?? 0;
    const sampled = placed.fresh
      ? sampledNumber(placed, found.numbers)
      : sampledFrom(found, placed, own, metadata.sampled_through_sequence);
    // A kept line whose metadata names no number keeps naming none (absence carried, never defaulted).
    const numbered = placed.fresh || metadata.history_sequence !== undefined;
    placed.line.metadata = compact({
      ...metadata,
      history_sequence: numbered ? own : undefined,
      sampled_through_sequence: sampled,
    }) as Record<string, JsonValue>;
  }
}

// A usage record belongs to the turn active where it sits and carries that turn's ids, kept or fresh. Its turn
// total is the sum of the records in that turn so far and its thread total the sum of every record so far,
// whatever the record said when read. Every compaction names the usage record before it, and a fresh token_count
// event carries the thread total as of the record before it.
function settleUsage(sorted: readonly Placed[], _pass: FinalPass): void {
  const turns = new Map<string, TokenUsage>();
  let thread = NO_USAGE;
  let activeTurn = "";
  let latest: JsonObject | null = null;
  for (const placed of sorted) {
    const payload = payloadOf(placed);
    if (placed.line.type === TURN_CONTEXT) activeTurn = String(payload.turn_id);

    if (placed.line.type === COMPACTED) payload.latest_token_usage_record = latest;

    const freshCount =
      placed.fresh && placed.line.type === EVENT_MSG && payload.type === TOKEN_COUNT;
    if (freshCount && isJsonObject(payload.info)) {
      payload.info = { ...payload.info, total_token_usage: { ...thread } };
    }

    if (placed.line.type !== TOKEN_USAGE) continue;

    const turn = addUsage(turns.get(activeTurn) ?? NO_USAGE, usageIn(payload, "usage"));
    thread = addUsage(thread, usageIn(payload, "usage"));
    turns.set(activeTurn, turn);
    Object.assign(payload, {
      turn_id: activeTurn,
      root_turn_id: activeTurn,
      turn_token_usage: { ...turn },
      thread_token_usage: { ...thread },
    });
    latest = payload;
  }
}

// Whether a field names the thread `from`, as the UUID it spells in any form Codex parses.
function namesThread(value: JsonValue | undefined, from: string): boolean {
  return typeof value === "string" && uuidSpelled(value) === from;
}

// Every `thread_id` under a value that names `from`, renamed to `to`, however deep: a compaction's resume metadata
// and retained context name the thread in typed fields Codex refuses when they do not parse.
function renameThreadIds(value: JsonValue | undefined, from: string, to: string): void {
  if (Array.isArray(value)) {
    for (const entry of value) renameThreadIds(entry, from, to);
    return;
  }
  if (!isJsonObject(value)) return;

  const record = value as Record<string, JsonValue>;
  if (namesThread(record[THREAD_ID], from)) record[THREAD_ID] = to;
  for (const [key, entry] of Object.entries(record)) {
    if (key !== THREAD_ID) renameThreadIds(entry, from, to);
  }
}

// The thread's id reaches every line that names it, kept lines included, when the trajectory's id is not the
// one the rollout was recorded under; `from` is that id in its canonical spelling, and a field is read the same way.
function settleIdentity(sorted: readonly Placed[], pass: FinalPass): void {
  const { from: oldId, to: id } = pass.identity;
  if (oldId === undefined || oldId === id) return;

  const rename = (record: Record<string, JsonValue>): void => {
    for (const key of [THREAD_ID, "session_id"]) {
      if (namesThread(record[key], oldId)) record[key] = id;
    }
  };
  for (const placed of sorted) {
    const payload = payloadOf(placed);
    rename(payload);
    if (isJsonObject(payload.latest_token_usage_record))
      rename(payload.latest_token_usage_record as Record<string, JsonValue>);
    if (isJsonObject(payload.item)) rename(payload.item as Record<string, JsonValue>);
    renameThreadIds(payload.resume_metadata, oldId, id);
    renameThreadIds(payload.retained_context, oldId, id);
  }
}

// What a fresh compaction tells the resume (`compaction_resume_metadata` in Codex's session): the exemplar's shape
// with this thread's id, the turn context after it as the turn that was running, and the model of the turn before
// it; a blank ThreadId sinks the line, since Codex's loaders skip a line they cannot read. It carries no retained
// context: Codex's own is its message retention state, which no trajectory holds. A kept line's is carried as read.
function settleResume(sorted: readonly Placed[], pass: FinalPass): void {
  for (const [index, placed] of sorted.entries()) {
    if (placed.line.type !== COMPACTED || !placed.fresh) continue;

    const payload = payloadOf(placed);
    const next = sorted.slice(index + 1).find((later) => later.line.type === TURN_CONTEXT);
    const previous = sorted
      .slice(0, index)
      .findLast((earlier) => earlier.line.type === TURN_CONTEXT);
    const turnId: JsonValue = next === undefined ? null : (payloadOf(next).turn_id ?? null);
    const model: JsonValue =
      previous === undefined ? (pass.model ?? null) : (payloadOf(previous).model ?? null);
    payload.resume_metadata = resumeMetadata(
      payload.resume_metadata,
      pass.identity.to,
      turnId,
      model,
    );
    payload.retained_context = null;
  }
}

// The exemplar's resume metadata with this thread's id, the turn that was running, and the model before it.
function resumeMetadata(
  exemplar: JsonValue | undefined,
  threadId: string,
  turnId: JsonValue,
  model: JsonValue,
): JsonObject {
  const resume: Record<string, JsonValue> = isJsonObject(exemplar) ? { ...exemplar } : {};
  if (isJsonObject(resume.dynamic_tools)) {
    resume.dynamic_tools = { ...resume.dynamic_tools, thread_id: threadId };
  }
  resume.last_started_turn_id = turnId;
  resume.turn_attribution =
    isJsonObject(resume.turn_attribution) && turnId !== null
      ? { ...resume.turn_attribution, turn_id: turnId, root_turn_id: turnId }
      : null;
  if (isJsonObject(resume.previous_turn_settings)) {
    resume.previous_turn_settings = { ...resume.previous_turn_settings, model };
  }

  return resume;
}

// The window chain follows the final order: each compaction's number is its place in the chain and its previous
// window is the one before it; the first window is the thread's.
function settleWindows(sorted: readonly Placed[], pass: FinalPass): void {
  const { firstWindowId } = pass;
  let previous = firstWindowId;
  let count = 0;
  for (const placed of sorted) {
    if (placed.line.type !== COMPACTED) continue;

    count += 1;
    const payload = payloadOf(placed);
    Object.assign(payload, {
      window_number: count,
      first_window_id: firstWindowId,
      previous_window_id: previous,
    });
    previous = String(payload.window_id);
  }
}

function exemplarPayload(profile: Profile, key: string): Record<string, JsonValue> {
  const exemplar = exemplarOf(profile, key);
  if (!isJsonObject(exemplar.payload)) throw new Error(`exemplar "${key}" has no payload object`);

  return { ...exemplar.payload };
}

function freshMeta(profile: Profile): Record<string, JsonValue> {
  return {
    ...exemplarPayload(profile, SESSION_META),
    cli_version: profile.harness.version,
    context_window: { window_id: v7() },
  };
}

/** What every header of a write is laid under: the profile, the trajectory, the target, the thread id, and the trajectory's start. */
interface LaidRun {
  readonly profile: Profile;
  readonly trajectory: TrajectoryWithSteps;
  readonly target: SessionTarget;
  readonly id: string;
  readonly startTime: string;
}

// One segment's header payload: the kept header's, else the exemplar's, under the thread, `startTime` (the
// segment's own), the target.
function sessionMeta(
  kept: SessionMetaLine | undefined,
  startTime: string,
  run: LaidRun,
): Record<string, JsonValue> {
  const { profile, trajectory, id, target } = run;
  const payload = kept === undefined ? freshMeta(profile) : { ...jsonOf(kept.payload) };
  const roots = Array.isArray(payload.runtime_workspace_roots)
    ? payload.runtime_workspace_roots
    : [];
  Object.assign(payload, {
    id,
    session_id: id,
    timestamp: startTime,
    cwd: target.workspace,
    runtime_workspace_roots:
      kept === undefined
        ? [target.workspace]
        : roots.map((root) => (root === payload.cwd ? target.workspace : root)),
  });
  // The provider is the trajectory's: present, it is the header's; absent, the header carries none, fresh or kept,
  // and the settings events carry the launcher's name (`writtenProvider`).
  const provider = trajectory.trajectory.agent.model?.provider;
  if (provider === undefined) delete payload.model_provider;
  else payload.model_provider = provider;

  // The base instructions are the trajectory's: the kept record's text follows them and goes with them, and a
  // record without them takes the exemplar's shape around the trajectory's text.
  const text = baseInstructionsOf(trajectory);
  if (text === undefined) {
    delete payload.base_instructions;
  } else {
    const shape = isJsonObject(payload.base_instructions)
      ? payload.base_instructions
      : exemplarPayload(profile, SESSION_META).base_instructions;
    payload.base_instructions = { ...(isJsonObject(shape) ? shape : {}), text };
  }

  return payload;
}

/** A settler of the final pass: every one runs over the sorted lines with the run's identities. */
export type FinalSettler = (sorted: readonly Placed[], pass: FinalPass) => void;

/**
 * What the final pass settles against: the thread's first window, the identity change, if any, the trajectory's
 * model (none when no turn context is written), and the rollout id of each segment's file, oldest first.
 */
export interface FinalPass {
  readonly firstWindowId: string;
  readonly identity: { readonly from: string | undefined; readonly to: string };
  readonly model: string | undefined;
  readonly rolloutIds: readonly string[];
}

// Each header after the first names where its history continues from (Codex's HistoryPosition): the file before it
// by its rollout id and its own ordinal, the first its predecessor does not keep; the byte count joins in Lines.texts.
function settleLineage(sorted: readonly Placed[], pass: FinalPass): void {
  let segment = 0;
  for (const placed of sorted) {
    if (placed.line.type !== SESSION_META) continue;

    const payload = payloadOf(placed);
    const before = pass.rolloutIds[segment - 1];
    if (segment === 0) delete payload.history_base;
    else if (before === undefined) {
      throw new Error(`header ${segment} has no file before it, which the plan never places`);
    } else {
      payload.history_base = {
        thread_id: before,
        end_ordinal_exclusive: Number(placed.line.ordinal),
      };
    }
    segment += 1;
  }
}

/** The final pass, in order; Lines.texts runs exactly this list. */
export const FINAL_PASS: readonly FinalSettler[] = [
  numberOrdinals,
  numberHistory,
  settleWindows,
  settleUsage,
  settleIdentity,
  settleModel,
  settleResume,
  settleLineage,
];

/**
 * The lines of the file as the plan places them (plan.ts): each at its planned key and rank, so that the file's
 * order is the plan's. `text` settles what depends on the final order.
 */
class Lines {
  readonly #placed: Placed[] = [];

  put(line: Record<string, JsonValue>, planned: PlannedLine, mark: Mark): Placed {
    // The final pass settles fields in place; a kept payload is the caller's document, so the line is its own copy.
    const placed: Placed = {
      key: planned.key,
      order: planned.order,
      line: structuredClone(line),
      fresh: mark.fresh,
      sampledFrom: mark.sampledFrom,
      rebuilt: mark.rebuilt,
    };
    this.#placed.push(placed);

    return placed;
  }

  /**
   * The files' lines, oldest first, cut at each header after the first, each line framed once (`framed`, the
   * one framer, no string holding a file whole); each later header's `end_byte_offset` is the byte count of the
   * file before it as emitted.
   */
  texts(pass: FinalPass): string[][] {
    const sorted = this.#placed.toSorted(byPlace);
    for (const settle of FINAL_PASS) settle(sorted, pass);

    const files = [
      ...partitionWhen(
        (line) => line.type === SESSION_META,
        sorted.map((placed) => placed.line),
      ),
    ];
    const texts: string[][] = [];
    let before = 0;
    for (const rows of files) {
      const header = rows[0]?.payload;
      if (texts.length > 0 && isJsonObject(header) && isJsonObject(header.history_base)) {
        (header.history_base as Record<string, JsonValue>).end_byte_offset = before;
      }

      const emitted = [...framed(rows)];
      before = emitted.reduce((sum, text) => sum + Buffer.byteLength(text, "utf8"), 0);
      texts.push(emitted);
    }

    return texts;
  }
}

/** What writes a derived field: a settler of the final pass, the session_meta builder, the history builder, or the files' serialization. */
type Deriver =
  | FinalSettler
  | typeof sessionMeta
  | typeof ItemBuilder.prototype.history
  | typeof Lines.prototype.texts;

/**
 * The fields the writer derives, as `<kind>.<field>` by the line kind's discriminator (`line.<field>` for the
 * envelope, `response_item.metadata.<field>` for an item's metadata), each bound to the function that writes it: a
 * settler of the final pass (FINAL_PASS runs every one of them), sessionMeta, or the builder's history. The roster
 * test holds every property path of rollout.schema.json to this list, VERBATIM_FIELDS, or CONTENT_FIELDS, and
 * every settler here to FINAL_PASS, so a field a later version adds is classified and a settler dropped from the
 * pass is seen.
 */
export const DERIVED_FIELDS: Readonly<Record<string, Deriver>> = {
  "line.ordinal": numberOrdinals,
  "response_item.metadata.history_sequence": numberHistory,
  "response_item.metadata.sampled_through_sequence": numberHistory,
  "compacted.replacement_history_metadata.history_sequence": numberHistory,
  "compacted.replacement_history_metadata.sampled_through_sequence": numberHistory,
  "compacted.replacement_history": ItemBuilder.prototype.history,
  "compacted.replacement_history_metadata": numberHistory,
  "compacted.window_number": settleWindows,
  "compacted.first_window_id": settleWindows,
  "compacted.previous_window_id": settleWindows,
  "compacted.resume_metadata": settleResume,
  "compacted.retained_context": settleResume,
  "compacted.latest_token_usage_record": settleUsage,
  "compacted.latest_token_usage_record.thread_id": settleUsage,
  "compacted.latest_token_usage_record.turn_id": settleUsage,
  "compacted.latest_token_usage_record.session_id": settleUsage,
  "compacted.latest_token_usage_record.root_turn_id": settleUsage,
  "compacted.latest_token_usage_record.response_id": settleUsage,
  "compacted.latest_token_usage_record.model": settleUsage,
  "compacted.latest_token_usage_record.usage": settleUsage,
  "compacted.latest_token_usage_record.turn_token_usage": settleUsage,
  "compacted.latest_token_usage_record.thread_token_usage": settleUsage,
  "compacted.latest_token_usage_record.usage.input_tokens": settleUsage,
  "compacted.latest_token_usage_record.usage.cached_input_tokens": settleUsage,
  "compacted.latest_token_usage_record.usage.cache_write_input_tokens": settleUsage,
  "compacted.latest_token_usage_record.usage.output_tokens": settleUsage,
  "compacted.latest_token_usage_record.usage.reasoning_output_tokens": settleUsage,
  "compacted.latest_token_usage_record.usage.total_tokens": settleUsage,
  "compacted.latest_token_usage_record.turn_token_usage.input_tokens": settleUsage,
  "compacted.latest_token_usage_record.turn_token_usage.cached_input_tokens": settleUsage,
  "compacted.latest_token_usage_record.turn_token_usage.cache_write_input_tokens": settleUsage,
  "compacted.latest_token_usage_record.turn_token_usage.output_tokens": settleUsage,
  "compacted.latest_token_usage_record.turn_token_usage.reasoning_output_tokens": settleUsage,
  "compacted.latest_token_usage_record.turn_token_usage.total_tokens": settleUsage,
  "compacted.latest_token_usage_record.thread_token_usage.input_tokens": settleUsage,
  "compacted.latest_token_usage_record.thread_token_usage.cached_input_tokens": settleUsage,
  "compacted.latest_token_usage_record.thread_token_usage.cache_write_input_tokens": settleUsage,
  "compacted.latest_token_usage_record.thread_token_usage.output_tokens": settleUsage,
  "compacted.latest_token_usage_record.thread_token_usage.reasoning_output_tokens": settleUsage,
  "compacted.latest_token_usage_record.thread_token_usage.total_tokens": settleUsage,
  "event_msg.info.total_token_usage": settleUsage,
  "event_msg.info.total_token_usage.input_tokens": settleUsage,
  "event_msg.info.total_token_usage.cached_input_tokens": settleUsage,
  "event_msg.info.total_token_usage.cache_write_input_tokens": settleUsage,
  "event_msg.info.total_token_usage.output_tokens": settleUsage,
  "event_msg.info.total_token_usage.reasoning_output_tokens": settleUsage,
  "event_msg.info.total_token_usage.total_tokens": settleUsage,
  "token_usage_record.turn_id": settleUsage,
  "token_usage_record.root_turn_id": settleUsage,
  "token_usage_record.turn_token_usage": settleUsage,
  "token_usage_record.thread_token_usage": settleUsage,
  "token_usage_record.thread_id": settleIdentity,
  "token_usage_record.session_id": settleIdentity,
  "turn_context.model": settleModel,
  "session_meta.id": sessionMeta,
  "session_meta.session_id": sessionMeta,
  "session_meta.history_base": settleLineage,
  "session_meta.history_base.thread_id": settleLineage,
  "session_meta.history_base.end_ordinal_exclusive": settleLineage,
  "session_meta.history_base.end_byte_offset": Lines.prototype.texts,
};

function line(
  type: string,
  timestamp: string,
  payload: JsonValue,
  metadata?: ResponseItemMetadata,
): Record<string, JsonValue> {
  const built: Record<string, JsonValue> = { timestamp, ordinal: 0, type, payload };
  if (metadata !== undefined) built.metadata = { ...metadata };

  return built;
}

// One timestamp per line of a step (its items and its usage record, as planned), the time of what the line
// records: a call its action's start and an output its action's end; otherwise the step's start on its first line
// and its end on its last; a kept line keeps its own timestamp while no time names it, which is what reading it
// gave; what is left falls to the step's start, then to now.
function slotTimes(step: Step, slots: readonly PlannedLine[], now: string): string[] {
  const { start_time: start, end_time: end } = step;
  const last = slots.length - 1;
  const keptUsage = extensionOf<StepExtension>(step)?.usage?.line.timestamp;

  return slots.map((slot, index) => {
    const named = slot.kind === "item" ? slotTime(slot.slot) : undefined;
    const kept = slot.kind === "item" ? slotLine(step, slot.slot)?.timestamp : keptUsage;
    if (index === 0 && index === last) return named ?? start ?? end ?? kept ?? now;
    if (index === 0) return named ?? start ?? kept ?? now;
    if (index === last) return named ?? end ?? kept ?? start ?? now;

    return named ?? kept ?? start ?? now;
  });
}

/** The body of the file: the steps as lines, rendered at the places the plan gives them, with the bookkeeping fresh lines need before the final pass. */
class Body {
  readonly #profile: Profile;
  readonly #target: SessionTarget;
  readonly #plan: Plan;
  readonly #lines: Lines;
  readonly #builder: ItemBuilder;
  readonly #threadId: string;
  readonly #model: string | undefined;
  #since: Step[] = [];
  #lastItem: Placed | undefined;
  #lastResponseEnd: Placed | undefined;
  #sampledFrom: Placed | undefined;

  constructor(run: BodyRun) {
    this.#profile = run.profile;
    this.#target = run.target;
    this.#plan = run.plan;
    this.#lines = run.lines;
    this.#builder = run.builder;
    this.#model = run.model;
    this.#threadId = run.threadId;
  }

  /** Render one step's planned lines. */
  place(step: Step, position: number): void {
    const own = this.#plan.byStep[position] ?? [];
    if (step.compaction === undefined) {
      this.#placeStep(step, own);
      return;
    }

    const compacted = own.find((line) => line.kind === "compacted");
    if (compacted !== undefined) this.#placeCompaction(step, compacted);
    this.#since = [...retainedAcross(this.#since), step];
  }

  // A response samples through the item before it; a person's or the harness's item through the end of the
  // last response, 0 before any. The builder's items are the plan's, in the plan's order.
  #placeStep(step: Step, own: readonly PlannedLine[]): void {
    const built = this.#builder.items(step);
    const agent = step.source === "agent";
    const turn = own.find((line) => line.kind === "turn_context");
    if (turn !== undefined) this.#placeTurnContext(step, turn);

    this.#sampledFrom = agent ? this.#lastItem : this.#lastResponseEnd;
    const slots = own.filter((line) => line.kind === "item" || line.kind === "usage");
    const times = slotTimes(step, slots, new Date().toISOString());
    const items = [...built.items, ...built.outputs];
    let next = 0;
    for (const [index, slot] of slots.entries()) {
      const timestamp = times[index] ?? "";
      if (slot.kind === "usage") {
        this.#placeUsage(step, slot, timestamp);
        continue;
      }

      const item = items[next++];
      if (item === undefined) throw new Error("the plan has an item the builder did not render");
      this.#placeItem(item, slot, timestamp);
    }
    if (agent) this.#lastResponseEnd = this.#lastItem;

    this.#since.push(step);
  }

  // Every turn context and usage record names a model; a step that names none ran on the document's, which the
  // walk requires of a document that writes either line.
  #modelFor(step: Step): string | undefined {
    return step.model?.name ?? this.#model;
  }

  // A fresh item's numbers are placeholders until the final pass; a kept item keeps where it sampled from, for
  // the case where the item it named is gone.
  #placeItem(item: BuiltItem, planned: PlannedLine, timestamp: string): void {
    const kept = item.line;
    // A fresh line is numbered in the final pass; a kept line keeps the metadata it had, none included.
    const metadata = kept === undefined ? UNNUMBERED : kept.metadata;
    const mark: Mark = { fresh: kept === undefined, sampledFrom: this.#sampledFrom };
    this.#lastItem = this.#lines.put(
      line(RESPONSE_ITEM, timestamp, item.item, metadata),
      planned,
      mark,
    );
  }

  // A turn context names the trajectory's model: the turn's configuration, which the reader gives back as the
  // agent's; a response's own model rides on its usage record.
  #placeTurnContext(step: Step, planned: PlannedLine): void {
    const payload = exemplarPayload(this.#profile, TURN_CONTEXT);
    const turnId = v7();
    Object.assign(payload, {
      turn_id: turnId,
      root_turn_id: turnId,
      cwd: this.#target.workspace,
      model: this.#model,
    });
    const timestamp = step.start_time ?? new Date().toISOString();
    this.#lines.put(line(TURN_CONTEXT, timestamp, payload), planned, { fresh: true });
  }

  // A step with metrics writes its usage record: the kept one as read while the step's counts, response id, and
  // model still read back to it; else one rendered from the exemplar with the step's. A step naming no response
  // id gets one minted (an identity); the model is optional (TokenUsageRecord), the document's where it names
  // one. Turn ids and totals are settled in the final pass.
  #placeUsage(step: Step, planned: PlannedLine, timestamp: string): void {
    const usage = usageOf(step);
    const kept = extensionOf<StepExtension>(step)?.usage;
    const responseId = step.metrics?.response_id ?? this.#builder.id("resp", step);
    // A kept record is compared with the step's own model, an absent one with an absent one (the pinned
    // protocol permits the omission), so an untouched record goes back as read; a record rendered anew names
    // the step's model, else the document's.
    const unchanged =
      kept !== undefined &&
      isDeepStrictEqual(usage, kept.payload.usage) &&
      responseId === kept.payload.response_id &&
      step.model?.name === kept.payload.model;
    if (unchanged) {
      this.#lines.put(line(TOKEN_USAGE, timestamp, jsonOf(kept.payload)), planned, KEPT);
      return;
    }

    const model = this.#modelFor(step);

    const payload = exemplarPayload(this.#profile, TOKEN_USAGE);
    Object.assign(payload, {
      thread_id: this.#threadId,
      turn_id: "",
      session_id: this.#threadId,
      root_turn_id: "",
      response_id: responseId,
      model,
      usage,
      turn_token_usage: usage,
      thread_token_usage: usage,
    });
    this.#lines.put(line(TOKEN_USAGE, timestamp, payload), planned, { fresh: kept === undefined });
    if (kept === undefined) this.#placeTokenCount(usage, planned, timestamp);
  }

  // Codex seeds its token info on resume from the last token_count event (`last_token_info_from_rollout`) and its
  // compaction predicate reads that count, so a fresh response carries the event after its usage record, the
  // response's usage as the last; the thread total is settled in the final pass. A kept response's event is a kept
  // context line, carried as read.
  #placeTokenCount(usage: TokenUsage, planned: PlannedLine, timestamp: string): void {
    const payload = exemplarPayload(this.#profile, TOKEN_COUNT_EXEMPLAR);
    const info = isJsonObject(payload.info) ? payload.info : {};
    payload.info = { ...info, total_token_usage: { ...usage }, last_token_usage: { ...usage } };
    this.#lines.put(line(EVENT_MSG, timestamp, payload), planned, { fresh: true });
  }

  // The window chain and the history numbers are placeholders until the final pass.
  #placeCompaction(step: Step, planned: PlannedLine): void {
    const kept = extensionOf<CompactionExtension>(step)?.compacted;
    const history = this.#builder.history(step, this.#since);
    const summary = step.compaction?.summary ?? "";
    if (kept !== undefined) {
      const unchanged = !history.rebuilt && summary === kept.payload.message;
      const payload: Record<string, JsonValue> = unchanged
        ? jsonOf(kept.payload)
        : { ...jsonOf(kept.payload), message: summary, replacement_history: history.items };
      const mark: Mark = unchanged
        ? KEPT
        : { fresh: false, sampledFrom: this.#lastItem, rebuilt: keptEntriesOf(kept.payload) };
      const timestamp = step.start_time ?? step.end_time ?? kept.line.timestamp;
      this.#lines.put(line(COMPACTED, timestamp, payload), planned, mark);
      return;
    }

    const payload = exemplarPayload(this.#profile, COMPACTED);
    Object.assign(payload, {
      message: summary,
      replacement_history: history.items,
      window_id: v7(),
      compaction_response_id: this.#builder.id("resp", step),
    });
    const timestamp = step.start_time ?? step.end_time ?? new Date().toISOString();
    this.#lines.put(line(COMPACTED, timestamp, payload), planned, {
      fresh: true,
      sampledFrom: this.#lastItem,
      rebuilt: new Map(),
    });
  }
}

/**
 * Write the one line that starts a thread under `id`: a session_meta without base instructions, which Codex
 * accepts on `exec resume` and fills with its own prompt, so a session starts under an id the caller chose.
 *
 * @returns the file written
 */
export async function writeSeed(
  home: string,
  id: string,
  workspace: string,
  cliVersion: string,
  provider: string = MODEL_PROVIDER,
): Promise<string> {
  const timestamp = new Date().toISOString();
  const payload: Record<string, JsonValue> = {
    account_scoped: true,
    session_id: id,
    id,
    timestamp,
    cwd: workspace,
    runtime_workspace_roots: [workspace],
    originator: "codex_exec",
    cli_version: cliVersion,
    source: "exec",
    thread_source: "user",
    model_provider: provider,
    history_mode: "paginated",
    context_window: { window_id: v7() },
  };
  const path = rolloutPath(home, freshRolloutName(id, timestamp));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(line(SESSION_META, timestamp, payload))}\n`);

  return path;
}

// The admission under the profile: the shared helper runs the walk to its fixed point (one pass when nothing goes),
// the walk being the store's own plus a compaction step with no kept record refused by name where the profile holds
// no compacted record to write it from (one built under a provider whose compaction the recorder cannot answer; a
// kept record is written as read), so every caller writing under such a profile (the writer suite, `request` under
// the provider's) meets one refusal through one path and a drop removes the step's compaction; `to` writes under the
// launcher's own profile, which holds the record. The last pass, on the document the drops leave, resolves the model
// the turn contexts and usage records carry, none when the document writes neither, and the kept name of each
// segment.
function admitted(document: SessionDocument, profile: Profile): Admission {
  const passes: Admission[] = [];
  const under = profile.provider === undefined ? "" : ` under the provider ${profile.provider}`;
  const noRecord =
    profile.exemplars[COMPACTED] === undefined
      ? `the profile of ${profile.harness.name}@${profile.harness.version}${under} holds no compacted record, ` +
        "Codex compacting through the provider's own route there, which no fenced run measures (remote-compaction)"
      : undefined;
  const refusal = refusalOf(HARNESS_NAME, document.trajectory, (reduced) => {
    const pass = admission(reduced, document.blobs);
    passes.push(pass);

    return noRecord === undefined
      ? pass.fields
      : [...pass.fields, ...unwritableCompactions(reduced, noRecord)];
  });
  if (refusal !== undefined) throw refusal;

  const last = passes.at(-1);
  if (last === undefined)
    throw new Error("the walk ran no pass, which the shared helper never does");

  return last;
}

/**
 * Admit the document for `write` under the profile, nothing created: the admission `write` opens with, its model
 * left to the writer.
 *
 * @throws {UnsupportedFieldsError} the document carries a field the rollout has no place for, every one named
 * @throws {UnwritableDocumentError} the document holds no trajectory, or writes a turn context or usage record
 * and names no model for it
 */
export function admit(document: SessionDocument, profile: Profile): void {
  admitted(document, profile);
}

/** Where a settings event is moved to: the target workspace, the provider the thread resumes under, and the model as settled. */
interface SettledSettings {
  readonly workspace: string;
  readonly provider: string;
  readonly model: string | undefined;
  readonly readModel: JsonValue | undefined;
}

// A settings event under the target workspace, the roots that named its cwd or the session's recorded one (`from`)
// moved as session_meta's are; its provider the one the thread resumes under (`writtenProvider`: Codex resumes under
// the newest file's last settings event, any thread's, before its header, measured), since the snapshot requires
// one (`ThreadSettingsSnapshot` in `protocol.rs`) and Codex skips a line it cannot read; its model as the turn
// contexts' where it carried the one read.
function movedSettings(
  settings: JsonObject,
  from: JsonValue | undefined,
  to: SettledSettings,
): JsonObject {
  const roots = Array.isArray(settings.runtime_workspace_roots)
    ? settings.runtime_workspace_roots
    : [];
  const model =
    settings.model === to.readModel && to.model !== undefined ? to.model : settings.model;

  return {
    ...settings,
    model_provider_id: to.provider,
    ...(model === undefined ? {} : { model }),
    cwd: to.workspace,
    runtime_workspace_roots: roots.map((root) =>
      root === settings.cwd || root === from ? to.workspace : root,
    ),
  };
}

// A segment's header line at its planned place, every segment's.
function placeHeaders(lines: Lines, plan: Plan, metas: readonly Record<string, JsonValue>[]): void {
  for (const planned of plan.lines) {
    if (planned.kind !== "session_meta") continue;

    const meta = metas[planned.segment];
    if (meta === undefined) throw new Error(`the plan has a header for segment ${planned.segment}`);

    lines.put(meta, planned, KEPT);
  }
}

/** What the kept context lines are settled against: the trajectory's model, the target, the provider the thread resumes under, and the session's recorded cwd, which the roots are matched by. */
interface SettledContext {
  readonly model: string | undefined;
  readonly workspace: string;
  readonly provider: string;
  readonly recordedCwd: JsonValue | undefined;
}

// The kept context lines the plan keeps, each turn context under the target's workspace and, where it carried
// the model the trajectory was read with, the model as edited (an edit of the trajectory's model reaches every
// turn context that carried it).
function placeContext(lines: Lines, plan: Plan, settled: SettledContext): void {
  const turns = plan.lines.flatMap((planned) =>
    planned.kind === "context" && planned.line.type === TURN_CONTEXT ? [planned.line] : [],
  );
  const readModel = turns.at(-1)?.payload.model;
  for (const planned of plan.lines) {
    if (planned.kind !== "context") continue;

    const entry = planned.line;
    const payload = { ...jsonOf(entry.payload) };
    if (entry.type === TURN_CONTEXT) {
      payload.cwd = settled.workspace;
      if (payload.model === readModel && settled.model !== undefined) payload.model = settled.model;
    }
    // Codex resumes in the cwd of the last settings event it finds, before session_meta's, so a moved session
    // moves it too (`resumed_thread_settings` in the history crate).
    if (
      entry.type === EVENT_MSG &&
      payload.type === THREAD_SETTINGS_APPLIED &&
      isJsonObject(payload.thread_settings)
    ) {
      payload.thread_settings = movedSettings(payload.thread_settings, settled.recordedCwd, {
        workspace: settled.workspace,
        provider: settled.provider,
        model: settled.model,
        readModel,
      });
    }

    lines.put({ ...jsonOf(entry), payload }, planned, KEPT);
  }
}

/** One file of the lineage as the writer lays it: its header line, its path, and its name taken apart. */
interface Laid {
  readonly header: Record<string, JsonValue>;
  readonly path: string;
  readonly name: RolloutName;
}

/** A segment to lay: its kept header, none for the one fresh file of a document that kept none, and its kept name as the walk admitted it, none for a fresh file. */
interface Segment {
  readonly header: SessionMetaLine | undefined;
  readonly name: KeptName | undefined;
}

// A segment's file: at its kept name, else a fresh one by `start`, a successor's with a rollout id of its own; a
// fresh successor must sort after the file before it (Codex resumes the newest name), a kept one the walk held.
function segmentPath(
  target: SessionTarget,
  id: string,
  start: string,
  kept: KeptName | undefined,
  previous: RolloutName | undefined,
): { readonly path: string; readonly name: RolloutName } {
  const name = kept ?? freshRolloutName(id, start, previous === undefined ? id : v7());
  const path = rolloutPath(target.home, name);
  if (previous !== undefined && kept === undefined && compareRollouts(previous, name) >= 0) {
    throw new UnwritableDocumentError(
      `codex cannot name the rollout that continues ${previous.stamp}'s: its header's time ${start} does not sort after that file's name, and Codex resumes a thread at its newest name`,
    );
  }

  return { path, name };
}

// The lineage's files, oldest first: each segment's header under the thread's identity (the first's start the
// trajectory's, a later one's its own, which Codex stamps at the revert) at the path segmentPath gives it.
function laidFiles(run: LaidRun, segments: readonly Segment[]): Laid[] {
  const { target, id, startTime } = run;
  const laid: Laid[] = [];
  let previous: RolloutName | undefined;
  for (const [index, segment] of segments.entries()) {
    const start = index === 0 ? startTime : (segment.header?.payload.timestamp ?? startTime);
    const payload = sessionMeta(segment.header, start, run);
    const { path, name } = segmentPath(target, id, start, segment.name, previous);
    laid.push({
      header: line(SESSION_META, segment.header?.timestamp ?? startTime, payload),
      path,
      name,
    });
    previous = name;
  }

  return laid;
}

/**
 * Write the document's root trajectory as a rollout under `target.home`: one file, or the files of the lineage
 * the trajectory kept, each header after the first naming the file before it.
 *
 * @returns the thread id the harness resumes by, and the files written, oldest first
 * @throws {UnsupportedFieldsError} the document carries a field the rollout has no place for, every one named
 * @throws {UnwritableDocumentError} the document holds no trajectory, writes a turn context or usage record and
 * names no model for it, or has a lineage's fresh successor that would not be the thread's newest file
 * @throws {Error} the profile lacks an exemplar a fresh step needs
 */
export async function write(
  document: SessionDocument,
  profile: Profile,
  target: SessionTarget,
): Promise<SessionFiles> {
  const { model, names } = admitted(document, profile);
  const trajectory = rootTrajectory(document.trajectory);
  const kept = keptExtension(document, trajectory.trajectory_id);
  const context = kept?.rollout.lines ?? [];
  const id = threadIdOf(trajectory.trajectory_id);
  const startTime =
    trajectory.trajectory.start_time ?? trajectory.steps[0]?.start_time ?? new Date().toISOString();
  const segments = keptSegments(kept).map((segment, k) => ({
    header: segment.header,
    name: names[k],
  }));
  const plan = planLines(trajectory.steps, context, laterHeaderOrdinals(kept));
  const lines = new Lines();
  const laid = laidFiles(
    { profile, trajectory, target, id, startTime },
    segments.length === 0 ? [{ header: undefined, name: undefined }] : segments,
  );
  checkHomeHolds(
    target.home,
    id,
    laid.map((file) => ({ ...file.name, path: file.path })),
  );
  placeHeaders(
    lines,
    plan,
    laid.map((file) => file.header),
  );
  placeContext(lines, plan, {
    model,
    workspace: target.workspace,
    provider: writtenProvider(trajectory.trajectory),
    recordedCwd: kept?.rollout.meta.payload.cwd,
  });
  const first = laid[0]?.header.payload;
  const windowId =
    isJsonObject(first) && isJsonObject(first.context_window)
      ? String(first.context_window.window_id)
      : "";
  const body = new Body({
    profile,
    target,
    plan,
    lines,
    builder: new ItemBuilder(profile, document.blobs, { id, steps: trajectory.steps, context }),
    model,
    threadId: id,
  });
  for (const [index, step] of trajectory.steps.entries()) body.place(step, index);

  const texts = lines.texts({
    firstWindowId: windowId,
    identity: {
      from: kept === undefined ? undefined : uuidSpelled(kept.rollout.meta.payload.id),
      to: id,
    },
    model,
    rolloutIds: laid.map((file) => file.name.rolloutId),
  });
  if (texts.length !== laid.length) {
    throw new Error(`${texts.length} files serialized for ${laid.length} segments laid`);
  }

  // Every file is staged before any is replaced, so a destination refused (a file this process may not write) or
  // a write that fails leaves the lineage as it was: a child never names a base that changed under it.
  const staged: StagedWrite[] = [];
  try {
    for (const [file, text] of zip(laid, texts)) {
      await mkdir(dirname(file.path), { recursive: true });
      staged.push(await stageWrite(file.path, text));
    }
    for (const write of staged) await write.commit();
  } finally {
    for (const write of staged) write.discard();
  }

  return { sessionId: id, paths: laid.map((file) => file.path) };
}

/** A new thread id: a UUID, the grammar the rollout file name and the session_meta line carry. */
export function mint(): string {
  return randomUUID();
}
