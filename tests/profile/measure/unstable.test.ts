// The two-run diff is what keeps a harness's own ids and timestamps out of the open gaps: a span missed would turn
// derived off for every version, a span too wide would let a real prompt change pass as noise, and a shape match
// that ignored the anchored ends would accept a prompt with extra text around it.
import { expect, setDefaultTimeout, test } from "bun:test";
import { type DiffEntry, structuralDiff } from "../../../src/profile/measure/diff.ts";
import {
  heldByStamps,
  ISO_TIMESTAMP,
  joinedPiece,
  leafCoverage,
  matchesShape,
  ownedThroughout,
  ownedVariation,
  spanAround,
  spanNamer,
  stableShape,
  UUID_PATTERN,
  variations,
  wholeMessage,
} from "../../../src/profile/measure/unstable.ts";
import type { UnstableMessage } from "../../../src/profile/store/records.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { vary } from "../../helpers/profile/variation.ts";

setDefaultTimeout(STORE_CAP);

/** The diff entry at `path`, which the case must hold. */
function entryAt(entries: readonly DiffEntry[], path: string): DiffEntry {
  const found = entries.find((entry) => entry.path === path);
  if (found === undefined) throw new Error(`no entry at ${path}`);

  return found;
}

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

test("the namer answers nothing for a place no rule owns, the inserted text included", () => {
  const name = spanNamer(RULES);

  expect(name(vary(STAMPED, "at 2026-03-04T09:00:07.000Z extra the run"))).toBeUndefined();
});

// A creation time is a number leaf: a number pair at a measured path is judged by its spellings, and owned only
// beside an owned string leaf of its record (the id minted with it); a record whose number alone changed is a stored
// stamp rewritten, drift. A string against a number is a difference of shape, and an unmeasured path is nobody's.
test("a number pair at a measured path is owned by its spellings beside its record's minted id; alone in its record, against a string, or at an unmeasured path, it is not", () => {
  const grammar = spanNamer([
    { pattern: /^\d+(?:\.\d+)?$/g, kind: "seconds" },
    { pattern: UUID_PATTERN, kind: "id" },
  ]);
  // Four records: a number at an unmeasured path, a fresh item (its id minted beside its stamp), a stored item
  // whose stamp alone changed, and a stamp against a string.
  const body = (clock: number, suffix: string, stored: number, shape: number | string) => ({
    input: [
      { id: clock },
      {
        passthrough: {
          turn_id: `01a2c41f-0000-7000-8000-00000000000${suffix}`,
          create_time: clock,
        },
      },
      { passthrough: { create_time: stored } },
      { passthrough: { create_time: shape } },
    ],
  });
  const entries = structuralDiff(
    body(1798603765.1653333, "1", 1772643600.5, 1798603765.1653333),
    body(1798603771.5691824, "2", 1772643601.5, "1798603771.5691824"),
  );
  const owned = ownedVariation(
    {
      paths: ["input[*].passthrough.create_time", "input[*].passthrough.turn_id"],
      namer: { unstableSpan: grammar },
    },
    entries,
  );

  expect(owned(entryAt(entries, "input[1].passthrough.turn_id"))).toBe(true);
  expect(owned(entryAt(entries, "input[1].passthrough.create_time"))).toBe(true);
  expect(owned(entryAt(entries, "input[2].passthrough.create_time"))).toBe(false);
  expect(owned(entryAt(entries, "input[3].passthrough.create_time"))).toBe(false);
  expect(owned(entryAt(entries, "input[0].id"))).toBe(false);
});

// A v7 id's first group is the top 32 bits of its millisecond clock, so two ids minted 65,536 ms apart differ there,
// and the word diff reads that group with the `msg_` before it as one word, which no bare-id rule holds: a codex
// build read inexact on such a turn by the clock. The pair is trimmed to the characters that differ, inside the id.
test("a pair is trimmed to its differing characters, so an id whose first group changed under a prefix is owned by the bare id's rule; the same-window pair is the control, a prefix with no id behind it is not owned", () => {
  const minted = { unstableSpan: spanNamer([{ pattern: UUID_PATTERN, kind: "id" }]) };
  const first = "item msg_01a2c41f-0000-7000-8000-000000000001 sent";
  const across = "item msg_01a2c420-0000-7000-8000-000000000002 sent";
  const within = "item msg_01a2c41f-0000-7000-8000-000000000002 sent";
  const bare = ["item msg_x1 sent", "item msg_x2 sent"] as const;

  expect(variations(first, across)).toEqual([
    { first: { start: 15, end: 17 }, second: { start: 15, end: 17 } },
    { first: { start: 44, end: 45 }, second: { start: 44, end: 45 } },
  ]);
  expect(ownedThroughout(first, across, variations(first, across), minted)).toBe(true);
  expect(ownedThroughout(first, within, variations(first, within), minted)).toBe(true);
  expect(ownedThroughout(...bare, variations(...bare), minted)).toBe(false);
  // By code point: a changed emoji is one place two units wide, never a shared surrogate half and a differing one.
  expect(variations("a \u{1F600} b", "a \u{1F601} b")).toEqual([
    { first: { start: 2, end: 4 }, second: { start: 2, end: 4 } },
  ]);
});

