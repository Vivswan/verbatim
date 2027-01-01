// Builds the profile of one harness version under one model string: the plug-in's probe suites run twice, each in a
// sandbox of its own and as many at once as the fence's pool admits (the cap, unless a build sized it), asking for that model; the prompt,
// tools, wrapping, side calls, and each live request with the head it was sent under are read off the first run,
// the exemplars off its session files through the plug-in, and the unstable spans off the two runs' disagreement
// (a header's value among them, named like a body's), the first turn's framing diffed as the prompt is;
// derived_exact is decided by deriving every
// captured turn, and every trajectory of the writer's suite written through the plug-in, and comparing with the
// live capture after the slot rules fill the marks; a message text the two runs disagreed on (a wall clock stamped
// into the turn) is unstable where it sits, as a prompt span is, each span widened to the token the plug-in's
// grammar owns. A suite member the writer refuses by path is written less those paths, which settle in the profile
// once per member, so derived_exact is judged on what was written. Every wire leaf the two runs disagreed in, named
// by the grammar or not, comes back beside the profile for `profile check` to set aside, a message's blocks in
// another order (two tool results of one turn landing as they finish) left out as the check's own reading; the
// profile keeps the leaves the grammar owned throughout, which the check holds to it instead.

import { createHash, randomUUID } from "node:crypto";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { mapcat } from "@thi.ng/transducers-async";
import { Effect, identity, Result, Semaphore } from "effect";
import {
  clamp,
  compact,
  difference,
  isEqual,
  memoize,
  partition,
  uniq,
  uniqBy,
  uniqWith,
} from "es-toolkit";
import pMemoize from "p-memoize";
import { authored, rootTrajectory, UnwritableDocumentError } from "../../atif/document/model.ts";
import type { AtifTrajectory } from "../../atif/document/records.ts";
import {
  type DroppedWrite,
  type ListingInput,
  type Harness as Plugin,
  reduceSession,
  type SlotProse,
  writeLessRefused,
} from "../../harnesses/contract/harness/harness.ts";
import { callerUser } from "../../harnesses/contract/harness/launch.ts";
import { rulesDigest } from "../../harnesses/contract/harness/rules.ts";
import type {
  Binary,
  Placement,
  SessionDocument,
  Turn,
} from "../../harnesses/contract/records/records.ts";
import { documentKeys } from "../../harnesses/contract/walk/paths.ts";
import type { Answered } from "../../recorder/records.ts";
import { DIALECTS } from "../../request/dialects.ts";
import { type History, type NamedSpan, type Request, systemText } from "../../request/records.ts";
import { pullImage } from "../../sandbox/fence/backends/container.ts";
import { pickFence } from "../../sandbox/fence/select/pick.ts";
import type { FenceChoice, PickedFence } from "../../sandbox/fence/select/records.ts";
import { harnessEnvironment, recorderEndpoint } from "../../sandbox/process/environment.ts";
import { sandboxPlacement } from "../../sandbox/process/home.ts";
import { openPickedSandbox, type Sandbox } from "../../sandbox/process/run.ts";
import { messageOf } from "../../shared/error.ts";
import { integerOf, isJsonObject, type JsonObject, type JsonValue } from "../../shared/json.ts";
import { alignRequest, type Checked, checkedRequest, withinReordered } from "../measure/compare.ts";
import { type DiffEntry, pathOf, structuralDiff } from "../measure/diff.ts";
import {
  fillProfile,
  fillPrompt,
  findSlots,
  type MarkingValues,
  type MeasuredFields,
  markLive,
  markMeasured,
  markStrings,
  processZone,
  profileSlots,
  rendererOf,
  rulesOf,
  type SlotDeclaration,
  type SlotRenderer,
  type SlotRules,
  type SlotValues,
  slotIdentity,
  slotMatches,
  slotsMarkedIn,
  undeclaredSiteGap,
  undeclaredSites,
  unmarkedPrintedSlots,
  unvaluedPrintedSlots,
  type Varying,
} from "../measure/slots.ts";
import {
  leafPattern,
  leafText,
  mergedSpans,
  type PlacementPiece,
  placedVariations,
  type SpanPair,
  sessionPlacements,
  variations,
} from "../measure/unstable.ts";
import {
  type FirstTurnReading,
  firstTurnOf,
  type WrappingReading,
  wrappingOf,
} from "../measure/wrapping.ts";
import type { ProbeSuite } from "../probe/runner/records.ts";
import type { CapturedTurn, ProbeCapture } from "../probe/runner/run.ts";
import {
  capturedTurn,
  compactsRemotely,
  liveTurns,
  runContinuousProbe,
  runProbe,
  runTurn,
  sessionSnapshot,
} from "../probe/runner/run.ts";
import type { SuiteTrajectory } from "../probe/suite/records.ts";
import { SUITE_TRAJECTORIES } from "../probe/suite/trajectories.ts";
import { underModel } from "../probe/suite/util.ts";
import {
  CATALOG_EXEMPLAR,
  type CacheRoot,
  type ChangedDigests,
  DIGEST_KINDS,
  type Exemplars,
  type Fence,
  FIRST_TURN_KEYS,
  type FirstTurnFraming,
  type Gap,
  type Gaps,
  type LabelRule,
  type LiveRequest,
  type LiveRequests,
  labelNotice,
  type MemberName,
  type ModelLabel,
  memberNameOf,
  modelUnder,
  type OpenGap,
  type Profile,
  type ProfileFields,
  type ProfileKey,
  type Prompt,
  profileOf,
  type SideCall,
  type UndeclaredSiteGap,
  type UnstableRow,
  type UnverifiedGap,
  type Variation,
  type VariedText,
} from "../store/records.ts";
import { storedProfile, UnreadableProfileError } from "../store/store.ts";

// The placement a suite's files are read at for the digest: any fixed one, so a changed file changes the digest,
// with no tree on disk (the empty path exists nowhere), so a file whose path follows the tree's own repository
// reads none and the digest is the definitions' alone on every host.
const DIGEST_PLACEMENT: Placement = {
  home: "/home",
  userHome: "/user-home",
  workspace: "/workspace",
  tree: "",
};

// The one key every image pull shares, whatever notice the caller gave.
const IMAGE_PULL_KEY = "image";

// The brand a checked concurrency carries, so the build takes no number the rule has not seen. The module's own,
// not effect's: the type ships in the package's declarations, which carry no type of a package the bundle inlines.
declare const CONCURRENCY_BRAND: unique symbol;

// One pull per process, shared while it runs, its result kept, a failure forgotten so the next build tries again.
const pullImageOnce = pMemoize(pullImage, { cacheKey: () => IMAGE_PULL_KEY });

// Design constants for how many sandboxes this process drives at once under one fence: one per fence-weighted
// host thread, since a turn runs the harness and the recorder beside this process, and a container turn its
// runtime's client and shim too; at most MOST_SANDBOXES by default, a build's own concurrency taken as asked.
const THREADS_PER_SANDBOX: Readonly<Record<Fence, number>> = {
  none: 1,
  bwrap: 1,
  unshare: 1,
  container: 2,
};
/** The ceiling of a pool sized by default: one permit per fence-weighted thread, never more than this; a build's own concurrency is taken as asked. */
export const MOST_SANDBOXES = 8;

/** The variable naming the host threads this process may run sandboxes on, a whole number of 1 or more; unset, the host's own. The test launcher hands a run its share of the host under it, and a child the run spawns inherits it. */
export const THREADS_VARIABLE = "VERBATIM_THREADS";

// How much of a span's text its row keeps as the excerpt.
const EXCERPT_CHARS = 40;

// The gap kinds the build names itself, beside the wire keys the comparison names.
export const COMPACTION_KIND = "compaction";
const SESSION_KIND = "session";
const WRITER_KIND = "writer";
const DERIVE_KIND = "derive";
const ATIF_FIELDS_KIND = "atif-fields";
const WRAPPING_KIND = "wrapping";

