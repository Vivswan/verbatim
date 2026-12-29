// The check's comparison decides the `profile check` exit code: a build time, a binary path, or the harness's own
// run-to-run variation (an id minted at the turn, the text quoted in its unstable rows) counted as drift would fail
// every healthy check of such a harness, and a changed prompt not counted would let the harness move unseen.
import { beforeAll, expect, test } from "bun:test";
import type { Binary, Harness } from "../../../src/harnesses/contract/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { buildProfile } from "../../../src/profile/build/build.ts";
import { profileDrift } from "../../../src/profile/build/check.ts";
import { spanNamer } from "../../../src/profile/measure/unstable.ts";
import type { Profile, Prompt, UnstableRow } from "../../../src/profile/store/records.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import { buildInput, exampleBinary, exampleProfile } from "../../helpers/profile/example.ts";
import {
  MINTED_KIND,
  MINTED_LEAF,
  MINTING_NAMER,
  MINTING_SCRIPT,
  mintingExample,
} from "./minting.ts";

// A stored prompt with one unstable span, and two ids the minting grammar owns.
const SPANNED = {
  text: "Session abc. Be brief.",
  slots: [],
  unstable: [{ start: 8, end: 11 }],
} as const;
const ONE = "11111111-1111-4111-8111-111111111111";
const TWO = "22222222-2222-4222-8222-222222222222";
const THREE = "33333333-3333-4333-8333-333333333333";
const FOUR = "44444444-4444-4444-8444-444444444444";

// Two builds each, as a check compares a stored profile with a rebuilt one: the minting example, whose runs vary
// in a wire leaf and whose unstable rows quote the minted id, and the plain example, whose runs vary in nothing.
let binary: Binary;
let mintingBuilds: Promise<[Profile, Profile]> | undefined;

function twice(plugin: Harness, path: string): Promise<[Profile, Profile]> {
  const build = (): Promise<Profile> =>
    buildProfile(buildInput(plugin, { path, version: binary.version }));

  return Promise.all([build(), build()]);
}

function minting(): Promise<[Profile, Profile]> {
  mintingBuilds ??= twice(mintingExample(), MINTING_SCRIPT);

  return mintingBuilds;
}

beforeAll(async () => {
  binary = await exampleBinary();
});

test.concurrent(
  "two builds of the minting example are no drift: the minted leaf in both stored bodies and the id each unstable row quotes are the harness's own variation, which the stored profile measured",
  async () => {
    const [stored, rebuilt] = await minting();

    expect(stored.unstable_leaves).toEqual([MINTED_LEAF]);
    expect(stored.request.turn.metadata).not.toEqual(rebuilt.request.turn.metadata);
    expect(stored.request.compact?.metadata).not.toEqual(rebuilt.request.compact?.metadata);
    expect(stored.gaps.unstable).not.toEqual(rebuilt.gaps.unstable);
    expect(profileDrift(stored, rebuilt, mintingExample())).toEqual({ entries: [], report: "" });
  },
  BUILD_CAP,
);

test.concurrent(
  "two builds of the plain example are no drift: the control, whose runs vary in nothing",
  async () => {
    const [stored, rebuilt] = await twice(example, binary.path);

    expect(stored.unstable_leaves).toEqual([]);
    expect(profileDrift(stored, rebuilt, example)).toEqual({ entries: [], report: "" });
  },
  BUILD_CAP,
);

test.concurrent(
  "a prompt line planted into one minting build is drift of the prompt alone, reported as its line, beside the same set-aside",
  async () => {
    const [stored, rebuilt] = await minting();
    const planted: Profile = {
      ...stored,
      prompt: { ...stored.prompt, text: `${stored.prompt.text}\nBe brief.` },
    };

    const drift = profileDrift(planted, rebuilt, mintingExample());

    expect(drift.entries.map((entry) => entry.path)).toEqual(["prompt.text"]);
    expect(drift.report).toContain("--- prompt.text\tstored\n+++ prompt.text\trebuilt\n");
    expect(drift.report).toContain("\n-Be brief.\n");
  },
  BUILD_CAP,
);

function minted(id: string, rows: readonly Partial<UnstableRow>[] = [{}]): Profile {
  return exampleProfile(
    {
      request: { turn: { model: "{model}", metadata: { user_id: id } }, compact: null },
      unstable_leaves: [MINTED_LEAF],
    },
    [],
    [],
    rows.map((row) => ({
      kind: MINTED_KIND,
      where: `bare user turn 1: ${MINTED_LEAF}`,
      span: { start: 0, end: 36 },
      excerpt: id,
      ...row,
    })),
  );
}

