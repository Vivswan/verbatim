// The harness's own run-to-run variation: the spans of the first run's marked prompt that the second run did not
// reproduce (ids, timestamps), and the stable shape left when they are cut out, which a live prompt is matched
// against so that variation inside a span is never counted as mismatch.
import { diffWordsWithSpace } from "diff";
import type { NamedSpan, Prompt, Span, Variation } from "../store/records.ts";

/** A lowercase UUID whole, no hex digit running into it or out of it; a harness names its kind by what it ids. */
export const UUID_PATTERN =
  /(?<![0-9a-f])[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?![0-9a-f])/g;

/** An ISO 8601 time with a zone, whole (no digit runs into it or out of it), the `timestamp` row more than one harness prints. */
export const ISO_TIMESTAMP: UnstableRule = {
  pattern: /(?<!\d)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})(?!\d)/g,
  kind: "timestamp",
};

/** One place two texts disagree: the span of the first and the span of the second standing there. */
export interface SpanPair {
  readonly first: Span;
  readonly second: Span;
}

/** One grammar of a harness's varying text: a global pattern, and the GAPS.md kind of what it matches. */
export interface UnstableRule {
  readonly pattern: RegExp;
  readonly kind: string;
}

/** A prompt with its unstable spans cut out: the pieces every run shares, in order, and whether an end is open. */
export interface StableShape {
  readonly segments: readonly string[];
  readonly openStart: boolean;
  readonly openEnd: boolean;
}

/** The spans in text order with overlapping and touching ones joined, as bare spans whatever else each carried. */
export function mergedSpans(spans: readonly Span[]): Span[] {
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

/**
 * Where `first` and `second` disagree: each place as the span of `first` the second changed or dropped (empty
 * where the second inserted text) with the span of `second` standing there (empty where the second dropped text).
 * The diff is by word, so two ids that share a character by chance are one place, while the punctuation inside a
 * timestamp stays an anchor.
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

  return joined(pairs);
}

// The match of `pattern` in `text` that holds `span` whole, when one does. A rule's pattern is a shared global
// RegExp, and matchAll starts where a RegExp's lastIndex stands, so the search runs on a fresh copy.
function matchHolding(text: string, pattern: RegExp, span: Span): Span | undefined {
  for (const match of text.matchAll(new RegExp(pattern.source, pattern.flags))) {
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

function sliceOf(varied: Variation["first"]): string {
  return JSON.stringify(varied.text.slice(varied.span.start, varied.span.end));
}

/**
 * A plug-in's `unstableSpan` from its rule list: the span and kind `spanAround` finds, or a refusal quoting both
 * runs' slices, since a variation no grammar holds is a finding and not a profile row.
 */
export function spanNamer(rules: readonly UnstableRule[]): (variation: Variation) => NamedSpan {
  return (variation) => {
    const named = spanAround(variation, rules);
    if (named === undefined) {
      throw new Error(
        `the text varied between two runs: ${sliceOf(variation.first)} became ${sliceOf(variation.second)}, which no rule names`,
      );
    }

    return named;
  };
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
export function segmentPositions(text: string, shape: StableShape): number[] | undefined {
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
