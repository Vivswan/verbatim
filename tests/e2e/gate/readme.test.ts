// README.md's harness table, held to the measurement: the `request` cell of each pinned harness says derived is
// served exactly when the profile built at that pin is exact (tests/e2e/helpers/readme.ts). The profile is the one
// harness.test.ts builds into the cache, read back through `prefetch` without `--rebuild`, which builds it where this
// file runs first; a build that ran with no fence is refused, as there.
//
// An unfetched binary is skipped locally and fails in CI, the reason in the test's name either way. Five variables
// shape a run, read as harness.test.ts reads them: CI, VERBATIM_E2E_HARNESS (the one pinned harness this run is the
// subject of; absent, every pin), VERBATIM_E2E_ISOLATE, VERBATIM_E2E_BINARIES, VERBATIM_E2E_CACHE.
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { createCommand } from "commander";
import { fenced } from "../../../scripts/markdown.ts";
import { isolateOption } from "../../../src/cli/app/util.ts";
import { type Harness, printHarnessRef } from "../../../src/harnesses/contract/records.ts";
import { cacheRoot } from "../../../src/profile/store/records.ts";
import { readProfile } from "../../../src/profile/store/store.ts";
import type { HarnessId } from "../../../src/request/records.ts";
import { verbatimWith } from "../../cli/app/run.ts";
import { pathWith, resolveBinary } from "../helpers/binary.ts";
import { pinsOf } from "../helpers/pins.ts";
import { requestCellVerdict } from "../helpers/readme.ts";
import { publishSummary, type Verdict, verdict } from "../helpers/report.ts";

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
const BUILD_TIMEOUT_MS = 30 * 60 * 1000;

// The pins this run is about: the one VERBATIM_E2E_HARNESS names, refused when the pins file does not pin it, else every pin.
function subjects(): [Harness, string][] {
  if (SUBJECT === undefined || SUBJECT === "") return PINS;

  const named = PINS.filter(([plugin]) => plugin.name === SUBJECT);
  if (named.length === 0) {
    throw new Error(
      `VERBATIM_E2E_HARNESS names ${SUBJECT}, which tests/e2e/gate/pins.json does not pin`,
    );
  }

  return named;
}

function summaryOf(title: string, result: Verdict): string {
  const lines = [`## ${title}: README.md`, "", `- ${result.ok ? "ok" : "FAILED"}: ${result.label}`];
  if (result.detail !== undefined) lines.push("", fenced(result.detail));

  return `${lines.join("\n")}\n`;
}

// The cell's verdict against the profile prefetch made exist in the cache; prefetch's own refusal, or a profile
// built with no fence, whichever file built it, is the verdict instead.
async function measured(title: string, harness: HarnessId): Promise<Verdict> {
  const ref = printHarnessRef(harness);
  const env = { PATH: pathWith(join(BINARIES, title)), XDG_CACHE_HOME: CACHE };
  const outcome = await verbatimWith(env, "prefetch", ref, "--isolate", ISOLATE);
  if (outcome.code !== 0) {
    return verdict(
      `prefetch ${ref} makes the profile exist`,
      `verbatim prefetch exited ${outcome.code}:\n${outcome.stderr}`,
    );
  }

  const profile = await readProfile(cacheRoot({ XDG_CACHE_HOME: CACHE }), harness);
  if (profile.fence === "none") {
    return verdict(
      `prefetch ${ref} built the profile inside a fence`,
      `the build ran with no fence, so the harness could reach the network:\n${outcome.stderr}`,
    );
  }

  return requestCellVerdict(profile, README);
}

// As in harness.test.ts: a binary the tier cannot fetch fails the harness in CI and is skipped locally, and the
// summary says which.
function unfetchedTest(title: string, reason: string): void {
  const failure = `the binary could not be fetched: ${reason}`;
  if (CI) {
    test(`${title}: README.md's request cell: ${failure}`, () => {
      publishSummary(`## ${title}: README.md\n\n- FAILED: ${failure}\n`);
      throw new Error(failure);
    });

    return;
  }

  process.stderr.write(`${title}: README.md's request cell skipped, ${failure}\n`);
  publishSummary(`## ${title}: README.md\n\n- skipped: ${failure}\n`);
  test.skip(`${title}: README.md's request cell skipped, ${failure}`, () => {});
}

for (const [plugin, pin] of subjects()) {
  const title = printHarnessRef({ name: plugin.name, version: pin });
  const resolution = await resolveBinary(plugin, pin, join(BINARIES, title));
  if ("unavailable" in resolution) {
    unfetchedTest(title, resolution.unavailable);
    continue;
  }

  const harness = { name: plugin.name, version: resolution.binary.version };
  test(
    `${title}: README.md's request cell follows the profile built at the pin`,
    async () => {
      const result = await measured(title, harness);
      publishSummary(summaryOf(title, result));

      expect(result.ok, result.detail).toBe(true);
    },
    BUILD_TIMEOUT_MS,
  );
}
