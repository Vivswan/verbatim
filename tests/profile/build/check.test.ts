// The check's comparison decides the `profile check` exit code: a build time, a binary path, the kernel the build
// ran under, or the harness's own run-to-run variation (an id minted at the turn, the text quoted in its unstable
// rows) counted as drift would fail every healthy check of such a harness, and a changed prompt not counted would
// let the harness move unseen.
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from "bun:test";
import { harness as claudeCode } from "../../../src/harnesses/claude-code/harness/harness.ts";
import { unstableSpan as claudeCodeSpans } from "../../../src/harnesses/claude-code/harness/unstable.ts";
import { rulesDigest } from "../../../src/harnesses/contract/harness/rules.ts";
import type { Binary } from "../../../src/harnesses/contract/records/records.ts";
import { harness as example } from "../../../src/harnesses/example/harness/harness.ts";
import { buildProfile } from "../../../src/profile/build/build.ts";
import { profileDrift } from "../../../src/profile/build/check.ts";
import { ISO_TIMESTAMP, spanNamer } from "../../../src/profile/measure/unstable.ts";
import {
  type Gap,
  type LiveRequest,
  memberNameOf,
  type Profile,
  type Prompt,
  profileOf,
  UNDECLARED_SITE_KIND,
  type UndeclaredSiteGap,
  type UnstableRow,
  type UnverifiedGap,
} from "../../../src/profile/store/records.ts";
import type { Tool } from "../../../src/request/records.ts";
import type { JsonObject } from "../../../src/shared/json.ts";
import {
  MINTED_KIND,
  MINTED_LEAF,
  MINTING_NAMER,
  MINTING_SCRIPT,
  mintingExample,
  STAMPED_LEAF,
} from "../../harnesses/example/launch/minting.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import {
  asBlocks,
  FIRST_RESULT,
  folded,
  PIECE,
  result,
  SECOND_RESULT,
  type ToolResult,
} from "../../helpers/profile/batch.ts";
import { BUILD_CAP } from "../../helpers/profile/constants.ts";
import {
  buildInput,
  EXAMPLE_FIELDS,
  exampleBinary,
  exampleProfile,
} from "../../helpers/profile/example.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";

setDefaultTimeout(STORE_CAP);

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
// The head every hand-authored live request below is sent under unless a case names its own.
const BARE_HEAD = { query: "", headers: {} } as const;

/** A live request of `body` under the bare head, or under `head`. */
function live(
  body: JsonObject,
  head: Pick<LiveRequest, "query" | "headers"> = BARE_HEAD,
): LiveRequest {
  return { ...head, body };
}

// An exemplar as one probe run leaves it and as the other run would: what a blanker leaves of a string or a number
// (an id under a key its list does not name, the probe's temp path, a duration) is the run's own, so the check
// holds an exemplar to its shape alone.
const RECORD = {
  type: "user",
  id: "",
  cwd: "/tmp/run-a/workspace",
  compactMetadata: { durationMs: 12, preservedSegment: { anchorUuid: ONE }, uuids: [ONE] },
  skills_paths: [{ absolute: "/tmp/run-a/home/skills/notes" }],
  done: true,
};
const OTHER_RUN = {
  ...RECORD,
  id: ONE,
  cwd: "/tmp/run-b/workspace",
  compactMetadata: { durationMs: 34, preservedSegment: { anchorUuid: TWO }, uuids: [TWO] },
  skills_paths: [{ absolute: "/tmp/run-b/home/skills/notes" }],
};

// Two builds of the minting example, as a check compares a stored profile with a rebuilt one: its runs vary in a
// wire leaf, and its unstable rows quote the minted id. The pair is this file's: the runner keeps the module for the
// whole process, so the memo is let go once the file's cases are done.
let binary: Binary;
let mintingBuilds: Promise<[Profile, Profile]> | undefined;

function minting(): Promise<[Profile, Profile]> {
  const build = (): Promise<Profile> =>
    buildProfile(buildInput(mintingExample(), { path: MINTING_SCRIPT, version: binary.version }));
  mintingBuilds ??= Promise.all([build(), build()]);

  return mintingBuilds;
}

beforeAll(async () => {
  binary = await exampleBinary();
});

afterAll(() => {
  mintingBuilds = undefined;
});

test.concurrent(
  "two builds of the minting example are no drift: the minted leaf in both stored bodies and the id each unstable row quotes are the harness's own variation, which the stored profile measured",
  async () => {
    const [stored, rebuilt] = await minting();

    expect(stored.unstable_leaves).toEqual([MINTED_LEAF]);
    expect(stored.request.turn.body.metadata).not.toEqual(rebuilt.request.turn.body.metadata);
    expect(stored.request.compact?.body.metadata).not.toEqual(
      rebuilt.request.compact?.body.metadata,
    );
    expect(stored.gaps.unstable).not.toEqual(rebuilt.gaps.unstable);
    expect(profileDrift(stored, rebuilt, mintingExample())).toEqual({ entries: [], report: "" });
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
      request: {
        turn: live({ model: "{model}", metadata: { user_id: id } }),
        compact: null,
        members: {},
        process: null,
      },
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
      turn: live({ model: "{model}", messages: [{ role: "system", content: text }] }),
      compact: live({ model: "{model}", system: `${text}\n\nWork in {cwd}.\n` }),
      members: {},
      process: null,
    },
    sessions: { turn: "session-example", compact: "session-example", members: {}, process: null },
  });
}

