// What the two runs disagreed in: the prompt's spans the grammar names (one it cannot name fails the build), the
// first turn's framing leaf by leaf, and every string or number leaf of each paired live request once the runs'
// placements are masked, folded into the leaf lists the profile keeps and the unstable rows.

import { difference, partition, uniq } from "es-toolkit";
import type { Harness as Plugin } from "../../harnesses/contract/harness/harness.ts";
import type { NamedSpan } from "../../request/records.ts";
import { withinReordered } from "../measure/compare.ts";
import { type DiffEntry, pathOf, structuralDiff } from "../measure/diff.ts";
import { rendererOf, type SlotRenderer, slotMatches } from "../measure/slots.ts";
import {
  type LiftedMessage,
  leafPattern,
  leafText,
  type PlacementPiece,
  placedVariations,
  type SpanPair,
  sessionPlacements,
  variations,
} from "../measure/unstable.ts";
import type { FirstTurnReading } from "../measure/wrapping.ts";
import type { CapturedTurn, ProbeCapture } from "../probe/runner/run.ts";
import {
  FIRST_TURN_KEYS,
  type Gap,
  type LiveRequest,
  type TurnValues,
  type UnstableRow,
  type Variation,
  type VariedText,
} from "../store/records.ts";
import {
  type AnsweredTurn,
  answered,
  type BuildInput,
  liveOf,
  printedOf,
  type Run,
} from "./capture.ts";

// How much of a span's text its row keeps as the excerpt.
const EXCERPT_CHARS = 40;

// The gap kind of a first-turn framing's variation no rule names, beside the wire keys the comparison names.
const WRAPPING_KIND = "wrapping";

const NO_FRAMING_VARIATION: FramingVariation = { rows: [], unverified: [] };

/** One run's live request, with what reads as placement in it, not variation: the slot values it printed and its session id. */
export interface RunRequest {
  readonly live: LiveRequest;
  readonly values: TurnValues;
  readonly sessionId: string;
}

/**
 * A string leaf of the wire the two runs disagreed on: its printed path, the first run's text, and whether a list
 * holding it reads as the same elements in another order up to the runs' placements, which the check's own
 * measurement leaves out and the grammar's keeps.
 */
interface VariedPlace {
  readonly path: string;
  readonly text: string;
  readonly reordered: boolean;
}

/** A varied leaf the plug-in named a token in, `owned` where it named one at every place the runs disagreed. */
interface NamedLeaf extends VariedPlace {
  readonly named: readonly [NamedSpan, ...NamedSpan[]];
  readonly owned: boolean;
}

/** A varied leaf no rule of the plug-in's names anything in. */
interface UnnamedLeaf extends VariedPlace {
  readonly named: readonly [];
  readonly owned: false;
}

/** A varied leaf with the tokens the plug-in named in it; one it owns throughout has a token at every place. */
export type VariedLeaf = NamedLeaf | UnnamedLeaf;

/**
 * The leaf patterns a build keeps: `unstable`, the grammar-named leaves the profile persists for `request --check`;
 * `owned`, those among them the grammar owned throughout, which `profile check` holds to it; `varied`, every
 * disagreement but a reorder, which the check sets aside less the owned leaves, judged at their fixed text. A leaf
 * the plug-in's rules declare is listed only where the runs disagreed there, as any leaf is: every comparison reads
 * the declaration from the plug-in.
 */
export interface LeafLists {
  readonly unstable: readonly string[];
  readonly owned: readonly string[];
  readonly varied: readonly string[];
}

/** The places two strings, one of each run, disagree once each run's placements are masked; `leaf` is the strings' wire path where the caller has it. */
type PairsOf = (mine: string, theirs: string, leaf?: string) => SpanPair[];

/** What the plug-in makes of the places two texts disagree: the tokens its grammar owns, and the places it does not. */
interface NamedPlaces {
  readonly named: readonly NamedSpan[];
  readonly unnamed: readonly Variation[];
}

/** What the two runs' first-turn framings disagreed in: the tokens the grammar names as rows, and what it could not name as unverified gaps. */
export interface FramingVariation {
  readonly rows: readonly UnstableRow[];
  readonly unverified: readonly Gap[];
}

/** A captured turn with the capture it belongs to and the label its gaps carry. */
export interface LabelledTurn {
  readonly capture: ProbeCapture;
  readonly turn: CapturedTurn;
  readonly label: string;
}

