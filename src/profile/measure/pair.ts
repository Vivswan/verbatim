// Pairing a live request's items with the derived reference's by sequence, so an item only the live request holds
// pairs with nothing and shifts nothing beside it: the diff package's longest common subsequence under a sameness,
// then the items left on each side matched by identity across the gaps and by affinity within one, the rest
// standing against each other within their gap, the strongest claim first.

import { diffArrays } from "diff";
import { union } from "es-toolkit";

/**
 * A live item in the live order: paired with the reference item it is the same as, shares an identity with, or has
 * the most affinity with; disagreeing, a reference item left over in its gap standing against it; or extra, the
 * reference holding nothing for it.
 */
export type Pair<T> =
  | { readonly kind: "paired"; readonly live: T; readonly reference: T }
  | { readonly kind: "disagreeing"; readonly live: T }
  | { readonly kind: "extra"; readonly live: T };

/** A rank, read left to right, a higher number first; a missing place counts as 0. */
export type Score = readonly number[];

/**
 * How two items relate for pairing: `same` anchors them; `identity` ranks the spare pairs that are one item wherever
 * each sits, undefined for none, and absent where nothing is; `affinity` ranks the spare pairs of one gap that may
 * pair, undefined for none; `stands` ranks how strongly a spare live item claims a spare reference item of its gap
 * to stand against, undefined for no claim, and absent where nothing stands.
 */
export interface Pairing<T> {
  readonly same: (reference: T, live: T) => boolean;
  readonly identity?: (live: T, reference: T) => Score | undefined;
  readonly affinity: (live: T, reference: T) => Score | undefined;
  readonly stands?: (live: T, reference: T) => Score | undefined;
}

/** An item the common subsequence left out, at its place in its own order and in the gap it falls in. */
export interface Spare<T> {
  readonly at: number;
  readonly gap: number;
  readonly item: T;
}

/** A spare live item against a spare reference item, by their indices in the spare lists, with the score between them. */
interface Candidate {
  readonly live: number;
  readonly reference: number;
  readonly score: Score;
}

/** The common subsequence's pairs in the live order, every live item outside it extra for now, and the spares of each side. */
export interface Subsequence<T> {
  readonly pairs: Pair<T>[];
  readonly spareReference: readonly Spare<T>[];
  readonly spareLive: readonly Spare<T>[];
}

/** The spares of one gap the subsequence leaves, both sides in list order; a side with none there is empty. */
export interface SpareGap<T> {
  readonly reference: readonly Spare<T>[];
  readonly live: readonly Spare<T>[];
}

/** The gaps with a spare on either side, in gap order, each with both sides' spares. */
export function spareGaps<T>(found: Subsequence<T>): SpareGap<T>[] {
  const reference = Map.groupBy(found.spareReference, (spare) => spare.gap);
  const live = Map.groupBy(found.spareLive, (spare) => spare.gap);
  const gaps = union([...reference.keys()], [...live.keys()]).sort((a, b) => a - b);

  return gaps.map((gap) => ({ reference: reference.get(gap) ?? [], live: live.get(gap) ?? [] }));
}

/** The spare items already in a pair, by their indices in the spare lists. */
interface Taken {
  readonly live: Set<number>;
  readonly reference: Set<number>;
}

function itemAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (item === undefined) throw new Error(`the sequence diff named no item at ${index}`);

  return item;
}

// The candidates in the order they are taken: the highest score first, place by place, then the earliest live
// item, then the earliest reference item.
// A missing place counts as 0, so [3] ties [3, 0], where effect's Order.Array puts the shorter first; one pass
// mixes lengths (compare.ts's standing: [HELD_CALL] beside [1 + rank, ratio]).
function byScore(a: Candidate, b: Candidate): number {
  const places = Math.max(a.score.length, b.score.length);
  for (let at = 0; at < places; at++) {
    const difference = (b.score[at] ?? 0) - (a.score[at] ?? 0);
    if (difference !== 0) return difference;
  }

  return a.live - b.live || a.reference - b.reference;
}

/**
 * The longest common subsequence under `same`, paired by position; what each side holds outside it is spare, in
 * the gap it falls in: before the first anchor, between two, or after the last. The check's remainder reads the
 * spares of each gap by position (lists.ts); the scored assignment below is this module's own.
 */
