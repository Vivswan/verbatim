// ATIF v2 into a Codex rollout under a CODEX_HOME. A line the trajectory kept comes back at its ordinal with its
// item rebuilt in place; a line it did not keep comes from the profile's exemplar of its kind and lands right
// after the cursor, which kept lines move and each kept step's turn tail advances, so a step inserted anywhere
// lands where the trajectory has it. Every field that depends on the final order is settled in one pass over
// the sorted lines, kept and fresh alike: ordinals, history numbers, the turn a usage record belongs to, usage
// totals, the window chain, and the usage a compaction names. The file alone is the session: codex-cli 0.179.0
// resumes it by the id in its name with no index beside it, and the cwd it records is the target workspace.

import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { ModelMetadata, Step, TrajectoryWithSteps } from "../../../atif/records.ts";
import type { Placement, SessionDocument, SessionFiles } from "../../../harnesses/records.ts";
import { isJsonObject, type JsonObject, type JsonValue } from "../../../json.ts";
import type { Profile } from "../../../profile/records.ts";
import {
  type ActionExtension,
  type CompactionExtension,
  MODEL_PROVIDER,
  type ResponseItemMetadata,
  ROLLOUT_FILE_NAME,
  SESSIONS_DIR,
  type StepExtension,
  type TokenUsage,
  type TrajectoryExtension,
} from "../records.ts";
import {
  type BuiltItem,
  exemplarOf,
  ItemBuilder,
  retainedAcross,
  type StepItems,
} from "./items.ts";
import { baseInstructionsOf, extensionOf, keptExtension, rootTrajectory } from "./util.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TURN_CONTEXT = "turn_context";
const TOKEN_USAGE = "token_usage_record";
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
  event_msg: "kept",
  token_usage_record: "trajectory",
  compacted: "trajectory",
  "line.timestamp": "trajectory",
  "line.type": "kept",
  "line.payload": "kept",
  "session_meta.timestamp": "trajectory",
  "session_meta.cwd": "target",
  "session_meta.cli_version": "exemplar",
  "session_meta.base_instructions": "trajectory",
  "session_meta.base_instructions.text": "trajectory",
  "session_meta.runtime_workspace_roots": "target",
  "session_meta.originator": "exemplar",
  "session_meta.source": "exemplar",
  "session_meta.thread_source": "exemplar",
  "session_meta.model_provider": "trajectory",
  "session_meta.account_scoped": "exemplar",
  "turn_context.cwd": "target",
  "turn_context.model": "trajectory",
  "turn_context.approval_policy": "exemplar",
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
  "response_item.metadata.client_authored": "kept",
  "response_item.metadata.retained_source": "kept",
  "response_item.metadata.retained_source.id.role": "kept",
  "response_item.metadata.retained_source.revision": "kept",
  "response_item.metadata.retained_source.complete": "kept",
  "event_msg.type": "kept",
  "event_msg.info": "kept",
  "event_msg.info.total_token_usage.input_tokens": "kept",
  "event_msg.info.total_token_usage.cached_input_tokens": "kept",
  "event_msg.info.total_token_usage.cache_write_input_tokens": "kept",
  "event_msg.info.total_token_usage.output_tokens": "kept",
  "event_msg.info.total_token_usage.reasoning_output_tokens": "kept",
  "event_msg.info.last_token_usage.input_tokens": "kept",
  "event_msg.info.last_token_usage.cached_input_tokens": "kept",
  "event_msg.info.last_token_usage.cache_write_input_tokens": "kept",
  "event_msg.info.last_token_usage.output_tokens": "kept",
  "event_msg.info.last_token_usage.reasoning_output_tokens": "kept",
  "event_msg.rate_limits": "kept",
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
  "compacted.retained_context": "kept",
};

/** The order-dependent fields and the identities the final pass leaves as read, each with why. */
export const VERBATIM_FIELDS: Readonly<Record<string, string>> = {
  "response_item.metadata.user_input_order":
    "Codex's count of the person's inputs within a turn; the lines do not derive it",
  "response_item.metadata.retained_source.id": "the retained record's identity, kept whole",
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
  "session_meta.history_mode": "the name of a mode, not a place in the history",
  "turn_context.turn_id":
    "the turn's own identity; usage records are pointed at it, it is not pointed",
  "turn_context.root_turn_id": "the turn's own identity",
  "token_usage_record.usage": "the response's own counts as Codex reported them",
  "token_usage_record.usage.total_tokens":
    "the sum of the response's own counts, written with them",
  "token_usage_record.turn_token_usage.total_tokens": "written whole with the turn total",
  "token_usage_record.thread_token_usage.total_tokens": "written whole with the thread total",
  "event_msg.info.total_token_usage":
    "a token_count UI event: kept as read, never derived, not read on resume",
  "event_msg.info.last_token_usage": "a token_count UI event, as above",
  "event_msg.info.model_context_window": "a token_count UI event, as above",
  "event_msg.info.total_token_usage.total_tokens": "a token_count UI event, as above",
  "event_msg.info.last_token_usage.total_tokens": "a token_count UI event, as above",
  "event_msg.info.last_usage_includes_reasoning": "a token_count UI event, as above",
  "compacted.resume_metadata": "opaque at this version, null in every record seen",
};

