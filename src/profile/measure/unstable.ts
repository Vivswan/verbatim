// The harness's own run-to-run variation: the spans of the first run's marked prompt that the second run did not
// reproduce (ids, timestamps), and the stable shape left when they are cut out, which a live prompt is matched
// against so that variation inside a span is never counted as mismatch.
//
// A differing string leaf at a path the two runs varied in is the harness's own where the plug-in's grammar owns
// every difference: the one set-aside the build, `request --check`, and `profile check` share. A leaf a rule
// declares is the harness's own with no measured disagreement, since the two runs of one build can stamp the same
// second at every turn (measured on one harness's pinned version in the fence); the declaring rule's grammar owns
// it, a stamped path through the stamps its derived part carries (compare.ts's stampedOwnership).
import { diffWordsWithSpace } from "diff";
import { takeWhile, uniq, uniqBy } from "es-toolkit";
import type { Harness as Plugin } from "../../harnesses/contract/harness/harness.ts";
import type { NamedSpan, Span } from "../../request/records.ts";
import { pathReader } from "../../shared/json.ts";
import type { Prompt, UnstableMessage, UnstableNamer, Variation } from "../store/records.ts";
import { type DiffEntry, pathOf } from "./diff.ts";

/** A lowercase UUID whole, no hex digit running into it or out of it; a harness names its kind by what it ids. */
export const UUID_PATTERN =
  /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/g;

/** An ISO 8601 time with a zone, whole (no digit runs into it or out of it), the `timestamp` row more than one harness prints. */
export const ISO_TIMESTAMP: UnstableRule = {
  pattern: /(?<!\d)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})(?!\d)/g,
  kind: "timestamp",
};

// An index in a printed path, which a leaf pattern spells as `*`; a pattern may open some indices and fix others.
const INDEX = /\[\d+\]/g;
const ANY_INDEX = "[*]";

// The index wildcard as a pattern's component, its own value, so that a key named `*` stays a key.
const ANY = Symbol(ANY_INDEX);

// A leaf pattern as a plug-in declares one: separator-free keys, an index in brackets its number or `*`, opening
// with a key, as a request body is a record.
const LEAF_PATTERN = pathReader<typeof ANY>({
  key: "[^\\s.[\\]]+",
  bracketOpening: false,
  quoted: false,
  any: ANY,
  called: "leaf pattern",
});

// The delimiter around a placement's label where a text's placements are masked; no text spells it.
const MASK = "\u0000";

// The blank line a harness joins two pieces of one text with, which a piece of a declared message sits beside.
const PIECE_SEAM = "\n\n";

/** The label of a session id among a text's placements, beside the slot names. */
const SESSION_LABEL = "session";

/** One component of a leaf pattern: a key, an index, or the index wildcard. */
type Component = string | number | typeof ANY;

/** One place two texts disagree: the span of the first and the span of the second standing there. */
export interface SpanPair {
  readonly first: Span;
  readonly second: Span;
}

/** Where a comparison lifted a piece off one side as the harness's own (`UnstableMessage`): the rule's kind, and the wire path of the message, or of the text the piece was joined to. */
export interface LiftedPlace {
  readonly kind: string;
  readonly path: string;
}

/** A piece a comparison lifted, with the text it stood in and its span there. */
export interface LiftedMessage extends LiftedPlace {
  readonly text: string;
  readonly span: Span;
}

/** A declared piece joined to a text: its span there with the rule's kind, and the text with the piece and its seam cut out. */
export interface JoinedPiece extends NamedSpan {
  readonly cut: string;
}

/**
 * One grammar of a harness's varying text: a global pattern, the GAPS.md kind of what it matches, and the wire
 * leaves (spelled as `unstable_leaves` spell a path, an index as `*`) the harness stamps the token into on every
 * run, which a build keeps unstable without waiting for its two runs to disagree there.
 */
interface GrammarRule {
  readonly pattern: RegExp;
  readonly kind: string;
  readonly leaves?: readonly string[];
}