// A profile measured as claude-code's is when a compaction's file-reference reminders came back in one order in
// one build's two runs and in two orders in the other's: the row and the leaf, owned throughout, stand on one
// side only.
function reminded(file: string, row: boolean): Profile {
  const text = `Note: the file "${file}" was read or changed before this conversation was summarized`;
  const span = { start: 0, end: text.length };
  const where = "fresh-session user turn 1: body.messages[0].content";
  const rows: UnstableRow[] = [{ kind: "file-reference", where, span, excerpt: text.slice(0, 40) }];
  const body = { model: "{model}", messages: [{ role: "user", content: text }] };
  const leaves = row ? ["body.messages[*].content"] : [];

  return exampleProfile(
    {
      request: { turn: live(body), compact: live(body), members: {}, process: null },
      unstable_leaves: leaves,
      owned_leaves: leaves,
      settings: null,
      sessions: { turn: "session-example", compact: "session-example", members: {}, process: null },
    },
    [],
    [],
    row ? rows : [],
  );
}

// A profile whose turn body carries the session its build continued inside a longer value, as claude-code's
// `metadata.user_id` does inside a JSON string: the build masked the id where it measured the bodies, so no leaf
// pattern names it.
function continued(session: string, account = "account"): Profile {
  return exampleProfile({
    request: {
      turn: live({ model: "{model}", metadata: { user_id: JSON.stringify({ account, session }) } }),
      compact: null,
      members: {},
      process: null,
    },
    sessions: { turn: session, compact: null, members: {}, process: null },
  });
}

// A profile whose two bodies continued two sessions, as claude-code's do when its base suite does not compact;
// `carried` is the session the turn body names.
function twoSessions(turn: string, compact: string, carried = turn): Profile {
  return exampleProfile({
    request: {
      turn: live({ model: "{model}", metadata: { user_id: carried } }),
      compact: live({ model: "{model}", metadata: { user_id: compact } }),
      members: {},
      process: null,
    },
    sessions: { turn, compact, members: {}, process: null },
  });
}

// An unowned measured leaf that carries the session beside a value the build's two runs disagreed in: the build
// measured the leaf as varying past its grammar, so what stands there in a rebuild is not the check's to judge.
function stamped(session: string, stamp: string): Profile {
  return exampleProfile({
    request: {
      turn: live({ model: "{model}", metadata: { user_id: `sid=${session};stamp=${stamp}` } }),
      compact: null,
      members: {},
      process: null,
    },
    unstable_leaves: [MINTED_LEAF],
    sessions: { turn: session, compact: null, members: {}, process: null },
  });
}

// The leaf a request id the harness mints into fixed text sits at: a body key, or a header, each named from the
// live request's root as the build keeps it.
const HEADER_LEAF = "headers.x-request-id";
const LOCATIONS = [
  ["a body leaf", MINTED_LEAF],
  ["a header leaf", HEADER_LEAF],
] as const;

/** A live request carrying `${prefix}${id}` at `leaf`, the body's key or the header. */
function identified(leaf: string, id: string, prefix: string): LiveRequest {
  return leaf === HEADER_LEAF
    ? live({ model: "{model}" }, { query: "", headers: { "x-request-id": `${prefix}${id}` } })
    : live({ model: "{model}", metadata: { user_id: `${prefix}${id}` } });
}

// A profile whose request carries an id the grammar owns inside fixed text at `leaf`; `owned` is whether the build
// measured every variation there as the grammar's, or saw one it does not name beside it.
function marked(leaf: string, id: string, owned: boolean, prefix = "req="): Profile {
  return exampleProfile({
    request: { turn: identified(leaf, id, prefix), compact: null, members: {}, process: null },
    unstable_leaves: [leaf],
    owned_leaves: owned ? [leaf] : [],
    settings: null,
  });
}

// A first-turn framing carrying a clock the grammar owns inside the user's block and in a block beside it, as agy
// stamps its local time beside the user's text: each build stamps its own, so the text is held to the grammar,
// as an owned leaf is, and the fixed text around the token stays the check's.
function framed(stamp: string, close = "</REQ>"): Profile {
  return exampleProfile({
    wrapping: {
      ...EXAMPLE_FIELDS.wrapping,
      first_turn: {
        blocks_before: [{ type: "text", text: `<env>at ${stamp}</env>` }],
        text: { prefix: "<REQ>\n", suffix: `\n${close}\n<META>\nnow: ${stamp}.\n</META>` },
        blocks_after: [],
      },
    },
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
      turn: live({
        ...rebuilt.request.turn.body,
        messages: [{ role: "system", content: "Session xyz. Be terse." }],
      }),
    },
  };

  expect(profileDrift(stored, edited, example).entries.map((entry) => entry.path)).toEqual([
    "request.turn.body.messages[0].content",
  ]);
});

