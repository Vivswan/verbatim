// The check's remainder with each leaf that is a list of another length on the live side resolved to its items, as
// `request --check` prints it. The measurement reads structuralDiff's own leaves, where a list of another length
// is one leaf (its framing and variation rules stand on that), and never this. The items pair as pair.ts's common
// subsequence aligns the two lists under deep equality; in each gap the items the derived side holds alone and the
// ones the live side put there pair by position and each pair is walked for its own leaves, and an item one side
// alone holds is one leaf at its index on that side. A leaf's keys are the components of the path it prints: the
// derived side's where that side holds the leaf, the live side's where only the live side does; the derived
// coordinates that place a leaf in the derived request ride beside them for the site lookup.

import { isDeepStrictEqual } from "node:util";
import { union, zip } from "es-toolkit";
import { type DiffEntry, pathOf, structuralDiff } from "./diff.ts";
import { type Spare, subsequence } from "./pair.ts";

type Keys = readonly (string | number)[];

/** A leaf of the remainder: the diff's entry, with where each side holds it. */
export interface Leaf extends DiffEntry {
  /** The lookup path in derived coordinates: the leaf's own, a live-only key's under the derived object that holds it, none for an item only the live list holds. */
  readonly site: Keys | undefined;

  /** The live side's components where it holds the leaf (the shifted index under a pair included), the leaf's own for a key or an item the derived side alone holds. */
  readonly liveKeys: Keys;
}

/** The two sides' paths to one place: the derived side's and the live side's. */
interface Paths {
  readonly beforeKeys: Keys;
  readonly afterKeys: Keys;
}

/** Two lists' spare items of one gap as they pair: both, at each one's index on its side; or the one side that holds the item. */
type Pairing =
  | { readonly kind: "paired"; readonly derived: Spare<unknown>; readonly live: Spare<unknown> }
  | { readonly kind: "derived"; readonly spare: Spare<unknown> }
  | { readonly kind: "live"; readonly spare: Spare<unknown> };

function leafOf(
  keys: Keys,
  liveKeys: Keys,
  site: Keys | undefined,
  before: unknown,
  after: unknown,
): Leaf {
  return { keys, path: pathOf(keys), before, after, site, liveKeys };
}

// The spares of one gap by position: a pair where both sides hold an item there, else the side that does.
function pairedByPosition(
  derived: readonly Spare<unknown>[],
  live: readonly Spare<unknown>[],
): Pairing[] {
  return zip(derived, live).map(([mine, theirs]) => {
    if (mine !== undefined && theirs !== undefined)
      return { kind: "paired", derived: mine, live: theirs };
    if (mine !== undefined) return { kind: "derived", spare: mine };
    if (theirs !== undefined) return { kind: "live", spare: theirs };

    throw new Error("zip gave a pair with neither side");
  });
}

// Every gap's spares paired by position, gap after gap; the subsequence's own pairs are equal and have no leaf.
function pairItems(before: readonly unknown[], after: readonly unknown[]): Pairing[] {
  const { spareReference, spareLive } = subsequence(before, after, isDeepStrictEqual);
  const derivedByGap = Map.groupBy(spareReference, (spare) => spare.gap);
  const liveByGap = Map.groupBy(spareLive, (spare) => spare.gap);
  const gaps = union([...derivedByGap.keys()], [...liveByGap.keys()]).sort((a, b) => a - b);

  return gaps.flatMap((gap) =>
    pairedByPosition(derivedByGap.get(gap) ?? [], liveByGap.get(gap) ?? []),
  );
}

// A leaf under a pair as the diff gave it, at both sides' paths to it: the derived side's components where that
// side holds the leaf, the live side's where only the live side does, with the derived coordinates kept for the site.
function placed(leaf: DiffEntry, at: Paths): Leaf {
  if (leaf.before === undefined) {
    return leafOf(at.afterKeys, at.afterKeys, at.beforeKeys, undefined, leaf.after);
  }
  const liveKeys = leaf.after === undefined ? at.beforeKeys : at.afterKeys;

  return leafOf(at.beforeKeys, liveKeys, at.beforeKeys, leaf.before, leaf.after);
}

// One leaf's leaves: itself, unless both sides are lists (of two lengths, since the diff walks lists of one), which
// resolve to their items' leaves under the two sides' paths to the list.
function leavesOf(leaf: Leaf, under: Paths): Leaf[] {
  if (!Array.isArray(leaf.before) || !Array.isArray(leaf.after)) return [leaf];

  return pairItems(leaf.before, leaf.after).flatMap((pairing) => {
    if (pairing.kind === "derived") {
      const keys = [...under.beforeKeys, pairing.spare.at];

      return [leafOf(keys, keys, keys, pairing.spare.item, undefined)];
    }
    if (pairing.kind === "live") {
      const keys = [...under.afterKeys, pairing.spare.at];

      return [leafOf(keys, keys, undefined, undefined, pairing.spare.item)];
    }

    const beforeKeys = [...under.beforeKeys, pairing.derived.at];
    const afterKeys = [...under.afterKeys, pairing.live.at];

    return structuralDiff(pairing.derived.item, pairing.live.item).flatMap((inner) => {
      const at: Paths = {
        beforeKeys: [...beforeKeys, ...inner.keys],
        afterKeys: [...afterKeys, ...inner.keys],
      };

      return leavesOf(placed(inner, at), at);
    });
  });
}

/**
 * `entries` with each leaf that is a list on both sides resolved to its items' leaves, the rest as they are, each
 * with the derived coordinates its site is read at.
 */
export function listLeaves(entries: readonly DiffEntry[]): Leaf[] {
  return entries.flatMap((entry) =>
    leavesOf(
      { ...entry, site: entry.keys, liveKeys: entry.keys },
      { beforeKeys: entry.keys, afterKeys: entry.keys },
    ),
  );
}