/**
 * A grammar rule whose declared leaves the derive stamps: it lays each stamp's span on the part it composes
 * (`TextPart.stamps`), and a comparison against a live request owns a difference at such a leaf inside those spans
 * alone, each holding a whole `token` on both sides, the grammar never asked there. The pattern serves the
 * comparisons with no derived request: the build's two runs, and a stored profile against a rebuilt one.
 */
export interface StampedRule extends GrammarRule {
  readonly leaves: readonly string[];
  readonly token: RegExp;
}

/** A rule of a plug-in's grammar: by its pattern alone, or stamped by the derive at its declared leaves. */
export type UnstableRule = GrammarRule | StampedRule;

/** The text two or more texts share at their ends: what every one opens with, and what every one closes with. */
export interface SharedEnds {
  readonly prefix: string;
  readonly suffix: string;
}

/** A prompt with its unstable spans cut out: the pieces every run shares, in order, and whether an end is open. */
export interface StableShape {
  readonly segments: readonly string[];
  readonly openStart: boolean;
  readonly openEnd: boolean;
}

/** A stretch of a text that spells a placement value (a slot value, a session id), by its label. */
export interface PlacementPiece {
  readonly label: string;
  readonly start: number;
  readonly end: number;
}

/** A text with its placements masked, and the live span a span of the masked text stands for. */
interface MaskedText {
  readonly text: string;
  liveSpan(span: Span): Span;
}

interface MaskedPiece {
  readonly maskedStart: number;
  readonly maskedEnd: number;
  readonly liveStart: number;
  readonly liveEnd: number;
}

/** The plug-in's grammar of what varies run to run, the one judge of a difference inside an unstable leaf. */
export type SpanNamer = Pick<Plugin, "unstableSpan">;

/** The paths the two probe runs showed vary, exact or with `*` for an index, and the grammar that settles a difference inside one; the leaves the grammar's rules declare join the paths at every read, each settled by its declaring rules alone. */
export interface UnstableLeaves {
  readonly paths: readonly string[];
  readonly namer: SpanNamer;
}

/** The spans in text order with overlapping and touching ones joined, as bare spans whatever else each carried. */
export function mergedSpans(spans: readonly Span[]): Span[] {
  // merge-ranges takes [start, end] tuples and sorts and widens them in place, so a call would copy every span in
  // and map the tuples back out.
  const out: Span[] = [];

  for (const span of [...spans].sort((a, b) => a.start - b.start || a.end - b.end)) {
    const last = out[out.length - 1];
    if (last !== undefined && span.start <= last.end) {
      out[out.length - 1] = { start: last.start, end: Math.max(last.end, span.end) };
      continue;
    }

    out.push({ start: span.start, end: span.end });
  }

  return out;
}

// Consecutive pairs whose first spans touch are one variation: a substitution is a removal and an insertion at one
// place, and the diff's chunks are contiguous in both texts.
function joined(pairs: readonly SpanPair[]): SpanPair[] {
  const out: SpanPair[] = [];

  for (const pair of pairs) {
    const last = out[out.length - 1];
    if (last !== undefined && pair.first.start <= last.first.end) {
      out[out.length - 1] = {
        first: { start: last.first.start, end: Math.max(last.first.end, pair.first.end) },
        second: { start: last.second.start, end: Math.max(last.second.end, pair.second.end) },
      };
      continue;
    }

    out.push(pair);
  }

  return out;
}

// Texts as code points, so a shared surrogate half is never split off.
// common-prefix compares UTF-16 units: two astral characters under one high surrogate share a lone surrogate there.
function commonPrefix(texts: readonly string[][]): string[] {
  return takeWhile(texts[0] ?? [], (point, at) => texts.every((text) => text[at] === point));
}

/** The prefix and the suffix every text shares, by code point; the two never overlap inside the shortest text, or they would claim its content twice. */
export function sharedEnds(texts: readonly string[]): SharedEnds {
  const points = texts.map((text) => [...text]);
  const prefix = commonPrefix(points);
  const suffix = commonPrefix(points.map((text) => [...text].reverse())).reverse();
  const shortest = Math.min(...points.map((text) => text.length));
  const overlap = Math.max(0, prefix.length + suffix.length - shortest);

  return { prefix: prefix.join(""), suffix: suffix.slice(overlap).join("") };
}