// A profile whose turn body carries `content` as its system seat, under `prompt`.
function seated(prompt: Prompt, content: string): Profile {
  return exampleProfile({
    prompt,
    request: {
      turn: live({ model: "{model}", messages: [{ role: "system", content }] }),
      compact: null,
      members: {},
      process: null,
    },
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
  ).toEqual(["request.turn.body.messages[0].content"]);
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
  ).toEqual(["request.turn.body.messages[0].content"]);
});

// A body text that is only a piece of the prompt is no copy of it: a user message spelling the three characters
// inside the prompt's span, changed, is that leaf's drift, never the span's.
test("a body text that is a piece of the prompt inside its span is not judged by the span: its change is drift", () => {
  const piece = (content: string): Profile =>
    exampleProfile({
      prompt: SPANNED,
      request: {
        turn: live({ model: "{model}", messages: [{ role: "user", content }] }),
        compact: null,
        members: {},
        process: null,
      },
    });

  expect(
    profileDrift(piece("abc"), piece("changed"), example).entries.map((entry) => entry.path),
  ).toEqual(["request.turn.body.messages[0].content"]);
});

test("each side's own session in its bodies is masked as the build masked it: two builds' sessions are no drift, another id beside them in the same leaf is, whatever the grammar owns", () => {
  expect(profileDrift(continued(ONE), continued(TWO), example).entries).toEqual([]);
  expect(
    profileDrift(continued(ONE, THREE), continued(TWO, FOUR), MINTING_NAMER).entries.map(
      (entry) => entry.path,
    ),
  ).toEqual(["request.turn.body.metadata.user_id"]);
});

test("each body masks the session it continued, not the other body's: a turn body naming the compaction's session is drift", () => {
  expect(profileDrift(twoSessions(ONE, TWO), twoSessions(THREE, FOUR), example).entries).toEqual(
    [],
  );
  expect(
    profileDrift(twoSessions(ONE, TWO), twoSessions(THREE, FOUR, FOUR), example).entries.map(
      (entry) => entry.path,
    ),
  ).toEqual(["request.turn.body.metadata.user_id"]);
});

// A plug-in member's live request under `request.members` continued a session of its own, named under `sessions.members`.
function withMember(profile: Profile, session: string, carried = session): Profile {
  return {
    ...profile,
    request: {
      ...profile.request,
      members: {
        [memberNameOf("inline", "the test's members")]: live({
          model: "{model}",
          metadata: { user_id: carried },
        }),
      },
    },
    sessions: {
      ...profile.sessions,
      members: { [memberNameOf("inline", "the test's members")]: session },
    },
  };
}

test("a member's live request masks the session it continued like the three fixed requests: two builds' member sessions are no drift, a member request naming the turn's session is drift at its own path", () => {
  const one = withMember(twoSessions(ONE, TWO), THREE);
  expect(profileDrift(one, withMember(twoSessions(FOUR, FOUR), FOUR), example).entries).toEqual([]);
  expect(
    profileDrift(one, withMember(twoSessions(FOUR, FOUR), THREE, FOUR), example).entries.map(
      (entry) => entry.path,
    ),
  ).toEqual(["request.members.inline.body.metadata.user_id"]);
});

test("an unowned measured leaf is the harness's own whatever the grammar owns: a per-home value no rule names (a device id) is no drift at a leaf either profile names or the rebuild's runs varied in, and drift at one neither did", () => {
  const byContext = {
    unstableSpan: spanNamer([{ pattern: /(?<=sid=[0-9a-f-]{36};stamp=)\d+/g, kind: "stamp" }]),
  };
  const device = (id: string): Profile => stamped(ONE, id.repeat(16));
  const unlisted = (id: string): Profile => ({ ...device(id), unstable_leaves: [] });

  expect(profileDrift(stamped(ONE, "10"), stamped(TWO, "11"), byContext).entries).toEqual([]);
  expect(profileDrift(stamped(ONE, "10"), stamped(TWO, "11"), example).entries).toEqual([]);
  expect(profileDrift(device("a1b2"), device("c3d4"), example).entries).toEqual([]);
  expect(profileDrift(unlisted("a1b2"), unlisted("c3d4"), example, [MINTED_LEAF]).entries).toEqual(
    [],
  );
  expect(
    profileDrift(unlisted("a1b2"), unlisted("c3d4"), example).entries.map((entry) => entry.path),
  ).toEqual(["request.turn.body.metadata.user_id"]);
});

