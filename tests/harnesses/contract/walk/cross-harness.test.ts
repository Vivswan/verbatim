// Cross-harness conversion through ATIF, no binary run: each shipped plug-in's hand-authored session fixture, read by
// its own reader, is written by every other plug-in's writer under the one drop `to --drop-unsupported` runs
// (writeLessRefused) and read back by that writer's reader.
//
// The reading is held to the law the release tier holds its round trips to: the given less the paths the writer
// named, plus only the store's own fields, its links in place, no payload of the source's namespace taken as the
// receiver's own, its blobs byte-equal.
//
// What each pair drops, summarized by kind and count, is the `cross-harness` row on the receiving harness's page
// (gaps/<name>.md), whose bullets must equal the spelling of the measurement, so the page answers what a conversion
// loses and cannot drift from the writers. A pair that cannot convert at all is pinned by its exact refusal, and a
// pinned pair that converts fails.
//
// The spec's own conformance suite goes the same way: every valid trajectories document of the pinned commit (the
// valid inputs, the consolidation, hydration and migration goldens, and the spec's example) is written by every
// plug-in's writer under the same drop and read back under the same law.
//
// Its outcome is the `conformance` row under each harness, so the page says what a caller writing ATIF from the
// spec alone meets at each store.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempDisposableSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cartesianProduct, omit, pick } from "es-toolkit";
import { ATIF_SPEC_CACHE } from "../../../../scripts/fetch_atif_conformance.ts";
import { HARNESS_GROUPS } from "../../../../scripts/run_tests.ts";
import { recordedCwd } from "../../../../src/api/session/to.ts";
import { modelOf, UnwritableDocumentError } from "../../../../src/atif/document/model.ts";
import { AtifError } from "../../../../src/atif/document/records.ts";
import { parseAtifV2 } from "../../../../src/atif/v2/read.ts";
import { harness as antigravity } from "../../../../src/harnesses/antigravity/harness/harness.ts";
import { readTrajectory as readAntigravity } from "../../../../src/harnesses/antigravity/session/read.ts";
import { harness as claudeCode } from "../../../../src/harnesses/claude-code/harness/harness.ts";
import { harness as codex } from "../../../../src/harnesses/codex/harness/harness.ts";
import {
  droppedBefore,
  type Harness,
  type Reduced,
  reduceSession,
  writeLessRefused,
  writeSession,
} from "../../../../src/harnesses/contract/harness/harness.ts";
import type { SessionDocument } from "../../../../src/harnesses/contract/records/records.ts";
import { harness as opencode } from "../../../../src/harnesses/opencode/harness/harness.ts";
import type { Profile } from "../../../../src/profile/store/records.ts";
import { messageOf } from "../../../../src/shared/error.ts";
import { type Case, caseFile, conformanceCases } from "../../../helpers/atif/conformance.ts";
import { conversionDefects } from "../../../helpers/atif/read_back.ts";
import { documentRead } from "../../../helpers/atif/stream.ts";
import { asWritten } from "../../../helpers/contract/derived.ts";
import { placedAt } from "../../../helpers/contract/placement.ts";
import { underProfile } from "../../../helpers/contract/profile-reads.ts";
import { STORE_CAP } from "../../../helpers/host/constants.ts";
import { fixtureProfile } from "../../../helpers/profile/fixtures.ts";
import {
  type ConformanceSummary,
  conformanceBullets,
  conformanceLines,
  crossBullet,
  crossHarnessLines,
  crossHarnessLinesOf,
  gapsPagePath,
  ownFieldsOf,
  SPAN_MARK,
  summarizeDropped,
} from "../../../helpers/repo/gaps_rows.ts";
import { fixtureDb, withScratch } from "../../antigravity/harness/shared.ts";
import { fixture as claudeCodeFixture } from "../../claude-code/harness/refusal-cases.ts";
import { readFixtureDocument } from "../../codex/harness/fixtures.ts";
import { fixtureDocument } from "../../opencode/harness/store.ts";

setDefaultTimeout(STORE_CAP);

// The workspace a written session claims when the fixture's trajectory names no cwd.
const WORKSPACE = "/home/example/project";

// The most words a line of the page may run to.
const WORD_CAP = 70;

/** One shipped plug-in with the profile its writer clones and its fixture session, read by its own reader. */
interface Store {
  readonly plugin: Harness;
  readonly profile: Profile;
  readonly fixture: () => Promise<SessionDocument>;
}