// The diff reads a word whole, while a grammar owns the token inside it: a pair's shared prefix and suffix go, so
// its spans start and end where the characters differ (`msg_01a2c41f` against `msg_01a2c420` leaves `1f` and `20`,
// inside the id).
function differing(pair: SpanPair, first: string, second: string): SpanPair {
  const { prefix, suffix } = sharedEnds([
    first.slice(pair.first.start, pair.first.end),
    second.slice(pair.second.start, pair.second.end),
  ]);

  return {
    first: { start: pair.first.start + prefix.length, end: pair.first.end - suffix.length },
    second: { start: pair.second.start + prefix.length, end: pair.second.end - suffix.length },
  };
}

/**
 * Where `first` and `second` disagree: each place as the span of `first` the second changed or dropped (empty
 * where the second inserted text) with the span of `second` standing there (empty where the second dropped text),
 * each trimmed to the characters that differ. The diff is by word, so two ids that share a character by chance are
 * one place, while the punctuation inside a timestamp stays an anchor.
 *
 * @returns the places in text order
 */
export function variations(first: string, second: string): SpanPair[] {
  const pairs: SpanPair[] = [];
  let at = 0;
  let other = 0;

  for (const change of diffWordsWithSpace(first, second)) {
    const length = change.value.length;
    if (change.added) {
      pairs.push({ first: { start: at, end: at }, second: { start: other, end: other + length } });
      other += length;
      continue;
    }

    if (change.removed) {
      pairs.push({ first: { start: at, end: at + length }, second: { start: other, end: other } });
      at += length;
      continue;
    }

    at += length;
    other += length;
  }

  return joined(pairs).map((pair) => differing(pair, first, second));
}

/**
 * The matches of a global `pattern` in `text`, in order, on a fresh copy of the pattern: a rule's pattern is a
 * shared RegExp, and matchAll starts where a RegExp's lastIndex stands.
 */
export function freshMatches(text: string, pattern: RegExp): IterableIterator<RegExpExecArray> {
  return text.matchAll(new RegExp(pattern.source, pattern.flags));
}

// The match of `pattern` in `text` that holds `span` whole, when one does.
function matchHolding(text: string, pattern: RegExp, span: Span): Span | undefined {
  for (const match of freshMatches(text, pattern)) {
    const start = match.index;
    const end = start + match[0].length;
    if (start <= span.start && span.end <= end) return { start, end };
  }

  return undefined;
}

/**
 * The stretch of the first run's text the first rule owns around a variation, with that rule's kind: the whole
 * timestamp or id where the word diff cut out a fragment, since a derive at another minute varies more of it than
 * the two runs did. A rule owns the variation only when a match of its pattern holds the span on both sides, so
 * text inserted beside a token (a mark after an unchanged timestamp) is nobody's, while text grown inside one is
 * the token's; nothing when no rule owns it.
 *
 * @throws {TypeError} a rule's pattern lacks the global flag
 */
export function spanAround(
  variation: Variation,
  rules: readonly UnstableRule[],
): NamedSpan | undefined {
  for (const rule of rules) {
    const mine = matchHolding(variation.first.text, rule.pattern, variation.first.span);
    if (mine === undefined) continue;
    if (matchHolding(variation.second.text, rule.pattern, variation.second.span) === undefined) {
      continue;
    }

    return { ...mine, kind: rule.kind };
  }

  return undefined;
}

/** The prompt's text between its unstable spans. */
export function stableShape(prompt: Pick<Prompt, "text" | "unstable">): StableShape {
  const segments: string[] = [];
  let from = 0;

  for (const span of prompt.unstable) {
    segments.push(prompt.text.slice(from, span.start));
    from = span.end;
  }
  segments.push(prompt.text.slice(from));

  return {
    segments,
    openStart: prompt.unstable[0]?.start === 0,
    openEnd: prompt.unstable.at(-1)?.end === prompt.text.length,
  };
}

