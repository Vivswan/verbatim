// The session record's fields, per shipped plug-in, measured through each store's own writer and reader on its
// fixture session: `start_time`, `end_time`, and `final_metrics` are the file's derivation from the trajectories
// that name the session, so a value equal to it passes (a time by its instant) and another is refused by its path;
// `title`, `principal`, `tags`, and `extensions` are refused by path where the store has no column for them, and a
// session record other than the root's whole; the drop `to --drop-unsupported` runs (writeLessRefused) lists exactly
// those paths,
// and the read-back carries none of them. opencode's title column is the one carried field, both of its shapes
// pinned below. The example carries the record whole (tests/harnesses/example/session/write.test.ts).

import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { difference, omit } from "es-toolkit";
import { rootTrajectory } from "../../../src/atif/document/model.ts";
import type { Session, SessionRecord } from "../../../src/atif/document/records.ts";
import { harness as antigravity } from "../../../src/harnesses/antigravity/harness/harness.ts";
import { readTrajectory as readAntigravity } from "../../../src/harnesses/antigravity/session/read.ts";
import { harness as claudeCode } from "../../../src/harnesses/claude-code/harness/harness.ts";
import { harness as codex } from "../../../src/harnesses/codex/harness/harness.ts";
import { type Harness, writeLessRefused } from "../../../src/harnesses/contract/harness/harness.ts";
import type { SessionDocument } from "../../../src/harnesses/contract/records/records.ts";
import { rootIndex } from "../../../src/harnesses/contract/walk/paths.ts";
import {
  SESSION_STORE_FIELDS,
  type SessionStoreField,
  UnsupportedFieldsError,
} from "../../../src/harnesses/contract/walk/walk.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import type { Profile } from "../../../src/profile/store/records.ts";
import { documentRead } from "../../helpers/atif/stream.ts";
import { asWritten } from "../../helpers/contract/derived.ts";
import { placedAt } from "../../helpers/contract/placement.ts";
import { underProfile } from "../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";
import { fixtureDb, withScratch } from "../antigravity/harness/shared.ts";
import { fixture as claudeCodeFixture } from "../claude-code/harness/refusal-cases.ts";
import { readFixtureDocument } from "../codex/harness/fixtures.ts";
import { fixtureDocument } from "../opencode/harness/store.ts";
import { planted, without } from "./record-contract.ts";

// Every case writes the fixture session to its store and reads it back, so the file runs under the store cap.
setDefaultTimeout(STORE_CAP);

// The workspace a written session claims when the fixture's trajectory names no cwd.
const WORKSPACE = "/home/example/project";
const HOUR_MS = 3_600_000;

/** A value of each field no store but the example carries, planted on the record. */
const PLANTED: Readonly<Record<SessionStoreField, Session[SessionStoreField]>> = {
  title: "A title from the record",
  principal: { identifier: "example-user" },
  tags: ["example"],
  extensions: { "com.example.vendor": { example: true } },
};

/** One shipped plug-in: the profile its writer clones, its fixture session, and the record's fields its store has a column for. */
interface Store {
  readonly plugin: Harness;
  readonly profile: Profile;
  readonly fixture: () => Promise<SessionDocument>;
  readonly carried: readonly SessionStoreField[];
}

const STORES: readonly Store[] = [
  {
    plugin: codex,
    profile: fixtureProfile(codex),
    fixture: () => readFixtureDocument("tool-calls.jsonl"),
    carried: [],
  },
  {
    plugin: claudeCode,
    profile: fixtureProfile(claudeCode),
    fixture: async () => claudeCodeFixture(),
    carried: [],
  },
  {
    plugin: opencode,
    profile: fixtureProfile(opencode),
    fixture: () => fixtureDocument(),
    carried: ["title"],
  },
  {
    plugin: antigravity,
    profile: fixtureProfile(antigravity),
    fixture: () => withScratch((dir) => readAntigravity(fixtureDb(dir))),
    carried: [],
  },
];

const CASES = STORES.map((store) => [store.plugin.name, store] as const);

function first(document: SessionDocument): SessionRecord {
  const [record] = document.trajectory.sessions;
  if (record === undefined) throw new Error("the document has no session record");

  return record;
}

/** The document with its first session record's fields replaced by `session`, and `more` records after it. */
function withSession(
  document: SessionDocument,
  session: Session,
  more: readonly SessionRecord[] = [],
): SessionDocument {
  const record = { ...first(document), session };

  return { ...document, trajectory: { ...document.trajectory, sessions: [record, ...more] } };
}

