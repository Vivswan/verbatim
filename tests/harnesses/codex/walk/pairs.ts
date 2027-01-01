// The expectation model's reading of the usage records a compaction pairs with: the record the plan writes right
// before a kept `compacted` line naming its response is the compaction's own (the summary reply's, or after a turn
// the record alone), one response with it; and the context-line record a compaction's own turn context gives its
// ids. Apart from expected.ts, which holds the rest of the model, so that each file stays readable at its size.
import type { Step } from "../../../../src/atif/document/records.ts";
import type { TokenUsageLine } from "../../../../src/harnesses/codex/harness/records.ts";
import { isTurnContextLine, type Plan } from "../../../../src/harnesses/codex/store/plan.ts";
import { spelledId } from "../../../../src/harnesses/codex/store/util.ts";

/** A planned body as the model plans it: the plan, the steps it was planned from (the plan's step index is theirs), and each context line's given index. */
export interface PlannedLike {
  readonly plan: Plan;
  readonly steps: readonly Step[];
  readonly lines: readonly number[];
}

/** The ids the duplicate check has seen: every response id claimed, and the step (by position) whose own claim each is. */
export interface Holders {
  readonly responses: ReadonlySet<string>;
  readonly holders: ReadonlyMap<string, number>;
}

/** A kept compaction's response id as the model reads it from the step's record; none without one. */
export type CompactionIdOf = (step: Step) => string | undefined;

/** The usage record written right before a kept compaction, carrying its id: a step's (by position) or a kept context line's (by given index). */
export type UsageBefore =
  | { readonly kind: "step"; readonly position: number }
  | { readonly kind: "context"; readonly line: number };

/** A usage record the plan writes, under the id the written file gives it. */
interface UsageWritten {
  readonly record: UsageBefore;
  readonly id: unknown;
}

type PlannedLine = Plan["lines"][number];

/** A kept context usage line as the plan places it. */
type ContextUsage = Extract<PlannedLine, { kind: "context" }> & { readonly line: TokenUsageLine };

// The usage record a planned line writes: a step's under its metrics' response id, a context line's as read.
function usageWritten(
  body: PlannedLike,
  kept: readonly number[],
  line: PlannedLine,
): UsageWritten | undefined {
  if (line.kind === "usage") {
    const position = kept[line.step] as number;

    return { record: { kind: "step", position }, id: body.steps[line.step]?.metrics?.response_id };
  }
  if (line.kind !== "context" || line.line.type !== "token_usage_record") return undefined;

  const given = body.lines[line.index] ?? line.index;

  return { record: { kind: "context", line: given }, id: line.line.payload.response_id };
}

/**
 * The usage record the plan writes right before each kept compaction whose response id it carries (no item, turn
 * context or compaction between, one record pairing once), by the compaction's position: one response, so the
 * compaction claims no response id of its own while that record still holds the id when the check reaches the
 * compaction (pairStands).
 */
export function usageBeforeCompactions(
  body: PlannedLike,
  kept: readonly number[],
  idOf: CompactionIdOf,
): Map<number, UsageBefore> {
  const before = new Map<number, UsageBefore>();
  let last: UsageWritten | undefined;
  for (const line of body.plan.lines) {
    if (line.kind === "item" || isTurnContextLine(line)) last = undefined;
    last = usageWritten(body, kept, line) ?? last;
    if (line.kind !== "compacted") continue;

    const id = idOf(body.steps[line.step] as Step);
    if (spelledId(last?.id) && id === last.id) before.set(kept[line.step] as number, last.record);
    last = undefined;
  }

  return before;
}

/**
 * Whether the usage record before a compaction still holds the compaction's id as the check reaches it: a step's
 * record holds it as that step's own claim (a later duplicate's is written under a minted id); a context line's
 * while no step claimed it, the compaction then holding it for the pair, the line's own claim being that one.
 */
export function pairStands(seen: Holders, before: UsageBefore | undefined, id: unknown): boolean {
  if (before === undefined || !spelledId(id)) return false;
  if (before.kind === "context") return !seen.responses.has(id);

  return seen.holders.get(id) === before.position;
}

// The kept context usage line right before the plan's line at `index`, context lines between.
function contextUsageBefore(
  lines: readonly PlannedLine[],
  index: number,
): ContextUsage | undefined {
  for (let at = index - 1; at >= 0; at -= 1) {
    const line = lines[at];
    if (line?.kind !== "context") return undefined;
    if (line.line.type === "token_usage_record") return line as ContextUsage;
  }

  return undefined;
}

// The given index of the kept context usage line the compaction planned at `index` gives its ids: the record
// before the `compacted` line naming its response, a turn context after the line (world lines between), as a
// post-turn compaction's record is written; none otherwise.
function recordTurnedBy(
  body: PlannedLike,
  index: number,
  idOf: CompactionIdOf,
): number | undefined {
  const { lines } = body.plan;
  const line = lines[index];
  if (line?.kind !== "compacted") return undefined;

  const usage = contextUsageBefore(lines, index);
  const opened = lines
    .slice(index + 1)
    .find((later) => !(later.kind === "context" && later.line.type === "world_state"));
  if (usage === undefined || opened === undefined || !isTurnContextLine(opened)) return undefined;

  const id = idOf(body.steps[line.step] as Step);
  if (!spelledId(id) || usage.line.payload.response_id !== id) return undefined;

  return body.lines[usage.index] ?? usage.index;
}

/** The kept context usage lines (by given index) a compaction's own turn context gives their ids. */
export function turnedByCompaction(body: PlannedLike, idOf: CompactionIdOf): Set<number> {
  const turned = new Set<number>();
  for (const index of body.plan.lines.keys()) {
    const record = recordTurnedBy(body, index, idOf);
    if (record !== undefined) turned.add(record);
  }

  return turned;
}