// The first and last segments sit at the text's ends unless that end is open; the ones between are found in
// order, each after the one before it.
function positionOf(text: string, shape: StableShape, index: number, after: number): number {
  const segment = shape.segments[index] ?? "";
  const anchoredStart = index === 0 && !shape.openStart;
  const anchoredEnd = index === shape.segments.length - 1 && !shape.openEnd;

  if (anchoredStart) {
    if (!text.startsWith(segment)) return -1;
    if (anchoredEnd && text.length !== segment.length) return -1;
    return 0;
  }

  if (anchoredEnd) {
    const at = text.length - segment.length;
    return at >= after && text.endsWith(segment) ? at : -1;
  }

  return text.indexOf(segment, after);
}

/**
 * Where each of the shape's segments sits in `text`.
 *
 * @returns one offset per segment, or undefined when the text is not the shape with anything inside its spans
 */
function segmentPositions(text: string, shape: StableShape): number[] | undefined {
  const positions: number[] = [];
  let after = 0;

  for (const [index, segment] of shape.segments.entries()) {
    const at = positionOf(text, shape, index, after);
    if (at === -1) return undefined;

    positions.push(at);
    after = at + segment.length;
  }

  return positions;
}

/** Whether `text` is the shape's segments in order with anything at all inside the spans between them. */
export function matchesShape(text: string, shape: StableShape): boolean {
  return segmentPositions(text, shape) !== undefined;
}

/** A printed path with every index opened to `*`: the pattern a profile keeps for a varying leaf. */
export function leafPattern(path: string): string {
  return path.replaceAll(INDEX, ANY_INDEX);
}

/** Whether a printed path is one of the patterns, each index of the path its own or under a `*`; compiled once. */
export function leafMatcher(patterns: readonly string[]): (path: string) => boolean {
  if (patterns.length === 0) return () => false;

  const sources = patterns.map((pattern) =>
    RegExp.escape(pattern).replaceAll("\\[\\*\\]", "\\[\\d+\\]"),
  );
  const matcher = new RegExp(`^(?:${sources.join("|")})$`);

  return (path) => matcher.test(path);
}

// Whether `keys` are the components or sit under them: a key matched whole, an index its own or any under ANY.
function coveredBy(components: readonly Component[], keys: readonly (string | number)[]): boolean {
  return (
    keys.length >= components.length &&
    components.every((component, index) => {
      const key = keys[index];
      return component === ANY ? typeof key === "number" : key === component;
    })
  );
}

/**
 * Whether a leaf's keys are one of the patterns or sit under one, so `tools` covers `tools[2].description` and
 * `tools[*].name` any index; compiled once. The match is over the keys, so a literal key spelled `tools.extra` or
 * `tools[0]` is outside `tools`. Where `leafMatcher` names a printed leaf exactly, this names a subtree from a
 * plug-in's declaration, held to the grammar.
 *
 * @throws {Error} a pattern is not in the grammar
 */
export function leafCoverage(
  patterns: readonly string[],
): (keys: readonly (string | number)[]) => boolean {
  const compiled = patterns.map(LEAF_PATTERN.keysOf);

  return (keys) => compiled.some((components) => coveredBy(components, keys));
}

/**
 * A plug-in's `unstableSpan` from its rule list: the span and kind `spanAround` finds among the rules, or, given
 * the wire path `at` of the leaf the variation sits in, among the rules declaring that leaf where any does; nothing
 * for a variation no rule holds. The rules' and the messages' kinds beside it, the leaves each rule declares under
 * its kind and its grammar, in rule order, the stamped rules' tokens by kind and leaves, and the messages as given.
 */