/** A captured turn of the first run, labelled, with the wire leaves the second run showed vary. */
export interface PairedTurn extends LabelledTurn {
  readonly leaves: readonly VariedLeaf[];
}

/**
 * What the plug-in makes of the places two texts disagree: each place its grammar owns, among the rules declaring
 * the leaf at the wire path `at` where one is given and any does, widened to the token of the first text and named
 * by kind, the same token once, in text order; and the places no rule holds, as given.
 */
export function namePlaces(
  plugin: Pick<Plugin, "unstableSpan">,
  first: string,
  second: string,
  pairs: readonly SpanPair[],
  at?: string,
): NamedPlaces {
  const seen = new Map<string, NamedSpan>();
  const unnamed: Variation[] = [];
  for (const pair of pairs) {
    const variation: Variation = {
      first: { text: first, span: pair.first },
      second: { text: second, span: pair.second },
    };
    const named = plugin.unstableSpan(variation, at);
    if (named === undefined) {
      unnamed.push(variation);
      continue;
    }

    seen.set(`${named.start}:${named.end}:${named.kind}`, named);
  }

  return {
    named: [...seen.values()].sort((a, b) => a.start - b.start || a.end - b.end),
    unnamed,
  };
}

function sliceOf(varied: VariedText): string {
  return JSON.stringify(varied.text.slice(varied.span.start, varied.span.end));
}

/**
 * The tokens the plug-in names where two runs' prompts disagree. The prompt is cloned, so a variation in it no
 * grammar names would be served as the probe's own text: a finding that fails the build, not a profile row.
 *
 * @throws {Error} a variation no rule names, quoting both runs' slices
 */
export function promptSpans(
  plugin: Pick<Plugin, "unstableSpan">,
  first: string,
  second: string,
): readonly NamedSpan[] {
  const places = namePlaces(plugin, first, second, variations(first, second));
  const [unnamed] = places.unnamed;
  if (unnamed !== undefined) {
    throw new Error(
      `the text varied between two runs: ${sliceOf(unnamed.first)} became ${sliceOf(unnamed.second)}, which no rule names`,
    );
  }

  return places.named;
}

function excerpt(text: string): string {
  return text.length <= EXCERPT_CHARS ? text : `${text.slice(0, EXCERPT_CHARS)}...`;
}

// Where a framing's text sits, as its rows and gaps name it: the profile's keys, then the path inside the framing.
function framingWhere(keys: readonly (string | number)[]): string {
  return `${FIRST_TURN_KEYS[0]}: ${pathOf([...FIRST_TURN_KEYS.slice(1), ...keys])}`;
}

// One of the framing's two block lists, of another length in the other run, is one entry whole; the framing's
// gap says it in the framing's words. A list nested in a block (an extras field) keeps its path in the generic gap.
function blockCountGap(entry: DiffEntry): Gap | undefined {
  const [side, ...rest] = entry.keys;
  if (rest.length > 0 || (side !== "blocks_before" && side !== "blocks_after")) return undefined;
  if (!Array.isArray(entry.before) || !Array.isArray(entry.after)) return undefined;

  const place = side === "blocks_before" ? "before" : "after";
  const count = `${entry.before.length} block${entry.before.length === 1 ? "" : "s"}`;

  return {
    kind: WRAPPING_KIND,
    note: `the first turn's framing has ${count} ${place} the user's text in one run and ${entry.after.length} in the other`,
  };
}

/**
 * What the two runs' first-turn framings disagreed in, leaf by leaf: the tokens the plug-in names, as rows in the
 * first run's offsets; a variation no rule names, blocks of another count, or a second run whose framing could
 * not be read, as unverified `wrapping` gaps, never a failure, since the framing is cloned by a derive that reads
 * it and read by none that does not. A first run whose framing could not be read lists its reason itself.
 */
