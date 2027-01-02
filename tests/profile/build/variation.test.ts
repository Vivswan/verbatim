// An unstable span named by a kind of the build's own instead of the plug-in's would have no row in GAPS.md to
// match: the two runs' disagreement is named by the plug-in's grammar alone, a token once at its place, a leaf the
// grammar owns throughout apart from one it does not, a reorder set aside.
import { expect, setDefaultTimeout, test } from "bun:test";
import { unstableSpan as claudeCodeSpans } from "../../../src/harnesses/claude-code/harness/unstable.ts";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import {
  framingVariation,
  leafLists,
  namePlaces,
  promptSpans,
  type RunRequest,
  type VariedLeaf,
  variedLeaves,
} from "../../../src/profile/build/variation.ts";
import type { TurnValues } from "../../../src/profile/measure/slots.ts";
import { ISO_TIMESTAMP, spanNamer, UUID_PATTERN } from "../../../src/profile/measure/unstable.ts";
import type { FirstTurnReading } from "../../../src/profile/measure/wrapping.ts";
import type { FirstTurnFraming, Variation } from "../../../src/profile/store/records.ts";
import type { NamedSpan } from "../../../src/request/records.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import {
  FIRST_RESULT,
  folded,
  SECOND_RESULT,
  type ToolResult,
} from "../../helpers/profile/batch.ts";
import { unpinned } from "../../helpers/profile/census.ts";

setDefaultTimeout(STORE_CAP);

// A plug-in whose one grammar is a clock, built from the production classifier.
const CLOCK = /\d{2}:\d{2}:\d{2}/g;

const clockNaming = {
  slots: ["cwd", "home"] as const,
  slotSite: example.slotSite,
  unstableSpan: spanNamer([{ pattern: CLOCK, kind: "stamp" }]),
};

// A plug-in whose one grammar is a clock: the token around a span is the run of digits and colons holding it.
test("the places two texts disagree come back as the tokens the plug-in owns, one token once, the rest as given; a prompt varying where no rule names it refuses quoting both runs", () => {
  const first = "at 10:00:07 the run began at 10:00:07";
  const second = "at 10:00:12 the run began at 10:00:59";
  const pairs = [
    { first: { start: 9, end: 11 }, second: { start: 9, end: 11 } },
    { first: { start: 6, end: 11 }, second: { start: 6, end: 11 } },
    { first: { start: 35, end: 37 }, second: { start: 35, end: 37 } },
  ];

  expect(namePlaces(clockNaming, first, second, pairs)).toEqual({
    named: [
      { start: 3, end: 11, kind: "stamp" },
      { start: 29, end: 37, kind: "stamp" },
    ],
    unnamed: [],
  });
  expect(namePlaces(example, first, second, pairs).unnamed).toHaveLength(3);
  expect(() => promptSpans(example, first, second)).toThrow(
    'the text varied between two runs: "07" became "12", which no rule names',
  );
});

