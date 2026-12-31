// README.md's harness table, held to the measurement: the `request` cell of each pinned harness says derived is
// served exactly when every profile built at that pin is exact (tests/helpers/repo/readme.ts), one per model string
// the pin lists after the probe name. Each profile is the one harness.test.ts builds into the cache, read back
// through `prefetch` without `--rebuild`, which builds it where this file runs first; a build that ran with no fence
// is refused, as there.
//
// A binary the tier cannot have is judged by the helper's one rule, as harness.test.ts judges its subject, the line
// in the test's name either way. Five variables shape a run, read as harness.test.ts reads them: CI,
// VERBATIM_E2E_HARNESS (the one pinned harness this run is the subject of; absent, every pin), VERBATIM_E2E_ISOLATE,
// VERBATIM_E2E_BINARIES, VERBATIM_E2E_CACHE.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createCommand } from "commander";
import { fenced } from "../../../scripts/markdown.ts";
import { isolateOption } from "../../../src/cli/app/util.ts";
import { printHarnessRef } from "../../../src/harnesses/contract/records.ts";
import {
  PROBE_MODEL,
  type Profile,
  type ProfileKey,
  printProfileKey,
} from "../../../src/profile/store/records.ts";
import { verbatimWith } from "../../cli/app/run.ts";
import { scaled } from "../../helpers/host/constants.ts";
import { pathWith } from "../../helpers/host/env.ts";
import { type Pin, pinsOf } from "../../helpers/repo/pins.ts";
import { requestCellVerdict } from "../../helpers/repo/readme.ts";
import { failed, type Verdict, verdict } from "../../helpers/repo/verdict.ts";
import { disposition, resolveBinary, unfetchedTest } from "../helpers/binary.ts";
import { publishSummary } from "../helpers/report.ts";
import { prefetchedProfile } from "../helpers/request.ts";

function givenDir(variable: string): string | undefined {
  const value = process.env[variable];

  return value === undefined || value === "" ? undefined : resolve(value);
}

const REPO_ROOT = resolve(import.meta.dir, "..", "..", "..");
const README = readFileSync(join(REPO_ROOT, "README.md"), "utf8");
const PINS = pinsOf(readFileSync(join(import.meta.dir, "pins.json"), "utf8"));
const CI = process.env.CI === "true";
const SUBJECT = process.env.VERBATIM_E2E_HARNESS;
const ISOLATE = createCommand()
  .exitOverride()
  .addOption(isolateOption("the build").env("VERBATIM_E2E_ISOLATE"))
  .parse([], { from: "user" })
  .opts().isolate;
const HOME = process.env.HOME ?? "";
const BINARIES = givenDir("VERBATIM_E2E_BINARIES") ?? join(HOME, "e2e", "binaries");
const CACHE = givenDir("VERBATIM_E2E_CACHE") ?? join(HOME, ".cache");
const BUILD_TIMEOUT_MS = scaled(30 * 60 * 1000);

// The pins this run is about: the one VERBATIM_E2E_HARNESS names, refused when the pins file does not pin it, else every pin.
function subjects(): Pin[] {
  if (SUBJECT === undefined || SUBJECT === "") return PINS;

  const named = PINS.filter((pin) => pin.plugin.name === SUBJECT);
  if (named.length === 0) {
    throw new Error(
      `VERBATIM_E2E_HARNESS names ${SUBJECT}, which tests/e2e/release/pins.json does not pin`,
    );
  }

  return named;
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
    const built = await prefetchedProfile(
      (command, ...flags) => verbatimWith(env, command, ...flags),
      key,
      CACHE,
      ISOLATE,
      false,
    );
    if (built.profile === undefined) {
      verdicts.push(
        verdict(`prefetch ${printProfileKey(key)} makes the profile exist`, built.failure),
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