// A profile whose prompt carries a span the build named in the prompt alone, as antigravity's conversation id:
// the live bodies copy the prompt, the turn whole and the compaction with a line after it, and no leaf pattern
// names the copies.
function copying(text: string): Profile {
  return exampleProfile({
    prompt: { ...SPANNED, text },
    request: {
      turn: { model: "{model}", messages: [{ role: "system", content: text }] },
      compact: { model: "{model}", system: `${text}\n\nWork in {cwd}.\n` },
    },
    sessions: { turn: "session-example", compact: "session-example" },
  });
}

// A profile measured as claude-code's is when a compaction's file-reference reminders came back in one order in
// one build's two runs and in two orders in the other's: the row and the leaf stand on one side only.
function reminded(file: string, row: boolean): Profile {
  const text = `Note: the file "${file}" was read or changed before this conversation was summarized`;
  const span = { start: 0, end: text.length };
  const where = "fresh-session user turn 1: messages[0].content";
  const rows: UnstableRow[] = [{ kind: "file-reference", where, span, excerpt: text.slice(0, 40) }];
  const body = { model: "{model}", messages: [{ role: "user", content: text }] };

  return exampleProfile(
    {
      request: { turn: body, compact: body },
      unstable_leaves: row ? ["messages[*].content"] : [],
      sessions: { turn: "session-example", compact: "session-example" },
    },
    [],
    [],
    row ? rows : [],
  );
}

// A profile whose turn body carries the session its build continued inside a longer value, as claude-code's
// `metadata.user_id` does inside a JSON string: the build masked the id where it measured the bodies, so no leaf
// pattern names it.
function identified(session: string, account = "account"): Profile {
  return exampleProfile({
    request: {
      turn: { model: "{model}", metadata: { user_id: JSON.stringify({ account, session }) } },
      compact: null,
    },
    sessions: { turn: session, compact: null },
  });
}

// A profile whose two bodies continued two sessions, as claude-code's do when its base suite does not compact;
// `carried` is the session the turn body names.
function twoSessions(turn: string, compact: string, carried = turn): Profile {
  return exampleProfile({
    request: {
      turn: { model: "{model}", metadata: { user_id: carried } },
      compact: { model: "{model}", metadata: { user_id: compact } },
    },
    sessions: { turn, compact },
  });
}

// A measured leaf that carries the session beside a token the grammar names by the text before it, the session
// included: the grammar must read the live text, with the session masked for the diff alone.
function stamped(session: string, stamp: string): Profile {
  return exampleProfile({
    request: {
      turn: { model: "{model}", metadata: { user_id: `sid=${session};stamp=${stamp}` } },
      compact: null,
    },
    unstable_leaves: [MINTED_LEAF],
    sessions: { turn: session, compact: null },
  });
}

test.each([
  ["another id inside the stored span", "Session xyz. Be brief.", []],
  ["a word changed outside the span", "Session xyz. Be terse.", ["prompt.text"]],
])("a rebuilt prompt with %s: the stored spans decide", (_name, text, paths) => {
  const stored = exampleProfile({ prompt: SPANNED });
  const rebuilt = exampleProfile({ prompt: { ...SPANNED, text } });

  expect(profileDrift(stored, rebuilt, example).entries.map((entry) => entry.path)).toEqual(paths);
});

test("the prompt copied into either live body is judged by the stored spans too: another id in the copies is no drift, a word changed in one copy is that copy's drift", () => {
  const stored = copying(SPANNED.text);

  expect(profileDrift(stored, copying("Session xyz. Be brief."), example).entries).toEqual([]);

  const rebuilt = copying("Session xyz. Be brief.");
  const edited: Profile = {
    ...rebuilt,
    prompt: stored.prompt,
    request: {
      ...rebuilt.request,
      turn: {
        ...rebuilt.request.turn,
        messages: [{ role: "system", content: "Session xyz. Be terse." }],
      },
    },
  };

  expect(profileDrift(stored, edited, example).entries.map((entry) => entry.path)).toEqual([
    "request.turn.messages[0].content",
  ]);
});