// Each run stamps its own clock into the first turn's framing, as agy does beside the user's text: the token the
// grammar names is a row, and the check holds the text to the grammar; a variation no rule names stays a reading
// of the framing, never a build failure, since the other harnesses' framings were never diffed before. A second
// run whose framing could not be read (its user text standing twice) is a reading too, with its reason.
test("two runs' first-turn framings: a grammar-named token is a row at its text, once; an unnamed variation, another block count, a nested list by its path, or an unreadable second run is a wrapping gap; an unreadable first run adds nothing", () => {
  const clock = { unstableSpan: spanNamer([ISO_TIMESTAMP]) };
  const first = "2026-01-01T10:00:00+00:00";
  const second = "2026-01-01T10:05:30+00:00";
  const built = (stamp: string, blocks = ["<env/>"]): FirstTurnFraming => ({
    blocks_before: blocks.map((text) => ({ type: "text", text })),
    text: { prefix: "<REQ>\n", suffix: `\n</REQ>\nnow: ${stamp}.` },
    blocks_after: [{ type: "text", text: `<after at ${stamp}/>` }],
  });
  const framing = (stamp: string, blocks?: string[]): FirstTurnReading => ({
    framing: built(stamp, blocks),
  });
  const twice = { note: "the user's first text stands 2 times in the first turn's messages" };

  // The rows and gaps come in the diff's path order, the framing's keys sorted.
  expect(framingVariation(clock, framing(first), framing(second))).toEqual({
    rows: [
      {
        kind: "timestamp",
        where: "wrapping: first_turn.blocks_after[0].text",
        span: { start: 10, end: 35 },
        excerpt: first,
      },
      {
        kind: "timestamp",
        where: "wrapping: first_turn.text.suffix",
        span: { start: 13, end: 38 },
        excerpt: first,
      },
    ],
    unverified: [],
  });
  expect(framingVariation(example, framing(first), framing(second))).toEqual({
    rows: [],
    unverified: [
      {
        kind: "wrapping",
        note: 'wrapping: first_turn.blocks_after[0].text varied between two runs: "0" became "5", which no rule names',
      },
      {
        kind: "wrapping",
        note: 'wrapping: first_turn.text.suffix varied between two runs: "0" became "5", which no rule names',
      },
    ],
  });
  expect(framingVariation(clock, framing(first), framing(first, []))).toEqual({
    rows: [],
    unverified: [
      {
        kind: "wrapping",
        note: "the first turn's framing has 1 block before the user's text in one run and 0 in the other",
      },
    ],
  });
  // A list nested in a block is no block list: its gap keeps its path.
  const cited = (citations: number[]): FirstTurnReading => {
    const base = built(first);
    const [block] = base.blocks_after;
    if (block === undefined) throw new Error("the framing has a block after the text");

    return { framing: { ...base, blocks_after: [{ ...block, extras: { citations } }] } };
  };
  expect(framingVariation(clock, cited([1]), cited([1, 2]))).toEqual({
    rows: [],
    unverified: [
      {
        kind: "wrapping",
        note: "wrapping: first_turn.blocks_after[0].extras.citations differs between two runs where no text stands, which no rule names",
      },
    ],
  });
  expect(framingVariation(clock, framing(first), twice)).toEqual({
    rows: [],
    unverified: [{ kind: "wrapping", note: `the second run's first turn: ${twice.note}` }],
  });
  expect(framingVariation(clock, twice, framing(first))).toEqual({ rows: [], unverified: [] });
});

