// The plan's assignments on a step as the drops leave it, which the walk admits a standing step by: a part's
// index is the position of the item the plan writes it into (what the reader gives back), a kept item no slot
// expresses goes, and every index naming a kept item after one that goes would name another once the kept list
// shifts; read again after each index that goes, since the part then joins another run, until they settle. The
// holders' records as the rules read them live here too, since the plan dereferences them as the writer does.

import type { Action, ContentPart, Step } from "../../../atif/document/records.ts";
import { VERBATIM_EXTENSION_NAMESPACE } from "../../../atif/document/records.ts";
import type { BlockCandidate } from "../harness/blocks.ts";
import type {
  ActionExtension,
  CompactionExtension,
  KeptItem,
  PartExtension,
  StepExtension,
} from "../harness/records.ts";
import {
  type ItemPart,
  type ItemSlot,
  type MessagePart,
  planSlots,
  type StepSlots,
  textCandidate,
} from "../store/plan.ts";
import { extensionOf } from "../store/util.ts";

/** A holder of an extensions map, whose record under verbatim's namespace the rules read or strip. */
export type Holder = { readonly extensions?: Record<string, unknown> };

/** A content part as the plan reads it while a call rule is still open: its marker carries the step's own action, its image no bytes. */
type JudgedPart = ItemPart<Action, MessagePart>;

export const ITEM_INDEX =
  "the item index names no kept item the plan writes the part into at the position it gives it (another item, or the position of another); the reader gives back the position of the item written";
export const ITEM_SHIFT =
  "the item index names a kept item after one no part names, which goes; the kept items are indexed by position, so the index would name another";
export const UNEXPRESSED_ITEM =
  "a kept item no surviving part or call names; the writer writes no item for it";

// A holder without its record, which is what the rules read once the record is refused whole.
export function unrecorded<T extends Holder>(holder: T): T {
  const { [VERBATIM_EXTENSION_NAMESPACE]: _gone, ...rest } = holder.extensions ?? {};

  return Object.keys(rest).length === 0
    ? ({ ...holder, extensions: undefined } as T)
    : ({ ...holder, extensions: rest } as T);
}

/** The kept items of a step past heldStep, whose record is one the reader wrote or none: its record's items. */
export function keptItemsOf(step: Step): readonly KeptItem[] {
  const record = extensionOf<StepExtension | CompactionExtension>(step);

  return record === undefined || "compacted" in record ? [] : record.items;
}

/** A part's record less one key: the record without it, gone when the key was all of it. */
export function withoutRecordKey<P extends ContentPart>(part: P, key: "injected" | "item"): P {
  const { [VERBATIM_EXTENSION_NAMESPACE]: own, ...others } = part.extensions ?? {};
  const { [key]: _gone, ...record } = (own ?? {}) as PartExtension;
  const kept =
    Object.keys(record).length === 0
      ? others
      : { ...others, [VERBATIM_EXTENSION_NAMESPACE]: record };

  return { ...part, extensions: Object.keys(kept).length === 0 ? undefined : kept } as P;
}

// The parts of a plan whose index is not the kept item the plan writes them into at the position it gives them.
function misplacedIn(items: readonly ItemSlot<Action, MessagePart>[], kept: number): JudgedPart[] {
  return items.flatMap((slot, position) => {
    if (slot.kind !== "reasoning" && slot.kind !== "message") return [];

    const parts: JudgedPart[] = slot.kind === "reasoning" ? [slot.part] : [];
    if (slot.kind === "message") parts.push(...slot.parts.map(({ part }) => part));

    // The index names the kept item the plan writes the part into, at the position the plan gives it; under an
    // item rendered anew it names no kept item, and stands where it is the position.
    return parts.filter((part) => {
      const index = extensionOf<PartExtension>(part)?.item;
      if (index === undefined) return false;

      const other = slot.kept === undefined ? index < kept : index !== slot.kept;

      return index !== position || other;
    });
  });
}

// The kept items a plan's slots express, a carried output among the outputs included.
function expressedIn(slots: StepSlots<Action, MessagePart>): Set<number> {
  return new Set(
    [...slots.items, ...slots.carried].flatMap((slot) =>
      slot.kind !== "output" && slot.kept !== undefined ? [slot.kept] : [],
    ),
  );
}

/**
 * What the assignments of a step's parts and calls name: the parts whose index goes, the calls whose record goes
 * with the shift, and the kept items no slot expresses.
 */