// The fixed text around an owned token is the check's to judge: a changed character beside the id passed while
// every measured leaf was set aside whole. A leaf either build measured as varying past its grammar is still set
// aside whole, and so is one the rebuild's runs varied in without owning it; `bare` is a build with neither
// pattern persisted. A rebuild that measured the leaf, owned or not, varied in it too, so its `varied` list names
// the leaf as the build's does: the owned leaves come out of that list, never the list out of them. A header is
// such a leaf as a body key is, and an unlisted leaf changed is drift.
test.each(LOCATIONS)(
  "an owned token at %s is held to the grammar: another id is no drift, a fixed character changed beside it is that leaf's drift, the same change at a leaf a build saw vary past the grammar is set aside whole, and an unlisted leaf changed is drift",
  (_where, leaf) => {
    const path = `request.turn.${leaf}`;
    const bare = (id: string, prefix?: string): Profile => ({
      ...marked(leaf, id, false, prefix),
      unstable_leaves: [],
    });
    const paths = (stored: Profile, rebuilt: Profile, varied: string[] = []): string[] =>
      profileDrift(stored, rebuilt, MINTING_NAMER, varied).entries.map((entry) => entry.path);

    expect(paths(marked(leaf, ONE, true), marked(leaf, TWO, true), [leaf])).toEqual([]);
    expect(paths(marked(leaf, ONE, true), marked(leaf, TWO, true, "Req="), [leaf])).toEqual([path]);
    expect(paths(marked(leaf, ONE, true), bare(TWO, "Req="))).toEqual([path]);
    expect(paths(bare(ONE), marked(leaf, TWO, true, "Req="), [leaf])).toEqual([path]);
    expect(paths(marked(leaf, ONE, false), marked(leaf, TWO, false, "Req="), [leaf])).toEqual([]);
    expect(paths(marked(leaf, ONE, true), marked(leaf, TWO, false, "Req="), [leaf])).toEqual([]);
    expect(paths(marked(leaf, ONE, false), marked(leaf, TWO, true, "Req="), [leaf])).toEqual([]);
    expect(paths(marked(leaf, ONE, true), bare(TWO, "Req="), [leaf])).toEqual([]);
    expect(paths(bare(ONE), bare(TWO))).toEqual([path]);
  },
);

// The query is a leaf of the live request too, one no grammar names and no build measures as varying.
test("a changed query is drift of the request's query leaf", () => {
  const queried = (query: string): Profile =>
    exampleProfile({
      request: {
        turn: live({ model: "{model}" }, { query, headers: {} }),
        compact: null,
        members: {},
        process: null,
      },
    });
  const paths = (stored: Profile, rebuilt: Profile): string[] =>
    profileDrift(stored, rebuilt, MINTING_NAMER).entries.map((entry) => entry.path);

  expect(paths(queried("beta=true"), queried("beta=true"))).toEqual([]);
  expect(paths(queried("beta=true"), queried(""))).toEqual(["request.turn.query"]);
});

test("a first-turn framing is held to the grammar: another clock inside its text or its blocks is no drift, a character changed beside the clock is that text's drift, and under a grammar naming no clock the clock is drift", () => {
  const clock = { unstableSpan: spanNamer([ISO_TIMESTAMP]) };
  const first = "2026-01-01T10:00:00+00:00";
  const second = "2026-01-02T11:30:45+00:00";
  const paths = (stored: Profile, rebuilt: Profile, namer = clock): string[] =>
    profileDrift(stored, rebuilt, namer).entries.map((entry) => entry.path);

  expect(paths(framed(first), framed(second))).toEqual([]);
  expect(paths(framed(first), framed(second, "</REQUEST>"))).toEqual([
    "wrapping.first_turn.text.suffix",
  ]);
  expect(paths(framed(first), framed(second), example)).toEqual([
    "wrapping.first_turn.blocks_before[0].text",
    "wrapping.first_turn.text.suffix",
  ]);
});