// Each of these would class drift as the home's: a pattern taking a longer key by prefix (`tools` taking `tools2`);
// a match over the printed path, where a literal key spelling a dot or an index (`tools.extra`, `tools[0]`) prints
// like a nested one; a key named `*` read as the index wildcard, which only `[*]` is. A declaration outside the
// grammar would cover nothing in silence: a request body is a record, so a pattern opens with a key, never an index.
test.each([
  ["tools", ["tools"], true],
  ["tools", ["tools", 2, "description"], true],
  ["tools", ["tools2"], false],
  ["tools", ["tool"], false],
  ["tools", ["tools.extra"], false],
  ["tools", ["tools[0]"], false],
  ["tools", ["tools_extra"], false],
  ["tools[*].name", ["tools", 12, "name"], true],
  ["tools[*].name", ["tools", 12, "description"], false],
  ["tools[*].name", ["tools", "12", "name"], false],
  ["tools[0]", ["tools", 0, "input_schema", "properties"], true],
  ["tools[0]", ["tools", 10], false],
  ["properties.*", ["properties", "*"], true],
  ["properties.*", ["properties", 0], false],
  ["properties[*]", ["properties", "*"], false],
  ["metadata.user_id", ["metadata", "user_id"], true],
  ["metadata.user_id", ["metadata", "user_identity"], false],
  ["metadata.user_id", ["metadata"], false],
  ["client_metadata.x-codex-turn-metadata", ["client_metadata", "x-codex-turn-metadata"], true],
  ["input[*].content[*].text", ["input", 3, "content", 0, "text"], true],
  ["body.tools[*]", ["body", "tools", 0], true],
] as const)("the pattern %s covers the keys %j: %p", (pattern, keys, covered) => {
  expect(leafCoverage([pattern])(keys)).toBe(covered);
});

test("no pattern covers nothing, and a pattern outside the grammar is refused by name", () => {
  expect(leafCoverage([])(["tools"])).toBe(false);
  for (const bad of [
    "",
    "tools[",
    "tools[a]",
    "tools[01]",
    ".tools",
    "tools..name",
    "tools[*]x",
    "system[0].text ",
    "[0]",
    "[*]",
    "[0].tools",
    "[*].tools",
  ]) {
    expect(() => leafCoverage([bad])).toThrow(`malformed leaf pattern ${JSON.stringify(bad)}`);
  }
});

// A declared leaf joins the measured paths at every read and is the declaring rule's alone: a token another
// rule's grammar holds in it, of another kind (an id) or of the same kind (a bare clock), is a difference, while
// the same token at a leaf the runs measured is owned by every rule.
test("a difference at a declared leaf, in no measured list, is owned by the declaring rule alone, a same-kind rule included; at a measured leaf every rule owns it", () => {
  const grammar = {
    unstableSpan: spanNamer([
      { pattern: UUID_PATTERN, kind: "id" },
      { pattern: /\d{2}:\d{2}:\d{2}/g, kind: "timestamp" },
      { ...ISO_TIMESTAMP, leaves: ["messages[*].content"] },
    ]),
  };
  const paths = ["metadata.user_id"];
  const id = (last: string): string => `c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c${last}`;
  const body = (stamp: string, last: string, since: string) => ({
    messages: [{ content: `at ${stamp} by ${id(last)} since ${since}` }],
    metadata: { user_id: id(last) },
  });
  const first = body("2026-03-04T09:00:07Z", "1", "08:00:00");
  const diffs = {
    both: structuralDiff(first, body("2026-03-04T09:00:12Z", "2", "08:00:00")),
    clock: structuralDiff(first, body("2026-03-04T09:00:12Z", "1", "08:00:00")),
    bare: structuralDiff(first, body("2026-03-04T09:00:07Z", "1", "08:00:05")),
  };
  const ownedIn = (entries: readonly DiffEntry[], path: string): boolean =>
    ownedVariation({ paths, namer: grammar }, entries)(entryAt(entries, path));

  expect(ownedIn(diffs.both, "metadata.user_id")).toBe(true);
  expect(ownedIn(diffs.both, "messages[0].content")).toBe(false);
  expect(ownedIn(diffs.clock, "messages[0].content")).toBe(true);
  expect(ownedIn(diffs.bare, "messages[0].content")).toBe(false);
});

