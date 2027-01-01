// README.md's harness table, held to the measurement: the `request` cell of each pinned harness says derived is
// served exactly when every profile built at that pin is exact (tests/helpers/repo/readme.ts), one per model string
// the pin lists after the probe name, under its family's route (the provider identity the family names, else the
// launcher's own). Each profile is the one harness.test.ts builds into the cache, read back through `profile build`, which
// builds it where this file runs first; a build that ran with no fence is refused, as there.
//
// The cell is judged against the profiles this process built. A run under the probe name, one job of the release
// gate, holds the probe name's profile alone, which can show a served claim false and nothing else; a whole run holds
// every profile, and the cell must agree both ways. A run under a string registers nothing: the harness test's own
// verdict already requires that profile exact, and a served cell says nothing more of it.
//
// A binary the tier cannot have is judged by the helper's one rule, as harness.test.ts judges its subject, the line
// in the test's name either way. The variables that shape a run are read once in tests/e2e/helpers/tier.ts.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "../../../scripts/bundle_entries.ts";
import { fenced } from "../../../scripts/markdown.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records/records.ts";
import { PROBE_MODEL, type Profile, printProfileKey } from "../../../src/profile/store/records.ts";
import { CLI_CAP, scaled } from "../../helpers/host/constants.ts";
import { pathWith } from "../../helpers/host/env.ts";
import { type Cell, keyOfCell, type Pin } from "../../helpers/repo/pins.ts";
import { requestCellVerdict } from "../../helpers/repo/readme.ts";
import { failed, type Verdict, verdict } from "../../helpers/repo/verdict.ts";
import { disposition, resolveBinary, unfetchedTest } from "../helpers/binary.ts";
import { failuresOf, publishSummary } from "../helpers/report.ts";
import { builtProfile, verbatimIn } from "../helpers/request.ts";
import { BINARIES, CACHE, CI, cellRuns, MODEL, PINS, SUBJECT, tierFence } from "../helpers/tier.ts";

setDefaultTimeout(CLI_CAP);

const README = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
const FENCE = await tierFence();
const BUILD_TIMEOUT_MS = scaled(30 * 60 * 1000);
// A whole run holds every profile built at the pin and judges the cell both ways; a job of the gate holds a part
// and judges the served claim alone.
const EVERY = MODEL === undefined;

// The pins this run is about: the one VERBATIM_E2E_HARNESS names (tier.ts refused a name the pins file does not
// pin), else every pin; none under a string.
function subjects(): readonly Pin[] {
  if (MODEL !== undefined && MODEL !== PROBE_MODEL) return [];

  return SUBJECT === undefined ? PINS : PINS.filter((pin) => pin.plugin.name === SUBJECT);
}

function summaryOf(title: string, results: readonly Verdict[]): string {
  const lines = [
    `## ${title}: README.md`,
    "",
    ...results.map((result) => `- ${result.ok ? "ok" : "FAILED"}: ${result.label}`),
    ...results.flatMap((result) =>
      result.detail === undefined ? [] : ["", fenced(result.detail)],
    ),
  ];

  return `${lines.join("\n")}\n`;
}

// Every cell's profile made to exist in the cache (whichever file built it) and read, then the README cell judged
// once against all of them; a cell whose profile could not be had is a verdict of its own, and the README cell goes
// unjudged, since the evidence is short.
async function cellVerdicts(
  title: string,
  version: string,
  cells: readonly Cell[],
): Promise<Verdict[]> {
  const env = { PATH: pathWith(join(BINARIES, title)), XDG_CACHE_HOME: CACHE };
  const verdicts: Verdict[] = [];
  const profiles: Profile[] = [];
  for (const cell of cells) {
    const key = keyOfCell(cell, version);
    const built = await builtProfile(verbatimIn(env), key, CACHE, FENCE);
    if (built.profile === undefined) {
      verdicts.push(
        verdict(`profile build ${printProfileKey(key)} makes the profile exist`, built.failure),
      );
    } else {
      profiles.push(built.profile);
    }
  }

  const [first, ...rest] = profiles;
  if (verdicts.length === 0 && first !== undefined) {
    verdicts.push(requestCellVerdict([first, ...rest], README, EVERY));
  }

  return verdicts;
}

for (const pin of subjects()) {
  const { plugin, version } = pin;
  const title = printHarnessRef({ name: plugin.name, version });
  const resolution = await resolveBinary(plugin, version, join(BINARIES, title));
  if ("cause" in resolution) {
    unfetchedTest(
      `${title}: README.md's request cell`,
      `${title}: README.md`,
      disposition(resolution, CI),
    );
    continue;
  }

  test(
    `${title}: README.md's request cell follows ${EVERY ? "every profile built at the pin" : "the profile built under the probe name"}`,
    async () => {
      const results = await cellVerdicts(title, resolution.binary.version, cellRuns(pin));
      publishSummary({
        markdown: summaryOf(title, results),
        measurements: [],
        failures: failuresOf(results),
      });

      expect(
        failed(results).map((result) =>
          result.detail === undefined ? result.label : `${result.label}: ${result.detail}`,
        ),
      ).toEqual([]);
    },
    BUILD_TIMEOUT_MS,
  );
}