// A message the harness added on its own timing (a listing announced again on a later turn of one process) stands
// in one build's process body and not the other's, the turn's cache mark moved onto it, and leaves that build an
// unstable row of its kind: the check lifts the message off as the build's comparison does and reads the row as a
// named kind, so neither is drift either way; under a grammar declaring no such message both are drift.
test("a declared message in one build's process body alone, the mark moved onto it, and the row it left are no drift either way; undeclared, the body's messages and the row drift", () => {
  const listing =
    "The following skills are available for use with the Skill tool:\n\n- greet: Say hello in style";
  const announcing = {
    unstableSpan: spanNamer(
      [],
      [
        {
          kind: "skill-listing",
          role: "system",
          pattern: /The following skills are available for use with the Skill tool:\n\n- [^\n]*/g,
          history: "continuous",
        },
      ],
    ),
  };
  const mark = { cache_control: { type: "ephemeral" } };
  const row: UnstableRow = {
    kind: "skill-listing",
    where: "placed user turn 2 as one process: body.messages[2]",
    span: { start: 0, end: listing.length },
    excerpt: `${listing.slice(0, 40)}...`,
  };
  const withProcess = (messages: JsonObject[], rows: UnstableRow[] = []): Profile =>
    exampleProfile(
      {
        request: {
          turn: live({ model: "{model}" }),
          compact: null,
          members: {},
          process: live({ model: "{model}", messages }),
        },
        sessions: { ...EXAMPLE_FIELDS.sessions, process: "session-process" },
      },
      [],
      [],
      rows,
    );
  // The opening's listing, which both builds' bodies carry, then the user's text; one build's harness announced
  // the listing again after it.
  const opening = { role: "system", content: listing };
  const plain = withProcess([
    opening,
    { role: "user", content: [{ type: "text", text: "Say hello.", ...mark }] },
  ]);
  const announced = withProcess(
    [
      opening,
      { role: "user", content: "Say hello." },
      { role: "system", content: [{ type: "text", text: listing, ...mark }] },
    ],
    [row],
  );
  const paths = (stored: Profile, rebuilt: Profile, namer = announcing): string[] =>
    profileDrift(stored, rebuilt, namer).entries.map((entry) => entry.path);
  // The same message in the resumed turn's body: a resume reads the harness's rows, so the lift reads nothing there.
  const withTurn = (messages: JsonObject[]): Profile =>
    exampleProfile({
      request: {
        turn: live({ model: "{model}", messages }),
        compact: null,
        members: {},
        process: null,
      },
    });

  expect(paths(announced, plain)).toEqual([]);
  expect(paths(plain, announced)).toEqual([]);
  expect(paths(announced, plain, example)).toEqual([
    "request.process.body.messages",
    "gaps.unstable[0]",
  ]);
  // The user's text drifted beside the lifted listing: each side's path is its own body's, the string content the
  // mark opened on the announcing build's side, the block's text on the other, whichever build is which.
  const announcedHi = withProcess(
    [
      opening,
      { role: "user", content: "Say hi." },
      { role: "system", content: [{ type: "text", text: listing, ...mark }] },
    ],
    [row],
  );
  const storedHi = profileDrift(announcedHi, plain, announcing);
  expect(storedHi.entries.map((entry) => entry.path)).toEqual([
    "request.process.body.messages[1].content",
  ]);
  expect(storedHi.report).toContain(
    "--- request.process.body.messages[1].content\tstored\n+++ request.process.body.messages[1].content[0].text\trebuilt\n",
  );
  const rebuiltHi = profileDrift(plain, announcedHi, announcing);
  expect(rebuiltHi.entries.map((entry) => entry.path)).toEqual([
    "request.process.body.messages[1].content[0].text",
  ]);
  expect(rebuiltHi.report).toContain(
    "--- request.process.body.messages[1].content[0].text\tstored\n+++ request.process.body.messages[1].content\trebuilt\n",
  );
  // A key one build alone holds under the block the other's mark opened is at that build's own path on both sides.
  const extra = withProcess([
    opening,
    { role: "user", content: [{ type: "text", text: "Say hello.", ...mark, extra: 1 }] },
  ]);
  const onlyRebuilt = profileDrift(announced, extra, announcing);
  expect(onlyRebuilt.entries.map((entry) => entry.path)).toEqual([
    "request.process.body.messages[1].content[0].extra",
  ]);
  expect(onlyRebuilt.report).toContain(
    "--- request.process.body.messages[1].content[0].extra\tstored\n+++ request.process.body.messages[1].content[0].extra\trebuilt\n",
  );
  const onlyStored = profileDrift(extra, announced, announcing);
  expect(onlyStored.entries.map((entry) => entry.path)).toEqual([
    "request.process.body.messages[1].content[0].extra",
  ]);
  expect(onlyStored.report).toContain(
    "--- request.process.body.messages[1].content[0].extra\tstored\n+++ request.process.body.messages[1].content[0].extra\trebuilt\n",
  );
  expect(
    paths(
      withTurn([
        opening,
        { role: "user", content: "Say hello." },
        { role: "system", content: [{ type: "text", text: listing, ...mark }] },
      ]),
      withTurn([
        opening,
        { role: "user", content: [{ type: "text", text: "Say hello.", ...mark }] },
      ]),
    ),
  ).toEqual(["request.turn.body.messages"]);
});

// An unstable row is identified by its kind and its place; its span and excerpt are what one build measured
// there. A row one side alone holds is the harness's own where the grammar names its kind (one build's two runs
// agreed where the other's did not), and drift where no rule names it. The body's leaf, measured, is set aside.
test.each([
  ["another id, the same place", {}, MINTING_NAMER, []],
  ["another id, the grammar owning nothing", {}, example, []],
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
  ).toEqual(["request.turn.body.metadata.user_id"]);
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

test("a row and a leaf one build alone measured are no drift either way where the grammar names the kind, the leaf held to the grammar; under a grammar naming no kind the row is drift, and so is the leaf a build measured as the grammar's own", () => {
  const reminders = { unstableSpan: claudeCodeSpans };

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
    "request.compact.body.messages[0].content",
    "request.turn.body.messages[0].content",
    "gaps.unstable[0]",
  ]);
});

// A profile with its unverified rows replaced, its shape decided again by its open list.
function withUnverified(profile: Profile, unverified: readonly UnverifiedGap[]): Profile {
  return profileOf(profile, { ...profile.gaps, unverified });
}

// A profile whose census listed a model string spelled in a reminder (`reminded`'s body), beside a wrapping row
// every build lists; `leaf` is the wire leaf its two runs varied in, where one build's did.
function censused(
  row: boolean,
  leaf: boolean,
  site: UnverifiedGap = {
    kind: UNDECLARED_SITE_KIND,
    note: 'model "notes" at request.turn.body.messages[*].content',
    wire: { request: ["turn"], leaf: "body.messages[*].content" },
  },
): Profile {
  const wrapping: Gap = {
    kind: "wrapping",
    note: "fewer than two distinct tool results to read a framing from",
  };
  const listed: UnverifiedGap[] = row ? [wrapping, site] : [wrapping];

  return withUnverified(reminded("notes.txt", leaf), listed);
}