export function framingVariation(
  plugin: Pick<Plugin, "unstableSpan">,
  first: FirstTurnReading,
  second: FirstTurnReading,
): FramingVariation {
  if ("note" in first) return NO_FRAMING_VARIATION;
  if ("note" in second) {
    return {
      rows: [],
      unverified: [{ kind: WRAPPING_KIND, note: `the second run's first turn: ${second.note}` }],
    };
  }

  const rows: UnstableRow[] = [];
  const unverified: Gap[] = [];
  for (const entry of structuralDiff(first.framing, second.framing)) {
    const where = framingWhere(entry.keys);
    if (typeof entry.before !== "string" || typeof entry.after !== "string") {
      unverified.push(
        blockCountGap(entry) ?? {
          kind: WRAPPING_KIND,
          note: `${where} differs between two runs where no text stands, which no rule names`,
        },
      );
      continue;
    }

    const places = namePlaces(
      plugin,
      entry.before,
      entry.after,
      variations(entry.before, entry.after),
    );
    rows.push(...spanRows(entry.before, places.named, where));
    const [unnamed] = places.unnamed;
    if (unnamed !== undefined) {
      unverified.push({
        kind: WRAPPING_KIND,
        note: `${where} varied between two runs: ${sliceOf(unnamed.first)} became ${sliceOf(unnamed.second)}, which no rule names`,
      });
    }
  }

  return { rows, unverified };
}

/** One row per named span, placed by `where`. */
export function spanRows(text: string, named: readonly NamedSpan[], where: string): UnstableRow[] {
  return named.map((span) => ({
    kind: span.kind,
    where,
    span: { start: span.start, end: span.end },
    excerpt: excerpt(text.slice(span.start, span.end)),
  }));
}

/** One row per declared message a turn's comparison lifted off its live request (compare.ts), placed by the turn's label and the message's or the text's path, the piece the row's span. */
export function liftedRows(lifted: readonly LiftedMessage[], label: string): UnstableRow[] {
  return lifted.flatMap((piece) =>
    spanRows(piece.text, [{ ...piece.span, kind: piece.kind }], `${label}: ${piece.path}`),
  );
}

// The placement values a live text spells, in text order and disjoint: the slot values where the harness prints
// them, and the run's session id wherever it stands; an id inside a slot value is the slot's.
function placementPieces(
  text: string,
  run: RunRequest,
  render: SlotRenderer,
  leaf: string | undefined,
): PlacementPiece[] {
  const pieces: PlacementPiece[] = slotMatches(text, run.values, render, leaf).map((match) => ({
    label: match.name,
    start: match.start,
    end: match.end,
  }));
  for (const session of sessionPlacements(text, run.sessionId)) {
    if (pieces.some((piece) => piece.start < session.end && session.start < piece.end)) continue;

    pieces.push(session);
  }

  return pieces.sort((a, b) => a.start - b.start);
}

// The masked comparison of the two runs' strings, prepared once per turn pair.
function placedPairs(first: RunRequest, second: RunRequest, render: SlotRenderer): PairsOf {
  return (mine, theirs, leaf) =>
    placedVariations(
      mine,
      theirs,
      placementPieces(mine, first, render, leaf),
      placementPieces(theirs, second, render, leaf),
    );
}

// Whether two values of the two runs read the same once each run's placements are masked: every leaf the
// structural diff finds apart is a pair of strings with no variation left after the masking. The values are a
// message's blocks, whose wire path the diff does not carry, so a site at a wire leaf is not masked here: such a
// site holds a value the two runs share (the model string), never a per-run placement.
function sameUpToPlacements(mine: unknown, theirs: unknown, pairsOf: PairsOf): boolean {
  return structuralDiff(mine, theirs).every(
    (entry) =>
      typeof entry.before === "string" &&
      typeof entry.after === "string" &&
      pairsOf(entry.before, entry.after).length === 0,
  );
}

/**
 * The string and number leaves of `first`'s live request, head and body, that `second`, the same turn of the other
 * run, did not reproduce once each run's placement values are masked (a number by its decimal spelling: a creation
 * time), in the diff's path order, each with the tokens the plug-in's grammar owns in it, none where no rule holds
 * (a per-home id the derive reads back), and whether a list holding it is the same in another order; a difference
 * of shape is left to the derivation's own comparison.
 */