// The compaction gap's note where the suite's shape gives no other.
const NO_COMPACT_STEP = "the suite has no compact step";

const NO_FRAMING_VARIATION: FramingVariation = { rows: [], unverified: [] };

// The grammar's word for the trajectory records, the first key of every record path `documentKeys` spells.
const TRAJECTORIES_KEY = "trajectories";

// A command run of the binary (a listing, a catalog read) asks for no reply, so the launcher's variables point it
// at a loopback port nothing listens on.
const LISTING_ENDPOINT = "http://127.0.0.1:9";

/**
 * What a build runs with; `model` is the string asked for, which every probe and writer turn asks the harness for
 * and the profile is keyed by, or, where the plug-in's listing shows it as a label of an id, that id (`modelUnder`
 * under `rule`: `run` refuses a label under several ids, `record` builds the first's); `provider` is the plug-in's
 * provider identity every run goes under, the launcher's own when absent, the key's other half.
 */
export interface BuildInput {
  readonly plugin: Plugin;
  readonly binary: Binary;
  readonly model: string;
  readonly provider?: string;
  readonly fence: FenceChoice;
  readonly notice: (line: string) => void;
  readonly rule: LabelRule;

  /** Where the probe's requests and session files are copied; absent keeps nothing. */
  readonly evidence?: string;

  /**
   * How many sandboxes the build runs at once: the fence's pool, one per fence for the process, is made with this
   * many permits at its first use, and a build asking another size of a pool already made is refused; absent, the
   * pool as it is, or the fence's cap at its first use.
   */
  readonly concurrency?: Concurrency;
}

/** What a listing's command run of the sandbox's binary is asked under: the model, the provider identity where the plug-in has one, and the session id the launcher's variables name, minted where the caller names none. */
export interface ListingOptions {
  readonly model: string;
  readonly provider?: string;
  readonly sessionId?: string;
}

/** How many sandboxes a build may run at once, checked once where a number enters through `concurrencyOf`: a whole number of 1 or more. */
export type Concurrency = number & { readonly [CONCURRENCY_BRAND]: true };

/** A concurrency the rule refuses; the CLI maps it to its own usage error beside the flag. */
export class ConcurrencyError extends Error {
  constructor(value: number) {
    super(`concurrency must be a whole number of 1 or more, not ${value}`);
    this.name = "ConcurrencyError";
  }
}

interface Run {
  readonly captures: readonly ProbeCapture[];
  readonly base: ProbeCapture;
}

