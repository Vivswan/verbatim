// The release tier is the one reader holding a gaps page's rows to the kinds a built profile reports, so a page
// could lose its `compaction` row under `### unverified` and no check of the repository said so until a catalog
// run. One kind the build names is known from a suite's shape alone, before any run, and this holds the pages to it
// over every cell the tiers run; a compaction that produced no model call is a run's fact and stays the release
// tier's to read.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Harness } from "../../../src/harnesses/contract/harness/harness.ts";
import { HARNESSES, harnessNamed } from "../../../src/harnesses/contract/harness/registry.ts";
import { COMPACTION_KIND, scriptsCompaction } from "../../../src/profile/build/build.ts";
import type { ProbeSuite } from "../../../src/profile/probe/runner/records.ts";
import { compactsRemotely } from "../../../src/profile/probe/runner/run.ts";
import { PROBE_MODEL, printKeyModel } from "../../../src/profile/store/records.ts";
import { STORE_CAP } from "../../helpers/host/constants.ts";
import { gapsPage, gapsPagePath, rowKindsUnder } from "../../helpers/repo/gaps_rows.ts";
import { allMembers, type Cell, cellsOf, type Pin, pinsOf } from "../../helpers/repo/pins.ts";

setDefaultTimeout(STORE_CAP);

// Three levels up: this file sits in tests/lint/repository/.
const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");

// The strings and routes the tiers run each pinned harness under, beyond the probe name.
const PINS: readonly Pin[] = pinsOf(
  readFileSync(resolve(REPO_ROOT, "tests/e2e/release/pins.json"), "utf8"),
);

const UNVERIFIED = "unverified";

/** What holds a page's rows to the build's kinds: the harnesses, the cells each one's builds run under, and each page's text by harness name. */
interface Reading {
  readonly harnesses: readonly Harness[];
  readonly cells: (harness: Harness) => readonly Cell[];
  readonly page: (harness: string) => string;
}

// Every pinned string under its family's route after the probe name; the probe name alone where nothing pins the
// harness (the example's).
function pinnedCells(harness: Harness): readonly Cell[] {
  const pin = PINS.find((entry) => entry.plugin.name === harness.name);

  return pin === undefined
    ? [{ harness: harness.name, model: PROBE_MODEL }]
    : cellsOf(pin, allMembers);
}

// The build's rule (build.ts compactionGaps): a capture without a compact turn, which a suite without a compact step
// gives, and every suite gives under a route that compacts remotely.
function reportsCompaction(harness: Harness, cell: Cell): boolean {
  return (
    compactsRemotely(harness, cell.provider) ||
    harness.probe(cell.model).some((suite) => !scriptsCompaction(suite))
  );
}

/** One line per harness whose page lacks the row for a kind a cell of its reports, naming the first such cell; none when every page holds its rows. */
function missingRows(reading: Reading): string[] {
  const findings: string[] = [];
  for (const harness of reading.harnesses) {
    const cell = reading.cells(harness).find((candidate) => reportsCompaction(harness, candidate));
    if (cell === undefined) continue;

    const rows = rowKindsUnder(reading.page(harness.name), harness.name)?.get(UNVERIFIED);
    if (rows?.has(COMPACTION_KIND) === true) continue;

    findings.push(
      `${gapsPagePath(harness.name)}: no row under ## ${harness.name}, ### ${UNVERIFIED} starts with \`${COMPACTION_KIND}\`, which the build reports under ${printKeyModel(cell)}`,
    );
  }

  return findings;
}

// A suite the runner would accept: a user turn with its reply, then the compaction where the suite compacts.
function suiteOf(index: number, compacts: boolean): ProbeSuite {
  return {
    name: `suite-${index}`,
    files: () => [],
    steps: [
      { type: "user", text: "Read the notes." },
      { type: "model", text: "Read.", tool_calls: [] },
      ...(compacts ? [{ type: "compact" } as const] : []),
    ],
  };
}

/** A harness of the given name on the example's fields, whose probe has one suite per entry of `compacting`, compacting where it says, under the routes given. */
function planted(
  name: string,
  compacting: readonly boolean[],
  providers?: Harness["providers"],
): Harness {
  return {
    ...harnessNamed("example"),
    name,
    probe: () => compacting.map((compacts, index) => suiteOf(index, compacts)),
    providers,
  };
}

function pageOf(harness: string, rows: readonly string[]): string {
  return [`## ${harness}`, "", `### ${UNVERIFIED}`, "", ...rows, ""].join("\n");
}

test("every harness whose probe leaves the build a compaction to report unverified, under any cell the tiers run, has the row for it on its gaps page", () => {
  expect(missingRows({ harnesses: HARNESSES, cells: pinnedCells, page: gapsPage })).toEqual([]);
});

test("the control: a page without the row is named with the cell that reports the kind, whether a suite lacks the step or the route compacts remotely, and a page holding the row, or a probe whose suites all compact, is not", () => {
  const bare = planted("bare", [true, false]);
  const remote = planted("remote", [true], [{ id: "hosted", compaction: "remote" }]);
  const covered = planted("covered", [false]);
  const whole = planted("whole", [true]);
  const cells = (harness: Harness): readonly Cell[] => [
    { harness: harness.name, model: PROBE_MODEL },
    { harness: harness.name, model: "listed-model", provider: "hosted" },
  ];
  const pages: Readonly<Record<string, string>> = {
    bare: pageOf("bare", ["- `served-catalog` another kind's row"]),
    remote: pageOf("remote", []),
    covered: pageOf("covered", [`- \`${COMPACTION_KIND}\` the row the build's kind needs`]),
    whole: pageOf("whole", []),
  };

  expect(
    missingRows({
      harnesses: [bare, remote, covered, whole],
      cells,
      page: (harness) => pages[harness] ?? "",
    }),
  ).toEqual([
    'gaps/bare.md: no row under ## bare, ### unverified starts with `compaction`, which the build reports under "probe-model"',
    'gaps/remote.md: no row under ## remote, ### unverified starts with `compaction`, which the build reports under "listed-model" under hosted',
  ]);
});