/** The document with its root trajectory's title set to `title`, or taken off for undefined. */
function withRootTitle(document: SessionDocument, title: string | undefined): SessionDocument {
  const keys = ["trajectories", rootIndex(document.trajectory), "trajectory", "title"];

  return title === undefined ? without(document, keys) : planted(document, keys, title);
}

function shifted(time: string, ms: number): string {
  return new Date(Date.parse(time) + ms).toISOString();
}

function workspaceOf(document: SessionDocument): string {
  return rootTrajectory(document.trajectory).trajectory.environments?.[0]?.cwd ?? WORKSPACE;
}

/** The paths the writer refuses the document by, sorted; none when it writes. */
async function refusedBy(store: Store, document: SessionDocument, home: string): Promise<string[]> {
  const target = placedAt(home, workspaceOf(document));
  try {
    await store.plugin.session.write(document, store.profile, target, underProfile(store.profile));
  } catch (error) {
    if (error instanceof UnsupportedFieldsError) return [...error.paths].toSorted();
    throw error;
  }

  return [];
}

/** The document written less what its writer refuses, the dropped paths sorted, and the store's reading of it. */
async function roundTrip(
  store: Store,
  document: SessionDocument,
  home: string,
): Promise<{ readonly dropped: string[]; readonly back: SessionDocument }> {
  const workspace = workspaceOf(document);
  const target = placedAt(home, workspace);
  const outcome = await writeLessRefused(
    store.plugin,
    document,
    store.profile,
    target,
    underProfile(store.profile),
  );
  const back = await documentRead(store.plugin.session, home, outcome.written.sessionId);

  return { dropped: outcome.dropped.map((field) => field.path).toSorted(), back };
}

// The fixture as `to` reads it, every derived field of the session record filled.
async function hydratedFixture(store: Store): Promise<SessionDocument> {
  const { trajectory, blobs } = await store.fixture();

  return { trajectory: asWritten(trajectory), blobs };
}

test.each(CASES)(
  "%s: the session record's start, end, and rollup pass as the file derives them, a time by its instant, and refuse by path with another value, which the drop takes",
  async (name, store) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-record-"));
    const given = await hydratedFixture(store);
    const session = first(given).session;
    const { start_time, end_time, final_metrics } = session;
    if (start_time === undefined || end_time === undefined || final_metrics === undefined) {
      throw new Error(`${name}: the hydrated fixture lacks a derived session field`);
    }

    expect(await refusedBy(store, given, join(scratch.path, "given")), "as given").toEqual([]);
    const respelled = start_time.replace(/\.000Z$/, "Z").replace(/Z$/, "+00:00");
    const spelled = withSession(given, { ...session, start_time: respelled });
    expect(await refusedBy(store, spelled, join(scratch.path, "respelled")), respelled).toEqual([]);

    const differing: readonly (readonly [keyof Session, Session])[] = [
      ["start_time", { ...session, start_time: shifted(start_time, -HOUR_MS) }],
      ["end_time", { ...session, end_time: shifted(end_time, HOUR_MS) }],
      ["final_metrics", { ...session, final_metrics: { ...final_metrics, total_steps: 999 } }],
    ];
    for (const [key, edited] of differing) {
      const path = `sessions[0].session.${key}`;
      const document = withSession(given, edited);
      expect(await refusedBy(store, document, join(scratch.path, key)), key).toEqual([path]);
      const { dropped, back } = await roundTrip(store, document, join(scratch.path, `${key}-less`));
      expect(dropped, key).toEqual([path]);
      expect(asWritten(back.trajectory).sessions[0]?.session[key], key).toEqual(session[key]);
    }
  },
);

test.each(CASES)(
  "%s: the session record's fields the store has no column for refuse by path and drop with the flag, a record other than the root's whole, and the read-back carries none of them",
  async (_name, store) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-record-"));
    const given = await hydratedFixture(store);
    const uncarried = difference(SESSION_STORE_FIELDS, store.carried);
    const planted: Session = {
      ...first(given).session,
      ...Object.fromEntries(uncarried.map((key) => [key, PLANTED[key]])),
    };
    const second: SessionRecord = {
      type: "session",
      session_id: "a-second-session",
      session: { title: "A second record" },
    };
    const document = withSession(given, planted, [second]);
    const expected = [
      ...uncarried.map((key) => `sessions[0].session.${key}`),
      "sessions[1]",
    ].toSorted();

    expect(await refusedBy(store, document, join(scratch.path, "planted"))).toEqual(expected);
    const { dropped, back } = await roundTrip(store, document, join(scratch.path, "less"));
    expect(dropped).toEqual(expected);
    expect(back.trajectory.sessions).toHaveLength(1);
    for (const key of uncarried) expect(first(back).session[key], key).toBeUndefined();
  },
);