// A profile whose turn body carries `content` as its system seat, under `prompt`.
function seated(prompt: Prompt, content: string): Profile {
  return exampleProfile({
    prompt,
    request: { turn: { model: "{model}", messages: [{ role: "system", content }] }, compact: null },
  });
}

// Two blocks spelled alike, one unstable: a body block changed is drift, since a copy must match the shape at
// every place it could sit.
test("a prompt with two blocks spelled alike, one unstable: a body carrying one of them changed is drift", () => {
  const twin = { text: "fixed\n\nfixed", slots: [], unstable: [{ start: 7, end: 12 }] };

  expect(
    profileDrift(seated(twin, "fixed"), seated(twin, "different"), example).entries.map(
      (entry) => entry.path,
    ),
  ).toEqual(["request.turn.messages[0].content"]);
});

// One block of a prompt carried alone, as a dialect's system seat carries each block: judged by the block's spans.
test("a body carrying one whole block of the prompt is judged by that block's spans: another id inside them is no drift, a changed mark outside them is", () => {
  const blocks = { text: "Fixed.\n\nSession abc.", slots: [], unstable: [{ start: 16, end: 19 }] };

  expect(
    profileDrift(seated(blocks, "Session abc."), seated(blocks, "Session xyz."), example).entries,
  ).toEqual([]);
  expect(
    profileDrift(
      seated(blocks, "Session abc."),
      seated(blocks, "Session abc!"),
      example,
    ).entries.map((entry) => entry.path),
  ).toEqual(["request.turn.messages[0].content"]);
});

// A body text that is only a piece of the prompt is no copy of it: a user message spelling the three characters
// inside the prompt's span, changed, is that leaf's drift, never the span's.
test("a body text that is a piece of the prompt inside its span is not judged by the span: its change is drift", () => {
  const piece = (content: string): Profile =>
    exampleProfile({
      prompt: SPANNED,
      request: { turn: { model: "{model}", messages: [{ role: "user", content }] }, compact: null },
    });

  expect(
    profileDrift(piece("abc"), piece("changed"), example).entries.map((entry) => entry.path),
  ).toEqual(["request.turn.messages[0].content"]);
});

test("each side's own session in its bodies is masked as the build masked it: two builds' sessions are no drift, another id beside them in the same leaf is, whatever the grammar owns", () => {
  expect(profileDrift(identified(ONE), identified(TWO), example).entries).toEqual([]);
  expect(
    profileDrift(identified(ONE, THREE), identified(TWO, FOUR), MINTING_NAMER).entries.map(
      (entry) => entry.path,
    ),
  ).toEqual(["request.turn.metadata.user_id"]);
});

test("each body masks the session it continued, not the other body's: a turn body naming the compaction's session is drift", () => {
  expect(profileDrift(twoSessions(ONE, TWO), twoSessions(THREE, FOUR), example).entries).toEqual(
    [],
  );
  expect(
    profileDrift(twoSessions(ONE, TWO), twoSessions(THREE, FOUR, FOUR), example).entries.map(
      (entry) => entry.path,
    ),
  ).toEqual(["request.turn.metadata.user_id"]);
});

test("the grammar judges a measured leaf on its live text, the session masked for the diff alone: a rule that reads the session before its token still owns it", () => {
  const byContext = {
    unstableSpan: spanNamer([{ pattern: /(?<=sid=[0-9a-f-]{36};stamp=)\d+/g, kind: "stamp" }]),
  };

  expect(profileDrift(stamped(ONE, "10"), stamped(TWO, "11"), byContext).entries).toEqual([]);
  expect(
    profileDrift(stamped(ONE, "10"), stamped(TWO, "11"), example).entries.map(
      (entry) => entry.path,
    ),
  ).toEqual(["request.turn.metadata.user_id"]);
});

// An unstable row is identified by its kind and its place; its span and excerpt are what one build measured
// there. A row one side alone holds is the harness's own where the grammar names its kind (one build's two runs
// agreed where the other's did not), and drift where no rule names it. The body's leaf is the grammar's to settle.
test.each([
  ["another id, the same place", {}, MINTING_NAMER, []],
  ["another id, the grammar owning nothing", {}, example, ["request.turn.metadata.user_id"]],
  ["a span that moved", { span: { start: 2, end: 38 } }, MINTING_NAMER, []],
  ["another place, a kind the grammar names", { where: "prompt" }, MINTING_NAMER, []],
  [
    "another kind the grammar does not name",
    { kind: "grown" },
    MINTING_NAMER,
    ["gaps.unstable[0]"],
  ],
])("a rebuilt unstable row with %s", (_name, row, namer, paths) => {
  expect(
    profileDrift(minted(ONE), minted(TWO, [row]), namer).entries.map((entry) => entry.path),
  ).toEqual(paths);
});