export function spanNamer(
  rules: readonly UnstableRule[],
  messages: readonly UnstableMessage[] = [],
): UnstableNamer {
  const declaring = rules.map((rule) => ({ rule, matches: leafMatcher(rule.leaves ?? []) }));
  const name = (variation: Variation, at?: string): NamedSpan | undefined => {
    const owners = at === undefined ? [] : declaring.filter((entry) => entry.matches(at));

    return spanAround(variation, owners.length === 0 ? rules : owners.map((entry) => entry.rule));
  };
  const leaves = rules.flatMap((rule) =>
    (rule.leaves ?? []).map((path) => ({
      path,
      kind: rule.kind,
      grammar: String(rule.pattern),
      ...("token" in rule ? { token: String(rule.token) } : {}),
    })),
  );
  const stamped = rules.filter((rule): rule is StampedRule => "token" in rule);

  return Object.assign(name, {
    kinds: [...rules.map((rule) => rule.kind), ...messages.map((message) => message.kind)],
    leaves: uniqBy(leaves, (leaf) => `${leaf.grammar}\n${leaf.token ?? ""}\n${leaf.path}`),
    tokenOf: (kind: string) => stamped.find((rule) => rule.kind === kind)?.token,
    stampedLeaves: uniq(stamped.flatMap((rule) => rule.leaves)),
    messages,
  });
}

// A pattern's flags less the global and sticky ones, which a single anchored or sticky test sets itself.
function plainFlags(pattern: RegExp): string {
  return pattern.flags.replaceAll("g", "").replaceAll("y", "");
}

// `pattern` held to a whole text.
function anchored(pattern: RegExp): RegExp {
  return new RegExp(`^(?:${pattern.source})$`, plainFlags(pattern));
}

/** The first of `messages` under `role` whose pattern matches `text` whole: what a message of that role carrying that text alone is; nothing where none does. */
export function wholeMessage(
  messages: readonly UnstableMessage[],
  role: string,
  text: string,
): UnstableMessage | undefined {
  return messages.find((rule) => rule.role === role && anchored(rule.pattern).test(text));
}

// `text` with `span` cut out along with the seam before it, else the seam after it; nothing where no seam touches it.
function cutAtSeam(text: string, span: Span): string | undefined {
  const before = span.start - PIECE_SEAM.length;
  if (before >= 0 && text.startsWith(PIECE_SEAM, before)) {
    return text.slice(0, before) + text.slice(span.end);
  }

  if (text.startsWith(PIECE_SEAM, span.end)) {
    return text.slice(0, span.start) + text.slice(span.end + PIECE_SEAM.length);
  }

  return undefined;
}

/**
 * Where `text`, of a message under `role`, is `base` with a piece of one of `messages` joined at a blank-line seam,
 * before or after it: that piece's span in `text` with the rule's kind and the text less the piece and its seam,
 * the first match in rule and text order whose cut reads as `base` under `same` (equal, or apart inside tokens the
 * grammar owns); nothing where none does.
 */
export function joinedPiece(
  messages: readonly UnstableMessage[],
  role: string,
  base: string,
  text: string,
  same: (base: string, cut: string) => boolean = (mine, theirs) => mine === theirs,
): JoinedPiece | undefined {
  for (const rule of messages) {
    if (rule.role !== role) continue;

    for (const match of freshMatches(text, rule.pattern)) {
      const span = { start: match.index, end: match.index + match[0].length };
      const cut = cutAtSeam(text, span);
      if (cut !== undefined && same(base, cut)) return { ...span, kind: rule.kind, cut };
    }
  }

  return undefined;
}

/**
 * Whether `live` differs from `derived` inside the derive's stamps alone: equal outside them, and inside each stamp
 * a whole token of its kind on both sides, the live one read where the text before it ends, whatever its length.
 * Nothing is held without a stamp, by a stamp of a kind no rule tokens, or by stamps out of order.
 */
export function heldByStamps(
  derived: string,
  live: string,
  stamps: readonly NamedSpan[],
  tokenOf: (kind: string) => RegExp | undefined,
): boolean {
  if (stamps.length === 0) return false;

  let from = 0;
  let at = 0;
  for (const stamp of stamps) {
    const token = tokenOf(stamp.kind);
    if (token === undefined || stamp.start < from || stamp.end < stamp.start) return false;
    if (stamp.end > derived.length) return false;
    const between = derived.slice(from, stamp.start);
    if (!live.startsWith(between, at)) return false;
    at += between.length;
    if (!anchored(token).test(derived.slice(stamp.start, stamp.end))) return false;
    const ahead = new RegExp(token.source, `${plainFlags(token)}y`);
    ahead.lastIndex = at;
    const held = ahead.exec(live);
    if (held === null) return false;
    at += held[0].length;
    from = stamp.end;
  }

  return derived.slice(from) === live.slice(at);
}