test("two runs' wire leaves name the owned token around what varied, in the first live text's offsets; a path, a session id, and a brace word are no variation; a leaf no rule names is kept with no token; one under a reordered list says so", () => {
  const body = (text: string): JsonObject => ({
    messages: [
      { role: "user", content: "Say hello." },
      {
        role: "user",
        content: [
          { type: "tool_result", content: text },
          { type: "text", text },
        ],
      },
    ],
  });
  const run = (text: string, workspace: string, sessionId = ""): RunRequest => ({
    live: { query: "", headers: {}, body: body(text) },
    values: unpinned({ cwd: workspace }),
    sessionId,
  });
  const one = "/tmp/verbatim-sandbox-a1/workspace";
  const two = "/tmp/verbatim-sandbox-b22/workspace";
  const first = `Working in ${one}. The current local time is 10:00:07.`;
  const clock = { start: first.indexOf("10:00:07"), end: first.indexOf("10:00:07") + 8 };
  const stamp = { ...clock, kind: "stamp" };

  expect(
    variedLeaves(
      clockNaming,
      run(first, one),
      run(`Working in ${two}. The current local time is 10:00:12.`, two),
    ),
  ).toEqual([
    {
      path: "body.messages[1].content[0].content",
      text: first,
      named: [stamp],
      owned: true,
      reordered: false,
    },
    {
      path: "body.messages[1].content[1].text",
      text: first,
      named: [stamp],
      owned: true,
      reordered: false,
    },
  ]);
  expect(
    variedLeaves(clockNaming, run(`Working in ${one}.`, one), run(`Working in ${two}.`, two)),
  ).toEqual([]);
  expect(variedLeaves(clockNaming, run("same", one), run("same", two))).toEqual([]);
  expect(
    variedLeaves(
      clockNaming,
      run("thread s1 at 10:00:07", one, "s1"),
      run("thread s22 at 10:00:12", two, "s22"),
    ),
  ).toEqual([
    {
      path: "body.messages[1].content[0].content",
      text: "thread s1 at 10:00:07",
      named: [{ start: 13, end: 21, kind: "stamp" }],
      owned: true,
      reordered: false,
    },
    {
      path: "body.messages[1].content[1].text",
      text: "thread s1 at 10:00:07",
      named: [{ start: 13, end: 21, kind: "stamp" }],
      owned: true,
      reordered: false,
    },
  ]);
  expect(variedLeaves(clockNaming, run("id-abc", one), run("id-xyz", two))).toEqual([
    {
      path: "body.messages[1].content[0].content",
      text: "id-abc",
      named: [],
      owned: false,
      reordered: false,
    },
    {
      path: "body.messages[1].content[1].text",
      text: "id-abc",
      named: [],
      owned: false,
      reordered: false,
    },
  ]);

  const results = (texts: readonly string[], workspace: string): RunRequest => ({
    live: {
      query: "",
      headers: {},
      body: {
        messages: [
          {
            role: "user",
            content: texts.map((text) => ({ type: "tool_result", content: text })),
          },
        ],
      },
    },
    values: unpinned({ cwd: workspace }),
    sessionId: "",
  });

  expect(variedLeaves(clockNaming, results(["x", "y"], one), results(["y", "x"], two))).toEqual([
    {
      path: "body.messages[0].content[0].content",
      text: "x",
      named: [],
      owned: false,
      reordered: true,
    },
    {
      path: "body.messages[0].content[1].content",
      text: "y",
      named: [],
      owned: false,
      reordered: true,
    },
  ]);
  expect(variedLeaves(clockNaming, results(["x", "y"], one), results(["y", "z"], two))).toEqual([
    {
      path: "body.messages[0].content[0].content",
      text: "x",
      named: [],
      owned: false,
      reordered: false,
    },
    {
      path: "body.messages[0].content[1].content",
      text: "y",
      named: [],
      owned: false,
      reordered: false,
    },
  ]);
  expect(
    variedLeaves(
      clockNaming,
      results([`${one}/notes.txt`, `${one}/hello.sh`], one),
      results([`${two}/hello.sh`, `${two}/notes.txt`], two),
    ).map((leaf) => leaf.reordered),
  ).toEqual([true, true]);
  expect(
    variedLeaves(
      clockNaming,
      { ...run("at 10:00:07", one), live: { query: "", headers: {}, body: { messages: [] } } },
      run("at 10:00:12", two),
    ),
  ).toEqual([]);

  const asIs = {
    slots: ["cwd", "home"] as const,
    slotSite: example.slotSite,
    unstableSpan: Object.assign(
      ({ first, second }: Variation): NamedSpan => ({
        ...first.span,
        kind: `second at ${second.span.start}-${second.span.end}`,
      }),
      { kinds: [], leaves: [], tokenOf: () => undefined, stampedLeaves: [] },
    ),
  };

  expect(
    variedLeaves(asIs, run("id-abc /tmp/run1 end", "/tmp/run1"), {
      live: { query: "", headers: {}, body: body("id-abc /tmp/run22 end") },
      values: unpinned({ home: "/tmp/run22" }),
      sessionId: "",
    }),
  ).toEqual([
    {
      path: "body.messages[1].content[0].content",
      text: "id-abc /tmp/run1 end",
      named: [{ start: 7, end: 16, kind: "second at 7-17" }],
      owned: true,
      reordered: false,
    },
    {
      path: "body.messages[1].content[1].text",
      text: "id-abc /tmp/run1 end",
      named: [{ start: 7, end: 16, kind: "second at 7-17" }],
      owned: true,
      reordered: false,
    },
  ]);

  const spelled = "Fill {cwd} yourself. The current local time is 10:00:07.";
  const at = spelled.indexOf("10:00:07");

  expect(
    variedLeaves(
      clockNaming,
      run(spelled, one),
      run("Fill {cwd} yourself. The current local time is 10:00:12.", two),
    ),
  ).toEqual([
    {
      path: "body.messages[1].content[0].content",
      text: spelled,
      named: [{ start: at, end: at + 8, kind: "stamp" }],
      owned: true,
      reordered: false,
    },
    {
      path: "body.messages[1].content[1].text",
      text: spelled,
      named: [{ start: at, end: at + 8, kind: "stamp" }],
      owned: true,
      reordered: false,
    },
  ]);
});

