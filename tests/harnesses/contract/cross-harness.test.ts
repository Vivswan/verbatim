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
import { HARNESS_GROUPS } from "../../../scripts/run_tests.ts";
import { rootTrajectory } from "../../../src/atif/document/model.ts";
import { harness as antigravity } from "../../../src/harnesses/antigravity/harness/harness.ts";
import { readTrajectory as readAntigravity } from "../../../src/harnesses/antigravity/session/read.ts";
import { harness as claudeCode } from "../../../src/harnesses/claude-code/harness/harness.ts";
import { harness as codex } from "../../../src/harnesses/codex/harness/harness.ts";
import {
  type Harness,
  type SessionDocument,
  writeLessRefused,
} from "../../../src/harnesses/contract/records.ts";
import { harness as opencode } from "../../../src/harnesses/opencode/harness/harness.ts";
import type { Profile } from "../../../src/profile/store/records.ts";
import { messageOf } from "../../../src/shared/error.ts";
import { conversionDefects } from "../../helpers/atif/read_back.ts";
import {
  crossBullet,
  crossHarnessLines,
  crossHarnessLinesOf,
  ownFieldsOf,
  SPAN_MARK,
  summarizeDropped,
} from "../../helpers/repo/gaps_rows.ts";
import {
  profileFixture as antigravityProfile,
  fixtureDb,
  withScratch,
} from "../antigravity/harness/shared.ts";
import { profile as claudeCodeProfile } from "../claude-code/harness/fixtures.ts";
import { fixture as claudeCodeFixture } from "../claude-code/harness/refusal-cases.ts";
import { PROFILE as CODEX_PROFILE, readFixtureDocument } from "../codex/harness/fixtures.ts";
import { fixtureDocument, fixture as opencodeFixture } from "../opencode/harness/store.ts";
import { asWritten } from "./derived.ts";

// The workspace a written session claims when the fixture's trajectory names no cwd.
const WORKSPACE = "/home/example/project";

// The most words a line of the page may run to.
const WORD_CAP = 70;

/** One shipped plug-in with the profile its writer clones and its fixture session, read by its own reader. */
interface Store {
  readonly plugin: Harness;
  readonly profile: () => Promise<Profile>;
  readonly fixture: () => Promise<SessionDocument>;
}

const STORES: readonly Store[] = [
  {
    plugin: codex,
    profile: async () => CODEX_PROFILE,
    fixture: () => readFixtureDocument("tool-calls.jsonl"),
  },
  {
    plugin: claudeCode,
    profile: async () => claudeCodeProfile(),
    fixture: async () => claudeCodeFixture(),
  },
  {
    plugin: opencode,
    profile: async () => opencodeFixture<Profile>("profile.json"),
    fixture: () => fixtureDocument(),
  },
  {
    plugin: antigravity,
    profile: antigravityProfile,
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

// The given, written by the receiving store less what its writer refuses and read back by that store's reader; the
// workspace is the trajectory's first cwd, as `to` takes it with none given. The reading goes through the file layer
// as `from` writes it before the law is applied.
async function convert(given: SessionDocument, to: Store, home: string): Promise<Conversion> {
  const workspace = rootTrajectory(given.trajectory).trajectory.environments?.[0]?.cwd ?? WORKSPACE;
  // The profile is read before the write, so a fixture that fails to read is never taken for a refusal.
  const profile = await to.profile();
  let outcome: Awaited<ReturnType<typeof writeLessRefused>>;
  try {
    outcome = await writeLessRefused(to.plugin, given, profile, { home, workspace });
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

// Every fixture read once and every pair converted under one scratch directory, removed however this ends.
async function conversionsOf(): Promise<Map<string, Conversion>> {
  using scratch = mkdtempDisposableSync(join(tmpdir(), "verbatim-cross-harness-"));
  const fixtures = new Map<string, SessionDocument>();
  for (const store of STORES) {
    const { trajectory, blobs } = await store.fixture();
    fixtures.set(store.plugin.name, { trajectory: asWritten(trajectory), blobs });
  }

  const conversions = new Map<string, Conversion>();
  for (const [to, from] of PAIRS) {
    const given = fixtures.get(from.plugin.name);
    if (given === undefined) throw new Error(`no fixture read for ${from.plugin.name}`);

    conversions.set(
      pairKey(to.plugin.name, from.plugin.name),
      await convert(given, to, join(scratch.path, "to", to.plugin.name, from.plugin.name)),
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