/** The wire leaves a plug-in's rules declare, by path, each once in rule order: what every comparison reads beside the leaves a build measured. */
export function declaredPaths(namer: SpanNamer): string[] {
  return uniq(namer.unstableSpan.leaves.map((leaf) => leaf.path));
}

/**
 * The kinds the grammar names at every place two texts disagree, given as spans of both, each kind once in text
 * order, among the rules declaring the leaf at the wire path `at` where one is given and any does; nothing when some
 * place is no token the grammar owns on both sides.
 */
export function ownedKinds(
  reference: string,
  live: string,
  pairs: readonly SpanPair[],
  namer: SpanNamer,
  at?: string,
): string[] | undefined {
  const kinds = new Set<string>();
  for (const pair of pairs) {
    const named = namer.unstableSpan(
      { first: { text: reference, span: pair.first }, second: { text: live, span: pair.second } },
      at,
    );
    if (named === undefined) return undefined;

    kinds.add(named.kind);
  }

  return [...kinds];
}

/** Whether every place two texts disagree, given as spans of both, is a token the grammar owns on both sides, among the rules declaring the leaf at the wire path `at` where one is given and any does. */
export function ownedThroughout(
  reference: string,
  live: string,
  pairs: readonly SpanPair[],
  namer: SpanNamer,
  at?: string,
): boolean {
  return ownedKinds(reference, live, pairs, namer, at) !== undefined;
}

/** The text a wire leaf is judged by: a string as it is, a number as its decimal spelling; any other value is no leaf. */
export function leafText(value: unknown): string | undefined {
  if (typeof value === "string") return value;

  return typeof value === "number" ? String(value) : undefined;
}

// The record a leaf sits in, as a path: what a number leaf is judged beside.
function recordOf(entry: DiffEntry): string {
  return pathOf(entry.keys.slice(0, -1));
}

/**
 * Whether a differing leaf is the grammar's own: two strings, or two numbers by their spellings, that differ only
 * in tokens the grammar owns on both sides, among the rules declaring the leaf at `at` where it is given and any
 * does. A difference of shape never is, and the diff shows it. Each caller decides which paths, and which kinds of
 * leaf, it asks about.
 */
export function grammarOwned(entry: DiffEntry, namer: SpanNamer, at?: string): boolean {
  const before = leafText(entry.before);
  const after = leafText(entry.after);
  if (before === undefined || after === undefined || typeof entry.before !== typeof entry.after) {
    return false;
  }

  return ownedThroughout(before, after, variations(before, after), namer, at);
}

/**
 * Whether a differing leaf, among `entries` (the whole diff), is the harness's own variation: the grammar's own
 * at a path the runs showed vary, or at one the grammar's rules declare, which its declaring rules alone own. A
 * number varies as the harness's own only in a record whose text the harness also varied (the id minted beside a
 * fresh item's creation time); a record's number that changes alone is drift, a stored stamp rewritten. A leaf a
 * stamped rule declares is never the grammar's here: the derive's stamps settle it (`compareRequests`).
 */
export function ownedVariation(
  unstable: UnstableLeaves,
  entries: readonly DiffEntry[],
): (entry: DiffEntry) => boolean {
  const matchesLeaf = leafMatcher([...unstable.paths, ...declaredPaths(unstable.namer)]);
  const atStamped = leafMatcher(unstable.namer.unstableSpan.stampedLeaves);
  const ownedText = (entry: DiffEntry): boolean =>
    !atStamped(entry.path) &&
    matchesLeaf(entry.path) &&
    grammarOwned(entry, unstable.namer, entry.path);
  const minted = new Set(
    entries.filter((entry) => typeof entry.before === "string" && ownedText(entry)).map(recordOf),
  );

  return (entry) =>
    ownedText(entry) && (typeof entry.before !== "number" || minted.has(recordOf(entry)));
}