export function variedLeaves(
  plugin: Pick<Plugin, "unstableSpan" | "slots" | "slotSite">,
  first: RunRequest,
  second: RunRequest,
): VariedLeaf[] {
  const pairsOf = placedPairs(first, second, rendererOf(plugin));
  const same = (mine: unknown, theirs: unknown): boolean =>
    sameUpToPlacements(mine, theirs, pairsOf);
  const varied: VariedLeaf[] = [];
  // The leaves the two live requests differ in, as the diff walks them (a list of another length is one leaf of neither,
  // a string against a number a difference of shape): the string and number pairs, each as its text.
  for (const { keys, before, after } of structuralDiff(first.live, second.live)) {
    const mine = typeof before === typeof after ? leafText(before) : undefined;
    const theirs = leafText(after);
    if (mine === undefined || theirs === undefined) continue;

    const pairs = pairsOf(mine, theirs, pathOf(keys));
    if (pairs.length === 0) continue;

    const { named, unnamed } = namePlaces(plugin, mine, theirs, pairs, pathOf(keys));
    const place: VariedPlace = {
      path: pathOf(keys),
      text: mine,
      reordered: withinReordered(keys, first.live, second.live, same),
    };
    const [token, ...tokens] = named;
    varied.push(
      token === undefined
        ? { ...place, named: [], owned: false }
        : { ...place, named: [token, ...tokens], owned: unnamed.length === 0 },
    );
  }

  return varied;
}

// One row per named span of a turn's varying leaves, placed by path.
function leafRows(leaves: readonly VariedLeaf[], label: string): UnstableRow[] {
  return leaves.flatMap((leaf) => spanRows(leaf.text, leaf.named, `${label}: ${leaf.path}`));
}

// The leaves' paths with their indices opened, so a turn of another length is covered.
function leafPatterns(leaves: readonly VariedLeaf[]): string[] {
  return uniq(leaves.map((leaf) => leafPattern(leaf.path))).sort();
}

/**
 * The three leaf lists of a build. The profile persists two: `unstable_leaves`, the leaves with a grammar-named
 * token, a reorder among them, as the grammar measured them for `request --check`; and `owned_leaves`, those the
 * grammar owned throughout, which `profile check` holds to the grammar, judging the fixed text around the token.
 * A pattern one leaf varied past the grammar under is not owned, whatever its other leaves: the check would hold a
 * leaf under it to a grammar the build saw fail there. `varied` is every disagreement but a reorder, which the
 * check reads from the rebuild and sets aside whole less the rebuild's owned leaves; a leaf either build measured
 * as varying past its grammar is set aside whatever the other build owned there.
 */
export function leafLists(leaves: readonly VariedLeaf[]): LeafLists {
  const [owned, unowned] = partition(leaves, (leaf) => leaf.owned);

  return {
    unstable: leafPatterns(leaves.filter((leaf) => leaf.named.length > 0)),
    owned: difference(leafPatterns(owned), leafPatterns(unowned)),
    varied: leafPatterns(leaves.filter((leaf) => !leaf.reordered)),
  };
}

// One turn's live request as the build reads it (liveOf: the notice of its own crossing lifted, so a run across
// midnight compares with one inside a day leaf by leaf), with the slot values it printed (the reading and the
// store's pinned values, as the body is marked) and the session the run continued; the values under the requested
// string, as `request` fills (the wire's model may be the harness's rewriting of it).
function runRequest(turn: AnsweredTurn, capture: ProbeCapture, input: BuildInput): RunRequest {
  const values = printedOf(turn, capture.suite);

  return { live: liveOf(turn, input, values), values, sessionId: capture.files.sessionId };
}

// The same turn of the same suite in the other run, when it drew a call.
function otherRequest(
  other: Run,
  suite: string,
  index: number,
  input: BuildInput,
): RunRequest | undefined {
  const capture = other.captures.find((candidate) => candidate.suite === suite);
  const turn = capture?.turns[index];
  if (capture === undefined || turn === undefined || !answered(turn)) return undefined;

  return runRequest(turn, capture, input);
}

/** Every captured turn of the first run paired with the second run's same turn. */
export function pairedTurns(input: BuildInput, first: Run, second: Run): PairedTurn[] {
  return first.captures.flatMap((capture) =>
    capture.turns.map((turn, index) => {
      const other = otherRequest(second, capture.suite, index, input);
      const leaves =
        !answered(turn) || other === undefined
          ? []
          : variedLeaves(input.plugin, runRequest(turn, capture, input), other);

      return {
        capture,
        turn,
        label: `${capture.suite} ${turn.turn.type} turn ${index + 1}`,
        leaves,
      };
    }),
  );
}

/** One unstable row per named span of each paired turn's varied leaves, placed by the turn's label and the leaf's path. */
export function leafVariation(paired: readonly PairedTurn[]): UnstableRow[] {
  return paired.flatMap(({ label, leaves }) => leafRows(leaves, label));
}