test(
  "an undeclared-site row one build alone lists at a leaf the other measured as varying is no drift either way; " +
    "one at a leaf neither measured, or an unverified row of another kind on one side, is drift at its place; " +
    "the rows' order is none; a request leaf's drift is matched by its request and leaf apart",
  () => {
    const reminders = { unstableSpan: claudeCodeSpans };
    const paths = (stored: Profile, rebuilt: Profile): string[] =>
      profileDrift(stored, rebuilt, reminders).entries.map((entry) => entry.path);

    expect(paths(censused(true, false), censused(false, true))).toEqual([]);
    expect(paths(censused(false, true), censused(true, false))).toEqual([]);
    expect(paths(censused(true, false), censused(false, false))).toEqual(["gaps.unverified[1]"]);
    expect(paths(censused(false, false), censused(true, false))).toEqual(["gaps.unverified[1]"]);
    expect(
      paths(
        censused(true, false, { kind: UNDECLARED_SITE_KIND, note: 'model "notes" at prompt.text' }),
        censused(false, true),
      ),
    ).toEqual(["gaps.unverified[1]"]);
    // A row under a member is read by its typed wire leaf, never by its printed path: with members `a` and `a.body`
    // the path `request.members.a.body.body.messages[*].content` reads as `a` with a leaf no build measured to any
    // split of the text, while the row names its request (`a.body`) and leaf, so a leaf the other build measured as
    // varying is no drift under `a.body` either.
    const paired = (profile: Profile): Profile => ({
      ...profile,
      request: {
        ...profile.request,
        members: {
          [memberNameOf("a", "the test's members")]: live({ model: "{model}" }),
          [memberNameOf("a.body", "the test's members")]: live({ model: "{model}" }),
        },
      },
      sessions: {
        ...profile.sessions,
        members: {
          [memberNameOf("a", "the test's members")]: "session-a",
          [memberNameOf("a.body", "the test's members")]: "session-a-body",
        },
      },
    });
    const underMember: UndeclaredSiteGap = {
      kind: UNDECLARED_SITE_KIND,
      note: 'model "notes" at request.members.a.body.body.messages[*].content',
      wire: {
        request: ["members", memberNameOf("a.body", "the test's members")],
        leaf: "body.messages[*].content",
      },
    };
    expect(
      paths(paired(censused(true, false, underMember)), paired(censused(false, true))),
    ).toEqual([]);
    expect(
      paths(paired(censused(true, false, underMember)), paired(censused(false, false))),
    ).toEqual(["gaps.unverified[1]"]);
    // A request leaf's drift is matched by its request and leaf apart: member `a`'s leaf `body.body.note` is no
    // `body.note` of member `a.body`, though the two print alike, so an unowned `body.note` sets the second aside
    // and leaves the first as drift at its path.
    const nested = (note: string, memberNote: string): Profile => {
      const base = censused(false, false);

      return {
        ...base,
        request: {
          ...base.request,
          members: {
            a: live({ model: "{model}", body: { note } }),
            "a.body": live({ model: "{model}", note: memberNote }),
          },
        },
        sessions: { ...base.sessions, members: { a: "session-a", "a.body": "session-a-body" } },
        unstable_leaves: ["body.note"],
      };
    };
    expect(paths(nested("one", "x"), nested("two", "x"))).toEqual([
      "request.members.a.body.body.note",
    ]);
    expect(paths(nested("one", "x"), nested("one", "y"))).toEqual([]);
    const other: Gap = { kind: "compaction", note: "fresh: the suite has no compact step" };
    const listed = censused(true, false);
    const rows = listed.gaps.unverified;
    expect(paths(listed, withUnverified(listed, [...rows].reverse()))).toEqual([]);
    expect(paths(listed, withUnverified(listed, [...rows, other]))).toEqual(["gaps.unverified[2]"]);
  },
);

// A message's blocks in another order: the probe's two-call turn lands its two results as they finish, so two
// builds may carry them swapped while neither build's own two runs did.
function resulted(blocks: readonly JsonObject[]): Profile {
  return exampleProfile({
    request: {
      turn: live({ model: "{model}", messages: [{ role: "user", content: [...blocks] }] }),
      compact: null,
      members: {},
      process: null,
    },
  });
}

test("a message's blocks in another order are the harness's own: two tool results swapped are no drift, their content a text or a block list, one of them changed is that leaf's drift, and the tools list reordered is drift", () => {
  const first = { type: "tool_result", tool_use_id: "call-1", content: "alpha" };
  const second = { type: "tool_result", tool_use_id: "call-2", content: "beta" };
  const blocks = (result: typeof first): JsonObject => ({
    ...result,
    content: [{ type: "text", text: result.content }],
  });

  expect(
    profileDrift(resulted([first, second]), resulted([second, first]), example).entries,
  ).toEqual([]);
  expect(
    profileDrift(
      resulted([blocks(first), blocks(second)]),
      resulted([blocks(second), blocks(first)]),
      example,
    ).entries,
  ).toEqual([]);
  expect(
    profileDrift(
      resulted([first, second]),
      resulted([first, { ...second, content: "gamma" }]),
      example,
    ).entries.map((entry) => entry.path),
  ).toEqual(["request.turn.body.messages[0].content[1].content"]);

  const tools = exampleProfile().tools;
  const writer = { ...tools[0], name: "write_file" } as Tool;

  expect(
    profileDrift(
      exampleProfile({ tools: [...tools, writer] }),
      exampleProfile({ tools: [writer, ...tools] }),
      example,
    ).entries.map((entry) => entry.path),
  ).toEqual(["tools[0].name", "tools[1].name"]);
});

