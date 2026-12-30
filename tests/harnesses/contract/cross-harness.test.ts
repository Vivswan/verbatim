// Cross-harness conversion through ATIF, no binary run: each shipped plug-in's hand-authored session fixture, read by
// its own reader, is written by every other plug-in's writer under the one drop `to --drop-unsupported` runs
// (writeLessRefused) and read back by that writer's reader. The reading is held to the law the end-to-end tier holds
// its round trips to: the given less the paths the writer named, plus only the store's own fields, its links in
// place, no payload of the source's namespace taken as the receiver's own, its blobs byte-equal. What each pair
// drops, summarized by kind and count, is the `cross-harness` row under the receiving harness in GAPS.md, whose
// bullets must equal the spelling of the measurement, so the page answers what a conversion loses and cannot drift
// from the writers. A pair that cannot convert at all is pinned by its exact refusal, and a pinned pair that
// converts fails.
import { expect, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { omit } from "es-toolkit";
import { HARNESS_GROUPS } from "../../../scripts/run_tests.ts";
import { workspaceOf } from "../../../src/api/to.ts";
import { harness as antigravity } from "../../../src/harnesses/antigravity/harness/harness.ts";
import { readTrajectory as readAntigravity } from "../../../src/harnesses/antigravity/session/read.ts";
import { harness as claudeCode } from "../../../src/harnesses/claude-code/harness/harness.ts";
import { harness as codex } from "../../../src/harnesses/codex/harness/harness.ts";
import {
  droppedBefore,
  type Harness,
  type Reduced,
  reduceSession,
  type SessionDocument,
  writeLessRefused,
  writeSession,
} from "../../../src/harnesses/contract/records.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import type { Profile } from "../../../src/profile/store/records.ts";
import { messageOf } from "../../../src/shared/error.ts";
import { conversionDefects } from "../../helpers/atif/read_back.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { fixtureProfile } from "../../helpers/profile/fixtures.ts";
import {
  crossBullet,
  crossHarnessLines,
  crossHarnessLinesOf,
  ownFieldsOf,
  SPAN_MARK,
  summarizeDropped,
} from "../../helpers/repo/gaps_rows.ts";
import { fixtureDb, withScratch } from "../antigravity/harness/shared.ts";
import { fixture as claudeCodeFixture } from "../claude-code/harness/refusal-cases.ts";
import { readFixtureDocument } from "../codex/harness/fixtures.ts";
import { fixtureDocument } from "../opencode/harness/store.ts";
import { asWritten } from "./derived.ts";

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

/**
 * The pairs that cannot convert, the receiving store then the source, each with the exact message the write
 * throws; none today. A pair here that converts fails below, as does a refusal of a pair not here.
 */
const PINNED_REFUSALS: Readonly<Record<string, string>> = {};

/**
 * What one conversion came to: the paths the receiving writer dropped and the read-back's defects, or the message
 * the write threw.
 */
type Conversion =
  | { readonly dropped: string[]; readonly defects: string | undefined; readonly refusal?: never }
  | { readonly dropped?: never; readonly defects?: never; readonly refusal: string };

function pairKey(to: string, from: string): string {
  return `${to} from ${from}`;
}

// The workspace a written session claims, as `to` takes it with the fixture's stand-in given: the root trajectory's
// recorded cwd, else WORKSPACE.
function workspaceFor(document: SessionDocument): string {
  return workspaceOf(WORKSPACE, document.trajectory).path;
}

// The given, written by the receiving store less what its writer refuses and read back by that store's reader. The
// reading goes through the file layer as `from` writes it before the law is applied.
async function convert(given: SessionDocument, to: Store, home: string): Promise<Conversion> {
  const workspace = workspaceFor(given);
  let outcome: Awaited<ReturnType<typeof writeLessRefused>>;
  try {
    outcome = await writeLessRefused(to.plugin, given, to.profile, { home, workspace });
  } catch (error) {
    return { refusal: messageOf(error) };
  }

  const back = await to.plugin.session.read(home, outcome.written.sessionId);
  if (back === undefined) {
    throw new Error(
      `${to.plugin.name} wrote session ${outcome.written.sessionId} and reads none under ${home}`,
    );
  }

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
const PAIRS: readonly (readonly [to: Store, from: Store])[] = STORES.flatMap((to) =>
  STORES.filter((from) => from !== to).map((from) => [to, from] as const),
);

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
    expect(conversion.refusal).toBe(PINNED_REFUSALS[pairKey(to, from)]);
    expect(conversion.defects).toBeUndefined();
  },
);

test.each(STORES.map((store) => store.plugin.name))(
  "GAPS.md %s cross-harness row spells what the store drops of each other store's fixture, each line under the word cap",
  (harness) => {
    const measured = PAIRS.filter(([to]) => to.plugin.name === harness).map(([, from]) => {
      const { dropped, refusal } = conversionOf(harness, from.plugin.name);

      return crossBullet(
        from.plugin.name,
        dropped === undefined ? { refused: refusal } : summarizeDropped(dropped),
      );
    });
    // A section without the row fails before the comparison; the measured bullets go with the failure, so a new
    // harness's author has the lines to write.
    let lines: string[];
    try {
      lines = crossHarnessLines(harness);
    } catch (error) {
      throw new Error(
        `${messageOf(error)}; the measured bullets are:\n${spelled(measured).join("\n")}`,
      );
    }

    // Compared as the page spells them first, so a mismatch reads as markdown; then with the parser's span marks
    // kept, so a backtick the page spells as text is no span.
    expect(spelled(lines)).toEqual(spelled(measured));
    expect(lines).toEqual(measured);
    expect(lines.filter((line) => line.split(/\s+/).length > WORD_CAP)).toEqual([]);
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
      const target = { home: join(scratch.path, String(index)), workspace };

      const reduced = await outcomeOf(() =>
        reduceSession(to.plugin, document, to.profile, target, drop),
      );
      const written = await outcomeOf(async () =>
        omit(await writeSession(to.plugin, document, to.profile, target, drop), ["written"]),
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
