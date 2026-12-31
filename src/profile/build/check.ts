// `profile check`: the stored profile against one rebuilt, diffed through the set-aside the build uses, so a leaf
// of a live request (its head's or its body's) either build measured as varying past its grammar is not drift, one
// the grammar owned throughout is held to the grammar, a message's blocks in another order are the harness's own
// (a piece folded after the last of them riding with them), each request's own session is a placement, a body that
// carries the prompt is judged by the prompt's spans, an exemplar is held to its shape, the first turn's framing is
// held to the grammar, and an undeclared-site row one build alone lists at a leaf either measured as varying is
// that build's own reading of it. The build time, the binary path, and the sessions are each build's own and
// expected; every other difference is drift.

import { difference, differenceBy } from "es-toolkit";
import type { Harness as Plugin } from "../../harnesses/contract/harness.ts";
import { atOrUnder } from "../../harnesses/contract/paths.ts";
import type { Binary } from "../../harnesses/contract/records.ts";
import { BLOCK_SEPARATOR } from "../../request/records.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { ownValue } from "../../shared/json.ts";
import { type DiffEntry, pathOf, renderDiff, structuralDiff } from "../measure/diff.ts";
import { sessionAt, undeclaredSiteLeaf } from "../measure/slots.ts";
import {
  declaredPaths,
  grammarOwned,
  leafMatcher,
  leafText,
  matchesShape,
  occurrences,
  ownedThroughout,
  pieceShape,
  placedVariations,
  type SpanNamer,
  sessionPlacements,
  stableShape,
} from "../measure/unstable.ts";
import {
  FIRST_TURN_KEYS,
  type Gap,
  type LiveRequest,
  type Profile,
  type Prompt,
  type RequestKeys,
  type RequestSessions,
  type UnstableRow,
} from "../store/records.ts";
import { type Concurrency, measureProfile, withinReordered } from "./build.ts";

// Not diffed: identity by construction, and the measurement itself, which the rules below read.
const SET_ASIDE: readonly (readonly string[])[] = [
  ["built_at"],
  ["binary"],
  ["sessions"],
  ["unstable_leaves"],
  ["owned_leaves"],
  ["gaps", "unstable"],
  ["gaps", "unverified"],
];
const OPTIONS = { labels: { before: "stored", after: "rebuilt" } } as const;

// The live requests under `request` that every profile holds, each with the session it continued under
// `sessions`; a plug-in member's sits under `members` by its name in both.
const FIXED = ["turn", "compact", "process"] as const satisfies readonly (keyof RequestSessions)[];
const MEMBERS = "members" as const satisfies keyof RequestSessions;

// The prompt's text, judged by its own spans.
const PROMPT_TEXT = "prompt.text";

// The exemplars, each held to its shape.
const EXEMPLARS = "exemplars" as const satisfies keyof Profile;

/** What a check found: the drift entries, and the report that prints them; both empty when the profile holds. */
export interface Drift {
  readonly entries: readonly DiffEntry[];
  readonly report: string;
}

/** What a check runs with: the stored profile and what rebuilds it. */
export interface CheckInput {
  readonly plugin: Plugin;
  readonly binary: Binary;
  readonly stored: Profile;
  readonly fence: FenceChoice;
  readonly notice: (line: string) => void;
  /** How many sandboxes the rebuild runs at once, as `BuildInput.concurrency`. */
  readonly concurrency?: Concurrency;
}

/** The two profiles a check compares, the grammar an owned leaf is held to, and the wire leaves the rebuild's two runs disagreed in, named by the grammar or not. */
interface Sides {
  readonly stored: Profile;
  readonly rebuilt: Profile;
  readonly namer: SpanNamer;
  readonly varied: readonly string[];
}

/** How the builds' lists measure a request leaf: varying past the grammar in one (set aside whole), under the grammar alone (held to it), or in no list (a stored build keeps no list of the leaves no rule named; the rebuild's runs show them). */
type LeafMeasure = "unowned" | "owned" | "unlisted";