export function subsequence<T>(
  reference: readonly T[],
  live: readonly T[],
  same: (reference: T, live: T) => boolean,
): Subsequence<T> {
  const pairs: Pair<T>[] = [];
  const spareReference: Spare<T>[] = [];
  const spareLive: Spare<T>[] = [];
  let from = 0;
  let gap = 0;
  for (const change of diffArrays([...reference], [...live], { comparator: same })) {
    if (change.removed) {
      for (let offset = 0; offset < change.count; offset++) {
        spareReference.push({ at: from + offset, gap, item: itemAt(reference, from + offset) });
      }
      from += change.count;
      continue;
    }
    for (const [offset, item] of change.value.entries()) {
      if (change.added) {
        spareLive.push({ at: pairs.length, gap, item });
        pairs.push({ kind: "extra", live: item });
      } else {
        pairs.push({ kind: "paired", live: item, reference: itemAt(reference, from + offset) });
      }
    }
    if (!change.added) {
      from += change.count;
      gap += 1;
    }
  }

  return { pairs, spareReference, spareLive };
}

// Spare pairs by score, the highest taken first, each item in one pair at most; `taken` grows with what this pass
// pairs, so a later pass passes those over.
// The strongest claim wins even where two weaker claims would pair more items; munkres (compare.ts) pairs the most
// items at the lowest total cost over a scalar matrix, and a rank vector is no scalar.
//   live1/ref1 [3], live1/ref2 [2], live2/ref1 [2]  -> live1 takes ref1, live2 stays spare
function assign<T>(
  found: Subsequence<T>,
  taken: Taken,
  score: (live: Spare<T>, reference: Spare<T>) => Score | undefined,
  pair: (live: T, reference: T) => Pair<T>,
): void {
  const candidates = found.spareLive
    .flatMap((spare, live) =>
      found.spareReference.flatMap((named, reference) => {
        if (taken.live.has(live) || taken.reference.has(reference)) return [];
        const value = score(spare, named);

        return value === undefined ? [] : [{ live, reference, score: value }];
      }),
    )
    .sort(byScore);
  for (const candidate of candidates) {
    if (taken.live.has(candidate.live) || taken.reference.has(candidate.reference)) continue;

    const spare = itemAt(found.spareLive, candidate.live);
    found.pairs[spare.at] = pair(
      spare.item,
      itemAt(found.spareReference, candidate.reference).item,
    );
    taken.live.add(candidate.live);
    taken.reference.add(candidate.reference);
  }
}

// A score that holds within one gap only.
function withinGap<T>(
  score: (live: T, reference: T) => Score | undefined,
): (live: Spare<T>, reference: Spare<T>) => Score | undefined {
  return (spare, named) => (spare.gap === named.gap ? score(spare.item, named.item) : undefined);
}

/**
 * Each live item's pair, in the live order. The longest common subsequence under `same` pairs by position. Of the
 * items left on each side, a live one pairs with the reference one it shares an `identity` with wherever each
 * sits, then with the one of its gap it has the most `affinity` with, the highest score taken first and the
 * earliest on a tie, none where the score is undefined. In each gap, a live item still left is disagreeing where a
 * reference item still left in that gap `stands` against it, the same way; a live item nothing stands against is
 * extra.
 */
export function pairBySequence<T>(
  reference: readonly T[],
  live: readonly T[],
  pairing: Pairing<T>,
): Pair<T>[] {
  const found = subsequence(reference, live, pairing.same);
  const taken: Taken = { live: new Set(), reference: new Set() };
  const paired = (item: T, named: T): Pair<T> => ({ kind: "paired", live: item, reference: named });
  const identity = pairing.identity;
  if (identity !== undefined) {
    assign(found, taken, (spare, named) => identity(spare.item, named.item), paired);
  }
  assign(found, taken, withinGap(pairing.affinity), paired);
  const stands = pairing.stands;
  if (stands !== undefined) {
    assign(found, taken, withinGap(stands), (item) => ({ kind: "disagreeing", live: item }));
  }

  return found.pairs;
}