const STORES: readonly Store[] = [
  {
    plugin: codex,
    profile: fixtureProfile(codex),
    fixture: () => readFixtureDocument("tool-calls.jsonl"),
  },
  {
    plugin: claudeCode,
    profile: fixtureProfile(claudeCode),
    fixture: async () => claudeCodeFixture(),
  },
  {
    plugin: opencode,
    profile: fixtureProfile(opencode),
    fixture: () => fixtureDocument(),
  },
  {
    plugin: antigravity,
    profile: fixtureProfile(antigravity),
    fixture: () => withScratch((dir) => readAntigravity(fixtureDb(dir))),
  },
];

// Each store's harness with its page, the two a row test's title prints.
const STORE_PAGES = STORES.map(
  (store) => [store.plugin.name, gapsPagePath(store.plugin.name)] as const,
);

/** A document refusal as the writer typed it: the store, the path it cannot write, the reason, and the whole message. */
type Refusal = Pick<UnwritableDocumentError, "harness" | "path" | "why" | "message">;

/**
 * The pairs that cannot convert, the receiving store then the source, each with the store and the path its writer
 * refuses: antigravity's reader records a model and no provider, so the opencode writer looks that model up in its
 * provider table, finds no entry, and refuses the provider path naming the model. A pair here that converts fails
 * below, as does a refusal of a pair not here.
 */
const PINNED_REFUSALS: Readonly<Record<string, Pick<Refusal, "harness" | "path">>> = {
  "opencode from antigravity": { harness: "opencode", path: "agent.model.provider" },
};

/**
 * What one conversion came to: the paths the receiving writer dropped and the read-back's defects, or the refusal
 * the write threw.
 */
type Conversion =
  | { readonly dropped: string[]; readonly defects: string | undefined; readonly refusal?: never }
  | { readonly dropped?: never; readonly defects?: never; readonly refusal: Refusal };

function pairKey(to: string, from: string): string {
  return `${to} from ${from}`;
}

// The workspace a conversion, a reduction or an admission case claims, as `to` claims it with no directory named:
// the root trajectory's recorded cwd, else WORKSPACE standing in for the process's.
function workspaceFor(document: SessionDocument): string {
  return recordedCwd(document.trajectory) ?? WORKSPACE;
}

// The given, written by the receiving store as `to` with no directory named hands it over (the recorded cwd claimed,
// nothing relocated: a member whose subagent ran elsewhere records two cwds, which a named claim refuses by
// design), less what its writer refuses, and read back by that store's reader. The reading goes through the file
// layer as `from` writes it before the law is applied. A document no drop makes writable is the refusal; any other
// error is the writer's defect and propagates.
async function convert(given: SessionDocument, to: Store, home: string): Promise<Conversion> {
  const workspace = workspaceFor(given);
  let outcome: Awaited<ReturnType<typeof writeLessRefused>>;
  try {
    outcome = await writeLessRefused(
      to.plugin,
      given,
      to.profile,
      placedAt(home, workspace),
      underProfile(to.profile),
    );
  } catch (error) {
    if (!(error instanceof UnwritableDocumentError)) throw error;

    return { refusal: pick(error, ["harness", "path", "why", "message"]) };
  }

  const back = await documentRead(to.plugin.session, home, outcome.written.sessionId);

  const dropped = outcome.dropped.map((field) => field.path);
  const reading = { trajectory: asWritten(back.trajectory), blobs: back.blobs };

  return {
    dropped,
    defects: conversionDefects(given, dropped, reading, ownFieldsOf(to.plugin.name)),
  };
}

/** Bullets as the page spells them, a code span in backticks, for a reader of a failure. */
function spelled(lines: readonly string[]): string[] {
  return lines.map((line) => line.replaceAll(SPAN_MARK, "`"));
}

/** Every ordered pair of distinct stores, the receiving store first, then the source. */
const PAIRS: readonly (readonly [to: Store, from: Store])[] = cartesianProduct(
  STORES,
  STORES,
).filter(([to, from]) => to !== from);

// Every store's fixture, read once by its own reader and taken as `to` reads it from a file.
async function fixturesOf(): Promise<Map<string, SessionDocument>> {
  const fixtures = new Map<string, SessionDocument>();
  for (const store of STORES) {
    const { trajectory, blobs } = await store.fixture();
    fixtures.set(store.plugin.name, { trajectory: asWritten(trajectory), blobs });
  }

  return fixtures;
}

const FIXTURES = await fixturesOf();