// The live request an entry's keys sit under, if any: a fixed one's, or a member's by its name.
function requestOf(keys: readonly (string | number)[]): RequestKeys | undefined {
  const [root, first, second] = keys;
  if (root !== "request") return undefined;
  if (first === MEMBERS) return typeof second === "string" ? [MEMBERS, second] : undefined;

  const fixed = FIXED.find((kind) => kind === first);

  return fixed === undefined ? undefined : [fixed];
}

// The leaf of a request path under its live request: what follows `request.turn.` or `request.members.<name>.`.
function requestLeafOf(path: string): string | undefined {
  const keys = path.split(".");
  const request = requestOf(keys);

  return request === undefined ? undefined : keys.slice(1 + request.length).join(".");
}

// Every live request both profiles hold: the fixed two, and each member either names.
function requestsOf(sides: Sides): RequestKeys[] {
  const names = new Set([
    ...Object.keys(sides.stored.request[MEMBERS]),
    ...Object.keys(sides.rebuilt.request[MEMBERS]),
  ]);

  return [
    ...FIXED.map((kind): RequestKeys => [kind]),
    ...[...names].map((name): RequestKeys => [MEMBERS, name]),
  ];
}

// A live request in a profile, under the same keys as its session.
function requestValue(profile: Profile, keys: RequestKeys): LiveRequest | null | undefined {
  if (keys[0] === MEMBERS) return ownValue(profile.request[MEMBERS], keys[1]);

  return profile.request[keys[0]];
}

// A body text's offsets against the prompt: negative where the text holds the prompt whole (the system seat, or
// the compaction's prompt with a line after it), and where the text is one whole block of the prompt. A text that
// is any other piece of the prompt is no copy of it.
function promptOffsets(text: string, prompt: string): number[] {
  const holds = occurrences(text, prompt).map((at) => -at);
  if (text.includes(BLOCK_SEPARATOR)) return holds;

  const blocks = occurrences(prompt, text).filter(
    (at) =>
      (at === 0 || prompt.endsWith(BLOCK_SEPARATOR, at)) &&
      (at + text.length === prompt.length || prompt.startsWith(BLOCK_SEPARATOR, at + text.length)),
  );

  return [...holds, ...blocks];
}

// Whether a body's text carries the prompt and the rebuilt text is the same with anything inside the prompt's
// spans at every place the text could sit: a span the build named in the prompt alone is the prompt's wherever a
// body carries it, and a block spelled like another is held to the stricter of the two.
function promptCopy(stored: string, rebuilt: string, prompt: Prompt): boolean {
  const offsets = promptOffsets(stored, prompt.text);

  return (
    offsets.length > 0 &&
    offsets.every((at) => matchesShape(rebuilt, pieceShape(stored, at, prompt)))
  );
}

// Whether a request leaf's difference is the harness's own: a leaf a build measured as varying past its grammar,
// whatever stands there (a per-home id the derive reads back, which no grammar names); else one that reads the
// same with each side's own session masked, as the build read it; else, at a leaf a build measured as the grammar's
// own throughout, a difference the grammar owns on both sides (a declared leaf's by its declaring rules alone), the
// fixed text around the token judged; else a copy of the prompt.
function leafMeasured(
  before: string,
  after: string,
  keys: RequestKeys,
  sides: Sides,
  measure: LeafMeasure,
  leaf: string,
): boolean {
  if (measure === "unowned") return true;

  const pairs = placedVariations(
    before,
    after,
    sessionPlacements(before, sessionAt(sides.stored.sessions, keys)),
    sessionPlacements(after, sessionAt(sides.rebuilt.sessions, keys)),
  );
  if (pairs.length === 0) return true;
  if (measure === "owned" && ownedThroughout(before, after, pairs, sides.namer, leaf)) return true;

  return promptCopy(before, after, sides.stored.prompt);
}

// What a blanker leaves of an exemplar's value is the probe run's own (an id under a key its list does not name,
// a temp path, a duration), so a string or a number may differ; the record's shape may not.
function exemplarValue(entry: DiffEntry): boolean {
  const kind = typeof entry.before;

  return (kind === "string" || kind === "number") && typeof entry.after === kind;
}