/** One run's live request, with what reads as placement in it, not variation: its slot values and its session id. */
export interface RunRequest {
  readonly live: LiveRequest;
  readonly values: SlotValues;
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
export interface NamedPlaces {
  readonly named: readonly NamedSpan[];
  readonly unnamed: readonly Variation[];
}

/** What the two runs' first-turn framings disagreed in: the tokens the grammar names as rows, and what it could not name as unverified gaps. */
export interface FramingVariation {
  readonly rows: readonly UnstableRow[];
  readonly unverified: readonly Gap[];
}

/** A build's profile, and the wire leaves (patterns, an index as `*`) its two runs disagreed in, named by the grammar or not, a reorder left out. */
export interface Measured {
  readonly profile: Profile;
  readonly varied: readonly string[];
}

/** A captured turn with the capture it belongs to and the label its gaps carry. */
interface LabelledTurn {
  readonly capture: ProbeCapture;
  readonly turn: CapturedTurn;
  readonly label: string;
}

/** A captured turn of the first run, labelled, with the wire leaves the second run showed vary. */
interface PairedTurn extends LabelledTurn {
  readonly leaves: readonly VariedLeaf[];
}

/** A plug-in member's live request, marked under its own call's values, and the session it continued: an entry of the profile's `members` maps. */
interface MemberRequest {
  readonly name: MemberName;
  readonly live: LiveRequest;
  readonly session: string;
  /** The slot values of the member's call, which its request was marked with. */
  readonly values: SlotValues;
}

/** What one suite member leaves in the profile: its open gaps, the paths dropped from it, settled, and a plug-in's own member's live request. */
interface MemberGaps {
  readonly open: readonly OpenGap[];
  readonly settled: readonly Gap[];
  readonly requests: readonly MemberRequest[];
}

/** Whose member a trajectory is: the writer's suite's, run on its turn and a compaction, or the plug-in's own (`Harness.suite`), run on its turn alone. */
type MemberKind = "writer" | "own";

/** How a member's gaps and settled rows name it, by its kind: the writer's suite's as `writer <name>`, the plug-in's own as `member <name>`. */
export const MEMBER_LABELS: Readonly<Record<MemberKind, string>> = {
  writer: "writer",
  own: "member",
};

/** A captured turn that drew a model call. */
type AnsweredTurn = CapturedTurn & { readonly first: Answered };

/** The first compaction a run drew a call for, with the capture it ran in: a plug-in's base suite need not compact. */
interface CapturedCompaction {
  readonly capture: ProbeCapture;
  readonly turn: AnsweredTurn;
}

/** What the probe stage captured: the two resumed runs and the continuous run's captures. */
interface Captured {
  readonly first: Run;
  readonly second: Run;
  readonly continuous: readonly ProbeCapture[];
}

/** What the launch's listing read in the build's own sandbox: the names the binary shows model ids under, the model the build runs under by them (the asked string, or the id it is a label of), and that model's catalog entry. */
interface Listings {
  readonly labels: readonly ModelLabel[];
  readonly model: string;
  readonly catalog: JsonObject | undefined;
}

function answered(turn: CapturedTurn): turn is AnsweredTurn {
  return turn.first !== undefined;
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

// One row per named span, placed by `where`.
function spanRows(text: string, named: readonly NamedSpan[], where: string): UnstableRow[] {
  return named.map((span) => ({
    kind: span.kind,
    where,
    span: { start: span.start, end: span.end },
    excerpt: excerpt(text.slice(span.start, span.end)),
  }));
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

// The slot values of a live turn, read inside the fence where the harness ran (its environment, its view of the
// files, its call's day), never computed here; a rule that refused there fails the build by its words.
function valuesOf(turn: AnsweredTurn, where: string): SlotValues {
  if ("refusal" in turn.slots) {
    throw new Error(`${where}: a slot rule refused inside the fence: ${turn.slots.refusal}`);
  }

  return turn.slots.values;
}

// A plug-in that declares one dialect under the model while the harness speaks another is refused at the first
// capture that shows it.
function checkDialect(input: BuildInput, capture: ProbeCapture): void {
  const declared = input.plugin.dialect(input.model, input.provider);
  for (const turn of capture.turns) {
    const dialect = turn.first?.dialect;
    if (dialect !== undefined && dialect !== declared) {
      throw new Error(
        `the recorder saw ${dialect} calls from ${input.plugin.name} under ${input.model}, whose plug-in declares ${declared}`,
      );
    }
  }
}

/** The values of `tasks` in their order, as `Promise.all` types them. */
type Settled<T extends readonly unknown[]> = { -readonly [P in keyof T]: Awaited<T[P]> };

/**
 * Every task's value in the tasks' order once every task has settled; a failure is thrown only then, and it is the
 * first in that order, whatever failed first by time. A sandbox leaf still running when its stage threw would have
 * its temp tree removed under it by the build's disposal stack, and the failure would be whichever leaf lost the race.
 *
 * @throws the first rejection in the tasks' order
 */
export async function settledInOrder<T extends readonly Promise<unknown>[] | []>(
  tasks: T,
): Promise<Settled<T>> {
  // `mode: "result"` has every task settle and keeps each outcome in the tasks' order; the default mode would fail
  // at the first failure by time and interrupt the rest.
  const outcomes = await Effect.runPromise(
    Effect.all(
      tasks.map((task) => Effect.tryPromise({ try: () => task, catch: identity })),
      { concurrency: "unbounded", mode: "result" },
    ),
  );

  return Result.getOrThrow(Result.all(outcomes)) as Settled<T>;
}

// The host threads this process may run sandboxes on: THREADS_VARIABLE where it stands, else the host's own.
function threadsOf(env: Readonly<Record<string, string | undefined>>): number {
  const raw = env[THREADS_VARIABLE];
  if (raw === undefined) return availableParallelism();
  const count = integerOf(raw);
  if (count === undefined || count < 1) {
    throw new Error(
      `${THREADS_VARIABLE} must be a whole number of 1 or more, not ${JSON.stringify(raw)}`,
    );
  }

  return count;
}

/**
 * The default permits of a fence's pool, what a build asking none sizes it with at its first use: one per fence-weighted thread of the host threads the process may use (THREADS_VARIABLE in `env`, else the host's own), at least one, at most eight.
 *
 * @throws {Error} a variable value that is no whole number of 1 or more, naming both
 */
export function sandboxCap(
  fence: Fence,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  return clamp(Math.floor(threadsOf(env) / THREADS_PER_SANDBOX[fence]), 1, MOST_SANDBOXES);
}

/** The sandboxes a fence admits at once in this process: the semaphore and the permits it was made with. */
interface SandboxPool {
  readonly slots: Semaphore.Semaphore;
  readonly permits: number;
}

/** What a build's sandboxes run under: the picked fence, and the pool their permits come from. */
interface BuildFence {
  readonly picked: PickedFence;
  readonly pool: SandboxPool;
}

/**
 * A concurrency as given, checked: a whole number of 1 or more.
 *
 * @throws {ConcurrencyError} anything else, naming the value
 */
export function concurrencyOf(value: number): Concurrency {
  if (!Number.isInteger(value) || value < 1) throw new ConcurrencyError(value);

  return value as Concurrency;
}

// The pool of each fence, made with the permits the first build under it in this process asked, or the fence's cap
// read then, and shared by every build after: a pool that stands reads the environment no more.
const sandboxPool = memoize(
  ({
    fence,
    asked,
  }: {
    readonly fence: Fence;
    readonly asked: Concurrency | undefined;
  }): SandboxPool => {
    const permits = asked ?? sandboxCap(fence);

    return { slots: Semaphore.makeUnsafe(permits), permits };
  },
  { getCacheKey: ({ fence }) => fence },
);

/** Forget the fence's pool, so the next build under it gives the fence a first use: for a test that sizes one. */
export function resetSandboxPool(fence: Fence): void {
  sandboxPool.cache.delete(fence);
}

// The pool is the fence's for the process, made with the permits the first build under it asked, or the fence's
// cap; a build asking another size of a pool already made is refused, since keeping the pool in silence would
// drift the bound it asked.
function fenceFor(picked: PickedFence, asked: Concurrency | undefined): BuildFence {
  const fence = picked.backend.name;
  const pool = sandboxPool({ fence, asked });
  if (asked !== undefined && pool.permits !== asked) {
    const held = `${pool.permits} permit${pool.permits === 1 ? "" : "s"}`;
    throw new Error(
      `concurrency ${asked} asked, the ${fence} fence's pool holds ${held} in this process`,
    );
  }

  return { picked, pool };
}

// A leaf (one sandbox opened, driven and read) runs under one permit of the pool, and holds no other while it does,
// so no leaf waits on a permit a waiting leaf holds.
function underPermit<T>(pool: SandboxPool, leaf: () => Promise<T>): Promise<T> {
  return Effect.runPromise(
    pool.slots.withPermit(Effect.tryPromise({ try: leaf, catch: identity })),
  );
}

async function captureSuite(
  input: BuildInput,
  picked: PickedFence,
  suite: ProbeSuite,
  run: number,
  sandboxes: AsyncDisposableStack,
): Promise<ProbeCapture> {
  const capture = await runProbe(suite, {
    plugin: input.plugin,
    binary: input.binary,
    model: input.model,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    fence: picked,
    sandboxes,
    ...(input.evidence === undefined ? {} : { evidence: join(input.evidence, `run-${run}`) }),
  });
  checkDialect(input, capture);

  return capture;
}

/**
 * What a command run of the sandbox's binary goes with (a plug-in's listing, a catalog read): the launcher's own
 * variables for a run in `sandbox` under `options`, pointed at a loopback endpoint nothing answers with no window,
 * since such a run asks for no reply; and the binary run inside the fence under variables laid over the sandbox's
 * environment.
 */
export async function listingInput(
  plugin: Plugin,
  sandbox: Sandbox,
  binary: Binary,
  options: ListingOptions,
): Promise<ListingInput> {
  const { model, provider, sessionId } = options;
  const variables = await plugin.launch.env({
    ...sandboxPlacement(sandbox),
    endpoint: recorderEndpoint(LISTING_ENDPOINT, plugin.dialect(model)),
    window: undefined,
    model,
    ...(provider === undefined ? {} : { provider }),
    sessionId: sessionId ?? randomUUID(),
    tempDir: sandbox.tempDir,
    runtimeDir: sandbox.runtimeDir,
    // The command program composes the same base inside the fence, this process's account and zone handed in.
    environment: harnessEnvironment(process.env, sandbox, {}, processZone(), callerUser()),
  });

  return {
    binary,
    variables,
    command: (args, timeout, own = {}) => sandbox.command({ args, own, timeout }),
  };
}

// A sandbox of the build's own around its binary under the picked fence: the default layout, nothing laid, nothing
// configured, as a suite member's or a listing's run takes it.
function openBuildSandbox(input: BuildInput, picked: PickedFence): Promise<Sandbox> {
  return openPickedSandbox(picked, {
    harness: input.plugin,
    homeLayout: "default",
    binary: input.binary,
    model: input.model,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    files: () => [],
    configured: [],
  });
}

// The string the build runs under: the id a label resolves to through the listing (`modelUnder` under the build's
// rule), the notice saying so; as asked for an id or a string in no row. Resolved before the runs, since they go
// under the id, as the session's own run did: the profile is keyed by it, where a read of the store under either
// string finds it (GAPS model-labels).
function underLabels(input: BuildInput, labels: readonly ModelLabel[]): string {
  const harness = { name: input.plugin.name, version: input.binary.version };
  const model = modelUnder(harness, labels, input.model, input.rule);
  if (model !== input.model) input.notice(labelNotice(harness, input.model, model));

  return model;
}

// What the plug-in's launch reads of its binary's listing, in a sandbox of the build's own under the launcher's
// variables, one leaf under the permits like a suite: the names it shows model ids under, through which the asked
// string resolves to the model the build runs under (`underLabels`), and that model's catalog entry; the asked
// string itself and no sandbox where the launch reads neither.
async function listingsOf(input: BuildInput, fenced: BuildFence): Promise<Listings> {
  const { modelLabels, catalog } = input.plugin.launch;
  if (modelLabels === undefined && catalog === undefined) {
    return { labels: [], model: input.model, catalog: undefined };
  }

  return underPermit(fenced.pool, async () => {
    await using sandbox = await openBuildSandbox(input, fenced.picked);
    const listing = await listingInput(input.plugin, sandbox, input.binary, {
      model: input.model,
      ...(input.provider === undefined ? {} : { provider: input.provider }),
    });
    const labels = modelLabels === undefined ? [] : await modelLabels(listing);
    const model = underLabels(input, labels);

    // Awaited here, so the sandbox stands until the listing's last command has run.
    return {
      labels,
      model,
      catalog: catalog === undefined ? undefined : await catalog(listing, model),
    };
  });
}

// The base suite is the plug-in's first: its prompt is the bare one, and what a later suite's placement files add
// is the plug-in's derive to recompute. The suites run at once, as many as the permits admit, and come back in the
// plug-in's order; the sandboxes stay open on the stack until the derive has run against them.
async function captureRun(
  input: BuildInput,
  run: number,
  fenced: BuildFence,
  sandboxes: AsyncDisposableStack,
): Promise<Run> {
  const captures = await settledInOrder(
    input.plugin
      .probe(input.model)
      .map((suite) =>
        underPermit(fenced.pool, () => captureSuite(input, fenced.picked, suite, run, sandboxes)),
      ),
  );
  const base = captures[0];
  if (base === undefined) throw new Error(`${input.plugin.name} declares no probe suite`);

  return { captures, base };
}

// Each probe suite once more as one process of the plug-in's continuous run, where it declares one: the captures
// the continuous derive is held to, since a resumed turn's request shows a resume and never one process's later
// turn. None for a plug-in that derives the resumed history alone.
async function captureContinuous(
  input: BuildInput,
  fenced: BuildFence,
  sandboxes: AsyncDisposableStack,
): Promise<ProbeCapture[]> {
  if (!input.plugin.continuousHistory.derived) return [];

  return settledInOrder(
    input.plugin.probe(input.model).map((suite) =>
      underPermit(fenced.pool, async () => {
        const capture = await runContinuousProbe(suite, {
          plugin: input.plugin,
          binary: input.binary,
          model: input.model,
          ...(input.provider === undefined ? {} : { provider: input.provider }),
          fence: fenced.picked,
          sandboxes,
          ...(input.evidence === undefined ? {} : { evidence: join(input.evidence, "process") }),
        });
        checkDialect(input, capture);

        return capture;
      }),
    ),
  );
}

// The two resumed runs and the continuous one at once, each a leaf under the permits; the sandboxes stay open on
// the stack until the derive has run against them.
async function captured(
  input: BuildInput,
  fenced: BuildFence,
  sandboxes: AsyncDisposableStack,
): Promise<Captured> {
  const [first, second, continuous] = await settledInOrder([
    captureRun(input, 1, fenced, sandboxes),
    captureRun(input, 2, fenced, sandboxes),
    captureContinuous(input, fenced, sandboxes),
  ]);

  return { first, second, continuous };
}

// The first turn's call, which every capture the build reads has drawn.
function firstAnswered(capture: ProbeCapture): AnsweredTurn {
  const turn = capture.turns[0];
  if (turn === undefined || !answered(turn)) {
    throw new Error(`${capture.suite}: the first turn drew no model call`);
  }

  return turn;
}

function firstCall(capture: ProbeCapture): Answered {
  return firstAnswered(capture).first;
}

function firstRequest(capture: ProbeCapture): Request {
  return firstCall(capture).request;
}

// The second run's prompt, marked alone, is what the first run's is diffed against for the unstable spans.
function secondPromptText(second: Run, values: SlotValues, render: SlotRenderer): string {
  return findSlots(systemText(firstRequest(second.base)), values, render).text;
}

function userTextOf(run: Run): string {
  const firstTurn = run.base.turns[0];

  return firstTurn?.turn.type === "user" ? firstTurn.turn.text : "";
}

// The second run's first-turn framing marked with its own run's values, as the profile's is, so the two runs'
// framings are diffed as the prompts are; a framing that could not be read keeps its reason.
function secondFirstTurn(run: Run, values: SlotValues, render: SlotRenderer): FirstTurnReading {
  const reading = firstTurnOf(firstRequest(run.base), userTextOf(run));
  if ("note" in reading) return reading;

  // The framing is JSON-shaped by the profile schema, which is what the casts say.
  const marked = markStrings(
    reading.framing as unknown as JsonValue,
    values,
    render,
    FIRST_TURN_KEYS,
  ) as unknown as FirstTurnFraming;

  return { framing: marked };
}

function firstCompaction(captures: readonly ProbeCapture[]): CapturedCompaction | undefined {
  for (const capture of captures) {
    const turn = capture.turns.find(
      (candidate): candidate is AnsweredTurn =>
        candidate.turn.type === "compact" && answered(candidate),
    );
    if (turn !== undefined) return { capture, turn };
  }

  return undefined;
}

// A call's live request: the head the recorder kept, and the body read off the bytes as sent.
function liveOf(call: Answered): LiveRequest {
  return {
    query: call.request.query,
    headers: call.request.headers,
    body: JSON.parse(call.body) as JsonObject,
  };
}

// The turn whose live body the plug-ins clone from: the base suite's last user turn that drew a call. draftFields
// marks that body apart, with the slot values of this turn's own call.
function lastUserTurn(base: ProbeCapture): AnsweredTurn {
  const lastUser = base.turns.findLast(
    (turn): turn is AnsweredTurn => turn.turn.type === "user" && answered(turn),
  );
  if (lastUser === undefined) throw new Error(`${base.suite}: no user turn drew a model call`);

  return lastUser;
}

function allCalls(captures: readonly ProbeCapture[]): Answered[] {
  return captures.flatMap((capture) => capture.turns.flatMap((turn) => [...turn.scriptedCalls]));
}

// The side calls once each by method and path, in first-seen order.
function sideCallsOf(captures: readonly ProbeCapture[]): SideCall[] {
  const calls = captures.flatMap((capture) =>
    capture.sideCalls.map((call): SideCall => ({ method: call.method, path: call.path })),
  );

  return uniqBy(calls, (call) => `${call.method} ${call.path}`);
}

// One record of each kind across the run's suites, the first suite's record winning, as the plug-in reads them;
// and the model's catalog entry under `catalog` where the plug-in's launch read one from the binary's listing.
async function exemplarsOfRun(
  plugin: Plugin,
  run: Run,
  catalog: JsonObject | undefined,
): Promise<Exemplars> {
  const merged = new Map<string, Exemplars[string]>();
  for (const capture of run.captures) {
    const found = await plugin.session.exemplars(capture.files, capture.home);
    for (const [kind, record] of Object.entries(found)) {
      if (!merged.has(kind)) merged.set(kind, record);
    }
  }

  if (catalog !== undefined) {
    merged.set(CATALOG_EXEMPLAR, { type: CATALOG_EXEMPLAR, payload: catalog });
  }

  return Object.fromEntries(merged);
}

/**
 * What the digests read of a plug-in: its name, for the sources its derive follows; its suites and dialect under the
 * model, its own suite members, the leaves its grammar declares, its slot declaration and rules, its declared
 * providers, and whether it derives the continuous history.
 */
export type Digested = Pick<
  Plugin,
  | "name"
  | "probe"
  | "dialect"
  | "unstableSpan"
  | "owned"
  | "providers"
  | "suite"
  | "continuousHistory"
> &
  SlotDeclaration;

/**
 * The digest a profile is built under: the plug-in's probe suites and dialect under the model, the suites' files laid at a fixed placement and the
 * repository each makes of its workspace, the suite trajectories, the plug-in's own members, the slot rules' identity, the leaves the grammar's rules declare,
 * each under its rule's grammar (a declaration, or the rule it sits on, moves what every comparison of the profile
 * reads), the leaves the launcher owns under their token's grammar (the same reason: a declaration removed or narrowed
 * moves the verdict), the declared providers (a provider whose compaction policy moved has its profile rebuilt), and
 * the histories the build measures (the continuous one where the plug-in derives it). A stored profile under another
 * digest is unproven and is rebuilt on first use.
 */
export function probeDigest(plugin: Digested, model: string, provider?: string): string {
  const hash = createHash("sha256");
  const probe = plugin.probe(model).map((suite) => ({
    name: suite.name,
    steps: suite.steps,
    files: suite.files(DIGEST_PLACEMENT),
    repository: suite.repository ?? null,
  }));
  const histories: History[] = plugin.continuousHistory.derived
    ? ["resumed", "continuous"]
    : ["resumed"];
  hash.update(
    JSON.stringify({
      probe,
      provider: provider ?? null,
      dialect: plugin.dialect(model, provider),
      suite: SUITE_TRAJECTORIES,
      members: plugin.suite ?? {},
      slots: slotIdentity(plugin),
      leaves: plugin.unstableSpan.leaves,
      launcher: plugin.owned.flatMap((entry) =>
        entry.owner === "launcher"
          ? [{ kind: entry.kind, paths: entry.paths, grammar: String(entry.pattern) }]
          : [],
      ),
      providers: plugin.providers ?? [],
      histories,
    }),
  );

  return `sha256:${hash.digest("hex")}`;
}

/**
 * The digests a stored profile was built under that differ from the plug-in's now, so its verdicts no longer stand:
 * the probe digest, the rules digest, or both, in DIGEST_KINDS order; nothing when the profile is current.
 */
async function staleDigests(
  profile: Profile,
  plugin: Digested,
): Promise<ChangedDigests | undefined> {
  const now = {
    probe: probeDigest(plugin, profile.model, profile.provider),
    rules: await rulesDigest(plugin.name),
  };
  const stored = { probe: profile.probe_digest, rules: profile.rules_digest };
  const [first, ...rest] = DIGEST_KINDS.filter((kind) => stored[kind] !== now[kind]);

  return first === undefined ? undefined : [first, ...rest];
}

/** What the cache holds under a key as the keep rule reads it: nothing; a profile that stands; a readable profile built under digests that moved; or a file the current build does not read as the key's profile, stale by its shape. */
export type StoredState =
  | { readonly state: "absent" }
  | { readonly state: "standing"; readonly profile: Profile }
  | { readonly state: "stale"; readonly changed: ChangedDigests; readonly profile: Profile }
  | { readonly state: "unreadable"; readonly changed: readonly ["shape"] };

/**
 * The stored profile under `key` as the keep rule reads it: absent where none is stored; standing where it was built
 * under the plug-in's digests as they are now; stale with the digests that moved; unreadable, stale by its shape,
 * where the file is no profile the current build reads (an older build's shape, or another key's).
 */
export async function storedState(
  root: CacheRoot,
  key: ProfileKey,
  plugin: Digested,
): Promise<StoredState> {
  let profile: Profile | undefined;
  try {
    profile = await storedProfile(root, key);
  } catch (error) {
    if (error instanceof UnreadableProfileError) return { state: "unreadable", changed: ["shape"] };
    throw error;
  }

  if (profile === undefined) return { state: "absent" };

  const changed = await staleDigests(profile, plugin);

  return changed === undefined
    ? { state: "standing", profile }
    : { state: "stale", changed, profile };
}

/** Why a suite's compaction goes unmeasured on the suite's shape alone, before any run: no compact step scripted, or a route that compacts remotely (`remote`) passing the step over; undefined where the route measures the step it scripts. */
export function unmeasuredCompaction(suite: ProbeSuite, remote: boolean): string | undefined {
  if (!suite.steps.some((step) => step.type === "compact")) return NO_COMPACT_STEP;
  if (remote) {
    return "the compact step is passed over under a provider that compacts remotely, which the recorder cannot answer";
  }

  return undefined;
}

// A capture without a compact turn is the suite's shape speaking (unmeasuredCompaction), read as a suite without the
// step where the shape says nothing; a compact turn without a model call is the run's own fact.
function compactionGaps(
  captures: readonly ProbeCapture[],
  suites: readonly ProbeSuite[],
  remote: boolean,
): Gap[] {
  const gaps: Gap[] = [];
  for (const capture of captures) {
    const compaction = capture.turns.find((turn) => turn.turn.type === "compact");
    const suite = suites.find((candidate) => candidate.name === capture.suite);
    if (compaction === undefined) {
      const shape = suite === undefined ? undefined : unmeasuredCompaction(suite, remote);
      gaps.push({ kind: COMPACTION_KIND, note: `${capture.suite}: ${shape ?? NO_COMPACT_STEP}` });
    } else if (compaction.first === undefined) {
      gaps.push({
        kind: COMPACTION_KIND,
        note: `${capture.suite}: the compact step produced no model call`,
      });
    }
  }

  return gaps;
}

function unique<T extends UnverifiedGap>(gaps: readonly T[]): T[] {
  return uniqWith(gaps, isEqual);
}

// The session the turn derives from: reduced through the store's one drop, as the CLI's request is (a store that
// drops a stepless document's model name, the slot the build fills asking for it); as given where the store cannot
// write the session at all (a store whose walk takes no session without a step, and the probe's first turn starts
// from one), the derive judging it by its own rules.
async function reducedForDerive(
  plugin: Plugin,
  document: SessionDocument,
  profile: Profile,
  placement: Placement,
): Promise<SessionDocument> {
  const target = {
    home: placement.home,
    userHome: placement.userHome,
    workspace: placement.workspace,
  };
  try {
    return (await reduceSession(plugin, document, profile, target, true)).document;
  } catch (error) {
    if (error instanceof UnwritableDocumentError) return document;
    throw error;
  }
}

// One derived request per captured turn, against the capture, in the placement the turn ran in under the turn's
// own tree (a copy as the turn began, the opening's for every turn of one process: a suite's model may edit a file
// between turns, and a later resumed turn's live request read it).
//
// The derive runs under the unstable leaves the draft keeps (the patterns `request --check` reads). A resumed turn
// is judged under the resumed history, a continuous one under the session as a hand would have written it
// (`authored`), each from the session as the store's drop leaves it (reducedForDerive).
//
// A throw from the reduce or the derive is this member's gap, never the build's failure; a fill that fails keeps
// its own.
async function turnGaps(
  input: BuildInput,
  draft: Profile,
  placement: Placement,
  turn: CapturedTurn,
  label: string,
  history: History,
): Promise<OpenGap[]> {
  if (!answered(turn)) return [];
  // The requested string, as `request` fills: the wire's model may be the harness's rewriting of it.
  const values = valuesOf(turn, label);
  const render = rendererOf(input.plugin);
  fillProfile(draft, values, render, rulesOf(input.plugin));
  const before =
    history === "continuous"
      ? { ...turn.before, trajectory: authored(turn.before.trajectory) }
      : turn.before;
  let remainder: Checked;
  try {
    const document = await reducedForDerive(input.plugin, before, draft, placement);
    remainder = await checkedRequest(
      (resultOrders) =>
        input.plugin.deriveRequest(
          document,
          { own: draft, named: new Map() },
          turn.turn,
          { ...placement, tree: turn.tree },
          values,
          history,
          resultOrders,
        ),
      turn.first,
      fillPrompt(draft.prompt, values, render),
      DIALECTS[input.plugin.dialect(input.model, input.provider)],
      {
        unstable: { paths: draft.unstable_leaves, namer: input.plugin },
        owned: input.plugin.owned,
      },
      (derived) => alignRequest(derived, rootTrajectory(document.trajectory)),
    );
  } catch (error) {
    return [{ kind: DERIVE_KIND, note: `${label}: ${messageOf(error)}`, history }];
  }

  return remainder.gaps.map((gap) => ({ ...gap, note: `${label}: ${gap.note}`, history }));
}

// One turn's live request as the harness sent it, with the placement's slot values and the session the run
// continued; the values under the requested string, as `request` fills (the wire's model may be the harness's
// rewriting of it).
function runRequest(turn: AnsweredTurn, capture: ProbeCapture): RunRequest {
  return {
    live: liveOf(turn.first),
    values: valuesOf(turn, capture.suite),
    sessionId: capture.files.sessionId,
  };
}

// The same turn of the same suite in the other run, when it drew a call.
function otherRequest(other: Run, suite: string, index: number): RunRequest | undefined {
  const capture = other.captures.find((candidate) => candidate.suite === suite);
  const turn = capture?.turns[index];
  if (capture === undefined || turn === undefined || !answered(turn)) return undefined;

  return runRequest(turn, capture);
}

// Every captured turn of the first run paired with the second run's same turn.
function pairedTurns(input: BuildInput, first: Run, second: Run): PairedTurn[] {
  return first.captures.flatMap((capture) =>
    capture.turns.map((turn, index) => {
      const other = otherRequest(second, capture.suite, index);
      const leaves =
        !answered(turn) || other === undefined
          ? []
          : variedLeaves(input.plugin, runRequest(turn, capture), other);

      return {
        capture,
        turn,
        label: `${capture.suite} ${turn.turn.type} turn ${index + 1}`,
        leaves,
      };
    }),
  );
}

// The gaps of each labelled turn under `history`, in the turns' order (one derive at a time).
function gapsOver(
  input: BuildInput,
  draft: Profile,
  turns: readonly LabelledTurn[],
  history: History,
): Promise<OpenGap[]> {
  return Array.fromAsync(
    mapcat(
      ({ capture, turn, label }) => turnGaps(input, draft, capture, turn, label, history),
      turns,
    ),
  );
}

// Every paired turn's gaps under the resumed history.
function probeGaps(
  input: BuildInput,
  draft: Profile,
  paired: readonly PairedTurn[],
): Promise<OpenGap[]> {
  return gapsOver(input, draft, paired, "resumed");
}

// Every turn of the continuous captures, judged under the continuous history, labelled by its suite and place.
function continuousGaps(
  input: BuildInput,
  draft: Profile,
  captures: readonly ProbeCapture[],
): Promise<OpenGap[]> {
  const turns = captures.flatMap((capture) =>
    capture.turns.map((turn, index) => ({
      capture,
      turn,
      label: `${capture.suite} user turn ${index + 1} as one process`,
    })),
  );

  return gapsOver(input, draft, turns, "continuous");
}

function leafVariation(paired: readonly PairedTurn[]): UnstableRow[] {
  return paired.flatMap(({ label, leaves }) => leafRows(leaves, label));
}

// Where a walk of the document meets a field: at each key its index in the list or its place among the holder's
// own keys, the root trajectory record (at `root`) before every other; a path the document does not hold is
// refused by name.
function positionsOf(document: AtifTrajectory, root: number, path: string): number[] {
  const keys = documentKeys(document, path);
  const positions: number[] = [];
  let holder: unknown = document;
  for (const key of keys) {
    if (Array.isArray(holder) && typeof key === "number" && key < holder.length) {
      positions.push(key);
    } else if (isJsonObject(holder) && typeof key === "string" && Object.hasOwn(holder, key)) {
      positions.push(Object.keys(holder).indexOf(key));
    } else {
      throw new Error(`the document holds nothing at ${path}`);
    }
    holder = (holder as Record<string | number, unknown>)[key];
  }

  if (keys[0] === TRAJECTORIES_KEY && keys[1] === root) positions[1] = -1;

  return positions;
}

// The earlier first, a prefix before what extends it.
function comparePositions(a: readonly number[], b: readonly number[]): number {
  for (const [depth, value] of a.entries()) {
    const other = b[depth];
    if (other === undefined) return 1;
    if (value !== other) return value - other;
  }

  return a.length === b.length ? 0 : -1;
}

/**
 * The paths in document order, each field once, spelled bare where it is the root's: as a walk of `document` meets
 * them, the root trajectory record first and an ancestor before what it holds.
 *
 * @throws {Error} a path the document does not hold
 */
export function inDocumentOrder(document: AtifTrajectory, paths: readonly string[]): string[] {
  const root = document.trajectories.indexOf(rootTrajectory(document));
  const once = new Map<string, { readonly path: string; readonly positions: number[] }>();
  for (const path of paths) {
    const positions = positionsOf(document, root, path);
    const at = JSON.stringify(positions);
    const bare = !path.startsWith(`${TRAJECTORIES_KEY}[`);
    if (!once.has(at) || bare) once.set(at, { path, positions });
  }

  return [...once.values()]
    .sort((a, b) => comparePositions(a.positions, b.positions))
    .map((entry) => entry.path);
}

// A resumed capture of the writer suite that failed or drew no model call: the member is resumed by the real
// binary, so the row names the resumed history alone, and the continuous derive stands on its own run.
function resumedFailure(note: string): OpenGap {
  return { kind: SESSION_KIND, note, history: "resumed" };
}

// The turns a member is judged on: the writer's suite's on its turn and a compaction, a plug-in's own on its turn
// alone.
function memberTurns(kind: MemberKind, entry: SuiteTrajectory): readonly Turn[] {
  return kind === "writer" ? [entry.turn, { type: "compact" }] : [entry.turn];
}

// A plug-in's own member's live request as the harness sent it on the member's turn, marked under that call's own
// values as the probe's turn body is, with the session the writer gave the member; none for a turn that drew no
// call. The writer's suite never passes through it, so its names are minted nowhere.
function memberRequest(
  input: BuildInput,
  name: MemberName,
  captured: CapturedTurn,
  session: string,
): MemberRequest | undefined {
  if (!answered(captured)) return undefined;

  const values = valuesOf(captured, `${MEMBER_LABELS.own} ${name}`);
  const live = markLive(liveOf(captured.first), values, rendererOf(input.plugin), [
    "members",
    name,
  ]);

  return { name, live, session, values };
}

// `values` with each member's own under `members`, by the member's name.
function withMemberValues(
  values: MarkingValues,
  requests: readonly MemberRequest[],
): MarkingValues {
  return {
    ...values,
    members: Object.fromEntries(requests.map((member) => [member.name, member.values])),
  };
}

// `fields` with each member's live request under `request.members` and its session under `sessions.members`, by
// the member's name.
function withMembers<T extends ProfileFields>(fields: T, requests: readonly MemberRequest[]): T {
  return {
    ...fields,
    request: {
      ...fields.request,
      members: {
        ...fields.request.members,
        ...Object.fromEntries(requests.map((member) => [member.name, member.live])),
      },
    },
    sessions: {
      ...fields.sessions,
      members: {
        ...fields.sessions.members,
        ...Object.fromEntries(requests.map((member) => [member.name, member.session])),
      },
    },
  };
}

// One suite member: its trajectory, naming the build's model, written through the plug-in, continued live by its
// turn (and, for the writer's suite, a compaction), the recorder answering each as it answers a live request's
// (`liveTurns`), and derived from the trajectory as written for the turn and as the harness then holds it for the
// compaction, which is what `request` and `to` do. The paths the writer refused are dropped first and settled once
// per member, so the turns and the derive judge what was written; any other throw from the writer is this member's
// open gap, not the build's failure. A member whose field the writer refuses under this profile (a compaction where
// the profile holds no compacted record) is written less that field, the refusal its settled gap.
async function memberGaps(
  input: BuildInput,
  picked: PickedFence,
  draft: Profile,
  entry: SuiteTrajectory,
  kind: MemberKind,
): Promise<MemberGaps> {
  await using sandbox = await openBuildSandbox(input, picked);
  const placement = sandboxPlacement(sandbox);
  // The written session names the provider too, so the harness resumes it under the provider's own table.
  const under = input.provider ?? input.plugin.ownProvider;
  const whole: SessionDocument = {
    trajectory: underModel(entry.trajectory, input.model, under),
    blobs: new Map(),
  };
  let member: DroppedWrite;
  try {
    // A suite member comes from no store, so it records no request strings and no profile stands beside the draft.
    member = await writeLessRefused(input.plugin, whole, draft, placement, async () => new Map());
  } catch (error) {
    const note = `${MEMBER_LABELS[kind]} ${entry.name}: ${messageOf(error)}`;

    return { open: [{ kind: WRITER_KIND, note, history: "both" }], settled: [], requests: [] };
  }

  const { written, document: given } = member;
  const dropped = inDocumentOrder(
    whole.trajectory,
    member.dropped.map((field) => field.path),
  );
  const settled: Gap[] =
    dropped.length === 0
      ? []
      : [
          {
            kind: ATIF_FIELDS_KIND,
            note: `${MEMBER_LABELS[kind]} ${entry.name}: ${dropped.join(", ")}`,
          },
        ];
  const open: OpenGap[] = [];
  const requests: MemberRequest[] = [];

  for (const turn of memberTurns(kind, entry)) {
    const before =
      turn.type === "user"
        ? given
        : await sessionSnapshot(input.plugin, sandbox.home, written.sessionId, given);
    const label = `${MEMBER_LABELS[kind]} ${entry.name} ${turn.type} turn`;
    let outcome: Awaited<ReturnType<typeof runTurn>>;
    try {
      outcome = await runTurn(
        sandbox,
        turn,
        written.sessionId,
        liveTurns(input.plugin, input.model),
        label,
      );
    } catch (error) {
      open.push(resumedFailure(messageOf(error)));
      break;
    }

    const first = outcome.scriptedCalls[0];
    if (first === undefined) {
      open.push(resumedFailure(`${label}: the harness made no model call`));
      break;
    }

    // A plug-in's own member gives the draft its live request before the derive is asked (`Harness.suite`).
    const captured = capturedTurn(turn, before, sandbox.tree, outcome);
    const request =
      kind === "own"
        ? memberRequest(
            input,
            memberNameOf(entry.name, `${input.plugin.name}'s suite`),
            captured,
            written.sessionId,
          )
        : undefined;
    if (request !== undefined) requests.push(request);
    open.push(
      ...(await turnGaps(
        input,
        withMembers(draft, requests),
        placement,
        captured,
        label,
        "resumed",
      )),
    );
  }

  return { open, settled, requests };
}

// The members run at once, as many as the permits admit, the writer's suite then the plug-in's own, and their gaps
// and live requests come back in that order.
async function suiteGaps(
  input: BuildInput,
  draft: Profile,
  fenced: BuildFence,
): Promise<MemberGaps> {
  const members = await settledInOrder([
    ...SUITE_TRAJECTORIES.map((entry) =>
      underPermit(fenced.pool, () => memberGaps(input, fenced.picked, draft, entry, "writer")),
    ),
    ...Object.entries(input.plugin.suite ?? {}).map(([name, member]) =>
      underPermit(fenced.pool, () =>
        memberGaps(input, fenced.picked, draft, { name, ...member }, "own"),
      ),
    ),
  ]);

  return {
    open: members.flatMap((member) => member.open),
    settled: members.flatMap((member) => member.settled),
    requests: members.flatMap((member) => member.requests),
  };
}

// A name slot's value spelled outside the declared sites: a site the plug-in lacks, or a literal the value equals,
// left as text and stored as a row; noticed with the text around it, since the derive serves that text to every
// request. The text the two runs varied in (the prompt's spans, the leaves of both lists) and each body's session
// are not read: a spelling there stands for one run alone. Nor is the prose the plug-in declares as the harness's own.
function undeclaredGaps(
  fields: ProfileFields,
  values: MarkingValues,
  render: SlotRenderer,
  prose: SlotProse | undefined,
  lists: LeafLists,
  notice: BuildInput["notice"],
): UndeclaredSiteGap[] {
  const varying: Varying = {
    prompt: fields.prompt.unstable,
    leaves: [...lists.unstable, ...lists.varied],
    sessions: fields.sessions,
  };

  return undeclaredSites(fields, values, render, varying, prose).map((site) => {
    const gap = undeclaredSiteGap(site);
    notice(`${gap.kind}: ${gap.note}: ${JSON.stringify(site.excerpt)}`);

    return gap;
  });
}

/**
 * What a fenced run needs fetched before the fence besides the binary: the container image when the fence is the
 * container, which the fence never pulls itself, once per process, the builds starting at once sharing the one
 * pull; `auto` pulls nothing, a runtime without the image being one reason among others for it to move on.
 */
export async function fetchForFence(
  fence: FenceChoice,
  notice: (line: string) => void,
): Promise<void> {
  if (fence !== "container") return;

  await pullImageOnce(notice);
}

// What a draft's fields are made of: the two runs, the compaction captured, the wrapping read, the paired turns'
// leaf lists, the plug-in's slot renderer, and what the launch's listing read (the labels, the model's catalog entry).
interface Measurement {
  readonly input: BuildInput;
  readonly first: Run;
  readonly second: Run;
  /** The continuous run's captures, one per suite; none for a plug-in that derives the resumed history alone. */
  readonly continuous: readonly ProbeCapture[];
  readonly compaction: CapturedCompaction | undefined;
  readonly reading: WrappingReading;
  readonly lists: LeafLists;
  readonly render: SlotRenderer;
  readonly labels: readonly ModelLabel[];
  readonly catalog: JsonObject | undefined;
}

// A draft's measured fields marked, with the prompt's named spans, what the two runs' first-turn framings varied
// in, and the values each field was marked with.
interface DraftFields {
  readonly fields: ProfileFields;
  readonly promptNamed: readonly NamedSpan[];
  readonly framing: FramingVariation;
  readonly values: MarkingValues;
}

// A slot `harness` prints that has no value on this host, refused before the mark: the harness's own spelling
// would freeze in its place. The notes and the remedies are the plug-in's rules', a reader of its own replacing the
// shared note; a rule with no remedy adds none.
function refuseUnvalued(
  harness: string,
  values: SlotValues,
  render: SlotRenderer,
  rules: SlotRules,
): void {
  const unvalued = unvaluedPrintedSlots(values, render);
  if (unvalued.length === 0) return;

  const notes = unvalued.map((name) => rules[name].note).join("; ");
  const remedies = compact(unvalued.map((name) => rules[name].remedy));
  const remedy = remedies.length === 0 ? "" : `; ${remedies.join("; ")} and build again`;
  throw new Error(
    `${harness} prints the ${unvalued.join(" and ")} slot, which has no value on this host (${notes}): a profile built now would freeze the harness's own spelling in its place${remedy}`,
  );
}

// A slot `harness` prints whose value no marked field carries a marker for, refused once every field is marked,
// the turn's body included, where a harness prints its environment: the fenced harness disagrees with this host,
// as an image without git does.
function refuseUnmarked(
  harness: string,
  fields: MeasuredFields,
  values: SlotValues,
  render: SlotRenderer,
): void {
  const unmarked = unmarkedPrintedSlots(fields, values, render);
  if (unmarked.length === 0) return;

  const spelled = unmarked.map((name) => `${name} ${values[name]}`).join(", ");
  throw new Error(
    `${harness} printed none of ${spelled} where it prints the slot: the fenced harness disagrees with this host, as an image without git does`,
  );
}

/**
 * The draft's measured fields marked, the prompt's side under the first call's values and each live body under its
 * own call's, and held to the slots `harness` prints: refused before the mark where a printed slot has no value on
 * this host, and after it where no marked field, the turn's body included, carries a printed slot's marker.
 *
 * @throws {Error} a printed slot has no value here, or its value stands marked nowhere, named by slot
 */
export function markedDraft<T extends MeasuredFields>(
  harness: string,
  unmarked: T,
  live: LiveRequests,
  values: MarkingValues,
  render: SlotRenderer,
  rules: SlotRules,
): T {
  refuseUnvalued(harness, values.prompt, render, rules);
  const marked = markMeasured(unmarked, values.prompt, render);
  const request: LiveRequests = {
    turn: markLive(live.turn, values.turn, render, ["turn"]),
    compact:
      live.compact === null ? null : markLive(live.compact, values.compact, render, ["compact"]),
    // A plug-in member's request is marked under its own values as it is captured (`memberRequest`).
    members: live.members,
    process:
      live.process === null ? null : markLive(live.process, values.process, render, ["process"]),
  };
  const fields = { ...marked, request };
  refuseUnmarked(harness, fields, values.prompt, render);

  return fields;
}

/** What the continuous run gives the draft: the session its process wrote, the slot values of its last user turn, and that turn's live request; nothing where no process ran. */
interface ProcessDraft {
  readonly session: string | null;
  readonly values: SlotValues;
  readonly live: LiveRequest | null;
}

function processOf(continuous: readonly ProbeCapture[]): ProcessDraft {
  const [base] = continuous;
  if (base === undefined) return { session: null, values: {}, live: null };
  const last = lastUserTurn(base);

  return {
    session: base.files.sessionId,
    values: valuesOf(last, base.suite),
    live: liveOf(last.first),
  };
}

// The draft's measured fields marked: the prompt and the tools come from the first call, each stored body from its
// own turn, so each is marked with the day of the call it came from, and a base suite whose turns straddle midnight
// keeps every day a slot.
async function draftFields(measured: Measurement): Promise<DraftFields> {
  const { input, first, second, continuous, compaction, reading, lists, render, labels, catalog } =
    measured;
  const process = processOf(continuous);
  const unmarked: ProfileFields = {
    harness: { name: input.plugin.name, version: input.binary.version },
    model: input.model,
    ...(input.provider === undefined ? {} : { provider: input.provider }),
    binary: input.binary.path,
    os: first.base.os,
    built_at: new Date().toISOString(),
    probe_digest: probeDigest(input.plugin, input.model, input.provider),
    rules_digest: await rulesDigest(input.plugin.name),
    fence: first.base.fence,
    prompt: { text: systemText(firstRequest(first.base)), slots: [], unstable: [] },
    tools: firstRequest(first.base).tools ?? [],
    wrapping: reading.wrapping,
    // Each live body is marked in markedDraft under its own call's values, where the day is the call's.
    request: {
      turn: { query: "", headers: {}, body: {} },
      compact: null,
      members: {},
      process: null,
    },
    exemplars: await exemplarsOfRun(input.plugin, first, catalog),
    side_calls: sideCallsOf([...first.captures, ...second.captures]),
    model_labels: labels,
    unstable_leaves: lists.unstable,
    owned_leaves: lists.owned,
    sessions: {
      turn: first.base.files.sessionId,
      compact: compaction === undefined ? null : compaction.capture.files.sessionId,
      members: {},
      process: process.session,
    },
  };
  const lastUser = lastUserTurn(first.base);
  const values: MarkingValues = {
    prompt: valuesOf(firstAnswered(first.base), first.base.suite),
    turn: valuesOf(lastUser, first.base.suite),
    compact: compaction === undefined ? {} : valuesOf(compaction.turn, compaction.capture.suite),
    members: {},
    process: process.values,
  };
  const live: LiveRequests = {
    turn: liveOf(lastUser.first),
    compact: compaction === undefined ? null : liveOf(compaction.turn.first),
    members: {},
    process: process.live,
  };
  const marked = markedDraft(
    input.plugin.name,
    unmarked,
    live,
    values,
    render,
    rulesOf(input.plugin),
  );
  // The second run's prompt and first-turn framing, marked with that run's values, against the first run's marked
  // ones: the prompt's variation must be named, since the prompt is cloned; the framing's is recorded named or not,
  // the first run's framing the profile's marked one where its reading found one, else that reading.
  const secondValues = valuesOf(firstAnswered(second.base), second.base.suite);
  const secondText = secondPromptText(second, secondValues, render);
  const promptNamed = promptSpans(input.plugin, marked.prompt.text, secondText);
  const firstTurn: FirstTurnReading =
    "note" in reading.firstTurn ? reading.firstTurn : { framing: marked.wrapping.first_turn };
  const framing = framingVariation(
    input.plugin,
    firstTurn,
    secondFirstTurn(second, secondValues, render),
  );
  const prompt: Prompt = {
    text: marked.prompt.text,
    slots: slotsMarkedIn(marked.prompt.text),
    unstable: mergedSpans(promptNamed),
  };

  return { fields: { ...marked, prompt }, promptNamed, framing, values };
}

/**
 * Build the profile of the plug-in's binary, with the wire leaves its two runs disagreed in: under the model string
 * asked, or the id the plug-in's listing shows it as a label of, which the profile's `model` names (`modelUnder`).
 *
 * @throws {AmbiguousLabelError} under `run`, the listing shows several ids under the string
 * @throws {Error} a probe suite failed, the plug-in's dialect is not the one the recorder saw, or the binary
 *   could not be run; every temp directory is removed either way
 */
export async function measureProfile(asked: BuildInput): Promise<Measured> {
  await fetchForFence(asked.fence, asked.notice);
  // The one pick of the build, after the pull a container's control needs: it names the pool every sandbox opens under.
  const fenced = fenceFor(await pickFence(asked.fence, asked.notice), asked.concurrency);
  // The listing is read before the runs, which go under the model it resolves the asked string to.
  const { labels, model, catalog } = await listingsOf(asked, fenced);
  const input = { ...asked, model };
  const render = rendererOf(input.plugin);
  await using sandboxes = new AsyncDisposableStack();
  const { first, second, continuous } = await captured(input, fenced, sandboxes);

  const compaction = firstCompaction(first.captures);
  const reading = wrappingOf({
    first: firstRequest(first.base),
    firstUserText: userTextOf(first),
    all: allCalls(first.captures).map((call) => call.request),
    compaction: compaction?.turn.first.request,
  });
  const paired = pairedTurns(input, first, second);
  const lists = leafLists(paired.flatMap((turn) => turn.leaves));
  const { fields, promptNamed, framing, values } = await draftFields({
    input,
    first,
    second,
    continuous,
    compaction,
    reading,
    lists,
    render,
    labels,
    catalog,
  });
  const rules = rulesOf(input.plugin);
  const slotRows = (marked: ProfileFields): Gap[] =>
    profileSlots(marked).map((name) => ({ kind: name, note: rules[name].note }));
  const known: Gaps = {
    slots: slotRows(fields),
    unstable: [
      ...spanRows(fields.prompt.text, promptNamed, "prompt"),
      ...framing.rows,
      ...leafVariation(paired),
    ],
    open: [],
    unverified: [
      ...reading.unverified,
      ...framing.unverified,
      ...compactionGaps(
        first.captures,
        input.plugin.probe(input.model),
        compactsRemotely(input.plugin, input.provider),
      ),
    ],
    settled: [],
  };
  const draft = profileOf(fields, known);
  const members = await suiteGaps(input, draft, fenced);
  // The undeclared-site census reads the members' live requests too, each under its own values and session.
  const whole = withMembers(fields, members.requests);
  const undeclared = undeclaredGaps(
    whole,
    withMemberValues(values, members.requests),
    render,
    input.plugin.slotProse,
    lists,
    input.notice,
  );

  // The probe turns are derived against the profile as stored, the members' requests in it.
  const complete = profileOf(whole, known);

  return {
    profile: profileOf(whole, {
      ...known,
      // The slot rows cover the members' requests too, so a slot marked in one alone is reported and required alike.
      slots: slotRows(whole),
      open: unique([
        ...(await probeGaps(input, complete, paired)),
        ...(await continuousGaps(input, complete, continuous)),
        ...members.open,
      ]),
      unverified: unique([...known.unverified, ...undeclared]),
      settled: unique(members.settled),
    }),
    varied: lists.varied,
  };
}

/**
 * The profile of the plug-in's binary alone, as the store keeps it.
 *
 * @throws {Error} as `measureProfile`
 */
export async function buildProfile(input: BuildInput): Promise<Profile> {
  return (await measureProfile(input)).profile;
}
