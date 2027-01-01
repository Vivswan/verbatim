// The rollout invariants a written file must hold whatever was edited: ordinals and history numbers contiguous,
// every sampled point an earlier existing item or 0, a compaction's history numbered in step with its items (an
// entry that retains an item of the file carries that item's number, any other the next one), every usage record
// inside the turn active at its position (a compaction's own record inside the turn the compaction opens), under
// that turn context's own and root turn ids, with numeric counts and totals that are the sums of the records so
// far in its turn and in the thread, every compaction
// carrying the usage record before it whole, the window chain consecutive, no turn context left without an item
// before the next (a compaction's own turn context after its line excepted), authorship a boolean where named.
import { isDeepStrictEqual } from "node:util";
import { spelledId } from "../../../../src/harnesses/codex/store/util.ts";
// Each write test runs this over the final line list. Every finding is `<relation>: <detail>`, the relation one of
// RELATIONS; invariants.test.ts breaks each relation once and holds the checker to naming it.

/** The relations the checker holds a file to, each the prefix of the finding that names it. */
export const RELATIONS = [
  "ordinal",
  "history-number",
  "sampled",
  "history-length",
  "history-order",
  "history-retained",
  "history-new",
  "window-number",
  "window-previous",
  "window-first",
  "latest-usage",
  "usage-turn",
  "usage-numeric",
  "usage-turn-total",
  "usage-thread-total",
  "turn-empty",
  "authorship",
] as const;

type Relation = (typeof RELATIONS)[number];

interface Line {
  readonly type: string;
  readonly ordinal?: number;
  readonly payload: Record<string, unknown>;
  readonly metadata?: Record<string, unknown>;
}

interface UsageLike {
  readonly response_id?: unknown;
}

const USAGE_FIELDS = [
  "input_tokens",
  "cached_input_tokens",
  "cache_write_input_tokens",
  "output_tokens",
  "reasoning_output_tokens",
  "total_tokens",
] as const;

type Counts = Record<(typeof USAGE_FIELDS)[number], number>;

const NO_COUNTS: Counts = {
  input_tokens: 0,
  cached_input_tokens: 0,
  cache_write_input_tokens: 0,
  output_tokens: 0,
  reasoning_output_tokens: 0,
  total_tokens: 0,
};

function fail(walk: Walk, relation: Relation, detail: string): void {
  walk.broken.push(`${relation}: ${detail}`);
}