export interface Assignments {
  readonly misplaced: readonly ContentPart[];
  readonly shifted: readonly number[];
  readonly unexpressed: readonly number[];
}

/** What one reading of the plan takes: the parts whose index goes and the calls whose record goes. */
interface Going {
  readonly fresh: Set<JudgedPart>;
  readonly freshCalls: Set<number>;
}

// What goes on one reading of the plan (the smallest set): the first misplaced index alone, and, behind a kept
// item left unexpressed before an expressed one, every index and call record naming an item past it (the shift).
function goingNext(
  slots: StepSlots<Action, MessagePart>,
  kept: number,
  current: readonly JudgedPart[],
  calls: readonly Action[],
  expressed: ReadonlySet<number>,
): Going {
  const fresh = new Set(misplacedIn(slots.items, kept).slice(0, 1));
  const freshCalls = new Set<number>();
  const blocking = Array.from({ length: kept }, (_item, k) => k).find(
    (k) => !expressed.has(k) && [...expressed].some((index) => index > k),
  );
  if (blocking === undefined) return { fresh, freshCalls };

  for (const part of current) {
    const index = extensionOf<PartExtension>(part)?.item;
    if (index !== undefined && index > blocking) fresh.add(part);
  }
  for (const [j, call] of calls.entries()) {
    const index = extensionOf<ActionExtension>(call)?.item;
    if (index !== undefined && index > blocking) freshCalls.add(j);
  }

  return { fresh, freshCalls };
}

// The judged parts with each marker carrying its call as it stands now: the shift strips a call's record, and a
// marker read by the plan follows it. Every judged marker's call stands (walk/steps.ts, stepAssignments), so a
// marker keeps its own action only where no call names its id, which none does.
function withCalls(parts: readonly JudgedPart[], calls: readonly Action[]): JudgedPart[] {
  const byId = new Map(calls.map((call) => [call.action_id, call]));

  return parts.map((part) =>
    part.type === "action" ? { ...part, action: byId.get(part.action_id) ?? part.action } : part,
  );
}

// The assignments of a step's kept parts (`parts`, the survivors less those that go by text, each as the drop of
// its mark leaves it) and standing calls (`standing`, by their index among the actions), read again after each
// index that goes, since the part then joins another run or renders anew, until they settle: a part's index must
// be its item's position in the plan; a kept item no part names goes, and every index naming a kept item after
// it would name another once the list shifts, so those go first (ITEM_SHIFT), a call's record with them.
export function assignmentsOf(
  step: Step,
  parts: readonly JudgedPart[],
  standing: readonly number[],
): Assignments {
  const items = keptItemsOf(step);
  const actions = step.actions ?? [];
  const origin = new Map<JudgedPart, JudgedPart>(parts.map((part) => [part, part]));
  const misplaced = new Set<ContentPart>();
  const shifted = new Set<number>();
  let current = [...parts];
  let calls = standing.map((j) => actions[j] as Action);
  for (;;) {
    const slots = planSlots({ ...step, content: withCalls(current, calls), actions: calls });
    const expressed = expressedIn(slots);
    const { fresh, freshCalls } = goingNext(slots, items.length, current, calls, expressed);
    if (fresh.size === 0 && freshCalls.size === 0) {
      return {
        misplaced: [...misplaced],
        shifted: [...shifted],
        unexpressed: items.flatMap((_item, k) => (expressed.has(k) ? [] : [k])),
      };
    }
    for (const part of fresh) misplaced.add(origin.get(part) ?? part);
    for (const j of freshCalls) shifted.add(standing[j] as number);
    current = current.map((part) => {
      if (!fresh.has(part)) return part;

      const next = withoutRecordKey(part, "item");
      origin.set(next, origin.get(part) ?? part);

      return next;
    });
    calls = calls.map((call, j) => (freshCalls.has(j) ? unrecorded(call) : call));
  }
}

/**
 * A part as the block admission (blockEligible) sees it in the document: textCandidate, its text kept only where
 * the plan writes it as an input_text element (`inputs`, the step's inputTexts), since the reader derives a mark
 * from such an element alone.
 */
export function blockCandidate(
  step: Step,
  part: ContentPart,
  inputs: ReadonlySet<ContentPart>,
): BlockCandidate {
  const candidate = textCandidate(step, part);

  return inputs.has(part) ? candidate : { ...candidate, text: undefined };
}