// opencode's session row has one title column, which the reader gives back on the session record and on the root
// trajectory alike: the writer fills it from the record first, from the root where the record has none, and refuses
// a root title beside another on the record, the record's standing once the root's is dropped.
test("opencode: a title on the record alone or on the root alone comes back on both, and a root title beside another on the record is refused by its path, the record's standing on the drop", async () => {
  const store = STORES.find((candidate) => candidate.plugin.name === "opencode");
  if (store === undefined) throw new Error("no opencode store");
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-record-"));
  const given = await hydratedFixture(store);
  const untitled = omit(first(given).session, ["title"]);
  const titles = (document: SessionDocument): (string | undefined)[] => [
    first(document).session.title,
    rootTrajectory(document.trajectory).trajectory.title,
  ];

  const recordOnly = withRootTitle(
    withSession(given, { ...untitled, title: "From the record" }),
    undefined,
  );
  expect(await refusedBy(store, recordOnly, join(scratch.path, "record"))).toEqual([]);
  const fromRecord = await roundTrip(store, recordOnly, join(scratch.path, "record-back"));
  expect(titles(fromRecord.back)).toEqual(["From the record", "From the record"]);

  const rootOnly = withRootTitle(withSession(given, untitled), "From the root");
  expect(await refusedBy(store, rootOnly, join(scratch.path, "root"))).toEqual([]);
  const fromRoot = await roundTrip(store, rootOnly, join(scratch.path, "root-back"));
  expect(titles(fromRoot.back)).toEqual(["From the root", "From the root"]);

  const both = withRootTitle(
    withSession(given, { ...untitled, title: "From the record" }),
    "From the root",
  );
  expect(await refusedBy(store, both, join(scratch.path, "both"))).toEqual(["title"]);
  const { dropped, back } = await roundTrip(store, both, join(scratch.path, "both-back"));
  expect(dropped).toEqual(["title"]);
  expect(titles(back)).toEqual(["From the record", "From the record"]);

  // A record title the column cannot carry (a lone surrogate) is the encoding rule's alone: the root's title
  // stands and fills the column once the record's is dropped.
  const unspellable = withRootTitle(
    withSession(given, { ...untitled, title: "\uD800" }),
    "From the root",
  );
  expect(await refusedBy(store, unspellable, join(scratch.path, "unspellable"))).toEqual([
    "sessions[0].session.title",
  ]);
  const less = await roundTrip(store, unspellable, join(scratch.path, "unspellable-back"));
  expect(less.dropped).toEqual(["sessions[0].session.title"]);
  expect(titles(less.back)).toEqual(["From the root", "From the root"]);
});

// The store's record is the root's wherever it sits: an unrelated titled record first goes whole, the root's title
// is no second title, and the row keeps it. On its own, so the title test above keeps its margin.
test("opencode: an unrelated session record first goes whole and the row keeps the root's title", async () => {
  const store = STORES.find((candidate) => candidate.plugin.name === "opencode");
  if (store === undefined) throw new Error("no opencode store");
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-session-record-"));
  const given = await hydratedFixture(store);
  const untitled = omit(first(given).session, ["title"]);
  const stray: SessionRecord = {
    type: "session",
    session_id: "a-stray-session",
    session: { title: "Stray" },
  };
  const rooted = withRootTitle(withSession(given, untitled), "From the root");
  const strayFirst: SessionDocument = {
    ...rooted,
    trajectory: { ...rooted.trajectory, sessions: [stray, ...rooted.trajectory.sessions] },
  };

  expect(await refusedBy(store, strayFirst, join(scratch.path, "stray-first"))).toEqual([
    "sessions[0]",
  ]);
  const kept = await roundTrip(store, strayFirst, join(scratch.path, "stray-first-back"));
  expect(kept.dropped).toEqual(["sessions[0]"]);
  expect([
    first(kept.back).session.title,
    rootTrajectory(kept.back.trajectory).trajectory.title,
  ]).toEqual(["From the root", "From the root"]);
});