// The piece the harness folds after a batch's last tool result rides with the batch, so two builds whose parallel
// results landed in the other order carry it on different results, a block after the batch standing on both sides.
// The fold's evidence is the blank-line seam, text after it, and the trimmed result before it, so a tail two
// changed results share, whitespace alone after a blank line, a changed separator, or a fold that kept the
// result's whitespace at either end lifts nothing.
test(
  "a swapped batch with the folded piece on its last result is the harness's own, as text or blocks; " +
    "a changed result, another piece, the piece on one side, a shared character tail, a whitespace tail, " +
    "a changed seam, or kept leading spaces is drift",
  () => {
    const gamma = "     1\tgamma\n     2\t";
    const next = { type: "text", text: "Next." };
    const paths = (stored: readonly ToolResult[], rebuilt: readonly ToolResult[]): string[] =>
      profileDrift(resulted(stored), resulted(rebuilt), example).entries.map((entry) => entry.path);
    const batch = [0, 1].flatMap((at) => [
      `request.turn.body.messages[0].content[${at}].content`,
      `request.turn.body.messages[0].content[${at}].tool_use_id`,
    ]);

    expect(
      paths([FIRST_RESULT, folded(SECOND_RESULT)], [SECOND_RESULT, folded(FIRST_RESULT)]),
    ).toEqual([]);
    expect(
      paths(
        [asBlocks(FIRST_RESULT), folded(asBlocks(SECOND_RESULT))],
        [asBlocks(SECOND_RESULT), folded(asBlocks(FIRST_RESULT))],
      ),
    ).toEqual([]);
    expect(
      profileDrift(
        resulted([FIRST_RESULT, folded(SECOND_RESULT), next]),
        resulted([SECOND_RESULT, folded(FIRST_RESULT), next]),
        example,
      ).entries,
    ).toEqual([]);
    expect(
      paths([FIRST_RESULT, folded(SECOND_RESULT)], [FIRST_RESULT, folded(result("call-2", gamma))]),
    ).toEqual(["request.turn.body.messages[0].content[1].content"]);
    expect(
      paths(
        [FIRST_RESULT, folded(SECOND_RESULT)],
        [SECOND_RESULT, folded(result("call-1", gamma))],
      ),
    ).toEqual(batch);
    expect(
      paths(
        [FIRST_RESULT, folded(SECOND_RESULT)],
        [SECOND_RESULT, folded(FIRST_RESULT, PIECE.replace("14998760", "14998761"))],
      ),
    ).toEqual(batch);
    expect(paths([FIRST_RESULT, folded(SECOND_RESULT)], [SECOND_RESULT, FIRST_RESULT])).toEqual(
      batch,
    );
    expect(
      paths(
        [FIRST_RESULT, result("call-2", "420")],
        [result("call-2", "42"), result("call-1", "     1\talpha\n     2\t0")],
      ),
    ).toEqual(batch);
    expect(
      paths(
        [FIRST_RESULT, result("call-2", "1\tbeta\n     2\n\n  ")],
        [SECOND_RESULT, result("call-1", "1\talpha\n     2\n\n  ")],
      ),
    ).toEqual(batch);
    expect(
      paths(
        [FIRST_RESULT, folded(SECOND_RESULT)],
        [SECOND_RESULT, result("call-1", `1\talpha\n     2\n\n\n${PIECE}`)],
      ),
    ).toEqual(batch);
    expect(
      paths(
        [FIRST_RESULT, folded(SECOND_RESULT)],
        [SECOND_RESULT, result("call-1", `1\talpha\n     2\t\n\n${PIECE}`)],
      ),
    ).toEqual(batch);
    expect(
      paths(
        [FIRST_RESULT, folded(SECOND_RESULT)],
        [SECOND_RESULT, result("call-1", `     1\talpha\n     2\n\n${PIECE}`)],
      ),
    ).toEqual(batch);
  },
);

// The body's own lists are the request's order, which the derive reads back (codex clones the last input item
// as the next turn's), so a swap there is a difference; the parts inside one item are a message's blocks.
test("the body's own lists keep their order: two input items swapped are drift, the parts inside one item swapped are not, an item of another type is drift, and a namespace's tools swapped are drift", () => {
  const item = (role: string, text: string): JsonObject => ({
    type: "message",
    role,
    content: [{ type: "input_text", text }],
  });
  const turn = (input: readonly JsonObject[]): Profile =>
    exampleProfile({
      request: {
        turn: live({ model: "{model}", input: [...input] }),
        compact: null,
        members: {},
        process: null,
      },
    });
  const user = item("user", "First.");
  const reply = item("assistant", "Done.");
  const parts = (texts: readonly string[]): JsonObject => ({
    ...user,
    content: texts.map((text) => ({ type: "input_text", text })),
  });

  expect(
    profileDrift(turn([user, reply]), turn([reply, user]), example).entries.map(
      (entry) => entry.path,
    ),
  ).toEqual([
    "request.turn.body.input[0].content[0].text",
    "request.turn.body.input[0].role",
    "request.turn.body.input[1].content[0].text",
    "request.turn.body.input[1].role",
  ]);
  expect(
    profileDrift(turn([parts(["a", "b"])]), turn([parts(["b", "a"])]), example).entries,
  ).toEqual([]);
  expect(
    profileDrift(
      turn([user, reply]),
      turn([user, { ...reply, type: "function_call" }]),
      example,
    ).entries.map((entry) => entry.path),
  ).toEqual(["request.turn.body.input[1].type"]);

  const namespace = (names: readonly string[]): JsonObject => ({
    type: "namespace",
    name: "agents",
    tools: names.map((name) => ({ type: "function", name })),
  });
  const tooled = (tools: readonly JsonObject[]): Profile =>
    exampleProfile({
      request: {
        turn: live({ model: "{model}", input: [user], tools: [...tools] }),
        compact: null,
        members: {},
        process: null,
      },
    });

  expect(
    profileDrift(
      tooled([namespace(["spawn", "send"])]),
      tooled([namespace(["send", "spawn"])]),
      example,
    ).entries.map((entry) => entry.path),
  ).toEqual([
    "request.turn.body.tools[0].tools[0].name",
    "request.turn.body.tools[0].tools[1].name",
  ]);
});