function number(value: unknown): number {
  return typeof value === "number" ? value : Number.NaN;
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

function historyEntries(line: Line): Record<string, unknown>[] {
  const metadata = line.payload.replacement_history_metadata;

  return Array.isArray(metadata) ? metadata.map(record) : [];
}

function countsOf(value: unknown): Counts {
  const object = record(value);

  return Object.fromEntries(USAGE_FIELDS.map((field) => [field, number(object[field])])) as Counts;
}

function addCounts(a: Counts, b: Counts): Counts {
  return Object.fromEntries(USAGE_FIELDS.map((field) => [field, a[field] + b[field]])) as Counts;
}

function sameCounts(a: Counts, b: Counts): boolean {
  return USAGE_FIELDS.every((field) => a[field] === b[field]);
}

/** An item line's settled metadata, which a history entry retaining the item must carry. */
interface ItemNumbers {
  readonly sequence: number;
  readonly sampled: number | undefined;
  readonly client: unknown;
}

/** What the walk carries from line to line. */
interface Walk {
  readonly broken: string[];
  readonly seen: Set<number>;
  readonly numberById: Map<string, ItemNumbers>;
  readonly turnCounts: Map<string, Counts>;
  itemCount: number;
  activeTurn: string;
  /** The active turn context's root turn: a spawned agent's names the root of its spawn tree. */
  activeRoot: string;
  turnItems: number;
  /** The last line that was no world line was a compacted one, so a turn context here is the compaction's own. */
  afterCompaction: boolean;
  /** The active turn context is a compaction's own, which needs no item. */
  compactionTurn: boolean;
  latestUsage: UsageLike | null;
  threadCounts: Counts;
  windowCount: number;
  previousWindow: string;
  paginated: boolean;
}

function checkSampled(walk: Walk, where: string, sequence: number, sampled: number): void {
  if (!walk.seen.has(sampled) || sampled >= sequence) {
    fail(walk, "sampled", `${where} sampled through ${sampled}, which is not an earlier item`);
  }
}

function checkItem(walk: Walk, line: Line): void {
  walk.itemCount += 1;
  // A line without metadata, or whose metadata names no number (the serializer leaves out what the harness had
  // none of, and the writer carries the absence), counts among the items and names no number of its own; one
  // whose metadata names no sampled point has that much less to check.
  const own = line.metadata?.history_sequence;
  const sequence = own === undefined ? walk.itemCount : number(own);
  if (sequence !== walk.itemCount)
    fail(walk, "history-number", `history_sequence ${sequence} at item ${walk.itemCount}`);

  const sampled = line.metadata?.sampled_through_sequence;
  if (sampled !== undefined) checkSampled(walk, `item ${sequence}`, sequence, number(sampled));
  checkAuthorship(walk, `item ${sequence}`, line.metadata);
  walk.seen.add(sequence);
  const id = line.payload.id;
  if (spelledId(id)) walk.numberById.set(id, numbersOf(sequence, line.metadata));
}

// Authorship, where metadata names it, is a boolean (the writer reads the flag as one); a value of another kind
// is held here alone, as given, so an entry retaining it is compared to it exactly.
function checkAuthorship(
  walk: Walk,
  where: string,
  metadata: Record<string, unknown> | undefined,
): void {
  const client = metadata?.client_authored;
  if (client !== undefined && typeof client !== "boolean") {
    fail(walk, "authorship", `${where} client_authored ${JSON.stringify(client)} is not a boolean`);
  }
}

// The numbers a later history may retain of an item or an entry: its sequence, and its sampled point and
// authorship where it has them, as given, absent where it has none.
function numbersOf(sequence: number, metadata: Record<string, unknown> | undefined): ItemNumbers {
  const sampled = metadata?.sampled_through_sequence;

  return {
    sequence,
    sampled: sampled === undefined ? undefined : number(sampled),
    client: metadata?.client_authored,
  };
}

// An entry that retains an item of the file, or an entry of an earlier history, carries that one's settled
// metadata; any other takes the next number, never one an item has.
function checkHistoryEntry(
  walk: Walk,
  where: string,
  entry: Record<string, unknown>,
  id: unknown,
): void {
  const value = number(entry.history_sequence);
  checkAuthorship(walk, `${where} entry ${value}`, entry);
  const retained = spelledId(id) ? walk.numberById.get(id) : undefined;
  if (retained !== undefined) {
    const sampled =
      entry.sampled_through_sequence === undefined
        ? undefined
        : number(entry.sampled_through_sequence);
    const same =
      value === retained.sequence &&
      sampled === retained.sampled &&
      entry.client_authored === retained.client;
    if (!same) {
      fail(
        walk,
        "history-retained",
        `${where}: history item ${id} carries ${value}/${String(entry.sampled_through_sequence)}/${String(entry.client_authored)}, its line ${retained.sequence}/${retained.sampled}/${String(retained.client)}`,
      );
    }

    return;
  }

  if (walk.seen.has(value)) {
    fail(walk, "history-new", `${where}: new history number ${value} is an item's already`);
    return;
  }

  walk.itemCount += 1;
  if (value !== walk.itemCount) {
    fail(walk, "history-new", `${where}: new history number ${value}, expected ${walk.itemCount}`);
  }

  walk.seen.add(value);
  // A later history may retain this entry (a summary carried forward) and must carry its metadata, an absent
  // key of it included.
  if (spelledId(id)) walk.numberById.set(id, numbersOf(value, entry));
}

function checkHistoryNumbers(walk: Walk, line: Line): void {
  const history = line.payload.replacement_history;
  const items = Array.isArray(history) ? history.map(record) : [];
  const entries = historyEntries(line);
  const where = `compaction at ${line.ordinal}`;
  if (!Array.isArray(history) || history.length !== entries.length) {
    fail(walk, "history-length", `${where}: history and its metadata differ in length`);
  }

  for (const [position, entry] of entries.entries()) {
    const value = number(entry.history_sequence);
    const before = number(entries[position - 1]?.history_sequence ?? 0);
    if (!(value > before))
      fail(walk, "history-order", `${where}: history number ${value} after ${before}`);

    if (entry.sampled_through_sequence !== undefined) {
      checkSampled(walk, `${where}: entry ${value}`, value, number(entry.sampled_through_sequence));
    }
    checkHistoryEntry(walk, where, entry, items[position]?.id);
  }
}

function checkCompaction(walk: Walk, line: Line, firstWindowId: string): void {
  checkHistoryNumbers(walk, line);
  walk.windowCount += 1;
  const payload = line.payload;
  if (payload.window_number !== walk.windowCount) {
    fail(
      walk,
      "window-number",
      `window_number ${String(payload.window_number)}, expected ${walk.windowCount}`,
    );
  }

  if (payload.previous_window_id !== walk.previousWindow) {
    fail(
      walk,
      "window-previous",
      `previous_window_id ${String(payload.previous_window_id)} at window ${walk.windowCount}`,
    );
  }

  if (payload.first_window_id !== firstWindowId)
    fail(walk, "window-first", `first_window_id ${String(payload.first_window_id)}`);

  const latest = payload.latest_token_usage_record as UsageLike | null;
  if (!isDeepStrictEqual(latest ?? null, walk.latestUsage ?? null)) {
    fail(
      walk,
      "latest-usage",
      `compaction at ${line.ordinal} names usage ${String(latest?.response_id)}, the record before it is ${String(walk.latestUsage?.response_id)}, or the record differs`,
    );
  }

  walk.previousWindow = String(payload.window_id);
}

// The turn a usage record belongs to: the active one, unless the `compacted` line after it (events and world lines
// alone between) names its response, which Codex records under the turn context it writes right after that line
// (a world line alone between).
function usageTurnOf(lines: readonly Line[], index: number, active: TurnIds): TurnIds {
  const response = lines[index]?.payload.response_id;
  if (!spelledId(response)) return active;

  const nextAt = pastLines(lines, index, ["world_state", "event_msg"]);
  const next = lines[nextAt];
  if (next?.type !== "compacted" || next.payload.compaction_response_id !== response) return active;

  const opened = lines[pastLines(lines, nextAt, ["world_state"])];

  return opened?.type === "turn_context" ? turnIdsOf(opened) : active;
}

// The index of the first line after `from` whose type is not among `skipped`; the length when none is.
function pastLines(lines: readonly Line[], from: number, skipped: readonly string[]): number {
  let at = from + 1;
  while (at < lines.length && skipped.includes(lines[at]?.type ?? "")) at += 1;

  return at;
}

/** A turn context's own turn and its root turn, which the usage records of its turn carry apart. */
interface TurnIds {
  readonly turn: string;
  readonly root: string;
}

function turnIdsOf(line: Line): TurnIds {
  const turn = String(line.payload.turn_id);

  return { turn, root: spelledId(line.payload.root_turn_id) ? line.payload.root_turn_id : turn };
}

function checkUsage(walk: Walk, lines: readonly Line[], index: number): void {
  const line = lines[index] as Line;
  const { turn_id, root_turn_id, response_id } = line.payload;
  const where = `usage ${String(response_id)}`;
  const ids = usageTurnOf(lines, index, { turn: walk.activeTurn, root: walk.activeRoot });
  if (ids.turn === "" || turn_id !== ids.turn || root_turn_id !== ids.root) {
    fail(
      walk,
      "usage-turn",
      `${where} carries turn_id ${String(turn_id)} and root_turn_id ${String(root_turn_id)} under turn ${ids.turn || "(none)"} of root ${ids.root || "(none)"}`,
    );
  }

  let numeric = true;
  for (const key of ["usage", "turn_token_usage", "thread_token_usage"]) {
    const counts = countsOf(line.payload[key]);
    const broken = USAGE_FIELDS.filter((field) => !Number.isFinite(counts[field]));
    if (broken.length > 0) {
      numeric = false;
      fail(walk, "usage-numeric", `${where}: ${key}.${broken.join(", ")} not a number`);
    }
  }

  walk.latestUsage = line.payload as UsageLike;
  if (!numeric) return;

  const own = countsOf(line.payload.usage);
  const turn = addCounts(walk.turnCounts.get(ids.turn) ?? NO_COUNTS, own);
  walk.turnCounts.set(ids.turn, turn);
  walk.threadCounts = addCounts(walk.threadCounts, own);
  if (!sameCounts(countsOf(line.payload.turn_token_usage), turn)) {
    fail(walk, "usage-turn-total", `${where}: not the sum of the turn's records so far`);
  }

  if (!sameCounts(countsOf(line.payload.thread_token_usage), walk.threadCounts)) {
    fail(walk, "usage-thread-total", `${where}: not the sum of the thread's records so far`);
  }
}

// Codex numbers lines under a paginated header alone (ordinal.rs); a legacy header's lines carry none.
function checkOrdinal(walk: Walk, line: Line, index: number): void {
  if (line.type === "session_meta") walk.paginated = line.payload.history_mode === "paginated";
  if (walk.paginated && line.ordinal !== index) {
    fail(walk, "ordinal", `${line.ordinal} at position ${index}`);
  }
  if (!walk.paginated && line.ordinal !== undefined) {
    fail(walk, "ordinal", `${line.ordinal} on a legacy-mode line at position ${index}`);
  }
}

function checkLine(walk: Walk, lines: readonly Line[], index: number, firstWindowId: string): void {
  const line = lines[index] as Line;
  checkOrdinal(walk, line, index);

  if (line.type === "turn_context") {
    if (walk.activeTurn !== "" && walk.turnItems === 0 && !walk.compactionTurn)
      fail(walk, "turn-empty", `turn ${walk.activeTurn} has no item before the turn at ${index}`);

    const ids = turnIdsOf(line);
    walk.activeTurn = ids.turn;
    walk.activeRoot = ids.root;
    walk.turnItems = 0;
    walk.compactionTurn = walk.afterCompaction;
  }
  if (line.type !== "world_state") walk.afterCompaction = line.type === "compacted";

  if (line.type === "response_item") {
    walk.turnItems += 1;
    checkItem(walk, line);
  }

  if (line.type === "compacted") checkCompaction(walk, line, firstWindowId);
  if (line.type === "token_usage_record") checkUsage(walk, lines, index);
}

/**
 * The list of every invariant the lines break, empty when they hold.
 *
 * @param firstWindowId - the thread's first window, which the chain starts from
 */
export function brokenInvariants(lines: readonly Line[], firstWindowId: string): string[] {
  const walk: Walk = {
    broken: [],
    seen: new Set([0]),
    numberById: new Map(),
    turnCounts: new Map(),
    itemCount: 0,
    activeTurn: "",
    activeRoot: "",
    turnItems: 0,
    afterCompaction: false,
    compactionTurn: false,
    latestUsage: null,
    threadCounts: NO_COUNTS,
    windowCount: 0,
    previousWindow: firstWindowId,
    paginated: false,
  };
  for (const index of lines.keys()) checkLine(walk, lines, index, firstWindowId);

  if (walk.activeTurn !== "" && walk.turnItems === 0 && !walk.compactionTurn)
    fail(walk, "turn-empty", `turn ${walk.activeTurn} has no item before the end of the file`);

  return walk.broken;
}