/** Where a line sits before the final pass: the kept ordinal it follows, and its rank among the lines after it. */
interface Key {
  readonly major: number;
  readonly minor: number;
}

/** How a line is placed: fresh lines, and a rebuilt compaction history, get their numbers in the final pass. */
interface Mark {
  readonly fresh: boolean;
  readonly sampledFrom?: Placed;
  readonly numberHistory?: boolean;
}

/**
 * A line before the final pass: placed by key, fresh or kept, and where its numbers come from: for a fresh item
 * the item its response was sampled through; for a compaction whose history was built here, the same, for the
 * history's own metadata.
 */
interface Placed {
  readonly key: Key;
  readonly line: Record<string, JsonValue>;
  readonly fresh: boolean;
  readonly sampledFrom: Placed | undefined;
  readonly numberHistory: boolean;
}

/** The settled metadata an entry retaining an item carries: the item's number, sampled point, and authorship. */
interface Settled {
  readonly history_sequence: number;
  readonly sampled_through_sequence: number;
  readonly client_authored: boolean;
}

/**
 * One entry of a compaction's replacement history: its number, and what it retains when it does: an item line of
 * the file, or an entry of an earlier compaction's history (a summary carried forward), by id.
 */
interface HistoryEntry {
  readonly number: number;
  readonly retained?: Placed;
  readonly priorId?: string;
}

/**
 * The new history number of every item, of every kept number that still names a kept item, and of each entry
 * of each compaction's replacement history.
 */
interface Numbering {
  readonly numbers: ReadonlyMap<Placed, number>;
  readonly renumbered: ReadonlyMap<number, number>;
  readonly allocated: ReadonlyMap<Placed, readonly HistoryEntry[]>;
}

/** What one writing run gives its body: where lines go, who builds items, and the thread being written. */
interface BodyRun {
  readonly profile: Profile;
  readonly target: Placement;
  readonly lines: Lines;
  readonly builder: ItemBuilder;
  readonly trajectory: TrajectoryWithSteps;
  readonly threadId: string;
  readonly firstKeptTurn: number | undefined;
  readonly keptTurns: boolean;
}

function compareKeys(a: Key, b: Key): number {
  return a.major === b.major ? a.minor - b.minor : a.major - b.major;
}

/** A typed store record as the JSON it is on the line. */
function jsonOf(record: object): Record<string, JsonValue> {
  return record as Record<string, JsonValue>;
}

function payloadOf(line: Placed): Record<string, JsonValue> {
  return line.line.payload as Record<string, JsonValue>;
}