test.each([
  ["the other run's ids, paths, and duration, nested and in a list", { user: OTHER_RUN }, []],
  ["a field added", { user: { ...RECORD, extra: "" } }, ["exemplars.user.extra"]],
  [
    "a field of another type",
    { user: { ...RECORD, compactMetadata: { ...RECORD.compactMetadata, durationMs: "12" } } },
    ["exemplars.user.compactMetadata.durationMs"],
  ],
  ["a flag flipped", { user: { ...RECORD, done: false } }, ["exemplars.user.done"]],
  [
    "a list of another length",
    { user: { ...RECORD, compactMetadata: { ...RECORD.compactMetadata, uuids: [ONE, TWO] } } },
    ["exemplars.user.compactMetadata.uuids"],
  ],
  ["a kind added", { user: RECORD, tool: { type: "tool" } }, ["exemplars.tool"]],
])("a rebuilt exemplar with %s", (_name, rebuilt, paths) => {
  expect(
    profileDrift(
      exampleProfile({ exemplars: { user: RECORD } }),
      exampleProfile({ exemplars: rebuilt }),
      example,
    ).entries.map((entry) => entry.path),
  ).toEqual(paths);
});

// A stored profile built under other derive rules is drift at that field's name, so `profile check` says which digest
// moved before the bodies are read; a rebuild carries the current one.
test("a stored profile built under other derive rules shows rules_digest as drift by name", async () => {
  const drift = profileDrift(
    exampleProfile({ rules_digest: "sha256:0" }),
    exampleProfile(),
    example,
  );

  expect(drift.entries.map((entry) => entry.path)).toEqual(["rules_digest"]);
  expect(drift.report).toContain("--- rules_digest\tstored\n+++ rules_digest\trebuilt\n");
  expect(drift.report).toContain("\n-sha256:0\n");
  expect(drift.report).toContain(`\n+${await rulesDigest(example.name)}\n`);
});

// A settings source is the profile's record of what it was measured against: a changed url or digest is drift
// (the rebuild read another schema), while the fetch stamp is the build's own and never drift.
test("a settings source's changed digest is drift at its path, its fetch stamp alone is not", () => {
  const stored = fixtureProfile(claudeCode);
  const surface = stored.settings;
  if (surface === null) throw new Error("the fixture profile declares no settings surface");
  const [source, ...rest] = surface.sources;
  const rebuilt = (changes: Partial<typeof source>): Profile => ({
    ...stored,
    settings: { ...surface, sources: [{ ...source, ...changes }, ...rest] },
  });

  expect(
    profileDrift(stored, rebuilt({ fetched_at: "2027-01-02T00:00:00.000Z" }), claudeCode),
  ).toEqual({ entries: [], report: "" });
  expect(
    profileDrift(stored, rebuilt({ digest: "sha256:1" }), claudeCode).entries.map(
      (entry) => entry.path,
    ),
  ).toEqual(["settings.sources[0].digest"]);
});

test("a rebuild that differs only in built_at, binary and os is no drift", () => {
  const stored = exampleProfile();
  const rebuilt = exampleProfile({
    built_at: "2026-01-03T00:00:00.000Z",
    binary: "/tmp/x/example",
    os: "linux 7.0.0-1024-azure",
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

// A declared leaf is owned in the check by its declaring rule alone, in no list: the minting grammar declares the
// clock's leaf for its timestamp rule, so another instant there is no drift and an id in its place is.
test("a declared leaf's difference is the declaring rule's alone in the check, in no list: another instant in the stamp is no drift, an id there is", () => {
  const stamped = (value: string): Profile =>
    exampleProfile({
      request: {
        turn: live({ model: "{model}", metadata: { stamped_at: value } }),
        compact: null,
        members: {},
        process: null,
      },
    });

  expect(
    profileDrift(stamped("2026-01-02T10:00:00Z"), stamped("2026-01-02T10:00:01Z"), MINTING_NAMER)
      .entries,
  ).toEqual([]);
  expect(
    profileDrift(stamped(ONE), stamped(TWO), MINTING_NAMER).entries.map((entry) => entry.path),
  ).toEqual([`request.turn.${STAMPED_LEAF}`]);
});