test("a measured leaf with no pattern stored is drift; a row the rebuild gained is drift only of a kind the grammar does not name", () => {
  expect(
    profileDrift(
      { ...minted(ONE), unstable_leaves: [] },
      { ...minted(TWO), unstable_leaves: [] },
      MINTING_NAMER,
    ).entries.map((entry) => entry.path),
  ).toEqual(["request.turn.metadata.user_id"]);
  expect(
    profileDrift(minted(ONE), minted(TWO, [{}, { where: "prompt" }]), MINTING_NAMER).entries,
  ).toEqual([]);
  expect(
    profileDrift(
      minted(ONE),
      minted(TWO, [{}, { kind: "grown", where: "prompt" }]),
      MINTING_NAMER,
    ).entries.map((entry) => entry.path),
  ).toEqual(["gaps.unstable[1]"]);
});

test("a row and a leaf one build alone measured, of a kind the grammar names, are no drift in either direction, the leaf set aside in both bodies; the same row of a kind no rule names is drift", () => {
  const reminders = {
    unstableSpan: spanNamer([
      {
        pattern:
          /Note: the file "[^"]*" was read or changed before this conversation was summarized/g,
        kind: "file-reference",
      },
    ]),
  };

  expect(
    profileDrift(reminded("a.txt", true), reminded("b.txt", false), reminders).entries,
  ).toEqual([]);
  expect(
    profileDrift(reminded("a.txt", false), reminded("b.txt", true), reminders).entries,
  ).toEqual([]);
  expect(
    profileDrift(reminded("a.txt", true), reminded("b.txt", false), example).entries.map(
      (entry) => entry.path,
    ),
  ).toEqual([
    "request.compact.messages[0].content",
    "request.turn.messages[0].content",
    "gaps.unstable[0]",
  ]);
});

test("a rebuild that differs only in built_at and binary is no drift", () => {
  const stored = exampleProfile();
  const rebuilt = exampleProfile({
    built_at: "2026-01-03T00:00:00.000Z",
    binary: "/tmp/x/example",
  });

  expect(profileDrift(stored, rebuilt, example)).toEqual({ entries: [], report: "" });
});

test("a changed prompt text is drift, reported as its changed line", () => {
  const stored = exampleProfile();
  const rebuilt = exampleProfile({
    built_at: "2026-01-03T00:00:00.000Z",
    prompt: { ...stored.prompt, text: `${stored.prompt.text}\nBe brief.` },
  });

  const drift = profileDrift(stored, rebuilt, example);

  expect(drift.entries.map((entry) => entry.path)).toEqual(["prompt.text"]);
  expect(drift.report).toContain("--- prompt.text\tstored\n+++ prompt.text\trebuilt\n");
  expect(drift.report).toContain("\n+Be brief.\n");
  expect(drift.report).not.toContain("built_at");
});

test("a tool definition that changed and a gap list that changed are both drift", () => {
  const stored = exampleProfile();
  const rebuilt = exampleProfile(
    { tools: [{ type: "function", name: "read_file", description: "Read a file, whole." }] },
    ["tools"],
  );

  expect(profileDrift(stored, rebuilt, example).entries.map((entry) => entry.path)).toEqual([
    "derived_exact",
    "gaps.open",
    "tools[0].description",
    "tools[0].parameters",
  ]);
});

test("a settled gap that appeared is drift of the settled list alone: derived_exact stays as it was", () => {
  const stored = exampleProfile();
  const settled = { kind: "atif-fields", note: "writer fresh: steps[1].stop_reason" };
  const rebuilt = exampleProfile({}, [], [settled]);

  const drift = profileDrift(stored, rebuilt, example);

  expect(drift.entries.map((entry) => entry.path)).toEqual(["gaps.settled"]);
  expect(drift.report).toContain("--- gaps.settled\tstored\n+++ gaps.settled\trebuilt\n");
  expect(drift.report).toContain('+    "note": "writer fresh: steps[1].stop_reason"\n');
});