function fixtureOf(name: string): SessionDocument {
  const fixture = FIXTURES.get(name);
  if (fixture === undefined) throw new Error(`no fixture read for ${name}`);

  return fixture;
}

// Every pair converted under one scratch directory, removed however this ends.
async function conversionsOf(): Promise<Map<string, Conversion>> {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-cross-harness-"));
  const conversions = new Map<string, Conversion>();
  for (const [to, from] of PAIRS) {
    conversions.set(
      pairKey(to.plugin.name, from.plugin.name),
      await convert(
        fixtureOf(from.plugin.name),
        to,
        join(scratch.path, "to", to.plugin.name, from.plugin.name),
      ),
    );
  }

  return conversions;
}

const conversions = await conversionsOf();

function conversionOf(to: string, from: string): Conversion {
  const conversion = conversions.get(pairKey(to, from));
  if (conversion === undefined) throw new Error(`no conversion ${pairKey(to, from)}`);

  return conversion;
}

test("every shipped plug-in has a store here, so no pair goes unconverted", () => {
  expect(STORES.map((store) => store.plugin.name).toSorted()).toEqual([...HARNESS_GROUPS]);
});

test.each(PAIRS.map(([to, from]) => [to.plugin.name, from.plugin.name]))(
  "%s writes %s's fixture, which reads back contained less the paths its writer named, or refuses as pinned",
  (to, from) => {
    const conversion = conversionOf(to, from);
    const pinned = PINNED_REFUSALS[pairKey(to, from)];
    if (pinned === undefined) {
      expect(conversion.refusal).toBeUndefined();
    } else {
      expect(conversion.refusal).toMatchObject(pinned);
      expect(conversion.refusal?.why).toContain(`"${modelOf(fixtureOf(from).trajectory)}"`);
    }
    expect(conversion.defects).toBeUndefined();
  },
);

// The page's row against the measurement: a section without the row fails before the comparison, the measured
// bullets with the failure, so a new harness's author has the lines to write; compared as the page spells them
// first, so a mismatch reads as markdown, then with the parser's span marks kept, so a backtick the page spells as
// text is no span; every line under the word cap.
function expectRowSpelled(read: () => string[], measured: readonly string[]): void {
  let lines: string[];
  try {
    lines = read();
  } catch (error) {
    throw new Error(
      `${messageOf(error)}; the measured bullets are:\n${spelled(measured).join("\n")}`,
    );
  }

  expect(spelled(lines)).toEqual(spelled(measured));
  expect(lines).toEqual([...measured]);
  expect(lines.filter((line) => line.split(/\s+/).length > WORD_CAP)).toEqual([]);
}

test.each(STORE_PAGES)(
  "%s: the cross-harness row of %s spells what the store drops of each other store's fixture, each line under the word cap",
  (harness) => {
    const measured = PAIRS.filter(([to]) => to.plugin.name === harness).map(([, from]) => {
      const { dropped, refusal } = conversionOf(harness, from.plugin.name);

      return crossBullet(
        from.plugin.name,
        dropped === undefined ? { refused: refusal.message } : summarizeDropped(dropped),
      );
    });
    expectRowSpelled(() => crossHarnessLines(harness), measured);
  },
);

/** One valid trajectories document of the spec's suite: its id as the page names it, and its text. */
interface Member {
  readonly id: string;
  readonly text: string;
}

// The documents of one suite folder: each case's `file`, read whole (a case without it fails here), under the
// case's id, with the file's name when a case holds more than one document (`kinds`).
function membersOf(suite: string, files: readonly string[]): Member[] {
  return conformanceCases(suite).flatMap((kase: Case) =>
    files.map((file) => ({
      id: files.length === 1 ? kase.id : `${kase.id}/${file.split(".")[0]}`,
      text: caseFile(kase, file),
    })),
  );
}

const CANDIDATES: readonly Member[] = [
  {
    id: "spec/v2.0/examples/session",
    text: readFileSync(
      join(ATIF_SPEC_CACHE, "spec", "v2.0", "examples", "session.atif.jsonl"),
      "utf8",
    ),
  },
  ...membersOf("v2/trajectories/valid", ["input.atif.jsonl"]),
  ...membersOf("v2/consolidation", ["expected.atif.jsonl"]),
  ...membersOf("v2/hydration", ["input.atif.jsonl", "expected.atif.jsonl"]),
  ...membersOf("v2/migration", ["expected.atif.jsonl"]),
];

