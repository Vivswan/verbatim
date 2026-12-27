// The two-run diff is what keeps a harness's own ids and timestamps out of the open gaps: a span missed would turn
// derived off for every version, a span too wide would let a real prompt change pass as noise, and a shape match
// that ignored the anchored ends would accept a prompt with extra text around it.
import { expect, test } from "bun:test";
import { matchesShape, stableShape, unstableSpans } from "../../src/profile/unstable.ts";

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
  expect(unstableSpans(first, second)).toEqual(spans.map(([start, end]) => ({ start, end })));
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