// The leaves a build measured as varying past its grammar: its unstable and varied leaves less the owned ones. A
// stored profile keeps no varied list; the rebuild's two runs show the leaves no rule names afresh.
function unownedLeaves(profile: Profile, varied: readonly string[] = []): string[] {
  return difference([...profile.unstable_leaves, ...varied], profile.owned_leaves);
}

// The leaves under every live request both profiles hold, as the lists spell a leaf once for all.
function requestPaths(requests: readonly RequestKeys[], leaves: readonly string[]): string[] {
  return requests.flatMap((keys) => leaves.map((leaf) => ["request", ...keys, leaf].join(".")));
}

// The wire leaves either profile names and the rebuild's two runs varied in, owned by the grammar or not, as the
// census left them unread at each build: one build's two runs may agree where another's did not.
function measuredLeaves(sides: Sides): Set<string> {
  return new Set([
    ...sides.stored.unstable_leaves,
    ...sides.rebuilt.unstable_leaves,
    ...sides.varied,
  ]);
}

// How a request leaf was measured, by the builds' lists: one build's two runs may agree where another's did not, so a
// leaf either side measured is measured, and one side's unowned reading sets the leaf aside whatever the other owned.
// A leaf the plug-in's rules declare joins the owned matcher at every read, under the unowned precedence above; a
// build lists it only where its runs disagreed there.
function leafMeasures(sides: Sides): (path: string) => LeafMeasure {
  const { stored, rebuilt, varied } = sides;
  const requests = requestsOf(sides);
  const unowned = leafMatcher(
    requestPaths(requests, [...unownedLeaves(stored), ...unownedLeaves(rebuilt, varied)]),
  );
  const owned = leafMatcher(
    requestPaths(requests, [
      ...stored.owned_leaves,
      ...rebuilt.owned_leaves,
      ...declaredPaths(sides.namer),
    ]),
  );

  return (path) => {
    if (unowned(path)) return "unowned";
    if (owned(path)) return "owned";

    return "unlisted";
  };
}

// Whether a difference is the harness's own, in any live request, by how the builds measured its leaf.
function measuredBy(sides: Sides): (entry: DiffEntry) => boolean {
  const { stored, rebuilt } = sides;
  const measure = leafMeasures(sides);

  return (entry) => {
    if (entry.path === PROMPT_TEXT) {
      return matchesShape(rebuilt.prompt.text, stableShape(stored.prompt));
    }
    if (entry.keys[0] === EXEMPLARS) return exemplarValue(entry);
    // Each build stamps its own clock into the first turn's framing (a harness's local time beside the user's
    // text), so a text of it is held to the grammar as an owned leaf is; the fixed text around the token is the
    // check's.
    if (atOrUnder(entry.keys, FIRST_TURN_KEYS)) return grammarOwned(entry, sides.namer);

    const keys = requestOf(entry.keys);
    if (keys === undefined) return false;
    if (
      withinReordered(
        entry.keys.slice(1 + keys.length),
        requestValue(stored, keys),
        requestValue(rebuilt, keys),
      )
    ) {
      return true;
    }
    // A number pair (a creation time in fractional seconds) is judged by its spellings, as the build measured it.
    const before = leafText(entry.before);
    const after = leafText(entry.after);
    if (before === undefined || after === undefined || typeof entry.before !== typeof entry.after) {
      return false;
    }

    const leaf = pathOf(entry.keys.slice(1 + keys.length));

    return leafMeasured(before, after, keys, sides, measure(entry.path), leaf);
  };
}

function rowKey(row: UnstableRow): string {
  return `${row.kind}\n${row.where}`;
}

function gapKey(gap: Gap): string {
  return `${gap.kind}\n${gap.note}`;
}

