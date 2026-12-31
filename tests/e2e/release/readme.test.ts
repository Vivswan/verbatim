// README.md's harness table, held to the measurement: the `request` cell of each pinned harness says derived is
// served exactly when every profile built at that pin is exact (tests/helpers/repo/readme.ts), one per model string
// the pin lists after the probe name. Each profile is the one harness.test.ts builds into the cache, read back
// through `profile build` without `--rebuild`, which builds it where this file runs first; a build that ran with no fence
// is refused, as there.
//
// A binary the tier cannot have is judged by the helper's one rule, as harness.test.ts judges its subject, the line
// in the test's name either way. Five variables shape a run, read as harness.test.ts reads them: CI,
// VERBATIM_E2E_HARNESS (the one pinned harness this run is the subject of; absent, every pin), VERBATIM_E2E_FENCE,
// VERBATIM_E2E_BINARIES, VERBATIM_E2E_CACHE.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fenced } from "../../../scripts/markdown.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records.ts";
import {
  PROBE_MODEL,
  type Profile,
  type ProfileKey,
  printProfileKey,
} from "../../../src/profile/store/records.ts";
import { scaled } from "../../helpers/host/constants.ts";
import { pathWith } from "../../helpers/host/env.ts";
import type { Pin } from "../../helpers/repo/pins.ts";
import { requestCellVerdict } from "../../helpers/repo/readme.ts";
import { failed, type Verdict, verdict } from "../../helpers/repo/verdict.ts";
import { disposition, resolveBinary, unfetchedTest } from "../helpers/binary.ts";
import { publishSummary } from "../helpers/report.ts";
import { builtProfile, verbatimIn } from "../helpers/request.ts";
import { BINARIES, CACHE, CI, PINS, SUBJECT, tierFence } from "../helpers/tier.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const README = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
const FENCE = await tierFence();
const BUILD_TIMEOUT_MS = scaled(30 * 60 * 1000);

// The pins this run is about: the one VERBATIM_E2E_HARNESS names (tier.ts refused a name the pins file does not pin), else every pin.
function subjects(): readonly Pin[] {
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

// Every model string's profile made to exist in the cache (whichever file built it) and read, then the cell judged
// once against all of them; a string whose profile could not be had is a verdict of its own, and the cell goes
// unjudged, since the evidence is short.
async function cellVerdicts(
  title: string,
  harness: ProfileKey["harness"],
  models: readonly string[],
): Promise<Verdict[]> {
  const env = { PATH: pathWith(join(BINARIES, title)), XDG_CACHE_HOME: CACHE };
  const verdicts: Verdict[] = [];
  const profiles: Profile[] = [];
  for (const model of [PROBE_MODEL, ...models]) {
    const key = { harness, model };
    const built = await builtProfile(verbatimIn(env), key, CACHE, FENCE, false);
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
    verdicts.push(requestCellVerdict([first, ...rest], README));
  }

  return verdicts;
}

for (const { plugin, version: pin, models } of subjects()) {
  const title = printHarnessRef({ name: plugin.name, version: pin });
  const resolution = await resolveBinary(plugin, pin, join(BINARIES, title));
  if ("cause" in resolution) {
    unfetchedTest(
      `${title}: README.md's request cell`,
      `${title}: README.md`,
      disposition(resolution, CI),
    );
    continue;
  }

  const harness = { name: plugin.name, version: resolution.binary.version };
  test(
    `${title}: README.md's request cell follows every profile built at the pin`,
    async () => {
      const results = await cellVerdicts(title, harness, models);
      publishSummary({ markdown: summaryOf(title, results), measurements: [] });

      expect(
        failed(results).map((result) =>
          result.detail === undefined ? result.label : `${result.label}: ${result.detail}`,
        ),
      ).toEqual([]);
    },
    BUILD_TIMEOUT_MS,
  );
}