function metadataOf(placed: Placed): ResponseItemMetadata {
  const metadata = placed.line.metadata;
  if (!isJsonObject(metadata)) return UNNUMBERED;

  return {
    ...metadata,
    history_sequence: Number(metadata.history_sequence),
    sampled_through_sequence: Number(metadata.sampled_through_sequence),
    client_authored: metadata.client_authored === true,
  };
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

function historyMetadata(placed: Placed): JsonObject[] {
  const payload = payloadOf(placed);
  const history = Array.isArray(payload.replacement_history) ? payload.replacement_history : [];
  const kept = Array.isArray(payload.replacement_history_metadata)
    ? payload.replacement_history_metadata
    : [];

  return history.map((_item, index) => {
    const old = kept[index];

    return isJsonObject(old) ? old : {};
  });
}

function historyItemIds(placed: Placed): (string | undefined)[] {
  const history = payloadOf(placed).replacement_history;

  return (Array.isArray(history) ? history : []).map((item) =>
    isJsonObject(item) && typeof item.id === "string" ? item.id : undefined,
  );
}

// What a history entry retains by its id: an item line of the file, else an entry of an earlier history.
function knownEntry(
  id: string,
  byId: ReadonlyMap<string, Placed>,
  numbers: ReadonlyMap<Placed, number>,
  priorEntries: ReadonlyMap<string, number>,
): HistoryEntry | undefined {
  const retained = byId.get(id);
  if (retained !== undefined) return { number: numbers.get(retained) ?? 0, retained };

  const prior = priorEntries.get(id);

  return prior === undefined ? undefined : { number: prior, priorId: id };
}

// History numbers follow the final order, a compaction's replacement items counting as Codex counts them: an
// entry that retains an item of the file (by a non-empty id) carries that item's number, any other takes the next
// one.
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
      if (!placed.fresh) renumbered.set(metadataOf(placed).history_sequence, n);

      const id = payloadOf(placed).id;
      if (typeof id === "string" && id !== "") byId.set(id, placed);
    }

    if (placed.line.type !== COMPACTED) continue;

    const entries = historyItemIds(placed).map((id): HistoryEntry => {
      const known = id === undefined ? undefined : knownEntry(id, byId, numbers, priorEntries);
      if (known !== undefined) return known;

      n += 1;
      if (id !== undefined && id !== "") priorEntries.set(id, n);

      return { number: n };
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

function numberOrdinals(sorted: readonly Placed[], _pass: FinalPass): void {
  for (const [index, { line }] of sorted.entries()) line.ordinal = index;
}

// One history entry's metadata: what it retains (an item line's, or an earlier entry's), else its own, which a
// later history may retain in turn.
function settledEntry(
  placed: Placed,
  entry: HistoryEntry | undefined,
  old: JsonObject,
  found: Numbering,
  settledEntries: Map<string, Settled>,
): Settled {
  const prior = entry?.priorId === undefined ? undefined : settledEntries.get(entry.priorId);
  const retained = entry?.retained === undefined ? prior : metadataOf(entry.retained);
  if (retained !== undefined) {
    return {
      history_sequence: entry?.number ?? 0,
      sampled_through_sequence: retained.sampled_through_sequence,
      client_authored: retained.client_authored,
    };
  }

  const own = entry?.number ?? 0;
  const oldSampled = Number(old.sampled_through_sequence ?? 0);

  return {
    history_sequence: own,
    sampled_through_sequence: placed.numberHistory
      ? sampledNumber(placed, found.numbers)
      : followedSample(found, placed, own, oldSampled),
    client_authored: old.client_authored === true,
  };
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
      const ids = historyItemIds(placed);
      payloadOf(placed).replacement_history_metadata = historyMetadata(placed).map((old, index) => {
        const entry = entries[index];
        const settled = settledEntry(placed, entry, old, found, settledEntries);
        const id = ids[index];
        if (entry?.retained === undefined && id !== undefined && id !== "")
          settledEntries.set(id, settled);

        return { ...(placed.numberHistory ? {} : old), ...settled };
      });
      continue;
    }

    if (placed.line.type !== RESPONSE_ITEM) continue;

    const metadata = metadataOf(placed);
    const own = found.numbers.get(placed) ?? 0;
    const sampled = placed.fresh
      ? sampledNumber(placed, found.numbers)
      : followedSample(found, placed, own, metadata.sampled_through_sequence);
    placed.line.metadata = {
      ...metadata,
      history_sequence: found.numbers.get(placed) ?? 0,
      sampled_through_sequence: sampled,
    };
  }
}