// A header's value is a leaf of the live request as a body's is: the two runs' disagreement inside it is named by
// the grammar at the header's own path, a query that differs is a leaf no rule names, and the placements (a
// session id in a header) are masked there too.
test("two runs' heads vary like bodies: an owned token in a header is its leaf, a changed query is an unnamed one, and a session id in a header is no variation", () => {
  const request = (headers: Record<string, string>, query = "", sessionId = ""): RunRequest => ({
    live: { query, headers, body: { model: "m" } },
    values: unpinned({}),
    sessionId,
  });
  const first = request({ "x-request-id": "req=10:00:07" });

  expect(variedLeaves(clockNaming, first, request({ "x-request-id": "req=10:00:12" }))).toEqual([
    {
      path: "headers.x-request-id",
      text: "req=10:00:07",
      named: [{ start: 4, end: 12, kind: "stamp" }],
      owned: true,
      reordered: false,
    },
  ]);
  expect(variedLeaves(clockNaming, request({}, "beta=true"), request({}, ""))).toEqual([
    { path: "query", text: "beta=true", named: [], owned: false, reordered: false },
  ]);
  expect(
    variedLeaves(
      clockNaming,
      request({ "x-session": "ses-one" }, "", "ses-one"),
      request({ "x-session": "ses-two" }, "", "ses-two"),
    ),
  ).toEqual([]);
});

// Codex under its built-in provider stamps a fresh item with its creation time in fractional seconds, a number leaf,
// which varies between two runs as a clock does: the walk reads a number pair by its decimal spellings and the
// grammar names it, where a string against a number is a difference of shape and no leaf of both.
test("a number leaf the two runs disagree in is a varied leaf by its decimal spelling, named by the grammar; a string against a number is none", () => {
  const seconds = {
    slots: [] as const,
    slotSite: example.slotSite,
    unstableSpan: spanNamer([{ pattern: /^\d+(?:\.\d+)?$/g, kind: "seconds" }]),
  };
  const stamped = (createTime: number | string): RunRequest => ({
    live: {
      query: "",
      headers: {},
      body: { input: [{ role: "user", passthrough: { create_time: createTime } }] },
    },
    values: unpinned({}),
    sessionId: "",
  });

  expect(variedLeaves(seconds, stamped(1798603765.1653333), stamped(1798603771.5691824))).toEqual([
    {
      path: "body.input[0].passthrough.create_time",
      text: "1798603765.1653333",
      named: [{ start: 0, end: 18, kind: "seconds" }],
      owned: true,
      reordered: false,
    },
  ]);
  expect(variedLeaves(seconds, stamped(7), stamped(7))).toEqual([]);
  expect(variedLeaves(seconds, stamped(7), stamped("7"))).toEqual([]);
});