// The rows of one list that one side alone holds, by key, each at its own index, the rows `own` says are the
// harness's left out: as drift entries under the list's path, the stored side's first.
function oneSided<Row>(
  list: readonly string[],
  stored: readonly Row[],
  rebuilt: readonly Row[],
  key: (row: Row) => string,
  own: (row: Row) => boolean,
): DiffEntry[] {
  const indexed = (rows: readonly Row[]): { row: Row; index: number }[] =>
    rows.map((row, index) => ({ row, index }));
  const grown = (mine: readonly Row[], theirs: readonly Row[]): { row: Row; index: number }[] =>
    differenceBy(indexed(mine), indexed(theirs), (entry) => key(entry.row)).filter(
      (entry) => !own(entry.row),
    );
  const entry = (index: number, before: Row | undefined, after: Row | undefined): DiffEntry => {
    const keys = [...list, index];

    return { keys, path: pathOf(keys), before, after };
  };

  return [
    ...grown(stored, rebuilt).map(({ row, index }) => entry(index, row, undefined)),
    ...grown(rebuilt, stored).map(({ row, index }) => entry(index, undefined, row)),
  ];
}

// The unstable rows one side alone measured whose kind the plug-in's grammar does not name: a variation the
// harness grew, or one verbatim stopped naming. A row both sides hold, whatever each measured there, and a
// one-sided row of a named kind (a variation one build's two runs happened to agree on) are the harness's own.
function rowDrift(
  stored: readonly UnstableRow[],
  rebuilt: readonly UnstableRow[],
  kinds: ReadonlySet<string>,
): DiffEntry[] {
  return oneSided(["gaps", "unstable"], stored, rebuilt, rowKey, (row) => kinds.has(row.kind));
}

// Whether an undeclared-site row one side alone holds names a request leaf either build measured as varying: that
// build's two runs agreed on text the other's did not, so the row is its reading of the harness's own variation.
function atMeasuredLeaf(gap: Gap, leaves: ReadonlySet<string>): boolean {
  const leaf = undeclaredSiteLeaf(gap);
  if (leaf === undefined) return false;

  const rest = requestLeafOf(leaf);

  return rest !== undefined && leaves.has(rest);
}

// The unverified rows one side alone holds, a row that moved quiet; an undeclared-site row at a leaf either build
// measured as varying is that build's own and no drift either.
function unverifiedDrift(sides: Sides): DiffEntry[] {
  const leaves = measuredLeaves(sides);

  return oneSided(
    ["gaps", "unverified"],
    sides.stored.gaps.unverified,
    sides.rebuilt.gaps.unverified,
    gapKey,
    (gap) => atMeasuredLeaf(gap, leaves),
  );
}

/**
 * The drift between the stored profile and a rebuilt one: every difference but the variation either profile
 * measured (a leaf the grammar owned throughout held to `namer`, the rest set aside whole), the leaves the
 * rebuild's two runs disagreed in (`varied`, named by the grammar or not) less the ones it owned, which are judged
 * at their fixed text, the exemplars' values, and the fields expected to differ. The check's business is the
 * prompt, the tools, and the bodies' and exemplars' shape, not where the harness's own variation lands, so a row
 * of a named kind that moved is quiet.
 */
export function profileDrift(
  stored: Profile,
  rebuilt: Profile,
  namer: SpanNamer,
  varied: readonly string[] = [],
): Drift {
  const sides: Sides = { stored, rebuilt, namer, varied };
  const measured = measuredBy(sides);
  const entries = [
    ...structuralDiff(stored, rebuilt, SET_ASIDE).filter((entry) => !measured(entry)),
    ...rowDrift(stored.gaps.unstable, rebuilt.gaps.unstable, new Set(namer.unstableSpan.kinds)),
    ...unverifiedDrift(sides),
  ];

  return { entries, report: renderDiff(entries, OPTIONS) };
}

/**
 * Rebuild the profile and compare it with the stored one, the rebuild's own two-run measurement set aside and a
 * leaf either build's grammar owned throughout held to it.
 *
 * @throws {Error} the rebuild failed
 */
export async function checkProfile(input: CheckInput): Promise<Drift> {
  const { profile, varied } = await measureProfile({
    plugin: input.plugin,
    binary: input.binary,
    model: input.stored.model,
    ...(input.stored.provider === undefined ? {} : { provider: input.stored.provider }),
    fence: input.fence,
    notice: input.notice,
    concurrency: input.concurrency,
  });

  return profileDrift(input.stored, profile, input.plugin, varied);
}