// A usage record belongs to the turn active where it sits and carries that turn's ids, kept or fresh. Its turn
// total is the sum of the records in that turn so far and its thread total the sum of every record so far,
// whatever the record said when read. Every compaction names the usage record before it.
function settleUsage(sorted: readonly Placed[], _pass: FinalPass): void {
  const turns = new Map<string, TokenUsage>();
  let thread = NO_USAGE;
  let activeTurn = "";
  let latest: JsonObject | null = null;
  for (const placed of sorted) {
    const payload = payloadOf(placed);
    if (placed.line.type === TURN_CONTEXT) activeTurn = String(payload.turn_id);

    if (placed.line.type === COMPACTED) payload.latest_token_usage_record = latest;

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

// The thread's id reaches every line that names it, kept lines included, when the trajectory's id is not the
// one the rollout was recorded under.
function settleIdentity(sorted: readonly Placed[], pass: FinalPass): void {
  const { from: oldId, to: id } = pass.identity;
  if (oldId === undefined || oldId === id) return;

  const rename = (record: Record<string, JsonValue>): void => {
    for (const key of ["thread_id", "session_id"]) {
      if (record[key] === oldId) record[key] = id;
    }
  };
  for (const placed of sorted) {
    const payload = payloadOf(placed);
    rename(payload);
    if (isJsonObject(payload.latest_token_usage_record))
      rename(payload.latest_token_usage_record as Record<string, JsonValue>);
    if (isJsonObject(payload.item)) rename(payload.item as Record<string, JsonValue>);
  }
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
    context_window: { window_id: randomUUID() },
  };
}

function sessionMeta(
  profile: Profile,
  kept: TrajectoryExtension | undefined,
  trajectory: TrajectoryWithSteps,
  id: string,
  startTime: string,
  target: Placement,
): Record<string, JsonValue> {
  const payload =
    kept === undefined ? freshMeta(profile) : { ...jsonOf(kept.rollout.meta.payload) };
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
  // The provider is the trajectory's: present, it is the record's; absent, the record carries none, fresh or kept.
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

/** What the final pass settles against: the thread's first window and the identity change, if any. */
export interface FinalPass {
  readonly firstWindowId: string;
  readonly identity: { readonly from: string | undefined; readonly to: string };
}

/** The final pass, in order; Lines.text runs exactly this list. */
export const FINAL_PASS: readonly FinalSettler[] = [
  numberOrdinals,
  numberHistory,
  settleWindows,
  settleUsage,
  settleIdentity,
];

/** What writes a derived field: a settler of the final pass, the session_meta builder, or the history builder. */
type Deriver = FinalSettler | typeof sessionMeta | typeof ItemBuilder.prototype.history;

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
  "compacted.replacement_history": ItemBuilder.prototype.history,
  "compacted.replacement_history_metadata": numberHistory,
  "compacted.window_number": settleWindows,
  "compacted.first_window_id": settleWindows,
  "compacted.previous_window_id": settleWindows,
  "compacted.latest_token_usage_record": settleUsage,
  "token_usage_record.turn_id": settleUsage,
  "token_usage_record.root_turn_id": settleUsage,
  "token_usage_record.turn_token_usage": settleUsage,
  "token_usage_record.thread_token_usage": settleUsage,
  "token_usage_record.thread_id": settleIdentity,
  "token_usage_record.session_id": settleIdentity,
  "session_meta.id": sessionMeta,
  "session_meta.session_id": sessionMeta,
};

// A turn is its items: a kept turn context that no item follows before the next turn context, or the end of the
// file, opened a turn whose steps the trajectory removed, and goes with them.
function withoutEmptyTurns(sorted: readonly Placed[]): Placed[] {
  return sorted.filter((placed, index) => {
    if (placed.line.type !== TURN_CONTEXT) return true;

    const rest = sorted.slice(index + 1);
    const next = rest.findIndex((later) => later.line.type === TURN_CONTEXT);
    const turn = next === -1 ? rest : rest.slice(0, next);

    return turn.some((later) => later.line.type === RESPONSE_ITEM);
  });
}

/**
 * The lines of the file as they are placed: a kept line by its ordinal, a new one right after the cursor, which
 * a kept line moves to itself and the body moves past the tail of each kept step's turn. `text` settles what
 * depends on the final order.
 */
class Lines {
  readonly #placed: Placed[] = [];
  #cursor: Key = { major: 0, minor: 0 };

  put(line: Record<string, JsonValue>, ordinal: number | undefined, mark: Mark): Placed {
    const key: Key =
      ordinal === undefined
        ? { major: this.#cursor.major, minor: this.#cursor.minor + 1 }
        : { major: ordinal, minor: 0 };
    if (compareKeys(key, this.#cursor) > 0) this.#cursor = key;

    // The final pass settles fields in place; a kept payload is the caller's document, so the line is its own copy.
    const placed: Placed = {
      key,
      line: structuredClone(line),
      fresh: mark.fresh,
      sampledFrom: mark.sampledFrom,
      numberHistory: mark.numberHistory === true,
    };
    this.#placed.push(placed);

    return placed;
  }

  /** The kept ordinal the cursor stands at. */
  major(): number {
    return this.#cursor.major;
  }

  /** Move the cursor past the kept ordinal `key`, never back. */
  after(key: number): void {
    if (key > this.#cursor.major) this.#cursor = { major: key, minor: 0 };
  }

  /** Put the cursor at the start, so what comes next lands by its own position. */
  rewind(): void {
    this.#cursor = { major: 0, minor: 0 };
  }

  text(pass: FinalPass): string {
    const sorted = withoutEmptyTurns(this.#placed.toSorted((a, b) => compareKeys(a.key, b.key)));
    for (const settle of FINAL_PASS) settle(sorted, pass);

    return `${sorted.map(({ line }) => JSON.stringify(line)).join("\n")}\n`;
  }
}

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

function rolloutPath(
  home: string,
  id: string,
  startTime: string,
  keptName: string | undefined,
): string {
  const stamp = ROLLOUT_FILE_NAME.exec(keptName ?? "")?.groups?.stamp;
  if (stamp !== undefined && keptName?.includes(id)) {
    const [year, month, day] = stamp.slice(0, 10).split("-");

    return join(home, SESSIONS_DIR, String(year), String(month), String(day), keptName);
  }

  const at = new Date(startTime);
  if (Number.isNaN(at.getTime()))
    throw new Error(`"${startTime}" is not a timestamp the file can be named by`);

  const [date, clock] = at.toISOString().slice(0, 19).split("T");
  const [year, month, day] = String(date).split("-");
  const name = `rollout-${date}T${String(clock).replaceAll(":", "-")}-${id}.jsonl`;

  return join(home, SESSIONS_DIR, String(year), String(month), String(day), name);
}

/** A step's token counts as a usage object; a count the step lacks is zero, as the store has no absent count. */
function usageOf(step: Step): TokenUsage {
  const metrics = step.metrics ?? {};

  return {
    input_tokens: metrics.input_tokens ?? 0,
    cached_input_tokens: metrics.cache_read_tokens ?? 0,
    cache_write_input_tokens: metrics.cache_write_tokens ?? 0,
    output_tokens: metrics.output_tokens ?? 0,
    reasoning_output_tokens: metrics.reasoning_tokens ?? 0,
    total_tokens: (metrics.input_tokens ?? 0) + (metrics.output_tokens ?? 0),
  };
}

/** One line of a step about to be placed: an item, or the step's usage record. */
type Slot =
  | { readonly kind: "item"; readonly built: BuiltItem }
  | { readonly kind: "usage"; readonly kept: string | undefined };

function slotsOf(step: Step, built: StepItems, usage: boolean): Slot[] {
  const asSlot = (item: BuiltItem): Slot => ({ kind: "item", built: item });
  const record: Slot[] = usage
    ? [{ kind: "usage", kept: extensionOf<StepExtension>(step)?.usage?.line.timestamp }]
    : [];

  return [...built.items.map(asSlot), ...record, ...built.outputs.map(asSlot)];
}

// One timestamp per line, the time of what the line records: a call its action's start and an output its action's
// end; otherwise the step's start on its first line and its end on its last; a kept line keeps its own timestamp
// while no time names it, which is what reading it gave; what is left falls to the step's start, then to now.
function slotTimes(step: Step, slots: readonly Slot[], now: string): string[] {
  const { start_time: start, end_time: end } = step;
  const last = slots.length - 1;

  return slots.map((slot, index) => {
    const named = slot.kind === "item" ? slot.built.time : undefined;
    const kept = slot.kind === "item" ? slot.built.line?.timestamp : slot.kept;
    if (index === 0 && index === last) return named ?? start ?? end ?? kept ?? now;
    if (index === 0) return named ?? start ?? kept ?? now;
    if (index === last) return named ?? end ?? kept ?? start ?? now;

    return named ?? kept ?? start ?? now;
  });
}

/** The ordinals of a step's kept lines: its items, its outputs, or its compaction; none for a fresh step. */
function keptOrdinals(step: Step): number[] {
  const compacted = extensionOf<CompactionExtension>(step)?.compacted;
  if (compacted !== undefined) return [compacted.line.ordinal];

  const own = extensionOf<StepExtension>(step);
  const items = (own?.items ?? []).map((kept) => kept.line.ordinal);
  const usage = own?.usage === undefined ? [] : [own.usage.line.ordinal];
  const outputs = (step.actions ?? []).flatMap((action) => {
    const output = extensionOf<ActionExtension>(action)?.output;

    return output === undefined ? [] : [output.line.ordinal];
  });

  return [...items, ...usage, ...outputs];
}

/** The ordinal of the first kept line of a step, or none for a fresh step. */
function firstKeptOrdinal(step: Step): number | undefined {
  const ordinals = keptOrdinals(step);

  return ordinals.length === 0 ? undefined : Math.min(...ordinals);
}

// Where each kept step's turn ends in the kept file: just before the next kept step or the next kept turn
// context, whichever comes first after the step's last kept line, or past every kept line when neither does.
// A fresh step placed after it then lands after the context lines that trail it and inside the same turn.
function tailsOf(
  steps: readonly Step[],
  turnContexts: readonly number[],
  maxKept: number,
): number[] {
  const starts = steps.flatMap((step) => {
    const first = firstKeptOrdinal(step);

    return first === undefined ? [] : [first];
  });
  const boundaries = [...starts, ...turnContexts].toSorted((a, b) => a - b);

  return steps.map((step) => {
    const last = Math.max(-1, ...keptOrdinals(step));
    const boundary = boundaries.find((ordinal) => ordinal > last);

    return boundary === undefined ? maxKept : boundary - 1;
  });
}

// A kept step is displaced when the trajectory moved it before a kept step that preceded it in the file: its kept
// ordinals would put it back, so it is placed by the cursor instead, like a fresh step.
function displacedOf(steps: readonly Step[]): boolean[] {
  let last = -1;

  return steps.map((step) => {
    const first = firstKeptOrdinal(step);
    if (first === undefined) return false;
    if (first < last) return true;

    last = Math.max(...keptOrdinals(step));

    return false;
  });
}

/** The body of the file: the steps as lines, with the bookkeeping fresh lines need before the final pass. */
class Body {
  readonly #profile: Profile;
  readonly #target: Placement;
  readonly #lines: Lines;
  readonly #builder: ItemBuilder;
  readonly #threadId: string;
  readonly #model: string | undefined;
  #since: Step[] = [];
  readonly #firstKeptTurn: number | undefined;
  readonly #keptTurns: boolean;
  #lastItem: Placed | undefined;
  #previous: Step | undefined;
  #lastResponseEnd: Placed | undefined;
  #sampledFrom: Placed | undefined;
  #turnPlaced = false;

  constructor(run: BodyRun) {
    this.#profile = run.profile;
    this.#target = run.target;
    this.#lines = run.lines;
    this.#builder = run.builder;
    this.#model = run.trajectory.trajectory.agent.model?.name;
    this.#threadId = run.threadId;
    this.#firstKeptTurn = run.firstKeptTurn;
    this.#keptTurns = run.keptTurns;
  }

  /**
   * Place one step's lines; a kept step in its file order then moves the cursor past its turn's tail in the kept
   * file. A displaced kept step (one the trajectory moved before a kept step that preceded it) lands by the cursor
   * like a fresh one, its lines in trajectory order.
   */
  place(step: Step, tail: number, displaced: boolean): void {
    if (step.compaction === undefined) {
      this.#placeStep(step, displaced);
    } else {
      this.#placeCompaction(step, displaced);
      this.#since = [...retainedAcross(this.#since), step];
      this.#previous = step;
    }

    if (firstKeptOrdinal(step) !== undefined && !displaced) this.#lines.after(tail);
  }

  // A response samples through the item before it; a person's or the harness's item through the end of the
  // last response, 0 before any.
  #placeStep(step: Step, displaced: boolean): void {
    const built = this.#builder.items(step);
    const fresh = extensionOf<StepExtension>(step) === undefined;
    const agent = step.source === "agent";
    if (agent) this.#checkTellsApart(built);

    // A kept step in its file order anchors at its first kept line before anything is decided from the cursor,
    // so a fresh line it gained lands inside its own turn and its kept turn context counts as its own; its kept
    // ordinals hold only while its own lines and the steps around it keep their file order.
    const first = firstKeptOrdinal(step);
    if (first !== undefined && !displaced) this.#lines.after(first - 1);

    // A turn starts at a fresh user step (at every user step when the file kept no turn context), and before an
    // agent step outside every turn when it is fresh or writes a usage record, so no usage record sits outside
    // a turn.
    const starts = step.source === "user" && (fresh || !this.#keptTurns);
    const outside = agent && !this.#inTurn() && (fresh || step.metrics !== undefined);
    if (starts || outside) this.#placeTurnContext(step);

    this.#sampledFrom = agent ? this.#lastItem : this.#lastResponseEnd;
    const slots = slotsOf(step, built, agent && step.metrics !== undefined);
    this.#placeSlots(step, slots, built.retainedOrder && !displaced);
    if (agent) this.#lastResponseEnd = this.#lastItem;

    this.#since.push(step);
    this.#previous = step;
  }

  #placeSlots(step: Step, slots: readonly Slot[], retained: boolean): void {
    const times = slotTimes(step, slots, new Date().toISOString());
    for (const [index, slot] of slots.entries()) {
      const timestamp = times[index] ?? "";
      if (slot.kind === "usage") this.#placeUsage(step, retained, timestamp);
      else this.#placeItem(slot.built, timestamp, retained);
    }
  }

  // Codex's store tells two responses apart by the output or the usage record between them; two agent steps
  // in a row with neither would read back as one.
  #checkTellsApart(built: StepItems): void {
    const previous = this.#previous;
    if (previous?.source !== "agent" || previous.metrics !== undefined) return;

    const outputs = this.#builder.items(previous).outputs.length > 0;
    if (!outputs && built.items.length > 0) {
      throw new Error(
        "two agent steps in a row where the first has no metrics and no tool output: the store tells responses apart by their usage record or output, so they would read back as one; keep the first step's metrics or merge the steps",
      );
    }
  }

  #inTurn(): boolean {
    return (
      this.#turnPlaced ||
      (this.#firstKeptTurn !== undefined && this.#lines.major() >= this.#firstKeptTurn)
    );
  }

  // A fresh item's numbers are placeholders until the final pass; a kept item keeps where it sampled from, for
  // the case where the item it named is gone, and its ordinal only while its step's item order stands.
  #placeItem(item: BuiltItem, timestamp: string, retainedOrder: boolean): void {
    const kept = item.line;
    const metadata = kept?.metadata ?? UNNUMBERED;
    const mark: Mark = { fresh: kept === undefined, sampledFrom: this.#sampledFrom };
    this.#lastItem = this.#lines.put(
      line(RESPONSE_ITEM, timestamp, item.item, metadata),
      retainedOrder ? kept?.ordinal : undefined,
      mark,
    );
  }

  #placeTurnContext(step: Step): void {
    const payload = exemplarPayload(this.#profile, TURN_CONTEXT);
    const turnId = randomUUID();
    Object.assign(payload, {
      turn_id: turnId,
      root_turn_id: turnId,
      cwd: this.#target.workspace,
      model: step.model?.name ?? this.#model ?? payload.model,
    });
    const timestamp = step.start_time ?? new Date().toISOString();
    this.#lines.put(line(TURN_CONTEXT, timestamp, payload), undefined, { fresh: true });
    this.#turnPlaced = true;
  }

  // A step with metrics writes its usage record: the kept one as read while the step's counts, response id, and
  // model still read back to it, else the kept one with those from the step; a step without one gets the
  // exemplar's. Turn ids and totals are settled in the final pass.
  #placeUsage(step: Step, retainedOrder: boolean, timestamp: string): void {
    const usage = usageOf(step);
    const kept = extensionOf<StepExtension>(step)?.usage;
    if (kept !== undefined) {
      const payload = jsonOf(kept.payload);
      const responseId = step.metrics?.response_id;
      const model = step.model?.name;
      // The rollout schema requires both on a usage record, so a step that dropped one cannot be written as read.
      if (responseId === undefined || model === undefined) {
        throw new Error(
          `the usage record of a response read from the rollout needs the step's metrics.response_id and model.name, which the step no longer has; the record cannot carry their absence, so set them or delete the metrics`,
        );
      }
      const unchanged =
        isDeepStrictEqual(usage, payload.usage) &&
        responseId === kept.payload.response_id &&
        model === kept.payload.model;
      const settled: Record<string, JsonValue> = unchanged
        ? payload
        : { ...payload, response_id: responseId, model, usage: { ...usage } };
      const ordinal = retainedOrder ? kept.line.ordinal : undefined;
      this.#lines.put(line(TOKEN_USAGE, timestamp, settled), ordinal, { fresh: false });
      return;
    }

    const payload = exemplarPayload(this.#profile, TOKEN_USAGE);
    Object.assign(payload, {
      thread_id: this.#threadId,
      turn_id: "",
      session_id: this.#threadId,
      root_turn_id: "",
      response_id: step.metrics?.response_id ?? this.#builder.id("resp"),
      model: step.model?.name ?? this.#model ?? payload.model,
      usage,
      turn_token_usage: usage,
      thread_token_usage: usage,
    });
    this.#lines.put(line(TOKEN_USAGE, timestamp, payload), undefined, { fresh: true });
  }

  // The window chain and the history numbers are placeholders until the final pass.
  #placeCompaction(step: Step, displaced: boolean): void {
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
        : { fresh: false, numberHistory: true, sampledFrom: this.#lastItem };
      const timestamp = step.start_time ?? step.end_time ?? kept.line.timestamp;
      const ordinal = displaced ? undefined : kept.line.ordinal;
      this.#lines.put(line(COMPACTED, timestamp, payload), ordinal, mark);
      return;
    }

    const payload = exemplarPayload(this.#profile, COMPACTED);
    Object.assign(payload, {
      message: summary,
      replacement_history: history.items,
      window_id: randomUUID(),
      compaction_response_id: this.#builder.id("resp"),
    });
    const timestamp = step.start_time ?? step.end_time ?? new Date().toISOString();
    this.#lines.put(line(COMPACTED, timestamp, payload), undefined, {
      fresh: true,
      numberHistory: true,
      sampledFrom: this.#lastItem,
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
    model_provider: MODEL_PROVIDER,
    history_mode: "paginated",
    context_window: { window_id: randomUUID() },
  };
  const path = rolloutPath(home, id, timestamp, undefined);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(line(SESSION_META, timestamp, payload))}\n`);

  return path;
}

// A model's name reaches the turn contexts and usage records, the trajectory's provider the session_meta; the
// rollout has no field for the rest, so a model carrying any other field is refused by name.
function checkModels(trajectory: TrajectoryWithSteps): void {
  const check = (model: ModelMetadata | undefined, where: string, allowed: readonly string[]) => {
    const extra = Object.keys(model ?? {}).filter((key) => !allowed.includes(key));
    if (extra.length > 0) {
      throw new Error(
        `${where} carries model.${extra.join(", model.")}, which no rollout field holds; drop it or use --live`,
      );
    }
  };
  check(trajectory.trajectory.agent.model, "the trajectory's agent", ["name", "provider"]);
  for (const [index, step] of trajectory.steps.entries())
    check(step.model, `step ${index}`, ["name"]);
}

// A call item is the model's; a step that is neither the model's nor a compaction (whose own actions a `compacted`
// line leaves out, GAPS `compaction-content`) cannot carry one, so its actions are refused by name.
function checkActions(trajectory: TrajectoryWithSteps): void {
  for (const [index, step] of trajectory.steps.entries()) {
    const carries = (step.actions?.length ?? 0) > 0;
    if (step.source !== "agent" && step.compaction === undefined && carries) {
      throw new Error(
        `step ${index} is not the model's and carries actions, which only a response holds in a rollout; drop them or make the step the model's`,
      );
    }
  }
}

/**
 * Write the document's root trajectory as one rollout under `target.home`.
 *
 * @returns the thread id the harness resumes by, and the one file written
 * @throws {Error} the document has no root trajectory, a step has no Codex form, an image has no bytes, or the
 * profile lacks an exemplar a fresh step needs
 */
export async function write(
  document: SessionDocument,
  profile: Profile,
  target: Placement,
): Promise<SessionFiles> {
  const trajectory = rootTrajectory(document.trajectory);
  checkModels(trajectory);
  checkActions(trajectory);
  const kept = keptExtension(document, trajectory.trajectory_id);
  const id = UUID.test(trajectory.trajectory_id) ? trajectory.trajectory_id : randomUUID();
  const startTime =
    trajectory.trajectory.start_time ?? trajectory.steps[0]?.start_time ?? new Date().toISOString();
  const lines = new Lines();
  const meta = sessionMeta(profile, kept, trajectory, id, startTime, target);
  lines.put(line(SESSION_META, kept?.rollout.meta.timestamp ?? startTime, meta), 0, KEPT);
  const context = kept?.rollout.lines ?? [];
  // The trajectory's model is the last turn context's as read; an edit of it reaches every turn context that
  // carried that model, as the cwd reaches every turn context.
  const readModel = context.findLast((entry) => entry.type === TURN_CONTEXT)?.payload.model;
  const model = trajectory.trajectory.agent.model?.name;
  for (const entry of context) {
    const payload = { ...jsonOf(entry.payload) };
    if (entry.type === TURN_CONTEXT) {
      payload.cwd = target.workspace;
      if (model !== undefined && readModel !== undefined && payload.model === readModel) {
        payload.model = model;
      }
    }

    lines.put({ ...jsonOf(entry), payload }, entry.ordinal, KEPT);
  }

  const windowId = isJsonObject(meta.context_window) ? String(meta.context_window.window_id) : "";
  const maxKept = Math.max(
    0,
    ...context.map((entry) => entry.ordinal),
    ...trajectory.steps.flatMap(keptOrdinals),
  );
  const turnContexts = context.flatMap((entry) =>
    entry.type === TURN_CONTEXT ? [entry.ordinal] : [],
  );
  const body = new Body({
    profile,
    target,
    lines,
    builder: new ItemBuilder(profile, document.blobs),
    trajectory,
    threadId: id,
    firstKeptTurn: turnContexts.length === 0 ? undefined : Math.min(...turnContexts),
    keptTurns: turnContexts.length > 0,
  });
  const tails = tailsOf(trajectory.steps, turnContexts, maxKept);
  const displaced = displacedOf(trajectory.steps);
  lines.rewind();
  for (const [index, step] of trajectory.steps.entries()) {
    body.place(step, tails[index] ?? maxKept, displaced[index] === true);
  }

  const path = rolloutPath(target.home, id, startTime, kept?.rollout.file);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(
    path,
    lines.text({
      firstWindowId: windowId,
      identity: { from: kept?.rollout.meta.payload.id, to: id },
    }),
  );

  return { sessionId: id, paths: [path] };
}