// A stamped rule's token: the derive's stamps settle a derived-against-live difference, each span holding a whole
// token on both sides and the text around the spans equal, the live token of any length the kind spells.
const STAMP_TOKEN = /\d{2}:\d{2}(?::\d{2})?/;
const stampTokens = (kind: string): RegExp | undefined =>
  kind === "stamp" ? STAMP_TOKEN : undefined;

test("a live text is held by the derived text's stamps when it differs inside them alone, each a whole token of its kind on both sides, the live one of any length", () => {
  const derived = "at 10:00:07 the clock, and at 10:00:09 again";
  const stamps = [
    { start: 3, end: 11, kind: "stamp" },
    { start: 30, end: 38, kind: "stamp" },
  ];

  expect(
    heldByStamps(derived, "at 10:00:12 the clock, and at 11:59:59 again", stamps, stampTokens),
  ).toBe(true);
  expect(
    heldByStamps(derived, "at 10:00 the clock, and at 10:00:09 again", stamps, stampTokens),
  ).toBe(true);
  expect(heldByStamps(derived, derived, stamps, stampTokens)).toBe(true);
  // A difference outside the stamps, text grown beside a token, or a live token of no such kind stands.
  expect(
    heldByStamps(derived, "at 10:00:12 the clock; and at 10:00:09 again", stamps, stampTokens),
  ).toBe(false);
  expect(
    heldByStamps(derived, "at 10:00:12! the clock, and at 10:00:09 again", stamps, stampTokens),
  ).toBe(false);
  expect(
    heldByStamps(derived, "at noon the clock, and at 10:00:09 again", stamps, stampTokens),
  ).toBe(false);
  // No stamp, a kind no rule tokens, stamps out of order, or a derived span holding no token holds nothing.
  expect(
    heldByStamps(derived, "at 10:00:12 the clock, and at 10:00:09 again", [], stampTokens),
  ).toBe(false);
  expect(heldByStamps(derived, derived, [{ start: 3, end: 11, kind: "id" }], stampTokens)).toBe(
    false,
  );
  expect(heldByStamps(derived, derived, [...stamps].reverse(), stampTokens)).toBe(false);
  expect(
    heldByStamps("at 10:00:07", "at 10:00:12", [{ start: 3, end: 50, kind: "stamp" }], stampTokens),
  ).toBe(false);
  expect(
    heldByStamps(
      "at noon the clock",
      "at 10:00:12 the clock",
      [{ start: 3, end: 7, kind: "stamp" }],
      stampTokens,
    ),
  ).toBe(false);
});

// A declared message (`UnstableMessage`) is read by its whole text under its role, and a piece of it joined to a
// text by the one blank-line seam beside it: the seam before the piece goes with it, else the one after, never
// both, so a base with blank lines of its own is left as it was; a cut that reads as the base under the caller's
// `same` alone counts, which is how a piece beside a token the grammar owns still lifts.
test("a declared message matches whole under its role alone; a joined piece is cut with the seam before it, else after it, the base's own blank lines kept, no seam no piece, and the cut reads as the base under same", () => {
  const rules: UnstableMessage[] = [
    { kind: "listing", role: "system", pattern: /Listing:\n- [^\n]*/g, history: "continuous" },
  ];
  const piece = "Listing:\n- greet";
  const base = "Budget.\n\nDate.";
  const at = (start: number) => ({ start, end: start + piece.length, kind: "listing", cut: base });

  expect(wholeMessage(rules, "system", piece)?.kind).toBe("listing");
  expect(wholeMessage(rules, "user", piece)).toBeUndefined();
  expect(wholeMessage(rules, "system", `${piece}\nand more`)).toBeUndefined();
  expect(joinedPiece(rules, "system", base, `${base}\n\n${piece}`)).toEqual(at(base.length + 2));
  expect(joinedPiece(rules, "system", base, `${piece}\n\n${base}`)).toEqual(at(0));
  expect(joinedPiece(rules, "system", base, `Budget.\n\n${piece}\n\nDate.`)).toEqual(at(9));
  expect(joinedPiece(rules, "system", base, `${base}${piece}`)).toBeUndefined();
  expect(joinedPiece(rules, "system", base, `${base}\n${piece}`)).toBeUndefined();
  expect(joinedPiece(rules, "user", base, `${base}\n\n${piece}`)).toBeUndefined();
  expect(joinedPiece(rules, "system", "Budget.\n\nTime.", `${base}\n\n${piece}`)).toBeUndefined();
  expect(
    joinedPiece(
      rules,
      "system",
      "Budget.\n\nTime.",
      `${base}\n\n${piece}`,
      (mine, theirs) => mine.length === theirs.length,
    ),
  ).toEqual(at(base.length + 2));
});
