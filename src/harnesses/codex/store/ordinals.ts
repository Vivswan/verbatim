// The kept ordinals of a step's lines and the order they keep in the file, for the plan (plan.ts): the key a line
// lands at, where each kept step's turn ends, and which kept steps the trajectory moved out of their file order.

import { Order } from "effect";
import { sortedLastIndex } from "es-toolkit/compat";
import type { Step } from "../../../atif/document/records.ts";
import type { ActionExtension, CompactionExtension, StepExtension } from "../harness/records.ts";
import { extensionOf } from "./util.ts";

/** A line's place: a kept ordinal (0 for session_meta), then the fresh lines after it in order. */
export interface Key {
  readonly major: number;
  readonly minor: number;
}

/** A line placed: its key, and its rank among the lines planned, which settles equal keys. */
export interface PlacedLine {
  readonly key: Key;
  readonly order: number;
}

/** The order of keys: the kept ordinal, then the fresh lines after it. */
export const compareKeys: Order.Order<Key> = Order.Struct({
  major: Order.Number,
  minor: Order.Number,
});

/** The order of placed lines, the file's: by key, then by rank. */
export const byPlace: Order.Order<PlacedLine> = Order.Struct({
  key: compareKeys,
  order: Order.Number,
});

/**
 * The ordinals of a step's kept lines: its items, its usage record, its outputs, or its compaction; none for a
 * fresh step, and none from a record of the kind the step no longer is (a compaction whose compaction was dropped).
 */
export function keptOrdinals(step: Step): number[] {
  const compacted =
    step.compaction === undefined ? undefined : extensionOf<CompactionExtension>(step)?.compacted;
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
export function firstKeptOrdinal(step: Step): number | undefined {
  const ordinals = keptOrdinals(step);

  return ordinals.length === 0 ? undefined : Math.min(...ordinals);
}

/**
 * Where each kept step's turn ends in the kept file: just before the next kept step or the next kept turn
 * context, whichever comes first after the step's last kept line, or past every kept line when neither does.
 * A fresh step placed after it then lands after the context lines that trail it and inside the same turn. A kept
 * compaction's reaches over the turn context Codex wrote after its line (the first one after it), so a step put
 * behind the compaction lands in the turn that context opens, after it (GAPS `compaction-usage`).
 */
export function tailsOf(
  steps: readonly Step[],
  turnContexts: readonly number[],
  maxKept: number,
): number[] {
  const starts = steps.flatMap((step) => {
    const first = firstKeptOrdinal(step);

    return first === undefined ? [] : [first];
  });
  const boundaries = [...starts, ...turnContexts].toSorted((a, b) => a - b);
  const contexts = new Set(turnContexts);

  return steps.map((step) => {
    const last = Math.max(-1, ...keptOrdinals(step));
    const after = sortedLastIndex(boundaries, last);
    const next = boundaries[after];
    const own = isKeptCompaction(step) && next !== undefined && contexts.has(next);
    const boundary = boundaries[own ? after + 1 : after];

    return boundary === undefined ? maxKept : boundary - 1;
  });
}

function isKeptCompaction(step: Step): boolean {
  return (
    step.compaction !== undefined && extensionOf<CompactionExtension>(step)?.compacted !== undefined
  );
}