/** Every offset at which `needle` occurs in `text`, overlapping ones included; none for an empty needle. */
// Hand-written over @slnknrr/str-ez indexOfAll: it refuses the empty needle this answers with no offsets, and it is
// one author's package carrying a second of theirs.
export function occurrences(text: string, needle: string): number[] {
  if (needle === "") return [];

  const found: number[] = [];
  for (let at = text.indexOf(needle); at !== -1; at = text.indexOf(needle, at + 1)) found.push(at);

  return found;
}

/**
 * The shape of a piece of text that sits at prompt offset `at` (before the prompt's start when negative): the
 * piece's own text, with the prompt's spans that overlap it, or are insertion points inside it or at an edge,
 * mapped onto it. Whatever lies outside the prompt has no span and must match exactly.
 */
export function pieceShape(
  piece: string,
  at: number,
  prompt: Pick<Prompt, "text" | "unstable">,
): StableShape {
  const end = at + piece.length;
  const unstable = prompt.unstable
    .filter(
      (span) =>
        (span.start < end && span.end > at) ||
        (span.start === span.end && span.start >= at && span.start <= end),
    )
    .map((span) => ({ start: Math.max(span.start, at) - at, end: Math.min(span.end, end) - at }));

  return stableShape({ text: piece, unstable });
}

// Each placement becomes a stand-in of its label alone, the same on both sides whatever the value, so the diff
// never reads a placement as variation; a brace word the text itself spells stays as it is, since nothing is
// filled back. A span edge inside a stand-in (two sides printing different values at one place) opens to the
// whole value.
function masked(text: string, placements: readonly PlacementPiece[]): MaskedText {
  const pieces: MaskedPiece[] = [];
  let out = "";
  let from = 0;
  for (const placement of placements) {
    out += text.slice(from, placement.start);
    const standIn = `${MASK}${placement.label}${MASK}`;
    pieces.push({
      maskedStart: out.length,
      maskedEnd: out.length + standIn.length,
      liveStart: placement.start,
      liveEnd: placement.end,
    });
    out += standIn;
    from = placement.end;
  }
  out += text.slice(from);

  const toLive = (offset: number, edge: "start" | "end"): number => {
    let shift = 0;
    for (const piece of pieces) {
      if (offset <= piece.maskedStart) break;
      if (offset < piece.maskedEnd) return edge === "start" ? piece.liveStart : piece.liveEnd;
      shift = piece.liveEnd - piece.maskedEnd;
    }

    return offset + shift;
  };

  return {
    text: out,
    liveSpan: (span) => ({ start: toLive(span.start, "start"), end: toLive(span.end, "end") }),
  };
}

/** Every occurrence of a session id in a text, as disjoint placements in text order, the earlier kept where two overlap; none for an empty id. */
export function sessionPlacements(text: string, id: string): PlacementPiece[] {
  const pieces: PlacementPiece[] = [];
  for (const at of occurrences(text, id)) {
    const last = pieces.at(-1);
    if (last !== undefined && at < last.end) continue;

    pieces.push({ label: SESSION_LABEL, start: at, end: at + id.length });
  }

  return pieces;
}

/**
 * Where two texts disagree once each one's placements (in text order, disjoint) are masked, as spans of both live
 * texts: a path or an id a text carries is a placement, not variation. None where the masked texts agree.
 */
export function placedVariations(
  mine: string,
  theirs: string,
  minePlaces: readonly PlacementPiece[],
  theirPlaces: readonly PlacementPiece[],
): SpanPair[] {
  const ours = masked(mine, minePlaces);
  const other = masked(theirs, theirPlaces);
  if (ours.text === other.text) return [];

  return variations(ours.text, other.text).map((pair) => ({
    first: ours.liveSpan(pair.first),
    second: other.liveSpan(pair.second),
  }));
}
