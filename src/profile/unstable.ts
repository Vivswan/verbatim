// The harness's own run-to-run variation: the spans of the first run's marked prompt that the second run did not
// reproduce (ids, timestamps), and the stable shape left when they are cut out, which a live prompt is matched
// against so that variation inside a span is never counted as mismatch.
import { diffWordsWithSpace } from "diff";
import type { Prompt, Span } from "./records.ts";

/** A prompt with its unstable spans cut out: the pieces every run shares, in order, and whether an end is open. */
export interface StableShape {
  readonly segments: readonly string[];
  readonly openStart: boolean;
  readonly openEnd: boolean;
}

function merged(spans: readonly Span[]): Span[] {
  const out: Span[] = [];

  for (const span of spans) {
    const last = out[out.length - 1];
    if (last !== undefined && span.start <= last.end) {
      out[out.length - 1] = { start: last.start, end: Math.max(last.end, span.end) };
      continue;
    }

    out.push(span);
  }

  return out;
}

/**
 * The spans of `first` that `second` changed or dropped, plus a zero-length span where `second` inserted text.
 * The diff is by word, so two ids that share a character by chance are one span, while the punctuation inside a
 * timestamp stays an anchor.
 *
 * @returns spans in text order, adjacent ones merged
 */
export function unstableSpans(first: string, second: string): Span[] {
  const spans: Span[] = [];
  let offset = 0;

  for (const change of diffWordsWithSpace(first, second)) {
    if (change.added) {
      spans.push({ start: offset, end: offset });
      continue;
    }

    if (change.removed) spans.push({ start: offset, end: offset + change.value.length });
    offset += change.value.length;
  }

  return merged(spans);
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