// The two reminders a compaction leaves for the files read before it came back in opposite orders in two builds of
// claude-code 2.1.353, under its plug-in's own grammar: the profile keeps the leaf as the grammar measured it, for
// `request --check`, and as the grammar's own throughout, for `profile check`; the check's own list leaves a
// reorder out, since it reads the reorder itself. A pattern is owned only where every leaf under it was: the
// check would otherwise hold a leaf under it to a grammar the build saw fail at a sibling.
test("the build's three leaf lists: grammar-named leaves (reorders among them) for request --check, leaves owned throughout for profile check (none under a pattern a sibling varied past), and varied, every other disagreement less a reorder", () => {
  const blocks = (texts: readonly string[]): RunRequest => ({
    live: {
      query: "",
      headers: {},
      body: {
        messages: [{ role: "user", content: texts.map((text) => ({ type: "text", text })) }],
      },
    },
    values: unpinned({}),
    sessionId: "",
  });
  const note = (file: string): string =>
    `Note: the file "${file}" was read or changed before this conversation was summarized`;
  const reminders = {
    slots: [] as const,
    slotSite: example.slotSite,
    unstableSpan: claudeCodeSpans,
  };
  const pattern = "body.messages[*].content[*].text";
  const swapped = variedLeaves(
    reminders,
    blocks([note("a.txt"), note("b.txt")]),
    blocks([note("b.txt"), note("a.txt")]),
  );
  const unnamed = variedLeaves(reminders, blocks(["id-abc"]), blocks(["id-xyz"]));
  const mixed = variedLeaves(
    reminders,
    blocks([`${note("a.txt")} id-abc`]),
    blocks([`${note("b.txt")} id-xyz`]),
  );
  const siblings = variedLeaves(
    reminders,
    blocks([note("a.txt"), "id-abc"]),
    blocks([note("b.txt"), "id-xyz"]),
  );

  expect(
    swapped.map((leaf) => [
      leaf.path,
      leaf.reordered,
      leaf.owned,
      leaf.named.map((span) => span.kind),
    ]),
  ).toEqual([
    ["body.messages[0].content[0].text", true, true, ["file-reference"]],
    ["body.messages[0].content[1].text", true, true, ["file-reference"]],
  ]);
  expect(leafLists(swapped)).toEqual({ unstable: [pattern], owned: [pattern], varied: [] });
  expect(leafLists(unnamed)).toEqual({ unstable: [], owned: [], varied: [pattern] });
  expect(mixed.map((leaf) => [leaf.owned, leaf.named.map((span) => span.kind)])).toEqual([
    [false, ["file-reference"]],
  ]);
  expect(leafLists(mixed)).toEqual({ unstable: [pattern], owned: [], varied: [pattern] });
  expect(siblings.map((leaf) => leaf.owned)).toEqual([true, false]);
  expect(leafLists(siblings)).toEqual({ unstable: [pattern], owned: [], varied: [pattern] });
});

// The two parallel results of one turn landed in the other order between the two runs, the budget reminder the
// harness folds after the last one riding with them: a reorder, so no leaf goes to `varied`, which would set every
// result's content aside whole for `profile check`.
test("a batch swapped between the two runs with the folded piece on each run's last result is a reorder: its four leaves stay out of every list", () => {
  const results = (blocks: readonly ToolResult[]): RunRequest => ({
    live: { query: "", headers: {}, body: { messages: [{ role: "user", content: [...blocks] }] } },
    values: unpinned({}),
    sessionId: "",
  });
  const reminders = {
    slots: [] as const,
    slotSite: example.slotSite,
    unstableSpan: claudeCodeSpans,
  };

  const leaves = variedLeaves(
    reminders,
    results([FIRST_RESULT, folded(SECOND_RESULT)]),
    results([SECOND_RESULT, folded(FIRST_RESULT)]),
  );

  expect(leaves.map((leaf) => [leaf.path, leaf.reordered, leaf.owned]).sort()).toEqual([
    ["body.messages[0].content[0].content", true, false],
    ["body.messages[0].content[0].tool_use_id", true, false],
    ["body.messages[0].content[1].content", true, false],
    ["body.messages[0].content[1].tool_use_id", true, false],
  ]);
  expect(leafLists(leaves)).toEqual({ unstable: [], owned: [], varied: [] });
});

