// The two-run diff is what keeps a harness's own ids and timestamps out of the open gaps: a span missed would turn
// derived off for every version, a span too wide would let a real prompt change pass as noise, and a shape match
// that ignored the anchored ends would accept a prompt with extra text around it.
import { expect, test } from "bun:test";
import {
  matchesShape,
  spanAround,
  spanNamer,
  stableShape,
  variations,
} from "../../../src/profile/measure/unstable.ts";
import type { Variation } from "../../../src/profile/store/records.ts";

const SPANS: readonly [name: string, first: string, second: string, spans: [number, number][]][] = [
  ["identical runs", "same text", "same text", []],
  ["one id of equal length", "id: abc123 end", "id: xyz789 end", [[4, 10]]],
  [
    "a timestamp that grew, its colon an anchor",
    "at 9:59 now",
    "at 10:00 now",
    [
      [3, 4],
      [5, 7],
    ],
  ],
  ["two ids that share a character by chance, one span", "id abc123 x", "id xbc789 x", [[3, 9]]],
  ["text only the second run has", "a b", "a X b", [[2, 2]]],
  ["a span inside the first word", "run-1 says hi", "run-2 says hi", [[4, 5]]],
  ["text inserted before the start", "fixed", "extra fixed", [[0, 0]]],
  ["text inserted after the end", "fixed", "fixed extra", [[5, 5]]],
  [
    "two spans, kept apart",
    "x=1 y=2",
    "x=9 y=8",
    [
      [2, 3],
      [6, 7],
    ],
  ],
];

test.each(SPANS)("%s", (_name, first, second, spans) => {
  expect(variations(first, second).map((pair) => pair.first)).toEqual(
    spans.map(([start, end]) => ({ start, end })),
  );
});

test("each place carries the second text's span too: a substitution's new text, an insertion's inserted text, nothing for a drop", () => {
  expect(variations("at 10:00:07 the run", "at 10:00:12 the run")).toEqual([
    { first: { start: 9, end: 11 }, second: { start: 9, end: 11 } },
  ]);
  expect(variations("at 10:00:07 the run", "at 10:00:07! the run")).toEqual([
    { first: { start: 11, end: 11 }, second: { start: 11, end: 12 } },
  ]);
  expect(variations("at 10:00:07 the run", "at the run")).toEqual([
    { first: { start: 3, end: 12 }, second: { start: 3, end: 3 } },
  ]);
});

test.each([
  ["the same text", "id: abc end", true],
  ["another id, longer", "id: abcdef end", true],
  ["an empty id", "id:  end", true],
  ["an id that itself contains the closing anchor", "id: abc end xyz end", true],
  ["a changed anchor", "id: abc END", false],
  ["text before the anchored start", "x id: abc end", false],
  ["text after the anchored end", "id: abc end x", false],
])("a closed shape against %s", (_name, text, matches) => {
  const shape = stableShape({ text: "id: abc end", unstable: [{ start: 4, end: 7 }] });

  expect(matchesShape(text, shape)).toBe(matches);
});

test("an open shape accepts anything beyond its ends and a shape with no spans accepts only itself", () => {
  const open = stableShape({
    text: "abc end abc",
    unstable: [
      { start: 0, end: 3 },
      { start: 8, end: 11 },
    ],
  });
  const exact = stableShape({ text: "fixed", unstable: [] });

  expect(matchesShape("zzz end zzzzz", open)).toBe(true);
  expect(matchesShape(" end ", open)).toBe(true);
  expect(matchesShape("zzz END zzz", open)).toBe(false);
  expect(matchesShape("fixed", exact)).toBe(true);
  expect(matchesShape("fixed.", exact)).toBe(false);
});

const TIMESTAMP = { pattern: /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, kind: "timestamp" };
const RULES = [
  { pattern: /a\d/g, kind: "first" },
  { pattern: /[ab]\d/g, kind: "second" },
  TIMESTAMP,
];
const STAMPED = "at 2026-03-04T09:00:07.000Z the run";

function vary(first: string, second: string): Variation {
  const [pair] = variations(first, second);
  if (pair === undefined) throw new Error("the two texts do not differ");

  return { first: { text: first, span: pair.first }, second: { text: second, span: pair.second } };
}

// A rule owns a place only when its match holds the span on both sides: the word diff cuts a span out of a
// timestamp at its punctuation, so the token around it is named with its extent; an earlier rule wins; text
// inserted beside an unchanged token (a mark after it, a word before the next) is nobody's, since the token itself
// did not vary, while a genuinely different timestamp is still the whole token.
test.each([
  {
    case: "the seconds changed inside the timestamp",
    second: "at 2026-03-04T09:00:12.000Z the run",
    named: { start: 3, end: 27, kind: "timestamp" },
  },
  {
    case: "a mark inserted right after an unchanged timestamp",
    second: "at 2026-03-04T09:00:07.000Z! the run",
    named: undefined,
  },
  {
    case: "a word inserted after an unchanged timestamp",
    second: "at 2026-03-04T09:00:07.000Z extra the run",
    named: undefined,
  },
  { case: "a timestamp the second run dropped", second: "at the run", named: undefined },
  {
    case: "a place outside every match",
    second: "at 2026-03-04T09:00:07.000Z THE run",
    named: undefined,
  },
])("spanAround: $case", ({ second, named }) => {
  expect(spanAround(vary(STAMPED, second), RULES)).toEqual(named);
});

test("a rule's shared pattern names the token whatever lastIndex a search elsewhere left on it", () => {
  TIMESTAMP.pattern.lastIndex = 10;

  expect(spanAround(vary(STAMPED, "at 2026-03-04T09:00:12.000Z the run"), RULES)).toEqual({
    start: 3,
    end: 27,
    kind: "timestamp",
  });
});

test("the earlier rule wins where two hold the place", () => {
  expect(spanAround(vary("ids a1 and b2", "ids a3 and b2"), RULES)).toEqual({
    start: 4,
    end: 6,
    kind: "first",
  });
});

test("the namer refuses a place no rule owns, quoting both runs' slices, the inserted text included", () => {
  const name = spanNamer(RULES);

  expect(() => name(vary(STAMPED, "at 2026-03-04T09:00:07.000Z extra the run"))).toThrow(
    'the text varied between two runs: "" became "extra ", which no rule names',
  );
});