/** A candidate read as a trajectories document, or the rule the ATIF reader refused it by. */
type Read =
  | { readonly member: Member; readonly given: SessionDocument; readonly rule?: never }
  | { readonly member: Member; readonly given?: never; readonly rule: string };

// A member's blobs are none, so a media part naming a digest is the writer's to refuse; the ATIF reader's typed
// refusal is the one boundary, anything else thrown is a defect and propagates.
function readMember(member: Member): Read {
  try {
    const trajectory = parseAtifV2(member.text).document;

    return { member, given: { trajectory, blobs: new Map() } };
  } catch (error) {
    if (!(error instanceof AtifError)) throw error;

    return { member, rule: error.rule };
  }
}

const READ: readonly Read[] = CANDIDATES.map(readMember);
const MEMBERS: readonly Member[] = READ.flatMap((read) =>
  read.given === undefined ? [] : [read.member],
);

/** Every store with every readable member: the conversions made and the tests registered, from one list. */
const MEMBER_PAIRS: readonly (readonly [store: Store, member: Member])[] = cartesianProduct(
  STORES,
  MEMBERS,
);

// Every readable member through every store under one scratch directory, removed however this ends.
async function memberConversionsOf(): Promise<Map<string, Conversion>> {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-conformance-writers-"));
  const given = new Map(
    READ.flatMap((read) =>
      read.given === undefined ? [] : [[read.member.id, read.given] as const],
    ),
  );
  const conversions = new Map<string, Conversion>();
  for (const [index, [store, member]] of MEMBER_PAIRS.entries()) {
    const document = given.get(member.id);
    if (document === undefined) throw new Error(`no document read for ${member.id}`);

    conversions.set(
      pairKey(store.plugin.name, member.id),
      await convert(document, store, join(scratch.path, store.plugin.name, String(index))),
    );
  }

  return conversions;
}

for (const [key, conversion] of await memberConversionsOf()) conversions.set(key, conversion);

// What the suite came to through one store, as its row counts it.
function conformanceSummaryOf(harness: string): ConformanceSummary {
  const outcomes = MEMBERS.map((member) => [member.id, conversionOf(harness, member.id)] as const);
  const written = outcomes.filter(([, outcome]) => outcome.dropped !== undefined);

  return {
    members: MEMBERS.length,
    written: written.length,
    refusedByPath: written.filter(([, outcome]) => (outcome.dropped?.length ?? 0) > 0).length,
    asGiven: written.filter(([, outcome]) => outcome.dropped?.length === 0).map(([id]) => id),
    dropped: summarizeDropped(written.flatMap(([, outcome]) => outcome.dropped ?? [])),
    refusedWhole: outcomes.flatMap(([id, outcome]) =>
      outcome.refusal === undefined ? [] : [[id, outcome.refusal.why] as const],
    ),
  };
}

// The two goldens the strict trajectories schema refuses: the suite's own consolidation rules have the consolidator
// emit a nameless action and a nameless agent faithfully, which no writer ever sees; a third such member, or one of
// these made readable, shows here.
test("every candidate but the two nameless goldens reads as a trajectories document", () => {
  expect(
    READ.flatMap((read) => (read.rule === undefined ? [] : [[read.member.id, read.rule]])),
  ).toEqual([
    ["v2/consolidation/missing-action-name", "schema-violation"],
    ["v2/consolidation/missing-agent-name", "schema-violation"],
  ]);
});

test.each(MEMBER_PAIRS.map(([store, member]) => [store.plugin.name, member.id]))(
  "%s writes the spec's %s under the drop, which reads back contained less the paths its writer named, or refuses it whole",
  (to, member) => {
    expect(conversionOf(to, member).defects).toBeUndefined();
  },
);

test.each(STORE_PAGES)(
  "%s: the conformance row of %s spells what the store does with the spec's valid trajectories, each line under the word cap",
  (harness) => {
    expectRowSpelled(
      () => conformanceLines(harness),
      conformanceBullets(conformanceSummaryOf(harness)),
    );
  },
);

// The page reader's own control: a second `cross-harness` row under one harness's settled list is refused though
// the first carries the right bullets, and a row under another list is no row.
test("a page with two cross-harness rows under one settled list, or with the row under another list, is refused", () => {
  const row = "- `cross-harness` what this store drops:\n  - from codex: 1 extensions\n";
  const page = (settled: string, open = "") =>
    `## x\n\n### open\n\n${open}\n### settled\n\n${settled}\n## y\n`;

  expect(crossHarnessLinesOf(page(row), "x")).toEqual(["from codex: 1 extensions"]);
  expect(() => crossHarnessLinesOf(page(row + row), "x")).toThrow("has 2 - `cross-harness` rows");
  expect(() => crossHarnessLinesOf(page("", row), "x")).toThrow("has 0 - `cross-harness` rows");
});