// The build names a declared leaf's variation as the compare and the check will name it, by its declaring rules
// alone, so one rule set decides both sides: an id the two runs differ in inside the clock's leaf is unnamed and
// the leaf unowned, while the clock itself is named and owned.
test("a declared leaf's run-to-run variation is named at build time by its declaring rules alone, as the compare names it: an id inside the clock leaf is unnamed and unowned, the clock itself named and owned", () => {
  const declaring = {
    slots: [] as const,
    slotSite: example.slotSite,
    unstableSpan: spanNamer([
      { pattern: UUID_PATTERN, kind: "id" },
      { ...ISO_TIMESTAMP, leaves: ["body.messages[*].content"] },
    ]),
  };
  const id = (last: string): string => `c0c0c0c0-c0c0-4c0c-8c0c-c0c0c0c0c0c${last}`;
  const stamped = (last: string, clock: string): RunRequest => ({
    live: {
      query: "",
      headers: {},
      body: { messages: [{ content: `by ${id(last)} at 2026-03-04T09:00:${clock}Z` }] },
    },
    values: unpinned({}),
    sessionId: "",
  });
  const byId = variedLeaves(declaring, stamped("1", "07"), stamped("2", "07"));
  const byClock = variedLeaves(declaring, stamped("1", "07"), stamped("1", "12"));
  const read = (leaves: readonly VariedLeaf[]) =>
    leaves.map((leaf) => [leaf.path, leaf.owned, leaf.named.map((span) => span.kind)]);

  expect(read(byId)).toEqual([["body.messages[0].content", false, []]]);
  expect(read(byClock)).toEqual([["body.messages[0].content", true, ["timestamp"]]]);
  expect(leafLists(byId)).toEqual({
    unstable: [],
    owned: [],
    varied: ["body.messages[*].content"],
  });
});

// A turn on a later day than its session's epoch prints the epoch's day where the prompt prints the slot and its
// own in the notice before the prompt, and the build marks such a body under both (printedOf); the two-run
// comparison masks both as the date's placement, or two runs crossing different nights would read the notice's day
// as a leaf no rule names.
test("two runs' bodies printing the pinned day and the read day are masked under both: the notice's day is the date slot's placement, never an unowned varied leaf; under the read day alone the pinned line is one", () => {
  const twoSites: Harness["slotSite"] = (name, value) =>
    name === "date"
      ? [
          { before: "day ", text: value },
          { before: "now ", text: value },
        ]
      : example.slotSite(name, value);
  const dated = {
    slots: ["date"] as const,
    slotSite: twoSites,
    unstableSpan: clockNaming.unstableSpan,
  };
  const crossing = (epoch: string, turn: string, values: TurnValues): RunRequest => ({
    live: {
      query: "",
      headers: {},
      body: { system: `day ${epoch}`, messages: [{ role: "user", content: `now ${turn}` }] },
    },
    values,
    sessionId: "",
  });
  const printed = (epoch: string, turn: string): RunRequest =>
    crossing(epoch, turn, { read: { date: turn }, pinned: { date: epoch } });
  const readAlone = (epoch: string, turn: string): RunRequest =>
    crossing(epoch, turn, unpinned({ date: turn }));

  expect(
    variedLeaves(dated, printed("2025-01-15", "2025-01-16"), printed("2026-03-01", "2026-03-02")),
  ).toEqual([]);
  expect(
    variedLeaves(
      dated,
      readAlone("2025-01-15", "2025-01-16"),
      readAlone("2026-03-01", "2026-03-02"),
    ).map((leaf) => [leaf.path, leaf.owned, leaf.named]),
  ).toEqual([["body.system", false, []]]);
});
