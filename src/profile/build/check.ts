// `profile check`: the stored profile against one rebuilt, diffed through the set-aside the build uses, so a body
// leaf either build measured as varying past its grammar is not drift, one the grammar owned throughout is held to
// the grammar, a message's blocks in another order are the harness's own, each body's own session is a placement,
// a body that carries the prompt is judged by the prompt's spans, an exemplar is held to its shape, and the first
// turn's framing is held to the grammar. The build time, the binary path, and the sessions are each build's own
// and expected; every other difference is drift.

import { difference } from "es-toolkit";
import { atOrUnder } from "../../harnesses/contract/paths.ts";
import type { Binary, Harness as Plugin } from "../../harnesses/contract/records.ts";
import { BLOCK_SEPARATOR } from "../../request/records.ts";
import type { FenceChoice } from "../../sandbox/fence/select/records.ts";
import { type DiffEntry, pathOf, renderDiff, structuralDiff } from "../measure/diff.ts";
import {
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
  type BodySessions,
  FIRST_TURN_KEYS,
  type Profile,
  type Prompt,
  type UnstableRow,
} from "../store/records.ts";
import { measureProfile, withinReordered } from "./build.ts";

// Not diffed: identity by construction, and the measurement itself, which the rules below read.
const SET_ASIDE: readonly (readonly string[])[] = [
  ["built_at"],
  ["binary"],
  ["sessions"],
  ["unstable_leaves"],
  ["owned_leaves"],
  ["gaps", "unstable"],
];
const OPTIONS = { labels: { before: "stored", after: "rebuilt" } } as const;

// The two live bodies, under `request`, each with the session it continued under `sessions`.
const BODIES = ["turn", "compact"] as const satisfies readonly (keyof BodySessions)[];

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
  readonly env: Readonly<Record<string, string | undefined>>;
}

/** The two profiles a check compares, the grammar an owned leaf is held to, and the wire leaves the rebuild's two runs disagreed in, named by the grammar or not. */
interface Sides {
  readonly stored: Profile;
  readonly rebuilt: Profile;
  readonly namer: SpanNamer;
  readonly varied: readonly string[];
}

/** How the builds' lists measure a body leaf: varying past the grammar in one (set aside whole), under the grammar alone (held to it), or in no list (a stored build keeps no list of the leaves no rule named; the rebuild's runs show them). */
type LeafMeasure = "unowned" | "owned" | "unlisted";

// The body an entry's path sits under, if any.
function bodyOf(path: string): keyof BodySessions | undefined {
  return BODIES.find((body) => path.startsWith(`request.${body}.`));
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

// Whether a body leaf's difference is the harness's own: a leaf a build measured as varying past its grammar,
// whatever stands there (a per-home id the derive reads back, which no grammar names); else one that reads the
// same with each side's own session masked, as the build read it; else, at a leaf a build measured as the grammar's
// own throughout, a difference the grammar owns on both sides, the fixed text around the token judged; else a copy
// of the prompt.
function leafMeasured(
  before: string,
  after: string,
  body: keyof BodySessions,
  sides: Sides,
  measure: LeafMeasure,
): boolean {
  if (measure === "unowned") return true;

  const pairs = placedVariations(
    before,
    after,
    sessionPlacements(before, sides.stored.sessions[body] ?? ""),
    sessionPlacements(after, sides.rebuilt.sessions[body] ?? ""),
  );
  if (pairs.length === 0) return true;
  if (measure === "owned" && ownedThroughout(before, after, pairs, sides.namer)) return true;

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

// The leaves under both bodies, as the lists spell a leaf once for either.
function bodyPaths(leaves: readonly string[]): string[] {
  return BODIES.flatMap((body) => leaves.map((leaf) => `request.${body}.${leaf}`));
}

// How a body leaf was measured, by the builds' lists: one build's two runs may agree where another's did not, so a
// leaf either side measured is measured, and one side's unowned reading sets the leaf aside whatever the other owned.
function leafMeasures(sides: Sides): (path: string) => LeafMeasure {
  const { stored, rebuilt, varied } = sides;
  const unowned = leafMatcher(
    bodyPaths([...unownedLeaves(stored), ...unownedLeaves(rebuilt, varied)]),
  );
  const owned = leafMatcher(bodyPaths([...stored.owned_leaves, ...rebuilt.owned_leaves]));

  return (path) => {
    if (unowned(path)) return "unowned";
    if (owned(path)) return "owned";

    return "unlisted";
  };
}

// Whether a difference is the harness's own, in both bodies, by how the builds measured its leaf.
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

    const body = bodyOf(entry.path);
    if (body === undefined) return false;
    if (withinReordered(entry.keys.slice(2), stored.request[body], rebuilt.request[body])) {
      return true;
    }
    // A number pair (a creation time in fractional seconds) is judged by its spellings, as the build measured it.
    const before = leafText(entry.before);
    const after = leafText(entry.after);
    if (before === undefined || after === undefined || typeof entry.before !== typeof entry.after) {
      return false;
    }

    return leafMeasured(before, after, body, sides, measure(entry.path));
  };
}

function rowKey(row: UnstableRow): string {
  return `${row.kind}\n${row.where}`;
}

function rowEntry(
  index: number,
  before: UnstableRow | undefined,
  after: UnstableRow | undefined,
): DiffEntry {
  const keys = ["gaps", "unstable", index];

  return { keys, path: pathOf(keys), before, after };
}

// The unstable rows one side alone measured whose kind the plug-in's grammar does not name: a variation the
// harness grew, or one verbatim stopped naming. A row both sides hold, whatever each measured there, and a
// one-sided row of a named kind (a variation one build's two runs happened to agree on) are the harness's own.
function rowDrift(
  stored: readonly UnstableRow[],
  rebuilt: readonly UnstableRow[],
  kinds: ReadonlySet<string>,
): DiffEntry[] {
  const mine = new Set(stored.map(rowKey));
  const theirs = new Set(rebuilt.map(rowKey));
  const grown = (row: UnstableRow, other: ReadonlySet<string>): boolean =>
    !other.has(rowKey(row)) && !kinds.has(row.kind);

  return [
    ...stored.flatMap((row, index) =>
      grown(row, theirs) ? [rowEntry(index, row, undefined)] : [],
    ),
    ...rebuilt.flatMap((row, index) => (grown(row, mine) ? [rowEntry(index, undefined, row)] : [])),
  ];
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
  const measured = measuredBy({ stored, rebuilt, namer, varied });
  const entries = [
    ...structuralDiff(stored, rebuilt, SET_ASIDE).filter((entry) => !measured(entry)),
    ...rowDrift(stored.gaps.unstable, rebuilt.gaps.unstable, new Set(namer.unstableSpan.kinds)),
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
    env: input.env,
  });

  return profileDrift(input.stored, profile, input.plugin, varied);
}