// The document a derived request reads is the one `to` would write under the same profile: `reduceSession` is the
// store's admission, and the write opens with it, so the two paths are held to one outcome over every shipped
// store's fixture and two edits judged at admission (no trajectory, every model gone). A failure past the admission
// is the write's alone and no case here.
/** What one path came to: the reduction, or the error by its class and message with the drop before it. */
type Outcome =
  | { readonly reduced: Reduced }
  | { readonly kind: string; readonly message: string; readonly dropped: readonly string[] };

/** One agreement: the document a store is offered, the workspace its fixture claims, and whether the refused fields are dropped first. */
interface Agreement {
  readonly label: string;
  readonly document: SessionDocument;
  readonly workspace: string;
  readonly drop: boolean;
}

/** The edits of a store's own fixture its admission judges: unwritable for a store that needs what each takes away, written whole by one that does not. */
const ADMISSION_EDITS: readonly (readonly [
  name: string,
  edit: (document: SessionDocument) => SessionDocument,
])[] = [
  [
    "no trajectory",
    (document) => ({ ...document, trajectory: { ...document.trajectory, trajectories: [] } }),
  ],
  [
    "every model gone",
    (document) => ({
      ...document,
      trajectory: {
        ...document.trajectory,
        trajectories: document.trajectory.trajectories.map((entry) => ({
          ...entry,
          trajectory: { ...entry.trajectory, agent: omit(entry.trajectory.agent, ["model"]) },
          steps: entry.steps.map((step) => omit(step, ["model"])),
        })),
      },
    }),
  ],
];

function agreementsFor(to: Store): Agreement[] {
  const own = fixtureOf(to.plugin.name);

  return [
    ...STORES.flatMap((from) =>
      [false, true].map((drop) => ({
        label: `${from.plugin.name}'s fixture${drop ? " under the drop" : ""}`,
        document: fixtureOf(from.plugin.name),
        workspace: workspaceFor(fixtureOf(from.plugin.name)),
        drop,
      })),
    ),
    // The workspace is the fixture's before the edit: an edit may take the root, and with it the claim, away.
    ...ADMISSION_EDITS.map(([name, edit]) => ({
      label: `its own fixture, ${name}, under the drop`,
      document: edit(own),
      workspace: workspaceFor(own),
      drop: true,
    })),
  ];
}

async function outcomeOf(run: () => Promise<Reduced>): Promise<Outcome> {
  try {
    return { reduced: await run() };
  } catch (error) {
    return {
      kind: error instanceof Error ? error.name : typeof error,
      message: messageOf(error),
      dropped: droppedBefore(error).map((field) => field.path),
    };
  }
}

// The classes an outcome shows: a refusal by path, a drop, an unwritable document.
function classesOf(outcome: Outcome): string[] {
  if ("reduced" in outcome) return outcome.reduced.dropped.length > 0 ? ["dropped"] : [];

  return [outcome.kind];
}

test.each(STORES.map((store) => [store.plugin.name, store] as const))(
  "%s: reduceSession and writeSession agree on every fixture under the drop and under none, and on every admission edit",
  async (_name, to) => {
    using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-reduce-agreement-"));
    const seen = new Set<string>();
    for (const [index, { label, document, workspace, drop }] of agreementsFor(to).entries()) {
      const under = join(scratch.path, String(index));
      const target = placedAt(under, workspace);

      const reduced = await outcomeOf(() =>
        reduceSession(to.plugin, document, to.profile, target, drop),
      );
      const written = await outcomeOf(async () =>
        omit(
          await writeSession(
            to.plugin,
            document,
            to.profile,
            target,
            underProfile(to.profile),
            drop,
          ),
          ["written"],
        ),
      );

      expect(reduced, `${to.plugin.name}, ${label}`).toEqual(written);
      for (const kind of classesOf(written)) seen.add(kind);
    }

    expect([...seen].toSorted()).toEqual(
      ["dropped", "UnsupportedFieldsError", "UnwritableDocumentError"].toSorted(),
    );
  },
  STORE_CAP,
);
